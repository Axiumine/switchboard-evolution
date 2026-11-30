// licenses-dialog.js — the licences of the app and of what it ships: the list
// on the left, the text of the one picked on the right. Settings (About &
// licenses) and the app menu (Licenses…) open it. The documents come from
// license-documents.js, and their text is only ever shown as text.
(function () {
  let opened = false;

  function element(tag, className, text) {
    const el = document.createElement(tag);
    el.className = className;
    if (text) el.textContent = text;
    return el;
  }

  async function openLicensesDialog() {
    if (opened) return;
    opened = true;
    const opener = document.activeElement;
    let documents = [];
    let version = '';
    try {
      [documents, version] = await Promise.all([window.api.licenseDocuments.list(), window.api.getAppVersion()]);
    } catch {
      opened = false;
      return;
    }

    const overlay = element('div', 'new-session-overlay');
    const dialog = element('div', 'licenses-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', 'Licenses');
    const head = element('div', 'licenses-head');
    const closeBtn = element('button', 'settings-check-updates-btn licenses-close', 'Close');
    closeBtn.setAttribute('type', 'button');
    head.append(element('h3', 'licenses-title', 'Licenses'), element('span', 'licenses-version', `Switchboard Evolution v${version}`), closeBtn);
    const body = element('div', 'licenses-body');
    const list = element('div', 'licenses-list');
    const text = element('pre', 'licenses-text');
    // Reached with Tab, so that the arrow keys scroll it.
    text.setAttribute('tabindex', '0');
    body.append(list, text);
    dialog.append(head, body);
    overlay.append(dialog);

    let picked = null;
    const items = new Map();
    function show(content) {
      text.textContent = content;
      text.scrollTop = 0;
    }
    async function pick(doc) {
      if (doc.kind === 'page') {
        const result = await window.api.licenseDocuments.open(doc.id);
        if (result.error) show(result.error);
        return;
      }
      picked = doc.id;
      for (const [id, item] of items) item.setAttribute('aria-current', String(id === doc.id));
      const result = await window.api.licenseDocuments.read(doc.id);
      // Another one may have been picked while this one was read.
      if (picked === doc.id) show(result.error || result.text);
    }
    for (const doc of documents) {
      const item = element('button', 'licenses-item', doc.kind === 'page' ? `${doc.title} ↗` : doc.title);
      item.setAttribute('type', 'button');
      item.setAttribute('aria-current', 'false');
      if (doc.kind === 'page') item.setAttribute('title', 'Opens outside the app');
      item.addEventListener('click', () => pick(doc));
      items.set(doc.id, item);
      list.append(item);
    }

    function close() {
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      opened = false;
      if (opener && opener.focus) opener.focus();
    }
    function onKey(e) {
      if (e.key !== 'Escape') return;
      // Not also what Escape does in the page under it.
      e.preventDefault();
      e.stopPropagation();
      close();
    }
    closeBtn.addEventListener('click', close);
    document.addEventListener('keydown', onKey, true);
    document.body.append(overlay);
    closeBtn.focus();
    const first = documents.find(doc => doc.kind === 'text');
    if (first) pick(first);
  }

  window.openLicensesDialog = openLicensesDialog;
  // Licenses… in the app menu.
  window.api.licenseDocuments.onShow(openLicensesDialog);
})();
