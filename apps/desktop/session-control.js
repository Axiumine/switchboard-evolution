// What a running session may do to others through Switchboard's tools
// (session-control-tools.js): start sessions, list and read them, wait for
// them, stop them, and message its squad and share what each one does and the
// files it edits. The ids, states and waits of live
// sessions are in session-control-live.js; the squad's files in
// squad-store.js, and the lines that wake a session for a message in
// squad-delivery.js.
//
// A squad is a first session and the sessions started from it, at any level.
// The first one gets its squad, and the name "lead", when its first launch
// succeeds or when it first writes to its squad (a message, its status, a
// claim); each session it or the others start gets a name of its own.
//
// Agents choose the CLI, the model and the effort of a session they start, and
// whether it runs in a new worktree, never its permissions: every other option
// comes from its folder's settings, and its prompt is always sent as text (see
// startingPrompt).

const path = require('path');
const sessionConfig = require('./public/session-config');
const { turnOf, COMMAND_TEXT } = require('./prompt-improver');
const { TOOLS, readArguments } = require('./session-control-tools');
const { createLiveSessions } = require('./session-control-live');

const LEAD = 'lead';
// Where a message goes besides a name: every other session of the squad, the
// user, the session that started the sender. No session may be called so.
const ALL = 'all';
const OWNER = 'owner';
const PARENT = 'parent';
const RESERVED_NAMES = [LEAD, ALL, OWNER, PARENT];
const DEFAULT_CLI = 'claude';
const CLI_NAMES = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };
const MAX_PROJECT_SESSIONS = 50;

const NOT_OPEN = 'This session is not open in Switchboard. Open it there to use these tools.';
const TOOLS_OFF = "Switchboard's tools are turned off for this folder.";
const TURNED_OFF = 'Starting sessions is turned off for this folder.';
const NOT_IN_SQUAD = 'That session is not in your squad.';
const NO_TOOLS = "That session does not have Switchboard's tools, so it cannot read messages.";
const NOT_YOURS_TO_STOP = 'You can only stop sessions you started, or that they started.';
const STOP_NOT_CONFIRMED = 'Switchboard could not confirm that this session stopped.';
const NO_REPOSITORY = 'A worktree needs a project folder that is a git repository.';
const CANCELLED = 'The call was cancelled.';
const FAILED = 'Switchboard could not complete this call.';

const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:\/@[\]-]{0,199}$/;
// OpenCode's model is "provider/model", and its effort one of that model's
// variants, which only its service lists (opencode-tools.js checks them there).
const PROVIDER_MODEL = /^[^/]+\/.+$/;
const VARIANT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// Where each CLI's options keep the model and the effort, and its efforts.
// The empty effort is the form's "Default": an agent leaves the effort out.
const effortNames = efforts => efforts.map(effort => effort.value).filter(Boolean);
const MODEL_OPTIONS = {
  claude: { model: 'model', effort: 'effort', efforts: effortNames(sessionConfig.CLAUDE_EFFORTS) },
  codex: { model: 'codexModel', effort: 'codexEffort', efforts: effortNames(sessionConfig.CODEX_EFFORTS) },
  opencode: { model: 'opencodeModel', effort: 'opencodeEffort', efforts: null },
};

/** A call that ends with a sentence for the agent. Any other error is a bug: it is logged. */
class Refusal extends Error {}

function refuse(message) {
  throw new Refusal(message);
}

// --- What an agent may choose ---

/** The agent's prompt, checked as it was written. */
function checkedPrompt(prompt) {
  if (!prompt.trim() || prompt.includes('\0')) refuse('"prompt" must not be blank or contain NUL characters.');
  return prompt;
}

/**
 * The prompt as the launcher gets it: a fixed line, then the agent's text
 * untouched. The real CLIs run some first words, options and slash commands
 * (Claude runs "/plan" even after a space or a new line) instead of sending
 * them as text, and a list of those would go out of date. With this line the
 * first thing a CLI reads is the same for every prompt.
 */
function startingPrompt(prompt) {
  return `Task:\n${prompt}`;
}

/** The new session's options: its folder's settings, then the model and the effort the agent chose. */
function launchOptions(cli, settings, { model, effort }) {
  const options = sessionConfig.resolveOptions(cli, settings, {});
  if (model === undefined && effort === undefined) return options;
  const keys = MODEL_OPTIONS[cli];
  if (model !== undefined) {
    if (!MODEL_NAME.test(model)) refuse('"model" must be a model name: letters, digits and . _ : / @ [ ] -, starting with a letter or a digit.');
    if (!keys.efforts && !PROVIDER_MODEL.test(model)) refuse(`"model" must be "provider/model" for ${cli}.`);
    options[keys.model] = model;
  }
  if (effort !== undefined) {
    if (!keys.efforts) {
      if (!VARIANT_NAME.test(effort)) refuse(`"effort" must be the name of one of the model's variants for ${cli}: letters, digits and . _ -, starting with a letter or a digit.`);
    } else if (!keys.efforts.includes(effort)) {
      refuse(`"effort" must be one of ${keys.efforts.join(', ')} for ${cli}.`);
    }
    options[keys.effort] = effort;
  }
  return options;
}

// --- Projects and folders ---

// Projects have no other closed state: one that is done is an archived one.
const isOpenProject = project => project.status !== 'done';

const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
// Either may be missing: a session's folder, or a project's or track's own.
const sameFolder = (a, b) => !!a && !!b && path.resolve(a) === path.resolve(b);

/**
 * The control core. Everything it needs from the app:
 *   launcher                createSessionLauncher (remote-launch.js)
 *   db                      from db.js: getMeta, getCachedSession, setSessionLaunch,
 *                           countLaunchedBy, squadMembers
 *   projects                from db.js: listProjects, listProjectFolders, listTracks;
 *                           from projects.js: resolveScheduleContext, isInside; and
 *     listProjectSessions(projectId)  the rows of a project's sessions (those of
 *                           its node and of its tracks in projects.buildProjectTree)
 *     hasSessions(folder)   whether Switchboard lists a session in exactly that
 *                           folder (session-cache.js, buildProjectsFromCache)
 *   liveStates()            the live sessions, as sessionStates gives them
 *                           (session-states.js), under their current ids
 *   liveState(id)           the one with this current id, or null
 *   readTail(id, n)         resolves { messages: [{ role, text }] } with the
 *                           last `n` (lastMessages, below), none when there is no
 *                           transcript yet, or { error }
 *   stopSession(id)         resolves { ok: true, automations? } or { ok: false, error?, unconfirmed? }:
 *                           `unconfirmed` when the agent may still run even if its
 *                           terminal has closed (OpenCode's, in its service)
 *   agentState(id)          what OpenCode's service says a live session does, for the
 *                           waits: a promise of 'working', 'waiting', 'idle', 'unknown'
 *                           or null, or null at once for a session it does not cover
 *   stopEnded(id, folder)   the stop in OpenCode's service of a session whose terminal has
 *                           closed: a promise of { stopped, automations } or null, or null
 *                           at once where there is no service to ask (stopped as before)
 *   settingsFor(folder)     the settings that apply in a folder (effectiveSettings),
 *                           with agentSessions and its three limits
 *   isCliEnabled(cli)       whether a CLI ('claude', 'codex', 'opencode') is turned
 *                           on in Settings (not in the global disabledHarnesses)
 *   newId()                 a new squad id
 *   log                     { error }
 *   setTimer, clearTimer    setTimeout and clearTimeout, unless a test says otherwise
 *   squads                  createSquadStore (squad-store.js): the squads' messages,
 *                           what their members do and the files they claim
 *   wake(id, line)          gives a running session the line of a message for it (squad-delivery.js)
 *   hasTools(id)            whether a running session has Switchboard's tools now, so
 *                           that it can read its messages
 *   emit                    broadcast.js's: a message to the user is a notification
 *   createWorktree(projectId, spec)  worktrees.js's createWorktree, as the Worktrees tab
 *                           calls it: resolves { ok, worktree: { path } } or { error },
 *                           and throws for a folder that is not a repository of the project
 *   carryClaudeAnswers(from, to)  gives the folder a new Claude session starts in the
 *                           answers Claude Code keeps for its caller's folder
 *                           (claude-trust.js, copyIncludesDecision); its failure never
 *                           stops the start. None when left out
 *
 * Returns:
 *   call(callerId, tool, args, { signal })  resolves { ok: true, value } or
 *                           { ok: false, error }, and never throws
 *   checkCaller(id)         { ok: true, callerId } with its current id if this session may
 *                           use the tools now, or { ok: false, error }. A transport must
 *                           ask before every call: of the tools, only start_session
 *                           checks this itself
 *   tools()                 the tools, as an MCP server lists them
 *   onLiveEvent(channel, args)  must get every event of broadcast.js (addSink), from
 *                           the start of the app
 *   squadStory(id)          the story.md of a session's squad, written now: { file },
 *                           or { error }
 */
function createSessionControl({
  launcher, db, projects, liveState, liveStates, readTail, stopSession, agentState, stopEnded = () => null, settingsFor, isCliEnabled, newId, log,
  setTimer, clearTimer, squads, wake, hasTools, emit, createWorktree, carryClaudeAnswers = async () => {},
}) {
  const live = createLiveSessions({ liveState, agentState, setTimer, clearTimer });

  // --- Who may call ---

  /** The live state of a session of a CLI that is running in this app, or null. */
  function runningSession(id) {
    const session = liveState(id);
    return session && !session.exited && session.type === 'cli' ? session : null;
  }

  function checkCaller(id) {
    const callerId = live.currentId(id);
    const session = runningSession(callerId);
    if (!session) return { ok: false, error: NOT_OPEN };
    if (!settingsFor(session.projectPath).agentSessions) return { ok: false, error: TOOLS_OFF };
    return { ok: true, callerId };
  }

  // --- Squads ---

  /** A session's current id, if the caller may see it: one of its squad, or itself. */
  function reachableId(caller, givenId) {
    const id = live.currentId(givenId);
    const squadId = db.getMeta(caller.id)?.squadId;
    if (id !== caller.id && (!squadId || db.getMeta(id)?.squadId !== squadId)) refuse(NOT_IN_SQUAD);
    return id;
  }

  /** Who started a session, who started that one, and so on, each once even if the links go round in a circle. */
  function launchersOf(id) {
    const found = new Set([id]);
    let launcherId = db.getMeta(id)?.launchedBy;
    while (launcherId && !found.has(launcherId)) {
      found.add(launcherId);
      launcherId = db.getMeta(launcherId)?.launchedBy;
    }
    found.delete(id);
    return [...found];
  }

  // --- Where a new session starts ---

  /**
   * The first project whose root has a folder, or null. Both are taken as they
   * are written, as everything else here: a link, which may be gone a moment
   * later, must not choose the project (as it would with projectForCwd).
   * Without links this is the project the app shows the folder's sessions in.
   */
  function projectByFolder(rows, folder) {
    if (!folder) return null;
    return rows.find(row => projects.isInside(path.resolve(folder), path.resolve(row.root))) || null;
  }

  /**
   * The project and the track a session that runs, or ran, in `folder` is in.
   * Its row says it, because moving a running session changes only the row; the
   * live state keeps the old place. Without a project there, its folder says it.
   */
  function placeOf(id, folder) {
    const { projectId, trackId } = db.getMeta(id) ?? liveState(id) ?? {};
    const rows = projects.listProjects();
    const project = rows.find(row => row.id === projectId) || projectByFolder(rows, folder);
    const track = project && projects.listTracks(project.id).find(row => row.id === trackId);
    return { project, trackId: track?.id ?? null };
  }

  /** A project's root and its attached folders. */
  function attachedFolders(project) {
    return [project.root, ...projects.listProjectFolders(project.id).map(folder => folder.path)];
  }

  /** The default folder of a project and the folders of its tracks, null for those that are not set. */
  function startFolders(project) {
    return [project.defaultCwd, ...projects.listTracks(project.id).map(track => track.cwd)];
  }

  /** Is it the project's root or an attached folder, inside one of them, or exactly one where its sessions start? */
  function hasFolder(project, folder) {
    return attachedFolders(project).some(parent => projects.isInside(path.resolve(folder), path.resolve(parent)))
      || startFolders(project).some(start => sameFolder(start, folder));
  }

  /**
   * The folder an agent named, written as Switchboard has it: another way to
   * write it must not lead to other settings.
   */
  function knownFolder(given) {
    if (!path.isAbsolute(given)) refuse('"folder" must be an absolute path.');
    const wanted = path.resolve(given);
    const ofProjects = projects.listProjects().flatMap(project => [...attachedFolders(project), ...startFolders(project)]);
    const known = ofProjects.find(folder => sameFolder(folder, wanted));
    if (known) return known;
    const openThere = liveStates().some(session => session.type === 'cli' && session.projectPath === wanted);
    if (!openThere && !projects.hasSessions(wanted)) refuse(`Switchboard does not know the folder ${given}.`);
    return wanted;
  }

  /** The project an agent named, or the caller's. Of several with one name, the caller's or else the first. */
  function chooseProject({ projectId, project: name }, callerProject) {
    if (projectId === undefined && name === undefined) return callerProject;
    const matches = projects.listProjects().filter(isOpenProject)
      .filter(project => (projectId !== undefined ? project.id === projectId : sameName(project.name, name)));
    return matches.find(project => project.id === callerProject?.id) || matches[0]
      || refuse(`No project named "${projectId ?? name}".`);
  }

  /** The id of the track an agent named in a project, or null when it named none. */
  function chooseTrackId({ trackId, track: name }, project) {
    if (trackId === undefined && name === undefined) return null;
    const tracks = project ? projects.listTracks(project.id) : [];
    const found = tracks.find(track => (trackId !== undefined ? track.id === trackId : sameName(track.name, name)));
    return found?.id ?? refuse(`No track named "${trackId ?? name}" in ${project ? project.name : 'this project'}.`);
  }

  /**
   * Where a new session goes, from what the agent named and where its caller is:
   * { project, trackId, folder }. A project's sessions also get its other
   * folders and its environment files (open-terminal), but the permissions come
   * from the folder they start in, so that must be a folder of the project.
   */
  function destination(callerId, callerFolder, args) {
    const own = placeOf(callerId, callerFolder);
    const folder = args.folder === undefined ? null : knownFolder(args.folder);
    // The one rule, with or without a project named. A caller may have been
    // filed in a project from anywhere: its own folder is in its project too.
    const belongsTo = project => hasFolder(project, folder)
      || (project.id === own.project?.id && sameFolder(folder, callerFolder));
    if ([args.projectId, args.project, args.trackId, args.track].some(value => value !== undefined)) {
      const project = chooseProject(args, own.project);
      const trackId = chooseTrackId(args, project);
      if (folder && !belongsTo(project)) refuse(`The folder ${args.folder} is not in ${project.name}.`);
      const { target, error } = projects.resolveScheduleContext({ projectId: project.id, trackId });
      if (error) refuse(error);
      return { project, trackId, folder: folder ?? target.projectPath };
    }
    if (!folder) return { ...own, folder: callerFolder };
    if (own.project && belongsTo(own.project)) return { ...own, folder };
    const owners = projects.listProjects().filter(project => isOpenProject(project) && belongsTo(project));
    return { project: owners.length === 1 ? owners[0] : null, trackId: null, folder };
  }

  // --- start_session ---

  function checkLimits(callerId, settings) {
    const { agentSessionsMaxChildren: maxChildren, agentSessionsMaxDepth: maxDepth, agentSessionsMaxRunning: maxRunning } = settings;
    const children = db.countLaunchedBy(callerId);
    if (children >= maxChildren) refuse(`This session has already started ${children} sessions (limit ${maxChildren}).`);
    // The user's own sessions are at level 0, and the new one is a level below its caller.
    if (launchersOf(callerId).length + 1 > maxDepth) refuse(`Sessions started this deep cannot start more (limit ${maxDepth}).`);
    const running = liveStates().filter(session => !session.exited && db.getMeta(session.sessionId)?.launchedBy).length;
    if (running >= maxRunning) refuse(`${running} sessions started by sessions are already running (limit ${maxRunning}).`);
  }

  /** The new session's name in its squad. `squadId` is null before there is one. */
  function chooseName(wanted, cli, squadId) {
    const members = squadId ? db.squadMembers(squadId) : [];
    const taken = new Set([...RESERVED_NAMES, ...members.map(member => member.squadName)]);
    if (wanted !== undefined) {
      if (taken.has(wanted)) refuse(`The name "${wanted}" is already used in this squad.`);
      return wanted;
    }
    let number = 1;
    while (taken.has(`${cli}-${number}`)) number += 1;
    return `${cli}-${number}`;
  }

  /**
   * A new worktree of the repository in `folder`, on a new branch, attached to
   * the project as the Worktrees tab attaches one (design 11): its path.
   */
  async function newWorktree(project, folder, branch) {
    if (!project) refuse(NO_REPOSITORY);
    let made;
    try {
      made = await createWorktree(project.id, { repoPath: folder, mode: 'new', branch, attach: true });
    } catch {
      refuse(NO_REPOSITORY); // worktrees.js: not a repository of the project
    }
    if (made.error) refuse(made.error);
    return made.worktree.path;
  }

  /**
   * Everything is checked before the launch without waiting for anything, so
   * what was checked is still true. Only a worktree is made, and Claude Code's
   * answers are carried to the new folder, in between, once nothing else can
   * refuse the start; no other start runs meanwhile (startInTurn).
   */
  async function startSession(caller, args, signal) {
    if (signal?.aborted) refuse(CANCELLED);
    const prompt = checkedPrompt(args.prompt);
    const session = runningSession(caller.id);
    if (!session) refuse(NOT_OPEN);
    const callerSettings = settingsFor(session.projectPath);
    if (!callerSettings.agentSessions) refuse(TURNED_OFF);
    checkLimits(caller.id, callerSettings);

    const { project, trackId, folder } = destination(caller.id, session.projectPath, args);
    const settings = settingsFor(folder);
    if (!settings.agentSessions) refuse(TURNED_OFF);
    const cli = args.cli ?? session.runtime ?? DEFAULT_CLI;
    if (!isCliEnabled(cli)) refuse(`${CLI_NAMES[cli]} is turned off in Switchboard's settings.`);
    const options = launchOptions(cli, settings, args);

    const callerSquadId = db.getMeta(caller.id)?.squadId || null;
    const name = chooseName(args.name, cli, callerSquadId);
    const link = { launchedBy: caller.id, squadId: callerSquadId || newId(), squadName: name };
    const projectId = project?.id ?? null;
    const worktreePath = args.worktree === undefined ? null : await newWorktree(project, folder, args.worktree);
    // A new folder has no settings of its own, so the global ones would apply: the options stay those of the start folder.
    // Claude's own Worktree option would make a second worktree inside this one.
    if (worktreePath && cli === 'claude') options.worktree = false;
    const runsIn = worktreePath ?? folder;
    // Claude Code asks some questions once for a folder and keeps the answer there
    // (claude-trust.js): the new session gets its caller's, and does not ask again.
    if (cli === 'claude') {
      try {
        await carryClaudeAnswers(session.projectPath, runsIn);
      } catch (err) {
        log.error("[session-control] could not give a new session its caller's answers", err);
      }
    }
    const launched = await launcher.launch({
      mode: 'new', projectPath: runsIn, projectId, trackId, runtime: cli,
      initialPrompt: startingPrompt(prompt), options,
    }, { launch: link });
    if (launched.error) refuse(launched.error);

    // Either id may have changed during the launch.
    const sessionId = live.noteStarted(launched.sessionId);
    const callerId = caller.id;
    if (callerId !== link.launchedBy) db.setSessionLaunch(sessionId, { ...link, launchedBy: callerId });
    if (!callerSquadId) {
      // This writes all three values. Who launched the caller may have a new id too.
      const launchedBy = db.getMeta(callerId)?.launchedBy || null;
      db.setSessionLaunch(callerId, { launchedBy, squadId: link.squadId, squadName: LEAD });
    }
    const started = { sessionId, name, projectId, projectName: project?.name ?? null, folder: runsIn, cli };
    return worktreePath ? { ...started, worktreePath } : started;
  }

  let lastStart = Promise.resolve();

  /** Starts run one at a time, for the whole app: each one's checks must see what the one before it started. */
  function startInTurn(caller, args, signal) {
    const start = lastStart.then(() => startSession(caller, args, signal));
    lastStart = start.catch(() => {}); // its own caller gets the error
    return start;
  }

  // --- The other tools ---

  function listProjects() {
    return projects.listProjects().filter(isOpenProject).map((project) => {
      const startFolder = trackId => projects.resolveScheduleContext({ projectId: project.id, trackId }).target.projectPath;
      return {
        id: project.id,
        name: project.name,
        root: project.root,
        defaultFolder: startFolder(null),
        folders: projects.listProjectFolders(project.id).map(({ path: folder, mode }) => ({ path: folder, mode })),
        tracks: projects.listTracks(project.id).map(({ id, name }) => ({ id, name, folder: startFolder(id) })),
      };
    });
  }

  /** A session's row for list_sessions. Its title is the one its row has in the app. */
  function listed(row, project) {
    return {
      sessionId: row.sessionId,
      name: row.squadName || null,
      title: row.name || row.aiTitle || row.summary || row.firstPrompt || null,
      cli: row.runtime || null,
      projectId: project?.id ?? null,
      projectName: project?.name ?? null,
      folder: row.projectPath || null,
      launchedBy: row.launchedBy || null,
      state: live.stateOf(row.sessionId),
    };
  }

  /** What is known about a session, open or ended, as a row of the app has it. */
  function rowOf(sessionId) {
    const { name, squadName, launchedBy } = db.getMeta(sessionId) ?? {};
    const { aiTitle, summary, firstPrompt, ...cached } = db.getCachedSession(sessionId) ?? {};
    const { runtime, projectPath } = liveState(sessionId) ?? cached;
    return {
      sessionId, name, squadName, launchedBy, aiTitle, summary, firstPrompt, projectPath,
      // A row from before the CLI was recorded is Claude's.
      runtime: runtime || (projectPath ? DEFAULT_CLI : null),
    };
  }

  function listSessions(caller, { scope }) {
    if (scope === 'project') {
      const { project } = placeOf(caller.id, rowOf(caller.id).projectPath);
      return project ? listProjectSessions(project) : [];
    }
    const squadId = db.getMeta(caller.id)?.squadId;
    const ids = squadId ? db.squadMembers(squadId).map(member => member.sessionId) : [caller.id];
    const held = squadId ? squads.claims(squadId) : [];
    // In the squad, what each one does and the files it holds (design 9).
    return ids.map(rowOf).map(row => ({
      ...listed(row, placeOf(row.sessionId, row.projectPath).project),
      status: squadId && row.squadName ? squads.statusOf(squadId, row.squadName) : null,
      claims: held.filter(claim => claim.by === row.squadName).map(({ path: claimed, until }) => ({ path: claimed, until })),
    }));
  }

  /**
   * The running ones first, then the most recent. Plain terminals are not
   * sessions of an agent. The app's rows follow links, so a root or a folder
   * replaced by one brings in sessions of other places. Each row is placed
   * again in the app's order, without following them: by the project it names,
   * if there is one, or else by its folder as it is written. This is not
   * placeOf, which takes what is saved before the live state: a session that
   * was moved before it had a transcript would be in no list.
   */
  function listProjectSessions(project) {
    const known = projects.listProjects();
    const projectOf = row => known.find(({ id }) => id === row.projectId) || projectByFolder(known, row.projectPath);
    const running = new Set(liveStates().filter(session => !session.exited).map(session => session.sessionId));
    return projects.listProjectSessions(project.id)
      .filter(row => !row.archived && row.type !== 'terminal' && projectOf(row)?.id === project.id)
      .sort((a, b) => running.has(b.sessionId) - running.has(a.sessionId) || new Date(b.modified || 0) - new Date(a.modified || 0))
      .slice(0, MAX_PROJECT_SESSIONS)
      .map(row => listed(row, project));
  }

  async function readSession(caller, { sessionId, last }) {
    const { messages, error } = await readTail(reachableId(caller, sessionId), last);
    if (error) refuse(error);
    return messages;
  }

  async function waitForSessions(caller, { sessionIds, until, timeoutSeconds }, signal) {
    const ids = sessionIds.map(id => reachableId(caller, id));
    const result = await live.waitFor(ids, { until, seconds: timeoutSeconds, signal });
    return result ?? refuse(CANCELLED);
  }

  /** stopSession, where an error is one more way to fail. */
  async function tryToStop(id) {
    try {
      return await stopSession(id);
    } catch (err) {
      log.error('[session-control] could not stop a session', err);
      return { ok: false };
    }
  }

  /**
   * A session whose terminal has closed. An OpenCode agent may go on in
   * OpenCode's service: it is stopped there as the Stop button does (R83), and
   * stopped only if the service confirms it. Where there is no service to ask,
   * and for the other CLIs, it is over.
   */
  async function stopEndedOne(id) {
    const { runtime, projectPath } = rowOf(id);
    if (runtime !== 'opencode') return { stopped: true };
    let result;
    try {
      result = await stopEnded(id, projectPath);
    } catch (err) {
      log.error('[session-control] could not stop a session in its service', err);
      refuse(STOP_NOT_CONFIRMED);
    }
    if (!result) return { stopped: true };
    if (!result.stopped) refuse(STOP_NOT_CONFIRMED);
    return { stopped: true, automations: result.automations };
  }

  async function stopOne(caller, args) {
    const id = reachableId(caller, args.sessionId);
    // Never true for the caller itself: launchersOf leaves the session out.
    if (!launchersOf(id).includes(caller.id)) refuse(NOT_YOURS_TO_STOP);
    if (!live.isRunning(id)) return stopEndedOne(id);
    const session = live.follow(id); // its id may change while it stops
    try {
      const { ok, automations, unconfirmed } = await tryToStop(id);
      if (!ok && (unconfirmed || live.isRunning(session.id))) refuse(STOP_NOT_CONFIRMED);
      // Its terminal closed before this stop could close it: as for one that had.
      if (!ok) return stopEndedOne(session.id);
      return automations === undefined ? { stopped: true } : { stopped: true, automations };
    } finally {
      session.release();
    }
  }

  // --- Messages (design 8) ---

  const wakeLine = (number, from) => `switchboard: message ${String(number).padStart(4, '0')} from ${from}. Run the read_messages tool.`;

  /**
   * Where a message from the caller to `to` goes: { to, wakes }, the address it
   * is stored under and the sessions to wake. Refused when it can reach no one.
   */
  function addressed(callerId, to) {
    if (to === OWNER) return { to, wakes: [] };
    const { squadId, launchedBy } = db.getMeta(callerId) ?? {};
    const members = squadId ? db.squadMembers(squadId) : [];
    if (to === ALL) return { to, wakes: members.filter(member => member.sessionId !== callerId && hasTools(member.sessionId)) };
    const name = to === PARENT ? members.find(member => member.sessionId === launchedBy)?.squadName : to;
    const member = name && members.find(one => one.squadName === name);
    if (!member) refuse(NOT_IN_SQUAD);
    if (!hasTools(member.sessionId)) refuse(NO_TOOLS);
    return { to: member.squadName, wakes: [member] };
  }

  /** The caller's squad and name. A session alone is the lead of a squad of its own from now on. */
  function ownSquad(callerId) {
    const meta = db.getMeta(callerId);
    if (meta?.squadId) return { squadId: meta.squadId, name: meta.squadName };
    const squadId = newId();
    db.setSessionLaunch(callerId, { launchedBy: meta?.launchedBy || null, squadId, squadName: LEAD });
    return { squadId, name: LEAD };
  }

  /** story.md of a squad, with its members as list_sessions sees them now. */
  function writeStory(squadId) {
    const members = db.squadMembers(squadId).map(({ sessionId, squadName }) => {
      const row = rowOf(sessionId);
      return { name: squadName, cli: row.runtime, project: placeOf(sessionId, row.projectPath).project?.name ?? null, state: live.stateOf(sessionId) };
    });
    return squads.writeStory(squadId, members);
  }

  /** The story follows each change; the change is made even if the story cannot be written. */
  function storyAfterChange(squadId) {
    try {
      writeStory(squadId);
    } catch (err) {
      log.error("[session-control] could not write a squad's story", err);
    }
  }

  function sendMessage(caller, { to, subject, body }) {
    const { to: address, wakes } = addressed(caller.id, to);
    const { squadId, name } = ownSquad(caller.id);
    const { number } = squads.post({ squadId, from: name, to: address, subject, body });
    for (const member of wakes) wake(member.sessionId, wakeLine(number, name));
    if (address === OWNER) emit('terminal-notification', caller.id, `Message for you: ${subject}`, 'attention');
    storyAfterChange(squadId);
    return { number };
  }

  function readMessages(caller, { peek }) {
    const { squadId, squadName } = db.getMeta(caller.id) ?? {};
    return squadId ? squads.unread(squadId, squadName, { peek }) : [];
  }

  // --- Status and claimed files (design 9) ---

  function setStatus(caller, fields) {
    const { squadId, name } = ownSquad(caller.id);
    const status = squads.setStatus(squadId, name, fields);
    storyAfterChange(squadId);
    return status;
  }

  /** The folder a caller's paths are from: the one it runs in. */
  function callerFolder(caller) {
    return runningSession(caller.id)?.projectPath || refuse(NOT_OPEN);
  }

  function claimFiles(caller, { paths, minutes }) {
    const folder = callerFolder(caller);
    const { squadId, name } = ownSquad(caller.id);
    const result = squads.claim(squadId, name, folder, paths, minutes);
    storyAfterChange(squadId);
    return result;
  }

  function releaseFiles(caller, { paths }) {
    const folder = callerFolder(caller);
    const { squadId, squadName } = db.getMeta(caller.id) ?? {};
    if (!squadId) return { released: 0 };
    const released = squads.release(squadId, squadName, paths ?? null, folder);
    if (released) storyAfterChange(squadId);
    return { released };
  }

  /** "Squad messages" in a session's menu (main.js get-squad-story). */
  function squadStory(sessionId) {
    const squadId = db.getMeta(sessionId)?.squadId;
    if (!squadId) return { error: 'This session is not in a squad.' };
    try {
      return { file: writeStory(squadId) };
    } catch (err) {
      log.error("[session-control] could not write a squad's story", err);
      return { error: "Switchboard could not write the squad's messages." };
    }
  }

  const run = {
    list_projects: listProjects,
    list_sessions: listSessions,
    start_session: startInTurn,
    read_session: readSession,
    wait_for_sessions: waitForSessions,
    stop_session: stopOne,
    send_message: sendMessage,
    read_messages: readMessages,
    set_status: setStatus,
    claim_files: claimFiles,
    release_files: releaseFiles,
  };

  async function call(callerId, name, args, context) {
    let caller = null;
    try {
      const tool = TOOLS.find(candidate => candidate.name === name);
      if (!tool) return { ok: false, error: `Unknown tool: ${name}.` };
      const { values, error } = readArguments(tool, args);
      if (error) return { ok: false, error };
      // The call is this session's until it ends, whatever id it has by then.
      caller = live.follow(callerId);
      return { ok: true, value: await run[name](caller, values, context?.signal) };
    } catch (err) {
      if (err instanceof Refusal) return { ok: false, error: err.message };
      log.error('[session-control] call failed:', name, err);
      return { ok: false, error: FAILED };
    } finally {
      caller?.release();
    }
  }

  return { call, checkCaller, tools: () => TOOLS, onLiveEvent: live.onEvent, squadStory };
}

// --- The last messages of a conversation ---

// Both CLIs now say who wrote each record. These texts are only for older
// records, which do not: Claude's shell commands and background task notices,
// besides COMMAND_TEXT, and Codex's AGENTS.md.
const WRITTEN_BY_CLAUDE = /^<(bash-input|bash-stdout|bash-stderr|local-command-caveat|task-notification)>/;
const AGENTS_FILE = /^# AGENTS\.md instructions[\s\S]*<INSTRUCTIONS>/;
const REMINDER_START = '<system-reminder>';
const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

/** Is what an older record says the CLI's own text? Only Claude writes reminders, and only Codex writes AGENTS.md. */
function isCliText({ role, text }, cli) {
  if (cli === 'codex' && text.startsWith(REMINDER_START)) return false;
  if (COMMAND_TEXT.test(text)) return true;
  return role === 'user' && (WRITTEN_BY_CLAUDE.test(text) || (cli === 'codex' && AGENTS_FILE.test(text)));
}

/** A user's entry without Claude's reminders to the model, which may come with the user's own text. */
function withoutReminders(entry) {
  const content = entry?.message?.content;
  if (entry?.type !== 'user' || !content) return entry;
  const clean = value => (typeof value === 'string' ? value.replace(REMINDER, '') : value);
  const cleaned = Array.isArray(content)
    ? content.map(block => (block?.type === 'text' ? { ...block, text: clean(block.text) } : block))
    : clean(content);
  return { ...entry, message: { ...entry.message, content: cleaned } };
}

// A command that starts a turn, as Claude records it. What follows it may have any tags in it.
const TYPED_COMMAND = /^<command-message>[^<]*<\/command-message>\s*<command-name>\/?([^<\s/][^<\s]*)<\/command-name>(?:\s*<command-args>([\s\S]*)<\/command-args>)?$/;

/** A person's text as it was typed: a command is `/name args`. */
function typedText(text) {
  const [, name, args = ''] = TYPED_COMMAND.exec(text) || [];
  return name ? `/${name} ${args}`.trim() : text;
}

/**
 * What an entry of Claude's says. What a person wrote is always shown, except
 * for a local command, and in a side chain, which is another conversation.
 */
function claudeTurn(entry) {
  const isHuman = entry?.type === 'user' && entry.origin?.kind === 'human';
  const isLocal = entry?.type === 'user' && entry.rowSource === 'local';
  const turn = turnOf(isHuman ? { ...entry, isMeta: false } : withoutReminders(entry));
  if (!turn) return null;
  if (isHuman) return isLocal && isCliText(turn, 'claude') ? null : { ...turn, text: typedText(turn.text) };
  if (isLocal || entry.isCompactSummary || (turn.role === 'user' && entry.origin?.kind === 'task-notification')) return null;
  return isCliText(turn, 'claude') ? null : turn;
}

/** What an entry of Codex's or OpenCode's says. The harness has already left out what Codex says is its own. */
function plainTurn(entry, cli) {
  const turn = entry?.isCompactSummary ? null : turnOf(entry);
  return turn && cli === 'codex' && !entry.isAuthorKnown && isCliText(turn, cli) ? null : turn;
}

/**
 * A message typed while Claude worked, as an ordinary entry, or null for any
 * other attachment, such as a background notice. Claude keeps it only there,
 * right before the answer that has read it.
 */
function queuedEntry({ attachment, isSidechain }) {
  if (attachment?.type !== 'queued_command' || attachment.origin?.kind !== 'human') return null;
  const { prompt, origin, source_uuid: uuid } = attachment;
  return { type: 'user', uuid, origin, isSidechain, message: { role: 'user', content: prompt } };
}

// UUIDs match across turns. Text matches only within a turn when either
// record lacks a UUID. Track only messages actually shown, as before.
function messageIndex() {
  return { ids: new Set(), texts: new Set(), textsWithoutId: new Set() };
}

function rememberUser(own, other, id, text) {
  if (id ? other.ids.has(id) || other.textsWithoutId.has(text) : other.texts.has(text)) return false;
  if (id) own.ids.add(id);
  else own.textsWithoutId.add(text);
  own.texts.add(text);
  return true;
}

/**
 * The last `n` messages, as { role, text }, of the viewer entries
 * (transcript-reader.js) of a `cli`'s conversation: text only, without what the
 * CLI adds for the model. An error that ended a turn is kept, because it says
 * why the session stopped.
 *
 * Each entry is read alone (turnOf): turnsFromEntries joins everything one side
 * says into a turn, which for an agent working alone is the whole conversation.
 * One answer can be several entries: Claude's have the same message id, and
 * OpenCode's the same time. A user's message is always one entry, and so is
 * each of Codex's answers, which have ids of their own.
 */
function lastMessages(entries, n, cli) {
  const messages = [];
  const ordinary = messageIndex();
  const queued = messageIndex();
  for (const entry of entries || []) {
    const isQueued = cli === 'claude' && entry?.type === 'attachment';
    const read = isQueued ? queuedEntry(entry) : entry;
    const turn = cli === 'claude' ? claudeTurn(read) : plainTurn(read, cli);
    if (!turn) continue;
    if (turn.role === 'user') {
      if (cli === 'claude') {
        const id = typeof read.uuid === 'string' ? read.uuid : '';
        if (!rememberUser(isQueued ? queued : ordinary, isQueued ? ordinary : queued, id, turn.text)) continue;
      }
      messages.push(turn);
      continue;
    }
    if (cli === 'claude') {
      for (const index of [ordinary, queued]) {
        index.texts.clear();
        index.textsWithoutId.clear();
      }
    }
    const key = read.message?.id || read.timestamp;
    const previous = messages.at(-1);
    if (key && previous?.key === key) previous.text += `\n\n${turn.text}`;
    else messages.push({ ...turn, key });
  }
  return n > 0 ? messages.slice(-n).map(({ role, text }) => ({ role, text })) : [];
}

module.exports = { createSessionControl, lastMessages, STOP_NOT_CONFIRMED };
