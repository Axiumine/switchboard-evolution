// after-pack-licenses.js — puts the licences of what the app ships in
// resources/licenses, and stops the build when one is missing (run by
// scripts/after-pack.js after herdr-core and gh are in the app, and before
// the app is signed):
//
//   LICENSE.txt                      the product's licence (the repository's)
//   SWITCHBOARD-DOCTLY.txt           the licence of Switchboard by Doctly, which
//                                    the app is derived from, word for word
//   THIRD-PARTY-NOTICES.txt          the packages and the copied work in the
//                                    app (third-party-notices.js)
//   herdr-core/                      put there by after-pack-herdr.js
//   electron/LICENSE                 on a Mac only: electron-builder removes
//   electron/LICENSES.chromium.html  them from the app (FFmpeg's notices are in
//                                    the second). On Windows and Linux they
//                                    stay beside the program, as
//                                    LICENSE.electron.txt and
//                                    LICENSES.chromium.html.
//
// gh's licence is bin/gh.LICENSE (after-pack-gh.js). license-documents.js
// shows all of them in the app.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { ARCH_NAMES, resourcesDir } = require('./after-pack-herdr');
const { OUTPUTS } = require('./third-party-notices');

// The git blob of doctly/switchboard's LICENSE, which apps/desktop/LICENSE is a
// copy of. scripts/upstream-sync.sh stops when upstream's becomes another one.
const DOCTLY_LICENSE_BLOB = '149052005038f0047ec5a58123a1756a76c07a54';

/** The id git gives a file with this text. */
function gitBlob(text) {
  const content = Buffer.from(text);
  return crypto.createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex');
}

/**
 * The packages inside a packed app, as name@version. Not by their place:
 * electron-builder does not always put them where npm does.
 */
function packedPackages(archive) {
  const asar = require('@electron/asar');
  const found = [];
  for (const entry of asar.listPackage(archive)) {
    const m = /^\/(node_modules\/(?:.*\/node_modules\/)?(?:@[^/]+\/)?[^/]+)\/package\.json$/.exec(entry.split(path.sep).join('/'));
    if (!m) continue;
    const manifest = JSON.parse(asar.extractFile(archive, path.join(...m[1].split('/'), 'package.json')).toString('utf8'));
    found.push(`${manifest.name}@${manifest.version}`);
  }
  return [...new Set(found)];
}

/**
 * The licences of the Electron the app is made from: the installed one for an
 * app of this computer's system and arch, and that arch's download for another.
 */
async function fetchElectronLicenses({ platform, arch }, { download = options => require('@electron/get').downloadArtifact(options) } = {}) {
  const { version } = require('electron/package.json');
  const read = dir => ({ license: fs.readFileSync(path.join(dir, 'LICENSE')), chromium: fs.readFileSync(path.join(dir, 'LICENSES.chromium.html')) });
  if (platform === process.platform && arch === process.arch) return read(path.join(path.dirname(require.resolve('electron/package.json')), 'dist'));
  const zip = await download({
    version,
    artifactName: 'electron',
    checksums: require('electron/checksums.json'),
    platform,
    arch,
  });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'electron-licenses-'));
  try {
    // Only a Mac builds the Mac app, and its tar opens a zip.
    execFileSync('tar', ['-xf', zip, '-C', tmp, 'LICENSE', 'LICENSES.chromium.html']);
    return read(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Put the licences in the packed app; the options are replaced in tests. */
async function afterPack(context, { appDir = path.join(__dirname, '..'), fetchElectronLicenses: fetchElectron = fetchElectronLicenses, log = console.log } = {}) {
  const platform = context.electronPlatformName;
  const { appOutDir } = context;
  const resources = resourcesDir({ platform, appOutDir, productFilename: context.packager.appInfo.productFilename });
  const licenses = path.join(resources, 'licenses');

  const generated = name => path.join(appDir, 'build', 'licenses', name);
  for (const name of [OUTPUTS.notices, OUTPUTS.packages]) {
    if (!fs.existsSync(generated(name))) throw new Error(`build/licenses/${name} is missing: npm run bundle makes it`);
  }
  const covered = new Set(JSON.parse(fs.readFileSync(generated(OUTPUTS.packages), 'utf8')));
  const uncovered = packedPackages(path.join(resources, 'app.asar')).filter(p => !covered.has(p));
  if (uncovered.length) {
    throw new Error(`The app has packages that its third-party notices do not cover (run npm run bundle again):\n  ${uncovered.join('\n  ')}`);
  }

  // A Windows checkout may have CRLF line ends: the app gets the file as Doctly wrote it.
  const doctly = fs.readFileSync(path.join(appDir, 'LICENSE'), 'utf8').replace(/\r\n/g, '\n');
  if (gitBlob(doctly) !== DOCTLY_LICENSE_BLOB) throw new Error('apps/desktop/LICENSE is not Doctly\'s licence any more: restore it (the product\'s own is the LICENSE of the repository)');

  fs.mkdirSync(licenses, { recursive: true });
  fs.copyFileSync(path.join(appDir, '..', '..', 'LICENSE'), path.join(licenses, 'LICENSE.txt'));
  fs.writeFileSync(path.join(licenses, 'SWITCHBOARD-DOCTLY.txt'), doctly);
  fs.copyFileSync(generated(OUTPUTS.notices), path.join(licenses, OUTPUTS.notices));

  const needed = [];
  if (platform === 'darwin') {
    const { license, chromium } = await fetchElectron({ platform, arch: ARCH_NAMES[context.arch] || String(context.arch) });
    fs.mkdirSync(path.join(licenses, 'electron'), { recursive: true });
    fs.writeFileSync(path.join(licenses, 'electron', 'LICENSE'), license);
    fs.writeFileSync(path.join(licenses, 'electron', 'LICENSES.chromium.html'), chromium);
  } else {
    needed.push(path.join(appOutDir, 'LICENSE.electron.txt'), path.join(appOutDir, 'LICENSES.chromium.html'));
  }
  const bin = path.join(resources, 'bin');
  if (fs.existsSync(path.join(bin, platform === 'win32' ? 'gh.exe' : 'gh'))) needed.push(path.join(bin, 'gh.LICENSE'));
  if (fs.existsSync(path.join(bin, 'herdr-core'))) {
    needed.push(path.join(licenses, 'herdr-core', 'LICENSE'), path.join(licenses, 'herdr-core', 'THIRD-PARTY-NOTICES'));
  }
  const missing = needed.filter(file => !fs.existsSync(file)).map(file => path.relative(appOutDir, file).split(path.sep).join('/'));
  if (missing.length) throw new Error(`The app lacks the licences of what it carries:\n  ${missing.join('\n  ')}`);

  log(`  • licences in ${path.relative(appOutDir, licenses)}`);
  return licenses;
}

module.exports = afterPack;
module.exports.default = afterPack;
Object.assign(module.exports, { afterPack, gitBlob, packedPackages, fetchElectronLicenses, DOCTLY_LICENSE_BLOB });
