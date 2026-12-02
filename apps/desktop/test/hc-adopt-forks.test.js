const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const transitions = require('../session-transitions');

// adoptHcSessions as main.js has it, with stubs for what is outside it.
const source = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
const code = source.slice(source.indexOf('/** The .jsonl files of a Claude project folder'), source.indexOf("ipcMain.handle('get-terminal-engine'"));

/** What herdr-core keeps for a terminal: labels, changed by relabel as hc-engine.js does. */
function fakePty(labels, { relabelFails = false } = {}) {
  const pty = {
    labels: { ...labels }, relabelled: [],
    relabel(changes) {
      if (relabelFails) throw new Error('hc is gone');
      this.relabelled.push(changes);
      for (const [k, v] of Object.entries(changes)) {
        if (v === '' || v === null || v === undefined) delete this.labels[k]; else this.labels[k] = String(v);
      }
    },
  };
  return pty;
}

/** Adopt `records` with the given project folder contents and cached rows. */
async function adopt(records, { transcripts = [], cached = [], projectFolder = '-Users-demo-app', relabelFails = false } = {}) {
  const projectsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-hc-forks-'));
  fs.mkdirSync(path.join(projectsDir, projectFolder));
  for (const id of transcripts) fs.writeFileSync(path.join(projectsDir, projectFolder, id + '.jsonl'), '');
  const active = new Map();
  const ptys = new Map();
  const logged = [];
  const toOpencode = []; // what opencode-tools.js is given
  try {
    const context = vm.createContext({
      path, fs, process: { platform: 'darwin' },
      PROJECTS_DIR: projectsDir, DEFAULT_HARNESS: 'claude',
      readHead: () => '',
      encodeProjectPath: p => p.replace(/\//g, '-'),
      getHarness: id => ({ id }),
      getMeta: () => null,
      getCachedSession: id => (cached.includes(id) ? { sessionId: id } : null),
      createTerminalActivity: opts => ({ opts }),
      startTerminalActivitySweep: () => {},
      activeSessions: active,
      claimSessionId: transitions.claimSessionId,
      wireSessionPty() {},
      opencodeTools: { adopted: (id, session, labels) => toOpencode.push([id, session, labels]) },
      knowledge: { sessionLaunch: () => ({}) }, // the code graph's server for OpenCode (knowledge.test.js)
      log: { info() {}, error: (...args) => logged.push(args) },
      hcEngine: {
        list: async () => records,
        adopt: async (record) => { const pty = fakePty(record.labels, { relabelFails }); ptys.set(record.labels.sid, pty); return pty; },
      },
    });
    vm.runInContext(code, context);
    await context.adoptHcSessions();
  } finally { fs.rmSync(projectsDir, { recursive: true, force: true }); }
  return { active, ptys, logged, toOpencode };
}

const record = (labels) => ({ address: 't1', cwd: '/Users/demo/app', labels: { app: 'switchboard', kind: 'cli', projectPath: '/Users/demo/app', ...labels } });
// Objects made inside the vm context are of another realm.
const plain = value => JSON.parse(JSON.stringify(value));
const OLD_LABELS = { forkFrom: 'A', pendingTag: '', pendingSpawnedAt: '4000' };

test('a Claude session whose id has a transcript is not waiting, and its old labels are cleared', async () => {
  const { active, ptys } = await adopt([record({ sid: 'real-1', runtime: 'claude', ...OLD_LABELS })], { transcripts: ['real-1'] });
  const s = active.get('real-1');
  assert.equal(s.pendingLaunch, null);
  assert.equal(s.forkFrom, 'A');
  assert.deepEqual(plain(ptys.get('real-1').relabelled), [{ pendingTag: '', pendingSpawnedAt: '' }]);
  assert.equal(ptys.get('real-1').labels.pendingSpawnedAt, undefined);
});

test('a Claude session whose id has only a cached row is not waiting either', async () => {
  const { active, ptys } = await adopt([record({ sid: 'real-2', runtime: 'claude', ...OLD_LABELS })], { cached: ['real-2'] });
  assert.equal(active.get('real-2').pendingLaunch, null);
  assert.deepEqual(plain(ptys.get('real-2').relabelled), [{ pendingTag: '', pendingSpawnedAt: '' }]);
});

test('a Claude fork under its temporary id, with neither, still waits and keeps its labels', async () => {
  const { active, ptys } = await adopt([record({ sid: 'temp-3', runtime: 'claude', ...OLD_LABELS })], { transcripts: ['somebody-else'], cached: ['other'] });
  const s = active.get('temp-3');
  assert.deepEqual({ ...s.pendingLaunch }, { tag: null, forkFrom: 'A', projectPath: '/Users/demo/app', spawnedAt: 4000 });
  assert.deepEqual(ptys.get('temp-3').relabelled, []);
  assert.equal(ptys.get('temp-3').labels.pendingSpawnedAt, '4000');
});

test('Codex and OpenCode sessions are adopted as before, even with a transcript or a row of that id', async () => {
  const { active, ptys, logged, toOpencode } = await adopt([
    record({ sid: 'cx', runtime: 'codex', pendingTag: 'switchboard_cx', pendingSpawnedAt: '4000' }),
    record({ sid: 'oc', runtime: 'opencode', pendingTag: 'ses_oc', pendingSpawnedAt: '5000' }),
  ], { transcripts: ['cx', 'oc'], cached: ['cx', 'oc'] });
  assert.equal(active.get('cx').pendingLaunch.spawnedAt, 4000);
  assert.equal(active.get('oc').pendingLaunch.spawnedAt, 5000);
  assert.deepEqual(ptys.get('cx').relabelled, []);
  assert.deepEqual(ptys.get('oc').relabelled, []);
  // Only OpenCode's gets its tools back, from opencode-tools.js, with its labels.
  assert.deepEqual(toOpencode.map(([id, session, labels]) => [id, session === active.get(id), labels.pendingTag]), [['oc', true, 'ses_oc']]);
  assert.deepEqual(logged, []);
});

test('an error while clearing the labels does not stop the adoption', async () => {
  const { active, logged } = await adopt([record({ sid: 'real-4', runtime: 'claude', ...OLD_LABELS })], { transcripts: ['real-4'], relabelFails: true });
  const s = active.get('real-4');
  assert.ok(s, 'adopted');
  assert.equal(s.pendingLaunch, null);
  assert.equal(logged.length, 1);
});

// From the detector's claim, through the labels, to adoption.

const line = entry => JSON.stringify(entry) + '\n';
const forkOf = (id, source) => ({ type: 'user', sessionId: id, forkedFrom: { sessionId: source }, message: 'hi' });

test('a fork the detector claimed is not waiting when adopted from its labels, and blocks nobody', async () => {
  const folder = '-Users-demo-app';
  const projectsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-hc-chain-'));
  try {
    fs.mkdirSync(path.join(projectsDir, folder));
    // 1. A fork waiting for its id, as open-terminal labelled it.
    const pty = fakePty({ app: 'switchboard', sid: 'tmp-w', kind: 'cli', runtime: 'claude', projectPath: '/Users/demo/app', forkFrom: 'A', pendingSpawnedAt: '4000' });
    const waiting = { exited: false, isPlainTerminal: false, projectFolder: folder, knownJsonlFiles: new Set(), forkFrom: 'A',
      pendingLaunch: { tag: null, forkFrom: 'A', spawnedAt: 4000 }, pty };
    const active = new Map([['tmp-w', waiting]]);
    transitions.init({ PROJECTS_DIR: projectsDir, activeSessions: active, log: { info() {}, debug() {}, error() {} }, rekeyMcpServer() {} });
    fs.writeFileSync(path.join(projectsDir, folder, 'X.jsonl'), [
      { type: 'mode', mode: 'normal', sessionId: 'X' }, { type: 'file-history-snapshot', messageId: 'm1', snapshot: {} },
      { type: 'user', sessionId: 'X', message: 'hi' },
    ].map(line).join(''));
    // 2. The detector gives it its id.
    transitions.detectSessionTransitions(folder);
    assert.equal(waiting.realSessionId, 'X');
    assert.equal(waiting.pendingLaunch, null);
    assert.equal(pty.labels.sid, 'X');
    assert.equal(pty.labels.pendingSpawnedAt, undefined);
    assert.equal(pty.labels.pendingTag, undefined);

    // 3. After a restart, adopted from those labels (no transcript or row to help).
    const { active: adopted } = await adopt([{ address: 't1', cwd: '/Users/demo/app', labels: pty.labels }]);
    const fork = adopted.get('X');
    assert.equal(fork.pendingLaunch, null, 'it does not wait');
    assert.equal(fork.forkFrom, 'A');

    // 4. Its source forks inside its CLI, and a new fork of the same source gets its own transcript.
    for (const order of ['source first', 'fork first']) {
      const base = { exited: false, isPlainTerminal: false, projectFolder: folder };
      const source = { ...base, knownJsonlFiles: new Set() };
      const identified = { ...base, forkFrom: 'A', pendingLaunch: null, knownJsonlFiles: new Set(['X.jsonl']) };
      const entries = order === 'source first' ? [['A', source], ['X', identified]] : [['X', identified], ['A', source]];

      let rekeyed = [];
      let map = new Map(entries);
      transitions.init({ PROJECTS_DIR: projectsDir, activeSessions: map, log: { info() {}, debug() {}, error() {} }, rekeyMcpServer() {},
        rekeySessionLaunch: (...args) => (rekeyed.push(args)) });
      fs.writeFileSync(path.join(projectsDir, folder, 'X2.jsonl'), line(forkOf('X2', 'A')));
      transitions.detectSessionTransitions(folder);
      assert.equal(source.realSessionId, 'X2', `${order}: the source gets its own fork`);
      assert.equal(map.get('X'), identified, `${order}: the claimed fork keeps its id`);
      assert.deepEqual(rekeyed, [['A', 'X2']]);
      fs.rmSync(path.join(projectsDir, folder, 'X2.jsonl'));

      const source2 = { ...base, knownJsonlFiles: new Set() };
      const waiting2 = { ...base, forkFrom: 'A', pendingLaunch: { forkFrom: 'A', spawnedAt: 0 }, knownJsonlFiles: new Set() };
      const entries2 = order === 'source first' ? [['A', source2], ['X', identified], ['tmp-w2', waiting2]] : [['tmp-w2', waiting2], ['X', identified], ['A', source2]];
      map = new Map(entries2);
      rekeyed = [];
      transitions.init({ PROJECTS_DIR: projectsDir, activeSessions: map, log: { info() {}, debug() {}, error() {} }, rekeyMcpServer() {},
        rekeySessionLaunch: (...args) => (rekeyed.push(args)) });
      fs.writeFileSync(path.join(projectsDir, folder, 'X3.jsonl'), line(forkOf('X3', 'A')));
      transitions.detectSessionTransitions(folder);
      assert.equal(waiting2.realSessionId, 'X3', `${order}: the new fork gets its transcript`);
      assert.equal(source2.realSessionId, undefined);
      assert.equal(map.get('A'), source2);
      assert.equal(map.get('X'), identified);
      assert.deepEqual(rekeyed, [['tmp-w2', 'X3']]);
      fs.rmSync(path.join(projectsDir, folder, 'X3.jsonl'));
    }
  } finally { fs.rmSync(projectsDir, { recursive: true, force: true }); }
});

// A fork an older build started under a temporary id, kept running by herdr-core.

test('an older build\'s fork adopted from herdr-core still waits, and gets its id from the file the CLI writes', async () => {
  const folder = '-Users-demo-app';
  const labels = { app: 'switchboard', sid: 'tmp-old', kind: 'cli', runtime: 'claude', projectPath: '/Users/demo/app', forkFrom: 'A', pendingSpawnedAt: '4000' };
  const { active: adopted } = await adopt([{ address: 't1', cwd: '/Users/demo/app', labels }]);
  const fork = adopted.get('tmp-old');
  assert.ok(fork.pendingLaunch, 'a temporary id with no transcript or row waits');

  const projectsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-hc-old-'));
  try {
    fs.mkdirSync(path.join(projectsDir, folder));
    // What claude 2.1.332 writes for a fork: its own id on every row, snapshots without one, no forkedFrom.
    const rows = [
      { type: 'mode', mode: 'normal', sessionId: 'X' }, { type: 'permission-mode', permissionMode: 'default', sessionId: 'X' },
      { type: 'file-history-snapshot', messageId: 'm1', snapshot: {} }, { type: 'user', sessionId: 'X', message: 'hi' },
    ];
    fs.writeFileSync(path.join(projectsDir, folder, 'X.jsonl'), rows.map(line).join(''));
    const source = { exited: false, isPlainTerminal: false, projectFolder: folder, knownJsonlFiles: new Set() };
    fork.knownJsonlFiles = new Set();
    const map = new Map([['A', source], ['tmp-old', fork]]);
    const rekeyed = [];
    transitions.init({ PROJECTS_DIR: projectsDir, activeSessions: map, log: { info() {}, debug() {}, error() {} }, rekeyMcpServer() {},
      rekeySessionLaunch: (...args) => rekeyed.push(args) });
    transitions.detectSessionTransitions(folder);
    assert.equal(fork.realSessionId, 'X');
    assert.equal(map.get('X'), fork);
    assert.equal(source.realSessionId, undefined, 'its source stays');
    assert.deepEqual(rekeyed, [['tmp-old', 'X']]);
  } finally { fs.rmSync(projectsDir, { recursive: true, force: true }); }
});
