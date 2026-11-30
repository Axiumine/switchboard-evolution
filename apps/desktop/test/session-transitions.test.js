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
