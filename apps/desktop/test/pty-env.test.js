const { test } = require('node:test');
const assert = require('node:assert/strict');

const { buildPtyEnv } = require('../pty-env');

test('strips Electron internals that break nested Electron / node-pty', () => {
  const env = buildPtyEnv({
    ELECTRON_RUN_AS_NODE: '1',
    GOOGLE_API_KEY: 'secret',
    NODE_OPTIONS: '--inspect',
    ORIGINAL_XDG_CURRENT_DESKTOP: 'GNOME',
    WT_SESSION: 'abc',
    PATH: '/usr/bin',
  });
  assert.deepEqual(Object.keys(env).sort(), ['LC_CTYPE', 'PATH']);
});

test('sets a UTF-8 LC_CTYPE when the parent env has no locale at all', () => {
  // The macOS Finder/Dock launch case: launchd sets no LANG, so pbcopy would
  // fall back to Mac OS Roman and mangle UTF-8 on the way to the clipboard.
  assert.equal(buildPtyEnv({ PATH: '/usr/bin' }).LC_CTYPE, 'UTF-8');
});

test('an inherited locale wins — we do not override the user', () => {
  for (const inherited of [{ LANG: 'de_DE.UTF-8' }, { LC_ALL: 'ja_JP.UTF-8' }, { LC_CTYPE: 'fr_FR.ISO8859-1' }]) {
    const env = buildPtyEnv({ ...inherited });
    assert.deepEqual(env, inherited);
  }
});

test('an empty locale value counts as absent', () => {
  // launchctl reports LANG as empty rather than unset on some macOS setups;
  // an empty string gives pbcopy nothing to work with either.
  assert.equal(buildPtyEnv({ LANG: '' }).LC_CTYPE, 'UTF-8');
});

test('a Claude Code session Switchboard was started from is not passed on', () => {
  // Restarting the app from inside a session leaves these in its environment;
  // a CLI that inherits them takes itself for a child and writes no transcript.
  const env = buildPtyEnv({
    PATH: '/usr/bin', LANG: 'en_US.UTF-8',
    CLAUDECODE: '1', CLAUDE_PID: '42', CLAUDE_EFFORT: 'high',
    CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_EXECPATH: '/x/claude',
    CLAUDE_CODE_SESSION_ID: 'parent', CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_SESSION_ATTENDED: '1',
    CLAUDE_CODE_BRIDGE_SESSION_ID: 'b', CLAUDE_CODE_MESSAGING_TOKEN: 't', CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/s',
    CLAUDE_CODE_SSE_PORT: '1234',
    // What the user configured stays.
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: '64000', CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1', CLAUDE_CONFIG_DIR: '/cfg',
  });
  assert.deepEqual(Object.keys(env).sort(), ['CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS', 'CLAUDE_CONFIG_DIR', 'LANG', 'PATH']);
});

test("a session's token for Switchboard's tools is not passed on", () => {
  // Switchboard may have been started from a Codex session that has one.
  const env = buildPtyEnv({ LANG: 'en_US.UTF-8', SWITCHBOARD_MCP_TOKEN: 'another', Switchboard_Mcp_Token: 'on Windows', SWITCHBOARD_DATA_DIR: '/data' });
  assert.deepEqual(env, { LANG: 'en_US.UTF-8', SWITCHBOARD_DATA_DIR: '/data' });
  // Each launch has its token in a variable with a name of its own.
  const random = `SWITCHBOARD_MCP_TOKEN_${'0f'.repeat(16)}`;
  const others = { LANG: 'en_US.UTF-8', MY_SWITCHBOARD_MCP_TOKEN: 'the user\'s', SWITCHBOARD_MCP: 'kept' };
  assert.deepEqual(buildPtyEnv({ ...others, [random]: 'a', [random.toLowerCase()]: 'b', SWITCHBOARD_MCP_TOKEN_: 'c', switchboard_mcp_tokenX: 'd' }), others);
});

test('loopback bypass preserves an existing exclusion regardless of variable case', () => {
  const { bypassLoopbackProxy } = require('../pty-env');
  const env = { no_proxy: 'example.test', HTTP_PROXY: 'http://proxy.example:8080' };
  bypassLoopbackProxy(env, '127.0.0.1');
  assert.deepEqual(env, {
    NO_PROXY: 'example.test,127.0.0.1',
    no_proxy: 'example.test,127.0.0.1',
    HTTP_PROXY: 'http://proxy.example:8080',
  });
});

test('loopback bypass preserves a standalone wildcard independently for each spelling', () => {
  const { bypassLoopbackProxy } = require('../pty-env');
  const env = { NO_PROXY: '*', no_proxy: 'example.test' };
  bypassLoopbackProxy(env, '127.0.0.1');
  assert.deepEqual(env, { NO_PROXY: '*', no_proxy: 'example.test,127.0.0.1' });
});
