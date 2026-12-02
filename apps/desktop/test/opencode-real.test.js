// Switchboard's tools with a real OpenCode (design 5b; client-mcp report,
// "Tests to write", point 10). Off unless asked:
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
//   - SWITCHBOARD_TEST_OPENCODE_SLOW=1 adds a call of 590 s (about 10 minutes).
//
// What it changes: only one temporary folder that it creates (under $TMPDIR),
// with HOME, the XDG folders, the app's data folder and a Git repository in
// it. Every OpenCode process gets that HOME and those XDG folders, a minimal
// environment, and a fake model on 127.0.0.1 as its only provider. At the end
// it stops the service and every process it started, and removes the folder.
// $OPENCODE_TEST_PORT, if set, is the service's port.
//
// The app's side is the real one: opencode-tools.js with the service, the
// host, the caller, the sessions and the launch script, over a fake control
// core that answers every tool with the id of the session that called it.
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
  const model = { requests, plans, serverName: null, port: null }; // the name is the app's, once it is known
  const toolCall = (body, sessionId) => {
    const tools = body.tools ?? [];
    const named = name => tools.find(tool => tool.function?.name === name);
    const plan = plans.get(sessionId) ?? 'call';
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
  for (const dir of ['home', 'config/opencode', 'data', 'state', 'cache', 'tmp', 'app-data', 'repo', 'repo/sub']) fs.mkdirSync(at(dir), { recursive: true });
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
        models: { fake: { name: 'Fake', tool_call: true } },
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
  };
  const children = new Set();
  const opencode = (args, ms = 20_000) => spawnSync(OPENCODE, args, { env, cwd: at('repo'), encoding: 'utf8', timeout: ms, killSignal: 'SIGKILL', input: '' });
  /** What OpenCode prints, read as the launch script reads it: without colour. */
  const said = args => spawnSync(OPENCODE, args, { env: { ...env, NO_COLOR: '1', FORCE_COLOR: '0' }, cwd: at('repo'), encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL', input: '' })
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

/** The app's side: opencode-tools.js over a fake core that answers with the caller's id. */
function appSide(world, { waitMs = 0 } = {}) {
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
    settingsFor: () => ({ agentSessions: true }),
    sessions, emit: () => {}, log,
    texts: { has: id => texts.has(id), set: (id, written) => (written ? texts.add(id) : texts.delete(id)) },
    refuse: (key, session, sentence) => refused.push([key, sentence]),
  });
  return { tools, calls, sessions, log, texts, refused };
}

/** Start a session as open-terminal does: plan, the command through the launch script in a terminal, then started. */
function startTui(world, app, { key, folder = world.at('repo'), prompt = 'Task:\nDo it' }) {
  const opencodeHarness = require('../harnesses').getHarness('opencode');
  const launchId = opencodeHarness.newSessionId();
  const decided = app.tools.plan({ launchId, projectPath: folder, isNew: true, options: {}, shell: '/bin/sh' });
  assert.ok(decided.script, 'it starts through the script');
  const args = opencodeHarness.buildLaunchArgs({ sessionId: launchId, isNew: true, options: { initialPrompt: prompt } });
  const command = app.tools.command(decided, { shell: '/bin/sh', binary: OPENCODE, args, customArgs: '', preLaunchCmd: '' });
  const child = spawn(SCRIPT_CMD, ['-qfec', command, '/dev/null'], { cwd: folder, env: world.env, detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
  world.children.add(child);
  const session = { projectPath: folder, runtime: 'opencode', exited: false, pty: {}, pendingLaunch: { tag: launchId } };
  app.sessions.set(key, session);
  const prepared = app.tools.started(key, session, decided) ?? null;
  return { key, launchId, child, session, decided, prepared };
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
