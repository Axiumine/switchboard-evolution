// The sessions of a ready-made squad (squad-launch.js, design 12): started one
// after the other through a launcher like the app's, the lead first and the
// others as started by it, and main.js's start-squad, which checks the
// window's request first.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { squadLaunchPlan } = require('../public/squad-presets');
const { launchSquad, startSquad } = require('../squad-launch');

const PLACE = { projectPath: '/Users/demo/app', projectId: 'p1', trackId: 't1', projectName: 'App' };

/**
 * The launcher, and the rows of db.js as open-terminal writes them when a
 * session starts. `during(n)` runs inside the nth launch, before its row is
 * written; `fails(n)` may return that launch's error.
 */
function createApp() {
  const rows = new Map();
  const app = {
    rows, launches: [], during: () => {}, fails: () => null,
    launcher: {
      async launch(spec, trusted) {
        app.launches.push({ spec, trusted });
        const n = app.launches.length;
        await app.during(n);
        const error = app.fails(n);
        if (error) return { error };
        const sessionId = `s${n}`;
        rows.set(sessionId, { ...trusted.launch });
        return { sessionId };
      },
    },
    // db.js's, over the rows.
    db: {
      squadMembers: squadId => [...rows].filter(([, row]) => row.squadId === squadId)
        .map(([sessionId, { squadName, launchedBy }]) => ({ sessionId, squadName, launchedBy })),
      rekeySessionLaunch(fromId, toId) {
        if (rows.has(fromId)) { rows.set(toId, rows.get(fromId)); rows.delete(fromId); }
        for (const row of rows.values()) if (row.launchedBy === fromId) row.launchedBy = toId;
      },
    },
    /** A session gets its real id, as resolvePendingLaunches does for Codex and OpenCode. */
    detected: (fromId, toId) => app.db.rekeySessionLaunch(fromId, toId),
    launchedBy: () => Object.fromEntries([...rows].map(([id, row]) => [row.squadName, row.launchedBy ?? null])),
  };
  return app;
}

test('the lead starts first, with no launcher, and the others as started by it, all in one squad', async () => {
  const app = createApp();
  const plan = squadLaunchPlan('trio', 'Fix the parser');
  const result = await launchSquad({ launcher: app.launcher, plan, place: PLACE, newId: () => 'sq' });
  assert.deepEqual(result, { squadId: 'sq', sessions: [{ name: 'lead', sessionId: 's1' }, { name: 'dev1', sessionId: 's2' }, { name: 'reviewer', sessionId: 's3' }] });
  // No options: each session gets its folder's settings, as one a phone starts.
  assert.deepEqual(app.launches, plan.map((member, index) => ({
    spec: { mode: 'new', projectPath: '/Users/demo/app', projectId: 'p1', trackId: 't1', runtime: member.runtime, initialPrompt: member.initialPrompt },
    trusted: { launch: { squadId: 'sq', squadName: member.name, launchedBy: index === 0 ? null : 's1' } },
  })));
});

test('pair: the lead with launch { squadId, squadName: "lead", launchedBy: null }, the reviewer launched by the lead', async () => {
  const app = createApp();
  await launchSquad({ launcher: app.launcher, plan: squadLaunchPlan('pair', 'x', { reviewer: 'opencode' }), place: PLACE, newId: () => 'sq' });
  assert.deepEqual(app.launches.map(({ spec, trusted }) => [spec.runtime, trusted.launch]), [
    ['claude', { squadId: 'sq', squadName: 'lead', launchedBy: null }],
    ['opencode', { squadId: 'sq', squadName: 'reviewer', launchedBy: 's1' }],
  ]);
});

test('a lead that cannot start starts nothing else, and says why', async () => {
  const app = createApp();
  app.fails = n => (n === 1 ? 'A new session needs a folder' : null);
  const result = await launchSquad({ launcher: app.launcher, plan: squadLaunchPlan('star', 'x'), place: PLACE, newId: () => 'sq' });
  assert.deepEqual(result, { error: 'A new session needs a folder' });
  assert.equal(app.launches.length, 1);
});

test('a member that cannot start stops the ones after it; those before it keep running, and the error names it', async () => {
  const app = createApp();
  app.fails = n => (n === 2 ? 'Switchboard is reconnecting to herdr-core. Try again in a few seconds.' : null);
  const result = await launchSquad({ launcher: app.launcher, plan: squadLaunchPlan('star', 'x'), place: PLACE, newId: () => 'sq' });
  assert.deepEqual(result, {
    squadId: 'sq', sessions: [{ name: 'lead', sessionId: 's1' }],
    error: 'dev1 could not start: Switchboard is reconnecting to herdr-core. Try again in a few seconds.',
  });
  assert.equal(app.launches.length, 2);
});

test('a lead that gets its real id while the others start keeps them, whenever it comes', async () => {
  // A Codex or OpenCode lead runs under its launch id until its CLI has written its own.
  for (const at of [2, 3, 4]) {
    const app = createApp();
    app.during = (n) => { if (n === at) app.detected('s1', 'real-lead'); };
    const result = await launchSquad({ launcher: app.launcher, plan: squadLaunchPlan('star', 'x', { lead: 'codex' }), place: PLACE, newId: () => 'sq', db: app.db });
    assert.deepEqual(app.launchedBy(), { lead: null, dev1: 'real-lead', dev2: 'real-lead', reviewer: 'real-lead' }, `at launch ${at}`);
    assert.deepEqual(result.sessions[0], { name: 'lead', sessionId: 'real-lead' }, `at launch ${at}`);
  }
  // After the last one, as each later id change, it is resolvePendingLaunches's.
  const app = createApp();
  const result = await launchSquad({ launcher: app.launcher, plan: squadLaunchPlan('pair', 'x'), place: PLACE, newId: () => 'sq', db: app.db });
  assert.deepEqual([result.sessions[0].sessionId, app.launchedBy().reviewer], ['s1', 's1']);
});

// --- start-squad ---

/** startSquad's dependencies as main.js gives them, over a project p1 whose track t2 starts in another folder. */
function startDeps(app, { toolsOff = [] } = {}) {
  return {
    launcher: app.launcher,
    resolvePlace: ({ projectId, trackId }) => {
      if (projectId !== 'p1') return { error: 'Project not found' };
      if (trackId && trackId !== 't2') return { error: 'Track not found in that project' };
      return { target: { ...PLACE, trackId, projectPath: trackId ? '/Users/demo/app-api' : '/Users/demo/app' } };
    },
    settingsFor: folder => ({ agentSessions: !toolsOff.includes(folder) }),
    newId: () => 'sq',
    db: app.db,
  };
}

test('start-squad starts the preset where the project\'s or the track\'s sessions start', async () => {
  const app = createApp();
  const request = { projectId: 'p1', trackId: 't2', presetId: 'pair', goal: 'Fix the parser', clis: { reviewer: 'claude' } };
  const result = await startSquad(request, startDeps(app));
  assert.deepEqual(result, { squadId: 'sq', sessions: [{ name: 'lead', sessionId: 's1' }, { name: 'reviewer', sessionId: 's2' }] });
  const plan = squadLaunchPlan('pair', 'Fix the parser', { reviewer: 'claude' });
  assert.deepEqual(app.launches.map(({ spec }) => spec), plan.map(member => ({
    mode: 'new', projectPath: '/Users/demo/app-api', projectId: 'p1', trackId: 't2', runtime: member.runtime, initialPrompt: member.initialPrompt,
  })));
  await startSquad({ ...request, trackId: null }, startDeps(app));
  assert.deepEqual(app.launches.slice(2).map(({ spec }) => [spec.projectPath, spec.trackId]), [['/Users/demo/app', null], ['/Users/demo/app', null]]);
});

test('start-squad starts nothing for a request it cannot start, and says why', async () => {
  const good = { projectId: 'p1', trackId: null, presetId: 'pair', goal: 'Fix the parser', clis: {} };
  const cases = [
    [undefined, 'Project not found'],
    ['p1', 'Project not found'],
    [{ ...good, projectId: '' }, 'Project not found'],
    [{ ...good, projectId: 7 }, 'Project not found'],
    [{ ...good, projectId: 'p9' }, 'Project not found'],
    [{ ...good, trackId: 't9' }, 'Track not found in that project'],
    [{ ...good, presetId: 'crowd' }, 'There is no squad preset named "crowd".'],
    [{ ...good, goal: ' ' }, 'Write the goal of the squad.'],
    [{ ...good, clis: { lead: 'gemini' } }, '"gemini" is not a CLI a squad can use.'],
  ];
  for (const [request, error] of cases) {
    const app = createApp();
    assert.deepEqual(await startSquad(request, startDeps(app)), { error }, JSON.stringify(request));
    assert.equal(app.launches.length, 0);
  }
  // Without Switchboard's tools there, its sessions could not message each other.
  const app = createApp();
  assert.deepEqual(await startSquad(good, startDeps(app, { toolsOff: ['/Users/demo/app'] })), { error: "Switchboard's tools are turned off for this folder." });
  assert.equal(app.launches.length, 0);
});

test('main.js answers start-squad with the app\'s launcher, places, settings and database, and a launch that throws is an error', async () => {
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  const start = main.indexOf("ipcMain.handle('start-squad'");
  assert.ok(start >= 0, 'main.js has the handler');
  const handlers = {};
  const errors = [];
  const given = [];
  const context = vm.createContext({
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    require,
    sessionLauncher: { name: 'launcher' }, projects: { resolveScheduleContext: () => 'place' }, effectiveSettings: () => 'settings',
    dbModule: { name: 'db' }, log: { error: (...args) => errors.push(args) },
    async startSquad(request, deps) {
      given.push([request, deps]);
      if (request === 'throw') throw new Error('spawn failed');
      return { squadId: 'sq', sessions: [] };
    },
  });
  vm.runInContext(main.slice(start, main.indexOf('\n}));\n', start) + 5), context);
  assert.deepEqual(await handlers['start-squad'](null, 'request'), { squadId: 'sq', sessions: [] });
  const [[request, deps]] = given;
  assert.equal(request, 'request');
  assert.deepEqual(Object.keys(deps).sort(), ['db', 'launcher', 'newId', 'resolvePlace', 'settingsFor']);
  assert.equal(deps.launcher, context.sessionLauncher);
  assert.equal(deps.resolvePlace, context.projects.resolveScheduleContext);
  assert.equal(deps.settingsFor, context.effectiveSettings);
  assert.equal(deps.db, context.dbModule);
  assert.match(deps.newId(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  // Made in the vm, with its prototypes.
  assert.deepEqual(JSON.parse(JSON.stringify(await handlers['start-squad'](null, 'throw'))), { error: 'spawn failed' });
  assert.equal(errors.length, 1);
});
