// Switchboard's tools for OpenCode sessions, as the app runs them (design 5b).
// main.js only calls this: open-terminal (plan, command, discard, started),
// the sessions herdr-core kept (adopted), their ends (exited), their new ids
// (rekey), their moves (checkMoves), the settings (settingsChanged) and the
// quit (close). The parts are in opencode-service.js, opencode-mcp-host.js,
// opencode-caller.js, opencode-sessions.js and opencode-launch.js.
//
// Each OpenCode session that is open in the app has `session.opencode`:
//   openCodeId    the id OpenCode knows it by, chosen by the app for a new one
//   holder        what it holds its folders' connections with, its own
//   stateHome     where its service is registered: what the launch script said,
//                 or the default
//   folders       the real folders whose connection may carry its calls: one, or
//                 the old and the new one while it moves
//   tools         whether it has the tools now (they can be turned on and off)
//   hasText       whether its instructions are written in this start
//   isProtected   another session started it: its folder is checked again right
//                 before the app's first request that names it (recheck)
//   refused       the sentence, when that check found OpenCode settings
// The database also records which sessions have the app's instructions
// (`texts`, db.js opencodeText), over restarts: only those are ever asked to
// drop them. The service is never contacted for a session that has no record
// and no tools.
// A session whose folder has the tools off gets nothing new: it starts and runs
// as it always did.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { SERVER_NAME } = require('./session-mcp-config');
const { INSTRUCTIONS } = require('./session-control-tools');
const { createOpencodeService } = require('./opencode-service');
const { createOpencodeSessions } = require('./opencode-sessions');
const { createOpencodeCaller } = require('./opencode-caller');
const { createOpencodeMcpHost } = require('./opencode-mcp-host');
const { opencodeSettingsError } = require('./protected-launch');
const {
  OPTIONAL_DEADLINE_MS, REQUIRED_DEADLINE_MS, ensureWrapper, createLaunchFolder, removeLaunchFolder, removeLaunchFolders,
  runsOwnServer, canUseScript, launchCommand, prepareOpencodeLaunch,
} = require('./opencode-launch');

const NOT_STARTED = 'Switchboard could not set the model for this OpenCode session, so it was not started.';
const NEED_VERSION = "Switchboard's tools need OpenCode 2.4.1 or newer.";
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
 *   emit                  broadcast.js's, for the one message about the version
 *   texts                 { has(openCodeId), set(openCodeId, written) }: which sessions have the
 *                         app's instructions in OpenCode (db.js opencodeText)
 *   refuse(key, session, sentence)  end a session that another one started, whose folder
 *                         has OpenCode settings at the second check, after its start is over
 *   checkFolder(folder)   that check (protected-launch.js): its sentence, or null
 */
function createOpencodeTools({
  dataDir, home, env = process.env, platform = process.platform, harness, handleRpc, checkCaller, settingsFor, sessions, emit,
  texts, log, refuse, timers = { setTimeout, clearTimeout, now: Date.now }, realpath = fs.realpathSync, WebSocket = require('ws'),
  makeService = createOpencodeService, makeHost = createOpencodeMcpHost, prepare = prepareOpencodeLaunch,
  checkFolder = folder => opencodeSettingsError({ folder, fs, paths: path }),
}) {
  const name = serverName(dataDir, home);
  const launchDir = path.join(dataDir, 'opencode-launch');
  const defaultStateHome = path.isAbsolute(env.XDG_STATE_HOME || '') ? env.XDG_STATE_HOME : path.join(home, '.local', 'state');
  const links = new Map(); // state folder → { service, sessions, host, isTold }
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
      link = { service, sessions: createOpencodeSessions({ service }), host, isTold: false };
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
    if (recheck(session, own)) {
      endRefused(session, own);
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

  function makeOwn(key, openCodeId, { stateHome = defaultStateHome, launchFolder = null, canHaveTools = platform !== 'win32', isProtected = false } = {}) {
    holders += 1;
    return {
      openCodeId, key, holder: `opencode-${holders}`, stateHome, folders: [], tools: false, hasText: false,
      launchFolder, canHaveTools, isMoving: false, isTooOld: false, ended: new AbortController(), isProtected, refused: null, isChecked: false,
    };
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
        log.info(`[opencode] ${own.key}: not started further: its folder has OpenCode settings now`);
      }
    }
    return own.refused;
  }

  /** Refused after its start was over: it ends, as a failed start, and the user is told why (main.js). */
  function endRefused(session, own) {
    if (session.opencode === own && !session.exited) refuse(own.key, session, own.refused);
  }

  // --- The launch ---

  /**
   * How an OpenCode session starts, decided right before its process: { error }
   * when it must not start, or the plan for command and started. Only a session
   * with the tools, or with a model or effort, starts through the script.
   */
  function plan({ launchId, projectPath, isNew, options, shell }) {
    const model = options?.opencodeModel || undefined;
    const variant = options?.opencodeEffort || undefined;
    const mode = model || variant ? 'required' : 'optional';
    const canHaveTools = platform !== 'win32' && !runsOwnServer(options?.customArgs);
    const tools = canHaveTools && !!settingsFor(projectPath).agentSessions;
    // Only main.js sets `launch`, for a session that another one asked for.
    const isProtected = !!options?.launch;
    const decided = { openCodeId: launchId, isNew, tools, canHaveTools, mode, model, variant, script: null, launchFolder: null, isProtected };
    if (!tools && mode === 'optional') return decided;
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
    // herdr-core keeps it, for the next start of the app.
    try { session.pty?.relabel?.({ opencodeState: stateHome }); } catch {}
    const link = linkFor(stateHome);
    return {
      service: link.service,
      sessions: {
        create: input => (recheck(session, own) ? { ok: false, error: own.refused } : link.sessions.create(input)),
        async setInstructions(openCodeId, folder, text) {
          const written = await setText(link, openCodeId, folder, text);
          own.hasText = written.ok;
          return written;
        },
      },
      attach: directory => (recheck(session, own) ? null : attach(own, link, directory)),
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
    const own = makeOwn(key, decided.openCodeId, { launchFolder: decided.launchFolder, canHaveTools: decided.canHaveTools, isProtected: decided.isProtected });
    session.opencode = own;
    if (decided.tools) giveTools(own);
    else if (!decided.isNew && decided.canHaveTools && hasRecordedText(decided.openCodeId)) takeAwayOldText(session, own);
    if (!decided.script) {
      if (!decided.tools) return null;
      // The first request comes now, while open-terminal still waits for this: it tells the caller.
      if (recheck(session, own)) return Promise.resolve({ ok: false, error: own.refused });
      attachLater(session, own);
      return null;
    }
    const done = prepare({
      launchFolder: decided.launchFolder, openCodeId: decided.openCodeId, directory: session.projectPath,
      isNew: decided.isNew, tools: decided.tools, model: decided.model, variant: decided.variant,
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
      return { ok: false, error: NOT_STARTED };
    });
    return decided.mode === 'required' ? done : null;
  }

  // --- Afterwards ---

  /** A session herdr-core kept running: its tools come back as its folder's setting says. */
  function adopted(key, session, labels = {}) {
    const stateHome = path.isAbsolute(String(labels.opencodeState || '')) ? labels.opencodeState : defaultStateHome;
    const own = makeOwn(key, session.pendingLaunch?.tag || key, { stateHome });
    session.opencode = own;
    if (own.canHaveTools && settingsFor(session.projectPath).agentSessions) {
      giveTools(own);
      attachLater(session, own);
    } else if (hasRecordedText(own.openCodeId)) {
      // It had them when the app quit: its text must not say that it still has.
      takeAwayOldText(session, own);
    }
  }

  /** It ended (or the app quits without herdr-core). What a newer process of it holds stays. */
  function exited(session) {
    const own = session?.opencode;
    if (!own) return;
    session.opencode = null;
    own.ended.abort();
    letGo(own);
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
      if (own.refused) continue; // it is ending, without the tools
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

  /** A session in another folder now (OpenCode's database says so): the new folder first, then the old one goes. */
  async function move(session, own, directory) {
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
      if (real && !own.folders.includes(real)) move(session, own, directory);
    }
  }

  /** At the start of the app: the launch folders of earlier runs, not those of this one's launches. */
  function removeOldLaunches() {
    const kept = new Set(liveSessions().map(session => session.opencode.launchFolder));
    removeLaunchFolders(launchDir, folder => !kept.has(folder));
  }

  /** The app quits: every connection closes. herdr-core's sessions get their tools back at the next start. */
  function close() {
    isClosed = true;
    for (const link of links.values()) link.host.close();
  }

  return { plan, command, discard, started, adopted, exited, rekey, settingsChanged, checkMoves, removeOldLaunches, close };
}

module.exports = { createOpencodeTools, serverName, instructionsFor, NOT_STARTED, NEED_VERSION };
