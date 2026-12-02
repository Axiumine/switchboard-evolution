// What Switchboard asks OpenCode's shared service about a session
// (opencode-service.js): it creates a new one, puts or takes away the
// instructions for Switchboard's tools, checks and sets its model and effort,
// tells what it does, and stops it with its subagents (design 5c).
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
// the instructions. The other requests about a session name none: OpenCode
// knows where the session is.

const INSTRUCTIONS_ENTRY = 'switchboard';
const SESSION_ID = /^ses_[0-9A-Za-z]{1,64}$/;

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);

const BAD_MODEL = 'The model must be "provider/model".';
const BAD_EFFORT = 'The effort must be a name.';
const EFFORT_ALONE = 'The effort needs its model, as "provider/model".';
// The design's sentences for a name the folder's list does not have, with at most 20 names of it.
const MAX_NAMES = 20;
const listed = names => (names.length ? names.slice(0, MAX_NAMES).join(', ') : 'none');
const noModel = (model, names) => `OpenCode has no model named "${model}" for this folder. Available: ${listed(names)}.`;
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
// A session's subagents, at any level: more than this is not a list to trust.
const MAX_FAMILY = 200;
const MAX_PAGES = 20;
const NOT_CHECKED = 'not checked';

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
function createOpencodeSessions({ service, timers = { setTimeout, now: Date.now } }) {
  const sleep = ms => new Promise((resolve) => { timers.setTimeout(resolve, ms); });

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

  /** The ids of the sessions whose agent runs now, or null. */
  async function activeIds() {
    const { status, body } = await service.request('GET', '/api/session/active');
    return status === 200 && isObject(body?.data) ? new Set(Object.keys(body.data)) : null;
  }

  /** A session's own subagents, page by page, or null when they cannot all be read. */
  async function childrenOf(parent, isLate) {
    const children = [];
    const cursors = new Set();
    let path = `/api/session?parentID=${encodeURIComponent(parent)}`;
    for (let page = 0; page < MAX_PAGES; page++) {
      if (isLate()) return null;
      const { status, body } = await service.request('GET', path);
      if (status !== 200 || !Array.isArray(body?.data)) return null;
      // Only what says it is this session's: a list that ignored its filter must not reach others.
      for (const child of body.data) if (isObject(child) && child.parentID === parent && SESSION_ID.test(String(child.id))) children.push(child.id);
      const next = body.cursor?.next;
      if (typeof next !== 'string' || !next) return children;
      if (cursors.has(next)) return null;
      cursors.add(next);
      path = `/api/session?cursor=${encodeURIComponent(next)}`;
    }
    return null;
  }

  /**
   * The session and its subagents at every level, parents before their
   * children, each once even if their links go round, or null. What `spare`
   * says to leave is left with everything under it.
   */
  async function familyOf(id, { spare = () => false, isLate }) {
    const family = [id];
    for (let i = 0; i < family.length; i++) {
      const children = await childrenOf(family[i], isLate);
      if (!children) return null;
      for (const child of children) {
        if (family.includes(child) || spare(child)) continue;
        family.push(child);
        if (family.length > MAX_FAMILY) return null;
      }
    }
    return family;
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
    const family = await familyOf(id, { isLate });
    const active = family && await activeIds();
    const permissions = active && await pending('/api/permission/request', directory);
    const forms = permissions && await pending('/api/form', directory);
    if (!forms || isLate()) return 'unknown';
    const isOurs = item => isObject(item) && family.includes(item.sessionID);
    if (permissions.some(isOurs) || forms.some(isOurs)) return 'waiting';
    return family.some(member => active.has(member)) ? 'working' : 'idle';
  }

  /** How many automations of these sessions are active in the folder's project, or 'not checked'. */
  async function automationsOf(family, directory) {
    const { status, body } = await service.request('GET', `/api/experimental/automation?directory=${encodeURIComponent(directory)}`);
    if (status !== 200 || !Array.isArray(body?.data)) return NOT_CHECKED;
    return body.data.filter(automation => isObject(automation) && automation.status === 'active' && family.includes(automation.sessionID)).length;
  }

  /**
   * Stop a session and its subagents: interrupt whatever of them runs, the
   * deepest first, and look again until all are idle, a limited number of
   * times. { stopped, automations }: stopped only when that was seen, and the
   * automations they created that are still active, or 'not checked'. Nothing
   * is deleted, and what `spare` names is not stopped (a session Switchboard
   * started, and what runs under it).
   */
  async function stop(id, directory, { spare } = {}) {
    if (!SESSION_ID.test(String(id))) return { stopped: false, automations: NOT_CHECKED };
    const isLate = deadlineIn(STOP_TIME_LIMIT_MS);
    let family = [id];
    let hasInterrupted = false;
    let quietLooks = 0;
    let stopped = false;
    for (let look = 0; look < STOP_LOOKS && !stopped; look++) {
      const found = await familyOf(id, { spare, isLate });
      const active = found && await activeIds();
      if (!active || isLate()) break;
      family = found;
      const running = family.filter(member => active.has(member));
      if (!running.length) {
        quietLooks += 1;
        stopped = !hasInterrupted || quietLooks >= 2;
      } else {
        quietLooks = 0;
        hasInterrupted = true;
        if (!(await interruptAll(running.reverse()))) break;
      }
      if (!stopped && look < STOP_LOOKS - 1) await sleep(STOP_SETTLE_MS);
    }
    return { stopped, automations: await automationsOf(family, directory) };
  }

  /** Interrupt each; a session that is gone is not running. False when one cannot be. */
  async function interruptAll(ids) {
    for (const member of ids) {
      const { status } = await service.request('POST', `/api/session/${member}/interrupt`);
      if (status !== 200 && status !== 404) return false;
    }
    return true;
  }

  return { create, setInstructions, models, choose, setModel, state, stop };
}

module.exports = { createOpencodeSessions, INSTRUCTIONS_ENTRY, SESSION_ID, NOT_CHECKED };
