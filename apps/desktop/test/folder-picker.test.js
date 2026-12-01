const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { pickerStartFolder } = require('../folder-picker');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-picker-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const repo = path.join(root, 'code', 'api');
const other = path.join(root, 'docs', 'site');
for (const dir of [repo, other]) fs.mkdirSync(dir, { recursive: true });

test('the picker starts in the parent of the first folder given', () => {
  assert.equal(pickerStartFolder([repo, other]), path.join(root, 'code'));
  assert.equal(pickerStartFolder([`${repo}${path.sep}`]), path.join(root, 'code'));
});

test('a folder that is gone still starts the picker beside it', () => {
  assert.equal(pickerStartFolder([path.join(root, 'code', 'removed')]), path.join(root, 'code'));
});

test('a folder with no parent on disk gives way to the next one', () => {
  assert.equal(pickerStartFolder([path.join(root, 'nowhere', 'api'), other]), path.join(root, 'docs'));
});

test('with no usable folder the system chooses', () => {
  assert.equal(pickerStartFolder([undefined, null, '', 'relative/dir', 7]), undefined);
});

test('Attach opens the picker after the folder attached last, a worktree after its repository', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/projects-view.js'), 'utf8');
  const flow = source.slice(source.indexOf('function lastAttachedFolder'), source.indexOf('/** The repository question'));
  const asked = [];
  const context = vm.createContext({ window: { api: { browseFolder: async last => { asked.push(last); return null; } } } });
  vm.runInContext(flow, context);
  await context.attachFolderAsk({ folders: [] });
  await context.attachFolderAsk({ folders: [{ path: '/code/web' }, { path: '/code/api' }] });
  await context.attachFolderAsk({ folders: [{ path: '/p/repos/api', mode: 'worktree', sourcePath: '/src/api' }] });
  assert.deepEqual(asked, [null, '/code/api', '/src/api']);
});
