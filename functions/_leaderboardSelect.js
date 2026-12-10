/**
 * Pure helpers for the Top Rated leaderboard (updateLeaderboardCache.js).
 * No Firebase / Supabase here so a local dry run can require it on its own.
 * The same file lives in adoptme-jan7, mm2values and Blox_Fruit functions/.
 *
 * Inactive filter (owner decision 2026-12-10): a player whose last app
 * activity is older than INACTIVE_DAYS, or who has no activity on record,
 * is left off the board. Nothing is deleted: they come back on the next
 * rebuild after they open the app again.
 */

const INACTIVE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** ms epoch from a number, numeric string, ISO string or Firestore Timestamp; 0 if unknown. */
function toMs(v) {
  if (v == null) return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v?.toMillis === 'function') return v.toMillis();
  if (typeof v === 'string') {
    const n = Number(v);
    if (Number.isFinite(n) && v.trim() !== '') return n;
    const p = Date.parse(v);
    return Number.isFinite(p) ? p : 0;
  }
  return 0;
}

/**
 * Split candidates (best first) into kept / hidden by last activity.
 * lastActiveOf(c) returns the raw activity value for a candidate.
 * If NO candidate has any activity value, the source is missing or broken
 * (wrong database, renamed column) rather than everyone being inactive, so
 * the list is returned unfiltered instead of blanking the board.
 */
function dropInactive(candidates, lastActiveOf, nowMs, days = INACTIVE_DAYS) {
  const cutoff = nowMs - days * DAY_MS;
  const kept = [];
  const hidden = [];
  let withActivity = 0;
  for (const c of candidates) {
    const ms = toMs(lastActiveOf(c));
    if (ms > 0) withActivity++;
    (ms >= cutoff ? kept : hidden).push(c);
  }
  if (withActivity === 0) return { kept: candidates.slice(), hidden: [], filtered: false };
  return { kept, hidden, filtered: true };
}

module.exports = { INACTIVE_DAYS, DAY_MS, toMs, dropInactive };
