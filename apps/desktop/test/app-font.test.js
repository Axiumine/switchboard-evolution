const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SettingsModel = require('../public/settings-model');

// The app's fonts in a page (public/app-font.js and app-font.css).
const APP = path.join(__dirname, '..');
const PUBLIC = path.join(APP, 'public');
const read = name => fs.readFileSync(path.join(PUBLIC, name), 'utf8');
const source = read('app-font.js');

/** app-font.js in a window of its own, with a localStorage shared by the windows of one test. */
function openWindow(storage = new Map()) {
  const props = new Map();
  const attributes = new Map();
  const events = [];
  const listeners = {};
  const fontListeners = {};
  const window = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    dispatchEvent: event => events.push(event.type),
  };
  const context = vm.createContext({
    window,
    document: {
      documentElement: {
        style: { setProperty: (k, v) => props.set(k, v), removeProperty: k => props.delete(k) },
        setAttribute: (k, v) => attributes.set(k, v),
        removeAttribute: k => attributes.delete(k),
      },
      fonts: { addEventListener: (type, fn) => { fontListeners[type] = fn; } },
    },
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k),
    },
    CustomEvent: class { constructor(type) { this.type = type; } },
    console,
  });
  vm.runInContext(source, context);
  return {
    api: window.AppFont, props, attributes, events, storage,
    fire: (key, newValue) => listeners.storage?.({ key, newValue }),
    fontsLoaded: () => fontListeners.loadingdone?.(),
  };
}

test('the default sets nothing, so the app looks as it always has', () => {
  const { api, props, attributes, events, storage } = openWindow();
  api.sync({});
  api.sync({ uiFont: 'default', codeFont: 'no-such-font' });
  for (const bad of [null, '', 'toString', "x'; color: red"]) assert.equal(api.normalize('codeFont', bad), 'default', String(bad));
  assert.deepEqual([props.size, attributes.size, events.length, storage.size], [0, 0, 0, 0]);
});

test('a font is painted at once, kept for the next windows, and the default clears both', () => {
  const storage = new Map();
  const first = openWindow(storage);
  first.api.apply('uiFont', 'inter');
  first.api.apply('codeFont', 'jetbrainsMono');
  assert.match(first.props.get('--ui-font'), /^'Inter Variable'/);
  assert.match(first.props.get('--mono-font'), /^'JetBrains Mono Variable'.*monospace$/);
  assert.equal(first.attributes.get('data-code-font'), 'jetbrainsMono');
  assert.deepEqual(first.events, ['app-font-changed', 'app-font-changed']);
  const second = openWindow(storage);
  assert.equal(second.props.get('--mono-font'), first.props.get('--mono-font'), 'a window opened later starts with it');
  first.api.apply('uiFont', 'default');
  first.api.apply('codeFont', 'default');
  assert.deepEqual([first.props.size, first.attributes.size, storage.size], [0, 0, 0]);
});

test('a change in another window reaches this one, and a font that arrives is announced', () => {
  const w = openWindow();
  w.fire('switchboard-e.codeFont', 'firaCode');
  assert.equal(w.api.current('codeFont'), 'firaCode');
  assert.equal(w.api.current('uiFont'), 'default');
  w.fire('switchboard-e.codeFont', null);
  assert.equal(w.props.size, 0);
  w.events.length = 0;
  w.fontsLoaded();
  assert.deepEqual(w.events, ['app-font-changed']);
});

test('at start the saved settings win over the copies', () => {
  const storage = new Map([['switchboard-e.uiFont', 'inter'], ['switchboard-e.codeFont', 'firaCode']]);
  const w = openWindow(storage);
  w.api.sync({ codeFont: 'vscode' });
  assert.equal(w.api.current('uiFont'), 'default');
  assert.equal(w.api.current('codeFont'), 'vscode');
  assert.deepEqual([...storage], [['switchboard-e.codeFont', 'vscode']]);
});

test('the settings: the catalog offers the fonts the page has, global only, unknown values fall back', () => {
  const { api } = openWindow();
  for (const key of api.SETTINGS) {
    const field = SettingsModel.FIELDS.find(f => f.key === key);
    assert.deepEqual(field.choices.map(c => c.value), [...api.choices(key)], key);
    assert.equal(field.default, 'default');
    for (const { value } of field.choices) assert.equal(SettingsModel.validateGlobalPatch({ [key]: value }).ok, true, `${key} ${value}`);
    assert.equal(SettingsModel.validateGlobalPatch({ [key]: 'comic' }).ok, false);
    assert.equal(SettingsModel.validateFolderPatch({ [key]: 'default' }).ok, false);
    assert.equal(SettingsModel.effectiveGlobalValues({}, {})[key], 'default');
    assert.equal(SettingsModel.effectiveGlobalValues({ [key]: 'gone' }, {})[key], 'default');
  }
});

test('every font the app carries is declared by a sheet it ships, with its licence', () => {
  const sheet = read('app-font.css');
  const manifest = require('../package.json');
  const imports = [...sheet.matchAll(/@import url\('([^']+)'\)/g)].map(m => path.join(PUBLIC, m[1]));
  const declared = new Set(imports.flatMap(file => [...fs.readFileSync(file, 'utf8').matchAll(/font-family: '([^']+)'/g)].map(m => m[1])));
  const wanted = [...source.matchAll(/'([^']+ Variable)'/g)].map(m => m[1]);
  assert.deepEqual([...declared].sort(), [...new Set(wanted)].sort());
  for (const file of imports) {
    const name = /@fontsource-variable\/[a-z-]+/.exec(file.split(path.sep).join('/'))[0];
    assert.ok(manifest.dependencies[name], `${name} is not a production dependency, so a build would not have it`);
    assert.equal(require(path.join(APP, 'node_modules', name, 'package.json')).license, 'OFL-1.1');
  }
});

const pages = fs.readdirSync(PUBLIC).filter(name => name.endsWith('.html') && read(name).includes('src="accent.js"'));

test('every page of the app loads the fonts in its head', () => {
  assert.ok(pages.length >= 7);
  for (const page of pages) {
    const head = read(page).split('</head>')[0];
    assert.ok(head.includes('href="app-font.css"'), page);
    assert.ok(head.indexOf('src="app-font.js"') > head.lastIndexOf('.css">'), `${page}: app-font.js after the style sheets`);
  }
});

test('the style sheets draw every font from --ui-font or --mono-font', () => {
  // The PowerPoint preview is a sandboxed page, which cannot load the app's fonts.
  const sheets = fs.readdirSync(PUBLIC).filter(name => name.endsWith('.css') && !['app-font.css', 'pptx-preview.css'].includes(name));
  const bare = [];
  for (const sheet of sheets) {
    for (const [declaration, value] of read(sheet).matchAll(/(?<![-\w])font(?:-family)?\s*:\s*([^;{}]+)/g)) {
      if (!/var\(--(?:ui|mono)-font,|inherit\s*$/.test(value)) bare.push(`${sheet}: ${declaration}`);
    }
  }
  assert.deepEqual(bare, []);
});

test('the terminals keep their own font', () => {
  for (const script of ['terminal-manager.js', 'task-runner.js']) {
    const fonts = read(script).match(/fontFamily:.*$/gm);
    assert.ok(fonts && fonts.length, script);
    for (const font of fonts) assert.doesNotMatch(font, /var\(|AppFont/, script);
  }
  const rules = read('app-font.css').replace(/\/\*[\s\S]*?\*\//g, '').split('}').filter(rule => /xterm|terminal/.test(rule));
  // The one rule that names them gives them back what the page's rule takes away.
  assert.deepEqual(rules.map(rule => rule.trim()), [':where(:root[data-code-font]) :where(.xterm) { font-variant-ligatures: normal;']);
});
