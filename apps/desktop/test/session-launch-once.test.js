// However many launches of one session there are at the same time, it has one
// process: the first launch to finish its waits starts it, and the others
// reattach to it. Also while the app starts, and when its id changes meanwhile.
// The app is the one of session-tools.test.js, with all its real parts.
const { test: plainTest } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const toolsTest = fs.readFileSync(path.join(__dirname, 'session-tools.test.js'), 'utf8');
const setup = toolsTest.slice(toolsTest.indexOf('const DESKTOP = '), toolsTest.indexOf('// --- Who gets the tools ---'));
const exitTest = fs.readFileSync(path.join(__dirname, 'session-exit-reopened.test.js'), 'utf8');
const createExitChecks = exitTest.slice(exitTest.indexOf('function createChecks('), exitTest.indexOf('const inExitApp = '));
assert.ok(setup.includes('function createWorld(') && createExitChecks.includes('detectCodex('), 'the other tests have their parts');
const { inApp } = new Function('plainTest', 'assert', 'spawnSync', 'fs', 'os', 'path', 'require', '__dirname', `${setup}; return { inApp };`)(
  plainTest, assert, spawnSync, fs, os, path, require, __dirname,
);

/** What the tests look at. Like them, it runs under Electron and uses only `world`, `assert`, `exitChecks` and Node. */
function createChecks(world, exitChecks, WebSocket) {
  const { plain } = world;
  let calls = 0;
  const checks = {
    ...exitChecks,
    // Every kind of session: its CLI, and its options.
    KINDS: {
      claude: { runtime: 'claude', options: { mcpEmulation: false } },
      'claude with its IDE server': { runtime: 'claude', options: {} },
      codex: { runtime: 'codex', options: { runtime: 'codex' } },
      opencode: { runtime: 'opencode', options: { runtime: 'opencode' } },
      terminal: { runtime: null, options: { type: 'terminal' } },
    },

    window: (app, id, { folder = world.folders.app, isNew = false, ...options } = {}) => app.handlers['open-terminal'](
      { sender: app.context.mainWindow.webContents }, id, folder, isNew, options,
    ),
    phone: (app, id, options = {}) => app.handlers['launch-session'](null, { mode: 'resume', sessionId: id, options }),

    /** The one live session, once its terminal is there. */
    async only(app, key, label) {
      assert.deepEqual([...app.activeSessions.keys()], [key], `${label}: one session in the list`);
      const session = app.sessionOf(key);
      assert.equal(session.exited, false, label);
      if (app.engine) await world.until(() => session.pty.channel !== null, `${label}: its terminal`);
      return session;
    },

    /** It works as a session that was opened once: its output, its tools and its IDE server, and nothing of another launch. */
    async works(app, key, { on, label, started = app.started.at(-1) }) {
      const session = await checks.only(app, key, label);
      app.events.length = 0;
      calls += 1;
      const text = `output ${calls}`;
      if (session.pty.address) app.core.stream(session.pty.address, text);
      else session.pty.data(text);
      await world.until(() => checks.events(app, ['terminal-data']).length > 0, `${label}: its output`);
      assert.deepEqual(checks.events(app, ['terminal-data']), [['terminal-data', key, text]], label);

      const hasTools = on && ['claude', 'codex'].includes(session.runtime);
      assert.equal(!!session.tools, hasTools, label);
      assert.deepEqual([world.files().length, world.hashes()], [hasTools && session.runtime === 'claude' ? 1 : 0, hasTools ? 1 : 0], label);
      if (hasTools) {
        const cli = world.runCli(started);
        assert.equal((await world.use(cli, 'list_projects')).length, 1, `${label}: its tools`);
        assert.equal((await world.use(cli, 'list_sessions'))[0].sessionId, key, label);
      }

      assert.deepEqual(world.locks(), session.mcpServer ? [checks.lockOf(session)] : [], `${label}: one IDE server`);
      if (session.mcpServer) await checks.answersDiffs(session.mcpServer, key, label);
      assert.deepEqual(app.errors, [], label);
      return session;
    },

    /** A diff that the CLI shows in an IDE server can be answered under the session's id. */
    async answersDiffs({ port, authToken }, id, label) {
      const file = world.at('changed.js');
      const socket = new WebSocket(`ws://127.0.0.1:${port}`, 'mcp', { headers: { 'x-claude-code-ide-authorization': authToken } });
      try {
        await world.within(new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); }), `${label}: the IDE server`);
        const answered = new Promise((resolve) => { socket.once('message', data => resolve(JSON.parse(data))); });
        socket.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'openDiff', arguments: {
          old_file_path: file, new_file_path: file, new_file_contents: 'new', tab_name: 'changed.js',
        } } }));
        await world.until(() => world.bridge.listPendingDiffs().length === 1, `${label}: the diff`);
        const [diff] = world.bridge.listPendingDiffs();
        assert.equal(diff.sessionId, id, label);
        assert.equal(world.bridge.resolvePendingDiff(id, diff.diffId, 'reject', null), true, `${label}: the answer`);
        assert.equal((await world.within(answered, `${label}: what the CLI hears`)).result.content[0].text, 'DIFF_REJECTED', label);
      } finally { socket.terminate(); }
    },

    /** Of these answers, one started the session, and each of the others is what a reattach returns. */
    answers(session, results, id, label) {
      const fromPhone = result => 'sessionId' in result;
      const isReattach = result => !!(fromPhone(result) ? result.alreadyRunning : result.reattached);
      assert.equal(results.filter(result => !isReattach(result)).length, 1, `${label}: ${JSON.stringify(results)}`);
      for (const result of results.filter(isReattach)) {
        assert.deepEqual(plain(result), fromPhone(result)
          ? { sessionId: id, alreadyRunning: true }
          : { ok: true, reattached: true, mcpActive: !!session.mcpServer, ideLost: false }, label);
      }
    },

    /** It ends, once, with nothing left. */
    async endsOnce(app, key, label) {
      const session = app.sessionOf(key);
      app.events.length = 0;
      await exitChecks.end(app, { session, pty: session.pty });
      assert.deepEqual(checks.exits(app).map(([id]) => id), [key], `${label}: one exit`);
      checks.nothingLeft(app, label);
    },

    /** Launch `id` with every one of `launches`, all in this step, and check all of it. */
    async launchTogether(app, id, launches, { on, label }) {
      const before = app.started.length;
      const results = await world.within(Promise.all(launches.map(launch => launch())), `${label}: the launches`);
      assert.equal(app.started.length - before, 1, `${label}: one process`);
      const session = await checks.works(app, id, { on, label });
      checks.answers(session, results, id, label);
    },
  };
  return checks;
}

/** A scenario with `world` and the checks. `values` are put in its code, in place of their names. */
function inLaunchApp(name, scenario, values = {}) {
  let code = String(scenario);
  for (const [key, value] of Object.entries(values)) code = code.replaceAll(key, value);
  inApp(name, `(world) => {
    const WebSocket = require(${JSON.stringify(require.resolve('ws'))});
    return (${code})(world, (${createChecks})(world, (${createExitChecks})(world), WebSocket));
  }`, { limit: 100_000 });
}

// --- The same session, at the same time ---

for (const engine of ['inside', 'hc']) {
  for (const when of ['while the app starts', 'in the same step', 'one after the other, after the start']) {
    inLaunchApp(`every kind of session, launched two and three times ${when}, has one process (${engine})`, async (world, checks) => {
      const [engine, when] = ['ENGINE', 'WHEN'];
      const { db, folders } = world;
      let number = 0;
      for (const on of [true, false]) {
        db.setSetting('global', { agentSessions: on });
        let app = null;
        for (const [kind, { runtime, options }] of Object.entries(checks.KINDS)) {
          for (const place of [{ folder: folders.other }, { folder: folders.app, projectId: 'p1' }]) {
            for (const isNew of runtime ? [false, true] : [true]) {
              const spec = { ...place, ...options, isNew };
              const window = id => () => checks.window(app, id, spec);
              // A phone's sessions never have an IDE server.
              const phone = id => () => checks.phone(app, id, { ...options, projectId: place.projectId });
              const groups = {
                'two windows': id => [window(id), window(id)],
                'three windows': id => [window(id), window(id), window(id)],
                ...(!isNew && {
                  'a window and a phone': id => [window(id), phone(id)],
                  'a phone and a window': id => [phone(id), window(id)],
                  'two phones and a window': id => [phone(id), phone(id), window(id)],
                }),
              };
              for (const [who, makeLaunches] of Object.entries(groups)) {
                number += 1;
                const id = `s${number}`;
                const label = [kind, on ? 'on' : 'off', place.projectId || 'no project', isNew ? 'new' : 'resumed', who].join(', ');
                if (!isNew) world.index(id, runtime, place.folder);
                if (when === 'while the app starts' || !app) {
                  await app?.crash();
                  app = await world.start({ engine: engine === 'hc' ? 'hc' : 'missing', ready: when !== 'while the app starts' });
                }
                const launches = makeLaunches(id);
                if (when.startsWith('one after')) {
                  const before = app.started.length;
                  const results = [];
                  for (const launch of launches) results.push(await launch());
                  assert.equal(app.started.length - before, 1, label);
                  checks.answers(await checks.works(app, id, { on, label }), results, id, label);
                } else {
                  await checks.launchTogether(app, id, launches, { on, label });
                }
                await checks.endsOnce(app, id, label);
              }
            }
          }
        }
        await app.crash();
      }
      // Four CLIs, two places: five groups resumed and two new. And the terminals: two places, two groups.
      assert.equal(number, 2 * (4 * 2 * (5 + 2) + 2 * 2), 'every case ran');
    }, { ENGINE: engine, WHEN: when });
  }
}

inLaunchApp('when the first launch fails, another one starts the session', async (world, checks) => {
  for (const [kind, { options }] of Object.entries(checks.KINDS)) {
    const app = await world.start();
    let failures = 0;
    app.hooks = { spawn() { failures += 1; if (failures === 1) throw new Error('it broke'); } };
    const open = () => checks.window(app, 'one', { ...options, isNew: true, projectId: 'p1' });
    const results = await world.within(Promise.all([open(), open(), open()]), kind);
    assert.deepEqual(results.map(result => [result.ok, !!result.reattached]).sort(), [[false, false], [true, false], [true, true]], kind);
    assert.equal(results.find(result => !result.ok).error, 'Error spawning PTY: it broke', kind);
    assert.equal(app.started.length, 1, kind);
    await checks.works(app, 'one', { on: true, label: kind });
    await checks.endsOnce(app, 'one', kind);
    await app.crash();
  }
});

// --- The id changes meanwhile ---

/** Each kind of session whose id can change: how it starts, and how its id changes, to the one returned. */
function createChanges(world, checks) {
  return {
    'claude, after /branch': {
      runtime: 'claude', newId: id => `${id}-branch`, waits: ['envFiles', 'trust', 'ready', 'ide'],
      change: (app, id) => app.changeId(id, `${id}-branch`),
    },
    'claude, after an accepted plan': {
      runtime: 'claude', newId: id => `${id}-plan`, waits: ['envFiles', 'trust', 'ready', 'ide'],
      change: (app, id) => app.changeId(id, `${id}-plan`, world.acceptPlan),
    },
    codex: {
      runtime: 'codex', newId: id => `${String(id.length).padStart(8, '0')}-${id.slice(1).padStart(4, '0')}-4000-8000-000000000000`,
      waits: ['envFiles', 'ready'], change: (app, id, newId) => checks.detectCodex(app, id, newId),
    },
    opencode: {
      runtime: 'opencode', newId: (id, app) => app?.sessionOf(id).pendingLaunch.tag, waits: ['envFiles'],
      change: (app, id) => checks.detectOpencode(app, id),
    },
  };
}

for (const engine of ['inside', 'hc']) {
  inLaunchApp(`a session whose id changes to the one being opened, during each wait, is reattached (${engine})`, async (world, checks) => {
    const changes = (CHANGES)(world, checks);
    let number = 0;
    for (const on of [true, false]) {
      world.db.setSetting('global', { agentSessions: on });
      const app = await world.start({ engine: 'ENGINE' });
      for (const [kind, { runtime, newId: idAfter, change, waits }] of Object.entries(changes)) {
        for (const wait of waits) {
          number += 1;
          const label = `${kind}, ${on ? 'on' : 'off'}, during ${wait}`;
          const id = `s${number}`;
          await app.open(id, { runtime, projectId: 'p1' });
          const session = app.sessionOf(id);
          const started = app.started.at(-1);
          const newId = idAfter(id, app);
          world.index(newId, runtime);

          let changed = 0;
          const changeNow = async () => {
            await world.turn();
            changed += 1;
            change(app, id, newId);
            await world.turn();
          };
          if (wait === 'ready') {
            app.context.changeNow = changeNow;
            app.read('sessionControlReady = { then(done) { changeNow().then(done); } }');
          } else {
            app.hooks = { [wait]: changeNow };
          }
          const before = app.started.length;
          const result = await world.within(checks.window(app, newId, { projectId: 'p1' }), label);
          app.hooks = {};
          app.read('sessionControlReady = Promise.resolve()');
          assert.equal(changed, 1, `${label}: the id changes then`);
          assert.equal(app.started.length, before, `${label}: no other process`);
          assert.equal(app.sessionOf(newId), session, label);
          assert.deepEqual(world.plain(result), { ok: true, reattached: true, mcpActive: !!session.mcpServer, ideLost: false }, label);
          await checks.works(app, newId, { on, label, started });
          await checks.endsOnce(app, newId, label);
        }
      }
      await app.crash();
    }
  }, { ENGINE: engine, CHANGES: String(createChanges) });

  inLaunchApp(`a session that another launch started, and whose id has changed by then, is reattached under its new id (${engine})`, async (world, checks) => {
    const changes = (CHANGES)(world, checks);
    let number = 0;
    for (const on of [true, false]) {
      world.db.setSetting('global', { agentSessions: on });
      const app = await world.start({ engine: 'ENGINE' });
      for (const [kind, { runtime, newId: idAfter, change, waits }] of Object.entries(changes)) {
        for (const wait of waits) {
          // A phone asks nothing about the folders, and its sessions have no IDE server.
          for (const who of ['window', ...(['trust', 'ide'].includes(wait) ? [] : ['phone'])]) {
            number += 1;
            const label = `${kind}, ${on ? 'on' : 'off'}, a ${who} during ${wait}`;
            const id = `s${number}`;
            world.index(id, runtime);
            // The first launch to come to this wait stays in it.
            const gate = Promise.withResolvers();
            let arrived = 0;
            const hold = () => { arrived += 1; return arrived === 1 ? gate.promise : Promise.resolve(); };
            if (wait === 'ready') {
              app.context.hold = hold;
              app.read('sessionControlReady = { then(done) { hold().then(done); } }');
            } else {
              app.hooks = { [wait]: hold };
            }
            const slow = who === 'window' ? checks.window(app, id, { projectId: 'p1' }) : checks.phone(app, id, { projectId: 'p1' });
            await world.until(() => arrived === 1, `${label}: the slow one waits`);
            const before = app.started.length;
            // OpenCode and Codex get their real id from a new session.
            const isNew = runtime !== 'claude';
            assert.equal((await checks.window(app, id, { runtime, projectId: 'p1', isNew })).reattached, false, label);
            const session = app.sessionOf(id);
            const started = app.started.at(-1);
            const newId = idAfter(id, app);
            change(app, id, newId);

            app.sent.length = 0;
            gate.resolve();
            const result = await world.within(slow, label);
            app.hooks = {};
            app.read('sessionControlReady = Promise.resolve()');
            assert.equal(app.started.length - before, 1, `${label}: one process`);
            assert.equal(app.sessionOf(newId), session, label);
            assert.deepEqual(world.plain(result), who === 'phone'
              ? { sessionId: newId, alreadyRunning: true }
              : { ok: true, reattached: true, mcpActive: !!session.mcpServer, ideLost: false }, label);
            // The windows follow the change of id, so the replay comes under the new one.
            assert.deepEqual(app.sent.at(-1), ['terminal-replayed', newId], label);
            await checks.works(app, newId, { on, label, started });
            await checks.endsOnce(app, newId, label);
          }
        }
      }
      await app.crash();
    }
  }, { ENGINE: engine, CHANGES: String(createChanges) });
}

inLaunchApp('opened again later under an id that it has left, a session starts as before', async (world, checks) => {
  const app = await world.start();
  await app.open('one');
  app.changeId('one', 'two');
  world.index('one');
  // It left the id before this launch began: this is the original one.
  assert.equal((await checks.window(app, 'one')).reattached, false);
  assert.deepEqual([[...app.activeSessions.keys()], app.started.length], [['two', 'one'], 2]);
});

inLaunchApp('a live session that has the id only as its real one is reattached under its key, and one that has ended is not', async (world, checks) => {
  for (const [kind, { options }] of Object.entries(checks.KINDS)) {
    const app = await world.start();
    await app.open('temporary', { ...options, projectId: 'p1' });
    const session = app.sessionOf('temporary');
    session.realSessionId = 'real';
    app.sent.length = 0;
    const open = () => world.within(checks.window(app, 'real', { ...options, isNew: true, projectId: 'p1' }), kind);
    assert.deepEqual(world.plain(await open()), { ok: true, reattached: true, mcpActive: !!session.mcpServer, ideLost: false }, kind);
    assert.deepEqual([app.started.length, [...app.activeSessions.keys()]], [1, ['temporary']], kind);
    assert.deepEqual(app.sent.at(-1), ['terminal-replayed', 'temporary'], kind);
    assert.equal(world.locks().length, session.mcpServer ? 1 : 0, kind);

    session.exited = true;
    assert.deepEqual([(await open()).reattached, app.started.length], [false, 2], kind);
    await app.crash();
    world.fs.rmSync(world.mcpDir, { recursive: true, force: true });
    world.db.clearControlTokenHashes();
  }
});
