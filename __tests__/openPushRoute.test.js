// openPushRoute: which data.route values a tapped push may open, and how.

const mockNavigate = jest.fn();
let mockReady = true;

jest.mock('@react-navigation/native', () => ({
  createNavigationContainerRef: () => ({
    isReady: () => mockReady,
    navigate: (...args) => mockNavigate(...args),
  }),
}));
jest.mock('@react-native-firebase/crashlytics', () => ({
  getCrashlytics: jest.fn(), setAttribute: jest.fn(), log: jest.fn(),
}));
jest.mock('@react-native-firebase/analytics', () => ({
  getAnalytics: jest.fn(), logEvent: jest.fn(),
}));

const { openPushRoute } = require('../Code/Helper/navigationService');

beforeEach(() => {
  mockNavigate.mockReset();
  mockReady = true;
});

test('News opens More ▸ News with the More hub underneath', () => {
  openPushRoute('News');
  expect(mockNavigate).toHaveBeenCalledWith('MainTabs', {
    screen: 'More',
    params: { screen: 'MoreNews', initial: false },
  });
});

test('root-stack routes still open directly', () => {
  openPushRoute('ValueScreen');
  expect(mockNavigate).toHaveBeenCalledWith('ValueScreen');
});

test('unknown and prototype-key routes are ignored', () => {
  openPushRoute('MoreNews');
  openPushRoute('toString');
  openPushRoute(undefined);
  expect(mockNavigate).not.toHaveBeenCalled();
});

test('cold start: waits for the navigator, then opens News', () => {
  jest.useFakeTimers();
  mockReady = false;
  openPushRoute('News');
  expect(mockNavigate).not.toHaveBeenCalled();
  mockReady = true;
  jest.advanceTimersByTime(300);
  expect(mockNavigate).toHaveBeenCalledTimes(1);
  expect(mockNavigate.mock.calls[0][0]).toBe('MainTabs');
  jest.useRealTimers();
});
