/**
 * Guest translation quota (2026-12-10) against the RTDB emulator: the real
 * io.guestReserve / io.guestTotal / io.guestRefund transactions.
 *
 *   JAVA_HOME=/opt/homebrew/opt/openjdk@24 firebase emulators:exec --only database \
 *     --project demo-adoptme 'node functions/test/translateGuest.emulator.js'
 */
const assert = require('assert');
const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp({ projectId: 'demo-adoptme', databaseURL: 'http://127.0.0.1:9000?ns=demo-adoptme' });
const { io, GUEST_QUOTA } = require('../translateMessages')._internal;

(async () => {
  const db = admin.database();
  await db.ref(GUEST_QUOTA).set({ '2026-12-07': { _total: 5, a: { d: '2026-12-07', n: 5 } } });
  const day = '2026-12-10';
  // Per address: 2 allowed, the third refused.
  assert.strictEqual((await io.guestReserve('k1', day, 1, 2)).ok, true);
  const r2 = await io.guestReserve('k1', day, 1, 2);
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(r2.q.n, 2);
  assert.strictEqual((await io.guestReserve('k1', day, 1, 2)).ok, false);
  // Day total: cap 3.
  assert.strictEqual((await io.guestTotal(day, 2, 3)).ok, true);
  assert.strictEqual((await io.guestTotal(day, 2, 3)).ok, false);
  assert.strictEqual((await io.guestTotal(day, 1, 3)).ok, true);
  assert.strictEqual((await db.ref(`${GUEST_QUOTA}/${day}/_total`).get()).val(), 3);
  // Refund gives back to both.
  await io.guestRefund('k1', day, 1);
  assert.strictEqual((await db.ref(`${GUEST_QUOTA}/${day}/k1/n`).get()).val(), 1);
  assert.strictEqual((await db.ref(`${GUEST_QUOTA}/${day}/_total`).get()).val(), 2);
  // Cap 0 on a fresh day = guests off.
  assert.strictEqual((await io.guestTotal('2026-12-11', 1, 0)).ok, false);
  assert.strictEqual((await db.ref(`${GUEST_QUOTA}/2026-12-11`).get()).val(), null);
  // The first take of a day removed earlier days.
  await new Promise((r) => setTimeout(r, 500));
  assert.strictEqual((await db.ref(`${GUEST_QUOTA}/2026-12-07`).get()).val(), null);
  console.log('translateGuest.emulator: all checks passed');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
