/** Local state lives in AsyncStorage; native builds seal each snapshot with a device key. */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { createContext, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Platform } from 'react-native';

import { useAuth } from '../auth/context';
import { initialState } from './model';
import { createDeviceKeyProvider, createEncryptedSnapshotStorage } from './encrypted-storage';
import { createAccountSnapshotStore, createLocalSnapshotStore, snapshotScopeForAuth } from './persistence';

export { initialState, latestResult, reducer } from './model';
export type { AppState, Checkin, JournalEntry, Progress, StoredResult, Visibility } from './model';

type LocalStore = ReturnType<typeof createLocalSnapshotStore>;
type StoreContextValue = ReturnType<LocalStore['getSnapshot']> & Pick<LocalStore, 'dispatch' | 'retryStorage' | 'deleteLocalSnapshot' | 'clearDeletionResult'>;
const StoreContext = createContext<StoreContextValue | null>(null);
const blocked: ReturnType<LocalStore['getSnapshot']> = { state: initialState, storageStatus: 'loading', deleting: false, deletionResult: 'idle' };

// The key stays on this device: it is not backed up or restored to another phone,
// so a restored snapshot without its key fails closed as unreadable data.
const keyOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
// One module-level adapter, so IO barriers keyed on it survive provider remounts.
// The web prototype has no keystore, so its snapshot stays unencrypted.
const encryptedStorage = Platform.OS === 'web' ? null : createEncryptedSnapshotStorage(
  AsyncStorage,
  createDeviceKeyProvider({
    getItemAsync: (key) => SecureStore.getItemAsync(key, keyOptions),
    setItemAsync: (key, value) => SecureStore.setItemAsync(key, value, keyOptions),
  }, Crypto.getRandomBytes),
  Crypto.getRandomBytes,
);
const snapshotStorage = encryptedStorage ?? AsyncStorage;

const pendingSnapshot = () => encryptedStorage?.plaintextPending() ?? false;
const subscribePending = (listener: () => void) => encryptedStorage?.subscribePending(listener) ?? (() => {});

/** True while data saved before encryption existed has not yet been rewritten encrypted; rerenders when that changes. */
export function useLocalEncryptionPending(): boolean {
  return useSyncExternalStore(subscribePending, pendingSnapshot, pendingSnapshot);
}

/** AuthProvider must be mounted above this single StoreProvider. */
export function StoreProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const scope = snapshotScopeForAuth(auth);
  const [store] = useState(() => createAccountSnapshotStore(snapshotStorage));
  const selected = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  // A previously captured callback must not operate after the auth render changed,
  // even before the layout effect selects the new namespace.
  const renderedScope = useRef(scope);
  // An interrupted render can only disable old callbacks, never authorize a new identity.
  // eslint-disable-next-line react-hooks/refs
  renderedScope.current = scope;

  useLayoutEffect(() => {
    store.select(scope);
    return () => store.deactivate();
  }, [store, scope]);

  // Never show the prior identity during the render before the effect runs.
  const matches = scope !== null && selected.scope === scope;
  const generation = matches ? selected.generation : -1;
  const allowed = () => scope !== null && renderedScope.current === scope && generation !== -1;
  const value: StoreContextValue = {
    ...(matches ? selected.snapshot : blocked),
    dispatch: (action) => { if (allowed()) store.dispatch(generation, action); },
    retryStorage: () => { if (allowed()) store.retryStorage(generation); },
    clearDeletionResult: () => { if (allowed()) store.clearDeletionResult(generation); },
    deleteLocalSnapshot: () => allowed()
      ? store.deleteLocalSnapshot(generation)
      : Promise.reject(new Error('Snapshot identity is not ready')),
  };

  // Remount screens on identity changes, including support: their component-local
  // drafts and deletion confirmations must not carry across accounts.
  return <StoreContext.Provider key={scope ?? 'identity-pending'} value={value}>{children}</StoreContext.Provider>;
}

export function useStore() {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore must be used inside <StoreProvider>');
  return ctx;
}

export const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
