import { router } from 'expo-router';

import { ThemedText } from '@/components/themed-text';
import { Button, Screen } from '@/components/ui';
import { InsightsScreen } from '@/features/insights/screen';
import { rootNavigationAccess } from '@/state/access';
import { useStore } from '@/state/store';

/** A direct link must obey the same policy as other normal-content routes. */
export default function InsightsRoute() {
  const { state, storageStatus, retryStorage } = useStore();
  const access = rootNavigationAccess(__DEV__, state, storageStatus);

  if (access.awaitingRead) {
    return (
      <Screen>
        <ThemedText type="subtitle" accessibilityRole="header">
          {storageStatus === 'read-error' ? 'Saved data could not be read' : 'Reading saved data'}
        </ThemedText>
        <ThemedText>Insights are unavailable until saved data can be read. Support is available now.</ThemedText>
        {storageStatus === 'read-error' && <Button label="Retry reading data" onPress={retryStorage} />}
        <Button label="Safety & Support" variant="secondary" onPress={() => router.replace('/safety')} />
      </Screen>
    );
  }

  if (!access.normalRouteRegistered) {
    return (
      <Screen>
        <ThemedText type="subtitle" accessibilityRole="header">Insights are unavailable</ThemedText>
        <ThemedText>Support is available without using relationship activities.</ThemedText>
        <Button label="Safety & Support" onPress={() => router.replace('/safety')} />
      </Screen>
    );
  }

  return <InsightsScreen state={state} storageStatus={storageStatus} />;
}
