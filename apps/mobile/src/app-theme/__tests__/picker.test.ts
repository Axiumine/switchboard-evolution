import { expect, test } from '@jest/globals';
import { tags } from '@lezer/highlight';

import { editorPalette, getAppTheme, lezerTags, listAppThemes } from '@/shared/vendor/app-themes';
import { APP_THEME_CHOICES } from '@/shared/vendor/settings-model';
import { filterThemes, themeRows } from '../picker';

const rows = themeRows(APP_THEME_CHOICES.map(({ value, label }) => ({ key: String(value), label })));

test('the list has the app’s own look and every theme, each with its colours', () => {
  expect(rows).toHaveLength(42);
  expect(rows[0]).toMatchObject({ key: 'switchboard', kind: 'Dark', background: '#111118', accent: '#8088ff' });
  for (const row of rows) {
    expect(row.background).toMatch(/^#/);
    expect(row.accent).toMatch(/^#/);
  }
});

test('the search matches every word, in names and kinds', () => {
  expect(filterThemes(rows, '')).toHaveLength(42);
  expect(filterThemes(rows, '  DRAC ').map((row) => row.key)).toEqual(['dracula']);
  expect(filterThemes(rows, 'solarized light').map((row) => row.key)).toEqual(['solarized-light']);
  expect(filterThemes(rows, 'high contrast')).toHaveLength(2);
  expect(filterThemes(rows, 'no such theme')).toEqual([]);
});

test('every theme’s highlight rules name tags Lezer knows', () => {
  // The editor page reads the same names without this module (scripts/editor-page/look.js).
  for (const { id } of listAppThemes()) {
    for (const rule of editorPalette(getAppTheme(id)!).rules) {
      for (const tag of lezerTags(rule.tags, tags)) expect(tag).toBeTruthy();
    }
  }
});
