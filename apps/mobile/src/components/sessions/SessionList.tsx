import Ionicons from '@expo/vector-icons/Ionicons';
import { useNavigation } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, SectionList, StyleSheet, Text, TextInput, View, type SectionListProps } from 'react-native';

import { usePullRefresh } from '@/components/PullRefresh';
import { askToStop, SearchStopBar } from '@/components/SearchStopBar';
import { SessionActions } from '@/components/SessionActions';
import { SessionRow } from '@/components/SessionRow';
import { Sheet, type SheetOption } from '@/components/Sheet';
import { useSessionMemory } from '@/processes/session-memory';
import { openSessionFromTabs, useOpenSession } from '@/projects/open-session';
import { useMinute } from '@/projects/queries';
import { useViewPrefs, type ViewPatch, type ViewScope } from '@/sessions/list-prefs';
import { launchChip } from '@/sessions/launches';
import { rowState, type Session } from '@/sessions/model';
import { useOverviewSearch } from '@/sessions/overview-search';
import { previewText, useSessionPreviews } from '@/sessions/previews';
import { refreshSessionLists } from '@/sessions/refresh';
import { useListData } from '@/sessions/useListData';
import {
  appliedView, buildSessionList, choicesOn, cliChoices, countLabel, emptyLabel, filterChips, folderOf,
  placeChoices, projectOf, resortKey, samePlaces, type Card, type ListGroup, type Places,
} from '@/sessions/view';
import { defaults, includesClosed, sortChoices } from '@/shared/vendor/session-view-model';
import { request, useConnection } from '@/store/connection';
import { chrome, colors, spacing } from '@/theme';
import { GroupHeader, GroupMenu } from './Groups';
import { ViewSheet } from './ViewSheet';

type Item =
  | { kind: 'card'; card: Card }
  | { kind: 'earlier'; session: Session; parent: string }
  | { kind: 'older'; groupKey: string; count: number };

type Section = { key: string; group: ListGroup; data: Item[] };
type OnViewable = NonNullable<SectionListProps<Item, Section>['onViewableItemsChanged']>;

const keyOf = (item: Item) => (item.kind === 'card' ? item.card.id : item.kind === 'earlier' ? item.session.sessionId : `older:${item.groupKey}`);

/** The closed session a row shows, if it shows one: its preview is worth asking for. */
const closedIn = (item: Item | undefined): Session | null =>
  item?.kind === 'earlier' ? item.session : item?.kind === 'card' && !item.card.live ? item.card.session : null;

const VIEWABILITY = { itemVisiblePercentThreshold: 10 };

const toggled = (set: ReadonlySet<string>, key: string): Set<string> => {
  const next = new Set(set);
  if (!next.delete(key)) next.add(key);
  return next;
};

/**
 * The desktop's Sessions tab on a phone: the search, "Filter & view" (the
 * desktop's panel, as a sheet), the sort and Re-sort, what is filtered, and the
 * sessions in their groups. With `projectId` it is that project's cards, with
 * the choices of its own and Stop for what runs in it. By default only open
 * sessions are listed; closed ones wait behind "Include closed".
 */
export function SessionList({ projectId, onShowSession }: {
  projectId?: string;
  /** A project's cards: back to the session it was showing, when there is one. */
  onShowSession?: () => void;
}) {
  const scope: ViewScope = projectId ? 'project' : 'all';
  const inProject = !!projectId;
  const prefs = useViewPrefs((s) => s[scope]);
  const change = useViewPrefs((s) => s.change);
  const update = useCallback((patch: ViewPatch) => change(scope, patch), [change, scope]);
  const online = useConnection((s) => s.status.state === 'online');

  // Searching looks through the archived sessions too, so they are read as soon as something is typed.
  const [typed, setTyped] = useState(false);
  const data = useListData(prefs.showArchived || typed);
  const { projects, live, notices, reviewing, launches } = data.facts;
  const sessions = useMemo(
    () => (projectId ? data.sessions.filter((s) => projectOf(s, projects)?.id === projectId) : data.sessions),
    [data.sessions, projects, projectId],
  );
  const search = useOverviewSearch({ sessions, projects, search: prefs.search });
  const changeQuery = (text: string) => {
    setTyped(!!text.trim());
    search.setQuery(text);
  };
  const applied = useMemo(() => appliedView(prefs, sessions, projects, inProject), [prefs, sessions, projects, inProject]);

  const now = useMinute();
  const [turn, setTurn] = useState(0);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [earlierOpen, setEarlierOpen] = useState<ReadonlySet<string>>(() => new Set());
  // Cards and groups keep their places until a re-sort, so nothing moves under your finger.
  const key = resortKey(prefs, `${search.search}|${search.settled}|${data.withArchived}`, turn);
  const [kept, setKept] = useState<{ key: string; places: Places } | null>(null);
  const list = useMemo(
    () => buildSessionList(sessions, prefs, data.facts, {
      inProject, searchIds: search.matchIds, leftOut: search.excluded, expanded,
      visibleCount: data.visibleCount, maxAgeDays: data.maxAgeDays, now,
      places: kept?.key === key ? kept.places : null,
    }),
    [sessions, prefs, data.facts, inProject, search.matchIds, search.excluded, expanded, data.visibleCount, data.maxAgeDays, now, kept, key],
  );
  // Set while rendering, so the first frame already has the places kept.
  if (data.ready && (kept?.key !== key || !samePlaces(kept.places, list.places))) setKept({ key, places: list.places });

  const grouped = applied.group.by !== 'none';
  const sections = useMemo<Section[]>(() => {
    const collapsed = new Set(grouped ? applied.group.collapsed : []);
    return list.groups.map((group) => {
      const items: Item[] = [];
      for (const card of group.cards) {
        items.push({ kind: 'card', card });
        if (earlierOpen.has(card.id)) for (const session of card.earlier) items.push({ kind: 'earlier', session, parent: card.id });
      }
      if (group.older.length) items.push({ kind: 'older', groupKey: group.key, count: group.older.length });
      return { key: group.key, group, data: collapsed.has(group.key) ? [] : items };
    });
  }, [list.groups, grouped, applied.group.collapsed, earlierOpen]);

  const [inView, setInView] = useState<Session[]>([]);
  // One function for the list's life: React Native refuses a new one later.
  const [onViewable] = useState((): OnViewable => ({ viewableItems }) => {
    const closed = viewableItems.map((token) => closedIn(token.item as Item | undefined)).filter((s): s is Session => !!s);
    setInView((before) => (before.length === closed.length && before.every((s, i) => s === closed[i]) ? before : closed));
  });
  const previews = useSessionPreviews(inView);
  const memory = useSessionMemory();

  const navigation = useNavigation();
  const openInPage = useOpenSession();
  const open = useCallback((session: Session, view?: 'terminal') => {
    if (projectId) openInPage(session.sessionId, view);
    else openSessionFromTabs(navigation, session, projectOf(session, projects)?.id ?? session.projectId, { inProject: true, view });
  }, [projectId, openInPage, navigation, projects]);
  const press = useCallback((session: Session) => open(session), [open]);

  // The sessions being resumed, so a second tap does not start another.
  const [resuming] = useState(() => new Set<string>());
  const resume = useCallback(async (session: Session) => {
    if (resuming.has(session.sessionId)) return;
    resuming.add(session.sessionId);
    try {
      const result = await request<{ sessionId?: string; error?: string }>('launch-session', [{ mode: 'resume', sessionId: session.sessionId }]);
      if (result.error || !result.sessionId) throw new Error(result.error || 'Could not start the session');
      await useConnection.getState().refreshLive();
      refreshSessionLists();
      open({ ...session, sessionId: result.sessionId }, 'terminal');
    } catch (err: any) {
      Alert.alert('Could not resume', err.message);
    } finally {
      resuming.delete(session.sessionId);
    }
  }, [open, resuming]);

  const [selected, setSelected] = useState<Session | null>(null);
  const [groupMenu, setGroupMenu] = useState<ListGroup | null>(null);
  const [viewOpen, setViewOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const showActions = useCallback((session: Session) => setSelected(session), []);
  const toggleEarlier = useCallback((session: Session) => setEarlierOpen((set) => toggled(set, session.sessionId)), []);
  const { searching, leaveOut } = search;
  const leaveOutRow = useCallback((session: Session) => leaveOut(session.sessionId), [leaveOut]);

  const renderRow = useCallback((session: Session, closed: boolean, earlier: number, inset: boolean) => {
    const id = session.sessionId;
    const folder = folderOf(session, projects).label;
    const project = projectOf(session, projects)?.name;
    return (
      <SessionRow
        session={session}
        state={reviewing?.has(id) ? 'attention' : rowState(id, live[id], notices)}
        onPress={press}
        onLongPress={showActions}
        onLeaveOut={searching && !inset ? leaveOutRow : undefined}
        folder={folder}
        // Not on a project's own list, nor when the groups are projects or it reads as the folder.
        project={inProject || applied.group.by === 'project' || project === folder ? undefined : project}
        ram={memory.get(id)}
        launch={launchChip(session, launches)}
        closed={closed}
        preview={closed ? previewText(previews, session) : null}
        earlier={earlier}
        earlierOpen={earlierOpen.has(id)}
        onToggleEarlier={toggleEarlier}
        onResume={closed && session.type !== 'terminal' ? resume : undefined}
      />
    );
  }, [projects, reviewing, live, notices, press, showActions, searching, leaveOutRow, inProject, applied.group.by, memory, launches, previews, earlierOpen, toggleEarlier, resume]);

  const renderItem = useCallback(({ item }: { item: Item }) => {
    if (item.kind === 'older') {
      return (
        <Pressable
          onPress={() => setExpanded((set) => new Set(set).add(item.groupKey))}
          style={({ pressed }) => [styles.older, pressed && styles.pressed]}
          accessibilityRole="button"
        >
          <Text style={styles.olderText}>{`+ ${item.count} older`}</Text>
        </Pressable>
      );
    }
    if (item.kind === 'earlier') return <View style={styles.earlier}>{renderRow(item.session, true, 0, true)}</View>;
    return renderRow(item.card.session, !item.card.live, item.card.earlier.length, false);
  }, [renderRow]);

  const pull = usePullRefresh(async () => {
    await data.refetch();
    setTurn((t) => t + 1);
  });

  const chips = filterChips(applied.filters, projects);
  const badge = choicesOn(applied, search.searching);
  const sortLabel = sortChoices(inProject).find(([value]) => value === applied.sort.by)?.[1] ?? '';
  const sortOptions: SheetOption[] = sortChoices(inProject).map(([value, label]) => ({
    label,
    hint: value === applied.sort.by ? 'chosen' : undefined,
    onPress: () => update({ sort: { by: value } }),
  }));
  const projectName = projects.find((p) => p.id === projectId)?.name;
  const running = projectId ? sessions.filter((s) => !!live[s.sessionId] && !live[s.sessionId].exited) : [];
  const chosen = selected ? !!live[selected.sessionId] && !live[selected.sessionId].exited : false;
  const rowOptions: SheetOption[] = [];
  if (selected && !chosen && selected.type !== 'terminal') rowOptions.push({ label: 'Resume', onPress: () => resume(selected) });
  if (selected && search.searching) rowOptions.push({ label: 'Leave out of this search', onPress: () => search.leaveOut(selected.sessionId) });

  return (
    <View style={styles.fill}>
      <View style={styles.controls}>
        <TextInput
          value={search.query}
          onChangeText={changeQuery}
          placeholder="Search sessions…"
          placeholderTextColor={colors.textFaint}
          style={styles.search}
          autoCorrect={false}
          autoCapitalize="none"
          clearButtonMode="while-editing"
          accessibilityLabel="Search sessions"
        />
        {search.query ? (
          <Pressable
            onPress={() => update({ search: { inMessages: !prefs.search.inMessages } })}
            style={styles.inMessages}
            accessibilityRole="checkbox"
            accessibilityLabel="Search in messages"
            accessibilityState={{ checked: prefs.search.inMessages }}
          >
            <Ionicons name={prefs.search.inMessages ? 'checkbox' : 'square-outline'} size={18} color={prefs.search.inMessages ? colors.accent : colors.textDim} />
            <Text style={styles.inMessagesText}>Search in messages</Text>
          </Pressable>
        ) : null}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.scroll} contentContainerStyle={styles.bar} keyboardShouldPersistTaps="handled">
          <Tool icon="options-outline" label="Filter & view" badge={badge} on={badge > 0} onPress={() => setViewOpen(true)} />
          <Tool icon="swap-vertical" label={sortLabel} a11y={`Sort by: ${sortLabel}`} onPress={() => setSortOpen(true)} />
          <Tool
            icon={applied.sort.dir === 'asc' ? 'arrow-up' : 'arrow-down'}
            a11y="Reverse order"
            on={applied.sort.dir === 'asc'}
            onPress={() => update({ sort: { dir: applied.sort.dir === 'asc' ? 'desc' : 'asc' } })}
          />
          <Tool icon="refresh" a11y="Re-sort" onPress={() => setTurn((t) => t + 1)} />
        </ScrollView>
        {/* A search has its own count and Stop, under here. */}
        <View style={styles.summary}>
          {onShowSession ? <Tool icon="chatbubble-outline" label="Session" onPress={onShowSession} /> : null}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.fillRow} contentContainerStyle={styles.chipRow} keyboardShouldPersistTaps="handled">
            {search.searching ? null : <Text style={styles.count}>{data.ready ? countLabel(list.total, list.running) : ''}</Text>}
            {chips.map((chip) => (
              <Pressable
                key={chip.key}
                onPress={() => update({ filters: chip.clear })}
                style={({ pressed }) => [styles.chip, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel={`Remove the filter ${chip.label}`}
              >
                <Text style={styles.chipText} numberOfLines={1}>{chip.label}</Text>
                <Ionicons name="close" size={14} color={colors.textDim} />
              </Pressable>
            ))}
          </ScrollView>
          {running.length && !search.searching ? (
            <Tool icon="stop-circle-outline" label={`Stop ${running.length} running`} danger onPress={() => askToStop(running, '', `in ${projectName}`)} />
          ) : null}
        </View>
        {search.searching ? (
          <SearchStopBar results shown={list.total} running={list.runningSessions} leftOut={search.excluded.size} query={search.search} onRestore={search.restore} />
        ) : null}
      </View>
      <SectionList
        sections={sections}
        keyExtractor={keyOf}
        renderItem={renderItem}
        renderSectionHeader={({ section }) => (grouped ? (
          <GroupHeader
            group={section.group}
            collapsed={applied.group.collapsed.includes(section.group.key)}
            onToggle={() => update({ group: { collapsed: [...toggled(new Set(applied.group.collapsed), section.group.key)] } })}
            onMenu={() => setGroupMenu(section.group)}
          />
        ) : null)}
        stickySectionHeadersEnabled
        initialNumToRender={20}
        onViewableItemsChanged={onViewable}
        viewabilityConfig={VIEWABILITY}
        keyboardShouldPersistTaps="handled"
        refreshControl={pull}
        ListEmptyComponent={
          <View style={styles.emptyBox}>
            <Text style={styles.empty}>
              {!online ? '' : data.loading || !data.ready ? 'Loading sessions…' : emptyLabel(applied, search.searching)}
            </Text>
            {online && data.ready && !search.searching && !includesClosed(applied) ? (
              <Pressable onPress={() => update({ includeClosed: true })} style={styles.emptyAction} accessibilityRole="button">
                <Text style={styles.emptyActionText}>Include closed</Text>
              </Pressable>
            ) : null}
            {online && data.ready && !search.searching && chips.length ? (
              <Pressable onPress={() => update({ filters: defaults().filters })} style={styles.emptyAction} accessibilityRole="button">
                <Text style={styles.emptyActionText}>Reset filters</Text>
              </Pressable>
            ) : null}
          </View>
        }
      />
      <ViewSheet
        visible={viewOpen}
        view={applied}
        onChange={update}
        onClose={() => setViewOpen(false)}
        inProject={inProject}
        clis={cliChoices(data.clis, applied.filters.clis)}
        places={placeChoices(sessions, projects, applied.filters.place)}
        windows={search.windows}
      />
      <Sheet visible={sortOpen} title="Sort by" options={sortOptions} onClose={() => setSortOpen(false)} />
      <SessionActions session={selected} onClose={() => setSelected(null)} extra={rowOptions} />
      <GroupMenu group={groupMenu} sessions={data.sessions} inProject={inProject} onClose={() => setGroupMenu(null)} />
    </View>
  );
}

function Tool({ icon, label, a11y, on, danger, badge, onPress }: {
  icon: keyof typeof Ionicons.glyphMap; label?: string; a11y?: string; on?: boolean; danger?: boolean; badge?: number; onPress: () => void;
}) {
  const color = danger ? colors.danger : on ? colors.accent : colors.textDim;
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.tool, on && styles.toolOn, danger && styles.toolDanger, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={a11y || (badge ? `${label}, ${badge} on` : label)}
      accessibilityState={{ selected: !!on }}
    >
      <Ionicons name={icon} size={15} color={color} />
      {label ? <Text style={[styles.toolText, on && styles.toolTextOn, danger && { color }]} numberOfLines={1}>{label}</Text> : null}
      {badge ? <Text style={styles.badge}>{badge}</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.background },
  controls: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.sm, gap: spacing.sm },
  search: {
    color: colors.text,
    backgroundColor: colors.surface,
    borderRadius: 8,
    paddingHorizontal: spacing.md,
    paddingVertical: 9,
    fontSize: 15,
  },
  inMessages: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 32 },
  inMessagesText: { color: colors.textDim, fontSize: 13 },
  // Out to the screen edges (the parent pads by lg), so the pills scroll under them.
  scroll: { marginHorizontal: -spacing.lg, flexGrow: 0 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.lg },
  tool: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 36, paddingHorizontal: 10, borderRadius: 18, borderWidth: 1, borderColor: colors.border },
  toolOn: { backgroundColor: 'rgba(128,136,255,0.18)', borderColor: colors.accent },
  toolDanger: { borderColor: colors.danger },
  toolText: { color: colors.textDim, fontSize: 13 },
  toolTextOn: { color: colors.text },
  badge: { color: chrome.button.text, backgroundColor: colors.accent, fontSize: 11, fontWeight: '700', minWidth: 18, textAlign: 'center', borderRadius: 9, overflow: 'hidden', paddingHorizontal: 4 },
  summary: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  fillRow: { flex: 1 },
  chipRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  count: { color: colors.textFaint, fontSize: 12 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 28, maxWidth: 220, paddingHorizontal: spacing.sm, borderRadius: 14, backgroundColor: colors.surface },
  chipText: { flexShrink: 1, color: colors.textDim, fontSize: 12 },
  pressed: { backgroundColor: chrome.list.pressed ?? colors.surface },
  older: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  olderText: { color: colors.accent, fontSize: 13 },
  earlier: { paddingLeft: spacing.lg },
  emptyBox: { alignItems: 'center', padding: spacing.xl, gap: spacing.md },
  empty: { color: colors.textFaint, textAlign: 'center' },
  emptyAction: { minHeight: 36, justifyContent: 'center', paddingHorizontal: spacing.lg, borderRadius: 18, borderWidth: 1, borderColor: colors.border },
  emptyActionText: { color: colors.accent, fontSize: 14 },
});
