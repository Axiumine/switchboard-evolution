// Switchboard's tools (session-control.js) as a local MCP server.
//
// createRpcHandler answers JSON-RPC messages and knows nothing of HTTP: any
// connection can use it. createMcpHttpServer puts it behind MCP's Streamable
// HTTP, for Claude and Codex: one POST for each message, answered with JSON.
//
// Any program on this computer can reach the server, and so can a web page open
// in a browser. A page's requests have an Origin, or another Host if its name
// was made to lead here, so both are refused. Every other request needs a
// session's token (session-control-tokens.js), which alone says who calls.
// Nothing is logged about a request whose token has not been accepted: anybody
// could fill the log.
//
// Requests carry tokens and conversations, so nothing of them, or of their
// answers, is ever logged. That includes the errors of reading them: those of
// JSON.parse and of Node's HTTP parser quote what they read.
//
// A CLI does not send `initialize` again when Switchboard restarts, so no
// request depends on an earlier one.

const { once } = require('events');
const http = require('http');
const { finished } = require('stream');
const { INSTRUCTIONS } = require('./session-control-tools');

// The first one is the answer to a client that asks for any other.
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26'];

const PARSE_ERROR = { code: -32700, message: 'Parse error' };
const INVALID_REQUEST = { code: -32600, message: 'Invalid Request' };
const METHOD_NOT_FOUND = { code: -32601, message: 'Method not found' };
const INVALID_PARAMS = { code: -32602, message: 'Invalid params' };
const INTERNAL_ERROR = { code: -32603, message: 'Internal error' };

const HOST = '127.0.0.1';
const ENDPOINT = '/mcp';
const MAX_BODY_BYTES = 1024 * 1024;
// How long a refused client may go on sending before its connection closes.
const LINGER_MS = 500;
const PORT_NOT_AVAILABLE = new Set(['EADDRINUSE', 'EACCES']);

// --- JSON-RPC ---

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);
// A number too big to be one is read as Infinity, and cannot be sent back.
const isId = value => typeof value === 'string' || Number.isFinite(value);

/** 'request', 'notification' or 'response', or null when it is not one JSON-RPC 2.0 message. */
function messageKind(message) {
  if (!isObject(message) || message.jsonrpc !== '2.0') return null;
  if (message.id === undefined) return 'notification';
  if (!isId(message.id)) return null;
  return message.method === undefined ? 'response' : 'request';
}

/** The id of the request that a message cancels, or undefined when it is not a cancellation. */
function cancelledRequest(message) {
  if (messageKind(message) !== 'notification' || message.method !== 'notifications/cancelled') return undefined;
  return message.params?.requestId;
}

function isToolCall(params) {
  return isObject(params) && typeof params.name === 'string' && (params.arguments === undefined || isObject(params.arguments));
}

/**
 * Returns handleRpc(message, { resolveCaller, signal }), which resolves the
 * answer to a parsed message, or null when it gets none. It never rejects.
 *   resolveCaller()  who makes this call: { ok: true, callerId }, or { ok: false, error }
 *                    with the reason for the agent (control.checkCaller). It may be async,
 *                    and is asked only to run a tool. Nothing in the message says who calls.
 *   signal           aborted when the call is cancelled
 */
function createRpcHandler({ control, log, appVersion }) {
  async function callTool({ name, arguments: args = {} }, { resolveCaller, signal }) {
    const caller = await resolveCaller();
    const outcome = caller.ok ? await control.call(caller.callerId, name, args, { signal }) : caller;
    const text = outcome.ok ? JSON.stringify(outcome.value) : outcome.error;
    return { content: [{ type: 'text', text }], isError: !outcome.ok };
  }

  function initialize(params) {
    const asked = params?.protocolVersion;
    return {
      protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: { name: 'switchboard', version: appVersion },
      instructions: INSTRUCTIONS,
    };
  }

  /** A request's { result } or { error }. */
  async function answerTo({ method, params }, context) {
    switch (method) {
      case 'initialize': return { result: initialize(params) };
      case 'ping': return { result: {} };
      case 'tools/list': return { result: { tools: control.tools() } };
      case 'tools/call': return isToolCall(params) ? { result: await callTool(params, context) } : { error: INVALID_PARAMS };
      default: return { error: METHOD_NOT_FOUND };
    }
  }

  return async function handleRpc(message, context) {
    const kind = messageKind(message);
    if (!kind) return { jsonrpc: '2.0', id: isId(message?.id) ? message.id : null, error: INVALID_REQUEST };
    if (kind !== 'request') return null;
    try {
      return { jsonrpc: '2.0', id: message.id, ...await answerTo(message, context) };
    } catch (err) {
      log.error('[session-control] could not answer a request', err);
      return { jsonrpc: '2.0', id: message.id, error: INTERNAL_ERROR };
    }
  };
}

// --- HTTP ---

/**
 * Every value of a header, as it was sent. Node's other lists of headers are
 * not enough for a check: headersDistinct throws on some names in Electron's
 * Node (__proto__, constructor), and headers joins or drops repeated ones.
 */
function headerValues(req, name) {
  return req.rawHeaders.filter((_value, i) => i % 2 === 1 && req.rawHeaders[i - 1].toLowerCase() === name);
}

/** The status that refuses a request before its token is looked at, or null. */
function refusalStatus(req) {
  const hosts = headerValues(req, 'host');
  const port = req.socket.localPort;
  const isOurHost = hosts.length === 1 && [`${HOST}:${port}`, `localhost:${port}`].includes(hosts[0]);
  if (headerValues(req, 'origin').length > 0 || !isOurHost) return 403;
  if (req.url.split('?')[0] !== ENDPOINT) return 404;
  return req.method === 'POST' ? null : 405;
}

/** Does a request have exactly one Expect, for 100-continue and nothing else? */
function expectsContinue(req) {
  const expected = headerValues(req, 'expect');
  return expected.length === 1 && expected[0].toLowerCase() === '100-continue';
}

// Of several Authorization headers, Node keeps only the first. It is read here
// once, so the token that is checked is always the one that is used.
function bearerToken(req) {
  return /^Bearer +(\S+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? null;
}

function reply(res, status, answer = null) {
  const text = answer ? JSON.stringify(answer) : '';
  res.writeHead(status, { ...(answer && { 'Content-Type': 'application/json' }), 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

/**
 * Refuse a request without using its body, and close its connection. If that
 * closed while the client is still sending, the client could lose the answer.
 * So the answer goes out at once, and what comes after it is thrown away, for
 * a moment at most.
 */
function refuse(req, res, status) {
  res.writeHead(status, { ...(status === 405 && { Allow: 'POST' }), 'Content-Length': 0, Connection: 'close' });
  res.flushHeaders();
  const timer = setTimeout(() => res.end(), LINGER_MS);
  finished(req.resume(), { writable: false }, () => {
    clearTimeout(timer);
    res.end();
  });
}

/** A request's body, or null when it is too long. Rejects when the connection closes before its end. */
function readBody(req, res) {
  if (Number(req.headers['content-length']) > MAX_BODY_BYTES) return Promise.resolve(null);
  // Such a client waits to be asked for its body (HTTP/1.0 has no such answer).
  // Node alone would ask for it before its token is looked at.
  if (expectsContinue(req) && req.httpVersion === '1.1') res.writeContinue();
  return new Promise((resolve, reject) => {
    let chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) {
        chunks.push(chunk);
      } else {
        chunks = [];
        resolve(null);
      }
    });
    finished(req, { writable: false }, (err) => {
      if (err) reject(err);
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}

/** Listen on a port, or on a free one when that is in use or not allowed; resolves the port in use. */
async function listen(server, port, signal) {
  signal.throwIfAborted();
  server.listen(port, HOST);
  try {
    await once(server, 'listening', { signal });
  } catch (err) {
    if (port === 0 || !PORT_NOT_AVAILABLE.has(err.code)) throw err;
    return listen(server, 0, signal);
  }
  signal.throwIfAborted(); // stopped in the meantime
  return server.address().port;
}

/**
 * The server for Claude and Codex. `control` is the core (createSessionControl),
 * and `tokens` is createControlTokens.
 *   start(port)  resolves the port it listens on: `port` (0 for any free one), or a free
 *                one when that is in use or not allowed. Rejects on any other error, or
 *                when it is stopped first. Once started, it only resolves the port in use
 *   stop()       aborts every call and closes every connection; resolves when it is
 *                closed. It may come at any time, and start may come after it
 *   url()        the address for the CLIs, or '' when it does not listen
 */
function createMcpHttpServer({ control, tokens, log, appVersion }) {
  const handleRpc = createRpcHandler({ control, log, appVersion });

  // The calls in progress: { socket, token, id, controller }. Nothing else is
  // kept from one request to the next, and this only serves to cancel them.
  const calls = new Set();

  function abortCalls(matches) {
    for (const call of calls) if (matches(call)) call.controller.abort();
  }

  /**
   * The answer to a message. A session's calls are found by its token: that
   * stays the same when its id changes, and no other session ever has it.
   */
  async function run(message, { socket, token, sessionId }) {
    const cancelledId = cancelledRequest(message);
    if (cancelledId !== undefined) abortCalls(call => call.token === token && call.id === cancelledId);

    const call = { socket, token, id: message?.id, controller: new AbortController() };
    calls.add(call);
    try {
      return await handleRpc(message, { resolveCaller: () => control.checkCaller(sessionId), signal: call.controller.signal });
    } finally {
      calls.delete(call);
    }
  }

  /** `onAccepted` is called once the request's token is accepted. */
  async function handleRequest(req, res, onAccepted) {
    const { socket } = req;
    const status = refusalStatus(req);
    if (status) return refuse(req, res, status);
    const token = bearerToken(req);
    if (!tokens.resolve(token)) return refuse(req, res, 401);
    onAccepted();
    if (headerValues(req, 'expect').length > 0 && !expectsContinue(req)) return refuse(req, res, 417);

    let body;
    try {
      body = await readBody(req, res);
    } catch {
      return undefined; // nobody waits for the answer any more
    }
    if (body === null) return refuse(req, res, 413);
    // Nobody waits for this call, and its connection's close may come too late to stop it.
    if (socket.destroyed) return undefined;
    // A body can take minutes to arrive. By now the session may have another
    // id, another session its old one, and this may no longer be its token.
    // Nothing else runs between this and the check of the caller.
    const sessionId = tokens.resolve(token);
    if (!sessionId) return refuse(req, res, 401);

    let message;
    try {
      message = JSON.parse(body);
    } catch {
      return reply(res, 400, { jsonrpc: '2.0', id: null, error: PARSE_ERROR });
    }
    const answer = await run(message, { socket, token, sessionId });
    return reply(res, answer ? 200 : 202, answer);
  }

  function onRequest(req, res) {
    let isAccepted = false;
    handleRequest(req, res, () => { isAccepted = true; }).catch((err) => {
      // Before that, anybody may have sent it, as often as they like.
      if (isAccepted) log.error('[session-control] could not handle a request', err);
      if (res.headersSent) res.destroy();
      else refuse(req, res, 500);
    });
  }

  let current = null; // from start to stop: { server, port (null until it listens), starting, started }
  let closed = Promise.resolve(); // when the last one stopped is closed

  function open(wantedPort) {
    // Node limits only how long a request takes to arrive (requestTimeout). An
    // answer may take as long as the longest wait, so server.timeout stays 0.
    // A missing Host is refused here, like a wrong one.
    const server = http.createServer({ requireHostHeader: false }, onRequest);
    server.timeout = 0;
    // By default, Node drops the headers after the first 1000 or so: an Origin
    // among them would not be seen. Their total size still has a limit.
    server.maxHeadersCount = 0;
    // Node would answer a request with an Expect by itself, before any check.
    server.on('checkContinue', onRequest);
    server.on('checkExpectation', onRequest);
    const opened = { server, port: null, starting: new AbortController() };
    // Not the request's or the answer's own events: the request's 'close' comes
    // as soon as its body is read, and an answer may still be waiting its turn.
    server.on('connection', (socket) => {
      socket.once('close', () => abortCalls(call => call.socket === socket));
    });
    server.on('error', (err) => {
      // Before it listens, start rejects with it.
      if (opened.port !== null) log.error('[session-control] an error in the MCP server', err);
    });
    opened.started = listen(server, wantedPort, opened.starting.signal).then((port) => {
      opened.port = port;
      return port;
    }).catch((err) => {
      if (current === opened) current = null;
      throw err;
    });
    return opened;
  }

  async function start(port) {
    current ??= open(port);
    return current.started;
  }

  function stop() {
    if (current) {
      const { server, starting } = current;
      current = null;
      starting.abort();
      closed = new Promise((resolve) => { server.close(() => resolve()); });
      server.closeAllConnections();
    }
    abortCalls(() => true);
    calls.clear();
    return closed;
  }

  function url() {
    return current?.port ? `http://${HOST}:${current.port}${ENDPOINT}` : '';
  }

  return { start, stop, url };
}

module.exports = { createRpcHandler, cancelledRequest, createMcpHttpServer };
