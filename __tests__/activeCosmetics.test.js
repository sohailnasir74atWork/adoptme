// getActiveCosmetics (shopUtils.js): someone else's expired item must not wipe
// their valid ones, and only the viewer's own node is ever written.
const mockSet = jest.fn(() => Promise.reject(new Error('PERMISSION_DENIED')));
let mockItems = {};
let mockMe = 'me';
jest.mock('@react-native-firebase/database', () => ({
  ref: (_db, path) => path,
  get: jest.fn(async () => ({ exists: () => true, val: () => mockItems })),
  set: (...a) => mockSet(...a),
  update: jest.fn(), push: jest.fn(), increment: jest.fn(),
}));
jest.mock('@react-native-firebase/auth', () => ({ getAuth: () => ({ currentUser: mockMe ? { uid: mockMe } : null }) }));
jest.mock('../Code/Helper/cosmeticsCache', () => ({ updateMyCosmeticType: jest.fn() }));
jest.mock('../Code/Engagement/starUtils', () => ({ spendStars: jest.fn() }));
jest.mock('../i18n', () => ({ __esModule: true, default: { t: (k, o) => (o && o.defaultValue) || k, language: 'en', on: () => {} } }));
jest.mock('../Code/Helper/serverTime', () => ({ getServerTime: jest.fn(async () => Date.now()), getServerTimeQuick: jest.fn(() => Date.now()) }));

const { getActiveCosmetics } = require('../Code/Engagement/shopUtils');
const NOW = Date.now();

beforeEach(() => {
  mockSet.mockClear();
  mockItems = {
    profileFrame: { id: 'x', expiresAt: -1 },
    chatTextColor: { id: 'gold', expiresAt: NOW - 1000 }, // expired
    profileBanner: { id: 'sunset', expiresAt: NOW + 60000 },
  };
});

test('another player: expired item skipped, valid ones kept, nothing written', async () => {
  const r = await getActiveCosmetics({}, 'someone-else');
  expect(r.profileFrame.id).toBe('x');
  expect(r.profileBanner.id).toBe('sunset');
  expect(r.chatTextColor).toBeNull();
  expect(mockSet).not.toHaveBeenCalled();
});

test('own node: the expired item is cleared in the background, a failure is harmless', async () => {
  const r = await getActiveCosmetics({}, 'me');
  expect(r.profileFrame.id).toBe('x');
  expect(mockSet).toHaveBeenCalledWith('users/me/shop/activeItems/chatTextColor', null);
});
