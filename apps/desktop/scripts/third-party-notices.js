// third-party-notices.js — writes the licences of the software the app ships,
// in build/licenses (not in git):
//
//   THIRD-PARTY-NOTICES.txt  every component with its whole licence text,
//                            put in the app by after-pack-licenses.js
//   packages.json            the packages the notices cover (name@version),
//                            which after-pack-licenses.js checks the packed
//                            app against
//   sbom.cdx.json            the same components and the programs the app
//                            carries, as a CycloneDX SBOM for the release
//
// The components are:
//   - the production packages, which electron-builder copies into the app;
//   - the packages esbuild puts inside public/*-bundle.js. They are
//     devDependencies, so no list of the production packages has them: they
//     come from the metafiles the bundles write in build/licenses/meta;
//   - the work copied by hand (third-party-extra.js).
//
// npm run bundle runs it after the bundles, so every build has it. It stops
// the build when a component has no text, or a licence that is not accepted
// below: check that licence (and what it asks for) before adding it.

const fs = require('fs');
const path = require('path');

const APP_DIR = path.join(__dirname, '..');
const OUT_DIR = path.join(APP_DIR, 'build', 'licenses');
const OUTPUTS = { notices: 'THIRD-PARTY-NOTICES.txt', packages: 'packages.json', sbom: 'sbom.cdx.json' };

// Permissive licences: they ask for their notice, which the apps carry.
// OFL-1.1 is for fonts: it lets an app carry them.
const ACCEPTED = new Set([
  '0BSD', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'Beerware', 'BlueOak-1.0.0', 'ISC', 'MIT', 'OFL-1.1', 'Python-2.0',
  'Unlicense', 'Zlib',
]);

const bare = expression => String(expression || '').trim().replace(/^\((.*)\)$/, '$1');

/** The licence a package is used under ('MIT', 'MIT AND Zlib'), or an error when it is not accepted. */
function decideLicense(name, expression, choices = {}) {
  const license = bare(expression);
  if (!license) throw new Error(`${name}: it names no licence`);
  const offered = license.split(' OR ').map(bare);
  let used = license;
  if (offered.length > 1) {
    used = choices[name];
    if (!used) throw new Error(`${name}: choose one of ${license} in third-party-extra.js`);
    if (!offered.includes(used)) throw new Error(`${name}: ${used} is not one of ${license}`);
  }
  const refused = used.split(' AND ').map(bare).filter(id => !ACCEPTED.has(id));
  if (refused.length) throw new Error(`${name}: ${refused.join(', ')} is not an accepted licence`);
  return used;
}

const TEXT_NAME = /^((un)?licen[sc]e|copying|notice|third[-_ ]?party[-_ ]?(notices?|licen[sc]es?))([-._ ]|$)/i;
const NOT_TEXT = /\.(c?js|mjs|ts|json|svg|png|html|css|map)$/i;

/** The licence and notice files of a package, its own folders included: [{ file, text }]. */
function licenseTexts(dir) {
  const found = [];
  const walk = (folder) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(full);
      } else if (TEXT_NAME.test(entry.name) && !NOT_TEXT.test(entry.name)) {
        found.push({ file: path.relative(dir, full).split(path.sep).join('/'), text: fs.readFileSync(full, 'utf8') });
      }
    }
  };
  walk(dir);
  return found.sort((a, b) => (a.file < b.file ? -1 : 1));
}

/** Where the packages inside the bundles are ('node_modules/@lezer/lr'), from esbuild's metafiles. */
function bundledPackages(metafiles) {
  const places = new Set();
  for (const meta of metafiles) {
    for (const output of Object.values(meta.outputs)) {
      for (const input of Object.keys(output.inputs)) {
        // A linked node_modules shows as ../…/node_modules: the place starts at the first one.
        const m = /(?:^|\/)(node_modules\/(?:.*\/node_modules\/)?(?:@[^/]+\/)?[^/]+)\//.exec(input);
        if (m) places.add(m[1]);
      }
    }
  }
  return places;
}

/** Every component the app ships: see describePackages. */
function collectComponents({ appDir, metafiles, extra }) {
  const { packages } = JSON.parse(fs.readFileSync(path.join(appDir, 'package-lock.json'), 'utf8'));
  const places = bundledPackages(metafiles);
  for (const [place, entry] of Object.entries(packages)) {
    // One for another system is in the lockfile but not installed, so not in the app either.
    if (place && !entry.dev && fs.existsSync(path.join(appDir, place, 'package.json'))) places.add(place);
  }
  return describePackages({ appDir, places, extra });
}

/**
 * The packages in `places` and the copied work, sorted by name, with their
 * licences and texts; one error with all the problems when there are any. The
 * phone app's list is made with it too (apps/mobile/scripts/build-licenses.cjs).
 */
function describePackages({ appDir, places, extra }) {
  const problems = [];
  const components = [];
  const add = (component) => {
    try {
      component.used = decideLicense(component.name, component.license, extra.choices);
    } catch (err) {
      problems.push(err.message);
    }
    if (!component.texts.some(f => f.text && f.text.trim())) problems.push(`${component.name}${component.version ? `@${component.version}` : ''}: no licence text (add it to third-party-extra.js, or to build-licenses.cjs for the phone app)`);
    components.push(component);
  };

  for (const place of places) {
    const dir = path.join(appDir, place);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const { name, version } = manifest;
    const license = typeof manifest.license === 'string' ? manifest.license : manifest.license && manifest.license.type;
    const own = licenseTexts(dir);
    const written = extra.texts[`${name}@${version}`];
    add({
      name, version, license, path: place,
      url: `https://www.npmjs.com/package/${name}/v/${version}`,
      texts: own.length || !written ? own : [{ file: 'LICENSE', text: written }],
    });
  }
  for (const { name, license, url, note, text } of extra.copied) {
    add({ name, license, url, note, texts: [{ file: 'LICENSE', text }] });
  }

  if (problems.length) throw new Error(`The licences of what the app ships have problems:\n  ${problems.join('\n  ')}`);
  const key = c => `${c.name.toLowerCase()}@${c.version || ''}@${c.path || ''}`;
  return components.sort((a, b) => (key(a) < key(b) ? -1 : 1));
}

function renderNotices(components, { productName }) {
  const rule = '='.repeat(78);
  const parts = [
    `Third-party notices of ${productName}`,
    '',
    `${productName} includes the software below, each part under its own licence.`,
    'The programs it carries have theirs in files of their own: Electron and',
    'Chromium (FFmpeg included), the GitHub CLI and, on macOS and Linux, herdr-core.',
    '',
  ];
  for (const c of components) {
    const offered = bare(c.license);
    parts.push(rule, `${c.name}${c.version ? ` ${c.version}` : ''}`);
    parts.push(`License: ${c.used}${offered && offered !== c.used ? ` (offered under ${offered})` : ''}`);
    if (c.url) parts.push(c.url);
    if (c.note) parts.push(c.note);
    parts.push(rule, '');
    for (const { file, text } of c.texts) parts.push(`--- ${file}`, '', text.replace(/\r\n/g, '\n').trimEnd(), '');
  }
  return `${parts.join('\n')}\n`;
}

const sbomLicense = license => (/ (AND|OR) /.test(license) ? { expression: license } : { license: { id: license } });

function renderSbom(components, { productName, version, programs }) {
  const entries = components.map(c => ({
    type: 'library',
    'bom-ref': c.path || `copied:${c.name}`,
    name: c.name,
    ...(c.version ? { version: c.version } : {}),
    licenses: [sbomLicense(c.used)],
    ...(c.path ? { purl: `pkg:npm/${c.name.replace(/^@/, '%40')}@${c.version}` } : {}),
  }));
  for (const p of programs) {
    entries.push({ type: 'application', 'bom-ref': p.purl, name: p.name, version: p.version, licenses: [sbomLicense(p.license)], purl: p.purl });
  }
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    version: 1,
    metadata: { component: { type: 'application', 'bom-ref': 'app', name: productName, version } },
    components: entries,
  };
}

/** The programs the app carries, on the system it is built on. */
function shippedPrograms(platform = process.platform) {
  const { HC_VERSION } = require('./after-pack-herdr');
  const { GH_VERSION } = require('./after-pack-gh');
  const electron = require('electron/package.json').version;
  return [
    { name: 'Electron', version: electron, license: 'MIT', purl: `pkg:npm/electron@${electron}` },
    { name: 'GitHub CLI', version: GH_VERSION, license: 'MIT', purl: `pkg:github/cli/cli@v${GH_VERSION}` },
    ...(platform === 'win32' ? [] : [{ name: 'herdr-core', version: HC_VERSION, license: 'Apache-2.0', purl: `pkg:github/herdrdev/herdr-core@v${HC_VERSION}` }]),
  ];
}

/** The metafiles of every public/*-bundle.js, or an error for a bundle without one. */
function readMetafiles(appDir, outDir) {
  const metaDir = path.join(outDir, 'meta');
  const files = fs.existsSync(metaDir) ? fs.readdirSync(metaDir).filter(f => f.endsWith('.json')) : [];
  const metafiles = files.map(f => JSON.parse(fs.readFileSync(path.join(metaDir, f), 'utf8')));
  const described = new Set(metafiles.flatMap(m => Object.keys(m.outputs)).map(f => path.basename(f)));
  const missing = fs.readdirSync(path.join(appDir, 'public')).filter(f => f.endsWith('-bundle.js') && !described.has(f));
  if (missing.length) throw new Error(`${missing.join(', ')}: no metafile says what is inside (npm run bundle writes them in build/licenses/meta)`);
  return metafiles;
}

function buildNotices({ appDir = APP_DIR, outDir = OUT_DIR, extra = require('./third-party-extra'), programs = shippedPrograms() } = {}) {
  // Older ones must not pass for this build's when it stops below.
  for (const file of Object.values(OUTPUTS)) fs.rmSync(path.join(outDir, file), { force: true });
  const { productName, version } = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
  const components = collectComponents({ appDir, metafiles: readMetafiles(appDir, outDir), extra });
  const packages = [...new Set(components.filter(c => c.path).map(c => `${c.name}@${c.version}`))].sort();
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, OUTPUTS.notices), renderNotices(components, { productName }));
  fs.writeFileSync(path.join(outDir, OUTPUTS.packages), `${JSON.stringify(packages, null, 2)}\n`);
  fs.writeFileSync(path.join(outDir, OUTPUTS.sbom), `${JSON.stringify(renderSbom(components, { productName, version, programs }), null, 2)}\n`);
  return components;
}

if (require.main === module) {
  try {
    console.log(`third-party notices: ${buildNotices().length} components`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

module.exports = {
  OUT_DIR, OUTPUTS, decideLicense, licenseTexts, bundledPackages, collectComponents, describePackages, renderNotices, renderSbom, shippedPrograms, buildNotices,
};
