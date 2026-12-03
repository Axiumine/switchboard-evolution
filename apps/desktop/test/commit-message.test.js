const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { generateCommitMessage, parseStagedChanges, categorize } = require('../commit-message');
const { readStagedChanges } = require('../git-actions');

/**
 * Staged changes as git writes them with -z. Each entry: [status, path,
 * added, deleted] or ['R100', oldPath, newPath, added, deleted]; added '-'
 * for a binary file.
 */
function staged(entries, diff = '') {
  let nameStatus = '';
  let numstat = '';
  for (const entry of entries) {
    const [status] = entry;
    if (status.startsWith('R')) {
      const [, from, to, added = 0, deleted = 0] = entry;
      nameStatus += `${status}\0${from}\0${to}\0`;
      numstat += `${added}\t${added === '-' ? '-' : deleted}\t\0${from}\0${to}\0`;
    } else {
      const [, file, added = 1, deleted = 0] = entry;
      nameStatus += `${status}\0${file}\0`;
      numstat += `${added}\t${added === '-' ? '-' : deleted}\t${file}\0`;
    }
  }
  return { nameStatus, numstat, diff };
}

const generate = (entries, diff) => generateCommitMessage(staged(entries, diff));
const subject = (entries, diff) => generate(entries, diff).subject;

test('nothing staged gives no message', () => {
  assert.equal(generateCommitMessage({ nameStatus: '', numstat: '' }), null);
  assert.equal(generateCommitMessage(), null);
});

test('reads name-status and numstat records, renames included', () => {
  const { nameStatus, numstat } = staged([['M', 'b.js', 3, 1], ['R087', 'old name.js', 'a.js', 2, 2], ['A', 'c.png', '-']]);
  assert.deepEqual(parseStagedChanges(nameStatus, numstat), [
    { status: 'renamed', path: 'a.js', oldPath: 'old name.js', added: 2, deleted: 2, binary: false },
    { status: 'modified', path: 'b.js', oldPath: null, added: 3, deleted: 1, binary: false },
    { status: 'added', path: 'c.png', oldPath: null, added: 0, deleted: 0, binary: true },
  ]);
});

test('each file has one category', () => {
  const expected = {
    ci: ['.github/workflows/release.yml', '.github/actions/setup/action.yml', '.gitlab-ci.yml', '.github/dependabot.yml', 'Jenkinsfile'],
    test: ['test/a.js', 'apps/desktop/test/fixtures/a.md', 'src/__tests__/a.ts', 'src/a.test.js', 'src/a.spec.tsx', 'pkg/a_test.go', 'test_a.py'],
    docs: ['README.md', 'docs/guide.html', 'docs/package.json', 'a/b.mdx', 'LICENSE', 'CHANGELOG', 'notes.rst'],
    build: ['package.json', 'apps/desktop/package-lock.json', 'yarn.lock', 'go.sum', 'requirements-dev.txt', 'Dockerfile',
      'tsconfig.base.json', 'vite.config.ts', 'electron-builder.yml', 'build/icon.png', 'scripts/after-pack-gh.js', 'scripts/build.sh', 'apps/mobile/app.json'],
    style: ['public/style.css', 'a.scss'],
    config: ['.gitignore', '.vscode/settings.json', 'eslint.config.js', 'jest.config.ts', 'config/app.yml', '.env.example'],
    asset: ['public/logo.png', 'font.woff2', 'a.pdf'],
    source: ['main.js', 'src/App.tsx', 'lib/data.json', 'scripts/sync-shared.mjs', 'latest.js', 'contest/a.js'],
  };
  for (const [category, paths] of Object.entries(expected)) {
    for (const file of paths) assert.equal(categorize(file), category, file);
  }
  assert.equal(categorize('tool.bin', true), 'asset');
});

test('docs, test, ci, build, style and chore when every file is of that kind', () => {
  assert.equal(subject([['M', 'README.md'], ['A', 'docs/guide.md']]), 'docs: update README.md and add guide.md');
  assert.equal(subject([['M', 'apps/desktop/test/a.test.js'], ['M', 'apps/desktop/test/b.test.js']]), 'test(desktop): update a.test.js and b.test.js');
  assert.equal(subject([['M', '.github/workflows/release.yml']]), 'ci(release): update release.yml');
  assert.equal(subject([['M', 'package.json'], ['M', 'package-lock.json']]), 'build: update package-lock.json and package.json');
  assert.equal(subject([['M', 'apps/desktop/public/style.css', 400, 2]]), 'style(desktop): update style.css');
  assert.equal(subject([['A', '.editorconfig']]), 'chore: add .editorconfig');
  assert.equal(subject([['A', 'public/one.png', '-'], ['A', 'public/two.png', '-']]), 'chore: add one.png and two.png');
});

test('without source files, documentation never wins over another kind', () => {
  assert.equal(subject([['M', 'package.json'], ['M', 'README.md']]), 'build: update package.json');
  assert.equal(subject([['M', '.github/workflows/a.yml'], ['M', 'README.md']]), 'ci: update a.yml');
  assert.equal(subject([['M', 'a.css'], ['M', 'README.md']]), 'style: update a.css');
  assert.equal(subject([['A', 'test/a.test.js'], ['M', '.editorconfig']]), 'test: add a.test.js');
  assert.equal(subject([['M', '.editorconfig'], ['M', 'README.md']]), 'chore: update .editorconfig');
  assert.equal(subject([['M', 'package.json'], ['M', '.github/workflows/a.yml']]), 'build: update package.json');
});

test('a new source file is a feat and names the new files', () => {
  assert.equal(
    subject([['A', 'apps/desktop/commit-message.js', 200], ['M', 'apps/desktop/main.js', 1], ['A', 'apps/desktop/test/commit-message.test.js', 90], ['M', 'apps/desktop/README.md', 3]]),
    'feat(desktop): add commit-message.js',
  );
});

test('a deleted or renamed source file is a refactor', () => {
  assert.equal(subject([['D', 'src/auth/old.js', 0, 40]]), 'refactor(old): remove old.js');
  assert.equal(subject([['D', 'src/auth/a.js', 0, 4], ['M', 'src/auth/b.js', 1, 1]]), 'refactor(auth): remove a.js and update b.js');
  assert.equal(subject([['R100', 'src/a.js', 'src/b.js'], ['M', 'src/c.js', 1, 1]]), 'refactor: rename a.js to b.js and update c.js');
});

test('modified source files: fix when small, feat when mostly new lines, else refactor', () => {
  assert.equal(subject([['M', 'apps/desktop/git.js', 10, 20]]), 'fix(git): update git.js');
  assert.equal(subject([['M', 'apps/desktop/git.js', 11, 20]]), 'refactor(git): update git.js');
  assert.equal(subject([['M', 'apps/desktop/git.js', 90, 30]]), 'feat(git): update git.js');
  assert.equal(subject([['M', 'apps/desktop/git.js', 89, 30]]), 'refactor(git): update git.js');
  // The tests and documents that come with a change do not count.
  assert.equal(subject([['M', 'src/a.js', 2, 2], ['A', 'test/a.test.js', 300]]), 'fix: update a.js');
  // Style sheets count with the code.
  assert.equal(subject([['M', 'src/a.js', 2, 2], ['M', 'src/a.css', 60, 0]]), 'feat: update a.css and a.js');
});

test('a mode change alone is a chore', () => {
  assert.equal(subject([['M', 'bin/run.sh', 0, 0]]), 'chore(run): update run.sh');
});

const reindented = [
  'diff --git a/src/a.js b/src/a.js', 'index 1..2 100644', '--- a/src/a.js', '+++ b/src/a.js',
  '@@ -1,2 +1,3 @@', '-const a = {b: 1,', '-  c: 2};', '+const a = {', '+    b: 1, c: 2', '+};', '',
].join('\n');

test('changes of whitespace alone are style', () => {
  assert.equal(subject([['M', 'src/a.js', 3, 2]], reindented), 'style(a): update a.js');
  // Where indentation means something it is not just style.
  assert.equal(subject([['M', 'src/a.py', 3, 2]], reindented), 'fix(a): update a.py');
  // One hunk with a real change is enough to say otherwise.
  assert.equal(subject([['M', 'src/a.js', 4, 3]], `${reindented}@@ -9 +10 @@\n-x = 1\n+x = 2\n`), 'fix(a): update a.js');
  // No diff text (too large to read): the line counts decide.
  assert.equal(subject([['M', 'src/a.js', 3, 2]]), 'fix(a): update a.js');
  assert.equal(subject([['M', 'src/a.js', 3, 2], ['M', 'lib.so', '-']], `${reindented}Binary files a/lib.so and b/lib.so differ\n`), 'fix: update a.js');
});

test('scope: the workspace several files share', () => {
  assert.equal(generate([['M', 'apps/desktop/a.js'], ['M', 'apps/desktop/public/b.js']]).scope, 'desktop');
  assert.equal(generate([['M', 'apps/mobile/src/a.ts'], ['M', 'apps/mobile/src/b.ts']]).scope, 'mobile');
  assert.equal(generate([['M', 'packages/shared/a.js'], ['M', 'packages/shared/a.d.ts']]).scope, 'shared');
});

test('scope: none for two workspaces, or in and out of one', () => {
  assert.equal(generate([['M', 'apps/desktop/a.js'], ['M', 'apps/mobile/b.ts']]).scope, null);
  assert.equal(generate([['M', 'apps/desktop/a.js'], ['M', 'tools/b.js']]).scope, null);
  assert.equal(generate([['M', 'src/a.js'], ['M', 'tools/b.js']]).scope, null);
  assert.equal(generate([['R100', 'apps/mobile/a.js', 'apps/desktop/a.js'], ['M', 'apps/desktop/b.js']]).scope, null);
});

test('scope: documentation that comes with other files does not count', () => {
  assert.equal(generate([['M', 'apps/desktop/a.js'], ['M', 'apps/desktop/b.js'], ['M', 'README.md']]).scope, 'desktop');
  assert.equal(generate([['M', 'apps/desktop/git.js'], ['M', 'AGENTS.md']]).scope, 'desktop');
});

test('scope: the deepest shared folder that says something', () => {
  assert.equal(generate([['M', 'src/auth/login.js'], ['M', 'src/auth/logout.js']]).scope, 'auth');
  assert.equal(generate([['M', 'tools/src/a.js'], ['M', 'tools/src/b.js']]).scope, 'tools');
  assert.equal(generate([['M', 'src/a.js'], ['M', 'src/b.js']]).scope, null);
});

test('scope: one file gives its name, unless the name says little', () => {
  assert.equal(generate([['M', 'apps/desktop/git-actions.js']]).scope, 'git-actions');
  assert.equal(generate([['M', 'apps/desktop/public/index.html']]).scope, 'desktop');
  assert.equal(subject([['M', 'apps/desktop/package.json']]), 'build(desktop): update package.json');
  assert.equal(subject([['M', 'README.md']]), 'docs: update README.md');
  assert.equal(subject([['M', '.gitignore']]), 'chore: update .gitignore');
  assert.equal(generate([['M', 'src/a-file-with-a-very-long-name-indeed.js']]).scope, null);
});

test('scope: never the type again', () => {
  assert.equal(subject([['M', 'docs/a.md'], ['M', 'docs/b.md']]), 'docs: update a.md and b.md');
  assert.equal(subject([['M', 'test/a.js'], ['M', 'test/b.js']]), 'test: update a.js and b.js');
});

test('renames', () => {
  assert.equal(subject([['R100', 'src/old.js', 'src/new.js']]), 'refactor(new): rename old.js to new.js');
  assert.equal(subject([['R090', 'src/a.js', 'lib/a.js', 1, 1]]), 'refactor(a): rename src/a.js to lib/a.js');
  assert.equal(subject([['R100', 'docs/a.md', 'docs/b.md']]), 'docs(b): rename a.md to b.md');
  assert.equal(
    subject([['R100', 'apps/desktop/public/a.js', 'apps/desktop/public/c.js'], ['R100', 'apps/desktop/public/b.js', 'apps/desktop/public/d.js']]),
    'refactor(desktop): rename 2 files in public',
  );
  assert.equal(generate([['R100', 'src/old.js', 'src/new.js'], ['A', 'src/c.js']]).body, 'Added:\n- src/c.js (+1 -0)\n\nRenamed:\n- src/old.js -> src/new.js (+0 -0)');
});

test('files with the same name are told apart by their folders', () => {
  assert.equal(subject([['M', 'src/a/index.js'], ['M', 'src/b/index.js']]), 'fix: update a/index.js and b/index.js');
});

test('the body groups the files with their line counts', () => {
  const result = generate([['M', 'src/b.js', 3, 1], ['A', 'src/a.js', 12], ['D', 'src/c.js', 0, 40], ['A', 'src/logo.png', '-']]);
  assert.equal(result.body, [
    'Added:', '- src/a.js (+12 -0)', '- src/logo.png (binary)', '',
    'Modified:', '- src/b.js (+3 -1)', '',
    'Deleted:', '- src/c.js (+0 -40)',
  ].join('\n'));
  assert.equal(result.message, `${result.subject}\n\n${result.body}`);
  assert.equal(result.files, 4);
});

test('one file needs no body', () => {
  const result = generate([['M', 'src/a.js']]);
  assert.equal(result.body, '');
  assert.equal(result.message, result.subject);
});

test('many files are counted, and the body is capped with a total', () => {
  const entries = [];
  for (let i = 0; i < 40; i += 1) entries.push(['M', `apps/desktop/public/m${String(i).padStart(2, '0')}.js`, 2, 1]);
  entries.push(['D', 'apps/desktop/public/gone.js', 0, 5], ['M', 'apps/desktop/main.js', 1, 0]);
  const result = generate(entries);
  assert.equal(result.subject, 'refactor(desktop): update 42 files');
  const listed = result.body.split('\n').filter(line => /^- apps/.test(line));
  assert.equal(listed.length, 20);
  assert.match(result.body, /Modified:\n- apps\/desktop\/main\.js \(\+1 -0\)/);
  assert.match(result.body, /- and 22 more\n/);
  assert.match(result.body, /Deleted:\n- apps\/desktop\/public\/gone\.js \(\+0 -5\)/);
  assert.match(result.body, /\n\n42 files changed, \+81 -45$/);

  // "in apps" would say nothing.
  const bump = generate(['desktop/package.json', 'desktop/package-lock.json', 'mobile/package.json'].map(file => ['M', `apps/${file}`]));
  assert.equal(bump.subject, 'build: update 3 files');

  const added = generate([1, 2, 3].map(i => ['A', `apps/desktop/public/n${i}.js`]));
  assert.equal(added.subject, 'feat(desktop): add 3 files in public');
});

test('the subject never passes 72 characters', () => {
  const long = 'a-component-with-a-name-that-goes-on-and-on-and-on';
  const two = generate([['M', `apps/desktop/public/${long}-one.js`], ['M', `apps/desktop/public/${long}-two.js`]]);
  assert.equal(two.subject, 'fix(desktop): update 2 files in public');
  const one = generate([['M', `src/${long}-${long}.js`]]);
  assert.equal([...one.subject].length, 72);
  assert.ok(one.subject.endsWith('…'));
});

test('a control character in a file name stays out of the message', () => {
  const result = generate([['M', 'src/a\nb.js'], ['M', 'src/c.js']]);
  assert.equal(result.subject, 'fix: update a?b.js and c.js');
  assert.equal(result.body.split('\n').length, 3);
});

test('binary files alone are a chore', () => {
  const result = generate([['M', 'resources/model.dat', '-']]);
  assert.equal(result.subject, 'chore(model): update model.dat');
});

test('the same changes give the same message, in whatever order git lists them', () => {
  const entries = [['M', 'src/b.js', 3, 1], ['A', 'src/a.js', 12], ['D', 'src/c.js', 0, 40]];
  assert.deepEqual(generate(entries), generate(entries));
  assert.deepEqual(generate(entries), generate([...entries].reverse()));
});

// --- Against a real repository ---------------------------------------------

function repository(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-message-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => cp.execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '-q', '-b', 'main', '.');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  const write = (file, content) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  };
  return { dir, git, write };
}

test('reads the staged changes of a repository, before its first commit too', async (t) => {
  const { dir, git, write } = repository(t);
  assert.equal(generateCommitMessage(await readStagedChanges(dir)), null);

  write('src/a.js', 'one\ntwo\n');
  write('untracked.js', 'x\n');
  git('add', 'src/a.js');
  const result = generateCommitMessage(await readStagedChanges(dir));
  assert.equal(result.message, 'feat(a): add a.js');
});

test('reads renames and binary files whatever the repository settings, from a subfolder too', async (t) => {
  const { dir, git, write } = repository(t);
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');
  write('src/old name.js', `${lines}\n`);
  write('image.png', Buffer.from([0, 1, 2]));
  write('lib/keep.js', 'k\n');
  git('add', '-A');
  git('commit', '-qm', 'start');
  git('config', 'diff.renames', 'false');
  git('config', 'diff.relative', 'true');
  git('config', 'diff.noprefix', 'true');
  git('mv', 'src/old name.js', 'src/new name.js');
  write('image.png', Buffer.from([0, 3]));
  git('add', '-A');
  // Not staged: it must not be read.
  write('lib/keep.js', 'changed\n');

  const changes = await readStagedChanges(path.join(dir, 'lib'));
  assert.deepEqual(parseStagedChanges(changes.nameStatus, changes.numstat), [
    { status: 'modified', path: 'image.png', oldPath: null, added: 0, deleted: 0, binary: true },
    { status: 'renamed', path: 'src/new name.js', oldPath: 'src/old name.js', added: 0, deleted: 0, binary: false },
  ]);
  assert.match(changes.diff, /rename to src\/new name\.js/);
  assert.equal(generateCommitMessage(changes).subject, 'refactor: rename old name.js to new name.js');
});

test('a reformatted file in a repository is style', async (t) => {
  const { dir, git, write } = repository(t);
  write('a.js', 'if (x) { y(); }\n');
  git('add', '-A');
  git('commit', '-qm', 'start');
  write('a.js', 'if (x) {\n  y();\n}\n');
  git('add', '-A');
  assert.equal(generateCommitMessage(await readStagedChanges(dir)).subject, 'style(a): update a.js');
});
