/**
 * Cloud Functions for the daily moderator report (owner request 2026-12-03).
 * Report only: nothing here changes a ban, a role or a report.
 *
 * logBanChangeToModActions
 *   RTDB /banned_users_by_email/{key} onWrite → one public.mod_actions_server
 *   row (supabase/070; own table so the in-app Mod Log does not double). The writer's uid comes from the auth context, so a
 *   phone cannot skip, forge or fake this row (the app's own row is
 *   fire-and-forget and a mod may insert rows with any content). Writes that
 *   change nothing a moderator does (bannedAt stamp, device tags) are skipped.
 *   Writes by a non-staff account are logged too, with actor_role null — the
 *   RTDB rules let any client touch this node, and the report flags it.
 *   Needs supabase/070 applied first; before that the insert fails and is
 *   only logged.
 *
 * stampReportResolution
 *   RTDB /user_reports/{id}/status onUpdate → /report_resolutions/{id}
 *   { status, by, byName, byRole, at, category, type, createdAt, userId }.
 *   The inbox only stores open/done, so this is the only record of WHO
 *   closed a complaint or ban appeal and WHEN. Separate node (no client
 *   read/write; root rules deny), so user_reports' validation is untouched.
 *
 * Cost: moderation volume is tens of writes a day → a few hundred
 * invocations a month, inside the free tier. One small Supabase insert per
 * ban change, one small RTDB write per resolved complaint.
 *
 * Deploy (owner OK first):
 *   ./functions-deploy/deploy.sh logBanChangeToModActions stampReportResolution
 */

const admin = require('firebase-admin');
const functions = require('firebase-functions/v1');
const { getSupabaseAdmin } = require('./_supabaseAdmin');
const { classifyBanChange, roleFromFlags, decodeBanKey } = require('./_modReportLog');

if (!admin.apps.length) admin.initializeApp();

// Keep in sync with mirrorBansToSupabase.js / database.rules.json.
const OWNER_EMAILS = new Set([
  'thesolanalabs@gmail.com',
  'sohailnasir74business@gmail.com',
  'sohailnasir74@gmail.com',
]);
const FLAGS = ['admin', 'isAdmin', 'isSeniorMod', 'isModerator', 'isBabyMod'];

async function writerInfo(context) {
  if (context.authType === 'ADMIN') return { uid: null, name: null, role: 'system' };
  const uid = context.auth?.uid || null;
  if (!uid) return { uid: null, name: null, role: null };
  const token = context.auth?.token || {};
  const isOwner = token.email_verified === true && OWNER_EMAILS.has(String(token.email || '').toLowerCase());
  const db = admin.database();
  const [flags, name] = await Promise.all([
    Promise.all(FLAGS.map((f) => db.ref(`users/${uid}/${f}`).once('value').then((s) => [f, s.val()]).catch(() => [f, null])))
      .then(Object.fromEntries),
    db.ref(`users/${uid}/displayName`).once('value').then((s) => s.val()).catch(() => null),
  ]);
  return { uid, name: typeof name === 'string' ? name.slice(0, 80) : null, role: roleFromFlags(flags, isOwner) };
}

exports.logBanChangeToModActions = functions
  .runWith({ secrets: ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'], memory: '128MB', timeoutSeconds: 30 })
  .database.ref('/banned_users_by_email/{emailKey}')
  .onWrite(async (change, context) => {
    try {
      const parsed = Date.parse(context.timestamp);
      const eventMs = Number.isNaN(parsed) ? Date.now() : parsed;
      const before = change.before.exists() ? change.before.val() : null;
      const after = change.after.exists() ? change.after.val() : null;
      const what = classifyBanChange(before, after, eventMs);
      if (!what) return null;

      const rec = after || before || {};
      const email = (typeof rec.email === 'string' && rec.email.trim().toLowerCase()) || decodeBanKey(context.params.emailKey);
      const actor = await writerInfo(context);
      const { error } = await getSupabaseAdmin().from('mod_actions_server').insert({
        target_uid: typeof rec.userId === 'string' && rec.userId ? rec.userId : null,
        target_email: email,
        target_name: typeof rec.displayName === 'string' ? rec.displayName.slice(0, 80) : null,
        action: what.action,
        reason: what.reason,
        strike_count: what.strikeCount,
        duration_minutes: what.durationMinutes,
        banned_until_ms: what.bannedUntilMs,
        is_permanent: what.isPermanent,
        actor_uid: actor.uid,
        actor_name: actor.name,
        actor_role: actor.role,
        created_at: new Date(eventMs).toISOString(),
      });
      if (error) functions.logger.error('[modReportLog] insert failed', { error: error.message });
    } catch (err) {
      functions.logger.error('[modReportLog] ban log failed', { error: err?.message });
    }
    return null;
  });

exports.stampReportResolution = functions
  .runWith({ memory: '128MB', timeoutSeconds: 30 })
  .database.ref('/user_reports/{id}/status')
  .onUpdate(async (change, context) => {
    try {
      const status = change.after.val();
      if (status === change.before.val()) return null;
      const parsed = Date.parse(context.timestamp);
      const at = Number.isNaN(parsed) ? Date.now() : parsed;
      const actor = await writerInfo(context);
      const report = (await change.after.ref.parent.once('value')).val() || {};
      await admin.database().ref(`report_resolutions/${context.params.id}`).set({
        status: typeof status === 'string' ? status : null,
        by: actor.uid,
        byName: actor.name,
        byRole: actor.role,
        at,
        category: typeof report.category === 'string' ? report.category : null,
        type: typeof report.type === 'string' ? report.type : null,
        createdAt: typeof report.createdAt === 'number' ? report.createdAt : null,
        userId: typeof report.userId === 'string' ? report.userId : null,
      });
    } catch (err) {
      functions.logger.error('[modReportLog] resolution stamp failed', { error: err?.message });
    }
    return null;
  });
