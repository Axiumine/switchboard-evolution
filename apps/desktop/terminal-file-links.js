const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { isViewableFile } = require('./project-files');
const { findFilesByName } = require('./file-name-search');

const EDITOR_SCHEMES = new Set(['vscode:', 'vscode-insiders:', 'cursor:', 'windsurf:']);

function splitFileLocation(value) {
  const match = value.match(/(?::(\d+)(?::(\d+))?|#L(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?)$/i);
  if (!match) return { path: value };
  const line = Number(match[1] || match[3]);
  const column = Number(match[2] || match[4] || 1);
  if (!Number.isSafeInteger(line) || !Number.isSafeInteger(column) || line < 1 || column < 1) return { path: value };
  return { path: value.slice(0, match.index), line, column };
}

/** Parse only local files and known editor URIs; never send a URI to a shell. */
function parseTerminalFileReference(reference, { platform = process.platform, home = os.homedir(), cwd } = {}) {
  if (typeof reference !== 'string' || !reference || reference.length > 4096 || /[\x00-\x1f\x7f]/.test(reference)) return [];
  const paths = platform === 'win32' ? path.win32 : path.posix;
  let value = reference;
  let uriLocation = {};
  const scheme = value.match(/^([a-z][a-z\d+.-]*:)/i)?.[1].toLowerCase();
  // A drive letter is a path, not a URI scheme.
  if (scheme && !/^[a-z]:[/\\]/i.test(value) && !/^[^:/\\]+:\d+(?::\d+)?$/.test(value)) {
    if (scheme !== 'file:' && !EDITOR_SCHEMES.has(scheme)) return [];
    let url;
    try { url = new URL(value); } catch { return []; }
    if (url.username || url.password || url.port) return [];
    uriLocation = splitFileLocation(url.hash).line ? splitFileLocation(url.hash) : {};
    if (url.search) return [];
    url.hash = '';
    try {
      if (scheme === 'file:') {
        if (!/^file:\/\/(?:localhost)?\//i.test(reference)) return [];
        if (url.hostname && url.hostname !== 'localhost') return [];
        value = fileURLToPath(url, { windows: platform === 'win32' });
      } else {
        if (url.hostname !== 'file') return [];
        value = decodeURIComponent(url.pathname);
        if (platform === 'win32') value = value.replace(/^\/([a-z]:[/\\])/i, '$1');
      }
    } catch { return []; }
  }
  if (/[\x00-\x1f\x7f]/.test(value) || /^[/\\]{2}/.test(value)) return [];
  if (value.startsWith('~/') || (platform === 'win32' && value.startsWith('~\\'))) value = paths.join(home, value.slice(2));
  const location = splitFileLocation(value);
  // Prefer an existing literal filename, e.g. "notes#L10", over interpreting
  // its suffix as a location. The second candidate handles actual citations.
  const candidates = [{ path: value }, ...(location.path !== value ? [location] : [])];
  return candidates.flatMap(candidate => {
    if (!candidate.path) return [];
    if (platform !== 'win32' && /^[a-z]:[/\\]/i.test(candidate.path)) return [];
    if (platform === 'win32' && /^[a-z]:[^/\\]/i.test(candidate.path)) return [];
    if (!paths.isAbsolute(candidate.path)) {
      if (candidate.path.startsWith('~') || typeof cwd !== 'string' || !paths.isAbsolute(cwd)) return [];
      candidate = { ...candidate, path: paths.resolve(cwd, candidate.path) };
    }
    if (platform === 'win32' && !/^[a-z]:[/\\]/i.test(candidate.path)) return [];
    const filePath = paths.normalize(candidate.path);
    if (/^[/\\]{2}/.test(filePath)) return [];
    return [{ filePath, ...(candidate.line ? { line: candidate.line, column: candidate.column } : {}),
      ...(uriLocation.line ? { line: uriLocation.line, column: uriLocation.column } : {}) }];
  });
}

/** The folders a name is looked for in: the session's, the project's, then its attached folders. */
function searchFolders(context) {
  const folders = [context?.cwd, context?.projectRoot, ...(Array.isArray(context?.folders) ? context.folders : [])];
  return [...new Set(folders.filter(folder => typeof folder === 'string' && path.isAbsolute(folder)))].slice(0, 32);
}

/**
 * A relative reference that is not where it says (`ChatView.tsx`,
 * `components/ChatView.tsx:12`): the files of `folders` whose path ends with
 * it. One is the target; several are choices, labeled with their folder.
 */
async function resolveByName(reference, folders) {
  if (typeof reference !== 'string' || !folders.length) return null;
  const location = splitFileLocation(reference);
  // As with paths: a literal name first ("notes#L10"), then a citation.
  const candidates = [{ path: reference }, ...(location.path !== reference ? [location] : [])];
  for (const candidate of candidates) {
    const matches = await findFilesByName(candidate.path, folders);
    if (!matches.length) continue;
    const at = candidate.line ? { line: candidate.line, column: candidate.column } : {};
    if (matches.length === 1) return { filePath: matches[0].filePath, ...at };
    return { choices: matches.map(match => ({ filePath: match.filePath, ...at, label: `${path.basename(match.folder)}/${match.relativePath}` })) };
  }
  return null;
}

async function resolveTerminalFiles(references, context = {}) {
  if (!Array.isArray(references) || references.length > 32) return [];
  const bases = [
    { cwd: context?.cwd, label: 'Session working directory' },
    { cwd: context?.projectRoot, label: 'Project folder' },
  ];
  const folders = searchFolders(context);
  return Promise.all(references.map(async reference => {
    for (const candidate of parseTerminalFileReference(reference)) {
      try {
        if ((await fs.promises.stat(candidate.filePath)).isFile()) return candidate;
      } catch {}
    }
    const choices = [];
    for (const base of bases) {
      if (typeof base.cwd !== 'string' || !path.isAbsolute(base.cwd)) continue;
      for (const candidate of parseTerminalFileReference(reference, { cwd: base.cwd })) {
        try {
          if (!(await fs.promises.stat(candidate.filePath)).isFile()) continue;
          const realPath = await fs.promises.realpath(candidate.filePath);
          if (!choices.some(choice => choice.realPath === realPath)) choices.push({ ...candidate, label: base.label, realPath });
          break;
        } catch {}
      }
    }
    const targets = choices.map(({ realPath, ...target }) => target);
    if (targets.length) return targets.length > 1 ? { choices: targets } : targets[0];
    // Only a name, or the end of a path: look for it in the project's folders.
    if (parseTerminalFileReference(reference).length) return null;
    return resolveByName(reference, folders);
  }));
}

/**
 * The file or folder a link of the document `fromFile` points at, a relative
 * one from that file's folder; null when there is none. `viewable`: the app
 * can show it.
 */
async function resolveDocumentLink(reference, fromFile) {
  if (typeof fromFile !== 'string' || !path.isAbsolute(fromFile)) return null;
  for (const candidate of parseTerminalFileReference(reference, { cwd: path.dirname(fromFile) })) {
    try {
      const stat = await fs.promises.stat(candidate.filePath);
      if (stat.isDirectory()) return { ...candidate, directory: true };
      if (stat.isFile()) return { ...candidate, viewable: isViewableFile(candidate.filePath, stat) };
    } catch {}
  }
  return null;
}

module.exports = { splitFileLocation, parseTerminalFileReference, resolveTerminalFiles, resolveDocumentLink };
