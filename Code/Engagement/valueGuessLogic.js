/**
 * valueGuessLogic.js — rules for Value Guess, the daily mystery pet
 * (2026-11-27, owner-approved daily-games plan). Pure: no React, no storage,
 * so __tests__/valueGuessLogic.test.js covers every rule.
 *
 * One mystery a day, the SAME for everyone: the pool is every pet in the
 * Elvebredd catalogue (localState.data) worth at least MIN_VALUE, sorted by
 * name, and the UTC day number picks one through a hash. The catalogue
 * changes rarely, so everyone on the same data sees the same pet.
 *
 * Clues use fields the catalogue really has (checked against
 * adoptme.b-cdn.net/data.json, 809 pets): rarity, the Elvebredd group
 * (`categoryd`: Randoms, Default legs, Exotic, 2019 …), the regular value
 * (`rvalue`) and the neon value (`nvalue`). There is no egg or year field.
 */

// Plain code-point order on lower-cased names. localeCompare goes through
// Intl on Android Hermes and took seconds for a few thousand items, freezing
// the screen (2026-11-28). The order only has to be stable, not linguistic.
const byText = (a, b) => {
  const x = String(a).toLowerCase();
  const y = String(b).toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
};

export const MIN_VALUE = 1;          // skip near-zero pets nobody knows
export const MAX_TRIES = 6;
export const PRO_EXTRA_TRIES = 1;    // Pro: one free extra try a day
export const AD_EXTRA_TRIES = 2;     // "+2 tries" rewarded video, once a day
export const CLOSE_RATIO = 0.25;     // value within 25 % = yellow
export const START_DAY = 20785;      // UTC day of 2026-11-28 = puzzle #1
const DAY_MS = 24 * 60 * 60 * 1000;

const RARITY_ORDER = ['common', 'uncommon', 'rare', 'ultra rare', 'legendary'];

export const dayNumber = (ms) => Math.floor(Number(ms) / DAY_MS);
export const puzzleNumber = (day) => Math.max(1, day - START_DAY + 1);

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Pets that can be the mystery, in a stable order. */
export const buildPool = (records) => (Array.isArray(records) ? records : [])
  .filter((r) => r && r.type === 'pets' && r.name && num(r.rvalue) >= MIN_VALUE)
  .sort((a, b) => byText(a.name, b.name));

/** Every pet with a value, for the guess picker (A–Z). */
export const buildChoices = (records) => (Array.isArray(records) ? records : [])
  .filter((r) => r && r.type === 'pets' && r.name && num(r.rvalue) > 0)
  .sort((a, b) => byText(a.name, b.name));

// Small integer hash (xmur3-style) so neighbouring days land far apart.
const hashDay = (day) => {
  /* eslint-disable no-bitwise */
  let h = 1779033703 ^ String(day).length;
  const s = `value-guess-${day}`;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^= h >>> 16) >>> 0;
  /* eslint-enable no-bitwise */
};

/** Today's mystery pet (null when the catalogue has not loaded). */
export const pickMystery = (pool, day) => (pool && pool.length ? pool[hashDay(day) % pool.length] : null);

const rarityRank = (r) => RARITY_ORDER.indexOf(String(r || '').toLowerCase().trim());

/** The group label; the catalogue writes "None" for pets without one. */
export const groupOf = (rec) => {
  const g = String(rec?.categoryd || '').trim();
  return g && g.toLowerCase() !== 'none' ? g : '';
};

const valueCell = (guess, answer) => {
  const g = num(guess);
  const a = num(answer);
  if (g === a) return { state: 'ok', arrow: '' };
  const close = a > 0 ? Math.abs(g - a) / a <= CLOSE_RATIO : false;
  return { state: close ? 'close' : 'no', arrow: a > g ? 'up' : 'down' };
};

/**
 * Clue cells for one guess. state: ok (green) | close (yellow) | no (red);
 * arrow 'up' = the mystery is higher, 'down' = lower.
 */
export const compareGuess = (guess, answer) => {
  const gr = rarityRank(guess?.rarity);
  const ar = rarityRank(answer?.rarity);
  let rarity;
  if (gr === ar) rarity = { state: 'ok', arrow: '' };
  else rarity = { state: Math.abs(gr - ar) === 1 ? 'close' : 'no', arrow: ar > gr ? 'up' : 'down' };
  const group = { state: groupOf(guess) === groupOf(answer) ? 'ok' : 'no', arrow: '' };
  return {
    solved: !!guess && !!answer && guess.name === answer.name,
    rarity,
    group,
    value: valueCell(guess?.rvalue, answer?.rvalue),
    neon: valueCell(guess?.nvalue, answer?.nvalue),
  };
};

const SQUARE = { ok: '🟩', close: '🟨', no: '🟥' };
/** One emoji row per guess, never the answer. */
export const emojiRow = (cmp) => [cmp.rarity, cmp.group, cmp.value, cmp.neon].map((c) => SQUARE[c.state]).join('');

export const triesAllowed = ({ isPro = false, adExtra = false } = {}) =>
  MAX_TRIES + (isPro ? PRO_EXTRA_TRIES : 0) + (adExtra ? AD_EXTRA_TRIES : 0);

/** XP for a finished puzzle: solving early pays more; trying still pays a little. */
export const xpFor = (won, tries) => (won ? 20 + 5 * Math.max(0, MAX_TRIES - tries) : 5);
export const CHEST_EVERY = 7;
export const CHEST_XP = 50;

/**
 * Streak state: { streak, best, lastSolvedDay, savedDay }.
 * status: 'active' (solved yesterday or today), 'missed' (a gap of exactly one
 * day — can be saved once with a video), 'none'.
 */
export const streakStatus = (s, day) => {
  const last = num(s?.lastSolvedDay);
  if (!s || !num(s.streak)) return 'none';
  if (last >= day - 1) return 'active';
  if (last === day - 2 && num(s.savedDay) !== day) return 'missed';
  return 'none';
};

/** The streak shown to the player today (0 once it has lapsed). */
export const currentStreak = (s, day) => {
  const st = streakStatus(s, day);
  return st === 'none' ? 0 : num(s.streak);
};

/** After a video on a missed day: yesterday counts as solved. */
export const saveStreak = (s, day) => ({ ...s, lastSolvedDay: day - 1, savedDay: day });

/** After today's puzzle ends. Failing resets the streak. */
export const finishStreak = (s, day, won) => {
  const prev = s || { streak: 0, best: 0, lastSolvedDay: 0, savedDay: 0 };
  if (!won) return { ...prev, streak: 0, lastSolvedDay: num(prev.lastSolvedDay) };
  if (num(prev.lastSolvedDay) === day) return prev; // already counted today
  const streak = num(prev.lastSolvedDay) === day - 1 ? num(prev.streak) + 1 : 1;
  return { ...prev, streak, best: Math.max(num(prev.best), streak), lastSolvedDay: day };
};

export const hitsChest = (streak) => streak > 0 && streak % CHEST_EVERY === 0;

/** Short number for clue cells: 310, 12.5, 1.25. */
export const shortValue = (v) => {
  const n = num(v);
  if (n >= 100) return String(Math.round(n));
  if (n >= 10) return String(Math.round(n * 10) / 10);
  return String(Math.round(n * 100) / 100);
};

/** Text for Share: number, tries, streak and the grid — no answer. */
export const shareText = ({ puzzle, won, tries, allowed, streak, rows }) =>
  `Value Guess #${puzzle} ${won ? tries : 'X'}/${allowed}${streak > 0 ? ` 🔥${streak}` : ''}\n${rows.join('\n')}`;
