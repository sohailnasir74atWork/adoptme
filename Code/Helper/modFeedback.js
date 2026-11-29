/**
 * modFeedback.js — Fair feedback about MODs and JMDs (v2, 2026-11-28).
 *
 * Replaces the thumbs up/down and "% positive" on the Moderators screen
 * (RTDB mod_votes_*, which older builds still write). Spec:
 * Ops/features/mod-feedback-spec-2026-11-28.md.
 *
 *   Public, positive only:
 *     thank        one tap, one per player per mod per 30 days
 *     note         1-3 positive tags + optional 10-200 characters, shown as
 *                  "Anonymous player" after an admin approves it
 *   Private, admins only:
 *     rating       1-5 stars + optional tags + optional comment (<= 500),
 *                  one per player per mod per 30 days (sending again inside
 *                  the window replaces it)
 *     report       "Report this mod": 1+ rule-matching reasons + optional
 *                  comment (<= 500), always read by an admin (065)
 *   The mod:       their own month summary (>= 5 fair ratings), never the
 *                  ratings themselves
 *
 * MODs / JMDs can't use the player form about other mods (the server says
 * 'staff_author'); they use Raise a concern in Mod Tools (Helper/modRules.js).
 *
 * Server: supabase/063b_mod_feedback.sql + 064_mod_feedback_v2.sql +
 * 065_mod_rules.sql decide
 * every rule. This file only calls the RPCs and caches what the Moderators
 * screen needs (one summary call per 10 min; no realtime, no listeners).
 */

import { supabase } from '../Supabase/client';

let storage;
try {
  const { createMMKV } = require('react-native-mmkv');
  storage = createMMKV({ id: 'mod_feedback' });
} catch (e) {
  const mem = new Map();
  storage = {
    getString: (k) => mem.get(k),
    set: (k, v) => mem.set(k, v),
    remove: (k) => mem.delete(k),
  };
}

// Kept in step with _mfb_rules() in 065_mod_rules.sql
// (__tests__/modFeedback.test.js checks).
export const PUBLIC_TAGS = [
  { key: 'kind', emoji: '💛', positive: true },
  { key: 'fair', emoji: '⚖️', positive: true },
  { key: 'clear', emoji: '📘', positive: true },
  { key: 'helpful', emoji: '🤝', positive: true },
  { key: 'fast', emoji: '⚡', positive: true },
];
export const RATING_TAGS = [
  { key: 'fair', emoji: '⚖️', positive: true },
  { key: 'kind', emoji: '💛', positive: true },
  { key: 'clear', emoji: '📘', positive: true },
  { key: 'too_strict', emoji: '🧊', positive: false },
  { key: 'rude', emoji: '😠', positive: false },
  { key: 'abuse', emoji: '🚫', positive: false },
  { key: 'unfair', emoji: '⚖️', positive: false },
  { key: 'argued_public', emoji: '🗣️', positive: false },
  { key: 'private_info', emoji: '🔐', positive: false },
];
// "Report this mod" reasons, one per Mod Rule (Helper/modRules.js). Shown
// with the report wording (reportTagLabel); stored as ordinary private tags.
export const REPORT_TAGS = [
  { key: 'unfair', emoji: '⚖️', positive: false },
  { key: 'rude', emoji: '😠', positive: false },
  { key: 'argued_public', emoji: '🗣️', positive: false },
  { key: 'abuse', emoji: '🚫', positive: false },
  { key: 'private_info', emoji: '🔐', positive: false },
];
export const FLAG_REASONS = [
  { key: 'untrue' },
  { key: 'abusive' },
  { key: 'personal' },
  { key: 'spam' },
];
export const LIMITS = {
  publicMin: 10, publicMax: 200, privateMax: 500, maxTags: 3,
  disputeMin: 5, disputeMax: 300, thankDays: 30, rateDays: 30, summaryMin: 5,
  tagStarsMax: 2,
};

const SUMMARY_TTL_MS = 10 * 60 * 1000;
const SUMMARY_KEY = 'summary';
const MONTH_KEY = 'month:';
const THANKED_KEY = 'thanked'; // { modUid: untilMs } — this phone's thanks

const TAG_BY_KEY = Object.fromEntries([...RATING_TAGS, ...PUBLIC_TAGS].map((x) => [x.key, x]));
// 063b tags that may still sit on old rows.
const OLD_TAGS = { too_lenient: '📏', ignores: '🙈', scam: '💸', other: '📝' };
export const tagMeta = (key) => TAG_BY_KEY[key] || { key, emoji: OLD_TAGS[key] || '🏷️', positive: false };

/** i18n label for a tag or flag reason. */
export const tagLabel = (t, key) => t(`mod_feedback.tag_${key}`, { defaultValue: key });
/** Report wording for a report reason ("Misused powers" for abuse, ...). */
export const reportTagLabel = (t, key) => t(`mod_feedback.report_tag_${key}`, { defaultValue: key });
export const flagLabel = (t, key) => t(`mod_feedback.flag_${key}`, { defaultValue: key });

/** The `n` most-picked positive tags in a mod's tag counts, biggest first. */
export const topCompliments = (tags, n = 2) =>
  PUBLIC_TAGS
    .filter((x) => tags?.[x.key] > 0)
    .map((x) => ({ ...x, count: tags[x.key] }))
    .sort((a, b) => b.count - a.count)
    .slice(0, n);

const deviceId = async () => {
  try {
    const { getDeviceFingerprint } = require('./deviceFingerprint');
    return (await getDeviceFingerprint()) || null;
  } catch (e) {
    return null;
  }
};

const readJson = (key) => {
  try {
    const raw = storage.getString(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
};
const writeJson = (key, value) => {
  try { storage.set(key, JSON.stringify(value)); } catch (e) { /* ignore */ }
};

// ── Thanks this phone already sent (so the button says "Thanked" without
//    a per-player call on the Moderators screen; the server is the judge). ─

/** ms timestamp until which this player can't thank this mod again, or 0. */
export const thankedUntil = (modUid) => {
  const until = Number(readJson(THANKED_KEY)?.[modUid]) || 0;
  return until > Date.now() ? until : 0;
};

const rememberThank = (modUid, untilIso) => {
  const until = Date.parse(untilIso || '') || Date.now() + LIMITS.thankDays * 86400000;
  const all = readJson(THANKED_KEY) || {};
  const now = Date.now();
  for (const k of Object.keys(all)) if (!(all[k] > now)) delete all[k];
  all[modUid] = until;
  writeJson(THANKED_KEY, all);
};

/** Bring the local copy in line with what the server said on the mod page. */
export const syncThanked = (modUid, untilIso) => {
  if (untilIso) rememberThank(modUid, untilIso);
};

// ── Reads ─────────────────────────────────────────────────────────────────

/**
 * { modUid: { notes, tags: { tag: count }, thanks } } for the Moderators
 * screen. Cached 10 min; never throws (an old cache or {} on failure).
 */
export const getSummary = async ({ force = false } = {}) => {
  const cached = readJson(SUMMARY_KEY);
  if (!force && cached && Date.now() - cached.at < SUMMARY_TTL_MS) return cached.data;
  try {
    const { data, error } = await supabase.rpc('mod_feedback_summary');
    if (error) throw error;
    const out = data && typeof data === 'object' ? data : {};
    writeJson(SUMMARY_KEY, { at: Date.now(), data: out });
    return out;
  } catch (e) {
    return cached?.data || {};
  }
};

/**
 * The signed-in mod's own month summary: { enough, avg, count, top } or
 * { enough: false }. Cached 10 min per account; null on failure.
 */
export const getMyMonth = async (uid, { force = false } = {}) => {
  if (!uid) return null;
  const key = MONTH_KEY + uid;
  const cached = readJson(key);
  if (!force && cached && Date.now() - cached.at < SUMMARY_TTL_MS) return cached.data;
  try {
    const { data, error } = await supabase.rpc('mod_feedback_my_month');
    if (error) throw error;
    writeJson(key, { at: Date.now(), data: data || null });
    return data || null;
  } catch (e) {
    return cached?.data || null;
  }
};

const EMPTY_PAGE = {
  items: [], next: null, mine: null, stats: { notes: 0, tags: {}, thanks: 0 }, isSelf: false,
  thankedUntil: null, myRating: null, appeal: false, month: null,
};

/**
 * A mod's page: up to 20 approved notes plus { stats, mine, thankedUntil,
 * myRating, appeal, month, isSelf }. One call; throws on network errors.
 */
export const listNotes = async (modUid) => {
  const { data, error } = await supabase.rpc('mod_feedback_list', {
    p_mod: modUid, p_before: null, p_limit: 20,
  });
  if (error) throw error;
  return { ...EMPTY_PAGE, ...(data || {}) };
};

// ── Actions. Each returns {ok, reason?, ...}; throws on network errors. ────

export const thankMod = async (modUid) => {
  const device = await deviceId();
  if (!device) return { ok: false, reason: 'device' };
  const { data, error } = await supabase.rpc('mod_feedback_thank', { p_mod: modUid, p_device: device });
  if (error) throw error;
  if (data?.ok) {
    rememberThank(modUid, data.until);
    if (!data.already) storage.remove(SUMMARY_KEY);
  }
  return data || { ok: false, reason: 'unknown' };
};

/** Thank-you note (public, positive, held for an admin). */
export const submitNote = async (modUid, tags, body) => {
  const device = await deviceId();
  if (!device) return { ok: false, reason: 'device' };
  const { data, error } = await supabase.rpc('mod_feedback_submit', {
    p_mod: modUid,
    p_kind: 'public',
    p_tags: tags,
    p_body: String(body || '').trim().slice(0, LIMITS.publicMax),
    p_device: device,
  });
  if (error) throw error;
  if (data?.ok) storage.remove(SUMMARY_KEY); // an edit takes the old one down
  return data || { ok: false, reason: 'unknown' };
};

/** Private rating, admins only. */
export const rateMod = async (modUid, stars, tags, body) => {
  const device = await deviceId();
  if (!device) return { ok: false, reason: 'device' };
  const { data, error } = await supabase.rpc('mod_feedback_rate', {
    p_mod: modUid,
    p_stars: stars,
    p_tags: tags || [],
    p_body: String(body || '').trim().slice(0, LIMITS.privateMax),
    p_device: device,
  });
  if (error) throw error;
  return data || { ok: false, reason: 'unknown' };
};

/** Report this mod (private, admins only). */
export const reportMod = async (modUid, tags, body) => {
  const device = await deviceId();
  if (!device) return { ok: false, reason: 'device' };
  const { data, error } = await supabase.rpc('mod_feedback_report', {
    p_mod: modUid,
    p_tags: tags || [],
    p_body: String(body || '').trim().slice(0, LIMITS.privateMax),
    p_device: device,
  });
  if (error) throw error;
  return data || { ok: false, reason: 'unknown' };
};

/** A player reports a note; the mod it is about disputes it (free-text reason). */
export const flagNote = async (id, reason) => {
  const { data, error } = await supabase.rpc('mod_feedback_flag', { p_id: id, p_reason: reason });
  if (error) throw error;
  return data || { ok: false, reason: 'unknown' };
};

// Admin only (the server checks; these just call).
export const adminOverview = async () => {
  const { data, error } = await supabase.rpc('mod_feedback_admin_overview');
  if (error) throw error;
  return data || { reports: 0, review: 0, mods: [] };
};

export const adminQueue = async (view, { mod = null, before = null } = {}) => {
  const { data, error } = await supabase.rpc('mod_feedback_admin_queue', {
    p_view: view, p_mod: mod, p_before: before, p_limit: 20,
  });
  if (error) throw error;
  return data || { items: [], next: null };
};

/** action: 'approve' | 'remove' (public notes) or 'close' (private ratings). */
export const adminAct = async (id, action, note = null) => {
  const { data, error } = await supabase.rpc('mod_feedback_admin_act', {
    p_id: id, p_action: action, p_note: note,
  });
  if (error) throw error;
  if (data?.ok) storage.remove(SUMMARY_KEY);
  return data || { ok: false, reason: 'unknown' };
};

/** "Your feedback this month: ★4.6 from 7 players · top: Kind, Fair" */
export const monthText = (t, month) => {
  if (!month?.enough) return t('mod_feedback.month_not_enough');
  const top = (month.top || []).map((k) => tagLabel(t, k)).join(', ');
  const base = t('mod_feedback.month_summary', { avg: Number(month.avg).toFixed(1), count: month.count });
  return top ? `${base} · ${t('mod_feedback.month_top', { tags: top })}` : base;
};

/** Local pre-check, same rules as the server. Returns a reason or null. */
export const composerProblem = (kind, { stars, tags, body }) => {
  const text = String(body || '').trim();
  if (kind === 'public') {
    if (!tags?.length || tags.length > LIMITS.maxTags) return 'bad_tags';
    if (text && text.length < LIMITS.publicMin) return 'too_short';
    if (text.length > LIMITS.publicMax) return 'too_long';
    return null;
  }
  if (kind === 'report') {
    if (!tags?.length) return 'need_tag';
    if (text.length > LIMITS.privateMax) return 'too_long';
    return null;
  }
  if (!(stars >= 1 && stars <= 5)) return 'bad_stars';
  if (stars <= LIMITS.tagStarsMax && !tags?.length) return 'need_tag';
  if (text.length > LIMITS.privateMax) return 'too_long';
  return null;
};

/** What to tell the player when the server says no. */
export const reasonText = (t, res) => {
  switch (res?.reason) {
    case 'too_short': return t('mod_feedback.err_too_short', { count: res.min ?? LIMITS.publicMin });
    case 'too_long': return t('mod_feedback.err_too_long', { count: res.max ?? LIMITS.publicMax });
    case 'bad_tags': return t('mod_feedback.err_tags');
    case 'bad_stars': return t('mod_feedback.err_stars');
    case 'need_tag': return t('mod_feedback.err_need_tag');
    case 'staff_author': return t('mod_feedback.err_staff_author');
    case 'device': return t('mod_feedback.err_device');
    case 'self': return t('mod_feedback.err_self');
    case 'not_staff': return t('mod_feedback.err_not_staff');
    case 'too_new': return t('mod_feedback.err_too_new', { count: res.days ?? 7 });
    case 'banned': return t('mod_feedback.err_banned');
    case 'device_used': return t('mod_feedback.err_device_used');
    case 'limit': return t('mod_feedback.err_limit');
    case 'removed': return t('mod_feedback.err_removed');
    case 'own': return t('mod_feedback.err_own');
    case 'not_found': return t('mod_feedback.err_not_found');
    case 'bad_reason': return t('mod_feedback.err_reason', { count: LIMITS.disputeMin });
    default: return t('mod_feedback.err_generic');
  }
};
