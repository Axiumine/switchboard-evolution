/* eslint-disable @typescript-eslint/no-require-imports -- each start of the app loads its modules anew */
import { describe, expect, jest, test } from '@jest/globals';

import { contrastRatio, listAppThemes, parseColor } from '@/shared/vendor/app-themes';
import { over } from '../chrome';

type Loaded = {
  theme: typeof import('@/theme');
  active: typeof import('../active');
  diff: typeof import('@/components/git/diff-style');
  highlight: typeof import('@/diffs/highlight');
};

/** The app's modules as they start with `id` saved on the phone. */
function startedWith(id: string): Loaded {
  let loaded!: Loaded;
  jest.isolateModules(() => {
    jest.doMock('../saved', () => ({ readSaved: () => ({ theme: id }), writeSaved: () => true }));
    loaded = {
      theme: require('@/theme'),
      active: require('../active'),
      diff: require('@/components/git/diff-style'),
      highlight: require('@/diffs/highlight'),
    };
  });
  return loaded;
}

/** The contrast of a colour, over what it is on, with that. */
const contrast = (front: string, back: string) => contrastRatio(over(front, back), back);

const themes = listAppThemes();
const light = themes.filter((theme) => theme.type === 'light' || theme.type === 'hcLight');

test('there are light themes to check', () => {
  expect(themes).toHaveLength(41);
  expect(light.length).toBeGreaterThan(8);
});

describe.each(light.map((theme) => [theme.id]))('the light theme %s', (id) => {
  const { theme, active, diff, highlight } = startedWith(id);
  const { colors, chrome } = theme;

  test('has a light window with readable main text', () => {
    expect(active.appTheme?.id).toBe(id);
    expect(theme.colorScheme).toBe('light');
    expect(contrastRatio('#000000', colors.background)).toBeGreaterThan(contrastRatio('#ffffff', colors.background));
    for (const back of [colors.background, colors.surface, colors.raised]) {
      expect(contrast(colors.text, back)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('colours written in the screens follow (the Babel plugin)', () => {
    const add = diff.LINE_STYLES.add as { color: string };
    expect(add.color).not.toBe('#8fd19e');
    expect(contrast(add.color, colors.background)).toBeGreaterThanOrEqual(3);
    expect(highlight.CODE_COLOR).toBe(active.editorLook!.foreground);
    // The theme's own code colour, as VS Code shows it (Solarized Light's is the faintest).
    expect(contrast(highlight.CODE_COLOR, colors.background)).toBeGreaterThanOrEqual(4);
  });

  test('has readable headers, tabs and buttons', () => {
    expect(contrast(chrome.header.text, chrome.header.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(chrome.header.faint, chrome.header.background)).toBeGreaterThanOrEqual(3);
    expect(contrast(chrome.pageTabs.active, chrome.pageTabs.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(chrome.pageTabs.inactive, chrome.pageTabs.background)).toBeGreaterThanOrEqual(3);
    expect(contrast(chrome.tabBar.inactive, chrome.tabBar.background)).toBeGreaterThanOrEqual(3);
    expect(contrast(chrome.tabBar.active, chrome.tabBar.background)).toBeGreaterThanOrEqual(3);
    expect(contrast(chrome.input.text, chrome.input.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(chrome.button.text, chrome.button.background)).toBeGreaterThanOrEqual(3);
  });
});

describe.each(themes.map((theme) => [theme.id]))('the theme %s', (id) => {
  const { theme } = startedWith(id);
  const { colors, chrome } = theme;

  test('gives colours the app can draw, with readable text', () => {
    for (const value of Object.values(colors)) expect(parseColor(value)).not.toBeNull();
    expect(contrast(colors.text, colors.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(chrome.header.text, chrome.header.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(chrome.input.text, chrome.input.background)).toBeGreaterThanOrEqual(3);
    expect(contrast(chrome.button.text, chrome.button.background)).toBeGreaterThanOrEqual(3);
  });
});

test('a dark theme keeps the system dark and takes its own accent', () => {
  const { theme, active } = startedWith('dracula');
  expect(theme.colorScheme).toBe('dark');
  expect(theme.statusBarStyle).toBe('light');
  expect(theme.colors.background).not.toBe('#111118');
  expect(theme.colors.accent).not.toBe('#8088ff');
  expect(active.terminalLook?.background).toBeTruthy();
});

test('an unknown saved theme starts as the default one', () => {
  const { theme, active } = startedWith('from-a-newer-computer');
  expect(active.appTheme).toBeNull();
  expect(theme.colors.background).toBe('#111118');
});
