const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// wireSessionPty from main.js, run against a fake PTY: what each CLI's output
// makes Switchboard announce.
const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
const source = main.slice(main.indexOf('function wireSessionPty('), main.indexOf('/** A session\'s PTY: in herdr-core'));

function wire(harnessId, more = {}) {
  const events = [];
  let onData = null;
  const session = {
    pty: { onData: fn => { onData = fn; }, onExit() {} },
    outputBuffer: [], outputBufferSize: 0, runtime: harnessId, ...more,
  };
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const context = vm.createContext({
    ...require('../cli-state'),
    progressBusyState: require('../harnesses').progressBusyState,
    emit: (channel, ...args) => { if (channel !== 'terminal-data') events.push([channel, ...args]); },
    log: quiet,
    getCachedSession: () => null,
    notifyRendererProjectsChanged() {},
    terminalFanout: { feed() {} },
    MAX_BUFFER_SIZE: 1 << 20,
    activeSessions: new Map(),
  });
  vm.runInContext(source, context);
  context.wireSessionPty('s1', session, require('../harnesses').getHarness(harnessId));
  return { feed: data => onData(data), events, session };
}

const osc7501 = fields => `\x1b]7501;${fields}\x1b\\`;
const b64 = text => Buffer.from(text).toString('base64');

// OpenCode's TUI sends a record for each session it has open (its tabs share the folder), and one with no id that
// sums them up: only this session's own records, and the summary's idle, may move its state (design 5c).
test("OpenCode: another session's records do not change this one, its own do", () => {
  const { feed, events, session } = wire('opencode', { opencode: { openCodeId: 'ses_a' } });
  feed(osc7501('state=idle:app=opencode') + '\x1b]0;OpenCode\x07');
  assert.deepEqual(events, []);

  // Another tab works, then waits for a permission: the summary says so, and B's own record.
  feed(osc7501(`state=working:app=opencode:title=${b64('Other')}`) + osc7501(`state=working:id=ses_b:app=opencode:title=${b64('Other')}`));
  feed(osc7501(`state=blocked:kind=permission:app=opencode:msg=${b64('Permission needs input')}`)
    + osc7501(`state=blocked:id=ses_b:kind=permission:app=opencode:msg=${b64('Permission needs input')}`));
  assert.deepEqual(events.splice(0), [], 'A stays as it was');
  assert.equal(session._needsAttention, undefined);

  // A's own: work, a question, work again, and its end.
  feed(osc7501(`state=working:id=ses_a:app=opencode:title=${b64('New session')}`));
  assert.deepEqual(events.splice(0), [['cli-busy-state', 's1', true]]);
  const title = b64('A title long enough that the message lands well past the first hundred and twenty characters');
  feed(osc7501(`state=blocked:id=ses_a:kind=question:app=opencode:title=${title}:msg=${b64('Input needs response')}`));
  assert.deepEqual(events.splice(0), [
    ['terminal-notification', 's1', 'Input needs response', 'attention'],
    ['cli-busy-state', 's1', false],
  ]);
  assert.equal(session._needsAttention, true);
  feed(osc7501('state=working:id=ses_a:app=opencode'));
  feed(osc7501('state=clear:id=ses_a'));
  assert.deepEqual(events.splice(0), [['cli-busy-state', 's1', true], ['cli-busy-state', 's1', false]]);
  assert.equal(session._needsAttention, false);

  // B's end says nothing about A; the summary's idle says that nothing works.
  feed(osc7501('state=working:id=ses_a:app=opencode') + osc7501('state=clear:id=ses_b'));
  assert.deepEqual(events.splice(0), [['cli-busy-state', 's1', true]]);
  feed(osc7501('state=idle:app=opencode'));
  assert.deepEqual(events.splice(0), [['cli-busy-state', 's1', false]]);
});

test('OpenCode: a new session is known by the id it was started on, before and after its row is there', () => {
  // Before the app has its own record of it: the id the launch chose.
  const launched = wire('opencode', { pendingLaunch: { tag: 'ses_new' } });
  launched.feed(osc7501('state=working:id=ses_other:app=opencode') + osc7501('state=working:app=opencode'));
  assert.deepEqual(launched.events, []);
  launched.feed(osc7501('state=working:id=ses_new:app=opencode'));
  assert.deepEqual(launched.events.splice(0), [['cli-busy-state', 's1', true]]);
  // Re-keyed onto it: its real id is that one.
  const rekeyed = wire('opencode', { realSessionId: 'ses_new' });
  rekeyed.feed(osc7501('state=working:id=ses_new:app=opencode'));
  assert.deepEqual(rekeyed.events, [['cli-busy-state', 'ses_new', true]]);
});

test('OpenCode: a record that comes before the id is known gives no state, and the records count once it is', () => {
  // A session the app knows only by a temporary id: no record can be its own yet.
  const { feed, events, session } = wire('opencode', { opencode: { openCodeId: null } });
  feed(osc7501('state=working:id=ses_a:app=opencode') + osc7501('state=working:app=opencode'));
  feed(osc7501('state=blocked:kind=permission:app=opencode'));
  assert.deepEqual(events.splice(0), []);
  session.opencode.openCodeId = 'ses_a';
  feed(osc7501('state=working:id=ses_a:app=opencode'));
  assert.deepEqual(events.splice(0), [['cli-busy-state', 's1', true]]);
});

test('OpenCode: an id it writes as a hash is still this session\'s', () => {
  const long = `ses_${'x'.repeat(40)}`;
  const hashed = `ses_${require('node:crypto').createHash('sha256').update(long).digest('hex').slice(0, 16)}`;
  const { feed, events } = wire('opencode', { opencode: { openCodeId: long } });
  feed(osc7501(`state=working:id=${long.slice(0, 32)}:app=opencode`));
  assert.deepEqual(events.splice(0), []);
  feed(osc7501(`state=working:id=${hashed}:app=opencode`));
  assert.deepEqual(events.splice(0), [['cli-busy-state', 's1', true]]);
});

test('OpenCode: a session\'s own record does not override the TUI\'s', () => {
  const { feed, events } = wire('opencode');
  feed(osc7501('state=working:id=ses_other:app=opencode'));
  assert.deepEqual(events, []);
});

test('OpenCode: its "OC | <title>" names the session before it is indexed', () => {
  const { feed, session } = wire('opencode');
  feed('\x1b]0;OC | Fix the login\x07');
  assert.equal(session._cliTitle, 'Fix the login');
});

test('Claude: spinner and idle titles still drive busy as before', () => {
  const { feed, events, session } = wire('claude');
  feed('\x1b]0;⠹ Working\x07');
  feed('\x1b]0;⠼ Working\x07');
  feed('\x1b]0;✳ Done\x07');
  assert.deepEqual(events, [['cli-busy-state', 's1', true], ['cli-busy-state', 's1', false]]);
  assert.equal(session._oscIdle, true);
});

test('Claude: progress reports still raise and end a turn', () => {
  const { feed, events } = wire('claude');
  feed('\x1b]9;4;3;\x07');
  feed('\x1b]9;4;0;\x07');
  assert.deepEqual(events, [['cli-busy-state', 's1', true], ['cli-busy-state', 's1', false]]);
});

test('Codex: an "Action Required" title asks for attention once and ends busy', () => {
  const { feed, events } = wire('codex');
  feed('\x1b]0;⠋ my-project\x07');
  feed('\x1b]0;[ ! ] Action Required my-project\x07');
  feed('\x1b]0;[ ! ] Action Required my-project\x07');
  assert.deepEqual(events, [
    ['cli-busy-state', 's1', true],
    ['terminal-notification', 's1', '[ ! ] Action Required my-project', 'attention'],
    ['cli-busy-state', 's1', false],
  ]);
});

test('OpenCode: a status record split across two chunks still counts, once', () => {
  // OpenCode sends a record only when it changes, so a lost one is not repeated.
  const record = osc7501('state=working:id=ses_a:app=opencode');
  for (const cut of [5, 12, 30, record.length - 1, 3]) {
    const { feed, events } = wire('opencode', { opencode: { openCodeId: 'ses_a' } });
    feed('output ' + record.slice(0, cut));
    feed(record.slice(cut) + ' more output');
    assert.deepEqual(events, [['cli-busy-state', 's1', true]], `cut at ${cut}`);
  }
});

test('OpenCode: a record in one chunk is not read twice with the next one', () => {
  const { feed, events } = wire('opencode', { opencode: { openCodeId: 'ses_a' } });
  feed(osc7501('state=working:id=ses_a:app=opencode'));
  feed(osc7501('state=idle:app=opencode') + osc7501('state=working:id=ses_a:app=opencode').slice(0, 9));
  feed(osc7501('state=working:id=ses_a:app=opencode').slice(9));
  assert.deepEqual(events, [['cli-busy-state', 's1', true], ['cli-busy-state', 's1', false], ['cli-busy-state', 's1', true]]);
});
