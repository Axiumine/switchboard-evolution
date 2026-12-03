import { cleanDisplayName, sessionTitle, type Folder, type Session } from './model';

// Sessions that other sessions started (the desktop's session-launches.js):
// who started a session, as a chip on its row and a link in its header. A
// session whose launcher is not listed counts as started by none.

/** Every session of every folder, by its id. */
export function launchIndex(folders: readonly Folder[]): Map<string, Session> {
  const byId = new Map<string, Session>();
  for (const folder of folders) for (const session of folder.sessions) byId.set(session.sessionId, session);
  return byId;
}

/** The session that started this one, or null. */
export function launcherOf(session: Session, byId: ReadonlyMap<string, Session>): Session | null {
  const id = session.launchedBy;
  return (id && id !== session.sessionId && byId.get(id)) || null;
}

/** A row's chip: "↳ {launcher's title}", then its name in the squad; null for a session nobody listed started. */
export function launchLabel(session: Session, byId: ReadonlyMap<string, Session>): string | null {
  const launcher = launcherOf(session, byId);
  if (!launcher) return null;
  return `↳ ${sessionTitle(launcher)}` + (session.squadName ? ` · ${session.squadName}` : '');
}

const TITLE_MAX = 40;

/** A session's title cut to fit a chip or a group's name. */
function shortTitle(session: Session): string {
  const title = cleanDisplayName(session.name || session.aiTitle || session.summary || session.firstPrompt) || 'New session';
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title;
}

const children = new WeakMap<ReadonlyMap<string, Session>, Map<string, number>>();

/** How many listed sessions each one started, counted once per index. */
function childCount(session: Session, byId: ReadonlyMap<string, Session>): number {
  let counts = children.get(byId);
  if (!counts) {
    counts = new Map();
    for (const child of byId.values()) {
      const parent = launcherOf(child, byId);
      if (parent) counts.set(parent.sessionId, (counts.get(parent.sessionId) ?? 0) + 1);
    }
    children.set(byId, counts);
  }
  return counts.get(session.sessionId) ?? 0;
}

/**
 * The Sessions list's chip: who started a session and its name in the squad,
 * or how many it started when nobody started it; null otherwise.
 */
export function launchChip(session: Session, byId: ReadonlyMap<string, Session>): string | null {
  const launcher = launcherOf(session, byId);
  if (launcher) return `↳ ${shortTitle(launcher)}` + (session.squadName ? ` · ${session.squadName}` : '');
  const count = childCount(session, byId);
  return count ? `⇢ ${count}` : null;
}

/**
 * The group of a session under "Launched by": a launcher that nobody started is
 * with the sessions it started; those of a launcher that is itself in another
 * group have one of their own; the others are together, last.
 */
export function launchGroupOf(session: Session, byId: ReadonlyMap<string, Session>): { key: string; label: string; last?: boolean } {
  const head = launcherOf(session, byId) || (childCount(session, byId) ? session : null);
  if (!head) return { key: 'none', label: 'Not started by a session', last: true };
  const title = shortTitle(head);
  return { key: head.sessionId, label: launcherOf(head, byId) ? `Started by ${title}` : `${title} and the sessions it started` };
}
