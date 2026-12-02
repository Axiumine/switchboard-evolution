// The MCP servers of a Claude or Codex session that gets Switchboard's tools:
// its own connection to them (session-control-mcp.js), next to the code graph.
//
// Claude reads them from a file of its own, the only place on disk with the
// session's token. Its process has that path as an argument until it ends, so
// the file is named after the launch and not after the session, whose id may
// change. Codex has the token in its environment, and no file. A project's
// config can make Codex send any variable to any server, without asking. So
// the variable has a new random name at each launch, which is kept nowhere.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// The name that the CLIs know the server by, and only that. A shorter one may
// be the user's: Codex adds our settings to a server with the same name, and
// then may not start, and in Claude ours replaces it.
const SERVER_NAME = 'switchboard_evolution';
const TOKEN_VAR = 'SWITCHBOARD_MCP_TOKEN'; // how the name of every variable with a token starts
const TOOL_TIMEOUT_SEC = 660; // longer than the longest wait (session-control-tools.js)

const LAUNCH_ID = /^[A-Za-z0-9_-]+$/;
// <launch id>.json, or <launch id>.<anything>.json for what else the launch has here.
const LAUNCH_FILE = /^([A-Za-z0-9_-]+)\.(?:.+\.)?json$/;

/** A name for the variable with a token. Nothing else leads to it: not the session, its token or the time. */
function newTokenVar() {
  return `${TOKEN_VAR}_${crypto.randomBytes(16).toString('hex')}`;
}

/** Does a variable with this name have a token? No other session may have it. In any case, as Windows reads the names. */
function isTokenVar(name) {
  return name.toUpperCase().startsWith(TOKEN_VAR);
}

/** The tokens in an environment. */
function tokensIn(env) {
  return Object.entries(env || {}).filter(([name, value]) => isTokenVar(name) && value).map(([, value]) => String(value));
}

/** What is there, without following a link, or null. */
function lookAt(file) {
  try {
    return fs.lstatSync(file);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** Through a link, files would be written, or removed, somewhere else. */
function checkFolder(dir, found) {
  if (!found.isDirectory()) throw new Error(`${dir} is not a folder`);
}

function fileOf(dir, launchId) {
  if (typeof launchId !== 'string' || !LAUNCH_ID.test(launchId)) throw new Error('The session id cannot be a file name');
  return path.join(dir, `${launchId}.json`);
}

/**
 * The id of a launch: its session's, or a new one when there is already a file
 * with that name. After a change of id, a process keeps its file while another
 * one can be started under its old id. That one must not put its own token in
 * the first one's file.
 */
function newLaunchId(dir, sessionId) {
  return lookAt(fileOf(dir, sessionId)) ? crypto.randomUUID() : sessionId;
}

/**
 * Write a file for this user only. It gets its name once it is complete, so
 * nothing can read half of it. A crash leaves it under a name the clean-up knows.
 */
function writePrivately(dir, launchId, text) {
  const file = fileOf(dir, launchId);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  checkFolder(dir, fs.lstatSync(dir));
  fs.chmodSync(dir, 0o700); // it may have been there, and the umask may have taken some away

  const temporary = path.join(dir, `${launchId}.${crypto.randomUUID()}.json`);
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try {
    try {
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, text);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, file);
  } catch (err) {
    try { fs.rmSync(temporary, { force: true }); } catch {} // the next clean-up removes it
    throw err;
  }
  return file;
}

/**
 * The options and the environment that give a session the tools:
 *   Claude  { mcpConfig }  its file, <dir>/<sessionId>.json, which this writes
 *   Codex   { mcpServers, env }
 *   others  {}
 * `sessionId` is the id of the launch (newLaunchId), and `graph` is what
 * knowledge.js's sessionLaunch gave. Throws when the file cannot be written,
 * and then leaves nothing. The token is in no error.
 */
function sessionMcpOptions({ harnessId, url, token, graph, dir, sessionId }) {
  if (harnessId === 'claude') {
    const switchboard = {
      type: 'http', url, headers: { Authorization: `Bearer ${token}` }, timeout: TOOL_TIMEOUT_SEC * 1000,
    };
    const config = { mcpServers: { ...graph?.claudeServers, [SERVER_NAME]: switchboard } };
    return { mcpConfig: writePrivately(dir, sessionId, JSON.stringify(config, null, 2) + '\n') };
  }
  if (harnessId === 'codex') {
    const tokenVar = newTokenVar();
    const switchboard = {
      name: SERVER_NAME, url, bearerTokenEnvVar: tokenVar, toolTimeoutSec: TOOL_TIMEOUT_SEC, approvalMode: 'approve',
    };
    return { mcpServers: [...(graph?.mcpServers || []), switchboard], env: { [tokenVar]: token } };
  }
  return {};
}

/** Remove the files of the launches that `isOver` says. One that cannot be removed is an error, after the others. */
function removeFiles(dir, isOver) {
  const found = lookAt(dir);
  if (!found) return;
  checkFolder(dir, found);
  let error = null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const launchId = LAUNCH_FILE.exec(entry.name)?.[1];
    if (!launchId || entry.isDirectory() || !isOver(launchId)) continue;
    try {
      fs.unlinkSync(path.join(dir, entry.name)); // a link itself, not what it leads to
    } catch (err) {
      if (err.code !== 'ENOENT') error = err;
    }
  }
  if (error) throw error;
}

/** Remove the files of every launch that is not in `liveIds`, temporary ones too. */
function removeSessionMcpFiles(dir, liveIds) {
  const live = new Set(liveIds);
  removeFiles(dir, launchId => !live.has(launchId));
}

/** Remove the files of one launch, when its process has ended or did not start. */
function removeLaunchFiles(dir, launchId) {
  removeFiles(dir, id => id === launchId);
}

/**
 * A text that may have a session's token in it, such as an error's, as it can
 * be shown or logged. The random name of the token's variable is not in it either.
 */
function withoutToken(text, token) {
  const shown = token ? String(text).replaceAll(token, '[token]') : String(text);
  return shown.replace(/(SWITCHBOARD_MCP_TOKEN_)[0-9a-f]{32}/gi, '$1[name]');
}

/**
 * What herdr-core says, as it can be shown or logged: without `tokens`, the
 * names of their variables, or the hash of any token (session-control-tokens.js).
 * The tokens go first, because the end of one next to a hash could be taken for
 * a part of it. After a restart the app does not know the older ones, so
 * anything that looks like one goes too.
 */
function withoutSecrets(text, tokens = []) {
  // The longest first: one could be a part of another.
  const known = [...tokens].sort((a, b) => b.length - a.length);
  return known.reduce((shown, token) => withoutToken(shown, token), withoutToken(text))
    .replace(/(?<![\w-])[\w-]{43}(?![\w-])/g, '[token]')
    .replace(/[0-9a-f]{64}/gi, '[hash]');
}

module.exports = {
  SERVER_NAME, isTokenVar, tokensIn, newLaunchId, sessionMcpOptions, removeSessionMcpFiles, removeLaunchFiles, withoutToken,
  withoutSecrets,
};
