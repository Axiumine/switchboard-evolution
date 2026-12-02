const { test } = require('node:test');
const assert = require('node:assert/strict');

const claude = require('../harnesses/claude');
const { getHarness, DEFAULT_HARNESS, availableHarnesses } = require('../harnesses');

// buildLaunchArgs was lifted out of main.js's open-terminal handler. These pin
// the exact argv it used to build, so the move stays a move.

test('a new session pre-assigns its id', () => {
  assert.deepEqual(
    claude.buildLaunchArgs({ sessionId: 'abc', isNew: true, options: {} }),
    ['--session-id', 'abc']
  );
});

test('an existing session resumes', () => {
  assert.deepEqual(
    claude.buildLaunchArgs({ sessionId: 'abc', isNew: false, options: {} }),
    ['--resume', 'abc']
  );
});

test('forkFrom wins over both: it forks the source and gives the fork the id chosen for it', () => {
  assert.deepEqual(
    claude.buildLaunchArgs({ sessionId: 'new', isNew: true, options: { forkFrom: 'src' } }),
    ['--resume', 'src', '--fork-session', '--session-id', 'new']
  );
});

test('a fork has all three options before the prompt, also after --mcp-config and --add-dir', () => {
  const args = claude.buildLaunchArgs({
    sessionId: 'new', isNew: true,
    options: { forkFrom: 'src', mcpConfig: '/data/cbm/mcp.json', addDirs: '/one, /two', model: 'opus', initialPrompt: 'ignored' },
  });
  assert.deepEqual(args.slice(0, 11), ['--mcp-config', '/data/cbm/mcp.json', '--add-dir', '/one', '--add-dir', '/two',
    '--resume', 'src', '--fork-session', '--session-id', 'new']);
  // The selector ends the lists of the options before it; nothing positional follows a fork.
  assert.deepEqual(args.slice(11), ['--model', 'opus']);
});

test('dangerouslySkipPermissions suppresses permissionMode', () => {
  // Both set is a real state — the dialog can carry a stale mode alongside the
  // skip toggle — and passing both to claude is an error.
  const args = claude.buildLaunchArgs({
    sessionId: 'a', isNew: true,
    options: { dangerouslySkipPermissions: true, permissionMode: 'plan' },
  });
  assert.ok(args.includes('--dangerously-skip-permissions'));
  assert.ok(!args.includes('--permission-mode'));
});

test('--worktree is dropped on resume, kept on a new session', () => {
  // Resuming must reuse the session's existing directory; spinning up a fresh
  // worktree makes the attach fail.
  const resumed = claude.buildLaunchArgs({
    sessionId: 'a', isNew: false, options: { worktree: true, worktreeName: 'wt' },
  });
  assert.ok(!resumed.includes('--worktree'));

  const fresh = claude.buildLaunchArgs({
    sessionId: 'a', isNew: true, options: { worktree: true, worktreeName: 'wt' },
  });
  assert.deepEqual(fresh, ['--worktree', 'wt', '--session-id', 'a']);
});

test('--worktree goes before the session selector, so without a name it never takes the prompt', () => {
  // The first two are prompts as session-control.js changes them: the space it
  // adds does not keep them from being taken as a name.
  for (const initialPrompt of [' logout', ' --flag', 'Review the login form']) {
    const argv = options => claude.buildLaunchArgs({
      sessionId: 'a', isNew: true, options: { worktree: true, initialPrompt, ...options },
    });
    assert.deepEqual(argv({}), ['--worktree', '--session-id', 'a', initialPrompt]);
    assert.deepEqual(argv({ worktreeName: 'wt' }), ['--worktree', 'wt', '--session-id', 'a', initialPrompt]);
    assert.deepEqual(argv({ addDirs: '/one', permissionMode: 'plan', model: 'opus' }),
      ['--add-dir', '/one', '--worktree', '--session-id', 'a', '--permission-mode', 'plan', '--model', 'opus', initialPrompt]);
  }
});

test('a fork can have a worktree too, before its own three options', () => {
  const fork = options => claude.buildLaunchArgs({ sessionId: 'new', isNew: true, options: { forkFrom: 'src', worktree: true, ...options } });
  const selector = ['--resume', 'src', '--fork-session', '--session-id', 'new'];
  assert.deepEqual(fork({}), ['--worktree', ...selector]);
  assert.deepEqual(fork({ worktreeName: 'wt', initialPrompt: 'ignored' }), ['--worktree', 'wt', ...selector]);
});

test('addDirs splits on commas and trims, skipping empties', () => {
  const args = claude.buildLaunchArgs({
    sessionId: 'a', isNew: true, options: { addDirs: ' /one , , /two ' },
  });
  assert.deepEqual(args, ['--add-dir', '/one', '--add-dir', '/two', '--session-id', 'a']);
});

test('model and effort pass through; empty and unknown levels are left to claude', () => {
  assert.deepEqual(
    claude.buildLaunchArgs({ sessionId: 'a', isNew: true, options: { model: 'opus', effort: 'xhigh' } }),
    ['--session-id', 'a', '--model', 'opus', '--effort', 'xhigh']
  );
  assert.deepEqual(
    claude.buildLaunchArgs({ sessionId: 'a', isNew: true, options: { model: '', effort: '' } }),
    ['--session-id', 'a']
  );
  assert.deepEqual(
    claude.buildLaunchArgs({ sessionId: 'a', isNew: true, options: { effort: 'ultra' } }),
    ['--session-id', 'a'],
    'claude has no ultra level'
  );
});

test('appendSystemPrompt goes last', () => {
  const args = claude.buildLaunchArgs({
    sessionId: 'a', isNew: true, options: { chrome: true, appendSystemPrompt: 'hi' },
  });
  assert.deepEqual(args.slice(-2), ['--append-system-prompt', 'hi']);
});

test('no options at all still produces a launchable argv', () => {
  assert.deepEqual(
    claude.buildLaunchArgs({ sessionId: 'a', isNew: true }),
    ['--session-id', 'a']
  );
});

// --- registry ---

test('an unknown or missing harness id falls back to Claude', () => {
  // Rows written before the harness column existed read back as null/undefined.
  assert.equal(getHarness(undefined).id, 'claude');
  assert.equal(getHarness(null).id, 'claude');
  assert.equal(getHarness('codex-from-the-future').id, 'claude');
  assert.equal(DEFAULT_HARNESS, 'claude');
});

test('transcriptPath prefers a stored sessionFile over reconstructing one', () => {
  // Claude names its files <sessionId>.jsonl, so the reconstruction is exact —
  // but codex does not, which is why the column exists.
  assert.equal(
    claude.transcriptPath({ sessionId: 'a', folder: 'f', sessionFile: '/stored/x.jsonl' }),
    '/stored/x.jsonl'
  );
  assert.ok(
    claude.transcriptPath({ sessionId: 'a', folder: 'f' }).endsWith('/f/a.jsonl')
  );
});

test('every registered harness implements the indexing contract', () => {
  const required = ['id', 'label', 'binary', 'folderPrefix', 'groupsByProject',
    'available', 'sessionsRoot', 'listFolders', 'folderPath', 'folderForProject',
    'listTranscripts', 'sessionIdFromPath', 'transcriptPath',
    'deriveProjectPath', 'readSessionFile'];
  for (const h of require('../harnesses').allHarnesses()) {
    for (const key of required) {
      assert.ok(h[key] !== undefined, `${h.id} is missing ${key}`);
    }
  }
});

// buildLaunchArgs is not in the list above on purpose: a harness can be indexed
// (its history shows in the sidebar) before it can be launched. Codex joins this
// assertion when resume lands.
test('Claude implements the launch contract', () => {
  assert.equal(typeof claude.buildLaunchArgs, 'function');
});

test('folder prefixes are unique and cannot shadow each other', () => {
  const prefixes = require('../harnesses').allHarnesses()
    .map(h => h.folderPrefix).filter(Boolean);
  assert.equal(new Set(prefixes).size, prefixes.length, 'duplicate folderPrefix');
  for (const a of prefixes) {
    for (const b of prefixes) {
      if (a !== b) assert.ok(!b.startsWith(a), `${b} is shadowed by ${a}`);
    }
  }
});

// --- folder namespacing ---
//
// One `folder` column addresses every harness's on-disk layout, and that only
// works because Claude's keys can never look like a prefixed one. This pins the
// invariant the whole scheme rests on; a change to encodeProjectPath that let a
// '/' through would silently route real Claude folders at another harness.
test('encodeProjectPath never emits a character that could look like a prefix', () => {
  const { encodeProjectPath } = require('../encode-project-path');
  const paths = [
    '/Users/me/proj',
    '/Users/me/proj/.claude/worktrees/wt',
    '/Users/me/a b/c.d_e',
    '/Users/me/' + 'x'.repeat(400),   // the >200 char hash branch
    'C:\\Users\\me\\proj',
  ];
  for (const p of paths) {
    assert.match(encodeProjectPath(p), /^[a-zA-Z0-9-]+$/, p);
  }
});

test('an unprefixed folder key resolves to Claude', () => {
  const { harnessForFolder } = require('../harnesses');
  assert.equal(harnessForFolder('-Users-me-proj').id, 'claude');
  assert.equal(harnessForFolder('').id, 'claude');
});

// --- activity signalling ---

test('Claude reports working with old and new spinner frames and idle with U+2733', () => {
  assert.equal(claude.parseTitleState('⠹ doing a thing'), 'busy');
  for (const frame of ['◐', '◑', '◒', '◓']) {
    assert.equal(claude.parseTitleState(`${frame} doing a thing`), 'busy', frame);
  }
  assert.equal(claude.parseTitleState('✳ idle'), 'idle');
});

test('an ordinary Claude title is not read as idle', () => {
  // Unlike codex, Claude sets plain titles that mean nothing about activity, so
  // treating "not a spinner" as idle would end a busy state early.
  assert.equal(claude.parseTitleState('my-project'), null);
  assert.equal(claude.parseTitleState(''), null);
});

test('Claude notification wording maps to the two states', () => {
  for (const m of [
    'Claude Code needs your attention',
    'Claude Code needs your approval for the plan',
    'Claude needs your permission to use Bash',
    'Claude Code wants to enter plan mode',
  ]) assert.equal(claude.classifyNotification(m), 'attention', m);
  assert.equal(claude.classifyNotification('Claude is waiting for your input'), 'idle');
  assert.equal(claude.classifyNotification('some other message'), null);
});

test('every harness can report activity', () => {
  for (const h of require('../harnesses').allHarnesses()) {
    assert.equal(typeof h.parseTitleState, 'function', h.id);
    assert.equal(typeof h.classifyNotification, 'function', h.id);
  }
});

// --- OSC 9;4 progress ---
//
// Claude emits these when its `terminalProgressBarEnabled` setting is on
// (default). A slash command produces `4;3;` then `4;0;` ~200ms later without
// ever touching the title, so the busy state it raises can only be cleared by
// honouring `4;0` — otherwise the session spins until Claude's "waiting for
// your input" notice a full minute later.

test('progress start marks a session busy', () => {
  const { progressBusyState } = require('../harnesses');
  for (const level of ['1', '2', '3']) {
    assert.equal(progressBusyState({ level, titleBusy: false }), 'busy', level);
  }
});

test('progress end clears busy when the title does not say otherwise', () => {
  const { progressBusyState } = require('../harnesses');
  assert.equal(progressBusyState({ level: '0', titleBusy: false }), 'idle');
});

test('progress end is ignored while the title shows a spinner', () => {
  // Any child process in the PTY can emit 9;4. The title comes from the CLI
  // itself, so a subprocess finishing its progress bar must not report the CLI
  // as idle while it is visibly still working.
  const { progressBusyState } = require('../harnesses');
  assert.equal(progressBusyState({ level: '0', titleBusy: true }), null);
});

test('an unknown progress level changes nothing', () => {
  const { progressBusyState } = require('../harnesses');
  for (const level of ['9', '', undefined]) {
    assert.equal(progressBusyState({ level, titleBusy: false }), null, String(level));
  }
});

test('Claude transcripts reach the viewer untouched', () => {
  // The viewer was written against Claude's format, so its normalisation is
  // identity — it exists so the viewer never has to know which CLI wrote a file.
  const entries = [{ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } }];
  assert.equal(claude.toViewerEntries(entries), entries);
});

test('every harness can feed the viewer', () => {
  for (const h of require('../harnesses').allHarnesses()) {
    assert.equal(typeof h.toViewerEntries, 'function', h.id);
  }
});

// --- fork id detection ---
//
// A fresh Claude session is told its id with --session-id, and so is a fork
// (--fork-session accepts it): nothing in Claude has to be detected. The match
// below is only for forks that an older Switchboard started under a temporary id.

test('no Claude launch needs its real id discovered, a fork included', () => {
  assert.equal(claude.needsIdDetection({ isNew: true, options: {} }), false);
  assert.equal(claude.needsIdDetection({ isNew: false, options: {} }), false);
  assert.equal(claude.needsIdDetection({ isNew: true, options: { forkFrom: 'p' } }), false);
  assert.equal(claude.needsIdDetection({ isNew: false, options: { forkFrom: 'p' } }), false);
  assert.equal(claude.needsIdDetection({ options: undefined }), false);
});

const AT = Date.parse('2026-08-28T07:00:00Z');
function forkSignals(over = {}) {
  return { sessionId: 'new-id', forkedFrom: 'parent-id',
    startedAt: '2026-08-28T07:00:01Z', cwd: '/p', isSubagent: false, ...over };
}

test('a fork is claimed by the parent it records', () => {
  assert.equal(claude.matchesLaunch(forkSignals(), { forkFrom: 'parent-id', spawnedAt: AT }), true);
  assert.equal(claude.matchesLaunch(forkSignals(), { forkFrom: 'other', spawnedAt: AT }), false);
});

test('an older fork of the same parent is not claimed', () => {
  // Forking the same session twice must not hand the second launch the first
  // one's transcript.
  assert.equal(claude.matchesLaunch(
    forkSignals({ startedAt: '2026-08-01T00:00:00Z' }), { forkFrom: 'parent-id', spawnedAt: AT }), false);
});

test('a small clock skew still matches', () => {
  assert.equal(claude.matchesLaunch(
    forkSignals({ startedAt: '2026-08-28T06:59:58Z' }), { forkFrom: 'parent-id', spawnedAt: AT }), true);
});

test('a transcript that is not a fork is never claimed', () => {
  assert.equal(claude.matchesLaunch(forkSignals({ forkedFrom: null }), { forkFrom: 'parent-id', spawnedAt: AT }), false);
  assert.equal(claude.matchesLaunch(null, { forkFrom: 'parent-id', spawnedAt: AT }), false);
  // No fork in flight: nothing should match, whatever the transcript says.
  assert.equal(claude.matchesLaunch(forkSignals(), { forkFrom: null, spawnedAt: AT }), false);
});

test('readLaunchSignals survives a truncated final line', () => {
  const fs2 = require('fs'), os2 = require('os'), path2 = require('path');
  const dir = fs2.mkdtempSync(path2.join(os2.tmpdir(), 'claude-fork-'));
  try {
    const file = path2.join(dir, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl');
    fs2.writeFileSync(file, [
      // A snapshot line first, which is what the head of a real fork looks like.
      JSON.stringify({ type: 'file-history-snapshot', snapshot: 'x'.repeat(400) }),
      JSON.stringify({ type: 'user', cwd: '/proj', timestamp: '2026-08-28T07:00:01Z',
        forkedFrom: { sessionId: 'parent-id' }, message: { role: 'user', content: 'hi' } }),
      '{"type":"assistant","mess',   // torn write, still being appended
    ].join('\n') + '\n');
    const sig = claude.readLaunchSignals(file);
    assert.equal(sig.forkedFrom, 'parent-id');
    assert.equal(sig.cwd, '/proj');
    assert.equal(sig.sessionId, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
  } finally {
    fs2.rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing file yields nothing rather than throwing', () => {
  assert.equal(claude.readLaunchSignals('/definitely/not/here.jsonl'), null);
});

// --- initialPrompt (project page: start a session on a phase or a todo) ---
test('a scheduled prompt is not consumed by multi-value directory or tool options', () => {
  const prompt = 'Investigate the latest alarm.\nRead the logs and summarize findings.';
  // Also with the options of a protected start (protected-launch.js), with and without Worktree.
  const protections = [undefined,
    { addDir: '/Users/demo/app', settingSources: 'user', settings: { permissions: { deny: ['Bash(rm *)'] } }, appendSystemPrompt: null },
    { addDir: null, settingSources: 'user', settings: {}, appendSystemPrompt: '# Notes\n--version\n' }];
  for (const [addDirs, protection] of ['/attached', ' /repo one , , /repo two '].flatMap(dirs => protections.map(one => [dirs, one]))) {
    for (const allowedTools of ['', 'Read,Bash']) {
      for (const ide of [false, true]) {
        const args = claude.buildLaunchArgs({
          sessionId: 'scheduled', isNew: true, protection,
          options: { addDirs, allowedTools, model: 'opus', effort: 'medium', initialPrompt: prompt, worktree: !!protection?.appendSystemPrompt },
        });
        if (protection) assert.ok(args.includes('--setting-sources'), 'a protected start');
        // Main can append --ide after the harness arguments.
        if (ide) args.push('--ide');
        assert.ok(args.includes(prompt), 'the first message is present');
        // Claude consumes every non-option after a variadic flag, even quoted
        // multi-line text. Check that each list ends before reaching the prompt.
        for (let i = 0; i < args.length; i++) {
          if (!['--add-dir', '--allowedTools'].includes(args[i])) continue;
          const values = [];
          for (let j = i + 1; j < args.length && !args[j].startsWith('--'); j++) values.push(args[j]);
          assert.ok(!values.includes(prompt), `${args[i]} must not consume the first message`);
          if (args[i] === '--add-dir') assert.equal(values.length, 1, 'each directory remains a separate argument');
        }
      }
    }
  }
});

test('initialPrompt is the last positional argument for a fresh session only', () => {
  const H = typeof claude !== 'undefined' ? claude : codex;
  const fresh = H.buildLaunchArgs({ sessionId: 'abc', isNew: true, options: { initialPrompt: 'Work on phase 2' } });
  assert.equal(fresh[fresh.length - 1], 'Work on phase 2');
  const resumed = H.buildLaunchArgs({ sessionId: 'abc', isNew: false, options: { initialPrompt: 'Work on phase 2' } });
  assert.ok(!resumed.includes('Work on phase 2'), 'a resume keeps its conversation');
  const forked = H.buildLaunchArgs({ sessionId: 'new', isNew: true, options: { forkFrom: 'src', initialPrompt: 'x' } });
  assert.ok(!forked.includes('x'), 'a fork carries its parent prompt');
});

test('the session title is read from the terminal title, after the status mark', () => {
  assert.equal(claude.titleFromTerminal('✳ Fix the login form'), 'Fix the login form');
  assert.equal(claude.titleFromTerminal('⠹ Fix the login form'), 'Fix the login form');
  assert.equal(claude.titleFromTerminal('◐ Fix the login form'), 'Fix the login form');
  assert.equal(claude.titleFromTerminal('✳ Claude Code'), null);
  assert.equal(claude.titleFromTerminal('claude'), null);
  assert.equal(claude.titleFromTerminal(''), null);
});

test('a session MCP config goes before the session selector, so it never takes the prompt', () => {
  const args = claude.buildLaunchArgs({ sessionId: 'abc', isNew: true, options: { mcpConfig: '/data/cbm/mcp-all.json', initialPrompt: 'hello' } });
  const at = args.indexOf('--mcp-config');
  assert.equal(args[at + 1], '/data/cbm/mcp-all.json');
  assert.ok(at < args.indexOf('--session-id'));
  assert.equal(args.at(-1), 'hello');
  assert.equal(claude.buildLaunchArgs({ sessionId: 'abc', isNew: true, options: {} }).includes('--mcp-config'), false);
});

// --- A session that another session starts (protected-launch.js) ---

const PROTECTION = {
  addDir: '/Users/demo/app', settingSources: 'user',
  settings: { permissions: { deny: ['Read(//Users/demo/app/top/**)'] }, sandbox: { enabled: true } }, appendSystemPrompt: null,
};
const SETTINGS_JSON = '{"permissions":{"deny":["Read(//Users/demo/app/top/**)"]},"sandbox":{"enabled":true}}';

test('a protected start reads only the user\'s settings and gets one --settings object, all before the session selector', () => {
  const argv = (options, protection = PROTECTION, isNew = true) => claude.buildLaunchArgs({ sessionId: 'a', isNew, options, protection });
  assert.deepEqual(argv({}), ['--add-dir', '/Users/demo/app', '--setting-sources', 'user', '--settings', SETTINGS_JSON, '--session-id', 'a']);
  assert.deepEqual(argv({
    allowedTools: 'Read', mcpConfig: '/data/session-mcp/a.json', addDirs: '/Users/demo/api', permissionMode: 'plan', model: 'opus',
    effort: 'high', chrome: true, appendSystemPrompt: 'Be brief', initialPrompt: 'Task:\nDo it',
  }), [
    '--allowedTools', 'Read', '--mcp-config', '/data/session-mcp/a.json', '--add-dir', '/Users/demo/api',
    '--add-dir', '/Users/demo/app', '--setting-sources', 'user', '--settings', SETTINGS_JSON,
    '--session-id', 'a', '--permission-mode', 'plan', '--model', 'opus', '--effort', 'high', '--chrome',
    '--append-system-prompt', 'Be brief', 'Task:\nDo it',
  ]);
  // With Worktree: no start folder, and the text of its CLAUDE.md, in the one --append-system-prompt, before the
  // user's own text and a blank line, as Claude puts a file's text before the option's. The option is given once:
  // the documentation does not say what Claude does with two.
  const worktree = { ...PROTECTION, addDir: null, settings: {}, appendSystemPrompt: '# Notes\nUse npm test.' };
  assert.deepEqual(argv({ worktree: true, appendSystemPrompt: 'Be brief', initialPrompt: 'Task:\nDo it' }, worktree), [
    '--setting-sources', 'user', '--settings', '{}',
    '--worktree', '--session-id', 'a', '--append-system-prompt', '# Notes\nUse npm test.\n\nBe brief', 'Task:\nDo it',
  ]);
  assert.deepEqual(argv({ worktree: true, initialPrompt: 'Task:\nDo it' }, worktree), [
    '--setting-sources', 'user', '--settings', '{}',
    '--worktree', '--session-id', 'a', '--append-system-prompt', '# Notes\nUse npm test.', 'Task:\nDo it',
  ]);
  for (const args of [argv({ worktree: true }, worktree), argv({ appendSystemPrompt: 'x' })]) {
    assert.equal(args.filter(arg => arg.startsWith('--append-system-prompt')).length, 1);
  }
  // Whatever else the session is, the arguments are the same ones.
  assert.deepEqual(argv({ forkFrom: 'src' }).slice(0, 6), ['--add-dir', '/Users/demo/app', '--setting-sources', 'user', '--settings', SETTINGS_JSON]);
  assert.deepEqual(argv({}, PROTECTION, false), ['--add-dir', '/Users/demo/app', '--setting-sources', 'user', '--settings', SETTINGS_JSON, '--resume', 'a']);
  // Without it, nothing changes.
  for (const protection of [undefined, null]) {
    assert.deepEqual(claude.buildLaunchArgs({ sessionId: 'a', isNew: true, options: { initialPrompt: 'x' }, protection }), ['--session-id', 'a', 'x']);
  }
});

test('no option of a protected start takes the prompt, and each is before the session selector', () => {
  const prompts = ['Task:\nInvestigate the latest alarm.', 'Task:\n--version', 'Task:\n/review'];
  const multi = ['--add-dir', '--allowedTools', '--mcp-config'];
  for (const initialPrompt of prompts) {
    for (const worktree of [false, true]) {
      for (const addDirs of ['', '/attached', ' /repo one , , /repo two ']) {
        const protection = worktree
          ? { ...PROTECTION, addDir: null, appendSystemPrompt: '# Notes\n--version' }
          : PROTECTION;
        const args = claude.buildLaunchArgs({
          sessionId: 'child', isNew: true, protection,
          options: { addDirs, worktree, allowedTools: 'Read', mcpConfig: '/data/a.json', model: 'opus', initialPrompt },
        });
        assert.equal(args.at(-1), initialPrompt);
        assert.equal(args.filter(arg => arg === initialPrompt).length, 1);
        const selector = args.indexOf('--session-id');
        for (const option of ['--setting-sources', '--settings', ...(worktree ? [] : ['--add-dir'])]) {
          assert.ok(args.includes(option) && args.lastIndexOf(option) < selector, option);
        }
        // CLAUDE.md's text is the value of the option, never an argument of its own.
        if (worktree) assert.equal(args[args.indexOf('--append-system-prompt') + 1], '# Notes\n--version');
        assert.equal(args.includes('/Users/demo/app'), !worktree);
        for (let i = 0; i < args.length; i++) {
          if (!multi.includes(args[i])) continue;
          const values = [];
          for (let j = i + 1; j < args.length && !args[j].startsWith('--'); j++) values.push(args[j]);
          assert.ok(!values.includes(initialPrompt), `${args[i]} must not take the prompt`);
        }
        // Each option with one value has exactly one.
        for (const option of ['--setting-sources', '--settings']) {
          const at = args.indexOf(option);
          if (at >= 0) assert.equal(args[at + 2]?.startsWith('--'), true, option);
        }
      }
    }
  }
});
