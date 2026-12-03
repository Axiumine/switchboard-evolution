// What the header of a folder's or a project's group offers, as the desktop's
// + and ⋯ (public/session-overview-groups.js). Groups of the other kinds get
// neither.

import type { Session } from './model';
import { isWorktreePath, type ListGroup } from './view';

export function groupHasActions(group: ListGroup): boolean {
  if (group.kind === 'folder') return !!group.path;
  return group.kind === 'project' && !!group.projectId;
}

/** Every session of a group, the ones behind "+ N older" too. */
export function groupSize(group: ListGroup): number {
  return group.cards.length + group.older.length;
}

/** The new-session screen's params for a group's +: its project, its worktree (in the project that holds it) or its folder. */
export function newSessionParams(group: ListGroup): Record<string, string> | null {
  if (!groupHasActions(group)) return null;
  if (group.kind === 'project') return { target: `p:${group.projectId}` };
  const path = group.path as string;
  if (!isWorktreePath(path)) return { folder: path };
  const projectId = [...group.cards, ...group.older].find((card) => card.session.projectId)?.session.projectId;
  return { worktree: path, ...(projectId ? { projectId } : {}) };
}

/**
 * What "Archive all sessions…" of a folder archives: every session there that
 * is not archived yet. Plain terminals have nothing to archive.
 */
export function sessionsToArchive(sessions: readonly Session[], path: string): Session[] {
  return sessions.filter((s) => s.projectPath === path && !s.archived && s.type !== 'terminal');
}
