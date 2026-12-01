// Dotenv files in the editor (public/editor/env.mjs): which files they are, how
// they are coloured, the errors found in them, and what the tab says.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

globalThis.window = globalThis.window || new EventTarget();
globalThis.localStorage = globalThis.localStorage || { getItem: () => null, setItem() {} };

const editorModule = name => import(pathToFileURL(path.join(__dirname, `../public/editor/${name}.mjs`)).href);

const problems = async (text) => (await editorModule('env')).envDiagnostics(text)
  .map(d => `${d.severity}:${text.slice(d.from, d.to)}:${d.message}`);

test('which files are dotenv files', async () => {
  const { languageName } = await editorModule('languages');
  for (const file of ['.env', '/p/.env', '.env.local', '.env.production.local', '.env.example', 'C:\\p\\.env.test', 'prod.env', 'a/b/staging.env']) {
    assert.equal(languageName(file), 'Env', file);
  }
  // A file with a language's own extension, or none of the names, is not.
  for (const file of ['.env.sh', '.env.local.js', '.env.json', 'local.env.sh', 'environment.ts', 'env', 'envrc', '.envrc']) {
    assert.notEqual(languageName(file), 'Env', file);
  }
  assert.equal(languageName('.env.sh'), 'Shell');
});

test('a valid file has no problems', async () => {
  const text = [
    '# the database', '', 'DB_HOST=localhost', 'DB_PORT=5432', 'export API_KEY=abc123  # inline comment',
    'GREETING="Hello, $NAME!"', "RAW='no $expansion here'", 'TICK=`back ticks`', 'URL=${BASE:-http://x}/v1',
    'MULTI="line one', 'line two"', 'EMPTY=', 'SPACED = value', 'Dotted.name-ok=1', '\tINDENTED=1', 'HASH=#not-a-comment', '',
  ].join('\n');
  assert.deepEqual(await problems(text), []);
  assert.deepEqual(await problems(''), []);
  assert.deepEqual(await problems('A=1\r\nB="two"\r\n# c\r\n'), [], 'CRLF line breaks');
});

test('a line that is not KEY=value is an error', async () => {
  assert.deepEqual(await problems('A=1\nthis is not an entry\nB=2'), ['error:this is not an entry:Expected KEY=value']);
  assert.deepEqual(await problems('FOO bar=1'), ['error:FOO bar=1:Expected KEY=value']);
  assert.deepEqual(await problems('=value'), ['error:=:Missing variable name before =']);
});

test('a bad variable name is an error', async () => {
  assert.deepEqual(await problems('1KEY=a'), ['error:1KEY:"1KEY" is not a valid variable name']);
  assert.deepEqual(await problems('MY$KEY=a'), ['error:MY$KEY:"MY$KEY" is not a valid variable name']);
});

test('a quote that never closes is an error, and swallows the rest like a reader does', async () => {
  assert.deepEqual(await problems('A="open\nB=2\nC=3'), ['error:"open:Unterminated double quote: the value never closes']);
  assert.deepEqual(await problems("A='open"), ["error:'open:Unterminated single quote: the value never closes"]);
  // An escaped quote does not close; a quote of the other kind inside is text.
  assert.deepEqual(await problems('A="say \\"hi\\""\nB="it\'s"\nC=\'say "hi"\''), []);
  assert.equal((await problems('A="open \\"')).length, 1);
});

test('text after the closing quote is an error; a comment is not', async () => {
  assert.deepEqual(await problems('A="x" y'), ['error:y:Unexpected text after the closing quote']);
  assert.deepEqual(await problems('A="x"   # fine\nB=\'x\'#fine'), []);
  assert.deepEqual(await problems('A="one\ntwo" three\nB=1'), ['error:three:Unexpected text after the closing quote']);
});

test('a ${ that never closes is an error', async () => {
  assert.deepEqual(await problems('A=${B'), ['error:${B:Unclosed ${']);
  assert.deepEqual(await problems('A="x ${B y"'), ['error:${B y:Unclosed ${']);
  assert.deepEqual(await problems("A='${B'"), [], 'single quotes are literal');
  assert.deepEqual(await problems('A=${B:-${C}} # ${'), []);
});

test('a name set twice, or without a value, is a warning', async () => {
  assert.deepEqual(await problems('A=1\nB=2\nA=3'), ['warning:A:A is already set on line 1']);
  assert.deepEqual(await problems('A="x\ny"\nA=2'), ['warning:A:A is already set on line 1']);
  assert.deepEqual(await problems('export FOO\nBAR'), [
    'warning:FOO:FOO has no value: write FOO= for an empty one',
    'warning:BAR:BAR has no value: write BAR= for an empty one',
  ]);
});

test('every problem sits in the text and in order', async () => {
  const { envDiagnostics } = await editorModule('env');
  const text = 'A=1\n???\nB="x" y\nA=2\nC="open';
  const found = envDiagnostics(text);
  assert.equal(found.length, 4);
  for (const d of found) assert.ok(d.from >= 0 && d.to > d.from && d.to <= text.length, JSON.stringify(d));
  assert.deepEqual(found.map(d => d.from), [...found.map(d => d.from)].sort((a, b) => a - b));
});

test('the tab check: valid, with errors, or none', async () => {
  const { syntaxCheck } = await editorModule('syntax-lint');
  assert.deepEqual(syntaxCheck('/p/.env', 'A=1\n'), { errors: 0, warnings: 0, first: '' });
  assert.deepEqual(syntaxCheck('/p/.env.local', 'A=1\nA=2\n'), { errors: 0, warnings: 1, first: '' });
  assert.deepEqual(syntaxCheck('/p/.env', 'A=1\nnot an entry\n'), { errors: 1, warnings: 0, first: 'Line 2: Expected KEY=value' });
  assert.equal(syntaxCheck('/p/readme.md', 'nope'), null);
  assert.equal(syntaxCheck('/p/local.env.sh', 'nope'), null);
  assert.equal(syntaxCheck('/p/.env', 'A=1\n'.repeat(400000)), null, 'a huge file is not checked');
});

test('the colours: names, values, interpolation, comments and mistakes', async () => {
  const { highlightCodeLines } = await editorModule('languages');
  const [line] = highlightCodeLines('KEY="a $B"', '.env');
  assert.match(line, /<span class="[^"]+">KEY<\/span>/, 'the name has a colour');
  assert.match(line, />\$B</, '$B is a token of its own');
  assert.ok(highlightCodeLines('# comment', '.env')[0].includes('<span'), 'a comment has a colour');
  const bad = highlightCodeLines('not an entry', '.env')[0];
  assert.ok(bad.includes('<span'), 'a line that is not an entry is marked');
  // A quote that spans lines is one value; the next entry starts clean.
  const lines = highlightCodeLines('A="one\ntwo"\nB=3', '.env');
  assert.equal(lines.length, 3);
  assert.match(lines[2], /<span class="[^"]+">B<\/span>/);
});

test('the editor has it: the language, the error check and the tab check', async () => {
  const fs = require('node:fs');
  const lint = fs.readFileSync(path.join(__dirname, '../public/editor/syntax-lint.mjs'), 'utf8');
  assert.match(lint, /name === 'Env'\) return envDiagnostics/);
  const setup = fs.readFileSync(path.join(__dirname, '../public/codemirror-setup.js'), 'utf8');
  assert.match(setup, /window\.cmSyntaxCheck = syntaxCheck/);
});
