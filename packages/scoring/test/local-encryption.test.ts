import { randomBytes as nodeRandomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  createDeviceKeyProvider, createEncryptedSnapshotStorage, decryptSnapshot, encryptSnapshot, ENCRYPTED_PREFIX,
  fromBase64, isEncryptedSnapshot, KEY_BYTES, toBase64, utf8Decode, utf8Encode,
} from '../../../apps/mobile/src/state/encrypted-storage';
import { createAccountSnapshotStore, GUEST_SNAPSHOT_KEY, type KeyedSnapshotStorage } from '../../../apps/mobile/src/state/persistence';
import { hidesContent, initialLockState, lockReducer, showsLockScreen, type LockState } from '../../../apps/mobile/src/lock/model';

const random = (n: number) => new Uint8Array(nodeRandomBytes(n));
const key = () => random(KEY_BYTES);

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const storage: KeyedSnapshotStorage = {
    getItem: vi.fn(async (k: string) => values.get(k) ?? null),
    setItem: vi.fn(async (k: string, v: string) => { values.set(k, v); }),
    removeItem: vi.fn(async (k: string) => { values.delete(k); }),
  };
  return { storage, values };
}

function memoryKeystore() {
  const values = new Map<string, string>();
  return {
    values,
    getItemAsync: vi.fn(async (k: string) => values.get(k) ?? null),
    setItemAsync: vi.fn(async (k: string, v: string) => { values.set(k, v); }),
  };
}

describe('encoding helpers', () => {
  it('round-trips UTF-8 text, including emoji and accents', () => {
    const text = 'Journal: “I felt heard” — día 3 🌱';
    expect(utf8Decode(utf8Encode(text))).toBe(text);
    expect(Array.from(utf8Encode('é'))).toEqual([0xc3, 0xa9]);
  });
  it('rejects malformed UTF-8 and lone surrogates instead of guessing', () => {
    expect(() => utf8Decode(Uint8Array.from([0xc3]))).toThrow();
    expect(() => utf8Encode('\ud800')).toThrow();
  });
  it('round-trips base64 for every padding length and rejects junk', () => {
    for (let n = 0; n < 40; n++) {
      const bytes = random(n);
      expect(fromBase64(toBase64(bytes))).toEqual(bytes);
      expect(toBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
    }
    expect(() => fromBase64('abc')).toThrow();
    expect(() => fromBase64('ab!=')).toThrow();
  });
});

describe('sealed snapshots', () => {
  it('round-trips and never stores the plaintext', () => {
    const k = key();
    const sealed = encryptSnapshot(k, 'scope-a', '{"journal":["secret words"]}', random);
    expect(isEncryptedSnapshot(sealed)).toBe(true);
    expect(sealed).not.toContain('secret');
    expect(decryptSnapshot(k, 'scope-a', sealed)).toBe('{"journal":["secret words"]}');
  });
  it('uses a fresh nonce each time', () => {
    const k = key();
    expect(encryptSnapshot(k, 's', 'same', random)).not.toBe(encryptSnapshot(k, 's', 'same', random));
  });
  it('fails on a wrong key, another namespace, or any altered byte', () => {
    const k = key();
    const sealed = encryptSnapshot(k, 'account-a', 'private', random);
    expect(() => decryptSnapshot(key(), 'account-a', sealed)).toThrow();
    expect(() => decryptSnapshot(k, 'account-b', sealed)).toThrow();
    const body = fromBase64(sealed.slice(ENCRYPTED_PREFIX.length));
    body[body.length - 1] = body[body.length - 1]! ^ 1;
    expect(() => decryptSnapshot(k, 'account-a', ENCRYPTED_PREFIX + toBase64(body))).toThrow();
    expect(() => decryptSnapshot(k, 'account-a', ENCRYPTED_PREFIX + 'AAAA')).toThrow();
  });
  it('refuses keys of the wrong length and a broken random source', () => {
    expect(() => encryptSnapshot(random(16), 's', 'x', random)).toThrow();
    expect(() => encryptSnapshot(key(), 's', 'x', () => new Uint8Array(3))).toThrow();
  });
});

describe('device key provider', () => {
  it('creates one key when none exists, stores it, then reuses it', async () => {
    const keystore = memoryKeystore();
    const provider = createDeviceKeyProvider(keystore, random);
    const [a, b] = await Promise.all([provider(), provider()]);
    expect(a).toEqual(b);
    expect(keystore.setItemAsync).toHaveBeenCalledTimes(1);
    const again = createDeviceKeyProvider(keystore, random);
    expect(await again()).toEqual(a);
    expect(keystore.setItemAsync).toHaveBeenCalledTimes(1);
  });
  it('never replaces a key after a failed read, and can retry later', async () => {
    const keystore = memoryKeystore();
    keystore.getItemAsync.mockRejectedValueOnce(new Error('keystore busy'));
    const provider = createDeviceKeyProvider(keystore, random);
    await expect(provider()).rejects.toThrow('keystore busy');
    expect(keystore.setItemAsync).not.toHaveBeenCalled();
    await expect(provider()).resolves.toHaveLength(KEY_BYTES);
  });
  it('rejects a corrupted stored key instead of overwriting it', async () => {
    const keystore = memoryKeystore();
    keystore.values.set('repair.snapshot-key.v1', toBase64(random(5)));
    await expect(createDeviceKeyProvider(keystore, random)()).rejects.toThrow();
    expect(keystore.setItemAsync).not.toHaveBeenCalled();
  });
  it('fails if the keystore did not keep the new key', async () => {
    const keystore = memoryKeystore();
    keystore.setItemAsync.mockImplementationOnce(async () => {});
    await expect(createDeviceKeyProvider(keystore, random)()).rejects.toThrow('not saved');
  });
});

describe('encrypted snapshot storage', () => {
  it('seals writes and opens reads', async () => {
    const { storage, values } = memoryStorage();
    const k = key();
    const sealed = createEncryptedSnapshotStorage(storage, async () => k, random);
    await sealed.setItem('scope', '{"a":1}');
    expect(values.get('scope')!.startsWith(ENCRYPTED_PREFIX)).toBe(true);
    expect(await sealed.getItem('scope')).toBe('{"a":1}');
    await sealed.removeItem('scope');
    expect(values.has('scope')).toBe(false);
    expect(await sealed.getItem('scope')).toBeNull();
  });
  it('does not touch the keystore when nothing is saved yet', async () => {
    const { storage } = memoryStorage();
    const getKey = vi.fn(async () => key());
    expect(await createEncryptedSnapshotStorage(storage, getKey, random).getItem('scope')).toBeNull();
    expect(getKey).not.toHaveBeenCalled();
  });
  it('reads an older plaintext snapshot once and rewrites it sealed', async () => {
    const { storage, values } = memoryStorage({ scope: '{"legacy":true}' });
    const k = key();
    const sealed = createEncryptedSnapshotStorage(storage, async () => k, random);
    expect(await sealed.getItem('scope')).toBe('{"legacy":true}');
    expect(values.get('scope')).not.toContain('legacy');
    expect(decryptSnapshot(k, 'scope', values.get('scope')!)).toBe('{"legacy":true}');
  });
  it('returns plaintext if the sealed rewrite fails, reports it, and retries until sealed', async () => {
    const { storage, values } = memoryStorage({ scope: '{"legacy":true}' });
    vi.mocked(storage.setItem).mockRejectedValueOnce(new Error('disk full')).mockRejectedValueOnce(new Error('disk full'));
    const timers: (() => void)[] = [];
    const k = key();
    const sealed = createEncryptedSnapshotStorage(storage, async () => k, random, { retryDelaysMs: [1, 1, 1], schedule: (run) => { timers.push(run); } });
    expect(await sealed.getItem('scope')).toBe('{"legacy":true}');
    expect(sealed.plaintextPending()).toBe(true);
    timers.shift()!();
    await vi.waitFor(() => expect(timers).toHaveLength(1));
    expect(sealed.plaintextPending()).toBe(true);
    timers.shift()!();
    await vi.waitFor(() => expect(sealed.plaintextPending()).toBe(false));
    expect(decryptSnapshot(k, 'scope', values.get('scope')!)).toBe('{"legacy":true}');
  });
  it('notifies subscribers when a retry seals the snapshot, so the notice refreshes', async () => {
    const { storage } = memoryStorage({ scope: '{"legacy":true}' });
    vi.mocked(storage.setItem).mockRejectedValueOnce(new Error('disk full'));
    const timers: (() => void)[] = [];
    const sealed = createEncryptedSnapshotStorage(storage, async () => key(), random, { retryDelaysMs: [1], schedule: (run) => { timers.push(run); } });
    const seen: boolean[] = [];
    const unsubscribe = sealed.subscribePending(() => { seen.push(sealed.plaintextPending()); });
    await sealed.getItem('scope');
    expect(seen).toEqual([true]);
    timers.shift()!();
    await vi.waitFor(() => expect(seen).toEqual([true, false]));
    unsubscribe();
    await sealed.setItem('scope', '{}');
    expect(seen).toEqual([true, false]);
  });
  it('does not notify when nothing changes', async () => {
    const { storage } = memoryStorage();
    const k = key();
    const sealed = createEncryptedSnapshotStorage(storage, async () => k, random);
    const listener = vi.fn();
    sealed.subscribePending(listener);
    await sealed.setItem('scope', '{}');
    await sealed.getItem('scope');
    await sealed.removeItem('scope');
    expect(listener).not.toHaveBeenCalled();
  });
  it('never lets a retry replace a newer save', async () => {
    const { storage, values } = memoryStorage({ scope: '{"legacy":true}' });
    vi.mocked(storage.setItem).mockRejectedValueOnce(new Error('disk full'));
    const timers: (() => void)[] = [];
    const k = key();
    const sealed = createEncryptedSnapshotStorage(storage, async () => k, random, { retryDelaysMs: [1], schedule: (run) => { timers.push(run); } });
    await sealed.getItem('scope');
    await sealed.setItem('scope', '{"newer":true}');
    expect(sealed.plaintextPending()).toBe(false);
    timers.shift()?.();
    await new Promise((r) => setTimeout(r, 10));
    expect(decryptSnapshot(k, 'scope', values.get('scope')!)).toBe('{"newer":true}');
  });
  it('stops retrying after its last delay', async () => {
    const { storage } = memoryStorage({ scope: '{"legacy":true}' });
    vi.mocked(storage.setItem).mockRejectedValue(new Error('disk full'));
    const timers: (() => void)[] = [];
    const sealed = createEncryptedSnapshotStorage(storage, async () => key(), random, { retryDelaysMs: [1, 1], schedule: (run) => { timers.push(run); } });
    expect(await sealed.getItem('scope')).toBe('{"legacy":true}');
    timers.shift()!();
    await vi.waitFor(() => expect(timers).toHaveLength(1));
    timers.shift()!();
    await new Promise((r) => setTimeout(r, 10));
    expect(timers).toHaveLength(0);
    expect(sealed.plaintextPending()).toBe(true);
  });
  it('fails closed without overwriting data it cannot open', async () => {
    const original = encryptSnapshot(key(), GUEST_SNAPSHOT_KEY, '{"adultConfirmed":true}', random);
    const { storage, values } = memoryStorage({ [GUEST_SNAPSHOT_KEY]: original });
    const sealed = createEncryptedSnapshotStorage(storage, async () => key(), random);
    const store = createAccountSnapshotStore(sealed, 2000);
    store.select(GUEST_SNAPSHOT_KEY);
    await vi.waitFor(() => expect(store.getSnapshot().snapshot.storageStatus).toBe('read-error'));
    store.dispatch(store.getSnapshot().generation, { type: 'confirmAdult' });
    expect(values.get(GUEST_SNAPSHOT_KEY)).toBe(original);
    store.deactivate();
  });
  it('works end to end with the account snapshot store', async () => {
    const { storage, values } = memoryStorage();
    const k = key();
    const sealed = createEncryptedSnapshotStorage(storage, async () => k, random);
    const store = createAccountSnapshotStore(sealed, 2000);
    store.select(GUEST_SNAPSHOT_KEY);
    await vi.waitFor(() => expect(store.getSnapshot().snapshot.storageStatus).toBe('ready'));
    store.dispatch(store.getSnapshot().generation, { type: 'confirmAdult' });
    await vi.waitFor(() => expect(values.has(GUEST_SNAPSHOT_KEY)).toBe(true));
    expect(JSON.parse(decryptSnapshot(k, GUEST_SNAPSHOT_KEY, values.get(GUEST_SNAPSHOT_KEY)!)).adultConfirmed).toBe(true);
    store.deactivate();
  });
});

describe('app lock state', () => {
  const run = (...events: Parameters<typeof lockReducer>[1][]) => events.reduce<LockState>(lockReducer, initialLockState);

  it('covers the app until the saved setting is read', () => {
    expect(showsLockScreen(initialLockState)).toBe(true);
    expect(showsLockScreen(run({ type: 'loaded', enabled: false }))).toBe(false);
    expect(showsLockScreen(run({ type: 'loaded', enabled: true }))).toBe(true);
  });
  it('stays locked if the setting cannot be read, until a retry succeeds', () => {
    const failed = run({ type: 'loadFailed' });
    expect(failed.status).toBe('error');
    expect(showsLockScreen(failed)).toBe(true);
    expect(lockReducer(failed, { type: 'unlocked' }).status).toBe('error');
    expect(lockReducer(failed, { type: 'retry' }).status).toBe('checking');
  });
  it('relocks when the app goes to the background, but not while the unlock prompt is open', () => {
    const open = run({ type: 'loaded', enabled: true }, { type: 'unlocked' });
    expect(open.status).toBe('unlocked');
    const prompt = lockReducer(open, { type: 'appState', value: 'inactive' });
    expect(prompt.status).toBe('unlocked');
    expect(hidesContent(prompt)).toBe(true);
    expect(hidesContent(lockReducer(prompt, { type: 'appState', value: 'active' }))).toBe(false);
    const away = lockReducer(open, { type: 'appState', value: 'background' });
    expect(away.status).toBe('locked');
    expect(showsLockScreen(lockReducer(away, { type: 'appState', value: 'active' }))).toBe(true);
  });
  it('never covers or locks when the lock is off', () => {
    const off = run({ type: 'loaded', enabled: false }, { type: 'appState', value: 'background' });
    expect(off.status).toBe('off');
    expect(hidesContent(off)).toBe(false);
    expect(lockReducer(off, { type: 'unlocked' }).status).toBe('off');
  });
  it('turning on keeps this session open; turning off clears the lock', () => {
    const on = run({ type: 'loaded', enabled: false }, { type: 'enabled' });
    expect(on.status).toBe('unlocked');
    expect(lockReducer(on, { type: 'disabled' }).status).toBe('off');
    // Enabling from a locked or unread state is ignored.
    expect(lockReducer(initialLockState, { type: 'enabled' }).status).toBe('checking');
  });
});
