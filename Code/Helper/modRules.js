/**
 * modRules.js — Mod Rules (public page), rules acceptance for MODs / JMDs,
 * and "Raise a concern" (mods writing privately to the admins).
 *
 *   Rules text   bundled in the app (mod_rules.* in Code/Translation), no
 *                server read. RULES_VERSION goes up when the wording changes
 *                in a way mods must accept again (and _mfb_rules().rulesVersion
 *                in the newest migration with it).
 *   Acceptance   supabase/065_mod_rules.sql mod_rules_status / mod_rules_accept.
 *                Cached on the phone per account + version once accepted
 *                (never asked again) and per session otherwise, so opening
 *                Mod Tools costs at most one read per session.
 *   Concerns     mod_concern_submit: <= 1000 chars, optional "about which
 *                mod", 5 a day. Admins read them (mod_concern_admin_list);
 *                other mods never can.
 */

import { supabase } from '../Supabase/client';

let storage;
try {
  const { createMMKV } = require('react-native-mmkv');
  storage = createMMKV({ id: 'mod_rules' });
} catch (e) {
  const mem = new Map();
  storage = {
    getString: (k) => mem.get(k),
    set: (k, v) => mem.set(k, v),
    remove: (k) => mem.delete(k),
  };
}

// Kept in step with _mfb_rules() in 065_mod_rules.sql (__tests__/modRules.test.js).
// v2 (2026-11-29): owner's two sets — public "What you can expect from our
// mods" for everyone, "Rules for mods" for MOD / JMD / admin only. Mods
// accept the mod set.
export const RULES_VERSION = 2;
export const PUBLIC_RULE_KEYS = ['public_rule_1', 'public_rule_2', 'public_rule_3', 'public_rule_4', 'public_rule_5', 'public_rule_6'];
export const MOD_RULE_KEYS = ['mod_rule_1', 'mod_rule_2', 'mod_rule_3', 'mod_rule_4', 'mod_rule_5', 'mod_rule_6', 'mod_rule_7', 'mod_rule_8'];
export const CONCERN_LIMITS = { min: 10, max: 1000, perDay: 5 };

/** Same eligibility as mod feedback (_mfb_is_staff): MOD or JMD. */
export const isModOrJmd = (user) => !!(user?.isModerator || user?.isBabyMod);

const acceptedKey = (uid) => `accepted:${uid}:v${RULES_VERSION}`;
const sessionChecked = new Map(); // uid → { accepted, staff } this session

export const rulesAcceptedLocally = (uid) => {
  if (!uid) return false;
  try { return storage.getString(acceptedKey(uid)) === '1'; } catch (e) { return false; }
};
const rememberAccepted = (uid) => {
  try { storage.set(acceptedKey(uid), '1'); } catch (e) { /* ignore */ }
  sessionChecked.set(uid, { accepted: true, staff: true });
};

/**
 * Does this mod still need to accept the current rules? { accepted, staff }.
 * Local flag first, then one server read per session. On a network error
 * it returns { accepted: true, error } so Mod Tools never locks up offline.
 */
export const checkRules = async (uid) => {
  if (!uid) return { accepted: true, staff: false };
  if (rulesAcceptedLocally(uid)) return { accepted: true, staff: true };
  if (sessionChecked.has(uid)) return sessionChecked.get(uid);
  try {
    const { data, error } = await supabase.rpc('mod_rules_status');
    if (error) throw error;
    const out = { accepted: !!data?.accepted || !data?.staff, staff: !!data?.staff };
    if (data?.accepted && data?.version === RULES_VERSION) rememberAccepted(uid);
    else sessionChecked.set(uid, out);
    return out;
  } catch (e) {
    return { accepted: true, staff: false, error: true };
  }
};

/** "I agree". Returns {ok, reason?}; throws on network errors. */
export const acceptRules = async (uid) => {
  const { data, error } = await supabase.rpc('mod_rules_accept', { p_version: RULES_VERSION });
  if (error) throw error;
  if (data?.ok) rememberAccepted(uid);
  return data || { ok: false, reason: 'unknown' };
};

/** Local pre-check, same rules as the server. Returns a reason or null. */
export const concernProblem = (body) => {
  const text = String(body || '').trim();
  if (text.length < CONCERN_LIMITS.min) return 'too_short';
  if (text.length > CONCERN_LIMITS.max) return 'too_long';
  return null;
};

/** Raise a concern. Returns {ok, reason?}; throws on network errors. */
export const submitConcern = async (body, aboutUid = null) => {
  const { data, error } = await supabase.rpc('mod_concern_submit', {
    p_body: String(body || '').trim().slice(0, CONCERN_LIMITS.max),
    p_about: aboutUid || null,
  });
  if (error) throw error;
  return data || { ok: false, reason: 'unknown' };
};

/** What to tell the mod when the server says no. */
export const rulesReasonText = (t, res) => {
  switch (res?.reason) {
    case 'too_short': return t('mod_rules.err_too_short', { count: res.min ?? CONCERN_LIMITS.min });
    case 'too_long': return t('mod_rules.err_too_long', { count: res.max ?? CONCERN_LIMITS.max });
    case 'not_staff': return t('mod_rules.err_not_staff');
    case 'self': return t('mod_rules.err_self');
    case 'about_not_staff': return t('mod_rules.err_about_not_staff');
    case 'limit': return t('mod_rules.err_limit', { count: CONCERN_LIMITS.perDay });
    case 'old_version': return t('mod_rules.err_old_version');
    default: return t('mod_rules.err_generic');
  }
};

// Admin only (the server checks; these just call).
export const adminRulesList = async () => {
  const { data, error } = await supabase.rpc('mod_rules_admin_list');
  if (error) throw error;
  return data || { version: RULES_VERSION, accepted: 0, total: 0, mods: [] };
};

export const adminConcerns = async (view = 'open', { before = null } = {}) => {
  const { data, error } = await supabase.rpc('mod_concern_admin_list', {
    p_view: view, p_before: before, p_limit: 20,
  });
  if (error) throw error;
  return data || { items: [], next: null, open: 0 };
};

export const adminConcernDone = async (id) => {
  const { data, error } = await supabase.rpc('mod_concern_admin_done', { p_id: id });
  if (error) throw error;
  return data || { ok: false, reason: 'unknown' };
};

/** For tests: forget this session's checks. */
export const _resetSession = () => sessionChecked.clear();
