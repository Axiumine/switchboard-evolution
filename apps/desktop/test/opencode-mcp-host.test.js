// Switchboard's tools on OpenCode's client-mcp connections (opencode-mcp-host.js):
// one connection per real folder, the same JSON-RPC answers as the HTTP server
// (createRpcHandler), cancelling, and reconnecting. The service, the WebSocket
// and the timers are fakes; the answers come from the real handler.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const { createOpencodeMcpHost, socketOptions, LINGER_MS } = require('../opencode-mcp-host');
const { createRpcHandler } = require('../session-control-mcp');
const { TOOLS } = require('../session-control-tools');

const APP = '/Users/demo/app';
const LINKS = { '/Users/demo/app-link': APP, '/Users/demo/app/': APP };

const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); };

function fakeTimers() {
  let now = 0;
  const pending = new Set();
  return {
    now: () => now,
    setTimeout(fn, ms) { const timer = { at: now + ms, fn }; pending.add(timer); return timer; },
    clearTimeout(timer) { pending.delete(timer); },
    /** Let what can run now run, then move the clock on, running every timer due on the way, in order. */
    async advance(ms) {
      await settle();
      const end = now + ms;
      for (;;) {
        const [next] = [...pending].filter(timer => timer.at <= end).sort((a, b) => a.at - b.at);
        if (!next) break;
        pending.delete(next);
        now = next.at;
        next.fn();
        await settle();
      }
      now = end;
      await settle();
    },
    count: () => pending.size,
  };
}

/** A WebSocket as `ws` has it, and the service's side of it. `onCreate` may fail it at once. */
function fakeWebSocket(onCreate = () => {}, clock = () => 0) {
  const made = [];
  class FakeSocket extends EventEmitter {
    constructor(url, options) {
      super();
      Object.assign(this, { url, options, sent: [], readyState: 0, closedWith: null, at: clock() });
      made.push(this);
      setImmediate(() => onCreate(this));
    }
    send(text) { this.sent.push(JSON.parse(text)); }
    close(code = 1000) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.closedWith = code;
      setImmediate(() => this.emit('close', code, Buffer.alloc(0)));
    }
    // The service's side
    accept() { this.readyState = 1; this.emit('open'); }
    receive(message, isBinary = false) { this.emit('message', Buffer.from(typeof message === 'string' ? message : JSON.stringify(message)), isBinary); }
    drop(code = 1006) {
      this.readyState = 3;
      this.emit('error', new Error(`dropped with Basic secret ${code}`));
      this.emit('close', code, Buffer.alloc(0));
    }
  }
  FakeSocket.made = made;
  return FakeSocket;
}

/** `configured` has the names of the servers in each folder's configuration. */
function fakeService({ support = 'yes', configured = {}, config = {} } = {}) {
  const service = {
    up: true, support, configured, config, discovers: 0, queries: [],
    async discover() { service.discovers += 1; return service.up ? { ok: true, id: 'svc', version: '2.4.1', url: 'http://127.0.0.1:47971' } : { ok: false, reason: 'missing' }; },
    async supportsClientMcp() { return service.support; },
    async request(method, path, { directory } = {}) {
      service.queries.push([method, path, directory]);
      // As OpenCode 2.4.1 and 2.4.3 answer: the configured servers in `data` (a client-mcp one is never listed).
      if (method === 'GET' && path === '/api/mcp') {
        const data = (service.configured[directory] ?? []).map(name => ({ name, status: { status: 'connected' }, integrationID: `mcp_${name}` }));
        return { status: 200, body: { location: { directory }, data } };
      }
      // `config`: the answer of GET /api/config for a folder, { status, body } or a body for a 200.
      if (method === 'GET' && path === '/api/config' && Object.hasOwn(service.config, directory)) {
        const answer = service.config[directory];
        return Number.isInteger(answer?.status) ? answer : { status: 200, body: answer };
      }
      return { status: 404, body: null };
    },
    socket(path, params) {
      const query = Object.entries(params).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&');
      return { url: `ws://127.0.0.1:47971${path}?${query}`, headers: { Authorization: 'Basic secret' } };
    },
  };
  return service;
}

/** The control core, as the handler uses it: each call waits until the test says. */
function fakeControl() {
  const calls = [];
  return {
    calls,
    tools: () => TOOLS,
    call(callerId, name, args, { signal }) {
      return new Promise((resolve) => {
        const call = { callerId, name, args, signal, finish: value => resolve({ ok: true, value }) };
        signal.addEventListener('abort', () => resolve({ ok: false, error: 'The call was cancelled.' }));
        calls.push(call);
      });
    },
  };
}

function makeHost({ service = fakeService(), onCreate, callerOf } = {}) {
  const timers = fakeTimers();
  const WebSocket = fakeWebSocket(onCreate, () => timers.now());
  const control = fakeControl();
  const log = { lines: [] };
  for (const level of ['info', 'warn', 'error', 'debug']) log[level] = (...args) => log.lines.push(args.map(String).join(' '));
  const asked = [];
  const host = createOpencodeMcpHost({
    service,
    handleRpc: createRpcHandler({ control, log, appVersion: '1.2.3' }),
    callerOf: callerOf ?? ((meta, folder) => { asked.push([meta, folder]); return { ok: true, callerId: meta?.['ai.opencode/sessionID'] }; }),
    name: 'switchboard_evolution',
    WebSocket,
    realpath: (folder) => {
      if (folder.includes('gone')) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return LINKS[folder] ?? folder;
    },
    timers,
    log,
  });
  return { host, timers, WebSocket, service, control, log, asked };
}

const request = (id, method, params) => ({ jsonrpc: '2.0', id, method, ...(params && { params }) });
const call = (id, name, sessionId, args = {}) => request(id, 'tools/call', { name, arguments: args, _meta: { 'ai.opencode/sessionID': sessionId } });

/** Retain APP and accept its connection; resolves the socket. */
async function connected(made, folder = APP, launchId = 'launch-1') {
  made.host.retain(folder, launchId);
  await settle();
  const socket = made.WebSocket.made.at(-1);
  socket.accept();
  await settle();
  return socket;
}

// --- 3. The protocol ---

test('the connection goes to the route of the real folder, with the name, the password in a header and no proxy', async () => {
  const made = makeHost();
  assert.equal(made.host.retain('/Users/demo/app-link', 'launch-1'), APP);
  await settle();
  const [socket] = made.WebSocket.made;
  assert.equal(socket.url, `ws://127.0.0.1:47971/api/experimental/client-mcp?location[directory]=${encodeURIComponent(APP)}&name=switchboard_evolution`);
  assert.deepEqual(socket.options, socketOptions({ Authorization: 'Basic secret' }));
  assert.deepEqual(socketOptions({ a: 'b' }), { headers: { a: 'b' }, maxPayload: 1024 * 1024, perMessageDeflate: false, handshakeTimeout: 10_000, followRedirects: false });
  assert.equal('agent' in socket.options, false, 'no agent: nothing that could follow a proxy');
});

test('the handshake, the tools with their annotations, ping and unknown methods are answered as over HTTP', async () => {
  const made = makeHost();
  const socket = await connected(made);
  socket.receive(request(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'opencode', version: '2.4.1' } }));
  socket.receive({ jsonrpc: '2.0', method: 'notifications/initialized' });
  socket.receive(request(2, 'tools/list'));
  socket.receive(request('three', 'ping'));
  socket.receive(request(4, 'resources/list'));
  socket.receive({ jsonrpc: '2.0', method: 'notifications/whatever' });
  await settle();
  const byId = Object.fromEntries(socket.sent.map(message => [message.id, message]));
  assert.equal(socket.sent.length, 4, 'notifications get no answer');
  assert.deepEqual(byId[1].result.capabilities, { tools: {} });
  assert.equal(byId[1].result.protocolVersion, '2025-06-18');
  assert.deepEqual(byId[2].result.tools.map(tool => tool.name), TOOLS.map(tool => tool.name));
  assert.deepEqual(byId[2].result.tools.find(tool => tool.name === 'stop_session').annotations,
    { readOnlyHint: false, destructiveHint: true, openWorldHint: false });
  assert.deepEqual(byId.three, { jsonrpc: '2.0', id: 'three', result: {} });
  assert.equal(byId[4].error.code, -32601);
});

test('a broken, binary or oversized frame gets an error, and the connection goes on', async () => {
  const made = makeHost();
  const socket = await connected(made);
  socket.receive('{ not json');
  socket.receive(Buffer.from('{}').toString(), true);
  socket.receive(JSON.stringify(request(9, 'ping', { padding: 'x'.repeat(1024 * 1024) })));
  socket.receive([request(1, 'ping')]);
  socket.receive(request(10, 'ping'));
  await settle();
  assert.deepEqual(socket.sent.map(message => [message.id, message.error?.code ?? 'result']), [
    [null, -32700], [null, -32600], [null, -32600], [null, -32600], [10, 'result'],
  ]);
  assert.equal(socket.closedWith, null);
});

test('two calls at once are answered each with its own id; the caller comes from _meta and the folder', async () => {
  const made = makeHost();
  const socket = await connected(made);
  socket.receive(call(1, 'list_projects', 'ses_a', { _meta: { 'ai.opencode/sessionID': 'ses_b' } }));
  socket.receive(call(2, 'list_sessions', 'ses_b'));
  await settle();
  assert.deepEqual(made.control.calls.map(({ callerId, name }) => [callerId, name]), [['ses_a', 'list_projects'], ['ses_b', 'list_sessions']]);
  assert.deepEqual(made.asked.map(([meta, folder]) => [meta['ai.opencode/sessionID'], folder]), [['ses_a', APP], ['ses_b', APP]]);
  made.control.calls[1].finish(['second']);
  await settle();
  made.control.calls[0].finish(['first']);
  await settle();
  assert.deepEqual(socket.sent.map(message => [message.id, message.result.content[0].text]), [[2, '["second"]'], [1, '["first"]']]);
});

test('a refused caller and an error in a handler are answered, not thrown', async () => {
  let fails = false;
  const made = makeHost({
    callerOf: () => {
      if (fails) throw new Error('database is locked');
      return { ok: false, error: 'This session was not started by Switchboard, so it cannot use these tools.' };
    },
  });
  const socket = await connected(made);
  socket.receive(call(1, 'list_projects', 'ses_x'));
  await settle();
  fails = true;
  socket.receive(call(2, 'list_projects', 'ses_x'));
  await settle();
  assert.deepEqual(socket.sent[0].result, { content: [{ type: 'text', text: 'This session was not started by Switchboard, so it cannot use these tools.' }], isError: true });
  assert.equal(socket.sent[1].error.code, -32603);
  assert.equal(made.control.calls.length, 0);
});

// --- 5. Folders ---

test('one connection per real folder: a link and its real path share one; a subfolder and a worktree do not', async () => {
  const made = makeHost();
  assert.equal(made.host.retain(APP, 'a'), APP);
  assert.equal(made.host.retain('/Users/demo/app-link', 'b'), APP);
  assert.equal(made.host.retain('/Users/demo/app/', 'c'), APP);
  assert.equal(made.host.retain('/Users/demo/app/sub', 'd'), '/Users/demo/app/sub');
  assert.equal(made.host.retain('/Users/demo/app-worktree', 'e'), '/Users/demo/app-worktree');
  assert.equal(made.host.retain('/Users/demo/gone', 'f'), null, 'a folder that is not there');
  await settle();
  assert.deepEqual(made.WebSocket.made.map(socket => decodeURIComponent(new URL(socket.url).searchParams.get('location[directory]'))),
    [APP, '/Users/demo/app/sub', '/Users/demo/app-worktree']);
});

test('a folder closes 60 s after its last session, and not before; a session in between keeps it', async () => {
  const made = makeHost();
  const socket = await connected(made, APP, 'a');
  made.host.retain(APP, 'b');
  made.host.release(APP, 'a');
  await made.timers.advance(LINGER_MS * 2);
  assert.equal(socket.closedWith, null, 'b still has it');
  made.host.release(APP, 'b');
  await made.timers.advance(LINGER_MS - 1);
  assert.equal(socket.closedWith, null);
  made.host.retain('/Users/demo/app-link', 'c');
  await made.timers.advance(LINGER_MS);
  assert.equal(socket.closedWith, null, 'c came back in time');
  made.host.release(APP, 'c');
  await made.timers.advance(LINGER_MS);
  assert.equal(socket.closedWith, 1000);
  assert.equal(await made.host.ready(APP), false, 'nothing is connected there now');
  assert.equal(made.WebSocket.made.length, 1, 'and nothing connects again');
});

test('ready: the tools were listed, then /api/mcp answered for the folder, then 100 ms passed', async () => {
  const made = makeHost();
  assert.equal(await made.host.ready(APP), false, 'a folder that nobody retained');
  let isReady = null;
  let isLinkReady = null;
  made.host.retain(APP, 'launch-1');
  made.host.ready(APP).then((value) => { isReady = value; });
  await settle();
  const socket = made.WebSocket.made.at(-1);
  socket.accept();
  made.host.ready('/Users/demo/app-link').then((value) => { isLinkReady = value; });
  await settle();
  assert.equal(isReady, null, 'not before the tools are listed');
  const before = made.service.queries.length;
  socket.receive(request(1, 'tools/list'));
  await settle();
  assert.deepEqual(made.service.queries.slice(before), [['GET', '/api/mcp', APP]]);
  await made.timers.advance(99);
  assert.equal(isReady, null);
  await made.timers.advance(1);
  assert.deepEqual([isReady, isLinkReady], [true, true]);
  assert.equal(await made.host.ready(APP), true);
  socket.drop(1012);
  await settle();
  let again = null;
  made.host.ready(APP).then((value) => { again = value; });
  await settle();
  assert.equal(again, null, 'after a reconnection, ready again only once the tools are listed again');
});

test('a service without the route, or too old, is never connected to, and ready says no', async () => {
  const made = makeHost({ service: fakeService({ support: 'no' }) });
  made.host.retain(APP, 'a');
  assert.equal(await made.host.ready(APP), false);
  await made.timers.advance(60_000);
  assert.equal(made.WebSocket.made.length, 0);
  assert.equal(made.timers.count(), 0, 'nothing is tried again');
});

test('quitting the app closes every connection, and nothing connects again', async () => {
  const made = makeHost();
  const first = await connected(made, APP, 'a');
  const second = await connected(made, '/Users/demo/app/sub', 'b');
  made.host.close();
  await settle();
  assert.deepEqual([first.closedWith, second.closedWith], [1000, 1000]);
  assert.equal(made.host.retain(APP, 'c'), null);
  await made.timers.advance(60_000);
  assert.equal(made.WebSocket.made.length, 2);
});

// --- 6. Names ---

test('the name is ours, unless a configured server in that folder has it: then <name>_app there only', async () => {
  const service = fakeService({ configured: { [APP]: ['switchboard_evolution', 'other'], '/Users/demo/other': ['switchboard_evolution_app'] } });
  const made = makeHost({ service });
  made.host.retain(APP, 'a');
  await settle();
  made.host.retain('/Users/demo/other', 'b');
  await settle();
  const names = () => made.WebSocket.made.map(socket => new URL(socket.url).searchParams.get('name'));
  assert.deepEqual(names(), ['switchboard_evolution_app', 'switchboard_evolution']);
  assert.equal(made.host.serverName(APP), 'switchboard_evolution_app');
  assert.equal(made.host.serverName('/Users/demo/other'), 'switchboard_evolution');
  // Checked again at each connection.
  service.configured[APP] = ['other'];
  made.WebSocket.made[0].accept();
  made.WebSocket.made[0].drop(1012);
  await made.timers.advance(100);
  assert.equal(names()[2], 'switchboard_evolution');
});

test("on a folder's first load its configuration names a project's server before /api/mcp lists it: <name>_app at once", async () => {
  // As OpenCode 2.4.3 answered GET /api/config (cli-trials/final, fo_cfgshape): a list of layers, a file's with its
  // servers in info.mcp.servers, in both forms (opencode.json's old one is shown converted).
  const layers = (file, servers) => [
    { type: 'document', path: '/Users/demo/.config/opencode/opencode.json', info: { $schema: 'https://opencode.ai/config.json', model: { providerID: 'p', model: 'm' } } },
    { type: 'directory', path: '/Users/demo/.config/opencode' },
    { type: 'document', path: file, info: { mcp: { servers } } },
  ];
  const local = { type: 'local', command: ['/bin/true'] };
  const folders = ['/Users/demo/old-form', '/Users/demo/new-form', '/Users/demo/another', '/Users/demo/none'];
  const service = fakeService({
    config: {
      [folders[0]]: layers(`${folders[0]}/opencode.json`, { switchboard_evolution: local }),
      [folders[1]]: [...layers(`${folders[1]}/.opencode/opencode.jsonc`, { switchboard_evolution: local }), { type: 'directory', path: `${folders[1]}/.opencode` }],
      [folders[2]]: layers(`${folders[2]}/opencode.json`, { switchboard_evolution_app: local, other: local }),
      [folders[3]]: layers(`${folders[3]}/opencode.json`, {}),
    },
  });
  const made = makeHost({ service });
  for (const folder of folders) {
    made.host.retain(folder, 'a');
    await settle();
  }
  const names = () => made.WebSocket.made.map(socket => new URL(socket.url).searchParams.get('name'));
  // /api/mcp lists nothing yet in any of them.
  assert.deepEqual(names(), ['switchboard_evolution_app', 'switchboard_evolution_app', 'switchboard_evolution', 'switchboard_evolution']);
  assert.deepEqual(service.queries.filter(([, apiPath]) => apiPath === '/api/config').map(([, , directory]) => directory), folders);
  // Either answer is enough: /api/mcp's alone too, when the configuration cannot be read or has another shape.
  const other = fakeService({
    configured: { '/Users/demo/listed': ['switchboard_evolution'] },
    config: {
      '/Users/demo/listed': { status: 500, body: null },
      '/Users/demo/failed': { status: 0, body: null },
      '/Users/demo/object': { mcp: { servers: { switchboard_evolution: local } } },
      '/Users/demo/wrapped': { data: layers('/Users/demo/wrapped/opencode.json', { switchboard_evolution: local }) },
      '/Users/demo/odd': [null, 'x', { info: null }, { info: { mcp: { servers: ['switchboard_evolution'] } } }],
    },
  });
  const second = makeHost({ service: other });
  for (const folder of ['/Users/demo/listed', '/Users/demo/failed', '/Users/demo/object', '/Users/demo/wrapped', '/Users/demo/odd']) {
    second.host.retain(folder, 'a');
    await settle();
  }
  assert.deepEqual(second.WebSocket.made.map(socket => new URL(socket.url).searchParams.get('name')),
    ['switchboard_evolution_app', 'switchboard_evolution', 'switchboard_evolution', 'switchboard_evolution', 'switchboard_evolution']);
});

// --- 7. Cancelling and reconnecting ---

test('notifications/cancelled stops the wait of that call only, which then gets no answer', async () => {
  const made = makeHost();
  const socket = await connected(made);
  socket.receive(call(7, 'wait_for_sessions', 'ses_a', { sessionIds: ['x'] }));
  socket.receive(call('7', 'wait_for_sessions', 'ses_a', { sessionIds: ['y'] }));
  await settle();
  socket.receive({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7, reason: 'AbortError' } });
  await settle();
  assert.deepEqual(made.control.calls.map(({ signal }) => signal.aborted), [true, false], 'only the call with that id, as a number');
  made.control.calls[1].finish({ done: [] });
  await settle();
  assert.deepEqual(socket.sent.map(message => message.id), ['7']);
});

test('a closed connection stops its calls, and their results never go on the next connection', async () => {
  const made = makeHost();
  const first = await connected(made);
  first.receive(call(1, 'start_session', 'ses_a', { prompt: 'x' }));
  await settle();
  first.drop(1006);
  await settle();
  assert.equal(made.control.calls[0].signal.aborted, true);
  await made.timers.advance(100);
  const second = made.WebSocket.made.at(-1);
  assert.notEqual(second, first);
  second.accept();
  made.control.calls[0].finish({ sessionId: 'late' });
  await settle();
  assert.deepEqual([first.sent, second.sent], [[], []]);
});

test('after a loss, every 100 ms for 30 s, then slower, up to every 5 s, reading the registration each time', async () => {
  const made = makeHost({ onCreate: socket => socket.drop(1006) });
  const socket = await connected(made);
  socket.drop(1006);
  await settle();
  const attemptsAt = [];
  const counted = made.service.discovers;
  for (let elapsed = 0; elapsed < 60_000; elapsed += 50) {
    const before = made.WebSocket.made.length;
    await made.timers.advance(50);
    if (made.WebSocket.made.length > before) attemptsAt.push(made.timers.now());
  }
  const gaps = attemptsAt.slice(1).map((at, i) => at - attemptsAt[i]);
  const fast = gaps.filter(gap => gap === 100).length;
  assert.ok(fast >= 295 && fast <= 300, `${fast} tries 100 ms apart`);
  assert.deepEqual(gaps.slice(fast), [200, 400, 800, 1600, 3200, 5000, 5000, 5000, 5000, 5000].slice(0, gaps.length - fast));
  assert.ok(gaps.slice(fast).every(gap => gap <= 5000));
  assert.equal(made.service.discovers - counted, attemptsAt.length, 'the registration is read again for each try');
});

test('1006 and 1012 try again at once; 1011 backs off and is logged without the secret', async () => {
  for (const [code, firstGap] of [[1006, 100], [1012, 100], [1011, 200]]) {
    const made = makeHost();
    const socket = await connected(made);
    socket.drop(code);
    await settle();
    const before = made.WebSocket.made.length;
    await made.timers.advance(firstGap - 1);
    assert.equal(made.WebSocket.made.length, before, String(code));
    await made.timers.advance(1);
    assert.equal(made.WebSocket.made.length, before + 1, String(code));
    assert.equal(made.log.lines.some(line => /attach/.test(line)), code === 1011, String(code));
    assert.equal(made.log.lines.some(line => line.includes('secret')), false);
  }
});

/** The times of the connections made in the next `ms`. */
async function attemptsOver(made, ms) {
  const before = made.WebSocket.made.length;
  await made.timers.advance(ms);
  return made.WebSocket.made.slice(before).map(socket => socket.at);
}
const gapsOf = times => times.slice(1).map((at, i) => at - times[i]);

test('1011 after the connection opened backs off over time, up to 5 s, and is logged once until it changes', async () => {
  let behaviour = 'attach fails';
  const made = makeHost({
    onCreate(socket) {
      socket.accept();
      if (behaviour === 'attach fails') socket.drop(1011);
      // Whether OpenCode lists the tools before it fails an attach is not known (the trial never saw a 1011).
      else if (behaviour === 'lists, then attach fails') { socket.receive(request(1, 'tools/list')); setImmediate(() => socket.drop(1011)); }
      else socket.receive(request(1, 'tools/list'));
    },
  });
  made.host.retain(APP, 'a');
  const times = await attemptsOver(made, 60_000); // the first one included
  assert.deepEqual(gapsOf(times).slice(0, 8), [200, 400, 800, 1600, 3200, 5000, 5000, 5000]);
  assert.ok(times.length <= 20, `${times.length} connections in 60 s`);
  const said = () => made.log.lines.filter(line => /could not attach/.test(line)).length;
  assert.equal(said(), 1);
  // A connection that listed the tools and then failed its attach is no recovery either.
  behaviour = 'lists, then attach fails';
  const listing = gapsOf(await attemptsOver(made, 30_000));
  assert.ok(listing.length >= 4 && listing.every(gap => gap === 5000), `gaps ${listing}`);
  assert.equal(said(), 1);
  // One that served and then closed for another reason is: the count starts again, and a new 1011 is said again.
  behaviour = 'serves';
  await made.timers.advance(5000);
  const serving = made.WebSocket.made.at(-1);
  assert.equal(serving.sent[0]?.id, 1, 'it answered tools/list');
  behaviour = 'attach fails';
  serving.drop(1012);
  await settle();
  const droppedAt = made.timers.now();
  const again = await attemptsOver(made, 2000);
  assert.deepEqual([again[0] - droppedAt, ...gapsOf(again)], [100, 200, 400, 800]);
  assert.equal(said(), 2, 'said again: it had changed');
});

test('a 1011 that ends a connection that worked for a while is said again, even after an earlier 1011', async () => {
  let fails = true;
  const made = makeHost({
    onCreate(socket) {
      socket.accept();
      if (fails) socket.drop(1011);
      else socket.receive(request(1, 'tools/list'));
    },
  });
  const said = () => made.log.lines.filter(line => /could not attach/.test(line)).length;
  made.host.retain(APP, 'a');
  await made.timers.advance(1000);
  assert.equal(said(), 1);
  fails = false;
  await made.timers.advance(5000);
  const working = made.WebSocket.made.at(-1);
  assert.equal(working.sent[0]?.id, 1, 'it served');
  await made.timers.advance(60 * 60_000); // an hour of work
  fails = true;
  working.drop(1011);
  await settle();
  assert.equal(said(), 2);
});

test('a connection that opens but never serves is not a recovery: 100 ms for 30 s, then slower', async () => {
  const made = makeHost({ onCreate(socket) { socket.accept(); socket.drop(1006); } });
  made.host.retain(APP, 'a');
  const gaps = gapsOf(await attemptsOver(made, 60_000));
  const fast = gaps.filter(gap => gap === 100).length;
  assert.ok(fast >= 295 && fast <= 300, `${fast} tries 100 ms apart`);
  assert.deepEqual(gaps.slice(fast, fast + 6), [200, 400, 800, 1600, 3200, 5000]);
});

test('a service that is gone, or on a new port, is found again; a new session tries at once', async () => {
  const service = fakeService();
  const made = makeHost({ service });
  const socket = await connected(made, APP, 'a');
  service.up = false;
  socket.drop(1006);
  await made.timers.advance(40_000); // backing off by now
  const tries = service.discovers;
  service.up = true;
  made.host.retain(APP, 'b');
  await settle();
  assert.equal(service.discovers, tries + 1, 'at once, not after the backoff');
  assert.equal(made.WebSocket.made.length, 2);
});
