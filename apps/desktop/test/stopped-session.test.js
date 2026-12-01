// What a click on a session does (public/stopped-session.js): a running one
// opens its terminal; one that is stopped or archived shows its messages, with
// Resume, and starts nothing. The page's elements are small stand-ins; how the
// panel looks is checked in the app.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const earlierMessages = require('../public/earlier-messages');

const read = name => fs.readFileSync(path.join(__dirname, '..', 'public', name), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const settle = () => new Promise(resolve => setImmediate(resolve));
const ROW_PX = 100;

function element() {
  const listeners = {};
  return {
    style: {}, hidden: false, disabled: false, textContent: '', title: '',
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {}, setPointerCapture() {},
    addEventListener(name, fn) { (listeners[name] ||= []).push(fn); },
    fire(name, event = {}) {
      for (const fn of listeners[name] || []) fn({ button: 0, pointerId: 1, detail: 1, clientY: 0, preventDefault() {}, stopPropagation() {}, ...event });
    },
  };
}

/** The messages' scrolling body: each entry is ROW_PX tall. */
function scrollingBody() {
  let html = '';
  // The accessors themselves, which Object.assign would read instead.
  return Object.defineProperties(element(), Object.getOwnPropertyDescriptors({
    rows: [], scrollTop: 0,
    get scrollHeight() { return this.rows.length * ROW_PX; },
    get innerHTML() { return html; },
    set innerHTML(value) { html = value; this.rows = []; },
    appendChild(row) { this.rows.push(row); },
    querySelectorAll: () => [],
  }));
}

/**
 * The page with the viewer. `live`: the sessions main says are running;
 * `open`: the terminals in this window ({ id: closed }). `calls` records what happened.
 */
function page({ live = [], open = {}, tail, before, openResult, unarchive = true, canFork = true } = {}) {
  const calls = [];
  const elements = new Map();
  const byId = id => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  const context = vm.createContext({
    console, Map, Set, Math, Promise, ...earlierMessages,
    document: { getElementById: byId, querySelectorAll: () => [], querySelector: () => null, createElement: element },
    activeSessionId: null, activePtyIds: new Set(), jsonlSearch: null,
    openSessions: new Map(Object.entries(open).map(([id, closed]) => [id, { closed }])),
    sessionMap: new Map(),
    placeholder: element(), terminalArea: element(), jsonlViewer: element(),
    jsonlViewerTitle: element(), jsonlViewerSessionId: element(), jsonlViewerBody: scrollingBody(),
    hideAllViewers() {},
    setActiveSession(id) { context.activeSessionId = id; },
    clearNotifications: id => calls.push(['read', id]),
    escapeHtml: text => text,
    mergeLocalCommandEntries: entries => entries,
    renderJsonlEntry: entry => ({ text: entry }),
    cliCanFork: () => canFork,
    openSession: async (session, options) => { calls.push(['open', session.sessionId, options]); return openResult; },
    unarchiveSession: async session => { calls.push(['unarchive', session.sessionId]); if (unarchive) session.archived = 0; return unarchive; },
    showResumeSessionDialog: (session, resume) => { calls.push(['dialog', session.sessionId]); resume(session, { model: 'x' }); },
    forkSessionInPlace: session => calls.push(['fork', session.sessionId]),
  });
  context.window = context;
  context.api = {
    getActiveSessions: async () => { calls.push(['ask']); return live; },
    readSessionTail: async (id, count) => { calls.push(['tail', id, count]); return tail || { entries: ['m1'], before: 0, earlier: 0 }; },
    readSessionBefore: async (...args) => { calls.push(['before', ...args]); return before(...args); },
    readSessionJsonl: async id => { calls.push(['all', id]); return { entries: ['all'] }; },
  };
  const viewer = read('jsonl-viewer.js');
  vm.runInContext(viewer.slice(viewer.indexOf('let jsonlViewRequest =')), context);
  vm.runInContext(read('stopped-session.js'), context);
  const shown = () => context.jsonlViewerBody.rows.map(row => row.text);
  return { context, calls, byId, shown, did: name => calls.filter(call => call[0] === name).map(plain) };
}

const stopped = (extra = {}) => ({ sessionId: 's1', name: 'Login work', projectPath: '/demo', runtime: 'claude', ...extra });

// --- What a click does ---

test('a click on a stopped session shows its last messages and starts nothing', async () => {
  const p = page({ tail: { entries: ['m1', 'm2'], before: 0, earlier: 0 } });
  await p.context.selectSession(stopped());
  assert.deepEqual(p.did('open'), []);
  assert.deepEqual(p.did('tail'), [['tail', 's1', 500]]);
  assert.deepEqual(p.shown(), ['m1', 'm2']);
  assert.equal(p.context.jsonlViewer.style.display, 'flex');
  assert.equal(p.byId('stopped-session').hidden, false);
  assert.deepEqual(p.did('read'), [['read', 's1']], 'seen, so no longer unread');
});

test('a session with its terminal open here opens without asking', async () => {
  const p = page({ open: { s1: false } });
  await p.context.selectSession(stopped());
  assert.deepEqual(p.did('open').map(call => call[1]), ['s1']);
  assert.deepEqual(p.did('ask'), []);
});

test('a session running without a terminal here (started from the phone, kept by herdr-core) opens it', async () => {
  const p = page({ live: ['s1'] });
  await p.context.selectSession(stopped());
  assert.deepEqual(p.did('open').map(call => call[1]), ['s1']);
});

test('a session that ended with its terminal still here is stopped', async () => {
  const p = page({ open: { s1: true } });
  await p.context.selectSession(stopped());
  assert.deepEqual(p.did('open'), []);
  assert.deepEqual(p.shown(), ['m1']);
});

test('an archived session shows its messages and stays archived', async () => {
  const p = page();
  const session = stopped({ archived: 1 });
  await p.context.selectSession(session);
  assert.deepEqual([p.did('open'), p.did('unarchive'), session.archived], [[], [], 1]);
  assert.deepEqual(p.shown(), ['m1']);
  assert.equal(p.byId('stopped-resume').textContent, 'Unarchive & resume');
  assert.equal(p.byId('stopped-state').textContent, 'Archived');
});

test('a plain terminal has no messages: it opens as before', async () => {
  const p = page();
  await p.context.selectSession(stopped({ type: 'terminal' }));
  assert.deepEqual(p.did('open').map(call => call[1]), ['s1']);
});

test('of two clicks, the last one wins even when its answer comes first', async () => {
  const p = page({ open: { s2: false } });
  let answer;
  p.context.api.getActiveSessions = () => new Promise(resolve => { answer = resolve; });
  const first = p.context.selectSession(stopped());
  await p.context.selectSession(stopped({ sessionId: 's2' }));
  answer([]);
  await first;
  assert.deepEqual(p.did('open').map(call => call[1]), ['s2']);
  assert.deepEqual(p.did('tail'), []);
});

// --- Earlier messages ---

const withEarlier = { tail: { entries: ['m31'], before: 30, earlier: 25 }, before: () => ({ entries: ['m29', 'm30'], before: 28, earlier: 15 }) };

test('the button shows at the top of the messages, when there are earlier ones', async () => {
  const p = page(withEarlier);
  await p.context.selectSession(stopped());
  const box = p.byId('load-earlier');
  assert.equal(box.hidden, false);
  assert.equal(p.byId('load-earlier-label').textContent, 'Load 10 earlier messages');
  p.context.jsonlViewerBody.scrollTop = 5000;
  p.context.jsonlViewerBody.fire('scroll');
  assert.equal(box.hidden, true);

  const none = page();
  await none.context.selectSession(stopped());
  assert.equal(none.byId('load-earlier').hidden, true);
});

test('a click loads 10 above the others, and what was on screen stays there', async () => {
  const p = page(withEarlier);
  await p.context.selectSession(stopped());
  p.context.jsonlViewerBody.scrollTop = 40;
  const button = p.byId('load-earlier-btn');
  button.fire('pointerdown', { clientY: 500 });
  button.fire('pointerup', { clientY: 500 });
  await settle();
  assert.deepEqual(p.did('before'), [['before', 's1', 30, 10]]);
  assert.deepEqual(p.shown(), ['m29', 'm30', 'm31']);
  assert.equal(p.context.jsonlViewerBody.scrollTop, 40 + 2 * ROW_PX);
  // The next one goes on from there.
  button.fire('pointerdown', { clientY: 500 });
  button.fire('pointerup', { clientY: 500 });
  await settle();
  assert.deepEqual(p.did('before')[1], ['before', 's1', 28, 10]);
});

test('slid up, the number follows the pointer and the one it is let go on is loaded', async () => {
  const p = page(withEarlier);
  await p.context.selectSession(stopped());
  const button = p.byId('load-earlier-btn');
  const bubble = p.byId('load-earlier-bubble');
  button.fire('pointerdown', { clientY: 500 });
  assert.deepEqual([bubble.hidden, bubble.textContent], [false, '10']);
  button.fire('pointermove', { clientY: 500 - earlierMessages.EARLIER_STEP_PX });
  assert.deepEqual([bubble.textContent, bubble.style.transform], ['20', `translate(-50%, ${-earlierMessages.EARLIER_STEP_PX}px)`]);
  // 25 are left: the last choice is all of them.
  button.fire('pointermove', { clientY: 100 });
  assert.equal(bubble.textContent, '25');
  assert.deepEqual(p.did('before'), [], 'stopping on a number loads nothing until it is let go');
  button.fire('pointerup', { clientY: 100 });
  assert.equal(bubble.hidden, true);
  await settle();
  assert.deepEqual(p.did('before'), [['before', 's1', 30, 25]]);
});

test('let go below the button, or cancelled, it loads nothing', async () => {
  const p = page(withEarlier);
  await p.context.selectSession(stopped());
  const button = p.byId('load-earlier-btn');
  button.fire('pointerdown', { clientY: 500 });
  button.fire('pointerup', { clientY: 500 + earlierMessages.EARLIER_CANCEL_PX });
  button.fire('pointerdown', { clientY: 500 });
  button.fire('keydown', { key: 'Escape' });
  button.fire('pointerup', { clientY: 400 });
  button.fire('pointerdown', { clientY: 500 });
  button.fire('pointercancel');
  button.fire('pointerup', { clientY: 400 });
  await settle();
  assert.deepEqual(p.did('before'), []);
});

test('from the keyboard, the arrows change the number and Enter loads it, once', async () => {
  const p = page(withEarlier);
  await p.context.selectSession(stopped());
  const button = p.byId('load-earlier-btn');
  button.fire('keydown', { key: 'ArrowUp' });
  assert.equal(p.byId('load-earlier-label').textContent, 'Load 20 earlier messages');
  button.fire('keydown', { key: 'ArrowUp' });
  button.fire('keydown', { key: 'ArrowUp' });
  assert.equal(p.byId('load-earlier-label').textContent, 'Load 25 earlier messages');
  button.fire('keydown', { key: 'ArrowDown' });
  // A key's click has no detail; the pointer's own click is not a second load.
  button.fire('click', { detail: 1 });
  button.fire('click', { detail: 0 });
  await settle();
  assert.deepEqual(p.did('before'), [['before', 's1', 30, 20]]);
});

test('a load that fails says so, keeps the messages and can be tried again', async () => {
  let fails = true;
  const p = page({ ...withEarlier, before: () => (fails ? { error: 'disk error' } : withEarlier.before()) });
  await p.context.selectSession(stopped());
  await p.context.loadEarlierMessages(10);
  assert.deepEqual(p.shown(), ['m31']);
  assert.equal(p.byId('stopped-error').textContent, 'disk error');
  fails = false;
  await p.context.loadEarlierMessages(10);
  assert.deepEqual(p.shown(), ['m29', 'm30', 'm31']);
  assert.equal(p.byId('stopped-error').textContent, '');
});

test('earlier messages that arrive after another session was chosen are dropped', async () => {
  let answer;
  const p = page({ ...withEarlier, before: () => new Promise(resolve => { answer = resolve; }) });
  await p.context.selectSession(stopped());
  const loading = p.context.loadEarlierMessages(10);
  await p.context.selectSession(stopped({ sessionId: 's2' }));
  answer(withEarlier.before());
  await loading;
  assert.deepEqual(p.shown(), ['m31']);
  assert.equal(p.byId('load-earlier-btn').disabled, false, 'the session on screen can load its own');
});

test('a session without a transcript yet says it has no messages, not an error', async () => {
  const p = page({ tail: { error: 'Session not found in cache' } });
  await p.context.selectSession(stopped());
  assert.match(p.context.jsonlViewerBody.innerHTML, /No messages found/);
  assert.equal(p.byId('stopped-session').hidden, false, 'it can still be resumed');
});

// --- Resume, options, fork ---

test('Resume starts the session; with options, with those picked in the dialog', async () => {
  const p = page();
  await p.context.selectSession(stopped());
  p.byId('stopped-resume').fire('click');
  await settle();
  p.byId('stopped-options').fire('click');
  await settle();
  assert.deepEqual(p.did('open').map(call => call.slice(1)), [['s1', null], ['s1', { model: 'x' }]]);
  assert.deepEqual(p.did('unarchive'), []);
});

test('Unarchive & resume takes it out of the archive first, without another question', async () => {
  const p = page();
  await p.context.selectSession(stopped({ archived: 1 }));
  p.byId('stopped-resume').fire('click');
  await settle();
  assert.deepEqual(p.calls.map(call => call[0]).filter(name => name === 'unarchive' || name === 'open'), ['unarchive', 'open']);

  const failed = page({ unarchive: false });
  await failed.context.selectSession(stopped({ archived: 1 }));
  failed.byId('stopped-resume').fire('click');
  await settle();
  assert.deepEqual(failed.did('open'), [], 'still archived: not started');
});

test('a resume that fails says why, and Resume can be pressed again', async () => {
  const p = page({ openResult: { ok: false, error: 'project directory no longer exists: /demo' } });
  await p.context.selectSession(stopped());
  p.byId('stopped-resume').fire('click');
  assert.equal(p.byId('stopped-resume').disabled, true);
  await settle();
  assert.equal(p.byId('stopped-error').textContent, 'project directory no longer exists: /demo');
  assert.equal(p.byId('stopped-resume').disabled, false);
});

test('Fork shows only for a CLI that can fork', async () => {
  const p = page();
  await p.context.selectSession(stopped());
  assert.equal(p.byId('stopped-fork').hidden, false);
  p.byId('stopped-fork').fire('click');
  assert.deepEqual(p.did('fork'), [['fork', 's1']]);

  const cannot = page({ canFork: false });
  await cannot.context.selectSession(stopped({ runtime: 'opencode' }));
  assert.equal(cannot.byId('stopped-fork').hidden, true);
});

test('"View messages" still shows the whole conversation, without the Resume bar', async () => {
  const p = page(withEarlier);
  await p.context.selectSession(stopped());
  await p.context.showJsonlViewer(stopped({ sessionId: 's2' }));
  assert.deepEqual(p.did('all'), [['all', 's2']]);
  assert.deepEqual(p.shown(), ['all']);
  assert.equal(p.byId('stopped-session').hidden, true);
  // Its scrolling does not bring the other session's button back.
  p.context.jsonlViewerBody.scrollTop = 0;
  p.context.jsonlViewerBody.fire('scroll');
  assert.equal(p.byId('load-earlier').hidden, true);
});

// --- Coming back to it ---

test('the session shown this way is remembered until it runs again', async () => {
  const p = page();
  assert.equal(p.context.stoppedSessionShown('s1'), false);
  await p.context.selectSession(stopped());
  assert.equal(p.context.stoppedSessionShown('s1'), true);
  p.context.openSessions.set('s1', { closed: false });
  assert.equal(p.context.stoppedSessionShown('s1'), false);
  // Resumed, then ended: its terminal is what was last shown.
  p.byId('stopped-resume').fire('click');
  await settle();
  p.context.openSessions.set('s1', { closed: true });
  assert.equal(p.context.stoppedSessionShown('s1'), false);
});

// --- Where clicks go ---

test('rows, search results, notifications and the start go through selectSession', () => {
  assert.match(read('sidebar.js'), /item\.onclick = \(\) => selectSession\(session\);/);
  const projects = read('projects-view.js');
  assert.match(projects, /hideSessionHoverPreview\(id\); selectSession\(session\); \};/);
  assert.match(projects, /row\.onclick = \(\) => selectSession\(session\);/);
  const app = read('app.js');
  assert.match(app, /else selectSession\(session\);\n\s+revealActiveSessionInSidebar\(\);/);
  assert.match(app, /onOpenSessionAlert\?\.\(\(sessionId\) => \{\n\s+const session = sessionMap\.get\(sessionId\);\n\s+if \(session\) selectSession\(session\);/);
  // The buttons that say Resume still resume.
  assert.match(projects, /label: 'Resume latest'[^\n]+openSession\(sessions\[0\]\)/);
  for (const name of ['session-overview-closed.js', 'tile-view.js']) assert.match(read(name), /\.then\(\(\) => openSession\(session\)\)/);
});

test('a project window asks the main window to do it, which allows it', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const listed = source => [.../PROJECT_WINDOW_RUN = [^;]+;/.exec(source)[0].matchAll(/'(\w+)'/g)].map(match => match[1]);
  assert.ok(listed(main).includes('selectSession'));
  assert.deepEqual(listed(read('project-window.js')), listed(main));
  assert.match(read('app.js'), /const run = \{[^}]*\bselectSession\b[^}]*\}\[name\]/);
});

test('the page loads what the panel needs before it', () => {
  const scripts = [...read('index.html').matchAll(/<script src="([^"]+)"><\/script>/g)].map(match => match[1]);
  const at = name => { assert.ok(scripts.includes(name), name); return scripts.indexOf(name); };
  assert.ok(at('earlier-messages.js') < at('stopped-session.js'));
  assert.ok(at('jsonl-viewer.js') < at('stopped-session.js'));
  assert.ok(at('stopped-session.js') < at('app.js'));
});
