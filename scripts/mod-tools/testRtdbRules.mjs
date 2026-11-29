// RTDB rules test for the mod-tools changes in database.rules.json
// (banned_users_by_email / banned_devices limits for MOD / JMD, mod_warnings).
// Runs against the Realtime Database emulator over REST, no extra packages:
//
//   JAVA_HOME=/opt/homebrew/opt/openjdk@23 firebase emulators:exec --only database \
//     --project demo-modrules "node scripts/mod-tools/testRtdbRules.mjs"
//
// Users authenticate with unsigned ID tokens (the emulator does not check
// signatures). The rules file is loaded from this checkout.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST || '127.0.0.1:9000';
const NS = 'demo-modrules-default-rtdb';
let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) pass++; else { fail++; console.log('FAIL', msg); } };

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (uid, extra = {}) => `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
  iss: 'https://securetoken.google.com/demo-modrules', aud: 'demo-modrules', sub: uid, user_id: uid,
  iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600,
  email: `${uid.toLowerCase()}@x.com`, email_verified: false, firebase: { sign_in_provider: 'password' }, ...extra,
})}.`;

const base = (p, uid) => `http://${HOST}/${p}.json?ns=${NS}${uid && uid !== 'owner' ? `&auth=${token(uid)}` : ''}`;

const req = async (method, p, body, uid) => {
  const headers = { 'Content-Type': 'application/json' };
  if (uid === 'owner') headers.Authorization = 'Bearer owner';
  const r = await fetch(base(p, uid), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return r.status;
};
const put = (p, body, uid) => req('PUT', p, body, uid);
const post = (p, body, uid) => req('POST', p, body, uid);
const del = (p, uid) => req('DELETE', p, undefined, uid);
const get = (p, uid) => req('GET', p, undefined, uid);

// rules + seed
const rules = fs.readFileSync(path.join(ROOT, 'database.rules.json'), 'utf8');
const rr = await fetch(`http://${HOST}/.settings/rules.json?ns=${NS}`, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: rules });
if (rr.status !== 200) { console.log('could not load rules', rr.status, await rr.text()); process.exit(1); }
await put('users', {
  ADM: { admin: true }, M1: { isModerator: true }, J1: { isBabyMod: true }, P1: {}, P2: {},
}, 'owner');

const now = Date.now();
const rec = (o = {}) => ({ strikeCount: 0, bannedUntil: now + 30 * 60000, reason: 'Spam after a warning', bannedAt: now,
  userId: 'P1', displayName: 'P1', email: 'p1@x.com', bannedBy: 'M1', ...o });
const KEY = 'banned_users_by_email/p1@x(dot)com';
const DEV = 'banned_devices/dev-p1';

// ── banned_users_by_email ──────────────────────────────────────────────
ok(await put(KEY, rec(), 'M1') === 200, 'MOD mute with a reason');
ok(await put(KEY, rec({ reason: 'ok' }), 'M1') !== 200, 'MOD: reason under 3 characters refused');
ok(await put(KEY, rec({ reason: null }), 'M1') !== 200, 'MOD: no reason refused');
ok(await put(KEY, rec({ strikeCount: 1, bannedUntil: now + 12 * 3600000 }), 'M1') === 200, 'MOD strike 1');
ok(await put(KEY, rec({ strikeCount: 2, bannedUntil: now + 24 * 3600000 }), 'M1') === 200, 'MOD strike 2');
ok(await put(KEY, rec({ strikeCount: 3, bannedUntil: 'permanent' }), 'M1') !== 200, 'MOD: permanent refused');
ok(await put(KEY, rec({ strikeCount: 3, bannedUntil: now + 3600000 }), 'M1') !== 200, 'MOD: strike 3 refused');
ok(await put(KEY, rec({ bannedUntil: 'permanent' }), 'M1') !== 200, 'MOD: permanent without strikes refused');
ok(await put(KEY, rec({ strikeCount: 3, bannedUntil: 'permanent', reason: '' }), 'ADM') === 200, 'admin may ban permanently (no reason rule for admins)');
ok(await del(KEY, 'M1') === 200, 'MOD can still lift a record');
ok(await put(KEY, rec({ bannedUntil: now + 120 * 60000 }), 'J1') === 200, 'JMD mute 2 h');
ok(await put(KEY, rec({ bannedUntil: now + 3 * 3600000 }), 'J1') !== 200, 'JMD: over 2 h refused');
ok(await put(KEY, rec({ strikeCount: 1, bannedUntil: now + 12 * 3600000 }), 'J1') !== 200, 'JMD: 12 h strike refused');
ok(await put(KEY, rec({ reason: 'x' }), 'J1') !== 200, 'JMD: reason required');
ok(await put(KEY, rec(), 'P2') !== 200, 'players cannot write');
ok(await put('banned_users_by_email/m1@x(dot)com', rec({ userId: 'M1', email: 'm1@x.com' }), 'J1') !== 200, 'staff targets still protected');

// ── banned_devices (same limits) ───────────────────────────────────────
ok(await put(DEV, { bannedUntil: now + 30 * 60000, reason: 'Spam after a warning', strikeCount: 0, userId: 'P1' }, 'M1') === 200, 'MOD device mirror');
ok(await put(DEV, { bannedUntil: 'permanent', reason: 'Spam after a warning', strikeCount: 3, userId: 'P1' }, 'M1') !== 200, 'MOD: permanent device ban refused');
ok(await put(DEV, { bannedUntil: 'permanent', reason: 'Scam', strikeCount: 3, userId: 'P1' }, 'ADM') === 200, 'admin device ban');

// ── mod_warnings ───────────────────────────────────────────────────────
const W = { reason: 'Please stop spamming the trade chat', at: { '.sv': 'timestamp' }, byName: 'Mod One' };
ok(await post('mod_warnings/P1', W, 'M1') === 200, 'MOD warns a player');
ok(await post('mod_warnings/P1', W, 'J1') === 200, 'JMD warns a player');
ok(await post('mod_warnings/P1', W, 'P2') !== 200, 'players cannot warn');
ok(await post('mod_warnings/M1', W, 'M1') !== 200, 'not yourself');
ok(await post('mod_warnings/P1', { ...W, reason: 'no' }, 'M1') !== 200, 'reason >= 3');
ok(await post('mod_warnings/P1', { ...W, at: now - 100000 }, 'M1') !== 200, 'at must be the server time');
ok(await post('mod_warnings/P1', { ...W, extra: 1 }, 'M1') !== 200, 'no extra fields');
ok(await get('mod_warnings/P1', 'P1') === 200, 'the player reads their warnings');
ok(await get('mod_warnings/P1', 'P2') !== 200, 'others cannot read them');
ok(await get('mod_warnings/P1', 'M1') !== 200, 'mods cannot read them back');
ok(await del('mod_warnings/P1', 'P2') !== 200, 'others cannot delete');
ok(await put('mod_warnings/P1', { x: W }, 'P1') !== 200, 'the player cannot write');
ok(await del('mod_warnings/P1', 'P1') === 200, 'the player clears them after reading');

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
