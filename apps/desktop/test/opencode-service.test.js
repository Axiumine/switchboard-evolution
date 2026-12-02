// OpenCode's shared service, as Switchboard finds and checks it
// (opencode-service.js). The file system and fetch are fakes; only the last
// tests, about proxies, open real connections, on 127.0.0.1.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const service = require('../opencode-service');

const { createOpencodeService, loopbackFetch, isRecentVersion, MIN_VERSION } = service;

const UID = 501;
const STATE = '/Users/demo/.local/state';
const FILE = `${STATE}/opencode/service.json`;
const PASSWORD = 'pw-0f9e8d7c6b5a';
const BASIC = `Basic ${Buffer.from(`opencode:${PASSWORD}`).toString('base64')}`;
const REGISTRATION = { id: 'svc-1', version: '2.4.1', url: 'http://127.0.0.1:47971', pid: 4242, password: PASSWORD };

/** Files as `openSync` with O_NOFOLLOW, `fstatSync` and `readFileSync` see them: path → { text, mode, uid, kind }. */
function fakeFs(files) {
  const open = new Map();
  let next = 10;
  const constants = { O_RDONLY: 0, O_NOFOLLOW: 0x100 };
  const fail = (code) => { throw Object.assign(new Error(`${code}: ${FILE}`), { code }); };
  return {
    files,
    constants,
    openSync(file, flags) {
      const entry = files[file];
      if (!entry) fail('ENOENT');
      if (entry.kind === 'link' && (flags & constants.O_NOFOLLOW)) fail('ELOOP');
      next += 1;
      open.set(next, entry);
      return next;
    },
    fstatSync(fd) {
      const entry = open.get(fd);
      return {
        isFile: () => (entry.kind ?? 'file') !== 'dir',
        uid: entry.uid ?? UID,
        mode: 0o100000 | (entry.mode ?? 0o600),
        size: Buffer.byteLength(entry.text ?? ''),
      };
    },
    readFileSync: fd => open.get(fd).text,
    closeSync(fd) { open.delete(fd); },
    stillOpen: () => open.size,
  };
}

const registered = (changes = {}, file = {}) => ({ [FILE]: { text: JSON.stringify({ ...REGISTRATION, ...changes }), ...file } });

/** A fake fetch: `answer(method, pathAndQuery, init)` gives { status, body }, or an error to throw. */
function fakeFetch(answer) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, ...init });
    const target = new URL(url);
    const reply = await answer(init.method, target.pathname + target.search, init);
    if (reply instanceof Error) throw reply;
    const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? null);
    return { status: reply.status, text: async () => text };
  };
  fetch.calls = calls;
  return fetch;
}

/** The service as it answers when it runs as registered. `route` is the status of the route's check. */
const running = ({ pid = REGISTRATION.pid, version = REGISTRATION.version, route = 400, password = PASSWORD } = {}) => (method, at, init) => {
  if (init.headers.Authorization !== `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`) return { status: 401 };
  if (at === '/api/info') return { status: 200, body: { pid, version, name: 'opencode' } };
  if (at.startsWith('/api/experimental/client-mcp')) return { status: route, body: { error: 'x' } };
  return { status: 200, body: { method, at, body: init.body ? JSON.parse(init.body) : null } };
};

/** `isAlive` says which pids run as this user (process.kill(pid, 0)); the registered one does, by default. */
function serviceWith({ files = registered(), answer = running(), uid = UID, isAlive = () => true } = {}) {
  const log = { lines: [] };
  for (const level of ['info', 'warn', 'error', 'debug']) log[level] = (...args) => log.lines.push(args.map(String).join(' '));
  const fsFake = fakeFs(files);
  const fetch = fakeFetch(answer);
  const made = createOpencodeService({ stateHome: STATE, fs: fsFake, fetch, uid, log, isAlive });
  return { service: made, fetch, log, fs: fsFake };
}

// --- 1. Discovery ---

test('the service is found through its registration in the state folder, and confirmed by /api/info', async () => {
  const { service, fetch, fs: files } = serviceWith();
  assert.deepEqual(await service.discover(), { ok: true, id: 'svc-1', version: '2.4.1', url: 'http://127.0.0.1:47971' });
  assert.equal(fetch.calls.length, 1);
  assert.equal(fetch.calls[0].url, 'http://127.0.0.1:47971/api/info');
  assert.equal(fetch.calls[0].method, 'GET');
  assert.equal(fetch.calls[0].headers.Authorization, BASIC);
  assert.equal(files.stillOpen(), 0, 'the file is closed');
});

test("the session shell's XDG_STATE_HOME decides where the registration is", async () => {
  const other = '/Users/demo/custom-state';
  const files = { [`${other}/opencode/service.json`]: { text: JSON.stringify(REGISTRATION) } };
  const fetch = fakeFetch(running());
  const service = createOpencodeService({ stateHome: other, fs: fakeFs(files), fetch, uid: UID, log: console, isAlive: () => true });
  assert.equal((await service.discover()).ok, true);
  const atDefault = serviceWith({ files });
  assert.deepEqual(await atDefault.service.discover(), { ok: false, reason: 'missing' });
});

test('a registration that is missing, broken, half written, a link, of another user or open to others is not used', async () => {
  const cases = {
    missing: [{}, 'missing'],
    broken: [{ [FILE]: { text: 'not json' } }, 'broken'],
    'half written': [{ [FILE]: { text: JSON.stringify(REGISTRATION).slice(0, 40) } }, 'broken'],
    'without a password': [registered({ password: '' }), 'broken'],
    'without a pid': [registered({ pid: 'x' }), 'broken'],
    'a link': [registered({}, { kind: 'link' }), 'unsafe'],
    'a folder': [registered({}, { kind: 'dir' }), 'unsafe'],
    'of another user': [registered({}, { uid: UID + 1 }), 'unsafe'],
    'mode 0o644': [registered({}, { mode: 0o644 }), 'unsafe'],
    'mode 0o640': [registered({}, { mode: 0o640 }), 'unsafe'],
    'mode 0o604': [registered({}, { mode: 0o604 }), 'unsafe'],
    'too long': [{ [FILE]: { text: JSON.stringify({ ...REGISTRATION, padding: 'x'.repeat(70_000) }) } }, 'unsafe'],
  };
  for (const [name, [files, reason]] of Object.entries(cases)) {
    const { service, fetch, fs: opened } = serviceWith({ files });
    assert.deepEqual(await service.discover(), { ok: false, reason }, name);
    assert.equal(fetch.calls.length, 0, `${name}: nothing is asked`);
    assert.equal(opened.stillOpen(), 0, `${name}: nothing stays open`);
    assert.equal(service.socket('/api/experimental/client-mcp', {}), null, name);
  }
});

test('only a loopback http address is used', async () => {
  for (const url of ['http://192.0.2.1:1', 'https://127.0.0.1:47971', 'http://example.com:47971', 'http://user:pw@127.0.0.1:47971',
    'ws://127.0.0.1:47971', 'http://127.0.0.2:47971', 'http://0.0.0.0:47971', 'not a url']) {
    const { service, fetch } = serviceWith({ files: registered({ url }) });
    assert.deepEqual(await service.discover(), { ok: false, reason: 'not local' }, url);
    assert.equal(fetch.calls.length, 0, url);
  }
  for (const url of ['http://127.0.0.1:47971', 'http://localhost:47971/', 'http://[::1]:47971']) {
    const { service, fetch } = serviceWith({ files: registered({ url }) });
    assert.equal((await service.discover()).ok, true, url);
    assert.equal(new URL(fetch.calls[0].url).pathname, '/api/info');
  }
});

test('/api/info must confirm the pid and the version of the registration', async () => {
  for (const [name, answer, reason] of [
    ['another pid', running({ pid: 9999 }), 'mismatch'],
    ['another version', running({ version: '2.4.3' }), 'mismatch'],
    ['no JSON', () => ({ status: 200, body: 'hello' }), 'mismatch'],
    ['an old password', running({ password: 'new' }), 'refused'],
    ['starting', () => ({ status: 503 }), 'starting'],
    ['gone', () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:47971'), { code: 'ECONNREFUSED' }), 'unreachable'],
    ['another answer', () => ({ status: 500 }), 'unreachable'],
  ]) {
    const { service } = serviceWith({ answer });
    assert.deepEqual(await service.discover(), { ok: false, reason }, name);
    assert.equal(service.socket('/x'), null, `${name}: nothing to connect to`);
  }
});

test('401, 503, then 200: each discovery reads the file again', async () => {
  const files = registered({ password: 'old' });
  let status = 401;
  const { service, fetch } = serviceWith({
    files,
    answer: (method, at, init) => (status === 200 ? running()(method, at, init) : { status }),
  });
  assert.deepEqual(await service.discover(), { ok: false, reason: 'refused' });
  files[FILE].text = JSON.stringify(REGISTRATION); // the service has started again, with a new password
  status = 503;
  assert.deepEqual(await service.discover(), { ok: false, reason: 'starting' });
  status = 200;
  assert.equal((await service.discover()).ok, true);
  assert.deepEqual(fetch.calls.map(call => call.headers.Authorization), [`Basic ${Buffer.from('opencode:old').toString('base64')}`, BASIC, BASIC]);
});

test('a new id, port or password is followed, and a request after a 401 asks with the new password', async () => {
  const files = registered();
  let [password, pid] = [PASSWORD, REGISTRATION.pid];
  const { service, fetch } = serviceWith({ files, answer: (...args) => running({ password, pid })(...args) });
  assert.equal((await service.discover()).ok, true);
  files[FILE].text = JSON.stringify({ ...REGISTRATION, id: 'svc-2', url: 'http://127.0.0.1:47972', pid: 4343, password: 'second' });
  [password, pid] = ['second', 4343];
  const answer = await service.request('GET', '/api/mcp', { directory: '/Users/demo/app' });
  assert.equal(answer.status, 200);
  assert.deepEqual(fetch.calls.map(call => [new URL(call.url).port, new URL(call.url).pathname]), [
    ['47971', '/api/info'], ['47971', '/api/mcp'], ['47972', '/api/info'], ['47972', '/api/mcp'],
  ]);
  assert.deepEqual((await service.discover()).id, 'svc-2');
});

test('the service password never leaves memory: not in a log, a result, an error or a URL', async () => {
  const encoded = Buffer.from(`opencode:${PASSWORD}`).toString('base64');
  const files = registered();
  let fail = false;
  const { service, fetch, log } = serviceWith({
    files,
    answer: (method, at, init) => (fail ? new Error(`failed with ${init.headers.Authorization}`) : running()(method, at, init)),
  });
  const seen = [];
  seen.push(await service.discover());
  seen.push(await service.request('POST', '/api/session', { directory: '/Users/demo/app', body: { id: 'ses_a' } }));
  seen.push(await service.supportsClientMcp());
  fail = true;
  seen.push(await service.discover());
  seen.push(await service.request('GET', '/api/mcp'));
  files[FILE].mode = 0o644;
  seen.push(await service.discover());
  const shown = JSON.stringify([seen, log.lines, fetch.calls.map(call => call.url)]);
  for (const secret of [PASSWORD, encoded]) assert.equal(shown.includes(secret), false);
  assert.ok(log.lines.length > 0, 'something was logged');
  assert.equal(String(Object.keys(service)), 'discover,request,supportsClientMcp,socket,serviceId');
});

test('finding the service never starts one: no process, and only GET requests', async (t) => {
  const childProcess = require('node:child_process');
  for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
    t.mock.method(childProcess, name, () => { throw new Error('a process was started'); });
  }
  for (const answer of [running(), () => ({ status: 503 }), () => new Error('ECONNREFUSED')]) {
    for (const files of [{}, registered(), registered({}, { mode: 0o644 })]) {
      const { service, fetch } = serviceWith({ files, answer });
      await service.discover();
      await service.supportsClientMcp();
      assert.deepEqual([...new Set(fetch.calls.map(call => call.method))].filter(method => method !== 'GET'), []);
    }
  }
  const source = fs.readFileSync(path.join(__dirname, '../opencode-service.js'), 'utf8');
  assert.equal(/child_process|service start|\bspawn\b/.test(source), false, 'the module cannot start anything');
});

test('the password goes only to the registered pid while it runs as this user: not to a port that another program may have now', async () => {
  const alive = new Map([[REGISTRATION.pid, true]]);
  const { service: found, fetch } = serviceWith({ isAlive: pid => alive.get(pid) ?? false });
  assert.equal((await found.discover()).ok, true);
  const asked = fetch.calls.length;
  alive.set(REGISTRATION.pid, false); // killed: its file stays, and its port may be another program's
  assert.deepEqual(await found.request('GET', '/api/mcp', { directory: '/Users/demo/app' }), { status: 0, body: null });
  assert.equal(found.socket('/api/experimental/client-mcp', {}), null);
  assert.equal(await found.supportsClientMcp(), 'unknown');
  assert.deepEqual(await found.discover(), { ok: false, reason: 'gone' });
  assert.equal(fetch.calls.length, asked, 'nothing was sent');
  const never = serviceWith({ isAlive: () => false });
  assert.deepEqual(await never.service.discover(), { ok: false, reason: 'gone' });
  assert.equal(never.fetch.calls.length, 0);
});

test("processAlive: this process is; one that ended is not; another user's (EPERM) is not", async () => {
  assert.equal(typeof service.processAlive, 'function');
  assert.equal(service.processAlive(process.pid), true);
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  await once(child, 'exit');
  assert.equal(service.processAlive(child.pid), false, 'ended');
  assert.equal(service.processAlive(-1), false, 'not a pid');
  assert.equal(service.processAlive(0), false, 'not a pid');
  // What kill(pid, 0) answers, whoever runs the tests (pid 1 may be theirs, in a container).
  const answering = code => () => { throw Object.assign(new Error(code), { code }); };
  assert.equal(service.processAlive(process.pid, answering('EPERM')), false, "another user's process");
  assert.equal(service.processAlive(process.pid, answering('ESRCH')), false, 'none');
  assert.equal(service.processAlive(process.pid, () => true), true);
});

// --- 2. The route and the version ---

test('the route decides: 400 is "yes", 404 "no", anything else "unknown"', async () => {
  for (const [status, expected] of [[400, 'yes'], [404, 'no'], [503, 'unknown'], [500, 'unknown'], [200, 'unknown']]) {
    const { service, fetch } = serviceWith({ answer: running({ route: status }) });
    assert.equal(await service.supportsClientMcp(), expected, String(status));
    const asked = fetch.calls.at(-1);
    assert.equal(new URL(asked.url).pathname + new URL(asked.url).search, '/api/experimental/client-mcp?name=bad%20name!');
    assert.equal(asked.method, 'GET');
  }
  const { service } = serviceWith({ files: {} });
  assert.equal(await service.supportsClientMcp(), 'unknown', 'no service');
});

test('the answer is kept for one service: a new id asks again, an unknown one is never kept', async () => {
  const files = registered();
  let route = 503;
  const { service, fetch } = serviceWith({ files, answer: (...args) => running({ route })(...args) });
  const probes = () => fetch.calls.filter(call => call.url.includes('client-mcp')).length;
  assert.equal(await service.supportsClientMcp(), 'unknown');
  route = 400;
  assert.equal(await service.supportsClientMcp(), 'yes');
  route = 404;
  assert.equal(await service.supportsClientMcp(), 'yes', 'kept for svc-1');
  assert.equal(probes(), 2);
  files[FILE].text = JSON.stringify({ ...REGISTRATION, id: 'svc-2' });
  await service.discover();
  assert.equal(await service.supportsClientMcp(), 'no', 'svc-2 is asked');
  assert.equal(probes(), 3);
});

test('2.4.1 is the first version with the tools: 2.4.0 is not asked about its route', async () => {
  assert.equal(MIN_VERSION, '2.4.1');
  for (const [version, expected] of [['2.4.0', 'no'], ['2.3.9', 'no'], ['1.19.6', 'no'], ['0.0.0-dev', 'no'], ['nonsense', 'no'],
    ['2.4.1', 'yes'], ['2.4.3', 'yes'], ['v2.5.0', 'yes'], ['3.0.0', 'yes'], ['2.10.0', 'yes']]) {
    const { service, fetch } = serviceWith({ files: registered({ version }), answer: running({ version }) });
    assert.equal(await service.supportsClientMcp(), expected, version);
    assert.equal(fetch.calls.some(call => call.url.includes('client-mcp')), expected === 'yes', version);
  }
  assert.equal(isRecentVersion('2.4.1-beta.1'), true);
  assert.equal(isRecentVersion('2.4'), false);
});

// --- Requests ---

test('a request goes to the folder named in the query, with a JSON body, and gives the status and the answer', async () => {
  const { service, fetch } = serviceWith();
  const answer = await service.request('PUT', '/api/experimental/session/ses_a/instructions/entries/switchboard', {
    directory: '/Users/demo/my app', body: { value: 'text' },
  });
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.body.body, { value: 'text' });
  const call = fetch.calls.at(-1);
  assert.equal(call.url, 'http://127.0.0.1:47971/api/experimental/session/ses_a/instructions/entries/switchboard?location[directory]=%2FUsers%2Fdemo%2Fmy%20app');
  assert.equal(call.headers['Content-Type'], 'application/json');
  assert.equal(call.body, '{"value":"text"}');
  assert.deepEqual(await serviceWith({ files: {} }).service.request('GET', '/api/mcp'), { status: 0, body: null }, 'without a service');
  const gone = serviceWith({ answer: (method, at, init) => (at === '/api/info' ? running()(method, at, init) : new Error('ECONNRESET')) });
  assert.deepEqual(await gone.service.request('GET', '/api/mcp'), { status: 0, body: null }, 'a failed connection');
});

test('the address for a WebSocket has the folder and the name, and the password only in a header', async () => {
  const { service } = serviceWith();
  assert.equal(service.socket('/api/experimental/client-mcp', {}), null, 'nothing before the service is found');
  await service.discover();
  assert.equal(service.serviceId(), 'svc-1');
  const target = service.socket('/api/experimental/client-mcp', { 'location[directory]': '/Users/demo/app', name: 'switchboard_evolution' });
  assert.equal(target.url, 'ws://127.0.0.1:47971/api/experimental/client-mcp?location[directory]=%2FUsers%2Fdemo%2Fapp&name=switchboard_evolution');
  assert.deepEqual(target.headers, { Authorization: BASIC });
});

// --- No proxy, whatever the environment says ---

/** A server that counts what reaches it, and closes what is left at the end. */
async function countingServer(t, onRequest = (_req, res) => res.end('{}')) {
  const seen = [];
  const server = http.createServer((req, res) => { seen.push(req.headers.authorization ?? ''); onRequest(req, res); });
  const sockets = new Set();
  server.on('connection', (socket) => { seen.connections = (seen.connections ?? 0) + 1; sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  server.on('connect', (_req, socket) => { seen.push('CONNECT'); socket.destroy(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { for (const socket of sockets) socket.destroy(); server.close(); });
  return { seen, port: server.address().port };
}

test('neither the requests nor the WebSocket go through a proxy, in any case of the variables', { timeout: 20_000 }, async (t) => {
  const proxy = await countingServer(t);
  const service = await countingServer(t, (req, res) => res.end(JSON.stringify({ pid: 1, version: '2.4.1' })));
  const upgrades = [];
  const wsServer = net.createServer((socket) => { upgrades.push(socket); socket.once('data', (data) => { upgrades.push(String(data).split('\r\n').find(line => /^authorization:/i.test(line))); socket.destroy(); }); });
  wsServer.listen(0, '127.0.0.1');
  await once(wsServer, 'listening');
  t.after(() => { for (const socket of upgrades) if (typeof socket !== 'string') socket.destroy(); wsServer.close(); });

  const proxyUrl = `http://127.0.0.1:${proxy.port}`;
  const env = { PATH: process.env.PATH, NODE_USE_ENV_PROXY: '1' };
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']) { env[name] = proxyUrl; env[name.toLowerCase()] = proxyUrl; }
  const script = `
    const { loopbackFetch } = require(${JSON.stringify(path.join(__dirname, '../opencode-service.js'))});
    const { socketOptions } = require(${JSON.stringify(path.join(__dirname, '../opencode-mcp-host.js'))});
    const WebSocket = require('ws');
    (async () => {
      const response = await loopbackFetch('http://127.0.0.1:${service.port}/api/info', { method: 'GET', headers: { Authorization: 'Basic c2VjcmV0' } });
      console.log('status', response.status);
      const socket = new WebSocket('ws://127.0.0.1:${wsServer.address().port}/api/experimental/client-mcp', socketOptions({ Authorization: 'Basic c2VjcmV0' }));
      socket.on('error', () => {});
      socket.on('close', () => console.log('closed'));
    })().catch((err) => { console.log('failed', err.message); process.exitCode = 1; });
  `;
  const child = spawn(process.execPath, ['-e', script], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill('SIGKILL'));
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const [code] = await Promise.race([once(child, 'exit'), new Promise((_resolve, reject) => { setTimeout(() => reject(new Error(`not in time: ${output}`)), 10_000).unref(); })]);
  assert.equal(code, 0, output);
  assert.match(output, /status 200/);
  assert.match(output, /closed/);
  assert.deepEqual([...proxy.seen], [], 'the proxy got nothing');
  assert.equal(proxy.seen.connections ?? 0, 0, 'not even a connection');
  assert.deepEqual([...service.seen], ['Basic c2VjcmV0']);
  assert.equal(upgrades.filter(item => typeof item === 'string')[0], 'Authorization: Basic c2VjcmV0', 'the WebSocket reached the service, with its header');
});

test('loopbackFetch refuses any other address before it connects', async () => {
  for (const url of ['http://192.0.2.1:1/', 'https://127.0.0.1:1/', 'http://example.com/']) {
    await assert.rejects(loopbackFetch(url, { method: 'GET' }), /loopback/, url);
  }
});

test("a discovery takes its caller's signal, as every request does (a Stop's deadline aborts it)", async () => {
  const controller = new AbortController();
  const { service, fetch } = serviceWith();
  controller.abort();
  await service.discover({ signal: controller.signal });
  assert.equal(fetch.calls[0].signal, controller.signal);
  assert.equal(fetch.calls.length, 1);
});

test("a request's own rediscovery takes its signal too: when no service is known yet, and after a 401", async () => {
  const controller = new AbortController();
  // Nothing found yet: the request discovers first.
  const fresh = serviceWith();
  await fresh.service.request('GET', '/api/session/active', { signal: controller.signal });
  assert.deepEqual(fresh.fetch.calls.map(call => [new URL(call.url).pathname, call.signal === controller.signal]),
    [['/api/info', true], ['/api/session/active', true]]);
  // A 401: the file is read again and the service asked again, with the same signal.
  let refused = true;
  const again = serviceWith({ answer: (method, at, init) => {
    if (at === '/api/session/active' && refused) { refused = false; return { status: 401, body: null }; }
    return running()(method, at, init);
  } });
  await again.service.discover();
  await again.service.request('GET', '/api/session/active', { signal: controller.signal });
  assert.deepEqual(again.fetch.calls.slice(1).map(call => [new URL(call.url).pathname, call.signal === controller.signal]),
    [['/api/session/active', true], ['/api/info', true], ['/api/session/active', true]]);
});
