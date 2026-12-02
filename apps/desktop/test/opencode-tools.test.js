// Switchboard's tools for OpenCode sessions as the app runs them
// (opencode-tools.js): which launches use the script, what a session holds
// while it runs, and what happens when it ends, is picked up again, moves, or
// its folder's setting changes. The service, the host, the launch preparation,
// OpenCode's database and the timers are fakes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createOpencodeTools, serverName, NEED_VERSION, NOT_STARTED } = require('../opencode-tools');
const { INSTRUCTIONS } = require('../session-control-tools');

const HOME = '/Users/demo';
const APP = '/Users/demo/app';
const STATE_HOME = '/Users/demo/.local/state'; // the app's own idea of where the service is registered
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); };

function fakeTimers() {
  let now = 0;
  const pending = new Set();
  return {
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

/** A session as open-terminal keeps it. */
const liveSession = (projectPath = APP, extra = {}) => ({ projectPath, runtime: 'opencode', exited: false, pty: { relabel(labels) { this.labels = { ...this.labels, ...labels }; } }, ...extra });

/** `texts` has the OpenCode ids whose text the app wrote, as the database keeps them (db.js opencodeText). */
function makeTools(t, {
  settings = {}, platform = 'darwin', support = 'yes', folders = {}, discovered = () => true, texts = new Set(), answer = null, version = '2.4.3',
  reason = 'missing', registered = discovered, hangs = null,
} = {}) {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oc-tools-')));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const events = [];
  const record = [];
  const hosts = [];
  const services = [];
  const sessions = new Map();
  const prepared = [];
  const log = { lines: [] };
  for (const level of ['info', 'warn', 'error', 'debug']) log[level] = (...args) => log.lines.push(args.map(String).join(' '));
  const timers = fakeTimers();
  const isReady = new Map(); // folder → a promise ready() resolves with, else true at once
  const refused = []; // what open-terminal's caller is no longer there to hear: (key, session, sentence)
  const graphs = []; // the code graph of each service (opencode-graph.js), with what it was asked
  const tools = createOpencodeTools({
    dataDir, home: HOME, env: {}, platform, timers, log, refuse: (...args) => refused.push(args),
    hasRegistration: () => registered(),
    texts: { has: id => texts.has(id), set: (id, written) => (written ? texts.add(id) : texts.delete(id)) },
    harness: () => ({
      parentSessionId: id => ({ ses_child: 'ses_a' }[id] ?? null),
      sessionFolder: id => folders[id] ?? APP,
    }),
    handleRpc: async () => null,
    checkCaller: id => ({ ok: true, callerId: id }),
    settingsFor: folder => ({ agentSessions: settings[folder] ?? true }),
    sessions,
    emit: (...event) => events.push(event),
    realpath: folder => (folder.endsWith('-link') ? folder.slice(0, -5) : folder),
    makeService({ stateHome }) {
      const service = {
        stateHome,
        discoveries: 0,
        async discover({ signal } = {}) {
          service.discoveries += 1;
          if (hangs?.discover) return new Promise((resolve) => { signal?.addEventListener('abort', () => resolve({ ok: false, reason: 'unreachable' })); });
          return discovered() ? { ok: true, id: 'svc', version } : { ok: false, reason };
        },
        async supportsClientMcp() { return support; },
        async request(method, apiPath, { directory, body, signal } = {}) {
          record.push([method, apiPath, directory, body?.value ?? null]);
          if (signal?.aborted) return { status: 0, body: null };
          return answer?.(method, apiPath, { directory, body, signal }) ?? { status: 204, body: null };
        },
      };
      services.push(service);
      return service;
    },
    makeHost({ service, callerOf, name }) {
      const host = {
        service, callerOf, name, held: new Map(),
        retain(folder, holder) { const real = folder.endsWith('-link') ? folder.slice(0, -5) : folder; record.push(['retain', real]); host.held.set(`${real} ${holder}`, true); return real; },
        release(folder, holder) { record.push(['release', folder]); host.held.delete(`${folder} ${holder}`); },
        ready: folder => isReady.get(folder) ?? Promise.resolve(support === 'yes'),
        serverName: () => name,
        close() { record.push(['close']); },
      };
      hosts.push(host);
      return host;
    },
    makeGraph({ service, registered }) {
      const graph = {
        service, registered, calls: [],
        ensure(folder, server) { graph.calls.push(['ensure', folder, server]); return Promise.resolve('added'); },
        release(folder) { graph.calls.push(['release', folder]); },
        remove(folder) { graph.calls.push(['remove', folder]); return Promise.resolve(true); },
        close() { graph.calls.push(['close']); },
      };
      graphs.push(graph);
      return graph;
    },
    prepare(input, deps) {
      const entry = { input, deps, result: null };
      entry.done = new Promise((resolve) => { entry.finish = resolve; });
      prepared.push(entry);
      return entry.done;
    },
  });
  return { tools, dataDir, events, record, hosts, services, sessions, prepared, log, timers, isReady, texts, refused, graphs };
}

/** What open-terminal does for an OpenCode session: plan, start, then register it. */
function launch(made, { key = 'temp-1', launchId = 'ses_new', projectPath = APP, isNew = true, options = {}, shell = '/bin/zsh', choice, graph } = {}) {
  const plan = made.tools.plan({ launchId, projectPath, isNew, options, shell, choice, graph });
  if (plan.error) return { plan };
  // As open-terminal has it: a new session waits for OpenCode's row.
  const session = liveSession(projectPath, { pendingLaunch: isNew ? { tag: launchId } : null });
  made.sessions.set(key, session);
  const waited = made.tools.started(key, session, plan);
  return { plan, session, waited };
}

// --- The name ---

test("the server's name: switchboard_evolution with the default data folder, with 6 hex digits of its SHA-1 for any other", () => {
  assert.equal(serverName(path.join(HOME, '.switchboard'), HOME), 'switchboard_evolution');
  const other = path.join(HOME, '.switchboard-dev');
  const digits = crypto.createHash('sha1').update(other).digest('hex').slice(0, 6);
  assert.equal(serverName(other, HOME), `switchboard_evolution_${digits}`);
  assert.match(serverName(other, HOME), /^switchboard_evolution_[0-9a-f]{6}$/);
  assert.notEqual(serverName('/Users/demo/b', HOME), serverName('/Users/demo/c', HOME), 'two copies do not take each other\'s calls');
});

// --- Which launches use the script ---

test('a session with the tools on starts through the script, in a new launch folder', (t) => {
  const made = makeTools(t);
  const plan = made.tools.plan({ launchId: 'ses_new', projectPath: APP, isNew: true, options: {}, shell: '/bin/zsh' });
  assert.deepEqual([plan.mode, plan.tools, plan.openCodeId], ['optional', true, 'ses_new']);
  assert.equal(plan.script, path.join(made.dataDir, 'opencode-launch', 'opencode-launch.sh'));
  assert.equal(path.dirname(plan.launchFolder), path.join(made.dataDir, 'opencode-launch'));
  assert.equal(fs.statSync(plan.launchFolder).isDirectory(), true);
  const text = made.tools.command(plan, { shell: '/bin/zsh', binary: 'opencode', args: ['--session', 'ses_new'], customArgs: '', preLaunchCmd: '' });
  assert.match(text, /\/bin\/sh '.*opencode-launch\.sh' '.*' optional opencode "\$@"/);
  made.tools.discard(plan);
  assert.equal(fs.existsSync(plan.launchFolder), false, 'a start that fails leaves nothing');
});

test('with the tools off, or where the script cannot be used, nothing is made and the command stays as it is', (t) => {
  const made = makeTools(t, { settings: { [APP]: false } });
  const off = made.tools.plan({ launchId: 'ses_a', projectPath: APP, isNew: true, options: {}, shell: '/bin/zsh' });
  assert.deepEqual([off.tools, off.script, off.launchFolder], [false, null, null]);
  const on = makeTools(t);
  for (const [shell, options] of [['/opt/none/fish', {}], ['/bin/zsh', { customArgs: '--standalone' }]]) {
    const plan = on.tools.plan({ launchId: 'ses_a', projectPath: APP, isNew: true, options, shell });
    assert.deepEqual([plan.script, plan.launchFolder], [null, null], shell);
  }
  const windows = makeTools(t, { platform: 'win32' });
  assert.deepEqual(windows.tools.plan({ launchId: 'ses_a', projectPath: 'C:\\app', isNew: true, options: {}, shell: 'C:\\x\\powershell.exe' }).tools, false);
  assert.equal(fs.existsSync(path.join(made.dataDir, 'opencode-launch')), false);
  assert.equal(fs.existsSync(path.join(on.dataDir, 'opencode-launch')), false);
});

test('a chosen model or effort makes the start required; where the script cannot be used, it is refused before it starts', (t) => {
  const made = makeTools(t, { settings: { [APP]: false } });
  const plan = made.tools.plan({ launchId: 'ses_a', projectPath: APP, isNew: true, options: { opencodeModel: 'p/m', opencodeEffort: 'high' }, shell: '/bin/zsh' });
  assert.deepEqual([plan.mode, plan.model, plan.variant, plan.tools], ['required', 'p/m', 'high', false]);
  assert.ok(plan.script);
  for (const [shell, options] of [['/opt/none/fish', { opencodeModel: 'p/m' }], ['/bin/zsh', { opencodeEffort: 'high', customArgs: '--server' }]]) {
    assert.deepEqual(made.tools.plan({ launchId: 'ses_a', projectPath: APP, isNew: true, options, shell }), { error: NOT_STARTED });
  }
  assert.equal(NOT_STARTED, 'Switchboard could not set the model for this OpenCode session, so it was not started.');
});

// --- A launch ---

test('at the launch the id is tracked at once, before any re-key, and the preparation gets what it needs', async (t) => {
  const made = makeTools(t);
  const { session, waited, plan } = launch(made);
  assert.equal(waited, null, 'an optional start is not waited for');
  const [{ input, deps }] = made.prepared;
  assert.deepEqual({ ...input, signal: undefined }, {
    launchFolder: plan.launchFolder, openCodeId: 'ses_new', directory: APP, isNew: true, tools: true, graph: false,
    model: undefined, variant: undefined, asked: { model: undefined, variant: undefined }, isChecked: false, checkedIn: null, deadlineMs: 2500, signal: undefined,
  });
  // The call of a session that OpenCode knows by its chosen id, while the app still has it under its temporary key.
  const link = deps.connect('/Users/demo/.local/state');
  const [host] = made.hosts;
  assert.equal(link.attach(APP), APP);
  assert.deepEqual(session.opencode.folders, [APP]);
  assert.deepEqual(host.callerOf({ 'ai.opencode/sessionID': 'ses_new' }, APP), { ok: true, callerId: 'temp-1' });
  assert.deepEqual(host.callerOf({ 'ai.opencode/sessionID': 'ses_child' }, APP), { ok: false, error: 'This session was not started by Switchboard, so it cannot use these tools.' });
  assert.equal(link.instructions(APP), `${INSTRUCTIONS}\n- In OpenCode's Code Mode, these tools are under tools.${host.name}; otherwise their names start with ${host.name}_.`);
  assert.equal(session.pty.labels.opencodeState, '/Users/demo/.local/state', 'herdr-core keeps where the service is');
});

test('a launch whose preparation failed still connects its folder: the tools arrive at a later step', async (t) => {
  const made = makeTools(t);
  const { session } = launch(made, { key: 'ses_r', launchId: 'ses_r', isNew: false });
  made.prepared[0].deps.connect('/Users/demo/state'); // the script said where the service is
  made.prepared[0].finish({ ok: false, error: 'the service was not found in time' });
  await settle();
  assert.deepEqual(made.record.map(step => step.slice(0, 2)), [['retain', APP], ['PUT', '/api/experimental/session/ses_r/instructions/entries/switchboard']]);
  assert.equal(made.services[0].stateHome, '/Users/demo/state');
  assert.deepEqual(session.opencode.folders, [APP]);
  // Not for one that ended meanwhile.
  const ended = makeTools(t);
  const gone = launch(ended, { key: 'ses_e', launchId: 'ses_e', isNew: false });
  ended.tools.exited(gone.session);
  ended.prepared[0].finish({ ok: false, error: 'the session ended' });
  await settle();
  assert.deepEqual(ended.record, []);
});

test('a required start is waited for; its deadline is longer', async (t) => {
  const made = makeTools(t);
  const { waited } = launch(made, { options: { opencodeModel: 'p/m' } });
  assert.equal(made.prepared[0].input.deadlineMs, 9500);
  made.prepared[0].finish({ ok: false, error: 'the tools were not ready in time' });
  assert.deepEqual(await waited, { ok: false, error: NOT_STARTED }, 'the sentence for the agent; the reason is in the log');
  await settle();
  assert.deepEqual(made.record, [], 'a required start that failed connects nothing: it ends');
  assert.match(made.log.lines.at(-1), /temp-1: not started: the tools were not ready in time/);
});

test("the tools' version is said once for each service", async (t) => {
  const made = makeTools(t);
  launch(made, { key: 'a' });
  launch(made, { key: 'b' });
  for (const { deps } of made.prepared) deps.connect('/Users/demo/.local/state').tooOld();
  assert.deepEqual(made.events, [['terminal-notification', 'a', NEED_VERSION, null]]);
  assert.equal(NEED_VERSION, "Switchboard's tools need OpenCode 2.4.1 or newer.");
});

test('without the script, the folder is still connected: the tools come at a later step', async (t) => {
  const made = makeTools(t);
  const { session } = launch(made, { key: 'ses_old', launchId: 'ses_old', isNew: false, shell: '/opt/none/fish' });
  await settle();
  assert.deepEqual(made.prepared, []);
  assert.deepEqual(made.record.map(step => step.slice(0, 3)), [['retain', APP], ['PUT', '/api/experimental/session/ses_old/instructions/entries/switchboard', APP]]);
  assert.ok(made.record[1][3].startsWith(INSTRUCTIONS));
  assert.deepEqual(session.opencode.folders, [APP]);
});

test('a new session without the script gets its instructions once OpenCode has it, at its re-key', async (t) => {
  const made = makeTools(t);
  const { session } = launch(made, { shell: '/opt/none/fish' });
  await settle();
  assert.equal(made.record.filter(step => step[0] === 'PUT').length, 0, 'not before it exists');
  made.sessions.delete('temp-1');
  made.sessions.set('ses_new', Object.assign(session, { realSessionId: 'ses_new', pendingLaunch: null }));
  made.tools.rekey('temp-1', 'ses_new');
  await settle();
  assert.deepEqual(made.record.filter(step => step[0] === 'PUT').map(step => step[1]), ['/api/experimental/session/ses_new/instructions/entries/switchboard']);
  assert.deepEqual(made.hosts[0].callerOf({ 'ai.opencode/sessionID': 'ses_new' }, APP), { ok: true, callerId: 'ses_new' });
});

// --- Fix round 1 ---

test('turned off: every later call hears that the tools are off, not that the session is not open', async (t) => {
  const settings = {};
  const made = makeTools(t, { settings });
  launch(made, { key: 'ses_a', launchId: 'ses_a', isNew: false });
  made.prepared[0].deps.connect('/Users/demo/.local/state').attach(APP);
  const [host] = made.hosts;
  assert.equal(host.callerOf({ 'ai.opencode/sessionID': 'ses_a' }, APP).ok, true);
  settings[APP] = false;
  made.tools.settingsChanged();
  assert.deepEqual(host.callerOf({ 'ai.opencode/sessionID': 'ses_a' }, APP), { ok: false, error: "Switchboard's tools are turned off for this folder." });
});

test('a resumed session whose text was not written in time gets it once its connection is there', async (t) => {
  for (const failure of ['the tools were not ready in time', 'the service answered 500 to the instructions']) {
    const made = makeTools(t);
    launch(made, { key: 'ses_r', launchId: 'ses_r', isNew: false });
    made.prepared[0].deps.connect('/Users/demo/.local/state').attach(APP); // connected during the preparation
    made.prepared[0].finish({ ok: false, error: failure });
    await settle();
    assert.deepEqual(made.record.filter(step => step[0] === 'PUT').map(step => step[1]), ['/api/experimental/session/ses_r/instructions/entries/switchboard'], failure);
  }
});

test('below 2.4.1, or without the route, no folder is connected after a failed preparation', async (t) => {
  const made = makeTools(t);
  launch(made, { key: 'ses_o', launchId: 'ses_o', isNew: false });
  made.prepared[0].deps.connect('/Users/demo/.local/state').tooOld();
  made.prepared[0].finish({ ok: false, error: 'OpenCode is older than 2.4.1' });
  await settle();
  assert.deepEqual(made.record, []);
});

test('a session resumed with the tools off has the text of an earlier start taken away, once its service is there', async (t) => {
  let isUp = false;
  const made = makeTools(t, { settings: { [APP]: false }, discovered: () => isUp, texts: new Set(['ses_old']) });
  launch(made, { key: 'ses_old', launchId: 'ses_old', isNew: false });
  await made.timers.advance(1000);
  assert.deepEqual(made.record, [], 'not before the service is found');
  isUp = true;
  await made.timers.advance(1000);
  assert.deepEqual(made.record, [['DELETE', '/api/experimental/session/ses_old/instructions/entries/switchboard', APP, null]]);
  await made.timers.advance(60_000);
  assert.equal(made.record.length, 1, 'once');
  assert.deepEqual([...made.texts], [], 'its record goes with it');
  // A new session has none to take away, and a service that never comes is not asked for ever.
  const fresh = makeTools(t, { settings: { [APP]: false } });
  launch(fresh, { key: 'temp', launchId: 'ses_fresh', isNew: true });
  await fresh.timers.advance(60_000);
  assert.deepEqual(fresh.record, []);
  const never = makeTools(t, { settings: { [APP]: false }, discovered: () => false, texts: new Set(['ses_n']) });
  launch(never, { key: 'ses_n', launchId: 'ses_n', isNew: false });
  await never.timers.advance(60_000);
  const calls = never.services[0].discoveries;
  await never.timers.advance(60_000);
  assert.equal(never.services[0].discoveries, calls, 'it gave up');
});

test('turned off: a text written in this start is taken away even if its record could not be saved', async (t) => {
  const settings = {};
  const made = makeTools(t, { settings });
  made.texts.add = () => { throw new Error('database is locked'); };
  launch(made, { key: 'ses_a', launchId: 'ses_a', isNew: false });
  const link = made.prepared[0].deps.connect('/Users/demo/.local/state');
  link.attach(APP);
  assert.equal((await link.sessions.setInstructions('ses_a', APP, link.instructions(APP))).ok, true);
  assert.deepEqual([...made.texts], [], 'not recorded');
  made.record.length = 0;
  settings[APP] = false;
  made.tools.settingsChanged();
  await settle();
  assert.deepEqual(made.record, [['DELETE', '/api/experimental/session/ses_a/instructions/entries/switchboard', APP, null], ['release', APP]]);
});

test('a session resumed with the tools off and no record of a text contacts nothing: no service, no registration', async (t) => {
  // It never had the tools; and it had them in an earlier start, but its text was never written.
  for (const texts of [new Set(), new Set(['ses_other'])]) {
    const made = makeTools(t, { settings: { [APP]: false }, texts });
    launch(made, { key: 'ses_old', launchId: 'ses_old', isNew: false });
    const kept = liveSession(APP);
    made.sessions.set('ses_kept', kept);
    made.tools.adopted('ses_kept', kept, { opencodeState: '/Users/demo/state' });
    await made.timers.advance(60_000);
    assert.deepEqual([made.services.length, made.hosts.length, made.record], [0, 0, []]);
  }
  // Picked up again with the tools off, with a record: its text is taken away.
  const recorded = makeTools(t, { settings: { [APP]: false }, texts: new Set(['ses_kept']) });
  const kept = liveSession(APP);
  recorded.sessions.set('ses_kept', kept);
  recorded.tools.adopted('ses_kept', kept, { opencodeState: '/Users/demo/state' });
  await recorded.timers.advance(1000);
  assert.deepEqual(recorded.record, [['DELETE', '/api/experimental/session/ses_kept/instructions/entries/switchboard', APP, null]]);
  assert.equal(recorded.services[0].stateHome, '/Users/demo/state');
});

// --- The end ---

test('at its end a session lets its folder go, its launch folder is removed, and its calls are told that it is not open', async (t) => {
  const made = makeTools(t);
  const { session, plan } = launch(made);
  const link = made.prepared[0].deps.connect('/Users/demo/.local/state');
  link.attach(APP);
  made.tools.exited(session);
  assert.equal(made.prepared[0].input.signal.aborted, true, 'its preparation stops waiting');
  assert.deepEqual(made.record.at(-1), ['release', APP]);
  assert.equal(made.hosts[0].held.size, 0);
  assert.equal(fs.existsSync(plan.launchFolder), false);
  assert.equal(session.opencode, null);
  made.sessions.delete('temp-1');
  // OpenCode still has the session, and may still make its calls: it is not open in Switchboard any more.
  assert.deepEqual(made.hosts[0].callerOf({ 'ai.opencode/sessionID': 'ses_new' }, APP),
    { ok: false, error: 'This session is not open in Switchboard. Open it there to use these tools.' });
  made.tools.exited(session); // twice does nothing
});

test('the old process of a session opened again lets go of nothing of the new one', async (t) => {
  const made = makeTools(t);
  const first = launch(made, { key: 'ses_x', launchId: 'ses_x', isNew: false });
  made.prepared[0].deps.connect('/Users/demo/.local/state').attach(APP);
  const old = first.session;
  made.sessions.delete('ses_x');
  const second = launch(made, { key: 'ses_x', launchId: 'ses_x', isNew: false });
  made.prepared[1].deps.connect('/Users/demo/.local/state').attach(APP);
  made.tools.exited(old);
  assert.equal(made.hosts[0].held.size, 1, 'the new one still holds the folder');
  assert.deepEqual(made.hosts[0].callerOf({ 'ai.opencode/sessionID': 'ses_x' }, APP), { ok: true, callerId: 'ses_x' });
  assert.ok(second.session.opencode);
});

test('when the app quits every connection closes, and old launch folders go at the next start', (t) => {
  const made = makeTools(t);
  const { plan } = launch(made);
  made.prepared[0].deps.connect('/Users/demo/.local/state');
  const stale = path.join(made.dataDir, 'opencode-launch', crypto.randomUUID());
  fs.mkdirSync(stale);
  made.tools.removeOldLaunches();
  assert.equal(fs.existsSync(stale), false);
  assert.equal(fs.existsSync(plan.launchFolder), true, 'a launch of this run stays');
  made.tools.close();
  assert.deepEqual(made.record.at(-1), ['close']);
  // Nothing connects any more, not even a session whose folder turns the tools on now.
  const settings = { [APP]: false };
  const quitting = makeTools(t, { settings });
  launch(quitting, { key: 'ses_q', launchId: 'ses_q', isNew: false });
  quitting.tools.close();
  settings[APP] = true;
  quitting.tools.settingsChanged();
  assert.equal(quitting.record.some(step => step[0] === 'retain'), false);
});

// --- Picked up again, moved, turned on and off ---

test('a session herdr-core kept is tracked and connected again, with the state folder its labels keep', async (t) => {
  const made = makeTools(t);
  const session = liveSession(APP, { pendingLaunch: { tag: 'ses_kept' } });
  made.sessions.set('temp-kept', session);
  made.tools.adopted('temp-kept', session, { opencodeState: '/Users/demo/state' });
  await settle();
  assert.equal(made.services[0].stateHome, '/Users/demo/state');
  assert.deepEqual(made.record, [['retain', APP]], 'still waiting for its row: no text yet');
  assert.deepEqual(made.hosts[0].callerOf({ 'ai.opencode/sessionID': 'ses_kept' }, APP), { ok: true, callerId: 'temp-kept' });
  made.sessions.delete('temp-kept');
  made.sessions.set('ses_kept', Object.assign(session, { realSessionId: 'ses_kept', pendingLaunch: null }));
  made.tools.rekey('temp-kept', 'ses_kept');
  await settle();
  assert.deepEqual(made.record.map(step => step.slice(0, 2)), [['retain', APP], ['PUT', '/api/experimental/session/ses_kept/instructions/entries/switchboard']]);
  const other = liveSession(APP);
  made.sessions.set('ses_other', other);
  made.tools.adopted('ses_other', other, { opencodeState: 'relative' });
  assert.equal(made.services.length, 2);
  assert.equal(made.services[1].stateHome, '/Users/demo/.local/state', 'a label that is not a folder is not used');
});

test('turned off: the instructions are taken away and the folder let go; turned on again: back', async (t) => {
  const settings = {};
  const made = makeTools(t, { settings });
  const { session } = launch(made, { key: 'ses_a', launchId: 'ses_a', isNew: false });
  const link = made.prepared[0].deps.connect('/Users/demo/.local/state');
  link.attach(APP);
  await link.sessions.setInstructions('ses_a', APP, link.instructions(APP));
  assert.deepEqual([...made.texts], ['ses_a'], 'the text is recorded once it is written');
  made.record.length = 0;
  made.tools.settingsChanged();
  assert.deepEqual(made.record, [], 'nothing changed');
  settings[APP] = false;
  made.tools.settingsChanged();
  await settle();
  assert.deepEqual(made.record, [['DELETE', '/api/experimental/session/ses_a/instructions/entries/switchboard', APP, null], ['release', APP]]);
  assert.deepEqual([...made.texts], [], 'and forgotten once it is taken away');
  assert.equal(session.opencode.tools, false);
  made.record.length = 0;
  settings[APP] = true;
  made.tools.settingsChanged();
  await settle();
  assert.deepEqual(made.record.map(step => step[0]), ['retain', 'PUT']);
});

test("a session that never had the tools is not touched when they stay off, nor when it is picked up", async (t) => {
  const made = makeTools(t, { settings: { [APP]: false } });
  const { session } = launch(made);
  made.tools.settingsChanged();
  const kept = liveSession(APP);
  made.sessions.set('ses_kept', kept);
  made.tools.adopted('ses_kept', kept, {});
  await settle();
  assert.deepEqual([made.record, made.services.length, made.events], [[], 0, []]);
  assert.equal(session.opencode.tools, false);
});

test('a move connects the new folder first, and lets the old one go once it is ready; both may call meanwhile', async (t) => {
  const folders = { ses_a: APP };
  const made = makeTools(t, { folders });
  const { session } = launch(made, { key: 'ses_a', launchId: 'ses_a', isNew: false });
  made.prepared[0].deps.connect('/Users/demo/.local/state').attach(APP);
  made.record.length = 0;
  made.tools.checkMoves();
  assert.deepEqual(made.record, [], 'it has not moved');
  folders.ses_a = '/Users/demo/app/sub';
  let ready = null;
  made.isReady.set('/Users/demo/app/sub', new Promise((resolve) => { ready = resolve; }));
  made.tools.checkMoves();
  await settle();
  assert.deepEqual(made.record, [['retain', '/Users/demo/app/sub']]);
  assert.deepEqual(session.opencode.folders, [APP, '/Users/demo/app/sub']);
  made.tools.checkMoves();
  await settle();
  assert.equal(made.record.length, 1, 'one move at a time');
  ready(true);
  await settle();
  assert.deepEqual(made.record, [['retain', '/Users/demo/app/sub'], ['release', APP]]);
  assert.deepEqual(session.opencode.folders, ['/Users/demo/app/sub']);
});

// --- A session that another one started (protected-launch.js) ---
// Its folder was checked in open-terminal; it is checked again right before the app's first request that names it.

const SETTINGS = folder => `The folder ${folder} or a folder above it has OpenCode settings, so a session cannot start OpenCode there. Start Claude or Codex instead.`;
const BY_A_SESSION = { launch: { launchedBy: 'lead' } };
// A session that may run already is never ended for its folder's settings: it goes on without the tools.
const RUNS_ON = folder => `The folder ${folder} or a folder above it has OpenCode settings, or they could not be checked, so this session runs on without Switchboard's tools.`;

/** A real, empty project folder: the check reads the disk. */
function projectFolder(t) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oc-project-')));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

test('a session that another one started is checked again before the first request that names its folder: settings there by then, and it gets nothing and ends', async (t) => {
  const folder = projectFolder(t);
  const made = makeTools(t);
  const { session, waited } = launch(made, { projectPath: folder, options: BY_A_SESSION });
  assert.equal(waited, null, 'an optional start: its caller has its answer already');
  // Between the start's check and the first request, a file appears.
  fs.writeFileSync(path.join(folder, 'opencode.json'), '{}');
  const link = made.prepared[0].deps.connect('/Users/demo/.local/state');
  assert.equal(link.attach(folder), null, 'not connected');
  made.prepared[0].finish({ ok: false, error: 'the folder is not there' });
  await settle();
  assert.deepEqual(made.record, [], 'no request names the folder');
  assert.deepEqual([session.opencode.tools, session.opencode.folders], [false, []]);
  assert.deepEqual(made.refused, [['temp-1', session, SETTINGS(folder)]], 'it is ended, with the sentence for the user');
  // The tools do not come back at a later step, and it is ended once.
  made.tools.settingsChanged();
  made.tools.rekey('temp-1', 'ses_new');
  await settle();
  assert.deepEqual([made.record, made.refused.length, session.opencode.tools], [[], 1, false]);
});

test('a required start, or one without the script, hears the sentence while its start is on, for its caller', async (t) => {
  const folder = projectFolder(t);
  // A model chosen: open-terminal waits for the preparation.
  const made = makeTools(t);
  const { waited } = launch(made, { projectPath: folder, options: { ...BY_A_SESSION, opencodeModel: 'p/m' } });
  fs.writeFileSync(path.join(folder, 'opencode.jsonc'), '{}');
  assert.equal(made.prepared[0].deps.connect('/Users/demo/.local/state').attach(folder), null);
  made.prepared[0].finish({ ok: false, error: 'the folder is not there' });
  assert.deepEqual(await waited, { ok: false, error: SETTINGS(folder) });
  assert.deepEqual([made.record, made.refused], [[], []], 'open-terminal ends it and tells the caller');
  fs.rmSync(path.join(folder, 'opencode.jsonc'));
  // The tools off and a model chosen: the session's creation is its first request.
  const off = makeTools(t, { settings: { [folder]: false } });
  const second = launch(off, { projectPath: folder, options: { ...BY_A_SESSION, opencodeModel: 'p/m' } });
  fs.mkdirSync(path.join(folder, '.opencode', 'plugin'), { recursive: true });
  const created = await off.prepared[0].deps.connect('/Users/demo/.local/state').sessions.create({ id: 'ses_new', directory: folder });
  assert.deepEqual(created, { ok: false, error: SETTINGS(folder) });
  off.prepared[0].finish({ ok: false, error: created.error });
  assert.deepEqual(await second.waited, { ok: false, error: SETTINGS(folder) });
  assert.deepEqual([off.record, off.refused], [[], []]);
  fs.rmSync(path.join(folder, '.opencode'), { recursive: true });
  // Without the script (fish), the tools' first request comes as soon as the process has started.
  const fish = makeTools(t);
  const plan = fish.tools.plan({ launchId: 'ses_f', projectPath: folder, isNew: true, options: BY_A_SESSION, shell: '/opt/none/fish' });
  assert.equal(plan.script, null);
  fs.writeFileSync(path.join(folder, 'opencode.json'), '{}');
  const session = liveSession(folder, { pendingLaunch: { tag: 'ses_f' } });
  fish.sessions.set('f', session);
  assert.deepEqual(await fish.tools.started('f', session, plan), { ok: false, error: SETTINGS(folder) });
  await settle();
  assert.deepEqual([fish.record, fish.refused, session.opencode.tools], [[], [], false]);
});

test('the second check is made once, right before the first request; when that comes after the start, it never ends the session', async (t) => {
  const folder = projectFolder(t);
  // Nothing there: the request goes, and a file written afterwards ends nothing.
  const made = makeTools(t);
  const { session } = launch(made, { projectPath: folder, options: BY_A_SESSION });
  const link = made.prepared[0].deps.connect('/Users/demo/.local/state');
  assert.equal(link.attach(folder), folder);
  fs.writeFileSync(path.join(folder, 'opencode.json'), '{}');
  made.prepared[0].finish({ ok: true });
  await settle();
  assert.deepEqual(made.record, [['retain', folder]]);
  assert.deepEqual([made.refused, session.opencode.tools], [[], true]);
  fs.rmSync(path.join(folder, 'opencode.json'));
  // With the tools off and no model, no request comes at the start; when they are turned on, it comes then.
  const settings = { [folder]: false };
  const later = makeTools(t, { settings });
  const second = launch(later, { projectPath: folder, options: BY_A_SESSION });
  assert.equal(second.waited, null);
  assert.deepEqual(later.prepared, []);
  fs.mkdirSync(path.join(folder, '.opencode', 'agent'), { recursive: true });
  settings[folder] = true;
  later.tools.settingsChanged();
  await settle();
  // It runs already: no request, no tools, and the user is told why; it is not ended.
  assert.deepEqual(later.record, []);
  assert.deepEqual(later.refused, [], 'not ended');
  assert.deepEqual(later.events, [['terminal-notification', 'temp-1', RUNS_ON(folder), 'attention']]);
  assert.deepEqual([second.session._needsAttention, second.session.opencode.tools], [true, false]);
  // Turned off and on again: still nothing, and it is said once.
  settings[folder] = false;
  later.tools.settingsChanged();
  settings[folder] = true;
  later.tools.settingsChanged();
  await settle();
  assert.deepEqual([later.record, later.refused, later.events.length, second.session.opencode.tools], [[], [], 1, false]);
});

test('a preparation that failed before its first request leaves the session running: a later refusal does not end it', async (t) => {
  const folder = projectFolder(t);
  const made = makeTools(t);
  const { session } = launch(made, { projectPath: folder, options: BY_A_SESSION });
  // The script did not start the service: OpenCode starts without waiting, and the tools would come at a later step.
  made.prepared[0].deps.connect('/Users/demo/.local/state');
  fs.writeFileSync(path.join(folder, 'opencode.json'), '{}');
  made.prepared[0].finish({ ok: false, error: "the launch script did not start OpenCode's service" });
  await settle();
  assert.deepEqual([made.record, made.refused], [[], []]);
  assert.deepEqual(made.events, [['terminal-notification', 'temp-1', RUNS_ON(folder), 'attention']]);
  assert.deepEqual([session._needsAttention, session.opencode.tools], [true, false]);
});

test('a session that another one started is not connected in a folder it moves to that has OpenCode settings, and is not ended', async (t) => {
  const start = projectFolder(t);
  const folders = {}; // where OpenCode's database says each session is
  const made = makeTools(t, { folders });
  const { session } = launch(made, { projectPath: start, options: BY_A_SESSION });
  assert.equal(made.prepared[0].deps.connect('/Users/demo/.local/state').attach(start), start);
  made.prepared[0].finish({ ok: true });
  await settle();
  const retained = () => made.record.filter(([step]) => step === 'retain').map(([, folder]) => folder);
  // Into a folder with OpenCode settings: not connected, no tools there, and the user is told; asked again, nothing more.
  const withSettings = projectFolder(t);
  fs.mkdirSync(path.join(withSettings, '.opencode', 'plugin'), { recursive: true });
  folders.ses_new = withSettings;
  made.tools.checkMoves();
  made.tools.checkMoves();
  await settle();
  assert.deepEqual(retained(), [start]);
  assert.deepEqual(session.opencode.folders, [start], 'its folder is kept, as before a move');
  assert.deepEqual(made.events, [['terminal-notification', 'temp-1', RUNS_ON(withSettings), 'attention']]);
  assert.deepEqual([made.refused, session._needsAttention], [[], true], 'not ended');
  // One that cannot be checked: the same sentence, which says so too.
  const unchecked = projectFolder(t);
  fs.writeFileSync(path.join(unchecked, '.opencode'), 'not a folder');
  folders.ses_new = unchecked;
  made.tools.checkMoves();
  await settle();
  assert.deepEqual(retained(), [start]);
  assert.deepEqual(made.events.at(-1), ['terminal-notification', 'temp-1', RUNS_ON(unchecked), 'attention']);
  // A folder without them is connected as before, and the old one is let go once it is ready.
  const plain = projectFolder(t);
  folders.ses_new = plain;
  made.tools.checkMoves();
  await settle();
  assert.deepEqual(retained(), [start, plain]);
  assert.deepEqual(session.opencode.folders, [plain]);
  assert.equal(made.events.length, 2);
  assert.deepEqual(made.refused, []);
  // A session that no session started moves as before, also into a folder with OpenCode settings.
  const own = makeTools(t, { folders: { ses_own: withSettings } });
  const mine = launch(own, { key: 'own', launchId: 'ses_own', projectPath: start });
  own.prepared[0].deps.connect('/Users/demo/.local/state').attach(start);
  own.prepared[0].finish({ ok: true });
  await settle();
  own.tools.checkMoves();
  await settle();
  assert.deepEqual([mine.session.opencode.folders, own.events], [[withSettings], []]);
});

test('a session that no session started is not checked: it starts as it always did', async (t) => {
  const folder = projectFolder(t);
  fs.writeFileSync(path.join(folder, 'opencode.json'), '{}');
  const made = makeTools(t);
  const { session } = launch(made, { projectPath: folder });
  assert.equal(made.prepared[0].deps.connect('/Users/demo/.local/state').attach(folder), folder);
  made.prepared[0].finish({ ok: true });
  await settle();
  assert.deepEqual([made.record, made.refused, session.opencode.tools], [[['retain', folder]], [], true]);
});

// --- Model and effort, states and stops (design 5c) ---

const modelInfo = (providerID, id, variants = []) => ({
  id, modelID: id, providerID, name: id, variants: variants.map(variant => ({ id: variant })), status: 'active', enabled: true,
});

/** OpenCode's answers, in the shapes of opencode-sessions.test.js, over `world`, which changes as OpenCode would. Every session is in one folder. */
function opencodeAnswers(world) {
  return (method, apiPath, { directory }) => {
    const url = new URL(apiPath, 'http://service');
    const at = url.pathname;
    let match;
    if (world.down) return { status: 0, body: null };
    if (method === 'GET' && at === '/api/model') return { status: 200, body: { location: { directory }, data: world.models } };
    if (method === 'GET' && at === '/api/model/default') return { status: 200, body: { location: { directory }, data: world.models[0] ?? null } };
    if (method === 'GET' && at === '/api/session/active') {
      return { status: 200, body: { data: Object.fromEntries([...world.active].map(id => [id, { type: 'running' }])) } };
    }
    if ((match = /^\/api\/session\/(ses_\w+)$/.exec(at)) && method === 'GET') {
      const parentID = world.parents[match[1]];
      return { status: 200, body: { data: { id: match[1], ...(parentID && { parentID }), projectID: 'prj_demo', location: { directory } } } };
    }
    if ((match = /^\/api\/session\/(ses_\w+)\/interrupt$/.exec(at)) && method === 'POST') {
      return { status: 200, body: { interrupted: world.active.delete(match[1]) } };
    }
    if (method === 'GET' && (at === '/api/permission/request' || at === '/api/form')) return { status: 200, body: { location: { directory }, data: [] } };
    if (method === 'GET' && at === '/api/experimental/automation') return { status: 200, body: { data: world.automations } };
    return { status: 404, body: null };
  };
}

const openCodeWorld = (more = {}) => ({
  models: [modelInfo('fake', 'fake', ['low', 'high']), modelInfo('fake', 'fake2', ['deep'])], active: new Set(), parents: {}, automations: [], ...more,
});

/** A promise's value, with the fake time moving meanwhile. */
async function meanwhile(made, promise, ms = 60_000) {
  await made.timers.advance(ms);
  return promise;
}

test('a chosen model or effort is checked with the service before the start, when it runs; nothing is asked without one', async (t) => {
  const made = makeTools(t, { answer: opencodeAnswers(openCodeWorld()) });
  const check = (options, more = {}) => meanwhile(made, made.tools.checkChoice({ launchId: 'ses_new', projectPath: APP, isNew: true, options, shell: '/bin/zsh', ...more }));
  assert.equal(await check({}), null);
  assert.equal(await check({ opencodeModel: '', opencodeEffort: '' }), null);
  assert.deepEqual([made.services, made.record], [[], []], 'no service, no request');
  assert.deepEqual(await check({ opencodeModel: 'fake/fake2', opencodeEffort: 'deep' }), { model: 'fake/fake2', variant: 'deep', isChecked: true, stateHome: STATE_HOME });
  assert.deepEqual(await check({ opencodeEffort: 'high' }), { model: 'fake/fake', variant: 'high', isChecked: true, stateHome: STATE_HOME }, "an effort alone: the folder's model");
  assert.deepEqual(await check({ opencodeModel: 'fake/nope' }), { error: 'OpenCode has no model named "fake/nope" for this folder. Available: fake/fake, fake/fake2.' });
  assert.deepEqual(await check({ opencodeModel: 'fake/fake', opencodeEffort: 'max' }), { error: 'The model "fake/fake" has no effort named "max". Available: low, high.' });
  assert.deepEqual(made.record.filter(([method]) => method !== 'GET'), [], 'nothing is created or changed');
  assert.deepEqual([...new Set(made.record.map(([, apiPath, directory]) => `${apiPath} ${directory}`))].sort(),
    [`/api/model ${APP}`, `/api/model/default ${APP}`], 'only the lists, for the folder');
  assert.equal(made.services[0].stateHome, path.join(HOME, '.local', 'state'), "the app's own idea of where the service is");
});

test('without a service before the start, the names wait for it; an effort alone for a new session is then refused before it starts', async (t) => {
  const made = makeTools(t, { discovered: () => false });
  const check = (options, more = {}) => made.tools.checkChoice({ launchId: 'ses_new', projectPath: APP, isNew: true, options, shell: '/bin/zsh', ...more });
  const model = await check({ opencodeModel: 'p/m' });
  assert.deepEqual(model, { model: 'p/m', variant: undefined, isChecked: false });
  assert.deepEqual(made.record, [], 'only the registration was looked for');
  const planned = launch(made, { options: { opencodeModel: 'p/m' }, choice: model });
  assert.deepEqual([planned.plan.mode, planned.plan.model, planned.plan.isChecked], ['required', 'p/m', false]);
  assert.equal(made.prepared.at(-1).input.isChecked, false, 'the preparation checks them');
  const alone = await check({ opencodeEffort: 'high' });
  assert.deepEqual(alone, { model: undefined, variant: 'high', isChecked: false });
  const launchDir = path.join(made.dataDir, 'opencode-launch');
  const before = fs.readdirSync(launchDir).length;
  assert.deepEqual(made.tools.plan({ launchId: 'ses_e', projectPath: APP, isNew: true, options: { opencodeEffort: 'high' }, shell: '/bin/zsh', choice: alone }), { error: NOT_STARTED });
  assert.equal(fs.readdirSync(launchDir).length, before, 'nothing is made');
  // A resumed session has a model of its own: the preparation reads it.
  const resumed = await check({ opencodeEffort: 'high' }, { launchId: 'ses_old', isNew: false });
  assert.equal(made.tools.plan({ launchId: 'ses_old', projectPath: APP, isNew: false, options: { opencodeEffort: 'high' }, shell: '/bin/zsh', choice: resumed }).mode, 'required');
  // Where the script cannot be used, nothing is asked: plan refuses it.
  for (const [platform, shell, customArgs] of [['win32', 'C:\\x\\powershell.exe', ''], ['darwin', '/opt/none/fish', ''], ['darwin', '/bin/zsh', '--standalone']]) {
    const nowhere = makeTools(t, { platform, answer: opencodeAnswers(openCodeWorld()) });
    const result = await nowhere.tools.checkChoice({ launchId: 'ses_new', projectPath: APP, isNew: true, options: { opencodeModel: 'fake/fake', customArgs }, shell });
    assert.deepEqual([result, nowhere.services], [{ model: 'fake/fake', variant: undefined, isChecked: false }, []], shell);
  }
});

test('plan takes what was checked: the preparation does not check again, and an effort alone gets the folder\'s model', async (t) => {
  const made = makeTools(t);
  const choice = { model: 'fake/fake', variant: 'high', isChecked: true, stateHome: STATE_HOME };
  const { plan } = launch(made, { options: { opencodeEffort: 'high' }, choice });
  assert.deepEqual([plan.mode, plan.model, plan.variant, plan.isChecked], ['required', 'fake/fake', 'high', true]);
  const { input } = made.prepared[0];
  // Checked with the service of that state folder: the preparation checks again if the script names another (opencode-launch.js).
  assert.deepEqual([input.model, input.variant, input.isChecked, input.checkedIn, input.deadlineMs], ['fake/fake', 'high', true, STATE_HOME, 9500]);
  // What was asked, for another service to answer: an effort alone takes that service's model.
  assert.deepEqual(input.asked, { model: undefined, variant: 'high' });
});

test('a resumed session at work is not changed: refused before it starts', async (t) => {
  const world = openCodeWorld({ active: new Set(['ses_kid']), parents: { ses_kid: 'ses_old' } });
  const made = makeTools(t, { answer: opencodeAnswers(world) });
  const check = () => meanwhile(made, made.tools.checkChoice({ launchId: 'ses_old', projectPath: APP, isNew: false, options: { opencodeModel: 'fake/fake' }, shell: '/bin/zsh' }));
  assert.deepEqual(await check(), { error: NOT_STARTED }, 'its subagent works');
  world.active.clear();
  assert.deepEqual(await check(), { model: 'fake/fake', variant: undefined, isChecked: true, stateHome: STATE_HOME });
  assert.deepEqual(made.record.filter(([method]) => method !== 'GET'), []);
});

test('a session that another one asks for is refused for its folder first, before any request names it', async (t) => {
  const folder = projectFolder(t);
  fs.writeFileSync(path.join(folder, 'opencode.json'), '{}');
  const made = makeTools(t, { answer: opencodeAnswers(openCodeWorld()) });
  const result = await made.tools.checkChoice({ launchId: 'ses_new', projectPath: folder, isNew: true, options: { ...BY_A_SESSION, opencodeModel: 'fake/fake' }, shell: '/bin/zsh' });
  assert.deepEqual([result, made.services, made.record], [{ error: SETTINGS(folder) }, [], []]);
  // During the preparation, the list of models is the first request that names the folder: it is checked again before it.
  const later = makeTools(t, { settings: { [folder]: false }, answer: opencodeAnswers(openCodeWorld()) });
  fs.rmSync(path.join(folder, 'opencode.json'));
  const { waited } = launch(later, { projectPath: folder, options: { ...BY_A_SESSION, opencodeModel: 'fake/fake' } });
  fs.writeFileSync(path.join(folder, 'opencode.json'), '{}');
  const chosen = await later.prepared[0].deps.connect('/Users/demo/.local/state').sessions.choose({ id: 'ses_new', directory: folder, isNew: true, model: 'fake/fake' });
  assert.deepEqual(chosen, { ok: false, error: SETTINGS(folder) });
  later.prepared[0].finish({ ok: false, error: chosen.error });
  assert.deepEqual(await waited, { ok: false, error: SETTINGS(folder) });
  assert.deepEqual(later.record, []);
});

test('a wrong name found during the preparation reaches the caller in its own words; any other failure as the design says', async (t) => {
  const made = makeTools(t);
  const refusal = 'OpenCode has no model named "p/nope" for this folder. Available: p/m.';
  const first = launch(made, { options: { opencodeModel: 'p/nope' } });
  made.prepared[0].finish({ ok: false, error: 'the model is not in the list', refusal });
  assert.deepEqual(await first.waited, { ok: false, error: refusal });
  const second = launch(made, { key: 'temp-2', launchId: 'ses_two', options: { opencodeModel: 'p/m' } });
  made.prepared[1].finish({ ok: false, error: 'the session is working' });
  assert.deepEqual(await second.waited, { ok: false, error: NOT_STARTED });
});

test('stop goes through the service for a session with the tools or a chosen model, the deepest subagent first', async (t) => {
  const world = openCodeWorld({
    active: new Set(['ses_new', 'ses_kid', 'ses_other']), parents: { ses_kid: 'ses_new' },
    automations: [{ id: 'aut_1', sessionID: 'ses_kid', status: 'active' }, { id: 'aut_2', sessionID: 'ses_other', status: 'active' }],
  });
  const made = makeTools(t, { answer: opencodeAnswers(world) });
  const { session } = launch(made);
  const stopping = made.tools.stop('temp-1', session);
  assert.ok(stopping instanceof Promise);
  assert.deepEqual(await meanwhile(made, stopping), { stopped: true, automations: 1 });
  assert.deepEqual([...world.active], ['ses_other']);
  assert.deepEqual(made.record.filter(([method]) => method === 'POST').map(([, apiPath]) => apiPath),
    ['/api/session/ses_kid/interrupt', '/api/session/ses_new/interrupt']);
  // The tools off, but a model chosen: through the service too.
  const chosen = makeTools(t, { settings: { [APP]: false }, answer: opencodeAnswers(openCodeWorld({ active: new Set(['ses_new']) })) });
  const withModel = launch(chosen, { options: { opencodeModel: 'fake/fake' } });
  assert.deepEqual(await meanwhile(chosen, chosen.tools.stop('temp-1', withModel.session)), { stopped: true, automations: 0 });
});

test("the Stop button stops a session with the tools off and no model in its service too: the user's own choice", async (t) => {
  const world = openCodeWorld({ active: new Set(['ses_new', 'ses_kid', 'ses_other']), parents: { ses_kid: 'ses_new' } });
  const off = makeTools(t, { settings: { [APP]: false }, answer: opencodeAnswers(world) });
  const plain = launch(off);
  assert.deepEqual([off.services, off.record], [[], []], 'nothing asked until the Stop');
  assert.deepEqual(await meanwhile(off, off.tools.stop('temp-1', plain.session)), { stopped: true, automations: 0 });
  assert.deepEqual(off.record.filter(([method]) => method === 'POST').map(([, apiPath]) => apiPath),
    ['/api/session/ses_kid/interrupt', '/api/session/ses_new/interrupt']);
  assert.deepEqual([...world.active], ['ses_other']);
  assert.deepEqual(off.record.filter(([method]) => method !== 'GET' && method !== 'POST'), [], 'nothing deleted');
  // Not confirmed: said, as for any other session.
  const down = makeTools(t, { settings: { [APP]: false }, answer: () => ({ status: 0, body: null }) });
  assert.deepEqual(await meanwhile(down, down.tools.stop('temp-1', launch(down).session)), { stopped: false, automations: 'not checked' });
  // What it says the session does, and everything else, still waits for the tools or a chosen model.
  assert.equal(off.tools.state('temp-1'), null);
});

test('without a service of 2.4.1 or newer to stop it in, the Stop button closes the terminal alone, as before', async (t) => {
  // None registered: nothing is asked, and the answer comes at once.
  const none = makeTools(t, { settings: { [APP]: false }, discovered: () => false });
  assert.equal(none.tools.stop('temp-1', launch(none).session), null);
  assert.equal(none.services.reduce((sum, service) => sum + service.discoveries, 0), 0);
  // Registered, but not reachable, or older than 2.4.1: only its registration and /api/info were read.
  for (const [what, more] of [
    ['its process has ended', { registered: () => true, discovered: () => false, reason: 'gone' }],
    ['its registration went meanwhile', { registered: () => true, discovered: () => false, reason: 'missing' }],
    ['2.4.0', { version: '2.4.0' }], ['no version', { version: null }],
  ]) {
    const made = makeTools(t, { settings: { [APP]: false }, answer: opencodeAnswers(openCodeWorld({ active: new Set(['ses_new']) })), ...more });
    assert.equal(await meanwhile(made, made.tools.stop('temp-1', launch(made).session)), null, what);
    assert.equal(made.services[0].discoveries, 1, `${what}: its registration was read`);
    assert.deepEqual(made.record, [], `${what}: no request about the session`);
  }
});

test('stop leaves the terminal alone to decide, as before, where the app does not use the service', async (t) => {
  // Its own server (--server) or Windows, a session the app does not know as OpenCode's, an OpenCode too old.
  const own = makeTools(t, { answer: opencodeAnswers(openCodeWorld()) });
  assert.equal(own.tools.stop('temp-1', launch(own, { options: { customArgs: '--server' } }).session), null);
  const windows = makeTools(t, { platform: 'win32' });
  assert.equal(windows.tools.stop('temp-1', launch(windows, { shell: 'C:\\x\\powershell.exe' }).session), null);
  assert.equal(own.tools.stop('x', liveSession()), null);
  const old = makeTools(t, { version: '2.3.9' });
  assert.equal(await meanwhile(old, old.tools.stop('temp-1', launch(old).session)), null);
  // An id that is not one of OpenCode's cannot be a session of its service.
  const odd = makeTools(t, { answer: opencodeAnswers(openCodeWorld()) });
  assert.equal(odd.tools.stop('old-session', launch(odd, { key: 'old-session', launchId: 'old-session', isNew: false }).session), null);
  assert.deepEqual([odd.services, odd.record], [[], []]);
  // No service registered at all: the TUI runs its own server, which ends with it. Nothing is asked, at once.
  const missing = makeTools(t, { discovered: () => false });
  assert.equal(missing.tools.stop('temp-1', launch(missing).session), null);
  assert.equal(missing.services.reduce((sum, service) => sum + service.discoveries, 0), 0);
  // Registered when the stop began, gone when it could not confirm: as without one.
  let registered = true;
  const gone = makeTools(t, { discovered: () => registered, answer: () => { registered = false; return { status: 0, body: null }; } });
  assert.equal(await meanwhile(gone, gone.tools.stop('temp-1', launch(gone).session)), null);
});

test('stop says when it could not confirm, and never stops a session that Switchboard started', async (t) => {
  const down = makeTools(t, { answer: opencodeAnswers(openCodeWorld({ down: true })) });
  assert.deepEqual(await meanwhile(down, down.tools.stop('temp-1', launch(down).session)), { stopped: false, automations: 'not checked' });
  // A subagent's id that is also another open session of the app (started with start_session) is left as it is.
  const world = openCodeWorld({ active: new Set(['ses_new', 'ses_started']), parents: { ses_started: 'ses_new' } });
  const made = makeTools(t, { answer: opencodeAnswers(world) });
  const { session } = launch(made);
  launch(made, { key: 'temp-2', launchId: 'ses_started' });
  assert.deepEqual(await meanwhile(made, made.tools.stop('temp-1', session)), { stopped: true, automations: 0 });
  assert.deepEqual([...world.active], ['ses_started']);
});

test("state: what a session the app uses the service for does, by the id the app has for it now", async (t) => {
  const world = openCodeWorld({ parents: { ses_kid: 'ses_new' } });
  const made = makeTools(t, { answer: opencodeAnswers(world) });
  const { session } = launch(made);
  assert.equal(await meanwhile(made, made.tools.state('temp-1')), 'idle');
  world.active.add('ses_kid');
  assert.equal(await meanwhile(made, made.tools.state('temp-1')), 'working', 'its subagent works');
  session.realSessionId = 'ses_new'; // re-keyed
  assert.equal(await meanwhile(made, made.tools.state('ses_new')), 'working');
  world.down = true;
  assert.equal(await meanwhile(made, made.tools.state('ses_new')), 'unknown', 'an error of the API');
  assert.equal(made.tools.state('nobody'), null);
  // Where the app does not use the service, or there is none: the terminal's records alone.
  const off = makeTools(t, { settings: { [APP]: false }, answer: opencodeAnswers(openCodeWorld()) });
  launch(off);
  assert.equal(off.tools.state('temp-1'), null);
  const missing = makeTools(t, { discovered: () => false });
  launch(missing);
  assert.equal(missing.tools.state('temp-1'), null);
});

test('a service that is registered and alive but does not answer as it should: the stop is not confirmed, never left to the terminal', async (t) => {
  for (const reason of ['unreachable', 'starting', 'mismatch', 'refused', 'unsafe', 'broken']) {
    const made = makeTools(t, { registered: () => true, discovered: () => false, reason, answer: opencodeAnswers(openCodeWorld()) });
    assert.deepEqual(await meanwhile(made, made.tools.stop('temp-1', launch(made).session)), { stopped: false, automations: 'not checked' }, reason);
    assert.deepEqual(made.record, [], `${reason}: nothing asked about the session`);
  }
});

test('Stop has one deadline, under the phone\'s 20 s: then every pending request is aborted, and the stop is not confirmed', async (t) => {
  const waits = [];
  const never = (method, apiPath, { signal }) => new Promise((resolve) => {
    waits.push(apiPath);
    signal.addEventListener('abort', () => resolve({ status: 0, body: null }));
  });
  // The requests of the stop, its discovery, and the look at the registration after a stop that was not confirmed.
  let discoveries = 0;
  const thenHangs = { discover: false };
  const afterUnconfirmed = { answer: () => { thenHangs.discover = ++discoveries > 0; return { status: 0, body: null }; }, hangs: thenHangs };
  for (const [what, more] of [['its requests', { answer: never }], ['its discovery', { hangs: { discover: true } }], ['the look afterwards', afterUnconfirmed]]) {
    const made = makeTools(t, more);
    const stopping = made.tools.stop('temp-1', launch(made).session);
    let result = null;
    stopping.then((value) => { result = value; });
    await made.timers.advance(14_999);
    assert.equal(result, null, `${what}: still waiting`);
    await made.timers.advance(1);
    assert.deepEqual(result, { stopped: false, automations: 'not checked' }, what);
  }
  assert.deepEqual(waits, ['/api/session/active'], 'the one request that was pending was aborted');
});

test('stop_session on a session whose terminal has ended: the same stop in the service, by its id', async (t) => {
  const world = openCodeWorld({ active: new Set(['ses_gone', 'ses_kid', 'ses_other']), parents: { ses_kid: 'ses_gone' } });
  const made = makeTools(t, { answer: opencodeAnswers(world) });
  assert.deepEqual(await meanwhile(made, made.tools.stopEnded('ses_gone', APP)), { stopped: true, automations: 0 });
  assert.deepEqual(made.record.filter(([method]) => method === 'POST').map(([, apiPath]) => apiPath),
    ['/api/session/ses_kid/interrupt', '/api/session/ses_gone/interrupt']);
  assert.deepEqual([...world.active], ['ses_other']);
  // In the state folder its launch script said, which the app keeps for it.
  const kept = makeTools(t, { answer: opencodeAnswers(openCodeWorld()) });
  const { session } = launch(kept);
  kept.prepared[0].deps.connect('/Users/demo/state');
  kept.tools.exited(session);
  assert.deepEqual(await meanwhile(kept, kept.tools.stopEnded('ses_new', APP)), { stopped: true, automations: 0 });
  assert.deepEqual(kept.services.map(service => service.stateHome), ['/Users/demo/state']);
  // Its subagent that is another open session of the app is spared.
  const spared = openCodeWorld({ active: new Set(['ses_started']), parents: { ses_started: 'ses_gone' } });
  const withChild = makeTools(t, { answer: opencodeAnswers(spared) });
  launch(withChild, { key: 'child', launchId: 'ses_started' });
  assert.deepEqual(await meanwhile(withChild, withChild.tools.stopEnded('ses_gone', APP)), { stopped: true, automations: 0 });
  assert.deepEqual([...spared.active], ['ses_started']);
  // No service of 2.4.1 or newer, Windows, an id that is not OpenCode's: today's answer (null).
  const none = makeTools(t, { discovered: () => false });
  assert.equal(none.tools.stopEnded('ses_gone', APP), null);
  const old = makeTools(t, { version: '2.4.0' });
  assert.equal(await meanwhile(old, old.tools.stopEnded('ses_gone', APP)), null);
  assert.equal(old.services[0].discoveries, 1, 'it was asked its version');
  assert.equal(makeTools(t, { platform: 'win32' }).tools.stopEnded('ses_gone', APP), null);
  assert.equal(makeTools(t).tools.stopEnded('old-session', APP), null);
  // A service that does not answer: not confirmed.
  const down = makeTools(t, { registered: () => true, discovered: () => false, reason: 'unreachable' });
  assert.deepEqual(await meanwhile(down, down.tools.stopEnded('ses_gone', APP)), { stopped: false, automations: 'not checked' });
});

// --- The code graph (design 5d; opencode-graph.js) ---

const GRAPH = { name: 'codebase-memory-mcp', config: { type: 'local', command: ['/opt/cbm/codebase-memory-mcp'] } };

test('the code graph alone, with the tools off, starts through the script, and the preparation adds it for the folder of the service the script names', async (t) => {
  const made = makeTools(t, { settings: { [APP]: false } });
  const { plan, session } = launch(made, { graph: GRAPH });
  assert.deepEqual([plan.mode, plan.tools, plan.graph], ['optional', false, GRAPH]);
  assert.ok(plan.script, 'through the script');
  assert.equal(made.prepared[0].input.graph, true);
  assert.equal(made.prepared[0].input.tools, false);
  const link = made.prepared[0].deps.connect('/Users/demo/state');
  assert.equal(await link.graph(APP), 'added');
  assert.deepEqual(made.graphs.map(graph => [graph.service.stateHome, graph.calls]), [['/Users/demo/state', [['ensure', APP, GRAPH]]]]);
  assert.equal(made.hosts[0].held.size, 0, "the tools' connection is not made");
  // Its end lets the folder go; nothing is taken away.
  made.tools.exited(session);
  assert.deepEqual(made.graphs[0].calls, [['ensure', APP, GRAPH], ['release', APP]]);
  // Without the graph and the tools: as before, no script.
  const none = launch(makeTools(t, { settings: { [APP]: false } }), { graph: null });
  assert.deepEqual([none.plan.script, none.plan.graph], [null, null]);
});

test('the code graph never goes to a service of its own: not with --server or --standalone, nor on Windows', (t) => {
  const made = makeTools(t, { settings: { [APP]: false } });
  for (const customArgs of ['--standalone', '--server http://127.0.0.1:1']) {
    const plan = made.tools.plan({ launchId: 'ses_a', projectPath: APP, isNew: true, options: { customArgs }, shell: '/bin/zsh', graph: GRAPH });
    assert.deepEqual([plan.graph, plan.script], [null, null], customArgs);
  }
  const windows = makeTools(t, { platform: 'win32' });
  const plan = windows.tools.plan({ launchId: 'ses_a', projectPath: 'C:\\app', isNew: true, options: {}, shell: 'C:\\x\\powershell.exe', graph: GRAPH });
  assert.deepEqual([plan.graph, plan.script], [null, null]);
});

test('without the script the graph comes after the start; a session herdr-core kept gets it back; the quit closes it and takes nothing away', async (t) => {
  const made = makeTools(t, { settings: { [APP]: false } });
  const plan = made.tools.plan({ launchId: 'ses_f', projectPath: APP, isNew: true, options: {}, shell: '/opt/none/fish', graph: GRAPH });
  assert.deepEqual([plan.script, plan.graph], [null, GRAPH]);
  const session = liveSession(APP, { pendingLaunch: { tag: 'ses_f' } });
  made.sessions.set('f', session);
  assert.equal(made.tools.started('f', session, plan), null, 'nothing to wait for');
  await settle();
  assert.deepEqual(made.graphs.map(graph => [graph.service.stateHome, graph.calls]), [[STATE_HOME, [['ensure', APP, GRAPH]]]]);

  const kept = liveSession(APP);
  made.sessions.set('ses_kept', kept);
  made.tools.adopted('ses_kept', kept, { opencodeState: '/Users/demo/state' }, { graph: GRAPH });
  await settle();
  assert.deepEqual(made.graphs[1].calls, [['ensure', APP, GRAPH]]);
  assert.equal(made.graphs[1].service.stateHome, '/Users/demo/state');
  // One without the graph is not touched.
  const plain = liveSession(APP);
  made.sessions.set('ses_plain', plain);
  made.tools.adopted('ses_plain', plain, { opencodeState: '/Users/demo/other' }, { graph: null });
  assert.equal(made.graphs.length, 2);

  made.tools.close();
  for (const graph of made.graphs) assert.deepEqual(graph.calls.at(-1), ['close']);
  assert.equal(made.graphs.some(graph => graph.calls.some(([call]) => call === 'remove')), false);
});

test('a preparation that never got to the graph (no service in time) still adds it at a later step; a required start that fails does not', async (t) => {
  const made = makeTools(t, { settings: { [APP]: false } });
  launch(made, { graph: GRAPH });
  made.prepared[0].deps.connect(STATE_HOME);
  made.prepared[0].finish({ ok: false, error: 'the service was not found in time' });
  await settle();
  assert.deepEqual(made.graphs[0].calls, [['ensure', APP, GRAPH]]);
  // Once only, also when the preparation did get to it.
  const once = makeTools(t, { settings: { [APP]: false } });
  launch(once, { graph: GRAPH });
  await once.prepared[0].deps.connect(STATE_HOME).graph(APP);
  once.prepared[0].finish({ ok: false, error: 'it was too late to start OpenCode' });
  await settle();
  assert.deepEqual(once.graphs[0].calls, [['ensure', APP, GRAPH]]);
  // A required start that fails is ended by open-terminal: nothing more for it.
  const required = makeTools(t, { settings: { [APP]: false } });
  const { waited } = launch(required, { graph: GRAPH, options: { opencodeModel: 'p/m' } });
  required.prepared[0].deps.connect(STATE_HOME);
  required.prepared[0].finish({ ok: false, error: 'the model' });
  await waited;
  await settle();
  assert.deepEqual(required.graphs[0]?.calls ?? [], []);
});

test('a session that another one started: the graph names its folder only after the second check, and never a folder it refused', async (t) => {
  const folder = projectFolder(t);
  const made = makeTools(t, { settings: { [folder]: false } });
  const { session } = launch(made, { projectPath: folder, options: BY_A_SESSION, graph: GRAPH });
  fs.writeFileSync(path.join(folder, 'opencode.json'), '{}'); // after the start's own check
  const link = made.prepared[0].deps.connect(STATE_HOME);
  assert.equal(link.graph(folder), null, 'no request for the folder');
  made.prepared[0].finish({ ok: false, error: 'the folder must not be named' });
  await settle();
  assert.deepEqual(made.graphs[0].calls, []);
  assert.deepEqual(made.refused, [['temp-1', session, SETTINGS(folder)]]);
  // Without the script: the check comes first, while open-terminal still waits.
  const fish = makeTools(t, { settings: { [folder]: false } });
  const plan = fish.tools.plan({ launchId: 'ses_f', projectPath: folder, isNew: true, options: BY_A_SESSION, shell: '/opt/none/fish', graph: GRAPH });
  const alone = liveSession(folder, { pendingLaunch: { tag: 'ses_f' } });
  fish.sessions.set('f', alone);
  assert.deepEqual(await fish.tools.started('f', alone, plan), { ok: false, error: SETTINGS(folder) });
  await settle();
  assert.equal(fish.graphs.some(graph => graph.calls.length), false);
  // Nothing there at the second check: the graph goes.
  fs.rmSync(path.join(folder, 'opencode.json'));
  const fine = makeTools(t, { settings: { [folder]: false } });
  launch(fine, { projectPath: folder, options: BY_A_SESSION, graph: GRAPH });
  assert.equal(await fine.prepared[0].deps.connect(STATE_HOME).graph(folder), 'added');
  assert.deepEqual(fine.graphs[0].calls, [['ensure', folder, GRAPH]]);
});

test('the graph turned off: it is taken away from those folders and from the sessions in them, where it is certainly the app\'s; the sessions run on', async (t) => {
  const made = makeTools(t, { settings: { [APP]: false, '/Users/demo/web': false } });
  const first = launch(made, { graph: GRAPH });
  await made.prepared[0].deps.connect(STATE_HOME).graph(APP);
  const second = launch(made, { key: 'temp-2', launchId: 'ses_two', projectPath: '/Users/demo/web/sub', graph: GRAPH });
  await made.prepared[1].deps.connect(STATE_HOME).graph('/Users/demo/web/sub');
  const kept = liveSession('/Users/demo/other');
  made.sessions.set('ses_kept', kept);
  made.tools.adopted('ses_kept', kept, {}, { graph: GRAPH });
  await settle();
  made.tools.graphOff(['/Users/demo/app-link', '/Users/demo/web']);
  await settle();
  const removed = made.graphs[0].calls.filter(([call]) => call === 'remove').map(([, folder]) => folder).sort();
  assert.deepEqual(removed, [APP, '/Users/demo/web', '/Users/demo/web/sub']);
  assert.deepEqual([first.session.exited, second.session.exited, first.session.opencode.graph, second.session.opencode.graph], [false, false, null, null]);
  assert.deepEqual(made.refused, []);
  // Their ends let nothing more go; the session in another folder keeps it.
  made.tools.exited(first.session);
  made.tools.exited(second.session);
  assert.equal(made.graphs[0].calls.some(([call]) => call === 'release'), false);
  assert.ok(kept.opencode.graph);
});

// --- What a Stop knows of a session that another one started, and of one that ended before its re-key ---

const namesFolder = (made, folder) => made.record.filter(([, apiPath, directory]) => directory !== undefined || String(apiPath).includes(encodeURIComponent(folder)) || String(apiPath).includes(folder));

test('a session refused at its late check runs on: the Stop still stops it in the service, and no request names its folder', async (t) => {
  const folder = projectFolder(t);
  const settings = { [folder]: false };
  const world = openCodeWorld({ active: new Set(['ses_new', 'ses_kid']), parents: { ses_kid: 'ses_new' } });
  const made = makeTools(t, { settings, answer: opencodeAnswers(world) });
  const { session } = launch(made, { projectPath: folder, options: BY_A_SESSION });
  fs.mkdirSync(path.join(folder, '.opencode', 'agent'), { recursive: true });
  settings[folder] = true;
  made.tools.settingsChanged();
  await settle();
  assert.ok(session.opencode.refused, 'refused at its late check, and running on');
  assert.deepEqual(await meanwhile(made, made.tools.stop('temp-1', session)), { stopped: true, automations: 'not checked' });
  assert.deepEqual(made.record.filter(([method]) => method === 'POST').map(([, apiPath]) => apiPath),
    ['/api/session/ses_kid/interrupt', '/api/session/ses_new/interrupt']);
  assert.deepEqual(namesFolder(made, folder), []);
  // After its end, stop_session too, whatever folder the core gives.
  made.tools.exited(session);
  world.active = new Set(['ses_new']);
  assert.deepEqual(await meanwhile(made, made.tools.stopEnded('ses_new', folder)), { stopped: true, automations: 'not checked' });
  assert.deepEqual(namesFolder(made, folder), []);
});

test('a session that another one started, before its second check: the Stop names no folder either, open or ended', async (t) => {
  const folder = projectFolder(t);
  const world = openCodeWorld({ active: new Set(['ses_new']) });
  const made = makeTools(t, { settings: { [folder]: false }, answer: opencodeAnswers(world) });
  const { session } = launch(made, { projectPath: folder, options: BY_A_SESSION });
  assert.equal(session.opencode.isChecked, false);
  assert.deepEqual(await meanwhile(made, made.tools.stop('temp-1', session)), { stopped: true, automations: 'not checked' });
  made.tools.exited(session);
  world.active = new Set(['ses_new']);
  assert.deepEqual(await meanwhile(made, made.tools.stopEnded('ses_new', folder)), { stopped: true, automations: 'not checked' });
  assert.deepEqual(namesFolder(made, folder), []);
  // Opened again by the user, it ends as any session: its folder may be named again.
  const reopened = launch(made, { key: 'ses_new', launchId: 'ses_new', projectPath: folder, isNew: false });
  made.tools.exited(reopened.session);
  assert.deepEqual(await meanwhile(made, made.tools.stopEnded('ses_new', folder)), { stopped: true, automations: 0 });
  assert.equal(namesFolder(made, folder).length, 1, 'its automations are counted');
  // Checked and accepted, its folder is named again, as any session's.
  const checked = makeTools(t, { answer: opencodeAnswers(openCodeWorld()) });
  const other = launch(checked, { projectPath: folder, options: BY_A_SESSION });
  checked.prepared[0].deps.connect(STATE_HOME).attach(folder); // its second check, before its first request
  assert.equal(other.session.opencode.isChecked, true);
  assert.deepEqual(await meanwhile(checked, checked.tools.stop('temp-1', other.session)), { stopped: true, automations: 0 });
  assert.equal(checked.record.some(([, apiPath]) => apiPath === `/api/experimental/automation?directory=${encodeURIComponent(folder)}`), true);
});

test('stop_session on a new session whose terminal closed before its re-key: stopped by the id OpenCode has for it', async (t) => {
  const world = openCodeWorld({ active: new Set(['ses_new']) });
  const made = makeTools(t, { answer: opencodeAnswers(world) });
  const { session } = launch(made, { key: 'temp-1', launchId: 'ses_new' });
  made.tools.exited(session);
  assert.deepEqual(await meanwhile(made, made.tools.stopEnded('temp-1', APP)), { stopped: true, automations: 0 });
  assert.deepEqual(made.record.filter(([method]) => method === 'POST').map(([, apiPath]) => apiPath), ['/api/session/ses_new/interrupt']);
  assert.deepEqual([...world.active], []);
  // An id the app never had for an OpenCode session: nothing to ask.
  assert.equal(made.tools.stopEnded('temp-2', APP), null);
});
