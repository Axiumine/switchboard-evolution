// What Switchboard asks OpenCode's service about a session (opencode-sessions.js):
// it creates a new one in one request, and puts or takes away its instructions.
// The service is a fake that records each request.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createOpencodeSessions, INSTRUCTIONS_ENTRY } = require('../opencode-sessions');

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
