// --- A project's Sessions tab: Split or Cards, and the bar under the tabs ---
// The tab (data-tab "session", named Sessions) shows the project's sessions in
// one of two ways, remembered per project for as long as the app runs, as the
// rest of a project's navigation is:
//
//   Split  the session the tab remembers, alone or in its layout of panes
//          (tile-view.js), each pane with the session's own header;
//   Cards  the Session Overview limited to the project (session-overview.js,
//          openSessionOverview({ projectId })), drawn under the same header.
//
// The bar (#sessions-bar) is the first row of #terminal-area and shows while the
// project's page is around its sessions (#main.project-working, tiles.css). It
// holds the switch, what makes sense for the view on screen (Split: Add to
// split; Cards: Sort and "Filter & view", the overview's own panel in a
// popover, and Re-sort), the Commands and Improve prompt buttons of the session
// in focus (the very ones of #terminal-header, moved here while the bar shows
// and put back after), and "Stop N running" for the project's sessions, after a
// confirmation.
//
// An open session of the project can be dragged into the split, from its row in
// the project's drawer or from a pane's header (the end of this file).
//
// Reached through one-line hooks guarded with typeof: enterWorking and
// leaveWorking (projects-view.js) call syncSessionsBar, updateProjectStatusDots
// calls refreshSessionsBar, showProjectTab and showRememberedProjectView ask
// sessionsTabMode, and renderOverview shows the tab while the project has open
// sessions (projectHasOpenSessions). session-overview.js calls leaveProjectCards
// and refreshSessionsBar. Never in a project window or a session window.
//
// Depends on: projectsUi, selectedProject, projectForSession, projectTabSession,
// projectNavigation, rememberProjectSession, saveProjectsUi, setProjectTab,
// showProjectOverview, enterWorking, sessionTitle, showContextMenu,
// runningWorkInProject, confirmStopWork, stopRunningWork, PICONS
// (projects-view.js); openSessions, sessionMap, sessionBusyState,
// activeSessionId, terminalArea, showSession, refreshSidebar (app.js);
// hideAllViewers (plans-memory-view.js); openSessionOverview,
// closeSessionOverview, isSessionOverviewOpen, overviewProjectScope,
// ensureOverviewPrefs, setOverviewPrefs, refreshSessionOverview
// (session-overview.js); overviewAppliedPrefs (session-overview.js);
// showOverviewPanelIn, hideOverviewPanelIn (session-overview-panel.js);
// SessionViewModel (session-view-model.js);
// tileState, tileIds, placeTileSplit, placeTileDrop, tileDropTargetAt
// (tile-view.js); tileDropSide, tileDropRect (tile-layout-model.js);
// cachedProjectTree (app.js). All are looked up when called.

const SESSIONS_TAB_MODES = ['split', 'cards'];
// The buttons of the session in focus that live in the bar while it shows, in their order.
const SESSIONS_BAR_SESSION_BUTTONS = ['command-catalog-btn', 'prompt-improver-btn'];

const sessionsTab = {
  modes: new Map(), // projectId -> 'split' | 'cards'
  bar: null, // #sessions-bar once built
  viewPopover: null, // the "Filter & view" popover while it is open
  dragId: null, // the session being dragged towards the split
  armedRow: null, // a drawer's row made draggable for the press under way
};

function sessionsTabUnavailable() {
  return (typeof PROJECT_WINDOW !== 'undefined' && !!PROJECT_WINDOW)
    || (typeof SESSION_WINDOW !== 'undefined' && !!SESSION_WINDOW);
}

const sessionsTabProjectId = projectOrId => (typeof projectOrId === 'string' ? projectOrId : projectOrId?.id) || null;

/** How the project's Sessions tab shows its sessions: 'split' (the default) or 'cards'. */
function sessionsTabMode(projectOrId) {
  return sessionsTab.modes.get(sessionsTabProjectId(projectOrId)) || 'split';
}

function setSessionsTabMode(projectOrId, mode) {
  const id = sessionsTabProjectId(projectOrId);
  if (!id || !SESSIONS_TAB_MODES.includes(mode)) return;
  sessionsTab.modes.set(id, mode);
}

/** The project's open sessions: a live terminal, not archived, of this project. */
function projectOpenSessions(project) {
  if (!project || typeof openSessions === 'undefined') return [];
  const sessions = [];
  for (const [id, entry] of openSessions) {
    if (entry.closed) continue;
    const session = sessionMap.get(id) || entry.session;
    if (!session || session.archived) continue;
    if (projectForSession(session)?.project?.id === project.id) sessions.push(session);
  }
  return sessions;
}

/** renderOverview's: the tab is there while the project has an open session, even with none remembered. */
function projectHasOpenSessions(project) {
  return projectOpenSessions(project).length > 0;
}

/** Whether the project's Cards are on screen. */
function projectCardsOpen(projectOrId) {
  const id = sessionsTabProjectId(projectOrId);
  return !!id && typeof isSessionOverviewOpen === 'function' && isSessionOverviewOpen()
    && typeof overviewProjectScope === 'function' && overviewProjectScope() === id;
}

// ---- Switching ----

/** Cards: the project's page around the overview of its sessions. */
function showProjectCards(project) {
  if (!project || sessionsTabUnavailable()) return;
  setSessionsTabMode(project, 'cards');
  if (projectCardsOpen(project)) {
    // Still open, the page around them gone (another tab of the sidebar took it): it comes back.
    if (!projectsUi.working) { enterWorking(project, null); syncSessionsBar(); }
    return;
  }
  // Another page (or the overview of every session) gives way; then the page is the project's, working.
  hideAllViewers();
  enterWorking(project, null);
  openSessionOverview({ projectId: project.id });
  syncSessionsBar();
}

/**
 * Split: the session the tab remembers, or another open session of the
 * project; with none, the project's Overview tab.
 */
function showProjectSplit(project, sessionId = null) {
  if (!project) return;
  setSessionsTabMode(project, 'split');
  const open = projectOpenSessions(project);
  const remembered = projectTabSession(project);
  const pick = (sessionId && open.find(s => s.sessionId === sessionId))
    || (open.some(s => s.sessionId === remembered?.sessionId) ? remembered : null)
    || (open.some(s => s.sessionId === activeSessionId) ? open.find(s => s.sessionId === activeSessionId) : null)
    || open[0] || null;
  if (projectCardsOpen(project)) closeSessionOverview('session');
  if (pick) { showSession(pick.sessionId); return; }
  setProjectTab(project, 'overview');
  showProjectOverview();
}

/**
 * session-overview.js's way out of a project's Cards (Show in Split, a double
 * click, a session shown from elsewhere): the cards close and `sessionId` shows
 * as the Split would. A session of another project opens in its own page, and
 * this one keeps its Cards for later.
 */
function leaveProjectCards(projectId, sessionId) {
  const session = sessionId ? (sessionMap.get(sessionId) || openSessions.get(sessionId)?.session) : null;
  const ours = !sessionId || projectForSession(session)?.project?.id === projectId;
  if (ours) setSessionsTabMode(projectId, 'split');
  closeSessionOverview('session');
  if (sessionId) { showSession(sessionId); return; }
  const project = (cachedProjectTree?.projects || []).find(p => p.id === projectId);
  if (project) showProjectSplit(project);
}

// ---- The bar ----

const SESSIONS_BAR_HTML = `
  <div class="sb-seg" role="group" aria-label="Show the sessions as">
    <button type="button" data-mode="split" title="The session in focus, with the sessions split beside it">Split</button>
    <button type="button" data-mode="cards" title="Every session of the project as a card, as in the Session Overview">Cards</button>
  </div>
  <div class="sb-tools sb-split-tools">
    <button type="button" class="sb-btn sb-add" title="Put another open session of the project beside the one in focus">+ Add to split</button>
  </div>
  <div class="sb-tools sb-cards-tools">
    <select class="session-filter-select sb-sort" aria-label="Sort by" title="Sort the cards"></select>
    <button type="button" class="sb-icon-btn sb-dir" title="Reverse order" aria-label="Reverse order" aria-pressed="false">&uarr;&darr;</button>
    <button type="button" class="sb-btn sb-view" aria-haspopup="dialog" aria-expanded="false" title="Search, filters, groups and layout of the cards">Filter &amp; view<span class="sb-badge" hidden></span></button>
    <button type="button" class="sb-btn sb-resort" title="Put the cards in the chosen order">Re-sort</button>
  </div>
  <span class="sb-spacer"></span>
  <div class="sb-session-tools" aria-label="The session in focus"></div>
  <button type="button" class="sb-btn sb-stop" title="Stop the project's running sessions" hidden></button>`;

function buildSessionsBar() {
  if (sessionsTab.bar || sessionsTabUnavailable()) return;
  const area = typeof terminalArea !== 'undefined' ? terminalArea : document.getElementById('terminal-area');
  if (!area) return;
  const bar = document.createElement('div');
  bar.id = 'sessions-bar';
  bar.innerHTML = SESSIONS_BAR_HTML;
  area.insertBefore(bar, area.firstChild);
  sessionsTab.bar = bar;
  const q = selector => bar.querySelector(selector);

  q('.sb-seg').addEventListener('click', e => {
    const mode = e.target.closest('button')?.dataset.mode;
    const project = sessionsBarProject();
    if (!mode || !project) return;
    if (mode === 'cards') showProjectCards(project);
    else showProjectSplit(project);
  });
  q('.sb-add').addEventListener('click', e => showAddToSplitMenu(e.currentTarget));
  // The bar is a project's: "Folder or project" is its folder alone.
  if (typeof SessionViewModel !== 'undefined') {
    q('.sb-sort').replaceChildren(...SessionViewModel.sortChoices(true).map(([value, label]) => new Option(label, value)));
  }
  q('.sb-sort').addEventListener('change', e => setOverviewPrefs({ sort: { by: e.target.value } }));
  q('.sb-dir').addEventListener('click', () => {
    setOverviewPrefs({ sort: { dir: ensureOverviewPrefs().sort.dir === 'asc' ? 'desc' : 'asc' } });
  });
  q('.sb-view').addEventListener('click', e => toggleSessionsViewPopover(e.currentTarget));
  q('.sb-resort').addEventListener('click', () => refreshSessionOverview({ resort: true }));
  q('.sb-stop').addEventListener('click', () => stopProjectSessions(sessionsBarProject()));
}

/** The project whose page is around its sessions now, or null. */
function sessionsBarProject() {
  if (typeof projectsUi === 'undefined' || !projectsUi.working) return null;
  return typeof selectedProject === 'function' ? selectedProject() : null;
}

/** The buttons of the session in focus: into the bar while it shows, back into #terminal-header after. */
function placeSessionsBarButtons(inBar) {
  const slot = sessionsTab.bar?.querySelector('.sb-session-tools');
  const controls = document.getElementById('terminal-header-controls');
  if (!slot || !controls) return;
  for (const id of SESSIONS_BAR_SESSION_BUTTONS) {
    const button = document.getElementById(id);
    if (!button) continue;
    if (inBar) {
      if (button.parentNode !== slot) slot.appendChild(button);
      continue;
    }
    if (button.parentNode === controls) continue;
    // Where #terminal-header has them: before the file browser's toggle (or Stop), in this order.
    const after = SESSIONS_BAR_SESSION_BUTTONS.slice(SESSIONS_BAR_SESSION_BUTTONS.indexOf(id) + 1)
      .map(other => document.getElementById(other)).find(el => el?.parentNode === controls);
    const before = after || document.getElementById('project-files-btn') || document.getElementById('terminal-stop-btn');
    controls.insertBefore(button, before && before.parentNode === controls ? before : null);
  }
}

/** enterWorking and leaveWorking's: the bar follows whether the project's page is around its sessions. */
function syncSessionsBar() {
  if (sessionsTabUnavailable()) return;
  if (!sessionsTab.bar) buildSessionsBar();
  const project = sessionsBarProject();
  if (!project) {
    placeSessionsBarButtons(false);
    closeSessionsViewPopover();
  }
  refreshSessionsBar();
}

/** The bar as the project and the view on screen are now. Cheap: called on every status poll. */
function refreshSessionsBar() {
  const bar = sessionsTab.bar;
  if (!bar) return;
  const project = sessionsBarProject();
  if (!project) return;
  // A button made after the bar showed (the catalog's, at a start) comes in too.
  placeSessionsBarButtons(true);
  const cards = projectCardsOpen(project);
  bar.classList.toggle('sb-cards', cards);
  for (const button of bar.querySelectorAll('.sb-seg button')) {
    const on = button.dataset.mode === (cards ? 'cards' : 'split');
    button.classList.toggle('active', on);
    button.setAttribute('aria-pressed', String(on));
  }
  bar.querySelector('.sb-add').disabled = addToSplitCandidates(project).length === 0;
  if (cards && typeof ensureOverviewPrefs === 'function') {
    const prefs = ensureOverviewPrefs();
    const sort = bar.querySelector('.sb-sort');
    if (document.activeElement !== sort) sort.value = prefs.sort.by;
    const dir = bar.querySelector('.sb-dir');
    dir.classList.toggle('active', prefs.sort.dir === 'asc');
    dir.setAttribute('aria-pressed', String(prefs.sort.dir === 'asc'));
    const active = sessionsViewChoicesOn(typeof overviewAppliedPrefs === 'function' ? overviewAppliedPrefs() : prefs);
    const badge = bar.querySelector('.sb-badge');
    badge.hidden = active === 0;
    badge.textContent = String(active);
  } else {
    closeSessionsViewPopover();
  }
  const running = projectRunningSessions(project);
  const stop = bar.querySelector('.sb-stop');
  stop.hidden = running.sessions.length === 0;
  stop.textContent = `Stop ${running.sessions.length} running`;
}

/** How many choices hide sessions or search them: the filters set, Include closed, a search. */
function sessionsViewChoicesOn(prefs) {
  const f = prefs.filters;
  let n = (f.status !== 'all') + (f.pinned !== 'all') + (f.clis.length > 0) + (f.period !== 'any') + !!f.place;
  if (prefs.includeClosed) n++;
  if (typeof overviewSearch !== 'undefined' && overviewSearch) n++;
  return n;
}

// ---- Add to split ----

/** The project's open sessions that are not on screen in the Split: the one in focus and its layout's panes. */
function addToSplitCandidates(project) {
  if (!project || projectCardsOpen(project)) return [];
  const focused = activeSessionId;
  const focusedSession = focused ? (sessionMap.get(focused) || openSessions.get(focused)?.session) : null;
  if (!focusedSession || projectForSession(focusedSession)?.project?.id !== project.id) return [];
  const shown = new Set([focused]);
  const tree = typeof tileState !== 'undefined' ? tileState.tree : null;
  if (tree && typeof tileIds === 'function' && tileIds(tree).includes(focused)) for (const id of tileIds(tree)) shown.add(id);
  return projectOpenSessions(project).filter(s => !shown.has(s.sessionId) && !openSessions.get(s.sessionId)?.shadow);
}

function showAddToSplitMenu(anchor) {
  const project = sessionsBarProject();
  const target = activeSessionId;
  const items = addToSplitCandidates(project).map(session => ({
    label: sessionTitle(session),
    onClick: () => { if (typeof placeTileSplit === 'function') placeTileSplit(target, session.sessionId); },
  }));
  if (!items.length) return;
  showContextMenu(items, { anchor });
}

// ---- Stop N running ----

/** The project's running sessions, mid-turn ones marked; never its tasks (the header's Tasks has those). */
function projectRunningSessions(project) {
  if (!project || typeof runningWorkInProject !== 'function') return { sessions: [], tasks: [], busy: [] };
  const { sessions, busy } = runningWorkInProject(project);
  return { sessions, tasks: [], busy };
}

async function stopProjectSessions(project) {
  const running = projectRunningSessions(project);
  if (!running.sessions.length) return;
  if (!await confirmStopWork(project, running)) return;
  await stopRunningWork(running);
  if (typeof refreshSidebar === 'function') refreshSidebar();
  refreshSessionsBar();
}

// ---- Filter & view: the overview's panel in a popover ----

function toggleSessionsViewPopover(anchor) {
  if (sessionsTab.viewPopover) { closeSessionsViewPopover(); return; }
  if (typeof showOverviewPanelIn !== 'function') return;
  const pop = document.createElement('div');
  pop.className = 'sb-view-popover';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Filter and view');
  const panel = document.createElement('div');
  panel.className = 'ovp-in-bar';
  pop.appendChild(panel);
  document.body.appendChild(pop);
  const view = pop.ownerDocument?.defaultView || window;
  const box = anchor.getBoundingClientRect();
  pop.style.top = `${Math.round(box.bottom + 6)}px`;
  pop.style.left = `${Math.round(Math.max(8, Math.min(box.left, view.innerWidth - pop.offsetWidth - 8)))}px`;
  pop.style.maxHeight = `${Math.max(200, Math.round(view.innerHeight - box.bottom - 24))}px`;
  sessionsTab.viewPopover = { pop, panel, anchor };
  anchor.setAttribute('aria-expanded', 'true');
  anchor.classList.add('active');
  showOverviewPanelIn(panel);
  // A press outside (the anchor toggles it itself) or Esc closes it.
  setTimeout(() => {
    if (sessionsTab.viewPopover?.pop !== pop) return;
    document.addEventListener('mousedown', onSessionsViewOutside, true);
    document.addEventListener('keydown', onSessionsViewKey, true);
  }, 0);
}

function onSessionsViewOutside(e) {
  const open = sessionsTab.viewPopover;
  if (!open || open.pop.contains(e.target) || open.anchor.contains(e.target)) return;
  // A menu the panel opened (a select's own list is native) is part of it.
  if (e.target.closest?.('.context-menu')) return;
  closeSessionsViewPopover();
}

function onSessionsViewKey(e) {
  if (e.key !== 'Escape' || !sessionsTab.viewPopover) return;
  e.stopPropagation();
  const anchor = sessionsTab.viewPopover.anchor;
  closeSessionsViewPopover();
  anchor.focus();
}

function closeSessionsViewPopover() {
  const open = sessionsTab.viewPopover;
  if (!open) return;
  sessionsTab.viewPopover = null;
  document.removeEventListener('mousedown', onSessionsViewOutside, true);
  document.removeEventListener('keydown', onSessionsViewKey, true);
  if (typeof hideOverviewPanelIn === 'function') hideOverviewPanelIn(open.panel);
  open.pop.remove();
  open.anchor.setAttribute('aria-expanded', 'false');
  open.anchor.classList.remove('active');
}

// ---- Drag a session into the split ----
// From a session's row in a project's drawer (the sidebar) or from a pane's
// header, onto a pane of the split or the session shown alone: the half under
// the pointer is lit (tileDropSide), and the drop puts the session there
// (placeTileDrop, tile-view.js). Only an open session (a live terminal, not in a
// window of its own) of the same project as the one it is dropped on.

const SESSION_DRAG_TYPE = 'application/x-switchboard-session';

/** Whether session `id` may be dropped beside `targetId`. */
function canDropSession(id, targetId) {
  if (!id || !targetId || id === targetId || typeof openSessions === 'undefined') return false;
  const entry = openSessions.get(id);
  if (!entry || entry.closed || entry.shadow) return false;
  const session = sessionMap.get(id) || entry.session;
  const target = sessionMap.get(targetId) || openSessions.get(targetId)?.session;
  if (!session || !target || session.archived) return false;
  const project = projectForSession(session)?.project?.id;
  return !!project && projectForSession(target)?.project?.id === project;
}

/** A drag starts with session `id` (a drawer's row, a pane's header); nothing starts for one that cannot go anywhere. */
function startSessionDrag(e, id) {
  const entry = id && typeof openSessions !== 'undefined' ? openSessions.get(id) : null;
  if (!entry || entry.closed || entry.shadow) {
    // A pane's header (a stopped session) has nothing to drag; a row may still reorder its group.
    if (e.currentTarget?.classList?.contains('tile-pane-header')) e.preventDefault();
    return;
  }
  sessionsTab.dragId = id;
  e.dataTransfer.setData(SESSION_DRAG_TYPE, id);
  if (!e.dataTransfer.getData('text/plain')) e.dataTransfer.setData('text/plain', sessionTitle(sessionMap.get(id) || entry.session));
  // A drawer's Pinned row also reorders its group: both are moves.
  e.dataTransfer.effectAllowed = 'move';
}

function sessionDropHint() {
  let hint = document.getElementById('session-drop-hint');
  if (!hint) {
    hint = document.createElement('div');
    hint.id = 'session-drop-hint';
    hint.hidden = true;
    document.body.appendChild(hint);
  }
  return hint;
}

function hideSessionDropHint() {
  const hint = document.getElementById('session-drop-hint');
  if (hint) hint.hidden = true;
}

/** The drop under the pointer: { targetId, side, rect } when this drag may go there, else null. */
function sessionDropAt(e) {
  const id = sessionsTab.dragId;
  if (!id || typeof tileDropTargetAt !== 'function') return null;
  const target = tileDropTargetAt(e.target);
  if (!target?.rect || !canDropSession(id, target.id)) return null;
  const side = tileDropSide(target.rect, { x: e.clientX, y: e.clientY });
  return side ? { targetId: target.id, side, rect: tileDropRect(target.rect, side) } : null;
}

/** A session's drag over the terminals: theirs to place, never a file for the terminal under it to paste. */
function isSessionDragOverTerminals(e) {
  return !!sessionsTab.dragId && !!e.dataTransfer?.types?.includes(SESSION_DRAG_TYPE)
    && !!e.target?.closest?.('#terminals');
}

/** dragenter and dragleave over the terminals stop here: a terminal would mark itself as a file drop. */
function onSessionDragPass(e) {
  if (isSessionDragOverTerminals(e)) e.stopPropagation();
}

function onSessionDragOver(e) {
  if (!isSessionDragOverTerminals(e)) { if (sessionsTab.dragId) hideSessionDropHint(); return; }
  e.stopPropagation();
  const drop = sessionDropAt(e);
  if (!drop) { hideSessionDropHint(); return; }
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  const hint = sessionDropHint();
  Object.assign(hint.style, {
    left: `${drop.rect.x}px`, top: `${drop.rect.y}px`, width: `${drop.rect.width}px`, height: `${drop.rect.height}px`,
  });
  hint.hidden = false;
}

function onSessionDrop(e) {
  if (!isSessionDragOverTerminals(e)) {
    // Dropped anywhere else (a drawer's Pinned row reorders on its own): the drag is over.
    if (sessionsTab.dragId) setTimeout(endSessionDrag, 0);
    return;
  }
  e.stopPropagation();
  const drop = sessionDropAt(e);
  const id = sessionsTab.dragId;
  endSessionDrag();
  if (!drop) return;
  e.preventDefault();
  placeTileDrop(drop.targetId, id, drop.side);
}

function endSessionDrag() {
  sessionsTab.dragId = null;
  hideSessionDropHint();
  disarmSessionRowDrag();
}

/** The pointer left the window during a drag: no half is lit. */
function onSessionDragLeaveWindow(e) {
  if (sessionsTab.dragId && !e.relatedTarget) hideSessionDropHint();
}

/**
 * A press on a row of an open session in a project's drawer makes it draggable,
 * for this press only: the press ending (mouseup, or the drag's end) puts it back.
 * A Pinned row is draggable anyway, to reorder its group.
 */
function armSessionRowDrag(e) {
  if (e.button !== 0) return;
  const row = e.target.closest?.('#sidebar .pane-session[data-session-id]');
  if (!row || e.target.closest('button')) return;
  const entry = openSessions.get(row.dataset.sessionId);
  if (entry && !entry.closed && !entry.shadow && !row.draggable) {
    row.draggable = true;
    sessionsTab.armedRow = row;
  }
}

function disarmSessionRowDrag() {
  const row = sessionsTab.armedRow;
  sessionsTab.armedRow = null;
  if (row && !row.dataset.orderGroup) row.draggable = false;
}

function onSessionRowDragStart(e) {
  const row = e.target.closest?.('#sidebar .pane-session[data-session-id]');
  if (row) startSessionDrag(e, row.dataset.sessionId);
}

if (typeof document !== 'undefined' && typeof window !== 'undefined' && window.api) {
  document.addEventListener('DOMContentLoaded', () => {
    if (sessionsTabUnavailable()) return;
    buildSessionsBar();
    document.addEventListener('mousedown', armSessionRowDrag, true);
    document.addEventListener('mouseup', disarmSessionRowDrag, true);
    document.addEventListener('dragstart', onSessionRowDragStart);
    // Before the terminals' own drop handling (files dropped as paths).
    document.addEventListener('dragenter', onSessionDragPass, true);
    document.addEventListener('dragleave', onSessionDragPass, true);
    document.addEventListener('dragleave', onSessionDragLeaveWindow);
    document.addEventListener('dragover', onSessionDragOver, true);
    document.addEventListener('drop', onSessionDrop, true);
    document.addEventListener('dragend', endSessionDrag, true);
  }, { once: true });
}
