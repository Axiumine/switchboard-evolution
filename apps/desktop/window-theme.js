// What the app theme (global setting `appTheme`, public/app-themes.js) means to
// the main process: the colour a window shows before its page is painted, and
// whether the operating system's own parts (title bar, menus, native dialogs,
// a web page's prefers-color-scheme) are drawn dark or light. The pages theme
// themselves (public/app-theme.js). With the app's own look nothing differs
// from a build without themes.
const AppThemes = require('./public/app-themes');

// Electron's own background of a window that is given none.
const ELECTRON_BACKGROUND = '#ffffff';

/** The background of a window with this theme; `fallback` with the app's own look. */
function windowBackground(themeId, fallback) {
  const theme = AppThemes.getAppTheme(themeId);
  return theme ? AppThemes.regionColors(theme).background : fallback;
}

/** nativeTheme.themeSource for this theme: 'system', Electron's own, with the app's own look. */
function themeSource(themeId) {
  const theme = AppThemes.getAppTheme(themeId);
  if (!theme) return 'system';
  return AppThemes.isLight(theme) ? 'light' : 'dark';
}

function createWindowTheme({ getSetting, nativeTheme }) {
  const current = () => (getSetting('global') || {}).appTheme;
  const windows = new Map(); // window → its background with the app's own look (undefined: Electron's)

  return {
    /** The options of a window about to be made; `fallback` is its background with the app's own look. */
    options(fallback) {
      const backgroundColor = windowBackground(current(), fallback);
      return backgroundColor ? { backgroundColor } : {};
    },
    /** Keep a window made with options(fallback) in the theme while it is open. */
    track(window, fallback) {
      windows.set(window, fallback);
      window.on('closed', () => windows.delete(window));
    },
    /** Bring the system's parts and every open window in line with the saved theme: at start and after a change. */
    apply() {
      const source = themeSource(current());
      if (nativeTheme.themeSource !== source) nativeTheme.themeSource = source;
      for (const [window, fallback] of windows) {
        if (!window.isDestroyed()) window.setBackgroundColor(windowBackground(current(), fallback) || ELECTRON_BACKGROUND);
      }
    },
  };
}

module.exports = { createWindowTheme, windowBackground, themeSource };
