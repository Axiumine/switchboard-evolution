// The tabs of the editors (public/editor-tabs.js): their labels, what stays
// open behind them, and a session's file panel built on them (file-panel.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = name => fs.readFileSync(path.join(__dirname, '../public', name), 'utf8');

/** Just enough of a DOM element for the tabs and the panel. */
function element() {
  const classes = new Set();
  const el = {
    children: [], parentElement: null, style: {}, dataset: {}, hidden: false, textContent: '', innerHTML: '',
    classList: {
      add: (...names) => names.forEach(n => classes.add(n)),
      remove: (...names) => names.forEach(n => classes.delete(n)),
      toggle: (name, on = !classes.has(name)) => (on ? classes.add(name) : classes.delete(name)),
      contains: name => classes.has(name),
    },
    set className(value) { classes.clear(); String(value).split(/\s+/).filter(Boolean).forEach(n => classes.add(n)); },
    get className() { return [...classes].join(' '); },
    appendChild(child) { child.parentElement = el; el.children.push(child); return child; },
    replaceChildren(...children) { el.children = []; children.forEach(c => el.appendChild(c)); },
    removeChild(child) { el.children = el.children.filter(c => c !== child); },
    remove() { el.parentElement?.removeChild(el); el.parentElement = null; },
    insertBefore(child) { return el.appendChild(child); },
    addEventListener(type, callback) { el[`on:${type}`] = callback; },
    setAttribute(name, value) { el[name] = value; },
    querySelector: () => null,
  };
  return el;
}

/** The tabs (and, with `panel`, the file panel; with `project`, the project's Files tab) over a stand-in viewer. */
function setup({ panel = false, project = false, stored = new Map(), drafts = new Map(), files = {} } = {}) {
  const panels = [];
  class FakePanel {
    constructor(host, opts) { this.opts = opts; this.filePath = ''; this.editorView = null; this.toolbar = { closeBtn: {} }; this.opens = 0; panels.push(this); }
    open(_title, filePath, content, preview = {}) {
      const draft = drafts.get(filePath);
      this.opens++;
      this.filePath = filePath;
      this.saved = content;
      this.content = draft ? draft.content : content;
      this.missing = !!preview.missing;
      this.editorView = { requestMeasure() {}, focus() {}, destroy() {} };
    }
    type(text) { this.content = text; this.opts.onDirtyChange?.(true); }
    isDirty() { return this.content !== this.saved; }
    async confirmLeave() { return this.answer !== 'cancel'; }
    goToLocation(line) { this.line = line; }
    async relocate(_title, filePath) { this.filePath = filePath; }
    dispose({ discard = false } = {}) { this.disposed = true; this.discarded = discard; }
  }
  const alerts = [];
  const answers = [];
  const listeners = {};
  const byId = { 'terminal-area': element(), terminals: element() };
  const created = [];
  const context = vm.createContext({
    document: {
      createElement: () => { const el = element(); created.push(el); return el; },
      getElementById: id => byId[id] || created.find(el => el.id === id) || null,
      addEventListener() {},
      body: element(),
    },
    localStorage: {
      getItem: key => (stored.has(key) ? stored.get(key) : null),
      setItem: (key, value) => stored.set(key, String(value)),
      removeItem: key => stored.delete(key),
    },
    alert: message => alerts.push(message),
    requestAnimationFrame: () => {},
  });
  vm.runInContext('globalThis.window = globalThis', context);
  // Every script's listener of a type is called, as a window calls them.
  context.addEventListener = (type, callback) => {
    const before = listeners[type];
    listeners[type] = before ? (event) => { before(event); callback(event); } : callback;
  };
  context.ViewerPanel = FakePanel;
  context.api = new Proxy({
    getDraft: filePath => drafts.get(filePath) || null,
    mcpDiffResponse: (...args) => { answers.push(args); return Promise.resolve(true); },
    readFileForPanel: async filePath => (filePath in files ? { ok: true, content: files[filePath] } : { ok: false, error: 'gone' }),
    readProjectFile: async (root, rel) => (`${root}/${rel}` in files
      ? { ok: true, content: files[`${root}/${rel}`], filePath: `${root}/${rel}` } : { ok: false, error: 'gone' }),
  }, { get: (target, name) => target[name] || (() => {}) });
  vm.runInContext(read('editor-tabs.js'), context);
  if (panel) {
    // The explorers' path helpers (remapFileActionPath…).
    vm.runInContext(read('file-actions.js'), context);
    context.openUnsupportedFile = async () => false;
    vm.runInContext(read('file-panel.js'), context);
    context.initFilePanel();
  }
  const run = code => vm.runInContext(code, context);
  let pages = null;
  if (project) {
    const projects = ['a', 'b'].map(id => ({ id, name: id.toUpperCase(), root: `/w/${id}`, folders: [] }));
    // The project page on screen, and the place its Files tab keeps for the editor.
    pages = { shown: 'a', hosts: new Map(projects.map(p => [p.id, Object.assign(element(), { isConnected: true })])) };
    Object.assign(context, {
      projectsUi: { files: new Map() },
      cachedProjectTreeAll: { projects },
      findTreeProject: id => projects.find(p => p.id === id),
      selectedProject: () => projects.find(p => p.id === pages.shown),
      projectViewer: {
        querySelector: selector => (selector === '#ws-editor' ? pages.hosts.get(pages.shown) : null),
        querySelectorAll: () => [],
      },
      pathBasename: p => String(p).split('/').filter(Boolean).pop(),
    });
    vm.runInContext(read('file-actions.js'), context);
    vm.runInContext(read('project-files-view.js'), context);
  }
  const editor = id => run('projectEditors').get(id);
  const openIn = async (id, rel) => {
    pages.shown = id;
    await context.openFileInProjectEditor(context.findTreeProject(id), rel, { root: `/w/${id}` });
  };
  const pathsOf = id => Array.from(editor(id).tabs.tabs, tab => tab.path);
  const labelsOf = id => editor(id).tabs.bar.children.map(tab => tab.children[1].textContent);
  const state = id => run('filePanelState').get(id);
  const tabsOf = id => state(id).editors.tabs.map(tab => tab.path);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return { context, panels, alerts, answers, stored, drafts, files, listeners, state, tabsOf, settle, pages, editor, openIn, pathsOf, labelsOf };
}

const labels = files => {
  const { context } = setup();
  return Array.from(context.editorTabLabels(files.map(([filePath, project]) => ({ filePath, project }))));
};

test('a name only one open file has is the whole label', () => {
  assert.deepEqual(labels([['/w/app/src/main.js', 'App']]), ['main.js']);
  assert.deepEqual(labels([['/w/app/src/main.js', 'App'], ['/w/lib/readme.md', 'Lib']]), ['main.js', 'readme.md']);
});

test('files of one name in one project get folders back to where their paths differ', () => {
  assert.deepEqual(
    labels([['/w/app/apps/desktop/package.json', 'App'], ['/w/app/apps/mobile/package.json', 'App']]),
    ['desktop/package.json', 'mobile/package.json'],
  );
  assert.deepEqual(
    labels([['/w/app/x/src/foo.js', 'App'], ['/w/app/y/src/foo.js', 'App']]),
    ['x/src/foo.js', 'y/src/foo.js'],
  );
  assert.deepEqual(labels([['/w/app/p/foo.js', 'App'], ['/w/app/a/foo.js', 'App']]), ['p/foo.js', 'a/foo.js']);
});

test('files of one name in different projects get the project, and folders only when it takes more', () => {
  assert.deepEqual(
    labels([['/w/app/package.json', 'App'], ['/w/lib/package.json', 'Lib']]),
    ['App · package.json', 'Lib · package.json'],
  );
  assert.deepEqual(
    labels([['/w/app/a/index.js', 'App'], ['/w/app/b/index.js', 'App'], ['/w/lib/a/index.js', 'Lib']]),
    ['App · a/index.js', 'App · b/index.js', 'Lib · index.js'],
  );
  // A file of no project is told apart by its path.
  assert.deepEqual(
    labels([['/w/app/notes.md', 'App'], ['/home/u/notes.md', '']]),
    ['App · notes.md', 'u/notes.md'],
  );
  // Two projects of the same name.
  assert.deepEqual(
    labels([['/a/app/x.js', 'App'], ['/b/web/x.js', 'App'], ['/c/x.js', 'Lib']]),
    ['App · app/x.js', 'App · web/x.js', 'Lib · x.js'],
  );
});

test('every file keeps its viewer and its text while another tab is shown', async () => {
  const { context, panels } = setup();
  const host = context.document.createElement();
  const tabs = new context.EditorTabs(host, { createPanel: (el, _tab, shared) => new context.ViewerPanel(el, shared) });
  const a = tabs.add('/a.js');
  tabs.fill(a, 'a');
  tabs.activate(a);
  a.panel.type('a typed');
  const b = tabs.add('/b.js');
  tabs.fill(b, 'b');
  tabs.activate(b);
  assert.equal(panels.length, 2);
  assert.equal(a.element.hidden, true);
  assert.equal(b.element.hidden, false);
  tabs.activate(a);
  assert.equal(a.panel.content, 'a typed');
  assert.equal(a.panel.opens, 1);

  a.panel.answer = 'cancel';
  assert.equal(await tabs.close(a), false);
  assert.equal(tabs.tabs.length, 2);
  a.panel.answer = 'discard';
  assert.equal(await tabs.close(a), true);
  assert.deepEqual(Array.from(tabs.tabs, t => t.path), ['/b.js']);
  assert.equal(tabs.active, b);
});

test('a tab says whether its file\'s syntax is valid: a green check, or a yellow triangle with a black !', () => {
  const { context, panels } = setup();
  const host = context.document.createElement();
  const tabs = new context.EditorTabs(host, { createPanel: (el, _tab, shared) => new context.ViewerPanel(el, shared) });
  const env = tabs.add('/w/.env');
  const js = tabs.add('/w/a.js');
  const unread = tabs.add('/w/.env.local');
  tabs.fill(env, 'A=1');
  tabs.fill(js, 'a');
  tabs.activate(env);
  // Where the status sits: between the label and the close button.
  const statusOf = i => tabs.bar.children[i].children.find(child => /editor-tab-syntax/.test(child.className));
  const [envPanel] = panels;
  const syntax = found => { envPanel.syntax = found; envPanel.opts.onSyntaxChange(found); };

  assert.equal(statusOf(0), undefined, 'a file without a check shows nothing');
  syntax({ errors: 0, warnings: 0, first: '' });
  assert.match(statusOf(0).className, /\bvalid\b/);
  assert.equal(statusOf(0).title, 'Valid syntax');
  assert.match(statusOf(0).innerHTML, /<path d="M3 8\.5/, 'the check');
  assert.equal(tabs.bar.children[0].children.indexOf(statusOf(0)), 2);

  syntax({ errors: 2, warnings: 0, first: 'Line 3: Expected KEY=value' });
  assert.match(statusOf(0).className, /\binvalid\b/);
  assert.equal(statusOf(0).title, '2 syntax errors: Line 3: Expected KEY=value');
  assert.match(statusOf(0).innerHTML, /stroke="#000"/, 'a black exclamation mark');

  syntax({ errors: 0, warnings: 2, first: '' });
  assert.equal(statusOf(0).title, 'Valid syntax (2 warnings)', 'warnings are not syntax errors');
  syntax(null);
  assert.equal(statusOf(0), undefined);

  assert.equal(statusOf(1), undefined, 'another language');
  assert.equal(unread.loaded, false);
  assert.equal(statusOf(2), undefined, 'a tab not read yet');
});

test('the open files come back after a restart, unread, marking those with unsaved text', () => {
  const stored = new Map();
  const first = setup({ stored });
  const open = ({ context }) => new context.EditorTabs(context.document.createElement(), {
    storageKey: 'tabs', createPanel: (el, _tab, shared) => new context.ViewerPanel(el, shared),
  });
  const before = open(first);
  for (const file of ['/a.js', '/b.js']) before.activate(before.add(file));

  const second = setup({ stored, drafts: new Map([['/a.js', { content: 'typed', base: 'a' }]]) });
  const after = open(second);
  assert.deepEqual(Array.from(after.tabs, t => [t.path, t.loaded, after.isDirty(t)]), [['/a.js', false, true], ['/b.js', false, false]]);
  assert.equal(after.lastUsed().path, '/b.js');
  assert.equal(second.panels.length, 0);
});

test('a session keeps its files, and what is typed in them, across sessions and diffs', async () => {
  const { context, state, tabsOf, settle, answers } = setup({ panel: true, files: { '/p/a.js': 'a', '/p/b.js': 'b' } });
  context.switchPanel('s1');
  const a = await context.openFileInPanel('s1', '/p/a.js');
  a.type('a typed');
  const b = await context.openFileInPanel('s1', '/p/b.js');
  assert.deepEqual(Array.from(tabsOf('s1')), ['/p/a.js', '/p/b.js']);
  assert.notEqual(a, b);

  context.switchPanel('s2');
  await context.openFileInPanel('s2', '/p/b.js');
  context.switchPanel('s1');
  assert.equal(await context.openFileInPanel('s1', '/p/a.js'), a);
  assert.equal(a.content, 'a typed');
  assert.equal(a.opens, 1);

  // The CLI's diff takes the files' place; closed, the file shown before is back.
  context.createMergeViewer = () => ({ dom: context.document.createElement(), destroy() {} });
  context.openDiffTab('s1', 'd1', { oldFilePath: '/p/b.js', oldContent: 'b', newContent: 'c' });
  assert.equal(state('s1').currentTab.type, 'diff');
  context.handleClose();
  await settle();
  assert.equal(answers.length, 1);
  assert.equal(state('s1').currentTab.type, 'file');
  assert.equal(state('s1').currentTab.filePath, '/p/a.js');
  assert.equal(a.content, 'a typed');
});

test('the CLI opening a file again leaves unsaved changes alone, and closing the last tab closes the panel', async () => {
  const { context, state, settle } = setup({ panel: true });
  context.switchPanel('s1');
  context.openFileTab('s1', { filePath: '/p/a.js', content: 'a' });
  await settle();
  const tab = state('s1').editors.find('/p/a.js');
  tab.panel.type('typed');
  context.openFileTab('s1', { filePath: '/p/a.js', content: 'new' });
  assert.equal(tab.panel.content, 'typed');
  await state('s1').editors.close(tab);
  assert.equal(state('s1').currentTab, null);
  assert.equal(state('s1').panelVisible, false);
});

test('a session shown after a restart brings its files back with their unsaved text', async () => {
  const stored = new Map();
  const first = setup({ panel: true, stored, files: { '/p/a.js': 'a' } });
  first.context.switchPanel('s1');
  await first.context.openFileInPanel('s1', '/p/a.js');

  const second = setup({ panel: true, stored, files: { '/p/a.js': 'a' }, drafts: new Map([['/p/a.js', { content: 'typed', base: 'a' }]]) });
  second.context.switchPanel('s1');
  await second.settle();
  assert.equal(second.state('s1').panelVisible, true);
  assert.equal(second.state('s1').editors.find('/p/a.js').panel.content, 'typed');
});

test('a rename moves a session\'s tab, a trash drops it with its unsaved text', async () => {
  const { context, state, tabsOf, settle } = setup({ panel: true, files: { '/p/a.js': 'a', '/p/b.js': 'b' } });
  context.switchPanel('s1');
  const a = await context.openFileInPanel('s1', '/p/a.js');
  const b = await context.openFileInPanel('s1', '/p/b.js');
  const entry = relativePath => ({ projectPath: '/p', relativePath, filePath: `/p/${relativePath}` });
  await context.applyBrowserFileAction({ ...entry('a.js'), action: 'rename', newRelativePath: 'c.js', newFilePath: '/p/c.js' });
  assert.deepEqual(Array.from(tabsOf('s1')), ['/p/c.js', '/p/b.js']);
  assert.equal(a.filePath, '/p/c.js');
  await context.applyBrowserFileAction({ ...entry('b.js'), action: 'trash' });
  await settle();
  assert.deepEqual(Array.from(tabsOf('s1')), ['/p/c.js']);
  assert.equal(b.discarded, true);
  assert.equal(state('s1').currentTab.filePath, '/p/c.js');
});

test('each project keeps its own tabs in its Files tab, brought back after a restart', async () => {
  const stored = new Map();
  const files = { '/w/a/notes.txt': 'a', '/w/a/src/main.js': 'm', '/w/b/notes.txt': 'b' };
  const first = setup({ project: true, stored, files });
  await first.openIn('a', 'notes.txt');
  first.editor('a').panel.type('a typed');
  await first.openIn('a', 'src/main.js');
  await first.openIn('b', 'notes.txt');
  assert.deepEqual(first.pathsOf('a'), ['/w/a/notes.txt', '/w/a/src/main.js']);
  assert.deepEqual(first.pathsOf('b'), ['/w/b/notes.txt']);
  // One file of that name in each project: its name alone.
  assert.deepEqual(first.labelsOf('b'), ['notes.txt']);
  assert.equal(first.pages.hosts.get('a').children[0], first.editor('a').host);
  assert.equal(first.pages.hosts.get('b').children[0], first.editor('b').host);
  // Back on the first project: its tab and what was typed in it are as left.
  await first.openIn('a', 'notes.txt');
  assert.equal(first.editor('a').panel.content, 'a typed');
  assert.deepEqual([...stored.keys()].sort(), ['editorTabs:project:a', 'editorTabs:project:b']);

  const second = setup({ project: true, stored, files });
  second.context.ensureProjectEditor('b');
  assert.deepEqual(second.pathsOf('b'), ['/w/b/notes.txt']);
  second.context.ensureProjectEditor('a');
  assert.deepEqual(second.pathsOf('a'), ['/w/a/notes.txt', '/w/a/src/main.js']);
});

test('a file read after the page changed stays out of the other project\'s page', async () => {
  const { context, pages, editor, openIn } = setup({ project: true, files: { '/w/a/x.js': 'x' } });
  await openIn('a', 'x.js');
  const ed = editor('a');
  const tab = ed.tabs.tabs[0];
  pages.shown = 'b';
  await context.showProjectEditorTab(ed, tab);
  assert.equal(pages.hosts.get('b').children.length, 0);
  assert.equal(editor('b'), undefined);
});

test('a rename and a trash reach the tabs of a project not shown since the start', async () => {
  const tab = rel => ({ path: `/w/b/${rel}`, data: { projectId: 'b', root: '/w/b', rel }, used: 1 });
  const stored = new Map([['editorTabs:project:b', JSON.stringify({ files: [tab('x.js'), tab('y.js')] })]]);
  const { context, editor, pathsOf } = setup({ project: true, stored });
  const entry = relativePath => ({ projectPath: '/w/b', relativePath, filePath: `/w/b/${relativePath}` });
  await context.applyProjectFileAction({ ...entry('x.js'), action: 'rename', newRelativePath: 'z.js', newFilePath: '/w/b/z.js' });
  assert.deepEqual(pathsOf('b'), ['/w/b/z.js', '/w/b/y.js']);
  assert.equal(editor('b').tabs.tabs[0].data.rel, 'z.js');
  await context.applyProjectFileAction({ ...entry('y.js'), action: 'trash' });
  assert.deepEqual(pathsOf('b'), ['/w/b/z.js']);
  assert.equal(editor('a'), undefined);
});

test('a file closed from the list leaves every editor, those not made yet too', async () => {
  const stored = new Map([
    ['other', JSON.stringify({ files: [{ path: '/a.js', data: {}, used: 1 }, { path: '/b.js', data: {}, used: 2 }] })],
    ['only', JSON.stringify({ files: [{ path: '/a.js', data: {}, used: 1 }] })],
  ]);
  const { context } = setup({ stored });
  const tabs = new context.EditorTabs(context.document.createElement(), {
    storageKey: 'here', createPanel: (el, _tab, shared) => new context.ViewerPanel(el, shared),
  });
  const a = tabs.add('/a.js');
  tabs.fill(a, 'a');
  tabs.activate(a);
  a.panel.type('typed');

  // Kept open at the question: nothing changes anywhere.
  a.panel.answer = 'cancel';
  assert.equal(await context.closeFileInEditors('/a.js', ['here', 'other', 'only']), false);
  assert.equal(context.storedEditorTabs('only').length, 1);

  a.panel.answer = 'discard';
  assert.equal(await context.closeFileInEditors('/a.js', ['here', 'other', 'only']), true);
  assert.equal(tabs.tabs.length, 0);
  assert.deepEqual(Array.from(context.storedEditorTabs('other'), file => file.path), ['/b.js']);
  assert.equal(stored.has('only'), false);
});

/** The main window with two files of project a open, and a folder of its tree. */
async function mainWithFiles() {
  const files = { '/w/a/notes.txt': 'notes', '/w/a/src/main.js': 'code', '/w/a/old.js': 'old', '/w/a/typed.js': 'typed' };
  const main = setup({ project: true, files });
  const project = main.context.findTreeProject('a');
  await main.openIn('a', 'notes.txt');
  await main.openIn('a', 'src/main.js');
  await main.openIn('a', 'notes.txt');
  main.context.filesState(project).expanded.add('src');
  return { main, project, files };
}

/** Project a's window, sharing the main window's storage. */
function filesWindow({ stored, files, drafts }, tab = 'files') {
  const win = setup({ project: true, stored, files, drafts });
  win.context.PROJECT_WINDOW = { projectId: 'a', tab };
  return win;
}

test('the project\'s Files window opens on the folder, tree and files the main window shows', async () => {
  const { main, project, files } = await mainWithFiles();
  // Left in the window the last time: one file saved, one with unsaved text.
  const own = rel => ({ path: `/w/a/${rel}`, data: { projectId: 'a', root: '/w/a', rel }, used: 9 });
  main.stored.set('editorTabs:project-window:a', JSON.stringify({ files: [own('old.js'), own('typed.js')] }));
  main.drafts.set('/w/a/typed.js', { content: 'more', base: 'typed' });
  const mine = main.stored.get('editorTabs:project:a');
  main.context.leaveFilesViewForWindow(project);

  const win = filesWindow({ stored: main.stored, files, drafts: main.drafts });
  assert.ok(win.context.takeFilesViewFromMain(project));
  assert.deepEqual(win.pathsOf('a'), ['/w/a/notes.txt', '/w/a/src/main.js', '/w/a/typed.js']);
  assert.equal(win.editor('a').tabs.lastUsed().path, '/w/a/notes.txt');
  const tree = win.context.filesState(project, '/w/a');
  assert.deepEqual([...tree.expanded], ['src']);
  assert.equal(tree.selected, 'notes.txt');
  assert.equal(win.context.currentFilesRoot(project), '/w/a');
  assert.equal(main.stored.get('editorTabs:project:a'), mine);
  // Taken once.
  assert.equal(win.context.takeFilesViewFromMain(project), null);
});

test('an open Files window follows the main window, keeping the viewer of a file it has', async () => {
  const { main, project, files } = await mainWithFiles();
  const win = filesWindow({ stored: main.stored, files });
  let drawn = 0;
  win.context.renderOverview = () => { drawn++; };
  await win.openIn('a', 'old.js');
  await win.openIn('a', 'notes.txt');
  const viewer = win.editor('a').panel;
  main.context.leaveFilesViewForWindow(project);

  const key = 'projectWindowFiles:a';
  win.listeners.storage({ key, newValue: main.stored.get(key) });
  assert.equal(drawn, 1);
  assert.deepEqual(win.pathsOf('a'), ['/w/a/notes.txt', '/w/a/src/main.js']);
  assert.equal(win.editor('a').tabs.tabs[0].panel, viewer);
  assert.equal(win.panels[0].disposed, true);
  assert.equal(main.stored.has(key), false);
});

test('a window on another tab, or opened long after, leaves the main window\'s view alone', async () => {
  const { main, project, files } = await mainWithFiles();
  main.context.leaveFilesViewForWindow(project);
  const key = 'projectWindowFiles:a';
  assert.equal(filesWindow({ stored: main.stored, files }, 'git').context.takeFilesViewFromMain(project), null);
  assert.equal(main.context.takeFilesViewFromMain(project), null);
  assert.equal(main.stored.has(key), true);

  main.stored.set(key, JSON.stringify({ ...JSON.parse(main.stored.get(key)), at: Date.now() - 120000 }));
  const late = filesWindow({ stored: main.stored, files });
  assert.equal(late.context.takeFilesViewFromMain(project), null);
  assert.equal(main.stored.has(key), false);
});

// --- The right-click menu of a tab ---

const paths = tabs => Array.from(tabs, tab => tab.path);

/** An editor with a tab for each path, filled and shown in order, over the stand-in viewer. */
function opened(files, setupOptions = {}, tabsOptions = {}) {
  const env = setup(setupOptions);
  const tabs = new env.context.EditorTabs(env.context.document.createElement(), {
    createPanel: (el, _tab, shared) => new env.context.ViewerPanel(el, shared), ...tabsOptions,
  });
  const made = files.map((file) => {
    const tab = tabs.add(file);
    tabs.fill(tab, 'text');
    tabs.activate(tab);
    return tab;
  });
  return { ...env, tabs, made };
}

/** The menu's entry of that label. */
const entry = (tabs, tab, label) => tabs.menuItems(tab).find(item => item.label === label);

test('each close action takes its tabs, and only Close and Close All take a pinned one', () => {
  const { context } = setup();
  const tabs = ['a', 'b', 'c', 'd', 'e'].map(path => ({ path, pinned: path === 'a' || path === 'd', dirty: path === 'c' }));
  const [a, b, c] = tabs;
  const take = (action, target) => paths(context.editorTabsToClose(tabs, action, target, tab => tab.dirty));
  assert.deepEqual(take('close', a), ['a']);
  assert.deepEqual(take('others', b), ['c', 'e']);
  assert.deepEqual(take('right', b), ['c', 'e']);
  assert.deepEqual(take('right', c), ['e']);
  assert.deepEqual(take('right', tabs[4]), []);
  assert.deepEqual(take('saved', c), ['b', 'e']);
  assert.deepEqual(take('all', b), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(take('others', { path: 'gone' }), []);
});

test('a pinned tab moves to the end of the pinned ones, an unpinned one right after them', () => {
  const { context } = setup();
  let tabs = ['a', 'b', 'c', 'd'].map(path => ({ path, pinned: false }));
  const [a, , c, d] = tabs;
  tabs = Array.from(context.editorTabsAfterPin(tabs, c, true));
  assert.deepEqual(paths(tabs), ['c', 'a', 'b', 'd']);
  tabs = Array.from(context.editorTabsAfterPin(tabs, d, true));
  assert.deepEqual(paths(tabs), ['c', 'd', 'a', 'b']);
  tabs = Array.from(context.editorTabsAfterPin(tabs, c, false));
  assert.deepEqual(paths(tabs), ['d', 'c', 'a', 'b']);
  assert.equal(c.pinned, false);
  assert.equal(a.pinned, false);
});

test('pins are remembered with the open files, shown on the tab, and a new tab opens after them', () => {
  const stored = new Map();
  const { tabs, made: [a, , c] } = opened(['/a', '/b', '/c'], { stored }, { storageKey: 'tabs' });
  tabs.setPinned(c, true);
  assert.deepEqual(paths(tabs.tabs), ['/c', '/a', '/b']);
  assert.ok(tabs.bar.children[0].children.some(child => child.className === 'editor-tab-pin'));
  assert.ok(!tabs.bar.children[1].children.some(child => child.className === 'editor-tab-pin'));
  assert.equal(entry(tabs, c, 'Unpin').label, 'Unpin');
  assert.ok(entry(tabs, a, 'Pin'));

  tabs.setPinned(a, true);
  tabs.activate(c);
  tabs.add('/d');
  assert.deepEqual(paths(tabs.tabs), ['/c', '/a', '/d', '/b']);

  const again = setup({ stored });
  const restored = new again.context.EditorTabs(again.context.document.createElement(), { storageKey: 'tabs' });
  assert.deepEqual(Array.from(restored.tabs, t => [t.path, t.pinned]), [['/c', true], ['/a', true], ['/d', false], ['/b', false]]);

  restored.mirror([{ path: '/b', pinned: true }, { path: '/c' }]);
  assert.deepEqual(Array.from(restored.tabs, t => [t.path, t.pinned]), [['/b', true], ['/c', false]]);
});

test('Close Others, Close to the Right and Close Saved leave pinned and, for Close Saved, unsaved tabs open', async () => {
  const first = opened(['/a', '/b', '/c', '/d']);
  first.tabs.setPinned(first.made[0], true);
  await entry(first.tabs, first.made[2], 'Close Others').onClick();
  assert.deepEqual(paths(first.tabs.tabs), ['/a', '/c']);
  assert.equal(first.tabs.active.path, '/c', 'the shown tab went: the clicked one takes its place');

  const second = opened(['/a', '/b', '/c']);
  await entry(second.tabs, second.made[0], 'Close to the Right').onClick();
  assert.deepEqual(paths(second.tabs.tabs), ['/a']);
  assert.equal(entry(second.tabs, second.made[0], 'Close to the Right').disabled, true);
  assert.equal(entry(second.tabs, second.made[0], 'Close Others').disabled, true);

  const third = opened(['/a', '/b', '/c', '/d']);
  third.tabs.setPinned(third.made[3], true);
  third.made[1].panel.type('typed');
  await entry(third.tabs, third.made[0], 'Close Saved').onClick();
  assert.deepEqual(paths(third.tabs.tabs), ['/d', '/b']);
  assert.equal(third.made[1].panel.content, 'typed');
});

test('closing several asks about unsaved tabs first, and Cancel stops there', async () => {
  const { tabs, made: [a, b, c] } = opened(['/a', '/b', '/c']);
  c.panel.type('typed');
  c.panel.answer = 'cancel';
  assert.equal(await tabs.closeSeveral([a, b, c]), false);
  assert.deepEqual(paths(tabs.tabs), ['/a', '/b', '/c']);
  assert.equal(tabs.active, c, 'the tab asked about is the one shown');

  c.panel.answer = 'discard';
  assert.equal(await tabs.closeSeveral([a, c]), true);
  assert.deepEqual(paths(tabs.tabs), ['/b']);
  assert.equal(tabs.active, b);
});

test('closing several reads no neighbor on the way, so a closed tab does not come back', async () => {
  const stored = new Map([['tabs', JSON.stringify({ files: ['/a', '/b', '/c'].map(path => ({ path })) })]]);
  const env = setup({ stored });
  const asked = [];
  const tabs = new env.context.EditorTabs(env.context.document.createElement(), {
    storageKey: 'tabs',
    createPanel: (el, _tab, shared) => new env.context.ViewerPanel(el, shared),
    onSelect: tab => asked.push(tab.path),
  });
  tabs.fill(tabs.tabs[0], 'a');
  tabs.activate(tabs.tabs[0]);
  await tabs.closeSeveral([tabs.tabs[0], tabs.tabs[1]], { keep: tabs.tabs[2] });
  assert.deepEqual(asked, ['/c']);
});

test('Close All asks first, says how many tabs have unsaved changes, and closes pinned ones too', async () => {
  const { context, tabs, made: [a, b] } = opened(['/a', '/b', '/c']);
  const questions = [];
  let answer = false;
  context.gitChangesConfirm = async (question) => { questions.push(question); return answer; };
  tabs.setPinned(a, true);
  b.panel.type('typed');
  await tabs.closeAll();
  assert.equal(tabs.tabs.length, 3);
  assert.equal(questions[0].title, 'Close all 3 tabs?');
  assert.match(questions[0].detail, /^1 tab has unsaved changes\./);

  answer = true;
  b.panel.answer = 'discard';
  assert.equal(await tabs.closeAll(), true);
  assert.equal(tabs.tabs.length, 0);
});

test('Copy Path and Copy Relative Path, from the folder of the project the file is in', () => {
  const copied = [];
  const { context, tabs, made: [inside, nested, outside] } = opened(['/w/app/src/a.js', '/w/app/lib/src/b.js', '/tmp/c.js']);
  context.api = { writeClipboard: text => copied.push(text) };
  context.cachedProjectTreeAll = { projects: [{ id: 'p', name: 'App', root: '/w/app', folders: [{ path: '/w/app/lib' }] }] };
  entry(tabs, inside, 'Copy Path').onClick();
  entry(tabs, inside, 'Copy Relative Path').onClick();
  entry(tabs, nested, 'Copy Relative Path').onClick();
  assert.deepEqual(copied, ['/w/app/src/a.js', 'src/a.js', 'src/b.js']);
  assert.equal(entry(tabs, outside, 'Copy Relative Path').disabled, true);
  assert.equal(entry(tabs, outside, 'Reveal in Explorer View').disabled, true);
  assert.equal(context.editorRelativePath('C:\\w', 'C:\\w\\src\\a.js'), 'src\\a.js');
  assert.equal(context.editorRelativePath('/w/app', '/w/application/a.js'), null);
});

test('reveal in the system is named after it, and Open in New Window keeps the tab and the unsaved text', async () => {
  for (const [platform, label] of [['darwin', 'Reveal in Finder'], ['win32', 'Reveal in File Explorer'], ['linux', 'Open Containing Folder']]) {
    const { context, tabs, made: [a] } = opened(['/a']);
    context.api = { platform };
    assert.ok(entry(tabs, a, label), label);
  }
  const { context, tabs, alerts, made: [a] } = opened(['/a']);
  const calls = [];
  let kept = true;
  context.flushViewerDrafts = () => { calls.push('drafts'); return kept; };
  context.api = { openFileWindow: async (filePath) => { calls.push(filePath); return true; } };
  a.panel.type('typed');
  assert.equal(await entry(tabs, a, 'Open in New Window').onClick(), true);
  assert.deepEqual(calls, ['drafts', '/a']);
  assert.deepEqual(paths(tabs.tabs), ['/a']);
  assert.equal(a.panel.content, 'typed');

  kept = false;
  assert.equal(await tabs.openInWindow(a), false);
  assert.deepEqual(calls, ['drafts', '/a', 'drafts'], 'no window without the draft');
  assert.match(alerts[0], /could not be kept/);
});

test('a right click on a tab opens its menu without showing the tab', () => {
  const { context, tabs, made: [, b] } = opened(['/a', '/b']);
  const menus = [];
  context.showContextMenu = (items, position) => menus.push({ items, position });
  tabs.activate(b);
  let prevented = false;
  tabs.bar.children[0]['on:contextmenu']({ preventDefault: () => { prevented = true; }, stopPropagation() {}, clientX: 5, clientY: 6 });
  assert.equal(prevented, true);
  assert.equal(tabs.active, b);
  assert.deepEqual({ ...menus[0].position }, { x: 5, y: 6 });
  assert.deepEqual(Array.from(menus[0].items).filter(item => !item.sep).map(item => item.label), [
    'Close', 'Close Others', 'Close to the Right', 'Close Saved', 'Close All…', 'Copy Path', 'Copy Relative Path',
    'Open Containing Folder', 'Reveal in Explorer View', 'Pin', 'Open in New Window',
  ]);
});

test('Reveal in Explorer View opens the folders of the project\'s tree and selects the file', async () => {
  const { context, openIn, editor, pages } = setup({ project: true, files: { '/w/a/src/deep/main.js': 'm', '/w/a/notes.txt': 'n' } });
  await openIn('a', 'src/deep/main.js');
  await openIn('a', 'notes.txt');
  const seen = [];
  Object.assign(context, {
    activeTab: 'projects',
    selectProject: (id, { tab }) => { seen.push([id, tab]); pages.shown = id; },
    CSS: { escape: value => value },
  });
  const tabs = editor('a').tabs;
  const reveal = entry(tabs, tabs.find('/w/a/src/deep/main.js'), 'Reveal in Explorer View');
  assert.equal(reveal.disabled, false);
  await reveal.onClick();
  assert.deepEqual(seen, [['a', 'files']]);
  const state = context.filesState(context.findTreeProject('a'), '/w/a');
  assert.deepEqual(Array.from(state.expanded), ['src', 'src/deep']);
  assert.equal(state.selected, 'src/deep/main.js');
  assert.equal(tabs.active.path, '/w/a/src/deep/main.js');
});
