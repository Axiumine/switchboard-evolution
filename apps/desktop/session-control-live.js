// How Switchboard's tools (session-control.js) follow live sessions: the id a
// session has now, its state, and the calls that wait for it.
//
// Everything here is kept in memory only. After a restart the database and the
// live sessions have the current ids, and a session herdr-core kept running
// counts as having worked.

const ID_CHANGES = new Set(['session-detected', 'session-forked']);
const WORK = new Set(['cli-busy-state', 'cli-subagent-state']);
const FOLLOWED = new Set([...ID_CHANGES, ...WORK, 'terminal-notification', 'process-exited']);

/** Is a session, as `look` sees it, what a wait is for? A question asked before any work is not. */
function isDone({ state, hasWorked }, until) {
  if (state === 'exited' || state === 'closed') return true;
  return until === 'idle' && hasWorked && (state === 'idle' || state === 'waiting');
}

/** `liveState(id)` is the session-states.js entry of a live session's current id, or null. */
function createLiveSessions({ liveState, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const newIds = new Map(); // old id → the id its session has now, however many changes ago
  const followed = new Set(); // what `follow` returned and is not released yet
  const started = new Set(); // sessions this run started that have not ended
  const worked = new Set(); // sessions seen at work that have not ended
  const rechecks = new Set(); // one function for each wait in progress

  /**
   * The id a session has now, given any id it had. An id that is live is never
   * an old one: the user may reopen a session under an id that another one
   * left. From then on the id is that session's, also once it closes.
   */
  function currentId(id) {
    if (newIds.has(id) && liveState(id)) newIds.delete(id);
    return newIds.get(id) ?? id;
  }

  /**
   * Keep up with a session while a call runs: `id` is always its current one,
   * even if another session is opened under its old id in the meantime.
   */
  function follow(givenId) {
    const session = { id: currentId(givenId), release: () => { followed.delete(session); } };
    followed.add(session);
    return session;
  }

  // Every old id leads straight to the current one and the current one leads
  // nowhere, so there are no chains to follow and no cycles.
  function changeId(from, to) {
    if (!from || !to || from === to) return;
    for (const [oldId, id] of newIds) if (id === from) newIds.set(oldId, to);
    newIds.set(from, to);
    newIds.delete(to);
    for (const session of followed) if (session.id === from) session.id = to;
    for (const known of [started, worked]) if (known.delete(from)) known.add(to);
  }

  function isRunning(id) {
    const session = liveState(id);
    return !!session && !session.exited;
  }

  /** Remember that this run started a session; returns its current id. It may have ended already. */
  function noteStarted(launchedId) {
    const id = currentId(launchedId);
    if (isRunning(id)) started.add(id);
    return id;
  }

  /**
   * A session's state, and whether it has worked since it opened. Only one this
   * run started, or that still waits for its real id, can be yet to work: for
   * any other (one herdr-core kept, say) its first work may be long past, and
   * waiting for it would never end.
   */
  function look(id) {
    const session = liveState(id);
    if (!session) return { state: 'closed', hasWorked: true };
    if (session.exited) return { state: 'exited', hasWorked: true };
    const working = session.busy || session.subagents;
    if (working) worked.add(id);
    const hasWorked = worked.has(id) || !(started.has(id) || session.starting);
    if (session.attention) return { state: 'waiting', hasWorked };
    if (working) return { state: 'working', hasWorked };
    return { state: hasWorked ? 'idle' : 'starting', hasWorked };
  }

  function stateOf(id) {
    return look(id).state;
  }

  /**
   * Wait until at least one of these sessions is done, or the time is up:
   * { done: [{ sessionId, state }], pending: [id], timedOut }, with current ids
   * and each session once. Resolves null when `signal` is aborted.
   */
  function waitFor(ids, { until, seconds, signal }) {
    const targets = ids.map(id => follow(id));

    function check() {
      const currentIds = [...new Set(targets.map(target => target.id))];
      const sessions = currentIds.map(sessionId => ({ sessionId, ...look(sessionId) }));
      const done = sessions.filter(session => isDone(session, until));
      return {
        done: done.map(({ sessionId, state }) => ({ sessionId, state })),
        pending: sessions.filter(session => !done.includes(session)).map(session => session.sessionId),
        timedOut: done.length === 0,
      };
    }

    return new Promise((resolve, reject) => {
      let timer = null;
      const end = (settle, value) => {
        clearTimer(timer);
        signal?.removeEventListener('abort', onAbort);
        rechecks.delete(recheck);
        for (const target of targets) target.release();
        settle(value);
      };
      // An error ends this wait only: it must not reach the event or the timer.
      const endIf = (isOver) => {
        try {
          const result = check();
          if (isOver(result)) end(resolve, result);
        } catch (err) {
          end(reject, err);
        }
      };
      const recheck = () => endIf(result => result.done.length > 0);
      const onAbort = () => end(resolve, null);

      if (signal?.aborted) { onAbort(); return; }
      signal?.addEventListener('abort', onAbort);
      rechecks.add(recheck);
      timer = setTimer(() => endIf(() => true), seconds * 1000);
      recheck();
    });
  }

  /** Every event of the app (broadcast.js) comes through here; most are not about this. */
  function onEvent(channel, args = []) {
    if (!FOLLOWED.has(channel)) return;
    const [id, value] = args;
    if (ID_CHANGES.has(channel)) {
      changeId(id, value);
    } else {
      const current = currentId(id);
      if (WORK.has(channel) && value) worked.add(current);
      // Sent under two ids for one session, and the old one may be another's by
      // now. What ended is forgotten: reopened, it is not one we started.
      if (channel === 'process-exited' && !isRunning(current)) {
        started.delete(current);
        worked.delete(current);
      }
    }
    for (const recheck of [...rechecks]) recheck();
  }

  return { currentId, follow, isRunning, noteStarted, stateOf, waitFor, onEvent };
}

module.exports = { createLiveSessions };
