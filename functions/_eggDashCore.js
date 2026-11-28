/**
 * _eggDashCore.js — Egg Dash reads and writes (2026-11-27).
 * Rules in _eggDashLogic.js; HTTPS wiring in eggDash.js.
 *
 *   Firestore eggdash_players/{uid}  { uid,
 *       today { day, runs, ads, doubles, eggs, best },   (UTC day counters)
 *       round { id, seed, at } | null,                    (the open run ticket)
 *       lastRun { id, seed, dropped[], at, rescued } | null,
 *       pen { pets[{p, r, at}], bank (milli-stars), at },
 *       dex[] (pet ids ever hatched), totalEggs,
 *       help { 'YYYY-MM-DD': { n, claimed } }, updatedAt }
 *   Firestore eggdash_days/{day}     { eggs }   (the shared Big Egg)
 * Neither has a rule in firestore.rules, so no client can read or write
 * them: the app only ever sees what these functions answer.
 *
 * Stars go to RTDB users/{uid}/dailyStars/starBalance (the app's one star
 * wallet, Code/Engagement/starUtils.js), in a transaction that keeps the old
 * "seed starBalance from totalStarsEarned" migration intact. Ticket checks,
 * counters and the pen change in one Firestore transaction; the star grant
 * and the Big Egg counter follow it.
 */

const admin = require('firebase-admin');
const L = require('./_eggDashLogic');

if (!admin.apps.length) admin.initializeApp();

const io = {
  db: () => admin.database(),
  fs: () => admin.firestore(),
  increment: (n) => admin.firestore.FieldValue.increment(n),
  verifyIdToken: (token) => admin.auth().verifyIdToken(token),
  now: () => Date.now(),
  random: () => Math.random(),
};

class EggDashError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.code = code;
    this.status = status;
  }
}
const fail = (code, status) => { throw new EggDashError(code, status); };

const players = () => io.fs().collection('eggdash_players');
const days = () => io.fs().collection('eggdash_days');
const isPro = (body) => body && body.isPro === true;

/** Writes the whole record (not merge: a merge would keep old help days forever). Returns it. */
function save(tx, ref, d, fields) {
  const next = { ...d, ...fields };
  tx.set(ref, next);
  return next;
}

/** Add stars to the app's wallet. */
async function grantStars(uid, n) {
  if (!(n > 0)) return;
  await io.db().ref(`users/${uid}/dailyStars`).transaction((cur) => {
    const c = cur && typeof cur === 'object' ? cur : {};
    // starUtils.getStarBalance seeds starBalance from totalStarsEarned the
    // first time; do the same here so an old balance is not lost.
    const base = c.starBalance !== undefined ? Number(c.starBalance) || 0 : Number(c.totalStarsEarned) || 0;
    return { ...c, starBalance: base + n };
  });
}

/** Reads the player and the Big Egg days we may need, inside a transaction. */
async function readAll(tx, uid, now) {
  const ref = players().doc(uid);
  const snap = await tx.get(ref);
  const d = snap.exists ? snap.data() : {};
  const help = L.trimHelp(d.help, now);
  const dayIds = [...new Set([L.isoDay(now), ...Object.keys(help)])];
  const daySnaps = await Promise.all(dayIds.map((id) => tx.get(days().doc(id))));
  const eggsOn = {};
  dayIds.forEach((id, k) => { eggsOn[id] = daySnaps[k].exists ? Number(daySnaps[k].data().eggs) || 0 : 0; });
  return { ref, d: { ...d, help }, eggsOn };
}

/** Big Egg days this player helped that have hatched and are not paid yet → stars, help marked. */
function claimBigEgg(help, eggsOn) {
  let stars = 0;
  const next = { ...help };
  for (const [day, v] of Object.entries(help)) {
    if (v.n > 0 && !v.claimed && (eggsOn[day] || 0) >= L.BIG_EGG_GOAL) {
      next[day] = { ...v, claimed: true };
      stars += L.BIG_EGG_STARS;
    }
  }
  return { help: next, stars };
}

const view = (d, now, body, eggsOn, bigEggAdd = 0) => L.stateView(d, now, isPro(body), (eggsOn[L.isoDay(now)] || 0) + bigEggAdd);

/** eggDashState { isPro } → { state, bigEggStars } (pays a hatched Big Egg the player helped). */
async function getState({ uid, body }) {
  const now = io.now();
  const out = await io.fs().runTransaction(async (tx) => {
    const { ref, d, eggsOn } = await readAll(tx, uid, now);
    const claim = claimBigEgg(d.help, eggsOn);
    const next = { ...d, help: claim.help };
    if (claim.stars) save(tx, ref, next, { uid, updatedAt: now });
    const state = view(next, now, body, eggsOn);
    if (claim.stars) state.bigEgg.rewarded = true;
    return { state, bigEggStars: claim.stars };
  });
  await grantStars(uid, out.bigEggStars);
  return out;
}

/** eggDashStart { isPro } → { ticket, seed, guardian, state } — spends one of today's runs. */
async function startRun({ uid, body }) {
  const now = io.now();
  return io.fs().runTransaction(async (tx) => {
    const { ref, d, eggsOn } = await readAll(tx, uid, now);
    const t = L.today(d.today, now);
    if (L.runsLeft(t, isPro(body)) <= 0) fail('capped');
    const round = { id: L.newTicket(io.random), seed: L.newSeed(io.random), at: now };
    const next = { ...d, today: { ...t, runs: t.runs + 1 }, round };
    save(tx, ref, next, { uid, updatedAt: now });
    return { ticket: round.id, seed: round.seed, guardian: L.guardianFor(now), state: view(next, now, body, eggsOn) };
  });
}

/** Hatch eggs (spawn numbers of this seed) into the pen. Returns the new record fields + the hatch list. */
function hatchInto(d, seed, idx, now) {
  const pen = L.settlePen(L.cleanPen(d.pen, now), now);
  const pets = idx.map((i) => L.hatch(L.eggRarity(seed, i), io.random));
  const placed = L.addToPen(pen, pets, now);
  const dex = (Array.isArray(d.dex) ? d.dex : []).filter((id) => L.PET_IDS.includes(id));
  const hatched = pets.map((p, k) => {
    const isNew = !dex.includes(p);
    if (isNew) dex.push(p);
    return { p, r: L.petById(p).r, isNew, kept: placed.kept[k] };
  });
  const day = L.isoDay(now);
  const help = { ...d.help, [day]: { n: ((d.help[day] && d.help[day].n) || 0) + idx.length, claimed: !!(d.help[day] && d.help[day].claimed) } };
  return { pen: placed.pen, dex, help, totalEggs: (Number(d.totalEggs) || 0) + idx.length, hatched };
}

/** eggDashFinish { ticket, banked[], dropped[], isPro } → { eggs, dropped, hatched[], state } */
async function finishRun({ uid, body }) {
  const now = io.now();
  const ticket = String(body.ticket || '');
  const out = await io.fs().runTransaction(async (tx) => {
    const { ref, d, eggsOn } = await readAll(tx, uid, now);
    const problem = L.runProblem(d.round, ticket, now);
    if (problem === 'no_round') fail('no_round');
    // A ticket pays once: cleared in this same transaction, also when refused.
    if (problem) { save(tx, ref, d, { round: null, updatedAt: now }); return { error: problem }; }
    const banked = L.cleanIndexes(body.banked, L.MAX_BANKED);
    const dropped = L.cleanIndexes(body.dropped, L.MAX_DROPPED);
    if (!banked || !dropped || dropped.some((i) => banked.includes(i))) {
      save(tx, ref, d, { round: null, updatedAt: now });
      return { error: 'bad_run' };
    }
    const seed = Number(d.round.seed);
    const h = hatchInto(d, seed, banked, now);
    const t = L.today(d.today, now);
    const nextToday = { ...t, eggs: t.eggs + banked.length, best: Math.max(t.best, banked.length) };
    const lastRun = { id: ticket, seed, dropped, at: now, rescued: false };
    const fields = { uid, round: null, lastRun, pen: h.pen, dex: h.dex, help: h.help, totalEggs: h.totalEggs, today: nextToday, updatedAt: now };
    const next = save(tx, ref, d, fields);
    return { eggs: banked.length, dropped: dropped.length, hatched: h.hatched, state: view(next, now, body, eggsOn, banked.length) };
  });
  if (out.error) fail(out.error);
  if (out.eggs > 0) await days().doc(L.isoDay(now)).set({ eggs: io.increment(out.eggs) }, { merge: true });
  return out;
}

/** eggDashRescue { ticket, isPro } → { eggs, hatched[], state } — the eggs dropped in that run, once, after a video. */
async function rescueRun({ uid, body }) {
  const now = io.now();
  const ticket = String(body.ticket || '');
  const out = await io.fs().runTransaction(async (tx) => {
    const { ref, d, eggsOn } = await readAll(tx, uid, now);
    const r = d.lastRun;
    if (!r || r.id !== ticket) fail('no_round');
    if (r.rescued) fail('done');
    if (now - Number(r.at) > L.RESCUE_WINDOW_MS) fail('expired');
    const idx = L.cleanIndexes(r.dropped, L.MAX_DROPPED) || [];
    if (!idx.length) fail('nothing');
    const h = hatchInto(d, Number(r.seed), idx, now);
    const t = L.today(d.today, now);
    const fields = { uid, lastRun: { ...r, rescued: true }, pen: h.pen, dex: h.dex, help: h.help, totalEggs: h.totalEggs, today: { ...t, eggs: t.eggs + idx.length }, updatedAt: now };
    save(tx, ref, d, fields);
    return { eggs: idx.length, hatched: h.hatched, state: view({ ...d, ...fields }, now, body, eggsOn, idx.length) };
  });
  await days().doc(L.isoDay(now)).set({ eggs: io.increment(out.eggs) }, { merge: true });
  return out;
}

/** eggDashCollect { double, isPro } → { stars, doubled, state } — the pen's whole stars into the wallet. */
async function collectPen({ uid, body }) {
  const now = io.now();
  const double = body.double === true;
  const out = await io.fs().runTransaction(async (tx) => {
    const { ref, d, eggsOn } = await readAll(tx, uid, now);
    const pen = L.settlePen(L.cleanPen(d.pen, now), now);
    const t = L.today(d.today, now);
    if (double && t.doubles >= L.DOUBLES_PER_DAY) fail('capped');
    const c = L.collectAmount(pen, double);
    if (c.whole < 1) fail('nothing');
    const fields = { uid, pen: { ...pen, bank: c.bank }, today: double ? { ...t, doubles: t.doubles + 1 } : t, updatedAt: now };
    save(tx, ref, d, fields);
    return { stars: c.stars, doubled: double, state: view({ ...d, ...fields }, now, body, eggsOn) };
  });
  await grantStars(uid, out.stars);
  return out;
}

/** eggDashRewarded { isPro } → { state } — one more run today (after a video; Pro without one). */
async function rewardRun({ uid, body }) {
  const now = io.now();
  return io.fs().runTransaction(async (tx) => {
    const { ref, d, eggsOn } = await readAll(tx, uid, now);
    const t = L.today(d.today, now);
    if (t.ads >= L.AD_RUNS_MAX) fail('capped');
    const nextToday = { ...t, ads: t.ads + 1 };
    save(tx, ref, d, { uid, today: nextToday, updatedAt: now });
    return { state: view({ ...d, today: nextToday }, now, body, eggsOn) };
  });
}

module.exports = { io, EggDashError, grantStars, claimBigEgg, getState, startRun, finishRun, rescueRun, collectPen, rewardRun };
