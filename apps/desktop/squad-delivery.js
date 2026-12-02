// The line that wakes a session of a squad when a message is sent to it
// (design 8): "switchboard: message 0007 from reviewer. Run the read_messages
// tool." Only the number and the sender: the message stays in its file
// (squad-store.js), and the session reads it with read_messages.
//
// Claude and Codex get the line in their terminal, as typed: only while the
// session is open, idle, waits for no one and has no draft of the user's
// (text typed since the last Enter, Ctrl-C or Ctrl-U), and 1500 ms after it
// became idle, since Claude may say that it waits for the user just after its
// title says idle. Enter follows 80 ms later, as the app sends a line. If the
// session has not gone to work 8000 ms later, the line is typed once more;
// then not again until the session is next idle.
//
// OpenCode never gets anything in its terminal, not even when its service
// fails: there the line could join a draft, answer a permission request or a
// question. It is sent through the service, to an open session that is idle
// for its terminal and for the service (confirmIdle), whatever the user is
// typing, which the service does not touch. Each wake has its own message id:
// OpenCode keeps one message per id, so after an answer that did not come the
// message is looked for (findPrompt), and sent again with the same id only
// when it is missing. One that was not sent waits for the next idle.
//
// A session has one wake at most: a newer one takes its place, since
// read_messages reads every message the session has not read.

const IDLE_DELAY_MS = 1500;
const ENTER_AFTER_MS = 80;
const CHECK_AFTER_MS = 8000;
const TERMINAL_TRIES = 2;

// What keys send that is not text: arrows, a window's focus reports, the marks around a paste.
const ESCAPES = /\x1b(?:\[[0-?]*[ -/]*[@-~]|O.|[^[O])/g;
const CLOSES_DRAFT = new Set(['\r', '\x03', '\x15']);

/** Is a draft open after the user typed `data`? */
function draftAfter(isOpen, data) {
  let open = isOpen;
  for (const char of String(data).replace(ESCAPES, '')) {
    if (CLOSES_DRAFT.has(char)) open = false;
    else if (char >= ' ' && char !== '\x7f') open = true;
  }
  return open;
}

const isReady = state => !!state?.live && !state.exited && !state.busy && !state.attention;

/**
 *   stateOf(id)        a session by its current id: { live, busy, attention, exited,
 *                      channel: 'terminal' | 'api' }, or null
 *   write(id, data)    types into its terminal
 *   confirmIdle(id)    resolves true when OpenCode's service says it is idle
 *   sendPrompt(id, line, messageId)  resolves 'sent', 'failed' or 'unknown'
 *   findPrompt(id, messageId)        resolves 'found', 'missing' or 'unknown'
 *   newMessageId()     a new id for a message in OpenCode
 *   setTimer, clearTimer  setTimeout and clearTimeout, unless a test says otherwise
 * Returns:
 *   enqueue(id, line)        the wake of a message
 *   onStateChange(id)        on every event that may change a session's state
 *   onUserInput(id, data)    what the user typed into the session, from the window or a phone
 *   rekey(from, to)          the session has another id now
 */
function createSquadDelivery({
  stateOf, write, confirmIdle, sendPrompt, findPrompt, newMessageId, setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  const waiting = new Map(); // session id → its wake
  const drafts = new Set(); // sessions with text typed and not sent

  const isCurrent = wake => waiting.get(wake.id) === wake;

  function drop(id) {
    const wake = waiting.get(id);
    if (!wake) return;
    clearTimer(wake.timer);
    clearTimer(wake.check);
    waiting.delete(id);
  }

  /** Give it in 1500 ms, if the session is still ready then. */
  function later(wake) {
    clearTimer(wake.timer);
    wake.timer = setTimer(() => {
      wake.timer = null;
      give(wake);
    }, IDLE_DELAY_MS);
  }

  function enqueue(sessionId, line) {
    drop(sessionId);
    const state = stateOf(sessionId);
    if (!state?.live) return;
    const wake = {
      id: sessionId, line, wasReady: isReady(state), tries: 0, timer: null, check: null, isSending: false,
      messageId: null, isLost: false,
    };
    waiting.set(sessionId, wake);
    if (wake.wasReady) later(wake);
  }

  function give(wake) {
    if (!isCurrent(wake) || wake.isSending || wake.check) return;
    const state = stateOf(wake.id);
    if (!state?.live) {
      drop(wake.id);
      return;
    }
    if (!isReady(state)) return;
    if (state.channel === 'api') send(wake);
    else if (!drafts.has(wake.id)) type(wake);
  }

  // --- Claude and Codex: the terminal ---

  function type(wake) {
    wake.tries += 1;
    write(wake.id, wake.line);
    setTimer(() => write(wake.id, '\r'), ENTER_AFTER_MS);
    wake.check = setTimer(() => {
      wake.check = null;
      if (wake.tries < TERMINAL_TRIES) give(wake);
    }, CHECK_AFTER_MS);
  }

  // --- OpenCode: its service ---

  async function send(wake) {
    wake.isSending = true;
    let isSent = false;
    try {
      isSent = await sendThrough(wake);
    } catch {
      // Not sent, as far as anyone knows: it waits for the next idle.
    }
    wake.isSending = false;
    if (isSent && isCurrent(wake)) drop(wake.id);
  }

  /** Whether OpenCode has the message now. */
  async function sendThrough(wake) {
    // Checking and sending are two steps: what the terminal says is read again in between.
    if (!(await confirmIdle(wake.id)) || !isCurrent(wake) || !isReady(stateOf(wake.id))) return false;
    if (wake.isLost) {
      const found = await findPrompt(wake.id, wake.messageId);
      if (found !== 'missing') return found === 'found';
    } else {
      wake.messageId = newMessageId();
    }
    let result = await sendPrompt(wake.id, wake.line, wake.messageId);
    if (result === 'unknown') {
      const found = await findPrompt(wake.id, wake.messageId);
      if (found === 'found') return true;
      if (found === 'missing') result = await sendPrompt(wake.id, wake.line, wake.messageId);
    }
    wake.isLost = result === 'unknown';
    return result === 'sent';
  }

  // --- What happens to the session ---

  function onStateChange(sessionId) {
    const state = stateOf(sessionId);
    if (!state?.live) {
      drop(sessionId);
      drafts.delete(sessionId);
      return;
    }
    const wake = waiting.get(sessionId);
    if (!wake) return;
    // At work after its line was typed: the line was taken.
    if (state.busy && wake.check) {
      drop(sessionId);
      return;
    }
    const ready = isReady(state);
    if (ready === wake.wasReady) return;
    wake.wasReady = ready;
    if (!ready) {
      clearTimer(wake.timer);
      wake.timer = null;
      return;
    }
    wake.tries = 0;
    later(wake);
  }

  function onUserInput(sessionId, data) {
    const wasOpen = drafts.has(sessionId);
    const isOpen = draftAfter(wasOpen, data);
    if (isOpen === wasOpen) return;
    if (isOpen) {
      drafts.add(sessionId);
      return;
    }
    drafts.delete(sessionId);
    const wake = waiting.get(sessionId);
    if (wake?.wasReady) later(wake);
  }

  function rekey(from, to) {
    if (!from || !to || from === to) return;
    const wake = waiting.get(from);
    if (wake) {
      waiting.delete(from);
      drop(to);
      wake.id = to;
      waiting.set(to, wake);
    }
    if (drafts.delete(from)) drafts.add(to);
  }

  return { enqueue, onStateChange, onUserInput, rekey };
}

module.exports = { createSquadDelivery, IDLE_DELAY_MS, ENTER_AFTER_MS, CHECK_AFTER_MS };
