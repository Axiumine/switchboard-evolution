// What a Claude or Codex session gets for Switchboard's tools, and the files
// with Claude's, in real temporary folders. session-tools.test.js has the app
// around them.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const codex = require('../harnesses/codex');
const {
  SERVER_NAME, isTokenVar, newLaunchId, sessionMcpOptions, removeLaunchFiles, removeSessionMcpFiles, tokensIn, withoutSecrets,
  withoutToken,
} = require('../session-mcp-config');

const onPosix = { skip: process.platform === 'win32' && 'modes and links are different there' };
const URL_ = 'http://127.0.0.1:47000/mcp';
const CBM = { type: 'stdio', command: '/opt/cbm/codebase-memory-mcp', args: ['--tool-profile=scout'] };

/** A folder for the files that does not exist yet, in a temporary one. */
function newFolder(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'session-mcp-config-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return path.join(base, 'session-mcp');
}

const modeOf = file => (fs.lstatSync(file).mode & 0o777).toString(8);
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const forClaude = (dir, rest = {}) => sessionMcpOptions({ harnessId: 'claude', url: URL_, token: 't1', dir, sessionId: 'a', ...rest });

// --- What each CLI gets ---

test('Claude gets one config with the graph and Switchboard\'s server', (t) => {
  const dir = newFolder(t);
  const graph = { mcpConfig: '/cbm/mcp-all.json', claudeServers: { cbm: CBM } };
  assert.deepEqual(forClaude(dir, { graph }), { mcpConfig: path.join(dir, 'a.json') });
  assert.deepEqual(read(path.join(dir, 'a.json')), {
    mcpServers: {
      cbm: CBM,
      switchboard_evolution: { type: 'http', url: URL_, headers: { Authorization: 'Bearer t1' }, timeout: 660000 },
    },
  });
  assert.deepEqual(fs.readdirSync(dir), ['a.json']);
  assert.deepEqual(graph, { mcpConfig: '/cbm/mcp-all.json', claudeServers: { cbm: CBM } });
});

test('without the graph, Claude gets Switchboard\'s server alone', (t) => {
  for (const graph of [undefined, {}]) {
    const dir = newFolder(t);
    assert.deepEqual(Object.keys(read(forClaude(dir, { graph }).mcpConfig).mcpServers), ['switchboard_evolution']);
  }
});

test('Codex gets Switchboard\'s server over HTTP with its token in the environment, and no file', (t) => {
  const dir = newFolder(t);
  const forCodex = graph => sessionMcpOptions({ harnessId: 'codex', url: URL_, token: 't1', graph, dir, sessionId: 'a' });
  const switchboard = {
    name: 'switchboard_evolution', url: URL_, toolTimeoutSec: 660, approvalMode: 'approve',
  };
  const cbm = { name: 'cbm', command: '/opt/cbm', args: [] };
  const graph = { mcpServers: [cbm] };
  for (const [given, others] of [[graph, [cbm]], [undefined, []], [{}, []]]) {
    const { mcpServers, env, ...rest } = forCodex(given);
    const [name] = Object.keys(env);
    assert.deepEqual([mcpServers, env, rest], [[...others, { ...switchboard, bearerTokenEnvVar: name }], { [name]: 't1' }, {}]);
  }
  assert.deepEqual(graph, { mcpServers: [cbm] });
  assert.equal(fs.existsSync(dir), false);
});

test('the variable with Codex\'s token has a new random name each time, whatever it is for', (t) => {
  t.mock.method(Date, 'now', () => 1767261600000);
  const bytes = t.mock.method(crypto, 'randomBytes');
  const nameFor = (token = 't1', sessionId = 'a') => Object.keys(sessionMcpOptions({ harnessId: 'codex', url: URL_, token, sessionId }).env)[0];
  const names = Array.from({ length: 1000 }, () => nameFor());
  assert.equal(new Set(names).size, 1000, 'the same session, token and time');
  for (const name of names) {
    assert.match(name, /^SWITCHBOARD_MCP_TOKEN_[0-9a-f]{32}$/);
    assert.ok(isTokenVar(name));
  }
  assert.deepEqual(bytes.mock.calls.map(call => call.arguments), names.map(() => [16]));
  assert.deepEqual(names, bytes.mock.calls.map(call => `SWITCHBOARD_MCP_TOKEN_${call.result.toString('hex')}`), 'all of it is random');
  // Only Codex gets one.
  const dir = newFolder(t);
  for (const harnessId of ['claude', 'opencode']) {
    const given = sessionMcpOptions({ harnessId, url: URL_, token: 't1', graph: {}, dir, sessionId: harnessId });
    assert.equal('env' in given || JSON.stringify(given).includes('TOKEN'), false);
  }
});

test('every name that starts like the variable of a token is one, in any case', () => {
  const random = `SWITCHBOARD_MCP_TOKEN_${'0f'.repeat(16)}`;
  const names = ['SWITCHBOARD_MCP_TOKEN', random, random.toLowerCase(), 'Switchboard_Mcp_Token', 'switchboard_mcp_token_X', 'SWITCHBOARD_MCP_TOKENS'];
  for (const name of names) assert.equal(isTokenVar(name), true, name);
  for (const name of ['', 'SWITCHBOARD_MCP_TOKE', 'SWITCHBOARD_DATA_DIR', 'MY_SWITCHBOARD_MCP_TOKEN', ' SWITCHBOARD_MCP_TOKEN']) assert.equal(isTokenVar(name), false, name);
  assert.deepEqual(tokensIn({ ...Object.fromEntries(names.map((name, i) => [name, `t${i}`])), OTHER: 'o', MY_SWITCHBOARD_MCP_TOKEN: 'm' }), names.map((_name, i) => `t${i}`));
  for (const none of [{}, undefined, null, { SWITCHBOARD_MCP_TOKEN: '' }, { SWITCHBOARD_MCP_TOKEN: undefined }]) assert.deepEqual(tokensIn(none), []);
});

test('a server of the user\'s named switchboard stays apart from Switchboard\'s own', (t) => {
  assert.equal(SERVER_NAME, 'switchboard_evolution');
  const graph = { claudeServers: { cbm: CBM }, mcpServers: [{ name: 'cbm', command: '/opt/cbm', args: [] }] };
  const claudeServers = read(forClaude(newFolder(t), { graph }).mcpConfig).mcpServers;
  const { mcpServers } = sessionMcpOptions({ harnessId: 'codex', url: URL_, token: 't1', graph, sessionId: 'a' });
  const args = codex.buildLaunchArgs({ sessionId: 'a', isNew: true, options: { mcpServers } });
  const theirs = {
    stdio: [{ type: 'stdio', command: '/Users/demo/server', args: ['--fast'] }, { command: '/Users/demo/server', args: ['--fast'] }],
    HTTP: [{ type: 'http', url: 'https://example.com/mcp', headers: { A: 'b' } }, { url: 'https://example.com/mcp', bearer_token_env_var: 'DEMO' }],
  };
  for (const [kind, [inClaude, inCodex]] of Object.entries(theirs)) {
    // Claude adds the servers of the file by their names, and theirs are replaced by those.
    const merged = { switchboard: inClaude, ...claudeServers };
    assert.deepEqual(Object.keys(merged), ['switchboard', 'cbm', 'switchboard_evolution'], kind);
    assert.deepEqual([merged.switchboard, merged.switchboard_evolution.url], [inClaude, URL_], kind);

    // Codex sets each -c option in its config, one key at a time.
    const config = { switchboard: structuredClone(inCodex) };
    for (const [i, arg] of args.entries()) {
      const [, name, key, value] = (args[i - 1] === '-c' && /^mcp_servers\.([\w-]+)\.(\w+)=(.*)$/.exec(arg)) || [];
      if (name) (config[name] ??= {})[key] = JSON.parse(value);
    }
    assert.deepEqual(Object.keys(config), ['switchboard', 'cbm', 'switchboard_evolution'], kind);
    assert.deepEqual(config.switchboard, inCodex, kind);
    assert.deepEqual(config.cbm, { command: '/opt/cbm', args: [] }, kind);
    assert.deepEqual([config.switchboard_evolution.url, config.switchboard_evolution.command], [URL_, undefined], kind);
    assert.equal(config.switchboard_evolution.default_tools_approval_mode, 'approve', kind);
  }
});

test('OpenCode gets no HTTP server', (t) => {
  const dir = newFolder(t);
  assert.deepEqual(sessionMcpOptions({ harnessId: 'opencode', url: URL_, token: 't1', graph: {}, dir, sessionId: 'a' }), {});
  assert.equal(fs.existsSync(dir), false);
});

// --- Claude's file ---

test('the folder and the file are for this user only, whatever the umask, also when the folder was there', onPosix, (t) => {
  const before = process.umask();
  t.after(() => process.umask(before));
  for (const umask of [0, 0o022, 0o277]) {
    for (const there of [null, 0o755, 0o777, 0o500]) {
      const dir = newFolder(t);
      process.umask(0);
      if (there) fs.mkdirSync(dir, { mode: there });
      process.umask(umask);
      const { mcpConfig } = forClaude(dir);
      process.umask(before);
      assert.deepEqual([modeOf(dir), modeOf(mcpConfig)], ['700', '600'], `umask ${umask.toString(8)}, folder ${there?.toString(8)}`);
    }
  }
});

test('the file is written under a new name first, for this user only, and then renamed', onPosix, (t) => {
  const dir = newFolder(t);
  const opened = [];
  const renamed = [];
  const { openSync, renameSync } = fs;
  t.mock.method(fs, 'openSync', (file, flags, mode) => {
    opened.push([file, flags, mode]);
    return openSync(file, flags, mode);
  });
  t.mock.method(fs, 'renameSync', (from, to) => {
    renamed.push([from, to, modeOf(from), read(from).mcpServers.switchboard_evolution.url, fs.existsSync(to)]);
    return renameSync(from, to);
  });
  forClaude(dir);
  forClaude(dir, { sessionId: 'b' });
  assert.deepEqual(opened.map(([, ...rest]) => rest), [['wx', 0o600], ['wx', 0o600]]);
  const names = opened.map(([file]) => file);
  assert.deepEqual(renamed, [
    [names[0], path.join(dir, 'a.json'), '600', URL_, false],
    [names[1], path.join(dir, 'b.json'), '600', URL_, false],
  ]);
  assert.deepEqual(names.map(name => path.dirname(name)), [dir, dir]);
  // The clean-up knows whose they are.
  assert.match(path.basename(names[0]), /^a\.[^/]+\.json$/);
  assert.match(path.basename(names[1]), /^b\.[^/]+\.json$/);
  assert.notEqual(path.basename(names[0]).slice(1), path.basename(names[1]).slice(1));
});

test('a file that cannot be written is an error, and leaves nothing', (t) => {
  const steps = ['mkdirSync', 'lstatSync', 'chmodSync', 'openSync', 'fchmodSync', 'writeFileSync', 'closeSync', 'renameSync'];
  for (const step of steps) {
    const dir = newFolder(t);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'b.json'), 'another session');
    const real = fs[step];
    const mock = t.mock.method(fs, step, (...args) => {
      // As late as it can fail: after it did its work, or half of it.
      if (step === 'writeFileSync') real(args[0], String(args[1]).slice(0, 20));
      if (step === 'closeSync') real(...args);
      throw Object.assign(new Error(`${step} failed`), { code: 'ENOSPC' });
    });
    let error = null;
    try { forClaude(dir); } catch (err) { error = err; }
    const calls = mock.mock.callCount();
    mock.mock.restore();
    assert.ok(calls > 0, `${step} is used`);
    assert.equal(error?.code, 'ENOSPC', step);
    assert.ok(!String(error.message).includes('t1'), step);
    assert.deepEqual(fs.readdirSync(dir), ['b.json'], step);
  }
});

test('a temporary file of somebody else is neither used nor removed', onPosix, (t) => {
  const dir = newFolder(t);
  fs.mkdirSync(dir);
  const { openSync } = fs;
  let taken = null;
  const mock = t.mock.method(fs, 'openSync', (file, ...rest) => {
    taken = file;
    fs.symlinkSync(path.join(dir, 'nowhere'), file);
    return openSync(file, ...rest);
  });
  assert.throws(() => forClaude(dir), { code: 'EEXIST' });
  mock.mock.restore();
  assert.deepEqual(fs.readdirSync(dir), [path.basename(taken)]);
});

test('an id that cannot be a file name gets no file, anywhere', (t) => {
  const bad = ['', '.', '..', '../a', 'a/b', 'a\\b', 'a.b', 'a b', 'a\n', 'a\0', 'à', '/a', '~', '$(id)', 'a:b', null, undefined, 7, {}, ['a']];
  for (const sessionId of bad) {
    const dir = newFolder(t);
    assert.throws(() => newLaunchId(dir, sessionId), /file name/, JSON.stringify(sessionId));
    assert.throws(() => forClaude(dir, { sessionId }), /file name/, JSON.stringify(sessionId));
    assert.equal(fs.existsSync(dir), false, JSON.stringify(sessionId));
    assert.deepEqual(fs.readdirSync(path.dirname(dir)), []);
  }
  const dir = newFolder(t);
  for (const sessionId of ['Az09_-', '-', '_', '0']) assert.equal(path.basename(forClaude(dir, { sessionId }).mcpConfig), `${sessionId}.json`);
  assert.throws(() => forClaude(dir, { sessionId: 'a'.repeat(300) }), { code: 'ENAMETOOLONG' });
  assert.equal(fs.readdirSync(dir).length, 4);
});

// --- Its name ---

test('a launch has the id of its session, unless a file has that name', onPosix, (t) => {
  const dir = newFolder(t);
  assert.equal(newLaunchId(dir, 'a'), 'a');
  assert.equal(fs.existsSync(dir), false, 'nothing is made to find out');
  forClaude(dir);
  assert.equal(newLaunchId(dir, 'b'), 'b');

  fs.symlinkSync(path.join(dir, 'nowhere'), path.join(dir, 'linked.json'));
  fs.mkdirSync(path.join(dir, 'folder.json'));
  const given = ['a', 'a', 'linked', 'folder'].map(id => newLaunchId(dir, id));
  assert.equal(new Set(given).size, 4);
  for (const id of given) assert.match(id, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);

  const failing = t.mock.method(fs, 'lstatSync', () => { throw Object.assign(new Error('no'), { code: 'EACCES' }); });
  assert.throws(() => newLaunchId(dir, 'a'), { code: 'EACCES' });
  failing.mock.restore();
});

// --- Links ---

test('a link is never followed: neither one with the name of a file nor one in place of the folder', onPosix, (t) => {
  const dir = newFolder(t);
  const outside = path.join(path.dirname(dir), 'outside');
  fs.mkdirSync(outside, { mode: 0o755 });
  const target = path.join(outside, 'package.json');
  fs.writeFileSync(target, 'theirs', { mode: 0o644 });
  fs.mkdirSync(dir);

  fs.symlinkSync(target, path.join(dir, 'a.json'));
  const { mcpConfig } = forClaude(dir);
  assert.ok(fs.lstatSync(mcpConfig).isFile());

  for (const name of ['gone.json', 'gone.settings.json']) fs.symlinkSync(target, path.join(dir, name));
  fs.symlinkSync(outside, path.join(dir, 'gone-folder.json'));
  removeSessionMcpFiles(dir, ['a']);
  assert.deepEqual(fs.readdirSync(dir), ['a.json']);

  fs.symlinkSync(target, path.join(dir, 'ended.json'));
  removeLaunchFiles(dir, 'ended');
  assert.deepEqual(fs.readdirSync(dir), ['a.json']);

  fs.rmSync(dir, { recursive: true });
  fs.symlinkSync(outside, dir);
  assert.throws(() => forClaude(dir), /not a folder/);
  assert.throws(() => removeSessionMcpFiles(dir, []), /not a folder/);
  assert.throws(() => removeLaunchFiles(dir, 'package'), /not a folder/);
  assert.deepEqual(fs.readdirSync(outside), ['package.json']);
  assert.deepEqual([fs.readFileSync(target, 'utf8'), modeOf(target), modeOf(outside)], ['theirs', '644', '755']);
});

// --- Removing ---

/** Files that are no session's, whoever made them. */
const OTHERS = ['forbid.txt', 'b', 'b.txt', 'b.json.bak', 'upper.JSON', 'b..json', '.json', '.b.json', 'two words.json', 'à.json', 'b.json~'];

function fill(dir, names) {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of names) fs.writeFileSync(path.join(dir, name), name);
}

test('files of sessions that are gone are removed, temporary ones too, and nothing else', (t) => {
  const dir = newFolder(t);
  const live = ['a.json', 'a.settings.json', 'a.0f3c.json', 'Live_1-2.json'];
  fill(dir, [...live, ...OTHERS, 'b.json', 'b.settings.json', 'b.0f3c.json', 'b.two.parts.json', 'ab.json', 'A.x.json', '-.json']);
  fs.mkdirSync(path.join(dir, 'c.json'));
  fill(path.join(dir, 'c.json'), ['d.json']);
  fill(path.join(dir, 'folder'), ['e.json']);
  removeSessionMcpFiles(dir, ['a', 'Live_1-2', null, undefined, '']);
  assert.deepEqual(fs.readdirSync(dir).sort(), [...live, ...OTHERS, 'c.json', 'folder'].sort());
  assert.deepEqual([fs.readdirSync(path.join(dir, 'c.json')), fs.readdirSync(path.join(dir, 'folder'))], [['d.json'], ['e.json']]);
});

test('when a launch ends, its files are removed, and no other', (t) => {
  const dir = newFolder(t);
  const kept = ['a.json', 'ab.json', 'ab.b.json', ...OTHERS];
  fill(dir, [...kept, 'b.json', 'b.settings.json', 'b.0f3c.json']);
  removeLaunchFiles(dir, 'b');
  assert.deepEqual(fs.readdirSync(dir).sort(), [...kept].sort());
  removeLaunchFiles(dir, 'b');
  for (const id of ['', '..', '../session-mcp/a', 'a.json', '.*', null, undefined]) removeLaunchFiles(dir, id);
  assert.deepEqual(fs.readdirSync(dir).sort(), [...kept].sort());
});

test('without the folder there is nothing to remove, and it is not made', (t) => {
  const dir = newFolder(t);
  removeSessionMcpFiles(dir, []);
  removeLaunchFiles(dir, 'a');
  assert.equal(fs.existsSync(dir), false);
});

test('a file that cannot be removed is an error, once the others are gone', (t) => {
  for (const remove of [dir => removeSessionMcpFiles(dir, []), dir => removeLaunchFiles(dir, 'b')]) {
    const dir = newFolder(t);
    fill(dir, ['b.1.json', 'b.2.json', 'b.3.json']);
    const { unlinkSync } = fs;
    const mock = t.mock.method(fs, 'unlinkSync', (file) => {
      if (file.endsWith('b.1.json')) throw Object.assign(new Error('no'), { code: 'EPERM' });
      // Somebody else was faster: it is gone, as it should be.
      unlinkSync(file);
      if (file.endsWith('b.2.json')) throw Object.assign(new Error('no'), { code: 'ENOENT' });
    });
    assert.throws(() => remove(dir), { code: 'EPERM' });
    mock.mock.restore();
    assert.deepEqual(fs.readdirSync(dir), ['b.1.json']);
  }
});

// --- What may be shown ---

test('a text is shown without the token, wherever it is', () => {
  const token = 'Ab-_'.repeat(10) + 'xyz';
  assert.equal(withoutToken(`one ${token}, two "${token}"`, token), 'one [token], two "[token]"');
  assert.equal(withoutToken('nothing here', token), 'nothing here');
  for (const none of ['', null, undefined]) assert.equal(withoutToken('as it is', none), 'as it is');
  assert.equal(withoutToken(undefined, token), 'undefined');
});

test('the random name of a variable with a token is not shown either', () => {
  const name = `SWITCHBOARD_MCP_TOKEN_${'0f'.repeat(16)}`;
  for (const token of ['abc', '', null, undefined]) {
    assert.equal(withoutToken(`"${name}" and ${name.toLowerCase()}=1`, token), '"SWITCHBOARD_MCP_TOKEN_[name]" and switchboard_mcp_token_[name]=1');
  }
  assert.equal(withoutToken('SWITCHBOARD_MCP_TOKEN=x SWITCHBOARD_MCP_TOKEN_0f'), 'SWITCHBOARD_MCP_TOKEN=x SWITCHBOARD_MCP_TOKEN_0f');
});

test('what herdr-core says is shown without tokens, what looks like one, names of variables and hashes', () => {
  const token = `${'Zx-_'.repeat(10)}abc`; // its end could be a part of a hash, and so could the start of the next one
  const other = `abc${'Zx-_'.repeat(10)}`;
  const hash = 'd4'.repeat(32);
  const name = `SWITCHBOARD_MCP_TOKEN_${'0f'.repeat(16)}`;
  const shown = (text, tokens = [token, other]) => withoutSecrets(text, tokens);
  assert.equal(shown(`a ${token}${hash} b ${hash}${other} c ${hash}${token}${hash}`), 'a [token][hash] b [hash][token] c [hash][token][hash]');
  assert.equal(shown(`x${token}y\u001b${token}\n${other}${token}`), 'x[token]y\u001b[token]\n[token][token]');
  assert.equal(shown(`{\\"${name}\\":\\"${token}\\"}`), '{\\"SWITCHBOARD_MCP_TOKEN_[name]\\":\\"[token]\\"}');
  // One value can be a part of another, in any order.
  for (const tokens of [['abc', 'abcdef'], ['abcdef', 'abc']]) assert.equal(shown('abcdef abc', tokens), '[token] [token]');
  // From before the app was started again: its value is not known any more.
  for (const text of [`Bearer ${token}`, `${name}=${token}`, `"${token}"`, token, `\\"${token}\\"`]) {
    assert.equal(withoutSecrets(text, []).includes(token), false, text);
    assert.match(withoutSecrets(text), /\[token\]/);
  }
  const kept = `${'a'.repeat(42)} ${'b'.repeat(44)} /Users/demo/app/src.js 0f3c-11 ${'d4'.repeat(31)}d`;
  assert.equal(shown(kept), kept);
  assert.equal(withoutSecrets(Buffer.from(`${hash} ${token}`)), '[hash] [token]');
  assert.equal(shown(shown(`${token} ${hash} ${name}`)), '[token] [hash] SWITCHBOARD_MCP_TOKEN_[name]', 'and again');
});
