// The button to a repository's page (public/repo-web-link.js), in a vm against
// stubs, and the places that draw it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = name => fs.readFileSync(path.join(__dirname, '..', 'public', name), 'utf8');

const FOLDER = '/Users/demo/demo-app';
const PAGE = 'https://github.com/acme/demo-app';

function setup(answer = () => ({ ok: true, url: PAGE })) {
  const calls = { asked: [], opened: [] };
  const buttons = [];
  const clock = { now: 1_000_000 };
  const context = vm.createContext({
    Date: { now: () => clock.now },
    escapeAttr: text => String(text).replace(/"/g, '&quot;'),
    ICONS: { globe: () => '<svg></svg>' },
    document: { querySelectorAll: () => buttons },
    window: {
      api: {
        getFolderRepoUrl: async folder => { calls.asked.push(folder); return answer(folder); },
        openExternal: url => calls.opened.push(url),
      },
    },
  });
  vm.runInContext(read('repo-web-link.js'), context);
  const button = (folder = FOLDER) => {
    const made = { dataset: { repoPath: folder }, hidden: true, title: '' };
    buttons.push(made);
    return made;
  };
  return { context, calls, button, clock };
}

const root = list => ({ querySelectorAll: () => list });

test('the button shows once the page is known, and opens it without reaching the header', async () => {
  const { context, calls, button } = setup();
  assert.match(context.repoWebLinkHtml(FOLDER), / hidden>/);
  const made = button();
  context.bindRepoWebLinks(root([made]));
  await context.loadRepoWebLink(FOLDER);
  assert.equal(made.hidden, false);
  assert.equal(made.title, `Open ${PAGE} in the browser`);
  let stopped = false;
  made.onclick({ stopPropagation: () => { stopped = true; } });
  assert.ok(stopped);
  assert.deepEqual(calls.opened, [PAGE]);
  // Drawn again, it is there from the start.
  assert.doesNotMatch(context.repoWebLinkHtml(FOLDER), / hidden>/);
});

test('a folder without a page keeps its button hidden, and a click opens nothing', async () => {
  const { context, calls, button } = setup(() => ({ ok: true, url: null }));
  const made = button();
  context.bindRepoWebLinks(root([made]));
  await context.loadRepoWebLink(FOLDER);
  assert.equal(made.hidden, true);
  made.onclick({ stopPropagation() {} });
  assert.deepEqual(calls.opened, []);
});

test('a folder is asked for once while the answer is fresh', async () => {
  const { context, calls, clock } = setup();
  await Promise.all([context.loadRepoWebLink(FOLDER), context.loadRepoWebLink(FOLDER)]);
  await context.loadRepoWebLink(FOLDER);
  assert.deepEqual(calls.asked, [FOLDER]);
  clock.now += 31 * 1000;
  await context.loadRepoWebLink(FOLDER);
  assert.deepEqual(calls.asked, [FOLDER, FOLDER]);
});

test('a question that fails keeps the page already known', async () => {
  let fail = false;
  const { context, button, clock } = setup(() => {
    if (fail) throw new Error('gone');
    return { ok: true, url: PAGE };
  });
  await context.loadRepoWebLink(FOLDER);
  fail = true;
  clock.now += 31 * 1000;
  const made = button();
  await context.loadRepoWebLink(FOLDER);
  assert.equal(made.hidden, false);
});

test('the folder chips and the folder groups draw it', () => {
  const projects = read('projects-view.js');
  assert.ok(projects.includes("typeof repoWebLinkHtml === 'function' ? repoWebLinkHtml(folder.path) : ''"));
  assert.ok(projects.includes("if (typeof bindRepoWebLinks === 'function') bindRepoWebLinks(projectViewer.querySelector('.ws-chips'));"));
  assert.ok(read('session-overview-groups.js').includes(
    "if (typeof placeRepoWebLink === 'function') placeRepoWebLink(header.querySelector('.ov-group-name'), group.kind === 'folder' ? group.path : '');",
  ));
  assert.ok(read('index.html').includes('<script src="repo-web-link.js"></script>'));
});
