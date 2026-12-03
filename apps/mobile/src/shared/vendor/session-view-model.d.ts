// Copied from packages/shared/session-view-model.d.ts by scripts/sync-shared.mjs.
// Do not edit: change it in packages/shared and run npm run sync-shared.

// Types for session-view-model.js, next to this file.

export type StatusFilter = 'all' | 'running' | 'attention' | 'stopped';
export type PinFilter = 'all' | 'pinned' | 'unpinned';
export type Period = 'any' | 'today' | 'yesterday' | '3d' | '7d' | '30d';
export type Cli = 'claude' | 'codex' | 'opencode' | 'terminal';
export type SortBy = 'activity' | 'priority' | 'created' | 'name' | 'status' | 'place';
export type SortDir = 'desc' | 'asc';
export type GroupBy = 'none' | 'folder' | 'project' | 'cli' | 'kind' | 'status' | 'period' | 'pinned' | 'launcher';
export type LiveStateKey = 'attention' | 'working' | 'ready' | 'idle' | 'stopped';
export type Place = { kind: 'folder'; path: string } | { kind: 'project'; id: string };

export type SessionFilters = {
  status: StatusFilter;
  pinned: PinFilter;
  /** The CLIs to show; empty for all. */
  clis: Cli[];
  period: Period;
  place: Place | null;
};

export type SessionView = {
  includeClosed: boolean;
  showArchived: boolean;
  filters: SessionFilters;
  sort: { by: SortBy; dir: SortDir };
  group: { by: GroupBy };
};

/** What the model reads of a session. */
export type ViewSession = {
  sessionId: string;
  starred?: number | boolean;
  archived?: number | boolean;
  name?: string | null;
  aiTitle?: string | null;
  summary?: string | null;
  created?: string | null;
  modified?: string | null;
  runtime?: string | null;
  type?: string;
};

export type StatusContext = {
  isRunning(id: string): boolean;
  needsInput(id: string): boolean;
};

export type FilterContext<S> = StatusContext & {
  /** The time of the session's last event, in ms. */
  timeOf(session: S): number;
  now: number;
  folderOf(session: S): { key: string; label: string };
  projectOf(session: S): { id: string; name: string } | null;
};

export type CardContext<S> = FilterContext<S> & {
  isBusy(id: string): boolean;
  isResponseReady(id: string): boolean;
  inProject?: boolean;
};

export type GroupContext<S> = {
  folderOf(session: S): { key: string; label: string };
  projectOf(session: S): { id: string; name: string } | null;
  launchGroupOf?(session: S): { key: string; label: string; last?: boolean };
  now: number;
};

export type ListContext<S> = CardContext<S> & GroupContext<S> & {
  /** Whether the session has a live terminal (running or just exited). */
  isOpen(id: string): boolean;
  /** The search's results; null or left out without a search. */
  searchIds?: Set<string> | null;
};

export type SessionCard<S> = {
  id: string;
  session: S;
  state: LiveStateKey;
  sortTime: number;
  pinned: boolean;
  running: boolean;
  placeLabel: string;
};

export type SessionGroup<C> = {
  key: string;
  label: string;
  kind: 'folder' | 'project' | 'other' | 'none';
  path?: string;
  projectId?: string;
  last?: boolean;
  cards: C[];
};

type Choices<V> = [V, string][];

export const STATUS_FILTERS: Choices<StatusFilter>;
export const PIN_FILTERS: Choices<PinFilter>;
export const PERIODS: Choices<Period>;
export const CLIS: Cli[];
export const CLI_LABELS: Record<Cli, string>;
export const SORTS: Choices<SortBy>;
export const GROUPS: Choices<GroupBy>;
export const PERIOD_BUCKETS: Choices<string>;
export const STATUS_BUCKETS: Choices<LiveStateKey>;
export const PINNED_BUCKETS: Choices<'pinned' | 'others'>;
export const ALL_KEY: string;
export const NO_PROJECT_KEY: string;
export const DEFAULTS: SessionView;

export function defaults(): SessionView;
export function choice<V>(list: Choices<V>, value: unknown, fallback: V): V;
export function normalizePlace(raw: unknown): Place | null;
export function normalizeView(raw: unknown): SessionView;
export function sortChoices(inProject?: boolean): Choices<SortBy>;
export function groupChoices(inProject?: boolean): Choices<GroupBy>;
export function scopeView<V extends SessionView>(view: V, scope?: { inProject?: boolean; folderKeys?: Set<string> | null }): V;
export function filtersActive(filters: SessionFilters): boolean;
export function includesClosed(view: SessionView): boolean;
export function isListed(session: ViewSession, view: SessionView, state?: { isOpen?: boolean; searching?: boolean }): boolean;
export function cliOf(session: ViewSession): Cli;
export function titleOf(session: ViewSession): string;
export function createdTime(session: ViewSession): number;
export function priority(pinned: boolean, running: boolean): number;
export function midnight(now: number, daysBack: number): number;
export function periodOf(time: number, now: number): string;
export function passesPeriod(time: number, period: Period, now: number): boolean;
export function liveStateOf(id: string, ctx: StatusContext & { isBusy(id: string): boolean; isResponseReady(id: string): boolean }): LiveStateKey;
export function passesStatusAndPin(session: ViewSession, filters: { status: StatusFilter; pinned: PinFilter }, ctx: StatusContext): boolean;
export function passesFilters<S extends ViewSession>(session: S, filters: SessionFilters, ctx: FilterContext<S>): boolean;
export function sessionCard<S extends ViewSession>(session: S, ctx: CardContext<S>): SessionCard<S>;
export function sortCards<S extends ViewSession, C extends SessionCard<S>>(cards: readonly C[], sort: SessionView['sort']): C[];
export function groupOf<S extends ViewSession>(by: GroupBy, card: SessionCard<S>, ctx: GroupContext<S>): Omit<SessionGroup<never>, 'cards'>;
export function fixedGroups(by: GroupBy): Choices<string> | null;
export function groupCards<S extends ViewSession, C extends SessionCard<S>>(cards: readonly C[], by: GroupBy, ctx: GroupContext<S>): SessionGroup<C>[];
export function lastGroupsLast<G extends { key: string; last?: boolean }>(groups: readonly G[]): G[];
export function buildSessionGroups<S extends ViewSession>(
  sessions: readonly S[],
  view: SessionView,
  ctx: ListContext<S>,
): { groups: SessionGroup<SessionCard<S>>[]; total: number; running: number };
