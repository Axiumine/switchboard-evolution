// --- Detach the sidebar into a window of its own, and put it back ---
// The button beside "Hide sidebar" moves the sidebar into a floating window
// (main process: sidebar-window.js); there the same button, or closing the
// window, brings it back. Its elements move as they are, so the lists, their
// scroll and every handler stay: sidebar-bridge.js lets the page work across
// the two windows. The main window keeps a thin rail in the sidebar's place.
// A sidebar left detached opens detached again at the next start.
// Uses ICONS (icons.js) and sidebarBridge (sidebar-bridge.js).

(() => {
  if (!sidebarBridge) return;
  const FRAME_NAME = 'switchboard-sidebar'; // sidebar-window.js
  const DETACHED_KEY = 'sidebarDetached';
  const STYLE_WAIT_MS = 3000;
  const sidebar = document.getElementById('sidebar');
  const handle = document.getElementById('sidebar-resize-handle');
  const collapseButton = document.getElementById('sidebar-collapse-btn');
  if (!sidebar || !handle || !collapseButton) return;

  function button(id, className, icon, label) {
    const element = document.createElement('button');
    element.type = 'button';
    element.id = id;
    if (className) element.className = className;
    element.innerHTML = icon;
    setLabel(element, label);
    return element;
  }

  function setLabel(element, label) {
    element.title = label;
    element.setAttribute('aria-label', label);
  }

  // In the tab strip: detach or attach, and (detached) keep on top.
  const toggle = button('sidebar-detach-btn', 'sidebar-window-btn', ICONS.popOut(16), 'Detach sidebar into its own window');
  const pin = button('sidebar-pin-btn', 'sidebar-window-btn', ICONS.pin(15), 'Keep above other windows');
  collapseButton.before(pin, toggle);

  // In the main window, in the sidebar's place while it is away.
  const rail = document.createElement('div');
  rail.id = 'sidebar-dock-rail';
  const attachButton = button('sidebar-attach-btn', 'sidebar-window-btn', ICONS.popIn(18), 'Attach the sidebar to this window');
  const showButton = button('sidebar-show-btn', 'sidebar-window-btn', ICONS.popOut(16), 'Show the sidebar window');
  rail.append(attachButton, showButton);
  // Before the sidebar: its collapsed state hides the handle right after it.
  sidebar.before(rail);

  let opening = false;
  let observers = [];

  // ---- The other window's page ----

  /** A stylesheet or style of this page, copied into `target`; resolves once it applies. */
  function copyStyle(target, node) {
    const copy = target.importNode(node, true);
    let ready = Promise.resolve();
    if (node.tagName === 'LINK') {
      copy.href = node.href;
      ready = new Promise(done => { copy.onload = done; copy.onerror = done; });
    }
    target.head.appendChild(copy);
    return ready;
  }

  /** The colours and classes of this page's root and body, shown there too. */
  function copyLook(target) {
    for (const { name, value } of document.documentElement.attributes) target.documentElement.setAttribute(name, value);
    for (const { name } of [...target.documentElement.attributes]) {
      if (!document.documentElement.hasAttribute(name)) target.documentElement.removeAttribute(name);
    }
    const classes = [...document.body.classList].filter(name => name !== 'sidebar-detached');
    target.body.className = [...classes, 'sidebar-window'].join(' ');
  }

  /** An empty page that looks like this one; resolves once its styles have loaded. */
  function buildPage(target) {
    // With a doctype, as index.html: about:blank alone renders in quirks mode.
    target.open();
    target.write('<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"></head><body></body></html>');
    target.close();
    const base = target.createElement('base');
    base.href = document.baseURI;
    target.head.appendChild(base);
    target.title = `${document.title} · Sidebar`;
    const loads = [...document.head.querySelectorAll('link[rel="stylesheet"], style')].map(node => copyStyle(target, node));
    const container = target.createElement('div');
    container.id = 'app-container';
    target.body.appendChild(container);
    copyLook(target);

    const look = new MutationObserver(() => copyLook(target));
    look.observe(document.documentElement, { attributes: true });
    look.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    const styles = new MutationObserver(changes => {
      for (const change of changes) {
        for (const node of change.addedNodes) {
          if (node.tagName === 'STYLE' || (node.tagName === 'LINK' && node.rel === 'stylesheet')) copyStyle(target, node);
        }
      }
    });
    styles.observe(document.head, { childList: true });
    observers = [look, styles];

    return Promise.race([Promise.all(loads), new Promise(done => setTimeout(done, STYLE_WAIT_MS))]);
  }

  function stopCopying() {
    for (const observer of observers) observer.disconnect();
    observers = [];
  }

  // ---- Moving the sidebar ----

  /** Moving an element resets its lists' scroll: take it, and give it back. */
  function keepScroll(root, move) {
    const scrolled = [...root.querySelectorAll('*')].filter(el => el.scrollTop > 0).map(el => [el, el.scrollTop]);
    move();
    for (const [el, top] of scrolled) el.scrollTop = top;
  }

  /** Menus open over the sidebar would stay behind in the window it leaves. */
  function closeMenus() {
    if (typeof closeContextMenu === 'function') closeContextMenu();
    if (typeof closeTaskPopover === 'function') closeTaskPopover();
    if (typeof closeSessionsViewPopover === 'function') closeSessionsViewPopover();
    if (typeof hideSessionHoverPreview === 'function') hideSessionHoverPreview();
  }

  /** The main area changed width: the terminals fit it. */
  function refit() {
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  }

  function showState(detached) {
    document.body.classList.toggle('sidebar-detached', detached);
    toggle.innerHTML = detached ? ICONS.popIn(16) : ICONS.popOut(16);
    setLabel(toggle, detached ? 'Attach the sidebar to the main window' : 'Detach sidebar into its own window');
  }

  function showPin(onTop) {
    pin.classList.toggle('on', !!onTop);
    pin.setAttribute('aria-pressed', String(!!onTop));
    setLabel(pin, onTop ? 'Kept above other windows: click to let it go behind them' : 'Keep above other windows');
  }

  async function detach() {
    if (sidebarBridge.window()) { window.api.focusSidebarWindow(); return; }
    if (opening) return;
    opening = true;
    try {
      const other = sidebarBridge.openWindow(FRAME_NAME);
      if (!other) return;
      await buildPage(other.document);
      if (other.closed) { stopCopying(); return; }
      closeMenus();
      sidebar.classList.remove('collapsed');
      keepScroll(sidebar, () => other.document.getElementById('app-container').appendChild(sidebar));
      sidebarBridge.attach(other);
      // Closed behind the page's back: the sidebar comes home before its window goes.
      other.addEventListener('pagehide', () => attach({ remember: false }));
      showState(true);
      try { localStorage.setItem(DETACHED_KEY, '1'); } catch {}
      window.api.getSidebarWindowOnTop().then(showPin).catch(() => {});
      refit();
    } finally {
      opening = false;
    }
  }

  /** Back into the main window. `remember`: the next start opens it here too. */
  function attach({ remember = true } = {}) {
    if (!sidebar.ownerDocument || sidebar.ownerDocument === document) return;
    closeMenus();
    stopCopying();
    sidebarBridge.detach();
    keepScroll(sidebar, () => handle.before(sidebar));
    showState(false);
    if (remember) { try { localStorage.removeItem(DETACHED_KEY); } catch {} }
    window.api.closeSidebarWindow();
    refit();
  }

  toggle.addEventListener('click', () => (sidebar.ownerDocument === document ? detach() : attach()));
  attachButton.addEventListener('click', () => attach());
  showButton.addEventListener('click', () => window.api.focusSidebarWindow());
  pin.addEventListener('click', async () => {
    showPin(await window.api.setSidebarWindowOnTop(!pin.classList.contains('on')));
  });
  window.api.onSidebarWindowCloseRequested(() => {
    // Closed before the sidebar had moved into it: nothing to bring back.
    if (sidebar.ownerDocument === document) window.api.closeSidebarWindow();
    else attach();
  });

  // ---- What the sidebar opens shows in the main window ----

  // true: a session, to type in, so the main window takes the keyboard.
  const OPENERS = {
    openSession: true, launchNewSession: true, launchTerminalSession: true, forkSession: true,
    selectProject: false, openPlan: false, openFileHere: false, showJsonlViewer: false,
    openSettingsViewer: false, openProcessViewer: false, showStatsPage: false,
  };
  for (const [name, takeFocus] of Object.entries(OPENERS)) {
    const original = window[name];
    if (typeof original !== 'function') continue;
    window[name] = function (...args) {
      if (sidebarBridge.justUsed()) window.api.revealMainFromSidebar(takeFocus);
      return original.apply(this, args);
    };
  }

  let wasDetached = false;
  try { wasDetached = localStorage.getItem(DETACHED_KEY) === '1'; } catch {}
  if (wasDetached) detach();
})();
