import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, spacing } from '@/theme';
import { atStart, wouldLose } from './follow';
import { activityNow, restartInto, useThemeChange } from './restart';
import type { Look } from './look';

/** Restart now, asking first when that closes screens or loses what is not saved. */
function restartNow(look: Look) {
  const restart = () => {
    if (!restartInto(look)) Alert.alert('Could not restart', 'The theme could not be saved on this phone.');
  };
  const activity = activityNow();
  const loses = wouldLose(activity);
  if (!loses && atStart(activity.routes)) return restart();
  Alert.alert(
    'Restart the app?',
    loses ? 'Unsent or unsaved text, and file transfers, are lost.' : 'The screens that are open close.',
    [{ text: 'Cancel', style: 'cancel' }, { text: 'Restart', style: loses ? 'destructive' : 'default', onPress: restart }],
  );
}

/**
 * Under the screens while a new theme waits for a restart. `atBottom`: nothing
 * is under it, so it keeps clear of the bottom safe area itself.
 */
export function ThemeNotice({ atBottom }: { atBottom: boolean }) {
  const waiting = useThemeChange((s) => s.waiting);
  const insets = useSafeAreaInsets();
  if (!waiting?.said) return null;
  return (
    <View style={[styles.bar, { paddingBottom: (atBottom ? insets.bottom : 0) + spacing.sm }]} accessibilityLiveRegion="polite">
      <Text style={styles.text}>
        {waiting.auto ? 'New app theme: it shows once nothing is open or unsaved.' : 'The new app theme is not shown yet.'}
      </Text>
      <Pressable onPress={() => restartNow(waiting.look)} hitSlop={8} style={styles.button} accessibilityRole="button">
        <Text style={styles.buttonText}>Restart now</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, paddingTop: spacing.sm,
    backgroundColor: colors.raised, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border,
  },
  text: { flex: 1, color: colors.textDim, fontSize: 13, lineHeight: 18 },
  button: { minHeight: 44, justifyContent: 'center' },
  buttonText: { color: colors.accent, fontSize: 15, fontWeight: '600' },
});
