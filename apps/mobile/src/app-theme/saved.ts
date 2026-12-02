import { File, Paths } from 'expo-file-system';

// What the phone keeps of the app theme, in a small file of its own: it is read as
// the app starts, before any colour is used (active.ts), and written at once, so
// that a restart finds it.

const NAME = 'app-theme.json';

export type SavedTheme = {
  /** The theme to start with: 'switchboard' (the app's own look) or an id of app-themes.js. */
  theme: string;
  /** The look the app last restarted for, until it shows: it never restarts for it by itself twice. */
  restartedFor?: string;
  /** The tab to open again after that restart. */
  returnTo?: string;
  /** The root view's background was set for a theme, to be reset with the default one. */
  painted?: boolean;
};

const NOTHING: SavedTheme = { theme: 'switchboard' };

/** A saved file's text; the default theme for anything else. */
export function parseSaved(text: string): SavedTheme {
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || typeof value.theme !== 'string') return { ...NOTHING };
    const saved: SavedTheme = { theme: value.theme };
    if (typeof value.restartedFor === 'string') saved.restartedFor = value.restartedFor;
    if (typeof value.returnTo === 'string') saved.returnTo = value.returnTo;
    if (value.painted === true) saved.painted = true;
    return saved;
  } catch {
    return { ...NOTHING };
  }
}

export function readSaved(): SavedTheme {
  try {
    const file = new File(Paths.document, NAME);
    return file.exists ? parseSaved(file.textSync()) : { ...NOTHING };
  } catch {
    return { ...NOTHING };
  }
}

/** Whether `saved` is now what the file holds. */
export function writeSaved(saved: SavedTheme): boolean {
  try {
    const file = new File(Paths.document, NAME);
    if (!file.exists) file.create();
    const text = JSON.stringify(saved);
    file.writeSync(text);
    return file.textSync() === text;
  } catch {
    return false;
  }
}
