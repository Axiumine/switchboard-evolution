// What the Sessions list is set to, kept between runs (src/store/prefs.ts) in
// the desktop's shape and under its keys: one set for the Sessions tab, one for
// the cards of any project's Sessions tab. The choices phones saved before the
// two apps shared their model (`sessionList`) are carried over.

import { create } from 'zustand';

import { normalizeView, scopeView, type GroupBy, type SessionFilters, type SessionView } from '@/shared/vendor/session-view-model';
import { loadPrefs, savePrefs, type Prefs } from '@/store/prefs';

/** "Search in messages": the first or last `n` messages of each session, or all of them. */
export type SearchPrefs = { inMessages: boolean; which: 'first' | 'last' | 'all'; n: number };

export type ViewPrefs = Omit<SessionView, 'group'> & {
  /** `collapsed` holds the keys of the groups folded away. */
  group: { by: GroupBy; collapsed: string[] };
  search: SearchPrefs;
};

/** The Sessions tab, or the cards of a project. */
export type ViewScope = 'all' | 'project';

export type ViewPatch = {
  includeClosed?: boolean;
  showArchived?: boolean;
  filters?: Partial<SessionFilters>;
  sort?: Partial<SessionView['sort']>;
  group?: Partial<ViewPrefs['group']>;
  search?: Partial<SearchPrefs>;
};

export const PREFS_KEYS: Record<ViewScope, string> = { all: 'overview.prefs.v1', project: 'overview.prefs.project.v1' };
export const SEARCH_N_MIN = 1;
export const SEARCH_N_MAX = 20;

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Saved choices of any age or shape as ones the list can use: what is unknown goes back to the default. */
export function viewPrefsFrom(saved: unknown): ViewPrefs {
  const r = isObject(saved) ? saved : {};
  const group = isObject(r.group) ? r.group : {};
  const search = isObject(r.search) ? r.search : {};
  const view = normalizeView(r);
  const n = typeof search.n === 'number' && Number.isFinite(search.n)
    ? Math.min(SEARCH_N_MAX, Math.max(SEARCH_N_MIN, Math.round(search.n))) : SEARCH_N_MIN;
  return {
    ...view,
    group: { by: view.group.by, collapsed: Array.isArray(group.collapsed) ? group.collapsed.filter((k): k is string => typeof k === 'string') : [] },
    search: {
      inMessages: search.inMessages === true,
      which: search.which === 'last' || search.which === 'all' ? search.which : 'first',
      n,
    },
  };
}

/** A project's choices lose a project filter or grouping: there is only the one project there. */
const scoped = (prefs: ViewPrefs, scope: ViewScope): ViewPrefs => scopeView(prefs, { inProject: scope === 'project' });

// The choices of the phone's old combos and checkbox, as the model calls them.
const OLD_STATUS: Record<string, string> = { all: 'all', running: 'running', needsInput: 'attention', notRunning: 'stopped' };
const OLD_PINNED: Record<string, string> = { all: 'all', pinned: 'pinned', notPinned: 'unpinned' };
const OLD_ORDER: Record<string, string> = { recent: 'activity', runningPinned: 'priority' };

const renamed = (names: Record<string, string>, value: unknown): string | undefined =>
  typeof value === 'string' && Object.hasOwn(names, value) ? names[value] : undefined;

/** The phone's old `sessionList` ({ status, pinned, order, groupByFolders }) as view prefs. */
export function migratedViewPrefs(old: unknown): ViewPrefs {
  const s = isObject(old) ? old : {};
  return viewPrefsFrom({
    filters: { status: renamed(OLD_STATUS, s.status), pinned: renamed(OLD_PINNED, s.pinned) },
    sort: { by: renamed(OLD_ORDER, s.order) },
    group: { by: s.groupByFolders === true ? 'folder' : 'none' },
  });
}

/** The choices of `scope` from the phone's saved prefs; the Sessions tab carries over the old ones until it saves its own. */
export function loadViewPrefs(prefs: Prefs, scope: ViewScope): ViewPrefs {
  const saved = prefs[PREFS_KEYS[scope]];
  if (saved !== undefined) return scoped(viewPrefsFrom(saved), scope);
  if (scope === 'all' && prefs.sessionList !== undefined) return migratedViewPrefs(prefs.sessionList);
  return viewPrefsFrom(undefined);
}

/** `prefs` with a patch over them, one level deep, checked again. */
export function patchViewPrefs(prefs: ViewPrefs, patch: ViewPatch, scope: ViewScope): ViewPrefs {
  return scoped(viewPrefsFrom({
    ...prefs,
    ...patch,
    filters: { ...prefs.filters, ...patch.filters },
    sort: { ...prefs.sort, ...patch.sort },
    group: { ...prefs.group, ...patch.group },
    search: { ...prefs.search, ...patch.search },
  }), scope);
}

type Store = Record<ViewScope, ViewPrefs> & {
  change(scope: ViewScope, patch: ViewPatch): void;
};

export const useViewPrefs = create<Store>((set, get) => ({
  all: loadViewPrefs(loadPrefs(), 'all'),
  project: loadViewPrefs(loadPrefs(), 'project'),
  change: (scope, patch) => {
    const next = patchViewPrefs(get()[scope], patch, scope);
    set(scope === 'all' ? { all: next } : { project: next });
    savePrefs({ [PREFS_KEYS[scope]]: next });
  },
}));
