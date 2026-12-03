import { describe, expect, test } from '@jest/globals';

import { defaults, type SessionFilters, type SessionView } from '@/shared/vendor/session-view-model';
import { launchIndex } from '../launches';
import type { Folder, LiveState, Notices, Session } from '../model';
import {
  appliedView, buildSessionList, choicesOn, cliChoices, countLabel, emptyLabel, filterChips, folderOf,
  placeChoices, projectOf, resortKey, samePlace, samePlaces, type ListOptions, type PlaceProject, type SessionFacts,
} from '../view';

const NOW = new Date(2026, 10, 15, 15, 0, 0).getTime();
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60000).toISOString();
const DAY = 60 * 24;

const WEB = '/w/web';
const API = '/w/api';
const TREE = '/w/web/.claude/worktrees/fix';
const projects: PlaceProject[] = [{ id: 'p1', name: 'Shop', root: WEB }];

const session = (sessionId: string, over: Partial<Session>): Session => ({ sessionId, projectPath: WEB, runtime: 'claude', name: sessionId, ...over });

const all: Session[] = [
  session('run', { modified: at(60), created: at(3 * DAY) }),
  session('ask', { modified: at(30), created: at(2 * DAY), projectPath: API, runtime: 'codex', starred: 1 }),
  session('closed', { modified: at(5), created: at(5) }),
  session('pinned-closed', { modified: at(10 * DAY), starred: 1, projectPath: TREE }),
  session('archived', { modified: at(1), archived: 1 }),
  session('shell', { modified: at(90), type: 'terminal', runtime: null, projectPath: API }),
];

const live = (over: Partial<LiveState> = {}): LiveState => ({ busy: false, attention: false, exited: false, starting: false, ...over });
const noNotices: Notices = { ready: new Set(), attention: new Set() };

const factsOf = (over: Partial<SessionFacts> = {}, sessions: Session[] = all): SessionFacts => ({
  live: { run: live(), ask: live({ attention: true }), shell: live() },
  notices: noNotices,
  projects,
  launches: launchIndex([{ folder: 'x', projectPath: WEB, sessions }] as Folder[]),
  ...over,
});

type Patch = { includeClosed?: boolean; showArchived?: boolean; filters?: Partial<SessionFilters>; sort?: Partial<SessionView['sort']>; group?: SessionView['group'] };
const view = (patch: Patch = {}): SessionView => {
  const base = defaults();
  return { ...base, ...patch, filters: { ...base.filters, ...patch.filters }, sort: { ...base.sort, ...patch.sort }, group: patch.group ?? base.group };
};

const build = (v: SessionView, options: Partial<ListOptions> = {}, facts = factsOf(), sessions = all) =>
  buildSessionList(sessions, v, facts, { visibleCount: 5, maxAgeDays: 3, now: NOW, ...options });
const ids = (list: ReturnType<typeof build>) => list.groups.flatMap((g) => g.cards.map((c) => c.id));
const groups = (list: ReturnType<typeof build>) => list.groups.map((g) => [g.label, g.cards.map((c) => c.id)]);

describe('which sessions are listed', () => {
  test('by default only the open ones, newest first, with their count', () => {
    const list = build(view());
    expect(ids(list)).toEqual(['ask', 'run', 'shell']);
    expect(countLabel(list.total, list.running)).toBe('3 sessions · 3 running');
    expect(list.runningSessions.map((s) => s.sessionId).sort()).toEqual(['ask', 'run', 'shell']);
  });

  test('an exited process is not open', () => {
    expect(ids(build(view(), {}, factsOf({ live: { run: live({ exited: true }) } })))).toEqual([]);
  });

  test('"Include closed" lists closed ones; archived ones need "Show archived" too', () => {
    expect(ids(build(view({ includeClosed: true })))).toEqual(['closed', 'ask', 'run', 'shell', 'pinned-closed']);
    expect(ids(build(view({ includeClosed: true, showArchived: true })))).toContain('archived');
    expect(ids(build(view({ showArchived: true })))).not.toContain('archived');
  });

  test('a search looks through every session, archived too, less what was left out', () => {
    const searchIds = new Set(['archived', 'closed', 'run']);
    expect(ids(build(view(), { searchIds }))).toEqual(['archived', 'closed', 'run']);
    expect(ids(build(view(), { searchIds, leftOut: new Set(['closed']) }))).toEqual(['archived', 'run']);
    expect(ids(build(view({ filters: { status: 'running' } }), { searchIds }))).toEqual(['run']);
  });
});

describe('filters', () => {
  const closedToo = (filters: Partial<SessionFilters>) => ids(build(view({ includeClosed: true, filters })));

  test('status: running, needs input, not running (which lists the closed ones by itself)', () => {
    expect(closedToo({ status: 'running' })).toEqual(['ask', 'run', 'shell']);
    expect(closedToo({ status: 'attention' })).toEqual(['ask']);
    expect(ids(build(view({ filters: { status: 'stopped' } })))).toEqual(['closed', 'pinned-closed']);
  });

  test('needs input also from the desktop\'s mark and from a change to review', () => {
    const asked = view({ filters: { status: 'attention' } });
    expect(ids(build(asked, {}, factsOf({ live: { run: live() }, notices: { ready: new Set(), attention: new Set(['run']) } })))).toEqual(['run']);
    expect(ids(build(asked, {}, factsOf({ live: { run: live() }, reviewing: new Set(['run']) })))).toEqual(['run']);
  });

  test('pinned, CLI, period and place', () => {
    expect(closedToo({ pinned: 'pinned' })).toEqual(['ask', 'pinned-closed']);
    expect(closedToo({ pinned: 'unpinned' })).toEqual(['closed', 'run', 'shell']);
    expect(closedToo({ clis: ['codex'] })).toEqual(['ask']);
    expect(closedToo({ clis: ['terminal', 'codex'] })).toEqual(['ask', 'shell']);
    expect(closedToo({ period: 'today' })).toEqual(['closed', 'ask', 'run', 'shell']);
    expect(closedToo({ place: { kind: 'folder', path: API } })).toEqual(['ask', 'shell']);
    // The project holds what lies under its folder, its worktrees too.
    expect(closedToo({ place: { kind: 'project', id: 'p1' } })).toEqual(['closed', 'run', 'pinned-closed']);
  });
});

describe('sorts', () => {
  const sorted = (by: SessionView['sort']['by'], dir: 'asc' | 'desc' = 'desc') => ids(build(view({ includeClosed: true, sort: { by, dir } })));

  test('each of the six, and reversed', () => {
    expect(sorted('activity')).toEqual(['closed', 'ask', 'run', 'shell', 'pinned-closed']);
    expect(sorted('activity', 'asc')).toEqual(['pinned-closed', 'shell', 'run', 'ask', 'closed']);
    expect(sorted('priority')).toEqual(['ask', 'run', 'shell', 'pinned-closed', 'closed']);
    expect(sorted('created')).toEqual(['closed', 'shell', 'ask', 'run', 'pinned-closed']);
    expect(sorted('name')).toEqual(['ask', 'closed', 'pinned-closed', 'run', 'shell']);
    expect(sorted('status')).toEqual(['ask', 'run', 'shell', 'closed', 'pinned-closed']);
    // By project name, else folder: Shop for what is under it, "w/api" for the rest.
    expect(sorted('place')).toEqual(['closed', 'run', 'pinned-closed', 'ask', 'shell']);
  });

  test('a working session keeps the time its turn began', () => {
    const facts = factsOf({ live: { run: live({ busy: true, busySince: NOW }), ask: live() } });
    expect(ids(build(view(), {}, facts))).toEqual(['run', 'ask']);
  });
});

describe('groups', () => {
  const grouped = (by: SessionView['group']['by'], options: Partial<ListOptions> = {}) => groups(build(view({ includeClosed: true, group: { by } }), options));

  test('by folder, a worktree one of its own', () => {
    expect(grouped('folder')).toEqual([
      ['Shop', ['closed', 'run']],
      ['w/api', ['ask', 'shell']],
      ['Shop · worktree fix', ['pinned-closed']],
    ]);
  });

  test('by project, "No project" last', () => {
    expect(grouped('project')).toEqual([['Shop', ['closed', 'run', 'pinned-closed']], ['No project', ['ask', 'shell']]]);
  });

  test('by CLI, kind, status and pinned', () => {
    expect(grouped('cli').map(([label]) => label)).toEqual(['Claude Code', 'Codex', 'Terminal']);
    expect(grouped('kind').map(([label]) => label)).toEqual(['Agent', 'Terminal']);
    expect(grouped('status')).toEqual([['Needs input', ['ask']], ['Idle', ['run', 'shell']], ['Not running', ['closed', 'pinned-closed']]]);
    expect(grouped('pinned')).toEqual([['Pinned', ['ask', 'pinned-closed']], ['Others', ['closed', 'run', 'shell']]]);
  });

  test('by who started them', () => {
    const squad = [
      session('lead', { modified: at(10) }),
      session('helper', { modified: at(5), launchedBy: 'lead' }),
      session('own', { modified: at(1) }),
    ];
    const facts = factsOf({ live: { lead: live(), helper: live(), own: live() } }, squad);
    expect(groups(build(view({ group: { by: 'launcher' } }), {}, facts, squad))).toEqual([
      ['lead and the sessions it started', ['helper', 'lead']],
      ['Not started by a session', ['own']],
    ]);
  });

  test('a project\'s own list neither groups nor filters by project', () => {
    const own = all.filter((s) => projectOf(s, projects)?.id === 'p1');
    const v = view({ includeClosed: true, group: { by: 'project' }, filters: { place: { kind: 'project', id: 'other' } } });
    const list = build(v, { inProject: true }, factsOf(), own);
    expect(list.groups.map((g) => g.kind)).toEqual(['none']);
    expect(ids(list)).toEqual(['closed', 'run', 'pinned-closed']);
    // A folder chosen for another project filters nothing here either.
    expect(appliedView(view({ filters: { place: { kind: 'folder', path: API } } }), own, projects, true).filters.place).toBeNull();
    expect(appliedView(view({ filters: { place: { kind: 'folder', path: TREE } } }), own, projects, true).filters.place).toEqual({ kind: 'folder', path: TREE });
  });
});

describe('places kept until a re-sort', () => {
  const two = (a: number, b: number): Session[] => [session('a', { modified: at(a) }), session('b', { modified: at(b) })];
  const running = factsOf({ live: { a: live(), b: live(), c: live() } });

  test('a session that does something stays where it is; a re-sort moves it; a new one goes on top', () => {
    const first = build(view(), {}, running, two(10, 20));
    expect(ids(first)).toEqual(['a', 'b']);
    const later = two(10, 1);
    const kept = build(view(), { places: first.places }, running, later);
    expect(ids(kept)).toEqual(['a', 'b']);
    expect(samePlaces(first.places, kept.places)).toBe(true);
    expect(ids(build(view(), {}, running, later))).toEqual(['b', 'a']);
    const added = build(view(), { places: kept.places }, running, [...later, session('c', { modified: at(30) })]);
    expect(ids(added)).toEqual(['c', 'a', 'b']);
    expect(samePlaces(kept.places, added.places)).toBe(false);
    // Applying its own places changes nothing: the screen settles.
    expect(samePlaces(added.places, build(view(), { places: added.places }, running, [...later, session('c', { modified: at(30) })]).places)).toBe(true);
  });

  test('groups keep their places too', () => {
    const folders = (a: number, b: number) => [session('a', { modified: at(a), projectPath: WEB }), session('b', { modified: at(b), projectPath: API })];
    const v = view({ group: { by: 'folder' } });
    const first = build(v, {}, running, folders(1, 2));
    expect(groups(build(v, { places: first.places }, running, folders(5, 2))).map(([label]) => label)).toEqual(['Shop', 'w/api']);
    expect(groups(build(v, {}, running, folders(5, 2))).map(([label]) => label)).toEqual(['w/api', 'Shop']);
  });

  test('what re-sorts: filters, sort, grouping, closed, archived, the search and Re-sort', () => {
    const base = resortKey(view(), '', 0);
    expect(resortKey(view(), '', 0)).toBe(base);
    for (const other of [
      resortKey(view({ filters: { status: 'running' } }), '', 0),
      resortKey(view({ sort: { dir: 'asc' } }), '', 0),
      resortKey(view({ group: { by: 'cli' } }), '', 0),
      resortKey(view({ includeClosed: true }), '', 0),
      resortKey(view({ showArchived: true }), '', 0),
      resortKey(view(), 'x', 0),
      resortKey(view(), '', 1),
    ]) expect(other).not.toBe(base);
  });
});

describe('closed sessions', () => {
  const closed = (n: number, over: (i: number) => Partial<Session> = () => ({})) =>
    Array.from({ length: n }, (_, i) => session(`c${i + 1}`, { modified: at((i + 1) * 10), ...over(i) }));
  const none = factsOf({ live: {} });

  test('beyond the visible count or the age they wait behind "+ N older", pinned ones not', () => {
    const sessions = [...closed(4), session('old', { modified: at(10 * DAY) }), session('old-pin', { modified: at(11 * DAY), starred: 1 })];
    const list = build(view({ includeClosed: true }), { visibleCount: 3 }, none, sessions);
    expect(ids(list)).toEqual(['c1', 'c2', 'c3', 'old-pin']);
    expect(list.groups[0].older.map((c) => c.id)).toEqual(['c4', 'old']);
    expect(list.total).toBe(6);
    expect(ids(build(view({ includeClosed: true }), { visibleCount: 3, expanded: new Set([list.groups[0].key]) }, none, sessions))).toHaveLength(6);
    // A filter or a search shows everything it finds.
    expect(ids(build(view({ filters: { status: 'stopped' } }), { visibleCount: 3 }, none, sessions))).toHaveLength(6);
    expect(ids(build(view(), { visibleCount: 3, searchIds: new Set(sessions.map((s) => s.sessionId)) }, none, sessions))).toHaveLength(6);
  });

  test('a group of only old ones shows them', () => {
    const sessions = closed(2, () => ({ modified: at(30 * DAY) }));
    expect(ids(build(view({ includeClosed: true }), {}, none, sessions))).toHaveLength(2);
  });

  test('those of one conversation (one slug) stand as the latest, the others "earlier"', () => {
    const sessions = [
      session('new', { modified: at(1), slug: 's' }),
      session('mid', { modified: at(2), slug: 's' }),
      session('first', { modified: at(3), slug: 's' }),
      session('open', { modified: at(4), slug: 's' }),
      session('other', { modified: at(5) }),
    ];
    const list = build(view({ includeClosed: true }), {}, factsOf({ live: { open: live() } }), sessions);
    expect(ids(list)).toEqual(['new', 'open', 'other']);
    expect(list.groups[0].cards[0].earlier.map((s) => s.sessionId)).toEqual(['mid', 'first']);
    expect(list.total).toBe(5);
  });
});

describe('what the controls say', () => {
  test('folders and projects by name', () => {
    expect(folderOf({ projectPath: `${WEB}/packages/ui` }, projects).label).toBe('Shop · packages/ui');
    expect(folderOf({ projectPath: '/home/demo/code/tool' }, projects).label).toBe('code/tool');
    expect(projectOf({ projectPath: API, projectId: 'p1' }, projects)?.name).toBe('Shop');
    expect(projectOf({ projectPath: API }, projects)).toBeNull();
  });

  test('a chip for each filter that hides sessions, each taking only itself off', () => {
    const filters: SessionFilters = { status: 'stopped', pinned: 'unpinned', clis: ['claude', 'codex'], period: '3d', place: { kind: 'project', id: 'p1' } };
    expect(filterChips(filters, projects).map((c) => c.label)).toEqual(['Not running', 'Not pinned', 'Claude Code', 'Codex', 'Last 3 days', 'Shop']);
    expect(filterChips(filters, projects)[2].clear).toEqual({ clis: ['codex'] });
    expect(filterChips(defaults().filters, projects)).toEqual([]);
    expect(choicesOn(view(), false)).toBe(0);
    expect(choicesOn(view({ includeClosed: true, filters }), true)).toBe(7);
  });

  test('why a list is empty', () => {
    expect(emptyLabel(view(), false)).toBe('No open sessions.');
    expect(emptyLabel(view({ includeClosed: true }), false)).toBe('No sessions.');
    expect(emptyLabel(view({ filters: { pinned: 'pinned' } }), false)).toBe('No open session matches the filters.');
    expect(emptyLabel(view({ filters: { status: 'stopped' } }), false)).toBe('No session matches the filters.');
    expect(emptyLabel(view(), true)).toBe('No session matches the search.');
    expect(countLabel(1, 0)).toBe('1 session · 0 running');
  });

  test('the CLIs and places offered', () => {
    expect(cliChoices(null, [])).toEqual(['claude', 'codex', 'opencode', 'terminal']);
    expect(cliChoices(['claude'], ['opencode'])).toEqual(['claude', 'opencode', 'terminal']);
    const places = placeChoices(all, projects, { kind: 'folder', path: '/w/gone' });
    expect(places.projects).toEqual([{ label: 'Shop', place: { kind: 'project', id: 'p1' } }]);
    expect(places.folders.map((c) => c.label)).toEqual(['Shop', 'Shop · worktree fix', 'w/api', 'w/gone']);
    expect(samePlace(places.folders[0].place, { kind: 'folder', path: WEB })).toBe(true);
    expect(samePlace(places.folders[0].place, null)).toBe(false);
  });
});
