// Switchboard's tools for OpenCode sessions (design 5b). OpenCode 2 keeps its
// MCP servers in its shared service, one set per folder, so a token per
// session cannot work. Instead the app connects to the service through its
// client-mcp route, once for each real folder, and serves the tools there,
// with the same answers as the HTTP server (session-control-mcp.js).
//
// Every session in the folder sees the tools. Who calls is the session id that
// OpenCode puts in each call's _meta (opencode-caller.js): any other session is
// refused, call by call.
//
// A connection is lost when the service restarts or reloads the folder. The
// app then tries again, every 100 ms for 30 s and then less and less often,
// reading the registration again each time. Only a connection that served
// (the tools were listed on it) and then closed for another reason than a
// failed attach (1011) counts as a recovery: one that opens and closes, or
// whose attach fails even after the tools were listed, keeps backing off. A
// call whose connection closes, or which OpenCode cancels, stops waiting, and
// its result is never sent anywhere.

const { cancelledRequest } = require('./session-control-mcp');

const ROUTE = '/api/experimental/client-mcp';
const MAX_FRAME_BYTES = 1024 * 1024;
const LINGER_MS = 60_000; // how long a folder stays connected after its last session
const SETTLE_MS = 100; // OpenCode does not say when its list of tools is ready
const FAST_RETRY_MS = 100;
const FAST_RETRIES_FOR_MS = 30_000;
const SLOWEST_RETRY_MS = 5_000;
// A connection that served this long has worked: an attach failure after it is a new one, said again.
const WORKED_FOR_MS = 5_000;
const HANDSHAKE_TIME_LIMIT_MS = 10_000;
const CONFIG_CLASH = '_app'; // after our name, where the user's configuration has a server with it

const PARSE_ERROR = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } };
const INVALID_REQUEST = { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);
const isId = value => typeof value === 'string' || typeof value === 'number';

/**
 * Every WebSocket to the service is made with these. No agent, so nothing can
 * send it through a proxy: `ws` connects straight to the loopback address.
 */
function socketOptions(headers) {
  return { headers, maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false, handshakeTimeout: HANDSHAKE_TIME_LIMIT_MS, followRedirects: false };
}

/** Does GET /api/mcp's answer list a configured server with this name? OpenCode lists them in `data`. */
function hasServer(answer, name) {
  return isObject(answer) && Array.isArray(answer.data) && answer.data.some(server => server?.name === name);
}

/**
 * Does GET /api/config's answer name a server with this name? It is a list of
 * layers; a file's has its servers in info.mcp.servers, in both of OpenCode's
 * forms. It names a project's server at once, where /api/mcp lists it only once
 * OpenCode has started it, 0.3 to 0.6 s after the folder's first load.
 */
function isConfigured(answer, name) {
  return Array.isArray(answer) && answer.some(layer => isObject(layer?.info?.mcp?.servers) && Object.hasOwn(layer.info.mcp.servers, name));
}

/**
 * Has the folder a server with this name already, by either answer? Null when
 * /api/mcp cannot tell: not 200, or with `strict`, not its list. A
 * configuration that cannot be read leaves /api/mcp's answer alone. The tools'
 * name and the code graph (opencode-graph.js) both ask this.
 */
async function hasServerIn(service, folder, name, { strict = false } = {}) {
  const listed = await service.request('GET', '/api/mcp', { directory: folder });
  if (listed.status !== 200 || (strict && !Array.isArray(listed.body?.data))) return null;
  const configured = await service.request('GET', '/api/config', { directory: folder });
  return hasServer(listed.body, name) || (configured.status === 200 && isConfigured(configured.body, name));
}

/**
 *   service      createOpencodeService's, for one state folder
 *   handleRpc    createRpcHandler's
 *   callerOf(meta, folder)  { ok: true, callerId } or { ok: false, error }, for each call
 *   name         the server's name (opencode-tools.js serverName)
 *   WebSocket    `ws`'s class; realpath, timers ({ setTimeout, clearTimeout, now }), log
 * Returns:
 *   retain(folder, launchId)   the real folder, connected from now on; null when it is not there
 *   release(folder, launchId)  the folder closes 60 s after its last launch lets it go
 *   ready(folder)              resolves true once its tools are there, false when they will not be
 *   serverName(folder)         the name of its connection
 *   close()                    every connection, for good
 */
function createOpencodeMcpHost({ service, handleRpc, callerOf, name, WebSocket, realpath, timers, log }) {
  const folders = new Map(); // real folder → its connection
  let isClosed = false;

  const realOf = (folder) => {
    try { return realpath(folder); } catch { return null; }
  };
  const entryOf = folder => folders.get(folder) ?? folders.get(realOf(folder));
  const isGone = entry => folders.get(entry.folder) !== entry;
  const wait = ms => new Promise((resolve) => { timers.setTimeout(resolve, ms); });

  function settle(entry, value) {
    for (const resolve of entry.waiters) resolve(value);
    entry.waiters.clear();
  }

  // --- Connecting ---

  /**
   * The name for a folder: ours, unless its configuration already has a server
   * with it, by either answer. Null when /api/mcp cannot tell; a configuration
   * that cannot be read leaves /api/mcp's answer alone, as before.
   */
  async function nameIn(folder) {
    const isTaken = await hasServerIn(service, folder, name);
    if (isTaken === null) return null;
    return isTaken ? `${name}${CONFIG_CLASH}` : name;
  }

  function retry(entry, { slow = false } = {}) {
    if (isGone(entry)) return;
    entry.state = 'waiting';
    const now = timers.now();
    entry.lostAt ??= now;
    let delay = FAST_RETRY_MS;
    if (slow || now - entry.lostAt >= FAST_RETRIES_FOR_MS) {
      delay = Math.min(SLOWEST_RETRY_MS, Math.max(2 * FAST_RETRY_MS, 2 * entry.delay));
      entry.delay = delay;
    }
    entry.retryTimer = timers.setTimeout(() => connect(entry), delay);
  }

  async function connect(entry) {
    entry.state = 'connecting';
    entry.retryTimer = null;
    const found = await service.discover();
    if (isGone(entry)) return;
    if (!found.ok) return retry(entry);
    const support = await service.supportsClientMcp();
    if (isGone(entry)) return;
    if (support === 'no') {
      entry.state = 'unsupported';
      settle(entry, false);
      return;
    }
    if (support !== 'yes') return retry(entry);
    const serverName = await nameIn(entry.folder);
    if (isGone(entry)) return;
    const target = serverName && service.socket(ROUTE, { 'location[directory]': entry.folder, name: serverName });
    if (!target) return retry(entry);
    let socket;
    try {
      socket = new WebSocket(target.url, socketOptions(target.headers));
    } catch {
      return retry(entry);
    }
    const link = { socket, calls: new Map(), isOpen: false, servedAt: null };
    entry.link = link;
    entry.name = serverName;
    socket.on('open', () => {
      if (entry.link !== link) return;
      link.isOpen = true;
      entry.state = 'open';
    });
    socket.on('message', (data, isBinary) => onMessage(entry, link, data, isBinary));
    socket.on('close', code => onClose(entry, link, code));
    socket.on('error', () => {}); // its close follows, and its text may quote the request
  }

  function stopCalls(link) {
    link.isOpen = false;
    for (const controllers of link.calls.values()) for (const controller of controllers) controller.abort();
    link.calls.clear();
  }

  function onClose(entry, link, code) {
    stopCalls(link);
    if (entry.link !== link) return;
    entry.link = null;
    entry.isReady = false;
    if (isGone(entry)) return;
    const isFailedAttach = code === 1011;
    if (link.servedAt !== null && !isFailedAttach) {
      entry.lostAt = null;
      entry.delay = 0;
    }
    // The service could not attach the tools to the folder: no reason to hurry, and said once until it changes,
    // or after a connection that worked. One that lists the tools and fails at once has not worked.
    const hasWorked = link.servedAt !== null && timers.now() - link.servedAt >= WORKED_FOR_MS;
    if (isFailedAttach && (entry.lastClose !== 1011 || hasWorked)) log.warn(`[opencode] the service could not attach Switchboard's tools in ${entry.folder}`);
    entry.lastClose = code;
    retry(entry, { slow: isFailedAttach });
  }

  // --- Messages ---

  function send(link, message) {
    if (link.isOpen) link.socket.send(JSON.stringify(message));
  }

  function onMessage(entry, link, data, isBinary) {
    if (entry.link !== link) return;
    const text = isBinary ? null : String(data);
    if (text === null || Buffer.byteLength(text) > MAX_FRAME_BYTES) return send(link, INVALID_REQUEST);
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return send(link, PARSE_ERROR);
    }
    const cancelled = cancelledRequest(message);
    if (cancelled !== undefined) {
      for (const controller of link.calls.get(cancelled) ?? []) controller.abort();
      return undefined;
    }
    return answer(entry, link, message);
  }

  /** Each call is this connection's: only a cancel on it, or its close, stops it. */
  async function answer(entry, link, message) {
    const id = message?.id;
    const controller = new AbortController();
    const isCall = message?.method === 'tools/call' && isId(id);
    if (isCall) {
      if (!link.calls.has(id)) link.calls.set(id, new Set());
      link.calls.get(id).add(controller);
    }
    let reply;
    try {
      reply = await handleRpc(message, { resolveCaller: () => callerOf(message.params?._meta, entry.folder), signal: controller.signal });
    } finally {
      const controllers = link.calls.get(id);
      controllers?.delete(controller);
      if (controllers?.size === 0) link.calls.delete(id);
    }
    // MCP: a cancelled request gets no answer.
    if (!reply || controller.signal.aborted) return;
    send(link, reply);
    if (message.method === 'tools/list' && reply.result) {
      link.servedAt ??= timers.now();
      toolsListed(entry, link);
    }
  }

  /** Ready: the tools were listed, then the service answered for the folder, then a moment passed. */
  async function toolsListed(entry, link) {
    if (entry.isReady || entry.isSettling) return;
    entry.isSettling = true;
    try {
      for (;;) {
        const { status } = await service.request('GET', '/api/mcp', { directory: entry.folder });
        if (entry.link !== link || isGone(entry)) return;
        await wait(SETTLE_MS);
        if (entry.link !== link || isGone(entry)) return;
        if (status > 0) break;
      }
      entry.isReady = true;
      settle(entry, true);
    } finally {
      entry.isSettling = false;
    }
  }

  // --- Folders ---

  function retain(folder, launchId) {
    const real = realOf(folder);
    if (!real || isClosed) return null;
    let entry = folders.get(real);
    if (!entry) {
      entry = {
        folder: real, holders: new Set(), state: 'new', link: null, name: null, isReady: false, isSettling: false,
        waiters: new Set(), lostAt: null, delay: 0, lastClose: null, retryTimer: null, closeTimer: null,
      };
      folders.set(real, entry);
    }
    entry.holders.add(launchId);
    if (entry.closeTimer) timers.clearTimeout(entry.closeTimer);
    entry.closeTimer = null;
    // A new session tries at once, also during a backoff, and asks again a service that had no route.
    if (entry.state === 'waiting' && entry.retryTimer) timers.clearTimeout(entry.retryTimer);
    if (['new', 'waiting', 'unsupported'].includes(entry.state)) {
      entry.lostAt = null;
      entry.delay = 0;
      connect(entry);
    }
    return real;
  }

  function shut(entry) {
    if (isGone(entry)) return;
    folders.delete(entry.folder);
    for (const timer of [entry.retryTimer, entry.closeTimer]) if (timer) timers.clearTimeout(timer);
    entry.state = 'closed';
    settle(entry, false);
    const { link } = entry;
    entry.link = null;
    if (!link) return;
    stopCalls(link);
    try { link.socket.close(1000); } catch {}
  }

  function release(folder, launchId) {
    const entry = entryOf(folder);
    if (!entry || !entry.holders.delete(launchId) || entry.holders.size > 0) return;
    entry.closeTimer = timers.setTimeout(() => shut(entry), LINGER_MS);
  }

  function ready(folder) {
    const entry = entryOf(folder);
    if (!entry || entry.state === 'unsupported') return Promise.resolve(false);
    if (entry.isReady) return Promise.resolve(true);
    return new Promise((resolve) => { entry.waiters.add(resolve); });
  }

  function close() {
    isClosed = true;
    for (const entry of [...folders.values()]) shut(entry);
  }

  return { retain, release, ready, serverName: folder => entryOf(folder)?.name ?? null, close };
}

module.exports = { createOpencodeMcpHost, hasServerIn, socketOptions, LINGER_MS };
