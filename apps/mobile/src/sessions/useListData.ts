// What the Sessions list is made from, read from the computer: every session
// (the archived ones too when they may show), the projects that file them, the
// live states and marks, and the settings of "+ N older".

import { useQuery } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

import { useProjectTree } from '@/projects/queries';
import { useGlobalSettings } from '@/settings/queries';
import { request, useConnection } from '@/store/connection';
import { launchIndex } from './launches';
import type { Folder, Session } from './model';
import { DEFAULT_MAX_AGE_DAYS, DEFAULT_VISIBLE_COUNT, type PlaceProject, type SessionFacts } from './view';

const NO_FOLDERS: Folder[] = [];

export type ListData = {
  /** Every session known, once. */
  sessions: Session[];
  facts: SessionFacts;
  /** The CLIs switched on, once the computer has said. */
  clis: string[] | null;
  visibleCount: number;
  maxAgeDays: number;
  /** The first reads are back: the list is what it will be. */
  ready: boolean;
  /** The archived sessions are among `sessions`. */
  withArchived: boolean;
  loading: boolean;
  refetch: () => Promise<unknown>;
};

/** `archived`: the list may show archived sessions (they are asked for, or searched). */
export function useListData(archived: boolean): ListData {
  const online = useConnection((s) => s.status.state === 'online');
  const live = useConnection((s) => s.live);
  const notices = useConnection((s) => s.notices);
  const diffs = useConnection((s) => s.diffs);

  const current = useQuery({ queryKey: ['projects'], queryFn: () => request<Folder[]>('get-projects', [false]), enabled: online });
  // An open session the usual list does not hold (archived while it runs) is listed all the same, as on the desktop.
  const unlisted = useMemo(() => {
    if (!current.data) return false;
    const listed = new Set(current.data.flatMap((f) => f.sessions.map((s) => s.sessionId)));
    return Object.entries(live).some(([id, state]) => !state.exited && !listed.has(id));
  }, [current.data, live]);
  const wantsAll = archived || unlisted;
  const all = useQuery({ queryKey: ['projects', 'all'], queryFn: () => request<Folder[]>('get-projects', [true]), enabled: online && wantsAll });
  const folders = (wantsAll ? all.data : undefined) ?? current.data ?? NO_FOLDERS;

  const sessions = useMemo(() => folders.flatMap((f) => f.sessions), [folders]);
  const tree = useProjectTree();
  const projects = useMemo<PlaceProject[]>(
    () => (tree.data?.projects || []).map(({ id, name, root }) => ({ id, name, root })),
    [tree.data],
  );
  const launches = useMemo(() => launchIndex(folders), [folders]);
  // A change to review waits for you as much as a question does.
  const reviewing = useMemo(() => new Set(Object.values(diffs).map((d) => d.sessionId)), [diffs]);
  const facts = useMemo<SessionFacts>(() => ({ live, notices, reviewing, projects, launches }), [live, notices, reviewing, projects, launches]);

  const harnesses = useQuery({ queryKey: ['harnesses'], queryFn: () => request<{ id: string; enabled: boolean }[]>('get-harnesses'), enabled: online });
  const clis = useMemo(() => (harnesses.data ? harnesses.data.filter((h) => h.enabled).map((h) => h.id) : null), [harnesses.data]);
  const settings = useGlobalSettings();

  const { refetch: refetchCurrent } = current;
  const { refetch: refetchAll } = all;
  const { refetch: refetchTree } = tree;
  const refetch = useCallback(
    () => Promise.all([refetchCurrent(), wantsAll ? refetchAll() : null, refetchTree()]),
    [wantsAll, refetchCurrent, refetchAll, refetchTree],
  );

  return {
    sessions,
    facts,
    clis,
    visibleCount: settings.data?.values.visibleSessionCount ?? DEFAULT_VISIBLE_COUNT,
    maxAgeDays: settings.data?.values.sessionMaxAgeDays ?? DEFAULT_MAX_AGE_DAYS,
    ready: !current.isPending && !tree.isPending,
    withArchived: wantsAll && !!all.data,
    loading: current.isLoading,
    refetch,
  };
}
