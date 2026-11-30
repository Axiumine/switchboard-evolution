import * as Linking from 'expo-linking';
import { Stack, useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { LICENSES } from '@/licenses/licenses.generated';
import { licenseTitle } from '@/licenses/model';
import { colors, spacing } from '@/theme';

/** The whole text of one of the licences. */
export default function LicenseScreen() {
  const { index } = useLocalSearchParams<{ index: string }>();
  const entry = LICENSES[Number(index)];
  if (!entry) return null;
  const { url } = entry;
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Stack.Screen options={{ title: licenseTitle(entry) }} />
      {url ? <Text style={styles.link} accessibilityRole="link" onPress={() => { Linking.openURL(url).catch(() => {}); }}>{url}</Text> : null}
      <Text style={styles.text} selectable>{entry.text}</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, gap: spacing.md },
  link: { color: colors.accent, fontSize: 13 },
  text: { color: colors.text, fontSize: 13, lineHeight: 19 },
});
