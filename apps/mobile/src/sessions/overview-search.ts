// The Sessions list's search, as the desktop's Sessions tab does it
// (public/session-overview-panel.js): by title or folder name from the first
// character, and with "Search in messages" by what the messages say too, from
// 3 characters, in the first or last N of each session, or all of them.

import { useQuery } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';

import { request, useCapability, useConnection } from '@/store/connection';
import type { SearchPrefs } from './list-prefs';
import type { Session } from './model';
import { titleMatches } from './search-stop';
import { useDebounced, useLeftOut } from './useSessionSearch';
import { folderOf, type PlaceProject } from './view';

export const SEARCH_DEBOUNCE_MS = 200;
/** As the computer's message index (a trigram): shorter queries find nothing in messages. */
export const MESSAGE_SEARCH_MIN = 3;
// The most session ids the computer takes in one search-session-ids.
const MAX_IDS = 5000;

/** The sessions whose title or folder name holds the query. */
export function titleOrFolderMatches(sessions: readonly Session[], query: string, projects: readonly PlaceProject[]): Set<string> {
  const q = query.trim().toLowerCase();
  const ids = new Set<string>();
  if (!q) return ids;
  for (const session of sessions) {
    if (titleMatches(session, q) || folderOf(session, projects).label.toLowerCase().includes(q)) ids.add(session.sessionId);
  }
  return ids;
}

/**
 * The call that searches the messages. A computer without `search-sessions`
 * searches all of every session's text, with no first or last messages.
 */
export function messageSearchCall(query: string, search: SearchPrefs, windows: boolean, ids: readonly string[]): { method: string; params: unknown[] } {
  return windows
    ? { method: 'search-sessions', params: [query, { which: search.which, n: search.n }] }
    : { method: 'search-session-ids', params: [query, ids.slice(0, MAX_IDS)] };
}

/** The query, what it finds among `sessions` (null without one), and what was left out of it. */
export function useOverviewSearch({ sessions, projects, search }: { sessions: readonly Session[]; projects: readonly PlaceProject[]; search: SearchPrefs }) {
  const online = useConnection((s) => s.status.state === 'online');
  const windows = useCapability('search-sessions');
  const [query, setQuery] = useState('');
  const asked = useDebounced(query.trim(), SEARCH_DEBOUNCE_MS);
  const searching = asked.length > 0;
  const inMessages = search.inMessages && asked.length >= MESSAGE_SEARCH_MIN;
  const ids = useMemo(() => sessions.map((s) => s.sessionId), [sessions]);
  const hits = useQuery({
    queryKey: ['search', 'overview', asked, windows, windows ? search.which : 'all', windows ? search.n : 0, ids.length],
    queryFn: () => {
      const call = messageSearchCall(asked, search, windows, ids);
      return request<string[]>(call.method, call.params);
    },
    enabled: online && inMessages && ids.length > 0,
  });
  const matchIds = useMemo(() => {
    if (!searching) return null;
    const found = titleOrFolderMatches(sessions, asked, projects);
    if (inMessages) for (const id of hits.data || []) found.add(id);
    return found;
  }, [searching, sessions, asked, projects, inMessages, hits.data]);

  const { current, leaveOut, restore, queryChanged } = useLeftOut(asked);
  const changeQuery = useCallback((text: string) => {
    setQuery(text);
    queryChanged(text);
  }, [queryChanged]);
  const leaveOutSession = useCallback((sessionId: string) => leaveOut({ sessionId }), [leaveOut]);

  return {
    query, setQuery: changeQuery, search: asked, searching, matchIds,
    excluded: current.sessions, leaveOut: leaveOutSession, restore,
    /** False while the computer is still searching the messages: more matches may come. */
    settled: !inMessages || hits.isFetched,
    /** Whether the computer can search the first or last messages alone. */
    windows,
  };
}
