// --- A session that is not running: its messages, and Resume ---
// A click on a session (selectSession) opens its terminal when it runs. When it
// is stopped or archived nothing starts: the message viewer (jsonl-viewer.js)
// shows its last messages, with a bar under them to resume it, resume it with
// options or fork it, as the phone's session page does. "View messages" is the
// same viewer with the whole conversation, and without the bar.
//
// At the top of the messages, with more before them, a button floats over the
// bar, where there is room to slide up from it: a click loads 10, and held and
// slid up it goes through the choices (earlier-messages.js, shared with the phone).
//
// Depends on: earlierChoices, earlierChoiceAt, earlierLabel (earlier-messages.js);
// openJsonlViewer, isJsonlViewCurrent, renderJsonlEntries (jsonl-viewer.js);
// openSession, unarchiveSession, clearNotifications, openSessions, sessionMap,
// activePtyIds, jsonlViewerBody, jsonlSearch (app.js, jsonl-viewer.js);
// showResumeSessionDialog (dialogs.js); forkSessionInPlace (projects-view.js);
// cliCanFork (utils.js). All are looked up when called.

// The entries of a first look, as on the phone (useTranscript.ts).
const STOPPED_FIRST_ENTRIES = 500;
// This close to the top of the messages, the button shows.
const STOPPED_TOP_PX = 120;

// What the viewer shows, or null when it shows no stopped session. A new one
// for each: what is still on its way for an older one is dropped.
let stoppedView = null;
// The sessions last shown this way, so a project's Session tab can bring one back.
const stoppedShown = new Set();
let sessionSelection = 0;
let stoppedBound = false;

const stoppedEl = id => document.getElementById(id);

// ---- What a click does ----

/** Whether a session runs: its terminal is here, or main says so (it may have none here yet, and activePtyIds can be seconds old). */
async function isSessionLive(sessionId) {
  const entry = openSessions.get(sessionId);
  if (entry && !entry.closed) return true;
  try {
    return (await window.api.getActiveSessions()).includes(sessionId);
  } catch (err) {
    console.warn('[sessions] Could not ask which sessions run:', err);
    return activePtyIds.has(sessionId);
  }
}

/**
 * A session was picked (its row, a search result, its notification): a running
 * one opens, a stopped or archived one shows its messages and does not start.
 * A plain terminal has none, and opens.
 */
async function selectSession(session) {
  const selection = ++sessionSelection;
  const opens = session.type === 'terminal' || (!session.archived && await isSessionLive(session.sessionId));
  // Another one was picked while main answered.
  if (selection !== sessionSelection) return;
  if (opens) {
    stoppedShown.delete(session.sessionId);
    await openSession(session);
  } else {
    await showStoppedSession(session);
  }
}

/** Whether a session was last shown by its messages, and has not run since. */
function stoppedSessionShown(sessionId) {
  const entry = openSessions.get(sessionId);
  return stoppedShown.has(sessionId) && (!entry || !!entry.closed);
}

// ---- The panel ----

async function showStoppedSession(session) {
  bindStoppedSession();
  const request = openJsonlViewer(session);
  const view = {
    session, request, entries: [], before: 0, earlier: 0, choice: 0, press: null,
    loading: false, resuming: false, running: false, error: '',
  };
  stoppedView = view;
  stoppedShown.add(session.sessionId);
  clearNotifications(session.sessionId);
  paintStoppedSession();

  let result;
  try {
    result = await window.api.readSessionTail(session.sessionId, STOPPED_FIRST_ENTRIES);
  } catch (err) {
    result = { error: err.message };
  }
  if (!isStoppedViewCurrent(view)) return;
  // One that never wrote its transcript has no messages; it can still be resumed.
  if (result.error && result.error !== 'Session not found in cache') {
    jsonlViewerBody.innerHTML = '<div class="plans-empty">Error loading messages: ' + escapeHtml(result.error) + '</div>';
    jsonlSearch?.refresh();
    return;
  }
  view.entries = result.entries || [];
  view.before = result.before || 0;
  view.earlier = result.earlier || 0;
  renderJsonlEntries(view.entries);
  jsonlViewerBody.scrollTop = jsonlViewerBody.scrollHeight;
  jsonlSearch?.refresh();
  paintStoppedSession();
}

function isStoppedViewCurrent(view) {
  return view === stoppedView && isJsonlViewCurrent(view.request, view.session);
}

/** The viewer is about to show something else (openJsonlViewer). */
function hideStoppedSession() {
  stoppedView = null;
  paintStoppedSession();
}

/** Which sessions run was read again (app.js): one started elsewhere, the phone say, can be opened. */
function syncStoppedSession() {
  if (!stoppedView) return;
  stoppedView.running = activePtyIds.has(stoppedView.session.sessionId);
  paintStoppedSession();
}

/** The session as the lists have it now (renamed, taken out of the archive). */
function stoppedSessionNow() {
  return sessionMap.get(stoppedView.session.sessionId) || stoppedView.session;
}

function paintStoppedSession() {
  stoppedEl('stopped-session').hidden = !stoppedView;
  paintLoadEarlier();
  if (!stoppedView) return;
  const { running, resuming, error } = stoppedView;
  const session = stoppedSessionNow();
  const archived = !!session.archived;
  stoppedEl('stopped-state').textContent = archived ? 'Archived' : running ? 'Running' : 'Not running';
  stoppedEl('stopped-error').textContent = error;
  const resume = stoppedEl('stopped-resume');
  resume.textContent = archived ? 'Unarchive & resume' : running ? 'Open' : 'Resume';
  resume.disabled = resuming;
  const options = stoppedEl('stopped-options');
  options.hidden = running && !archived;
  options.disabled = resuming;
  const fork = stoppedEl('stopped-fork');
  fork.hidden = !cliCanFork(session.runtime);
  fork.disabled = resuming;
}

/** Start the session, out of the archive first: the button said so, so nothing is asked. */
async function resumeStoppedSession(session, options) {
  const view = stoppedView;
  if (!view || view.resuming) return;
  view.resuming = true;
  view.error = '';
  paintStoppedSession();
  try {
    if (session.archived && !await unarchiveSession(session)) return;
    // Ends with showSession, which takes the viewer's place.
    const result = await openSession(session, options);
    if (result?.error) view.error = result.error;
    else stoppedShown.delete(session.sessionId);
  } catch (err) {
    console.warn(`[sessions] Could not resume the session ${session.sessionId}:`, err);
    view.error = err.message;
  } finally {
    view.resuming = false;
    if (view === stoppedView) paintStoppedSession();
  }
}

// ---- Earlier messages ----

/** Put the `count` messages before the ones shown above them; what is on screen stays where it is. */
async function loadEarlierMessages(count) {
  const view = stoppedView;
  if (!view || view.loading || !view.earlier) return;
  view.loading = true;
  view.error = '';
  paintStoppedSession();
  let result;
  try {
    result = await window.api.readSessionBefore(view.session.sessionId, view.before, count);
  } catch (err) {
    result = { error: err.message };
  }
  view.loading = false;
  if (!isStoppedViewCurrent(view)) return;
  if (result.error) {
    view.error = result.error;
  } else {
    view.entries = [...result.entries, ...view.entries];
    view.before = result.before;
    view.earlier = result.earlier;
    view.choice = 0;
    // All of them again: a tool call now above may have its result further down.
    const fromBottom = jsonlViewerBody.scrollHeight - jsonlViewerBody.scrollTop;
    renderJsonlEntries(view.entries);
    jsonlViewerBody.scrollTop = jsonlViewerBody.scrollHeight - fromBottom;
    jsonlSearch?.refresh();
  }
  paintStoppedSession();
}

function paintLoadEarlier() {
  const view = stoppedView;
  const shown = !!view && view.earlier > 0 && (view.loading || !!view.press || jsonlViewerBody.scrollTop < STOPPED_TOP_PX);
  stoppedEl('load-earlier').hidden = !shown;
  const bubble = stoppedEl('load-earlier-bubble');
  bubble.hidden = !shown || !view.press;
  if (!shown) return;
  const { press } = view;
  const choices = earlierChoices(view.earlier);
  const count = press ? press.count : choices[Math.min(view.choice, choices.length - 1)];
  stoppedEl('load-earlier-btn').disabled = view.loading;
  stoppedEl('load-earlier-label').textContent = view.loading ? 'Loading…' : count === null ? 'Release to cancel' : earlierLabel(count);
  if (!press) return;
  bubble.textContent = count === null ? '×' : String(count);
  bubble.style.transform = `translate(-50%, ${Math.min(0, -press.up)}px)`;
}

function bindStoppedSession() {
  if (stoppedBound) return;
  stoppedBound = true;
  stoppedEl('stopped-resume').addEventListener('click', () => { if (stoppedView) resumeStoppedSession(stoppedSessionNow()); });
  stoppedEl('stopped-options').addEventListener('click', () => { if (stoppedView) showResumeSessionDialog(stoppedSessionNow(), resumeStoppedSession); });
  stoppedEl('stopped-fork').addEventListener('click', () => { if (stoppedView) forkSessionInPlace(stoppedSessionNow()); });
  jsonlViewerBody.addEventListener('scroll', paintLoadEarlier);
  bindLoadEarlier(stoppedEl('load-earlier-btn'));
}

function bindLoadEarlier(button) {
  const movePress = (event) => {
    const { press, earlier } = stoppedView;
    press.up = press.from - event.clientY;
    press.count = earlierChoiceAt(earlierChoices(earlier), press.up);
    paintLoadEarlier();
  };
  const endPress = () => {
    if (!stoppedView?.press) return;
    stoppedView.press = null;
    paintLoadEarlier();
  };
  button.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !stoppedView || stoppedView.loading) return;
    // The pointer stays the button's wherever it goes.
    button.setPointerCapture(event.pointerId);
    stoppedView.choice = 0;
    stoppedView.press = { from: event.clientY, up: 0, count: null };
    movePress(event);
  });
  button.addEventListener('pointermove', (event) => { if (stoppedView?.press) movePress(event); });
  button.addEventListener('pointerup', (event) => {
    if (!stoppedView?.press) return;
    movePress(event);
    const { count } = stoppedView.press;
    endPress();
    if (count) loadEarlierMessages(count);
  });
  button.addEventListener('pointercancel', endPress);
  button.addEventListener('lostpointercapture', endPress);
  // Enter and Space make a click with no detail; a pointer's click has already loaded.
  button.addEventListener('click', (event) => {
    if (event.detail !== 0 || !stoppedView) return;
    const choices = earlierChoices(stoppedView.earlier);
    if (choices.length) loadEarlierMessages(choices[Math.min(stoppedView.choice, choices.length - 1)]);
  });
  button.addEventListener('keydown', (event) => {
    if (!stoppedView) return;
    if (event.key === 'Escape' && stoppedView.press) {
      endPress();
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const last = earlierChoices(stoppedView.earlier).length - 1;
      stoppedView.choice = Math.max(0, Math.min(stoppedView.choice + (event.key === 'ArrowUp' ? 1 : -1), last));
      paintLoadEarlier();
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  });
}
