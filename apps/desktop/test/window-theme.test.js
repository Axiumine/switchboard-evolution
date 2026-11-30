const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createWindowTheme, windowBackground, themeSource } = require('../window-theme');

/** A BrowserWindow as far as the theme needs it. */
function fakeWindow() {
  const listeners = {};
  return {
    background: null,
    destroyed: false,
    on(type, fn) { listeners[type] = fn; },
    isDestroyed() { return this.destroyed; },
    setBackgroundColor(color) { this.background = color; },
    close() { listeners.closed?.(); },
  };
}

test('the app\'s own look keeps the windows and the system as they were', () => {
  for (const id of [undefined, null, 'switchboard', 'no-such-theme']) {
    assert.equal(windowBackground(id, '#111118'), '#111118');
    assert.equal(windowBackground(id), undefined);
    assert.equal(themeSource(id), 'system');
  }
  const theme = createWindowTheme({ getSetting: () => null, nativeTheme: { themeSource: 'system' } });
  assert.deepEqual(theme.options(), {});
  assert.deepEqual(theme.options('#111118'), { backgroundColor: '#111118' });
});

test('a theme gives the window its background before it paints, and the system light or dark', () => {
  assert.equal(windowBackground('light-modern', '#111118'), '#ffffff');
  assert.equal(windowBackground('dracula').toLowerCase(), '#282a36');
  assert.equal(themeSource('light-modern'), 'light');
  assert.equal(themeSource('hc-light'), 'light');
  assert.equal(themeSource('dracula'), 'dark');
  assert.equal(themeSource('hc-black'), 'dark');
});

test('a change reaches every open window, and the default gives each its own background back', () => {
  let global = {};
  const nativeTheme = { themeSource: 'system' };
  const theme = createWindowTheme({ getSetting: () => global, nativeTheme });
  const main = fakeWindow();
  const page = fakeWindow();
  const closed = fakeWindow();
  theme.track(main);
  theme.track(page, '#111118');
  theme.track(closed, '#111118');
  closed.close();

  global = { appTheme: 'light-modern' };
  theme.apply();
  assert.equal(nativeTheme.themeSource, 'light');
  assert.deepEqual([main.background, page.background, closed.background], ['#ffffff', '#ffffff', null]);
  assert.deepEqual(theme.options('#111118'), { backgroundColor: '#ffffff' });

  global = { appTheme: 'switchboard' };
  theme.apply();
  assert.equal(nativeTheme.themeSource, 'system');
  assert.deepEqual([main.background, page.background], ['#ffffff', '#111118']);
});

test('every window on screen is made with the theme\'s background and follows it', () => {
  const root = path.join(__dirname, '..');
  let onScreen = 0;
  for (const file of fs.readdirSync(root).filter(name => name.endsWith('.js'))) {
    const made = fs.readFileSync(path.join(root, file), 'utf8').split('new BrowserWindow(').slice(1);
    for (const after of made) {
      // A window that is never shown (it draws a project's icon) keeps the colours of what it draws.
      if (/^\{\s*show: false,/.test(after)) continue;
      const tracked = after.indexOf('windowTheme.track(');
      assert.ok(tracked >= 0, `${file}: a window that does not follow the theme`);
      assert.match(after.slice(0, tracked), /\.\.\.windowTheme\.options\(/, `${file}: a window without the theme's background`);
      onScreen += 1;
    }
  }
  assert.ok(onScreen >= 2);
});
