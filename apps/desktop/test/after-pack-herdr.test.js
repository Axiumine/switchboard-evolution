const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { afterPack, fetchHerdrCore, herdrTarget, resourcesDir, isNewerVersion, HC_VERSION } = require('../scripts/after-pack-herdr');

function packed(platform, arch) {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'after-pack-'));
  const bin = path.join(appOutDir, 'fetched-herdr-core');
  fs.writeFileSync(bin, '#!/bin/sh\n');
  const license = path.join(appOutDir, 'fetched-LICENSE');
  const notices = path.join(appOutDir, 'fetched-NOTICES');
  fs.writeFileSync(license, 'Apache License\n');
  fs.writeFileSync(notices, 'Ghostty (MIT)\n');
  const context = { electronPlatformName: platform, arch, appOutDir, packager: { appInfo: { productFilename: 'Switchboard Evolution' } } };
  return { context, appOutDir, fetched: { bin, license, notices } };
}

test('herdrTarget names the herdr-core build of each Mac and Linux, and none for Windows', () => {
  assert.equal(herdrTarget('darwin', 'arm64'), 'macos-aarch64');
  assert.equal(herdrTarget('darwin', 'x64'), 'macos-x86_64');
  assert.equal(herdrTarget('linux', 'x64'), 'linux-x86_64');
  assert.equal(herdrTarget('linux', 'arm64'), 'linux-aarch64');
  assert.equal(herdrTarget('win32', 'x64'), null);
  assert.equal(herdrTarget('darwin', 'universal'), null);
});

test('resourcesDir is where process.resourcesPath points in the packed app', () => {
  assert.equal(resourcesDir({ platform: 'darwin', appOutDir: '/out/mac-arm64', productFilename: 'Switchboard Evolution' }),
    path.join('/out/mac-arm64', 'Switchboard Evolution.app', 'Contents', 'Resources'));
  assert.equal(resourcesDir({ platform: 'linux', appOutDir: '/out/linux-unpacked', productFilename: 'Switchboard Evolution' }),
    path.join('/out/linux-unpacked', 'resources'));
});

test('afterPack puts the arch\'s herdr-core in the app as bin/herdr-core, executable', async () => {
  const { context, appOutDir, fetched } = packed('darwin', 3);
  const asked = [];
  const dest = await afterPack(context, { fetchBinary: async (target) => { asked.push(target); return fetched; }, latest: async () => null, env: {}, log: () => {} });
  assert.deepEqual(asked, ['macos-aarch64']);
  assert.equal(dest, path.join(appOutDir, 'Switchboard Evolution.app', 'Contents', 'Resources', 'bin', 'herdr-core'));
  assert.equal(fs.statSync(dest).mode & 0o111, 0o111);
});

test('afterPack puts herdr-core\'s licence and the notices of what it includes in licenses/herdr-core', async () => {
  const { context, appOutDir, fetched } = packed('linux', 1);
  await afterPack(context, { fetchBinary: async () => fetched, latest: async () => null, env: {}, log: () => {} });
  const dir = path.join(appOutDir, 'resources', 'licenses', 'herdr-core');
  assert.equal(fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8'), 'Apache License\n');
  assert.equal(fs.readFileSync(path.join(dir, 'THIRD-PARTY-NOTICES'), 'utf8'), 'Ghostty (MIT)\n');
});

/** Serve a herdr-core release whose archive has `files`, and count the archives downloaded. */
function serveRelease(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-release-'));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  execFileSync('tar', ['-czf', 'hc.tar.gz', ...Object.keys(files)], { cwd: dir });
  const archive = fs.readFileSync(path.join(dir, 'hc.tar.gz'));
  const sha256 = crypto.createHash('sha256').update(archive).digest('hex');
  const served = { archives: 0, cache: path.join(dir, 'cache') };
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).endsWith('manifest.json')) return new Response(JSON.stringify({ targets: { 'linux-x86_64': { url: 'https://example.com/hc.tar.gz', sha256 } } }));
    served.archives += 1;
    return new Response(archive);
  });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return served;
}

test('fetchHerdrCore keeps the licences beside the program, and downloads again a cache with the program alone', async (t) => {
  const served = serveRelease(t, { 'herdr-core': 'new', LICENSE: 'Apache License', 'THIRD-PARTY-NOTICES': 'Ghostty' });
  const old = path.join(served.cache, '1.0.0', 'linux-x86_64');
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, 'herdr-core'), 'old');
  const fetched = await fetchHerdrCore('linux-x86_64', { version: '1.0.0', cache: served.cache });
  assert.equal(fs.readFileSync(fetched.bin, 'utf8'), 'new');
  assert.equal(fs.readFileSync(fetched.license, 'utf8'), 'Apache License');
  assert.equal(fs.readFileSync(fetched.notices, 'utf8'), 'Ghostty');
  assert.deepEqual(await fetchHerdrCore('linux-x86_64', { version: '1.0.0', cache: served.cache }), fetched);
  assert.equal(served.archives, 1, 'a whole cache is used as it is');
});

test('fetchHerdrCore refuses an archive without its licences', async (t) => {
  const served = serveRelease(t, { 'herdr-core': 'new', LICENSE: 'Apache License' });
  await assert.rejects(fetchHerdrCore('linux-x86_64', { version: '1.0.0', cache: served.cache }), /THIRD-PARTY-NOTICES/);
});

test('afterPack stops the build when herdr-core cannot be fetched, unless it is left out on purpose', async () => {
  const { context } = packed('linux', 1);
  const failing = async () => { throw new Error('offline'); };
  await assert.rejects(afterPack(context, { fetchBinary: failing, env: {}, log: () => {} }), /linux-x86_64.*offline.*SWITCHBOARD_SKIP_HC/s);
  assert.equal(await afterPack(context, { fetchBinary: failing, env: { SWITCHBOARD_SKIP_HC: '1' }, log: () => {} }), null);
});

test('afterPack leaves Windows without herdr-core', async () => {
  const { context } = packed('win32', 1);
  let fetched = false;
  assert.equal(await afterPack(context, { fetchBinary: async () => { fetched = true; }, env: {}, log: () => {} }), null);
  assert.equal(fetched, false);
});

test('isNewerVersion compares herdr-core versions number by number', () => {
  assert.equal(isNewerVersion('0.1.22', '0.1.21'), true);
  assert.equal(isNewerVersion('0.2.0', '0.1.99'), true);
  assert.equal(isNewerVersion('0.1.10', '0.1.9'), true);
  assert.equal(isNewerVersion('0.1.21', '0.1.21'), false);
  assert.equal(isNewerVersion('0.1.20', '0.1.21'), false);
});

test('afterPack says when releases.herdr.dev has a newer herdr-core, as a warning in GitHub Actions', async () => {
  const { context, fetched } = packed('darwin', 3);
  const lines = [];
  const options = { fetchBinary: async () => fetched, latest: async () => '9.9.9', log: (line) => lines.push(line) };
  await afterPack(context, { ...options, env: {} });
  await afterPack(context, { ...options, env: { GITHUB_ACTIONS: 'true' } });
  assert.match(lines.find(l => l.includes('9.9.9')), new RegExp(`herdr-core 9\\.9\\.9 is out, the app carries ${HC_VERSION.replace(/\./g, '\\.')}`));
  assert.ok(lines.some(l => l.startsWith('::warning::herdr-core 9.9.9 is out')));
  lines.length = 0;
  await afterPack(context, { ...options, latest: async () => HC_VERSION, env: {} });
  await afterPack(context, { ...options, latest: async () => null, env: {} });
  assert.equal(lines.filter(l => l.includes('is out')).length, 0);
});
