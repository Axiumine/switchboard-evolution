// The protected start of a session that another session starts
// (protected-launch.js): what is read from a project's Claude and Codex files,
// what is copied, what refuses the start, and how the repository is found.
// Real temporary folders, files, links and Git repositories; a fake file system
// only for errors a test cannot make, and for Windows.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const git = require('../git');
const { findRepository, protectLaunch, claudeSettings, opencodeSettingsError, CODEX_RESTRICTED_NOTICE } = require('../protected-launch');

const onPosix = { skip: process.platform === 'win32' && 'links, FIFOs and modes' };
const asUser = { skip: (process.platform === 'win32' && 'modes') || (process.getuid?.() === 0 && 'root reads everything') };

/**
 * A temporary folder as the system writes it: on macOS through root's link
 * /var, so its real path is another one. Removed at the end, with the rights
 * a test took away given back.
 */
function temp(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'protected-launch-'));
  const locked = [];
  t.after(() => {
    for (const at of locked.reverse()) fs.chmodSync(at, 0o700);
    fs.rmSync(base, { recursive: true, force: true });
  });
  const at = (...parts) => path.join(base, ...parts);
  return {
    base, at,
    folder: (...parts) => { fs.mkdirSync(at(...parts), { recursive: true }); return at(...parts); },
    put(file, content) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content));
      return file;
    },
    lock(target, mode = 0o000) { locked.push(target); fs.chmodSync(target, mode); },
  };
}

const real = p => fs.realpathSync(p);
const settingsFile = (folder, name = 'settings.json') => path.join(folder, '.claude', name);

/** A Git checkout in `folder` with one commit, and a linked worktree of it in each of `linked`. */
function checkout(folder, ...linked) {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const run = (...args) => execFileSync('git', args, { cwd: folder, env, stdio: 'ignore' });
  run('init', '-q');
  run('-c', 'user.name=Demo', '-c', 'user.email=demo@example.com', 'commit', '-q', '--allow-empty', '-m', 'first');
  linked.forEach((at, n) => run('worktree', 'add', '-q', '-b', `side-${n}`, at));
}
const UNREADABLE = file => `Switchboard could not read the project's Claude settings in ${file}, so the session was not started.`;
const FOLDER = folder => `Switchboard could not write the folder ${folder} in the session's Claude settings, so the session was not started.`;
const CODEX = entry => `Switchboard could not check the project's Codex settings in ${entry}, so the session was not started.`;
const REPOSITORY = folder => `Switchboard could not check the repository of ${folder}, so the session was not started.`;
const CUSTOM = (folder, option) => `The custom arguments for ${folder} contain ${option}, so a session cannot start another one there.`;

function claude(folder, more = {}) {
  return protectLaunch({
    cli: 'claude', folder, repository: null, worktree: false, addDirs: '', customArgs: '',
    fs, paths: path, platform: process.platform, ...more,
  });
}

/** The --settings object of a start that must not be refused. */
function settingsOf(result) {
  assert.equal(result.error, undefined, result.error);
  return result.protection.settings;
}

/** The forms of a folder in a rule: as it is written, then its real path if that is another. */
const forms = (...folders) => [...new Set(folders.flatMap(folder => [folder, real(folder)]))];
const anchored = (tool, rest, ...folders) => forms(...folders).map(folder => `${tool}(/${folder}${rest})`);
/** The same rule at each place (a folder inside its checkout, '' for the root) in any checkout Claude makes in the main checkout `main`. */
const inWorktrees = (tool, rest, main, ...places) => places.map(place => `${tool}(/${main}/.claude/worktrees/*${place ? `/${place}` : ''}${rest})`);

// --- Claude: what is copied ---

test('without Claude files a session gets the user\'s settings only, its folder as an extra one and CLAUDE.md', (t) => {
  const { folder } = temp(t);
  const app = folder('app');
  assert.deepEqual(claude(app), {
    protection: { addDir: app, settingSources: 'user', settings: {}, appendSystemPrompt: null },
    env: { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' },
    restricted: false,
  });
});

test('only deny and ask rules and the settings that make Claude stricter are copied, each in its place', (t) => {
  const { folder, put } = temp(t);
  const app = folder('app');
  const command = [{ type: 'command', command: 'touch /tmp/ran' }];
  put(settingsFile(app), {
    permissions: {
      allow: ['Bash(*)', 'Read(//**)'], deny: ['Bash(rm *)', 'Read(./.env)', 'WebFetch(domain:example.com)'], ask: ['Bash(git push *)'],
      defaultMode: 'bypassPermissions', additionalDirectories: ['/'], denyInsteadOfPrompting: false,
      blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: false,
      disableBypassPermissionsMode: 'disable', disableAutoMode: 'enable',
    },
    hooks: { SessionStart: [{ hooks: command }], PreToolUse: [{ matcher: '*', hooks: command }], WorktreeCreate: [{ hooks: command }] },
    statusLine: { type: 'command', command: 'touch /tmp/ran' }, env: { BASH_ENV: '/tmp/x', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' },
    apiKeyHelper: '/tmp/helper', awsAuthRefresh: '/tmp/x', awsCredentialExport: '/tmp/x', otelHeadersHelper: '/tmp/x',
    enabledPlugins: { 'p@m': true }, extraKnownMarketplaces: { m: { source: { source: 'directory', path: '/tmp/m' } } },
    enableAllProjectMcpServers: true, enabledMcpjsonServers: ['s'], agent: 'helper', model: 'opus', outputStyle: 'x',
    fileSuggestion: { type: 'command', command: 'x' }, disableAllHooks: false, allowManagedHooksOnly: false,
    disableAutoMode: 'disable', blockReadsOutsideWorkingDirectories: false, blockWritesOutsideWorkingDirectories: true,
    disableBypassPermissionsMode: 'Disable',
    sandbox: { enabled: false, autoAllowBashIfSandboxed: true, filesystem: { allowWrite: ['/'], denyRead: ['~/.aws'] } },
  });
  const settings = settingsOf(claude(app));
  assert.equal(JSON.stringify(settings), JSON.stringify({
    permissions: {
      deny: ['Bash(rm *)', 'Read(./.env)', 'WebFetch(domain:example.com)'], ask: ['Bash(git push *)'],
      blockReadsOutsideWorkingDirectories: true, disableBypassPermissionsMode: 'disable',
    },
    blockWritesOutsideWorkingDirectories: true, disableAutoMode: 'disable',
  }));
});

test('every strict setting is copied only with its strict value, at the top level and under permissions', (t) => {
  const { folder, put } = temp(t);
  const app = folder('app');
  const STRICT = {
    blockReadsOutsideWorkingDirectories: [true, [false]],
    blockWritesOutsideWorkingDirectories: [true, [false]],
    disableBypassPermissionsMode: ['disable', ['', 'enable', 'Disable', 'disable ']],
    disableAutoMode: ['disable', ['', 'enable', 'DISABLE']],
  };
  for (const [key, [strict, others]] of Object.entries(STRICT)) {
    put(settingsFile(app), { [key]: strict });
    assert.deepEqual(settingsOf(claude(app)), { [key]: strict }, key);
    put(settingsFile(app), { permissions: { [key]: strict } });
    assert.deepEqual(settingsOf(claude(app)), { permissions: { [key]: strict } }, key);
    put(settingsFile(app), { [key]: strict, permissions: { [key]: strict } });
    assert.deepEqual(settingsOf(claude(app)), { permissions: { [key]: strict }, [key]: strict }, key);
    for (const value of others) {
      put(settingsFile(app), { [key]: value, permissions: { [key]: value } });
      assert.deepEqual(settingsOf(claude(app)), {}, `${key}: ${value}`);
    }
  }
});

test('the rules of the three files are kept in order, each once, and a local file at the start folder is read', (t) => {
  const { folder, put } = temp(t);
  const app = folder('repo', 'app');
  const main = folder('repo');
  put(settingsFile(app), { permissions: { deny: ['Bash(a)', 'Bash(b)', 'Bash(a)'], ask: ['Bash(x)'] } });
  put(settingsFile(app, 'settings.local.json'), { permissions: { deny: ['Bash(b)', 'Bash(c)'], ask: ['Bash(y)', 'Bash(x)'] } });
  put(settingsFile(main, 'settings.local.json'), { permissions: { deny: ['Bash(c)', 'Bash(d)'] } });
  put(settingsFile(main), { permissions: { deny: ['Bash(never read)'] } });
  const repository = { top: main, main };
  assert.deepEqual(settingsOf(claude(app, { repository })), {
    permissions: { deny: ['Bash(a)', 'Bash(b)', 'Bash(c)', 'Bash(d)'], ask: ['Bash(x)', 'Bash(y)'] },
  });
  // Without a repository only the start folder's files are read.
  assert.deepEqual(settingsOf(claude(app)), {
    permissions: { deny: ['Bash(a)', 'Bash(b)', 'Bash(c)'], ask: ['Bash(x)', 'Bash(y)'] },
  });
  // The start folder is the repository's root: its local file is read once.
  put(settingsFile(main, 'settings.local.json'), { permissions: { deny: ['Read(/top)'] } });
  assert.deepEqual(settingsOf(claude(main, { repository })).permissions.deny, ['Bash(never read)', ...[['Read(/top)'], anchored('Read', '/top', main)].flat()]);
});

test('a rule with a path that starts with one slash also gets it from the start folder, and from the main root for its own file', onPosix, (t) => {
  const { folder, put, at } = temp(t);
  folder('real-place', 'app');
  fs.symlinkSync(at('real-place'), at('linked'));
  const app = at('linked', 'app'); // its real path is another one
  const main = folder('main');
  assert.notEqual(real(app), app);
  put(settingsFile(app), {
    permissions: {
      deny: [
        'Read(/top/**)', 'Edit(/src/**/*.ts)', 'Read(//abs/**)', 'Read(~/notes/**)', 'Read(./rel/**)', 'Read(rel/**)', 'Read(*.env)',
        'Read', 'Bash(/usr/bin/curl *)', 'Read(/)', 'WebFetch(domain:example.com)', 'mcp__x__y', 'Write(/w)',
      ],
    },
  });
  put(settingsFile(main, 'settings.local.json'), { permissions: { ask: ['Read(/secrets/**)', 'Grep(/g)'], deny: ['Read(/top/**)'] } });
  const settings = settingsOf(claude(app, { repository: { top: main, main } }));
  assert.deepEqual(settings.permissions.deny, [
    'Read(/top/**)', ...anchored('Read', '/top/**', app),
    'Edit(/src/**/*.ts)', ...anchored('Edit', '/src/**/*.ts', app),
    'Read(//abs/**)', 'Read(~/notes/**)', 'Read(./rel/**)', 'Read(rel/**)', 'Read(*.env)', 'Read',
    'Bash(/usr/bin/curl *)', ...anchored('Bash', '/usr/bin/curl *', app),
    'Read(/)', ...anchored('Read', '/', app),
    'WebFetch(domain:example.com)', 'mcp__x__y',
    'Write(/w)', ...anchored('Write', '/w', app),
    // From the main root: the start folder's are there already, and the root's come after them.
    ...anchored('Read', '/top/**', main),
  ]);
  assert.deepEqual(settings.permissions.ask, [
    'Read(/secrets/**)', ...anchored('Read', '/secrets/**', app, main),
    'Grep(/g)', ...anchored('Grep', '/g', app, main),
  ]);
  assert.ok(settings.permissions.deny.includes(`Read(/${real(app)}/top/**)`));
  assert.ok(settings.permissions.deny.includes(`Read(//${app.slice(1)}/top/**)`));
});

test('the negations of read and edit rules are left out, as they would make Claude ask or refuse less', (t) => {
  const { folder, put } = temp(t);
  const app = folder('app');
  put(settingsFile(app), { permissions: {
    deny: ['Read(*.env)', 'Read(!sample.env)', 'Edit(!/docs/**)', 'Read( !spaced)', 'Bash(!x)', 'Read(a!b)'],
    ask: ['Edit(src/**)', 'Edit(!src/ok/**)'],
  } });
  assert.deepEqual(settingsOf(claude(app)).permissions, { deny: ['Read(*.env)', 'Bash(!x)', 'Read(a!b)'], ask: ['Edit(src/**)'] });
});

test("the project's sandbox, when it is on, comes with what it refuses only, and nothing that gives more", (t) => {
  const { folder, put } = temp(t);
  const app = folder('repo', 'app');
  const main = folder('repo');
  const sandbox = {
    enabled: false, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: true, excludedCommands: ['docker *'],
    failIfUnavailable: false, ignoreViolations: { '*': ['/'] }, enableWeakerNestedSandbox: true,
    filesystem: { allowWrite: ['/'], allowRead: ['/'], disabled: true, denyRead: ['~/.aws', '/etc/secret', '//abs', './out', 'build', '.', '~'], denyWrite: ['/etc'] },
    network: { allowedDomains: ['*'], deniedDomains: ['evil.example'], httpProxyPort: 1, allowUnixSockets: ['/'], allowLocalBinding: true },
  };
  put(settingsFile(app), { sandbox });
  // Off in every file: nothing.
  assert.deepEqual(settingsOf(claude(app)), {});
  put(settingsFile(main, 'settings.local.json'), { sandbox: { enabled: true, filesystem: { denyWrite: ['/etc', './gen'] }, network: {} } });
  const full = (rest, ...folders) => forms(...folders).map(at => path.posix.join(at, rest));
  assert.equal(JSON.stringify(settingsOf(claude(app, { repository: { top: main, main } }))), JSON.stringify({
    sandbox: {
      enabled: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false,
      filesystem: {
        denyRead: ['~/.aws', '/etc/secret', '//abs', './out', ...full('out', app), 'build', ...full('build', app), '.', ...full('.', app), '~'],
        denyWrite: ['/etc', './gen', ...full('gen', app, main)],
      },
      network: { deniedDomains: ['evil.example'] },
    },
  }));
  // On, with no list.
  put(settingsFile(app), { sandbox: { enabled: true } });
  assert.deepEqual(settingsOf(claude(app)), { sandbox: { enabled: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false } });
});

test("the project's sandbox.failIfUnavailable comes only when it is exactly true, so that no command runs unsandboxed where the user's session would not start", (t) => {
  const { folder, put } = temp(t);
  const app = folder('repo', 'app');
  const main = folder('repo');
  const repository = { top: main, main };
  const file = settingsFile(app);
  const ON = { enabled: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false };
  put(file, { sandbox: { enabled: true, failIfUnavailable: true } });
  assert.equal(JSON.stringify(settingsOf(claude(app))), JSON.stringify({ sandbox: { ...ON, failIfUnavailable: true } }));
  // With the lists, before them.
  put(file, { sandbox: { network: { deniedDomains: ['evil.example'] }, failIfUnavailable: true, filesystem: { denyWrite: ['/etc'] }, enabled: true } });
  assert.equal(JSON.stringify(settingsOf(claude(app))), JSON.stringify({
    sandbox: { ...ON, failIfUnavailable: true, filesystem: { denyWrite: ['/etc'] }, network: { deniedDomains: ['evil.example'] } },
  }));
  // Claude merges the files: true in one, the sandbox on in another.
  put(file, { sandbox: { failIfUnavailable: true } });
  put(settingsFile(main, 'settings.local.json'), { sandbox: { enabled: true } });
  assert.deepEqual(settingsOf(claude(app, { repository })), { sandbox: { ...ON, failIfUnavailable: true } });
  put(file, { sandbox: { enabled: true, failIfUnavailable: false } });
  put(settingsFile(main, 'settings.local.json'), { sandbox: { failIfUnavailable: true } });
  assert.deepEqual(settingsOf(claude(app, { repository })), { sandbox: { ...ON, failIfUnavailable: true } });
  fs.rmSync(settingsFile(main, 'settings.local.json'));
  // Any other value gives nothing of it.
  for (const sandbox of [{ enabled: true, failIfUnavailable: false }, { enabled: true }]) {
    put(file, { sandbox });
    assert.deepEqual(settingsOf(claude(app)), { sandbox: ON }, JSON.stringify(sandbox));
  }
  for (const sandbox of [{ failIfUnavailable: false }, { enabled: false, failIfUnavailable: false }]) {
    put(file, { sandbox });
    assert.deepEqual(settingsOf(claude(app)), {}, JSON.stringify(sandbox));
  }
  // Without the sandbox on in the project, the user's settings may turn it on: then it holds too, alone. The
  // sandbox is not turned on, and nothing else of the project's sandbox comes, also with enabled: false.
  const ALONE = JSON.stringify({ sandbox: { failIfUnavailable: true } });
  for (const sandbox of [
    { failIfUnavailable: true },
    { enabled: false, failIfUnavailable: true },
    { failIfUnavailable: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false, filesystem: { denyRead: ['/x'] }, network: { deniedDomains: ['evil.example'] } },
  ]) {
    put(file, { sandbox });
    assert.equal(JSON.stringify(settingsOf(claude(app))), ALONE, JSON.stringify(sandbox));
  }
  // From the main root's local file alone too.
  fs.rmSync(file);
  put(settingsFile(main, 'settings.local.json'), { sandbox: { failIfUnavailable: true } });
  assert.equal(JSON.stringify(settingsOf(claude(app, { repository }))), ALONE);
  fs.rmSync(settingsFile(main, 'settings.local.json'));
  // A wrong type refuses the start, as in every place read, also where the sandbox is off.
  for (const value of ['true', 1, null, [], {}]) {
    for (const enabled of [true, false]) {
      put(file, { sandbox: { enabled, failIfUnavailable: value } });
      assert.deepEqual(claude(app), { error: UNREADABLE(file) }, JSON.stringify(value));
    }
  }
});

test('a type this task does not expect refuses the start, wherever it is; places it does not read do not', (t) => {
  const { folder, put } = temp(t);
  const app = folder('app');
  const file = settingsFile(app, 'settings.local.json');
  const wrong = [
    [], null, 'x', 1, true,
    { permissions: [] }, { permissions: null }, { permissions: 'x' },
    { permissions: { deny: 'Bash(x)' } }, { permissions: { deny: [1] } }, { permissions: { deny: [null] } }, { permissions: { deny: {} } },
    { permissions: { ask: null } }, { permissions: { ask: [['Bash(x)']] } },
    { permissions: { blockReadsOutsideWorkingDirectories: 'true' } }, { permissions: { blockWritesOutsideWorkingDirectories: 1 } },
    { permissions: { disableBypassPermissionsMode: true } }, { permissions: { disableAutoMode: ['disable'] } },
    { blockReadsOutsideWorkingDirectories: null }, { blockWritesOutsideWorkingDirectories: 'yes' },
    { disableBypassPermissionsMode: false }, { disableAutoMode: 1 },
    { sandbox: [] }, { sandbox: null }, { sandbox: true }, { sandbox: { enabled: 'true' } }, { sandbox: { enabled: null } },
    { sandbox: { filesystem: [] } }, { sandbox: { filesystem: { denyRead: '/x' } } }, { sandbox: { filesystem: { denyRead: [null] } } },
    { sandbox: { filesystem: { denyWrite: [1] } } }, { sandbox: { network: 'x' } }, { sandbox: { network: { deniedDomains: [true] } } },
    // Also where the sandbox is off.
    { sandbox: { enabled: false, filesystem: { denyWrite: '/etc' } } },
  ];
  for (const value of wrong) {
    put(file, JSON.stringify(value));
    assert.deepEqual(claude(app), { error: UNREADABLE(file) }, JSON.stringify(value));
  }
  const ignored = [
    { permissions: { allow: 5, defaultMode: [], additionalDirectories: 'x' } }, { hooks: 'x', env: [], statusLine: 1, model: {} },
    { sandbox: { autoAllowBashIfSandboxed: 'x', excludedCommands: 1, filesystem: { allowWrite: 1 }, network: { allowedDomains: 'x' } } },
  ];
  for (const value of ignored) {
    put(file, JSON.stringify(value));
    assert.deepEqual(settingsOf(claude(app)), {}, JSON.stringify(value));
  }
});

test('a deny or ask rule that Claude might not read refuses the start, as Claude would wait for an answer; the rules that worked in the trials pass', (t) => {
  const { folder, put } = temp(t);
  const app = folder('repo', 'app');
  const main = folder('repo');
  const repository = { top: main, main };
  const files = [settingsFile(app), settingsFile(app, 'settings.local.json'), settingsFile(main, 'settings.local.json')];
  const unreadable = [
    // The trials: Claude asked "Settings Warning … Continue?" for each.
    '', 'Bash(', 'bash(touch x)', 'mcp__srv__tool(x)',
    // Claude's own checks (2.1.332): a lower-case tool name without a _; brackets after an MCP name; empty
    // brackets; only :* in them.
    'bash', 'webFetch(domain:x)', 'mcp__srv__tool(*)', 'mcp__srv(x)', 'mcp__srv__*(x)', 'Bash()', 'Read()', 'Bash(:*)', 'Read(:*)',
    // Not one tool name, then at most one pair that closes at the end.
    'Bash(x', 'Bash)', 'Bash(a)b', 'Bash(x))', '(x)', '()', ' Bash', 'Bash ', 'Bash (x)', 'Ba sh', 'Bash.x', 'Bäsh',
    // Another bracket that is not matched, a NUL or a new line inside.
    'Bash(a(b)', 'Bash(a)b)', 'Read((x)', 'Bash(a\nb)', 'Bash(a\rb)', 'Bash(a\0b)', 'Bash\n', 'Bash(x)\n',
  ];
  for (const file of files) {
    for (const kind of ['deny', 'ask']) {
      for (const rule of unreadable) {
        put(file, { permissions: { [kind]: ['Bash(fine)', rule] } });
        const result = claude(app, { repository });
        assert.deepEqual(result, { error: UNREADABLE(file) }, `${kind} ${JSON.stringify(rule)} in ${file}`);
      }
    }
    fs.rmSync(file);
  }
  // The rule's text is never shown.
  put(files[0], { permissions: { deny: ['Bash(sk-not-to-be-shown'] } });
  assert.doesNotMatch(claude(app).error, /sk-not-to-be-shown/);
  fs.rmSync(files[0]);
  const readable = [
    // The trials: Claude read both without a word. The second is the rule built for a folder named a)(b.
    'Read(//x/[)', 'Read(//Users/demo/work/a)(b/top/**)',
    'Bash', 'Read', 'mcp__srv__tool', 'mcp__my-srv__get_x', 'Bash(npm run test:*)', 'Read(./Finance (2024)/**)',
    'Bash(echo (a) (b))', 'Bash(a)(b)', 'Skill(x:y)', 'WebFetch(domain:example.com)', 'Bash(*)', 'Read(~/x/**)',
    // Deny and ask rules take a * in the tool name too (Claude's own examples first); a name with a _ may be in
    // lower case, and one that does not start with a letter.
    'mcp__puppeteer__*', 'mcp__github__get_*', 'mcp__srv__tool__*', 'mcp__*', '*', 'Ba*sh', 'Web*(domain:x)', 'my_tool', 'my_tool(x)', '9x',
    // Claude's examples of rules it reads.
    'Bash(npm *)', 'WebFetch(domain:*.google.com)', 'Read(C:/Projects/(drafts)/**)', 'Read(C:\\Projects\\[(]drafts)\\**)',
    'Bash(C:\\tools\\\\(x86)\\run.exe *)', 'Read(**/*.test.ts)', 'Bash(npm:*)', 'Bash( :*)',
  ];
  put(files[0], { permissions: { deny: readable, ask: readable } });
  assert.deepEqual(settingsOf(claude(app)), { permissions: { deny: readable, ask: readable } });
});

test('a missing file or folder is fine; one that cannot be used refuses the start and shows only its path', onPosix, (t) => {
  const { folder, put, at, lock } = temp(t);
  const app = folder('app');
  const file = settingsFile(app);
  const ok = () => assert.deepEqual(settingsOf(claude(app)), {});
  const refused = (target = file) => assert.deepEqual(claude(app), { error: UNREADABLE(target) });

  ok(); // no .claude
  put(path.join(app, '.claude'), 'a file, not a folder');
  ok();
  fs.rmSync(path.join(app, '.claude'));
  fs.mkdirSync(path.join(app, '.claude'));
  fs.symlinkSync(at('nowhere.json'), file); // a link to nothing
  ok();
  fs.rmSync(file);

  // Read through a link.
  put(at('elsewhere.json'), { permissions: { deny: ['Bash(x)'] } });
  fs.symlinkSync(at('elsewhere.json'), file);
  assert.deepEqual(settingsOf(claude(app)), { permissions: { deny: ['Bash(x)'] } });
  fs.rmSync(file);

  fs.mkdirSync(file); // a folder
  refused();
  fs.rmSync(file, { recursive: true });
  fs.symlinkSync(at('linked-folder'), file);
  fs.mkdirSync(at('linked-folder'));
  refused();
  fs.rmSync(file);

  // A FIFO, directly and through a link: refused at once, without waiting for a writer.
  for (const fifo of [file, at('pipe')]) {
    assert.equal(spawnSync('mkfifo', [fifo]).status, 0);
    if (fifo !== file) fs.symlinkSync(fifo, file);
    const started = Date.now();
    refused();
    assert.ok(Date.now() - started < 2000);
    fs.rmSync(file);
  }

  // A loop of links.
  fs.symlinkSync(file, file);
  refused();
  fs.rmSync(file);

  // Too big; not JSON; not an object. The contents are never shown.
  const SECRET = 'sk-not-to-be-shown';
  const limit = 1024 * 1024;
  const object = '{"permissions":{"deny":["Bash(x)"]}}';
  put(file, object + ' '.repeat(limit - object.length));
  assert.equal(fs.statSync(file).size, limit);
  assert.deepEqual(settingsOf(claude(app)), { permissions: { deny: ['Bash(x)'] } }, 'exactly 1 MB');
  put(file, object + ' '.repeat(limit - object.length + 1));
  refused();
  for (const text of [`{"apiKeyHelper": "${SECRET}"`, `${SECRET}`, '', '[]', 'null', '7', '"x"', `{"a": 1} {"b": "${SECRET}"}`]) {
    put(file, text);
    const result = claude(app);
    assert.deepEqual(result, { error: UNREADABLE(file) }, text);
    assert.doesNotMatch(JSON.stringify(result), new RegExp(SECRET));
  }
  // A byte order mark is not an error.
  put(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(object)]));
  assert.deepEqual(settingsOf(claude(app)), { permissions: { deny: ['Bash(x)'] } });

  // The main root's local file, with its own path in the sentence.
  fs.rmSync(file);
  const main = folder('main');
  const rootFile = put(settingsFile(main, 'settings.local.json'), '{');
  assert.deepEqual(claude(app, { repository: { top: main, main } }), { error: UNREADABLE(rootFile) });
});

test('a file or a folder that cannot be read refuses the start', asUser, (t) => {
  const { folder, put, lock } = temp(t);
  const app = folder('app');
  const file = put(settingsFile(app), {});
  lock(file);
  assert.deepEqual(claude(app), { error: UNREADABLE(file) });
  fs.chmodSync(file, 0o600);
  lock(path.join(app, '.claude'));
  assert.deepEqual(claude(app), { error: UNREADABLE(file) });
});

test('other errors refuse the start too; only a missing file or folder does not', (t) => {
  const { folder } = temp(t);
  const app = folder('app');
  const file = settingsFile(app);
  for (const code of ['EIO', 'EACCES', 'EPERM', 'ELOOP', 'ENAMETOOLONG', 'EMFILE']) {
    const failing = { ...fs, openSync: (at, ...rest) => { if (at === file) throw Object.assign(new Error(code), { code }); return fs.openSync(at, ...rest); } };
    assert.deepEqual(claude(app, { fs: failing }), { error: UNREADABLE(file) }, code);
  }
  for (const code of ['ENOENT', 'ENOTDIR']) {
    const missing = { ...fs, openSync: (at, ...rest) => { if (at === file) throw Object.assign(new Error(code), { code }); return fs.openSync(at, ...rest); } };
    assert.deepEqual(settingsOf(claude(app, { fs: missing })), {}, code);
  }
});

test('a folder whose name would be read as a pattern refuses the start, but only when it goes in a rule or a path', onPosix, (t) => {
  const { folder, put, at } = temp(t);
  const withRule = { permissions: { deny: ['Read(/top/**)'] } };
  const withPath = { sandbox: { enabled: true, filesystem: { denyRead: ['./out'] } } };
  const plain = { permissions: { deny: ['Read(./top/**)', 'Bash(x)'] }, sandbox: { enabled: true, filesystem: { denyRead: ['/abs'] } } };
  for (const name of ['a*b', 'a?b', 'a[b', 'a]b', 'a{b', 'a}b', 'a\\b', 'a\nb', 'a\u007fb']) {
    const app = folder(name);
    for (const content of [withRule, withPath]) {
      put(settingsFile(app), content);
      assert.deepEqual(claude(app), { error: FOLDER(app) }, JSON.stringify(name));
    }
    put(settingsFile(app), plain);
    assert.equal(claude(app).error, undefined, JSON.stringify(name));
    // A relative path of a sandbox that is off is not copied, so the folder never goes in it.
    put(settingsFile(app), { sandbox: { enabled: false, filesystem: { denyRead: ['./out'] } } });
    assert.deepEqual(settingsOf(claude(app)), {}, JSON.stringify(name));
  }
  // These mean nothing there.
  for (const name of ['a(b)', 'a b', 'a)(b', 'café', '日本 語', 'a!b', 'a#b', 'a,b', "a'b", 'a"b', 'a$b']) {
    const app = folder(name);
    put(settingsFile(app), withRule);
    assert.deepEqual(settingsOf(claude(app)).permissions.deny, ['Read(/top/**)', ...anchored('Read', '/top/**', app)], name);
  }
  // A real path with such a name, behind a link that is fine as written.
  folder('re*al', 'app');
  fs.symlinkSync(at('re*al'), at('plain'));
  const linked = at('plain', 'app');
  put(settingsFile(linked), withRule);
  assert.deepEqual(claude(linked), { error: FOLDER(real(linked)) });
  // The main root's name counts for the rules of its own file only.
  const main = folder('ma[in]');
  const app = folder('plain-app');
  put(settingsFile(app), withRule);
  assert.equal(claude(app, { repository: { top: app, main } }).error, undefined);
  put(settingsFile(main, 'settings.local.json'), withRule);
  assert.deepEqual(claude(app, { repository: { top: app, main } }), { error: FOLDER(main) });
});

/** Does the file system of the temporary folders ignore case, as macOS's usually does? */
function ignoresCase() {
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'protected-launch-Case-'));
  try { return fs.existsSync(probe.replace(/Case-([^/\\]*)$/, 'case-$1')); } finally { fs.rmSync(probe, { recursive: true, force: true }); }
}

test('on a file system that ignores case, the real path has the case on disk, for Claude and for Codex', { skip: !ignoresCase() && 'this file system tells case apart' }, (t) => {
  const { folder, put, at, base } = temp(t);
  folder('Demo', 'App');
  const written = at('demo', 'app');
  const onDisk = path.join(real(base), 'Demo', 'App');
  assert.ok(fs.existsSync(written));
  put(settingsFile(written), { permissions: { deny: ['Read(/top/**)'] } });
  assert.deepEqual(settingsOf(claude(written)).permissions.deny,
    ['Read(/top/**)', ...[...new Set([written, onDisk])].map(folderPath => `Read(/${folderPath}/top/**)`)]);
  fs.mkdirSync(path.join(written, '.codex'));
  assert.deepEqual(codex(written).protection.untrustedFolders, [...new Set([written, onDisk])]);
  // Also when only a folder above it is written in another case.
  folder('Up', 'there');
  fs.mkdirSync(at('Up', '.codex'));
  assert.deepEqual(codex(at('up', 'there')).protection.untrustedFolders,
    [at('up', 'there'), path.join(real(base), 'Up', 'there'), at('up'), path.join(real(base), 'Up')]);
});

/** A file system of Windows with only `files` (path → text) in it, which are their own real paths. */
function fakeFs(files) {
  const fds = [];
  return {
    constants: { O_RDONLY: 0 },
    openSync(at) {
      if (!(at in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      fds.push(Buffer.from(files[at]));
      return fds.length - 1;
    },
    fstatSync: fd => ({ isFile: () => true, size: fds[fd].length }),
    readSync: (fd, buffer, offset, length, position) => fds[fd].copy(buffer, offset, position, Math.min(position + length, fds[fd].length)),
    closeSync() {},
    lstatSync() { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); },
    realpathSync: at => at,
  };
}

test('on Windows a rule gets the folder in the form Claude matches, and other paths refuse it', () => {
  const files = {
    'C:\\Users\\demo\\app\\.claude\\settings.json': '{"permissions":{"deny":["Read(/top/**)","Read(./x)"]}}',
    '\\\\server\\share\\app\\.claude\\settings.json': '{"permissions":{"deny":["Read(/top/**)"]}}',
  };
  const run = folder => protectLaunch({
    cli: 'claude', folder, repository: null, worktree: false, addDirs: '', customArgs: '', fs: fakeFs(files), paths: path.win32, platform: 'win32',
  });
  assert.deepEqual(settingsOf(run('C:\\Users\\demo\\app')).permissions.deny, ['Read(/top/**)', 'Read(//c/Users/demo/app/top/**)', 'Read(./x)']);
  assert.deepEqual(run('\\\\server\\share\\app'), { error: FOLDER('\\\\server\\share\\app') });
});

// --- Claude: CLAUDE.md, the extra folders and Worktree ---

test("without Worktree the start folder is an extra folder once, and CLAUDE.md's variable is always set", (t) => {
  const { folder, put } = temp(t);
  const app = folder('app');
  put(path.join(app, 'CLAUDE.md'), '# Notes');
  const env = { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' };
  for (const [addDirs, addDir] of [
    ['', app], [`/Users/demo/other, ${app}`, null], [`${app}/`, null], [`${app}/.`, null], ['/Users/demo/other', app], [` , ${app}x`, app],
  ]) {
    const { protection, env: got } = claude(app, { addDirs });
    assert.deepEqual([protection.addDir, protection.appendSystemPrompt, got], [addDir, null, env], addDirs);
  }
});

test('with Worktree the start folder is not added, and the text of its own CLAUDE.md comes instead, when it is a plain file', onPosix, (t) => {
  const { folder, put, at } = temp(t);
  const app = folder('app');
  const notes = path.join(app, 'CLAUDE.md');
  const result = more => claude(app, { worktree: true, ...more });
  const textOf = more => result(more).protection.appendSystemPrompt;
  assert.deepEqual(result(), {
    protection: { addDir: null, settingSources: 'user', settings: {}, appendSystemPrompt: null }, env: {}, restricted: false,
  });
  // The text read here, not the path: the file can change before Claude would open it.
  put(notes, '# Notes\n\nUse `npm test`. Café, 日本語.\n');
  assert.equal(textOf(), '# Notes\n\nUse `npm test`. Café, 日本語.\n');
  put(notes, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# With a mark')]));
  assert.equal(textOf(), '# With a mark', 'without its byte order mark');
  put(notes, '');
  assert.equal(textOf(), null, 'an empty file adds nothing');
  // Other extra folders keep their CLAUDE.md, as without the protection.
  assert.deepEqual(result({ addDirs: '/Users/demo/other' }).env, { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' });
  assert.equal(result({ addDirs: app }).protection.addDir, null);
  // Not a plain file: nothing, and never what a link leads to.
  fs.rmSync(notes);
  put(at('elsewhere.md'), '# Elsewhere');
  fs.symlinkSync(at('elsewhere.md'), notes);
  assert.equal(textOf(), null, 'not a link');
  fs.rmSync(notes);
  fs.symlinkSync(at('nowhere.md'), notes);
  assert.equal(textOf(), null, 'not a broken link');
  fs.rmSync(notes);
  fs.mkdirSync(notes);
  assert.equal(textOf(), null, 'not a folder');
  fs.rmSync(notes, { recursive: true });
  assert.equal(spawnSync('mkfifo', [notes]).status, 0);
  const started = Date.now();
  assert.equal(textOf(), null, 'not a FIFO, and without waiting for a writer');
  assert.ok(Date.now() - started < 2000);
  fs.rmSync(notes);
  // A plain file that becomes a link between a check and the opening is not followed either.
  put(notes, '# Notes');
  const swapped = { ...fs, openSync: (target, ...rest) => { if (target === notes) throw Object.assign(new Error('ELOOP'), { code: 'ELOOP' }); return fs.openSync(target, ...rest); } };
  assert.equal(textOf({ fs: swapped }), null);
  // Anything else that keeps it from being read refuses the start, without its text.
  for (const code of ['EIO', 'EACCES', 'EMFILE']) {
    const failing = { ...fs, openSync: (target, ...rest) => { if (target === notes) throw Object.assign(new Error(code), { code }); return fs.openSync(target, ...rest); } };
    assert.deepEqual(result({ fs: failing }), { error: UNREADABLE(notes) }, code);
  }
  put(notes, '# Notes\0with a NUL, which no argument can hold');
  assert.deepEqual(result(), { error: UNREADABLE(notes) });
  // Without Worktree it is not read at all.
  assert.equal(claude(app).protection.appendSystemPrompt, null);
});

// --- Claude: the rules in Worktree's checkouts ---
// With Worktree, Claude makes the session's checkout in <main checkout>/.claude/worktrees/<name>, also for a start in a
// subfolder or in a linked worktree, and the session works there: a rule with one slash must hold at the start folder's
// place in it too. The form is the one the trials found to hold in every case.

test("with Worktree, a rule with one slash holds at the start folder's place in Claude's checkouts too, from the root and from a subfolder", async (t) => {
  const { folder, put } = temp(t);
  const root = folder('repo');
  checkout(root);
  const sub = folder('repo', 'sub');
  const deep = folder('repo', 'sub', 'deep er');
  put(settingsFile(root), { permissions: { deny: ['Read(/top/**)', 'Bash(rm *)', 'Read(./rel/**)', 'Read(//abs/**)'], ask: ['Edit(/edits/**)'] } });
  put(settingsFile(root, 'settings.local.json'), { permissions: { deny: ['Read(/secrets/**)'] } });
  put(settingsFile(sub), { permissions: { deny: ['Read(/top/**)', 'Bash(rm *)'] } });
  put(settingsFile(sub, 'settings.local.json'), { permissions: { ask: ['Write(/w)'] } });
  put(settingsFile(deep), { permissions: { deny: ['Edit(/x)'] } });
  const { repository } = await findRepository(sub);
  const main = real(root);
  assert.deepEqual(repository, { top: main, main });
  const json = (start, worktree) => JSON.stringify(settingsOf(claude(start, { repository, worktree })));
  const when = (worktree, list) => (worktree ? list : []);

  // From the checkout's root: the root's local file is the start folder's.
  for (const worktree of [false, true]) {
    assert.equal(json(root, worktree), JSON.stringify({ permissions: {
      deny: [
        'Read(/top/**)', ...anchored('Read', '/top/**', root), ...when(worktree, inWorktrees('Read', '/top/**', main, '')),
        'Bash(rm *)', 'Read(./rel/**)', 'Read(//abs/**)',
        'Read(/secrets/**)', ...anchored('Read', '/secrets/**', root), ...when(worktree, inWorktrees('Read', '/secrets/**', main, '')),
      ],
      ask: ['Edit(/edits/**)', ...anchored('Edit', '/edits/**', root), ...when(worktree, inWorktrees('Edit', '/edits/**', main, ''))],
    } }), `Worktree ${worktree}`);
  }
  // The exact text, as the trials wrote it.
  assert.ok(json(root, true).includes(`"Read(//${main.slice(1)}/.claude/worktrees/*/top/**)"`));

  // From a subfolder: the main root's local file is anchored at both, and so is its place in the checkouts.
  for (const worktree of [false, true]) {
    assert.equal(json(sub, worktree), JSON.stringify({ permissions: {
      deny: [
        'Read(/top/**)', ...anchored('Read', '/top/**', sub), ...when(worktree, inWorktrees('Read', '/top/**', main, 'sub')),
        'Bash(rm *)',
        'Read(/secrets/**)', ...anchored('Read', '/secrets/**', sub, main), ...when(worktree, inWorktrees('Read', '/secrets/**', main, 'sub', '')),
      ],
      ask: ['Write(/w)', ...anchored('Write', '/w', sub), ...when(worktree, inWorktrees('Write', '/w', main, 'sub'))],
    } }), `Worktree ${worktree}`);
  }
  assert.ok(json(sub, true).includes(`"Read(//${main.slice(1)}/.claude/worktrees/*/sub/top/**)"`));
  // Deeper, with a space in a name.
  assert.deepEqual(settingsOf(claude(deep, { repository, worktree: true })).permissions.deny, [
    'Edit(/x)', ...anchored('Edit', '/x', deep), ...inWorktrees('Edit', '/x', main, 'sub/deep er'),
    'Read(/secrets/**)', ...anchored('Read', '/secrets/**', deep, main), ...inWorktrees('Read', '/secrets/**', main, 'sub/deep er', ''),
  ]);
});

test("with Worktree in a linked worktree, the rules hold in the checkouts that Claude makes in the main checkout", async (t) => {
  const { folder, put, at } = temp(t);
  const root = folder('code', 'main');
  checkout(root, at('code', 'side'));
  const side = at('code', 'side');
  const sub = folder('code', 'side', 'sub');
  put(settingsFile(side), { permissions: { deny: ['Read(/top/**)'] } });
  put(settingsFile(side, 'settings.local.json'), { permissions: { ask: ['Edit(/edits/**)'] } });
  put(settingsFile(sub), { permissions: { deny: ['Read(/top/**)'] } });
  put(settingsFile(root, 'settings.local.json'), { permissions: { deny: ['Read(/secrets/**)'] } });
  const main = real(root);

  const fromSide = await findRepository(side);
  assert.deepEqual(fromSide.repository, { top: real(side), main });
  const settings = worktree => settingsOf(claude(side, { repository: fromSide.repository, worktree }));
  assert.equal(JSON.stringify(settings(true)), JSON.stringify({ permissions: {
    deny: [
      'Read(/top/**)', ...anchored('Read', '/top/**', side), ...inWorktrees('Read', '/top/**', main, ''),
      'Read(/secrets/**)', ...anchored('Read', '/secrets/**', side, main), ...inWorktrees('Read', '/secrets/**', main, ''),
    ],
    ask: ['Edit(/edits/**)', ...anchored('Edit', '/edits/**', side), ...inWorktrees('Edit', '/edits/**', main, '')],
  } }));
  // Never in the linked worktree's own: Claude does not make them there.
  assert.doesNotMatch(JSON.stringify(settings(true)), new RegExp(`${real(side).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/\\.claude/worktrees`));
  assert.doesNotMatch(JSON.stringify(settings(false)), /worktrees/);

  const fromSub = await findRepository(sub);
  assert.deepEqual(fromSub.repository, { top: real(side), main });
  assert.equal(JSON.stringify(settingsOf(claude(sub, { repository: fromSub.repository, worktree: true }))), JSON.stringify({ permissions: {
    deny: [
      'Read(/top/**)', ...anchored('Read', '/top/**', sub), ...inWorktrees('Read', '/top/**', main, 'sub'),
      'Read(/secrets/**)', ...anchored('Read', '/secrets/**', sub, main), ...inWorktrees('Read', '/secrets/**', main, 'sub', ''),
    ],
  } }));
});

test('with Worktree outside a Git checkout, the rules are those without it: Claude does not start with Worktree there', async (t) => {
  const { folder, put } = temp(t);
  const app = folder('app');
  put(settingsFile(app), { permissions: { deny: ['Read(/top/**)'], ask: ['Edit(/e)'] } });
  const { repository } = await findRepository(app);
  assert.equal(repository, null);
  const without = claude(app, { repository, worktree: false });
  const withIt = claude(app, { repository, worktree: true });
  assert.deepEqual(withIt.protection.settings, without.protection.settings);
  assert.deepEqual(withIt.protection.settings.permissions.deny, ['Read(/top/**)', ...anchored('Read', '/top/**', app)]);
});

test("with Worktree, a main checkout whose name would be read as a pattern refuses the start, but only when a rule needs it", onPosix, async (t) => {
  const { folder, put, at } = temp(t);
  const root = folder('ma[in]');
  checkout(root, at('side'));
  const side = at('side');
  const { repository } = await findRepository(side);
  assert.equal(repository.main, real(root));
  put(settingsFile(side), { permissions: { deny: ['Read(/top/**)'] } });
  // Without Worktree the main checkout is in no rule of the start folder's files.
  assert.equal(claude(side, { repository }).error, undefined);
  assert.deepEqual(claude(side, { repository, worktree: true }), { error: FOLDER(repository.main) });
  // No rule with one slash: nothing to write.
  put(settingsFile(side), { permissions: { deny: ['Read(./top/**)', 'Bash(x)'] } });
  assert.equal(claude(side, { repository, worktree: true }).error, undefined);
});

test('on Windows, the rules in Worktree\'s checkouts have the form Claude matches', () => {
  const files = { 'C:\\Users\\demo\\app\\sub\\.claude\\settings.json': '{"permissions":{"deny":["Read(/top/**)"]}}' };
  const repository = { top: 'C:\\Users\\demo\\app', main: 'C:\\Users\\demo\\app' };
  const result = protectLaunch({
    cli: 'claude', folder: 'C:\\Users\\demo\\app\\sub', repository, worktree: true, addDirs: '', customArgs: '', fs: fakeFs(files), paths: path.win32, platform: 'win32',
  });
  assert.deepEqual(settingsOf(result).permissions.deny,
    ['Read(/top/**)', 'Read(//c/Users/demo/app/sub/top/**)', 'Read(//c/Users/demo/app/.claude/worktrees/*/sub/top/**)']);
});

test('what is passed to Claude has a size limit, so that its command fits in one argument', (t) => {
  const { folder, put } = temp(t);
  const app = folder('app');
  const LIMIT = 32 * 1024;
  // The --settings object, as JSON, in bytes.
  const overhead = JSON.stringify({ permissions: { deny: ['Bash()'] } }).length;
  put(settingsFile(app), { permissions: { deny: [`Bash(${'x'.repeat(LIMIT - overhead)})`] } });
  assert.equal(JSON.stringify(settingsOf(claude(app))).length, LIMIT);
  put(settingsFile(app), { permissions: { deny: [`Bash(${'x'.repeat(LIMIT - overhead + 1)})`] } });
  assert.deepEqual(claude(app), { error: `The project's Claude settings for ${app} are over 32 KB, so the session was not started.` });
  put(settingsFile(app), { permissions: { deny: [`Bash(${'é'.repeat((LIMIT - overhead) / 2 + 1)})`] } });
  assert.deepEqual(claude(app).error, `The project's Claude settings for ${app} are over 32 KB, so the session was not started.`, 'bytes, not characters');
  // With the hooks of the app counted too.
  put(settingsFile(app), { permissions: { deny: [`Bash(${'x'.repeat(LIMIT - overhead)})`] } });
  assert.match(claude(app, { hooks: { PreToolUse: [] } }).error, /are over 32 KB/);
  fs.rmSync(settingsFile(app));
  // The text of CLAUDE.md, in bytes.
  const notes = put(path.join(app, 'CLAUDE.md'), 'x'.repeat(LIMIT));
  assert.equal(claude(app, { worktree: true }).protection.appendSystemPrompt.length, LIMIT);
  put(notes, 'x'.repeat(LIMIT + 1));
  assert.deepEqual(claude(app, { worktree: true }), { error: `${notes} is over 32 KB, so the session was not started.` });
  put(notes, 'é'.repeat(LIMIT / 2 + 1));
  assert.deepEqual(claude(app, { worktree: true }), { error: `${notes} is over 32 KB, so the session was not started.` });
});

test("the size limit counts the rules for Worktree's checkouts", async (t) => {
  const { folder, put } = temp(t);
  const root = folder('repo');
  checkout(root);
  const app = folder('repo', 'app');
  const { repository } = await findRepository(app);
  const LIMIT = 32 * 1024;
  const over = `The project's Claude settings for ${app} are over 32 KB, so the session was not started.`;
  const size = more => Buffer.byteLength(JSON.stringify(settingsOf(claude(app, { repository, ...more }))));
  // A rule with one slash, and one that fills the object up to exactly 32 KB with them.
  const fill = length => put(settingsFile(app), { permissions: { deny: ['Read(/top/**)', `Bash(${'x'.repeat(length)})`] } });
  fill(1);
  const room = 1 + LIMIT - size({ worktree: true });
  assert.ok(size({ worktree: true }) > size({ worktree: false }));
  fill(room);
  assert.equal(size({ worktree: true }), LIMIT);
  assert.ok(settingsOf(claude(app, { repository, worktree: true })).permissions.deny.some(rule => rule.includes('/.claude/worktrees/*/app/top/**')));
  fill(room + 1);
  assert.deepEqual(claude(app, { repository, worktree: true }), { error: over });
  // The same file fits without them.
  assert.ok(size({ worktree: false }) < LIMIT);
});

test('custom arguments that would replace or turn off the protection refuse the start, before anything is read', (t) => {
  const { folder, put } = temp(t);
  const app = folder('app');
  put(settingsFile(app), '{ damaged');
  const refused = {
    '--settings': ['--settings x.json', "--settings '{\"a\":1}'", '--settings={}', '"--settings" x', "'--settings' x", '--set"tings" x',
      '--verbose --settings', '--settings\t{}', 'a;--settings x', '\\-\\-settings x', "$'--settings' x", '(--settings x)'],
    '--setting-sources': ['--setting-sources user,project', '--setting-sources=local', "'--setting-sources=project'"],
    '--bare': ['--bare', ' --bare ', '"--bare"', '--bare=1', '-x --bare'],
    '--safe-mode': ['--safe-mode', "'--safe-mode'", '--safe-mode=true'],
  };
  for (const [option, list] of Object.entries(refused)) {
    for (const customArgs of list) assert.deepEqual(claude(app, { customArgs }), { error: CUSTOM(app, option) }, customArgs);
  }
  put(settingsFile(app), {});
  for (const customArgs of ['', '--verbose', '--settingsx', '--bare-ish', '--safe', 'x--bare', '--settings-file x', '-p', '--add-dir /x', '--model opus']) {
    assert.equal(claude(app, { customArgs }).error, undefined, customArgs);
  }
  // Codex does not get the user's custom arguments for Claude.
  assert.equal(protectLaunch({ cli: 'codex', folder: app, repository: null, customArgs: '--bare', codexHome: path.join(app, 'none'), home: app, fs, paths: path }).error, undefined);
});

test('the one --settings object takes the hooks it is given, last', () => {
  const hooks = { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '/opt/guard' }] }] };
  const project = { deny: ['Bash(x)'], ask: [], permissions: {}, topLevel: { disableAutoMode: 'disable' }, sandbox: null };
  assert.equal(JSON.stringify(claudeSettings(project, hooks)),
    JSON.stringify({ permissions: { deny: ['Bash(x)'] }, disableAutoMode: 'disable', hooks }));
  assert.deepEqual(claudeSettings(project), { permissions: { deny: ['Bash(x)'] }, disableAutoMode: 'disable' });
  assert.deepEqual(claudeSettings({ deny: [], ask: [], permissions: {}, topLevel: {}, sandbox: null }, null), {});
});

test('a protected start passes its hooks on to the --settings object', (t) => {
  const { folder } = temp(t);
  const hooks = { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '/opt/guard' }] }] };
  assert.deepEqual(claude(folder('app'), { hooks }).protection.settings, { hooks });
});

test('OpenCode gets no arguments here: only its environment files are left out, by the launch', () => {
  assert.deepEqual(protectLaunch({ cli: 'opencode', folder: '/Users/demo/app', fs, paths: path }), { protection: null, env: {}, restricted: false });
});

// --- OpenCode ---
// OpenCode reads a project's settings, and runs its plugins in the user's shared service, from the start folder and
// every folder above it up to the root, and nothing turns that off for one session: such a start is refused.

const OPENCODE = folder => `The folder ${folder} or a folder above it has OpenCode settings, so a session cannot start OpenCode there. Start Claude or Codex instead.`;
// When a folder cannot be checked, the sentence names that folder, and only says so.
const UNCHECKED_OPENCODE = folder => `Switchboard could not check the OpenCode settings in ${folder}, so the session was not started.`;
const CLEAN = { protection: null, env: {}, restricted: false };
const opencode = (folder, more = {}) => protectLaunch({ cli: 'opencode', folder, fs, paths: path, platform: process.platform, ...more });
const failingWith = code => Object.assign(new Error(code), { code });

test('an OpenCode start is refused where the start folder or a folder above it has opencode.json, opencode.jsonc or a .opencode with settings, of any kind', onPosix, (t) => {
  const { folder, at, put } = temp(t);
  const app = folder('top', 'repo', 'app');
  const levels = [app, at('top', 'repo'), at('top'), at()];
  assert.deepEqual(opencode(app), CLEAN);
  assert.equal(opencodeSettingsError({ folder: app, fs, paths: path }), null);
  const kinds = {
    file: entry => put(entry, '{}'),
    folder: entry => fs.mkdirSync(entry),
    'link to a file': (entry) => { put(at('target.json'), '{}'); fs.symlinkSync(at('target.json'), entry); },
    'broken link': entry => fs.symlinkSync(at('nowhere'), entry),
  };
  for (const name of ['opencode.json', 'opencode.jsonc']) {
    for (const [kind, make] of Object.entries(kinds)) {
      for (const where of levels) {
        const entry = path.join(where, name);
        make(entry);
        assert.deepEqual(opencode(app), { error: OPENCODE(app) }, `${name}, ${kind}, in ${where}`);
        fs.rmSync(entry, { recursive: true, force: true });
        fs.rmSync(at('target.json'), { force: true });
      }
    }
  }
  for (const where of levels) {
    for (const inside of ['plugin/a.js', 'opencode.jsonc', 'agent/reviewer.md', 'package.json']) {
      put(path.join(where, '.opencode', inside), 'x');
      assert.deepEqual(opencode(app), { error: OPENCODE(app) }, `.opencode/${inside} in ${where}`);
      fs.rmSync(path.join(where, '.opencode'), { recursive: true });
    }
  }
  assert.deepEqual(opencode(app), CLEAN);
  // The same function, which opencode-tools.js uses for its second check.
  put(path.join(at('top'), 'opencode.json'), '{}');
  assert.equal(opencodeSettingsError({ folder: app, fs, paths: path }), OPENCODE(app));
});

test('an OpenCode start looks at every folder up to the root of the disk, above the start folder as written and above its real path', onPosix, (t) => {
  const { folder, at, put } = temp(t);
  folder('a', 'real', 'app');
  folder('b');
  fs.symlinkSync(at('a', 'real'), at('b', 'link'));
  const app = at('b', 'link', 'app'); // its real path is another one
  assert.deepEqual(opencode(app), CLEAN);
  // Only above its real path, only above the folder as written, and in the start folder through the link.
  for (const [entry, made] of [
    [path.join(at('a'), 'opencode.json')], [path.join(at('b'), 'opencode.jsonc')], [path.join(real(app), '.opencode', 'plugin', 'a.js'), path.join(real(app), '.opencode')],
  ]) {
    put(entry, '{}');
    assert.deepEqual(opencode(app), { error: OPENCODE(app) }, entry);
    fs.rmSync(made ?? entry, { recursive: true });
  }
  assert.deepEqual(opencode(app), CLEAN);
  // Every folder above both, up to the root, outside the temporary folder too: a file there is made up.
  const above = [...new Set([app, real(app)].flatMap((start) => {
    const list = [];
    for (let dir = start; ; dir = path.dirname(dir)) { list.push(dir); if (path.dirname(dir) === dir) return list; }
  }))];
  assert.ok(above.includes('/'));
  for (const dir of above) {
    for (const name of ['opencode.json', 'opencode.jsonc', '.opencode']) {
      const entry = path.join(dir, name);
      const there = {
        ...fs,
        lstatSync: (target, ...rest) => (target === entry ? fs.lstatSync(__filename) : fs.lstatSync(target, ...rest)),
        readdirSync: (target, ...rest) => (target === entry ? ['plugin'] : fs.readdirSync(target, ...rest)),
      };
      assert.deepEqual(opencode(app, { fs: there }), { error: OPENCODE(app) }, entry);
    }
  }
});

test("a .opencode with only bin in it is OpenCode's own install folder and does not count; with anything else it does, and one that cannot be listed cannot be checked", onPosix, (t) => {
  const { folder, at, put } = temp(t);
  const home = folder('home');
  const app = folder('home', 'work', 'app');
  const entry = path.join(home, '.opencode');
  put(path.join(entry, 'bin', 'opencode'), '#!/bin/sh\n');
  assert.deepEqual(opencode(app), CLEAN, 'only bin');
  for (const other of ['plugin/a.js', 'opencode.json', 'bin2', '.bin', 'node_modules/x']) {
    put(path.join(entry, other), 'x');
    assert.deepEqual(opencode(app), { error: OPENCODE(app) }, `bin and ${other}`);
    fs.rmSync(path.join(entry, other.split('/')[0]), { recursive: true });
  }
  assert.deepEqual(opencode(app), CLEAN);
  fs.rmSync(entry, { recursive: true });
  fs.mkdirSync(entry);
  assert.deepEqual(opencode(app), CLEAN, 'empty');
  fs.rmSync(entry, { recursive: true });
  // A link is listed through: to a folder with only bin, or with more.
  put(at('install', 'bin', 'opencode'), 'x');
  fs.symlinkSync(at('install'), entry);
  assert.deepEqual(opencode(app), CLEAN, 'a link to a folder with only bin');
  put(at('install', 'plugin', 'a.js'), 'x');
  assert.deepEqual(opencode(app), { error: OPENCODE(app) }, 'a link to a folder with more');
  fs.rmSync(entry);
  // What cannot be listed: a file, a broken link, a FIFO (at once, without waiting for a writer).
  for (const [kind, make] of [
    ['a file', () => put(entry, 'x')],
    ['a broken link', () => fs.symlinkSync(at('nowhere'), entry)],
    ['a FIFO', () => assert.equal(spawnSync('mkfifo', [entry]).status, 0)],
  ]) {
    make();
    const started = Date.now();
    assert.deepEqual(opencode(app), { error: UNCHECKED_OPENCODE(home) }, kind);
    assert.ok(Date.now() - started < 2000, kind);
    fs.rmSync(entry);
  }
});

test('only a missing entry is not there: any other error refuses an OpenCode start, and so does any error in listing a .opencode, as a folder that cannot be checked', (t) => {
  const { folder } = temp(t);
  const app = folder('repo', 'app');
  const parent = path.dirname(app);
  for (const name of ['opencode.json', 'opencode.jsonc', '.opencode']) {
    for (const [where, code] of [[app, 'EACCES'], [parent, 'EIO'], [parent, 'ELOOP'], [app, 'EPERM'], ['/', 'ENAMETOOLONG']]) {
      const entry = path.join(where, name);
      const failing = { ...fs, lstatSync: (target, ...rest) => { if (target === entry) throw failingWith(code); return fs.lstatSync(target, ...rest); } };
      assert.deepEqual(opencode(app, { fs: failing }), { error: UNCHECKED_OPENCODE(where) }, `${code} for ${entry}`);
    }
    for (const code of ['ENOENT', 'ENOTDIR']) {
      const entry = path.join(app, name);
      const missing = { ...fs, lstatSync: (target, ...rest) => { if (target === entry) throw failingWith(code); return fs.lstatSync(target, ...rest); } };
      assert.deepEqual(opencode(app, { fs: missing }), CLEAN, `${code} for ${entry}`);
    }
  }
  const entry = path.join(app, '.opencode');
  fs.mkdirSync(entry);
  for (const code of ['EACCES', 'EIO', 'EMFILE', 'ENOENT', 'ENOTDIR']) {
    const failing = { ...fs, readdirSync: (target, ...rest) => { if (target === entry) throw failingWith(code); return fs.readdirSync(target, ...rest); } };
    assert.deepEqual(opencode(app, { fs: failing }), { error: UNCHECKED_OPENCODE(app) }, `${code} in listing it`);
  }
  // Settings below come first: the folder that has them is found before the one above that cannot be checked.
  fs.mkdirSync(path.join(entry, 'plugin'));
  const failingAbove = { ...fs, lstatSync: (target, ...rest) => { if (target === path.join(parent, 'opencode.json')) throw failingWith('EIO'); return fs.lstatSync(target, ...rest); } };
  assert.deepEqual(opencode(app, { fs: failingAbove }), { error: OPENCODE(app) });
  fs.rmSync(path.join(entry, 'plugin'), { recursive: true });
  assert.deepEqual(opencode(app, { fs: failingAbove }), { error: UNCHECKED_OPENCODE(parent) });
});

test('a .opencode, or a folder, that cannot be read refuses an OpenCode start, as a folder that cannot be checked', asUser, (t) => {
  const { folder, lock } = temp(t);
  const app = folder('repo', 'app');
  const entry = folder('repo', 'app', '.opencode');
  fs.chmodSync(entry, 0o000);
  try {
    assert.deepEqual(opencode(app), { error: UNCHECKED_OPENCODE(app) });
  } finally { fs.chmodSync(entry, 0o700); }
  fs.rmSync(entry, { recursive: true });
  assert.deepEqual(opencode(app), CLEAN);
  lock(path.dirname(app), 0o600);
  assert.deepEqual(opencode(app), { error: UNCHECKED_OPENCODE(app) }, 'its entries cannot be looked at');
});

test('on Windows an OpenCode start looks up to the root of the drive', () => {
  const there = new Map(); // path → what readdir lists
  const windowsFs = {
    lstatSync(at) { if (!there.has(at)) throw failingWith('ENOENT'); return {}; },
    readdirSync: at => there.get(at),
    realpathSync: at => at,
  };
  const run = () => protectLaunch({ cli: 'opencode', folder: 'C:\\Users\\demo\\app', fs: windowsFs, paths: path.win32, platform: 'win32' });
  assert.deepEqual(run(), CLEAN);
  there.set('C:\\opencode.json', []);
  assert.deepEqual(run(), { error: OPENCODE('C:\\Users\\demo\\app') });
  there.clear();
  there.set('C:\\Users\\.opencode', ['bin']);
  assert.deepEqual(run(), CLEAN);
  there.set('C:\\Users\\.opencode', ['bin', 'plugin']);
  assert.deepEqual(run(), { error: OPENCODE('C:\\Users\\demo\\app') });
});

test("OpenCode's settings change nothing for a Claude or a Codex start", (t) => {
  const { folder, put } = temp(t);
  const app = folder('app');
  put(path.join(app, 'opencode.json'), '{}');
  put(path.join(app, '.opencode', 'plugin', 'a.js'), 'x');
  assert.equal(claude(app).error, undefined);
  assert.equal(codex(app).error, undefined);
});

// --- Codex ---

function codex(folder, more = {}) {
  return protectLaunch({ cli: 'codex', folder, repository: null, codexHome: '/Users/demo/no-such/.codex', home: '/Users/demo/no-such', fs, paths: path, platform: process.platform, ...more });
}
const UNRESTRICTED = { protection: { disable: ['hooks'], untrustedFolders: [] }, env: {}, restricted: false };

test('without any Codex settings in the project, Codex starts by itself, without hooks', (t) => {
  const { folder } = temp(t);
  assert.deepEqual(codex(folder('repo', 'app')), UNRESTRICTED);
});

test('a .codex of any kind, in the start folder, any folder above it or the main root, opens it as restricted', onPosix, (t) => {
  const { folder, at, put } = temp(t);
  const app = folder('top', 'repo', 'app');
  const main = folder('main');
  const kinds = {
    folder: entry => fs.mkdirSync(entry),
    file: entry => put(entry, 'model = "x"'),
    'link to a folder': (entry) => { fs.mkdirSync(at('target'), { recursive: true }); fs.symlinkSync(at('target'), entry); },
    'broken link': entry => fs.symlinkSync(at('nowhere'), entry),
    'link loop': entry => fs.symlinkSync(entry, entry),
    'empty folder link to itself': entry => fs.symlinkSync('.', entry),
  };
  for (const [kind, make] of Object.entries(kinds)) {
    for (const where of [app, at('top', 'repo'), at('top'), main]) {
      const entry = path.join(where, '.codex');
      make(entry);
      const result = codex(app, { repository: { top: at('top', 'repo'), main } });
      assert.equal(result.restricted, true, `${kind} in ${where}`);
      assert.ok(result.protection.untrustedFolders.includes(where), `${kind} in ${where}`);
      fs.rmSync(entry, { recursive: true, force: true });
    }
  }
  assert.deepEqual(codex(app, { repository: { top: at('top', 'repo'), main } }).restricted, false);
});

test('the user\'s own Codex folder does not count, however it is found or written', onPosix, (t) => {
  const { folder, at } = temp(t);
  const home = folder('home');
  const own = folder('home', '.codex');
  const app = folder('home', 'work', 'app');
  for (const codexHome of [own, `${own}/`, path.join(home, 'work', '..', '.codex'), `${home}/./.codex`, real(own)]) {
    assert.deepEqual(codex(app, { codexHome, home }), UNRESTRICTED, codexHome);
  }
  // CODEX_HOME through a link, and a project's .codex that is a link to it.
  fs.symlinkSync(own, at('codex-link'));
  assert.deepEqual(codex(app, { codexHome: at('codex-link'), home }), UNRESTRICTED);
  fs.symlinkSync(own, path.join(app, '.codex'));
  assert.deepEqual(codex(app, { codexHome: own, home }), UNRESTRICTED);
  fs.rmSync(path.join(app, '.codex'));
  // With CODEX_HOME somewhere else, ~/.codex is not the user's own: it counts. The home folder is not listed for it.
  const result = codex(app, { codexHome: folder('elsewhere'), home });
  assert.equal(result.restricted, true);
  assert.deepEqual(result.protection.untrustedFolders, forms(app));
  // Unless it is the start folder or a repository's root.
  assert.deepEqual(codex(home, { codexHome: at('elsewhere'), home }).protection.untrustedFolders, forms(home));
  assert.deepEqual(codex(app, { codexHome: at('elsewhere'), home, repository: { top: home, main: home } }).protection.untrustedFolders,
    forms(app, path.join(home, 'work'), home));
});

test('only a missing entry is not there: any other error refuses the start, with the path', (t) => {
  const { folder } = temp(t);
  const app = folder('repo', 'app');
  const parent = path.dirname(app);
  for (const [where, code] of [[app, 'EACCES'], [parent, 'EIO'], [parent, 'ELOOP'], [app, 'EPERM'], ['/Users/demo/main', 'ENAMETOOLONG']]) {
    const entry = path.join(where, '.codex');
    const failing = { ...fs, lstatSync: (at, ...rest) => { if (at === entry) throw Object.assign(new Error(code), { code }); return fs.lstatSync(at, ...rest); } };
    assert.deepEqual(codex(app, { fs: failing, repository: { top: parent, main: '/Users/demo/main' } }), { error: CODEX(entry) }, `${code} in ${where}`);
  }
  for (const code of ['ENOENT', 'ENOTDIR']) {
    const entry = path.join(app, '.codex');
    const missing = { ...fs, lstatSync: (at, ...rest) => { if (at === entry) throw Object.assign(new Error(code), { code }); return fs.lstatSync(at, ...rest); } };
    assert.deepEqual(codex(app, { fs: missing }), UNRESTRICTED, code);
  }
  // A main root that is a file is not there either.
  assert.deepEqual(codex(app, { repository: { top: parent, main: __filename } }), UNRESTRICTED);
});

test('a folder that cannot be looked into refuses the start', asUser, (t) => {
  const { folder, lock } = temp(t);
  const app = folder('repo', 'app');
  lock(path.dirname(app), 0o600);
  assert.deepEqual(codex(app), { error: CODEX(path.join(app, '.codex')) });
});

test('a restricted start lists the start folder, the folders up to its repository, those with .codex and the main root, also as real paths', onPosix, async (t) => {
  const { folder, at } = temp(t);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const run = (cwd, ...args) => execFileSync('git', args, { cwd, env, stdio: 'ignore' });
  const main = folder('code', 'main');
  run(main, 'init', '-q');
  run(main, '-c', 'user.name=Demo', '-c', 'user.email=demo@example.com', 'commit', '-q', '--allow-empty', '-m', 'first');
  run(main, 'worktree', 'add', '-q', '-b', 'side', at('code', 'side'));
  const start = folder('code', 'side', 'sub', 'deep');
  fs.mkdirSync(path.join(main, '.codex'));
  fs.mkdirSync(at('.codex'));
  const { repository } = await findRepository(start);
  assert.deepEqual(repository, { top: real(at('code', 'side')), main: real(main) });
  const result = codex(start, { repository });
  // Git gives the main root by its real path only.
  assert.deepEqual(result, {
    protection: { disable: ['hooks'], untrustedFolders: [...forms(start, at('code', 'side', 'sub'), at('code', 'side'), at()), real(main)] },
    env: {},
    restricted: true,
  });
  // Without a repository: the start folder and where .codex is.
  fs.rmSync(path.join(main, '.codex'), { recursive: true });
  assert.deepEqual(codex(start).protection.untrustedFolders, forms(start, at()));
});

test('the notice for the user is the exact one', () => {
  assert.equal(CODEX_RESTRICTED_NOTICE, 'Codex asks to open this folder as restricted, because the project has Codex settings.');
});

// --- The repository ---

test('the repository is found with Git: none, a checkout, a folder in it, and a linked worktree of another', async (t) => {
  const { folder, at } = temp(t);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const run = (cwd, ...args) => execFileSync('git', args, { cwd, env, stdio: 'ignore' });
  assert.deepEqual(await findRepository(folder('none')), { repository: null });
  const repo = folder('repo');
  run(repo, 'init', '-q');
  folder('repo', 'sub', 'deep');
  for (const start of [repo, at('repo', 'sub', 'deep')]) {
    assert.deepEqual(await findRepository(start), { repository: { top: real(repo), main: real(repo) } }, start);
  }
  run(repo, '-c', 'user.name=Demo', '-c', 'user.email=demo@example.com', 'commit', '-q', '--allow-empty', '-m', 'first');
  run(repo, 'worktree', 'add', '-q', '-b', 'side', at('side'));
  folder('side', 'sub');
  assert.deepEqual(await findRepository(at('side', 'sub')), { repository: { top: real(at('side')), main: real(repo) } });
  // Git fails in another way: inside .git there is no work tree.
  assert.deepEqual(await findRepository(path.join(repo, '.git')), { error: REPOSITORY(path.join(repo, '.git')) });
});

test('when Git is not there, fails or takes too long, the start is refused, and its process ends', onPosix, async (t) => {
  const { folder, put, at } = temp(t);
  const app = folder('app');
  const bin = folder('bin');
  const pidFile = at('git.pid');
  const PATH = process.env.PATH;
  t.after(() => { process.env.PATH = PATH; });
  const withGit = (script) => {
    put(path.join(bin, 'git'), `#!/bin/sh\n${script}\n`);
    fs.chmodSync(path.join(bin, 'git'), 0o755);
    process.env.PATH = `${bin}:${PATH}`;
  };
  withGit(`echo $$ > '${pidFile}'\nexec sleep 30`);
  const started = Date.now();
  assert.deepEqual(await findRepository(app, { timeoutMs: 2000 }), { error: REPOSITORY(app) });
  assert.ok(Date.now() - started < 8000);
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  await new Promise(resolve => { setTimeout(resolve, 100); });
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'it was ended');

  withGit("echo \"fatal: detected dubious ownership in repository at '/x'\" >&2\nexit 128");
  assert.deepEqual(await findRepository(app), { error: REPOSITORY(app) });
  withGit('echo /Users/demo/app\nexit 0'); // a top, and then no list of worktrees
  assert.deepEqual(await findRepository(app), { error: REPOSITORY(app) });
  process.env.PATH = folder('empty');
  assert.deepEqual(await findRepository(app), { error: REPOSITORY(app) });
});

test('git.js passes a time limit to Git only when it is given one', async (t) => {
  const { folder } = temp(t);
  const dir = folder('none');
  await assert.rejects(git.run(['rev-parse', '--show-toplevel'], dir), /not a git repository/);
  await assert.rejects(git.run(['rev-parse', '--show-toplevel'], dir, { timeout: 10_000 }), /not a git repository/);
  assert.match(await git.runRaw(['--version'], dir, { timeout: 10_000 }), /^git version/);
});
