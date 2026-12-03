import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';

import { ProjectActions } from '@/components/project/ProjectActions';
import { Sheet, type SheetOption } from '@/components/Sheet';
import { useMinute, useProjectTree } from '@/projects/queries';
import { groupHasActions, groupSize, newSessionParams, sessionsToArchive } from '@/sessions/group-actions';
import { shortProjectPath, type Session } from '@/sessions/model';
import { refreshSessionLists } from '@/sessions/refresh';
import { isLive } from '@/sessions/search-stop';
import { projectOf, type ListGroup } from '@/sessions/view';
import { request, useConnection } from '@/store/connection';
import { chrome, colors, spacing } from '@/theme';

const newSessionIn = (group: ListGroup) => {
  const params = newSessionParams(group);
  if (params) router.push({ pathname: '/new', params });
};

/** A group's header: tap to fold it away; a folder's or a project's has + and ⋯. */
export function GroupHeader({ group, collapsed, onToggle, onMenu }: {
  group: ListGroup;
  collapsed: boolean;
  onToggle: () => void;
  onMenu: () => void;
}) {
  const actions = groupHasActions(group);
  const count = groupSize(group);
  return (
    <View style={styles.header}>
      <Pressable
        onPress={onToggle}
        onLongPress={actions ? onMenu : undefined}
        style={({ pressed }) => [styles.title, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={`${group.label}, ${count} session${count === 1 ? '' : 's'}`}
        accessibilityState={{ expanded: !collapsed }}
      >
        <Ionicons name={collapsed ? 'chevron-forward' : 'chevron-down'} size={14} color={colors.textDim} />
        <Text style={styles.label} numberOfLines={1}>{group.label}</Text>
        <Text style={styles.count}>{count}</Text>
      </Pressable>
      {actions ? (
        <>
          <HeaderAction icon="add" label={`New session in ${group.label}`} onPress={() => newSessionIn(group)} />
          <HeaderAction icon="ellipsis-horizontal" label={`More for ${group.label}`} onPress={onMenu} />
        </>
      ) : null}
    </View>
  );
}

function HeaderAction({ icon, label, onPress }: { icon: 'add' | 'ellipsis-horizontal'; label: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.action, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Ionicons name={icon} size={18} color={colors.textDim} />
    </Pressable>
  );
}

/** Stop what runs, then archive: as the desktop's "Archive all sessions…" of a folder. */
async function archiveAll(sessions: Session[]) {
  const live = useConnection.getState().live;
  try {
    for (const session of sessions) {
      if (isLive(live[session.sessionId])) await request('stop-session', [session.sessionId]);
      await request('archive-session', [session.sessionId, 1]);
    }
  } catch (err: any) {
    Alert.alert('That did not work', err?.message || String(err));
  } finally {
    useConnection.getState().refreshLive();
    refreshSessionLists();
  }
}

/**
 * The ⋯ of a group: a project's own menu, or a folder's new session, its
 * project and "Archive all sessions…". The desktop's folder tasks, schedules,
 * folder settings and Hide worktree are not offered to the phone.
 */
export function GroupMenu({ group, sessions, inProject, onClose }: {
  group: ListGroup | null;
  /** Every session known, to archive the folder's ones. */
  sessions: Session[];
  inProject: boolean;
  onClose: () => void;
}) {
  const now = useMinute();
  const tree = useProjectTree();
  const projects = tree.data?.projects || [];
  const project = group?.kind === 'project' ? projects.find((p) => p.id === group.projectId) ?? null : null;

  const options: SheetOption[] = [];
  const path = group?.kind === 'folder' ? group.path : undefined;
  if (group && path) {
    const first = [...group.cards, ...group.older][0]?.session;
    const holder = first ? projectOf(first, projects) : null;
    options.push({ label: 'New session…', onPress: () => newSessionIn(group) });
    if (holder && !inProject) {
      options.push({ label: `Open ${holder.name}`, hint: 'project', onPress: () => router.push({ pathname: '/project/[id]', params: { id: holder.id } }) });
    }
    const archive = sessionsToArchive(sessions, path);
    if (archive.length) {
      options.push({
        label: 'Archive all sessions…',
        destructive: true,
        onPress: () => Alert.alert(`Archive all ${archive.length} session${archive.length > 1 ? 's' : ''} in ${shortProjectPath(path)}?`, undefined, [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Archive', style: 'destructive', onPress: () => { archiveAll(archive); } },
        ]),
      });
    }
  }

  return (
    <>
      <Sheet visible={!!path} title={group?.label} options={options} onClose={onClose} />
      <ProjectActions project={project} now={now} onClose={onClose} />
    </>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', paddingRight: spacing.sm, backgroundColor: colors.background },
  title: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 40, paddingLeft: spacing.lg, paddingRight: spacing.sm },
  label: { flexShrink: 1, color: colors.textDim, fontSize: 12, fontWeight: '700', letterSpacing: 0.4 },
  count: { color: colors.textFaint, fontSize: 12 },
  action: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 20 },
  pressed: { backgroundColor: chrome.list.pressed ?? colors.surface },
});
