const { test } = require('node:test');
const assert = require('node:assert/strict');

const sessionConfig = require('../public/session-config');
const { createSessionLauncher } = require('../remote-launch');

/** A launcher over a recorded openTerminal and a small session cache. */
function setup({ active = new Map(), openResult = { ok: true } } = {}) {
  const opened = [];
  const launched = [];
  const launcher = createSessionLauncher({
    openTerminal: async (...args) => { opened.push(args); return openResult; },
    effectiveSettings: () => ({ permissionMode: 'acceptEdits', model: 'opus', mcpEmulation: true, unrelated: 'x' }),
    sessionConfig,
    getCachedSession: (id) => ({
      'claude-1': { sessionId: 'claude-1', projectPath: '/p/app', runtime: 'claude' },
      'codex-1': { sessionId: 'codex-1', projectPath: '/p/api', runtime: 'codex' },
    })[id] || null,
    activeSessions: active,
    onLaunched: (id) => launched.push(id),
  });
  return { launcher, opened, launched };
}

test('a new session gets a fresh id, the folder defaults and its project', async () => {
  const { launcher, opened, launched } = setup();
  const result = await launcher.launch({ mode: 'new', projectPath: '/p/app', projectId: 'proj', trackId: 'track', runtime: 'claude', initialPrompt: 'Fix the login' });
  assert.match(result.sessionId, /^[0-9a-f-]{36}$/);
  const [id, path, isNew, options] = opened[0];
  assert.equal(id, result.sessionId);
  assert.equal(path, '/p/app');
  assert.equal(isNew, true);
  assert.equal(options.runtime, 'claude');
  assert.equal(options.permissionMode, 'acceptEdits');
  assert.equal(options.model, 'opus');
  assert.equal(options.unrelated, undefined, 'only options a CLI reads');
  assert.equal(options.initialPrompt, 'Fix the login');
  assert.deepEqual([options.projectId, options.trackId], ['proj', 'track']);
  assert.equal(options.mcpEmulation, false, 'no IDE diff waiting on the desktop');
  assert.equal(options.unattended, true, 'no question about trusting folders waiting on the desktop');
  assert.deepEqual(launched, [result.sessionId]);
});

test('a plain terminal can be started too', async () => {
  const { launcher, opened } = setup();
  await launcher.launch({ mode: 'new', projectPath: '/p/app', runtime: 'terminal' });
  assert.deepEqual(opened[0][3], { type: 'terminal' });
});

test('resume keeps the id and the CLI that wrote the session', async () => {
  const { launcher, opened } = setup();
  assert.deepEqual(await launcher.launch({ mode: 'resume', sessionId: 'codex-1' }), { sessionId: 'codex-1' });
  const [id, path, isNew, options] = opened[0];
  assert.deepEqual([id, path, isNew, options.runtime], ['codex-1', '/p/api', false, 'codex']);
});

test('resuming a session that is already running only says so', async () => {
  const active = new Map([['temp', { realSessionId: 'claude-1', exited: false }]]);
  const { launcher, opened } = setup({ active });
  assert.deepEqual(await launcher.launch({ mode: 'resume', sessionId: 'claude-1' }), { sessionId: 'claude-1', alreadyRunning: true });
  assert.equal(opened.length, 0);
});

test('fork starts a new id from the source, on the source CLI', async () => {
  const { launcher, opened } = setup();
  const result = await launcher.launch({ mode: 'fork', sessionId: 'codex-1' });
  const [id, path, isNew, options] = opened[0];
  assert.notEqual(id, 'codex-1');
  assert.equal(id, result.sessionId);
  assert.deepEqual([path, isNew, options.forkFrom, options.runtime], ['/p/api', true, 'codex-1', 'codex']);
});

test('errors come back as errors', async () => {
  const { launcher } = setup({ openResult: { ok: false, error: 'Session is archived. Unarchive it before resuming.' } });
  assert.deepEqual(await launcher.launch({ mode: 'resume', sessionId: 'claude-1' }), { error: 'Session is archived. Unarchive it before resuming.' });
  assert.deepEqual(await launcher.launch({ mode: 'resume', sessionId: 'missing' }), { error: 'Session not found' });
  assert.deepEqual(await launcher.launch({ mode: 'new' }), { error: 'A new session needs a folder' });
  assert.deepEqual(await launcher.launch({ mode: 'other' }), { error: 'Unknown launch mode: other' });
});

test('a session started on a plan item or by a schedule says so, as from the window', async () => {
  const { launcher, opened } = setup();
  await launcher.launch({ mode: 'new', projectPath: '/p/app', projectId: 'proj', initialPrompt: 'Work on Phase 2', planItem: { file: 'plan', itemText: 'Phase 2: API' } });
  assert.deepEqual(opened[0][3].planItem, { file: 'plan', itemText: 'Phase 2: API' });
  await launcher.launch({ mode: 'new', projectPath: '/p/app', initialPrompt: 'Nightly check', scheduleId: 'sched-1' });
  assert.equal(opened[1][3].scheduleId, 'sched-1');
  await launcher.launch({ mode: 'new', projectPath: '/p/app', planItem: { file: 'plan', itemText: 'x' } });
  assert.equal(opened[2][3].planItem, undefined, 'a plan item belongs to a project');
});

test('running a schedule now starts it as the window does, with its own options', async () => {
  const opened = [];
  const launcher = createSessionLauncher({
    openTerminal: async (...args) => { opened.push(args); return { ok: true }; },
    effectiveSettings: () => ({ permissionMode: 'acceptEdits', model: 'opus' }),
    sessionConfig,
    getCachedSession: () => null,
    activeSessions: new Map(),
    onLaunched: () => {},
    resolveScheduleLaunch: (id) => (id === 'nightly'
      ? { schedule: { id: 'nightly', prompt: 'Check the build', sessionConfig: { claude: { model: 'sonnet' } } }, target: { projectPath: '/p/app', projectId: 'proj', trackId: 't1' }, runtime: 'claude' }
      : { error: 'Schedule not found' }),
  });
  const result = await launcher.runSchedule('nightly');
  assert.match(result.sessionId, /^[0-9a-f-]{36}$/);
  const [, path, isNew, options] = opened[0];
  assert.deepEqual([path, isNew], ['/p/app', true]);
  assert.equal(options.model, 'sonnet', "the schedule's own choice wins");
  assert.equal(options.permissionMode, 'acceptEdits');
  assert.deepEqual([options.initialPrompt, options.scheduleId, options.projectId, options.trackId], ['Check the build', 'nightly', 'proj', 't1']);
  assert.deepEqual(await launcher.runSchedule('missing'), { error: 'Schedule not found' });
});

test('a trusted caller sets the launch, a phone cannot', async () => {
  const { launcher, opened } = setup();
  await launcher.launch({ mode: 'new', projectPath: '/p/app', options: { launch: { launchedBy: 'x' } } });
  assert.equal(opened[0][3].launch, undefined);
  await launcher.launch({ mode: 'new', projectPath: '/p/app' }, { launch: { launchedBy: 'p1' } });
  assert.equal(opened[1][3].launch.launchedBy, 'p1');
});

test('a launch in the options of a spec is dropped in every mode, without changing the caller\'s object', async () => {
  const { launcher, opened } = setup();
  for (const spec of [
    { mode: 'new', projectPath: '/p/app', options: { model: 'opus', launch: { launchedBy: 'x' } } },
    { mode: 'resume', sessionId: 'claude-1', options: { model: 'opus', launch: { launchedBy: 'x' } } },
    { mode: 'fork', sessionId: 'claude-1', options: { model: 'opus', launch: { launchedBy: 'x' } } },
  ]) {
    const before = JSON.stringify(spec);
    await launcher.launch(spec);
    assert.equal(JSON.stringify(spec), before, `${spec.mode}: the caller's spec is left as it was`);
    assert.deepEqual(spec.options.launch, { launchedBy: 'x' });
  }
  assert.equal(opened.length, 3);
  for (const call of opened) {
    assert.equal(Object.hasOwn(call[3], 'launch'), false);
    assert.equal(call[3].model, 'opus', 'the other options stay');
  }
});

test('a trusted launch wins over one smuggled in the options, and reaches a fork', async () => {
  const { launcher, opened } = setup();
  await launcher.launch({ mode: 'fork', sessionId: 'claude-1', options: { launch: { launchedBy: 'evil' } } }, { launch: { launchedBy: 'p1', squadId: 's', squadName: 'n' } });
  assert.deepEqual(opened[0][3].launch, { launchedBy: 'p1', squadId: 's', squadName: 'n' });
  assert.equal(opened[0][2], true);
});

test('without a trusted launch the options carry none', async () => {
  const { launcher, opened } = setup();
  await launcher.launch({ mode: 'new', projectPath: '/p/app' });
  await launcher.launch({ mode: 'new', projectPath: '/p/app' }, {});
  await launcher.launch({ mode: 'new', projectPath: '/p/app' }, null);
  for (const call of opened) assert.equal(Object.hasOwn(call[3], 'launch'), false);
});

test('a plain terminal gets no launch', async () => {
  const { launcher, opened } = setup();
  await launcher.launch({ mode: 'new', projectPath: '/p/app', runtime: 'terminal' }, { launch: { launchedBy: 'p1' } });
  assert.deepEqual(opened[0][3], { type: 'terminal' });
});

test('a fork started from the phone is told its final id, and the CLI is started with that id', async () => {
  const claude = require('../harnesses/claude');
  const { launcher, opened } = setup();
  const result = await launcher.launch({ mode: 'fork', sessionId: 'claude-1' });
  const [id, , isNew, options] = opened[0];
  assert.match(result.sessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 'a new, valid UUID');
  assert.notEqual(result.sessionId, 'claude-1');
  assert.equal(result.sessionId, id, 'the reply is the id the session runs under');
  const args = claude.buildLaunchArgs({ sessionId: id, isNew, options });
  assert.deepEqual(args.slice(args.indexOf('--resume'), args.indexOf('--resume') + 5), ['--resume', 'claude-1', '--fork-session', '--session-id', result.sessionId]);
});

test('a launch that another one was faster than says which session is open, under the id it has now', async () => {
  // What open-terminal answers when it reattaches. The session opened meanwhile, so it was not running before.
  const launchWhile = async (opens, before = []) => {
    const active = new Map(before);
    const launched = [];
    const launcher = createSessionLauncher({
      openTerminal: async () => {
        for (const [key, session] of opens) active.set(key, session);
        return { ok: true, reattached: true, mcpActive: false, ideLost: false };
      },
      effectiveSettings: () => ({}), sessionConfig, activeSessions: active,
      getCachedSession: id => ({ sessionId: id, projectPath: '/p/app', runtime: 'claude' }),
      onLaunched: id => launched.push(id),
    });
    return [await launcher.launch({ mode: 'resume', sessionId: 'one' }), launched];
  };
  const answer = id => [{ sessionId: id, alreadyRunning: true }, [id]];
  assert.deepEqual(await launchWhile([['one', { launchedAs: 'one' }]]), answer('one'));
  assert.deepEqual(await launchWhile([['key', { realSessionId: 'one' }]]), answer('key'));
  // Its id changed before this launch was over. Another one left that id long ago.
  assert.deepEqual(await launchWhile([['two', { launchedAs: 'one', realSessionId: 'two' }]],
    [['older', { launchedAs: 'one', realSessionId: 'older' }]]), answer('two'));
  // It has ended since: there is only the id that was asked for.
  assert.deepEqual(await launchWhile([['two', { launchedAs: 'one', exited: true }]]), answer('one'));
});

test('a start that Codex asks the user about says so, and only that one', async () => {
  for (const [openResult, expected] of [
    [{ ok: true, reattached: false, mcpActive: false, codexRestricted: true }, { codexRestricted: true }],
    [{ ok: true, reattached: false, mcpActive: false }, {}],
    [{ ok: true, codexRestricted: false }, {}],
  ]) {
    const { launcher } = setup({ openResult });
    const { sessionId, ...rest } = await launcher.launch({ mode: 'new', projectPath: '/p/app', runtime: 'codex' }, { launch: { launchedBy: 'p1' } });
    assert.match(sessionId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(rest, expected);
  }
});
