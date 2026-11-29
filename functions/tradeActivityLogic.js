// tradeActivityLogic.js — the pure counting behind tradeActivity.js, with no
// Firebase imports so the app's jest tests can load it too
// (__tests__/tradeActivity.test.js checks the app's itemKey() against this one).

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 7;
// Same as the app's MIN_PLAYERS: items below it are never shown, so not stored.
const MIN_PLAYERS = 3;
// Placeholders players put in ads instead of an item ("Add", "Adds", "Overpay").
// They have no item sheet, so counting them only costs bytes.
const SKIP_NAMES = new Set(['add', 'adds', 'overpay', 'o/p', 'op', 'offers', 'offer']);

const norm = (v) => String(v == null ? '' : v).toLowerCase().replace(/\s+/g, ' ').trim();

/** The key the app looks an item up by. Empty name → null (skipped). */
const itemKey = (type, name) => {
  const n = norm(name);
  if (!n || SKIP_NAMES.has(n)) return null;
  return `${norm(type)}|${n}`;
};

const toMs = (ts) => {
  if (!ts) return null;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (ts instanceof Date) return ts.getTime();
  if (typeof ts === 'number') return ts;
  if (typeof ts._seconds === 'number') return ts._seconds * 1000;
  return null;
};

/**
 * Pure: trades → the document's counts. No Firestore, so it is unit-tested
 * (functions/test/tradeActivityLogic.test.js).
 *
 * @param {Array<{userId?:string, timestamp?:any, hasItems?:Array, wantsItems?:Array}>} trades
 * @param {number} nowMs
 */
const aggregateTradeActivity = (trades, nowMs, { minPlayers = 0 } = {}) => {
  const weekStart = nowMs - WINDOW_DAYS * DAY_MS;
  const prevStart = nowMs - 2 * WINDOW_DAYS * DAY_MS;
  // key -> [Set offered, Set wanted, Set offeredPrev, Set wantedPrev]
  const sets = new Map();
  const playersThisWeek = new Set();
  let ads = 0;

  const add = (key, slot, uid) => {
    let s = sets.get(key);
    if (!s) { s = [new Set(), new Set(), new Set(), new Set()]; sets.set(key, s); }
    s[slot].add(uid);
  };

  for (const t of trades || []) {
    const uid = t && typeof t.userId === 'string' ? t.userId.trim() : '';
    if (!uid || uid === 'Anonymous') continue;
    const at = toMs(t.timestamp);
    if (at == null || at < prevStart || at > nowMs + 5 * 60 * 1000) continue;
    const thisWeek = at >= weekStart;
    if (thisWeek) { ads++; playersThisWeek.add(uid); }

    for (const [list, slot] of [[t.hasItems, 0], [t.wantsItems, 1]]) {
      if (!Array.isArray(list)) continue;
      for (const it of list) {
        const key = itemKey(it && (it.type || it.Type || it.category), it && (it.name || it.Name));
        if (key) add(key, thisWeek ? slot : slot + 2, uid);
      }
    }
  }

  const items = {};
  for (const [key, s] of sets) {
    const row = s.map((x) => x.size);
    if (row[0] + row[1] >= minPlayers) items[key] = row;
  }
  return { v: 1, windowDays: WINDOW_DAYS, ads, players: playersThisWeek.size, items };
};

module.exports = { aggregateTradeActivity, itemKey, norm, toMs, DAY_MS, WINDOW_DAYS, MIN_PLAYERS, SKIP_NAMES };
