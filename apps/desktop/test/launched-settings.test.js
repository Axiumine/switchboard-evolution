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
