// repo-web-link.js — the button beside a repository's name that opens its page
// (on GitHub, GitLab or whichever host its remote is on) in the browser: on the
// folder chips of a project's page (projects-view.js) and beside the name of a
// folder's group in the Session Overview (session-overview-groups.js). It shows
// only for a folder whose repository has such a page (repo-web-url.js, in the
// main process).
//
// Depends on: escapeAttr (utils.js); ICONS (icons.js).

// A page is asked for again, at the next draw of its folder, once it is this
// old: a remote added or changed meanwhile is picked up.
const REPO_WEB_LINK_TTL_MS = 30 * 1000;

// Folder path -> { at, url, request }: when it was answered, the page (or
// null), and the question still waiting for its answer.
const repoWebLinks = new Map();

function repoWebLinkTitle(url) {
  return url ? `Open ${url} in the browser` : '';
}

/** The button's markup for a folder, as far as its page is known: hidden until there is one. */
function repoWebLinkHtml(folderPath) {
  const url = repoWebLinks.get(folderPath)?.url || '';
  return `<button type="button" class="repo-web-link" data-repo-path="${escapeAttr(folderPath)}" title="${escapeAttr(repoWebLinkTitle(url))}" aria-label="Open the repository's page in the browser"${url ? '' : ' hidden'}>${ICONS.globe(12)}</button>`;
}

function paintRepoWebLink(button) {
  const url = repoWebLinks.get(button.dataset.repoPath)?.url || '';
  button.hidden = !url;
  button.title = repoWebLinkTitle(url);
}

/** Asks for a folder's page, unless it was asked lately, then updates the folder's buttons. */
function loadRepoWebLink(folderPath) {
  const known = repoWebLinks.get(folderPath);
  if (known?.request) return known.request;
  if (known && Date.now() - known.at < REPO_WEB_LINK_TTL_MS) return Promise.resolve();
  const entry = { at: 0, url: known?.url || null, request: null };
  repoWebLinks.set(folderPath, entry);
  const answered = url => {
    Object.assign(entry, { at: Date.now(), url, request: null });
    for (const button of document.querySelectorAll('.repo-web-link')) {
      if (button.dataset.repoPath === folderPath) paintRepoWebLink(button);
    }
  };
  // A question that fails keeps what was known.
  entry.request = window.api.getFolderRepoUrl(folderPath).then(
    result => answered(result?.ok ? result.url : entry.url),
    () => answered(entry.url),
  );
  return entry.request;
}

/** Wires the buttons under `root`, which was just drawn, and fills in their pages. */
function bindRepoWebLinks(root) {
  for (const button of root?.querySelectorAll('.repo-web-link') || []) {
    const folderPath = button.dataset.repoPath;
    // The button sits in headers that do something of their own on a click.
    button.onclick = event => {
      event.stopPropagation();
      const url = repoWebLinks.get(folderPath)?.url;
      if (url) window.api.openExternal(url);
    };
    paintRepoWebLink(button);
    loadRepoWebLink(folderPath);
  }
}

/** The button of `folderPath` right after `name`, in its parent; with no path, none. Safe to call on every draw. */
function placeRepoWebLink(name, folderPath) {
  const parent = name?.parentElement;
  if (!parent) return;
  let button = parent.querySelector('.repo-web-link');
  if (button && button.dataset.repoPath !== folderPath) {
    button.remove();
    button = null;
  }
  if (!folderPath) return;
  if (!button) name.insertAdjacentHTML('afterend', repoWebLinkHtml(folderPath));
  bindRepoWebLinks(parent);
}
