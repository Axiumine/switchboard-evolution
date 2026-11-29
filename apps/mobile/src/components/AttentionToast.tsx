import { router } from 'expo-router';
import { useEffect } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAlertBanner } from '@/notifications/banner';
import { colors, spacing } from '@/theme';

const SHOW_MS = 6000;

/**
 * The banner that stands in for a session's system notification when the
 * system cannot show one (notifications not allowed): while the app is open,
 * a session you are not looking at needs you, finishes its turn or wants to
 * change a file. Tap to open the session or the change; it goes by itself.
 * notifications/controller.ts decides what it shows.
 */
export function AttentionToast() {
  const insets = useSafeAreaInsets();
  const alert = useAlertBanner((s) => s.alert);
  const hide = useAlertBanner((s) => s.hide);

  useEffect(() => {
    if (!alert) return;
    const timer = setTimeout(() => hide(alert.sessionId), SHOW_MS);
    return () => clearTimeout(timer);
  }, [alert, hide]);

  if (!alert) return null;
  return (
    <Pressable
      onPress={() => {
        hide();
        if (alert.diffId) router.push({ pathname: '/ide-diff', params: { diffId: alert.diffId } });
        else router.push({ pathname: '/session/[id]', params: { id: alert.sessionId } });
      }}
      style={[styles.toast, { top: insets.top + spacing.sm }, alert.kind === 'attention' && styles.attention]}
      accessibilityRole="alert"
    >
      <Text style={styles.title} numberOfLines={1}>{alert.title}</Text>
      {alert.body ? <Text style={styles.text} numberOfLines={2}>{alert.body}</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  toast: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    backgroundColor: colors.raised,
    borderRadius: 12,
    padding: spacing.md,
    borderLeftWidth: 4,
    borderLeftColor: colors.accent,
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
  attention: { borderLeftColor: colors.attention },
  title: { color: colors.text, fontSize: 15, fontWeight: '600' },
  text: { color: colors.textDim, fontSize: 13, marginTop: 2 },
});
