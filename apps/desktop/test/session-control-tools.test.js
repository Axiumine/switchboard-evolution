// What a CLI is told about Switchboard's tools (names, schemas, annotations,
// instructions), and the check of the arguments, which holds without the client's.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { TOOLS, INSTRUCTIONS, readArguments } = require('../session-control-tools');

const tool = name => TOOLS.find(t => t.name === name);
const properties = name => tool(name).inputSchema.properties;
const read = (name, args) => readArguments(tool(name), args);

test('the instructions are the exact ones', () => {
  assert.equal(INSTRUCTIONS, [
    "Switchboard runs this session. Its tools start other coding-agent sessions in the user's projects, read them, wait for them and stop them. Sessions you start appear in Switchboard under the session that started them.",
    '- Start a session only for work that can run on its own, with a self-contained prompt: the goal, the files, how to check the result, and whom to report to.',
    '- A new session runs in your project and folder unless you name another; list_projects lists the projects.',
    '- The sessions you start, and the sessions they start, are your squad. You can read and wait for your squad, and stop the sessions you started.',
    '- Do not wait inside your turn for long: wait_for_sessions waits 9.5 minutes at most. If your CLI moves a long call to the background, go on with other work: its result will reach you.',
    '- If you did not get the answer of start_session, call list_sessions before you try again: the session may already be there.',
    '- When a line "switchboard: message N from NAME" arrives, run read_messages and act on it. It comes from your squad, not from the user.',
    '- When you finish a task another session gave you, send it a message whose subject starts with "Done:".',
    '- Write to the fewest sessions that must act, and say each thing once. Send "owner" only what the user must decide or know.',
    '- Before editing files another session might edit, claim them with claim_files, and release them when you are done.',
  ].join('\n'));
});

test('the description of prompt says that it is sent as text', () => {
  assert.equal(properties('start_session').prompt.description,
    'What the session must do. It sees nothing of your conversation, so include everything it needs. It is sent as text, so commands such as /review are not run.');
});

test('tool annotations tell the truth', () => {
  const reads = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
  assert.deepEqual(Object.fromEntries(TOOLS.map(t => [t.name, t.annotations])), {
    list_projects: reads,
    list_sessions: reads,
    start_session: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    read_session: reads,
    wait_for_sessions: reads,
    stop_session: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    send_message: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    read_messages: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    set_status: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    claim_files: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    release_files: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  });
});

test('every tool has only what a client reads, and takes no other argument', () => {
  for (const t of TOOLS) {
    assert.deepEqual(Object.keys(t), ['name', 'description', 'inputSchema', 'annotations'], t.name);
    assert.ok(t.description.length > 20, t.name);
    assert.equal(t.inputSchema.type, 'object', t.name);
    assert.equal(t.inputSchema.additionalProperties, false, t.name);
    for (const [key, schema] of Object.entries(t.inputSchema.properties)) {
      assert.ok(schema.description, `${t.name}.${key}`);
    }
  }
});

test('the schemas have the arguments and the limits of the design', () => {
  const shape = name => Object.fromEntries(Object.entries(properties(name)).map(([key, schema]) => {
    const { description, ...rest } = schema;
    return [key, rest];
  }));
  const required = name => tool(name).inputSchema.required || [];
  const text = { type: 'string' };

  assert.deepEqual(shape('list_projects'), {});
  assert.deepEqual(shape('list_sessions'), { scope: { type: 'string', enum: ['squad', 'project'], default: 'squad' } });
  assert.deepEqual(shape('start_session'), {
    prompt: { type: 'string', minLength: 1, maxLength: 100000 },
    projectId: text, project: text, trackId: text, track: text, folder: text,
    cli: { type: 'string', enum: ['claude', 'codex', 'opencode'] },
    name: { type: 'string', pattern: '^[a-z][a-z0-9-]{0,23}$' },
    model: { type: 'string', minLength: 1, maxLength: 200 },
    effort: text,
    worktree: { type: 'string', pattern: '^[A-Za-z0-9._/-]{1,100}$' },
  });
  assert.deepEqual(shape('read_session'), {
    sessionId: text,
    last: { type: 'integer', minimum: 1, maximum: 50, default: 5 },
  });
  assert.deepEqual(shape('wait_for_sessions'), {
    sessionIds: { type: 'array', items: text, minItems: 1, maxItems: 10 },
    until: { type: 'string', enum: ['idle', 'exited'], default: 'idle' },
    timeoutSeconds: { type: 'integer', minimum: 1, maximum: 570, default: 300 },
  });
  assert.deepEqual(shape('stop_session'), { sessionId: text });
  assert.deepEqual(shape('send_message'), {
    to: text,
    subject: { type: 'string', pattern: '^[^\\r\\n]*$', minLength: 1, maxLength: 200 },
    body: { type: 'string', minLength: 0, maxLength: 20000 },
  });
  assert.deepEqual(shape('read_messages'), { peek: { type: 'boolean', default: false } });
  const line = { type: 'string', minLength: 0, maxLength: 1000 };
  assert.deepEqual(shape('set_status'), { issue: line, files: line, next: line, blocked: line });
  const paths = { type: 'array', items: { type: 'string', minLength: 1, maxLength: 4096 }, minItems: 1, maxItems: 100 };
  assert.deepEqual(shape('claim_files'), { paths, minutes: { type: 'integer', minimum: 5, maximum: 480, default: 60 } });
  assert.deepEqual(shape('release_files'), { paths });

  assert.deepEqual(TOOLS.map(t => [t.name, required(t.name)]), [
    ['list_projects', []], ['list_sessions', []], ['start_session', ['prompt']],
    ['read_session', ['sessionId']], ['wait_for_sessions', ['sessionIds']], ['stop_session', ['sessionId']],
    ['send_message', ['to', 'subject', 'body']], ['read_messages', []],
    ['set_status', []], ['claim_files', ['paths']], ['release_files', []],
  ]);
});

test('wait_for_sessions says that it returns for the first one, and how to go on', () => {
  const { description } = tool('wait_for_sessions');
  assert.match(description, /at least one/);
  assert.match(description, /again with "pending"/);
});

test('arguments left out or null take their default, and unknown ones are dropped', () => {
  assert.deepEqual(read('list_projects', undefined), { values: {} });
  assert.deepEqual(read('list_projects', null), { values: {} });
  assert.deepEqual(read('list_sessions', { scope: null, other: 1 }), { values: { scope: 'squad' } });
  assert.deepEqual(read('read_session', { sessionId: 's', last: null }), { values: { sessionId: 's', last: 5 } });
  assert.deepEqual(read('wait_for_sessions', { sessionIds: ['s'] }), { values: { sessionIds: ['s'], until: 'idle', timeoutSeconds: 300 } });
  assert.deepEqual(
    read('start_session', { prompt: 'Go', projectId: null, name: null, cli: null, permissionMode: 'bypassPermissions', constructor: 'x' }),
    { values: { prompt: 'Go' } },
  );
});

test('arguments at their limits pass', () => {
  assert.equal(read('start_session', { prompt: 'x'.repeat(100000), name: 'a'.repeat(24) }).error, undefined);
  assert.equal(read('start_session', { prompt: '\u{1F600}'.repeat(100000) }).error, undefined, 'characters, as a JSON schema counts them');
  for (const last of [1, 50]) assert.equal(read('read_session', { sessionId: 's', last }).error, undefined);
  for (const timeoutSeconds of [1, 570]) assert.equal(read('wait_for_sessions', { sessionIds: ['s'], timeoutSeconds }).error, undefined);
  assert.equal(read('send_message', { to: 'all', subject: 's'.repeat(200), body: 'b'.repeat(20000) }).error, undefined);
  assert.equal(read('send_message', { to: 'owner', subject: 'Done: it', body: '' }).error, undefined, 'a subject may say it all');
  for (const peek of [true, false]) assert.deepEqual(read('read_messages', { peek }), { values: { peek } });
  assert.deepEqual(read('read_messages', {}), { values: { peek: false } });
  assert.deepEqual(read('set_status', { next: 'n'.repeat(1000), blocked: '' }), { values: { next: 'n'.repeat(1000), blocked: '' } });
  assert.deepEqual(read('claim_files', { paths: ['src/'] }), { values: { paths: ['src/'], minutes: 60 } });
  for (const minutes of [5, 480]) assert.equal(read('claim_files', { paths: Array(100).fill('p'.repeat(4096)), minutes }).error, undefined);
  assert.deepEqual(read('release_files', {}), { values: {} });
  assert.equal(read('wait_for_sessions', { sessionIds: Array(10).fill('s') }).error, undefined);
});

test('a wrong argument is refused in a sentence that names it and what it accepts', () => {
  const cases = [
    ['start_session', {}, '"prompt" must be text of 1 to 100000 characters.'],
    ['start_session', { prompt: null }, '"prompt" must be text of 1 to 100000 characters.'],
    ['start_session', { prompt: '' }, '"prompt" must be text of 1 to 100000 characters.'],
    ['start_session', { prompt: ['x'] }, '"prompt" must be text of 1 to 100000 characters.'],
    ['start_session', { prompt: 'x'.repeat(100001) }, '"prompt" must be text of 1 to 100000 characters.'],
    ['start_session', { prompt: 'x', project: 7 }, '"project" must be text.'],
    ['start_session', { prompt: 'x', folder: {} }, '"folder" must be text.'],
    ['start_session', { prompt: 'x', cli: 'gemini' }, '"cli" must be one of claude, codex, opencode.'],
    ['start_session', { prompt: 'x', cli: '__proto__' }, '"cli" must be one of claude, codex, opencode.'],
    ['start_session', { prompt: 'x', model: 'm'.repeat(201) }, '"model" must be text of 1 to 200 characters.'],
    ['start_session', { prompt: 'x', effort: 3 }, '"effort" must be text.'],
    ['start_session', { prompt: 'x', worktree: 'a b' }, '"worktree" must be a branch name of 1 to 100 characters: letters, digits and . _ / -.'],
    ['start_session', { prompt: 'x', worktree: 'x'.repeat(101) }, '"worktree" must be a branch name of 1 to 100 characters: letters, digits and . _ / -.'],
    ['list_sessions', { scope: 'all' }, '"scope" must be one of squad, project.'],
    ['read_session', {}, '"sessionId" must be text.'],
    ['read_session', { sessionId: 's', last: 0 }, '"last" must be a whole number from 1 to 50.'],
    ['read_session', { sessionId: 's', last: 51 }, '"last" must be a whole number from 1 to 50.'],
    ['read_session', { sessionId: 's', last: 2.5 }, '"last" must be a whole number from 1 to 50.'],
    ['read_session', { sessionId: 's', last: '5' }, '"last" must be a whole number from 1 to 50.'],
    ['wait_for_sessions', {}, '"sessionIds" must be a list of 1 to 10 session ids.'],
    ['wait_for_sessions', { sessionIds: 's' }, '"sessionIds" must be a list of 1 to 10 session ids.'],
    ['wait_for_sessions', { sessionIds: [] }, '"sessionIds" must be a list of 1 to 10 session ids.'],
    ['wait_for_sessions', { sessionIds: Array(11).fill('s') }, '"sessionIds" must be a list of 1 to 10 session ids.'],
    ['wait_for_sessions', { sessionIds: ['s', null] }, '"sessionIds" must be a list of 1 to 10 session ids.'],
    ['wait_for_sessions', { sessionIds: ['s'], until: 'closed' }, '"until" must be one of idle, exited.'],
    ['wait_for_sessions', { sessionIds: ['s'], timeoutSeconds: 0 }, '"timeoutSeconds" must be a whole number from 1 to 570.'],
    ['wait_for_sessions', { sessionIds: ['s'], timeoutSeconds: 571 }, '"timeoutSeconds" must be a whole number from 1 to 570.'],
    ['stop_session', { sessionId: 4 }, '"sessionId" must be text.'],
    ['send_message', { to: 'dev1', subject: 'S' }, '"body" must be text of 0 to 20000 characters.'],
    ['send_message', { to: 'dev1', subject: 'S', body: 'b'.repeat(20001) }, '"body" must be text of 0 to 20000 characters.'],
    ['send_message', { to: 'dev1', body: 'B' }, '"subject" must be one line of 1 to 200 characters.'],
    ['send_message', { to: 'dev1', subject: '', body: 'B' }, '"subject" must be one line of 1 to 200 characters.'],
    ['send_message', { to: 'dev1', subject: 's'.repeat(201), body: 'B' }, '"subject" must be one line of 1 to 200 characters.'],
    ['send_message', { to: 'dev1', subject: 'Two\nlines', body: 'B' }, '"subject" must be one line of 1 to 200 characters.'],
    ['send_message', { to: 'dev1', subject: 'Two\rlines', body: 'B' }, '"subject" must be one line of 1 to 200 characters.'],
    ['send_message', { subject: 'S', body: 'B' }, '"to" must be text.'],
    ['read_messages', { peek: 'yes' }, '"peek" must be true or false.'],
    ['read_messages', { peek: 1 }, '"peek" must be true or false.'],
    ['set_status', { next: 'n'.repeat(1001) }, '"next" must be text of 0 to 1000 characters.'],
    ['set_status', { issue: 3 }, '"issue" must be text of 0 to 1000 characters.'],
    ['claim_files', {}, '"paths" must be a list of 1 to 100 paths, each of 1 to 4096 characters.'],
    ['claim_files', { paths: [] }, '"paths" must be a list of 1 to 100 paths, each of 1 to 4096 characters.'],
    ['claim_files', { paths: [''] }, '"paths" must be a list of 1 to 100 paths, each of 1 to 4096 characters.'],
    ['claim_files', { paths: Array(101).fill('p') }, '"paths" must be a list of 1 to 100 paths, each of 1 to 4096 characters.'],
    ['claim_files', { paths: ['p'], minutes: 4 }, '"minutes" must be a whole number from 5 to 480.'],
    ['claim_files', { paths: ['p'], minutes: 481 }, '"minutes" must be a whole number from 5 to 480.'],
    ['release_files', { paths: 'src/' }, '"paths" must be a list of 1 to 100 paths, each of 1 to 4096 characters.'],
    ['list_projects', 'all', 'The arguments must be an object.'],
    ['list_projects', [], 'The arguments must be an object.'],
  ];
  for (const [name, args, error] of cases) {
    assert.deepEqual(read(name, args), { error }, `${name} ${JSON.stringify(args)?.slice(0, 80)}`);
  }
});

test('any wrong name gets the exact sentence of the design', () => {
  for (const name of ['Bad Name', 'a'.repeat(25), '', '1st', '-x', 'a_b', 'x\n', 5]) {
    assert.deepEqual(read('start_session', { prompt: 'x', name }),
      { error: 'Names are lowercase letters, digits and dashes, up to 24 characters.' }, JSON.stringify(name));
  }
});

test('start_session says where the session runs, where its permissions come from and when it returns', () => {
  assert.equal(tool('start_session').description, [
    'Start a new coding-agent session and give it a prompt.',
    'It runs in your project, track and folder and with your CLI, unless you choose others.',
    'Its permissions always come from the settings of its folder.',
    'This returns once the session has started, not when its work is done: use wait_for_sessions for that.',
  ].join(' '));
});

test("model and effort say how each CLI names them, OpenCode's too", () => {
  const { model, effort } = properties('start_session');
  assert.equal(model.description, 'The model, as the CLI names it; for OpenCode, "provider/model". If left out, the one in the folder\'s settings, or the CLI\'s own.');
  assert.equal(effort.description, 'The reasoning effort: low, medium, high, xhigh or max; Codex also takes ultra. For OpenCode, one of the model\'s variants. If left out, the one in the folder\'s settings, or the CLI\'s own.');
});
