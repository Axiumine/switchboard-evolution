// The secret each session's CLI sends to Switchboard's MCP server
// (session-control-mcp.js). It is all that says which session calls, so the
// database keeps only its hash, in the session's row. The hash moves with the
// row's launch data when the session's id changes (db.js, rekeySessionLaunch).

const crypto = require('crypto');

const TOKEN_BYTES = 32;
const TOKEN = /^[A-Za-z0-9_-]{43}$/; // that many bytes in base64url

function hashOf(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** `db` is db.js: setControlTokenHash and sessionIdForTokenHash. */
function createControlTokens({ db, randomBytes = crypto.randomBytes }) {
  /** A new token for a session. The one it had stops working. */
  function issue(sessionId) {
    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    db.setControlTokenHash(sessionId, hashOf(token));
    return token;
  }

  /** The id a token's session has now, or null when it is nobody's. */
  function resolve(token) {
    if (typeof token !== 'string' || !TOKEN.test(token)) return null;
    return db.sessionIdForTokenHash(hashOf(token));
  }

  return { issue, resolve };
}

module.exports = { createControlTokens };
