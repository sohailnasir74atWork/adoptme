// "Log Trade" counts toward the trade badges (bugs LOG 2026-11-23).
jest.mock('../Code/i18n', () => ({ t: (k) => k }), { virtual: true });
jest.mock('../i18n', () => ({ t: (k) => k }), { virtual: true });

jest.mock('react-native-mmkv', () => {
  const stores = new Map();
  return {
    __reset: () => stores.clear(),
    createMMKV: ({ id } = {}) => {
      if (!stores.has(id)) stores.set(id, new Map());
      const m = stores.get(id);
      return {
        getString: (k) => m.get(k),
        getNumber: (k) => m.get(k),
        getBoolean: (k) => m.get(k),
        set: (k, v) => m.set(k, v),
        remove: (k) => m.delete(k),
      };
    },
  };
});

// Tiny in-memory RTDB: ref(db, path) → path string.
const mockDb = new Map();
jest.mock('@react-native-firebase/database', () => ({
  ref: (_db, path) => path,
  get: async (path) => ({ exists: () => mockDb.has(path), val: () => mockDb.get(path) }),
  set: async (path, v) => {
    if (v && v.__inc) mockDb.set(path, (Number(mockDb.get(path)) || 0) + v.__inc);
    else mockDb.set(path, v);
  },
  increment: (n) => ({ __inc: n }),
  runTransaction: async (path, fn) => {
    const next = fn(mockDb.has(path) ? mockDb.get(path) : null);
    if (next !== undefined) mockDb.set(path, next);
    return { committed: true };
  },
}));

const {
  countLoggedTrade,
  LOGGED_TRADE_BADGE_COOLDOWN_MS,
} = require('../Code/ChatScreen/GroupChat/badgeUtils');

const DB = {};
const UID = 'u1';
const COUNTER = `users/${UID}/counters/tradeCount`;
const badge = (id) => mockDb.get(`users/${UID}/badges/${id}`);

beforeEach(() => {
  mockDb.clear();
  require('react-native-mmkv').__reset();
});

test('each logged trade (a minute apart) adds one; the 5th awards First Trades', async () => {
  let t = 1_000_000;
  for (let i = 1; i <= 5; i++) {
    expect(await countLoggedTrade(DB, UID, i, t)).toBe(true);
    expect(mockDb.get(COUNTER)).toBe(i);
    t += LOGGED_TRADE_BADGE_COOLDOWN_MS;
  }
  expect(badge('firstTrade')).toBe(true);
  expect(badge('starTrader')).toBeUndefined();
});

test('logs inside the cooldown are not counted', async () => {
  const t = 1_000_000;
  expect(await countLoggedTrade(DB, UID, 1, t)).toBe(true);
  expect(await countLoggedTrade(DB, UID, 2, t + 5_000)).toBe(false);
  expect(mockDb.get(COUNTER)).toBe(1);
  // The skipped log is not added back by the (one-time) backfill.
  expect(await countLoggedTrade(DB, UID, 3, t + LOGGED_TRADE_BADGE_COOLDOWN_MS)).toBe(true);
  expect(mockDb.get(COUNTER)).toBe(2);
});

test('backfill runs once: spam after it is not counted later', async () => {
  const t = 1_000_000;
  await countLoggedTrade(DB, UID, 4, t); // 3 old logs backfilled → 4
  expect(mockDb.get(COUNTER)).toBe(4);
  for (let i = 5; i <= 50; i++) await countLoggedTrade(DB, UID, i, t + i); // spam, all in cooldown
  expect(mockDb.get(COUNTER)).toBe(4);
  await countLoggedTrade(DB, UID, 51, t + LOGGED_TRADE_BADGE_COOLDOWN_MS);
  expect(mockDb.get(COUNTER)).toBe(5);
});

test('trades logged before the fix are backfilled from tradeStats total', async () => {
  // 7 earlier logs never reached the counter; this is the 8th.
  expect(await countLoggedTrade(DB, UID, 8, 1_000_000)).toBe(true);
  expect(mockDb.get(COUNTER)).toBe(8);
  expect(badge('firstTrade')).toBe(true);
});

test('backfill never lowers a counter that posts already raised', async () => {
  mockDb.set(COUNTER, 30);
  await countLoggedTrade(DB, UID, 3, 1_000_000);
  expect(mockDb.get(COUNTER)).toBe(31);
  expect(badge('starTrader')).toBe(true);
});

test('no db or uid → no write', async () => {
  expect(await countLoggedTrade(null, UID, 1)).toBe(false);
  expect(await countLoggedTrade(DB, '', 1)).toBe(false);
  expect(mockDb.size).toBe(0);
});
