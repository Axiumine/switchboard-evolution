const test = require('node:test');
const assert = require('node:assert/strict');

const { shouldStartFresh, shouldBlockArchivedSession, findOpenSession } = require('../session-launch');
const claude = require('../harnesses/claude');

test('a pre-seeded session resumes before the cache indexer sees it', () => {
  const startFresh = shouldStartFresh({
    isNew: false,
    isPlainTerminal: false,
    hasCachedSession: false,
    resumeExisting: true,
  });

  assert.equal(startFresh, false);
  assert.deepEqual(claude.buildLaunchArgs({
    sessionId: '627625e6-a53a-43d8-a0c2-c1b1cf4c9fed',
    isNew: startFresh,
  }), ['--resume', '627625e6-a53a-43d8-a0c2-c1b1cf4c9fed']);
});

test('an uncached ordinary session still starts fresh', () => {
  assert.equal(shouldStartFresh({
    isNew: false,
    isPlainTerminal: false,
    hasCachedSession: false,
    resumeExisting: false,
  }), true);
});

test('new-session requests always start fresh', () => {
  assert.equal(shouldStartFresh({
    isNew: true,
    isPlainTerminal: false,
    hasCachedSession: true,
    resumeExisting: true,
  }), true);
});

test('a cached existing session resumes normally', () => {
  assert.equal(shouldStartFresh({
    isNew: false,
    isPlainTerminal: false,
    hasCachedSession: true,
    resumeExisting: false,
  }), false);
});

test('an archived existing session is blocked until it is unarchived', () => {
  assert.equal(shouldBlockArchivedSession({
    isNew: false,
    isPlainTerminal: false,
    archived: 1,
  }), true);
  assert.equal(shouldBlockArchivedSession({
    isNew: false,
    isPlainTerminal: false,
    archived: 0,
  }), false);
});

test('archive metadata does not block new or plain terminal launches', () => {
  assert.equal(shouldBlockArchivedSession({
    isNew: true,
    isPlainTerminal: false,
    archived: 1,
  }), false);
  assert.equal(shouldBlockArchivedSession({
    isNew: false,
    isPlainTerminal: true,
    archived: 1,
  }), false);
});

test('the open session a launch is for: by its ids now, or by the id it was started under since', () => {
  const none = new Set();
  const find = (entries, openBefore = none) => findOpenSession(new Map(entries), 'one', openBefore);
  const plain = { exited: false };
  const real = { exited: false, realSessionId: 'one' };
  const started = { exited: false, realSessionId: 'two', launchedAs: 'one' };
  assert.equal(find([]), null);
  assert.equal(find([['other', plain], ['two', { exited: false, realSessionId: 'two' }]]), null);
  assert.deepEqual(find([['one', plain]]), ['one', plain]);
  assert.deepEqual(find([['key', real]]), ['key', real], 'with its key');
  assert.deepEqual(find([['two', started]]), ['two', started], 'started since, and has another id now');
  assert.equal(find([['two', started]], new Set([started])), null, 'open before: it had left the id');
  // The one that has the id now comes first, also after the other in the list.
  assert.deepEqual(find([['two', started], ['one', plain]]), ['one', plain]);
  assert.deepEqual(find([['one', plain]], new Set([plain])), ['one', plain]);
  for (const ended of [{ ...plain, exited: true }, { ...real, exited: true }, { ...started, exited: true }]) {
    assert.equal(find([['one', ended]]), null);
    assert.equal(find([['two', ended]]), null);
  }
});
