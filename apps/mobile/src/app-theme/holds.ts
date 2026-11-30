import { useEffect } from 'react';
import { create } from 'zustand';

// What keeps the app from restarting by itself, to change its theme.

export const useReloadHolds = create<{ count: number }>(() => ({ count: 0 }));

/** While `held` (unsaved text, a window of its own), the app does not restart by itself. */
export function useReloadHold(held: boolean) {
  useEffect(() => {
    if (!held) return;
    useReloadHolds.setState((state) => ({ count: state.count + 1 }));
    return () => useReloadHolds.setState((state) => ({ count: state.count - 1 }));
  }, [held]);
}
