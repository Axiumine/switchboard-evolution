const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// The app theme in a page (public/app-theme.js, with accent.js and the shared
// catalog), on a small stand-in for the DOM.
const PUBLIC = path.join(__dirname, '../public');
const read = name => fs.readFileSync(path.join(PUBLIC, name), 'utf8');
const PAGE = 'file:///app/public/';
const SHEETS = { 'style.css': 'body { background: #111118; color: #e0e0f4; } .ws-btn { border: 2px solid var(--accent); }' };
const KEY = 'switchboard-e.appTheme';

class Element {
  constructor(nodeName = 'DIV', attributes = {}) {
    this.nodeName = nodeName;
    this.nodeType = 1;
    this.attributes = new Map(Object.entries(attributes));
    this.dataset = {};
    this.children = [];
    this.textContent = '';
  }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  matches() { return !!this.inline; }
  querySelectorAll() { return []; }
  closest() { return null; }
  get isConnected() { return !!this.parent; }
  get nextSibling() { return this.parent ? this.parent.children[this.parent.children.indexOf(this) + 1] || null : null; }
  appendChild(child) { child.remove(); child.parent = this; this.children.push(child); return child; }
  after(node) { node.remove(); node.parent = this.parent; this.parent.children.splice(this.parent.children.indexOf(this) + 1, 0, node); }
  remove() { if (this.parent) { this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; } }
}

/** A window of the app, with a localStorage shared by the windows of one test. */
function openWindow(storage = new Map()) {
  const head = new Element('HEAD');
  const links = [
    ['style.css', `${PAGE}style.css`], ['xterm.css', 'file:///app/node_modules/@xterm/xterm/css/xterm.css'], ['app-theme.css', `${PAGE}app-theme.css`],
  ].map(([, href]) => {
    const link = new Element('LINK');
    link.href = href;
    link.sheet = { disabled: false };
    head.appendChild(link);
    return link;
  });
  const inline = [];
  const props = new Map();
  const root = new Element('HTML');
  root.style = {
    setProperty: (k, v) => props.set(k, v),
    removeProperty: k => props.delete(k),
    set colorScheme(v) { props.set('color-scheme', v); },
  };
  const reads = [];
  const events = [];
  const listeners = {};
  const observers = [];
  const timers = new Map();
  let clock = 0;
  let lastTimer = 0;
  const window = {
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    dispatchEvent: (event) => { events.push(event.type); for (const fn of listeners[event.type] || []) fn(event); },
  };
  const context = vm.createContext({
    window,
    document: {
      documentElement: root,
      head,
      baseURI: `${PAGE}index.html`,
      createElement: name => new Element(name.toUpperCase()),
      querySelectorAll: selector => (selector.startsWith('link') ? links : inline),
    },
    URL,
    console,
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k),
    },
    XMLHttpRequest: class {
      open(method, url) { this.url = url; }
      send() { reads.push(this.url); this.responseText = SHEETS[this.url.slice(PAGE.length)] || ''; }
    },
    MutationObserver: class {
      constructor(fn) { this.fn = fn; observers.push(this); this.on = false; }
      observe() { this.on = true; }
      disconnect() { this.on = false; }
    },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
    setTimeout: (fn, ms) => { timers.set(++lastTimer, { fn, at: clock + ms }); return lastTimer; },
    clearTimeout: id => timers.delete(id),
  });
  // As the pages' head loads them.
  for (const name of ['accent.js', 'app-theme-data.js', 'app-themes.js', 'app-theme.js']) {
    vm.runInContext(read(name), context, { filename: name });
    // In a page `window` is the global: what one script puts on it the next one sees.
    for (const [key, value] of Object.entries(window)) if (!(key in context)) context[key] = value;
  }
  return {
    window, head, links, inline, props, root, reads, events, storage, observers,
    theme: window.AppTheme,
    standIns: () => head.children.filter(c => c.dataset.appThemeSheet),
    variables: () => head.children.find(c => c.dataset.appThemeVars),
    storageEvent: (key, newValue) => { for (const fn of listeners.storage || []) fn({ key, newValue }); },
  };
}

test('the app\'s own look changes nothing and watches nothing', () => {
  const w = openWindow();
  assert.equal(w.theme.current(), null);
  assert.equal(w.head.children.length, 3);
  assert.deepEqual(w.reads, []);
  assert.deepEqual(w.observers, []);
  assert.deepEqual(w.root.dataset, {});
  assert.equal(w.props.size, 0);
  assert.equal(w.links[0].sheet.disabled, false);
  assert.equal(w.theme.terminalPalette(), null);
  assert.equal(w.theme.editorPalette(), null);
  assert.equal(w.theme.color('#111118'), '#111118');
  w.theme.sync({});
  w.theme.sync({ appTheme: 'no-such-theme' });
  assert.equal(w.head.children.length, 3);
  assert.equal(w.storage.size, 0);
});

test('a theme recolours the app\'s own sheets from their files, beside the links it switches off', () => {
  const w = openWindow();
  w.theme.apply('light-modern');
  const [stand] = w.standIns();
  assert.equal(w.standIns().length, 1, 'neither xterm\'s sheet nor the themes\' own rules');
  assert.deepEqual(w.reads, [`${PAGE}style.css`]);
  assert.equal(w.head.children.indexOf(stand), w.head.children.indexOf(w.links[0]) + 1);
  assert.deepEqual(w.links.map(l => l.sheet.disabled), [true, false, false]);
  assert.match(stand.textContent, /body \{ background: #ffffff;/);
  assert.match(stand.textContent, /border: 2px solid var\(--accent\)/, 'a shorthand with var() stays whole');
  assert.deepEqual(w.root.dataset, { appTheme: 'light-modern', appThemeType: 'light', appThemeBands: '' });
  assert.equal(w.props.get('color-scheme'), 'light');
  assert.equal(w.props.get('--accent'), '#005fb8', 'the default accent is the theme\'s');
  assert.match(w.variables().textContent, /--vs-sidebar-background: #f8f8f8;/);
  assert.match(w.variables().textContent, /--cm-minimap-bg: #ffffff;/);
  for (const mark of ['added', 'changed', 'deleted']) assert.match(w.variables().textContent, new RegExp(`--cm-change-${mark}: #[0-9a-f]{6};`), mark);
  assert.match(w.variables().textContent, /\.sbt-0 \{ color:/);
  assert.equal(w.storage.get(KEY), 'light-modern');
  assert.ok(w.events.includes('app-theme-changed'));
  assert.equal(w.theme.terminalPalette().background.startsWith('#'), true);
  assert.equal(w.observers.filter(o => o.on).length, 1);
});

test('another theme starts from the app\'s colours again, and the default one restores them', () => {
  const w = openWindow();
  w.theme.apply('light-modern');
  w.theme.apply('dracula');
  assert.match(w.standIns()[0].textContent, /body \{ background: #282a36;/i);
  assert.equal(w.standIns().length, 1);
  assert.equal(w.reads.length, 1, 'a file is read once');
  w.theme.apply('switchboard');
  assert.equal(w.head.children.length, 3);
  assert.equal(w.links[0].sheet.disabled, false);
  assert.deepEqual(w.root.dataset, {});
  assert.equal(w.props.size, 0);
  assert.equal(w.storage.size, 0);
  assert.equal(w.observers.filter(o => o.on).length, 0);
});

test('the bars coloured against the theme are named (Light+: both)', () => {
  const w = openWindow();
  w.theme.apply('light-plus');
  assert.equal(w.root.dataset.appThemeBands, 'activity status');
});

test('the chosen accent is the app\'s own look\'s: a theme shows its own, and the choice comes back', () => {
  const w = openWindow();
  w.window.AccentColor.apply('#2fc4b2');
  assert.equal(w.props.get('--accent'), '#2fc4b2');
  w.theme.apply('dracula');
  assert.equal(w.props.get('--accent'), '#ff79c6');
  assert.equal(w.window.AccentColor.current(), '#ff79c6');
  assert.match(w.variables().textContent, /--vs-accent: #ff79c6;/);
  assert.equal(w.window.AccentColor.chosen(), '#2fc4b2');
  // Picked elsewhere while a theme shows: kept, and nothing is painted again.
  const shown = () => w.events.filter(type => type === 'app-theme-changed').length;
  const before = shown();
  w.window.AccentColor.apply('#f06464');
  assert.equal(w.props.get('--accent'), '#ff79c6');
  assert.equal(shown(), before);
  w.theme.apply('switchboard');
  assert.equal(w.props.get('--accent'), '#f06464');
  assert.equal(w.window.AccentColor.current(), '#f06464');
});

test('a window opens in the stored theme and follows the other windows', () => {
  const storage = new Map([[KEY, 'dracula']]);
  const w = openWindow(storage);
  assert.equal(w.theme.current().id, 'dracula', 'before any other script runs');
  assert.equal(w.standIns().length, 1);
  w.storageEvent(KEY, 'light-modern');
  assert.equal(w.theme.current().id, 'light-modern');
  w.storageEvent('something-else', 'dracula');
  assert.equal(w.theme.current().id, 'light-modern');
  w.storageEvent(KEY, null);
  assert.equal(w.theme.current(), null);
  w.theme.sync({ appTheme: 'nord' });
  assert.equal(storage.get(KEY), 'nord', 'the saved setting wins over the copy');
});

test('colours set by scripts are recoloured, again for each theme, and restored', () => {
  const w = openWindow();
  const star = new Element('BUTTON', { style: 'color: #111118' });
  const node = new Element('circle', { fill: '#14141a', stroke: '#111118' });
  star.inline = node.inline = true;
  w.inline.push(star, node);
  w.theme.apply('light-modern');
  assert.equal(star.getAttribute('style'), 'color: #ffffff');
  assert.notEqual(node.getAttribute('fill'), '#14141a');
  w.theme.apply('dracula');
  assert.match(star.getAttribute('style'), /^color: #282a36$/i);
  // A script sets another colour: that one is the app's now.
  star.setAttribute('style', 'color: #e0e0f4');
  w.observers.find(o => o.on).fn([{ type: 'attributes', target: star }]);
  assert.notEqual(star.getAttribute('style'), 'color: #e0e0f4');
  w.theme.apply('switchboard');
  assert.equal(star.getAttribute('style'), 'color: #e0e0f4');
  assert.deepEqual([node.getAttribute('fill'), node.getAttribute('stroke')], ['#14141a', '#111118']);
});

test('content built off the page gets the colours it will have on it', () => {
  const w = openWindow();
  const built = () => {
    const pin = new Element('BUTTON', { style: 'color: #111118' });
    const wrap = new Element('DIV');
    wrap.firstElementChild = pin;
    wrap.querySelectorAll = () => [pin];
    return { wrap, pin };
  };
  const plain = built();
  w.theme.paint(plain.wrap);
  assert.equal(plain.pin.getAttribute('style'), 'color: #111118');
  const onScreen = built().pin;
  onScreen.inline = true;
  w.inline.push(onScreen);
  w.theme.apply('light-modern');
  const off = built();
  w.theme.paint(off.wrap);
  assert.equal(off.pin.getAttribute('style'), onScreen.getAttribute('style'));
  assert.notEqual(off.pin.getAttribute('style'), 'color: #111118');
  // On the page it is painted again from the app's colour, not from the painted one.
  off.pin.inline = true;
  w.observers.find(o => o.on).fn([{ type: 'attributes', target: off.pin }]);
  assert.equal(off.pin.getAttribute('style'), onScreen.getAttribute('style'));
});

test('previews that were closed are forgotten when another opens', () => {
  const w = openWindow();
  const preview = () => {
    const sent = [];
    return { sent, isConnected: true, contentWindow: { postMessage: message => sent.push(message) } };
  };
  const closed = preview();
  w.theme.frame(closed, 'style.css');
  closed.isConnected = false;
  const open = preview();
  w.theme.frame(open, 'style.css');
  closed.isConnected = true; // it would still hear a change, had it been kept
  w.theme.apply('nord');
  assert.deepEqual([closed.sent.length, open.sent.length], [1, 2]);
});

test('a sandboxed preview is sent its sheet in the theme, and nothing of it with the default', () => {
  const w = openWindow();
  const sent = [];
  const frame = { isConnected: true, contentWindow: { postMessage: message => sent.push(message) } };
  w.theme.frame(frame, 'style.css');
  w.theme.apply('light-modern');
  w.theme.apply('switchboard');
  assert.deepEqual(sent.map(m => m.type), ['switchboard-theme', 'switchboard-theme', 'switchboard-theme']);
  assert.equal(sent[0].css, '');
  assert.match(sent[1].css, /#ffffff/);
  assert.equal(sent[2].css, '');
});

test('every page of the app paints the theme before it draws: in its head, after its sheets', () => {
  const pages = fs.readdirSync(PUBLIC).filter(name => name.endsWith('.html') && read(name).includes('href="style.css"'));
  assert.ok(pages.length >= 7);
  for (const page of pages) {
    const html = read(page);
    const head = html.slice(0, html.indexOf('</head>'));
    const at = text => { const i = head.indexOf(text); assert.ok(i >= 0, `${page}: ${text} is not in the head`); return i; };
    const order = ['href="app-theme.css"', 'src="accent.js"', 'src="app-theme-data.js"', 'src="app-themes.js"', 'src="app-theme.js"'].map(at);
    assert.deepEqual(order, [...order].sort((a, b) => a - b), page);
    assert.ok(head.lastIndexOf('.css">') < order[1], `${page}: a style sheet after the scripts`);
    assert.equal(html.split('src="app-themes.js"').length, 2, `${page}: loaded once`);
  }
});

test('the themes\' own rules match nothing with the app\'s own look', () => {
  const css = read('app-theme.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)]
    .flatMap(m => m[1].trim().split(/,\s*(?=:root)/));
  assert.ok(selectors.length > 20);
  for (const selector of selectors) assert.match(selector.trim(), /^:root\[data-app-theme/, selector);
});

test('the terminals take the theme\'s colours', () => {
  const w = openWindow();
  const context = vm.createContext({ window: w.window });
  vm.runInContext(`${read('terminal-themes.js')}\nthis.api = { get: getTerminalTheme, contrast: terminalContrast, own: DEFAULT_TERMINAL_THEME };`, context);
  const { api } = context;
  assert.equal(api.get(), api.own);
  assert.equal(api.contrast(), 1);
  w.theme.apply('light-modern');
  assert.equal(api.get().background, w.theme.terminalPalette().background);
  assert.equal(api.contrast(), 4.5);
  w.theme.apply('switchboard');
  assert.equal(api.get(), api.own);
  assert.equal(api.contrast(), 1);
});
