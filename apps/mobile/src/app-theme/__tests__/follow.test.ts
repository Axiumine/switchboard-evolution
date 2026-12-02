import { expect, test } from '@jest/globals';

import { followStep, mayRestart, rootRouteNames, wantedLook, wouldLose, type Activity, type Computer } from '../follow';
import { DEFAULT_LOOK, lookKey, lookOf } from '../look';
import { parseSaved } from '../saved';

const ONLINE: Computer = { loaded: true, paired: true, online: true, supported: true, values: { appTheme: 'dracula' } };
const dracula = lookOf('dracula');

test('the look is the computer’s theme, whatever its accent setting', () => {
  expect(wantedLook(ONLINE)).toEqual(dracula);
  const red = { appTheme: 'dracula', accentColor: '#ff0000' };
  expect(wantedLook({ ...ONLINE, values: red })).toEqual(dracula);
  expect(wantedLook({ ...ONLINE, values: { ...red, appTheme: 'switchboard' } })).toEqual(DEFAULT_LOOK);
});

test('unpaired, a computer without the setting, or an unknown theme: the default', () => {
  expect(wantedLook({ ...ONLINE, paired: false, online: false, values: undefined })).toEqual(DEFAULT_LOOK);
  expect(wantedLook({ ...ONLINE, supported: false, values: undefined })).toEqual(DEFAULT_LOOK);
  expect(wantedLook({ ...ONLINE, values: {} })).toEqual(DEFAULT_LOOK);
  expect(wantedLook({ ...ONLINE, values: { appTheme: 'newer' } })).toEqual(DEFAULT_LOOK);
});

test('what cannot be known yet changes nothing', () => {
  expect(wantedLook({ ...ONLINE, loaded: false })).toBeNull();
  expect(wantedLook({ ...ONLINE, online: false })).toBeNull();
  expect(wantedLook({ ...ONLINE, values: undefined })).toBeNull();
});

test('the reload rule: once for a new look, never in a loop', () => {
  const saved = { theme: 'switchboard' };
  // The look shown: nothing to do, nothing to write.
  expect(followStep(DEFAULT_LOOK, DEFAULT_LOOK, saved)).toEqual({ save: null, action: 'none' });
  // A new one: kept, and a restart.
  expect(followStep(dracula, DEFAULT_LOOK, saved)).toEqual({ save: { theme: 'dracula' }, action: 'restart' });
  // Restarted for it and showing it: the mark goes.
  const after = { ...dracula, restartedFor: lookKey(dracula), returnTo: '/settings' };
  expect(followStep(dracula, dracula, after)).toEqual({ save: { ...dracula, returnTo: '/settings' }, action: 'none' });
  // Restarted for it and not showing it: only the user restarts again.
  expect(followStep(dracula, DEFAULT_LOOK, after)).toEqual({ save: null, action: 'ask' });
  // The computer chose another since: that one gets its restart.
  const nord = lookOf('nord');
  expect(followStep(nord, DEFAULT_LOOK, after)).toEqual({ save: { ...nord, returnTo: '/settings' }, action: 'restart' });
  // Back to the one shown before any restart: no restart, and the file says so.
  expect(followStep(DEFAULT_LOOK, DEFAULT_LOOK, { ...dracula })).toEqual({ save: { ...DEFAULT_LOOK }, action: 'none' });
});

const IDLE: Activity = { routes: ['(tabs)'], active: true, typing: false, holds: 0, drafts: false, transferring: false };

test('the app restarts by itself only when that loses nothing', () => {
  expect(mayRestart(IDLE)).toBe(true);
  expect(mayRestart({ ...IDLE, routes: ['pair'] })).toBe(true);
  for (const busy of [{ typing: true }, { active: false }, { holds: 1 }, { drafts: true }, { transferring: true }]) {
    expect(mayRestart({ ...IDLE, ...busy })).toBe(false);
  }
  // A screen over the tabs, or a navigation not there yet.
  for (const routes of [['(tabs)', 'session/[id]'], ['(tabs)', 'file'], ['new'], []]) expect(mayRestart({ ...IDLE, routes })).toBe(false);
  expect(wouldLose({ ...IDLE, typing: true })).toBe(false);
  expect(wouldLose({ ...IDLE, holds: 2 })).toBe(true);
});

test('the root screens are read from either shape of the navigation state', () => {
  const stack = { routes: [{ name: '(tabs)' }, { name: 'file' }] };
  expect(rootRouteNames(stack)).toEqual(['(tabs)', 'file']);
  expect(rootRouteNames({ routes: [{ name: '__root', state: stack }] })).toEqual(['(tabs)', 'file']);
  expect(rootRouteNames(undefined)).toEqual([]);
});

test('a saved file that cannot be read is the default theme', () => {
  expect(parseSaved('nonsense')).toEqual(DEFAULT_LOOK);
  expect(parseSaved('null')).toEqual(DEFAULT_LOOK);
  expect(parseSaved('{"accent":"#fff"}')).toEqual(DEFAULT_LOOK);
  const full = { theme: 'nord', restartedFor: 'nord', returnTo: '/projects', painted: true };
  expect(parseSaved(JSON.stringify(full))).toEqual(full);
});
