// Renderer-logic tests for the Git Graph tab (public/project-git-graph-view.js
// + public/git-graph-render.js), in the house `node --test` style used by
// test/git.test.js / test/projects.test.js: the modules are dedicated,
// side-effect-free-at-require-time files, so they are `require()`d directly
// (no jsdom/Electron) with the handful of browser globals they read
// (`escapeHtml`, `escapeAttr`, `PICONS`, `window.api`, `showContextMenu`, …)
// provided as plain stubs.
//
// Deliberately does NOT load git-graph-layout.js / git-graph-menus.js /
// git-graph-dialogs.js (files owned elsewhere): every call into them is
// behind a `typeof x === 'function'` guard, and this suite exists partly to
// prove that guard holds — the tab's own logic must not depend on those
// files being present. git-graph-settings.js is different: it's this same
// tab's own secondary-UI code, just split into its own file for size, so it
// loads here unguarded exactly like git-graph-render.js does.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const fs = require('node:fs');

// escapeHtml/escapeAttr run as the *actual* public/utils.js functions, not a
// reimplementation — a security test here must fail the moment the real
// escaping logic regresses, the same way a change to it would break the
// running app. escapeHtml's only environment dependency is
// `document.createElement('div')` (set .textContent, read .innerHTML back);
// this stand-in implements just that one DOM text-serialization rule
// (browsers escape &/</> in a text node, never quotes — quotes don't need it
// outside an attribute) so utils.js's own escapeHtml runs completely unmodified.
function fakeEscapingDiv() {
  let text = '';
  return {
    set textContent(value) { text = String(value); },
    get textContent() { return text; },
    get innerHTML() { return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); },
  };
}
const utilsContext = vm.createContext({ document: { createElement: () => fakeEscapingDiv() }, SessionConfig: {} });
vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/utils.js'), 'utf8'), utilsContext);
global.escapeHtml = utilsContext.escapeHtml;
global.escapeAttr = utilsContext.escapeAttr;
// buildGitChangeTree/gitTreeRows come from #98's public/project-git-view.js;
// a trimmed stand-in is enough here since that file's own tests cover the
// tree builder itself, and this suite only needs a tree shape to flow through.
global.buildGitChangeTree = (changes) => {
  const root = new Map();
  for (const change of changes) {
    const parts = String(change.path || '').split('/').filter(Boolean);
    let level = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      let node = level.get(part);
      if (!node || node.kind !== 'folder') { node = { kind: 'folder', name: part, children: new Map() }; level.set(part, node); }
      level = node.children;
    }
    const fileName = parts[parts.length - 1] || change.path;
    level.set(`\0${fileName}`, { kind: 'file', name: fileName, change });
  }
  const toArray = (map) => [...map.values()].map(node => node.kind === 'folder' ? { ...node, children: toArray(node.children) } : node);
  return toArray(root);
};
global.gitTreeRows = (tree, collapsedSet, keyPrefix, depth = 0) => {
  const rows = [];
  for (const node of tree) {
    const key = keyPrefix ? `${keyPrefix}/${node.name}` : node.name;
    if (node.kind === 'folder') {
      const collapsed = collapsedSet.has(key);
      let count = 0;
      const countFiles = (n) => { for (const c of n) count += c.kind === 'file' ? 1 : countFiles(c.children); };
      countFiles(node.children);
      rows.push({ kind: 'folder', depth, name: node.name, key, count, collapsed });
      if (!collapsed) rows.push(...global.gitTreeRows(node.children, collapsedSet, key, depth + 1));
    } else {
      rows.push({ kind: 'file', depth, name: node.name, key, change: node.change });
    }
  }
  return rows;
};

// The History of several repositories: the shared selection and color modules,
// and the tabs' own helpers, run as the classic script they are (their
// functions become globals, as in the window).
global.RepoSelection = require('../public/repo-selection');
global.RepoColors = require('../public/repo-colors');
global.pathBasename = (p) => String(p || '').split('/').filter(Boolean).pop() || '';
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '../public/git-repo-tabs.js'), 'utf8'));

const render = require(path.join(__dirname, '../public/git-graph-render.js'));
Object.assign(global, render);

const settings = require(path.join(__dirname, '../public/git-graph-settings.js'));
Object.assign(global, settings);

const compareModule = require(path.join(__dirname, '../public/git-graph-compare.js'));
Object.assign(global, compareModule);

const view = require(path.join(__dirname, '../public/project-git-graph-view.js'));
Object.assign(global, view);

// --- Small fake-DOM element, enough for the paint/wire functions under test
// to run to completion without throwing — mirrors project-messages-view.test.js's
// hand-stubbed-element idea, generalised so every query returns *something*
// usable rather than enumerating every selector a render pass might touch. ---

function fakeElement() {
  const el = {
    style: {}, dataset: {}, className: '', innerHTML: '', textContent: '',
    isConnected: true,
    appendChild(child) { return child; },
    prepend() {},
    remove() {},
    focus() {}, select() {}, scrollIntoView() {},
    closest() { return null; },
    getAttribute() { return null; },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    querySelector() { return fakeElement(); },
    querySelectorAll() { return []; },
  };
  return el;
}

function fakeTargetElement(attrs, href) {
  const dataset = { ...attrs };
  const el = {
    dataset,
    getAttribute(name) { return name === 'href' ? (href || null) : null; },
    href,
    closest(selector) {
      return selector === '[data-gg-kind]' && dataset.ggKind ? el : null;
    },
  };
  return el;
}

// === Pure helpers: git-graph-render.js ===

test('gitGraphFormatDate covers all five date-format variants', () => {
  const iso = '2019-03-24T21:34:00Z';
  assert.match(render.gitGraphFormatDate(iso, 'date-time'), /24 Mar 2019 \d{2}:\d{2}/);
  assert.equal(render.gitGraphFormatDate(iso, 'date-only'), '24 Mar 2019');
  assert.match(render.gitGraphFormatDate(iso, 'iso'), /^2019-03-24 \d{2}:\d{2}$/);
  assert.equal(render.gitGraphFormatDate(iso, 'iso-date-only'), '2019-03-24');
  const relative = render.gitGraphFormatDate(new Date(Date.now() - 5 * 60000).toISOString(), 'relative');
  assert.match(relative, /minute/);
});

test('gitGraphBuildLayoutInput always puts Uncommitted at the top and attaches stashes as single-parent pseudo-commits', () => {
  const commits = [
    { hash: 'c2', parents: ['c1'], authorDate: '2024-01-02T00:00:00Z', isHead: true, refs: { heads: [], remotes: [], tags: [] } },
    { hash: 'c1', parents: [], authorDate: '2024-01-01T00:00:00Z', refs: { heads: [], remotes: [], tags: [] } },
  ];
  const stashes = [{ hash: 's1', index: 0, baseCommitHash: 'c1', message: 'WIP', date: '2024-01-01T12:00:00Z' }];
  const merged = render.gitGraphBuildLayoutInput(commits, stashes, { changeCount: 3 }, 'c2');
  assert.equal(merged[0].kind, 'uncommitted');
  assert.equal(merged[0].hash, '#uncommitted');
  assert.equal(merged[0].parents[0], 'c2');
  assert.ok(merged.some(r => r.kind === 'stash' && r.hash === 's1' && r.parents[0] === 'c1'));
  // Real commits are untouched (still 'commit' kind) and still present.
  assert.ok(merged.some(r => r.hash === 'c2' && r.kind === 'commit'));
});

test('gitGraphBuildLayoutInput keeps git order, so a rebased parent with a newer author date never lands above its child', () => {
  const commits = [
    { hash: 'child', parents: ['parent'], authorDate: '2024-01-01T00:00:00Z', commitDate: '2024-01-05T00:00:00Z', refs: { heads: [], remotes: [], tags: [] } },
    { hash: 'parent', parents: [], authorDate: '2024-01-03T00:00:00Z', commitDate: '2024-01-04T00:00:00Z', refs: { heads: [], remotes: [], tags: [] } },
  ];
  const stashes = [{ hash: 's1', index: 0, baseCommitHash: 'parent', message: 'WIP', date: '2024-01-06T00:00:00Z' }];
  const merged = render.gitGraphBuildLayoutInput(commits, stashes, null, 'child');
  const at = hash => merged.findIndex(r => r.hash === hash);
  assert.ok(at('child') < at('parent'));
  assert.ok(at('s1') < at('parent'), 'a stash stays above the commit it was taken from');
});

test('gitGraphBuildLayoutInput holds back a stash until the commit it was taken from is loaded', () => {
  const commits = [{ hash: 'c1', parents: ['c0'], commitDate: '2024-01-02T00:00:00Z', refs: { heads: [], remotes: [], tags: [] } }];
  const stashes = [{ hash: 's-old', index: 0, baseCommitHash: 'not-loaded', message: 'WIP', date: '2024-01-03T00:00:00Z' }];
  const merged = render.gitGraphBuildLayoutInput(commits, stashes, null, 'c1');
  assert.equal(merged.some(r => r.hash === 's-old'), false);
});

test('gitGraphFallbackLayout: a minimal one-lane-no-edges stand-in, used only when the real layout function is not loaded', () => {
  const commits = [
    { hash: 'c', parents: ['b'] }, { hash: 'b', parents: ['a'] }, { hash: 'a', parents: [] },
  ];
  const layout = render.gitGraphFallbackLayout(commits);
  assert.deepEqual(layout.map(r => r.hash), ['c', 'b', 'a']);
  assert.deepEqual(layout.map(r => r.lane), [0, 0, 0]);
  assert.deepEqual(layout.map(r => r.edges), [[], [], []]);
});

test('gitGraphResolveLayoutFn picks the real computeGitGraphLayout when it is loaded, the fallback otherwise', () => {
  assert.equal(render.gitGraphResolveLayoutFn(), render.gitGraphFallbackLayout);
  global.computeGitGraphLayout = () => [];
  try {
    assert.equal(render.gitGraphResolveLayoutFn(), global.computeGitGraphLayout);
  } finally {
    delete global.computeGitGraphLayout;
  }
});

test('gitGraphRenderRefPills: combined local+remote pill carries the two independently-hit-testable regions', () => {
  const commit = {
    hash: 'abc123', isHead: true,
    refs: { heads: ['main'], remotes: [{ remote: 'origin', name: 'main' }], tags: [] },
  };
  const html = render.gitGraphRenderRefPills(commit, { headBranchName: 'main' });
  assert.match(html, /data-gg-kind="branch"[^>]*data-gg-ref-type="local"/);
  assert.match(html, /data-gg-kind="remote-branch"[^>]*data-gg-ref-type="remote"/);
  assert.match(html, /gg-pill-head/); // HEAD emphasis on the matching local pill
});

test('gitGraphRenderRefPills: no HEAD emphasis when the branch name is not the checked-out one', () => {
  const commit = { hash: 'x', isHead: false, refs: { heads: ['feature'], remotes: [], tags: [] } };
  const html = render.gitGraphRenderRefPills(commit, { headBranchName: 'main' });
  assert.equal(html.includes('gg-pill-head'), false);
});

test('gitGraphRenderRefPills: local branch with no same-named remote gets its own single pill, not a combined pair', () => {
  const commit = { hash: 'x', refs: { heads: ['solo'], remotes: [{ remote: 'origin', name: 'other' }], tags: [] } };
  const html = render.gitGraphRenderRefPills(commit, {});
  assert.equal((html.match(/data-gg-kind="branch"/g) || []).length, 1);
  assert.equal((html.match(/data-gg-kind="remote-branch"/g) || []).length, 1);
  assert.equal(html.includes('gg-pill-combined'), false);
});

test('gitGraphRenderRefPills: a ref name with a quote or angle bracket never breaks out of its attribute', () => {
  const commit = { hash: 'x', refs: { heads: ['a"onmouseover=alert(1)//<b'], remotes: [], tags: [] } };
  const html = render.gitGraphRenderRefPills(commit, {});
  // The hostile text may still appear as inert, already-escaped text content
  // (safe); what must never happen is the quote closing the attribute early
  // and opening a live one — which would show up as a *space* right before it.
  assert.doesNotMatch(html, /ref-name="[^"]*" onmouseover=/);
  assert.match(html, /data-gg-ref-name="a&quot;onmouseover=alert\(1\)\/\/&lt;b"/);
});

// A single payload exercising every character that matters in HTML (", ', <, >, &),
// through all three ref kinds pills render (local branch, remote branch, tag) —
// not just the local-branch case above.
const GG_HOSTILE_REF = `it"'s <b>&"onmouseover=alert(1)</b>`;
const GG_HOSTILE_REF_ESCAPED_ATTR = 'it&quot;&#39;s &lt;b&gt;&amp;&quot;onmouseover=alert(1)&lt;/b&gt;';

test('gitGraphRenderRefPills: a remote branch name with \', ", <, >, & never breaks out of its attributes', () => {
  const commit = { hash: 'x', refs: { heads: [], remotes: [{ remote: 'origin', name: GG_HOSTILE_REF }], tags: [] } };
  const html = render.gitGraphRenderRefPills(commit, {});
  assert.doesNotMatch(html, /data-gg-ref-name="[^"]*" onmouseover=/);
  assert.doesNotMatch(html, /<b>/);
  assert.match(html, new RegExp(`data-gg-ref-name="${GG_HOSTILE_REF_ESCAPED_ATTR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
});

test('gitGraphRenderRefPills: a tag name with \', ", <, >, & never breaks out of its attributes', () => {
  const commit = { hash: 'x', refs: { heads: [], remotes: [], tags: [GG_HOSTILE_REF] } };
  const html = render.gitGraphRenderRefPills(commit, {});
  assert.doesNotMatch(html, /data-gg-ref-name="[^"]*" onmouseover=/);
  assert.doesNotMatch(html, /<b>/);
  assert.match(html, new RegExp(`data-gg-kind="tag"[^>]*data-gg-ref-name="${GG_HOSTILE_REF_ESCAPED_ATTR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
});

test('a stash message with \', ", <, >, & is escaped as inert text, both in the row list and once its base-commit HTML entities pass back through it', () => {
  const project = { id: 'proj-stash-xss' };
  const state = view.gitGraphState(project.id);
  state.repositories = [{ path: '/repo', git: true }];
  state.selectedRepo = '/repo';
  state.rawCommits = [];
  state.stashes = [];
  state.uncommitted = null;
  state.rows = [{
    hash: 's0', shortHash: 's0', kind: 'stash', stashIndex: 0, parents: [],
    authorName: '', authorDate: '2024-01-01T00:00:00Z', commitDate: '2024-01-01T00:00:00Z',
    subject: GG_HOSTILE_REF, refs: { heads: [], remotes: [], tags: [] },
  }];
  state.layout = [{ lane: 0, colorIndex: 0, edges: [] }];
  const body = fakeElement();
  view.gitGraphPaint(project, state, body);
  // escapeHtml (text content) leaves quotes alone — only & < > need escaping
  // outside an attribute — so the quotes may reappear literally; what must
  // never reappear is a live '<b>' tag.
  assert.doesNotMatch(body.innerHTML, /<b>/);
  assert.match(body.innerHTML, /gg-subject">it"'s &lt;b&gt;&amp;"onmouseover=alert\(1\)&lt;\/b&gt;</);
});

test('gitGraphRowClasses: merge commits are muted by default, stashes/uncommitted never are', () => {
  const merge = render.gitGraphRowClasses({ kind: 'commit', parents: ['a', 'b'] }, { muteMergeCommits: true });
  assert.ok(merge.includes('gg-muted'));
  const stash = render.gitGraphRowClasses({ kind: 'stash', parents: ['a', 'b'] }, { muteMergeCommits: true });
  assert.equal(stash.includes('gg-muted'), false);
  const off = render.gitGraphRowClasses({ kind: 'commit', parents: ['a', 'b'] }, { muteMergeCommits: false });
  assert.equal(off.includes('gg-muted'), false);
});

test('gitGraphDiffStatHtml / gitGraphStatusBadge / gitGraphAccessibilityBadge', () => {
  assert.match(render.gitGraphDiffStatHtml({ insertions: 3, deletions: 1 }), /\+3/);
  assert.match(render.gitGraphDiffStatHtml({ insertions: 3, deletions: 1 }), /-1/);
  assert.equal(render.gitGraphDiffStatHtml({ insertions: 0, deletions: 0 }), '');
  assert.equal(render.gitGraphStatusBadge('renamed'), 'R');
  assert.equal(render.gitGraphStatusBadge('untracked'), 'U');
  assert.equal(render.gitGraphAccessibilityBadge('renamed'), 'R');
  assert.equal(render.gitGraphAccessibilityBadge('untracked'), 'U');
});

test('gitGraphPaletteColor escapes a hostile "Lane colours" entry before it reaches an SVG attribute', () => {
  const hostile = 'red" onmouseover="alert(1)';
  const color = render.gitGraphPaletteColor([hostile], 0);
  assert.doesNotMatch(color, /" onmouseover=/);
  assert.match(color, /&quot;/);
});

// === Pure helpers: project-git-graph-view.js ===

test('gitGraphFindMatches: matches message/date/author/hash/branch/tag substrings', () => {
  const rows = [
    { hash: 'aa11', subject: 'Fix login bug', authorName: 'Ada', authorDate: '2024-05-01T00:00:00Z', refs: { heads: [], remotes: [], tags: [] } },
    { hash: 'bb22', subject: 'Unrelated', authorName: 'Grace', authorDate: '2024-05-02T00:00:00Z', refs: { heads: ['release-login'], remotes: [], tags: [] } },
    { hash: 'cc33', subject: 'Nothing matches here', authorName: 'Bob', authorDate: '2024-05-03T00:00:00Z', refs: { heads: [], remotes: [], tags: ['login-tag'] } },
  ];
  assert.deepEqual(view.gitGraphFindMatches(rows, 'login', false), [0, 1, 2]);
  assert.deepEqual(view.gitGraphFindMatches(rows, 'ada', false), [0]);
  assert.deepEqual(view.gitGraphFindMatches(rows, 'Ada', true), [0]);
  assert.deepEqual(view.gitGraphFindMatches(rows, 'ada', true), []);
  assert.deepEqual(view.gitGraphFindMatches(rows, '', false), []);
});

test('gitGraphHandleEscapePriority closes dialog, then menu, then details, then Find, in that order', () => {
  const order = [];
  view.gitGraphHandleEscapePriority({
    closeDialog: () => { order.push('dialog'); return true; },
    closeMenu: () => { order.push('menu'); return true; },
    closeDetails: () => { order.push('details'); return true; },
  });
  assert.deepEqual(order, ['dialog']);

  order.length = 0;
  const result = view.gitGraphHandleEscapePriority({
    closeDialog: () => false,
    closeMenu: () => { order.push('menu'); return true; },
    closeDetails: () => { order.push('details'); return true; },
  });
  assert.deepEqual(order, ['menu']);
  assert.equal(result, 'menu');

  order.length = 0;
  view.gitGraphHandleEscapePriority({
    closeDialog: () => false,
    closeMenu: () => false,
    closeDetails: () => { order.push('details'); return true; },
  });
  assert.deepEqual(order, ['details']);

  order.length = 0;
  const findResult = view.gitGraphHandleEscapePriority({
    closeDialog: () => false,
    closeMenu: () => false,
    closeDetails: () => false,
    closeFind: () => { order.push('find'); return true; },
  });
  assert.deepEqual(order, ['find'], 'Escape closes the Find widget when nothing higher-priority is open');
  assert.equal(findResult, 'find');
});

// === A stale repositories cache is refreshed on tab re-entry ===

test('gitGraphSameStringSet compares two path lists regardless of order', () => {
  assert.equal(view.gitGraphSameStringSet(['a', 'b'], ['b', 'a']), true);
  assert.equal(view.gitGraphSameStringSet(['a'], ['a', 'b']), false);
});

test('renderProjectGitGraphTab notices a folder attached elsewhere and refreshes the repo list without losing the loaded graph', async () => {
  const project = { id: 'proj-attach-1', root: '/repo-a', folders: [] };
  const body = fakeElement();
  const calls = [];
  global.document = { addEventListener() {}, removeEventListener() {}, getElementById: () => null };
  global.selectedProject = () => project;
  global.projectTab = () => 'git'; global.projectGitView = () => 'history';
  global.pathBasename = (p) => String(p || '').split('/').filter(Boolean).pop() || '';
  global.window = {
    api: {
      getProjectGitInfo: (id) => {
        calls.push(id);
        const repos = [{ path: '/repo-a', git: true }, ...project.folders.map(f => ({ path: f.path, git: true }))];
        return Promise.resolve({ ok: true, repositories: repos });
      },
    },
  };

  // First render populates the cache with just the root repo.
  view.renderProjectGitGraphTab(project, body);
  await new Promise(resolve => setImmediate(resolve));
  const state = view.gitGraphState(project.id);
  assert.deepEqual(state.repositories.map(r => r.path), ['/repo-a']);
  assert.equal(calls.length, 1);

  // A folder gets attached elsewhere (e.g. from the Settings tab) while this
  // tab isn't the one being painted — project.folders changes, nothing else
  // tells this tab about it.
  project.folders = [{ path: '/repo-b' }];
  state.rows = [{ hash: 'kept' }]; // stands in for an already-loaded graph that must survive the refresh
  view.renderProjectGitGraphTab(project, body);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(state.repositories.map(r => r.path).sort(), ['/repo-a', '/repo-b']);
  assert.equal(calls.length, 2);
  assert.deepEqual(state.rows, [{ hash: 'kept' }], 'the already-loaded graph for the still-selected repo is not thrown away');
});

// === Commit Details arrow-key navigation ===

test('gitGraphSameBranchNeighbor follows the row\'s own same-lane edge for a parent, and the earlier row pointing back at it for a child', () => {
  const state = {
    rows: [{ hash: 'c3' }, { hash: 'c2' }, { hash: 'c1' }],
    layout: [
      { edges: [{ parentHash: 'c2', style: 'same-lane' }] },
      { edges: [{ parentHash: 'c1', style: 'same-lane' }] },
      { edges: [] },
    ],
  };
  assert.equal(view.gitGraphSameBranchNeighbor(state, 'c3', 1), 'c2', 'Down from c3 reaches its parent c2');
  assert.equal(view.gitGraphSameBranchNeighbor(state, 'c1', -1), 'c2', 'Up from c1 reaches its child c2');
  assert.equal(view.gitGraphSameBranchNeighbor(state, 'c1', 1), null, 'the root commit has no parent to follow');
});

test('gitGraphAlternateBranchNeighbor follows a branch-out/merge-in edge instead of the same-lane one', () => {
  const state = {
    rows: [{ hash: 'merge' }, { hash: 'main1' }, { hash: 'feat1' }, { hash: 'base' }],
    layout: [
      { edges: [{ parentHash: 'main1', style: 'same-lane' }, { parentHash: 'feat1', style: 'branch-out' }] },
      { edges: [{ parentHash: 'base', style: 'same-lane' }] },
      { edges: [{ parentHash: 'base', style: 'merge-in' }] },
      { edges: [] },
    ],
  };
  assert.equal(view.gitGraphAlternateBranchNeighbor(state, 'merge', 1), 'feat1', 'the alternate parent at the merge is the other side, not main1');
  assert.equal(view.gitGraphAlternateBranchNeighbor(state, 'base', -1), 'feat1', 'the alternate child of base is the merge-in side, not main1');
});

test('gitGraphMoveDetailsFocus (mode "sameBranch") steps along the loaded window\'s own same-lane edges', () => {
  const state = view.gitGraphState('proj-nav-1');
  state.repositories = [{ path: '/repo', git: true }];
  state.selectedRepo = '/repo';
  state.rows = [{ hash: 'a', parents: ['b'] }, { hash: 'b', parents: ['c'] }, { hash: 'c', parents: [] }];
  state.layout = [
    { edges: [{ parentHash: 'b', style: 'same-lane' }] },
    { edges: [{ parentHash: 'c', style: 'same-lane' }] },
    { edges: [] },
  ];
  state.selectedHash = 'b';
  const project = { id: 'proj-nav-1' };
  const body = fakeElement();
  global.window = { api: { getGitGraphCommitDetail: () => Promise.resolve({ ok: true, commit: {}, files: [] }) } };

  view.gitGraphMoveDetailsFocus(project, state, body, 1, 'sameBranch');
  assert.equal(state.selectedHash, 'c');
  view.gitGraphMoveDetailsFocus(project, state, body, -1, 'sameBranch');
  assert.equal(state.selectedHash, 'b');
  view.gitGraphMoveDetailsFocus(project, state, body, 1, 'sameBranch');
  view.gitGraphMoveDetailsFocus(project, state, body, 1, 'sameBranch');
  assert.equal(state.selectedHash, 'c', 'stepping past the root is a no-op');
});

test('Escape closes the Find widget when it is the only thing open', () => {
  const state = view.gitGraphState('proj-find-esc-1');
  state.repositories = [{ path: '/repo', git: true }];
  state.selectedRepo = '/repo';
  state.rows = [];
  state.findOpen = true;
  const project = { id: 'proj-find-esc-1' };
  const body = fakeElement();
  global.window = { api: {} };
  global.document = { addEventListener: (type, fn) => { if (type === 'keydown') global.document._handler = fn; }, removeEventListener() {}, getElementById: () => null };
  global.selectedProject = () => project;
  global.projectTab = () => 'git'; global.projectGitView = () => 'history';

  view.gitGraphBindKeyboard(project, state, body);
  global.document._handler({ key: 'Escape', target: {}, preventDefault() {} });
  assert.equal(state.findOpen, false);
});

test('the keydown handler never fires once the tab is no longer the active one', () => {
  const state = view.gitGraphState('proj-inactive-1');
  state.findOpen = true;
  const project = { id: 'proj-inactive-1' };
  const body = fakeElement();
  global.document = { addEventListener: (type, fn) => { if (type === 'keydown') global.document._handler = fn; }, removeEventListener() {}, getElementById: () => null };
  global.selectedProject = () => project;
  global.projectTab = () => 'files'; // the project view moved to a different tab; #ws-body was never removed from the DOM
  view.gitGraphBindKeyboard(project, state, body);
  global.document._handler({ key: 'Escape', target: {}, preventDefault() {} });
  assert.equal(state.findOpen, true, 'a handler bound while this tab was active must still no-op once the tab changes');
});

test('Ctrl/Cmd+ArrowDown is left alone (never preventDefault-ed) so the app\'s own session-switch shortcut still fires', () => {
  const state = view.gitGraphState('proj-modarrow-1');
  state.rows = [{ hash: 'a' }, { hash: 'b' }];
  state.selectedHash = 'a';
  state.detailsData = { mode: 'single', hash: 'a' };
  const project = { id: 'proj-modarrow-1' };
  const body = fakeElement();
  global.document = { addEventListener: (type, fn) => { if (type === 'keydown') global.document._handler = fn; }, removeEventListener() {}, getElementById: () => null };
  global.selectedProject = () => project;
  global.projectTab = () => 'git'; global.projectGitView = () => 'history';
  global.window = { api: {} };
  view.gitGraphBindKeyboard(project, state, body);
  let prevented = false;
  global.document._handler({ key: 'ArrowDown', metaKey: true, target: {}, preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  assert.equal(state.selectedHash, 'a', 'a Cmd-held arrow must not move the details focus either');
});

test('gitGraphReadTargetData reads the frozen data-gg-* contract off the carrying element', () => {
  const el = fakeTargetElement({ ggKind: 'remote-branch', ggRefName: 'main', ggRemote: 'origin', ggRefType: 'remote', ggHash: 'deadbeef' });
  const data = view.gitGraphReadTargetData(el);
  assert.equal(data.kind, 'remote-branch');
  assert.equal(data.refName, 'main');
  assert.equal(data.remote, 'origin');
  assert.equal(data.refType, 'remote');
  assert.equal(view.gitGraphReadTargetData({ closest: () => null }), null);
});

test('gitGraphHandleDoubleClick on a commit opens the same in-app Checkout Commit… confirmation the menu uses, never an unconfirmed action', () => {
  const calls = [];
  global.gitGraphShowCheckoutCommitDialog = (params) => { calls.push(params); return Promise.resolve({ ok: true }); };
  try {
    const project = { id: 'p1' };
    const state = view.gitGraphState('proj-dblclick-commit');
    state.rows = [{ hash: 'c0ffee', shortHash: 'c0ffee' }];
    const body = fakeElement();
    const el = fakeTargetElement({ ggKind: 'commit', ggHash: 'c0ffee' });
    const action = view.gitGraphHandleDoubleClick(project, state, body, el, { projectId: 'p1', repoPath: '/repo' });
    assert.equal(action, 'checkoutCommit');
    assert.equal(calls[0].projectId, 'p1');
    assert.equal(calls[0].folderPath, '/repo');
    assert.equal(calls[0].commitHash, 'c0ffee');
  } finally { delete global.gitGraphShowCheckoutCommitDialog; }
});

test('gitGraphHandleDoubleClick checks out a local branch immediately (no confirmation needed), never a remote-branch region', () => {
  const calls = [];
  global.gitGraphRunImmediateAction = (ctx, actionId, params) => { calls.push([ctx.projectId, ctx.folderPath, actionId, params]); return Promise.resolve({ ok: true }); };
  try {
    const project = { id: 'p1' };
    const state = view.gitGraphState('proj-dblclick-branch');
    const body = fakeElement();
    const local = fakeTargetElement({ ggKind: 'branch', ggRefName: 'feature-x' });
    assert.equal(view.gitGraphHandleDoubleClick(project, state, body, local, { projectId: 'p1', repoPath: '/repo' }), 'checkoutBranchImmediate');
    assert.deepEqual(calls[0], ['p1', '/repo', 'checkoutBranchImmediate', { name: 'feature-x' }]);

    calls.length = 0;
    const remote = fakeTargetElement({ ggKind: 'remote-branch', ggRefName: 'feature-x', ggRemote: 'origin' });
    assert.equal(view.gitGraphHandleDoubleClick(project, state, body, remote, { projectId: 'p1', repoPath: '/repo' }), null);
    assert.equal(calls.length, 0);
  } finally { delete global.gitGraphRunImmediateAction; }
});

test('gitGraphHandleDoubleClick on the remote half of a combined pill checks out the matching local branch', () => {
  const calls = [];
  global.gitGraphRunImmediateAction = (ctx, actionId, params) => { calls.push([ctx.projectId, ctx.folderPath, actionId, params]); return Promise.resolve({ ok: true }); };
  try {
    const project = { id: 'p1' };
    const state = view.gitGraphState('proj-dblclick-combined');
    const body = fakeElement();
    const remote = fakeTargetElement({ ggKind: 'remote-branch', ggRefName: 'feature-x', ggRemote: 'origin' });
    const ctx = { projectId: 'p1', repoPath: '/repo', localBranchNames: new Set(['feature-x']) };
    assert.equal(view.gitGraphHandleDoubleClick(project, state, body, remote, ctx), 'checkoutBranchImmediate');
    assert.deepEqual(calls[0], ['p1', '/repo', 'checkoutBranchImmediate', { name: 'feature-x' }]);

    // A bare remote pill with no matching local branch still does nothing.
    calls.length = 0;
    const bareRemote = fakeTargetElement({ ggKind: 'remote-branch', ggRefName: 'no-local', ggRemote: 'origin' });
    assert.equal(view.gitGraphHandleDoubleClick(project, state, body, bareRemote, ctx), null);
    assert.equal(calls.length, 0);
  } finally { delete global.gitGraphRunImmediateAction; }
});

test('gitGraphComputeChildren maps a parent hash to every commit that names it as a parent, including octopus merges', () => {
  const commits = [
    { hash: 'merge', parents: ['a', 'b', 'c'] },
    { hash: 'a', parents: ['root'] },
    { hash: 'b', parents: ['root'] },
    { hash: 'c', parents: ['root'] },
  ];
  const map = view.gitGraphComputeChildren(commits);
  assert.deepEqual(map.get('root').map(c => c.hash).sort(), ['a', 'b', 'c']);
  assert.deepEqual(map.get('a').map(c => c.hash), ['merge']);
  assert.equal(map.has('merge'), false);
});

test('gitGraphAllBranchKeys / gitGraphDefaultRemoteName / gitGraphRemoteBranchesByLocalName', () => {
  const refs = {
    heads: [{ name: 'main', hash: 'h1', isHead: true }, { name: 'dev', hash: 'h2', isHead: false }],
    remotes: [{ remote: 'origin', name: 'main', hash: 'h1' }, { remote: 'upstream', name: 'main', hash: 'h1' }],
  };
  assert.deepEqual(view.gitGraphAllBranchKeys({ refs }), ['main', 'dev', 'origin/main', 'upstream/main']);
  assert.equal(view.gitGraphDefaultRemoteName([{ name: 'upstream' }, { name: 'origin' }]), 'origin');
  assert.equal(view.gitGraphDefaultRemoteName([{ name: 'upstream' }]), 'upstream');
  assert.equal(view.gitGraphDefaultRemoteName([]), null);
  const byLocal = view.gitGraphRemoteBranchesByLocalName(refs);
  assert.equal(byLocal.main.length, 2);
});

test('gitGraphPopulateTargetField fills the one target-specific ctx field git-graph-menus.js expects, per kind', () => {
  const state = {
    rows: [{ hash: 'c1', shortHash: 'c1', subject: 'Do a thing', parents: ['p1'] }],
    childrenByHash: new Map([['p1', [{ hash: 'c1', parents: ['p1'] }]]]),
    refs: { tags: [{ name: 'v1', hash: 'c1', annotated: true }] },
    stashes: [{ hash: 's1', index: 0, branch: 'main', message: 'WIP on main' }],
    detailsData: { mode: 'single', hash: 'c1', kind: 'commit', files: [{ path: 'a/b.txt', status: 'modified' }] },
    repositories: [{ path: '/repo' }],
    selectedRepo: '/repo',
  };

  const commitCtx = {}; view.gitGraphPopulateTargetField(commitCtx, state, { kind: 'commit', hash: 'c1' });
  assert.equal(commitCtx.commit.subject, 'Do a thing');
  assert.equal(commitCtx.commit.children.length, 0); // c1 has no children in this fixture

  const localCtx = {}; view.gitGraphPopulateTargetField(localCtx, state, { kind: 'branch', refType: 'local', refName: 'main', hash: 'h' });
  assert.deepEqual(localCtx.localBranch, { name: 'main', hash: 'h' });
  assert.equal(localCtx.remoteBranch, undefined);

  // The combined pill's *remote* hit-region (data-gg-kind="branch" data-gg-ref-type="remote") must
  // populate remoteBranch, not localBranch — this is the dual-hit-region contract.
  const combinedRemoteCtx = {}; view.gitGraphPopulateTargetField(combinedRemoteCtx, state, { kind: 'branch', refType: 'remote', refName: 'main', remote: 'origin', hash: 'h' });
  assert.deepEqual(combinedRemoteCtx.remoteBranch, { remote: 'origin', name: 'main', hash: 'h' });
  assert.equal(combinedRemoteCtx.localBranch, undefined);

  const tagCtx = {}; view.gitGraphPopulateTargetField(tagCtx, state, { kind: 'tag', refName: 'v1', hash: 'c1' });
  assert.equal(tagCtx.tag.name, 'v1');
  assert.equal(tagCtx.tag.annotated, true);

  const stashCtx = {}; view.gitGraphPopulateTargetField(stashCtx, state, { kind: 'stash', hash: 's1' });
  assert.equal(stashCtx.stash.message, 'WIP on main');

  const fileCtx = {}; view.gitGraphPopulateTargetField(fileCtx, state, { kind: 'file', filePath: 'a/b.txt' });
  assert.equal(fileCtx.file.relativePath, 'a/b.txt');
  assert.equal(fileCtx.file.absolutePath, '/repo/a/b.txt');
  assert.equal(fileCtx.file.isHistoricalSingleCommit, true);

  const linkCtx = {}; view.gitGraphPopulateTargetField(linkCtx, state, { kind: 'link', el: fakeTargetElement({}, 'https://example.com/x') });
  assert.equal(linkCtx.link.url, 'https://example.com/x');

  const colCtx = {}; view.gitGraphPopulateTargetField(colCtx, state, { kind: 'column-header' });
  assert.ok(colCtx.columnHeader);
});

test('gitGraphOpenContextMenu wires ctx.onColumnVisibilityChange/onViewDiff/onViewFileAtRevision through to git-graph-menus.js', () => {
  const state = view.gitGraphState('proj-menu-ctx-1');
  state.repositories = [{ path: '/repo', git: true }];
  state.selectedRepo = '/repo';
  state.rows = [{ hash: 'c1', shortHash: 'c1', subject: 's' }];
  state.columns = { date: true, author: false, commit: true };
  const project = { id: 'proj-menu-ctx-1' };
  const body = fakeElement();

  let shownItems = null;
  global.showContextMenu = (items) => { shownItems = items; };
  global.gitGraphReadTargetAttrs = (el) => ({ kind: el.dataset.ggKind, hash: el.dataset.ggHash, refName: null, remote: null, refType: null, filePath: null });
  global.gitGraphShowContextMenu = (el, ctx) => {
    const items = ctx.columnHeader ? [{ id: 'date', checked: !!ctx.columnHeader.columnVisibility.date, onClick: () => ctx.onColumnVisibilityChange('date', !ctx.columnHeader.columnVisibility.date) }] : [];
    shownItems = items;
    return items;
  };
  try {
    const header = fakeTargetElement({ ggKind: 'column-header' });
    view.gitGraphOpenContextMenu(project, state, body, header, { x: 0, y: 0 });
    assert.ok(shownItems);
    assert.equal(shownItems[0].checked, true);
    shownItems[0].onClick();
    assert.equal(state.columns.date, false, 'the real onColumnVisibilityChange callback ran and flipped state');
  } finally {
    delete global.gitGraphReadTargetAttrs;
    delete global.gitGraphShowContextMenu;
    delete global.showContextMenu;
  }
});

test('gitGraphBuildFileCtx: a file in an Uncommitted-Changes details view is flagged as the working-tree side', () => {
  const state = {
    detailsData: { mode: 'single', kind: 'uncommitted', files: [{ path: 'x.txt', status: 'deleted' }] },
    repositories: [{ path: '/repo' }], selectedRepo: '/repo',
  };
  const fileCtx = view.gitGraphBuildFileCtx(state, 'x.txt');
  assert.equal(fileCtx.isWorkingTreeSide, true);
  assert.equal(fileCtx.existsOnDisk, false);
  assert.equal(fileCtx.isHistoricalSingleCommit, false);
});

test('gitGraphDispatchContextMenu (own fallback dispatcher) routes each data-gg-kind to the matching global builder name', () => {
  const seen = [];
  for (const builderName of Object.values(view.GG_MENU_BUILDERS)) {
    global[builderName] = (ctx) => { seen.push([builderName, ctx.marker]); return [{ label: 'x' }]; };
  }
  let shown = null;
  global.showContextMenu = (items, position) => { shown = { items, position }; };

  const kinds = [
    ['commit', {}], ['uncommitted', {}], ['tag', {}], ['stash', {}],
    ['file', {}], ['column-header', {}], ['link', {}],
  ];
  for (const [kind] of kinds) {
    seen.length = 0;
    const el = fakeTargetElement({ ggKind: kind });
    const ok = view.gitGraphDispatchContextMenu(el, { marker: kind }, { x: 1, y: 2 });
    assert.equal(ok, true, `expected a builder for kind=${kind}`);
    assert.equal(seen[0][1], kind);
  }

  // The combined pill's dual hit-regions: a "branch" kind with refType 'remote'
  // must route to the remote-branch builder, never the local one.
  seen.length = 0;
  const remoteRegion = fakeTargetElement({ ggKind: 'branch', ggRefType: 'remote' });
  view.gitGraphDispatchContextMenu(remoteRegion, { marker: 'combined-remote-region' }, { x: 0, y: 0 });
  assert.equal(seen[0][0], view.GG_MENU_BUILDERS['remote-branch']);

  seen.length = 0;
  const localRegion = fakeTargetElement({ ggKind: 'branch' });
  view.gitGraphDispatchContextMenu(localRegion, { marker: 'local-region' }, { x: 0, y: 0 });
  assert.equal(seen[0][0], view.GG_MENU_BUILDERS.branch);

  for (const builderName of Object.values(view.GG_MENU_BUILDERS)) delete global[builderName];
  delete global.showContextMenu;
});

test('gitGraphDispatchContextMenu returns false for an element carrying no data-gg-kind, and never calls showContextMenu', () => {
  let called = false;
  global.showContextMenu = () => { called = true; };
  const plain = { closest() { return null; } };
  assert.equal(view.gitGraphDispatchContextMenu(plain, {}, { x: 0, y: 0 }), false);
  assert.equal(called, false);
  delete global.showContextMenu;
});

// === A light integration-shaped test: staleness guard on the main graph load ===
// Mirrors project-git-view.js's own tested "only the latest request wins" pattern
// applied to getProjectGitGraph.

test('gitGraphLoadGraph discards an older reply once a newer load has started, regardless of resolution order', async () => {
  const state = view.gitGraphState('proj-stale-1');
  state.repositories = [{ path: '/repo', git: true }];
  state.selectedRepo = '/repo';
  const project = { id: 'proj-stale-1' };
  const body = fakeElement();

  const resolvers = [];
  global.window = {
    api: {
      getProjectGitGraph: () => new Promise((resolve) => resolvers.push(resolve)),
    },
  };

  const p1 = view.gitGraphLoadGraph(project, state, body, { reset: true });
  const p2 = view.gitGraphLoadGraph(project, state, body, { reset: true });

  assert.equal(resolvers.length, 2);
  // Resolve the *second* (current) request first, then the stale first one late.
  resolvers[1]({ ok: true, commits: [{ hash: 'winner', parents: [], authorDate: '2024-02-01T00:00:00Z', refs: { heads: [], remotes: [], tags: [] } }], refs: { heads: [], remotes: [], tags: [] }, hasMore: false });
  await p2;
  resolvers[0]({ ok: true, commits: [{ hash: 'stale', parents: [], authorDate: '2024-01-01T00:00:00Z', refs: { heads: [], remotes: [], tags: [] } }], refs: { heads: [], remotes: [], tags: [] }, hasMore: false });
  await p1;

  assert.equal(state.rawCommits.length, 1);
  assert.equal(state.rawCommits[0].hash, 'winner');
});

test('gitGraphLoadGraph in Load-More mode (reset:false) appends to the existing window and advances skip', async () => {
  const state = view.gitGraphState('proj-loadmore-1');
  state.repositories = [{ path: '/repo', git: true }];
  state.selectedRepo = '/repo';
  state.rawCommits = [{ hash: 'existing', parents: [], authorDate: '2024-01-01T00:00:00Z', refs: { heads: [], remotes: [], tags: [] } }];
  state.skip = 1;
  const project = { id: 'proj-loadmore-1' };
  const body = fakeElement();

  global.window = {
    api: {
      getProjectGitGraph: (_id, _folder, opts) => {
        assert.equal(opts.skip, 1);
        assert.equal(opts.refsUnchanged, true);
        return Promise.resolve({ ok: true, commits: [{ hash: 'more', parents: [], authorDate: '2023-12-31T00:00:00Z', refs: { heads: [], remotes: [], tags: [] } }], refs: null, hasMore: false });
      },
    },
  };

  await view.gitGraphLoadGraph(project, state, body, { reset: false });
  assert.deepEqual(state.rawCommits.map(c => c.hash), ['existing', 'more']);
  assert.equal(state.skip, 2);
});

test('gitGraphLoadGraph\'s layout recompute forwards firstParentOnly to the layout function', async () => {
  const state = view.gitGraphState('proj-fpo-1');
  state.repositories = [{ path: '/repo', git: true }];
  state.selectedRepo = '/repo';
  state.firstParentOnly = true;
  const project = { id: 'proj-fpo-1' };
  const body = fakeElement();
  global.window = { api: { getProjectGitGraph: () => Promise.resolve({ ok: true, commits: [], refs: { heads: [], remotes: [], tags: [] }, hasMore: false }) } };
  let capturedOpts = null;
  global.computeGitGraphLayout = (rows, order, opts) => { capturedOpts = opts; return []; };
  try {
    await view.gitGraphLoadGraph(project, state, body, { reset: true });
    assert.equal(capturedOpts && capturedOpts.firstParentOnly, true);
  } finally {
    delete global.computeGitGraphLayout;
  }
});

test('gitGraphLoadGraph surfaces a {error} reply as state.error rather than throwing', async () => {
  const state = view.gitGraphState('proj-error-1');
  state.repositories = [{ path: '/repo', git: true }];
  state.selectedRepo = '/repo';
  const project = { id: 'proj-error-1' };
  const body = fakeElement();
  global.window = { api: { getProjectGitGraph: () => Promise.resolve({ error: 'git not found' }) } };
  await view.gitGraphLoadGraph(project, state, body, { reset: true });
  assert.equal(state.error, 'git not found');
  assert.equal(state.loading, false);
});

// === Load More must never jump the table back to the top ===

/** A body stub whose `.gg-table-wrap` survives an innerHTML replace with a
 * fresh (scrollTop: 0) node each time — the same thing a real DOM does —
 * so gitGraphPaint's own preserveScroll copy-forward is what's under test,
 * not an artifact of the stub remembering the old node. */
function fakeScrollBody() {
  let wrap = { scrollTop: 0, querySelectorAll: () => [], addEventListener() {} };
  const body = {
    isConnected: true, className: '', dataset: {},
    get innerHTML() { return this._html || ''; },
    set innerHTML(v) { this._html = v; wrap = { scrollTop: 0, querySelectorAll: () => [], addEventListener() {} }; },
    querySelector(sel) {
      if (sel === '.gg-table-wrap') return wrap;
      return fakeElement();
    },
    querySelectorAll: () => [],
  };
  return body;
}

test('Load More preserves the table\'s scroll position; a fresh (reset) load does not', async () => {
  const state = view.gitGraphState('proj-scroll-1');
  state.repositories = [{ path: '/repo', git: true }];
  state.selectedRepo = '/repo';
  state.rawCommits = [{ hash: 'existing', parents: [], authorDate: '2024-01-01T00:00:00Z', refs: { heads: [], remotes: [], tags: [] } }];
  state.skip = 1;
  const project = { id: 'proj-scroll-1' };
  const body = fakeScrollBody();
  body.querySelector('.gg-table-wrap').scrollTop = 400;

  global.window = { api: { getProjectGitGraph: () => Promise.resolve({ ok: true, commits: [{ hash: 'more', parents: [], authorDate: '2023-12-31T00:00:00Z', refs: { heads: [], remotes: [], tags: [] } }], refs: null, hasMore: false }) } };

  await view.gitGraphLoadGraph(project, state, body, { reset: false });
  assert.equal(body.querySelector('.gg-table-wrap').scrollTop, 400, 'Load More must not reset scroll to the top');

  body.querySelector('.gg-table-wrap').scrollTop = 777;
  global.window = { api: { getProjectGitGraph: () => Promise.resolve({ ok: true, commits: [], refs: { heads: [], remotes: [], tags: [] }, hasMore: false }) } };
  await view.gitGraphLoadGraph(project, state, body, { reset: true });
  assert.equal(body.querySelector('.gg-table-wrap').scrollTop, 0, 'a fresh load lands on a new row set at the top');
});

// === Avatars ===

test('gitGraphAvatarHtml renders an <img> when a URL is known, a lettered placeholder otherwise — both carrying data-gg-avatar-email', () => {
  const withUrl = render.gitGraphAvatarHtml('Jane@Example.com', 'switchboard-preview://abc');
  assert.match(withUrl, /<img/);
  assert.match(withUrl, /data-gg-avatar-email="jane@example.com"/);
  const placeholder = render.gitGraphAvatarHtml('Jane@Example.com', null);
  assert.doesNotMatch(placeholder, /<img/);
  assert.match(placeholder, />J</);
});

test('gitGraphAvatarsEnabled: a per-repo override beats the global default in either direction', () => {
  assert.equal(view.gitGraphAvatarsEnabled({ repoConfig: { fetchAvatars: true }, globalFetchAvatars: false }), true);
  assert.equal(view.gitGraphAvatarsEnabled({ repoConfig: { fetchAvatars: false }, globalFetchAvatars: true }), false);
  assert.equal(view.gitGraphAvatarsEnabled({ repoConfig: { fetchAvatars: null }, globalFetchAvatars: true }), true);
  assert.equal(view.gitGraphAvatarsEnabled({ repoConfig: null, globalFetchAvatars: false }), false);
});

test('gitGraphAvatarUrlFor reads the per-viewer cache case-insensitively, and returns null on a cache miss', () => {
  const state = { avatarCache: new Map([['jane@example.com', 'switchboard-preview://abc']]) };
  assert.equal(view.gitGraphAvatarUrlFor(state, 'Jane@Example.com'), 'switchboard-preview://abc');
  assert.equal(view.gitGraphAvatarUrlFor(state, 'nobody@example.com'), null);
  assert.equal(view.gitGraphAvatarUrlFor({ avatarCache: new Map() }, ''), null);
});

// === Signature status ===

test('gitGraphSignatureStatusBucket buckets git\'s %G? codes into good/bad/unknown/none', () => {
  assert.equal(render.gitGraphSignatureStatusBucket('G'), 'good');
  assert.equal(render.gitGraphSignatureStatusBucket('U'), 'good');
  assert.equal(render.gitGraphSignatureStatusBucket('B'), 'bad');
  assert.equal(render.gitGraphSignatureStatusBucket('E'), 'unknown');
  assert.equal(render.gitGraphSignatureStatusBucket('N'), 'none');
  assert.equal(render.gitGraphSignatureStatusBucket(undefined), 'none');
});

test('gitGraphSignatureBadgeHtml renders nothing without a signature, and a titled badge with one', () => {
  assert.equal(render.gitGraphSignatureBadgeHtml(null), '');
  assert.equal(render.gitGraphSignatureBadgeHtml({ status: 'N' }), '');
  const html = render.gitGraphSignatureBadgeHtml({ status: 'G', signer: 'Jane <jane@example.com>' });
  assert.match(html, /gg-signature-good/);
  assert.match(html, /Jane/);
});

test('gitGraphSingleCommitHeaderHtml only shows the signature badge when RepoConfig.showSignatureStatus is on', () => {
  const commit = { hash: 'abc', parents: [], authorName: 'Jane', authorEmail: 'jane@example.com', authorDate: '2024-01-01T00:00:00Z', commitDate: '2024-01-01T00:00:00Z', committerName: 'Jane', body: '', signature: { status: 'G', signer: 'Jane' } };
  const off = view.gitGraphSingleCommitHeaderHtml(commit, 'commit', { repoConfig: { showSignatureStatus: false } });
  assert.doesNotMatch(off, /gg-signature-badge/);
  const on = view.gitGraphSingleCommitHeaderHtml(commit, 'commit', { repoConfig: { showSignatureStatus: true } });
  assert.match(on, /gg-signature-badge/);
});

test('gitGraphLinkifySubject wraps every issue-regex match in its built URL, leaving the rest as plain escaped text', () => {
  const issueLinking = { regex: '#(\\d+)', url: 'https://issues.example.test/$1' };
  const html = view.gitGraphLinkifySubject('Fix widget rendering glitch (#42)', issueLinking);
  assert.equal(html, 'Fix widget rendering glitch (<a class="gg-link" data-gg-kind="link" href="https://issues.example.test/42" target="_blank" rel="noopener">#42</a>)');
  assert.equal(view.gitGraphLinkifySubject('no issue ref here', issueLinking), 'no issue ref here');
  assert.equal(view.gitGraphLinkifySubject('<script>', issueLinking), '&lt;script&gt;');
  assert.equal(view.gitGraphLinkifySubject('plain subject', null), 'plain subject');
});

test('gitGraphSingleCommitHeaderHtml shows the Subject field, with Issue Linking applied when configured', () => {
  const commit = { hash: 'abc', parents: [], subject: 'Fix thing (#7)', authorName: 'Jane', authorEmail: 'jane@example.com', authorDate: '2024-01-01T00:00:00Z', commitDate: '2024-01-01T00:00:00Z', committerName: 'Jane', body: '' };
  const state = { repoConfig: { issueLinking: { regex: '#(\\d+)', url: 'https://issues.example.test/$1' } } };
  const html = view.gitGraphSingleCommitHeaderHtml(commit, 'commit', state);
  assert.match(html, /Subject:/);
  assert.match(html, /href="https:\/\/issues\.example\.test\/7"/);
});

// === Minimal inline Markdown ===

test('gitGraphRenderMarkdownInline wraps bold/italic/bold-italic/inline-code, and only ever operates on already-escaped text', () => {
  assert.equal(render.gitGraphRenderMarkdownInline('**bold**'), '<strong>bold</strong>');
  assert.equal(render.gitGraphRenderMarkdownInline('*italic*'), '<em>italic</em>');
  assert.equal(render.gitGraphRenderMarkdownInline('***both***'), '<strong><em>both</em></strong>');
  assert.equal(render.gitGraphRenderMarkdownInline('`code`'), '<code>code</code>');
  // Already-escaped, so a literal "<script>" in the input can never survive to here as a real tag.
  assert.equal(render.gitGraphRenderMarkdownInline('&lt;script&gt;'), '&lt;script&gt;');
});

test('gitGraphLinkifyBody applies Markdown only when enabled, after which URL linkification still runs', () => {
  const plain = view.gitGraphLinkifyBody('**bold** see https://example.com', false);
  assert.doesNotMatch(plain, /<strong>/);
  assert.match(plain, /<a class="gg-link"/);
  const withMarkdown = view.gitGraphLinkifyBody('**bold** see https://example.com', true);
  assert.match(withMarkdown, /<strong>bold<\/strong>/);
  assert.match(withMarkdown, /<a class="gg-link"/);
});

test('gitGraphLinkifyBody never lets a quote character in the commit body break out of the href attribute', () => {
  const hostile = 'see https://x" onmouseover="fetch(\'https://evil/\')';
  const html = view.gitGraphLinkifyBody(hostile, false);
  // The injected text does still appear (as inert text after the closed
  // </a>, and inside a second auto-linked https://evil/ href) — what must
  // never happen is "onmouseover" landing inside a tag's own attribute list.
  const firstTag = /<a\b[^>]*>/.exec(html);
  assert.ok(firstTag, 'expected the first https:// match to still be linkified');
  assert.doesNotMatch(firstTag[0], /onmouseover/, 'the quote must end the href, not open a live attribute inside the <a> tag');
  assert.match(firstTag[0], /^<a class="gg-link" data-gg-kind="link" href="https:\/\/x" target="_blank" rel="noopener">$/);
});

// === Commit Comparison is order-independent (ancestor always "from") ===

test('gitGraphIsAncestor walks parent links through the loaded window', () => {
  const rows = [
    { hash: 'c3', parents: ['c2'] },
    { hash: 'c2', parents: ['c1'] },
    { hash: 'c1', parents: [] },
  ];
  assert.equal(view.gitGraphIsAncestor(rows, 'c1', 'c3'), true);
  assert.equal(view.gitGraphIsAncestor(rows, 'c3', 'c1'), false);
  assert.equal(view.gitGraphIsAncestor(rows, 'c1', 'c1'), false, 'a commit is not its own ancestor');
});

/** Records the comparisons opened over the History instead of drawing them. */
function capturePopups() {
  const popups = [];
  global.gitGraphShowComparePopup = (spec) => popups.push(spec);
  return { popups, restore: () => { global.gitGraphShowComparePopup = compareModule.gitGraphShowComparePopup; } };
}

test('Ctrl-clicking a commit with another open closes the open one and compares the two over the History, the older first', () => {
  const state = view.gitGraphState('proj-cmp-1');
  state.repositories = [{ path: '/repo', git: true }];
  state.selectedRepo = '/repo';
  state.rows = [
    { hash: 'newer', shortHash: 'newer12', subject: 'Second change', parents: ['older'] },
    { hash: 'older', shortHash: 'older12', subject: 'First change', parents: [] },
  ];
  state.selectedHash = 'newer'; // clicked first, its record open
  state.detailsData = { mode: 'single', hash: 'newer' };
  const project = { id: 'proj-cmp-1' };
  const body = fakeElement();
  const capture = capturePopups();
  try {
    const el = { dataset: { ggHash: 'older' } }; // ctrl-clicked second
    view.gitGraphHandleRowClick(project, state, body, el, { ctrlKey: true });
    assert.equal(state.detailsData, null, 'the open record closes');
    assert.equal(state.selectedHash, null);
    assert.equal(capture.popups.length, 1);
    assert.deepEqual(capture.popups[0], {
      projectId: 'proj-cmp-1', repoPath: '/repo', hashes: ['older', 'newer'],
      labels: ['older12', 'newer12'], subjects: ['First change', 'Second change'],
    });
  } finally { capture.restore(); }
});

test('the right-click menu ticks a commit for compare, then compares another with it in the popup, the older first', () => {
  const state = view.gitGraphState('proj-cmp-menu');
  state.repositories = [{ path: '/repo', git: true }];
  state.selectedRepo = '/repo';
  state.rows = [
    { hash: 'newer', shortHash: 'newer12', subject: 'B', parents: ['older'] },
    { hash: 'older', shortHash: 'older12', subject: 'A', parents: [] },
  ];
  const project = { id: 'proj-cmp-menu' };
  const body = fakeElement();
  const repo = { path: '/repo' };
  const capture = capturePopups();
  try {
    assert.equal(view.gitGraphBuildMenuCtx(project, state, body, repo, null).compareBase, null);
    view.gitGraphBuildMenuCtx(project, state, body, repo, null).onSelectForCompare('newer');
    assert.ok(state.checkedHashes.has('newer'), 'Select for Compare ticks the commit');
    assert.equal(state.selecting, true, 'and turns the selection on, so the tick shows');
    assert.equal(view.gitGraphBuildMenuCtx(project, state, body, repo, null).isChecked('newer'), true);
    assert.equal(state.detailsData, null, 'ticking does not open the details');
    assert.deepEqual(view.gitGraphBuildMenuCtx(project, state, body, repo, null).compareBase, { hash: 'newer', label: 'newer12' });

    view.gitGraphBuildMenuCtx(project, state, body, repo, null).onCompare('older');
    assert.deepEqual(capture.popups[0].hashes, ['older', 'newer']);
    assert.deepEqual(capture.popups[0].subjects, ['A', 'B']);
    assert.equal(state.detailsData, null, 'no record opens in the History');

    // Select for Compare again unticks it.
    view.gitGraphBuildMenuCtx(project, state, body, repo, null).onSelectForCompare('newer');
    assert.equal(state.checkedHashes.has('newer'), false);
  } finally { capture.restore(); }
});

test('Compare with an open record from its right-click menu: the record closes, the comparison opens', () => {
  const state = view.gitGraphState('proj-cmp-open-record');
  state.repositories = [{ path: '/repo', git: true }];
  state.selectedRepo = '/repo';
  state.rows = [{ hash: 'c', shortHash: 'ccc', subject: 'C' }, { hash: 'b', shortHash: 'bbb', subject: 'B' }, { hash: 'a', shortHash: 'aaa', subject: 'A' }];
  state.checkedHashes = new Set();
  state.selectedHash = 'a';
  state.detailsData = { mode: 'single', hash: 'a', files: [] };
  const capture = capturePopups();
  try {
    const ctx = view.gitGraphBuildMenuCtx({ id: 'proj-cmp-open-record' }, state, fakeElement(), { path: '/repo' }, null);
    assert.deepEqual(ctx.compareBase, { hash: 'a', label: 'aaa' });
    ctx.onCompare('c');
    assert.equal(state.detailsData, null);
    assert.equal(state.selectedHash, null);
    assert.deepEqual(capture.popups[0].hashes, ['a', 'c']);
    // The same commit: nothing to compare.
    state.selectedHash = 'b';
    assert.equal(view.gitGraphCompareWithSelected({ id: 'proj-cmp-open-record' }, state, fakeElement(), 'b'), false);
  } finally { capture.restore(); }
});

test('the inline panel is never taller than three quarters of what the table shows', () => {
  const state = view.gitGraphState('proj-fit');
  const props = {};
  const wrap = { clientHeight: 600, style: { setProperty: (name, value) => { props[name] = value; } } };
  view.gitGraphFitDetailsHeight(state, wrap);
  assert.equal(props['--gg-details-max'], '450px');
  view.gitGraphFitDetailsHeight(state, null); // no table: nothing to fit, no throw
});

test('painting the History again keeps the inline panel\'s files scrolled where they were, for the same record only', () => {
  const state = view.gitGraphState('proj-inline-scroll');
  state.detailsData = { mode: 'single', hash: 'abc' };
  const list = { scrollTop: 240 };
  const text = { scrollTop: 0 };
  const panel = { querySelector: (sel) => (sel === '.gg-file-tree' ? list : sel === '.gg-details-text' ? text : null) };
  const body = { querySelector: (sel) => (sel === '#gg-details-inline' ? panel : null) };
  const saved = view.gitGraphInlineScrolls(body, state);
  list.scrollTop = 0; // a fresh panel starts at the top
  view.gitGraphRestoreInlineScrolls(body, state, saved);
  assert.equal(list.scrollTop, 240);
  list.scrollTop = 0;
  state.detailsData = { mode: 'single', hash: 'other' };
  view.gitGraphRestoreInlineScrolls(body, state, saved);
  assert.equal(list.scrollTop, 0, 'another record starts at the top');
});

test('with two or more commits ticked there is no single base: Compare with follows the open record only', () => {
  const state = view.gitGraphState('proj-cmp-base');
  state.rows = [{ hash: 'c', shortHash: 'ccc' }, { hash: 'b', shortHash: 'bbb' }, { hash: 'a', shortHash: 'aaa' }];
  state.checkedHashes = new Set(['a', 'b']);
  state.selectedHash = null;
  assert.equal(view.gitGraphCompareBase(state), null);
  state.selectedHash = 'c';
  assert.deepEqual(view.gitGraphCompareBase(state), { hash: 'c', label: 'ccc' });
  state.selectedHash = '#uncommitted';
  assert.deepEqual(view.gitGraphCompareBase(state), { hash: '#uncommitted', label: 'Uncommitted Changes' });
});

test('every row starts with its checkbox, ticked when the commit is, before the graph', () => {
  const state = view.gitGraphState('proj-cmp-rows');
  state.checkedHashes = new Set(['b2']);
  const showCols = { date: false, author: false, commit: false };
  const ticked = view.gitGraphRowHtml({ hash: 'b2', kind: 'commit', subject: 's', refs: { heads: [], remotes: [], tags: [] } }, {}, state, showCols, 0);
  const plain = view.gitGraphRowHtml({ hash: 'a1', kind: 'commit', subject: 's', refs: { heads: [], remotes: [], tags: [] } }, {}, state, showCols, 1);
  assert.ok(ticked.indexOf('gg-cell-select') < ticked.indexOf('gg-cell-graph'));
  assert.match(ticked, /class="gg-select-box"[^>]*checked/);
  assert.match(ticked, /gg-row-checked/);
  assert.doesNotMatch(plain, /checked/);
  assert.match(view.gitGraphHeaderHtml(state), /<div class="gg-th gg-th-select" data-col="select"><\/div><div class="gg-th" data-col="graph"/);
});

test('a click in the first column ticks the row without opening it; elsewhere it opens', () => {
  const inCell = { closest: (sel) => (sel === '.gg-cell-select' ? {} : null) };
  const outside = { closest: () => null };
  assert.equal(view.gitGraphInSelectCell(inCell), true);
  assert.equal(view.gitGraphInSelectCell(outside), false);
  assert.equal(view.gitGraphInSelectCell(null), false);
});

test('the toolbar ends with a "•••" for the selection, and Compare once two are ticked', () => {
  const state = view.gitGraphState('proj-cmp-toolbar');
  state.rows = [{ hash: 'c' }, { hash: 'b' }, { hash: 'a' }];
  state.checkedHashes = new Set();
  let html = view.gitGraphControlBarHtml({ id: 'proj-cmp-toolbar' }, state);
  const buttons = (markup) => [...markup.matchAll(/<button[^>]*\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(buttons(html).at(-1), 'gg-select-menu-btn', 'the last button of the toolbar');
  assert.doesNotMatch(html, /gg-select-all-btn|gg-select-none-btn/);
  assert.doesNotMatch(html, /gg-selected-count/, 'no count while the selection is off');
  assert.doesNotMatch(html, /gg-compare-btn/);
  state.selecting = true;
  state.checkedHashes = new Set(['a', 'c', 'gone']);
  html = view.gitGraphControlBarHtml({ id: 'proj-cmp-toolbar' }, state);
  assert.match(html, /Compare 2/, 'a ticked commit no longer loaded does not count');
  assert.match(html, /2 selected/);
  assert.equal(buttons(html).at(-1), 'gg-select-menu-btn');
  assert.ok(html.indexOf('gg-terminal-btn') < html.indexOf('gg-selected-count'), 'the count goes with the "•••"');
});

test('the selection is off by default; its menu turns it on, then selects, inverts and cancels', () => {
  const state = view.gitGraphState('proj-cmp-select-menu');
  assert.equal(state.selecting, false);
  state.rows = [{ hash: 'c' }, { hash: 'b' }, { hash: 'a' }];
  const project = { id: 'proj-cmp-select-menu' };
  const body = fakeElement();
  const labels = (items) => items.filter(i => i.label).map(i => i.label);
  assert.deepEqual(labels(view.gitGraphSelectionMenuItems(project, state, body)), ['Enable Selection']);
  view.gitGraphSelectionMenuItems(project, state, body)[0].onClick();
  assert.equal(state.selecting, true);
  let items = view.gitGraphSelectionMenuItems(project, state, body);
  assert.deepEqual(labels(items), ['Select All', 'Deselect All', 'Invert Selection', 'Cancel Selection']);
  assert.equal(items.find(i => i.label === 'Deselect All').disabled, true);
  items.find(i => i.label === 'Select All').onClick();
  assert.deepEqual([...state.checkedHashes].sort(), ['a', 'b', 'c']);
  state.checkedHashes = new Set(['a']);
  view.gitGraphSelectionMenuItems(project, state, body).find(i => i.label === 'Invert Selection').onClick();
  assert.deepEqual([...state.checkedHashes].sort(), ['b', 'c']);
  view.gitGraphSelectionMenuItems(project, state, body).find(i => i.label === 'Cancel Selection').onClick();
  assert.equal(state.selecting, false);
  assert.equal(state.checkedHashes.size, 0);
});

test('Compare opens the popup on the ticked commits oldest first, or a window of their own; nothing outside 2 to 4', () => {
  const state = view.gitGraphState('proj-cmp-open');
  state.selectedRepo = '/repo';
  state.rows = [{ hash: '#uncommitted', kind: 'uncommitted' }, { hash: 'e', shortHash: 'eee' }, { hash: 'd', shortHash: 'ddd' }, { hash: 'c', shortHash: 'ccc' }, { hash: 'b', shortHash: 'bbb' }, { hash: 'a', shortHash: 'aaa' }];
  const project = { id: 'proj-cmp-open' };
  const popups = [];
  const windows = [];
  global.gitGraphShowComparePopup = (spec) => popups.push(spec);
  global.window = { api: { openGitCompareWindow: (...args) => { windows.push(args); return Promise.resolve(true); } } };
  try {
    state.checkedHashes = new Set(['#uncommitted', 'a', 'd']);
    const spec = view.gitGraphOpenCompare(project, state, { inWindow: false });
    assert.deepEqual(spec.hashes, ['a', 'd', '#uncommitted']);
    assert.deepEqual(spec.labels, ['aaa', 'ddd', 'Uncommitted']);
    assert.equal(popups.length, 1);
    view.gitGraphOpenCompare(project, state, { inWindow: true });
    assert.deepEqual(spec.subjects, ['', '', 'Uncommitted Changes']);
    assert.deepEqual(windows[0], ['proj-cmp-open', '/repo', ['a', 'd', '#uncommitted'], ['aaa', 'ddd', 'Uncommitted'], ['', '', 'Uncommitted Changes']]);

    state.checkedHashes = new Set(['a']);
    assert.equal(view.gitGraphOpenCompare(project, state, { inWindow: false }), null);
    state.checkedHashes = new Set(['a', 'b', 'c', 'd', 'e']);
    assert.equal(view.gitGraphOpenCompare(project, state, { inWindow: false }), null);
    assert.equal(popups.length, 1, 'no popup for 1 or 5 commits');
  } finally {
    global.gitGraphShowComparePopup = compareModule.gitGraphShowComparePopup;
  }
});

// === Commit-details file list reuses #98's tree builder ===

test('gitGraphFileListHtml (tree mode) builds folder rows via buildGitChangeTree/gitTreeRows and leaf rows carry the security-fixed escapeAttr path attribute', () => {
  const files = [
    { path: 'src/app/a.js', status: 'modified', insertions: 1, deletions: 0 },
    { path: 'src/app/b"onload=alert(1)//.js', status: 'added', insertions: 2, deletions: 0 },
  ];
  const html = view.gitGraphFileListHtml(files, { fileViewType: 'tree', collapsedFolders: new Set() });
  assert.match(html, /gg-tree-folder/);
  // The hostile text may still appear as inert, already-escaped text content
  // (safe); what must never happen is the quote closing an attribute early.
  assert.doesNotMatch(html, /file-path="[^"]*" onload=/);
  assert.match(html, /data-gg-file-path="src\/app\/b&quot;onload=alert\(1\)\/\/\.js"/);
});

test('gitGraphFileListHtml (list mode) shows the full relative path, not just the basename', () => {
  const files = [{ path: 'src/app/a.js', status: 'modified' }];
  const html = view.gitGraphFileListHtml(files, { fileViewType: 'list', collapsedFolders: new Set() });
  assert.match(html, />src\/app\/a\.js</);
});

// === Commit body: URL auto-linking never lets a quote break out of the href ===

test('gitGraphLinkifyBody auto-links a bare URL and escapes the rest', () => {
  const html = view.gitGraphLinkifyBody('see https://example.com for details');
  assert.match(html, /<a class="gg-link"[^>]*href="https:\/\/example\.com"[^>]*>https:\/\/example\.com<\/a>/);
});

test('gitGraphLinkifyBody never lets a quote character in the commit body break out of the href attribute', () => {
  const hostile = 'see https://x" onmouseover="fetch(\'https://evil/\')';
  const html = view.gitGraphLinkifyBody(hostile);
  const firstTag = /<a\b[^>]*>/.exec(html);
  assert.ok(firstTag, 'expected the first https:// match to still be linkified');
  assert.doesNotMatch(firstTag[0], /onmouseover/, 'the quote must end the href, not open a live attribute inside the <a> tag');
  assert.match(firstTag[0], /^<a class="gg-link" data-gg-kind="link" href="https:\/\/x" target="_blank" rel="noopener">$/);
});

test('gitGraphSingleCommitHeaderHtml escapes a hostile subject/author rather than trusting repo content as markup', () => {
  const commit = {
    hash: 'abc', parents: [], subject: '<img src=x onerror=alert(1)>', authorName: '<b>Eve</b>', authorEmail: 'eve@example.com',
    authorDate: '2024-01-01T00:00:00Z', commitDate: '2024-01-01T00:00:00Z', committerName: 'Eve', body: '',
  };
  const html = view.gitGraphSingleCommitHeaderHtml(commit, 'commit');
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /<b>Eve/);
});

// === Auto-refresh watcher: bound once, resolves the current body fresh ===
//
// gitGraphEnsureWatcherBound is a module-load singleton (see its own comment
// in project-git-graph-view.js) — it only ever runs its registration body
// once per process. To exercise that "once" behavior in isolation, this test
// loads a fresh copy of the module (dropping it from require's cache first)
// rather than relying on whichever earlier test in this file happened to
// trigger the real registration first.

test('gitGraphEnsureWatcherBound binds the repo-change listener once and repaints into the CURRENT #git-workspace-view, not whichever body was live when it first bound', async () => {
  const modulePath = path.join(__dirname, '../public/project-git-graph-view.js');
  delete require.cache[modulePath];

  let bindCount = 0;
  let watcherCallback = null;
  const bodyFromFirstRender = fakeElement();
  const bodyAfterTabSwitch = fakeElement();
  let currentBody = bodyFromFirstRender;

  global.document = {
    addEventListener() {}, removeEventListener() {},
    getElementById: (id) => (id === 'git-workspace-view' ? currentBody : null),
  };
  global.window = {
    api: {
      onGitGraphRepoChanged: (cb) => { watcherCallback = cb; bindCount++; },
      getProjectGitGraph: () => Promise.resolve({ ok: true, commits: [], refs: { heads: [], remotes: [], tags: [] }, hasMore: false }),
    },
  };
  const project = { id: 'proj-watcher-rebind' };
  global.selectedProject = () => project;
  global.projectTab = () => 'git'; global.projectGitView = () => 'history';

  const freshView = require(modulePath);
  try {
    const state = freshView.gitGraphState(project.id);
    state.repositories = [{ path: '/repo', git: true }];
    state.selectedRepo = '/repo';

    // Simulating the tab being opened, then left and reopened (renderProjectGitGraphTab
    // calls this on every render): only the FIRST call may actually register.
    freshView.gitGraphEnsureWatcherBound();
    freshView.gitGraphEnsureWatcherBound();
    freshView.gitGraphEnsureWatcherBound();
    assert.equal(bindCount, 1, 'a second/third render must not add a second listener');
    assert.equal(typeof watcherCallback, 'function');

    // The tab's own #ws-body element gets recreated on a tab switch (it is
    // never removed, per gitGraphStillActive's own reasoning) — simulate
    // that by pointing document.getElementById('ws-body') at a new element,
    // the way the real DOM would after the user left and came back.
    bodyFromFirstRender.innerHTML = 'untouched-by-a-later-event';
    currentBody = bodyAfterTabSwitch;

    watcherCallback('/repo');
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(bodyFromFirstRender.innerHTML, 'untouched-by-a-later-event', 'the stale first-render body must never be repainted into');
    assert.match(bodyAfterTabSwitch.innerHTML, /gg-tab-shell/, 'the watcher must resolve and repaint into the CURRENT #git-workspace-view');
  } finally {
    delete require.cache[modulePath];
  }
});

// === File-status letter ===

test('every file in the commit details shows its status letter', () => {
  assert.equal(render.gitGraphFileStatusGlyph('added'), 'A');
  assert.equal(render.gitGraphFileStatusGlyph('modified'), 'M');
  assert.equal(render.gitGraphFileStatusGlyph('deleted'), 'D');
  assert.equal(render.gitGraphFileStatusGlyph('renamed'), 'R');
  const row = view.gitGraphFileRowHtml({ path: 'src/a.js', status: 'deleted' }, { name: 'a.js' });
  assert.match(row, /<span class="gg-file-status gg-file-status-deleted">D<\/span>/);
});

// === Code Review file-list styling ===

test('gitGraphFileRowHtml bolds a file only while a review is active and that file is still unreviewed', () => {
  const file = { path: 'a.js', status: 'modified', insertions: 1, deletions: 0 };
  const noReview = view.gitGraphFileRowHtml(file, {});
  assert.doesNotMatch(noReview, /gg-file-unreviewed/);
  const activeUnreviewed = view.gitGraphFileRowHtml(file, { codeReview: { reviewedPaths: new Set() } });
  assert.match(activeUnreviewed, /gg-file-unreviewed/);
  const activeReviewed = view.gitGraphFileRowHtml(file, { codeReview: { reviewedPaths: new Set(['a.js']) } });
  assert.doesNotMatch(activeReviewed, /gg-file-unreviewed/);
});

test('gitGraphFileRowHtml marks the most-recently-viewed file with the eye indicator', () => {
  const file = { path: 'a.js', status: 'modified' };
  assert.doesNotMatch(view.gitGraphFileRowHtml(file, {}), /gg-file-eye/);
  assert.match(view.gitGraphFileRowHtml(file, { lastViewedFilePath: 'a.js' }), /gg-file-eye/);
});

// === ctx.codeReview wiring (populates the menu items git-graph-menus.js already builds) ===

test('gitGraphBuildMenuCtx exposes the active Code Review (or null) and a working onMarkFileReviewed callback', () => {
  const state = view.gitGraphState('proj-codereview-ctx-1');
  state.repositories = [{ path: '/repo', git: true }];
  state.selectedRepo = '/repo';
  state.rows = [];
  const project = { id: 'proj-codereview-ctx-1' };
  const body = fakeElement();
  const repo = { path: '/repo' };

  const ctxNoReview = view.gitGraphBuildMenuCtx(project, state, body, repo, null);
  assert.equal(ctxNoReview.codeReview, null);

  state.codeReview = { key: 'abc', reviewedPaths: new Set(['a.js']) };
  const ctxWithReview = view.gitGraphBuildMenuCtx(project, state, body, repo, null);
  assert.equal(ctxWithReview.codeReview.key, 'abc');
  assert.ok(ctxWithReview.codeReview.reviewedPaths.has('a.js'));
  assert.equal(typeof ctxWithReview.onMarkFileReviewed, 'function');
});

// === Inline Commit Details open under the clicked row and stay in view ===

function inlineDetailsState(id) {
  const state = view.gitGraphState(id);
  state.repositories = [{ path: '/repo', git: true }];
  state.selectedRepo = '/repo';
  state.rows = [
    { hash: 'c3', kind: 'commit', parents: ['c2'], subject: 'third' },
    { hash: 'c2', kind: 'commit', parents: ['c1'], subject: 'second' },
    { hash: 'c1', kind: 'commit', parents: [], subject: 'first' },
  ];
  state.layout = state.rows.map(() => ({ lane: 0, colorIndex: 0, edges: [] }));
  state.detailsLocation = 'inline';
  return state;
}

/** Index of each row and of the inline panel in the rows markup. */
function inlineOrder(html) {
  return [...html.matchAll(/data-gg-hash="(c\d)" data-row-index|id="gg-details-inline"/g)].map(m => m[1] || 'details');
}

test('the inline Commit Details sit right under the clicked row, not after the last loaded one', () => {
  const state = inlineDetailsState('proj-inline-1');
  state.selectedHash = 'c2';
  state.detailsData = { mode: 'single', hash: 'c2', kind: 'commit', commit: null, files: [] };
  assert.deepEqual(inlineOrder(view.gitGraphRowsHtml({ id: 'proj-inline-1' }, state)), ['c3', 'c2', 'details', 'c1']);
});

test('a comparison opens under the row clicked first, and a commit no longer loaded still shows its details at the end', () => {
  const state = inlineDetailsState('proj-inline-2');
  state.selectedHash = 'c3';
  state.compareHash = 'c1';
  state.detailsData = { mode: 'compare', fromHash: 'c1', toHash: 'c3', files: [] };
  assert.deepEqual(inlineOrder(view.gitGraphRowsHtml({ id: 'proj-inline-2' }, state)), ['c3', 'details', 'c2', 'c1']);

  state.selectedHash = 'gone';
  state.detailsData = { mode: 'single', hash: 'gone', kind: 'commit', commit: null, files: [] };
  assert.deepEqual(inlineOrder(view.gitGraphRowsHtml({ id: 'proj-inline-2' }, state)), ['c3', 'c2', 'c1', 'details']);
});

test('opening, loading and closing the inline details never jumps the table back to the top', async () => {
  const state = inlineDetailsState('proj-inline-3');
  const project = { id: 'proj-inline-3' };
  const body = fakeScrollBody();
  global.window = { api: { getGitGraphCommitDetail: () => Promise.resolve({ ok: true, commit: { hash: 'c2', parents: ['c1'] }, files: [] }) } };
  body.querySelector('.gg-table-wrap').scrollTop = 400;

  view.gitGraphOpenDetails(project, state, body, state.rows[1]);
  assert.equal(body.querySelector('.gg-table-wrap').scrollTop, 400, 'the loading paint keeps the scroll position');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.detailsLoading, false);
  assert.equal(body.querySelector('.gg-table-wrap').scrollTop, 400, 'the loaded paint keeps the scroll position');

  view.gitGraphCloseDetails(project, state, body);
  assert.equal(body.querySelector('.gg-table-wrap').scrollTop, 400, 'closing keeps the scroll position');
});

/** A wrap/row/panel trio with fixed geometry, in the wrap's own coordinates. */
function centeringFixture({ scrollTop, clientHeight, headHeight, rowTop, rowHeight, panelHeight }) {
  const wrap = {
    scrollTop, clientHeight,
    getBoundingClientRect: () => ({ top: 100 }),
    querySelector: (sel) => (sel === '.gg-thead' ? { offsetHeight: headHeight } : null),
  };
  const at = (top, height) => () => ({ top: 100 + top - wrap.scrollTop, bottom: 100 + top + height - wrap.scrollTop });
  const row = { classList: { contains: (c) => c === 'gg-row' }, getBoundingClientRect: at(rowTop, rowHeight) };
  const panel = {
    previousElementSibling: row,
    closest: (sel) => (sel === '.gg-table-wrap' ? wrap : null),
    getBoundingClientRect: at(rowTop + rowHeight, panelHeight),
  };
  return { wrap, panel };
}

test('auto-center waits for the loaded details, then centers the row and its panel inside the table only', () => {
  const state = inlineDetailsState('proj-inline-4');
  const { wrap, panel } = centeringFixture({ scrollTop: 0, clientHeight: 600, headHeight: 30, rowTop: 1000, rowHeight: 24, panelHeight: 200 });
  state.detailsJustOpened = true;
  state.detailsLoading = true;
  view.gitGraphMaybeAutoCenterDetails(state, panel);
  assert.equal(wrap.scrollTop, 0, 'a "Loading…" placeholder is not worth scrolling to');
  assert.equal(state.detailsJustOpened, true);

  state.detailsLoading = false;
  view.gitGraphMaybeAutoCenterDetails(state, panel);
  // 570px visible under the 30px header, a 224px block: (570 - 224) / 2 = 173 above it.
  assert.equal(wrap.scrollTop, 1000 - 30 - 173);
  assert.equal(state.detailsJustOpened, false, 'only once per open');

  const before = wrap.scrollTop;
  view.gitGraphMaybeAutoCenterDetails(state, panel);
  assert.equal(wrap.scrollTop, before, 'a later repaint of the same open panel leaves the scroll alone');
});

test('a panel taller than the table puts its row at the top; with auto-center off it only scrolls what is out of view', () => {
  const tall = centeringFixture({ scrollTop: 0, clientHeight: 600, headHeight: 30, rowTop: 1000, rowHeight: 24, panelHeight: 900 });
  const state = inlineDetailsState('proj-inline-5');
  state.detailsJustOpened = true;
  view.gitGraphMaybeAutoCenterDetails(state, tall.panel);
  assert.equal(tall.wrap.scrollTop, 1000 - 30);

  state.autoCenterDetails = false;
  const visible = centeringFixture({ scrollTop: 900, clientHeight: 600, headHeight: 30, rowTop: 1000, rowHeight: 24, panelHeight: 200 });
  state.detailsJustOpened = true;
  view.gitGraphMaybeAutoCenterDetails(state, visible.panel);
  assert.equal(visible.wrap.scrollTop, 900, 'already fully in view: no scroll');

  const below = centeringFixture({ scrollTop: 600, clientHeight: 600, headHeight: 30, rowTop: 1000, rowHeight: 24, panelHeight: 200 });
  state.detailsJustOpened = true;
  view.gitGraphMaybeAutoCenterDetails(state, below.panel);
  assert.equal(below.wrap.scrollTop, 1224 - 600, 'just enough for the bottom of the panel to show');
});

test('beside an inline panel a lane change still bends within one row, then the line runs straight', () => {
  const rows = [{ hash: 'child', kind: 'commit', parents: ['parent'] }, { hash: 'parent', kind: 'commit', parents: [] }];
  const layout = [
    { lane: 1, colorIndex: 0, edges: [{ parentHash: 'parent', toLane: 0, viaLane: 1, style: 'same-lane' }] },
    { lane: 0, colorIndex: 0, edges: [] },
  ];
  const pathOf = (svg) => /<path d="([^"]+)"/.exec(svg)[1];
  // Rows 30px tall, side by side: one curve across the row gap, as always.
  assert.doesNotMatch(pathOf(render.gitGraphRenderGraphSvg(rows, layout, { rowY: [15, 45], height: 60, bendHeight: 30 })), / L/);

  // A 200px panel under the child: straight down its own lane, then one row's bend.
  const d = pathOf(render.gitGraphRenderGraphSvg(rows, layout, { rowY: [15, 245], height: 260, bendHeight: 30 }));
  const lane = (n) => render.GG_LANE_WIDTH / 2 + n * render.GG_LANE_WIDTH;
  assert.equal(d, `M${lane(1)} 15 L${lane(1)} 45 L${lane(1)} 215 C${lane(1)} 230, ${lane(0)} 230, ${lane(0)} 245`);
});

test('Tree/List and Code Review share one bar above the files, the files on the left and the commit text on the right', () => {
  const state = inlineDetailsState('proj-inline-7');
  state.detailsData = { mode: 'single', hash: 'c2', kind: 'commit', commit: { hash: 'c2', parents: ['c1'] }, files: [] };
  const html = view.gitGraphDetailsBodyHtml(state);
  const bar = /<div class="gg-details-files-bar">([\s\S]*?)<\/div>\s*<div class="gg-empty-row">/.exec(html);
  assert.ok(bar, 'the bar sits right above the file list');
  assert.match(bar[1], /data-view="tree"/);
  assert.match(bar[1], /data-view="list"/);
  assert.match(bar[1], /Start Code Review/);
  assert.ok(html.indexOf('gg-details-files') < html.indexOf('gg-details-side'), 'the files come first, on the left');
  assert.ok(html.indexOf('gg-details-side') < html.indexOf('gg-details-text'), 'the commit text is on the right');
  assert.doesNotMatch(html, /gg-details-has-file|gg-details-diff/, 'no file pane until a file is opened');
});

// === A file open in the record, under the commit's text ===

function fileRecordState(id) {
  const state = inlineDetailsState(id);
  state.selectedHash = 'c2';
  state.headHash = 'c3';
  state.detailsLoading = false;
  state.detailsData = {
    mode: 'single', hash: 'c2', kind: 'commit',
    commit: { hash: 'c2', shortHash: 'c2short', subject: 'second', parents: ['c1'] },
    files: [{ path: 'src/a.js', status: 'modified' }, { path: 'src/new.js', oldPath: 'src/old.js', status: 'renamed' }],
  };
  return state;
}

/** window.api recording every call, answering file reads with two sides. */
function fileApi(calls) {
  const record = (name) => (...args) => { calls.push([name, ...args]); return Promise.resolve(name === 'getGitGraphFileAtRevision' ? { ok: true, content: 'at rev' } : { ok: true, oldContent: 'old', newContent: 'new' }); };
  return { api: { getGitGraphFileDiffBetween: record('getGitGraphFileDiffBetween'), getGitGraphFileAtRevision: record('getGitGraphFileAtRevision'), openGitFileWindow: record('openGitFileWindow') } };
}

test('a click on the open commit closes its record and it stays closed; the second click of a double-click leaves it open', () => {
  const state = fileRecordState('proj-toggle-1');
  const project = { id: 'proj-toggle-1' };
  const body = fakeScrollBody();
  const el = { dataset: { ggHash: 'c2' } };
  view.gitGraphHandleRowClick(project, state, body, el, { detail: 2 });
  assert.equal(state.detailsData.hash, 'c2', 'a double-click (checkout) does not close it');
  view.gitGraphHandleRowClick(project, state, body, el, { detail: 1 });
  assert.equal(state.detailsData, null, 'clicked again, the record closes');
  assert.equal(state.selectedHash, null);
});

test('a click on another commit opens that one instead', () => {
  const state = fileRecordState('proj-toggle-2');
  const project = { id: 'proj-toggle-2' };
  const body = fakeScrollBody();
  global.window = { api: { getGitGraphCommitDetail: () => new Promise(() => {}) } };
  view.gitGraphHandleRowClick(project, state, body, { dataset: { ggHash: 'c1' } }, { detail: 1 });
  assert.equal(state.detailsData.hash, 'c1');
  assert.equal(state.selectedHash, 'c1');
});

test('a file clicked in the record opens under the commit text, not over the window, with Expand and a window of its own', async () => {
  const state = fileRecordState('proj-file-1');
  const project = { id: 'proj-file-1' };
  const body = fakeScrollBody();
  const calls = [];
  global.window = fileApi(calls);
  const created = [];
  global.document = { getElementById: () => null, createElement: () => { const el = fakeElement(); created.push(el); return el; }, body: { appendChild() {} } };
  try {
    const file = view.gitGraphOpenFileDiff(project, state, body, { path: '/repo' }, 'src/a.js');
    assert.equal(state.openFile, file);
    assert.deepEqual([file.fromRev, file.toRev, file.kind], ['c2^', 'c2', 'diff']);
    assert.equal(state.lastViewedFilePath, 'src/a.js');
    assert.equal(created.length, 0, 'no overlay');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls[0], ['getGitGraphFileDiffBetween', 'proj-file-1', '/repo', 'c2^', 'c2', 'src/a.js']);
    assert.equal(file.loading, false);

    const html = view.gitGraphDetailsBodyHtml(state);
    assert.match(html, /gg-details-has-file/);
    assert.ok(html.indexOf('gg-details-text') < html.indexOf('gg-details-diff'), 'the file sits under the commit text');
    assert.match(html, /id="gg-file-expand"/);
    assert.match(html, /id="gg-file-window"/);
    assert.match(html, /class="gg-file-row gg-file-row-open" data-gg-kind="file" data-gg-file-path="src\/a\.js"/);

    assert.equal(view.gitGraphExpandOpenFile(state), true, 'Expand opens it over the window');
    assert.ok(created.length > 0);
    assert.equal(calls.length, 1, 'with what was already read');
  } finally { delete global.document; }
});

test('a renamed file is read under its old path on the old side; the menu opens the file at its revision and against the working file', async () => {
  const state = fileRecordState('proj-file-2');
  const project = { id: 'proj-file-2' };
  const body = fakeScrollBody();
  const calls = [];
  global.window = fileApi(calls);
  view.gitGraphOpenFileDiff(project, state, body, { path: '/repo' }, 'src/new.js');
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(calls.some(c => c[0] === 'getGitGraphFileAtRevision' && c[3] === 'c2^' && c[4] === 'src/old.js'));
  assert.equal(state.openFile.oldPath, 'src/old.js');

  calls.length = 0;
  const atRev = view.gitGraphViewFileAtRevision(project, state, body, { path: '/repo' }, { path: 'src/a.js' });
  assert.deepEqual([atRev.kind, atRev.toRev], ['revision', 'c2']);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls[0], ['getGitGraphFileAtRevision', 'proj-file-2', '/repo', 'c2', 'src/a.js']);

  const working = view.gitGraphOpenFileDiff(project, state, body, { path: '/repo' }, 'src/a.js', { forceWorkingTree: true });
  assert.deepEqual([working.kind, working.toRev], ['working', null]);
  await new Promise(resolve => setImmediate(resolve));
});

test('Uncommitted Changes are read from HEAD to the working tree', () => {
  const state = fileRecordState('proj-file-3');
  state.detailsData = { mode: 'single', hash: '#uncommitted', kind: 'uncommitted', files: [{ path: 'x.js', status: 'modified' }] };
  assert.deepEqual(view.gitGraphFileRevs(state, 'diff'), { fromRev: 'c3', toRev: null });
  assert.equal(view.gitGraphFileRevs(state, 'revision'), null, 'no revision to show for the working tree');
  state.headHash = null;
  assert.deepEqual(view.gitGraphFileRevs(state, 'diff'), { fromRev: 'HEAD', toRev: null });
});

test('the window button opens the file in a window of its own, with its commit for the header', async () => {
  const state = fileRecordState('proj-file-4');
  const project = { id: 'proj-file-4' };
  const body = fakeScrollBody();
  const calls = [];
  global.window = fileApi(calls);
  assert.equal(view.gitGraphOpenFileWindow(project, state), null, 'nothing open, nothing to show');
  view.gitGraphOpenFileDiff(project, state, body, { path: '/repo' }, 'src/a.js');
  const spec = view.gitGraphOpenFileWindow(project, state);
  assert.deepEqual(calls.find(c => c[0] === 'openGitFileWindow'), ['openGitFileWindow', 'proj-file-4', '/repo', {
    repo: '/repo', path: 'src/a.js', oldPath: null, status: 'modified', kind: 'diff',
    fromRev: 'c2^', toRev: 'c2', label: 'c2short', subject: 'second',
  }]);
  assert.equal(spec.label, 'c2short');
  await new Promise(resolve => setImmediate(resolve));
});

test('the open file closes with its ×, with its record, and when another record opens', async () => {
  const state = fileRecordState('proj-file-5');
  const project = { id: 'proj-file-5' };
  const body = fakeScrollBody();
  global.window = fileApi([]);
  view.gitGraphOpenFileDiff(project, state, body, { path: '/repo' }, 'src/a.js');
  view.gitGraphCloseOpenFile(project, state, body);
  assert.equal(state.openFile, null);
  assert.doesNotMatch(view.gitGraphDetailsBodyHtml(state), /gg-details-diff/);

  view.gitGraphOpenFileDiff(project, state, body, { path: '/repo' }, 'src/a.js');
  view.gitGraphCloseDetails(project, state, body);
  assert.equal(state.openFile, null);

  state.detailsData = fileRecordState('proj-file-5b').detailsData;
  view.gitGraphOpenFileDiff(project, state, body, { path: '/repo' }, 'src/a.js');
  global.window.api.getGitGraphCommitDetail = () => new Promise(() => {});
  view.gitGraphOpenDetails(project, state, body, state.rows[2]);
  assert.equal(state.openFile, null);
  await new Promise(resolve => setImmediate(resolve));
});

test('drawing the panel again puts the open file\'s viewer back as it was instead of building it again', () => {
  const state = fileRecordState('proj-file-6');
  const key = `${'single:c2::'}\ndiff\nsrc/a.js`;
  state.openFile = { key, detailsKey: 'single:c2::', kind: 'diff', path: 'src/a.js', loading: false, result: { ok: true, oldContent: 'a', newContent: 'b' } };
  const scroller = { scrollTop: 120, scrollLeft: 4 };
  let removed = false;
  const mounted = { ggMounted: true, ggFileKey: key, querySelectorAll: () => [scroller], remove() { removed = true; } };
  view.gitGraphKeepFileView({ querySelector: () => mounted }, state);
  assert.ok(removed, 'taken out before the panel is drawn again');
  assert.equal(state.keptFileView.host, mounted);

  scroller.scrollTop = 0; // as a node taken out of the page and put back
  let placed = null;
  const slot = { replaceWith(node) { placed = node; } };
  view.gitGraphPlaceFileView({ querySelector: (sel) => (sel === '#gg-inline-diff-body' ? slot : null) }, state);
  assert.equal(placed, mounted, 'the same viewer goes back in');
  assert.equal(scroller.scrollTop, 120, 'scrolled where it was');
  assert.equal(state.keptFileView, null);

  // A viewer for another file is not kept.
  view.gitGraphKeepFileView({ querySelector: () => ({ ...mounted, ggFileKey: 'other' }) }, state);
  assert.equal(state.keptFileView, null);
});

test('a file window shows the file\'s commit and path, then its diff', async () => {
  const calls = [];
  global.window = fileApi(calls);
  const slot = fakeElement();
  const host = { innerHTML: '', querySelector: () => slot };
  const file = await view.gitGraphRenderFileWindow(host, 'proj-file-7', {
    repo: '/repo', path: 'src/a.js', kind: 'diff', fromRev: 'c2^', toRev: 'c2', status: 'modified', label: 'c2short', subject: 'second',
  });
  assert.match(host.innerHTML, /c2short/);
  assert.match(host.innerHTML, /second/);
  assert.match(host.innerHTML, /src\/a\.js/);
  assert.match(host.innerHTML, /gg-file-in-window/);
  assert.deepEqual(calls[0], ['getGitGraphFileDiffBetween', 'proj-file-7', '/repo', 'c2^', 'c2', 'src/a.js']);
  assert.equal(file.loading, false);
  assert.equal(file.error, null);
});

test('every record opens in the Tree view, even after List was chosen on the one before', async () => {
  const state = inlineDetailsState('proj-inline-8');
  const project = { id: 'proj-inline-8' };
  const body = fakeScrollBody();
  global.window = { api: { getGitGraphCommitDetail: () => Promise.resolve({ ok: true, commit: { hash: 'c2', parents: ['c1'] }, files: [] }) } };
  state.fileViewType = 'list';
  view.gitGraphOpenDetails(project, state, body, state.rows[1]);
  assert.equal(state.fileViewType, 'tree');
  await new Promise(resolve => setImmediate(resolve));
  // The "File list layout" setting is still the default when set to List.
  state.globalPrefs = { fileViewType: 'list' };
  view.gitGraphOpenDetails(project, state, body, state.rows[2]);
  assert.equal(state.fileViewType, 'list');
  await new Promise(resolve => setImmediate(resolve));
});

test('the Uncommitted Changes node and its line are grey, not the lane colour', () => {
  const rows = [
    { hash: '#uncommitted', kind: 'uncommitted', parents: ['head'] },
    { hash: 'head', kind: 'commit', parents: [] },
  ];
  const layout = [
    { lane: 0, colorIndex: 0, edges: [{ parentHash: 'head', toLane: 0 }] },
    { lane: 0, colorIndex: 0, edges: [] },
  ];
  const svg = render.gitGraphRenderGraphSvg(rows, layout, { palette: ['#00ff00'] });
  const grey = render.GG_UNCOMMITTED_COLOR;
  assert.match(svg, new RegExp(`<path [^>]*stroke="${grey}"`));
  assert.match(svg, new RegExp(`<circle [^>]*stroke="${grey}"[^>]*gg-node-uncommitted`));
  assert.match(svg, /<circle [^>]*fill="#00ff00"[^>]*gg-node-normal/, 'the commit below keeps its lane colour');
});

test('folding a folder in the Commit Details hides its files', () => {
  const state = inlineDetailsState('proj-inline-6');
  state.selectedHash = 'c2';
  state.fileViewType = 'tree';
  state.detailsData = { mode: 'single', hash: 'c2', kind: 'commit', commit: null, files: [
    { path: 'src/a.js', status: 'M', additions: 1, deletions: 0 },
    { path: 'README.md', status: 'M', additions: 1, deletions: 0 },
  ] };
  const shown = () => [...view.gitGraphRowsHtml({ id: 'proj-inline-6' }, state).matchAll(/data-gg-file-path="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(shown().sort(), ['README.md', 'src/a.js']);
  state.collapsedFolders.add('src');
  assert.deepEqual(shown(), ['README.md']);
});

// === A History of several repositories ===
//
// More than one repository ticked in the tabs makes one merged table: a slice
// of data per repository, rows named "<tag>:<hash>", a Repository column. The
// tests below use made-up repositories, and `window.api` stubs keyed by the
// repository asked about.

const GG_API = '/code/api';
const GG_WEB = '/code/web';
const GG_DOCS = '/code/docs';
const ggNoRefs = () => ({ heads: [], remotes: [], tags: [] });

function ggCommit(hash, date, parents = [], extra = {}) {
  return { hash, shortHash: hash.slice(0, 7), parents, authorName: 'Ada', authorEmail: 'ada@example.com', authorDate: date, commitDate: date, subject: `Commit ${hash}`, refs: ggNoRefs(), ...extra };
}

/** A History state showing `paths` (the first is the primary). */
function ggMulti(id, paths = [GG_API, GG_WEB]) {
  const state = view.gitGraphState(id);
  state.repositories = [GG_API, GG_WEB, GG_DOCS].map(p => ({ path: p, git: true }));
  state.selectedRepo = paths[0];
  state.selectedRepos = [...paths];
  return { state, project: { id, folders: [GG_API, GG_WEB, GG_DOCS].map(p => ({ path: p })) } };
}

/** The slices of the shown repositories, filled with `data` ({ path: fields }), and the merged rows computed. */
function ggFill(state, data) {
  view.gitGraphSyncSlices(state, view.gitGraphShownRepos(state));
  for (const [repoPath, fields] of Object.entries(data)) Object.assign(state.slices.get(repoPath), fields);
  view.gitGraphRecomputeLayout(state);
  return state;
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('a row key names its repository and round-trips; a plain hash has no tag', () => {
  assert.equal(render.gitGraphRepoKey('r1', 'abc'), 'r1:abc');
  assert.deepEqual(render.gitGraphSplitKey('r1:abc'), { tag: 'r1', sha: 'abc' });
  assert.deepEqual(render.gitGraphSplitKey('r12:#uncommitted'), { tag: 'r12', sha: '#uncommitted' });
  assert.deepEqual(render.gitGraphSplitKey('abc'), { tag: null, sha: 'abc' });
  assert.deepEqual(render.gitGraphSplitKey('#uncommitted'), { tag: null, sha: '#uncommitted' });
  assert.equal(render.gitGraphPlainHash('r3:abc'), 'abc');
  assert.equal(render.gitGraphPlainHash('abc'), 'abc');
  const rows = render.gitGraphNamespaceRows([
    { hash: '#uncommitted', parents: ['h'], kind: 'uncommitted' },
    { hash: 's', parents: ['h'], kind: 'stash' },
    { hash: 'h', parents: [] },
  ], 'r0', GG_API);
  assert.deepEqual(rows.map(r => r.hash), ['r0:#uncommitted', 'r0:s', 'r0:h']);
  assert.deepEqual(rows.map(r => r.parents), [['r0:h'], ['r0:h'], []]);
  assert.deepEqual(rows.map(r => r.sha), ['#uncommitted', 's', 'h']);
  assert.ok(rows.every(r => r.repoPath === GG_API && r.repoTag === 'r0'));
  assert.deepEqual(rows.map(r => render.gitGraphSplitKey(r.hash).sha), ['#uncommitted', 's', 'h'], 'the key goes back to the hash git knows');
});

test('merging repositories: the same hash twice, both Uncommitted rows on top, a tail held below the frontier', () => {
  const same = ggCommit('aaaa111', '2024-03-01T00:00:00Z');
  const slice = (tag, path, rawCommits, extra) => ({ tag, path, rawCommits, stashes: [], uncommitted: { changeCount: 1 }, headHash: rawCommits[0].hash, hasMore: false, ...extra });
  const api = [ggCommit('a2', '2024-03-05T00:00:00Z', ['aaaa111']), same];
  const web = [ggCommit('b2', '2024-03-04T00:00:00Z', ['aaaa111']), ggCommit('b1', '2024-03-03T00:00:00Z', ['aaaa111']), { ...same }];

  const all = render.gitGraphMergeSlices([slice('r0', GG_API, api), slice('r1', GG_WEB, web)], 'date');
  assert.deepEqual(all.rows.map(r => r.hash), ['r0:#uncommitted', 'r1:#uncommitted', 'r0:a2', 'r1:b2', 'r1:b1', 'r0:aaaa111', 'r1:aaaa111']);
  assert.deepEqual(all.rows.filter(r => r.kind === 'uncommitted').map(r => r.sha), ['#uncommitted', '#uncommitted']);
  assert.deepEqual(all.rows.find(r => r.hash === 'r1:#uncommitted').parents, ['r1:b2'], 'each Uncommitted row hangs off its own repository\'s HEAD');
  assert.equal(all.hasMore, false);
  assert.deepEqual(all.held, { r0: 0, r1: 0 });

  // api has more to load and is used up: web's last commit waits (it could come after something api has not loaded).
  const frontier = render.gitGraphMergeSlices([slice('r0', GG_API, api, { hasMore: true }), slice('r1', GG_WEB, web)], 'date');
  assert.deepEqual(frontier.rows.map(r => r.hash), ['r0:#uncommitted', 'r1:#uncommitted', 'r0:a2', 'r1:b2', 'r1:b1', 'r0:aaaa111']);
  assert.deepEqual(frontier.held, { r0: 0, r1: 1 });
  assert.equal(frontier.hasMore, true);
  assert.deepEqual(frontier.lists, [{ key: 'r0', hasMore: true }, { key: 'r1', hasMore: false }]);
});

test('the author-date order ranks rows by their author date', () => {
  const a = { ...ggCommit('a1', '2024-01-01T00:00:00Z'), authorDate: '2024-06-01T00:00:00Z' };
  const b = ggCommit('b1', '2024-03-01T00:00:00Z');
  const slices = [
    { tag: 'r0', path: GG_API, rawCommits: [a], stashes: [], uncommitted: null, headHash: 'a1', hasMore: false },
    { tag: 'r1', path: GG_WEB, rawCommits: [b], stashes: [], uncommitted: null, headHash: 'b1', hasMore: false },
  ];
  assert.deepEqual(render.gitGraphMergeSlices(slices, 'date').rows.map(r => r.hash), ['r1:b1', 'r0:a1']);
  assert.deepEqual(render.gitGraphMergeSlices(slices, 'author-date').rows.map(r => r.hash), ['r0:a1', 'r1:b1']);
});

test('which repositories are shown: the selected ones in the order of the tabs, the primary alone otherwise', () => {
  const { state } = ggMulti('proj-shown-1', [GG_DOCS, GG_API]);
  assert.deepEqual(view.gitGraphShownRepos(state).map(r => r.path), [GG_API, GG_DOCS], 'the order of the tabs, not of the clicks');
  assert.equal(view.gitGraphIsMulti(state), true);
  assert.equal(view.gitGraphRepoTag(state, GG_DOCS), 'r2');
  assert.equal(view.gitGraphRepoByTag(state, 'r1').path, GG_WEB);

  state.selectedRepos = [];
  assert.deepEqual(view.gitGraphShownRepos(state).map(r => r.path), [GG_DOCS], 'nothing selected: the primary');
  assert.equal(view.gitGraphIsMulti(state), false);

  // A folder that is not a repository is not shown among the others.
  state.repositories[1].git = false;
  state.selectedRepos = [GG_API, GG_WEB];
  state.selectedRepo = GG_API;
  assert.deepEqual(view.gitGraphShownRepos(state).map(r => r.path), [GG_API]);
});

test('the Repository column is only there with several repositories, before the graph, each name in its color', () => {
  const { state, project } = ggMulti('proj-col-1');
  ggFill(state, {
    [GG_API]: { rawCommits: [ggCommit('a1', '2024-03-02T00:00:00Z')], headHash: 'a1' },
    [GG_WEB]: { rawCommits: [ggCommit('b1', '2024-03-01T00:00:00Z')], headHash: 'b1' },
  });
  const header = view.gitGraphHeaderHtml(state);
  assert.match(header, /data-col="select"><\/div><div class="gg-th" data-col="repo">Repository<span class="gg-col-resizer" data-col="repo"><\/span><\/div><div class="gg-th" data-col="graph"/);

  const html = view.gitGraphRowsHtml(project, state);
  const rows = html.split('data-row-index').slice(1);
  assert.equal(rows.length, 2);
  const colors = global.gitRepoColors(project, state.repositories);
  assert.match(rows[0], new RegExp(`gg-cell-repo" title="${GG_API}" style="--repo-color:${colors[GG_API]}">api</div>`));
  assert.match(rows[1], new RegExp(`gg-cell-repo" title="${GG_WEB}" style="--repo-color:${colors[GG_WEB]}">web</div>`));
  for (const row of rows) assert.ok(row.indexOf('gg-cell-select') < row.indexOf('gg-cell-repo') && row.indexOf('gg-cell-repo') < row.indexOf('gg-cell-graph'));
  assert.notEqual(colors[GG_API], colors[GG_WEB]);

  // One repository: no such column, in the header or in the rows.
  state.selectedRepos = [GG_API];
  assert.doesNotMatch(view.gitGraphHeaderHtml(state), /data-col="repo"|Repository/);
  const single = view.gitGraphState('proj-col-2');
  single.repositories = [{ path: GG_API, git: true }];
  single.selectedRepo = GG_API;
  single.rows = [ggCommit('a1', '2024-03-02T00:00:00Z')];
  single.layout = [{ lane: 0, colorIndex: 0, edges: [] }];
  assert.doesNotMatch(view.gitGraphRowsHtml(project, single), /gg-cell-repo/);
});

test('the History paints repository tabs with a checkbox each; the table of several is marked for the column', () => {
  const { state, project } = ggMulti('proj-tabs-1');
  ggFill(state, {
    [GG_API]: { rawCommits: [ggCommit('a1', '2024-03-02T00:00:00Z')], headHash: 'a1' },
    [GG_WEB]: { rawCommits: [ggCommit('b1', '2024-03-01T00:00:00Z')], headHash: 'b1' },
  });
  state.columnWidths = { repo: 140 };
  const body = fakeElement();
  view.gitGraphPaint(project, state, body);
  assert.match(body.innerHTML, /class="gg-repo-picker gg-repo-picker--multi is-multi"/);
  assert.equal([...body.innerHTML.matchAll(/class="gg-repo-check"/g)].length, 3);
  assert.match(body.innerHTML, /class="gg-table-wrap gg-no-select gg-multi-repo" style="--gg-repo-col:140px"/);

  state.selectedRepos = [GG_API];
  state.columnWidths = {};
  view.gitGraphPaint(project, state, body);
  assert.doesNotMatch(body.innerHTML, /gg-multi-repo/);
  assert.match(body.innerHTML, /class="gg-repo-picker gg-repo-picker--multi"/, 'with one shown, the checkboxes are still there to add another');
});

test('each repository is asked for its own branches, and Load More only for the ones the merge needs', async () => {
  const { state, project } = ggMulti('proj-load-multi');
  state.loadMore = 2;
  state.branchSelection = ['main'];
  state.tagSelection = 'all';
  const calls = [];
  const answers = {
    [GG_API]: [ggCommit('a3', '2024-03-10T00:00:00Z', ['a2']), ggCommit('a2', '2024-03-09T00:00:00Z', ['a1']), ggCommit('a1', '2024-03-08T00:00:00Z')],
    [GG_WEB]: [ggCommit('b2', '2024-03-07T00:00:00Z', ['b1']), ggCommit('b1', '2024-03-06T00:00:00Z')],
  };
  global.window = {
    api: {
      getGitGraphRepoConfig: (_id, folder) => Promise.resolve({ ok: true, config: folder === GG_WEB ? { branchDropdownSelection: ['develop', 'origin/develop'], showStashes: false } : { branchDropdownSelection: ['main'] } }),
      getProjectGitGraph: (_id, folder, opts) => {
        calls.push({ folder, ...opts });
        const all = answers[folder];
        const page = all.slice(opts.skip, opts.skip + opts.limit);
        return Promise.resolve({ ok: true, commits: page, refs: { heads: [{ name: 'main', hash: all[0].hash, isHead: true }], remotes: [], tags: [] }, hasMore: opts.skip + opts.limit < all.length });
      },
    },
  };
  const body = fakeElement();
  await view.gitGraphLoadGraph(project, state, body, { reset: true });
  await flush();

  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(c => c.folder).sort(), [GG_API, GG_WEB]);
  const web = calls.find(c => c.folder === GG_WEB);
  assert.deepEqual(web.branches, ['develop', 'origin/develop'], 'the repository\'s own saved branches');
  assert.equal(web.showStashes, false, 'and its own display settings');
  assert.deepEqual(calls.find(c => c.folder === GG_API).branches, ['main']);
  assert.equal(web.limit, 150, 'the initial load shared out: max(100, 300 / 2) each');
  assert.equal(web.skip, 0);
  // Both fit in the first page of each (limit 100 vs 3 and 2 commits): everything is loaded.
  assert.deepEqual(state.rows.map(r => r.hash), ['r0:a3', 'r0:a2', 'r0:a1', 'r1:b2', 'r1:b1']);

  // Force the frontier: api says it has more, so web's commits older than api's last wait.
  calls.length = 0;
  answers[GG_API].push(ggCommit('a0', '2024-03-01T00:00:00Z'));
  state.initialLoad = 1; // per repository: max(100, ...) stays 100, so give the slices the paging directly
  const api = state.slices.get(GG_API);
  const webSlice = state.slices.get(GG_WEB);
  api.rawCommits = answers[GG_API].slice(0, 3);
  api.hasMore = true;
  webSlice.rawCommits = answers[GG_WEB].slice();
  webSlice.hasMore = true;
  view.gitGraphRecomputeLayout(state);
  assert.deepEqual(state.rows.map(r => r.hash), ['r0:a3', 'r0:a2', 'r0:a1'], 'api is used up and has more: web waits');
  assert.deepEqual(state.multiHeld, { r0: 0, r1: 2 });
  assert.equal(state.hasMore, true);

  await view.gitGraphLoadGraph(project, state, body, { reset: false });
  // web holds 2 rows (not fewer than the batch of 2): only api is asked, from the commits it holds.
  assert.deepEqual(calls.map(c => [c.folder, c.skip, c.limit, c.refsUnchanged]), [[GG_API, 3, 2, true]]);
  // web is used up and has more too: api's new commit is older than anything web may still have, so it waits in its turn.
  assert.deepEqual(state.rows.map(r => r.hash), ['r0:a3', 'r0:a2', 'r0:a1', 'r1:b2', 'r1:b1']);
  assert.deepEqual(state.multiHeld, { r0: 1, r1: 0 });
  assert.equal(state.hasMore, true);
  assert.equal(state.slices.get(GG_API).rawCommits.length, 4, 'but it is loaded');
});

test('a repository that cannot be read does not blank the table: a strip with Retry, the others stay', async () => {
  const { state, project } = ggMulti('proj-slice-error');
  let webFails = true;
  global.window = {
    api: {
      getProjectGitGraph: (_id, folder) => (folder === GG_WEB && webFails
        ? Promise.resolve({ ok: false, error: 'not a git repository' })
        : Promise.resolve({ ok: true, commits: [ggCommit(folder === GG_WEB ? 'b1' : 'a1', '2024-03-01T00:00:00Z')], refs: ggNoRefs(), hasMore: false })),
    },
  };
  const body = fakeElement();
  global.selectedProject = () => project;
  global.projectTab = () => 'git'; global.projectGitView = () => 'history';
  await view.gitGraphLoadGraph(project, state, body, { reset: true });
  await flush();
  assert.deepEqual(state.rows.map(r => r.hash), ['r0:a1']);
  assert.equal(state.error, '', 'one failing repository is not the whole view failing');
  assert.match(body.innerHTML, /gg-slice-errors/);
  assert.match(body.innerHTML, /<strong>web<\/strong> could not be read: not a git repository/);
  assert.match(body.innerHTML, /class="ws-btn gg-slice-retry" data-path="\/code\/web"/);
  assert.match(body.innerHTML, /gg-cell-repo/, 'the rows of the other are still there');

  webFails = false;
  await view.gitGraphReloadSlice(project, state, body, GG_WEB, {});
  assert.deepEqual(state.rows.map(r => r.hash).sort(), ['r0:a1', 'r1:b1']);
  assert.doesNotMatch(body.innerHTML, /gg-slice-errors/);

  // All of them failing is the ordinary full error.
  global.window = { api: { getProjectGitGraph: () => Promise.resolve({ ok: false, error: 'boom' }) } };
  await view.gitGraphLoadGraph(project, state, body, { reset: true });
  await flush();
  assert.equal(state.error, 'api: boom; web: boom');
  assert.match(body.innerHTML, /Git Graph could not load these repositories/);
});

test('a stale answer of one repository is dropped, the newer one wins', async () => {
  const { state, project } = ggMulti('proj-slice-stale');
  const waiting = [];
  global.window = { api: { getProjectGitGraph: (_id, folder) => new Promise(resolve => waiting.push({ folder, resolve })) } };
  const body = fakeElement();
  const first = view.gitGraphLoadGraph(project, state, body, { reset: true });
  await flush();
  const second = view.gitGraphLoadGraph(project, state, body, { reset: true });
  await flush();
  const answer = (folder, hash) => ({ ok: true, commits: [ggCommit(hash, '2024-03-01T00:00:00Z')], refs: ggNoRefs(), hasMore: false });
  const [firstApi, firstWeb, secondApi, secondWeb] = waiting;
  secondApi.resolve(answer(GG_API, 'new-a'));
  secondWeb.resolve(answer(GG_WEB, 'new-b'));
  await second;
  firstApi.resolve(answer(GG_API, 'old-a'));
  firstWeb.resolve(answer(GG_WEB, 'old-b'));
  await first;
  assert.deepEqual(state.rows.map(r => r.hash).sort(), ['r0:new-a', 'r1:new-b']);
});

test('the menu of a row carries the plain hashes and its own repository\'s refs, remotes and HEAD', () => {
  const { state, project } = ggMulti('proj-menu-multi');
  const tagged = ggCommit('b2', '2024-03-04T00:00:00Z', ['b1'], { refs: { heads: ['main'], remotes: [], tags: ['v1'] }, isHead: true });
  ggFill(state, {
    [GG_API]: {
      rawCommits: [ggCommit('a1', '2024-03-05T00:00:00Z')], headHash: 'a1', headBranchName: 'trunk',
      refs: { heads: [{ name: 'trunk', hash: 'a1', isHead: true }], remotes: [], tags: [{ name: 'v1', hash: 'a1', annotated: false }] },
      remotes: [{ name: 'origin' }], branchSelection: 'all',
    },
    [GG_WEB]: {
      rawCommits: [tagged, ggCommit('b1', '2024-03-03T00:00:00Z')], headHash: 'b2', headBranchName: 'main',
      refs: { heads: [{ name: 'main', hash: 'b2', isHead: true }, { name: 'dev', hash: 'b1' }], remotes: [], tags: [{ name: 'v1', hash: 'b2', annotated: true }] },
      remotes: [{ name: 'upstream' }], branchSelection: ['main'], uncommitted: { changeCount: 2, changes: [{ path: 'x', status: 'untracked' }] },
    },
  });
  const body = fakeElement();
  const web = state.repositories.find(r => r.path === GG_WEB);

  const commit = view.gitGraphBuildMenuCtx(project, state, body, web, { kind: 'commit', hash: 'r1:b2' });
  assert.equal(commit.folderPath, GG_WEB);
  assert.deepEqual(commit.commit, { hash: 'b2', shortHash: 'b2', subject: 'Commit b2', parents: ['b1'], children: [] });
  assert.deepEqual(commit.head, { hash: 'b2', branch: 'main' });
  assert.deepEqual(commit.remotes, [{ name: 'upstream' }]);
  assert.deepEqual(commit.localBranches.map(b => b.name), ['main', 'dev']);
  assert.deepEqual(commit.selectedBranchKeys, ['main']);
  assert.equal(commit.defaultRemoteName, 'upstream');
  assert.equal(commit.hasUntrackedFiles, true, 'the uncommitted changes of that repository');

  const parent = view.gitGraphBuildMenuCtx(project, state, body, web, { kind: 'commit', hash: 'r1:b1' });
  assert.deepEqual(parent.commit.children, [{ hash: 'b2', parents: ['b1'] }], 'children come back as plain hashes');

  const tag = view.gitGraphBuildMenuCtx(project, state, body, web, { kind: 'tag', refName: 'v1', hash: 'r1:b2' });
  assert.deepEqual(tag.tag, { name: 'v1', hash: 'b2', annotated: true }, 'the tag of the row\'s repository, not the primary\'s');
  const branch = view.gitGraphBuildMenuCtx(project, state, body, web, { kind: 'branch', refType: 'local', refName: 'main', hash: 'r1:b2' });
  assert.deepEqual(branch.localBranch, { name: 'main', hash: 'b2' });
  const stash = view.gitGraphBuildMenuCtx(project, state, body, web, { kind: 'stash', hash: 'r1:zz' });
  assert.deepEqual(stash.stash, { hash: 'zz' });

  // What the right-click is about: the row's repository, the record's for files, the primary's for the header.
  assert.equal(view.gitGraphTargetRepo(state, { kind: 'commit', hash: 'r1:b2' }).path, GG_WEB);
  assert.equal(view.gitGraphTargetRepo(state, { kind: 'tag', hash: 'r0:a1' }).path, GG_API);
  assert.equal(view.gitGraphTargetRepo(state, { kind: 'column-header' }).path, GG_API);
  state.detailsData = { mode: 'single', hash: 'r1:b2', kind: 'commit', repoPath: GG_WEB, files: [] };
  assert.equal(view.gitGraphTargetRepo(state, { kind: 'file', filePath: 'x' }).path, GG_WEB);
});

test('ticking and comparing from the menu of a row speaks keys to the History and plain hashes to the menu', () => {
  const { state, project } = ggMulti('proj-menu-compare');
  ggFill(state, {
    [GG_API]: { rawCommits: [ggCommit('a2', '2024-03-05T00:00:00Z', ['a1']), ggCommit('a1', '2024-03-04T00:00:00Z')], headHash: 'a2' },
    [GG_WEB]: { rawCommits: [ggCommit('b1', '2024-03-03T00:00:00Z')], headHash: 'b1' },
  });
  const body = fakeElement();
  const api = state.repositories.find(r => r.path === GG_API);
  const web = state.repositories.find(r => r.path === GG_WEB);
  state.checkedHashes = new Set(['r0:a1']);
  const ctx = view.gitGraphBuildMenuCtx(project, state, body, api, { kind: 'commit', hash: 'r0:a2' });
  assert.equal(ctx.isChecked('a1'), true);
  assert.equal(ctx.isChecked('a2'), false);
  assert.deepEqual(ctx.compareBase, { hash: 'a1', label: 'a1' }, 'the ticked commit of this repository, by its plain hash');
  const other = view.gitGraphBuildMenuCtx(project, state, body, web, { kind: 'commit', hash: 'r1:b1' });
  assert.equal(other.compareBase, null, 'no base to compare with in another repository');
  assert.equal(other.isChecked('a1'), false, 'a1 of the other repository is not b1 of this one');
});

test('Compare refuses commits of different repositories and compares those of one', () => {
  const { state, project } = ggMulti('proj-compare-mixed');
  ggFill(state, {
    [GG_API]: { rawCommits: [ggCommit('a2', '2024-03-05T00:00:00Z', ['a1']), ggCommit('a1', '2024-03-04T00:00:00Z')], headHash: 'a2' },
    [GG_WEB]: { rawCommits: [ggCommit('b1', '2024-03-03T00:00:00Z')], headHash: 'b1' },
  });
  state.selecting = true;
  state.checkedHashes = new Set(['r0:a2', 'r1:b1']);
  assert.equal(view.gitGraphCompareSpec(project, state), null);
  const slot = compareModule.gitGraphCompareButtonsHtml(2, { mixed: true });
  assert.match(slot, /id="gg-compare-btn"[^>]*disabled/);
  assert.match(slot, /Compare works within one repository/);
  const bar = view.gitGraphControlBarHtml(project, state);
  assert.match(bar, /id="gg-compare-btn"[^>]*disabled/, 'the toolbar shows it disabled');
  assert.match(bar, /Compare 2/);

  // Ctrl/Cmd+click on a commit of another repository does not compare either.
  state.checkedHashes = new Set();
  state.selectedHash = 'r0:a2';
  assert.equal(view.gitGraphCompareWithSelected(project, state, fakeElement(), 'r1:b1'), false);
  assert.equal(state.selectedHash, 'r0:a2', 'and leaves the open record alone');

  // Two of one repository: enabled, with the repository's path and plain hashes, the older first.
  state.checkedHashes = new Set(['r0:a2', 'r0:a1']);
  const spec = view.gitGraphCompareSpec(project, state);
  assert.equal(spec.repoPath, GG_API);
  assert.deepEqual(spec.hashes, ['a1', 'a2']);
  assert.deepEqual(spec.labels, ['a1', 'a2']);
  assert.doesNotMatch(view.gitGraphControlBarHtml(project, state), /id="gg-compare-btn"[^>]*disabled/);
});

test('a commit opens its record in its own repository, with the plain hash; files, revisions and menus follow that repository', async () => {
  const { state, project } = ggMulti('proj-details-multi');
  ggFill(state, {
    [GG_API]: { rawCommits: [ggCommit('a1', '2024-03-05T00:00:00Z')], headHash: 'a1' },
    [GG_WEB]: { rawCommits: [ggCommit('b2', '2024-03-04T00:00:00Z', ['b1']), ggCommit('b1', '2024-03-03T00:00:00Z')], headHash: 'b2', uncommitted: { changeCount: 1 } },
  });
  state.selectedRepo = GG_API;
  const calls = [];
  global.window = {
    api: {
      getGitGraphCommitDetail: (...args) => { calls.push(['commit', ...args]); return Promise.resolve({ ok: true, commit: { hash: 'b2', parents: ['b1'], shortHash: 'b2' }, files: [{ path: 'src/x.js', status: 'modified' }] }); },
      getGitGraphCompareDetail: (...args) => { calls.push(['compare', ...args]); return Promise.resolve({ ok: true, files: [] }); },
    },
  };
  const body = fakeElement();
  const row = state.rows.find(r => r.hash === 'r1:b2');
  view.gitGraphOpenDetails(project, state, body, row);
  await flush();
  assert.deepEqual(calls[0], ['commit', 'proj-details-multi', GG_WEB, 'b2']);
  assert.equal(state.detailsData.repoPath, GG_WEB);
  assert.equal(state.detailsData.hash, 'r1:b2', 'the record is the row\'s');
  assert.equal(view.gitGraphIsOpenRecord(state, 'r1:b2'), true);
  assert.equal(view.gitGraphDetailsRepo(state).path, GG_WEB, 'not the primary');

  assert.deepEqual(view.gitGraphFileRevs(state, 'diff'), { fromRev: 'b2^', toRev: 'b2' });
  assert.deepEqual(view.gitGraphFileRevs(state, 'revision'), { fromRev: null, toRev: 'b2' });
  const file = view.gitGraphBuildFileCtx(state, 'src/x.js');
  assert.equal(file.absolutePath, `${GG_WEB}/src/x.js`);
  assert.equal(file.revisionHash, 'b2');
  const spec = view.gitGraphFileWindowSpec(state, { repoPath: GG_WEB, path: 'src/x.js', kind: 'diff', fromRev: 'b2^', toRev: 'b2' });
  assert.equal(spec.label, 'b2');
  assert.equal(spec.repo, GG_WEB);

  // Its Uncommitted Changes start from its own HEAD.
  calls.length = 0;
  view.gitGraphOpenDetails(project, state, body, state.rows.find(r => r.hash === 'r1:#uncommitted'));
  await flush();
  assert.deepEqual(calls[0], ['compare', 'proj-details-multi', GG_WEB, 'b2', null]);
  assert.deepEqual(view.gitGraphFileRevs(state, 'diff'), { fromRev: 'b2', toRev: null });
  assert.equal(view.gitGraphFileRevs(state, 'revision'), null);

  // A comparison names its repository and sends plain hashes.
  calls.length = 0;
  view.gitGraphOpenComparison(project, state, body, 'r1:b1', 'r1:b2');
  await flush();
  assert.deepEqual(calls[0], ['compare', 'proj-details-multi', GG_WEB, 'b1', 'b2']);
  assert.equal(state.detailsData.repoPath, GG_WEB);
  assert.match(view.gitGraphDetailsBodyHtml(state), /Displaying all changes from <span class="mono">b1<\/span> to <span class="mono">b2<\/span>/);
});

test('with one repository shown, a record stores no repository and speaks the hash as it is', async () => {
  const state = view.gitGraphState('proj-details-single');
  state.repositories = [{ path: GG_API, git: true }, { path: GG_WEB, git: true }];
  state.selectedRepo = GG_WEB;
  state.selectedRepos = [GG_WEB];
  const calls = [];
  global.window = { api: { getGitGraphCommitDetail: (...args) => { calls.push(args); return Promise.resolve({ ok: true, commit: { hash: 'c1' }, files: [] }); } } };
  view.gitGraphOpenDetails({ id: 'proj-details-single' }, state, fakeElement(), { hash: 'c1', kind: 'commit' });
  await flush();
  assert.deepEqual(calls[0], ['proj-details-single', GG_WEB, 'c1']);
  assert.equal('repoPath' in state.detailsData, false);
  assert.equal(view.gitGraphDetailsRepo(state).path, GG_WEB);
});

test('the toolbar has no Show Remote; the checked-out branch is where it was, one chip with one repository', () => {
  const project = { id: 'proj-head-1', folders: [{ path: GG_API }] };
  const state = view.gitGraphState('proj-head-1');
  state.repositories = [{ path: GG_API, git: true }];
  state.selectedRepo = GG_API;
  state.headBranchName = 'feature/login';
  const html = view.gitGraphControlBarHtml(project, state);
  assert.doesNotMatch(html, /id="gg-show-remote"|Show Remote/);
  assert.match(html, /<div class="gg-head-branches" id="gg-head-branches"><span class="gg-head-branch" title="Checked out: feature\/login">.*<span>feature\/login<\/span><\/span><\/div>/);
  assert.ok(html.indexOf('gg-branches-btn') < html.indexOf('gg-head-branches') && html.indexOf('gg-head-branches') < html.indexOf('gg-toolbar-right'), 'right after the Branches button');

  // Not known from the graph yet: the repository's own snapshot; detached: where.
  state.headBranchName = null;
  state.repositories = [{ path: GG_API, git: true, branch: 'main' }];
  assert.match(view.gitGraphControlBarHtml(project, state), /<span>main<\/span>/);
  state.repositories = [{ path: GG_API, git: true, branch: '', detached: true }];
  state.headHash = 'abcdef1234567890';
  state.rawCommits = [{ hash: 'abcdef1234567890', shortHash: 'abcdef12' }];
  assert.match(view.gitGraphControlBarHtml(project, state), /<span>detached at abcdef12<\/span>/);
  state.headHash = null;
  state.repositories = [{ path: GG_API, git: true }];
  assert.doesNotMatch(view.gitGraphControlBarHtml(project, state), /gg-head-branch/, 'nothing known: no chip');
});

test('with several repositories the toolbar shows each one\'s checked-out branch in its color, with its name as the tooltip', () => {
  const { state, project } = ggMulti('proj-head-multi', [GG_API, GG_WEB, GG_DOCS]);
  ggFill(state, {
    [GG_API]: { headBranchName: 'main', rawCommits: [ggCommit('a1', '2024-03-01T00:00:00Z')] },
    [GG_WEB]: { headBranchName: 'release/2', rawCommits: [ggCommit('b1', '2024-03-02T00:00:00Z')] },
    [GG_DOCS]: { headBranchName: null, headHash: 'dddddddd1', rawCommits: [ggCommit('dddddddd1', '2024-03-03T00:00:00Z')] },
  });
  const html = view.gitGraphControlBarHtml(project, state);
  const chips = [...html.matchAll(/<span class="gg-head-branch" title="([^"]*)" style="--repo-color:(#[0-9a-f]{6})">/g)].map(m => [m[1], m[2]]);
  const colors = global.gitRepoColors(project, state.repositories);
  assert.deepEqual(chips, [['api: main', colors[GG_API]], ['web: release/2', colors[GG_WEB]], ['docs: detached at ddddddd', colors[GG_DOCS]]]);
  assert.doesNotMatch(html, /id="gg-show-remote"/);
  assert.match(html, /Branches: Show All/);
});

test('Show Remote is in the Branches dropdown, in the row of the tabs, right before the A to Z button', () => {
  const { state, project } = ggMulti('proj-remote-menu', [GG_API]);
  state.selectedRepos = [GG_API];
  state.refs = { heads: [{ name: 'main' }], remotes: [{ remote: 'origin', name: 'main' }], tags: [] };
  state.showRemoteBranches = true;
  const menu = menuStub();
  global.document = { addEventListener() {}, removeEventListener() {} };
  global.window = { innerHeight: 900 };
  view.gitGraphOpenBranchesMenu(project, state, bodyWithMenu(menu), anchorStub());
  const html = menu.innerHTML;
  const tabs = html.indexOf('class="gg-branches-tabs"');
  const remote = html.indexOf('id="gg-show-remote"');
  const sort = html.indexOf('id="gg-branches-sort"');
  const search = html.indexOf('class="gg-branches-search"');
  assert.ok(tabs >= 0 && tabs < remote && remote < sort && sort < search, 'Branches/Tags tabs, Show Remote, A to Z, then the filter');
  assert.match(html, /<input type="checkbox" id="gg-show-remote" checked> Show Remote/);
  assert.match(html, /data-name="origin\/main"/, 'remote branches are listed while it is on');
  assert.doesNotMatch(html, /gg-branches-section/, 'one repository: no sections');
});

/** A dropdown element whose children are the same objects each time they are asked for, so handlers can be reached. */
function menuStub() {
  const cache = new Map();
  const menu = fakeElement();
  menu.contains = () => false;
  menu.querySelector = (selector) => { if (!cache.has(selector)) cache.set(selector, fakeElement()); return cache.get(selector); };
  menu.cache = cache;
  return menu;
}
function bodyWithMenu(menu) {
  const body = fakeElement();
  body.querySelector = (selector) => {
    if (selector === '#gg-branches-menu') return menu;
    const el = fakeElement();
    el.getBoundingClientRect = () => ({ bottom: 0, left: 0 });
    el.contains = () => false;
    return el;
  };
  return body;
}
function anchorStub() {
  return { getBoundingClientRect: () => ({ bottom: 10, left: 4 }), contains: () => false };
}

test('Show Remote applies to every repository shown: all their configs, then all are read again', async () => {
  const { state, project } = ggMulti('proj-remote-all');
  ggFill(state, {
    [GG_API]: { rawCommits: [ggCommit('a1', '2024-03-01T00:00:00Z')], refs: { heads: [{ name: 'main' }], remotes: [], tags: [] } },
    [GG_WEB]: { rawCommits: [ggCommit('b1', '2024-03-01T00:00:00Z')], refs: { heads: [{ name: 'main' }], remotes: [], tags: [] } },
  });
  state.showRemoteBranches = true;
  const patched = [];
  const asked = [];
  global.document = { addEventListener() {}, removeEventListener() {} };
  global.localStorage = { setItem() {}, getItem() { return null; } };
  global.window = {
    innerHeight: 900,
    api: {
      setGitGraphRepoConfig: (_id, folder, patch) => { patched.push([folder, patch]); return Promise.resolve({ ok: true, config: { ...patch } }); },
      getProjectGitGraph: (_id, folder, opts) => { asked.push([folder, opts.showRemote]); return Promise.resolve({ ok: true, commits: [], refs: ggNoRefs(), hasMore: false }); },
    },
  };
  const menu = menuStub();
  const body = bodyWithMenu(menu);
  view.gitGraphOpenBranchesMenu(project, state, body, anchorStub());
  menu.querySelector('#gg-show-remote').onchange({ target: { checked: false } });
  await flush();
  assert.equal(state.showRemoteBranches, false);
  assert.deepEqual(patched.map(p => p[0]).sort(), [GG_API, GG_WEB]);
  assert.ok(patched.every(p => p[1].showRemoteBranches === false));
  assert.deepEqual(asked.map(a => a[0]).sort(), [GG_API, GG_WEB]);
  assert.ok(asked.every(a => a[1] === false), 'both are asked without remote branches');
});

test('the Branches dropdown of several repositories has a section for each, with its own All and None', async () => {
  const { state, project } = ggMulti('proj-branches-multi');
  ggFill(state, {
    [GG_API]: { rawCommits: [ggCommit('a1', '2024-03-01T00:00:00Z')], refs: { heads: [{ name: 'main' }, { name: 'dev' }], remotes: [], tags: [] }, branchSelection: 'all' },
    [GG_WEB]: { rawCommits: [ggCommit('b1', '2024-03-01T00:00:00Z')], refs: { heads: [{ name: 'main' }, { name: 'ui' }], remotes: [], tags: [] }, branchSelection: ['ui'] },
  });
  state.showRemoteBranches = false;
  const patched = [];
  const asked = [];
  global.document = { addEventListener() {}, removeEventListener() {} };
  global.localStorage = { setItem() {}, getItem() { return null; } };
  global.window = {
    innerHeight: 900,
    api: {
      setGitGraphRepoConfig: (_id, folder, patch) => { patched.push([folder, patch]); return Promise.resolve({ ok: true, config: patch }); },
      getProjectGitGraph: (_id, folder, opts) => { asked.push([folder, opts.branches]); return Promise.resolve({ ok: true, commits: [], refs: ggNoRefs(), hasMore: false }); },
    },
  };
  const menu = menuStub();
  view.gitGraphOpenBranchesMenu(project, state, bodyWithMenu(menu), anchorStub());
  const html = menu.innerHTML;
  const colors = global.gitRepoColors(project, state.repositories);
  assert.match(html, new RegExp(`<div class="gg-branches-section" data-repo="${GG_API}" style="--repo-color:${colors[GG_API]}">`));
  assert.match(html, /<span class="gg-branches-section-name" title="\/code\/web">web<\/span>/);
  assert.match(html, /data-name="ui" data-repo="\/code\/web" checked/);
  assert.doesNotMatch(html, /data-name="ui"[^>]*data-repo="\/code\/api"/);
  assert.match(html, /data-section-act="none" data-repo="\/code\/api"/);

  // None in one section: that repository's saved branches and only it is read again.
  const noneButtons = [...menu.cache.entries()];
  assert.ok(noneButtons.length > 0);
  view.gitGraphCommitSelections(project, state, fakeElement(), 'branches', [{ path: GG_API, next: [] }]);
  await flush();
  assert.deepEqual(state.slices.get(GG_API).branchSelection, []);
  assert.deepEqual(state.branchSelection, [], 'the primary\'s own field follows');
  assert.deepEqual(state.slices.get(GG_WEB).branchSelection, ['ui']);
  assert.deepEqual(patched, [[GG_API, { branchDropdownSelection: [] }]]);
  assert.deepEqual(asked, [[GG_API, []]], 'the other repository is not read again');
});

test('the Branches button says Show All, or how many branches in how many repositories', () => {
  const { state } = ggMulti('proj-branches-label');
  ggFill(state, {
    [GG_API]: { refs: { heads: [{ name: 'main' }, { name: 'dev' }], remotes: [], tags: [] }, branchSelection: 'all' },
    [GG_WEB]: { refs: { heads: [{ name: 'main' }], remotes: [], tags: [] }, branchSelection: 'all' },
  });
  assert.equal(view.gitGraphBranchesLabel(state), 'Show All');
  state.slices.get(GG_WEB).branchSelection = ['main'];
  assert.equal(view.gitGraphBranchesLabel(state), '3 branches · 2 repos');
  state.slices.get(GG_API).branchSelection = ['main'];
  assert.equal(view.gitGraphBranchesLabel(state), '2 branches · 2 repos');
  state.selectedRepos = [GG_API];
  state.branchSelection = ['main', 'dev'];
  assert.equal(view.gitGraphBranchesLabel(state), '2 branches', 'one repository: as it always was');
});

test('the watcher reloads only the slice of the repository that changed, and ignores one that is not shown', async () => {
  const modulePath = path.join(__dirname, '../public/project-git-graph-view.js');
  delete require.cache[modulePath];
  let watcherCallback = null;
  const asked = [];
  const body = fakeElement();
  const project = { id: 'proj-watch-multi' };
  global.document = { addEventListener() {}, removeEventListener() {}, getElementById: (id) => (id === 'git-workspace-view' ? body : null) };
  global.window = {
    api: {
      onGitGraphRepoChanged: (cb) => { watcherCallback = cb; },
      getProjectGitGraph: (_id, folder, opts) => { asked.push([folder, opts.skip, opts.limit]); return Promise.resolve({ ok: true, commits: [ggCommit('w-new', '2024-03-01T00:00:00Z')], refs: ggNoRefs(), hasMore: false }); },
    },
  };
  global.selectedProject = () => project;
  global.projectTab = () => 'git'; global.projectGitView = () => 'history';
  const freshView = require(modulePath);
  try {
    const state = freshView.gitGraphState(project.id);
    state.repositories = [GG_API, GG_WEB, GG_DOCS].map(p => ({ path: p, git: true }));
    state.selectedRepo = GG_API;
    state.selectedRepos = [GG_API, GG_WEB];
    freshView.gitGraphSyncSlices(state, freshView.gitGraphShownRepos(state));
    for (const slice of state.slices.values()) { slice.rawCommits = [ggCommit(`${slice.tag}-1`, '2024-03-01T00:00:00Z')]; slice.configLoaded = true; }
    freshView.gitGraphRecomputeLayout(state);
    freshView.gitGraphEnsureWatcherBound();

    watcherCallback(GG_WEB, { workingTree: true });
    await flush();
    assert.deepEqual(asked, [[GG_WEB, 0, 150]], 'one slice, quietly, as many commits as it holds (at least its share of a page)');
    assert.deepEqual(state.rows.map(r => r.hash).sort(), ['r0:r0-1', 'r1:w-new'], 'the answer replaced that repository\'s commits only');

    asked.length = 0;
    watcherCallback(GG_DOCS, {});
    await flush();
    assert.deepEqual(asked, [], 'a repository that is not shown changes nothing');
  } finally {
    delete require.cache[modulePath];
  }
});

test('ticking a tab\'s checkbox shows another repository, clears the record and the ticks, and remembers the selection', async () => {
  const project = { id: 'proj-toggle', folders: [GG_API, GG_WEB, GG_DOCS].map(p => ({ path: p })) };
  const state = view.gitGraphState(project.id);
  state.repositories = [GG_API, GG_WEB, GG_DOCS].map(p => ({ path: p, git: true }));
  state.selectedRepo = GG_API;
  state.selectedRepos = [GG_API];
  state.rows = [ggCommit('a1', '2024-03-01T00:00:00Z')];
  state.selectedHash = 'a1';
  state.detailsData = { mode: 'single', hash: 'a1', kind: 'commit' };
  state.checkedHashes = new Set(['a1']);
  const saved = {};
  global.localStorage = { setItem: (k, v) => { saved[k] = v; }, getItem: (k) => saved[k] || null };
  const asked = [];
  global.window = { api: { getProjectGitGraph: (_id, folder) => { asked.push(folder); return Promise.resolve({ ok: true, commits: [ggCommit(`${folder.slice(-3)}1`, '2024-03-01T00:00:00Z')], refs: ggNoRefs(), hasMore: false }); } } };
  const body = fakeElement();
  const repos = state.repositories;

  assert.equal(view.gitGraphChangeSelection(project, state, body, () => global.gitRepoToggle(state, repos, repos[2])), true);
  assert.deepEqual(state.selectedRepos, [GG_API, GG_DOCS]);
  assert.equal(state.detailsData, null);
  assert.equal(state.selectedHash, null);
  assert.equal(state.checkedHashes.size, 0);
  assert.equal(JSON.parse(saved['gitGraph.ui.proj-toggle']).selectedRepos.join(), `${GG_API},${GG_DOCS}`);
  assert.equal(JSON.parse(saved['gitGraph.ui.proj-toggle']).selectedRepo, GG_API);
  await flush();
  assert.deepEqual(asked.sort(), [GG_API, GG_DOCS]);
  assert.deepEqual(state.rows.map(r => r.hash).sort(), ['r0:api1', 'r2:ocs1'].sort());

  // Taking away the last one shown changes nothing.
  assert.equal(view.gitGraphChangeSelection(project, state, body, () => global.gitRepoToggle(state, repos, repos[0])), true, 'api goes, docs stays');
  assert.equal(state.selectedRepo, GG_DOCS, 'the first one left becomes the primary');
  assert.deepEqual(state.selectedRepos, [GG_DOCS]);
  assert.equal(view.gitGraphChangeSelection(project, state, body, () => global.gitRepoToggle(state, repos, repos[2])), false);
  await flush();

  // A name click shows that repository alone, and the table is a plain one again: plain hashes, no slices.
  asked.length = 0;
  assert.equal(view.gitGraphChangeSelection(project, state, body, () => global.gitRepoSelectOnly(state, repos, repos[1])), true);
  await flush();
  assert.deepEqual(state.selectedRepos, [GG_WEB]);
  assert.deepEqual(asked, [GG_WEB]);
  assert.equal(state.slices.size, 0);
  assert.deepEqual(state.rows.map(r => r.hash), ['web1']);
});

test('the primary\'s settings follow it from slice to state when another repository becomes the primary', async () => {
  const { state, project } = ggMulti('proj-primary-swap');
  global.localStorage = { setItem() {}, getItem() { return null; } };
  global.window = { api: { getProjectGitGraph: () => Promise.resolve({ ok: true, commits: [], refs: ggNoRefs(), hasMore: false }) } };
  ggFill(state, {
    [GG_API]: { branchSelection: ['main'], showStashesPref: true, repoConfig: { customDisplayName: 'api' }, remotes: [{ name: 'origin' }] },
    [GG_WEB]: { branchSelection: ['ui'], showStashesPref: false, repoConfig: { customDisplayName: 'web' }, remotes: [{ name: 'upstream' }], headBranchName: 'ui' },
  });
  state.branchSelection = ['main-edited-in-the-primary'];
  const repos = state.repositories;
  view.gitGraphChangeSelection(project, state, fakeElement(), () => global.gitRepoToggle(state, repos, repos[0]));
  assert.equal(state.selectedRepo, GG_WEB);
  assert.deepEqual(state.branchSelection, ['ui'], 'the new primary\'s selection');
  assert.equal(state.showStashesPref, false);
  assert.equal(state.repoConfig.customDisplayName, 'web');
  assert.deepEqual(state.remotes, [{ name: 'upstream' }]);
  assert.equal(state.headBranchName, 'ui');
  await flush();
  assert.equal(state.slices.has(GG_API), false, 'the repository that left has no slice');
});

test('a patch to another repository\'s config lands on its slice; the primary\'s goes through the state', async () => {
  const { state, project } = ggMulti('proj-patch-for');
  ggFill(state, { [GG_API]: {}, [GG_WEB]: {} });
  const calls = [];
  global.window = {
    api: {
      setGitGraphRepoConfig: (_id, folder, patch) => {
        calls.push(folder);
        return Promise.resolve({ ok: true, config: { branchDropdownSelection: ['x'], showStashes: false, ...patch } });
      },
    },
  };
  await settings.gitGraphPatchRepoConfigFor(project, state, GG_WEB, { showTags: false });
  assert.deepEqual(state.slices.get(GG_WEB).branchSelection, ['x']);
  assert.equal(state.slices.get(GG_WEB).showStashesPref, false);
  assert.equal(state.slices.get(GG_WEB).showTags, false);
  assert.deepEqual(state.branchSelection, 'all', 'the state is the primary\'s, untouched');
  await settings.gitGraphPatchRepoConfigFor(project, state, GG_API, { showTags: true });
  assert.deepEqual(state.branchSelection, ['x'], 'the primary\'s patch applies to the state');
  assert.deepEqual(state.slices.get(GG_API).branchSelection, ['x'], 'and to its slice');
  assert.deepEqual(calls, [GG_WEB, GG_API]);
});

test('the settings drawer says which repository its settings are, once several are shown', () => {
  const { state } = ggMulti('proj-settings-title');
  assert.match(settings.gitGraphSettingsHeaderHtml(state), /<div class="gg-settings-header">Repository Settings: api<button/);
  state.selectedRepos = [GG_API];
  assert.match(settings.gitGraphSettingsHeaderHtml(state), /<div class="gg-settings-header">Repository Settings<button/);
});

test('Find also matches the repository\'s name and the plain hash', () => {
  const rows = render.gitGraphNamespaceRows([ggCommit('abc1234', '2024-03-01T00:00:00Z')], 'r1', GG_WEB);
  rows[0].subject = 'unrelated';
  assert.deepEqual(view.gitGraphFindMatches(rows, 'web', false), [0], 'the repository\'s name');
  assert.deepEqual(view.gitGraphFindMatches(rows, 'abc1234', false), [0], 'the plain hash, not only the key');
  assert.deepEqual(view.gitGraphFindMatches(rows, 'nothing', false), []);
});

test('a commit asked for from elsewhere is found by the key of its own repository', () => {
  const { state, project } = ggMulti('proj-focus-multi');
  ggFill(state, {
    [GG_API]: { rawCommits: [ggCommit('same', '2024-03-02T00:00:00Z')] },
    [GG_WEB]: { rawCommits: [ggCommit('same', '2024-03-01T00:00:00Z')] },
  });
  global.window = { api: { getGitGraphCommitDetail: () => new Promise(() => {}) } };
  state.pendingFocusHash = 'same';
  state.pendingFocusRepo = GG_WEB;
  view.gitGraphFocusPending(project, state, fakeElement());
  assert.equal(state.selectedHash, 'r1:same', 'the commit of the repository asked for, though the hash is in both');
  assert.equal(state.detailsData.repoPath, GG_WEB);
  assert.equal(state.pendingFocusHash, null);
});

test('with one repository shown, none of the several-repository state is used: plain keys, no slices, the old load', async () => {
  const { state, project } = ggMulti('proj-single-as-ever', [GG_WEB]);
  state.slices.set('stale', { path: 'stale' });
  const calls = [];
  global.window = { api: { getProjectGitGraph: (_id, folder, opts) => { calls.push([folder, opts.limit, opts.refsUnchanged]); return Promise.resolve({ ok: true, commits: [ggCommit('b1', '2024-03-01T00:00:00Z')], refs: ggNoRefs(), hasMore: false }); } } };
  await view.gitGraphLoadGraph(project, state, fakeElement(), { reset: true });
  assert.deepEqual(calls, [[GG_WEB, 300, false]], 'the initial load, in full, for the one repository');
  assert.deepEqual(state.rows.map(r => r.hash), ['b1']);
  assert.equal(state.slices.size, 0);
  assert.equal(view.gitGraphIsMulti(state), false);
  assert.equal(state.loadedKey, GG_WEB);
});

test('a History loaded for other repositories is loaded again when a view hands over another selection', async () => {
  const project = { id: 'proj-carried', root: GG_API, folders: [GG_API, GG_WEB].map(p => ({ path: p })) };
  const state = view.gitGraphState(project.id);
  state.repositories = [GG_API, GG_WEB].map(p => ({ path: p, git: true }));
  state.selectedRepo = GG_API;
  state.selectedRepos = [GG_API];
  state.loadedKey = GG_API;
  state.rows = [ggCommit('a1', '2024-03-01T00:00:00Z')];
  const asked = [];
  global.document = { addEventListener() {}, removeEventListener() {}, getElementById: () => null };
  global.selectedProject = () => project;
  global.projectTab = () => 'git'; global.projectGitView = () => 'history';
  global.localStorage = { setItem() {}, getItem() { return null; } };
  global.window = { api: { getProjectGitInfo: () => Promise.resolve({ ok: true, repositories: state.repositories }), getProjectGitGraph: (_id, folder) => { asked.push(folder); return Promise.resolve({ ok: true, commits: [], refs: ggNoRefs(), hasMore: false }); } } };
  const body = fakeElement();
  // Pull Requests or Worktrees handed over both repositories.
  state.selectedRepos = [GG_API, GG_WEB];
  view.renderProjectGitGraphTab(project, body);
  await flush();
  assert.deepEqual(asked.sort(), [GG_API, GG_WEB]);
  assert.equal(state.loadedKey, `${GG_API}\n${GG_WEB}`);
});

test('the lanes of the repositories sit side by side: the layout reads the keys, and every edge points at a row', () => {
  const { computeGitGraphLayout } = require('../public/git-graph-layout');
  global.computeGitGraphLayout = computeGitGraphLayout;
  try {
    const { state } = ggMulti('proj-layout-multi');
    ggFill(state, {
      [GG_API]: { rawCommits: [ggCommit('a3', '2024-03-06T00:00:00Z', ['a2']), ggCommit('a2', '2024-03-04T00:00:00Z', ['a1']), ggCommit('a1', '2024-03-02T00:00:00Z')], headHash: 'a3', uncommitted: { changeCount: 1 } },
      [GG_WEB]: { rawCommits: [ggCommit('b2', '2024-03-05T00:00:00Z', ['b1']), ggCommit('b1', '2024-03-03T00:00:00Z')], headHash: 'b2', uncommitted: { changeCount: 2 } },
    });
    assert.equal(state.rows.length, state.layout.length);
    const keys = new Set(state.rows.map(r => r.hash));
    const laneOf = (key) => state.layout[state.rows.findIndex(r => r.hash === key)].lane;
    assert.notEqual(laneOf('r0:a3'), laneOf('r1:b2'), 'two repositories never share a lane');
    assert.equal(laneOf('r0:a3'), laneOf('r0:a1'));
    assert.equal(laneOf('r1:b2'), laneOf('r1:b1'));
    for (const entry of state.layout) for (const edge of entry.edges) assert.ok(keys.has(edge.parentHash), `${edge.parentHash} is a row`);
    assert.notEqual(laneOf('r0:#uncommitted'), laneOf('r1:#uncommitted'));
  } finally {
    delete global.computeGitGraphLayout;
  }
});

test('the repositories shown last time come back when the History opens', async () => {
  const project = { id: 'proj-restore', root: GG_API, folders: [GG_API, GG_WEB, GG_DOCS].map(p => ({ path: p })) };
  const stored = { 'gitGraph.ui.proj-restore': JSON.stringify({ selectedRepo: GG_WEB, selectedRepos: [GG_API, GG_WEB] }) };
  global.localStorage = { setItem: (k, v) => { stored[k] = v; }, getItem: (k) => stored[k] || null };
  global.document = { addEventListener() {}, removeEventListener() {}, getElementById: () => null };
  global.selectedProject = () => project;
  global.projectTab = () => 'git'; global.projectGitView = () => 'history';
  const asked = [];
  global.window = {
    api: {
      getProjectGitInfo: () => Promise.resolve({ ok: true, repositories: [GG_API, GG_WEB, GG_DOCS].map(p => ({ path: p, git: true })) }),
      getProjectGitGraph: (_id, folder) => { asked.push(folder); return Promise.resolve({ ok: true, commits: [ggCommit(`${folder.slice(-3)}1`, '2024-03-01T00:00:00Z')], refs: ggNoRefs(), hasMore: false }); },
    },
  };
  const body = fakeElement();
  view.renderProjectGitGraphTab(project, body);
  await flush();
  await flush();
  const state = view.gitGraphState(project.id);
  assert.equal(state.selectedRepo, GG_WEB, 'the primary');
  assert.deepEqual(state.selectedRepos, [GG_API, GG_WEB]);
  assert.deepEqual(asked.sort(), [GG_API, GG_WEB]);
  assert.match(body.innerHTML, /gg-multi-repo/);
});

test('Commit Staged Changes sits right before Find, only while files are staged', () => {
  const state = view.gitGraphState('proj-commit-toolbar');
  state.selectedRepo = '/code/app';
  const project = { id: 'proj-commit-toolbar' };
  assert.doesNotMatch(view.gitGraphControlBarHtml(project, state), /gg-commit-btn/);
  state.stagedCount = 2;
  const html = view.gitGraphControlBarHtml(project, state);
  assert.match(html, />Commit Staged Changes<\/button>\s*<button[^>]*id="gg-find-btn"/);
  assert.match(html, /title="Commit the 2 staged files of app"/);
});

test('the primary repository\'s staged count follows it, and a change off screen marks the History to be read again', () => {
  const state = view.gitGraphState('proj-commit-state');
  const slice = view.gitGraphNewSlice('/code/app');
  assert.equal(slice.stagedCount, 0);
  view.gitGraphApplySliceResult(slice, slice.request, { ok: true, commits: [], uncommitted: { changeCount: 3, changes: [], stagedCount: 3 } }, true);
  assert.equal(slice.stagedCount, 3);
  // The Uncommitted Changes row can be switched off: the count still holds.
  slice.showUncommittedChangesPref = false;
  view.gitGraphApplySliceResult(slice, slice.request, { ok: true, commits: [], uncommitted: { changeCount: 1, changes: [], stagedCount: 1 } }, true);
  assert.equal(slice.uncommitted, null);
  assert.equal(slice.stagedCount, 1);
  state.selectedRepo = '/code/app';
  state.slices = new Map([['/code/app', slice]]);
  view.gitGraphMirrorPrimary(state);
  assert.equal(state.stagedCount, 1);

  view.gitGraphMarkStale('proj-commit-state');
  assert.equal(state.stale, false, 'nothing read yet: nothing to read again');
  state.repositories = [{ path: '/code/app' }];
  view.gitGraphRefreshAfterCommit('proj-commit-state');
  assert.equal(state.stale, true);
});
