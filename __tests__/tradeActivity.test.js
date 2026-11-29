// Trade activity per item — the app side must key items exactly like
// functions/tradeActivity.js, and only speak up when there is enough to say.
jest.mock('@react-native-firebase/firestore', () => ({
  getFirestore: jest.fn(() => ({})),
  doc: jest.fn(() => ({})),
  getDoc: jest.fn(),
}));
jest.mock('react-native-mmkv', () => ({ createMMKV: () => ({ getString: () => undefined, set: () => {} }) }));

const firestore = require('@react-native-firebase/firestore');
const {
  itemKey, describeActivity, loadTradeActivity, MIN_PLAYERS, __resetTradeActivityCache,
} = require('../Code/Helper/tradeActivity');
const server = require('../functions/tradeActivityLogic');

describe('itemKey', () => {
  it('matches the Cloud Function for every shape', () => {
    for (const [type, name] of [['Godly', 'Icewing'], ['Ancient', '  Ice  Piercer '], [undefined, 'Seer'], ['Rare', 'Bones (Knife)']]) {
      expect(itemKey(type, name)).toBe(server.itemKey(type, name));
    }
    expect(itemKey('Godly', '')).toBeNull();
  });

  it('hides items below the same threshold the server stores', () => {
    expect(MIN_PLAYERS).toBe(server.MIN_PLAYERS);
  });
});

describe('describeActivity', () => {
  const data = { items: {
    'pets|shadow dragon': [58, 80, 46, 64],
    'godly|embersickle': [41, 10, 23, 20],
    'godly|candy': [41, 63, 47, 68],
    'godly|heart wand': [41, 39, 32, 30],
    'godly|quiet': [1, 1, 0, 0],
    'godly|new': [3, 2, 0, 1],
  } };

  it('hides items with fewer than MIN_PLAYERS players', () => {
    expect(MIN_PLAYERS).toBe(3);
    expect(describeActivity(data, 'Godly', 'Quiet')).toBeNull();
    expect(describeActivity(data, 'Godly', 'Missing')).toBeNull();
    expect(describeActivity(null, 'Godly', 'Candy')).toBeNull();
  });

  it('reports which side is bigger only past 1.5x with 5+ players', () => {
    expect(describeActivity(data, 'Godly', 'Embersickle').lean).toBe('offered');
    expect(describeActivity(data, 'Godly', 'Heart Wand').lean).toBe('even'); // 39 vs 41
    expect(describeActivity(data, 'Godly', 'Candy').lean).toBe('wanted'); // 63 >= 1.5 x 41
    expect(describeActivity({ items: { 'godly|x': [4, 12, 0, 0] } }, 'Godly', 'X').lean).toBe('wanted');
  });

  it('gives a week-over-week trend only with 5+ players last week and a 15%+ move', () => {
    expect(describeActivity(data, 'Godly', 'Embersickle').trendPct).toBe(19);  // 51 vs 43
    expect(describeActivity(data, 'pets', 'Shadow Dragon').trendPct).toBe(25); // 138 vs 110
    expect(describeActivity(data, 'Godly', 'Candy').trendPct).toBeNull(); // 104 vs 115 → -10% → too small to show
    expect(describeActivity(data, 'Godly', 'New').trendPct).toBeNull();
  });
});

describe('loadTradeActivity', () => {
  beforeEach(() => { __resetTradeActivityCache(); firestore.getDoc.mockReset(); });

  it('returns null, never throws, when the document is missing or the read fails', async () => {
    firestore.getDoc.mockResolvedValueOnce({ exists: () => false });
    await expect(loadTradeActivity()).resolves.toBeNull();
    firestore.getDoc.mockRejectedValueOnce(new Error('offline'));
    await expect(loadTradeActivity()).resolves.toBeNull();
  });

  it('reads Firestore once, then serves from memory', async () => {
    firestore.getDoc.mockResolvedValue({ exists: () => true, data: () => ({ items: { 'godly|a': [3, 3, 0, 0] }, updatedAtMs: 1, windowDays: 7 }) });
    const a = await loadTradeActivity();
    const b = await loadTradeActivity();
    expect(a.items['godly|a']).toEqual([3, 3, 0, 0]);
    expect(b).toBe(a);
    expect(firestore.getDoc).toHaveBeenCalledTimes(1);
  });
});
