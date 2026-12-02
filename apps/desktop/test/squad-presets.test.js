// Ready-made squads in the window (design 12): the presets of
// public/squad-presets.js, the texts of their roles word for word, the plan
// main.js starts, and the fields of the "New squad" dialog
// (public/squad-dialog.js), which runs in a vm with the renderer's helpers.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { SQUAD_PRESETS, squadLaunchPlan } = require('../public/squad-presets');

const read = name => fs.readFileSync(path.join(__dirname, '../public', name), 'utf8');
// Arrays built inside a vm context have that context's prototypes.
const plain = value => JSON.parse(JSON.stringify(value));

const LEAD = [
  'You lead a squad of coding-agent sessions in Switchboard. Goal: {goal}',
  'Squad: {roster}.',
  'Split the goal into tasks and give each developer one task with send_message (subject "Task: ..."), naming the files it may edit. Answer every message in the same turn. Ask the reviewer to review each finished task (subject "Review: ..."). When the goal is met, send "owner" a message whose subject starts with "Done:".',
].join('\n');
const DEV = [
  'You are {name}, a developer in a squad of coding-agent sessions in Switchboard. Goal of the squad: {goal}',
  'Squad: {roster}. Your lead is "lead".',
  'Read the repository\'s instructions, then end your turn. When a message line arrives, run read_messages and do what it asks. Claim the files you edit with claim_files before editing them. When a task is done, send the lead a message whose subject starts with "Done:", saying what changed and how you checked it, then end your turn.',
].join('\n');
const REVIEWER = [
  'You are {name}, the reviewer in a squad of coding-agent sessions in Switchboard. Goal of the squad: {goal}',
  'Squad: {roster}. Your lead is "lead".',
  'Read the repository\'s instructions, then end your turn. When a message line arrives, run read_messages. Review what each "Review:" message names, and answer its sender with send_message (subject starting with "Review:"): each finding with file and line, or "no findings". You do not edit files.',
].join('\n');

const filled = (text, values) => text.replace(/\{(\w+)\}/g, (_match, key) => values[key]);

test('pair: the lead first, on Claude, then the reviewer, on Codex; both prompts have the goal and the squad', () => {
  const plan = squadLaunchPlan('pair', 'Fix the parser');
  assert.deepEqual(plan.map(({ name, role, runtime }) => [name, role, runtime]), [['lead', 'lead', 'claude'], ['reviewer', 'reviewer', 'codex']]);
  for (const { initialPrompt } of plan) {
    assert.ok(initialPrompt.includes('Fix the parser'));
    assert.ok(initialPrompt.includes('lead (claude), reviewer (codex)'));
  }
});

test('the presets are the design\'s', () => {
  const shape = Object.fromEntries(Object.entries(SQUAD_PRESETS)
    .map(([id, members]) => [id, members.map(({ name, role, cli }) => `${name} ${role} ${cli}`)]));
  assert.deepEqual(shape, {
    pair: ['lead lead claude', 'reviewer reviewer codex'],
    trio: ['lead lead claude', 'dev1 dev codex', 'reviewer reviewer claude'],
    star: ['lead lead claude', 'dev1 dev claude', 'dev2 dev codex', 'reviewer reviewer codex'],
  });
});

test('each prompt is its role\'s text of the design, word for word, with the goal, the squad and its name', () => {
  const roster = 'lead (claude), dev1 (claude), dev2 (codex), reviewer (codex)';
  assert.deepEqual(squadLaunchPlan('star', 'Fix the parser').map(member => member.initialPrompt), [
    filled(LEAD, { goal: 'Fix the parser', roster }),
    filled(DEV, { name: 'dev1', goal: 'Fix the parser', roster }),
    filled(DEV, { name: 'dev2', goal: 'Fix the parser', roster }),
    filled(REVIEWER, { name: 'reviewer', goal: 'Fix the parser', roster }),
  ]);
  // The design's example of a roster.
  assert.ok(squadLaunchPlan('trio', 'x')[0].initialPrompt.includes('Squad: lead (claude), dev1 (codex), reviewer (claude).'));
});

test('a CLI chosen for a member changes its runtime, and the squad every prompt names', () => {
  for (const cli of ['claude', 'opencode']) {
    const plan = squadLaunchPlan('pair', 'Fix the parser', { reviewer: cli });
    assert.deepEqual(plan.map(member => member.runtime), ['claude', cli], cli);
    for (const { initialPrompt } of plan) assert.ok(initialPrompt.includes(`Squad: lead (claude), reviewer (${cli}).`), cli);
  }
  const star = squadLaunchPlan('star', 'x', { lead: 'opencode', dev2: 'claude', nobody: 'codex', reviewer: null });
  assert.deepEqual(star.map(member => [member.name, member.runtime]),
    [['lead', 'opencode'], ['dev1', 'claude'], ['dev2', 'claude'], ['reviewer', 'codex']], 'a name not in the squad, or no CLI, changes nothing');
});

test('the goal goes in as it is written, also what looks like a placeholder', () => {
  const goal = 'Rename {name} to {roster}: $& and $1';
  const [lead, dev] = squadLaunchPlan('trio', `  ${goal}\n`);
  assert.ok(lead.initialPrompt.startsWith(`You lead a squad of coding-agent sessions in Switchboard. Goal: ${goal}\nSquad: lead (claude),`));
  assert.ok(dev.initialPrompt.startsWith(`You are dev1, a developer in a squad of coding-agent sessions in Switchboard. Goal of the squad: ${goal}\n`));
});

test('an unknown preset, a goal that is blank, or a CLI that is not one of the three is an error', () => {
  for (const preset of ['crowd', '__proto__', 'toString', undefined]) {
    assert.throws(() => squadLaunchPlan(preset, 'x'), { message: `There is no squad preset named "${preset}".` }, String(preset));
  }
  for (const goal of ['', ' \n ', undefined, 7]) {
    assert.throws(() => squadLaunchPlan('pair', goal), { message: 'Write the goal of the squad.' }, JSON.stringify(goal));
  }
  for (const cli of ['gemini', 'terminal', '__proto__', 3]) {
    assert.throws(() => squadLaunchPlan('pair', 'x', { reviewer: cli }), { message: `"${cli}" is not a CLI a squad can use.` }, String(cli));
  }
});

// --- The dialog ---

/** squad-dialog.js over the presets, with the renderer's helpers it uses. */
function loadDialog() {
  const context = vm.createContext({
    ...require('../public/squad-presets'),
    LAUNCH_CLIS: ['claude', 'codex', 'opencode'],
    harnessLabel: id => ({ claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' })[id],
    // As utils.js's: what textContent gives as HTML.
    escapeHtml: text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
  });
  const utils = read('utils.js');
  vm.runInContext(utils.slice(utils.indexOf('function escapeAttr('), utils.indexOf('\n}\n', utils.indexOf('function escapeAttr(')) + 3), context);
  vm.runInContext(read('squad-dialog.js'), context);
  return context;
}

const PROJECT = {
  id: 'p1', name: 'App <demo>',
  tracks: [{ id: 't1', name: 'Web', status: 'active' }, { id: 't2', name: 'Old', status: 'done' }, { id: 't3', name: 'Api', status: 'active' }],
};

test('the dialog is "New squad", with Preset, Goal, Track, a CLI for each member, and Start squad', () => {
  const html = loadDialog().squadDialogHtml(PROJECT);
  assert.match(html, /<h3>New squad — App &lt;demo&gt;<\/h3>/);
  for (const label of ['Preset', 'Goal', 'Track', 'CLI']) assert.match(html, new RegExp(`<span class="settings-label">${label}</span>`), label);
  assert.match(html, />Start squad<\/button>/);
  const options = id => [...html.slice(html.indexOf(`id="${id}"`)).split('</select>')[0].matchAll(/<option value="([^"]*)"[^>]*>([^<]*)</g)]
    .map(([, value, text]) => [value, text]);
  assert.deepEqual(options('sq-preset'), [['pair', 'pair: lead, reviewer'], ['trio', 'trio: lead, dev1, reviewer'], ['star', 'star: lead, dev1, dev2, reviewer']]);
  assert.deepEqual(options('sq-track'), [['', 'General'], ['t1', 'Web'], ['t3', 'Api']], 'the tracks that are not done');
});

test("the CLI of each member of a preset: its own, or the one chosen for its name", () => {
  const dialog = loadDialog();
  const chosen = html => [...html.matchAll(/data-member="([^"]+)"[\s\S]*?<option value="(\w+)" selected/g)].map(([, name, cli]) => [name, cli]);
  assert.deepEqual(chosen(dialog.squadMembersHtml('trio')), [['lead', 'claude'], ['dev1', 'codex'], ['reviewer', 'claude']]);
  assert.deepEqual(chosen(dialog.squadMembersHtml('star', { dev1: 'opencode', reviewer: 'claude', extra: 'codex' })),
    [['lead', 'claude'], ['dev1', 'opencode'], ['dev2', 'codex'], ['reviewer', 'claude']]);
  const one = dialog.squadMembersHtml('pair').split('</label>')[0];
  assert.deepEqual([...one.matchAll(/<option value="(\w+)"[^>]*>(\w+)</g)].map(([, value, text]) => [value, text]),
    [['claude', 'Claude'], ['codex', 'Codex'], ['opencode', 'OpenCode']]);
});

test('what the dialog sends: the project, the track, the preset, the goal and the CLI of each member', () => {
  const request = loadDialog().squadRequest(PROJECT, { presetId: 'pair', goal: 'Fix the parser', trackId: '', clis: { lead: 'claude', reviewer: 'opencode' } });
  assert.deepEqual(plain(request), { projectId: 'p1', trackId: null, presetId: 'pair', goal: 'Fix the parser', clis: { lead: 'claude', reviewer: 'opencode' } });
  assert.equal(loadDialog().squadRequest(PROJECT, { presetId: 'pair', goal: 'x', trackId: 't3', clis: {} }).trackId, 't3');
});

test("a project's menu has New squad… after New track…, and it opens the dialog for that project", () => {
  const source = read('projects-view.js');
  const menu = source.slice(source.indexOf('function projectMenuItems('), source.indexOf('function trackMenuItems('));
  const opened = [];
  const context = vm.createContext({
    PICONS: new Proxy({}, { get: (_target, name) => () => `<${name}>` }),
    ICONS: new Proxy({}, { get: (_target, name) => () => `<${name}>` }),
    newSessionItems: () => [], snoozeMenuItems: () => [], stopAllMenuItems: () => [], projectTabMenuItem: () => null,
    starIconSvg: () => '', showSquadDialog: project => opened.push(project.id),
  });
  vm.runInContext(`${menu}\nthis.items = projectMenuItems;`, context);
  const labels = context.items({ id: 'p1', root: '/Users/demo/app', status: 'active' }).map(item => item.label);
  assert.equal(labels.indexOf('New squad…'), labels.indexOf('New track…') + 1);
  context.items({ id: 'p1', root: '/Users/demo/app', status: 'active' }).find(item => item.label === 'New squad…').onClick();
  assert.deepEqual(opened, ['p1']);
});

test('the page loads the presets and then the dialog, after utils.js and before the projects view', () => {
  const scripts = [...read('index.html').matchAll(/<script src="([^"]+)"><\/script>/g)].map(match => match[1]);
  const at = name => { assert.ok(scripts.includes(name), name); return scripts.indexOf(name); };
  assert.ok(at('utils.js') < at('squad-presets.js'));
  assert.ok(at('squad-presets.js') < at('squad-dialog.js'));
  assert.ok(at('squad-dialog.js') < at('projects-view.js'));
});
