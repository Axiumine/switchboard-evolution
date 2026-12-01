const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { readTranscriptSince } = require('../transcript-reader');

function tempTranscript(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcript-reader-'));
  const file = path.join(dir, 'session.jsonl');
  fs.writeFileSync(file, content);
  return file;
}

test('reads everything, then only what was appended', () => {
  const file = tempTranscript('{"n":1}\n{"n":2}\n');
  const first = readTranscriptSince(file, 0);
  assert.deepEqual(first.entries, [{ n: 1 }, { n: 2 }]);
  assert.equal(first.cursor, fs.statSync(file).size);
  assert.deepEqual(readTranscriptSince(file, first.cursor).entries, []);
  fs.appendFileSync(file, '{"n":3,"text":"città"}\n');
  const next = readTranscriptSince(file, first.cursor);
  assert.deepEqual(next.entries, [{ n: 3, text: 'città' }]);
  assert.equal(next.reset, false);
});

test('a line still being written waits for the next read', () => {
  const file = tempTranscript('{"n":1}\n{"n":2,"te');
  const first = readTranscriptSince(file, 0);
  assert.deepEqual(first.entries, [{ n: 1 }]);
  fs.appendFileSync(file, 'xt":"done"}\n');
  assert.deepEqual(readTranscriptSince(file, first.cursor).entries, [{ n: 2, text: 'done' }]);
});

test('blank and broken lines are skipped', () => {
  const file = tempTranscript('{"n":1}\n\nnot json\n{"n":2}\n');
  assert.deepEqual(readTranscriptSince(file, 0).entries, [{ n: 1 }, { n: 2 }]);
});

test('a rewritten, shorter file is read again from the top', () => {
  const file = tempTranscript('{"n":1}\n{"n":2}\n{"n":3}\n');
  const { cursor } = readTranscriptSince(file, 0);
  fs.writeFileSync(file, '{"n":9}\n');
  assert.deepEqual(readTranscriptSince(file, cursor), { entries: [{ n: 9 }], cursor: 8, reset: true });
});

test('a bad cursor counts as the start', () => {
  const file = tempTranscript('{"n":1}\n');
  assert.deepEqual(readTranscriptSince(file, -5).entries, [{ n: 1 }]);
  assert.deepEqual(readTranscriptSince(file, 1.5).entries, [{ n: 1 }]);
});

// --- viewer entries for any CLI ---

const { readViewerEntriesSince } = require('../transcript-reader');

test('a file-based CLI is read from its transcript and mapped by the harness', () => {
  const file = tempTranscript('{"n":1}\n{"n":2}\n');
  const harness = {
    transcriptPath: row => (row.sessionId === 's1' ? file : null),
    toViewerEntries: entries => entries.map(e => ({ mapped: e.n })),
  };
  const read = readViewerEntriesSince(harness, { sessionId: 's1' }, 0);
  assert.deepEqual(read.entries, [{ mapped: 1 }, { mapped: 2 }]);
  assert.equal(read.cursor, fs.statSync(file).size);
  assert.equal(read.reset, false);
});

test('a CLI with its own reader is asked directly, with the cursor it gave', () => {
  const calls = [];
  const harness = {
    transcriptPath: () => { throw new Error('no file to read'); },
    toViewerEntries: () => { throw new Error('already viewer entries'); },
    readEntriesSince: (row, cursor) => { calls.push([row.sessionId, cursor]); return { entries: [{ x: 1 }], cursor: 9, reset: false }; },
  };
  assert.deepEqual(readViewerEntriesSince(harness, { sessionId: 's1' }, 4), { entries: [{ x: 1 }], cursor: 9, reset: false });
  assert.deepEqual(readViewerEntriesSince(harness, { sessionId: 's1' }), { entries: [{ x: 1 }], cursor: 9, reset: false });
  assert.deepEqual(calls, [['s1', 4], ['s1', 0]]);
});

// --- the last entries of a conversation, and the pages before them ---

const { conversationTail, conversationBefore } = require('../transcript-reader');

const says = (type, text, extra = {}) => ({ type, message: { role: type, content: [{ type: 'text', text }] }, ...extra });
const toolCall = id => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: {} }] } });
const toolResult = id => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
const textOf = entry => entry.message.content[0].text;
/** `count` messages, the user's and the agent's in turn: m1, m2, … */
const messages = count => Array.from({ length: count }, (_, i) => says(i % 2 ? 'assistant' : 'user', `m${i + 1}`));

test('the tail is the end of the conversation, whatever the CLI wrote for itself after it', () => {
  const service = Array.from({ length: 600 }, () => ({ type: 'data-flow-records' }));
  const tail = conversationTail([...messages(4), ...service], 500);
  assert.deepEqual(tail.entries.map(textOf), ['m1', 'm2', 'm3', 'm4']);
  assert.deepEqual([tail.before, tail.earlier], [0, 0]);
});

test('entries marked isMeta are not part of the conversation', () => {
  const tail = conversationTail([says('user', 'm1'), says('user', 'caveat', { isMeta: true }), says('assistant', 'm2')], 2);
  assert.deepEqual(tail.entries.map(textOf), ['m1', 'm2']);
});

test('the tail says where it starts, and how many messages come before it', () => {
  const tail = conversationTail([says('user', 'm1'), toolCall('t1'), toolResult('t1'), says('assistant', 'm2'), says('user', 'm3')], 1);
  assert.deepEqual(tail.entries.map(textOf), ['m3']);
  // Four entries before it, but two messages: a tool call and its result are not messages.
  assert.deepEqual([tail.before, tail.earlier], [4, 2]);
});

test('a page before holds as many messages as asked, with the tool calls between them', () => {
  const entries = [says('user', 'm1'), says('assistant', 'm2'), toolCall('t1'), toolResult('t1'), says('assistant', 'm3'), says('user', 'm4')];
  const page = conversationBefore(entries, 5, 2);
  assert.deepEqual(page.entries, entries.slice(1, 5));
  assert.deepEqual([page.before, page.earlier], [1, 1]);
});

test('pages follow each other up to the first message, none twice and none missing', () => {
  const entries = messages(25).flatMap((message, i) => [{ type: 'data-flow-records' }, message, toolCall(`t${i}`), toolResult(`t${i}`)]);
  const tail = conversationTail(entries, 6);
  let held = tail.entries;
  let { before, earlier } = tail;
  const sizes = [];
  while (earlier) {
    const page = conversationBefore(entries, before, 10);
    sizes.push(earlier - page.earlier);
    held = [...page.entries, ...held];
    ({ before, earlier } = page);
  }
  assert.deepEqual(sizes, [10, 10, 3]);
  assert.equal(before, 0);
  assert.deepEqual(held, entries.filter(e => e.type !== 'data-flow-records'));
});

test('entries written meanwhile do not move the pages before', () => {
  const entries = messages(8);
  const { before } = conversationTail(entries, 4);
  const page = conversationBefore([...entries, ...messages(5)], before, 2);
  assert.deepEqual(page.entries.map(textOf), ['m3', 'm4']);
});

test('a page asked past the end of a rewritten transcript stops at its end', () => {
  const page = conversationBefore(messages(2), 50, 10);
  assert.deepEqual(page.entries.map(textOf), ['m1', 'm2']);
  assert.deepEqual([page.before, page.earlier], [0, 0]);
});

test('a message is something to read: text, a picture or a command, not what wraps it', () => {
  const picture = { type: 'user', message: { content: [{ type: 'image', source: { type: 'base64', data: 'AA' } }] } };
  const command = says('user', '<command-name>/compact</command-name>');
  const plain = { type: 'user', message: { content: 'just text' } };
  const read = [picture, command, plain];
  const notRead = [
    says('user', '<system-reminder>for the model</system-reminder>'),
    says('user', '<local-command-stdout>Compacted.</local-command-stdout>'),
    says('assistant', '  '),
    { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'hmm' }] } },
    { type: 'user' },
  ];
  const last = says('user', 'last');
  for (const entry of read) assert.equal(conversationTail([entry, last], 1).earlier, 1, JSON.stringify(entry));
  for (const entry of notRead) assert.equal(conversationTail([entry, last], 1).earlier, 0, JSON.stringify(entry));
});
