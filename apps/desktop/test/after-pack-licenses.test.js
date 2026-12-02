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
  assert.deepEqual((await packedPackages(path.join(resources, 'app.asar'))).sort(), ['@s/moved@2.0.0', 'ws@1.0.0']);
  await afterPack(context, options);
});

// --- An app.asar that is still being written ---
//
// @electron/asar says it is done before its last data is in the file, and it
// reads what is not there yet as NUL bytes.

const PACKAGES = ['first@1.0.0', 'last@3.0.0', 'middle@2.0.0'];

/**
 * A real archive: its bytes, where its header ends, and where a package.json
 * starts (`startOf`). `name` is where a test writes it, or a part of it.
 */
async function realArchive(t, { files = PACKAGES, fill = () => {}, ...options } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asar-wait-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'source');
  fs.mkdirSync(source);
  for (const id of files) {
    const [name, version] = id.split('@');
    write(path.join(source, 'node_modules', name, 'package.json'), JSON.stringify({ name, version, text: name.repeat(50) }));
  }
  fill(source);
  const built = path.join(dir, 'built.asar');
  await asar.createPackageWithOptions(source, built, options);

  // Not with the code under test: the sizes in the header say how long it must be.
  const { header, headerSize } = asar.getRawHeader(built);
  const packed = [];
  (function add(nodes, folder) {
    for (const [name, node] of Object.entries(nodes)) {
      if (node.files) add(node.files, `${folder}${name}/`);
      else if (!node.unpacked && !node.link) packed.push({ name: `${folder}${name}`, start: 8 + headerSize + Number(node.offset), size: node.size });
    }
  }(header.files, ''));
  const length = packed.reduce((sum, { size }) => sum + size, 8 + headerSize);
  const deadline = Date.now() + 10_000;
  while (fs.statSync(built).size < length) {
    assert.ok(Date.now() < deadline, 'the archive is never complete');
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
  const bytes = fs.readFileSync(built);
  assert.equal(bytes.length, length);
  return {
    dir, bytes, headerEnd: 8 + headerSize, name: path.join(dir, 'app.asar'),
    startOf: pkgName => packed.find(({ name }) => name === `node_modules/${pkgName}/package.json`).start,
  };
}

/** A wait that takes no time: `steps` are run one at a time, and nothing more may be waited for. */
function waitsOf(...steps) {
  let time = 0;
  const wait = {
    count: 0,
    now: () => time,
    pause: async (ms) => {
      wait.count += 1;
      time += ms;
      assert.ok(steps.length, 'it waits for nothing');
      steps.shift()();
    },
  };
  return wait;
}

test('an archive that is complete after a moment is read whole, wherever it stopped', async (t) => {
  const { bytes, headerEnd, name, startOf } = await realArchive(t);
  assert.ok(startOf('first') < startOf('last') && startOf('last') < startOf('middle'));
  const stops = {
    'before anything': 0, 'in the size of the header': 5, 'at the start of the header': 8, 'in the header': Math.floor(headerEnd / 2),
    'one byte before the end of the header': headerEnd - 1, 'at the end of the header': headerEnd,
    'between two files': startOf('last'), 'in a file': startOf('last') + 10,
    'in the last file': startOf('middle') + 10, 'one byte before the end': bytes.length - 1,
  };
  for (const [what, stop] of Object.entries(stops)) {
    await t.test(what, async () => {
      fs.writeFileSync(name, bytes.subarray(0, stop));
      const some = stop + Math.ceil((bytes.length - stop) / 2);
      const wait = waitsOf(() => {}, () => fs.writeFileSync(name, bytes.subarray(0, some)), () => fs.writeFileSync(name, bytes));
      assert.deepEqual((await packedPackages(name, wait)).sort(), PACKAGES);
      assert.equal(wait.count, some === bytes.length ? 2 : 3);
    });
  }
});

test('the real wait is short, and the build uses it', async (t) => {
  const { context, options, resources } = await packed(t, 'linux');
  const file = path.join(resources, 'app.asar');
  // Wait for the whole file before cutting it: the rest of it may still be on its way.
  await packedPackages(file);
  const whole = fs.readFileSync(file);
  fs.writeFileSync(file, whole.subarray(0, -5));
  const timer = setTimeout(() => fs.appendFileSync(file, whole.subarray(-5)), 60);
  t.after(() => clearTimeout(timer));
  const started = Date.now();
  await afterPack(context, options);
  assert.ok(Date.now() - started < 5000);
});

test('an archive that is never complete stops the build after 30 seconds, and its name is said', async (t) => {
  const { bytes, headerEnd, name } = await realArchive(t);
  for (const stop of [0, 5, headerEnd - 1, bytes.length - 1]) {
    fs.writeFileSync(name, bytes.subarray(0, stop));
    const wait = waitsOf(...Array(10_000).fill(() => {}));
    await assert.rejects(packedPackages(name, wait), (err) => {
      assert.equal(err.message, `${name} is still not complete after 30 seconds`);
      return true;
    });
    assert.ok(wait.now() >= 30_000 && wait.now() < 30_100, String(wait.now()));
    assert.ok(wait.count >= 300, 'it looks often');
  }
  fs.writeFileSync(name, bytes.subarray(0, -1));
  await assert.rejects(packedPackages(name, { ...waitsOf(...Array(100).fill(() => {})), limit: 2000 }), /app\.asar is still not complete after 2 seconds/);

  // The build stops too, and gets no licences.
  const { context, options, resources, licenses } = await packed(t, 'win32');
  const file = path.join(resources, 'app.asar');
  fs.writeFileSync(file, bytes.subarray(0, -1));
  const wait = waitsOf(...Array(10_000).fill(() => {}));
  await assert.rejects(afterPack(context, { ...options, archiveWait: wait }), { message: `${file} is still not complete after 30 seconds` });
  assert.equal(fs.existsSync(licenses), false);
});

test('a complete archive is read at once, and a damaged one fails at once, as it always did', async (t) => {
  const { bytes, headerEnd, name, startOf } = await realArchive(t);
  const changed = (at, ...values) => { const copy = Buffer.from(bytes); copy.set(values, at); return copy; };
  fs.writeFileSync(name, bytes);
  assert.deepEqual((await packedPackages(name, waitsOf())).sort(), PACKAGES);
  fs.writeFileSync(name, Buffer.concat([bytes, Buffer.alloc(100)]));
  assert.deepEqual((await packedPackages(name, waitsOf())).sort(), PACKAGES, 'longer than it says');

  const damaged = {
    'no header': [Buffer.alloc(bytes.length), /Failed to read data/],
    'a size that is not one': [changed(0, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f), { name: 'RangeError' }],
    'a header that is not JSON': [changed(Math.floor(headerEnd / 2), 0), SyntaxError],
    'a package.json of NUL bytes': [changed(startOf('last'), ...Buffer.alloc(40)), SyntaxError],
  };
  for (const [what, [content, error]] of Object.entries(damaged)) {
    await t.test(what, async () => {
      fs.writeFileSync(name, content);
      asar.uncache(name);
      await assert.rejects(async () => packedPackages(name, waitsOf()), error);
    });
  }
  fs.rmSync(name);
  asar.uncache(name);
  await assert.rejects(async () => packedPackages(name, waitsOf()), { code: 'ENOENT' });
});

test('what is outside the archive is not waited for: unpacked files, and links', async (t) => {
  const { bytes, name, dir } = await realArchive(t, {
    unpackDir: '{node_modules/zz-native,zz-folder}',
    fill(source) {
      write(path.join(source, 'node_modules/zz-native/package.json'), JSON.stringify({ name: 'zz-native', version: '4.0.0' }));
      write(path.join(source, 'node_modules/zz-native/big.node'), 'x'.repeat(100_000));
      write(path.join(source, 'zz-folder/inside/big.bin'), 'y'.repeat(100_000));
      write(path.join(source, 'zz-empty.txt'), '');
      // On Windows, making a link needs a right that the tests may not have.
      if (process.platform !== 'win32') fs.symlinkSync('node_modules', path.join(source, 'zz-link'));
    },
  });
  const all = [...PACKAGES, 'zz-native@4.0.0'];
  fs.cpSync(path.join(dir, 'built.asar.unpacked'), `${name}.unpacked`, { recursive: true, verbatimSymlinks: true });
  fs.writeFileSync(name, bytes);
  assert.ok(bytes.length < 100_000);
  assert.deepEqual((await packedPackages(name, waitsOf())).sort(), all);
  fs.writeFileSync(name, bytes.subarray(0, -1));
  assert.deepEqual((await packedPackages(name, waitsOf(() => fs.writeFileSync(name, bytes)))).sort(), all);
});

test('an empty archive has no packages, and its header is waited for', async (t) => {
  const { bytes, headerEnd, name } = await realArchive(t, { files: [] });
  assert.equal(bytes.length, headerEnd);
  fs.writeFileSync(name, bytes);
  assert.deepEqual(await packedPackages(name, waitsOf()), []);
  asar.uncache(name);
  fs.writeFileSync(name, bytes.subarray(0, -1));
  assert.deepEqual(await packedPackages(name, waitsOf(() => fs.writeFileSync(name, bytes))), []);
});

test('the header is always read from the file, not from what the library kept of an earlier one', async (t) => {
  const old = await realArchive(t, { files: ['old@1.0.0'] });
  const { bytes } = await realArchive(t);
  fs.writeFileSync(old.name, old.bytes);
  assert.ok(asar.listPackage(old.name).length > 0);
  fs.writeFileSync(old.name, bytes.subarray(0, -1));
  // While it waits, something else reads it through the library.
  const wait = waitsOf(() => { asar.listPackage(old.name); }, () => fs.writeFileSync(old.name, bytes));
  assert.deepEqual((await packedPackages(old.name, wait)).sort(), PACKAGES);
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
