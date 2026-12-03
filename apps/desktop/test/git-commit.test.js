const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const git = require('../git');
const gitActions = require('../git-actions');
const service = require('../git-graph-service');

const haveGit = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0;
const skip = !haveGit && 'git not installed';
// The hooks below are shell scripts with an executable bit.
const skipHooks = skip || (process.platform === 'win32' && 'POSIX hooks');

async function makeRepo({ commit = true } = {}) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-commit-'));
  await git.run(['init', '-q', '-b', 'main'], repo);
  await git.run(['config', 'user.email', 'test@example.com'], repo);
  await git.run(['config', 'user.name', 'Test'], repo);
  await git.run(['config', 'commit.gpgsign', 'false'], repo);
  // Hooks the machine may set globally must not run here.
  await git.run(['config', 'core.hooksPath', path.join(repo, '.git', 'hooks')], repo);
  if (commit) {
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    await git.run(['add', '-A'], repo);
    await git.run(['commit', '-q', '-m', 'init'], repo);
  }
  return repo;
}

const rm = (dir) => fs.rmSync(dir, { recursive: true, force: true });
const write = (repo, name, text) => fs.writeFileSync(path.join(repo, name), text);
const run = (repo, params) => gitActions.ACTIONS.commitStaged.run(repo, params, {});
const head = (repo) => git.run(['rev-parse', 'HEAD'], repo);
const message = (repo) => git.runRaw(['log', '-1', '--format=%B'], repo);

function hook(repo, name, script) {
  const file = path.join(repo, '.git', 'hooks', name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh\n${script}\n`);
  fs.chmodSync(file, 0o755);
}

test('commitStaged takes the staged files only, and the message as typed', { skip }, async () => {
  const repo = await makeRepo();
  try {
    write(repo, 'a.txt', 'a changed\n');
    write(repo, 'staged.txt', 'new\n');
    await git.run(['add', 'staged.txt'], repo);
    write(repo, 'staged.txt', 'new\nthen changed again\n');
    write(repo, 'untracked.txt', 'u\n');
    const typed = 'Add "staged" $(touch pwned) `id` — è\n\n# 12 is fixed; -a --amend\n  indented line\n';

    const result = await run(repo, { message: typed, expectedBranch: 'main' });

    assert.equal(result.hash, await head(repo));
    assert.equal(result.branch, 'main');
    assert.equal((await message(repo)).trimEnd(), typed.trimEnd());
    assert.equal(await git.run(['show', '--name-only', '--format=', 'HEAD'], repo), 'staged.txt');
    assert.equal(await git.runRaw(['show', 'HEAD:staged.txt'], repo), 'new\n', 'what was staged, not the later edit');
    const status = await git.runRaw(['status', '--porcelain'], repo);
    assert.deepEqual(status.split('\n').filter(Boolean).sort(), [' M a.txt', ' M staged.txt', '?? untracked.txt']);
    assert.equal(fs.existsSync(path.join(repo, 'pwned')), false);
  } finally { rm(repo); }
});

test('commitStaged makes the first commit of a repository', { skip }, async () => {
  const repo = await makeRepo({ commit: false });
  try {
    write(repo, 'a.txt', 'a\n');
    await git.run(['add', 'a.txt'], repo);
    const result = await run(repo, { message: 'first' });
    assert.equal(result.hash, await head(repo));
    assert.equal(result.branch, 'main');
  } finally { rm(repo); }
});

test('commitStaged commits on a detached HEAD and says it has no branch', { skip }, async () => {
  const repo = await makeRepo();
  try {
    await git.run(['checkout', '-q', '--detach'], repo);
    write(repo, 'b.txt', 'b\n');
    await git.run(['add', 'b.txt'], repo);
    const result = await run(repo, { message: 'detached work', expectedBranch: 'HEAD' });
    assert.equal(result.branch, null);
    assert.equal(result.hash, await head(repo));
    assert.equal(await git.run(['log', '-1', '--format=%s', 'main'], repo), 'init', 'main did not move');
  } finally { rm(repo); }
});

test('commitStaged refuses an empty message, and a repository with nothing staged', { skip }, async () => {
  const repo = await makeRepo();
  try {
    const before = await head(repo);
    write(repo, 'a.txt', 'changed, not staged\n');
    await assert.rejects(run(repo, { message: ' \n\t ' }), /message is required/);
    await assert.rejects(run(repo, {}), /message is required/);
    await assert.rejects(run(repo, { message: 'a\0b' }), /NUL/);
    await assert.rejects(run(repo, { message: 'nothing' }), /Nothing is staged/);
    assert.equal(await head(repo), before);
  } finally { rm(repo); }
});

test('commitStaged does not commit when the branch is no longer the one shown', { skip }, async () => {
  const repo = await makeRepo();
  try {
    const before = await head(repo);
    write(repo, 'b.txt', 'b\n');
    await git.run(['add', 'b.txt'], repo);
    await git.run(['switch', '-q', '-c', 'other'], repo);
    await assert.rejects(run(repo, { message: 'x', expectedBranch: 'main' }), /branch is now 'other'/);
    await git.run(['checkout', '-q', '--detach'], repo);
    await assert.rejects(run(repo, { message: 'x', expectedBranch: 'main' }), /HEAD is now detached/);
    assert.equal(await head(repo), before);
  } finally { rm(repo); }
});

test('a hook that fails stops the commit, and its output is the error', { skip: skipHooks }, async () => {
  const repo = await makeRepo();
  try {
    const before = await head(repo);
    write(repo, 'b.txt', 'b\n');
    await git.run(['add', 'b.txt'], repo);
    hook(repo, 'pre-commit', 'echo "lint: 2 problems"\necho "b.txt:1 too short" >&2\nexit 1');
    await assert.rejects(run(repo, { message: 'x' }), (err) => {
      assert.match(err.message, /lint: 2 problems/);
      assert.match(err.message, /b\.txt:1 too short/);
      return true;
    });
    assert.equal(await head(repo), before);
    assert.equal(await git.run(['diff', '--cached', '--name-only'], repo), 'b.txt', 'still staged');
  } finally { rm(repo); }
});

test('a hook that leaves a process running does not hold the commit back', { skip: skipHooks }, async () => {
  const repo = await makeRepo();
  try {
    write(repo, 'b.txt', 'b\n');
    await git.run(['add', 'b.txt'], repo);
    hook(repo, 'post-commit', 'sleep 20 &');
    const started = Date.now();
    const result = await run(repo, { message: 'x' });
    assert.equal(result.hash, await head(repo));
    assert.ok(Date.now() - started < 10_000);
  } finally { rm(repo); }
});

test('without a git identity the error is git\'s own', { skip }, async () => {
  const repo = await makeRepo();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-nohome-'));
  const names = ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_GLOBAL', 'EMAIL',
    'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL'];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  try {
    await git.run(['config', '--unset', 'user.name'], repo);
    await git.run(['config', '--unset', 'user.email'], repo);
    await git.run(['config', 'user.useConfigOnly', 'true'], repo);
    write(repo, 'b.txt', 'b\n');
    await git.run(['add', 'b.txt'], repo);
    for (const name of names) delete process.env[name];
    Object.assign(process.env, { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: '1' });
    await assert.rejects(run(repo, { message: 'x' }), /user\.(email|name)|useConfigOnly|auto-detection/);
  } finally {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    rm(repo);
    rm(home);
  }
});

test('runGitGraphAction gives a commit its own, longer time, and can stop it', { skip: skipHooks }, async () => {
  const repo = await makeRepo();
  service.init({ log: { info() {}, error() {} }, git, gitActions, actionTimeoutMs: 100, commitActionTimeoutMs: 20_000 });
  try {
    const before = await head(repo);
    write(repo, 'b.txt', 'b\n');
    await git.run(['add', 'b.txt'], repo);
    // Longer than the ordinary limit: the commit still goes through.
    hook(repo, 'pre-commit', 'sleep 0.5');
    const done = await service.runGitGraphAction(repo, 'commitStaged', { message: 'slow hook' });
    assert.equal(done.ok, true, done.error);
    assert.notEqual(done.hash, before);

    write(repo, 'c.txt', 'c\n');
    await git.run(['add', 'c.txt'], repo);
    hook(repo, 'pre-commit', 'sleep 5');
    const running = service.runGitGraphAction(repo, 'commitStaged', { message: 'stopped' });
    await new Promise((resolve) => setTimeout(resolve, 400));
    service.cancelGitGraphAction(repo, 'commitStaged');
    assert.match((await running).error, /"commitStaged" was cancelled$/);
    assert.equal(await head(repo), done.hash);
  } finally { rm(repo); }
});

test('the History counts the staged files, whatever else is changed', { skip }, async () => {
  const repo = await makeRepo();
  service.init({ log: { info() {}, error() {} }, git });
  try {
    write(repo, 'a.txt', 'changed\n');
    write(repo, 'u.txt', 'untracked\n');
    let graph = await service.getProjectGitGraph(repo, {});
    assert.equal(graph.uncommitted.stagedCount, 0);
    write(repo, 'b.txt', 'b\n');
    await git.run(['add', 'a.txt', 'b.txt'], repo);
    write(repo, 'b.txt', 'b again\n');
    graph = await service.getProjectGitGraph(repo, {});
    assert.equal(graph.uncommitted.stagedCount, 2);
    assert.equal(graph.uncommitted.changeCount, 3);
  } finally { rm(repo); }
});

test('staging in a linked worktree reaches the watch', { skip }, async () => {
  const repo = await makeRepo();
  const worktree = `${repo}-wt`;
  const events = [];
  service.init({
    log: { info() {}, error() {} }, git, send: (channel, ...args) => events.push({ channel, args }),
    repoWatchPollMs: 20, repoWatchDebounceMs: 15,
  });
  try {
    await git.run(['worktree', 'add', '-q', '-b', 'side', worktree], repo);
    write(worktree, 'w.txt', 'w\n');
    await service.ensureRepoWatch(worktree);
    await new Promise((resolve) => setTimeout(resolve, 150));
    events.length = 0;
    await git.run(['add', 'w.txt'], worktree);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.ok(events.some((e) => e.channel === 'git-graph-repo-changed' && e.args[0] === worktree && !e.args[1]));
  } finally {
    service.stopAllRepoWatches();
    rm(worktree);
    rm(repo);
  }
});
