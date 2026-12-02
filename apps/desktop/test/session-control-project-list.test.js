// list_sessions with scope "project", over the real rows: the core
// (session-control.js) with buildProjectsFromCache, buildProjectTree and
// sessionStates as they are, connected the way main.js connects them, over real
// temporary folders. Only the database is a fake. Without links the list has
// exactly the sessions the app shows in the project. With links it never has
// sessions of other places, although the app's own rows follow them.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const projects = require('../projects');
const sessionCache = require('../session-cache');
const { createSessionControl } = require('../session-control');
const { sessionStates } = require('../session-states');

const needsLinks = { skip: process.platform === 'win32' && 'making links needs rights there' };

/**
 * Projects in the order given, which is the order of listProjects: p1 (with an
 * attached folder and a track), inner (its root is inside p1's), p2, and old,
 * which is archived.
 */
function startWorld(t, order) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'project-list-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const at = (...parts) => path.join(base, ...parts);
  for (const folder of ['p1/src', 'p1/inner/src', 'p1-attached', 'p1-similar', 'p2/src', 'old/src', 'elsewhere', 'home', 'work/sub']) {
    fs.mkdirSync(at(...folder.split('/')), { recursive: true });
  }
  const roots = { p1: at('p1'), inner: at('p1', 'inner'), p2: at('p2'), old: at('old') };
  const projectRows = order.map(id => ({ id, name: `Project ${id}`, root: roots[id], status: id === 'old' ? 'done' : 'active' }));
  const folderRows = [{ projectId: 'p1', path: at('p1-attached'), mode: 'in-place' }];
  const trackRows = [{ id: 't1', projectId: 'p1', name: 'Track' }];

  const meta = new Map();
  const cached = [];
  const activeSessions = new Map();
  let minute = 0;
  const time = () => Date.UTC(2026, 0, 1, 0, minute += 1);
  const world = {
    at, meta,
    /** What the user or a launch saved about a session. */
    row(id, values) {
      meta.set(id, {
        sessionId: id, archived: 0, projectId: null, trackId: null, launchedBy: null, squadId: null, squadName: null,
        ...meta.get(id), ...values,
      });
    },
    /** A session with a transcript, in the cache. */
    transcript(id, folder, values = {}) {
      const modified = new Date(values.at ?? time()).toISOString();
      cached.push({ sessionId: id, projectPath: folder, runtime: 'claude', summary: `Prompt of ${id}`, firstPrompt: `Prompt of ${id}`, messageCount: 1, created: modified, modified });
    },
    /** A live session. Without a transcript it is still starting. */
    live(id, projectPath, values = {}) {
      const { key = id, ...state } = values;
      activeSessions.set(key, { runtime: 'claude', projectPath, _openedAt: time(), ...state });
    },
    link(target, ...parts) {
      fs.rmSync(at(...parts), { recursive: true, force: true });
      fs.symlinkSync(target, at(...parts));
    },
  };

  const db = {
    getAllMeta: () => meta, getMeta: id => meta.get(id) || null,
    getAllCached: () => cached, getCachedSession: id => cached.find(row => row.sessionId === id) || null,
    getSetting: () => null, getAllFolderMeta: () => new Map(), setFolderMeta() {},
    listProjects: () => projectRows, getProject: id => projectRows.find(row => row.id === id) || null,
    listProjectFolders: id => folderRows.filter(row => row.projectId === id), listAllProjectFolders: () => folderRows,
    listTracks: id => trackRows.filter(row => row.projectId === id), listAllTracks: () => trackRows,
    listSchedules: () => [], setSessionLaunch() {}, countLaunchedBy: () => 0,
    squadMembers: squadId => [...meta.values()].filter(row => row.squadId === squadId),
  };
  const log = { error: (...args) => { throw new Error(args.map(String).join(' ')); }, info() {}, warn() {} };
  sessionCache.init({ PROJECTS_DIR: at('claude'), activeSessions, log, db });
  projects.init({ db, log, buildProjectsFromCache: sessionCache.buildProjectsFromCache, iconsDir: at('icons') });

  /** The rows of a project, as the dependency table says. */
  function listProjectSessions(projectId) {
    const node = projects.buildProjectTree(false).projects.find(project => project.id === projectId);
    return node ? [...node.sessions, ...node.tracks.flatMap(track => track.sessions)] : [];
  }
  const liveStates = () => sessionStates(activeSessions);
  const control = createSessionControl({
    launcher: {}, db, log,
    projects: {
      ...projects, listProjects: db.listProjects, listProjectFolders: db.listProjectFolders, listTracks: db.listTracks,
      listProjectSessions, hasSessions: () => false,
    },
    liveStates, liveState: id => liveStates().find(state => state.sessionId === id) || null,
    readTail: async () => ({ messages: [] }), stopSession: async () => ({ ok: true }),
    settingsFor: () => ({}), isCliEnabled: () => true, newId: () => 'squad',
  });

  /** The caller is a running session filed in `projectId`, whose own folder is in no project. */
  world.callFrom = (projectId) => {
    world.row('caller', { projectId });
    activeSessions.set('caller', { runtime: 'claude', projectPath: at('home'), projectId, _openedAt: Date.UTC(2025, 0, 1) });
  };
  world.list = async (args = { scope: 'project' }, caller = 'caller') => {
    const result = await control.call(caller, 'list_sessions', args);
    assert.equal(result.ok, true, result.error);
    return result.value;
  };
  /** What the app shows in a project, in the order the tool has always used: running first, then the most recent. */
  world.shownInApp = (projectId) => {
    const running = new Set(liveStates().filter(state => !state.exited).map(state => state.sessionId));
    return listProjectSessions(projectId)
      .filter(row => !row.archived && row.type !== 'terminal')
      .sort((a, b) => running.has(b.sessionId) - running.has(a.sessionId) || new Date(b.modified) - new Date(a.modified))
      .slice(0, 50)
      .map(row => row.sessionId);
  };
  return world;
}

/** Every kind of row there is. The result says which project the app shows each one in, or null. */
function addEveryKind(world, order) {
  const { at } = world;
  const shown = {};
  const add = (id, project, make) => { shown[id] = project; make(id); };
  const elsewhere = at('elsewhere');
  const attached = at('p1-attached');
  const src = at('p1', 'src');

  // Starting: no transcript yet. Until there is one, the live project comes before the saved one.
  for (const runtime of ['claude', 'codex', 'opencode']) {
    add(`${runtime}-filed`, 'p1', (id) => { world.live(id, elsewhere, { runtime, projectId: 'p1' }); world.row(id, { projectId: 'p1' }); });
    add(`${runtime}-by-folder`, 'p1', id => world.live(id, src, { runtime }));
    add(`${runtime}-filed-by-hand`, 'p1', (id) => { world.live(id, elsewhere, { runtime }); world.row(id, { projectId: 'p1' }); });
    add(`${runtime}-in-track`, 'p1', (id) => { world.live(id, elsewhere, { runtime, projectId: 'p1', trackId: 't1' }); world.row(id, { projectId: 'p1', trackId: 't1' }); });
    add(`${runtime}-moved-to-p2`, 'p1', (id) => { world.live(id, attached, { runtime, projectId: 'p1' }); world.row(id, { projectId: 'p2' }); });
    add(`${runtime}-taken-out`, 'p1', (id) => { world.live(id, attached, { runtime, projectId: 'p1' }); world.row(id, { projectId: null }); });
  }
  // A CLI that gets its id later: first under a temporary one, then under its own.
  for (const runtime of ['codex', 'opencode']) {
    const pendingLaunch = { tag: runtime === 'opencode' ? 'ses_demo' : 'switchboard_demo', spawnedAt: 1 };
    add(`${runtime}-temporary-filed`, 'p1', (id) => { world.live(id, attached, { runtime, projectId: 'p1', pendingLaunch }); world.row(id, { projectId: 'p1' }); });
    add(`${runtime}-temporary-by-folder`, 'p1', id => world.live(id, src, { runtime, pendingLaunch }));
    add(`${runtime}-temporary-moved`, 'p1', (id) => { world.live(id, attached, { runtime, projectId: 'p1', pendingLaunch }); world.row(id, { projectId: 'p2' }); });
    add(`${runtime}-real-filed`, 'p1', (id) => {
      world.live(id, attached, { key: `${id}-temporary`, realSessionId: id, runtime, projectId: 'p1' });
      world.row(id, { projectId: 'p1' });
    });
    add(`${runtime}-real-by-folder`, 'p1', id => world.live(id, src, { key: `${id}-temporary`, realSessionId: id, runtime }));
  }

  // Running, with a transcript: what is saved counts, not the live project.
  add('running-moved-to-p2', 'p2', (id) => { world.transcript(id, elsewhere); world.live(id, elsewhere, { projectId: 'p1' }); world.row(id, { projectId: 'p2' }); });
  add('running-taken-out', null, (id) => { world.transcript(id, elsewhere); world.live(id, elsewhere, { projectId: 'p1' }); world.row(id, {}); });
  add('running-worktree', 'p1', (id) => { world.transcript(id, path.join(src, 'worktree')); world.live(id, elsewhere); });

  // Ended: saved in a project, wherever the folder is.
  add('filed-elsewhere', 'p1', (id) => { world.transcript(id, elsewhere); world.row(id, { projectId: 'p1' }); });
  add('filed-in-another-root', 'p1', (id) => { world.transcript(id, at('p2', 'src')); world.row(id, { projectId: 'p1' }); });
  add('filed-in-p2-folder-in-p1', 'p2', (id) => { world.transcript(id, src); world.row(id, { projectId: 'p2' }); });
  add('in-track', 'p1', (id) => { world.transcript(id, elsewhere); world.row(id, { projectId: 'p1', trackId: 't1' }); });
  add('archived-project', 'old', (id) => { world.transcript(id, elsewhere); world.row(id, { projectId: 'old' }); });
  add('archived-project-folder-in-p1', 'old', (id) => { world.transcript(id, src); world.row(id, { projectId: 'old' }); });

  // Ended: in no project but by the folder, however it is written.
  add('by-root', 'p1', id => world.transcript(id, at('p1')));
  add('by-folder', 'p1', id => world.transcript(id, src));
  add('by-folder-as-written', 'p1', id => world.transcript(id, `${at('p2')}/../p1/./src/`));
  add('by-missing-folder', 'p1', id => world.transcript(id, at('p1', 'gone', 'deep')));
  add('by-p2-folder', 'p2', id => world.transcript(id, at('p2', 'src')));
  add('by-old-folder', 'old', id => world.transcript(id, at('old', 'src')));
  add('by-inner-folder', order.find(id => id === 'p1' || id === 'inner'), id => world.transcript(id, at('p1', 'inner', 'src')));
  add('attached-only', null, id => world.transcript(id, attached));
  add('similar-name', null, id => world.transcript(id, at('p1-similar')));
  add('nowhere', null, (id) => { world.transcript(id, elsewhere); world.row(id, { name: 'Named only' }); });

  // A project that no longer exists: the folder counts.
  add('deleted-inside', 'p1', (id) => { world.transcript(id, src); world.row(id, { projectId: 'deleted' }); });
  add('deleted-outside', null, (id) => { world.transcript(id, elsewhere); world.row(id, { projectId: 'deleted' }); });

  // The same time, so that only the order of the rows decides.
  const same = { at: Date.UTC(2025, 5, 1) };
  for (const id of ['tie-b', 'tie-a', 'tie-c']) add(id, 'p1', () => world.transcript(id, src, same));

  // Never listed: an archived session and a plain terminal.
  world.transcript('archived-session', src);
  world.row('archived-session', { projectId: 'p1', archived: 1 });
  world.live('terminal', src, { isPlainTerminal: true, projectId: 'p1' });
  return shown;
}

for (const order of [['p1', 'inner', 'p2', 'old'], ['old', 'p2', 'inner', 'p1']]) {
  test(`without links the list is what the app shows, for every kind of session (${order.join(', ')})`, async (t) => {
    const world = startWorld(t, order);
    const shown = addEveryKind(world, order);
    for (const projectId of order) {
      world.callFrom(projectId);
      const listed = await world.list();
      const ids = listed.map(session => session.sessionId);
      assert.deepEqual(ids, world.shownInApp(projectId), `${projectId}: the app's sessions, in the order of before`);
      const expected = ['caller', ...Object.keys(shown).filter(id => shown[id] === projectId)];
      assert.deepEqual([...ids].sort(), expected.sort(), `${projectId}: where each one is`);
      assert.deepEqual([...new Set(listed.map(session => session.projectId))], [projectId]);
    }
  });
}

/** p1's and p2's sessions, saved in them or there by their folder, and one that is in no project. */
function addSessions(world) {
  world.transcript('p1-filed', world.at('home'));
  world.row('p1-filed', { projectId: 'p1' });
  world.transcript('p1-by-folder', world.at('p1'));
  world.transcript('p2-filed', world.at('p2'));
  world.row('p2-filed', { projectId: 'p2' });
  world.transcript('p2-SECRET-PROMPT', world.at('p2'));
  world.transcript('no-project-SECRET-PROMPT', world.at('elsewhere'));
  world.callFrom('p1');
}

const LINK_CASES = [
  ["p1's root becomes a link to p2, with p1 first", ['p1', 'p2'], world => world.link(world.at('p2'), 'p1')],
  ["p1's root becomes a link to the parent of all the folders, with p1 first", ['p1', 'p2'], world => world.link(world.at(), 'p1')],
  ["p1's root becomes a link to the parent of all the folders, with p2 first", ['p2', 'p1'], world => world.link(world.at(), 'p1')],
  ["the folder of a session in no project becomes a link to p1's root", ['p1', 'p2'], world => world.link(world.at('p1'), 'elsewhere')],
];

for (const [change, order, makeLink] of LINK_CASES) {
  test(`a link does not add sessions: ${change}`, needsLinks, async (t) => {
    const world = startWorld(t, order);
    addSessions(world);
    const own = ['caller', 'p1-by-folder', 'p1-filed'];
    assert.deepEqual((await world.list()).map(session => session.sessionId).sort(), own, 'before the link');
    makeLink(world);
    const listed = await world.list();
    assert.deepEqual(listed.map(session => session.sessionId).sort(), own);
    assert.doesNotMatch(JSON.stringify(listed), /SECRET/);
  });
}

test('a caller in no project, in a folder that becomes a link to p2, lists nothing of p2', needsLinks, async (t) => {
  const world = startWorld(t, ['p1', 'p2']);
  addSessions(world);
  world.live('unfiled', world.at('work', 'sub'));
  world.link(world.at('p2'), 'work', 'sub');
  assert.deepEqual(await world.list({ scope: 'project' }, 'unfiled'), []);
  const [self] = await world.list({}, 'unfiled');
  assert.deepEqual([self.sessionId, self.projectId, self.projectName], ['unfiled', null, null]);
});

test('the sessions left out do not count towards the 50 listed', needsLinks, async (t) => {
  const world = startWorld(t, ['p1', 'p2']);
  for (let n = 0; n < 55; n += 1) {
    world.transcript(`own-${n}`, world.at('home'));
    world.row(`own-${n}`, { projectId: 'p1' });
  }
  for (let n = 0; n < 60; n += 1) world.transcript(`p2-SECRET-${n}`, world.at('p2')); // more recent than all of p1's
  world.callFrom('p1');
  world.link(world.at('p2'), 'p1');
  const listed = (await world.list()).map(session => session.sessionId);
  // The caller runs, so it comes first. Then the 49 most recent of p1.
  assert.deepEqual(listed, ['caller', ...Array.from({ length: 49 }, (_, n) => `own-${54 - n}`)]);
});
