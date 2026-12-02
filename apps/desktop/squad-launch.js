// The sessions of a ready-made squad (design 12; public/squad-presets.js has
// the presets), for "New squad…" in a project's menu. They start one after
// the other through the app's launcher (remote-launch.js), as a phone starts
// sessions: where the project's or the track's sessions start, each with its
// folder's settings. The lead starts first and the others are recorded as
// started by it, so its squad is theirs, as for sessions an agent starts.

const { squadLaunchPlan } = require('./public/squad-presets');

const TOOLS_OFF = "Switchboard's tools are turned off for this folder.";

/**
 * A lead whose CLI gives its session a real id later (Codex, OpenCode) runs
 * under its launch id until then. If that came while the others started, those
 * recorded under the old id follow it now; a later one is resolvePendingLaunches's.
 */
function followLead(db, squadId, lead) {
  const now = db.squadMembers(squadId).find(member => member.squadName === lead.name)?.sessionId;
  if (!now || now === lead.sessionId) return;
  db.rekeySessionLaunch(lead.sessionId, now);
  lead.sessionId = now;
}

/**
 * Start `plan` (squadLaunchPlan) at `place`, { projectPath, projectId, trackId }.
 * Resolves { squadId, sessions: [{ name, sessionId }] }. When one cannot start,
 * the ones after it do not either: { error } if it was the lead, otherwise the
 * started ones, which keep running, and the error with the member's name.
 * `db` (db.js: squadMembers, rekeySessionLaunch) follows the lead's new id.
 */
async function launchSquad({ launcher, plan, place, newId, db = null }) {
  const squadId = newId();
  const sessions = [];
  let error = null;
  for (const member of plan) {
    const launched = await launcher.launch({
      mode: 'new', projectPath: place.projectPath, projectId: place.projectId, trackId: place.trackId,
      runtime: member.runtime, initialPrompt: member.initialPrompt,
    }, { launch: { squadId, squadName: member.name, launchedBy: sessions[0]?.sessionId ?? null } });
    if (launched.error) {
      if (!sessions.length) return { error: launched.error };
      error = `${member.name} could not start: ${launched.error}`;
      break;
    }
    sessions.push({ name: member.name, sessionId: launched.sessionId });
  }
  if (db) followLead(db, squadId, sessions[0]);
  return error ? { squadId, sessions, error } : { squadId, sessions };
}

/**
 * main.js's start-squad: the window's request { projectId, trackId, presetId,
 * goal, clis } checked, then launchSquad where that project's or track's
 * sessions start (resolvePlace, projects.js resolveScheduleContext). Without
 * Switchboard's tools there, its sessions could not message each other.
 */
async function startSquad(request, { launcher, resolvePlace, settingsFor, newId, db }) {
  const { projectId, trackId, presetId, goal, clis } = request && typeof request === 'object' ? request : {};
  if (typeof projectId !== 'string' || !projectId) return { error: 'Project not found' };
  let plan;
  try {
    plan = squadLaunchPlan(presetId, goal, clis);
  } catch (err) {
    return { error: err.message };
  }
  const { target, error } = resolvePlace({ projectId, trackId: typeof trackId === 'string' && trackId ? trackId : null });
  if (error) return { error };
  if (!settingsFor(target.projectPath).agentSessions) return { error: TOOLS_OFF };
  return launchSquad({ launcher, plan, place: target, newId, db });
}

module.exports = { launchSquad, startSquad };
