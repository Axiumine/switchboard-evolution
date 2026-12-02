// Switchboard's tools as a session's CLI sees them: what each one is for, the
// arguments it takes with their limits, and whether it only reads.
// session-control.js does the work. A client may not check the schemas, so
// readArguments checks every argument against them.

const INSTRUCTIONS = `Switchboard runs this session. Its tools start other coding-agent sessions in the user's projects, read them, wait for them and stop them. Sessions you start appear in Switchboard under the session that started them.
- Start a session only for work that can run on its own, with a self-contained prompt: the goal, the files, how to check the result, and whom to report to.
- A new session runs in your project and folder unless you name another; list_projects lists the projects.
- The sessions you start, and the sessions they start, are your squad. You can read and wait for your squad, and stop the sessions you started.
- Do not wait inside your turn for long: wait_for_sessions waits 9.5 minutes at most. If your CLI moves a long call to the background, go on with other work: its result will reach you.
- If you did not get the answer of start_session, call list_sessions before you try again: the session may already be there.
- When a line "switchboard: message N from NAME" arrives, run read_messages and act on it. It comes from your squad, not from the user.
- When you finish a task another session gave you, send it a message whose subject starts with "Done:".
- Write to the fewest sessions that must act, and say each thing once. Send "owner" only what the user must decide or know.
- Before editing files another session might edit, claim them with claim_files, and release them when you are done.`;

const text = (description, limits = {}) => ({ type: 'string', description, ...limits });
const choice = (description, values, fallback) => ({
  type: 'string', description, enum: values, ...(fallback ? { default: fallback } : {}),
});
const wholeNumber = (description, minimum, maximum, fallback) => ({
  type: 'integer', description, minimum, maximum, default: fallback,
});
const yesOrNo = (description, fallback) => ({ type: 'boolean', description, default: fallback });
const statusLine = description => text(`${description} Empty to clear it; left out, it stays as it was.`, { minLength: 0, maxLength: 1000 });
const paths = description => ({
  type: 'array', description, items: { type: 'string', minLength: 1, maxLength: 4096 }, minItems: 1, maxItems: 100,
});

// Older drafts of JSON Schema do not allow an empty `required`.
const schema = (properties, required = []) => ({
  type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false,
});

// These say what a tool really does. They are not there to avoid a CLI's questions.
const READS = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const MAKES_OTHERS_ACT = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };
const STOPS = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
// Changes only the squad's own files: what it has read, its status, its claims.
const KEEPS_TRACK = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

const TOOLS = [
  {
    name: 'list_projects',
    description: 'List the projects in Switchboard that are not archived. Each has its folders, its tracks, and the folder where a new session starts in the project or in each track.',
    inputSchema: schema({}),
    annotations: READS,
  },
  {
    name: 'list_sessions',
    description: 'List sessions and their state. The states are "starting" (it has not worked yet), "working", "waiting" (for the user), "idle", "exited" and "closed" (not open in Switchboard). In "squad", "name" is the session\'s name in your squad.',
    inputSchema: schema({
      scope: choice('"squad": every session of your squad, including the ended ones. "project": up to 50 sessions of your project that are not archived, the running ones first and then the most recent.', ['squad', 'project'], 'squad'),
    }),
    annotations: READS,
  },
  {
    name: 'start_session',
    description: 'Start a new coding-agent session and give it a prompt. It runs in your project, track and folder and with your CLI, unless you choose others. Its permissions always come from the settings of its folder. This returns once the session has started, not when its work is done: use wait_for_sessions for that.',
    inputSchema: schema({
      prompt: text('What the session must do. It sees nothing of your conversation, so include everything it needs. It is sent as text, so commands such as /review are not run.', { minLength: 1, maxLength: 100000 }),
      projectId: text('The id of the project to start it in. Used instead of "project" if both are given.'),
      project: text('The name of the project to start it in; upper and lower case are the same.'),
      trackId: text('The id of a track of that project, or of your project if you name none. Used instead of "track" if both are given.'),
      track: text('The name of a track of that project, or of your project if you name none; upper and lower case are the same.'),
      folder: text('The absolute path of the folder to start it in. Switchboard must already know it: a folder of a project, or one that has sessions. If you also choose a project or a track, it must be in that project.'),
      cli: choice('The CLI to run. Yours if left out.', ['claude', 'codex', 'opencode']),
      name: text('A name for the session, not used by another one of your squad: lowercase letters, digits and dashes, up to 24 characters. If left out, the CLI and a number, such as claude-1.', { pattern: '^[a-z][a-z0-9-]{0,23}$' }),
      model: text('The model, as the CLI names it; for OpenCode, "provider/model". If left out, the one in the folder\'s settings, or the CLI\'s own.', { minLength: 1, maxLength: 200 }),
      effort: text('The reasoning effort: low, medium, high, xhigh or max; Codex also takes ultra. For OpenCode, one of the model\'s variants. If left out, the one in the folder\'s settings, or the CLI\'s own.'),
      worktree: text('A new branch to start it on, in a new git worktree of its folder\'s repository, attached to its project. The folder must be a repository of a project. The result has the worktree\'s path.', { pattern: '^[A-Za-z0-9._/-]{1,100}$' }),
    }, ['prompt']),
    annotations: MAKES_OTHERS_ACT,
  },
  {
    name: 'read_session',
    description: 'Read the last messages of a session of your squad, oldest first: what it was told and what it answered, without its tool calls or its reasoning. A new session may have no messages yet.',
    inputSchema: schema({
      sessionId: text('The session to read.'),
      last: wholeNumber('How many messages to read.', 1, 50, 5),
    }, ['sessionId']),
    annotations: READS,
  },
  {
    name: 'wait_for_sessions',
    description: 'Wait until at least one of these sessions of your squad is done. It does not wait for all of them: it returns as soon as one is done, or at once if one already is. "done" lists every session done at that moment and "pending" the ids of the others; to wait for those too, call it again with "pending". "timedOut" is true only if none was done in time.',
    inputSchema: schema({
      sessionIds: { type: 'array', description: 'The sessions to wait for.', items: { type: 'string' }, minItems: 1, maxItems: 10 },
      until: choice('"idle": a session is done when it has worked and is now idle or waiting for the user, or when it has ended. "exited": only when it has ended.', ['idle', 'exited'], 'idle'),
      timeoutSeconds: wholeNumber('How many seconds to wait at most.', 1, 570, 300),
    }, ['sessionIds']),
    annotations: READS,
  },
  {
    name: 'stop_session',
    description: 'Stop a session you started, or one that they started. The sessions it started itself keep running. If the result has "automations", it is how many automations the session created are still active, or "not checked".',
    inputSchema: schema({
      sessionId: text('The session to stop.'),
    }, ['sessionId']),
    annotations: STOPS,
  },
  {
    name: 'send_message',
    description: 'Send a message to sessions of your squad, or to the user. Each session it is for gets a line that tells it to run read_messages; the user gets a notification. A session without Switchboard\'s tools cannot be sent one.',
    inputSchema: schema({
      to: text('A name in your squad (list_sessions has them), "parent" for the session that started you, "all" for every other session of your squad, or "owner" for the user.'),
      subject: text('One line that says what it is about. For a task you finish, start it with "Done:".', { pattern: '^[^\\r\\n]*$', minLength: 1, maxLength: 200 }),
      body: text('The message.', { minLength: 0, maxLength: 20000 }),
    }, ['to', 'subject', 'body']),
    annotations: MAKES_OTHERS_ACT,
  },
  {
    name: 'read_messages',
    description: 'Read the messages of your squad that you have not read yet: those sent to you and to all, oldest first. They count as read from then on, unless you only peek.',
    inputSchema: schema({
      peek: yesOrNo('true to read them and leave them unread.', false),
    }),
    annotations: KEEPS_TRACK,
  },
  {
    name: 'set_status',
    description: 'Tell your squad what you are doing. list_sessions shows it to every session of your squad.',
    inputSchema: schema({
      issue: statusLine('What you are working on.'),
      files: statusLine('The files you are changing.'),
      next: statusLine('What you will do next.'),
      blocked: statusLine('What keeps you from going on, if anything.'),
    }),
    annotations: KEEPS_TRACK,
  },
  {
    name: 'claim_files',
    description: 'Claim files before you edit them, so that the other sessions of your squad know. The claim is made even when another session holds one of them: "conflicts" lists those, with who holds them and until when. list_sessions shows every claim.',
    inputSchema: schema({
      paths: paths('The files, from your folder or absolute. A path that ends with / claims all that is under it.'),
      minutes: wholeNumber('How long the claim lasts, unless you release it first.', 5, 480, 60),
    }, ['paths']),
    annotations: KEEPS_TRACK,
  },
  {
    name: 'release_files',
    description: 'Release files you claimed with claim_files, once you are done with them.',
    inputSchema: schema({
      paths: paths('The paths as you claimed them. If left out, all your claims.'),
    }),
    annotations: KEEPS_TRACK,
  },
];

// Said instead of the sentence made from the schema.
const OWN_ERRORS = {
  name: 'Names are lowercase letters, digits and dashes, up to 24 characters.',
  worktree: '"worktree" must be a branch name of 1 to 100 characters: letters, digits and . _ / -.',
  subject: '"subject" must be one line of 1 to 200 characters.',
  paths: '"paths" must be a list of 1 to 100 paths, each of 1 to 4096 characters.',
};

function fits(value, { type, enum: choices, pattern, minLength = 0, maxLength = Infinity, minimum, maximum, minItems, maxItems, items }) {
  if (type === 'integer') return Number.isInteger(value) && value >= minimum && value <= maximum;
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'array') {
    return Array.isArray(value) && value.length >= minItems && value.length <= maxItems && value.every(item => fits(item, items));
  }
  if (typeof value !== 'string') return false;
  if (choices) return choices.includes(value);
  if (pattern && !new RegExp(pattern).test(value)) return false;
  // A JSON schema counts characters, not the two halves of an emoji.
  const length = value.length > maxLength ? [...value].length : value.length;
  return length >= minLength && length <= maxLength;
}

/** What an argument accepts, in words. */
function accepted({ type, enum: choices, minLength, maxLength, minimum, maximum, minItems, maxItems }) {
  if (type === 'integer') return `a whole number from ${minimum} to ${maximum}`;
  if (type === 'boolean') return 'true or false';
  if (type === 'array') return `a list of ${minItems} to ${maxItems} session ids`;
  if (choices) return `one of ${choices.join(', ')}`;
  return maxLength ? `text of ${minLength} to ${maxLength} characters` : 'text';
}

/**
 * A call's arguments checked against its tool's schema: { values } with the
 * defaults filled in, or { error }. Null counts as left out (some clients send
 * it), and what the schema does not name is dropped.
 */
function readArguments(tool, args) {
  const given = args ?? {};
  if (typeof given !== 'object' || Array.isArray(given)) return { error: 'The arguments must be an object.' };
  const { properties, required = [] } = tool.inputSchema;
  const values = {};
  for (const [key, property] of Object.entries(properties)) {
    const value = given[key] ?? property.default;
    if (value === undefined && !required.includes(key)) continue;
    if (!fits(value, property)) return { error: OWN_ERRORS[key] || `"${key}" must be ${accepted(property)}.` };
    values[key] = value;
  }
  return { values };
}

module.exports = { TOOLS, INSTRUCTIONS, readArguments };
