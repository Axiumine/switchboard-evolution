// "New squad…" in a project's menu: a ready-made squad of sessions
// (squad-presets.js) for a goal, started where the project's or a track's
// sessions start (main.js start-squad, squad-launch.js). It looks like the
// schedule dialog and uses its styles.
//
// Depends on globals: SQUAD_PRESETS (squad-presets.js); escapeHtml,
// escapeAttr, harnessLabel, LAUNCH_CLIS (utils.js); loadProjects (projects-view.js).

/** A CLI for each member of a preset: its own, or the one in `chosen` for its name. */
function squadMembersHtml(presetId, chosen = {}) {
  return SQUAD_PRESETS[presetId].map(({ name, cli }) => {
    const current = chosen[name] || cli;
    const options = LAUNCH_CLIS.map(id => `<option value="${escapeAttr(id)}"${id === current ? ' selected' : ''}>${escapeHtml(harnessLabel(id))}</option>`).join('');
    return `<label><span>${escapeHtml(name)}</span><select class="settings-select" data-member="${escapeAttr(name)}">${options}</select></label>`;
  }).join('');
}

function squadDialogHtml(project) {
  const presets = Object.entries(SQUAD_PRESETS)
    .map(([id, members]) => `<option value="${escapeAttr(id)}">${escapeHtml(`${id}: ${members.map(one => one.name).join(', ')}`)}</option>`).join('');
  const tracks = (project.tracks || []).filter(track => track.status !== 'done')
    .map(track => `<option value="${escapeAttr(track.id)}">${escapeHtml(track.name)}</option>`).join('');
  const field = (label, description, control, wide = false) => `
    <div class="settings-field${wide ? ' settings-field-wide' : ''}">
      <div class="settings-field-info"><span class="settings-label">${label}</span><div class="settings-description">${description}</div></div>
      ${control}
    </div>`;
  return `
    <h3>New squad — ${escapeHtml(project.name)}</h3>
    ${field('Preset', 'The lead splits the goal and gives the others their tasks; the reviewer reviews them.',
      `<div class="settings-field-control"><select class="settings-select" id="sq-preset">${presets}</select></div>`)}
    ${field('Goal', 'What the squad must do. Every session gets it in its first prompt.',
      '<div class="settings-field-control"><textarea class="settings-input sd-prompt" id="sq-goal" rows="5" placeholder="What should the squad do?"></textarea></div>', true)}
    ${field('Track', "Its sessions land here and start where the track's sessions start",
      `<div class="settings-field-control"><select class="settings-select" id="sq-track"><option value="">General</option>${tracks}</select></div>`)}
    ${field('CLI', 'For each session of the squad',
      `<div class="settings-field-control sd-time-row" id="sq-members">${squadMembersHtml('pair')}</div>`, true)}
    <div class="sd-error" id="sq-error" hidden></div>
    <div class="new-session-actions">
      <span class="ws-flex"></span>
      <button type="button" class="new-session-cancel-btn">Cancel</button>
      <button type="button" class="new-session-start-btn">Start squad</button>
    </div>`;
}

/** What start-squad gets from the dialog's values. */
function squadRequest(project, { presetId, goal, trackId, clis }) {
  return { projectId: project.id, trackId: trackId || null, presetId, goal, clis };
}

function showSquadDialog(project) {
  const overlay = document.createElement('div');
  overlay.className = 'new-session-overlay';
  const dialog = document.createElement('div');
  dialog.className = 'new-session-dialog schedule-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.innerHTML = squadDialogHtml(project);
  overlay.appendChild(dialog);
  document.body.appendChild(overlay);

  const preset = dialog.querySelector('#sq-preset');
  const members = dialog.querySelector('#sq-members');
  const errorEl = dialog.querySelector('#sq-error');
  const startButton = dialog.querySelector('.new-session-start-btn');
  const chosenClis = () => Object.fromEntries([...members.querySelectorAll('select[data-member]')].map(select => [select.dataset.member, select.value]));
  // A member of the next preset with the same name keeps the CLI chosen for it.
  preset.onchange = () => { members.innerHTML = squadMembersHtml(preset.value, chosenClis()); };

  function close() { overlay.remove(); document.removeEventListener('keydown', onKey); }
  function showError(message) { errorEl.textContent = message; errorEl.hidden = false; }

  async function start() {
    if (startButton.disabled) return;
    const goal = dialog.querySelector('#sq-goal').value;
    if (!goal.trim()) { showError('Write the goal of the squad.'); return; }
    startButton.disabled = true;
    const result = await window.api.startSquad(squadRequest(project, {
      presetId: preset.value, goal, trackId: dialog.querySelector('#sq-track').value, clis: chosenClis(),
    }));
    // Sessions that started keep running: the dialog closes, and says what did not start.
    if (result?.sessions?.length || !result?.error) {
      close();
      loadProjects();
      if (result?.error) alert(result.error);
      return;
    }
    startButton.disabled = false;
    showError(result.error);
  }

  dialog.querySelector('.new-session-cancel-btn').onclick = close;
  startButton.onclick = start;
  function onKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) start();
  }
  document.addEventListener('keydown', onKey);
  setTimeout(() => dialog.querySelector('#sq-goal').focus(), 0);
}
