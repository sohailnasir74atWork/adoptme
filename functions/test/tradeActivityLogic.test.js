// node --test test/tradeActivityLogic.test.js — pure counting logic, no emulator.
const test = require('node:test');
const assert = require('node:assert/strict');
const _test = require('../tradeActivityLogic');

const { aggregateTradeActivity, itemKey } = _test;
const NOW = Date.UTC(2026, 10, 29, 12);
const DAY = 864e5;
const ad = (userId, daysAgo, has = [], wants = []) => ({
  userId,
  timestamp: { toMillis: () => NOW - daysAgo * DAY },
  hasItems: has.map(([name, type]) => ({ name, type })),
  wantsItems: wants.map(([name, type]) => ({ name, type })),
});

test('itemKey lowercases, collapses spaces, keeps the type apart', () => {
  assert.equal(itemKey('Godly', '  Ice  Wing '), 'godly|ice wing');
  assert.notEqual(itemKey('Godly', 'Bones'), itemKey('Rare', 'Bones'));
  assert.equal(itemKey('Godly', ''), null);
  assert.equal(itemKey(undefined, 'Seer'), '|seer');
});

test('counts players, not ads: one player listing an item many times counts once', () => {
  const out = aggregateTradeActivity([
    ad('u1', 1, [['Icewing', 'Godly']]),
    ad('u1', 2, [['Icewing', 'Godly'], ['Icewing', 'Godly']]),
    ad('u2', 3, [], [['Icewing', 'Godly']]),
  ], NOW);
  assert.deepEqual(out.items['godly|icewing'], [1, 1, 0, 0]);
  assert.equal(out.ads, 3);
  assert.equal(out.players, 2);
});

test('splits this week from the week before and ignores older ads', () => {
  const out = aggregateTradeActivity([
    ad('a', 1, [['Seer', 'Godly']]),
    ad('b', 8, [['Seer', 'Godly']], [['Seer', 'Godly']]),
    ad('c', 20, [['Seer', 'Godly']]),
  ], NOW);
  assert.deepEqual(out.items['godly|seer'], [1, 0, 1, 1]);
  assert.equal(out.ads, 1);
});

test('skips ads with no user or Anonymous, and items with no name', () => {
  const out = aggregateTradeActivity([
    ad('', 1, [['Seer', 'Godly']]),
    ad('Anonymous', 1, [['Seer', 'Godly']]),
    { userId: 'x', timestamp: { toMillis: () => NOW - DAY }, hasItems: [{ type: 'Godly' }, null], wantsItems: 'bad' },
  ], NOW);
  assert.deepEqual(out.items, {});
  assert.equal(out.players, 1);
});

test('ignores ads dated in the future (clock skew > 5 min)', () => {
  const out = aggregateTradeActivity([ad('a', -1, [['Seer', 'Godly']])], NOW);
  assert.deepEqual(out.items, {});
});

test('minPlayers keeps only items the app can show (cost: smaller document)', () => {
  const out = aggregateTradeActivity([
    ad('a', 1, [['Seer', 'Godly']]), ad('b', 1, [], [['Seer', 'Godly']]), ad('c', 1, [['Seer', 'Godly']]),
    ad('a', 1, [['Quiet', 'Godly']]),
  ], NOW, { minPlayers: _test.MIN_PLAYERS });
  assert.deepEqual(Object.keys(out.items), ['godly|seer']);
  assert.equal(_test.MIN_PLAYERS, 3);
});
