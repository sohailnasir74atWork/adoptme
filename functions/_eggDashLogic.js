/**
 * _eggDashLogic.js — Egg Dash rules, no I/O (2026-11-27).
 * Pure, so functions/test/eggDash.test.js covers it without the emulators;
 * _eggDashCore.js does the reads and writes, eggDash.js wires the endpoints.
 *
 * The game (Code/EggDash/game/eggdash.html) runs on the phone, so the server
 * never trusts what the phone says it found. It trusts only this:
 *   - every run needs a ticket (eggDashStart) that carries a random seed;
 *   - the rarity of the egg with spawn number i is eggRarity(seed, i), the
 *     same function the game uses to lay its eggs, so the phone can only
 *     report WHICH spawn numbers it carried home, never what they were;
 *   - a run lasts at least MIN_RUN_MS, pays once, and is capped (MAX_BANKED
 *     eggs home, MAX_DROPPED dropped, spawn numbers < MAX_SPAWNS);
 *   - runs per UTC day: FREE_RUNS (Pro PRO_RUNS) + up to AD_RUNS_MAX videos;
 *   - stars come only from the pen (rates below, capped at PEN_CAP_HOURS of
 *     earnings) and from the daily Big Egg.
 * The game's copy of eggRarity / PETS / GUARDIANS must match this file — the
 * app's jest test (__tests__/eggDash.test.js) compares them.
 */

const HOUR = 3600e3;
const RUN_SECS = 45;
const MIN_RUN_MS = 38 * 1000;          // 45 s round, a little slack for timers
const MAX_RUN_MS = 10 * 60 * 1000;     // pauses (background) included
const FREE_RUNS = 2;
const PRO_RUNS = 3;                    // Pro: no ads + 1 extra run
const AD_RUNS_MAX = 2;                 // "+1 run" videos per day
const DOUBLES_PER_DAY = 1;             // "Collect 2×" per day
const RESCUE_WINDOW_MS = 15 * 60 * 1000;
const MAX_SPAWNS = 40;                 // the game lays at most 40 eggs a run (one every ~1.4 s)
const MAX_BANKED = 24;                 // the game stops laying eggs at 24 home
const MAX_DROPPED = 6;
const PEN_SLOTS = 6;
const PEN_CAP_HOURS = 24;              // the pen stops filling after a day away
const BIG_EGG_GOAL = 5000;             // eggs from everyone, per UTC day
const BIG_EGG_STARS = 3;

const RARITIES = ['common', 'uncommon', 'rare', 'legendary'];
const RARITY_RANK = { common: 0, uncommon: 1, rare: 2, legendary: 3 };
// Milli-stars per hour each pet earns in the pen.
const RATE = { common: 10, uncommon: 20, rare: 40, legendary: 80 };

// Our own pets (not game characters). The game draws them from the emoji.
const PETS = [
  { id: 'chick', r: 'common', e: '🐥' },
  { id: 'bunny', r: 'common', e: '🐰' },
  { id: 'puppy', r: 'common', e: '🐶' },
  { id: 'kitten', r: 'common', e: '🐱' },
  { id: 'fox', r: 'uncommon', e: '🦊' },
  { id: 'panda', r: 'uncommon', e: '🐼' },
  { id: 'penguin', r: 'uncommon', e: '🐧' },
  { id: 'hedgehog', r: 'rare', e: '🦔' },
  { id: 'koala', r: 'rare', e: '🐨' },
  { id: 'flamingo', r: 'rare', e: '🦩' },
  { id: 'unicorn', r: 'legendary', e: '🦄' },
  { id: 'dragon', r: 'legendary', e: '🐲' },
];
const PET_IDS = PETS.map((p) => p.id);
const petById = (id) => PETS.find((p) => p.id === id) || null;

// The daily guardian, by UTC day number (see guardianFor).
const GUARDIANS = ['cloud', 'bee', 'owl', 'crab', 'wolf'];

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayNumber = (ms) => Math.floor(ms / (24 * HOUR));
const guardianFor = (ms) => GUARDIANS[dayNumber(ms) % GUARDIANS.length];

/** 32-bit mix of (seed, i). Copied byte for byte in the game. */
function eggHash(seed, i) {
  let h = ((seed >>> 0) ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/** Rarity of egg number i in a run with this seed: 60 / 28 / 10 / 2 %. */
function eggRarity(seed, i) {
  const r = eggHash(seed, i) % 100;
  if (r < 2) return 'legendary';
  if (r < 12) return 'rare';
  if (r < 40) return 'uncommon';
  return 'common';
}

const newSeed = (rand = Math.random) => 1 + Math.floor(rand() * 0x7ffffffe);
const newTicket = (rand = Math.random) => Array.from({ length: 16 }, () => 'abcdefghijkmnpqrstuvwxyz23456789'[Math.floor(rand() * 32)]).join('');

/** Hatch one egg of this rarity into a pet id. */
function hatch(rarity, rand = Math.random) {
  const pool = PETS.filter((p) => p.r === rarity);
  return pool[Math.min(pool.length - 1, Math.floor(rand() * pool.length))].id;
}

/** Today's counters, reset when the UTC day changed. */
const today = (d, now) => (d && d.day === isoDay(now)
  ? { day: d.day, runs: Number(d.runs) || 0, ads: Number(d.ads) || 0, doubles: Number(d.doubles) || 0, eggs: Number(d.eggs) || 0, best: Number(d.best) || 0 }
  : { day: isoDay(now), runs: 0, ads: 0, doubles: 0, eggs: 0, best: 0 });

const baseRuns = (isPro) => (isPro ? PRO_RUNS : FREE_RUNS);
const runsMax = (t, isPro) => baseRuns(isPro) + Math.min(AD_RUNS_MAX, t.ads);
const runsLeft = (t, isPro) => Math.max(0, runsMax(t, isPro) - t.runs);

/** A clean list of spawn numbers, or null when the list is not acceptable. */
function cleanIndexes(list, max) {
  if (list == null) return [];
  if (!Array.isArray(list) || list.length > max) return null;
  const seen = new Set();
  for (const v of list) {
    if (!Number.isInteger(v) || v < 0 || v >= MAX_SPAWNS || seen.has(v)) return null;
    seen.add(v);
  }
  return [...seen];
}

/** Why a finished run cannot pay, or null. */
function runProblem(round, ticket, now) {
  if (!round || typeof round !== 'object' || !ticket || round.id !== ticket) return 'no_round';
  const age = now - Number(round.at);
  if (!(age >= MIN_RUN_MS)) return 'too_fast';
  if (age > MAX_RUN_MS) return 'expired';
  return null;
}

/** The pen as stored, cleaned: { pets:[{p, r, at}], bank (milli-stars), at }. */
function cleanPen(pen, now) {
  const p = pen && typeof pen === 'object' ? pen : {};
  const pets = (Array.isArray(p.pets) ? p.pets : [])
    .filter((x) => x && petById(x.p))
    .map((x) => ({ p: x.p, r: petById(x.p).r, at: Number(x.at) || 0 }))
    .slice(0, PEN_SLOTS);
  return { pets, bank: Math.max(0, Number(p.bank) || 0), at: Number(p.at) || now };
}

const penRate = (pets) => pets.reduce((s, x) => s + (RATE[x.r] || 0), 0);
const penCap = (pets) => penRate(pets) * PEN_CAP_HOURS;

/** Add what the pen earned since pen.at (capped), and move pen.at to now. */
function settlePen(pen, now) {
  const rate = penRate(pen.pets);
  const elapsed = Math.max(0, now - pen.at);
  const cap = penCap(pen.pets);
  // Never takes away: a bank already over the cap (the pen changed) stays as it is.
  const bank = pen.bank >= cap ? pen.bank : Math.min(cap, pen.bank + (rate * elapsed) / HOUR);
  return { ...pen, bank: Math.round(bank * 1000) / 1000, at: now };
}

/** Put new pets in the pen; it keeps the PEN_SLOTS best (rarer first, newer first). */
function addToPen(pen, newPets, now) {
  const all = [...pen.pets, ...newPets.map((p, k) => ({ p, r: petById(p).r, at: now + k, fresh: true }))];
  all.sort((a, b) => (RARITY_RANK[b.r] - RARITY_RANK[a.r]) || (b.at - a.at));
  const kept = all.slice(0, PEN_SLOTS);
  const keptFresh = new Set(kept.filter((x) => x.fresh).map((x) => x.at));
  return {
    pen: { ...pen, pets: kept.map(({ p, r, at }) => ({ p, r, at })) },
    kept: newPets.map((_, k) => keptFresh.has(now + k)),
  };
}

/** Stars a collect pays: whole stars in the bank, ×2 for a double. */
function collectAmount(pen, double) {
  const whole = Math.floor(pen.bank / 1000);
  return { whole, stars: double ? whole * 2 : whole, bank: Math.round((pen.bank - whole * 1000) * 1000) / 1000 };
}

/** Keep only the Big Egg help records for today and yesterday. */
function trimHelp(help, now) {
  const keep = new Set([isoDay(now), isoDay(now - 24 * HOUR)]);
  const out = {};
  for (const [day, v] of Object.entries(help && typeof help === 'object' ? help : {})) {
    if (keep.has(day) && v && typeof v === 'object') out[day] = { n: Number(v.n) || 0, claimed: v.claimed === true };
  }
  return out;
}

const bigEggView = (eggs, myEggs, rewarded) => {
  const n = Math.max(0, Number(eggs) || 0);
  return { eggs: n, goal: BIG_EGG_GOAL, pct: Math.min(100, Math.floor((n * 100) / BIG_EGG_GOAL)), hatched: n >= BIG_EGG_GOAL, mine: myEggs || 0, stars: BIG_EGG_STARS, rewarded: !!rewarded };
};

/** What the game shows: built from the stored player record. */
function stateView(d, now, isPro, bigEggs) {
  const t = today(d.today, now);
  const pen = cleanPen(d.pen, now);
  const help = trimHelp(d.help, now);
  const mine = help[isoDay(now)] ? help[isoDay(now)].n : 0;
  return {
    day: t.day,
    guardian: guardianFor(now),
    runsLeft: runsLeft(t, isPro),
    runsUsed: t.runs,
    runsMax: runsMax(t, isPro),
    adRunsLeft: isPro ? 0 : Math.max(0, AD_RUNS_MAX - t.ads),
    proRunsLeft: isPro ? Math.max(0, AD_RUNS_MAX - t.ads) : 0,
    doublesLeft: Math.max(0, DOUBLES_PER_DAY - t.doubles),
    pen: { pets: pen.pets.map(({ p, r }) => ({ p, r })), bank: Math.floor(pen.bank), rate: penRate(pen.pets), cap: penCap(pen.pets), at: pen.at, slots: PEN_SLOTS },
    dex: (Array.isArray(d.dex) ? d.dex : []).filter((id) => PET_IDS.includes(id)),
    totalEggs: Number(d.totalEggs) || 0,
    bestToday: t.best,
    eggsToday: t.eggs,
    bigEgg: bigEggView(bigEggs, mine, false),
    serverNow: now,
  };
}

module.exports = {
  HOUR, RUN_SECS, MIN_RUN_MS, MAX_RUN_MS, FREE_RUNS, PRO_RUNS, AD_RUNS_MAX, DOUBLES_PER_DAY,
  RESCUE_WINDOW_MS, MAX_SPAWNS, MAX_BANKED, MAX_DROPPED, PEN_SLOTS, PEN_CAP_HOURS,
  BIG_EGG_GOAL, BIG_EGG_STARS, RARITIES, RARITY_RANK, RATE, PETS, PET_IDS, GUARDIANS,
  petById, isoDay, dayNumber, guardianFor, eggHash, eggRarity, newSeed, newTicket, hatch, today,
  baseRuns, runsMax, runsLeft, cleanIndexes, runProblem, cleanPen, penRate, penCap, settlePen,
  addToPen, collectAmount, trimHelp, bigEggView, stateView,
};
