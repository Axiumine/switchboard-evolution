const fs = require('node:fs');
const { DEFAULT_RULES, parseRules, forbiddenBy } = require('./agent-forbid');

function deny(reason) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: reason,
  } }));
}

function main() {
  let event;
  try {
    event = JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch {
    return;
  }
  if (event?.tool_name !== 'Bash' || typeof event.tool_input?.command !== 'string') return;
  let parsed;
  try {
    const text = process.argv[2] ? fs.readFileSync(process.argv[2], 'utf8') : DEFAULT_RULES;
    parsed = parseRules(text);
  } catch {
    deny('Switchboard could not load the command rules for this session.');
    return;
  }
  const rule = forbiddenBy(event.tool_input.command, parsed);
  if (rule) deny('Switchboard holds this command in sessions started by sessions: ' + rule);
}

main();
