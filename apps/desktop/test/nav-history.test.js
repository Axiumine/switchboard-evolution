// nav-history.js: the screens the mouse's back button goes back through.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { DEFAULT_DEPTH, MAX_DEPTH, normalizeDepth, createNavHistory } = require('../public/nav-history');

const screen = (key, extra = {}) => ({ key, ...extra });
const keys = history => history.snapshot().map(e => e.key);

test('the depth of a setting is a whole number from 0 to the maximum', () => {
  assert.equal(normalizeDepth(7), 7);
  assert.equal(normalizeDepth(0), 0);
  assert.equal(normalizeDepth(7.9), 7);
  assert.equal(normalizeDepth(-3), 0);
  assert.equal(normalizeDepth(MAX_DEPTH + 50), MAX_DEPTH);
  assert.equal(normalizeDepth(undefined), DEFAULT_DEPTH);
  assert.equal(normalizeDepth('12'), DEFAULT_DEPTH);
  assert.equal(normalizeDepth(NaN, 4), 4);
});

test('screens are recorded in order, and the same screen twice is one', () => {
  const h = createNavHistory({ depth: 10 });
  assert.equal(h.record(screen('a')), true);
  assert.equal(h.record(screen('a')), false);
  assert.equal(h.record(screen('b')), true);
  assert.equal(h.record(screen('a')), true);
  assert.deepEqual(keys(h), ['a', 'b', 'a']);
});

test('the same screen again refreshes what it carries', () => {
  const h = createNavHistory();
  h.record(screen('a', { n: 1 }));
  h.record(screen('a', { n: 2 }));
  assert.deepEqual(h.snapshot(), [{ key: 'a', n: 2 }]);
});

test('an entry without a key is not recorded', () => {
  const h = createNavHistory();
  assert.equal(h.record(null), false);
  assert.equal(h.record({}), false);
  assert.equal(h.record({ key: 3 }), false);
  assert.equal(h.size, 0);
});

test('the depth is how many screens back: depth + 1 entries are kept', () => {
  const h = createNavHistory({ depth: 3 });
  for (const k of ['a', 'b', 'c', 'd', 'e', 'f']) h.record(screen(k));
  assert.deepEqual(keys(h), ['c', 'd', 'e', 'f']);
});

test('lowering the depth drops the oldest screens, raising it keeps them', () => {
  const h = createNavHistory({ depth: 5 });
  for (const k of ['a', 'b', 'c', 'd', 'e']) h.record(screen(k));
  h.setDepth(2);
  assert.deepEqual(keys(h), ['c', 'd', 'e']);
  h.setDepth(50);
  assert.deepEqual(keys(h), ['c', 'd', 'e']);
  h.setDepth('nonsense');
  assert.equal(h.depth, 50);
});

test('depth 0 turns the history off and forgets it', async () => {
  const h = createNavHistory({ depth: 5 });
  h.record(screen('a'));
  h.record(screen('b'));
  h.setDepth(0);
  assert.equal(h.size, 0);
  assert.equal(h.record(screen('c')), false);
  assert.equal(h.canBack(), false);
  assert.equal(await h.back(() => true), null);
});

test('back brings the screen before the current one, and it becomes the current one', async () => {
  const h = createNavHistory();
  for (const k of ['a', 'b', 'c']) h.record(screen(k));
  const shown = [];
  const target = await h.back(entry => { shown.push(entry.key); return true; });
  assert.equal(target.key, 'b');
  assert.deepEqual(shown, ['b']);
  assert.deepEqual(keys(h), ['a', 'b']);
  assert.equal((await h.back(() => true)).key, 'a');
  assert.equal(h.canBack(), false);
  assert.equal(await h.back(() => { throw new Error('not called'); }), null);
  assert.deepEqual(keys(h), ['a']);
});

test('a screen that cannot come back is skipped for the one before it', async () => {
  const h = createNavHistory();
  for (const k of ['a', 'b', 'c', 'd']) h.record(screen(k));
  const tried = [];
  const target = await h.back(entry => { tried.push(entry.key); return entry.key === 'a'; });
  assert.deepEqual(tried, ['c', 'b', 'a']);
  assert.equal(target.key, 'a');
  assert.deepEqual(keys(h), ['a']);
});

test('a restore that throws counts as one that could not', async () => {
  const h = createNavHistory();
  for (const k of ['a', 'b', 'c']) h.record(screen(k));
  const target = await h.back(entry => { if (entry.key === 'b') throw new Error('gone'); return true; });
  assert.equal(target.key, 'a');
});

test('nothing comes back: no target', async () => {
  const h = createNavHistory();
  for (const k of ['a', 'b']) h.record(screen(k));
  assert.equal(await h.back(() => false), null);
});

test('nothing is recorded while a screen comes back', async () => {
  const h = createNavHistory();
  for (const k of ['a', 'b', 'c']) h.record(screen(k));
  let during = null;
  await h.back(() => { during = h.record(screen('noise')); return true; });
  assert.equal(during, false);
  assert.deepEqual(keys(h), ['a', 'b']);
  assert.equal(h.going, false);
  assert.equal(h.record(screen('c')), true);
});

test('a second back during one that is still running is ignored', async () => {
  const h = createNavHistory();
  for (const k of ['a', 'b', 'c']) h.record(screen(k));
  let release;
  const first = h.back(() => new Promise(resolve => { release = () => resolve(true); }));
  assert.equal(await h.back(() => true), null);
  release();
  assert.equal((await first).key, 'b');
  assert.deepEqual(keys(h), ['a', 'b']);
});

test('settle puts what is really on show in the place of the entry brought back', async () => {
  const h = createNavHistory();
  for (const k of ['a', 'b', 'c']) h.record(screen(k));
  await h.back(() => true);
  h.settle(screen('b2'));
  assert.deepEqual(keys(h), ['a', 'b2']);
  h.setDepth(0);
  h.settle(screen('x'));
  assert.equal(h.size, 0);
});

test('going back and then somewhere new drops the screens that were left', async () => {
  const h = createNavHistory();
  for (const k of ['a', 'b', 'c']) h.record(screen(k));
  await h.back(() => true);
  h.record(screen('d'));
  assert.deepEqual(keys(h), ['a', 'b', 'd']);
});
