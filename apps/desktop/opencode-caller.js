// Who calls Switchboard's tools from an OpenCode session (design 5b). One
// connection serves a whole folder, so there is no token: OpenCode itself puts
// the calling session's id in every call (`_meta["ai.opencode/sessionID"]`),
// and that alone says who calls. Never the arguments, which the model writes.
//
// The id is known from the launch on: the app chooses it, and tracks it before
// OpenCode has a row for it. A subagent acts as the main session above it, as
// Claude's and Codex's subagents do with their session's token. Every other
// session is refused, a fork too: its row has no parent_id, only a
// fork_session_id, which is never followed.
//
// Every call is checked again, here and then by the core (checkCaller): the
// session is open in this app, the tools are on in its folder, and the call
// came through the connection of that folder (or of either while it moves).

const REFUSALS = {
  notOurs: 'This session was not started by Switchboard, so it cannot use these tools.',
  notOpen: 'This session is not open in Switchboard. Open it there to use these tools.',
  toolsOff: "Switchboard's tools are turned off for this folder.",
  unchecked: 'Switchboard could not check which session made this call. Try again.',
};
const META_KEY = 'ai.opencode/sessionID';
const OPENCODE_ID = /^ses_[0-9A-Za-z]{1,64}$/;
const MAX_LEVELS = 10;

const refused = error => ({ ok: false, error });

/**
 *   parentOf(openCodeId)   the parent_id of its row, or null (opencode.js parentSessionId);
 *                          throws when OpenCode's database cannot be read
 *   folderOf(callerId)     the real folders whose connection may carry its calls now
 *   liveSession(launchKey) { callerId, projectPath } of the session open in this app under
 *                          that key's current id, or null
 *   enabledFor(projectPath) whether Switchboard's tools are on in that folder
 * Returns:
 *   track(openCodeId, launchKey)  at the launch, and again when a session is picked up
 *   rekey(fromKey, toKey)         the session's key changed (session-detected)
 *   forget(launchKey)             it ended
 *   callerOf(meta, folder)        { ok: true, callerId } or { ok: false, error } for a call
 *                                 with this _meta, through the connection of this real folder
 */
function createOpencodeCaller({ parentOf, folderOf, liveSession, enabledFor }) {
  const launches = new Map(); // OpenCode's id → the key the app launched it under

  /** The launch key of the session that makes calls as `openCodeId`, or a refusal. */
  function launchKeyOf(openCodeId) {
    const seen = new Set();
    let id = openCodeId;
    for (let level = 0; ; level++) {
      if (launches.has(id)) return { ok: true, key: launches.get(id) };
      if (level === MAX_LEVELS) return refused(REFUSALS.notOurs);
      seen.add(id);
      let parent;
      try {
        parent = parentOf(id);
      } catch {
        return refused(REFUSALS.unchecked);
      }
      if (!parent || seen.has(parent)) return refused(REFUSALS.notOurs);
      id = parent;
    }
  }

  function callerOf(meta, folder) {
    const openCodeId = meta?.[META_KEY];
    if (typeof openCodeId !== 'string' || !OPENCODE_ID.test(openCodeId)) return refused(REFUSALS.notOurs);
    const launch = launchKeyOf(openCodeId);
    if (!launch.ok) return launch;
    const session = liveSession(launch.key);
    if (!session) return refused(REFUSALS.notOpen);
    // Before the folder: turning the tools off lets the session's connection go.
    if (!enabledFor(session.projectPath)) return refused(REFUSALS.toolsOff);
    if (!folderOf(session.callerId).includes(folder)) return refused(REFUSALS.notOpen);
    return { ok: true, callerId: session.callerId };
  }

  return {
    track(openCodeId, launchKey) { launches.set(openCodeId, launchKey); },
    rekey(fromKey, toKey) {
      for (const [id, key] of launches) if (key === fromKey) launches.set(id, toKey);
    },
    forget(launchKey) {
      for (const [id, key] of launches) if (key === launchKey) launches.delete(id);
    },
    callerOf,
  };
}

module.exports = { createOpencodeCaller, REFUSALS, META_KEY, OPENCODE_ID };
