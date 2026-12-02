import { DEFAULT_LOOK, lookKey, lookOf, type Look } from './look';
import type { SavedTheme } from './saved';

// The rules of following the computer's app theme: which look the app should
// have, and when it may restart to show it.

/** What the app knows of the computer. */
export type Computer = {
  /** The saved computers have been read. */
  loaded: boolean;
  paired: boolean;
  online: boolean;
  /** It answers get-global-settings. */
  supported: boolean;
  /** The values it answered, once read. */
  values: { appTheme?: unknown } | undefined;
};

/** The look the app should have; null while that cannot be known (the one it has stays). */
export function wantedLook({ loaded, paired, online, supported, values }: Computer): Look | null {
  if (!loaded) return null;
  if (!paired) return DEFAULT_LOOK;
  if (!online) return null;
  if (!supported) return DEFAULT_LOOK;
  return values ? lookOf(values.appTheme) : null;
}

export type Step = {
  /** What the saved file must hold now; null: it already does. */
  save: SavedTheme | null;
  /** 'none': the app looks so. 'restart': once that loses nothing. 'ask': only when asked to. */
  action: 'none' | 'restart' | 'ask';
};

/**
 * What to do about `wanted`, while the app shows `shown` and the phone holds
 * `saved`. A look the app already restarted for and still does not show is
 * never restarted for again by itself: no restart loop.
 */
export function followStep(wanted: Look, shown: Look, saved: SavedTheme): Step {
  const { restartedFor, ...rest } = saved;
  const next: SavedTheme = { ...rest, theme: wanted.theme };
  const key = lookKey(wanted);
  const showing = key === lookKey(shown);
  const tried = !showing && restartedFor === key;
  if (tried) next.restartedFor = key;
  const same = next.theme === saved.theme && next.restartedFor === saved.restartedFor;
  return { save: same ? null : next, action: showing ? 'none' : tried ? 'ask' : 'restart' };
}

/** What the app is in the middle of. */
export type Activity = {
  /** The screens of the root navigator, the front one last. */
  routes: readonly string[];
  /** The app is on screen. */
  active: boolean;
  /** The keyboard is up or a field has the focus. */
  typing: boolean;
  /** Editors with unsaved text, and windows of their own (useReloadHold). */
  holds: number;
  /** Text or attachments written and not sent. */
  drafts: boolean;
  /** A file on its way to or from the computer. */
  transferring: boolean;
};

/** Whether a restart would lose or break something. */
export const wouldLose = (activity: Activity): boolean => activity.drafts || activity.transferring || activity.holds > 0;

/** Whether no screen is open over the tabs (or over pairing): a restart comes back to the same place. */
export const atStart = (routes: readonly string[]): boolean => routes.length === 1 && (routes[0] === '(tabs)' || routes[0] === 'pair');

/** Whether the app may restart by itself now. */
export const mayRestart = (activity: Activity): boolean =>
  activity.active && !activity.typing && !wouldLose(activity) && atStart(activity.routes);

type NavigationState = { routes?: readonly { name: string; state?: unknown }[] } | undefined;

/** The root navigator's screens, from expo-router's root state (which may wrap it in a slot of its own). */
export function rootRouteNames(state: unknown): string[] {
  const routes = (state as NavigationState)?.routes ?? [];
  if (routes.length === 1 && routes[0].name === '__root') return rootRouteNames(routes[0].state);
  return routes.map((route) => route.name);
}
