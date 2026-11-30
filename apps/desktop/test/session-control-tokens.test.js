// The secret each session's CLI sends to Switchboard's MCP server. The
// database is a fake here, except in the last tests: db.js needs Electron.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createControlTokens } = require('../session-control-tokens');

const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');

/** What db.js keeps of the tokens: one hash for each session. */
function createDb() {
  const hashes = new Map(); // session id → hash
  const lookups = [];
  return {
    hashes,
    lookups,
    setControlTokenHash: (id, hash) => { hashes.set(id, hash); },
    sessionIdForTokenHash(hash) {
      lookups.push(hash);
      return [...hashes].find(([, saved]) => saved === hash)?.[0] ?? null;
    },
  };
}

test('a token is 32 random bytes in base64url, and only its hash is stored', () => {
  const db = createDb();
  const sizes = [];
  const bytes = Buffer.alloc(32, 0xfb);
  const tokens = createControlTokens({ db, randomBytes: (size) => { sizes.push(size); return bytes; } });
  const token = tokens.issue('s1');
  assert.deepEqual(sizes, [32]);
  assert.equal(token, bytes.toString('base64url'));
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.match(token, /[_-]/, 'in base64url: not in base64, which has + and /');
  assert.deepEqual([...db.hashes], [['s1', sha256(token)]]);
  assert.match(db.hashes.get('s1'), /^[0-9a-f]{64}$/);
  assert.equal(tokens.resolve(token), 's1');
});

test('without other random bytes, every token is different', () => {
  const tokens = createControlTokens({ db: createDb() });
  const issued = new Set(Array.from({ length: 50 }, (_, i) => tokens.issue(`s${i}`)));
  assert.equal(issued.size, 50);
  for (const token of issued) assert.match(token, /^[A-Za-z0-9_-]{43}$/);
});

test("a new token replaces the session's old one, and no other session's", () => {
  const tokens = createControlTokens({ db: createDb() });
  const other = tokens.issue('s2');
  const first = tokens.issue('s1');
  const second = tokens.issue('s1');
  assert.deepEqual([first, second, other].map(tokens.resolve), [null, 's1', 's2']);
});

test('what does not look like a token is refused before the database is asked', () => {
  const db = createDb();
  const tokens = createControlTokens({ db });
  const token = tokens.issue('s1');
  const wrong = [
    undefined, null, true, 0, 1n, Symbol('token'), () => token, {}, [], [token], Buffer.from(token), new String(token),
    { toString: () => token, length: 43 }, '', ' ', token.slice(1), `${token}A`, `${token}\n`, ` ${token}`, `Bearer ${token}`,
    `${token.slice(1)}=`, `${token.slice(1)}+`, `${token.slice(1)}/`, `${token.slice(1)}é`, `${token.slice(1)}\0`,
    db.hashes.get('s1'), `${token},${token}`, 's1',
  ];
  for (const value of wrong) assert.equal(tokens.resolve(value), null, typeof value === 'symbol' ? 'a symbol' : `${typeof value} ${value}`);
  assert.deepEqual(db.lookups, []);
  // One that looks right is looked up, by its hash.
  const unknown = 'A'.repeat(43);
  assert.equal(tokens.resolve(unknown), null);
  assert.deepEqual(db.lookups, [sha256(unknown)]);
});

// --- With the real database ---

/** Run `body` under Electron, over the real db.js in a temporary data folder. */
function onRealDatabase(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-tokens-db-'));
  try {
    const result = spawnSync(require('electron'), ['-e', `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      const path = require('node:path');
      const { createControlTokens } = require('./session-control-tokens');
      let db = require('./db');
      const reopen = () => {
        db.closeDb();
        delete require.cache[require.resolve('./db')];
        db = require('./db');
      };
      ${body}
      db.closeDb();
    `], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SWITCHBOARD_DATA_DIR: dir },
      encoding: 'utf8',
      timeout: 30_000,
      killSignal: 'SIGKILL',
    });
    assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('with the real database, a token follows its session to a new id and works after a restart', () => {
  onRealDatabase(`
    let tokens = createControlTokens({ db });
    const token = tokens.issue('s1');
    const other = tokens.issue('other');
    assert.match(db.getMeta('s1').controlTokenHash, /^[0-9a-f]{64}$/);
    assert.equal(tokens.resolve(token), 's1');
    db.rekeySessionLaunch('s1', 's2');
    assert.equal(tokens.resolve(token), 's2');
    assert.equal(createControlTokens({ db }).resolve(token), 's2', 'another one over the same database');

    reopen();
    tokens = createControlTokens({ db });
    assert.deepEqual([token, other].map(tokens.resolve), ['s2', 'other']);
    // The old id, opened again, is another session: its token is its own.
    const reopened = tokens.issue('s1');
    assert.deepEqual([token, reopened].map(tokens.resolve), ['s2', 's1']);
    const renewed = tokens.issue('s2');
    assert.deepEqual([token, renewed, reopened, other].map(tokens.resolve), [null, 's2', 's1', 'other']);

    // No token is in any file of the data folder.
    const files = fs.readdirSync(process.env.SWITCHBOARD_DATA_DIR, { recursive: true, withFileTypes: true }).filter(f => f.isFile());
    const contents = files.map(f => fs.readFileSync(path.join(f.parentPath, f.name), 'latin1')).join('');
    assert.ok(contents.includes(db.getMeta('s2').controlTokenHash), 'the files that were searched have the hashes');
    for (const secret of [token, other, reopened, renewed]) assert.equal(contents.includes(secret), false);
  `);
});

test('with the real database, deleting every hash makes every token an old one and changes nothing else', () => {
  onRealDatabase(`
    const tokens = createControlTokens({ db });
    db.setName('s1', 'Named');
    db.toggleStar('s1');
    db.setSessionAssignment('s1', 'p1', 't1');
    db.setSessionLaunch('s1', { launchedBy: 'root', squadId: 'sq', squadName: 'claude-1' });
    db.setSessionLaunch('no-token', { launchedBy: 's1', squadId: 'sq', squadName: 'codex-1' });
    const before = { ...db.getMeta('s1') };
    const issued = ['s1', 's2', 's3'].map(tokens.issue);
    assert.deepEqual(issued.map(tokens.resolve), ['s1', 's2', 's3']);

    db.clearControlTokenHashes();
    assert.deepEqual(issued.map(tokens.resolve), [null, null, null]);
    assert.deepEqual([...db.getAllMeta().values()].filter(row => row.controlTokenHash !== null), []);
    assert.deepEqual({ ...db.getMeta('s1') }, before, 'its name, its star, its project and its squad stay');
    assert.equal(db.getMeta('no-token').launchedBy, 's1');
    db.clearControlTokenHashes();

    const renewed = tokens.issue('s1');
    assert.deepEqual([issued[0], renewed].map(tokens.resolve), [null, 's1'], 'a new token works');
    reopen();
    assert.deepEqual([issued[1], renewed].map(createControlTokens({ db }).resolve), [null, 's1']);
  `);
});

test('with the real database, one token stops working, whatever its session is called by then, and no other', () => {
  onRealDatabase(`
    const tokens = createControlTokens({ db });
    const hashOf = id => db.getMeta(id)?.controlTokenHash ?? null;
    db.setSessionLaunch('s1', { launchedBy: 'root', squadId: 'sq', squadName: 'claude-1' });
    const [first, other] = ['s1', 'other'].map(tokens.issue);
    const firstHash = hashOf('s1');
    db.rekeySessionLaunch('s1', 's2');
    const reopened = tokens.issue('s1');
    const rows = db.getAllMeta().size;

    db.clearControlTokenHash(firstHash);
    assert.deepEqual([first, other, reopened].map(tokens.resolve), [null, 'other', 's1']);
    assert.deepEqual([hashOf('s2'), db.getMeta('s2').squadName], [null, 'claude-1'], 'only the hash is gone');

    // Again, or for one that was replaced, nothing happens; and no row is made.
    const replaced = hashOf('s1');
    const renewed = tokens.issue('s1');
    for (const hash of [firstHash, replaced, 'nothing', '', null, undefined]) db.clearControlTokenHash(hash);
    assert.deepEqual([other, renewed].map(tokens.resolve), ['other', 's1']);
    assert.equal(db.getAllMeta().size, rows);
  `);
});
