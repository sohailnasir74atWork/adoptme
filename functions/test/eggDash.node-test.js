/* eslint-disable no-console */
/**
 * Egg Dash server rules and handlers (functions/_eggDashLogic.js, _eggDashCore.js, eggDash.js).
 * No emulators: Firestore and RTDB are in-memory fakes behind core.io.
 *
 *   node functions/test/eggDash.node-test.js
 */
const assert = require('assert');
const path = require('path');

// firebase-admin is never reached: io is replaced before any call.
const L = require(path.join(__dirname, '..', '_eggDashLogic.js'));
const core = require(path.join(__dirname, '..', '_eggDashCore.js'));
const fns = require(path.join(__dirname, '..', 'eggDash.js'));

// ── fakes ──────────────────────────────────────────────────────────────
function fakeFirestore() {
  const docs = new Map();
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const apply = (cur, data, merge) => {
    const out = merge ? { ...(cur || {}) } : {};
    for (const [k, v] of Object.entries(data)) {
      if (v && v.__inc !== undefined) out[k] = (Number(out[k]) || 0) + v.__inc;
      else out[k] = clone(v);
    }
    return out;
  };
  const ref = (p) => ({
    path: p,
    set: async (data, opt) => { docs.set(p, apply(docs.get(p), data, opt && opt.merge)); },
  });
  const snap = (p) => ({ exists: docs.has(p), data: () => clone(docs.get(p)) });
  return {
    docs,
    collection: (c) => ({ doc: (id) => ref(`${c}/${id}`) }),
    runTransaction: async (fn) => {
      const writes = [];
      let wrote = false;
      const tx = {
        get: async (r) => { assert(!wrote, 'read after write in a transaction'); return snap(r.path); },
        set: (r, data, opt) => { wrote = true; writes.push([r.path, data, opt]); },
      };
      const result = await fn(tx);
      for (const [p, data, opt] of writes) docs.set(p, apply(docs.get(p), data, opt && opt.merge));
      return result;
    },
  };
}
function fakeRtdb() {
  const data = {};
  return {
    data,
    ref: (p) => ({
      transaction: async (fn) => { data[p] = fn(data[p] === undefined ? null : JSON.parse(JSON.stringify(data[p]))); },
    }),
  };
}

let clock = Date.parse('2026-11-27T10:00:00Z');
let fs = fakeFirestore();
let rtdb = fakeRtdb();
let seq = 0;
Object.assign(core.io, {
  fs: () => fs,
  db: () => rtdb,
  increment: (n) => ({ __inc: n }),
  now: () => clock,
  random: () => { seq = (seq * 16807 + 12345) % 2147483647; return (seq % 100000) / 100000; },
  verifyIdToken: async (t) => { if (t === 'good') return { uid: 'u1' }; throw new Error('bad'); },
});
const reset = () => { fs = fakeFirestore(); rtdb = fakeRtdb(); seq = 7; clock = Date.parse('2026-11-27T10:00:00Z'); };
const code = async (p) => { try { await p; return 'ok'; } catch (e) { return e.code || e.message; } };

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// ── logic ──────────────────────────────────────────────────────────────
test('eggRarity is deterministic and close to 60/28/10/2', () => {
  const n = { common: 0, uncommon: 0, rare: 0, legendary: 0 };
  for (let s = 1; s <= 500; s++) for (let i = 0; i < L.MAX_SPAWNS; i++) n[L.eggRarity(s * 7919, i)]++;
  const total = 500 * L.MAX_SPAWNS;
  assert(Math.abs(n.common / total - 0.6) < 0.02, JSON.stringify(n));
  assert(Math.abs(n.uncommon / total - 0.28) < 0.02, JSON.stringify(n));
  assert(Math.abs(n.rare / total - 0.10) < 0.015, JSON.stringify(n));
  assert(Math.abs(n.legendary / total - 0.02) < 0.006, JSON.stringify(n));
  assert.strictEqual(L.eggRarity(123456, 5), L.eggRarity(123456, 5));
});

test('cleanIndexes refuses duplicates, out of range, too many, non-integers', () => {
  assert.deepStrictEqual(L.cleanIndexes([0, 3, 39], 14), [0, 3, 39]);
  assert.deepStrictEqual(L.cleanIndexes(undefined, 14), []);
  assert.strictEqual(L.cleanIndexes([1, 1], 14), null);
  assert.strictEqual(L.cleanIndexes([40], 14), null);
  assert.strictEqual(L.cleanIndexes([-1], 14), null);
  assert.strictEqual(L.cleanIndexes([1.5], 14), null);
  assert.strictEqual(L.cleanIndexes('1', 14), null);
  assert.strictEqual(L.cleanIndexes(Array.from({ length: 15 }, (_, i) => i), 14), null);
});

test('pen earns by rarity, stops at 24 h, never takes away', () => {
  const now = 1e12;
  const pen = { pets: [{ p: 'chick', r: 'common', at: 0 }, { p: 'dragon', r: 'legendary', at: 0 }], bank: 0, at: now };
  assert.strictEqual(L.penRate(pen.pets), 90);
  assert.strictEqual(L.settlePen(pen, now + 10 * L.HOUR).bank, 900);
  assert.strictEqual(L.settlePen(pen, now + 100 * L.HOUR).bank, 90 * 24);
  const over = { ...pen, pets: [pen.pets[0]], bank: 5000 };
  assert.strictEqual(L.settlePen(over, now + L.HOUR).bank, 5000);
  assert.deepStrictEqual(L.collectAmount({ bank: 2160 }, false), { whole: 2, stars: 2, bank: 160 });
  assert.deepStrictEqual(L.collectAmount({ bank: 2160 }, true), { whole: 2, stars: 4, bank: 160 });
});

test('the pen keeps the 6 rarest (newest first among equals)', () => {
  const pen = { pets: ['chick', 'bunny', 'puppy', 'kitten', 'chick', 'fox'].map((p, k) => ({ p, r: L.petById(p).r, at: k })), bank: 0, at: 0 };
  const r = L.addToPen(pen, ['dragon', 'chick'], 100);
  assert.deepStrictEqual(r.kept, [true, true]);
  assert.strictEqual(r.pen.pets.length, 6);
  assert.strictEqual(r.pen.pets[0].p, 'dragon');
  assert.strictEqual(r.pen.pets[1].p, 'fox');
  const full = { pets: Array.from({ length: 6 }, (_, k) => ({ p: 'unicorn', r: 'legendary', at: k })), bank: 0, at: 0 };
  assert.deepStrictEqual(L.addToPen(full, ['chick'], 100).kept, [false]);
});

test('guardian rotates by UTC day; runs = 2 free (Pro 3) + up to 2 videos', () => {
  const d0 = Date.parse('2026-11-27T00:00:00Z');
  const seen = new Set();
  for (let k = 0; k < 5; k++) seen.add(L.guardianFor(d0 + k * 24 * L.HOUR));
  assert.strictEqual(seen.size, 5);
  assert.strictEqual(L.guardianFor(d0 + 1000), L.guardianFor(d0 + 23 * L.HOUR));
  const t = { runs: 0, ads: 0 };
  assert.strictEqual(L.runsLeft(t, false), 2);
  assert.strictEqual(L.runsLeft(t, true), 3);
  assert.strictEqual(L.runsLeft({ runs: 2, ads: 5 }, false), 2);
});

// ── handlers ───────────────────────────────────────────────────────────
const uid = 'u1';
const start = (isPro = false) => core.startRun({ uid, body: { isPro } });
const finish = (ticket, banked, dropped) => core.finishRun({ uid, body: { ticket, banked, dropped } });

test('a run: ticket → 38 s+ → hatched pets in the pen, counted for the Big Egg', async () => {
  reset();
  const s = await start();
  assert(s.ticket && s.seed > 0);
  assert.strictEqual(s.state.runsLeft, 1);
  clock += 45e3;
  const r = await finish(s.ticket, [0, 1, 2, 3], [5]);
  assert.strictEqual(r.eggs, 4);
  assert.strictEqual(r.hatched.length, 4);
  r.hatched.forEach((h, k) => assert.strictEqual(h.r, L.eggRarity(s.seed, k)));
  assert.strictEqual(r.state.pen.pets.length, 4);
  assert.strictEqual(r.state.bigEgg.mine, 4);
  assert.strictEqual(r.state.bigEgg.eggs, 4);
  assert.strictEqual(fs.docs.get('eggdash_days/2026-11-27').eggs, 4);
  assert.strictEqual(r.state.dex.length, new Set(r.hatched.map((h) => h.p)).size);
  // The ticket pays once.
  assert.strictEqual(await code(finish(s.ticket, [6], [])), 'no_round');
});

test('too fast, bad lists and expired tickets pay nothing and are used up', async () => {
  reset();
  let s = await start();
  clock += 10e3;
  assert.strictEqual(await code(finish(s.ticket, [0], [])), 'too_fast');
  assert.strictEqual(await code(finish(s.ticket, [0], [])), 'no_round');
  s = await start();
  clock += 45e3;
  assert.strictEqual(await code(finish(s.ticket, [0, 1], [1])), 'bad_run');
  assert.strictEqual(await code(finish('nope', [0], [])), 'no_round');
  assert.strictEqual(fs.docs.get('eggdash_players/u1').pen, undefined);
});

test('runs run out; a video adds one (max 2); Pro gets 3', async () => {
  reset();
  await start(); await start();
  assert.strictEqual(await code(start()), 'capped');
  const a = await core.rewardRun({ uid, body: {} });
  assert.strictEqual(a.state.runsLeft, 1);
  assert.strictEqual(a.state.adRunsLeft, 1);
  await start();
  await core.rewardRun({ uid, body: {} });
  assert.strictEqual(await code(core.rewardRun({ uid, body: {} })), 'capped');
  await start();
  assert.strictEqual(await code(start()), 'capped');
  // Next UTC day: fresh runs.
  clock += 24 * L.HOUR;
  assert.strictEqual((await start(true)).state.runsLeft, 2);
});

test('collect pays whole stars into users/{uid}/dailyStars, 2× once a day, keeps old balance', async () => {
  reset();
  rtdb.data['users/u1/dailyStars'] = { totalStarsEarned: 7, currentDay: 3 };
  const s = await start();
  clock += 45e3;
  await finish(s.ticket, [0, 1, 2, 3, 4, 5], []);
  assert.strictEqual(await code(core.collectPen({ uid, body: {} })), 'nothing');
  clock += 20 * L.HOUR;
  const c = await core.collectPen({ uid, body: { double: true } });
  assert(c.stars >= 2 && c.stars % 2 === 0, String(c.stars));
  assert.strictEqual(rtdb.data['users/u1/dailyStars'].starBalance, 7 + c.stars);
  assert.strictEqual(rtdb.data['users/u1/dailyStars'].currentDay, 3);
  clock += 20 * L.HOUR; // still the next day? 2026-11-28T…: doubles reset
  const c2 = await core.collectPen({ uid, body: { double: true } });
  assert(c2.doubled);
  assert.strictEqual(await code(core.collectPen({ uid, body: { double: true } })), 'capped');
});

test('rescue: the dropped eggs of the last run hatch once, within 15 min', async () => {
  reset();
  const s = await start();
  clock += 45e3;
  await finish(s.ticket, [0], [3, 4]);
  const r = await core.rescueRun({ uid, body: { ticket: s.ticket } });
  assert.strictEqual(r.eggs, 2);
  assert.strictEqual(r.hatched[0].r, L.eggRarity(s.seed, 3));
  assert.strictEqual(await code(core.rescueRun({ uid, body: { ticket: s.ticket } })), 'done');
  const s2 = await start();
  clock += 45e3;
  await finish(s2.ticket, [0], [1]);
  clock += 16 * 60e3;
  assert.strictEqual(await code(core.rescueRun({ uid, body: { ticket: s2.ticket } })), 'expired');
  const s3 = (await core.rewardRun({ uid, body: {} }), await start());
  clock += 45e3;
  await finish(s3.ticket, [0], []);
  assert.strictEqual(await code(core.rescueRun({ uid, body: { ticket: s3.ticket } })), 'nothing');
});

test('Big Egg: helpers get 3 stars once when it hatches (today or yesterday)', async () => {
  reset();
  const s = await start();
  clock += 45e3;
  await finish(s.ticket, [0, 1], []);
  let st = await core.getState({ uid, body: {} });
  assert.strictEqual(st.bigEggStars, 0);
  fs.docs.set('eggdash_days/2026-11-27', { eggs: L.BIG_EGG_GOAL + 3 });
  clock += 14 * L.HOUR; // next UTC day
  st = await core.getState({ uid, body: {} });
  assert.strictEqual(st.bigEggStars, L.BIG_EGG_STARS);
  assert.strictEqual(rtdb.data['users/u1/dailyStars'].starBalance, L.BIG_EGG_STARS);
  st = await core.getState({ uid, body: {} });
  assert.strictEqual(st.bigEggStars, 0);
  assert.strictEqual(st.state.bigEgg.eggs, 0); // a new day, a new Big Egg
});

test('HTTPS wrapper: POST only, token required, errors are codes', async () => {
  reset();
  const call = async (method, auth, body) => {
    let status = 0; let json = null;
    const res = { status: (s) => { status = s; return { json: (j) => { json = j; } }; } };
    await fns._internal.handleRequest(core.startRun, { method, headers: { authorization: auth }, body }, res);
    return [status, json];
  };
  assert.deepStrictEqual(await call('GET', 'Bearer good', {}), [405, { error: 'generic' }]);
  assert.deepStrictEqual(await call('POST', '', {}), [401, { error: 'sign_in' }]);
  assert.deepStrictEqual(await call('POST', 'Bearer bad', {}), [401, { error: 'sign_in' }]);
  assert.strictEqual((await call('POST', 'Bearer good', {}))[0], 200);
  await call('POST', 'Bearer good', {});
  assert.deepStrictEqual(await call('POST', 'Bearer good', {}), [400, { error: 'capped' }]);
  assert.deepStrictEqual(Object.keys(fns).sort(), ['eggDashCollect', 'eggDashFinish', 'eggDashRescue', 'eggDashRewarded', 'eggDashStart', 'eggDashState']);
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`  ✓ ${name}`); } catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e && e.stack}`); }
  }
  console.log(`${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
