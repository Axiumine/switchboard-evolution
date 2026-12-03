// A session and what the phone knows of it, as the desktop's pages show it:
// its title and CLI, its live state and its marks. Which sessions the Sessions
// tab lists, and how, is view.ts.

/** A session as get-projects returns it. */
export type Session = {
  sessionId: string;
  summary?: string | null;
  firstPrompt?: string | null;
  name?: string | null;
  aiTitle?: string | null;
  created?: string | null;
  modified?: string | null;
  messageCount?: number;
  projectPath: string;
  runtime?: string | null;
  type?: string;
  /** The conversation it is part of: closed ones of one slug stand as one in the Sessions list. */
  slug?: string | null;
  starred?: number;
  /** A pinned session's star color, an index into STAR_TINTS (star-tints.js); none from an older desktop. */
  starTint?: number | null;
  /** A pinned session's place among its project's pinned ones (pinned-order.js); null until a drag, none from an older desktop. */
  pinRank?: number | null;
  archived?: number;
  projectId?: string | null;
  trackId?: string | null;
  /** The session that started it with Switchboard's tools (launches.ts); none from an older desktop. */
  launchedBy?: string | null;
  /** Its name in the squad of the sessions started by sessions ('lead' for the first one). */
  squadName?: string | null;
};

/** A folder as get-projects returns it. */
export type Folder = { folder: string; projectPath: string; sessions: Session[] };

/**
 * A live PTY, from get-session-states and the events that follow.
 * `busySince` is when this phone saw it start working (ms); unknown when it
 * was already working when the phone connected. `subagents` is set while a
 * subagent works for the session, even if its main agent waits and is not
 * busy; an older desktop never says, which reads as false.
 */
export type LiveState = { busy: boolean; attention: boolean; exited: boolean; starting: boolean; busySince?: number; subagents?: boolean };

export type SessionState = 'attention' | 'busy' | 'subagent' | 'running' | 'idle';

/**
 * Unread and needs-you marks, as the desktop window keeps them: a session that
 * finished, or asked for something, while nobody was looking. Opening it on
 * the desktop or on a phone clears them.
 */
export type Notices = { ready: Set<string>; attention: Set<string> };

/** What a row shows: the live states, plus finished and not yet read. */
export type RowState = SessionState | 'unread';

/** Same cleanup as the desktop's cleanDisplayName. */
export function cleanDisplayName(name: string | null | undefined): string {
  if (!name) return '';
  let text = name;
  const prefix = 'Implement the following plan:';
  if (text.startsWith(prefix)) text = text.slice(prefix.length).trim();
  text = text.replace(/<\/?[a-zA-Z][a-zA-Z0-9_-]*(?:\s[^>]*)?\/?>/g, ' ');
  return text.replace(/\s+/g, ' ').trim();
}

/** Name, then the CLI's title, then the summary, as the desktop shows it. */
export function sessionTitle(session: Session): string {
  if (session.type === 'terminal') return cleanDisplayName(session.name) || 'Terminal';
  return cleanDisplayName(session.name || session.aiTitle || session.summary) || 'New session';
}

/** The last two parts of a path: "Switchboard/contributions". */
export function shortProjectPath(projectPath: string): string {
  return projectPath.split(/[\\/]/).filter(Boolean).slice(-2).join('/');
}

/**
 * The CLIs the desktop runs, in its order: their names, and whether a session
 * can be forked (OpenCode's fork goes through its service, which the desktop
 * does not use yet). The list of CLIs to start comes from the desktop
 * (get-harnesses); this names the sessions that already exist.
 */
const CLIS: Record<string, { label: string; canFork: boolean }> = {
  claude: { label: 'Claude', canFork: true },
  codex: { label: 'Codex', canFork: true },
  opencode: { label: 'OpenCode', canFork: false },
};

/** A CLI's name. Sessions from before the desktop recorded the CLI are Claude's. */
export function runtimeLabel(runtime: string | null | undefined): string {
  const id = runtime || 'claude';
  return CLIS[id]?.label ?? id.charAt(0).toUpperCase() + id.slice(1);
}

export function cliLabel(session: Pick<Session, 'type' | 'runtime'>): string {
  if (session.type === 'terminal') return 'Terminal';
  return runtimeLabel(session.runtime);
}

/** Whether a session that is not running can be forked into a new one. */
export function canFork(session: Pick<Session, 'type' | 'runtime'>): boolean {
  if (session.type === 'terminal') return false;
  return CLIS[session.runtime || 'claude']?.canFork !== false;
}

/** "just now", "5m ago", "3h ago", "2d ago", then the date. */
export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  const time = Date.parse(iso || '');
  if (Number.isNaN(time)) return '';
  const minutes = Math.floor((now - time) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const date = new Date(time);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(date.getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}) });
}

/** What a row shows: waiting for you first, then working, then a subagent working, then just running. */
export function sessionState(live: LiveState | undefined): SessionState {
  if (!live || live.exited) return 'idle';
  if (live.attention) return 'attention';
  if (live.busy) return 'busy';
  if (live.subagents) return 'subagent';
  return 'running';
}

/** The marks from get-session-notices or its event. */
export function noticesFrom(raw: unknown): Notices {
  const ids = (list: unknown) => new Set(Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : []);
  const value = (raw && typeof raw === 'object' ? raw : {}) as { ready?: unknown; attention?: unknown };
  return { ready: ids(value.ready), attention: ids(value.attention) };
}

/** Needs-you first (live, or kept by the desktop), then working, then a subagent working, then unread, as the desktop orders them. */
export function rowState(sessionId: string, live: LiveState | undefined, notices: Notices): RowState {
  const state = sessionState(live);
  if (state === 'attention' || notices.attention.has(sessionId)) return 'attention';
  if (state === 'busy' || state === 'subagent') return state;
  if (notices.ready.has(sessionId)) return 'unread';
  return state;
}

/**
 * The live states from get-session-states. A session that was working and
 * still is keeps the start the phone saw; one found working has none.
 */
export function liveFromStates(states: any[], previous: Record<string, LiveState> = {}): Record<string, LiveState> {
  const live: Record<string, LiveState> = {};
  for (const s of states) {
    const state: LiveState = { busy: !!s.busy, attention: !!s.attention, exited: !!s.exited, starting: !!s.starting, subagents: !!s.subagents };
    const before = previous[s.sessionId];
    if (state.busy && before?.busy && before.busySince !== undefined) state.busySince = before.busySince;
    live[s.sessionId] = state;
  }
  return live;
}

/** Apply one event from the desktop to the live states. Returns a new map, or the same one if nothing changed. */
export function applyLiveEvent(live: Record<string, LiveState>, event: string, args: any[], now = Date.now()): Record<string, LiveState> {
  const [id] = args;
  if (typeof id !== 'string') return live;
  const current = live[id] || { busy: false, attention: false, exited: false, starting: false };
  switch (event) {
    case 'cli-busy-state': {
      const busy = !!args[1];
      const busySince = busy ? (current.busy ? current.busySince : now) : undefined;
      // Working again means the question was answered.
      return { ...live, [id]: { ...current, exited: false, busy, attention: busy ? false : current.attention, busySince } };
    }
    case 'cli-subagent-state': {
      const subagents = !!args[1];
      // Nothing to clear for a session the phone does not know, and nothing to redraw when it already reads so.
      if (live[id] ? !!current.subagents === subagents : !subagents) return live;
      return { ...live, [id]: { ...current, subagents } };
    }
    case 'terminal-notification':
      return args[2] === 'attention' ? { ...live, [id]: { ...current, attention: true } } : live;
    case 'process-exited':
      return { ...live, [id]: { ...current, exited: true, busy: false, attention: false, busySince: undefined, subagents: false } };
    case 'session-detected':
    case 'session-forked': {
      const [oldId, newId] = args;
      if (typeof newId !== 'string' || !live[oldId]) return live;
      const { [oldId]: moved, ...rest } = live;
      return { ...rest, [newId]: moved };
    }
    default:
      return live;
  }
}

/** How long something has run: "44s", "3m 5s", "1h 5m". */
export function elapsedLabel(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/**
 * The line under a session's title: "Claude · Build · harbor-app · working 44s".
 * `working` is how long it has worked, when known.
 */
export function sessionSubtitle(session: Pick<Session, 'type' | 'runtime' | 'projectPath'>, { track, state, working }: { track?: string | null; state: SessionState; working?: string }): string {
  const folder = session.projectPath.split(/[\\/]/).filter(Boolean).pop();
  const doing = state === 'busy' ? (working ? `working ${working}` : 'working')
    : state === 'attention' ? 'waiting for you'
      : state === 'subagent' ? 'a subagent is working'
        : state === 'idle' ? 'not running' : '';
  return [cliLabel(session), track, folder, doing].filter(Boolean).join(' · ');
}
