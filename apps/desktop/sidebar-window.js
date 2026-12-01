// sidebar-window.js — the sidebar in a window of its own. The main window's page
// opens it (window.open, public/sidebar-undock.js) and moves the sidebar's own
// elements into it: one page and one state, shown in two windows. This is the
// main process's side: it lets that one window open, places it, keeps it from
// being reloaded or navigated away, and asks the page to take the sidebar home
// before the window closes.

const FRAME_NAME = 'switchboard-sidebar';
const KIND = 'sidebar';
// The narrowest width holds the whole tab strip (style.css #sidebar-tabs).
const SIDEBAR_WINDOW_SPEC = { title: 'Sidebar', width: 380, height: 820, minWidth: 360, minHeight: 360, onTop: true };

/**
 * `savedBounds(kind, spec, place)` gives the window's last place and size and
 * its saved pin, `keepBounds(win, kind)` remembers them from then on, and
 * `saveSettings(kind, patch)` saves the pin (main.js, as for every window of
 * its own).
 */
function createSidebarWindow({
  getMainWindow, isQuitting, savedBounds, keepBounds, saveSettings, bringForward, openExternal, title, icon,
}) {
  let sidebar = null;
  // Set while this side closes the window itself.
  let closing = false;
  // Hidden along with the main window (macOS with remote access on).
  let hiddenWithMain = false;

  const live = (win) => (win && !win.isDestroyed() ? win : null);
  const fromMain = (sender) => !!sender && sender === live(getMainWindow())?.webContents;

  /** The answer to the main window's window.open, or null when it is not the sidebar's. */
  function openHandler({ url, frameName }) {
    if (frameName !== FRAME_NAME || url !== 'about:blank' || live(sidebar)) return null;
    // The first time it opens where it was: over the main window's left edge.
    const main = live(getMainWindow());
    const at = main ? main.getBounds() : null;
    const { saved, bounds } = savedBounds(KIND, SIDEBAR_WINDOW_SPEC, at && { x: at.x, y: at.y, height: at.height });
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        ...bounds,
        minWidth: SIDEBAR_WINDOW_SPEC.minWidth,
        minHeight: SIDEBAR_WINDOW_SPEC.minHeight,
        title: title(),
        icon,
        backgroundColor: '#18181f',
        alwaysOnTop: saved.onTop ?? SIDEBAR_WINDOW_SPEC.onTop,
        autoHideMenuBar: true,
      },
    };
  }

  /** The window the main window's page has just opened ('did-create-window'). */
  function adopt(win, details) {
    if (details?.frameName !== FRAME_NAME) return;
    sidebar = win;
    closing = false;
    hiddenWithMain = false;
    // No menu of its own: its Reload would empty the window.
    win.removeMenu?.();
    if (win.isAlwaysOnTop()) win.setAlwaysOnTop(true, 'floating');
    win.on('page-title-updated', (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) openExternal(url);
      return { action: 'deny' };
    });
    // A link, or a file dropped beside the drop zone, never replaces the sidebar.
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const key = String(input.key).toLowerCase();
      if (key === 'f5' || (key === 'r' && (input.meta || input.control))) event.preventDefault();
    });
    keepBounds(win, KIND);
    // The sidebar's page is the main window's: it must keep running while that one is minimised.
    live(getMainWindow())?.webContents.setBackgroundThrottling(false);
    win.on('close', (event) => {
      const main = live(getMainWindow());
      if (closing || isQuitting() || !main) return;
      event.preventDefault();
      main.webContents.send('sidebar-window-close-requested');
    });
    win.on('closed', () => {
      if (sidebar !== win) return;
      sidebar = null;
      live(getMainWindow())?.webContents.setBackgroundThrottling(true);
    });
  }

  /** Close it at once: the page has the sidebar back, or is going away. */
  function close() {
    const win = live(sidebar);
    if (!win) return false;
    closing = true;
    win.destroy();
    return true;
  }

  function focus() {
    const win = live(sidebar);
    if (!win) return false;
    bringForward(win);
    return true;
  }

  /**
   * Something picked in the sidebar shows in the main window: it comes into
   * sight, and takes the keyboard too when `takeFocus` (a session to type in).
   */
  function revealMain(takeFocus) {
    const main = live(getMainWindow());
    if (!main) return false;
    if (takeFocus || main.isMinimized() || !main.isVisible()) bringForward(main);
    else main.moveTop();
    return true;
  }

  function isOnTop() {
    return !!live(sidebar)?.isAlwaysOnTop();
  }

  function setOnTop(onTop) {
    const win = live(sidebar);
    if (!win) return false;
    const value = !!onTop;
    win.setAlwaysOnTop(value, 'floating');
    saveSettings(KIND, { onTop: value });
    return value;
  }

  /**
   * The main window went off screen or came back. Hidden (not minimised: the
   * sidebar stays usable then), it takes the sidebar's window with it.
   */
  function followMainWindow() {
    const main = live(getMainWindow());
    const win = live(sidebar);
    if (!main || !win) return;
    const hidden = !main.isVisible() && !main.isMinimized();
    if (hidden && !hiddenWithMain) {
      hiddenWithMain = true;
      win.hide();
    } else if (!hidden && hiddenWithMain) {
      hiddenWithMain = false;
      win.showInactive();
    }
  }

  const isSidebarWindow = (win) => !!win && win === live(sidebar);

  /** The handlers the main window's page calls (preload.js). */
  function register(ipcMain) {
    const only = (fn) => (event, ...args) => (fromMain(event?.sender) ? fn(...args) : false);
    ipcMain.handle('sidebar-window-close', only(close));
    ipcMain.handle('sidebar-window-focus', only(focus));
    ipcMain.handle('sidebar-window-reveal-main', only(revealMain));
    ipcMain.handle('sidebar-window-get-on-top', only(isOnTop));
    ipcMain.handle('sidebar-window-set-on-top', only(setOnTop));
  }

  return { openHandler, adopt, close, focus, revealMain, isOnTop, setOnTop, followMainWindow, isSidebarWindow, register };
}

module.exports = { createSidebarWindow, FRAME_NAME, SIDEBAR_WINDOW_SPEC };
