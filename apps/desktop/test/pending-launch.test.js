const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const os = require('node:os');

const transitions = require('../session-transitions');

const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
const source = main.slice(main.indexOf('function resolvePendingLaunches('), main.indexOf('/**\n * Look through every folder a pending session'));

// The ids given to a session are remembered by session-transitions.js, and
// resolvePendingLaunches asks and tells it. init() starts each test afresh.
const claims = {
  isSessionIdClaimed: id => transitions.isSessionIdClaimed(id),
  claimSessionId: id => transitions.claimSessionId(id),
};
const resetClaims = (activeSessions = new Map(), PROJECTS_DIR = os.tmpdir(), calls = []) =>
  transitions.init({ PROJECTS_DIR, activeSessions, log: { info() {}, debug() {}, error() {} }, rekeyMcpServer() {},
    rekeySessionLaunch: (...args) => calls.push(['detector-rekey', ...args]) });

/** resolvePendingLaunches from main.js, with one Claude fork waiting for its transcript. */
function harness({ projectsDir } = {}) {
  const calls = [];
  const session = { runtime: 'claude', pendingLaunch: { forkFrom: 'parent', spawnedAt: 0 }, realSessionId: null, exited: false };
  const context = vm.createContext({
    activeSessions: new Map([['temp-id', session]]),
    getHarness: () => ({
      matchesLaunch: (signals) => signals.forkedFrom === 'parent',
      readLaunchSignals: () => ({ sessionId: 'real-id', forkedFrom: 'parent' }),
    }),
    log: { info() {}, error() {} },
    moveSessionAssignment() {}, rekeyPlanLinks() {},
    dbModule: { rekeyScheduleSession() {}, rekeySessionLaunch: (...args) => calls.push(['rekeySessionLaunch', ...args]) },
    rekeyMcpServer: (...args) => calls.push(['rekeyMcpServer', ...args]),
    emit: (...args) => calls.push(args),
    ...claims,
  });
  vm.runInContext(source, context);
  // The detector shares the list of sessions, as in the app.
  resetClaims(context.activeSessions, projectsDir, calls);
  return { context, session, calls };
}

test('a fork that finds its transcript moves everything to its real id, its IDE server too', () => {
  const { context, session, calls } = harness();
  context.resolvePendingLaunches(['/transcripts/real-id.jsonl']);
  assert.equal(session.realSessionId, 'real-id');
  assert.equal(context.activeSessions.get('real-id'), session);
  // Diffs the CLI opens afterwards carry the id the window and phones know.
  assert.deepEqual(calls, [['rekeyMcpServer', 'temp-id', 'real-id'], ['rekeySessionLaunch', 'temp-id', 'real-id'], ['session-detected', 'temp-id', 'real-id']]);
});

test('a launch that fails to move its parent link does not stop the session from being detected', () => {
  const { context, session, calls } = harness();
  context.dbModule.rekeySessionLaunch = () => { throw new Error('locked'); };
  context.dbModule.rekeyScheduleSession = (...args) => calls.push(['rekeyScheduleSession', ...args]);
  context.resolvePendingLaunches(['/transcripts/real-id.jsonl']);
  assert.equal(session.realSessionId, 'real-id');
  assert.deepEqual(calls.map(c => c[0]), ['rekeyMcpServer', 'rekeyScheduleSession', 'session-detected']);
});

// --- OpenCode: the id it was started on is what to look for ---

const tagsSource = main.slice(main.indexOf('function pendingLaunchTags('), main.indexOf('/** Is any session still waiting for its transcript to appear? */'));

test('an OpenCode launch is re-keyed onto the id it was started on once OpenCode records it', () => {
  const opencode = require('../harnesses/opencode');
  resetClaims();
  const codexChecks = [];
  const calls = [];
  const oc = { runtime: 'opencode', pendingLaunch: { tag: 'ses_chosen', spawnedAt: 0 }, realSessionId: null, exited: false };
  const cx = { runtime: 'codex', pendingLaunch: { tag: 'switchboard_x', spawnedAt: 0 }, realSessionId: null, exited: false };
  const recorded = new Set();
  const harnesses = {
    opencode: { ...opencode, id: 'opencode', readLaunchSignals: id => (recorded.has(id) ? { sessionId: id } : null) },
    codex: { id: 'codex', matchesLaunch: () => true, readLaunchSignals: p => { codexChecks.push(p); return { sessionId: 'codex-real' }; } },
  };
  const context = vm.createContext({
    activeSessions: new Map([['temp-oc', oc], ['temp-cx', cx]]),
    getHarness: id => harnesses[id],
    DEFAULT_HARNESS: 'claude',
    log: { info() {}, error() {} },
    moveSessionAssignment() {}, rekeyPlanLinks() {},
    dbModule: { rekeyScheduleSession() {}, rekeySessionLaunch() {} },
    rekeyMcpServer() {},
    emit: (...args) => calls.push(args),
    ...claims,
  });
  vm.runInContext(source + tagsSource, context);

  assert.deepEqual([...context.pendingLaunchTags(harnesses.opencode)], ['ses_chosen']);

  // Nothing recorded yet: the session waits under its temporary id.
  context.resolvePendingLaunches(context.pendingLaunchTags(harnesses.opencode), 'opencode');
  assert.equal(oc.realSessionId, null);

  recorded.add('ses_chosen');
  context.resolvePendingLaunches(context.pendingLaunchTags(harnesses.opencode), 'opencode');
  assert.equal(oc.realSessionId, 'ses_chosen');
  assert.equal(context.activeSessions.get('ses_chosen'), oc);
  assert.deepEqual(calls, [['session-detected', 'temp-oc', 'ses_chosen']]);
  // OpenCode's ids are not offered to a Codex launch as transcripts.
  assert.deepEqual(codexChecks, []);
  assert.equal(cx.realSessionId, null);
});

// --- An id is given to a session once, even if that session has exited ---

test('an id given by resolvePendingLaunches is not given again after its session exited, to the detector or another fork', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-pending-claim-'));
  try {
    const folder = '-Users-demo-app';
    fs.mkdirSync(path.join(dir, folder));
    fs.writeFileSync(path.join(dir, folder, 'real-id.jsonl'), JSON.stringify({ type: 'user', sessionId: 'real-id', forkedFrom: { sessionId: 'parent' }, message: 'hi' }) + '\n');
    const { context, session, calls } = harness({ projectsDir: dir });
    context.resolvePendingLaunches(['/transcripts/real-id.jsonl']);
    assert.equal(session.realSessionId, 'real-id');

    // The fork exits and leaves the list.
    session.exited = true;
    context.activeSessions.delete('real-id');

    // A second fork of the same parent waiting for its transcript does not get that id.
    const second = { runtime: 'claude', pendingLaunch: { forkFrom: 'parent', spawnedAt: 0 }, realSessionId: null, exited: false };
    context.activeSessions.set('temp-2', second);
    context.resolvePendingLaunches(['/transcripts/real-id.jsonl']);
    assert.equal(second.realSessionId, null);
    assert.equal(context.activeSessions.get('temp-2'), second);

    // Nor does the source, still live, when the detector sees the transcript.
    const live = { exited: false, isPlainTerminal: false, projectFolder: folder, knownJsonlFiles: new Set() };
    context.activeSessions.set('parent', live);
    transitions.detectSessionTransitions(folder);
    assert.equal(live.realSessionId, undefined);
    assert.equal(context.activeSessions.get('parent'), live);
    assert.equal(calls.some(c => c[0] === 'detector-rekey'), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('resolvePendingLaunches tells the detector which id it gave', () => {
  const { context, session } = harness();
  assert.equal(transitions.isSessionIdClaimed('real-id'), false);
  context.resolvePendingLaunches(['/transcripts/real-id.jsonl']);
  assert.equal(session.realSessionId, 'real-id');
  assert.equal(transitions.isSessionIdClaimed('real-id'), true);
});
