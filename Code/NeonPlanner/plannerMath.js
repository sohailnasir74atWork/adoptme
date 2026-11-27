/**
 * plannerMath.js — Neon & Mega Planner rules (pure, no React, no storage).
 *
 * Replaced the Pet Tracker on 2026-11-27. Players told us (tracker_feedback)
 * that nobody counts tasks; what they want is to MAKE a Neon or a Mega. So a
 * goal is tracked per pet by age stage (one tap), never by task counts.
 *
 * Game rules used here (Adopt Me):
 *   - A Neon is made from 4 Full Grown pets of the same kind (Neon Cave).
 *   - A Mega Neon is made from 4 Luminous (fully grown) Neons of that kind,
 *     so 16 pets in total.
 *   - Regular ages: Newborn → Junior → Pre-Teen → Teen → Post-Teen → Full Grown.
 *   - Neon ages:    Reborn → Twinkle → Sparkle → Flare → Sunshine → Luminous.
 *
 * Shapes:
 *   neon goal: slots = 4 × { have, stage }            (regular stages)
 *   mega goal: slots = 4 × { have, stage, pets }      (have = owns this Neon,
 *              stage = its neon age; when !have, pets = 4 × { have, stage }
 *              regular pets being grown into this Neon)
 */

export const KIND = { NEON: 'neon', MEGA: 'mega' };
export const SLOTS = 4;
export const STAGES = {
  regular: ['newborn', 'junior', 'preteen', 'teen', 'postteen', 'fullgrown'],
  neon: ['reborn', 'twinkle', 'sparkle', 'flare', 'sunshine', 'luminous'],
};
export const LAST_STAGE = 5;

// ── Official aging numbers ────────────────────────────────────────────────
// Needs to finish each age (Newborn, Junior, Pre-Teen, Teen, Post-Teen), from
// Adopt Me's own chart in the Pet Pen notes (playadopt.me, 2025-09-12):
// totals 25 / 36 / 54 / 107 / 183. Neon ages (Reborn → Luminous) take the same
// Needs as the matching regular ages. One Age-Up Potion = 30 Needs. Pet Pens
// age up to 4 pets: 8 Needs/hour online, 2 offline, and stop after one full age.
// If Adopt Me changes aging, update only this block.
export const NEEDS = {
  common: [2, 3, 4, 6, 10],
  uncommon: [3, 5, 7, 9, 12],
  rare: [5, 7, 9, 13, 20],
  ultrarare: [7, 10, 17, 27, 46],
  legendary: [10, 17, 29, 48, 79],
};
export const POTION_NEEDS = 30;
export const PEN = { petsMax: 4, onlinePerHour: 8, offlinePerHour: 2 };

/** 'Ultra-Rare' / 'ultra rare' / 'ULTRA_RARE' → 'ultrarare'; unknown → null. */
export const rarityId = (rarity) => {
  const k = String(rarity || '').toLowerCase().replace(/[^a-z]/g, '');
  return NEEDS[k] ? k : null;
};
const table = (r) => NEEDS[rarityId(r)] || null;
/** Needs left for one pet (or Neon) that is at the START of `stage`. */
export const needsFromStage = (rarity, stage) => {
  const t = table(rarity);
  if (!t) return 0;
  return t.slice(Math.max(0, Math.min(LAST_STAGE, Number(stage) || 0))).reduce((a, b) => a + b, 0);
};
export const fullNeeds = (rarity) => needsFromStage(rarity, 0);

const emptyPet = () => ({ have: false, stage: 0 });
const clampStage = (n) => Math.max(0, Math.min(LAST_STAGE, Number(n) || 0));

/** Fresh slots for a goal; `regularOwned` / `neonOwned` pre-fill from My Stuff. */
export const buildSlots = (kind, { regularOwned = 0, neonOwned = 0 } = {}) => {
  if (kind === KIND.NEON) {
    return Array.from({ length: SLOTS }, (_, i) => ({ have: i < regularOwned, stage: 0 }));
  }
  let pool = Math.max(0, regularOwned);
  return Array.from({ length: SLOTS }, (_, i) => {
    if (i < neonOwned) return { have: true, stage: 0, pets: null };
    const pets = Array.from({ length: SLOTS }, () => {
      const p = { have: pool > 0, stage: 0 };
      if (pool > 0) pool -= 1;
      return p;
    });
    return { have: false, stage: 0, pets };
  });
};

const petPoints = (p) => (p?.have ? clampStage(p.stage) + 1 : 0); // 0..6

/** 0..100 — how far the goal is. */
export const progressPct = (goal) => {
  const slots = goal?.slots || [];
  if (goal?.kind === KIND.MEGA) {
    // Each Neon slot: up to 24 points for growing its 4 pets, then 6 for its neon ages.
    const max = SLOTS * 30;
    const got = slots.reduce((s, sl) => {
      if (sl.have) return s + 24 + petPoints({ have: true, stage: sl.stage });
      return s + (sl.pets || []).reduce((a, p) => a + petPoints(p), 0);
    }, 0);
    return Math.round((got / max) * 100);
  }
  const got = slots.reduce((s, p) => s + petPoints(p), 0);
  return Math.round((got / (SLOTS * 6)) * 100);
};

/** Regular pets the player still has to get (trade for or hatch). */
export const missingPets = (goal) => {
  const slots = goal?.slots || [];
  if (goal?.kind === KIND.MEGA) {
    return slots.reduce((n, sl) => (sl.have ? n : n + (sl.pets || []).filter((p) => !p.have).length), 0);
  }
  return slots.filter((p) => !p.have).length;
};

/** Pets (or neons) owned but not yet fully grown. */
export const growingCount = (goal) => {
  const slots = goal?.slots || [];
  if (goal?.kind === KIND.MEGA) {
    return slots.reduce((n, sl) => {
      if (sl.have) return n + (sl.stage < LAST_STAGE ? 1 : 0);
      return n + (sl.pets || []).filter((p) => p.have && p.stage < LAST_STAGE).length;
    }, 0);
  }
  return slots.filter((p) => p.have && p.stage < LAST_STAGE).length;
};

/** A Mega slot whose 4 pets are all Full Grown can be turned into a Neon. */
export const neonSlotReady = (slot) =>
  !slot?.have && Array.isArray(slot?.pets) && slot.pets.length === SLOTS
  && slot.pets.every((p) => p.have && p.stage === LAST_STAGE);

/** Everything is in place to make the Neon (4 Full Grown) or the Mega (4 Luminous). */
export const goalReady = (goal) =>
  (goal?.slots || []).length === SLOTS && goal.slots.every((s) => s.have && s.stage === LAST_STAGE);

/** What the next step is, as a key + count for the UI to phrase. */
export const nextStep = (goal) => {
  if (goal?.doneAt) return { key: 'done' };
  if (goalReady(goal)) return { key: goal.kind === KIND.MEGA ? 'ready_mega' : 'ready_neon' };
  if (goal?.kind === KIND.MEGA) {
    const buildable = (goal.slots || []).filter(neonSlotReady).length;
    if (buildable > 0) return { key: 'make_neon', count: buildable };
  }
  const missing = missingPets(goal);
  if (missing > 0) return { key: 'get_pets', count: missing };
  return { key: 'grow', count: growingCount(goal) };
};

/**
 * Make or trade? Values come from the active value source: r / n / m = regular,
 * Neon, Mega WITH the goal's Fly/Ride; rPlain / nPlain = without potions.
 * A Fly or Ride potion on ONE of the 4 carries over to the Neon / Mega, so the
 * input is 1 potion pet + 3 plain ones. Returns null when a value is missing.
 */
export const makeOrTrade = (kind, { r = 0, n = 0, m = 0, rPlain, nPlain } = {}) => {
  const one = kind === KIND.MEGA ? n : r;
  const plain = (kind === KIND.MEGA ? nPlain : rPlain) ?? one;
  const input = one + plain * (SLOTS - 1);
  const output = kind === KIND.MEGA ? m : n;
  if (!(one > 0) || !(plain > 0) || !(output > 0)) return null;
  const delta = output - input;
  return { input, output, delta, pct: Math.round((delta / input) * 100) };
};

/** The value of the pets still missing (to trade for), regular value each. */
export const missingValue = (goal, r = 0) => missingPets(goal) * (r > 0 ? r : 0);

/**
 * Aging still to do for the whole goal, in Needs. Pets not owned yet are
 * counted as Newborns. A Mega slot not owned yet also counts its Neon ages.
 * `items` = pets or Neons still to age (for the pet pen time).
 */
export const goalAging = (goal, rarity) => {
  if (!table(rarity)) return null;
  const full = fullNeeds(rarity);
  let needs = 0;
  let items = 0;
  const add = (have, stage) => {
    const left = have ? needsFromStage(rarity, stage) : full;
    if (left > 0) { needs += left; items += 1; }
  };
  for (const sl of goal?.slots || []) {
    if (goal.kind === KIND.MEGA) {
      if (sl.have) add(true, sl.stage);
      else { (sl.pets || []).forEach((p) => add(p.have, p.stage)); needs += full; }
    } else add(sl.have, sl.stage);
  }
  const potions = Math.ceil(needs / POTION_NEEDS);
  const lanes = Math.max(1, Math.min(PEN.petsMax, items));
  return {
    needs,
    potions,
    penHoursOffline: needs / (PEN.offlinePerHour * lanes),
    penHoursOnline: needs / (PEN.onlinePerHour * lanes),
  };
};

/**
 * Hours (offline pet pen rate) until the next owned pet or Neon finishes its
 * current age — the pen stops there, so that is when to go back. null when
 * nothing owned is still growing.
 */
export const nextAgeHours = (goal, rarity) => {
  const t = table(rarity);
  if (!t) return null;
  const ages = [];
  for (const sl of goal?.slots || []) {
    if (goal.kind === KIND.MEGA && !sl.have) (sl.pets || []).forEach((p) => p.have && p.stage < LAST_STAGE && ages.push(p.stage));
    else if (sl.have && sl.stage < LAST_STAGE) ages.push(sl.stage);
  }
  if (!ages.length) return null;
  return Math.min(...ages.map((st) => t[st])) / PEN.offlinePerHour;
};

// ── Pure updates (return a new goal) ──────────────────────────────────────

const withSlots = (goal, slots) => ({ ...goal, slots, updatedAt: Date.now() });

/** Set a slot (neon goal) or a slot's Neon (mega goal): `stage` null = "don't have it". */
export const setSlotStage = (goal, i, stage) => withSlots(goal, goal.slots.map((s, k) => {
  if (k !== i) return s;
  if (stage == null) {
    return goal.kind === KIND.MEGA
      ? { have: false, stage: 0, pets: s.pets || Array.from({ length: SLOTS }, emptyPet) }
      : { have: false, stage: 0 };
  }
  return goal.kind === KIND.MEGA ? { have: true, stage: clampStage(stage), pets: null } : { have: true, stage: clampStage(stage) };
}));

/** Mega goal: set pet j of Neon slot i. */
export const setPetStage = (goal, i, j, stage) => withSlots(goal, goal.slots.map((s, k) => {
  if (k !== i || s.have) return s;
  const pets = (s.pets || Array.from({ length: SLOTS }, emptyPet)).map((p, q) => {
    if (q !== j) return p;
    return stage == null ? emptyPet() : { have: true, stage: clampStage(stage) };
  });
  return { ...s, pets };
}));

/** Mega goal: the 4 pets of slot i went into the Neon Cave → a Reborn Neon. */
export const makeNeonInSlot = (goal, i) => (neonSlotReady(goal.slots[i])
  ? withSlots(goal, goal.slots.map((s, k) => (k === i ? { have: true, stage: 0, pets: null } : s)))
  : goal);
