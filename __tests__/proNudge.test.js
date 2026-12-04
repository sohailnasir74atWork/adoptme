// Code/Helper/proNudge.js — the once-a-day rule for in-the-moment Pro offers.
jest.mock('react-native-device-info', () => ({ getFirstInstallTime: () => Promise.resolve(0) }));
jest.mock('react-native-mmkv', () => ({ createMMKV: () => ({ getBoolean: () => false, getString: () => null, set: () => {} }) }));
jest.mock('../Code/Helper/growthAnalytics', () => ({ trackGrowthEvent: () => {} }));
import { nudgeAllowed } from '../Code/Helper/proNudge';

const DAY = 24 * 60 * 60 * 1000;
const now = 1_800_000_000_000;
const base = { pro: false, lastDay: null, day: '2026-12-3', installedAtMs: now - 3 * DAY, now };

test('a free player who has had the app for a few days gets one', () => {
  expect(nudgeAllowed(base)).toBe(true);
});
test('never for Pro', () => {
  expect(nudgeAllowed({ ...base, pro: true })).toBe(false);
});
test('only once a day', () => {
  expect(nudgeAllowed({ ...base, lastDay: '2026-12-3' })).toBe(false);
  expect(nudgeAllowed({ ...base, lastDay: '2026-12-2' })).toBe(true);
});
test('not in the first day after install, nor before the install time is known', () => {
  expect(nudgeAllowed({ ...base, installedAtMs: now - 2 * 60 * 60 * 1000 })).toBe(false);
  expect(nudgeAllowed({ ...base, installedAtMs: null })).toBe(false);
});
