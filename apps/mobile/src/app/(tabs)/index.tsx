import { Redirect, router, Tabs } from 'expo-router';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { ConnectionBanner } from '@/components/ConnectionBanner';
import { HeaderButton } from '@/components/HeaderButton';
import { SessionList } from '@/components/sessions/SessionList';
import { useConnection } from '@/store/connection';
import { colors } from '@/theme';

export default function SessionsScreen() {
  const loaded = useConnection((s) => s.loaded);
  const desktop = useConnection((s) => s.desktop);

  if (!loaded) return <View style={styles.center}><ActivityIndicator color={colors.accent} /></View>;
  if (!desktop) return <Redirect href="/pair" />;

  return (
    <View style={styles.screen}>
      <Tabs.Screen
        options={{
          // Settings and the Task Manager are in the tab bar, as on the desktop's strip.
          headerRight: () => (
            <HeaderButton icon="add" label="New" variant="primary" accessibilityLabel="New session" onPress={() => router.push('/new')} />
          ),
        }}
      />
      <ConnectionBanner />
      <SessionList />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background },
});
