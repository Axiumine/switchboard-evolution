// How Switchboard's tools (session-control.js) follow live sessions: the id a
// session has now, its state, and the calls that wait for it.
//
// Everything here is kept in memory only. After a restart the database and the
// live sessions have the current ids, and a session herdr-core kept running
// counts as having worked.
//
// An OpenCode session's terminal can miss a subagent's work or question, and
// its agent runs in OpenCode's service: a wait for "idle" also asks the service
// (agentState, design 5c) before it calls such a session done.

const ID_CHANGES = new Set(['session-detected', 'session-forked']);
const WORK = new Set(['cli-busy-state', 'cli-subagent-state']);
const FOLLOWED = new Set([...ID_CHANGES, ...WORK, 'terminal-notification', 'process-exited']);
// How soon the service is asked again when it said that a session works, or did not answer.
const AGENT_RECHECK_MS = 2000;

/** Is a session, as `look` sees it, what a wait is for? A question asked before any work is not. */
function isDone({ state, hasWorked }, until) {
  if (state === 'exited' || state === 'closed') return true;
  return until === 'idle' && hasWorked && (state === 'idle' || state === 'waiting');
}

/**
 * The service's answer applied to what the terminal says, for a wait: the
 * session as done, or null while it is not. Null from the service (no service
 * at all) leaves the terminal to say it; an error is never idle.
 */
function withAgent(answer, seen) {
  if (answer === null || answer === 'idle') return seen;
  if (answer === 'waiting') return { ...seen, state: 'waiting' };
  return null;
}

/**
 * `liveState(id)` is the session-states.js entry of a live session's current id, or null.
 * `agentState(id)` is what OpenCode's service says a session does: a promise of 'working',
 * 'waiting', 'idle', 'unknown' or null, or null at once for a session it does not cover.
 */
function createLiveSessions({ liveState, agentState = () => null, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const newIds = new Map(); // old id → the id its session has now, however many changes ago
  const followed = new Set(); // what `follow` returned and is not released yet
  const started = new Set(); // sessions this run started that have not ended
  const worked = new Set(); // sessions seen at work that have not ended
  const rechecks = new Set(); // one function for each wait in progress, given the session an event is about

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
    const answers = new Map(); // current id → { answer } from the service since its last event; no answer while asked
    const later = new Set(); // the timers that ask again
    let isOver = false;
    let recheck = () => {};

    /** Ask the service about a session the terminal calls done. False when it does not cover it. */
    function ask(sessionId) {
      const asking = agentState(sessionId);
      if (!asking) return false;
      const entry = {};
      answers.set(sessionId, entry);
      Promise.resolve(asking).catch(() => 'unknown').then((answer) => {
        if (isOver || answers.get(sessionId) !== entry) return;
        entry.answer = answer ?? null;
        if (!withAgent(entry.answer, { state: 'idle' })) {
          const timer = setTimer(() => {
            later.delete(timer);
            if (answers.get(sessionId) === entry) answers.delete(sessionId);
            recheck();
          }, AGENT_RECHECK_MS);
          later.add(timer);
        }
        recheck();
      });
      return true;
    }

    /**
     * A session the terminal calls done, as the service sees it: done, or null.
     * At the end of the time no answer is waited for: one the service covers
     * and has not confirmed is pending.
     */
    function confirmed(session, isFinal) {
      if (until !== 'idle' || (session.state !== 'idle' && session.state !== 'waiting')) return session;
      const known = answers.get(session.sessionId);
      if (known) return 'answer' in known ? withAgent(known.answer, session) : null;
      if (!isFinal) return ask(session.sessionId) ? null : session;
      const asking = agentState(session.sessionId);
      if (asking) Promise.resolve(asking).catch(() => {}); // too late to wait for
      return asking ? null : session;
    }

    function check(isFinal = false) {
      const currentIds = [...new Set(targets.map(target => target.id))];
      const sessions = currentIds.map(sessionId => ({ sessionId, ...look(sessionId) }));
      const done = sessions.filter(session => isDone(session, until))
        .map(session => confirmed(session, isFinal)).filter(Boolean);
      const isDoneId = new Set(done.map(session => session.sessionId));
      return {
        done: done.map(({ sessionId, state }) => ({ sessionId, state })),
        pending: sessions.filter(session => !isDoneId.has(session.sessionId)).map(session => session.sessionId),
        timedOut: done.length === 0,
      };
    }

    return new Promise((resolve, reject) => {
      let timer = null;
      const end = (settle, value) => {
        isOver = true;
        clearTimer(timer);
        for (const asking of later) clearTimer(asking);
        signal?.removeEventListener('abort', onAbort);
        rechecks.delete(afterEvent);
        for (const target of targets) target.release();
        settle(value);
      };
      // An error ends this wait only: it must not reach the event or the timer.
      const endIf = (isOverNow, isFinal) => {
        if (isOver) return;
        try {
          const result = check(isFinal);
          if (isOverNow(result)) end(resolve, result);
        } catch (err) {
          end(reject, err);
        }
      };
      recheck = () => endIf(result => result.done.length > 0);
      // What the service said before a session's new event is not what it does now.
      const afterEvent = (changedId) => {
        if (changedId) answers.delete(changedId);
        recheck();
      };
      const onAbort = () => end(resolve, null);

      if (signal?.aborted) { onAbort(); return; }
      signal?.addEventListener('abort', onAbort);
      rechecks.add(afterEvent);
      timer = setTimer(() => endIf(() => true, true), seconds * 1000);
      recheck();
    });
  }

  /** Every event of the app (broadcast.js) comes through here; most are not about this. */
  function onEvent(channel, args = []) {
    if (!FOLLOWED.has(channel)) return;
    const [id, value] = args;
    let current = null; // the session the event is about, for the waits; none for a change of ids
    if (ID_CHANGES.has(channel)) {
      changeId(id, value);
    } else {
      current = currentId(id);
      if (WORK.has(channel) && value) worked.add(current);
      // Sent under two ids for one session, and the old one may be another's by
      // now. What ended is forgotten: reopened, it is not one we started.
      if (channel === 'process-exited' && !isRunning(current)) {
        started.delete(current);
        worked.delete(current);
      }
    }
    for (const recheck of [...rechecks]) recheck(current);
  }

  return { currentId, follow, isRunning, noteStarted, stateOf, waitFor, onEvent };
}

module.exports = { createLiveSessions };
