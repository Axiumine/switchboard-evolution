const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_RULES, parseRules, forbiddenBy } = require('../agent-forbid');

test('default rules hold commands that affect shared work', () => {
  const parsed = parseRules(DEFAULT_RULES);
  for (const command of ['git add -A', 'git add .', 'git commit -am x', 'git stash', 'git reset --hard',
    'git pull', 'git push --force', 'git push origin +main', 'prettier --write .', 'git -C "some dir" --no-pager pull']) {
    assert.equal(typeof forbiddenBy(command, parsed), 'string', command);
  }
  for (const command of ['git add src/a.js', 'git commit -m x -- src/a.js', 'git push',
    'git checkout -b feat/x', 'prettier --check .']) {
    assert.equal(forbiddenBy(command, parsed), null, command);
  }
});

test('remove every exception before returning the first matching rule', () => {
  const parsed = parseRules('# comment\n!git +stash +list\ngit +stash\nstash');
  assert.equal(forbiddenBy('git stash list && git stash list', parsed), null);
  assert.equal(forbiddenBy('git stash list && git stash', parsed), 'git +stash');
});
