// The Sessions list, as the desktop's Session Overview builds it. Which
// sessions are listed, filtered, sorted and grouped is the shared model
// (shared/vendor/session-view-model.js, from packages/shared). Here is what the
// desktop's page adds over it (public/session-overview*.js): cards keep their
// places until a re-sort, the closed sessions of one conversation (one slug)
// stand as one, old closed ones wait behind "+ N older", and the labels of
// folders, filters and counts.

import {
  CLI_LABELS, CLIS, filtersActive, fixedGroups, groupCards, includesClosed, isListed, lastGroupsLast,
  passesFilters, PERIODS, PIN_FILTERS, scopeView, sessionCard, sortCards, STATUS_FILTERS,
  type Cli, type ListContext as ModelContext, type Place, type SessionCard, type SessionFilters,
  type SessionGroup, type SessionView,
} from '@/shared/vendor/session-view-model';
import { launchGroupOf } from './launches';
import type { LiveState, Notices, Session } from './model';

/** What the list reads of a project: its folder holds the sessions that were not filed anywhere else. */
export type PlaceProject = { id: string; name: string; root: string };

/** What the phone knows of the sessions: their live state, the desktop's marks, and the projects. */
export type SessionFacts = {
  live: Record<string, LiveState>;
  notices: Notices;
  /** Sessions with a change waiting for review: they need input as much as a question does. */
  reviewing?: ReadonlySet<string>;
  projects: readonly PlaceProject[];
  /** The launch index (launches.ts): who started whom. */
  launches: ReadonlyMap<string, Session>;
};

export type Card = SessionCard<Session> & {
  /** Whether it has a live process on the computer. */
  live: boolean;
  /** The closed sessions of its slug that it stands for, newest first. */
  earlier: Session[];
};

export type ListGroup = SessionGroup<Card> & {
  /** The closed cards held back for "+ N older". */
  older: Card[];
};

/** Where a list put its cards and groups, to keep them there until a re-sort. */
export type Places = { cards: Map<string, string[]>; groups: string[] };

export type ListOptions = {
  /** A project's list: its sessions only (pass those), with no project to filter or group by. */
  inProject?: boolean;
  /** The search's matches; null or left out without a search. */
  searchIds?: ReadonlySet<string> | null;
  /** What was left out of this search. */
  leftOut?: ReadonlySet<string>;
  /** The groups showing every closed card ("+ N older" tapped). */
  expanded?: ReadonlySet<string>;
  /** "Max Visible Sessions" and "Session Max Age (days)" of the computer's settings. */
  visibleCount: number;
  maxAgeDays: number;
  now: number;
  /** The places of the last list; null or left out puts everything in the sort's order. */
  places?: Places | null;
};

export type SessionList = {
  groups: ListGroup[];
  /** The sessions through the filters, before the slug and "+ N older" cuts, and the running ones among them. */
  total: number;
  running: number;
  runningSessions: Session[];
  places: Places;
};

/** The settings' own defaults, for a computer that does not say. */
export const DEFAULT_VISIBLE_COUNT = 5;
export const DEFAULT_MAX_AGE_DAYS = 3;
const DAY_MS = 86400000;

// ---- Folders and projects ----

const WORKTREE_PATH = /^(.+?)\/\.claude\/worktrees\/([^/]+)\/?$/;

export function isPathInside(child: string, root: string): boolean {
  if (!child || !root) return false;
  if (child === root) return true;
  return child.startsWith(`${root}/`) || child.startsWith(`${root}\\`);
}

/** "<project name> · <relative path>" for a folder under a project's root, else null. */
function projectRootLabel(path: string, projects: readonly PlaceProject[]): string | null {
  for (const project of projects) {
    if (!isPathInside(path, project.root)) continue;
    return path === project.root ? project.name : `${project.name} · ${path.slice(project.root.length + 1)}`;
  }
  return null;
}

/** A folder's name: a Claude worktree reads "<repo folder>/<name>", a folder in a project as that project, any other by its last two parts. */
export function folderLabel(path: string, projects: readonly PlaceProject[]): string {
  if (!path) return 'No folder';
  const worktree = path.match(WORKTREE_PATH);
  if (worktree) return `${worktree[1].split(/[\\/]/).filter(Boolean).pop() || worktree[1]}/${worktree[2]}`;
  return projectRootLabel(path, projects) || path.split(/[\\/]/).filter(Boolean).slice(-2).join('/') || path;
}

/** A session's folder for grouping and filtering: a worktree is one of its own, "folder · worktree name". */
export function folderOf(session: Pick<Session, 'projectPath'>, projects: readonly PlaceProject[]): { key: string; label: string } {
  const path = session.projectPath || '';
  const worktree = path.match(WORKTREE_PATH);
  if (worktree) return { key: path, label: `${folderLabel(worktree[1], projects)} · worktree ${worktree[2]}` };
  return { key: path, label: folderLabel(path, projects) };
}

/** The repository's folder of a Claude worktree path, or null for any other folder. */
export function isWorktreePath(path: string): boolean {
  return WORKTREE_PATH.test(path);
}

/** The project a session belongs to: the one it was filed in, else the one whose folder holds it. */
export function projectOf(session: Pick<Session, 'projectId' | 'projectPath'>, projects: readonly PlaceProject[]): { id: string; name: string } | null {
  const filed = session.projectId ? projects.find((p) => p.id === session.projectId) : undefined;
  const found = filed || projects.find((p) => isPathInside(session.projectPath, p.root));
  return found ? { id: found.id, name: found.name } : null;
}

// ---- The model's context ----

/**
 * What the shared model asks about a session, from what the phone knows. A
 * session is open, and running, while the computer has a live process for it.
 * A working one keeps the time its turn began, as on the desktop.
 */
export function modelContext(facts: SessionFacts, options: Pick<ListOptions, 'inProject' | 'searchIds' | 'now'>): ModelContext<Session> {
  const { live, notices, reviewing, projects, launches } = facts;
  const isRunning = (id: string) => !!live[id] && !live[id].exited;
  return {
    now: options.now,
    inProject: !!options.inProject,
    searchIds: options.searchIds ? new Set(options.searchIds) : null,
    isOpen: isRunning,
    isRunning,
    needsInput: (id) => !!live[id]?.attention || notices.attention.has(id) || !!reviewing?.has(id),
    isBusy: (id) => !!live[id]?.busy,
    isResponseReady: (id) => notices.ready.has(id),
    timeOf: (session) => {
      const state = live[session.sessionId];
      if (state?.busy && state.busySince !== undefined) return state.busySince;
      return Date.parse(session.modified || session.created || '') || 0;
    },
    folderOf: (session) => folderOf(session, projects),
    projectOf: (session) => projectOf(session, projects),
    launchGroupOf: (session) => launchGroupOf(session, launches),
  };
}

// ---- The list ----

/** Known cards keep their places and new live ones go on top; closed ones brought in on their own go after, in the sort's order. */
function orderCards(cards: Card[], view: SessionView, previous: string[] | undefined): Card[] {
  if (!cards.length || !previous) return sortCards<Session, Card>(cards, view.sort);
  const place = new Map(previous.map((id, i) => [id, i]));
  const placed = cards.filter((card) => card.live || place.has(card.id)).sort((a, b) => {
    const aPos = place.get(a.id);
    const bPos = place.get(b.id);
    if (aPos !== undefined && bPos !== undefined) return aPos - bPos;
    if (aPos === undefined && bPos !== undefined) return -1;
    if (aPos !== undefined && bPos === undefined) return 1;
    return b.sortTime - a.sortTime;
  });
  const broughtIn = cards.filter((card) => !card.live && !place.has(card.id));
  return [...placed, ...sortCards<Session, Card>(broughtIn, view.sort)];
}

/**
 * Which closed cards wait behind "+ N older": pinned ones always show, the
 * others fill `visibleCount` places and must be newer than `maxAgeDays`. A
 * group with nothing else to show shows its old ones.
 */
function cutOlder(cards: Card[], { visibleCount, maxAgeDays, now }: ListOptions): { shown: Card[]; older: Card[] } {
  const closed = cards.filter((card) => !card.live);
  const cutoff = now - maxAgeDays * DAY_MS;
  const keep = new Set<Card>();
  let count = 0;
  for (const card of closed) {
    if (card.pinned || (count < visibleCount && card.sortTime >= cutoff)) {
      keep.add(card);
      count++;
    }
  }
  if (!keep.size && closed.length === cards.length) return { shown: cards, older: [] };
  return { shown: cards.filter((card) => card.live || keep.has(card)), older: closed.filter((card) => !keep.has(card)) };
}

/**
 * The cards in their groups: listed (open ones always, closed ones when asked
 * for or searched), filtered, sorted and grouped by `view`, kept in the places
 * of the last list until a re-sort.
 */
export function buildSessionList(sessions: readonly Session[], view: SessionView, facts: SessionFacts, options: ListOptions): SessionList {
  const ctx = modelContext(facts, options);
  const unique = [...new Map(sessions.map((s) => [s.sessionId, s])).values()];
  const folderKeys = options.inProject ? new Set(unique.map((s) => ctx.folderOf(s).key)) : null;
  const applied = scopeView(view, { inProject: !!options.inProject, folderKeys });
  const searching = !!ctx.searchIds;
  const places = options.places ?? null;

  const cards: Card[] = unique
    .filter((s) => !options.leftOut?.has(s.sessionId)
      && (!ctx.searchIds || ctx.searchIds.has(s.sessionId))
      && isListed(s, applied, { isOpen: ctx.isOpen(s.sessionId), searching })
      && passesFilters(s, applied.filters, ctx))
    .map((s) => ({ ...sessionCard(s, ctx), live: ctx.isOpen(s.sessionId), earlier: [] }));
  const runningSessions = cards.filter((card) => card.running).map((card) => card.session);

  // Closed sessions sharing a slug: the latest stays, the others count as "earlier".
  const latest = new Map<string, Card>();
  for (const card of cards) {
    const slug = card.session.slug;
    if (card.live || !slug) continue;
    const known = latest.get(slug);
    if (!known || card.sortTime > known.sortTime) latest.set(slug, card);
  }
  const standing: Card[] = [];
  const folded: Card[] = [];
  for (const card of cards) {
    const slug = card.session.slug;
    if (card.live || !slug || latest.get(slug) === card) standing.push(card);
    else folded.push(card);
  }
  for (const card of folded.sort((a, b) => b.sortTime - a.sortTime)) latest.get(card.session.slug!)!.earlier.push(card.session);

  let groups: ListGroup[] = groupCards<Session, Card>(sortCards<Session, Card>(standing, applied.sort), applied.group.by, ctx)
    .map((group) => ({ ...group, older: [] }));
  // Groups ordered by their first card keep the places of the last list, new ones on top.
  if (!fixedGroups(applied.group.by) && places) {
    const position = new Map(places.groups.map((key, i) => [key, i]));
    groups.sort((a, b) => {
      const aPos = position.get(a.key);
      const bPos = position.get(b.key);
      if (aPos !== undefined && bPos !== undefined) return aPos - bPos;
      if (aPos === undefined && bPos !== undefined) return -1;
      if (aPos !== undefined && bPos === undefined) return 1;
      return b.cards[0].sortTime - a.cards[0].sortTime;
    });
    groups = lastGroupsLast(groups);
  }

  const kept: Places = { cards: new Map(), groups: groups.map((group) => group.key) };
  const showAll = searching || filtersActive(applied.filters);
  for (const group of groups) {
    const ordered = orderCards(group.cards, applied, places?.cards.get(group.key));
    const cut = showAll || options.expanded?.has(group.key) ? { shown: ordered, older: [] } : cutOlder(ordered, options);
    group.cards = cut.shown;
    group.older = cut.older;
    // Held-back and earlier sessions keep a place too, or they would count as new when they show.
    kept.cards.set(group.key, [...cut.shown, ...cut.older].flatMap((card) => [card.id, ...card.earlier.map((s) => s.sessionId)]));
  }
  return { groups, total: cards.length, running: runningSessions.length, runningSessions, places: kept };
}

/** Whether two lists put everything in the same places. */
export function samePlaces(a: Places | null, b: Places): boolean {
  if (!a || a.groups.length !== b.groups.length || a.cards.size !== b.cards.size) return false;
  if (a.groups.some((key, i) => key !== b.groups[i])) return false;
  for (const [key, ids] of b.cards) {
    const before = a.cards.get(key);
    if (!before || before.length !== ids.length || before.some((id, i) => id !== ids[i])) return false;
  }
  return true;
}

/** What puts the list back in the sort's order when it changes: the choices, the search, and Re-sort (`turn`). */
export function resortKey(view: SessionView, query: string, turn: number): string {
  return JSON.stringify([view.filters, view.sort, view.group.by, view.includeClosed, view.showArchived, query, turn]);
}

// ---- What the controls say ----

/** The choices as the list on screen applies them: in a project, a folder that is none of its own filters nothing. */
export function appliedView<V extends SessionView>(view: V, sessions: readonly Session[], projects: readonly PlaceProject[], inProject: boolean): V {
  if (!inProject) return view;
  return scopeView(view, { inProject: true, folderKeys: new Set(sessions.map((s) => folderOf(s, projects).key)) });
}

export type FilterChip = { key: string; label: string; clear: Partial<SessionFilters> };

const labelIn = <V extends string>(list: [V, string][], value: V): string => list.find(([key]) => key === value)?.[1] ?? value;

/** The filters that hide sessions, as chips: a label, and the filter values that take each one off. */
export function filterChips(filters: SessionFilters, projects: readonly PlaceProject[]): FilterChip[] {
  const chips: FilterChip[] = [];
  if (filters.status !== 'all') chips.push({ key: 'status', label: labelIn(STATUS_FILTERS, filters.status), clear: { status: 'all' } });
  if (filters.pinned !== 'all') chips.push({ key: 'pinned', label: labelIn(PIN_FILTERS, filters.pinned), clear: { pinned: 'all' } });
  for (const cli of filters.clis) chips.push({ key: `cli:${cli}`, label: CLI_LABELS[cli], clear: { clis: filters.clis.filter((c) => c !== cli) } });
  if (filters.period !== 'any') chips.push({ key: 'period', label: labelIn(PERIODS, filters.period), clear: { period: 'any' } });
  const place = filters.place;
  if (place) {
    const label = place.kind === 'folder' ? folderLabel(place.path, projects) : projects.find((p) => p.id === place.id)?.name || 'Project';
    chips.push({ key: 'place', label, clear: { place: null } });
  }
  return chips;
}

/** How many choices hide sessions or search them: the badge of "Filter & view". */
export function choicesOn(view: SessionView, searching: boolean): number {
  const f = view.filters;
  return Number(f.status !== 'all') + Number(f.pinned !== 'all') + Number(f.clis.length > 0) + Number(f.period !== 'any')
    + Number(!!f.place) + Number(view.includeClosed) + Number(searching);
}

/** "4 sessions · 2 running". */
export function countLabel(total: number, running: number): string {
  return `${total} session${total === 1 ? '' : 's'} · ${running} running`;
}

export function emptyLabel(view: SessionView, searching: boolean): string {
  if (searching) return 'No session matches the search.';
  const closedToo = includesClosed(view);
  if (filtersActive(view.filters)) return `No ${closedToo ? '' : 'open '}session matches the filters.`;
  return closedToo ? 'No sessions.' : 'No open sessions.';
}

/** The CLIs the filter offers: the switched-on ones (all until the computer says), Terminal, and any already chosen. */
export function cliChoices(enabled: readonly string[] | null | undefined, chosen: readonly Cli[]): Cli[] {
  return CLIS.filter((cli) => cli === 'terminal' || !enabled || enabled.includes(cli) || chosen.includes(cli));
}

export type PlaceChoice = { label: string; place: Place };

/** The projects and folders that hold sessions, by name, and the place chosen even when it holds none. */
export function placeChoices(sessions: readonly Session[], projects: readonly PlaceProject[], chosen: Place | null): { projects: PlaceChoice[]; folders: PlaceChoice[] } {
  const inProjects = new Map<string, string>();
  const folders = new Map<string, string>();
  for (const session of sessions) {
    const folder = folderOf(session, projects);
    if (folder.key && !folders.has(folder.key)) folders.set(folder.key, folder.label);
    const project = projectOf(session, projects);
    if (project) inProjects.set(project.id, project.name);
  }
  if (chosen?.kind === 'folder' && !folders.has(chosen.path)) folders.set(chosen.path, folderLabel(chosen.path, projects));
  if (chosen?.kind === 'project' && !inProjects.has(chosen.id)) inProjects.set(chosen.id, projects.find((p) => p.id === chosen.id)?.name || 'Project');
  const byLabel = (a: PlaceChoice, b: PlaceChoice) => a.label.localeCompare(b.label);
  return {
    projects: [...inProjects].map(([id, label]): PlaceChoice => ({ label, place: { kind: 'project', id } })).sort(byLabel),
    folders: [...folders].map(([path, label]): PlaceChoice => ({ label, place: { kind: 'folder', path } })).sort(byLabel),
  };
}

export function samePlace(a: Place | null, b: Place | null): boolean {
  if (!a || !b) return a === b;
  return a.kind === 'folder' ? b.kind === 'folder' && a.path === b.path : b.kind === 'project' && a.id === b.id;
}
