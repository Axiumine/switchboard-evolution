// The window's Stop (public/app.js confirmAndStopSession): the terminal closes
// anyway, and when OpenCode's service could not confirm that the agent stopped,
// the user is told.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
const source = app.slice(app.indexOf('async function confirmAndStopSession('), app.indexOf('// --- Terminal header controls ---'));

function setup(answer) {
  const seen = { alerts: [], stops: [], refreshed: 0 };
  const shown = { style: { display: '' } };
  const context = vm.createContext({
    confirm: () => true,
    alert: (text) => { seen.alerts.push(text); },
    window: { api: { stopSession: async (id) => { seen.stops.push(id); return answer; } } },
    activePtyIds: new Set(['s1']),
    gridViewActive: false, activeSessionId: 's1',
    setActiveSession: () => {}, terminalHeader: shown, placeholder: shown,
    refreshSidebar: () => { seen.refreshed += 1; },
  });
  vm.runInContext(source, context);
  return { context, seen };
}

test('a Stop that could not be confirmed says so, and the session is closed in the window as always', async () => {
  const sentence = 'Switchboard could not confirm that this session stopped.';
  const unsure = setup({ ok: false, error: sentence, unconfirmed: true, automations: 'not checked' });
  await unsure.context.confirmAndStopSession('s1');
  assert.deepEqual(unsure.seen.alerts, [sentence]);
  assert.deepEqual([unsure.seen.stops, unsure.context.activePtyIds.has('s1'), unsure.seen.refreshed], [['s1'], false, 1]);
  for (const answer of [{ ok: true }, { ok: true, automations: 2 }, { ok: false, error: 'not running' }, undefined]) {
    const plain = setup(answer);
    await plain.context.confirmAndStopSession('s1');
    assert.deepEqual(plain.seen.alerts, [], JSON.stringify(answer));
  }
});
