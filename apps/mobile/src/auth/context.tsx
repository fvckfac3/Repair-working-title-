import type { Session, SupabaseClient, User } from '@supabase/supabase-js';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AppState, Platform } from 'react-native';

import { getSupabase, onAuthStorageError } from './client';

type AuthStatus = 'loading' | 'signed-out' | 'signed-in' | 'unconfigured';
type DeletionResult = { userId: string; email: string };
type AuthContextValue = {
  status: AuthStatus;
  user: User | null;
  client: SupabaseClient | null;
  /** A storage or session-read failure is not treated as a successful sign-in. */
  error: string | null;
  signOut: () => Promise<void>;
  recoveryPending: boolean;
  clearRecovery: () => void;
  /** Only the initiating signed-in account can see its own result. */
  deletionResult: DeletionResult | null;
  recordDeletionResult: (value: DeletionResult) => void;
  clearDeletionResult: (userId: string) => void;
};
const AuthContext = createContext<AuthContextValue | undefined>(undefined);
const storageMessage = 'Secure session storage could not be used reliably. Check device storage and try again.';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [client, setClient] = useState<SupabaseClient | null>(null);
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [user, setUser] = useState<User | null>(null);
  const [error, setError] = useState<string | null>(null);
  // This provider sits outside identity-keyed local navigation, so neither
  // recovery nor confirmed deletion results are lost when screens remount.
  const [recoveryUserId, setRecoveryUserId] = useState<string | null>(null);
  const [deletionResults, setDeletionResults] = useState<Record<string, DeletionResult>>({});
  const recoveryPending = !!recoveryUserId && user?.id === recoveryUserId;
  const deletionResult = status === 'signed-in' && user?.id ? deletionResults[user.id] ?? null : null;

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let revision = 0;
    const removeStorageListener = onAuthStorageError(() => { if (alive) setError(storageMessage); });
    const supabase = getSupabase();
    if (!supabase) {
      // Client construction must happen after mounting to avoid sharing web SSR sessions.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setStatus('unconfigured');
      return () => { alive = false; removeStorageListener(); };
    }
    setClient(supabase);
    const applySession = (session: Session | null) => {
      if (!alive) return;
      revision++;
      if (timer) clearTimeout(timer);
      const expiresAt = session?.expires_at;
      if (!session?.user || !expiresAt || expiresAt * 1000 <= Date.now()) {
        setUser(null);
        setStatus('signed-out');
        return;
      }
      setUser(session.user);
      setStatus('signed-in');
      timer = setTimeout(() => {
        const beforeRead = revision;
        void supabase.auth.getSession().then(({ data, error: readError }) => {
          if (!alive || revision !== beforeRead) return;
          if (readError) setError('The session could not be refreshed. Check your connection and sign in again.');
          applySession(readError ? null : data.session);
        }).catch(() => {
          if (alive && revision === beforeRead) {
            setError('The session could not be refreshed. Check your connection and sign in again.');
            applySession(null);
          }
        });
      }, Math.min(2_147_483_647, Math.max(0, expiresAt * 1000 - Date.now())));
    };
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!alive) return;
      if (event === 'PASSWORD_RECOVERY') setRecoveryUserId(session?.user?.id ?? null);
      if (event === 'SIGNED_OUT') setRecoveryUserId(null);
      if (event === 'SIGNED_IN') setRecoveryUserId((previous) => previous === session?.user?.id ? previous : null);
      applySession(session);
    });
    const beforeRead = revision;
    void supabase.auth.getSession().then(({ data, error: readError }) => {
      if (!alive || revision !== beforeRead) return;
      if (readError) setError('The saved session could not be read. Check your connection and try again.');
      applySession(readError ? null : data.session);
    }).catch(() => {
      if (alive && revision === beforeRead) {
        setError(storageMessage);
        applySession(null);
      }
    });
    const appState = Platform.OS === 'web' ? null : AppState.addEventListener('change', (next) => {
      if (next === 'active') supabase.auth.startAutoRefresh();
      else supabase.auth.stopAutoRefresh();
    });
    if (Platform.OS !== 'web') {
      if (AppState.currentState === 'active') supabase.auth.startAutoRefresh();
      else supabase.auth.stopAutoRefresh();
    }
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      subscription.unsubscribe();
      appState?.remove();
      if (Platform.OS !== 'web') supabase.auth.stopAutoRefresh();
      removeStorageListener();
    };
  }, []);

  const value = useMemo<AuthContextValue>(() => ({
    status, user, client, error, recoveryPending, deletionResult,
    clearRecovery: () => setRecoveryUserId(null),
    recordDeletionResult: (result) => setDeletionResults((previous) => ({ ...previous, [result.userId]: result })),
    clearDeletionResult: (userId) => setDeletionResults((previous) => {
      const next = { ...previous };
      delete next[userId];
      return next;
    }),
    async signOut() {
      if (!client) throw new Error('Accounts are not configured.');
      const { error: signOutError } = await client.auth.signOut({ scope: 'local' });
      if (signOutError) throw signOutError;
      setError(null);
    },
  }), [status, user, client, error, recoveryPending, deletionResult]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider.');
  return context;
}
