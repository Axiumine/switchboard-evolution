// What Switchboard asks OpenCode's shared service about a session
// (opencode-service.js): it creates a new one, and puts or takes away the
// instructions for Switchboard's tools. Tasks 8 and 15 add the rest.
//
// The instructions of the MCP connection never reach the model (client-mcp
// report, point 6). An entry of the session's own instructions does, from its
// first request on. It is kept in OpenCode's database, not in a file of the
// user's. A subagent does not get it.

const INSTRUCTIONS_ENTRY = 'switchboard';
const SESSION_ID = /^ses_[0-9A-Za-z]{1,64}$/;

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);

/** `{ providerID, id }` from "provider/model": a model's own id may have slashes too. */
function modelOf(name) {
  const slash = name.indexOf('/');
  return { providerID: name.slice(0, slash), id: name.slice(slash + 1) };
}

function createOpencodeSessions({ service }) {
  /**
   * Create a new session under `id`, in `directory`, with its model and effort
   * (`variant`) when they are given: one POST, never repeated. Resolves
   * { ok: true } when the answer is that session, with those values.
   */
  async function create({ id, directory, model, variant, signal }) {
    if (!SESSION_ID.test(String(id))) return { ok: false, error: 'not an OpenCode session id' };
    const body = { id, location: { directory } };
    if (model) body.model = modelOf(model);
    if (variant) body.variant = variant;
    const { status, body: answer } = await service.request('POST', '/api/session', { directory, body, signal });
    if (status !== 200) return { ok: false, error: `the service answered ${status} to the creation` };
    const isAsked = isObject(answer) && answer.id === id
      && (!body.model || (answer.model?.providerID === body.model.providerID && answer.model?.id === body.model.id))
      && (!variant || answer.variant === variant);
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

  return { create, setInstructions };
}

module.exports = { createOpencodeSessions, INSTRUCTIONS_ENTRY, SESSION_ID };
