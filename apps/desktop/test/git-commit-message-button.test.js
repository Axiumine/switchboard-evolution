const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../public/git-commit-message-button.js'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

/** The button as the commit dialog builds it, with its context and a fake page. */
function setup({ staged = ['a.js'], answer = { ok: true, empty: false, message: 'fix: update a.js' }, value = '', execCommand } = {}) {
  const calls = [];
  const toasts = [];
  let registered = null;
  const input = {
    value, disabled: false, isConnected: true, selected: false,
    focus() {}, select() { this.selected = true; },
    setSelectionRange(start, end) { this.caret = [start, end]; },
  };
  const button = {
    attributes: {}, disabled: false, title: '',
    setAttribute(name, text) { this.attributes[name] = text; },
    addEventListener(type, fn) { this[`on${type}`] = fn; },
  };
  const context = {
    projectId: 'p', repoPath: '/r', input,
    ready: Promise.resolve(staged === null ? null : { stagedFiles: staged }),
    setMessage(text) { calls.push(['set', text]); input.value = text; },
  };
  const sandbox = {
    window: { api: { getProjectGitCommitMessage: async (...args) => { calls.push(['generate', ...args]); return answer; } } },
    document: { createElement: () => button, ...(execCommand ? { execCommand: (...args) => execCommand(input, ...args) } : {}) },
    ICONS: { sparkle: () => '<svg></svg>' },
    registerCommitInputAction: (build) => { registered = build; },
    gitCommitToast: text => toasts.push(text),
  };
  vm.runInNewContext(source, sandbox);
  const element = registered(context);
  return { element, input, calls, toasts, click: async () => { await button.onclick(); await tick(); } };
}

test('the commit dialog gets an icon button, off until something is known to be staged', async () => {
  const { element } = setup();
  assert.equal(element.type, 'button');
  assert.equal(element.attributes['aria-label'], 'Write commit message');
  assert.equal(element.disabled, true);
  await tick();
  assert.equal(element.disabled, false);
  assert.match(element.title, /no AI/);
});

test('with nothing staged the button is off and says why', async () => {
  const { element } = setup({ staged: [] });
  await tick();
  assert.equal(element.disabled, true);
  assert.equal(element.title, 'Nothing is staged');

  const unread = setup({ staged: null });
  await tick();
  assert.equal(unread.element.disabled, true);
  assert.equal(unread.element.title, 'The repository could not be read');
});

test('a click types the message over what is there, as an edit the field can undo', async () => {
  const commands = [];
  const ui = setup({
    value: 'my own words',
    execCommand: (input, command, ui_, text) => {
      commands.push([command, input.selected, text]);
      input.value = text;
      return true;
    },
  });
  await tick();
  await ui.click();
  assert.deepEqual(ui.calls, [['generate', 'p', '/r']], 'typed in, not set: setMessage would drop the undo');
  assert.deepEqual(commands, [['insertText', true, 'fix: update a.js']]);
  assert.equal(ui.input.value, 'fix: update a.js');
  assert.deepEqual(ui.input.caret, [0, 0]);
});

test('a message already there is not typed again, and its subject comes into view', async () => {
  const ui = setup({ value: 'fix: update a.js' });
  await tick();
  await ui.click();
  assert.deepEqual(ui.calls, [['generate', 'p', '/r']]);
  assert.deepEqual(ui.input.caret, [0, 0]);
});

test('where the text cannot be typed in, the dialog sets it', async () => {
  const ui = setup();
  await tick();
  await ui.click();
  assert.deepEqual(ui.calls.at(-1), ['set', 'fix: update a.js']);
});

test('nothing staged after all turns the button off and leaves the message', async () => {
  const ui = setup({ value: 'kept', answer: { ok: true, empty: true } });
  await tick();
  await ui.click();
  assert.equal(ui.input.value, 'kept');
  assert.equal(ui.element.disabled, true);
  assert.equal(ui.element.title, 'Nothing is staged');
});

test('a failure is said and the message stays', async () => {
  const ui = setup({ value: 'kept', answer: { error: 'not a git repository' } });
  await tick();
  await ui.click();
  assert.equal(ui.input.value, 'kept');
  assert.deepEqual(ui.toasts, ['not a git repository']);
});

test('a commit started or a dialog closed meanwhile is left alone', async () => {
  for (const change of [{ disabled: true }, { isConnected: false }]) {
    const ui = setup({ value: 'kept' });
    await tick();
    const clicked = ui.click();
    Object.assign(ui.input, change);
    await clicked;
    assert.equal(ui.input.value, 'kept');
    assert.equal(ui.element.disabled, false);
  }
});
