// Pure launch-state helpers shared by main and unit tests.

/**
 * Decide whether an open-terminal request should create a new CLI session.
 *
 * A caller may deliberately seed a transcript before the cache indexer has
 * seen it (the schedule creator does this to provide its welcome message).
 * Such a session must be resumed even when there is no cached row yet.
 */
function shouldStartFresh({ isNew, isPlainTerminal, hasCachedSession, resumeExisting }) {
  if (isNew) return true;
  if (isPlainTerminal) return false;
  if (resumeExisting) return false;
  return !hasCachedSession;
}

/** Archived transcript sessions must be restored before they can be resumed. */
function shouldBlockArchivedSession({ isNew, isPlainTerminal, archived }) {
  return !isNew && !isPlainTerminal && !!archived;
}

/**
 * The open session that a launch under `id` is for, as [key, session], or null:
 * the one that has this id now, as its key or as its real one. Or one that
 * another launch started under it since this one began (it is not in
 * `openBefore`), and that has another id by now.
 */
function findOpenSession(activeSessions, id, openBefore) {
  const open = [...activeSessions].filter(([, session]) => !session.exited);
  return open.find(([key, session]) => key === id || session.realSessionId === id)
    || open.find(([, session]) => session.launchedAs === id && !openBefore.has(session))
    || null;
}

module.exports = { shouldStartFresh, shouldBlockArchivedSession, findOpenSession };
