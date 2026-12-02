// What a Claude session that another session started (sessionOptions.launch)
// gets in --settings. It starts exactly as the user's own session in the same
// folder: the same settings, project files and environment. Only the app's own
// hooks may be added to it (the Crew command guard, when it is on).

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The --settings object of a Claude session that another one started: only
 * `hooks`, which Claude runs along with the user's own. null without any.
 */
function launchedClaudeSettings(hooks = null) {
  return isObject(hooks) && Object.keys(hooks).length ? { hooks } : null;
}

module.exports = { launchedClaudeSettings };
