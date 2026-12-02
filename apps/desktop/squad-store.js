// The files of a squad (design 8), in DATA_DIR/squads/<squadId>/:
//   messages/<NNNN>-<from>-to-<to>.md  one per message, numbered in order: From:,
//                                      To:, Subject: and At: lines, an empty line, the body
//   cursors/<name>                     the last number a member has read
//   story.md                           the members and every message, for the user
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

  /** story.md, written again: its members ({ name, cli, project, state }) and every message. Returns the file. */
  function writeStory(squadId, members) {
    const messages = messageFiles(squadId).map(readMessage);
    const lines = [
      '# Squad messages', '',
      '| Name | CLI | Project | State |', '|---|---|---|---|',
      ...members.map(member => `| ${[member.name, member.cli, member.project, member.state].map(cell).join(' | ')} |`), '',
      '## Messages', '',
    ];
    if (!messages.length) lines.push('None yet.', '');
    for (const message of messages) {
      lines.push(`### ${numbered(message.number)} · ${message.from} → ${message.to}: ${message.subject}`, '', `At: ${message.at}`, '', message.body, '');
    }
    const file = path.join(folder(squadId), 'story.md');
    writeWhole(file, lines.join('\n'));
    return file;
  }

  return { post, unread, writeStory };
}

module.exports = { createSquadStore };
