/**
 * Pure helpers for the daily moderator report's server-side log
 * (functions/modReportLog.js). No Firebase imports, so they unit-test plainly.
 *
 * A ban record (banned_users_by_email/{key}) is ONE live record that every
 * mute, strike, ban and unban overwrites. Comparing the record before and
 * after a write tells us what the staff member did, without trusting the
 * phone's own log row.
 */

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

const strikesOf = (r) => (r && isNum(r.strikeCount) ? Math.trunc(r.strikeCount) : 0);
const untilOf = (r) => (r ? r.bannedUntil : undefined);

/**
 * What a write to a ban record means.
 * @returns {null | {action, strikeCount, durationMinutes, bannedUntilMs, isPermanent, reason}}
 *   null = nothing a moderator did (bannedAt stamp, device tags, same values).
 */
function classifyBanChange(before, after, eventMs) {
  const b = before && typeof before === 'object' ? before : null;
  const a = after && typeof after === 'object' ? after : null;
  if (!b && !a) return null;
  if (!a) {
    return { action: 'unban', strikeCount: strikesOf(b) || null, durationMinutes: null, bannedUntilMs: null, isPermanent: false, reason: null };
  }
  const same = b
    && untilOf(b) === untilOf(a)
    && strikesOf(b) === strikesOf(a)
    && (b.reason || null) === (a.reason || null)
    && (b.userId || null) === (a.userId || null);
  if (same) return null;

  const until = untilOf(a);
  const permanent = until === 'permanent';
  const reason = typeof a.reason === 'string' ? a.reason.slice(0, 500) : null;
  const strikes = strikesOf(a);
  let action;
  if (permanent) action = 'ban';
  else if (strikes > strikesOf(b)) action = 'strike';
  else action = 'mute';
  return {
    action,
    strikeCount: action === 'mute' ? null : (strikes || null),
    durationMinutes: action === 'mute' && isNum(until) ? Math.max(0, Math.round((until - eventMs) / 60000)) : null,
    bannedUntilMs: isNum(until) ? Math.trunc(until) : null,
    isPermanent: permanent,
    reason,
  };
}

/** Role from RTDB users/{uid} flags, highest first; null = not staff. */
function roleFromFlags(f = {}, isOwner = false) {
  if (isOwner || f.admin === true || f.isAdmin === true) return 'admin';
  if (f.isSeniorMod === true || f.isModerator === true) return 'moderator';
  if (f.isBabyMod === true) return 'baby_mod';
  return null;
}

/** RTDB ban keys are `name(dot)domain`; the log stores the plain email. */
const decodeBanKey = (k) => String(k || '').replace(/\(dot\)/g, '.').trim().toLowerCase() || null;

module.exports = { classifyBanChange, roleFromFlags, decodeBanKey };
