export type AuthStorage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

type SecureBackend = {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
};

type Manifest = { version: 1; generation: string; count: number };
const CHUNK_POINTS = 300; // At most 1200 UTF-8 bytes, below historical iOS limits.
const MAX_CHUNKS = 256;
let generationCounter = 0;

/** Every chunk and its manifest live in SecureStore; no plaintext is put in AsyncStorage.
 * A new manifest is committed only after all its chunks have been written. */
export function createSecureAuthStorage(backend: SecureBackend, onError: () => void = () => {}): AuthStorage {
  const queues = new Map<string, Promise<unknown>>();
  const run = <T,>(key: string, operation: () => Promise<T>): Promise<T> => {
    const previous = queues.get(key) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(operation).catch((error: unknown) => {
      onError();
      throw error;
    });
    queues.set(key, current);
    void current.finally(() => { if (queues.get(key) === current) queues.delete(key); }).catch(() => {});
    return current;
  };
  const manifestKey = (key: string) => `${key}.manifest`;
  const chunkKey = (key: string, manifest: Manifest, i: number) => `${key}.${manifest.generation}.${i}`;
  async function readManifest(key: string): Promise<Manifest | null> {
    const raw = await backend.getItemAsync(manifestKey(key));
    if (raw === null) return null;
    let value: Partial<Manifest>;
    try { value = JSON.parse(raw) as Partial<Manifest>; } catch { throw new Error('Secure session data is unreadable.'); }
    if (value.version !== 1 || typeof value.generation !== 'string' || !/^[a-z0-9]+$/.test(value.generation) ||
        !Number.isInteger(value.count) || value.count! < 1 || value.count! > MAX_CHUNKS) {
      throw new Error('Secure session data is unreadable.');
    }
    return value as Manifest;
  }
  async function deleteChunks(key: string, manifest: Manifest): Promise<void> {
    for (let i = 0; i < manifest.count; i++) await backend.deleteItemAsync(chunkKey(key, manifest, i));
  }
  return {
    getItem(key) {
      return run(key, async () => {
        const manifest = await readManifest(key);
        if (!manifest) return null;
        const parts: string[] = [];
        for (let i = 0; i < manifest.count; i++) {
          const part = await backend.getItemAsync(chunkKey(key, manifest, i));
          if (part === null) throw new Error('Secure session data is incomplete.');
          parts.push(part);
        }
        return parts.join('');
      });
    },
    setItem(key, value) {
      return run(key, async () => {
        const old = await readManifest(key);
        const points = Array.from(value);
        const count = Math.max(1, Math.ceil(points.length / CHUNK_POINTS));
        if (count > MAX_CHUNKS) throw new Error('Session is too large for secure storage.');
        const manifest: Manifest = { version: 1, generation: `${Date.now().toString(36)}${(++generationCounter).toString(36)}`, count };
        try {
          for (let i = 0; i < count; i++) {
            await backend.setItemAsync(chunkKey(key, manifest, i), points.slice(i * CHUNK_POINTS, (i + 1) * CHUNK_POINTS).join(''));
          }
          await backend.setItemAsync(manifestKey(key), JSON.stringify(manifest));
        } catch (error) {
          // Native writes can fail after committing. Do not destroy the new chunks
          // unless a reread proves their manifest was not committed.
          try {
            const current = await readManifest(key);
            if (current?.generation !== manifest.generation) await deleteChunks(key, manifest);
          } catch { onError(); }
          throw error;
        }
        // Cleanup failure is reported even though the newly committed session is usable.
        if (old) { try { await deleteChunks(key, old); } catch { onError(); } }
      });
    },
    removeItem(key) {
      return run(key, async () => {
        const old = await readManifest(key);
        if (old) await deleteChunks(key, old);
        await backend.deleteItemAsync(manifestKey(key));
      });
    },
  };
}

/** Web credentials stay in this JavaScript runtime only, and are lost on reload. */
export function createMemoryAuthStorage(): AuthStorage {
  const values = new Map<string, string>();
  return {
    async getItem(key) { return values.get(key) ?? null; },
    async setItem(key, value) { values.set(key, value); },
    async removeItem(key) { values.delete(key); },
  };
}
