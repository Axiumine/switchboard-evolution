// OpenCode's shared service, as Switchboard's tools reach it (design 5b).
// OpenCode 2 runs one service for all its sessions, and registers it in a file
// of its state folder. The app only reads that file: it never starts, stops or
// replaces the service. The session's own shell starts it (opencode-launch.js).
//
// The registration has the service's password, with which anybody can act on
// all the user's OpenCode sessions. It stays in this module's memory and in the
// headers of its requests: never in a log, an error, an argument, a variable of
// an environment, a result or anything a phone gets. So a registration is used
// only when it is a file of this user that nobody else may read, and only with
// a loopback address. Every request goes straight there, never through a proxy,
// whatever the app's environment says. And only while the registered process
// runs as this user: a service that was killed leaves its file, and its port
// may be another program's by then.

const http = require('http');
const path = require('path');

const MIN_VERSION = '2.4.1';
// A name the route refuses (400) when it is there; without it, the path is unknown (404).
const ROUTE_PROBE = '/api/experimental/client-mcp?name=bad%20name!';
const MAX_REGISTRATION_BYTES = 64 * 1024;
const MAX_ANSWER_BYTES = 1024 * 1024;
const REQUEST_TIME_LIMIT_MS = 10_000;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);

function parseJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

/** Is a version of OpenCode 2.4.1 or newer? Anything that is not one is not. */
function isRecentVersion(version) {
  const found = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? '').trim());
  if (!found) return false;
  const [major, minor, patch] = found.slice(1).map(Number);
  const [minMajor, minMinor, minPatch] = MIN_VERSION.split('.').map(Number);
  return major !== minMajor ? major > minMajor : minor !== minMinor ? minor > minMinor : patch >= minPatch;
}

/** The origin of a loopback http address, or null for any other one. */
function loopbackOrigin(text) {
  let url;
  try { url = new URL(text); } catch { return null; }
  if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname) || url.username || url.password) return null;
  return url.origin;
}

/**
 * Does a process with this pid run as this user? `kill(pid, 0)` sends nothing
 * (`kill` is process.kill unless a test says otherwise).
 * ESRCH: there is none. EPERM: there is one, of another user, so it is not
 * this user's service either.
 */
function processAlive(pid, kill = process.kill) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * A request to a loopback address, as fetch makes it: resolves { status,
 * text() }. It has an agent of its own, which knows of no proxy (Node's global
 * one follows the environment's when NODE_USE_ENV_PROXY is set). Rejects for
 * any other address before it connects.
 */
function loopbackFetch(url, { method = 'GET', headers = {}, body, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (!loopbackOrigin(url)) {
      reject(new Error('Only a loopback address can be reached'));
      return;
    }
    const request = http.request(new URL(url), { method, headers, signal, agent: false, timeout: REQUEST_TIME_LIMIT_MS }, (response) => {
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_ANSWER_BYTES) request.destroy(new Error('The answer is too long'));
        else chunks.push(chunk);
      });
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: response.statusCode, text: async () => text });
      });
      response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(new Error('No answer in time')));
    request.on('error', reject);
    request.end(body);
  });
}

/**
 * The registration in `file`, read once and checked: { ok: true, service } or
 * { ok: false, reason }. A link is not followed, and the file is checked
 * through what was opened, so it cannot be another one by then.
 */
function readRegistration(fs, file, uid) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch (err) {
    return { ok: false, reason: err?.code === 'ENOENT' || err?.code === 'ENOTDIR' ? 'missing' : 'unsafe' };
  }
  let text;
  try {
    const stat = fs.fstatSync(fd);
    const isOthers = uid !== null && stat.uid !== uid;
    if (!stat.isFile() || isOthers || (stat.mode & 0o077) !== 0 || stat.size > MAX_REGISTRATION_BYTES) return { ok: false, reason: 'unsafe' };
    text = fs.readFileSync(fd, 'utf8');
  } catch {
    return { ok: false, reason: 'unreadable' };
  } finally {
    try { fs.closeSync(fd); } catch {}
  }
  const registration = parseJson(text);
  if (!isObject(registration)) return { ok: false, reason: 'broken' };
  const { id, version, url, pid, password } = registration;
  const isComplete = typeof id === 'string' && id !== '' && typeof version === 'string' && typeof url === 'string'
    && Number.isSafeInteger(pid) && pid > 0 && typeof password === 'string' && password !== '';
  if (!isComplete) return { ok: false, reason: 'broken' };
  const origin = loopbackOrigin(url);
  if (!origin) return { ok: false, reason: 'not local' };
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
  return { ok: true, service: { id, version, url: origin, pid, authorization } };
}

/**
 * The service registered in `<stateHome>/opencode/service.json`. `stateHome`
 * is the session shell's XDG_STATE_HOME, or ~/.local/state.
 *   discover({ signal }) reads the registration again and asks /api/info: resolves
 *                         { ok: true, id, version, url } or { ok: false, reason }
 *   request(method, path, { directory, body, signal })
 *                         resolves { status, body } (body parsed, or null); status 0 when
 *                         the service cannot be found or reached. A 401 reads the file again
 *   supportsClientMcp()   'yes', 'no' or 'unknown': 2.4.1 or newer, and the route is there.
 *                         'yes' and 'no' are kept for the service's id
 *   socket(path, params)  { url, headers } for a WebSocket to the service found, or null
 *   serviceId()           the id of the service found, or null
 * Nothing here rejects. `isAlive(pid)` is processAlive unless a test says otherwise.
 */
function createOpencodeService({
  stateHome, fs = require('fs'), fetch = loopbackFetch, uid = process.getuid?.() ?? null, log = console, isAlive = processAlive,
}) {
  const file = path.join(stateHome, 'opencode', 'service.json');
  let found = null; // the service as /api/info last confirmed it
  let route = null; // supportsClientMcp's answer for one service: { id, answer }
  let lastReason = null; // said once in the log, until it changes

  /** One request to `service`, which must still run. Its error is never shown: it may quote the request. */
  async function ask(service, method, apiPath, { query = '', body, signal } = {}) {
    if (!isAlive(service.pid)) return { status: 0, body: null };
    try {
      const response = await fetch(new URL(apiPath + query, service.url).href, {
        method,
        signal,
        headers: {
          Authorization: service.authorization,
          Accept: 'application/json',
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: parseJson(await response.text()) };
    } catch {
      return { status: 0, body: null };
    }
  }

  function lost(reason) {
    found = null;
    if (reason !== lastReason) log.info(`[opencode] the service in ${stateHome} cannot be used now: ${reason}`);
    lastReason = reason;
    return { ok: false, reason };
  }

  async function discover({ signal } = {}) {
    const read = readRegistration(fs, file, uid);
    if (!read.ok) return lost(read.reason);
    const candidate = read.service;
    if (!isAlive(candidate.pid)) return lost('gone');
    const { status, body } = await ask(candidate, 'GET', '/api/info', { signal });
    if (status === 503) return lost('starting');
    if (status === 401) return lost('refused');
    if (status !== 200) return lost('unreachable');
    if (!isObject(body) || Number(body.pid) !== candidate.pid || String(body.version) !== candidate.version) return lost('mismatch');
    found = candidate;
    lastReason = null;
    return { ok: true, id: found.id, version: found.version, url: found.url };
  }

  async function current(signal) {
    if (found && !isAlive(found.pid)) found = null;
    if (!found) await discover({ signal });
    return found;
  }

  async function request(method, apiPath, { directory, body, signal } = {}) {
    const query = directory === undefined ? '' : `${apiPath.includes('?') ? '&' : '?'}location[directory]=${encodeURIComponent(directory)}`;
    const service = await current(signal);
    if (!service) return { status: 0, body: null };
    const answer = await ask(service, method, apiPath, { query, body, signal });
    // A new password: the service has started again, and its file says so.
    if (answer.status !== 401 || !(await discover({ signal })).ok) return answer;
    return ask(found, method, apiPath, { query, body, signal });
  }

  async function supportsClientMcp() {
    const service = await current();
    if (!service) return 'unknown';
    if (!isRecentVersion(service.version)) return 'no';
    if (route?.id === service.id) return route.answer;
    const { status } = await ask(service, 'GET', ROUTE_PROBE);
    const answer = status === 400 ? 'yes' : status === 404 ? 'no' : 'unknown';
    if (answer !== 'unknown') route = { id: service.id, answer };
    return answer;
  }

  function socket(apiPath, params = {}) {
    if (!found || !isAlive(found.pid)) return null;
    const url = new URL(apiPath, found.url);
    url.protocol = 'ws:';
    url.search = Object.entries(params).map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&');
    return { url: url.href, headers: { Authorization: found.authorization } };
  }

  return { discover, request, supportsClientMcp, socket, serviceId: () => found?.id ?? null };
}

module.exports = { createOpencodeService, loopbackFetch, processAlive, isRecentVersion, MIN_VERSION };
