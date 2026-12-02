// One page, two windows (public/sidebar-bridge.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSidebarBridge } = require('../public/sidebar-bridge');

/** A window and its document, enough for the bridge: events, lookups and a body. */
function fakeWindow(name) {
  const win = new EventTarget();
  const proto = { get activeElement() { return `${name} focus`; } };
  const doc = Object.setPrototypeOf(new EventTarget(), Object.setPrototypeOf(proto, EventTarget.prototype));
  const body = {
    children: [],
    appendChild(node) { this.children.push(node); return node; },
    append(...nodes) { this.children.push(...nodes); },
  };
  const found = new Map();
  Object.assign(doc, {
    body,
    found,
    getElementById: id => found.get(id) || null,
    querySelector: selector => found.get(selector) || null,
    querySelectorAll: selector => (found.has(selector) ? [found.get(selector)] : []),
    contains: node => body.children.includes(node),
  });
  const asked = [];
  Object.assign(win, { name, document: doc, closed: false, asked, confirm: message => { asked.push(message); return true; }, alert: message => { asked.push(message); } });
  return win;
}

const element = className => ({ className, classList: { contains: name => className.split(' ').includes(name) } });
const fire = (target, type) => target.dispatchEvent(new Event(type));

function setup() {
  const main = fakeWindow('main');
  const revealed = [];
  main.api = { revealMainFromSidebar: focus => revealed.push(focus) };
  const bridge = createSidebarBridge(main);
  const other = fakeWindow('other');
  return { main, other, bridge, revealed };
}

test('listeners added before and after hear the other window, until it goes', () => {
  const { main, other, bridge } = setup();
  const heard = [];
  main.document.addEventListener('mousedown', () => heard.push('before'));
  bridge.attach(other);
  main.addEventListener('resize', () => heard.push('after'));
  fire(other.document, 'mousedown');
  fire(other, 'resize');
  assert.deepEqual(heard, ['before', 'after']);
  bridge.detach();
  fire(other.document, 'mousedown');
  fire(other, 'resize');
  fire(main.document, 'mousedown');
  assert.deepEqual(heard, ['before', 'after', 'before']);
});

test('a removed listener is removed from both, and once means once in all', () => {
  const { main, other, bridge } = setup();
  let removed = 0;
  let once = 0;
  const listener = () => removed++;
  bridge.attach(other);
  main.document.addEventListener('keydown', listener, true);
  main.document.addEventListener('keydown', listener, true);
  main.document.addEventListener('pointerdown', () => once++, { once: true });
  fire(other.document, 'keydown');
  assert.equal(removed, 1, 'added twice, heard once');
  main.document.removeEventListener('keydown', listener, true);
  fire(other.document, 'keydown');
  fire(main.document, 'keydown');
  assert.equal(removed, 1);
  fire(other.document, 'pointerdown');
  fire(main.document, 'pointerdown');
  assert.equal(once, 1);
});

test('an aborted listener is not brought to a window attached later', () => {
  const { main, other, bridge } = setup();
  let heard = 0;
  const controller = new AbortController();
  main.document.addEventListener('click', () => heard++, { signal: controller.signal });
  controller.abort();
  bridge.attach(other);
  fire(other.document, 'click');
  assert.equal(heard, 0);
});

test('a page\'s own events stay its own', () => {
  const { main, other, bridge } = setup();
  let heard = 0;
  main.addEventListener('beforeunload', () => heard++);
  main.document.addEventListener('visibilitychange', () => heard++);
  bridge.attach(other);
  fire(other, 'beforeunload');
  fire(other.document, 'visibilitychange');
  assert.equal(heard, 0);
});

test('lookups find what is in the other window', () => {
  const { main, other, bridge } = setup();
  other.document.found.set('sidebar', 'the sidebar');
  assert.equal(main.document.getElementById('sidebar'), null);
  bridge.attach(other);
  assert.equal(main.document.getElementById('sidebar'), 'the sidebar');
  assert.equal(main.document.querySelector('sidebar'), 'the sidebar');
  assert.deepEqual([...main.document.querySelectorAll('sidebar')], ['the sidebar']);
});

test('menus open in the window in use; dialogs stay and bring the main one forward', () => {
  const { main, other, bridge, revealed } = setup();
  bridge.attach(other);
  const before = element('ctx-menu');
  main.document.body.appendChild(before);
  assert.deepEqual(main.document.body.children, [before], 'nothing used in the other window yet');

  fire(other, 'pointerdown');
  const menu = element('ctx-menu ctx-submenu');
  const dialog = element('add-project-overlay');
  const panel = element('note-panel');
  main.document.body.appendChild(menu);
  main.document.body.appendChild(dialog);
  main.document.body.append(panel);
  assert.deepEqual(other.document.body.children, [menu]);
  assert.deepEqual(main.document.body.children, [before, dialog, panel]);
  assert.deepEqual(revealed, [true]);
  assert.equal(main.document.contains(menu), true);
  assert.equal(main.document.activeElement, 'other focus');
  assert.equal(bridge.justUsed(), true);

  fire(main, 'pointerdown');
  const back = element('ctx-menu');
  main.document.body.appendChild(back);
  assert.equal(main.document.body.children.at(-1), back);
  assert.equal(main.document.activeElement, 'main focus');
  assert.equal(bridge.justUsed(), false);
});

test('questions are asked over the window in use', () => {
  const { main, other, bridge } = setup();
  bridge.attach(other);
  fire(other, 'keydown');
  main.confirm('there?');
  fire(main, 'keydown');
  main.confirm('here?');
  assert.deepEqual(other.asked, ['there?']);
  assert.deepEqual(main.asked, ['here?']);
});
