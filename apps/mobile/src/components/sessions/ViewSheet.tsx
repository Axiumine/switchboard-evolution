import Ionicons from '@expo/vector-icons/Ionicons';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Sheet } from '@/components/Sheet';
import { SEARCH_N_MAX, SEARCH_N_MIN, type ViewPatch, type ViewPrefs } from '@/sessions/list-prefs';
import { samePlace, type PlaceChoice } from '@/sessions/view';
import {
  CLI_LABELS, defaults, filtersActive, groupChoices, includesClosed, PERIODS, PIN_FILTERS,
  sortChoices, STATUS_FILTERS, type Cli, type Place,
} from '@/shared/vendor/session-view-model';
import { chrome, colors, spacing } from '@/theme';

type Props = {
  visible: boolean;
  /** The choices as the list on screen applies them. */
  view: ViewPrefs;
  onChange: (patch: ViewPatch) => void;
  onClose: () => void;
  /** A project's list: no project to filter, group or sort by. */
  inProject: boolean;
  clis: Cli[];
  places: { projects: PlaceChoice[]; folders: PlaceChoice[] };
  /** Whether the computer can search the first or last messages alone. */
  windows: boolean;
};

const WHICH: [ViewPrefs['search']['which'], string][] = [['first', 'First'], ['last', 'Last'], ['all', 'All']];

/**
 * "Filter & view", the desktop's Sessions panel as a bottom sheet, in its
 * order: search in messages, which sessions, the filters, the sort and the
 * groups. How cards are laid out on a screen (layout, carousels, card sizes)
 * is the desktop's alone.
 */
export function ViewSheet({ visible, view, onChange, onClose, inProject, clis, places, windows }: Props) {
  const [placesOpen, setPlacesOpen] = useState(false);
  const { filters, sort, group, search } = view;
  const closed = includesClosed(view);
  const forced = filters.status === 'stopped';
  const projects = inProject ? [] : places.projects;
  const { folders } = places;
  // A project in one folder has no folder to choose between.
  const showPlace = !inProject || folders.length > 1 || !!filters.place;
  const placeLabel = filters.place
    ? [...projects, ...folders].find((c) => samePlace(c.place, filters.place))?.label ?? 'Chosen'
    : inProject ? 'All folders' : 'All places';
  const toggleCli = (cli: Cli) => onChange({ filters: { clis: filters.clis.includes(cli) ? filters.clis.filter((c) => c !== cli) : [...filters.clis, cli] } });
  const choosePlace = (place: Place | null) => { setPlacesOpen(false); onChange({ filters: { place } }); };
  const close = () => { setPlacesOpen(false); onClose(); };

  return (
    <Sheet visible={visible} title="Filter & view" closeLabel="Done" onClose={close}>
      <Section title="Search">
        <Check label="Search in messages" checked={search.inMessages} onPress={() => onChange({ search: { inMessages: !search.inMessages } })} />
        {search.inMessages && windows ? (
          <>
            <Choices label="Which messages" choices={WHICH} value={search.which} onChange={(which) => onChange({ search: { which } })} />
            {search.which !== 'all' ? (
              <Stepper value={search.n} min={SEARCH_N_MIN} max={SEARCH_N_MAX} label="How many messages" onChange={(n) => onChange({ search: { n } })} />
            ) : null}
          </>
        ) : null}
        {search.inMessages && !windows ? <Text style={styles.note}>This computer searches all messages.</Text> : null}
      </Section>

      <Section title="Sessions">
        <Check
          label="Include closed"
          checked={closed}
          disabled={forced}
          hint={forced ? 'The “Not running” status lists closed sessions' : undefined}
          onPress={() => onChange({ includeClosed: !view.includeClosed })}
        />
        <Check label="Show archived" checked={view.showArchived} disabled={!closed} onPress={() => onChange({ showArchived: !view.showArchived })} />
      </Section>

      <Section title="Filter">
        <Choices label="Status" choices={STATUS_FILTERS} value={filters.status} onChange={(status) => onChange({ filters: { status } })} />
        <Choices label="Pinned" choices={PIN_FILTERS} value={filters.pinned} onChange={(pinned) => onChange({ filters: { pinned } })} />
        <Field label="CLI">
          {clis.map((cli) => (
            <Chip key={cli} label={CLI_LABELS[cli]} role="checkbox" on={filters.clis.includes(cli)} onPress={() => toggleCli(cli)} />
          ))}
        </Field>
        <Choices label="Period" choices={PERIODS} value={filters.period} onChange={(period) => onChange({ filters: { period } })} />
        {showPlace ? (
          <>
            <Pressable
              onPress={() => setPlacesOpen((open) => !open)}
              style={({ pressed }) => [styles.row, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel={`${inProject ? 'Folder' : 'Place'}: ${placeLabel}`}
              accessibilityState={{ expanded: placesOpen }}
            >
              <Text style={styles.rowLabel}>{inProject ? 'Folder' : 'Place'}</Text>
              <Text style={[styles.value, filters.place && styles.valueOn]} numberOfLines={1}>{placeLabel}</Text>
              <Ionicons name={placesOpen ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textDim} />
            </Pressable>
            {placesOpen ? (
              <View>
                <PlaceRow label={inProject ? 'All folders' : 'All places'} on={!filters.place} onPress={() => choosePlace(null)} />
                {projects.length ? <Text style={styles.placeHead}>Projects</Text> : null}
                {projects.map((c) => <PlaceRow key={`p:${c.label}:${JSON.stringify(c.place)}`} label={c.label} on={samePlace(c.place, filters.place)} onPress={() => choosePlace(c.place)} />)}
                {folders.length ? <Text style={styles.placeHead}>Folders</Text> : null}
                {folders.map((c) => <PlaceRow key={`f:${JSON.stringify(c.place)}`} label={c.label} on={samePlace(c.place, filters.place)} onPress={() => choosePlace(c.place)} />)}
              </View>
            ) : null}
          </>
        ) : null}
        <Link label="Reset filters" disabled={!filtersActive(filters)} onPress={() => onChange({ filters: defaults().filters })} />
      </Section>

      <Section title="Sort">
        <Choices label="Sort by" choices={sortChoices(inProject)} value={sort.by} onChange={(by) => onChange({ sort: { by } })} />
        <Check label="Reverse order" checked={sort.dir === 'asc'} onPress={() => onChange({ sort: { dir: sort.dir === 'asc' ? 'desc' : 'asc' } })} />
      </Section>

      <Section title="Group">
        <Choices label="Group by" choices={groupChoices(inProject)} value={group.by} onChange={(by) => onChange({ group: { by } })} />
      </Section>
    </Sheet>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle} accessibilityRole="header">{title}</Text>
      {children}
    </View>
  );
}

function Check({ label, checked, disabled, hint, onPress }: { label: string; checked: boolean; disabled?: boolean; hint?: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.row, pressed && styles.pressed, disabled && styles.off]}
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked, disabled: !!disabled }}
    >
      <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={20} color={checked ? colors.accent : colors.textDim} />
      <View style={styles.rowText}>
        <Text style={styles.checkLabel}>{label}</Text>
        {hint ? <Text style={styles.note}>{hint}</Text> : null}
      </View>
    </Pressable>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <View style={styles.chips}>{children}</View>
    </View>
  );
}

function Chip({ label, on, role = 'radio', onPress }: { label: string; on: boolean; role?: 'radio' | 'checkbox'; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.chip, on && styles.chipOn, pressed && styles.pressed]}
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityState={{ checked: on }}
    >
      <Text style={[styles.chipText, on && styles.chipTextOn]}>{label}</Text>
    </Pressable>
  );
}

function Choices<V extends string>({ label, choices, value, onChange }: { label: string; choices: [V, string][]; value: V; onChange: (value: V) => void }) {
  return (
    <Field label={label}>
      {choices.map(([key, text]) => <Chip key={key} label={text} on={key === value} onPress={() => onChange(key)} />)}
    </Field>
  );
}

function Stepper({ value, min, max, label, onChange }: { value: number; min: number; max: number; label: string; onChange: (value: number) => void }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <View style={styles.fill} />
      <StepButton icon="remove" label="One message fewer" disabled={value <= min} onPress={() => onChange(value - 1)} />
      <Text style={styles.number}>{value}</Text>
      <StepButton icon="add" label="One message more" disabled={value >= max} onPress={() => onChange(value + 1)} />
    </View>
  );
}

function StepButton({ icon, label, disabled, onPress }: { icon: 'add' | 'remove'; label: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.step, pressed && styles.pressed, disabled && styles.off]}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
    >
      <Ionicons name={icon} size={18} color={colors.text} />
    </Pressable>
  );
}

function PlaceRow({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.place, pressed && styles.pressed]}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: on }}
    >
      <Text style={[styles.checkLabel, styles.fill, on && styles.valueOn]} numberOfLines={1}>{label}</Text>
      {on ? <Ionicons name="checkmark" size={18} color={colors.accent} /> : null}
    </Pressable>
  );
}

function Link({ label, disabled, onPress }: { label: string; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.link, pressed && styles.pressed, disabled && styles.off]}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
    >
      <Text style={styles.linkText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  section: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingVertical: spacing.sm },
  sectionTitle: { color: colors.textDim, fontSize: 12, fontWeight: '700', letterSpacing: 0.4, textTransform: 'uppercase', paddingHorizontal: spacing.xl, paddingVertical: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 44, paddingHorizontal: spacing.xl, paddingVertical: spacing.xs },
  rowText: { flex: 1 },
  rowLabel: { color: colors.textDim, fontSize: 13 },
  checkLabel: { color: colors.text, fontSize: 15 },
  value: { flex: 1, color: colors.text, fontSize: 15, textAlign: 'right' },
  valueOn: { color: colors.accent },
  note: { color: colors.textFaint, fontSize: 12, paddingHorizontal: 0 },
  field: { paddingHorizontal: spacing.xl, paddingVertical: spacing.xs, gap: spacing.xs },
  fieldLabel: { color: colors.textDim, fontSize: 13 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: { minHeight: 36, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: 18, borderWidth: 1, borderColor: colors.border },
  chipOn: { backgroundColor: 'rgba(128,136,255,0.18)', borderColor: colors.accent },
  chipText: { color: colors.textDim, fontSize: 13 },
  chipTextOn: { color: colors.text },
  fill: { flex: 1 },
  step: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  number: { color: colors.text, fontSize: 15, minWidth: 26, textAlign: 'center', fontVariant: ['tabular-nums'] },
  placeHead: { color: colors.textFaint, fontSize: 12, paddingHorizontal: spacing.xl, paddingTop: spacing.sm },
  place: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 40, paddingHorizontal: spacing.xl + spacing.md },
  link: { alignSelf: 'flex-start', minHeight: 36, justifyContent: 'center', paddingHorizontal: spacing.xl },
  linkText: { color: colors.accent, fontSize: 14 },
  pressed: { backgroundColor: chrome.list.pressed ?? colors.surface },
  off: { opacity: 0.45 },
});
