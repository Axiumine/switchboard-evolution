const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function run(input, args = []) {
  const script = path.join(__dirname, '..', 'agent-guard.js');
  const result = spawnSync(process.execPath, [script, ...args], {
    input, encoding: 'utf8', env: { ELECTRON_RUN_AS_NODE: '1' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  return result.stdout;
}

const bash = command => JSON.stringify({ tool_name: 'Bash', tool_input: { command } });

test('denies a matching Bash command using the Claude hook response', () => {
  const { hookSpecificOutput } = JSON.parse(run(bash('git reset --hard')));
  assert.deepEqual(hookSpecificOutput, {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: 'Switchboard holds this command in sessions started by sessions: git +reset',
  });
});

test('ignores other tools, allowed commands, and malformed input', () => {
  for (const input of ['{"tool_name":"Read"}', 'not JSON', 'null', '{"tool_name":"Bash"}', bash('git status')]) {
    assert.equal(run(input), '');
  }
});

test('reads the supplied rules file in place of the defaults', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rules-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'forbid.txt');
  fs.writeFileSync(file, 'example +command');
  assert.equal(run(bash('git reset --hard'), [file]), '');
  assert.equal(JSON.parse(run(bash('example command'), [file])).hookSpecificOutput.permissionDecision, 'deny');
});

test('denies Bash without disclosing diagnostics when the rules cannot be loaded', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rules-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const invalid = path.join(dir, 'invalid.txt');
  fs.writeFileSync(invalid, '[');
  for (const file of [path.join(dir, 'missing.txt'), dir, invalid]) {
    const input = bash('git status');
    assert.deepEqual(JSON.parse(run(input, [file])), { hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: 'Switchboard could not load the command rules for this session.',
    } });
    assert.equal(run('invalid input', [file]), '');
  }
});
