// The end of a session's process is only that session's. Its ids may be another
// session's by then: one opened again under the id that a /branch left, or
// started again before the exit of the old process arrived.
// The app is the one of session-tools.test.js, with all its real parts: the
// code cut from main.js, session-transitions.js, the IDE servers, the server for
// the tools and the database.
const { test: plainTest } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const toolsTest = fs.readFileSync(path.join(__dirname, 'session-tools.test.js'), 'utf8');
const setup = toolsTest.slice(toolsTest.indexOf('const DESKTOP = '), toolsTest.indexOf('// --- Who gets the tools ---'));
assert.ok(setup.includes('function createWorld(') && setup.includes('function inApp('), 'session-tools.test.js has its app');
const { inApp } = new Function('plainTest', 'assert', 'spawnSync', 'fs', 'os', 'path', 'require', '__dirname', `${setup}; return { inApp };`)(
  plainTest, assert, spawnSync, fs, os, path, require, __dirname,
);

/** What the tests look at. Like them, it runs under Electron and uses only `world`, `assert` and Node. */
function createChecks(world) {
  const { fs, path, plain } = world;
  const checks = {
    /** The events on these channels, as [channel, ...args]. */
    events: (app, channels) => plain(app.events.filter(([channel]) => channels.includes(channel)).map(([channel, args]) => [channel, ...args])),
    /** The arguments of every exit event, with null for a missing signal. */
    exits: app => checks.events(app, ['process-exited']).map(([, ...args]) => args),
    lockOf: session => `${session.mcpServer.port}.lock`,

    /** Open a session, with an IDE server if it is Claude's: { id, session, pty, cli, ide, tools }. */
    async open(app, id, options) {
      const cli = await app.cli(id, options);
      const session = app.sessionOf(id);
      return { id, session, pty: session.pty, cli, ide: session.mcpServer, tools: session.tools };
    },

    /** A session that was opened again still has everything. Returns nothing until its own exit. */
    async isOpen(app, { id, session, cli, ide }, label) {
      assert.equal(app.sessionOf(id) === session && !session.exited, true, `${label}: it is in the list`);
      assert.deepEqual(checks.exits(app).filter(([exited]) => exited === id), [], `${label}: no exit was sent for it`);
      if (session.runtime === 'claude') {
        assert.equal(session.mcpServer === ide && world.locks().includes(checks.lockOf(session)), true, `${label}: its lock file is there`);
        assert.equal(await world.knock(ide.port), 'open', `${label}: its IDE server runs`);
      }
      if (session.tools) {
        assert.equal(world.hashOf(id), session.tools.tokenHash, label);
        if (session.runtime === 'claude') assert.ok(world.files().includes(`${session.tools.launchId}.json`), `${label}: its file is there`);
        assert.deepEqual((await world.use(cli, 'list_projects')).map(project => project.id), ['p1'], `${label}: its tools answer`);
        const [own] = await world.use(cli, 'list_sessions');
        assert.deepEqual([own.sessionId, ['exited', 'closed'].includes(own.state)], [id, false], label);
      }
    },

    /** A process is over, and everything of its own went with it, whoever has its id. */
    async isOver(app, { session, ide, tools }, label) {
      assert.equal(session.exited, true, label);
      assert.equal([...app.activeSessions.values()].includes(session), false, `${label}: it left the list`);
      if (ide) {
        assert.equal(world.locks().includes(`${ide.port}.lock`), false, `${label}: its lock file is gone`);
        assert.equal(await world.knock(ide.port), 'ECONNREFUSED', `${label}: its IDE server is closed`);
      }
      if (tools?.launchId) assert.equal(world.files().includes(`${tools.launchId}.json`), false, label);
    },

    /** A process ends, and the app hears of it. */
    async end(app, { session, pty }) {
      if (pty.address) await app.endTerminal(pty.address);
      else pty.exit({ exitCode: 0, signal: 1 });
      await world.until(() => session.exited, 'the exit arrives');
    },

    /** A session that was opened again ends too: once, with nothing left. */
    async endsOnce(app, opened, label) {
      app.events.length = 0;
      assert.deepEqual(plain(app.handlers['stop-session'](null, opened.id)), { ok: true }, `${label}: it can be stopped`);
      if (!opened.pty.address) await checks.end(app, opened);
      await world.until(() => opened.session.exited, 'the exit arrives');
      assert.deepEqual(checks.exits(app), [[opened.id, 0, 1, true]], label);
      await checks.isOver(app, opened, label);
      assert.equal(app.activeSessions.has(opened.id), false, label);
      assert.equal(world.hashOf(opened.id), null, label);
    },

    /** Nothing is left of any session. */
    nothingLeft(app, label) {
      assert.deepEqual([[...app.activeSessions.keys()], world.files(), world.hashes(), world.locks()], [[], [], 0, []], label);
      assert.deepEqual(app.errors, [], label);
      world.terminals.length = 0;
    },

    /** Codex records its session, with the tag of its launch: its real id is known. */
    detectCodex(app, id, realId) {
      const file = path.join(world.at(`rollout-2025-01-01T00-00-00-${realId}.jsonl`));
      const payload = { id: realId, originator: app.sessionOf(id).pendingLaunch.tag, cwd: world.folders.app, timestamp: new Date().toISOString() };
      fs.writeFileSync(file, `${JSON.stringify({ type: 'session_meta', payload })}\n`);
      app.context.resolvePendingLaunches([file], 'codex');
      assert.equal(app.activeSessions.has(realId) && !app.activeSessions.has(id), true, `${id} → ${realId}`);
      return realId;
    },

    /** OpenCode records its session, under the id it was started on. Its database is the only fake part. */
    detectOpencode(app, id) {
      const { tag } = app.sessionOf(id).pendingLaunch;
      const { getHarness } = app.context;
      app.context.getHarness = harnessId => ({ ...getHarness(harnessId), ...(harnessId === 'opencode' && { readLaunchSignals: sessionId => ({ sessionId }) }) });
      app.context.resolvePendingLaunches([tag], 'opencode');
      app.context.getHarness = getHarness;
      assert.equal(app.activeSessions.has(tag) && !app.activeSessions.has(id), true, `${id} → ${tag}`);
      return tag;
    },
  };
  return checks;
}

const inExitApp = (name, scenario) => inApp(name, `(world) => (${scenario})(world, (${createChecks})(world))`);

/** The same scenario with each engine: ENGINE in its code is the engine's name. */
function withEachEngine(name, scenario) {
  for (const engine of ['inside', 'hc']) inExitApp(`${name} (${engine})`, String(scenario).replaceAll('ENGINE', engine));
}

// --- A session opened again under an id that a running one left ---

withEachEngine('/branch or an accepted plan, the original opened again, and then the first one ends', async (world, checks) => {
  const engine = 'ENGINE';
  for (const how of ['branch', 'acceptPlan']) {
    for (const restart of engine === 'hc' ? [false, true] : [false]) {
      const label = `${how}${restart ? ', after a restart' : ''}`;
      const id = `one-${how}-${restart}`;
      let app = await world.start({ engine });
      let first = await checks.open(app, id);
      if (restart) {
        await app.quit();
        app = await world.start({ engine });
        first = { ...first, session: app.sessionOf(id), pty: app.ptyOf(id), ide: null };
      }
      app.changeId(id, `${id}-next`, world[how]);
      world.index(id);
      const again = await checks.open(app, id, { isNew: false });
      app.events.length = 0;

      await checks.end(app, first);
      assert.deepEqual(checks.exits(app).map(([exited]) => exited), [`${id}-next`], `${label}: only its own id`);
      await checks.isOver(app, first, label);
      await checks.isOpen(app, again, label);
      assert.deepEqual([[...app.activeSessions.keys()], world.hashes(), world.locks().length], [[id], 1, 1], label);
      await checks.endsOnce(app, again, label);
      checks.nothingLeft(app, label);
      await app.crash();
    }
  }
});

withEachEngine('the same when the one opened again ends first', async (world, checks) => {
  const app = await world.start({ engine: 'ENGINE' });
  const first = await checks.open(app, 'one');
  app.changeId('one', 'two');
  world.index('one');
  const again = await checks.open(app, 'one', { isNew: false });
  await checks.endsOnce(app, again, 'the original');
  await checks.isOpen(app, { ...first, id: 'two' }, 'the branch');
  await checks.endsOnce(app, { ...first, id: 'two' }, 'the branch');
  checks.nothingLeft(app, 'both ended');
});

withEachEngine('Codex and OpenCode: the first id used again after the real one is known, and then the first one ends', async (world, checks) => {
  const app = await world.start({ engine: 'ENGINE' });
  for (const runtime of ['codex', 'opencode']) {
    const first = await checks.open(app, `temporary-${runtime}`, { runtime });
    const realId = runtime === 'codex'
      ? checks.detectCodex(app, first.id, '01234567-89ab-4def-8123-456789abcdef')
      : checks.detectOpencode(app, first.id);
    // There is no transcript under that id, so it starts as a new session.
    const again = await checks.open(app, first.id, { runtime, isNew: false });
    app.events.length = 0;
    await checks.end(app, first);
    assert.deepEqual(checks.exits(app).map(([exited]) => exited), [realId], runtime);
    await checks.isOver(app, first, runtime);
    await checks.isOpen(app, again, runtime);
    await checks.endsOnce(app, again, runtime);
    checks.nothingLeft(app, runtime);
  }
});

inExitApp("an older build's fork that found its id, its first id used again, and then the fork ends", async (world, checks) => {
  const { folders, terminals } = world;
  terminals.push({ address: 'old', state: 'live', cwd: folders.app, labels: {
    app: 'switchboard', kind: 'cli', runtime: 'claude', projectPath: folders.app, sid: 'waiting', forkFrom: 'source', pendingSpawnedAt: '1000',
  } });
  const app = await world.start({ engine: 'hc' });
  const first = { session: app.sessionOf('waiting'), pty: app.ptyOf('waiting') };
  app.look(world.branch('found', 'source'));
  assert.equal(app.sessionOf('found'), first.session);
  const again = await checks.open(app, 'waiting');
  app.events.length = 0;
  await checks.end(app, first);
  assert.deepEqual(checks.exits(app).map(([id]) => id), ['found']);
  await checks.isOver(app, first, 'the fork');
  await checks.isOpen(app, again, 'the new one');
  await checks.endsOnce(app, again, 'the new one');
  checks.nothingLeft(app, 'both ended');
});

// --- A session started again before the exit of its old process ---

inExitApp('the last window closes, the same session starts again, and then the old exit arrives', async (world, checks) => {
  const app = await world.start();
  const cases = {
    claude: ['claude', id => id],
    'claude, after /branch': ['claude', (id) => { app.changeId(id, `${id}-next`); return `${id}-next`; }],
    codex: ['codex', id => id],
    'codex, with its real id': ['codex', id => checks.detectCodex(app, id, '11234567-89ab-4def-8123-456789abcdef')],
    opencode: ['opencode', id => id],
    'opencode, with its real id': ['opencode', id => checks.detectOpencode(app, id)],
  };
  for (const [label, [runtime, detect]] of Object.entries(cases)) {
    const started = await checks.open(app, label.replace(/\W+/g, '-'), { runtime });
    const id = detect(started.id);
    app.closeWindow();
    assert.deepEqual([started.pty.kills, app.activeSessions.size], [1, 0], label);
    app.reopenWindow();
    // With a transcript it is resumed, and without one it starts as a new session.
    if (id !== started.id || label === 'claude') world.index(id, runtime);
    const again = await checks.open(app, id, { runtime, isNew: false });
    if (runtime === 'claude') assert.deepEqual([...world.locks()].sort(), [started.ide, again.ide].map(ide => `${ide.port}.lock`).sort(), label);
    app.events.length = 0;

    await checks.end(app, started);
    assert.deepEqual(checks.exits(app), [], label);
    await checks.isOver(app, started, label);
    await checks.isOpen(app, again, label);
    if (runtime === 'claude') assert.deepEqual(world.locks(), [checks.lockOf(again.session)], label);
    await checks.endsOnce(app, again, label);
    checks.nothingLeft(app, label);
  }
});

// A session that has left the list before its old process ends, as when the last
// window closes. That never happens with herdr-core, so the test takes it out of
// the list. Two launches at the same time are one session (session-launch-once.test.js).
withEachEngine('a session started again beside its first process: the end of the first is not the end of the second', async (world, checks) => {
  const engine = 'ENGINE';
  for (const failedStart of engine === 'hc' ? [false, true] : [false]) {
    const label = failedStart ? 'a start that fails late' : 'an exit';
    const held = [];
    const app = await world.start({
      engine,
      onCall: (msg, { fail }) => failedStart && msg.method === 'terminal.run' && !held.length && held.push(fail) > 0,
    });
    const sessions = [];
    const { wireSessionPty } = app.context;
    app.context.wireSessionPty = (id, session, harness) => { sessions.push(session); wireSessionPty(id, session, harness); };
    // With a start that is held, the app does not wait for its terminal.
    await world.within(app.handlers['open-terminal']({ sender: null }, 'twice', world.folders.app, true, {}), 'the first launch');
    app.activeSessions.delete('twice');
    if (failedStart) await world.until(() => held.length === 1, 'the first start is held');
    await app.open('twice');
    const [first, second] = sessions.map(session => ({
      id: 'twice', session, pty: session.pty, ide: session.mcpServer, tools: session.tools,
    }));
    assert.ok(first.tools.launchId && second.tools.launchId);
    assert.equal(sessions.length === 2 && app.sessionOf('twice') === second.session && first.ide.port !== second.ide.port, true);
    second.cli = world.runCli(app.started.at(-1));
    if (!failedStart && engine === 'hc') await world.until(() => first.pty.channel !== null, 'the first one is attached');
    app.events.length = 0;

    if (failedStart) {
      held[0]('spawn_failed', 'no such shell');
    } else if (engine === 'hc') {
      // Half a character: _finish sends it, replaced, once the program has ended.
      app.core.stream(first.pty.address, Buffer.from([0xe2]));
      await checks.end(app, first);
    } else {
      await checks.end(app, first);
    }
    await world.until(() => first.session.exited, 'the first one is over');
    assert.deepEqual(checks.events(app, ['terminal-data', 'process-exited']), [], `${label}: nothing of it reaches the second`);
    await checks.isOver(app, first, label);
    await checks.isOpen(app, second, label);
    await checks.endsOnce(app, second, label);
    world.terminals.length = 0;
    assert.deepEqual([world.files(), world.hashes(), world.locks()], [[], 0, []], label);
    assert.equal(app.errors.length, failedStart ? 1 : 0, label);
    await app.crash();
  }
});

inExitApp('what the old process still prints does not reach the session that started again', async (world, checks) => {
  const app = await world.start();
  const CHANNELS = ['terminal-data', 'cli-busy-state', 'terminal-notification', 'process-exited'];
  const old = await checks.open(app, 'two');
  old.pty.data('before');
  assert.deepEqual(checks.events(app, CHANNELS), [['terminal-data', 'two', 'before']]);
  app.closeWindow();
  app.reopenWindow();
  world.index('two');
  const again = await checks.open(app, 'two', { isNew: false });
  app.events.length = 0;

  old.pty.data('\x1b]0;⠂ Working\x07\x1b]9;Claude needs your permission\x07\x1b[?1049lbye');
  await checks.end(app, old);
  assert.deepEqual(checks.events(app, CHANNELS), []);
  assert.deepEqual([again.session.outputBuffer.length, !!again.session._cliBusy, !!again.session._needsAttention], [0, false, false]);

  // Its own output goes on as ever.
  again.pty.data('\x1b]0;⠂ Working\x07');
  assert.deepEqual(checks.events(app, CHANNELS), [['cli-busy-state', 'two', true], ['terminal-data', 'two', '\x1b]0;⠂ Working\x07']]);
  await checks.endsOnce(app, again, 'the new one');
  checks.nothingLeft(app, 'both ended');
});

inExitApp('a session that has the id only as its real one keeps it too, and one that has ended does not', async (world, checks) => {
  for (const [label, other, isSent] of [
    ['the real id of a live session', { realSessionId: 'two', exited: false }, false],
    ['the real id of one that has ended', { realSessionId: 'two', exited: true }, true],
    ['the key of one that has ended', { key: 'two', exited: true }, true],
  ]) {
    const app = await world.start();
    const old = await checks.open(app, 'two');
    app.closeWindow();
    const { key = 'temporary', ...session } = other;
    app.activeSessions.set(key, session);
    app.events.length = 0;
    await checks.end(app, old);
    assert.deepEqual(checks.exits(app).map(([id]) => id), isSent ? ['two'] : [], label);
    assert.deepEqual([...app.activeSessions], [[key, session]], `${label}: it stays in the list`);
    await checks.isOver(app, old, label);
    await app.crash();
  }
});

inExitApp('a failed launch closes only its own IDE server, and the quit closes every one', async (world, checks) => {
  const app = await world.start();
  const old = await checks.open(app, 'two');
  app.closeWindow();
  app.reopenWindow();
  world.index('two');
  app.hooks = { spawn() { throw new Error('it broke'); } };
  assert.equal((await app.open('two', { isNew: false })).ok, false);
  app.hooks = {};
  assert.deepEqual([world.locks(), await world.knock(old.ide.port)], [[`${old.ide.port}.lock`], 'open'], "the old one's is its own until its exit");

  const again = await checks.open(app, 'two', { isNew: false });
  assert.equal(world.locks().length, 2);
  await app.quit();
  for (const { ide } of [old, again]) assert.equal(await world.knock(ide.port), 'ECONNREFUSED');
  assert.deepEqual(world.locks(), []);
  old.pty.exit();
  again.pty.exit();
  assert.deepEqual(app.errors, []);
});

// --- Every other exit is as it was ---

withEachEngine('every other exit sends the same events, in the same order', async (world, checks) => {
  const engine = 'ENGINE';
  const { plain } = world;
  let app = null;
  let steps = null;
  const CHANNELS = ['session-forked', 'session-detected', 'process-exited', 'cli-busy-state', 'terminal-notification', 'cli-subagent-state'];
  /** What happens from now on: events, the list when each exit is sent, and the end of the project's session. */
  const record = () => {
    steps = [];
    app.hooks = { ended: projectId => steps.push(['project', projectId, [...app.activeSessions.keys()]]) };
    app.onEvent = (channel, args) => {
      if (CHANNELS.includes(channel)) steps.push(plain([channel, ...args, ...(channel === 'process-exited' ? [[...app.activeSessions.keys()]] : [])]));
    };
  };
  const start = async () => {
    app = await world.start({ engine });
    record();
  };
  const stop = async (id) => {
    const { pty, session } = { pty: app.ptyOf(id), session: app.sessionOf(id) };
    assert.deepEqual(plain(app.handlers['stop-session'](null, id)), { ok: true });
    if (engine === 'inside') pty.exit({ exitCode: 0, signal: 1 });
    await world.until(() => session.exited, 'it stops');
  };
  await start();
  const cases = {
    'a plain exit': [async () => {
      await app.open('a', { projectId: 'p1' });
      await app.exit('a');
    }, [['process-exited', 'a', 0, null, false, ['a']], ['project', 'p1', []]]],
    Stop: [async () => {
      await app.open('b', { projectId: 'p1', runtime: 'codex' });
      await stop('b');
    }, [['process-exited', 'b', 0, 1, true, ['b']], ['project', 'p1', []]]],
    '/branch': [async () => {
      await app.open('c', { projectId: 'p1' });
      app.changeId('c', 'c2');
      await app.exit('c2');
    }, [['session-forked', 'c', 'c2'], ['process-exited', 'c2', 0, null, false, ['c2']], ['project', 'p1', []]]],
    'a plan that was accepted': [async () => {
      await app.open('d');
      app.changeId('d', 'd2', world.acceptPlan);
      await stop('d2');
    }, [['session-forked', 'd', 'd2'], ['process-exited', 'd2', 0, 1, true, ['d2']]]],
    'a new id that was not seen yet': [async () => {
      await app.open('e');
      world.branch('e2', 'e');
      await app.exit('e');
    }, [['process-exited', 'e', 0, null, false, ['e']]]],
    'Codex, under its first id': [async () => {
      await app.open('f', { runtime: 'codex' });
      await app.exit('f');
    }, [['process-exited', 'f', 0, null, false, ['f']]]],
    'Codex, with its real id': [async () => {
      await app.open('g', { runtime: 'codex' });
      await app.exit(checks.detectCodex(app, 'g', '21234567-89ab-4def-8123-456789abcdef'));
    }, [['session-detected', 'g', '21234567-89ab-4def-8123-456789abcdef'],
      ['process-exited', '21234567-89ab-4def-8123-456789abcdef', 0, null, false, ['21234567-89ab-4def-8123-456789abcdef']]]],
    'a plain terminal': [async () => {
      await app.open('h', { type: 'terminal', projectId: 'p1' });
      await app.exit('h');
    }, [['process-exited', 'h', 0, null, false, ['h']], ['project', 'p1', []]]],
    'the new id is known and the list still has the first one': [async () => {
      await app.open('i', { mcpEmulation: false });
      app.sessionOf('i').realSessionId = 'i2';
      await app.exit('i');
    }, [['process-exited', 'i2', 0, null, false, ['i']], ['process-exited', 'i', 0, null, false, ['i']]]],
    'two sessions open': [async () => {
      await app.open('j');
      await app.open('k');
      await app.exit('j');
      await app.exit('k');
    }, [['process-exited', 'j', 0, null, false, ['j', 'k']], ['process-exited', 'k', 0, null, false, ['k']]]],
    ...(engine === 'hc' && {
      'after it was picked up': [async () => {
        await app.open('l', { projectId: 'p1' });
        await app.quit();
        await start();
        await app.exit('l');
      }, [['process-exited', 'l', 0, null, false, ['l']], ['project', 'p1', []]]],
      'after it was picked up, and /branch': [async () => {
        await app.open('m');
        await app.quit();
        await start();
        app.changeId('m', 'm2');
        await stop('m2');
      }, [['session-forked', 'm', 'm2'], ['process-exited', 'm2', 0, 1, true, ['m2']]]],
      'the window is closed, and it goes on': [async () => {
        // Started anew: the fake core would give a new terminal the address of one that ended.
        await app.quit();
        await start();
        await app.open('n');
        app.closeWindow();
        await app.exit('n');
        app.reopenWindow();
      }, [['process-exited', 'n', 0, null, false, ['n']]]],
    }),
    ...(engine === 'inside' && {
      'no window is open': [async () => {
        await app.open('o', { projectId: 'p1' });
        const terminal = app.ptyOf('o');
        app.closeWindow();
        terminal.exit({ exitCode: 0, signal: 1 });
        app.reopenWindow();
      }, [['process-exited', 'o', 0, 1, false, []], ['project', 'p1', []]]],
      'the app quits': [async () => {
        await app.open('p', { projectId: 'p1' });
        const terminal = app.ptyOf('p');
        app.context.appIsQuitting = true;
        terminal.exit({ exitCode: 0, signal: 1 });
        app.context.appIsQuitting = false;
      }, []],
    }),
  };
  for (const [label, [run, expected]] of Object.entries(cases)) {
    record();
    await run();
    assert.deepEqual(steps, expected, label);
    checks.nothingLeft(app, label);
  }

  if (engine !== 'hc') return;
  await app.crash();
  app = await world.start({
    engine, onCall(msg, { fail }) { if (msg.method !== 'terminal.run') return false; fail('spawn_failed', 'no such shell'); return true; },
  });
  record();
  CHANNELS.push('terminal-data');
  await app.open('q');
  await world.until(() => !app.activeSessions.has('q'), 'the start fails');
  assert.deepEqual(steps, [
    ['terminal-data', 'q', '\r\n\x1b[31mSwitchboard could not start this terminal in herdr-core: no such shell\x1b[0m\r\n'],
    ['process-exited', 'q', 1, null, false, ['q']],
  ]);
  assert.equal(app.errors.splice(0).length, 1);
  checks.nothingLeft(app, 'a failed start');
});
