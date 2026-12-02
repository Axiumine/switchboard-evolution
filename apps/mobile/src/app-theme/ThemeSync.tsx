import { router, usePathname, useRootNavigationState, type Href } from 'expo-router';
import { useEffect } from 'react';

import { useGlobalSettings } from '@/settings/queries';
import { useCapability, useConnection } from '@/store/connection';
import { rootRouteNames, wantedLook } from './follow';
import { follow, setPlace, SETTLE_MS, takeReturnTo, tryRestart, useThemeChange } from './restart';
import { showSystemColors } from './system';

/**
 * Keeps the app in the theme of the connected computer (its default one when
 * unpaired, or the computer has no such setting). In the root layout, under the
 * screens; draws nothing.
 */
export function ThemeSync() {
  const loaded = useConnection((s) => s.loaded);
  const paired = useConnection((s) => !!s.desktop);
  const online = useConnection((s) => s.status.state === 'online');
  const supported = useCapability('get-global-settings');
  const { data } = useGlobalSettings();
  const wanted = wantedLook({ loaded, paired, online, supported, values: data?.values });
  const theme = wanted?.theme ?? null;
  const routes = rootRouteNames(useRootNavigationState());
  const path = usePathname();
  const mounted = routes.length > 0;
  const next = useThemeChange((s) => (s.waiting?.auto ? s.waiting.look : null));

  useEffect(() => { setPlace(routes, path); });
  useEffect(() => { showSystemColors(); }, []);
  useEffect(() => {
    if (theme !== null) follow({ theme });
  }, [theme]);
  // The first look comes SETTLE_MS after the last change: themes being browsed on the computer change often.
  useEffect(() => {
    if (!next) return;
    const timer = setInterval(tryRestart, SETTLE_MS);
    return () => clearInterval(timer);
  }, [next]);
  // After a restart, the tab that was open.
  useEffect(() => {
    if (!mounted || !loaded) return;
    const to = takeReturnTo();
    if (to && paired) router.replace(to as Href);
  }, [mounted, loaded, paired]);

  return null;
}
