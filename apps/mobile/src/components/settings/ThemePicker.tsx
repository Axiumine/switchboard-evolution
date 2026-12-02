import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { FlatList, Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { filterThemes, themeRows } from '@/app-theme/picker';
import { Field } from '@/components/form';
import { useWindowInsets } from '@/layout/bottomInset';
import { chrome, colors, spacing } from '@/theme';

const ROW = 56;

/**
 * The app theme: the current one in a row; the list, too long for a sheet, on a
 * page of its own with a search, each theme with its kind and its colours.
 */
export function ThemePicker({ title, choices, selected, onSelect }: {
  title: string;
  choices: readonly { key: string; label: string }[];
  selected: string;
  onSelect: (key: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const insets = useWindowInsets();
  const rows = themeRows(choices);
  const shown = filterThemes(rows, query);
  const current = rows.find((row) => row.key === selected);
  const close = () => { setOpen(false); setQuery(''); };
  // It opens a little above the theme in use.
  const first = Math.max(0, rows.findIndex((row) => row.key === selected) - 2);

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.select, pressed && styles.dim]}
        accessibilityRole="button"
        accessibilityLabel={`${title}: ${current?.label ?? selected}`}
      >
        <Text style={styles.selectText} numberOfLines={1}>{current?.label ?? selected}</Text>
        <Ionicons name="chevron-forward" size={16} color={colors.textFaint} />
      </Pressable>
      <Modal visible={open} animationType="slide" onRequestClose={close} statusBarTranslucent navigationBarTranslucent>
        <View style={[styles.screen, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
          <View style={styles.header}>
            <Text style={styles.title} numberOfLines={1}>{title}</Text>
            <Pressable onPress={close} style={styles.close} accessibilityRole="button" accessibilityLabel="Close">
              <Ionicons name="close" size={24} color={chrome.header.text} />
            </Pressable>
          </View>
          <View style={styles.search}>
            <Field value={query} onChangeText={setQuery} placeholder="Search themes" accessibilityLabel="Search themes" returnKeyType="search" />
          </View>
          <FlatList
            // A search starts at its first result.
            key={query ? 'found' : 'all'}
            data={shown}
            keyExtractor={(row) => row.key}
            getItemLayout={(_, index) => ({ length: ROW, offset: ROW * index, index })}
            initialScrollIndex={query || !first ? undefined : first}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={<Text style={styles.empty}>No theme matches.</Text>}
            renderItem={({ item }) => {
              const on = item.key === selected;
              return (
                <Pressable
                  onPress={() => { close(); onSelect(item.key); }}
                  style={({ pressed }) => [styles.row, on && styles.on, pressed && styles.dim]}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={`${item.label}, ${item.kind}`}
                >
                  <View style={[styles.swatch, { backgroundColor: item.background }]}>
                    <View style={[styles.accent, { backgroundColor: item.accent }]} />
                  </View>
                  <View style={styles.names}>
                    <Text style={styles.name} numberOfLines={1}>{item.label}</Text>
                    <Text style={styles.kind} numberOfLines={1}>{item.kind}</Text>
                  </View>
                  {on ? <Ionicons name="checkmark" size={20} color={colors.accent} /> : null}
                </Pressable>
              );
            }}
          />
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  select: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, backgroundColor: chrome.input.background, borderRadius: 8, paddingHorizontal: spacing.md, ...chrome.input.frame },
  selectText: { flex: 1, color: chrome.input.text, fontSize: 15 },
  screen: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 52, paddingStart: spacing.lg, paddingEnd: spacing.xs, backgroundColor: chrome.header.background },
  title: { flex: 1, color: chrome.header.text, fontSize: 17, fontWeight: '600' },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  search: { padding: spacing.md },
  row: { height: ROW, flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg },
  on: { backgroundColor: chrome.list.selected ?? 'rgba(128,136,255,0.14)' },
  dim: { opacity: 0.7 },
  swatch: { width: 36, height: 28, borderRadius: 6, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  accent: { width: 14, height: 14, borderRadius: 7 },
  names: { flex: 1, minWidth: 0 },
  name: { color: colors.text, fontSize: 15 },
  kind: { color: colors.textFaint, fontSize: 12 },
  empty: { color: colors.textFaint, textAlign: 'center', marginTop: spacing.xl },
});
