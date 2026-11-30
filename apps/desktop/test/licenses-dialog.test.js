// licenses-dialog.js: the window's list of licences and the text of the one
// picked, over a small DOM of its own (there is no jsdom here).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const DOCS = [
  { id: 'product', title: 'Switchboard Evolution', kind: 'text', available: true },
  { id: 'doctly', title: 'Switchboard by Doctly', kind: 'text', available: true },
  { id: 'chromium', title: 'Chromium and FFmpeg', kind: 'page', available: true },
];

function setup({ read = async id => ({ text: `text of ${id}` }), open = async () => ({ ok: true }) } = {}) {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.attributes = {}; this.listeners = {}; this.textContent = ''; this.className = ''; }
    append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
    remove() { this.parent.children = this.parent.children.filter(c => c !== this); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    addEventListener(type, callback) { this.listeners[type] = callback; }
    focus() { document.activeElement = this; }
    click() { return this.listeners.click(); }
    contains(other) { return other === this || this.children.some(c => c.contains(other)); }
    set innerHTML(_html) { throw new Error('the licences are text, never HTML'); }
    all(className) { return this.children.flatMap(c => [...(c.className.split(' ').includes(className) ? [c] : []), ...c.all(className)]); }
  }
  const keydown = new Set();
  const document = {
    createElement: tag => new Element(tag),
    addEventListener: (_type, callback) => keydown.add(callback),
    removeEventListener: (_type, callback) => keydown.delete(callback),
  };
  document.body = new Element('body');
  document.activeElement = new Element('button');
  const opener = document.activeElement;
  const shown = {};
  const window = {
    api: {
      getAppVersion: async () => '1.2.3',
      licenseDocuments: { list: async () => DOCS, read, open, onShow: (callback) => { shown.callback = callback; } },
    },
  };
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/licenses-dialog.js'), 'utf8'), vm.createContext({ window, document }));
  const one = name => document.body.all(name)[0];
  return {
    window, document, opener, keydown, shown, one,
    items: () => document.body.all('licenses-item'),
    press: key => [...keydown].forEach(callback => callback({ key, preventDefault() {}, stopPropagation() {} })),
  };
}

const settled = () => new Promise(resolve => setImmediate(resolve));

test('it lists the documents, with the app\'s version, and shows the first one as text', async () => {
  const { window, one, items } = setup();
  await window.openLicensesDialog();
  await settled();
  assert.deepEqual(items().map(i => i.textContent), ['Switchboard Evolution', 'Switchboard by Doctly', 'Chromium and FFmpeg ↗']);
  assert.match(one('licenses-version').textContent, /1\.2\.3/);
  assert.equal(one('licenses-text').textContent, 'text of product');
  assert.equal(items()[0].attributes['aria-current'], 'true');
});

test('a document that cannot be read says why', async () => {
  const { window, one, items } = setup({ read: async id => (id === 'doctly' ? { error: 'Not here' } : { text: 'x' }) });
  await window.openLicensesDialog();
  await items()[1].click();
  assert.equal(one('licenses-text').textContent, 'Not here');
  assert.equal(items()[1].attributes['aria-current'], 'true');
  assert.equal(items()[0].attributes['aria-current'], 'false');
});

test('a slow document does not replace the one picked after it', async () => {
  const waiting = {};
  const { window, one, items } = setup({ read: id => new Promise((resolve) => { waiting[id] = resolve; }) });
  await window.openLicensesDialog();
  items()[1].click();
  waiting.doctly({ text: 'Doctly' });
  await settled();
  waiting.product({ text: 'late' });
  await settled();
  assert.equal(one('licenses-text').textContent, 'Doctly');
});

test('a page opens outside the app, and the text stays unless that fails', async () => {
  const opened = [];
  let answer = { ok: true };
  const { window, one, items } = setup({ open: async (id) => { opened.push(id); return answer; } });
  await window.openLicensesDialog();
  await settled();
  await items()[2].click();
  assert.deepEqual(opened, ['chromium']);
  assert.equal(one('licenses-text').textContent, 'text of product');
  answer = { error: 'No application' };
  await items()[2].click();
  assert.equal(one('licenses-text').textContent, 'No application');
});

test('Escape and Close close it, and give the focus back', async () => {
  for (const close of [({ press }) => press('Escape'), ({ one }) => one('licenses-close').click()]) {
    const dialog = setup();
    await dialog.window.openLicensesDialog();
    assert.equal(dialog.document.activeElement, dialog.one('licenses-close'));
    close(dialog);
    assert.equal(dialog.document.body.children.length, 0);
    assert.equal(dialog.keydown.size, 0);
    assert.equal(dialog.document.activeElement, dialog.opener);
  }
});

test('it opens once, from the app menu too, and again after it is closed', async () => {
  const { window, document, press, shown } = setup();
  await Promise.all([window.openLicensesDialog(), shown.callback()]);
  assert.equal(document.body.children.length, 1);
  press('Escape');
  await shown.callback();
  assert.equal(document.body.children.length, 1);
});
