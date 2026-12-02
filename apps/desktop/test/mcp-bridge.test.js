const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

// The bridge writes its lock files under ~/.claude/ide: keep them out of the real one.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-bridge-test-'));
process.env.HOME = home;

const { addSink } = require('../broadcast');
const bridge = require('../mcp-bridge');

const log = { info() {}, debug() {}, warn() {}, error() {} };
const events = [];
addSink((channel, args) => { if (channel.startsWith('mcp-')) events.push([channel, ...args]); });

// A server or a client that a failed test leaves open would keep this file from ending.
const opened = new Set();
const clients = new Set();
const { createServer } = http;
http.createServer = (...args) => {
  const server = createServer(...args);
  opened.add(server);
  return server;
};

after(() => {
  bridge.shutdownAll();
  for (const ws of clients) ws.terminate();
  for (const server of opened) server.close();
  fs.rmSync(home, { recursive: true, force: true });
});

/** A Claude CLI connected to a session's MCP server (`server`). */
async function cli(sessionId) {
  const server = await bridge.startMcpServer(sessionId, [home], log);
  const { port, authToken } = server;
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, 'mcp', { headers: { 'x-claude-code-ide-authorization': authToken } });
  clients.add(ws);
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const replies = new Map();
  ws.on('message', (data) => {
    const message = JSON.parse(data.toString());
    replies.get(message.id)?.(message);
  });
  let nextId = 1;
  const call = (name, args) => {
    const id = nextId++;
    const reply = new Promise((resolve) => replies.set(id, resolve));
    ws.send(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }));
    return reply;
  };
  return { server, call, close: () => ws.close() };
}

const until = async (check) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(check(), 'timed out');
};

const diffArgs = (file) => ({ old_file_path: file, new_file_path: file, new_file_contents: 'new text\n', tab_name: `✻ [Claude Code] ${path.basename(file)}` });

test('a pending diff can be listed by a phone that connects later', async () => {
  events.length = 0;
  const file = path.join(home, 'app.js');
  fs.writeFileSync(file, 'old text\n');
  const claude = await cli('s-list');
  claude.call('openDiff', diffArgs(file));
  await until(() => events.length === 1);
  const [channel, sessionId, diffId, data] = events[0];
  assert.equal(channel, 'mcp-open-diff');
  assert.equal(sessionId, 's-list');
  assert.deepEqual(data, { oldFilePath: file, oldContent: 'old text\n', newContent: 'new text\n', tabName: '✻ [Claude Code] app.js' });
  const pending = bridge.listPendingDiffs();
  assert.equal(pending.length, 1);
  assert.equal(typeof pending[0].openedAt, 'number');
  assert.deepEqual({ ...pending[0], openedAt: 0 }, { sessionId: 's-list', diffId, ...data, openedAt: 0 });
  bridge.shutdownMcpServer('s-list');
  claude.close();
  assert.deepEqual(bridge.listPendingDiffs(), []);
});

test('the first answer wins, and every client hears it was answered', async () => {
  events.length = 0;
  const file = path.join(home, 'first.js');
  const claude = await cli('s-first');
  const reply = claude.call('openDiff', diffArgs(file));
  await until(() => events.length === 1);
  const [, , diffId] = events[0];
  assert.equal(bridge.resolvePendingDiff('s-first', diffId, 'reject', null), true);
  assert.equal(bridge.resolvePendingDiff('s-first', diffId, 'accept', null), false, 'a later answer is too late');
  assert.equal(bridge.resolvePendingDiff('s-other', diffId, 'accept', null), false);
  assert.deepEqual((await reply).result, { content: [{ type: 'text', text: 'DIFF_REJECTED' }] });
  assert.deepEqual(events.slice(1), [['mcp-diff-resolved', 's-first', diffId, 'reject']]);
  assert.deepEqual(bridge.listPendingDiffs(), []);
  bridge.shutdownMcpServer('s-first');
  claude.close();
});

test('a pending diff follows its session to a new id', async () => {
  events.length = 0;
  const claude = await cli('s-old');
  claude.call('openDiff', diffArgs(path.join(home, 'rekey.js')));
  await until(() => events.length === 1);
  bridge.rekeyMcpServer('s-old', 's-new');
  const [pending] = bridge.listPendingDiffs();
  assert.equal(pending.sessionId, 's-new');
  assert.equal(bridge.resolvePendingDiff('s-new', pending.diffId, 'accept', null), true);
  assert.deepEqual(events.at(-1), ['mcp-diff-resolved', 's-new', pending.diffId, 'accept']);
  bridge.shutdownMcpServer('s-new');
  claude.close();
});

test('a server whose lock file cannot be written does not stay open', async (t) => {
  const { writeFileSync } = fs;
  const ideDir = path.join(home, '.claude', 'ide');
  const before = fs.readdirSync(ideDir);
  let port = null;
  t.mock.method(fs, 'writeFileSync', (file, text, ...rest) => {
    port = Number(path.basename(String(file), '.lock'));
    writeFileSync(file, text.slice(0, 10), ...rest);
    throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
  });
  await assert.rejects(bridge.startMcpServer('s-failed', [home], log), { code: 'ENOSPC' });
  fs.writeFileSync.mock.restore();
  assert.deepEqual(fs.readdirSync(ideDir), before, 'no half-written file');
  await new Promise((resolve) => { setTimeout(resolve, 50); }); // it may not have listened yet
  const socket = net.connect(port, '127.0.0.1');
  t.after(() => socket.destroy());
  const outcome = await Promise.race([
    once(socket, 'connect').then(() => 'open', err => err.code),
    new Promise((resolve) => { setTimeout(resolve, 4000, 'not in time').unref(); }),
  ]);
  assert.equal(outcome, 'ECONNREFUSED');
});

test('two servers of one session id: each closes by itself, and only once', async () => {
  const ideDir = path.join(home, '.claude', 'ide');
  const locks = () => fs.readdirSync(ideDir).sort();
  const start = id => bridge.startMcpServer(id, [home], log);
  const locksOf = (...servers) => servers.map(({ port }) => `${port}.lock`).sort();

  // The second one started before the first one's session had ended.
  const [first, second] = [await start('s-same'), await start('s-same')];
  assert.deepEqual(locks(), locksOf(first, second));
  bridge.closeMcpServer(first);
  bridge.closeMcpServer(first);
  assert.deepEqual(locks(), locksOf(second), "the second one is still the id's");
  bridge.rekeyMcpServer('s-same', 's-moved');
  bridge.shutdownMcpServer('s-same');
  assert.deepEqual(locks(), locksOf(second));
  bridge.closeMcpServer(second);
  assert.deepEqual(locks(), []);

  // In the other order, and by id: only the one that has it now.
  const [third, fourth] = [await start('s-same'), await start('s-same')];
  bridge.shutdownMcpServer('s-same');
  assert.deepEqual(locks(), locksOf(third));
  for (const none of [null, undefined, fourth]) bridge.closeMcpServer(none);
  assert.deepEqual(locks(), locksOf(third));
  bridge.shutdownMcpServer('s-same');
  assert.deepEqual(locks(), [], 'then the older one, which has it again');
  bridge.shutdownMcpServer('s-same');
  const fifth = await start('s-same');

  // When the app quits, every one closes.
  await start('s-same');
  await start('s-other');
  assert.equal(locks().length, 3);
  bridge.shutdownAll();
  assert.deepEqual(locks(), []);
  for (const closed of [third, fifth]) bridge.closeMcpServer(closed);
});

test('an older server that closes takes nothing from the server that has its id now, nor from one on its port', async () => {
  events.length = 0;
  const file = path.join(home, 'twice.js');
  const pending = () => bridge.listPendingDiffs().map(diff => [diff.sessionId, diff.diffId]);
  const older = await cli('s-twice');
  const newer = await cli('s-twice');
  const reply = newer.call('openDiff', diffArgs(file));
  await until(() => events.length === 1);
  const [, , diffId] = events[0];

  bridge.closeMcpServer(older.server);
  assert.deepEqual(pending(), [['s-twice', diffId]]);
  bridge.rekeyMcpServer('s-twice', 's-twice-next');
  assert.equal(bridge.resolvePendingDiff('s-twice-next', diffId, 'reject', null), true, 'it can still be answered, also under a new id');
  assert.deepEqual((await reply).result, { content: [{ type: 'text', text: 'DIFF_REJECTED' }] });

  // Once closed, a server's id leads nowhere: a change of id brings nothing back.
  bridge.closeMcpServer(newer.server);
  events.length = 0;
  const live = await cli('s-live');
  live.call('openDiff', diffArgs(file));
  await until(() => events.length === 1);
  bridge.rekeyMcpServer('s-twice-next', 's-live');
  assert.deepEqual(pending(), [['s-live', events[0][2]]]);

  // Another server may have got its port, and its lock file has the same name.
  const lock = path.join(home, '.claude', 'ide', `${older.server.port}.lock`);
  fs.writeFileSync(lock, 'of another server');
  bridge.closeMcpServer(older.server);
  bridge.shutdownAll();
  assert.equal(fs.readFileSync(lock, 'utf8'), 'of another server');
  fs.rmSync(lock);
  for (const client of [older, newer, live]) client.close();
});

test('when a newer server of one id closes first, the older one has the id again, also after a change of id', async () => {
  const file = path.join(home, 'again.js');
  const ask = async (claude) => {
    events.length = 0;
    const reply = claude.call('openDiff', diffArgs(file));
    await until(() => events.length === 1);
    return { diffId: events[0][2], sessionId: events[0][1], reply };
  };
  // A launch that finds the session already open closes its own server. There
  // may be several, an older process that has not exited yet, and other sessions.
  const dying = await cli('s-first-one');
  const first = await cli('s-first-one');
  const others = [await cli('s-first-one'), await cli('s-first-one')];
  const stranger = await cli('s-stranger');
  for (const other of others) bridge.closeMcpServer(other.server);
  for (const olderIsOpen of [true, false]) {
    if (!olderIsOpen) bridge.closeMcpServer(dying.server);
    const diff = await ask(first);
    assert.deepEqual(bridge.listPendingDiffs().map(pending => pending.diffId), [diff.diffId], 'the newest of the others has it');
    assert.equal(bridge.resolvePendingDiff('s-first-one', diff.diffId, 'reject', null), true);
    assert.equal((await diff.reply).result.content[0].text, 'DIFF_REJECTED');
  }
  bridge.closeMcpServer(stranger.server);

  // The session's id changes to the one being opened, where another server has started.
  bridge.rekeyMcpServer('s-first-one', 's-second-id');
  const late = await cli('s-second-id');
  bridge.closeMcpServer(late.server);
  const next = await ask(first);
  assert.equal(next.sessionId, 's-second-id');
  assert.equal(bridge.resolvePendingDiff('s-second-id', next.diffId, 'reject', null), true);
  await next.reply;

  // Only an open server with that very id gets it back.
  bridge.rekeyMcpServer('s-second-id', 's-third-id');
  const alone = await cli('s-second-id');
  bridge.closeMcpServer(alone.server);
  bridge.rekeyMcpServer('s-second-id', 's-nobody');
  const last = await ask(first);
  assert.equal(last.sessionId, 's-third-id');
  assert.equal(bridge.resolvePendingDiff('s-third-id', last.diffId, 'reject', null), true);
  bridge.shutdownMcpServer('s-third-id');
  bridge.shutdownMcpServer('s-third-id');
  assert.deepEqual(fs.readdirSync(path.join(home, '.claude', 'ide')), []);
  for (const client of [dying, first, ...others, stranger, late, alone]) client.close();
});
