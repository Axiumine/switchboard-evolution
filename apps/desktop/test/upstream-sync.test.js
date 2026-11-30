// scripts/upstream-sync.sh, run over small repositories of its own: it merges
// upstream only while upstream's LICENSE is the one this app was derived under
// (apps/desktop/LICENSE). The workflows that run it and that release the app
// are checked as text.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..', '..', '..');
const SCRIPT = path.join(REPO, 'scripts', 'upstream-sync.sh');
const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
};

/** An upstream and a repository with it merged into apps/desktop, as the real one, and one more commit upstream. */
function repositories(t, change) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'upstream-sync-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const write = (dir, file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  const commit = (dir, message) => { git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', message); };

  const upstream = path.join(root, 'upstream');
  fs.mkdirSync(upstream);
  git(upstream, 'init', '-q', '-b', 'main');
  write(upstream, 'LICENSE', 'MIT License\n\nCopyright (c) 2025 Doctly\n');
  write(upstream, 'main.js', 'one\n');
  commit(upstream, 'Start');

  const own = path.join(root, 'own');
  fs.mkdirSync(own);
  git(own, 'init', '-q', '-b', 'master');
  write(own, 'README.md', 'own\n');
  for (const file of ['LICENSE', 'main.js']) write(own, `apps/desktop/${file}`, fs.readFileSync(path.join(upstream, file), 'utf8'));
  commit(own, 'Monorepo');
  git(own, 'fetch', '-q', upstream, 'main:main');
  git(own, 'merge', '-q', '-s', 'ours', '--allow-unrelated-histories', '-m', 'Record upstream', 'main');

  write(upstream, 'main.js', 'two\n');
  change(upstream, write);
  commit(upstream, 'Change');

  const output = path.join(root, 'output');
  return {
    own, output, write, commit,
    git: (...args) => git(own, ...args),
    tip: git(upstream, 'rev-parse', 'HEAD'),
    sync: () => spawnSync('bash', [SCRIPT, '--url', upstream], { cwd: own, env: { ...ENV, GITHUB_OUTPUT: output }, encoding: 'utf8' }),
    app: file => fs.readFileSync(path.join(own, 'apps/desktop', file), 'utf8'),
  };
}

const NEW_LICENSE = 'Business Source License\n';

test('with the licence unchanged, upstream is merged and main moves to it', { skip: process.platform === 'win32' }, (t) => {
  const r = repositories(t, () => {});
  const run = r.sync();
  assert.equal(run.status, 0, run.stderr);
  assert.equal(r.app('main.js'), 'two\n');
  assert.equal(r.git('rev-parse', 'main'), r.tip);
  assert.match(fs.readFileSync(r.output, 'utf8'), /^status=merged$/m);
});

test('a licence that changed or is gone stops the sync before main moves or anything is merged', { skip: process.platform === 'win32' }, (t) => {
  const changes = {
    changed: (dir, write) => write(dir, 'LICENSE', NEW_LICENSE),
    gone: dir => fs.rmSync(path.join(dir, 'LICENSE')),
  };
  for (const [name, change] of Object.entries(changes)) {
    const r = repositories(t, change);
    const before = [r.git('rev-parse', 'HEAD'), r.git('rev-parse', 'main')];
    const run = r.sync();
    assert.equal(run.status, 3, `${name}: ${run.stderr}`);
    assert.match(run.stderr, /LICENSE/);
    assert.deepEqual([r.git('rev-parse', 'HEAD'), r.git('rev-parse', 'main')], before, name);
    assert.equal(r.git('status', '--porcelain'), '', name);
    const output = fs.readFileSync(r.output, 'utf8');
    assert.match(output, /^status=license-changed$/m);
    assert.match(output, new RegExp(`^upstream_sha=${r.tip}$`, 'm'));
  }
});

test('once the new licence is accepted into apps/desktop/LICENSE, the sync goes on', { skip: process.platform === 'win32' }, (t) => {
  const r = repositories(t, (dir, write) => write(dir, 'LICENSE', NEW_LICENSE));
  r.write(r.own, 'apps/desktop/LICENSE', NEW_LICENSE);
  r.commit(r.own, 'Accept the new licence');
  const run = r.sync();
  assert.equal(run.status, 0, run.stderr);
  assert.equal(r.app('LICENSE'), NEW_LICENSE);
  assert.equal(r.git('rev-parse', 'main'), r.tip);
});

test('the weekly sync opens an issue for a changed licence and leaves main where it is', () => {
  const workflow = fs.readFileSync(path.join(REPO, '.github/workflows/upstream-sync.yml'), 'utf8');
  assert.match(workflow, /if \[ "\$code" = 3 \]; then exit 0; fi/);
  assert.match(workflow, /- name: Move main to upstream\n\s+if: env\.UPSTREAM_REF == 'main' && steps\.merge\.outputs\.status != 'license-changed'/);
  assert.match(workflow, /if: steps\.merge\.outputs\.status == 'license-changed'/);
});

test('a release checks the licences in every app, and carries an SBOM for each system', () => {
  const workflow = fs.readFileSync(path.join(REPO, '.github/workflows/release.yml'), 'utf8');
  const step = workflow.slice(workflow.indexOf('- name: The licences are in the app'));
  for (const file of [
    'licenses/LICENSE.txt', 'licenses/SWITCHBOARD-DOCTLY.txt', 'licenses/THIRD-PARTY-NOTICES.txt',
    'licenses/electron/LICENSES.chromium.html', 'LICENSE.electron.txt', 'licenses/herdr-core/LICENSE',
  ]) assert.ok(step.includes(file), file);
  assert.match(workflow, /sbom\.cdx\.json/);
  assert.match(workflow, /apps\/desktop\/dist\/\*\.cdx\.json/);
});
