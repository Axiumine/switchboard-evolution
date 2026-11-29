// file-name-search.js — the files a session names without their whole path:
// `ChatView.tsx`, `components/ChatView.tsx`, `chat/MessageRows.tsx:42`.
//
// Terminal links and a phone's locate-file try a path as it is written first
// (absolute, or from the session's folder). When nothing is there, they look
// here: the files of the project's folders whose path ends with what was
// written, at a folder boundary (`View.tsx` does not find `ChatView.tsx`).
//
// Which files: in a Git checkout, the ones Git knows plus the untracked ones it
// does not ignore (git ls-files), so build output and node_modules stay out;
// elsewhere, a walk that leaves out the folders a code editor leaves out and
// stops at MAX_FILES. Each folder's list is kept for LIST_TTL_MS, so hovering
// a terminal line after another does not list the folder again.

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MAX_FILES = 100000;
const WALK_BUDGET_MS = 1500;
const LIST_TTL_MS = 30000;
const MAX_CACHED_FOLDERS = 64;
const MAX_MATCHES = 20;
// Left out of a folder that is not a Git checkout.
const SKIPPED_NAMES = new Set([
  '.git', '.svn', '.hg', 'CVS', 'node_modules', 'bower_components', '.DS_Store',
  '.next', '.expo', '.gradle', '.cache', 'Pods', 'DerivedData', '__pycache__', '.venv', 'venv',
]);

const lists = new Map();

function gitFiles(folder) {
  return new Promise(resolve => {
    execFile('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: folder, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
    }, (err, stdout) => resolve(err ? null : [...new Set(String(stdout).split('\0').filter(Boolean))]));
  });
}

async function walkFiles(folder) {
  const out = [];
  const queue = [''];
  const deadline = Date.now() + WALK_BUDGET_MS;
  while (queue.length && out.length < MAX_FILES && Date.now() < deadline) {
    const rel = queue.shift();
    let entries;
    try { entries = await fs.promises.readdir(path.join(folder, rel), { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (SKIPPED_NAMES.has(entry.name)) continue;
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      // Links to folders are not followed (a link to a parent would never end).
      if (entry.isDirectory()) queue.push(child);
      else if (entry.isFile() || entry.isSymbolicLink()) out.push(child);
    }
  }
  return out;
}

/** The folder's files, relative with '/' separators; cached for a while. */
function folderFiles(folder, now = Date.now()) {
  const cached = lists.get(folder);
  if (cached && now - cached.at < LIST_TTL_MS) return cached.promise;
  const promise = gitFiles(folder)
    .then(files => files || walkFiles(folder))
    .then(files => files.filter(rel => !rel.split('/').some(part => SKIPPED_NAMES.has(part))).slice(0, MAX_FILES))
    .catch(() => []);
  lists.delete(folder);
  lists.set(folder, { at: now, promise });
  if (lists.size > MAX_CACHED_FOLDERS) lists.delete(lists.keys().next().value);
  return promise;
}

/**
 * What a reference asks for, as a relative path with '/' separators: no
 * leading ./ or ../, nothing absolute, no ~. Null when it cannot name a file
 * of a project ("", "..", "/etc/hosts", "~/x", "a//b").
 */
function wantedSuffix(reference) {
  if (typeof reference !== 'string') return null;
  let value = reference.trim().replace(/\\/g, '/');
  if (!value || value.length > 1024 || /[\x00-\x1f\x7f]/.test(value)) return null;
  if (value.startsWith('/') || value.startsWith('~') || /^[a-z][a-z\d+.-]*:/i.test(value)) return null;
  value = value.replace(/^(?:\.\.?\/)+/, '');
  const parts = value.split('/');
  if (!value || parts.some(part => !part || part === '.' || part === '..')) return null;
  return value;
}

/**
 * The files under `folders` (absolute, searched in this order) whose path
 * ends with `reference`: [{ filePath, folder, relativePath }], the ones in
 * the first folders first, then the shallower ones, at most MAX_MATCHES. A
 * file reached from two folders (one inside the other) is listed once.
 */
async function findFilesByName(reference, folders) {
  const wanted = wantedSuffix(reference);
  if (!wanted || !Array.isArray(folders)) return [];
  const home = os.homedir();
  const usable = [];
  for (const folder of folders) {
    if (typeof folder !== 'string' || !path.isAbsolute(folder) || usable.includes(folder)) continue;
    // The home folder or the disk would take ages to list, and is no project.
    const resolved = path.resolve(folder);
    if (resolved === home || resolved === path.parse(resolved).root) continue;
    usable.push(folder);
  }
  const listed = await Promise.all(usable.map(folder => folderFiles(folder)));
  const seen = new Set();
  const found = [];
  for (let i = 0; i < usable.length; i++) {
    const matches = listed[i]
      .filter(rel => rel === wanted || rel.endsWith(`/${wanted}`))
      .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
    for (const rel of matches) {
      const filePath = path.join(usable[i], ...rel.split('/'));
      let real;
      try {
        if (!(await fs.promises.stat(filePath)).isFile()) continue;
        real = await fs.promises.realpath(filePath);
      } catch { continue; }
      if (seen.has(real)) continue;
      seen.add(real);
      found.push({ filePath, folder: usable[i], relativePath: rel });
      if (found.length >= MAX_MATCHES) return found;
    }
  }
  return found;
}

/** Forget the cached lists (tests, or after files were created). */
function clearFileNameCache() {
  lists.clear();
}

module.exports = { findFilesByName, wantedSuffix, clearFileNameCache, MAX_MATCHES };
