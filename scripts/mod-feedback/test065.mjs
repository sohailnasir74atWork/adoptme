// PGlite test of supabase/065_mod_rules.sql on top of 038, 063b and 064.
//
//   node scripts/mod-feedback/test065.mjs
//
// Same stubs as test064.mjs. Walks: "Report this mod" (reasons, window,
// caps, appeal, blanket with ratings), mods blocked from the player form,
// 1-2 star ratings need a tag, rules acceptance, mod concerns, the admin
// views, and that nothing private reaches players or other mods.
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
const rpc = async (fn, args = [], uid = 'P1') => {
  await as(uid);
  const ph = args.map((_, i) => `$${i + 1}`).join(',');
  return (await one(`select public.${fn}(${ph}) as r`, args)).r;
};
const rpcErr = async (fn, args = [], uid = 'P1') => {
  try { await rpc(fn, args, uid); return null; } catch (e) { return e.message; }
};
const dev = (uid) => `dev-${uid}`;
const note = (uid, mod, tags, body = null) => rpc('mod_feedback_submit', [mod, 'public', tags, body, dev(uid)], uid);
const rate = (uid, mod, stars, tags = [], body = null) => rpc('mod_feedback_rate', [mod, stars, tags, body, dev(uid)], uid);
const report = (uid, mod, tags, body = null) => rpc('mod_feedback_report', [mod, tags, body, dev(uid)], uid);
const thank = (uid, mod) => rpc('mod_feedback_thank', [mod, dev(uid)], uid);
const concern = (uid, body, about = null) => rpc('mod_concern_submit', [body, about], uid);
const LONG = 'Argued with a player in trade chat for ten minutes.';

// ── stubs (as test064) ─────────────────────────────────────────────────
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create function public.firebase_uid() returns text language sql stable as $$ select nullif(current_setting('test.uid', true), '') $$;
  create schema cron; create table cron.job (jobname text);
  create function cron.schedule(n text, s text, c text) returns int language sql as $$ insert into cron.job values (n); select 1 $$;
  create table public.squad_codes (uid text primary key, code text, device text, lang text not null default 'en',
    direct_count int not null default 0, total_count int not null default 0);
  create table public.user_identity_base (uid text primary key, display_name text, avatar text, email text,
    decoded_email text, created_at_ms bigint, date_of_birth text);
  create table public.mod_actions (id bigserial primary key, action text, reason text, target_uid text, target_email text,
    actor_uid text, is_permanent boolean not null default false, banned_until_ms bigint,
    created_at timestamptz not null default now());
  create table public.user_roles (uid text primary key, is_admin boolean not null default false,
    is_moderator boolean not null default false, is_baby_mod boolean not null default false,
    is_trusted boolean not null default false, is_cmsr boolean not null default false);
  create function public.dob_age_years(p_dob text) returns int language sql stable as $$
    select case when p_dob is null or p_dob !~ '^\\d{4}-\\d{1,2}-\\d{1,2}$' then null
                else extract(year from age(p_dob::date))::int end $$;
  create function public._squad_valid_device(p text) returns boolean language sql immutable as $$
    select p is not null and length(p) between 6 and 128 and p !~ '\\s' $$;
`);
await db.exec(sql('038_staff_elections.sql'));
await db.exec(sql('063b_mod_feedback.sql'));
await db.exec(sql('064_mod_feedback_v2.sql'));

// ── people ─────────────────────────────────────────────────────────────
const OLD = Date.now() - 400 * 86400000;
const people = [['ADM', 'Admin'], ['M1', 'Mod One'], ['M2', 'Mod Two'], ['M3', 'Mod 3'], ['M4', 'Mod 4'],
  ['M5', 'Mod 5'], ['J1', 'Junior One'], ['MUT', 'Muted']];
for (let i = 1; i <= 12; i++) people.push([`P${i}`, `Player ${i}`]);
for (const [uid, name] of people) {
  await q(`insert into user_identity_base (uid, display_name, email, created_at_ms) values ($1, $2, $3, $4)`,
    [uid, name, `${uid.toLowerCase()}@x.com`, OLD]);
}
await q(`insert into user_identity_base (uid, display_name, email, created_at_ms) values ('NEW', 'Newbie', 'new@x.com', $1)`,
  [Date.now() - 2 * 86400000]);
await q(`insert into user_roles (uid, is_admin) values ('ADM', true)`);
await q(`insert into user_roles (uid, is_moderator) values ('M1', true), ('M2', true), ('M3', true), ('M4', true), ('M5', true)`);
await q(`insert into user_roles (uid, is_baby_mod) values ('J1', true)`);
await q(`insert into mod_actions (action, target_uid, actor_uid, banned_until_ms, created_at) values
          ('mute', 'MUT', 'M2', $1, now() - interval '1 hour')`, [Date.now() + 86400000]);
// M1 muted P5 ten days ago (appeal).
await q(`insert into mod_actions (action, reason, target_email, actor_uid, banned_until_ms, created_at) values
          ('mute', 'spam in trade chat', 'p5@x.com', 'M1', 1, now() - interval '10 days')`);

// Before 065: a mod could rate another mod, and a 1★ without a tag went through.
ok((await rate('M2', 'M1', 1)).ok, '064: mod rates mod, 1★ without tag');
const before = await one(`select id from mod_feedback where author_uid = 'M2'`);

// ── apply 065 (twice) ──────────────────────────────────────────────────
const cronBefore = (await one(`select count(*)::int n from cron.job`)).n;
const SQL = sql('065_mod_rules.sql');
await db.exec(SQL);
await db.exec(SQL);
ok((await one(`select count(*)::int n from mod_feedback where id = $1`, [before.id])).n === 1, 'old rows kept');
ok((await one(`select report from mod_feedback where id = $1`, [before.id])).report === false, 'old rows are not reports');
ok((await one(`select count(*)::int n from cron.job`)).n === cronBefore, 'no new cron jobs');

// ── fixes: mods can't use the player form; low ratings need a tag ──────
ok((await rate('M2', 'M1', 4)).reason === 'staff_author', 'mod cannot rate a mod');
ok((await rate('J1', 'M1', 4)).reason === 'staff_author', 'JMD cannot rate a mod');
ok((await note('M2', 'M1', ['kind'])).reason === 'staff_author', 'mod cannot write a thank-you note');
ok((await report('J1', 'M1', ['rude'])).reason === 'staff_author', 'JMD cannot report a mod');
ok((await rate('M1', 'M1', 5)).reason === 'self', 'self still says self');
ok((await thank('M2', 'M1')).ok, 'a one-tap thank between mods still works');
ok((await rate('P1', 'M1', 1)).reason === 'need_tag', '1★ needs a tag');
ok((await rate('P1', 'M1', 2, [], 'No reason given here.')).reason === 'need_tag', '2★ needs a tag even with a comment');
ok((await rate('P1', 'M1', 3)).ok, '3★ without a tag is fine');
ok((await rate('P1', 'M1', 2, ['argued_public'])).ok, '2★ with a new report tag is fine (edits the 3★)');
ok((await rate('P2', 'M1', 4, ['kind', 'fair'])).ok, 'existing tags still work');
ok((await rate('P2', 'M1', 4, ['helpful'])).reason === 'bad_tags', 'public-only tag still not a rating tag');
ok((await note('P2', 'M1', ['kind'])).ok, 'players still write notes');

// ── report this mod ────────────────────────────────────────────────────
ok((await rpcErr('mod_feedback_report', ['M1', ['rude'], null, 'dev-anon1'], null)) === 'sign in required', 'anon cannot report');
ok((await report('P3', 'M1', [])).reason === 'need_tag', 'a report needs a reason');
ok((await report('P3', 'M1', ['kind'])).reason === 'bad_tags', 'positive tags are not report reasons');
ok((await report('P3', 'M1', ['too_strict'])).reason === 'bad_tags', 'too_strict is a rating tag, not a report reason');
ok((await report('P3', 'M1', ['rude'], 'x'.repeat(501))).reason === 'too_long', 'comment over 500');
ok((await report('P3', 'M1', ['rude'], null)).ok, 'P3 reports M1');
ok((await report('MUT', 'M1', ['rude'])).reason === 'banned', 'muted players cannot report');
ok((await report('NEW', 'M1', ['rude'])).reason === 'too_new', 'new accounts cannot report');
ok((await report('P3', 'P4', ['rude'])).reason === 'not_staff', 'players cannot be reported here');
let row = await one(`select * from mod_feedback where author_uid = 'P3' and report`);
ok(row.kind === 'private' && row.stars === null && row.status === 'open' && row.needs_review && !row.appeal, 'stored as an open private report');
let r = await report('P3', 'M1', ['unfair', 'abuse', 'unfair', 'private_info', 'argued_public', 'rude'], LONG);
ok(r.ok && r.edited, 'sending again inside 30 days replaces it');
ok((await one(`select count(*)::int n from mod_feedback where author_uid = 'P3' and report`)).n === 1, 'still one report');
row = await one(`select * from mod_feedback where author_uid = 'P3' and report`);
ok(row.tags.length === 5 && row.body === LONG, 'all five reasons and the comment kept');
// a closed report that is sent again goes back in the queue
await rpc('mod_feedback_admin_act', [row.id, 'close', 'talked to M1'], 'ADM');
ok((await report('P3', 'M1', ['rude'])).edited, 'edit after an admin closed it');
row = await one(`select * from mod_feedback where author_uid = 'P3' and report`);
ok(row.status === 'open' && row.needs_review && row.reviewed_at === null, 'back in Reports');
await q(`update mod_feedback set created_at = now() - interval '31 days' where author_uid = 'P3' and report`);
r = await report('P3', 'M1', ['rude']);
ok(r.ok && !r.edited, 'after 30 days a new report');
// reports and ratings are separate: P3 can also rate
ok((await rate('P3', 'M1', 4, ['kind'])).ok, 'a report does not stop a rating');
r = await one(`select count(*)::int n from mod_feedback where author_uid = 'P3' and kind = 'private' and stars is not null`);
ok(r.n === 1, 'one rating next to the reports');
// appeal
r = await report('P5', 'M1', ['unfair'], 'Muted me for asking a question.');
ok(r.ok && r.appeal, 'report from a player M1 muted is an appeal');
// daily cap 3 new reports
for (const m of ['M2', 'M3', 'M4']) ok((await report('P6', m, ['rude'])).ok, `P6 reports ${m}`);
ok((await report('P6', 'M5', ['rude'])).reason === 'limit', '3 new reports a day');
// blanket: ratings + reports together, 4 mods in 24 h
for (const m of ['M2', 'M3']) await rate('P7', m, 4);
ok((await report('P7', 'M4', ['rude'])).blanket === false, '3 mods: not blanket yet');
r = await rate('P7', 'M5', 4);
ok(r.blanket === true, 'rating the 4th mod (after a report) is blanket');
ok((await one(`select count(*)::int n from mod_feedback where author_uid = 'P7' and blanket`)).n === 4, 'report and ratings all marked');
for (const m of ['M2', 'M3', 'M4']) await rate('P8', m, 5);
ok((await report('P8', 'M5', ['rude'])).blanket === true, 'a report as the 4th mod is blanket too');
// month summary still ignores reports
ok((await one(`select public._mfb_month('M1') ->> 'enough' as e`)).e === 'false', 'reports never count as ratings');

// what players and mods see
let page = await rpc('mod_feedback_list', ['M1', null, 20], 'P3');
ok(!JSON.stringify(page).includes(LONG) && page.myRating?.stars === 4, 'the reporter sees only their rating, not the report');
page = await rpc('mod_feedback_list', ['M1', null, 20], 'M1');
ok(!JSON.stringify(page).includes('Muted me') && !JSON.stringify(page).includes('P3'), 'the mod never sees reports or who sent them');
page = await rpc('mod_feedback_list', ['M1', null, 20], 'P9');
ok(page.myRating === null && !JSON.stringify(page).includes('Muted me'), 'other players never see them');

// admin queue
let qd = await rpc('mod_feedback_admin_queue', ['reports', 'M1', null, 50], 'ADM');
const p5 = qd.items.find((i) => i.authorUid === 'P5' && i.report);
ok(p5 && p5.kind === 'private' && p5.stars === null && p5.appeal && p5.authorName === 'Player 5' && p5.sanction?.action === 'mute', 'report in Reports with writer, appeal and the mute');
ok(qd.items.every((i) => typeof i.report === 'boolean'), 'every item says whether it is a report');
qd = await rpc('mod_feedback_admin_queue', ['reports', null, null, 50], 'ADM');
ok(qd.items.some((i) => i.authorUid === 'P8' && i.report && i.blanket), 'blanket report marked');
const ov = await rpc('mod_feedback_admin_overview', [], 'ADM');
ok(ov.mods.find((m) => m.uid === 'M1').openReports >= 2, 'overview counts open reports');
ok((await rpc('mod_feedback_admin_act', [p5.id, 'close', null], 'ADM')).ok, 'admin closes a report');

// ── rules acceptance ───────────────────────────────────────────────────
ok((await rpcErr('mod_rules_status', [], null)) === 'sign in required', 'anon: no status');
let st = await rpc('mod_rules_status', [], 'M1');
ok(st.staff && st.version === 2 && st.accepted === false && st.acceptedAt === null, 'M1 has not accepted');
ok((await rpc('mod_rules_status', [], 'P1')).staff === false, 'a player is not staff');
ok((await rpc('mod_rules_accept', [2], 'P1')).reason === 'not_staff', 'players cannot accept');
ok((await rpc('mod_rules_accept', [1], 'M1')).reason === 'old_version', 'an old version is refused');
r = await rpc('mod_rules_accept', [2], 'M1');
ok(r.ok && r.version === 2 && r.acceptedAt, 'M1 accepts');
const first = r.acceptedAt;
r = await rpc('mod_rules_accept', [2], 'M1');
ok(r.ok && r.acceptedAt === first, 'accepting again keeps the first time');
ok((await rpc('mod_rules_accept', [2], 'J1')).ok, 'a JMD accepts');
st = await rpc('mod_rules_status', [], 'M1');
ok(st.accepted && st.acceptedAt === first, 'status says accepted');
ok((await rpcErr('mod_rules_admin_list', [], 'M1')) === 'admins only', 'mods cannot see the list');
const rl = await rpc('mod_rules_admin_list', [], 'ADM');
ok(rl.version === 2 && rl.total === 6 && rl.accepted === 2, `6 staff, 2 accepted (got ${rl.total}/${rl.accepted})`);
ok(rl.mods[0].acceptedAt === null && rl.mods[rl.mods.length - 1].acceptedAt, 'not accepted first');
ok(!rl.mods.some((m) => m.uid === 'ADM'), 'admins are not on the list');
ok(rl.mods.find((m) => m.uid === 'J1').role === 'jmd', 'JMD role');

// ── concerns ───────────────────────────────────────────────────────────
ok((await rpcErr('mod_concern_submit', [LONG, null], null)) === 'sign in required', 'anon cannot raise');
ok((await concern('P1', LONG)).reason === 'not_staff', 'players cannot raise a concern');
ok((await concern('M1', '   short ')).reason === 'too_short', 'under 10 characters');
ok((await concern('M1', 'x'.repeat(1001))).reason === 'too_long', 'over 1000');
ok((await concern('M1', LONG, 'M1')).reason === 'self', 'not about yourself');
ok((await concern('M1', LONG, 'P2')).reason === 'about_not_staff', 'about must be a mod');
ok((await concern('M1', 'x'.repeat(1000), 'M2')).ok, '1000 characters about M2');
ok((await concern('J1', LONG)).ok, 'a JMD raises one with no mod picked');
for (let i = 0; i < 4; i++) await concern('M1', `${LONG} ${i}`);
ok((await concern('M1', LONG)).reason === 'limit', '5 a day');
ok((await concern('M2', LONG, 'M1')).ok, 'others are not capped by M1');
await q(`update mod_concerns set created_at = now() - interval '25 hours' where author_uid = 'M1'`);
ok((await concern('M1', LONG)).ok, 'next day again');
ok((await rpcErr('mod_concern_admin_list', ['open', null, 20], 'M2')) === 'admins only', 'mods cannot read concerns');
ok((await rpcErr('mod_concern_admin_done', [1], 'M2')) === 'admins only', 'mods cannot close concerns');
let cl = await rpc('mod_concern_admin_list', ['open', null, 20], 'ADM');
ok(cl.open === 8 && cl.items.length === 8 && cl.next === null, `8 open (got ${cl.open})`);
ok(cl.items[0].id > cl.items[1].id, 'newest first');
const aboutM2 = cl.items.find((c) => c.aboutUid === 'M2');
ok(aboutM2 && aboutM2.authorName === 'Mod One' && aboutM2.aboutName === 'Mod Two', 'author and the mod it is about');
cl = await rpc('mod_concern_admin_list', ['open', null, 4], 'ADM');
ok(cl.items.length === 4 && cl.next, 'paged');
const page2 = await rpc('mod_concern_admin_list', ['open', cl.next, 4], 'ADM');
ok(page2.items.length === 4 && page2.items[0].id < cl.items[3].id, 'next page');
ok((await rpc('mod_concern_admin_done', [aboutM2.id], 'ADM')).ok, 'mark done');
ok((await rpc('mod_concern_admin_done', [aboutM2.id], 'ADM')).reason === 'not_found', 'already done');
cl = await rpc('mod_concern_admin_list', ['done', null, 20], 'ADM');
ok(cl.items.length === 1 && cl.items[0].doneBy === 'ADM' && cl.open === 7, 'done list');
ok((await rpcErr('mod_concern_admin_list', ['nope', null, 20], 'ADM')) === 'bad view', 'bad view');

// ── closed to direct access ────────────────────────────────────────────
await db.exec(`set role authenticated`);
let denied = 0;
for (const t of ['mod_rules_accepts', 'mod_concerns', 'mod_feedback']) {
  try { await q(`select * from public.${t}`); } catch (e) { denied++; }
}
try { await q(`insert into public.mod_concerns (author_uid, body) values ('X', 'hello there')`); } catch (e) { denied++; }
try { await q(`select public._mfb_mark_blanket('P1')`); } catch (e) { denied++; }
await db.exec(`reset role`);
ok(denied === 5, `tables and helpers closed to clients (${denied}/5)`);
await db.exec(`set role anon`);
let anonDenied = 0;
for (const f of [`mod_rules_status()`, `mod_concern_submit('x', null)`, `mod_feedback_report('M1', '{rude}', null, 'dev-xxxxxx')`, `mod_rules_accept(2)`]) {
  try { await q(`select public.${f}`); } catch (e) { anonDenied++; }
}
await db.exec(`reset role`);
ok(anonDenied === 4, 'anon cannot call the new functions');

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
