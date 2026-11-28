/**
 * petCatalog.js — the parsed pet catalogue, shared by the Game Hub games
 * (2026-11-28).
 *
 * `localState.data` is the whole values feed as one JSON string (~1.3 MB).
 * Ice Breaker, Memory Match, Word Scramble and Value Guess each parsed it on
 * their own, and all four stay mounted inside the Game Hub, so opening the hub
 * parsed it four times on the JS thread before the screen could show.
 * This parses it once per feed string and hands every game the same array.
 */

let cachedRaw = null;
let cachedRecords = [];

/** Every record of the feed as an array; [] when there is no feed or it does not parse. */
export function petRecords(raw) {
  if (!raw) return [];
  if (raw === cachedRaw) return cachedRecords;
  let records = [];
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    records = parsed && typeof parsed === 'object' ? Object.values(parsed) : [];
  } catch (_) {
    records = [];
  }
  cachedRaw = raw;
  cachedRecords = records;
  return records;
}
