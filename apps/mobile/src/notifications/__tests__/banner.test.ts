import { describe, expect, it, jest } from '@jest/globals';
import { AppState } from 'react-native';

import { useAlertBanner } from '../banner';
import { startNotifications } from '../controller';
import * as presenter from '../presenter';

// Notifications the system may not show: the banner of the app on screen says them instead.

let mockHear: (event: string, args: any[]) => void = () => {};
let mockState: any = { desktop: null, status: { state: 'closed' }, viewing: null };
const mockSubscribers: ((state: any, previous: any) => void)[] = [];

jest.mock('@/remote/random', () => ({}));
jest.mock('@/remote/query', () => ({ queryClient: { getQueryData: () => [] } }));
jest.mock('@/store/prefs', () => ({ loadPrefs: () => ({}), savePrefs: () => {} }));
jest.mock('@/store/connection', () => ({
  onDesktopEvent: (listener: any) => { mockHear = listener; return () => {}; },
  request: async () => [],
  hasCapability: (status: any, method: string) => !!status.hello?.methods.includes(method),
  useConnection: { getState: () => mockState, subscribe: (listener: any) => { mockSubscribers.push(listener); return () => {}; } },
}));
jest.mock('../presenter', () => ({
  setUpNotifications: jest.fn(async () => {}),
  // Refused in Android's settings.
  notificationsAllowed: jest.fn(async () => false),
  present: jest.fn(async () => {}),
  dismiss: jest.fn(async () => {}),
  shownAlerts: jest.fn(async () => new Map()),
}));
jest.mock('../../../modules/switchboard-keepalive', () => ({
  keepAliveAvailable: true,
  registerKeepAliveWork: jest.fn(),
  startKeepAlive: jest.fn(() => true),
  stopKeepAlive: jest.fn(),
  updateKeepAlive: jest.fn(),
}));

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
function change(patch: object) {
  const previous = mockState;
  mockState = { ...mockState, ...patch };
  for (const listener of mockSubscribers) listener(mockState, previous);
}
const alert = { sessionId: 's1', kind: 'attention' as const, title: 'Fix', body: 'Needs your input', at: 1 };

describe('without the permission to notify', () => {
  it('shows the alert in the banner while the app is open, and nothing in the background', async () => {
    let appState = 'active';
    Object.defineProperty(AppState, 'currentState', { configurable: true, get: () => appState });
    startNotifications();
    change({ desktop: { deviceId: 'd', name: 'Studio' }, status: { state: 'online', hello: { methods: ['get-session-alerts'] } } });
    await settle();

    mockHear('session-alert', [alert]);
    expect(presenter.present).not.toHaveBeenCalled();
    expect(useAlertBanner.getState().alert).toEqual(alert);

    // Withdrawn on the computer: the banner goes too.
    mockHear('session-alert-cleared', ['s1']);
    expect(useAlertBanner.getState().alert).toBeNull();

    // The session on the screen gets none.
    change({ viewing: 's2' });
    mockHear('session-alert', [{ ...alert, sessionId: 's2' }]);
    expect(useAlertBanner.getState().alert).toBeNull();

    // In the background there is nothing to show it on.
    appState = 'background';
    mockHear('session-alert', [{ ...alert, sessionId: 's3' }]);
    expect(useAlertBanner.getState().alert).toBeNull();
    expect(presenter.present).not.toHaveBeenCalled();

    // Opening the session takes its banner away.
    appState = 'active';
    mockHear('session-alert', [{ ...alert, sessionId: 's4' }]);
    expect(useAlertBanner.getState().alert?.sessionId).toBe('s4');
    change({ viewing: 's4' });
    expect(useAlertBanner.getState().alert).toBeNull();
  });
});
