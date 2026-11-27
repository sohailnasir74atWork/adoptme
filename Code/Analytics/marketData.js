/**
 * marketData.js — the Market screen's lists, built from the analytics file
 * (analytics.b-cdn.net, written by functions/aggregateTradeAnalytics.js) and
 * the value history feed. Rebuilt 2026-11-27 (features LOG "Market screen
 * rebuilt").
 *
 * Rules (so kids never see noise presented as a trend):
 *   - "Went up / went down" means VALUE (Elvebredd), never trade volume.
 *   - Trade lists only count pets with at least MIN_TRADES posts that week,
 *     and every row shows the count, never a %.
 *   - No predictions.
 */
import { loadItemHistory } from '../Helper/valueHistoryHelper';

export const MIN_TRADES = 20;
export const FREE_ROWS = 5;
export const FREE_VALUE_ROWS = 3;
export const MONTH_DAYS = 30;

const nameKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Fair share of posted two-sided trades (0..100) or null. */
export const fairPct = (dist) => {
  const total = (dist?.fair || 0) + (dist?.win || 0) + (dist?.lose || 0);
  return total > 0 ? Math.round(((dist.fair || 0) / total) * 100) : null;
};

/** Most wanted from wishlists (the biggest, steadiest signal). */
export const mostWanted = (a) => (a?.topWishlisted || [])
  .filter((x) => x?.name && x.count > 0)
  .map((x) => ({ name: x.name, image: x.image, type: x.type, count: x.count }));

/** Asked for in this week's trade posts, MIN_TRADES+ only. */
export const askedInTrades = (a) => (a?.topWanted || [])
  .filter((x) => x?.name && x.count >= MIN_TRADES)
  .map((x) => ({ name: x.name, image: x.image, type: x.type, count: x.count }));

/** Hard to find: wanted much more than offered (both shown), MIN_TRADES+ activity. */
export const hardToFind = (a) => (a?.demandSupplyRatios || [])
  .filter((x) => x?.name && (x.total || 0) >= MIN_TRADES && x.demand > x.supply)
  .sort((p, q) => (q.demand - q.supply * 2) - (p.demand - p.supply * 2))
  .map((x) => ({ name: x.name, image: x.image, type: x.type, want: x.demand, offer: x.supply }));

/** Easy to find: most offered in trade posts. */
export const easyToFind = (a) => (a?.topOffered || [])
  .filter((x) => x?.name && x.count >= MIN_TRADES)
  .map((x) => ({ name: x.name, image: x.image, type: x.type, count: x.count }));

/** One pet's market picture for "Check any pet" (Pro). */
export const petMarket = (a, name) => {
  const k = nameKey(name);
  const find = (list) => (list || []).find((x) => nameKey(x?.name) === k);
  const wish = find(a?.topWishlisted);
  const asked = find(a?.topWanted);
  const offered = find(a?.topOffered);
  const traded = find(a?.topTraded);
  return {
    wishlisted: wish?.count || 0,
    asked: asked?.count || 0,
    offered: offered?.count || 0,
    traded: traded?.count || 0,
  };
};

/** Pets worth checking for value changes: the ones players care about. */
export const valueCandidates = (a, limit = 60) => {
  const seen = new Set();
  const out = [];
  const add = (list, n) => (list || []).slice(0, n).forEach((x) => {
    const k = nameKey(x?.name);
    if (!k || seen.has(k)) return;
    seen.add(k);
    out.push(x.name);
  });
  add(a?.topWishlisted, 40);
  add(a?.topWanted, 25);
  add(a?.topTraded, 25);
  add(a?.topOffered, 15);
  return out.slice(0, limit);
};

/** % change between the value on or before `days` ago and the last point. */
export const changeOverDays = (points, days = MONTH_DAYS, today = new Date()) => {
  if (!Array.isArray(points) || points.length < 2) return null;
  const cut = new Date(today.getTime() - days * 86400000).toISOString().slice(0, 10);
  const before = points.filter((p) => p.date <= cut);
  const base = before.length ? before[before.length - 1] : null;
  const now = points[points.length - 1];
  if (!base || !(base.value > 0) || !(now.value > 0) || base === now) return null;
  return { from: base.value, to: now.value, pct: Math.round(((now.value - base.value) / base.value) * 100) };
};

/**
 * 30-day value changes for the candidate pets. `catalog` = the app's Elvebredd
 * rows (they carry today's value). History files are cached a day by
 * valueHistoryHelper; this runs with limited parallelism.
 */
export const loadMonthChanges = async (names, catalog, { concurrency = 6 } = {}) => {
  const byName = new Map((catalog || []).map((i) => [nameKey(i?.name), i]));
  const queue = names.map((n) => byName.get(nameKey(n))).filter(Boolean);
  const results = [];
  const worker = async () => {
    while (queue.length) {
      const item = queue.shift();
      try {
        const { points, status } = await loadItemHistory(item, 'D', { appendCurrent: true });
        if (status !== 'ok') continue;
        const ch = changeOverDays(points);
        if (ch && Math.abs(ch.pct) >= 1) results.push({ name: item.name, image: item.image, type: item.type, ...ch });
      } catch (e) { /* one pet failing must not empty the card */ }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return {
    up: results.filter((r) => r.pct > 0).sort((p, q) => q.pct - p.pct),
    down: results.filter((r) => r.pct < 0).sort((p, q) => p.pct - q.pct),
  };
};
