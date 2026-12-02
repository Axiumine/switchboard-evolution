// repo-scan.js: the repositories inside the New project dialog's first folder,
// over real git repositories in a temporary folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const { findRepositories } = require('../repo-scan');

const haveGit = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0;
const skip = haveGit ? false : 'git is not installed';

const git = (cwd, ...args) => execFileSync('git', [
  '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'protocol.file.allow=always',
  '-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...args,
], { cwd, stdio: 'pipe' });

function tmp(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-scan-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function repo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  git(dir, 'commit', '-qm', 'start', '--allow-empty');
  return dir;
}

const listed = (result) => result.repos.map(r => [r.rel, r.kind]);

test('repositories are found at any depth, and the folder itself is not one of them', { skip }, async (t) => {
  const root = tmp(t);
  repo(root);
  repo(path.join(root, 'tools', 'cli'));
  const deep = repo(path.join(root, 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'deep'));
  repo(path.join(deep, 'inner'));
  const result = await findRepositories(root);
  assert.equal(result.ok, true);
  assert.equal(result.limited, false);
  assert.deepEqual(listed(result), [
    ['a/b/c/d/e/f/g/deep', 'clone'],
    ['a/b/c/d/e/f/g/deep/inner', 'clone'],
    ['tools/cli', 'clone'],
  ]);
  assert.equal(result.repos[2].path, path.join(root, 'tools', 'cli'));
});

test('dependency, build and cache folders are not searched', { skip }, async (t) => {
  const root = tmp(t);
  for (const dir of ['node_modules/pkg', 'vendor/dep', 'build/_deps/x', 'target/y', '.cache/z', '.hidden', 'venv/lib', 'Cache/w']) {
    repo(path.join(root, ...dir.split('/')));
  }
  for (const [dir, marker] of [['tagged', 'CACHEDIR.TAG'], ['python-env', 'pyvenv.cfg']]) {
    repo(path.join(root, dir, 'src'));
    fs.writeFileSync(path.join(root, dir, marker), '');
  }
  repo(path.join(root, 'kept'));
  assert.deepEqual(listed(await findRepositories(root)), [['kept', 'clone']]);
});

test('submodules are found wherever .gitmodules puts them, nested ones too', { skip }, async (t) => {
  const base = tmp(t);
  const inner = repo(path.join(base, 'inner-source'));
  const lib = repo(path.join(base, 'lib-source'));
  git(lib, 'submodule', 'add', '-q', inner, 'deps/inner');
  git(lib, 'commit', '-qm', 'inner');
  const root = repo(path.join(base, 'app'));
  git(root, 'submodule', 'add', '-q', lib, 'vendor/shared lib');
  git(root, 'submodule', 'add', '-q', inner, '.config/inner');
  git(root, 'submodule', 'update', '-q', '--init', '--recursive');
  // Beside the submodule, in the skipped folder: still not searched.
  repo(path.join(root, 'vendor', 'other-dependency'));
  assert.deepEqual(listed(await findRepositories(root)), [
    ['.config/inner', 'submodule'],
    ['vendor/shared lib', 'submodule'],
    ['vendor/shared lib/deps/inner', 'submodule'],
  ]);
});

test('worktrees of the folder or of a repository inside it are left out; other checkouts are listed', { skip }, async (t) => {
  const base = tmp(t);
  const outside = repo(path.join(base, 'outside'));
  const root = repo(path.join(base, 'app'));
  const lib = repo(path.join(root, 'lib'));
  git(root, 'worktree', 'add', '-q', path.join(root, 'trees', 'app-feature'), '-b', 'app-feature');
  git(lib, 'worktree', 'add', '-q', path.join(root, 'trees', 'lib-feature'), '-b', 'lib-feature');
  git(outside, 'worktree', 'add', '-q', path.join(root, 'trees', 'outside-feature'), '-b', 'outside-feature');
  assert.deepEqual(listed(await findRepositories(root)), [
    ['lib', 'clone'],
    ['trees/outside-feature', 'checkout'],
  ]);
});

test('a plain folder lists its repositories, without their worktrees beside them', { skip }, async (t) => {
  const root = tmp(t);
  const app = repo(path.join(root, 'app'));
  git(app, 'worktree', 'add', '-q', path.join(root, 'app-worktrees', 'feature'), '-b', 'feature');
  assert.deepEqual(listed(await findRepositories(root)), [['app', 'clone']]);
});

test('a .git that leads nowhere is not a repository, and links are not followed', { skip }, async (t) => {
  const base = tmp(t);
  const root = path.join(base, 'folder');
  fs.mkdirSync(path.join(root, 'empty', '.git'), { recursive: true });
  fs.mkdirSync(path.join(root, 'gone'));
  fs.writeFileSync(path.join(root, 'gone', '.git'), 'gitdir: ../nowhere\n');
  repo(path.join(base, 'elsewhere'));
  fs.symlinkSync(path.join(base, 'elsewhere'), path.join(root, 'link'), 'junction');
  assert.deepEqual(listed(await findRepositories(root)), []);
});

test('a walk that reaches a limit says it stopped early', { skip }, async (t) => {
  const root = tmp(t);
  for (const name of ['one', 'two', 'three']) repo(path.join(root, name));
  const few = await findRepositories(root, { maxRepos: 2 });
  assert.equal(few.limited, true);
  assert.equal(few.repos.length, 2);
  const shallow = await findRepositories(root, { maxDirs: 1 });
  assert.deepEqual(shallow, { ok: true, repos: [], limited: true });
});

test('a folder that never answers ends the walk at the deadline', async (t) => {
  const dir = tmp(t);
  t.mock.method(fs.promises, 'readdir', () => new Promise(() => {}));
  const started = Date.now();
  const res = await findRepositories(dir, { timeMs: 50 });
  assert.deepEqual(res, { ok: true, repos: [], limited: true });
  assert.ok(Date.now() - started < 2000);
});

test('a relative or missing folder', async () => {
  assert.equal((await findRepositories('relative')).ok, false);
  assert.deepEqual(await findRepositories(path.join(os.tmpdir(), 'switchboard-scan-not-there')), { ok: true, repos: [], limited: false });
});
