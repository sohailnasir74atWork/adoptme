// tradeActivity.js — "This week in trade ads" for one item (2026-11-29, ported from MM2;
// features LOG "Trade activity per item").
//
// Reads ONE Firestore document, trade_activity/current, written once a day by
// functions/tradeActivity.js (players offering / wanting each item, this week
// and last). Read lazily — only when an item sheet opens — and kept on the
// device for 3 days (MMKV), so a player costs at most 1 read every 3 days.
//
// itemKey() MUST match functions/tradeActivity.js itemKey(): lowercase,
// collapsed spaces, `${type}|${name}`. __tests__/tradeActivity.test.js pins it.
import { getFirestore, doc, getDoc } from '@react-native-firebase/firestore';

let storage = null;
try {
  const { createMMKV } = require('react-native-mmkv');
  storage = createMMKV();
} catch (_) {}

const CACHE_KEY = 'tradeActivity.v1';
const CACHE_MS = 3 * 24 * 60 * 60 * 1000; // 3 days — owner 2026-11-29: keep cost low (was 24 h)
// Below this many players (offering + wanting) the block stays hidden: a
// "1 player wants it" line is noise, not information.
export const MIN_PLAYERS = 3;

const norm = (v) => String(v == null ? '' : v).toLowerCase().replace(/\s+/g, ' ').trim();

const SKIP_NAMES = new Set(['add', 'adds', 'overpay', 'o/p', 'op', 'offers', 'offer']);

export const itemKey = (type, name) => {
  const n = norm(name);
  if (!n || SKIP_NAMES.has(n)) return null;
  return `${norm(type)}|${n}`;
};

let memory = null; // { at, data }
let inFlight = null;

const readCache = () => {
  if (memory) return memory;
  try {
    const raw = storage?.getString(CACHE_KEY);
    if (raw) memory = JSON.parse(raw);
  } catch (_) { memory = null; }
  return memory;
};

const isUsable = (d) => d && typeof d === 'object' && d.items && typeof d.items === 'object';

/**
 * The whole activity document, from memory, the device cache, or Firestore.
 * Never throws: on any failure it returns the last cached copy, or null.
 */
export const loadTradeActivity = async () => {
  const cached = readCache();
  if (cached && isUsable(cached.data) && Date.now() - cached.at < CACHE_MS) return cached.data;
  if (inFlight) return inFlight;

  inFlight = (async () => {
    try {
      const snap = await getDoc(doc(getFirestore(), 'trade_activity', 'current'));
      const data = snap.exists() ? snap.data() : null;
      if (isUsable(data)) {
        const slim = {
          items: data.items,
          updatedAtMs: Number(data.updatedAtMs) || null,
          windowDays: Number(data.windowDays) || 7,
        };
        memory = { at: Date.now(), data: slim };
        try { storage?.set(CACHE_KEY, JSON.stringify(memory)); } catch (_) {}
        return slim;
      }
    } catch (_) { /* offline or not deployed yet: fall through */ }
    return cached && isUsable(cached.data) ? cached.data : null;
  })();

  try { return await inFlight; } finally { inFlight = null; }
};

const num = (x) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Math.round(Number(x)) : 0);

/**
 * What the item sheet shows, or null to show nothing.
 * @returns {null | {
 *   offered:number, wanted:number,
 *   lean:'wanted'|'offered'|'even',      // which side is bigger, by 1.5x and 5+ players
 *   trendPct:number|null,                // players vs last week, null if too few to say
 * }}
 */
export const describeActivity = (data, type, name) => {
  const key = itemKey(type, name);
  const row = key && data?.items ? data.items[key] : null;
  if (!Array.isArray(row)) return null;
  const [offered, wanted, prevOffered, prevWanted] = row.map(num);
  const now = offered + wanted;
  if (now < MIN_PLAYERS) return null;

  let lean = 'even';
  if (wanted >= 5 && wanted >= offered * 1.5) lean = 'wanted';
  else if (offered >= 5 && offered >= wanted * 1.5) lean = 'offered';

  const prev = prevOffered + prevWanted;
  let trendPct = null;
  if (prev >= 5) {
    const pct = Math.round(((now - prev) / prev) * 100);
    if (Math.abs(pct) >= 15) trendPct = Math.max(-99, Math.min(999, pct));
  }
  return { offered, wanted, lean, trendPct };
};

// Tests only.
export const __resetTradeActivityCache = () => { memory = null; inFlight = null; };
