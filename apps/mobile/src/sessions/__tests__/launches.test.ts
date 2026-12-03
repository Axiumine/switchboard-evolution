import { expect, test } from '@jest/globals';

import { launchChip, launcherOf, launchGroupOf, launchIndex, launchLabel } from '../launches';
import type { Folder } from '../model';

const APP = '/Users/demo/app';
const API = '/Users/demo/api';

// A lead that started two sessions, one of them in another folder; and one of nobody's.
const folders: Folder[] = [
  { folder: 'a', projectPath: APP, sessions: [
    { sessionId: 'p', projectPath: APP, name: 'Fix parser', squadName: 'lead' },
    { sessionId: 'c1', projectPath: APP, summary: 'Write the tests', launchedBy: 'p', squadName: 'tester' },
    { sessionId: 'alone', projectPath: APP, summary: 'Something else', launchedBy: null, squadName: null },
  ] },
  { folder: 'b', projectPath: API, sessions: [
    { sessionId: 'c2', projectPath: API, aiTitle: 'Review', launchedBy: 'p' },
    { sessionId: 'orphan', projectPath: API, summary: 'Left', launchedBy: 'gone', squadName: 'docs' },
  ] },
];

const byId = launchIndex(folders);
const session = (id: string) => byId.get(id)!;

test('the index has every session of every folder, by its id', () => {
  expect([...byId.keys()]).toEqual(['p', 'c1', 'alone', 'c2', 'orphan']);
  expect(launchIndex([]).size).toBe(0);
});

test('a launched session is labelled with its launcher\'s title, and its own name in the squad', () => {
  expect(launchLabel(session('c1'), byId)).toBe('↳ Fix parser · tester');
  expect(launchLabel(session('c2'), byId)).toBe('↳ Fix parser');
  // Without its launcher in the list, or without a launcher: nothing.
  expect(launchLabel(session('orphan'), byId)).toBeNull();
  expect(launchLabel(session('alone'), byId)).toBeNull();
  expect(launchLabel(session('p'), byId)).toBeNull();
  expect(launchLabel({ sessionId: 'x', projectPath: APP, launchedBy: 'x' }, new Map([['x', { sessionId: 'x', projectPath: APP }]]))).toBeNull();
});

test('the launcher a session\'s header links to', () => {
  expect(launcherOf(session('c2'), byId)?.sessionId).toBe('p');
  expect(launcherOf(session('orphan'), byId)).toBeNull();
  expect(launcherOf(session('p'), byId)).toBeNull();
});

test('the Sessions list\'s chip: who started it, or how many it started', () => {
  expect(launchChip(session('c1'), byId)).toBe('↳ Fix parser · tester');
  expect(launchChip(session('p'), byId)).toBe('⇢ 2');
  expect(launchChip(session('alone'), byId)).toBeNull();
  expect(launchChip(session('orphan'), byId)).toBeNull();
});

test('the group under "Launched by"', () => {
  expect(launchGroupOf(session('p'), byId)).toEqual({ key: 'p', label: 'Fix parser and the sessions it started' });
  expect(launchGroupOf(session('c2'), byId)).toEqual({ key: 'p', label: 'Fix parser and the sessions it started' });
  expect(launchGroupOf(session('orphan'), byId)).toEqual({ key: 'none', label: 'Not started by a session', last: true });
  const nested = launchIndex([{ folder: 'a', projectPath: APP, sessions: [
    { sessionId: 'top', projectPath: APP, name: 'Top' },
    { sessionId: 'mid', projectPath: APP, name: 'A title far too long to fit on a chip or in the name of a group', launchedBy: 'top' },
    { sessionId: 'leaf', projectPath: APP, name: 'Leaf', launchedBy: 'mid' },
  ] }]);
  expect(launchGroupOf(nested.get('leaf')!, nested)).toEqual({ key: 'mid', label: 'Started by A title far too long to fit on a chip o…' });
});
