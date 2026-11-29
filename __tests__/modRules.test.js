/**
 * Helper/modRules.js — rules acceptance cache, concerns, admin calls, and
 * that it stays in step with supabase/065_mod_rules.sql and every locale.
 */
jest.mock('../Code/Supabase/client', () => ({ supabase: { rpc: jest.fn() } }));
jest.mock('react-native-mmkv', () => {
  const m = new Map();
  return { createMMKV: () => ({ getString: (k) => m.get(k), set: (k, v) => m.set(k, v), remove: (k) => m.delete(k) }) };
});

const fs = require('fs');
const path = require('path');
const { supabase } = require('../Code/Supabase/client');
const mr = require('../Code/Helper/modRules');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SQL065 = read('supabase/065_mod_rules.sql');
const RULES = JSON.parse(SQL065.match(/_mfb_rules\(\)[\s\S]*?select '(\{[\s\S]*?\})'::jsonb/)[1]);
const t = (key, opts) => `${key}${opts ? JSON.stringify(opts) : ''}`;

beforeEach(() => {
  supabase.rpc.mockReset();
  mr._resetSession();
});

describe('kept in step with 065_mod_rules.sql', () => {
  test('version and limits', () => {
    expect(mr.RULES_VERSION).toBe(RULES.rulesVersion);
    expect(mr.CONCERN_LIMITS).toEqual({ min: RULES.concernMin, max: RULES.concernMax, perDay: RULES.concernsPerDay });
  });

  test('every concern / rules reason has its own message', () => {
    const part = SQL065.slice(SQL065.indexOf('-- Mods: accept the rules once'));
    const reasons = new Set([...part.matchAll(/'reason', '(\w+)'/g)].map((m) => m[1]));
    reasons.delete('not_found'); // admin-only, shown raw
    expect(reasons.size).toBeGreaterThanOrEqual(6);
    const generic = mr.rulesReasonText(t, { reason: 'nope' });
    for (const r of reasons) expect([r, mr.rulesReasonText(t, { reason: r })]).not.toEqual([r, generic]);
  });
});

describe('translations', () => {
  const FILES = ['Code/Helper/modRules.js', 'Code/Engagement/ModRulesScreen.js', 'Code/Engagement/ModRulesContent.jsx',
    'Code/Engagement/ModRulesSheet.jsx', 'Code/Engagement/ModConcernSheet.jsx', 'Code/Engagement/ModsScreen.js',
    'Code/ChatScreen/GroupChat/BottomDrawer.jsx'];
  const used = new Set();
  for (const f of FILES) for (const m of read(f).matchAll(/t\('mod_rules\.([a-z_0-9]+)'/g)) used.add(m[1]);
  for (const k of [...mr.PUBLIC_RULE_KEYS, ...mr.MOD_RULE_KEYS]) used.add(k);
  const langs = fs.readdirSync(path.join(ROOT, 'Code/Translation')).filter((f) => f.endsWith('.json'));
  const en = JSON.parse(read('Code/Translation/en.json')).mod_rules;

  test('found the keys', () => {
    expect(used.size).toBeGreaterThan(35);
    expect(mr.PUBLIC_RULE_KEYS).toHaveLength(6);
    expect(mr.MOD_RULE_KEYS).toHaveLength(8);
  });

  test('owner wording in English', () => {
    expect(en.public_title).toBe('What you can expect from our mods');
    expect(en.mod_title).toBe('Rules for mods');
    expect(en.public_rule_1).toBe('Mods treat every player the same.');
    expect(en.mod_rule_5).toBe('Go step by step: warning → strike → short mute → longer mute.');
    expect(en.consequence).toBe('If a mod breaks these rules: first a talk, then a warning, then the role is removed.');
  });

  test.each(langs)('%s has every mod_rules key', (file) => {
    const block = JSON.parse(read(`Code/Translation/${file}`)).mod_rules || {};
    expect([...used].filter((k) => !(k in block))).toEqual([]);
  });

  test.each(langs.filter((f) => f !== 'en.json'))('%s is translated, not English', (file) => {
    const block = JSON.parse(read(`Code/Translation/${file}`)).mod_rules;
    expect(Object.keys(en).filter((k) => block[k] === en[k] && en[k].length > 8)).toEqual([]);
  });
});

describe('rules acceptance', () => {
  test('mod check', () => {
    expect(mr.isModOrJmd({ isModerator: true })).toBe(true);
    expect(mr.isModOrJmd({ isBabyMod: true })).toBe(true);
    expect(mr.isModOrJmd({ isAdmin: true })).toBe(false);
    expect(mr.isModOrJmd(null)).toBe(false);
  });

  test('not accepted: one read per session, then accept is remembered for good', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: { staff: true, version: mr.RULES_VERSION, accepted: false }, error: null });
    expect(await mr.checkRules('M1')).toEqual({ accepted: false, staff: true });
    expect(await mr.checkRules('M1')).toEqual({ accepted: false, staff: true });
    expect(supabase.rpc).toHaveBeenCalledTimes(1);

    supabase.rpc.mockResolvedValueOnce({ data: { ok: true, version: mr.RULES_VERSION }, error: null });
    expect((await mr.acceptRules('M1')).ok).toBe(true);
    expect(supabase.rpc).toHaveBeenLastCalledWith('mod_rules_accept', { p_version: mr.RULES_VERSION });
    expect(mr.rulesAcceptedLocally('M1')).toBe(true);

    mr._resetSession(); // a new session
    expect(await mr.checkRules('M1')).toEqual({ accepted: true, staff: true });
    expect(supabase.rpc).toHaveBeenCalledTimes(2); // no read
  });

  test('already accepted on the server (new phone): remembered after one read', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: { staff: true, version: mr.RULES_VERSION, accepted: true }, error: null });
    expect((await mr.checkRules('M2')).accepted).toBe(true);
    mr._resetSession();
    expect((await mr.checkRules('M2')).accepted).toBe(true);
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
  });

  test('not staff on the server: nothing to ask, not remembered as accepted', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: { staff: false, version: mr.RULES_VERSION, accepted: false }, error: null });
    expect((await mr.checkRules('P1')).accepted).toBe(true);
    expect(mr.rulesAcceptedLocally('P1')).toBe(false);
  });

  test('offline: Mod Tools not locked; refused accept not remembered', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: null, error: new Error('offline') });
    expect(await mr.checkRules('M3')).toMatchObject({ accepted: true, error: true });
    supabase.rpc.mockResolvedValueOnce({ data: { ok: false, reason: 'old_version' }, error: null });
    expect((await mr.acceptRules('M3')).reason).toBe('old_version');
    expect(mr.rulesAcceptedLocally('M3')).toBe(false);
    expect(await mr.checkRules(null)).toEqual({ accepted: true, staff: false });
  });
});

describe('concerns', () => {
  test('concernProblem mirrors the server', () => {
    expect(mr.concernProblem('  short  ')).toBe('too_short');
    expect(mr.concernProblem('x'.repeat(1001))).toBe('too_long');
    expect(mr.concernProblem('x'.repeat(1000))).toBeNull();
  });

  test('submitConcern trims and passes the mod', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: { ok: true }, error: null });
    await mr.submitConcern('  He argued in trade chat.  ', 'M2');
    expect(supabase.rpc).toHaveBeenLastCalledWith('mod_concern_submit', { p_body: 'He argued in trade chat.', p_about: 'M2' });
    supabase.rpc.mockResolvedValueOnce({ data: { ok: true }, error: null });
    await mr.submitConcern('Something about the team.', '');
    expect(supabase.rpc).toHaveBeenLastCalledWith('mod_concern_submit', { p_body: 'Something about the team.', p_about: null });
    supabase.rpc.mockResolvedValueOnce({ data: null, error: new Error('offline') });
    await expect(mr.submitConcern('Something about the team.')).rejects.toThrow('offline');
  });

  test('admin calls', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: { items: [], next: null, open: 3 }, error: null });
    expect((await mr.adminConcerns('open', { before: 9 })).open).toBe(3);
    expect(supabase.rpc).toHaveBeenLastCalledWith('mod_concern_admin_list', { p_view: 'open', p_before: 9, p_limit: 20 });
    supabase.rpc.mockResolvedValueOnce({ data: { ok: true }, error: null });
    await mr.adminConcernDone(4);
    expect(supabase.rpc).toHaveBeenLastCalledWith('mod_concern_admin_done', { p_id: 4 });
    supabase.rpc.mockResolvedValueOnce({ data: null, error: null });
    expect((await mr.adminRulesList()).mods).toEqual([]);
  });
});
