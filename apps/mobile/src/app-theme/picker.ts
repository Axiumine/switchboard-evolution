import { accentOf, DEFAULT_ACCENT, getAppTheme, type AppThemeType } from '@/shared/vendor/app-themes';

// The rows of the app theme's list in Settings, and its search.

/** The app's own look's background (src/theme.ts): its row shows it under any theme. */
const OWN_BACKGROUND = '#111118';

export type ThemeRow = {
  key: string;
  label: string;
  /** "Dark", "Light" or "High contrast …". */
  kind: string;
  background: string;
  accent: string;
};

const KINDS: Record<AppThemeType, string> = {
  dark: 'Dark', light: 'Light', hcDark: 'High contrast dark', hcLight: 'High contrast light',
};

/** The choices of the setting, each with its kind and the two colours that show it. */
export function themeRows(choices: readonly { key: string; label: string }[]): ThemeRow[] {
  return choices.map(({ key, label }) => {
    const theme = getAppTheme(key);
    return theme
      ? { key, label, kind: KINDS[theme.type], background: theme.colors['editor.background'], accent: accentOf(theme) }
      : { key, label, kind: KINDS.dark, background: OWN_BACKGROUND, accent: DEFAULT_ACCENT };
  });
}

/** The rows with every word of `query` in their name or kind. */
export function filterThemes(rows: readonly ThemeRow[], query: string): ThemeRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((row) => {
    const text = `${row.label} ${row.kind}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
