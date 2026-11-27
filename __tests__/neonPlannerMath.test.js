import {
  KIND, LAST_STAGE, buildSlots, progressPct, missingPets, goalReady, neonSlotReady, nextStep,
  makeOrTrade, missingValue, setSlotStage, setPetStage, makeNeonInSlot,
  fullNeeds, needsFromStage, rarityId, goalAging, nextAgeHours,
} from '../Code/NeonPlanner/plannerMath';

const neonGoal = (opts) => ({ kind: KIND.NEON, slots: buildSlots(KIND.NEON, opts) });
const megaGoal = (opts) => ({ kind: KIND.MEGA, slots: buildSlots(KIND.MEGA, opts) });

describe('Neon goal', () => {
  test('pre-fills owned pets from My Stuff', () => {
    const g = neonGoal({ regularOwned: 3 });
    expect(g.slots.map((s) => s.have)).toEqual([true, true, true, false]);
    expect(missingPets(g)).toBe(1);
    expect(nextStep(g)).toEqual({ key: 'get_pets', count: 1 });
  });

  test('ready when all 4 are Full Grown, 100%', () => {
    let g = neonGoal({ regularOwned: 4 });
    for (let i = 0; i < 4; i += 1) g = setSlotStage(g, i, LAST_STAGE);
    expect(goalReady(g)).toBe(true);
    expect(progressPct(g)).toBe(100);
    expect(nextStep(g).key).toBe('ready_neon');
  });

  test('"don\'t have it" clears a slot', () => {
    let g = neonGoal({ regularOwned: 4 });
    g = setSlotStage(g, 2, null);
    expect(missingPets(g)).toBe(1);
  });

  test('empty goal is 0%, owned newborns count a little', () => {
    expect(progressPct(neonGoal())).toBe(0);
    expect(progressPct(neonGoal({ regularOwned: 4 }))).toBe(17); // 4 of 24 points
  });
});

describe('Mega goal', () => {
  test('16 pets needed from scratch; owned neons fill slots first', () => {
    expect(missingPets(megaGoal())).toBe(16);
    const g = megaGoal({ neonOwned: 1, regularOwned: 5 });
    expect(g.slots[0].have).toBe(true);
    expect(missingPets(g)).toBe(12 - 5);
  });

  test('a slot of 4 Full Grown pets becomes a Reborn Neon', () => {
    let g = megaGoal({ regularOwned: 4 });
    for (let j = 0; j < 4; j += 1) g = setPetStage(g, 0, j, LAST_STAGE);
    expect(neonSlotReady(g.slots[0])).toBe(true);
    expect(nextStep(g)).toEqual({ key: 'make_neon', count: 1 });
    g = makeNeonInSlot(g, 0);
    expect(g.slots[0]).toEqual({ have: true, stage: 0, pets: null });
  });

  test('ready when 4 Luminous Neons', () => {
    let g = megaGoal({ neonOwned: 4 });
    for (let i = 0; i < 4; i += 1) g = setSlotStage(g, i, LAST_STAGE);
    expect(goalReady(g)).toBe(true);
    expect(progressPct(g)).toBe(100);
    expect(nextStep(g).key).toBe('ready_mega');
  });
});

describe('make or trade', () => {
  test('neon gain and loss', () => {
    expect(makeOrTrade(KIND.NEON, { r: 10, n: 50 })).toEqual({ input: 40, output: 50, delta: 10, pct: 25 });
    expect(makeOrTrade(KIND.NEON, { r: 10, n: 30 }).pct).toBe(-25);
    expect(makeOrTrade(KIND.MEGA, { n: 50, m: 260 }).input).toBe(200);
  });
  test('no values → null', () => {
    expect(makeOrTrade(KIND.NEON, { r: 0, n: 10 })).toBeNull();
  });
  test('missing value', () => {
    expect(missingValue(neonGoal({ regularOwned: 1 }), 12)).toBe(36);
  });
});

describe('official aging numbers (playadopt.me 2025 chart)', () => {
  test('totals to Full Grown', () => {
    expect(['Common', 'Uncommon', 'Rare', 'Ultra-Rare', 'Legendary'].map(fullNeeds)).toEqual([25, 36, 54, 107, 183]);
    expect(rarityId('ULTRA_RARE')).toBe('ultrarare');
    expect(rarityId('mythic')).toBeNull();
  });
  test('needs from a stage; Full Grown needs nothing', () => {
    expect(needsFromStage('legendary', 3)).toBe(48 + 79);
    expect(needsFromStage('legendary', LAST_STAGE)).toBe(0);
  });
  test('neon from 4 newborn legendaries = 732 needs, 25 potions', () => {
    const a = goalAging(neonGoal(), 'legendary');
    expect(a.needs).toBe(732);
    expect(a.potions).toBe(25);
    expect(a.penHoursOffline).toBeCloseTo(732 / 8); // 4 pets in the pen at 2/h each
  });
  test('mega from scratch = 20 cycles', () => {
    expect(goalAging(megaGoal(), 'common').needs).toBe(20 * 25);
  });
  test('next age timer uses the quickest growing pet (offline 2/h)', () => {
    let g = neonGoal({ regularOwned: 2 });
    g = setSlotStage(g, 0, 4); // Post-Teen: 79 needs for a legendary
    g = setSlotStage(g, 1, 0); // Newborn: 10 needs
    expect(nextAgeHours(g, 'legendary')).toBe(5);
    expect(nextAgeHours(neonGoal(), 'legendary')).toBeNull();
  });
  test('unknown rarity → no estimate', () => {
    expect(goalAging(neonGoal(), 'mythic')).toBeNull();
  });
});

describe('fly/ride carries over from one pet', () => {
  test('input = 1 potion pet + 3 plain pets', () => {
    expect(makeOrTrade(KIND.NEON, { r: 30, rPlain: 10, n: 70 })).toEqual({ input: 60, output: 70, delta: 10, pct: 17 });
    expect(makeOrTrade(KIND.MEGA, { n: 100, nPlain: 50, m: 300 }).input).toBe(250);
  });
});
