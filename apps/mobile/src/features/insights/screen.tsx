import { router } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, Pill, Screen, Section } from '@/components/ui';
import { content } from '@/content';
import type { AccessStorageStatus } from '@/state/access';
import type { AppState } from '@/state/model';
import { aggregateInsights, type InsightDay } from './aggregate';

const quantity = (count: number, singular: string, plural = `${singular}s`) => `${count} ${count === 1 ? singular : plural}`;

function dateLabel(day: string) {
  const [year, month, date] = day.split('-').map(Number);
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
    .format(new Date(year!, month! - 1, date!));
}

function dayDescription(day: InsightDay) {
  return [
    day.checkins ? quantity(day.checkins, 'check-in') : '',
    day.journalEntries ? quantity(day.journalEntries, 'journal entry', 'journal entries') : '',
    day.activityCompletions ? quantity(day.activityCompletions, 'activity completion') : '',
  ].filter(Boolean).join(' · ');
}

export function InsightsScreen({ state, storageStatus }: { state: AppState; storageStatus: AccessStorageStatus }) {
  const insights = aggregateInsights(state, content.activities, new Date());
  const hasEntries = insights.checkins + insights.journalEntries + insights.activitiesCompleted + insights.activitiesStarted + insights.reflectionEntries > 0;

  return (
    <Screen>
      <Pill label="PERSONAL · ON THIS DEVICE" />
      <ThemedText type="title" accessibilityRole="header">Your insights</ThemedText>
      <ThemedText themeColor="textSecondary">A simple view of what is recorded in this app, at your own pace.</ThemedText>

      {storageStatus === 'write-error' && (
        <Card tone="safety">
          <ThemedText type="smallBold" accessibilityRole="alert">Some changes could not be saved</ThemedText>
          <ThemedText type="small">Counts reflect the current app state and may differ from what is stored on this device.</ThemedText>
        </Card>
      )}

      <Card>
        <ThemedText type="smallBold">About this view</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          This view uses the current local app data and does not send or share it with a partner. Storage is unencrypted and there is no app lock; someone with access to this device may see it.
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Content is a preview and may be awaiting clinical review. These counts are not a diagnosis, a measure of safety, or evidence of change or outcomes.
        </ThemedText>
      </Card>

      {!hasEntries ? (
        <Card tone="accent">
          <ThemedText type="subtitle" accessibilityRole="header">Nothing to show yet</ThemedText>
          <ThemedText themeColor="textSecondary">Check-ins, journal entries, current activity records, and eligible reflection checks will appear here as counts. There is no need to do anything today.</ThemedText>
          <Button label="Go to Today" variant="secondary" onPress={() => router.push('/')} />
        </Card>
      ) : (
        <>
          <Section title="Your records">
            <View style={styles.grid}>
              <Metric count={insights.checkins} label="Check-in entries" detail={`${insights.dailyCheckins} daily · ${insights.weeklyCheckins} weekly`} />
              <Metric count={insights.journalEntries} label="Journal entries" detail="Entry text is not shown here" />
              <Metric count={insights.activitiesCompleted} label="Current activities marked complete" detail={`${insights.activitiesStarted} currently marked started`} />
              <Metric count={insights.reflectionEntries} label="Eligible reflection check entries" detail="Entries, not distinct checks" />
            </View>
            <ThemedText type="small" themeColor="textSecondary">
              Activity counts use records for the current non-assessment content. Reflection counts include recognized non-safety, unflagged entries, including incomplete entries. They do not include assessment answers or scores.
            </ThemedText>
          </Section>
          <Section title="Recent activity">
            <Card>
              <ThemedText type="smallBold">Last 7 local calendar days</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">Through now, including today. Check-ins, journal entries, and recorded activity completions only; invalid or missing dates are excluded.</ThemedText>
              {insights.recentDays.length ? insights.recentDays.map((day) => (
                <View key={day.day} style={styles.day}>
                  <ThemedText type="smallBold">{dateLabel(day.day)}</ThemedText>
                  <ThemedText type="small" themeColor="textSecondary">{dayDescription(day)}</ThemedText>
                </View>
              )) : <ThemedText type="small">No dated activity in this period.</ThemedText>}
            </Card>
          </Section>
        </>
      )}
      <Button label="Safety & Support" variant="secondary" onPress={() => router.push('/safety')} />
    </Screen>
  );
}

function Metric({ count, label, detail }: { count: number; label: string; detail: string }) {
  return (
    <View style={styles.cell}>
      <Card>
        <ThemedText type="subtitle">{count}</ThemedText>
        <ThemedText type="smallBold">{label}</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">{detail}</ThemedText>
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  cell: { flexGrow: 1, flexBasis: '45%' },
  day: { gap: 2, paddingTop: 8 },
});
