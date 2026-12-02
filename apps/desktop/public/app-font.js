// app-font.js — the fonts of the whole app (Settings > Application > Interface
// Font and Code Font), the terminals apart: they keep their own. The style
// sheets draw the app's text with var(--ui-font, <the app's own stack>) and its
// fixed-width text with var(--mono-font, <the app's own stack>); this sets the
// two on <html>, in every window, from a copy of the choices kept in
// localStorage. The settings themselves are `uiFont` and `codeFont` in the
// global settings: AppFont.sync() brings the copies in line with them, and the
// other windows follow through the `storage` event.
//
// With 'default' nothing is set, and the app looks as it always has. The fonts
// the app carries are declared in app-font.css; Visual Studio Code's are the
// ones of the system, which it draws with by default.
(function () {
  const DEFAULT = 'default';
  const KINDS = {
    uiFont: {
      variable: '--ui-font',
      attribute: 'data-ui-font',
      stacks: {
        inter: "'Inter Variable', Inter, sans-serif",
        // Visual Studio Code's workbench: macOS, Windows, Linux.
        vscode: "-apple-system, BlinkMacSystemFont, 'Segoe WPC', 'Segoe UI', system-ui, 'Ubuntu', 'Droid Sans', sans-serif",
      },
    },
    codeFont: {
      variable: '--mono-font',
      attribute: 'data-code-font',
      stacks: {
        jetbrainsMono: "'JetBrains Mono Variable', 'JetBrains Mono', monospace",
        firaCode: "'Fira Code Variable', 'Fira Code', monospace",
        sourceCodePro: "'Source Code Pro Variable', 'Source Code Pro', monospace",
        inconsolata: "'Inconsolata Variable', 'Inconsolata', monospace",
        // Visual Studio Code's editor: macOS, Windows, Linux.
        vscode: "Menlo, Monaco, Consolas, 'Droid Sans Mono', monospace",
      },
    },
  };

  const storageKey = setting => `switchboard-e.${setting}`;

  /** A choice the setting accepts; anything else is the default. */
  function normalize(setting, id) {
    return Object.prototype.hasOwnProperty.call(KINDS[setting].stacks, id) ? id : DEFAULT;
  }

  const shown = Object.fromEntries(Object.keys(KINDS).map(setting => [setting, DEFAULT]));

  // What draws or measures text by itself (the editors) listens to 'app-font-changed'.
  function announce() {
    try { window.dispatchEvent(new CustomEvent('app-font-changed')); } catch (err) { console.warn('[app-font]', err); }
  }

  function paint(setting, id) {
    const choice = normalize(setting, id);
    if (choice === shown[setting]) return choice;
    shown[setting] = choice;
    const { variable, attribute, stacks } = KINDS[setting];
    const root = document.documentElement;
    if (choice === DEFAULT) {
      root.style.removeProperty(variable);
      root.removeAttribute(attribute);
    } else {
      root.style.setProperty(variable, stacks[choice]);
      root.setAttribute(attribute, choice);
    }
    announce();
    return choice;
  }

  function stored(setting) {
    try { return localStorage.getItem(storageKey(setting)); } catch { return null; }
  }

  function remember(setting, choice) {
    try {
      if (choice === DEFAULT) localStorage.removeItem(storageKey(setting));
      else localStorage.setItem(storageKey(setting), choice);
    } catch {}
  }

  for (const setting of Object.keys(KINDS)) paint(setting, stored(setting));
  window.addEventListener('storage', (e) => {
    for (const setting of Object.keys(KINDS)) if (e.key === storageKey(setting)) paint(setting, e.newValue);
  });
  // A font file arrives after the text that asks for it: its widths are new then.
  document.fonts?.addEventListener?.('loadingdone', announce);

  window.AppFont = {
    DEFAULT,
    SETTINGS: Object.keys(KINDS),
    /** The choices of a setting, the default first. */
    choices: setting => [DEFAULT, ...Object.keys(KINDS[setting].stacks)],
    normalize,
    /** The choice this window shows. */
    current: setting => shown[setting],
    /** Show a font here and in every other window (the caller saves the setting). */
    apply(setting, id) { const choice = paint(setting, id); remember(setting, choice); return choice; },
    /** At start and when the settings change elsewhere: the saved ones win over the copies. */
    sync(globalSettings) {
      for (const setting of Object.keys(KINDS)) {
        const choice = normalize(setting, globalSettings && globalSettings[setting]);
        if (choice !== normalize(setting, stored(setting))) this.apply(setting, choice);
      }
    },
  };
})();
