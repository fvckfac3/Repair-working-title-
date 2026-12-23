import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';

import { validSupabaseConfig } from './client';

let deletionClientSequence = 0;
/** A separate memory-only client cannot replace or sign out the app's current session. */
export function createDeletionClient(): SupabaseClient {
  // Expo inlines only direct EXPO_PUBLIC_* member references in client bundles.
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  if (!validSupabaseConfig(url, key)) throw new Error('Accounts are not configured.');
  return createClient(url!, key!, {
    auth: { storageKey: `repair-deletion-${++deletionClientSequence}`, persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/** Reauthenticate only on an isolated client; never sign out the shared session. */
export async function requestAccountDeletion(
  user: User,
  password: string,
  enabled: boolean,
  onConfirmed: (result: { userId: string; email: string }) => void = () => {},
  createIsolatedClient: () => SupabaseClient = createDeletionClient,
): Promise<void> {
  if (!enabled) throw new Error('Account deletion is not enabled in this app. Contact support.');
  if (!user.id || !user.email || !password) throw new Error('A current account email and password are required.');
  const initiatingUser = { userId: user.id, email: user.email };
  const client = createIsolatedClient();
  try {
    const { data: reauth, error: reauthError } = await client.auth.signInWithPassword({ email: initiatingUser.email, password });
    if (reauthError) throw reauthError;
    if (!reauth.session || reauth.user?.id !== initiatingUser.userId || reauth.session.user.id !== initiatingUser.userId) {
      throw new Error('Could not confirm the current account.');
    }
    const { data, error } = await client.functions.invoke('delete-account', {
      body: { confirm: 'DELETE' },
      headers: { Authorization: `Bearer ${reauth.session.access_token}` },
    });
    // This exact 200 response is sent only after the backend's Auth deletion succeeds.
    if (error || !data || data.message !== 'Account deleted.') {
      throw new Error('Account deletion could not be confirmed. It may be unavailable or the outcome may be uncertain. Contact support before trying again.');
    }
    onConfirmed(initiatingUser);
  } finally {
    // No sign-out: a singleton conditional sign-out cannot be made atomic here.
    // Dispose only the isolated client's background work; its session is memory-only.
    await client.auth.dispose().catch(() => {});
  }
}
