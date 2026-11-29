/**
 * Code/Helper/chatTranslate.js: the free allowance in server replies and the
 * unlockTranslations call (2026-11-29), with fetch and auth mocked.
 */
jest.mock('@react-native-firebase/auth', () => ({
  getAuth: () => ({ currentUser: { uid: 'u1' } }),
  getIdToken: async () => 'token',
}));

const { parseQuota, unlockTranslations, translateBatch } = require('../Code/Helper/chatTranslate');

const reply = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

afterEach(() => { delete global.fetch; });

test('parseQuota: free replies carry the allowance; Pro and old servers do not', () => {
  expect(parseQuota({ free: 25, remaining: 3, limit: 50, canUnlock: true, unlockAmount: 25, unlocksLeft: 19 }))
    .toEqual({ free: 25, remaining: 3, limit: 50, canUnlock: true, unlockAmount: 25, unlocksLeft: 19 });
  expect(parseQuota({ remaining: null, unlimited: true })).toBeNull();
  expect(parseQuota({ error: 'daily_limit', remaining: 0, limit: 150, unlimited: false })).toBeNull(); // old server
  expect(parseQuota({ unlockAmount: 25, remaining: -4, canUnlock: 'yes' }).remaining).toBe(0);
  expect(parseQuota({ unlockAmount: 25, canUnlock: 'yes' }).canUnlock).toBe(false);
});

test('a 429 from the new server gives status limit + quota', async () => {
  global.fetch = jest.fn(async () => reply(429, {
    error: 'daily_limit', remaining: 0, limit: 25, free: 25, unlimited: false, canUnlock: true, unlockAmount: 25, unlocksLeft: 20, translations: [null],
  }));
  const r = await translateBatch(['hola'], 'en');
  expect(r.status).toBe('limit');
  expect(r.quota).toEqual({ free: 25, remaining: 0, limit: 25, canUnlock: true, unlockAmount: 25, unlocksLeft: 20 });
});

test('unlockTranslations: ok / refused / failed; POSTs to the unlock function', async () => {
  global.fetch = jest.fn(async () => reply(200, { ok: true, added: 25, free: 25, remaining: 25, limit: 50, canUnlock: true, unlockAmount: 25, unlocksLeft: 19 }));
  const ok = await unlockTranslations();
  expect(ok.status).toBe('ok');
  expect(ok.quota.limit).toBe(50);
  expect(global.fetch.mock.calls[0][0]).toMatch(/\/unlockTranslations$/);
  expect(global.fetch.mock.calls[0][1].method).toBe('POST');

  global.fetch = jest.fn(async () => reply(429, { error: 'too_soon', retryAfter: 12, free: 25, remaining: 0, limit: 50, canUnlock: true, unlockAmount: 25, unlocksLeft: 19 }));
  expect(await unlockTranslations()).toMatchObject({ status: 'refused', why: 'too_soon' });

  global.fetch = jest.fn(async () => reply(500, { error: 'internal' }));
  expect(await unlockTranslations()).toEqual({ status: 'failed' });

  global.fetch = jest.fn(async () => { throw new Error('offline'); });
  expect(await unlockTranslations()).toEqual({ status: 'failed' });
});
