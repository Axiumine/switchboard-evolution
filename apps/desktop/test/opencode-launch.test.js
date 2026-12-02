// How an OpenCode session that gets Switchboard's tools starts
// (opencode-launch.js): its launch script, run by the real /bin/sh (and dash)
// with a fake `opencode` program, and what the app does meanwhile
// (prepareOpencodeLaunch), with a fake file system, service and timers. The
// last tests run both together.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const launch = require('../opencode-launch');

const {
  SCRIPT, ensureWrapper, createLaunchFolder, removeLaunchFolder, canUseScript, launchCommand, prepareOpencodeLaunch, NOT_STARTED,
} = launch;
const SHELLS = ['/bin/sh', '/bin/dash'].filter(shell => fs.existsSync(shell));
const onPosix = { skip: process.platform === 'win32' && 'it needs /bin/sh' };

function tempDir(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oc-launch-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A fake `opencode` that writes what it was asked to $FAKE_LOG, one JSON line each. */
function fakeOpencode(dir) {
  const file = path.join(dir, 'bin', 'opencode');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
const log = entry => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ ...entry, at: Date.now() }) + '\\n');
// As OpenCode 2.4.1 and 2.4.3 do with FORCE_COLOR, even into a pipe (FAKE_ALWAYS_COLOR: whatever the environment says).
const colour = !!process.env.FAKE_ALWAYS_COLOR || (!!process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0' && !process.env.NO_COLOR);
const bold = text => (colour ? '\\x1b[1m' + text + '\\x1b[0m' : text);
if (args[0] === '--version') {
  const version = process.env.FAKE_VERSION ?? '2.4.1';
  if (process.env.FAKE_VERSION_HANGS) setInterval(() => {}, 1000);
  else { fs.writeSync(1, (colour ? bold('opencode') + ' \\x1b[2mv\\x1b[0m' + bold(version) : version) + '\\n'); process.exit(0); }
} else if (args[0] === 'service') {
  log({ service: args.slice(1), mark: process.env.MARK ?? null, stdin: (() => { try { return fs.readFileSync(0, 'utf8'); } catch { return 'closed'; } })(),
    colourEnv: [process.env.FORCE_COLOR ?? null, process.env.NO_COLOR ?? null] });
  if (args[1] === 'get') fs.writeSync(1, bold(process.env.FAKE_DISABLED ?? 'false') + '\\n');
  const hangs = args[1] === 'start' ? process.env.FAKE_START_HANGS : process.env.FAKE_GET_HANGS;
  const status = args[1] === 'start' ? process.env.FAKE_START_STATUS : process.env.FAKE_GET_STATUS;
  if (hangs) setInterval(() => {}, 1000);
  else process.exit(Number(status ?? 0));
} else {
  log({ tui: args, mark: process.env.MARK ?? null });
  if (process.env.FAKE_SIGNAL) process.kill(process.pid, process.env.FAKE_SIGNAL);
  else process.exit(Number(process.env.FAKE_EXIT ?? 0));
}
`, { mode: 0o755 });
  return file;
}

function readLog(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}

/** A launch folder and the script, as the app makes them, and an environment for the fake. */
function setUp(t, { env = {} } = {}) {
  const dir = tempDir(t);
  const opencode = fakeOpencode(dir);
  const launchDir = path.join(dir, 'data', 'opencode-launch');
  const script = ensureWrapper(launchDir);
  const folder = createLaunchFolder(launchDir);
  const logFile = path.join(dir, 'log');
  return {
    dir, opencode, script, folder, logFile, launchDir,
    env: { PATH: `${path.dirname(opencode)}:/usr/bin:/bin`, HOME: path.join(dir, 'home'), FAKE_LOG: logFile, ...env },
    log: () => readLog(logFile),
  };
}

/** Run the script as the command of a session does, by `shell`. Resolves { code, signal, stdout, stderr, ms }. */
function runScript(shell, setup, { mode = 'optional', args = ['--session', 'ses_a'], env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(shell, [setup.script, setup.folder, mode, 'opencode', ...args], {
      env: { ...setup.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let [stdout, stderr] = ['', ''];
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const limit = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`not in time: ${stderr}`)); }, 20_000);
    child.on('exit', (code, signal) => {
      clearTimeout(limit);
      const stateFile = path.join(setup.folder, 'state');
      const stateAt = fs.existsSync(stateFile) ? fs.statSync(stateFile).mtimeMs : null;
      resolve({ code, signal, stdout, stderr, started, ended: Date.now(), stateAt });
    });
  });
}

// The shells and the fake program may be slow when the computer is busy. The
// waits are measured from what the script did (its `state`), and this much
// later is still far from what a wrong script would do (10 s, or forever).
const LOAD_SLACK_MS = 3000;
const REQUIRED_WAIT_MS = 10_000;
/** The script did not wait for `ready`: a required start ended long before its 10 s. */
const didNotWait = result => result.ended - (result.stateAt ?? result.started) < REQUIRED_WAIT_MS - 1000;

const waitFor = async (condition, what, ms = 10_000) => {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`not in time: ${what}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

// --- The files ---

test('the script is written once into the data folder, for this user only, and rewritten when it changed', onPosix, (t) => {
  const dir = tempDir(t);
  const launchDir = path.join(dir, 'opencode-launch');
  const script = ensureWrapper(launchDir);
  assert.equal(script, path.join(launchDir, 'opencode-launch.sh'));
  assert.equal(fs.readFileSync(script, 'utf8'), SCRIPT);
  assert.equal(fs.statSync(launchDir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(script).mode & 0o777, 0o600);
  fs.writeFileSync(script, 'echo changed\n');
  fs.chmodSync(script, 0o666);
  ensureWrapper(launchDir);
  assert.equal(fs.readFileSync(script, 'utf8'), SCRIPT);
  assert.equal(fs.statSync(script).mode & 0o777, 0o600);
  fs.rmSync(script);
  fs.symlinkSync(path.join(dir, 'elsewhere'), script);
  assert.throws(() => ensureWrapper(launchDir), /not a file/, 'a link is not followed');
});

test('each launch has a new random folder for this user only, which is removed without following links', onPosix, (t) => {
  const dir = tempDir(t);
  const launchDir = path.join(dir, 'opencode-launch');
  const first = createLaunchFolder(launchDir);
  const second = createLaunchFolder(launchDir);
  assert.notEqual(first, second);
  assert.match(path.basename(first), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(fs.statSync(first).mode & 0o777, 0o700);
  fs.writeFileSync(path.join(first, 'state'), 'x');
  fs.mkdirSync(path.join(dir, 'keep'));
  fs.writeFileSync(path.join(dir, 'keep', 'file'), 'x');
  fs.symlinkSync(path.join(dir, 'keep'), path.join(first, 'link'));
  removeLaunchFolder(first);
  assert.equal(fs.existsSync(first), false);
  assert.equal(fs.existsSync(path.join(dir, 'keep', 'file')), true);
  removeLaunchFolder(first); // already gone
  removeLaunchFolder(path.join(dir, 'keep')); // not one of the launch folders
  assert.equal(fs.existsSync(path.join(dir, 'keep', 'file')), true);
});

// --- When the script is used ---

test('the script is used with bash, zsh and sh only, never on Windows, in WSL or with --server or --standalone', () => {
  for (const shell of ['/bin/zsh', '/bin/bash', '/bin/sh', '/usr/local/bin/bash']) assert.equal(canUseScript({ shell, platform: 'darwin' }), true, shell);
  for (const shell of ['/opt/none/fish', '/usr/bin/nu', 'C:\\x\\powershell.exe', 'C:\\x\\cmd.exe', 'C:\\Windows\\System32\\wsl.exe']) {
    assert.equal(canUseScript({ shell, platform: 'darwin' }), false, shell);
  }
  assert.equal(canUseScript({ shell: 'C:\\Git\\bin\\bash.exe', platform: 'win32' }), false);
  for (const customArgs of ['--server', '--standalone', "--port 1 '--server'", '--server=x', 'x;--standalone', '"--standalone"']) {
    assert.equal(canUseScript({ shell: '/bin/zsh', platform: 'darwin', customArgs }), false, customArgs);
  }
  for (const customArgs of ['', '--model x', '--servers', '--x-server', 'standalone']) {
    assert.equal(canUseScript({ shell: '/bin/zsh', platform: 'darwin', customArgs }), true, customArgs);
  }
});

// --- 8. The script ---

for (const shell of SHELLS) {
  test(`${shell}: the service starts in the session's shell, the app is told where it is, and OpenCode starts once it is ready`, onPosix, async (t) => {
    const setup = setUp(t, { env: { MARK: 'from the session', XDG_STATE_HOME: '/Users/demo/state' } });
    // Required: OpenCode can then only start because of `ready`, however slow the computer is.
    const done = runScript(shell, setup, { mode: 'required' });
    await waitFor(() => fs.existsSync(path.join(setup.folder, 'state')), 'the state');
    assert.equal(fs.readFileSync(path.join(setup.folder, 'state'), 'utf8'), '/Users/demo/state\nrecent\n');
    assert.deepEqual(setup.log().map(({ service, mark, stdin }) => [service, mark, stdin]), [
      [['get', 'disabled'], 'from the session', ''],
      [['start'], 'from the session', ''],
    ]);
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(setup.log().some(entry => entry.tui), false, 'OpenCode waits for the app');
    fs.writeFileSync(path.join(setup.folder, 'ready'), '');
    const result = await done;
    assert.deepEqual([result.code, result.stdout, result.stderr], [0, '', '']);
    assert.deepEqual(setup.log().at(-1).tui, ['--session', 'ses_a']);
    assert.ok(setup.log().at(-1).at >= fs.statSync(path.join(setup.folder, 'ready')).mtimeMs - 5, 'after ready');
  });

  test(`${shell}: without XDG_STATE_HOME, the state folder is the default one in HOME`, onPosix, async (t) => {
    const setup = setUp(t);
    fs.writeFileSync(path.join(setup.folder, 'ready'), '');
    await runScript(shell, setup);
    assert.equal(fs.readFileSync(path.join(setup.folder, 'state'), 'utf8'), `${setup.env.HOME}/.local/state\nrecent\n`);
  });

  test(`${shell}: spaces, quotes, new lines, an empty prompt and odd words reach OpenCode as they were`, onPosix, async (t) => {
    const setup = setUp(t);
    fs.writeFileSync(path.join(setup.folder, 'ready'), '');
    const args = ['--session', 'ses_a', '--prompt', "Task:\nit's a \"test\" with  spaces\n\n$HOME `ls` \\ *", '', '-x', '--', '$(echo no)'];
    const result = await runScript(shell, setup, { args });
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(setup.log().at(-1).tui, args);
  });

  test(`${shell}: OpenCode's exit code and signal are the session's`, onPosix, async (t) => {
    const setup = setUp(t);
    fs.writeFileSync(path.join(setup.folder, 'ready'), '');
    assert.equal((await runScript(shell, setup, { env: { FAKE_EXIT: '7' } })).code, 7);
    const killed = await runScript(shell, setup, { env: { FAKE_SIGNAL: 'SIGTERM' } });
    assert.deepEqual([killed.code, killed.signal], [null, 'SIGTERM']);
  });

  test(`${shell}: optional, without ready OpenCode still starts, after 3 s at most`, onPosix, async (t) => {
    const setup = setUp(t);
    const result = await runScript(shell, setup);
    assert.deepEqual([result.code, result.stdout, result.stderr], [0, '', '']);
    const waited = setup.log().at(-1).at - result.stateAt;
    assert.deepEqual(setup.log().at(-1).tui, ['--session', 'ses_a']);
    assert.ok(waited >= 2900 && waited < 3000 + LOAD_SLACK_MS, `waited ${waited} ms`);
  });

  test(`${shell}: required, without ready OpenCode does not start: the sentence, and exit 1`, onPosix, async (t) => {
    const setup = setUp(t);
    const result = await runScript(shell, setup, { mode: 'required' });
    assert.equal(result.code, 1);
    assert.equal(result.stderr, `${NOT_STARTED}\n`);
    assert.equal(NOT_STARTED, 'Switchboard could not set the model for this session, so OpenCode was not started.');
    assert.equal(setup.log().some(entry => entry.tui), false);
    const waited = result.ended - result.stateAt;
    assert.ok(waited >= 9900 && waited < REQUIRED_WAIT_MS + LOAD_SLACK_MS, `waited ${waited} ms`);
  });

  test(`${shell}: required, with ready, OpenCode starts`, onPosix, async (t) => {
    const setup = setUp(t);
    fs.writeFileSync(path.join(setup.folder, 'ready'), '');
    const result = await runScript(shell, setup, { mode: 'required' });
    assert.equal(result.code, 0);
    assert.deepEqual(setup.log().at(-1).tui, ['--session', 'ses_a']);
  });

  test(`${shell}: the service is started only when OpenCode answers that it is not turned off; else OpenCode starts at once`, onPosix, async (t) => {
    for (const [answer, env] of [
      ['turned off', { FAKE_DISABLED: 'true' }], ['another word', { FAKE_DISABLED: 'maybe' }], ['nothing', { FAKE_DISABLED: '' }],
      ['"false" with an error', { FAKE_GET_STATUS: '2' }],
    ]) {
      const setup = setUp(t, { env });
      const result = await runScript(shell, setup);
      assert.equal(result.code, 0, answer);
      assert.deepEqual(setup.log().filter(entry => entry.service).map(entry => entry.service), [['get', 'disabled']], answer);
      assert.equal(fs.readFileSync(path.join(setup.folder, 'state'), 'utf8').split('\n')[1], 'unstarted', answer);
      const required = await runScript(shell, setup, { mode: 'required' });
      assert.deepEqual([required.code, required.stderr], [1, `${NOT_STARTED}\n`], answer);
      assert.ok(didNotWait(required), `${answer}: it did not wait for ready`);
    }
  });

  test(`${shell}: a start that fails still lets OpenCode start, and the app is still told`, onPosix, async (t) => {
    const setup = setUp(t, { env: { FAKE_START_STATUS: '3' } });
    fs.writeFileSync(path.join(setup.folder, 'ready'), '');
    const result = await runScript(shell, setup);
    assert.equal(result.code, 0);
    assert.equal(fs.existsSync(path.join(setup.folder, 'state')), true);
    assert.deepEqual(setup.log().at(-1).tui, ['--session', 'ses_a']);
  });

  test(`${shell}: OpenCode older than 2.4.1, or not OpenCode, starts at once and its service is left alone`, onPosix, async (t) => {
    for (const [version, kind] of [['2.4.0', 'old'], ['1.19.6', 'old'], ['opencode 2.3.9', 'old'], ['nonsense', 'unknown'], ['', 'unknown']]) {
      const setup = setUp(t, { env: { FAKE_VERSION: version } });
      const result = await runScript(shell, setup);
      assert.equal(result.code, 0, version);
      assert.deepEqual(setup.log().filter(entry => entry.service), [], version);
      assert.equal(fs.readFileSync(path.join(setup.folder, 'state'), 'utf8').split('\n')[1], kind, version);
      const required = await runScript(shell, setup, { mode: 'required' });
      assert.deepEqual([required.code, required.stderr], [1, `${NOT_STARTED}\n`], version);
      assert.ok(didNotWait(required), `${version}: it did not wait for ready`);
    }
    for (const version of ['2.4.1', 'v2.4.3', 'opencode 2.5.0', '2.4.10-beta.1', '3.0.0', '10.0.0']) {
      const setup = setUp(t, { env: { FAKE_VERSION: version } });
      fs.writeFileSync(path.join(setup.folder, 'ready'), '');
      await runScript(shell, setup);
      assert.equal(setup.log().filter(entry => entry.service).length, 2, version);
    }
  });

  test(`${shell}: a launch folder that is gone prints nothing and OpenCode starts`, onPosix, async (t) => {
    const setup = setUp(t);
    removeLaunchFolder(setup.folder);
    const result = await runScript(shell, setup);
    assert.deepEqual([result.code, result.stdout, result.stderr], [0, '', '']);
    const required = await runScript(shell, setup, { mode: 'required' });
    assert.deepEqual([required.code, required.stdout, required.stderr], [1, '', `${NOT_STARTED}\n`]);
    assert.ok(didNotWait(required), 'it did not wait for ready');
  });
}

for (const shell of ['/bin/sh', '/bin/dash', '/bin/bash', '/bin/zsh'].filter(file => fs.existsSync(file))) {
  test(`${shell}: OpenCode's answers in colour, as with the terminal's FORCE_COLOR, are read as the plain ones`, onPosix, async (t) => {
    // Exactly what OpenCode 2.4.1 printed, and the plain text.
    const fake = fakeOpencode(tempDir(t));
    const printed = spawnSync(fake, ['--version'], { env: { ...process.env, FORCE_COLOR: '3', NO_COLOR: '' }, encoding: 'utf8' }).stdout;
    assert.equal(printed, '\x1b[1mopencode\x1b[0m \x1b[2mv\x1b[0m\x1b[1m2.4.1\x1b[0m\n');
    for (const env of [{ FORCE_COLOR: '3' }, { FAKE_ALWAYS_COLOR: '1' }, {}]) {
      const setup = setUp(t, { env });
      fs.writeFileSync(path.join(setup.folder, 'ready'), '');
      const result = await runScript(shell, setup);
      const what = `${shell}, ${JSON.stringify(env)}`;
      assert.equal(result.code, 0, what);
      assert.equal(fs.readFileSync(path.join(setup.folder, 'state'), 'utf8').split('\n')[1], 'recent', what);
      assert.deepEqual(setup.log().filter(entry => entry.service).map(entry => entry.service), [['get', 'disabled'], ['start']], what);
      // The service gets the session's own environment, colour included, as when the TUI starts it.
      assert.deepEqual(setup.log().find(entry => entry.service?.[0] === 'start').colourEnv, [env.FORCE_COLOR ?? null, null], what);
      assert.deepEqual(setup.log().at(-1).tui, ['--session', 'ses_a'], what);
    }
  });
}

test('a version or an answer about the service that does not come in 3 s is not taken for one', onPosix, async (t) => {
  const slowVersion = setUp(t, { env: { FAKE_VERSION_HANGS: '1' } });
  assert.equal((await runScript('/bin/sh', slowVersion)).code, 0);
  assert.equal(fs.readFileSync(path.join(slowVersion.folder, 'state'), 'utf8').split('\n')[1], 'unknown', 'not "old": no message about the version');
  assert.deepEqual(slowVersion.log().filter(entry => entry.service), []);
  const slowAnswer = setUp(t, { env: { FAKE_GET_HANGS: '1' } });
  assert.equal((await runScript('/bin/sh', slowAnswer)).code, 0);
  assert.equal(fs.readFileSync(path.join(slowAnswer.folder, 'state'), 'utf8').split('\n')[1], 'unstarted');
  assert.deepEqual(slowAnswer.log().filter(entry => entry.service).map(entry => entry.service), [['get', 'disabled']], 'not started');
  for (const setup of [slowVersion, slowAnswer]) {
    assert.equal(spawnSync('pgrep', ['-f', setup.opencode], { encoding: 'utf8' }).stdout.trim(), '', 'nothing of it is left');
  }
});

test('a service start that never ends is stopped after 5 s, and OpenCode still starts', onPosix, async (t) => {
  const setup = setUp(t, { env: { FAKE_START_HANGS: '1' } });
  fs.writeFileSync(path.join(setup.folder, 'ready'), '');
  const result = await runScript('/bin/sh', setup); // its own limit (20 s) fails the test if the start is never stopped
  assert.equal(result.code, 0);
  assert.ok(result.stateAt - result.started >= 4900, `${result.stateAt - result.started} ms before the app was told`);
  assert.deepEqual(setup.log().at(-1).tui, ['--session', 'ses_a']);
  const left = spawnSync('pgrep', ['-f', setup.opencode], { encoding: 'utf8' }).stdout.trim();
  assert.equal(left, '', 'nothing of it is left');
});

test('the script never echoes, never reads or runs a file of the launch folder, and ends in exec "$@"', () => {
  assert.equal(/\becho\b|\bcat\b|\. "\$sb_launch|sh "\$sb_launch|\$\*/.test(SCRIPT), false);
  assert.match(SCRIPT, /\nexec "\$@"\n$/);
});

// --- The command ---

const SCRIPT_PATH = '/Users/demo/data/opencode-launch/opencode-launch.sh';
const FOLDER = '/Users/demo/data/opencode-launch/8f1c2c4e-1d3a-4c55-9a77-0d6f3b2a9e10';
const command = (options) => launchCommand({
  shell: '/bin/zsh', binary: 'opencode', args: ['--session', 'ses_a', '--prompt', "it's"], script: SCRIPT_PATH, launchFolder: FOLDER, mode: 'optional', ...options,
});

test('the command: through preLaunchCmd, the script runs inside it, so the service starts under it too', () => {
  assert.equal(command({ preLaunchCmd: 'aws-vault exec profile --', customArgs: '--model x' }),
    `aws-vault exec profile -- /bin/sh '${SCRIPT_PATH}' '${FOLDER}' optional opencode '--session' 'ses_a' '--prompt' 'it'\\''s' --model x`);
});

test("the command: without preLaunchCmd, the script only when the shell's opencode is a program, not an alias or a function", () => {
  assert.equal(command({}), [
    `{ set -- '--session' 'ses_a' '--prompt' 'it'\\''s'`,
    `case "$(command -v 'opencode')" in /*) /bin/sh '${SCRIPT_PATH}' '${FOLDER}' optional opencode "$@"`,
    `;; *) { command printf '%s\\n%s\\n' "\${XDG_STATE_HOME:-\$HOME/.local/state}" plain >'${FOLDER}/state.plain' && command mv -f '${FOLDER}/state.plain' '${FOLDER}/state'; } 2>/dev/null; opencode "$@"`,
    ';; esac',
    '}',
  ].join('\n'));
  assert.equal(command({ mode: 'required', customArgs: '--model x' }).split('\n')[2], `;; *) printf '%s\\n' '${NOT_STARTED}' >&2; exit 1`);
});

/**
 * What a fake `opencode` gets from a command run by a user's shell, as a
 * session's shell runs it: interactive, after its startup file, which has
 * `startup` in it (aliases and functions come from there).
 */
async function throughShell(t, shell, { startup = '', mode = 'optional', preLaunchCmd = '', customArgs = '', ready = true } = {}) {
  const setup = setUp(t);
  if (ready) fs.writeFileSync(path.join(setup.folder, 'ready'), '');
  fs.mkdirSync(setup.env.HOME, { recursive: true });
  for (const name of ['.zshrc', '.bashrc']) fs.writeFileSync(path.join(setup.env.HOME, name), startup);
  const args = ['--session', 'ses_a', '--prompt', "Task:\nit's \"done\"", ''];
  const text = launchCommand({ shell, binary: 'opencode', args, customArgs, preLaunchCmd, script: setup.script, launchFolder: setup.folder, mode });
  const run = spawnSync(shell, ['-i', '-c', text], {
    env: { ...setup.env, ZDOTDIR: setup.env.HOME }, encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL', input: '',
  });
  const stateFile = path.join(setup.folder, 'state');
  return { run, log: setup.log(), args, state: fs.existsSync(stateFile) ? fs.readFileSync(stateFile, 'utf8') : null, setup };
}

for (const shell of ['/bin/zsh', '/bin/bash', '/bin/sh'].filter(file => fs.existsSync(file))) {
  test(`${shell}: the command runs the script, and OpenCode gets every argument and the custom ones`, onPosix, async (t) => {
    const { run, log, args } = await throughShell(t, shell, { customArgs: "--extra 'a b'" });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(log.filter(entry => entry.service).length, 2);
    assert.deepEqual(log.at(-1).tui, [...args, '--extra', 'a b']);
  });

  test(`${shell}: preLaunchCmd wraps the script, so the service starts under it`, onPosix, async (t) => {
    const { run, log } = await throughShell(t, shell, { preLaunchCmd: 'env MARK=wrapped' });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(log.map(entry => entry.mark), ['wrapped', 'wrapped', 'wrapped']);
  });
}

for (const shell of ['/bin/zsh', '/bin/bash'].filter(file => fs.existsSync(file))) {
  test(`${shell}: with an alias or a function called opencode, OpenCode starts as before, through it, and the script is not used`, onPosix, async (t) => {
    for (const [what, startup] of [
      ['alias', "alias opencode='opencode --from-alias'\n"],
      ['function', 'opencode() { command opencode --from-function "$@"; }\n'],
    ]) {
      const { run, log, args, state, setup } = await throughShell(t, shell, { startup });
      assert.equal(run.status, 0, `${what}: ${run.stderr}`);
      assert.deepEqual(log.filter(entry => entry.service), [], what);
      assert.deepEqual(log.at(-1).tui, [`--from-${what}`, ...args], what);
      assert.equal(state, `${setup.env.HOME}/.local/state\nplain\n`, `${what}: the app is told at once that the script is not used`);
      const required = await throughShell(t, shell, { startup, mode: 'required' });
      assert.equal(required.run.status, 1, `${what}, required`);
      // An interactive bash says "exit" after it.
      assert.ok(required.run.stderr.includes(`${NOT_STARTED}\n`), `${what}, required: ${required.run.stderr}`);
      assert.deepEqual(required.log, [], `${what}, required`);
    }
  });
}

// --- 9. What the app does meanwhile ---

/** A file system with only what prepareOpencodeLaunch touches. */
function fakeFiles(files = {}) {
  const writes = [];
  return {
    files, writes,
    readFileSync(file) {
      if (!(file in files)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return files[file];
    },
    writeFileSync(file, text, options) {
      if (options?.flag === 'wx' && file in files) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      writes.push([file, options?.mode]);
      files[file] = text;
    },
  };
}

function fakeTimers() {
  let now = 0;
  const pending = new Set();
  const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };
  return {
    now: () => now,
    setTimeout(fn, ms) { const timer = { at: now + ms, fn }; pending.add(timer); return timer; },
    clearTimeout(timer) { pending.delete(timer); },
    /** Let what can run now run, then move the clock on, running every timer due on the way, in order. */
    async advance(ms) {
      await flush();
      const end = now + ms;
      for (;;) {
        const [next] = [...pending].filter(timer => timer.at <= end).sort((a, b) => a.at - b.at);
        if (!next) break;
        pending.delete(next);
        now = next.at;
        next.fn();
        await flush();
      }
      now = end;
      await flush();
    },
    flush,
  };
}

/** What connect(stateHome) gives prepareOpencodeLaunch, recording each step in `steps`. */
function fakeLink(steps, {
  support = 'yes', discovered = true, isReady = true, created = true, put = true, slow = {},
  chosen = ({ model, variant }) => ({ ok: true, model: model ?? 'p/default', variant }), now = 'idle', modelSet = true,
  graph = async () => 'added',
} = {}) {
  const later = async (what) => { if (slow[what]) await slow[what](); };
  return {
    service: {
      async discover() { steps.push('discover'); return discovered ? { ok: true, id: 'svc' } : { ok: false, reason: 'missing' }; },
      async supportsClientMcp() { steps.push('route'); return support; },
    },
    sessions: {
      async create(input) { steps.push(['POST', input]); await later('create'); return created ? { ok: true } : { ok: false, error: 'refused' }; },
      async setInstructions(id, folder, text) { steps.push(['PUT', id, folder, text]); await later('put'); return put ? { ok: true } : { ok: false, error: 'refused' }; },
      async choose(input) { const { waitMs, signal, ...asked } = input; steps.push(['choose', asked]); return chosen(input); },
      async state(id, folder) { steps.push(['state', id, folder]); await later('state'); return now; },
      async setModel(id, folder, choice) { steps.push(['model', id, folder, choice]); return modelSet ? { ok: true } : { ok: false, error: 'not set' }; },
    },
    attach(folder) { steps.push(['attach', folder]); return `${folder}-real`; },
    async ready(folder) { steps.push(['ready?', folder]); await later('ready'); return isReady; },
    instructions: folder => `Instructions for ${folder}`,
    tooOld() { steps.push('too old'); },
    // The code graph's server for the folder (opencode-graph.js ensure), or null when the folder must not be named.
    graph(folder) { steps.push(['graph', folder]); return graph(folder); },
  };
}

const LAUNCH_FOLDER = '/Users/demo/data/opencode-launch/abc';
const STATE = `${LAUNCH_FOLDER}/state`;
const READY = `${LAUNCH_FOLDER}/ready`;

function prepare({ files = { [STATE]: '/Users/demo/.local/state\nrecent\n' }, link = {}, input = {}, timers = fakeTimers() } = {}) {
  const steps = [];
  const fsFake = fakeFiles(files);
  // When each file was written, on the fake clock.
  const writtenAt = [];
  const write = fsFake.writeFileSync;
  fsFake.writeFileSync = (...args) => { writtenAt.push(timers.now()); return write(...args); };
  const connected = [];
  const result = prepareOpencodeLaunch({
    launchFolder: LAUNCH_FOLDER, openCodeId: 'ses_a', directory: '/Users/demo/app', isNew: true,
    tools: true, deadlineMs: 2500, ...input,
  }, {
    fs: fsFake, timers, realpath: folder => `${folder}-real`,
    connect(stateHome) { connected.push(stateHome); steps.push('connect'); return fakeLink(steps, link); },
  });
  return { result, steps, fs: fsFake, timers, connected, writtenAt };
}

test('the order of a first turn: connection, one POST for a new session, the instructions, then ready', async () => {
  const run = prepare();
  assert.deepEqual(await run.result, { ok: true });
  assert.deepEqual(run.connected, ['/Users/demo/.local/state']);
  assert.deepEqual(run.steps, [
    'connect', 'discover', 'route', ['attach', '/Users/demo/app'], ['ready?', '/Users/demo/app-real'],
    ['POST', { id: 'ses_a', directory: '/Users/demo/app-real', model: undefined, variant: undefined }],
    ['PUT', 'ses_a', '/Users/demo/app-real', 'Instructions for /Users/demo/app-real'],
  ]);
  assert.deepEqual(run.fs.writes, [[READY, 0o600]]);
});

test('a resumed session is not created: the instructions are written again, then ready', async () => {
  const run = prepare({ input: { isNew: false } });
  assert.deepEqual(await run.result, { ok: true });
  assert.equal(run.steps.some(step => step[0] === 'POST'), false);
  assert.deepEqual(run.steps.at(-1)[0], 'PUT');
  assert.deepEqual(run.fs.writes, [[READY, 0o600]]);
});

test('the model and the effort go in the one POST; without the tools there is no connection and no instructions', async () => {
  // Their names were checked with the service before the start (opencode-tools.js checkChoice).
  const run = prepare({ input: { tools: false, model: 'p/m', variant: 'high', isChecked: true, checkedIn: '/Users/demo/.local/state', deadlineMs: 9500 } });
  assert.deepEqual(await run.result, { ok: true });
  assert.deepEqual(run.steps, ['connect', 'discover', ['POST', { id: 'ses_a', directory: '/Users/demo/app-real', model: 'p/m', variant: 'high' }]]);
});

test('names that could not be checked before the start are checked before the session is created, and an effort alone gets its model', async () => {
  const run = prepare({ input: { tools: false, model: 'p/m', variant: 'high', deadlineMs: 9500 } });
  assert.deepEqual(await run.result, { ok: true });
  assert.deepEqual(run.steps, ['connect', 'discover',
    ['choose', { id: 'ses_a', directory: '/Users/demo/app-real', isNew: true, model: 'p/m', variant: 'high' }],
    ['POST', { id: 'ses_a', directory: '/Users/demo/app-real', model: 'p/m', variant: 'high' }]]);
  const alone = prepare({ input: { variant: 'high', deadlineMs: 9500 } });
  assert.deepEqual(await alone.result, { ok: true });
  assert.deepEqual(alone.steps.find(step => step[0] === 'POST')[1], { id: 'ses_a', directory: '/Users/demo/app-real', model: 'p/default', variant: 'high' });
  assert.ok(alone.steps.findIndex(step => step[0] === 'choose') > alone.steps.findIndex(step => step[0] === 'ready?'), 'after the tools are ready');
  // Neither: nothing is asked about the model, and a resumed session keeps its own.
  for (const isNew of [true, false]) {
    const plain = prepare({ input: { isNew } });
    assert.deepEqual(await plain.result, { ok: true });
    assert.deepEqual(plain.steps.filter(step => ['choose', 'state', 'model'].includes(step[0])), [], `new: ${isNew}`);
  }
});

test('a wrong name gives the sentence for its caller, and nothing is created or changed', async () => {
  const refusal = 'OpenCode has no model named "p/nope" for this folder. Available: p/m.';
  for (const isNew of [true, false]) {
    const run = prepare({ input: { isNew, model: 'p/nope', deadlineMs: 9500 }, link: { chosen: () => ({ ok: false, error: 'the model is not in the list', refusal }) } });
    assert.deepEqual(await run.result, { ok: false, error: 'the model is not in the list', refusal }, `new: ${isNew}`);
    assert.equal(run.steps.some(step => ['POST', 'model', 'PUT'].includes(step[0])), false);
    assert.deepEqual(run.fs.writes, [], 'no ready');
  }
  const unlisted = prepare({ input: { model: 'p/m', deadlineMs: 9500 }, link: { chosen: () => ({ ok: false, error: 'the service did not list its models' }) } });
  assert.deepEqual(await unlisted.result, { ok: false, error: 'the service did not list its models' }, 'no sentence when no name was wrong');
});

test('a resumed session gets its model before OpenCode opens it, and only while it is idle', async () => {
  const run = prepare({ input: { isNew: false, variant: 'deep', deadlineMs: 9500 } });
  assert.deepEqual(await run.result, { ok: true });
  assert.deepEqual(run.steps.slice(-4), [
    ['choose', { id: 'ses_a', directory: '/Users/demo/app-real', isNew: false, model: undefined, variant: 'deep' }],
    ['state', 'ses_a', '/Users/demo/app-real'],
    ['model', 'ses_a', '/Users/demo/app-real', { model: 'p/default', variant: 'deep' }],
    ['PUT', 'ses_a', '/Users/demo/app-real', 'Instructions for /Users/demo/app-real'],
  ]);
  assert.deepEqual(run.fs.writes, [[READY, 0o600]]);
  // Checked before the start: set as it was checked.
  const checked = prepare({ input: { isNew: false, tools: false, model: 'p/m', variant: 'high', isChecked: true, checkedIn: '/Users/demo/.local/state', deadlineMs: 9500 } });
  assert.deepEqual(await checked.result, { ok: true });
  assert.deepEqual(checked.steps, ['connect', 'discover', ['state', 'ses_a', '/Users/demo/app-real'], ['model', 'ses_a', '/Users/demo/app-real', { model: 'p/m', variant: 'high' }]]);
  // At work, waiting for the user, or not known: it is not changed, and OpenCode does not open it.
  for (const now of ['working', 'waiting', 'unknown']) {
    const busy = prepare({ input: { isNew: false, model: 'p/m', deadlineMs: 9500 }, link: { now } });
    const result = await busy.result;
    assert.equal(result.ok, false, now);
    assert.equal(result.refusal, undefined, now);
    assert.equal(busy.steps.some(step => step[0] === 'model'), false, now);
    assert.deepEqual(busy.fs.writes, [], now);
  }
  const unset = prepare({ input: { isNew: false, model: 'p/m', deadlineMs: 9500 }, link: { modelSet: false } });
  assert.deepEqual(await unset.result, { ok: false, error: 'not set' });
  assert.deepEqual(unset.fs.writes, []);
});

test('the code graph is asked for as soon as the folder is known, with the tools or without them, and a new session is not created for it alone', async () => {
  const withTools = prepare({ input: { graph: true } });
  assert.deepEqual(await withTools.result, { ok: true });
  assert.deepEqual(withTools.steps, [
    'connect', 'discover', 'route', ['attach', '/Users/demo/app'], ['graph', '/Users/demo/app-real'], ['ready?', '/Users/demo/app-real'],
    ['POST', { id: 'ses_a', directory: '/Users/demo/app-real', model: undefined, variant: undefined }],
    ['PUT', 'ses_a', '/Users/demo/app-real', 'Instructions for /Users/demo/app-real'],
  ]);
  assert.deepEqual(withTools.fs.writes, [[READY, 0o600]]);

  // The tools off for the folder (agentSessions), the graph on: OpenCode creates its session itself, as without the script.
  for (const isNew of [true, false]) {
    const alone = prepare({ input: { tools: false, graph: true, isNew } });
    assert.deepEqual(await alone.result, { ok: true });
    assert.deepEqual(alone.steps, ['connect', 'discover', ['graph', '/Users/demo/app-real']], `new: ${isNew}`);
    assert.deepEqual(alone.fs.writes, [[READY, 0o600]]);
  }
  // With a model too: the graph first, then the model's own steps.
  const model = prepare({ input: { tools: false, graph: true, model: 'p/m', isChecked: true, checkedIn: '/Users/demo/.local/state', deadlineMs: 9500 } });
  assert.deepEqual(await model.result, { ok: true });
  assert.deepEqual(model.steps, ['connect', 'discover', ['graph', '/Users/demo/app-real'], ['POST', { id: 'ses_a', directory: '/Users/demo/app-real', model: 'p/m', variant: undefined }]]);
  // Without it, nothing of the graph.
  const none = prepare();
  await none.result;
  assert.equal(none.steps.some(step => step[0] === 'graph'), false);
});

test('the code graph never delays the start beyond the deadline of an optional start, and never fails it', async () => {
  // A slow service: ready is written before the deadline anyway, optional and required.
  for (const [deadlineMs, extra] of [[2500, {}], [9500, { model: 'p/m', isChecked: true, checkedIn: '/Users/demo/.local/state' }]]) {
    for (const tools of [true, false]) {
      const timers = fakeTimers();
      const run = prepare({ timers, input: { graph: true, tools, deadlineMs, ...extra }, link: { graph: () => new Promise(() => {}) } });
      await timers.advance(deadlineMs + 1000);
      assert.deepEqual(await run.result, { ok: true }, `${deadlineMs}, tools ${tools}`);
      assert.deepEqual(run.fs.writes, [[READY, 0o600]]);
      // Never longer than an optional start would wait, also for a required one.
      assert.ok(run.writtenAt[0] < 2500, `ready at ${run.writtenAt[0]} ms`);
    }
  }
  // A graph that is quick does not wait at all.
  const quick = fakeTimers();
  const fast = prepare({ timers: quick, input: { graph: true } });
  await quick.advance(0);
  assert.deepEqual(await fast.result, { ok: true });
  assert.deepEqual(fast.writtenAt, [0]);
  // A service without the route, or any other failure of the graph: the start goes on.
  for (const answer of ['unavailable', 'present']) {
    const run = prepare({ input: { graph: true, tools: false }, link: { graph: async () => answer } });
    assert.deepEqual(await run.result, { ok: true }, answer);
  }
  const rejected = prepare({ input: { graph: true }, link: { graph: () => Promise.reject(new Error('no')) } });
  assert.deepEqual(await rejected.result, { ok: true });
  // A folder that must not be named (protected-launch.js, the second check): no ready, and nothing after it.
  const refused = prepare({ input: { graph: true, tools: false }, link: { graph: () => null } });
  assert.equal((await refused.result).ok, false);
  assert.deepEqual(refused.steps, ['connect', 'discover', ['graph', '/Users/demo/app-real']]);
  assert.deepEqual(refused.fs.writes, []);
});

test('if any step fails, ready is never created', async () => {
  for (const [name, link] of [
    ['no service', { discovered: false }], ['no route', { support: 'no' }], ['not ready', { isReady: false }],
    ['the creation', { created: false }], ['the instructions', { put: false }],
  ]) {
    const timers = fakeTimers();
    const run = prepare({ link, timers });
    await timers.advance(10_000);
    const result = await run.result;
    assert.equal(result.ok, false, name);
    assert.equal(typeof result.error, 'string', name);
    assert.deepEqual(run.fs.writes, [], name);
  }
});

test('a service without the route, or OpenCode older than 2.4.1, is said once for that service', async () => {
  const noRoute = prepare({ link: { support: 'no' } });
  await noRoute.result;
  assert.equal(noRoute.steps.filter(step => step === 'too old').length, 1);
  const old = prepare({ files: { [STATE]: '/Users/demo/.local/state\nold\n' } });
  assert.equal((await old.result).ok, false);
  assert.deepEqual(old.steps, ['connect', 'too old']);
});

test('what the script says decides: only a version below 2.4.1 is said; without the script waiting, nothing is prepared', async () => {
  for (const [kind, error] of [
    ['unknown', 'the launch script could not tell the version of OpenCode'],
    ['unstarted', "the launch script did not start OpenCode's service"],
    ['plain', "the user's shell runs its own opencode, without the launch script"],
  ]) {
    const run = prepare({ files: { [STATE]: `/Users/demo/state\n${kind}\n` } });
    assert.deepEqual(await run.result, { ok: false, error }, kind);
    assert.deepEqual(run.steps, ['connect'], `${kind}: only where the service is, for the tools to come later`);
    assert.deepEqual(run.connected, ['/Users/demo/state'], kind);
  }
});

test('after the deadline no session is created and ready is not written; the wait for the service is bounded', async () => {
  const timers = fakeTimers();
  const run = prepare({ timers, link: { slow: { ready: () => new Promise(() => {}) } } });
  await timers.advance(2500);
  assert.deepEqual(await run.result, { ok: false, error: 'the tools were not ready in time' });
  assert.equal(run.steps.some(step => step[0] === 'POST'), false);

  const late = fakeTimers();
  const slowText = prepare({ timers: late, link: { slow: { put: () => new Promise((resolve) => { late.setTimeout(resolve, 3000); }) } } });
  await late.advance(5000);
  assert.deepEqual(await slowText.result, { ok: false, error: 'it was too late to start OpenCode' });
  assert.deepEqual(slowText.fs.writes, [], 'no ready after the deadline');

  const missing = fakeTimers();
  const gone = prepare({ timers: missing, link: { discovered: false } });
  await missing.advance(2400);
  const tries = gone.steps.filter(step => step === 'discover').length;
  assert.ok(tries >= 20 && tries <= 26, `${tries} tries, every 100 ms`);
  await missing.advance(200);
  assert.deepEqual(await gone.result, { ok: false, error: 'the service was not found in time' });
});

test('the app waits for the script to say where the service is, and gives up when the session ends', async () => {
  const timers = fakeTimers();
  const files = {};
  const controller = new AbortController();
  const run = prepare({ files, timers, input: { signal: controller.signal } });
  await timers.advance(5000);
  assert.deepEqual(run.steps, []);
  files[STATE] = '/Users/demo/state\nrecent\n';
  await timers.advance(50);
  assert.deepEqual(await run.result, { ok: true });
  assert.deepEqual(run.connected, ['/Users/demo/state']);

  const ended = fakeTimers();
  const stopped = new AbortController();
  const never = prepare({ files: {}, timers: ended, input: { signal: stopped.signal } });
  await ended.advance(1000);
  stopped.abort();
  await ended.advance(50);
  assert.deepEqual(await never.result, { ok: false, error: 'the launch script did not say where the service is' });

  const forever = fakeTimers();
  const limited = prepare({ files: {}, timers: forever });
  await forever.advance(60_000);
  assert.equal((await limited.result).ok, false, 'not forever either');
});

test('once the session has ended, nothing is created for it', async () => {
  const timers = fakeTimers();
  const ended = new AbortController();
  let finishReady = null;
  const run = prepare({ timers, input: { signal: ended.signal }, link: { slow: { ready: () => new Promise((resolve) => { finishReady = resolve; }) } } });
  await timers.advance(10);
  ended.abort();
  finishReady();
  assert.deepEqual(await run.result, { ok: false, error: 'the session ended' });
  assert.equal(run.steps.some(step => step[0] === 'POST' || step[0] === 'PUT'), false);
  assert.deepEqual(run.fs.writes, []);
});

test('a state file that is not a folder and a word is not used', async () => {
  for (const text of ['relative/state\nrecent\n', '\nrecent\n', `/Users/demo/\0x\nrecent\n`, `/${'x'.repeat(5000)}\nrecent\n`, '/Users/demo/state\nmaybe\n',
    '/Users/demo/state\nconstructor\n', '/Users/demo/state\ntoString\n', '/Users/demo/state\n__proto__\n', '/Users/demo/state\nhasOwnProperty\n']) {
    const timers = fakeTimers();
    const run = prepare({ files: { [STATE]: text }, timers });
    await timers.advance(60_000);
    assert.equal((await run.result).ok, false, JSON.stringify(text.slice(0, 30)));
    assert.deepEqual(run.connected, []);
  }
});

// --- Both together ---

test('a first turn with the real script: the service starts, the app creates the session and its text, then OpenCode starts', onPosix, async (t) => {
  const setup = setUp(t, { env: { XDG_STATE_HOME: '/Users/demo/state' } });
  const steps = [];
  // Required: OpenCode can then only start at the app's signal, however slow the computer is.
  const done = runScript('/bin/sh', setup, { mode: 'required', args: ['--session', 'ses_a', '--prompt', 'Task:\nHi'] });
  const prepared = prepareOpencodeLaunch({
    launchFolder: setup.folder, openCodeId: 'ses_a', directory: setup.dir, isNew: true, tools: true, deadlineMs: launch.REQUIRED_DEADLINE_MS,
  }, {
    fs, realpath: fs.realpathSync, timers: { setTimeout, clearTimeout, now: Date.now },
    connect(stateHome) { steps.push(['connect', stateHome, setup.log().length]); return fakeLink(steps); },
  });
  const result = await done;
  assert.deepEqual(await prepared, { ok: true });
  assert.equal(result.code, 0);
  const log = setup.log();
  assert.deepEqual(log.map(entry => (entry.service ? entry.service[0] : 'tui')), ['get', 'start', 'tui']);
  assert.deepEqual(steps[0], ['connect', '/Users/demo/state', 2], 'the app connects once the service has started');
  assert.deepEqual(steps.slice(-2).map(step => step[0]), ['POST', 'PUT']);
  assert.deepEqual(log.at(-1).tui, ['--session', 'ses_a', '--prompt', 'Task:\nHi'], "OpenCode started at the app's signal");
});


test("names checked with another service than the one the script names are checked again", async () => {
  // The app asked the service of its own state folder before the start; the session's shell has another one.
  const run = prepare({ input: { tools: false, model: 'p/m', variant: 'high', isChecked: true, checkedIn: '/Users/demo/other-state', deadlineMs: 9500 } });
  assert.deepEqual(await run.result, { ok: true });
  assert.deepEqual(run.steps, ['connect', 'discover',
    ['choose', { id: 'ses_a', directory: '/Users/demo/app-real', isNew: true, model: 'p/m', variant: 'high' }],
    ['POST', { id: 'ses_a', directory: '/Users/demo/app-real', model: 'p/m', variant: 'high' }]]);
});

test("a resumed session's model is not set once the deadline has passed", async () => {
  const timers = fakeTimers();
  const run = prepare({
    timers, input: { isNew: false, tools: false, model: 'p/m', isChecked: true, checkedIn: '/Users/demo/.local/state', deadlineMs: 9500 },
    link: { slow: { state: () => new Promise((resolve) => { timers.setTimeout(resolve, 10_000); }) } },
  });
  await timers.advance(11_000);
  assert.deepEqual(await run.result, { ok: false, error: 'it was too late to set the model' });
  assert.equal(run.steps.some(step => step[0] === 'model'), false);
  assert.deepEqual(run.fs.writes, []);
});

test('checked again with another service, an effort chosen alone takes its model from that service, not from the first one', async () => {
  // The app's own service gave its folder's model (p/default) before the start; the script names another service.
  const run = prepare({ input: {
    tools: false, model: 'p/default', variant: 'high', asked: { model: undefined, variant: 'high' },
    isChecked: true, checkedIn: '/Users/demo/other-state', deadlineMs: 9500,
  }, link: { chosen: ({ model, variant }) => ({ ok: true, model: model ?? 'q/theirs', variant }) } });
  assert.deepEqual(await run.result, { ok: true });
  assert.deepEqual(run.steps.find(step => step[0] === 'choose')[1], { id: 'ses_a', directory: '/Users/demo/app-real', isNew: true, model: undefined, variant: 'high' });
  assert.deepEqual(run.steps.find(step => step[0] === 'POST')[1], { id: 'ses_a', directory: '/Users/demo/app-real', model: 'q/theirs', variant: 'high' });
});
