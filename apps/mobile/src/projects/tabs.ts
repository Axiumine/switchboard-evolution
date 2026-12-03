export type ProjectTab = 'overview' | 'session' | 'plan' | 'todos' | 'files' | 'git' | 'knowledge' | 'env' | 'settings';

/**
 * The project page's tabs, in the desktop's order. Sessions shows the session
 * opened in the project (its chat or terminal) or the cards of all its
 * sessions, and is there while one runs or once one was opened.
 */
export const PROJECT_TABS: readonly { key: ProjectTab; label: string }[] = [
  { key: 'overview', label: 'Overview' },
  { key: 'session', label: 'Sessions' },
  { key: 'plan', label: 'Plan' },
  { key: 'todos', label: 'Todos' },
  { key: 'files', label: 'Files' },
  { key: 'git', label: 'Git' },
  // The code graph of the attached folders (codebase-memory-mcp), when the computer offers it.
  { key: 'knowledge', label: 'Node Knowledge' },
  // The local.env.sh of the project folder and of each attached folder, when the computer offers it.
  { key: 'env', label: 'Env' },
  { key: 'settings', label: 'Settings' },
];

/**
 * The notes after the Plan and Todos tabs, as on the desktop: the phases done
 * of all (`3/7`) and the number of open todos. Nothing for a tab with nothing
 * to count, or while the plan is not there.
 */
export function planTabMeta(data: { error?: string; plan: { done: number; total: number }; todos: { done: boolean }[] } | undefined): Partial<Record<ProjectTab, string>> | undefined {
  if (!data || data.error) return undefined;
  const meta: Partial<Record<ProjectTab, string>> = {};
  if (data.plan.total) meta.plan = `${data.plan.done}/${data.plan.total}`;
  const open = data.todos.filter((t) => !t.done).length;
  if (open) meta.todos = String(open);
  return Object.keys(meta).length ? meta : undefined;
}

/** How far a sideways swipe on the project page must go to change tab, in dp; or how far at least, when fast. */
export const SWIPE_DISTANCE = 64;
export const SWIPE_MIN_DISTANCE = 28;
/** Fast enough (dp/s) for a short swipe to count. */
export const SWIPE_VELOCITY = 600;

/**
 * The tab a sideways swipe on the project page goes to: the next one for a
 * swipe to the left, the one before for a swipe to the right, as the tabs sit
 * in the bar. Null when it was short and slow, more up or down than sideways,
 * or there is no tab that way (no wrapping around).
 */
export function swipeTab(
  tabs: readonly { key: ProjectTab }[],
  active: ProjectTab,
  { dx, dy, vx }: { dx: number; dy: number; vx: number },
): ProjectTab | null {
  const distance = Math.abs(dx);
  const far = distance >= SWIPE_DISTANCE || (distance >= SWIPE_MIN_DISTANCE && Math.abs(vx) >= SWIPE_VELOCITY);
  if (!far || distance < Math.abs(dy) * 1.5) return null;
  const index = tabs.findIndex((tab) => tab.key === active);
  if (index < 0) return null;
  return tabs[index + (dx < 0 ? 1 : -1)]?.key ?? null;
}

/**
 * The Git tab's views, as on the desktop: History | Changes | Worktrees | Pull
 * Requests | Actions, History first and the one a project opens on. Pull
 * Requests is "PRs" here, so the five fit across a phone.
 */
export type GitView = 'changes' | 'history' | 'worktrees' | 'pulls' | 'actions';

export const GIT_VIEWS: readonly { key: GitView; label: string; a11y?: string }[] = [
  { key: 'history', label: 'History' },
  { key: 'changes', label: 'Changes' },
  { key: 'worktrees', label: 'Worktrees' },
  { key: 'pulls', label: 'PRs', a11y: 'Pull Requests' },
  { key: 'actions', label: 'Actions' },
];

/** Tabs that became views of the Git tab, for links made before. */
const MOVED_TO_GIT: Record<string, GitView> = { gitgraph: 'history', worktrees: 'worktrees' };

/** A tab from a route param: anything unknown (missing, a list, a stale link) opens Overview. */
export function parseTab(value: unknown): ProjectTab {
  if (typeof value === 'string' && MOVED_TO_GIT[value]) return 'git';
  return PROJECT_TABS.find((tab) => tab.key === value)?.key ?? 'overview';
}

/** The Git view a route param asks for, if it names one (or one of the old tabs): else null. */
export function parseGitView(value: unknown): GitView | null {
  if (typeof value !== 'string') return null;
  return GIT_VIEWS.find((view) => view.key === value)?.key ?? MOVED_TO_GIT[value] ?? null;
}

/** How the Sessions tab shows the project's sessions: one session, or the cards of all of them (the desktop's Split and Cards). */
export type SessionsMode = 'session' | 'cards';

/** Whether the project page has its Sessions tab. Cards once opened keep it, so it stays while their last session stops. */
export function hasSessionsTab({ sessionId, running, mode }: { sessionId: string | null; running: boolean; mode: SessionsMode | undefined }): boolean {
  return !!sessionId || running || mode === 'cards';
}

/** What the Sessions tab shows: the cards when asked for, or when no session was opened here yet. */
export function sessionsModeFor(sessionId: string | null, mode: SessionsMode | undefined): SessionsMode {
  return mode === 'cards' || !sessionId ? 'cards' : 'session';
}

/** What the Session tab shows of its session: the conversation or the live terminal. */
export type SessionView = 'chat' | 'terminal';

export function parseSessionView(value: unknown): SessionView | undefined {
  return value === 'chat' || value === 'terminal' ? value : undefined;
}

/**
 * The Node Knowledge tab's views, as on the desktop but the Lens: CBM's own
 * web page stays on the computer (it has no login).
 */
export type KnowledgeView = 'overview' | 'search' | 'trace' | 'impact' | 'query' | 'adr' | 'coverage' | 'compare' | 'settings';

export const KNOWLEDGE_VIEWS: readonly { key: KnowledgeView; label: string }[] = [
  { key: 'overview', label: 'Overview' },
  { key: 'search', label: 'Search' },
  { key: 'trace', label: 'Trace' },
  { key: 'impact', label: 'Impact' },
  { key: 'query', label: 'Query' },
  { key: 'adr', label: 'ADR' },
  { key: 'coverage', label: 'Coverage' },
  { key: 'compare', label: 'Compare' },
  { key: 'settings', label: 'Settings' },
];

export function parseKnowledgeView(value: unknown): KnowledgeView {
  return KNOWLEDGE_VIEWS.find((view) => view.key === value)?.key ?? 'overview';
}

/** Each tab and Git view keeps its own scroll offset. */
export type ScrollKey = ProjectTab | GitView;
