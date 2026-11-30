// license-documents.js — the licences the app shows (Settings › About &
// licenses, and Licenses… in the app menu): its own, Doctly's and those of the
// software it ships. scripts/after-pack-licenses.js puts the files in the app.
//
// The window asks for a document by its id, one of the list below: it never
// names a file. They are shown as text, except Chromium's 19 MB page, which
// opens outside the app.

const fs = require('fs');
const path = require('path');

// The About panel's texts. The copyright is the one of the packed app
// (package.json, build.copyright), and Settings shows the credits too.
const ABOUT = {
  copyright: 'Copyright © 2026 Vincenzo Favara. Portions Copyright © 2025 Doctly.',
  credits: 'Switchboard Evolution is based on Switchboard by Doctly. Copyright © 2025 Doctly. Used under the MIT License. This is an independent project, not affiliated with or endorsed by Doctly.',
};

const UNKNOWN = { error: 'There is no such document.' };
const MISSING = { error: 'This document is not in this copy of the app. Every packed app has it; from the source, npm run bundle makes the third-party notices.' };

/** { list, read, open } over the documents of this app; openPath is Electron's shell.openPath. */
function createLicenseDocuments({ packaged, platform, resourcesPath, execDir, appDir, openPath }) {
  const licenses = (...parts) => path.join(resourcesPath, 'licenses', ...parts);
  const source = (...parts) => path.join(appDir, ...parts);
  // Electron's own: electron-builder leaves them beside the program, but not on a Mac.
  const electron = (onMac, beside) => {
    if (!packaged) return source('node_modules', 'electron', 'dist', onMac);
    return platform === 'darwin' ? licenses('electron', onMac) : path.join(execDir, beside);
  };
  const documents = [
    { id: 'product', title: 'Switchboard Evolution', file: packaged ? licenses('LICENSE.txt') : source('..', '..', 'LICENSE') },
    { id: 'doctly', title: 'Switchboard by Doctly', file: packaged ? licenses('SWITCHBOARD-DOCTLY.txt') : source('LICENSE') },
    { id: 'third-party', title: 'Third-party software', file: packaged ? licenses('THIRD-PARTY-NOTICES.txt') : source('build', 'licenses', 'THIRD-PARTY-NOTICES.txt') },
    // herdr-core does not run on Windows, so that app does not carry it.
    ...(platform === 'win32' ? [] : [
      { id: 'herdr-core', title: 'herdr-core', file: licenses('herdr-core', 'LICENSE') },
      { id: 'herdr-core-notices', title: 'Software in herdr-core', file: licenses('herdr-core', 'THIRD-PARTY-NOTICES') },
    ]),
    { id: 'gh', title: 'GitHub CLI', file: path.join(resourcesPath, 'bin', 'gh.LICENSE') },
    { id: 'electron', title: 'Electron', file: electron('LICENSE', 'LICENSE.electron.txt') },
    { id: 'chromium', title: 'Chromium and FFmpeg', kind: 'page', file: electron('LICENSES.chromium.html', 'LICENSES.chromium.html') },
  ].map(document => ({ kind: 'text', ...document }));

  const find = (id, kind) => documents.find(document => document.id === id && document.kind === kind);

  return {
    list: () => documents.map(({ id, title, kind, file }) => ({ id, title, kind, available: fs.existsSync(file) })),

    read(id) {
      const document = find(id, 'text');
      if (!document) return UNKNOWN;
      try {
        return { text: fs.readFileSync(document.file, 'utf8') };
      } catch {
        return MISSING;
      }
    },

    async open(id) {
      const document = find(id, 'page');
      if (!document) return UNKNOWN;
      if (!fs.existsSync(document.file)) return MISSING;
      const error = await openPath(document.file);
      return error ? { error } : { ok: true };
    },
  };
}

module.exports = { createLicenseDocuments, ABOUT };
