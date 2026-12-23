import 'react-native-url-polyfill/auto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { createMemoryAuthStorage, createSecureAuthStorage } from './storage';

const listeners = new Set<() => void>();
export function onAuthStorageError(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function reportStorageError() { for (const listener of listeners) listener(); }

/** Only publishable keys or legacy JWTs with the anon role are allowed in the app. */
export function isPublicSupabaseKey(key: string): boolean {
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return true;
  const parts = key.split('.');
  if (parts.length !== 3) return false;
  try {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const encoded = parts[1]!.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
    let bits = 0, buffer = 0, decoded = '';
    for (const char of encoded) {
      const index = chars.indexOf(char);
      if (index < 0) return false;
      buffer = (buffer << 6) | index;
      bits += 6;
      if (bits >= 8) { bits -= 8; decoded += String.fromCharCode((buffer >> bits) & 255); }
    }
    return (JSON.parse(decoded) as { role?: string }).role === 'anon';
  } catch { return false; }
}

export function validSupabaseConfig(url: string | undefined, key: string | undefined): boolean {
  if (!url || !key || !isPublicSupabaseKey(key)) return false;
  try {
    const parsed = new URL(url);
    const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]';
    return (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && local)) &&
      !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
  } catch { return false; }
}

let singleton: SupabaseClient | null = null;
/** Returns null for missing/invalid public config, and on server-side web rendering. */
export function getSupabase(): SupabaseClient | null {
  if (Platform.OS === 'web' && typeof window === 'undefined') return null;
  if (singleton) return singleton;
  // Expo inlines only direct EXPO_PUBLIC_* member references in client bundles.
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  if (!validSupabaseConfig(url, key)) return null;
  singleton = createClient(url!, key!, {
    auth: {
      storage: Platform.OS === 'web'
        ? createMemoryAuthStorage()
        : createSecureAuthStorage(SecureStore, reportStorageError),
      autoRefreshToken: Platform.OS === 'web',
      persistSession: true,
      detectSessionInUrl: false,
    },
  });
  return singleton;
}
