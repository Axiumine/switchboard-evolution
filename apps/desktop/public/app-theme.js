// app-theme.js — the app theme (Settings > Application > App Theme) in this
// window: the whole app follows a Visual Studio Code theme (app-themes.js).
// Every page loads it in its head, after the style sheets and accent.js, so
// that a window is first painted in the theme, from the copy of the choice
// kept in localStorage. The setting itself is `appTheme` in the global
// settings: AppTheme.sync() brings the copy in line with it, and the other
// windows follow through the `storage` event.
//
// The default theme, 'switchboard', changes nothing: nothing is added to the
// page and nothing is watched. With another theme:
//  - each of the app's own style sheets is read again from its file and put in
//    the page recoloured, right after its <link>, whose sheet is switched off.
//    From the file and not from the CSSOM: Chromium writes a shorthand holding
//    var() that is later overridden in part ("border: 2px solid x;
//    border-top-color: var(--accent)") as empty longhands, which would lose it.
//  - the regions Visual Studio Code paints on their own take their colours as
//    variables on <html> (--vs-*, --cm-*, --code-*), which app-theme.css and
//    the editor's modules draw from;
//  - the colours scripts set on single elements (INLINE) are recoloured where
//    they are set, and again at every change.
// Terminals and editors take their palettes from here, and redraw at
// 'app-theme-changed'.
(function () {
  const KEY = 'switchboard-e.appTheme';
  // Never recoloured: the regions' rules, written for the themes, and the
  // fonts' rules, which have no colours.
  const OWN_SHEETS = new Set(['app-theme.css', 'app-font.css']);
  // The elements whose colours scripts set: stars, project and track marks,
  // repository colours, tool bullets, charts, the Git graph, risk levels.
  const INLINE = [
    '.session-pin', '.pane-pin', '.proj-mark', '.pane-tag', '.pane-sec', '.tcard-name', '.ws-trow-dot', '.jsonl-tool-bullet',
    '.pm-dot', '.pm-slice', '.pr-label', '.fp-toolbar-btn', '[style*="--repo-color"]', '[style*="--kn-risk"]',
    '.gg-graph-svg [fill]', '.gg-graph-svg [stroke]',
  ].join(', ');
  const ATTRIBUTES = ['style', 'fill', 'stroke'];
  // Terminals and editors take their palettes, and change too often to be watched.
  const OWN_COLORS = '.xterm, .cm-scroller';

  const Themes = window.AppThemes;
  const root = document.documentElement;

  let theme = null;
  let painted = ''; // the theme the page is drawn with; '' for the app's own look
  let recolor = Themes.createRecolor(null);
  const files = new Map(); // a style sheet's address → its text, as in the file
  const standIns = new Map(); // <link> → the recoloured <style> in its place
  const originals = new WeakMap(); // element → { attribute: { original, written } }
  const frames = new Map(); // a preview's frame → the style sheet of its page
  let themeStyle = null; // the variables and the code colours
  let observer = null;

  const stored = () => { try { return localStorage.getItem(KEY); } catch { return null; } };

  function remember(id) {
    try {
      if (Themes.getAppTheme(id)) localStorage.setItem(KEY, id);
      else localStorage.removeItem(KEY);
    } catch {}
  }

  // ── The style sheets ───────────────────────────────────────────────

  /** The file name of a style sheet of the app's own (beside the page), else null. */
  function appSheetName(link) {
    const folder = new URL('.', document.baseURI).href;
    const href = link.href || '';
    if (!href.startsWith(folder)) return null;
    const name = href.slice(folder.length).split(/[?#]/)[0];
    return name.endsWith('.css') && !name.includes('/') && !OWN_SHEETS.has(name) ? name : null;
  }

  /** A file's text, read at once (the page waits for it before its first paint); null when it cannot be. */
  function read(url) {
    if (!files.has(url)) {
      try {
        const request = new XMLHttpRequest();
        request.open('GET', url, false);
        request.send();
        if (!request.responseText) return null;
        files.set(url, request.responseText);
      } catch (err) {
        console.warn(`[app-theme] could not read ${url}: ${err.message}`);
        return null;
      }
    }
    return files.get(url);
  }

  function paintSheet(link) {
    const name = theme && link.sheet ? appSheetName(link) : null;
    const text = name ? read(link.href) : null;
    // A sheet that cannot be read keeps the app's own colours, rather than none.
    if (text === null) return;
    let style = standIns.get(link);
    if (!style) {
      style = document.createElement('style');
      style.dataset.appThemeSheet = name;
      standIns.set(link, style);
    }
    const next = recolor.text(text);
    if (style.textContent !== next) style.textContent = next;
    if (link.nextSibling !== style) link.after(style);
    link.sheet.disabled = true;
  }

  const links = () => document.querySelectorAll('link[rel~="stylesheet"]');

  // ── The variables ──────────────────────────────────────────────────

  const kebab = name => name.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`);

  /** `object`'s colours as variables named after their keys, under `prefix`. */
  function variables(prefix, object, out) {
    for (const [key, value] of Object.entries(object)) {
      const name = `${prefix}-${kebab(key)}`;
      if (typeof value === 'string') out[name] = value;
      else if (value && typeof value === 'object' && !Array.isArray(value)) variables(name, value, out);
    }
    return out;
  }

  /** The style sheet of a theme's own variables and of the code highlighted outside the editors. */
  function themeCss(palette, regions) {
    const { tokens, rules, ...editor } = palette;
    const vars = variables('--cm', editor, variables('--vs', regions, {}));
    for (const [kind, style] of Object.entries(tokens)) vars[`--code-${kind}`] = style.color;
    const alpha = (color, share) => `color-mix(in srgb, ${color} ${share}%, transparent)`;
    // The pages' headers: the title bar's colour, unless muted text would fade on it
    // (Dark+'s grey, Quiet Light's purple); then the editor tabs', then the page's.
    const readable = background => Themes.contrastRatio(regions.mutedForeground, background) >= 3.5;
    Object.assign(vars, {
      '--vs-header-background': [regions.titlebar.background, regions.tabs.bar].find(readable) || regions.background,
      // The editor's parts that draw their own colours (public/editor/*.mjs).
      '--cm-minimap-bg': palette.background,
      '--cm-sticky-bg': palette.background,
      '--cm-hover': regions.hover.background,
      '--cm-find-active-foreground': palette.foreground,
      '--cm-minimap-selection': palette.selection,
      '--cm-minimap-slider': alpha(palette.foreground, 12),
      '--cm-minimap-slider-active': alpha(palette.foreground, 22),
      '--cm-minimap-added': recolor.color('#50fa7b'),
      '--cm-minimap-changed': recolor.color('#8be9fd'),
      '--cm-minimap-deleted': recolor.color('#ff5555'),
      '--cm-minimap-warning': recolor.color('#f1fa8c'),
      // The marks of the changed lines, in the gutter (change-marks.mjs).
      '--cm-change-added': recolor.color('#50fa7b'),
      '--cm-change-changed': recolor.color('#8be9fd'),
      '--cm-change-deleted': recolor.color('#ff5555'),
    });
    const declarations = style => Object.entries(style).map(([k, v]) => `${kebab(k)}: ${v};`).join(' ');
    const code = rules.map((rule, i) => `:root[data-app-theme] .sbt-${i} { ${declarations(rule.style)} }`);
    return [`:root[data-app-theme] {\n${Object.entries(vars).map(([k, v]) => `  ${k}: ${v};`).join('\n')}\n}`, ...code].join('\n');
  }

  // ── Colours set by scripts ─────────────────────────────────────────

  /** An element's colours in the theme's terms, from the ones the app gave it. */
  function paintElement(element) {
    let kept = originals.get(element);
    for (const name of ATTRIBUTES) {
      const now = element.getAttribute(name);
      if (now === null) continue;
      const before = kept && kept[name];
      if (!theme && !before) continue;
      // What is there is the app's, unless it is what was written here.
      const original = before && before.written === now ? before.original : now;
      const next = name === 'style' ? recolor.text(original) : recolor.color(original, name);
      if (!kept) originals.set(element, kept = {});
      kept[name] = { original, written: next };
      if (next !== now) element.setAttribute(name, next);
    }
  }

  function paintTree(node) {
    if (node.nodeType !== 1) return;
    if (node.matches(INLINE)) paintElement(node);
    if (node.firstElementChild) node.querySelectorAll(INLINE).forEach(paintElement);
  }

  function watch() {
    if (observer) return;
    observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.target.closest?.(OWN_COLORS)) continue;
        if (record.type === 'attributes') {
          if (record.target.matches(INLINE)) paintElement(record.target);
          continue;
        }
        for (const node of record.addedNodes) {
          // A style sheet of the app added later.
          if (node.nodeName === 'LINK') {
            if (node.sheet) paintSheet(node);
            else node.addEventListener('load', () => paintSheet(node), { once: true });
          } else paintTree(node);
        }
      }
    });
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ATTRIBUTES });
  }

  // ── Frames ─────────────────────────────────────────────────────────

  // A sandboxed preview (the PowerPoint one) cannot read the app's files or
  // choice: it is sent its page's style sheet, recoloured ('' for the app's own).
  function paintFrame(frame, name) {
    const text = theme ? read(new URL(name, document.baseURI).href) : null;
    // The sandbox has an opaque origin, so postMessage needs '*'; it carries colours alone.
    frame.contentWindow?.postMessage({ type: 'switchboard-theme', css: text ? recolor.text(text) : '' }, '*');
  }

  // ── Showing a theme ────────────────────────────────────────────────

  function show(id) {
    const next = Themes.getAppTheme(id);
    const key = next ? next.id : '';
    if (key === painted) return;
    theme = next;
    painted = key;
    recolor = Themes.createRecolor(theme);
    if (theme) {
      const palette = Themes.editorPalette(theme);
      const regions = Themes.regionColors(theme);
      root.dataset.appTheme = theme.id;
      root.dataset.appThemeType = theme.type;
      // The browser's own controls and scroll bars.
      root.style.colorScheme = Themes.isLight(theme) ? 'light' : 'dark';
      links().forEach(paintSheet);
      if (!themeStyle) themeStyle = document.createElement('style');
      themeStyle.dataset.appThemeVars = theme.id;
      themeStyle.textContent = themeCss(palette, regions);
      if (!themeStyle.isConnected) document.head.appendChild(themeStyle);
      // The bars coloured against the theme: text on them takes their own foreground (app-theme.css).
      root.dataset.appThemeBands = Object.entries({ activity: regions.activityBar, status: regions.statusBar })
        .filter(([, band]) => Themes.contrastRatio(band.background, regions.background) > 2.5)
        .map(([name]) => name).join(' ');
      watch();
    } else {
      observer?.disconnect();
      observer = null;
      for (const [link, style] of standIns) {
        style.remove();
        if (link.sheet) link.sheet.disabled = false;
      }
      standIns.clear();
      themeStyle?.remove();
      delete root.dataset.appTheme;
      delete root.dataset.appThemeType;
      delete root.dataset.appThemeBands;
      root.style.removeProperty('color-scheme');
    }
    document.querySelectorAll(INLINE).forEach(paintElement);
    window.AccentColor?.refresh();
    for (const [frame, name] of frames) {
      if (frame.isConnected) paintFrame(frame, name);
      else frames.delete(frame);
    }
    try { window.dispatchEvent(new CustomEvent('app-theme-changed', { detail: theme ? theme.id : Themes.DEFAULT_THEME_ID })); } catch (err) { console.warn('[app-theme]', err); }
  }

  show(stored());
  window.addEventListener('storage', (e) => { if (e.key === KEY) show(e.newValue); });
  window.AppTheme = {
    /** The theme this window shows; null for the default one. */
    current: () => theme,
    /** Show a theme here and in every other window (the caller saves the setting). */
    apply(id) { show(id); remember(id); },
    /** At start and when the setting changes elsewhere: the saved setting wins over the copy. */
    sync(globalSettings) { this.apply(globalSettings && globalSettings.appTheme); },
    /** A colour of the app in the theme's terms (unchanged with the default one). */
    color: (value, property) => recolor.color(value, property),
    /** Give content built off the page the colours it will have on it, to compare the two. */
    paint(node) { if (theme) paintTree(node); },
    /** The xterm theme of the app theme; null with the default one. */
    terminalPalette: () => Themes.terminalPalette(theme),
    /** The editors' colours; null with the default theme. */
    editorPalette: () => Themes.editorPalette(theme),
    /** Give a sandboxed preview frame, showing the page of the sheet `name`, the theme, now and at each change. */
    frame(frame, name) {
      // Closed previews are forgotten here too: a theme may never change.
      for (const old of frames.keys()) if (!old.isConnected) frames.delete(old);
      frames.set(frame, name);
      paintFrame(frame, name);
    },
  };
  // accent.js painted before there was a theme to take the accent from.
  window.AccentColor?.refresh();
})();
