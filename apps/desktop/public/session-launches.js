// Sessions that other sessions started (session-control.js). A row carries
// `launchedBy`, the id of the session that started it, and `squadName`, its
// name in their squad. From them: the chip of a row, the menu items that open
// the session on the other end or the squad's messages, and the groups of
// "Launched by" in the overview and the drawers. A session whose launcher is
// not listed counts as started by none.
//
// Depends on globals: sessionMap (app.js); cleanDisplayName, escapeHtml,
// escapeAttr (utils.js); openFileInWindow (files-view.js).

const LAUNCH_TITLE_MAX = 40;

/** Who launched whom among `sessions` (any iterable): { parentOf(id) → session | null, childrenOf(id) → session[] }. */
function buildLaunchIndex(sessions) {
  const byId = new Map();
  for (const session of sessions) if (session?.sessionId) byId.set(session.sessionId, session);
  const parentOf = (id) => {
    const launcher = byId.get(id)?.launchedBy;
    return (launcher && launcher !== id && byId.get(launcher)) || null;
  };
  const children = new Map();
  for (const session of byId.values()) {
    const parent = parentOf(session.sessionId);
    if (!parent) continue;
    if (!children.has(parent.sessionId)) children.set(parent.sessionId, []);
    children.get(parent.sessionId).push(session);
  }
  return { parentOf, childrenOf: id => children.get(id) || [] };
}

// Of every session the window knows, made once for what is drawn at once (a
// sidebar, a drawer, the overview) and again for the next drawing.
let launchIndexNow = null;
function currentLaunchIndex() {
  if (!launchIndexNow) {
    launchIndexNow = buildLaunchIndex(sessionMap.values());
    Promise.resolve().then(() => { launchIndexNow = null; });
  }
  return launchIndexNow;
}

/** A session's title as its row shows it, cut to fit a chip. */
function launchTitle(session) {
  const title = cleanDisplayName(session.name || session.aiTitle || session.summary || session.firstPrompt) || 'New session';
  return title.length > LAUNCH_TITLE_MAX ? title.slice(0, LAUNCH_TITLE_MAX - 1) + '…' : title;
}

/**
 * What a session's chip says, { text, title }: who launched it and its name in
 * the squad, or how many it launched when nobody launched it; null otherwise.
 */
function launchChip(session, index) {
  const parent = index.parentOf(session.sessionId);
  if (parent) {
    const title = launchTitle(parent);
    return { text: `↳ ${title}` + (session.squadName ? ` · ${session.squadName}` : ''), title: `Launched by ${title}` };
  }
  const count = index.childrenOf(session.sessionId).length;
  if (!count) return null;
  return { text: `⇢ ${count}`, title: `Started ${count} session${count === 1 ? '' : 's'}` };
}

/** The chip of a session row (sidebar, drawer, track card); '' when it has nothing to say. */
function launchChipHtml(session, index) {
  const chip = launchChip(session, index);
  return chip ? `<span class="pane-tag pane-tag--launch" title="${escapeAttr(chip.title)}">${escapeHtml(chip.text)}</span>` : '';
}

/** The squad's story.md, written now, in a window of its own. */
async function openSquadMessages(session) {
  const { file, error } = await window.api.getSquadStory(session.sessionId);
  if (file) openFileInWindow(file);
  else alert(error);
}

/** A session menu's items: open the session that launched it, those it launched, and its squad's messages. */
function launchMenuItems(session, index, openSession) {
  const items = [];
  const parent = index.parentOf(session.sessionId);
  if (parent) items.push({ label: 'Open launching session', hint: launchTitle(parent), onClick: () => openSession(parent) });
  const children = index.childrenOf(session.sessionId);
  if (children.length) {
    items.push({
      label: 'Launched sessions',
      submenu: children.map(child => ({ label: launchTitle(child), hint: child.squadName || '', onClick: () => openSession(child) })),
    });
  }
  // Only a session of a squad has a name in it.
  if (session.squadName) items.push({ label: 'Squad messages', onClick: () => openSquadMessages(session) });
  return items;
}

/**
 * The group of a session in "Launched by", { key, label }: a launcher that
 * nobody launched is in the group of the sessions it launched; the sessions of
 * a launcher that is in another group have one of their own; the others are
 * together, `last`.
 */
function launchGroupOf(session, index) {
  const head = index.parentOf(session.sessionId) || (index.childrenOf(session.sessionId).length ? session : null);
  if (!head) return { key: 'none', label: 'Not started by a session', last: true };
  const title = launchTitle(head);
  return { key: head.sessionId, label: index.parentOf(head.sessionId) ? `Started by ${title}` : `${title} and the sessions it started` };
}
