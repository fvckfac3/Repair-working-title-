/**
 * App lock state. The lock is device-wide, not per account, and uses the phone's
 * own screen lock (biometrics or device PIN) through expo-local-authentication.
 *
 * checking  - the saved setting has not been read yet; the app is covered.
 * off       - the lock is not turned on.
 * locked    - the lock is on and the person has not unlocked since opening the
 *             app or returning to it.
 * unlocked  - the person unlocked in this foreground session.
 * error     - the saved setting could not be read; stay covered (fail closed).
 */
export type LockStatus = 'checking' | 'off' | 'locked' | 'unlocked' | 'error';
export type AppStateValue = 'active' | 'background' | 'inactive' | 'unknown' | 'extension';

export type LockState = { status: LockStatus; covered: boolean };

export type LockEvent =
  | { type: 'loaded'; enabled: boolean }
  | { type: 'loadFailed' }
  | { type: 'retry' }
  | { type: 'appState'; value: AppStateValue }
  | { type: 'unlocked' }
  | { type: 'enabled' }
  | { type: 'disabled' };

export const initialLockState: LockState = { status: 'checking', covered: false };
export const unsupportedLockState: LockState = { status: 'off', covered: false };

export function lockReducer(state: LockState, event: LockEvent): LockState {
  switch (event.type) {
    case 'loaded':
      if (state.status !== 'checking') return state;
      return { ...state, status: event.enabled ? 'locked' : 'off' };
    case 'loadFailed':
      return state.status === 'checking' ? { ...state, status: 'error' } : state;
    case 'retry':
      return state.status === 'error' ? { ...state, status: 'checking' } : state;
    case 'appState':
      if (event.value === 'background') {
        // Lock as soon as the app leaves the screen; there is no grace period.
        return { status: state.status === 'unlocked' ? 'locked' : state.status, covered: state.status !== 'off' };
      }
      if (event.value === 'inactive') {
        // iOS reports inactive while the unlock prompt or app switcher is open.
        // Cover the content, but do not relock, or the unlock prompt would loop.
        return { ...state, covered: state.status !== 'off' };
      }
      if (event.value === 'active') return state.covered ? { ...state, covered: false } : state;
      return state;
    case 'unlocked':
      return state.status === 'locked' ? { ...state, status: 'unlocked' } : state;
    case 'enabled':
      // The person authenticated to turn it on, so this session stays unlocked.
      return state.status === 'off' ? { ...state, status: 'unlocked' } : state;
    case 'disabled':
      return { ...state, status: 'off', covered: false };
  }
}

/** True when the lock screen must cover the app instead of its content. */
export const showsLockScreen = (state: LockState) =>
  state.status === 'checking' || state.status === 'locked' || state.status === 'error';

/** True when content should be hidden, e.g. from the app switcher's preview. */
export const hidesContent = (state: LockState) => showsLockScreen(state) || (state.covered && state.status !== 'off');
