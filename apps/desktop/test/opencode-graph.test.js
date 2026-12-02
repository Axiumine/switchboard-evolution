// The code graph (codebase-memory-mcp, CBM) in OpenCode sessions
// (opencode-graph.js, design 5d): CBM is added to OpenCode's shared service
// for a session's folder when nobody's server has its name there, comes back
// after a restart of the service and every 5 minutes while a session holds the
// folder, and is taken away only when it is certainly this run's own.
// The service is a fake that answers in the shapes the real OpenCode 2.4.1 and
// 2.4.3 gave in the trials (specs/2026-12-02-opencode-trials-report.md):
//   GET /api/mcp     {"location":{"directory":…},"data":[{"name","status":{"status"},"integrationID"}]}
//   GET /api/config  a list of layers, {"type":"document","path",info} or {"type":"directory","path"};
//                    a file's servers in info.mcp.servers, in both of OpenCode's forms
//   PUT and DELETE /api/experimental/mcp/:server  204, no body (the program's own client)
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createOpencodeGraph, CHECK_EVERY_MS, WATCH_EVERY_MS, FIRST_LOAD_MS } = require('../opencode-graph');

const APP = '/Users/demo/app';
const LINK = '/Users/demo/app-link'; // a link to APP
const NAME = 'codebase-memory-mcp';
const SERVER = { name: NAME, config: { type: 'local', command: ['/opt/cbm/codebase-memory-mcp', '--tool-profile=scout'] } };
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); };

function fakeTimers() {
  let now = 0;
  const pending = new Set();
  return {
    pending,
    now: () => now,
    setTimeout(fn, ms) { const timer = { at: now + ms, fn }; pending.add(timer); return timer; },
    clearTimeout(timer) { pending.delete(timer); },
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
  };
}

/**
 * The shared service: `configured` are the servers of the user's own
 * configuration by folder (listed by /api/mcp, named by /api/config), `runtime`
 * what PUT added. A restart gives it a new id and loses `runtime`.
 */
function fakeService({ version = '2.4.3' } = {}) {
  let restarts = 0;
  const service = {
    id: 'svc-1', version, isUp: true, requests: [],
    configured: new Map(), // folder → Map(name → status)
    late: new Set(), // folders loaded for the first time: /api/mcp does not list their configured servers yet
    runtime: new Map(), // folder → Map(name → { config, status })
    statusAfterPut: 'connected',
    answer: null, // (method, path, directory) → an answer of its own, or undefined
    async discover() {
      return service.isUp ? { ok: true, id: service.id, version: service.version, url: 'http://127.0.0.1:4096' } : { ok: false, reason: 'missing' };
    },
    async request(method, apiPath, { directory, body } = {}) {
      service.requests.push([method, apiPath, directory, body ?? null]);
      if (!service.isUp) return { status: 0, body: null };
      const own = service.answer?.(method, apiPath, directory);
      if (own !== undefined) return own;
      const configured = service.configured.get(directory) ?? new Map();
      const runtime = service.runtime.get(directory) ?? new Map();
      if (method === 'GET' && apiPath === '/api/mcp') {
        const data = [];
        if (!service.late.has(directory)) for (const [name, status] of configured) data.push({ name, status: { status }, integrationID: `mcp_${name}` });
        for (const [name, entry] of runtime) if (!configured.has(name)) data.push({ name, status: { status: entry.status } });
        return { status: 200, body: { location: { directory }, data } };
      }
      if (method === 'GET' && apiPath === '/api/config') {
        const layers = [
          { type: 'document', path: '/Users/demo/.config/opencode/opencode.json', info: { $schema: 'https://opencode.ai/config.json', model: { providerID: 'fake', model: 'fake' } } },
          { type: 'directory', path: '/Users/demo/.config/opencode' },
        ];
        if (configured.size) layers.push({ type: 'document', path: `${directory}/opencode.json`, info: { mcp: { servers: Object.fromEntries([...configured.keys()].map(name => [name, { type: 'local', command: ['/x/theirs'] }])) } } });
        return { status: 200, body: layers };
      }
      if (apiPath === `/api/experimental/mcp/${NAME}` && method === 'PUT') {
        // OpenCode replaces a server of that name: this is what must never happen to the user's.
        if (!service.runtime.has(directory)) service.runtime.set(directory, new Map());
        service.runtime.get(directory).set(NAME, { config: body.config, status: service.statusAfterPut });
        return { status: 204, body: null };
      }
      if (apiPath === `/api/experimental/mcp/${NAME}` && method === 'DELETE') {
        runtime.delete(NAME);
        configured.delete(NAME); // DELETE hides a configured server of that name too, until a restart
        return { status: 204, body: null };
      }
      return { status: 404, body: null };
    },
    restart() {
      restarts += 1;
      service.id = `svc-${restarts + 1}`;
      service.runtime.clear();
    },
    of: (method) => service.requests.filter(([m, apiPath]) => m === method && apiPath.startsWith('/api/experimental/mcp/')),
  };
  return service;
}

function makeGraph({ service = fakeService(), registered = () => false } = {}) {
  const timers = fakeTimers();
  const log = { lines: [] };
  for (const level of ['info', 'warn', 'error', 'debug']) log[level] = (...args) => log.lines.push(args.map(String).join(' '));
  const isRegistered = { now: registered };
  const graph = createOpencodeGraph({
    service, timers, log,
    registered: folder => isRegistered.now(folder),
    realpath: (folder) => {
      if (folder === LINK) return APP;
      if (folder.includes('gone')) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return folder;
    },
  });
  return { graph, service, timers, log, isRegistered };
}

/** ensure() of a folder named for the first time in its service, which is asked again FIRST_LOAD_MS later. */
async function ensured({ graph, timers }, folder, server = SERVER) {
  const result = graph.ensure(folder, server);
  await timers.advance(FIRST_LOAD_MS);
  return result;
}

// --- Never a server of the user's ---

test('never replaces a server: a name that GET /api/mcp lists, connected or not, is present and gets no PUT', async () => {
  for (const status of ['connected', 'failed', 'disabled', 'needs_auth', 'pending']) {
    const { graph, service } = makeGraph();
    service.configured.set(APP, new Map([[NAME, status]]));
    assert.equal(await graph.ensure(APP, SERVER), 'present', status);
    assert.deepEqual(service.of('PUT'), [], status);
    graph.close();
  }
});

test("a server only the folder's configuration names yet (its first load) is present too, with no PUT", async () => {
  const { graph, service } = makeGraph();
  service.configured.set(APP, new Map([[NAME, 'connected']]));
  service.late.add(APP); // /api/mcp lists it only once OpenCode has started it
  assert.equal(await graph.ensure(APP, SERVER), 'present');
  assert.deepEqual(service.of('PUT'), []);
  assert.deepEqual(service.requests.map(([method, apiPath, directory]) => [method, apiPath, directory]), [['GET', '/api/mcp', APP], ['GET', '/api/config', APP]]);
  graph.close();
});

test("with CBM in the user's own configuration (registered), nothing names the folder", async () => {
  const asked = [];
  const { graph, service } = makeGraph({ registered: (folder) => { asked.push(folder); return true; } });
  assert.equal(await graph.ensure(LINK, SERVER), 'present');
  assert.deepEqual(asked, [APP], 'its real folder');
  assert.deepEqual(service.requests, []);
  graph.close();
});

test('an error or an answer that is not OpenCode\'s is unavailable, and gets no PUT', async () => {
  const answers = {
    'an error': { status: 500, body: null },
    'no answer': { status: 0, body: null },
    'not the list': { status: 200, body: { location: { directory: APP } } },
    'a list elsewhere': { status: 200, body: { servers: [] } },
    'not JSON': { status: 200, body: null },
    'data that is not a list': { status: 200, body: { location: { directory: APP }, data: {} } },
  };
  for (const [what, answer] of Object.entries(answers)) {
    const { graph, service } = makeGraph();
    service.answer = (method, apiPath) => (method === 'GET' && apiPath === '/api/mcp' ? answer : undefined);
    assert.equal(await graph.ensure(APP, SERVER), 'unavailable', what);
    assert.deepEqual(service.of('PUT'), [], what);
    graph.close();
  }
  const { graph, service } = makeGraph();
  service.isUp = false;
  assert.equal(await graph.ensure(APP, SERVER), 'unavailable', 'no service');
  assert.deepEqual(service.requests, []);
  assert.equal(await graph.ensure('/Users/demo/gone', SERVER), 'unavailable', 'no folder');
  graph.close();
});

// --- Adding it ---

test("a missing name gets one PUT, with CBM started in the session's folder and its own cache", async () => {
  const made = makeGraph();
  const { graph, service } = made;
  assert.equal(await ensured(made, APP), 'added');
  assert.deepEqual(service.of('PUT'), [['PUT', `/api/experimental/mcp/${NAME}`, APP, {
    config: { type: 'local', command: ['/opt/cbm/codebase-memory-mcp', '--tool-profile=scout'], cwd: APP },
  }]]);
  assert.equal(JSON.stringify(service.of('PUT')).includes('CBM_CACHE_DIR'), false, 'CBM keeps its own cache');
  assert.deepEqual(SERVER.config, { type: 'local', command: ['/opt/cbm/codebase-memory-mcp', '--tool-profile=scout'] }, "the caller's is not changed");
  graph.close();
});

test('added waits for connected; a server that fails is unavailable; two calls together for one folder, by its real path and a link, make one PUT', async () => {
  const pending = makeGraph();
  pending.service.statusAfterPut = 'pending';
  let result = null;
  pending.graph.ensure(APP, SERVER).then((value) => { result = value; });
  await pending.timers.advance(FIRST_LOAD_MS + 600);
  assert.equal(result, null, 'not while it is pending');
  pending.service.runtime.get(APP).get(NAME).status = 'connected';
  await pending.timers.advance(600);
  assert.equal(result, 'added');
  pending.graph.close();

  const failing = makeGraph();
  failing.service.statusAfterPut = 'failed';
  const failed = failing.graph.ensure(APP, SERVER);
  await failing.timers.advance(FIRST_LOAD_MS + 1000);
  assert.equal(await failed, 'unavailable');
  assert.equal(failing.service.of('PUT').length, 1);
  failing.graph.close();

  const made = makeGraph();
  const { graph, service } = made;
  const both = await Promise.all([graph.ensure(APP, SERVER), ensured(made, LINK)]);
  assert.deepEqual(both, ['added', 'added']);
  assert.equal(service.of('PUT').length, 1);
  assert.equal(service.of('PUT')[0][2], APP, 'for the real folder');
  assert.deepEqual(await graph.ensure(APP, SERVER), 'present', 'a later call finds it');
  assert.equal(service.of('PUT').length, 1);
  graph.close();
});

// --- While a session is alive ---

test('it comes back while a session holds the folder: after a new id of the service, and at the check every 5 minutes', async () => {
  const made = makeGraph();
  const { graph, service, timers } = made;
  assert.equal(await ensured(made, APP), 'added');
  // A restart: a new id, and the runtime servers are gone. The folder is loaded for the first time in the new service.
  service.restart();
  await timers.advance(WATCH_EVERY_MS + FIRST_LOAD_MS);
  assert.equal(service.of('PUT').length, 2, 'added again to the new service');
  assert.ok(service.runtime.get(APP).has(NAME));
  // The folder was unloaded (same service): the 5-minute check adds it again.
  service.runtime.clear();
  await timers.advance(CHECK_EVERY_MS - FIRST_LOAD_MS - 1);
  assert.equal(service.of('PUT').length, 2, 'not before 5 minutes');
  await timers.advance(WATCH_EVERY_MS);
  assert.equal(service.of('PUT').length, 3);
  // A user's server of that name in the meantime: left alone.
  service.restart();
  service.configured.set(APP, new Map([[NAME, 'connected']]));
  await timers.advance(WATCH_EVERY_MS);
  assert.equal(service.of('PUT').length, 3);
  assert.deepEqual(service.of('DELETE'), []);
  graph.close();
});

test('after the release of the last session, or close, no timer is left, nothing more is asked, and neither removes anything', async () => {
  const made = makeGraph();
  const { graph, service, timers } = made;
  await ensured(made, APP);
  await graph.ensure(LINK, SERVER); // a second session in the same folder
  graph.release(APP);
  assert.ok(timers.pending.size > 0, 'one session still holds it');
  graph.release(LINK);
  assert.equal(timers.pending.size, 0);
  const asked = service.requests.length;
  service.restart();
  await timers.advance(CHECK_EVERY_MS * 2);
  assert.equal(service.requests.length, asked);
  assert.deepEqual(service.of('DELETE'), []);

  const closing = makeGraph();
  await ensured(closing, APP);
  await ensured(closing, '/Users/demo/web');
  closing.graph.close();
  assert.equal(closing.timers.pending.size, 0);
  const before = closing.service.requests.length;
  closing.service.restart();
  await closing.timers.advance(CHECK_EVERY_MS * 2);
  assert.equal(closing.service.requests.length, before);
  assert.equal(await closing.graph.ensure(APP, SERVER), 'unavailable', 'nothing after close');
  assert.equal(closing.service.requests.length, before);
  assert.deepEqual(closing.service.of('DELETE'), []);

  // A release while the check is still waiting for the service: no PUT after it.
  const slow = makeGraph();
  let answerMcp = null;
  slow.service.answer = (method, apiPath) => (method === 'GET' && apiPath === '/api/mcp' && !answerMcp ? new Promise((resolve) => { answerMcp = resolve; }) : undefined);
  const late = slow.graph.ensure(APP, SERVER);
  await settle();
  slow.graph.release(APP);
  answerMcp({ status: 200, body: { location: { directory: APP }, data: [] } });
  assert.equal(await late, 'unavailable');
  assert.deepEqual(slow.service.of('PUT'), []);
  assert.equal(slow.timers.pending.size, 0);
});

// --- Taking it away ---

test('it is removed only when it is certainly ours: added by this run, on the same service, and still not in the user\'s configuration', async () => {
  // Ours: one DELETE, for the real folder, and the folder is not checked any more.
  const ours = makeGraph();
  await ensured(ours, LINK);
  assert.equal(await ours.graph.remove(LINK), true);
  assert.deepEqual(ours.service.of('DELETE'), [['DELETE', `/api/experimental/mcp/${NAME}`, APP, null]]);
  assert.equal(ours.timers.pending.size, 0);
  ours.service.restart();
  await ours.timers.advance(CHECK_EVERY_MS);
  assert.equal(ours.service.of('PUT').length, 1, 'not added again');
  assert.equal(await ours.graph.remove(APP), false, 'once');
  assert.equal(ours.service.of('DELETE').length, 1);

  // Present, not added: the user's, or another copy's, or an earlier run's.
  const present = makeGraph();
  present.service.configured.set(APP, new Map([[NAME, 'connected']]));
  await present.graph.ensure(APP, SERVER);
  assert.equal(await present.graph.remove(APP), false);

  // Added, then the service restarted: a server of that name now is not ours.
  const restarted = makeGraph();
  await ensured(restarted, APP);
  restarted.service.restart();
  restarted.service.configured.set(APP, new Map([[NAME, 'connected']]));
  assert.equal(await restarted.graph.remove(APP), false);

  // Added, then the user put CBM in their configuration.
  const registered = makeGraph();
  await ensured(registered, APP);
  registered.isRegistered.now = () => true;
  assert.equal(await registered.graph.remove(APP), false);

  // Never added in this folder, or the service is gone, or the app closed.
  const other = makeGraph();
  await ensured(other, APP);
  assert.equal(await other.graph.remove('/Users/demo/web'), false);
  other.service.isUp = false;
  assert.equal(await other.graph.remove(APP), false);
  const closed = makeGraph();
  await ensured(closed, APP);
  closed.graph.close();
  assert.equal(await closed.graph.remove(APP), false);

  for (const made of [present, restarted, registered, other, closed]) {
    assert.deepEqual(made.service.of('DELETE'), []);
    made.graph.close();
  }
});

test('a removal during the check of the folder waits for it, and takes away what it added', async () => {
  const { graph, service, timers } = makeGraph();
  service.statusAfterPut = 'pending';
  const adding = graph.ensure(APP, SERVER);
  await timers.advance(FIRST_LOAD_MS);
  assert.equal(service.of('PUT').length, 1);
  const removing = graph.remove(APP);
  await timers.advance(30_000);
  assert.equal(await removing, true);
  assert.equal(await adding, 'unavailable');
  assert.equal(service.of('DELETE').length, 1);
  assert.equal(timers.pending.size, 0);
});

// --- Never in the way ---

test('OpenCode older than 2.4.1, or without the route (404): unavailable, said once in the log, and asked again only at the next check', async () => {
  const old = makeGraph({ service: fakeService({ version: '2.4.0' }) });
  assert.equal(await old.graph.ensure(APP, SERVER), 'unavailable');
  assert.deepEqual(old.service.requests, [], 'nothing asked of an older service');
  assert.equal(old.log.lines.filter(line => line.includes('2.4.1')).length, 1);
  await old.timers.advance(CHECK_EVERY_MS);
  assert.equal(old.log.lines.filter(line => line.includes('2.4.1')).length, 1, 'said once');
  old.graph.close();

  const made = makeGraph();
  const { graph, service, timers, log } = made;
  service.answer = (method, apiPath) => (method === 'PUT' && apiPath.startsWith('/api/experimental/mcp/') ? { status: 404, body: null } : undefined);
  assert.equal(await ensured(made, APP), 'unavailable');
  assert.equal(log.lines.filter(line => line.includes('2.4.1')).length, 1);
  await timers.advance(WATCH_EVERY_MS * 10);
  assert.equal(service.of('PUT').length, 1, 'not again at once');
  await timers.advance(CHECK_EVERY_MS);
  assert.equal(service.of('PUT').length, 2, 'at the next check');
  assert.equal(log.lines.filter(line => line.includes('2.4.1')).length, 1, 'said once');
  graph.close();
});

// --- A folder's first load (R84) and a refused PUT ---

test("a folder named for the first time is asked again about 1 s later before a PUT: OpenCode lists a project's own server late", async () => {
  const { graph, service, timers } = makeGraph();
  // OpenCode 2.4.1 on a folder's first load: /api/mcp lists the project's server only after 0.5 s, and /api/config does not name it.
  service.answer = (method, apiPath, directory) => {
    if (method !== 'GET' || apiPath !== '/api/mcp' || timers.now() < 500) return undefined;
    return { status: 200, body: { location: { directory }, data: [{ name: NAME, status: { status: 'connected' }, integrationID: `mcp_${NAME}` }] } };
  };
  const ensured = graph.ensure(APP, SERVER);
  await timers.advance(900);
  assert.deepEqual(service.of('PUT'), [], 'not before it is asked again');
  await timers.advance(200);
  assert.equal(await ensured, 'present');
  assert.deepEqual(service.of('PUT'), [], "the project's own server is never replaced");
  assert.deepEqual(service.requests.map(([method, apiPath]) => `${method} ${apiPath}`), ['GET /api/mcp', 'GET /api/config', 'GET /api/mcp', 'GET /api/config']);
  graph.close();
});

test('a folder already named in this service is not waited for again; after a restart of the service it is', async () => {
  const made = makeGraph();
  const { graph, service, timers } = made;
  const asked = []; // what was asked, and when
  const { request } = service;
  service.request = (method, apiPath, options) => { asked.push([`${method} ${apiPath}`, timers.now()]); return request(method, apiPath, options); };
  assert.equal(await ensured(made, APP), 'added');
  const CHECK_AND_PUT = ['GET /api/mcp', 'GET /api/config', `PUT /api/experimental/mcp/${NAME}`, 'GET /api/mcp'];
  // The folder was unloaded (same service): the check of 5 minutes asks once, and adds it at once.
  service.runtime.clear();
  asked.length = 0;
  await timers.advance(CHECK_EVERY_MS + WATCH_EVERY_MS);
  assert.deepEqual(asked.map(([what]) => what), CHECK_AND_PUT);
  assert.equal(new Set(asked.map(([, at]) => at)).size, 1, 'all at the same moment');
  // A new service: the folder is loaded for the first time there, so it is asked again a second later, before the PUT.
  service.restart();
  asked.length = 0;
  await timers.advance(WATCH_EVERY_MS + FIRST_LOAD_MS);
  assert.deepEqual(asked.map(([what]) => what), ['GET /api/mcp', 'GET /api/config', ...CHECK_AND_PUT]);
  assert.equal(asked[2][1] - asked[0][1], FIRST_LOAD_MS);
  graph.close();
});

test('a release or a removal during the wait of a first load leaves no PUT', async () => {
  for (const end of ['release', 'remove', 'close']) {
    const { graph, service, timers } = makeGraph();
    const ensured = graph.ensure(APP, SERVER);
    await timers.advance(300);
    if (end === 'close') graph.close();
    else await Promise.all([graph[end](APP), timers.advance(0)]);
    await timers.advance(2000);
    assert.equal(await ensured, 'unavailable', end);
    assert.deepEqual(service.of('PUT'), [], end);
    assert.equal(timers.pending.size, 0, end);
  }
});

test('a PUT the service refuses with anything but 404 is said once in the log for each service', async () => {
  const { graph, service, timers, log } = makeGraph();
  service.answer = (method, apiPath) => (method === 'PUT' && apiPath.startsWith('/api/experimental/mcp/') ? { status: 500, body: null } : undefined);
  const refused = line => line.includes('refused');
  const first = graph.ensure(APP, SERVER);
  await timers.advance(1000);
  assert.equal(await first, 'unavailable');
  assert.deepEqual(log.lines.filter(refused), ["[opencode] OpenCode's service refused the code graph's server (HTTP 500)"]);
  // Asked again (after 2 s, 4 s …): refused again, not said again.
  await timers.advance(20_000);
  assert.ok(service.of('PUT').length > 1);
  assert.equal(log.lines.filter(refused).length, 1);
  const second = graph.ensure('/Users/demo/web', SERVER);
  await timers.advance(1000);
  assert.equal(await second, 'unavailable');
  assert.equal(log.lines.filter(refused).length, 1, 'nor for another folder');
  // Another service: said once more.
  service.restart();
  await timers.advance(WATCH_EVERY_MS + 1000);
  assert.equal(log.lines.filter(refused).length, 2);
  assert.equal(log.lines.some(line => line.includes('2.4.1')), false, 'not said to be too old');
  graph.close();
});
