// A session that another one starts does not start while herdr-core is being
// reconnected: it would only be sent once that is over, long after the agent
// was told. From start to end: the real core (session-control.js), launcher,
// project functions and harnesses, and open-terminal and spawnSessionPty cut
// from main.js and run as written, over real temporary folders. Only the
// terminal itself, the database and what has nothing to do with a launch are
// fakes. For herdr-core it is the real hc-engine.js over the fake core of
// hc-engine.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { PassThrough } = require('node:stream');

const projects = require('../projects');
const sessionConfig = require('../public/session-config');
const shellProfiles = require('../shell-profiles');
const { createSessionControl } = require('../session-control');
const { createSessionLauncher } = require('../remote-launch');
const { sessionStates } = require('../session-states');
const { getHarness, DEFAULT_HARNESS } = require('../harnesses');
const { encodeProjectPath } = require('../encode-project-path');
const hcEngine = require('../hc-engine');

function cutter(file) {
  const text = fs.readFileSync(path.join(__dirname, file), 'utf8');
  return (from, to) => {
    const start = text.indexOf(from);
    const end = text.indexOf(to, start);
    assert.ok(start >= 0 && end > start, `${file} has nothing from "${from}" to "${to}"`);
    return text.slice(start, end);
  };
}
const cutMain = cutter('../main.js');
const openTerminalCode = cutMain("ipcMain.handle('open-terminal'", '// --- IPC: terminal-input');
const code = [
  cutMain('function spawnSessionPty(', '/**\n * Start herdr-core unless'),
  cutMain('function withoutWindowLaunch(', "ipcMain.handle('open-terminal'"),
  openTerminalCode,
].join('\n');

// Less strict than a folder of p2, which is off and read-only.
const SETTINGS = {
  agentSessions: true, agentSessionsMaxChildren: 6, agentSessionsMaxDepth: 3, agentSessionsMaxRunning: 10,
  codexSandbox: 'workspace-write', codexApproval: 'never', permissionMode: 'acceptEdits',
};
const STRICT = { agentSessions: false, codexSandbox: 'read-only', codexApproval: 'on-request', permissionMode: 'plan' };

const RECONNECTING = 'Switchboard is reconnecting to herdr-core. Try again in a few seconds.';

/**
 * The app over a temporary folder: p2 (strict, with attached folders and a
 * local.env.sh) and p1 are projects, and everything else is in neither.
 */
function startApp(t, { temp = fs.realpathSync(os.tmpdir()), engine = null } = {}) {
  const base = fs.mkdtempSync(path.join(temp, 'open-reconnect-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const at = (...parts) => path.join(base, ...parts);
  const folder = (...parts) => { fs.mkdirSync(at(...parts), { recursive: true }); return at(...parts); };
  for (const name of ['work/sub', 'outside/inner', 'p1/code', 'p1-extra', 'p2', 'p2-code', 'p2-docs']) folder(...name.split('/'));
  fs.writeFileSync(at('p2', 'local.env.sh'), 'P2_SECRET=from-p2\n');

  const projectRows = [
    { id: 'p1', name: 'One', root: at('p1'), status: 'active', defaultCwd: null, folders: [at('p1-extra')] },
    { id: 'p2', name: 'Two', root: at('p2'), status: 'active', defaultCwd: null, folders: [at('p2-code'), at('p2-docs')] },
  ];
  const rows = new Map();
  const setRow = (id, values) => rows.set(id, {
    sessionId: id, projectId: null, trackId: null, launchedBy: null, squadId: null, squadName: null, ...rows.get(id), ...values,
  });
  const db = {
    getMeta: id => rows.get(id) || null,
    getCachedSession: () => null,
    listProjects: () => projectRows,
    getProject: id => projectRows.find(row => row.id === id) || null,
    listProjectFolders: id => (db.getProject(id)?.folders || []).map(folderPath => ({ path: folderPath, mode: 'in-place' })),
    listTracks: () => [],
    getTrack: () => null,
    setSessionAssignment: (id, projectId, trackId) => setRow(id, { projectId, trackId }),
    setSessionLaunch: (id, { launchedBy = null, squadId = null, squadName = null }) => setRow(id, { launchedBy, squadId, squadName }),
    countLaunchedBy: id => [...rows.values()].filter(row => row.launchedBy === id).length,
    squadMembers: squadId => [...rows.values()].filter(row => row.squadId === squadId),
  };
  projects.init({ db, log: { error() {} } });

  const activeSessions = new Map();
  const folderSettings = new Map([[at('p2'), STRICT], [at('p2-code'), STRICT]]);
  const settingsFor = folderPath => ({ ...SETTINGS, ...folderSettings.get(folderPath) });
  const handlers = {};
  const app = {
    base, at, folder, rows, activeSessions, folderSettings, projectRows,
    started: [], // what the terminal was started with
    claimed: [], ideServers: [], others: [], errors: [], knownFolders: new Set([at('work', 'sub')]),
    /** A session the user opened, in no project unless a row says so. */
    open(id, folderPath, runtime = 'codex') {
      activeSessions.set(id, { runtime, projectPath: folderPath, _openedAt: 1 });
    },
    call: (caller, args = {}) => app.control.call(caller, 'start_session', { prompt: 'Do the work', ...args }),
    /** Everything a launch could leave behind. */
    traces: () => JSON.stringify([[...rows], [...activeSessions.keys()], app.started, app.claimed, app.ideServers, app.others]),
    /** open-terminal, from a window (with an event) or from the main process. */
    openTerminal: (event, id, folderPath, options) => handlers['open-terminal'](event, id, folderPath, true, options),
  };

  const context = vm.createContext({
    path, os, process, console, fs,
    log: { info() {}, debug() {}, warn() {}, error: (...args) => app.errors.push(args.map(String).join(' ')) },
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    mainWindow: { isDestroyed: () => false }, sessionsReady: Promise.resolve(), activeSessions, projects,
    PROJECTS_DIR: at('claude-projects'), DEFAULT_HARNESS, getHarness, encodeProjectPath, cleanPtyEnv: {},
    getMeta: db.getMeta, getCachedSession: db.getCachedSession, effectiveSettings: settingsFor,
    ...require('../session-launch'),
    readHead: () => '', effectiveShellProfileId: () => 'test',
    resolveShell: () => ({ id: 'test', path: '/bin/sh', args: [] }),
    isWslShell: () => false, windowsToWslPath: x => x,
    shellArgs: (_shell, command) => ['-c', command],
    quoteArgvForShell: shellProfiles.quoteArgvForShell, envSourcePrefix: shellProfiles.envSourcePrefix,
    loopbackProxyPrefix: shellProfiles.loopbackProxyPrefix,
    // Without Switchboard's tools: session-tools.test.js has them, and opencode-tools.test.js OpenCode's.
    ...require('../session-mcp-config'), CLIS_WITH_TOOLS: new Set(), giveTools: () => null, endTools() {},
    opencodeTools: { plan: () => ({ tools: false, script: null }), started: () => null, discard() {} },
    knowledge: { sessionLaunch: () => ({}) },
    BrowserWindow: { fromWebContents: () => null }, confirmFolderTrust: async () => {},
    startMcpServer: async (id) => { app.ideServers.push(id); return { port: 1 }; },
    hcEngine: engine,
    pty: { spawn: (file, args, options) => { app.started.push({ command: args.at(-1), cwd: options.cwd }); return {}; } },
    createTerminalActivity: () => null, startTerminalActivitySweep: () => app.others.push('sweep'),
    claimKnownClaudeId: id => app.claimed.push(id),
    sessionWindows: { takeOwnership: () => app.others.push('owner'), reattach() {} },
    wireSessionPty: () => app.others.push('wired'),
    ...require('../launched-settings'),
  });
  vm.runInContext(code, context);

  app.launcher = createSessionLauncher({
    openTerminal: (...args) => handlers['open-terminal'](null, ...args),
    effectiveSettings: settingsFor, sessionConfig, getCachedSession: () => null, activeSessions,
    resolveScheduleLaunch: () => ({ schedule: { id: 's1', prompt: 'Scheduled work' }, ...projects.resolveScheduleContext(app.schedule) }),
  });
  let squads = 0;
  app.control = createSessionControl({
    launcher: app.launcher, db,
    // All of the real module, not only what the core needs now: on older code
    // these tests then fail for what it does, and not for a missing function.
    projects: {
      ...projects,
      listProjects: db.listProjects, listProjectFolders: db.listProjectFolders, listTracks: db.listTracks,
      listProjectSessions: () => [], // session-control-project-list.test.js has the real rows
      hasSessions: folderPath => app.knownFolders.has(folderPath),
    },
    liveStates: () => sessionStates(activeSessions),
    liveState: id => sessionStates(activeSessions).find(state => state.sessionId === id) || null,
    readTail: async () => ({ messages: [] }), stopSession: async () => ({ ok: true }),
    settingsFor, isCliEnabled: () => true, newId: () => `squad-${squads += 1}`,
    log: { error: (...args) => app.errors.push(args.map(String).join(' ')) },
  });
  return app;
}

/** A call that must be refused with this sentence, and leave nothing behind. */
async function refused(app, caller, args, error) {
  const before = app.traces();
  const result = await app.call(caller, args);
  assert.deepEqual(app.started, JSON.parse(before)[2], 'no process is started');
  assert.deepEqual(result, { ok: false, error });
  assert.equal(app.traces(), before, 'nothing is left behind');
  assert.deepEqual(app.errors, []);
}

/** A call that must start a session; what the terminal was started with. */
async function starts(app, caller, args) {
  const count = app.started.length;
  const result = await app.call(caller, args);
  assert.equal(result.ok, true, result.error);
  assert.equal(app.started.length, count + 1);
  return { ...app.started.at(-1), ...result.value };
}

// --- The order ---

test('nothing can run between the check and the start of the process', async (t) => {
  for (const cli of ['codex', 'claude', 'opencode']) {
    const events = [];
    // An engine that is connected, and says when it is asked, and when it starts the process.
    const engine = {
      isConnected() {
        events.push('check');
        Promise.resolve().then(() => events.push('something else'));
        process.nextTick(() => events.push('something else'));
        return true;
      },
      spawn: (file, args, options) => { app.started.push({ command: args.at(-1), cwd: options.cwd }); return {}; },
    };
    const app = startApp(t, { engine });
    app.open('caller', app.at('work'));
    app.folderSettings.set(app.at('work'), { addDirs: 'sub' });
    const { push } = app.started;
    app.started.push = (...args) => { events.push('start'); return push.apply(app.started, args); };
    await starts(app, 'caller', { cli });
    assert.deepEqual(events.slice(0, events.indexOf('start') + 1).filter(event => event !== 'check'), ['start'], cli);
    assert.equal(events[0], 'check', cli);
  }
});

test('in open-terminal the check comes after the last change of the options, right before the process starts', () => {
  const check = openTerminalCode.indexOf('launchedSessionError(sessionOptions)');
  assert.ok(check > 0);
  assert.equal(openTerminalCode.split('launchedSessionError(').length, 2, 'it is asked once');
  assert.ok(check > openTerminalCode.lastIndexOf('sessionOptions = '), 'the options do not change any more');
  const start = openTerminalCode.indexOf('spawnSessionPty(', check);
  assert.equal(start, openTerminalCode.lastIndexOf('spawnSessionPty('), 'the start of a CLI, not of a plain terminal');
  assert.doesNotMatch(openTerminalCode.slice(check, start), /\bawait\b/);
});

// --- herdr-core ---

/** The helpers of hc-engine.test.js: its fake core, and the engine over connections that come and go. */
const cutHc = cutter('hc-engine.test.js');
const { reconnectingEngine, soon, turns } = new Function(
  'assert', 'PassThrough', 'createHcEngine', 'frameBytes', 'KIND',
  `${cutHc('function fakeCore(', 'const tick = ')}${cutHc('const turns = ', 'for (const count of [1, 3])')}
   return { reconnectingEngine, soon, turns };`,
)(assert, PassThrough, hcEngine.createHcEngine, hcEngine.frameBytes, hcEngine.KIND);

/** The app with its sessions in herdr-core: the caller is one of the terminals. */
async function startAppInHerdr(t, plans) {
  const core = await reconnectingEngine(t, plans);
  t.after(() => core.engine.close());
  const app = startApp(t, { engine: core.engine });
  app.open('caller', app.at('work'));
  await core.open({ sid: 'caller' });
  const runs = () => core.connections.flatMap(connection => connection.calls)
    .filter(call => call.method === 'terminal.run').map(call => call.params.labels.sid).filter(sid => sid !== 'caller');
  return { app, core, runs };
}

test('while herdr-core is being reconnected a session cannot start another, and it can once that is over', async (t) => {
  const held = [];
  const { app, core, runs } = await startAppInHerdr(t, [{}, 'throws', {
    onCall: (msg, { go }) => !!msg.params?.resumed && held.push(go) > 0,
  }]);
  await core.drop();
  await refused(app, 'caller', {}, RECONNECTING);
  await core.fireTimer();
  await refused(app, 'caller', { cli: 'claude' }, RECONNECTING);
  await core.fireTimer();
  await soon(() => held.length === 1, 'the caller is attached again');
  await refused(app, 'caller', {}, RECONNECTING); // connected, but still attaching
  assert.deepEqual(runs(), []);

  held[0]();
  await turns();
  assert.deepEqual(runs(), [], 'nothing that was refused is sent later');
  const result = await app.call('caller');
  assert.equal(result.ok, true, result.error);
  await soon(() => runs().length === 1, 'the request is sent');
  assert.deepEqual(runs(), [result.value.sessionId]);
  assert.equal(app.rows.get('caller').squadName, 'lead');
});

test('a session of the user, a schedule or the phone still waits for the reconnection', async (t) => {
  const { app, core, runs } = await startAppInHerdr(t);
  app.schedule = { cwd: app.at('work') };
  await core.drop();
  const window = { sender: { isDestroyed: () => false } };
  const results = [
    await app.openTerminal(window, 'by-user', app.at('work'), { runtime: 'codex' }),
    await app.launcher.launch({ mode: 'new', projectPath: app.at('work'), runtime: 'codex' }),
    await app.launcher.runSchedule('s1'),
  ];
  assert.deepEqual(results.map(result => result.error), [undefined, undefined, undefined]);
  await turns();
  assert.deepEqual(runs(), []);
  await core.fireTimer();
  await soon(() => runs().length === 3, 'they are sent');
  assert.deepEqual(runs(), ['by-user', results[1].sessionId, results[2].sessionId]);
});

test('with the built-in engine nothing depends on herdr-core', async (t) => {
  const app = startApp(t, { engine: null });
  app.open('caller', app.at('work'));
  assert.equal((await starts(app, 'caller', {})).cwd, app.at('work'));
});
