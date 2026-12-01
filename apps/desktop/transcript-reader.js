// Read a transcript a bit at a time: only the lines written since the last
// read. The cursor is a byte offset just past the last complete line, so a
// line the CLI is still writing is left for the next read.

const fs = require('fs');

/**
 * The parsed entries after `cursor`, and the cursor for the next read. When
 * the file is shorter than the cursor (it was rewritten), reading starts over
 * from the top and `reset` is true.
 */
function readTranscriptSince(filePath, cursor = 0) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    let start = Number.isInteger(cursor) && cursor >= 0 ? cursor : 0;
    let reset = false;
    if (start > size) { start = 0; reset = true; }
    if (start === size) return { entries: [], cursor: start, reset };
    const buffer = Buffer.alloc(size - start);
    fs.readSync(fd, buffer, 0, buffer.length, start);
    const end = buffer.lastIndexOf(0x0a);
    if (end === -1) return { entries: [], cursor: start, reset };
    const entries = [];
    for (const line of buffer.subarray(0, end).toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      try { entries.push(JSON.parse(line)); } catch {}
    }
    return { entries, cursor: start + end + 1, reset };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * The viewer entries of a cached session written after `cursor`, for any CLI:
 * read from its transcript file and mapped by the harness, or, for a CLI that
 * keeps its sessions in a database, asked of the harness itself. The cursor is
 * opaque to callers either way: a byte offset, or the harness's own position.
 */
function readViewerEntriesSince(harness, row, cursor = 0) {
  if (typeof harness.readEntriesSince === 'function') return harness.readEntriesSince(row, cursor || 0);
  const read = readTranscriptSince(harness.transcriptPath(row), cursor || 0);
  return { entries: harness.toViewerEntries(read.entries), cursor: read.cursor, reset: read.reset };
}

// --- Parts of a conversation ---
// A transcript also holds what the CLI writes for itself (data-flow records,
// titles, modes…), hundreds in a row at times. Parts are cut from the
// conversation alone, so one is never made only of entries no view shows.

/** Whether a viewer entry belongs to the conversation: its messages, tool calls and their results. */
function isConversationEntry(entry) {
  return !!entry && (entry.type === 'user' || entry.type === 'assistant') && !entry.isMeta;
}

/**
 * Whether an entry is a message, the user's or the agent's: something to read,
 * as the phone's chat shows it (cleanText in its sessions/transcript.ts). Tool
 * calls, their results, thinking and a command's output are not.
 */
function isMessageEntry(entry) {
  const content = entry.message?.content;
  const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
  if (!Array.isArray(blocks)) return false;
  return blocks.some(block => {
    if (block?.type === 'image') return true;
    if (block?.type !== 'text' || typeof block.text !== 'string') return false;
    if (entry.type === 'user' && /<local-command-stdout>/.test(block.text)) return false;
    return !!block.text
      .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
      .replace(/<\/?[a-zA-Z][a-zA-Z0-9_-]*(?:\s[^>]*)?\/?>/g, '')
      .trim();
  });
}

/**
 * The conversation's entries from `start` to `end`. `before` is where they
 * start, for conversationBefore: a place counted from the beginning, so what
 * is written later does not move it. `earlier` is how many messages come first.
 */
function conversationPart(conversation, start, end) {
  return {
    entries: conversation.slice(start, end),
    before: start,
    earlier: conversation.slice(0, start).filter(isMessageEntry).length,
  };
}

/** The last `count` entries of the conversation. */
function conversationTail(entries, count) {
  const conversation = entries.filter(isConversationEntry);
  return conversationPart(conversation, Math.max(0, conversation.length - count), conversation.length);
}

/** The last `count` messages before the place `before`, with the tool calls between them. */
function conversationBefore(entries, before, count) {
  const conversation = entries.filter(isConversationEntry);
  const end = Math.min(before, conversation.length);
  let start = end;
  for (let found = 0; start > 0 && found < count;) {
    start--;
    if (isMessageEntry(conversation[start])) found++;
  }
  return conversationPart(conversation, start, end);
}

module.exports = { readTranscriptSince, readViewerEntriesSince, conversationTail, conversationBefore };
