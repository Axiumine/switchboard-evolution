/** @jest-environment node */
const path = require('path');
const { transformSync } = require('@babel/core');
const paintColors = require('../paint-colors');

const SRC = path.join(__dirname, '..', '..', 'src');

const transform = (code, file = 'components/Example.tsx') => transformSync(code, {
  filename: path.join(SRC, file),
  babelrc: false,
  configFile: false,
  plugins: [[require.resolve('@babel/plugin-syntax-typescript'), { isTSX: true }], paintColors],
}).code;

test('a literal colour becomes a variable of the module, painted once', () => {
  const out = transform(`
    import { StyleSheet } from 'react-native';
    const styles = StyleSheet.create({ a: { color: '#fff' }, b: { backgroundColor: '#fff' }, c: { borderColor: '#fff' } });
  `);
  expect(out).toContain('import { paint as _paint } from "@/app-theme/active";');
  expect(out).toContain('_paint("#fff")');
  // Borders are painted apart (high contrast themes).
  expect(out).toContain('_paint("#fff", "borderColor")');
  expect(out.match(/_paint\(/g)).toHaveLength(2);
  expect(out).not.toMatch(/color: ['"]#/i);
  // After the imports, before the styles that read it.
  expect(out.indexOf('_paint("#fff")')).toBeLessThan(out.indexOf('StyleSheet.create'));
});

test('colour props, conditions, templates of rgb() and hsl(), and named colours', () => {
  const out = transform(`
    const A = ({ on, h }) => <View color="#e06c75" style={{ color: on ? 'rgba(1,2,3,0.5)' : 'white' }} tint={\`hsl(\${h}, 80%, 72%)\`} />;
  `);
  expect(out).toContain('_paint("#e06c75")');
  expect(out).toMatch(/color=\{_themed\d*\}/);
  expect(out).toContain('_paint("rgba(1,2,3,0.5)")');
  expect(out).toContain('_paint("white")');
  expect(out).toMatch(/tint=\{_paint\(`hsl\(\$\{h\}, 80%, 72%\)`\)\}/);
});

test('what is not a colour stays as written', () => {
  const code = `
    const label = 'white';
    const number = \`#\${pr.number}\`;
    const same = color === '#fff' || color !== '#000';
    const map = { '#fff': 1 };
    const issue = 'Fixes #123 and #abc';
    type Accent = '#fff';
    switch (value) { case '#fff': break; }
    const tinted = \`\${tint}99\`;
  `;
  const out = transform(code);
  expect(out).not.toContain('_paint');
});

test('the theme’s own modules, tests, shared copies and generated files are left alone', () => {
  for (const file of ['theme.ts', 'app-theme/chrome.ts', 'diffs/highlight.ts', 'shared/vendor/x.js', 'files/icons.generated.ts', 'x/__tests__/a.test.ts']) {
    expect(transform(`export const c = '#fff';`, file)).not.toContain('_paint');
    expect(paintColors.isPainted(path.join(SRC, file))).toBe(false);
  }
  expect(paintColors.isPainted(path.join(SRC, 'components', 'form.tsx'))).toBe(true);
  expect(paintColors.isPainted(path.join(SRC, '..', 'node_modules', 'a', 'index.js'))).toBe(false);
});

test('the app’s babel config uses the plugin', () => {
  const config = require('../../babel.config')({ cache: () => {} });
  expect(config.presets).toEqual(['babel-preset-expo']);
  expect(config.plugins).toEqual([require.resolve('../paint-colors')]);
});

test('a variable is declared before the first statement that reads it, even between imports', () => {
  const out = transform(`
    import { a } from 'a';
    export const first = '#fff';
    import { b } from 'b';
  `);
  expect(out.indexOf('_paint("#fff")')).toBeLessThan(out.indexOf('export const first'));
  expect(out).toContain('paint as _paint');
});
