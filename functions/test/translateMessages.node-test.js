/**
 * functions/translateMessages.js with Auth, RTDB flags/limits/quota, Firestore
 * cache and Gemini stubbed.
 *
 *   node --test functions/test/translateMessages.node-test.js
 */
const test = require('node:test');
const assert = require('assert');

process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-adoptme';
const {
  handleTranslate, io, utcDay, geminiRequest, parseGemini, DEFAULT_LIMITS,
} = require('../translateMessages')._internal;

function fakeRes() {
  const res = { statusCode: 200, body: undefined, headers: {}, headersSent: false };
  res.set = (k, v) => { res.headers[k] = v; return res; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; res.headersSent = true; return res; };
  res.send = (b) => { res.body = b; res.headersSent = true; return res; };
  return res;
}
const post = async (body, token = 'free-user') => {
  const res = fakeRes();
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  await handleTranslate({ method: 'POST', headers, body }, res);
  return res;
};

// In-memory Firestore just big enough for getAll / batch.set.
function fakeFirestore(store) {
  return {
    collection: () => ({ doc: (id) => ({ id }) }),
    getAll: async (...refs) => refs.map((r) => ({
      id: r.id,
      exists: store.has(r.id),
      get: (f) => store.get(r.id)?.[f],
    })),
    batch: () => {
      const ops = [];
      return { set: (r, v) => ops.push([r.id, v]), commit: async () => ops.forEach(([id, v]) => store.set(id, v)) };
    },
  };
}

let quota;
let calls;
let flags;
let cache;
let limits;
let stats;
const gemini = (texts, target) => texts.map((t) => (t.startsWith('en ')
  ? { t, same: true, from: 'English' }
  : { t: `${target}:${t}`, same: false, from: 'Spanish' }));

test.beforeEach(() => {
  quota = new Map();
  calls = [];
  cache = new Map();
  flags = { pro: false, staff: false };
  limits = { free: 3, pro: 6 };
  io.verifyIdToken = async (t) => {
    if (t === 'free-user') return { uid: 'u1' };
    if (t === 'pro-user') return { uid: 'u2' };
    if (t === 'staff-user') return { uid: 'u3' };
    if (t === 'founder') return { uid: 'u4', email: 'thesolanalabs@gmail.com', email_verified: true };
    if (t === 'fake-founder') return { uid: 'u5', email: 'thesolanalabs@gmail.com', email_verified: false };
    throw new Error('bad token');
  };
  io.flags = async (uid) => ({ pro: uid === 'u2', staff: uid === 'u3' });
  io.limits = async () => limits;
  io.reserve = async (uid, day, k, limit) => {
    const cur = quota.get(uid);
    const n = cur && cur.d === day ? cur.n : 0;
    if (n + k > limit) return { ok: false, used: n };
    quota.set(uid, { d: day, n: n + k });
    return { ok: true, used: n + k };
  };
  io.refund = async (uid, day, k) => {
    const cur = quota.get(uid);
    if (cur && cur.d === day) quota.set(uid, { d: day, n: Math.max(0, cur.n - k) });
  };
  io.used = async (uid, day) => { const cur = quota.get(uid); return cur && cur.d === day ? cur.n : 0; };
  io.db = () => fakeFirestore(cache);
  stats = {};
  io.stats = async (day, counts) => { Object.entries(counts).forEach(([k, n]) => { stats[k] = (stats[k] || 0) + n; }); };
  io.translate = async (texts, target) => {
    calls.push({ texts, target });
    const out = gemini(texts, target);
    out.usage = { in: 10 * texts.length, out: 5 * texts.length };
    return out;
  };
});

test('defaults are 150 free / 2000 Pro', () => {
  assert.deepStrictEqual(DEFAULT_LIMITS, { free: 150, pro: 2000 });
});

test('rejects missing / bad token and bad input, counts nothing', async () => {
  assert.strictEqual((await post({ q: ['hola'], target: 'en' }, '')).statusCode, 401);
  assert.strictEqual((await post({ q: ['hola'], target: 'en' }, 'nope')).statusCode, 401);
  assert.strictEqual((await post({ q: ['hola'], target: 'en; drop' })).statusCode, 400);
  assert.strictEqual((await post({ q: [], target: 'en' })).statusCode, 400);
  assert.strictEqual((await post({ q: Array(21).fill('a'), target: 'en' })).statusCode, 400);
  assert.strictEqual((await post({ q: ['x'.repeat(2001)], target: 'en' })).statusCode, 400);
  const get = fakeRes();
  await handleTranslate({ method: 'GET', headers: {}, body: {} }, get);
  assert.strictEqual(get.statusCode, 405);
  assert.strictEqual(quota.size, 0);
});

test('free player: limit from /translate_limits, then 429; remaining counts down', async () => {
  for (let i = 1; i <= limits.free; i++) {
    const r = await post({ q: [`msg ${i}`], target: 'en' });
    assert.strictEqual(r.statusCode, 200);
    assert.deepStrictEqual(r.body.translations, [`en:msg ${i}`]);
    assert.deepStrictEqual(r.body.same, [false]);
    assert.deepStrictEqual(r.body.from, ['Spanish']);
    assert.strictEqual(r.body.remaining, limits.free - i);
  }
  const over = await post({ q: ['one more'], target: 'en' });
  assert.strictEqual(over.statusCode, 429);
  assert.strictEqual(over.body.error, 'daily_limit');
  assert.strictEqual(over.body.remaining, 0);
  assert.strictEqual(calls.length, limits.free); // the refused one never reached Gemini
});

test('cache hits are free: the same text again costs nothing and is not sent to Gemini', async () => {
  await post({ q: ['hola'], target: 'en' });
  const again = await post({ q: ['  hola '], target: 'en' }, 'free-user');
  assert.deepStrictEqual(again.body.translations, ['en:hola']);
  assert.deepStrictEqual(again.body.from, ['Spanish']);
  assert.strictEqual(again.body.remaining, limits.free - 1);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(quota.get('u1').n, 1);
});

test('"same" messages come back unchanged and flagged; duplicates in one batch are paid once', async () => {
  const r = await post({ q: ['en hello', 'hola', 'hola', ''], target: 'en' });
  assert.deepStrictEqual(r.body.translations, ['en hello', 'en:hola', 'en:hola', null]);
  assert.deepStrictEqual(r.body.same, [true, false, false, false]);
  assert.deepStrictEqual(calls[0].texts, ['en hello', 'hola']);
  assert.strictEqual(quota.get('u1').n, 2);
});

test('at the limit: 429 still carries the cached translations', async () => {
  await post({ q: ['a', 'b'], target: 'fr' }); // 2 of 3
  const r = await post({ q: ['a', 'c', 'd'], target: 'fr' }); // a cached, c + d = 2 > 1 left
  assert.strictEqual(r.statusCode, 429);
  assert.strictEqual(r.body.remaining, 1);
  assert.deepStrictEqual(r.body.translations, ['fr:a', null, null]);
});

test('a new UTC day starts at zero again', async () => {
  quota.set('u1', { d: '2000-01-01', n: limits.free });
  const r = await post({ q: ['hola'], target: 'en' });
  assert.strictEqual(r.statusCode, 200);
  assert.deepStrictEqual(quota.get('u1'), { d: utcDay(), n: 1 });
});

test('Gemini failure → 502, count given back, nothing cached', async () => {
  io.translate = async () => { throw new Error('gemini_http_500'); };
  const r = await post({ q: ['nuevo'], target: 'en' });
  assert.strictEqual(r.statusCode, 502);
  assert.strictEqual(quota.get('u1').n, 0);
  assert.strictEqual(cache.size, 0);
});

test('Pro, staff (RTDB flags) and verified founders use the Pro limit; unverified email does not', async () => {
  const pro = await post({ q: ['p1'], target: 'en' }, 'pro-user');
  assert.strictEqual(pro.body.unlimited, true);
  assert.strictEqual(pro.body.remaining, null);
  assert.strictEqual((await post({ q: ['s1'], target: 'en' }, 'staff-user')).body.unlimited, true);
  assert.strictEqual((await post({ q: ['f1'], target: 'en' }, 'founder')).body.unlimited, true);
  assert.strictEqual((await post({ q: ['f2'], target: 'en' }, 'fake-founder')).body.unlimited, false);

  quota.set('u2', { d: utcDay(), n: limits.pro });
  const capped = await post({ q: ['p2'], target: 'en' }, 'pro-user');
  assert.strictEqual(capped.statusCode, 429);
  assert.strictEqual(capped.body.unlimited, true);
});

const answer = (arr) => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(arr) }] } }] });

test('Gemini request: object answers, temperature 0, reader language and count in the instruction', () => {
  const r = geminiRequest(['hola __FRUIT_3__', 'gracias'], 'en');
  assert.strictEqual(r.generationConfig.temperature, 0);
  assert.strictEqual(r.generationConfig.responseMimeType, 'application/json');
  assert.strictEqual(r.generationConfig.responseSchema.items.type, 'OBJECT');
  assert.deepStrictEqual(r.generationConfig.responseSchema.items.required, ['t', 'same', 'from']);
  const sys = r.systemInstruction.parts[0].text;
  assert.ok(sys.includes('"en"') && sys.includes('exactly 2 objects') && sys.includes('__FRUIT_12__'));
  assert.deepStrictEqual(JSON.parse(r.contents[0].parts[0].text), ['hola __FRUIT_3__', 'gracias']);
});

test('Gemini answer: accepted only as the right number of well-formed objects', () => {
  assert.deepStrictEqual(
    parseGemini(answer([{ t: 'hi', same: false, from: 'Spanish' }]), 1),
    [{ t: 'hi', same: false, from: 'Spanish' }],
  );
  assert.throws(() => parseGemini(answer([{ t: 'hi', same: false, from: 'x' }]), 2), /gemini_bad_shape/);
  assert.throws(() => parseGemini(answer([{ t: 5, same: false }]), 1), /gemini_bad_shape/);
  assert.throws(() => parseGemini(answer(['hi']), 1), /gemini_bad_shape/);
  assert.throws(() => parseGemini({ candidates: [{ content: { parts: [{ text: 'Sure! Here you go' }] } }] }, 1));
  assert.throws(() => parseGemini({}, 1));
});

test('usage stats: per screen and per day, hits / misses / chars / tier / limit / tokens', async () => {
  limits = { free: 6, pro: 20 }; // 4 misses fit, the 3-text request after them does not
  await post({ q: ['hola', 'adios'], target: 'en', src: ['community_chat', 'comments'] });
  await post({ q: ['hola'], target: 'en', src: 'reviews' }); // cache hit
  await post({ q: ['buenas'], target: 'en' }); // old build: no src
  await post({ q: ['que tal'], target: 'en', src: 'Bad Name!' });
  assert.strictEqual(stats['community_chat/misses'], 1);
  assert.strictEqual(stats['community_chat/chars'], 4);
  assert.strictEqual(stats['comments/misses'], 1);
  assert.strictEqual(stats['reviews/hits'], 1);
  assert.strictEqual(stats['reviews/misses'], undefined);
  assert.strictEqual(stats['unknown/misses'], 2); // no src + an invalid one
  assert.strictEqual(stats['_all/req'], 4);
  assert.strictEqual(stats['_all/texts'], 5);
  assert.strictEqual(stats['_all/hits'], 1);
  assert.strictEqual(stats['_all/misses'], 4);
  assert.strictEqual(stats['_all/free'], 4);
  assert.strictEqual(stats['_all/tok_in'], 40);
  assert.strictEqual(stats['_all/tok_out'], 20);
  const over = await post({ q: ['x1', 'x2', 'x3'], target: 'en', src: 'private_chat' });
  assert.strictEqual(over.statusCode, 429);
  assert.strictEqual(stats['private_chat/limited'], 3);
  io.translate = async () => { throw new Error('gemini_http_500'); };
  await post({ q: ['fallo'], target: 'en', src: 'posts' }, 'pro-user');
  assert.strictEqual(stats['posts/failed'], 1);
  assert.strictEqual(stats['_all/pro'], undefined); // a failed Gemini call is not a Pro miss
});
