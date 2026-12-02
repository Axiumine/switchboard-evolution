// What Switchboard asks OpenCode's service about a session (opencode-sessions.js):
// it creates a new one in one request, and puts or takes away its instructions.
// The service is a fake that records each request.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createOpencodeSessions, INSTRUCTIONS_ENTRY, newMessageId } = require('../opencode-sessions');

function fakeService(answer = () => ({ status: 200, body: null })) {
  const requests = [];
  return {
    requests,
    async request(method, path, options = {}) {
      requests.push({ method, path, ...options });
      return answer(method, path, options);
    },
  };
}

// As OpenCode 2.4.1 and 2.4.3 answer (the trial's logs): the session inside `data`, the effort inside its model, and
// "default" for an effort that was not asked for, or that was put anywhere else.
const echoed = (method, path, { body }) => ({
  status: 200,
  body: {
    data: {
      id: body?.id, projectID: '98323f3e', cost: 0, location: body?.location,
      ...(body?.model && { model: { id: body.model.id, providerID: body.model.providerID, variant: body.model.variant ?? 'default' } }),
    },
  },
});

test('a new session is created with one POST, with its id and folder, and the answer is checked', async () => {
  const service = fakeService(echoed);
  const sessions = createOpencodeSessions({ service });
  assert.deepEqual(await sessions.create({ id: 'ses_a', directory: '/Users/demo/app' }), { ok: true });
  assert.deepEqual(service.requests, [{
    method: 'POST', path: '/api/session', directory: '/Users/demo/app', signal: undefined,
    body: { id: 'ses_a', location: { directory: '/Users/demo/app' } },
  }]);
});

test('the model and its effort go in the same POST, the effort inside the model; the model is split at its first slash only', async () => {
  const service = fakeService(echoed);
  const sessions = createOpencodeSessions({ service });
  assert.deepEqual(await sessions.create({ id: 'ses_a', directory: '/Users/demo/app', model: 'openrouter/meta/llama-3', variant: 'high' }), { ok: true });
  assert.deepEqual(await sessions.create({ id: 'ses_b', directory: '/Users/demo/app', model: 'p/m' }), { ok: true });
  assert.deepEqual(service.requests.map(request => request.body), [
    { id: 'ses_a', location: { directory: '/Users/demo/app' }, model: { providerID: 'openrouter', id: 'meta/llama-3', variant: 'high' } },
    { id: 'ses_b', location: { directory: '/Users/demo/app' }, model: { providerID: 'p', id: 'm' } },
  ]);
});

test('an effort without its model is a clear error, and nothing is sent', async () => {
  const service = fakeService(echoed);
  const result = await createOpencodeSessions({ service }).create({ id: 'ses_a', directory: '/Users/demo/app', variant: 'high' });
  assert.deepEqual(result, { ok: false, error: 'The effort needs its model, as "provider/model".' });
  assert.deepEqual(service.requests, []);
});

test('a creation that fails, or whose answer is not the session asked for, is a failure', async () => {
  const cases = {
    'another status': () => ({ status: 500, body: null }),
    'no service': () => ({ status: 0, body: null }),
    'another id': () => ({ status: 200, body: { data: { id: 'ses_other' } } }),
    'another model': (_m, _p, { body }) => ({ status: 200, body: { data: { id: body.id, model: { providerID: 'x', id: 'y', variant: body.model.variant } } } }),
    'the effort it gives when it ignores the one asked for': (_m, _p, { body }) => ({ status: 200, body: { data: { id: body.id, model: { ...body.model, variant: 'default' } } } }),
    'the session not inside data': (_m, _p, { body }) => ({ status: 200, body: { id: body.id, model: body.model } }),
    'no body': () => ({ status: 200, body: null }),
  };
  for (const [name, answer] of Object.entries(cases)) {
    const service = fakeService(answer);
    const result = await createOpencodeSessions({ service }).create({ id: 'ses_a', directory: '/Users/demo/app', model: 'p/m', variant: 'high' });
    assert.equal(result.ok, false, name);
    assert.equal(typeof result.error, 'string', name);
    assert.equal(service.requests.length, 1, `${name}: one request, never another`);
  }
});

test("the instructions are the session's entry, put with PUT and taken away with DELETE", async () => {
  assert.equal(INSTRUCTIONS_ENTRY, 'switchboard');
  const service = fakeService((method) => ({ status: method === 'PUT' ? 204 : 204, body: null }));
  const sessions = createOpencodeSessions({ service });
  assert.deepEqual(await sessions.setInstructions('ses_a', '/Users/demo/app', 'Use the tools.'), { ok: true });
  assert.deepEqual(await sessions.setInstructions('ses_a', '/Users/demo/app', null), { ok: true });
  assert.deepEqual(service.requests.map(({ method, path, directory, body }) => [method, path, directory, body]), [
    ['PUT', '/api/experimental/session/ses_a/instructions/entries/switchboard', '/Users/demo/app', { value: 'Use the tools.' }],
    ['DELETE', '/api/experimental/session/ses_a/instructions/entries/switchboard', '/Users/demo/app', undefined],
  ]);
});

test('instructions for a session that is not there fail; taking away ones that are not there does not', async () => {
  const sessions = createOpencodeSessions({ service: fakeService(() => ({ status: 404, body: null })) });
  assert.equal((await sessions.setInstructions('ses_a', '/Users/demo/app', 'text')).ok, false);
  assert.deepEqual(await sessions.setInstructions('ses_a', '/Users/demo/app', null), { ok: true });
  const down = createOpencodeSessions({ service: fakeService(() => ({ status: 0, body: null })) });
  assert.equal((await down.setInstructions('ses_a', '/Users/demo/app', null)).ok, false);
});

test('an id that is not an OpenCode one is never put in a path', async () => {
  const service = fakeService();
  const sessions = createOpencodeSessions({ service });
  for (const id of ['../x', 'ses_a/b', '', 'ses_a?x=1']) {
    assert.equal((await sessions.setInstructions(id, '/Users/demo/app', 'text')).ok, false, id);
    assert.equal((await sessions.create({ id, directory: '/Users/demo/app' })).ok, false, id);
  }
  assert.deepEqual(service.requests, []);
});

test('a model that is not "provider/model", or a value that is not a word, is a clear error and nothing is sent', async () => {
  const service = fakeService(echoed);
  const sessions = createOpencodeSessions({ service });
  for (const [model, variant] of [['gpt-4', undefined], ['/m', undefined], ['p/', undefined], [42, undefined], [{}, undefined], [['p/m'], undefined], ['p/m', 7], ['p/m', {}]]) {
    const result = await sessions.create({ id: 'ses_a', directory: '/Users/demo/app', model, variant });
    assert.deepEqual(result.ok, false, JSON.stringify([model, variant]));
    assert.match(result.error, /^The model must be "provider\/model"|^The effort must be a name/, JSON.stringify([model, variant]));
  }
  assert.deepEqual(service.requests, []);
});

// --- Models, states and stops (design 5c) ---
//
// A fake of the shared service with the shapes of OpenCode 2.4.1 and 2.4.3's API, as the trials ran them: `data`, the
// effort as `model.variant`, a list of models with `{ location, data }`, `/api/session/active` as
// `{ data: { <id>: { type: 'running' } } }` for the whole service (a session waiting for the user is in it too), a
// session's own route for any folder, pending permission requests and forms only for the folder asked (without one,
// the home folder's: none of the project's), `{ interrupted }` for an interrupt, 204 for a new model.

const FOLDER = '/Users/demo/app';
const modelInfo = (providerID, id, variants = [], more = {}) => ({
  id, modelID: id, providerID, name: id, capabilities: { tools: true }, variants: variants.map(variant => ({ id: variant })),
  time: { released: 0 }, cost: [], status: 'active', enabled: true, limit: { context: 128000, output: 8192 }, ...more,
});
const sessionInfo = (id, parentID, model) => ({
  id, ...(parentID && { parentID }), projectID: 'prj_demo', cost: 0, tokens: { input: 0, output: 0 },
  time: { created: 1, updated: 1 }, location: { directory: FOLDER }, ...(model && { model }),
});

/** The service: `world` holds what it knows, and changes as an OpenCode would. Each request is kept. */
function fakeOpencode(world = {}) {
  const state = {
    models: [modelInfo('fake', 'fake', ['low', 'medium', 'high']), modelInfo('fake', 'fake2', ['quick', 'deep'])],
    defaultModel: 'fake/fake', sessions: {}, active: new Set(), permissions: [], forms: [], automations: [],
    answers: {}, onInterrupt: () => {}, modelsFrom: 0, folder: FOLDER, ...world,
  };
  const requests = [];
  const answer = (status, body = null) => ({ status, body });
  const route = (method, path, directory, body) => {
    const url = new URL(path, 'http://service');
    const params = url.searchParams;
    const at = url.pathname;
    let match;
    if (method === 'GET' && at === '/api/model') {
      if (requests.filter(request => request.path.startsWith('/api/model?') || request.path === '/api/model').length <= state.modelsFrom) {
        return answer(200, { location: { directory }, data: state.models.slice(0, 1) }); // the list right after a start
      }
      return answer(200, { location: { directory }, data: state.models });
    }
    if (method === 'GET' && at === '/api/model/default') {
      const [providerID, id] = (state.defaultModel || '').split('/');
      return answer(200, { location: { directory }, data: state.models.find(m => m.providerID === providerID && m.id === id) ?? null });
    }
    if (method === 'GET' && at === '/api/session/active') {
      return answer(200, { data: Object.fromEntries([...state.active].map(id => [id, { type: 'running' }])) });
    }
    if ((match = /^\/api\/session\/(ses_\w+)$/.exec(at)) && method === 'GET') {
      return state.sessions[match[1]] ? answer(200, { data: state.sessions[match[1]] }) : answer(404, { _tag: 'SessionNotFoundError', sessionID: match[1] });
    }
    if ((match = /^\/api\/session\/(ses_\w+)\/model$/.exec(at)) && method === 'POST') {
      if (!state.sessions[match[1]]) return answer(404, { _tag: 'NotFoundError' });
      state.sessions[match[1]].model = body.model;
      return answer(204);
    }
    if ((match = /^\/api\/session\/(ses_\w+)\/interrupt$/.exec(at)) && method === 'POST') {
      const interrupted = state.active.delete(match[1]);
      state.onInterrupt(match[1], state);
      return answer(200, { interrupted });
    }
    if (method === 'GET' && at === '/api/permission/request') return answer(200, { location: { directory }, data: directory === state.folder ? state.permissions : [] });
    if (method === 'GET' && at === '/api/form') return answer(200, { location: { directory }, data: directory === state.folder ? state.forms : [] });
    if (method === 'GET' && at === '/api/experimental/automation') return answer(200, { data: state.automations });
    return answer(404, { _tag: 'NotFoundError' });
  };
  return {
    state, requests,
    async request(method, path, options = {}) {
      requests.push({ method, path, ...options });
      if (options.signal?.aborted) return answer(0);
      const given = state.answers[`${method} ${path.split('?')[0]}`];
      if (given) return typeof given === 'function' ? given(state, options) : given;
      return route(method, path, options.directory, options.body);
    },
  };
}

/** Time that passes at once: each wait moves the clock and resolves on the next turn. */
function fakeTimers() {
  const timers = { at: 0, now: () => timers.at, setTimeout: (fn, ms) => { timers.at += ms; setImmediate(fn); return {}; }, clearTimeout() {} };
  return timers;
}

const withFamily = (service, family) => {
  for (const [id, parentID] of family) service.state.sessions[id] = sessionInfo(id, parentID);
};

test('the models of a folder come with their efforts, from one request that names the folder; a disabled model is not one', async () => {
  const service = fakeOpencode({ models: [
    modelInfo('fake', 'fake', ['low', 'high']), modelInfo('openrouter', 'meta/llama-3'), modelInfo('fake', 'off', [], { enabled: false }),
  ] });
  const sessions = createOpencodeSessions({ service, timers: fakeTimers() });
  assert.deepEqual(await sessions.models(FOLDER), [
    { id: 'fake/fake', variants: ['low', 'high'] }, { id: 'openrouter/meta/llama-3', variants: [] },
  ]);
  assert.deepEqual(service.requests.map(({ method, path, directory }) => [method, path, directory]), [['GET', '/api/model', FOLDER]]);
  for (const failure of [{ status: 500, body: null }, { status: 0, body: null }, { status: 200, body: { data: 'x' } }, { status: 200, body: [] }]) {
    service.state.answers['GET /api/model'] = failure;
    assert.equal(await sessions.models(FOLDER), null, JSON.stringify(failure));
  }
});

test('model and effort: the model alone, the effort alone, both or neither; a model id may have more slashes', async () => {
  const service = fakeOpencode({ models: [modelInfo('fake', 'fake', ['low', 'high']), modelInfo('openrouter', 'meta/llama-3', ['max'])] });
  service.state.sessions.ses_old = sessionInfo('ses_old', null, { providerID: 'openrouter', id: 'meta/llama-3', variant: 'default' });
  const sessions = createOpencodeSessions({ service, timers: fakeTimers() });
  const choose = input => sessions.choose({ directory: FOLDER, ...input });
  assert.deepEqual(await choose({ id: 'ses_new', isNew: true, model: 'fake/fake' }), { ok: true, model: 'fake/fake', variant: undefined });
  assert.deepEqual(await choose({ id: 'ses_new', isNew: true, model: 'openrouter/meta/llama-3', variant: 'max' }),
    { ok: true, model: 'openrouter/meta/llama-3', variant: 'max' });
  // The effort alone: of the folder's model for a new session, and of the session's own for one that is resumed.
  assert.deepEqual(await choose({ id: 'ses_new', isNew: true, variant: 'high' }), { ok: true, model: 'fake/fake', variant: 'high' });
  assert.deepEqual(await choose({ id: 'ses_old', isNew: false, variant: 'max' }), { ok: true, model: 'openrouter/meta/llama-3', variant: 'max' });
  assert.deepEqual(await choose({ id: 'ses_new', isNew: true }), { ok: true, model: undefined, variant: undefined });
  assert.deepEqual(service.requests.filter(r => r.method !== 'GET'), [], 'nothing is created or changed');
  // Without a model to take the effort's from, it is not set.
  service.state.defaultModel = null;
  const alone = await choose({ id: 'ses_new', isNew: true, variant: 'high' });
  assert.equal(alone.ok, false);
  assert.equal(alone.refusal, undefined, 'no model of the user was wrong');
});

test('a wrong name is the design\'s sentence with at most 20 names, and nothing is created or changed', async () => {
  const many = Array.from({ length: 25 }, (_, i) => modelInfo('fake', `m${i}`, i === 0 ? ['low', 'high'] : []));
  const service = fakeOpencode({ models: many });
  const sessions = createOpencodeSessions({ service, timers: fakeTimers() });
  const names = many.slice(0, 20).map(m => `fake/${m.id}`).join(', ');
  assert.deepEqual(await sessions.choose({ id: 'ses_new', directory: FOLDER, isNew: true, model: 'fake/nope' }),
    { ok: false, error: 'the model is not in the list', refusal: `OpenCode has no model named "fake/nope" for this folder. Available: ${names}.` });
  assert.deepEqual(await sessions.choose({ id: 'ses_new', directory: FOLDER, isNew: true, model: 'fake/m0', variant: 'max' }),
    { ok: false, error: 'the effort is not in the list', refusal: 'The model "fake/m0" has no effort named "max". Available: low, high.' });
  assert.deepEqual(await sessions.choose({ id: 'ses_new', directory: FOLDER, isNew: true, model: 'fake/m1', variant: 'max' }),
    { ok: false, error: 'the effort is not in the list', refusal: 'The model "fake/m1" has no effort named "max". Available: none.' });
  assert.deepEqual(service.requests.filter(r => r.method !== 'GET'), []);
  // A name that is not one is said before any request.
  const before = service.requests.length;
  assert.equal((await sessions.choose({ id: 'ses_new', directory: FOLDER, isNew: true, model: 'gpt-4' })).refusal, 'The model must be "provider/model".');
  assert.equal(service.requests.length, before);
});

test('right after a start the list may be short: it is asked again for a limited time', async () => {
  const service = fakeOpencode({ modelsFrom: 2 }); // the first two lists have only fake/fake
  const timers = fakeTimers();
  const sessions = createOpencodeSessions({ service, timers });
  assert.deepEqual(await sessions.choose({ id: 'ses_new', directory: FOLDER, isNew: true, model: 'fake/fake2', variant: 'deep' }),
    { ok: true, model: 'fake/fake2', variant: 'deep' });
  assert.equal(service.requests.filter(r => r.path === '/api/model').length, 3);
  // Never there: the time given, and then the sentence.
  const never = fakeOpencode({ modelsFrom: Infinity });
  const clock = fakeTimers();
  const result = await createOpencodeSessions({ service: never, timers: clock }).choose({ id: 'ses_new', directory: FOLDER, isNew: true, model: 'fake/fake2', waitMs: 3000 });
  assert.match(result.refusal, /^OpenCode has no model named "fake\/fake2" for this folder\. Available: fake\/fake\.$/);
  assert.ok(clock.at >= 3000 && clock.at < 3500, `${clock.at} ms`);
  // A service that does not answer: not a refusal, the model is just not set.
  const down = fakeOpencode({ answers: { 'GET /api/model': { status: 503, body: null } } });
  const failed = await createOpencodeSessions({ service: down, timers: fakeTimers() }).choose({ id: 'ses_new', directory: FOLDER, isNew: true, model: 'fake/fake' });
  assert.deepEqual([failed.ok, failed.refusal], [false, undefined]);
});

test("a resumed session's model is set with one POST, and read back", async () => {
  const service = fakeOpencode();
  service.state.sessions.ses_old = sessionInfo('ses_old', null, { providerID: 'fake', id: 'fake', variant: 'default' });
  const sessions = createOpencodeSessions({ service, timers: fakeTimers() });
  assert.deepEqual(await sessions.setModel('ses_old', FOLDER, { model: 'fake/fake2', variant: 'deep' }), { ok: true });
  assert.deepEqual(service.requests.map(({ method, path, body }) => [method, path, body]), [
    ['POST', '/api/session/ses_old/model', { model: { providerID: 'fake', id: 'fake2', variant: 'deep' } }],
    ['GET', '/api/session/ses_old', undefined],
  ]);
  assert.deepEqual(await sessions.setModel('ses_old', FOLDER, { model: 'openrouter/meta/llama-3' }), { ok: true });
  assert.deepEqual(service.requests.at(-2).body, { model: { providerID: 'openrouter', id: 'meta/llama-3' } });
  // Not set as asked: OpenCode's answer, or what it then has.
  for (const [name, answers] of Object.entries({
    'another status': { 'POST /api/session/ses_old/model': { status: 400, body: null } },
    'no service': { 'POST /api/session/ses_old/model': { status: 0, body: null } },
    'another model afterwards': { 'GET /api/session/ses_old': { status: 200, body: { data: sessionInfo('ses_old', null, { providerID: 'fake', id: 'fake', variant: 'default' }) } } },
    'no answer to the reading': { 'GET /api/session/ses_old': { status: 0, body: null } },
  })) {
    const other = fakeOpencode({ answers });
    other.state.sessions.ses_old = sessionInfo('ses_old', null, { providerID: 'fake', id: 'fake' });
    assert.equal((await createOpencodeSessions({ service: other, timers: fakeTimers() }).setModel('ses_old', FOLDER, { model: 'fake/fake2', variant: 'deep' })).ok, false, name);
  }
  const untouched = fakeOpencode();
  for (const [id, choice] of [['../x', { model: 'p/m' }], ['ses_old', { model: 'gpt-4' }], ['ses_old', {}]]) {
    assert.equal((await createOpencodeSessions({ service: untouched, timers: fakeTimers() }).setModel(id, FOLDER, choice)).ok, false, JSON.stringify(choice));
  }
  assert.deepEqual(untouched.requests, []);
});

test("a session's state counts its subagents: their work, a permission or a question they wait for", async () => {
  const service = fakeOpencode();
  withFamily(service, [['ses_main', null], ['ses_child', 'ses_main'], ['ses_grand', 'ses_child'], ['ses_other', null]]);
  const sessions = createOpencodeSessions({ service, timers: fakeTimers() });
  const stateOf = () => sessions.state('ses_main', FOLDER);
  assert.equal(await stateOf(), 'idle');
  service.state.active.add('ses_other');
  service.state.permissions = [{ id: 'per_1', sessionID: 'ses_other', action: 'bash', resources: ['ls'] }];
  assert.equal(await stateOf(), 'idle', "another session's work and questions are not this one's");
  service.state.active.add('ses_grand');
  assert.equal(await stateOf(), 'working', 'a subagent of a subagent at work');
  service.state.permissions.push({ id: 'per_2', sessionID: 'ses_grand', action: 'edit', resources: ['a.js'] });
  assert.equal(await stateOf(), 'waiting', 'its permission');
  service.state.permissions = [];
  service.state.forms = [{ id: 'frm_1', sessionID: 'ses_child', title: 'Questions', metadata: { kind: 'question' }, fields: [] }];
  assert.equal(await stateOf(), 'waiting', 'its question');
  service.state.forms = [];
  service.state.active = new Set(['ses_main']);
  assert.equal(await stateOf(), 'working');
  // The folder is named where OpenCode takes one, and only there.
  const named = service.requests.filter(request => request.directory !== undefined).map(request => request.path.split('?')[0]);
  assert.deepEqual([...new Set(named)].sort(), ['/api/form', '/api/permission/request']);
  // OpenCode answers those two for the folder named, only: a subagent waiting there is not seen from another folder.
  service.state.active = new Set(['ses_grand']);
  service.state.permissions = [{ id: 'per_3', sessionID: 'ses_grand', action: 'shell', resources: ['ls'] }];
  assert.equal(await sessions.state('ses_main', FOLDER), 'waiting');
  assert.equal(await sessions.state('ses_main', '/Users/demo/elsewhere'), 'working', 'never idle: it is in the active list while it waits');
});

test('an API error is unknown, never idle', async () => {
  const failures = {
    'the active sessions': { 'GET /api/session/active': { status: 500, body: null } },
    'no answer': { 'GET /api/session/active': { status: 0, body: null } },
    'an answer that is not one': { 'GET /api/session/active': { status: 200, body: { data: [] } } },
    'the parent of a running session': { 'GET /api/session/ses_child': { status: 500, body: null } },
    "a parent's answer that is not one": { 'GET /api/session/ses_child': { status: 200, body: { data: { id: 'ses_other' } } } },
    'the permissions': { 'GET /api/permission/request': { status: 401, body: null } },
    'the questions': { 'GET /api/form': { status: 0, body: null } },
  };
  for (const [name, answers] of Object.entries(failures)) {
    const service = fakeOpencode({ answers });
    withFamily(service, [['ses_main', null], ['ses_child', 'ses_main']]);
    service.state.active.add('ses_child');
    assert.equal(await createOpencodeSessions({ service, timers: fakeTimers() }).state('ses_main', FOLDER), 'unknown', name);
  }
  assert.equal(await createOpencodeSessions({ service: fakeOpencode(), timers: fakeTimers() }).state('../x', FOLDER), 'unknown');
});

test('subagents are found from what runs, up their parents: a long history costs nothing, loops and long chains end', async () => {
  const service = fakeOpencode();
  // 250 subagents in the session's history, none of them running: idle, with three requests.
  withFamily(service, [['ses_main', null], ...Array.from({ length: 250 }, (_, i) => [`ses_old${i}`, 'ses_main'])]);
  const sessions = createOpencodeSessions({ service, timers: fakeTimers() });
  assert.equal(await sessions.state('ses_main', FOLDER), 'idle');
  assert.equal(service.requests.length, 3, 'the active list, the permissions, the questions');
  // One of them runs again, deep down: found by going up from it.
  withFamily(service, [['ses_a', 'ses_old7'], ['ses_b', 'ses_a']]);
  service.state.active = new Set(['ses_b', 'ses_elsewhere']);
  withFamily(service, [['ses_elsewhere', null]]);
  assert.equal(await sessions.state('ses_main', FOLDER), 'working');
  // Parents that go round without reaching the session, and one that is gone: not its.
  withFamily(service, [['ses_x', 'ses_y'], ['ses_y', 'ses_x']]);
  service.state.active = new Set(['ses_x', 'ses_gone']);
  assert.equal(await sessions.state('ses_main', FOLDER), 'idle');
  // A chain deeper than any OpenCode makes, or more sessions running than it could: it cannot be told.
  const chain = Array.from({ length: 30 }, (_, i) => [`ses_d${i}`, i ? `ses_d${i - 1}` : 'ses_main']);
  withFamily(service, chain);
  service.state.active = new Set(['ses_d29']);
  assert.equal(await sessions.state('ses_main', FOLDER), 'unknown');
  service.state.active = new Set(Array.from({ length: 201 }, (_, i) => `ses_r${i}`));
  assert.equal(await sessions.state('ses_main', FOLDER), 'unknown');
  assert.equal((await sessions.stop('ses_main', FOLDER)).stopped, false);
});

test('stop reaches every subagent: the deepest first, then the session, and checks that all are idle', async () => {
  const service = fakeOpencode();
  withFamily(service, [['ses_main', null], ['ses_child', 'ses_main'], ['ses_grand', 'ses_child'], ['ses_idle', 'ses_main'], ['ses_other', null]]);
  service.state.active = new Set(['ses_main', 'ses_child', 'ses_grand', 'ses_other']);
  service.state.automations = [
    { id: 'aut_1', sessionID: 'ses_main', status: 'active' }, { id: 'aut_2', sessionID: 'ses_grand', status: 'active' },
    { id: 'aut_3', sessionID: 'ses_main', status: 'paused' }, { id: 'aut_4', sessionID: 'ses_other', status: 'active' }, { id: 'aut_5', status: 'active' },
  ];
  const sessions = createOpencodeSessions({ service, timers: fakeTimers() });
  assert.deepEqual(await sessions.stop('ses_main', FOLDER), { stopped: true, automations: 2 });
  const interrupts = service.requests.filter(r => r.path.endsWith('/interrupt')).map(r => r.path.split('/')[3]);
  assert.deepEqual(interrupts, ['ses_grand', 'ses_child', 'ses_main']);
  assert.deepEqual([...service.state.active], ['ses_other'], 'another session goes on');
  // Nothing deleted, nothing but reading and interrupting.
  assert.deepEqual([...new Set(service.requests.map(r => `${r.method} ${r.path.split('?')[0].replace(/ses_\w+/, ':id')}`))].sort(), [
    'GET /api/experimental/automation', 'GET /api/session/:id', 'GET /api/session/active', 'POST /api/session/:id/interrupt',
  ]);
  assert.equal(service.requests.find(r => r.path.startsWith('/api/experimental/automation')).path, `/api/experimental/automation?directory=${encodeURIComponent(FOLDER)}`);
});

test('stop checks again after a subagent wakes its session, and a limited number of times', async () => {
  // The child's end wakes its parent once: the parent is interrupted again.
  const service = fakeOpencode();
  withFamily(service, [['ses_main', null], ['ses_child', 'ses_main']]);
  service.state.active = new Set(['ses_child']);
  let woken = 0;
  service.state.onInterrupt = (id, state) => { if (id === 'ses_child' && !woken++) state.active.add('ses_main'); };
  const sessions = createOpencodeSessions({ service, timers: fakeTimers() });
  assert.deepEqual(await sessions.stop('ses_main', FOLDER), { stopped: true, automations: 0 });
  assert.deepEqual(service.requests.filter(r => r.path.endsWith('/interrupt')).map(r => r.path.split('/')[3]), ['ses_child', 'ses_main']);
  // It wakes after a quiet moment: one more check sees it.
  const late = fakeOpencode();
  withFamily(late, [['ses_main', null], ['ses_child', 'ses_main']]);
  late.state.active = new Set(['ses_child']);
  let checks = 0;
  late.state.answers['GET /api/session/active'] = (state) => {
    checks += 1;
    if (checks === 3) state.active.add('ses_main'); // after the child's interrupt and a first quiet check
    return { status: 200, body: { data: Object.fromEntries([...state.active].map(id => [id, { type: 'running' }])) } };
  };
  assert.deepEqual(await createOpencodeSessions({ service: late, timers: fakeTimers() }).stop('ses_main', FOLDER), { stopped: true, automations: 0 });
  assert.deepEqual(late.requests.filter(r => r.path.endsWith('/interrupt')).map(r => r.path.split('/')[3]), ['ses_child', 'ses_main']);
  // Always busy again: after its rounds, it says it could not confirm.
  const stubborn = fakeOpencode({ onInterrupt: (id, state) => state.active.add(id) });
  withFamily(stubborn, [['ses_main', null]]);
  stubborn.state.active.add('ses_main');
  const timers = fakeTimers();
  assert.deepEqual(await createOpencodeSessions({ service: stubborn, timers }).stop('ses_main', FOLDER), { stopped: false, automations: 0 });
  const tries = stubborn.requests.filter(r => r.path.endsWith('/interrupt')).length;
  assert.ok(tries >= 2 && tries <= 10, `${tries} interrupts`);
  assert.ok(timers.at < 30_000, `${timers.at} ms`);
});

test('stop says when it cannot confirm, and counts the automations only when it could read them', async () => {
  const cases = {
    'the active sessions cannot be read': [{ 'GET /api/session/active': { status: 500, body: null } }, 'not checked'],
    "a running session's parent cannot be read": [{ 'GET /api/session/ses_kid': { status: 0, body: null } }, 'not checked'],
    'an interrupt fails': [{ 'POST /api/session/ses_main/interrupt': { status: 500, body: null } }, 0],
  };
  for (const [name, [answers, automations]] of Object.entries(cases)) {
    const service = fakeOpencode({ answers });
    withFamily(service, [['ses_main', null], ['ses_kid', 'ses_main']]);
    service.state.active = new Set(['ses_main', 'ses_kid']);
    assert.deepEqual(await createOpencodeSessions({ service, timers: fakeTimers() }).stop('ses_main', FOLDER), { stopped: false, automations }, name);
  }
  // A session that is gone by then is not running.
  const gone = fakeOpencode({ answers: { 'POST /api/session/ses_main/interrupt': { status: 404, body: null } } });
  gone.state.answers['GET /api/session/active'] = () => ({ status: 200, body: { data: gone.requests.some(r => r.method === 'POST') ? {} : { ses_main: { type: 'running' } } } });
  assert.equal((await createOpencodeSessions({ service: gone, timers: fakeTimers() }).stop('ses_main', FOLDER)).stopped, true);
  for (const failure of [{ status: 403, body: null }, { status: 0, body: null }, { status: 200, body: { data: null } }]) {
    const service = fakeOpencode({ answers: { 'GET /api/experimental/automation': failure } });
    assert.deepEqual(await createOpencodeSessions({ service, timers: fakeTimers() }).stop('ses_main', FOLDER), { stopped: true, automations: 'not checked' });
  }
  const idle = fakeOpencode();
  assert.deepEqual(await createOpencodeSessions({ service: idle, timers: fakeTimers() }).stop('ses_main', FOLDER), { stopped: true, automations: 0 });
  assert.equal(idle.requests.filter(r => r.method === 'POST').length, 0, 'an idle session is not interrupted');
});

test('stop never stops a session that Switchboard started, nor what it started', async () => {
  const service = fakeOpencode();
  withFamily(service, [['ses_main', null], ['ses_child', 'ses_main'], ['ses_started', 'ses_main'], ['ses_under', 'ses_started']]);
  service.state.active = new Set(['ses_main', 'ses_child', 'ses_started', 'ses_under']);
  const sessions = createOpencodeSessions({ service, timers: fakeTimers() });
  assert.deepEqual(await sessions.stop('ses_main', FOLDER, { spare: id => id === 'ses_started' }), { stopped: true, automations: 0 });
  assert.deepEqual([...service.state.active].sort(), ['ses_started', 'ses_under']);
});

test('stop ends at once when it is told to, and asks nothing more', async () => {
  const service = fakeOpencode();
  withFamily(service, [['ses_main', null]]);
  service.state.active.add('ses_main');
  service.state.onInterrupt = (id, state) => state.active.add(id); // it never stops
  const controller = new AbortController();
  service.state.answers['POST /api/session/ses_main/interrupt'] = (state, { signal }) => {
    assert.equal(signal, controller.signal, 'every request has the signal');
    controller.abort();
    return { status: 200, body: { interrupted: true } };
  };
  const timers = fakeTimers();
  assert.deepEqual(await createOpencodeSessions({ service, timers }).stop('ses_main', FOLDER, { signal: controller.signal }), { stopped: false, automations: 'not checked' });
  assert.equal(service.requests.at(-1).path, '/api/session/ses_main/interrupt', 'nothing after it');
  assert.equal(timers.at, 0, 'no wait once it was told to end');
});

test("a wrong model's sentence names the provider asked for first, then the user's other providers, then OpenCode's own models", async () => {
  const free = Array.from({ length: 11 }, (_, i) => modelInfo('opencode', `free-${i}`));
  const own = Array.from({ length: 12 }, (_, i) => modelInfo('acme', `m${i}`));
  const other = [modelInfo('fake', 'fake'), modelInfo('fake', 'fake2')];
  const service = fakeOpencode({ models: [...free, ...other, ...own] });
  const result = await createOpencodeSessions({ service, timers: fakeTimers() }).choose({ id: 'ses_new', directory: FOLDER, isNew: true, model: 'acme/nope', waitMs: 0 });
  const names = [...own.map(m => `acme/${m.id}`), 'fake/fake', 'fake/fake2', ...free.map(m => `opencode/${m.id}`)].slice(0, 20);
  assert.equal(result.refusal, `OpenCode has no model named "acme/nope" for this folder. Available: ${names.join(', ')}.`);
});

// --- The wake line of a squad's message (design 8, parity report 6.3) ---

test('a wake is a message sent with its own id, to the session\'s route, which names no folder', async () => {
  const service = fakeService(() => ({ status: 200, body: { data: { id: 'msg_a', type: 'user', payload: { text: 'Wake' }, delivery: 'steer' } } }));
  const sessions = createOpencodeSessions({ service });
  assert.equal(await sessions.prompt('ses_a', '/Users/demo/app', 'Wake', 'msg_a'), 'sent');
  assert.deepEqual(service.requests, [{ method: 'POST', path: '/api/session/ses_a/prompt', body: { id: 'msg_a', text: 'Wake' } }]);
});

test('a wake that the service refuses failed; one whose answer did not come, or was an error of the service, is unknown', async () => {
  for (const [status, expected] of [[204, 'sent'], [400, 'failed'], [404, 'failed'], [409, 'failed'], [0, 'unknown'], [500, 'unknown'], [503, 'unknown']]) {
    const sessions = createOpencodeSessions({ service: fakeService(() => ({ status, body: null })) });
    assert.equal(await sessions.prompt('ses_a', '/Users/demo/app', 'Wake', 'msg_a'), expected, String(status));
  }
});

test('a wake is looked for in the inbox, then among the messages: found, missing, or unknown when the service cannot say', async () => {
  const look = async (inbox, message) => {
    const service = fakeService((method, path) => (path.endsWith('/inbox') ? inbox : message));
    const result = await createOpencodeSessions({ service }).findPrompt('ses_a', '/Users/demo/app', 'msg_a');
    return [result, service.requests.map(request => `${request.method} ${request.path}`)];
  };
  const inbox = items => ({ status: 200, body: { data: items } });
  const both = ['GET /api/session/ses_a/inbox', 'GET /api/session/ses_a/message/msg_a'];
  assert.deepEqual(await look(inbox([{ id: 'msg_b' }, { id: 'msg_a' }]), null), ['found', both.slice(0, 1)], 'still waiting to be read');
  assert.deepEqual(await look(inbox([]), { status: 200, body: { data: { id: 'msg_a' } } }), ['found', both], 'delivered');
  assert.deepEqual(await look(inbox([{ id: 'msg_b' }]), { status: 404, body: null }), ['missing', both]);
  for (const [inboxAnswer, messageAnswer] of [
    [{ status: 0, body: null }, { status: 404, body: null }],
    [{ status: 404, body: null }, { status: 404, body: null }],
    [{ status: 200, body: { data: 'x' } }, { status: 404, body: null }],
    [inbox([]), { status: 0, body: null }],
    [inbox([]), { status: 500, body: null }],
  ]) {
    assert.equal((await look(inboxAnswer, messageAnswer))[0], 'unknown', JSON.stringify([inboxAnswer, messageAnswer]));
  }
});

test('an id that is not OpenCode\'s is never put in a path or a request', async () => {
  const service = fakeService();
  const sessions = createOpencodeSessions({ service });
  for (const [id, messageId] of [['../x', 'msg_a'], ['ses_a', '../x'], ['ses_a', 'msg_a/b'], ['ses_a', ''], ['ses_a', 'ses_b']]) {
    assert.equal(await sessions.prompt(id, '/Users/demo/app', 'Wake', messageId), 'failed', `${id} ${messageId}`);
    assert.equal(await sessions.findPrompt(id, '/Users/demo/app', messageId), 'unknown', `${id} ${messageId}`);
  }
  assert.deepEqual(service.requests, []);
});

test("a wake's id has OpenCode's own form, so that it comes after the session's messages so far", () => {
  const ids = [newMessageId(1_796_215_992_109), newMessageId(1_796_215_992_109), newMessageId(1_796_215_992_110)];
  for (const id of ids) assert.match(id, /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  // OpenCode's: the time times 4096 plus a count within the millisecond, its last 48 bits, in hexadecimal.
  assert.equal(ids[0].slice(4, 16), ((1_796_215_992_109n * 4096n + 1n) % (1n << 48n)).toString(16).padStart(12, '0'));
  assert.deepEqual([...ids].sort(), ids, 'in the order they were made');
  assert.equal(new Set(ids).size, 3);
});
