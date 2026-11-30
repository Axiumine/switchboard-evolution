import { expect, test } from '@jest/globals';

import { CODE_LINE_STYLES, LINE_STYLES } from '@/components/git/diff-style';
import { CODE_COLOR } from '@/diffs/highlight';
import { labelColor } from '@/pulls/model';
import { chrome, colors, colorScheme, fixed, statusBarStyle } from '@/theme';
import { appliedLook, appTheme, editorLook, paint, regions, terminalLook } from '../active';

// The default theme must look exactly as the app did before themes.

test('without a saved theme the app has none', () => {
  expect(appliedLook).toEqual({ theme: 'switchboard' });
  expect(appTheme).toBeNull();
  expect(regions).toBeNull();
  expect(editorLook).toBeNull();
  expect(terminalLook).toBeNull();
});

test('every colour comes out as written', () => {
  for (const value of ['#fff', '#000', '#111118', '#8088ff', '#E4E4FA', 'rgba(255,255,255,0.08)', 'rgba(128, 136, 255, 0.35)', 'hsl(10, 80%, 72%)', 'white', 'transparent']) {
    expect(paint(value)).toBe(value);
    expect(paint(value, 'borderColor')).toBe(value);
  }
});

test('the palette is the app’s own', () => {
  expect(colors).toEqual({
    background: '#111118', surface: '#1a1a24', raised: '#1e1e2e', border: 'rgba(255,255,255,0.08)',
    text: '#d0d0e0', textDim: '#9090a8', textFaint: '#666677', accent: '#8088ff',
    attention: '#e0a050', running: '#4caf8f', unread: '#4fc3f7', danger: '#e06c75',
    onRunning: '#fff', onDanger: '#fff',
  });
  expect(colorScheme).toBe('dark');
  expect(statusBarStyle).toBe('light');
  expect(fixed.terminal).toBe(colors.background);
});

test('the regions are what the app has always drawn there', () => {
  expect(chrome).toEqual({
    highContrast: false,
    header: { background: '#1a1a24', text: '#d0d0e0', faint: '#666677', tab: { active: '#e4e4fa', inactive: '#9090a8' } },
    tabBar: { background: '#1a1a24', border: 'rgba(255,255,255,0.08)', active: '#8088ff', inactive: '#666677' },
    pageTabs: { background: '#1a1a24', border: 'rgba(255,255,255,0.08)', active: '#e4e4fa', inactive: '#9090a8', meta: '#666677', underline: '#8088ff' },
    input: { background: '#1a1a24', composer: '#111118', text: '#d0d0e0', placeholder: '#666677', frame: {} },
    button: { background: '#8088ff', text: '#fff', offText: '#fff', frame: {} },
    list: { pressed: undefined, selected: undefined },
    widget: { background: '#1e1e2e' },
  });
});

test('colours of the screens and of the highlighter are unchanged', () => {
  expect(LINE_STYLES.add).toEqual({ color: '#8fd19e', backgroundColor: 'rgba(76,175,143,0.12)' });
  expect(CODE_LINE_STYLES.context).toEqual({ color: '#F8F8F2' });
  expect(CODE_COLOR).toBe('#F8F8F2');
  expect(labelColor('ff0000')).toBe('#ff0000');
  expect(labelColor('')).toBe('#8a8aa0');
});
