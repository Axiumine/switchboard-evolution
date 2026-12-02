// The files of a squad (squad-store.js): its numbered messages, what each
// member has read, and story.md for the user. Each test has a folder of its own.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createSquadStore } = require('../squad-store');

const AT = Date.UTC(2026, 11, 2, 10, 0, 0);

function makeStore(t, { now = () => AT } = {}) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'squads-')), 'squads');
  t.after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));
  return { dir, store: createSquadStore({ dir, now }) };
}

const modeOf = file => fs.statSync(file).mode & 0o777;

test('messages are numbered files with who, to whom, the subject and the time, then the body', (t) => {
  const { dir, store } = makeStore(t);
  const first = store.post({ squadId: 'sq', from: 'lead', to: 'dev1', subject: 'Task: parser', body: 'Write the parser.\n\nThen the tests.' });
  const second = store.post({ squadId: 'sq', from: 'dev2', to: 'all', subject: 'Done: lexer', body: '' });
  assert.deepEqual([first.number, second.number], [1, 2]);
  assert.equal(first.file, path.join(dir, 'sq', 'messages', '0001-lead-to-dev1.md'));
  assert.equal(second.file, path.join(dir, 'sq', 'messages', '0002-dev2-to-all.md'));
  assert.equal(fs.readFileSync(first.file, 'utf8'),
    'From: lead\nTo: dev1\nSubject: Task: parser\nAt: 2026-12-02T10:00:00.000Z\n\nWrite the parser.\n\nThen the tests.');
  // Only the user may read them.
  for (const folder of [path.join(dir, 'sq'), path.join(dir, 'sq', 'messages')]) assert.equal(modeOf(folder), 0o700, folder);
  assert.equal(modeOf(first.file), 0o600);
});

test('the next number follows the highest there, also for another store over the same folder', (t) => {
  const { dir, store } = makeStore(t);
  store.post({ squadId: 'sq', from: 'lead', to: 'dev1', subject: 'One', body: '' });
  fs.writeFileSync(path.join(dir, 'sq', 'messages', '0041-lead-to-dev1.md'), 'From: lead\nTo: dev1\nSubject: Old\nAt: x\n\n');
  fs.writeFileSync(path.join(dir, 'sq', 'messages', 'notes.txt'), 'not a message');
  const again = createSquadStore({ dir, now: () => AT });
  assert.equal(again.post({ squadId: 'sq', from: 'lead', to: 'dev1', subject: 'Next', body: '' }).number, 42);
  assert.equal(store.post({ squadId: 'other', from: 'lead', to: 'dev1', subject: 'Own numbers', body: '' }).number, 1, 'each squad counts its own');
});

test('unread gives what was sent to a member or to all, once; peek leaves it unread', (t) => {
  const { store } = makeStore(t);
  store.post({ squadId: 'sq', from: 'lead', to: 'dev1', subject: 'Task: parser', body: 'Go.' });
  store.post({ squadId: 'sq', from: 'lead', to: 'dev2', subject: 'Task: lexer', body: 'Go too.' });
  store.post({ squadId: 'sq', from: 'dev2', to: 'all', subject: 'Heads up', body: 'Shared file.' });
  store.post({ squadId: 'sq', from: 'dev1', to: 'all', subject: 'Mine', body: 'Not for me.' });

  const expected = [
    { number: 1, from: 'lead', to: 'dev1', subject: 'Task: parser', at: '2026-12-02T10:00:00.000Z', body: 'Go.' },
    { number: 3, from: 'dev2', to: 'all', subject: 'Heads up', at: '2026-12-02T10:00:00.000Z', body: 'Shared file.' },
  ];
  assert.deepEqual(store.unread('sq', 'dev1', { peek: true }), expected, 'its own message to all is not its to read');
  assert.deepEqual(store.unread('sq', 'dev1'), expected, 'peek moved nothing');
  assert.deepEqual(store.unread('sq', 'dev1'), []);
  store.post({ squadId: 'sq', from: 'lead', to: 'dev1', subject: 'More', body: '' });
  assert.deepEqual(store.unread('sq', 'dev1').map(message => message.number), [5]);
  assert.deepEqual(store.unread('sq', 'dev2').map(message => message.number), [2, 4], 'each member has its own place');
  assert.deepEqual(store.unread('sq', 'dev3').map(message => message.number), [3, 4], 'one that joins later reads what was sent to all');
  assert.deepEqual(store.unread('empty', 'dev1'), [], 'a squad with no messages yet');
});

test('a squad id or a name that could leave the folder is refused before anything is written', (t) => {
  const { dir, store } = makeStore(t);
  const message = { squadId: 'sq', from: 'lead', to: 'dev1', subject: 'S', body: '' };
  for (const bad of [{ squadId: '../x' }, { squadId: '' }, { squadId: 'a/b' }, { from: '../lead' }, { to: 'Dev' }, { to: 'a b' }, { subject: 'two\nlines' }]) {
    assert.throws(() => store.post({ ...message, ...bad }), undefined, JSON.stringify(bad));
  }
  assert.throws(() => store.unread('sq', '../lead'));
  assert.throws(() => store.writeStory('..', []));
  assert.equal(fs.existsSync(dir), false);
});

test('story.md has the members and every message in order, and is written again each time', (t) => {
  const { dir, store } = makeStore(t);
  const members = [
    { name: 'lead', cli: 'claude', project: 'App', state: 'working' },
    { name: 'dev1', cli: 'codex', project: null, state: 'idle' },
  ];
  store.post({ squadId: 'sq', from: 'lead', to: 'dev1', subject: 'Task: parser', body: 'Write it.' });
  store.post({ squadId: 'sq', from: 'dev1', to: 'lead', subject: 'Done: parser', body: 'Written | tested.' });
  const file = store.writeStory('sq', members);
  assert.equal(file, path.join(dir, 'sq', 'story.md'));
  assert.equal(modeOf(file), 0o600);
  const story = fs.readFileSync(file, 'utf8');
  assert.match(story, /^# Squad messages\n/);
  assert.ok(story.includes('| Name | CLI | Project | State |\n|---|---|---|---|\n| lead | claude | App | working |\n| dev1 | codex | — | idle |\n'), story);
  const first = story.indexOf('0001 · lead → dev1: Task: parser');
  const second = story.indexOf('0002 · dev1 → lead: Done: parser');
  assert.ok(first > 0 && second > first, story);
  assert.ok(story.includes('Write it.') && story.includes('Written | tested.'));

  store.post({ squadId: 'sq', from: 'lead', to: 'owner', subject: 'Decide', body: 'A or B?' });
  store.writeStory('sq', [{ name: 'lead|x', cli: 'claude', project: 'A\nB', state: 'idle' }]);
  const again = fs.readFileSync(file, 'utf8');
  assert.ok(again.includes('0003 · lead → owner: Decide'));
  assert.ok(again.includes('| lead\\|x | claude | A B | idle |'), 'a cell stays one cell');
  assert.equal(fs.readdirSync(path.join(dir, 'sq')).filter(name => name.endsWith('.tmp')).length, 0);
});

// --- Status and claimed files (design 9) ---

const MINUTE = 60_000;

test("a member's status is a file of its own; a field left out stays, an empty one goes", (t) => {
  let clock = AT;
  const { dir, store } = makeStore(t, { now: () => clock });
  assert.equal(store.statusOf('sq', 'dev1'), null);
  store.setStatus('sq', 'dev1', { issue: 'The parser', files: 'src/parse.js', next: 'Write the tests\nthen run them' });
  const file = path.join(dir, 'sq', 'status', 'dev1.md');
  assert.equal(fs.readFileSync(file, 'utf8'),
    'Issue: The parser\nFiles: src/parse.js\nNext: Write the tests then run them\nAt: 2026-12-02T10:00:00.000Z\n');
  assert.equal(modeOf(file), 0o600);
  clock += MINUTE;
  store.setStatus('sq', 'dev1', { next: 'Review', blocked: 'Waiting for the lexer', files: '' });
  assert.deepEqual(store.statusOf('sq', 'dev1'), {
    issue: 'The parser', next: 'Review', blocked: 'Waiting for the lexer', at: '2026-12-02T10:01:00.000Z',
  });
  assert.throws(() => store.setStatus('sq', '../dev1', { next: 'x' }));
});

test('a claim is always recorded, and says which claims of others it meets; a folder ends with /', (t) => {
  let clock = AT;
  const { dir, store } = makeStore(t, { now: () => clock });
  const until = minutes => new Date(clock + minutes * MINUTE).toISOString();
  assert.deepEqual(store.claim('sq', 'dev1', '/Users/demo/app', ['src/'], 60), { conflicts: [] });
  const dev1Until = until(60);
  clock += MINUTE;
  assert.deepEqual(store.claim('sq', 'dev2', '/Users/demo/app', ['src/parse.js', 'README.md'], 30), {
    conflicts: [{ path: '/Users/demo/app/src/', by: 'dev1', until: dev1Until }],
  });
  assert.deepEqual(store.claims('sq'), [
    { path: '/Users/demo/app/src/', by: 'dev1', until: dev1Until },
    { path: '/Users/demo/app/src/parse.js', by: 'dev2', until: until(30) },
    { path: '/Users/demo/app/README.md', by: 'dev2', until: until(30) },
  ]);
  assert.equal(modeOf(path.join(dir, 'sq', 'claims.json')), 0o600);
  // Each way: a folder meets what is under it, and the path without its /; a path from another folder is the same path.
  // Each claim of another is said once.
  assert.deepEqual(store.claim('sq', 'dev3', '/Users/demo/app/src', ['./', '/Users/demo/app/src'], 60).conflicts.map(c => [c.path, c.by]), [
    ['/Users/demo/app/src/', 'dev1'], ['/Users/demo/app/src/parse.js', 'dev2'],
  ]);
  assert.deepEqual(store.claim('sq', 'dev4', '/Users/demo/other', ['src/', '../app/srcx'], 60).conflicts, [], 'not inside');
  // One's own claims meet nothing, and a claim again takes the new time.
  assert.deepEqual(store.claim('sq', 'dev1', '/Users/demo/app', ['src/'], 120).conflicts.map(c => c.by), ['dev2', 'dev3', 'dev3']);
  assert.equal(store.claims('sq').filter(c => c.by === 'dev1').length, 1);
  assert.equal(store.claims('sq').find(c => c.by === 'dev1').until, until(120));
});

test('claims end at their time, and release takes them away: the paths named, or all of a member', (t) => {
  let clock = AT;
  const { store } = makeStore(t, { now: () => clock });
  store.claim('sq', 'dev1', '/Users/demo/app', ['src/', 'docs/a.md', 'docs/b.md'], 60);
  store.claim('sq', 'dev2', '/Users/demo/app', ['test/'], 120);
  clock += 61 * MINUTE;
  assert.deepEqual(store.claims('sq').map(c => [c.path, c.by]), [['/Users/demo/app/test/', 'dev2']], "dev1's are over");
  assert.deepEqual(store.claim('sq', 'dev3', '/Users/demo/app', ['src/x.js'], 60).conflicts, []);

  store.claim('sq', 'dev1', '/Users/demo/app', ['src/', 'docs/a.md', 'docs/b.md'], 60);
  assert.equal(store.release('sq', 'dev1', ['docs/a.md'], '/Users/demo/app'), 1);
  assert.deepEqual(store.claims('sq').filter(c => c.by === 'dev1').map(c => c.path), ['/Users/demo/app/src/', '/Users/demo/app/docs/b.md']);
  assert.equal(store.release('sq', 'dev1', null), 2);
  assert.deepEqual(store.claims('sq').map(c => c.by), ['dev2', 'dev3'], 'only its own');
  assert.equal(store.release('sq', 'nobody', null), 0);
  assert.deepEqual(store.claims('empty'), []);
});

test('story.md shows what each member does and the files that are claimed', (t) => {
  const { store } = makeStore(t);
  store.setStatus('sq', 'dev1', { issue: 'The parser', next: 'Tests' });
  store.claim('sq', 'dev1', '/Users/demo/app', ['src/'], 60);
  const story = fs.readFileSync(store.writeStory('sq', [
    { name: 'lead', cli: 'claude', project: 'App', state: 'idle' },
    { name: 'dev1', cli: 'codex', project: 'App', state: 'working' },
  ]), 'utf8');
  assert.ok(story.includes('## Status\n\n### dev1\n\nIssue: The parser\nNext: Tests\nAt: 2026-12-02T10:00:00.000Z\n'), story);
  assert.ok(story.includes('## Claimed files\n\n| Path | By | Until |\n|---|---|---|\n| /Users/demo/app/src/ | dev1 | 2026-12-02T11:00:00.000Z |\n'), story);
  assert.ok(story.indexOf('## Status') < story.indexOf('## Messages'));
});
