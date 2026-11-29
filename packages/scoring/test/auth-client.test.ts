import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import { createMemoryAuthStorage, createSecureAuthStorage } from '../../../apps/mobile/src/auth/storage';
import { requestAccountDeletion } from '../../../apps/mobile/src/auth/delete-account';
import { getSupabase, isPublicSupabaseKey, validSupabaseConfig } from '../../../apps/mobile/src/auth/client';

vi.mock('react-native-url-polyfill/auto', () => ({}));
vi.mock('expo-secure-store', () => ({}));
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));

const jwt = (role: string) => `header.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.signature`;
describe('public-only Supabase configuration', () => {
  it('accepts publishable or legacy anon keys, never service or secret keys', () => {
    expect(isPublicSupabaseKey('sb_publishable_publickey')).toBe(true);
    expect(isPublicSupabaseKey(jwt('anon'))).toBe(true);
    expect(isPublicSupabaseKey(jwt('service_role'))).toBe(false);
    expect(isPublicSupabaseKey('sb_secret_supersecret')).toBe(false);
    expect(isPublicSupabaseKey('not-a-key')).toBe(false);
    expect(validSupabaseConfig('https://project.supabase.co', jwt('anon'))).toBe(true);
    expect(validSupabaseConfig('http://project.supabase.co', jwt('anon'))).toBe(false);
    expect(validSupabaseConfig('http://127.0.0.1:54321', jwt('anon'))).toBe(true);
    expect(validSupabaseConfig('https://name:password@project.supabase.co', jwt('anon'))).toBe(false);
    expect(validSupabaseConfig(undefined, jwt('anon'))).toBe(false);
  });
  it('does not construct a shared server-rendering client', () => {
    expect(getSupabase()).toBeNull();
  });
});

describe('authentication storage', () => {
  let data: Map<string, string>;
  let fail: string | null;
  let errors: ReturnType<typeof vi.fn>;
  let backend: { getItemAsync: (key: string) => Promise<string | null>; setItemAsync: (key: string, value: string) => Promise<void>; deleteItemAsync: (key: string) => Promise<void> };
  beforeEach(() => {
    data = new Map(); fail = null; errors = vi.fn();
    backend = {
      async getItemAsync(key) { if (fail === `get:${key}`) throw new Error('read failed'); return data.get(key) ?? null; },
      async setItemAsync(key, value) {
        if (fail === 'write' || fail === `write:${key}`) throw new Error('write failed');
        if (Buffer.byteLength(value) > 2048) throw new Error('too large');
        data.set(key, value);
      },
      async deleteItemAsync(key) { if (fail === `delete:${key}`) throw new Error('delete failed'); data.delete(key); },
    };
  });
  it('round-trips large Unicode values in secure chunks and deletes them', async () => {
    const store = createSecureAuthStorage(backend, errors);
    const session = '🔒é'.repeat(3000);
    await store.setItem('token', session);
    expect([...data.values()].every(value => Buffer.byteLength(value) <= 2048)).toBe(true);
    expect(await store.getItem('token')).toBe(session);
    await store.removeItem('token');
    expect(await store.getItem('token')).toBeNull();
    expect(data.size).toBe(0);
    expect(errors).not.toHaveBeenCalled();
  });
  it('keeps the previous session when a new chunk or manifest cannot be saved', async () => {
    const store = createSecureAuthStorage(backend, errors);
    await store.setItem('token', 'old session');
    fail = 'write:token.manifest';
    await expect(store.setItem('token', 'replacement')).rejects.toThrow('write failed');
    expect(errors).toHaveBeenCalled();
    fail = null;
    expect(await store.getItem('token')).toBe('old session');
  });
  it('fails visibly for partial reads and deletion errors instead of reporting no session', async () => {
    const store = createSecureAuthStorage(backend, errors);
    await store.setItem('token', 'session');
    const chunk = [...data.keys()].find(key => key !== 'token.manifest')!;
    fail = `delete:${chunk}`;
    await expect(store.removeItem('token')).rejects.toThrow();
    fail = null;
    expect(await store.getItem('token')).toBe('session');
    data.delete(chunk);
    await expect(store.getItem('token')).rejects.toThrow('incomplete');
    expect(errors).toHaveBeenCalledTimes(2);
  });
  it('web memory is isolated and is lost with the runtime', async () => {
    const first = createMemoryAuthStorage();
    await first.setItem('session', 'secret');
    expect(await first.getItem('session')).toBe('secret');
    expect(await createMemoryAuthStorage().getItem('session')).toBeNull();
  });
});


describe('account deletion protocol', () => {
  const user = { id: 'user-1', email: 'user@example.com' } as User;
  const session = { user, access_token: 'fresh-token' };
  const passwordSignIn = vi.fn();
  const invoke = vi.fn();
  const signOut = vi.fn();
  const dispose = vi.fn();
  const isolated = { auth: { signInWithPassword: passwordSignIn, signOut, dispose }, functions: { invoke } } as unknown as SupabaseClient;
  const createIsolated = vi.fn(() => isolated);
  beforeEach(() => {
    passwordSignIn.mockReset().mockResolvedValue({ data: { user, session }, error: null });
    invoke.mockReset().mockResolvedValue({ data: { message: 'Account deleted.' }, error: null });
    signOut.mockReset();
    dispose.mockReset().mockResolvedValue(undefined);
    createIsolated.mockClear();
  });
  it('uses an isolated password session, records the initiating account, and never signs out', async () => {
    const confirmed = vi.fn();
    await requestAccountDeletion(user, 'password', true, confirmed, createIsolated);
    expect(passwordSignIn).toHaveBeenCalledWith({ email: user.email, password: 'password' });
    expect(invoke).toHaveBeenCalledWith('delete-account', { body: { confirm: 'DELETE' }, headers: { Authorization: 'Bearer fresh-token' } });
    expect(confirmed).toHaveBeenCalledWith({ userId: user.id, email: user.email });
    expect(signOut).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledOnce();
  });
  it('makes no client, authentication, or deletion calls while the app gate is disabled', async () => {
    await expect(requestAccountDeletion(user, 'password', false, vi.fn(), createIsolated)).rejects.toThrow('not enabled');
    expect(createIsolated).not.toHaveBeenCalled();
    expect(passwordSignIn).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });
  it('never calls deletion after failed or mismatched reauthentication', async () => {
    passwordSignIn.mockResolvedValueOnce({ data: { user: { id: 'different' }, session }, error: null });
    await expect(requestAccountDeletion(user, 'password', true, vi.fn(), createIsolated)).rejects.toThrow('current account');
    expect(invoke).not.toHaveBeenCalled();
    passwordSignIn.mockResolvedValueOnce({ data: { user: null, session: null }, error: new Error('Invalid credentials') });
    await expect(requestAccountDeletion(user, 'wrong', true, vi.fn(), createIsolated)).rejects.toThrow('Invalid credentials');
    expect(invoke).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledTimes(2);
  });
  it('does not claim deletion on unavailable, incomplete, or ambiguous backend responses', async () => {
    const confirmed = vi.fn();
    for (const response of [{ data: null, error: new Error('unavailable') }, { data: { message: 'OK' }, error: null }]) {
      invoke.mockResolvedValueOnce(response);
      await expect(requestAccountDeletion(user, 'password', true, confirmed, createIsolated)).rejects.toThrow('could not be confirmed');
    }
    expect(confirmed).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
  });
  it('does not let isolated-client cleanup failures erase a confirmed outcome', async () => {
    dispose.mockRejectedValueOnce(new Error('cleanup failed'));
    const confirmed = vi.fn();
    await expect(requestAccountDeletion(user, 'password', true, confirmed, createIsolated)).resolves.toBeUndefined();
    expect(confirmed).toHaveBeenCalledOnce();
  });
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

describe('real Supabase client isolation', () => {
  it.each(['reauthentication', 'deletion request'])('keeps B signed in when switching during A\'s %s', async (switchDuring) => {
    const url = 'https://project.supabase.co';
    const key = 'sb_publishable_publickey';
    const a = { id: 'a', email: 'a@example.com', aud: 'authenticated' } as User;
    const b = { id: 'b', email: 'b@example.com', aud: 'authenticated' } as User;
    const reauthStarted = deferred(), continueReauth = deferred(), invokeStarted = deferred(), continueInvoke = deferred();
    let aLogins = 0;
    const requests: { url: string; authorization: string | null }[] = [];
    vi.stubEnv('EXPO_PUBLIC_SUPABASE_URL', url);
    vi.stubEnv('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY', key);
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const target = String(input);
      const headers = new Headers(init?.headers);
      requests.push({ url: target, authorization: headers.get('Authorization') });
      if (target.includes('/auth/v1/token?grant_type=password')) {
        const body = JSON.parse(String(init?.body)) as { email: string };
        const user = body.email === a.email ? a : b;
        if (user.id === a.id && ++aLogins === 2) { reauthStarted.resolve(); await continueReauth.promise; }
        return new Response(JSON.stringify({ access_token: `${user.id}-token`, refresh_token: `${user.id}-refresh`, token_type: 'bearer', expires_in: 3600, user }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (target.includes('/functions/v1/delete-account')) {
        invokeStarted.resolve(); await continueInvoke.promise;
        return new Response(JSON.stringify({ message: 'Account deleted.' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error(`Unexpected network request: ${target}`);
    }));
    const shared = createClient(url, key, { auth: { storage: createMemoryAuthStorage(), storageKey: 'test-shared-session', persistSession: true, autoRefreshToken: false, detectSessionInUrl: false } });
    try {
      const first = await shared.auth.signInWithPassword({ email: a.email!, password: 'password' });
      expect(first.error).toBeNull();
      const confirmed = vi.fn();
      const deletion = requestAccountDeletion(a, 'password', true, confirmed);
      await reauthStarted.promise;
      if (switchDuring === 'reauthentication') {
        expect((await shared.auth.signInWithPassword({ email: b.email!, password: 'password' })).error).toBeNull();
      }
      continueReauth.resolve();
      await invokeStarted.promise;
      if (switchDuring === 'deletion request') {
        expect((await shared.auth.signInWithPassword({ email: b.email!, password: 'password' })).error).toBeNull();
      }
      continueInvoke.resolve();
      await deletion;
      expect((await shared.auth.getSession()).data.session?.user.id).toBe('b');
      expect(confirmed).toHaveBeenCalledWith({ userId: a.id, email: a.email });
      expect(requests.find(request => request.url.includes('/functions/v1/delete-account'))?.authorization).toBe('Bearer a-token');
      expect(requests.some(request => request.url.includes('/logout'))).toBe(false);
    } finally {
      continueReauth.resolve(); continueInvoke.resolve();
      await shared.auth.dispose();
      vi.unstubAllGlobals(); vi.unstubAllEnvs();
    }
  });
});

// A small hook harness exercises real screen and provider code without a native renderer.
function hookHarness() {
  const slots: unknown[] = [];
  let index = 0;
  const effects: (() => void)[] = [];
  return {
    reset() { index = 0; },
    runEffects() { for (const effect of effects.splice(0)) effect(); },
    react: {
      useState(initial: unknown) {
        const slot = index++;
        if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
        return [slots[slot], (next: unknown) => { slots[slot] = typeof next === 'function' ? (next as (old: unknown) => unknown)(slots[slot]) : next; }];
      },
      useMemo(fn: () => unknown) { index++; return fn(); },
      useEffect(fn: () => void) { const slot = index++; if (!(slot in slots)) { slots[slot] = true; effects.push(fn); } },
      createContext() { return { Provider: 'Provider' }; },
      useContext() { throw new Error('Unexpected useContext'); },
    },
  };
}
const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props: props ?? {} });
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
function loadComponent(path: string, modules: Record<string, unknown>) {
  const source = readFileSync(path, 'utf8');
  const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports: Record<string, (...args: never[]) => unknown> = {};
  runInNewContext(javascript, { exports, process: { env: { EXPO_PUBLIC_ACCOUNT_DELETION_ENABLED: 'false' } }, setTimeout: () => 1, clearTimeout: () => {}, require: (name: string) => {
    if (!(name in modules)) throw new Error(`Unexpected import ${name}`);
    return modules[name];
  } });
  return exports;
}
function providerHarness() {
  const hooks = hookHarness();
  let listener: (event: string, session: unknown) => void = () => {};
  const signOut = vi.fn().mockResolvedValue({ error: null });
  const client = { auth: {
    onAuthStateChange: (fn: typeof listener) => { listener = fn; return { data: { subscription: { unsubscribe() {} } } }; },
    getSession: async () => ({ data: { session: null }, error: null }),
    signOut,
  } };
  const modules = {
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    react: hooks.react,
    'react-native': { Platform: { OS: 'web' }, AppState: {} },
    './client': { getSupabase: () => client, onAuthStorageError: () => () => {} },
  };
  const component = loadComponent('apps/mobile/src/auth/context.tsx', modules).AuthProvider;
  if (!component) throw new Error('AuthProvider export not found');
  const render = () => {
    hooks.reset();
    const tree = component({ children: null } as never) as { props: { value: Record<string, any> } };
    hooks.runEffects();
    return tree.props.value;
  };
  const session = (user: User) => ({ user, expires_at: Math.floor(Date.now() / 1000) + 3600 });
  return { render, emit: (event: string, user: User | null) => listener(event, user ? session(user) : null), signOut };
}
function screenHarness(file: 'index' | 'delete', auth: Record<string, any>) {
  const hooks = hookHarness();
  const modules: Record<string, unknown> = {
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    react: hooks.react,
    'react-native': { View: 'View', Platform: { OS: 'web' } },
    'expo-router': { router: { push: () => {} } },
    '@/auth/context': { useAuth: () => auth },
    '@/auth/delete-account': { requestAccountDeletion },
    '@/components/themed-text': { ThemedText: 'Text' },
    '@/components/ui': { Button: 'Button', Card: 'Card', Input: 'Input', Screen: 'Screen' },
  };
  const component = loadComponent(`apps/mobile/src/app/auth/${file}.tsx`, modules).default;
  if (!component) throw new Error(`Default auth ${file} export not found`);
  const render = () => { hooks.reset(); return component(); };
  return { render };
}
function findNode(tree: any, type: string, key: string, value: string): any {
  if (!tree || typeof tree !== 'object') return null;
  if (Array.isArray(tree)) return tree.map(node => findNode(node, type, key, value)).find(Boolean) ?? null;
  if (tree.type === type && tree.props?.[key] === value) return tree;
  return findNode(tree.props?.children, type, key, value);
}
function press(tree: unknown, label: string) {
  const button = findNode(tree, 'Button', 'label', label);
  expect(button, `Missing button: ${label}`).toBeTruthy();
  button.props.onPress();
}
function enter(tree: unknown, label: string, value: string) {
  const input = findNode(tree, 'Input', 'accessibilityLabel', label);
  expect(input, `Missing input: ${label}`).toBeTruthy();
  input.props.onChangeText(value);
}

describe('identity-scoped deletion confirmation', () => {
  const a = { id: 'a', email: 'a@example.com' } as User;
  const b = { id: 'b', email: 'b@example.com' } as User;
  it('hides a delayed A result from B and the signed-out view; does not sign out B', async () => {
    const provider = providerHarness();
    provider.render(); await flush();
    provider.emit('SIGNED_IN', a);
    const aValue = provider.render();
    let finish!: (response: unknown) => void;
    const delayed = new Promise(resolve => { finish = resolve; });
    const isolatedSignOut = vi.fn();
    const isolated = { auth: { signInWithPassword: vi.fn().mockResolvedValue({ data: { user: a, session: { user: a, access_token: 'a-token' } }, error: null }), signOut: isolatedSignOut, dispose: vi.fn().mockResolvedValue(undefined) }, functions: { invoke: vi.fn().mockReturnValue(delayed) } } as unknown as SupabaseClient;
    const pending = requestAccountDeletion(a, 'password', true, aValue.recordDeletionResult, () => isolated);
    await flush();
    provider.emit('SIGNED_IN', b);
    expect(provider.render().user.id).toBe('b');
    finish({ data: { message: 'Account deleted.' }, error: null });
    await pending;
    const bValue = provider.render();
    expect(bValue.user.id).toBe('b');
    expect(bValue.deletionResult).toBeNull();
    expect(provider.signOut).not.toHaveBeenCalled();
    expect(isolatedSignOut).not.toHaveBeenCalled();
    expect(JSON.stringify(screenHarness('index', bValue).render())).not.toContain('a@example.com');
    provider.emit('SIGNED_OUT', null);
    expect(provider.render().deletionResult).toBeNull();
    provider.emit('SIGNED_IN', a);
    const restored = provider.render();
    expect(restored.deletionResult).toEqual({ userId: 'a', email: 'a@example.com' });
    const accountScreen = JSON.stringify(screenHarness('index', restored).render());
    expect(accountScreen).toContain('a@example.com');
    expect(accountScreen).toContain('No automatic sign-out was attempted');
    expect(accountScreen).toContain('Sign out on this device');
    const deleteScreen = JSON.stringify(screenHarness('delete', restored).render());
    expect(deleteScreen).toContain('No automatic sign-out was attempted');
    expect(deleteScreen).toContain('Review account and sign out');
    restored.clearDeletionResult('a');
    expect(provider.render().deletionResult).toBeNull();
  });
  it('signs out locally only after the user explicitly chooses the account button', async () => {
    const provider = providerHarness();
    provider.render(); await flush(); provider.emit('SIGNED_IN', a);
    const screen = screenHarness('index', provider.render());
    press(screen.render(), 'Sign out on this device');
    await flush();
    expect(provider.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });
  it('shows unavailable without a deletion confirmation control while disabled', () => {
    const screen = JSON.stringify(screenHarness('delete', { status: 'signed-in', user: a, client: {}, deletionResult: null }).render());
    expect(screen).toContain('not enabled');
    expect(screen).toContain('before deleting the account');
    expect(screen).not.toContain('Continue to deletion confirmation');
  });
});

describe('password changes', () => {
  it('allows a restored signed-in user to change a password without an old password, preserving hosted policy errors', async () => {
    const updateUser = vi.fn().mockResolvedValueOnce({ error: { message: 'Reauthentication required by the server.' } }).mockResolvedValueOnce({ error: null });
    const auth = { status: 'signed-in', user: { id: 'a', email: 'a@example.com' }, client: { auth: { updateUser } }, recoveryPending: false, deletionResult: null, clearRecovery: vi.fn() };
    const screen = screenHarness('index', auth);
    press(screen.render(), 'Change password');
    let tree = screen.render();
    expect(JSON.stringify(tree)).toContain('Choose a new password');
    expect(findNode(tree, 'Input', 'accessibilityLabel', 'Password')).toBeNull();
    press(tree, 'Update password'); await flush();
    tree = screen.render();
    expect(JSON.stringify(tree)).toContain('Enter a new password.');
    expect(updateUser).not.toHaveBeenCalled();
    enter(tree, 'New password', 'new secret');
    press(screen.render(), 'Update password'); await flush();
    tree = screen.render();
    expect(updateUser).toHaveBeenCalledWith({ password: 'new secret' });
    expect(JSON.stringify(tree)).toContain('Reauthentication required by the server.');
    enter(tree, 'New password', 'another secret');
    press(screen.render(), 'Update password'); await flush();
    expect(updateUser).toHaveBeenLastCalledWith({ password: 'another secret' });
    expect(auth.clearRecovery).toHaveBeenCalledOnce();
    expect(JSON.stringify(screen.render())).toContain('Your password was updated.');
  });
  it('continues to verify a recovery OTP and then update the new password', async () => {
    const verifyOtp = vi.fn();
    const updateUser = vi.fn().mockResolvedValue({ error: null });
    const auth: Record<string, any> = { status: 'signed-out', user: null, recoveryPending: false, deletionResult: null };
    auth.clearRecovery = vi.fn(() => { auth.recoveryPending = false; });
    auth.client = { auth: { resetPasswordForEmail: vi.fn().mockResolvedValue({ error: null }), verifyOtp, updateUser } };
    verifyOtp.mockImplementation(async () => {
      auth.status = 'signed-in'; auth.user = { id: 'a', email: 'a@example.com' }; auth.recoveryPending = true;
      return { data: { session: { user: auth.user } }, error: null };
    });
    const screen = screenHarness('index', auth);
    press(screen.render(), 'Forgot password?');
    enter(screen.render(), 'Email address', 'a@example.com');
    press(screen.render(), 'Send recovery email'); await flush();
    enter(screen.render(), 'Email code', ' 123456 ');
    press(screen.render(), 'Verify recovery code'); await flush();
    expect(verifyOtp).toHaveBeenCalledWith({ email: 'a@example.com', token: '123456', type: 'recovery' });
    let tree = screen.render();
    expect(JSON.stringify(tree)).toContain('Choose a new password');
    enter(tree, 'New password', 'recovered password');
    press(screen.render(), 'Update password'); await flush();
    expect(updateUser).toHaveBeenCalledWith({ password: 'recovered password' });
    expect(auth.clearRecovery).toHaveBeenCalledOnce();
    tree = screen.render();
    expect(JSON.stringify(tree)).toContain('Your password was updated.');
  });
  it('shows the recovery password form after an identity-keyed remount', () => {
    const auth = { status: 'signed-in', user: { id: 'a' }, client: {}, recoveryPending: true, deletionResult: null };
    for (const screen of [screenHarness('index', auth), screenHarness('index', auth)]) {
      expect(JSON.stringify(screen.render())).toContain('Choose a new password');
      expect(JSON.stringify(screen.render())).toContain('Update password');
    }
  });
});
