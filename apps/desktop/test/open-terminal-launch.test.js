const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// The two helpers open-terminal uses for `launch`, cut from main.js and run as written.
const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
const handlerStart = main.indexOf("ipcMain.handle('open-terminal'");
const helpersStart = main.indexOf('function withoutWindowLaunch(');
assert.ok(helpersStart > 0 && handlerStart > helpersStart, 'the helpers sit before the handler');
const source = main.slice(helpersStart, handlerStart);

function load({ recordFails = false } = {}) {
  const recorded = [];
  const errors = [];
  const context = vm.createContext({
    projects: { recordSessionLaunch: (...args) => { if (recordFails) throw new Error('database is locked'); recorded.push(args); return true; } },
    log: { error: (...args) => errors.push(args) },
  });
  vm.runInContext(source, context);
  return { context, recorded, errors };
}

const LAUNCH = { launchedBy: 'parent', squadId: 'sq1', squadName: 'codex-1' };

test('a call from the window loses its launch, from a copy', () => {
  const { context } = load();
  const options = { model: 'opus', launch: LAUNCH };
  const clean = context.withoutWindowLaunch({ sender: {} }, options);
  assert.equal(Object.hasOwn(clean, 'launch'), false);
  assert.equal(clean.model, 'opus', 'the other options stay');
  assert.deepEqual(options.launch, LAUNCH, 'the caller\'s object is left as it was');
  assert.notEqual(clean, options);
});

test('a call from the launcher, which has no event, keeps its launch', () => {
  const { context } = load();
  for (const event of [null, undefined]) {
    const options = { launch: LAUNCH };
    assert.equal(context.withoutWindowLaunch(event, options), options);
  }
});

test('options without a launch, or none at all, come back as they are', () => {
  const { context } = load();
  const options = { model: 'opus' };
  assert.equal(context.withoutWindowLaunch({ sender: {} }, options), options);
  assert.equal(context.withoutWindowLaunch({ sender: {} }, undefined), undefined);
  assert.equal(context.withoutWindowLaunch({ sender: {} }, null), null);
});

test('a window call is not recorded, a launcher call is, in a plain folder without a project too', () => {
  const { context, recorded } = load();
  const asWindow = context.withoutWindowLaunch({ sender: {} }, { launch: LAUNCH });
  context.recordLaunchLink('window-session', { startFresh: true, isPlainTerminal: false, sessionOptions: asWindow });
  assert.deepEqual(recorded, []);
  const asLauncher = context.withoutWindowLaunch(null, { launch: LAUNCH });
  assert.equal(asLauncher.projectId, undefined, 'no project is involved');
  context.recordLaunchLink('child', { startFresh: true, isPlainTerminal: false, sessionOptions: asLauncher });
  assert.deepEqual(JSON.parse(JSON.stringify(recorded)), [['child', LAUNCH]]);
});

test('nothing is recorded for a resumed session or a plain terminal', () => {
  const { context, recorded } = load();
  context.recordLaunchLink('resumed', { startFresh: false, isPlainTerminal: false, sessionOptions: { launch: LAUNCH } });
  context.recordLaunchLink('terminal', { startFresh: true, isPlainTerminal: true, sessionOptions: { type: 'terminal', launch: LAUNCH } });
  context.recordLaunchLink('plain', { startFresh: true, isPlainTerminal: false, sessionOptions: { model: 'opus' } });
  context.recordLaunchLink('none', { startFresh: true, isPlainTerminal: false, sessionOptions: undefined });
  assert.deepEqual(recorded, []);
});

test('an error while recording is logged and does not stop the session', () => {
  const { context, errors } = load({ recordFails: true });
  assert.doesNotThrow(() => context.recordLaunchLink('child', { startFresh: true, isPlainTerminal: false, sessionOptions: { launch: LAUNCH } }));
  assert.equal(errors.length, 1);
  assert.match(errors[0][0], /could not record the launch/);
});

// The handler has to use them: the window's launch is dropped before anything
// reads the options, and the link is recorded once the session is running.
test('open-terminal drops the window\'s launch first and records the link after the session starts', () => {
  const body = main.slice(handlerStart);
  const strip = body.indexOf('sessionOptions = withoutWindowLaunch(_event, sessionOptions);');
  assert.ok(strip > 0);
  assert.ok(strip < body.indexOf('!mainWindow'), 'before anything else');
  assert.ok(strip < body.indexOf('const isPlainTerminal'), 'before the options are read');
  const record = body.indexOf('recordLaunchLink(sessionId, { startFresh, isPlainTerminal, sessionOptions });');
  assert.ok(record > body.indexOf('activeSessions.set(sessionId, session)'), 'after the session is registered');
  assert.equal(body.slice(0, body.indexOf('\n});\n')).includes('projects.recordSessionLaunch'), false, 'only through the helper');
});
