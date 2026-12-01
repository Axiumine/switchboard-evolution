// .env files (dotenv): their colours and their syntax errors. Dotenv has no
// official grammar; this follows what dotenv, python-dotenv and Docker Compose
// agree on:
//
//   # a comment                      KEY=value            export KEY=value
//   KEY="double quoted, \n escapes"  KEY='single, literal' KEY=`backticks`
//   KEY=plain value # a comment      ${NAME}, ${NAME:-default} and $NAME in a value
//
// A quoted value may span lines. Nothing here depends on CodeMirror's view: the
// language mode is a legacy stream parser, and envDiagnostics reads plain text.

/**
 * The files read as dotenv: .env, .env.local, .env.production.local … A name
 * ending in a language's extension (.env.sh, .env.json) is that language's.
 * A file called <name>.env is found by its extension (languages.mjs).
 */
const ENV_FILE = /^\.env(\.(?!(?:sh|bash|zsh|js|mjs|cjs|ts|mts|cts|json|jsonc|ya?ml|toml|md|py|rb|php|xml|html?)$)[\w-]+)*$/i;

const KEY = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const QUOTE_NAMES = { '"': 'double quote', "'": 'single quote', '`': 'backtick' };

const isBlank = ch => ch === ' ' || ch === '\t';

// ── Colours ──────────────────────────────────────────────────────────

/** A legacy mode (StreamLanguage) for .env files. */
const envMode = {
  name: 'env',
  startState: () => ({ quote: null, value: false, closed: false }),
  languageData: { commentTokens: { line: '#' } },
  token(stream, state) {
    if (state.quote) return quotedToken(stream, state);
    if (stream.sol()) { state.value = false; state.closed = false; }
    if (stream.eatSpace()) return null;

    if (!state.value) {
      if (stream.peek() === '#') { stream.skipToEnd(); return 'comment'; }
      if (stream.match(/^export(?=[ \t]+[^=\s])/)) return 'keyword';
      if (stream.match(/^[A-Za-z_][\w.-]*(?=[ \t]*=)/)) return 'def';
      if (stream.match(/^[A-Za-z_][\w.-]*[ \t]*$/)) return 'def'; // a name without a value
      if (stream.eat('=')) { state.value = true; return 'operator'; }
      stream.skipToEnd();
      return 'invalid';
    }

    // After the closing quote only a comment may follow.
    if (state.closed) {
      const comment = stream.peek() === '#';
      stream.skipToEnd();
      return comment ? 'comment' : 'invalid';
    }
    const ch = stream.peek();
    if (ch === '#' && isBlank(stream.string.charAt(stream.pos - 1))) { stream.skipToEnd(); return 'comment'; }
    if (ch === '"' || ch === "'" || ch === '`') {
      stream.next();
      state.quote = ch;
      return quotedToken(stream, state);
    }
    if (stream.match(/^\$\{[^}]*\}?/) || stream.match(/^\$[A-Za-z_]\w*/)) return 'variable-2';
    // A plain value runs to the end of the line, or to a " #" that starts a comment.
    while (!stream.eol()) {
      const c = stream.peek();
      if (c === '$') break;
      if (isBlank(c) && stream.match(/^[ \t]+#/, false)) break;
      stream.next();
    }
    if (stream.pos === stream.start) stream.next();
    return 'string';
  },
};

/** The inside of a quoted value, up to the closing quote (which may be on a later line). */
function quotedToken(stream, state) {
  const quote = state.quote;
  if (quote === '"') {
    if (stream.match(/^\$\{[^}"]*\}?/) || stream.match(/^\$[A-Za-z_]\w*/)) return 'variable-2';
    if (stream.match(/^\\./)) return 'string-2';
  }
  while (!stream.eol()) {
    const c = stream.peek();
    if (c === quote) {
      stream.next();
      state.quote = null;
      state.closed = true;
      return 'string';
    }
    // The text before an escape or a ${…} is a token of its own.
    if (quote === '"' && (c === '$' || c === '\\') && stream.pos > stream.start) return 'string';
    stream.next();
  }
  return 'string';
}

// ── Errors ───────────────────────────────────────────────────────────

/**
 * The problems of a .env text as diagnostics ({ from, to, severity, message,
 * source }): errors for what no dotenv reader would take (a line that is not
 * KEY=value, a bad name, a quote that never closes, text after a closing
 * quote, a ${ that never closes) and warnings for what it does take but is
 * probably a slip (a name set twice, a name without a value).
 */
function envDiagnostics(text) {
  const out = [];
  const seen = new Map(); // name → the line that set it first
  const n = text.length;
  let lineNo = 1;
  let counted = 0;
  // Only asked for offsets that grow, so the lines are counted once.
  const lineOf = (offset) => {
    for (; counted < offset; counted++) if (text.charCodeAt(counted) === 10) lineNo++;
    return lineNo;
  };
  const add = (from, to, message, severity = 'error') => {
    out.push({ from, to: Math.min(n, Math.max(to, from + 1)), severity, message, source: 'Env' });
  };
  /** A "${" in text[from, to) with no "}" after it. */
  const unclosedInterpolation = (from, to) => {
    const part = text.slice(from, to);
    for (let at = part.indexOf('${'); at >= 0; at = part.indexOf('${', at + 2)) {
      if (part.indexOf('}', at + 2) < 0) { add(from + at, to, 'Unclosed ${'); return; }
    }
  };

  /** One entry whose text starts at `start` and whose line ends at `end`; where the next line starts. */
  const entry = (start, end, lineEnd) => {
    let k = start;
    const keyword = /^export[ \t]+(?=[^=\s])/.exec(text.slice(start, end));
    if (keyword) k += keyword[0].length;
    let keyEnd = k;
    while (keyEnd < end && !/[\s=]/.test(text[keyEnd])) keyEnd++;
    let eq = keyEnd;
    while (eq < end && isBlank(text[eq])) eq++;
    const key = text.slice(k, keyEnd);

    if (eq >= end || text[eq] !== '=') {
      if (eq >= end && KEY.test(key)) {
        add(k, keyEnd, `${key} has no value: write ${key}= for an empty one`, 'warning');
      } else {
        let last = end;
        while (last > k && isBlank(text[last - 1])) last--;
        add(k, last, 'Expected KEY=value');
      }
      return lineEnd + 1;
    }

    if (!key) {
      add(eq, eq + 1, 'Missing variable name before =');
    } else if (!KEY.test(key)) {
      add(k, keyEnd, `"${key}" is not a valid variable name`);
    } else if (seen.has(key)) {
      add(k, keyEnd, `${key} is already set on line ${seen.get(key)}`, 'warning');
    } else {
      seen.set(key, lineOf(k));
    }

    let v = eq + 1;
    while (v < end && isBlank(text[v])) v++;
    if (v >= end) return lineEnd + 1;

    const quote = text[v];
    if (quote === '"' || quote === "'" || quote === '`') {
      let close = -1;
      for (let c = v + 1; c < n; c++) {
        if (quote === '"' && text[c] === '\\') { c++; continue; }
        if (text[c] === quote) { close = c; break; }
      }
      if (close < 0) {
        // Every reader takes the rest of the file as the value.
        add(v, end, `Unterminated ${QUOTE_NAMES[quote]}: the value never closes`);
        return n + 1;
      }
      if (quote !== "'") unclosedInterpolation(v + 1, close);
      let rest = text.indexOf('\n', close);
      if (rest < 0) rest = n;
      let tail = rest;
      if (tail > close && text.charCodeAt(tail - 1) === 13) tail--;
      let t = close + 1;
      while (t < tail && isBlank(text[t])) t++;
      if (t < tail && text[t] !== '#') {
        let last = tail;
        while (last > t && isBlank(text[last - 1])) last--;
        add(t, last, 'Unexpected text after the closing quote');
      }
      return rest + 1;
    }

    // A plain value ends at the line's end, or at a " #" that starts a comment.
    const comment = /[ \t]#/.exec(text.slice(v, end));
    unclosedInterpolation(v, comment ? v + comment.index : end);
    return lineEnd + 1;
  };

  let pos = 0;
  while (pos <= n) {
    let lineEnd = text.indexOf('\n', pos);
    if (lineEnd < 0) lineEnd = n;
    let end = lineEnd;
    if (end > pos && text.charCodeAt(end - 1) === 13) end--;
    let start = pos;
    while (start < end && isBlank(text[start])) start++;
    pos = start < end && text[start] !== '#' ? entry(start, end, lineEnd) : lineEnd + 1;
  }
  return out.sort((a, b) => a.from - b.from);
}

export { ENV_FILE, envMode, envDiagnostics };
