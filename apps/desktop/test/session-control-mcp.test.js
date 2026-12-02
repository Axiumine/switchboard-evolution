// Switchboard's tools as a local MCP server: first its answers, without HTTP,
// then the server, over real connections to a free port. The tests of callers
// and of cancelling use the real core and the real tokens, over a small fake of
// the app. The checks of requests also run on the Node inside Electron, as in
// the app. Those of what main.js does with the server are in
// session-control-main.test.js.
const { after, test: plainTest } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { inspect } = require('node:util');

const { isInside } = require('../projects');
const { createSessionControl } = require('../session-control');
const { createControlTokens } = require('../session-control-tokens');
const { TOOLS, INSTRUCTIONS } = require('../session-control-tools');
const { sessionStates } = require('../session-states');
const { createRpcHandler, cancelledRequest, createMcpHttpServer } = require('../session-control-mcp');

// Every wait has a limit, so a test whose server hangs fails by itself. The
// servers and connections it opened are closed when it ends, however it ends,
// and not by the code under test, which may be what hangs. A test that ran out
// of time may go on after that: once they are all over, nothing can open a
// server.
const LIMIT = 4000;
const opened = new Set();
const { createServer: createHttpServer } = http;
http.createServer = (...args) => {
  const server = createHttpServer(...args);
  opened.add(server);
  return server;
};

function closeEverything() {
  for (const one of opened) {
    if (one instanceof net.Socket) {
      one.destroy();
    } else {
      one.close();
      one.closeAllConnections?.(); // a net server has none
    }
  }
  opened.clear();
}

after(() => {
  closeEverything();
  http.createServer = () => { throw new Error('The tests are over.'); };
});

const test = (name, fn) => plainTest(name, { timeout: 30_000 }, (t) => {
  t.after(closeEverything);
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

/** The server under test, whose start and stop have a limit too. */
function newServer(deps = {}) {
  const server = createMcpHttpServer({ control: fakeControl(), tokens: fakeTokens, log: createLog(), appVersion: '1.2.3', ...deps });
  return {
    ...server,
    start: port => within(server.start(port), 'the server starts'),
    stop: () => within(server.stop(), 'the server stops'),
  };
}

const MAX_BODY = 1_048_576;
const NOT_OPEN = 'This session is not open in Switchboard. Open it there to use these tools.';
const TOOLS_OFF = "Switchboard's tools are turned off for this folder.";
const CANCELLED = 'The call was cancelled.';

const request = (id, method, params) => ({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
const toolCall = (id, name, args) => request(id, 'tools/call', { name, ...(args === undefined ? {} : { arguments: args }) });
const cancelOf = requestId => ({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId, reason: 'No longer needed' } });
const failure = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const toolResult = (id, text, isError = false) => ({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError } });

/** A core that only records its calls. */
function fakeControl(overrides = {}) {
  const control = {
    calls: [],
    checked: [],
    tools: () => TOOLS,
    checkCaller(id) { control.checked.push(id); return { ok: true, callerId: id }; },
    async call(...args) { control.calls.push(args); return { ok: true, value: ['done'] }; },
    ...overrides,
  };
  return control;
}

/** Everything that is logged, at any level. */
function createLog() {
  const entries = [];
  const add = (...args) => { entries.push(args); };
  return { entries, error: add, warn: add, info: add, debug: add };
}

/** Wait for something that must happen, without a pause of a fixed length. */
async function until(condition, what) {
  const deadline = Date.now() + LIMIT;
  for (let found = condition(); ; found = condition()) {
    if (found) return found;
    assert.ok(Date.now() < deadline, `it did not happen: ${what}`);
    await delay(1);
  }
}

// --- The answers, without HTTP ---

function createRpc(overrides) {
  const control = fakeControl(overrides);
  const log = createLog();
  const handleRpc = createRpcHandler({ control, log, appVersion: '1.2.3' });
  const asked = []; // one entry each time the caller is asked for
  const { signal } = new AbortController();
  const context = {
    resolveCaller: async () => { asked.push(true); return { ok: true, callerId: 's1' }; },
    signal,
  };
  const rpc = {
    control, log, asked, signal,
    handle: (message, changes) => handleRpc(message, { ...context, ...changes }),
  };
  return rpc;
}

test("initialize answers with the server's instructions, in a protocol version it knows", async () => {
  const rpc = createRpc();
  const versions = [
    ['2025-06-18', '2025-06-18'], ['2025-03-26', '2025-03-26'], ['2025-11-25', '2025-06-18'], ['2024-11-05', '2025-06-18'],
    ['', '2025-06-18'], [undefined, '2025-06-18'], [null, '2025-06-18'], [['2025-03-26'], '2025-06-18'],
  ];
  for (const [asked, answered] of versions) {
    assert.deepEqual(await rpc.handle(request(0, 'initialize', { protocolVersion: asked, capabilities: {} })), {
      jsonrpc: '2.0',
      id: 0,
      result: {
        protocolVersion: answered,
        capabilities: { tools: {} },
        serverInfo: { name: 'switchboard', version: '1.2.3' },
        instructions: INSTRUCTIONS,
      },
    }, inspect(asked));
  }
  for (const params of [undefined, null, [], 'x', 1]) {
    assert.equal((await rpc.handle(request(0, 'initialize', params))).result.protocolVersion, '2025-06-18');
  }
});

test("tools/list lists the control's tools, with their annotations, and ping answers with nothing", async () => {
  const rpc = createRpc();
  const { result } = await rpc.handle(request('list', 'tools/list', {}));
  assert.deepEqual(result, { tools: TOOLS });
  for (const tool of TOOLS) {
    const listed = JSON.parse(JSON.stringify(result.tools.find(({ name }) => name === tool.name)));
    assert.deepEqual(Object.keys(listed.annotations).sort(), ['destructiveHint', 'openWorldHint', 'readOnlyHint'], tool.name);
    assert.deepEqual(listed.annotations, tool.annotations);
  }
  const other = createRpc({ tools: () => [{ name: 'other' }] });
  assert.deepEqual((await other.handle(request(1, 'tools/list'))).result, { tools: [{ name: 'other' }] });
  assert.deepEqual(await rpc.handle(request(2, 'ping')), { jsonrpc: '2.0', id: 2, result: {} });
});

test('an unknown method gets -32601, also when it is the name of something every object has', async () => {
  const rpc = createRpc();
  const methods = [
    'server/discover', 'resources/list', 'notifications/cancelled', 'notifications/initialized', 'Tools/Call', ' ping', '',
    'constructor', '__proto__', 'toString', 'hasOwnProperty', 5, null, true, {}, ['ping'],
  ];
  for (const method of methods) {
    assert.deepEqual(await rpc.handle(request(7, method, { name: 'list_sessions' })), failure(7, -32601, 'Method not found'), inspect(method));
  }
  assert.deepEqual([rpc.control.calls, rpc.asked, rpc.log.entries], [[], [], []]);
});

test('tools/call passes on who calls, the tool, its arguments and the signal', async () => {
  const rpc = createRpc();
  const args = { sessionIds: ['s2'], until: 'exited' };
  assert.deepEqual(await rpc.handle(toolCall(3, 'wait_for_sessions', args)), toolResult(3, '["done"]'));
  assert.deepEqual(await rpc.handle(toolCall(4, 'list_sessions')), toolResult(4, '["done"]'));
  assert.deepEqual(rpc.control.calls.map(call => call.slice(0, 3)), [
    ['s1', 'wait_for_sessions', args],
    ['s1', 'list_sessions', {}],
  ]);
  for (const [, , , context] of rpc.control.calls) assert.equal(context.signal, rpc.signal);
  assert.equal(rpc.asked.length, 2, 'once for each call');
});

test("a call's result is its value as JSON, or its error as it is", async () => {
  for (const value of [[], { sessionId: 'x', name: null }, 'text', 0, false, null, [{ text: 'è 🙂 "\n' }]]) {
    const rpc = createRpc({ call: async () => ({ ok: true, value }) });
    const answer = await rpc.handle(toolCall(1, 'list_sessions'));
    assert.deepEqual(answer, toolResult(1, JSON.stringify(value)));
  }
  const failing = createRpc({ call: async () => ({ ok: false, error: 'x' }) });
  assert.deepEqual((await failing.handle(toolCall(1, 'list_sessions'))).result, { content: [{ type: 'text', text: 'x' }], isError: true });
});

test('a caller who is refused gets the reason as a result, and nothing runs', async () => {
  const rpc = createRpc();
  for (const error of [NOT_OPEN, TOOLS_OFF]) {
    for (const resolveCaller of [() => ({ ok: false, error }), async () => ({ ok: false, error })]) {
      assert.deepEqual(await rpc.handle(toolCall(1, 'stop_session', { sessionId: 's2' }), { resolveCaller }), toolResult(1, error, true));
    }
  }
  assert.deepEqual(rpc.control.calls, []);
});

test('the caller is asked for only to run a tool', async () => {
  const rpc = createRpc();
  const messages = [
    request(1, 'initialize', {}), request(1, 'ping'), request(1, 'tools/list'), request(1, 'server/discover'),
    request(1, 'tools/call', {}), cancelOf(1), { jsonrpc: '2.0', method: 'tools/call', params: { name: 'list_sessions' } }, [], null,
  ];
  for (const message of messages) await rpc.handle(message);
  assert.deepEqual([rpc.asked, rpc.control.calls], [[], []]);
});

test('tools/call with wrong parameters gets -32602 and runs nothing', async () => {
  const rpc = createRpc();
  const wrong = [
    undefined, null, [], 'list_sessions', 1, {}, { name: null }, { name: 1 }, { name: ['list_sessions'] }, { arguments: {} },
    ...[null, [], [{}], 'x', '', 1, 0, true, false].map(args => ({ name: 'list_sessions', arguments: args })),
  ];
  for (const params of wrong) {
    assert.deepEqual(await rpc.handle(request(5, 'tools/call', params)), failure(5, -32602, 'Invalid params'), inspect(params));
  }
  assert.deepEqual([rpc.asked, rpc.control.calls, rpc.log.entries], [[], [], []]);
});

test('what is not one JSON-RPC 2.0 message gets -32600, with its id only if it has a right one', async () => {
  const rpc = createRpc();
  const call = toolCall(1, 'list_sessions');
  const wrongId = (id) => [{ ...call, id }, null];
  const cases = [
    [[], null], [[call], null], [[call, call], null], [null, null], ['ping', null], [5, null], [true, null], [{}, null],
    ...[undefined, null, '', '1.0', '2', 2, 2.0, ['2.0']].map(jsonrpc => [{ ...call, jsonrpc }, 1]),
    [{ ...call, jsonrpc: '1.0', id: 'a' }, 'a'], [{ jsonrpc: '1.0', method: 'ping' }, null],
    ...[null, true, false, {}, [], [1], { id: 1 }].map(wrongId),
    wrongId(JSON.parse('1e400')), // it cannot be sent back
    [{ jsonrpc: '2.0', id: null, result: {} }, null],
  ];
  for (const [message, id] of cases) {
    assert.deepEqual(await rpc.handle(message), failure(id, -32600, 'Invalid Request'), inspect(message));
  }
  assert.deepEqual([rpc.asked, rpc.control.calls, rpc.log.entries], [[], [], []]);
});

test('every other id comes back as it is', async () => {
  const rpc = createRpc();
  for (const id of [0, 1, -1, 1.5, Number.MAX_SAFE_INTEGER, '', '0', '1', ' ', '__proto__', 'null', 'è 🙂', 'x'.repeat(1000)]) {
    const answer = JSON.parse(JSON.stringify(await rpc.handle(toolCall(id, 'list_sessions'))));
    assert.deepEqual(answer, toolResult(id, '["done"]'));
  }
});

test('notifications and responses get no answer, and a tools/call without an id never runs', async () => {
  const rpc = createRpc();
  const { id: _id, ...callWithoutId } = toolCall(1, 'stop_session', { sessionId: 's2' });
  const silent = [
    callWithoutId, { ...callWithoutId, params: null }, cancelOf(1), { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', method: 'ping' }, { jsonrpc: '2.0', method: 'unknown' }, { jsonrpc: '2.0', method: 5 }, { jsonrpc: '2.0' },
    { jsonrpc: '2.0', id: 1, result: {} }, failure('x', -32000, 'No'), { jsonrpc: '2.0', id: 1 },
    { jsonrpc: '2.0', id: 1, params: { name: 'stop_session', arguments: { sessionId: 's2' } } },
  ];
  for (const message of silent) assert.equal(await rpc.handle(message), null, inspect(message));
  assert.deepEqual([rpc.asked, rpc.control.calls, rpc.log.entries], [[], [], []]);
});

test('an unexpected error gets -32603, with its cause only in the log', async () => {
  const cause = new Error('database is locked: /Users/demo/data');
  const fail = () => { throw cause; };
  const circular = {};
  circular.self = circular;
  const cases = [
    ['who calls', {}, fail],
    ['who calls, later', {}, async () => fail()],
    ['who calls, as nothing', {}, async () => undefined],
    ['the call', { call: async () => fail() }],
    ['the call, at once', { call: fail }],
    ['a result that is not JSON', { call: async () => ({ ok: true, value: circular }) }],
    ['the list of tools', { tools: fail }, undefined, request(9, 'tools/list')],
  ];
  for (const [what, overrides, resolveCaller, message = toolCall(9, 'list_sessions')] of cases) {
    const rpc = createRpc(overrides);
    const answer = await rpc.handle(message, resolveCaller && { resolveCaller });
    assert.deepEqual(answer, failure(9, -32603, 'Internal error'), what);
    assert.equal(rpc.log.entries.length, 1, what);
    assert.ok(rpc.log.entries[0].some(part => part instanceof Error), what);
  }
});

test('cancelledRequest: the id that a cancellation names, with its type', () => {
  for (const id of [0, 1, '1', '', 'a', -2]) assert.equal(cancelledRequest(cancelOf(id)), id);
  const others = [
    undefined, null, 1, 'x', [], [cancelOf(1)], {}, cancelOf(undefined), { ...cancelOf(1), jsonrpc: '1.0' },
    { ...cancelOf(1), id: 5 }, { ...cancelOf(1), id: null }, { ...cancelOf(1), method: 'notifications/progress' },
    { ...cancelOf(1), params: null }, { ...cancelOf(1), params: undefined }, { ...cancelOf(1), method: undefined },
    request(1, 'tools/call', { requestId: 1 }),
  ];
  for (const message of others) assert.equal(cancelledRequest(message), undefined, inspect(message));
});

// --- The server, over HTTP ---

const SESSIONS = new Map([['token-1', 's1'], ['token-2', 's2']]);
const fakeTokens = { resolve: token => SESSIONS.get(token) ?? null };

/** A server on a free port. */
async function serve({ control = fakeControl(), tokens = fakeTokens, log = createLog() } = {}) {
  const server = newServer({ control, tokens, log });
  const port = await server.start(0);
  return { server, port, control, log };
}

/**
 * A connection whose bytes are written as they are. `answer()` is the next
 * whole answer: { status, headers, body, text }, where `text` is all of it.
 */
function connect(port) {
  const socket = net.connect(port, '127.0.0.1');
  opened.add(socket);
  socket.on('error', () => {}); // the server may reset it
  let isClosed = false;
  socket.on('close', () => { isClosed = true; });
  let received = Buffer.alloc(0);
  socket.on('data', (chunk) => { received = Buffer.concat([received, chunk]); });

  function takeAnswer() {
    const headEnd = received.indexOf('\r\n\r\n');
    if (headEnd < 0) return null;
    const [statusLine, ...lines] = received.subarray(0, headEnd).toString('latin1').split('\r\n');
    const headers = Object.fromEntries(lines.map((line) => {
      const colon = line.indexOf(':');
      return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()];
    }));
    const end = headEnd + 4 + Number(headers['content-length'] ?? 0);
    if (received.length < end) return null;
    const body = received.subarray(headEnd + 4, end).toString('utf8');
    const text = received.subarray(0, end).toString('latin1');
    received = received.subarray(end);
    return { status: Number(statusLine.split(' ')[1]), headers, body, text };
  }

  return {
    socket,
    write: (data) => { socket.write(data); },
    answer: () => until(takeAnswer, 'an answer'),
    hasAnswer: () => received.length > 0,
    closed: () => until(() => isClosed, 'the connection closes'),
    isClosed: () => isClosed,
  };
}

/** The text of a request that the server accepts, with the parts a test changes. `null` leaves one out. */
function rawRequest(port, {
  method = 'POST', target = '/mcp', version = '1.1', host = `127.0.0.1:${port}`, token = 'token-1', headers = [], body = '',
} = {}) {
  const sized = headers.some(header => /^(content-length|transfer-encoding):/i.test(header));
  return [
    `${method} ${target} HTTP/${version}`,
    ...[host].flat().filter(value => value !== null).map(value => `Host: ${value}`),
    ...(token === null ? [] : [`Authorization: Bearer ${token}`]),
    ...(sized ? [] : [`Content-Length: ${Buffer.byteLength(body)}`]),
    ...headers,
    '',
    body,
  ].join('\r\n');
}

const rawMessage = (port, message, changes = {}) => rawRequest(port, { body: JSON.stringify(message), ...changes });

/** Send one request over a connection of its own; its answer. */
async function exchange(port, text) {
  const connection = connect(port);
  connection.write(text);
  const answer = await connection.answer();
  connection.socket.destroy();
  return answer;
}

/** Send a message the way a client does; its status and JSON. */
async function post(port, message, { token = 'token-1', headers = {} } = {}) {
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: {
      ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: typeof message === 'string' ? message : JSON.stringify(message),
    signal: AbortSignal.timeout(LIMIT),
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, text, json: text ? JSON.parse(text) : null };
}

const PING = JSON.stringify(request(1, 'ping'));
const PONG = JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} });

/** A refusal says nothing but its status. */
function assertRefused(answer, status, what) {
  assert.equal(answer.status, status, what);
  assert.equal(answer.body, '', what);
  assert.equal(answer.headers['content-length'], '0', what);
  assert.equal(answer.headers['www-authenticate'], undefined, what);
  assert.equal(answer.headers['content-type'], undefined, what);
  assert.equal(answer.headers.allow, status === 405 ? 'POST' : undefined, what);
  for (const name of Object.keys(answer.headers)) assert.doesNotMatch(name, /^access-control|oauth|auth/, what);
}

test('requests are answered over HTTP as without it', async () => {
  const { port, control } = await serve();
  const initialized = await post(port, request(0, 'initialize', { protocolVersion: '2025-11-25' }));
  assert.equal(initialized.status, 200);
  assert.match(initialized.headers.get('content-type'), /^application\/json/);
  assert.equal(initialized.json.result.protocolVersion, '2025-06-18');
  assert.equal(initialized.json.result.serverInfo.name, 'switchboard');
  assert.equal(initialized.json.result.instructions, INSTRUCTIONS);
  assert.ok(initialized.json.result.capabilities.tools);

  // What Claude sends first. It goes on with `initialize` after this answer.
  const discovered = await post(port, request('d', 'server/discover', {}), { headers: { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'server/discover' } });
  assert.deepEqual([discovered.status, discovered.json], [200, failure('d', -32601, 'Method not found')]);

  assert.deepEqual((await post(port, request(1, 'tools/list'))).json.result.tools, JSON.parse(JSON.stringify(TOOLS)));
  assert.deepEqual((await post(port, toolCall(2, 'list_sessions', {}))).json, toolResult(2, '["done"]'));
  assert.deepEqual(control.calls[0].slice(0, 3), ['s1', 'list_sessions', {}]);
  const wrong = await post(port, request(3, 'tools/call', { name: 5 }));
  assert.deepEqual([wrong.status, wrong.json], [200, failure(3, -32602, 'Invalid params')]);
  const batch = await post(port, [request(1, 'ping')]);
  assert.deepEqual([batch.status, batch.json], [200, failure(null, -32600, 'Invalid Request')]);
});

test('a first request may be a tools/call, with any protocol version', async () => {
  const { port, control } = await serve();
  for (const version of [null, '2025-06-18', '2026-07-28', '1900-01-01', 'x', '']) {
    const headers = version === null ? {} : { 'MCP-Protocol-Version': version };
    const { status, json } = await post(port, toolCall(1, 'list_sessions'), { headers });
    assert.deepEqual([status, json], [200, toolResult(1, '["done"]')], String(version));
  }
  assert.equal(control.calls.length, 6);
});

test('notifications and responses get 202 with no body', async () => {
  const { port, control } = await serve();
  const messages = [
    { jsonrpc: '2.0', method: 'notifications/initialized' }, cancelOf(1), cancelOf(undefined),
    { jsonrpc: '2.0', id: 1, result: {} }, { jsonrpc: '2.0', method: 'tools/call', params: { name: 'list_sessions' } },
  ];
  for (const message of messages) {
    const answer = await exchange(port, rawMessage(port, message));
    assert.deepEqual([answer.status, answer.body, answer.headers['content-length']], [202, '', '0'], JSON.stringify(message));
  }
  assert.deepEqual([control.calls, control.checked], [[], []]);
});

test('invalid JSON gets HTTP 400 and -32700', async () => {
  const { port, log } = await serve();
  for (const body of ['', ' ', '{', 'x', '{"jsonrpc":"2.0",}', `${PING}${PING}`, '﻿' + PING, 'undefined']) {
    const answer = await exchange(port, rawRequest(port, { body }));
    assert.equal(answer.status, 400, body);
    assert.deepEqual(JSON.parse(answer.body), failure(null, -32700, 'Parse error'), body);
  }
  assert.deepEqual(log.entries, []);
});

test('the checks are made in order, and a refusal says nothing but its status', async () => {
  const control = fakeControl();
  const asked = [];
  const tokens = { resolve: (token) => { asked.push(token); return fakeTokens.resolve(token); } };
  const { port } = await serve({ control, tokens });
  const tooLong = ['Content-Length: 1048577'];
  const all = { target: '/other', method: 'PUT', token: 'wrong', headers: tooLong };
  const steps = [
    [403, { ...all, headers: ['Origin: http://127.0.0.1', ...tooLong] }],
    [403, { ...all, host: 'example.com' }],
    [404, all],
    [405, { ...all, target: '/mcp' }],
    [401, { ...all, target: '/mcp', method: 'POST' }],
    [413, { headers: tooLong }],
  ];
  for (const [status, changes] of steps) {
    // Only the head is sent: no refusal waits for a body.
    assertRefused(await exchange(port, rawRequest(port, changes)), status, `${status} ${JSON.stringify(changes)}`);
  }
  assert.deepEqual(asked, ['wrong', 'token-1'], 'the token is looked at only once the rest is right');
  assert.deepEqual([control.calls, control.checked], [[], []]);
});

test('a request with any Origin header gets 403', async () => {
  const { port } = await serve();
  const origins = ['null', '', ' ', `http://127.0.0.1:${port}`, `http://localhost:${port}`, 'https://example.com', 'file://'];
  for (const origin of origins) {
    for (const name of ['Origin', 'origin', 'ORIGIN']) {
      const answer = await exchange(port, rawRequest(port, { body: PING, headers: [`${name}: ${origin}`] }));
      assertRefused(answer, 403, `${name}: ${origin}`);
    }
  }
  // As a browser asks before a page's request, and as fetch sends one.
  const preflight = { method: 'OPTIONS', token: null, headers: ['Origin: https://example.com', 'Access-Control-Request-Method: POST'] };
  assertRefused(await exchange(port, rawRequest(port, preflight)), 403);
  assert.equal((await post(port, request(1, 'ping'), { headers: { Origin: 'null' } })).status, 403);
});

test('only the two hosts with the port in use are accepted', async () => {
  const { port } = await serve();
  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`]) {
    const answer = await exchange(port, rawRequest(port, { host, body: PING }));
    assert.deepEqual([answer.status, answer.body], [200, PONG], host);
  }
  const otherPort = port === 65535 ? 1024 : port + 1;
  const wrong = [
    null, '', '127.0.0.1', 'localhost', '127.0.0.1:', `127.0.0.1:${otherPort}`, `localhost:${otherPort}`, '127.0.0.1:80',
    `[::1]:${port}`, '[::1]', `[::ffff:127.0.0.1]:${port}`, `0.0.0.0:${port}`, `127.0.0.2:${port}`, `127.1:${port}`, `2130706433:${port}`,
    `example.com:${port}`, 'example.com', `127.0.0.1.example.com:${port}`, `localhost.example.com:${port}`,
    `localhost.:${port}`, `LOCALHOST:${port}`, `127.0.0.1:0${port}`, `user@127.0.0.1:${port}`, `http://127.0.0.1:${port}`,
    `127.0.0.1:${port},example.com`,
    [`127.0.0.1:${port}`, 'example.com'], ['example.com', `127.0.0.1:${port}`], [`127.0.0.1:${port}`, `127.0.0.1:${port}`],
  ];
  for (const host of wrong) {
    assertRefused(await exchange(port, rawRequest(port, { host, body: PING })), 403, JSON.stringify(host));
  }
  assertRefused(await exchange(port, rawRequest(port, { host: null, version: '1.0', body: PING })), 403, 'HTTP/1.0');
});

test('another path gets 404, and another method 405', async () => {
  const { port } = await serve();
  const paths = ['/', '/mcp/', '/mcp/x', '//mcp', '/MCP', '/%6dcp', '/mcpx', '/x?/mcp', '*', `http://127.0.0.1:${port}/mcp`];
  for (const target of paths) {
    assertRefused(await exchange(port, rawRequest(port, { target, body: PING })), 404, target);
  }
  const withQuery = await exchange(port, rawRequest(port, { target: '/mcp?token=token-2', body: PING }));
  assert.equal(withQuery.status, 200, 'the path is /mcp');
  for (const method of ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    assertRefused(await exchange(port, rawRequest(port, { method })), 405, method);
  }
  const get = await fetch(`http://127.0.0.1:${port}/mcp`, {
    headers: { Accept: 'text/event-stream', Authorization: 'Bearer token-1' }, signal: AbortSignal.timeout(LIMIT),
  });
  assert.deepEqual([get.status, get.headers.get('allow'), await get.text()], [405, 'POST', '']);
});

test('a request without a valid token gets 401', async () => {
  const { port, control } = await serve();
  const body = JSON.stringify({ ...toolCall('token-1', 'list_sessions', { token: 'token-1' }), token: 'token-1' });
  const wrong = [
    [], ['Authorization:'], ['Authorization: token-1'], ['Authorization: Bearer'], ['Authorization: Bearer wrong'],
    ['Authorization: Basic token-1'], ['Authorization: Bearer token-1 token-1'], ['Authorization: Bearer token-1,token-2'],
    ['Authorization: Bearer "token-1"'], ['Authorization: xBearer token-1'], ['Authorization: Bearertoken-1'],
    ['Authorization: Bearer __proto__'], ['Proxy-Authorization: Bearer token-1'], ['Cookie: token=token-1'],
    ['X-Authorization: Bearer token-1', 'Mcp-Session-Id: token-1'],
    ['Authorization: Bearer wrong', 'Authorization: Bearer token-1'],
  ];
  for (const headers of wrong) {
    const answer = await exchange(port, rawRequest(port, { target: '/mcp?token=token-1', token: null, headers, body }));
    assertRefused(answer, 401, JSON.stringify(headers));
  }
  assert.equal((await post(port, request(1, 'ping'), { token: null })).status, 401);
  assert.deepEqual([control.calls, control.checked], [[], []]);
  for (const header of ['Authorization: bearer token-1', 'authorization: BEARER  token-1']) {
    const answer = await exchange(port, rawRequest(port, { token: null, headers: [header], body: PING }));
    assert.equal(answer.status, 200, 'the name of the scheme can be in any case');
  }
});

/** A body in chunks of one size, the last one shorter. Without its end, the client has not finished. */
function chunked(text, { size = 65_536, ended = true } = {}) {
  let out = '';
  for (let at = 0; at < text.length; at += size) {
    const piece = text.slice(at, at + size);
    out += `${piece.length.toString(16)}\r\n${piece}\r\n`;
  }
  return out + (ended ? '0\r\n\r\n' : '');
}

const CHUNKED = ['Transfer-Encoding: chunked'];

test('a body of exactly 1 MB is read, whether its length is given or not', async () => {
  const { port } = await serve();
  const body = PING.padEnd(MAX_BODY, ' ');
  for (const text of [
    rawRequest(port, { body }),
    rawRequest(port, { headers: CHUNKED, body: chunked(body) }),
    rawRequest(port, { headers: CHUNKED, body: chunked(body, { size: MAX_BODY }) }),
  ]) {
    const answer = await exchange(port, text);
    assert.deepEqual([answer.status, answer.body], [200, PONG]);
  }
});

test('a body one byte over 1 MB gets 413, and is not used', async () => {
  const { port, control } = await serve();
  const body = JSON.stringify(toolCall(1, 'list_sessions')).padEnd(MAX_BODY + 1, ' ');
  for (const text of [
    rawRequest(port, { body }),
    rawRequest(port, { headers: ['Content-Length: 1048577'] }), // refused by its length alone
    rawRequest(port, { headers: ['Content-Length: 99999999999999'] }),
    rawRequest(port, { headers: CHUNKED, body: chunked(body) }),
    rawRequest(port, { headers: CHUNKED, body: chunked(body, { ended: false }) }), // without waiting for its end
    rawRequest(port, { headers: CHUNKED, body: chunked(body, { size: 1_000_000, ended: false }) }),
  ]) {
    assertRefused(await exchange(port, text), 413, text.slice(0, 200));
  }
  // The limit is in bytes: this has fewer characters.
  const wide = `"${'è'.repeat(MAX_BODY / 2)}"`;
  assert.equal((await post(port, wide)).status, 413);
  assert.deepEqual(control.calls, []);
});

test('a client that waits to be asked for its body is asked only once its token is accepted', async () => {
  const { port } = await serve();
  const expect = 'Expect: 100-continue';
  assertRefused(await exchange(port, rawRequest(port, { token: 'wrong', headers: [expect, 'Content-Length: 50'] })), 401);
  assertRefused(await exchange(port, rawRequest(port, { headers: [expect, 'Content-Length: 1048577'] })), 413);
  assertRefused(await exchange(port, rawRequest(port, { headers: [expect, 'Content-Length: 50', 'Origin: null'] })), 403);

  const connection = connect(port);
  connection.write(rawRequest(port, { headers: [expect, `Content-Length: ${PING.length}`] }));
  assert.equal((await connection.answer()).status, 100);
  connection.write(PING);
  const answer = await connection.answer();
  assert.deepEqual([answer.status, answer.body], [200, PONG]);
  // HTTP/1.0 has no such answer.
  const old = await exchange(port, rawRequest(port, { version: '1.0', headers: [expect], body: PING }));
  assert.deepEqual([old.status, old.body], [200, PONG]);
});

test('a client that is still sending a long body gets its refusal, every time', async () => {
  const { port } = await serve();
  const body = Buffer.alloc(4 * MAX_BODY, 'a');
  const withHttp = token => within(new Promise((resolve) => {
    const sent = http.request({
      port, host: '127.0.0.1', path: '/mcp', method: 'POST', agent: false,
      headers: { Authorization: `Bearer ${token}`, 'Content-Length': body.length },
    });
    sent.on('socket', socket => opened.add(socket));
    sent.on('response', (response) => { response.resume(); resolve(response.statusCode); });
    sent.on('error', err => resolve(err.code));
    sent.end(body);
  }), 'an answer to http.request');
  const withFetch = (token) => {
    const options = { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body, signal: AbortSignal.timeout(LIMIT) };
    return fetch(`http://127.0.0.1:${port}/mcp`, options).then(response => response.status, err => err.cause?.code || err.message);
  };
  for (let round = 0; round < 8; round++) {
    assert.deepEqual([await withHttp('token-1'), await withFetch('token-1')], [413, 413]);
    assert.deepEqual([await withHttp('wrong'), await withFetch('wrong')], [401, 401]);
  }
});

test('after a refusal, the connection closes even if the body never ends', async () => {
  const { port } = await serve();
  const endless = [
    [401, rawRequest(port, { token: 'wrong', headers: ['Content-Length: 1000'] })],
    [413, rawRequest(port, { headers: CHUNKED, body: chunked('a'.repeat(MAX_BODY + 1), { ended: false }) })],
  ];
  await Promise.all(endless.map(async ([status, text]) => {
    const connection = connect(port);
    connection.write(text);
    const answer = await connection.answer();
    assert.deepEqual([answer.status, answer.headers.connection], [status, 'close']);
    await connection.closed();
  }));
});

test('a body that stops halfway runs nothing, and the server goes on', async () => {
  const { port, control, log } = await serve();
  const body = JSON.stringify(toolCall(1, 'list_sessions'));
  const whole = rawRequest(port, { body });
  const halves = [
    whole.slice(0, -5), // all but the end of the body
    whole.slice(0, whole.indexOf('\r\n\r\n') + 4), // only the head
    whole.slice(0, 30),
    rawRequest(port, { headers: CHUNKED, body: chunked(body, { ended: false }) }),
    rawRequest(port, { headers: CHUNKED, body: '40\r\n{"json' }),
  ];
  for (const half of halves) {
    for (const leave of [socket => socket.destroy(), socket => socket.end(), socket => socket.resetAndDestroy()]) {
      const connection = connect(port);
      await within(new Promise((resolve) => { connection.socket.write(half, resolve); }), 'half of a request is sent');
      leave(connection.socket);
      await connection.closed();
    }
  }
  assert.equal((await post(port, request(1, 'ping'))).status, 200);
  assert.deepEqual([control.calls, control.checked, log.entries], [[], [], []]);
});

test('a call whose connection is already gone when its body has arrived does not run', async (t) => {
  const servers = captureServers(t);
  const { port, control, log } = await serve();
  let gone = 0;
  servers[0].prependListener('request', (req) => {
    req.once('end', () => { gone += 1; req.socket.destroy(); });
  });
  const connection = connect(port);
  connection.write(rawMessage(port, toolCall(1, 'list_sessions')));
  await connection.closed();
  await delay(5);
  assert.equal(gone, 1, 'its whole body had arrived');
  assert.deepEqual([control.calls, control.checked, log.entries], [[], [], []]);
});

test('text that arrives in pieces is put together as it was', async () => {
  const { port, control } = await serve();
  const body = Buffer.from(JSON.stringify(toolCall('è🙂', 'start_session', { prompt: 'perché 🙂' })));
  const connection = connect(port);
  connection.socket.setNoDelay(true);
  connection.write(rawRequest(port, { headers: [`Content-Length: ${body.length}`] }));
  for (const byte of body) {
    connection.write(Buffer.from([byte]));
    await new Promise((resolve) => { setImmediate(resolve); });
  }
  assert.deepEqual(JSON.parse((await connection.answer()).body), toolResult('è🙂', '["done"]'));
  assert.deepEqual(control.calls[0].slice(0, 3), ['s1', 'start_session', { prompt: 'perché 🙂' }]);
});

test('several requests on one connection are each checked on their own', async () => {
  const { port, control } = await serve();
  const connection = connect(port);
  const steps = [
    [rawMessage(port, toolCall(1, 'list_sessions')), 200],
    [rawMessage(port, toolCall(2, 'list_sessions'), { token: 'token-2' }), 200],
    [rawMessage(port, { jsonrpc: '2.0', method: 'notifications/initialized' }), 202],
    [rawRequest(port, { body: '{' }), 400],
    [rawMessage(port, toolCall(3, 'list_sessions'), { headers: ['MCP-Protocol-Version: 2025-06-18'] }), 200],
  ];
  for (const [text, status] of steps) {
    connection.write(text);
    assert.equal((await connection.answer()).status, status);
  }
  assert.deepEqual(control.calls.map(([callerId]) => callerId), ['s1', 's2', 's1']);
  // A token that was accepted before does not help the next request.
  connection.write(rawMessage(port, toolCall(4, 'list_sessions'), { token: null }));
  assertRefused(await connection.answer(), 401);
  await connection.closed();
  assert.equal(control.calls.length, 3);
});

test('requests sent together on one connection are answered in order', async () => {
  const first = Promise.withResolvers();
  const control = fakeControl({
    call: async (_caller, _tool, { n }) => {
      if (n === 1) await first.promise;
      return { ok: true, value: n };
    },
  });
  const { port } = await serve({ control });
  const connection = connect(port);
  connection.write([1, 2, 3].map(n => rawMessage(port, toolCall(n, 'list_sessions', { n }))).join(''));
  await post(port, request(1, 'ping'));
  assert.equal(connection.hasAnswer(), false);
  first.resolve();
  for (const n of [1, 2, 3]) assert.deepEqual(JSON.parse((await connection.answer()).body), toolResult(n, String(n)));
});

test('an error on one connection or request does not stop the server', async (t) => {
  const servers = captureServers(t);
  const { port, log } = await serve();
  for (const garbage of ['\0\0\0', 'GET\r\n\r\n', 'POST /mcp HTTP/9.9\r\n\r\n', `POST /mcp HTTP/1.1\r\nX: ${'a'.repeat(100_000)}\r\n\r\n`,
    rawRequest(port, { headers: ['Content-Length: 5', 'Transfer-Encoding: chunked'] }), 'CONNECT example.com:443 HTTP/1.1\r\nHost: x\r\n\r\n']) {
    const connection = connect(port);
    connection.write(garbage);
    await connection.closed();
  }
  // What Node reports while it listens, such as too many open files.
  servers[0].emit('error', Object.assign(new Error('accept EMFILE'), { code: 'EMFILE' }));
  assert.equal(log.entries.length, 1);
  assert.equal((await post(port, request(1, 'ping'))).status, 200);
});

test('an unexpected error outside an answer gets 500 and says nothing, and is logged only once the token is accepted', async () => {
  const cause = new Error('database is locked: /Users/demo/data');
  let lookups = 0;
  let failsAt = 0;
  const tokens = {
    resolve(token) {
      lookups += 1;
      if (lookups === failsAt) throw cause;
      return fakeTokens.resolve(token);
    },
  };
  const { port, log, control } = await serve({ tokens });
  // At the first lookup, anybody may have sent the request.
  for (const token of ['token-1', 'wrong']) {
    [lookups, failsAt] = [0, 1];
    assertRefused(await exchange(port, rawMessage(port, toolCall(1, 'list_sessions'), { token })), 500, token);
    assert.deepEqual(log.entries, [], token);
  }
  // At the second, the token had been accepted.
  [lookups, failsAt] = [0, 2];
  assertRefused(await exchange(port, rawMessage(port, toolCall(1, 'list_sessions'))), 500);
  assert.deepEqual(log.entries.map(entry => entry.at(-1)), [cause]);
  assert.deepEqual(control.calls, []);
  failsAt = 0;
  assert.equal((await post(port, request(1, 'ping'))).status, 200);
});

// --- Every check, on the system's Node and on Electron's ---

/**
 * What requests of every kind get, as raw bytes to a real server, and what is
 * logged. The app runs on the Node inside Electron, whose HTTP code is not the
 * same as this one's, so this runs on both. There it runs as text: outside
 * itself it uses only rawRequest and chunked. Every case that gets something
 * else is in the error, and every wait has a limit.
 */
async function checkEveryRequest(root) {
  const assert = require('node:assert/strict');
  const net = require('node:net');
  const path = require('node:path');
  const { createMcpHttpServer } = require(path.join(root, 'session-control-mcp'));
  const CLOSES = ['401', '403', '404', '405', '413', '417', '500']; // a refusal closes its connection
  const CALL = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_sessions' } });
  const MAX_BODY = 1_048_576;
  const sockets = new Set();
  const servers = [];
  const wrong = [];

  async function serve(tokens) {
    const served = { logged: [], calls: 0 };
    const add = (...args) => { served.logged.push(String(args.at(-1))); };
    const server = createMcpHttpServer({
      control: {
        tools: () => [],
        checkCaller: callerId => ({ ok: true, callerId }),
        call: async (callerId) => { served.calls += 1; return { ok: true, value: callerId }; },
      },
      tokens, log: { error: add, warn: add, info: add, debug: add }, appVersion: '1.2.3',
    });
    servers.push(server);
    served.port = await server.start(0);
    return served;
  }

  /**
   * Send each text once the one before it has its answer, over one connection.
   * Resolves every status that comes back, in order, such as "100 200". After a
   * refusal it waits for the connection to close. `endless` goes on sending.
   */
  function send(port, texts, { answers = texts.length, endless = false } = {}) {
    return new Promise((resolve) => {
      const socket = net.connect(port, '127.0.0.1');
      sockets.add(socket);
      let received = '';
      let sent = 1;
      let pump = null;
      const statuses = () => [...received.matchAll(/HTTP\/1\.1 (\d{3}) /g)].map(match => match[1]);
      const end = (note) => {
        clearTimeout(limit);
        clearInterval(pump);
        socket.destroy();
        resolve([...statuses(), ...note].join(' '));
      };
      const limit = setTimeout(() => end(['NOT CLOSED']), 4000);
      socket.on('error', () => {}); // a reset is one way to close it
      socket.on('close', () => end([]));
      socket.on('connect', () => {
        socket.write(texts[0]);
        if (endless) pump = setInterval(() => socket.write(chunked('a'.repeat(1000), { ended: false })), 5);
      });
      socket.on('data', (data) => {
        received += data.toString('latin1');
        const final = statuses().filter(status => status !== '100');
        if (final.length === sent && sent < texts.length) {
          socket.write(texts[sent]);
          sent += 1;
        } else if (final.length >= answers && !CLOSES.includes(final.at(-1))) {
          end([]);
        }
      });
    });
  }

  try {
    const names = { 'token-1': 's1', 'token-2': 's2' };
    const main = await serve({ resolve: token => (Object.hasOwn(names, token) ? names[token] : null) });
    const { port } = main;
    const OURS = `127.0.0.1:${port}`;
    const late = Array.from({ length: 2100 }, () => 'a: b'); // Node's default limit is 1000
    const tooLong = 'Content-Length: 1048577';
    const cases = [];
    const add = (what, expected, changes) => { cases.push([what, expected, { body: CALL, ...changes }]); };

    // Names that every object has. They come before anything else is right, too.
    for (const name of ['__proto__', 'constructor', '__PROTO__', 'Constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
      for (const odd of [[`${name}: x`], [`${name}: x`, `${name}: y`], [`${name}:`]]) {
        const what = odd.join(' + ');
        add(`${what}, without a token`, '401', { token: null, headers: odd });
        add(`${what}, with a wrong token`, '401', { token: 'wrong', headers: odd });
        add(`${what}, with an Origin and no token`, '403', { token: null, headers: [...odd, 'Origin: http://example.com'] });
        add(`${what}, with an Origin first`, '403', { headers: ['Origin: null', ...odd] });
        add(`${what}, with another Host`, '403', { host: 'example.com', headers: odd });
        add(`${what}, with everything right`, '200', { headers: odd });
      }
    }

    // Headers after the first 1000, and names in any case.
    add('a late Origin', '403', { headers: [...late, 'Origin: http://example.com'] });
    add('a late Origin in another case, empty', '403', { headers: [...late, 'oRiGiN:'] });
    add('a late Origin, without a token', '403', { token: null, headers: [...late, 'ORIGIN: null'] });
    add('a late second Host', '403', { headers: [...late, 'hOsT: example.com'] });
    add('a late second Host, the same one', '403', { headers: [...late, `HOST: ${OURS}`] });
    add('a late Host, the only one', '200', { host: null, headers: [...late, `hOsT: ${OURS}`] });
    add('a late wrong Host, the only one', '403', { host: null, headers: [...late, 'Host: example.com'] });
    add('a late Authorization, the only one', '200', { token: null, headers: [...late, 'AUTHORIZATION: Bearer token-1'] });
    add('a late wrong Authorization', '401', { token: null, headers: [...late, 'Authorization: Bearer wrong'] });
    add('a late Content-Length over the limit', '413', { headers: [...late, tooLong] });
    add('a late Expect: other', '417', { headers: [...late, 'Expect: other'] });
    add('a late Expect: 100-continue', '100 200', { headers: [...late, 'Expect: 100-continue'] });
    add('many headers and nothing wrong', '200', { headers: late });
    add('a second Host in another case', '403', { headers: ['hOST: example.com'] });
    add('an Origin in another case', '403', { headers: ['oRIGIN: null'] });

    // The order of the checks: each request is wrong in all that follows, too.
    for (const expectation of [[], ['Expect: other'], ['Expect: 100-continue, other'], ['Expect:']]) {
      const all = { target: '/other', method: 'PUT', token: 'wrong', headers: [...expectation, tooLong], body: '' };
      const what = expectation[0] ?? 'no Expect';
      add(`${what}: Origin`, '403', { ...all, headers: ['Origin: null', ...all.headers] });
      add(`${what}: Host`, '403', { ...all, host: 'example.com' });
      add(`${what}: no Host`, '403', { ...all, host: null });
      add(`${what}: path`, '404', all);
      add(`${what}: method`, '405', { ...all, target: '/mcp' });
      add(`${what}: token`, '401', { ...all, target: '/mcp', method: 'POST' });
      add(`${what}: what comes after the token`, expectation.length ? '417' : '413', { headers: all.headers, body: '' });
    }
    add('100-continue without a token', '401', { token: null, headers: ['Expect: 100-continue'] });
    add('100-continue with an Origin', '403', { headers: ['Expect: 100-continue', 'Origin: null'] });
    add('100-continue and a body too long', '413', { headers: ['Expect: 100-continue', tooLong], body: '' });

    // Only one Expect, with only 100-continue, is asked for its body.
    for (const value of ['100-continue', '100-CONTINUE', '  100-Continue  ']) add(`Expect: "${value}"`, '100 200', { headers: [`Expect: ${value}`] });
    add('EXPECT: 100-continue', '100 200', { headers: ['EXPECT: 100-continue'] });
    for (const value of ['', 'other', 'OTHER', '100-continue, other', 'other, 100-continue', '100-continue, 100-continue', '100-continue,',
      '100-continue;q=1', 'x-100-continue', '100-continuex', '100', '"100-continue"']) {
      add(`Expect: "${value}"`, '417', { headers: [`Expect: ${value}`] });
      add(`Expect: "${value}", HTTP/1.0`, '417', { version: '1.0', headers: [`Expect: ${value}`] });
    }
    for (const pair of [['100-continue', 'other'], ['other', '100-continue'], ['100-continue', '100-continue'], ['', '100-continue']]) {
      add(`two Expect headers: ${JSON.stringify(pair)}`, '417', { headers: [`Expect: ${pair[0]}`, `eXPECT: ${pair[1]}`] });
    }
    add('100-continue, HTTP/1.0: there is no 100', '200', { version: '1.0', headers: ['Expect: 100-continue'] });

    // The main cases of each check.
    for (const origin of ['null', '', `http://${OURS}`]) add(`Origin: "${origin}"`, '403', { headers: [`Origin: ${origin}`] });
    for (const host of [null, '', '127.0.0.1', `[::1]:${port}`, `localhost.:${port}`, `LOCALHOST:${port}`, [OURS, OURS], [OURS, 'example.com']]) {
      add(`Host: ${JSON.stringify(host)}`, '403', { host });
    }
    add('Host: localhost', '200', { host: `localhost:${port}` });
    for (const target of ['/', '/mcp/', `http://${OURS}/mcp`]) add(target, '404', { target });
    for (const method of ['GET', 'HEAD', 'OPTIONS']) add(method, '405', { method });
    add('Upgrade', '200', { headers: ['Connection: Upgrade', 'Upgrade: websocket'] });
    add('Upgrade with an Origin', '403', { headers: ['Connection: Upgrade', 'Upgrade: websocket', 'Origin: null'] });
    for (const authorization of [[], ['Bearer wrong'], ['Basic token-1'], ['Bearer __proto__'], ['Bearer constructor'], ['']]) {
      add(`Authorization: ${JSON.stringify(authorization)}`, '401', { token: null, headers: authorization.map(value => `Authorization: ${value}`) });
    }
    add('invalid JSON', '400', { body: '{' });
    add('a notification', '202', { body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'list_sessions' } }) });
    add('1 MB', '200', { body: CALL.padEnd(MAX_BODY, ' ') });
    add('1 MB and a byte', '413', { body: CALL.padEnd(MAX_BODY + 1, ' ') });
    const inChunks = length => ({ headers: ['Transfer-Encoding: chunked'], body: chunked(CALL.padEnd(length, ' ')) });
    add('1 MB in chunks', '200', inChunks(MAX_BODY));
    add('1 MB and a byte in chunks', '413', inChunks(MAX_BODY + 1));

    let expectedCalls = 0;
    const check = (what, expected, got) => { if (got !== expected) wrong.push(`${what}: "${got}" and not "${expected}"`); };
    // Many at a time: if some never close, the others still have time to say what they got.
    const tasks = [];
    const runTasks = async () => {
      while (tasks.length) await Promise.all(tasks.splice(0, 60).map(task => task()));
    };
    for (const [what, expected, changes] of cases) {
      tasks.push(async () => check(what, expected, await send(port, [rawRequest(port, changes)])));
      if (expected.endsWith('200')) expectedCalls += 1;
    }

    // On one connection, only a later request is wrong, whether it waits for the first answer or not.
    const right = rawRequest(port, { body: CALL });
    for (const [status, changes] of [
      ['403', { headers: ['Origin: null'] }],
      ['403', { headers: ['hOsT: example.com'] }],
      ['403', { headers: [...late, 'Origin: null'] }],
      ['403', { token: null, headers: ['__proto__: x', 'Origin: null'] }],
      ['401', { token: null, headers: ['__proto__: x'] }],
      ['401', { token: null, headers: ['constructor: x'] }],
      ['401', { token: null, headers: ['Expect: other'] }],
      ['417', { headers: ['Expect: other'] }],
      ['417', { headers: ['Expect: 100-continue', 'Expect: other'] }],
    ]) {
      const later = rawRequest(port, { body: CALL, ...changes });
      const what = `a later request: ${JSON.stringify(changes).replace(/("a: b",)+/, '(many),')}`;
      tasks.push(async () => check(what, `200 200 ${status}`, await send(port, [right, right, later])));
      tasks.push(async () => check(`${what}, sent together`, `200 200 ${status}`, await send(port, [right + right + later], { answers: 3 })));
      expectedCalls += 4;
    }
    await runTasks();

    // A body that never ends does not keep a refused connection open.
    await Promise.all([
      ['417', { headers: ['Expect: other'] }],
      ['401', { token: null, headers: ['Expect: other'] }],
      ['403', { host: 'example.com', token: null, headers: ['Expect: other'] }],
      ['401', { token: null, headers: ['__proto__: x'] }],
      ['403', { headers: [...late, 'Origin: null'] }],
    ].map(async ([status, changes]) => {
      const headers = [...changes.headers, 'Transfer-Encoding: chunked'];
      const what = `an endless body: ${JSON.stringify(changes).replace(/("a: b",)+/, '(many),')}`;
      check(what, status, await send(port, [rawRequest(port, { ...changes, headers })], { endless: true }));
    }));

    // Repeated Authorization headers: one token, the first, is both checked and used.
    for (const [first, second, expected] of [['token-1', 'token-2', 's1'], ['token-2', 'token-1', 's2'], ['token-1', 'wrong', 's1'], ['wrong', 'token-1', null]]) {
      for (const between of [[], late]) {
        const headers = [`Authorization: Bearer ${first}`, ...between, `aUTHORIZATION: Bearer ${second}`];
        const response = await new Promise((resolve) => {
          const socket = net.connect(port, '127.0.0.1');
          sockets.add(socket);
          let text = '';
          const limit = setTimeout(() => socket.destroy(), 4000);
          socket.on('error', () => {});
          socket.on('close', () => { clearTimeout(limit); resolve(text); });
          socket.on('data', (data) => { text += data.toString('latin1'); });
          socket.write(rawRequest(port, { token: null, headers: [...headers, 'Connection: close'], body: CALL }));
        });
        const caller = /HTTP\/1\.1 200 /.test(response) ? JSON.parse(JSON.parse(response.split('\r\n\r\n')[1]).result.content[0].text) : null;
        check(`Authorization ${first} then ${second}${between.length ? ', late' : ''}: who calls`, String(expected), String(caller));
        if (expected) expectedCalls += 1;
      }
    }

    // What Node's own parser refuses. What it answers is its own business.
    for (const text of ['\0\0\0\r\n\r\n', 'GET\r\n\r\n', `POST /mcp HTTP/9.9\r\nHost: ${OURS}\r\n\r\n`, `CONNECT x:1 HTTP/1.1\r\nHost: ${OURS}\r\n\r\n`,
      rawRequest(port, { token: null, headers: [`X: ${'a'.repeat(20_000)}`] }), rawRequest(port, { token: null, headers: ['Origin : x'] }),
      rawRequest(port, { token: null, headers: ['X: a', ' Origin: x'] }), rawRequest(port, { token: null, headers: ['Content-Length: 5', 'Content-Length: 6'] }),
      rawRequest(port, { token: null, headers: ['Content-Length: 5', 'Transfer-Encoding: chunked'] })]) {
      tasks.push(async () => {
        const got = await send(port, [text]);
        if (!['', '400', '431', '505'].includes(got)) wrong.push(`${JSON.stringify(text.slice(0, 60))}: "${got}"`);
      });
    }
    await runTasks();
    check('afterwards', '200', await send(port, [right]));
    expectedCalls += 1;
    check('the calls that ran', String(expectedCalls), String(main.calls));
    check('entries in the log', '0', String(main.logged.length));

    // When the database fails, a request whose token is not known to be valid says nothing in the log.
    const failing = await serve({ resolve() { throw new Error('database is locked'); } });
    for (const token of ['token-1', 'A'.repeat(43)]) {
      check('a lookup that fails', '500', await send(failing.port, [rawRequest(failing.port, { token, body: CALL })]));
    }
    check('entries in the log when the first lookup fails', '0', String(failing.logged.length));
  } finally {
    for (const socket of sockets) socket.destroy();
    for (const server of servers) server.stop().catch(() => {});
  }
  assert.deepEqual(wrong, []);
}

test("every check, on this system's Node", () => checkEveryRequest(path.join(__dirname, '..')));

test('every check, on the Node inside Electron, as in the app', () => {
  const root = path.join(__dirname, '..');
  const result = spawnSync(require('electron'), ['-e', `
    ${rawRequest}
    ${chunked}
    ${checkEveryRequest}
    checkEveryRequest(${JSON.stringify(root)}).then(() => {
      process.stdout.write('finished on Electron ' + process.versions.electron);
      process.exit(0);
    }, (err) => {
      console.error(err);
      process.exit(1);
    });
  `], {
    cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8',
    timeout: 25_000, killSignal: 'SIGKILL', maxBuffer: 1 << 24,
  });
  assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
  assert.match(result.stdout, /finished on Electron \d+/);
});

// --- Who calls ---

const FOLDER = '/Users/demo/app';

/**
 * The real core and the real tokens, with a server: rows as db.js has them,
 * and live sessions as main.js keeps them. `signals` has the signal of each
 * call, in order; `timers` has the waits that are not over.
 */
async function startApp() {
  const rows = new Map();
  const active = new Map();
  const row = (id) => {
    if (!rows.has(id)) rows.set(id, { sessionId: id, launchedBy: null, squadId: null, squadName: null, controlTokenHash: null });
    return rows.get(id);
  };
  const find = matches => [...rows.values()].filter(matches);
  const db = {
    getMeta: id => rows.get(id) ?? null,
    getCachedSession: () => null,
    setSessionLaunch: (id, launch) => { Object.assign(row(id), launch); },
    countLaunchedBy: id => find(r => r.launchedBy === id).length,
    squadMembers: squadId => find(r => r.squadId === squadId),
    setControlTokenHash: (id, hash) => { row(id).controlTokenHash = hash; },
    sessionIdForTokenHash: hash => find(r => r.controlTokenHash === hash)[0]?.sessionId ?? null,
  };
  const log = createLog();
  const timers = new Set();
  const launches = [];
  const signals = [];
  const foldersOff = new Set();
  const app = { row, log, timers, launches, signals, foldersOff, launch: async () => ({ error: 'Not here.' }), readTail: async () => ({ messages: [] }) };
  const core = createSessionControl({
    launcher: { launch: (spec) => { launches.push(spec); return app.launch(spec); } },
    db,
    projects: {
      listProjects: () => [], listProjectFolders: () => [], listTracks: () => [], listProjectSessions: () => [],
      hasSessions: () => false, isInside,
    },
    liveStates: () => sessionStates(active),
    liveState: id => sessionStates(active).find(session => session.sessionId === id) || null,
    readTail: (...args) => app.readTail(...args),
    stopSession: async () => ({ ok: false }),
    settingsFor: folder => ({
      agentSessions: !foldersOff.has(folder), agentSessionsMaxChildren: 6, agentSessionsMaxDepth: 2, agentSessionsMaxRunning: 10,
    }),
    isCliEnabled: () => true,
    newId: () => 'new-squad',
    log,
    setTimer: (fn) => { const timer = { fn }; timers.add(timer); return timer; },
    clearTimer: (timer) => { timers.delete(timer); },
  });
  const control = { ...core, call: (...args) => { signals.push(args[3].signal); return core.call(...args); } };
  const tokens = createControlTokens({ db });

  Object.assign(app, {
    tokens,
    /** A running session, and its new token. */
    open(id, state = {}) {
      active.set(id, { runtime: 'claude', projectPath: FOLDER, exited: false, isPlainTerminal: false, ...state });
      return tokens.issue(id);
    },
    close: (id) => { active.delete(id); },
    exit(id) {
      active.get(id).exited = true;
      core.onLiveEvent('process-exited', [id, 0, null, false]);
    },
    /** A running session gets another id, and its row with it, before the event. */
    move(from, to) {
      const session = active.get(from);
      active.delete(from);
      active.set(to, Object.assign(session, { realSessionId: to }));
      const { launchedBy, squadId, squadName, controlTokenHash } = row(from);
      Object.assign(row(to), { launchedBy, squadId, squadName, controlTokenHash });
      Object.assign(row(from), { launchedBy: null, squadId: null, squadName: null, controlTokenHash: null });
      core.onLiveEvent('session-forked', [from, to]);
    },
    squad: (...ids) => { for (const id of ids) Object.assign(row(id), { squadId: 'squad', squadName: id }); },
    ...await serve({ control, tokens, log }),
    /** The result of a tool, as { text, isError }. */
    async use(token, tool, args, options = {}) {
      const { status, json } = await post(app.port, toolCall(1, tool, args), { token, ...options });
      assert.equal(status, 200);
      return { text: json.result.content[0].text, isError: json.result.isError };
    },
    /** The session that the server takes a token for: alone in its squad, it sees only itself. */
    async callerOf(token, args, options) {
      const { text, isError } = await app.use(token, 'list_sessions', args, options);
      assert.equal(isError, false, text);
      const [self, ...others] = JSON.parse(text);
      assert.deepEqual(others, []);
      return self.sessionId;
    },
  });
  return app;
}

test('each token acts only as its own session, whatever else the request says', async () => {
  const app = await startApp();
  const [one, two] = ['s1', 's2'].map(id => app.open(id));
  assert.deepEqual([await app.callerOf(one), await app.callerOf(two)], ['s1', 's2']);

  const hash = app.row('s2').controlTokenHash;
  const claims = { sessionId: 's2', callerId: 's2', caller: 's2', token: two, _meta: { 'ai.opencode/sessionID': 's2' } };
  assert.equal(await app.callerOf(one, claims), 's1');
  const message = {
    ...toolCall('s2', 'list_sessions', claims),
    callerId: 's2',
    sessionId: 's2',
    _meta: { callerId: 's2' },
  };
  message.params = { ...message.params, callerId: 's2', sessionId: 's2', _meta: { 'ai.opencode/sessionID': 's2', callerId: 's2' } };
  const headers = { 'Mcp-Session-Id': 's2', 'X-Session-Id': 's2', 'X-Caller-Id': 's2', Cookie: `token=${two}`, 'Proxy-Authorization': `Bearer ${two}` };
  const { json } = await post(app.port, message, { token: one, headers });
  assert.equal(json.id, 's2');
  assert.deepEqual(JSON.parse(json.result.content[0].text).map(session => session.sessionId), ['s1']);
  // Neither the id of a session nor its stored hash is a token.
  for (const token of ['s2', hash]) assert.equal((await post(app.port, message, { token })).status, 401);
});

test('an old token gets 401, and the new one works', async () => {
  const app = await startApp();
  const old = app.open('s1');
  assert.equal(await app.callerOf(old), 's1');
  const renewed = app.tokens.issue('s1');
  assert.equal((await post(app.port, toolCall(1, 'list_sessions'), { token: old })).status, 401);
  assert.equal((await post(app.port, request(1, 'ping'), { token: old })).status, 401);
  assert.equal(await app.callerOf(renewed), 's1');
});

test('a token works only while its session is a running CLI, and is checked at each call', async () => {
  const app = await startApp();
  const refused = { text: NOT_OPEN, isError: true };
  const token = app.open('s1');
  const tools = TOOLS.map(({ name }) => name);
  const tryAll = async (caller, expected) => {
    for (const tool of tools) assert.deepEqual(await app.use(caller, tool, { sessionId: 's1', sessionIds: ['s1'], prompt: 'Do it' }), expected, tool);
    // A tool that does not exist says nothing more to a session that may not call.
    assert.deepEqual(await app.use(caller, 'no_such_tool', {}), expected);
  };
  assert.equal(await app.callerOf(token), 's1');
  app.exit('s1');
  await tryAll(token, refused);
  app.close('s1');
  await tryAll(token, refused);
  await tryAll(app.open('terminal', { isPlainTerminal: true, runtime: null }), refused);
  assert.equal(await app.callerOf(app.open('s1')), 's1', 'open again');
  assert.deepEqual(app.launches, []);
  // What needs no caller is answered all the same.
  assert.equal((await post(app.port, request(1, 'tools/list'), { token: app.open('gone', { exited: true }) })).json.result.tools.length, TOOLS.length);
});

test('a token works only while the tools are on in the folder of its session', async () => {
  const app = await startApp();
  const token = app.open('s1');
  const elsewhere = app.open('s2', { projectPath: '/Users/demo/other' });
  app.foldersOff.add(FOLDER);
  for (const { name } of TOOLS) {
    const args = { sessionId: 's1', sessionIds: ['s1'], prompt: 'Do it' };
    assert.deepEqual(await app.use(token, name, args), { text: TOOLS_OFF, isError: true }, name);
  }
  assert.equal(await app.callerOf(elsewhere), 's2');
  app.foldersOff.delete(FOLDER);
  assert.equal(await app.callerOf(token), 's1');
  assert.deepEqual(app.launches, []);
});

test('a token follows its session to a new id, not to the session that then has the old one', async () => {
  const app = await startApp();
  const token = app.open('first');
  assert.equal(await app.callerOf(token), 'first');
  app.move('first', 'second');
  assert.equal(await app.callerOf(token), 'second');
  const reopened = app.open('first');
  assert.deepEqual([await app.callerOf(token), await app.callerOf(reopened)], ['second', 'first']);
  app.exit('first');
  app.close('first');
  assert.equal(await app.callerOf(token), 'second');
  assert.deepEqual(await app.use(reopened, 'list_sessions'), { text: NOT_OPEN, isError: true });
});

/** Send all of a request but the end of its body. `finish` sends the rest, and resolves with the answer. */
async function halfSent(app, message, token) {
  const text = rawMessage(app.port, message, { token });
  const connection = connect(app.port);
  connection.write(text.slice(0, -1));
  return {
    connection,
    finish() { connection.write(text.slice(-1)); return connection.answer(); },
  };
}

test('what changes while a body arrives counts: another id, another session on the old one, an old token', async () => {
  const asked = [];
  const app = await startApp();
  const { resolve } = app.tokens;
  app.tokens.resolve = (token) => { asked.push(token); return resolve(token); };
  const slow = async (token) => {
    asked.length = 0;
    const sent = await halfSent(app, toolCall(1, 'list_sessions'), token);
    await until(() => asked.length === 1, 'its token is accepted before its body is there');
    return sent;
  };

  const token = app.open('first');
  let sent = await slow(token);
  app.move('first', 'second');
  app.open('first');
  let answer = await sent.finish();
  assert.deepEqual(JSON.parse(JSON.parse(answer.body).result.content[0].text).map(s => s.sessionId), ['second']);

  sent = await slow(token);
  app.foldersOff.add(FOLDER);
  answer = await sent.finish();
  assert.deepEqual(JSON.parse(answer.body), toolResult(1, TOOLS_OFF, true));
  app.foldersOff.clear();

  const calls = app.signals.length;
  sent = await slow(token);
  app.tokens.issue('second');
  assertRefused(await sent.finish(), 401);
  assert.equal(app.signals.length, calls, 'nothing runs');
});

// --- Cancelling ---

/** A call sent over a connection of its own, once the core has it: { connection, signal, answer }. */
async function startCall(app, token, message, connection = connect(app.port)) {
  const before = app.signals.length;
  connection.write(rawMessage(app.port, message, { token }));
  await until(() => app.signals.length === before + 1, 'the core gets the call');
  return { connection, signal: app.signals[before], answer: async () => JSON.parse((await connection.answer()).body) };
}

const waitFor = (id, sessionId = 'other') => toolCall(id, 'wait_for_sessions', { sessionIds: [sessionId], until: 'exited', timeoutSeconds: 570 });
const startOne = (id, prompt) => toolCall(id, 'start_session', { prompt });

// Each resolves once the call has been told to stop.
const CANCELS = {
  'its connection closes': async (_app, call) => { call.connection.socket.destroy(); },
  'its connection is reset': async (_app, call) => { call.connection.socket.resetAndDestroy(); },
  'its client stops sending': async (_app, call) => { call.connection.socket.end(); },
  'its session cancels it': async (app, _call, token, id) => {
    assert.equal((await post(app.port, cancelOf(id), { token })).status, 202);
  },
  'the server stops': async (app) => { await app.server.stop(); },
};

for (const [how, cancel] of Object.entries(CANCELS)) {
  test(`a wait ends when ${how}`, async () => {
    const app = await startApp();
    app.squad('s1', 'other');
    const token = app.open('s1');
    app.open('other');
    const call = await startCall(app, token, waitFor(7));
    await until(() => app.timers.size === 1, 'the wait starts');
    assert.equal(call.signal.aborted, false);
    await cancel(app, call, token, 7);
    await until(() => call.signal.aborted, 'the signal is aborted');
    await until(() => app.timers.size === 0, 'the wait is over');
    if (how === 'its session cancels it') assert.deepEqual(await call.answer(), toolResult(7, CANCELLED, true));
    else await call.connection.closed();
    assert.deepEqual(app.log.entries, []);
  });

  test(`a start_session that waits for its turn starts nothing when ${how}`, async () => {
    const app = await startApp();
    const token = app.open('s1');
    const launching = Promise.withResolvers();
    app.launch = () => launching.promise;
    const first = await startCall(app, app.open('busy'), startOne(1, 'The first one'));
    await until(() => app.launches.length === 1, 'the first one starts');
    const second = await startCall(app, token, startOne('next', 'The second one'));
    await cancel(app, second, token, 'next');
    await until(() => second.signal.aborted, 'the signal is aborted');
    assert.equal(first.signal.aborted, how === 'the server stops', 'only the call that was cancelled stops');
    launching.resolve({ error: 'It did not start.' });
    if (how === 'its session cancels it') assert.deepEqual(await second.answer(), toolResult('next', CANCELLED, true));
    if (how !== 'the server stops') assert.deepEqual(await first.answer(), toolResult(1, 'It did not start.', true));
    await delay(0);
    assert.deepEqual(app.launches.map(spec => spec.initialPrompt), ['Task:\nThe first one']);
    assert.deepEqual(app.log.entries, []);
  });
}

test('a call that was behind another one on its connection stops too when that closes', async () => {
  const app = await startApp();
  app.squad('s1', 'other');
  const token = app.open('s1');
  app.open('other');
  const connection = connect(app.port);
  const calls = [];
  for (const id of [1, 2, 3]) calls.push(await startCall(app, token, waitFor(id), connection));
  connection.socket.destroy();
  await until(() => calls.every(call => call.signal.aborted) && app.timers.size === 0, 'all three stop');
});

test("a session cannot cancel another one's call, also after one of them changes id", async () => {
  const app = await startApp();
  app.squad('first', 'other');
  const token = app.open('first');
  const others = [app.open('other')];
  const call = await startCall(app, token, waitFor(7));
  const othersCancel = async (what) => {
    for (const other of others) assert.equal((await post(app.port, cancelOf(7), { token: other })).status, 202);
    assert.equal(call.signal.aborted, false, what);
  };
  await othersCancel('another session');
  app.move('first', 'second');
  others.push(app.open('first'));
  await othersCancel('the session that has its old id now');
  app.move('first', 'third');
  app.move('other', 'fourth');
  await othersCancel('sessions that have changed id');
  for (const wrong of [null, 'wrong']) assert.equal((await post(app.port, cancelOf(7), { token: wrong })).status, 401);
  assert.equal(call.signal.aborted, false);

  // Its own session still can, with its new id.
  assert.equal((await post(app.port, cancelOf(7), { token })).status, 202);
  assert.equal(call.signal.aborted, true);
  assert.deepEqual(await call.answer(), toolResult(7, CANCELLED, true));
});

test('a cancellation names one id, with its type', async () => {
  const app = await startApp();
  app.squad('s1', 'other');
  const token = app.open('s1');
  app.open('other');
  const ids = [1, '1', 0, '', '0', 'a'];
  const calls = [];
  for (const id of ids) calls.push({ id, ...await startCall(app, token, waitFor(id)) });
  const aborted = () => calls.filter(call => call.signal.aborted).map(call => call.id);

  for (const none of [undefined, null, true, [1], { id: 1 }, 2, '2', 'A']) await post(app.port, cancelOf(none), { token });
  const notCancellations = [{ ...cancelOf(1), id: 99 }, { ...cancelOf(1), jsonrpc: '1.0' }, [cancelOf(1)], { ...cancelOf(1), method: 'cancel' }];
  for (const message of notCancellations) await post(app.port, message, { token });
  assert.deepEqual(aborted(), []);

  const expected = [];
  for (const id of ['1', 0, '']) {
    await post(app.port, cancelOf(id), { token });
    expected.push(id);
    assert.deepEqual(aborted(), ids.filter(one => expected.includes(one)), inspect(id));
  }
  for (const call of calls.filter(one => expected.includes(one.id))) {
    assert.deepEqual(await call.answer(), toolResult(call.id, CANCELLED, true));
  }
  assert.equal(app.timers.size, 3, 'the others still wait');
});

test('when an id is used twice, each call has its own signal, and one cancellation stops both', async () => {
  const app = await startApp();
  app.squad('s1', 'other', 'third');
  const token = app.open('s1');
  app.open('other');
  app.open('third');
  const [a, b, c] = [
    await startCall(app, token, waitFor(5, 'other')),
    await startCall(app, token, waitFor(5, 'third')),
    await startCall(app, token, waitFor(5, 'third')),
  ];
  assert.equal(new Set([a, b, c].map(call => call.signal)).size, 3);
  app.exit('other');
  const ended = await a.answer();
  assert.deepEqual(JSON.parse(ended.result.content[0].text).done, [{ sessionId: 'other', state: 'exited' }]);
  // One has ended, and the connection of another closes: the last one goes on.
  b.connection.socket.destroy();
  await until(() => b.signal.aborted, 'the second one stops');
  const d = await startCall(app, token, waitFor(5, 'third'));
  assert.deepEqual([a, b, c, d].map(call => call.signal.aborted), [false, true, false, false]);
  await post(app.port, cancelOf(5), { token });
  assert.deepEqual([a, b, c, d].map(call => call.signal.aborted), [false, true, true, true]);
  for (const call of [c, d]) assert.deepEqual(await call.answer(), toolResult(5, CANCELLED, true));
});

test('nothing is kept once a call ends, however it ends', async (t) => {
  const servers = captureServers(t);
  const sockets = [];
  const app = await startApp();
  servers[0].on('connection', (socket) => { sockets.push(socket); });
  app.squad('s1', 'other');
  const token = app.open('s1');
  app.open('other');
  const connection = connect(app.port);
  const listeners = () => ['close', 'error', 'end', 'data'].map(name => sockets[0].listenerCount(name));

  const ended = [];
  const run = async (message) => {
    const call = await startCall(app, token, message, connection);
    await connection.answer();
    ended.push(call.signal);
  };
  await run(toolCall(1, 'list_sessions'));
  const before = listeners();
  for (let i = 0; i < 12; i++) await run(toolCall(1, 'list_sessions'));
  await run(toolCall(1, 'no_such_tool')); // refused
  await run(toolCall(1, 'wait_for_sessions', { sessionIds: ['stranger'] }));
  app.readTail = async () => { throw new Error('unreadable'); };
  await run(toolCall(1, 'read_session', { sessionId: 'other' })); // fails
  assert.deepEqual(listeners(), before, 'nothing piles up on a connection that is used again');

  const cancelled = await startCall(app, token, waitFor(1), connection);
  await post(app.port, cancelOf(1), { token });
  await connection.answer();
  assert.equal(cancelled.signal.aborted, true);
  assert.equal(app.timers.size, 0);

  // None of the ways to cancel reaches a call that has ended.
  await post(app.port, cancelOf(1), { token });
  connection.socket.destroy();
  await until(() => sockets[0].destroyed, 'the server sees it close');
  await app.server.stop();
  assert.deepEqual(ended.filter(signal => signal.aborted), []);
});

test('a call that is cancelled after the server starts again is not one of before', async () => {
  const app = await startApp();
  const token = app.open('s1');
  const launching = Promise.withResolvers();
  app.launch = () => launching.promise;
  const before = await startCall(app, token, startOne(1, 'Before'));
  await app.server.stop();
  assert.equal(before.signal.aborted, true);

  app.port = await app.server.start(app.port);
  app.squad('s1', 'other');
  app.open('other');
  const after = await startCall(app, token, waitFor(1));
  assert.equal(after.signal.aborted, false);
  launching.resolve({ error: 'It did not start.' }); // the old call ends only now
  await delay(0);
  assert.equal(after.signal.aborted, false);
  await post(app.port, cancelOf(1), { token });
  assert.deepEqual(await after.answer(), toolResult(1, CANCELLED, true));
});

// --- Time ---

/** Every server made in this test, with these options on top of its own. */
function captureServers(t, options = {}, prepare = () => {}) {
  const { createServer } = http;
  const servers = [];
  t.mock.method(http, 'createServer', (given, handler) => {
    const server = createServer({ ...given, ...options }, handler);
    servers.push(server);
    prepare(server);
    return server;
  });
  return servers;
}

test('no timeout limits an answer, and Node still limits how long a request may take to arrive', async (t) => {
  const servers = captureServers(t);
  await serve();
  const [server] = servers;
  assert.equal(server.timeout, 0, 'a quiet connection is not closed while it waits for an answer');
  for (const name of ['requestTimeout', 'headersTimeout']) {
    assert.ok(server[name] > 0 && server[name] <= 300_000, `${name}: ${server[name]}`);
  }
});

test('with every limit shortened, a long wait still gets its answer and a slow request is cut off', async (t) => {
  const limit = 400;
  captureServers(t, {
    requestTimeout: limit, headersTimeout: limit, connectionsCheckingInterval: 20,
    keepAliveTimeout: limit, keepAliveTimeoutBuffer: 0, // Node adds a second to it
  });
  const held = [];
  const control = fakeControl({
    call: (_caller, tool) => {
      if (tool !== 'wait_for_sessions') return Promise.resolve({ ok: true, value: 'at once' });
      const { promise, resolve } = Promise.withResolvers();
      held.push(() => resolve({ ok: true, value: 'in the end' }));
      return promise;
    },
  });
  const { port, log } = await serve({ control });

  const alone = connect(port);
  alone.write(rawMessage(port, toolCall(1, 'wait_for_sessions'), { headers: ['Connection: close'] }));
  const kept = connect(port);
  kept.write(rawMessage(port, toolCall(1, 'wait_for_sessions'), { headers: ['Connection: keep-alive'] }));
  const used = connect(port); // its wait is not its first request
  used.write(rawMessage(port, toolCall(1, 'list_sessions')));
  assert.deepEqual(JSON.parse((await used.answer()).body), toolResult(1, '"at once"'));
  used.write(rawMessage(port, toolCall(1, 'wait_for_sessions')));
  await until(() => held.length === 3, 'the three waits start');
  // The limits do apply: this one waits for nothing, and those after it send too slowly.
  const idle = connect(port);
  idle.write(rawMessage(port, toolCall(1, 'list_sessions')));
  await idle.answer();

  const slow = [
    rawMessage(port, request(1, 'ping')).slice(0, -1),
    rawRequest(port, { headers: CHUNKED, body: '5\r\n{"id"\r\n' }),
    rawRequest(port).slice(0, 40),
    '',
  ].map((text) => {
    const connection = connect(port);
    connection.write(text);
    return connection;
  });
  await Promise.all([idle, ...slow].map(connection => connection.closed()));
  await delay(limit);
  assert.deepEqual([alone, kept, used].map(connection => connection.isClosed()), [false, false, false]);
  for (const release of held) release();
  for (const connection of [alone, kept, used]) {
    assert.deepEqual(JSON.parse((await connection.answer()).body), toolResult(1, '"in the end"'));
  }
  assert.deepEqual(log.entries, []);
});

// --- Starting, stopping and the port ---

/** Another program, on a free port; its port. */
async function listenOnPort() {
  const other = net.createServer(socket => socket.destroy());
  opened.add(other);
  other.listen(0, '127.0.0.1');
  await within(once(other, 'listening'), 'the other program listens');
  return other.address().port;
}

/** Nothing listens on a port: a connection is refused, and does not just get no answer. */
async function assertNothingListens(port) {
  const socket = net.connect(port, '127.0.0.1');
  opened.add(socket);
  await assert.rejects(within(once(socket, 'connect'), 'a connection is refused'), { code: 'ECONNREFUSED' });
}

test('it listens only on 127.0.0.1, and its url is empty while it does not', async (t) => {
  const servers = captureServers(t);
  const server = newServer();
  assert.equal(server.url(), '');
  const starting = server.start(0);
  assert.equal(server.url(), '');
  const port = await starting;
  assert.equal(server.url(), `http://127.0.0.1:${port}/mcp`);
  assert.deepEqual([servers[0].address().address, servers[0].address().port], ['127.0.0.1', port]);
  assert.equal((await post(port, request(1, 'ping'))).status, 200);
  const stopping = server.stop();
  assert.equal(server.url(), '');
  await stopping;
  assert.equal(servers[0].listening, false);
});

test('start while it runs, or while it starts, returns the port in use', async (t) => {
  const servers = captureServers(t);
  const server = newServer();
  const [port, ...others] = await Promise.all([server.start(0), server.start(0), server.start(1)]);
  assert.deepEqual(others, [port, port]);
  assert.equal(await server.start(0), port);
  assert.equal(await server.start(port + 1), port);
  assert.equal(servers.length, 1);
});

test('a port in use is replaced by a free one', async () => {
  const taken = await listenOnPort();
  const server = newServer();
  const port = await server.start(taken);
  assert.notEqual(port, taken);
  assert.equal(server.url(), `http://127.0.0.1:${port}/mcp`);
  assert.equal((await post(port, request(1, 'ping'))).status, 200);
  // The Host must have the port in use, not the one that was asked for.
  assertRefused(await exchange(port, rawRequest(port, { host: `127.0.0.1:${taken}`, body: PING })), 403);
});

/** Make `listen` fail with each of these codes in turn, then work. The ports it is asked for are recorded. */
function failToListen(t, ...codes) {
  const ports = [];
  captureServers(t, {}, (server) => {
    const { listen } = server;
    server.listen = (port, ...rest) => {
      ports.push(port);
      const code = codes.shift();
      if (!code) return listen.call(server, port, ...rest);
      process.nextTick(() => server.emit('error', Object.assign(new Error(`listen ${code}`), { code })));
      return server;
    };
  });
  return ports;
}

test('so is a port that is not allowed, and any other error rejects', async (t) => {
  const ports = failToListen(t, 'EACCES', null, 'EADDRNOTAVAIL', 'EADDRINUSE', 'EMFILE', 'EADDRINUSE', null);
  const log = createLog();
  const server = newServer({ log });
  const port = await server.start(81);
  assert.deepEqual(ports.splice(0), [81, 0]);
  assert.equal(server.url(), `http://127.0.0.1:${port}/mcp`);
  await server.stop();

  await assert.rejects(server.start(82), { code: 'EADDRNOTAVAIL' });
  assert.deepEqual([ports.splice(0), server.url()], [[82], '']);
  await assert.rejects(server.start(83), { code: 'EMFILE' }, 'the free port fails too');
  assert.deepEqual([ports.splice(0), server.url()], [[83, 0], '']);
  await assert.rejects(server.start(0), { code: 'EADDRINUSE' }, 'there is nothing else to try');
  assert.deepEqual([ports.splice(0), server.url()], [[0], '']);
  await server.stop();
  assert.equal((await post(await server.start(0), request(1, 'ping'))).status, 200, 'it can start after a failure');
  assert.deepEqual(log.entries, [], 'who starts it gets the error');
});

test('a port that is not one rejects', async () => {
  const server = newServer();
  for (const port of [-1, 65536, 1.5, Number.NaN]) {
    await assert.rejects(server.start(port), { code: 'ERR_SOCKET_BAD_PORT' }, String(port));
    assert.equal(server.url(), '');
  }
});

test('stop can come first, more than once and together, and then it can start again', async () => {
  const server = newServer();
  await server.stop();
  await Promise.all([server.stop(), server.stop()]);
  const port = await server.start(0);
  await Promise.all([server.stop(), server.stop()]);
  await server.stop();
  await assertNothingListens(port);

  assert.equal(await server.start(port), port, 'on the same port');
  assert.equal((await post(port, request(1, 'ping'))).status, 200);
  const stopping = server.stop(); // and without waiting for it
  const again = await server.start(0);
  await stopping;
  assert.equal(server.url(), `http://127.0.0.1:${again}/mcp`);
  assert.equal((await post(again, request(1, 'ping'))).status, 200);
});

test('a stop while it starts keeps it from listening, however far it was', async (t) => {
  const tick = () => new Promise((resolve) => { process.nextTick(resolve); });
  for (const wanted of [0, await listenOnPort()]) {
    for (let ticks = 0; ticks < 12; ticks++) {
      const servers = captureServers(t);
      const server = newServer();
      const started = server.start(wanted).then(() => 'started', err => err.name);
      for (let i = 0; i < ticks; i++) await tick();
      const stopped = server.stop();
      assert.equal(server.url(), '');
      await stopped;
      const outcome = await started;
      await delay(1);
      const what = `${wanted ? 'a port in use' : 'a free port'}, after ${ticks} ticks: ${outcome}`;
      assert.deepEqual(servers.map(one => one.listening), [false], what);
      assert.equal(server.url(), '', what);
      assert.ok(outcome === 'AbortError' || (outcome === 'started' && ticks > 0), what);
      t.mock.restoreAll();
    }
  }

  const server = newServer();
  const first = assert.rejects(server.start(0));
  server.stop();
  const port = await server.start(0);
  await first;
  assert.equal(server.url(), `http://127.0.0.1:${port}/mcp`, 'the start after it is not stopped');
  assert.equal((await post(port, request(1, 'ping'))).status, 200);
});

test('stop closes every connection, whatever it was doing', async () => {
  const control = fakeControl({ call: () => new Promise(() => {}) }); // it does not even stop when it is told to
  const { server, port, log } = await serve({ control });
  const silent = connect(port);
  await within(once(silent.socket, 'connect'), 'a silent client connects');
  const idle = connect(port);
  idle.write(rawRequest(port, { body: PING }));
  await idle.answer();
  const sending = connect(port);
  sending.write(rawRequest(port, { body: PING }).slice(0, -3));
  const refused = connect(port);
  refused.write(rawRequest(port, { token: 'wrong', headers: ['Content-Length: 1000'] }));
  await refused.answer();
  const waiting = connect(port);
  waiting.write(rawMessage(port, toolCall(1, 'wait_for_sessions')));
  await until(() => control.checked.length === 1, 'the call starts');
  await server.stop();
  await Promise.all([silent, idle, sending, refused, waiting].map(connection => connection.closed()));
  assert.equal(waiting.hasAnswer(), false);
  assert.deepEqual(log.entries, []);
});

test('a restarted server needs no initialize, and knows the tokens issued before', async () => {
  const app = await startApp();
  const token = app.open('s1');
  assert.equal(await app.callerOf(token), 's1');
  await app.server.stop();
  assert.equal(await app.server.start(app.port), app.port);
  assert.equal(await app.callerOf(token), 's1');
});

// --- Nothing leaks ---

test('no token, header, body, argument or result is ever in a log or in a refusal', async (t) => {
  const printed = ['log', 'info', 'warn', 'error', 'debug'].map(name => t.mock.method(console, name, () => {}));
  const app = await startApp();
  const token = app.open('s1');
  app.squad('s1', 'other');
  app.open('other');
  const secrets = ['secret-header', 'secret-argument', 'secret-result', 'secret-method', 'secret-id', token, app.row('s1').controlTokenHash];
  const headers = ['X-Private: secret-header'];
  const args = { prompt: 'secret-argument', sessionId: 'secret-argument', sessionIds: ['secret-argument'] };
  const refusals = [];
  const send = async (changes) => { refusals.push(await exchange(app.port, rawRequest(app.port, { token, headers, ...changes }))); };
  const body = JSON.stringify(toolCall('secret-id', 'start_session', args));

  await send({ body, host: 'example.com' });
  await send({ body, target: '/secret-argument' });
  await send({ body, method: 'PUT' });
  await send({ body, token: `${token}x` });
  await send({ body: `${body}{` });
  await send({ headers: [...headers, 'Content-Length: 1048577'] });
  await send({ headers: [...headers, 'Content-Length: 5', 'Transfer-Encoding: chunked'] }); // Node's own refusal
  assert.deepEqual(refusals.map(answer => answer.status), [403, 404, 405, 401, 400, 413, 400]);
  const { resolve } = app.tokens;
  app.tokens.resolve = () => { throw new Error('database is locked'); };
  await send({ body });
  app.tokens.resolve = resolve;
  for (const answer of refusals) {
    for (const secret of secrets) assert.equal(answer.text.includes(secret), false, `${answer.status} ${secret}`);
  }

  const half = connect(app.port);
  half.write(rawRequest(app.port, { token, headers, body }).slice(0, -3));
  half.socket.end();
  await half.closed();

  const answers = [];
  const answerOf = async (message) => { answers.push((await post(app.port, message, { token, headers: { 'X-Private': 'secret-header' } })).text); };
  for (const { name } of TOOLS) await answerOf(toolCall(1, name, args));
  await answerOf(request(1, 'secret-method', args));
  await answerOf(request(1, 'tools/call', { name: 5, arguments: args }));
  app.launch = async () => { throw new Error('could not start'); };
  await answerOf(toolCall(1, 'start_session', { prompt: 'secret-argument' }));
  app.readTail = async () => { throw new Error("EACCES: permission denied, open '/Users/demo/transcript'"); };
  await answerOf(toolCall(1, 'read_session', { sessionId: 'other' }));
  app.foldersOff.has = () => { throw new Error('database is locked'); }; // while the caller is checked
  const before = app.log.entries.length;
  await answerOf(toolCall('a', 'start_session', args));
  assert.match(answers.at(-1), /-32603/);
  assert.equal(app.log.entries.length, before + 1);
  delete app.foldersOff.has;
  for (const text of answers) {
    for (const secret of [...secrets, '/Users/demo/transcript']) assert.equal(text.includes(secret), false, `${secret} in ${text}`);
  }
  app.readTail = async () => ({ messages: [{ role: 'user', text: 'secret-result' }] });
  assert.match((await app.use(token, 'read_session', { sessionId: 'other' })).text, /secret-result/, 'only the answer itself has it');

  assert.ok(app.log.entries.length >= 3, 'the unexpected errors are logged');
  const logged = inspect(app.log.entries, { depth: Infinity, showHidden: true, maxStringLength: Infinity, maxArrayLength: Infinity });
  for (const secret of secrets) assert.equal(logged.includes(secret), false, secret);
  for (const print of printed) assert.equal(print.mock.callCount(), 0);
});
