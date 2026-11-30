import * as SystemUI from 'expo-system-ui';
import { Appearance } from 'react-native';

import { colorScheme } from '@/theme';
import { regions } from './active';
import { readSaved, writeSaved } from './saved';

/**
 * The system's own pieces in the theme: light or dark dialogs, menus and
 * keyboard, and the window behind the screens.
 */
export function showSystemColors() {
  Appearance.setColorScheme(colorScheme);
  const { painted, ...saved } = readSaved();
  if (regions) {
    SystemUI.setBackgroundColorAsync(regions.background).catch(() => {});
    if (!painted) writeSaved({ ...saved, painted: true });
  } else if (painted) {
    // The system keeps the colour set for a theme: give it back its own.
    SystemUI.setBackgroundColorAsync(null).catch(() => {});
    writeSaved(saved);
  }
}
