// trackPushOpen: only real taps are logged (2026-12-06). A launch with no
// tapped push used to log push_open type 'none' (~13K fake opens a day).
jest.mock('@react-native-firebase/analytics', () => {
  const logEvent = jest.fn(() => Promise.resolve());
  return { getAnalytics: () => ({}), logEvent };
});
jest.mock('react-native-purchases', () => ({}));
jest.mock('../Code/Helper/scanCount', () => ({ countScan: jest.fn() }), { virtual: true });
const { logEvent } = require('@react-native-firebase/analytics');
const { trackPushOpen } = require('../Code/Helper/growthAnalytics');

beforeEach(() => logEvent.mockClear());
const pushOpens = () => logEvent.mock.calls.filter((c) => c[1] === 'push_open');

test('no push data (launch without a tap) logs nothing', () => {
  trackPushOpen(undefined);
  trackPushOpen(null);
  trackPushOpen({});
  expect(pushOpens()).toHaveLength(0);
});

test('a news tap is logged with type and route', () => {
  trackPushOpen({ type: 'news', route: 'News' });
  expect(pushOpens()).toHaveLength(1);
  expect(pushOpens()[0][2]).toEqual({ type: 'news', route: 'News' });
});

test('a route-only or type-only tap is still logged', () => {
  trackPushOpen({ route: 'ValueScreen' });
  trackPushOpen({ type: 'private_message' });
  expect(pushOpens().map((c) => c[2])).toEqual([
    { type: 'none', route: 'ValueScreen' },
    { type: 'private_message', route: '' },
  ]);
});
