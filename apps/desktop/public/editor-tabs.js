// editor-tabs.js — several files open at once in one editor: a bar of tabs over
// one ViewerPanel (viewer-panel.js) for each file, so a file keeps its unsaved
// text, cursor and undo history while another is shown. The open files are
// remembered, and a tab brought back by a restart reads its file when it is
// first shown; its unsaved text comes from the file's draft.
//
// Used by the project page's Files tab (project-files-view.js), the sidebar's
// Files tab (files-view.js) and a session's file panel (file-panel.js). The
// host reads the files; this keeps the tabs. The sidebar's Files tab lists
// what every editor has open, from what they remember, and closes it there.
//
// A right click on a tab opens its menu: close it or others, copy its path,
// reveal it, pin it to the start of the bar, or open it in a window of its own.
//
// Depends on globals: viewer-panel.js, fileIconHtml (file-icons.js),
// bindScrollingTabs and showContextMenu (projects-view.js), cachedProjectTreeAll
// (app.js); for the menu, ICONS (icons.js), gitChangesConfirm
// (project-git-view.js) and projectTreeReveal (project-files-view.js).

/**
 * What each open file's tab says, in the order given ({ filePath, project }).
 * A name only one file has is enough. Files of one name get the folders before
 * it, back to where their paths differ. When they belong to different
 * projects, the project's name comes first, and folders only tell apart the
 * files one project has more than once.
 */
function editorTabLabels(files) {
  const parts = files.map(f => String(f.filePath).split(/[\\/]/).filter(Boolean));
  const projectOf = i => files[i].project || '';
  const nameOf = i => parts[i][parts[i].length - 1] || String(files[i].filePath);
  // The shortest end of path i that no other path of `among` ends with.
  const ending = (i, among) => {
    for (let n = 1; n < parts[i].length; n++) {
      const tail = parts[i].slice(-n).join('/');
      if (among.every(j => j === i || parts[j].slice(-n).join('/') !== tail)) return tail;
    }
    return parts[i].join('/') || nameOf(i);
  };
  const withProject = (i, rest) => (projectOf(i) ? `${projectOf(i)} · ${rest}` : rest);

  const byName = new Map();
  files.forEach((_file, i) => {
    if (!byName.has(nameOf(i))) byName.set(nameOf(i), []);
    byName.get(nameOf(i)).push(i);
  });
  const labels = [];
  for (const group of byName.values()) {
    if (new Set(group.map(projectOf)).size < 2) {
      for (const i of group) labels[i] = ending(i, group);
      continue;
    }
    for (const i of group) {
      labels[i] = projectOf(i)
        ? withProject(i, ending(i, group.filter(j => projectOf(j) === projectOf(i))))
        : ending(i, group);
    }
    // Two projects of one name: the folders tell their files apart.
    const said = group.map(i => labels[i]);
    group.forEach((i, at) => {
      if (said.indexOf(said[at]) !== said.lastIndexOf(said[at])) labels[i] = withProject(i, ending(i, group));
    });
  }
  return labels;
}

/** `filePath` relative to `root`, with its own separators; null when `root` does not hold it. */
function editorRelativePath(root, filePath) {
  const base = String(root || '').replace(/[\\/]+$/, '');
  if (!root || !(filePath.startsWith(base + '/') || filePath.startsWith(base + '\\'))) return null;
  return filePath.slice(base.length + 1) || null;
}

/**
 * The project folder, or attached folder, that holds `filePath`, the deepest
 * folder deciding: { root, projectId, name }; null for none.
 */
function editorProjectRoot(filePath) {
  const tree = typeof cachedProjectTreeAll !== 'undefined' ? cachedProjectTreeAll : null;
  let found = null;
  for (const project of tree?.projects || []) {
    for (const root of [project.root, ...(project.folders || []).map(folder => folder?.path)]) {
      if (!root || root.length <= (found?.root.length || 0)) continue;
      if (editorRelativePath(root, filePath) !== null) found = { root, projectId: project.id, name: project.name };
    }
  }
  return found;
}

/** The name of the project whose folders hold `filePath`; '' for none. */
function editorProjectName(filePath) {
  return editorProjectRoot(filePath)?.name || '';
}

/**
 * The tabs a close action of a tab's menu closes, in the bar's order. `tabs`
 * are the bar's ({ pinned }), `target` the one clicked. Only 'close' and 'all'
 * take a pinned tab.
 */
function editorTabsToClose(tabs, action, target, isDirty = () => false) {
  const at = tabs.indexOf(target);
  if (action === 'all') return [...tabs];
  if (action === 'saved') return tabs.filter(tab => !tab.pinned && !isDirty(tab));
  if (at < 0) return [];
  if (action === 'close') return [target];
  if (action === 'others') return tabs.filter(tab => tab !== target && !tab.pinned);
  if (action === 'right') return tabs.slice(at + 1).filter(tab => !tab.pinned);
  return [];
}

/** The bar with the pinned tabs first, each of the two groups in its order. */
function editorPinnedFirst(tabs) {
  return [...tabs.filter(tab => tab.pinned), ...tabs.filter(tab => !tab.pinned)];
}

/** The bar once `tab` is pinned or unpinned: it moves to where the pinned tabs end. */
function editorTabsAfterPin(tabs, tab, pinned) {
  const others = tabs.filter(other => other !== tab);
  const end = others.filter(other => other.pinned).length;
  tab.pinned = !!pinned;
  others.splice(end, 0, tab);
  return others;
}

function editorFileName(filePath) {
  return String(filePath || '').split(/[\\/]/).pop() || String(filePath || '');
}

/** The files remembered under `storageKey`: [{ path, data, used }]. */
function storedEditorTabs(storageKey) {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
    return (Array.isArray(saved?.files) ? saved.files : []).filter(file => typeof file?.path === 'string' && file.path);
  } catch { return []; }
}

/** Told to the window when what an editor has open changes (files-view.js). */
function announceEditorTabs() {
  if (typeof window.dispatchEvent === 'function') window.dispatchEvent(new CustomEvent('editor-tabs-changed'));
}

/**
 * Close `filePath` wherever it has a tab: in every editor of this window, after
 * Save / Don't Save / Cancel when it has unsaved changes, and in what the
 * editors not made yet, or in another window, remember under `storageKeys`.
 * False when the user keeps it open.
 */
async function closeFileInEditors(filePath, storageKeys) {
  for (const tabs of [...editorTabsInstances]) {
    const tab = tabs.find(filePath);
    if (tab && !(await tabs.close(tab))) return false;
  }
  const here = new Set([...editorTabsInstances].map(tabs => tabs.storageKey));
  for (const key of storageKeys) {
    const files = storedEditorTabs(key);
    const kept = files.filter(file => file.path !== filePath);
    if (here.has(key) || kept.length === files.length) continue;
    if (kept.length) localStorage.setItem(key, JSON.stringify({ files: kept }));
    else localStorage.removeItem(key);
  }
  announceEditorTabs();
  return true;
}

// What a tab says of its file's syntax check (a .env file's): a green check
// when the syntax is valid, a yellow triangle with a black exclamation mark
// when it is not. A file without a check shows nothing.
const EDITOR_TAB_VALID_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const EDITOR_TAB_INVALID_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 1.6L15 14H1z" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 6v4" stroke="#000" stroke-width="1.7" stroke-linecap="round"/><circle cx="8" cy="12" r="1" fill="#000"/></svg>';

/** { valid, element } for a syntax check ({ errors, warnings, first }); null when there is none. */
function editorTabSyntax(syntax) {
  if (!syntax) return null;
  const valid = !syntax.errors;
  const element = document.createElement('span');
  element.className = `editor-tab-syntax ${valid ? 'valid' : 'invalid'}`;
  const warnings = syntax.warnings ? ` (${syntax.warnings} warning${syntax.warnings === 1 ? '' : 's'})` : '';
  element.title = valid
    ? `Valid syntax${warnings}`
    : `${syntax.errors} syntax error${syntax.errors === 1 ? '' : 's'}: ${syntax.first}`;
  element.setAttribute('role', 'img');
  element.setAttribute('aria-label', element.title);
  element.innerHTML = valid ? EDITOR_TAB_VALID_ICON : EDITOR_TAB_INVALID_ICON;
  return { valid, element };
}

const editorTabsInstances = new Set();
let editorTabsCount = 0;
let editorTabsDraftsBound = false;

/** A draft written or dropped anywhere: the dot of a tab not read yet follows. */
function bindEditorTabsDrafts() {
  if (editorTabsDraftsBound) return;
  editorTabsDraftsBound = true;
  // A project window's file closed from the main window's list: its tab goes
  // too, unless it holds unsaved changes.
  window.addEventListener('storage', (event) => {
    if (!event.key?.startsWith('editorTabs:project-window:')) return;
    for (const tabs of editorTabsInstances) {
      if (tabs.storageKey !== event.key) continue;
      const kept = new Set(storedEditorTabs(event.key).map(file => file.path));
      for (const tab of [...tabs.tabs]) if (!kept.has(tab.path) && !tabs.isDirty(tab)) tabs.remove(tab);
    }
  });
  window.addEventListener('viewer-drafts-changed', (event) => {
    const { filePath, state } = event.detail || {};
    for (const tabs of editorTabsInstances) {
      const tab = tabs.find(filePath);
      if (!tab || tab.kept === (state === 'dirty')) continue;
      tab.kept = state === 'dirty';
      if (!tab.loaded) tabs.render();
    }
  });
}

class EditorTabs {
  /**
   * @param {HTMLElement} host - Filled with the bar and the editors
   * @param {Object}   opts
   * @param {string}   opts.storageKey  - localStorage key under which the open files are remembered
   * @param {Function} opts.createPanel - (element, tab, panelOptions) => ViewerPanel
   * @param {Function} opts.onSelect    - (tab) => void: the user picked a tab; the host reads its file
   *                                      when it has not yet, then calls activate (default)
   * @param {Function} opts.projectName - (tab) => string, for the labels of files of one name
   * @param {Function} opts.onActivate  - (tab | null) => void, the shown tab changed
   * @param {Function} opts.onEmpty     - () => void, the last tab went
   * @param {Function} opts.onRemove    - (tab) => void, a tab went
   * @param {Function} opts.rootFor     - (tab) => folder Copy Relative Path starts from, or null;
   *                                      default the folder it was opened from, else its project's
   * @param {Function} opts.treeReveal  - (tab) => (() => void) showing the file in a tree, or null;
   *                                      default the tree of its project's Files tab
   */
  constructor(host, opts = {}) {
    this.opts = opts;
    this.id = ++editorTabsCount;
    this.storageKey = opts.storageKey || null;
    // Go Back and Go Forward step through the files of all the tabs.
    this.history = { back: [], forward: [] };
    this.tabs = []; // { path, data, used, pinned, loaded, kept, panel, element, scroll }; the pinned ones first
    this.active = null;
    this._used = 0;

    this.el = document.createElement('div');
    this.el.className = 'editor-tabs';
    this.bar = document.createElement('div');
    this.bar.className = 'editor-tab-bar';
    this.bar.setAttribute('role', 'tablist');
    this.bar.setAttribute('aria-label', 'Open files');
    this.body = document.createElement('div');
    this.body.className = 'editor-tab-body';
    this.emptyEl = document.createElement('div');
    this.emptyEl.className = 'ws-editor-empty';
    this.emptyEl.textContent = 'Pick a file to read or edit it here.';
    this.body.appendChild(this.emptyEl);
    this.el.appendChild(this.bar);
    this.el.appendChild(this.body);
    host.appendChild(this.el);

    this._restore();
    editorTabsInstances.add(this);
    bindEditorTabsDrafts();
    this.render();
  }

  find(filePath) {
    return this.tabs.find(tab => tab.path === filePath) || null;
  }

  /** The tab used last, or null. */
  lastUsed() {
    return [...this.tabs].sort((a, b) => b.used - a.used)[0] || null;
  }

  /** The file's tab, made after the shown one when it has none yet. Not shown until activate. */
  add(filePath, data = {}) {
    let tab = this.find(filePath);
    if (tab) {
      Object.assign(tab.data, data);
    } else {
      tab = { path: filePath, data: { ...data }, used: 0, pinned: false, loaded: false, kept: false, panel: null, element: null };
      const at = this.tabs.indexOf(this.active);
      // After the shown one, never among the pinned.
      const pinned = this.tabs.filter(other => other.pinned).length;
      this.tabs.splice(at < 0 ? this.tabs.length : Math.max(at + 1, pinned), 0, tab);
    }
    this._persist();
    return tab;
  }

  /** The tab's viewer, made when first needed. */
  panelFor(tab) {
    if (tab.panel) return tab.panel;
    tab.element = document.createElement('div');
    tab.element.className = 'ws-editor-panel editor-tab-panel';
    tab.element.hidden = this.active !== tab;
    if (this.active === tab) this.emptyEl.hidden = true;
    this.body.appendChild(tab.element);
    tab.panel = this.opts.createPanel(tab.element, tab, {
      history: this.history,
      onDirtyChange: () => this.render(),
      onSyntaxChange: () => this.render(),
    });
    return tab.panel;
  }

  /** Put the file's text (or preview) in the tab's viewer, under its name. */
  fill(tab, content, preview = {}) {
    const panel = this.panelFor(tab);
    panel.open(editorFileName(tab.path), tab.path, content, preview);
    tab.loaded = true;
    tab.kept = panel.isDirty();
    return panel;
  }

  activate(tab) {
    if (!this.tabs.includes(tab)) return;
    if (this.active && this.active !== tab) this._saveScroll(this.active);
    const changed = this.active !== tab;
    this.active = tab;
    tab.used = ++this._used;
    for (const other of this.tabs) if (other.element) other.element.hidden = other !== tab;
    this.emptyEl.hidden = !!tab.element;
    if (changed) this._restoreScroll(tab);
    tab.panel?.editorView?.requestMeasure?.();
    this._persist();
    this.render();
    this.opts.onActivate?.(tab);
  }

  /** The user picked a tab. */
  async select(tab) {
    if (this.opts.onSelect) await this.opts.onSelect(tab);
    else this.activate(tab);
  }

  isDirty(tab) {
    return tab.loaded && tab.panel ? tab.panel.isDirty() : tab.kept;
  }

  /** Close a tab, after Save / Don't Save / Cancel when it has unsaved changes. */
  async close(tab) {
    if (!(await this._mayClose(tab))) return false;
    this.remove(tab);
    return true;
  }

  /** Whether the tab may go: after Save / Don't Save / Cancel when it has unsaved changes. */
  async _mayClose(tab) {
    // Unsaved text of a tab not read yet: read first, so the question can be answered.
    if (tab.kept && !tab.loaded) {
      await this.select(tab);
      if (!tab.loaded) return false;
    }
    if (tab.panel && tab.panel.isDirty()) {
      this.activate(tab);
      if (!(await tab.panel.confirmLeave())) return false;
    }
    return true;
  }

  /**
   * Close several tabs: those with unsaved changes first, each with the question
   * a single close asks, where Cancel stops; the others go without one. When
   * the shown tab went, `keep` is shown, or the one used last. No neighbor is
   * read on the way: a file read after its tab closed would come back as a tab.
   * False when the user cancelled.
   */
  async closeSeveral(targets, { keep = null } = {}) {
    const ordered = [...targets.filter(tab => this.isDirty(tab)), ...targets.filter(tab => !this.isDirty(tab))];
    let done = true;
    for (const tab of ordered) {
      if (!this.tabs.includes(tab)) continue;
      if (await this._mayClose(tab)) this.remove(tab, { select: false });
      else if (this.tabs.includes(tab)) { done = false; break; }
    }
    if (!this.active && this.tabs.length) await this.select(this.tabs.includes(keep) ? keep : this.lastUsed());
    return done;
  }

  /** Every tab, pinned ones too, after a question that says how many have unsaved changes. */
  async closeAll() {
    const count = this.tabs.length;
    if (!count) return true;
    const unsaved = this.tabs.filter(tab => this.isDirty(tab)).length;
    const confirmed = await gitChangesConfirm({
      title: count === 1 ? 'Close the open tab?' : `Close all ${count} tabs?`,
      detail: unsaved
        ? `${unsaved} ${unsaved === 1 ? 'tab has' : 'tabs have'} unsaved changes. You are asked about each: Save, Don't Save or Cancel.`
        : 'No tab has unsaved changes.',
      confirm: 'Close All',
    });
    return confirmed ? this.closeSeveral([...this.tabs]) : false;
  }

  /** Take a tab away without asking. Its unsaved text stays in the draft, unless `discard`. */
  remove(tab, { discard = false, select = true } = {}) {
    const at = this.tabs.indexOf(tab);
    if (at < 0) return;
    this.tabs.splice(at, 1);
    tab.panel?.dispose({ discard });
    tab.element?.remove();
    const wasActive = this.active === tab;
    if (wasActive) {
      this.active = null;
      this.emptyEl.hidden = false;
    }
    this._persist();
    this.render();
    this.opts.onRemove?.(tab);
    if (!this.tabs.length) {
      this.opts.onActivate?.(null);
      this.opts.onEmpty?.();
    } else if (wasActive && select) {
      this.select(this.tabs[Math.min(at, this.tabs.length - 1)]);
    }
  }

  /** Pin a tab to the start of the bar, after the other pinned ones, or let it go. */
  setPinned(tab, pinned) {
    if (!this.tabs.includes(tab) || tab.pinned === !!pinned) return;
    this.tabs = editorTabsAfterPin(this.tabs, tab, pinned);
    this._persist();
    this.render();
  }

  // ── The menu of a tab ──────────────────────────────────────────────

  /** The folder Copy Relative Path starts from, or null. */
  _rootFor(tab) {
    if (this.opts.rootFor) return this.opts.rootFor(tab);
    if (editorRelativePath(tab.data.root, tab.path) !== null) return tab.data.root;
    return editorProjectRoot(tab.path)?.root || null;
  }

  /** The tab's right-click menu, as showContextMenu takes it. */
  menuItems(tab) {
    const platform = window.api.platform;
    const reveal = platform === 'darwin' ? 'Reveal in Finder'
      : platform === 'win32' ? 'Reveal in File Explorer' : 'Open Containing Folder';
    const icon = name => (typeof ICONS !== 'undefined' && ICONS[name] ? ICONS[name](14) : '');
    const toClose = action => editorTabsToClose(this.tabs, action, tab, other => this.isDirty(other));
    const closing = (label, action) => ({
      label, disabled: !toClose(action).length, onClick: () => this.closeSeveral(toClose(action), { keep: tab }),
    });
    const relative = editorRelativePath(this._rootFor(tab), tab.path);
    const inTree = this.opts.treeReveal ? this.opts.treeReveal(tab)
      : typeof projectTreeReveal === 'function' ? projectTreeReveal(tab) : null;
    return [
      { label: 'Close', onClick: () => this.close(tab) },
      closing('Close Others', 'others'),
      closing('Close to the Right', 'right'),
      closing('Close Saved', 'saved'),
      { label: 'Close All…', onClick: () => this.closeAll() },
      { sep: true },
      { label: 'Copy Path', onClick: () => window.api.writeClipboard(tab.path) },
      { label: 'Copy Relative Path', disabled: relative === null, onClick: () => window.api.writeClipboard(relative) },
      { sep: true },
      { label: reveal, icon: icon('folderOpen'), onClick: () => this._revealInSystem(tab) },
      { label: 'Reveal in Explorer View', icon: icon('folderSearch'), disabled: !inTree, onClick: () => inTree?.() },
      { sep: true },
      { label: tab.pinned ? 'Unpin' : 'Pin', icon: icon('pin'), onClick: () => this.setPinned(tab, !tab.pinned) },
      { label: 'Open in New Window', icon: icon('popOut'), onClick: () => this.openInWindow(tab) },
    ];
  }

  _showMenu(tab, position) {
    if (typeof showContextMenu === 'function') showContextMenu(this.menuItems(tab), position);
  }

  async _revealInSystem(tab) {
    let result;
    try { result = await window.api.revealFile(tab.path); } catch (err) { result = { ok: false, error: err.message }; }
    if (result && result.ok === false) alert(result.error || 'Could not show the file.');
  }

  /**
   * The file in a window of its own; its tab stays. Nothing is saved to the
   * file: what is typed goes into the drafts first, the window opens with it,
   * and the two editors stay in step. No window when a draft cannot be written.
   */
  async openInWindow(tab) {
    const name = editorFileName(tab.path);
    if (typeof flushViewerDrafts === 'function' && !flushViewerDrafts()) {
      alert(`${name} was not opened in a new window: a copy of the unsaved changes could not be kept. Save the file first.`);
      return false;
    }
    let opened = false;
    try { opened = await window.api.openFileWindow(tab.path); } catch (err) { alert(err.message || 'Could not open the window.'); return false; }
    if (!opened) alert(`Could not open ${name} in a window: it is no longer there.`);
    return !!opened;
  }

  /** The tab's file was renamed or moved: the tab follows, with what is typed in it. */
  async relocate(tab, filePath, data = {}) {
    tab.path = filePath;
    Object.assign(tab.data, data);
    this._persist();
    if (tab.loaded) await tab.panel.relocate(editorFileName(filePath), filePath);
    this.render();
  }

  /** Every viewer and the bar go; what is unsaved stays in the drafts. */
  destroy() {
    for (const tab of this.tabs) {
      tab.panel?.dispose();
      tab.element?.remove();
    }
    this.tabs = [];
    this.active = null;
    editorTabsInstances.delete(this);
    this.el.remove();
  }

  /**
   * Show the open files of another editor, as it remembers them: in its order,
   * its shown one as the last used. A file already open keeps its viewer; a tab
   * the other editor does not have stays, after them, only for its unsaved
   * changes. No tab is shown until the host activates one.
   */
  mirror(files) {
    if (this.active) this._saveScroll(this.active);
    const own = this.tabs;
    this.tabs = [];
    this.active = null;
    this._used = 0;
    for (const file of Array.isArray(files) ? files : []) {
      const tab = own.find(t => t.path === file?.path);
      if (!tab) { this._addRemembered(file); continue; }
      if (this.tabs.includes(tab)) continue;
      Object.assign(tab.data, file.data);
      tab.pinned = file.pinned === true;
      tab.used = Number(file.used) || 0;
      this._used = Math.max(this._used, tab.used);
      this.tabs.push(tab);
    }
    for (const tab of own) {
      if (this.tabs.includes(tab)) continue;
      if (this.isDirty(tab)) {
        tab.used = 0;
        this.tabs.push(tab);
      } else {
        tab.panel?.dispose();
        tab.element?.remove();
      }
    }
    this.tabs = editorPinnedFirst(this.tabs);
    for (const tab of this.tabs) if (tab.element) tab.element.hidden = true;
    this.emptyEl.hidden = false;
    this._persist();
    this.render();
  }

  setStorageKey(storageKey) {
    if (this.storageKey) localStorage.removeItem(this.storageKey);
    this.storageKey = storageKey;
    this._persist();
  }

  render() {
    const scrolled = this.bar.scrollLeft || 0;
    const labels = editorTabLabels(this.tabs.map(tab => ({ filePath: tab.path, project: this.opts.projectName?.(tab) || '' })));
    this.bar.replaceChildren(...this.tabs.map((tab, i) => this._tabElement(tab, labels[i])));
    this.bar.hidden = !this.tabs.length;
    // As the project's tabs: the open one kept in sight, arrows over the end that has more.
    if (typeof bindScrollingTabs === 'function' && this.bar.parentElement) {
      bindScrollingTabs(this.bar, `.editor-tab.editor-tabs-${this.id}.active`, scrolled);
    }
  }

  _tabElement(tab, label) {
    const active = this.active === tab;
    const dirty = this.isDirty(tab);
    const element = document.createElement('div');
    element.className = `editor-tab editor-tabs-${this.id}${active ? ' active' : ''}${dirty ? ' dirty' : ''}${tab.pinned ? ' pinned' : ''}`;
    element.setAttribute('role', 'tab');
    element.setAttribute('aria-selected', String(active));
    element.tabIndex = 0;
    element.title = dirty ? `${tab.path}\nUnsaved changes` : tab.path;

    const icon = document.createElement('span');
    icon.className = 'editor-tab-icon';
    if (typeof fileIconHtml === 'function') icon.innerHTML = fileIconHtml(editorFileName(tab.path));
    const text = document.createElement('span');
    text.className = 'editor-tab-label';
    text.textContent = label;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'editor-tab-close';
    close.title = dirty ? 'Close (unsaved changes)' : 'Close';
    close.setAttribute('aria-label', `Close ${label}`);
    close.addEventListener('click', (event) => {
      event.stopPropagation();
      this.close(tab);
    });
    element.appendChild(icon);
    element.appendChild(text);
    if (tab.pinned) {
      const pin = document.createElement('span');
      pin.className = 'editor-tab-pin';
      pin.title = 'Pinned';
      pin.setAttribute('role', 'img');
      pin.setAttribute('aria-label', 'Pinned');
      pin.innerHTML = typeof ICONS !== 'undefined' ? ICONS.pin(11) : '';
      element.appendChild(pin);
    }
    const status = tab.loaded ? editorTabSyntax(tab.panel?.syntax) : null;
    if (status) element.appendChild(status.element);
    element.appendChild(close);

    element.addEventListener('click', () => this.select(tab));
    // The middle button closes, and does not start the browser's scrolling.
    element.addEventListener('mousedown', (event) => { if (event.button === 1) event.preventDefault(); });
    element.addEventListener('auxclick', (event) => {
      if (event.button !== 1) return;
      event.preventDefault();
      this.close(tab);
    });
    element.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this._showMenu(tab, { x: event.clientX, y: event.clientY });
    });
    element.addEventListener('keydown', (event) => {
      if (event.target !== element) return;
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        this._showMenu(tab, { anchor: element });
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.select(tab); }
      else if (event.key === 'Delete') { event.preventDefault(); this.close(tab); }
      else if (event.key === 'ArrowLeft') { event.preventDefault(); element.previousElementSibling?.focus(); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); element.nextElementSibling?.focus(); }
    });
    return element;
  }

  // A hidden editor can lose its scroll position: kept while another tab shows.
  _scrollers(tab) {
    return [tab.panel?.editorView?.scrollDOM, tab.panel?.previewEl].filter(Boolean);
  }

  _saveScroll(tab) {
    tab.scroll = this._scrollers(tab).map(el => [el.scrollTop, el.scrollLeft]);
  }

  _restoreScroll(tab) {
    if (!tab.scroll) return;
    this._scrollers(tab).forEach((el, i) => {
      if (!tab.scroll[i]) return;
      [el.scrollTop, el.scrollLeft] = tab.scroll[i];
    });
  }

  _persist() {
    if (!this.storageKey) return;
    try {
      if (!this.tabs.length) localStorage.removeItem(this.storageKey);
      else {
        const files = this.tabs.map(({ path, data, used, pinned }) => ({ path, data, used, ...(pinned ? { pinned: true } : {}) }));
        localStorage.setItem(this.storageKey, JSON.stringify({ files }));
      }
    } catch {}
    announceEditorTabs();
  }

  _restore() {
    if (!this.storageKey) return;
    for (const file of storedEditorTabs(this.storageKey)) this._addRemembered(file);
    this.tabs = editorPinnedFirst(this.tabs);
  }

  /** A tab for a remembered file, read when it is first shown. */
  _addRemembered(file) {
    if (typeof file?.path !== 'string' || !file.path || this.find(file.path)) return;
    const used = Number(file.used) || 0;
    this._used = Math.max(this._used, used);
    this.tabs.push({
      path: file.path, data: { ...file.data }, used, pinned: file.pinned === true, loaded: false,
      kept: !!window.api.getDraft?.(file.path), panel: null, element: null,
    });
  }
}

window.EditorTabs = EditorTabs;
window.editorTabLabels = editorTabLabels;
window.editorTabsToClose = editorTabsToClose;
window.editorTabsAfterPin = editorTabsAfterPin;
window.editorRelativePath = editorRelativePath;
window.editorProjectRoot = editorProjectRoot;
window.storedEditorTabs = storedEditorTabs;
window.closeFileInEditors = closeFileInEditors;
