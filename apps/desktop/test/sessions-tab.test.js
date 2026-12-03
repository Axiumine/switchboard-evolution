// A project's Sessions tab (public/sessions-tab.js): Split or Cards per
// project, what its bar offers (Add to split, Stop N running, the count on
// "Filter & view") and which sessions may be dragged into the split. The page's
// scope in public/session-overview.js: a project's Cards hold its sessions
// only, with prefs and a search of their own. No DOM: the logic runs in node:vm.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = name => fs.readFileSync(path.join(__dirname, '..', 'public', name), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

function memoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return { store, getItem: key => (store.has(key) ? store.get(key) : null), setItem: (key, value) => store.set(key, String(value)), removeItem: key => store.delete(key) };
}

// Sessions of project p (a, b, c), of project q (d), and of no project (e).
const SESSIONS = {
  a: { sessionId: 'a', projectId: 'p', name: 'Alpha' },
  b: { sessionId: 'b', projectId: 'p', name: 'Beta' },
  c: { sessionId: 'c', projectId: 'p', name: 'Gamma', archived: 1 },
  d: { sessionId: 'd', projectId: 'q', name: 'Delta' },
  e: { sessionId: 'e', name: 'Epsilon' },
};
const PROJECTS = { p: { id: 'p', name: 'Demo' }, q: { id: 'q', name: 'Other' } };

function sessionsTab({ open = ['a', 'b', 'c', 'd', 'e'], closed = [], shadow = [], active = 'a', tree = null, running = [], busy = [] } = {}) {
  const context = vm.createContext({
    console, Map, Set, JSON, Object, Array,
    openSessions: new Map(open.map(id => [id, { session: SESSIONS[id], closed: closed.includes(id), shadow: shadow.includes(id) ? {} : null }])),
    sessionMap: new Map(Object.values(SESSIONS).map(s => [s.sessionId, s])),
    activeSessionId: active,
    projectForSession: session => (session?.projectId ? { project: PROJECTS[session.projectId] } : null),
    tileState: { tree },
    runningWorkInProject: project => ({
      sessions: running.map(id => SESSIONS[id]).filter(s => s.projectId === project.id),
      tasks: [{ label: 'dev' }],
      busy: busy.map(id => SESSIONS[id]),
    }),
  });
  vm.runInContext(read('tile-layout-model.js'), context);
  vm.runInContext(read('sessions-tab.js'), context);
  return context;
}

test('each project remembers Split or Cards, Split by default', () => {
  const context = sessionsTab();
  assert.equal(context.sessionsTabMode('p'), 'split');
  context.setSessionsTabMode(PROJECTS.p, 'cards');
  assert.equal(context.sessionsTabMode('p'), 'cards');
  assert.equal(context.sessionsTabMode(PROJECTS.q), 'split');
  context.setSessionsTabMode('p', 'mosaic');
  assert.equal(context.sessionsTabMode('p'), 'cards');
});

test('the project\'s open sessions: live, not archived, its own', () => {
  const context = sessionsTab({ closed: ['b'] });
  assert.deepEqual(plain(context.projectOpenSessions(PROJECTS.p).map(s => s.sessionId)), ['a']);
  assert.equal(context.projectHasOpenSessions(PROJECTS.q), true);
  assert.equal(sessionsTab({ open: ['e'] }).projectHasOpenSessions(PROJECTS.p), false);
});

test('Add to split offers the project\'s open sessions that are not on screen', () => {
  // a alone on screen: b is offered, d (another project) and c (archived) are not.
  assert.deepEqual(plain(sessionsTab().addToSplitCandidates(PROJECTS.p).map(s => s.sessionId)), ['b']);
  // a and b in a split: nothing left.
  const tree = { split: 'row', ratio: 0.5, a: { session: 'a' }, b: { session: 'b' } };
  assert.deepEqual(plain(sessionsTab({ tree }).addToSplitCandidates(PROJECTS.p)), []);
  // A split that does not hold the session in focus is not the one on screen.
  const elsewhere = { split: 'row', ratio: 0.5, a: { session: 'b' }, b: { session: 'x' } };
  assert.deepEqual(plain(sessionsTab({ tree: elsewhere }).addToSplitCandidates(PROJECTS.p).map(s => s.sessionId)), ['b']);
  // A session in a window of its own stays there.
  assert.deepEqual(plain(sessionsTab({ shadow: ['b'] }).addToSplitCandidates(PROJECTS.p)), []);
  // The session in focus is another project's: nothing to put beside it from this one.
  assert.deepEqual(plain(sessionsTab({ active: 'd' }).addToSplitCandidates(PROJECTS.p)), []);
});

test('Stop N running counts the project\'s sessions, never its tasks', () => {
  const running = sessionsTab({ running: ['a', 'b', 'd'], busy: ['b'] }).projectRunningSessions(PROJECTS.p);
  assert.deepEqual(plain(running.sessions.map(s => s.sessionId)), ['a', 'b']);
  assert.deepEqual(plain(running.tasks), []);
  assert.deepEqual(plain(running.busy.map(s => s.sessionId)), ['b']);
  assert.deepEqual(plain(sessionsTab().projectRunningSessions(null)), { sessions: [], tasks: [], busy: [] });
});

test('only an open session of the same project can be dropped beside another', () => {
  const context = sessionsTab({ closed: ['e'], shadow: ['b'] });
  const can = (id, target) => context.canDropSession(id, target);
  assert.equal(can('a', 'b'), true); // a target in a window of its own is still a pane here
  assert.equal(can('b', 'a'), false); // in a window of its own
  assert.equal(can('a', 'a'), false);
  assert.equal(can('a', 'd'), false); // another project
  assert.equal(can('d', 'a'), false);
  assert.equal(can('c', 'a'), false); // archived
  assert.equal(can('e', 'a'), false); // no project, and closed
  assert.equal(can('zz', 'a'), false); // not open
  assert.equal(sessionsTab({ open: ['a'] }).canDropSession('b', 'a'), false);
});

test('the badge on "Filter & view" counts what hides or searches sessions', () => {
  const context = sessionsTab();
  const base = { filters: { status: 'all', pinned: 'all', clis: [], period: 'any', place: null }, includeClosed: false };
  assert.equal(context.sessionsViewChoicesOn(base), 0);
  assert.equal(context.sessionsViewChoicesOn({
    ...base, includeClosed: true, filters: { ...base.filters, status: 'running', clis: ['codex', 'claude'], period: 'day' },
  }), 4);
});

// ---- The overview's project scope ----

function overview({ storage = memoryStorage(), folders = [], open = [] } = {}) {
  const context = vm.createContext({
    console, Map, Set, JSON, Object, Array, WeakSet, Date, Math, Number, String,
    localStorage: storage,
    document: { getElementById: () => null, addEventListener() {} },
    cachedAllProjects: folders,
    openSessions: new Map(open.map(id => [id, { session: SESSIONS[id] }])),
    sessionMap: new Map(Object.values(SESSIONS).map(s => [s.sessionId, s])),
    projectForSession: session => (session?.projectId ? { project: PROJECTS[session.projectId] } : null),
  });
  for (const file of ['tile-layout-model.js', 'session-view-model.js', 'session-list.js', 'session-overview-model.js', 'session-overview.js', 'session-overview-panel.js']) {
    vm.runInContext(read(file), context);
  }
  return context;
}

test('a project\'s Cards hold its sessions only', () => {
  const folders = [{ projectPath: '/demo', sessions: [SESSIONS.a, SESSIONS.d, SESSIONS.e] }];
  const context = overview({ folders, open: ['b'] });
  const ids = () => plain(context.overviewSessions().map(s => s.sessionId).sort());
  assert.deepEqual(ids(), ['a', 'b', 'd', 'e']);
  context.setOverviewScope({ projectId: 'p' });
  assert.equal(context.overviewProjectScope(), 'p');
  assert.deepEqual(ids(), ['a', 'b']);
  context.setOverviewScope(null);
  assert.equal(context.overviewProjectScope(), null);
  assert.deepEqual(ids(), ['a', 'b', 'd', 'e']);
});

test('a project\'s Cards keep prefs of their own, and never a place', () => {
  const storage = memoryStorage({ 'overview.prefs.v1': JSON.stringify({ sort: { by: 'name' }, filters: { place: { kind: 'project', id: 'q' } } }) });
  const context = overview({ storage });
  const prefs = () => plain(vm.runInContext('ensureOverviewPrefs()', context));
  assert.equal(prefs().sort.by, 'name');
  context.setOverviewScope({ projectId: 'p' });
  assert.equal(prefs().sort.by, 'activity');
  context.setOverviewPrefs({ sort: { by: 'priority' }, filters: { place: { kind: 'project', id: 'q' } } });
  assert.equal(prefs().sort.by, 'priority');
  assert.equal(prefs().filters.place, null);
  assert.equal(JSON.parse(storage.getItem('overview.prefs.project.v1')).sort.by, 'priority');
  // Back to every session: the page's own, untouched.
  context.setOverviewScope(null);
  assert.equal(prefs().sort.by, 'name');
  assert.deepEqual(prefs().filters.place, { kind: 'project', id: 'q' });
  // And the project's come back as they were left.
  context.setOverviewScope({ projectId: 'p' });
  assert.equal(prefs().sort.by, 'priority');
});

test('each scope keeps its own search; a project\'s does not follow to another project', () => {
  const context = overview();
  const search = () => vm.runInContext('overviewSearch && overviewSearch.query', context);
  vm.runInContext('overviewSearch = { query: "deploy", ids: new Set(["a"]) }; overviewLeftOut.add("d")', context);
  context.setOverviewScope({ projectId: 'p' });
  assert.equal(search(), null);
  assert.equal(vm.runInContext('overviewLeftOut.size', context), 0);
  vm.runInContext('overviewSearch = { query: "tests", ids: new Set(["b"]) }', context);
  context.setOverviewScope(null);
  assert.equal(search(), 'deploy');
  assert.equal(vm.runInContext('overviewLeftOut.has("d")', context), true);
  context.setOverviewScope({ projectId: 'p' });
  assert.equal(search(), 'tests');
  // Another project starts with no search.
  context.setOverviewScope({ projectId: 'q' });
  assert.equal(search(), null);
});

test('each project\'s Cards keep a dock of their own, apart from the page\'s', () => {
  const storage = memoryStorage();
  const context = overview({ storage, open: ['a', 'b', 'd'] });
  vm.runInContext(read('session-overview-dock.js'), context);
  const dockIds = () => plain(vm.runInContext('tileIds(overviewDock())', context));
  const dock = (id) => vm.runInContext(`saveOverviewDock(dockBesideCards(overviewDock() || TILE_CARDS, ${JSON.stringify(id)}, null))`, context);
  dock('d');
  assert.deepEqual(dockIds(), ['d']);
  context.setOverviewScope({ projectId: 'p' });
  assert.deepEqual(dockIds(), []);
  dock('a');
  assert.deepEqual(dockIds(), ['a']);
  context.setOverviewScope({ projectId: 'q' });
  assert.deepEqual(dockIds(), []);
  context.setOverviewScope({ projectId: 'p' });
  assert.deepEqual(dockIds(), ['a']);
  // Undocking the last one leaves nothing saved for the project.
  vm.runInContext('saveOverviewDock(null)', context);
  assert.deepEqual(dockIds(), []);
  assert.equal(JSON.parse(storage.getItem('overview.prefs.project.v1')).dock, null);
  context.setOverviewScope(null);
  assert.deepEqual(dockIds(), ['d']);
});
