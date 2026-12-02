// Copied from packages/shared/app-themes.js by scripts/sync-shared.mjs.
// Do not edit: change it in packages/shared and run npm run sync-shared.

// app-themes.js — the app themes (Settings > Application > Theme): the whole
// app, on the computer and on the phone, follows a Visual Studio Code theme.
//
// The default theme, 'switchboard', is the app's own look and has no theme
// object: getAppTheme() gives null for it, createRecolor(null) changes nothing,
// and the palettes below are null, so each app keeps what it has.
//
// For a theme there are two ways to paint, used together:
//  - createRecolor(theme) maps the app's dark palette (public/*.css, the
//    phone's theme.ts and styles) onto the theme, colour by colour: neutrals
//    follow the lightness steps from the theme's background to its text, so
//    surfaces keep their order and light themes invert; status colours keep
//    their hue and stay readable; white overlays become overlays of the text
//    colour; black shadows stay, softer on light themes; high contrast themes
//    get solid borders.
//  - regionColors(theme) gives the regions VS Code paints on their own (side
//    bar, title bar, tabs, status bar …), terminalPalette(theme) the terminal
//    and editorPalette(theme) the editors and highlighted code.
//
// The themes are in app-theme-data.js, which must be loaded first in a classic
// script. Shared with the phone app (scripts/sync-shared.mjs): no DOM, no Node.
(function (root) {
  const DATA = typeof module !== 'undefined' && module.exports ? require('./app-theme-data') : root.AppThemeData;

  const DEFAULT_THEME_ID = 'switchboard';
  const DEFAULT_THEME_NAME = 'Switchboard (default)';
  // The default accent (accent.js), and the colours of the app's palette the mapping is anchored to.
  const DEFAULT_ACCENT = '#8088ff';
  const APP_BACKGROUND = '#111118';
  const APP_ACCENT_LCH = { C: 0.173, h: 278 };
  // Literal shades of the default accent: these hues, saturated enough to be no grey.
  const ACCENT_HUES = [274, 283];
  const ACCENT_MIN_CHROMA = 0.06;
  // Below this chroma a colour is one of the app's tinted greys.
  const NEUTRAL_CHROMA = 0.05;
  // Chromatic colours darker than this are tinted surfaces, lighter ones are text, icons and fills.
  const SURFACE_LIGHTNESS = 0.5;

  const byId = new Map();
  for (const theme of DATA.THEMES) {
    Object.freeze(theme.colors);
    Object.freeze(theme.syntax);
    Object.freeze(theme.ansi);
    byId.set(theme.id, Object.freeze(theme));
  }

  /** The themes there are, built-in ones first, without the default one. */
  function listAppThemes() {
    return DATA.THEMES.map(({ id, name, category, type }) => ({ id, name, category, type }));
  }

  /** A theme by its id; null for the default theme and for an unknown id. */
  function getAppTheme(id) {
    return byId.get(id) || null;
  }

  /** Whether a theme is a light one. The default theme (null) is dark. */
  function isLight(theme) {
    return !!theme && (theme.type === 'light' || theme.type === 'hcLight');
  }

  const isHighContrast = theme => theme.type === 'hcDark' || theme.type === 'hcLight';

  // ── Colours ────────────────────────────────────────────────────────

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const byte = v => clamp(Math.round(v), 0, 255);
  const rgba = (r, g, b, a = 1) => ({ r, g, b, a });
  const WHITE = rgba(255, 255, 255);
  const BLACK = rgba(0, 0, 0);

  const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
  const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

  /** A number or a percentage of `whole`; NaN for anything else. */
  function part(text, whole) {
    const percent = text.endsWith('%');
    const digits = percent ? text.slice(0, -1) : text;
    if (!NUMBER.test(digits)) return NaN;
    return percent ? (Number(digits) / 100) * whole : Number(digits);
  }

  function hue(text) {
    const m = /^(.*?)(deg|grad|rad|turn)?$/i.exec(text);
    if (!NUMBER.test(m[1])) return NaN;
    const unit = (m[2] || 'deg').toLowerCase();
    const degrees = Number(m[1]) * { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 }[unit];
    return ((degrees % 360) + 360) % 360;
  }

  function fromHsl(h, s, l, a) {
    const k = n => (n + h / 30) % 12;
    const f = n => l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return rgba(byte(f(0) * 255), byte(f(8) * 255), byte(f(4) * 255), a);
  }

  /** { r, g, b, a } of a literal CSS colour (hex, rgb(), hsl(), white, black, transparent), else null. */
  function parseColor(input) {
    if (typeof input !== 'string') return null;
    const text = input.trim().toLowerCase();
    if (text === 'white') return rgba(255, 255, 255);
    if (text === 'black') return rgba(0, 0, 0);
    if (text === 'transparent') return rgba(0, 0, 0, 0);
    if (HEX.test(text)) {
      let hex = text.slice(1);
      if (hex.length < 6) hex = [...hex].map(c => c + c).join('');
      const at = i => parseInt(hex.slice(i, i + 2), 16);
      return rgba(at(0), at(2), at(4), hex.length === 8 ? at(6) / 255 : 1);
    }
    const call = /^(rgba?|hsla?)\(([^()]*)\)$/.exec(text);
    if (!call) return null;
    const args = call[2].trim().split(/\s*[,/]\s*|\s+/);
    if (args.length < 3 || args.length > 4) return null;
    const a = args.length === 4 ? part(args[3], 1) : 1;
    if (Number.isNaN(a)) return null;
    if (call[1].startsWith('rgb')) {
      const [r, g, b] = args.slice(0, 3).map(v => part(v, 255));
      return [r, g, b].some(Number.isNaN) ? null : rgba(byte(r), byte(g), byte(b), clamp(a, 0, 1));
    }
    const h = hue(args[0]);
    // In the space syntax saturation and lightness may be plain numbers out of 100.
    const [s, l] = args.slice(1, 3).map(v => part(v.endsWith('%') ? v : `${v}%`, 1));
    return [h, s, l].some(Number.isNaN) ? null : fromHsl(h, clamp(s, 0, 1), clamp(l, 0, 1), clamp(a, 0, 1));
  }

  const hex2 = v => byte(v).toString(16).padStart(2, '0');
  const toHex = c => `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}${c.a < 1 ? hex2(c.a * 255) : ''}`;
  const round3 = v => Math.round(v * 1000) / 1000;
  const toFunction = c => (c.a < 1 ? `rgba(${c.r}, ${c.g}, ${c.b}, ${round3(c.a)})` : `rgb(${c.r}, ${c.g}, ${c.b})`);
  const withAlpha = (c, a) => rgba(c.r, c.g, c.b, clamp(a, 0, 1));
  /** `top` painted over the opaque `under`. */
  const over = (top, under) => {
    const mixed = k => byte(top[k] * top.a + under[k] * (1 - top.a));
    return top.a >= 1 ? top : rgba(mixed('r'), mixed('g'), mixed('b'));
  };

  const linear = v => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const gamma = v => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
  const luminance = c => 0.2126 * linear(c.r) + 0.7152 * linear(c.g) + 0.0722 * linear(c.b);
  const ratio = (a, b) => {
    const x = luminance(a);
    const y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };

  // OKLab: a perceptual space, so that steps of lightness look even and hues hold.
  function toLab(c) {
    const r = linear(c.r);
    const g = linear(c.g);
    const b = linear(c.b);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return {
      L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      A: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      B: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    };
  }

  function linearRgb({ L, A, B }) {
    const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
    const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
    const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
  }

  const inGamut = lab => linearRgb(lab).every(v => v >= -0.0001 && v <= 1.0001);

  /** The sRGB colour of an OKLab one; outside sRGB it loses chroma, not lightness or hue. */
  function fromLab(lab, a = 1) {
    let shown = lab;
    if (!inGamut(lab)) {
      let lo = 0;
      let hi = 1;
      for (let i = 0; i < 14; i++) {
        const k = (lo + hi) / 2;
        if (inGamut({ L: lab.L, A: lab.A * k, B: lab.B * k })) lo = k;
        else hi = k;
      }
      shown = { L: lab.L, A: lab.A * lo, B: lab.B * lo };
    }
    const [r, g, b] = linearRgb(shown).map(v => byte(gamma(clamp(v, 0, 1))));
    return rgba(r, g, b, a);
  }

  const toLch = c => {
    const { L, A, B } = toLab(c);
    return { L, C: Math.hypot(A, B), h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 };
  };
  const fromLch = ({ L, C, h }, a = 1) => fromLab({ L, A: C * Math.cos((h * Math.PI) / 180), B: C * Math.sin((h * Math.PI) / 180) }, a);
  const mixLab = (x, y, t) => ({ L: x.L + (y.L - x.L) * t, A: x.A + (y.A - x.A) * t, B: x.B + (y.B - x.B) * t });
  const mix = (x, y, t) => fromLab(mixLab(toLab(x), toLab(y), t));

  /**
   * The colour `at(t)` for the smallest t in 0..1 that reads at `min` against
   * every one of `backs`; at(1) when none does.
   */
  function readable(at, backs, min) {
    const ok = c => backs.every(back => ratio(c, back) >= min);
    if (ok(at(0))) return at(0);
    if (!ok(at(1))) return at(1);
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 16; i++) {
      const t = (lo + hi) / 2;
      if (ok(at(t))) hi = t;
      else lo = t;
    }
    return at(hi);
  }

  /** `color`, moved toward black or white (keeping its hue) as far as it must to read at `min`. */
  function legible(color, backs, min, light) {
    const lch = toLch(color);
    const end = light ? 0 : 1;
    return readable(t => (t === 0 ? color : fromLch({ ...lch, L: lch.L + (end - lch.L) * t }, color.a)), backs, min);
  }

  /** The contrast (WCAG, 1 to 21) of a colour on an opaque one. */
  function contrastRatio(foreground, background) {
    const back = parseColor(background);
    const front = parseColor(foreground);
    return back && front ? ratio(over(front, back), back) : 1;
  }

  const ON_DARK = parseColor('#ffffff');
  const ON_LIGHT = parseColor(APP_BACKGROUND);

  /**
   * The colour of text on a solid fill (an accent button, a status chip):
   * white where white reads, as the app has it, else near-black. `backdrop` is
   * what is under a translucent fill.
   */
  function readableOn(fill, backdrop = APP_BACKGROUND) {
    const parsed = parseColor(fill);
    if (!parsed) return '#ffffff';
    const solid = over(parsed, parseColor(backdrop) || ON_LIGHT);
    const white = ratio(ON_DARK, solid);
    return white >= 3 || white >= ratio(ON_LIGHT, solid) ? '#ffffff' : APP_BACKGROUND;
  }

  // ── A theme's base colours ─────────────────────────────────────────

  const bases = new Map(); // id → what the mapping and the palettes start from, made once

  function baseOf(theme) {
    let base = bases.get(theme.id);
    if (base) return base;
    const light = isLight(theme);
    const hc = isHighContrast(theme);
    const bg = withAlpha(parseColor(theme.colors['editor.background']), 1);
    const fg = over(parseColor(theme.colors['editor.foreground']), bg);
    const end = light ? BLACK : WHITE;
    // The two steps above the window's background: the side bar's and the raised surfaces'.
    const surface1 = hc ? bg : mix(bg, fg, 0.035);
    const surface2 = mix(bg, fg, hc ? 0.06 : 0.08);
    const backs = [bg, surface2];
    const text = readable(t => (t === 0 ? fg : mix(fg, end, t)), backs, hc ? 7 : 4.6);
    const strong = mix(text, end, 0.6);
    // App lightness → theme colour, in order: [lightness in today's palette, colour].
    const anchors = [
      [0, light ? bg : mix(bg, BLACK, 0.35)],
      [0.165, light ? bg : mix(bg, BLACK, 0.12)],
      [0.181, bg], //        #111118, the window
      [0.212, surface1], //  #18181f, the side bar
      [0.245, surface2], //  #1e1e2e, raised
      [0.34, mix(bg, text, 0.2)], //  solid borders
      [0.415, mix(bg, text, 0.3)],
    ];
    // The text steps, each with the least contrast it keeps on both surfaces.
    const steps = [
      [0.458, 0.4, hc ? 4.5 : 2.3], //  #55556a, faint
      [0.532, 0.52, hc ? 5.5 : 3.1], // #6a6a80, dim
      [0.59, 0.6, hc ? 6 : 3.5], //     #7a7a90, dim
      [0.66, 0.7, hc ? 7 : 4], //       #9090a8, muted
      [0.765, 0.83, hc ? 7 : 4.5], //   #b0b0c4, secondary
    ];
    const most = Math.min(...backs.map(back => ratio(text, back)));
    let least = 0;
    for (const [L, t, min] of steps) {
      // The step takes the share of the text's contrast it has in the app (the same on light themes
      // as on dark ones, which equal steps of lightness would not give), never less than its least.
      const start = readable(u => mix(bg, text, u), [bg], ratio(text, bg) ** t);
      least = Math.min(Math.max(least, min), most);
      anchors.push([L, readable(u => (u === 0 ? start : mix(start, text, u)), backs, least)]);
    }
    anchors.push([0.865, text], [1, strong]);
    const contrastBorder = hc ? parseColor(theme.colors.contrastBorder || theme.colors.focusBorder) : null;
    base = {
      light, hc, bg, fg, end, surface1, surface2, backs, text, strong, contrastBorder,
      anchors: anchors.map(([L, color]) => [L, toLab(color)]),
    };
    bases.set(theme.id, base);
    return base;
  }

  /** The theme's grey for a grey of the app of lightness L. */
  function neutral(base, L) {
    const { anchors } = base;
    let i = 1;
    while (i < anchors.length - 1 && anchors[i][0] < L) i++;
    const [fromL, from] = anchors[i - 1];
    const [toL, to] = anchors[i];
    return mixLab(from, to, clamp((L - fromL) / (toL - fromL), 0, 1));
  }

  // ── Accent ─────────────────────────────────────────────────────────

  const accents = new Map(); // id → the theme's accent

  /** The theme's own accent: its badge, active tab, focus or button colour that is a colour, else its function or keyword colour. */
  function accentOf(theme) {
    if (!theme) return DEFAULT_ACCENT;
    let accent = accents.get(theme.id);
    if (accent) return accent;
    const base = baseOf(theme);
    const candidates = [
      ...['activityBarBadge.background', 'tab.activeBorderTop', 'tab.activeBorder', 'focusBorder', 'button.background']
        .map(key => theme.colors[key]),
      theme.syntax.function, theme.syntax.keyword,
    ].map(parseColor).filter(Boolean).map(c => over(c, base.bg));
    // No grey, and nothing that all but vanishes on the background.
    const found = candidates.find(c => toLch(c).C >= NEUTRAL_CHROMA && ratio(c, base.bg) >= 1.5) || candidates[candidates.length - 1];
    accent = toHex(legible(found, [base.bg], 3, base.light));
    accents.set(theme.id, accent);
    return accent;
  }

  // ── Recolouring ────────────────────────────────────────────────────

  const BORDER_PROPERTY = /^(?:border|outline|column-rule)(?:-|$)|-border(?:-color)?$/;
  const kebab = name => String(name || '').replace(/[A-Z]/g, c => `-${c.toLowerCase()}`).toLowerCase();
  const isAccentLiteral = c => c.r === 128 && c.g === 136 && c.b === 255;

  /** One colour of the app in the theme's terms. */
  function mapColor(base, accent, c, property) {
    const border = BORDER_PROPERTY.test(property);
    if (c.r === 0 && c.g === 0 && c.b === 0) {
      // Shadows and dimming: black stays, softer on light themes.
      return c.a < 1 && base.light ? withAlpha(c, c.a * 0.45) : c;
    }
    if (c.r === 255 && c.g === 255 && c.b === 255) {
      if (c.a >= 1) return base.strong;
      if (base.hc && border) return base.contrastBorder;
      return withAlpha(base.text, base.hc ? c.a * 2 : c.a);
    }
    if (isAccentLiteral(c)) return withAlpha(accent, c.a);
    let lch = toLch(c);
    if (lch.C < NEUTRAL_CHROMA) {
      if (base.hc && border && lch.L <= SURFACE_LIGHTNESS) return base.contrastBorder;
      return fromLab(neutral(base, lch.L), c.a);
    }
    if (lch.C >= ACCENT_MIN_CHROMA && lch.h >= ACCENT_HUES[0] && lch.h <= ACCENT_HUES[1]) {
      const to = toLch(accent);
      lch = { L: lch.L, C: lch.C * Math.min(1, to.C / APP_ACCENT_LCH.C), h: to.h };
    }
    if (lch.L < SURFACE_LIGHTNESS) {
      // A tinted surface: the lightness of the theme's step, the colour's own hue.
      const L = neutral(base, lch.L).L;
      return fromLch({ L, C: base.light || base.hc ? Math.min(lch.C, 0.06) : lch.C, h: lch.h }, c.a);
    }
    // Text, icons and fills: as they are where they read, darker or lighter where they would not.
    const wanted = base.hc ? 4.5 : clamp(ratio(withAlpha(c, 1), ON_LIGHT), 3, 4.5);
    return legible(fromLch(lch, c.a), base.backs, wanted, base.light);
  }

  const SKIPPED = /^(?:--.*font.*|(?:-webkit-)?mask|(?:-webkit-)?mask-image|font|font-family|content|src|animation|animation-name|transition|transition-property|will-change|grid|grid-area|grid-template|grid-template-areas|counter-reset|counter-increment|quotes)$/;
  const STATES = /:(?:hover|focus-visible|focus-within|focus|active|disabled)\b/g;
  const DECLARATION = /^((?:\s|\/\*[\s\S]*?\*\/)*)(--[\w-]+|-?[a-zA-Z][\w-]*)(\s*:)([\s\S]*)$/;

  /** The index after the comment or string starting at i, or i when none starts there. */
  function skipQuoted(text, i) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      return end < 0 ? text.length : end + 2;
    }
    if (c !== '"' && c !== "'") return i;
    let j = i + 1;
    while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
    return Math.min(j + 1, text.length);
  }

  /** The index after the parenthesis closing the one at `open`. */
  function closeParen(text, open) {
    let depth = 0;
    for (let i = open; i < text.length; i++) {
      const j = skipQuoted(text, i);
      if (j > i) { i = j - 1; continue; }
      if (text[i] === '(') depth++;
      else if (text[i] === ')' && --depth === 0) return i + 1;
    }
    return text.length;
  }

  /** A declaration's value with each literal colour passed through `paint`. */
  function paintValue(value, paint) {
    let out = '';
    let i = 0;
    const word = /[A-Za-z0-9_\\-]+/y;
    const hash = /#[0-9A-Za-z_-]+/y;
    while (i < value.length) {
      const quoted = skipQuoted(value, i);
      if (quoted > i) { out += value.slice(i, quoted); i = quoted; continue; }
      hash.lastIndex = i;
      const h = hash.exec(value);
      if (h) {
        out += HEX.test(h[0]) ? paint(h[0]) : h[0];
        i = hash.lastIndex;
        continue;
      }
      word.lastIndex = i;
      const w = word.exec(value);
      if (!w) { out += value[i++]; continue; }
      const name = w[0].toLowerCase();
      let end = word.lastIndex;
      if (value[end] === '(') {
        if (name === 'url') {
          end = closeParen(value, end);
          out += value.slice(i, end);
        } else if (name === 'var') {
          // The reference stays; a literal colour it falls back on is the app's.
          end = closeParen(value, end);
          const call = value.slice(i, end);
          const comma = call.indexOf(',');
          out += comma < 0 ? call : call.slice(0, comma + 1) + paintValue(call.slice(comma + 1), paint);
        } else if (/^(?:rgba?|hsla?)$/.test(name)) {
          // Relative colours and calculated ones are left as they are.
          end = closeParen(value, end);
          const call = value.slice(i, end);
          out += parseColor(call) ? paint(call) : call;
        } else out += w[0]; // color-mix(), gradients …: their arguments are read on
      } else out += name === 'white' || name === 'black' ? paint(w[0]) : w[0];
      i = end;
    }
    return out;
  }

  const IMPORTANT = /\s*!\s*important\s*$/i;

  /** What a rule fills its box with: 'paper' (literal white), the accent, a solid colour, or nothing to read text on. */
  function fillOf(value, recolor) {
    const text = value.replace(IMPORTANT, '').trim();
    if (/^var\(\s*--accent\s*(?:,[^()]*)?\)$/.test(text)) return { accent: true };
    const mixed = /^color-mix\([^,]+,\s*var\(\s*--accent\s*\)\s+([\d.]+)%\s*,\s*([^()]*)\)$/.exec(text);
    if (mixed) return Number(mixed[1]) >= 60 && !/transparent/.test(mixed[2]) ? { accent: true } : null;
    const c = parseColor(text);
    if (!c || c.a < 0.85) return null;
    if (c.r === 255 && c.g === 255 && c.b === 255 && c.a === 1) return { paper: true };
    if (isAccentLiteral(c)) return { accent: true };
    return toLch(c).C >= 0.08 ? { color: recolor.color(text, 'background-color') } : null;
  }

  /** A style sheet, a list of declarations or a single value, recoloured. */
  function paintCss(css, recolor, accent, { bg, light }) {
    const edits = []; // [start, end, text], in the order of the source
    const fills = new Map(); // selector → the fill of its rule, for its :hover and the like
    const block = selector => ({ selector, declarations: [] });
    const stack = [block('')];

    function declare(start, end) {
      const m = DECLARATION.exec(css.slice(start, end));
      if (!m) return;
      const valueStart = start + m[1].length + m[2].length + m[3].length;
      stack[stack.length - 1].declarations.push({ property: m[2].toLowerCase(), value: m[4], start: valueStart, end });
    }

    function finish({ selector, declarations }) {
      const selectors = selector.replace(/\/\*[\s\S]*?\*\//g, '').split(',').map(s => s.trim().replace(/\s+/g, ' '));
      const background = declarations.filter(d => d.property === 'background' || d.property === 'background-color').pop();
      let fill = null;
      if (background) {
        fill = fillOf(background.value, recolor);
        for (const s of selectors) if (s && s.search(STATES) < 0) fills.set(s, fill);
      } else if (selector) {
        const inherited = selectors.map(s => (s.search(STATES) < 0 ? null : fills.get(s.replace(STATES, ''))));
        if (inherited.every(f => f && !f.paper)) fill = inherited[0];
      }
      for (const { property, value, start, end } of declarations) {
        if (SKIPPED.test(property)) continue;
        const isText = property === 'color' || property === '-webkit-text-fill-color';
        if (fill && fill.paper && (isText || property === 'background' || property === 'background-color')) continue;
        let next;
        if (property === 'color-scheme') {
          // The browser's own controls and scroll bars.
          next = light ? value.replace(/^(\s*)dark\b/i, '$1light') : value;
        } else if (property === '--accent') {
          const important = IMPORTANT.exec(value);
          next = `${/^\s*/.exec(value)[0]}${toHex(accent)}${important ? important[0] : ''}`;
        } else {
          const plain = isText && fill ? parseColor(value.replace(IMPORTANT, '')) : null;
          if (plain && plain.a > 0 && toLch(plain).C < NEUTRAL_CHROMA) {
            // Grey, white or black text on a solid fill: whatever reads on the fill as it is now.
            const under = fill.accent ? toHex(accent) : fill.color;
            const on = withAlpha(parseColor(readableOn(under, bg)), plain.a);
            next = paintValue(value, () => toHex(on));
          } else next = paintValue(value, color => recolor.color(color, property));
        }
        if (next !== value) edits.push([start, end, next]);
      }
    }

    if (!/[{};:]/.test(css)) return paintValue(css, color => recolor.color(color));
    let start = 0;
    let depth = 0;
    for (let i = 0; i < css.length; i++) {
      const quoted = skipQuoted(css, i);
      if (quoted > i) { i = quoted - 1; continue; }
      const c = css[i];
      if (c === '(') depth++;
      else if (c === ')') depth = Math.max(0, depth - 1);
      else if (depth === 0 && (c === '{' || c === ';' || c === '}')) {
        if (c === '{') stack.push(block(css.slice(start, i)));
        else {
          declare(start, i);
          if (c === '}' && stack.length > 1) finish(stack.pop());
        }
        start = i + 1;
      }
    }
    // A value on its own ("0 0 4px rgba(0,0,0,.4)") has no property.
    if (stack.length === 1 && !stack[0].declarations.length && start === 0 && !DECLARATION.test(css)) {
      return paintValue(css, color => recolor.color(color));
    }
    declare(start, css.length);
    while (stack.length) finish(stack.pop());

    edits.sort((a, b) => a[0] - b[0]);
    let out = '';
    let done = 0;
    for (const [from, to, text] of edits) {
      out += css.slice(done, from) + text;
      done = to;
    }
    return out + css.slice(done);
  }

  const IDENTITY = Object.freeze({ color: value => value, text: value => value });
  const recolors = new Map(); // id → its recolor, whose answers are kept
  // Each recolor keeps whole style sheets: browsing the themes must not keep
  // those of every theme passed.
  const KEPT_RECOLORS = 8;

  /**
   * How the app's colours become the theme's: { color(cssColor, property?),
   * text(cssText) }, with the theme's accent. The default theme (null) changes
   * nothing.
   */
  function createRecolor(theme) {
    if (!theme) return IDENTITY;
    const key = theme.id;
    let recolor = recolors.get(key);
    if (recolor) {
      // The most recently used last: the first is the one to forget.
      recolors.delete(key);
      recolors.set(key, recolor);
      return recolor;
    }
    const base = baseOf(theme);
    const accent = parseColor(accentOf(theme));
    const page = { bg: toHex(base.bg), light: base.light };
    const colors = new Map();
    const texts = new Map();
    recolor = Object.freeze({
      /** One literal colour; anything else (var(), currentColor, a relative colour) comes back as it is. */
      color(value, property) {
        if (typeof value !== 'string') return value;
        const name = property ? kebab(property) : '';
        // Only borders are mapped differently, so only they are kept apart.
        const slot = BORDER_PROPERTY.test(name) ? `border ${value}` : value;
        let out = colors.get(slot);
        if (out === undefined) {
          const parsed = parseColor(value);
          if (!parsed || parsed.a === 0) out = value;
          else {
            const next = mapColor(base, accent, parsed, name);
            const same = next.r === parsed.r && next.g === parsed.g && next.b === parsed.b && next.a === parsed.a;
            // A hex colour stays one (code may append to it), a function stays a function.
            out = same ? value : (/^\s*(?:rgb|hsl)/i.test(value) ? toFunction(next) : toHex(next));
          }
          colors.set(slot, out);
        }
        return out;
      },
      /** A style sheet, a list of declarations or a value. Selectors, url()s, strings and font names are not touched. */
      text(css) {
        if (typeof css !== 'string') return css;
        let out = texts.get(css);
        if (out === undefined) {
          out = paintCss(css, recolor, accent, page);
          texts.set(css, out);
        }
        return out;
      },
    });
    recolors.set(key, recolor);
    if (recolors.size > KEPT_RECOLORS) recolors.delete(recolors.keys().next().value);
    return recolor;
  }

  // ── Palettes ───────────────────────────────────────────────────────

  /**
   * The colours of the regions VS Code paints on their own, with fallbacks for
   * what a theme does not set; null for the default theme. Backgrounds are the
   * theme's, and opaque: a translucent one is painted over what is behind it. A
   * text colour that would not read on its background is adjusted. Selection,
   * hover and borders may be translucent, as the theme has them.
   */
  function regionColors(theme) {
    if (!theme) return null;
    const base = baseOf(theme);
    const c = theme.colors;
    const first = (...values) => values.find(Boolean);
    const solid = value => over(parseColor(value), base.bg);
    const opaque = (value, under = c['editor.background']) => (parseColor(value).a >= 1 ? value : toHex(over(parseColor(value), solid(under))));
    const textOn = (value, background, min = 3) => {
      const back = solid(background);
      const front = over(parseColor(value), back);
      if (ratio(front, back) >= min) return value;
      return toHex(legible(front, [back], min, luminance(back) > 0.18));
    };
    const recolor = createRecolor(theme);
    const background = c['editor.background'];
    const foreground = textOn(c['editor.foreground'], background, 4.5);
    const contrast = base.hc ? c.contrastBorder : undefined;
    // panel.border can be an accent line (Dracula's purple) that VS Code draws around the panel
    // alone: it separates the other regions only when it is as quiet as a separator.
    const quiet = value => (value && ratio(over(parseColor(value), base.bg), base.bg) < 2.5 ? value : undefined);
    const border = first(contrast, c['sideBar.border'], quiet(c['panel.border']), toHex(mix(base.bg, base.fg, 0.16)));
    const accent = accentOf(theme);
    const sideBar = c['sideBar.background'];
    const listed = c['list.activeSelectionBackground'];
    const listSelection = first(listed, c['editor.selectionBackground']);
    // A high contrast theme outlines a selected row instead of filling it with its editor's solid
    // selection, and a selection all but the side bar's own colour (Solarized Light) would not
    // show: a tint of the accent for both.
    const shows = base.hc ? Boolean(listed) : ratio(over(parseColor(listSelection), solid(sideBar)), solid(sideBar)) >= 1.1;
    const selection = shows ? listSelection : toHex(withAlpha(parseColor(accent), base.hc ? 0.3 : 0.22));
    const selectionSolid = toHex(over(parseColor(selection), solid(sideBar)));
    const selectionText = first(shows && c['list.activeSelectionForeground'], c['sideBar.foreground'], foreground);
    const button = opaque(c['button.background']);
    const buttonText = first(c['button.foreground'], readableOn(button));
    const badge = opaque(first(c['badge.background'], c['activityBarBadge.background'], accent));
    const badgeText = first(c['badge.foreground'], c['activityBarBadge.foreground'], readableOn(badge, background));
    const panel = opaque(c['panel.background']);
    const input = opaque(c['input.background']);
    const widget = opaque(first(c['editorWidget.background'], sideBar));
    const bar = opaque(c['editorGroupHeader.tabsBackground']);
    const activeTab = opaque(c['tab.activeBackground'], bar);
    const inactiveTab = opaque(c['tab.inactiveBackground'], bar);
    const tabText = c['tab.activeForeground'] || foreground;
    return {
      light: base.light,
      highContrast: base.hc,
      background,
      foreground,
      mutedForeground: recolor.color('#8a8aa0'),
      accent,
      border,
      focus: c.focusBorder,
      sidebar: {
        background: sideBar,
        foreground: textOn(c['sideBar.foreground'], sideBar),
        border: first(c['sideBar.border'], border),
      },
      activityBar: {
        background: c['activityBar.background'],
        foreground: textOn(c['activityBar.foreground'], c['activityBar.background']),
        inactiveForeground: first(c['activityBar.inactiveForeground'], recolor.color('#7a7a90')),
        border: first(c['activityBar.border'], border),
      },
      titlebar: {
        background: c['titleBar.activeBackground'],
        foreground: textOn(first(c['titleBar.activeForeground'], c['sideBar.foreground']), c['titleBar.activeBackground']),
        border: first(c['titleBar.border'], border),
      },
      tabs: {
        bar,
        activeBackground: activeTab,
        activeForeground: textOn(tabText, activeTab),
        inactiveBackground: inactiveTab,
        inactiveForeground: textOn(first(c['tab.inactiveForeground'], c['sideBar.foreground']), inactiveTab),
        border: first(c['tab.border'], border),
        activeBorder: first(c['tab.activeBorderTop'], c['tab.activeBorder'], accent),
      },
      statusBar: {
        background: c['statusBar.background'],
        foreground: textOn(c['statusBar.foreground'], c['statusBar.background']),
        border: first(c['statusBar.border'], border),
      },
      panel: { background: panel, foreground: textOn(foreground, panel), border: first(c['panel.border'], border) },
      widget: { background: widget, foreground: textOn(foreground, widget), border: first(c['editorWidget.border'], border) },
      input: {
        background: input,
        foreground: textOn(first(c['input.foreground'], foreground), input),
        border: first(c['input.border'], border),
        placeholder: recolor.color('#6a6a80'),
      },
      button: {
        background: button,
        foreground: textOn(buttonText, button),
        hoverBackground: opaque(first(c['button.hoverBackground'], toHex(mix(parseColor(button), base.fg, 0.12)))),
        border: first(c['button.border'], contrast, 'transparent'),
      },
      badge: { background: badge, foreground: textOn(badgeText, badge) },
      selection: { background: selection, foreground: textOn(selectionText, selectionSolid) },
      hover: { background: first(c['list.hoverBackground'], toHex(withAlpha(base.fg, 0.08))) },
    };
  }

  /** `selection`, made translucent when text on it would not read. */
  function readableSelection(selection, text, bg) {
    const parsed = parseColor(selection);
    if (ratio(text, over(parsed, bg)) >= 3) return selection;
    return toHex(withAlpha(parsed, parsed.a * 0.35));
  }

  const ANSI_NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
  const bright = name => `bright${name[0].toUpperCase()}${name.slice(1)}`;

  /** The theme of an xterm.js terminal (ITheme); null for the default theme. */
  function terminalPalette(theme) {
    if (!theme) return null;
    const base = baseOf(theme);
    const c = theme.colors;
    const background = c['terminal.background'] || c['editor.background'];
    const back = over(parseColor(background), base.bg);
    const foreground = toHex(over(parseColor(c['terminal.foreground'] || c['editor.foreground']), back));
    const selection = c['editor.selectionBackground'];
    // High contrast themes keep a solid selection and recolour the text on it, as VS Code does.
    const selected = base.hc
      ? { selectionBackground: selection, selectionForeground: base.light ? '#ffffff' : '#000000' }
      : { selectionBackground: readableSelection(selection, parseColor(foreground), back) };
    const palette = {
      background,
      foreground,
      cursor: toHex(over(parseColor(c['editorCursor.foreground'] || foreground), back)),
      cursorAccent: background,
      ...selected,
      selectionInactiveBackground: c['editor.inactiveSelectionBackground']
        || toHex(withAlpha(parseColor(selected.selectionBackground), parseColor(selected.selectionBackground).a * 0.6)),
    };
    ANSI_NAMES.forEach((name, i) => {
      palette[name] = theme.ansi[i];
      palette[bright(name)] = theme.ansi[i + 8];
    });
    return palette;
  }

  // Which of a theme's syntax colours each kind of code takes: Lezer tags
  // ("name" or "modifier(name)", see lezerTags), the same for the editors
  // (CodeMirror's HighlightStyle) and the phone's highlighter.
  const CODE_RULES = [
    ['keyword', ['keyword', 'operatorKeyword', 'modifier', 'self']],
    ['control', ['controlKeyword', 'moduleKeyword']],
    ['variable', ['name', 'deleted', 'character', 'macroName', 'propertyName', 'definition(name)']],
    ['string', ['processingInstruction', 'string', 'inserted', 'special(string)', 'attributeValue', 'monospace']],
    ['function', ['function(variableName)', 'function(propertyName)', 'function(definition(variableName))', 'labelName', 'annotation']],
    ['constant', ['color', 'constant(name)', 'standard(name)', 'atom', 'bool', 'special(variableName)']],
    ['type', ['typeName', 'className', 'namespace']],
    ['number', ['number', 'changed']],
    ['operator', ['operator']],
    ['tag', ['tagName']],
    ['attribute', ['attributeName']],
    ['regex', ['url', 'escape', 'regexp']],
    ['comment', ['comment'], { fontStyle: 'italic' }],
    ['comment', ['meta']],
    ['foreground', ['separator']],
    [null, ['strong'], { fontWeight: 'bold' }],
    [null, ['emphasis'], { fontStyle: 'italic' }],
    ['regex', ['link'], { textDecoration: 'underline' }],
    ['keyword', ['heading'], { fontWeight: 'bold' }],
    ['invalid', ['invalid']],
    [null, ['strikethrough'], { textDecoration: 'line-through' }],
  ];

  /**
   * The colours of the editors and of highlighted code; null for the default
   * theme. `tokens` has a style per kind of code, `rules` the same by Lezer tag.
   */
  function editorPalette(theme) {
    if (!theme) return null;
    const base = baseOf(theme);
    const c = theme.colors;
    const accent = parseColor(accentOf(theme));
    const background = c['editor.background'];
    const foreground = toHex(base.fg);
    const selection = readableSelection(c['editor.selectionBackground'], base.fg, base.bg);
    const faded = (color, k) => toHex(withAlpha(parseColor(color), parseColor(color).a * k));
    // The line of the cursor is drawn over the selection, so it must let it show:
    // an opaque colour becomes the translucent one that looks the same on the background.
    let lineHighlight = c['editor.lineHighlightBackground'] || toHex(withAlpha(base.fg, 0.05));
    const line = parseColor(lineHighlight);
    if (line.a >= 1) {
      const twice = k => byte(line[k] * 2 - base.bg[k]);
      lineHighlight = toHex(rgba(twice('r'), twice('g'), twice('b'), 0.5));
    }
    const widgetBackground = c['editorWidget.background'] || c['sideBar.background'];
    const border = c.contrastBorder || c['editorWidget.border'] || c['panel.border'] || toHex(mix(base.bg, base.fg, 0.16));
    const lineNumber = c['editorLineNumber.foreground'] || toHex(mix(base.bg, base.fg, 0.45));
    const tokens = {};
    for (const [name, color] of Object.entries(theme.syntax)) {
      tokens[name] = name === 'comment' ? { color, fontStyle: 'italic' } : { color };
    }
    return {
      dark: !base.light,
      background,
      foreground,
      cursor: c['editorCursor.foreground'] || foreground,
      selection,
      selectionInactive: c['editor.inactiveSelectionBackground'] || faded(selection, 0.6),
      selectionMatch: faded(selection, 0.5),
      lineHighlight,
      gutterBackground: background,
      lineNumber,
      lineNumberActive: c['editorLineNumber.activeForeground'] || foreground,
      indentGuide: c['editorIndentGuide.background'] || toHex(withAlpha(base.fg, 0.14)),
      matchingBracket: toHex(withAlpha(base.fg, 0.18)),
      searchMatch: toHex(withAlpha(accent, 0.25)),
      searchMatchSelected: toHex(withAlpha(accent, 0.45)),
      markedLine: toHex(withAlpha(accent, 0.22)),
      accent: toHex(accent),
      border,
      widget: { background: widgetBackground, foreground, border },
      tokens,
      rules: CODE_RULES.map(([kind, tags, extra]) => ({
        tags: [...tags],
        style: { ...(kind ? { color: kind === 'foreground' ? foreground : theme.syntax[kind] } : null), ...extra },
      })),
    };
  }

  /** The rules of editorPalette without a theme's colours, in the same order: { kind, tags }. */
  function codeRules() {
    return CODE_RULES.map(([kind, tags]) => ({ kind, tags: [...tags] }));
  }

  /** The Lezer tags a rule of editorPalette names, from @lezer/highlight's `tags`. */
  function lezerTags(names, tags) {
    const tag = name => {
      const call = /^(\w+)\((.+)\)$/.exec(name);
      return call ? tags[call[1]](tag(call[2])) : tags[name];
    };
    return names.map(tag);
  }

  const api = {
    DEFAULT_THEME_ID, DEFAULT_THEME_NAME, DEFAULT_ACCENT, LICENSE_NOTICES: DATA.LICENSE_NOTICES,
    listAppThemes, getAppTheme, isLight, accentOf, createRecolor,
    regionColors, terminalPalette, editorPalette, codeRules, lezerTags, readableOn, contrastRatio, parseColor,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AppThemes = api;
})(typeof window !== 'undefined' ? window : globalThis);
