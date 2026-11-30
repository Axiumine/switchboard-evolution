const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const transitions = require('../session-transitions');

const line = entry => JSON.stringify(entry) + '\n';

/** One live Claude session in a folder, and the folder's projects dir to write a new transcript into. */
function setup(sessionExtra = {}, ctxExtra = {}) {
  const projectsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-transitions-'));
  const folder = '-Users-demo-app';
  fs.mkdirSync(path.join(projectsDir, folder));
  const session = { exited: false, isPlainTerminal: false, projectFolder: folder, knownJsonlFiles: new Set(), ...sessionExtra };
  const activeSessions = new Map([['launch-key', session]]);
  const calls = [];
  transitions.init({
    PROJECTS_DIR: projectsDir, activeSessions,
    log: { info() {}, debug() {}, error: (...args) => calls.push(['error', ...args]) },
    rekeyMcpServer: (...args) => calls.push(['rekeyMcpServer', ...args]),
    ...ctxExtra,
  });
  const write = (id, ...entries) => fs.writeFileSync(path.join(projectsDir, folder, id + '.jsonl'), entries.map(line).join(''));
  return { session, activeSessions, calls, write, folder, cleanup: () => fs.rmSync(projectsDir, { recursive: true, force: true }) };
}

test('a fork moves the launch data of its launch key onto the new id', () => {
  const rekeyed = [];
  const t = setup({ forkFrom: 'source' }, { rekeySessionLaunch: (...args) => rekeyed.push(args) });
  try {
    t.write('forked-id', { type: 'user', sessionId: 'source', forkedFrom: { sessionId: 'source' }, message: 'hi' });
    transitions.detectSessionTransitions(t.folder);
    assert.equal(t.session.realSessionId, 'forked-id');
    assert.deepEqual(rekeyed, [['launch-key', 'forked-id']]);
    assert.equal(t.activeSessions.get('forked-id'), t.session);
  } finally { t.cleanup(); }
});

test('an accepted plan moves the launch data onto the new id too', () => {
  const rekeyed = [];
  const t = setup({}, { rekeySessionLaunch: (...args) => rekeyed.push(args) });
  try {
    // The old transcript ends in ExitPlanMode; the new one shares its slug and starts from the plan.
    t.write('launch-key', { type: 'assistant', slug: 'calm-river', message: 'ExitPlanMode' });
    t.session.knownJsonlFiles = new Set(['launch-key.jsonl']);
    t.write('plan-id', { type: 'user', slug: 'calm-river', planContent: 'the plan', sessionId: 'plan-id' });
    transitions.detectSessionTransitions(t.folder);
    assert.equal(t.session.realSessionId, 'plan-id');
    assert.deepEqual(rekeyed, [['launch-key', 'plan-id']]);
  } finally { t.cleanup(); }
});

test('a launch that cannot be moved does not stop the assignment copy or the event', () => {
  const t = setup({ forkFrom: 'source' }, {
    rekeySessionLaunch: () => { throw new Error('database is locked'); },
    copySessionAssignment: (...args) => { t.calls.push(['copySessionAssignment', ...args]); return true; },
  });
  try {
    const { addSink } = require('../broadcast');
    const events = [];
    const remove = addSink((channel, args) => events.push([channel, ...args]));
    t.write('forked-id', { type: 'user', sessionId: 'source', forkedFrom: { sessionId: 'source' }, message: 'hi' });
    try { transitions.detectSessionTransitions(t.folder); } finally { remove(); }
    assert.equal(t.session.realSessionId, 'forked-id');
    assert.deepEqual(events, [['session-forked', 'launch-key', 'forked-id']]);
    assert.ok(t.calls.some(c => c[0] === 'copySessionAssignment' && c[1] === 'launch-key' && c[2] === 'forked-id'));
    assert.ok(t.calls.some(c => c[0] === 'error' && /launch/.test(String(c[1]))), 'the failure is logged');
  } finally { t.cleanup(); }
});

test('detection works without the launch move, as before', () => {
  const t = setup({ forkFrom: 'source' });
  try {
    t.write('forked-id', { type: 'user', sessionId: 'source', forkedFrom: { sessionId: 'source' }, message: 'hi' });
    assert.doesNotThrow(() => transitions.detectSessionTransitions(t.folder));
    assert.equal(t.session.realSessionId, 'forked-id');
  } finally { t.cleanup(); }
});
