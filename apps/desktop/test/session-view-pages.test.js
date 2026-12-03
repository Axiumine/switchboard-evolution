const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// How the Session Overview and a project's Cards use the shared filters, sorts
// and groups (session-view-model.js): when the cards are put in order again,
// and what a project's page applies.

const read = name => fs.readFileSync(path.join(__dirname, '..', 'public', name), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const DAY = 86400000;

const session = (id, days, extra = {}) => ({
  sessionId: id, name: id, modified: new Date(Date.now() - days * DAY).toISOString(), projectPath: '/demo/app', ...extra,
});

function memoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
  };
}

/** The page's scripts against stubs of the app; `renders` holds the cards of each draw. */
function page({ sessions, open = [], storage = memoryStorage() }) {
  const context = vm.createContext({
    console, Map, Set, JSON, Object, Array, WeakSet, Date, Math, Number, String,
    localStorage: storage,
    document: { getElementById: () => null, addEventListener() {} },
    cachedAllProjects: [{ projectPath: '/demo/app', sessions }],
    openSessions: new Map(open.map(id => [id, { session: sessions.find(s => s.sessionId === id) }])),
    sessionMap: new Map(sessions.map(s => [s.sessionId, s])),
    projectForSession: s => (s?.projectId ? { project: { id: s.projectId, name: s.projectId } } : null),
    activePtyIds: new Set(open), pendingSessions: new Map(),
    isSessionRunning: id => open.includes(id),
    attentionSessions: new Set(), responseReadySessions: new Set(), sessionBusyState: new Map(),
    sessionEventTime: s => Date.parse(s.modified),
    visibleSessionCount: 10, sessionMaxAgeDays: 365,
  });
  for (const file of ['session-view-model.js', 'session-list.js', 'session-overview-model.js', 'session-overview.js', 'session-overview-panel.js']) {
    vm.runInContext(read(file), context);
  }
  const run = code => vm.runInContext(code, context);
  // The page as open, its drawing left to the model: what a render would show.
  run(`
    var renders = [];
    overviewLifecycle = { isOpen: () => true };
    renderSessionOverview = ({ resort = false } = {}) => {
      const ctx = overviewContext({ resort });
      const model = buildOverview(overviewSessions(), ensureOverviewPrefs(), ctx);
      ovState.previousOrder = overviewPlaces(model.groups);
      ovState.previousGroups = model.groups.map(group => group.key);
      renders.push(model.groups.flatMap(group => group.cards.map(card => card.id)));
    };
    refreshOverviewPanel = () => {};
  `);
  const drawn = () => plain(run('renders.at(-1)'));
  const set = patch => { run(`setOverviewPrefs(${JSON.stringify(patch)})`); return drawn(); };
  return { context, run, set, drawn, storage };
}

const SESSIONS = [
  session('charlie', 1),
  session('alpha', 2, { starred: 1 }),
  session('bravo', 3),
  session('delta', 4, { starred: 1 }),
];

test('a filter taken off puts the cards it lets back in where the sort says', () => {
  const { set } = page({ sessions: SESSIONS });
  assert.deepEqual(set({ includeClosed: true, sort: { by: 'name' } }), ['alpha', 'bravo', 'charlie', 'delta']);
  assert.deepEqual(set({ filters: { pinned: 'pinned' } }), ['alpha', 'delta']);
  assert.deepEqual(set({ filters: { pinned: 'all' } }), ['alpha', 'bravo', 'charlie', 'delta']);
  assert.deepEqual(set({ filters: { period: '3d' } }), ['alpha', 'charlie']);
  assert.deepEqual(set({ filters: { period: 'any' } }), ['alpha', 'bravo', 'charlie', 'delta']);
});

test('a changed filter goes back to the first page; the layout and a collapsed group do not', () => {
  const { run, set } = page({ sessions: SESSIONS });
  run('ovState.page = 2');
  set({ layout: { cols: 3 } });
  assert.equal(run('ovState.page'), 2);
  set({ group: { collapsed: ['x'] } });
  assert.equal(run('ovState.page'), 2);
  set({ filters: { pinned: 'pinned' } });
  assert.equal(run('ovState.page'), 0);
});

test('a new or ended search draws in the sort\'s order; the same search keeps the places', () => {
  const { run, set, drawn } = page({ sessions: SESSIONS });
  set({ includeClosed: true, sort: { by: 'name' } });
  run('setOverviewSearch({ query: "d", ids: new Set(["delta"]) })');
  assert.deepEqual(drawn(), ['delta']);
  // The same query again, finding one more: it goes after the one in its place.
  run('setOverviewSearch({ query: "d", ids: new Set(["delta", "alpha"]) })');
  assert.deepEqual(drawn(), ['delta', 'alpha']);
  run('setOverviewSearch({ query: "a", ids: new Set(["delta", "alpha"]) })');
  assert.deepEqual(drawn(), ['alpha', 'delta']);
  run('setOverviewSearch(null)');
  assert.deepEqual(drawn(), ['alpha', 'bravo', 'charlie', 'delta']);
});

test('"Not running" lists closed sessions without "Include closed"', () => {
  const { set } = page({ sessions: SESSIONS, open: ['bravo'] });
  assert.deepEqual(set({ filters: { status: 'all' } }), ['bravo']);
  assert.deepEqual(set({ filters: { status: 'stopped' } }), ['charlie', 'alpha', 'delta']);
});

test('a project\'s Cards keep no project filter or grouping, and a folder of another project filters nothing', () => {
  const inFolders = [
    session('one', 1, { projectId: 'p', projectPath: '/demo/app' }),
    session('two', 2, { projectId: 'p', projectPath: '/demo/lib' }),
  ];
  const storage = memoryStorage({
    'overview.prefs.project.v1': JSON.stringify({
      includeClosed: true, group: { by: 'project' }, filters: { place: { kind: 'project', id: 'q' } },
    }),
  });
  const { run, set, drawn } = page({ sessions: inFolders, storage });
  run('setOverviewScope({ projectId: "p" }); refreshSessionOverview()');
  assert.equal(run('overviewPrefs.group.by'), 'none');
  assert.equal(run('overviewPrefs.filters.place'), null);
  assert.deepEqual(drawn(), ['one', 'two']);

  assert.deepEqual(set({ filters: { place: { kind: 'folder', path: '/demo/lib' } } }), ['two']);
  assert.equal(run('overviewFilterChips().length'), 1);
  assert.deepEqual(set({ group: { by: 'project' } }), ['two']);
  assert.equal(run('overviewPrefs.group.by'), 'none');

  // Chosen in another project: saved, but it filters nothing here and shows no chip.
  assert.deepEqual(set({ filters: { place: { kind: 'folder', path: '/demo/elsewhere' } } }), ['one', 'two']);
  assert.equal(run('overviewFilterChips().length'), 0);
  assert.equal(run('overviewAppliedPrefs().filters.place'), null);
});

test('choices saved before load as they were, on every page', () => {
  const saved = {
    includeClosed: true, showArchived: true,
    filters: { status: 'running', pinned: 'pinned', clis: ['codex'], period: '7d', place: { kind: 'project', id: 'p' } },
    sort: { by: 'place', dir: 'asc' }, group: { by: 'project', display: 'carousels', axis: 'down', fit: true, collapsed: ['p'] },
  };
  const storage = memoryStorage({ 'overview.prefs.v1': JSON.stringify(saved), 'overview.prefs.project.v1': JSON.stringify(saved) });
  const { run } = page({ sessions: SESSIONS, storage });
  const load = key => plain(run(`loadOverviewPrefs(localStorage, ${JSON.stringify(key)})`));
  const all = load('overview.prefs.v1');
  assert.deepEqual(all.filters, saved.filters);
  assert.deepEqual(all.sort, saved.sort);
  assert.deepEqual(all.group, saved.group);
  const project = load('overview.prefs.project.v1');
  assert.deepEqual(project.filters, { ...saved.filters, place: null });
  assert.deepEqual(project.group, { ...saved.group, by: 'none' });
  assert.deepEqual(project.sort, saved.sort);
});
