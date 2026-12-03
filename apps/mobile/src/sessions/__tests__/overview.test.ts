import { describe, expect, test } from '@jest/globals';

import { groupHasActions, groupSize, newSessionParams, sessionsToArchive } from '../group-actions';
import type { Session } from '../model';
import { messageSearchCall, titleOrFolderMatches } from '../overview-search';
import { EMPTY_RETRY_MS, keepPreviews, previewsToAsk, previewText, type PreviewCache } from '../previews';
import type { ListGroup } from '../view';

const WEB = '/w/web';
const session = (sessionId: string, over: Partial<Session> = {}): Session => ({ sessionId, projectPath: WEB, ...over });

describe('search', () => {
  const sessions = [session('a', { name: 'Fix the cart' }), session('b', { summary: 'Docs', projectPath: '/w/cart-api' }), session('c', { aiTitle: 'Tidy' })];

  test('by title or folder name, from the first character', () => {
    expect([...titleOrFolderMatches(sessions, 'cart', [])]).toEqual(['a', 'b']);
    expect([...titleOrFolderMatches(sessions, ' TI ', [])]).toEqual(['c']);
    // A folder reads as its project.
    expect([...titleOrFolderMatches(sessions, 'shop', [{ id: 'p', name: 'Shop', root: WEB }])]).toEqual(['a', 'c']);
    expect(titleOrFolderMatches(sessions, '  ', []).size).toBe(0);
  });

  test('in messages: the first or last ones where the computer offers it, all of them where it does not', () => {
    const search = { inMessages: true, which: 'last' as const, n: 3 };
    expect(messageSearchCall('cart', search, true, ['a'])).toEqual({ method: 'search-sessions', params: ['cart', { which: 'last', n: 3 }] });
    expect(messageSearchCall('cart', search, false, ['a'])).toEqual({ method: 'search-session-ids', params: ['cart', ['a']] });
    expect((messageSearchCall('cart', search, false, Array(6000).fill('a')).params[1] as string[])).toHaveLength(5000);
  });
});

describe('previews of closed sessions', () => {
  const a = session('a', { modified: '2026-11-01T10:00:00Z' });
  const empty: PreviewCache = new Map();

  test('each is asked once, and again when the session changed', () => {
    expect(previewsToAsk(empty, [a], new Set(), 0)).toEqual([{ id: 'a', modified: a.modified }]);
    expect(previewsToAsk(empty, [a], new Set(['a']), 0)).toEqual([]);
    const kept = keepPreviews(empty, previewsToAsk(empty, [a], new Set(), 0), { a: 'Done.' }, 0);
    expect(previewText(kept, a)).toBe('Done.');
    expect(previewsToAsk(kept, [a], new Set(), EMPTY_RETRY_MS * 5)).toEqual([]);
    const changed = { ...a, modified: '2026-11-01T11:00:00Z' };
    expect(previewText(kept, changed)).toBeNull();
    expect(previewsToAsk(kept, [changed], new Set(), 0)).toHaveLength(1);
  });

  test('an empty answer, or none, is asked again after a while', () => {
    for (const answer of [{ a: '' }, {}, null]) {
      const kept = keepPreviews(empty, [{ id: 'a', modified: a.modified! }], answer, 1000);
      expect(previewText(kept, a)).toBeNull();
      expect(previewsToAsk(kept, [a], new Set(), 2000)).toEqual([]);
      expect(previewsToAsk(kept, [a], new Set(), 1000 + EMPTY_RETRY_MS)).toHaveLength(1);
    }
  });
});

describe('a group\'s + and menu', () => {
  const group = (over: Partial<ListGroup>, projectId?: string): ListGroup => ({
    key: 'k', label: 'L', kind: 'folder', older: [],
    cards: [{ id: 'a', session: session('a', { projectId }), state: 'stopped', sortTime: 0, pinned: false, running: false, placeLabel: '', live: false, earlier: [] }],
    ...over,
  });

  test('folder and project groups only', () => {
    expect(groupHasActions(group({ path: WEB }))).toBe(true);
    expect(groupHasActions(group({ path: '' }))).toBe(false);
    expect(groupHasActions(group({ kind: 'project', projectId: 'p1' }))).toBe(true);
    expect(groupHasActions(group({ kind: 'other' }))).toBe(false);
    expect(newSessionParams(group({ kind: 'none' }))).toBeNull();
    expect(groupSize(group({ older: group({}).cards }))).toBe(2);
  });

  test('the new session starts in the group\'s project, folder or worktree', () => {
    expect(newSessionParams(group({ kind: 'project', projectId: 'p1' }))).toEqual({ target: 'p:p1' });
    expect(newSessionParams(group({ path: WEB }))).toEqual({ folder: WEB });
    const tree = `${WEB}/.claude/worktrees/fix`;
    expect(newSessionParams(group({ path: tree }, 'p1'))).toEqual({ worktree: tree, projectId: 'p1' });
    expect(newSessionParams(group({ path: tree }))).toEqual({ worktree: tree });
  });

  test('"Archive all sessions…" takes the folder\'s own, not the archived ones nor terminals', () => {
    const sessions = [session('a'), session('b', { archived: 1 }), session('c', { type: 'terminal' }), session('d', { projectPath: '/w/other' })];
    expect(sessionsToArchive(sessions, WEB).map((s) => s.sessionId)).toEqual(['a']);
  });
});
