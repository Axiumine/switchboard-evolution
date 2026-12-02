// Switchboard's tools with a real OpenCode (design 5b; client-mcp report,
// "Tests to write", point 10), and what the app asks its service about a
// session: its state, its stop and its model and effort (design 5c). Off unless asked:
//   SWITCHBOARD_TEST_OPENCODE=1 node --test test/opencode-real.test.js
// Run it in a throwaway Linux container without network (--network none),
// never on a computer that has the user's OpenCode data: OpenCode 2 can
// convert a database it finds.
//
// What it needs:
//   - OpenCode 2.4.1 or newer: $OPENCODE_BIN (an absolute path), or else the
//     first `opencode` on PATH;
//   - `script` (util-linux), which gives each TUI a terminal; the tests of the
//     TUI are skipped without it;
//   - /bin/sh, Node 22 or newer, and the app's node_modules (`ws`);
//   - SWITCHBOARD_TEST_OPENCODE_SLOW=1 adds a call of 590 s (about 10 minutes);
//   - OpenCode's own component for shell commands, opencode-pty, working: the
//     tests of states and stops run a command and fail at once, saying so,
//     when OpenCode falls back to spawning the command itself.
//
// What it changes: only one temporary folder that it creates (under $TMPDIR),
// with HOME, the XDG folders, the app's data folder and a Git repository in
// it. Every OpenCode process gets that HOME and those XDG folders, a minimal
// environment, and a fake model on 127.0.0.1 as its only provider. At the end
// it stops the service and every process it started, and removes the folder.
// $OPENCODE_TEST_PORT, if set, is the service's port.
//
// The app's side is the real one: opencode-tools.js with the service, the
// host, the caller, the sessions, the launch script and the code graph, over a
// fake control core that answers every tool with the id of the session that
// called it. In place of codebase-memory-mcp, a small stdio MCP server
// (fakeGraphServer) records where it starts and each call.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const isAsked = process.env.SWITCHBOARD_TEST_OPENCODE === '1';
const LIMIT_MS = 60_000;

function findOpencode() {
  if (process.env.OPENCODE_BIN) return path.isAbsolute(process.env.OPENCODE_BIN) ? process.env.OPENCODE_BIN : null;
  const found = spawnSync('/bin/sh', ['-c', 'command -v opencode'], { encoding: 'utf8' }).stdout.trim();
  return found.startsWith('/') ? found : null;
}
const OPENCODE = isAsked ? findOpencode() : null;
const SCRIPT_CMD = isAsked ? spawnSync('/bin/sh', ['-c', 'command -v script'], { encoding: 'utf8' }).stdout.trim() : '';
const skip = !isAsked ? 'set SWITCHBOARD_TEST_OPENCODE=1 to run against a real OpenCode, in a container'
  : !OPENCODE ? 'no opencode: set OPENCODE_BIN or put it on PATH' : false;
const skipTui = skip || (!SCRIPT_CMD.startsWith('/') && 'no `script` (util-linux) to give the TUI a terminal');

const sleep = ms => new Promise((resolve) => { setTimeout(resolve, ms); });
async function until(condition, what, ms = LIMIT_MS) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await condition();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`not in time: ${what}`);
    await sleep(100);
  }
}

// --- A fake model, OpenAI's chat completions, streamed ---

/** The JSON-schema object for a tool's arguments, filled with the first allowed value of each required field. */
function fill(schema, text) {
  const args = {};
  for (const key of schema?.required ?? []) {
    const property = schema.properties?.[key] ?? {};
    args[key] = property.enum ? property.enum[0] : property.type === 'string' ? text : property.type === 'number' ? 1 : property.type === 'boolean' ? false : {};
  }
  return args;
}

/**
 * `plans` says what each session's first answer is: 'call' (one of
 * Switchboard's tools), 'subagent' (OpenCode's own tool for one), or 'wait' (a
 * long call). Every other request gets text. Each request is kept.
 */
async function startFakeModel(t) {
  const requests = [];
  const plans = new Map();
  // The name is the app's, once it is known. `otherPlan` is for the sessions without a plan of their own (subagents).
  const model = { requests, plans, serverName: null, port: null, otherPlan: 'call', command: 'sleep 120' };
  const toolCall = (body, sessionId) => {
    const tools = body.tools ?? [];
    const named = name => tools.find(tool => tool.function?.name === name);
    const plan = plans.get(sessionId) ?? model.otherPlan;
    if (plan === 'text') return null;
    if (plan === 'question') {
      // OpenCode's question tool: a form that waits for the user.
      const tool = named('question');
      if (!tool) return null;
      return { name: 'question', args: { questions: [{ header: 'Pick', question: 'Which one?', multiple: false, options: [{ label: 'A', description: 'The first' }, { label: 'B', description: 'The second' }] }] } };
    }
    if (plan === 'shell') {
      // OpenCode's own shell tool, which runs the command through opencode-pty.
      const tool = named('bash') ?? named('shell');
      if (!tool) return null;
      const args = fill(tool.function.parameters, 'Wait');
      args.command = model.command;
      return { name: tool.function.name, args };
    }
    if (plan === 'graph') {
      // The code graph's tool (fakeGraphServer), by its direct name or through Code Mode.
      const direct = tools.find(tool => /graph_ping$/.test(tool.function?.name ?? ''));
      if (direct) return { name: direct.function.name, args: {} };
      const execute = named('execute');
      if (!execute) return null;
      const [codeField] = execute.function.parameters?.required ?? ['code'];
      const code = "const key = Object.keys(tools).find(name => name.replace(/[^a-z]/gi, '').toLowerCase().startsWith('codebasememorymcp')); return await tools[key].graph_ping({});";
      return { name: 'execute', args: { [codeField]: code } };
    }
    if (plan === 'subagent') {
      // OpenCode 2.4.1 and 2.4.3 call it `subagent`, with `agent`, `description` and `prompt` (and `model`).
      const tool = named('subagent') ?? named('task');
      if (!tool) return null;
      const args = fill(tool.function.parameters, 'Call list_sessions of Switchboard, then stop.');
      if ('agent' in args) args.agent = tool.function.parameters.properties?.agent?.enum?.[0] ?? 'general';
      return { name: tool.function.name, args };
    }
    const action = plan === 'wait' ? 'wait_for_sessions' : 'list_sessions';
    const input = plan === 'wait' ? { sessionIds: ['ses_none'], timeoutSeconds: 1 } : {};
    const direct = named(`${model.serverName}_${action}`);
    if (direct) return { name: direct.function.name, args: input };
    const execute = named('execute');
    if (!execute) return null;
    const [codeField] = execute.function.parameters?.required ?? ['code'];
    return { name: 'execute', args: { [codeField]: `return await tools.${model.serverName}.${action}(${JSON.stringify(input)});` } };
  };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
    const sessionId = req.headers['x-opencode-session-id'] ?? null;
    requests.push({ sessionId, path: req.url, body });
    const last = body.messages?.at(-1);
    const call = last?.role === 'tool' || !(body.tools?.length) ? null : toolCall(body, sessionId);
    const delta = call
      ? { role: 'assistant', tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] }
      : { role: 'assistant', content: body.tools?.length ? 'Done.' : 'A title' };
    const chunk = (choice) => ({ id: `fake-${requests.length}`, object: 'chat.completion.chunk', created: 0, model: 'fake', choices: [choice] });
    if (body.stream === false) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'fake', object: 'chat.completion', created: 0, model: 'fake', choices: [{ index: 0, message: delta, finish_reason: call ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    res.write(`data: ${JSON.stringify(chunk({ index: 0, delta, finish_reason: null }))}\n\n`);
    res.write(`data: ${JSON.stringify({ ...chunk({ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }), usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  model.port = server.address().port;
  return model;
}

// --- An isolated OpenCode ---

/** HOME, the XDG folders and a repository in a new folder, with a configuration whose only model is the fake one. */
function isolate(t, modelPort) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oc-real-')));
  const at = (...parts) => path.join(root, ...parts);
  for (const dir of ['home', 'config/opencode', 'data', 'state', 'cache', 'tmp', 'app-data', 'repo', 'repo/sub', 'other']) fs.mkdirSync(at(dir), { recursive: true });
  fs.writeFileSync(at('config/opencode/opencode.json'), JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    autoupdate: false,
    share: 'disabled',
    model: 'fake/fake',
    small_model: 'fake/fake',
    provider: {
      fake: {
        npm: '@ai-sdk/openai-compatible',
        name: 'Fake',
        options: { baseURL: `http://127.0.0.1:${modelPort}/v1`, apiKey: 'fake' },
        // Each with its efforts (OpenCode's variants), for the model and effort of design 5c.
        models: {
          fake: { name: 'Fake', tool_call: true, variants: { low: {}, high: {} } },
          fake2: { name: 'Fake 2', tool_call: true, variants: { quick: {}, deep: {} } },
        },
      },
    },
  }, null, 2));
  fs.writeFileSync(at('repo/README.md'), '# A demo project\n');
  execFileSync('git', ['init', '-q'], { cwd: at('repo') });
  const env = {
    PATH: `${path.dirname(OPENCODE)}:/usr/local/bin:/usr/bin:/bin`, HOME: at('home'), TMPDIR: at('tmp'), LANG: 'C.UTF-8',
    // As in the app's terminals (open-terminal): OpenCode then prints in colour, even into a pipe.
    TERM: 'xterm-256color', SHELL: '/bin/sh', FORCE_COLOR: '3',
    XDG_CONFIG_HOME: at('config'), XDG_DATA_HOME: at('data'), XDG_STATE_HOME: at('state'), XDG_CACHE_HOME: at('cache'),
    OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1',
    // Only the configured models: OpenCode's own free ones would come first in its lists.
    OPENCODE_DISABLE_FREE_MODELS: '1',
  };
  const children = new Set();
  // OpenCode's own commands run in another folder than the sessions': a list that answered for one folder only would show.
  const opencode = (args, ms = 20_000) => spawnSync(OPENCODE, args, { env, cwd: at('other'), encoding: 'utf8', timeout: ms, killSignal: 'SIGKILL', input: '' });
  /** What OpenCode prints, read as the launch script reads it: without colour. */
  const said = args => spawnSync(OPENCODE, args, { env: { ...env, NO_COLOR: '1', FORCE_COLOR: '0' }, cwd: at('other'), encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL', input: '' })
    .stdout.replace(/\x1b\[[0-9;]*m/g, '').trim();
  t.after(async () => {
    // Each TUI is the leader of its own process group: the group goes, by its id.
    for (const child of children) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
    let servicePid = null;
    try { servicePid = JSON.parse(fs.readFileSync(at('state', 'opencode', 'service.json'), 'utf8')).pid; } catch {}
    opencode(['service', 'stop']);
    await sleep(500);
    if (Number.isSafeInteger(servicePid)) { try { process.kill(servicePid, 'SIGKILL'); } catch {} }
    fs.rmSync(root, { recursive: true, force: true });
  });
  if (process.env.OPENCODE_TEST_PORT) opencode(['service', 'set', 'port', process.env.OPENCODE_TEST_PORT]);
  return { root, at, env, opencode, said, children };
}

/**
 * In place of codebase-memory-mcp: a stdio MCP server with one tool,
 * graph_ping, that writes a line into `marker` when it starts (its folder, and
 * the names of its CBM_ variables) and at each call. `who` tells two apart.
 */
function fakeGraphServer(world, who) {
  const file = world.at(`${who}-graph.js`);
  const marker = world.at(`${who}-graph.jsonl`);
  fs.writeFileSync(file, `
const fs = require('node:fs');
const readline = require('node:readline');
const marker = process.argv[2];
fs.appendFileSync(marker, JSON.stringify({ started: process.cwd(), cbm: Object.keys(process.env).filter(name => name.startsWith('CBM_')) }) + '\\n');
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let message = null;
  try { message = JSON.parse(line); } catch { return; }
  if (message.id === undefined) return;
  const { id, method, params } = message;
  if (method === 'initialize') return send({ id, result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: '${who}-graph', version: '0.0.0' } } });
  if (method === 'tools/list') return send({ id, result: { tools: [{ name: 'graph_ping', description: 'Answers with the name of this server.', inputSchema: { type: 'object', properties: {} } }] } });
  if (method === 'tools/call') {
    fs.appendFileSync(marker, JSON.stringify({ call: params?.name }) + '\\n');
    return send({ id, result: { content: [{ type: 'text', text: '${who}' }] } });
  }
  if (method === 'ping') return send({ id, result: {} });
  return send({ id, error: { code: -32601, message: 'Method not found' } });
});
`);
  const lines = () => (fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []);
  return {
    command: [process.execPath, file, marker],
    starts: () => lines().filter(line => line.started),
    calls: () => lines().filter(line => line.call),
  };
}

/** The servers GET /api/mcp lists for a folder: { name: status }. */
async function listedIn(service, folder) {
  const { status, body } = await service.request('GET', '/api/mcp', { directory: folder });
  assert.equal(status, 200);
  return Object.fromEntries((body?.data ?? []).map(server => [server.name, server.status?.status]));
}

/** The app's side: opencode-tools.js over a fake core that answers with the caller's id. */
function appSide(world, { waitMs = 0, agentSessions = true } = {}) {
  // The harness reads OpenCode's database from this process's environment.
  process.env.XDG_DATA_HOME = world.env.XDG_DATA_HOME;
  delete process.env.OPENCODE_DB;
  const { createOpencodeTools } = require('../opencode-tools');
  const { createRpcHandler } = require('../session-control-mcp');
  const { TOOLS } = require('../session-control-tools');
  const calls = [];
  const control = {
    tools: () => TOOLS,
    async call(callerId, name, args, { signal }) {
      calls.push({ callerId, name, args });
      if (name === 'wait_for_sessions' && waitMs) await new Promise((resolve) => { const timer = setTimeout(resolve, waitMs); signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }); });
      return { ok: true, value: { callerId, name } };
    },
  };
  const log = { lines: [] };
  for (const level of ['info', 'warn', 'error', 'debug']) log[level] = (...args) => log.lines.push(`${level} ${args.map(String).join(' ')}`);
  const sessions = new Map();
  const texts = new Set(); // the database's record of which sessions have the instructions (db.js opencodeText)
  const refused = []; // R81: sessions refused after their start (none here: no session is started by another one)
  const tools = createOpencodeTools({
    dataDir: world.at('app-data'), home: world.env.HOME, env: world.env,
    harness: () => require('../harnesses').getHarness('opencode'),
    handleRpc: createRpcHandler({ control, log, appVersion: '0.0.0-test' }),
    checkCaller: id => ({ ok: true, callerId: id }),
    settingsFor: () => ({ agentSessions }),
    sessions, emit: () => {}, log,
    texts: { has: id => texts.has(id), set: (id, written) => (written ? texts.add(id) : texts.delete(id)) },
    refuse: (key, session, sentence) => refused.push([key, sentence]),
  });
  return { tools, calls, sessions, log, texts, refused };
}

/**
 * Start a session as open-terminal does: plan, the command through the launch
 * script in a terminal, then started. `output` is what the terminal shows, OSC
 * records included. `choice` is checkChoice's, for a chosen model or effort.
 */
function startTui(world, app, { key, folder = world.at('repo'), prompt = 'Task:\nDo it', options = {}, isNew = true, launchId = null, choice = null, graph = null }) {
  const opencodeHarness = require('../harnesses').getHarness('opencode');
  launchId = launchId ?? opencodeHarness.newSessionId();
  const decided = app.tools.plan({ launchId, projectPath: folder, isNew, options, shell: '/bin/sh', choice, graph });
  assert.ok(decided.script, `it starts through the script: ${decided.error ?? ''}`);
  const args = opencodeHarness.buildLaunchArgs({ sessionId: launchId, isNew, options: { ...options, initialPrompt: prompt } });
  const command = app.tools.command(decided, { shell: '/bin/sh', binary: OPENCODE, args, customArgs: '', preLaunchCmd: '' });
  const child = spawn(SCRIPT_CMD, ['-qfec', command, '/dev/null'], { cwd: folder, env: world.env, detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
  world.children.add(child);
  const output = { text: '' };
  child.stdout.on('data', (chunk) => { output.text += chunk.toString('utf8'); });
  const session = { projectPath: folder, runtime: 'opencode', exited: false, pty: {}, pendingLaunch: isNew ? { tag: launchId } : null };
  app.sessions.set(key, session);
  const prepared = app.tools.started(key, session, decided) ?? null;
  return { key, launchId, child, session, decided, prepared, output };
}

/**
 * End a TUI as a closed terminal does, and let the app know. util-linux `script`
 * blocks SIGHUP; its end closes the TUI's terminal, as a closed window does.
 */
function endTui(world, app, launch) {
  try { process.kill(-launch.child.pid, 'SIGKILL'); } catch {}
  world.children.delete(launch.child);
  launch.session.exited = true;
  app.tools.exited(launch.session);
}

/** The service as the app reads it, for what the tests check besides the app. */
function serviceOf(world) {
  const { createOpencodeService } = require('../opencode-service');
  return createOpencodeService({ stateHome: world.at('state'), log: { info() {} } });
}

/** The shared service, started from another folder than the sessions' (as a user's usually is), and found. */
async function startService(world) {
  assert.equal(world.opencode(['service', 'start']).status, 0);
  const service = serviceOf(world);
  await until(async () => (await service.discover()).ok, 'the service');
  return service;
}

/** The status records a TUI wrote, as the app reads them (cli-state.js, harnesses/opencode.js). */
function recordsIn(text) {
  const { takeStatusRecords } = require('../cli-state');
  const opencodeHarness = require('../harnesses').getHarness('opencode');
  return takeStatusRecords(text).reports.map(payload => opencodeHarness.parseStatusReport(payload)).filter(Boolean);
}

/**
 * opencode-pty runs the shell commands: OpenCode says in its log when it is not
 * there and spawns them itself ("process daemon unavailable; spawning shell
 * command instead"), as it did in the parity report's sandbox.
 */
function assertPtyWorks(world) {
  const logs = [];
  const look = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const at = path.join(dir, entry.name);
      if (entry.isDirectory()) look(at);
      else if (entry.isFile() && entry.name.endsWith('.log')) logs.push(at);
    }
  };
  for (const dir of [world.at('data', 'opencode'), world.at('state', 'opencode')]) look(dir);
  assert.ok(logs.length > 0, "OpenCode's log was not found: the test cannot tell whether opencode-pty runs");
  const text = logs.map(file => fs.readFileSync(file, 'utf8')).join('\n');
  assert.equal(/process daemon unavailable/.test(text), false, 'the opencode-pty component did not run: OpenCode spawned the command itself');
}

const callsOf = (app, key) => app.calls.filter(call => call.callerId === key);

// --- The tests ---

test('the service is found and checked, has the route, and the app never starts it', { skip, timeout: 120_000 }, async (t) => {
  const model = await startFakeModel(t);
  const world = isolate(t, model.port);
  const { createOpencodeService } = require('../opencode-service');
  const service = createOpencodeService({ stateHome: world.at('state'), log: { info() {} } });
  assert.deepEqual(await service.discover(), { ok: false, reason: 'missing' }, 'nothing until the session shell starts it');
  // "opencode v2.4.1": the registration has the number alone.
  const version = world.said(['--version']).split(/\s+/).at(-1).replace(/^v/, '');
  assert.equal(world.said(['service', 'get', 'disabled']), 'false');
  assert.equal(world.opencode(['service', 'start']).status, 0);
  const found = await until(async () => { const answer = await service.discover(); return answer.ok && answer; }, 'the service');
  assert.equal(found.version, version);
  assert.equal(await service.supportsClientMcp(), 'yes');
  const registration = world.at('state', 'opencode', 'service.json');
  assert.equal(fs.statSync(registration).mode & 0o777, 0o600);
});

test('a first turn through the launch script, in two TUIs of one folder: each call is its own session, with the instructions', { skip: skipTui, timeout: 180_000 }, async (t) => {
  const model = await startFakeModel(t);
  const world = isolate(t, model.port);
  const name = require('../opencode-tools').serverName(world.at('app-data'), world.env.HOME);
  model.serverName = name;
  const app = appSide(world);
  t.after(() => app.tools.close());
  const first = startTui(world, app, { key: 'window-1' });
  const second = startTui(world, app, { key: 'window-2' });
  await until(() => callsOf(app, 'window-1').length && callsOf(app, 'window-2').length, 'a call from each session', 90_000);
  // Each call was made as its own session, before OpenCode had a row for it (the keys are the temporary ones).
  assert.deepEqual(callsOf(app, 'window-1').map(call => call.name), ['list_sessions']);
  assert.deepEqual(callsOf(app, 'window-2').map(call => call.name), ['list_sessions']);
  const { INSTRUCTIONS } = require('../session-control-tools');
  for (const launch of [first, second]) {
    const own = model.requests.filter(request => request.sessionId === launch.launchId);
    assert.ok(own.length > 0, `requests of ${launch.launchId}`);
    const firstRequest = JSON.stringify(own[0].body);
    assert.ok(firstRequest.includes(INSTRUCTIONS.split('\n')[0].slice(0, 60)), 'the instructions are in the first request');
    assert.ok(firstRequest.includes(name), 'and so are the tools, under their name');
  }
  assert.deepEqual(app.log.lines.filter(line => line.startsWith('error')), []);
  assert.deepEqual([...app.texts].sort(), [first.launchId, second.launchId].sort(), 'both texts are recorded');
});

test('a subagent acts as its main session', { skip: skipTui, timeout: 180_000 }, async (t) => {
  const model = await startFakeModel(t);
  const world = isolate(t, model.port);
  const name = require('../opencode-tools').serverName(world.at('app-data'), world.env.HOME);
  model.serverName = name;
  const app = appSide(world);
  t.after(() => app.tools.close());
  const opencodeHarness = require('../harnesses').getHarness('opencode');
  const main = startTui(world, app, { key: 'main' });
  model.plans.set(main.launchId, 'subagent');
  await until(() => callsOf(app, 'main').length, 'a call from the subagent', 120_000);
  const children = model.requests.map(request => request.sessionId).filter(id => id && id !== main.launchId);
  assert.ok(children.length > 0, 'a subagent made requests');
  assert.equal(opencodeHarness.parentSessionId(children[0]), main.launchId);
  assert.equal(app.calls.every(call => call.callerId === 'main'), true);
});

test('after the service restarts, the folder is connected again and a new session has the tools in its first turn', { skip: skipTui, timeout: 240_000 }, async (t) => {
  const model = await startFakeModel(t);
  const world = isolate(t, model.port);
  const name = require('../opencode-tools').serverName(world.at('app-data'), world.env.HOME);
  model.serverName = name;
  const app = appSide(world);
  t.after(() => app.tools.close());
  startTui(world, app, { key: 'before' });
  await until(() => callsOf(app, 'before').length, 'a call before the restart', 90_000);
  assert.equal(world.opencode(['service', 'restart'], 30_000).status, 0);
  startTui(world, app, { key: 'after' });
  await until(() => callsOf(app, 'after').length, 'a call after the restart', 120_000);
});

test('a call may last 590 s: OpenCode cuts at 600 s, and the tools wait 570 s at most', {
  skip: skipTui || (process.env.SWITCHBOARD_TEST_OPENCODE_SLOW !== '1' && 'set SWITCHBOARD_TEST_OPENCODE_SLOW=1 for the 10-minute call'),
  timeout: 900_000,
}, async (t) => {
  const model = await startFakeModel(t);
  const world = isolate(t, model.port);
  const name = require('../opencode-tools').serverName(world.at('app-data'), world.env.HOME);
  model.serverName = name;
  const app = appSide(world, { waitMs: 590_000 });
  t.after(() => app.tools.close());
  const long = startTui(world, app, { key: 'long' });
  model.plans.set(long.launchId, 'wait');
  await until(() => callsOf(app, 'long').length, 'the long call', 120_000);
  const started = Date.now();
  await until(() => model.requests.some(request => request.sessionId === long.launchId && request.body.messages?.at(-1)?.role === 'tool'), 'its result', 700_000);
  assert.ok(Date.now() - started >= 580_000);
  const result = JSON.stringify(model.requests.filter(request => request.sessionId === long.launchId).at(-1).body.messages.at(-1));
  assert.ok(result.includes('wait_for_sessions'), result.slice(0, 500));
});

// --- States, stops, model and effort (design 5c) ---

test("states: each TUI's own records are its session's, and the service sees a question one waits for", { skip: skipTui, timeout: 240_000 }, async (t) => {
  const model = await startFakeModel(t);
  const world = isolate(t, model.port);
  model.serverName = require('../opencode-tools').serverName(world.at('app-data'), world.env.HOME);
  const app = appSide(world);
  t.after(() => app.tools.close());
  await startService(world);
  const quiet = startTui(world, app, { key: 'quiet' });
  model.plans.set(quiet.launchId, 'text');
  // Created but not prompted yet, a session is idle for the service: its turn first.
  await until(() => model.requests.some(request => request.sessionId === quiet.launchId && request.body.tools?.length), 'its first turn');
  await until(async () => (await app.tools.state('quiet')) === 'idle', 'the first one done');
  // The second asks the user a question: it waits for the answer.
  const asking = startTui(world, app, { key: 'asking' });
  model.plans.set(asking.launchId, 'question');
  await until(async () => (await app.tools.state('asking')) === 'waiting', 'a question is asked', 120_000);
  assert.equal(await app.tools.state('quiet'), 'idle', "another session's question is not this one's");
  // What the first TUI showed meanwhile: whatever its summary said, none of its own records said it worked or waited.
  const { isOwnStatusReport } = require('../cli-state');
  const own = recordsIn(quiet.output.text).filter(report => isOwnStatusReport(report, quiet.launchId));
  assert.equal(own.some(report => report.state === 'attention'), false, JSON.stringify(own));
  t.diagnostic(`the first TUI's records: ${JSON.stringify(recordsIn(quiet.output.text).map(({ state, id }) => [state, id]))}`);
  assert.equal(recordsIn(asking.output.text).some(report => report.id === asking.launchId && report.state === 'attention'), true,
    'the second says it waits, with its id');
  endTui(world, app, asking);
});

test('stop: a session and its subagent, which runs a command through opencode-pty, are stopped, and nothing is deleted', { skip: skipTui, timeout: 240_000 }, async (t) => {
  const model = await startFakeModel(t);
  const world = isolate(t, model.port);
  model.serverName = require('../opencode-tools').serverName(world.at('app-data'), world.env.HOME);
  const app = appSide(world);
  t.after(() => app.tools.close());
  const service = await startService(world);
  // Every permission approved by the open TUI (--auto), so the subagent's command runs.
  const main = startTui(world, app, { key: 'main', options: { dangerouslySkipPermissions: true } });
  model.plans.set(main.launchId, 'subagent');
  model.otherPlan = 'shell';
  const opencodeHarness = require('../harnesses').getHarness('opencode');
  const active = async () => Object.keys((await service.request('GET', '/api/session/active')).body?.data ?? {});
  const childId = await until(async () => (await active()).find(id => id !== main.launchId && opencodeHarness.parentSessionId(id) === main.launchId),
    'the subagent runs its command', 120_000);
  // Woken by its subagent's result, the main session must not start another one: OpenCode cannot stop that by interrupts.
  model.plans.set(main.launchId, 'text');
  // Its model request comes only once the command has ended: the command itself is looked for.
  await until(() => spawnSync('ps', ['-eo', 'args'], { encoding: 'utf8' }).stdout.split('\n').some(line => line.trim() === model.command), 'its command runs');
  await sleep(2000);
  assertPtyWorks(world);
  const stopped = await app.tools.stop('main', main.session);
  assert.equal(stopped.stopped, true, JSON.stringify(stopped));
  assert.ok(stopped.automations === 'not checked' || Number.isInteger(stopped.automations), JSON.stringify(stopped));
  const left = await active();
  assert.equal(left.includes(main.launchId) || left.includes(childId), false, `still active: ${left}`);
  for (const id of [main.launchId, childId]) assert.equal((await service.request('GET', `/api/session/${id}`)).status, 200, `${id} is still there`);
  const sleeping = spawnSync('ps', ['-eo', 'args'], { encoding: 'utf8' }).stdout.split('\n').filter(line => line.trim() === model.command);
  t.diagnostic(`the subagent's command after the stop: ${sleeping.length ? 'still running' : 'gone'}`);
  endTui(world, app, main);
});

test('model and effort: a new session gets them in its one POST, a resumed one before its TUI opens, and wrong names are refused', { skip: skipTui, timeout: 240_000 }, async (t) => {
  const model = await startFakeModel(t);
  const world = isolate(t, model.port);
  model.serverName = require('../opencode-tools').serverName(world.at('app-data'), world.env.HOME);
  const app = appSide(world);
  t.after(() => app.tools.close());
  const service = await startService(world);
  const folder = world.at('repo');
  const opencodeHarness = require('../harnesses').getHarness('opencode');
  const check = (options, more = {}) => app.tools.checkChoice({ launchId: opencodeHarness.newSessionId(), projectPath: folder, isNew: true, options, shell: '/bin/sh', ...more });
  assert.deepEqual(await check({ opencodeModel: 'fake/nope' }), { error: 'OpenCode has no model named "fake/nope" for this folder. Available: fake/fake, fake/fake2.' });
  const wrongEffort = await check({ opencodeModel: 'fake/fake2', opencodeEffort: 'nope' });
  assert.match(wrongEffort.error, /^The model "fake\/fake2" has no effort named "nope"\. Available: (quick, deep|deep, quick)\.$/);
  // A new session: checked before its start, then created with them.
  const options = { opencodeModel: 'fake/fake2', opencodeEffort: 'deep' };
  const launchId = opencodeHarness.newSessionId();
  const choice = await check(options, { launchId });
  assert.deepEqual(choice, { model: 'fake/fake2', variant: 'deep', isChecked: true });
  const created = startTui(world, app, { key: 'new', options, launchId, choice });
  model.plans.set(launchId, 'text');
  assert.deepEqual(await created.prepared, { ok: true });
  await until(() => model.requests.some(request => request.sessionId === launchId), 'its first request', 90_000);
  assert.equal(model.requests.find(request => request.sessionId === launchId).body.model, 'fake2');
  const info = async id => (await service.request('GET', `/api/session/${id}`)).body?.data?.model;
  assert.deepEqual(await info(launchId), { providerID: 'fake', id: 'fake2', variant: 'deep' });
  await until(async () => (await app.tools.state('new')) === 'idle', 'its turn is over');
  endTui(world, app, created);
  // Resumed with an effort alone: its own model, set before the TUI opens.
  const resumeChoice = await check({ opencodeEffort: 'quick' }, { launchId, isNew: false });
  assert.deepEqual(resumeChoice, { model: 'fake/fake2', variant: 'quick', isChecked: true });
  const resumed = startTui(world, app, { key: launchId, options: { opencodeEffort: 'quick' }, launchId, isNew: false, choice: resumeChoice });
  assert.deepEqual(await resumed.prepared, { ok: true });
  assert.deepEqual(await info(launchId), { providerID: 'fake', id: 'fake2', variant: 'quick' });
  endTui(world, app, resumed);
  // While it works, its model is not changed.
  const busy = startTui(world, app, { key: 'busy', options: { dangerouslySkipPermissions: true } });
  model.plans.set(busy.launchId, 'shell');
  await until(async () => (await app.tools.state('busy')) === 'working', 'it works', 120_000);
  assert.deepEqual(await check({ opencodeModel: 'fake/fake2' }, { launchId: busy.launchId, isNew: false }),
    { error: 'Switchboard could not set the model for this OpenCode session, so it was not started.' });
  assert.notEqual((await info(busy.launchId))?.id, 'fake2', 'its model is as it was');
  await app.tools.stop('busy', busy.session);
  endTui(world, app, busy);
});

// --- The code graph (design 5d) ---

test("the code graph: with the tools off, added for the session's folder before its first turn, started there, back after a restart, and taken away when it is turned off", { skip: skipTui, timeout: 300_000 }, async (t) => {
  const model = await startFakeModel(t);
  const world = isolate(t, model.port);
  const app = appSide(world, { agentSessions: false });
  t.after(() => app.tools.close());
  const graph = fakeGraphServer(world, 'app');
  const server = { name: 'codebase-memory-mcp', config: { type: 'local', command: graph.command } };
  const first = startTui(world, app, { key: 'graph-1', graph: server });
  assert.ok(first.decided.script, 'the graph alone starts through the script');
  model.plans.set(first.launchId, 'graph');
  await until(() => graph.calls().length, 'a call of the first turn to the graph', 120_000);
  // Its first request had the graph's tool: the script waited for it.
  const firstRequest = JSON.stringify(model.requests.find(request => request.sessionId === first.launchId)?.body ?? {});
  assert.ok(firstRequest.includes('graph_ping'), 'the graph is in the first request');
  const [started] = graph.starts();
  assert.equal(started.started, world.at('repo'), "it starts in the session's folder");
  assert.deepEqual(started.cbm, [], 'no CBM_CACHE_DIR, nor any other CBM_ variable');
  const service = serviceOf(world);
  assert.equal((await listedIn(service, world.at('repo')))['codebase-memory-mcp'], 'connected');
  assert.equal((await listedIn(service, world.at('other')))['codebase-memory-mcp'], undefined, 'for that folder only');

  // A restart loses it; the app adds it again while the session is open, and a new session has it at once.
  assert.equal(world.opencode(['service', 'restart'], 30_000).status, 0);
  await until(async () => (await service.discover()).ok, 'the service after its restart', 30_000);
  await until(async () => (await listedIn(service, world.at('repo')))['codebase-memory-mcp'] === 'connected', 'the graph back after the restart', 30_000);
  const second = startTui(world, app, { key: 'graph-2', graph: server });
  model.plans.set(second.launchId, 'graph');
  const before = graph.calls().length;
  await until(() => graph.calls().length > before, 'a call after the restart', 120_000);

  // Turned off: what the app added goes.
  app.tools.graphOff([world.at('repo')]);
  await until(async () => (await listedIn(service, world.at('repo')))['codebase-memory-mcp'] === undefined, 'the graph taken away', 30_000);
  assert.deepEqual(app.log.lines.filter(line => line.startsWith('error')), []);
});

test("a user's codebase-memory-mcp, in their own configuration or the project's, stays theirs: nothing is added, and turning the graph off removes nothing", { skip: skipTui, timeout: 300_000 }, async (t) => {
  const model = await startFakeModel(t);
  const world = isolate(t, model.port);
  const app = appSide(world, { agentSessions: false });
  t.after(() => app.tools.close());
  const ours = fakeGraphServer(world, 'app');
  const theirs = fakeGraphServer(world, 'user');
  const server = { name: 'codebase-memory-mcp', config: { type: 'local', command: ours.command } };
  const globalFile = world.at('config', 'opencode', 'opencode.json');
  const userConfig = JSON.parse(fs.readFileSync(globalFile, 'utf8'));
  const service = serviceOf(world);
  for (const [where, file, config] of [
    ['their own configuration', globalFile, { ...userConfig, mcp: { servers: { 'codebase-memory-mcp': { type: 'local', command: theirs.command } } } }],
    ["the project's, in the old form", world.at('repo', 'opencode.json'), { mcp: { 'codebase-memory-mcp': { type: 'local', command: theirs.command } } }],
  ]) {
    fs.writeFileSync(file, JSON.stringify(config, null, 2));
    const before = theirs.calls().length;
    const launch = startTui(world, app, { key: `user-${before}`, graph: server });
    model.plans.set(launch.launchId, 'graph');
    await until(() => theirs.calls().length > before, `${where}: a call to their server`, 120_000);
    app.tools.graphOff([world.at('repo')]);
    await sleep(3000);
    assert.equal((await listedIn(service, world.at('repo')))['codebase-memory-mcp'], 'connected', `${where}: still there`);
    assert.equal(theirs.calls().length > before, true, where);
    endTui(world, app, launch);
    if (file === globalFile) fs.writeFileSync(globalFile, JSON.stringify(userConfig, null, 2)); else fs.rmSync(file);
    assert.equal(world.opencode(['service', 'restart'], 30_000).status, 0);
    await until(async () => (await service.discover()).ok, 'the service after its restart', 30_000);
  }
  assert.deepEqual(ours.starts(), [], 'ours never started');
});
