import {
  buildPool, buildChoices, pickMystery, compareGuess, emojiRow, dayNumber, puzzleNumber, START_DAY,
  streakStatus, finishStreak, saveStreak, currentStreak, xpFor, triesAllowed, hitsChest, shortValue, shareText, groupOf,
} from '../Code/Engagement/valueGuessLogic';

const pet = (name, rvalue, rarity = 'legendary', categoryd = 'Randoms', nvalue = rvalue * 3) =>
  ({ name, type: 'pets', rvalue, nvalue, rarity, categoryd });

const DATA = [
  pet('Shadow Dragon', 310, 'legendary', '2019'),
  pet('Frost Dragon', 240, 'legendary', '2019'),
  pet('Hedgehog', 130, 'ultra rare', 'Classy'),
  pet('Dog', 0.04, 'common', 'None'),
  { name: 'Lure', type: 'toys', rvalue: 50 },
];

describe('pool and daily pick', () => {
  it('keeps only pets worth at least 1, A-Z', () => {
    expect(buildPool(DATA).map((p) => p.name)).toEqual(['Frost Dragon', 'Hedgehog', 'Shadow Dragon']);
  });
  it('lets players guess any pet with a value', () => {
    expect(buildChoices(DATA).map((p) => p.name)).toContain('Dog');
  });
  it('is the same pet for the same day and stays in the pool', () => {
    const pool = buildPool(DATA);
    expect(pickMystery(pool, START_DAY)).toBe(pickMystery(pool, START_DAY));
    expect(pool).toContain(pickMystery(pool, START_DAY + 5));
    expect(pickMystery([], START_DAY)).toBeNull();
  });
  it('numbers puzzles from the start day', () => {
    expect(puzzleNumber(START_DAY)).toBe(1);
    expect(puzzleNumber(START_DAY + 9)).toBe(10);
    expect(dayNumber(Date.UTC(2026, 10, 28, 23, 59))).toBe(START_DAY);
  });
});

describe('clues', () => {
  const answer = DATA[1]; // Frost Dragon 240 legendary 2019
  it('marks a right guess solved and all green', () => {
    const c = compareGuess(answer, answer);
    expect(c.solved).toBe(true);
    expect(emojiRow(c)).toBe('🟩🟩🟩🟩');
  });
  it('gives yellow within 25% and an up/down arrow', () => {
    const c = compareGuess(DATA[0], answer); // 310 vs 240 → 29% off → red, mystery lower
    expect(c.value).toEqual({ state: 'no', arrow: 'down' });
    const near = compareGuess(pet('Near', 220, 'legendary', '2019'), answer);
    expect(near.value).toEqual({ state: 'close', arrow: 'up' });
    expect(near.group.state).toBe('ok');
  });
  it('treats the next rarity as close', () => {
    const c = compareGuess(DATA[2], answer); // ultra rare vs legendary
    expect(c.rarity).toEqual({ state: 'close', arrow: 'up' });
  });
  it('reads "None" as no group', () => {
    expect(groupOf(DATA[3])).toBe('');
  });
});

describe('streak', () => {
  const d = START_DAY + 10;
  it('grows on consecutive days and resets on a fail', () => {
    let s = finishStreak(null, d, true);
    s = finishStreak(s, d + 1, true);
    expect(s.streak).toBe(2);
    expect(finishStreak(s, d + 2, false).streak).toBe(0);
  });
  it('restarts at 1 after a gap and counts a day once', () => {
    const s = { streak: 5, best: 5, lastSolvedDay: d - 3 };
    expect(finishStreak(s, d, true).streak).toBe(1);
    const today = finishStreak({ streak: 2, best: 2, lastSolvedDay: d - 1 }, d, true);
    expect(finishStreak(today, d, true).streak).toBe(3);
  });
  it('offers one save after exactly one missed day', () => {
    const s = { streak: 4, best: 4, lastSolvedDay: d - 2 };
    expect(streakStatus(s, d)).toBe('missed');
    const saved = saveStreak(s, d);
    expect(streakStatus(saved, d)).toBe('active');
    expect(currentStreak(saved, d)).toBe(4);
    expect(finishStreak(saved, d, true).streak).toBe(5);
    expect(streakStatus({ streak: 4, lastSolvedDay: d - 3 }, d)).toBe('none');
  });
});

describe('rewards and text', () => {
  it('pays more for fewer tries', () => {
    expect(xpFor(true, 1)).toBe(45);
    expect(xpFor(true, 6)).toBe(20);
    expect(xpFor(false, 6)).toBe(5);
  });
  it('adds Pro and video tries', () => {
    expect(triesAllowed()).toBe(6);
    expect(triesAllowed({ isPro: true, adExtra: true })).toBe(9);
  });
  it('gives a chest every 7 days', () => {
    expect(hitsChest(7)).toBe(true);
    expect(hitsChest(6)).toBe(false);
  });
  it('formats values and never puts the answer in the share text', () => {
    expect(shortValue(310.4)).toBe('310');
    expect(shortValue(12.54)).toBe('12.5');
    expect(shortValue(1.256)).toBe('1.26');
    const text = shareText({ puzzle: 3, won: true, tries: 2, allowed: 6, streak: 4, rows: ['🟥🟩🟨🟥', '🟩🟩🟩🟩'] });
    expect(text).toBe('Value Guess #3 2/6 🔥4\n🟥🟩🟨🟥\n🟩🟩🟩🟩');
  });
});
