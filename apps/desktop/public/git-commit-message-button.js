// git-commit-message-button.js — in the Commit Staged Changes dialog
// (git-commit-dialog.js), a button above the message that writes it from what
// is staged, by rules and with no AI (main's commit-message.js). It looks like
// the prompt improver's button and, like it, never sends: committing stays the
// user's.
//
// A message already there is replaced without asking: it is typed over as an
// edit of the user's own, so Ctrl+Z (⌘Z) brings it back.

const GIT_COMMIT_GENERATE_LABEL = 'Write commit message';
const GIT_COMMIT_GENERATE_TITLE = 'Write a message from the staged changes (no AI). Ctrl+Z brings back what was there.';
const GIT_COMMIT_NOTHING_STAGED = 'Nothing is staged';

/** Put `message` in the field so that the field's own undo covers it. */
function gitCommitTypeMessage(context, message) {
  const { input } = context;
  input.focus();
  if (input.value !== message) {
    input.select?.();
    // insertText fires `input`, which the dialog takes as typing.
    const typed = typeof document.execCommand === 'function' && document.execCommand('insertText', false, message);
    if (!typed || input.value !== message) context.setMessage(message);
  }
  // The subject, not the end of a long list of files.
  input.setSelectionRange?.(0, 0);
  input.scrollTop = 0;
}

function gitCommitGenerateButton(context) {
  if (typeof window.api?.getProjectGitCommitMessage !== 'function') return null;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'git-commit-generate-btn';
  button.setAttribute('aria-label', GIT_COMMIT_GENERATE_LABEL);
  button.innerHTML = ICONS.sparkle(14);
  const enable = (on, title) => { button.disabled = !on; button.title = title; };
  enable(false, 'Reading the repository…');
  context.ready.then((target) => {
    if (target && target.stagedFiles.length) enable(true, GIT_COMMIT_GENERATE_TITLE);
    else enable(false, target ? GIT_COMMIT_NOTHING_STAGED : 'The repository could not be read');
  });

  // Not by disabling the button: a commit started meanwhile would leave it so.
  let writing = false;
  button.addEventListener('click', async () => {
    if (writing) return;
    writing = true;
    let result;
    try {
      result = await window.api.getProjectGitCommitMessage(context.projectId, context.repoPath);
    } catch (err) {
      result = { error: err.message };
    } finally {
      writing = false;
    }
    // Closed, or committing, meanwhile: the message stays as it is.
    if (context.input.isConnected === false || context.input.disabled) return;
    if (!result || !result.ok) gitCommitToast((result && result.error) || 'Could not read the staged changes.');
    else if (result.empty) enable(false, GIT_COMMIT_NOTHING_STAGED);
    else gitCommitTypeMessage(context, result.message);
  });
  return button;
}

if (typeof registerCommitInputAction === 'function') registerCommitInputAction(gitCommitGenerateButton);

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { gitCommitGenerateButton, gitCommitTypeMessage };
}
