// third-party-extra.js — what third-party-notices.js cannot read from the
// installed packages: the licence chosen where a package offers several, the
// text of the packages that ship none, and the work copied into the code by
// hand. Copying an icon or a piece of code from another project? Add it to
// `copied`, with its licence text.

const fs = require('fs');
const path = require('path');

const read = (...parts) => fs.readFileSync(path.join(__dirname, ...parts), 'utf8');

const mit = copyright => `MIT License

${copyright}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

module.exports = {
  // The licence the app uses a package under, where the package offers several.
  choices: {
    dompurify: 'Apache-2.0',
    'expand-template': 'MIT',
    jszip: 'MIT',
    rc: 'MIT',
  },

  // The text of the packages that ship none, for the version it was checked
  // for: another version has to be checked again.
  texts: {
    // From its README.md.
    'isarray@1.0.0': mit('Copyright (c) 2013 Julian Gruber <julian@juliangruber.com>'),
    // Neither the package nor its repository has a licence file: the licence
    // and the author are the ones its package.json names.
    'lazy-val@1.0.5': mit('Copyright (c) Vladimir Krivosheev'),
    // From https://github.com/kazuhikoarase/qrcode-generator/blob/master/LICENSE
    'qrcode-generator@2.0.4': mit('Copyright (c) 2009 Kazuhiko Arase'),
  },

  // Work copied into the code.
  copied: [
    {
      name: 'crew',
      license: 'MIT',
      url: 'https://github.com/mrfoxes/crew',
      note: 'Command rules and matching logic in agent-forbid.js.',
      text: mit('Copyright (c) 2026 Andrea Volpi'),
    },
    {
      name: 'Switchboard',
      license: 'MIT',
      url: 'https://github.com/doctly/switchboard',
      note: 'The desktop app is derived from Switchboard by Doctly.',
      text: read('..', 'LICENSE'),
    },
    {
      name: 'Colour themes',
      license: 'MIT',
      url: 'https://github.com/vivi7/switchboard-evolution/blob/master/packages/shared/THEME-LICENSES.md',
      note: 'The colours of the app themes (app-theme-data.js).',
      text: require('../public/app-theme-data').LICENSE_NOTICES,
    },
    {
      name: 'Lucide',
      license: 'ISC AND MIT',
      url: 'https://lucide.dev',
      note: 'Icons, among them the ones of action-icons.js. Some of them come from Feather, under the MIT License.',
      text: read('licenses', 'Lucide.txt'),
    },
    {
      name: 'Boxicons',
      license: 'MIT',
      url: 'https://boxicons.com',
      note: 'The archive icon of icons.js (bx-archive-in).',
      text: read('licenses', 'Boxicons.txt'),
    },
    {
      name: 'Material Icons',
      license: 'Apache-2.0',
      url: 'https://github.com/google/material-design-icons',
      note: 'The launch settings icon of icons.js (video_settings).',
      text: read('licenses', 'Material-Icons.txt'),
    },
  ],
};
