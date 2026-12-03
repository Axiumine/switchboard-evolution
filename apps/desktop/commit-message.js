// commit-message.js — a commit message for what is staged, written by rules
// alone: no network, no AI, no clock, no randomness. The same input always
// gives the same text. Pure: git-actions.js (readStagedChanges) reads the
// repository, this file only reads what it is given.
//
// Input: `git diff --cached -M` as --name-status -z and --numstat -z, plus the
// diff text with --unified=0, which only the whitespace rule reads.
//
// Message:  type(scope): summary          (subject, at most 72 characters)
//
//           Added:                        (body, with two files or more)
//           - path (+12 -0)
//           ...Modified, Deleted, Renamed ("old -> new"); "(binary)" for a
//           binary file; at most 20 files, then "- and N more" and a total.
//
// 1. Each file has one category, the first that fits:
//    ci      .github/workflows/, .github/actions/, and other CI services' files
//    test    under test/, tests/, __tests__/, __mocks__/, __snapshots__/, or
//            named *.test.*, *.spec.*, *_test.go|py|rb, test_*.py
//    docs    under docs/ or doc/
//    build   package.json, lockfiles, build manifests (Cargo.toml, go.mod,
//            Dockerfile, Makefile, tsconfig*.json, app.json, eas.json ...),
//            bundler and packager configs, build/, scripts named
//            build|bundle|pack|release|after-pack|before-pack|notarize|dist|sign
//    docs    *.md, *.mdx, *.rst, *.adoc, README, LICENSE, CHANGELOG ...
//    style   *.css, *.scss, *.sass, *.less, *.styl
//    config  dotfiles and dot folders, *.config.js|ts, *.yml, *.toml, *.ini ...
//    asset   images, fonts, media, PDF, and any other binary file
//    source  everything else
//
// 2. Type:
//    - every file in one category: ci, test, docs, build or style; config and
//      asset are chore.
//    - no source file: the first present of build, ci, style, test, chore
//      (config or asset), docs. Documentation never wins over anything else.
//    - source files: tests, docs and the rest that come with them do not
//      count; style sheets count as code. Then, over the code files:
//        a new file                                  feat
//        a deleted or renamed file                   refactor
//        only whitespace changed (see below)         style
//        no line changed (a mode change)             chore
//        at most 30 lines added and removed          fix
//        added lines at least 3 times the removed    feat
//        otherwise                                   refactor
//    Whitespace only: every staged file is modified text of a language where
//    indentation means nothing, and every hunk of the diff reads the same
//    without whitespace.
//
// 3. Scope:
//    - one staged file: its name up to the first dot (git-actions). A name that says
//      little (index, main, package, README ...) or a dotfile takes the
//      workspace instead, if any.
//    - several: the workspace they all share (apps/<name>, packages/<name>:
//      desktop, mobile, shared); outside workspaces, the deepest shared folder
//      whose name says something (none under a dot folder). Files of two workspaces, or in and out of
//      one: no scope. A rename counts both of its paths. Documentation that
//      comes with other files does not count.
//    - never the type again (docs(docs)), never longer than 24 characters.
//
// 4. Summary: about the files that decided the type (the new ones for a feat
//    with new files; otherwise the code files, or those of the winning
//    category). The verb is their status: add, remove, rename, else update.
//    One or two are named ("add a.js and remove b.js" when they differ). More
//    are counted: "add 3 files in public" for those added (removed, renamed),
//    "update 7 files" for every staged file. A subject over 72 characters
//    gives up the names, then the scope, then is cut with "…".

'use strict';

const MAX_SUBJECT = 72;
const MAX_SCOPE = 24;
const MAX_BODY_FILES = 20;
const SMALL_CHANGE_LINES = 30;
const ADDITIONS_FOR_FEAT = 3;

const STATUS_BY_LETTER = { A: 'added', C: 'added', D: 'deleted', R: 'renamed', M: 'modified', T: 'modified', U: 'modified' };
const VERBS = { added: 'add', modified: 'update', deleted: 'remove', renamed: 'rename' };
const BODY_GROUPS = [['added', 'Added'], ['modified', 'Modified'], ['deleted', 'Deleted'], ['renamed', 'Renamed']];

// --- Reading git's records -------------------------------------------------

/** `--name-status -z`: a status, a NUL, a path (two paths after R and C). */
function parseNameStatus(output) {
  const fields = String(output || '').split('\0');
  const files = [];
  for (let i = 0; i < fields.length;) {
    const letter = fields[i++].trim().charAt(0);
    if (!STATUS_BY_LETTER[letter]) continue;
    const twoPaths = letter === 'R' || letter === 'C';
    const oldPath = twoPaths ? fields[i++] : null;
    const path = fields[i++];
    if (path) files.push({ status: STATUS_BY_LETTER[letter], path, oldPath: letter === 'R' ? oldPath : null });
  }
  return files;
}

/** `--numstat -z`: "added TAB removed TAB path" NUL, a rename "added TAB removed TAB" NUL old NUL new NUL. */
function parseNumstat(output) {
  const fields = String(output || '').split('\0');
  const counts = new Map();
  for (let i = 0; i < fields.length; i += 1) {
    const match = /^\n?(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(fields[i]);
    if (!match) continue;
    let path = match[3];
    if (!path) {
      i += 2;
      path = fields[i];
    }
    if (!path) continue;
    const binary = match[1] === '-';
    counts.set(path, { added: binary ? 0 : Number(match[1]), deleted: binary ? 0 : Number(match[2]), binary });
  }
  return counts;
}

/** The staged files, sorted by path: {status, path, oldPath, added, deleted, binary}. */
function parseStagedChanges(nameStatus, numstat) {
  const counts = parseNumstat(numstat);
  return parseNameStatus(nameStatus)
    .map(file => ({ ...file, added: 0, deleted: 0, binary: false, ...counts.get(file.path) }))
    .sort((a, b) => compare(a.path, b.path));
}

// Code-point order, so the message does not depend on the machine's language.
function compare(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

// --- Categories ------------------------------------------------------------

const CI_RE = /^\.github\/(workflows|actions)\/|^\.circleci\/|^\.github\/dependabot\.ya?ml$|(^|\/)(\.gitlab-ci\.yml|\.travis\.yml|azure-pipelines\.yml|bitbucket-pipelines\.yml|Jenkinsfile)$/;
const TEST_DIR_RE = /(^|\/)(test|tests|__tests__|__mocks__|__snapshots__)\//;
const TEST_NAME_RE = /\.(test|spec)\.[^./]+$|_test\.(go|py|rb)$|^test_[^/]*\.py$/;
const DOCS_DIR_RE = /(^|\/)docs?\//;
const DOCS_EXT_RE = /\.(md|mdx|markdown|rst|adoc)$/i;
const DOCS_NAME_RE = /^(readme|license|licence|notice|copying|authors|contributors|changelog)(\.txt)?$/i;
const BUILD_NAMES = new Set([
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
  'bun.lock', 'bun.lockb', 'cargo.toml', 'cargo.lock', 'go.mod', 'go.sum', 'gemfile', 'gemfile.lock',
  'composer.json', 'composer.lock', 'pyproject.toml', 'poetry.lock', 'uv.lock', 'pipfile', 'pipfile.lock',
  'setup.py', 'setup.cfg', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts',
  'gradle.properties', 'gradle-wrapper.properties', 'pom.xml', 'makefile', 'gnumakefile', 'cmakelists.txt',
  'meson.build', 'flake.nix', 'flake.lock', 'app.json', 'eas.json', 'jsconfig.json', '.dockerignore', '.babelrc',
]);
const BUILD_NAME_RE = /^(requirements[^/]*\.txt|dockerfile(\..+)?|(docker-)?compose([-.].+)?\.ya?ml|tsconfig([-.].+)?\.json|(webpack|vite|rollup|esbuild|babel|metro|turbo)(\.[\w-]+)?\.config\.([cm]?[jt]s|json)|babel\.config\.js|electron-builder([-.][\w-]+)?\.(yml|yaml|json|json5|toml|[cm]?js))$/i;
const BUILD_PATH_RE = /(^|\/)build\/|(^|\/)scripts\/(build|bundle|pack|package|release|after-pack|before-pack|notarize|dist|sign)([-_.][^/]*)?$/;
const STYLE_RE = /\.(css|scss|sass|less|styl)$/i;
const CONFIG_RE = /(^|\/)\.[^/]+|\.(yml|yaml|toml|ini|cfg|conf|properties)$|\.config\.[cm]?[jt]s$/i;
const ASSET_RE = /\.(png|jpe?g|gif|webp|avif|svg|ico|icns|bmp|tiff?|woff2?|ttf|otf|eot|mp3|mp4|webm|wav|ogg|pdf)$/i;

function baseName(path) { return path.slice(path.lastIndexOf('/') + 1); }
function dirName(path) { return path.slice(0, Math.max(0, path.lastIndexOf('/'))); }

function categorize(path, binary = false) {
  const name = baseName(path);
  if (CI_RE.test(path)) return 'ci';
  if (TEST_DIR_RE.test(path) || TEST_NAME_RE.test(name)) return 'test';
  if (DOCS_DIR_RE.test(path)) return 'docs';
  if (BUILD_NAMES.has(name.toLowerCase()) || BUILD_NAME_RE.test(name) || BUILD_PATH_RE.test(path)) return 'build';
  if (DOCS_EXT_RE.test(name) || DOCS_NAME_RE.test(name)) return 'docs';
  if (STYLE_RE.test(name)) return 'style';
  if (CONFIG_RE.test(path)) return 'config';
  if (ASSET_RE.test(name) || binary) return 'asset';
  return 'source';
}

// --- Type ------------------------------------------------------------------

const TYPE_OF_CATEGORY = { ci: 'ci', test: 'test', docs: 'docs', build: 'build', style: 'style', config: 'chore', asset: 'chore' };
const WITHOUT_SOURCE = [['build'], ['ci'], ['style'], ['test'], ['config', 'asset'], ['docs']];
// A change of indentation changes what these mean.
const INDENTED_RE = /\.(py|pyi|yml|yaml|haml|pug|jade|coffee|nim|fs|sass|styl|md|mdx|mk)$|(^|\/)(makefile|gnumakefile)$/i;

/** Every hunk of a --unified=0 diff says the same with and without its change, whitespace aside. */
function isWhitespaceOnlyDiff(diff) {
  let hunks = 0;
  let removed = '';
  let added = '';
  let inHunk = false;
  const sameSoFar = () => removed.replace(/\s+/g, '') === added.replace(/\s+/g, '');
  for (const line of String(diff || '').split('\n')) {
    if (line.startsWith('@@') || line.startsWith('diff --git ')) {
      if (inHunk && !sameSoFar()) return false;
      removed = '';
      added = '';
      inHunk = line.startsWith('@@');
      if (inHunk) hunks += 1;
    } else if (line.startsWith('Binary files ') || line.startsWith('Subproject commit ')) {
      return false;
    } else if (inHunk && line.startsWith('-')) {
      removed += line.slice(1);
    } else if (inHunk && line.startsWith('+')) {
      added += line.slice(1);
    }
  }
  return hunks > 0 && (!inHunk || sameSoFar());
}

/** The type of a change to code files (source, and the style sheets with it). */
function codeType(code, files, diff) {
  if (code.some(file => file.status === 'added')) return 'feat';
  if (code.some(file => file.status !== 'modified')) return 'refactor';
  const reformat = files.every(file => file.status === 'modified' && !file.binary && !INDENTED_RE.test(file.path));
  if (reformat && isWhitespaceOnlyDiff(diff)) return 'style';
  const added = code.reduce((sum, file) => sum + file.added, 0);
  const deleted = code.reduce((sum, file) => sum + file.deleted, 0);
  if (added + deleted === 0) return 'chore';
  if (added + deleted <= SMALL_CHANGE_LINES) return 'fix';
  return added >= ADDITIONS_FOR_FEAT * deleted ? 'feat' : 'refactor';
}

/** The type, and the files that decided it. */
function decideType(files, diff) {
  const categories = new Set(files.map(file => file.category));
  if (categories.size === 1 && !categories.has('source')) {
    return { type: TYPE_OF_CATEGORY[files[0].category], deciding: files };
  }
  if (!categories.has('source')) {
    const winner = WITHOUT_SOURCE.find(group => group.some(category => categories.has(category)));
    return { type: TYPE_OF_CATEGORY[winner[0]], deciding: files.filter(file => winner.includes(file.category)) };
  }
  const code = files.filter(file => file.category === 'source' || file.category === 'style');
  const type = codeType(code, files, diff);
  const added = code.filter(file => file.status === 'added');
  return { type, deciding: type === 'feat' && added.length ? added : code };
}

// --- Scope -----------------------------------------------------------------

const WORKSPACE_RE = /^(?:apps|packages)\/([^/]+)\//;
const GENERIC_NAMES = new Set([
  'index', 'main', 'app', 'readme', 'license', 'licence', 'changelog', 'notice', 'authors', 'contributing',
  'agents', 'claude', 'package', 'package-lock', 'config', 'types', 'utils', 'util', 'helpers', 'constants',
  'setup', '__init__', 'mod', 'lib', 'style', 'styles', '_layout', 'page', 'layout',
]);
const GENERIC_DIRS = new Set(['src', 'lib', 'app', 'apps', 'packages', 'public', 'source', 'sources', 'dist']);

function workspaceOf(path) { return WORKSPACE_RE.exec(path)?.[1] || null; }

/** The folder all the paths are in ('' for none). */
function commonDir(paths) {
  let common = null;
  for (const path of paths) {
    const parts = dirName(path).split('/').filter(Boolean);
    if (common === null) common = parts;
    else {
      let same = 0;
      while (same < common.length && common[same] === parts[same]) same += 1;
      common = common.slice(0, same);
    }
  }
  return (common || []).join('/');
}

function cleanScope(name) {
  const scope = String(name || '').toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9._-]/g, '').replace(/^[._-]+|[._-]+$/g, '');
  return scope && scope.length <= MAX_SCOPE ? scope : null;
}

function scopeOf(files) {
  if (files.length === 1) {
    const stem = baseName(files[0].path).split('.')[0];
    if (stem && !GENERIC_NAMES.has(stem.toLowerCase())) return cleanScope(stem);
    return cleanScope(workspaceOf(files[0].path));
  }
  const others = files.filter(file => file.category !== 'docs');
  const paths = (others.length ? others : files).flatMap(file => (file.oldPath ? [file.oldPath, file.path] : [file.path]));
  const workspaces = new Set(paths.map(workspaceOf));
  if (workspaces.size > 1) return null;
  const [workspace] = workspaces;
  if (workspace) return cleanScope(workspace);
  const folders = commonDir(paths).split('/').filter(Boolean);
  if (folders.some(part => part.startsWith('.'))) return null;
  return cleanScope(folders.reverse().find(part => !GENERIC_DIRS.has(part.toLowerCase())));
}

// --- Subject ---------------------------------------------------------------

// A file name may hold a line break or another control character.
function printable(path) { return path.replace(/[\x00-\x1f\x7f]/g, '?'); }

/** How to name a few files: their names, with as much of the folder as tells them apart. */
function shortNames(paths) {
  const depth = (path, parts) => path.split('/').slice(-parts).join('/');
  return paths.map((path) => {
    let parts = 1;
    while (parts < path.split('/').length && paths.some(other => other !== path && depth(other, parts) === depth(path, parts))) parts += 1;
    return printable(depth(path, parts));
  });
}

function renamePhrase(file) {
  const sameFolder = dirName(file.oldPath) === dirName(file.path);
  const from = sameFolder ? baseName(file.oldPath) : file.oldPath;
  const to = sameFolder ? baseName(file.path) : file.path;
  return `rename ${printable(from)} to ${printable(to)}`;
}

/** One or two files by name; null for two renames, which would not fit and are counted. */
function namedSummary(deciding) {
  const names = shortNames(deciding.map(file => file.path));
  const phrase = (file, i) => (file.oldPath ? renamePhrase(file) : `${VERBS[file.status]} ${names[i]}`);
  if (deciding.length === 1) return phrase(deciding[0], 0);
  const [first, second] = deciding;
  if (first.status === 'renamed' && second.status === 'renamed') return null;
  if (first.status === second.status) return `${VERBS[first.status]} ${names[0]} and ${names[1]}`;
  return `${phrase(first, 0)} and ${phrase(second, 1)}`;
}

/** "add 3 files" for those that were all added (removed, renamed), else "update N files" for all of them. */
function countedSummary(deciding, files, scope) {
  const statuses = new Set(deciding.map(file => file.status));
  const verb = statuses.size === 1 ? VERBS[deciding[0].status] : 'update';
  const counted = verb === 'update' ? files : deciding;
  const count = `${verb} ${counted.length} files`;
  let dir = commonDir(counted.map(file => file.path));
  // Say only what the scope does not: apps/desktop/public → public.
  const workspace = /^(?:apps|packages)\/([^/]+)(?:\/|$)/.exec(dir);
  if (workspace && cleanScope(workspace[1]) === scope) dir = dir.slice(workspace[0].length);
  else if (dir === 'apps' || dir === 'packages' || (dir && cleanScope(baseName(dir)) === scope)) dir = '';
  return { long: dir ? `${count} in ${printable(dir)}` : count, short: count };
}

function subjectOf(type, scope, deciding, files) {
  const shownScope = scope && scope !== type ? scope : null;
  const scoped = `${type}${shownScope ? `(${shownScope})` : ''}: `;
  const bare = `${type}: `;
  const named = deciding.length <= 2 ? namedSummary(deciding) : null;
  const counted = countedSummary(deciding, files, shownScope);
  let candidates;
  if (deciding.length === 1) candidates = [scoped + named, bare + named];
  else if (named) candidates = [scoped + named, scoped + counted.long, scoped + counted.short];
  else candidates = [scoped + counted.long, scoped + counted.short, bare + counted.short];
  const fitting = candidates.find(subject => [...subject].length <= MAX_SUBJECT);
  const subject = fitting || [...candidates[candidates.length - 1]].slice(0, MAX_SUBJECT - 1).join('') + '…';
  return { subject, scope: subject.startsWith(scoped) ? shownScope : null };
}

// --- Body ------------------------------------------------------------------

function bodyLine(file) {
  const name = file.oldPath ? `${printable(file.oldPath)} -> ${printable(file.path)}` : printable(file.path);
  return `- ${name} (${file.binary ? 'binary' : `+${file.added} -${file.deleted}`})`;
}

function bodyOf(files) {
  if (files.length < 2) return '';
  const groups = BODY_GROUPS
    .map(([status, title]) => ({ title, files: files.filter(file => file.status === status), shown: 0 }))
    .filter(group => group.files.length);
  // One file of each group in turn, so a long group does not hide the others.
  for (let left = Math.min(MAX_BODY_FILES, files.length); left > 0;) {
    for (const group of groups) {
      if (!left || group.shown >= group.files.length) continue;
      group.shown += 1;
      left -= 1;
    }
  }
  const blocks = groups.map((group) => {
    const lines = [`${group.title}:`, ...group.files.slice(0, group.shown).map(bodyLine)];
    if (group.shown < group.files.length) lines.push(`- and ${group.files.length - group.shown} more`);
    return lines.join('\n');
  });
  if (files.length > MAX_BODY_FILES) {
    const added = files.reduce((sum, file) => sum + file.added, 0);
    const deleted = files.reduce((sum, file) => sum + file.deleted, 0);
    blocks.push(`${files.length} files changed, +${added} -${deleted}`);
  }
  return blocks.join('\n\n');
}

/**
 * The commit message for staged changes, or null when nothing is staged.
 * @param {{nameStatus: string, numstat: string, diff?: string}} staged
 * @returns {null | {type: string, scope: string|null, subject: string, body: string, message: string, files: number}}
 */
function generateCommitMessage({ nameStatus, numstat, diff } = {}) {
  const files = parseStagedChanges(nameStatus, numstat)
    .map(file => ({ ...file, category: categorize(file.path, file.binary) }));
  if (!files.length) return null;
  const { type, deciding } = decideType(files, diff);
  const { subject, scope } = subjectOf(type, scopeOf(files), deciding, files);
  const body = bodyOf(files);
  return { type, scope, subject, body, message: body ? `${subject}\n\n${body}` : subject, files: files.length };
}

module.exports = { generateCommitMessage, parseStagedChanges, categorize };
