// How main.js connects Switchboard's tools. Its own code is cut from the file
// and run as written: first when the server starts and stops, and what happens
// to its port and its tokens; then, under Electron because db.js needs it, the
// core over the real database and modules, with every tool used over HTTP.
const { after, test: plainTest } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { inspect } = require('node:util');
const vm = require('node:vm');

const { addSink, emit } = require('../broadcast');
const { createControlTokens } = require('../session-control-tokens');
const { createMcpHttpServer } = require('../session-control-mcp');

// Every wait has a limit, so a test whose app hangs fails by itself. The
// servers it opened are closed when it ends, however it ends, and not by the
// code under test, which may be what hangs. A test that ran out of time may go
// on after that: once they are all over, nothing can open a server.
const LIMIT = 4000;
const opened = new Set();
const { createServer } = http;
http.createServer = (...args) => {
  const server = createServer(...args);
  opened.add(server);
  return server;
};

function closeServers() {
  for (const server of opened) {
    server.close();
    server.closeAllConnections?.(); // a net server has none
  }
  opened.clear();
}

after(() => {
  closeServers();
  http.createServer = () => { throw new Error('The tests are over.'); };
});

const test = (name, fn) => plainTest(name, { timeout: 60_000 }, (t) => {
  t.after(closeServers);
  return fn(t);
});

/** A promise that rejects when it takes too long. */
function within(promise, what) {
  let timer = null;
  const late = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`not in time: ${what}`)), LIMIT);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

const DESKTOP = path.join(__dirname, '..');
const main = fs.readFileSync(path.join(DESKTOP, 'main.js'), 'utf8');

function cut(from, to) {
  const start = main.indexOf(from);
  const end = main.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error(`main.js has nothing from "${from}" to "${to}"`);
  return main.slice(start, end);
}

// --- When the server starts and stops ---

const PORT = 'agentSessions:port';
const soon = () => new Promise((resolve) => { setImmediate(resolve); });

async function until(condition, what) {
  const deadline = Date.now() + LIMIT;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `not in time: ${what}`);
    await soon();
  }
}

/** Nothing listens on a port: a connection is refused, and does not just get no answer. */
async function assertNothingListens(port) {
  const socket = net.connect(port, '127.0.0.1');
  try {
    await assert.rejects(within(once(socket, 'connect'), 'a connection is refused'), { code: 'ECONNREFUSED' });
  } finally { socket.destroy(); }
}

/** What stays when the app closes: its settings and the hashes of the tokens. */
function createStore(savedPort) {
  return { settings: new Map(savedPort === undefined ? [] : [[PORT, savedPort]]), hashes: new Map() };
}

/**
 * The app's code for the tools, for when Electron is ready and for before it
 * quits, over `store`. The tokens and the server are the real ones, unless
 * `makeServer` gives another, and the core only records its events. `steps` is
 * what happens, in order. `fails` has functions that run first, to throw:
 * readPort, deleteHashes and savePort.
 */
function loadApp(t, { store = createStore(), makeServer = createMcpHttpServer, fails = {} } = {}) {
  const steps = [];
  const errors = [];
  const events = [];
  const listeners = {};
  const engine = Promise.withResolvers(); // over when the sessions herdr-core kept are known
  let whenReady = null;
  let server = null;
  let unkept = [];
  const app = { steps, errors, events, engine, store, atWindow: null, atEngineStart: () => {}, closeAnyway: false };
  app.opencode = { removedOld: 0, closed: 0 }; // what opencode-tools.js is told

  const db = {
    DATA_DIR: '/Users/demo/.switchboard-test', // nothing is written there: no message is sent
    setControlTokenHash: (id, hash) => { store.hashes.set(id, hash); },
    sessionIdForTokenHash: hash => [...store.hashes].find(([, saved]) => saved === hash)?.[0] ?? null,
    clearControlTokenHashes() {
      fails.deleteHashes?.();
      steps.push('hashes deleted');
      store.hashes.clear();
    },
  };
  const nothing = () => {};
  const context = vm.createContext({
    URL, SettingsModel: require(path.join(DESKTOP, 'public', 'settings-model.js')), sidebarWindow: { close() {}, followMainWindow() {}, isSidebarWindow: () => false, openHandler: () => null, adopt() {} }, windowTheme: { apply() {}, track() {}, options: () => ({}) }, 
    require, process, path,
    console: { log: nothing, error: nothing },
    log: { info: nothing, warn: nothing, debug: nothing, error: (...args) => { errors.push(args); } },
    app: {
      getVersion: () => '1.2.3',
      whenReady: () => ({ then: (fn) => { whenReady = fn; } }),
      on: (name, fn) => { listeners[name] = fn; },
    },
    addSink: (sink) => { t.after(addSink(sink)); },
    getSetting: (key) => {
      if (key === PORT) fails.readPort?.();
      return store.settings.get(key) ?? null;
    },
    setSetting(key, value) {
      fails.savePort?.();
      steps.push(['saved', key, value]);
      store.settings.set(key, value);
    },
    sessionsReady: Promise.resolve(),

    // The tools
    createControlTokens,
    createMcpHttpServer(deps) {
      server = makeServer(deps);
      return {
        url: () => server.url(),
        start(port) { steps.push(['start', port]); return server.start(port); },
        stop() { steps.push('stop'); return server.stop(); },
      };
    },
    createSessionControl: () => ({
      onLiveEvent: (...args) => { events.push(args); },
      checkCaller: id => ({ ok: true, callerId: id }),
      call: async callerId => ({ ok: true, value: callerId }),
      tools: () => [],
    }),
    // OpenCode's tools: opencode-tools.test.js has them.
    os: require('node:os'), emit: nothing, createRpcHandler: () => nothing,
    createOpencodeTools: () => ({
      removeOldLaunches() { app.opencode.removedOld += 1; }, close() { app.opencode.closed += 1; }, rekey: nothing,
    }),
    // The squads' messages: the real modules, which touch nothing until a message is sent.
    ...require('../squad-store'), ...require('../squad-delivery'), newMessageId: require('../opencode-sessions').newMessageId,
    lastMessages: nothing, sessionLauncher: {}, dbModule: db, sessionStates: () => [], activeSessions: new Map(),
    buildProjectsFromCache: () => [], getCachedSession: nothing, readViewerEntriesSince: nothing, getHarness: nothing,
    getHandler: nothing, effectiveSettings: nothing, disabledHarnessIds: () => new Set(),

    // When Electron is ready
    protocol: { handle: nothing }, PREVIEW_SCHEME: 'preview', handlePreviewAssetRequest: nothing,
    webPage: { setupWebPages: nothing }, electronSession: {}, shell: {}, clipboard: {}, Menu: {},
    buildMenu: nothing, initializeHiddenProjectTimestamps: nothing,
    startTerminalEngine() {
      steps.push('engine');
      app.atEngineStart();
      return engine.promise;
    },
    createWindow() {
      steps.push('window');
      app.atWindow = vm.runInContext('sessionControlReady', context);
    },
    startProjectsWatcher: nothing, startHarnessWatchers: nothing, scanSchedules: () => [], startScheduleTicker: nothing,
    projects: { importLegacySchedules: () => 0, resolveScheduleContext: nothing, isInside: nothing, buildProjectTree: nothing },
    setTimeout: () => ({ unref: nothing }),
    remoteAccessSettings: () => ({ enabled: false }), startRemoteAccess: nothing, searchFtsRecreated: false,
    populateCacheViaWorker: nothing, autoUpdater: null, BrowserWindow: {},

    // Before it quits
    discardUnkeptDrafts: false, drafts: { failed: () => unkept }, confirmLosingDrafts: () => app.closeAnyway,
    mainWindow: null, appIsQuitting: false, freezeOpenWindows: nothing,
    remoteTunnels: { stop: nothing }, remoteServer: { stop() { steps.push('remote access stops'); } },
    knowledge: { startWatching: nothing, stopWatching: nothing }, cbmClient: { stop: nothing },
    lspManager: { stopAll: nothing }, shutdownAllMcp: nothing, taskManager: { shutdown: nothing },
    projectsWatcher: null, hcEngine: null,
  });
  vm.runInContext([
    cut("// --- Switchboard's tools for sessions", 'const remoteAuth = createRemoteAuth('),
    cut('  app.whenReady().then(() => {', '} // end gotSingleInstanceLock'),
    cut("app.on('before-quit'", '// Close SQLite after all windows are closed'),
  ].join('\n'), context);

  const read = name => vm.runInContext(name, context);
  return Object.assign(app, {
    context,
    tokens: read('sessionControlTokens'),
    url: () => read('sessionControlServer').url(),
    promise: () => read('sessionControlReady'),
    ready: () => within(app.promise(), 'sessionControlReady'),
    becomeReady: () => whenReady(),
    /** The app starts with nothing to wait for; resolves once the server has started, or cannot. */
    async launch() {
      whenReady();
      engine.resolve();
      await app.ready();
      return app;
    },
    /** The user quits. With unsaved text that cannot be kept, they are asked first. Returns whether it was cancelled. */
    quit({ unsaved = false } = {}) {
      unkept = unsaved ? ['/Users/demo/app/notes.md'] : [];
      let cancelled = false;
      const returned = listeners['before-quit']({ preventDefault: () => { cancelled = true; } });
      assert.equal(returned, undefined, 'it waits for nothing');
      return cancelled;
    },
    /** The HTTP status and who the server says is calling. */
    async callWith(token) {
      const response = await fetch(app.url(), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_sessions' } }),
        signal: AbortSignal.timeout(LIMIT),
      });
      return [response.status, response.status === 200 ? JSON.parse((await response.json()).result.content[0].text) : null];
    },
  });
}

const portOf = app => Number(new URL(app.url()).port);

/** A port that another program listens on until the test ends. */
async function takenPort() {
  const other = net.createServer(socket => socket.destroy());
  opened.add(other);
  other.listen(0, '127.0.0.1');
  await within(once(other, 'listening'), 'the other program listens');
  return other.address().port;
}

test('before the app starts, the server does not run and its promise can be waited for', async (t) => {
  const app = loadApp(t);
  assert.equal(await app.ready(), undefined);
  assert.equal(app.url(), '');
  assert.deepEqual(app.steps, []);
});

test("the core hears the app's events before any kept session is picked up", async (t) => {
  const app = loadApp(t);
  app.atEngineStart = () => {
    emit('session-forked', 'old', 'new');
    emit('terminal-data', 'new', 'text');
  };
  app.becomeReady();
  assert.deepEqual(JSON.parse(JSON.stringify(app.events)), [['session-forked', ['old', 'new']], ['terminal-data', ['new', 'text']]]);
});

test('the server starts only once the kept sessions are known, and the window already waits for it', async (t) => {
  const app = loadApp(t);
  app.becomeReady();
  assert.deepEqual(app.steps, ['engine', 'window']);
  let isReady = false;
  app.promise().then(() => { isReady = true; });
  assert.equal(app.atWindow, app.promise());
  for (let i = 0; i < 5; i++) await soon();
  assert.deepEqual([isReady, app.url(), app.steps], [false, '', ['engine', 'window']]);

  app.engine.resolve();
  await app.ready();
  assert.match(app.url(), /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  assert.deepEqual(app.steps.slice(2, 3), [['start', 0]]);
  assert.deepEqual(app.errors, []);
});

test('the first start saves its port and deletes nothing', async (t) => {
  const app = await loadApp(t).launch();
  assert.deepEqual(app.steps.slice(2), [['start', 0], ['saved', PORT, portOf(app)]]);
  assert.deepEqual([...app.store.settings], [[PORT, portOf(app)]]);
  assert.deepEqual(await app.callWith(app.tokens.issue('s1')), [200, 's1']);
  assert.deepEqual(app.errors, []);
});

test('on the same port again, nothing is saved or deleted, and the tokens still work', async (t) => {
  const first = await loadApp(t).launch();
  const port = portOf(first);
  const token = first.tokens.issue('s1');
  assert.equal(first.quit(), false);
  await assertNothingListens(port);

  const second = await loadApp(t, { store: first.store }).launch();
  assert.equal(portOf(second), port);
  assert.deepEqual(second.steps.slice(2), [['start', port]]);
  assert.deepEqual(await second.callWith(token), [200, 's1']);
});

test('on another port, every hash is deleted and then the port is saved, before any request', async (t) => {
  const taken = await takenPort();
  const store = createStore(taken);
  const tokens = createControlTokens({ db: { setControlTokenHash: (id, hash) => store.hashes.set(id, hash) } });
  const old = ['s1', 's2'].map(tokens.issue);

  // The first thing that happens once the server listens, apart from what the app does at once.
  let app;
  const makeServer = (deps) => {
    const server = createMcpHttpServer(deps);
    return {
      ...server,
      start(port) {
        const started = server.start(port);
        started.then(() => { setImmediate(() => app.steps.push('anything else')); });
        return started;
      },
    };
  };
  app = loadApp(t, { store, makeServer });
  await app.launch();
  await soon();
  await soon();
  const port = portOf(app);
  assert.notEqual(port, taken);
  assert.deepEqual(app.steps.slice(2), [['start', taken], 'hashes deleted', ['saved', PORT, port], 'anything else']);
  for (const token of old) assert.deepEqual(await app.callWith(token), [401, null]);
  const token = app.tokens.issue('s1');
  assert.deepEqual(await app.callWith(token), [200, 's1']);
  assert.deepEqual(await app.callWith(old[0]), [401, null]);
  assert.deepEqual(app.errors, []);

  // The new port is the saved one now.
  app.quit();
  const next = await loadApp(t, { store }).launch();
  assert.deepEqual(next.steps.slice(2), [['start', port]]);
  assert.deepEqual(await next.callWith(token), [200, 's1']);
});

/** A server that says it listens on the port it was asked for, or on `free` when that is 0. */
function obedientServer(free = 50_000) {
  let port = null;
  return () => ({
    start: async (wanted) => { port = wanted || free; return port; },
    stop: async () => { port = null; },
    url: () => (port ? `http://127.0.0.1:${port}/mcp` : ''),
  });
}

test('a saved value that is not a port counts as no saved port', async (t) => {
  for (const saved of [null, 0, -1, 65536, 1.5, 1e9, '47000', '', true, {}, [47000], Number.NaN, Infinity]) {
    const store = createStore(saved);
    store.hashes.set('s1', 'hash');
    const app = await loadApp(t, { store, makeServer: obedientServer() }).launch();
    assert.deepEqual(app.steps.slice(2), [['start', 0], ['saved', PORT, 50_000]], inspect(saved));
    assert.deepEqual([...store.hashes], [['s1', 'hash']], inspect(saved));
  }
  for (const saved of [1, 1024, 65535]) {
    const app = await loadApp(t, { store: createStore(saved), makeServer: obedientServer() }).launch();
    assert.deepEqual(app.steps.slice(2), [['start', saved]], String(saved));
  }
});

test('when the server cannot start, nothing is saved or deleted, and the app goes on', async (t) => {
  const cause = Object.assign(new Error('listen EMFILE'), { code: 'EMFILE' });
  const noServer = () => ({ start: async () => { throw cause; }, stop: async () => {}, url: () => '' });
  for (const saved of [undefined, 47_000]) {
    const store = createStore(saved);
    store.hashes.set('s1', 'hash');
    const app = await loadApp(t, { store, makeServer: noServer }).launch();
    assert.equal(app.url(), '');
    assert.equal(app.errors.length, 1);
    assert.equal(app.errors[0].at(-1), cause);
    assert.deepEqual([...store.settings], saved === undefined ? [] : [[PORT, saved]]);
    assert.deepEqual([...store.hashes], [['s1', 'hash']]);
    assert.ok(!app.steps.includes('hashes deleted'));
    assert.equal(app.quit(), false);
  }
});

test('when the kept sessions or the saved port cannot be read, the server does not start, and the app goes on', async (t) => {
  const engineFails = loadApp(t);
  engineFails.becomeReady();
  engineFails.engine.reject(new Error('no engine'));
  assert.equal(await engineFails.ready(), undefined);

  const readFails = await loadApp(t, { fails: { readPort() { throw new Error('database is locked'); } } }).launch();
  for (const app of [engineFails, readFails]) {
    assert.equal(app.url(), '');
    assert.equal(app.errors.length, 1);
    assert.equal(app.steps.some(([step]) => step === 'start' || step === 'saved'), false);
  }
});

test('a server whose old tokens cannot be deleted, or whose port cannot be saved, does not stay open', async (t) => {
  const cause = new Error('database is locked');
  const fail = () => { throw cause; };
  // [what fails, with a saved port, what happened before it]
  const cases = [
    [{ deleteHashes: fail }, true, []],
    [{ savePort: fail }, true, ['hashes deleted']],
    [{ savePort: fail }, false, []],
  ];
  for (const [fails, hasPort, before] of cases) {
    const saved = hasPort ? await takenPort() : undefined;
    const store = createStore(saved);
    let listened = null;
    const makeServer = (deps) => {
      const server = createMcpHttpServer(deps);
      return { ...server, start: async (port) => { listened = await server.start(port); return listened; } };
    };
    const app = await loadApp(t, { store, makeServer, fails }).launch();
    const what = JSON.stringify([Object.keys(fails), hasPort]);
    assert.deepEqual(app.steps.slice(2), [['start', saved ?? 0], ...before, 'stop'], what);
    assert.equal(app.url(), '', what);
    assert.deepEqual([...store.settings], hasPort ? [[PORT, saved]] : [], what);
    assert.deepEqual(app.errors.map(entry => entry.at(-1)), [cause], what);
    assert.ok(listened > 0);
    await assertNothingListens(listened);
  }
});

test('a quit stops the server for good', async (t) => {
  const app = await loadApp(t).launch();
  const port = portOf(app);
  assert.equal(app.quit(), false);
  assert.equal(app.url(), '');
  await assertNothingListens(port);
  const steps = [...app.steps];
  assert.equal(steps.at(-1), 'stop');
  assert.equal(app.quit(), false, 'it may come again');
  assert.deepEqual(app.store.settings.get(PORT), port);
  assert.equal(app.url(), '');
  assert.deepEqual(app.errors, []);
});

test("a start removes the old launch folders of OpenCode's sessions, and a quit closes its connections", async (t) => {
  const app = loadApp(t);
  app.becomeReady();
  assert.deepEqual(app.opencode, { removedOld: 0, closed: 0 }, 'not before the kept sessions are known');
  app.engine.resolve();
  await app.ready();
  assert.deepEqual(app.opencode, { removedOld: 1, closed: 0 });
  assert.equal(app.quit(), false);
  assert.deepEqual(app.opencode, { removedOld: 1, closed: 1 });
});

test('neither a quit nor the promise waits for a server that never closes', async (t) => {
  const never = new Promise(() => {});
  const fail = () => { throw new Error('database is locked'); };
  const serverThat = start => () => ({ start, stop: () => never, url: () => '' });

  const running = await loadApp(t, { makeServer: serverThat(async () => 50_000) }).launch();
  assert.equal(running.quit(), false);
  assert.equal(running.steps.at(-1), 'stop');

  const portNotSaved = await loadApp(t, { makeServer: serverThat(async () => 50_000), fails: { savePort: fail } }).launch();
  const notStarted = await loadApp(t, { makeServer: serverThat(async () => fail()) }).launch();
  for (const app of [portNotSaved, notStarted]) assert.deepEqual([app.steps.at(-1), app.errors.length], ['stop', 1]);

  const starting = Promise.withResolvers();
  const quitting = loadApp(t, { makeServer: serverThat(() => starting.promise) });
  quitting.becomeReady();
  quitting.engine.resolve();
  await until(() => quitting.steps.some(([step]) => step === 'start'), 'the server is told to start');
  assert.equal(quitting.quit(), false);
  starting.resolve(50_000);
  await quitting.ready();
});

test('after a quit, a server that was waiting for the kept sessions never starts', async (t) => {
  for (const settle of ['resolve', 'reject']) {
    const app = loadApp(t);
    app.becomeReady();
    assert.equal(app.quit(), false);
    // Something else keeps the app open after all (will-prevent-unload).
    app.context.appIsQuitting = false;
    app.engine[settle](new Error('the engine closed'));
    await app.ready();
    await soon();
    assert.equal(app.url(), '');
    assert.equal(app.steps.some(([step]) => step === 'start'), false, settle);
    assert.deepEqual(app.errors, [], settle);
  }
});

test('a quit while the server starts stops it, saves nothing and deletes nothing', async (t) => {
  for (const outcome of ['starts', 'fails']) {
    const starting = Promise.withResolvers();
    let port = null;
    const makeServer = () => ({
      start: async () => { port = await starting.promise; return port; },
      stop: async () => { port = null; }, // too early for a server that does not know its port yet
      url: () => (port ? `http://127.0.0.1:${port}/mcp` : ''),
    });
    const store = createStore(47_000);
    store.hashes.set('s1', 'hash');
    const app = loadApp(t, { store, makeServer });
    app.becomeReady();
    app.engine.resolve();
    await until(() => app.steps.some(([step]) => step === 'start'), 'the server is told to start');
    assert.equal(app.quit(), false);
    if (outcome === 'starts') starting.resolve(47_001);
    else starting.reject(new Error('stopped'));
    await app.ready();
    assert.equal(app.url(), '', outcome);
    assert.deepEqual([...store.settings], [[PORT, 47_000]], outcome);
    assert.deepEqual([...store.hashes], [['s1', 'hash']], outcome);
    assert.deepEqual(app.errors, [], 'a quit is not an error');
  }
});

test('a quit right after the real server was told to start keeps it from listening', async (t) => {
  const store = createStore();
  let app;
  let outcome = null;
  const makeServer = (deps) => {
    const server = createMcpHttpServer(deps);
    return {
      ...server,
      start(port) {
        const started = server.start(port);
        started.then(() => { outcome = 'started'; }, () => { outcome = 'stopped'; });
        app.quit();
        return started;
      },
    };
  };
  app = loadApp(t, { store, makeServer });
  await app.launch();
  await soon();
  assert.equal(outcome, 'stopped');
  assert.equal(app.url(), '');
  assert.deepEqual([...store.settings], []);
  assert.deepEqual(app.errors, []);
});

test('a quit that the user cancels leaves the server as it was', async (t) => {
  const running = await loadApp(t).launch();
  const token = running.tokens.issue('s1');
  const before = [...running.steps];
  assert.equal(running.quit({ unsaved: true }), true);
  assert.deepEqual(running.steps, before, 'nothing is stopped');
  assert.deepEqual(await running.callWith(token), [200, 's1']);
  // They quit again and accept to lose the text.
  running.closeAnyway = true;
  assert.equal(running.quit({ unsaved: true }), false);
  assert.equal(running.url(), '');

  const waiting = loadApp(t);
  waiting.becomeReady();
  assert.equal(waiting.quit({ unsaved: true }), true);
  waiting.engine.resolve();
  await waiting.ready();
  assert.deepEqual(await waiting.callWith(waiting.tokens.issue('s1')), [200, 's1'], 'it still starts');
});

test('only one place starts the server, and the events are connected while main.js loads', () => {
  assert.equal(main.split('sessionControlServer.start(').length, 2);
  assert.equal(main.split('startSessionControl()').length, 3, 'its definition and the one call, when Electron is ready');
  assert.ok(main.includes('\naddSink((channel, args) => sessionControl.onLiveEvent(channel, args));\n'), 'not in a function');
  const tools = cut("// --- Switchboard's tools for sessions", 'const remoteAuth = createRemoteAuth(');
  assert.doesNotMatch(tools, /ipcMain|emit\(|remoteLocalMethods|webContents/, 'nothing for a window or a phone');
});

test("what the user types reaches the terminal and holds a squad's wake; the window asks for a session's squad story", () => {
  const handlers = {};
  const written = [];
  const typed = [];
  const context = vm.createContext({
    ipcMain: { on: (name, fn) => { handlers[name] = fn; }, handle: (name, fn) => { handlers[name] = fn; } },
    activeSessions: new Map([
      ['temp', { realSessionId: 'real', exited: false, pty: { write: (data) => { written.push(['temp', data]); } } }],
      ['plain', { exited: false, pty: { write: (data) => { written.push(['plain', data]); } } }],
      ['ended', { exited: true, pty: { write: () => { throw new Error('it has ended'); } } }],
    ]),
    squadDelivery: { onUserInput: (id, data) => { typed.push([id, data]); } },
    sessionControl: { squadStory: id => (id === 's1' ? { file: '/Users/demo/data/squads/sq/story.md' } : { error: 'This session is not in a squad.' }) },
  });
  vm.runInContext(cut('// --- IPC: terminal-input (fire-and-forget) ---', '// --- IPC: terminal-resize'), context);
  for (const [id, data] of [['temp', 'ab'], ['plain', '\r'], ['ended', 'x'], ['nobody', 'x']]) handlers['terminal-input'](null, id, data);
  assert.deepEqual(written, [['temp', 'ab'], ['plain', '\r']]);
  assert.deepEqual(typed, [['real', 'ab'], ['plain', '\r']], 'under the id each session has now');
  assert.deepEqual(handlers['get-squad-story'](null, 's1'), { file: '/Users/demo/data/squads/sq/story.md' });
  for (const id of [42, null, undefined]) assert.deepEqual(handlers['get-squad-story'](null, id), { error: 'This session is not in a squad.' }, String(id));
});

// --- The connected core, over the real database ---

/**
 * The app's code for the tools, with its launches, its stops and what comes
 * from a session's terminal, cut from main.js and run as written. The database,
 * the projects, the session cache, the events, the handlers, the CLIs, the link
 * check and the server are the real ones, in temporary folders. Only the
 * terminals are fakes: `ptys` has them, in order. It uses nothing outside
 * itself, because it runs under Electron.
 */
async function startWholeApp(root, home) {
  const assert = require('node:assert/strict');
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const load = name => require(path.join(root, name));
  const db = load('db');
  const projects = load('projects');
  const sessionCache = load('session-cache');
  const registry = load('ipc-registry');
  const broadcast = load('broadcast');
  const harnesses = load('harnesses');
  const shells = load('shell-profiles');

  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  const cut = (from, to) => {
    const start = main.indexOf(from);
    const end = main.indexOf(to, start);
    if (start < 0 || end < 0) throw new Error(`main.js has nothing from "${from}" to "${to}"`);
    return main.slice(start, end);
  };

  // Two projects, each with a folder outside its root, and one folder in none.
  const folders = Object.fromEntries(['app', 'app-api', 'other', 'loose'].map(name => [name, path.join(home, name)]));
  for (const folder of Object.values(folders)) fs.mkdirSync(folder);
  const now = '2025-01-01T00:00:00Z';
  db.insertProject({ id: 'p1', name: 'App', slug: 'app', root: folders.app, created: now, modified: now });
  db.insertProject({ id: 'p2', name: 'Other', slug: 'other', root: folders.other, created: now, modified: now });
  db.upsertProjectFolder({ projectId: 'p1', path: folders['app-api'], mode: 'in-place' });
  db.insertTrack({ id: 't1', projectId: 'p1', name: 'Api', cwd: folders['app-api'], created: now });

  const activeSessions = new Map();
  const ptys = [];
  const errors = [];
  const quiet = () => {};
  const log = { info: quiet, warn: quiet, debug: quiet, error: (...args) => { errors.push(args); } };
  const projectsDir = harnesses.getHarness('claude').sessionsRoot();
  assert.ok(projectsDir.startsWith(home), 'the CLIs look in the temporary home folder');
  fs.mkdirSync(projectsDir, { recursive: true });
  sessionCache.init({ PROJECTS_DIR: projectsDir, activeSessions, log, db });
  const { buildProjectsFromCache } = sessionCache;
  projects.init({ db, log, buildProjectsFromCache });

  const ipcMain = { handle() {}, on() {} };
  registry.install(ipcMain);
  const captured = {};
  const context = vm.createContext({
    URL, SettingsModel: load('public/settings-model'), sidebarWindow: { close() {}, followMainWindow() {}, isSidebarWindow: () => false, openHandler: () => null, adopt() {} }, windowTheme: { apply() {}, track() {}, options: () => ({}) }, 
    require: name => (name.startsWith('./') ? load(name) : require(name)),
    path, fs, os: require('node:os'), process, console, log, ipcMain, activeSessions,
    app: { getVersion: () => '1.2.3', getPath: () => path.join(home, 'user-data') },
    ...db, dbModule: db, projects, buildProjectsFromCache,
    ...broadcast, getHandler: registry.getHandler,
    ...load('resolve-effective-settings'), ...load('cli-state'), ...load('session-launch'), ...load('session-states'),
    ...load('transcript-reader'), ...load('remote-launch'), ...load('encode-project-path'),
    ...load('jsonl-scan'), ...load('session-control-tokens'), ...load('session-control-mcp'), ...load('session-control'),
    ...load('session-mcp-config'), ...load('launched-settings'), ...load('opencode-tools'),
    ...load('squad-store'), ...load('squad-delivery'), newMessageId: load('opencode-sessions').newMessageId,
    createSessionControl(deps) {
      captured.deps = deps;
      return load('session-control').createSessionControl(deps);
    },
    getHarness: harnesses.getHarness, DEFAULT_HARNESS: harnesses.DEFAULT_HARNESS, progressBusyState: harnesses.progressBusyState,
    PROJECTS_DIR: projectsDir, MAX_BUFFER_SIZE: 1 << 20,
    isWslShell: shells.isWslShell, shellArgs: shells.shellArgs, quoteArgvForShell: shells.quoteArgvForShell, envSourcePrefix: shells.envSourcePrefix,
    loopbackProxyPrefix: shells.loopbackProxyPrefix,
    resolveShell: () => ({ id: 'test', path: '/bin/zsh' }), effectiveShellProfileId: () => 'test',
    claimSessionId: quiet, notifyRendererProjectsChanged: quiet, closeMcpServer: quiet,
    createTerminalActivity: () => ({ feedData: () => null }), startTerminalActivitySweep: quiet,
    terminalFanout: { feed: quiet }, sessionWindows: { takeOwnership: quiet, reattach: quiet },
    knowledge: { sessionLaunch: () => ({}), sessionEnded: quiet },
    createProjectWorktree: async (...args) => ({ error: 'This app makes no worktrees.', args }),
    claudeTrust: load('claude-trust'),
    sessionsReady: Promise.resolve(), mainWindow: {}, appIsQuitting: false, hcEngine: null, cleanPtyEnv: {},
    pty: {
      spawn(file, args, options) {
        const terminal = {
          file, args, options, kills: 0,
          onData(fn) { terminal.write = fn; },
          onExit(fn) { terminal.exit = () => fn({ exitCode: 0, signal: 1 }); },
          kill() { terminal.kills += 1; },
        };
        ptys.push(terminal);
        return terminal;
      },
    },
  });
  vm.runInContext([
    cut('const SETTING_DEFAULTS = {', '// --- Harness enablement ---'),
    cut('function disabledHarnessIds()', 'function harnessEnabled('),
    cut('function effectiveSettings(', "ipcMain.handle('get-effective-settings'"),
    cut("ipcMain.handle('stop-session'", '// --- IPC: RAM task manager ---'),
    cut('function wireSessionPty(', '/**\n * Start herdr-core unless'),
    cut('function claimKnownClaudeId(', '/**\n * Claim the known ids'),
    cut('function withoutWindowLaunch(', '// --- IPC: terminal-input'),
    cut('const sessionLauncher = createSessionLauncher({', 'const remoteAuth = createRemoteAuth('),
  ].join('\n'), context);

  const read = name => vm.runInContext(name, context);
  const app = {
    db, projects, folders, activeSessions, ptys, errors, context, read, log, buildProjectsFromCache,
    deps: captured.deps,
    control: read('sessionControl'),
    tokens: read('sessionControlTokens'),
    server: read('sessionControlServer'),
    emit: broadcast.emit,
    sessionStates: () => load('session-states').sessionStates(activeSessions),
    /** Open a session as the user does, and give it a token. */
    async open(id, folder = folders.app, options = {}) {
      const result = await registry.getHandler('open-terminal').fn({ sender: null }, id, folder, true, { mcpEmulation: false, unattended: true, ...options });
      assert.equal(result.ok, true, result.error);
      return app.tokens.issue(id);
    },
    /** A session's title says it works, or that it is done. */
    work: (id) => { app.ptyOf(id).write('\x1b]0;⠂ Working\x07'); },
    rest: (id) => { app.ptyOf(id).write('\x1b]0;✳ Done\x07'); },
    ptyOf: id => activeSessions.get(id).pty,
    /** A session's row in the index, with a transcript unless `messages` is null. */
    index(sessionId, folder, messages, row = {}) {
      const sessionFile = path.join(home, `${sessionId}.jsonl`);
      if (messages) {
        fs.writeFileSync(sessionFile, messages.map(([role, content], i) => JSON.stringify({
          type: role, sessionId, uuid: `${sessionId}-${i}`, message: { role, content, ...(role === 'assistant' && { id: `m${i}` }) },
        }) + '\n').join(''));
      }
      db.upsertCachedSessions([{
        sessionId, folder: path.basename(folder), projectPath: folder, summary: `Summary of ${sessionId}`, firstPrompt: 'Hello',
        created: now, modified: now, messageCount: 1, runtime: 'claude', sessionFile, ...row,
      }]);
    },
    async use(token, name, args = {}, { signal } = {}) {
      const response = await fetch(app.server.url(), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: name, method: 'tools/call', params: { name, arguments: args } }),
        signal,
      });
      if (response.status !== 200) return { status: response.status };
      const { result } = await response.json();
      const text = result.content[0].text;
      return result.isError ? { error: text } : { value: JSON.parse(text) };
    },
    async start() {
      await read('startSessionControl()');
      assert.notEqual(app.server.url(), '', String(errors));
    },
    async close() {
      await app.server.stop();
      db.closeDb();
    },
  };
  return app;
}

/** Run `body` under Electron with the whole app, in a temporary home and data folder. */
function onWholeApp(body) {
  // Its real path: a launch refuses folders that go through a link.
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-control-')));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', HOME: home, USERPROFILE: home, SWITCHBOARD_DATA_DIR: path.join(dir, 'data') };
  // CLAUDE_CONFIG_DIR too: Claude Code's config must be the temporary home's.
  for (const name of ['CODEX_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CONFIG_HOME', 'OPENCODE_DB', 'CLAUDE_CONFIG_DIR']) delete env[name];
  try {
    const result = spawnSync(require('electron'), ['-e', `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      const path = require('node:path');
      const plain = value => JSON.parse(JSON.stringify(value));
      const NOT_OPEN = 'This session is not open in Switchboard. Open it there to use these tools.';
      const TOOLS_OFF = "Switchboard's tools are turned off for this folder.";
      const FAILED = 'Switchboard could not complete this call.';
      ${startWholeApp}
      (async () => {
        const app = await startWholeApp(${JSON.stringify(DESKTOP)}, ${JSON.stringify(home)});
        const { db, deps, folders } = app;
        try {
          ${body}
        } finally { await app.close(); }
        process.stdout.write('finished');
      })().catch((err) => { console.error(err); process.exitCode = 1; });
    `], { cwd: DESKTOP, env, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
    assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
    assert.match(result.stdout, /finished$/, 'it ran to the end');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('the core gets the app\'s own functions', () => {
  onWholeApp(`
    assert.deepEqual(Object.keys(deps).sort(), ['agentState', 'carryClaudeAnswers', 'createWorktree', 'db', 'emit', 'hasTools', 'isCliEnabled', 'launcher',
      'liveState', 'liveStates', 'log', 'newId', 'projects', 'readTail', 'settingsFor', 'squads', 'stopEnded', 'stopSession', 'wake']);
    assert.equal(deps.launcher, app.read('sessionLauncher'));
    // Claude Code's answer about external CLAUDE.md imports, in the temporary home's config (claude-trust.js).
    const claudeConfig = path.join(require('node:os').homedir(), '.claude.json');
    await deps.carryClaudeAnswers(folders.app, folders.other);
    assert.equal(fs.existsSync(claudeConfig), false, 'without a config there is nothing to change');
    fs.writeFileSync(claudeConfig, JSON.stringify({ projects: { [folders.app]: { hasClaudeMdExternalIncludesApproved: true, hasClaudeMdExternalIncludesWarningShown: true } } }));
    await deps.carryClaudeAnswers(folders.app, folders.other);
    assert.equal(JSON.parse(fs.readFileSync(claudeConfig, 'utf8')).projects[folders.other].hasClaudeMdExternalIncludesApproved, true);
    fs.rmSync(claudeConfig);
    // The Worktrees tab's own: the new folder is attached and trusted as one the user makes there.
    const spec = { repoPath: folders.app, mode: 'new', branch: 'feat/x', attach: true };
    assert.deepEqual(plain(await deps.createWorktree('p1', spec)), { error: 'This app makes no worktrees.', args: ['p1', spec] });
    assert.equal(deps.emit, app.emit);
    assert.equal(deps.squads, app.read('squadStore'));
    // The squads' files are in the data folder.
    const { file } = deps.squads.post({ squadId: 'sq', from: 'lead', to: 'owner', subject: 'S', body: 'B' });
    assert.equal(file, path.join(db.DATA_DIR, 'squads', 'sq', 'messages', '0001-lead-to-owner.md'));
    assert.equal(deps.db, db);
    assert.equal(deps.log, app.log);
    assert.equal(deps.settingsFor, app.context.effectiveSettings);
    assert.deepEqual(Object.keys(deps.projects).sort(), ['hasSessions', 'isInside', 'listProjectFolders', 'listProjectSessions',
      'listProjects', 'listTracks', 'resolveScheduleContext']);
    for (const name of ['listProjects', 'listProjectFolders', 'listTracks']) assert.equal(deps.projects[name], db[name], name);
    for (const name of ['resolveScheduleContext', 'isInside']) assert.equal(deps.projects[name], app.projects[name], name);

    const ids = [deps.newId(), deps.newId()];
    for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.notEqual(ids[0], ids[1]);

    // The settings are read each time.
    const settings = deps.settingsFor(folders.app);
    assert.deepEqual([settings.agentSessions, settings.agentSessionsMaxChildren, settings.agentSessionsMaxDepth, settings.agentSessionsMaxRunning],
      [true, 6, 2, 10]);
    db.setSetting('project:' + folders.app, { agentSessions: false, agentSessionsMaxDepth: 4 });
    assert.deepEqual([deps.settingsFor(folders.app).agentSessions, deps.settingsFor(folders.app).agentSessionsMaxDepth], [false, 4]);
    assert.equal(deps.settingsFor(folders.other).agentSessions, true);
    const enabled = () => ['claude', 'codex', 'opencode'].map(deps.isCliEnabled);
    assert.deepEqual(enabled(), [true, true, true]);
    db.setSetting('global', { disabledHarnesses: ['codex', 'opencode'] });
    assert.deepEqual(enabled(), [true, false, false]);
    db.setSetting('global', { disabledHarnesses: ['claude'] });
    assert.deepEqual(enabled(), [false, true, true]);
    assert.deepEqual(app.errors, []);
  `);
});

test('the core sees the live sessions as session-states.js shows them, by their current id only', () => {
  onWholeApp(`
    assert.deepEqual([plain(deps.liveStates()), deps.liveState('s1')], [[], null]);
    await app.open('s1', folders.app, { projectId: 'p1', trackId: 't1' });
    await app.open('temporary', folders.other, { runtime: 'codex' });
    await app.open('terminal', folders.loose, { type: 'terminal' });
    app.work('s1');
    assert.deepEqual(plain(deps.liveStates()), plain(app.sessionStates()));
    const { startedAt, ...state } = deps.liveState('s1');
    assert.ok(startedAt > 0);
    assert.deepEqual(plain(state), { sessionId: 's1', type: 'cli', runtime: 'claude', projectPath: folders.app, projectId: 'p1', trackId: 't1',
      busy: true, subagents: false, attention: false, exited: false, starting: false });
    assert.deepEqual([deps.liveState('temporary').runtime, deps.liveState('temporary').starting, deps.liveState('terminal').type], ['codex', true, 'terminal']);
    // The real id is known and the session is still under the temporary one.
    app.activeSessions.get('temporary').realSessionId = 'real';
    assert.equal(deps.liveState('temporary'), null);
    assert.equal(deps.liveState('real').runtime, 'codex');
    assert.equal(deps.liveState('nobody'), null);
    assert.deepEqual(app.errors, []);
  `);
});

test('the core lists the sessions of a project, its tracks too, and knows which folders have sessions', () => {
  onWholeApp(`
    app.index('in-root', folders.app, null);
    app.index('in-track', folders['app-api'], null);
    db.setSessionAssignment('in-track', 'p1', 't1');
    for (const [id, folder] of [['archived', folders.loose], ['archived-in-root', folders.app]]) {
      app.index(id, folder, null);
      db.setArchived(id, 1);
    }
    app.index('elsewhere', folders.other, null);
    await app.open('running', folders.app, { projectId: 'p1' });
    await app.open('terminal', path.join(folders.app, '..', 'app-api'), { type: 'terminal', projectId: 'p1' });

    const { listProjectSessions, hasSessions } = deps.projects;
    const rows = listProjectSessions('p1');
    assert.ok(Array.isArray(rows));
    const node = app.projects.buildProjectTree(false).projects.find(project => project.id === 'p1');
    assert.deepEqual(plain(rows), plain([...node.sessions, ...node.tracks.flatMap(track => track.sessions)]));
    const row = rows.find(one => one.sessionId === 'in-track');
    assert.deepEqual([row.runtime, row.projectPath, row.projectId, row.trackId, row.archived], ['claude', folders['app-api'], 'p1', 't1', 0]);
    assert.ok(rows.some(one => one.sessionId === 'in-root') && rows.some(one => one.sessionId === 'running'));
    assert.equal(rows.some(one => one.sessionId === 'archived-in-root'), false);
    assert.deepEqual(plain(listProjectSessions('p2').map(one => one.sessionId)), ['elsewhere']);
    assert.deepEqual(plain(listProjectSessions('nobody')), []);

    assert.equal(hasSessions(folders.app), true);
    assert.equal(hasSessions(folders.loose), true, 'an archived one counts');
    for (const folder of [folders.app + '/', path.dirname(folders.app), path.join(folders.app, 'src'), '']) assert.equal(hasSessions(folder), false, folder);
    db.setSetting('global', { hiddenProjects: [folders.loose] });
    assert.equal(hasSessions(folders.loose), false, 'a folder that the user hid does not');
    // A folder where only a terminal is open has none.
    db.deleteCachedSession('elsewhere');
    await app.open('only-terminal', folders.other, { type: 'terminal' });
    assert.equal(hasSessions(folders.other), false);
    assert.deepEqual(app.errors, []);
  `);
});

test('the core reads the last messages of a session, and what it cannot read is thrown', () => {
  onWholeApp(`
    assert.deepEqual(plain(await deps.readTail('no row', 5)), { messages: [] });
    app.index('s1', folders.app, [['user', 'One'], ['assistant', [{ type: 'text', text: 'Two' }]], ['user', 'Three']]);
    assert.deepEqual(plain(await deps.readTail('s1', 2)), { messages: [{ role: 'assistant', text: 'Two' }, { role: 'user', text: 'Three' }] });
    assert.equal((await deps.readTail('s1', 50)).messages.length, 3);

    // Codex's records are its own: the session's own CLI reads them.
    const codexFile = path.join(folders.loose, 'rollout.jsonl');
    const message = (role, type, text) => JSON.stringify({
      timestamp: '2025-01-01T00:00:00.000Z', type: 'response_item', payload: { type: 'message', role, content: [{ type, text }] },
    }) + '\\n';
    fs.writeFileSync(codexFile, message('user', 'input_text', 'Hello Codex') + message('assistant', 'output_text', 'Hello'));
    app.index('cx', folders.loose, null, { runtime: 'codex', sessionFile: codexFile });
    assert.deepEqual(plain(await deps.readTail('cx', 5)),
      { messages: [{ role: 'user', text: 'Hello Codex' }, { role: 'assistant', text: 'Hello' }] });

    // The row is there, and its file is not.
    app.index('gone', folders.app, null);
    await assert.rejects(deps.readTail('gone', 5), { code: 'ENOENT' });
    assert.deepEqual(app.errors, []);
  `);
});

test('the core stops a session as the window does', () => {
  onWholeApp(`
    await app.open('s1');
    const session = app.activeSessions.get('s1');
    const stopping = deps.stopSession('s1');
    assert.equal(typeof stopping.then, 'function');
    assert.deepEqual(plain(await stopping), { ok: true });
    assert.deepEqual([session.pty.kills, session.stopRequested], [1, true]);
    session.pty.exit();
    assert.deepEqual(plain(await deps.stopSession('s1')), { ok: false, error: 'not running' });
    assert.deepEqual(plain(await deps.stopSession('nobody')), { ok: false, error: 'not running' });
    assert.deepEqual(app.errors, []);
  `);
});

test("a squad's wake is typed into an idle Claude session, sent to OpenCode through its service, and only to a session with the tools", () => {
  onWholeApp(`
    const LINE = 'switchboard: message 0001 from lead. Run the read_messages tool.';
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    // A start as the window makes it: no token but the one the launch gives.
    const start = async (id, folder, options = {}) => {
      const result = await app.read("getHandler('open-terminal')").fn({ sender: null }, id, folder, true, { mcpEmulation: false, unattended: true, ...options });
      assert.equal(result.ok, true, result.error);
      return app.activeSessions.get(id);
    };
    /** What the app types into a session's terminal, apart from what the terminal shows. */
    const typedInto = (session) => {
      const show = session.pty.write;
      const typed = [];
      session.pty.write = (data) => { typed.push(data); };
      return { show, typed };
    };
    try {
      await start('before', folders.app);
      assert.equal(deps.hasTools('before'), false, 'started before the server ran: no tools');
      await app.start();
      await start('s1', folders.app);
      await start('cx', folders.other, { runtime: 'codex' });
      await start('terminal', folders.loose, { type: 'terminal' });
      assert.deepEqual(['s1', 'cx', 'terminal', 'nobody'].map(deps.hasTools), [true, true, false, false]);
      db.setSetting('project:' + folders.app, { agentSessions: false });
      assert.equal(deps.hasTools('s1'), false, 'turned off for its folder');
      db.setSetting('project:' + folders.app, { agentSessions: true });

      const claude = typedInto(app.activeSessions.get('s1'));
      claude.show('\\x1b]0;⠂ Working\\x07');
      deps.wake('s1', LINE);
      await sleep(1700);
      assert.deepEqual(claude.typed, [], 'it works');
      claude.show('\\x1b]0;✳ Done\\x07');
      await sleep(1000);
      assert.deepEqual(claude.typed, []);
      await sleep(800);
      assert.deepEqual(claude.typed, [LINE, '\\r']);
      claude.show('\\x1b]0;⠂ Working\\x07');

      // OpenCode: through opencode-tools.js, by the id the app has for it, never typed.
      const tools = app.read('opencodeTools');
      const asked = [];
      tools.hasTools = (id) => { asked.push(['hasTools', id]); return true; };
      tools.state = (id) => { asked.push(['state', id]); return Promise.resolve('idle'); };
      tools.prompt = (id, line, messageId) => { asked.push(['prompt', id, line, messageId]); return Promise.resolve('sent'); };
      const opencode = typedInto(await start('oc', folders.app, { runtime: 'opencode' }));
      assert.equal(deps.hasTools('oc'), true);
      deps.wake('oc', LINE);
      await sleep(1700);
      assert.deepEqual(asked.slice(0, 2), [['hasTools', 'oc'], ['state', 'oc']]);
      assert.deepEqual(asked[2].slice(0, 3), ['prompt', 'oc', LINE]);
      assert.match(asked[2][3], /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
      assert.deepEqual(opencode.typed, []);
      assert.deepEqual(app.errors, []);
    } finally {
      for (const session of app.activeSessions.values()) if (!session.exited) session.pty.exit();
    }
  `);
});

test("the core asks OpenCode's service what a session does, through opencode-tools.js", () => {
  onWholeApp(`
    const tools = app.read('opencodeTools');
    const asked = [];
    tools.state = (id) => { asked.push(id); return id === 'oc' ? Promise.resolve('working') : null; };
    assert.equal(await deps.agentState('oc'), 'working');
    assert.equal(deps.agentState('claude'), null);
    assert.deepEqual(asked, ['oc', 'claude']);
    // A session whose terminal has closed is stopped in the service by its id (R83).
    const ended = [];
    tools.stopEnded = (id, folder) => { ended.push([id, folder]); return Promise.resolve({ stopped: true, automations: 0 }); };
    assert.deepEqual(plain(await deps.stopEnded('ses_x', folders.app)), { stopped: true, automations: 0 });
    assert.deepEqual(ended, [['ses_x', folders.app]]);
    assert.deepEqual(app.errors, []);
  `);
});

test("an OpenCode session's agent is stopped in its service before its terminal closes, which closes anyway", () => {
  onWholeApp(`
    // Each OpenCode session's process ends at the end, also when an assertion fails: what its start prepared waits for it.
    try {
      const tools = app.read('opencodeTools');
      const sentence = 'Switchboard could not confirm that this session stopped.';
      const asked = [];
      let finish = null;
      tools.stop = (key, session) => {
        asked.push([key, session === app.activeSessions.get(key), session.pty.kills]);
        return new Promise((resolve) => { finish = resolve; });
      };
      const open = async (id) => { await app.open(id, folders.app, { runtime: 'opencode' }); return app.activeSessions.get(id); };
      const stopWith = async (id, agent) => {
        const session = await open(id);
        const stopping = deps.stopSession(id);
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual([session.stopRequested, session.pty.kills], [true, 0], id + ': its terminal waits for the agent');
        finish(agent);
        const result = plain(await stopping);
        assert.equal(session.pty.kills, 1, id + ': and closes');
        session.pty.exit(); // its process ends: what its start prepared goes
        return result;
      };
      assert.deepEqual(await stopWith('oc1', { stopped: true, automations: 2 }), { ok: true, automations: 2 });
      assert.deepEqual(await stopWith('oc2', { stopped: false, automations: 'not checked' }),
        { ok: false, error: sentence, unconfirmed: true, automations: 'not checked' });
      assert.deepEqual(await stopWith('oc3', null), { ok: true }, 'no service: its terminal alone, as before');
      assert.deepEqual(asked.map(([key, isIt, kills]) => [key, isIt, kills]), [['oc1', true, 0], ['oc2', true, 0], ['oc3', true, 0]]);
      // An error of the stop itself: the terminal still closes, and the stop is not confirmed.
      tools.stop = () => Promise.reject(new Error('no answer'));
      const broken = await open('oc4');
      assert.deepEqual(plain(await deps.stopSession('oc4')), { ok: false, error: sentence, unconfirmed: true });
      assert.equal(broken.pty.kills, 1);
      assert.equal(app.errors.length, 1);
      broken.pty.exit();
      // A session that ends meanwhile is not ended again.
      tools.stop = () => new Promise((resolve) => { finish = resolve; });
      const ending = await open('oc5');
      const stopping = deps.stopSession('oc5');
      ending.pty.exit();
      finish({ stopped: true, automations: 0 });
      assert.deepEqual(plain(await stopping), { ok: true, automations: 0 });
      assert.equal(ending.pty.kills, 0);
      // Where the app does not use the service, the terminal alone, at once, as before.
      tools.stop = () => null;
      const plainOne = await open('oc6');
      assert.deepEqual(plain(app.read("getHandler('stop-session')").fn(null, 'oc6')), { ok: true });
      assert.equal(plainOne.pty.kills, 1);
      plainOne.pty.exit();
      // The tool says it too.
      await app.start();
      tools.stop = () => Promise.resolve({ stopped: false, automations: 0 });
      const lead = await app.open('lead', folders.app, { projectId: 'p1' });
      const child = await app.use(lead, 'start_session', { prompt: 'Do it', cli: 'opencode' });
      assert.equal(child.error, undefined);
      const started = app.activeSessions.get(child.value.sessionId);
      assert.deepEqual(await app.use(lead, 'stop_session', { sessionId: child.value.sessionId }), { error: sentence });
      assert.equal(started.pty.kills, 1);
      started.pty.exit();
      assert.deepEqual(app.errors.length, 1);
    } finally {
      for (const session of app.activeSessions.values()) if (!session.exited) session.pty.exit();
    }
  `);
});

test('all six tools work over HTTP, from the first session to one that has ended', () => {
  onWholeApp(`
    await app.start();
    const lead = await app.open('lead', folders.app, { projectId: 'p1' });
    app.index('lead', folders.app, [['user', 'Build it']], { aiTitle: 'The lead' });

    const { value: listed } = await app.use(lead, 'list_projects');
    assert.deepEqual(listed, [
      { id: 'p1', name: 'App', root: folders.app, defaultFolder: folders.app, folders: [{ path: folders['app-api'], mode: 'in-place' }],
        tracks: [{ id: 't1', name: 'Api', folder: folders['app-api'] }] },
      { id: 'p2', name: 'Other', root: folders.other, defaultFolder: folders.other, folders: [], tracks: [] },
    ].sort((a, b) => listed.findIndex(p => p.id === a.id) - listed.findIndex(p => p.id === b.id)));

    // start_session: through the real launcher and open-terminal.
    const { value: child } = await app.use(lead, 'start_session', { prompt: 'Fix the tests', name: 'tests', track: 'api', effort: 'low' });
    assert.deepEqual({ ...child, sessionId: null }, { sessionId: null, name: 'tests', projectId: 'p1', projectName: 'App', folder: folders['app-api'], cli: 'claude' });
    const terminal = app.ptyOf(child.sessionId);
    assert.equal(terminal.options.cwd, folders['app-api']);
    assert.match(terminal.args.join(' '), /Fix the tests/);
    assert.match(terminal.args.join(' '), /'--effort' 'low'/);
    const row = db.getMeta(child.sessionId);
    const squadId = db.getMeta('lead').squadId;
    assert.ok(squadId);
    assert.deepEqual([row.launchedBy, row.squadId, row.squadName, row.projectId, row.trackId], ['lead', squadId, 'tests', 'p1', 't1']);
    assert.equal(db.getMeta('lead').squadName, 'lead');

    // list_sessions, in both scopes.
    const squad = (await app.use(lead, 'list_sessions')).value;
    assert.deepEqual(squad.map(s => [s.sessionId, s.name, s.state, s.launchedBy]).sort((a, b) => (a[1] < b[1] ? -1 : 1)),
      [['lead', 'lead', 'idle', null], [child.sessionId, 'tests', 'starting', 'lead']]);
    assert.equal(squad.find(s => s.sessionId === 'lead').title, 'The lead');
    app.index('elsewhere', folders.other, null);
    app.index('older', folders.app, null);
    const inProject = (await app.use(lead, 'list_sessions', { scope: 'project' })).value.map(s => s.sessionId);
    assert.deepEqual([...inProject].sort(), ['lead', 'older', child.sessionId].sort());
    assert.equal(inProject.at(-1), 'older', 'the running ones come first');

    // wait_for_sessions: what the terminal says reaches the core as an event.
    assert.deepEqual((await app.use(lead, 'wait_for_sessions', { sessionIds: [child.sessionId], timeoutSeconds: 1 })).value,
      { done: [], pending: [child.sessionId], timedOut: true });
    const waiting = app.use(lead, 'wait_for_sessions', { sessionIds: [child.sessionId] });
    app.work(child.sessionId);
    const states = (await app.use(lead, 'list_sessions')).value;
    assert.equal(states.find(s => s.sessionId === child.sessionId).state, 'working');
    app.rest(child.sessionId);
    assert.deepEqual((await waiting).value, { done: [{ sessionId: child.sessionId, state: 'idle' }], pending: [], timedOut: false });

    // read_session: no transcript yet, then one, then one that cannot be read.
    assert.deepEqual((await app.use(lead, 'read_session', { sessionId: child.sessionId })).value, []);
    app.index(child.sessionId, folders['app-api'], [['user', 'Fix the tests'], ['assistant', [{ type: 'text', text: 'Fixed.' }]]]);
    assert.deepEqual((await app.use(lead, 'read_session', { sessionId: child.sessionId, last: 1 })).value, [{ role: 'assistant', text: 'Fixed.' }]);
    assert.deepEqual(app.errors, []);
    fs.rmSync(db.getCachedSession(child.sessionId).sessionFile);
    assert.deepEqual(await app.use(lead, 'read_session', { sessionId: child.sessionId }), { error: FAILED });
    assert.equal(app.errors.length, 1);
    assert.equal(app.errors[0].at(-1).code, 'ENOENT', 'why is only in the log');

    // stop_session: the real stop, then the real exit.
    const exited = app.use(lead, 'wait_for_sessions', { sessionIds: [child.sessionId], until: 'exited' });
    assert.deepEqual((await app.use(lead, 'stop_session', { sessionId: child.sessionId })).value, { stopped: true });
    assert.equal(terminal.kills, 1);
    terminal.exit();
    assert.deepEqual((await exited).value.done, [{ sessionId: child.sessionId, state: 'exited' }]);
    assert.equal((await app.use(lead, 'list_sessions')).value.find(s => s.sessionId === child.sessionId).state, 'closed');
    assert.deepEqual(await app.use(lead, 'stop_session', { sessionId: 'elsewhere' }), { error: 'That session is not in your squad.' });
    assert.equal(app.errors.length, 1);
  `);
});

test('over HTTP, read_session reads each CLI\'s conversation by the rules of that CLI', () => {
  onWholeApp(`
    await app.start();
    const lead = await app.open('lead', folders.app, { projectId: 'p1' });
    const read = async (runtime, records, row = {}) => {
      const sessionFile = path.join(folders.loose, runtime + '.jsonl');
      fs.writeFileSync(sessionFile, records.map(record => JSON.stringify(record) + '\\n').join(''));
      app.index('lead', folders.app, null, { runtime, sessionFile, ...row });
      return (await app.use(lead, 'read_session', { sessionId: 'lead', last: 50 })).value;
    };
    const agents = '# AGENTS.md instructions for /Users/demo/app\\n\\n<INSTRUCTIONS>\\nBe brief.\\n</INSTRUCTIONS>';
    const reminder = 'Fix it <system-reminder>and the tests</system-reminder> now';

    const timestamp = '2026-01-01T10:00:00.000Z';
    const typed = (content, fields) => ({ type: 'user', timestamp, message: { role: 'user', content }, origin: { kind: 'human' }, ...fields });
    const claudeRecords = [
      typed(agents, { uuid: 'u1' }), typed(reminder, { uuid: 'u2' }), typed(reminder, { uuid: 'u3', origin: undefined }),
      { type: 'api-request-blob', hash: 'ab12', message: { role: 'user', content: [{ type: 'text', text: 'A piece of a request' }] } },
      { type: 'attachment', uuid: 'a1', timestamp, attachment: { type: 'queued_command', prompt: 'Use tabs', source_uuid: 'q1', commandMode: 'prompt', origin: { kind: 'human' } } },
      { type: 'assistant', uuid: 'u4', timestamp, message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } },
    ];
    const user = text => ({ role: 'user', text });
    const done = { role: 'assistant', text: 'Done.' };
    assert.deepEqual(await read('claude', claudeRecords), [user(agents), user(reminder), user('Fix it  now'), user('Use tabs'), done]);
    // A row from before rows had a runtime is Claude's.
    assert.deepEqual(await read('claude', claudeRecords, { runtime: null }), [user(agents), user(reminder), user('Fix it  now'), user('Use tabs'), done]);

    const item = (role, kind, text, id) => ({ timestamp, type: 'response_item', payload: {
      type: 'message', id, role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
      internal_chat_message_metadata_passthrough: { turn_id: 't1', content_item_kinds: [kind] },
    } });
    assert.deepEqual(await read('codex', [
      { timestamp, type: 'session_meta', payload: { cwd: '/Users/demo/app' } },
      item('user', 'agents_md.instructions', agents, 'msg_1'), item('user', 'user.text', '<task>' + reminder + '</task>', 'msg_2'),
      item('assistant', 'unknown', 'Looking.', 'msg_3'), item('assistant', 'unknown', 'Done.', 'msg_4'),
      { timestamp, type: 'event_msg', payload: { type: 'task_complete', last_agent_message: null, error: { message: 'Too long', codex_error_info: 'other' } } },
    ]), [user('<task>' + reminder + '</task>'), { role: 'assistant', text: 'Looking.' }, done, { role: 'assistant', text: 'Too long' }]);

    const { DatabaseSync } = require('node:sqlite');
    process.env.OPENCODE_DB = path.join(folders.loose, 'opencode.db');
    const database = new DatabaseSync(process.env.OPENCODE_DB);
    database.exec(\`CREATE TABLE session_v2 (id text PRIMARY KEY);
      CREATE TABLE session_message (id text PRIMARY KEY, session_id text, type text, seq integer, time_created integer, time_updated integer, data text)\`);
    [['user', { text: reminder, time: { created: 1 } }], ['user', { text: agents, time: { created: 2 } }],
      ['assistant', { time: { created: 3, completed: 4 }, content: [{ type: 'text', text: 'Done.' }] }]].forEach(([type, data], seq) => {
      database.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run('msg_' + seq, 'lead', type, seq + 1, seq, seq, JSON.stringify(data));
    });
    database.close();
    try {
      assert.deepEqual(await read('opencode', []), [user(reminder), user(agents), done]);
    } finally { require(path.join(${JSON.stringify(DESKTOP)}, 'harnesses/opencode')).closeDb(); }
    assert.deepEqual(app.errors, []);
  `);
});

test('over HTTP, each call is checked: the token, its session, its folder and its id', () => {
  onWholeApp(`
    await app.start();
    const list = async (token) => {
      const { value, ...refused } = await app.use(token, 'list_sessions');
      return value ? value.map(s => s.sessionId) : refused;
    };
    const one = await app.open('one');
    const two = await app.open('two', folders.other);
    assert.deepEqual([await list(one), await list(two)], [['one'], ['two']]);
    assert.deepEqual(await list('A'.repeat(43)), { status: 401 });

    // Off in its folder, for every tool, also to start a session in a folder where they are on.
    db.setSetting('project:' + folders.app, { agentSessions: false });
    assert.deepEqual(await list(one), { error: TOOLS_OFF });
    assert.deepEqual(await app.use(one, 'start_session', { prompt: 'Do it', folder: folders.other }), { error: TOOLS_OFF });
    assert.deepEqual(await list(two), ['two']);
    db.deleteSetting('project:' + folders.app);
    assert.deepEqual(await list(one), ['one']);

    // Its id changes as it does in the app: the live session and the row, then the event.
    const session = app.activeSessions.get('one');
    session.realSessionId = 'one-forked';
    app.activeSessions.delete('one');
    app.activeSessions.set('one-forked', session);
    db.rekeySessionLaunch('one', 'one-forked');
    app.emit('session-forked', 'one', 'one-forked');
    assert.deepEqual(app.control.checkCaller('one'), { ok: true, callerId: 'one-forked' }, 'the core hears the events');
    assert.deepEqual(await list(one), ['one-forked']);
    const reopened = await app.open('one');
    assert.deepEqual([await list(one), await list(reopened)], [['one-forked'], ['one']]);
    const renewed = app.tokens.issue('one-forked');
    assert.deepEqual([await list(one), await list(renewed), await list(reopened)], [{ status: 401 }, ['one-forked'], ['one']]);

    // A session that has exited, and a plain terminal.
    app.ptyOf('two').exit();
    assert.deepEqual(await list(two), { error: NOT_OPEN });
    assert.deepEqual(await list(await app.open('terminal', folders.app, { type: 'terminal' })), { error: NOT_OPEN });

    // A connection that closes ends its wait: nothing of it stays.
    await app.open('three');
    const { signal, abort } = (() => { const c = new AbortController(); return { signal: c.signal, abort: () => c.abort() }; })();
    for (const [id, name] of [['one', 'a'], ['three', 'b']]) db.setSessionLaunch(id, { squadId: 'sq', squadName: name });
    const cut = app.use(reopened, 'wait_for_sessions', { sessionIds: ['three'], until: 'exited', timeoutSeconds: 570 }, { signal });
    setTimeout(abort, 20);
    await assert.rejects(cut, { name: 'AbortError' });
    assert.deepEqual(await list(reopened), ['one', 'three']);
    assert.deepEqual(app.errors, []);
  `);
});

test('with the real database, a new port makes the old tokens stop working, and the same port does not', () => {
  onWholeApp(`
    const net = require('node:net');
    await app.start();
    const port = db.getSetting('agentSessions:port');
    assert.equal(app.server.url(), 'http://127.0.0.1:' + port + '/mcp');
    const old = await app.open('one');
    db.setSessionLaunch('one', { launchedBy: null, squadId: 'sq', squadName: 'lead' });
    await app.server.stop();

    await app.start();
    assert.equal(db.getSetting('agentSessions:port'), port);
    assert.equal((await app.use(old, 'list_sessions')).value.length, 1, 'the same port: the token still works');
    await app.server.stop();

    // Another program has the port by now.
    const other = net.createServer(socket => socket.destroy()).listen(port, '127.0.0.1');
    await new Promise(resolve => other.once('listening', resolve));
    try {
      await app.start();
      assert.notEqual(db.getSetting('agentSessions:port'), port);
      assert.equal(app.server.url(), 'http://127.0.0.1:' + db.getSetting('agentSessions:port') + '/mcp');
      assert.deepEqual(await app.use(old, 'list_sessions'), { status: 401 });
      assert.equal([...db.getAllMeta().values()].some(row => row.controlTokenHash), false);
      assert.equal(db.getMeta('one').squadName, 'lead');
      assert.equal((await app.use(app.tokens.issue('one'), 'list_sessions')).value.length, 1);
    } finally { other.close(); }
    assert.deepEqual(app.errors, []);
  `);
});
