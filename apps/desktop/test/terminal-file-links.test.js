const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { parseTerminalFileReference, resolveTerminalFiles, resolveDocumentLink } = require('../terminal-file-links');

test('absolute paths and home paths preserve location suffixes without a session cwd', () => {
  for (const platform of ['darwin', 'linux']) {
    const parse = text => parseTerminalFileReference(text, { platform, home: '/home/me' });
    assert.equal(parse('/work/project/plan.md')[0].filePath, '/work/project/plan.md');
    assert.equal(parse('~/notes.md')[0].filePath, '/home/me/notes.md');
    assert.deepEqual(parse('/work/app.js:12:3').at(-1), { filePath: '/work/app.js', line: 12, column: 3 });
    assert.deepEqual(parse('/work/README:12').at(-1), { filePath: '/work/README', line: 12, column: 1 });
    assert.deepEqual(parse('/work/app.js#L12C3-L20C5').at(-1), { filePath: '/work/app.js', line: 12, column: 3 });
    assert.equal(parse('/work/report%20literal.md')[0].filePath, '/work/report%20literal.md');
    for (const relative of ['plan.md', 'plan.txt', './plan.md', '../plan.md', 'src/app.js:12', 'README:3', '~other/plan.md']) {
      assert.deepEqual(parse(relative), [], relative);
    }
  }
});

test('known editor URIs and encoded file URLs resolve locally with their locations', () => {
  const options = { platform: 'darwin' };
  for (const scheme of ['vscode', 'vscode-insiders', 'cursor', 'windsurf']) {
    assert.deepEqual(parseTerminalFileReference(`${scheme}://file/Users/me/My%20Project/app.js:9:2`, options).at(-1),
      { filePath: '/Users/me/My Project/app.js', line: 9, column: 2 });
  }
  assert.deepEqual(parseTerminalFileReference('file:///Users/me/My%20Project/report%231.md#L8', options),
    [{ filePath: '/Users/me/My Project/report#1.md', line: 8, column: 1 }]);
});

test('Windows drive paths, home paths and editor URIs retain the drive and separators', () => {
  const parse = text => parseTerminalFileReference(text, { platform: 'win32', home: 'C:\\Users\\me' });
  assert.deepEqual(parse('C:\\work\\app.js:4:6').at(-1), { filePath: 'C:\\work\\app.js', line: 4, column: 6 });
  assert.equal(parse('C:/work/app.js')[0].filePath, 'C:\\work\\app.js');
  assert.equal(parse('~/notes.md')[0].filePath, 'C:\\Users\\me\\notes.md');
  assert.equal(parse('~\\notes.md')[0].filePath, 'C:\\Users\\me\\notes.md');
  assert.deepEqual(parse('vscode://file/C:/My%20Project/app.js:4:6').at(-1), { filePath: 'C:\\My Project\\app.js', line: 4, column: 6 });
  assert.equal(parse('file:///C:/My%20Project/app.js')[0].filePath, 'C:\\My Project\\app.js');
  for (const relative of ['src\\app.js', 'C:plan.md', '\\work\\plan.md', '/work/plan.md']) assert.deepEqual(parse(relative), [], relative);
});

test('unsupported schemes, relative file URIs, malformed URLs and network paths are rejected', () => {
  for (const reference of ['https://example.com/app.js', 'javascript:alert(1)', 'command:workbench.action.openSettings',
    'vscode://settings/foo', 'vscode://user:password@file/tmp/a.js', 'file://server/share/a.js', 'file:plan.md', 'file:/plan.md',
    'file:///tmp/a%00.js', 'vscode://file/tmp/%ZZ.js', '\\\\server\\share\\a.js', 'a\0.js', 'a\n.js']) {
    assert.deepEqual(parseTerminalFileReference(reference), [], reference);
  }
});

test('only existing absolute files become links; literal filenames precede location suffixes', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-terminal-link-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'daily-runs'));
  fs.writeFileSync(path.join(root, 'daily-runs', '2026-09-09.md'), '# Daily run');
  fs.writeFileSync(path.join(root, 'app.js'), 'line one\nline two');
  fs.writeFileSync(path.join(root, 'report#L10'), 'literal name');
  const names = ['daily-runs/2026-09-09.md', 'app.js:2:3', 'missing.md', 'daily-runs', 'report#L10'];
  const found = await resolveTerminalFiles([...names.map(name => path.join(root, name)), pathToFileURL(path.join(root, 'app.js')).href]);
  assert.equal(found[0].filePath, path.join(root, 'daily-runs', '2026-09-09.md'));
  assert.deepEqual(found[1], { filePath: path.join(root, 'app.js'), line: 2, column: 3 });
  assert.equal(found[2], null);
  assert.equal(found[3], null);
  assert.deepEqual(found[4], { filePath: path.join(root, 'report#L10') });
  assert.equal(found[5].filePath, path.join(root, 'app.js'));
  assert.deepEqual(await resolveTerminalFiles([null, 123, {}]), [null, null, null]);
  assert.deepEqual(await resolveTerminalFiles(Array(33).fill('app.js')), []);
});

test('relative files resolve against explicit session and project folders with labeled ambiguity', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-relative-link-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'session');
  const projectRoot = path.join(root, 'project');
  fs.mkdirSync(cwd); fs.mkdirSync(projectRoot);
  fs.writeFileSync(path.join(cwd, 'both.txt'), 'session');
  fs.writeFileSync(path.join(projectRoot, 'both.txt'), 'project');
  fs.writeFileSync(path.join(projectRoot, 'only.txt'), 'project only');
  const [both, only, missing, directory] = await resolveTerminalFiles(['both.txt:2:3', './only.txt', 'missing.txt', '.'], { cwd, projectRoot });
  assert.deepEqual(both.choices.map(c => [c.label, c.filePath, c.line, c.column]), [
    ['Session working directory', path.join(cwd, 'both.txt'), 2, 3],
    ['Project folder', path.join(projectRoot, 'both.txt'), 2, 3],
  ]);
  assert.equal(only.filePath, path.join(projectRoot, 'only.txt'));
  assert.equal(missing, null); assert.equal(directory, null);
  const [same] = await resolveTerminalFiles(['both.txt'], { cwd, projectRoot: cwd });
  assert.equal(same.filePath, path.join(cwd, 'both.txt'));
  assert.equal(same.choices, undefined);
  const [absolute] = await resolveTerminalFiles([path.join(cwd, 'both.txt')], { cwd, projectRoot });
  assert.deepEqual(absolute, { filePath: path.join(cwd, 'both.txt') });
});

test('bare plan filenames cannot open an unrelated plan in the process directory', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-plan-link-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const initialCwd = process.cwd();
  fs.writeFileSync(path.join(root, 'plan.md'), 'Unrelated plan');
  try {
    process.chdir(root);
    assert.deepEqual(await resolveTerminalFiles(['plan.md', './plan.md', 'file:plan.md']), [null, null, null]);
  } finally { process.chdir(initialCwd); }
});

test('a link of a document resolves from the document\'s folder, files and folders alike', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-doc-links-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'docs'));
  const from = path.join(root, 'docs', 'manual.md');
  for (const file of ['docs/manual.md', 'docs/my script.md', 'README.md']) fs.writeFileSync(path.join(root, file), '# x\n');
  fs.writeFileSync(path.join(root, 'tool.bin'), Buffer.from([0, 1, 2]));
  assert.deepEqual(await resolveDocumentLink('my script.md', from), { filePath: path.join(root, 'docs', 'my script.md'), viewable: true });
  assert.deepEqual(await resolveDocumentLink('../README.md#L3', from), { filePath: path.join(root, 'README.md'), line: 3, column: 1, viewable: true });
  assert.deepEqual(await resolveDocumentLink('..', from), { filePath: root, directory: true });
  assert.deepEqual(await resolveDocumentLink('../tool.bin', from), { filePath: path.join(root, 'tool.bin'), viewable: false });
  assert.equal(await resolveDocumentLink('nope.md', from), null);
  assert.equal(await resolveDocumentLink('https://example.com/a.md', from), null);
  assert.equal(await resolveDocumentLink('README.md', 'relative.md'), null);
});

test('a name or the end of a path is looked for in the session, project and attached folders', async t => {
  const { clearFileNameCache } = require('../file-name-search');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-name-link-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const projectRoot = path.join(root, 'notes');
  const app = path.join(root, 'app');
  const site = path.join(root, 'site');
  for (const dir of [projectRoot, path.join(app, 'src', 'chat'), path.join(app, 'node_modules', 'x'), path.join(site, 'src')]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(app, 'src', 'chat', 'ChatView.tsx'), 'a\nb\nc');
  fs.writeFileSync(path.join(app, 'src', 'main.ts'), '');
  fs.writeFileSync(path.join(site, 'src', 'main.ts'), '');
  fs.writeFileSync(path.join(app, 'node_modules', 'x', 'dep.js'), '');
  clearFileNameCache();
  const context = { cwd: projectRoot, projectRoot, folders: [app, site] };
  const [name, tail, cited, both, view, dep, absent] = await resolveTerminalFiles(
    ['ChatView.tsx', 'chat/ChatView.tsx', 'chat/ChatView.tsx:2:4', 'src/main.ts', 'View.tsx', 'dep.js', '/nowhere/ChatView.tsx'], context);
  const chatView = path.join(app, 'src', 'chat', 'ChatView.tsx');
  assert.deepEqual(name, { filePath: chatView });
  assert.deepEqual(tail, { filePath: chatView });
  assert.deepEqual(cited, { filePath: chatView, line: 2, column: 4 });
  assert.deepEqual(both.choices.map(c => [c.label, c.filePath]), [
    ['app/src/main.ts', path.join(app, 'src', 'main.ts')],
    ['site/src/main.ts', path.join(site, 'src', 'main.ts')],
  ]);
  assert.equal(view, null);
  assert.equal(dep, null);
  // An absolute path is where it says, or nowhere.
  assert.equal(absent, null);
  // Without folders to look in, a name stays unresolved.
  assert.deepEqual(await resolveTerminalFiles(['ChatView.tsx']), [null]);
});
