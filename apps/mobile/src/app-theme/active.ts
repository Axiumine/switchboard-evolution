import {
  createRecolor,
  editorPalette,
  getAppTheme,
  regionColors,
  terminalPalette,
} from '@/shared/vendor/app-themes';
import { lookOf } from './look';
import { readSaved } from './saved';

// The theme this run of the app shows: read from the phone as the app starts, and
// the same until it restarts (ThemeSync follows the computer's). With the default
// theme there is none: every colour stays as written and the palettes are null.

const saved = readSaved();
export const appliedLook = lookOf(saved.theme);
export const appTheme = getAppTheme(appliedLook.theme);

const recolor = createRecolor(appTheme);

/** VS Code's regions (header, tab bar, inputs, buttons …). */
export const regions = regionColors(appTheme);
/** The code editor's colours and the highlighted code's. */
export const editorLook = editorPalette(appTheme);
/** The terminal's colours. */
export const terminalLook = terminalPalette(appTheme);

/**
 * One literal colour of the app in the theme's terms. babel/paint-colors.js puts
 * every colour written in src through here.
 */
export function paint(value: string, property?: string): string {
  return recolor.color(value, property);
}
