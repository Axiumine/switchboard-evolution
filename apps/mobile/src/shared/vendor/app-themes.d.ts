// Copied from packages/shared/app-themes.d.ts by scripts/sync-shared.mjs.
// Do not edit: change it in packages/shared and run npm run sync-shared.

// Types for app-themes.js, next to this file.

export type AppThemeType = 'dark' | 'light' | 'hcDark' | 'hcLight';

export interface AppThemeInfo {
  id: string;
  name: string;
  category: 'builtin' | 'community';
  type: AppThemeType;
}

export type SyntaxKind =
  | 'comment' | 'keyword' | 'control' | 'string' | 'number' | 'constant' | 'function'
  | 'variable' | 'type' | 'operator' | 'tag' | 'attribute' | 'regex' | 'invalid';

export interface AppTheme extends AppThemeInfo {
  /** The theme's VS Code colours, by their keys ('editor.background' …). */
  readonly colors: Readonly<Record<string, string>>;
  readonly syntax: Readonly<Record<SyntaxKind, string>>;
  /** The 16 ANSI terminal colours: black … white, then the bright ones. */
  readonly ansi: readonly string[];
}

export interface Recolor {
  /**
   * One literal colour of the app in the theme's terms. `property` (CSS or React
   * Native name, e.g. 'borderColor') lets high contrast themes give borders
   * their own colour. var(), currentColor, transparent and relative colours come
   * back as they are. A hex colour comes back as hex, a function as a function.
   */
  color<T>(value: T, property?: string): T;
  /**
   * A style sheet, a list of declarations or a single value, recoloured: only
   * the colours in its values (also those var() falls back on), `--accent`, and
   * `color-scheme: dark` on light themes.
   */
  text<T>(css: T): T;
}

export interface Region { background: string; foreground: string; border: string }

export interface RegionColors {
  light: boolean;
  highContrast: boolean;
  /** The main area (the editor's background in VS Code). */
  background: string;
  foreground: string;
  mutedForeground: string;
  accent: string;
  border: string;
  focus: string;
  sidebar: Region;
  activityBar: Region & { inactiveForeground: string };
  titlebar: Region;
  tabs: {
    bar: string;
    activeBackground: string;
    activeForeground: string;
    inactiveBackground: string;
    inactiveForeground: string;
    border: string;
    activeBorder: string;
  };
  statusBar: Region;
  panel: Region;
  widget: Region;
  input: Region & { placeholder: string };
  /** `border` is 'transparent' when the theme draws none. */
  button: Region & { hoverBackground: string };
  badge: { background: string; foreground: string };
  selection: { background: string; foreground: string };
  hover: { background: string };
}

/** The theme of an xterm.js terminal. */
export interface TerminalPalette {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  /** High contrast themes only. */
  selectionForeground?: string;
  selectionInactiveBackground: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
}

export interface CodeTokenStyle {
  color?: string;
  fontStyle?: 'italic';
  fontWeight?: 'bold';
  textDecoration?: 'underline' | 'line-through';
}

export interface CodeRule {
  /** Lezer tags by name, 'name' or 'modifier(name)': see lezerTags. */
  tags: string[];
  style: CodeTokenStyle;
}

export interface EditorPalette {
  dark: boolean;
  background: string;
  /** Also the colour of code no rule colours. */
  foreground: string;
  cursor: string;
  selection: string;
  selectionInactive: string;
  selectionMatch: string;
  /** Translucent: it is drawn over the selection. */
  lineHighlight: string;
  gutterBackground: string;
  lineNumber: string;
  lineNumberActive: string;
  indentGuide: string;
  matchingBracket: string;
  searchMatch: string;
  searchMatchSelected: string;
  /** The line a search result or a link points at. */
  markedLine: string;
  accent: string;
  border: string;
  widget: Region;
  tokens: Record<SyntaxKind, CodeTokenStyle>;
  /** In order, for CodeMirror's HighlightStyle.define or Lezer's tagHighlighter. */
  rules: CodeRule[];
}

export const DEFAULT_THEME_ID: 'switchboard';
export const DEFAULT_THEME_NAME: string;
export const DEFAULT_ACCENT: string;
/** The licence notices of the themes, to show with the app's credits. */
export const LICENSE_NOTICES: string;

/** The themes there are, built-in ones first, without the default one. */
export function listAppThemes(): AppThemeInfo[];
/** A theme by its id; null for the default theme and for an unknown id. */
export function getAppTheme(id: string | null | undefined): AppTheme | null;
/** The default theme (null) is dark. */
export function isLight(theme: AppTheme | null): boolean;
/** The theme's own accent; the app's default accent for the default theme. */
export function accentOf(theme: AppTheme | null): string;
/** The default theme (null) changes nothing. */
export function createRecolor(theme: AppTheme | null): Recolor;
/** Null for the default theme: keep the app's own colours. */
export function regionColors(theme: AppTheme): RegionColors;
export function regionColors(theme: AppTheme | null): RegionColors | null;
export function terminalPalette(theme: AppTheme): TerminalPalette;
export function terminalPalette(theme: AppTheme | null): TerminalPalette | null;
export function editorPalette(theme: AppTheme): EditorPalette;
export function editorPalette(theme: AppTheme | null): EditorPalette | null;
/** The rules of editorPalette without a theme's colours, in the same order; `kind` is null for a style of its own. */
export function codeRules(): { kind: SyntaxKind | 'foreground' | null; tags: string[] }[];
/** The tags a rule names, from @lezer/highlight's `tags`. */
export function lezerTags<Tag>(names: readonly string[], tags: object): Tag[];
/** The colour of text on a solid fill; `backdrop` is what is under a translucent one. */
export function readableOn(fill: string, backdrop?: string): string;
/** The WCAG contrast (1 to 21) of a colour on an opaque one. */
export function contrastRatio(foreground: string, background: string): number;
export function parseColor(value: string): { r: number; g: number; b: number; a: number } | null;
