const { test } = require('node:test');
const assert = require('node:assert/strict');

// The filters, sorts and groups of every list of sessions the app and the
// phone show (packages/shared/session-view-model.js).

const model = require('../public/session-view-model');

const DAY = 86400000;
// A local time at midday, so that "today" and "yesterday" do not depend on the zone.
const NOW = new Date(2026, 5, 15, 12).getTime();
const ago = days => new Date(NOW - days * DAY).toISOString();

const session = (id, { days = 0, ...extra } = {}) => ({
  sessionId: id, name: id, modified: ago(days), created: ago(days + 1), projectPath: '/demo/alpha', ...extra,
});

/** Sessions in two folders, one of them in a project, in every state. */
const SESSIONS = [
  session('open', { days: 0.01, name: 'Task 10', runtime: 'claude', projectPath: '/demo/alpha', project: 'p1' }),
  session('busy', { days: 0.02, name: 'task 9', runtime: 'codex', projectPath: '/demo/beta' }),
  session('asks', { days: 1, name: 'Bravo', runtime: 'opencode', projectPath: '/demo/alpha', project: 'p1', starred: 1 }),
  session('term', { days: 2, name: 'Terminal', type: 'terminal', projectPath: '/demo/beta' }),
  session('done', { days: 5, name: 'Charlie', projectPath: '/demo/alpha', project: 'p1' }),
  session('pinned', { days: 20, name: 'Alpha', starred: 1, projectPath: '/demo/beta' }),
  session('old', { days: 90, name: 'Delta', projectPath: '/demo/gamma', project: 'p2' }),
  session('gone', { days: 3, name: 'Echo', archived: 1, projectPath: '/demo/alpha', project: 'p1' }),
];
const OPEN = ['open', 'busy', 'asks', 'term'];
const PROJECTS = { p1: { id: 'p1', name: 'Zulu project' }, p2: { id: 'p2', name: 'Mike project' } };

function context(extra = {}) {
  return {
    isOpen: id => OPEN.includes(id),
    isRunning: id => OPEN.includes(id),
    needsInput: id => id === 'asks',
    isBusy: id => id === 'busy',
    isResponseReady: id => id === 'done',
    timeOf: s => Date.parse(s.modified),
    folderOf: s => ({ key: s.projectPath, label: s.projectPath.split('/').pop() }),
    projectOf: s => PROJECTS[s.project] || null,
    launchGroupOf: s => (s.sessionId === 'busy' ? { key: 'by:open', label: 'Started by Task 10' } : { key: 'none', label: 'Not started by a session', last: true }),
    now: NOW,
    ...extra,
  };
}

/** The view with `patch` over the defaults, one level deep. */
function view(patch = {}) {
  const base = model.defaults();
  return {
    includeClosed: patch.includeClosed ?? base.includeClosed,
    showArchived: patch.showArchived ?? base.showArchived,
    filters: { ...base.filters, ...patch.filters },
    sort: { ...base.sort, ...patch.sort },
    group: { ...base.group, ...patch.group },
  };
}

const build = (patch, ctx = {}, sessions = SESSIONS) => model.buildSessionGroups(sessions, view(patch), context(ctx));
const ids = result => result.groups.flatMap(group => group.cards.map(card => card.id));
const grouped = result => Object.fromEntries(result.groups.map(group => [group.label, group.cards.map(card => card.id)]));
const everything = patch => ({ includeClosed: true, showArchived: true, ...patch });

test('the controls offer these choices, and the defaults hide nothing but closed sessions', () => {
  const values = list => list.map(([value]) => value);
  assert.deepEqual(values(model.STATUS_FILTERS), ['all', 'running', 'attention', 'stopped']);
  assert.deepEqual(values(model.PIN_FILTERS), ['all', 'pinned', 'unpinned']);
  assert.deepEqual(values(model.PERIODS), ['any', 'today', 'yesterday', '3d', '7d', '30d']);
  assert.deepEqual(model.CLIS, ['claude', 'codex', 'opencode', 'terminal']);
  assert.deepEqual(values(model.SORTS), ['activity', 'priority', 'created', 'name', 'status', 'place']);
  assert.deepEqual(values(model.GROUPS), ['none', 'folder', 'project', 'cli', 'kind', 'status', 'period', 'pinned', 'launcher']);
  assert.deepEqual(model.defaults(), {
    includeClosed: false,
    showArchived: false,
    filters: { status: 'all', pinned: 'all', clis: [], period: 'any', place: null },
    sort: { by: 'activity', dir: 'desc' },
    group: { by: 'none' },
  });
  assert.notEqual(model.defaults().filters, model.defaults().filters);
  assert.equal(model.filtersActive(model.defaults().filters), false);
  assert.deepEqual(ids(build({})), ['open', 'busy', 'asks', 'term']);
});

test('saved choices of any age or shape load; what is unknown goes back to the default', () => {
  assert.deepEqual(model.normalizeView(null), model.defaults());
  assert.deepEqual(model.normalizeView('junk'), model.defaults());
  assert.deepEqual(model.normalizeView({
    includeClosed: 'yes', showArchived: 1,
    filters: { status: 'busy', pinned: true, clis: ['codex', 'vim', 'claude'], period: 'year', place: { kind: 'folder' } },
    sort: { by: 'size', dir: 'up' }, group: { by: 'colour' }, layout: {},
  }), { ...model.defaults(), filters: { ...model.defaults().filters, clis: ['claude', 'codex'] } });
  const saved = everything({
    filters: { status: 'running', pinned: 'unpinned', clis: ['claude'], period: '7d', place: { kind: 'project', id: 'p1' } },
    sort: { by: 'name', dir: 'asc' }, group: { by: 'launcher' },
  });
  assert.deepEqual(model.normalizeView(saved), saved);
});

test('closed sessions are listed when asked for, archived ones only with "Show archived"', () => {
  assert.deepEqual(ids(build({ includeClosed: true })), ['open', 'busy', 'asks', 'term', 'done', 'pinned', 'old']);
  assert.deepEqual(ids(build(everything())), ['open', 'busy', 'asks', 'term', 'gone', 'done', 'pinned', 'old']);
  // "Show archived" alone does not bring closed ones.
  assert.deepEqual(ids(build({ showArchived: true })), OPEN);
  // An open session shows even when archived.
  assert.ok(ids(build({}, { isOpen: id => id === 'gone' })).includes('gone'));
});

test('a search lists its matches whatever is closed or archived, and the filters still apply', () => {
  const searchIds = new Set(['open', 'gone', 'pinned']);
  assert.deepEqual(ids(build({}, { searchIds })), ['open', 'gone', 'pinned']);
  assert.deepEqual(ids(build({ filters: { pinned: 'pinned' } }, { searchIds })), ['pinned']);
});

test('status filter: running, needs input, and "Not running" with its closed sessions', () => {
  const status = (value, patch = {}) => ids(build({ ...patch, filters: { status: value } }));
  assert.deepEqual(status('running', { includeClosed: true }), OPEN);
  assert.deepEqual(status('attention', { includeClosed: true }), ['asks']);
  assert.deepEqual(status('stopped', { includeClosed: true }), ['done', 'pinned', 'old']);
  // "Not running" is made of closed sessions: it lists them without "Include closed".
  assert.deepEqual(status('stopped'), ['done', 'pinned', 'old']);
  assert.deepEqual(status('stopped', { showArchived: true }), ['gone', 'done', 'pinned', 'old']);
  assert.equal(model.includesClosed(view({ filters: { status: 'stopped' } })), true);
  assert.equal(model.includesClosed(view({ filters: { status: 'running' } })), false);
});

test('pinned, CLI and period filters', () => {
  assert.deepEqual(ids(build({ includeClosed: true, filters: { pinned: 'pinned' } })), ['asks', 'pinned']);
  assert.deepEqual(ids(build({ includeClosed: true, filters: { pinned: 'unpinned' } })), ['open', 'busy', 'term', 'done', 'old']);
  assert.deepEqual(ids(build(everything({ filters: { clis: ['claude'] } }))), ['open', 'gone', 'done', 'pinned', 'old']);
  assert.deepEqual(ids(build(everything({ filters: { clis: ['codex', 'terminal'] } }))), ['busy', 'term']);
  assert.deepEqual(ids(build(everything({ filters: { clis: ['opencode'] } }))), ['asks']);
  const period = value => ids(build(everything({ filters: { period: value } })));
  assert.deepEqual(period('today'), ['open', 'busy']);
  assert.deepEqual(period('yesterday'), ['asks']);
  assert.deepEqual(period('3d'), ['open', 'busy', 'asks', 'term']);
  assert.deepEqual(period('7d'), ['open', 'busy', 'asks', 'term', 'gone', 'done']);
  assert.deepEqual(period('30d'), ['open', 'busy', 'asks', 'term', 'gone', 'done', 'pinned']);
});

test('place filter: a folder or a project', () => {
  assert.deepEqual(ids(build(everything({ filters: { place: { kind: 'folder', path: '/demo/beta' } } }))), ['busy', 'term', 'pinned']);
  assert.deepEqual(ids(build(everything({ filters: { place: { kind: 'project', id: 'p2' } } }))), ['old']);
});

test('filters combine: each one narrows the others', () => {
  const filters = { status: 'running', pinned: 'unpinned', clis: ['claude', 'codex'], period: 'today', place: { kind: 'folder', path: '/demo/beta' } };
  assert.deepEqual(ids(build(everything({ filters }))), ['busy']);
  assert.deepEqual(ids(build(everything({ filters: { ...filters, pinned: 'pinned' } }))), []);
  const result = build(everything({ filters: { status: 'stopped', pinned: 'pinned', period: '30d' } }));
  assert.deepEqual(ids(result), ['pinned']);
  assert.equal(result.total, 1);
  assert.equal(result.running, 0);
});

test('every sort, both directions', () => {
  const order = (by, dir = 'desc') => ids(build({ includeClosed: true, sort: { by, dir } }));
  const reversed = by => assert.deepEqual(order(by, 'asc'), [...order(by)].reverse(), by);
  assert.deepEqual(order('activity'), ['open', 'busy', 'asks', 'term', 'done', 'pinned', 'old']);
  // Running and pinned, then running, then pinned, then the rest, each newest first.
  assert.deepEqual(order('priority'), ['asks', 'open', 'busy', 'term', 'pinned', 'done', 'old']);
  assert.deepEqual(order('created'), ['open', 'busy', 'asks', 'term', 'done', 'pinned', 'old']);
  // A to Z whatever the case, with numbers read as numbers.
  assert.deepEqual(order('name'), ['pinned', 'asks', 'done', 'old', 'busy', 'open', 'term']);
  assert.deepEqual(order('status'), ['asks', 'busy', 'done', 'open', 'term', 'pinned', 'old']);
  // By the project's name, else the folder's: beta, Mike project, Zulu project.
  assert.deepEqual(order('place'), ['busy', 'term', 'pinned', 'old', 'open', 'asks', 'done']);
  for (const by of ['activity', 'priority', 'created', 'name', 'status', 'place']) reversed(by);
});

test('the sorts apply to what the filters leave', () => {
  const result = build({ includeClosed: true, filters: { clis: ['claude'] }, sort: { by: 'name', dir: 'asc' } });
  assert.deepEqual(ids(result), ['open', 'old', 'done', 'pinned']);
});

test('every grouping', () => {
  const by = value => grouped(build({ includeClosed: true, group: { by: value } }));
  assert.deepEqual(by('none'), { '': ['open', 'busy', 'asks', 'term', 'done', 'pinned', 'old'] });
  assert.deepEqual(by('folder'), { alpha: ['open', 'asks', 'done'], beta: ['busy', 'term', 'pinned'], gamma: ['old'] });
  const projects = build({ includeClosed: true, group: { by: 'project' } }).groups.map(g => g.label);
  assert.deepEqual(projects, ['Zulu project', 'Mike project', 'No project']);
  assert.deepEqual(by('cli'), { 'Claude Code': ['open', 'done', 'pinned', 'old'], Codex: ['busy'], OpenCode: ['asks'], Terminal: ['term'] });
  assert.deepEqual(by('kind'), { Agent: ['open', 'busy', 'asks', 'done', 'pinned', 'old'], Terminal: ['term'] });
  assert.deepEqual(Object.keys(by('status')), ['Needs input', 'Working', 'Response ready', 'Idle', 'Not running']);
  assert.deepEqual(Object.keys(by('period')), ['Today', 'Yesterday', 'Last 3 days', 'Last week', 'Last month', 'Older']);
  // Pinned first, whatever the sort says.
  assert.deepEqual(Object.entries(by('pinned')), [['Pinned', ['asks', 'pinned']], ['Others', ['open', 'busy', 'term', 'done', 'old']]]);
  assert.deepEqual(build({ includeClosed: true, group: { by: 'launcher' } }).groups.map(g => g.label), ['Started by Task 10', 'Not started by a session']);
});

test('groups hold the cards in the sort order, after the filters', () => {
  const result = build({ includeClosed: true, filters: { pinned: 'unpinned' }, sort: { by: 'name' }, group: { by: 'folder' } });
  assert.deepEqual(grouped(result), { alpha: ['done', 'open'], gamma: ['old'], beta: ['busy', 'term'] });
});

test('inside a project there is no project to filter, group or sort by', () => {
  const alpha = SESSIONS.filter(s => s.project === 'p1');
  const inProject = (patch, ctx = {}) => build(patch, { inProject: true, ...ctx }, alpha);
  assert.deepEqual(model.groupChoices(true).map(([v]) => v), ['none', 'folder', 'cli', 'kind', 'status', 'period', 'pinned', 'launcher']);
  assert.deepEqual(model.groupChoices(false), model.GROUPS);
  assert.deepEqual(model.sortChoices(true).find(([v]) => v === 'place'), ['place', 'Folder']);
  assert.deepEqual(model.sortChoices(false), model.SORTS);

  // A project filter or grouping chosen elsewhere does nothing here.
  const ignored = inProject({ includeClosed: true, filters: { place: { kind: 'project', id: 'p2' } }, group: { by: 'project' } });
  assert.deepEqual(ids(ignored), ['open', 'asks', 'done']);
  assert.deepEqual(ignored.groups.map(g => g.key), [model.ALL_KEY]);

  // A folder of the project filters; one of another project does not.
  const two = [...alpha, session('moved', { days: 0.5, projectPath: '/demo/aaa', project: 'p1' })];
  const folder = path => ids(build({ includeClosed: true, filters: { place: { kind: 'folder', path } } }, { inProject: true }, two));
  assert.deepEqual(folder('/demo/aaa'), ['moved']);
  assert.deepEqual(folder('/demo/zzz'), ['open', 'moved', 'asks', 'done']);

  // "Place" sorts by the folder, not by the one project name.
  assert.deepEqual(ids(build({ includeClosed: true, sort: { by: 'place' } }, { inProject: true }, two)), ['moved', 'open', 'asks', 'done']);
});

test('every other filter and sort works inside a project as outside', () => {
  const alpha = SESSIONS.filter(s => s.project === 'p1');
  const patches = [
    ...['running', 'attention', 'stopped'].map(status => ({ filters: { status } })),
    ...['pinned', 'unpinned'].map(pinned => ({ filters: { pinned } })),
    ...model.CLIS.map(cli => ({ filters: { clis: [cli] } })),
    ...['today', 'yesterday', '3d', '7d', '30d'].map(period => ({ filters: { period } })),
    ...model.SORTS.filter(([by]) => by !== 'place').map(([by]) => ({ sort: { by, dir: 'asc' } })),
  ];
  for (const patch of patches) {
    for (const shown of [{}, { includeClosed: true }, { includeClosed: true, showArchived: true }]) {
      const combined = { ...patch, ...shown };
      const outside = ids(build(combined)).filter(id => alpha.some(s => s.sessionId === id));
      assert.deepEqual(ids(build(combined, { inProject: true }, alpha)), outside, JSON.stringify(combined));
    }
  }
});

test('scopeView changes nothing outside a project', () => {
  const chosen = view({ filters: { place: { kind: 'project', id: 'p1' } }, group: { by: 'project' } });
  assert.equal(model.scopeView(chosen), chosen);
  const scoped = model.scopeView(chosen, { inProject: true });
  assert.equal(scoped.filters.place, null);
  assert.equal(scoped.group.by, 'none');
  assert.deepEqual(chosen.group, { by: 'project' }, 'the saved choices are not touched');
});
