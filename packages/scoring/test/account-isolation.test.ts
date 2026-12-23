import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import * as persistence from '../../../apps/mobile/src/state/persistence';
import * as model from '../../../apps/mobile/src/state/model';
import * as encryptedStorage from '../../../apps/mobile/src/state/encrypted-storage';
import { deferRootScreen, rootNavigationAccess } from '../../../apps/mobile/src/state/access';

const { createAccountSnapshotStore, GUEST_SNAPSHOT_KEY, snapshotScopeForAuth } = persistence;
const account = (id: string) => snapshotScopeForAuth({ status: 'signed-in', user: { id } })!;
const a = account('account-A');
const b = account('account-B');

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: vi.fn(async (key: string) => data.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => { data.set(key, value); }),
    removeItem: vi.fn(async (key: string) => { data.delete(key); }),
  };
}
async function ready(store: ReturnType<typeof createAccountSnapshotStore>) {
  await vi.waitFor(() => expect(store.getSnapshot().snapshot.storageStatus).toBe('ready'));
  return store.getSnapshot();
}
const journal = (text: string) => ({ type: 'addJournal' as const, entry: { id: text, activityId: 'x', prompt: 'p', text, createdAt: 'now', visibility: 'private' as const } });

describe('account-scoped local snapshots', () => {
  it('uses deterministic SHA-256 keys without literal identifiers, and fails closed on invalid identity', () => {
    for (const id of ['alice@example.com', 'abc', '😀', 'x'.repeat(180)]) {
      const digest = createHash('sha256').update(id).digest('hex');
      expect(account(id)).toBe(`repair/state/v2/account/${digest}`);
      expect(account(id)).not.toContain(id);
    }
    expect(a).not.toBe(b);
    expect(snapshotScopeForAuth({ status: 'signed-in', user: null })).toBeNull();
    expect(snapshotScopeForAuth({ status: 'signed-in', user: { id: '' } })).toBeNull();
    expect(snapshotScopeForAuth({ status: 'signed-in', user: { id: '\ud800' } })).toBeNull();
    expect(snapshotScopeForAuth({ status: 'loading', user: { id: 'account-A' } })).toBeNull();
    expect(snapshotScopeForAuth({ status: 'signed-out', user: null })).toBe(GUEST_SNAPSHOT_KEY);
    expect(snapshotScopeForAuth({ status: 'unconfigured', user: null })).toBe(GUEST_SNAPSHOT_KEY);
  });

  it('isolates guest and both accounts without migration or implicit deletion', async () => {
    const legacy = '{"safetyMode":true,"safetyScreenDone":true}';
    const storage = memory({ [GUEST_SNAPSHOT_KEY]: legacy });
    const store = createAccountSnapshotStore(storage);
    store.select(null);
    expect(storage.getItem).not.toHaveBeenCalled();
    store.select(a);
    let current = await ready(store);
    expect(current.snapshot.state).toMatchObject({ safetyMode: false, safetyScreenDone: false, journal: [] });
    expect(storage.getItem).toHaveBeenCalledWith(a);
    expect(storage.getItem).not.toHaveBeenCalledWith(GUEST_SNAPSHOT_KEY);
    store.dispatch(current.generation, journal('A secret'));
    await vi.waitFor(() => expect(storage.data.get(a)).toContain('A secret'));
    store.select(b);
    expect(store.getSnapshot().snapshot.state.hydrated).toBe(false);
    current = await ready(store);
    expect(current.snapshot.state.journal).toEqual([]);
    store.dispatch(current.generation, journal('B secret'));
    await vi.waitFor(() => expect(storage.data.get(b)).toContain('B secret'));
    store.select(GUEST_SNAPSHOT_KEY);
    current = await ready(store);
    expect(current.snapshot.state).toMatchObject({ safetyMode: true, safetyScreenDone: true, journal: [] });
    expect(storage.data.get(GUEST_SNAPSHOT_KEY)).toBe(legacy);
    expect(storage.removeItem).not.toHaveBeenCalled();
    store.select(a);
    current = await ready(store);
    expect(current.snapshot.state.journal.map((entry) => entry.text)).toEqual(['A secret']);
    expect(storage.data.get(b)).toContain('B secret');
    store.deactivate();
  });

  it('deletes the old guest snapshot only after explicit confirmation and leaves account keys intact', async () => {
    const storage = memory({ [GUEST_SNAPSHOT_KEY]: '{"safetyMode":true}', [a]: '{"adultConfirmed":true}', [b]: '{}' });
    const store = createAccountSnapshotStore(storage);
    store.select(GUEST_SNAPSHOT_KEY);
    const guest = await ready(store);
    expect(guest.snapshot.state.safetyMode).toBe(true);
    expect(storage.removeItem).not.toHaveBeenCalled();
    await store.deleteLocalSnapshot(guest.generation);
    expect(storage.data.has(GUEST_SNAPSHOT_KEY)).toBe(false);
    expect(storage.data.get(a)).toBe('{"adultConfirmed":true}');
    expect(storage.data.get(b)).toBe('{}');
    expect(store.getSnapshot().snapshot.state.safetyScreenDone).toBe(false);
    store.deactivate();
  });

  it('ignores late reads and invalidates old callbacks on each switch, including return to the same account', async () => {
    const readA = deferred<string | null>();
    const storage = memory({ [b]: '{"safetyMode":true}' });
    storage.getItem.mockImplementationOnce(() => readA.promise);
    const store = createAccountSnapshotStore(storage);
    store.select(a);
    const oldGeneration = store.getSnapshot().generation;
    await vi.waitFor(() => expect(storage.getItem).toHaveBeenCalledWith(a));
    store.select(b);
    let current = await ready(store);
    expect(current.snapshot.state.safetyMode).toBe(true);
    readA.resolve('{"adultConfirmed":true,"safetyScreenDone":true}');
    await Promise.resolve(); await Promise.resolve();
    expect(store.getSnapshot().snapshot.state).toMatchObject({ adultConfirmed: false, safetyMode: true });
    store.dispatch(oldGeneration, journal('stale'));
    await expect(store.deleteLocalSnapshot(oldGeneration)).rejects.toThrow();
    expect(storage.removeItem).not.toHaveBeenCalled();
    store.select(a);
    current = await ready(store);
    store.dispatch(oldGeneration, journal('stale again'));
    expect(current.generation).not.toBe(oldGeneration);
    expect(store.getSnapshot().snapshot.state.journal).toEqual([]);
    store.deactivate();
  });

  it('finishes writes only in their captured namespace and blocks re-entry until they settle, even across repeated switches', async () => {
    const writing = deferred<void>();
    const storage = memory({ [a]: '{}', [b]: '{"safetyMode":true}' });
    storage.setItem.mockImplementationOnce(async (key, value) => { await writing.promise; storage.data.set(key, value); });
    const store = createAccountSnapshotStore(storage, 30);
    store.select(a);
    const first = await ready(store);
    store.dispatch(first.generation, journal('A queued 1'));
    await vi.waitFor(() => expect(storage.setItem).toHaveBeenCalledOnce());
    store.dispatch(first.generation, journal('A queued 2'));
    store.select(b);
    let current = await ready(store);
    expect(current.snapshot.state).toMatchObject({ safetyMode: true, journal: [] });
    store.select(a);
    expect(store.getSnapshot().snapshot.state.hydrated).toBe(false);
    store.select(b); // retire an A generation that was itself waiting on the barrier
    await ready(store);
    store.select(a);
    await vi.waitFor(() => expect(store.getSnapshot().snapshot.storageStatus).toBe('read-error'));
    expect(store.getSnapshot().snapshot.state.hydrated).toBe(false);
    writing.resolve();
    await vi.waitFor(() => expect(storage.data.get(a)).toContain('A queued 2'));
    store.retryStorage(store.getSnapshot().generation);
    current = await ready(store);
    expect(current.snapshot.state.journal.map((entry) => entry.text)).toEqual(['A queued 2', 'A queued 1']);
    expect(storage.data.get(b)).toBe('{"safetyMode":true}');
    expect(storage.setItem.mock.calls.every(([key]) => key === a)).toBe(true);
    store.deactivate();
  });

  it('restores a write failure only to its original account, marks it unsaved, and retries explicitly', async () => {
    const failing = deferred<void>();
    const storage = memory({ [a]: '{}', [b]: '{}' });
    storage.setItem.mockImplementationOnce(() => failing.promise);
    const store = createAccountSnapshotStore(storage);
    store.select(a);
    const first = await ready(store);
    store.dispatch(first.generation, { type: 'setSafetyMode', on: true });
    await vi.waitFor(() => expect(storage.setItem).toHaveBeenCalledOnce());
    store.select(b);
    expect((await ready(store)).snapshot.state.safetyMode).toBe(false);
    failing.reject(new Error('write failed'));
    await Promise.resolve(); await Promise.resolve();
    store.select(a);
    await vi.waitFor(() => expect(store.getSnapshot().snapshot.storageStatus).toBe('write-error'));
    const recovered = store.getSnapshot();
    expect(recovered.snapshot.state).toMatchObject({ hydrated: true, safetyMode: true });
    expect(storage.data.get(a)).toBe('{}');
    expect(storage.setItem).toHaveBeenCalledOnce();
    store.retryStorage(recovered.generation);
    await ready(store);
    expect(JSON.parse(storage.data.get(a)!).safetyMode).toBe(true);
    store.deactivate();
  });

  it('does not resurrect an unsaved snapshot after confirmed deletion while the namespace is unreadable', async () => {
    const storage = memory({ [a]: '{}' });
    storage.setItem.mockRejectedValueOnce(new Error('write failed'));
    const store = createAccountSnapshotStore(storage);
    store.select(a);
    const first = await ready(store);
    store.dispatch(first.generation, { type: 'setSafetyMode', on: true });
    await vi.waitFor(() => expect(store.getSnapshot().snapshot.storageStatus).toBe('write-error'));
    store.select(b);
    await ready(store);
    storage.getItem.mockImplementationOnce(async () => { throw new Error('read failed'); });
    store.select(a);
    await vi.waitFor(() => expect(store.getSnapshot().snapshot.storageStatus).toBe('read-error'));
    await store.deleteLocalSnapshot(store.getSnapshot().generation);
    store.select(b);
    await ready(store);
    store.select(a);
    expect((await ready(store)).snapshot.state.safetyMode).toBe(false);
    expect(storage.data.has(a)).toBe(false);
    store.deactivate();
  });

  it('waits for an already-confirmed deletion of A before any later A read', async () => {
    const deleting = deferred<void>();
    const storage = memory({ [a]: '{"safetyMode":true}', [b]: '{"adultConfirmed":true}' });
    storage.removeItem.mockImplementationOnce(async (key) => { await deleting.promise; storage.data.delete(key); });
    const store = createAccountSnapshotStore(storage, 2000);
    store.select(a);
    const first = await ready(store);
    const deletion = store.deleteLocalSnapshot(first.generation);
    await vi.waitFor(() => expect(storage.removeItem).toHaveBeenCalledWith(a));
    store.select(b);
    expect((await ready(store)).snapshot.state.adultConfirmed).toBe(true);
    store.select(a);
    expect(store.getSnapshot().snapshot.state.hydrated).toBe(false);
    expect(storage.getItem.mock.calls.filter(([key]) => key === a)).toHaveLength(1);
    deleting.resolve();
    await deletion;
    const returned = await ready(store);
    expect(returned.snapshot.state).toMatchObject({ safetyMode: false, adultConfirmed: false });
    expect(storage.data.get(b)).toBe('{"adultConfirmed":true}');
    expect(storage.removeItem).toHaveBeenCalledTimes(1);
    store.deactivate();
  });

  it('maintains barriers when the provider is remounted over the same storage adapter', async () => {
    const writing = deferred<void>();
    const storage = memory({ [a]: '{}' });
    storage.setItem.mockImplementationOnce(async (key, value) => { await writing.promise; storage.data.set(key, value); });
    const first = createAccountSnapshotStore(storage);
    first.select(a);
    first.dispatch((await ready(first)).generation, journal('survives remount'));
    await vi.waitFor(() => expect(storage.setItem).toHaveBeenCalledOnce());
    first.deactivate();
    const second = createAccountSnapshotStore(storage);
    second.select(a);
    await Promise.resolve(); await Promise.resolve();
    expect(second.getSnapshot().snapshot.state.hydrated).toBe(false);
    writing.resolve();
    expect((await ready(second)).snapshot.state.journal[0]?.text).toBe('survives remount');
    second.deactivate();
  });

  it('keeps support accessible after a namespace read error and deletion only affects the selected key', async () => {
    const storage = memory({ [a]: 'bad-json', [b]: '{"safetyMode":true}', [GUEST_SNAPSHOT_KEY]: '{"adultConfirmed":true}' });
    const store = createAccountSnapshotStore(storage);
    store.select(a);
    await vi.waitFor(() => expect(store.getSnapshot().snapshot.storageStatus).toBe('read-error'));
    const current = store.getSnapshot();
    const access = rootNavigationAccess(true, current.snapshot.state, current.snapshot.storageStatus);
    expect(access.awaitingRead).toBe(true);
    expect(deferRootScreen(access.awaitingRead, 'safety')).toBe(false);
    expect(deferRootScreen(access.awaitingRead, 'activity/[id]')).toBe(true);
    store.dispatch(current.generation, journal('must not write'));
    expect(storage.setItem).not.toHaveBeenCalled();
    await store.deleteLocalSnapshot(current.generation);
    expect(storage.data.has(a)).toBe(false);
    expect(storage.data.get(b)).toBe('{"safetyMode":true}');
    expect(storage.data.get(GUEST_SNAPSHOT_KEY)).toBe('{"adultConfirmed":true}');
    store.deactivate();
  });
});

/** Exercise the actual provider before and after its layout effect without a native renderer. */
function providerHarness() {
  const storage = memory({ [a]: '{"adultConfirmed":true}', [b]: '{"safetyMode":true}' });
  let auth = { status: 'signed-in' as 'signed-in' | 'loading' | 'signed-out', user: { id: 'account-A' } as { id: string } | null };
  const hooks: unknown[] = [];
  let hook = 0;
  let pending: (() => void) | undefined;
  const react = {
    createContext: () => ({ Provider: 'StoreProvider' }),
    useContext: () => null,
    useState(initial: () => unknown) { const i = hook++; if (!(i in hooks)) hooks[i] = initial(); return [hooks[i], () => {}]; },
    useRef(initial: unknown) { const i = hook++; if (!(i in hooks)) hooks[i] = { current: initial }; return hooks[i]; },
    useSyncExternalStore(_subscribe: unknown, getSnapshot: () => unknown) { return getSnapshot(); },
    useLayoutEffect(effect: () => () => void, deps: unknown[]) {
      const i = hook++;
      const previous = hooks[i] as { deps: unknown[]; cleanup: () => void } | undefined;
      if (!previous || deps.some((dep, index) => dep !== previous.deps[index])) {
        pending = () => { previous?.cleanup(); hooks[i] = { deps, cleanup: effect() }; };
      }
    },
  };
  const jsx = (type: unknown, props: unknown, key: unknown) => ({ type, props, key });
  const source = readFileSync(new URL('../../../apps/mobile/src/state/store.tsx', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
  const mod = { exports: {} as { StoreProvider: (p: { children: string }) => { key: string; props: { value: ReturnType<ReturnType<typeof createAccountSnapshotStore>['getSnapshot']>['snapshot'] & { dispatch: (a: ReturnType<typeof journal>) => void; deleteLocalSnapshot: () => Promise<void> } } } } };
  const imports: Record<string, unknown> = {
    react,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '@react-native-async-storage/async-storage': { __esModule: true, default: storage },
    // Web keeps the plain adapter, so these provider checks see the raw storage.
    'expo-crypto': { getRandomBytes: () => { throw new Error('not used on web'); } },
    'expo-secure-store': { WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0 },
    'react-native': { Platform: { OS: 'web' } },
    './encrypted-storage': encryptedStorage,
    '../auth/context': { useAuth: () => auth },
    './model': model,
    './persistence': persistence,
  };
  const factory = vm.runInNewContext(`(function(require, module, exports) { ${compiled}\n})`) as (...args: unknown[]) => void;
  factory((name: string) => { if (!(name in imports)) throw new Error(name); return imports[name]; }, mod, mod.exports);
  return {
    storage,
    setAuth: (next: typeof auth) => { auth = next; },
    render: () => { hook = 0; return mod.exports.StoreProvider({ children: 'screens' }); },
    commit: () => { const next = pending; pending = undefined; next?.(); },
  };
}

describe('provider render boundary', () => {
  it('masks the old snapshot and rejects its callbacks before effects; screens remount per identity', async () => {
    const h = providerHarness();
    const initial = h.render();
    expect(initial.props.value.state.hydrated).toBe(false);
    h.commit();
    await vi.waitFor(() => expect(h.storage.getItem).toHaveBeenCalledWith(a));
    await vi.waitFor(() => expect(h.render().props.value.state.hydrated).toBe(true));
    const previous = h.render();
    expect(previous.props.value.state.adultConfirmed).toBe(true);
    h.setAuth({ status: 'signed-in', user: { id: 'account-B' } });
    const beforeEffect = h.render();
    expect(beforeEffect.key).not.toBe(previous.key);
    expect(beforeEffect.props.value.state).toMatchObject({ hydrated: false, adultConfirmed: false, safetyMode: false });
    previous.props.value.dispatch(journal('old handler'));
    await expect(previous.props.value.deleteLocalSnapshot()).rejects.toThrow();
    expect(h.storage.setItem).not.toHaveBeenCalled();
    expect(h.storage.removeItem).not.toHaveBeenCalled();
    h.commit();
    await vi.waitFor(() => expect(h.render().props.value.state.safetyMode).toBe(true));
    expect(h.render().props.value.state.adultConfirmed).toBe(false);
    h.setAuth({ status: 'loading', user: null });
    expect(h.render().props.value.state.hydrated).toBe(false);
    h.commit();
    expect(h.storage.getItem).not.toHaveBeenCalledWith(GUEST_SNAPSHOT_KEY);
  });
});
