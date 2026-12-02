// The start of a session that another session asked for (sessionOptions.launch).
//
// In a trusted project, files that an agent can often write make a CLI run
// commands, or give it permissions, as it starts: outside the sandbox of the
// agent that wrote them, and without asking anyone. Such a session gets none of
// them. The sessions of the user, a schedule or the phone do not change.
//   Claude  only the user's settings (--setting-sources user), and one --settings
//           object with what in the project's files makes Claude stricter
//   Codex   no hooks, and when the project has any Codex settings, its folders
//           open as restricted, which Codex asks the user about
//   OpenCode  not started where the start folder or one above it has OpenCode
//             settings: its shared service would run the project's plugins, and
//             take its permissions and model, with no option against it
// None of the CLIs sources local.env.sh (main.js, open-terminal).
//
// Git finds the repository while the launch still waits. Everything else is
// read here at once, right before the process starts. The file system and the
// paths are the caller's, so that tests can use others.

const path = require('path');

const SETTINGS_LIMIT = 1024 * 1024;
// What goes to Claude on its command line: the --settings object and CLAUDE.md's
// text. The whole command is one argument of the shell, and Linux takes 128 KB
// at most in one; the prompt needs room too.
const PASSED_LIMIT = 32 * 1024;
const GIT_TIME_LIMIT_MS = 10_000;

const CODEX_RESTRICTED_NOTICE = 'Codex asks to open this folder as restricted, because the project has Codex settings.';

const unreadable = file => `Switchboard could not read the project's Claude settings in ${file}, so the session was not started.`;
const unusableFolder = folder => `Switchboard could not write the folder ${folder} in the session's Claude settings, so the session was not started.`;
const tooLargeSettings = folder => `The project's Claude settings for ${folder} are over 32 KB, so the session was not started.`;
const tooLargeFile = file => `${file} is over 32 KB, so the session was not started.`;
const uncheckedCodex = entry => `Switchboard could not check the project's Codex settings in ${entry}, so the session was not started.`;
const uncheckedRepository = folder => `Switchboard could not check the repository of ${folder}, so the session was not started.`;
const opencodeSettings = folder => `The folder ${folder} or a folder above it has OpenCode settings, so a session cannot start OpenCode there. Start Claude or Codex instead.`;
const uncheckedOpencode = folder => `Switchboard could not check the OpenCode settings in ${folder}, so the session was not started.`;
const replacingArgs = (folder, option) => `The custom arguments for ${folder} contain ${option}, so a session cannot start another one there.`;

/** A start that cannot go on. Any other error is a bug. */
class Refusal extends Error {}

function refuse(message) {
  throw new Refusal(message);
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isMissing = err => err?.code === 'ENOENT' || err?.code === 'ENOTDIR';
const unique = list => [...new Set(list)];

// --- The repository ---

/** The CLIs whose protection needs the repository. */
function needsRepository(cli) {
  return cli === 'claude' || cli === 'codex';
}

/**
 * The repository of `folder`: `top` is the root of its checkout, `main` the
 * root of the main checkout, which owns a linked worktree. Resolves
 * { repository } (null outside one) or { error }. Git has a time limit in all.
 */
async function findRepository(folder, { git = require('./git'), timeoutMs = GIT_TIME_LIMIT_MS } = {}) {
  const deadline = Date.now() + timeoutMs;
  const left = () => Math.max(1, deadline - Date.now());
  try {
    const top = await git.run(['rev-parse', '--show-toplevel'], folder, { timeout: left() });
    const list = await git.runRaw(['worktree', 'list', '--porcelain', '-z'], folder, { timeout: left() });
    const [main] = git.parseWorktreeList(list);
    if (!top || !main?.path) return { error: uncheckedRepository(folder) };
    return { repository: { top: path.resolve(top), main: path.resolve(main.path) } };
  } catch (err) {
    // Git's own words (git.js runs it in English). Anything else, also the end of the time, refuses.
    if (/not a git repository/i.test(String(err?.message))) return { repository: null };
    return { error: uncheckedRepository(folder) };
  }
}

// --- Folders ---

/**
 * The real path, or null when it cannot be found. The system's own gives the
 * case on disk where the file system ignores case (macOS): Node's keeps it as
 * written, and Codex would not know the folder by it.
 */
function realOrNull(fs, at) {
  const realpath = fs.realpathSync.native || fs.realpathSync;
  try { return realpath(at); } catch { return null; }
}

/** The folder itself and every folder above it, up to the root. */
function upFrom(paths, folder) {
  const list = [folder];
  for (let at = folder; paths.dirname(at) !== at; at = paths.dirname(at)) list.push(paths.dirname(at));
  return list;
}

function isWithin(paths, child, parent) {
  if (child === parent) return true;
  return child.startsWith(parent.endsWith(paths.sep) ? parent : parent + paths.sep);
}

// A character that a rule (a gitignore pattern) or a sandbox path (a glob)
// could read as more than itself, and a control character.
const PATTERN = /[*?[\]{}\\\u0000-\u001f\u007f]/;

/**
 * A folder as Claude matches it, in POSIX form and without a final slash (the
 * root is ''), or null when it cannot be written so that it matches only
 * itself. On Windows Claude matches C:\Users as /c/Users.
 */
function matchedForm(folder, platform) {
  let form = folder;
  if (platform === 'win32') {
    const drive = /^([A-Za-z]):[\\/]/.exec(folder);
    if (!drive) return null;
    form = `/${drive[1].toLowerCase()}/${folder.slice(3).replace(/\\/g, '/')}`;
  }
  if (!form.startsWith('/') || PATTERN.test(form)) return null;
  return form.replace(/\/+$/, '');
}

// --- Claude ---

const PROTECTION_OPTIONS = ['--settings', '--setting-sources', '--bare', '--safe-mode'];

/**
 * The first option of the user's custom arguments that would replace the
 * protection or turn it off, or null. They are shell: quotes and backslashes
 * may be anywhere in an option, and a word starts after a space or an operator.
 * A value that only mentions one is taken for one too.
 */
function replacingOption(customArgs) {
  const text = String(customArgs || '').replace(/\$(?=['"])/g, '').replace(/['"\\]/g, '');
  return PROTECTION_OPTIONS.find(option => new RegExp(`(^|[\\s;&|()<>])${option}(?=$|[=\\s;&|()<>])`).test(text)) || null;
}

const STRICT = {
  blockReadsOutsideWorkingDirectories: { type: 'boolean', value: true },
  blockWritesOutsideWorkingDirectories: { type: 'boolean', value: true },
  disableBypassPermissionsMode: { type: 'string', value: 'disable' },
  disableAutoMode: { type: 'string', value: 'disable' },
};
const PATH_LISTS = [['filesystem', 'denyRead'], ['filesystem', 'denyWrite'], ['network', 'deniedDomains']];

/** Open a file to read it without waiting, so that a FIFO cannot hold the main process. Throws as fs does. */
function openNow(fs, file, extraFlags = 0) {
  const { O_RDONLY, O_NONBLOCK = 0, O_NOCTTY = 0 } = fs.constants;
  return fs.openSync(file, O_RDONLY | O_NONBLOCK | O_NOCTTY | extraFlags);
}

/** The text of an open file of at most `limit` bytes, without a byte order mark, or null when it is longer. */
function textOf(fs, fd, limit) {
  const buffer = Buffer.alloc(limit + 1);
  let length = 0;
  for (let read = -1; read !== 0 && length < buffer.length;) {
    read = fs.readSync(fd, buffer, length, buffer.length - length, length);
    length += read;
  }
  return length > limit ? null : buffer.toString('utf8', 0, length).replace(/^\uFEFF/, '');
}

/**
 * A project's settings file as a JSON object, or null when there is none. A
 * link is read through. One that cannot be read, is not a regular file, is
 * over 1 MB or is not an object refuses the start.
 */
function readSettingsFile(fs, file) {
  let fd;
  try {
    fd = openNow(fs, file);
  } catch (err) {
    if (isMissing(err)) return null;
    refuse(unreadable(file));
  }
  let text;
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > SETTINGS_LIMIT) refuse(unreadable(file));
    text = textOf(fs, fd, SETTINGS_LIMIT) ?? refuse(unreadable(file));
  } catch (err) {
    if (err instanceof Refusal) throw err;
    refuse(unreadable(file));
  } finally {
    try { fs.closeSync(fd); } catch {}
  }
  let value;
  try { value = JSON.parse(text); } catch { refuse(unreadable(file)); }
  if (!isObject(value)) refuse(unreadable(file));
  return value;
}

// One tool name (in deny and ask rules a * in it is a wildcard), then at most
// one pair of brackets that closes at the end.
const RULE = /^([A-Za-z0-9_:*-]+)(?:\((.*)\))?$/s;

/**
 * Is a deny or ask rule of a simple shape that Claude reads? One it cannot
 * read makes it ask the user, and wait, before the session starts, with
 * nothing the app can see. As Claude 2.1.332 checks: a tool name without a _
 * starts with an upper-case letter, if with a letter; an MCP tool takes no
 * brackets; brackets are not empty, and do not hold only :* (Claude: for Bash
 * and the file tools). Inside them, as many ( as ), and no NUL or new line.
 * Claude checks a few more things, such as escaped brackets and the text of
 * WebFetch and WebSearch rules.
 */
function isReadableRule(rule) {
  const [whole, tool, inside] = RULE.exec(rule) || [];
  if (!whole || (/^[a-z]/.test(tool) && !tool.includes('_'))) return false;
  if (inside === undefined) return true;
  if (tool.startsWith('mcp__') || inside === '' || inside === ':*' || /[\0\r\n]/.test(inside)) return false;
  return inside.split('(').length === inside.split(')').length;
}

/**
 * What this task reads of a settings file, checked: every place it reads must
 * have the type Claude expects there, and every deny and ask rule a shape it
 * reads, or the start is refused.
 */
function checkedSettings(file, settings) {
  const fits = (value, check) => value === undefined || check(value);
  const strings = value => Array.isArray(value) && value.every(item => typeof item === 'string');
  const rules = value => strings(value) && value.every(isReadableRule);
  const checks = [];
  const { permissions = {}, sandbox = {} } = settings;
  checks.push(fits(settings.permissions, isObject), fits(settings.sandbox, isObject));
  if (isObject(permissions)) checks.push(fits(permissions.deny, rules), fits(permissions.ask, rules));
  for (const [key, { type }] of Object.entries(STRICT)) {
    checks.push(fits(settings[key], value => typeof value === type));
    if (isObject(permissions)) checks.push(fits(permissions[key], value => typeof value === type));
  }
  if (isObject(sandbox)) {
    checks.push(fits(sandbox.enabled, value => typeof value === 'boolean'), fits(sandbox.failIfUnavailable, value => typeof value === 'boolean'));
    for (const [group, list] of PATH_LISTS) {
      checks.push(fits(sandbox[group], isObject));
      if (isObject(sandbox[group])) checks.push(fits(sandbox[group][list], strings));
    }
  }
  if (!checks.every(Boolean)) refuse(unreadable(file));
  return settings;
}

/** Is it a rule that takes paths out of a deny or ask rule before it? Leaving it out makes Claude stricter. */
function isNegation(rule) {
  const [, tool, content] = /^(Read|Edit)\((.*)\)$/s.exec(rule) || [];
  return !!tool && content.trimStart().startsWith('!');
}

/**
 * A rule, and when its path starts with one slash (Claude reads it from the
 * folder of its settings file), the same rule from each folder in `anchors`.
 * The rule as it is stays: for other tools its text may not be a path, and an
 * extra deny or ask rule is safe.
 */
function anchoredRules(rule, anchors) {
  const open = rule.indexOf('(');
  if (open < 1 || !rule.endsWith(')')) return [rule];
  const content = rule.slice(open + 1, -1);
  if (!/^\/(?!\/)/.test(content)) return [rule];
  return [rule, ...anchors().map(form => `${rule.slice(0, open)}(/${form}${content})`)];
}

/** A sandbox path, and when it is relative, the same from each folder in `anchors`: it is not known where Claude takes it from in --settings. */
function anchoredPaths(at, anchors) {
  if (!at || at.startsWith('/') || at === '~' || at.startsWith('~/')) return [at];
  return [at, ...anchors().map(form => path.posix.join(form || '/', at))];
}

/**
 * The object of the session's one --settings argument: the project's deny and
 * ask rules and stricter settings (`project`, from protectClaude), then
 * `hooks`, the app's own, which Claude runs along with the user's. Never
 * disableAllHooks: it would turn those off too.
 */
function claudeSettings(project, hooks = null) {
  const permissions = {
    ...(project.deny.length && { deny: project.deny }),
    ...(project.ask.length && { ask: project.ask }),
    ...project.permissions,
  };
  return {
    ...(Object.keys(permissions).length && { permissions }),
    ...project.topLevel,
    ...(project.sandbox && { sandbox: project.sandbox }),
    ...(hooks && { hooks }),
  };
}

/**
 * With Worktree, Claude makes the session's checkout in <main root>/.claude/
 * worktrees/<name>, also for a start in a linked worktree, and the session
 * works there. A rule anchored at the folder `at` must then hold at its place
 * in each of them too: `*` is the one name Claude gives it there. `root` is the
 * root of the checkout that `at` is in. Outside a checkout there are none:
 * Claude does not start with Worktree there.
 */
function worktreeAnchors({ at, root, repository, fs, paths, platform }) {
  if (!repository?.main || !root) return [];
  const realOf = folder => realOrNull(fs, folder) ?? refuse(unusableFolder(folder));
  const inside = paths.relative(realOf(root), realOf(at));
  if (paths.isAbsolute(inside) || inside === '..' || inside.startsWith(`..${paths.sep}`)) refuse(unusableFolder(at));
  const place = inside.split(paths.sep).filter(Boolean).join('/');
  if (PATTERN.test(place)) refuse(unusableFolder(at));
  return unique([repository.main, realOf(repository.main)])
    .map(main => matchedForm(paths.join(main, '.claude', 'worktrees'), platform) ?? refuse(unusableFolder(main)))
    .map(worktrees => (place ? `${worktrees}/*/${place}` : `${worktrees}/*`));
}

/**
 * The files Claude would read in a project: .claude/settings.json and
 * .claude/settings.local.json in the start folder, and the local one in the
 * main checkout's root. Each with the folders its rules can be anchored at,
 * and the root of each one's checkout.
 */
function claudeSources({ folder, repository, fs, paths }) {
  const start = { at: folder, root: repository?.top };
  const sources = [
    { file: paths.join(folder, '.claude', 'settings.json'), anchors: [start] },
    { file: paths.join(folder, '.claude', 'settings.local.json'), anchors: [start] },
  ];
  const same = (a, b) => (realOrNull(fs, a) || paths.resolve(a)) === (realOrNull(fs, b) || paths.resolve(b));
  if (repository?.main && !same(repository.main, folder)) {
    const main = { at: repository.main, root: repository.main };
    sources.push({ file: paths.join(repository.main, '.claude', 'settings.local.json'), anchors: [start, main] });
  }
  return sources;
}

/** What is copied from the project's files, as claudeSettings takes it. */
function copiedSettings({ folder, repository, worktree, fs, paths, platform }) {
  const copied = { deny: [], ask: [], permissions: {}, topLevel: {}, sandbox: null };
  const lists = { denyRead: [], denyWrite: [], deniedDomains: [] }; // [path, its file's anchors]
  let sandboxOn = false;
  let failIfUnavailable = false;
  for (const { file, anchors: folders } of claudeSources({ folder, repository, fs, paths })) {
    const settings = readSettingsFile(fs, file);
    if (!settings) continue;
    checkedSettings(file, settings);
    // Each folder as it is written and by its real path, found only when needed.
    let forms = null;
    const anchors = () => {
      forms ??= unique(folders.flatMap(({ at }) => unique([at, realOrNull(fs, at) ?? refuse(unusableFolder(at))]))
        .map(at => matchedForm(at, platform) ?? refuse(unusableFolder(at))));
      return forms;
    };
    // A rule's, with Worktree also each folder's place in Claude's checkouts.
    let ruleForms = null;
    const ruleAnchors = () => {
      if (!ruleForms) {
        const own = anchors();
        const inWorktrees = worktree ? folders.flatMap(({ at, root }) => worktreeAnchors({ at, root, repository, fs, paths, platform })) : [];
        ruleForms = unique([...own, ...inWorktrees]);
      }
      return ruleForms;
    };
    const { permissions = {}, sandbox = {} } = settings;
    for (const kind of ['deny', 'ask']) {
      for (const rule of permissions[kind] || []) if (!isNegation(rule)) copied[kind].push(...anchoredRules(rule, ruleAnchors));
    }
    for (const [key, { value }] of Object.entries(STRICT)) {
      if (permissions[key] === value) copied.permissions[key] = value;
      if (settings[key] === value) copied.topLevel[key] = value;
    }
    if (sandbox.enabled === true) sandboxOn = true;
    // Where the sandbox cannot run, Claude then stops instead of running commands without it.
    if (sandbox.failIfUnavailable === true) failIfUnavailable = true;
    for (const [group, list] of PATH_LISTS) {
      for (const at of sandbox[group]?.[list] || []) lists[list].push([at, group === 'filesystem' ? anchors : null]);
    }
  }
  copied.deny = unique(copied.deny);
  copied.ask = unique(copied.ask);
  // In the order of STRICT, whichever file had them first.
  copied.permissions = Object.fromEntries(Object.keys(STRICT).filter(key => key in copied.permissions).map(key => [key, copied.permissions[key]]));
  copied.topLevel = Object.fromEntries(Object.keys(STRICT).filter(key => key in copied.topLevel).map(key => [key, copied.topLevel[key]]));
  // The project's lists only matter when its sandbox is on in one of the files.
  if (sandboxOn) {
    const expanded = entries => unique(entries.flatMap(([at, anchors]) => (anchors ? anchoredPaths(at, anchors) : [at])));
    const [denyRead, denyWrite, deniedDomains] = [lists.denyRead, lists.denyWrite, lists.deniedDomains].map(expanded);
    const filesystem = { ...(denyRead.length && { denyRead }), ...(denyWrite.length && { denyWrite }) };
    copied.sandbox = {
      enabled: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false,
      ...(failIfUnavailable && { failIfUnavailable: true }),
      ...(Object.keys(filesystem).length && { filesystem }),
      ...(deniedDomains.length && { network: { deniedDomains } }),
    };
  } else if (failIfUnavailable) {
    // The user's settings may turn the sandbox on. Alone, and also next to a
    // project's enabled: false, which is never copied.
    copied.sandbox = { failIfUnavailable: true };
  }
  return copied;
}

/**
 * The text of the start folder's own CLAUDE.md, when it is a plain file (not a
 * link), or null. It is passed as text, not as a path: the file could become a
 * link to another one before Claude opened it. O_NOFOLLOW makes the opening
 * itself refuse a link; where there is none (Windows), lstat says first. Over
 * 32 KB, or with a NUL that no argument can hold, it refuses the start.
 */
function claudeMdText(fs, paths, folder) {
  const file = paths.join(folder, 'CLAUDE.md');
  const { O_NOFOLLOW } = fs.constants;
  let fd;
  try {
    if (!O_NOFOLLOW && !fs.lstatSync(file).isFile()) return null;
    fd = openNow(fs, file, O_NOFOLLOW || 0);
  } catch (err) {
    // A link met by O_NOFOLLOW (EMLINK on some systems).
    if (isMissing(err) || err.code === 'ELOOP' || err.code === 'EMLINK') return null;
    refuse(unreadable(file));
  }
  let text;
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return null;
    if (stat.size > PASSED_LIMIT) refuse(tooLargeFile(file));
    text = textOf(fs, fd, PASSED_LIMIT) ?? refuse(tooLargeFile(file));
  } catch (err) {
    if (err instanceof Refusal) throw err;
    refuse(unreadable(file));
  } finally {
    try { fs.closeSync(fd); } catch {}
  }
  if (text.includes('\0')) refuse(unreadable(file));
  return text || null;
}

/**
 * Claude reads only the user's settings, and gets what makes it stricter in
 * the project's files in --settings. Without Worktree, its folder is an extra
 * one, so that CLAUDE.md, its imports and rules still load. With Worktree it
 * must not be: the session could then change it. CLAUDE.md's text alone comes
 * then, for --append-system-prompt.
 */
function protectClaude({ folder, repository, worktree, addDirs, customArgs, hooks, fs, paths, platform }) {
  const option = replacingOption(customArgs);
  if (option) refuse(replacingArgs(folder, option));
  const settings = claudeSettings(copiedSettings({ folder, repository, worktree, fs, paths, platform }), hooks);
  if (Buffer.byteLength(JSON.stringify(settings)) > PASSED_LIMIT) refuse(tooLargeSettings(folder));
  const extra = String(addDirs || '').split(',').map(dir => dir.trim()).filter(Boolean);
  const addDir = worktree || extra.some(dir => paths.resolve(dir) === paths.resolve(folder)) ? null : folder;
  const appendSystemPrompt = worktree ? claudeMdText(fs, paths, folder) : null;
  return {
    protection: { addDir, settingSources: 'user', settings, appendSystemPrompt },
    env: addDir || extra.length ? { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' } : {},
    restricted: false,
  };
}

// --- Codex ---

/**
 * Codex starts without hooks. When an entry named .codex, of any kind, is in
 * the start folder, a folder above it or the main root (but is not the user's
 * own Codex folder), the project has Codex settings: then every folder of the
 * project that Codex could take them from opens as restricted. Nothing inside
 * .codex is read.
 */
function protectCodex({ folder, repository, codexHome, home, fs, paths }) {
  const realOf = at => realOrNull(fs, at);
  const own = codexHome ? unique([paths.resolve(codexHome), realOf(codexHome)].filter(Boolean)) : [];
  const isOwn = entry => own.includes(paths.resolve(entry)) || own.includes(realOf(entry));

  const found = [];
  const look = (dir) => {
    const entry = paths.join(dir, '.codex');
    try {
      fs.lstatSync(entry);
    } catch (err) {
      if (isMissing(err)) return;
      refuse(uncheckedCodex(entry));
    }
    if (!isOwn(entry)) found.push(dir);
  };
  const written = upFrom(paths, folder);
  written.forEach(look);
  const realFolder = realOf(folder);
  if (realFolder && realFolder !== folder) upFrom(paths, realFolder).forEach(look);
  if (repository?.main) look(repository.main);

  const protection = { disable: ['hooks'], untrustedFolders: [] };
  if (!found.length) return { protection, env: {}, restricted: false };

  const list = [];
  const add = (dir) => { for (const at of [dir, realOf(dir)]) if (at && !list.includes(at)) list.push(at); };
  add(folder);
  if (repository?.top) {
    const top = realOf(repository.top) || repository.top;
    for (const dir of [...written, ...(realFolder ? upFrom(paths, realFolder) : [])]) {
      if (isWithin(paths, realOf(dir) || dir, top)) add(dir);
    }
    add(repository.top);
  }
  found.forEach(add);
  if (repository?.main) add(repository.main);
  // The home folder only when it is the start folder or a repository's root.
  const realHome = home ? realOf(home) || paths.resolve(home) : null;
  const roots = [folder, repository?.top, repository?.main].filter(Boolean).map(at => realOf(at) || paths.resolve(at));
  const allowed = at => !realHome || (realOf(at) || paths.resolve(at)) !== realHome || roots.includes(realHome);
  protection.untrustedFolders = list.filter(allowed);
  return { protection, env: {}, restricted: true };
}

// --- OpenCode ---

const OPENCODE_FILES = ['opencode.json', 'opencode.jsonc'];

/** Is there an entry at `at`, of any kind? Only a missing one is not; any other error throws. */
function isThere(fs, at) {
  try {
    fs.lstatSync(at);
    return true;
  } catch (err) {
    if (isMissing(err)) return false;
    throw err;
  }
}

/**
 * Has `dir` OpenCode settings: opencode.json, opencode.jsonc, or a .opencode
 * entry with anything but `bin` in it (OpenCode's own install folder,
 * ~/.opencode/bin)? Throws when an entry cannot be checked, a .opencode that
 * cannot be listed too.
 */
function hasOpencodeSettings(fs, paths, dir) {
  if (OPENCODE_FILES.some(name => isThere(fs, paths.join(dir, name)))) return true;
  const entry = paths.join(dir, '.opencode');
  if (!isThere(fs, entry)) return false;
  return fs.readdirSync(entry).some(name => name !== 'bin');
}

/**
 * OpenCode reads its settings, and its service runs a project's plugins, from
 * the start folder and every folder above it up to the root, and nothing turns
 * that off for one session. The sentence for the agent for the first of them,
 * from the start folder up, that has some, or that cannot be checked (which
 * names that folder); else null. The folders as written and by their real
 * path. opencode-tools.js asks again right before the app's first request
 * that names the folder.
 */
function opencodeSettingsError({ folder, fs, paths }) {
  const realFolder = realOrNull(fs, folder);
  const folders = unique([...upFrom(paths, folder), ...(realFolder ? upFrom(paths, realFolder) : [])]);
  for (const dir of folders) {
    let hasSettings;
    try {
      hasSettings = hasOpencodeSettings(fs, paths, dir);
    } catch {
      return uncheckedOpencode(dir);
    }
    if (hasSettings) return opencodeSettings(folder);
  }
  return null;
}

/**
 * How a session that another one asked for starts: { protection, env,
 * restricted } for the argument builders (harnesses), or { error } with the
 * sentence for the agent. `protection` is null for OpenCode, which only starts
 * where no folder has OpenCode settings, and without local.env.sh. `hooks` go
 * in Claude's --settings.
 */
function protectLaunch({ cli, folder, repository = null, worktree = false, addDirs = '', customArgs = '', hooks = null, codexHome, home, fs, paths, platform = process.platform }) {
  try {
    if (cli === 'claude') return protectClaude({ folder, repository, worktree, addDirs, customArgs, hooks, fs, paths, platform });
    if (cli === 'codex') return protectCodex({ folder, repository, codexHome, home, fs, paths });
    if (cli === 'opencode') {
      const error = opencodeSettingsError({ folder, fs, paths });
      if (error) refuse(error);
    }
    return { protection: null, env: {}, restricted: false };
  } catch (err) {
    if (err instanceof Refusal) return { error: err.message };
    throw err;
  }
}

module.exports = { findRepository, needsRepository, protectLaunch, claudeSettings, opencodeSettingsError, CODEX_RESTRICTED_NOTICE };
