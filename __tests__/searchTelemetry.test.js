// Search telemetry (2026-12-07; 2.5 s settle since the Search v2 merge 2026-12-11): search_hit counts searches that find
// something; every event says the script of the term and the phone language.
jest.mock('../Code/Helper/growthAnalytics', () => ({trackGrowthEvent: jest.fn()}));
jest.mock('../Code/Helper/searchRemote', () => ({getSearchConfig: () => global.__searchCfg || {}, subscribeSearchLists: () => () => {}, subscribeSearchConfig: () => () => {}, initSearchRemote: () => {}}));
jest.mock('react-native-localize', () => ({getLocales: () => [{languageCode: 'ko'}]}), {virtual: true});

const {trackGrowthEvent} = require('../Code/Helper/growthAnalytics');
const {reportSearchResults, reportSearchPick} = require('../Code/Helper/searchTelemetry');

beforeEach(() => {
  jest.useFakeTimers();
  trackGrowthEvent.mockClear();
  global.__searchCfg = {};
});
afterEach(() => jest.useRealTimers());

test('a settled search with results sends search_hit without the term', () => {
  reportSearchResults('values', '드래', 3);
  jest.advanceTimersByTime(2600);
  expect(trackGrowthEvent).toHaveBeenCalledTimes(1);
  const [event, p] = trackGrowthEvent.mock.calls[0];
  expect(event).toBe('search_hit');
  expect(p).toMatchObject({screen: 'values', script: 'korean', device_lang: 'ko'});
  expect(p.term).toBeUndefined();
});

test('a miss carries script and device language; typing is collapsed', () => {
  reportSearchResults('values', 'пщ', 0);
  reportSearchResults('values', 'пщд', 0);
  jest.advanceTimersByTime(2600);
  expect(trackGrowthEvent).toHaveBeenCalledTimes(1);
  expect(trackGrowthEvent.mock.calls[0]).toEqual(['search_miss', expect.objectContaining({term: 'пщд', script: 'cyrillic', device_lang: 'ko'})]);
  reportSearchPick('values', 'Gold', 'gold');
  expect(trackGrowthEvent.mock.calls[1]).toEqual(['search_pick', expect.objectContaining({term: 'пщд', via: 'retype', script: 'cyrillic'})]);
});

test('config log.hit = false switches search_hit off', () => {
  global.__searchCfg = {log: {hit: false}};
  reportSearchResults('values', 'dragon', 5);
  jest.advanceTimersByTime(2600);
  expect(trackGrowthEvent).not.toHaveBeenCalled();
});
