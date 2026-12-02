// What Switchboard asks OpenCode's shared service about a session
// (opencode-service.js): it creates a new one, puts or takes away the
// instructions for Switchboard's tools, checks and sets its model and effort,
// tells what it does, stops it with its subagents (design 5c), and sends it the
// line that wakes it for a squad's message (design 8).
//
// The instructions of the MCP connection never reach the model (client-mcp
// report, point 6). An entry of the session's own instructions does, from its
// first request on. It is kept in OpenCode's database, not in a file of the
// user's. A subagent does not get it.
//
// OpenCode accepts any model and effort without a word: an unknown effort
// silently becomes the default, and an unknown model leaves the first prompt
// unsent. So the names are checked against the folder's list of models first.
// The lists of models, of pending permission requests and of forms (questions)
// name the folder, as OpenCode's own client does, and so do the creation and
// the instructions: OpenCode answers those for that folder only. The other
// requests about a session name none: the list of the sessions that run, and a
// session's own route, answer for the whole service.
//
// A session's subagents are found from the sessions that run (OpenCode's active
// list has every session that works or waits for the user), by going up each
// one's parents: OpenCode keeps every subagent ever made, and a session's
// history can hold hundreds of them.

const crypto = require('crypto');

const INSTRUCTIONS_ENTRY = 'switchboard';
const SESSION_ID = /^ses_[0-9A-Za-z]{1,64}$/;
const MESSAGE_ID = /^msg_[0-9A-Za-z]{1,64}$/;

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);

const BAD_MODEL = 'The model must be "provider/model".';
const BAD_EFFORT = 'The effort must be a name.';
const EFFORT_ALONE = 'The effort needs its model, as "provider/model".';
// The design's sentences for a name the folder's list does not have, with at most 20 names of it.
const MAX_NAMES = 20;
const listed = names => (names.length ? names.slice(0, MAX_NAMES).join(', ') : 'none');
// OpenCode lists its own free models (provider `opencode`) first: the names of the provider asked for come first, then
// the user's other providers', then OpenCode's.
const providerOf = name => name.slice(0, name.indexOf('/'));
const OPENCODE_PROVIDER = 'opencode';
function byProvider(names, model) {
  const rank = name => (providerOf(name) === providerOf(model) ? 0 : providerOf(name) === OPENCODE_PROVIDER ? 2 : 1);
  return [...names].sort((a, b) => rank(a) - rank(b));
}
const noModel = (model, names) => `OpenCode has no model named "${model}" for this folder. Available: ${listed(byProvider(names, model))}.`;
const noEffort = (model, effort, names) => `The model "${model}" has no effort named "${effort}". Available: ${listed(names)}.`;

// Right after the service starts, its list of models may not be complete yet.
const MODEL_WAIT_MS = 3000;
const MODEL_RETRY_MS = 250;
// A stop interrupts what runs, waits, and looks again: a subagent that ends can
// wake its session. Two quiet looks in a row after an interrupt confirm it.
const STOP_LOOKS = 8;
const STOP_SETTLE_MS = 500;
const STOP_TIME_LIMIT_MS = 20_000;
const STATE_TIME_LIMIT_MS = 10_000;
// More sessions running at once, or levels of subagents, than OpenCode makes: not a list to trust.
const MAX_RUNNING = 200;
const MAX_DEPTH = 20;
const NOT_CHECKED = 'not checked';

// A message id as OpenCode makes one: 12 hexadecimal digits of the time (its
// milliseconds times 4096, plus a count within the millisecond, the last 48
// bits), then 14 random letters and digits. OpenCode keeps a session's
// messages in the order of their ids: one made now comes after the others.
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
let idTime = 0;
let idCount = 0;
function newMessageId(now = Date.now()) {
  if (now !== idTime) {
    idTime = now;
    idCount = 0;
  }
  idCount += 1;
  const time = ((BigInt(now) * 0x1000n + BigInt(idCount)) % (1n << 48n)).toString(16).padStart(12, '0');
  return `msg_${time}${[...crypto.randomBytes(14)].map(byte => BASE62[byte % 62]).join('')}`;
}

/** What the service did not answer, or not in a form to trust, while the subagents are looked for. */
class Unreadable extends Error {}

/** `{ providerID, id }` from "provider/model", or null. A model's own id may have slashes too. */
function modelOf(name) {
  if (typeof name !== 'string') return null;
  const slash = name.indexOf('/');
  if (slash <= 0 || slash === name.length - 1) return null;
  return { providerID: name.slice(0, slash), id: name.slice(slash + 1) };
}

/** "provider/model" from OpenCode's `{ providerID, id }`, or null. */
function nameOf(model) {
  return isObject(model) && typeof model.providerID === 'string' && typeof model.id === 'string' ? `${model.providerID}/${model.id}` : null;
}

const isGiven = value => value !== undefined && value !== null && value !== '';
const isDone = status => status >= 200 && status < 300;

/**
 *   service   opencode-service.js's
 *   timers    { setTimeout, now }, unless a test says otherwise
 */
function createOpencodeSessions({ service, timers = { setTimeout, clearTimeout, now: Date.now } }) {
  const sleep = ms => new Promise((resolve) => { timers.setTimeout(resolve, ms); });
  /** A wait that ends early when `signal` is aborted, and at once when it already is. */
  const pause = (ms, signal) => new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = timers.setTimeout(done, ms);
    function done() {
      timers.clearTimeout?.(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done);
  });

  /**
   * Create a new session under `id`, in `directory`, with its model and effort
   * (`variant`, which OpenCode keeps in the model) when they are given: one
   * POST, never repeated. OpenCode answers with the session in `data`. Resolves
   * { ok: true } when that is the session asked for, with those values.
   */
  async function create({ id, directory, model, variant, signal }) {
    if (!SESSION_ID.test(String(id))) return { ok: false, error: 'not an OpenCode session id' };
    const body = { id, location: { directory } };
    if (isGiven(model)) {
      body.model = modelOf(model);
      if (!body.model) return { ok: false, error: BAD_MODEL };
    }
    if (isGiven(variant)) {
      if (typeof variant !== 'string') return { ok: false, error: BAD_EFFORT };
      if (!body.model) return { ok: false, error: EFFORT_ALONE };
      body.model.variant = variant;
    }
    const { status, body: answer } = await service.request('POST', '/api/session', { directory, body, signal });
    if (status !== 200) return { ok: false, error: `the service answered ${status} to the creation` };
    const session = answer?.data;
    const isAsked = isObject(session) && session.id === id
      && (!body.model || (session.model?.providerID === body.model.providerID && session.model?.id === body.model.id))
      && (!body.model?.variant || session.model?.variant === body.model.variant);
    return isAsked ? { ok: true } : { ok: false, error: 'the service created another session than the one asked for' };
  }

  /** Put `text` as the session's instructions for the tools, or take them away with null. */
  async function setInstructions(id, directory, text, { signal } = {}) {
    if (!SESSION_ID.test(String(id))) return { ok: false, error: 'not an OpenCode session id' };
    const entry = `/api/experimental/session/${id}/instructions/entries/${INSTRUCTIONS_ENTRY}`;
    const { status } = text === null
      ? await service.request('DELETE', entry, { directory, signal })
      : await service.request('PUT', entry, { directory, body: { value: text }, signal });
    const isDone = (status >= 200 && status < 300) || (text === null && status === 404);
    return isDone ? { ok: true } : { ok: false, error: `the service answered ${status} to the instructions` };
  }

  // --- Model and effort ---

  /** The folder's models, as [{ id: "provider/model", variants: [effort] }], or null when the service does not say. */
  async function models(directory, { signal } = {}) {
    const { status, body } = await service.request('GET', '/api/model', { directory, signal });
    if (status !== 200 || !Array.isArray(body?.data)) return null;
    return body.data
      .filter(model => nameOf(model) && model.enabled !== false)
      .map(model => ({
        id: nameOf(model),
        variants: (Array.isArray(model.variants) ? model.variants : []).map(variant => variant?.id).filter(id => typeof id === 'string'),
      }));
  }

  /** The model a session without one of its own uses in a folder, as "provider/model", or null. */
  async function defaultModel(directory) {
    const { status, body } = await service.request('GET', '/api/model/default', { directory });
    return status === 200 ? nameOf(body?.data) : null;
  }

  /** A session as OpenCode has it, or null. */
  async function sessionInfo(id) {
    if (!SESSION_ID.test(String(id))) return null;
    const { status, body } = await service.request('GET', `/api/session/${id}`);
    return status === 200 && isObject(body?.data) && body.data.id === id ? body.data : null;
  }

  /**
   * The model and effort to set, checked against the folder's list: { ok:
   * true, model, variant }, or { ok: false, error } with `refusal`, the sentence
   * for whoever chose, when a name they gave is wrong. An effort alone is for
   * the session's own model, or the folder's for a new one. The list is asked
   * again for `waitMs` while the model is not in it. Nothing is changed.
   */
  async function choose({ id, directory, isNew, model, variant, waitMs = MODEL_WAIT_MS, signal }) {
    const refused = (error, refusal) => ({ ok: false, error, ...(refusal && { refusal }) });
    if (!isGiven(model) && !isGiven(variant)) return { ok: true, model: undefined, variant: undefined };
    if (isGiven(model) && !modelOf(model)) return refused('not a model name', BAD_MODEL);
    if (isGiven(variant) && typeof variant !== 'string') return refused('not an effort name', BAD_EFFORT);
    const giveUpAt = timers.now() + waitMs;
    let list;
    for (;;) {
      list = await models(directory, { signal });
      const isThere = list && (!isGiven(model) || list.some(listedModel => listedModel.id === model));
      if (isThere || signal?.aborted || timers.now() >= giveUpAt) break;
      await sleep(Math.min(MODEL_RETRY_MS, giveUpAt - timers.now()));
    }
    if (!list) return refused('the service did not list its models');
    let name = isGiven(model) ? model : null;
    if (!name && !isNew) name = nameOf((await sessionInfo(id))?.model);
    if (!name) name = await defaultModel(directory);
    if (!name) return refused('there is no model to set the effort of');
    const found = list.find(listedModel => listedModel.id === name);
    if (!found) return isGiven(model) ? refused('the model is not in the list', noModel(model, list.map(listedModel => listedModel.id))) : refused('its model is not in the list');
    if (isGiven(variant) && !found.variants.includes(variant)) return refused('the effort is not in the list', noEffort(name, variant, found.variants));
    return { ok: true, model: name, variant: isGiven(variant) ? variant : undefined };
  }

  /** Set a session's model and effort with one request, then read them back. OpenCode's route takes no folder. */
  async function setModel(id, _directory, { model, variant } = {}) {
    if (!SESSION_ID.test(String(id))) return { ok: false, error: 'not an OpenCode session id' };
    const wanted = modelOf(model);
    if (!wanted) return { ok: false, error: BAD_MODEL };
    if (isGiven(variant)) {
      if (typeof variant !== 'string') return { ok: false, error: BAD_EFFORT };
      wanted.variant = variant;
    }
    const { status } = await service.request('POST', `/api/session/${id}/model`, { body: { model: wanted } });
    if (!isDone(status)) return { ok: false, error: `the service answered ${status} to the model` };
    const now = (await sessionInfo(id))?.model;
    const isSet = nameOf(now) === model && (!isGiven(variant) || now.variant === variant);
    return isSet ? { ok: true } : { ok: false, error: 'the session does not have the model asked for' };
  }

  // --- What a session does ---

  /** The ids of the sessions that run now, or wait for the user, in the whole service; null when it does not say. */
  async function activeIds(signal) {
    const { status, body } = await service.request('GET', '/api/session/active', { signal });
    return status === 200 && isObject(body?.data) ? new Set(Object.keys(body.data)) : null;
  }

  /**
   * Which sessions are `id`'s own or its subagents', at any level: depthOf(other)
   * is 0 for `id`, its level under `id`, or -1 when it is not under it (no parent
   * left, gone, going round, or under one that `spare` names). It throws
   * Unreadable when a parent cannot be read, or the chain is longer than any.
   * Each parent is asked once: it never changes.
   */
  function familyWalk(id, { spare = () => false, signal, isLate }) {
    const parents = new Map(); // session → its parent, null for a main one, undefined when it is gone
    async function parentOf(sessionId) {
      if (parents.has(sessionId)) return parents.get(sessionId);
      if (isLate()) throw new Unreadable('too late');
      const { status, body } = await service.request('GET', `/api/session/${sessionId}`, { signal });
      let parent;
      if (status === 404) parent = undefined;
      else if (status === 200 && isObject(body?.data) && body.data.id === sessionId) parent = typeof body.data.parentID === 'string' ? body.data.parentID : null;
      else throw new Unreadable(`the service answered ${status} for a session`);
      parents.set(sessionId, parent);
      return parent;
    }
    async function depthOf(other) {
      const seen = new Set();
      let current = other;
      for (let depth = 0; depth <= MAX_DEPTH; depth++) {
        if (current === id) return depth;
        if (typeof current !== 'string' || !SESSION_ID.test(current) || seen.has(current) || spare(current)) return -1;
        seen.add(current);
        current = await parentOf(current);
      }
      throw new Unreadable('a chain longer than any');
    }
    return { depthOf };
  }

  /** What a folder waits for the user with: its pending permission requests or forms, or null. */
  async function pending(path, directory) {
    const { status, body } = await service.request('GET', path, { directory });
    return status === 200 && Array.isArray(body?.data) ? body.data : null;
  }

  const deadlineIn = (ms) => {
    const end = timers.now() + ms;
    return () => timers.now() > end;
  };

  /**
   * What a session does, its subagents included: 'waiting' when one of them
   * waits for a permission or an answer, else 'working' while one runs, else
   * 'idle'. Anything the service does not answer is 'unknown', never idle.
   */
  async function state(id, directory) {
    if (!SESSION_ID.test(String(id))) return 'unknown';
    const isLate = deadlineIn(STATE_TIME_LIMIT_MS);
    const active = await activeIds();
    const permissions = active && active.size <= MAX_RUNNING && await pending('/api/permission/request', directory);
    const forms = permissions && await pending('/api/form', directory);
    if (!forms) return 'unknown';
    const walk = familyWalk(id, { isLate });
    const isOurs = async sessionId => (await walk.depthOf(sessionId)) >= 0;
    try {
      for (const item of [...permissions, ...forms]) if (isObject(item) && await isOurs(item.sessionID)) return 'waiting';
      for (const running of active) if (await isOurs(running)) return 'working';
      return isLate() ? 'unknown' : 'idle';
    } catch (err) {
      if (err instanceof Unreadable) return 'unknown';
      throw err;
    }
  }

  /** How many automations of the session and its subagents are active in the folder's project, or 'not checked'. */
  async function automationsOf(walk, directory, signal) {
    if (!directory || signal?.aborted) return NOT_CHECKED;
    const { status, body } = await service.request('GET', `/api/experimental/automation?directory=${encodeURIComponent(directory)}`, { signal });
    if (status !== 200 || !Array.isArray(body?.data)) return NOT_CHECKED;
    let count = 0;
    try {
      for (const automation of body.data) {
        if (isObject(automation) && automation.status === 'active' && (await walk.depthOf(automation.sessionID)) >= 0) count += 1;
      }
    } catch (err) {
      if (err instanceof Unreadable) return NOT_CHECKED;
      throw err;
    }
    return count;
  }

  /** Of the sessions that run, those of the session's family, the deepest first; null when they cannot be told. */
  async function runningIn(walk, signal) {
    const active = await activeIds(signal);
    if (!active || active.size > MAX_RUNNING) return null;
    const running = [];
    try {
      for (const sessionId of active) {
        const depth = await walk.depthOf(sessionId);
        if (depth >= 0) running.push({ sessionId, depth });
      }
    } catch (err) {
      if (err instanceof Unreadable) return null;
      throw err;
    }
    return running.sort((a, b) => b.depth - a.depth).map(entry => entry.sessionId);
  }

  /**
   * Stop a session and its subagents: interrupt whatever of them runs, the
   * deepest first, and look again until all are idle, a limited number of
   * times. { stopped, automations }: stopped only when that was seen, and the
   * automations they created that are still active, or 'not checked'. Nothing
   * is deleted, and what `spare` names is not stopped (a session Switchboard
   * started, and what runs under it). Once `signal` is aborted, nothing more is
   * asked, and the stop is not confirmed.
   */
  async function stop(id, directory, { spare, signal } = {}) {
    if (!SESSION_ID.test(String(id))) return { stopped: false, automations: NOT_CHECKED };
    const isLimit = deadlineIn(STOP_TIME_LIMIT_MS);
    const isLate = () => !!signal?.aborted || isLimit();
    const walk = familyWalk(id, { spare, signal, isLate });
    let hasInterrupted = false;
    let isReadable = true;
    let quietLooks = 0;
    let stopped = false;
    for (let look = 0; look < STOP_LOOKS && !stopped && !isLate(); look++) {
      const running = await runningIn(walk, signal);
      if (!running || isLate()) {
        isReadable = !!running;
        break;
      }
      if (!running.length) {
        quietLooks += 1;
        stopped = !hasInterrupted || quietLooks >= 2;
      } else {
        quietLooks = 0;
        hasInterrupted = true;
        if (!(await interruptAll(running, signal))) break;
      }
      if (!stopped && look < STOP_LOOKS - 1) await pause(STOP_SETTLE_MS, signal);
    }
    if (isLate()) return { stopped: false, automations: NOT_CHECKED };
    return { stopped, automations: isReadable ? await automationsOf(walk, directory, signal) : NOT_CHECKED };
  }

  /** Interrupt each; a session that is gone is not running. False when one cannot be. */
  async function interruptAll(ids, signal) {
    for (const member of ids) {
      const { status } = await service.request('POST', `/api/session/${member}/interrupt`, { signal });
      if (status !== 200 && status !== 404) return false;
    }
    return true;
  }

  // --- The wake of a squad's message (design 8) ---

  /**
   * Send `text` to the session as a message of the user's, under `messageId`:
   * 'sent' once OpenCode has it, 'failed' when it refused it, 'unknown' when
   * its answer did not come. OpenCode keeps one message per id: the same id
   * may be sent again. Like the other routes of a session, it names no folder.
   */
  async function prompt(id, _directory, text, messageId) {
    if (!SESSION_ID.test(String(id)) || !MESSAGE_ID.test(String(messageId))) return 'failed';
    const { status } = await service.request('POST', `/api/session/${id}/prompt`, { body: { id: messageId, text } });
    if (isDone(status)) return 'sent';
    return status === 0 || status >= 500 ? 'unknown' : 'failed';
  }

  /**
   * Is the message with this id in the session: 'found' in its inbox (not read
   * by the agent yet) or among its messages, 'missing', or 'unknown' when the
   * service does not say. The inbox comes first: a message leaves it for the list.
   */
  async function findPrompt(id, _directory, messageId) {
    if (!SESSION_ID.test(String(id)) || !MESSAGE_ID.test(String(messageId))) return 'unknown';
    const inbox = await service.request('GET', `/api/session/${id}/inbox`);
    const waiting = inbox.status === 200 && Array.isArray(inbox.body?.data) ? inbox.body.data : null;
    if (waiting?.some(item => isObject(item) && item.id === messageId)) return 'found';
    const { status } = await service.request('GET', `/api/session/${id}/message/${messageId}`);
    if (status === 200) return 'found';
    return status === 404 && waiting ? 'missing' : 'unknown';
  }

  return { create, setInstructions, models, choose, setModel, state, stop, prompt, findPrompt };
}

module.exports = { createOpencodeSessions, newMessageId, INSTRUCTIONS_ENTRY, SESSION_ID, NOT_CHECKED };
