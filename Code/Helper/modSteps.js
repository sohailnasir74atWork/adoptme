/**
 * modSteps.js — Mod tools follow the "Rules for mods" (2026-11-29).
 *
 *   warn first     a Warn action (reason required) the player sees once:
 *                  RTDB mod_warnings/{uid}/{pushId} + mod_actions 'warn'
 *   reasons        warn / mute / strike / ban need a quick-reason chip or
 *                  >= REASON_MIN characters (RTDB rule: >= 3 for non-admins)
 *   step by step   warn → strike 1 → strike 2 → ask an admin. MOD / JMD
 *                  can't skip a strike; mutes need a warning in the last
 *                  24 h and stay <= 120 min. Admins are exempt.
 *   permanent ban  admin only. MOD / JMD "Ask admin for permanent ban"
 *                  (reason + 1-3 screenshots) → Supabase ban_requests.
 *   deletes        chat message deletes are logged (mod_actions 'delete').
 *
 * Server: supabase/066_mod_tools_steps.sql, database.rules.json. Reads are
 * on tap only (Mod Tools / a dashboard profile): one RTDB record read and
 * one small RPC. The player's warnings: one read of their own node per
 * app session (ModWarningGate), then deleted.
 */

import { ref, get, push, remove, serverTimestamp } from '@react-native-firebase/database';
import { supabase } from '../Supabase/client';
import { logModAction, normalizeEmail } from '../Supabase/modLogBackend';

export const REASON_MIN = 5;
export const QUICK_REASONS = ['Spam', 'Scamming', 'Harassment', 'Inappropriate content', 'Ban evasion', 'Rude to players', 'Off-topic after a warning'];
export const MOD_MUTE_CHIPS = [5, 10, 30, 45, 60, 120];
export const JMD_MUTE_CHIPS = [5, 15, 30, 45, 60, 120];
export const MOD_MUTE_MAX = 120;

/** A chip, or at least REASON_MIN characters. */
export const reasonOk = (reason) => {
  const r = String(reason || '').trim();
  return QUICK_REASONS.includes(r) || r.length >= REASON_MIN;
};

/**
 * The next step for this player: 'warn' | 'strike1' | 'strike2' | 'ban_request'.
 * strikeCount is the live RTDB record's (0 when none).
 */
export const nextStep = ({ warn30 = 0, strikeCount = 0 } = {}) => {
  const s = Number(strikeCount) || 0;
  if (s >= 2) return 'ban_request';
  if (s === 1) return 'strike2';
  return warn30 > 0 ? 'strike1' : 'warn';
};

/** May this person apply strike `level` now? Admins: always. */
export const strikeAllowed = (level, { isAdmin = false, strikeCount = 0 } = {}) => {
  if (isAdmin) return true;
  const s = Number(strikeCount) || 0;
  return level <= 2 && level <= s + 1;
};

/** null = allowed, else 'warn_first' | 'too_long'. Admins: always allowed. */
export const muteProblem = (minutes, { isAdmin = false, warn24h = 0 } = {}) => {
  if (isAdmin) return null;
  if (!(minutes > 0) || minutes > MOD_MUTE_MAX) return 'too_long';
  if (!(warn24h > 0)) return 'warn_first';
  return null;
};

export const STEP_LABEL = {
  warn: 'Warn first',
  strike1: 'Strike 1',
  strike2: 'Strike 2',
  ban_request: 'Ask an admin for a permanent ban',
};

/**
 * What has been done to this player: the live record's strike and the
 * last 30 days of warnings. { strikeCount, warn30, warn24h, lastWarnAt,
 * lastWarnReason, lastWarnBy, pendingBanRequest }. Never throws.
 */
export const fetchPlayerSteps = async ({ db, email, uid }) => {
  const out = { strikeCount: 0, warn30: 0, warn24h: 0, lastWarnAt: null, lastWarnReason: null, lastWarnBy: null, pendingBanRequest: false };
  const norm = normalizeEmail(email);
  try {
    if (db && norm) {
      const snap = await get(ref(db, `banned_users_by_email/${norm.replace(/\./g, '(dot)')}`));
      const v = snap.exists() ? snap.val() : null;
      out.strikeCount = Number(v?.strikeCount) || 0;
    }
  } catch (e) { /* staff read; keep 0 */ }
  try {
    const { data, error } = await supabase.rpc('mod_steps_for_user', { p_email: norm, p_uid: uid || null });
    if (error) throw error;
    Object.assign(out, {
      warn30: Number(data?.warn30) || 0,
      warn24h: Number(data?.warn24h) || 0,
      lastWarnAt: data?.lastWarnAt || null,
      lastWarnReason: data?.lastWarnReason || null,
      lastWarnBy: data?.lastWarnBy || null,
      pendingBanRequest: !!data?.pendingBanRequest,
    });
  } catch (e) { /* 066 not applied yet: no warning history */ }
  return out;
};

/**
 * Warn a player: they see it once (RTDB), and it is logged. Returns true
 * when the warning reached the player. Throws nothing.
 */
export const sendWarning = async ({ db, target, reason, actor, source = 'group_chat' }) => {
  const text = String(reason || '').trim().slice(0, 300);
  if (!db || !target?.id || !reasonOk(text)) return false;
  try {
    await push(ref(db, `mod_warnings/${target.id}`), {
      reason: text,
      at: serverTimestamp(),
      byName: String(actor?.displayName || 'Moderator').slice(0, 60),
    });
  } catch (e) {
    return false;
  }
  if (target.email) {
    logModAction({
      action: 'warn',
      targetEmail: target.email,
      targetUid: target.id,
      targetName: target.displayName || null,
      reason: text,
      actorUid: actor?.id || null,
      actorName: actor?.displayName || null,
      actorRole: actor?.role || null,
      source,
    }).catch(() => {});
  }
  return true;
};

/** Log a chat delete (one message or "delete all"). Fire-and-forget. */
// source: 'group_chat' (default), 'review' or 'status' — the last two were
// added 2026-12-03 (supabase/070) so the daily mod report sees review and
// status removals, which used to leave no trace.
export const logDelete = ({ targetUid, targetName = null, count = 1, actor, reason = null, source = 'group_chat' }) => {
  if (!targetUid) return Promise.resolve(false);
  return logModAction({
    action: 'delete',
    targetUid,
    targetName,
    itemCount: count,
    reason,
    actorUid: actor?.id || null,
    actorName: actor?.displayName || null,
    actorRole: actor?.role || null,
    source,
  });
};

/** The `actor` shape logDelete takes, for the signed-in staff member. */
export const staffActorOf = (user, isAdmin) => ({
  id: user?.id || null,
  displayName: user?.displayName || null,
  role: isAdmin ? 'admin' : (user?.isModerator ? 'moderator' : (user?.isBabyMod ? 'baby_mod' : null)),
});

// ── Ban requests ──────────────────────────────────────────────────────────

export const createBanRequest = async ({ target, reason, evidenceUrls, actorName }) => {
  const { data, error } = await supabase.rpc('ban_request_create', {
    p_target_email: target?.email || null,
    p_target_uid: target?.id || null,
    p_target_name: target?.displayName || null,
    p_reason: String(reason || '').trim(),
    p_evidence: evidenceUrls || [],
    p_actor_name: actorName || null,
  });
  if (error) throw error;
  return data || { ok: false, reason: 'unknown' };
};

export const banRequestReasonText = (res) => ({
  not_staff: 'Only MODs and Junior Mods can ask for a ban.',
  no_target: 'This player has no email on file.',
  need_reason: `Give a reason (at least ${REASON_MIN} characters).`,
  too_long: 'Keep the reason under 500 characters.',
  need_evidence: 'Attach at least one screenshot as proof.',
  self: "You can't ask to ban yourself.",
  already_pending: 'An admin already has a ban request for this player.',
  limit: "That's 10 requests today. Try again tomorrow.",
}[res?.reason] || 'Could not send the request. Try again.');

export const adminBanRequests = async (view = 'pending', { before = null } = {}) => {
  const { data, error } = await supabase.rpc('ban_requests_admin_list', { p_view: view, p_before: before, p_limit: 20 });
  if (error) throw error;
  return data || { items: [], next: null, pending: 0 };
};

export const decideBanRequest = async (id, decision, note = null) => {
  const { data, error } = await supabase.rpc('ban_request_decide', { p_id: id, p_decision: decision, p_note: note });
  if (error) throw error;
  return data || { ok: false, reason: 'unknown' };
};

// ── The player's side ─────────────────────────────────────────────────────

/** This user's unread warnings, oldest first. One read; [] on failure. */
export const readMyWarnings = async (db, uid) => {
  if (!db || !uid) return [];
  try {
    const snap = await get(ref(db, `mod_warnings/${uid}`));
    if (!snap.exists()) return [];
    return Object.entries(snap.val() || {})
      .map(([id, w]) => ({ id, reason: String(w?.reason || ''), at: Number(w?.at) || 0, byName: w?.byName || '' }))
      .filter((w) => w.reason)
      .sort((a, b) => a.at - b.at);
  } catch (e) {
    return [];
  }
};

/** Seen: remove them all. */
export const clearMyWarnings = async (db, uid) => {
  if (!db || !uid) return;
  try { await remove(ref(db, `mod_warnings/${uid}`)); } catch (e) { /* next launch shows them again */ }
};
