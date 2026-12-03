import { beforeEach, describe, expect, test } from '@jest/globals';

import { defaults } from '@/shared/vendor/session-view-model';
import { loadPrefs } from '@/store/prefs';
import { loadViewPrefs, migratedViewPrefs, patchViewPrefs, PREFS_KEYS, useViewPrefs, viewPrefsFrom } from '../list-prefs';

const SEARCH = { inMessages: false, which: 'first' as const, n: 1 };
const fresh = () => ({ ...defaults(), group: { by: 'none' as const, collapsed: [] }, search: SEARCH });

beforeEach(() => useViewPrefs.setState({ all: viewPrefsFrom(undefined), project: viewPrefsFrom(undefined) }));

describe('what is saved', () => {
  test('nothing saved is the desktop defaults: open sessions only, by recent activity, not grouped', () => {
    expect(viewPrefsFrom(undefined)).toEqual(fresh());
    expect(viewPrefsFrom(undefined)).toMatchObject({ includeClosed: false, showArchived: false, sort: { by: 'activity', dir: 'desc' } });
    expect(PREFS_KEYS).toEqual({ all: 'overview.prefs.v1', project: 'overview.prefs.project.v1' });
  });

  test('saved choices come back, and what is unknown falls back to its default', () => {
    const saved = {
      includeClosed: true, showArchived: true,
      filters: { status: 'attention', pinned: 'unpinned', clis: ['codex', 'terminal'], period: '7d', place: { kind: 'folder', path: '/w/alpha' } },
      sort: { by: 'name', dir: 'asc' },
      group: { by: 'cli', collapsed: ['codex'] },
      search: { inMessages: true, which: 'last', n: 4 },
    };
    expect(viewPrefsFrom(saved)).toEqual(saved);
    expect(viewPrefsFrom({ filters: { status: 'today', clis: 'x' }, sort: { by: 'size' }, group: { by: 3, collapsed: [1, 'a'] }, search: { which: 'middle', n: 'x' } }))
      .toEqual({ ...fresh(), group: { by: 'none', collapsed: ['a'] } });
  });

  test('the number of searched messages stays within 1 to 20', () => {
    expect(viewPrefsFrom({ search: { n: 0 } }).search.n).toBe(1);
    expect(viewPrefsFrom({ search: { n: 99 } }).search.n).toBe(20);
    expect(viewPrefsFrom({ search: { n: 2.6 } }).search.n).toBe(3);
  });
});

describe('the choices of the old list', () => {
  test('each one is carried over under its name in the shared model', () => {
    expect(migratedViewPrefs({ status: 'needsInput', pinned: 'notPinned', order: 'runningPinned', groupByFolders: true })).toEqual({
      ...fresh(),
      filters: { ...defaults().filters, status: 'attention', pinned: 'unpinned' },
      sort: { by: 'priority', dir: 'desc' },
      group: { by: 'folder', collapsed: [] },
    });
    expect(migratedViewPrefs({ status: 'notRunning', pinned: 'pinned', order: 'recent', groupByFolders: false }))
      .toMatchObject({ filters: { status: 'stopped', pinned: 'pinned' }, sort: { by: 'activity' }, group: { by: 'none' } });
    expect(migratedViewPrefs({ status: 'running' })).toMatchObject({ filters: { status: 'running' } });
  });

  test('a value the old list never had falls back to the default', () => {
    expect(migratedViewPrefs({ status: 'today', pinned: 3, order: 'toString', groupByFolders: 'yes' })).toEqual(fresh());
    expect(migratedViewPrefs(null)).toEqual(fresh());
    expect(migratedViewPrefs('running')).toEqual(fresh());
  });

  test('the Sessions tab reads them until it has saved choices of its own; a project never does', () => {
    const old = { sessionList: { status: 'running', order: 'runningPinned', groupByFolders: true } };
    expect(loadViewPrefs(old, 'all')).toMatchObject({ filters: { status: 'running' }, sort: { by: 'priority' }, group: { by: 'folder' } });
    expect(loadViewPrefs(old, 'project')).toEqual(fresh());
    const both = { ...old, [PREFS_KEYS.all]: { sort: { by: 'name' } } };
    expect(loadViewPrefs(both, 'all')).toMatchObject({ filters: { status: 'all' }, sort: { by: 'name' }, group: { by: 'none' } });
  });

  test('a project has no project to filter or group by, whatever was saved', () => {
    const saved = { [PREFS_KEYS.project]: { filters: { place: { kind: 'project', id: 'p1' } }, group: { by: 'project' } } };
    expect(loadViewPrefs(saved, 'project')).toMatchObject({ filters: { place: null }, group: { by: 'none' } });
  });
});

describe('changing a choice', () => {
  test('a patch keeps what it does not name', () => {
    const base = viewPrefsFrom({ filters: { status: 'running' }, group: { by: 'folder', collapsed: ['/w/alpha'] }, search: { inMessages: true } });
    const next = patchViewPrefs(base, { filters: { pinned: 'pinned' }, group: { by: 'cli' }, search: { n: 5 } }, 'all');
    expect(next.filters).toMatchObject({ status: 'running', pinned: 'pinned' });
    expect(next.group).toEqual({ by: 'cli', collapsed: ['/w/alpha'] });
    expect(next.search).toEqual({ inMessages: true, which: 'first', n: 5 });
  });

  test('the Sessions tab and a project keep their own, each saved under its key', () => {
    useViewPrefs.getState().change('all', { includeClosed: true, group: { by: 'project' } });
    useViewPrefs.getState().change('project', { sort: { dir: 'asc' }, group: { by: 'project' } });
    expect(useViewPrefs.getState().all).toMatchObject({ includeClosed: true, group: { by: 'project' }, sort: { dir: 'desc' } });
    expect(useViewPrefs.getState().project).toMatchObject({ includeClosed: false, group: { by: 'none' }, sort: { dir: 'asc' } });
    expect(loadPrefs()[PREFS_KEYS.all]).toEqual(useViewPrefs.getState().all);
    expect(loadPrefs()[PREFS_KEYS.project]).toEqual(useViewPrefs.getState().project);
  });
});
