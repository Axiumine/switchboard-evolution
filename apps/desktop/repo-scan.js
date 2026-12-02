// repo-scan.js — the git repositories inside the first folder picked for a new
// project (submodules, clones, checkouts of other repositories), at any depth,
// so the New project dialog can offer them beside it.
//
// The walk is asynchronous, so the window stays usable, and never follows a
// link. Dependency, build and cache folders are not searched: those named below,
// hidden ones, and any folder marked as a cache (CACHEDIR.TAG) or as a Python
// environment (pyvenv.cfg). A submodule named in a .gitmodules is looked for
// wherever it is.

const fs = require('fs');
const path = require('path');
const git = require('./git');

const SKIP_DIRS = new Set([
  'node_modules', 'bower_components', 'jspm_packages', 'vendor', 'Pods', 'deps', '_build',
  'dist', 'build', 'out', 'target', 'obj', 'coverage', 'DerivedData',
  'venv', '__pycache__', '__pypackages__', 'cache', 'Cache', 'Caches',
]);
const SKIP_MARKERS = new Set(['CACHEDIR.TAG', 'pyvenv.cfg']);
// A walk that reaches MAX_DIRS or TIME_MS stops; the list holds at most
// MAX_REPOS. Either way the answer says it is not whole (`limited`).
const MAX_DIRS = 200000;
const MAX_REPOS = 200;
const TIME_MS = 20000;
// Folders read at the same time.
const BATCH = 32;

async function realPath(p) {
  try { return await fs.promises.realpath(p); } catch { return path.resolve(p); }
}

/**
 * The git directory of the checkout in `dir`, or null when its .git entry is not
 * one (empty, or pointing nowhere). `common` is set for a linked worktree: the
 * git directory it shares with its repository.
 */
async function readGitEntry(dir) {
  const entry = path.join(dir, '.git');
  try {
    const isFile = (await fs.promises.lstat(entry)).isFile();
    let gitDir = entry;
    if (isFile) {
      const match = /^gitdir:\s*(.+?)\s*$/m.exec(await fs.promises.readFile(entry, 'utf8'));
      if (!match) return null;
      gitDir = path.resolve(dir, match[1]);
    }
    await fs.promises.access(path.join(gitDir, 'HEAD'));
    let common = null;
    if (isFile) {
      const shared = await fs.promises.readFile(path.join(gitDir, 'commondir'), 'utf8').catch(() => '');
      if (shared.trim()) common = await realPath(path.resolve(gitDir, shared.trim()));
    }
    return { isFile, gitDir: await realPath(gitDir), common };
  } catch {
    return null;
  }
}

/** The folders the .gitmodules of `dir` names, as absolute paths inside it. */
async function submodulePaths(dir) {
  let out;
  try {
    // -z: each entry is "key\nvalue\0" (a submodule's name, in its key, may hold spaces).
    out = await git.runRaw(['config', '-z', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$'], dir);
  } catch {
    return [];
  }
  const paths = [];
  for (const entry of out.split('\0')) {
    const nl = entry.indexOf('\n');
    const rel = nl >= 0 ? entry.slice(nl + 1).trim().replace(/\/+$/, '') : '';
    if (rel && !path.isAbsolute(rel) && !rel.split('/').includes('..')) paths.push(path.join(dir, ...rel.split('/')));
  }
  return paths;
}

/**
 * The repositories below `folderPath`: { ok, repos: [{ path, rel, kind }], limited },
 * sorted by `rel` (the path from the folder, with "/"). `kind` is 'submodule',
 * 'checkout' (its .git is a file) or 'clone'. A worktree of the folder's own
 * repository, or of one found in the walk, is the same repository and is left out.
 */
async function findRepositories(folderPath, { maxDirs = MAX_DIRS, maxRepos = MAX_REPOS, timeMs = TIME_MS } = {}) {
  if (typeof folderPath !== 'string' || !path.isAbsolute(folderPath)) return { ok: false, error: 'Folder path must be absolute' };
  const root = path.resolve(folderPath);
  const deadline = Date.now() + timeMs;
  // Declared submodules, and the folders on the way to them.
  const submodules = new Set();
  const wayToSubmodule = new Set();
  const found = [];
  // The root's own git directory, so its worktrees are known as its own.
  let rootGit = null;
  // `passing`: a folder that is skipped, read only to reach a submodule inside it.
  const queue = [{ dir: root, passing: false }];
  let next = 0;
  let limited = false;

  async function visit({ dir, passing }) {
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    const isRoot = dir === root;
    const isSubmodule = submodules.has(dir);
    if (!isRoot && !isSubmodule && !passing && entries.some(e => SKIP_MARKERS.has(e.name))) {
      if (!wayToSubmodule.has(dir)) return;
      passing = true;
    }
    if (!passing && entries.some(e => e.name === '.git')) {
      const info = await readGitEntry(dir);
      if (info) {
        if (isRoot) rootGit = info;
        else found.push({ dir, isSubmodule, ...info });
        if (entries.some(e => e.name === '.gitmodules')) {
          const inside = dir.endsWith(path.sep) ? dir : dir + path.sep;
          for (const sub of await submodulePaths(dir)) {
            submodules.add(sub);
            for (let p = sub; p.startsWith(inside) && p !== dir; p = path.dirname(p)) wayToSubmodule.add(p);
          }
        }
      }
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      // A link's dirent is not a directory: links are never followed.
      if (!entry.isDirectory() || entry.name === '.git') continue;
      const child = path.join(dir, entry.name);
      if (submodules.has(child)) queue.push({ dir: child, passing: false });
      else if (passing || SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) {
        if (wayToSubmodule.has(child)) queue.push({ dir: child, passing: true });
      } else queue.push({ dir: child, passing: false });
    }
  }

  while (next < queue.length) {
    if (next >= maxDirs || Date.now() > deadline) { limited = true; break; }
    const batch = queue.slice(next, Math.min(next + BATCH, maxDirs));
    next += batch.length;
    // A folder that never answers (a mount gone dead) ends the walk at the deadline too.
    let timer;
    const late = await Promise.race([
      Promise.all(batch.map(visit)).then(() => false),
      new Promise((resolve) => { timer = setTimeout(() => resolve(true), Math.max(0, deadline - Date.now())); }),
    ]);
    clearTimeout(timer);
    if (late) { limited = true; break; }
  }

  const own = new Set(found.filter(r => !r.common).map(r => r.gitDir));
  if (rootGit) own.add(rootGit.common || rootGit.gitDir);
  const repos = found
    .filter(r => !(r.common && own.has(r.common)))
    .map(r => ({
      path: r.dir,
      rel: path.relative(root, r.dir).split(path.sep).join('/'),
      kind: r.isSubmodule ? 'submodule' : r.isFile ? 'checkout' : 'clone',
    }))
    .sort((a, b) => a.rel.localeCompare(b.rel));
  if (repos.length > maxRepos) limited = true;
  return { ok: true, repos: repos.slice(0, maxRepos), limited };
}

module.exports = { findRepositories, SKIP_DIRS };
