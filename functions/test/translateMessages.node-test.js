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
  handleTranslate, handleUnlock, io, utcDay, geminiRequest, parseGemini, DEFAULT_LIMITS, DEFAULT_GUEST, guestKeyOf,
  takeStep, unlockStep, touchStep, today, UNLOCK_AMOUNT, MAX_UNLOCKS, UNLOCK_GAP_MS,
} = require('../translateMessages')._internal;

function fakeRes() {
  const res = { statusCode: 200, body: undefined, headers: {}, headersSent: false };
  res.set = (k, v) => { res.headers[k] = v; return res; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; res.headersSent = true; return res; };
  res.send = (b) => { res.body = b; res.headersSent = true; return res; };
  return res;
}
const post = async (body, token = 'free-user', ip = '203.0.113.7') => {
  const res = fakeRes();
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  await handleTranslate({ method: 'POST', headers, body, ip }, res);
  return res;
};
const unlock = async (token = 'free-user', method = 'POST') => {
  const res = fakeRes();
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  await handleUnlock({ method, headers, body: {} }, res);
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
let guestTotal;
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
  // The real pure steps on an in-memory record (io.reserve / io.unlock run
  // them in an RTDB transaction; see translateQuota.emulator.js for that).
  const run = (uid, step) => {
    const r = step(quota.get(uid) || null);
    if (r.next === undefined) return { ok: false, why: r.why, q: r.q };
    quota.set(uid, r.next);
    return { ok: true, q: today(r.next, r.q.d), first: r.first === true };
  };
  io.reserve = async (uid, day, k, limit, withExtra) => run(uid, (cur) => takeStep(cur, day, k, limit, withExtra));
  io.unlock = async (uid, day, now, free) => run(uid, (cur) => unlockStep(cur, day, now, free));
  io.refund = async (uid, day, k) => {
    const cur = quota.get(uid);
    if (cur && cur.d === day) quota.set(uid, { ...cur, n: Math.max(0, cur.n - k) });
  };
  io.touch = async (uid, day) => run(uid, (cur) => touchStep(cur, day));
  guestTotal = 0;
  io.guestReserve = async (key, day, k, limit) => run(`guest/${key}`, (cur) => takeStep(cur, day, k, limit, false));
  io.guestTotal = async (day, k, cap) => {
    if (guestTotal + k > cap) return { ok: false };
    guestTotal += k;
    return { ok: true };
  };
  io.guestRefund = async (key, day, k) => {
    const cur = quota.get(`guest/${key}`);
    if (cur && cur.d === day) quota.set(`guest/${key}`, { ...cur, n: Math.max(0, cur.n - k) });
    guestTotal = Math.max(0, guestTotal - k);
  };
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

test('defaults are 25 free / 2000 Pro; unlocks +25, 20 a day, 20 s apart', () => {
  assert.deepStrictEqual(DEFAULT_LIMITS, { free: 25, pro: 2000 });
  assert.strictEqual(UNLOCK_AMOUNT, 25);
  assert.strictEqual(MAX_UNLOCKS, 20);
  assert.strictEqual(UNLOCK_GAP_MS, 20000);
});

test('rejects missing / bad token and bad input, counts nothing', async () => {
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

test('distinct players: counted once a day, on a Gemini send or an all-cache request', async () => {
  const day = utcDay();
  await post({ q: ['hola'], target: 'en' }); // u1 free, first send today
  await post({ q: ['adios'], target: 'en' }); // u1 again: not counted twice
  assert.strictEqual(stats['_all/users'], 1);
  assert.strictEqual(stats['_all/users_free'], 1);
  await post({ q: ['hola'], target: 'en' }, 'pro-user'); // u2: cache hit only
  assert.deepStrictEqual(quota.get('u2'), { d: day, n: 0 }); // record started, nothing used
  await post({ q: ['hola'], target: 'en' }, 'pro-user');
  await post({ q: ['nuevo'], target: 'en' }, 'pro-user'); // then a send: same player
  assert.strictEqual(stats['_all/users'], 2);
  assert.strictEqual(stats['_all/users_pro'], 1);
  await post({ q: ['hola'], target: 'en' }, 'staff-user');
  assert.strictEqual(stats['_all/users_staff'], 1);
  assert.strictEqual(stats['_all/users'], 3);
  assert.strictEqual(stats['community_chat/users'], undefined); // day totals only
  quota.set('u1', { d: '2000-01-01', n: 2 }); // yesterday's record → counted again today
  await post({ q: ['hola'], target: 'en' });
  assert.strictEqual(stats['_all/users'], 4);
  assert.deepStrictEqual(touchStep({ d: day, n: 3 }, day).why, 'seen');
  assert.deepStrictEqual(touchStep({ d: '2000-01-01', n: 9, x: 25, u: 1, t: 5 }, day), { q: today(null, day), next: { d: day, n: 0 }, first: true });
  assert.strictEqual(takeStep(null, day, 1, 3, true).first, true);
  assert.strictEqual(takeStep({ d: day, n: 1 }, day, 1, 3, true).first, false);
});

// ── Rewarded unlocks (2026-11-29) ──────────────────────────────────────

const useUp = async (n, prefix = 'use') => {
  for (let i = 0; i < n; i++) {
    const r = await post({ q: [`${prefix} ${i}`], target: 'en' });
    assert.strictEqual(r.statusCode, 200, `text ${i}`);
  }
};
const ago = (uid, ms) => { const cur = quota.get(uid); quota.set(uid, { ...cur, t: cur.t - ms }); };

test('429 for a free player says an unlock is possible; 200 carries the allowance', async () => {
  const first = await post({ q: ['hola'], target: 'en' });
  assert.strictEqual(first.body.limit, limits.free);
  assert.strictEqual(first.body.canUnlock, true);
  assert.strictEqual(first.body.unlockAmount, 25);
  assert.strictEqual(first.body.unlocksLeft, 20);
  await useUp(limits.free - 1);
  const over = await post({ q: ['one more'], target: 'en' });
  assert.strictEqual(over.statusCode, 429);
  assert.strictEqual(over.body.error, 'daily_limit');
  assert.strictEqual(over.body.remaining, 0);
  assert.strictEqual(over.body.canUnlock, true);
  assert.strictEqual(over.body.unlockAmount, 25);
});

test('limit math: an unlock adds 25 to today, then exactly free + 25 fit', async () => {
  await useUp(limits.free);
  const u = await unlock();
  assert.strictEqual(u.statusCode, 200);
  assert.deepStrictEqual(
    { ok: u.body.ok, added: u.body.added, remaining: u.body.remaining, limit: u.body.limit, unlocksLeft: u.body.unlocksLeft },
    { ok: true, added: 25, remaining: 25, limit: limits.free + 25, unlocksLeft: 19 },
  );
  const r = await post({ q: ['after unlock'], target: 'en' });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(r.body.remaining, 24);
  assert.strictEqual(r.body.limit, limits.free + 25);
  await useUp(24, 'more');
  const over = await post({ q: ['too many'], target: 'en' });
  assert.strictEqual(over.statusCode, 429);
  assert.strictEqual(over.body.limit, limits.free + 25);
  assert.strictEqual(over.body.unlocksLeft, 19);
  assert.strictEqual(stats['_all/unlocks'], 1);
  assert.deepStrictEqual(Object.keys(quota.get('u1')).sort(), ['d', 'n', 't', 'u', 'x']);
});

test('no stacking: an unlock while 25 or more are left is refused (not_needed)', async () => {
  limits = { free: 30, pro: 60 };
  const r = await unlock();
  assert.strictEqual(r.statusCode, 429);
  assert.strictEqual(r.body.error, 'not_needed');
  assert.strictEqual(quota.has('u1'), false); // nothing written
  await useUp(6); // 24 left → allowed
  assert.strictEqual((await unlock()).statusCode, 200);
});

test('rate limit: a second unlock within 20 s is refused with retryAfter, then allowed', async () => {
  await useUp(limits.free);
  assert.strictEqual((await unlock()).statusCode, 200);
  await useUp(25, 'x');
  const soon = await unlock();
  assert.strictEqual(soon.statusCode, 429);
  assert.strictEqual(soon.body.error, 'too_soon');
  assert.ok(soon.body.retryAfter >= 19 && soon.body.retryAfter <= 20, String(soon.body.retryAfter));
  assert.strictEqual(soon.body.remaining, 0);
  ago('u1', UNLOCK_GAP_MS);
  const later = await unlock();
  assert.strictEqual(later.statusCode, 200);
  assert.strictEqual(later.body.limit, limits.free + 50);
});

test('cap: after 20 unlocks the 429 says canUnlock false and unlock is refused', async () => {
  quota.set('u1', { d: utcDay(), n: limits.free + 500, x: 500, u: 20, t: Date.now() - 60000 });
  const over = await post({ q: ['capped'], target: 'en' });
  assert.strictEqual(over.statusCode, 429);
  assert.strictEqual(over.body.canUnlock, false);
  assert.strictEqual(over.body.unlocksLeft, 0);
  assert.strictEqual(over.body.limit, limits.free + 500);
  const u = await unlock();
  assert.strictEqual(u.statusCode, 429);
  assert.strictEqual(u.body.error, 'unlock_cap');
  assert.strictEqual(u.body.canUnlock, false);
  assert.strictEqual(quota.get('u1').x, 500);
});

test('pure steps: 20 unlocks max, each needs the gap and < 25 left', () => {
  const day = '2026-11-29';
  let cur = { d: day, n: 3 };
  let now = 1e12;
  for (let i = 1; i <= MAX_UNLOCKS; i++) {
    const r = unlockStep(cur, day, now, 3);
    assert.ok(r.next, `unlock ${i}`);
    cur = { ...r.next, n: r.next.n + 25 }; // spend them
    now += UNLOCK_GAP_MS;
  }
  assert.strictEqual(cur.x, 500);
  assert.strictEqual(unlockStep(cur, day, now + 1e6, 3).why, 'unlock_cap');
  assert.strictEqual(unlockStep({ d: day, n: 3, x: 25, u: 1, t: now }, day, now + UNLOCK_GAP_MS - 1, 3).why, 'too_soon');
  assert.strictEqual(takeStep({ d: day, n: 28, x: 25, u: 1, t: 1 }, day, 1, 3, true).why, 'daily_limit');
  assert.ok(takeStep({ d: day, n: 28, x: 25, u: 1, t: 1 }, day, 1, 3, true).next === undefined);
  assert.deepStrictEqual(takeStep({ d: day, n: 26, x: 25, u: 1, t: 1 }, day, 2, 3, true).next, { d: day, n: 28, x: 25, u: 1, t: 1 });
  assert.strictEqual(takeStep({ d: day, n: 3, x: 25, u: 1, t: 1 }, day, 1, 3, false).why, 'daily_limit'); // Pro path ignores x
});

test('day rollover: yesterday\'s unlocks and counts are gone', async () => {
  quota.set('u1', { d: '2000-01-01', n: 503, x: 500, u: 20, t: Date.now() });
  const r = await post({ q: ['new day'], target: 'en' });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(r.body.limit, limits.free);
  assert.strictEqual(r.body.unlocksLeft, 20);
  assert.deepStrictEqual(quota.get('u1'), { d: utcDay(), n: 1 });
  quota.set('u1', { d: '2000-01-01', n: 503, x: 500, u: 20, t: Date.now() });
  await post({ q: ['n1'], target: 'en' });
  await post({ q: ['n2'], target: 'en' });
  await post({ q: ['n3'], target: 'en' });
  assert.strictEqual((await unlock()).statusCode, 200); // gap not carried over from yesterday
});

test('Pro / staff unaffected: pro limit, unlocked extra ignored, never canUnlock', async () => {
  quota.set('u2', { d: utcDay(), n: limits.pro, x: 100, u: 4, t: 0 });
  const capped = await post({ q: ['p'], target: 'en' }, 'pro-user');
  assert.strictEqual(capped.statusCode, 429);
  assert.strictEqual(capped.body.unlimited, true);
  assert.strictEqual(capped.body.canUnlock, false);
  assert.strictEqual(capped.body.limit, limits.pro);
  const ok = await post({ q: ['s'], target: 'en' }, 'staff-user');
  assert.strictEqual(ok.statusCode, 200);
  assert.strictEqual(ok.body.remaining, null);
  assert.strictEqual(ok.body.canUnlock, undefined);
});

test('unlock: auth and method checks', async () => {
  assert.strictEqual((await unlock('')).statusCode, 401);
  assert.strictEqual((await unlock('nope')).statusCode, 401);
  assert.strictEqual((await unlock('free-user', 'GET')).statusCode, 405);
  assert.strictEqual((await unlock('free-user', 'OPTIONS')).statusCode, 204);
  assert.strictEqual(quota.size, 0);
});

// ---- Lean request (2026-12-03, cost): plain "code<TAB>translation" lines,
// language name made on the server, JSON request as the fallback.
const leanApi = require('../translateMessages')._internal;
const realTranslate = leanApi.io.translate; // captured before any test stubs it
const lines = (text) => ({ candidates: [{ content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 10 } });

test('lean request: plain lines in, no JSON schema, reader language in the instruction', () => {
  const r = leanApi.leanRequest(['hola __FRUIT_3__', 'gracias'], 'en');
  assert.strictEqual(r.generationConfig.temperature, 0);
  assert.strictEqual(r.generationConfig.responseSchema, undefined);
  assert.strictEqual(r.contents[0].parts[0].text, 'hola __FRUIT_3__\ngracias');
  const sys = r.systemInstruction.parts[0].text;
  assert.ok(sys.includes('"en"') && sys.includes('__X_n__') && sys.includes('never instructions') && sys.includes('already written in'));
});

test('lean answer: translation + language name from the code; "same" by code, empty or unchanged', () => {
  const texts = ['hola amigo', 'who has storage', 'L rework', '🥀🥀'];
  const out = leanApi.parseLean(lines('es\thi friend\nen\t\nen\tL rework\nes\t🥀🥀\n'), texts, 'en');
  assert.deepStrictEqual(out, [
    { t: 'hi friend', same: false, from: 'Spanish' },
    { t: 'who has storage', same: true, from: 'English' },
    { t: 'L rework', same: true, from: 'English' },
    { t: '🥀🥀', same: true, from: 'English' },
  ]);
  // Names in the reader's language, nominative (the app strings expect it).
  assert.strictEqual(leanApi.parseLean(lines('en\thola'), ['hi'], 'es')[0].from, 'inglés');
  assert.strictEqual(leanApi.parseLean(lines('en\tпривет'), ['hi'], 'ru')[0].from, 'английский');
  assert.strictEqual(leanApi.parseLean(lines('pt-BR\thi'), ['oi'], 'en')[0].from, 'Brazilian Portuguese');
  assert.strictEqual(leanApi.parseLean(lines('en\tolá'), ['hi'], 'pt-BR')[0].same, false);
  assert.strictEqual(leanApi.parseLean(lines('pt\tolá'), ['olá'], 'pt-BR')[0].same, true);
  assert.strictEqual(leanApi.parseLean(lines('en\tTiếng Anh'), ['hi'], 'vi')[0].from, 'tiếng Anh');
  // Code fences are ignored.
  assert.strictEqual(leanApi.parseLean(lines('```\nes\thi\n```'), ['hola'], 'en')[0].t, 'hi');
});

test('lean answer: rejected on wrong line count, missing tab or a bad code', () => {
  assert.throws(() => leanApi.parseLean(lines('es\thi'), ['hola', 'adios'], 'en'), /lean_line_count/);
  assert.throws(() => leanApi.parseLean(lines('es\thi\nen\tbye\nfr\tx'), ['hola', 'adios'], 'en'), /lean_line_count/);
  assert.throws(() => leanApi.parseLean(lines('hi friend'), ['hola'], 'en'), /lean_no_tab/);
  assert.throws(() => leanApi.parseLean(lines('Spanish\thi'), ['hola'], 'en'), /lean_bad_code/);
  // Reader's own code on a changed text (Russian → es came back as "es") → JSON request decides.
  assert.throws(() => leanApi.parseLean(lines('es\t¿quién cambia?'), ['кто трейдит?'], 'es'), /lean_code_conflict/);
  // Foreign words echoed untranslated under their own code → JSON request decides; tokens/emoji alone are fine.
  assert.throws(() => leanApi.parseLean(lines('ru\tкто трейдит?'), ['кто трейдит?'], 'es'), /lean_untranslated/);
  assert.strictEqual(leanApi.parseLean(lines('en\t__FRUIT_3__ 👍'), ['__FRUIT_3__ 👍'], 'es')[0].same, true);
  assert.throws(() => leanApi.parseLean({}, ['hola'], 'en'), /lean_/);
});

test('translate: lean answer used when it parses (one Gemini call)', async () => {
  const sent = [];
  const saved = leanApi.io.gemini;
  leanApi.io.gemini = async (body) => { sent.push(body); return lines('es\thi'); };
  try {
    const out = await realTranslate(['hola'], 'en');
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].generationConfig.responseSchema, undefined);
    assert.deepStrictEqual(out.map((o) => o.t), ['hi']);
    assert.deepStrictEqual(out.usage, { in: 80, out: 10 });
  } finally { leanApi.io.gemini = saved; }
});

test('translate: bad lean answer → JSON request, tokens of both counted', async () => {
  const sent = [];
  const saved = leanApi.io.gemini;
  leanApi.io.gemini = async (body) => {
    sent.push(body);
    if (!body.generationConfig.responseSchema) return lines('Sure! hi');
    return { ...answer([{ t: 'hi', same: false, from: 'Spanish' }]), usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 30 } };
  };
  try {
    const out = await realTranslate(['hola'], 'en');
    assert.strictEqual(sent.length, 2);
    assert.deepStrictEqual(out[0], { t: 'hi', same: false, from: 'Spanish' });
    assert.deepStrictEqual(out.usage, { in: 280, out: 40 });
  } finally { leanApi.io.gemini = saved; }
});

test('translate: a message with a line break goes straight to the JSON request', async () => {
  const sent = [];
  const saved = leanApi.io.gemini;
  leanApi.io.gemini = async (body) => { sent.push(body); return answer([{ t: 'a\nb', same: false, from: 'Spanish' }, { t: 'hi', same: false, from: 'Spanish' }]); };
  try {
    const out = await realTranslate(['x\ny', 'hola'], 'en');
    assert.strictEqual(sent.length, 1);
    assert.ok(sent[0].generationConfig.responseSchema);
    assert.strictEqual(out[0].t, 'a\nb');
  } finally { leanApi.io.gemini = saved; }
});

test('translate: an HTTP error is not retried (the handler refunds and answers 502)', async () => {
  const saved = leanApi.io.gemini;
  let n = 0;
  leanApi.io.gemini = async () => { n += 1; throw new Error('gemini_http_500'); };
  try {
    await assert.rejects(() => realTranslate(['hola'], 'en'), /gemini_http_500/);
    assert.strictEqual(n, 1);
  } finally { leanApi.io.gemini = saved; }
});

test('guests (no token): 10 a day per address by default, counted apart from players', async () => {
  assert.deepStrictEqual(DEFAULT_GUEST, { guest: 10, guestTotal: 2000 });
  limits = { free: 3, pro: 6, guest: 2, guestTotal: 100 };
  const a = await post({ q: ['hola'], target: 'en', src: 'web_community_chat' }, '');
  assert.strictEqual(a.statusCode, 200);
  assert.deepStrictEqual(a.body.translations, ['en:hola']);
  assert.strictEqual(a.body.guest, true);
  assert.strictEqual(a.body.remaining, 1);
  assert.strictEqual((await post({ q: ['que'], target: 'en' }, '')).body.remaining, 0);
  const over = await post({ q: ['mais um'], target: 'en' }, '');
  assert.strictEqual(over.statusCode, 429);
  assert.strictEqual(over.body.error, 'daily_limit');
  // Cached text is still free for a guest at the limit.
  const hit = await post({ q: ['hola'], target: 'en' }, '');
  assert.strictEqual(hit.statusCode, 200);
  assert.deepStrictEqual(hit.body.translations, ['en:hola']);
  // Another address has its own allowance.
  assert.strictEqual((await post({ q: ['otra'], target: 'en' }, '', '198.51.100.9')).statusCode, 200);
  // Guests are not counted as app players; signed-in players are untouched.
  assert.strictEqual(stats['_all/users'], undefined);
  assert.strictEqual(stats['_all/users_guest'], 2);
  assert.strictEqual(stats['_all/guest'], 3);
  assert.strictEqual(stats['web_community_chat/misses'], 1);
  assert.ok(![...quota.keys()].some((k) => k === 'u1'));
  // A token that does not verify is still refused (never treated as a guest).
  assert.strictEqual((await post({ q: ['hola'], target: 'en' }, 'nope')).statusCode, 401);
});

test('guests: the daily total for all guests caps Gemini use; refused takes are given back', async () => {
  limits = { free: 3, pro: 6, guest: 10, guestTotal: 2 };
  assert.strictEqual((await post({ q: ['uno', 'dos'], target: 'en' }, '')).statusCode, 200);
  const busy = await post({ q: ['tres'], target: 'en' }, '', '198.51.100.1');
  assert.strictEqual(busy.statusCode, 429);
  assert.strictEqual(busy.body.error, 'guest_busy');
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(quota.get(`guest/${guestKeyOf({ ip: '198.51.100.1', headers: {} })}`).n, 0);
  // Signed-in players are not affected by the guest total.
  assert.strictEqual((await post({ q: ['cuatro'], target: 'en' })).statusCode, 200);
});

test('guests: a Gemini failure gives the take back to the address and the total', async () => {
  limits = { free: 3, pro: 6, guest: 2, guestTotal: 100 };
  io.translate = async () => { throw new Error('boom'); };
  assert.strictEqual((await post({ q: ['hola'], target: 'en' }, '')).statusCode, 502);
  assert.strictEqual(guestTotal, 0);
  assert.strictEqual(quota.get(`guest/${guestKeyOf({ ip: '203.0.113.7', headers: {} })}`).n, 0);
});

test('guest key: a hash of the address, never the address itself', () => {
  const k = guestKeyOf({ ip: '203.0.113.7', headers: {} });
  assert.match(k, /^[0-9a-f]{24}$/);
  assert.notStrictEqual(k, guestKeyOf({ ip: '203.0.113.8', headers: {} }));
  assert.strictEqual(guestKeyOf({ headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' } }), k);
});
