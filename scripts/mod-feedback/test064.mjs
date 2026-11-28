// PGlite test of supabase/064_mod_feedback_v2.sql on top of 038 and 063b.
//
//   node scripts/mod-feedback/test064.mjs
//
// Same stubs as test063.mjs. Walks: the one-time re-queue of old notes,
// thanks, approval-gated positive notes, private star ratings (window,
// edit, appeal, blanket, caps), the mod's month summary, the admin views,
// and that nothing private reaches players or the mod.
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
const note = (uid, mod, tags, body) => rpc('mod_feedback_submit', [mod, 'public', tags, body, dev(uid)], uid);
const rate = (uid, mod, stars, tags = [], body = null) => rpc('mod_feedback_rate', [mod, stars, tags, body, dev(uid)], uid);
const thank = (uid, mod) => rpc('mod_feedback_thank', [mod, dev(uid)], uid);
const GOOD = 'Always calm and explains the rules kindly.';

// ── stubs (as test063) ─────────────────────────────────────────────────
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

// ── people ─────────────────────────────────────────────────────────────
const OLD = Date.now() - 400 * 86400000;
const people = [['ADM', 'Admin'], ['M1', 'Mod One'], ['M2', 'Mod Two'], ['M3', 'Mod 3'], ['M4', 'Mod 4'],
  ['M5', 'Mod 5'], ['J1', 'Junior One'], ['MUT', 'Muted'], ['BAN', 'Banned'], ['UNM', 'Unmuted']];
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
await q(`insert into squad_codes (uid, code, device) values ('M1', 'AAAAAA', 'dev-M1')`);
const FUTURE = Date.now() + 86400000;
await q(`insert into mod_actions (action, target_uid, target_email, actor_uid, is_permanent) values ('ban', 'BAN', 'ban@x.com', 'M2', true)`);
await q(`insert into mod_actions (action, target_uid, actor_uid, banned_until_ms, created_at) values
          ('mute', 'MUT', 'M2', $1, now() - interval '1 hour'),
          ('mute', 'UNM', 'M2', $1, now() - interval '2 hours'),
          ('unban', 'UNM', 'M2', null, now() - interval '1 hour')`, [FUTURE]);
// M1 muted P5 ten days ago (appeal) and struck P6 forty days ago (too old).
await q(`insert into mod_actions (action, reason, target_email, actor_uid, banned_until_ms, created_at) values
          ('mute', 'spam in trade chat', 'p5@x.com', 'M1', 1, now() - interval '10 days'),
          ('strike', 'old', 'p6@x.com', 'M1', null, now() - interval '40 days')`);

// A note 063b put up straight away, and one with an old "could improve" tag.
await as('P11');
ok((await rpc('mod_feedback_submit', ['M1', 'public', ['kind'], GOOD, dev('P11')], 'P11')).status === 'visible', '063b: note goes up at once');
ok((await rpc('mod_feedback_submit', ['M2', 'public', ['fair', 'too_strict'], 'Fair but a bit strict sometimes.', dev('P11')], 'P11')).status === 'visible', '063b: could-improve tag allowed');
ok((await rpc('mod_feedback_summary', [], null)).M1?.notes === 1, '063b summary counts it');

// ── apply 064 (twice) ──────────────────────────────────────────────────
const SQL = sql('064_mod_feedback_v2.sql');
await db.exec(SQL);
await db.exec(SQL);
ok((await one(`select count(*)::int n from cron.job where jobname = 'mod-feedback-ratings-retention'`)).n === 1, 'ratings retention scheduled once');
ok((await one(`select count(*)::int n from cron.job where jobname = 'mod-feedback-retention'`)).n === 1, '063b retention still once');
let row = await one(`select * from mod_feedback where author_uid = 'P11' and mod_uid = 'M1'`);
ok(row.status === 'held' && row.hold_reason === 'pending' && row.needs_review, 'unreviewed 063b note goes to the admin');
ok(JSON.stringify(await rpc('mod_feedback_summary', [], null)) === '{}', 'summary empty again until approved');

// ── thanks ─────────────────────────────────────────────────────────────
ok((await rpcErr('mod_feedback_thank', ['M1', 'dev-anon1'], null)) === 'sign in required', 'anon cannot thank');
let r = await thank('P1', 'M1');
ok(r.ok && r.thanks === 1 && !r.already && r.until, 'P1 thanks M1');
r = await thank('P1', 'M1');
ok(r.ok && r.already && r.until, 'second tap inside 30 days does nothing');
ok((await one(`select count(*)::int n from mod_feedback_thanks`)).n === 1, 'still one thank row');
ok((await thank('P2', 'M1')).thanks === 2, 'P2 thanks M1 → 2');
ok((await thank('M1', 'M1')).reason === 'self', 'no thanking yourself');
ok((await rpc('mod_feedback_thank', ['M1', 'dev-M1'], 'P3')).reason === 'self', "not from the mod's phone");
ok((await thank('P3', 'P4')).reason === 'not_staff', 'players cannot be thanked');
ok((await thank('P3', 'ADM')).reason === 'not_staff', 'admins are not on the list');
ok((await thank('NEW', 'M1')).reason === 'too_new', 'new accounts wait 7 days');
ok((await thank('BAN', 'M1')).reason === 'banned', 'banned players cannot thank');
ok((await thank('MUT', 'M1')).reason === 'banned', 'muted players cannot thank');
ok((await thank('UNM', 'M1')).ok, 'an unmuted player can');
ok((await rpc('mod_feedback_thank', ['M1', 'x'], 'P3')).reason === 'device', 'bad device id');
await q(`update mod_feedback_thanks set created_at = now() - interval '31 days' where author_uid = 'P1'`);
r = await thank('P1', 'M1');
ok(r.ok && !r.already && r.thanks === 4, 'after 30 days P1 can thank again (count is all-time)');
let sum = await rpc('mod_feedback_summary', [], null);
ok(sum.M1?.thanks === 4 && sum.M1.notes === 0, 'summary has thanks');

// ── thank-you notes: positive, optional text, always held ──────────────
ok((await note('P1', 'M1', ['too_strict'], GOOD)).reason === 'bad_tags', 'could-improve tags are gone');
ok((await note('P1', 'M1', ['rude'], GOOD)).reason === 'bad_tags', 'private tags never public');
ok((await note('P1', 'M1', [], GOOD)).reason === 'bad_tags', 'at least one tag');
ok((await note('P1', 'M1', ['kind', 'fair', 'clear', 'fast'], GOOD)).reason === 'bad_tags', 'at most 3 tags');
ok((await note('P1', 'M1', ['kind'], 'nice')).reason === 'too_short', 'text under 10 refused');
ok((await note('P1', 'M1', ['kind'], 'x'.repeat(201))).reason === 'too_long', 'text over 200 refused');
ok((await rpc('mod_feedback_submit', ['M1', 'private', ['abuse'], GOOD, dev('P1')], 'P1')).reason === 'bad_kind', 'private reports moved to mod_feedback_rate');
ok((await note('MUT', 'M1', ['kind'], GOOD)).reason === 'banned', 'muted players cannot write');
r = await note('P1', 'M1', ['kind', 'fair'], '   ');
ok(r.ok && r.status === 'held', 'tags only, no text: held');
row = await one(`select * from mod_feedback where author_uid = 'P1' and mod_uid = 'M1' and kind = 'public'`);
ok(row.body === null && row.hold_reason === 'pending' && row.needs_review, 'stored without text, waiting');
let page = await rpc('mod_feedback_list', ['M1', null, 20], 'P2');
ok(page.items.length === 0 && page.stats.notes === 0, 'held note not shown');
page = await rpc('mod_feedback_list', ['M1', null, 20], 'P1');
ok(page.mine?.status === 'held', 'writer sees it is waiting');
await as('ADM');
ok((await rpc('mod_feedback_admin_act', [row.id, 'approve', null], 'ADM')).ok, 'admin approves');
page = await rpc('mod_feedback_list', ['M1', null, 20], 'P2');
ok(page.items.length === 1 && page.items[0].body === null && page.stats.notes === 1 && page.stats.tags.kind === 1, 'approved note listed');
ok(!JSON.stringify(page.items).includes('P1'), 'no author in the list');
r = await note('P1', 'M1', ['helpful'], 'Helped me report a scammer really fast.');
ok(r.ok && r.edited && r.status === 'held', 'editing re-queues');
page = await rpc('mod_feedback_list', ['M1', null, 20], 'P2');
ok(page.items.length === 0 && page.stats.notes === 0, 'edited note hidden until approved again');
r = await note('P5', 'M1', ['kind'], GOOD);
row = await one(`select hold_reason from mod_feedback where author_uid = 'P5' and kind = 'public'`);
ok(r.ok && row.hold_reason === 'sanctioned', 'note from a player M1 muted is marked for the admin');
// 063b's could-improve note: approving drops the tag that is no longer public.
const old2 = await one(`select id from mod_feedback where author_uid = 'P11' and mod_uid = 'M2'`);
await rpc('mod_feedback_admin_act', [old2.id, 'approve', null], 'ADM');
row = await one(`select tags, status from mod_feedback where id = $1`, [old2.id]);
ok(row.status === 'visible' && JSON.stringify(row.tags) === '["fair"]', 'approve strips non-public tags');
ok(!(await rpc('mod_feedback_summary', [], null)).M2.tags.too_strict, 'summary never shows a could-improve tag');

// ── private ratings ────────────────────────────────────────────────────
ok((await rpcErr('mod_feedback_rate', ['M1', 5, [], null, 'dev-anon1'], null)) === 'sign in required', 'anon cannot rate');
ok((await rate('P2', 'M1', 0)).reason === 'bad_stars', '0 stars');
ok((await rate('P2', 'M1', 6)).reason === 'bad_stars', '6 stars');
ok((await rate('P2', 'M1', 4, ['helpful'])).reason === 'bad_tags', 'public-only tag not a rating tag');
ok((await rate('P2', 'M1', 4, [], 'x'.repeat(501))).reason === 'too_long', 'comment over 500');
ok((await rate('M1', 'M1', 5)).reason === 'self', 'no rating yourself');
ok((await rate('MUT', 'M1', 1)).reason === 'banned', 'muted players cannot rate');
ok((await rate('NEW', 'M1', 1)).reason === 'too_new', 'new accounts cannot rate');
r = await rate('P2', 'M1', 5, ['kind', 'fair', 'kind']);
ok(r.ok && !r.appeal && !r.blanket, 'P2 rates M1 5★');
row = await one(`select * from mod_feedback where author_uid = 'P2' and kind = 'private'`);
ok(row.stars === 5 && row.tags.length === 2 && row.body === null && row.status === 'closed' && !row.needs_review,
  'a plain good rating is recorded without a queue item');
r = await rate('P2', 'M1', 2, ['too_strict'], 'Muted me for asking a question.');
ok(r.ok && r.edited, 'sending again inside 30 days replaces it');
ok((await one(`select count(*)::int n from mod_feedback where author_uid = 'P2' and kind = 'private'`)).n === 1, 'still one rating');
row = await one(`select * from mod_feedback where author_uid = 'P2' and kind = 'private'`);
ok(row.stars === 2 && row.status === 'open' && row.needs_review, 'low rating with a comment goes to Reports');
page = await rpc('mod_feedback_list', ['M1', null, 20], 'P2');
ok(page.myRating?.stars === 2 && page.myRating.body.startsWith('Muted') && page.myRating.until, 'the writer sees their own rating');
ok(page.appeal === false, 'P2 was not acted on by M1');
ok(!JSON.stringify(page.items).includes('Muted me'), 'ratings never reach the public list');
page = await rpc('mod_feedback_list', ['M1', null, 20], 'P3');
ok(page.myRating === null && !JSON.stringify(page).includes('Muted me'), 'other players never see it');
page = await rpc('mod_feedback_list', ['M1', null, 20], 'M1');
ok(page.isSelf && page.myRating === null && !JSON.stringify(page).includes('Muted me') && !JSON.stringify(page).includes('P2'), 'the mod never sees it');
await q(`update mod_feedback set created_at = now() - interval '31 days' where author_uid = 'P2' and kind = 'private'`);
r = await rate('P2', 'M1', 4);
ok(r.ok && !r.edited, 'after 30 days a new rating');
ok((await one(`select count(*)::int n from mod_feedback where author_uid = 'P2' and kind = 'private'`)).n === 2, 'two ratings in history');

// appeal
page = await rpc('mod_feedback_list', ['M1', null, 20], 'P5');
ok(page.appeal === true, 'P5 is told this mod acted on them recently');
r = await rate('P5', 'M1', 1, ['unfair']);
ok(r.ok && r.appeal, 'rating tagged appeal');
row = await one(`select * from mod_feedback where author_uid = 'P5' and kind = 'private'`);
ok(row.appeal && row.needs_review, 'appeal goes to Reports');
ok((await rate('P6', 'M1', 1)).appeal === false, 'a strike 40 days ago is not an appeal');

// blanket: P7 rates 4 different mods within 24 h
for (const m of ['M2', 'M3', 'M4']) ok((await rate('P7', m, 1)).blanket === false, `P7 rates ${m}`);
r = await rate('P7', 'M5', 1);
ok(r.ok && r.blanket, '4th mod in 24 h marks blanket');
ok((await one(`select count(*)::int n from mod_feedback where author_uid = 'P7' and blanket`)).n === 4, 'all four ratings marked');
await q(`update mod_feedback set created_at = now() - interval '25 hours' where author_uid = 'P8'`);
for (const m of ['M2', 'M3', 'M4']) await rate('P8', m, 5);
await q(`update mod_feedback set created_at = now() - interval '25 hours' where author_uid = 'P8'`);
ok((await rate('P8', 'M5', 5)).blanket === false, '3 then 1 more a day later is not blanket');

// daily cap (10 new ratings) — P9 over 6 mods twice is not possible (one per mod), so lower it via rows
await q(`insert into mod_feedback (mod_uid, author_uid, kind, stars, status) select 'X' || g, 'P9', 'private', 3, 'closed' from generate_series(1, 10) g`);
ok((await rate('P9', 'M1', 3)).reason === 'limit', '10 new ratings a day');
await q(`delete from mod_feedback where author_uid = 'P9'`);

// ── the mod's month summary ────────────────────────────────────────────
// M2 this month: P7 (blanket), P8 (5★, created 25 h ago — still this month unless at month start)
await q(`delete from mod_feedback where kind = 'private'`);
for (const [u, s, tags] of [['P1', 5, ['kind', 'fair']], ['P2', 4, ['kind']], ['P3', 5, ['fair']], ['P4', 4, ['kind', 'clear']]]) {
  await rate(u, 'M3', s, tags);
}
let mm = await rpc('mod_feedback_my_month', [], 'M3');
ok(mm.staff && mm.enough === false && !('avg' in mm) && !('count' in mm), '4 ratings: not enough, no numbers leak');
await rate('P5', 'M3', 1, ['rude']); // M3 did not act on P5: counts
mm = await rpc('mod_feedback_my_month', [], 'M3');
ok(mm.enough && mm.count === 5 && Number(mm.avg) === 3.8, `5 ratings: ★3.8 from 5 (got ${mm.avg} / ${mm.count})`);
ok(JSON.stringify(mm.top) === '["kind","fair"]', `top tags kind, fair (got ${JSON.stringify(mm.top)})`);
ok(!JSON.stringify(mm).includes('P'), 'no writers in the summary');
// appeal + blanket are left out
await q(`insert into mod_actions (action, target_uid, actor_uid, created_at) values ('strike', 'P10', 'M4', now())`);
for (const u of ['P1', 'P2', 'P3', 'P4']) await rate(u, 'M4', 5);
await rate('P10', 'M4', 1); // appeal
for (const m of ['M1', 'M2', 'M3']) await rate('P12', m, 1);
await rate('P12', 'M4', 1); // P12's 4th mod → blanket
mm = await rpc('mod_feedback_my_month', [], 'M4');
ok(mm.enough === false, 'appeal and blanket ratings do not count toward 5');
await rate('P6', 'M4', 4);
mm = await rpc('mod_feedback_my_month', [], 'M4');
ok(mm.enough && mm.count === 5 && Number(mm.avg) === 4.8, `M4 ★4.8 from 5, appeal/blanket excluded (got ${mm.avg}/${mm.count})`);
// last month does not count
await q(`update mod_feedback set created_at = date_trunc('month', now()) - interval '1 day' where mod_uid = 'M3' and author_uid = 'P1'`);
ok((await rpc('mod_feedback_my_month', [], 'M3')).enough === false, 'last month is not this month');
// latest per player only (P1 rated M3 last month and again this month counts once)
ok((await rpc('mod_feedback_my_month', [], 'P1')).staff === false, 'players get nothing');
ok((await rpcErr('mod_feedback_my_month', [], null)) === 'sign in required', 'anon gets nothing');
page = await rpc('mod_feedback_list', ['M4', null, 20], 'M4');
ok(page.month?.enough === true && Number(page.month.avg) === 4.8, 'mod sees the summary on their own page');
page = await rpc('mod_feedback_list', ['M4', null, 20], 'P1');
ok(page.month === null, 'nobody else gets the month summary');

// ── admin ──────────────────────────────────────────────────────────────
ok((await rpcErr('mod_feedback_admin_overview', [], 'M1')) === 'admins only', 'mods cannot open the admin view');
const ov = await rpc('mod_feedback_admin_overview', [], 'ADM');
const m4 = ov.mods.find((m) => m.uid === 'M4');
ok(m4.ratings30 === 5 && Number(m4.avgStars30) === 4.8 && m4.appeal30 === 1 && m4.blanket30 === 1, 'M4: fair avg/count plus appeal and blanket counts');
const m1 = ov.mods.find((m) => m.uid === 'M1');
ok(m1.thanks === 4 && m1.thanks30 === 3 && m1.held >= 2, `M1 thanks all-time 4, 30 d 3 (got ${m1.thanks}/${m1.thanks30}), held notes`);
const m3 = ov.mods.find((m) => m.uid === 'M3');
ok(m3.ratingTags30.kind === 3 && m3.ratingTags30.rude === 1, 'rating tag counts per mod');
ok(ov.review >= 2, 'every pending note is in Review');
let qd = await rpc('mod_feedback_admin_queue', ['reports', null, null, 50], 'ADM');
const p10 = qd.items.find((i) => i.authorUid === 'P10');
ok(p10 && p10.appeal === true && p10.stars === 1 && p10.authorName === 'Player 10' && p10.sanction?.action === 'strike', 'appeal rating in Reports with writer and the strike');
const p12 = qd.items.find((i) => i.authorUid === 'P12');
ok(p12 && p12.blanket === true, 'blanket rating marked');
ok(!qd.items.some((i) => i.authorUid === 'P6' && i.modUid === 'M4'), 'a plain 4★ rating is not a queue item');
qd = await rpc('mod_feedback_admin_queue', ['all', 'M4', null, 50], 'ADM');
ok(qd.items.filter((i) => i.kind === 'private').length === 7, 'all ratings visible per mod');
qd = await rpc('mod_feedback_admin_queue', ['review', null, null, 50], 'ADM');
ok(qd.items.every((i) => i.kind === 'public') && qd.items.some((i) => i.authorUid === 'P5' && i.holdReason === 'sanctioned'), 'Review lists pending notes with the hold reason');
ok((await rpc('mod_feedback_admin_act', [p10.id, 'close', 'Mute was right'], 'ADM')).ok, 'close a rating');

// ── stats always match ─────────────────────────────────────────────────
const truth = await q(`select mod_uid, count(*)::int n from mod_feedback_thanks group by 1`);
const stats = await q(`select mod_uid, thanks from mod_feedback_stats`);
ok(truth.every((t) => stats.find((s) => s.mod_uid === t.mod_uid)?.thanks === t.n), 'thanks stats match the rows');

// ── closed to direct access ────────────────────────────────────────────
await db.exec(`set role authenticated`);
let denied = 0;
for (const t of ['mod_feedback', 'mod_feedback_thanks', 'mod_feedback_stats']) {
  try { await q(`select * from public.${t}`); } catch (e) { denied++; }
}
await db.exec(`reset role`);
ok(denied === 3, 'tables are closed to direct reads');

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
