// How Switchboard's tools follow live sessions: the id a session has now, its
// state, and the calls that wait for it. The live sessions here have the shape
// of session-states.js, and time is a list of timers the test fires.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getEventListeners } = require('node:events');

const { createLiveSessions } = require('../session-control-live');

function setup({ agentState } = {}) {
  const sessions = new Map();
  const timers = new Map();
  let nextTimer = 1;
  let lookups = 0;
  const live = createLiveSessions({
    liveState: (id) => { lookups += 1; return sessions.get(id) || null; },
    ...(agentState && { agentState }),
    setTimer: (fn, ms) => { timers.set(nextTimer, { fn, ms }); return nextTimer++; },
    clearTimer: (timer) => { timers.delete(timer); },
  });
  return {
    live, sessions, timers,
    /** Fire only the timers of `ms`. */
    fireTimersOf(ms) {
      for (const [timer, { fn, ms: due }] of [...timers]) if (due === ms) { timers.delete(timer); fn(); }
    },
    lookups: () => lookups,
    open(id, state = {}) {
      sessions.set(id, { sessionId: id, busy: false, subagents: false, attention: false, exited: false, starting: false, ...state });
    },
    /** As the app does: the session is under its new id before the event is sent. */
    move(from, to, channel = 'session-forked') {
      const state = sessions.get(from);
      sessions.delete(from);
      if (state) sessions.set(to, { ...state, sessionId: to, starting: false });
      live.onEvent(channel, [from, to]);
    },
    busy(id, busy) {
      sessions.get(id).busy = busy;
      live.onEvent('cli-busy-state', [id, busy]);
    },
    /** As the app does: the session is marked, the event is sent, then it is gone. */
    exit(id, alsoUnder = []) {
      sessions.get(id).exited = true;
      for (const sent of [id, ...alsoUnder]) live.onEvent('process-exited', [sent, 0, null, false]);
      sessions.delete(id);
    },
    fireTimers() {
      for (const [timer, { fn }] of [...timers]) { timers.delete(timer); fn(); }
    },
  };
}

/** Has the promise settled by now? */
async function settled(promise) {
  const pending = Symbol('pending');
  return (await Promise.race([promise, new Promise(resolve => setImmediate(resolve, pending))])) !== pending;
}

const idle = { until: 'idle', seconds: 60 };

// --- Ids ---

test('an id is followed through several changes, with both events', () => {
  const app = setup();
  app.open('temp');
  app.move('temp', 'real', 'session-detected');
  app.move('real', 'branch');
  app.move('branch', 'plan');
  for (const id of ['temp', 'real', 'branch', 'plan']) assert.equal(app.live.currentId(id), 'plan', id);
  assert.equal(app.live.currentId('other'), 'other');
});

test('ids that go round in a circle, or nowhere, end', () => {
  const app = setup();
  app.live.onEvent('session-forked', ['a', 'b']);
  app.live.onEvent('session-forked', ['b', 'a']);
  assert.equal(app.live.currentId('a'), 'a');
  assert.equal(app.live.currentId('b'), 'a');
  app.live.onEvent('session-forked', ['a', 'a']);
  assert.equal(app.live.currentId('a'), 'a');
  app.live.onEvent('session-forked', ['a', null]);
  app.live.onEvent('session-forked', []);
  app.live.onEvent('session-forked');
  assert.equal(app.live.currentId('a'), 'a');
});

test('an id a session changes to is its own from then on, even if another one left it', () => {
  const app = setup();
  app.live.onEvent('session-forked', ['a', 'b']);
  app.live.onEvent('session-forked', ['c', 'a']);
  assert.equal(app.live.currentId('a'), 'a');
  assert.equal(app.live.currentId('c'), 'a');
  assert.equal(app.live.currentId('b'), 'b');
});

test('an id that is live again is never an old id, and stays its own after it closes', () => {
  const app = setup();
  app.open('a');
  app.move('a', 'b');
  app.open('a');
  assert.equal(app.live.currentId('a'), 'a');
  assert.equal(app.live.currentId('b'), 'b');
  app.exit('a');
  assert.equal(app.live.currentId('a'), 'a', 'not the session that left the id earlier');
});

test('a reopened id counts as its own from its exit alone', () => {
  const app = setup();
  app.open('a');
  app.move('a', 'b');
  app.open('a');
  app.exit('a');
  assert.equal(app.live.currentId('a'), 'a');
});

test('a reopened id in the middle of a chain does not stop the ids before it', () => {
  const app = setup();
  app.open('a');
  app.move('a', 'b');
  app.move('b', 'c');
  app.open('b');
  assert.equal(app.live.currentId('a'), 'c');
  assert.equal(app.live.currentId('b'), 'b');
  // The reopened one moves on its own: it takes only its own id along.
  app.move('b', 'd');
  assert.equal(app.live.currentId('b'), 'd');
  assert.equal(app.live.currentId('a'), 'c');
});

test('a followed session keeps its id up to date, even when its old id is live again, until it is released', () => {
  const app = setup();
  app.open('a');
  const followed = app.live.follow('a');
  app.move('a', 'b');
  app.open('a');
  app.move('b', 'c');
  assert.equal(followed.id, 'c');
  followed.release();
  app.move('c', 'd');
  assert.equal(followed.id, 'c');
});

// --- States ---

test('a state is the first that applies, in order', () => {
  const app = setup();
  assert.equal(app.live.stateOf('s'), 'closed');
  const all = { exited: true, attention: true, busy: true, subagents: true, starting: true };
  const steps = [['exited', 'exited'], ['attention', 'waiting'], ['busy', 'working'], ['subagents', 'working']];
  for (const [field, state] of steps) {
    app.open('s', all);
    assert.equal(app.live.stateOf('s'), state);
    all[field] = false;
  }
  app.open('fresh', { starting: true });
  assert.equal(app.live.stateOf('fresh'), 'starting');
  app.open('kept');
  assert.equal(app.live.stateOf('kept'), 'idle');
});

test('a session started here is starting until an event says it worked', () => {
  for (const channel of ['cli-busy-state', 'cli-subagent-state']) {
    const app = setup();
    app.open('s');
    assert.equal(app.live.noteStarted('s'), 's');
    assert.equal(app.live.stateOf('s'), 'starting');
    app.live.onEvent(channel, ['s', false]);
    assert.equal(app.live.stateOf('s'), 'starting', 'stopping work it never started says nothing');
    app.live.onEvent(channel, ['s', true]);
    assert.equal(app.live.stateOf('s'), 'idle');
  }
});

test('a live state that shows work counts as having worked', () => {
  for (const field of ['busy', 'subagents']) {
    const app = setup();
    app.open('s');
    app.live.noteStarted('s');
    app.sessions.get('s')[field] = true;
    assert.equal(app.live.stateOf('s'), 'working');
    app.sessions.get('s')[field] = false;
    assert.equal(app.live.stateOf('s'), 'idle');
  }
});

test('what is known about a session follows its id, in any order of events', () => {
  const app = setup();
  app.open('temp', { starting: true });
  app.live.noteStarted('temp');
  app.move('temp', 'real', 'session-detected');
  assert.equal(app.live.stateOf('real'), 'starting', 'started here, and not at work yet');
  app.live.onEvent('cli-busy-state', ['temp', true]);
  assert.equal(app.live.stateOf('real'), 'idle', 'an event under the old id counts');

  // Both events come before the app knows it started the session.
  app.open('temp-2', { starting: true });
  app.busy('temp-2', true);
  app.busy('temp-2', false);
  app.move('temp-2', 'real-2', 'session-detected');
  assert.equal(app.live.noteStarted('temp-2'), 'real-2');
  assert.equal(app.live.stateOf('real-2'), 'idle');
});

test('a session that has ended is forgotten: reopened, it is not starting', () => {
  const app = setup();
  app.open('s');
  app.live.noteStarted('s');
  app.exit('s');
  assert.equal(app.live.stateOf('s'), 'closed');
  app.open('s');
  assert.equal(app.live.stateOf('s'), 'idle');

  // It was over before its launch was: the same.
  app.open('quick');
  app.exit('quick');
  app.live.noteStarted('quick');
  app.open('quick');
  assert.equal(app.live.stateOf('quick'), 'idle');
});

test('the exit of one session says nothing about another that has its old id', () => {
  const app = setup();
  app.open('a');
  app.move('a', 'b');
  app.open('a');
  app.live.noteStarted('a');
  app.exit('b', ['a']);
  assert.equal(app.live.isRunning('a'), true);
  assert.equal(app.live.stateOf('a'), 'starting');
});

test('running means live and not exited', () => {
  const app = setup();
  app.open('s');
  assert.equal(app.live.isRunning('s'), true);
  app.sessions.get('s').exited = true;
  assert.equal(app.live.isRunning('s'), false);
  assert.equal(app.live.isRunning('none'), false);
});

// --- Waits ---

test('a wait ends when a session that started goes to work and stops', async () => {
  const app = setup();
  app.open('s');
  app.live.noteStarted('s');
  const wait = app.live.waitFor(['s'], idle);
  app.busy('s', true);
  assert.equal(await settled(wait), false);
  app.busy('s', false);
  assert.deepEqual(await wait, { done: [{ sessionId: 's', state: 'idle' }], pending: [], timedOut: false });
  assert.equal(app.timers.size, 0);
});

test('a wait ends at once with every session already done, and the others are pending', async () => {
  const app = setup();
  app.open('idle');
  app.open('asks', { attention: true });
  app.open('works', { busy: true });
  app.open('fresh', { starting: true });
  const result = await app.live.waitFor(['works', 'idle', 'fresh', 'asks', 'gone'], idle);
  assert.deepEqual(result, {
    done: [{ sessionId: 'idle', state: 'idle' }, { sessionId: 'asks', state: 'waiting' }, { sessionId: 'gone', state: 'closed' }],
    pending: ['works', 'fresh'],
    timedOut: false,
  });
  assert.equal(app.timers.size, 0);
});

test('a question before the first work does not end a wait, and one after it does', async () => {
  const app = setup();
  app.open('s');
  app.live.noteStarted('s');
  app.sessions.get('s').attention = true;
  const wait = app.live.waitFor(['s'], idle);
  app.live.onEvent('terminal-notification', ['s', 'Trust this folder?', 'attention']);
  assert.equal(await settled(wait), false);
  app.sessions.get('s').attention = false;
  app.busy('s', true);
  Object.assign(app.sessions.get('s'), { busy: false, attention: true });
  app.live.onEvent('terminal-notification', ['s', 'Needs your permission', 'attention']);
  assert.deepEqual((await wait).done, [{ sessionId: 's', state: 'waiting' }]);
});

test('subagents at work hold a wait, and their end lets it go', async () => {
  const app = setup();
  app.open('s', { subagents: true });
  const wait = app.live.waitFor(['s'], idle);
  assert.equal(await settled(wait), false);
  app.sessions.get('s').subagents = false;
  app.live.onEvent('cli-subagent-state', ['s', false]);
  assert.deepEqual((await wait).done, [{ sessionId: 's', state: 'idle' }]);
});

test('waiting for the exit ignores idle, and an exit under two ids counts once', async () => {
  const app = setup();
  app.open('old');
  app.open('other');
  const wait = app.live.waitFor(['old', 'other'], { until: 'exited', seconds: 60 });
  app.move('old', 'new');
  assert.equal(await settled(wait), false);
  app.exit('new', ['old']);
  assert.deepEqual(await wait, { done: [{ sessionId: 'new', state: 'exited' }], pending: ['other'], timedOut: false });
  assert.deepEqual((await app.live.waitFor(['old'], { until: 'exited', seconds: 60 })).done, [{ sessionId: 'new', state: 'closed' }]);
});

test('two ids of one session are one, also when they were given before the change', async () => {
  const app = setup();
  app.open('temp', { busy: true });
  app.open('other', { busy: true });
  app.move('temp', 'real', 'session-detected');
  const wait = app.live.waitFor(['temp', 'real', 'other', 'other'], idle);
  app.move('real', 'branch');
  app.move('branch', 'plan');
  app.fireTimers();
  assert.deepEqual(await wait, { done: [], pending: ['plan', 'other'], timedOut: true });
});

test('a wait keeps to its session when the old id is live again', async () => {
  const app = setup();
  app.open('a', { busy: true });
  const wait = app.live.waitFor(['a'], idle);
  app.move('a', 'b');
  app.open('a');
  app.live.onEvent('terminal-notification', ['a', 'Ready', 'idle']);
  assert.equal(await settled(wait), false, 'the idle session is another one');
  app.busy('b', false);
  assert.deepEqual((await wait).done, [{ sessionId: 'b', state: 'idle' }]);
});

test('an id change alone can end a wait', async () => {
  const app = setup();
  app.open('temp', { starting: true });
  const wait = app.live.waitFor(['temp'], idle);
  assert.equal(await settled(wait), false);
  app.move('temp', 'real', 'session-detected');
  assert.deepEqual((await wait).done, [{ sessionId: 'real', state: 'idle' }]);
});

test('the time given is the time waited, and a session done by then is not a timeout', async () => {
  const app = setup();
  app.open('s', { busy: true });
  const wait = app.live.waitFor(['s'], { until: 'idle', seconds: 7 });
  assert.deepEqual([...app.timers.values()].map(t => t.ms), [7000]);
  app.sessions.get('s').busy = false; // no event says so
  app.fireTimers();
  assert.deepEqual(await wait, { done: [{ sessionId: 's', state: 'idle' }], pending: [], timedOut: false });
});

test('however a wait ends, nothing is left behind', async () => {
  const endings = {
    done: (app) => app.busy('s', false),
    timeout: (app) => app.fireTimers(),
    abort: (app, controller) => controller.abort(),
  };
  for (const [name, end] of Object.entries(endings)) {
    const app = setup();
    const controller = new AbortController();
    app.open('s', { busy: true });
    const wait = app.live.waitFor(['s'], { ...idle, signal: controller.signal });
    assert.equal(app.timers.size, 1, name);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 1, name);
    end(app, controller);
    const result = await wait;
    assert.equal(result === null, name === 'abort', name);
    assert.equal(app.timers.size, 0, name);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0, name);
    const before = app.lookups();
    app.live.onEvent('terminal-notification', ['s', 'Ready', 'idle']);
    assert.equal(app.lookups(), before, `${name}: no one looks any more`);
  }
});

test('a wait that is over before it starts leaves nothing behind either', async () => {
  const app = setup();
  app.open('s');
  const open = new AbortController();
  assert.equal((await app.live.waitFor(['s'], { ...idle, signal: open.signal })).done.length, 1);
  assert.equal(getEventListeners(open.signal, 'abort').length, 0);
  const aborted = AbortSignal.abort();
  assert.equal(await app.live.waitFor(['s'], { ...idle, signal: aborted }), null);
  assert.equal(getEventListeners(aborted, 'abort').length, 0);
  assert.equal(app.timers.size, 0);
});

test('a wait that cannot read the states fails alone, and cleans up', async () => {
  const sessions = new Map([['good', { busy: true }], ['bad', { busy: true }]]);
  const timers = new Set();
  const live = createLiveSessions({
    liveState: (id) => {
      if (sessions.get(id) === 'broken') throw new Error('cannot read');
      return sessions.get(id) || null;
    },
    setTimer: () => { const timer = {}; timers.add(timer); return timer; },
    clearTimer: (timer) => { timers.delete(timer); },
  });
  const bad = live.waitFor(['bad'], idle);
  const good = live.waitFor(['good'], idle);
  bad.catch(() => {}); // asserted below
  sessions.set('bad', 'broken');
  sessions.get('good').busy = false;
  live.onEvent('cli-busy-state', ['good', false]);
  await assert.rejects(bad, /cannot read/);
  assert.equal((await good).done.length, 1);
  assert.equal(timers.size, 0);
});

test('other events do not make anyone look', () => {
  const app = setup();
  app.open('s', { busy: true });
  const controller = new AbortController();
  app.live.waitFor(['s'], { ...idle, signal: controller.signal });
  const before = app.lookups();
  app.live.onEvent('terminal-data', ['s', 'output']);
  assert.equal(app.lookups(), before);
  controller.abort();
});

// --- OpenCode: what its service says, for the waits (design 5c) ---
//
// An OpenCode session's terminal may miss a subagent's work or question. A wait for "idle" asks the service too
// (agentState: a promise of 'working', 'waiting', 'idle' or 'unknown', or null for a session it does not cover).

/** agentState answered by the test: each question is a promise it settles. */
function askedService() {
  const questions = [];
  const covered = new Set(['oc']);
  const agentState = (id) => {
    if (!covered.has(id)) return null;
    const question = Promise.withResolvers();
    questions.push({ id, ...question });
    return question.promise;
  };
  return { questions, covered, agentState };
}

const RECHECK_MS = 2000;

test('an OpenCode session is done for a wait only once its service agrees: a subagent at work, or an error, holds it', async () => {
  const service = askedService();
  const app = setup(service);
  app.open('oc', { busy: true });
  const wait = app.live.waitFor(['oc'], idle);
  assert.equal(service.questions.length, 0, 'nothing is asked while its terminal says it works');
  app.busy('oc', false);
  assert.equal(service.questions.length, 1);
  assert.equal(await settled(wait), false, 'not before the answer');
  service.questions[0].resolve('working'); // a subagent
  assert.equal(await settled(wait), false);
  assert.deepEqual([...app.timers.values()].map(timer => timer.ms).sort(), [RECHECK_MS, 60_000]);
  app.fireTimersOf(RECHECK_MS);
  assert.equal(service.questions.length, 2, 'asked again a while later');
  service.questions[1].resolve('unknown'); // the service did not answer: never idle
  assert.equal(await settled(wait), false);
  app.fireTimersOf(RECHECK_MS);
  service.questions[2].reject(new Error('no answer'));
  assert.equal(await settled(wait), false, 'a failed question is unknown');
  app.fireTimersOf(RECHECK_MS);
  service.questions[3].resolve('idle');
  assert.deepEqual(await wait, { done: [{ sessionId: 'oc', state: 'idle' }], pending: [], timedOut: false });
  assert.equal(app.timers.size, 0);
});

test('a question a subagent waits for ends a wait as waiting; no service at all leaves the terminal to say it', async () => {
  const service = askedService();
  const app = setup(service);
  app.open('oc');
  const wait = app.live.waitFor(['oc'], idle);
  service.questions[0].resolve('waiting');
  assert.deepEqual((await wait).done, [{ sessionId: 'oc', state: 'waiting' }]);
  const again = app.live.waitFor(['oc'], idle);
  service.questions[1].resolve(null);
  assert.deepEqual((await again).done, [{ sessionId: 'oc', state: 'idle' }]);
});

test("an answer from before the session's last event is not used", async () => {
  const service = askedService();
  const app = setup(service);
  app.open('oc');
  const wait = app.live.waitFor(['oc'], idle);
  app.busy('oc', true);
  app.busy('oc', false);
  service.questions[0].resolve('idle'); // asked before it worked again
  assert.equal(await settled(wait), false);
  assert.equal(service.questions.length, 2, 'asked again after its new turn');
  service.questions[1].resolve('idle');
  assert.deepEqual((await wait).done, [{ sessionId: 'oc', state: 'idle' }]);
});

test('at the end of the time, a session the service has not confirmed is pending, and nothing more is asked', async () => {
  const service = askedService();
  const app = setup(service);
  app.open('oc');
  app.open('claude');
  const wait = app.live.waitFor(['oc', 'claude'], { until: 'idle', seconds: 5 });
  assert.deepEqual((await wait).done, [{ sessionId: 'claude', state: 'idle' }], 'one the service does not cover is done as before');
  const alone = app.live.waitFor(['oc'], { until: 'idle', seconds: 5 });
  service.questions[1].resolve('working');
  await settled(alone);
  app.fireTimersOf(5000);
  assert.deepEqual(await alone, { done: [], pending: ['oc'], timedOut: true });
  assert.equal(service.questions.length, 2);
  assert.equal(app.timers.size, 0, 'its later question is not left behind');
  // Waiting for the exit asks nothing.
  const exit = app.live.waitFor(['oc'], { until: 'exited', seconds: 5 });
  app.exit('oc');
  assert.deepEqual((await exit).done, [{ sessionId: 'oc', state: 'exited' }]);
  assert.equal(service.questions.length, 2);
});

test('a session the service does not cover is done in the same turn as before', async () => {
  const service = askedService();
  const app = setup(service);
  app.open('claude');
  assert.equal(await settled(app.live.waitFor(['claude'], idle)), true);
  assert.deepEqual(service.questions, []);
});
