// --- Terminal colours ---
// The terminals take the colours of the app theme (the Theme setting); these are
// the app's own look's.
const DEFAULT_TERMINAL_THEME = {
  background: '#1a1a2e', foreground: '#e0e0e0', cursor: '#e94560', selectionBackground: '#3a3a5e',
  black: '#1a1a2e', red: '#e94560', green: '#0dff00', yellow: '#f5a623', blue: '#7b68ee', magenta: '#c678dd', cyan: '#56b6c2', white: '#c5c8c6',
  brightBlack: '#555568', brightRed: '#ff6b81', brightGreen: '#69ff69', brightYellow: '#ffd93d', brightBlue: '#8fa8ff', brightMagenta: '#d19afc', brightCyan: '#7ee8e8', brightWhite: '#eaeaea',
};

/** The app theme's terminal colours; null with the app's own look. */
function appTerminalTheme() {
  return typeof window !== 'undefined' && window.AppTheme ? window.AppTheme.terminalPalette() : null;
}
function getTerminalTheme() {
  return appTerminalTheme() || DEFAULT_TERMINAL_THEME;
}
/** xterm's minimumContrastRatio: programs colour their text for a dark terminal, so in an app theme's it is kept readable (1: as sent). */
function terminalContrast() {
  return appTerminalTheme() ? 4.5 : 1;
}
let TERMINAL_THEME = getTerminalTheme();
