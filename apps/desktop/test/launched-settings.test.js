// The --settings of a Claude session that another session started
// (launched-settings.js): only the app's own hooks, and nothing without them.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { launchedClaudeSettings } = require('../launched-settings');

test('without hooks there is nothing to give', () => {
  for (const hooks of [undefined, null, {}, [], 'PreToolUse', 0]) assert.equal(launchedClaudeSettings(hooks), null, JSON.stringify(hooks));
});

test('with hooks, an object that holds only them', () => {
  const hooks = { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '/x/guard' }] }] };
  assert.deepEqual(launchedClaudeSettings(hooks), { hooks });
});

// --- The command guard (R86): its hook, and the rules file it reads ---

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { guardHooks, writeGuardRules, followGuardRules } = require('../launched-settings');
const { DEFAULT_RULES } = require('../agent-forbid');

const GUARD = path.join(__dirname, '..', 'agent-guard.js');
const onPosix = { skip: process.platform === 'win32' && 'it needs /bin/sh' };

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-rules-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** What the hook's command answers for a Bash command, run by the shell as Claude runs it. */
function ask(command, input) {
  const run = spawnSync('/bin/sh', ['-c', command], { input, encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
}
const bash = command => JSON.stringify({ tool_name: 'Bash', tool_input: { command } });

test("the guard's hook: Bash commands go to agent-guard.js, with this program as Node and the rules file", () => {
  const hooks = guardHooks('/Users/demo/data/session-mcp/forbid.txt', '/Applications/Demo.app/Contents/MacOS/Demo');
  assert.deepEqual(hooks, { PreToolUse: [{ matcher: 'Bash', hooks: [{
    type: 'command',
    command: `ELECTRON_RUN_AS_NODE=1 "/Applications/Demo.app/Contents/MacOS/Demo" "${GUARD}" "/Users/demo/data/session-mcp/forbid.txt"`,
  }] }] });
  assert.deepEqual(launchedClaudeSettings(hooks), { hooks });
});

test('the hook runs in the shell with any folder name, and holds what the rules hold', onPosix, (t) => {
  const dir = path.join(tempDir(t), 'Application Support', 'a "b" $HOME `x` \\ c');
  const file = path.join(dir, 'forbid.txt');
  writeGuardRules(file, 'example +command');
  // This test's own Node in place of the app; the variable makes no difference to it.
  const { command } = guardHooks(file, process.execPath).PreToolUse[0].hooks[0];
  const held = JSON.parse(ask(command, bash('example command')));
  assert.equal(held.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(held.hookSpecificOutput.permissionDecisionReason, 'Switchboard holds this command in sessions started by sessions: example +command');
  assert.equal(ask(command, bash('git reset --hard')), '', 'only the rules of the file');
  assert.equal(ask(command, JSON.stringify({ tool_name: 'Read' })), '');
});

test('the rules file holds the setting, or the built-in list when it is empty', (t) => {
  const dir = path.join(tempDir(t), 'session-mcp');
  const file = path.join(dir, 'forbid.txt');
  writeGuardRules(file, '');
  assert.equal(fs.readFileSync(file, 'utf8'), DEFAULT_RULES, 'the folder is made, and the built-in list written');
  for (const empty of [undefined, null, '  \n ']) {
    writeGuardRules(file, 'git +stash');
    writeGuardRules(file, empty);
    assert.equal(fs.readFileSync(file, 'utf8'), DEFAULT_RULES, JSON.stringify(empty));
  }
  writeGuardRules(file, '# mine\ngit +stash');
  assert.equal(fs.readFileSync(file, 'utf8'), '# mine\ngit +stash');
  assert.deepEqual(fs.readdirSync(dir), ['forbid.txt'], 'nothing else is left');
});

test('the rules file is replaced whole, and not written again when it already holds the rules', (t) => {
  const file = path.join(tempDir(t), 'forbid.txt');
  writeGuardRules(file, 'git +stash');
  const before = fs.statSync(file).ino;
  writeGuardRules(file, 'git +stash');
  assert.equal(fs.statSync(file).ino, before, 'the same file');
  writeGuardRules(file, 'git +clean');
  assert.notEqual(fs.statSync(file).ino, before, 'a new file under the name, never one half written');
  assert.equal(fs.readFileSync(file, 'utf8'), 'git +clean');
});

test('a change of the rules reaches a rules file already there, and makes none', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'forbid.txt');
  followGuardRules(file, 'git +stash');
  assert.deepEqual(fs.readdirSync(dir), [], 'no guarded session has started: nothing is written');
  writeGuardRules(file, 'git +stash');
  followGuardRules(file, 'git +clean');
  assert.equal(fs.readFileSync(file, 'utf8'), 'git +clean');
  followGuardRules(file, '');
  assert.equal(fs.readFileSync(file, 'utf8'), DEFAULT_RULES);
});
