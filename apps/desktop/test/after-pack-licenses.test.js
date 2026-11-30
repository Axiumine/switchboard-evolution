// after-pack-licenses.js: every packed app carries the licences of what is in
// it, Doctly's word for word, or the build stops.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const asar = require('@electron/asar');

const { afterPack, fetchElectronLicenses, gitBlob, packedPackages, DOCTLY_LICENSE_BLOB } = require('../scripts/after-pack-licenses');
const pkg = require('../package.json');

const APP_DIR = path.join(__dirname, '..');
const DOCTLY = fs.readFileSync(path.join(APP_DIR, 'LICENSE'), 'utf8').replace(/\r\n/g, '\n');

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/**
 * A repository as the build leaves it (its licences, the generated notices) and
 * an app packed from it, with ws@1.0.0 and, inside it, @s/moved@2.0.0, and
 * both programs in bin.
 */
async function packed(t, platform, { arch = 1, covered = ['@s/moved@2.0.0', 'ws@1.0.0'] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'after-pack-licenses-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const appDir = path.join(root, 'apps', 'desktop');
  write(path.join(root, 'LICENSE'), 'The product\'s licence\n');
  write(path.join(appDir, 'LICENSE'), DOCTLY);
  write(path.join(appDir, 'build/licenses/THIRD-PARTY-NOTICES.txt'), 'Notices\n');
  write(path.join(appDir, 'build/licenses/packages.json'), JSON.stringify(covered));

  const appOutDir = path.join(root, 'out');
  const resources = platform === 'darwin' ? path.join(appOutDir, 'App.app', 'Contents', 'Resources') : path.join(appOutDir, 'resources');
  const source = path.join(root, 'source');
  write(path.join(source, 'package.json'), '{}');
  write(path.join(source, 'node_modules/ws/package.json'), JSON.stringify({ name: 'ws', version: '1.0.0' }));
  write(path.join(source, 'node_modules/ws/lib/package.json'), '{"type":"module"}');
  write(path.join(source, 'node_modules/ws/node_modules/@s/moved/package.json'), JSON.stringify({ name: '@s/moved', version: '2.0.0' }));
  fs.mkdirSync(resources, { recursive: true });
  await asar.createPackage(source, path.join(resources, 'app.asar'));
  write(path.join(resources, 'bin', platform === 'win32' ? 'gh.exe' : 'gh'), '');
  write(path.join(resources, 'bin', 'gh.LICENSE'), 'MIT');
  if (platform !== 'win32') {
    write(path.join(resources, 'bin', 'herdr-core'), '');
    write(path.join(resources, 'licenses/herdr-core/LICENSE'), 'Apache');
    write(path.join(resources, 'licenses/herdr-core/THIRD-PARTY-NOTICES'), 'Ghostty');
  }
  if (platform !== 'darwin') {
    write(path.join(appOutDir, 'LICENSE.electron.txt'), 'Electron');
    write(path.join(appOutDir, 'LICENSES.chromium.html'), 'Chromium');
  }
  const asked = [];
  const options = {
    appDir,
    log: () => {},
    fetchElectronLicenses: async (target) => {
      asked.push(target);
      return { license: Buffer.from('Electron'), chromium: Buffer.from('Chromium, FFmpeg') };
    },
  };
  const context = { electronPlatformName: platform, arch, appOutDir, packager: { appInfo: { productFilename: 'App' } } };
  return { context, options, asked, appDir, appOutDir, resources, licenses: path.join(resources, 'licenses') };
}

test('apps/desktop/LICENSE is Doctly\'s, word for word', () => {
  assert.equal(DOCTLY_LICENSE_BLOB, '149052005038f0047ec5a58123a1756a76c07a54');
  assert.equal(gitBlob(DOCTLY), DOCTLY_LICENSE_BLOB, 'it was changed: the app ships it as Doctly wrote it');
  assert.match(DOCTLY, /Copyright \(c\) 2025 Doctly/);
});

test('every app carries the product\'s licence, Doctly\'s and the notices', async (t) => {
  for (const platform of ['darwin', 'linux', 'win32']) {
    const { context, options, licenses } = await packed(t, platform);
    assert.equal(await afterPack(context, options), licenses);
    assert.equal(fs.readFileSync(path.join(licenses, 'LICENSE.txt'), 'utf8'), 'The product\'s licence\n', platform);
    assert.equal(fs.readFileSync(path.join(licenses, 'SWITCHBOARD-DOCTLY.txt'), 'utf8'), DOCTLY, platform);
    assert.equal(fs.readFileSync(path.join(licenses, 'THIRD-PARTY-NOTICES.txt'), 'utf8'), 'Notices\n', platform);
  }
});

test('Doctly\'s licence is shipped as it is from a Windows checkout too, and a changed one stops the build', async (t) => {
  const { context, options, appDir, licenses } = await packed(t, 'win32');
  write(path.join(appDir, 'LICENSE'), DOCTLY.replace(/\n/g, '\r\n'));
  await afterPack(context, options);
  assert.equal(fs.readFileSync(path.join(licenses, 'SWITCHBOARD-DOCTLY.txt'), 'utf8'), DOCTLY);
  write(path.join(appDir, 'LICENSE'), DOCTLY.replace('Doctly', 'Someone'));
  await assert.rejects(afterPack(context, options), /apps\/desktop\/LICENSE/);
});

test('a Mac app gets the licences of its own Electron, which electron-builder removes', async (t) => {
  const { context, options, asked, licenses } = await packed(t, 'darwin', { arch: 1 });
  await afterPack(context, options);
  assert.deepEqual(asked, [{ platform: 'darwin', arch: 'x64' }]);
  assert.equal(fs.readFileSync(path.join(licenses, 'electron/LICENSE'), 'utf8'), 'Electron');
  assert.equal(fs.readFileSync(path.join(licenses, 'electron/LICENSES.chromium.html'), 'utf8'), 'Chromium, FFmpeg');
});

test('the licences of this computer\'s Electron come from the installed one, without a download', async () => {
  const { license, chromium } = await fetchElectronLicenses(
    { platform: process.platform, arch: process.arch },
    { download: async () => assert.fail('downloaded') },
  );
  assert.match(String(license), /Electron contributors/);
  assert.ok(chromium.includes('FFmpeg'));
});

// Only a Mac builds the Mac app, the one that needs them, and its tar makes and opens a zip.
test('the licences of another arch come from its own Electron download', { skip: process.platform !== 'darwin' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'electron-zip-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  write(path.join(dir, 'LICENSE'), 'Other Electron');
  write(path.join(dir, 'LICENSES.chromium.html'), 'Other Chromium');
  execFileSync('tar', ['-a', '-cf', 'electron.zip', 'LICENSE', 'LICENSES.chromium.html'], { cwd: dir });
  const arch = process.arch === 'arm64' ? 'x64' : 'arm64';
  const asked = [];
  const { license, chromium } = await fetchElectronLicenses(
    { platform: 'darwin', arch },
    { download: async (what) => { asked.push(what); return path.join(dir, 'electron.zip'); } },
  );
  assert.deepEqual([String(license), String(chromium)], ['Other Electron', 'Other Chromium']);
  assert.deepEqual(asked.map(a => [a.platform, a.arch, a.version, a.artifactName]), [['darwin', arch, require('electron/package.json').version, 'electron']]);
  assert.ok(asked[0].checksums, 'the download is checked');
});

test('a Linux or Windows app keeps the ones electron-builder leaves beside it, or the build stops', async (t) => {
  for (const platform of ['linux', 'win32']) {
    for (const file of ['LICENSE.electron.txt', 'LICENSES.chromium.html']) {
      const { context, options, asked, appOutDir } = await packed(t, platform);
      await afterPack(context, options);
      assert.deepEqual(asked, []);
      fs.rmSync(path.join(appOutDir, file));
      await assert.rejects(afterPack(context, options), new RegExp(file.replace(/\./g, '\\.')));
    }
  }
});

test('the build stops when the notices are missing, and says how to make them', async (t) => {
  for (const file of ['THIRD-PARTY-NOTICES.txt', 'packages.json']) {
    const { context, options, appDir } = await packed(t, 'linux');
    fs.rmSync(path.join(appDir, 'build/licenses', file));
    await assert.rejects(afterPack(context, options), /npm run bundle/);
  }
});

test('the build stops when the app has a package, or a version of it, that the notices do not cover', async (t) => {
  for (const covered of [['@s/moved@2.0.0'], ['@s/moved@2.0.0', 'ws@0.9.0']]) {
    const { context, options } = await packed(t, 'linux', { covered });
    await assert.rejects(afterPack(context, options), (err) => {
      assert.deepEqual(err.message.split('\n').slice(1).map(line => line.trim()), ['ws@1.0.0']);
      return true;
    });
  }
});

test('a package counts by its name and version: electron-builder may put it in another place than npm', async (t) => {
  const { context, options, resources } = await packed(t, 'linux');
  assert.deepEqual(packedPackages(path.join(resources, 'app.asar')).sort(), ['@s/moved@2.0.0', 'ws@1.0.0']);
  await afterPack(context, options);
});

test('a program in the app needs its licence, and one left out on purpose does not', async (t) => {
  for (const file of ['bin/gh.LICENSE', 'licenses/herdr-core/LICENSE', 'licenses/herdr-core/THIRD-PARTY-NOTICES']) {
    const { context, options, resources } = await packed(t, 'linux');
    fs.rmSync(path.join(resources, file));
    await assert.rejects(afterPack(context, options), new RegExp(file.replace(/\./g, '\\.')));
  }
  const { context, options, resources } = await packed(t, 'linux');
  for (const file of ['bin/gh', 'bin/gh.LICENSE', 'bin/herdr-core', 'licenses/herdr-core']) fs.rmSync(path.join(resources, file), { recursive: true });
  await afterPack(context, options);
});

test('the build runs the hook after the programs are in the app, and names Doctly in the app\'s copyright', () => {
  const hook = fs.readFileSync(path.join(APP_DIR, 'scripts/after-pack.js'), 'utf8');
  const order = ['herdr.afterPack(context)', 'gh.afterPack(context)', 'licenses.afterPack(context)'].map(call => hook.indexOf(call));
  assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), String(order));
  assert.match(pkg.build.copyright, /Vincenzo Favara.*Portions Copyright © 2025 Doctly/);
});
