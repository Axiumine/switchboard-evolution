const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const transitions = require('../session-transitions');

const line = entry => JSON.stringify(entry) + '\n';

// The shapes of the transcripts claude 2.1.332 writes (ids and text made up).
// Snapshot rows carry no sessionId; every other row carries the transcript's own.
const modeRows = id => [{ type: 'mode', mode: 'normal', sessionId: id }, { type: 'permission-mode', permissionMode: 'default', sessionId: id },
  { type: 'atis-latch', sessionId: id }];
const snapshotRows = () => [1, 2, 3].map(n => ({ type: 'file-history-snapshot', messageId: `m${n}`, snapshot: {} }));
/** A fork started by the app (--resume <source> --fork-session --session-id <id>): no forkedFrom, no slug. */
const appFork = (id, { user = true } = {}) => [...modeRows(id), ...snapshotRows(), ...(user ? [{ type: 'user', sessionId: id, message: 'hi' }] : [])];
/** /branch inside the CLI: a user row at once, with the immediate source as forkedFrom. */
const branchOf = (id, source) => [{ type: 'user', sessionId: id, forkedFrom: { sessionId: source }, message: 'hi' },
  { type: 'attachment', sessionId: id, forkedFrom: { sessionId: source } }];
/** A fork, started by the app, of a session made with /branch: its first user row inherits an older forkedFrom. */
const forkOfBranched = (id, ancestor) => [{ type: 'custom-title', customTitle: 'Branch', sessionId: id }, { type: 'agent-name', agentName: 'a', sessionId: id },
  ...modeRows(id), ...snapshotRows(), { type: 'user', sessionId: id, forkedFrom: { sessionId: ancestor }, message: 'hi' }];

// A fork launched from `source` and still waiting for the id its CLI mints.
const WAITING_ON_SOURCE = { forkFrom: 'source', pendingLaunch: { forkFrom: 'source', spawnedAt: 0 } };

/** One live Claude session in a folder, and the folder's projects dir to write a new transcript into. */
function setup(sessionExtra = {}, ctxExtra = {}) {
  const projectsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-transitions-'));
  const folder = '-Users-demo-app';
  fs.mkdirSync(path.join(projectsDir, folder));
  const session = { exited: false, isPlainTerminal: false, projectFolder: folder, knownJsonlFiles: new Set(), ...sessionExtra };
  const activeSessions = new Map([['launch-key', session]]);
  const calls = [];
  transitions.init({
    PROJECTS_DIR: projectsDir, activeSessions,
    log: { info() {}, debug() {}, error: (...args) => calls.push(['error', ...args]) },
    rekeyMcpServer: (...args) => calls.push(['rekeyMcpServer', ...args]),
    ...ctxExtra,
  });
  const write = (id, ...entries) => fs.writeFileSync(path.join(projectsDir, folder, id + '.jsonl'), entries.map(line).join(''));
  return { session, activeSessions, calls, write, folder, cleanup: () => fs.rmSync(projectsDir, { recursive: true, force: true }) };
}

test('a fork moves the launch data of its launch key onto the new id', () => {
  const rekeyed = [];
  const t = setup(WAITING_ON_SOURCE, { rekeySessionLaunch: (...args) => rekeyed.push(args) });
  try {
    t.write('forked-id', ...appFork('forked-id'));
    transitions.detectSessionTransitions(t.folder);
    assert.equal(t.session.realSessionId, 'forked-id');
    assert.deepEqual(rekeyed, [['launch-key', 'forked-id']]);
    assert.equal(t.activeSessions.get('forked-id'), t.session);
  } finally { t.cleanup(); }
});

test('an accepted plan moves the launch data onto the new id too', () => {
  const rekeyed = [];
  const t = setup({}, { rekeySessionLaunch: (...args) => rekeyed.push(args) });
  try {
    // The old transcript ends in ExitPlanMode; the new one shares its slug and starts from the plan.
    t.write('launch-key', { type: 'assistant', slug: 'calm-river', message: 'ExitPlanMode' });
    t.session.knownJsonlFiles = new Set(['launch-key.jsonl']);
    t.write('plan-id', { type: 'user', slug: 'calm-river', planContent: 'the plan', sessionId: 'plan-id' });
    transitions.detectSessionTransitions(t.folder);
    assert.equal(t.session.realSessionId, 'plan-id');
    assert.deepEqual(rekeyed, [['launch-key', 'plan-id']]);
  } finally { t.cleanup(); }
});

test('a launch that cannot be moved does not stop the assignment copy or the event', () => {
  const t = setup(WAITING_ON_SOURCE, {
    rekeySessionLaunch: () => { throw new Error('database is locked'); },
    copySessionAssignment: (...args) => { t.calls.push(['copySessionAssignment', ...args]); return true; },
  });
  try {
    const { addSink } = require('../broadcast');
    const events = [];
    const remove = addSink((channel, args) => events.push([channel, ...args]));
    t.write('forked-id', ...appFork('forked-id'));
    try { transitions.detectSessionTransitions(t.folder); } finally { remove(); }
    assert.equal(t.session.realSessionId, 'forked-id');
    assert.deepEqual(events, [['session-forked', 'launch-key', 'forked-id']]);
    assert.ok(t.calls.some(c => c[0] === 'copySessionAssignment' && c[1] === 'launch-key' && c[2] === 'forked-id'));
    assert.ok(t.calls.some(c => c[0] === 'error' && /launch/.test(String(c[1]))), 'the failure is logged');
  } finally { t.cleanup(); }
});

test('detection works without the launch move, as before', () => {
  const t = setup(WAITING_ON_SOURCE);
  try {
    t.write('forked-id', ...appFork('forked-id'));
    assert.doesNotThrow(() => transitions.detectSessionTransitions(t.folder));
    assert.equal(t.session.realSessionId, 'forked-id');
  } finally { t.cleanup(); }
});

// --- A live source, its forks, and who owns a new transcript ---

const { addSink } = require('../broadcast');
const { spawnSync } = require('node:child_process');

/** Sessions in the order given (the map's order decides which is checked first), over one folder. */
function world(entries, ctxExtra = {}) {
  const projectsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-transitions-'));
  const folder = '-Users-demo-app';
  fs.mkdirSync(path.join(projectsDir, folder));
  const activeSessions = new Map();
  const sessions = {};
  for (const [name, key, extra] of entries) {
    sessions[name] = { exited: false, isPlainTerminal: false, projectFolder: folder, knownJsonlFiles: new Set(), ...extra };
    activeSessions.set(key, sessions[name]);
  }
  const rekeyed = [];
  const events = [];
  const removeSink = addSink((channel, args) => events.push([channel, ...args]));
  transitions.init({
    PROJECTS_DIR: projectsDir, activeSessions,
    log: { info() {}, debug() {}, error() {} },
    rekeyMcpServer() {},
    rekeySessionLaunch: (...args) => rekeyed.push(args),
    ...ctxExtra,
  });
  return {
    sessions, activeSessions, rekeyed, events, folder, dir: projectsDir,
    write: (id, ...entries) => fs.writeFileSync(path.join(projectsDir, folder, id + '.jsonl'), entries.map(line).join('')),
    detect: () => transitions.detectSessionTransitions(folder),
    keys: () => [...activeSessions.keys()],
    cleanup: () => { removeSink(); fs.rmSync(projectsDir, { recursive: true, force: true }); },
  };
}

const waitingFork = (forkFrom, known = []) => ({ forkFrom, pendingLaunch: { forkFrom, spawnedAt: 0 }, knownJsonlFiles: new Set(known) });
const claimedFork = (forkFrom, id) => ({ forkFrom, realSessionId: id, pendingLaunch: null, knownJsonlFiles: new Set([id + '.jsonl']) });

/** The source did not take the transcript: same session under its own key, nothing moved, nothing announced. */
function assertSourceStayed(w, name = 'A') {
  assert.equal(w.sessions[name].realSessionId, undefined);
  assert.equal(w.activeSessions.get('A'), w.sessions[name]);
  assert.deepEqual(w.rekeyed, []);
  assert.deepEqual(w.events, []);
}

for (const order of ['source first', 'fork first']) {
  const entries = (a, b) => (order === 'source first' ? [a, b] : [b, a]);

  test(`a live source does not take the transcript of its fork that is already claimed (${order})`, () => {
    const w = world(entries(['A', 'A', {}], ['B', 'B', claimedFork('A', 'B')]));
    try {
      w.write('B', ...appFork('B'));
      w.detect();
      assertSourceStayed(w);
      assert.equal(w.activeSessions.get('B'), w.sessions.B, 'the fork keeps its place');
      assert.ok(w.sessions.A.knownJsonlFiles.has('B.jsonl'), 'it is another session\'s: not checked again');
    } finally { w.cleanup(); }
  });

  test(`a live source leaves a transcript to its fork that is still waiting, and checks it again (${order})`, () => {
    const w = world(entries(['A', 'A', {}], ['B', 'temp-b', waitingFork('A', ['B.jsonl'])]));
    try {
      w.write('B', ...branchOf('B', 'A'));
      w.detect();
      assertSourceStayed(w);
      assert.ok(!w.sessions.A.knownJsonlFiles.has('B.jsonl'), 'left out of the known files, to be checked again');
      // The fork gets its id (resolvePendingLaunches does this): the source still stays.
      const fork = w.sessions.B;
      fork.realSessionId = 'B'; fork.pendingLaunch = null;
      w.activeSessions.delete('temp-b'); w.activeSessions.set('B', fork);
      w.detect();
      assertSourceStayed(w);
      assert.ok(w.sessions.A.knownJsonlFiles.has('B.jsonl'));
    } finally { w.cleanup(); }
  });
}

test('when the waiting fork exits, its source can match the transcript after all', () => {
  const w = world([['A', 'A', {}], ['B', 'temp-b', waitingFork('A', ['B.jsonl'])]]);
  try {
    w.write('B', ...branchOf('B', 'A'));
    w.detect();
    assertSourceStayed(w);
    w.sessions.B.exited = true;
    w.detect();
    assert.equal(w.sessions.A.realSessionId, 'B');
    assert.deepEqual(w.rekeyed, [['A', 'B']]);
    assert.equal(w.activeSessions.get('B'), w.sessions.A);
  } finally { w.cleanup(); }
});

test('when the waiting fork takes another transcript, its source can match this one', () => {
  const w = world([['A', 'A', {}], ['B', 'temp-b', waitingFork('A', ['B.jsonl'])]]);
  try {
    w.write('B', ...branchOf('B', 'A'));
    w.detect();
    assertSourceStayed(w);
    const fork = w.sessions.B;
    fork.realSessionId = 'other'; fork.pendingLaunch = null;
    w.activeSessions.delete('temp-b'); w.activeSessions.set('other', fork);
    w.detect();
    assert.equal(w.sessions.A.realSessionId, 'B');
    assert.deepEqual(w.rekeyed, [['A', 'B']]);
  } finally { w.cleanup(); }
});

test('a transcript left to a waiting fork is not marked known when the source matches another one in the same pass', () => {
  const w = world([['A', 'A', {}], ['W', 'temp-w', waitingFork('A', ['a-fork.jsonl'])]]);
  try {
    // The fork file is left to the waiting fork; the accepted plan is the source's own.
    w.write('A', { type: 'assistant', slug: 'calm-river', message: 'ExitPlanMode' });
    w.sessions.A.knownJsonlFiles = new Set(['A.jsonl']);
    w.write('a-fork', ...branchOf('a-fork', 'A'));
    w.write('z-plan', { type: 'user', slug: 'calm-river', planContent: 'the plan', sessionId: 'z-plan' });
    const order = fs.readdirSync(path.join(w.dir, w.folder));
    w.detect();
    assert.equal(w.sessions.A.realSessionId, 'z-plan');
    assert.deepEqual(w.rekeyed, [['A', 'z-plan']]);
    // The pass that matches sets the known files again from every file; a file it skipped stays out of them.
    if (order.indexOf('a-fork.jsonl') < order.indexOf('z-plan.jsonl')) assert.ok(!w.sessions.A.knownJsonlFiles.has('a-fork.jsonl'));
  } finally { w.cleanup(); }
});

test('a source that forks inside its own CLI, with no other session involved, still changes to the new id', () => {
  const w = world([['A', 'A', {}]]);
  try {
    w.write('B', ...branchOf('B', 'A'));
    w.detect();
    assert.equal(w.sessions.A.realSessionId, 'B');
    assert.deepEqual(w.rekeyed, [['A', 'B']], 'its launch data moves with it');
    assert.equal(w.activeSessions.get('B'), w.sessions.A);
    assert.equal(w.activeSessions.has('A'), false);
    assert.deepEqual(w.events, [['session-forked', 'A', 'B']]);
  } finally { w.cleanup(); }
});

test('a fork taken back from herdr-core, with its id as its key, blocks nobody and takes no waiting fork\'s transcript', () => {
  const adopted = { forkFrom: 'A', pendingLaunch: null, knownJsonlFiles: new Set(['F.jsonl']) };
  // It does not block its source.
  let w = world([['A', 'A', {}], ['F', 'F', adopted]]);
  try {
    w.write('X', ...branchOf('X', 'A'));
    w.detect();
    assert.equal(w.sessions.A.realSessionId, 'X');
    assert.deepEqual(w.rekeyed, [['A', 'X']]);
    assert.equal(w.activeSessions.get('F'), w.sessions.F);
  } finally { w.cleanup(); }
  // It does not take the transcript of a fork that is waiting.
  w = world([['A', 'A', {}], ['F', 'F', adopted], ['W', 'temp-w', waitingFork('A', ['W.jsonl'])]]);
  try {
    w.write('W', ...appFork('W'));
    w.detect();
    assert.equal(w.sessions.F.realSessionId, undefined);
    assertSourceStayed(w);
    assert.equal(w.activeSessions.get('F'), w.sessions.F);
  } finally { w.cleanup(); }
});

test('a transcript with only snapshots goes to a fork that is waiting, and to no other', () => {
  const snapshot = { type: 'file-history-snapshot', snapshot: {} };
  // The waiting fork takes it.
  let w = world([['W', 'temp-w', waitingFork('A')]]);
  try {
    w.write('S', snapshot);
    w.detect();
    assert.equal(w.sessions.W.realSessionId, 'S');
    assert.equal(w.sessions.W.pendingLaunch, null);
  } finally { w.cleanup(); }
  // A fork whose id is already known (no pendingLaunch) does not, with a waiting fork or without.
  for (const others of [[], [['W', 'temp-w', waitingFork('A', ['S.jsonl'])]]]) {
    w = world([['C', 'C', { forkFrom: 'A', pendingLaunch: null }], ...others]);
    try {
      w.write('S', snapshot);
      w.detect();
      assert.equal(w.sessions.C.realSessionId, undefined);
      assert.ok(!w.sessions.C.knownJsonlFiles.has('S.jsonl'), 'checked again later');
      assert.deepEqual(w.rekeyed, []);
    } finally { w.cleanup(); }
  }
});

test('an accepted plan still works while an unrelated fork is waiting', () => {
  for (const waitingSource of ['somewhere-else', 'A']) {
    const w = world([['A', 'A', {}], ['W', 'temp-w', waitingFork(waitingSource, ['W.jsonl'])]]);
    try {
      w.write('A', { type: 'assistant', slug: 'calm-river', message: 'ExitPlanMode' });
      w.sessions.A.knownJsonlFiles = new Set(['A.jsonl']);
      w.write('P', { type: 'user', slug: 'calm-river', planContent: 'the plan', sessionId: 'P' });
      w.detect();
      assert.equal(w.sessions.A.realSessionId, 'P', `waiting for ${waitingSource}`);
      assert.deepEqual(w.rekeyed, [['A', 'P']]);
    } finally { w.cleanup(); }
  }
});

test('a transcript that belongs to another live session is skipped for an accepted plan too', () => {
  const w = world([['A', 'A', {}], ['P', 'P', claimedFork('somewhere', 'P')]]);
  try {
    w.write('A', { type: 'assistant', slug: 'calm-river', message: 'ExitPlanMode' });
    w.sessions.A.knownJsonlFiles = new Set(['A.jsonl']);
    w.write('P', { type: 'user', slug: 'calm-river', planContent: 'the plan', sessionId: 'P' });
    w.detect();
    assertSourceStayed(w);
  } finally { w.cleanup(); }
});

// --- A fork whose id is already known never matches on its source ---

const identifiedFork = (forkFrom, id = 'F') => ({ forkFrom, pendingLaunch: null, knownJsonlFiles: new Set([id + '.jsonl']) });
const snapshotLine = { type: 'file-history-snapshot', snapshot: {} };

for (const order of ['source first', 'fork first']) {
  const entries = (a, f) => (order === 'source first' ? [a, f] : [f, a]);

  for (const kind of ['full transcript', 'snapshots first', 'parentSessionId']) {
    test(`a fork that is already identified never takes its source's new transcript: ${kind} (${order})`, () => {
      const w = world(entries(['A', 'A', {}], ['F', 'F', identifiedFork('A')]));
      try {
        const own = kind !== 'parentSessionId';
        if (kind === 'snapshots first') {
          w.write('X', snapshotLine);
          w.detect();
          assert.equal(w.sessions.F.realSessionId, undefined, 'not on snapshots alone');
          assert.deepEqual(w.rekeyed, []);
        }
        // The parentSessionId kind is a fixture for an older CLI, which wrote the source's id on a fork's rows.
        if (kind === 'parentSessionId') w.write('X', { type: 'user', sessionId: 'A', message: 'hi' });
        else w.write('X', ...branchOf('X', 'A'));
        w.detect();
        assert.equal(w.activeSessions.get('F'), w.sessions.F, 'F keeps its place');
        assert.equal(w.sessions.F.realSessionId, undefined);
        assert.equal(w.rekeyed.some(([from]) => from === 'F'), false, 'F\'s launch data stays');
        if (own) {
          // The source still gets its own fork from inside its CLI.
          assert.equal(w.sessions.A.realSessionId, 'X');
          assert.deepEqual(w.rekeyed, [['A', 'X']]);
          assert.equal(w.activeSessions.get('X'), w.sessions.A);
        } else {
          assert.deepEqual(w.rekeyed, []);
        }
      } finally { w.cleanup(); }
    });
  }

  test(`an identified fork does not take another fork's transcript, and still changes id when it forks in its own CLI (${order})`, () => {
    const w = world(entries(['A', 'A', {}], ['F', 'F', identifiedFork('A')]));
    try {
      w.write('Y', ...branchOf('Y', 'F'));
      w.detect();
      assert.equal(w.sessions.F.realSessionId, 'Y');
      assert.deepEqual(w.rekeyed, [['F', 'Y']]);
      assert.equal(w.sessions.A.realSessionId, undefined, 'a fork of F is not a fork of A');
    } finally { w.cleanup(); }
  });
}

// --- Plans and snapshots ---

for (const order of ['unrelated waiting fork first', 'identified fork first', 'source first']) {
  test(`an accepted plan that starts with a snapshot goes to its session (${order})`, () => {
    const other = order === 'identified fork first' ? ['F', 'F', identifiedFork('Z')] : ['W', 'temp-w', waitingFork('Z', ['A.jsonl'])];
    const w = world(order === 'source first' ? [['A', 'A', {}], other] : [other, ['A', 'A', {}]]);
    try {
      w.write('A', { type: 'assistant', slug: 'calm-river', message: 'ExitPlanMode' });
      w.sessions.A.knownJsonlFiles = new Set(['A.jsonl']);
      w.write('P', snapshotLine, { type: 'user', slug: 'calm-river', planContent: 'the plan', sessionId: 'P' });
      w.detect();
      const stranger = w.sessions[other[0]];
      assert.equal(w.sessions.A.realSessionId, 'P');
      assert.deepEqual(w.rekeyed, [['A', 'P']]);
      assert.equal(w.activeSessions.get('P'), w.sessions.A);
      assert.equal(stranger.realSessionId, undefined);
      assert.equal(stranger.pendingLaunch === null, other[0] === 'F', 'the waiting fork is still waiting');
    } finally { w.cleanup(); }
  });
}

test('a waiting fork does not take a snapshots file that also has a slug, a parent id or plan content', () => {
  for (const [what, entry] of [
    ['a slug', { type: 'user', slug: 'some-slug', message: 'hi' }],
    ['a parent id', { type: 'user', sessionId: 'Q', message: 'hi' }],
    ['plan content', { type: 'user', planContent: 'plan', message: 'hi' }],
  ]) {
    const w = world([['W', 'temp-w', waitingFork('A')]]);
    try {
      w.write('S', snapshotLine, entry);
      w.detect();
      assert.equal(w.sessions.W.realSessionId, undefined, what);
      assert.ok(w.sessions.W.pendingLaunch, 'still waiting');
    } finally { w.cleanup(); }
  }
});

// --- A transcript is given to a session only once ---

test('a transcript given to a fork is not given again once that fork has exited', () => {
  const w = world([['A', 'A', {}], ['W', 'temp-w', waitingFork('A')]]);
  try {
    w.write('B', ...branchOf('B', 'A'));
    w.detect();
    // In this pass A left B to W, and W took it.
    assert.equal(w.sessions.W.realSessionId, 'B');
    assert.deepEqual(w.rekeyed, [['temp-w', 'B']]);
    w.sessions.W.exited = true;
    w.detect();
    assert.equal(w.sessions.A.realSessionId, undefined, 'B is not A\'s any more');
    assert.deepEqual(w.rekeyed, [['temp-w', 'B']]);
    assert.ok(w.sessions.A.knownJsonlFiles.has('B.jsonl'), 'and counts as known');
  } finally { w.cleanup(); }
});

test('a claimed id is never given again, accepted plans included', () => {
  const w = world([['A', 'A', {}]]);
  try {
    transitions.claimSessionId('P');
    w.write('A', { type: 'assistant', slug: 'calm-river', message: 'ExitPlanMode' });
    w.sessions.A.knownJsonlFiles = new Set(['A.jsonl']);
    w.write('P', { type: 'user', slug: 'calm-river', planContent: 'the plan', sessionId: 'P' });
    w.detect();
    assertSourceStayed(w);
  } finally { w.cleanup(); }
});

test('init forgets the claimed ids', () => {
  transitions.init({ PROJECTS_DIR: os.tmpdir(), activeSessions: new Map(), log: {}, rekeyMcpServer() {} });
  transitions.claimSessionId('once');
  assert.equal(transitions.isSessionIdClaimed('once'), true);
  transitions.init({ PROJECTS_DIR: os.tmpdir(), activeSessions: new Map(), log: {}, rekeyMcpServer() {} });
  assert.equal(transitions.isSessionIdClaimed('once'), false);
});

// --- Forks started with the id chosen for them: their key is their real id ---

/** A fork started by this build: its own id as its key, no pendingLaunch, and the folder as it was before its transcript. */
const newFork = (forkFrom) => ({ forkFrom, pendingLaunch: null, knownJsonlFiles: new Set() });

for (const order of ['source first', 'fork first']) {
  const entries = (a, b) => (order === 'source first' ? [a, b] : [b, a]);

  test(`a new fork's own transcript changes nothing for it or for its source (${order})`, () => {
    const w = world(entries(['A', 'A', {}], ['B', 'B', newFork('A')]));
    try {
      w.write('B', ...appFork('B'));
      w.detect();
      assertSourceStayed(w);
      assert.equal(w.sessions.B.realSessionId, undefined);
      assert.equal(w.activeSessions.get('B'), w.sessions.B);
      assert.ok(w.sessions.A.knownJsonlFiles.has('B.jsonl') && w.sessions.B.knownJsonlFiles.has('B.jsonl'), 'known to both');
    } finally { w.cleanup(); }
  });

  test(`two new forks of one source, whose transcripts appear in the opposite order, change nothing (${order})`, () => {
    const w = world(entries(['A', 'A', {}], ['B1', 'B1', newFork('A')]).concat([['B2', 'B2', newFork('A')]]));
    try {
      w.write('B2', ...appFork('B2'));
      w.detect();
      w.write('B1', ...appFork('B1'));
      w.detect();
      assertSourceStayed(w);
      for (const name of ['B1', 'B2']) {
        assert.equal(w.sessions[name].realSessionId, undefined, name);
        assert.equal(w.activeSessions.get(name), w.sessions[name], name);
      }
      assert.deepEqual([...w.sessions.A.knownJsonlFiles].sort(), ['B1.jsonl', 'B2.jsonl']);
    } finally { w.cleanup(); }
  });

  test(`/branch in a source gets its new id in the same pass while a new fork of it has no transcript yet (${order})`, () => {
    const w = world(entries(['A', 'A', {}], ['B', 'B', newFork('A')]));
    try {
      w.write('C', ...branchOf('C', 'A'));
      w.detect();
      assert.equal(w.sessions.A.realSessionId, 'C');
      assert.deepEqual(w.rekeyed, [['A', 'C']]);
      assert.equal(w.activeSessions.get('C'), w.sessions.A);
      assert.equal(w.activeSessions.get('B'), w.sessions.B);
      assert.equal(w.sessions.B.realSessionId, undefined);
      // The fork's transcript shows up afterwards: still nothing.
      w.write('B', ...appFork('B'));
      w.detect();
      assert.deepEqual(w.rekeyed, [['A', 'C']]);
      assert.equal(w.sessions.B.realSessionId, undefined);
    } finally { w.cleanup(); }
  });

  test(`a new fork of a branched session, whose transcript names an older ancestor, leaves that ancestor alone (${order})`, () => {
    // G is live; Z was branched from G; B is a fork of Z. B's first user row inherits forkedFrom: G.
    const w = world(entries(['G', 'G', {}], ['B', 'B', newFork('Z')]));
    try {
      w.write('B', ...forkOfBranched('B', 'G'));
      w.detect();
      assert.equal(w.sessions.G.realSessionId, undefined);
      assert.equal(w.activeSessions.get('G'), w.sessions.G);
      assert.equal(w.sessions.B.realSessionId, undefined);
      assert.equal(w.activeSessions.get('B'), w.sessions.B);
      assert.deepEqual(w.rekeyed, []);
      assert.deepEqual(w.events, []);
      assert.ok(w.sessions.G.knownJsonlFiles.has('B.jsonl'));
    } finally { w.cleanup(); }
  });
}

test('a session\'s own transcript is never a change of id, a plan with ExitPlanMode in it included', () => {
  const w = world([['P', 'P', {}]]);
  try {
    // One row is enough for the old plan match: its slug and plan content, and ExitPlanMode in the tail of the same file.
    w.write('P', { type: 'user', sessionId: 'P', slug: 'calm-river', planContent: 'the plan', message: 'ExitPlanMode' });
    w.detect();
    assert.equal(w.sessions.P.realSessionId, undefined);
    assert.equal(w.activeSessions.get('P'), w.sessions.P);
    assert.deepEqual(w.rekeyed, []);
    assert.deepEqual(w.events, []);
    assert.ok(w.sessions.P.knownJsonlFiles.has('P.jsonl'), 'it counts as known');
  } finally { w.cleanup(); }
});

// A fork that an older build started under a temporary id and herdr-core kept running.

test('a waiting fork of an older build gets its id from the file the CLI writes, from every state that has the snapshots', () => {
  for (const [state, rows] of [
    ['snapshots, no user row yet', appFork('W-id', { user: false })],
    ['with its user row at the first look', appFork('W-id')],
    ['only the snapshots', snapshotRows()],
  ]) {
    const w = world([['W', 'temp-w', waitingFork('A')]]);
    try {
      w.write('W-id', ...rows);
      w.detect();
      assert.equal(w.sessions.W.realSessionId, 'W-id', state);
      assert.equal(w.sessions.W.pendingLaunch, null);
      assert.equal(w.activeSessions.get('W-id'), w.sessions.W);
      assert.deepEqual(w.rekeyed, [['temp-w', 'W-id']]);
    } finally { w.cleanup(); }
  }
});

test('a waiting fork of an older build does not take a plan transcript or the /branch of a live session', () => {
  // Plan: its rows carry the plan's own id, a slug and plan content.
  let w = world([['W', 'temp-w', waitingFork('Z')], ['A', 'A', {}]]);
  try {
    w.write('A', { type: 'assistant', slug: 'calm-river', message: 'ExitPlanMode' });
    w.sessions.A.knownJsonlFiles = new Set(['A.jsonl']);
    w.write('P', ...modeRows('P'), ...snapshotRows(), { type: 'user', sessionId: 'P', slug: 'calm-river', planContent: 'the plan' });
    w.detect();
    assert.equal(w.sessions.W.realSessionId, undefined);
    assert.equal(w.sessions.W.pendingLaunch !== null, true);
    assert.equal(w.sessions.A.realSessionId, 'P');
  } finally { w.cleanup(); }
  // /branch in A names A as its source, not the waiting fork's.
  w = world([['W', 'temp-w', waitingFork('Z')], ['A', 'A', {}]]);
  try {
    w.write('C', ...branchOf('C', 'A'));
    w.detect();
    assert.equal(w.sessions.W.realSessionId, undefined);
    assert.equal(w.sessions.A.realSessionId, 'C');
    assert.deepEqual(w.rekeyed, [['A', 'C']]);
  } finally { w.cleanup(); }
});

// Real database: the source and its claimed fork each keep their own token and parent.
const electronBin = require('electron');

test('with the real database, a live source and its claimed fork keep their own tokens, parents and squad names', () => {
  for (const order of ['source first', 'fork first']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-transitions-db-'));
    try {
      const r = spawnSync(electronBin, ['-e', `
        const assert = require('node:assert/strict');
        const fs = require('fs');
        const path = require('path');
        const db = require('./db');
        const transitions = require('./session-transitions');
        const projectsDir = path.join(process.env.SWITCHBOARD_DATA_DIR, 'projects');
        const folder = '-Users-demo-app';
        fs.mkdirSync(path.join(projectsDir, folder), { recursive: true });
        fs.writeFileSync(path.join(projectsDir, folder, 'B.jsonl'),
          JSON.stringify({ type: 'user', sessionId: 'B', forkedFrom: { sessionId: 'A' }, message: 'hi' }) + '\\n');
        db.setSessionLaunch('A', { launchedBy: 'root', squadId: 'sq', squadName: 'claude-1' });
        db.setControlTokenHash('A', 'hash-A');
        db.setSessionLaunch('B', { launchedBy: 'A', squadId: 'sq', squadName: 'codex-1' });
        db.setControlTokenHash('B', 'hash-B');
        db.setSessionLaunch('child', { launchedBy: 'A' });
        const base = { exited: false, isPlainTerminal: false, projectFolder: folder };
        const a = { ...base, knownJsonlFiles: new Set() };
        const b = { ...base, forkFrom: 'A', realSessionId: 'B', knownJsonlFiles: new Set(['B.jsonl']) };
        const entries = ${JSON.stringify(order)} === 'source first' ? [['A', a], ['B', b]] : [['B', b], ['A', a]];
        const activeSessions = new Map(entries);
        transitions.init({ PROJECTS_DIR: projectsDir, activeSessions, log: { info() {}, debug() {}, error() {} },
          rekeyMcpServer() {}, rekeySessionLaunch: db.rekeySessionLaunch });
        transitions.detectSessionTransitions(folder);
        assert.equal(activeSessions.get('A'), a);
        assert.equal(activeSessions.get('B'), b);
        assert.equal(db.sessionIdForTokenHash('hash-A'), 'A');
        assert.equal(db.sessionIdForTokenHash('hash-B'), 'B');
        const meta = db.getMeta('B');
        assert.deepEqual([meta.launchedBy, meta.squadName], ['A', 'codex-1']);
        assert.equal(db.getMeta('A').launchedBy, 'root');
        assert.equal(db.getMeta('child').launchedBy, 'A', 'the source keeps its children');
        db.closeDb();
      `], {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SWITCHBOARD_DATA_DIR: dir },
        encoding: 'utf8',
      });
      assert.equal(r.status, 0, `${order}: ${r.stderr || r.stdout}`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('with the real database, an identified fork does not take its source\'s transcript or its token', () => {
  for (const order of ['source first', 'fork first']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-transitions-db-'));
    try {
      const r = spawnSync(electronBin, ['-e', `
        const assert = require('node:assert/strict');
        const fs = require('fs');
        const path = require('path');
        const db = require('./db');
        const transitions = require('./session-transitions');
        const projectsDir = path.join(process.env.SWITCHBOARD_DATA_DIR, 'projects');
        const folder = '-Users-demo-app';
        fs.mkdirSync(path.join(projectsDir, folder), { recursive: true });
        fs.writeFileSync(path.join(projectsDir, folder, 'X.jsonl'),
          JSON.stringify({ type: 'user', sessionId: 'X', forkedFrom: { sessionId: 'A' }, message: 'hi' }) + '\\n');
        db.setSessionLaunch('A', { launchedBy: 'root', squadId: 'sq', squadName: 'claude-1' });
        db.setControlTokenHash('A', 'hash-A');
        db.setSessionLaunch('F', { launchedBy: 'A', squadId: 'sq', squadName: 'codex-1' });
        db.setControlTokenHash('F', 'hash-F');
        const base = { exited: false, isPlainTerminal: false, projectFolder: folder };
        const a = { ...base, knownJsonlFiles: new Set() };
        const f = { ...base, forkFrom: 'A', pendingLaunch: null, knownJsonlFiles: new Set(['F.jsonl']) };
        const entries = ${JSON.stringify(order)} === 'source first' ? [['A', a], ['F', f]] : [['F', f], ['A', a]];
        const activeSessions = new Map(entries);
        transitions.init({ PROJECTS_DIR: projectsDir, activeSessions, log: { info() {}, debug() {}, error() {} },
          rekeyMcpServer() {}, rekeySessionLaunch: db.rekeySessionLaunch });
        transitions.detectSessionTransitions(folder);
        // A forked inside its own CLI and is X now; F is untouched.
        assert.equal(activeSessions.get('X'), a);
        assert.equal(activeSessions.get('F'), f);
        assert.equal(db.sessionIdForTokenHash('hash-A'), 'X');
        assert.equal(db.sessionIdForTokenHash('hash-F'), 'F');
        const meta = db.getMeta('F');
        assert.deepEqual([meta.launchedBy, meta.squadName], ['X', 'codex-1'], 'F follows its parent to the new id and keeps its own data');
        assert.deepEqual([db.getMeta('X').launchedBy, db.getMeta('X').squadName], ['root', 'claude-1']);
        db.closeDb();
      `], {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SWITCHBOARD_DATA_DIR: dir },
        encoding: 'utf8',
      });
      assert.equal(r.status, 0, `${order}: ${r.stderr || r.stdout}`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('with the real database, a live session and a new fork of a session branched from it keep their own tokens', () => {
  for (const order of ['source first', 'fork first']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-transitions-db-'));
    try {
      const r = spawnSync(electronBin, ['-e', `
        const assert = require('node:assert/strict');
        const fs = require('fs');
        const path = require('path');
        const db = require('./db');
        const transitions = require('./session-transitions');
        const projectsDir = path.join(process.env.SWITCHBOARD_DATA_DIR, 'projects');
        const folder = '-Users-demo-app';
        fs.mkdirSync(path.join(projectsDir, folder), { recursive: true });
        // The fork's rows carry its own id; its first user row inherits the older ancestor G.
        const rows = [
          { type: 'mode', mode: 'normal', sessionId: 'B' }, { type: 'file-history-snapshot', messageId: 'm1', snapshot: {} },
          { type: 'user', sessionId: 'B', forkedFrom: { sessionId: 'G' }, message: 'hi' },
        ];
        fs.writeFileSync(path.join(projectsDir, folder, 'B.jsonl'), rows.map(r => JSON.stringify(r)).join('\\n') + '\\n');
        db.setSessionLaunch('G', { launchedBy: 'root', squadId: 'sq', squadName: 'claude-1' });
        db.setControlTokenHash('G', 'hash-G');
        db.setSessionLaunch('B', { launchedBy: 'Z', squadId: 'sq', squadName: 'codex-1' });
        db.setControlTokenHash('B', 'hash-B');
        const base = { exited: false, isPlainTerminal: false, projectFolder: folder };
        const g = { ...base, knownJsonlFiles: new Set() };
        const b = { ...base, forkFrom: 'Z', pendingLaunch: null, knownJsonlFiles: new Set() };
        const entries = ${JSON.stringify(order)} === 'source first' ? [['G', g], ['B', b]] : [['B', b], ['G', g]];
        const activeSessions = new Map(entries);
        transitions.init({ PROJECTS_DIR: projectsDir, activeSessions, log: { info() {}, debug() {}, error() {} },
          rekeyMcpServer() {}, rekeySessionLaunch: db.rekeySessionLaunch });
        transitions.detectSessionTransitions(folder);
        assert.equal(activeSessions.get('G'), g);
        assert.equal(activeSessions.get('B'), b);
        assert.equal(db.sessionIdForTokenHash('hash-G'), 'G');
        assert.equal(db.sessionIdForTokenHash('hash-B'), 'B');
        const meta = db.getMeta('B');
        assert.deepEqual([meta.launchedBy, meta.squadName], ['Z', 'codex-1']);
        assert.equal(db.getMeta('G').launchedBy, 'root');
        db.closeDb();
      `], {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SWITCHBOARD_DATA_DIR: dir },
        encoding: 'utf8',
      });
      assert.equal(r.status, 0, `${order}: ${r.stderr || r.stdout}`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

// --- The app claims a Claude session's id as soon as it knows it ---

/**
 * The app over one Claude project folder, in a temporary directory. Its own
 * code, cut from main.js and run as written: open-terminal, what happens when a
 * session exits, the adoption from herdr-core, the start of the detector, the
 * pass over a changed folder and resolvePendingLaunches. The detector and the
 * harnesses are the real ones; what is around them is a stub, and an error the
 * app would only log is thrown, unless the test collects them. Nothing here
 * claims an id but that code.
 * It uses nothing outside itself, so that the real-database test can run it
 * under Electron too. `root` is apps/desktop; `db` is the real database, or none.
 */
function startApp(root, db = null) {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const vm = require('node:vm');
  const transitions = require(path.join(root, 'session-transitions'));
  const { addSink, emit } = require(path.join(root, 'broadcast'));
  const { encodeProjectPath } = require(path.join(root, 'encode-project-path'));
  const { getHarness, DEFAULT_HARNESS } = require(path.join(root, 'harnesses'));

  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  const cut = (from, to) => {
    const start = main.indexOf(from);
    const end = main.indexOf(to, start);
    if (start < 0 || end < 0) throw new Error(`main.js has nothing from "${from}" to "${to}"`);
    return main.slice(start, end);
  };
  const code = [
    cut('function wireSessionPty(', "ipcMain.handle('get-terminal-engine'"),
    cut('function withoutWindowLaunch(', '// --- IPC: terminal-input'),
    cut('// Session transitions → session-transitions.js', "// --- fs.watch on each non-Claude harness's sessions directory ---"),
  ].join('\n');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-claims-'));
  const projectPath = path.join(dir, 'app');
  const projectsDir = path.join(dir, 'projects');
  const folder = encodeProjectPath(projectPath);
  fs.mkdirSync(projectPath);
  fs.mkdirSync(path.join(projectsDir, folder), { recursive: true });

  const activeSessions = new Map();
  const cached = new Map(); // the sessions with a cached row: id → runtime
  const openCodeRows = new Set(); // the sessions OpenCode has recorded (its database is the user's)
  const rekeyed = [];
  const changes = []; // the events that say a session has a new id
  const removeSink = addSink((channel, args) => {
    if (channel === 'session-forked' || channel === 'session-detected') changes.push([channel, ...args]);
  });
  const rekeySessionLaunch = (...args) => { rekeyed.push(args); db?.rekeySessionLaunch(...args); };
  const newPty = () => ({ onData() {}, onExit(fn) { this.exit = () => fn({ exitCode: 0 }); }, relabel() {} });
  const handlers = {};
  let spawnFails = false;
  let onError = (...args) => { throw new Error(args.map(String).join(' ')); };
  let folderChanged = null;
  let flush = null;

  const context = vm.createContext({
    require: () => transitions,
    path, os, process, console,
    fs: { ...fs, watch: (_dir, _options, listener) => { folderChanged = listener; return { on() {} }; } },
    setTimeout: (fn) => { flush = fn; return 1; }, clearTimeout() {},
    log: { info() {}, debug() {}, warn() {}, error: (...args) => onError(...args) },
    PROJECTS_DIR: projectsDir, DEFAULT_HARNESS, activeSessions, emit, encodeProjectPath,
    readHead: require(path.join(root, 'jsonl-scan')).readHead,
    ...require(path.join(root, 'session-launch')),
    getHarness: id => (id === 'opencode'
      ? { ...getHarness(id), readLaunchSignals: sid => (openCodeRows.has(sid) ? { sessionId: sid } : null) }
      : getHarness(id)),
    claudeHarness: getHarness(DEFAULT_HARNESS),
    harnessEnabled: () => true, refreshFolder() {}, notifyRendererProjectsChanged() {},
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    mainWindow: {}, sessionsReady: null, appIsQuitting: false, hcEngine: null, cleanPtyEnv: {},
    pty: { spawn() { if (spawnFails) throw new Error('no such shell'); return newPty(); } },
    effectiveShellProfileId: () => 'test', resolveShell: () => ({ id: 'test', path: '/bin/zsh' }),
    isWslShell: () => false, shellArgs: (_shell, command) => ['-c', command],
    quoteArgvForShell: (_shell, argv) => argv.join(' '), envSourcePrefix: () => '', envExportPrefix: () => '', loopbackProxyPrefix: () => '',
    // Without Switchboard's tools: session-tools.test.js has them, and opencode-tools.test.js OpenCode's.
    ...require(path.join(root, 'session-mcp-config')), CLIS_WITH_TOOLS: new Set(), giveTools: () => null, endTools() {}, endSessionTools() {},
    opencodeTools: { plan: () => ({ tools: false, script: null }), started: () => null, discard() {}, adopted() {} },
    goesThroughLink: () => false, // folder-links.js has its own tests
    ...require(path.join(root, 'protected-launch')), // and so has protected-launch.js
    startMcpServer: async () => ({ port: 1 }), closeMcpServer() {}, rekeyMcpServer() {},
    createTerminalActivity: () => ({}), startTerminalActivitySweep() {},
    sessionWindows: { takeOwnership() {}, reattach() {} },
    knowledge: { sessionLaunch: () => ({}), sessionEnded() {} },
    projects: { recordSessionLaunch: (id, launch) => db?.setSessionLaunch(id, launch) },
    getMeta: id => db?.getMeta(id) || null,
    getCachedSession: id => (cached.has(id) ? { sessionId: id, runtime: cached.get(id) } : null),
    copySessionAssignment: () => false, moveSessionAssignment() {}, rekeyPlanLinks() {},
    rekeySessionLaunch, dbModule: { rekeyScheduleSession() {}, rekeySessionLaunch },
  });
  vm.runInContext(code, context);
  context.startProjectsWatcher();

  const app = {
    context, activeSessions, openCodeRows, rekeyed, changes, projectPath,
    /** Start a session, as the launcher does (a call without an event). */
    open: (id, options = {}, isNew = true) => handlers['open-terminal'](null, id, projectPath, isNew, options),
    resume: (id, runtime = 'claude') => { cached.set(id, runtime); return app.open(id, {}, false); },
    /** Pick up what herdr-core kept running: one set of labels for each session. */
    adopt: (...kept) => app.adoptRecords(kept.map(app.record)),
    record: labels => ({ cwd: projectPath, labels: { kind: 'cli', projectPath, ...labels } }),
    /** The same, from whole records. `during[sid]` runs while that session's adoption waits for herdr-core; if it throws, the adoption fails. */
    async adoptRecords(records, during = {}) {
      context.hcEngine = {
        list: async () => records,
        async adopt(record) {
          await null;
          during[record.labels.sid]?.();
          return newPty();
        },
      };
      await context.adoptHcSessions();
      context.hcEngine = null;
    },
    /** From now on, the errors the app logs go in the list returned here. */
    collectErrors() { const errors = []; onError = (...args) => errors.push(args); return errors; },
    failToSpawn: (fails) => { spawnFails = fails; },
    exit: id => activeSessions.get(id).pty.exit(),
    write(name, ...entries) {
      const file = path.join(projectsDir, folder, name + '.jsonl');
      fs.writeFileSync(file, entries.map(entry => JSON.stringify(entry) + '\n').join(''));
      return file;
    },
    /** The folder changed, and the wait after the last change is over. */
    pass() { folderChanged('change', path.join(folder, 'some.jsonl')); flush(); },
    claimed: id => transitions.isSessionIdClaimed(id),
    close() { removeSink(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
  return app;
}

const DESKTOP = path.join(__dirname, '..');

/** Run `body` with the app over the real database, under Electron, in a temporary data folder. */
function runOnRealDatabase(label, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-transitions-db-'));
  try {
    const r = spawnSync(electronBin, ['-e', `
      const assert = require('node:assert/strict');
      const db = require('./db');
      ${startApp}
      const launchOf = (id) => { const m = db.getMeta(id); return [m.launchedBy, m.squadId, m.squadName]; };
      (async () => {
        const app = startApp(process.cwd(), db);
        try {
          ${body}
        } finally { app.close(); db.closeDb(); }
      })().catch((err) => { console.error(err); process.exitCode = 1; });
    `], {
      cwd: DESKTOP,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SWITCHBOARD_DATA_DIR: dir },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, `${label}: ${r.stderr || r.stdout}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// G is live. Z was branched from G, and B is a fork of Z: the first user row of
// B's transcript still names G as its source.
for (const how of ['started', 'adopted']) {
  for (const order of [['G', 'B'], ['B', 'G']]) {
    const startGAndB = async (app) => {
      if (how === 'adopted') {
        await app.adopt(...order.map(id => ({ sid: id, runtime: 'claude', ...(id === 'B' && { forkFrom: 'Z' }) })));
      } else {
        for (const id of order) await (id === 'G' ? app.resume('G') : app.open('B', { forkFrom: 'Z' }));
      }
      assert.deepEqual([...app.activeSessions.keys()], order);
    };

    test(`a fork of a branched session that exits before its transcript is seen does not lose it to an older ancestor (${how}, ${order})`, async () => {
      const app = startApp(DESKTOP);
      try {
        await startGAndB(app);
        const g = app.activeSessions.get('G');
        app.write('B', ...forkOfBranched('B', 'G'));
        app.exit('B');
        assert.deepEqual([...app.activeSessions.keys()], ['G'], 'B has left the list before the first pass');
        for (const look of ['first', 'second']) {
          app.pass();
          assert.deepEqual(app.rekeyed, [], `${look} pass`);
          assert.deepEqual(app.changes, []);
          assert.equal(g.realSessionId, undefined);
          assert.deepEqual([...app.activeSessions], [['G', g]]);
          assert.ok(g.knownJsonlFiles.has('B.jsonl'), 'it counts as known');
        }
      } finally { app.close(); }
    });

    test(`a fork of a branched session that is first seen with its own /branch changes to it, and an older ancestor takes nothing (${how}, ${order})`, async () => {
      const app = startApp(DESKTOP);
      try {
        await startGAndB(app);
        const g = app.activeSessions.get('G');
        const b = app.activeSessions.get('B');
        app.write('B', ...forkOfBranched('B', 'G'));
        app.write('C', ...branchOf('C', 'B'));
        for (const look of ['first', 'second']) {
          app.pass();
          assert.deepEqual(app.rekeyed, [['B', 'C']], `${look} pass`);
          assert.deepEqual(app.changes, [['session-forked', 'B', 'C']]);
          assert.equal(b.realSessionId, 'C');
          assert.equal(g.realSessionId, undefined);
          assert.deepEqual([...app.activeSessions.keys()].sort(), ['C', 'G']);
          assert.equal(app.activeSessions.get('C'), b);
          assert.equal(app.activeSessions.get('G'), g);
          for (const s of [g, b]) assert.deepEqual([...s.knownJsonlFiles].sort(), ['B.jsonl', 'C.jsonl']);
        }
      } finally { app.close(); }
    });
  }
}

for (const then of ['exits', 'branches']) {
  test(`with the real database, a fork of a branched session that ${then} before the first pass and its older ancestor keep their own launch data`, () => {
    for (const order of [['G', 'B'], ['B', 'G']]) {
      runOnRealDatabase(String(order), `
        const rows = ${JSON.stringify({ B: forkOfBranched('B', 'G'), C: branchOf('C', 'B') })};
        const launches = {
          G: { launch: { launchedBy: 'g-parent', squadId: 'sq-g', squadName: 'claude-1' } },
          B: { forkFrom: 'Z', launch: { launchedBy: 'b-parent', squadId: 'sq-b', squadName: 'claude-2' } },
        };
        for (const id of ${JSON.stringify(order)}) {
          assert.equal((await app.open(id, launches[id])).ok, true);
          db.setControlTokenHash(id, 'hash-' + id);
          db.setSessionLaunch('child-of-' + id, { launchedBy: id });
        }
        app.write('B', ...rows.B);
        if (${JSON.stringify(then)} === 'exits') app.exit('B'); else app.write('C', ...rows.C);
        app.pass();
        const fork = ${JSON.stringify(then)} === 'exits' ? 'B' : 'C';
        assert.equal(db.sessionIdForTokenHash('hash-G'), 'G');
        assert.equal(db.sessionIdForTokenHash('hash-B'), fork);
        assert.deepEqual(launchOf('G'), ['g-parent', 'sq-g', 'claude-1']);
        assert.deepEqual(launchOf(fork), ['b-parent', 'sq-b', 'claude-2']);
        assert.deepEqual(db.squadMembers('sq-g').map(m => m.sessionId), ['G']);
        assert.deepEqual(db.squadMembers('sq-b').map(m => m.sessionId), [fork]);
        assert.equal(db.getMeta('child-of-G').launchedBy, 'G');
        assert.equal(db.getMeta('child-of-B').launchedBy, fork);
      `);
    }
  });
}

// The sessions herdr-core kept running are adopted one at a time, and the folder
// is already watched: a pass can run while a session waits for its turn. Here B
// is again a fork of a session branched from G, with no transcript yet.
const KEPT = { G: { sid: 'G', runtime: 'claude' }, B: { sid: 'B', runtime: 'claude', forkFrom: 'Z' } };

for (const order of [['G', 'B'], ['B', 'G']]) {
  test(`a kept fork of a branched session that writes its transcript while it waits to be adopted keeps it (${order})`, async () => {
    const app = startApp(DESKTOP);
    try {
      let live = null; // the sessions already adopted while B waits
      await app.adoptRecords(order.map(id => app.record(KEPT[id])), {
        B: () => {
          live = [...app.activeSessions];
          app.write('B', ...forkOfBranched('B', 'G'));
          app.pass();
        },
      });
      assert.deepEqual(live.map(([id]) => id), order[0] === 'G' ? ['G'] : []);
      assert.deepEqual(app.rekeyed, [], 'nothing moved while B waited');
      for (const look of ['first', 'second']) {
        app.pass();
        assert.deepEqual(app.rekeyed, [], `${look} pass after the adoptions`);
        assert.deepEqual(app.changes, []);
        assert.deepEqual([...app.activeSessions.keys()], order);
        for (const [id, session] of live) assert.equal(app.activeSessions.get(id), session, `${id} keeps its place`);
        assert.equal(app.activeSessions.get('G').forkFrom, null);
        assert.equal(app.activeSessions.get('B').forkFrom, 'Z');
        for (const s of app.activeSessions.values()) assert.equal(s.realSessionId, undefined);
      }
    } finally { app.close(); }
  });

  test(`with the real database, a kept fork that writes its transcript while it waits to be adopted and its older ancestor keep their own launch data (${order})`, () => {
    runOnRealDatabase(String(order), `
      const kept = ${JSON.stringify(KEPT)};
      const launches = {
        G: { launchedBy: 'g-parent', squadId: 'sq-g', squadName: 'claude-1' },
        B: { launchedBy: 'b-parent', squadId: 'sq-b', squadName: 'claude-2' },
      };
      for (const id of ['G', 'B']) {
        db.setSessionLaunch(id, launches[id]);
        db.setControlTokenHash(id, 'hash-' + id);
        db.setSessionLaunch('child-of-' + id, { launchedBy: id });
      }
      await app.adoptRecords(${JSON.stringify(order)}.map(id => app.record(kept[id])), {
        B: () => { app.write('B', ...${JSON.stringify(forkOfBranched('B', 'G'))}); app.pass(); },
      });
      app.pass();
      assert.deepEqual(app.rekeyed, []);
      assert.deepEqual([...app.activeSessions.keys()], ${JSON.stringify(order)});
      for (const id of ['G', 'B']) {
        assert.equal(db.sessionIdForTokenHash('hash-' + id), id);
        assert.deepEqual(launchOf(id), Object.values(launches[id]));
        assert.deepEqual(db.squadMembers(launches[id].squadId).map(m => m.sessionId), [id]);
        assert.equal(db.getMeta('child-of-' + id).launchedBy, id);
      }
    `);
  });

  test(`a kept fork of a branched session that could not be adopted, and is still running, keeps its transcript (${order})`, async () => {
    const app = startApp(DESKTOP);
    try {
      const errors = app.collectErrors();
      await app.adoptRecords(order.map(id => app.record(KEPT[id])), { B: () => { throw new Error('hc is gone'); } });
      assert.equal(errors.length, 1);
      const g = app.activeSessions.get('G');
      assert.deepEqual([...app.activeSessions], [['G', g]]);
      app.write('B', ...forkOfBranched('B', 'G'));
      for (const look of ['first', 'second']) {
        app.pass();
        assert.deepEqual(app.rekeyed, [], `${look} pass`);
        assert.deepEqual(app.changes, []);
        assert.deepEqual([...app.activeSessions], [['G', g]]);
        assert.equal(g.realSessionId, undefined);
      }
      assert.equal(errors.length, 1);
    } finally { app.close(); }
  });
}

test('every known Claude id is claimed before the first kept session is adopted, and no other', async () => {
  const app = startApp(DESKTOP);
  try {
    app.write('old-labels', ...appFork('old-labels')); // its labels say it waits, but its id is real
    const kept = [
      { sid: 'terminal', kind: 'terminal' },
      { sid: 'terminal-with-runtime', kind: 'terminal', runtime: 'claude' },
      { sid: 'claude', runtime: 'claude' },
      { sid: 'claude-fork', runtime: 'claude', forkFrom: 'Z' },
      { sid: 'default-runtime' },
      { sid: 'default-runtime-and-kind', kind: undefined },
      { sid: 'codex', runtime: 'codex' },
      { sid: 'ses_opencode', runtime: 'opencode' },
      { sid: 'waiting-fork', runtime: 'claude', forkFrom: 'Z', pendingSpawnedAt: '4000' },
      { sid: 'old-labels', runtime: 'claude', forkFrom: 'Z', pendingSpawnedAt: '4000' },
      { sid: 'codex-waiting', runtime: 'codex', pendingTag: 'switchboard_waiting', pendingSpawnedAt: '4000' },
      { sid: 'opencode-waiting', runtime: 'opencode', pendingTag: 'ses_waiting', pendingSpawnedAt: '4000' },
    ];
    const ids = [...kept.map(labels => labels.sid), 'switchboard_waiting', 'ses_waiting', undefined, ''];
    let before = null;
    // Two records have no sid, and one has no labels.
    await app.adoptRecords([...kept, { runtime: 'claude' }, { sid: '', runtime: 'claude' }].map(app.record).concat({ cwd: app.projectPath }),
      { terminal: () => { before = ids.filter(app.claimed); } });
    const known = ['claude', 'claude-fork', 'default-runtime', 'default-runtime-and-kind'];
    assert.deepEqual(before, known);
    assert.deepEqual([...app.activeSessions.keys()], kept.map(labels => labels.sid));
    assert.deepEqual(ids.filter(app.claimed), [...known, 'old-labels'], 'its own adoption claims the one whose id is real');
  } finally { app.close(); }
});

test('a kept record that cannot be read, or an adoption that fails, does not stop the others', async () => {
  const app = startApp(DESKTOP);
  try {
    const errors = app.collectErrors();
    const unreadable = { get labels() { throw new Error('unreadable'); } };
    const ids = ['first', 'fails', 'last'];
    const [first, fails, last] = ids.map(sid => app.record({ sid, runtime: 'claude' }));
    let before = null;
    await app.adoptRecords([null, first, unreadable, fails, last], {
      first: () => { before = ids.filter(app.claimed); },
      fails: () => { throw new Error('hc is gone'); },
    });
    assert.deepEqual(before, ids, 'all claimed before the first adoption');
    assert.deepEqual([...app.activeSessions.keys()], ['first', 'last']);
    assert.equal(app.claimed('fails'), true, 'it is still running: its claim stays');
    assert.equal(errors.length, 3, 'each is logged once');
  } finally { app.close(); }
});

test('the id of a Claude session is claimed when it starts fresh or is picked up from herdr-core, not when it is resumed', async () => {
  const app = startApp(DESKTOP);
  try {
    await app.open('new');
    await app.open('fork', { forkFrom: 'Z' });
    await app.resume('resumed');
    await app.open('never-wrote', {}, false); // no cached row: it starts again as a new session
    // The last one's labels still say it waits, as older builds left them, but its transcript is there.
    app.write('kept-old-labels', ...appFork('kept-old-labels'));
    await app.adopt({ sid: 'kept', runtime: 'claude' }, { sid: 'kept-fork', runtime: 'claude', forkFrom: 'Z' },
      { sid: 'kept-old-labels', runtime: 'claude', forkFrom: 'Z', pendingSpawnedAt: '4000' });
    const ids = ['new', 'fork', 'resumed', 'never-wrote', 'kept', 'kept-fork', 'kept-old-labels'];
    assert.deepEqual([...app.activeSessions.keys()], ids);
    assert.deepEqual(ids.filter(id => !app.claimed(id)), ['resumed']);
    // An id claimed when its session started stays claimed once the session is resumed.
    app.exit('new');
    assert.equal(app.claimed('new'), true);
    assert.equal((await app.resume('new')).reattached, false);
    assert.equal(app.claimed('new'), true);
  } finally { app.close(); }
});

test('no id is claimed for a terminal, a waiting fork from an older build, or a Codex or OpenCode session', async () => {
  const app = startApp(DESKTOP);
  try {
    await app.open('terminal', { type: 'terminal' });
    for (const runtime of ['codex', 'opencode']) {
      await app.open(`${runtime}-new`, { runtime });
      await app.resume(`${runtime}-resumed`, runtime);
    }
    await app.open('codex-fork', { runtime: 'codex', forkFrom: 'Z' });
    assert.equal((await app.open('opencode-fork', { runtime: 'opencode', forkFrom: 'Z' })).ok, false, 'OpenCode cannot fork');
    await app.adopt(
      { sid: 'terminal-kept', kind: 'terminal' },
      { sid: 'waiting-fork', runtime: 'claude', forkFrom: 'Z', pendingSpawnedAt: '4000' },
      { sid: 'codex-kept', runtime: 'codex' },
      { sid: 'codex-kept-waiting', runtime: 'codex', pendingTag: 'switchboard_kept', pendingSpawnedAt: '4000' },
      { sid: 'ses_kept', runtime: 'opencode' },
      { sid: 'opencode-kept-waiting', runtime: 'opencode', pendingTag: 'ses_waiting', pendingSpawnedAt: '4000' },
    );
    const ids = [...app.activeSessions.keys()];
    assert.deepEqual(ids, ['terminal', 'codex-new', 'codex-resumed', 'opencode-new', 'opencode-resumed', 'codex-fork',
      'terminal-kept', 'waiting-fork', 'codex-kept', 'codex-kept-waiting', 'ses_kept', 'opencode-kept-waiting']);
    // Nor the id a waiting session was started on (OpenCode), or its tag (Codex).
    const tags = [...app.activeSessions.values()].map(s => s.pendingLaunch?.tag).filter(Boolean);
    assert.equal(tags.length, 5);
    assert.deepEqual([...ids, 'opencode-fork', ...tags].filter(app.claimed), []);
  } finally { app.close(); }
});

test('Codex and OpenCode sessions still get their id from resolvePendingLaunches', async () => {
  const app = startApp(DESKTOP);
  try {
    // Codex: the id is in the name of the rollout, which carries the tag of the launch, or the source of a fork.
    const rollout = (id, meta) => app.write(`rollout-2026-08-26T11-55-02-${id}`,
      { type: 'session_meta', payload: { cwd: app.projectPath, timestamp: new Date().toISOString(), ...meta } });
    const [NEW_ID, FORK_ID] = ['01a03f6c-fdf9-7c83-86e3-c388f81d7651', '01a03f6c-fdf9-7c83-86e3-c388f81d7652'];
    await app.open('temp-codex', { runtime: 'codex' });
    await app.open('temp-codex-fork', { runtime: 'codex', forkFrom: 'codex-source' });
    const codex = app.activeSessions.get('temp-codex');
    const codexFork = app.activeSessions.get('temp-codex-fork');
    app.context.resolvePendingLaunches([rollout(NEW_ID, { originator: codex.pendingLaunch.tag }), rollout(FORK_ID, { forked_from_id: 'codex-source' })]);
    assert.equal(app.activeSessions.get(NEW_ID), codex);
    assert.equal(app.activeSessions.get(FORK_ID), codexFork);

    // OpenCode: the id was chosen at launch, and the session gets it once OpenCode has recorded it.
    await app.open('temp-opencode', { runtime: 'opencode' });
    await app.adopt({ sid: 'temp-kept', runtime: 'opencode', pendingTag: 'ses_kept', pendingSpawnedAt: '4000' });
    const opencode = app.activeSessions.get('temp-opencode');
    const kept = app.activeSessions.get('temp-kept');
    const chosen = opencode.pendingLaunch.tag;
    assert.match(chosen, /^ses_/);
    const harness = app.context.getHarness('opencode');
    const look = () => app.context.resolvePendingLaunches(app.context.pendingLaunchTags(harness), 'opencode');
    look();
    assert.equal(app.activeSessions.get('temp-opencode'), opencode, 'not recorded yet');
    app.openCodeRows.add(chosen).add('ses_kept');
    look();
    assert.equal(app.activeSessions.get(chosen), opencode);
    assert.equal(app.activeSessions.get('ses_kept'), kept);

    const moved = [['temp-codex', NEW_ID], ['temp-codex-fork', FORK_ID], ['temp-opencode', chosen], ['temp-kept', 'ses_kept']];
    assert.deepEqual(app.rekeyed, moved);
    assert.deepEqual(app.changes, moved.map(ids => ['session-detected', ...ids]));
  } finally { app.close(); }
});

/** S makes a new transcript, N, inside its own CLI: what is in each file. */
const CHANGES_OF_ID = {
  '/branch': { N: branchOf('N', 'S') },
  'an accepted plan': {
    S: [{ type: 'assistant', slug: 'calm-river', message: 'ExitPlanMode' }],
    N: [{ type: 'user', slug: 'calm-river', planContent: 'the plan', sessionId: 'N' }],
  },
};
const writeAll = (app, files) => { for (const [id, rows] of Object.entries(files)) app.write(id, ...rows); };

/** In the next pass S changes its id to N, and nothing else happens. */
function assertChangesToN(app) {
  const session = app.activeSessions.get('S');
  app.pass();
  assert.deepEqual(app.rekeyed, [['S', 'N']]);
  assert.deepEqual(app.changes, [['session-forked', 'S', 'N']]);
  assert.equal(session.realSessionId, 'N');
  assert.equal(app.activeSessions.get('N'), session);
  assert.equal(app.activeSessions.has('S'), false);
}

for (const [how, start] of Object.entries({
  new: app => app.open('S'),
  forked: app => app.open('S', { forkFrom: 'Z' }),
  resumed: app => app.resume('S'),
  adopted: app => app.adopt({ sid: 'S', runtime: 'claude' }),
})) {
  for (const [what, files] of Object.entries(CHANGES_OF_ID)) {
    test(`${what} still changes the id of a Claude session: ${how}`, async () => {
      const app = startApp(DESKTOP);
      try {
        await start(app);
        writeAll(app, files);
        assertChangesToN(app);
      } finally { app.close(); }
    });
  }
}

test('a Claude session can start again under an id that is already claimed, and still changes id', async () => {
  for (const [what, files] of Object.entries(CHANGES_OF_ID)) {
    for (const [why, before] of Object.entries({
      'its PTY did not start': async (app) => {
        app.failToSpawn(true);
        assert.equal((await app.open('S')).ok, false);
        assert.equal(app.activeSessions.has('S'), false);
        app.failToSpawn(false);
        return app.open('S');
      },
      // As when herdr-core cannot start a terminal: the session ends once it is in the list.
      'it ended at once': async (app) => { await app.open('S'); app.exit('S'); return app.open('S'); },
      'it is resumed': async (app) => { await app.open('S'); app.write('S', ...appFork('S')); app.pass(); app.exit('S'); return app.resume('S'); },
      'it got the id from /branch': async (app) => {
        await app.open('first');
        app.write('S', ...branchOf('S', 'first'));
        app.pass();
        app.exit('S');
        assert.deepEqual(app.rekeyed.splice(0), [['first', 'S']]);
        app.changes.length = 0;
        return app.resume('S');
      },
    })) {
      const app = startApp(DESKTOP);
      try {
        const result = await before(app);
        assert.deepEqual([result.ok, result.reattached], [true, false], `${what}, ${why}`);
        writeAll(app, files);
        assertChangesToN(app);
      } finally { app.close(); }
    }
  }
});

// Someone opens S's new transcript as a session of its own and closes it
// before the first pass. S is still running on it, and must change to it.
for (const [what, start, files] of [
  ...Object.entries(CHANGES_OF_ID).map(([change, rows]) => [change, "app.open('S')", rows]),
  ['a waiting fork from an older build', "app.adopt({ sid: 'S', runtime: 'claude', forkFrom: 'A', pendingSpawnedAt: '4000' })", { N: appFork('N') }],
]) {
  test(`a new transcript that was resumed and closed before the first pass still goes to the session that made it, with its launch data: ${what}`, () => {
    runOnRealDatabase(what, `
      const files = ${JSON.stringify(files)};
      await ${start};
      const session = app.activeSessions.get('S');
      db.setSessionLaunch('S', { launchedBy: 'parent', squadId: 'sq', squadName: 'claude-1' });
      db.setControlTokenHash('S', 'hash-S');
      db.setSessionLaunch('child', { launchedBy: 'S' });
      for (const [id, rows] of Object.entries(files)) app.write(id, ...rows);
      assert.equal((await app.resume('N')).ok, true);
      assert.notEqual(app.activeSessions.get('N'), session, 'N is a session of its own');
      app.exit('N');
      assert.deepEqual([...app.activeSessions], [['S', session]], 'N has left the list before the first pass');
      for (const look of ['first', 'second']) {
        app.pass();
        assert.deepEqual(app.rekeyed, [['S', 'N']], look + ' pass');
        assert.deepEqual(app.changes, [['session-forked', 'S', 'N']]);
        assert.equal(session.realSessionId, 'N');
        assert.deepEqual([...app.activeSessions], [['N', session]]);
        assert.ok(session.knownJsonlFiles.has('N.jsonl'));
      }
      assert.equal(db.sessionIdForTokenHash('hash-S'), 'N');
      assert.deepEqual(launchOf('N'), ['parent', 'sq', 'claude-1']);
      assert.deepEqual(db.squadMembers('sq').map(m => m.sessionId), ['N']);
      assert.equal(db.getMeta('child').launchedBy, 'N');
    `);
  });
}

// S came from a session that runs again as O (/branch, a plan, or a fork), and
// both are kept. N is S's new transcript, written while the second one waits to
// be adopted: S's id and O's are claimed by then, but N's is not.
for (const [what, labels, files] of [
  ...Object.entries(CHANGES_OF_ID).map(([change, rows]) => [change, {}, rows]),
  ['a waiting fork from an older build', { forkFrom: 'O', pendingSpawnedAt: '4000' }, { N: appFork('N') }],
]) {
  for (const order of [['S', 'O'], ['O', 'S']]) {
    test(`a kept session still changes id while the others are being adopted: ${what} (${order})`, async () => {
      const app = startApp(DESKTOP);
      try {
        if (!labels.pendingSpawnedAt) app.write('S', ...branchOf('S', 'O'));
        const kept = { S: { sid: 'S', runtime: 'claude', ...labels }, O: { sid: 'O', runtime: 'claude' } };
        let s = null;
        await app.adoptRecords(order.map(id => app.record(kept[id])), {
          [order[1]]: () => {
            s = app.activeSessions.get('S');
            writeAll(app, files);
            app.pass();
          },
        });
        s = s || app.activeSessions.get('S');
        app.pass();
        assert.deepEqual(app.rekeyed, [['S', 'N']]);
        assert.deepEqual(app.changes, [['session-forked', 'S', 'N']]);
        assert.equal(s.realSessionId, 'N');
        assert.equal(app.activeSessions.get('N'), s);
        assert.deepEqual([...app.activeSessions.keys()].sort(), ['N', 'O']);
        assert.equal(app.activeSessions.get('O').realSessionId, undefined);
      } finally { app.close(); }
    });
  }
}

test('a fork from an older build that is waiting still gets its id, beside its source', async () => {
  for (const order of [['A', 'temp-w'], ['temp-w', 'A']]) {
    const app = startApp(DESKTOP);
    try {
      await app.adopt(...order.map(id => ({ sid: id, runtime: 'claude', ...(id === 'temp-w' && { forkFrom: 'A', pendingSpawnedAt: '4000' }) })));
      const source = app.activeSessions.get('A');
      const fork = app.activeSessions.get('temp-w');
      app.write('W', ...appFork('W'));
      app.pass();
      assert.equal(app.activeSessions.get('W'), fork, String(order));
      assert.equal(fork.pendingLaunch, null);
      assert.equal(app.activeSessions.get('A'), source);
      assert.equal(source.realSessionId, undefined);
      assert.deepEqual(app.rekeyed, [['temp-w', 'W']]);
      assert.deepEqual(app.changes, [['session-forked', 'temp-w', 'W']]);
      assert.equal(app.claimed('W'), true);
    } finally { app.close(); }
  }
});

test('an id is claimed in the same step that adds its session to the list, and the claims are reset only when the app loads', () => {
  const main = fs.readFileSync(path.join(DESKTOP, 'main.js'), 'utf8');
  const between = (from, to) => main.slice(main.indexOf(from), main.indexOf(to));
  for (const [where, body, start, call] of [
    ['launch', between("ipcMain.handle('open-terminal'", '// --- IPC: terminal-input'), 'ptyProcess = spawnSessionPty(',
      'claimKnownClaudeId(sessionId, session, { resumed: !startFresh });'],
    ['adoption', between('async function adoptHcSessions(', "ipcMain.handle('get-terminal-engine'"), 'await hcEngine.adopt(',
      'claimKnownClaudeId(sessionId, session);'],
  ]) {
    const claim = body.indexOf(call);
    assert.match(body.slice(0, claim), /\n *activeSessions\.set\(sessionId, session\);\n *$/, where);
    assert.equal(body.split('claimKnownClaudeId(').length, 2, `${where}: claimed only there`);
    const started = body.lastIndexOf(start);
    assert.ok(started > 0 && started < claim, where);
    assert.doesNotMatch(body.slice(started + start.length, claim), /\bawait\b/, `${where}: nothing can run in between`);
  }
  assert.equal(main.split('activeSessions.set(sessionId, session);').length, 3, 'a session is added only there');
  const adoption = between('async function adoptHcSessions(', "ipcMain.handle('get-terminal-engine'");
  assert.match(adoption, /\n  const records = await hcEngine\.list\(\);\n  claimKeptClaudeIds\(records\);\n  for \(const record of records\) \{\n/,
    'the known ids are claimed from the same list, before anything else is waited for');
  assert.equal(main.split('hcEngine.list()').length, 2, 'the list is asked for once');
  assert.match(main, /\nfunction claimKeptClaudeIds\(records\) \{\n/, 'it waits for nothing: not async');
  assert.equal(main.split('sessionTransitions.init(').length, 2);
  assert.ok(main.includes('\nsessionTransitions.init('), 'while main.js loads, before any session is added');
});

test("an OpenCode session gets the code graph's server that knowledge.js gives its project, at its launch and when herdr-core kept it", async () => {
  const app = startApp(DESKTOP);
  try {
    const server = { name: 'codebase-memory-mcp', config: { type: 'local', command: ['/opt/cbm/codebase-memory-mcp'] } };
    const graphs = [];
    const kept = [];
    app.context.knowledge = {
      sessionLaunch: (projectId, harnessId) => (harnessId === 'opencode' && projectId === 'p1' ? { opencodeServer: server } : {}),
      sessionEnded() {},
    };
    // A launch in a project reads its context and records where it is filed (projects.test.js has those).
    app.context.projects = { ...app.context.projects, launchContext: () => null, envFilesFor: async () => [], recordLaunchAssignment: () => null };
    app.context.opencodeTools = {
      plan(input) { graphs.push(input.graph); return { tools: false, script: null }; },
      started: () => null, discard() {},
      adopted: (id, _session, _labels, extra) => kept.push([id, extra === undefined ? 'nothing given' : extra.graph]),
    };
    await app.open('opencode-p1', { runtime: 'opencode', projectId: 'p1' });
    await app.open('opencode-alone', { runtime: 'opencode' });
    await app.adopt({ sid: 'ses_kept', runtime: 'opencode', projectId: 'p1' }, { sid: 'ses_alone', runtime: 'opencode' });
    assert.deepEqual(graphs, [server, null]);
    assert.deepEqual(kept, [['ses_kept', server], ['ses_alone', null]]);
  } finally { app.close(); }
});
