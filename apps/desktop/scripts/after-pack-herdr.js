// after-pack-herdr.js — puts herdr-core in the app, as resources/bin/herdr-core,
// where hc-engine.js finds it, and its licence and the notices of what it
// includes in resources/licenses/herdr-core (run by scripts/after-pack.js,
// electron-builder's afterPack hook). Sessions run in herdr-core so they keep running when the
// app quits; an app without it runs them inside itself, and a new version
// installed over one with it does not find the sessions it left running. So
// every build carries it: npm run build:*, the Release workflow and
// switchboard-e alike.
//
// The pinned version comes from releases.herdr.dev, checked against the
// SHA-256 in its manifest, and is kept in a cache so builds do not download it
// again. macOS and Linux only: hc-engine.js does not run herdr-core on Windows.
//
// A build that cannot get it stops, rather than ship an app that loses its
// sessions. SWITCHBOARD_SKIP_HC=1 builds without it, on purpose.
//
// Each build also asks releases.herdr.dev for its latest herdr-core and says
// so when it is newer than HC_VERSION (a warning in GitHub Actions): then
// update HC_VERSION (AGENTS.md, "Rules"). A herdr-core installed on the Mac
// still comes before the one in the app (hc-engine.js locateHc).

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const HC_VERSION = '0.1.23';
const RELEASES = 'https://releases.herdr.dev';
// electron-builder's Arch enum (builder-util), by number.
const ARCH_NAMES = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' };

/** The herdr-core build for an Electron platform and arch ('macos-aarch64'), or null when there is none to ship. */
function herdrTarget(platform, arch) {
  const system = { darwin: 'macos', linux: 'linux' }[platform];
  const cpu = { arm64: 'aarch64', x64: 'x86_64' }[arch];
  return system && cpu ? `${system}-${cpu}` : null;
}

/** Where the packed app keeps its resources (process.resourcesPath once it runs). */
function resourcesDir({ platform, appOutDir, productFilename }) {
  return platform === 'darwin'
    ? path.join(appOutDir, `${productFilename}.app`, 'Contents', 'Resources')
    : path.join(appOutDir, 'resources');
}

/** The cache of downloaded builds; on a Mac the one switchboard-e's fetch-hc.sh fills too. */
function cacheRoot() {
  if (process.env.HC_CACHE) return process.env.HC_CACHE;
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', 'switchboard-fork', 'hc');
  return path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'switchboard-e', 'hc');
}

/** True when version `a` ('0.1.22') is newer than `b`. */
function isNewerVersion(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

/** The latest herdr-core on releases.herdr.dev, or null when it cannot be read: it never stops a build. */
async function latestHerdrCore() {
  try {
    const res = await fetch(`${RELEASES}/core/latest.json`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    const { version } = await res.json();
    return typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) ? version : null;
  } catch {
    return null;
  }
}

// Asked once per build, not once per packed arch.
let latestAsked = null;

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/**
 * herdr-core for `target` from the cache, or downloaded and checked:
 * { bin, license, notices }. A cache with the program alone (older builds and
 * switchboard-e's fetch-hc.sh left it so) is downloaded again.
 */
async function fetchHerdrCore(target, { version = HC_VERSION, cache = cacheRoot() } = {}) {
  const dir = path.join(cache, version, target);
  const fetched = { bin: path.join(dir, 'herdr-core'), license: path.join(dir, 'LICENSE'), notices: path.join(dir, 'THIRD-PARTY-NOTICES') };
  const files = Object.values(fetched);
  if (files.every(file => fs.existsSync(file))) return fetched;
  const manifest = JSON.parse((await download(`${RELEASES}/core/${version}/manifest.json`)).toString('utf8'));
  const entry = manifest.targets && manifest.targets[target];
  if (!entry || !entry.url || !entry.sha256) throw new Error(`herdr-core ${version} has no ${target} build`);
  const archive = await download(entry.url);
  const sha = crypto.createHash('sha256').update(archive).digest('hex');
  if (sha !== entry.sha256) throw new Error(`herdr-core ${version} ${target}: checksum mismatch`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-core-'));
  try {
    fs.writeFileSync(path.join(tmp, 'hc.tar.gz'), archive);
    execFileSync('tar', ['-xzf', 'hc.tar.gz'], { cwd: tmp });
    for (const name of files.map(file => path.basename(file))) {
      if (!fs.existsSync(path.join(tmp, name))) throw new Error(`herdr-core ${version} ${target}: the archive has no ${name}`);
    }
    fs.mkdirSync(dir, { recursive: true });
    for (const file of files) {
      fs.copyFileSync(path.join(tmp, path.basename(file)), `${file}.tmp`);
      fs.chmodSync(`${file}.tmp`, file === fetched.bin ? 0o755 : 0o644);
      fs.renameSync(`${file}.tmp`, file);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return fetched;
}

/** Copy herdr-core and its licences into the packed app; `fetchBinary` and `latest` are replaced in tests. */
async function afterPack(context, { fetchBinary = fetchHerdrCore, latest, env = process.env, log = console.log } = {}) {
  const platform = context.electronPlatformName;
  const arch = ARCH_NAMES[context.arch] || String(context.arch);
  if (env.SWITCHBOARD_SKIP_HC === '1') {
    log(`  • herdr-core left out (SWITCHBOARD_SKIP_HC=1): sessions will run inside the app`);
    return null;
  }
  const target = herdrTarget(platform, arch);
  if (!target) {
    log(`  • herdr-core: none for ${platform}-${arch}; sessions run inside the app there`);
    return null;
  }
  let fetched;
  try {
    fetched = await fetchBinary(target);
  } catch (err) {
    throw new Error(`herdr-core ${HC_VERSION} for ${target} could not be fetched (${err.message}). Without it the app loses its sessions on quit; set SWITCHBOARD_SKIP_HC=1 to build without it on purpose.`);
  }
  const resources = resourcesDir({ platform, appOutDir: context.appOutDir, productFilename: context.packager.appInfo.productFilename });
  const dest = path.join(resources, 'bin', 'herdr-core');
  const licenses = path.join(resources, 'licenses', 'herdr-core');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.mkdirSync(licenses, { recursive: true });
  fs.copyFileSync(fetched.bin, dest);
  fs.chmodSync(dest, 0o755);
  fs.copyFileSync(fetched.license, path.join(licenses, 'LICENSE'));
  fs.copyFileSync(fetched.notices, path.join(licenses, 'THIRD-PARTY-NOTICES'));
  log(`  • herdr-core ${HC_VERSION} (${target}) in ${path.relative(context.appOutDir, dest)}`);
  const newest = await (latest ? latest() : (latestAsked ||= latestHerdrCore()));
  if (newest && isNewerVersion(newest, HC_VERSION)) {
    const message = `herdr-core ${newest} is out, the app carries ${HC_VERSION}: update HC_VERSION in apps/desktop/scripts/after-pack-herdr.js`;
    log(env.GITHUB_ACTIONS === 'true' ? `::warning::${message}` : `  • ${message}`);
  }
  return dest;
}

module.exports = afterPack;
module.exports.default = afterPack;
Object.assign(module.exports, { ARCH_NAMES, afterPack, herdrTarget, resourcesDir, fetchHerdrCore, isNewerVersion, latestHerdrCore, HC_VERSION });
