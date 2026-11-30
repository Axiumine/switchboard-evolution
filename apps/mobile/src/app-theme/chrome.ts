import { contrastRatio, parseColor, type RegionColors } from '@/shared/vendor/app-themes';

// The regions VS Code paints on their own, as the app uses them: the headers, the
// tab bar (VS Code's activity bar), a page's tabs, the lists, the inputs, the
// buttons and what floats over a page. With the default theme (no regions) each is
// what the app has always drawn there.

export type BaseColors = {
  background: string; surface: string; raised: string; border: string;
  text: string; textDim: string; textFaint: string; accent: string;
};

/** A border some themes draw around a field or a button; nothing for the others. */
export type Frame = { borderWidth?: number; borderColor?: string };

export type Chrome = {
  highContrast: boolean;
  /** `faint`: the header's second line. `tab`: tabs inside a header (a window's). */
  header: { background: string; text: string; faint: string; tab: { active: string; inactive: string } };
  tabBar: { background: string; border: string; active: string; inactive: string };
  pageTabs: { background: string; border: string; active: string; inactive: string; meta: string; underline: string };
  /** `composer` is the background of the field a session's text is written in. */
  input: { background: string; composer: string; text: string; placeholder: string; frame: Frame };
  /** `offText`: on the faint fill of a button that cannot be pressed. */
  button: { background: string; text: string; offText: string; frame: Frame };
  /** A theme's fill of a pressed row and of the one that is open; undefined: the row's own. */
  list: { pressed: string | undefined; selected: string | undefined };
  widget: { background: string };
};

type Rgb = { r: number; g: number; b: number };

const hex = (c: Rgb) => `#${[c.r, c.g, c.b].map((v) => Math.min(255, Math.max(0, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
const mix = (a: Rgb, b: Rgb, t: number): Rgb => ({ r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t });

/** `top` painted over the opaque `under`, as #rrggbb. */
export function over(top: string, under: string): string {
  const front = parseColor(top);
  const back = parseColor(under);
  if (!front || !back) return under;
  return hex(mix(back, front, front.a));
}

/** Black or white, whichever reads better on `background`. */
const strongest = (background: string) =>
  (contrastRatio('#ffffff', background) >= contrastRatio('#000000', background) ? '#ffffff' : '#000000');

/** `color`, moved toward `toward` as far as it takes to read at `min` on `background`. */
export function atLeast(color: string, background: string, min: number, toward: string): string {
  const start = over(color, background);
  if (contrastRatio(start, background) >= min) return start;
  const end = contrastRatio(toward, background) >= min ? over(toward, background) : strongest(background);
  const from = parseColor(start)!;
  const to = parseColor(end)!;
  for (let step = 1; step < 10; step++) {
    const mixed = hex(mix(from, to, step / 10));
    if (contrastRatio(mixed, background) >= min) return mixed;
  }
  return end;
}

export function chromeOf(regions: RegionColors | null, colors: BaseColors): Chrome {
  if (!regions) {
    return {
      highContrast: false,
      header: { background: colors.surface, text: colors.text, faint: colors.textFaint, tab: { active: '#e4e4fa', inactive: colors.textDim } },
      tabBar: { background: colors.surface, border: colors.border, active: colors.accent, inactive: colors.textFaint },
      pageTabs: {
        background: colors.surface, border: colors.border, active: '#e4e4fa', inactive: colors.textDim, meta: colors.textFaint, underline: colors.accent,
      },
      input: { background: colors.surface, composer: colors.background, text: colors.text, placeholder: colors.textFaint, frame: {} },
      button: { background: colors.accent, text: '#fff', offText: '#fff', frame: {} },
      list: { pressed: undefined, selected: undefined },
      widget: { background: colors.raised },
    };
  }
  const { titlebar, activityBar, tabs, input, button } = regions;

  const headerText = atLeast(titlebar.foreground, titlebar.background, 4.5, strongest(titlebar.background));

  // VS Code marks the activity bar's tab with its foreground; where that is faint, the accent.
  const activity = activityBar.background;
  const activeTab = contrastRatio(activityBar.foreground, activity) < 4.5 && contrastRatio(regions.accent, activity) >= 3
    ? regions.accent : activityBar.foreground;

  const pageActive = atLeast(tabs.activeForeground, tabs.bar, 4.5, strongest(tabs.bar));
  const pageInactive = atLeast(tabs.inactiveForeground, tabs.bar, 3, pageActive);

  const headerFaint = atLeast(over(`${headerText}bf`, titlebar.background), titlebar.background, 3, headerText);
  const pressed = over(regions.hover.background, colors.background);
  const selected = over(regions.selection.background, colors.background);

  return {
    highContrast: regions.highContrast,
    header: { background: titlebar.background, text: headerText, faint: headerFaint, tab: { active: headerText, inactive: headerFaint } },
    tabBar: {
      background: activity,
      border: activityBar.border,
      active: activeTab,
      inactive: atLeast(activityBar.inactiveForeground, activity, 3, activityBar.foreground),
    },
    pageTabs: {
      background: tabs.bar, border: tabs.border, active: pageActive, inactive: pageInactive, meta: pageInactive, underline: tabs.activeBorder,
    },
    input: {
      background: input.background,
      composer: input.background,
      // A phone is read out of doors: a theme's faint field text is darkened.
      text: atLeast(input.foreground, input.background, 4.5, strongest(input.background)),
      placeholder: atLeast(input.placeholder, input.background, 2.5, input.foreground),
      frame: { borderWidth: 1, borderColor: input.border },
    },
    button: {
      background: button.background,
      text: button.foreground,
      offText: colors.textFaint,
      frame: button.border === 'transparent' ? {} : { borderWidth: 1, borderColor: button.border },
    },
    list: {
      // A hover that would not show on the window is none.
      pressed: pressed === over(colors.background, colors.background) ? undefined : pressed,
      // VS Code recolours the text of a selected row; the app keeps its own, so only where that reads.
      selected: contrastRatio(colors.text, selected) >= 4.5 ? selected : undefined,
    },
    widget: {
      background: contrastRatio(colors.text, regions.widget.background) >= 4.5 ? regions.widget.background : colors.raised,
    },
  };
}

/** The status bar's icons, over the header's background. */
export function statusBarStyleOf(background: string): 'light' | 'dark' {
  return contrastRatio('#ffffff', background) >= contrastRatio('#000000', background) ? 'light' : 'dark';
}
