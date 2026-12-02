import { appTheme, paint, regions } from '@/app-theme/active';
import { chromeOf, statusBarStyleOf } from '@/app-theme/chrome';
import { isLight, readableOn } from '@/shared/vendor/app-themes';

// Switchboard's desktop palette, so the phone reads as the same app, in the terms
// of the app theme (paint gives it back as written with the default one). A colour
// written elsewhere in src is themed too, as the app is built (babel/paint-colors.js).

const background = paint('#111118');
const running = paint('#4caf8f');
const danger = paint('#e06c75');

export const colors = {
  background,
  surface: paint('#1a1a24'),
  raised: paint('#1e1e2e'),
  border: paint('rgba(255,255,255,0.08)', 'borderColor'),
  text: paint('#d0d0e0'),
  textDim: paint('#9090a8'),
  textFaint: paint('#666677'),
  accent: paint('#8088ff'),
  attention: paint('#e0a050'),
  running,
  unread: paint('#4fc3f7'),
  danger,
  /** Text and icons on a solid fill of `running` or `danger`; on a button, chrome.button.text. */
  onRunning: appTheme ? readableOn(running, background) : '#fff',
  onDanger: appTheme ? readableOn(danger, background) : '#fff',
};

/** The regions VS Code paints on their own: headers, tab bars, inputs, buttons, lists. */
export const chrome = chromeOf(regions, colors);

export const statusBarStyle = statusBarStyleOf(chrome.header.background);

/** What the system's own pieces (dialogs, the keyboard) are asked to look like. */
export const colorScheme: 'light' | 'dark' = isLight(appTheme) ? 'light' : 'dark';

/** Colours no theme changes: over a picture, in the image viewer, behind a web page, in the app's own terminal. */
export const fixed = {
  white: '#fff',
  page: '#ffffff',
  viewer: 'rgba(0,0,0,0.95)',
  viewerText: '#d0d0e0',
  viewerTextDim: '#9090a8',
  scrim: 'rgba(0,0,0,0.75)',
  scrimBorder: 'rgba(255,255,255,0.25)',
  terminal: '#111118',
};

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 };
