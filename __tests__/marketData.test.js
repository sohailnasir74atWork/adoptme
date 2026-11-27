jest.mock('../Code/Helper/valueHistoryHelper', () => ({ loadItemHistory: jest.fn() }));

import {
  MIN_TRADES, fairPct, mostWanted, askedInTrades, hardToFind, easyToFind, petMarket,
  valueCandidates, changeOverDays, loadMonthChanges,
} from '../Code/Analytics/marketData';
import { loadItemHistory } from '../Code/Helper/valueHistoryHelper';

const A = {
  statusDistribution: { fair: 504, win: 264, lose: 253 },
  topWishlisted: [{ name: 'Bat Dragon', count: 239 }, { name: 'Zero', count: 0 }],
  topWanted: [{ name: 'Crystal Egg', count: 98 }, { name: 'Crab', count: 16 }],
  topOffered: [{ name: 'Retired Egg', count: 111 }, { name: 'Tiny', count: 3 }],
  topTraded: [{ name: 'Retired Egg', count: 50 }],
  demandSupplyRatios: [
    { name: 'Royal Aztec Egg', demand: 80, supply: 0, total: 80 },
    { name: 'Crab', demand: 16, supply: 0, total: 16 },
    { name: 'Pupcicle', demand: 10, supply: 40, total: 50 },
  ],
};

test('fair share', () => {
  expect(fairPct(A.statusDistribution)).toBe(49);
  expect(fairPct({})).toBeNull();
});

test('trade lists drop pets under MIN_TRADES', () => {
  expect(MIN_TRADES).toBe(20);
  expect(askedInTrades(A).map((x) => x.name)).toEqual(['Crystal Egg']);
  expect(easyToFind(A).map((x) => x.name)).toEqual(['Retired Egg']);
  expect(hardToFind(A)).toEqual([{ name: 'Royal Aztec Egg', image: undefined, type: undefined, want: 80, offer: 0 }]);
  expect(mostWanted(A).map((x) => x.name)).toEqual(['Bat Dragon']);
});

test('pet market card and candidates', () => {
  expect(petMarket(A, 'retired egg')).toEqual({ wishlisted: 0, asked: 0, offered: 111, traded: 50 });
  expect(valueCandidates(A)).toEqual(['Bat Dragon', 'Zero', 'Crystal Egg', 'Crab', 'Retired Egg', 'Tiny']);
});

test('30-day change uses the last value on or before the cut', () => {
  const today = new Date('2026-11-27T12:00:00Z');
  const pts = [{ date: '2026-09-01', value: 50 }, { date: '2026-10-20', value: 40 }, { date: '2026-11-27', value: 50 }];
  expect(changeOverDays(pts, 30, today)).toEqual({ from: 40, to: 50, pct: 25 });
  expect(changeOverDays([{ date: '2026-11-20', value: 1 }, { date: '2026-11-27', value: 2 }], 30, today)).toBeNull();
});

test('month changes: sorted up/down, failures skipped', async () => {
  const today = new Date().toISOString().slice(0, 10);
  loadItemHistory.mockImplementation(async (item) => {
    if (item.name === 'Bad') throw new Error('x');
    const v = { Up: [10, 15], Down: [10, 6], Flat: [10, 10] }[item.name];
    return { status: 'ok', points: [{ date: '2020-01-01', value: v[0] }, { date: today, value: v[1] }] };
  });
  const cat = ['Up', 'Down', 'Flat', 'Bad'].map((name) => ({ name }));
  const m = await loadMonthChanges(['Up', 'Down', 'Flat', 'Bad', 'Missing'], cat, { concurrency: 2 });
  expect(m.up.map((x) => [x.name, x.pct])).toEqual([['Up', 50]]);
  expect(m.down.map((x) => [x.name, x.pct])).toEqual([['Down', -40]]);
});
