// When a session gets the wake line of a squad's message (squad-delivery.js):
// typed into Claude's and Codex's terminal only while it is idle, waits for no
// one and has no draft of the user's; sent to OpenCode only through its
// service, never typed. The clock is fake.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createSquadDelivery } = require('../squad-delivery');

const LINE = 'switchboard: message 0007 from reviewer. Run the read_messages tool.';
const NEWER = 'switchboard: message 0008 from lead. Run the read_messages tool.';
const turn = () => new Promise((resolve) => { setImmediate(resolve); });

/** A delivery over sessions whose state a test sets, with a fake clock and an OpenCode service it scripts. */
function makeDelivery() {
  let clock = 0;
  const timers = new Set();
  const app = {
    states: new Map(),
    written: [],
    prompts: [],
    finds: [],
    idleChecks: [],
    // What the service answers, in order; then the last one again.
    confirm: [true], sends: ['sent'], found: ['found'],
    ids: 0,
  };
  const next = (list) => (list.length > 1 ? list.shift() : list[0]);
  app.delivery = createSquadDelivery({
    stateOf: id => app.states.get(id) ?? null,
    write: (id, data) => { app.written.push([id, data]); },
    confirmIdle: async (id) => { app.idleChecks.push(id); await turn(); return typeof app.confirm[0] === 'function' ? app.confirm[0](id) : next(app.confirm); },
    sendPrompt: async (id, line, messageId) => { app.prompts.push([id, line, messageId]); await turn(); return next(app.sends); },
    findPrompt: async (id, messageId) => { app.finds.push([id, messageId]); await turn(); return next(app.found); },
    newMessageId: () => `msg_${++app.ids}`,
    setTimer: (fn, ms) => { const timer = { at: clock + ms, fn }; timers.add(timer); return timer; },
    clearTimer: (timer) => { timers.delete(timer); },
  });
  /** A session's state now, and the event that says it changed. */
  app.set = (id, state) => {
    app.states.set(id, { live: true, busy: false, attention: false, exited: false, channel: 'terminal', ...app.states.get(id), ...state });
    app.delivery.onStateChange(id);
  };
  /** Let `ms` pass, running each timer in turn and what it starts. */
  app.wait = async (ms) => {
    const end = clock + ms;
    for (;;) {
      const due = [...timers].filter(timer => timer.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.delete(due);
      clock = due.at;
      due.fn();
      for (let i = 0; i < 10; i++) await turn();
    }
    clock = end;
    for (let i = 0; i < 10; i++) await turn();
  };
  app.typed = id => app.written.filter(([to]) => to === id).map(([, data]) => data);
  return app;
}

// --- Claude and Codex: the terminal ---

test('a busy session gets nothing; once idle, the line 1500 ms later and Enter 80 ms after it', async () => {
  const app = makeDelivery();
  app.set('s1', { busy: true });
  app.delivery.enqueue('s1', LINE);
  await app.wait(20_000);
  assert.deepEqual(app.written, []);
  app.set('s1', { busy: false });
  await app.wait(1499);
  assert.deepEqual(app.written, []);
  await app.wait(1);
  assert.deepEqual(app.written, [['s1', LINE]]);
  await app.wait(79);
  assert.deepEqual(app.typed('s1'), [LINE]);
  await app.wait(1);
  assert.deepEqual(app.typed('s1'), [LINE, '\r']);
});

test('a session that is idle already gets it 1500 ms after the message', async () => {
  const app = makeDelivery();
  app.set('s1', {});
  app.delivery.enqueue('s1', LINE);
  await app.wait(1499);
  assert.deepEqual(app.written, []);
  await app.wait(81);
  assert.deepEqual(app.typed('s1'), [LINE, '\r']);
});

test('a session that waits for the user gets nothing until it no longer does', async () => {
  const app = makeDelivery();
  app.set('s1', { attention: true });
  app.delivery.enqueue('s1', LINE);
  await app.wait(20_000);
  assert.deepEqual(app.written, []);
  // A question just after the idle title: the 1500 ms wait starts again.
  app.set('s1', { attention: false });
  await app.wait(1000);
  app.set('s1', { attention: true });
  await app.wait(5000);
  assert.deepEqual(app.written, []);
  app.set('s1', { attention: false });
  await app.wait(1580);
  assert.deepEqual(app.typed('s1'), [LINE, '\r']);
});

test("the user's draft holds it: text typed and not sent; Enter, Ctrl-C or Ctrl-U close it", async () => {
  for (const end of ['\r', '\x03', '\x15']) {
    const app = makeDelivery();
    app.set('s1', { busy: true });
    app.delivery.onUserInput('s1', 'ab');
    app.delivery.enqueue('s1', LINE);
    app.set('s1', { busy: false });
    await app.wait(20_000);
    assert.deepEqual(app.written, [], JSON.stringify(end));
    app.delivery.onUserInput('s1', `c${end}`);
    await app.wait(1580);
    assert.deepEqual(app.typed('s1'), [LINE, '\r'], JSON.stringify(end));
  }
});

test('keys that type nothing open no draft: arrows, the focus reports of a window, a paste\'s marks around nothing', async () => {
  const app = makeDelivery();
  app.set('s1', {});
  app.delivery.onUserInput('s1', '\x1b[A\x1b[B\x1bOA\x1b[I\x1b[O\x1b[200~\x1b[201~\x7f\t');
  app.delivery.enqueue('s1', LINE);
  await app.wait(1580);
  assert.deepEqual(app.typed('s1'), [LINE, '\r']);
  // A paste is text.
  const pasted = makeDelivery();
  pasted.set('s1', {});
  pasted.delivery.onUserInput('s1', '\x1b[200~some text\x1b[201~');
  pasted.delivery.enqueue('s1', LINE);
  await pasted.wait(20_000);
  assert.deepEqual(pasted.written, []);
});

test('no work within 8000 ms: one more time, then nothing until the session is next idle', async () => {
  const app = makeDelivery();
  app.set('s1', {});
  app.delivery.enqueue('s1', LINE);
  await app.wait(1580);
  assert.deepEqual(app.typed('s1'), [LINE, '\r']);
  // 8000 ms after the line was typed, at 1500 ms.
  await app.wait(7919);
  assert.equal(app.typed('s1').length, 2);
  await app.wait(81);
  assert.deepEqual(app.typed('s1'), [LINE, '\r', LINE, '\r']);
  await app.wait(60_000);
  assert.equal(app.typed('s1').length, 4, 'then nothing');
  // It worked for some other reason, and is idle again: the line, once more.
  app.set('s1', { busy: true });
  app.set('s1', { busy: false });
  await app.wait(1580);
  assert.deepEqual(app.typed('s1'), [LINE, '\r', LINE, '\r', LINE, '\r']);
});

test('once the session goes to work, the line was taken: nothing more, not even at its next idle', async () => {
  const app = makeDelivery();
  app.set('s1', {});
  app.delivery.enqueue('s1', LINE);
  await app.wait(1580);
  app.set('s1', { busy: true });
  await app.wait(20_000);
  app.set('s1', { busy: false });
  await app.wait(20_000);
  assert.deepEqual(app.typed('s1'), [LINE, '\r']);
});

test('a newer line takes the place of one not given yet', async () => {
  const app = makeDelivery();
  app.set('s1', { busy: true });
  app.delivery.enqueue('s1', LINE);
  app.delivery.enqueue('s1', NEWER);
  app.set('s1', { busy: false });
  await app.wait(1580);
  assert.deepEqual(app.typed('s1'), [NEWER, '\r']);
  app.set('s1', { busy: true });
  await app.wait(20_000);
  assert.deepEqual(app.typed('s1'), [NEWER, '\r']);
});

test('a session that is not open, or ends, gets nothing', async () => {
  const app = makeDelivery();
  app.delivery.enqueue('gone', LINE);
  app.set('s1', { busy: true });
  app.delivery.enqueue('s1', LINE);
  app.set('s1', { live: false, exited: true });
  app.set('s1', { live: true, exited: false, busy: false });
  await app.wait(20_000);
  assert.deepEqual(app.written, []);
});

test('a session that gets another id keeps its line, its draft and its wait', async () => {
  const app = makeDelivery();
  app.set('temp', { busy: true });
  app.delivery.onUserInput('temp', 'draft');
  app.delivery.enqueue('temp', LINE);
  app.states.set('real', app.states.get('temp'));
  app.states.delete('temp');
  app.delivery.rekey('temp', 'real');
  app.set('real', { busy: false });
  await app.wait(20_000);
  assert.deepEqual(app.written, [], 'the draft came along');
  app.delivery.onUserInput('real', '\r');
  await app.wait(1580);
  assert.deepEqual(app.written, [['real', LINE], ['real', '\r']]);
});

// --- OpenCode: its service, never its terminal ---

const OPENCODE = { channel: 'api' };

test('OpenCode: the line goes through the service once it says that the session is idle, and is never typed', async () => {
  const app = makeDelivery();
  app.set('oc', { ...OPENCODE, busy: true });
  app.delivery.enqueue('oc', LINE);
  await app.wait(20_000);
  assert.deepEqual([app.idleChecks, app.prompts], [[], []]);
  app.set('oc', { busy: false });
  await app.wait(1499);
  assert.deepEqual(app.idleChecks, []);
  await app.wait(1);
  assert.deepEqual(app.idleChecks, ['oc']);
  assert.deepEqual(app.prompts, [['oc', LINE, 'msg_1']]);
  // Sent: done, also at its next idle.
  app.set('oc', { busy: true });
  app.set('oc', { busy: false });
  await app.wait(20_000);
  assert.equal(app.prompts.length, 1);
  assert.deepEqual(app.written, []);
});

test("OpenCode: a draft does not hold it, since the service does not touch the user's text", async () => {
  const app = makeDelivery();
  app.set('oc', OPENCODE);
  app.delivery.onUserInput('oc', 'half a sentence');
  app.delivery.enqueue('oc', LINE);
  await app.wait(1500);
  assert.deepEqual(app.prompts, [['oc', LINE, 'msg_1']]);
  assert.deepEqual(app.written, []);
});

test('OpenCode: not sent when the service does not say idle, when the session waits for the user, or when its TUI is closed', async () => {
  const notIdle = makeDelivery();
  notIdle.confirm = [false];
  notIdle.set('oc', OPENCODE);
  notIdle.delivery.enqueue('oc', LINE);
  await notIdle.wait(20_000);
  assert.deepEqual([notIdle.idleChecks, notIdle.prompts], [['oc'], []]);

  const waiting = makeDelivery();
  waiting.set('oc', { ...OPENCODE, attention: true });
  waiting.delivery.enqueue('oc', LINE);
  await waiting.wait(20_000);
  assert.deepEqual([waiting.idleChecks, waiting.prompts], [[], []]);

  const closed = makeDelivery();
  closed.set('oc', { ...OPENCODE, live: false });
  closed.delivery.enqueue('oc', LINE);
  closed.set('oc', { live: true });
  await closed.wait(20_000);
  assert.deepEqual([closed.idleChecks, closed.prompts], [[], []]);
  for (const app of [notIdle, waiting, closed]) assert.deepEqual(app.written, []);
});

test('OpenCode: a question that comes while the service is asked holds the line', async () => {
  const app = makeDelivery();
  app.set('oc', OPENCODE);
  app.confirm = [() => {
    app.set('oc', { attention: true });
    return true;
  }];
  app.delivery.enqueue('oc', LINE);
  await app.wait(20_000);
  assert.deepEqual(app.prompts, []);
  assert.deepEqual(app.written, []);
});

test('OpenCode: after a lost answer the message is looked for, and sent again with the same id only when it is missing', async () => {
  for (const [found, expected] of [
    ['found', [['oc', LINE, 'msg_1']]],
    ['unknown', [['oc', LINE, 'msg_1']]],
    ['missing', [['oc', LINE, 'msg_1'], ['oc', LINE, 'msg_1']]],
  ]) {
    const app = makeDelivery();
    app.sends = ['unknown', 'sent'];
    app.found = [found];
    app.set('oc', OPENCODE);
    app.delivery.enqueue('oc', LINE);
    await app.wait(20_000);
    assert.deepEqual(app.finds, [['oc', 'msg_1']], found);
    assert.deepEqual(app.prompts, expected, found);
    assert.deepEqual(app.written, [], found);
  }
});

test('OpenCode: one whose answer was lost is looked for first at the next idle; one refused gets a new id', async () => {
  const lost = makeDelivery();
  lost.sends = ['unknown', 'sent'];
  lost.found = ['unknown', 'missing'];
  lost.set('oc', OPENCODE);
  lost.delivery.enqueue('oc', LINE);
  await lost.wait(20_000);
  assert.deepEqual(lost.prompts, [['oc', LINE, 'msg_1']]);
  lost.set('oc', { busy: true });
  lost.set('oc', { busy: false });
  await lost.wait(20_000);
  assert.deepEqual(lost.finds, [['oc', 'msg_1'], ['oc', 'msg_1']]);
  assert.deepEqual(lost.prompts, [['oc', LINE, 'msg_1'], ['oc', LINE, 'msg_1']]);

  const refused = makeDelivery();
  refused.sends = ['failed', 'sent'];
  refused.set('oc', OPENCODE);
  refused.delivery.enqueue('oc', LINE);
  await refused.wait(20_000);
  assert.deepEqual(refused.prompts, [['oc', LINE, 'msg_1']], 'not again before its next idle');
  refused.set('oc', { busy: true });
  refused.set('oc', { busy: false });
  await refused.wait(20_000);
  assert.deepEqual(refused.finds, []);
  assert.deepEqual(refused.prompts, [['oc', LINE, 'msg_1'], ['oc', LINE, 'msg_2']]);
  for (const app of [lost, refused]) assert.deepEqual(app.written, []);
});
