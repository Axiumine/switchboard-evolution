// Where the system's folder picker starts when a folder is added to a project:
// the parent of the folder added last, so the folders beside it are one click
// away. Linux does not remember a place by itself and opens on "Recent".

const fs = require('fs');
const path = require('path');

// The folder added last, in any project: the settings key it is kept under.
const LAST_ADDED_FOLDER_KEY = 'lastAddedFolder';

/**
 * The parent of the first of `folders` that has one on disk, or undefined to
 * leave the choice to the system. Values that are not absolute paths are skipped.
 */
function pickerStartFolder(folders) {
  for (const folder of folders) {
    if (typeof folder !== 'string' || !path.isAbsolute(folder)) continue;
    const parent = path.dirname(path.resolve(folder));
    try {
      if (fs.statSync(parent).isDirectory()) return parent;
    } catch {}
  }
  return undefined;
}

module.exports = { LAST_ADDED_FOLDER_KEY, pickerStartFolder };
