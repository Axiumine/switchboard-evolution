// nav-back.js: the mouse's back button goes back through the screens of the
// main area, with the pointer to the right of the sidebar. The script runs
// whole, against a fake page and a fake app (the openers it calls).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = name => fs.readFileSync(path.join(__dirname, '../public', name), 'utf8');
const SIDEBAR_RIGHT = 300;
const tick = () => new Promise(resolve => setTimeout(resolve, 5));

function createApp({ depth = 20, sessions = ['s1', 's2', 's3'], plans = [] } = {}) {
  const listeners = { window: {}, document: {} };
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      elements.set(id, {
        id, style: { display: id === 'sidebar' ? '' : 'none' }, dataset: {},
        getBoundingClientRect: () => ({ right: SIDEBAR_RIGHT }),
      });
    }
    return elements.get(id);
  };
  const log = [];
  let settingsListener = null;

  // The page's global object is the window, as in the browser.
  const sandbox = {
    addEventListener: (type, fn) => { (listeners.window[type] ||= []).push(fn); },
    api: {
      getSetting: async () => ({ navBackDepth: depth }),
      onGlobalSettingsChanged: fn => { settingsListener = fn; },
    },
    document: {
      getElementById: element,
      addEventListener: (type, fn) => { (listeners.document[type] ||= []).push(fn); },
      querySelector: selector => {
        const tab = /data-tab="(\w+)"/.exec(selector)?.[1];
        return tab ? { click: () => { context.activeTab = tab; log.push(`tab:${tab}`); context.noteScreen(); } } : null;
      },
    },
    setTimeout: fn => setTimeout(fn, 0),
    clearTimeout,
    activeTab: 'sessions',
    activeSessionId: null,
    openSessions: new Map(sessions.map(id => [id, {}])),
    cachedPlans: plans.map(filename => ({ filename })),
    currentPlanFilename: '',
    projectsUi: { selectedProjectId: null },
    projectState: new Map(),
    projectNavigation: id => {
      if (!context.projectState.has(id)) context.projectState.set(id, { tab: 'overview', sessionId: null });
      return context.projectState.get(id);
    },
    findTreeProject: id => (['p1', 'p2'].includes(id) ? { id } : null),
    setProjectTab: (id, tab) => { context.projectNavigation(id).tab = tab; context.noteScreen(); },
    selectProject: id => { context.projectsUi.selectedProjectId = id; log.push(`project:${id}:${context.projectNavigation(id).tab}`); context.noteScreen(); },
    showProjectHome: () => log.push('project-home'),
    showSession: id => { context.activeSessionId = id; log.push(`session:${id}`); context.noteScreen(); },
    restoreTerminalArea: () => log.push('terminal-area'),
    openSettingsViewer: async (scope, projectPath) => {
      element('settings-viewer').dataset.scope = scope;
      element('settings-viewer').dataset.projectPath = projectPath || '';
      element('settings-viewer').style.display = 'flex';
      log.push(`settings:${scope}`);
      context.noteScreen();
    },
    closeSettingsViewer: () => { element('settings-viewer').style.display = 'none'; log.push('settings-closed'); },
    openPlan: async plan => {
      context.currentPlanFilename = plan.filename;
      element('plan-viewer').style.display = 'flex';
      log.push(`plan:${plan.filename}`);
      context.noteScreen();
    },
  };
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  vm.runInContext(read('nav-history.js'), context);
  vm.runInContext(read('nav-back.js'), context);

  /** A mouse button: the event the page gets, and whether the script took it. */
  function press(button, { x = 600, type = 'mouseup' } = {}) {
    const event = { type, button, clientX: x, defaultPrevented: false, stopped: false };
    event.preventDefault = () => { event.defaultPrevented = true; };
    event.stopImmediatePropagation = () => { event.stopped = true; };
    for (const fn of listeners.window[type] || []) fn(event);
    return event;
  }
  const click = () => { for (const fn of listeners.document.click || []) fn({ type: 'click' }); };
  return {
    context, log, press, click, element,
    changeSetting: depthNow => settingsListener({ settings: { navBackDepth: depthNow }, changed: ['navBackDepth'] }),
    /** The user opens a session and the page settles. */
    async open(id) { context.showSession(id); await tick(); },
  };
}

test('the back button goes back to the session before, with the pointer to the right of the sidebar', async () => {
  const app = createApp();
  await tick();
  await app.open('s1');
  await app.open('s2');
  await app.open('s3');
  app.log.length = 0;

  const event = app.press(3);
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.stopped, true, 'a terminal under the pointer does not get the button');
  await tick();
  assert.deepEqual(app.log, ['session:s2']);

  app.press(3);
  await tick();
  assert.deepEqual(app.log, ['session:s2', 'session:s1']);
  assert.equal(app.context.activeSessionId, 's1');
});

test('going back does not add screens, and the first screen has nothing before it', async () => {
  const app = createApp();
  await tick();
  await app.open('s1');
  await app.open('s2');
  app.log.length = 0;
  app.press(3);
  await tick();
  await tick();
  app.press(3);
  await tick();
  assert.deepEqual(app.log, ['session:s1', 'terminal-area'], 'the empty Sessions page the app started on is the first screen');
  app.log.length = 0;
  app.press(3);
  await tick();
  assert.deepEqual(app.log, []);
});

test('over the sidebar, and with other buttons, the mouse does nothing', async () => {
  const app = createApp();
  await tick();
  await app.open('s1');
  await app.open('s2');
  app.log.length = 0;

  const overSidebar = app.press(3, { x: SIDEBAR_RIGHT - 1 });
  assert.equal(overSidebar.defaultPrevented, false);
  assert.equal(overSidebar.stopped, false);
  for (const button of [0, 1, 2, 4]) assert.equal(app.press(button).defaultPrevented, false, `button ${button}`);
  await tick();
  assert.deepEqual(app.log, []);
});

test('the press and the release of the button are both kept from the page', async () => {
  const app = createApp();
  await tick();
  await app.open('s1');
  await app.open('s2');
  assert.equal(app.press(3, { type: 'mousedown' }).stopped, true);
  assert.equal(app.press(3, { type: 'auxclick' }).stopped, true);
  await tick();
  assert.deepEqual(app.log.filter(entry => entry.startsWith('session')), ['session:s1', 'session:s2'], 'only the release goes back');
});

test('the setting says how far back: 2 steps from the fourth screen reach the second', async () => {
  const app = createApp({ depth: 2, sessions: ['s1', 's2', 's3', 's4'] });
  await tick();
  for (const id of ['s1', 's2', 's3', 's4']) await app.open(id);
  app.log.length = 0;
  for (let i = 0; i < 5; i++) { app.press(3); await tick(); }
  assert.deepEqual(app.log, ['session:s3', 'session:s2']);
});

test('the depth changes while the app runs', async () => {
  const app = createApp({ depth: 10 });
  await tick();
  await app.open('s1');
  await app.open('s2');
  await app.open('s3');
  app.changeSetting(1);
  app.log.length = 0;
  app.press(3);
  await tick();
  app.press(3);
  await tick();
  assert.deepEqual(app.log, ['session:s2'], 'one step only');
});

test('0 turns the button off: the page keeps it', async () => {
  const app = createApp({ depth: 0 });
  await tick();
  await app.open('s1');
  await app.open('s2');
  app.log.length = 0;
  const event = app.press(3);
  assert.equal(event.defaultPrevented, false);
  assert.equal(event.stopped, false);
  assert.deepEqual(app.log, []);

  app.changeSetting(5);
  await app.open('s3');
  await app.open('s1');
  app.log.length = 0;
  assert.equal(app.press(3).defaultPrevented, true);
  await tick();
  assert.deepEqual(app.log, ['session:s3']);
});

test('a session that is gone is skipped', async () => {
  const app = createApp();
  await tick();
  await app.open('s1');
  await app.open('s2');
  await app.open('s3');
  app.context.openSessions.delete('s2');
  app.log.length = 0;
  app.press(3);
  await tick();
  assert.deepEqual(app.log, ['session:s1']);
});

test('the Settings page is a screen: back closes it and brings the session under it', async () => {
  const app = createApp();
  await tick();
  await app.open('s1');
  await app.open('s2');
  await app.context.openSettingsViewer('global');
  await tick();
  app.log.length = 0;
  app.press(3);
  await tick();
  assert.deepEqual(app.log, ['settings-closed', 'session:s2']);
  assert.equal(app.element('settings-viewer').style.display, 'none');
});

test('a screen reached by a click that no opener reported is recorded after the click', async () => {
  const app = createApp();
  await tick();
  await app.open('s1');
  // The Close button of a page changes the screen without an opener of ours.
  app.context.activeTab = 'stats';
  app.click();
  await tick();
  app.log.length = 0;
  app.press(3);
  await tick();
  assert.deepEqual(app.log, ['tab:sessions', 'session:s1']);
});

test('a plan comes back through openPlan, and one that is gone is skipped', async () => {
  const app = createApp({ plans: ['p1.md', 'p2.md'] });
  await tick();
  await app.open('s1');
  app.context.activeTab = 'plans';
  await app.context.openPlan({ filename: 'p1.md' });
  await tick();
  await app.context.openPlan({ filename: 'p2.md' });
  await tick();
  app.context.cachedPlans.length = 0;
  app.context.cachedPlans.push({ filename: 'p2.md' }); // p1 was deleted meanwhile
  app.log.length = 0;
  app.press(3);
  await tick();
  assert.deepEqual(app.log, ['tab:sessions', 'session:s1']);
});

test('a project comes back on the tab it was left on, and one that is gone is skipped', async () => {
  const app = createApp();
  await tick();
  app.context.activeTab = 'projects';
  app.context.selectProject('p1');
  await tick();
  app.context.setProjectTab('p1', 'git');
  await tick();
  app.context.selectProject('p2');
  await tick();
  app.context.activeTab = 'sessions';
  app.click();
  await tick();
  app.log.length = 0;

  app.press(3);
  await tick();
  assert.deepEqual(app.log, ['tab:projects', 'project:p2:overview']);

  app.log.length = 0;
  app.press(3);
  await tick();
  assert.deepEqual(app.log, ['project:p1:git'], 'its Git tab, not the Overview');
  assert.equal(app.context.projectNavigation('p1').tab, 'git');

  app.context.findTreeProject = id => (id === 'p2' ? { id } : null); // p1 is removed
  app.press(3);
  await tick();
  app.press(3);
  await tick();
  assert.equal(app.context.projectsUi.selectedProjectId, 'p1', 'nothing before it that can come back');
});

test('the Session tab of a project comes back only while its session is open', async () => {
  const app = createApp();
  await tick();
  app.context.activeTab = 'projects';
  app.context.projectNavigation('p1').sessionId = 's1';
  app.context.setProjectTab('p1', 'session');
  app.context.selectProject('p1');
  await tick();
  app.context.setProjectTab('p1', 'overview');
  await tick();
  app.log.length = 0;
  app.press(3);
  await tick();
  assert.deepEqual(app.log, ['project:p1:session']);

  app.context.setProjectTab('p1', 'git');
  await tick();
  app.context.openSessions.delete('s1');
  app.log.length = 0;
  app.press(3);
  await tick();
  assert.deepEqual(app.log, ['tab:sessions', 'terminal-area'], 'the Session tab of a closed session is skipped for the screen before it');
});

test('a project window and a session window have no history: the script does nothing there', () => {
  for (const flag of ['PROJECT_WINDOW', 'SESSION_WINDOW']) {
    const listeners = [];
    const context = vm.createContext({
      [flag]: true,
      addEventListener: (...args) => listeners.push(args),
      document: { addEventListener: (...args) => listeners.push(args) },
    });
    context.window = context;
    vm.runInContext(read('nav-history.js'), context);
    vm.runInContext(read('nav-back.js'), context);
    assert.deepEqual(listeners, [], flag);
  }
});
