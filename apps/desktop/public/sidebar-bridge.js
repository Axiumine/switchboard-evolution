// --- One page, two windows: the sidebar's own window ---
// Detached (sidebar-undock.js), the sidebar's elements live in another window's
// document, while every script still runs here. This keeps the rest of the app
// unaware of it:
//   - listeners added to this window or document hear the other window too;
//   - document lookups (getElementById, querySelector…) find the sidebar there;
//   - a menu or popover appended to document.body opens in the window the user
//     is working in; a dialog stays here and brings this window forward;
//   - confirm() and alert() ask over that window.
// Loaded before the other scripts, so that no listener is added unseen.

const SIDEBAR_MENU_CLASSES = ['ctx-menu', 'new-session-popover', 'task-popover', 'sb-view-popover'];

function createSidebarBridge(win) {
  const doc = win.document;
  // Taken before main.js replaces window.open with one that only opens links.
  const nativeOpen = win.open?.bind(win);
  let child = null;
  // Where the user last pressed a key or a button, and when.
  let lastIn = 'main';
  let lastAt = 0;

  const active = () => !!child && lastIn === 'child';

  // ---- Listeners ----

  // Events that belong to one page's life, not to what the user does in it.
  const OWN_EVENTS = {
    window: new Set(['keydown', 'keyup', 'mousedown', 'mouseup', 'mousemove', 'click', 'pointerdown', 'pointerup', 'pointermove', 'pointercancel', 'dragend', 'dragover', 'drop', 'blur', 'focus', 'resize']),
    document: null, // all but the ones below
  };
  const NOT_MIRRORED = new Set(['DOMContentLoaded', 'readystatechange', 'visibilitychange']);
  const registries = [];

  function mirror(name, target, childTarget) {
    const add = target.addEventListener.bind(target);
    const remove = target.removeEventListener.bind(target);
    const records = new Map(); // `${type} ${capture}` → Map(listener → record)
    const captureOf = (options) => (typeof options === 'boolean' ? options : !!options?.capture);
    const mirrored = (type) => (OWN_EVENTS[name] ? OWN_EVENTS[name].has(type) : !NOT_MIRRORED.has(type));
    // Removal says its phase as an object: Node's EventTarget (the tests) ignores a bare `true`.
    const drop = (record) => {
      records.get(record.key)?.delete(record.listener);
      remove(record.type, record.handler, { capture: record.capture });
      if (child) childTarget(child).removeEventListener(record.type, record.handler, { capture: record.capture });
    };

    target.addEventListener = (type, listener, options) => {
      if (!listener || !mirrored(type)) return add(type, listener, options);
      if (options?.signal?.aborted) return undefined;
      const key = `${type} ${captureOf(options)}`;
      if (!records.has(key)) records.set(key, new Map());
      // The same listener twice is added once, as the page does.
      if (records.get(key).has(listener)) return undefined;
      const record = { key, type, listener, handler: listener, options, capture: captureOf(options) };
      if (typeof options === 'object' && options?.once) {
        // Once in all, not once in each window.
        record.options = { ...options, once: false };
        record.handler = function (event) {
          drop(record);
          return typeof listener === 'function' ? listener.call(this, event) : listener.handleEvent(event);
        };
      }
      records.get(key).set(listener, record);
      options?.signal?.addEventListener('abort', () => records.get(key)?.delete(listener), { once: true });
      add(type, record.handler, record.options);
      if (child) childTarget(child).addEventListener(type, record.handler, record.options);
      return undefined;
    };

    target.removeEventListener = (type, listener, options) => {
      const record = records.get(`${type} ${captureOf(options)}`)?.get(listener);
      if (record) drop(record);
      else remove(type, listener, typeof options === 'boolean' ? { capture: options } : options);
    };

    registries.push({
      each(fn) { for (const byListener of records.values()) for (const record of byListener.values()) fn(record); },
      childTarget,
    });
    // The page's own addEventListener, for the bridge's listeners (never mirrored).
    return add;
  }

  const addToWindow = mirror('window', win, (w) => w);
  mirror('document', doc, (w) => w.document);

  const seen = (where) => () => { lastIn = where; lastAt = Date.now(); };
  for (const type of ['pointerdown', 'keydown', 'contextmenu']) addToWindow(type, seen('main'), true);
  const childSeen = seen('child');

  // ---- Lookups ----

  const byId = doc.getElementById.bind(doc);
  const one = doc.querySelector.bind(doc);
  const all = doc.querySelectorAll.bind(doc);
  doc.getElementById = (id) => byId(id) || (child ? child.document.getElementById(id) : null);
  doc.querySelector = (selector) => one(selector) || (child ? child.document.querySelector(selector) : null);
  doc.querySelectorAll = (selector) => {
    const here = all(selector);
    if (!child) return here;
    const there = child.document.querySelectorAll(selector);
    return there.length ? [...here, ...there] : here;
  };
  if (typeof doc.contains === 'function') {
    const contains = doc.contains.bind(doc);
    doc.contains = (node) => contains(node) || !!child?.document.contains(node);
  }
  let proto = Object.getPrototypeOf(doc);
  let focused = null;
  while (proto && !focused) {
    focused = Object.getOwnPropertyDescriptor(proto, 'activeElement') || null;
    proto = Object.getPrototypeOf(proto);
  }
  if (focused?.get) {
    Object.defineProperty(doc, 'activeElement', {
      configurable: true,
      get: () => (active() ? child.document.activeElement : focused.get.call(doc)),
    });
  }

  // ---- Menus, popovers and dialogs ----

  const isMenu = (node) => !!node?.classList && SIDEBAR_MENU_CLASSES.some((name) => node.classList.contains(name));
  const isDialog = (node) => typeof node?.className === 'string' && /-overlay(\s|$)/.test(node.className);

  const body = doc.body;
  if (body) {
    const appendChild = body.appendChild.bind(body);
    const append = body.append?.bind(body);
    /** The body a new element of the page goes to. */
    const place = (node) => {
      if (!active()) return null;
      if (isMenu(node)) return child.document.body;
      if (isDialog(node)) win.api?.revealMainFromSidebar?.(true);
      return null;
    };
    body.appendChild = (node) => {
      const other = place(node);
      return other ? other.appendChild(node) : appendChild(node);
    };
    if (append) {
      body.append = (...nodes) => {
        const other = nodes.length === 1 ? place(nodes[0]) : null;
        return other ? other.append(...nodes) : append(...nodes);
      };
    }
  }

  for (const name of ['confirm', 'alert']) {
    if (typeof win[name] !== 'function') continue;
    const here = win[name].bind(win);
    win[name] = (...args) => (active() ? child[name](...args) : here(...args));
  }

  return {
    /** The sidebar's window, or null. */
    window: () => (child && !child.closed ? child : null),
    openWindow: (frameName) => nativeOpen?.('about:blank', frameName) || null,
    /** From now on `other` is part of the page. */
    attach(other) {
      child = other;
      for (const type of ['pointerdown', 'keydown', 'contextmenu']) other.addEventListener(type, childSeen, true);
      for (const registry of registries) {
        const target = registry.childTarget(other);
        registry.each((record) => target.addEventListener(record.type, record.handler, record.options));
      }
    },
    detach() {
      const other = child;
      if (!other) return;
      child = null;
      lastIn = 'main';
      try {
        for (const type of ['pointerdown', 'keydown', 'contextmenu']) other.removeEventListener(type, childSeen, { capture: true });
        for (const registry of registries) {
          const target = registry.childTarget(other);
          registry.each((record) => target.removeEventListener(record.type, record.handler, { capture: record.capture }));
        }
      } catch { /* the window is gone already */ }
    },
    /** The user has just pressed something in the sidebar's window. */
    justUsed: (ms = 1500) => active() && Date.now() - lastAt < ms,
    /** An element kept for reuse (a tooltip) moves to the window of what it points at. */
    bringTo(element, anchor) {
      const target = anchor?.ownerDocument;
      if (target?.body && element.ownerDocument !== target) target.body.appendChild(element);
    },
  };
}

if (typeof module !== 'undefined') {
  module.exports = { createSidebarBridge, SIDEBAR_MENU_CLASSES };
}

// A project's window and a session's window have no sidebar to detach.
const sidebarBridge = typeof window !== 'undefined' && window.document
  && !(typeof PROJECT_WINDOW !== 'undefined' && PROJECT_WINDOW)
  && !(typeof SESSION_WINDOW !== 'undefined' && SESSION_WINDOW)
  ? createSidebarBridge(window)
  : null;
