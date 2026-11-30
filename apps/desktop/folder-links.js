// Does the way to a folder go through a symbolic link that somebody other than
// root could have put there? A folder's settings are found by its path as it is
// written. An agent that can replace a folder with a link could otherwise have
// another session work somewhere else with that folder's settings (main.js,
// launchedSessionError).

const path = require('path');

// As many as Linux follows. More are a loop, or close enough.
const MAX_LINKS = 40;

/** Follow an absolute path one part at a time, as the system does, through the targets of root's links too. */
function meetsLink(fullPath, paths, { fs, platform }) {
  const { root } = paths.parse(fullPath);
  const parts = fullPath.slice(root.length).split(platform === 'win32' ? /[\\/]/ : '/');
  let reached = root; // where the parts so far lead: there is no link left in it
  let links = 0;
  while (parts.length) {
    const part = parts.shift();
    if (part === '' || part === '.') continue;
    if (part === '..') { reached = paths.dirname(reached); continue; }
    const next = paths.join(reached, part);
    let found;
    // The system goes no further than a part that does not exist. Any other error is a refusal.
    try { found = fs.lstatSync(next); } catch (err) { return err.code !== 'ENOENT'; }
    if (!found.isSymbolicLink()) { reached = next; continue; }
    links += 1;
    // lstat gives the link's own owner, not its target's. On Windows it is always 0, so it says nothing.
    if (platform === 'win32' || found.uid !== 0 || links > MAX_LINKS) return true;
    let target;
    try { target = fs.readlinkSync(next); } catch { return true; }
    if (paths.isAbsolute(target)) reached = root;
    parts.unshift(...target.split('/'));
  }
  return false;
}

/**
 * Does `folder` (looked for from `from`, if it is relative) go through a link
 * that is not root's? Root's own, such as /var and /tmp on macOS, are accepted,
 * but none on Windows. A part that does not exist is not a link. Anything else
 * that keeps the way from being checked counts as one.
 */
function goesThroughLink(folder, from, { fs, platform }) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  // Only put one after the other: joining them as paths would take out ".." after a link.
  const written = paths.isAbsolute(folder) ? folder : `${from}${paths.sep}${folder}`;
  if (!paths.isAbsolute(written)) return true;
  // For ".." the system goes up from where a link leads, and no further than a
  // part that does not exist. A CLI may take both out of the text first.
  return [written, paths.normalize(written)].some(fullPath => meetsLink(fullPath, paths, { fs, platform }));
}

module.exports = { goesThroughLink };
