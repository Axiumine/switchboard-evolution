/** @jest-environment node */
// The licences the app shows (src/licenses/licenses.generated.ts): where
// build-licenses.cjs finds the packages, and that the list it made is still
// the one of the packages installed. When one of the last tests fails, run
// `npm run build-licenses` and commit the list.
const fs = require('node:fs');
const path = require('node:path');

const { NOT_IN_APP, mapPlaces } = require('../build-licenses.cjs');
const { LICENSES } = require('../../src/licenses/licenses.generated');

const root = path.join(__dirname, '..', '..');
const desktop = path.join(root, '..', 'desktop');
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8').replace(/\r\n/g, '\n');
const pkg = JSON.parse(read(root, 'package.json'));
const lock = JSON.parse(read(root, 'package-lock.json'));
const entry = (name) => LICENSES.find((l) => l.name === name);

test('the packages come from Metro\'s source maps, in sections or not, nested and scoped', () => {
  const map = {
    sections: [
      { map: { sources: ['/node_modules/react/index.js', '/src/app/index.tsx', null] } },
      { map: { sources: ['/node_modules/a/node_modules/@s/b/lib/i.js'] } },
    ],
  };
  expect([...mapPlaces([map, { sources: ['/node_modules/zustand/index.js'] }])].sort()).toEqual([
    'node_modules/a/node_modules/@s/b', 'node_modules/react', 'node_modules/zustand',
  ]);
});

test('the list starts with the app and Switchboard by Doctly, word for word', () => {
  expect(LICENSES.slice(0, 2).map((l) => l.name)).toEqual(['Switchboard Evolution', 'Switchboard by Doctly']);
  expect(LICENSES[0].text).toBe(read(root, 'LICENSE').trimEnd());
  expect(LICENSES[1].text).toBe(read(desktop, 'LICENSE').trimEnd());
});

test('the app\'s own licence and notices name Doctly, whose code the shared modules come from', () => {
  expect(read(root, 'LICENSE')).toMatch(/Copyright \(c\) 2025 Doctly/);
  const notices = read(root, 'THIRD_PARTY_NOTICES.md');
  expect(notices).toContain(read(desktop, 'LICENSE').trimEnd());
  expect(notices).toContain(read(desktop, 'scripts', 'licenses', 'Lucide.txt').trimEnd());
});

test('the copied icons and fonts are in the list with their texts', () => {
  expect(entry('Lucide').text).toBe(read(desktop, 'scripts', 'licenses', 'Lucide.txt').trimEnd());
  expect(entry('Adwaita Mono').text).toBe(read(root, 'licenses', 'OFL-AdwaitaMono.txt').trimEnd());
  expect(entry('Ionicons').text).toMatch(/Copyright \(c\) 2015-present Ionic/);
  expect(entry('@expo-google-fonts/material-symbols').text).toMatch(/Apache License/);
});

test('the code of the app, its native modules, its terminal and its editor is in the list', () => {
  for (const name of ['react', 'react-native', 'expo', 'expo-splash-screen', 'expo-system-ui', 'react-native-webview', '@xterm/xterm', '@xterm/addon-fit', '@codemirror/view', '@lezer/lr', 'material-icon-theme']) {
    expect([name, !!entry(name)]).toEqual([name, true]);
  }
});

test('every entry has its licence and its whole text, once', () => {
  for (const l of LICENSES) expect([l.name, !!l.license, l.text.length > 100]).toEqual([l.name, true, true]);
  const ids = LICENSES.map((l) => `${l.name}@${l.version ?? ''}`);
  expect(new Set(ids).size).toBe(ids.length);
});

test('the list has the versions installed', () => {
  const installed = new Set(Object.entries(lock.packages)
    .filter(([place]) => place)
    .map(([place, { name, version }]) => `${name || place.replace(/^.*node_modules\//, '')}@${version}`));
  expect(LICENSES.filter((l) => l.version && !installed.has(`${l.name}@${l.version}`)).map((l) => `${l.name}@${l.version}`)).toEqual([]);
});

test('each dependency is in the list, or is known to stay out of the app', () => {
  const listed = new Set(LICENSES.map((l) => l.name));
  const named = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  expect(named.filter((name) => !listed.has(name) && !NOT_IN_APP.has(name))).toEqual([]);
  expect([...NOT_IN_APP].filter((name) => listed.has(name) || !named.includes(name))).toEqual([]);
});
