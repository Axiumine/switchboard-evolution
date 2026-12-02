// What a Claude session that another session started (sessionOptions.launch)
// gets in --settings. It starts exactly as the user's own session in the same
// folder: the same settings, project files and environment. Only the app's own
// hooks may be added to it: the Crew command guard (agent-guard.js), when
// "Hold dangerous commands in Claude sessions started by sessions" is on. Its
// hook reads the rules from a file at each command, so that a change of them
// reaches the sessions already running.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DEFAULT_RULES } = require('./agent-forbid');

// Run by the app's own program as Node, from inside the app's archive too.
const GUARD_SCRIPT = path.join(__dirname, 'agent-guard.js');

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The --settings object of a Claude session that another one started: only
 * `hooks`, which Claude runs along with the user's own. null without any.
 */
function launchedClaudeSettings(hooks = null) {
  return isObject(hooks) && Object.keys(hooks).length ? { hooks } : null;
}

/** For the shell, in double quotes: nothing in it is read as the shell's own. */
const quoted = text => `"${String(text).replace(/[\\"$`]/g, '\\$&')}"`;

/** The guard's hook: every Bash command goes to agent-guard.js, which reads the rules of `rulesFile`. */
function guardHooks(rulesFile, execPath = process.execPath) {
  const command = `ELECTRON_RUN_AS_NODE=1 ${quoted(execPath)} ${quoted(GUARD_SCRIPT)} ${quoted(rulesFile)}`;
  return { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command }] }] };
}

/** The rules the guard holds commands by: the setting's, or the built-in list when it is empty. */
const guardRules = forbid => (typeof forbid === 'string' && forbid.trim() ? forbid : DEFAULT_RULES);

const readOrNull = (file) => {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
};

/**
 * Write the rules file. It gets its name once it is complete, so that a hook
 * never reads half of it; nothing is written when it already holds the rules.
 */
function writeGuardRules(file, forbid) {
  const text = guardRules(forbid);
  if (readOrNull(file) === text) return;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${crypto.randomUUID()}`;
  try {
    fs.writeFileSync(temporary, text, { mode: 0o600 });
    fs.renameSync(temporary, file);
  } catch (err) {
    try { fs.rmSync(temporary, { force: true }); } catch {}
    throw err;
  }
}

/** The rules changed: the file follows them once a guarded session has made it, and is not made here. */
function followGuardRules(file, forbid) {
  if (fs.existsSync(file)) writeGuardRules(file, forbid);
}

module.exports = { launchedClaudeSettings, guardHooks, writeGuardRules, followGuardRules };
