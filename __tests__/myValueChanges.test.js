// "Your pets that changed": matching the latest Elvebredd diff against the player's saved pets.
const { readDiff, myChanges, fieldsFor, variantLabel } = require('../Code/Helper/myValueChanges');

const NOW = Date.parse('2026-11-29T12:00:00Z');
const DIFF = {
  meta: { generatedAt: '2026-11-29T03:41:54Z' },
  changed: [
    {
      name: 'Hedgehog', type: 'pets', image: '/images/pets/Hedgehog.png',
      rvalue: { oldVal: 130, newVal: 127 },
      'rvalue - nopotion': { oldVal: 128.5, newVal: 125.5 },
      'rvalue - fly&ride': { oldVal: 130, newVal: 127 },
      'nvalue - fly&ride': { oldVal: 295, newVal: 292 },
    },
    // only the Fly Ride price moved: a no-potion Shadow Dragon did not change
    { name: 'Shadow Dragon', type: 'pets', rvalue: { oldVal: 400, newVal: 440 }, 'rvalue - fly&ride': { oldVal: 400, newVal: 440 } },
    { name: 'Cracked Egg', type: 'eggs', value: { oldVal: 0.5, newVal: 0.6 } },
    { name: 'Frost Dragon', type: 'pets', score: { oldVal: 3, newVal: 4 } }, // rank only: not a value
  ],
};
const pet = (name, extra = {}) => ({ name, category: 'pets', valueType: 'd', isFly: false, isRide: false, ...extra });

describe('fieldsFor / variantLabel', () => {
  it('maps the saved variant to the diff key', () => {
    expect(fieldsFor(pet('x', { valueType: 'n', isFly: true, isRide: true }))[0]).toBe('nvalue - fly&ride');
    expect(fieldsFor(pet('x'))[0]).toBe('rvalue - nopotion');
    expect(variantLabel(pet('x', { valueType: 'm', isFly: true }))).toBe('Mega F');
    expect(variantLabel(pet('x'))).toBe('');
  });
});

describe('myChanges', () => {
  const d = readDiff(JSON.stringify(DIFF), NOW);

  it('prices each saved pet by its own variant, biggest move first', () => {
    const rows = myChanges(d,
      [pet('Hedgehog'), pet('Hedgehog', { valueType: 'n', isFly: true, isRide: true })],
      [{ name: 'Cracked Egg', category: 'eggs' }]);
    expect(rows.map((r) => [r.name, r.variant, r.list, r.oldVal, r.newVal])).toEqual([
      ['Cracked Egg', '', 'wishlist', 0.5, 0.6],
      ['Hedgehog', '', 'owned', 128.5, 125.5],
      ['Hedgehog', 'Neon FR', 'owned', 295, 292],
    ]);
  });

  it('skips a variant whose own price did not move, rank-only entries and GG pets', () => {
    expect(myChanges(d, [pet('Shadow Dragon'), pet('Frost Dragon'), pet('Hedgehog', { valueSource: 'gg' })], [])).toEqual([]);
    expect(myChanges(d, [pet('Shadow Dragon', { isFly: true, isRide: true })], [])).toHaveLength(1);
  });

  it('shows a pet once when it is owned and wishlisted', () => {
    const rows = myChanges(d, [pet('Hedgehog')], [pet('Hedgehog')]);
    expect(rows.map((r) => r.list)).toEqual(['owned']);
  });

  it('is empty for an old diff, broken text or no lists', () => {
    expect(readDiff({ ...DIFF, meta: { generatedAt: '2026-11-10T00:00:00Z' } }, NOW)).toBeNull();
    expect(readDiff('{oops', NOW)).toBeNull();
    expect(myChanges(d, null, undefined)).toEqual([]);
  });
});
