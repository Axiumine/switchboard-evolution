// repo-web-url.js — the web page of a folder's repository (on GitHub, GitLab,
// Bitbucket, Azure DevOps or another git host), worked out from its remotes.
// The button beside a repository's name opens it (public/repo-web-link.js).
// Only the URL of a remote is read: nothing is asked of the host.

const path = require('path');
const git = require('./git');

const SSH_PROTOCOLS = new Set(['ssh:', 'git:', 'git+ssh:', 'ssh+git:']);

// Hosts that take git over ssh under another name than the one of their pages.
const SSH_HOSTS = new Map([
  ['ssh.github.com', 'github.com'],
  ['altssh.gitlab.com', 'gitlab.com'],
  ['altssh.bitbucket.org', 'bitbucket.org'],
]);
// An alias for a second account (Host github.com-work in ~/.ssh/config).
const SSH_ALIAS_RE = /^(github\.com|gitlab\.com|bitbucket\.org)-.+$/;
// Azure DevOps over ssh names a repository v3/ORG/PROJECT/REPO.
const AZURE_SSH_HOSTS = new Set(['ssh.dev.azure.com', 'vs-ssh.visualstudio.com']);

function decodeSegment(segment) {
  try { return decodeURIComponent(segment); } catch { return segment; }
}

/** A remote's path as its segments, without the slashes around it and the final ".git". */
function pathSegments(remotePath) {
  const segments = remotePath.split('/').filter(Boolean).map(decodeSegment);
  if (segments.length) segments.push(segments.pop().replace(/\.git$/, ''));
  return segments.filter(Boolean);
}

function pageUrl(protocol, host, segments) {
  if (!segments.length || segments.some(s => s === '.' || s === '..')) return null;
  return `${protocol}//${host}/${segments.map(encodeURIComponent).join('/')}`;
}

function sshPageUrl(sshHost, remotePath) {
  const lower = sshHost.toLowerCase();
  const alias = SSH_ALIAS_RE.exec(lower);
  const host = alias ? alias[1] : SSH_HOSTS.get(lower) || lower;
  // A name without a dot is an alias of ~/.ssh/config: no page can be told from it.
  if (!/^[\w-]+(\.[\w-]+)+$/.test(host)) return null;
  const segments = pathSegments(remotePath);
  // A path in the home folder of a server's account is not a hosted repository.
  if (segments[0]?.startsWith('~')) return null;
  if (AZURE_SSH_HOSTS.has(host)) {
    if (segments.length !== 4 || segments[0] !== 'v3') return null;
    const [, org, project, repo] = segments;
    return pageUrl('https:', 'dev.azure.com', [org, project, '_git', repo]);
  }
  return pageUrl('https:', host, segments);
}

/**
 * The web page of a repository, from the URL of one of its remotes: http(s),
 * ssh://, git:// or scp-like (git@host:owner/repo). Null for a local path and
 * for anything else no page can be told from. The user name, password or token
 * a URL carries never reach the page's.
 */
function remoteWebUrl(url) {
  const text = typeof url === 'string' ? url.trim() : '';
  if (/^[a-z][\w+.-]*:\/\//i.test(text)) {
    let parsed;
    try { parsed = new URL(text); } catch { return null; }
    // The pages are where the clone is: the same protocol, host and port.
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return pageUrl(parsed.protocol, parsed.host, pathSegments(parsed.pathname));
    }
    // The port of an ssh or git URL is not the one of the pages.
    return SSH_PROTOCOLS.has(parsed.protocol) ? sshPageUrl(parsed.hostname, parsed.pathname) : null;
  }
  // [user@]host:path. A "host" of one letter is a Windows drive.
  const scp = /^(?:[^@/\\\s]+@)?([^/\\:@\s]{2,}):(.+)$/.exec(text);
  return scp ? sshPageUrl(scp[1], scp[2]) : null;
}

const remoteRank = name => (name === 'origin' ? 0 : name === 'upstream' ? 1 : 2);

/** The page that stands for a repository: origin's, else upstream's, else the one of the first remote that has a page. */
function repositoryWebUrl(remotes) {
  const ordered = [...(remotes || [])].sort((a, b) => remoteRank(a.name) - remoteRank(b.name));
  for (const remote of ordered) {
    const page = remoteWebUrl(remote.url);
    if (page) return page;
  }
  return null;
}

/** { ok, url } for a folder: its repository's page; url null outside a repository and without a remote that has one. */
async function folderWebUrl(folderPath) {
  // A relative or empty path would be read from the app's own working folder.
  if (!folderPath || !path.isAbsolute(folderPath)) return { ok: true, url: null };
  return { ok: true, url: repositoryWebUrl(await git.remoteList(folderPath)) };
}

module.exports = { remoteWebUrl, repositoryWebUrl, folderWebUrl };
