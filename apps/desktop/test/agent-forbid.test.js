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

test('a line that is not a regular expression is left out, and the others still hold', () => {
  const parsed = parseRules('git +(stash\n![\ngit +clean\n!git +clean +-n');
  assert.equal(parsed.rules.length, 1);
  assert.equal(parsed.exceptions.length, 1);
  assert.equal(forbiddenBy('git clean -fd', parsed), 'git +clean');
  assert.equal(forbiddenBy('git clean -n', parsed), null);
  assert.equal(forbiddenBy('git stash', parsed), null);
});

test('remove every exception before returning the first matching rule', () => {
  const parsed = parseRules('# comment\n!git +stash +list\ngit +stash\nstash');
  assert.equal(forbiddenBy('git stash list && git stash list', parsed), null);
  assert.equal(forbiddenBy('git stash list && git stash', parsed), 'git +stash');
});
