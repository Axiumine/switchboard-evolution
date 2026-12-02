// app-themes.js (packages/shared): the themes of the whole app, the mapping of
// the app's palette onto them and the palettes of regions, terminal and editors.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const A = require('../public/app-themes');
const SettingsModel = require('../public/settings-model');

const PUBLIC = path.join(__dirname, '../public');
const SHARED = path.join(__dirname, '../../../packages/shared');
const themes = A.listAppThemes().map(t => A.getAppTheme(t.id));
const theme = id => A.getAppTheme(id);
const contrast = A.contrastRatio;

// The keys every theme sets.
const COLOR_KEYS = ['editor.background', 'editor.foreground', 'editor.selectionBackground', 'sideBar.background', 'sideBar.foreground',
  'activityBar.background', 'activityBar.foreground', 'statusBar.background', 'statusBar.foreground', 'tab.activeBackground',
  'tab.inactiveBackground', 'titleBar.activeBackground', 'editorGroupHeader.tabsBackground', 'panel.background', 'input.background',
  'button.background', 'focusBorder'];
const SYNTAX_KEYS = ['comment', 'keyword', 'control', 'string', 'number', 'constant', 'function', 'variable', 'type', 'operator',
  'tag', 'attribute', 'regex', 'invalid'];
const TERMINAL_KEYS = ['background', 'foreground', 'cursor', 'cursorAccent', 'selectionBackground', 'selectionInactiveBackground',
  ...['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']
    .flatMap(c => [c, `bright${c[0].toUpperCase()}${c.slice(1)}`])];

/** Every string in a palette. */
function strings(value, at = '', out = []) {
  if (typeof value === 'string') out.push([at, value]);
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) strings(v, `${at}.${k}`, out);
  return out;
}

test('the 41 themes are there, built-in first, each complete', () => {
  const list = A.listAppThemes();
  assert.equal(list.length, 41);
  assert.equal(new Set(list.map(t => t.id)).size, 41);
  assert.deepEqual(list.map(t => t.category), [...Array(17).fill('builtin'), ...Array(24).fill('community')]);
  assert.ok(!list.some(t => t.id === A.DEFAULT_THEME_ID));
  for (const t of themes) {
    assert.ok(t.name, t.id);
    assert.ok(['dark', 'light', 'hcDark', 'hcLight'].includes(t.type), t.id);
    for (const key of COLOR_KEYS) assert.ok(t.colors[key], `${t.id}: ${key}`);
    for (const [key, value] of Object.entries(t.colors)) assert.ok(A.parseColor(value), `${t.id}: ${key} ${value}`);
    assert.deepEqual(Object.keys(t.syntax), SYNTAX_KEYS, t.id);
    for (const value of Object.values(t.syntax)) assert.ok(A.parseColor(value), `${t.id}: ${value}`);
    assert.equal(t.ansi.length, 16, t.id);
    for (const value of t.ansi) assert.match(value, /^#[0-9a-f]{6}([0-9a-f]{2})?$/, t.id);
    assert.ok(Object.isFrozen(t) && Object.isFrozen(t.colors), t.id);
  }
  assert.equal(A.getAppTheme('nope'), null);
  assert.equal(A.getAppTheme(undefined), null);
  assert.equal(A.getAppTheme('__proto__'), null);
  assert.deepEqual(themes.filter(A.isLight).map(t => t.type).filter(t => t !== 'light'), ['hcLight']);
});

test('every theme has its source and licence on record, and the notices travel with the data', () => {
  const doc = fs.readFileSync(path.join(SHARED, 'THEME-LICENSES.md'), 'utf8');
  for (const t of themes) assert.ok(doc.includes(`| ${t.name} | [`), t.name);
  for (const holder of ['Microsoft Corporation', 'Binaryify', 'Dracula Theme', 'Primer', 'Catppuccin', 'Enkia', 'Sven Greb', 'JD',
    'Sarah Drasner', 'Ike Ku', 'Rosé Pine', 'Robb Owen', 'Ethan Schoonover', 'Chris Kempson', 'Colorsublime', 'Doctly']) {
    assert.ok(doc.includes(holder), `THEME-LICENSES.md: ${holder}`);
    assert.ok(A.LICENSE_NOTICES.includes(holder), `LICENSE_NOTICES: ${holder}`);
  }
  assert.match(A.LICENSE_NOTICES, /Permission is hereby granted/);
  // Its redistribution is not clearly allowed.
  assert.ok(!themes.some(t => t.id === 'palenight'), 'Palenight stays out');
  assert.doesNotMatch(A.LICENSE_NOTICES, /Palenight/);
});

test('both apps list the themes\' notices among their licences', () => {
  const copied = require('../scripts/third-party-extra').copied.find(c => c.name === 'Colour themes');
  assert.equal(copied.text, A.LICENSE_NOTICES);
  const phone = fs.readFileSync(path.join(__dirname, '../../mobile/src/licenses/licenses.generated.ts'), 'utf8');
  assert.ok(phone.includes(JSON.stringify(A.LICENSE_NOTICES.trimEnd())), 'run npm run build-licenses in apps/mobile');
});

test('colours are read in every format, and nothing else is', () => {
  const is = (text, r, g, b, a = 1) => {
    const c = A.parseColor(text);
    assert.ok(c, text);
    assert.deepEqual([c.r, c.g, c.b, Math.round(c.a * 100) / 100], [r, g, b, a], text);
  };
  is('#abc', 170, 187, 204);
  is('#abc8', 170, 187, 204, 0.53);
  is('#AABBCC', 170, 187, 204);
  is('#aabbcc80', 170, 187, 204, 0.5);
  is('rgb(1, 2, 3)', 1, 2, 3);
  is('rgba(1,2,3,0.25)', 1, 2, 3, 0.25);
  is('rgb(1 2 3)', 1, 2, 3);
  is('rgb(1 2 3 / 40%)', 1, 2, 3, 0.4);
  is('rgb(100% 0% 50%)', 255, 0, 128);
  is('hsl(0, 100%, 50%)', 255, 0, 0);
  is('hsla(120, 100%, 25%, 0.5)', 0, 128, 0, 0.5);
  is('hsl(240deg 100% 50% / .2)', 0, 0, 255, 0.2);
  is('hsl(0.5turn 100% 50%)', 0, 255, 255);
  is('white', 255, 255, 255);
  is('Black', 0, 0, 0);
  is('transparent', 0, 0, 0, 0);
  for (const bad of ['', 'red', '#ab', '#abcde', 'var(--accent)', 'currentColor', 'rgb(from var(--accent) r g b / 0.2)',
    'rgb(var(--x))', 'hsl(${h}, 78%, 72%)', 'rgb(1, 2)', 'inherit', null, 4]) assert.equal(A.parseColor(bad), null, String(bad));
});

test('the default theme changes nothing', () => {
  assert.equal(A.getAppTheme(A.DEFAULT_THEME_ID), null);
  assert.equal(A.isLight(null), false);
  const recolor = A.createRecolor(null);
  const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');
  assert.equal(recolor.text(css), css);
  for (const value of ['#111118', 'rgba(255,255,255,0.06)', 'white', '#8088ff', 'var(--accent)']) assert.equal(recolor.color(value), value);
  assert.equal(A.regionColors(null), null);
  assert.equal(A.terminalPalette(null), null);
  assert.equal(A.editorPalette(null), null);
});

test('one colour: notation kept, alpha kept, what is not a literal colour left alone', () => {
  const light = A.createRecolor(theme('light-modern'));
  for (const same of ['var(--accent)', 'currentColor', 'transparent', 'rgb(from var(--accent) r g b / 0.3)', 'none', '#0000',
    'rgba(255,255,255,0)', '1px solid #fff', '#000']) assert.equal(light.color(same), same);
  assert.equal(light.color(undefined), undefined);
  assert.match(light.color('#111118'), /^#[0-9a-f]{6}$/);
  assert.match(light.color('#11111880'), /^#[0-9a-f]{8}$/);
  assert.match(light.color('rgb(17, 17, 24)'), /^rgb\(\d+, \d+, \d+\)$/);
  assert.match(light.color('hsl(240, 17%, 8%)'), /^rgb\(/);
  assert.equal(light.color('#111118'), '#ffffff', 'the window takes the editor background');
  assert.equal(light.color('#d0d0e8'), light.color('#d0d0e8'));
  assert.equal(A.createRecolor(theme('light-modern')), light, 'kept');
});

test('overlays follow the text colour, shadows stay black and soften on light themes', () => {
  const dark = A.createRecolor(theme('solarized-dark'));
  const light = A.createRecolor(theme('light-modern'));
  const overlay = A.parseColor(light.color('rgba(255,255,255,0.06)'));
  assert.ok(overlay.r < 100 && Math.abs(overlay.a - 0.06) < 0.001, 'dark overlay on a light theme');
  assert.equal(dark.color('rgba(0,0,0,0.4)'), 'rgba(0,0,0,0.4)');
  assert.equal(light.color('rgba(0,0,0,0.4)'), 'rgba(0, 0, 0, 0.18)');
});

test('high contrast themes draw their borders', () => {
  for (const id of ['hc-black', 'hc-light']) {
    const recolor = A.createRecolor(theme(id));
    const border = theme(id).colors.contrastBorder;
    for (const value of ['rgba(255,255,255,0.06)', '#363642']) {
      assert.equal(A.parseColor(recolor.color(value, 'borderColor')).a, 1);
      assert.equal(recolor.text(`a { border-top: 1px solid ${value}; }`), `a { border-top: 1px solid ${recolor.color(value, 'border')}; }`);
      assert.deepEqual(A.parseColor(recolor.color(value, 'border-top-color')), A.parseColor(border), `${id} ${value}`);
    }
    assert.notDeepEqual(A.parseColor(recolor.color('#363642', 'background')), A.parseColor(border));
    assert.equal(A.regionColors(theme(id)).border, border);
  }
});

test('a style sheet: only colours in values change', () => {
  const recolor = A.createRecolor(theme('light-modern'));
  const kept = [
    '#add .white, #fff:hover { white-space: nowrap; }',
    'a { background-image: url(data:image/svg+xml;utf8,<svg fill="#fff"/>); }',
    'a { content: "#fff white"; font-family: Arial Black, "Snow White"; font: 12px Black Ops; }',
    '/* #111118 white */ a { color: var(--x); border-color: rgb(from var(--accent) r g b / 0.4); }',
    '.tabs { mask-image: linear-gradient(to right, #000 28px, transparent); --mono-font: Courier, Arial Black; }',
    '.black-box { animation: fade-to-black 1s; outline-color: currentColor; }',
    '@import url("a.css");',
  ];
  for (const css of kept) assert.equal(recolor.text(css), css);
  const out = recolor.text('@media (max-width: 1px) { a:hover { color: #d0d0e8 !important; box-shadow: 0 0 2px rgba(0,0,0,.4) } }');
  assert.match(out, /^@media \(max-width: 1px\) \{ a:hover \{ color: #[0-9a-f]{6} !important; box-shadow: 0 0 2px rgba\(0, 0, 0, 0\.18\) \} \}$/);
  assert.equal(recolor.text('a { color: color-mix(in srgb, var(--accent) 70%, white); }'),
    `a { color: color-mix(in srgb, var(--accent) 70%, ${recolor.color('white')}); }`);
  assert.equal(recolor.text('color: #d0d0e8; background: #111118'), `color: ${recolor.color('#d0d0e8')}; background: #ffffff`);
  assert.equal(recolor.text('0 0 4px #111118'), '0 0 4px #ffffff');
  assert.equal(recolor.text('a { color: var(--x, var(--y, #111118)); }'), 'a { color: var(--x, var(--y, #ffffff)); }');
  assert.equal(recolor.text('.d { color-scheme: dark; }'), '.d { color-scheme: light; }');
  assert.equal(A.createRecolor(theme('dracula')).text('.d { color-scheme: dark; }'), '.d { color-scheme: dark; }');
  assert.equal(recolor.text(':root { --accent: #8088ff; }'), `:root { --accent: ${A.accentOf(theme('light-modern'))}; }`);
});

test('a style sheet: readable text on solid fills, literal white boxes kept', () => {
  const recolor = A.createRecolor(theme('light-modern'));
  // The theme's blue accent is dark: white text stays on it, also in the hover rule.
  assert.equal(recolor.text('.b { background: var(--accent); color: #fff; } .b:hover { color: white; }'),
    '.b { background: var(--accent); color: #ffffff; } .b:hover { color: #ffffff; }');
  // A light accent takes dark text.
  assert.match(A.createRecolor(theme('ayu-mirage')).text('.b { color: #fff; background: var(--accent); }'), /color: #111118;/);
  const chip = recolor.text('.c { color: #171717; background: #eaa549; }');
  const [, color, background] = /color: (#\w+); background: (#\w+)/.exec(chip);
  assert.ok(contrast(color, background) >= 3, chip);
  const paper = '.qr { background: #fff; color: #000; }';
  assert.equal(recolor.text(paper), paper);
  // A tint of the accent is no solid fill: white text on it follows the theme.
  assert.match(recolor.text('.t { background: rgb(from var(--accent) r g b / 0.2); color: #fff; }'),
    new RegExp(`color: ${recolor.color('#fff')};`));
});

test('every style sheet of the app keeps its shape in every theme', () => {
  const sheets = fs.readdirSync(PUBLIC).filter(f => f.endsWith('.css')).map(f => fs.readFileSync(path.join(PUBLIC, f), 'utf8'));
  const shape = css => css.replace(/color-scheme:\s*(?:dark|light)|#[0-9a-fA-F]{3,8}(?![-\w])|(?:rgb|rgba|hsl|hsla)\((?!from)[^()]*\)|(?<![-\w.#])(?:white|black)(?![-\w(])/g, 'C');
  for (const t of themes) {
    const recolor = A.createRecolor(t);
    for (const css of sheets) assert.equal(shape(recolor.text(css)), shape(css), t.id);
  }
});

test('every theme: main text reads at 4.5:1 and dim text at 3:1 on the app\'s surfaces', () => {
  const surfaces = ['#111118', '#14141a', '#18181f', '#1e1e2e'];
  for (const t of themes) {
    const { color } = A.createRecolor(t);
    for (const surface of surfaces) {
      for (const text of ['#e0e0e0', '#d0d0e0', '#d0d0e8', '#fff']) {
        const got = contrast(color(text), color(surface));
        assert.ok(got >= 4.5, `${t.id}: ${text} on ${surface} is ${got.toFixed(2)}`);
      }
      for (const dim of ['#6a6a80', '#6f6f84', '#7a7a90', '#8a8aa0', '#9090a8', '#b0b0c4']) {
        const got = contrast(color(dim), color(surface));
        assert.ok(got >= 3, `${t.id}: ${dim} on ${surface} is ${got.toFixed(2)}`);
      }
      // Status and link colours stay readable too, and keep their hue.
      for (const status of ['#3ecf5a', '#e05070', '#f0a050', '#8fa7e8', '#4fc3f7', '#4caf8f', '#e06c75']) {
        const got = contrast(color(status), color(surface));
        assert.ok(got >= 3, `${t.id}: ${status} on ${surface} is ${got.toFixed(2)}`);
      }
    }
    assert.deepEqual(A.parseColor(color('#111118')), A.parseColor(t.colors['editor.background']), t.id);
    const green = A.parseColor(color('#3ecf5a'));
    assert.ok(green.g > green.r && green.g > green.b, `${t.id}: green stays green`);
    const red = A.parseColor(color('#e05070'));
    assert.ok(red.r > red.g && red.r > red.b, `${t.id}: red stays red`);
  }
});

test('accent: each theme has its own', () => {
  assert.equal(A.DEFAULT_ACCENT, SettingsModel.ACCENT_DEFAULT);
  assert.equal(A.accentOf(theme('dracula')), '#ff79c6');
  assert.equal(A.accentOf(null), A.DEFAULT_ACCENT);
  for (const t of themes) {
    const accent = A.accentOf(t);
    assert.match(accent, /^#[0-9a-f]{6}$/, t.id);
    assert.ok(contrast(accent, t.colors['editor.background']) >= 3, `${t.id}: accent ${accent}`);
    assert.equal(A.createRecolor(t).color('#8088ff'), accent, t.id);
    assert.ok(contrast(A.readableOn(accent), accent) >= 3, `${t.id}: text on ${accent}`);
  }
});

test('regions: every colour there, text readable on its region', () => {
  for (const t of themes) {
    const r = A.regionColors(t);
    for (const [at, value] of strings(r)) assert.ok(value === 'transparent' || A.parseColor(value), `${t.id}${at}: ${value}`);
    assert.equal(r.sidebar.background, t.colors['sideBar.background']);
    assert.equal(r.statusBar.background, t.colors['statusBar.background']);
    for (const name of ['sidebar', 'activityBar', 'titlebar', 'statusBar', 'panel', 'widget', 'input']) {
      const got = contrast(r[name].foreground, r[name].background);
      assert.ok(r[name].border, `${t.id} ${name}`);
      assert.ok(got >= 2.99, `${t.id}: ${name} text ${got.toFixed(2)}`);
      assert.equal(A.parseColor(r[name].background).a, 1, `${t.id}: ${name} background is opaque`);
    }
    for (const value of [r.background, r.tabs.bar, r.tabs.activeBackground, r.tabs.inactiveBackground, r.button.background]) {
      assert.equal(A.parseColor(value).a, 1, `${t.id}: ${value} is opaque`);
    }
    for (const side of ['active', 'inactive']) assert.ok(contrast(r.tabs[`${side}Foreground`], r.tabs[`${side}Background`]) >= 2.99, `${t.id}: ${side} tab`);
    for (const key of ['border', 'focus', 'accent', 'mutedForeground']) assert.ok(r[key], `${t.id}: ${key}`);
  }
  assert.equal(A.regionColors(theme('dracula')).tabs.activeBorder, '#ff79c6');
});

test('terminal: a whole xterm theme with the published ANSI colours', () => {
  for (const t of themes) {
    const p = A.terminalPalette(t);
    for (const key of TERMINAL_KEYS) assert.ok(A.parseColor(p[key]), `${t.id}: ${key} ${p[key]}`);
    assert.equal(p.red, t.ansi[1]);
    assert.equal(p.brightWhite, t.ansi[15]);
    assert.equal(!!p.selectionForeground, t.type.startsWith('hc'), t.id);
  }
  assert.equal(A.terminalPalette(theme('dracula')).background, '#282a36');
  assert.equal(A.terminalPalette(theme('dark-modern')).background, '#181818', 'terminal.background when the theme sets it');
});

test('editor: colours, token styles and rules whose tags Lezer knows', async () => {
  const { tags, tagHighlighter } = await import('@lezer/highlight');
  for (const t of themes) {
    const p = A.editorPalette(t);
    for (const [at, value] of strings(p)) {
      if (at.includes('.tags.') || /font|textDecoration/.test(at)) continue;
      assert.ok(A.parseColor(value), `${t.id}${at}: ${value}`);
    }
    assert.equal(p.background, t.colors['editor.background']);
    assert.equal(p.dark, !A.isLight(t));
    assert.ok(A.parseColor(p.lineHighlight).a < 1, `${t.id}: the line highlight lets the selection show`);
    assert.deepEqual(Object.keys(p.tokens), SYNTAX_KEYS);
    assert.deepEqual(p.tokens.comment, { color: t.syntax.comment, fontStyle: 'italic' });
    const named = [];
    for (const rule of p.rules) {
      const found = A.lezerTags(rule.tags, tags);
      found.forEach((tag, i) => assert.ok(tag, `${rule.tags[i]}`));
      named.push(...rule.tags);
    }
    assert.equal(new Set(named).size, named.length, 'a tag has one rule');
    tagHighlighter(p.rules.map((rule, i) => ({ tag: A.lezerTags(rule.tags, tags), class: String(i) })));
  }
});

test('classic scripts: the data, then the themes, then the settings', () => {
  const window = {};
  const context = vm.createContext({ window });
  for (const file of ['app-theme-data.js', 'app-themes.js', 'session-config.js', 'settings-model.js']) {
    vm.runInContext(fs.readFileSync(path.join(PUBLIC, file), 'utf8'), context);
  }
  assert.equal(window.AppThemes.listAppThemes().length, 41);
  assert.equal(window.SettingsModel.APP_THEME_CHOICES.length, 42);
  const page = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  const order = ['app-theme-data.js', 'app-themes.js', 'settings-model.js'].map(f => page.indexOf(`<script src="${f}"></script>`));
  assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], 'index.html loads them in that order');
});

test('the appTheme setting: one global choice, unknown values fall back', () => {
  const field = SettingsModel.FIELDS.find(f => f.key === 'appTheme');
  assert.deepEqual([field.tab, field.section, field.kind, field.label, field.default, field.folder],
    ['application', 'Application', 'choice', 'Theme', 'switchboard', false]);
  assert.deepEqual(field.choices[0], { value: 'switchboard', label: 'Switchboard (default)' });
  assert.deepEqual(field.choices.slice(1), A.listAppThemes().map(t => ({ value: t.id, label: t.name })));
  const keys = SettingsModel.FIELDS.map(f => f.key);
  assert.equal(keys.indexOf('accentColor') - keys.indexOf('appTheme'), 1);
  assert.ok(!keys.includes('terminalTheme'), 'one theme setting, for the terminals too');
  assert.deepEqual(SettingsModel.validateGlobalPatch({ appTheme: 'nord' }), { ok: true, patch: { appTheme: 'nord' } });
  assert.equal(SettingsModel.validateGlobalPatch({ appTheme: 'nope' }).ok, false);
  assert.equal(SettingsModel.validateFolderPatch({ appTheme: 'nord' }).ok, false);
  assert.equal(SettingsModel.effectiveGlobalValues({}, {}).appTheme, 'switchboard');
  assert.equal(SettingsModel.effectiveGlobalValues({ appTheme: 'nord' }, {}).appTheme, 'nord');
  assert.equal(SettingsModel.effectiveGlobalValues({ appTheme: 'gone' }, {}).appTheme, 'switchboard');
});

test('the accent color shows only with the Switchboard theme', () => {
  const accent = SettingsModel.FIELDS.find(f => f.key === 'accentColor');
  for (const values of [{ appTheme: 'switchboard' }, { appTheme: 'gone' }, {}, null]) {
    assert.equal(SettingsModel.isFieldShown(accent, values), true, JSON.stringify(values));
  }
  for (const t of themes) assert.equal(SettingsModel.isFieldShown(accent, { appTheme: t.id }), false, t.id);
  for (const field of SettingsModel.FIELDS.filter(f => f !== accent)) {
    assert.equal(SettingsModel.isFieldShown(field, { appTheme: 'dracula' }), true, field.key);
  }
});

test('a former Terminal Theme choice becomes the Theme, once', () => {
  const moved = {
    ghostty: 'ghostty', tokyoNight: 'tokyo-night', catppuccinMocha: 'catppuccin-mocha',
    dracula: 'dracula', nord: 'nord', solarizedDark: 'solarized-dark',
  };
  for (const [old, id] of Object.entries(moved)) {
    const stored = { terminalTheme: old, accentColor: '#2fc4b2' };
    assert.deepEqual(SettingsModel.migrateTheme(stored), { ...stored, appTheme: id }, old);
    assert.ok(A.getAppTheme(id), id);
  }
  for (const stored of [null, {}, { terminalTheme: 'switchboard' }, { terminalTheme: 'nope' }, { terminalTheme: '__proto__' },
    { terminalTheme: 'nord', appTheme: 'switchboard' }, { terminalTheme: 'nord', appTheme: 'dracula' }]) {
    assert.equal(SettingsModel.migrateTheme(stored), null, JSON.stringify(stored));
  }
  // The app moves it as it starts, before a window takes its colours.
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const at = main.indexOf('SettingsModel.migrateTheme(');
  assert.ok(at > 0 && at < main.indexOf('windowTheme.apply();', at));
});
