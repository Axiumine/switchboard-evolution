import type { ReactNode } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useWindowInsets } from '@/layout/bottomInset';
import { colors, spacing } from '@/theme';

export type SheetOption = { label: string; onPress: () => void; destructive?: boolean; hint?: string };

/** A bottom sheet of options, the same on iOS and Android. `footer` is a line under the options. */
export function Sheet({ visible, title, options, onClose, children, footer, closeLabel = 'Cancel' }: { visible: boolean; title?: string; options?: SheetOption[]; onClose: () => void; children?: ReactNode; footer?: string; closeLabel?: string }) {
  const insets = useWindowInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close" />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + spacing.sm }]}>
        {title ? <Text style={styles.title} numberOfLines={2}>{title}</Text> : null}
        <ScrollView style={styles.list}>
          {children}
          {options?.map((option, index) => (
            <Pressable
              // Labels can repeat (two sessions with the same title).
              key={`${index}:${option.label}`}
              onPress={() => { onClose(); option.onPress(); }}
              style={({ pressed }) => [styles.option, pressed && styles.pressed]}
              accessibilityRole="button"
            >
              <Text style={[styles.label, option.destructive && { color: colors.danger }]}>{option.label}</Text>
              {option.hint ? <Text style={styles.hint}>{option.hint}</Text> : null}
            </Pressable>
          ))}
          {footer ? <Text style={styles.footer}>{footer}</Text> : null}
        </ScrollView>
        <Pressable onPress={onClose} style={({ pressed }) => [styles.option, styles.cancel, pressed && styles.pressed]} accessibilityRole="button">
          <Text style={[styles.label, { color: colors.textDim }]}>{closeLabel}</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)' },
  sheet: {
    backgroundColor: colors.raised,
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
    paddingTop: spacing.md,
    maxHeight: '75%',
  },
  title: { color: colors.textDim, fontSize: 13, textAlign: 'center', paddingHorizontal: spacing.xl, paddingBottom: spacing.sm },
  list: { flexGrow: 0 },
  option: { paddingHorizontal: spacing.xl, paddingVertical: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  cancel: { marginTop: spacing.xs },
  pressed: { backgroundColor: colors.surface },
  label: { color: colors.text, fontSize: 16 },
  hint: { color: colors.textFaint, fontSize: 12, marginTop: 2 },
  footer: { color: colors.textFaint, fontSize: 13, lineHeight: 18, paddingHorizontal: spacing.xl, paddingVertical: spacing.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
});
