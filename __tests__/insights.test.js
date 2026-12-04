// Code/Helper/insights.js — install source parsing and first-time events.
jest.mock('react-native-mmkv', () => ({ createMMKV: () => ({ getBoolean: () => false, set: () => {} }) }));
jest.mock('react-native-device-info', () => ({ getFirstInstallTime: () => Promise.resolve(0), getInstallReferrer: () => Promise.resolve('') }));
jest.mock('@react-native-firebase/analytics', () => ({ getAnalytics: () => ({}), logEvent: jest.fn(), setUserProperty: jest.fn() }));
import { parseReferrer, firstEventFor } from '../Code/Helper/insights';

test('Play organic install has no utm_source', () => {
  expect(parseReferrer('utm_source=google-play&utm_medium=organic')).toEqual({ source: 'google-play', medium: 'organic', campaign: '' });
  expect(parseReferrer('')).toEqual({ source: 'organic', medium: '', campaign: '' });
  expect(parseReferrer(null).source).toBe('organic');
});
test('a tagged link keeps source, medium and campaign, cleaned and short', () => {
  const r = parseReferrer('utm_source=Pinterest&utm_medium=social%20pin&utm_campaign=xmas_2026');
  expect(r).toEqual({ source: 'pinterest', medium: 'social_pin', campaign: 'xmas_2026' });
  expect(parseReferrer('utm_source=' + 'x'.repeat(80)).source.length).toBe(36);
});
test('(not set) counts as organic', () => {
  expect(parseReferrer('utm_source=(not set)').source).toBe('organic');
});
test('first-time events fire once and only for tracked actions', () => {
  expect(firstEventFor('calc_item_add', false)).toBe('first_calc');
  expect(firstEventFor('calc_item_add', true)).toBe(null);
  expect(firstEventFor('trade_posted', false)).toBe('first_trade_post');
  expect(firstEventFor('screen_view', false)).toBe(null);
});
