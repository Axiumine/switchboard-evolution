// license-documents.js: the licences the app shows, where each system's app has
// them (after-pack-licenses.js puts them there) and where the source does. The
// window asks for a document by its id, never by a path.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createLicenseDocuments, ABOUT } = require('../license-documents');
const pkg = require('../package.json');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** The documents of an app in a folder of its own: `files` are written under it. */
function documents(t, { platform = 'darwin', packaged = true, files = [], openPath = async () => '' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'license-documents-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const file of files) write(path.join(root, file), `text of ${file}`);
  const docs = createLicenseDocuments({
    packaged, platform, openPath,
    resourcesPath: path.join(root, 'resources'),
    execDir: path.join(root, 'exec'),
    appDir: path.join(root, 'repo', 'apps', 'desktop'),
  });
  return { docs, root };
}

const LICENSES = ['LICENSE.txt', 'SWITCHBOARD-DOCTLY.txt', 'THIRD-PARTY-NOTICES.txt'].map(f => `resources/licenses/${f}`);
const HERDR = ['LICENSE', 'THIRD-PARTY-NOTICES'].map(f => `resources/licenses/herdr-core/${f}`);
const BESIDE = ['exec/LICENSE.electron.txt', 'exec/LICENSES.chromium.html'];
const PACKED = {
  darwin: [...LICENSES, ...HERDR, 'resources/bin/gh.LICENSE', 'resources/licenses/electron/LICENSE', 'resources/licenses/electron/LICENSES.chromium.html'],
  linux: [...LICENSES, ...HERDR, 'resources/bin/gh.LICENSE', ...BESIDE],
  win32: [...LICENSES, 'resources/bin/gh.LICENSE', ...BESIDE],
};

test('every document is found where the packed app of each system has it', (t) => {
  for (const [platform, files] of Object.entries(PACKED)) {
    const { docs } = documents(t, { platform, files });
    const list = docs.list();
    assert.deepEqual(list.filter(d => !d.available), [], platform);
    assert.equal(list.length, files.length, `${platform}: a file no document shows, or the other way round`);
    const texts = list.filter(d => d.kind === 'text').map(d => docs.read(d.id).text);
    assert.equal(new Set(texts).size, texts.length, `${platform}: two documents show one file`);
  }
});

test('the list starts with the app and Switchboard by Doctly, and tells the window no path', (t) => {
  const { docs, root } = documents(t, { files: PACKED.darwin });
  assert.deepEqual(docs.list().slice(0, 2).map(d => d.id), ['product', 'doctly']);
  assert.match(docs.list()[1].title, /Doctly/);
  assert.ok(!JSON.stringify(docs.list()).includes(root));
});

test('there is no herdr-core on Windows, so none of its documents', (t) => {
  const { docs } = documents(t, { platform: 'win32', files: PACKED.win32 });
  assert.ok(docs.list().every(d => !d.id.startsWith('herdr-core')));
  assert.ok(docs.read('herdr-core').error);
});

test('from the source, the documents come from the repository, and one it does not have says so', (t) => {
  const { docs } = documents(t, {
    packaged: false,
    files: ['repo/LICENSE', 'repo/apps/desktop/LICENSE', 'repo/apps/desktop/node_modules/electron/dist/LICENSE'],
  });
  assert.equal(docs.read('product').text, 'text of repo/LICENSE');
  assert.equal(docs.read('doctly').text, 'text of repo/apps/desktop/LICENSE');
  assert.equal(docs.read('electron').text, 'text of repo/apps/desktop/node_modules/electron/dist/LICENSE');
  assert.equal(docs.list().find(d => d.id === 'third-party').available, false);
  assert.match(docs.read('third-party').error, /not in this copy of the app/);
});

test('only the known ids are read: no path, no property of an object, nothing else', (t) => {
  const { docs } = documents(t, { files: PACKED.darwin });
  for (const id of ['../LICENSE', '/etc/passwd', 'licenses/LICENSE.txt', '__proto__', 'constructor', '', null, undefined, {}, ['doctly']]) {
    assert.deepEqual(docs.read(id), { error: 'There is no such document.' }, String(id));
  }
});

test('Chromium\'s page opens outside the app, and only that one', async (t) => {
  const opened = [];
  const { docs, root } = documents(t, { files: PACKED.darwin, openPath: async (file) => { opened.push(file); return ''; } });
  assert.equal(docs.list().find(d => d.id === 'chromium').kind, 'page');
  assert.ok(docs.read('chromium').error, 'its 19 MB of HTML are not read into the window');
  assert.deepEqual(await docs.open('chromium'), { ok: true });
  assert.deepEqual(opened, [path.join(root, 'resources/licenses/electron/LICENSES.chromium.html')]);
  for (const id of ['doctly', '/etc/passwd', '__proto__']) assert.ok((await docs.open(id)).error, id);
  assert.equal(opened.length, 1);
});

test('a page that is missing or cannot be opened says why', async (t) => {
  const missing = documents(t, { openPath: async () => assert.fail('nothing to open') });
  assert.match((await missing.docs.open('chromium')).error, /not in this copy of the app/);
  const failing = documents(t, { files: PACKED.darwin, openPath: async () => 'No application' });
  assert.deepEqual(await failing.docs.open('chromium'), { error: 'No application' });
});

test('the About panel, the app\'s copyright and Settings name Doctly and say the project is independent', () => {
  assert.equal(ABOUT.copyright, pkg.build.copyright);
  assert.equal(ABOUT.credits, 'Switchboard Evolution is based on Switchboard by Doctly. Copyright © 2025 Doctly. Used under the MIT License. '
    + 'This is an independent project, not affiliated with or endorsed by Doctly.');
  assert.ok(read('public/settings-panel.js').includes(ABOUT.credits));
  assert.match(read('main.js'), /app\.setAboutPanelOptions\(\{[^}]*\.\.\.ABOUT/);
});

test('Settings and the app menu open the licences, and a phone cannot ask for them', () => {
  const panel = read('public/settings-panel.js');
  assert.match(panel, /<div class="settings-section-title">About &amp; licenses<\/div>/);
  assert.ok(panel.indexOf('About &amp; licenses') < panel.indexOf('<div class="settings-section-title">Support</div>'));
  assert.match(panel, /#sv-licenses-btn'\)[\s\S]{0,120}openLicensesDialog/);
  const page = read('public/index.html');
  assert.ok(page.includes('<script src="licenses-dialog.js"></script>'));
  const main = read('main.js');
  assert.match(main, /label: 'Licenses…'/);
  const preload = read('preload.js');
  for (const channel of ['license-documents-list', 'license-documents-read', 'license-documents-open']) {
    assert.ok(main.includes(`ipcMain.handle('${channel}'`), channel);
    assert.ok(preload.includes(`ipcRenderer.invoke('${channel}'`), channel);
    assert.ok(!read('remote-api.js').includes(channel), channel);
  }
  assert.ok(main.includes('\'show-licenses\'') && preload.includes('\'show-licenses\''));
});
