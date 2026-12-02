// Who calls Switchboard's tools from an OpenCode session (opencode-caller.js):
// only the id OpenCode puts in each call's _meta says it, and every call is
// checked again. OpenCode's database and the app's sessions are fakes.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createOpencodeCaller, REFUSALS } = require('../opencode-caller');

const NOT_OURS = 'This session was not started by Switchboard, so it cannot use these tools.';
const NOT_OPEN = 'This session is not open in Switchboard. Open it there to use these tools.';
const TOOLS_OFF = "Switchboard's tools are turned off for this folder.";
const UNCHECKED = 'Switchboard could not check which session made this call. Try again.';
const APP = '/Users/demo/app';

const meta = id => ({ 'ai.opencode/sessionID': id });

/**
 * `parents` is OpenCode's parent_id column. `open` has the sessions open in the
 * app, by their current id: { projectPath, folders }.
 */
function world({ parents = {}, open = {}, off = new Set(), unreadable = false } = {}) {
  const asked = [];
  const caller = createOpencodeCaller({
    parentOf(id) {
      asked.push(id);
      if (unreadable) throw new Error('database is locked');
      return parents[id] ?? null;
    },
    folderOf: id => open[id]?.folders ?? [],
    liveSession: key => (open[key] ? { callerId: key, projectPath: open[key].projectPath } : null),
    enabledFor: folder => !off.has(folder),
  });
  return { caller, asked, open, off };
}

const session = (folders = [APP]) => ({ projectPath: APP, folders });

test('the refusals are the exact sentences', () => {
  assert.deepEqual(REFUSALS, { notOurs: NOT_OURS, notOpen: NOT_OPEN, toolsOff: TOOLS_OFF, unchecked: UNCHECKED });
});

test('two sessions in one folder are each themselves', () => {
  const { caller } = world({ open: { ses_a: session(), ses_b: session() } });
  caller.track('ses_a', 'ses_a');
  caller.track('ses_b', 'ses_b');
  assert.deepEqual(caller.callerOf(meta('ses_a'), APP), { ok: true, callerId: 'ses_a' });
  assert.deepEqual(caller.callerOf(meta('ses_b'), APP), { ok: true, callerId: 'ses_b' });
});

test('the caller comes only from _meta: forged arguments change nothing, and no id is refused', () => {
  const { caller } = world({ open: { ses_a: session(), ses_b: session() } });
  caller.track('ses_a', 'ses_a');
  caller.track('ses_b', 'ses_b');
  // What the model writes is in the arguments; the host passes only params._meta here.
  const params = { name: 'list_sessions', arguments: { _meta: meta('ses_b'), sessionID: 'ses_b' }, _meta: meta('ses_a') };
  assert.deepEqual(caller.callerOf(params._meta, APP), { ok: true, callerId: 'ses_a' });
  for (const missing of [undefined, null, {}, meta(''), meta(42), meta('ses_'), meta('ses_a/../b'), meta(' ses_a'), 'ses_a', []]) {
    assert.deepEqual(caller.callerOf(missing, APP), { ok: false, error: NOT_OURS }, JSON.stringify(missing));
  }
});

test('a subagent acts as its main session, and so does a subagent of a subagent', () => {
  const { caller } = world({ parents: { ses_child: 'ses_main', ses_grandchild: 'ses_child' }, open: { ses_main: session() } });
  caller.track('ses_main', 'ses_main');
  assert.deepEqual(caller.callerOf(meta('ses_child'), APP), { ok: true, callerId: 'ses_main' });
  assert.deepEqual(caller.callerOf(meta('ses_grandchild'), APP), { ok: true, callerId: 'ses_main' });
});

test('a loop, more than 10 levels, a missing row or a fork are not started by Switchboard', () => {
  const parents = { ses_x: 'ses_y', ses_y: 'ses_x', ses_fork: null };
  // ses_l0 is ours; ses_l10 is ten levels below it, ses_l11 eleven.
  for (let level = 1; level <= 11; level++) parents[`ses_l${level}`] = `ses_l${level - 1}`;
  const { caller, asked } = world({ parents, open: { ses_l0: session(), ses_main: session() } });
  caller.track('ses_l0', 'ses_l0');
  caller.track('ses_main', 'ses_main');
  assert.deepEqual(caller.callerOf(meta('ses_l10'), APP), { ok: true, callerId: 'ses_l0' }, 'ten levels');
  asked.length = 0;
  assert.deepEqual(caller.callerOf(meta('ses_l11'), APP), { ok: false, error: NOT_OURS }, 'eleven levels');
  assert.equal(asked.length, 10, 'it stops climbing');
  assert.deepEqual(caller.callerOf(meta('ses_x'), APP), { ok: false, error: NOT_OURS }, 'a loop');
  assert.deepEqual(caller.callerOf(meta('ses_gone'), APP), { ok: false, error: NOT_OURS }, 'a missing row');
  // A fork has no parent_id (only fork_session_id), so it is not one of ours.
  assert.deepEqual(caller.callerOf(meta('ses_fork'), APP), { ok: false, error: NOT_OURS }, 'a fork');
});

test('a database that cannot be read refuses, and says that it may pass', () => {
  const { caller } = world({ unreadable: true, open: { ses_main: session() } });
  caller.track('ses_main', 'ses_main');
  assert.deepEqual(caller.callerOf(meta('ses_child'), APP), { ok: false, error: UNCHECKED });
  assert.deepEqual(caller.callerOf(meta('ses_main'), APP), { ok: true, callerId: 'ses_main' }, 'a main session needs no database');
});

test('every call is checked again: the setting, the session, and the folder of the connection', () => {
  const { caller, open, off } = world({ open: { ses_a: session() } });
  caller.track('ses_a', 'ses_a');
  assert.equal(caller.callerOf(meta('ses_a'), APP).ok, true);
  off.add(APP);
  assert.deepEqual(caller.callerOf(meta('ses_a'), APP), { ok: false, error: TOOLS_OFF });
  off.delete(APP);
  assert.equal(caller.callerOf(meta('ses_a'), APP).ok, true);
  assert.deepEqual(caller.callerOf(meta('ses_a'), '/Users/demo/other'), { ok: false, error: NOT_OPEN }, "another folder's connection");
  delete open.ses_a;
  assert.deepEqual(caller.callerOf(meta('ses_a'), APP), { ok: false, error: NOT_OPEN }, 'closed');
});

test('with the tools turned off, a call through any connection hears that they are off', () => {
  // Turning them off lets the folder's connection go (opencode-tools.js): the folder no longer matches.
  const { caller, open, off } = world({ open: { ses_a: session([]) } });
  caller.track('ses_a', 'ses_a');
  off.add(APP);
  assert.deepEqual(caller.callerOf(meta('ses_a'), APP), { ok: false, error: TOOLS_OFF });
  assert.deepEqual(caller.callerOf(meta('ses_a'), '/Users/demo/other'), { ok: false, error: TOOLS_OFF });
  off.delete(APP);
  assert.deepEqual(caller.callerOf(meta('ses_a'), APP), { ok: false, error: NOT_OPEN }, 'on again, but not connected yet');
  open.ses_a.folders = [APP];
  assert.equal(caller.callerOf(meta('ses_a'), APP).ok, true);
});

test('while a session moves, both its folders may call; then only the new one', () => {
  const { caller, open } = world({ open: { ses_a: session([APP, '/Users/demo/app/sub']) } });
  caller.track('ses_a', 'ses_a');
  assert.equal(caller.callerOf(meta('ses_a'), APP).ok, true);
  assert.equal(caller.callerOf(meta('ses_a'), '/Users/demo/app/sub').ok, true);
  open.ses_a.folders = ['/Users/demo/app/sub'];
  assert.deepEqual(caller.callerOf(meta('ses_a'), APP), { ok: false, error: NOT_OPEN });
});

test('a call before the re-key is recognised, and one after it too', () => {
  // The window launched the session under a temporary key; OpenCode knows it by the id Switchboard chose.
  const { caller, open } = world({ open: { 'temp-key': session() } });
  caller.track('ses_chosen', 'temp-key');
  assert.deepEqual(caller.callerOf(meta('ses_chosen'), APP), { ok: true, callerId: 'temp-key' });
  // resolvePendingLaunches moves it to its real id.
  open.ses_chosen = open['temp-key'];
  delete open['temp-key'];
  caller.rekey('temp-key', 'ses_chosen');
  assert.deepEqual(caller.callerOf(meta('ses_chosen'), APP), { ok: true, callerId: 'ses_chosen' });
  caller.forget('ses_chosen');
  assert.deepEqual(caller.callerOf(meta('ses_chosen'), APP), { ok: false, error: NOT_OURS }, 'forgotten when it ends');
});
