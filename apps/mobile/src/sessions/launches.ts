import { sessionTitle, type Folder, type Session } from './model';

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
