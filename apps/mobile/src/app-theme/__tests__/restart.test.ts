/* eslint-disable @typescript-eslint/no-require-imports -- each start of the app loads its modules anew */
import { beforeEach, expect, jest, test } from '@jest/globals';
import { AppState } from 'react-native';

import { lookKey, lookOf } from '../look';
import type { SavedTheme } from '../saved';

const mockFile: { saved: SavedTheme; writable: boolean } = { saved: { theme: 'switchboard' }, writable: true };
const mockReload = jest.fn(async (_reason: string) => {});
let mockKeyboard = false;

jest.mock('expo', () => ({ ...jest.requireActual<object>('expo'), reloadAppAsync: (reason: string) => mockReload(reason) }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardController: { isVisible: () => mockKeyboard } }));
jest.mock('../saved', () => ({
  readSaved: () => ({ ...mockFile.saved }),
  writeSaved: (saved: SavedTheme) => {
    if (mockFile.writable) mockFile.saved = saved;
    return mockFile.writable;
  },
}));

/** The modules as a start of the app has them. */
function start() {
  let loaded!: {
    restart: typeof import('../restart');
    drafts: typeof import('@/sessions/drafts');
    pulls: typeof import('@/pulls/queries');
    holds: typeof import('../holds');
    download: typeof import('@/files/download');
  };
  jest.isolateModules(() => {
    loaded = {
      restart: require('../restart'),
      drafts: require('@/sessions/drafts'),
      pulls: require('@/pulls/queries'),
      holds: require('../holds'),
      download: require('@/files/download'),
    };
  });
  loaded.restart.setPlace(['(tabs)'], '/settings');
  return loaded;
}

const dracula = lookOf('dracula');

beforeEach(() => {
  mockFile.saved = { theme: 'switchboard' };
  mockFile.writable = true;
  mockKeyboard = false;
  mockReload.mockClear();
  AppState.currentState = 'active';
});

test('a new theme is kept, then the app restarts once', () => {
  const { restart } = start();
  restart.follow(dracula);
  expect(mockFile.saved).toEqual({ theme: 'dracula' });
  // Not at once: ThemeSync looks again after it settles.
  expect(mockReload).not.toHaveBeenCalled();
  restart.tryRestart();
  restart.tryRestart();
  expect(mockReload).toHaveBeenCalledTimes(1);
  expect(mockFile.saved).toEqual({ ...dracula, restartedFor: lookKey(dracula), returnTo: '/settings' });
});

test('a start that does not show the theme it restarted for does not restart again', () => {
  mockFile.saved = { ...dracula, restartedFor: lookKey(dracula) };
  // The saved theme is mocked after active.ts read it, so this start still shows the default one.
  const read = { ...mockFile.saved };
  mockFile.saved = { theme: 'switchboard' };
  const { restart } = start();
  mockFile.saved = read;
  restart.follow(dracula);
  expect(restart.useThemeChange.getState().waiting).toEqual({ look: dracula, auto: false, said: true });
  restart.tryRestart();
  expect(mockReload).not.toHaveBeenCalled();
});

test('the theme the app shows needs nothing', () => {
  const { restart } = start();
  restart.follow(lookOf('switchboard'));
  expect(restart.useThemeChange.getState().waiting).toBeNull();
});

test('a theme that cannot be kept never restarts the app', () => {
  const { restart } = start();
  mockFile.writable = false;
  restart.follow(dracula);
  expect(restart.useThemeChange.getState().waiting).toBeNull();
  expect(restart.restartInto(dracula)).toBe(false);
  expect(mockReload).not.toHaveBeenCalled();
});

test('typing, unsaved text, unsent drafts and transfers hold the restart, and say so', () => {
  const { restart, drafts, pulls, holds, download } = start();
  restart.follow(dracula);
  const waits = () => {
    restart.tryRestart();
    expect(mockReload).not.toHaveBeenCalled();
    expect(restart.useThemeChange.getState().waiting).toMatchObject({ auto: true, said: true });
  };
  mockKeyboard = true;
  waits();
  mockKeyboard = false;
  drafts.setDraftText('s1', 'half a message');
  waits();
  expect(restart.activityNow().drafts).toBe(true);
  drafts.clearDraft('s1');
  pulls.setPullDraft('c1', 'a comment');
  waits();
  pulls.setPullDraft('c1', null);
  holds.useReloadHolds.setState({ count: 1 });
  waits();
  holds.useReloadHolds.setState({ count: 0 });
  download.useDownload.setState({ current: { name: 'a', received: 0, size: 1, cancelled: false } as never });
  waits();
  download.useDownload.setState({ current: null });
  restart.setPlace(['(tabs)', 'session/[id]'], '/session/s1');
  waits();
  restart.setPlace(['(tabs)'], '/');
  restart.tryRestart();
  expect(mockReload).toHaveBeenCalledTimes(1);
});

test('in the background nothing happens until the app is back', () => {
  const { restart } = start();
  restart.follow(dracula);
  AppState.currentState = 'background';
  restart.tryRestart();
  expect(mockReload).not.toHaveBeenCalled();
  expect(restart.useThemeChange.getState().waiting).toMatchObject({ said: false });
});

test('the tab open before the restart is opened again, once', () => {
  const { restart } = start();
  restart.restartInto(dracula);
  expect(restart.takeReturnTo()).toBe('/settings');
  expect(restart.takeReturnTo()).toBeNull();
});
