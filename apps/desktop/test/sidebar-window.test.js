// The sidebar's own window, main process side (sidebar-window.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSidebarWindow, FRAME_NAME } = require('../sidebar-window');

function emitter() {
  const handlers = new Map();
  return {
    on(name, fn) { handlers.set(name, [...(handlers.get(name) || []), fn]); },
    fire(name, ...args) { for (const fn of handlers.get(name) || []) fn(...args); },
  };
}

function fakeWindow({ onTop = true } = {}) {
  const state = { destroyed: false, visible: true, minimized: false, onTop, calls: [] };
  const sent = [];
  const contents = {
    ...emitter(),
    send: (channel) => sent.push(channel),
    setWindowOpenHandler(fn) { contents.openHandler = fn; },
    setBackgroundThrottling: (value) => state.calls.push(`throttling:${value}`),
  };
  const win = {
    ...emitter(),
    state,
    sent,
    webContents: contents,
    isDestroyed: () => state.destroyed,
    isVisible: () => state.visible,
    isMinimized: () => state.minimized,
    isAlwaysOnTop: () => state.onTop,
    setAlwaysOnTop(value) { state.onTop = value; },
    removeMenu: () => state.calls.push('removeMenu'),
    getBounds: () => ({ x: 10, y: 20, width: 1400, height: 900 }),
    hide() { state.visible = false; state.calls.push('hide'); },
    showInactive() { state.visible = true; state.calls.push('showInactive'); },
    moveTop: () => state.calls.push('moveTop'),
    destroy() { state.destroyed = true; win.fire('closed'); },
  };
  return win;
}

function setup({ quitting = false, saved = {} } = {}) {
  const main = fakeWindow();
  const log = { brought: [], opened: [], kept: [], saved: [], placed: [] };
  const flags = { quitting };
  const sidebar = createSidebarWindow({
    getMainWindow: () => (main.state.destroyed ? null : main),
    isQuitting: () => flags.quitting,
    savedBounds: (kind, spec, fallback) => {
      log.placed.push({ kind, fallback });
      return { saved, bounds: { width: spec.width, height: spec.height } };
    },
    keepBounds: (win, kind) => log.kept.push(kind),
    saveSettings: (kind, patch) => log.saved.push({ kind, patch }),
    bringForward: (win) => log.brought.push(win),
    openExternal: (url) => log.opened.push(url),
    title: () => 'App · Sidebar',
    icon: 'icon.png',
  });
  const open = () => {
    const win = fakeWindow();
    sidebar.adopt(win, { frameName: FRAME_NAME });
    return win;
  };
  return { sidebar, main, log, flags, open };
}

const closeEvent = () => ({ prevented: false, preventDefault() { this.prevented = true; } });

test('only the sidebar\'s own blank window may open', () => {
  const { sidebar, open } = setup();
  assert.equal(sidebar.openHandler({ url: 'https://example.com/', frameName: FRAME_NAME }), null);
  assert.equal(sidebar.openHandler({ url: 'about:blank', frameName: 'other' }), null);
  const answer = sidebar.openHandler({ url: 'about:blank', frameName: FRAME_NAME });
  assert.equal(answer.action, 'allow');
  assert.equal(answer.overrideBrowserWindowOptions.title, 'App · Sidebar');
  assert.equal(answer.overrideBrowserWindowOptions.alwaysOnTop, true);
  open();
  assert.equal(sidebar.openHandler({ url: 'about:blank', frameName: FRAME_NAME }), null, 'one at a time');
});

test('the saved pin wins, and the first place is over the main window', () => {
  const { sidebar, log } = setup({ saved: { onTop: false } });
  const answer = sidebar.openHandler({ url: 'about:blank', frameName: FRAME_NAME });
  assert.equal(answer.overrideBrowserWindowOptions.alwaysOnTop, false);
  assert.deepEqual(log.placed[0].fallback, { x: 10, y: 20, height: 900 });
});

test('the window keeps its place, stays on its page and sends links to the browser', () => {
  const { open, log, main } = setup();
  const win = open();
  assert.deepEqual(log.kept, ['sidebar']);
  assert.ok(win.state.calls.includes('removeMenu'));
  assert.deepEqual(main.state.calls, ['throttling:false']);
  assert.deepEqual(win.webContents.openHandler({ url: 'https://example.com/' }), { action: 'deny' });
  assert.deepEqual(log.opened, ['https://example.com/']);
  const navigation = closeEvent();
  win.webContents.fire('will-navigate', navigation);
  assert.equal(navigation.prevented, true);
  for (const input of [{ key: 'r', control: true }, { key: 'R', meta: true }, { key: 'F5' }]) {
    const event = closeEvent();
    win.webContents.fire('before-input-event', event, { type: 'keyDown', ...input });
    assert.equal(event.prevented, true, `${input.key} does not reload it`);
  }
});

test('closing it asks the page to take the sidebar back first', () => {
  const { open, main, sidebar } = setup();
  const win = open();
  const event = closeEvent();
  win.fire('close', event);
  assert.equal(event.prevented, true);
  assert.deepEqual(main.sent, ['sidebar-window-close-requested']);
  assert.equal(sidebar.close(), true);
  assert.equal(win.state.destroyed, true);
  assert.equal(main.state.calls.at(-1), 'throttling:true');
  assert.equal(sidebar.close(), false);
});

test('it closes at once when the app quits', () => {
  const { open, main, flags } = setup();
  const win = open();
  flags.quitting = true;
  const event = closeEvent();
  win.fire('close', event);
  assert.equal(event.prevented, false);
  assert.deepEqual(main.sent, []);
});

test('picking a session brings the main window forward, another page only raises it', () => {
  const { sidebar, main, log } = setup();
  sidebar.revealMain(false);
  assert.deepEqual(log.brought, []);
  assert.deepEqual(main.state.calls, ['moveTop']);
  sidebar.revealMain(true);
  assert.deepEqual(log.brought, [main]);
  main.state.minimized = true;
  sidebar.revealMain(false);
  assert.equal(log.brought.length, 2);
});

test('hidden with the main window, but not minimised with it', () => {
  const { sidebar, main, open } = setup();
  const win = open();
  main.state.visible = false;
  main.state.minimized = true;
  sidebar.followMainWindow();
  assert.equal(win.state.visible, true);
  main.state.minimized = false;
  sidebar.followMainWindow();
  assert.equal(win.state.visible, false);
  main.state.visible = true;
  sidebar.followMainWindow();
  assert.equal(win.state.visible, true);
});

test('only the main window\'s page may drive it', () => {
  const { sidebar, main, open, log } = setup();
  const handlers = new Map();
  sidebar.register({ handle: (channel, fn) => handlers.set(channel, fn) });
  const win = open();
  const stranger = { sender: {} };
  const page = { sender: main.webContents };
  assert.equal(handlers.get('sidebar-window-close')(stranger), false);
  assert.equal(win.state.destroyed, false);
  assert.equal(handlers.get('sidebar-window-set-on-top')(page, false), false);
  assert.equal(win.state.onTop, false);
  assert.deepEqual(log.saved, [{ kind: 'sidebar', patch: { onTop: false } }]);
  assert.equal(handlers.get('sidebar-window-get-on-top')(page), false);
  handlers.get('sidebar-window-close')(page);
  assert.equal(win.state.destroyed, true);
});
