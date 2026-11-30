// Whether the way to a folder goes through a symbolic link that somebody other
// than root could have put there. Real folders and links where a test can make
// them; a small fake file system for owners, Windows, errors and root's links.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { goesThroughLink } = require('../folder-links');

const real = { fs, platform: process.platform };
const needsLinks = { skip: process.platform === 'win32' && 'making links needs rights there' };

/** A temporary folder by its real path, and what makes links in it that are a user's, even when root runs the tests. */
function tempFolder(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'folder-links-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return {
    base,
    folder: (...parts) => { const at = path.join(base, ...parts); fs.mkdirSync(at, { recursive: true }); return at; },
    link(target, ...parts) {
      const at = path.join(base, ...parts);
      fs.symlinkSync(target, at);
      if (process.getuid?.() === 0) fs.lchownSync(at, 65534, 65534);
      return at;
    },
  };
}

/** entries: path → 'folder', { to, uid } for a link, or { error } for what lstat throws. Anything else does not exist. */
function fakeFs(entries, platform = 'linux') {
  const asked = [];
  const entry = (at) => {
    asked.push(at);
    const found = entries[at];
    if (found?.error) throw Object.assign(new Error(found.error), { code: found.error });
    if (!found) throw Object.assign(new Error('not found'), { code: 'ENOENT' });
    return found;
  };
  return {
    asked, platform,
    fs: {
      lstatSync: (at) => { const found = entry(at); return { isSymbolicLink: () => !!found.to, uid: found.uid ?? 501 }; },
      readlinkSync: (at) => { const found = entry(at); if (found.unreadable) throw Object.assign(new Error('gone'), { code: 'ENOENT' }); return found.to; },
    },
  };
}

test('normal folders, and ones that do not exist, are accepted', (t) => {
  const { base, folder } = tempFolder(t);
  const work = folder('work', 'sub');
  for (const accepted of [work, `${work}/`, path.join(base, 'missing', 'deep'), '/']) {
    assert.equal(goesThroughLink(accepted, base, real), false, accepted);
  }
  assert.equal(goesThroughLink('work/sub', base, real), false, 'a relative one');
  assert.equal(goesThroughLink('missing', base, real), false);
});

test("the temporary folder's own path is accepted, also when the system reaches it through root's link", (t) => {
  const { base } = tempFolder(t);
  // On macOS this is /var/…, where /var is root's link to /private/var; elsewhere usually the same as the real path.
  assert.equal(goesThroughLink(path.join(os.tmpdir(), path.basename(base)), '/', real), false);
});

test('a user\'s link is refused wherever it is on the way', needsLinks, (t) => {
  const { base, folder, link } = tempFolder(t);
  folder('outside', 'inner');
  folder('work');
  link(path.join(base, 'outside'), 'absolute');
  link('outside', 'relative');
  link(path.join(base, 'absolute'), 'chain');
  link('loop-b', 'loop-a');
  link('loop-a', 'loop-b');
  link(path.join(base, 'nothing'), 'dangling');
  for (const refused of ['absolute', 'relative', 'chain', 'loop-a', 'dangling', 'absolute/inner', 'relative/missing']) {
    assert.equal(goesThroughLink(path.join(base, refused), base, real), true, refused);
    assert.equal(goesThroughLink(refused, base, real), true, `${refused}, relative`);
  }
  assert.equal(goesThroughLink(path.join(base, 'work'), base, real), false);
  // A relative folder is looked for from the start folder, and so is what is on the way to that.
  assert.equal(goesThroughLink('inner', path.join(base, 'absolute'), real), true);
  assert.equal(goesThroughLink('../absolute', path.join(base, 'work'), real), true);
});

test('".." is followed both as the system does and as text', needsLinks, (t) => {
  const { base, folder, link } = tempFolder(t);
  folder('outside');
  folder('work');
  link(path.join(base, 'outside'), 'work', 'link');
  // The system goes through the link, then up. As text the link is gone, but a CLI may not read it as text.
  assert.equal(goesThroughLink(`${base}/work/link/../work`, base, real), true);
  // The system stops at a part that does not exist. A CLI that reads it as text reaches the link.
  assert.equal(goesThroughLink(`${base}/work/missing/../link`, base, real), true);
  assert.equal(goesThroughLink(`${base}/work/../work/./`, base, real), false);
});

test("root's links are accepted, with every link met in their targets checked", () => {
  const entries = {
    '/link': { to: 'real/data', uid: 0 }, '/real': 'folder', '/real/data': 'folder', '/real/data/app': 'folder',
    '/chain': { to: '/link/app', uid: 0 },
    '/up': { to: '../../real', uid: 0 },
    '/mixed': { to: '/real/mine/app', uid: 0 }, '/real/mine': { to: '/real/data', uid: 501 },
    '/below': { to: '/real/below', uid: 0 }, '/real/below': 'folder', '/real/below/mine': { to: '/real/data', uid: 501 },
    '/gone': { to: '/nothing/here', uid: 0 },
  };
  const check = folder => goesThroughLink(folder, '/', fakeFs(entries));
  for (const accepted of ['/link', '/link/app', '/chain', '/up/data', '/gone', '/gone/deeper', '/link/../data']) {
    assert.equal(check(accepted), false, accepted);
  }
  for (const refused of ['/mixed', '/below/mine', '/real/mine', '/link/../mine']) assert.equal(check(refused), true, refused);
});

test('after root\'s link, ".." may be read either way, and neither may meet a link', () => {
  const entries = { '/a': 'folder', '/a/root': { to: '/b/c', uid: 0 }, '/b': 'folder', '/b/c': 'folder' };
  const check = extra => goesThroughLink('/a/root/../x', '/', fakeFs({ ...entries, ...extra }));
  assert.equal(check({ '/b/x': 'folder', '/a/x': 'folder' }), false);
  assert.equal(check({ '/b/x': { to: '/', uid: 501 }, '/a/x': 'folder' }), true, 'as the system follows it');
  assert.equal(check({ '/b/x': 'folder', '/a/x': { to: '/', uid: 501 } }), true, 'as text');
});

test('the owner is the link\'s own, not its target\'s', () => {
  const check = uid => goesThroughLink('/link', '/', fakeFs({ '/link': { to: '/target', uid }, '/target': 'folder' }));
  assert.equal(check(0), false);
  for (const uid of [1, 501, 65534]) assert.equal(check(uid), true, uid);
});

test('a loop of root\'s links is refused, and so are too many of them', () => {
  assert.equal(goesThroughLink('/a', '/', fakeFs({ '/a': { to: '/b', uid: 0 }, '/b': { to: 'a', uid: 0 } })), true);
  const self = fakeFs({ '/self': { to: 'self/again', uid: 0 } });
  assert.equal(goesThroughLink('/self', '/', self), true);
  assert.ok(self.asked.length < 200, 'it stops soon');
  const chain = (count) => {
    const entries = { [`/n${count}`]: 'folder' };
    for (let n = 0; n < count; n += 1) entries[`/n${n}`] = { to: `/n${n + 1}`, uid: 0 };
    return goesThroughLink('/n0', '/', fakeFs(entries));
  };
  assert.equal(chain(40), false);
  assert.equal(chain(41), true);
});

test('any error but a missing part is a refusal', () => {
  for (const error of ['EACCES', 'ENOTDIR', 'ELOOP', 'ENAMETOOLONG', 'EIO']) {
    assert.equal(goesThroughLink('/a/b', '/', fakeFs({ '/a': 'folder', '/a/b': { error } })), true, error);
  }
  assert.equal(goesThroughLink('/a/b', '/', fakeFs({ '/a': { error: 'EACCES' } })), true);
  assert.equal(goesThroughLink('/link', '/', fakeFs({ '/link': { to: '/x', uid: 0, unreadable: true } })), true,
    'a link that is there, then cannot be read');
  assert.equal(goesThroughLink('/a\0b', '/', real), true);
});

test('on Windows every link is refused, also with the uid 0 they all have there', () => {
  const entries = { 'C:\\work': 'folder', 'C:\\work\\app': 'folder', 'C:\\work\\link': { to: 'C:\\other', uid: 0 }, 'C:\\work\\app\\up': { to: '..', uid: 0 } };
  const check = (folder, from = 'C:\\work') => goesThroughLink(folder, from, fakeFs(entries, 'win32'));
  for (const accepted of ['C:\\work\\app', 'C:/work/app/', 'app', 'C:\\work\\missing']) assert.equal(check(accepted), false, accepted);
  for (const refused of ['C:\\work\\link', 'C:/work/link/inner', 'C:/work/link/../app', 'link', 'app/up', '.\\app\\..\\link']) assert.equal(check(refused), true, refused);
});

test('a folder that cannot be placed is refused', () => {
  assert.equal(goesThroughLink('work', 'relative', fakeFs({})), true);
  assert.equal(goesThroughLink('work', '/', fakeFs({})), false);
});
