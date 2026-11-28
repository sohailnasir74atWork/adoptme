/**
 * Code/ChatScreen/translation/translationStore.js with the network call mocked.
 */
jest.mock('../Code/Helper/chatTranslate', () => ({
  MAX_BATCH: 20,
  MAX_TEXT_CHARS: 2000,
  MAX_BATCH_CHARS: 8000,
  translateBatch: jest.fn(),
}));

const { translateBatch } = require('../Code/Helper/chatTranslate');
const store = require('../Code/ChatScreen/translation/translationStore');

const ok = (texts) => ({
  status: 'ok',
  items: texts.map((t) => (t.startsWith('hi') ? { t, same: true, from: 'English' } : { t: `EN:${t}`, same: false, from: 'Spanish' })),
  remaining: 140,
  unlimited: store.getSettings().isPro, // the server agrees with the phone
});

beforeEach(() => {
  store._internal.reset();
  translateBatch.mockReset();
  translateBatch.mockImplementation(async (texts) => ok(texts));
});

test('only text with letters is translatable', () => {
  expect(store.isTranslatable('hola amigo')).toBe(true);
  expect(store.isTranslatable('привет')).toBe(true);
  expect(store.isTranslatable('こんにちは')).toBe(true);
  expect(store.isTranslatable('😂😂')).toBe(false);
  expect(store.isTranslatable('123 456')).toBe(false);
  expect(store.isTranslatable('a')).toBe(false);
  expect(store.isTranslatable('x'.repeat(2001))).toBe(false);
});

test('free player: nothing is translated automatically, a tap is', async () => {
  store.setSettings({ isPro: false, auto: true, lang: 'en' });
  expect(store.request('hola')).toBe(false);
  expect(store.getEntry('hola')).toBeUndefined();
  expect(store.request('hola', { manual: true })).toBe(true);
  expect(store.getEntry('hola').status).toBe('loading');
  await store._internal.flush();
  expect(store.getEntry('hola')).toEqual({ status: 'done', t: 'EN:hola', same: false, from: 'Spanish' });
});

test('Pro with auto on: requests are batched into one call and never repeated', async () => {
  store.setSettings({ isPro: true, auto: true, lang: 'en' });
  ['uno', 'dos', 'hijo mío', 'uno'].forEach((t) => store.request(t));
  await store._internal.flush();
  expect(translateBatch).toHaveBeenCalledTimes(1);
  expect(translateBatch.mock.calls[0]).toEqual([['uno', 'dos', 'hijo mío'], 'en', ['other', 'other', 'other']]);
  expect(store.getEntry('hijo mío').same).toBe(true);
  store.request('uno');
  await store._internal.flush();
  expect(translateBatch).toHaveBeenCalledTimes(1);
});

test('Pro with auto off behaves like free', () => {
  store.setSettings({ isPro: true, auto: false, lang: 'en' });
  expect(store.isAutoOn()).toBe(false);
  expect(store.request('hola')).toBe(false);
});

test('more than 20 waiting texts go in several batches', async () => {
  store.setSettings({ isPro: true, auto: true, lang: 'en' });
  for (let i = 0; i < 25; i++) store.request(`texto ${i}`);
  await store._internal.flush();
  expect(translateBatch.mock.calls[0][0]).toHaveLength(20);
  expect(store._internal.queueSize()).toBe(5);
  await store._internal.flush();
  expect(translateBatch.mock.calls[1][0]).toHaveLength(5);
});

test('daily limit: cached ones still shown, the rest marked, auto stops for today', async () => {
  store.setSettings({ isPro: true, auto: true, lang: 'en' });
  translateBatch.mockImplementationOnce(async () => ({
    status: 'limit', items: [{ t: 'EN:a', same: false, from: 'Spanish' }, null], remaining: 0,
  }));
  store.request('aa');
  store.request('bb');
  await store._internal.flush();
  expect(store.getEntry('aa').status).toBe('done');
  expect(store.getEntry('bb').status).toBe('limit');
  expect(store.limitReachedToday()).toBe(true);
  expect(store.request('cc')).toBe(false);
  expect(store.request('dd', { manual: true })).toBe(false);
  expect(store.getEntry('dd').status).toBe('limit');
});

test('a failed call can be retried with a tap', async () => {
  store.setSettings({ isPro: false, auto: true, lang: 'en' });
  translateBatch.mockImplementationOnce(async (texts) => ({ status: 'failed', items: texts.map(() => null) }));
  store.request('hola', { manual: true });
  await store._internal.flush();
  expect(store.getEntry('hola').status).toBe('failed');
  expect(store.request('hola', { manual: true })).toBe(true);
  await store._internal.flush();
  expect(store.getEntry('hola').status).toBe('done');
});

test('the reader language is part of the key', async () => {
  store.setSettings({ isPro: false, auto: true, lang: 'en' });
  store.request('hola', { manual: true });
  await store._internal.flush();
  store.setSettings({ lang: 'fr' });
  expect(store.getEntry('hola')).toBeUndefined();
});

test('subscribers hear about their own text only', async () => {
  store.setSettings({ isPro: false, auto: true, lang: 'en' });
  const a = jest.fn();
  const b = jest.fn();
  store.subscribe('hola', a);
  store.subscribe('adios', b);
  store.request('hola', { manual: true });
  await store._internal.flush();
  expect(a).toHaveBeenCalled();
  expect(b).not.toHaveBeenCalled();
});

test('a stale Pro flag: the first "not unlimited" answer turns auto off for the session', async () => {
  store.setSettings({ isPro: true, auto: true, lang: 'en' });
  translateBatch.mockImplementationOnce(async (texts) => ({ ...ok(texts), unlimited: false }));
  store.request('uno');
  await store._internal.flush(); // the server says: not Pro
  expect(store.isAutoOn()).toBe(false);
  expect(store.request('dos')).toBe(false);
  expect(store.request('dos', { manual: true })).toBe(true);
});

test('a failed automatic try is remembered as automatic (the bubble shows the globe again)', async () => {
  store.setSettings({ isPro: true, auto: true, lang: 'en' });
  translateBatch.mockImplementationOnce(async (texts) => ({ status: 'failed', items: texts.map(() => null) }));
  store.request('hola');
  await store._internal.flush();
  expect(store.getEntry('hola')).toEqual({ status: 'failed', manual: false });
  expect(store.isAutoOn()).toBe(true); // a failure says nothing about Pro
});

test('each text carries its screen name to the server (usage stats)', async () => {
  store.setSettings({ isPro: false, auto: true, lang: 'en' });
  store.request('hola', { manual: true, src: 'comments' });
  store.request('adios', { manual: true });
  await store._internal.flush();
  expect(translateBatch.mock.calls[0][2]).toEqual(['comments', 'other']);
});

test('cost guard: an English reader does not auto-send plain English, but a tap still works', () => {
  store.setSettings({ isPro: true, auto: true, lang: 'en' });
  expect(store.request('anyone trading this for my dragon?')).toBe(false);
  expect(store.getEntry('anyone trading this for my dragon?')?.status).toBe('skip');
  expect(store.request('hola amigo')).toBe(true); // not English: still automatic
  expect(store.request('¿Cambias tu dragón?')).toBe(true); // accents: still automatic
  expect(store.request('anyone trading this for my dragon?', { manual: true })).toBe(true);
  store.setSettings({ lang: 'es' });
  expect(store.request('anyone trading this for my dragon?')).toBe(true); // a Spanish reader gets it translated
});

