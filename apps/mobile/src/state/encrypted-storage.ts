import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

import type { KeyedSnapshotStorage } from './persistence';

/**
 * Application-level encryption for local snapshots on native builds.
 *
 * Each snapshot is sealed with XChaCha20-Poly1305 under a random 256-bit device
 * key kept in the platform keystore (expo-secure-store). The storage key (the
 * snapshot's namespace) is authenticated as associated data, so a sealed
 * snapshot cannot be moved to another account's namespace and still open.
 *
 * Limits: this protects data at rest in AsyncStorage from someone who copies
 * the app's files or a backup without the keystore. It does not protect data
 * while the app is open, from someone who can unlock the device, or from a
 * compromised device. It has not had an independent security review.
 */
export const ENCRYPTED_PREFIX = 'repair-enc:v1:';
export const KEY_BYTES = 32;
const NONCE_BYTES = 24;

export type RandomBytes = (count: number) => Uint8Array;
export type KeyProvider = () => Promise<Uint8Array>;

export function utf8Encode(text: string): Uint8Array {
  // encodeURIComponent rejects lone surrogates instead of silently replacing them.
  const encoded = encodeURIComponent(text);
  const bytes: number[] = [];
  for (let i = 0; i < encoded.length; i++) {
    if (encoded[i] === '%') {
      bytes.push(parseInt(encoded.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(encoded.charCodeAt(i));
  }
  return Uint8Array.from(bytes);
}

export function utf8Decode(bytes: Uint8Array): string {
  let escaped = '';
  for (const byte of bytes) escaped += `%${byte.toString(16).padStart(2, '0')}`;
  // decodeURIComponent throws on malformed UTF-8 rather than guessing.
  return decodeURIComponent(escaped);
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!, b = bytes[i + 1], c = bytes[i + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!;
    out += b === undefined ? '=' : B64[(n >> 6) & 63]!;
    out += c === undefined ? '=' : B64[n & 63]!;
  }
  return out;
}

export function fromBase64(text: string): Uint8Array {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw new Error('Invalid base64.');
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((text.length / 4) * 3 - padding);
  let o = 0;
  for (let i = 0; i < text.length; i += 4) {
    const n = (B64.indexOf(text[i]!) << 18) | (B64.indexOf(text[i + 1]!) << 12) |
      ((text[i + 2] === '=' ? 0 : B64.indexOf(text[i + 2]!)) << 6) | (text[i + 3] === '=' ? 0 : B64.indexOf(text[i + 3]!));
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

export const isEncryptedSnapshot = (stored: string) => stored.startsWith(ENCRYPTED_PREFIX);

function checkKey(key: Uint8Array) {
  if (!(key instanceof Uint8Array) || key.length !== KEY_BYTES) throw new Error('Invalid snapshot key.');
}

export function encryptSnapshot(key: Uint8Array, scope: string, plaintext: string, randomBytes: RandomBytes): string {
  checkKey(key);
  const nonce = randomBytes(NONCE_BYTES);
  if (!(nonce instanceof Uint8Array) || nonce.length !== NONCE_BYTES) throw new Error('Random source failed.');
  const sealed = xchacha20poly1305(key, nonce, utf8Encode(scope)).encrypt(utf8Encode(plaintext));
  const combined = new Uint8Array(nonce.length + sealed.length);
  combined.set(nonce);
  combined.set(sealed, nonce.length);
  return ENCRYPTED_PREFIX + toBase64(combined);
}

/** Throws if the data was altered, sealed under another key, or belongs to another namespace. */
export function decryptSnapshot(key: Uint8Array, scope: string, stored: string): string {
  checkKey(key);
  if (!isEncryptedSnapshot(stored)) throw new Error('Not an encrypted snapshot.');
  const combined = fromBase64(stored.slice(ENCRYPTED_PREFIX.length));
  if (combined.length < NONCE_BYTES + 16) throw new Error('Encrypted snapshot is truncated.');
  const nonce = combined.subarray(0, NONCE_BYTES);
  const opened = xchacha20poly1305(key, nonce, utf8Encode(scope)).decrypt(combined.subarray(NONCE_BYTES));
  return utf8Decode(opened);
}

type KeyBackend = {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
};

export const DEVICE_KEY_NAME = 'repair.snapshot-key.v1';

/**
 * Loads the device key, creating it only when the keystore positively reports
 * that none exists. A failed read never creates a replacement key, because that
 * would make existing encrypted snapshots unreadable.
 */
export function createDeviceKeyProvider(backend: KeyBackend, randomBytes: RandomBytes, keyName = DEVICE_KEY_NAME): KeyProvider {
  let pending: Promise<Uint8Array> | null = null;
  const load = async () => {
    const existing = await backend.getItemAsync(keyName);
    if (existing !== null) {
      const key = fromBase64(existing);
      checkKey(key);
      return key;
    }
    const created = randomBytes(KEY_BYTES);
    checkKey(created);
    const encoded = toBase64(created);
    await backend.setItemAsync(keyName, encoded);
    // Confirm the keystore kept exactly this key before anything is sealed with it.
    if (await backend.getItemAsync(keyName) !== encoded) throw new Error('Snapshot key was not saved.');
    return created;
  };
  return () => {
    if (!pending) {
      pending = load();
      pending.catch(() => { pending = null; });
    }
    return pending;
  };
}

export type EncryptedSnapshotStorage = KeyedSnapshotStorage & {
  /** True while a snapshot read in plaintext has not yet been rewritten sealed. */
  plaintextPending(): boolean;
  /** Called whenever plaintextPending() may have changed, so screens can refresh. */
  subscribePending(listener: () => void): () => void;
};

const DEFAULT_RETRY_DELAYS_MS = [2_000, 10_000, 30_000, 120_000, 600_000];

/**
 * Wraps the snapshot storage so values are sealed before they reach it.
 * An existing plaintext snapshot is read, returned, and rewritten sealed. If
 * that rewrite fails, it is retried with backoff for the rest of the session,
 * and plaintextPending() reports it, until a retry or the next save seals it.
 * Every write for one namespace runs in order, so a retry can never replace a
 * newer save.
 */
export function createEncryptedSnapshotStorage(
  base: KeyedSnapshotStorage,
  getKey: KeyProvider,
  randomBytes: RandomBytes,
  options: { retryDelaysMs?: number[]; schedule?: (run: () => void, ms: number) => void } = {},
): EncryptedSnapshotStorage {
  const retryDelays = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const schedule = options.schedule ?? ((run, ms) => { setTimeout(run, ms); });
  const chains = new Map<string, Promise<unknown>>();
  const pending = new Set<string>();
  const listeners = new Set<() => void>();
  const markPending = (scope: string, on: boolean) => {
    const changed = on ? !pending.has(scope) : pending.has(scope);
    if (on) pending.add(scope); else pending.delete(scope);
    if (changed) listeners.forEach((listener) => listener());
  };

  const serial = <T,>(scope: string, operation: () => Promise<T>): Promise<T> => {
    const previous = chains.get(scope) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(operation);
    chains.set(scope, current);
    void current.finally(() => { if (chains.get(scope) === current) chains.delete(scope); }).catch(() => {});
    return current;
  };

  /** Seal the plaintext only if it is still exactly what is stored. */
  const sealIfUnchanged = (scope: string, plaintext: string) => serial(scope, async () => {
    if (await base.getItem(scope) !== plaintext) return;
    const key = await getKey();
    await base.setItem(scope, encryptSnapshot(key, scope, plaintext, randomBytes));
  });

  const retry = (scope: string, plaintext: string, attempt: number) => {
    if (attempt >= retryDelays.length) return;
    schedule(() => {
      if (!pending.has(scope)) return;
      sealIfUnchanged(scope, plaintext)
        .then(() => { markPending(scope, false); })
        .catch(() => retry(scope, plaintext, attempt + 1));
    }, retryDelays[attempt]!);
  };

  return {
    async getItem(scope) {
      const stored = await serial(scope, () => base.getItem(scope));
      if (stored === null) return null;
      const key = await getKey();
      if (isEncryptedSnapshot(stored)) return decryptSnapshot(key, scope, stored);
      markPending(scope, true);
      try {
        await sealIfUnchanged(scope, stored);
        markPending(scope, false);
      } catch {
        // Keep the readable plaintext and keep trying to seal it.
        retry(scope, stored, 0);
      }
      return stored;
    },
    async setItem(scope, value) {
      await serial(scope, async () => {
        const key = await getKey();
        await base.setItem(scope, encryptSnapshot(key, scope, value, randomBytes));
      });
      markPending(scope, false);
    },
    async removeItem(scope) {
      await serial(scope, () => base.removeItem(scope));
      markPending(scope, false);
    },
    plaintextPending: () => pending.size > 0,
    subscribePending(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
