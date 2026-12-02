import { expect, test } from '@jest/globals';

import { launcherOf, launchIndex, launchLabel } from '../launches';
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
