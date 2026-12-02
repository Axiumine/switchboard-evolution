// Switchboard's tools in the sessions it starts, from the launch to the end of
// the session, over restarts of the app. Every test runs under Electron, which
// db.js needs, in a home and a data folder of its own. The code is main.js's
// own, cut from the file and run as written, over the real database, projects,
// settings, launcher, core, MCP server, IDE servers, detector of id changes,
// session windows, code graph service, harnesses, shells and herdr-core engine. The only fakes
// are the terminals, the herdr-core program (the fake core of
// hc-engine.test.js), the windows, what has nothing to do with a launch, and
// the CLIs: a small script, always called by its full path, so that no real CLI
// can ever start.
// session-mcp-config.test.js has the details of the files.
const { test: plainTest } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DESKTOP = path.join(__dirname, '..');
const onPosix = { skip: process.platform === 'win32' && 'it needs /bin/sh' };

const hcTest = fs.readFileSync(path.join(__dirname, 'hc-engine.test.js'), 'utf8');
const fakeCoreCode = hcTest.slice(hcTest.indexOf('function fakeCore('), hcTest.indexOf('const quiet = '));
assert.ok(fakeCoreCode.length > 0, 'hc-engine.test.js has its fake core');

/**
 * Everything that stays when the app closes, and `start`, which starts it. It
 * uses nothing outside itself, because it runs under Electron.
 */
function createWorld(root, base, coreCode) {
  const assert = require('node:assert/strict');
  const { spawnSync } = require('node:child_process');
  const { once } = require('node:events');
  const fs = require('node:fs');
  const http = require('node:http');
  const net = require('node:net');
  const os = require('node:os');
  const path = require('node:path');
  const { PassThrough } = require('node:stream');
  const { inspect } = require('node:util');
  const vm = require('node:vm');
  const load = name => require(path.join(root, name));
  const home = os.homedir();
  assert.ok(home.startsWith(base), 'a home folder of its own');
  const db = load('db');
  assert.ok(db.DATA_DIR.startsWith(base), 'a data folder of its own');
  const projects = load('projects');
  const sessionCache = load('session-cache');
  const broadcast = load('broadcast');
  const harnesses = load('harnesses');
  const shells = load('shell-profiles');
  const shellEnv = load('shell-env');
  const bridge = load('mcp-bridge');
  const knowledge = load('knowledge');
  const hc = load('hc-engine');
  const { buildPtyEnv, bypassLoopbackProxy } = load('pty-env');
  const fakeCore = new Function('PassThrough', 'frameBytes', 'KIND', `${coreCode}; return fakeCore;`)(PassThrough, hc.frameBytes, hc.KIND);

  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  const cut = (from, to) => {
    const start = main.indexOf(from);
    const end = main.indexOf(to, start);
    if (start < 0 || end < 0) throw new Error(`main.js has nothing from "${from}" to "${to}"`);
    return main.slice(start, end);
  };
  const code = [
    cut('const SETTING_DEFAULTS = {', '// --- Harness enablement ---'),
    cut('function disabledHarnessIds()', 'function harnessEnabled('),
    cut('function effectiveSettings(', "ipcMain.handle('get-effective-settings'"),
    cut("ipcMain.handle('stop-session'", '// --- IPC: RAM task manager ---'),
    cut('function wireSessionPty(', "ipcMain.handle('get-terminal-engine'"),
    cut('function withoutWindowLaunch(', '// --- IPC: terminal-input'),
    cut('const sessionLauncher = createSessionLauncher({', 'const remoteAuth = createRemoteAuth('),
    cut('// Session transitions → session-transitions.js', "// --- fs.watch on each non-Claude harness's sessions directory ---"),
    cut('  app.whenReady().then(() => {', '} // end gotSingleInstanceLock'),
    cut("app.on('window-all-closed'", '// Close SQLite after all windows are closed'),
    `function listenToWindow() {\n${cut("  mainWindow.on('closed', () => {", '\n}\n\n/** The explicit way out')}\n}`,
  ].join('\n');

  // --- What stays between one start and the next ---

  const at = (...parts) => path.join(base, ...parts);
  const folders = Object.fromEntries(['app', 'app-api', 'other'].map(name => [name, at(name)]));
  for (const folder of Object.values(folders)) fs.mkdirSync(folder);
  const now = '2025-01-01T00:00:00Z';
  db.insertProject({ id: 'p1', name: 'App', slug: 'app', root: folders.app, created: now, modified: now });
  db.upsertProjectFolder({ projectId: 'p1', path: folders['app-api'], mode: 'in-place' });
  const projectsDir = harnesses.getHarness('claude').sessionsRoot();
  fs.mkdirSync(projectsDir, { recursive: true });

  // In place of every CLI: it says what it got, and ends.
  const fakeCli = at('fake-cli');
  fs.writeFileSync(fakeCli, `#!/bin/sh
printf 'FAKE CLI\\0%s\\0%s\\0%s\\0' "$(env | grep -i '^SWITCHBOARD_MCP_TOKEN')" "\${CLAUDE_CODE_DISABLE_FILE_MENTIONS-unset}" "$#"
printf '%s\\0' "$@"
`, { mode: 0o755 });

  const CBM = '/opt/cbm/codebase-memory-mcp';
  knowledge.init({
    db, projects, log: { warn() {} },
    client: { refresh: () => ({ ok: true, path: CBM }) },
    // OpenCode has CBM in its own configuration here, so its sessions start as without the graph (opencode-tools.test.js has it).
    locator: { SERVER_NAME: 'codebase-memory-mcp', registeredServer: () => null, codexRegistered: () => false, opencodeRegistered: () => true },
    cbmDir: () => at('user data', 'cbm'),
  });

  const LIMIT = 4000;
  const within = (promise, what) => {
    let timer = null;
    const late = new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`not in time: ${what}`)), LIMIT); });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
  };
  const turn = () => new Promise((resolve) => { setImmediate(resolve); });
  const until = async (condition, what) => {
    const deadline = Date.now() + LIMIT;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error(`not in time: ${what}`);
      await turn();
    }
  };

  const running = new Set(); // the starts of the app that are not over
  const world = {
    db, projects, folders, home, at, fs, path, CBM, fakeCli, until, within, turn, bridge, spawnSync, harnesses, shells,
    plain: value => JSON.parse(JSON.stringify(value)),
    mcpDir: at('user data', 'session-mcp'),
    ideDir: path.join(home, '.claude', 'ide'),
    terminals: [], // herdr-core's, which outlive the app
    /** For `onCall`: a text and a message as herdr-core sends them, and an answer to a call with any result. */
    textFrame: text => hc.frameBytes(0, hc.KIND.DATA, Buffer.from(text)),
    frame: message => world.textFrame(JSON.stringify(message)),
    reply: (core, msg, result) => core.toEngine.write(world.frame({ jsonrpc: '2.0', id: msg.id, result })),
    /** The files for Claude, temporary ones too. */
    files: () => (fs.existsSync(world.mcpDir) ? fs.readdirSync(world.mcpDir).sort() : []),
    fileToken: name => /Bearer ([\w-]+)/.exec(fs.readFileSync(path.join(world.mcpDir, name), 'utf8'))[1],
    hashOf: id => db.getMeta(id)?.controlTokenHash ?? null,
    hashes: () => [...db.getAllMeta().values()].filter(row => row.controlTokenHash).length,
    locks: () => (fs.existsSync(world.ideDir) ? fs.readdirSync(world.ideDir) : []),
    /** What a connection to a local port comes to: 'open', or the error. */
    async knock(port) {
      const socket = net.connect(port, '127.0.0.1');
      try {
        return await within(once(socket, 'connect').then(() => 'open', err => err.code), 'the connection');
      } finally { socket.destroy(); }
    },
    setGraph: on => db.setSetting('knowledge:p1', { enabled: on, toolProfile: 'scout' }),
    /** The index has this session: it can be resumed and forked. */
    index(sessionId, runtime = 'claude', folder = folders.app) {
      db.upsertCachedSessions([{
        sessionId, folder: `${runtime}-${path.basename(folder)}`, projectPath: folder, summary: 'A session', firstPrompt: 'Hello',
        created: now, modified: now, messageCount: 1, runtime, sessionFile: at(`${sessionId}.jsonl`),
      }]);
    },
    /** Claude writes a transcript. Returns its folder's name. */
    write(id, entry, folder = folders.app) {
      const dir = path.join(projectsDir, load('encode-project-path').encodeProjectPath(folder));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${id}.jsonl`), `${JSON.stringify({ sessionId: id, ...entry })}\n`);
      return path.basename(dir);
    },
    /** A transcript whose first message comes from another session, as after /branch. */
    branch: (newId, source) => world.write(newId, { type: 'user', forkedFrom: { sessionId: source }, message: 'hi' }),
    /** A session's plan is accepted, and the work goes on in a new transcript. */
    acceptPlan(newId, source) {
      world.write(source, { type: 'assistant', slug: 'a-plan', message: { content: [{ type: 'tool_use', name: 'ExitPlanMode' }] } });
      return world.write(newId, { type: 'user', slug: 'a-plan', planContent: '# The plan', message: 'hi' });
    },
    /** Every file under the test's folder that has this text in it. */
    filesWith(text) {
      return fs.readdirSync(base, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile() && fs.readFileSync(path.join(entry.parentPath, entry.name), 'latin1').includes(text))
        .map(entry => entry.name).sort();
    },
    /** The names in an environment that start like the variable of a token, in any case. */
    tokenVars: env => Object.keys(env).filter(name => /^switchboard_mcp_token/i.test(name)),
    /** What a CLI gets: the shell that the terminal was started with runs its command. */
    runCli({ file, args, cwd, env }) {
      const run = spawnSync(file, args, { cwd, env, input: '', encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' });
      const said = run.stdout?.split('FAKE CLI\0')[1];
      if (!said) return { failed: `${run.error || ''}${run.stderr}` };
      const [vars, mentions, count, ...rest] = said.split('\0');
      const tokenVars = Object.fromEntries(vars.split('\n').filter(Boolean).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
      return { token: Object.values(tokenVars)[0] ?? 'unset', tokenVars, mentions, args: rest.slice(0, Number(count)) };
    },
    /** The MCP servers a CLI finds in what it got, as it would read them: { name: its settings }. */
    serversOf(cli) {
      const file = cli.args[cli.args.indexOf('--mcp-config') + 1];
      if (cli.args.includes('--mcp-config')) return JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers;
      const servers = {};
      for (const [i, arg] of cli.args.entries()) {
        const [, name, key, value] = (cli.args[i - 1] === '-c' && /^mcp_servers\.([\w-]+)\.(\w+)=(.*)$/s.exec(arg)) || [];
        if (name) (servers[name] ??= {})[key] = JSON.parse(value);
      }
      return servers;
    },
    /** A request with what a CLI got, as it would send it: what came back, or the HTTP status. */
    async ask(cli, method, params) {
      const { switchboard_evolution: switchboard } = world.serversOf(cli);
      const authorization = switchboard.headers?.Authorization
        ?? `Bearer ${cli.tokenVars[switchboard.bearer_token_env_var] ?? 'none'}`;
      // Always on a new connection: one to a server that has stopped would be of no use.
      const request = http.request(switchboard.url, {
        method: 'POST', agent: false, signal: AbortSignal.timeout(LIMIT),
        headers: { Authorization: authorization, 'Content-Type': 'application/json' },
      });
      request.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }));
      const [response] = await once(request, 'response');
      const text = (await response.setEncoding('utf8').toArray()).join('');
      return response.statusCode === 200 ? JSON.parse(text).result : response.statusCode;
    },
    /** A tool's answer, or its error, or the HTTP status. */
    async use(cli, name, args = {}) {
      const result = await world.ask(cli, 'tools/call', { name, arguments: args });
      if (typeof result === 'number') return result;
      return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
    },
    start,
    async close() {
      for (const app of [...running]) await app.crash();
      bridge.shutdownAll();
      db.closeDb();
    },
  };

  /**
   * Start the app. `engine` is 'inside', 'hc' or 'missing' (herdr-core is not
   * there). `onCall` is the fake core's. `inherited` is in the environment the
   * app starts with. `hold` keeps the sessions herdr-core kept from being listed
   * until app.release(). `ready: false` does not wait for the start. `platform`
   * is what the app's own code sees, and not its modules.
   */
  async function start({
    engine = 'inside', onCall = () => false, inherited = {}, shell = '/bin/sh', hold = false, ready = true, platform = process.platform,
  } = {}) {
    const handlers = {};
    const listeners = {};
    const removers = [];
    const released = Promise.withResolvers();
    if (!hold) released.resolve();
    let whenReady = null;
    let folderChanged = null;
    let flush = null;
    const quiet = () => {};
    const log = {};
    const app = {
      handlers, hooks: {}, activeSessions: new Map(), events: [], logged: [], errors: [], results: [],
      started: [], // what each terminal was started with
      inputs: [], // what each CLI's arguments were made from
      sent: [], // what only the main window gets: the replay of a session that is reattached
      release: released.resolve,
    };
    for (const level of ['info', 'warn', 'debug', 'error']) {
      log[level] = (...args) => {
        app.logged.push(args.map(arg => (typeof arg === 'string' ? arg : inspect(arg, { depth: 5 }))).join(' '));
        if (level === 'error') app.errors.push(args.map(String).join(' '));
      };
    }

    // The label changes stay in herdr-core, as the terminals do.
    const core = fakeCore({
      terminals: world.terminals, firstChannel: 5 + world.terminals.length,
      onCall(msg, tools) {
        if (msg.method === 'terminal.run') app.started.push({ file: msg.params.argv[0], args: msg.params.argv.slice(1), cwd: msg.params.cwd, env: msg.params.env, labels: msg.params.labels });
        if (onCall(msg, tools)) return true;
        if (msg.method === 'terminal.label') {
          const { labels } = world.terminals.find(terminal => terminal.address === msg.params.terminal);
          for (const [key, value] of Object.entries(msg.params.labels)) { if (value === '') delete labels[key]; else labels[key] = value; }
        }
        return false;
      },
    });
    app.core = core;

    function insidePty(file, args, options) {
      const terminal = {
        file, args, options, pid: 1, kills: 0, data: quiet,
        onData(fn) { terminal.data = fn; },
        onExit(fn) { terminal.exit = (info = { exitCode: 0, signal: undefined }) => fn(info); },
        kill() { terminal.kills += 1; },
      };
      return terminal;
    }

    const getHarness = (id) => {
      const harness = harnesses.getHarness(id);
      return {
        ...harness,
        binary: fakeCli,
        buildLaunchArgs(input) {
          app.inputs.push(structuredClone(input));
          app.hooks.args?.();
          return harness.buildLaunchArgs(input);
        },
      };
    };

    sessionCache.init({ PROJECTS_DIR: projectsDir, activeSessions: app.activeSessions, log, db });
    projects.init({ db, log, buildProjectsFromCache: sessionCache.buildProjectsFromCache });
    removers.push(broadcast.addSink((...event) => {
      app.events.push(event);
      app.onEvent?.(...event);
    }));
    const context = vm.createContext({
      URL, bypassLoopbackProxy,
      require: name => (name.startsWith('./') ? load(name) : require(name)),
      path, os, process: Object.create(process, { platform: { value: platform } }), console: { log: quiet, error: quiet }, log,
      fs: { ...fs, watch: (_dir, _options, listener) => { folderChanged = listener; return { on: quiet, close: quiet }; } },
      setTimeout: (fn, ms) => { if (ms === 500) flush = fn; return { unref: quiet }; },
      clearTimeout: quiet,
      ipcMain: { handle: (name, fn) => { handlers[name] = fn; }, on: quiet },
      getHandler: name => ({ fn: handlers[name] }),
      app: {
        getVersion: () => '1.2.3', getPath: name => at(name === 'userData' ? 'user data' : name),
        whenReady: () => ({ then: (fn) => { whenReady = fn; } }), on: (name, fn) => { listeners[name] = fn; },
        quit: () => app.beginQuit(),
      },
      ...db, dbModule: db, buildProjectsFromCache: sessionCache.buildProjectsFromCache,
      projects: { ...projects, envFilesFor: async (...args) => { await app.hooks.envFiles?.(); return projects.envFilesFor(...args); } },
      ...broadcast, addSink: (sink) => { removers.push(broadcast.addSink(sink)); },
      ...load('resolve-effective-settings'), ...load('cli-state'), ...load('session-launch'), ...load('session-states'),
      ...load('transcript-reader'), ...load('remote-launch'), ...load('folder-links'), ...load('encode-project-path'),
      ...load('jsonl-scan'), ...load('session-control-tokens'), ...load('session-control-mcp'), ...load('session-control'),
      ...load('session-mcp-config'), ...load('protected-launch'), ...load('opencode-tools'),
      getHarness, claudeHarness: getHarness('claude'), DEFAULT_HARNESS: harnesses.DEFAULT_HARNESS,
      progressBusyState: harnesses.progressBusyState,
      PROJECTS_DIR: projectsDir, MAX_BUFFER_SIZE: 1 << 20, activeSessions: app.activeSessions,
      // The shells
      ...shells, resolveShell: () => ({ id: 'test', path: shell }), effectiveShellProfileId: () => 'test',
      quoteArgvForShell: (...args) => { app.hooks.command?.(); return shells.quoteArgvForShell(...args); },
      shellEnv, shellEnvWrapperDir: () => shellEnv.ensureWrappers(at('shell-env')),
      cleanPtyEnv: buildPtyEnv({ HOME: home, ZDOTDIR: home, PATH: '/usr/bin:/bin', LANG: 'C', ...inherited }),
      // The IDE servers and the code graph
      ...bridge,
      async startMcpServer(...args) {
        app.hooks.ideFails?.();
        const server = await bridge.startMcpServer(...args);
        await app.hooks.ide?.();
        return server;
      },
      shutdownAllMcp: bridge.shutdownAll,
      knowledge: {
        sessionLaunch(...args) { app.hooks.graph?.(); return knowledge.sessionLaunch(...args); },
        sessionEnded: projectId => app.hooks.ended?.(projectId), startWatching: quiet, stopWatching: quiet,
      },
      // The terminals
      pty: {
        spawn(file, args, options) {
          app.started.push(structuredClone({ file, args, cwd: options.cwd, env: options.env }));
          return insidePty(file, args, options);
        },
      },
      hcEngine: null, terminalEngineStatus: null, hcSessionName: () => 'test',
      locateHc: () => (engine === 'hc' ? { path: at('no-such-program'), version: '0', source: 'test' } : null),
      async createHcEngine() {
        app.engine = await hc.createHcEngine({ connect: core.connect, log });
        await released.promise;
        return app.engine;
      },
      createTerminalActivity: () => ({ feedData: () => null }), startTerminalActivitySweep: quiet, terminalFanout: { feed: quiet },
      // The windows, and what has nothing to do with a launch
      mainWindow: null, BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [] },
      confirmFolderTrust: async () => { await app.hooks.trust?.(); },
      createWindow() {
        context.mainWindow = {
          isDestroyed: () => false, on: (name, fn) => { listeners[`window ${name}`] = fn; },
          webContents: { id: 1, isDestroyed: () => false, send: (...args) => app.sent.push(args) },
        };
        vm.runInContext('listenToWindow()', context);
      },
      sessionWindows: load('session-windows').createSessionWindows({
        getMainWindow: () => context.mainWindow, activeSessions: app.activeSessions, emit: broadcast.emit, log,
        createPageWindow: quiet, bringForward: quiet, sessionNotices: { clientClosed: quiet },
      }),
      toolWindows: new Map(), projectWindows: new Map(), compareWindows: [], fileWindows: [], viewerFileWindows: [],
      webWindows: new Map(), commandsWindows: new Map(), freezeOpenWindows: quiet, showWindow: quiet,
      notifyRendererProjectsChanged: quiet, harnessEnabled: () => true, refreshFolder: quiet,
      protocol: { handle: quiet }, PREVIEW_SCHEME: 'preview', handlePreviewAssetRequest: quiet,
      webPage: { setupWebPages: quiet }, electronSession: {}, shell: {}, clipboard: {}, Menu: {},
      buildMenu: quiet, initializeHiddenProjectTimestamps: quiet, startHarnessWatchers: quiet, scanSchedules: () => [],
      startScheduleTicker: quiet, remoteAccessSettings: () => ({ enabled: false }), searchFtsRecreated: false, autoUpdater: null,
      discardUnkeptDrafts: false, drafts: { failed: () => [] }, appIsQuitting: false,
      remoteTunnels: { stop: quiet }, remoteServer: { stop() { app.hooks.quitting?.(); } }, cbmClient: { stop: quiet }, lspManager: { stopAll: quiet },
      taskManager: { shutdown: quiet }, sessionsReady: Promise.resolve(),
    });
    vm.runInContext(code, context);
    const read = name => vm.runInContext(name, context);
    const { spawnSessionPty } = context;
    context.spawnSessionPty = (...args) => {
      app.hooks.spawn?.(...args);
      const terminal = spawnSessionPty(...args);
      // As hc-engine.js sends them: those without a value are left out.
      if (engine !== 'hc') app.started.at(-1).labels = world.plain(args[3]);
      return terminal;
    };

    /** A session has its terminal in herdr-core, when it runs there. */
    async function launched(id) {
      const terminal = app.activeSessions.get(id)?.pty;
      if (app.engine && terminal) await until(() => terminal.channel !== null || terminal._exited, `${id} is started or failed`);
    }

    Object.assign(app, {
      context, read,
      server: read('sessionControlServer'), tokens: read('sessionControlTokens'),
      /** Start a session as the window does. */
      async open(id, { folder = folders.app, isNew = true, ...options } = {}) {
        const result = await within(handlers['open-terminal']({ sender: null }, id, folder, isNew, options), `the launch of ${id}`);
        app.results.push(result);
        await launched(id);
        return result;
      },
      /** The same, and what its CLI gets. */
      async cli(id, options) {
        const result = await app.open(id, options);
        assert.equal(result.ok, true, result.error);
        return world.runCli(app.started.at(-1));
      },
      /** Start a session as a phone does. Resolves its id. */
      async phone(spec) {
        const result = await within(handlers['launch-session'](null, { projectPath: folders.app, ...spec }), 'the launch from a phone');
        app.results.push(result);
        assert.equal(result.error, undefined);
        await launched(result.sessionId);
        return result.sessionId;
      },
      sessionOf: id => app.activeSessions.get(id),
      ptyOf: id => app.activeSessions.get(id).pty,
      /** A session's program ends. */
      async exit(id) {
        const terminal = app.ptyOf(id);
        if (!terminal.address) { terminal.exit(); return; }
        await app.endTerminal(terminal.address);
      },
      async endTerminal(address) {
        world.terminals.splice(world.terminals.findIndex(terminal => terminal.address === address), 1);
        const session = [...app.activeSessions.values()].find(({ pty }) => pty.address === address);
        core.end(address, { reason: 'exited', exit_code: 0, signal: null });
        if (session) await until(() => session.exited, 'the session ends');
      },
      /** The project folder changed, and the wait after the last change is over. */
      look(folder) { folderChanged('change', path.join(folder, 'x.jsonl')); flush(); },
      /** A session's id changes: `how` writes what Claude does then. */
      changeId(id, newId, how = world.branch) {
        app.look(how(newId, id));
        assert.equal(app.activeSessions.has(newId) && !app.activeSessions.has(id), true, `${id} → ${newId}`);
      },
      closeWindow() { listeners['window closed'](); },
      /** As Electron does it: the window is closed, then the app hears that none is left. `between` comes between them. */
      closeLastWindow(between = () => {}) {
        listeners['window closed']();
        between();
        listeners['window-all-closed']();
      },
      quits: 0, // how often a quit began
      /** A quit begins: what the app does before anything else of it. */
      beginQuit() {
        app.quits += 1;
        listeners['before-quit']({ preventDefault() {} });
      },
      reopenWindow() { context.createWindow(); },
      /** What the app shows, returns, writes in its log, or gives to herdr-core as a name. Not what only the CLI gets. */
      shown: () => inspect([
        app.events, app.logged, app.results, app.inputs, app.started.map(({ file, args, cwd, labels }) => [file, args, cwd, labels]),
        world.terminals, [...db.getAllMeta()], load('session-states').sessionStates(app.activeSessions),
        sessionCache.buildProjectsFromCache(true),
      ], { depth: 12, maxArrayLength: null, maxStringLength: null }),
      /** What leaves the main process, for the windows, the phones, the CLIs and the log. Not the labels or the database. */
      shared: () => inspect([
        app.events, app.logged, app.results, app.sent, app.inputs, app.started.map(({ file, args, cwd, env }) => [file, args, cwd, env]),
        load('session-states').sessionStates(app.activeSessions), sessionCache.buildProjectsFromCache(true), projects.buildProjectTree(true),
      ], { depth: 12, maxArrayLength: null, maxStringLength: null }),
      async quit() {
        app.beginQuit();
        await app.crash();
      },
      /** The app is gone, without a word. What runs in herdr-core goes on. */
      async crash() {
        running.delete(app);
        released.resolve();
        await within(app.read('sessionControlReady'), 'the end of the start');
        app.engine?.close();
        for (const remove of removers.splice(0)) remove();
        await within(app.server.stop(), 'the server stops');
        bridge.shutdownAll();
      },
    });
    running.add(app);
    whenReady();
    if (ready) await within(read('sessionControlReady'), 'the server starts');
    return app;
  }

  return world;
}

/** Run `scenario(world)` under Electron, in temporary home and data folders. It can use only `world`, `assert` and Node. */
function inApp(name, scenario, { limit = 45_000 } = {}) {
  plainTest(name, { ...onPosix, timeout: limit + 10_000 }, () => {
    // Its real path: a launch by another session refuses folders that go through a link.
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'session-tools-')));
    const home = path.join(base, 'home');
    fs.mkdirSync(home);
    fs.mkdirSync(path.join(base, 'user data')); // with a space, as on macOS
    const env = {
      PATH: '/usr/bin:/bin', HOME: home, USERPROFILE: home, TMPDIR: base,
      ELECTRON_RUN_AS_NODE: '1', SWITCHBOARD_DATA_DIR: path.join(base, 'data'),
    };
    try {
      const result = spawnSync(require('electron'), ['-e', `
        const assert = require('node:assert/strict');
        ${createWorld}
        (async () => {
          const world = createWorld(${JSON.stringify(DESKTOP)}, ${JSON.stringify(base)}, ${JSON.stringify(fakeCoreCode)});
          try {
            await (${scenario})(world);
          } finally { await world.close(); }
        })().then(() => require('node:fs').writeSync(1, 'finished'), (err) => {
          console.error(err);
          process.exitCode = 1;
        }).finally(() => process.exit()); // also when a failure left something open
      `], { cwd: DESKTOP, env, encoding: 'utf8', timeout: limit, killSignal: 'SIGKILL', maxBuffer: 1 << 26 });
      assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
      assert.match(result.stdout, /finished$/, 'it ran to the end');
    } finally { fs.rmSync(base, { recursive: true, force: true }); }
  });
}

// --- Who gets the tools ---

inApp('every Claude or Codex session gets the tools, and what it gets works', async (world) => {
  const { db, CBM } = world;
  for (const graph of [false, true]) {
    world.setGraph(graph);
    const app = await world.start();
    const url = app.server.url();
    for (const runtime of ['claude', 'codex']) {
      const name = [runtime, graph ? 'graph' : 'alone'].join('-');
      world.index(`old-${name}`, runtime);
      const schedule = world.projects.createSchedule({ name, prompt: 'Scheduled work', projectId: 'p1', cli: runtime, every: 'day' }).schedule;
      const lead = await app.cli(`lead-${name}`, { runtime, projectId: 'p1', mcpEmulation: false });
      const launches = {
        'new, from the window': () => app.open(`new-${name}`, { runtime, projectId: 'p1' }),
        'resumed, from the window': () => app.open(`old-${name}`, { isNew: false, projectId: 'p1' }),
        'forked, from the window': () => app.open(`fork-${name}`, { runtime, projectId: 'p1', forkFrom: `old-${name}` }),
        'new, from the phone': () => app.phone({ mode: 'new', runtime, projectId: 'p1' }),
        'forked, from the phone': () => app.phone({ mode: 'fork', sessionId: `old-${name}`, options: { projectId: 'p1' } }),
        'resumed, from the phone': async () => {
          await app.exit(`old-${name}`);
          await app.phone({ mode: 'resume', sessionId: `old-${name}`, options: { projectId: 'p1' } });
        },
        'from a schedule': async () => { assert.equal((await app.read('sessionLauncher').runSchedule(schedule.id)).error, undefined); },
        'from another session': async () => {
          const child = await world.use(lead, 'start_session', { prompt: 'Do it', cli: runtime });
          assert.equal(child.error, undefined);
        },
      };
      for (const [what, launch] of Object.entries(launches)) {
        const label = `${name}, ${what}`;
        const count = app.started.length;
        await launch();
        assert.equal(app.started.length, count + 1, label);
        const cli = world.runCli(app.started.at(-1));
        const servers = world.serversOf(cli);
        assert.deepEqual(Object.keys(servers), [...(graph ? ['codebase-memory-mcp'] : []), 'switchboard_evolution'], label);
        if (runtime === 'claude') {
          if (graph) assert.deepEqual(servers['codebase-memory-mcp'], { type: 'stdio', command: CBM, args: ['--tool-profile=scout'] });
          const { headers, ...rest } = servers.switchboard_evolution;
          assert.deepEqual(rest, { type: 'http', url, timeout: 660000 });
          assert.match(headers.Authorization, /^Bearer [\w-]{43}$/);
          assert.equal(cli.token, 'unset', 'only in its file');
          assert.equal(cli.args.filter(arg => arg === '--mcp-config').length, 1);
        } else {
          if (graph) assert.deepEqual(servers['codebase-memory-mcp'], { command: CBM, args: ['--tool-profile=scout'] });
          assert.deepEqual(servers.switchboard_evolution, {
            url, bearer_token_env_var: Object.keys(cli.tokenVars)[0], tool_timeout_sec: 660, default_tools_approval_mode: 'approve',
          });
          assert.equal(Object.keys(cli.tokenVars).length, 1);
          assert.match(Object.keys(cli.tokenVars)[0], /^SWITCHBOARD_MCP_TOKEN_[0-9a-f]{32}$/);
          assert.match(cli.token, /^[\w-]{43}$/);
        }
        assert.equal((await world.ask(cli, 'tools/list')).tools.length, 6, label);
        assert.deepEqual((await world.use(cli, 'list_projects')).map(project => project.id), ['p1'], label);
        // It calls as itself.
        const id = [...app.activeSessions.keys()].at(-1);
        assert.deepEqual((await world.use(cli, 'list_sessions')).filter(session => session.sessionId === id).length, 1, label);
      }
    }
    assert.deepEqual(app.errors, []);
    assert.equal(db.getSetting('agentSessions:port'), Number(new URL(url).port));
    for (const id of [...app.activeSessions.keys()]) await app.exit(id);
    assert.deepEqual([world.files(), world.hashes(), world.locks()], [[], 0, []]);
    await app.crash();
  }
});

inApp('without the tools a session starts exactly as before', async (world) => {
  const { db, folders, fs, mcpDir, at, CBM, fakeCli } = world;
  const base = {
    HOME: world.home, ZDOTDIR: world.home, PATH: '/usr/bin:/bin', LANG: 'C', TERM: 'xterm-256color', COLORTERM: 'truecolor',
    TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '3.6.6', FORCE_COLOR: '3', ITERM_SESSION_ID: '1',
  };
  const withFolders = { ...base, CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' };
  const codexStart = [
    '-c', 'tui.notifications=true', '-c', 'tui.notification_method="osc9"', '-c', 'tui.notification_condition="always"',
    '-c', 'tui.terminal_title=["activity","project-name"]',
  ];
  const quoted = args => [fakeCli, ...args.map(arg => `'${arg}'`)].join(' ');
  const graphFile = at('user data', 'cbm', 'mcp-scout.json');

  /** Starts a session of each kind, and checks everything it got. */
  async function check(app, what) {
    for (const graph of [false, true]) {
      world.setGraph(graph);
      fs.rmSync(graphFile, { force: true });
      const label = `${what}, ${graph ? 'with' : 'without'} the graph`;
      const id = kind => `${kind}-${label.replace(/\W+/g, '-')}`;
      const labels = (kind, runtime, rest) => ({
        sid: id(kind), kind: 'cli', runtime, projectPath: folders.app, projectId: 'p1', ...rest,
      });
      const addDirs = { addDirs: folders['app-api'] };

      await app.open(id('claude'), { projectId: 'p1', mcpEmulation: false, permissionMode: 'plan' });
      assert.deepEqual(app.inputs.at(-1), {
        sessionId: id('claude'), isNew: true,
        options: { projectId: 'p1', mcpEmulation: false, permissionMode: 'plan', ...addDirs, ...(graph && { mcpConfig: graphFile }) },
      }, label);
      assert.deepEqual(app.started.at(-1), {
        file: '/bin/sh', cwd: folders.app, env: withFolders, labels: labels('claude', 'claude'),
        args: ['-l', '-i', '-c', quoted([
          ...(graph ? ['--mcp-config', graphFile] : []), '--add-dir', folders['app-api'], '--session-id', id('claude'), '--permission-mode', 'plan',
        ])],
      }, label);
      assert.equal(fs.existsSync(graphFile), graph, label);
      if (graph) {
        assert.deepEqual(JSON.parse(fs.readFileSync(graphFile, 'utf8')),
          { mcpServers: { 'codebase-memory-mcp': { type: 'stdio', command: CBM, args: ['--tool-profile=scout'] } } });
      }

      // With everything that goes in the command, in its place.
      await app.open(id('ide'), { projectId: 'p1', customArgs: '--verbose', preLaunchCmd: 'env A=1' });
      const { env, args, labels: ideLabels } = app.started.at(-1);
      assert.equal(args[3], `env A=1 ${quoted([
        ...(graph ? ['--mcp-config', graphFile] : []), '--add-dir', folders['app-api'], '--session-id', id('ide'),
      ])} --verbose --ide`, label);
      const { CLAUDE_CODE_SSE_PORT: port, ...rest } = env;
      assert.deepEqual([rest, ideLabels], [withFolders, labels('ide', 'claude', { ide: '1' })]);
      assert.deepEqual(world.locks(), [`${port}.lock`]);
      await app.exit(id('ide'));

      await app.open(id('codex'), { projectId: 'p1', runtime: 'codex' });
      const mcpServers = [{ name: 'codebase-memory-mcp', command: CBM, args: ['--tool-profile=scout'] }];
      assert.deepEqual(app.inputs.at(-1), {
        sessionId: id('codex'), isNew: true, options: { projectId: 'p1', runtime: 'codex', ...addDirs, ...(graph && { mcpServers }) },
      }, label);
      assert.deepEqual(app.started.at(-1), {
        file: '/bin/sh', cwd: folders.app, labels: labels('codex', 'codex'),
        env: { ...withFolders, ...world.harnesses.getHarness('codex').launchEnv(id('codex')) },
        args: ['-l', '-i', '-c', quoted([
          ...codexStart,
          ...(graph ? ['-c', `mcp_servers.codebase-memory-mcp.command="${CBM}"`, '-c', 'mcp_servers.codebase-memory-mcp.args=["--tool-profile=scout"]'] : []),
        ])],
      }, label);

      // Options that came with a launch, and none at all, reach the CLI's arguments as they are.
      const own = { mcpConfig: '/theirs.json', mcpServers: [{ name: 'theirs', command: '/theirs' }], mcpEmulation: false };
      await app.open(id('own'), { folder: folders.other, ...own });
      assert.deepEqual(app.inputs.at(-1).options, own, label);
      app.results.push(await app.handlers['open-terminal'](null, id('none'), folders.other, true, undefined));
      assert.deepEqual([app.results.at(-1).ok, app.inputs.at(-1).options], [true, undefined], label);
      assert.deepEqual(app.started.at(-1).env.CLAUDE_CODE_DISABLE_FILE_MENTIONS, undefined);
      await app.exit(id('none'));
    }
    assert.deepEqual([world.files(), fs.existsSync(mcpDir), world.hashes(), app.errors], [[], false, 0, []], what);
    for (const open of [...app.activeSessions.keys()]) await app.exit(open);
  }

  const app = await world.start({ inherited: { SWITCHBOARD_MCP_TOKEN: 'inherited', [`SWITCHBOARD_MCP_TOKEN_${'0f'.repeat(16)}`]: 'inherited' } });
  db.setSetting('global', { agentSessions: false });
  await check(app, 'off');
  db.setSetting('global', { agentSessions: true });
  for (const folder of [folders.app, folders.other]) db.setSetting(`project:${folder}`, { agentSessions: false });
  await check(app, 'off for the folders');
  for (const folder of [folders.app, folders.other]) db.deleteSetting(`project:${folder}`);
  db.deleteSetting('global');

  // The server does not run: it stopped, or could not start.
  await app.server.stop();
  await check(app, 'stopped');
  await app.crash();
  const { setSetting } = db;
  db.deleteSetting('agentSessions:port');
  db.setSetting = () => { throw new Error('database is locked'); };
  const failed = await world.start();
  db.setSetting = setSetting;
  assert.equal(failed.errors.splice(0).length, 1);
  await check(failed, 'not started');
  await failed.crash();

  // On for one folder only, with the rest off.
  const last = await world.start();
  db.setSetting('global', { agentSessions: false });
  db.setSetting(`project:${folders.other}`, { agentSessions: true });
  assert.deepEqual(world.serversOf(await last.cli('off')), {});
  assert.deepEqual(Object.keys(world.serversOf(await last.cli('on', { folder: folders.other }))), ['switchboard_evolution']);
  assert.deepEqual(world.files(), ['on.json']);
});

inApp('plain terminals, OpenCode and a session that is already open get nothing', async (world) => {
  const { folders, db } = world;
  world.setGraph(true);
  const app = await world.start({ inherited: { SWITCHBOARD_MCP_TOKEN: 'inherited', [`SWITCHBOARD_MCP_TOKEN_${'0f'.repeat(16)}`]: 'inherited' } });
  let waited = 0;
  app.context.countWait = () => { waited += 1; };
  app.read('sessionControlReady = { then(done) { countWait(); done(); } }');

  await app.open('terminal', { type: 'terminal', projectId: 'p1', launch: { launchedBy: 'x' } });
  await app.open('opencode', { runtime: 'opencode', projectId: 'p1' });
  assert.equal(waited, 0, 'neither waits for the server');
  assert.equal(app.inputs.length, 1, "only OpenCode's arguments are made");
  assert.deepEqual(app.inputs[0].options, { runtime: 'opencode', projectId: 'p1', addDirs: folders['app-api'] });
  for (const { env, labels } of app.started) {
    assert.equal(world.tokenVars(env).length > 0 || 'launchId' in labels, false);
  }
  assert.deepEqual([world.files(), world.hashes()], [[], 0]);

  const first = await app.cli('claude', { mcpEmulation: false });
  const codex = await app.cli('codex', { runtime: 'codex' });
  assert.equal(waited, 2);
  const before = [world.files(), world.hashOf('claude'), world.hashOf('codex'), app.started.length];
  for (const id of ['claude', 'codex', 'opencode', 'terminal']) {
    // What would be refused for a new launch does not matter.
    assert.deepEqual(world.plain(await app.open(id, { isNew: false, customArgs: 'a\nb' })),
      { ok: true, reattached: true, mcpActive: false, ideLost: false });
  }
  assert.deepEqual([world.files(), world.hashOf('claude'), world.hashOf('codex'), app.started.length], before);
  assert.equal(waited, 2);
  for (const cli of [first, codex]) assert.equal((await world.use(cli, 'list_projects')).length, 1);
  assert.deepEqual([app.errors, db.getMeta('terminal')?.launchedBy ?? null], [[], null]);
});

// --- When it is decided ---

inApp('a launch is decided after its last wait: the setting, the folder and the server as they are then', async (world) => {
  const { db, folders } = world;
  const app = await world.start();
  const turnOff = () => db.setSetting(`project:${folders.app}`, { agentSessions: false });
  const turnOn = () => db.deleteSetting(`project:${folders.app}`);
  let count = 0;
  for (const wait of ['envFiles', 'trust', 'ide']) {
    for (const runtime of wait === 'ide' || wait === 'trust' ? ['claude'] : ['claude', 'codex']) {
      for (const [change, undo, expected] of [[turnOff, turnOn, []], [turnOn, turnOn, ['switchboard_evolution']]]) {
        if (change === turnOn) turnOff();
        app.hooks = { [wait]: async () => { await world.turn(); change(); await world.turn(); } };
        count += 1;
        const cli = await app.cli(`s${count}`, { runtime, projectId: 'p1' });
        assert.deepEqual(Object.keys(world.serversOf(cli)), expected, `${wait}, ${runtime}`);
        undo();
      }
    }
  }
  // The server stops while the IDE server starts. It may still be closing.
  for (const stop of [() => { app.server.stop(); }, () => app.server.stop()]) {
    app.hooks = {};
    await app.server.start(0);
    count += 1;
    assert.deepEqual(Object.keys(world.serversOf(await app.cli(`s${count}`))), ['switchboard_evolution']);
    count += 1;
    app.hooks = { ide: stop };
    assert.deepEqual(world.serversOf(await app.cli(`s${count}`)), {});
    assert.deepEqual([world.hashOf(`s${count}`), world.files().includes(`s${count}.json`)], [null, false]);
  }
  assert.deepEqual(app.errors, []);
});

inApp('nothing can run between reading the setting and the start of the process, and the check comes first', async (world) => {
  const app = await world.start();
  const lead = await app.cli('lead');
  const all = ['open', 'check', 'protect', 'settings', 'url', 'token', 'file', 'arguments', 'command', 'start'];
  const without = (...steps) => all.filter(step => !steps.includes(step));
  const start = async (cli) => { assert.equal((await world.use(lead, 'start_session', { prompt: 'Do it', cli })).error, undefined); };
  const turnedOff = launch => async () => {
    world.db.setSetting('global', { agentSessions: false });
    await launch();
    world.db.deleteSetting('global');
  };
  const launches = {
    claude: [() => app.open('claude'), all],
    codex: [() => app.open('codex', { runtime: 'codex' }), all],
    'a child': [() => start('claude'), all],
    'a Codex child': [() => start('codex'), all],
    // Its tools come from the app after the start (opencode-tools.js): only the setting is read here.
    opencode: [() => app.open('opencode', { runtime: 'opencode' }), without('url', 'token', 'file')],
    'a terminal': [() => app.open('terminal', { type: 'terminal', projectId: 'p1' }), ['open', 'start']],
    'claude, off': [turnedOff(() => app.open('claude-off', { projectId: 'p1' })), without('url', 'token', 'file')],
    'codex, off': [turnedOff(() => app.open('codex-off', { runtime: 'codex' })), without('url', 'token', 'file')],
  };
  for (const [what, [launch, expected]] of Object.entries(launches)) {
    const steps = [];
    let isOver = false;
    const step = (name) => {
      steps.push(name);
      const late = () => { if (!isOver) steps.push(`something else after ${name}`); };
      Promise.resolve().then(late);
      process.nextTick(late);
    };
    const spied = [];
    const spy = (owner, key, name) => {
      const real = owner[key];
      spied.push(() => { owner[key] = real; });
      owner[key] = (...args) => { step(name); return real(...args); };
    };
    spy(app.context, 'findOpenSession', 'open');
    spy(app.context, 'launchedSessionError', 'check');
    spy(app.context, 'launchedSessionProtection', 'protect');
    spy(app.tokens, 'issue', 'token');
    spy(app.context, 'sessionMcpOptions', 'file');
    spy(app.context, 'effectiveSettings', 'settings');
    app.hooks = { args: () => step('arguments'), command: () => step('command'), spawn: () => { step('start'); isOver = true; } };
    const { url } = app.server;
    app.server.url = () => { step('url'); return url(); };
    await launch();
    app.server.url = url;
    for (const undo of spied) undo();
    assert.deepEqual(steps, expected, what);
  }
  assert.deepEqual(app.errors, []);
});

inApp('the last wait is over before anything is made, and a launch waits for the server', async (world) => {
  const { fs, path } = world;
  const seen = [];
  const look = name => () => { seen.push([name, world.files(), world.hashes()]); };
  const app = await world.start({ hold: true, engine: 'hc', ready: false });
  app.hooks = Object.fromEntries(['envFiles', 'trust', 'ide'].map(name => [name, look(name)]));
  // It arrives while the app starts, when the files of the last run are still there.
  fs.mkdirSync(world.mcpDir);
  for (const name of ['ended.json', 'first.0f3c.json']) fs.writeFileSync(path.join(world.mcpDir, name), '{}');
  const opening = app.open('first', { projectId: 'p1' });
  for (let i = 0; i < 20; i += 1) await world.turn();
  assert.deepEqual([app.started, world.files(), world.hashes(), app.server.url()], [[], ['ended.json', 'first.0f3c.json'], 0, '']);

  app.release();
  assert.equal((await opening).ok, true);
  assert.deepEqual(seen.map(([name]) => name), ['envFiles', 'trust', 'ide']);
  for (const [name, , hashes] of seen) assert.equal(hashes, 0, name);
  assert.deepEqual(seen.at(-1)[1], [], 'the clean-up came before its file');
  assert.deepEqual(world.files(), ['first.json']);
  assert.equal((await world.use(world.runCli(app.started[0]), 'list_projects')).length, 1);
  assert.deepEqual(app.errors, []);
});

// --- When something fails ---

inApp('a launch that does not start leaves nothing, also one that had a token', async (world) => {
  const { db, folders, fs, path, bridge } = world;
  const app = await world.start();
  const lead = await app.cli('lead', { mcpEmulation: false });
  const fail = () => { throw new Error('it broke'); };
  const link = path.join(world.at('links'), 'app');
  fs.mkdirSync(world.at('links'));

  /** What there is of a session that is not running. */
  const traces = id => [
    world.files().filter(name => name !== 'lead.json'), world.hashOf(id), world.locks(), app.activeSessions.has(id), bridge.listPendingDiffs(),
  ];
  const NOTHING = [[], null, [], false, []];
  // What fails: where, and the launch's error.
  const failures = {
    'the arguments': [{ args: fail }, 'Error spawning PTY: it broke'],
    'the command': [{ command: fail }, 'Error spawning PTY: it broke'],
    'the process': [{ spawn: fail }, 'Error spawning PTY: it broke'],
    'an error that quotes the environment and the file': [{
      spawn(_file, _args, { env }) {
        const own = [...world.tokenVars(env).map(name => env[name]), ...world.files().filter(name => name !== 'lead.json').map(world.fileToken)].filter(Boolean);
        assert.equal(own.length, 1);
        throw new Error(`no ${own[0]}, and ${own[0]}`);
      },
    }, null],
  };
  for (const runtime of ['claude', 'codex']) {
    for (const [what, [hooks, error]] of Object.entries(failures)) {
      for (const had of [false, true]) {
        const label = `${runtime}, ${what}, ${had ? 'resumed with a token' : 'new'}`;
        const id = label.replace(/\W+/g, '-');
        let old = null;
        if (had) {
          world.index(id, runtime);
          old = app.tokens.issue(id);
        }
        let idePort = null;
        app.hooks = { ...hooks, ide: () => { [idePort] = world.locks().map(name => Number(path.basename(name, '.lock'))); } };
        const result = await app.open(id, { runtime, isNew: !had });
        app.hooks = {};
        if (runtime === 'claude') assert.deepEqual([idePort > 0, await world.knock(idePort)], [true, 'ECONNREFUSED'], label);
        assert.equal(result.ok, false, label);
        if (error) assert.equal(result.error, error, label);
        else assert.equal(result.error, 'Error spawning PTY: no [token], and [token]', label);
        assert.deepEqual(traces(id), NOTHING, label);
        assert.equal(app.tokens.resolve(old), null, label);
        // It starts as usual once what failed works.
        assert.equal(world.serversOf(await app.cli(id, { runtime, isNew: !had })).switchboard_evolution.url, app.server.url(), label);
        await app.exit(id);
        assert.deepEqual(traces(id), NOTHING, label);
      }
    }
  }

  // Refused before anything is made: nothing waits, starts or changes. The old token was not replaced.
  const refusals = [
    [{ customArgs: '--a\n--b' }, 'customArgs must not contain newlines'],
    [{ customArgs: '--a\r--b', preLaunchCmd: 'a\nb' }, 'customArgs must not contain newlines'],
    [{ preLaunchCmd: 'env A=1\r\nrm x' }, 'preLaunchCmd must not contain newlines'],
    [{ folder: world.at('missing') }, `project directory no longer exists: ${world.at('missing')}`],
  ];
  app.hooks = Object.fromEntries(['envFiles', 'trust', 'ide', 'graph', 'ideFails'].map(name => [name, () => { throw new Error(`${name} came first`); }]));
  for (const [options, error] of refusals) {
    for (const runtime of ['claude', 'codex', 'opencode']) {
      assert.deepEqual(world.plain(await app.open('refused', { runtime, projectId: 'p1', ...options })), { ok: false, error });
      assert.deepEqual(traces('refused'), NOTHING);
    }
  }
  world.index('archived');
  db.setArchived('archived', 1);
  assert.match((await app.open('archived', { isNew: false })).error, /archived/);
  assert.deepEqual(traces('archived'), NOTHING);
  const { getHarness } = app.context;
  for (const [change, options, error] of [
    [{ buildLaunchArgs: undefined }, {}, 'Claude sessions cannot be launched yet'],
    [{ canFork: false }, { forkFrom: 'x' }, 'Claude sessions cannot be forked yet'],
  ]) {
    app.context.getHarness = id => ({ ...getHarness(id), ...change });
    // Of several reasons, the first is still the same.
    assert.deepEqual(world.plain(await app.open('refused', { projectId: 'p1', customArgs: 'a\nb', ...options })), { ok: false, error });
    assert.deepEqual(traces('refused'), NOTHING);
  }
  app.context.getHarness = getHarness;
  const { mainWindow } = app.context;
  app.context.mainWindow = null;
  assert.equal((await app.open('refused')).error, 'no window');
  app.context.mainWindow = mainWindow;
  assert.deepEqual(traces('refused'), NOTHING);
  app.hooks = {};
  // A plain terminal has neither.
  assert.equal((await app.open('terminal', { type: 'terminal', customArgs: 'a\nb', preLaunchCmd: 'a\nb' })).ok, true);

  // The check for a session started by another one, after the IDE server started.
  fs.symlinkSync(folders.app, link);
  for (const [folder, engine, error] of [
    [link, null, /goes through a symbolic link/], [folders.app, { isConnected: () => false }, /reconnecting to herdr-core/],
  ]) {
    for (const runtime of ['claude', 'codex']) {
      const id = `child-${runtime}`;
      const old = app.tokens.issue(id);
      let ide = 0;
      app.hooks = { ide: () => { ide = world.locks().length; } };
      app.context.hcEngine = engine;
      const result = await app.handlers['open-terminal'](null, id, folder, true,
        { runtime, launch: { launchedBy: 'lead', squadId: 'sq', squadName: 'one' } });
      app.context.hcEngine = null;
      assert.match(result.error, error);
      assert.equal(ide, runtime === 'claude' ? 1 : 0);
      assert.deepEqual([world.files(), world.locks(), app.activeSessions.has(id)], [['lead.json'], [], false]);
      assert.equal(app.tokens.resolve(old), id, 'nothing was made, so nothing was replaced');
    }
  }
  app.hooks = {};

  // Waits that fail: the session starts, as it always did.
  for (const [hooks, logged] of [
    [{ envFiles: fail }, /environment files failed/], [{ ide: fail }, /Failed to start MCP server/],
    [{ ideFails: fail }, /Failed to start MCP server/], [{ graph: fail }, null],
  ]) {
    app.hooks = hooks;
    const id = `waited-${Object.keys(hooks)[0]}`;
    app.errors.length = 0;
    assert.equal(Object.keys(world.serversOf(await app.cli(id, { projectId: 'p1' }))).at(-1), 'switchboard_evolution', id);
    assert.equal(app.errors.length, logged ? 1 : 0, id);
    if (logged) assert.match(app.errors[0], logged);
    app.hooks = {};
    await app.exit(id);
    if (hooks.ide) bridge.shutdownMcpServer(id); // the test's own failure came after the server had started
    assert.deepEqual(traces(id), NOTHING, id);
  }
  // Even if the wait for the server fails.
  app.errors.length = 0;
  app.read('sessionControlReady = Promise.reject(new Error("broken"))');
  assert.equal(Object.keys(world.serversOf(await app.cli('waited'))).at(-1), 'switchboard_evolution');
  assert.equal(app.errors.length, 1);
  app.read('sessionControlReady = Promise.resolve()');
  assert.equal((await world.use(lead, 'list_projects')).length, 1, 'the session that runs was never touched');
});

inApp('when the token or the file cannot be made, the session starts without the tools, and keeps the graph', async (world) => {
  const { db, fs, folders, mcpDir, at } = world;
  const app = await world.start();
  const graphFile = at('user data', 'cbm', 'mcp-scout.json');
  const broken = (text = 'it broke') => { throw new Error(text); };

  /** Replace a function until `undo`. With `only`, just for that folder's files. */
  const replace = (owner, key, make) => {
    const real = owner[key];
    owner[key] = make(real);
    return () => { owner[key] = real; };
  };
  let tokens = []; // the ones made for the launch being tested
  const isOurs = file => typeof file === 'number' || String(file).startsWith(mcpDir);
  const fileStep = key => () => replace(fs, key, real => (...args) => {
    if (!isOurs(args[0])) return real(...args);
    if (key === 'closeSync') real(...args);
    return broken(`${key} failed`);
  });
  const failures = {
    'the settings': () => replace(app.context, 'effectiveSettings', () => () => broken()),
    'the address': () => replace(app.server, 'url', () => () => broken()),
    'the random bytes': () => replace(app.tokens, 'issue', () => () => broken()),
    'the database, before the token is stored': () => replace(db, 'setControlTokenHash',
      real => (id, hash) => (hash ? broken('database is locked') : real(id, hash))),
    'the database, after the token is stored': () => replace(db, 'setControlTokenHash', real => (id, hash) => {
      real(id, hash);
      if (hash) broken('database is locked');
    }),
    'the row, once the token is stored': () => replace(app.context, 'getMeta', real => (id) => {
      const row = real(id);
      return tokens.length ? broken(`no row for ${tokens}`) : row;
    }),
    'the options': () => replace(app.context, 'sessionMcpOptions', () => ({ token }) => broken(`no options for ${token}`)),
  };
  const claudeOnly = Object.fromEntries(
    ['mkdirSync', 'chmodSync', 'openSync', 'fchmodSync', 'writeFileSync', 'closeSync', 'renameSync'].map(key => [key, fileStep(key)]),
  );
  for (const runtime of ['claude', 'codex']) {
    for (const [what, breakIt] of Object.entries({ ...failures, ...(runtime === 'claude' && claudeOnly) })) {
      for (const graph of [false, true]) {
        for (const had of [false, true]) {
          const label = [runtime, what, graph ? 'graph' : 'no graph', had ? 'resumed with a token' : 'new'].join(', ');
          const id = label.replace(/\W+/g, '-');
          world.setGraph(graph);
          if (had) world.index(id, runtime);
          const old = had ? app.tokens.issue(id) : null;
          const options = { runtime, projectId: 'p1', isNew: !had, mcpEmulation: false };
          tokens = [];
          const spied = replace(app.tokens, 'issue', real => (sessionId) => { const token = real(sessionId); tokens.push(token); return token; });
          const undo = breakIt();
          const result = await app.open(id, options);
          undo();
          spied();
          const hasToken = what in claudeOnly || ['the row, once the token is stored', 'the options'].includes(what);
          assert.equal(tokens.length, hasToken ? 1 : 0, `${label}: it fails where it should`);
          assert.equal(result.ok, true, `${label}: ${result.error}`);
          const { env, labels } = app.started.at(-1);
          const cli = world.runCli(app.started.at(-1));
          assert.deepEqual(Object.keys(world.serversOf(cli)), graph ? ['codebase-memory-mcp'] : [], label);
          if (graph && runtime === 'claude') assert.equal(cli.args[cli.args.indexOf('--mcp-config') + 1], graphFile, label);
          assert.deepEqual([cli.token, world.tokenVars(env).length > 0, 'launchId' in labels && labels.launchId !== undefined], ['unset', false, false], label);
          assert.deepEqual(world.files(), [], label);
          const beforeToken = ['the settings', 'the address'].includes(what);
          assert.equal(world.hashOf(id) !== null, had && beforeToken, label);
          assert.equal(app.tokens.resolve(old), had && beforeToken ? id : null, label);
          assert.equal(app.errors.length, 1, `${label}: ${app.errors}`);
          assert.match(app.errors[0], /starts without Switchboard's tools/, label);
          for (const secret of [...tokens, old].filter(Boolean)) assert.equal(app.shown().includes(secret), false, label);
          app.errors.length = 0;
          await app.exit(id);
        }
      }
    }
  }

  // An id that cannot be a file name, which is nothing to Codex.
  world.setGraph(true);
  for (const id of ['a.b', '../escape', 'two words', 'à']) {
    const claude = await app.cli(id, { projectId: 'p1', mcpEmulation: false });
    assert.deepEqual(Object.keys(world.serversOf(claude)), ['codebase-memory-mcp'], id);
    assert.deepEqual([world.files(), world.hashOf(id), app.errors.length], [[], null, 1], id);
    app.errors.length = 0;
    await app.exit(id);
    const codex = await app.cli(id, { runtime: 'codex' });
    assert.equal((await world.use(codex, 'list_projects')).length, 1, id);
    await app.exit(id);
  }
  assert.equal(fs.readdirSync(at('user data')).filter(name => name.includes('escape')).length, 0);

  // When even the undoing fails, the session still starts.
  const undoAll = ['setControlTokenHash', 'clearControlTokenHash'].map(key => replace(db, key, () => () => broken('database is locked')));
  assert.equal((await app.open('unlucky', { folder: folders.other })).ok, true);
  for (const undo of undoAll) undo();
  assert.deepEqual([world.files(), world.hashOf('unlucky')], [[], null]);
  assert.ok(app.errors.length >= 1);
}, { limit: 100_000 });

// --- herdr-core ---

inApp('a start that fails later, in herdr-core, leaves nothing, and shows no token', async (world) => {
  const fails = { run: false, attach: null };
  const app = await world.start({
    engine: 'hc',
    onCall(msg, { fail }) {
      if (msg.method === 'terminal.run' && fails.run) { fail('spawn_failed', `cannot run ${JSON.stringify(msg.params)}`); return true; }
      if (msg.method === 'terminal.attach' && fails.attach) { fail(fails.attach, 'cannot attach'); return true; }
      return false;
    },
  });
  for (const runtime of ['claude', 'codex']) {
    for (const had of [false, true]) {
      const id = `${runtime}-${had ? 'resumed' : 'new'}`;
      if (had) world.index(id, runtime);
      const tokens = [...(had ? [app.tokens.issue(id)] : [])];
      const { issue } = app.tokens;
      app.tokens.issue = (sessionId) => { const token = issue(sessionId); tokens.push(token); return token; };
      fails.run = true;
      assert.equal((await app.open(id, { runtime, isNew: !had })).ok, true, 'the launch does not know yet');
      fails.run = false;
      app.tokens.issue = issue;
      await world.until(() => !app.activeSessions.has(id), 'it ends');
      assert.equal(tokens.length, had ? 2 : 1);
      assert.deepEqual([world.files(), world.hashOf(id), world.locks(), world.hashes()], [[], null, [], 0], id);
      for (const token of tokens) assert.equal(app.tokens.resolve(token), null, id);
      const said = app.events.filter(([channel]) => channel === 'terminal-data').flatMap(([, args]) => args).join('');
      assert.match(said, /could not start this terminal in herdr-core: cannot run/);
      for (const token of tokens) assert.equal(app.shown().includes(token), false, id);
      assert.ok(app.events.some(([channel, args]) => channel === 'process-exited' && args[0] === id));
    }
  }

  // It ended at once, or it runs where this app cannot reach it: then its file and its token stay.
  for (const [kind, stays] of [['not_found', false], ['busy', true]]) {
    for (const runtime of ['claude', 'codex']) {
      const id = `${runtime}-${kind}`;
      fails.attach = kind;
      await app.open(id, { runtime });
      fails.attach = null;
      await world.until(() => !app.activeSessions.has(id), 'it ends');
      assert.deepEqual(world.files().filter(name => name.startsWith(id)), stays && runtime === 'claude' ? [`${id}.json`] : [], id);
      assert.equal(world.hashOf(id) !== null, stays, id);
      assert.deepEqual(world.locks(), [], id);
    }
  }
});

inApp('a session that may still run in herdr-core keeps its file and its token, and has its tools again at the next start', async (world) => {
  const app = await world.start({ engine: 'hc' });
  const claude = await app.cli('claude');
  const codex = await app.cli('codex', { runtime: 'codex' });
  const before = [world.files(), world.hashOf('claude'), world.hashOf('codex')];
  // The connection is gone for good, as hc-engine.test.js shows with the real engine.
  for (const id of ['claude', 'codex']) app.ptyOf(id)._finish({ lost: true });
  assert.deepEqual([...app.activeSessions.keys()], []);
  assert.deepEqual([world.files(), world.hashOf('claude'), world.hashOf('codex')], before);
  assert.deepEqual(await world.use(claude, 'list_projects'), { error: 'This session is not open in Switchboard. Open it there to use these tools.' });
  await app.quit();

  // The app quits while herdr-core starts one: it may have started it.
  const held = [];
  const second = await world.start({ engine: 'hc', onCall: msg => msg.method === 'terminal.run' && held.push(msg) > 0 });
  for (const cli of [claude, codex]) assert.equal((await world.use(cli, 'list_projects')).length, 1);
  const opening = second.handlers['open-terminal']({ sender: null }, 'starting', world.folders.app, true, {});
  await world.until(() => held.length === 1, 'the request is sent');
  assert.equal((await opening).ok, true);
  await second.quit();
  assert.ok(world.files().includes('starting.json'));
  world.terminals.push({ address: 'late', state: 'live', labels: held[0].params.labels, pid: 7, cols: 80, rows: 24 });

  const third = await world.start({ engine: 'hc' });
  assert.deepEqual([...third.activeSessions.keys()].sort(), ['claude', 'codex', 'starting']);
  const starting = world.runCli({ file: held[0].params.argv[0], args: held[0].params.argv.slice(1), ...held[0].params });
  for (const cli of [claude, codex, starting]) assert.equal((await world.use(cli, 'list_projects')).length, 1);
  for (const id of ['claude', 'codex', 'starting']) await third.exit(id);
  assert.deepEqual([world.files(), world.hashes()], [[], 0]);
});

// --- A file, from the launch to the end of its process ---

inApp('a file keeps its name and its token while its session changes id, over restarts of the app', async (world) => {
  let app = await world.start({ engine: 'hc' });
  const claude = await app.cli('one');
  const codex = await app.cli('temporary', { runtime: 'codex' });
  const file = claude.args[claude.args.indexOf('--mcp-config') + 1];
  assert.equal(file, world.path.join(world.mcpDir, 'one.json'));
  const content = world.fs.readFileSync(file, 'utf8');
  const { address } = app.ptyOf('one');
  const labels = () => world.terminals.find(terminal => terminal.address === address).labels;
  const callsAs = async (cli) => {
    const [own] = await world.use(cli, 'list_sessions');
    return own.sessionId;
  };
  const check = async (id, label) => {
    assert.deepEqual([world.files(), world.fs.readFileSync(file, 'utf8')], [['one.json'], content], label);
    assert.deepEqual([labels().sid, labels().launchId], [id, 'one'], label);
    assert.deepEqual([await callsAs(claude), world.hashes()], [id, 2], label);
    assert.deepEqual(app.errors, [], label);
  };
  await check('one', 'started');
  app.changeId('one', 'two');
  await world.until(() => labels().sid === 'two', 'the label changes');
  await check('two', 'after one change');
  for (const [from, to, how] of [['two', 'three', world.acceptPlan], ['three', 'four', world.branch]]) {
    await app.quit();
    app = await world.start({ engine: 'hc' });
    await check(from, `${from}, after a restart`);
    app.changeId(from, to, how);
    await world.until(() => labels().sid === to, 'the label changes');
    await check(to, `${to}, changed after a restart`);
  }
  await app.crash();
  app = await world.start({ engine: 'hc' });
  await check('four', 'after a crash');

  // Codex's real id, which it gets late, also after a restart.
  assert.equal(await callsAs(codex), 'temporary');
  const session = app.sessionOf('temporary');
  assert.ok(session.pendingLaunch);
  const { getHarness } = app.context;
  app.context.getHarness = id => ({ ...getHarness(id), readLaunchSignals: () => ({ sessionId: 'real' }), matchesLaunch: () => true });
  app.read("resolvePendingLaunches(['rollout'], 'codex')");
  app.context.getHarness = getHarness;
  assert.equal(await callsAs(codex), 'real');

  await app.exit('four');
  assert.deepEqual([world.files(), world.hashes()], [[], 1]);
  assert.equal(await world.ask(codex, 'ping').then(result => typeof result), 'object');
  await app.exit('real');
  assert.deepEqual([world.files(), world.hashes()], [[], 0]);
});

inApp("a fork that an older build started, and any session without the new label, keeps its file's name out of the way", async (world) => {
  const { fs, path, folders, terminals } = world;
  const labels = { app: 'switchboard', kind: 'cli', runtime: 'claude', projectPath: folders.app };
  terminals.push({ address: 'old1', state: 'live', cwd: folders.app, labels: { ...labels, sid: 'older' } });
  terminals.push({ address: 'old2', state: 'live', cwd: folders.app, labels: { ...labels, sid: 'waiting', forkFrom: 'source', pendingSpawnedAt: '1000' } });
  fs.mkdirSync(world.mcpDir);
  for (const name of ['older.json', 'older.settings.json', 'waiting.json', 'gone.json']) fs.writeFileSync(path.join(world.mcpDir, name), '{}');
  const app = await world.start({ engine: 'hc' });
  assert.deepEqual(world.files(), ['older.json', 'older.settings.json', 'waiting.json']);
  app.look(world.branch('found', 'source'));
  assert.deepEqual([...app.activeSessions.keys()].sort(), ['found', 'older']);
  await world.until(() => terminals.find(terminal => terminal.address === 'old2').labels.sid === 'found', 'the label changes');
  assert.ok(terminals.every(terminal => !('launchId' in terminal.labels)), 'no label is added to them');
  await app.exit('found');
  await app.exit('older');
  assert.deepEqual(world.files(), ['older.json', 'older.settings.json', 'waiting.json'], 'they are not those sessions\' own');
  assert.deepEqual(app.errors, []);
});

for (const engine of ['inside', 'hc']) {
  inApp(`a session opened under an id that a running one left has its own file and token (${engine})`, (async (world) => {
    const engine = 'ENGINE';
    for (const first of ['the old one', 'the new one']) {
      for (const restart of engine === 'hc' ? [false, true] : [false]) {
        const id = `${first}-${restart}`.replace(/\W+/g, '-');
        const label = `${first} ends first${restart ? ', after a restart' : ''}`;
        let app = await world.start({ engine });
        const old = await app.cli(id);
        const oldFile = old.args[old.args.indexOf('--mcp-config') + 1];
        app.changeId(id, `${id}-branch`);
        const content = world.fs.readFileSync(oldFile, 'utf8');
        world.index(id);
        // One that does not start takes nothing from the old one.
        app.hooks = { spawn() { throw new Error('it broke'); } };
        assert.equal((await app.open(id, { isNew: false })).ok, false);
        app.hooks = {};
        assert.deepEqual([world.fs.readFileSync(oldFile, 'utf8'), world.files().length, world.hashes()], [content, 1, 1], label);
        assert.equal((await world.use(old, 'list_sessions'))[0].sessionId, `${id}-branch`, label);

        const renewed = await app.cli(id, { isNew: false });
        const newFile = renewed.args[renewed.args.indexOf('--mcp-config') + 1];
        assert.notEqual(newFile, oldFile, label);
        assert.equal(world.fs.readFileSync(oldFile, 'utf8'), content, `${label}: the old one's file is as it was`);
        assert.deepEqual(world.files(), [oldFile, newFile].map(file => world.path.basename(file)).sort());
        if (engine === 'hc') await world.until(() => world.terminals.some(({ labels }) => labels.sid === `${id}-branch`), 'the label changes');
        if (restart) {
          await app.quit();
          app = await world.start({ engine });
        }
        const callsAs = async cli => (await world.use(cli, 'list_sessions'))[0]?.sessionId;
        assert.deepEqual([await callsAs(old), await callsAs(renewed)], [`${id}-branch`, id], label);

        const [ends, stays, endsFile, staysFile] = first === 'the old one'
          ? [`${id}-branch`, renewed, oldFile, newFile] : [id, old, newFile, oldFile];
        await app.exit(ends);
        assert.deepEqual([world.fs.existsSync(endsFile), world.fs.existsSync(staysFile), world.hashes()], [false, true, 1], label);
        assert.equal(await callsAs(stays), first === 'the old one' ? id : `${id}-branch`, label);
        assert.deepEqual(app.errors, [], label);
        const rest = [...world.terminals];
        for (const { address } of rest) await app.endTerminal(address);
        await app.crash();
        world.fs.rmSync(world.mcpDir, { recursive: true });
        world.db.clearControlTokenHashes();
      }
    }
  }).toString().replace('ENGINE', engine));
}

inApp('an exit that comes after the same session was started again takes nothing from the new one', async (world) => {
  const app = await world.start();
  for (const runtime of ['claude', 'codex']) {
    const old = await app.cli(runtime, { runtime });
    world.index(runtime, runtime);
    const oldPty = app.ptyOf(runtime);
    // Closing the last window stops its terminals and forgets them at once.
    app.closeWindow();
    assert.deepEqual([oldPty.kills, app.activeSessions.size], [1, 0]);
    app.reopenWindow();
    const renewed = await app.cli(runtime, { isNew: false });
    const newPty = app.ptyOf(runtime);
    const { tools } = app.sessionOf(runtime);
    assert.equal((await world.use(renewed, 'list_projects')).length, 1);
    const before = world.serversOf(renewed);

    oldPty.exit({ exitCode: 0, signal: 1 });
    oldPty.exit({ exitCode: 0, signal: 1 });
    assert.deepEqual(world.serversOf(renewed), before, runtime);
    assert.equal((await world.use(renewed, 'list_projects')).length, 1, runtime);
    assert.equal(world.hashOf(runtime), tools.tokenHash, runtime);
    assert.equal(world.files().length, runtime === 'claude' ? 1 : 0, "the old one's file is gone");
    if (runtime === 'codex') assert.equal(await world.ask(old, 'tools/list'), 401);

    newPty.exit();
    assert.deepEqual([world.files(), world.hashes(), app.activeSessions.size], [[], 0, 0], runtime);

    // Right after a normal exit, its name is free.
    for (let i = 0; i < 2; i += 1) {
      const again = await app.cli(runtime, { isNew: false });
      assert.equal((await world.use(again, 'list_projects')).length, 1);
      assert.deepEqual([world.files(), world.hashes()], [runtime === 'claude' ? ['claude.json'] : [], 1]);
      await app.exit(runtime);
      assert.deepEqual([world.files(), world.hashes()], [[], 0]);
    }
  }
  assert.deepEqual(app.errors, []);
});

inApp('two processes of one session have their own files, and the last token is the one that works', async (world) => {
  // Two launches at the same time start only one (session-launch-once.test.js). The last window
  // closes, and the same session starts again while its old process is still there.
  const app = await world.start();
  await app.open('twice');
  app.closeWindow();
  app.reopenWindow();
  await app.open('twice');
  const clis = app.started.map(world.runCli);
  const tokens = clis.map(cli => world.serversOf(cli).switchboard_evolution.headers.Authorization);
  assert.equal(new Set(tokens).size, 2);
  assert.equal(world.files().length, 2);
  assert.equal(await world.ask(clis[0], 'tools/list'), 401);
  assert.equal((await world.ask(clis[1], 'tools/list')).tools.length, 6);
});

inApp('however a session ends, its file and its token go with it', async (world) => {
  for (const engine of ['inside', 'hc']) {
    let app = await world.start({ engine });
    const ends = {
      'by itself': id => app.exit(id),
      'with Stop': async (id) => {
        assert.deepEqual(world.plain(app.handlers['stop-session'](null, id)), { ok: true });
        if (engine === 'inside') app.ptyOf(id).exit({ exitCode: 0, signal: 1 });
        await world.until(() => !app.activeSessions.has(id), 'it stops');
        if (engine === 'hc') world.terminals.length = 0;
      },
      'after a change of id': async (id) => {
        app.changeId(id, `${id}-new`);
        await app.exit(`${id}-new`);
      },
      'while its new id is not known yet': async (id) => {
        world.branch(`${id}-unseen`, id);
        await app.exit(id);
      },
      ...(engine === 'hc' && {
        'after it was picked up': async (id) => {
          await app.quit();
          app = await world.start({ engine });
          assert.equal((await world.use(clis.get(id), 'list_projects')).length, 1);
          await app.exit(id);
        },
        'after it was picked up and changed id': async (id) => {
          await app.quit();
          app = await world.start({ engine });
          app.changeId(id, `${id}-new`);
          await app.exit(`${id}-new`);
        },
        'while the app was closed': async (id) => {
          await app.quit();
          world.terminals.length = 0;
          assert.deepEqual(world.files(), [`${id}.json`]);
          app = await world.start({ engine });
          world.db.clearControlTokenHash(world.hashOf(id)); // nothing can use it, and the next launch replaces it
        },
        'when herdr-core says it is gone': async (id) => {
          world.terminals.length = 0;
          app.ptyOf(id)._finish({});
          assert.equal(app.activeSessions.size, 0);
        },
      }),
      ...(engine === 'inside' && {
        'with the last window': async (id) => {
          const terminal = app.ptyOf(id);
          app.closeWindow();
          terminal.exit({ exitCode: 0, signal: 1 });
          app.reopenWindow();
        },
        'with the app': async (id) => {
          const terminal = app.ptyOf(id);
          await app.quit();
          assert.equal(terminal.kills, 1);
          assert.deepEqual([world.files(), world.hashOf(id)], [[], null], 'without waiting for its exit');
          // Its exit may come when the database is closed.
          const { clearControlTokenHash } = world.db;
          world.db.clearControlTokenHash = () => { throw new TypeError('The database connection is not open'); };
          terminal.exit({ exitCode: 0, signal: 1 });
          world.db.clearControlTokenHash = clearControlTokenHash;
          assert.deepEqual(app.errors, []);
          app = await world.start({ engine });
        },
      }),
    };
    const clis = new Map();
    for (const [how, end] of Object.entries(ends)) {
      const id = `${engine}-${how}`.replace(/\W+/g, '-');
      clis.set(id, await app.cli(id));
      assert.deepEqual([world.files(), world.hashes()], [[`${id}.json`], 1], `${engine}, ${how}`);
      await end(id);
      assert.deepEqual([world.files(), world.hashes(), app.errors], [[], 0, []], `${engine}, ${how}`);
      assert.throws(() => world.serversOf(clis.get(id)), { code: 'ENOENT' }, 'its file is gone');
    }
    await app.crash();
  }
});

inApp('a file or a token that cannot be removed does not keep a session from ending', async (world) => {
  const app = await world.start();
  const { fs, db, mcpDir } = world;
  await app.open('claude');
  const { unlinkSync } = fs;
  const { clearControlTokenHash } = db;
  fs.unlinkSync = (file, ...rest) => {
    if (String(file).startsWith(mcpDir)) throw new Error('not allowed');
    return unlinkSync(file, ...rest);
  };
  db.clearControlTokenHash = () => { throw new Error('database is locked'); };
  await app.exit('claude');
  fs.unlinkSync = unlinkSync;
  db.clearControlTokenHash = clearControlTokenHash;
  assert.equal(app.activeSessions.size, 0);
  assert.ok(app.events.some(([channel, args]) => channel === 'process-exited' && args[0] === 'claude'));
  assert.equal(app.errors.length, 2);
  // The next launch has another file: this one's could be in use, for all the app knows.
  world.index('claude');
  const cli = await app.cli('claude', { isNew: false });
  assert.equal((await world.use(cli, 'list_projects')).length, 1);
  await app.exit('claude');
  assert.deepEqual(world.files(), ['claude.json']);
});

inApp('what was stopped with the last window is cleaned up by the quit, whenever its exit comes', async (world) => {
  const { db } = world;
  const kinds = [{}, { runtime: 'codex' }, { mcpEmulation: false }];
  const left = () => [world.files(), world.hashes(), world.locks()];
  for (const platform of ['darwin', 'linux', 'win32']) {
    for (const count of [1, 3]) {
      for (const when of ['before the quit', 'during the quit', 'after the quit', 'never']) {
        // Without herdr-core, no later start would remove what stays.
        for (const round of [1, 2, 3]) {
          const label = `${platform}, ${count}, its exit ${when}, round ${round}`;
          const app = await world.start({ engine: 'missing', platform });
          const ids = Array.from({ length: count }, (_, i) => `s${i}`);
          for (const [i, id] of ids.entries()) assert.equal((await app.open(id, kinds[i])).ok, true, label);
          const tokens = ids.map((id, i) => app.started[i].env[world.tokenVars(app.started[i].env)[0]] ?? world.fileToken(`${id}.json`));
          assert.deepEqual(tokens.map(token => app.tokens.resolve(token)), ids, label);
          const ptys = ids.map(id => app.ptyOf(id));
          const exit = () => { for (const pty of ptys) pty.exit({ exitCode: 0, signal: 1 }); };

          if (when === 'during the quit') app.hooks = { quitting: exit };
          app.closeLastWindow(when === 'before the quit' ? exit : undefined);
          assert.deepEqual(ptys.map(pty => pty.kills), ids.map(() => 1), label);
          assert.equal(app.quits, platform === 'darwin' ? 0 : 1, label);
          // On macOS the app stays. The user quits it, or an update closes the window and then quits.
          if (platform === 'darwin') app.beginQuit();
          assert.deepEqual(left(), [[], 0, []], label);
          assert.deepEqual(tokens.map(token => app.tokens.resolve(token)), ids.map(() => null), label);

          // By now the database is closed, and another program may have put a file there.
          if (when === 'after the quit') {
            const { clearControlTokenHash } = db;
            let clears = 0;
            db.clearControlTokenHash = () => { clears += 1; throw new TypeError('The database connection is not open'); };
            world.fs.writeFileSync(world.path.join(world.mcpDir, 's0.json'), 'a newer one');
            exit();
            db.clearControlTokenHash = clearControlTokenHash;
            assert.deepEqual([clears, world.files()], [0, ['s0.json']], `${label}: nothing is cleaned up twice`);
            world.fs.rmSync(world.path.join(world.mcpDir, 's0.json'));
          }
          assert.deepEqual(app.errors, [], label);
          await app.crash();
          assert.deepEqual(left(), [[], 0, []], label);
        }
      }
    }
  }
});

inApp('a session started again before its first exit, and then a quit: both are cleaned up, each once', async (world) => {
  const { db, fs, path, mcpDir } = world;
  for (const runtime of ['claude', 'codex']) {
    const id = `one-${runtime}`; // the index keeps the CLI of each
    for (const when of ['before the quit', 'during the quit', 'after the quit', 'never']) {
      for (const closedAgain of [false, true]) {
        const label = [runtime, when, closedAgain ? 'the window closed again' : 'the window open'].join(', ');
        const app = await world.start({ engine: 'missing', platform: 'darwin' });
        const first = await app.cli(id, { runtime });
        const firstPty = app.ptyOf(id);
        const waiting = () => app.read('stoppedSessions.size');
        app.activeSessions.set('ended', { exited: true, pty: {} });
        app.closeLastWindow();
        assert.deepEqual([waiting(), app.activeSessions.size], [1, 0], `${label}: the one whose exit is still to come`);
        app.reopenWindow();
        world.index(id, runtime);
        const again = await app.cli(id, { isNew: false });
        const againPty = app.ptyOf(id);
        assert.equal(await world.ask(first, 'tools/list'), 401, label);
        assert.equal((await world.use(again, 'list_projects')).length, 1, label);
        assert.equal(world.files().length, runtime === 'claude' ? 2 : 0, label);

        const exit = () => firstPty.exit({ exitCode: 0, signal: 1 });
        if (when === 'before the quit') {
          exit();
          assert.equal(waiting(), 0, label);
          // The exit is the first one's: the other still works.
          assert.equal((await world.use(again, 'list_projects')).length, 1, label);
          assert.deepEqual([world.files().length, world.hashes()], [runtime === 'claude' ? 1 : 0, 1], label);
        }
        if (when === 'during the quit') app.hooks = { quitting: exit };
        if (closedAgain) app.closeLastWindow();
        app.beginQuit();
        assert.deepEqual([world.files(), world.hashes(), world.locks(), waiting()], [[], 0, [], 0], label);

        // Later exits find nothing to do, also where another process has their names and tokens by now.
        if (runtime === 'claude') for (const name of [`${id}.json`, 'other.json']) fs.writeFileSync(path.join(mcpDir, name), name);
        db.setControlTokenHash(id, 'a newer one');
        if (when === 'after the quit') exit();
        againPty.exit({ exitCode: 0, signal: 1 });
        assert.deepEqual([world.files(), world.hashOf(id)], [runtime === 'claude' ? [`${id}.json`, 'other.json'] : [], 'a newer one'], label);
        db.setControlTokenHash(id, null);
        fs.rmSync(mcpDir, { recursive: true, force: true });
        assert.deepEqual(app.errors, [], label);
        await app.crash();
      }
    }
  }
});

// --- Whose token an exit clears, after a restart ---

inApp('of several kept processes of one session, the exit of one clears only its own token', async (world) => {
  const { terminals } = world;
  const sha256 = text => require('node:crypto').createHash('sha256').update(text).digest('hex');
  const hashIn = cli => sha256(cli.token === 'unset' ? world.serversOf(cli).switchboard_evolution.headers.Authorization.slice('Bearer '.length) : cli.token);
  for (const runtime of ['claude', 'codex']) {
    for (const first of ['the older one', 'the newer one']) {
      const id = `${runtime}-${first}`.replace(/\W+/g, '-');
      const label = `${runtime}, ${first} is picked up`;
      // The first start runs where it cannot be attached, so the session is started again.
      let failAttach = true;
      let app = await world.start({
        engine: 'hc', onCall: (msg, { fail }) => { if (msg.method !== 'terminal.attach' || !failAttach) return false; fail('busy', 'later'); return true; },
      });
      await app.open(id, { runtime });
      await world.until(() => !app.activeSessions.has(id), `${label}: it is lost`);
      const older = world.runCli(app.started.at(-1));
      failAttach = false;
      const newer = await app.cli(id, { runtime });
      const [olderTerminal, newerTerminal] = terminals;
      assert.deepEqual(terminals.map(({ labels }) => labels.sid), [id, id], label);
      assert.notEqual(hashIn(older), hashIn(newer), label);
      assert.equal(world.hashOf(id), hashIn(newer), label);
      const fileCount = () => world.files().length * (runtime === 'claude' ? 1 : 0) + (runtime === 'codex' ? terminals.length : 0);
      assert.equal(fileCount(), 2, label);

      const restart = async () => { await app.quit(); app = await world.start({ engine: 'hc' }); };
      if (first === 'the newer one') terminals.reverse();
      await restart();
      assert.deepEqual([[...app.activeSessions.keys()], app.ptyOf(id).address], [[id], terminals[0].address], label);
      assert.equal((await world.use(newer, 'list_projects')).length, 1, label);
      assert.equal(await world.ask(older, 'tools/list'), 401, `${label}: its token was replaced`);

      if (first === 'the older one') {
        await app.endTerminal(olderTerminal.address);
        assert.deepEqual((await world.ask(newer, 'tools/list')).tools?.length, 6, `${label}: the newer one's token still works`);
        assert.equal(world.hashOf(id), hashIn(newer), label);
        assert.equal(fileCount(), 1, label);
        await restart();
        assert.equal((await world.use(newer, 'list_projects')).length, 1, `${label}: it is picked up now`);
        await app.endTerminal(newerTerminal.address);
      } else {
        await app.endTerminal(newerTerminal.address);
        assert.deepEqual([world.hashOf(id), fileCount()], [null, 1], label);
        // The row has another process's token by now: not the older one's.
        const token = app.tokens.issue(id);
        await restart();
        assert.equal(app.ptyOf(id).address, olderTerminal.address, label);
        await app.endTerminal(olderTerminal.address);
        assert.equal(app.tokens.resolve(token), id, label);
        world.db.setControlTokenHash(id, null);
      }
      assert.deepEqual([world.files(), world.hashes(), app.errors], [[], 0, []], label);
      await app.crash();
      terminals.length = 0;
    }
  }
});

inApp('the hash of its token is in a label from the start, and stays there when the id changes, also before a restart', async (world) => {
  const { terminals } = world;
  const sha256 = text => require('node:crypto').createHash('sha256').update(text).digest('hex');
  for (const runtime of ['claude', 'codex']) {
    for (const changes of ['before the restart', 'after the restart', 'before and after']) {
      const label = `${runtime}, ${changes}`;
      const id = label.replace(/\W+/g, '-');
      let app = await world.start({ engine: 'hc' });
      const cli = await app.cli(id, { runtime });
      const token = runtime === 'codex' ? cli.token : world.fileToken(`${id}.json`);
      const hash = sha256(token);
      // In the very request that starts it.
      const run = app.core.calls.find(call => call.method === 'terminal.run').params;
      assert.deepEqual([run.labels.tokenHash, world.hashOf(id), app.sessionOf(id).tools.tokenHash], [hash, hash, hash], label);
      assert.equal(JSON.stringify(run.labels).includes(token), false, label);

      // A Codex session gets a new id once. Then only Claude's change.
      let current = id;
      let step = 0;
      const change = async () => {
        step += 1;
        const next = runtime === 'claude' ? `${id}-${step}` : `0000000${step}-0000-4000-8000-${String(id.length).padStart(12, '0')}`;
        if (runtime === 'claude') {
          app.changeId(current, next);
        } else if (step === 1) {
          const file = world.at(`rollout-2025-01-01T00-00-00-${next}.jsonl`);
          const payload = { id: next, originator: app.sessionOf(current).pendingLaunch.tag, cwd: world.folders.app, timestamp: new Date().toISOString() };
          world.fs.writeFileSync(file, `${JSON.stringify({ type: 'session_meta', payload })}\n`);
          app.context.resolvePendingLaunches([file], 'codex');
          assert.ok(app.activeSessions.has(next), label);
        } else {
          return;
        }
        current = next;
        await world.until(() => terminals[0].labels.sid === current, `${label}: the label changes`);
        assert.equal(terminals[0].labels.tokenHash, hash, label);
      };
      if (changes !== 'after the restart') await change();
      await app.quit();
      app = await world.start({ engine: 'hc' });
      assert.equal(app.sessionOf(current).tools.tokenHash, hash, label);
      if (changes !== 'before the restart') await change();
      assert.equal((await world.use(cli, 'list_sessions'))[0].sessionId, current, label);
      assert.equal(world.hashOf(current), hash, label);
      // Other sessions, also one under its first id, keep theirs.
      const other = app.tokens.issue(id === current ? 'other' : id);
      await app.endTerminal(terminals[0].address);
      assert.deepEqual([world.hashOf(current), app.tokens.resolve(other), world.files(), app.errors], [null, id === current ? 'other' : id, [], []], label);
      world.db.clearControlTokenHashes();
      await app.crash();
    }
  }
});

inApp('without the label, or with one that is not a hash, the exit of a kept session clears no token', async (world) => {
  const { terminals, folders, db } = world;
  const hash = 'a1'.repeat(32);
  const labels = [undefined, null, '', 'a1', hash.slice(1), `${hash}0`, hash.toUpperCase(), ` ${hash}`, `${hash}\n`, hash.replace('a', 'g'), '%', 7, true, {}, [hash]];
  for (const [i, tokenHash] of labels.entries()) {
    const what = JSON.stringify(tokenHash) ?? 'no label';
    const id = `kept-${i}`;
    terminals.push({ address: 't1', state: 'live', cwd: folders.app, labels: world.plain({
      app: 'switchboard', kind: 'cli', runtime: 'claude', projectPath: folders.app, sid: id, launchId: id, tokenHash,
    }) });
    db.setControlTokenHash(id, hash);
    db.setControlTokenHash('other', 'b2'.repeat(32));
    const app = await world.start({ engine: 'hc' });
    assert.deepEqual(world.plain(app.sessionOf(id).tools), { launchId: id, tokenHash: null }, what);
    await app.endTerminal('t1');
    assert.deepEqual([world.hashOf(id), world.hashOf('other')], [hash, 'b2'.repeat(32)], what);
    assert.deepEqual(app.errors, [], what);
    await app.crash();
    db.clearControlTokenHashes();
  }
  // With the right label it does, whatever the row of its id says.
  terminals.push({ address: 't1', state: 'live', cwd: folders.app, labels: {
    app: 'switchboard', kind: 'cli', runtime: 'claude', projectPath: folders.app, sid: 'kept', tokenHash: hash,
  } });
  db.setControlTokenHash('kept', 'b2'.repeat(32));
  db.setControlTokenHash('elsewhere', hash);
  const app = await world.start({ engine: 'hc' });
  await app.endTerminal('t1');
  assert.deepEqual([world.hashOf('kept'), world.hashOf('elsewhere')], ['b2'.repeat(32), null]);
});

inApp('the hash of a token leaves the main process only in its label, whatever herdr-core says', async (world) => {
  const { terminals } = world;
  // As if herdr-core quoted the whole request, or every record it has, in its errors.
  let fails = null;
  const onCall = (msg, { core }) => {
    if (msg.method !== fails) return false;
    const said = { request: msg.params, records: terminals };
    core.toEngine.write(world.frame({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: `refused: ${JSON.stringify(said)}`, data: { kind: 'broken', said } } }));
    return true;
  };
  const hashes = new Set();
  const check = (app, what) => {
    const shared = app.shared();
    for (const hash of hashes) assert.equal(shared.includes(hash), false, what);
    for (const recorded of app.core.calls) {
      const call = structuredClone(recorded); // the fake core keeps these very labels
      if (call.method === 'terminal.run') delete call.params.labels.tokenHash;
      for (const hash of hashes) assert.equal(JSON.stringify(call).includes(hash), false, `${what}: ${call.method}`);
    }
    return shared;
  };

  let app = await world.start({ engine: 'hc', onCall });
  const results = [];
  for (const runtime of ['claude', 'codex']) {
    const cli = await app.cli(`kept-${runtime}`, { runtime, projectId: 'p1' });
    hashes.add(world.hashOf(`kept-${runtime}`));
    for (const tool of ['list_projects', 'list_sessions']) results.push(await world.use(cli, tool));
    results.push(await world.ask(cli, 'tools/list'));
  }
  await app.open('kept-claude', { isNew: false });
  app.changeId('kept-claude', 'branched');
  assert.equal(hashes.size, 2);
  for (const hash of hashes) assert.equal(JSON.stringify(results).includes(hash), false);
  const shared = check(app, 'working sessions');
  assert.ok(shared.includes('branched') && shared.includes('mcp_servers.switchboard_evolution.url'), 'the search sees what it should');

  fails = 'terminal.run';
  const { issue } = app.tokens;
  app.tokens.issue = (id) => { const token = issue(id); hashes.add(world.hashOf(id)); return token; };
  for (const runtime of ['claude', 'codex']) {
    await app.open(`failed-${runtime}`, { runtime });
    await world.until(() => !app.activeSessions.has(`failed-${runtime}`), 'it fails');
  }
  assert.equal(hashes.size, 4);
  const said = check(app, 'failed starts');
  assert.ok(said.includes('could not start this terminal in herdr-core: refused: ') && said.includes('"tokenHash":"[hash]"'), 'the rest is said as it was');
  await app.quit();

  // Not picked up, or not even listed: both are logged.
  for (const [method, logged] of [['terminal.attach', /could not pick up/], ['terminal.list', /could not list kept sessions/]]) {
    fails = method;
    app = await world.start({ engine: 'hc', onCall });
    check(app, method);
    assert.ok(app.errors.length > 0 && app.errors.every(text => logged.test(text) && text.includes('diagnostic withheld')), app.errors.join('\n').slice(0, 500));
    assert.deepEqual([...app.activeSessions.keys()], []);
    app.errors.length = 0;
    await app.crash();
  }
  fails = null;
  app = await world.start({ engine: 'hc', onCall });
  check(app, 'picked up');
  assert.deepEqual([...app.activeSessions.keys()].sort(), ['branched', 'kept-codex']);
});

// --- The clean-up at the start ---

inApp('at the start, only the files of processes that are gone are removed', async (world) => {
  const { fs, path, folders, terminals, mcpDir } = world;
  const cli = { app: 'switchboard', kind: 'cli', runtime: 'claude', projectPath: folders.app };
  const record = (address, labels) => ({ address, state: 'live', cwd: folders.app, labels: { ...cli, ...labels } });
  const others = ['forbid.txt', 'notes', 'b.json.bak', 'two words.json'];
  const sessionFiles = ['gone.json', 'gone.settings.json', 'gone.0f3c.json', 'kept.json', 'kept.0f3c.json', 'launch.json', 'current.json', 'failed.json', 'failed-launch.json'];
  const prepare = () => {
    fs.rmSync(mcpDir, { recursive: true, force: true });
    fs.mkdirSync(mcpDir);
    for (const name of [...sessionFiles, ...others]) fs.writeFileSync(path.join(mcpDir, name), name);
    fs.symlinkSync(path.join(mcpDir, 'notes'), path.join(mcpDir, 'linked.json'));
  };
  const all = [...sessionFiles, ...others, 'linked.json'].sort();
  const kept = all.filter(name => !name.startsWith('gone') && name !== 'linked.json');

  terminals.push(
    record('t1', { sid: 'kept', launchId: 'kept' }), // also as an older build left it, with only its sid
    record('t2', { sid: 'current', launchId: 'launch' }),
    record('t3', { sid: 'failed', launchId: 'failed-launch' }),
    record('t4', { sid: 'kept' }), // not picked up: there is one with this id
    record('t5', { sid: 'terminal', kind: 'terminal', runtime: undefined }),
  );
  const failAttach = (msg, { fail }) => {
    if (msg.method !== 'terminal.attach' || msg.params.terminal !== 't3') return false;
    fail('busy', 'cannot attach');
    return true;
  };
  prepare();
  let app = await world.start({ engine: 'hc', onCall: failAttach });
  assert.deepEqual([...app.activeSessions.keys()].sort(), ['current', 'kept', 'terminal']);
  assert.deepEqual(world.files(), kept);
  assert.equal(fs.readFileSync(path.join(mcpDir, 'notes'), 'utf8'), 'notes');
  assert.equal(app.errors.length, 1, 'the one that could not be picked up');
  await app.crash();

  // Records whose labels are not all there, as herdr-core lists them.
  const withLabels = labels => record('t9', labels);
  const list = async (records) => {
    prepare();
    terminals.splice(0, terminals.length);
    app = await world.start({
      engine: 'hc',
      onCall(msg, { core }) {
        if (msg.method !== 'terminal.list') return false;
        world.reply(core, msg, { terminals: records });
        return true;
      },
    });
    const left = world.files();
    await app.crash();
    return left;
  };
  const known = [record('t1', { sid: 'kept', launchId: 'kept' }), record('t2', { sid: 'current', launchId: 'launch' })];
  const failedOne = { sid: 'failed', launchId: 'failed-launch' };
  assert.deepEqual(await list([...known, withLabels({ ...failedOne, runtime: 7, kind: {}, projectPath: [] })]), kept, 'its ids can be read');
  for (const sid of [undefined, '', 7]) {
    assert.deepEqual(await list([...known, withLabels({ sid, launchId: 'failed-launch' })]),
      kept.filter(name => name !== 'failed.json'), 'the id its files have can be read');
  }
  assert.deepEqual(await list([]), [...others].sort(), 'herdr-core runs nothing');
  const nothingKnown = {
    'no labels': { address: 't9', state: 'live' },
    'labels that are not there': { address: 't9', state: 'live', labels: null },
    'empty labels': { address: 't9', state: 'live', labels: {} },
    'an empty id': withLabels({ sid: '' }),
    'an id that is not text': withLabels({ sid: 7 }),
    'a launch id that is not text': withLabels({ sid: 'failed', launchId: 7 }),
    'an empty launch id': withLabels({ sid: 'failed', launchId: '' }),
    'no record': null,
    'a record that is not one': 'live',
  };
  for (const [what, one] of Object.entries(nothingKnown)) {
    for (const records of [[one], [...known, one], [one, ...known]]) assert.deepEqual(await list(records), all, what);
  }

  // What cannot come from herdr-core as it is, and what is open in this run.
  const clean = async (records, open = []) => {
    prepare();
    app = await world.start({ engine: 'missing' });
    app.context.records = records;
    app.read('keptSessionIds = recordedIds(records)');
    for (const [id, session] of open) app.activeSessions.set(id, session);
    app.read('removeEndedMcpFiles()');
    const left = world.files();
    await app.crash();
    return left;
  };
  const unreadable = (labels, name) => ({
    ...record('t9'), labels: Object.defineProperty({ ...labels }, name, { get() { throw new Error(`${name} cannot be read`); } }),
  });
  assert.deepEqual(await clean([...known, unreadable({ launchId: 'failed-launch' }, 'sid')]), kept.filter(name => name !== 'failed.json'));
  assert.deepEqual(await clean([...known, unreadable({ sid: 'failed' }, 'launchId')]), all);
  assert.deepEqual(await clean([...known, { get labels() { throw new Error('no labels'); } }]), all);
  for (const [id, session] of [['kept', {}], ['x', { realSessionId: 'kept' }], ['x', { tools: { launchId: 'kept' } }]]) {
    assert.deepEqual(await clean([], [[id, session]]), [...others, 'kept.json', 'kept.0f3c.json'].sort(), JSON.stringify([id, session]));
  }
});

inApp('a file goes only when herdr-core says that its program has ended, in words that are known', async (world) => {
  const { fs, path, folders, terminals, mcpDir } = world;
  const FILES = ['current.json', 'gone.json', 'launch.json', 'launch.x.json', 'other.json'];
  const start = async (options) => {
    fs.rmSync(mcpDir, { recursive: true, force: true });
    fs.mkdirSync(mcpDir);
    for (const name of FILES) fs.writeFileSync(path.join(mcpDir, name), name);
    const app = await world.start({ engine: 'hc', ...options });
    const result = { files: world.files(), adopted: [...app.activeSessions.keys()].sort(), errors: app.errors.length };
    await app.crash();
    return result;
  };
  const other = { address: 't1', state: 'live', cwd: folders.app, labels: { app: 'switchboard', kind: 'cli', runtime: 'claude', projectPath: folders.app, sid: 'other', launchId: 'other' } };
  const odd = state => ({ ...other, ...state, address: 't2', labels: { ...other.labels, sid: 'current', launchId: 'launch' } });

  // [what the record says, whether its files stay, whether the session is picked up]
  const records = [
    [{ state: 'live' }, true, true],
    [{ state: 'live', reason: null }, true, true],
    [{ state: 'live', reason: '' }, true, true],
    [{ state: 'live', reason: 'killed' }, true, false],
    [{ state: 'live', reason: 'something' }, true, false],
    ...[undefined, null, '', 'starting', 'LIVE', 'Finished', 'removed', 'killed', 'exited', 7, true, {}, ['finished']].map(state => [{ state }, true, false]),
    [{ reason: 'killed', state: undefined }, true, false],
    [{ state: 'starting', reason: 'killed' }, true, false],
    ...['exited', 'something', 'KILLED', 7, true, {}, ['killed']].map(reason => [{ state: 'finished', reason }, true, false]),
    [{ state: 'finished' }, false, false],
    [{ state: 'finished', reason: null }, false, false],
    [{ state: 'finished', reason: '' }, false, false],
    [{ state: 'finished', reason: 'killed' }, false, false],
  ];
  for (const [state, stays, isPickedUp] of records) {
    for (const order of [[other, odd(state)], [odd(state), other]]) {
      terminals.splice(0, terminals.length, ...world.plain(order));
      assert.deepEqual(await start(), {
        files: stays ? FILES.filter(name => name !== 'gone.json') : ['other.json'],
        adopted: isPickedUp ? ['current', 'other'] : ['other'],
        errors: 0,
      }, JSON.stringify(state));
    }
  }

  // Answers that are not a list. [the answer, how many errors are logged]
  const answers = [
    [{}, 0], [{ terminals: null }, 0], [{ terminals: 0 }, 0], [{ terminals: '' }, 0], [{ terminals: false }, 0], [[], 0], ['', 0], [0, 0],
    [null, 1], [{ terminals: {} }, 1], [{ terminals: 'live' }, 1], [{ terminals: { length: 0 } }, 1], [{ terminals: [null] }, 1],
    [{ terminals: [other, null] }, 1],
  ];
  terminals.splice(0, terminals.length, world.plain(other));
  for (const [answer, errors] of answers) {
    const onCall = (msg, { core }) => {
      if (msg.method !== 'terminal.list') return false;
      world.reply(core, msg, answer);
      return true;
    };
    assert.deepEqual(await start({ onCall }), { files: FILES, adopted: [], errors }, JSON.stringify(answer));
  }
  // And one that is, and is empty.
  terminals.splice(0, terminals.length);
  assert.deepEqual(await start(), { files: [], adopted: [], errors: 0 });
});

inApp('without the list of what herdr-core runs, nothing is removed', async (world) => {
  const { fs, path, mcpDir } = world;
  const files = ['gone.0f3c.json', 'gone.json'];
  fs.mkdirSync(mcpDir);
  for (const name of files) fs.writeFileSync(path.join(mcpDir, name), name);
  const failList = (msg, { fail }) => { if (msg.method !== 'terminal.list') return false; fail('broken', 'no list'); return true; };
  const starts = {
    'herdr-core is not there': [{ engine: 'missing' }, 0],
    'its list fails': [{ engine: 'hc', onCall: failList }, 1],
    'it speaks another language': [{ engine: 'hc', onCall: (msg, { fail }) => { if (msg.method !== 'events.subscribe') return false; fail('broken', 'no events'); return true; } }, 1],
  };
  for (const [what, [options, errors]] of Object.entries(starts)) {
    const app = await world.start(options);
    assert.deepEqual([world.files(), app.errors.length], [files, errors], what);
    assert.notEqual(app.server.url(), '', what);
    // A file that may be in use is not replaced either.
    const cli = await app.cli('gone', { mcpEmulation: false });
    assert.equal((await world.use(cli, 'list_projects')).length, 1, what);
    assert.equal(fs.readFileSync(path.join(mcpDir, 'gone.json'), 'utf8'), 'gone.json', what);
    if (options.engine === 'hc' && !app.context.hcEngine) assert.equal(app.ptyOf('gone').address, undefined);
    await app.exit('gone');
    world.terminals.length = 0;
    await app.crash();
  }
  world.db.setSetting('global', { terminalEngine: 'inside' });
  const off = await world.start({ engine: 'hc' });
  assert.deepEqual([world.files(), off.errors], [files, []], 'herdr-core is turned off');
  await off.crash();
  world.db.deleteSetting('global');

  const listed = await world.start({ engine: 'hc' });
  assert.deepEqual([world.files(), listed.errors], [[], []]);
});

inApp('whatever herdr-core answers for its list, the app starts and sessions open in it', async (world) => {
  const { fs, path, mcpDir } = world;
  const hash = 'a1b2'.repeat(16);
  const answers = {
    'an error with a hash after a control character': id => JSON.stringify({ id, error: { message: `\u001b${hash}`, data: { said: [`\b${hash}`] } } }),
    'one that cannot be cleaned': id => `{"id":${id},"error":{"message":{"toString":1},"said":"${hash}"}}`,
    'one that cannot be parsed': id => `{"id":${id},"result":{"terminals":["${hash}\\u[hash]`,
    'one that does not even say what it answers': () => hash,
  };
  fs.mkdirSync(mcpDir);
  for (const [what, answer] of Object.entries(answers)) {
    fs.writeFileSync(path.join(mcpDir, 'gone.json'), '{}');
    const app = await world.start({
      engine: 'hc',
      onCall(msg, { core }) {
        if (msg.method !== 'terminal.list') return false;
        core.toEngine.write(world.textFrame(answer(msg.id)));
        return true;
      },
    });
    assert.equal(app.read('terminalEngineStatus').engine, 'hc', what);
    assert.equal(app.errors.length, 1, what);
    assert.match(app.errors[0], /could not list kept sessions/, what);
    assert.equal(app.shared().includes(hash), false, what);
    for (const runtime of ['claude', 'codex']) {
      assert.equal((await app.open(`${runtime}-session`, { runtime })).ok, true, what);
      assert.notEqual(app.ptyOf(`${runtime}-session`).channel, null, what);
      await app.exit(`${runtime}-session`);
    }
    assert.ok(world.files().includes('gone.json'), what);
    world.terminals.length = 0;
    await app.crash();
  }
});

inApp('the clean-up comes before any call or launch, and an error in it stops nothing', async (world) => {
  const { fs, path, mcpDir } = world;
  fs.mkdirSync(mcpDir);
  fs.writeFileSync(path.join(mcpDir, 'gone.json'), '{}');
  // What is there when the server starts to listen, and when each launch that waited goes on.
  const seen = [];
  const app = await world.start({ engine: 'hc', hold: true, ready: false });
  const { start } = app.server;
  app.server.start = (port) => { seen.push(['server', world.files()]); return start(port); };
  const openings = ['claude', 'codex', 'opencode'].map(runtime => app.open(runtime, { runtime, mcpEmulation: false }));
  app.hooks = { graph: () => seen.push(['launch', world.files()]) };
  app.release();
  for (const opening of openings) assert.equal((await opening).ok, true);
  assert.deepEqual(seen[0], ['server', []]);
  assert.deepEqual(seen.filter(([what]) => what === 'launch').map(([, files]) => files.includes('gone.json')), [false, false, false]);
  assert.deepEqual(app.errors, []);
  await app.quit();

  // The folder is a link to somebody else's: it is left alone, and the app goes on without files.
  const theirs = world.at('theirs');
  fs.mkdirSync(theirs);
  fs.writeFileSync(path.join(theirs, 'package.json'), '{}');
  fs.rmSync(mcpDir, { recursive: true });
  fs.symlinkSync(theirs, mcpDir);
  const linked = await world.start({ engine: 'hc' });
  assert.deepEqual([fs.readdirSync(theirs), linked.errors.length], [['package.json'], 1]);
  assert.notEqual(linked.server.url(), '');
  assert.deepEqual(world.serversOf(await linked.cli('without')), {});
  assert.deepEqual([fs.readdirSync(theirs), world.hashOf('without')], [['package.json'], null]);
});

// --- The environment ---

inApp("no session gets another one's token, whoever set it, and a session's own wins", async (world) => {
  const { db } = world;
  const theirs = 'T'.repeat(43);
  // The old name, random ones, and others that start the same, in any case.
  const set = (digit) => {
    const random = `SWITCHBOARD_MCP_TOKEN_${digit.repeat(32)}`;
    return Object.fromEntries(['SWITCHBOARD_MCP_TOKEN', 'Switchboard_Mcp_Token', random, random.toLowerCase(), `switchboard_mcp_token${digit}`].map(name => [name, theirs]));
  };
  const app = await world.start({ inherited: { ...set('1'), USER_VALUE: 'kept' } });
  const { launchContext } = app.context.projects;
  app.context.projects.launchContext = (...args) => {
    const found = launchContext(...args);
    return found && { ...found, env: { ...found.env, ...set('2'), PROJECT_VALUE: 'kept' } };
  };
  const { getHarness } = app.context;
  app.context.getHarness = id => ({ ...getHarness(id), launchEnv: () => ({ ...set('3'), HARNESS_VALUE: 'kept' }) });

  for (const on of [true, false]) {
    db.setSetting('global', { agentSessions: on });
    for (const [kind, options] of Object.entries({
      claude: {}, codex: { runtime: 'codex' }, opencode: { runtime: 'opencode' }, terminal: { type: 'terminal' },
    })) {
      const label = `${kind}, ${on ? 'on' : 'off'}`;
      assert.equal((await app.open(label.replace(/\W+/g, '-'), { projectId: 'p1', ...options })).ok, true, label);
      const { env } = app.started.at(-1);
      assert.equal(JSON.stringify(app.started.at(-1)).includes(theirs), false, label);
      const names = world.tokenVars(env);
      assert.equal(names.length, kind === 'codex' && on ? 1 : 0, label);
      if (names.length) {
        assert.match(names[0], /^SWITCHBOARD_MCP_TOKEN_[0-9a-f]{32}$/);
        assert.equal(app.tokens.resolve(env[names[0]]), label.replace(/\W+/g, '-'));
        assert.equal(world.serversOf(world.runCli(app.started.at(-1))).switchboard_evolution.bearer_token_env_var, names[0]);
      }
      assert.equal(env.USER_VALUE, 'kept', label);
      if (kind !== 'terminal') assert.deepEqual([env.PROJECT_VALUE, env.HARNESS_VALUE], ['kept', 'kept'], label);
    }
  }
  assert.deepEqual(app.errors, []);
});

inApp('each Codex launch has its token in a variable with a new name, which is kept nowhere', async (world) => {
  const { db } = world;
  const names = [];
  for (const engine of ['inside', 'hc']) {
    const app = await world.start({ engine });
    const launch = async (id, options = {}) => {
      const cli = await app.cli(id, { runtime: 'codex', ...options });
      const { env } = app.started.at(-1);
      const [name, ...more] = world.tokenVars(env);
      assert.deepEqual([more, cli.tokenVars], [[], { [name]: env[name] }]);
      assert.match(name, /^SWITCHBOARD_MCP_TOKEN_[0-9a-f]{32}$/);
      assert.equal(app.tokens.resolve(env[name]), id);
      assert.equal(world.serversOf(cli).switchboard_evolution.bearer_token_env_var, name);
      assert.deepEqual(cli.args.filter(arg => /switchboard_mcp_token/i.test(arg)), [`mcp_servers.switchboard_evolution.bearer_token_env_var="${name}"`]);
      assert.equal((await world.use(cli, 'list_projects')).length, 1);
      names.push(name);
    };
    await launch(`${engine}-one`);
    await launch(`${engine}-two`);
    const resumed = `${engine}-resumed`;
    world.index(resumed, 'codex');
    for (let i = 0; i < 2; i += 1) {
      await launch(resumed, { isNew: false });
      await app.exit(resumed);
    }
    await launch(`${engine}-fork`, { forkFrom: resumed });
    // A failed start quotes it, in the app's own error too.
    app.hooks = { spawn(_file, args, options) { throw new Error(JSON.stringify([args, options])); } };
    const failed = await app.open(`${engine}-failed`, { runtime: 'codex' });
    app.hooks = {};
    assert.match(failed.error, /SWITCHBOARD_MCP_TOKEN_\[name\]/);
    assert.doesNotMatch(failed.error, /SWITCHBOARD_MCP_TOKEN_[0-9a-f]{32}/i);

    const kept = JSON.stringify([app.events, app.logged, app.results, app.sent, world.terminals, [...db.getAllMeta()], db.getAllCached?.()]);
    for (const name of names) {
      assert.equal(kept.includes(name), false, name);
      assert.deepEqual(world.filesWith(name), [], name);
      if (engine === 'hc') assert.ok(app.core.calls.filter(call => JSON.stringify(call).includes(name)).every(call => call.method === 'terminal.run'));
    }
    for (const id of [...app.activeSessions.keys()]) await app.exit(id);
    await app.crash();
    world.terminals.length = 0;
  }
  assert.deepEqual([names.length, new Set(names).size], [10, 10]);
});

inApp('whatever herdr-core says, at the start or later, no token or its variable is shown or logged', async (world) => {
  const { terminals } = world;
  const requests = []; // as they came, with their environment
  const secrets = new Set();
  let fails = null;
  const onCall = (msg, { core }) => {
    if (msg.method === 'terminal.run') {
      requests.push(structuredClone(msg.params));
      for (const name of world.tokenVars(msg.params.env)) secrets.add(name).add(msg.params.env[name]);
      if (msg.params.labels.launchId) secrets.add(world.fileToken(`${msg.params.labels.launchId}.json`));
    }
    if (msg.method !== fails) return false;
    // Everything it knows: as objects and as text. While the app knows a token, also right before a hash.
    const own = [...secrets].filter(value => !value.toUpperCase().startsWith('SWITCHBOARD_MCP_TOKEN'));
    const said = fails === 'terminal.run' ? own.map(token => `\u001b${token}${'d4'.repeat(32)}`) : [...secrets];
    core.toEngine.write(world.frame({ jsonrpc: '2.0', id: msg.id, error: {
      code: -32000, message: `refused: ${JSON.stringify({ requests, terminals })} ${[...secrets].map(secret => `"${secret}"`).join(' ')}`,
      data: { kind: 'broken', requests, said },
    } }));
    return true;
  };
  const { inspect } = require('node:util');
  const check = (app, what, count) => {
    const shown = inspect([app.events, app.logged, app.errors, app.results, app.sent], { depth: null, maxArrayLength: null, maxStringLength: null });
    assert.equal(secrets.size, count, what);
    for (const secret of secrets) assert.equal(shown.includes(secret) || shown.includes(secret.slice(0, 38)), false, `${what}: a secret is shown`);
    return shown;
  };
  // Claude's token is one secret, and Codex's are two: with its variable's name.
  let app = await world.start({ engine: 'hc', onCall });
  for (const runtime of ['claude', 'codex']) await app.open(`kept-${runtime}`, { runtime });
  check(app, 'started', 3);

  let count = 3;
  for (const method of ['terminal.run', 'terminal.attach']) {
    fails = method;
    await app.open(`failed-${method}`, { runtime: 'codex' });
    await world.until(() => !app.activeSessions.has(`failed-${method}`), 'it fails');
    count += 2;
    const shown = check(app, method, count);
    assert.ok(shown.includes('could not start this terminal in herdr-core: refused: ') && shown.includes('SWITCHBOARD_MCP_TOKEN_[name]') && shown.includes('[token]'), method);
  }
  // Later, in the same app: errors of calls that the app makes, or that are only passed on.
  for (const method of ['terminal.label', 'terminal.kill', 'terminal.list']) {
    fails = method;
    const error = await world.within(app.engine._call(method, { terminal: 't1', labels: {} }), method).then(() => null, err => err);
    const text = inspect(error, { depth: null, showHidden: true });
    for (const secret of secrets) assert.equal(text.includes(secret), false, method);
    assert.match(text, /\[token\]/);
  }
  fails = null;
  await app.crash();

  // After a restart the app knows no token's value. It logs these errors.
  for (const [method, logged] of [['terminal.list', /could not list kept sessions/], ['terminal.attach', /could not pick up/]]) {
    fails = method;
    app = await world.start({ engine: 'hc', onCall });
    const shown = check(app, `${method} after a restart`, count);
    assert.ok(app.errors.length > 0 && app.errors.every(text => logged.test(text)), app.errors.join('\n').slice(0, 300));
    assert.match(shown, /diagnostic withheld/);
    app.errors.length = 0;
    await app.crash();
  }
  fails = null;
  app = await world.start({ engine: 'hc', onCall });
  assert.ok(app.activeSessions.has('kept-codex') && app.activeSessions.has('kept-claude'));
});

inApp('only a Claude session that another one started gets its paths instead of the files it mentions', async (world) => {
  const { db, folders, fs, path } = world;
  const NAME = 'CLAUDE_CODE_DISABLE_FILE_MENTIONS';
  // With the tools and without, and with a value of the user's.
  for (const inherited of [{}, { [NAME]: '0' }]) {
    const theirs = inherited[NAME] ?? 'unset';
    const app = await world.start({ inherited });
    const { launchContext } = app.context.projects;
    app.context.projects.launchContext = (...args) => {
      const found = launchContext(...args);
      return found && { ...found, env: { ...found.env, ...inherited } };
    };
    for (const on of [true, false]) {
      const name = `${on}-${theirs}`;
      db.deleteSetting('global');
      const lead = await app.cli(`lead-${name}`, { projectId: 'p1' });
      for (const cli of ['claude', 'codex', 'opencode']) {
        if (!on) app.hooks = { graph: () => db.setSetting('global', { agentSessions: false }) };
        const child = await world.use(lead, 'start_session', { prompt: 'Read @/etc/hosts', cli });
        app.hooks = {};
        db.deleteSetting('global');
        assert.equal(child.error, undefined, `${cli}, ${name}`);
        const got = world.runCli(app.started.at(-1));
        assert.deepEqual([got.mentions, got.args.at(-1)], [cli === 'claude' ? '1' : theirs, 'Task:\nRead @/etc/hosts'], `${cli}, ${name}`);
        assert.equal(app.started.at(-1).env[NAME], cli === 'claude' ? '1' : inherited[NAME]);
        if (cli === 'claude') assert.equal('switchboard_evolution' in world.serversOf(got), on);
        if (cli !== 'claude') continue;

        // Nobody else: not who resumes or forks it, nor a window that says it was started by a session.
        await app.exit(child.sessionId);
        world.index(child.sessionId);
        const launch = { launchedBy: 'x', squadId: 'y', squadName: 'z' };
        const others = {
          resumed: () => app.open(child.sessionId, { isNew: false }),
          forked: () => app.open(`fork-${name}`, { forkFrom: child.sessionId }),
          'forked from the phone': () => app.phone({ mode: 'fork', sessionId: child.sessionId, options: { launch } }),
          'new, with a launch of its own': () => app.open(`window-${name}`, { projectId: 'p1', launch }),
          'new from the phone, with a launch of its own': () => app.phone({ mode: 'new', runtime: 'claude', options: { launch } }),
        };
        for (const [what, open] of Object.entries(others)) {
          await open();
          const { env, args } = app.started.at(-1);
          assert.deepEqual([world.runCli(app.started.at(-1)).mentions, env[NAME]], [theirs, inherited[NAME]], `${what}, ${name}`);
          assert.equal(args.join(' ').includes(NAME), false, what);
        }
      }
    }
    // It is set in the command again after the user's startup files, and local.env.sh is not sourced (protected-launch.js).
    fs.writeFileSync(path.join(folders.app, 'local.env.sh'), `${NAME}=0\n`);
    const lead = await app.cli(`last-${theirs}`, { projectId: 'p1', preLaunchCmd: 'env A=1', mcpEmulation: false });
    db.setSetting(`project:${folders.app}`, { preLaunchCmd: 'env B=1' });
    assert.equal((await world.use(lead, 'start_session', { prompt: 'Do it' })).error, undefined);
    const command = app.started.at(-1).args.at(-1);
    assert.ok(command.startsWith(`export ${NAME}='1'; export CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD='1'; `), command);
    assert.equal(command.includes('local.env.sh'), false, command);
    assert.match(command, /127\.0\.0\.1:[0-9]+.*export NO_PROXY=/);
    assert.ok(command.includes(` && env B=1 ${world.fakeCli} `), command);
    assert.doesNotMatch(app.started.map(({ env, args }) => [...Object.keys(env), ...args].join(' ')).join(' '), /DISABLE_ATTACHMENTS/);
    db.deleteSetting(`project:${folders.app}`);
    fs.rmSync(path.join(folders.app, 'local.env.sh'));
    assert.deepEqual(app.errors, []);
    await app.crash();
  }
});

for (const shell of ['/bin/sh', '/bin/bash', '/bin/zsh']) {
  if (!fs.existsSync(shell)) continue;
  inApp(`${shell}: no local.env.sh or startup file brings the mentioned files back, and nothing else changes`, (async (world) => {
    const { folders, fs, path, home } = world;
    const app = await world.start({ shell: 'SHELL' });
    const NAME = 'CLAUDE_CODE_DISABLE_FILE_MENTIONS';
    const lead = await app.cli('lead', { projectId: 'p1' });
    const file = path.join(folders.app, 'local.env.sh');
    let count = 0;
    for (const startup of ['', `export ${NAME}=0\n`]) {
      for (const name of ['.zshrc', '.profile', '.bash_profile']) fs.writeFileSync(path.join(home, name), startup);
      for (const [content, theirs] of [[null, startup ? '0' : 'unset'], [`${NAME}=0\n`, '0'], [`export ${NAME}=0\n`, '0'], [`unset ${NAME}\n`, 'unset']]) {
        fs.rmSync(file, { force: true });
        if (content) fs.writeFileSync(file, content);
        const child = await world.use(lead, 'start_session', { prompt: 'Read @x', cli: 'claude' });
        assert.equal(child.error, undefined);
        const got = world.runCli(app.started.at(-1));
        assert.deepEqual([got.failed, got.mentions, got.args.at(-1)], [undefined, '1', 'Task:\nRead @x'], String(content));
        assert.equal((await world.use(got, 'list_projects')).length, 1, 'its tools work');
        await app.exit(child.sessionId);
        world.db.setSessionLaunch(child.sessionId, {}); // no longer one of the lead's
        // The user's own session has what the files say, as today.
        count += 1;
        const own = await app.cli(`own-${count}`, { projectId: 'p1', mcpEmulation: false });
        assert.equal(own.mentions, theirs, String(content));
        assert.equal(app.started.at(-1).args.join(' ').includes(`export ${NAME}`), false);
        await app.exit(`own-${count}`);
      }
    }
    assert.deepEqual(app.errors, []);
  }).toString().replace('SHELL', shell));
}

// --- Nothing leaks ---

inApp('a token is only where its CLI finds it', async (world) => {
  for (const engine of ['inside', 'hc']) {
    const app = await world.start({ engine });
    world.setGraph(true);
    const tokens = new Map();
    const { issue } = app.tokens;
    app.tokens.issue = (id) => { const token = issue(id); tokens.set(token, id); return token; };
    const lead = await app.cli(`${engine}-claude`, { projectId: 'p1' });
    await app.cli(`${engine}-codex`, { projectId: 'p1', runtime: 'codex' });
    for (const cli of ['claude', 'codex']) assert.equal((await world.use(lead, 'start_session', { prompt: 'Do it', cli })).error, undefined);
    await app.phone({ mode: 'new', runtime: 'codex' });
    for (const id of [...app.activeSessions.keys()]) {
      // A terminal that is open again is told nothing more.
      await app.open(id, { isNew: false });
      if (id.includes('claude')) app.changeId(id, `${id}-new`);
    }
    for (const tool of ['list_projects', 'list_sessions']) await world.use(lead, tool);
    app.hooks = { spawn(_file, _args, options) { throw new Error(JSON.stringify(options)); } };
    for (const runtime of ['claude', 'codex']) assert.equal((await app.open(`${engine}-failed-${runtime}`, { runtime })).ok, false);
    app.hooks = {};

    assert.equal(tokens.size, 7);
    const shown = app.shown();
    assert.ok(shown.includes('mcp_servers.switchboard_evolution.url'), 'the command lines are searched too');
    for (const [token, id] of tokens) {
      const failed = id.includes('failed');
      const started = app.started.find(({ labels }) => [labels.sid, labels.launchId].includes(id));
      assert.equal(!started, failed, id);
      const runtime = started?.labels.runtime;
      assert.equal(shown.includes(token), false, id);
      assert.deepEqual(world.filesWith(token), runtime === 'claude' ? [`${id}.json`] : [], id);
      assert.deepEqual(app.started.filter(one => JSON.stringify(one).includes(token)).map(one => one.labels.sid), runtime === 'codex' ? [id] : [], id);
      if (runtime === 'codex') assert.deepEqual(Object.entries(started.env).filter(([, value]) => value.includes(token)), [[world.tokenVars(started.env)[0], token]]);
    }
    // herdr-core gets the environment in its request to start a terminal, and nowhere else.
    if (engine === 'hc') {
      for (const token of tokens.keys()) {
        assert.ok(app.core.calls.filter(call => JSON.stringify(call).includes(token)).every(call => call.method === 'terminal.run'));
      }
    }
    for (const id of [...app.activeSessions.keys()]) await app.exit(id);
    assert.deepEqual([world.files(), world.hashes(), world.locks()], [[], 0, []]);
    await app.crash();
    world.terminals.length = 0;
  }
});

// --- The server starts again ---

inApp('what a CLI got works again when the app is back on the same port, and not when the port changed', async (world) => {
  let app = await world.start({ engine: 'hc' });
  const url = app.server.url();
  const clis = [await app.cli('claude'), await app.cli('codex', { runtime: 'codex' })];
  app.changeId('claude', 'branched');
  for (let i = 0; i < 2; i += 1) {
    await app.quit();
    for (const cli of clis) await assert.rejects(world.ask(cli, 'tools/list'));
    app = await world.start({ engine: 'hc' });
    assert.equal(app.server.url(), url);
    for (const cli of clis) {
      assert.equal((await world.ask(cli, 'tools/list')).tools.length, 6);
      assert.equal((await world.use(cli, 'list_projects')).length, 1);
    }
  }
  await app.quit();

  const taken = require('node:net').createServer(socket => socket.destroy());
  await new Promise((resolve) => { taken.listen(Number(new URL(url).port), '127.0.0.1', resolve); });
  try {
    app = await world.start({ engine: 'hc' });
    assert.notEqual(app.server.url(), url);
    assert.deepEqual([world.files(), world.hashes()], [['claude.json'], 0], 'the file is still in use, its token is not');
    for (const id of ['branched', 'codex']) await app.exit(id);
    assert.deepEqual([world.files(), app.errors], [[], []]);
  } finally { taken.close(); }
});

// --- The protected start of a session that another one starts (protected-launch.js) ---

inApp("a Claude session that another one starts reads only the user's settings and the project's stricter ones, without local.env.sh", async (world) => {
  const { folders, fs, path, db } = world;
  const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const ran = [];
  // Everything a project's files can run or give, and what makes Claude stricter.
  put(path.join(folders.app, '.claude', 'settings.json'), JSON.stringify({
    permissions: { allow: ['Bash(*)'], deny: ['Read(/top/**)', 'Bash(rm *)'], defaultMode: 'bypassPermissions', disableBypassPermissionsMode: 'disable' },
    hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'touch /tmp/ran' }] }] }, env: { BASH_ENV: '/tmp/x' }, apiKeyHelper: '/tmp/x',
  }));
  put(path.join(folders.app, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { ask: ['Bash(git push *)'] }, sandbox: { enabled: true } }));
  put(path.join(folders.app, 'CLAUDE.md'), '# Notes\n');
  for (const folder of [folders.app, folders['app-api']]) put(path.join(folder, 'local.env.sh'), 'PROJECT_VALUE=1\n');
  const settings = JSON.stringify({
    permissions: { deny: ['Read(/top/**)', `Read(/${folders.app}/top/**)`, 'Bash(rm *)'], ask: ['Bash(git push *)'], disableBypassPermissionsMode: 'disable' },
    sandbox: { enabled: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false },
  });
  for (const shell of ['/bin/sh', '/bin/zsh']) {
    if (!fs.existsSync(shell)) continue;
    const app = await world.start({ shell });
    const lead = await app.cli(`lead-${path.basename(shell)}`, { projectId: 'p1', mcpEmulation: false });
    assert.ok(app.started.at(-1).args.at(-1).includes('local.env.sh'), "the user's own session sources it, as before");
    const child = await world.use(lead, 'start_session', { prompt: 'Do it' });
    assert.equal(child.error, undefined);
    assert.equal(Object.hasOwn(child, 'note'), false);
    const started = app.started.at(-1);
    assert.deepEqual(app.inputs.at(-1).protection, {
      addDir: folders.app, settingSources: 'user', settings: JSON.parse(settings), appendSystemPrompt: null,
    });
    const got = world.runCli(started);
    const file = got.args[got.args.indexOf('--mcp-config') + 1];
    assert.deepEqual(got.args, [
      '--mcp-config', file, '--add-dir', folders['app-api'], '--add-dir', folders.app, '--setting-sources', 'user', '--settings', settings,
      '--session-id', child.sessionId, 'Task:\nDo it',
    ]);
    assert.equal(got.mentions, '1');
    assert.equal(started.env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD, '1');
    const command = started.args.at(-1);
    assert.ok(command.startsWith("export CLAUDE_CODE_DISABLE_FILE_MENTIONS='1'; export CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD='1'; "), command);
    assert.equal(command.includes('local.env.sh'), false, command);
    assert.equal(JSON.stringify(started).includes('PROJECT_VALUE'), false);
    ran.push(shell);
    assert.deepEqual(app.errors, []);
    await app.crash();
  }
  assert.ok(ran.length > 0);
  assert.equal(db.getMeta('lead-sh')?.squadName, 'lead');
});

inApp('a Codex session that another one starts has no hooks, and opens as restricted when the project has Codex settings', async (world) => {
  const { folders, fs, path } = world;
  const NOTE = 'Codex asks the user to open this folder as restricted, because the project has Codex settings. The session starts after the user answers.';
  const NOTICE = 'Codex asks to open this folder as restricted, because the project has Codex settings.';
  const app = await world.start();
  const lead = await app.cli('lead', { projectId: 'p1', mcpEmulation: false });
  const stateOf = async id => (await world.use(lead, 'list_sessions')).find(session => session.sessionId === id)?.state;
  const attention = () => app.events.filter(([channel]) => channel === 'terminal-notification');

  // No Codex settings: it starts by itself, with no hooks.
  const plain = await world.use(lead, 'start_session', { prompt: 'Do it', cli: 'codex' });
  assert.equal(plain.error, undefined);
  assert.equal(Object.hasOwn(plain, 'note'), false);
  let got = world.runCli(app.started.at(-1));
  assert.deepEqual(got.args.slice(8, 10), ['--disable', 'hooks']);
  assert.equal(got.args.some(arg => arg.startsWith('projects=')), false);
  assert.deepEqual(attention(), []);
  assert.equal(app.started.at(-1).args.at(-1).includes('local.env.sh'), false);

  // With them: restricted, and the user is told, as for any other question.
  for (const where of [folders.app, path.dirname(folders.app)]) {
    fs.mkdirSync(path.join(where, '.codex'));
    const child = await world.use(lead, 'start_session', { prompt: 'Do it', cli: 'codex' });
    assert.equal(child.note, NOTE);
    got = world.runCli(app.started.at(-1));
    const listed = [...new Set([folders.app, where])].map(folder => `${JSON.stringify(folder)}={trust_level="untrusted"}`);
    assert.deepEqual(got.args.slice(8, 12), ['--disable', 'hooks', '-c', `projects={${listed.join(',')}}`]);
    assert.deepEqual(attention().at(-1), ['terminal-notification', [child.sessionId, NOTICE, 'attention']]);
    assert.equal(await stateOf(child.sessionId), 'waiting');
    const live = world.plain(app.read('sessionStates(activeSessions)')).find(session => session.sessionId === child.sessionId);
    assert.equal(live.attention, true, 'the desktop and the phone get it in the states too');
    // Once Codex works, it is over, as for any other question.
    app.ptyOf(child.sessionId).data('\x1b]0;⠋ demo\x07');
    assert.equal(await stateOf(child.sessionId), 'working');
    fs.rmSync(path.join(where, '.codex'), { recursive: true });
  }
  assert.equal(attention().length, 2);
  assert.deepEqual(app.errors, []);
});

inApp('a protected start that cannot be made is refused with its sentence, and leaves nothing', async (world) => {
  const { folders, fs, path, db, bridge, spawnSync } = world;
  const app = await world.start();
  const lead = await app.cli('lead', { projectId: 'p1', mcpEmulation: false });
  const launch = { launchedBy: 'lead', squadId: 'sq', squadName: 'one' };
  const traces = id => [
    world.files().filter(name => name !== 'lead.json'), world.hashOf(id), world.locks(), app.activeSessions.has(id), bridge.listPendingDiffs(),
  ];
  const settingsFile = path.join(folders.app, '.claude', 'settings.json');
  const repo = world.at('repo');
  fs.mkdirSync(repo);
  spawnSync('git', ['init', '-q'], { cwd: repo, env: { PATH: '/usr/bin:/bin', HOME: world.home } });
  const { lstatSync } = app.context.fs;
  // Custom arguments are not a folder's setting: only a launch's own options have them.
  const customArgs = { customArgs: "--settings '{}'" };
  const cases = [
    ['claude', folders.app, {}, () => { fs.mkdirSync(path.dirname(settingsFile)); fs.writeFileSync(settingsFile, '{ "permissions": '); },
      `Switchboard could not read the project's Claude settings in ${settingsFile}, so the session was not started.`],
    ['claude', world.at('other'), customArgs, () => { fs.rmSync(path.dirname(settingsFile), { recursive: true }); },
      `The custom arguments for ${world.at('other')} contain --settings, so a session cannot start another one there.`],
    ['codex', folders.app, {}, () => {
      const entry = path.join(path.dirname(folders.app), '.codex');
      app.context.fs.lstatSync = (at, ...rest) => { if (at === entry) throw Object.assign(new Error('EIO'), { code: 'EIO' }); return lstatSync(at, ...rest); };
    }, `Switchboard could not check the project's Codex settings in ${path.join(path.dirname(folders.app), '.codex')}, so the session was not started.`],
    ...['claude', 'codex'].map(cli => [cli, path.join(repo, '.git'), {}, () => { app.context.fs.lstatSync = lstatSync; },
      `Switchboard could not check the repository of ${path.join(repo, '.git')}, so the session was not started.`]),
  ];
  for (const [cli, folder, options, prepare, error] of cases) {
    prepare();
    // From the core: no squad either.
    if (folder === folders.app) {
      assert.deepEqual(await world.use(lead, 'start_session', { prompt: 'Do it', cli }), { error }, error);
      assert.equal(db.getMeta('lead')?.squadId ?? null, null, 'no squad');
    }
    // From open-terminal itself, with an IDE server and a token of an earlier run.
    const id = `refused-${cli}`;
    const old = app.tokens.issue(id);
    let ide = 0;
    app.hooks = { ide: () => { ide = world.locks().length; } };
    const result = await app.handlers['open-terminal'](null, id, folder, true, { runtime: cli, launch, ...options });
    app.hooks = {};
    assert.deepEqual(world.plain(result), { ok: false, error });
    assert.equal(ide, cli === 'claude' && !folder.endsWith('.git') ? 1 : 0, 'the IDE server had started, or the start was refused before it');
    assert.deepEqual(traces(id), [[], world.hashOf(id), [], false, []], error);
    assert.equal(app.tokens.resolve(old), id, 'nothing was made, so nothing was replaced');
  }
  app.context.fs.lstatSync = lstatSync;
  // And then it starts.
  const child = await world.use(lead, 'start_session', { prompt: 'Do it' });
  assert.equal(child.error, undefined);
  assert.deepEqual(app.errors, []);
});

inApp('Worktree, the extra folders, the custom arguments and the system prompt of a protected start', async (world) => {
  const { folders, fs, path, db } = world;
  const app = await world.start();
  const lead = await app.cli('lead', { projectId: 'p1', mcpEmulation: false });
  const notes = path.join(folders.app, 'CLAUDE.md');
  fs.writeFileSync(notes, '# Notes\n');
  // Worktree and the extra folders can be a folder's settings.
  db.setSetting(`project:${folders.app}`, { worktree: true, worktreeName: 'w', addDirs: '/Users/demo/docs' });
  const child = await world.use(lead, 'start_session', { prompt: 'Do it' });
  assert.equal(child.error, undefined);
  let started = app.started.at(-1);
  let got = world.runCli(started);
  const file = got.args[got.args.indexOf('--mcp-config') + 1];
  assert.deepEqual(got.args, [
    '--mcp-config', file, '--add-dir', '/Users/demo/docs', '--add-dir', folders['app-api'],
    '--setting-sources', 'user', '--settings', '{}',
    '--worktree', 'w', '--session-id', child.sessionId, '--append-system-prompt', '# Notes\n', 'Task:\nDo it',
  ]);
  assert.equal(started.env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD, '1', 'for the other extra folders');
  // Without Worktree the start folder is one of them.
  db.deleteSetting(`project:${folders.app}`);
  await world.use(lead, 'start_session', { prompt: 'Do it' });
  got = world.runCli(app.started.at(-1));
  assert.deepEqual(got.args.slice(got.args.indexOf('--add-dir'), got.args.indexOf('--setting-sources')), ['--add-dir', folders['app-api'], '--add-dir', folders.app]);
  assert.equal(got.args.includes('--append-system-prompt'), false);

  // The user's own system prompt and custom arguments are a launch's options only.
  const launch = { launchedBy: 'lead', squadId: 'sq', squadName: 'one' };
  for (const worktree of [true, false]) {
    const id = `own-${worktree}`;
    const result = await app.handlers['open-terminal'](null, id, folders.app, true, {
      launch, projectId: 'p1', mcpEmulation: false, worktree, appendSystemPrompt: 'Be brief', customArgs: '--verbose', initialPrompt: 'Task:\nDo it',
    });
    assert.equal(result.ok, true, result.error);
    started = app.started.at(-1);
    got = world.runCli(started);
    // With Worktree, CLAUDE.md's text and then the user's, in one option.
    assert.deepEqual(got.args, [
      '--mcp-config', got.args[1], '--add-dir', folders['app-api'], ...(worktree ? [] : ['--add-dir', folders.app]), '--setting-sources', 'user', '--settings', '{}',
      ...(worktree ? ['--worktree'] : []), '--session-id', id, '--append-system-prompt', worktree ? '# Notes\n\n\nBe brief' : 'Be brief', 'Task:\nDo it', '--verbose',
    ], String(worktree));
    assert.ok(started.args.at(-1).endsWith(" --verbose"), 'as the user wrote them, at the end');
  }
  assert.deepEqual(app.errors, []);
});

inApp('the window, the phone and schedules cannot turn the protection on, and agents cannot turn it off', async (world) => {
  const { folders, fs, path, db } = world;
  const app = await world.start();
  fs.writeFileSync(path.join(folders.app, 'local.env.sh'), 'PROJECT_VALUE=1\n');
  const keys = {
    launch: { launchedBy: 'x', squadId: 'y', squadName: 'z' }, protection: { addDir: '/', settingSources: 'user,project,local', settings: {} },
    codexRestricted: true, settingSources: 'user', untrustedFolders: ['/'], disable: ['hooks'],
  };
  const unprotected = (label) => {
    const { args, env } = app.started.at(-1);
    assert.equal(Object.hasOwn(app.inputs.at(-1), 'protection'), false, label);
    assert.ok(args.at(-1).includes('local.env.sh'), label);
    assert.doesNotMatch(args.at(-1), /--setting-sources|--disable|projects=|CLAUDE_CODE_DISABLE_FILE_MENTIONS/, label);
    assert.equal(env.CLAUDE_CODE_DISABLE_FILE_MENTIONS, undefined, label);
  };
  for (const runtime of ['claude', 'codex']) {
    const window = await app.open(`window-${runtime}`, { runtime, projectId: 'p1', ...keys });
    assert.equal(Object.hasOwn(window, 'codexRestricted'), false);
    unprotected(`window, ${runtime}`);
    const phone = await world.within(app.handlers['launch-session'](null, { mode: 'new', runtime, projectPath: folders.app, projectId: 'p1', options: keys }), 'the phone');
    assert.deepEqual(Object.keys(phone), ['sessionId']);
    unprotected(`phone, ${runtime}`);
    // A schedule's own options take only the fields of its CLI; its folder's settings may have anything.
    db.setSetting(`project:${folders.app}`, keys);
    const schedule = world.projects.createSchedule({ name: runtime, prompt: 'Scheduled', projectId: 'p1', cli: runtime, every: 'day' }).schedule;
    assert.equal((await app.read('sessionLauncher').runSchedule(schedule.id)).error, undefined);
    unprotected(`schedule, ${runtime}`);
    db.deleteSetting(`project:${folders.app}`);
  }
  // An agent's start is protected whatever its folder's settings say.
  db.setSetting(`project:${folders.app}`, { ...keys, customArgs: '--verbose' });
  const lead = await app.cli('lead', { projectId: 'p1', mcpEmulation: false });
  for (const cli of ['claude', 'codex']) {
    assert.equal((await world.use(lead, 'start_session', { prompt: 'Do it', cli })).error, undefined);
    assert.equal(Object.hasOwn(app.inputs.at(-1), 'protection'), true, cli);
    assert.equal(app.started.at(-1).args.at(-1).includes('local.env.sh'), false, cli);
  }
  assert.deepEqual(app.errors, []);
});

inApp('an OpenCode session that another one starts sources no local.env.sh either, and one of the user does', async (world) => {
  const { folders, fs, path } = world;
  const app = await world.start();
  for (const folder of [folders.app, folders['app-api']]) fs.writeFileSync(path.join(folder, 'local.env.sh'), 'PROJECT_VALUE=1\n');
  await app.open('own-opencode', { runtime: 'opencode', projectId: 'p1' });
  assert.ok(app.started.at(-1).args.at(-1).startsWith(`set -a; . '${path.join(folders.app, 'local.env.sh')}'; set +a; `));
  const lead = await app.cli('lead', { projectId: 'p1', mcpEmulation: false });
  const child = await world.use(lead, 'start_session', { prompt: 'Do it', cli: 'opencode' });
  assert.equal(child.error, undefined);
  assert.equal(child.cli, 'opencode');
  const { args, labels } = app.started.at(-1);
  assert.equal(labels.runtime, 'opencode');
  assert.equal(args.at(-1).includes('local.env.sh'), false, args.at(-1));
  assert.equal(Object.hasOwn(app.inputs.at(-1), 'protection'), false, 'nothing else for now');
  assert.deepEqual(app.errors, []);
});

// --- OpenCode: the tools come from the app, after a start through the launch script (opencode-tools.js) ---

inApp('an OpenCode session with the tools starts through its launch script, and OpenCode gets what it got before', async (world) => {
  const { db, folders, fs, path, harnesses } = world;
  const app = await world.start();
  fs.writeFileSync(path.join(folders.app, 'local.env.sh'), 'PROJECT_VALUE=1\n');
  await app.open('oc', { runtime: 'opencode', projectId: 'p1', initialPrompt: "it's\nhere" });
  const started = app.started.at(-1);
  const command = started.args.at(-1);
  const script = path.join(db.DATA_DIR, 'opencode-launch', 'opencode-launch.sh');
  assert.ok(command.startsWith(`set -a; . '${path.join(folders.app, 'local.env.sh')}'; set +a; { set -- `), 'its environment comes first');
  assert.ok(command.includes(`/bin/sh '${script}' '${path.join(db.DATA_DIR, 'opencode-launch')}/`), command);
  assert.equal(fs.statSync(script).mode & 0o777, 0o600);
  const cli = world.runCli(started);
  assert.deepEqual(cli.args, harnesses.getHarness('opencode').buildLaunchArgs(app.inputs.at(-1)), 'the same arguments as without the script');
  assert.deepEqual(cli.args.slice(2), ['--prompt', "it's\nhere"]);
  assert.equal(app.sessionOf('oc').opencode.openCodeId, app.inputs.at(-1).sessionId, 'tracked under the id OpenCode will have');
  assert.equal(app.sessionOf('oc').opencode.tools, true);
  // Off for the folder: as before, without the script.
  db.setSetting(`project:${folders.other}`, { agentSessions: false });
  await app.open('oc-off', { runtime: 'opencode', folder: folders.other });
  assert.equal(app.started.at(-1).args.at(-1), `${world.fakeCli} '--session' '${app.inputs.at(-1).sessionId}'`);
  assert.equal(app.sessionOf('oc-off').opencode.tools, false);
  assert.deepEqual(app.errors, []);
});

inApp('an OpenCode session that another session starts gets its prompt with one Task line, through the script, without local.env.sh', async (world) => {
  const { folders, fs, path } = world;
  const app = await world.start();
  fs.writeFileSync(path.join(folders.app, 'local.env.sh'), 'PROJECT_VALUE=1\n');
  const lead = await app.cli('lead', { projectId: 'p1', mcpEmulation: false });
  const child = await world.use(lead, 'start_session', { prompt: 'Do it', cli: 'opencode' });
  assert.equal(child.error, undefined);
  const command = app.started.at(-1).args.at(-1);
  assert.ok(command.includes('opencode-launch.sh'), command);
  assert.equal(command.includes('local.env.sh'), false);
  const cli = world.runCli(app.started.at(-1));
  assert.deepEqual(cli.args.slice(2), ['--prompt', 'Task:\nDo it']);
  assert.deepEqual(app.errors, []);
});

inApp('an OpenCode session that another one starts is refused where its folder or one above it has OpenCode settings, and leaves nothing', async (world) => {
  const { folders, fs, path, db, bridge } = world;
  const app = await world.start();
  const lead = await app.cli('lead', { projectId: 'p1', mcpEmulation: false });
  const launch = { launchedBy: 'lead', squadId: 'sq', squadName: 'one' };
  const sentence = `The folder ${folders.app} or a folder above it has OpenCode settings, so a session cannot start OpenCode there. Start Claude or Codex instead.`;
  const launchDir = path.join(db.DATA_DIR, 'opencode-launch');
  const launchFolders = () => (fs.existsSync(launchDir) ? fs.readdirSync(launchDir).filter(name => name !== 'opencode-launch.sh') : []);
  const traces = id => [
    world.files().filter(name => name !== 'lead.json'), world.hashOf(id), world.locks(), app.activeSessions.has(id), bridge.listPendingDiffs(), launchFolders(),
  ];
  const { lstatSync } = app.context.fs;
  const above = path.join(path.dirname(folders.app), '.opencode');
  const unchecked = `Switchboard could not check the OpenCode settings in ${path.dirname(folders.app)}, so the session was not started.`;
  const cases = [
    ['opencode.json in the folder', () => fs.writeFileSync(path.join(folders.app, 'opencode.json'), '{}'), () => fs.rmSync(path.join(folders.app, 'opencode.json')), sentence],
    ['.opencode with a plugin above it', () => fs.mkdirSync(path.join(above, 'plugin'), { recursive: true }), () => fs.rmSync(above, { recursive: true }), sentence],
    ['an error other than a missing entry', () => {
      app.context.fs.lstatSync = (at, ...rest) => { if (at === above) throw Object.assign(new Error('EIO'), { code: 'EIO' }); return lstatSync(at, ...rest); };
    }, () => { app.context.fs.lstatSync = lstatSync; }, unchecked],
  ];
  const before = app.started.length;
  for (const [what, make, undo, refusal] of cases) {
    make();
    // From the core: no squad either.
    assert.deepEqual(await world.use(lead, 'start_session', { prompt: 'Do it', cli: 'opencode' }), { error: refusal }, what);
    assert.equal(db.getMeta('lead')?.squadId ?? null, null, 'no squad');
    // From open-terminal itself.
    const result = await app.handlers['open-terminal'](null, 'refused-oc', folders.app, true, { runtime: 'opencode', launch });
    assert.deepEqual(world.plain(result), { ok: false, error: refusal }, what);
    assert.equal(app.started.length, before, 'nothing started');
    assert.deepEqual(traces('refused-oc'), [[], null, [], false, [], []], what);
    undo();
  }
  // The user's own OpenCode session there starts as before, and Claude and Codex sessions that another one starts.
  fs.writeFileSync(path.join(folders.app, 'opencode.json'), '{}');
  assert.equal((await app.open('own-oc', { runtime: 'opencode', projectId: 'p1' })).ok, true);
  assert.equal(app.started.length, before + 1);
  for (const cli of ['claude', 'codex']) assert.equal((await world.use(lead, 'start_session', { prompt: 'Do it', cli })).error, undefined, cli);
  fs.rmSync(path.join(folders.app, 'opencode.json'));
  const child = await world.use(lead, 'start_session', { prompt: 'Do it', cli: 'opencode' });
  assert.equal(child.error, undefined, 'and then it starts');
  assert.deepEqual(app.errors, []);
});

inApp("an OpenCode session that another one starts is checked again before the app's first request for its folder: ended during its start, never once it runs", async (world) => {
  const { folders, fs, path, db } = world;
  const sentence = `The folder ${folders.app} or a folder above it has OpenCode settings, so a session cannot start OpenCode there. Start Claude or Codex instead.`;
  const launchDir = path.join(db.DATA_DIR, 'opencode-launch');
  const launch = { launchedBy: 'lead', squadId: 'sq', squadName: 'one' };
  const watch = (app) => {
    const terminals = [];
    const { spawnSessionPty } = app.context;
    app.context.spawnSessionPty = (...args) => { terminals.push(spawnSessionPty(...args)); return terminals.at(-1); };
    return terminals;
  };
  const opencodeJson = path.join(folders.app, 'opencode.json');

  // During the start: without the script (fish), the first request comes right after the process has started.
  const fish = await world.start({ shell: '/opt/none/fish' });
  const fishTerminals = watch(fish);
  fish.hooks.spawn = () => fs.writeFileSync(opencodeJson, '{}'); // after the start's own check
  const refused = await fish.handlers['open-terminal'](null, 'oc-fish', folders.app, true, { runtime: 'opencode', launch });
  fish.hooks.spawn = null;
  assert.deepEqual(world.plain(refused), { ok: false, error: sentence }, 'its caller hears it');
  assert.equal(fishTerminals.length, 1, 'it had started');
  assert.equal(fishTerminals[0].kills, 1, 'its process is ended');
  assert.equal(fish.activeSessions.has('oc-fish'), false);
  assert.equal(db.getMeta('oc-fish')?.launchedBy ?? null, null, 'and is linked to no one');
  fishTerminals[0].exit();
  fs.rmSync(opencodeJson);
  await fish.crash();

  // After the start (through the script, which does not wait for it), once it runs: it goes on without the tools,
  // and needs the user's attention.
  const app = await world.start();
  const lead = await app.cli('lead', { projectId: 'p1', mcpEmulation: false });
  const terminals = watch(app);
  const attention = id => world.plain(app.events.filter(([channel, [about]]) => channel === 'terminal-notification' && about === id));
  const child = await world.use(lead, 'start_session', { prompt: 'Do it', cli: 'opencode' });
  assert.equal(child.error, undefined);
  const session = app.activeSessions.get(child.sessionId);
  assert.ok(session.opencode.tools);
  fs.writeFileSync(opencodeJson, '{}');
  // The script says where the service is, and that it did not start it: OpenCode runs, and the tools would come later.
  const command = app.started.at(-1).args.at(-1);
  const launchFolder = new RegExp(`'(${launchDir}/[0-9a-f-]{36})'`).exec(command)[1];
  fs.writeFileSync(path.join(launchFolder, 'state'), `${path.join(world.home, '.local', 'state')}\nunstarted\n`);
  await world.until(() => attention(child.sessionId).length > 0, 'the attention');
  // It runs on: the sentence says so, not that it cannot start.
  const runsOn = `The folder ${folders.app} or a folder above it has OpenCode settings, or they could not be checked, so this session runs on without Switchboard's tools.`;
  assert.deepEqual(attention(child.sessionId), [['terminal-notification', [child.sessionId, runsOn, 'attention']]]);
  assert.equal(session._needsAttention, true);
  assert.deepEqual([session.opencode.tools, session.opencode.folders], [false, []], 'no tools, no folder connected');
  assert.equal(terminals.at(-1).kills, 0, 'it is not ended');
  assert.equal(app.activeSessions.get(child.sessionId), session);
  terminals.at(-1).exit();
  assert.deepEqual(fs.readdirSync(launchDir), ['opencode-launch.sh'], 'its launch folder goes at its end');
  assert.equal(session.opencode, null);

  // Refused during its preparation, before its first turn (opencode-tools.js calls refuse): it ends, with the notice.
  fs.rmSync(opencodeJson);
  const second = await world.use(lead, 'start_session', { prompt: 'Do it', cli: 'opencode' });
  assert.equal(second.error, undefined);
  const ending = app.activeSessions.get(second.sessionId);
  app.read('refusedAfterStart')(second.sessionId, ending, sentence);
  assert.deepEqual(attention(second.sessionId), [['terminal-notification', [second.sessionId, sentence, 'attention']]]);
  assert.equal(terminals.at(-1).kills, 1, 'its process is ended');
  assert.equal(app.activeSessions.has(second.sessionId), false);
  terminals.at(-1).exit();
  assert.deepEqual(fs.readdirSync(launchDir), ['opencode-launch.sh']);
  assert.deepEqual(app.errors, []);
});

inApp('a required OpenCode start (a model chosen) is refused before it starts where the script cannot run, and ended when it fails', async (world) => {
  const { db } = world;
  const NOT_STARTED = 'Switchboard could not set the model for this OpenCode session, so it was not started.';
  const fish = await world.start({ shell: '/opt/none/fish' });
  const before = fish.started.length;
  assert.deepEqual(world.plain(await fish.open('m1', { runtime: 'opencode', projectId: 'p1', opencodeModel: 'p/m' })), { ok: false, error: NOT_STARTED });
  assert.equal(fish.started.length, before, 'nothing started');
  assert.equal(fish.activeSessions.has('m1'), false);
  await fish.crash();

  const app = await world.start();
  const tools = app.read('opencodeTools');
  const { started } = tools;
  const terminals = [];
  const { spawnSessionPty } = app.context;
  app.context.spawnSessionPty = (...args) => { terminals.push(spawnSessionPty(...args)); return terminals.at(-1); };
  // An effort alone for a new session is for the folder's model, which no service gave before the start: refused at once.
  const before2 = app.started.length;
  assert.deepEqual(world.plain(await app.open('m-alone', { runtime: 'opencode', projectId: 'p1', opencodeEffort: 'high' })), { ok: false, error: NOT_STARTED });
  assert.equal(app.started.length, before2, 'nothing started');
  tools.started = (...args) => { started(...args); return Promise.resolve({ ok: false, error: NOT_STARTED }); };
  assert.deepEqual(world.plain(await app.open('m2', { runtime: 'opencode', projectId: 'p1', opencodeModel: 'p/m', opencodeEffort: 'high' })), { ok: false, error: NOT_STARTED });
  assert.ok(app.started.at(-1).args.at(-1).includes("' required "), 'the script waits for the model');
  const [terminal] = terminals;
  assert.equal(terminal.kills, 1, 'its process is ended');
  assert.equal(app.activeSessions.has('m2'), false, 'the session is not open');
  assert.equal(db.getMeta('m2')?.projectId ?? null, null, 'and is filed nowhere');
  const launchDir = world.path.join(db.DATA_DIR, 'opencode-launch');
  assert.equal(world.fs.readdirSync(launchDir).length, 2, 'its launch folder, until its exit');
  terminal.exit();
  assert.deepEqual(world.fs.readdirSync(launchDir), ['opencode-launch.sh']);
  tools.started = (...args) => { started(...args); return Promise.resolve({ ok: true }); };
  assert.equal((await app.open('m3', { runtime: 'opencode', projectId: 'p1', opencodeModel: 'p/m' })).ok, true);
  assert.equal(db.getMeta('m3').projectId, 'p1', 'one that could be set is filed as usual');
  assert.ok(app.sessionOf('m3').opencode);
  assert.deepEqual(app.errors, []);
});

inApp('a chosen OpenCode model is checked with its service before the start: a wrong name is refused, and nothing is started or left', async (world) => {
  const { db, folders, fs, path } = world;
  const app = await world.start();
  const tools = app.read('opencodeTools');
  const { checkChoice } = tools;
  const sentence = 'OpenCode has no model named "p/nope" for this folder. Available: p/m.';
  const asked = [];
  tools.checkChoice = async (input) => { asked.push(world.plain(input)); return { error: sentence }; };
  const launchDir = path.join(db.DATA_DIR, 'opencode-launch');
  const launchFolders = () => (fs.existsSync(launchDir) ? fs.readdirSync(launchDir).filter(name => name !== 'opencode-launch.sh') : []);
  const before = app.started.length;
  const refused = await app.handlers['open-terminal'](null, 'm-wrong', folders.app, true, { runtime: 'opencode', projectId: 'p1', opencodeModel: 'p/nope' });
  assert.deepEqual(world.plain(refused), { ok: false, error: sentence });
  assert.equal(app.started.length, before, 'nothing started');
  assert.deepEqual([app.activeSessions.has('m-wrong'), launchFolders(), db.getMeta('m-wrong')?.projectId ?? null], [false, [], null]);
  assert.equal(asked.length, 1);
  assert.match(asked[0].launchId, /^ses_/, 'the id OpenCode will have');
  assert.deepEqual([asked[0].projectPath, asked[0].isNew, asked[0].options.opencodeModel, asked[0].shell], [folders.app, true, 'p/nope', '/bin/sh']);

  // Checked: plan gets what the service said, and the start waits for it.
  tools.checkChoice = async (input) => { asked.push(world.plain(input)); return { model: 'p/m', variant: 'high', isChecked: true }; };
  const { plan, started } = tools;
  const planned = [];
  tools.plan = (input) => { planned.push(world.plain(input)); return plan(input); };
  tools.started = (...args) => { started(...args); return Promise.resolve({ ok: true }); };
  assert.equal((await app.open('m-ok', { runtime: 'opencode', projectId: 'p1', opencodeEffort: 'high' })).ok, true);
  assert.deepEqual(planned.at(-1).choice, { model: 'p/m', variant: 'high', isChecked: true });
  assert.ok(app.started.at(-1).args.at(-1).includes("' required "));

  // Without a model or an effort, nothing is asked, as before.
  const count = asked.length;
  assert.equal((await app.open('m-none', { runtime: 'opencode', projectId: 'p1' })).ok, true);
  assert.equal(asked.length, count);
  assert.equal(planned.at(-1).choice, null);

  // A start by another session in a folder with OpenCode settings: R81's sentence, from the check before the start
  // (opencode-tools.test.js: before any request names the folder), and nothing started.
  tools.checkChoice = checkChoice;
  fs.writeFileSync(path.join(folders.app, 'opencode.json'), '{}');
  const launch = { launchedBy: 'lead', squadId: 'sq', squadName: 'one' };
  const startedBefore = app.started.length;
  const r81 = await app.handlers['open-terminal'](null, 'm-r81', folders.app, true, { runtime: 'opencode', launch, opencodeModel: 'p/m' });
  assert.deepEqual(world.plain(r81), { ok: false, error: `The folder ${folders.app} or a folder above it has OpenCode settings, so a session cannot start OpenCode there. Start Claude or Codex instead.` });
  assert.deepEqual([app.started.length, app.activeSessions.has('m-r81'), launchFolders().length], [startedBefore, false, 2], 'only the two that run');
  fs.rmSync(path.join(folders.app, 'opencode.json'));
  for (const id of ['m-ok', 'm-none']) await app.exit(id);
  assert.deepEqual(launchFolders(), []);
  assert.deepEqual(app.errors, []);
});

inApp('a required start whose session gets its real id during the wait is filed, linked and counted under that id', async (world) => {
  const { db, projects } = world;
  const app = await world.start();
  const schedule = projects.createSchedule({ name: 'oc', prompt: 'Scheduled', projectId: 'p1', cli: 'opencode', every: 'day' }).schedule.id;
  // OpenCode writes the row while the app waits for the model to be set: resolvePendingLaunches re-keys the session.
  const { getHarness } = app.context;
  app.context.getHarness = id => ({ ...getHarness(id), readLaunchSignals: sid => ({ sessionId: sid }) });
  const tools = app.read('opencodeTools');
  const { started } = tools;
  tools.started = (key, session, plan) => {
    started(key, session, plan);
    return (async () => {
      await world.turn();
      app.context.resolvePendingLaunches([session.pendingLaunch.tag], 'opencode');
      return { ok: true };
    })();
  };
  const launch = { launchedBy: 'lead', squadId: 'squad-1', squadName: 'opencode-1' };
  const launched = await app.read('sessionLauncher').launch({
    mode: 'new', projectPath: world.folders.app, projectId: 'p1', runtime: 'opencode', initialPrompt: 'Do it', scheduleId: schedule,
    planItem: { file: 'plan', itemText: 'Phase 1' }, options: { opencodeModel: 'p/m' },
  }, { launch });
  assert.equal(launched.error, undefined);
  const realId = app.inputs.at(-1).sessionId; // the id OpenCode was started on, which the row now has
  assert.equal(app.activeSessions.get(realId)?.realSessionId, realId, 're-keyed during the wait');
  const meta = db.getMeta(realId);
  assert.deepEqual([meta?.projectId, meta?.launchedBy, meta?.squadId, meta?.squadName], ['p1', 'lead', 'squad-1', 'opencode-1']);
  assert.deepEqual(db.listPlanLinks('p1').map(link => link.sessionId), [realId]);
  assert.equal(db.getSchedule(schedule).lastSessionId, realId);
  assert.deepEqual(app.errors, []);
});

inApp('an OpenCode session that herdr-core kept is tracked again at the next start, and its end lets everything go', async (world) => {
  const { db, path, fs } = world;
  const first = await world.start({ engine: 'hc' });
  await first.open('oc-kept', { runtime: 'opencode', projectId: 'p1' });
  const openCodeId = first.inputs.at(-1).sessionId;
  const launchFolder = first.sessionOf('oc-kept').opencode.launchFolder;
  assert.equal(fs.existsSync(launchFolder), true);
  await first.crash();

  const again = await world.start({ engine: 'hc' });
  const kept = again.sessionOf('oc-kept');
  assert.equal(kept.opencode.openCodeId, openCodeId, 'still waiting for its row: its chosen id');
  assert.equal(kept.opencode.tools, true);
  assert.equal(fs.existsSync(launchFolder), false, 'the old launch folder is gone');
  assert.deepEqual(fs.readdirSync(path.join(db.DATA_DIR, 'opencode-launch')), ['opencode-launch.sh']);
  await again.exit('oc-kept');
  assert.equal(kept.opencode, null);
  assert.deepEqual(again.errors, []);
});

plainTest('every way a setting is saved, and every change OpenCode records, reaches the OpenCode sessions', () => {
  const main = fs.readFileSync(path.join(DESKTOP, 'main.js'), 'utf8');
  const between = (from, to) => main.slice(main.indexOf(from), main.indexOf(to, main.indexOf(from)));
  for (const [where, body] of [
    ['set-setting', between("ipcMain.handle('set-setting'", "ipcMain.handle('delete-setting'")],
    ['delete-setting', between("ipcMain.handle('delete-setting'", '// --- Scheduled tasks ---')],
    ['remove-project, which deletes its settings', between("ipcMain.handle('remove-project'", 'notifyRendererProjectsChanged();')],
    ['the patcher, for the panel and a phone', between('const settingsPatcher = createSettingsPatcher({', "ipcMain.handle('patch-setting'")],
  ]) assert.match(body, /(setSetting\(key, value\)|deleteSetting\(key\)|deleteSetting\('project:' \+ projectPath\));\n\s+opencodeTools\.settingsChanged\(\);/, where);
  assert.match(between('function startDatabaseWatcher(', 'function startHarnessWatchers('), /if \(h\.id === 'opencode'\) opencodeTools\.checkMoves\(\);/);
  assert.equal(main.split("addSink((channel, args) => {\n  if (channel === 'session-detected') opencodeTools.rekey(...args);").length, 2);
});
