const path = require('path');
const fs = require('fs');

/**
 * Fork / plan-accept detection for active PTY sessions.
 * Call init(ctx) once with shared context.
 */
const { emit } = require('./broadcast');

let PROJECTS_DIR, activeSessions, log, rekeyMcpServer, copySessionAssignment, rekeySessionLaunch;
// The ids claimed for a session, for as long as the app runs: a Claude
// session's when it starts fresh (not when it is resumed) or is picked up from
// herdr-core, and any id given to a session later. A transcript whose id is
// claimed goes to no other session, even if its own has exited or changed id.
let claimedIds = new Set();

function init(ctx) {
  PROJECTS_DIR = ctx.PROJECTS_DIR;
  activeSessions = ctx.activeSessions;
  log = ctx.log;
  rekeyMcpServer = ctx.rekeyMcpServer;
  // A fork inherits its parent's project and track (db.js). Optional so the
  // tests that exercise detection alone need not provide it.
  copySessionAssignment = ctx.copySessionAssignment || null;
  // Who launched the session, its squad and its token belong to the launch,
  // not to the session a fork starts from (db.js). Optional for the same reason.
  rekeySessionLaunch = ctx.rekeySessionLaunch || null;
  claimedIds = new Set();
}

/**
 * Remember that an id is a session's: claimed from its start or when it is
 * picked up (main.js, claimKnownClaudeId), or given to it here or by
 * resolvePendingLaunches.
 */
function claimSessionId(id) {
  claimedIds.add(id);
}

function isSessionIdClaimed(id) {
  return claimedIds.has(id);
}

// --- Fork / plan-accept detection ---

/** Read first few lines of a new .jsonl to extract signals.
 *  Skips file-history-snapshot lines which can be very large (tens of KB)
 *  and reads up to 512KB to find the first user/assistant entry. */
function readNewSessionSignals(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(524288);
    const bytesRead = fs.readSync(fd, buf, 0, 524288, 0);
    fs.closeSync(fd);
    const head = buf.toString('utf8', 0, bytesRead);
    const lines = head.split('\n').filter(Boolean);
    let forkedFrom = null;
    let planContent = false;
    let slug = null;
    let parentSessionId = null;
    let hasSnapshots = false;
    for (const line of lines) {
      const entry = JSON.parse(line);
      // Skip snapshot lines — they carry no fork/session signals
      if (entry.type === 'file-history-snapshot') { hasSnapshots = true; continue; }
      if (entry.forkedFrom) forkedFrom = entry.forkedFrom.sessionId;
      if (entry.planContent) planContent = true;
      if (entry.slug && !slug) slug = entry.slug;
      // --fork-session copies messages with original sessionId
      if (entry.sessionId && !parentSessionId) parentSessionId = entry.sessionId;
      // Stop after finding a user or assistant message
      if (entry.type === 'user' || entry.type === 'assistant') break;
    }
    return { forkedFrom, planContent, slug, parentSessionId, hasSnapshots };
  } catch {
    return { forkedFrom: null, planContent: false, slug: null, parentSessionId: null, hasSnapshots: false };
  }
}

/** Read tail of old session file for ExitPlanMode and slug */
function readOldSessionTail(filePath) {
  try {
    const stat = fs.statSync(filePath);
    const size = stat.size;
    const readSize = Math.min(size, 8192);
    const buf = Buffer.alloc(readSize);
    const fd = fs.openSync(filePath, 'r');
    fs.readSync(fd, buf, 0, readSize, size - readSize);
    fs.closeSync(fd);
    const tail = buf.toString('utf8');
    const hasExitPlanMode = tail.includes('ExitPlanMode');
    // Extract slug from tail (last occurrence)
    let slug = null;
    const slugMatches = tail.match(/"slug"\s*:\s*"([^"]+)"/g);
    if (slugMatches) {
      const last = slugMatches[slugMatches.length - 1].match(/"slug"\s*:\s*"([^"]+)"/);
      if (last) slug = last[1];
    }
    return { hasExitPlanMode, slug };
  } catch {
    return { hasExitPlanMode: false, slug: null };
  }
}

/**
 * Waiting for its id: launched as a fork under a temporary id, and no
 * transcript has been given to it yet. Since a fork is started with the id
 * chosen for it (harnesses/claude.js) only a fork that an older build started
 * and herdr-core kept running is ever waiting; every other session's map key is
 * already its real id. A session that was given its id has its pendingLaunch
 * cleared (here and in resolvePendingLaunches), and so do its herdr-core labels.
 */
function isWaitingForId(session) {
  return !session.exited && !!session.pendingLaunch && !session.realSessionId;
}

/**
 * Is this transcript already some other session's? Another live session has
 * the id as its key or as the real id it adopted, or the id was claimed for a
 * session this run (which may have exited or changed id since). Then it is not
 * a new id for the session being checked: a live source whose fork was claimed would
 * otherwise take the fork's id, and its launch data with it.
 */
function belongsToAnotherSession(session, id) {
  if (claimedIds.has(id)) return true;
  for (const [key, other] of activeSessions) {
    if (other === session || other.exited) continue;
    if (key === id || other.realSessionId === id) return true;
  }
  return false;
}

/**
 * Is a fork of this session waiting for its id? Then a new transcript naming
 * this session as its source may be that fork's, and the session leaves it for
 * a later look: the fork may take another transcript, or exit.
 */
function aForkOfIsWaiting(session, sessionId) {
  for (const other of activeSessions.values()) {
    if (other !== session && isWaitingForId(other) && other.forkFrom === sessionId) return true;
  }
  return false;
}

/** Detect fork or plan-accept transitions for active PTY sessions in a folder */
function detectSessionTransitions(folder) {
  const folderPath = path.join(PROJECTS_DIR, folder);
  let currentFiles;
  try {
    currentFiles = fs.readdirSync(folderPath).filter(f => f.endsWith('.jsonl'));
  } catch { return; }

  for (const [sessionId, session] of [...activeSessions]) {
    // A session whose real id has already been adopted (by the launch matcher,
    // which claims forks) must not be transitioned a second time.
    if (session.realSessionId) continue;
    if (session.exited || session.isPlainTerminal || !session.knownJsonlFiles || session.projectFolder !== folder) {
      if (!session.exited && !session.isPlainTerminal && session.forkFrom) {
        log.info(`[fork-detect] skipped session=${sessionId} forkFrom=${session.forkFrom||'none'} reason=${session.exited ? 'exited' : session.isPlainTerminal ? 'terminal' : !session.knownJsonlFiles ? 'noKnown' : 'folderMismatch('+session.projectFolder+' vs '+folder+')'}`);
      }
      continue;
    }

    const newFiles = currentFiles.filter(f => !session.knownJsonlFiles.has(f));

    if (newFiles.length > 0) log.debug(`[detect] session=${sessionId} forkFrom=${session.forkFrom||'none'} folder=${folder} newFiles=${newFiles.length} knownCount=${session.knownJsonlFiles.size} currentCount=${currentFiles.length}`);

    if (newFiles.length === 0) continue;

    const emptyFiles = new Set(); // files with no signals yet (still being written)

    for (const newFile of newFiles) {
      const newFilePath = path.join(folderPath, newFile);
      const newId = path.basename(newFile, '.jsonl');
      // The session's own transcript (a fork's, from the id it was started with)
      // is never a change of id. Nor is another session's: live, or claimed for
      // a session earlier in this run. Either way nothing is left to do, so it
      // counts as known.
      if (newId === sessionId || belongsToAnotherSession(session, newId)) continue;
      const signals = readNewSessionSignals(newFilePath);

      // File exists but has no parseable content yet — skip and retry next cycle
      // But if the file's mtime is older than 1 hour, treat it as stale and archive it
      if (!signals.forkedFrom && !signals.parentSessionId && !signals.slug && !signals.planContent) {
        // Fork file with only snapshots (no user turn yet) — a fork waiting for its id (older build) matches it immediately
        if (signals.hasSnapshots && session.forkFrom && isWaitingForId(session)) {
          log.info(`[detect] session=${sessionId} matching snapshot-only fork file=${newId}`);
          // Fall through to matching logic — will match via the fork-snapshot path below
        } else {
          let stale = false;
          try {
            const mtime = fs.statSync(path.join(folderPath, newFile)).mtimeMs;
            if (Date.now() - mtime > 3600000) stale = true;
          } catch {}
          if (stale) {
            log.info(`[detect] session=${sessionId} archiving stale empty file=${newId}`);
          } else {
            emptyFiles.add(newFile);
          }
          continue;
        }
      }

      if (session.forkFrom) {
        log.info(`[detect] session=${sessionId} checking newFile=${newId} signals=${JSON.stringify({forkedFrom: signals.forkedFrom||null, parentSessionId: signals.parentSessionId||null, slug: signals.slug||null})} forkFrom=${session.forkFrom}`);
      } else {
        log.debug(`[detect] session=${sessionId} checking newFile=${newId} signals=${JSON.stringify({forkedFrom: signals.forkedFrom||null, parentSessionId: signals.parentSessionId||null, slug: signals.slug||null})} forkFrom=none`);
      }

      let matched = false;

      // A session forking inside its own CLI: the new transcript names it as its source.
      const ownFork = signals.forkedFrom === sessionId;
      if (ownFork) matched = true;
      // Only a fork that an older build started under a temporary id (and
      // herdr-core kept running) waits for its id. It finds it through the
      // source it was forked from; a session whose id is known never does.
      // Such a fork whose transcript names an older ancestor (forked from a
      // branched session) is not found: that case is left as it is.
      if (!matched && isWaitingForId(session) && session.forkFrom) {
        // Fork: forkedFrom.sessionId is the session it was forked from
        if (signals.forkedFrom === session.forkFrom) matched = true;
        // --fork-session: new file's parentSessionId matches the forkFrom source,
        // and the new file's name (newId) differs from both our PTY id and the source
        else if (signals.parentSessionId === session.forkFrom && newId !== session.forkFrom) matched = true;
        // A fork's file as the CLI writes it: its own id on every row and snapshots,
        // and nothing that names a source, a slug or a plan. The file's own id
        // is not a source.
        else if (signals.hasSnapshots && !signals.forkedFrom && (!signals.parentSessionId || signals.parentSessionId === newId)
          && !signals.slug && !signals.planContent) matched = true;
      }

      if (session.forkFrom && !matched) {
        log.info(`[detect] session=${sessionId} NO MATCH for newFile=${newId} forkFrom=${session.forkFrom} parentSessionId=${signals.parentSessionId||'null'} forkedFrom=${signals.forkedFrom||'null'}`);
      }

      // A fork of this session is still waiting for its transcript and may own
      // this one. Look again next time (as for an empty file).
      if (ownFork && aForkOfIsWaiting(session, sessionId)) {
        log.info(`[detect] session=${sessionId} leaves newFile=${newId} to a fork that is still waiting`);
        emptyFiles.add(newFile);
        continue;
      }

      // Plan-accept: shared slug + planContent + old session has ExitPlanMode
      if (!matched && signals.planContent && signals.slug) {
        const oldFilePath = path.join(folderPath, sessionId + '.jsonl');
        const oldTail = readOldSessionTail(oldFilePath);
        if (oldTail.hasExitPlanMode && oldTail.slug === signals.slug) {
          // Temporal check: new file created within 30s of old file's last modification
          try {
            const oldMtime = fs.statSync(oldFilePath).mtimeMs;
            const newMtime = fs.statSync(newFilePath).mtimeMs;
            if (Math.abs(newMtime - oldMtime) < 30000) {
              matched = true;
            }
          } catch {}
        }
      }

      if (matched) {
        log.info(`[session-transition] ${sessionId} → ${newId} (${signals.forkedFrom || session.forkFrom ? 'fork' : 'plan-accept'})`);
        session.knownJsonlFiles = new Set(currentFiles);
        session.realSessionId = newId;
        session.pendingLaunch = null;
        claimSessionId(newId);
        // Update slug from new session
        if (signals.slug) session.sessionSlug = signals.slug;
        activeSessions.delete(sessionId);
        activeSessions.set(newId, session);
        // In herdr-core the labels say which session this is on the next start.
        session.pty?.relabel?.({ sid: newId, pendingTag: '', pendingSpawnedAt: '' });
        // Re-key MCP server to match new session ID
        rekeyMcpServer(sessionId, newId);
        if (copySessionAssignment) {
          // The launch id carries the filing when the session was started from
          // a project; otherwise a fork inherits the filing of its source.
          try {
            const copied = copySessionAssignment(sessionId, newId);
            if (!copied && session.forkFrom) copySessionAssignment(session.forkFrom, newId);
          } catch (err) { log.error?.('[session-transition] assignment copy failed', err); }
        }
        if (rekeySessionLaunch) {
          try { rekeySessionLaunch(sessionId, newId); } catch (err) { log.error?.('[session-transition] launch move failed', err); }
        }
        emit('session-forked', sessionId, newId);
        break; // Only one transition per session per flush
      }
    }

    // Update known files, but exclude empty ones so they get rechecked next cycle
    const updated = new Set(currentFiles);
    for (const f of emptyFiles) updated.delete(f);
    session.knownJsonlFiles = updated;
  }
}


module.exports = { init, detectSessionTransitions, claimSessionId, isSessionIdClaimed };
