import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import {
  createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode,
} from 'react';
import { AppState, Linking, Platform, ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card } from '@/components/ui';
import { resources } from '@/content';
import { useTheme } from '@/hooks/use-theme';

import {
  hidesContent, initialLockState, lockReducer, showsLockScreen, unsupportedLockState, type LockStatus,
} from './model';

const FLAG_KEY = 'repair.app-lock.v1';
const keyOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const supported = Platform.OS !== 'web';

export type LockChangeResult = 'done' | 'no-screen-lock' | 'cancelled' | 'failed';

type AppLockValue = {
  supported: boolean;
  status: LockStatus;
  /** Asks for the phone's screen lock, then turns the app lock on. */
  enable: () => Promise<LockChangeResult>;
  /** Asks for the phone's screen lock, then turns the app lock off. */
  disable: () => Promise<LockChangeResult>;
};

const AppLockContext = createContext<AppLockValue | null>(null);

async function hasScreenLock(): Promise<boolean> {
  const level = await LocalAuthentication.getEnrolledLevelAsync();
  return level !== LocalAuthentication.SecurityLevel.NONE;
}

/** Biometrics with the phone's PIN, pattern or passcode as the fallback. */
async function confirmOwner(promptMessage: string): Promise<LockChangeResult> {
  try {
    if (!(await hasScreenLock())) return 'no-screen-lock';
    const result = await LocalAuthentication.authenticateAsync({ promptMessage, cancelLabel: 'Cancel' });
    if (result.success) return 'done';
    if (result.error === 'user_cancel' || result.error === 'system_cancel' || result.error === 'app_cancel') return 'cancelled';
    if (result.error === 'not_enrolled' || result.error === 'passcode_not_set') return 'no-screen-lock';
    return 'failed';
  } catch {
    return 'failed';
  }
}

export function AppLockProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(lockReducer, supported ? initialLockState : unsupportedLockState);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const autoPrompted = useRef(false);

  // Read the saved setting. A failed read stays locked rather than opening the app.
  useEffect(() => {
    if (!supported || state.status !== 'checking') return;
    let live = true;
    SecureStore.getItemAsync(FLAG_KEY, keyOptions)
      .then((value) => { if (live) dispatch({ type: 'loaded', enabled: value === 'on' }); })
      .catch(() => { if (live) dispatch({ type: 'loadFailed' }); });
    return () => { live = false; };
  }, [state.status]);

  useEffect(() => {
    if (!supported) return;
    const subscription = AppState.addEventListener('change', (value) => {
      if (value === 'background') autoPrompted.current = false;
      dispatch({ type: 'appState', value });
    });
    return () => subscription.remove();
  }, []);

  const unlock = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    const result = await confirmOwner('Unlock Repair');
    setBusy(false);
    if (result === 'done') dispatch({ type: 'unlocked' });
    else if (result === 'no-screen-lock') {
      setMessage('This phone no longer has a screen lock, so Repair cannot check it is you. Set a screen lock in your phone settings, then try again.');
    } else if (result === 'failed') setMessage('Repair could not confirm it is you. You can try again.');
  }, [busy]);

  // Ask once each time the app opens or returns while locked. After a cancel,
  // wait for the person to tap Unlock instead of prompting again.
  useEffect(() => {
    if (state.status === 'locked' && !state.covered && !autoPrompted.current) {
      autoPrompted.current = true;
      void unlock();
    }
  }, [state.status, state.covered, unlock]);

  const enable = useCallback(async (): Promise<LockChangeResult> => {
    if (!supported || state.status !== 'off') return 'failed';
    const result = await confirmOwner('Turn on app lock');
    if (result !== 'done') return result;
    try {
      await SecureStore.setItemAsync(FLAG_KEY, 'on', keyOptions);
      dispatch({ type: 'enabled' });
      return 'done';
    } catch {
      return 'failed';
    }
  }, [state.status]);

  const disable = useCallback(async (): Promise<LockChangeResult> => {
    if (!supported || state.status !== 'unlocked') return 'failed';
    const result = await confirmOwner('Turn off app lock');
    if (result !== 'done') return result;
    try {
      await SecureStore.deleteItemAsync(FLAG_KEY, keyOptions);
      dispatch({ type: 'disabled' });
      return 'done';
    } catch {
      return 'failed';
    }
  }, [state.status]);

  const value = useMemo(() => ({ supported, status: state.status, enable, disable }), [state.status, enable, disable]);
  const hidden = hidesContent(state);

  return (
    <AppLockContext.Provider value={value}>
      <View
        style={styles.fill}
        // Keep screen readers out of the content underneath the cover.
        importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}
        accessibilityElementsHidden={hidden}>
        {children}
      </View>
      {hidden && (
        showsLockScreen(state)
          ? <LockScreen status={state.status} busy={busy} message={message}
              onUnlock={unlock} onRetry={() => dispatch({ type: 'retry' })} />
          : <PrivacyCover />
      )}
    </AppLockContext.Provider>
  );
}

export function useAppLock(): AppLockValue {
  const ctx = useContext(AppLockContext);
  if (!ctx) throw new Error('useAppLock must be used inside <AppLockProvider>');
  return ctx;
}

function PrivacyCover() {
  const theme = useTheme();
  return <View style={[styles.cover, { backgroundColor: theme.background }]} accessibilityElementsHidden />;
}

function LockScreen({ status, busy, message, onUnlock, onRetry }: {
  status: LockStatus; busy: boolean; message: string | null; onUnlock: () => void; onRetry: () => void;
}) {
  const theme = useTheme();
  const crisis = resources('crisis');
  return (
    <View style={[styles.cover, { backgroundColor: theme.background }]} accessibilityViewIsModal>
      {status === 'checking' ? null : (
        <ScrollView contentContainerStyle={styles.content}>
          <ThemedText type="title">Repair is locked</ThemedText>
          {status === 'error' ? (
            <>
              <ThemedText>The app lock setting could not be read, so Repair stays locked.</ThemedText>
              <Button label="Try again" onPress={onRetry} />
            </>
          ) : (
            <>
              <ThemedText>Use your fingerprint, face or phone PIN to open it.</ThemedText>
              <Button label={busy ? 'Waiting…' : 'Unlock'} onPress={onUnlock} />
            </>
          )}
          {message && <ThemedText type="small" accessibilityRole="alert" accessibilityLiveRegion="polite">{message}</ThemedText>}
          {crisis.length > 0 && (
            <Card tone="safety">
              <ThemedText type="smallBold" themeColor="safety">Need help now?</ThemedText>
              {crisis.map((r) => (
                <View key={r.id} style={styles.resource}>
                  <ThemedText type="small">{r.name}</ThemedText>
                  {r.phone && (
                    <Button label={`Call ${r.phone}`} variant="secondary"
                      onPress={() => { void Linking.openURL(`tel:${r.phone}`).catch(() => {}); }} />
                  )}
                  {r.text && <ThemedText type="small">Text: {r.text}</ThemedText>}
                </View>
              ))}
            </Card>
          )}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  cover: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 1000, elevation: 1000 },
  content: { padding: 24, paddingTop: 96, gap: 16 },
  resource: { gap: 4 },
});
