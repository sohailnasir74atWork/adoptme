// PGlite test of supabase/066_mod_tools_steps.sql on top of 029 / 030 /
// 038 / 039 / 046 (mod_actions, staff helpers).
//
//   node scripts/mod-tools/test066.mjs
//
// Walks: the new actions (warn / delete / ban_request) and their
// constraints, mod_steps_for_user, ban requests (create rules, RLS on the
// table, admin list / decide, the actor's own list), and the new
// mod_leaderboard columns.
import { PGlite } from '/Volumes/Sohail/cloud functions/ROBLOX/node_modules/@electric-sql/pglite/dist/index.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const sql = (f) => fs.readFileSync(path.join(ROOT, 'supabase', f), 'utf8');

const db = new PGlite();
let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; } else { fail++; console.log('FAIL', msg); } };
const q = async (s, p) => (await db.query(s, p)).rows;
const one = async (s, p) => (await q(s, p))[0];
const as = async (uid) => db.query(`select set_config('test.uid', $1, false)`, [uid || '']);
const rpc = async (fn, args = [], uid = 'M1') => {
  await as(uid);
  const ph = args.map((_, i) => `$${i + 1}`).join(',');
  return (await one(`select public.${fn}(${ph}) as r`, args)).r;
};
const rpcErr = async (fn, args = [], uid = 'M1') => {
  try { await rpc(fn, args, uid); return null; } catch (e) { return e.message; }
};
const errOf = async (s, p) => { try { await q(s, p); return null; } catch (e) { return e.message; } };
const EV = ['https://cdn.example.com/a.webp'];
const request = (uid, email, reason = 'Scam links sent to 4 players in trade chat', ev = EV, tuid = null) =>
  rpc('ban_request_create', [email, tuid, 'Target', reason, ev, `Name ${uid}`], uid);

// ── stubs ──────────────────────────────────────────────────────────────
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create function public.firebase_uid() returns text language sql stable as $$ select nullif(current_setting('test.uid', true), '') $$;
  create schema cron; create table cron.job (jobname text);
  create function cron.schedule(n text, s text, c text) returns int language sql as $$ insert into cron.job values (n); select 1 $$;
  create table public.squad_codes (uid text primary key, code text, device text, lang text not null default 'en',
    direct_count int not null default 0, total_count int not null default 0);
  create table public.user_identity_base (uid text primary key, display_name text, avatar text, email text,
    decoded_email text, created_at_ms bigint, date_of_birth text);
  create table public.user_roles (uid text primary key, is_admin boolean not null default false,
    is_moderator boolean not null default false, is_baby_mod boolean not null default false,
    is_trusted boolean not null default false, is_cmsr boolean not null default false);
  create function public.dob_age_years(p_dob text) returns int language sql stable as $$ select null::int $$;
  create function public._squad_valid_device(p text) returns boolean language sql immutable as $$ select true $$;
`);
// 038 expects mod_actions to exist (it reads it); 029 creates it.
await db.exec(sql('029_mod_actions.sql').replace(/alter publication[^;]*;/gi, ''));
await db.exec(sql('030_mod_action_evidence.sql'));
await db.exec(sql('038_staff_elections.sql'));
await db.exec(sql('039_staff_helpers_null_safe.sql'));
await db.exec(sql('046_mod_log_current_names.sql'));
// Supabase grants table access to authenticated by default; RLS decides.
await db.exec(`grant select, insert on public.mod_actions to authenticated; grant usage on schema public to authenticated;`);

for (const [uid, name] of [['ADM', 'Admin'], ['M1', 'Mod One'], ['M2', 'Mod Two'], ['J1', 'Junior'], ['P1', 'Player 1'], ['P2', 'Player 2']]) {
  await q(`insert into user_identity_base (uid, display_name, email) values ($1, $2, $3)`, [uid, name, `${uid.toLowerCase()}@x.com`]);
}
await q(`insert into user_roles (uid, is_admin) values ('ADM', true)`);
await q(`insert into user_roles (uid, is_moderator) values ('M1', true), ('M2', true)`);
await q(`insert into user_roles (uid, is_baby_mod) values ('J1', true)`);

// Before 066: warn is refused, email required.
ok((await errOf(`insert into mod_actions (action, target_email) values ('warn', 'p1@x.com')`)) !== null, '029: no warn yet');

const SQL = sql('066_mod_tools_steps.sql');
await db.exec(SQL);
await db.exec(SQL);
ok(true, 'applies twice');

// ── new actions ────────────────────────────────────────────────────────
const ins = (cols) => errOf(`insert into mod_actions (${Object.keys(cols).join(',')}) values (${Object.keys(cols).map((_, i) => `$${i + 1}`).join(',')})`, Object.values(cols));
ok((await ins({ action: 'warn', target_email: 'p1@x.com', target_uid: 'P1', reason: 'Spam in trade', actor_uid: 'M1', actor_name: 'Mod One' })) === null, 'warn row');
ok((await ins({ action: 'delete', target_uid: 'P1', item_count: 12, actor_uid: 'M1', source: 'group_chat' })) === null, 'delete row without email');
ok((await ins({ action: 'delete', item_count: 1, actor_uid: 'M1' })) !== null, 'delete needs at least the uid');
ok((await ins({ action: 'mute', target_uid: 'P1', actor_uid: 'M1' })) !== null, 'other actions still need the email');
ok((await ins({ action: 'nuke', target_email: 'p1@x.com' })) !== null, 'unknown action refused');
ok((await ins({ action: 'ban', target_email: 'p1@x.com', source: 'ban_request', actor_uid: 'ADM', is_permanent: true })) === null, "source 'ban_request'");
ok((await ins({ action: 'delete', target_uid: 'P1', item_count: -1 })) !== null, 'item_count >= 0');
// as a mod through RLS (insert policy from 029)
await as('M1');
await db.exec(`set role authenticated`);
ok((await ins({ action: 'warn', target_email: 'p2@x.com', target_uid: 'P2', reason: 'Rude to a trader', actor_uid: 'M1' })) === null, 'a mod logs a warning');
ok((await ins({ action: 'warn', target_email: 'p2@x.com', actor_uid: 'M2' })) !== null, 'not as someone else');
await db.exec(`reset role`);
await as('P1');
await db.exec(`set role authenticated`);
ok((await ins({ action: 'warn', target_email: 'p2@x.com', actor_uid: 'P1' })) !== null, 'players cannot log');
await db.exec(`reset role`);

// ── steps ──────────────────────────────────────────────────────────────
ok((await rpcErr('mod_steps_for_user', ['p1@x.com', null], 'P1')) === 'not authorized', 'players cannot read steps');
let st = await rpc('mod_steps_for_user', ['P1@X.com', null], 'J1');
ok(st.warn30 === 1 && st.warn24h === 1 && st.lastWarnReason === 'Spam in trade' && st.lastWarnBy === 'Mod One', 'one warning today');
await q(`update mod_actions set created_at = now() - interval '2 days' where action = 'warn' and target_uid = 'P1'`);
st = await rpc('mod_steps_for_user', [null, 'P1'], 'M2');
ok(st.warn30 === 1 && st.warn24h === 0, 'two days ago: in 30 d, not in 24 h (by uid)');
await q(`update mod_actions set created_at = now() - interval '31 days' where action = 'warn' and target_uid = 'P1'`);
st = await rpc('mod_steps_for_user', ['p1@x.com', null], 'M2');
ok(st.warn30 === 0 && st.lastWarnAt, '31 days ago: no recent warning, the last one still shown');
ok((await rpcErr('mod_steps_for_user', [null, null], 'M2')) === 'email or uid required', 'needs a target');

// ── ban requests ───────────────────────────────────────────────────────
ok((await rpcErr('ban_request_create', ['p1@x.com', null, 'T', 'Scam links in trade chat', EV, null], null)) === 'sign in required', 'anon');
ok((await request('P1', 'p2@x.com')).reason === 'not_staff', 'players cannot ask');
ok((await request('M1', 'p1@x.com', 'bad')).reason === 'need_reason', 'reason >= 5');
ok((await request('M1', 'p1@x.com', 'x'.repeat(501))).reason === 'too_long', 'reason <= 500');
ok((await request('M1', 'p1@x.com', undefined, [])).reason === 'need_evidence', 'needs a screenshot');
ok((await request('M1', 'p1@x.com', undefined, ['http://insecure.example/a.png'])).reason === 'need_evidence', 'https only');
ok((await request('M1', 'p1@x.com', undefined, ['https://a/1', 'https://a/2', 'https://a/3', 'https://a/4'])).reason === 'need_evidence', 'at most 3');
ok((await request('M1', 'm1@x.com', undefined, EV, 'M1')).reason === 'self', 'not yourself');
let r = await request('J1', 'P1@x(dot)com', undefined, EV, 'P1');
ok(r.ok && r.id, 'a JMD asks (encoded email decoded)');
const reqId = r.id;
ok((await request('M2', 'p1@x.com')).reason === 'already_pending', 'one pending per player');
let row = await one(`select * from ban_requests where id = $1`, [reqId]);
ok(row.target_email === 'p1@x.com' && row.actor_role === 'baby_mod' && row.status === 'pending', 'stored as pending');
ok((await one(`select count(*)::int n from mod_actions where action = 'ban_request' and actor_uid = 'J1'`)).n === 1, 'logged as ban_request');
st = await rpc('mod_steps_for_user', ['p1@x.com', null], 'M1');
ok(st.pendingBanRequest === true, 'steps show the pending request');
for (let i = 0; i < 10; i++) await request('M2', `x${i}@x.com`);
ok((await request('M2', 'x10@x.com')).reason === 'limit', '10 a day');

// RLS on the table
await as('M2'); await db.exec(`set role authenticated`);
let seen = await q(`select actor_uid from ban_requests`);
ok(seen.length === 10 && seen.every((x) => x.actor_uid === 'M2'), 'a mod reads only their own');
ok((await errOf(`update ban_requests set status = 'approved' where actor_uid = 'M2'`)) === null
  && (await q(`select count(*)::int n from ban_requests where status = 'approved'`))[0].n === 0, 'a mod cannot decide (no rows updated)');
ok((await errOf(`insert into ban_requests (target_email, reason, evidence_urls, actor_uid) values ('z@x.com', 'Long enough reason', '{https://a}', 'M1')`)) !== null, 'cannot insert as someone else');
ok((await errOf(`insert into ban_requests (target_email, reason, evidence_urls, actor_uid, status) values ('z@x.com', 'Long enough reason', '{https://a}', 'M2', 'approved')`)) !== null, 'cannot insert pre-approved');
ok((await errOf(`insert into ban_requests (target_email, reason, evidence_urls, actor_uid) values ('z@x.com', 'Long enough reason', '{https://a}', 'M2')`)) === null, 'a mod can insert as themself');
await db.exec(`reset role`);
await as('P1'); await db.exec(`set role authenticated`);
ok((await q(`select * from ban_requests`)).length === 0, 'players read nothing');
await db.exec(`reset role`);
await as('ADM'); await db.exec(`set role authenticated`);
ok((await q(`select * from ban_requests`)).length === 12, 'admins read all (1 + 10 + 1)');
await db.exec(`reset role`);

// admin list / decide
ok((await rpcErr('ban_requests_admin_list', ['pending', null, 20], 'M1')) === 'admins only', 'mods cannot list');
ok((await rpcErr('ban_request_decide', [reqId, 'approved', null], 'M1')) === 'admins only', 'mods cannot decide');
let ls = await rpc('ban_requests_admin_list', ['pending', null, 20], 'ADM');
ok(ls.pending === 12 && ls.items.length === 12 && ls.items[0].id > ls.items[1].id, 'pending, newest first');
const it = ls.items.find((x) => x.id === reqId);
ok(it.actorName === 'Junior' && it.targetName === 'Player 1' && it.evidenceUrls.length === 1 && it.reason.startsWith('Scam'), 'item has actor, target, proof, reason');
ok((await rpc('ban_request_decide', [reqId, 'maybe', null], 'ADM')).reason === 'bad_decision', 'bad decision');
ok((await rpc('ban_request_decide', [reqId, 'approved', 'Confirmed scam'], 'ADM')).ok, 'approve');
ok((await rpc('ban_request_decide', [reqId, 'rejected', null], 'ADM')).reason === 'not_pending', 'decided once');
const firstOther = ls.items.find((x) => x.id !== reqId).id;
ok((await rpc('ban_request_decide', [firstOther, 'rejected', 'Not enough proof'], 'ADM')).ok, 'reject with a note');
ls = await rpc('ban_requests_admin_list', ['all', null, 50], 'ADM');
ok(ls.pending === 10 && ls.items[0].status === 'pending' && ls.items[ls.items.length - 1].status !== 'pending', 'all: pending first');
ls = await rpc('ban_requests_admin_list', ['decided', null, 50], 'ADM');
ok(ls.items.length === 2 && ls.items.some((x) => x.status === 'approved' && x.decidedBy === 'ADM'), 'decided list');
ls = await rpc('ban_requests_admin_list', ['pending', null, 4], 'ADM');
ok(ls.items.length === 4 && ls.next, 'paged');
ok((await request('M1', 'p1@x.com')).ok, 'after a decision a new request is possible');
const mine = await rpc('ban_requests_mine', [], 'J1');
ok(mine.length === 1 && mine[0].status === 'approved' && mine[0].decisionNote === 'Confirmed scam', 'the JMD sees the decision');
ok((await rpc('ban_requests_mine', [], 'P2')).length === 0, 'others see nothing');

// ── leaderboard ────────────────────────────────────────────────────────
await q(`insert into mod_actions (action, target_email, actor_uid, actor_name, reason) values
         ('mute', 'p2@x.com', 'M1', 'Mod One', null), ('mute', 'p2@x.com', 'M1', 'Mod One', '   '),
         ('strike', 'p2@x.com', 'M1', 'Mod One', 'Spam after warning')`);
const lb = await rpc('mod_leaderboard', [30, 50], 'M2').catch(() => null);
const rows = await (async () => { await as('M2'); return q(`select * from public.mod_leaderboard(30, 50)`); })();
const m1 = rows.find((x) => x.actor_uid === 'M1');
ok(m1 && Number(m1.warn_count) === 1 && Number(m1.delete_count) === 1 && Number(m1.mute_count) === 2, `M1 counts (got ${JSON.stringify(m1)})`);
ok(Number(m1.no_reason_count) === 2, 'two mutes without a reason');
ok(Number(m1.ban_request_count) === 1, 'M1 asked once');
const j1 = rows.find((x) => x.actor_uid === 'J1');
ok(j1 && Number(j1.ban_request_count) === 1 && Number(j1.no_reason_count) === 0, 'J1 asked once, all with reasons');
await as('P1');
ok((await errOf(`select * from public.mod_leaderboard(30, 50)`)) !== null, 'players cannot read it');
void lb;
// feed filter works for the new actions
await as('M2');
const feed = await q(`select action from public.mod_actions_recent('warn', null, 30, null, null, 30)`);
ok(feed.length >= 1 && feed.every((x) => x.action === 'warn'), 'Recent actions can filter warnings');

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
