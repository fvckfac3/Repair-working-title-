import { router, type Href } from 'expo-router';
import { useState } from 'react';
import { Platform, View } from 'react-native';

import { useAuth } from '@/auth/context';
import { ThemedText } from '@/components/themed-text';
import { Button, Card, Input, Screen } from '@/components/ui';

type Mode = 'sign-in' | 'sign-up' | 'verify' | 'forgot' | 'recovery-code' | 'new-password';
function errorText(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string' && error.message) return error.message;
  return 'Something went wrong. Check your connection and try again.';
}

export default function AuthScreen() {
  const { status, user, client, error: sessionError, signOut, recoveryPending, clearRecovery, deletionResult, clearDeletionResult } = useAuth();
  const [inputMode, setMode] = useState<Mode>('sign-in');
  const mode: Mode = status === 'signed-in' && (recoveryPending || inputMode === 'new-password')
    ? 'new-password' : inputMode === 'new-password' ? 'sign-in' : inputMode;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const switchMode = (next: Mode) => { setMode(next); setError(''); setNotice(''); setPassword(''); setCode(''); };
  const act = async () => {
    if (!client || busy) return;
    const address = email.trim();
    if (mode !== 'new-password' && !address) { setError('Enter your email address.'); return; }
    if (mode === 'new-password' && status !== 'signed-in') { setError('Sign in before changing your password.'); return; }
    if ((mode === 'sign-in' || mode === 'sign-up' || mode === 'new-password') && !password) { setError(mode === 'new-password' ? 'Enter a new password.' : 'Enter your password.'); return; }
    if ((mode === 'verify' || mode === 'recovery-code') && !code.trim()) { setError('Enter the code from your email.'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      if (mode === 'sign-in') {
        const { data, error: e } = await client.auth.signInWithPassword({ email: address, password });
        if (e) throw e;
        if (!data.session) throw new Error('Sign-in was not completed. Try again.');
        setPassword('');
      } else if (mode === 'sign-up') {
        const { data, error: e } = await client.auth.signUp({ email: address, password });
        if (e) throw e;
        setPassword('');
        if (!data.session) {
          setMode('verify');
          setNotice('If this address can receive a confirmation, check your email. Follow the link using the configured website, or enter a code below if one was included.');
        }
      } else if (mode === 'verify') {
        const { data, error: e } = await client.auth.verifyOtp({ email: address, token: code.trim(), type: 'email' });
        if (e) throw e;
        if (!data.session) throw new Error('Verification did not create a session. Try signing in.');
        setCode('');
      } else if (mode === 'forgot') {
        const { error: e } = await client.auth.resetPasswordForEmail(address);
        if (e) throw e;
        setMode('recovery-code');
        setNotice('If this address is eligible, check your email. Enter the code if included, or follow your project’s configured website recovery link.');
      } else if (mode === 'recovery-code') {
        const { data, error: e } = await client.auth.verifyOtp({ email: address, token: code.trim(), type: 'recovery' });
        if (e) throw e;
        if (!data.session) throw new Error('Recovery could not be verified. Request a new code.');
        setCode(''); setPassword(''); setMode('new-password');
        setNotice('Verification completed. Choose a new password.');
      } else {
        const { error: e } = await client.auth.updateUser({ password });
        if (e) throw e;
        setPassword(''); clearRecovery(); setMode('sign-in');
        setNotice('Your password was updated.');
      }
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  const resend = async () => {
    if (!client || busy) return;
    if (!email.trim()) { setError('Enter your email address.'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      const { error: e } = await client.auth.resend({ type: 'signup', email: email.trim() });
      if (e) throw e;
      setNotice('If this address is eligible, a confirmation email will be sent.');
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  const leave = async () => {
    setBusy(true); setError('');
    try { await signOut(); setNotice('Signed out.'); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  return (
    <Screen>
      <ThemedText type="title">Account</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Accounts do not automatically upload or sync existing device data. Activity data remains unencrypted on this device; a device user may be able to see it.
      </ThemedText>
      {Platform.OS === 'web' && <ThemedText type="small" themeColor="textSecondary">On the web, sign-in is held in memory only and ends when this page is reloaded or closed.</ThemedText>}
      {status === 'loading' && <ThemedText accessibilityLiveRegion="polite">Checking account…</ThemedText>}
      {status === 'unconfigured' && <Card><ThemedText type="smallBold">Accounts are not configured</ThemedText><ThemedText type="small">An administrator must configure the Supabase project URL and public key before accounts can be used. No account has been created.</ThemedText></Card>}
      {deletionResult && <Card><ThemedText type="smallBold" accessibilityRole="alert">The server confirmed deletion of {deletionResult.email}.</ThemedText><ThemedText type="small">No automatic sign-out was attempted. If this is still the active account, use Sign out on this device below. Check the account before signing out.</ThemedText><ThemedText type="small">Device data, backups, and copies held by a partner or other services may remain. After sign-out, local deletion applies to the guest snapshot, not the former account snapshot.</ThemedText><Button label="Dismiss deletion confirmation" variant="secondary" onPress={() => clearDeletionResult(deletionResult.userId)} /></Card>}
      {recoveryPending && status === 'signed-in' && <ThemedText accessibilityRole="alert">Recovery was verified. Choose a new password below.</ThemedText>}
      {sessionError && <ThemedText accessibilityRole="alert">{sessionError}</ThemedText>}
      {notice ? <ThemedText accessibilityRole="alert" accessibilityLiveRegion="polite">{notice}</ThemedText> : null}
      {error ? <ThemedText accessibilityRole="alert" accessibilityLiveRegion="polite">{error}</ThemedText> : null}
      {status === 'signed-in' && mode !== 'new-password' ? (
        <Card>
          <ThemedText type="smallBold">Signed in</ThemedText>
          {user?.email && <ThemedText>{user.email}</ThemedText>}
          <Button label="Change password" variant="secondary" disabled={busy} onPress={() => switchMode('new-password')} />
          <Button label={busy ? 'Signing out…' : 'Sign out on this device'} disabled={busy} onPress={() => { void leave(); }} />
          <Button label="Review account deletion" variant="secondary" disabled={busy} onPress={() => router.push('/auth/delete' as Href)} />
        </Card>
      ) : status === 'signed-out' || (status === 'signed-in' && mode === 'new-password') ? (
        <Card>
          <ThemedText type="subtitle">{({ 'sign-in': 'Sign in', 'sign-up': 'Create an account', verify: 'Confirm your email', forgot: 'Recover your password', 'recovery-code': 'Enter your recovery code', 'new-password': 'Choose a new password' })[mode]}</ThemedText>
          {mode !== 'new-password' && <View><ThemedText type="smallBold">Email address</ThemedText><Input accessibilityLabel="Email address" autoCapitalize="none" autoCorrect={false} autoComplete="email" keyboardType="email-address" value={email} onChangeText={setEmail} editable={!busy} /></View>}
          {(mode === 'sign-in' || mode === 'sign-up' || mode === 'new-password') && <View><ThemedText type="smallBold">{mode === 'new-password' ? 'New password' : 'Password'}</ThemedText><Input accessibilityLabel={mode === 'new-password' ? 'New password' : 'Password'} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete={mode === 'sign-in' ? 'current-password' : 'new-password'} value={password} onChangeText={setPassword} editable={!busy} /></View>}
          {(mode === 'verify' || mode === 'recovery-code') && <View><ThemedText type="smallBold">Email code</ThemedText><Input accessibilityLabel="Email code" autoCapitalize="none" autoCorrect={false} value={code} onChangeText={setCode} editable={!busy} /><ThemedText type="small" themeColor="textSecondary">Codes require the project’s email template to include a one-time code. Email links use the project’s configured website; this app does not handle link callbacks.</ThemedText></View>}
          <Button label={busy ? 'Please wait…' : ({ 'sign-in': 'Sign in', 'sign-up': 'Create account', verify: 'Verify code', forgot: 'Send recovery email', 'recovery-code': 'Verify recovery code', 'new-password': 'Update password' })[mode]} disabled={busy} onPress={() => { void act(); }} />
          {mode === 'verify' && <Button label="Resend confirmation email" variant="secondary" disabled={busy} onPress={() => { void resend(); }} />}
          {mode === 'sign-in' && <><Button label="Create an account" variant="secondary" disabled={busy} onPress={() => switchMode('sign-up')} /><Button label="Forgot password?" variant="secondary" disabled={busy} onPress={() => switchMode('forgot')} /><Button label="I have an email confirmation code" variant="secondary" disabled={busy} onPress={() => switchMode('verify')} /></>}
          {mode === 'new-password' && !recoveryPending && <Button label="Back to account" variant="secondary" disabled={busy} onPress={() => switchMode('sign-in')} />}
          {mode === 'new-password' && status === 'signed-in' && <Button label={busy ? 'Signing out…' : 'Sign out on this device'} variant="secondary" disabled={busy} onPress={() => { void leave(); }} />}
          {mode !== 'sign-in' && mode !== 'new-password' && <Button label="Back to sign in" variant="secondary" disabled={busy} onPress={() => switchMode('sign-in')} />}
        </Card>
      ) : null}
      <Button label="Safety & Support" variant="secondary" onPress={() => router.push('/safety')} />
    </Screen>
  );
}
