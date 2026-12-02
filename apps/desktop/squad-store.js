// The files of a squad (designs 8 and 9), in DATA_DIR/squads/<squadId>/:
//   messages/<NNNN>-<from>-to-<to>.md  one per message, numbered in order: From:,
//                                      To:, Subject: and At: lines, an empty line, the body
//   cursors/<name>                     the last number a member has read
//   status/<name>.md                   what a member does: Issue:, Files:, Next:,
//                                      Blocked: and At: lines
//   claims.json                        the files the members claim, until when:
//                                      [{ path, by, until }], absolute paths; one that
//                                      ends with / claims all that is under it
//   story.md                           the members, their status, the claims and
//                                      every message, for the user
// A squad id and a name are checked before they reach a path. Messages are
// agents' words about the user's work: the folders and files are the user's
// alone (0700 and 0600).

const fs = require('fs');
const path = require('path');

const SQUAD_ID = /^[A-Za-z0-9_-]{1,100}$/;
// A member's name (session-control.js), or "all" and "owner", which are names too.
const NAME = /^[a-z][a-z0-9-]{0,23}$/;
const MESSAGE_FILE = /^(\d{4,})-.+\.md$/;
const ALL = 'all';
const STATUS_FIELDS = [['issue', 'Issue'], ['files', 'Files'], ['next', 'Next'], ['blocked', 'Blocked']];

const numbered = number => String(number).padStart(4, '0');
// What goes in a cell of a Markdown table stays in that cell.
const cell = value => (value === null || value === undefined || value === '' ? '—' : String(value).replace(/\s+/g, ' ').replace(/\|/g, '\\|'));

/** `now()` gives the time of a message, in milliseconds. */
function createSquadStore({ dir, now = Date.now }) {
  function squadDir(squadId) {
    if (!SQUAD_ID.test(String(squadId))) throw new Error('not a squad id');
    return path.join(dir, squadId);
  }

  function checked(name) {
    if (!NAME.test(String(name))) throw new Error('not a name in a squad');
    return name;
  }

  /** A folder of the squad, made when it is not there yet. */
  function folder(squadId, ...parts) {
    const full = path.join(squadDir(squadId), ...parts);
    fs.mkdirSync(full, { recursive: true, mode: 0o700 });
    return full;
  }

  /** A file written whole: whoever reads it never sees half of it. */
  function writeWhole(file, text) {
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, text, { mode: 0o600 });
    fs.renameSync(temporary, file);
  }

  /** The squad's messages as { number, file }, in order. */
  function messageFiles(squadId) {
    const messagesDir = path.join(squadDir(squadId), 'messages');
    let names;
    try {
      names = fs.readdirSync(messagesDir);
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    return names.map(name => ({ number: Number(MESSAGE_FILE.exec(name)?.[1]), file: path.join(messagesDir, name) }))
      .filter(entry => Number.isSafeInteger(entry.number) && entry.number > 0)
      .sort((a, b) => a.number - b.number);
  }

  function readMessage({ number, file }) {
    const text = fs.readFileSync(file, 'utf8');
    const end = text.indexOf('\n\n');
    const fields = {};
    for (const line of (end < 0 ? text : text.slice(0, end)).split('\n')) {
      const colon = line.indexOf(': ');
      if (colon > 0) fields[line.slice(0, colon)] = line.slice(colon + 2);
    }
    return {
      number, from: fields.From ?? null, to: fields.To ?? null, subject: fields.Subject ?? '', at: fields.At ?? null,
      body: end < 0 ? '' : text.slice(end + 2),
    };
  }

  /** Store a message under the next number: { number, file }. */
  function post({ squadId, from, to, subject, body }) {
    checked(from);
    checked(to);
    if (typeof subject !== 'string' || /[\r\n]/.test(subject)) throw new Error('a subject is one line');
    const messagesDir = folder(squadId, 'messages');
    const number = (messageFiles(squadId).at(-1)?.number ?? 0) + 1;
    const file = path.join(messagesDir, `${numbered(number)}-${from}-to-${to}.md`);
    const at = new Date(now()).toISOString();
    fs.writeFileSync(file, `From: ${from}\nTo: ${to}\nSubject: ${subject}\nAt: ${at}\n\n${body}`, { flag: 'wx', mode: 0o600 });
    return { number, file };
  }

  function cursorFile(squadId, name) {
    return path.join(squadDir(squadId), 'cursors', checked(name));
  }

  function readCursor(squadId, name) {
    let text;
    try {
      text = fs.readFileSync(cursorFile(squadId, name), 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return 0;
      throw err;
    }
    const number = Number(text.trim());
    return Number.isSafeInteger(number) && number > 0 ? number : 0;
  }

  /**
   * The messages to `name`, and to all but its own, that it has not read:
   * [{ number, from, to, subject, at, body }]. They are read from then on,
   * unless `peek`.
   */
  function unread(squadId, name, { peek = false } = {}) {
    const after = readCursor(squadId, name);
    const newer = messageFiles(squadId).filter(entry => entry.number > after);
    const messages = newer.map(readMessage).filter(message => message.to === name || (message.to === ALL && message.from !== name));
    if (!peek && newer.length) {
      folder(squadId, 'cursors');
      writeWhole(cursorFile(squadId, name), String(newer.at(-1).number));
    }
    return messages;
  }

  // --- Status (design 9) ---

  function statusFile(squadId, name) {
    return path.join(squadDir(squadId), 'status', `${checked(name)}.md`);
  }

  /** What a member said it does: { issue?, files?, next?, blocked?, at }, or null. */
  function statusOf(squadId, name) {
    let text;
    try {
      text = fs.readFileSync(statusFile(squadId, name), 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
    const status = {};
    for (const line of text.split('\n')) {
      const colon = line.indexOf(': ');
      const key = colon > 0 && [...STATUS_FIELDS, ['at', 'At']].find(([, label]) => label === line.slice(0, colon))?.[0];
      if (key) status[key] = line.slice(colon + 2);
    }
    return status;
  }

  /**
   * Set what a member does. A field left out stays as it was, an empty one
   * goes; each is one line. Returns the status as it is now.
   */
  function setStatus(squadId, name, fields) {
    const status = { ...statusOf(squadId, name) };
    for (const [key] of STATUS_FIELDS) {
      if (fields[key] === undefined) continue;
      const value = String(fields[key]).replace(/\s+/g, ' ').trim();
      if (value) status[key] = value;
      else delete status[key];
    }
    status.at = new Date(now()).toISOString();
    const lines = STATUS_FIELDS.filter(([key]) => status[key]).map(([key, label]) => `${label}: ${status[key]}`);
    folder(squadId, 'status');
    writeWhole(statusFile(squadId, name), `${[...lines, `At: ${status.at}`].join('\n')}\n`);
    return statusOf(squadId, name);
  }

  // --- Claimed files (design 9) ---

  /** A path as claims have it: absolute from `folder`, with a / at the end for a folder. */
  function claimPath(folder, given) {
    const resolved = path.resolve(folder, given);
    return /[\\/]$/.test(given) && !resolved.endsWith(path.sep) ? resolved + path.sep : resolved;
  }

  const isFolder = claimed => claimed.endsWith(path.sep);
  /** Does a claim of a folder take in this path: what is under it, or itself written without its /? */
  const takesIn = (folderPath, other) => other.startsWith(folderPath) || other === folderPath.slice(0, -1);
  const meet = (a, b) => a === b || (isFolder(a) && takesIn(a, b)) || (isFolder(b) && takesIn(b, a));

  /** All the claims, those over too: [{ path, by, until }]. */
  function readClaims(squadId) {
    let text;
    try {
      text = fs.readFileSync(path.join(squadDir(squadId), 'claims.json'), 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    const list = JSON.parse(text);
    return Array.isArray(list) ? list.filter(claim => typeof claim?.path === 'string' && typeof claim.by === 'string' && typeof claim.until === 'string') : [];
  }

  const isOn = claim => Date.parse(claim.until) > now();

  /** Keep only the claims that are not over. */
  function saveClaims(squadId, list) {
    folder(squadId);
    writeWhole(path.join(squadDir(squadId), 'claims.json'), `${JSON.stringify(list.filter(isOn), null, 2)}\n`);
  }

  /** The claims that are not over, in the order they were made: [{ path, by, until }]. */
  function claims(squadId) {
    return readClaims(squadId).filter(isOn).map(({ path: claimed, by, until }) => ({ path: claimed, by, until }));
  }

  /**
   * Claim `paths` (from `folder`) for `minutes`. It is always recorded, as in
   * crew; the claims of others that it meets are { conflicts: [{ path, by, until }] }.
   * A path claimed again takes the new time.
   */
  function claim(squadId, name, folder, paths, minutes) {
    checked(name);
    const wanted = [...new Set(paths.map(given => claimPath(folder, given)))];
    const list = claims(squadId);
    const conflicts = list.filter(other => other.by !== name && wanted.some(own => meet(own, other.path)));
    const until = new Date(now() + minutes * 60_000).toISOString();
    const kept = list.filter(other => other.by !== name || !wanted.includes(other.path));
    saveClaims(squadId, [...kept, ...wanted.map(own => ({ path: own, by: name, until }))]);
    return { conflicts };
  }

  /** Take away a member's claims of `paths` (from `folder`), or all of them with null. Returns how many. */
  function release(squadId, name, paths, folder = null) {
    checked(name);
    const named = paths && new Set(paths.map(given => claimPath(folder ?? path.sep, given)));
    const list = claims(squadId);
    const kept = list.filter(other => other.by !== name || (named && !named.has(other.path)));
    if (kept.length !== list.length) saveClaims(squadId, kept);
    return list.length - kept.length;
  }

  /** story.md, written again: its members ({ name, cli, project, state }), what they do, the claims and every message. Returns the file. */
  function writeStory(squadId, members) {
    const messages = messageFiles(squadId).map(readMessage);
    const lines = [
      '# Squad messages', '',
      '| Name | CLI | Project | State |', '|---|---|---|---|',
      ...members.map(member => `| ${[member.name, member.cli, member.project, member.state].map(cell).join(' | ')} |`), '',
    ];
    // A name that cannot be a file's has no status.
    const statuses = members.filter(member => NAME.test(String(member.name)))
      .map(member => [member.name, statusOf(squadId, member.name)]).filter(([, status]) => status);
    if (statuses.length) {
      lines.push('## Status', '');
      for (const [name, status] of statuses) {
        lines.push(`### ${name}`, '', ...STATUS_FIELDS.filter(([key]) => status[key]).map(([key, label]) => `${label}: ${status[key]}`), `At: ${status.at}`, '');
      }
    }
    const held = claims(squadId);
    if (held.length) {
      lines.push('## Claimed files', '', '| Path | By | Until |', '|---|---|---|', ...held.map(one => `| ${[one.path, one.by, one.until].map(cell).join(' | ')} |`), '');
    }
    lines.push('## Messages', '');
    if (!messages.length) lines.push('None yet.', '');
    for (const message of messages) {
      lines.push(`### ${numbered(message.number)} · ${message.from} → ${message.to}: ${message.subject}`, '', `At: ${message.at}`, '', message.body, '');
    }
    const file = path.join(folder(squadId), 'story.md');
    writeWhole(file, lines.join('\n'));
    return file;
  }

  return { post, unread, writeStory, setStatus, statusOf, claim, release, claims };
}

module.exports = { createSquadStore };
