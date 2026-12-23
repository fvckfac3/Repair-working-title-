import { initialState, parseStoredState, reducer, type Action, type AppState } from './model';

/** Serialize writes and retain the newest snapshot after a failed write. */
export function createPersistenceQueue(
  write: (snapshot: string) => Promise<void>,
  onError: () => void,
  onSaved: () => void,
) {
  let pending: string | null = null;
  let writing: Promise<void> | null = null;
  let activeWrite: { snapshot: string; succeeded: boolean } | null = null;
  let deleting = false;
  let removal: Promise<void> | null = null;
  let closed = false;

  function flush(): void {
    if (closed || writing || deleting || pending === null) return;
    const run = async () => {
      while (pending !== null && !deleting) {
        const snapshot: string = pending;
        const attempt = { snapshot, succeeded: false };
        activeWrite = attempt;
        try {
          await write(snapshot);
          attempt.succeeded = true;
        } catch {
          return false;
        }
        // A newer snapshot may have arrived while this write was in flight.
        if (pending === snapshot) pending = null;
      }
      return true;
    };
    writing = run().then((success) => {
      writing = null;
      activeWrite = null;
      if (!success) onError();
      else if (!deleting && pending !== null) flush();
      else if (!deleting) onSaved();
    });
  }

  return {
    enqueue(snapshot: string) {
      if (deleting || closed) return;
      pending = snapshot;
      flush();
    },
    retry() { flush(); },
    /** Prevent new writes, and wait for an already-started write/removal to settle. */
    close(): Promise<void> {
      closed = true;
      const operation = removal ?? writing;
      return operation ? operation.then(() => {}, () => {}) : Promise.resolve();
    },
    /** Discard queued snapshots and wait for any in-flight write before removal. */
    remove(remove: () => Promise<void>): Promise<void> {
      if (removal) return removal;
      deleting = true;
      const previousPending = pending;
      pending = null;
      const currentWrite = writing;
      const currentAttempt = activeWrite;
      removal = (async () => {
        // Always yield so removal is assigned before synchronous failures are handled.
        await Promise.resolve();
        try {
          if (currentWrite) await currentWrite;
          await remove();
        } catch (error) {
          // Do not lose unsaved changes if removal fails; a later retry can save them.
          pending = currentAttempt?.succeeded && currentAttempt.snapshot === previousPending ? null : previousPending;
          if (pending !== null) onError();
          throw error;
        } finally {
          deleting = false;
          removal = null;
        }
      })();
      return removal;
    },
  };
}

export type StorageStatus = 'loading' | 'ready' | 'read-error' | 'write-error';
type UserAction = Exclude<Action, { type: 'hydrate' | 'reset' }>;
type Snapshot = { state: AppState; storageStatus: StorageStatus; deleting: boolean; deletionResult: 'idle' | 'success' | 'error' };
type UnsavedRecovery = { take: () => AppState | undefined; discard: () => void };

/** Coordinates hydration, edits and confirmed removal for one local snapshot. */
export function createLocalSnapshotStore(storage: {
  read: () => Promise<string | null>;
  write: (snapshot: string) => Promise<void>;
  remove: () => Promise<void>;
}, readTimeoutMs = 8000, recovery?: UnsavedRecovery) {
  let snapshot: Snapshot = { state: initialState, storageStatus: 'loading', deleting: false, deletionResult: 'idle' };
  const listeners = new Set<() => void>();
  let readGeneration = 0;
  let readTimeout: ReturnType<typeof setTimeout> | undefined;
  let removal: Promise<void> | null = null;
  let serializationError = false;
  let retired = false;

  const update = (changes: Partial<Snapshot>) => {
    snapshot = { ...snapshot, ...changes };
    listeners.forEach((listener) => listener());
  };
  const invalidateRead = () => {
    readGeneration += 1;
    if (readTimeout !== undefined) clearTimeout(readTimeout);
    readTimeout = undefined;
  };
  const queue = createPersistenceQueue(
    storage.write,
    () => update({ storageStatus: 'write-error' }),
    () => { if (!serializationError) update({ storageStatus: 'ready' }); },
  );

  const saveState = (state: AppState) => {
    try {
      const { hydrated: _ignored, ...persisted } = state;
      const serialized = JSON.stringify(persisted);
      serializationError = false;
      queue.enqueue(serialized);
    } catch {
      serializationError = true;
      update({ storageStatus: 'write-error' });
    }
  };

  const startRead = () => {
    if (retired || snapshot.deleting || snapshot.state.hydrated) return;
    invalidateRead();
    const generation = readGeneration;
    update({ storageStatus: 'loading' });
    readTimeout = setTimeout(() => {
      if (generation !== readGeneration) return;
      invalidateRead();
      update({ storageStatus: 'read-error' });
    }, readTimeoutMs);
    Promise.resolve().then(storage.read).then((json) => {
      const saved = parseStoredState(json);
      if (generation !== readGeneration) return;
      invalidateRead();
      // Failed in-memory edits may be restored only after this namespace's own
      // disk read succeeds. Expose them as unsaved, never silently overwrite disk.
      const unsaved = recovery?.take();
      serializationError = !!unsaved;
      update({ state: unsaved ?? reducer(initialState, { type: 'hydrate', state: saved }), storageStatus: unsaved ? 'write-error' : 'ready' });
    }).catch(() => {
      if (generation !== readGeneration) return;
      invalidateRead();
      update({ storageStatus: 'read-error' });
    });
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start: startRead,
    stop: invalidateRead,
    /** Permanently detach this identity; writes already underway retain their original key. */
    retire() {
      retired = true;
      invalidateRead();
      const closed = queue.close();
      // Also wait for the store's deletion completion handler to update status.
      return removal ? Promise.all([closed, removal.then(() => {}, () => {})]).then(() => {}) : closed;
    },
    dispatch(action: UserAction) {
      if (retired || snapshot.deleting) return;
      const state = reducer(snapshot.state, action);
      if (state === snapshot.state) return;
      update({ state });
      if (!state.hydrated) return;
      saveState(state);
    },
    retryStorage() {
      if (retired || snapshot.deleting) return;
      if (snapshot.storageStatus === 'read-error') startRead();
      else if (snapshot.storageStatus === 'write-error') {
        if (serializationError) saveState(snapshot.state);
        else queue.retry();
      }
    },
    clearDeletionResult() {
      if (!retired && !snapshot.deleting && snapshot.deletionResult !== 'idle') update({ deletionResult: 'idle' });
    },
    /** Call only after the user has explicitly confirmed deletion. */
    deleteLocalSnapshot(): Promise<void> {
      if (retired) return Promise.reject(new Error('Snapshot identity is no longer active'));
      if (removal) return removal;
      invalidateRead();
      update({ deleting: true, deletionResult: 'idle' });
      removal = queue.remove(storage.remove).then(() => {
        serializationError = false;
        recovery?.discard();
        update({ state: reducer(initialState, { type: 'hydrate', state: {} }), storageStatus: 'ready', deleting: false, deletionResult: 'success' });
      }, (error) => {
        // A canceled or failed read must stay fail-closed after a failed removal.
        update({ storageStatus: snapshot.state.hydrated ? snapshot.storageStatus : 'read-error', deleting: false, deletionResult: 'error' });
        throw error;
      }).finally(() => { removal = null; });
      return removal;
    },
  };
}

/**
 * The old anonymous snapshot is the guest namespace, not an account snapshot.
 * It is never migrated, uploaded, or deleted on sign-in/sign-out. To recover it,
 * sign out (or use an unconfigured build) on the same device and use guest mode;
 * first make a safe device backup if needed. Guest deletion is a separate,
 * explicit confirmation and does not delete account snapshots. There is no
 * automatic account import. Native builds seal snapshots through
 * encrypted-storage.ts before they reach AsyncStorage; web snapshots are plaintext.
 */
export const GUEST_SNAPSHOT_KEY = 'repair/state/v1';
const ACCOUNT_KEY_PREFIX = 'repair/state/v2/account/';

// SHA-256 is synchronous and platform-independent, so even a non-UUID auth id
// does not appear literally (e.g. an email) in a storage key. This is not
// encryption: low-entropy ids can be guessed, and device access exposes data.
// Auth providers should supply stable, opaque, non-reassigned user IDs.
function sha256(input: string): string {
  const encoded = encodeURIComponent(input); // rejects malformed UTF-16 instead of merging identities
  const bytes: number[] = [];
  for (let i = 0; i < encoded.length; i++) {
    if (encoded[i] === '%') {
      bytes.push(parseInt(encoded.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(encoded.charCodeAt(i));
  }
  const bits = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const high = Math.floor(bits / 0x100000000);
  const low = bits >>> 0;
  for (let i = 3; i >= 0; i--) bytes.push((high >>> (i * 8)) & 255);
  for (let i = 3; i >= 0; i--) bytes.push((low >>> (i * 8)) & 255);
  const k = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const rotr = (n: number, bits: number) => (n >>> bits) | (n << (32 - bits));
  for (let offset = 0; offset < bytes.length; offset += 64) {
    const w = new Array<number>(64);
    for (let i = 0; i < 16; i++) {
      const p = offset + i * 4;
      w[i] = ((bytes[p]! << 24) | (bytes[p + 1]! << 16) | (bytes[p + 2]! << 8) | bytes[p + 3]!) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15]!; const y = w[i - 2]!;
      const s0 = rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3);
      const s1 = rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + s1 + ch + k[i]! + w[i]!) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    const v = [a, b, c, d, e, f, g, hh];
    for (let i = 0; i < 8; i++) h[i] = (h[i]! + v[i]!) >>> 0;
  }
  return h.map((n) => n.toString(16).padStart(8, '0')).join('');
}

export type SnapshotAuth = {
  status: 'loading' | 'signed-out' | 'signed-in' | 'unconfigured';
  user: { id: string } | null;
};

/** Null means identity is unknown or invalid: fail closed without touching storage. */
export function snapshotScopeForAuth(auth: SnapshotAuth): string | null {
  if (auth.status === 'signed-out' || auth.status === 'unconfigured') return GUEST_SNAPSHOT_KEY;
  if (auth.status !== 'signed-in' || typeof auth.user?.id !== 'string' || !auth.user.id || auth.user.id.length > 4096) return null;
  try {
    return ACCOUNT_KEY_PREFIX + sha256(auth.user.id);
  } catch {
    return null;
  }
}

export type KeyedSnapshotStorage = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
};

const blockedSnapshot: Snapshot = { state: initialState, storageStatus: 'loading', deleting: false, deletionResult: 'idle' };
type ScopedSnapshot = { scope: string | null; generation: number; snapshot: Snapshot };

// The same storage adapter may outlive a provider remount while its IO finishes.
const storageBarriers = new WeakMap<KeyedSnapshotStorage, Map<string, Promise<void>>>();
const storageUnsaved = new WeakMap<KeyedSnapshotStorage, Map<string, AppState>>();

/**
 * One coordinator must live for the lifetime of the mounted StoreProvider.
 * Switching hides the old snapshot immediately; a retired store can finish only
 * against the key it captured. Re-entry to that key waits for its earlier writes
 * and confirmed deletion before reading, including across repeated switches.
 * A hung operation makes re-entry time out fail-closed, not read stale data.
 */
export function createAccountSnapshotStore(storage: KeyedSnapshotStorage, readTimeoutMs = 8000) {
  const listeners = new Set<() => void>();
  let barriers = storageBarriers.get(storage);
  if (!barriers) {
    barriers = new Map<string, Promise<void>>();
    storageBarriers.set(storage, barriers);
  }
  const namespaceBarriers = barriers;
  let unsaved = storageUnsaved.get(storage);
  if (!unsaved) {
    unsaved = new Map<string, AppState>();
    storageUnsaved.set(storage, unsaved);
  }
  const unsavedByScope = unsaved;
  let current: {
    scope: string;
    generation: number;
    predecessor: Promise<void>;
    store: ReturnType<typeof createLocalSnapshotStore>;
    unsubscribe: () => void;
  } | null = null;
  let generation = 0;
  let published: ScopedSnapshot = { scope: null, generation, snapshot: blockedSnapshot };
  const publish = (next: ScopedSnapshot) => {
    published = next;
    listeners.forEach((listener) => listener());
  };

  const retire = () => {
    if (!current) return;
    const old = current;
    current = null;
    old.unsubscribe();
    // Keep the predecessor even if this generation never managed to read it.
    const barrier = Promise.all([old.predecessor, old.store.retire()]).then(() => {
      const last = old.store.getSnapshot();
      if (last.state.hydrated && last.storageStatus === 'write-error') unsavedByScope.set(old.scope, last.state);
    });
    namespaceBarriers.set(old.scope, barrier);
    void barrier.then(() => { if (namespaceBarriers.get(old.scope) === barrier) namespaceBarriers.delete(old.scope); });
  };

  function select(scope: string | null) {
    if (current && current.scope === scope) return;
    retire();
    const nextGeneration = ++generation;
    if (scope === null) {
      publish({ scope: null, generation: nextGeneration, snapshot: blockedSnapshot });
      return;
    }
    const predecessor = namespaceBarriers.get(scope) ?? Promise.resolve();
    const store = createLocalSnapshotStore({
      read: async () => { await predecessor; return storage.getItem(scope); },
      write: async (value) => { await predecessor; await storage.setItem(scope, value); },
      remove: async () => { await predecessor; await storage.removeItem(scope); },
    }, readTimeoutMs, {
      take: () => {
        const saved = unsavedByScope.get(scope);
        unsavedByScope.delete(scope);
        return saved;
      },
      discard: () => { unsavedByScope.delete(scope); },
    });
    const unsubscribe = store.subscribe(() => {
      if (current?.generation === nextGeneration) publish({ scope, generation: nextGeneration, snapshot: store.getSnapshot() });
    });
    current = { scope, generation: nextGeneration, predecessor, store, unsubscribe };
    publish({ scope, generation: nextGeneration, snapshot: store.getSnapshot() });
    store.start();
  }

  const forGeneration = (expected: number) => current?.generation === expected ? current.store : null;
  return {
    getSnapshot: () => published,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    select,
    deactivate() { select(null); },
    dispatch(expected: number, action: UserAction) { forGeneration(expected)?.dispatch(action); },
    retryStorage(expected: number) { forGeneration(expected)?.retryStorage(); },
    clearDeletionResult(expected: number) { forGeneration(expected)?.clearDeletionResult(); },
    deleteLocalSnapshot(expected: number): Promise<void> {
      const store = forGeneration(expected);
      return store ? store.deleteLocalSnapshot() : Promise.reject(new Error('Snapshot identity is no longer active'));
    },
  };
}
