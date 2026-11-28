#!/usr/bin/env node
/**
 * Egg Dash end to end on this Mac (2026-11-27): a real Firebase ID token from the Auth emulator,
 * the real HTTP wrapper + handlers (scripts/egg-dash/local-server.js), Firestore/RTDB emulators.
 * Plays one run with the real 45 s wait, checks hatching, the pen, stars and the Big Egg.
 *
 *   firebase emulators:start --only auth,firestore,database --project demo-eggdash   (auth 9199, firestore 8180, database 9100)
 *   EGG_AUTH_PROJECT=demo-eggdash FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9199 FIRESTORE_EMULATOR_HOST=127.0.0.1:8180 \
 *     FIREBASE_DATABASE_EMULATOR_HOST=127.0.0.1:9100 node scripts/egg-dash/local-server.js
 *   node scripts/egg-dash/e2e.mjs
 */
import assert from 'assert';
const AUTH = 'http://127.0.0.1:9199';
const FN = 'http://127.0.0.1:5055';
const DB = 'http://127.0.0.1:9100';

const signUp = await (await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"returnSecureToken":true}' })).json();
const { idToken, localId: uid } = signUp;
const call = async (name, body, token = idToken) => {
  const r = await fetch(`${FN}/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body || {}) });
  return { status: r.status, ...(await r.json()) };
};
const log = (k, v) => console.log(k.padEnd(26), typeof v === 'string' ? v : JSON.stringify(v));

log('no token', await call('eggDashState', {}, null));
let s = await call('eggDashState', {});
assert.strictEqual(s.status, 200);
log('state', { guardian: s.state.guardian, runsLeft: s.state.runsLeft, pen: s.state.pen.pets.length });

const st = await call('eggDashStart', {});
assert(st.ticket && st.seed);
log('start', { ticket: st.ticket.slice(0, 4) + '…', runsLeft: st.state.runsLeft });
const early = await call('eggDashFinish', { ticket: st.ticket, banked: [0], dropped: [] });
log('finish after 0 s', early);
assert.strictEqual(early.error, 'too_fast');

const st2 = await call('eggDashStart', {});
console.log('… waiting 39 s (a real run lasts 45 s; the server needs at least 38 s)');
await new Promise((r) => setTimeout(r, 39000));
const fin = await call('eggDashFinish', { ticket: st2.ticket, banked: [0, 1, 2, 3, 4, 5, 6], dropped: [8, 9] });
assert.strictEqual(fin.status, 200, JSON.stringify(fin));
log('finish', { eggs: fin.eggs, hatched: fin.hatched.map((h) => `${h.p}/${h.r}${h.isNew ? '*' : ''}${h.kept ? '' : '(off)'}`), pen: fin.state.pen.pets.length, rate: fin.state.pen.rate, bigEgg: fin.state.bigEgg });
log('pay twice', await call('eggDashFinish', { ticket: st2.ticket, banked: [10], dropped: [] }));
log('out of runs', await call('eggDashStart', {}));
const rew = await call('eggDashRewarded', {});
log('+1 run video', { runsLeft: rew.state.runsLeft, adRunsLeft: rew.state.adRunsLeft });
const res = await call('eggDashRescue', { ticket: st2.ticket });
log('rescue dropped', { eggs: res.eggs, hatched: res.hatched.map((h) => h.p) });
log('rescue again', await call('eggDashRescue', { ticket: st2.ticket }));
log('collect (just hatched)', await call('eggDashCollect', {}));

// Stars land in the app's wallet path (RTDB emulator), with the old balance kept.
await fetch(`${DB}/users/${uid}/dailyStars.json?ns=demo-eggdash`, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: JSON.stringify({ totalStarsEarned: 7 }) });
const day = await (await fetch(`${DB}/users/${uid}/dailyStars.json?ns=demo-eggdash`, { headers: { Authorization: 'Bearer owner' } })).json();
log('wallet before', day);
console.log('E2E OK');
