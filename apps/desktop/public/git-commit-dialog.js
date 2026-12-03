// git-commit-dialog.js — Commit Staged Changes: the one commit flow of the
// History tab (project-git-graph-view.js) and the Changes tab
// (project-git-view.js). openCommitDialog() reads what is checked out and
// staged, takes the message, and runs git-actions.js's commitStaged through
// runGitGraphAction. The dialog is git-graph-dialogs.js's own.
//
// The slot above the message (.git-commit-input-actions) is for actions on
// the message: registerCommitInputAction() adds one to every dialog.

const gitCommitInputActions = [];
// `${projectId}\0${repoPath}` -> a message not committed yet, so that Escape
// does not throw typed text away.
const gitCommitDrafts = new Map();

/**
 * `build(context)` returns an element for the slot, or nothing. context:
 * { projectId, repoPath, input, slot, getMessage(), setMessage(text), ready },
 * where `ready` resolves to { branch, detached, head, stagedFiles } once the
 * repository has been read, or to null when it could not be. Change the
 * message with setMessage, which also updates the Commit button.
 */
function registerCommitInputAction(build) {
  if (typeof build === 'function') gitCommitInputActions.push(build);
}

/** What a commit of `repoPath` would take now, and onto what. */
async function gitCommitReadTarget(projectId, repoPath) {
  const result = await window.api.getProjectGitInfo(projectId);
  if (!result || !result.ok) throw new Error((result && result.error) || 'Could not read the repository.');
  const repo = (result.repositories || []).find((item) => item.path === repoPath);
  if (!repo || !repo.git) throw new Error('This folder is not a Git repository.');
  const stagedFiles = (repo.changes || []).filter((change) => change.status !== 'conflicted'
    && !!change.indexStatus && change.indexStatus !== ' ' && change.indexStatus !== '?');
  return { branch: repo.branch || '', detached: !!repo.detached, head: repo.head || '', stagedFiles };
}

function gitCommitBranchLabel(target) {
  if (target.detached) return `detached HEAD${target.head ? ` at ${target.head}` : ''}`;
  // Before the first commit git cannot yet say what HEAD is called.
  return target.branch || 'first commit';
}

function gitCommitCountLabel(count) {
  return count ? `${count} staged file${count === 1 ? '' : 's'}` : 'No staged files';
}

function gitCommitErrorText(error) {
  const text = String(error || 'Git could not commit.');
  if (/"commitStaged" was cancelled$/.test(text)) return 'The commit was cancelled.';
  if (/"commitStaged" timed out$/.test(text)) return 'The commit took too long and was stopped: a hook may be stuck.';
  return text;
}

function gitCommitDoneText(result, message) {
  const subject = String(message).split('\n').map((line) => line.trim()).find(Boolean) || '';
  const short = subject.length > 72 ? `${subject.slice(0, 71)}…` : subject;
  const where = result.branch ? `to ${result.branch}` : '(detached HEAD)';
  return `Committed ${String(result.hash || '').slice(0, 8)} ${where}: ${short}`;
}

/** A line that says what happened and goes away; a click closes it sooner. */
function gitCommitToast(text) {
  if (typeof document === 'undefined' || !document.body) return;
  for (const old of document.body.querySelectorAll('.git-commit-toast')) old.remove();
  const toast = document.createElement('div');
  toast.className = 'git-commit-toast';
  toast.setAttribute('role', 'status');
  toast.textContent = text;
  toast.onclick = () => toast.remove();
  document.body.appendChild(toast);
  const timer = setTimeout(() => toast.remove(), 6000);
  timer?.unref?.();
}

/** History and Changes read the repository again: now when on screen, else when next shown. */
function gitCommitRefreshViews(projectId) {
  if (typeof gitGraphRefreshAfterCommit === 'function') gitGraphRefreshAfterCommit(projectId);
  if (typeof gitChangesRefreshAfterCommit === 'function') gitChangesRefreshAfterCommit(projectId);
}

/**
 * Ask for a message and commit what is staged in `repoPath`, a folder
 * attached to the project. Resolves { ok, hash, branch } after a commit, or
 * null when the dialog was cancelled. A failure stays in the dialog, with
 * git's own words and the message as typed.
 */
function openCommitDialog({ projectId, repoPath } = {}) {
  return new Promise((resolve) => {
    const key = `${projectId}\u0000${repoPath}`;
    const repoName = String(repoPath).split(/[\\/]/).filter(Boolean).pop() || String(repoPath);
    const commitKey = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform || '') ? '⌘+Enter' : 'Ctrl+Enter';
    const bodyHtml = `
      <div class="git-commit-target">
        <span class="git-commit-repo" title="${escapeAttr(repoPath)}">${escapeHtml(repoName)}</span>
        <span class="git-commit-branch">Reading repository…</span>
        <span class="git-commit-count"></span>
      </div>
      <div class="gg-dialog-warning git-commit-detached" role="alert" hidden></div>
      <div class="gg-field">
        <div class="git-commit-input-head">
          <label class="gg-field-label" for="git-commit-message">Message</label>
          <span class="git-commit-input-actions"></span>
        </div>
        <textarea id="git-commit-message" class="gg-field-input" rows="7" placeholder="Subject, then a blank line and the details"></textarea>
        <div class="git-commit-hint">The first line is the subject. ${commitKey} commits, Esc cancels.</div>
      </div>`;

    let target = null;
    const handle = gitGraphOpenDialog({
      title: 'Commit Staged Changes',
      bodyHtml,
      primaryLabel: 'Commit',
      focusSelector: '#git-commit-message',
      // A button of the slot keeps its own Enter, and Enter in the message is a new line.
      modifierEnterOnly: true,
      canSubmit: () => canCommit(),
      // While git (and the hooks) run, Cancel and Escape stop them.
      onBusyCancel: () => window.api.cancelGitGraphAction(projectId, repoPath, 'commitStaged'),
      onCancel: () => resolve(null),
      onSubmit: () => submit(),
      onIdle: () => sync(),
    });
    const { dialog } = handle;
    dialog.className += ' git-commit-dialog';
    const input = dialog.querySelector('#git-commit-message');
    const slot = dialog.querySelector('.git-commit-input-actions');
    const primary = dialog.querySelector('.gg-dialog-primary');
    input.value = gitCommitDrafts.get(key) || '';
    if (input.setSelectionRange) input.setSelectionRange(input.value.length, input.value.length);

    function canCommit() {
      return !!(target && target.stagedFiles.length && input.value.trim());
    }
    function sync() {
      primary.disabled = !canCommit();
    }
    function remember() {
      if (input.value) gitCommitDrafts.set(key, input.value);
      else gitCommitDrafts.delete(key);
    }
    function setMessage(text) {
      input.value = String(text ?? '');
      remember();
      sync();
    }
    input.oninput = () => { remember(); sync(); };
    sync();

    async function readTarget() {
      try {
        target = await gitCommitReadTarget(projectId, repoPath);
      } catch (err) {
        target = null;
        dialog.querySelector('.git-commit-branch').textContent = '';
        handle.showError(err.message);
        sync();
        return null;
      }
      dialog.querySelector('.git-commit-branch').textContent = `Branch: ${gitCommitBranchLabel(target)}`;
      dialog.querySelector('.git-commit-count').textContent = gitCommitCountLabel(target.stagedFiles.length);
      const warning = dialog.querySelector('.git-commit-detached');
      warning.hidden = !target.detached;
      if (target.detached) warning.textContent = 'HEAD is detached: this commit will be on no branch. Create a branch afterwards to keep it.';
      sync();
      return target;
    }

    async function submit() {
      const message = input.value;
      let result;
      try {
        result = await window.api.runGitGraphAction(projectId, repoPath, 'commitStaged', {
          message,
          expectedBranch: target.detached ? 'HEAD' : target.branch || undefined,
        });
      } catch (err) {
        result = { error: err.message };
      }
      // A hook can change files and the index even when it stops the commit.
      gitCommitRefreshViews(projectId);
      if (!result || result.error || !result.ok) {
        await readTarget();
        throw new Error(gitCommitErrorText(result && result.error));
      }
      gitCommitDrafts.delete(key);
      handle.close();
      gitCommitToast(gitCommitDoneText(result, message));
      resolve(result);
    }

    const ready = readTarget();
    const context = { projectId, repoPath, input, slot, getMessage: () => input.value, setMessage, ready };
    for (const build of gitCommitInputActions) {
      try {
        const element = build(context);
        if (element) slot.appendChild(element);
      } catch (err) {
        console.error('[git-commit] an input action failed', err);
      }
    }
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    openCommitDialog, registerCommitInputAction, gitCommitReadTarget, gitCommitBranchLabel,
    gitCommitCountLabel, gitCommitErrorText, gitCommitDoneText, gitCommitDrafts, gitCommitInputActions,
  };
}
