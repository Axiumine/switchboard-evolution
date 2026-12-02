// Switchboard's tools for OpenCode sessions, as the app runs them (design 5b),
// what the app asks OpenCode's service about them (5c), and the code graph's
// server it adds to the service for their folders (5d). main.js only calls
// this: open-terminal (checkChoice, plan, command, discard, started), the
// sessions herdr-core kept (adopted), their ends (exited), their new ids
// (rekey), their moves (checkMoves), the settings (settingsChanged), the code
// graph turned off (graphOff), the Stop of a session (stop) and stop_session on
// one whose terminal has closed (stopEnded), what a session does for the waits
// (state) and the quit (close). The parts are in
// opencode-service.js, opencode-mcp-host.js, opencode-caller.js,
// opencode-sessions.js, opencode-launch.js and opencode-graph.js.
//
// Each OpenCode session that is open in the app has `session.opencode`:
//   openCodeId    the id OpenCode knows it by, chosen by the app for a new one
//   key           the app's key for it now (it changes at its re-key)
//   holder        what it holds its folders' connections with, its own
//   stateHome     where its service is registered: what the launch script said,
//                 or the default
//   folders       the real folders whose connection may carry its calls: one, or
//                 the old and the new one while it moves
//   tools         whether it has the tools now (they can be turned on and off)
//   hasText       whether its instructions are written in this start
//   launchFolder  its launch script's folder, removed at its end; or null
//   canHaveTools  not on Windows, nor with a server of its own
//   isMoving      a move to another folder is being connected
//   isTooOld      its service is older than 2.4.1, or has no route for the tools
//   ended         aborted at its end, which stops its preparation
//   isProtected   another session started it: its folder is checked again right
//                 before the app's first request that names it (recheck), and
//                 every folder it moves to before it is connected (move)
//   isChecked     that check of its start folder was made (once)
//   refused       the sentence, when that check found OpenCode settings
//   refusedFolders  the real folders it moved to that the check refused
//   usesModel     a model or effort was chosen for this start
//   graph         the code graph's server to add for its folder (knowledge.js
//                 sessionLaunch), or null
//   graphFolder   the folder it holds in its service's graph once it was asked
//                 for, which it lets go at its end
// The code graph does not follow a move: it stays in the folder it was added for.
// Only for a session with the tools, or a chosen model, does the app ask the
// service what it does (usesService). The Stop button and stop_session are the
// user's and the agents' own choice: they stop any OpenCode session the app
// opened in a service of 2.4.1 or newer, when one is registered; without one,
// its terminal alone, as before. Their requests name the session's folder only
// once the checks of a session that another one started have accepted it.
// The database also records which sessions have the app's instructions
// (`texts`, db.js opencodeText), over restarts: only those are ever asked to
// drop them. Apart from a Stop, the service is never contacted for a session
// that has no record and no tools.
// A session whose folder has the tools off gets nothing new: it starts and runs
// as it always did.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { SERVER_NAME } = require('./session-mcp-config');
const { INSTRUCTIONS } = require('./session-control-tools');
const { createOpencodeService, isRecentVersion } = require('./opencode-service');
const { createOpencodeSessions, SESSION_ID, NOT_CHECKED } = require('./opencode-sessions');
const { createOpencodeCaller } = require('./opencode-caller');
const { createOpencodeMcpHost } = require('./opencode-mcp-host');
const { createOpencodeGraph } = require('./opencode-graph');
const { opencodeRegistered } = require('./cbm-locator');
const { opencodeSettingsError } = require('./protected-launch');
const {
  OPTIONAL_DEADLINE_MS, REQUIRED_DEADLINE_MS, ensureWrapper, createLaunchFolder, removeLaunchFolder, removeLaunchFolders,
  runsOwnServer, canUseScript, launchCommand, prepareOpencodeLaunch,
} = require('./opencode-launch');

const NOT_STARTED = 'Switchboard could not set the model for this OpenCode session, so it was not started.';
const NEED_VERSION = "Switchboard's tools need OpenCode 2.4.1 or newer.";
// A session that may run already is never ended for its folder's settings (R82): it goes on there without the tools.
const runsOnWithoutTools = folder => `The folder ${folder} or a folder above it has OpenCode settings, or they could not be checked, so this session runs on without Switchboard's tools.`;
// One deadline for a Stop, under the phone's 20 s: then its requests are aborted, and the terminal closes.
const STOP_DEADLINE_MS = 15_000;
const MOVE_TIME_LIMIT_MS = 30_000;
// How long a session resumed with the tools off looks for its service, to take its old text away.
const TAKE_AWAY_EVERY_MS = 500;
const TAKE_AWAY_FOR_MS = 30_000;

/**
 * The name the sessions see the tools under. Another data folder is another
 * copy of the app: with a name of its own, two copies never take each other's
 * calls in a folder.
 */
function serverName(dataDir, home) {
  if (path.resolve(dataDir) === path.join(home, '.switchboard')) return SERVER_NAME;
  return `${SERVER_NAME}_${crypto.createHash('sha1').update(dataDir).digest('hex').slice(0, 6)}`;
}

/** The text that comes with the tools, with the name they are under in this folder. */
function instructionsFor(name) {
  return `${INSTRUCTIONS}\n- In OpenCode's Code Mode, these tools are under tools.${name}; otherwise their names start with ${name}_.`;
}

/**
 *   dataDir, home, env    the app's data folder, the home folder, the app's environment
 *   harness()             the OpenCode harness (parentSessionId, sessionFolder)
 *   handleRpc             createRpcHandler's, over the control core
 *   checkCaller(id)       the core's, the last check of every call
 *   settingsFor(folder)   effectiveSettings
 *   sessions              the app's activeSessions
 *   emit                  broadcast.js's, for the one message about the version, and the
 *                         attention of a session whose folder has OpenCode settings
 *   texts                 { has(openCodeId), set(openCodeId, written) }: which sessions have the
 *                         app's instructions in OpenCode (db.js opencodeText)
 *   refuse(key, session, sentence)  end a session that another one started, whose folder
 *                         has OpenCode settings at the second check, during its preparation
 *                         (before its first turn) when open-terminal no longer waits for it
 *   checkFolder(folder)   that check (protected-launch.js): its sentence, or null
 *   hasRegistration(stateHome)  whether a service is registered there at all: without
 *                         one, a TUI runs its own server, which ends with it
 *   hasGraph(folder)      whether OpenCode's configuration has CBM for that folder
 *                         (cbm-locator.js), the user's or the project's
 */
function createOpencodeTools({
  dataDir, home, env = process.env, platform = process.platform, harness, handleRpc, checkCaller, settingsFor, sessions, emit,
  texts, log, refuse, timers = { setTimeout, clearTimeout, now: Date.now }, realpath = fs.realpathSync, WebSocket = require('ws'),
  makeService = createOpencodeService, makeHost = createOpencodeMcpHost, makeGraph = createOpencodeGraph, prepare = prepareOpencodeLaunch,
  checkFolder = folder => opencodeSettingsError({ folder, fs, paths: path }),
  hasRegistration = stateHome => fs.existsSync(path.join(stateHome, 'opencode', 'service.json')),
  hasGraph = folder => opencodeRegistered({ env, home, folder }),
}) {
  const name = serverName(dataDir, home);
  const launchDir = path.join(dataDir, 'opencode-launch');
  const defaultStateHome = path.isAbsolute(env.XDG_STATE_HOME || '') ? env.XDG_STATE_HOME : path.join(home, '.local', 'state');
  const links = new Map(); // state folder → { service, sessions, host, graph, isTold }
  const stateHomes = new Map(); // OpenCode id → where its launch script said its service is, for a stop after its end
  // For a stop after a session's end: the OpenCode id of a key it ended under (a new one keeps its first key until its
  // re-key), and the OpenCode ids of sessions whose folder no request may name (another session started them, and their
  // folder was not accepted).
  const endedIds = new Map();
  const unnamedFolders = new Set();
  let isClosed = false;
  let holders = 0;

  const realOrNull = (folder) => {
    try { return realpath(folder); } catch { return null; }
  };
  const sleep = ms => new Promise((resolve) => { timers.setTimeout(resolve, ms); });
  const isOpen = session => session && !session.exited && session.runtime === 'opencode';
  const currentId = (session, key) => session.realSessionId || key;
  const liveSessions = () => [...new Set(sessions.values())].filter(session => isOpen(session) && session.opencode);

  /** The open OpenCode session that has this id now, as its key or its real id. */
  function sessionWith(id) {
    const keyed = sessions.get(id);
    if (isOpen(keyed)) return keyed;
    return [...sessions.values()].find(session => isOpen(session) && session.realSessionId === id) || null;
  }

  const caller = createOpencodeCaller({
    parentOf: id => harness().parentSessionId(id),
    folderOf: id => sessionWith(id)?.opencode?.folders ?? [],
    liveSession(key) {
      const session = sessionWith(key);
      return session ? { callerId: currentId(session, key), projectPath: session.projectPath } : null;
    },
    enabledFor: folder => !!settingsFor(folder).agentSessions,
  });

  /** Who calls, then the core's own check, with the id the session has now. */
  function resolveCaller(meta, folder) {
    const found = caller.callerOf(meta, folder);
    return found.ok ? checkCaller(found.callerId) : found;
  }

  function linkFor(stateHome) {
    let link = links.get(stateHome);
    if (!link) {
      const service = makeService({ stateHome, log });
      const host = makeHost({ service, handleRpc, callerOf: resolveCaller, name, WebSocket, realpath, timers, log });
      const graph = makeGraph({ service, registered: hasGraph, realpath, timers, log });
      link = { service, sessions: createOpencodeSessions({ service, timers }), host, graph, isTold: false };
      links.set(stateHome, link);
    }
    return link;
  }

  /** Once for each service: its OpenCode cannot have the tools. Its sessions connect nothing more. */
  function tooOld(link, session) {
    if (session.opencode) session.opencode.isTooOld = true;
    if (link.isTold) return;
    link.isTold = true;
    log.info(`[opencode] ${NEED_VERSION}`);
    const key = [...sessions].find(([, value]) => value === session)?.[0];
    if (key) emit('terminal-notification', currentId(session, key), NEED_VERSION, null);
  }

  // --- What a session holds ---

  /** Connect a folder for the session: its real path, or null. Never once the app quits. */
  function attach(own, link, directory) {
    if (isClosed) return null;
    const folder = link.host.retain(directory, own.holder);
    if (folder && !own.folders.includes(folder)) own.folders.push(folder);
    return folder;
  }

  function letGo(own) {
    const link = links.get(own.stateHome);
    for (const folder of own.folders) link?.host.release(folder, own.holder);
    own.folders = [];
  }

  /** Does the database say that this session has the app's instructions? An error says no. */
  function hasRecordedText(openCodeId) {
    try { return !!texts.has(openCodeId); } catch (err) {
      log.error('[opencode] could not read which sessions have the instructions', err);
      return false;
    }
  }

  function recordText(openCodeId, written) {
    try { texts.set(openCodeId, written); } catch (err) {
      log.error('[opencode] could not record which sessions have the instructions', err);
    }
  }

  /** Write the session's instructions, or take them away with null, and record which. */
  async function setText(link, openCodeId, folder, text) {
    const result = await link.sessions.setInstructions(openCodeId, folder, text);
    if (result.ok) recordText(openCodeId, text !== null);
    return result;
  }

  async function writeText(own, text) {
    const link = linkFor(own.stateHome);
    const folder = own.folders.at(-1);
    if (!folder) return;
    const written = await setText(link, own.openCodeId, folder, text);
    if (text !== null) own.hasText = written.ok;
    if (!written.ok) log.info(`[opencode] the instructions of ${own.openCodeId} were not ${text === null ? 'taken away' : 'written'}: ${written.error}`);
  }

  /**
   * The tools, connected after the start (no script, a preparation that failed,
   * picked up again, or turned on): from a later step on. The text is written
   * once the connection is there, unless it already was for this start.
   */
  async function attachLater(session, own) {
    // After the preparation the session may run already: a refusal never ends it.
    if (recheck(session, own)) {
      askAttention(session, own, runsOnWithoutTools(session.projectPath));
      return;
    }
    const link = linkFor(own.stateHome);
    const folder = attach(own, link, session.projectPath);
    if (!folder) return;
    const isReady = await link.host.ready(folder);
    if (session.opencode !== own || !own.tools) return;
    if (!isReady) {
      if (await link.service.supportsClientMcp() === 'no') tooOld(link, session);
      return;
    }
    // A new session has no row in OpenCode yet: its text comes at its re-key (rekey).
    if (own.hasText || (session.pendingLaunch && !session.realSessionId)) return;
    await writeText(own, instructionsFor(link.host.serverName(folder) ?? name));
  }

  /**
   * A session resumed, or picked up again, with the tools off, which the
   * database says got the app's instructions in an earlier start: they must not
   * tell it that it has the tools. Its service may only be starting.
   */
  async function takeAwayOldText(session, own) {
    const link = linkFor(own.stateHome);
    const folder = realOrNull(session.projectPath);
    for (let waited = 0; folder && waited < TAKE_AWAY_FOR_MS; waited += TAKE_AWAY_EVERY_MS) {
      if (session.opencode !== own || own.tools || isClosed) return;
      if ((await link.service.discover()).ok) {
        const removed = await setText(link, own.openCodeId, folder, null);
        if (!removed.ok) log.info(`[opencode] the instructions of ${own.openCodeId} were not taken away: ${removed.error}`);
        return;
      }
      await sleep(TAKE_AWAY_EVERY_MS);
    }
  }

  function giveTools(own) {
    own.tools = true;
    caller.track(own.openCodeId, own.key);
  }

  function takeTools(own) {
    // Written in this start (its record may not have been saved), or in an earlier one.
    const hasText = own.hasText || hasRecordedText(own.openCodeId);
    own.tools = false;
    own.hasText = false;
    if (!own.folders.length) return;
    if (hasText) writeText(own, null);
    letGo(own);
  }

  function makeOwn(key, openCodeId, { stateHome = defaultStateHome, launchFolder = null, canHaveTools = platform !== 'win32', isProtected = false, usesModel = false, graph = null } = {}) {
    holders += 1;
    return {
      openCodeId, key, holder: `opencode-${holders}`, stateHome, folders: [], tools: false, hasText: false,
      launchFolder, canHaveTools, isMoving: false, isTooOld: false, ended: new AbortController(), isProtected, refused: null, isChecked: false,
      refusedFolders: new Set(), usesModel, graph: canHaveTools ? graph : null, graphFolder: null,
    };
  }

  // --- The code graph (design 5d; opencode-graph.js) ---

  /** Its server for the session's folder, in the service of its state folder, once. Resolves what ensure says. */
  function ensureGraph(own, link, folder) {
    if (!own.graph || own.graphFolder || isClosed) return Promise.resolve('unavailable');
    own.graphFolder = folder;
    return link.graph.ensure(folder, own.graph);
  }

  /**
   * After the start: without the script, picked up again, or a preparation
   * that did not get to it. Like the tools, never for a folder the second
   * check of a session that another one started refuses.
   */
  function graphLater(session, own) {
    if (!own.graph || own.graphFolder || own.isTooOld || isClosed || recheck(session, own)) return;
    ensureGraph(own, linkFor(own.stateHome), session.projectPath);
  }

  function letGraphGo(own) {
    if (own.graphFolder) links.get(own.stateHome)?.graph.release(own.graphFolder);
    own.graphFolder = null;
  }

  // --- A session that another one started (protected-launch.js) ---

  /**
   * Its folder was checked in open-terminal; a file can come after that. Right
   * before the app's first request that names the folder, it is checked again,
   * once: the sentence when it now has OpenCode settings, and then the session
   * has no tools and no request is sent. Null for any other session.
   */
  function recheck(session, own) {
    if (own.isProtected && !own.isChecked) {
      own.isChecked = true;
      own.refused = checkFolder(session.projectPath);
      if (own.refused) {
        own.tools = false;
        log.info(`[opencode] ${own.key}: no request names its folder: ${own.refused}`);
      }
    }
    return own.refused;
  }

  /**
   * Refused in its preparation, before its first turn, when open-terminal no
   * longer waits: it ends, as a failed start, and the user is told why (main.js).
   */
  function endRefused(session, own) {
    if (session.opencode === own && !session.exited) refuse(own.key, session, own.refused);
  }

  /** Refused once it may run: it goes on without the tools there, and needs the user's attention, with why. */
  function askAttention(session, own, sentence) {
    if (session.opencode !== own || session.exited) return;
    session._needsAttention = true;
    emit('terminal-notification', currentId(session, own.key), sentence, 'attention');
  }

  // --- The launch ---

  const chosenIn = options => ({ model: options?.opencodeModel || undefined, variant: options?.opencodeEffort || undefined });

  /**
   * The model and effort chosen for a start, checked with the service before
   * the process starts, when one runs: null when none was chosen (nothing is
   * asked), { error } to refuse the start with, or { model, variant,
   * isChecked, stateHome } for plan, `stateHome` being the folder of the service
   * that was asked. An effort alone gets the session's model, or the folder's
   * for a new one. When the service cannot answer yet, the preparation checks
   * them (isChecked false). A resumed session must be idle.
   * A session that another one asked for is refused first for its folder's
   * OpenCode settings, before any request names the folder.
   */
  async function checkChoice({ launchId, projectPath, isNew, options, shell }) {
    const { model, variant } = chosenIn(options);
    if (!model && !variant) return null;
    const unchecked = { model, variant, isChecked: false };
    if (!canUseScript({ shell, platform, customArgs: options?.customArgs })) return unchecked; // plan refuses it
    if (options?.launch) {
      const refused = checkFolder(projectPath);
      if (refused) return { error: refused };
    }
    const link = linkFor(defaultStateHome);
    if (!(await link.service.discover()).ok) return unchecked;
    const directory = realOrNull(projectPath) ?? projectPath;
    const chosen = await link.sessions.choose({ id: launchId, directory, isNew, model, variant });
    if (!chosen.ok) return chosen.refusal ? { error: chosen.refusal } : unchecked;
    if (!isNew && await link.sessions.state(launchId, directory) !== 'idle') return { error: NOT_STARTED };
    return { model: chosen.model, variant: chosen.variant, isChecked: true, stateHome: defaultStateHome };
  }

  /**
   * How an OpenCode session starts, decided right before its process: { error }
   * when it must not start, or the plan for command and started. Only a session
   * with the tools, the code graph's server to add, or a model or effort, starts
   * through the script. `choice` is checkChoice's; `graph` is knowledge.js
   * sessionLaunch's opencodeServer, or null.
   */
  function plan({ launchId, projectPath, isNew, options, shell, choice = null, graph = null }) {
    const asked = chosenIn(options);
    const mode = asked.model || asked.variant ? 'required' : 'optional';
    const { model, variant } = choice?.isChecked ? choice : asked;
    const canHaveTools = platform !== 'win32' && !runsOwnServer(options?.customArgs);
    const tools = canHaveTools && !!settingsFor(projectPath).agentSessions;
    // A server of its own (--server, --standalone, Windows) is not the shared service.
    const graphServer = canHaveTools && graph ? graph : null;
    // Only main.js sets `launch`, for a session that another one asked for.
    const isProtected = !!options?.launch;
    const decided = {
      openCodeId: launchId, isNew, tools, graph: graphServer, canHaveTools, mode, model, variant, asked, isChecked: !!choice?.isChecked,
      checkedIn: choice?.isChecked ? choice.stateHome ?? null : null, script: null, launchFolder: null, isProtected,
    };
    if (!tools && !graphServer && mode === 'optional') return decided;
    // An effort alone is for a model: a new session's would be the folder's, which the service did not give.
    if (mode === 'required' && isNew && !model) return { error: NOT_STARTED };
    if (!canUseScript({ shell, platform, customArgs: options?.customArgs })) return mode === 'required' ? { error: NOT_STARTED } : decided;
    try {
      return { ...decided, script: ensureWrapper(launchDir), launchFolder: createLaunchFolder(launchDir) };
    } catch (err) {
      log.error('[opencode] the launch script could not be written', err);
      return mode === 'required' ? { error: NOT_STARTED } : decided;
    }
  }

  function command(decided, { shell, binary, args, customArgs, preLaunchCmd }) {
    return launchCommand({ shell, binary, args, customArgs, preLaunchCmd, script: decided.script, launchFolder: decided.launchFolder, mode: decided.mode });
  }

  /** The start did not happen: what plan made goes. */
  function discard(decided) {
    removeLaunchFolder(decided?.launchFolder);
  }

  /** What the launch prepares through, once the script has said where the service is. */
  function connectFor(session, own, stateHome) {
    own.stateHome = stateHome;
    stateHomes.set(own.openCodeId, stateHome);
    // herdr-core keeps it, for the next start of the app.
    try { session.pty?.relabel?.({ opencodeState: stateHome }); } catch {}
    const link = linkFor(stateHome);
    return {
      service: link.service,
      sessions: {
        create: input => (recheck(session, own) ? { ok: false, error: own.refused } : link.sessions.create(input)),
        // The list of models names the folder: without the tools, it is the first request that does.
        choose: input => (recheck(session, own) ? { ok: false, error: own.refused } : link.sessions.choose(input)),
        state: (id, folder) => link.sessions.state(id, folder),
        setModel: (id, folder, choice) => link.sessions.setModel(id, folder, choice),
        async setInstructions(openCodeId, folder, text) {
          const written = await setText(link, openCodeId, folder, text);
          own.hasText = written.ok;
          return written;
        },
      },
      attach: directory => (recheck(session, own) ? null : attach(own, link, directory)),
      // Its first request names the folder too: the check comes first.
      graph: folder => (recheck(session, own) ? null : ensureGraph(own, link, folder)),
      ready: folder => link.host.ready(folder),
      instructions: folder => instructionsFor(link.host.serverName(folder) ?? name),
      tooOld: () => tooOld(link, session),
    };
  }

  /**
   * The session's process has started, under `key`. Its id is tracked now, not
   * once OpenCode has written it. Returns the preparation's promise for a
   * required start, which open-terminal waits for, and a failed one for a start
   * without the script that recheck refuses at once; null for any other.
   */
  function started(key, session, decided) {
    const own = makeOwn(key, decided.openCodeId, {
      launchFolder: decided.launchFolder, canHaveTools: decided.canHaveTools, isProtected: decided.isProtected, usesModel: decided.mode === 'required',
      graph: decided.graph,
    });
    session.opencode = own;
    if (decided.tools) giveTools(own);
    else if (!decided.isNew && decided.canHaveTools && hasRecordedText(decided.openCodeId)) takeAwayOldText(session, own);
    if (!decided.script) {
      if (!decided.tools && !own.graph) return null;
      // The first request comes now, while open-terminal still waits for this: it tells the caller.
      if (recheck(session, own)) return Promise.resolve({ ok: false, error: own.refused });
      if (decided.tools) attachLater(session, own);
      graphLater(session, own);
      return null;
    }
    const done = prepare({
      launchFolder: decided.launchFolder, openCodeId: decided.openCodeId, directory: session.projectPath,
      isNew: decided.isNew, tools: decided.tools, graph: !!own.graph, model: decided.model, variant: decided.variant, asked: decided.asked,
      isChecked: decided.isChecked, checkedIn: decided.checkedIn,
      deadlineMs: decided.mode === 'required' ? REQUIRED_DEADLINE_MS : OPTIONAL_DEADLINE_MS, signal: own.ended.signal,
    }, { timers, realpath, connect: stateHome => connectFor(session, own, stateHome) }).then((result) => {
      if (own.refused) {
        // A required start is still on, and open-terminal tells its caller; an optional one is over.
        if (decided.mode === 'optional') endRefused(session, own);
        return { ok: false, error: own.refused };
      }
      if (result.ok) return result;
      log.info(`[opencode] ${key}: ${decided.mode === 'required' ? 'not started' : 'started without waiting for its tools'}: ${result.error}`);
      // An optional start goes on without the guarantee: the tools, and the text of a
      // resumed session, can still come at a later step. Not where they cannot work.
      if (decided.mode === 'optional' && decided.tools && session.opencode === own && !own.isTooOld) attachLater(session, own);
      // So can the code graph, when the preparation did not get to it.
      if (decided.mode === 'optional' && session.opencode === own) graphLater(session, own);
      // A name the service does not have is said as it is; any other failure as the design says.
      return { ok: false, error: result.refusal || NOT_STARTED };
    });
    return decided.mode === 'required' ? done : null;
  }

  // --- What a session does, and its stop (design 5c) ---

  /** Does the app ask the service about this session? Only with the tools or a chosen model, and where they can work. */
  const usesService = own => !!own && own.canHaveTools && !own.isTooOld && !own.refused && (own.tools || own.usesModel);
  const folderOf = session => realOrNull(session.projectPath) ?? session.projectPath;

  /** Does the app ask the service about this session now? Not without a service registered: the TUI then runs its own. */
  const asksService = own => usesService(own) && hasRegistration(own.stateHome);

  /** An answer the service could not give, when its registration went meanwhile, or its process ended. */
  async function withoutService(link, answer, signal) {
    const { reason } = await link.service.discover({ signal });
    return reason === 'missing' || reason === 'gone' ? null : answer;
  }

  /**
   * What an open session does, by the id the app has for it now, its subagents
   * included: a promise of 'working', 'waiting', 'idle' or 'unknown' (an error
   * of the service, never idle), or of null when no service is registered.
   * Null at once for a session the app does not ask the service about.
   */
  function state(id) {
    const session = sessionWith(id);
    const own = session?.opencode;
    if (!asksService(own)) return null;
    const link = linkFor(own.stateHome);
    return link.sessions.state(own.openCodeId, folderOf(session))
      .then(now => (now === 'unknown' ? withoutService(link, now) : now));
  }

  /** Another open session of the app has this OpenCode id: one started with start_session, never stopped with another. */
  const isOtherOpen = (id, session) => [...sessions.values()].some(other => other !== session && isOpen(other) && other.opencode?.openCodeId === id);

  /**
   * Stop a session's agent and its subagents in the service of `stateHome`,
   * with one deadline that aborts what is pending. A promise of { stopped,
   * automations } (opencode-sessions.js), or of null when that service is not
   * there (its registration is missing, or its process has ended: so have its
   * agents) or is older than 2.4.1: then the terminal alone, as before. Null at
   * once when none is registered. Any other failure, a living service that does
   * not answer included, is a stop that is not confirmed.
   */
  function stopThere(stateHome, openCodeId, folder, spare) {
    if (!hasRegistration(stateHome)) return null;
    const link = linkFor(stateHome);
    const deadline = new AbortController();
    const timer = timers.setTimeout(() => deadline.abort(), STOP_DEADLINE_MS);
    const notConfirmed = { stopped: false, automations: NOT_CHECKED };
    const stopping = async () => {
      const found = await link.service.discover({ signal: deadline.signal });
      if (deadline.signal.aborted) return notConfirmed;
      if (!found.ok) return found.reason === 'missing' || found.reason === 'gone' ? null : notConfirmed;
      if (!isRecentVersion(found.version)) return null;
      const result = await link.sessions.stop(openCodeId, folder, { spare, signal: deadline.signal });
      return result.stopped || deadline.signal.aborted ? result : withoutService(link, result, deadline.signal);
    };
    return stopping().finally(() => timers.clearTimeout(timer));
  }

  /**
   * May a request name this session's folder? Not for one that another session
   * started until its second check has accepted the folder (R81): a refused one
   * runs on (R82), and is still stopped, without its folder.
   */
  const mayNameFolder = own => !own.isProtected || (own.isChecked && !own.refused);

  /**
   * The Stop of an open OpenCode session, its terminal closed afterwards: for
   * any session the app opened, with the tools or not (the user asked for it),
   * where a service can have it: not on Windows or with its own server, and
   * only under an id of OpenCode's. null at once for any other, whose terminal
   * alone stops it. Without its folder, its automations are 'not checked'.
   */
  function stop(key, session) {
    const own = session?.opencode;
    if (!own?.canHaveTools || !SESSION_ID.test(String(own.openCodeId))) return null;
    return stopThere(own.stateHome, own.openCodeId, mayNameFolder(own) ? folderOf(session) : null, id => isOtherOpen(id, session));
  }

  /**
   * stop_session on a session whose terminal has already closed, by the core's
   * id for it: its agent may still work in the service. The same stop, by the
   * id OpenCode has for it (a new one ended before its re-key is known by its
   * first key), in the service its launch script named (or the default one),
   * and as the session's checks allowed its folder to be named. null at once
   * where there can be none of 2.4.1 or newer to ask: today's answer then holds.
   */
  function stopEnded(id, folder) {
    const openCodeId = endedIds.get(id) ?? id;
    if (platform === 'win32' || !SESSION_ID.test(String(openCodeId))) return null;
    const directory = folder && !unnamedFolders.has(openCodeId) ? realOrNull(folder) ?? folder : null;
    return stopThere(stateHomes.get(openCodeId) ?? defaultStateHome, openCodeId, directory, other => isOtherOpen(other, null));
  }

  // --- Afterwards ---

  /**
   * A session herdr-core kept running: its tools come back as its folder's
   * setting says, and the code graph's server (`graph`, as for a launch) is
   * made sure of again: the service may have lost it while the app was closed.
   */
  function adopted(key, session, labels = {}, { graph = null } = {}) {
    const stateHome = path.isAbsolute(String(labels.opencodeState || '')) ? labels.opencodeState : defaultStateHome;
    const own = makeOwn(key, session.pendingLaunch?.tag || key, { stateHome, graph });
    stateHomes.set(own.openCodeId, stateHome);
    session.opencode = own;
    if (own.canHaveTools && settingsFor(session.projectPath).agentSessions) {
      giveTools(own);
      attachLater(session, own);
    } else if (hasRecordedText(own.openCodeId)) {
      // It had them when the app quit: its text must not say that it still has.
      takeAwayOldText(session, own);
    }
    graphLater(session, own);
  }

  /** It ended (or the app quits without herdr-core). What a newer process of it holds stays. */
  function exited(session) {
    const own = session?.opencode;
    if (!own) return;
    session.opencode = null;
    own.ended.abort();
    // A stop_session after its end finds it by the key it ended under, and names its folder only if it could before.
    endedIds.set(own.key, own.openCodeId);
    if (mayNameFolder(own)) unnamedFolders.delete(own.openCodeId);
    else unnamedFolders.add(own.openCodeId);
    letGo(own);
    letGraphGo(own);
    // Its id stays known: OpenCode may still make its calls, which are told that it is not open.
    removeLaunchFolder(own.launchFolder);
  }

  /** A session's id changed (session-detected). A new one that has no text yet gets it now: OpenCode has it. */
  function rekey(from, to) {
    caller.rekey(from, to);
    const session = sessionWith(to);
    const own = session?.opencode;
    if (!own || own.key !== from) return;
    own.key = to;
    if (own.tools && !own.hasText && own.folders.length) writeText(own, instructionsFor(linkFor(own.stateHome).host.serverName(own.folders.at(-1)) ?? name));
  }

  /** The settings changed somewhere: a session whose folder turned the tools on or off follows. */
  function settingsChanged() {
    for (const session of liveSessions()) {
      const own = session.opencode;
      if (own.refused) continue; // its folder was refused: never the tools
      const isOn = own.canHaveTools && !!settingsFor(session.projectPath).agentSessions;
      if (isOn === own.tools) continue;
      if (isOn) {
        giveTools(own);
        attachLater(session, own);
      } else {
        takeTools(own);
      }
    }
  }

  /**
   * A session in another folder now (OpenCode's database says so): the new
   * folder first, then the old one goes. For one that another session started,
   * the new folder is checked first, as its start folder was: with OpenCode
   * settings, or when it cannot be checked, it is not connected, and the
   * session runs on there without the tools.
   */
  async function move(session, own, directory, real) {
    const refused = own.isProtected ? checkFolder(directory) : null;
    if (refused) {
      own.refusedFolders.add(real);
      log.info(`[opencode] ${own.key}: the folder it moved to is not connected: ${refused}`);
      askAttention(session, own, runsOnWithoutTools(directory));
      return;
    }
    own.isMoving = true;
    const link = linkFor(own.stateHome);
    const before = [...own.folders];
    const folder = attach(own, link, directory);
    if (folder) {
      await new Promise((resolve) => {
        const timer = timers.setTimeout(resolve, MOVE_TIME_LIMIT_MS);
        link.host.ready(folder).then(() => { timers.clearTimeout(timer); resolve(); });
      });
    }
    own.isMoving = false;
    if (session.opencode !== own || !own.tools || !folder) return;
    for (const old of before) link.host.release(old, own.holder);
    own.folders = own.folders.filter(kept => !before.includes(kept));
  }

  function checkMoves() {
    for (const session of liveSessions()) {
      const own = session.opencode;
      if (!own.tools || own.isMoving || !own.folders.length) continue;
      let directory = null;
      try { directory = harness().sessionFolder(own.openCodeId); } catch {}
      const real = directory && realOrNull(directory);
      if (real && !own.folders.includes(real) && !own.refusedFolders.has(real)) move(session, own, directory, real);
    }
  }

  /** At the start of the app: the launch folders of earlier runs, not those of this one's launches. */
  function removeOldLaunches() {
    const kept = new Set(liveSessions().map(session => session.opencode.launchFolder));
    removeLaunchFolders(launchDir, folder => !kept.has(folder));
  }

  /**
   * The code graph turned off for these folders (knowledge.js): it is taken
   * away there, and from the sessions in them, where this run added it to the
   * same service and OpenCode's configuration has no CBM (opencode-graph.js).
   * The sessions run on.
   */
  function graphOff(folders) {
    const reals = folders.map(folder => realOrNull(folder) ?? folder);
    const isIn = folder => reals.some(real => folder === real || folder.startsWith(real.endsWith(path.sep) ? real : real + path.sep));
    const gone = new Set(reals);
    for (const session of liveSessions()) {
      const own = session.opencode;
      const real = own.graphFolder && (realOrNull(own.graphFolder) ?? own.graphFolder);
      if (!real || !isIn(real)) continue;
      gone.add(real);
      own.graph = null;
      own.graphFolder = null;
    }
    for (const link of links.values()) for (const folder of gone) link.graph.remove(folder);
  }

  /** The app quits: every connection closes, and the graphs stop. herdr-core's sessions get both back at the next start. */
  function close() {
    isClosed = true;
    for (const link of links.values()) {
      link.host.close();
      link.graph.close();
    }
  }

  return {
    checkChoice, plan, command, discard, started, adopted, exited, rekey, settingsChanged, checkMoves, removeOldLaunches, graphOff, close, state, stop, stopEnded,
  };
}

module.exports = { createOpencodeTools, serverName, instructionsFor, NOT_STARTED, NEED_VERSION, STOP_DEADLINE_MS };
