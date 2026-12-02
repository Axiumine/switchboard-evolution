// The web page of a repository, worked out from its remotes (repo-web-url.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { remoteWebUrl, repositoryWebUrl, folderWebUrl } = require('../repo-web-url');

const PAGE = 'https://github.com/acme/widgets';

test('the usual forms of a remote give the same page', () => {
  for (const url of [
    'https://github.com/acme/widgets',
    'https://github.com/acme/widgets.git',
    'https://github.com/acme/widgets/',
    'git@github.com:acme/widgets.git',
    'github.com:acme/widgets',
    'git@github.com:/acme/widgets.git',
    'ssh://git@github.com/acme/widgets.git',
    'ssh://git@github.com:22/acme/widgets.git',
    'git://github.com/acme/widgets.git',
    'git+ssh://git@github.com/acme/widgets.git',
    '  https://github.com/acme/widgets.git\n',
  ]) assert.equal(remoteWebUrl(url), PAGE, url);
});

test('the names ssh uses for a host lead to the host of its pages', () => {
  assert.equal(remoteWebUrl('git@github.com-work:acme/widgets.git'), PAGE);
  assert.equal(remoteWebUrl('ssh://git@ssh.github.com:443/acme/widgets.git'), PAGE);
  assert.equal(remoteWebUrl('ssh://git@altssh.gitlab.com:443/acme/widgets.git'), 'https://gitlab.com/acme/widgets');
  assert.equal(remoteWebUrl('git@altssh.bitbucket.org:acme/widgets.git'), 'https://bitbucket.org/acme/widgets');
});

test('other hosts keep their groups, their port and their protocol', () => {
  assert.equal(remoteWebUrl('git@gitlab.example.com:group/team/widgets.git'), 'https://gitlab.example.com/group/team/widgets');
  assert.equal(remoteWebUrl('http://git.example.com:3000/acme/widgets.git'), 'http://git.example.com:3000/acme/widgets');
  assert.equal(remoteWebUrl('https://forge/acme/widgets.git'), 'https://forge/acme/widgets');
  assert.equal(remoteWebUrl('ssh://git@git.example.com:2222/acme/widgets.git'), 'https://git.example.com/acme/widgets');
});

test('Azure DevOps remotes lead to the repository', () => {
  const page = 'https://dev.azure.com/acme/My%20Project/_git/widgets';
  assert.equal(remoteWebUrl('git@ssh.dev.azure.com:v3/acme/My%20Project/widgets'), page);
  assert.equal(remoteWebUrl('acme@vs-ssh.visualstudio.com:v3/acme/My%20Project/widgets'), page);
  assert.equal(remoteWebUrl('https://acme@dev.azure.com/acme/My%20Project/_git/widgets'), page);
  assert.equal(remoteWebUrl('git@ssh.dev.azure.com:acme/widgets'), null);
});

test('a user name, password or token never reaches the page', () => {
  assert.equal(remoteWebUrl('https://x-access-token:secret@github.com/acme/widgets.git'), PAGE);
  assert.equal(remoteWebUrl('https://someone@github.com/acme/widgets.git?token=secret#secret'), PAGE);
  assert.equal(remoteWebUrl('ssh://someone:secret@github.com/acme/widgets.git'), PAGE);
});

test('what has no page gives none', () => {
  for (const url of [
    '', null, undefined, 42,
    '/srv/git/widgets.git',
    '../widgets',
    './dir:with-colon',
    'file:///srv/git/widgets.git',
    'C:\\repos\\widgets',
    'C:/repos/widgets',
    'myalias:acme/widgets',
    'git@server.example.com:~/widgets.git',
    'https://github.com/',
    'git@github.com:../widgets',
    'ftp://example.com/acme/widgets.git',
    'javascript://example.com/%0Aalert(1)',
    'hg::https://example.com/acme/widgets',
  ]) assert.equal(remoteWebUrl(url), null, String(url));
});

test("origin's page comes first, then upstream's, then the first remote that has one", () => {
  const remote = (name, owner) => ({ name, url: `git@github.com:${owner}/widgets.git` });
  assert.equal(repositoryWebUrl([remote('fork', 'c'), remote('upstream', 'b'), remote('origin', 'a')]), 'https://github.com/a/widgets');
  assert.equal(repositoryWebUrl([remote('fork', 'c'), remote('upstream', 'b')]), 'https://github.com/b/widgets');
  assert.equal(repositoryWebUrl([{ name: 'origin', url: '/srv/git/widgets.git' }, remote('mirror', 'd')]), 'https://github.com/d/widgets');
  assert.equal(repositoryWebUrl([{ name: 'origin', url: null }]), null);
  assert.equal(repositoryWebUrl([]), null);
});

test('a folder gives the page of its repository, and none outside one', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-weburl-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const repo = path.join(base, 'repo');
  const inside = path.join(repo, 'src');
  const plain = path.join(base, 'plain');
  fs.mkdirSync(inside, { recursive: true });
  fs.mkdirSync(plain);
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  git('init');
  assert.deepEqual(await folderWebUrl(repo), { ok: true, url: null });
  git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  assert.deepEqual(await folderWebUrl(repo), { ok: true, url: PAGE });
  assert.deepEqual(await folderWebUrl(inside), { ok: true, url: PAGE });
  assert.deepEqual(await folderWebUrl(plain), { ok: true, url: null });
  assert.deepEqual(await folderWebUrl(path.join(base, 'gone')), { ok: true, url: null });
  assert.deepEqual(await folderWebUrl(''), { ok: true, url: null });
  assert.deepEqual(await folderWebUrl('repo'), { ok: true, url: null });
});
