import { router } from 'expo-router';
import { useState } from 'react';
import { Alert, Platform } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, Screen, Section } from '@/components/ui';
import { onboardingAssessment } from '@/content';
import { useAppLock, type LockChangeResult } from '@/lock/app-lock';
import { useLocalEncryptionPending, useStore } from '@/state/store';

export default function ProfileScreen() {
  const { state, dispatch } = useStore();
  const [showAllJournal, setShowAllJournal] = useState(false);
  const lock = useAppLock();
  const encryptionPending = useLocalEncryptionPending();
  const [lockBusy, setLockBusy] = useState(false);
  const [lockMessage, setLockMessage] = useState<string | null>(null);
  const lockOn = lock.status === 'unlocked';

  const changeLock = async () => {
    setLockBusy(true);
    setLockMessage(null);
    const result: LockChangeResult = lockOn ? await lock.disable() : await lock.enable();
    setLockBusy(false);
    if (result === 'done') setLockMessage(lockOn ? 'App lock is off.' : 'App lock is on. Repair will ask for your fingerprint, face or PIN each time you open it.');
    else if (result === 'no-screen-lock') setLockMessage('Set a screen lock (PIN, pattern, fingerprint or face) in your phone settings first.');
    else if (result === 'failed') setLockMessage('The app lock setting could not be changed. You can try again.');
  };
  const assessmentCount = state.results[onboardingAssessment.id]?.length ?? 0;

  const deleteEntry = (id: string) => {
    const doDelete = () => dispatch({ type: 'deleteJournal', id });
    const message = 'Remove this journal entry when changes are saved? Backups and device or browser traces may remain.';
    if (Platform.OS === 'web') {
      if (globalThis.confirm?.(message)) doDelete();
      return;
    }
    Alert.alert('Delete this entry?', message, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete entry', style: 'destructive', onPress: doDelete },
    ]);
  };

  return (
    <Screen padTop>
      <ThemedText type="title">Me</ThemedText>

      <Card tone="safety" onPress={() => router.push('/safety')}>
        <ThemedText type="smallBold" themeColor="safety">
          Safety & Support
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Crisis lines, finding a therapist, and your private safety check.
        </ThemedText>
      </Card>

      <Section title="My account & progress">
        <Card onPress={() => router.push('/auth')}>
          <ThemedText type="smallBold">Account</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">Sign in, manage your session, or review account options.</ThemedText>
        </Card>
        <Card onPress={() => router.push('/insights')}>
          <ThemedText type="smallBold">My progress</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">See a personal summary of activity on this device.</ThemedText>
        </Card>
      </Section>

      <Section title="My journal">
        {state.journal.length === 0 ? (
          <Card>
            <ThemedText type="small" themeColor="textSecondary">
              No entries yet. Find a journal prompt in the library when you're ready.
            </ThemedText>
            <Button label="Browse the library" variant="secondary" onPress={() => router.push('/library')} />
          </Card>
        ) : (
          <>
            {(showAllJournal ? state.journal : state.journal.slice(0, 20)).map((j) => (
              <Card key={j.id}>
                <ThemedText type="small" themeColor="textSecondary">
                  {new Date(j.createdAt).toLocaleDateString()} · {j.prompt}
                </ThemedText>
                <ThemedText type="small">{j.text}</ThemedText>
                <Button label={`Delete entry from ${new Date(j.createdAt).toLocaleDateString()}`}
                  variant="secondary" onPress={() => deleteEntry(j.id)} />
              </Card>
            ))}
            {state.journal.length > 20 && (
              <Button label={showAllJournal ? 'Show recent entries' : `Show all ${state.journal.length} entries`}
                variant="secondary" onPress={() => setShowAllJournal(!showAllJournal)} />
            )}
          </>
        )}
      </Section>

      <Section title="Assessments">
        <Card onPress={() => router.push(`/activity/${onboardingAssessment.id}`)}>
          <ThemedText type="smallBold">{assessmentCount ? 'Retake' : 'Take'} the {onboardingAssessment.title}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {assessmentCount ? `Saved results: ${assessmentCount}. Retaking may update your path.` : 'Not taken yet.'}
          </ThemedText>
        </Card>
      </Section>

      <Section title="Privacy">
        {lock.supported && (
          <Card>
            <ThemedText type="smallBold">App lock: {lockOn ? 'on' : 'off'}</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              Ask for your fingerprint, face or phone PIN whenever Repair opens or comes back to the screen.
              It uses your phone's own screen lock, so anyone who knows your phone PIN can still open it.
            </ThemedText>
            <Button label={lockBusy ? 'Waiting…' : lockOn ? 'Turn off app lock' : 'Turn on app lock'}
              variant="secondary" disabled={lockBusy} onPress={() => { void changeLock(); }} />
            {lockMessage && <ThemedText type="small" accessibilityRole="alert" accessibilityLiveRegion="polite">{lockMessage}</ThemedText>}
          </Card>
        )}
        <ThemedText type="small" themeColor="textSecondary">
          {Platform.OS === 'web'
            ? 'In this web preview, what you enter is stored unencrypted in the browser, without an app lock.'
            : encryptionPending
              ? 'Some data saved before encryption was added is not encrypted yet. Repair keeps trying, and it is encrypted the next time you make a change.'
              : 'What you enter is encrypted on this device with a key kept in its secure storage. While Repair is open, or for anyone who can unlock this phone, it is readable.'}
          {' '}Someone with device access may be able to see it. Journal entries and answers are not
          automatically sent to a partner. Repair is an educational tool, not therapy or a crisis service.
        </ThemedText>
        <Button label="Review deletion in Safety & Support" variant="secondary" onPress={() => router.push('/safety')} />
      </Section>
    </Screen>
  );
}
