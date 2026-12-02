// cbm-locator.js: which codebase-memory-mcp the app runs, and the download
// when there is none. Fake binaries in throwaway folders; the download runs a
// real tar over an archive made here, served by a fake fetch.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const cbm = require('../cbm-locator');

function tmp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeBin(dir, name = 'codebase-memory-mcp') {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, '#!/bin/sh\n');
  fs.chmodSync(file, 0o755);
  return file;
}

test('versions are compared part by part', () => {
  assert.deepEqual(cbm.parseVersion('codebase-memory-mcp 0.12.1\n'), [0, 12, 1]);
  assert.equal(cbm.parseVersion('no version'), null);
  assert.equal(cbm.versionAtLeast([0, 12, 1]), true);
  assert.equal(cbm.versionAtLeast([0, 13, 0]), true);
  assert.equal(cbm.versionAtLeast([0, 11, 9]), false);
  assert.equal(cbm.versionAtLeast(null), false);
  assert.equal(cbm.isNewerVersion('0.12.2', '0.12.1'), true);
  assert.equal(cbm.isNewerVersion('0.12.1', '0.12.1'), false);
  assert.equal(cbm.isNewerVersion('1.0.0', '0.99.99'), true);
});

test('the server the agents registered is read from the user-wide mcpServers', (t) => {
  const dir = tmp(t, 'cbm-cfg-');
  const configPath = path.join(dir, '.claude.json');
  fs.writeFileSync(configPath, JSON.stringify({ mcpServers: { other: { command: '/x/other' }, 'codebase-memory-mcp': { command: '/opt/tools/codebase-memory-mcp', args: ['--tool-profile=scout'] } } }));
  assert.deepEqual(cbm.registeredServer({ configPath }), { name: 'codebase-memory-mcp', command: '/opt/tools/codebase-memory-mcp', args: ['--tool-profile=scout'] });

  fs.writeFileSync(configPath, JSON.stringify({ mcpServers: { graph: { command: '/somewhere/codebase-memory-mcp' } } }));
  assert.equal(cbm.registeredServer({ configPath }).name, 'graph', 'found by the binary name under another server name');

  fs.writeFileSync(configPath, '{ not json');
  assert.equal(cbm.registeredServer({ configPath }), null);
  assert.equal(cbm.registeredServer({ configPath: path.join(dir, 'missing.json') }), null);
});

/**
 * A temporary home and project for OpenCode's configuration. `readFile` reads
 * only inside it: every other path (the folders above the project, up to the
 * root, the system's folder) is missing, and is never read on this computer.
 */
function opencodeWorld(t) {
  const root = fs.realpathSync(tmp(t, 'cbm-oc-'));
  const at = (...parts) => path.join(root, ...parts);
  fs.mkdirSync(at('home', '.config', 'opencode'), { recursive: true });
  fs.mkdirSync(at('work', 'app', 'sub'), { recursive: true });
  const read = [];
  const readFile = (file, encoding) => {
    read.push(file);
    if (!file.startsWith(root + path.sep)) throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
    return fs.readFileSync(file, encoding);
  };
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const base = { env: {}, home: at('home'), readFile, platform: 'linux' };
  /** Every file and folder under the root, with its time: nothing may be written. */
  const snapshot = () => {
    const out = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        out.push(`${full} ${fs.lstatSync(full).mtimeMs}`);
        if (entry.isDirectory()) walk(full);
      }
    };
    walk(root);
    return out.sort();
  };
  return { root, at, read, readFile, write, base, snapshot };
}

test("finds CBM in OpenCode's configuration: both forms, JSON with comments, another name with CBM's command, the project's, and one turned off", (t) => {
  const w = opencodeWorld(t);
  const global = w.at('home', '.config', 'opencode', 'opencode.json');
  const server = { type: 'local', command: ['/opt/tools/codebase-memory-mcp', '--tool-profile=scout'] };
  const registered = (extra = {}) => cbm.opencodeRegistered({ ...w.base, ...extra });

  // OpenCode 1.x keeps servers under mcp.<name>, 2.x under mcp.servers.<name>.
  w.write(global, { mcp: { 'codebase-memory-mcp': server } });
  assert.equal(registered(), true, '1.x');
  w.write(global, { mcp: { servers: { 'codebase-memory-mcp': server } } });
  assert.equal(registered(), true, '2.x');
  fs.rmSync(global);
  w.write(w.at('home', '.config', 'opencode', 'opencode.jsonc'), `{
    // The user's notes
    "mcp": { "servers": { "codebase-memory-mcp": { "type": "local", "command": ["/opt/tools/codebase-memory-mcp"], }, }, },
  }`);
  assert.equal(registered(), true, 'JSON with comments and trailing commas');
  fs.rmSync(w.at('home', '.config', 'opencode', 'opencode.jsonc'));

  // Another name, with a command that runs CBM.
  w.write(global, { mcp: { servers: { graph: { type: 'local', command: ['/somewhere/codebase-memory-mcp'] } } } });
  assert.equal(registered(), true, "another name with CBM's binary");
  w.write(global, { mcp: { graph: { type: 'local', command: ['/usr/bin/env', 'codebase-memory-mcp', '--tool-profile=analysis'] } } });
  assert.equal(registered(), true, "another name that starts CBM's binary through env");
  w.write(global, { mcp: { graph: { type: 'local', command: ['C:\\Tools\\codebase-memory-mcp.exe'] } } });
  assert.equal(registered(), true, "CBM's binary on Windows");

  // Turned off by the user: it counts, and is never turned on again.
  w.write(global, { mcp: { servers: { 'codebase-memory-mcp': { ...server, enabled: false } } } });
  assert.equal(registered(), true, 'a server the user turned off');
  w.write(global, { mcp: { 'codebase-memory-mcp': { enabled: false } } });
  assert.equal(registered(), true, 'an entry that only turns it off');
  fs.rmSync(global);

  // The project's configuration, only with a folder: in it, in its .opencode, or in a folder above it.
  const folder = w.at('work', 'app', 'sub');
  for (const file of [
    w.at('work', 'app', 'sub', 'opencode.json'),
    w.at('work', 'app', 'sub', '.opencode', 'opencode.jsonc'),
    w.at('work', 'app', 'opencode.jsonc'),
    w.at('work', '.opencode', 'opencode.json'),
  ]) {
    w.write(file, { mcp: { servers: { 'codebase-memory-mcp': server } } });
    assert.equal(registered({ folder }), true, file);
    assert.equal(registered(), false, `${file}: not without the folder`);
    fs.rmSync(file);
  }
  assert.equal(registered({ folder }), false);

  // Where OpenCode is told to look.
  const xdg = w.at('xdg');
  w.write(path.join(xdg, 'opencode', 'opencode.json'), { mcp: { 'codebase-memory-mcp': server } });
  assert.equal(registered({ env: { XDG_CONFIG_HOME: xdg } }), true, 'XDG_CONFIG_HOME');
  assert.equal(registered(), false, 'not without it');
  assert.equal(registered({ env: { OPENCODE_CONFIG_DIR: path.join(xdg, 'opencode') } }), true, 'OPENCODE_CONFIG_DIR');
  assert.equal(registered({ env: { OPENCODE_CONFIG: path.join(xdg, 'opencode', 'opencode.json') } }), true, 'OPENCODE_CONFIG');
  assert.equal(registered({ env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ mcp: { 'codebase-memory-mcp': server } }) } }), true, 'OPENCODE_CONFIG_CONTENT');

  // The app's environment may not be the one OpenCode runs with (R84): with OPENCODE_CONFIG_DIR, the usual folder is read too.
  const other = w.at('other-config');
  fs.mkdirSync(other);
  assert.equal(registered({ env: { OPENCODE_CONFIG_DIR: other, XDG_CONFIG_HOME: xdg } }), true, 'OPENCODE_CONFIG_DIR, and CBM under XDG_CONFIG_HOME');
  fs.rmSync(path.join(xdg, 'opencode', 'opencode.json'));
  w.write(w.at('home', '.config', 'opencode', 'opencode.json'), { mcp: { servers: { 'codebase-memory-mcp': server } } });
  assert.equal(registered({ env: { OPENCODE_CONFIG_DIR: other } }), true, 'OPENCODE_CONFIG_DIR, and CBM under ~/.config');
  assert.equal(registered({ env: { OPENCODE_CONFIG_DIR: 'relative' } }), true, 'a relative OPENCODE_CONFIG_DIR');
});

test("finds nothing without CBM: no file, a file that cannot be read or is not JSON, another server; and it writes nothing", (t) => {
  const w = opencodeWorld(t);
  /** Its answer, and nothing under the root was made or changed meanwhile. */
  const registered = (extra = {}) => {
    const before = w.snapshot();
    const found = cbm.opencodeRegistered({ ...w.base, folder: w.at('work', 'app'), ...extra });
    assert.deepEqual(w.snapshot(), before, 'nothing is written');
    return found;
  };
  const global = w.at('home', '.config', 'opencode', 'opencode.json');
  const project = w.at('work', 'app', 'opencode.json');
  assert.equal(registered(), false, 'no file');
  fs.mkdirSync(global);
  assert.equal(registered(), false, 'a folder where the file would be');
  fs.rmdirSync(global);
  for (const text of ['{ not json', '[]', 'null', '{"mcp": []}', '{"mcp": {"servers": null}}']) {
    w.write(project, text);
    assert.equal(registered(), false, text);
  }
  w.write(project, { mcp: { servers: { playwright: { type: 'local', command: ['npx', '@playwright/mcp'] }, 'codebase-memory-mcp-other': { type: 'remote', url: 'http://127.0.0.1:1' } } } });
  assert.equal(registered(), false, 'other servers');
  w.write(project, { mcp: { servers: { other: { type: 'local', command: ['/opt/codebase-memory-mcp-wrapper', 'codebase-memory-mcp-like'] } } } });
  assert.equal(registered(), false, 'a command that only looks like it');
  w.write(project, { mcp: { servers: { 'codebase-memory-mcp': { type: 'local', command: ['/opt/cbm'] } } } });
  const unreadable = () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); };
  assert.equal(registered({ readFile: unreadable }), false, 'files that cannot be read');
  // Only files of OpenCode's configuration are read.
  for (const name of new Set(w.read.map(file => path.basename(file)))) assert.ok(['opencode.json', 'opencode.jsonc', 'config.json'].includes(name), name);
});

test('locateCbm: override, settings, the agents\' binary, then the install folder and PATH', (t) => {
  const home = tmp(t, 'cbm-home-');
  const versions = new Map();
  const exec = (bin) => {
    if (!versions.has(bin)) throw new Error('not runnable');
    return `codebase-memory-mcp ${versions.get(bin)}\n`;
  };
  const installed = fakeBin(path.join(home, '.local', 'bin'));
  versions.set(installed, '0.12.1');
  const agents = fakeBin(path.join(home, 'agents'));
  versions.set(agents, '0.12.3');
  const override = fakeBin(path.join(home, 'override'));
  versions.set(override, '0.13.0');
  const base = { home, platform: 'darwin', env: {}, pathEnv: '', exec };

  assert.deepEqual(cbm.locateCbm({ ...base, override, registered: () => ({ command: agents }) }), { path: override, source: 'override', version: '0.13.0', ok: true });
  assert.deepEqual(cbm.locateCbm({ ...base, override: null, configured: agents, registered: () => null }), { path: agents, source: 'settings', version: '0.12.3', ok: true });
  assert.deepEqual(cbm.locateCbm({ ...base, override: null, registered: () => ({ command: agents }) }), { path: agents, source: 'agents', version: '0.12.3', ok: true });
  assert.deepEqual(cbm.locateCbm({ ...base, override: null, registered: () => null }), { path: installed, source: 'installed', version: '0.12.1', ok: true });
});

test('locateCbm skips what does not run, and reports an old one only when nothing newer exists', (t) => {
  const home = tmp(t, 'cbm-home-');
  const versions = new Map();
  const exec = (bin) => {
    if (!versions.has(bin)) throw new Error('not runnable');
    return `codebase-memory-mcp ${versions.get(bin)}`;
  };
  const broken = fakeBin(path.join(home, 'broken'));
  const old = fakeBin(path.join(home, '.local', 'bin'));
  versions.set(old, '0.11.0');
  const onPath = fakeBin(path.join(home, 'path-bin'));
  const base = { home, platform: 'darwin', env: {}, exec, override: null, registered: () => ({ command: broken }) };

  assert.deepEqual(cbm.locateCbm({ ...base, pathEnv: '' }), { path: old, source: 'installed', version: '0.11.0', ok: false });
  versions.set(onPath, '0.12.1');
  assert.deepEqual(cbm.locateCbm({ ...base, pathEnv: path.join(home, 'path-bin') }), { path: onPath, source: 'installed', version: '0.12.1', ok: true });
  assert.equal(cbm.locateCbm({ ...base, home: tmp(t, 'cbm-empty-'), pathEnv: '', registered: () => null }), null);
});

test('a relative command in the agents\' config is not trusted as a path', (t) => {
  const home = tmp(t, 'cbm-home-');
  const seen = [];
  const exists = (p) => { seen.push(p); return false; };
  assert.equal(cbm.locateCbm({ home, platform: 'linux', env: {}, pathEnv: '', exists, exec: () => '', override: null, registered: () => ({ command: 'codebase-memory-mcp' }) }), null);
  assert.ok(!seen.includes('codebase-memory-mcp'));
});

test('install folders follow CBM\'s installers', () => {
  assert.equal(cbm.defaultInstallDir({ home: '/home/u', platform: 'linux', env: {} }), path.join('/home/u', '.local', 'bin'));
  assert.equal(cbm.defaultInstallDir({ home: 'C:\\Users\\u', platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' } }),
    path.join('C:\\Users\\u\\AppData\\Local', 'Programs', 'codebase-memory-mcp'));
});

test('release assets and checksums', () => {
  assert.deepEqual(cbm.assetFor('darwin', 'arm64'), { name: 'codebase-memory-mcp-darwin-arm64.tar.gz', exe: 'codebase-memory-mcp' });
  assert.deepEqual(cbm.assetFor('linux', 'x64'), { name: 'codebase-memory-mcp-linux-amd64.tar.gz', exe: 'codebase-memory-mcp' });
  assert.deepEqual(cbm.assetFor('win32', 'arm64'), { name: 'codebase-memory-mcp-windows-arm64.zip', exe: 'codebase-memory-mcp.exe' });
  assert.equal(cbm.assetFor('aix', 'x64'), null);
  const sums = `${'a'.repeat(64)}  codebase-memory-mcp-ui-darwin-arm64.tar.gz\n${'b'.repeat(64)}  codebase-memory-mcp-darwin-arm64.tar.gz\n`;
  assert.equal(cbm.checksumFor(sums, 'codebase-memory-mcp-darwin-arm64.tar.gz'), 'b'.repeat(64));
  assert.equal(cbm.checksumFor(sums, 'codebase-memory-mcp-linux-amd64.tar.gz'), null);
});

// An archive like CBM's: the binary at the top, beside LICENSE. The fake binary
// prints its version and, for `install --dir=D`, copies itself into D.
function makeArchive(t, version) {
  const dir = tmp(t, 'cbm-arc-');
  const stage = path.join(dir, 'stage');
  fs.mkdirSync(stage);
  const bin = path.join(stage, 'codebase-memory-mcp');
  fs.writeFileSync(bin, `#!/bin/sh
if [ "$1" = "--version" ]; then echo "codebase-memory-mcp ${version}"; exit 0; fi
if [ "$1" = "install" ]; then
  for a in "$@"; do case "$a" in --dir=*) d="\${a#--dir=}";; esac; done
  echo "$@" > "$d/install-args"
  cp "$0" "$d/codebase-memory-mcp"; exit 0
fi
exit 1
`);
  fs.chmodSync(bin, 0o755);
  fs.writeFileSync(path.join(stage, 'LICENSE'), 'MIT');
  const archive = path.join(dir, 'codebase-memory-mcp-linux-amd64.tar.gz');
  execFileSync('tar', ['-czf', archive, '-C', stage, 'codebase-memory-mcp', 'LICENSE']);
  return fs.readFileSync(archive);
}

function fakeFetch(files) {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    const body = files[url];
    if (!body) return { ok: false, status: 404 };
    return { ok: true, status: 200, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) };
  };
  return { fetchImpl, asked };
}

const skipTar = process.platform === 'win32' && 'the fake archive needs a POSIX shell';

test('downloadCbm checks the archive and lets the new binary install itself without agent config', { skip: skipTar }, async (t) => {
  const archive = makeArchive(t, '0.12.1');
  const sha = crypto.createHash('sha256').update(archive).digest('hex');
  const base = 'https://github.com/DeusData/codebase-memory-mcp/releases/download/v0.12.1';
  const { fetchImpl, asked } = fakeFetch({
    [`${base}/checksums.txt`]: Buffer.from(`${sha}  codebase-memory-mcp-linux-amd64.tar.gz\n`),
    [`${base}/codebase-memory-mcp-linux-amd64.tar.gz`]: archive,
  });
  const installDir = path.join(tmp(t, 'cbm-dest-'), 'bin');
  const steps = [];
  const got = await cbm.downloadCbm({ version: '0.12.1', platform: 'linux', arch: 'x64', installDir, fetchImpl, onStep: (s) => steps.push(s) });
  assert.deepEqual(got, { path: path.join(installDir, 'codebase-memory-mcp'), version: '0.12.1' });
  assert.deepEqual(steps, ['download', 'verify', 'install']);
  assert.equal(asked.length, 2);
  const args = fs.readFileSync(path.join(installDir, 'install-args'), 'utf8').trim();
  assert.equal(args, `install -y --force --dir=${installDir} --skip-config`);
});

test('downloadCbm refuses a download that does not match its checksum', { skip: skipTar }, async (t) => {
  const archive = makeArchive(t, '0.12.1');
  const base = 'https://github.com/DeusData/codebase-memory-mcp/releases/download/v0.12.1';
  const { fetchImpl } = fakeFetch({
    [`${base}/checksums.txt`]: Buffer.from(`${'0'.repeat(64)}  codebase-memory-mcp-linux-amd64.tar.gz\n`),
    [`${base}/codebase-memory-mcp-linux-amd64.tar.gz`]: archive,
  });
  const installDir = path.join(tmp(t, 'cbm-dest-'), 'bin');
  await assert.rejects(cbm.downloadCbm({ version: '0.12.1', platform: 'linux', arch: 'x64', installDir, fetchImpl }), /does not match its checksum/);
  assert.equal(fs.existsSync(installDir), false);
});

test('downloadCbm refuses a binary that reports another version', { skip: skipTar }, async (t) => {
  const archive = makeArchive(t, '0.12.0');
  const sha = crypto.createHash('sha256').update(archive).digest('hex');
  const base = 'https://github.com/DeusData/codebase-memory-mcp/releases/download/v0.12.1';
  const { fetchImpl } = fakeFetch({
    [`${base}/checksums.txt`]: Buffer.from(`${sha}  codebase-memory-mcp-linux-amd64.tar.gz\n`),
    [`${base}/codebase-memory-mcp-linux-amd64.tar.gz`]: archive,
  });
  await assert.rejects(cbm.downloadCbm({ version: '0.12.1', platform: 'linux', arch: 'x64', installDir: tmp(t, 'cbm-dest-'), fetchImpl }), /reports codebase-memory-mcp 0\.12\.0/);
});

test('latestCbm reads the release tag and gives null when GitHub cannot be read', async () => {
  const ok = async () => ({ ok: true, json: async () => ({ tag_name: 'v0.12.4' }) });
  assert.equal(await cbm.latestCbm({ fetchImpl: ok }), '0.12.4');
  assert.equal(await cbm.latestCbm({ fetchImpl: async () => ({ ok: false }) }), null);
  assert.equal(await cbm.latestCbm({ fetchImpl: async () => { throw new Error('offline'); } }), null);
  assert.equal(await cbm.latestCbm({ fetchImpl: async () => ({ ok: true, json: async () => ({ tag_name: 'nightly' }) }) }), null);
});
