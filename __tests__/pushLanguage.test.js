// pushLanguage.js: the player's push language is saved next to fcmToken,
// English when the app language is not one we support, and only on change.
const mockStore = new Map();
const mockSet = jest.fn(async () => {});
jest.mock('react-native-mmkv', () => ({
  createMMKV: () => ({ getString: (k) => mockStore.get(k), set: (k, v) => mockStore.set(k, v) }),
}));
jest.mock('@react-native-firebase/database', () => ({
  getDatabase: () => ({}),
  ref: (_db, path) => path,
  set: (...a) => mockSet(...a),
}));

const i18n = require('i18next');
const { syncPushLanguage, pushLangCode } = require('../Code/Helper/pushLanguage');
const { SUPPORTED } = require('../Code/Helper/valueUpdatesLang');
const other = SUPPORTED.find((l) => l !== 'en' && !l.includes('-'));

beforeEach(() => { mockStore.clear(); mockSet.mockClear(); i18n.language = undefined; });

test('unknown or missing language → English; regional → base', () => {
  expect(pushLangCode(undefined)).toBe('en');
  expect(pushLangCode('zz')).toBe('en');
  expect(pushLangCode(`${other}-XX`)).toBe(other);
});

test('writes users/{uid}/lang once, then only when the language changes', async () => {
  i18n.language = other;
  await syncPushLanguage('u1');
  await syncPushLanguage('u1');
  expect(mockSet).toHaveBeenCalledTimes(1);
  expect(mockSet).toHaveBeenCalledWith('users/u1/lang', other);
  i18n.language = 'en';
  await syncPushLanguage('u1');
  expect(mockSet).toHaveBeenLastCalledWith('users/u1/lang', 'en');
  expect(mockSet).toHaveBeenCalledTimes(2);
});

test('bad uid or a failed write never throws', async () => {
  await expect(syncPushLanguage('')).resolves.toBe(false);
  await expect(syncPushLanguage('a.b')).resolves.toBe(false);
  mockSet.mockRejectedValueOnce(new Error('offline'));
  await expect(syncPushLanguage('u2')).resolves.toBe(false);
  await expect(syncPushLanguage('u2')).resolves.toBe(true); // retried next time
});
