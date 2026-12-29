import { router } from 'expo-router';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { ThemedText } from '@/components/themed-text';
import { Button, Card, Input, Screen, Section } from '@/components/ui';
import { getActivity } from '@/content';
import { useAuth } from '@/auth/context';
import { canAccessNormalContent } from '@/state/access';
import { useStore } from '@/state/store';
import { completedProgressCount, createCoupleController, MAX_SHARED_COUNT, type CoupleRpc } from './controller';

// Unreviewed drafts show in development and in internal test builds (eas.json `preview`
// sets EXPO_PUBLIC_INTERNAL_DRAFTS). Store builds never set it, so they show support only.
const draftsVisible = () => __DEV__ || (typeof process !== 'undefined' && process.env.EXPO_PUBLIC_INTERNAL_DRAFTS === 'true');

type Controller = ReturnType<typeof createCoupleController>;
function SupportButton() {
  return <Button label="Safety & Support" variant="secondary" onPress={() => router.push('/safety')} />;
}
function Notice({ children }: { children: string }) {
  return <ThemedText type="small" accessibilityRole="alert" accessibilityLiveRegion="polite">{children}</ThemedText>;
}

/** Route-level defense in depth: navigation must also register this behind the normal-content gate. */
export function CoupleScreen() {
  const { state, storageStatus } = useStore();
  const { status, user, client } = useAuth();
  if (!canAccessNormalContent(draftsVisible(), state) || storageStatus === 'loading' || storageStatus === 'read-error') {
    return <Screen><ThemedText type="title">Couple</ThemedText><Card>
      <ThemedText>Couple features are not available in this preview right now. Support is available without using them.</ThemedText>
      <SupportButton />
    </Card></Screen>;
  }
  if (status === 'loading') {
    return <Screen><ThemedText type="title">Couple</ThemedText><Notice>Checking sign-in status…</Notice><SupportButton /></Screen>;
  }
  if (status !== 'signed-in' || !client || !user) {
    return <Screen><ThemedText type="title">Couple</ThemedText><Card>
      <ThemedText type="subtitle">Sign in to link accounts</ThemedText>
      <ThemedText>Linking is optional. Each person needs their own account and should choose freely whether to link. Nothing is shared automatically.</ThemedText>
      {status === 'unconfigured' && <ThemedText type="small">Accounts are not configured in this build.</ThemedText>}
      <Button label="Sign in" onPress={() => router.push('/auth' as never)} />
      <SupportButton />
    </Card></Screen>;
  }
  return <CoupleSession key={user.id} userId={user.id} rpc={(name, args) => client.rpc(name, args)} />;
}

function CoupleSession({ userId, rpc }: { userId: string; rpc: CoupleRpc }) {
  const { state, storageStatus } = useStore();
  const [controller, setController] = useState<Controller | null>(null);
  // The RPC closure is bound to the account on this mount. A new account remounts the session.
  useEffect(() => {
    const next = createCoupleController(rpc, userId);
    // Each effect owns a fresh controller: Strict Mode cleanup must not reuse a disposed instance.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setController(next);
    void next.refresh();
    return () => next.dispose();
    // The client is stable within an account; changing account changes this component's key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);
  const count = completedProgressCount(state.progress, (id) => getActivity(id)?.type);
  if (!controller) return <Screen><ThemedText type="title">Couple</ThemedText><Notice>Loading your link…</Notice><SupportButton /></Screen>;
  return <CoupleDashboard controller={controller} localCount={count} writeError={storageStatus === 'write-error'} />;
}

function CoupleDashboard({ controller, localCount, writeError }: { controller: Controller; localCount: number; writeError: boolean }) {
  const data = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const [code, setCode] = useState('');
  const [unlinkReview, setUnlinkReview] = useState<string | null>(null);
  const [shareReview, setShareReview] = useState<{ coupleId: string; count: number } | null>(null);
  const reviewedCoupleId = data.coupleId;
  useEffect(() => {
    // Drop the transient secret when external membership changes, even after a remote pairing.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (data.membership !== 'unlinked') setCode('');
  }, [data.membership]);
  const accept = async () => {
    if (await controller.acceptInvite(code)) setCode('');
  };
  return <Screen>
    <ThemedText type="title">Couple</ThemedText>
    <Card tone="safety">
      <ThemedText type="smallBold">Link only if you freely choose to</ThemedText>
      <ThemedText type="small">The app cannot verify the other person's consent or whether linking is safe. If fear, coercion, or violence is present, consider individual specialist support. You can unlink without the other person's permission.</ThemedText>
      <SupportButton />
    </Card>
    {data.busy && <Notice>Working… Keep the app open until a result appears.</Notice>}
    {data.error && <Notice>{data.error}</Notice>}
    {data.message && <Notice>{data.message}</Notice>}
    <Button label="Refresh link status" variant="secondary" disabled={data.busy} onPress={() => { setUnlinkReview(null); setShareReview(null); void controller.refresh(); }} />
    {data.membership === 'unknown' && !data.busy && <Card><ThemedText>Link status is not confirmed. Refresh to check; support remains available.</ThemedText></Card>}
    {data.membership === 'unlinked' && <>
      <Section title="Invite someone">
        <Card>
          <ThemedText>Generate a code and share it privately, outside the app, only with the person you choose. Anyone who has it can attempt to use it. Do not put it in a public link or message.</ThemedText>
          <ThemedText type="small">Codes expire after seven days. Creating a replacement invalidates your previous outstanding code. Leaving this screen does not revoke a code.</ThemedText>
          <Button label={data.inviteCode ? 'Replace invitation code' : 'Create invitation code'} disabled={data.busy} onPress={() => { void controller.createInvite(); }} />
          <Button label="Revoke outstanding invitation" variant="secondary" disabled={data.busy} onPress={() => { void controller.revokeInvite(); }} />
          {data.inviteCode && <>
            <ThemedText type="smallBold">Your invitation code</ThemedText>
            <ThemedText selectable accessibilityLabel={`Invitation code: ${data.inviteCode}`}>{data.inviteCode}</ThemedText>
            <ThemedText type="small">This code is shown only while this screen stays open. Check your link status after the other person accepts it.</ThemedText>
          </>}
        </Card>
      </Section>
      <Section title="Accept an invitation">
        <Card>
          <ThemedText>Enter the 64-character code provided by the other person. Linking does not automatically share your progress or private entries.</ThemedText>
          <Input accessibilityLabel="Invitation code" accessibilityHint="Enter the 64-character code" value={code} onChangeText={setCode} autoCapitalize="characters" autoCorrect={false} maxLength={64} editable={!data.busy} />
          <Button label="Accept invitation" disabled={data.busy || !code.trim()} onPress={() => { void accept(); }} />
        </Card>
      </Section>
    </>}
    {data.membership === 'linked' && reviewedCoupleId && <>
      <Section title="Linked accounts">
        <Card>
          <ThemedText type="smallBold">Your accounts are linked</ThemedText>
          <ThemedText type="small">Linking does not establish safety or consent. You may unlink at any time, and each person controls their own count.</ThemedText>
        </Card>
      </Section>
      <Section title="Optional completed activity count">
        <Card>
          <ThemedText type="small">Nothing is shared automatically. You may choose to share a single number with the linked account. No activity names, journal entries, safety information, check-in answers, or scores are sent by this action. A count may still allow someone to make inferences, and they could save what they see.</ThemedText>
          <ThemedText type="small">This counts known completed non-assessment activities in your device's current local snapshot, including journal activities but not their contents. Assessments and unknown activities are excluded. Review the number before sharing, especially on a shared device.</ThemedText>
          <ThemedText type="smallBold">Completed on this device: {localCount}</ThemedText>
          {localCount > MAX_SHARED_COUNT && <ThemedText type="small">This count exceeds the sharing limit and cannot be shared.</ThemedText>}
          {writeError && <ThemedText type="small">Recent changes could not be saved to this device; the count shown may differ after restarting.</ThemedText>}
          {data.countsUnavailable ? <ThemedText type="small">Shared counts are unavailable until a successful refresh.</ThemedText> : data.counts && <>
            <ThemedText type="small">Your shared count: {data.counts.mine === null ? 'Not shared or unavailable' : data.counts.mine}</ThemedText>
            <ThemedText type="small">Their shared count: {data.counts.partner === null ? 'Not shared or unavailable' : data.counts.partner}</ThemedText>
          </>}
          {shareReview?.coupleId !== reviewedCoupleId ? <Button label="Review sharing this count" disabled={data.busy || localCount > MAX_SHARED_COUNT} onPress={() => setShareReview({ coupleId: reviewedCoupleId, count: localCount })} /> : <>
            <ThemedText type="smallBold">Share {shareReview.count} completed activities with the linked account?</ThemedText>
            <ThemedText type="small">This is a snapshot, not a live update. They may see and retain this number. You can withdraw it later.</ThemedText>
            <Button label="Confirm share count" disabled={data.busy} onPress={() => { setShareReview(null); void controller.share(shareReview.count, shareReview.coupleId); }} />
            <Button label="Cancel sharing" variant="secondary" disabled={data.busy} onPress={() => setShareReview(null)} />
          </>}
          <Button label="Withdraw my shared count" variant="secondary" disabled={data.busy} onPress={() => { setShareReview(null); void controller.withdraw(reviewedCoupleId); }} />
          <ThemedText type="small">Withdrawing stops future access to your shared count for this link; it cannot erase copies or memories.</ThemedText>
        </Card>
      </Section>
      <Section title="Unlink accounts">
        <Card>
          <ThemedText type="small">Either person may unlink. This ends the link and access through it; linking again requires a new invitation. It does not delete your local data or information already seen or copied.</ThemedText>
          {unlinkReview !== reviewedCoupleId ? <Button label="Review unlinking" variant="secondary" disabled={data.busy} onPress={() => setUnlinkReview(reviewedCoupleId)} /> : <>
            <ThemedText type="smallBold" accessibilityRole="alert">Unlink these accounts?</ThemedText>
            <ThemedText type="small">This takes effect for both people. You can seek support without involving the other person.</ThemedText>
            <Button label="Confirm unlink" variant="safety" disabled={data.busy} onPress={() => { setUnlinkReview(null); setShareReview(null); setCode(''); void controller.unlink(unlinkReview); }} />
            <Button label="Keep accounts linked" variant="secondary" disabled={data.busy} onPress={() => setUnlinkReview(null)} />
          </>}
        </Card>
      </Section>
    </>}
  </Screen>;
}
