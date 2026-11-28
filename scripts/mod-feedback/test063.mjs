// PGlite test of supabase/063b_mod_feedback.sql on top of 038 (its helpers).
//
//   node scripts/mod-feedback/test063.mjs
//
// Stubs what the live database provides (firebase_uid, user_roles,
// user_identity_base, mod_actions, squad_codes, _squad_valid_device, cron),
// then walks every path: notes, edits, private reports, the guards, the
// revenge hold, flags, disputes and the admin queue.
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
const submit = (uid, mod, kind, tags, body, device = `dev-${uid}`) =>
  rpc('mod_feedback_submit', [mod, kind, tags, body, device], uid);
const GOOD = 'Always calm and explains the rules before muting anyone.';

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
const SQL = sql('063b_mod_feedback.sql');
await db.exec(SQL);
await db.exec(SQL); // idempotent
ok((await one(`select count(*)::int n from cron.job where jobname = 'mod-feedback-retention'`)).n === 1, 'retention job scheduled once');

// ── people ─────────────────────────────────────────────────────────────
const OLD = Date.now() - 400 * 86400000;
const people = [
  ['ADM', 'Admin', OLD], ['M1', 'Mod One', OLD], ['M2', 'Mod Two', OLD], ['J1', 'Junior One', OLD],
  ['M3', 'Mod 3', OLD], ['M4', 'Mod 4', OLD], ['M5', 'Mod 5', OLD], ['M6', 'Mod 6', OLD],
  ['P1', 'Player 1', OLD], ['P2', 'Player 2', OLD], ['P3', 'Player 3', OLD], ['P4', 'Player 4', OLD],
  ['P5', 'Player 5', OLD], ['P6', 'Player 6', OLD], ['P7', 'Player 7', OLD], ['P8', 'Player 8', OLD],
  ['NEW', 'Newbie', Date.now() - 2 * 86400000], ['BAN', 'Banned', OLD],
];
for (const [uid, name, at] of people) {
  await q(`insert into user_identity_base (uid, display_name, email, created_at_ms) values ($1, $2, $3, $4)`,
    [uid, name, `${uid.toLowerCase()}@x.com`, at]);
}
await q(`insert into user_roles (uid, is_admin) values ('ADM', true)`);
await q(`insert into user_roles (uid, is_moderator) values ('M1', true), ('M2', true), ('M3', true), ('M4', true), ('M5', true), ('M6', true)`);
await q(`insert into user_roles (uid, is_baby_mod) values ('J1', true)`);
await q(`insert into squad_codes (uid, code, device) values ('M1', 'AAAAAA', 'dev-M1')`);
await q(`insert into mod_actions (action, target_uid, target_email, actor_uid, is_permanent) values ('ban', 'BAN', 'ban@x.com', 'M2', true)`);
// M1 muted P5 ten days ago (revenge window) and P6 forty days ago (outside it).
await q(`insert into mod_actions (action, reason, target_email, actor_uid, created_at) values
          ('mute', 'spam in trade chat', 'p5@x.com', 'M1', now() - interval '10 days'),
          ('strike', 'old', 'p6@x.com', 'M1', now() - interval '40 days')`);

// ── reading before anything exists ─────────────────────────────────────
ok(JSON.stringify(await rpc('mod_feedback_summary', [], null)) === '{}', 'summary empty, anon can read');
let page = await rpc('mod_feedback_list', ['M1', null, 20], null);
ok(page.items.length === 0 && page.mine === null && page.next === null && page.stats.notes === 0, 'empty list for anon');

// ── writing a public note ──────────────────────────────────────────────
let r = await submit('P1', 'M1', 'public', ['kind', 'fair', 'kind'], `  ${GOOD}  `);
ok(r.ok && r.status === 'visible', 'P1 note is live');
let row = await one(`select * from mod_feedback where author_uid = 'P1' and mod_uid = 'M1'`);
ok(row.body === GOOD && row.tags.length === 2 && row.author_device === 'dev-P1', 'trimmed, tags deduped, device kept');
let sum = await rpc('mod_feedback_summary', [], 'P2');
ok(sum.M1?.notes === 1 && sum.M1.tags.kind === 1 && sum.M1.tags.fair === 1, 'summary counts the note and its tags');

page = await rpc('mod_feedback_list', ['M1', null, 20], 'P2');
ok(page.items.length === 1 && page.items[0].mine === false && page.mine === null, 'others see it, not as theirs');
ok(!('author_uid' in page.items[0]) && !('authorUid' in page.items[0]), 'no author in the public list');
ok(page.items[0].disputed === false && page.isSelf === false, 'dispute state hidden from players');
page = await rpc('mod_feedback_list', ['M1', null, 20], 'P1');
ok(page.items[0].mine === true && page.mine?.status === 'visible', 'author sees their own note');

// ── input checks ───────────────────────────────────────────────────────
ok((await submit('P2', 'M1', 'shout', ['kind'], GOOD)).reason === 'bad_kind', 'bad kind');
ok((await submit('P2', 'M1', 'public', [], GOOD)).reason === 'bad_tags', 'no tags');
ok((await submit('P2', 'M1', 'public', ['kind', 'fair', 'clear', 'fast'], GOOD)).reason === 'bad_tags', '4 tags');
ok((await submit('P2', 'M1', 'public', ['bestmod'], GOOD)).reason === 'bad_tags', 'unknown tag');
ok((await submit('P2', 'M1', 'public', ['abuse'], GOOD)).reason === 'bad_tags', 'private tag on a public note');
ok((await submit('P2', 'M1', 'public', ['kind'], 'nice')).reason === 'too_short', 'too short');
ok((await submit('P2', 'M1', 'public', ['kind'], 'x'.repeat(301))).reason === 'too_long', 'too long (public 300)');
ok((await submit('P2', 'M1', 'private', ['abuse', 'rude'], GOOD)).reason === 'bad_tags', 'private needs exactly one reason');
ok((await submit('P2', 'M1', 'private', ['kind'], GOOD)).reason === 'bad_tags', 'public tag on a private report');
ok((await submit('P2', 'M1', 'private', ['abuse'], 'x'.repeat(501))).reason === 'too_long', 'too long (private 500)');
ok((await submit('P2', 'M1', 'public', ['kind'], GOOD, 'x')).reason === 'device', 'bad device id');
ok((await submit('M1', 'M1', 'public', ['kind'], GOOD)).reason === 'self', 'not about yourself');
ok((await submit('P3', 'M1', 'public', ['kind'], GOOD, 'dev-M1')).reason === 'self', "not from the mod's phone");
ok((await submit('P2', 'P3', 'public', ['kind'], GOOD)).reason === 'not_staff', 'players are not staff');
ok((await submit('P2', 'ADM', 'public', ['kind'], GOOD)).reason === 'not_staff', 'admins are not on the list');
ok((await submit('NEW', 'M1', 'public', ['kind'], GOOD)).reason === 'too_new', 'new accounts wait 7 days');
ok((await submit('BAN', 'M1', 'public', ['kind'], GOOD)).reason === 'banned', 'banned players cannot write');
ok((await rpcErr('mod_feedback_submit', ['M1', 'public', ['kind'], GOOD, 'dev-anon'], null)) === 'sign in required', 'anon cannot write');
const many = await submit('P8', 'J1', 'public', ['kind'], `Line one${'\n'.repeat(6)}line two is here`);
ok(many.ok && (await one(`select body from mod_feedback where author_uid = 'P8'`)).body === 'Line one\n\nline two is here', 'blank lines collapsed');

// ── one per phone, edits ───────────────────────────────────────────────
ok((await submit('P4', 'M1', 'public', ['fair'], GOOD, 'dev-P1')).reason === 'device_used', "an alt on P1's phone can't add a second note");
ok((await submit('P4', 'J1', 'public', ['fair'], GOOD, 'dev-P1')).ok, 'same phone, different mod is fine');
r = await submit('P1', 'M1', 'public', ['helpful'], 'Helped me get my scammed pet reported fast.');
ok(r.ok && r.edited && r.status === 'visible', 'writing again edits');
ok((await one(`select count(*)::int n from mod_feedback where author_uid = 'P1' and mod_uid = 'M1'`)).n === 1, 'still one note');
sum = await rpc('mod_feedback_summary', [], 'P2');
ok(sum.M1.notes === 1 && sum.M1.tags.helpful === 1 && !sum.M1.tags.kind, 'stats follow the edit');

// ── revenge hold ───────────────────────────────────────────────────────
r = await submit('P5', 'M1', 'public', ['too_strict'], 'Muted me for nothing, worst mod ever honestly.');
ok(r.ok && r.status === 'held', 'note from a player M1 muted 10 days ago waits for an admin');
r = await submit('P6', 'M1', 'public', ['too_strict'], 'Struck me once, a bit harsh but okay in the end.');
ok(r.ok && r.status === 'visible', 'a strike 40 days ago does not hold');
sum = await rpc('mod_feedback_summary', [], 'P2');
ok(sum.M1.notes === 2, 'held note not counted');
page = await rpc('mod_feedback_list', ['M1', null, 20], 'P2');
ok(page.items.length === 2 && !page.items.some((i) => i.body.startsWith('Muted')), 'held note not listed');
page = await rpc('mod_feedback_list', ['M1', null, 20], 'P5');
ok(page.mine?.status === 'held', 'author sees it is waiting');
r = await submit('P5', 'M1', 'public', ['too_strict'], 'Muted me, I think it was too harsh for one message.');
ok(r.ok && r.status === 'held', 'editing a held note keeps it held');

// ── private reports ────────────────────────────────────────────────────
r = await submit('P2', 'M1', 'private', ['abuse'], 'He banned my friend because they argued about a trade.');
ok(r.ok && r.status === 'open', 'private report sent');
ok((await submit('P2', 'M1', 'private', ['rude'], 'And he was rude to me in DMs as well today.')).reason === 'limit_mod', 'one report per mod per day');
ok((await submit('P2', 'J1', 'private', ['rude'], 'Rude in group chat to new players all day.')).ok, '2nd report');
ok((await submit('P2', 'M2', 'private', ['ignores'], 'Ignores scam reports in the trade channel.')).ok, '3rd report');
ok((await submit('P2', 'M3', 'private', ['other'], 'Something else that happened yesterday.')).reason === 'limit', '3 reports a day');
sum = await rpc('mod_feedback_summary', [], 'P3');
ok(sum.M1.notes === 2 && !sum.M2, 'reports never reach the summary');
page = await rpc('mod_feedback_list', ['M1', null, 20], 'P2');
ok(page.items.every((i) => !i.body.startsWith('He banned')), 'reports never reach the list');

// ── public daily limit ─────────────────────────────────────────────────
for (const m of ['M2', 'M3', 'M4', 'M5', 'J1']) {
  ok((await submit('P7', m, 'public', ['kind'], GOOD)).ok, `P7 note about ${m}`);
}
ok((await submit('P7', 'M6', 'public', ['kind'], GOOD)).reason === 'limit', '5 new notes a day');
ok((await submit('P7', 'M2', 'public', ['fair'], GOOD)).ok, 'edits are not limited');

// ── flags ──────────────────────────────────────────────────────────────
const p6note = (await one(`select id from mod_feedback where author_uid = 'P6' and mod_uid = 'M1'`)).id;
const p1note = (await one(`select id from mod_feedback where author_uid = 'P1' and mod_uid = 'M1'`)).id;
ok((await rpc('mod_feedback_flag', [p1note, 'untrue'], 'P1')).reason === 'own', "can't flag your own note");
ok((await rpc('mod_feedback_flag', [p1note, 'boring'], 'P2')).reason === 'bad_reason', 'flag reason checked');
ok((await rpc('mod_feedback_flag', [p1note, 'untrue'], 'NEW')).reason === 'too_new', 'new accounts cannot flag');
ok((await rpc('mod_feedback_flag', [p1note, 'untrue'], 'P2')).ok, 'P2 flags');
ok((await rpc('mod_feedback_flag', [p1note, 'untrue'], 'P2')).already, 'second flag from P2 ignored');
ok((await rpc('mod_feedback_flag', [p1note, 'spam'], 'M2')).ok, 'staff can flag');
row = await one(`select * from mod_feedback where id = $1`, [p1note]);
ok(row.flag_count === 1 && row.status === 'visible' && row.needs_review, 'staff flag does not count, note queued');
page = await rpc('mod_feedback_list', ['M1', null, 20], 'P2');
ok(page.items.find((i) => i.id === p1note)?.flagged === true, 'flagger sees they flagged it');
await rpc('mod_feedback_flag', [p1note, 'abusive'], 'P3');
ok((await rpc('mod_feedback_flag', [p1note, 'personal'], 'P4')).ok, '3rd counting flag');
row = await one(`select * from mod_feedback where id = $1`, [p1note]);
ok(row.status === 'held' && row.hold_reason === 'flags' && row.flag_count === 3, '3 player flags hold the note');
ok((await rpc('mod_feedback_flag', [p1note, 'untrue'], 'P6')).reason === 'not_found', "held notes can't be flagged");
ok((await rpc('mod_feedback_summary', [], 'P2')).M1.notes === 1, 'held note leaves the count');

// ── disputes ───────────────────────────────────────────────────────────
ok((await rpc('mod_feedback_flag', [p6note, 'nah'], 'M1')).reason === 'bad_reason', 'dispute needs a real reason');
r = await rpc('mod_feedback_flag', [p6note, 'I never struck this player, check the mod log.'], 'M1');
ok(r.ok && r.disputed, 'mod disputes a note about them');
row = await one(`select * from mod_feedback where id = $1`, [p6note]);
ok(row.status === 'visible' && row.needs_review && row.dispute_reason.startsWith('I never'), 'disputed note stays up and goes to the admin');
page = await rpc('mod_feedback_list', ['M1', null, 20], 'M1');
ok(page.isSelf && page.items.find((i) => i.id === p6note)?.disputed === true, 'the mod sees their dispute');
ok((await submit('M1', 'M2', 'public', ['fair'], GOOD)).ok, 'mods can write about other mods');

// ── admin ──────────────────────────────────────────────────────────────
ok((await rpcErr('mod_feedback_admin_overview', [], 'M1')) === 'admins only', 'mods cannot open the admin view');
ok((await rpcErr('mod_feedback_admin_queue', ['reports', null, null, 20], 'P1')) === 'admins only', 'players cannot read reports');
ok((await rpcErr('mod_feedback_admin_act', [p1note, 'remove', null], 'M1')) === 'admins only', 'mods cannot remove notes');
ok((await rpcErr('mod_feedback_admin_queue', ['everything', null, null, 20], 'ADM')) === 'bad view', 'bad view');

let ov = await rpc('mod_feedback_admin_overview', [], 'ADM');
ok(ov.reports === 3, `3 reports waiting (got ${ov.reports})`);
ok(ov.review === 3, `3 notes to review: P5 held, P1 flagged, P6 disputed (got ${ov.review})`);
const m1 = ov.mods.find((m) => m.uid === 'M1');
ok(m1 && m1.name === 'Mod One' && m1.role === 'mod' && m1.openReports === 1 && m1.reports30 === 1 && m1.held === 2 && m1.notes === 1, 'M1 scorecard');
ok(ov.mods.find((m) => m.uid === 'J1')?.role === 'jmd' && !ov.mods.some((m) => m.uid === 'ADM'), 'JMD listed, admin not');

let qd = await rpc('mod_feedback_admin_queue', ['review', null, null, 20], 'ADM');
const held5 = qd.items.find((i) => i.authorUid === 'P5');
ok(held5 && held5.authorName === 'Player 5' && held5.modName === 'Mod One' && held5.holdReason === 'sanctioned', 'admin sees who wrote the held note');
ok(held5.sanction?.action === 'mute' && held5.sanction.reason === 'spam in trade chat', 'admin sees the mute behind it');
const flagged1 = qd.items.find((i) => i.id === p1note);
ok(flagged1.flags.untrue === 1 && flagged1.flags.spam === 1 && flagged1.staffFlags === 1, 'flag reasons and staff flags shown');
ok(qd.items.find((i) => i.id === p6note)?.dispute?.reason.startsWith('I never'), 'dispute shown');
qd = await rpc('mod_feedback_admin_queue', ['reports', 'M1', null, 20], 'ADM');
ok(qd.items.length === 1 && qd.items[0].authorUid === 'P2' && qd.items[0].tags[0] === 'abuse', 'reports filtered to one mod');

// paging
qd = await rpc('mod_feedback_admin_queue', ['all', null, null, 2], 'ADM');
ok(qd.items.length === 2 && qd.next === qd.items[1].id, 'page 1');
const qd2 = await rpc('mod_feedback_admin_queue', ['all', null, qd.next, 2], 'ADM');
ok(qd2.items.length === 2 && qd2.items[0].id < qd.next, 'page 2 continues');

// decisions
const p5note = held5.id;
ok((await rpc('mod_feedback_admin_act', [p5note, 'close', null], 'ADM')).reason === 'bad_action', "public notes can't be 'closed'");
ok((await rpc('mod_feedback_admin_act', [p5note, 'approve', 'Fair criticism'], 'ADM')).ok, 'approve held note');
row = await one(`select * from mod_feedback where id = $1`, [p5note]);
ok(row.status === 'visible' && !row.needs_review && row.reviewed_by === 'ADM' && row.review_note === 'Fair criticism', 'approved and stamped');
ok((await rpc('mod_feedback_summary', [], 'P2')).M1.notes === 2, 'approved note counts');
ok((await rpc('mod_feedback_admin_act', [p6note, 'approve', null], 'ADM')).ok, 'dispute rejected: note stays');
ok((await rpc('mod_feedback_admin_act', [p1note, 'remove', 'Not true'], 'ADM')).ok, 'remove flagged note');
ok((await submit('P1', 'M1', 'public', ['kind'], GOOD)).reason === 'removed', 'removed note cannot be rewritten');
page = await rpc('mod_feedback_list', ['M1', null, 20], 'P1');
ok(page.mine?.status === 'removed', 'author sees it was removed');
const rep = (await rpc('mod_feedback_admin_queue', ['reports', 'M1', null, 20], 'ADM')).items[0];
ok((await rpc('mod_feedback_admin_act', [rep.id, 'remove', null], 'ADM')).reason === 'bad_action', "reports can't be 'removed'");
ok((await rpc('mod_feedback_admin_act', [rep.id, 'close', 'Talked to M1'], 'ADM')).ok, 'close a report');
ov = await rpc('mod_feedback_admin_overview', [], 'ADM');
ok(ov.reports === 2 && ov.review === 0, `queues shrink (reports ${ov.reports}, review ${ov.review})`);
ok(ov.mods.find((m) => m.uid === 'M1').reports30 === 1 && ov.mods.find((m) => m.uid === 'M1').openReports === 0, 'report still counts in the 30-day number');
qd = await rpc('mod_feedback_admin_queue', ['done', null, null, 20], 'ADM');
ok(qd.items.length === 4 && qd.items.every((i) => i.reviewedBy === 'ADM'), 'done view lists the 4 decisions');

// approve resets flags: new flags start from zero
const p7m2 = (await one(`select id from mod_feedback where author_uid = 'P7' and mod_uid = 'M2'`)).id;
for (const u of ['P1', 'P3']) await rpc('mod_feedback_flag', [p7m2, 'untrue'], u);
await rpc('mod_feedback_admin_act', [p7m2, 'approve', null], 'ADM');
await rpc('mod_feedback_flag', [p7m2, 'untrue'], 'P4');
row = await one(`select * from mod_feedback where id = $1`, [p7m2]);
ok(row.status === 'visible' && row.flag_count === 1, 'after approval it takes 3 new flags to hold again');

// ── stats always match the notes ───────────────────────────────────────
const truth = await q(`select mod_uid, count(*)::int n from mod_feedback where kind = 'public' and status = 'visible' group by 1`);
const stats = await q(`select mod_uid, notes from mod_feedback_stats`);
ok(truth.every((t) => stats.find((s) => s.mod_uid === t.mod_uid)?.notes === t.n)
   && stats.every((s) => s.notes === (truth.find((t) => t.mod_uid === s.mod_uid)?.n || 0)), 'stats table matches the notes');

// ── list paging ────────────────────────────────────────────────────────
page = await rpc('mod_feedback_list', ['J1', null, 2], 'P2');
ok(page.items.length === 2 && page.next, 'J1 page 1');
const page2 = await rpc('mod_feedback_list', ['J1', page.next, 2], 'P2');
ok(page2.items.length === 1 && page2.next === null && page2.mine === null, 'J1 page 2 ends, mine only on page 1');

// ── retention ──────────────────────────────────────────────────────────
await q(`update mod_feedback set reviewed_at = now() - interval '181 days' where id in ($1, $2)`, [p1note, rep.id]);
await q(`delete from public.mod_feedback where status in ('closed', 'removed') and reviewed_at < now() - interval '180 days'`);
ok((await one(`select count(*)::int n from mod_feedback where id in ($1, $2)`, [p1note, rep.id])).n === 0, 'old handled rows purged');
ok((await one(`select count(*)::int n from mod_feedback_flags where feedback_id = $1`, [p1note])).n === 0, 'their flags went with them');

// ── nothing is reachable without the functions ────────────────────────
await db.exec(`set role authenticated`);
let denied = 0;
for (const t of ['mod_feedback', 'mod_feedback_flags', 'mod_feedback_stats']) {
  try { await q(`select * from public.${t}`); } catch (e) { denied++; }
}
await db.exec(`reset role`);
ok(denied === 3, 'tables are closed to direct reads');

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
