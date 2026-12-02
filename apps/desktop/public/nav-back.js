// nav-back.js — the mouse's back button goes back through the screens of the
// main area: the session on show, a project's page and its tab, a plan, the
// Settings page, the Task Manager, a sidebar tab. It acts with the pointer to
// the right of the sidebar; over the sidebar the button does nothing.
//
// nav-history.js keeps the list of screens, and the Mouse Back Button Steps
// setting says how long it may grow (0 turns the button off). This file reads
// the screen on show from the renderer's own state, records it after anything
// changed it (noteScreen, called where a screen opens, and after a click), and
// brings an earlier one back by calling the same openers a click would.
//
// Depends on app.js: activeTab, activeSessionId, openSessions, cachedPlans,
// showSession, restoreTerminalArea; on projects-view.js: projectsUi,
// projectNavigation, setProjectTab, selectProject, findTreeProject,
// showProjectHome; on plans-memory-view.js: openPlan, currentPlanFilename; on
// settings-panel.js and process-viewer.js: openSettingsViewer and the closers.
// Everything is read when a screen is recorded or brought back, never at load.

(function () {
  // A project's window (project-window.js) and a session's window
  // (session-window.js) have one page and no sidebar.
  if (typeof PROJECT_WINDOW !== 'undefined' && PROJECT_WINDOW) return;
  if (typeof SESSION_WINDOW !== 'undefined' && SESSION_WINDOW) return;

  const history = NavHistory.createNavHistory();
  // After a click the screen may need a moment to settle (a page opens after
  // reading its settings); the record waits for it.
  const SETTLE_MS = 80;
  let settleTimer = null;

  function shown(id) {
    const el = document.getElementById(id);
    return !!el && el.style.display !== 'none' && el.style.display !== '';
  }

  /** The screen on show, as an entry for the history: { key, ... }. */
  function currentScreen() {
    if (shown('settings-viewer')) {
      const el = document.getElementById('settings-viewer');
      const scope = el.dataset.scope || 'global';
      const projectPath = el.dataset.projectPath || '';
      return { key: `settings:${scope}:${projectPath}`, page: 'settings', scope, projectPath };
    }
    if (shown('process-viewer')) return { key: 'process', page: 'process' };
    switch (activeTab) {
      case 'sessions': {
        const sessionId = activeSessionId && openSessions.has(activeSessionId) ? activeSessionId : null;
        return { key: `sessions:${sessionId || ''}`, tab: 'sessions', sessionId };
      }
      case 'projects': {
        const projectId = projectsUi.selectedProjectId;
        if (!projectId) return { key: 'projects:', tab: 'projects', projectId: null };
        const state = projectNavigation(projectId);
        const projectTab = state.tab;
        const sessionId = projectTab === 'session' ? state.sessionId || null : null;
        return { key: `projects:${projectId}:${projectTab}:${sessionId || ''}`, tab: 'projects', projectId, projectTab, sessionId };
      }
      case 'plans': {
        const filename = shown('plan-viewer') && currentPlanFilename ? currentPlanFilename : null;
        return { key: `plans:${filename || ''}`, tab: 'plans', filename };
      }
      default:
        return { key: activeTab, tab: activeTab };
    }
  }

  function record() {
    settleTimer = null;
    try { history.record(currentScreen()); } catch {}
  }

  /** The main area may have changed: record what it shows, once it settles. */
  function noteScreen() {
    if (history.depth === 0 || history.going) return;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(record, SETTLE_MS);
  }

  const tabButton = tab => document.querySelector(`.sidebar-tab[data-tab="${tab}"]`);

  /** Brings an earlier screen back. Answers false when it is gone (a closed session, a removed project). */
  async function restoreScreen(screen) {
    if (shown('settings-viewer') && typeof closeSettingsViewer === 'function') closeSettingsViewer();
    if (shown('process-viewer') && typeof closeProcessViewer === 'function') closeProcessViewer();

    if (screen.page === 'settings') {
      await openSettingsViewer(screen.scope, screen.projectPath || undefined);
      return true;
    }
    if (screen.page === 'process') {
      openProcessViewer();
      return true;
    }

    switch (screen.tab) {
      case 'sessions':
        if (screen.sessionId && !openSessions.has(screen.sessionId)) return false;
        break;
      case 'projects':
        if (screen.projectId && !findTreeProject(screen.projectId)) return false;
        if (screen.projectTab === 'session' && !(screen.sessionId && openSessions.has(screen.sessionId))) return false;
        break;
      case 'plans':
        if (screen.filename && !cachedPlans.some(plan => plan.filename === screen.filename)) return false;
        break;
    }

    if (activeTab !== screen.tab) tabButton(screen.tab)?.click();

    switch (screen.tab) {
      case 'sessions':
        if (screen.sessionId) showSession(screen.sessionId);
        else restoreTerminalArea();
        break;
      case 'projects':
        if (!screen.projectId) { showProjectHome(); break; }
        // The page and, on its Session tab, the session it shows.
        setProjectTab(screen.projectId, screen.projectTab);
        if (screen.sessionId) projectNavigation(screen.projectId).sessionId = screen.sessionId;
        selectProject(screen.projectId);
        break;
      case 'plans':
        if (screen.filename) await openPlan(cachedPlans.find(plan => plan.filename === screen.filename));
        break;
    }
    return true;
  }

  async function goBack() {
    if (!history.canBack()) return false;
    // What is on show now may not be recorded yet.
    clearTimeout(settleTimer);
    record();
    const target = await history.back(restoreScreen);
    if (target) history.settle(currentScreen());
    return !!target;
  }

  // --- The mouse: the back button (4th button), pointer to the right of the sidebar ---

  const BACK_BUTTON = 3;

  function rightOfSidebar(event) {
    const sidebar = document.getElementById('sidebar');
    if (!sidebar) return true;
    return event.clientX >= sidebar.getBoundingClientRect().right;
  }

  // In the capture phase, before a terminal (xterm) or a page sees the button.
  function onMouseButton(event) {
    if (event.button !== BACK_BUTTON || !rightOfSidebar(event)) return;
    if (history.depth === 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === 'mouseup') goBack();
  }
  for (const type of ['mousedown', 'mouseup', 'auxclick']) window.addEventListener(type, onMouseButton, true);

  // A click can change the screen without any opener of ours running (a
  // Close button, a tab of a page): look again after it.
  document.addEventListener('click', noteScreen, true);

  // --- The setting ---

  function applyDepth(value) {
    history.setDepth(value);
    if (history.depth > 0 && !history.size) noteScreen();
  }
  window.api?.getSetting?.('global').then(global => {
    if (global && global.navBackDepth !== undefined) applyDepth(global.navBackDepth);
    else noteScreen();
  }).catch(() => noteScreen());
  window.api?.onGlobalSettingsChanged?.(({ settings, changed }) => {
    if ((changed || []).includes('navBackDepth')) applyDepth(settings && settings.navBackDepth);
  });

  window.NavBack = { noteScreen, goBack, history };
  window.noteScreen = noteScreen;
})();
