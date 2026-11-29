import { router } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { useAuth } from '@/auth/context';
import { requestAccountDeletion } from '@/auth/delete-account';
import { ThemedText } from '@/components/themed-text';
import { Button, Card, Input, Screen } from '@/components/ui';

export default function DeleteAccountScreen() {
  const { status, user, client, deletionResult, recordDeletionResult } = useAuth();
  // A public build flag is only a UI gate. The server must remain disabled
  // until all deployment and security prerequisites have been verified.
  const deletionEnabled = process.env.EXPO_PUBLIC_ACCOUNT_DELETION_ENABLED === 'true';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const remove = async () => {
    if (!deletionEnabled || !client || !user?.id || !user.email || !confirm || busy) return;
    if (!password) { setError('Enter your password to confirm your identity.'); return; }
    setBusy(true); setError('');
    try {
      await requestAccountDeletion(user, password, deletionEnabled, recordDeletionResult);
      setPassword('');
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'Account deletion could not be confirmed. Contact support.');
    } finally { setBusy(false); }
  };
  return (
    <Screen>
      <ThemedText type="title">Delete account</ThemedText>
      {deletionResult && deletionResult.userId === user?.id ? (
        <Card>
          <ThemedText type="smallBold" accessibilityRole="alert">The server confirmed deletion of {deletionResult.email}.</ThemedText>
          <ThemedText type="small">This does not delete this device's local snapshot. Backups, device traces, and copies held by a partner or other services may remain.</ThemedText>
          <ThemedText type="small">No automatic sign-out was attempted. If this is still the active account, review the account and sign out on this device. Check the account before signing out.</ThemedText>
          <Button label="Review account and sign out" variant="secondary" onPress={() => router.push('/auth')} />
          <Button label="Review local data deletion" variant="secondary" onPress={() => router.push('/safety')} />
        </Card>
      ) : (
        <Card tone="safety">
          <ThemedText type="smallBold">Review before deleting</ThemedText>
          <ThemedText type="small">This requests deletion of your account and unlinks your account from a partner. It does not delete the current device snapshot. Backups, device traces, and copies your partner or other services hold may remain.</ThemedText>
          <ThemedText type="smallBold">If you want to delete this account's current device snapshot, do that in Safety & Support before deleting the account.</ThemedText>
          <ThemedText type="small">After account deletion or sign-out, Safety & Support deletes the guest snapshot, not the former account snapshot. Former account data can remain on this device.</ThemedText>
          {!deletionEnabled && <ThemedText accessibilityRole="alert">Account deletion is not enabled in this app. The server endpoint is disabled until deployment and security checks are completed. Contact support.</ThemedText>}
          <ThemedText type="small">The deletion service may be unavailable. If the request times out or fails, deletion cannot be confirmed and some account data or access may already have changed.</ThemedText>
          {status === 'loading' && <ThemedText>Checking account…</ThemedText>}
          {status === 'unconfigured' && <ThemedText>Accounts and account deletion are not configured.</ThemedText>}
          {status === 'signed-out' && <ThemedText>Sign in to review account deletion.</ThemedText>}
          {status === 'signed-in' && !user?.email && <ThemedText>Password reauthentication is unavailable for this account. Contact support.</ThemedText>}
          {deletionEnabled && status === 'signed-in' && user?.email && !confirm && <Button label="Continue to deletion confirmation" variant="safety" onPress={() => setConfirm(true)} />}
          {deletionEnabled && status === 'signed-in' && user?.email && confirm && <>
            <ThemedText type="smallBold" accessibilityRole="alert">Confirm deletion of {user.email}</ThemedText>
            <View><ThemedText type="smallBold">Current password</ThemedText><Input accessibilityLabel="Current password" secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="current-password" value={password} onChangeText={setPassword} editable={!busy} /></View>
            <Button label={busy ? 'Requesting deletion…' : 'Confirm delete account'} variant="safety" disabled={busy} onPress={() => { void remove(); }} />
            <Button label="Cancel" variant="secondary" disabled={busy} onPress={() => { setConfirm(false); setPassword(''); setError(''); }} />
          </>}
          {error ? <ThemedText accessibilityRole="alert" accessibilityLiveRegion="polite">{error}</ThemedText> : null}
        </Card>
      )}
      <Button label="Safety & Support" variant="secondary" disabled={busy} onPress={() => router.push('/safety')} />
    </Screen>
  );
}
