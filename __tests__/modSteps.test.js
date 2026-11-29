/**
 * Helper/modSteps.js — the "Rules for mods" step logic, warnings, delete
 * logging and ban requests (supabase/066_mod_tools_steps.sql), plus the
 * player-facing warning strings in every locale.
 */
const mockDb = { nodes: new Map() };
jest.mock('@react-native-firebase/database', () => ({
  ref: (_db, path) => ({ path }),
  get: jest.fn(async (r) => {
    const v = mockDb.nodes.get(r.path);
    return { exists: () => v !== undefined, val: () => v };
  }),
  push: jest.fn(async (r, v) => { mockDb.nodes.set(`${r.path}/w1`, v); }),
  remove: jest.fn(async (r) => { mockDb.nodes.delete(r.path); }),
  serverTimestamp: () => ({ '.sv': 'timestamp' }),
}));
jest.mock('../Code/Supabase/client', () => ({ supabase: { rpc: jest.fn(), from: jest.fn() } }));
jest.mock('../Code/Supabase/modLogBackend', () => ({
  logModAction: jest.fn(async () => true),
  normalizeEmail: (e) => (e ? String(e).replace(/\(dot\)/g, '.').trim().toLowerCase() : null),
}));

const fs = require('fs');
const path = require('path');
const database = require('@react-native-firebase/database');
const { supabase } = require('../Code/Supabase/client');
const { logModAction } = require('../Code/Supabase/modLogBackend');
const ms = require('../Code/Helper/modSteps');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

beforeEach(() => {
  supabase.rpc.mockReset();
  logModAction.mockClear();
  database.push.mockClear();
  mockDb.nodes.clear();
});

describe('step by step', () => {
  test('next step: warn → strike 1 → strike 2 → ask an admin', () => {
    expect(ms.nextStep({ warn30: 0, strikeCount: 0 })).toBe('warn');
    expect(ms.nextStep({ warn30: 1, strikeCount: 0 })).toBe('strike1');
    expect(ms.nextStep({ warn30: 0, strikeCount: 1 })).toBe('strike2');
    expect(ms.nextStep({ warn30: 3, strikeCount: 2 })).toBe('ban_request');
    expect(ms.nextStep({ strikeCount: 3 })).toBe('ban_request');
    expect(ms.nextStep()).toBe('warn');
  });

  test('mods cannot skip a strike or give strike 3; admins can', () => {
    expect(ms.strikeAllowed(1, { strikeCount: 0 })).toBe(true);
    expect(ms.strikeAllowed(2, { strikeCount: 0 })).toBe(false);
    expect(ms.strikeAllowed(2, { strikeCount: 1 })).toBe(true);
    expect(ms.strikeAllowed(3, { strikeCount: 2 })).toBe(false);
    expect(ms.strikeAllowed(3, { isAdmin: true })).toBe(true);
    expect(ms.strikeAllowed(2, { isAdmin: true, strikeCount: 0 })).toBe(true);
  });

  test('mute: warn first, max 2 h; admins exempt', () => {
    expect(ms.muteProblem(30, { warn24h: 0 })).toBe('warn_first');
    expect(ms.muteProblem(30, { warn24h: 1 })).toBeNull();
    expect(ms.muteProblem(121, { warn24h: 1 })).toBe('too_long');
    expect(ms.muteProblem(600, { isAdmin: true })).toBeNull();
    expect(Math.max(...ms.MOD_MUTE_CHIPS, ...ms.JMD_MUTE_CHIPS)).toBe(ms.MOD_MUTE_MAX);
  });

  test('reason: a chip or 5+ characters (RTDB rule asks for 3+)', () => {
    expect(ms.reasonOk('Spam')).toBe(true); // chip
    expect(ms.reasonOk('spam')).toBe(false);
    expect(ms.reasonOk('    ')).toBe(false);
    expect(ms.reasonOk('Rude x')).toBe(true);
    expect(ms.QUICK_REASONS.every((r) => r.trim().length >= 3)).toBe(true);
    const rules = read('database.rules.json');
    expect(rules).toContain("newData.child('reason').val().length >= 3");
    expect(ms.REASON_MIN).toBeGreaterThanOrEqual(3);
  });
});

describe('player steps', () => {
  test('strike from the RTDB record, warnings from the RPC', async () => {
    mockDb.nodes.set('banned_users_by_email/p1@x(dot)com', { strikeCount: 1, bannedUntil: 1 });
    supabase.rpc.mockResolvedValueOnce({ data: { warn30: 2, warn24h: 1, lastWarnReason: 'Spam', lastWarnBy: 'Mod', pendingBanRequest: true }, error: null });
    const st = await ms.fetchPlayerSteps({ db: {}, email: 'P1@x.com', uid: 'P1' });
    expect(st).toMatchObject({ strikeCount: 1, warn30: 2, warn24h: 1, lastWarnReason: 'Spam', pendingBanRequest: true });
    expect(supabase.rpc).toHaveBeenCalledWith('mod_steps_for_user', { p_email: 'p1@x.com', p_uid: 'P1' });
  });

  test('066 not applied: zeros, no throw', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { message: 'function does not exist' } });
    expect(await ms.fetchPlayerSteps({ db: null, email: null, uid: 'P1' })).toMatchObject({ strikeCount: 0, warn30: 0, warn24h: 0 });
  });
});

describe('warnings', () => {
  const actor = { id: 'M1', displayName: 'Mod One', role: 'moderator' };

  test('sendWarning writes the player node and logs it', async () => {
    const ok = await ms.sendWarning({ db: {}, target: { id: 'P1', email: 'p1@x.com', displayName: 'P1' }, reason: '  Spam  ', actor });
    expect(ok).toBe(true);
    expect(database.push).toHaveBeenCalledWith({ path: 'mod_warnings/P1' }, { reason: 'Spam', at: { '.sv': 'timestamp' }, byName: 'Mod One' });
    expect(logModAction).toHaveBeenCalledWith(expect.objectContaining({ action: 'warn', targetUid: 'P1', reason: 'Spam', actorRole: 'moderator' }));
  });

  test('no reason or no uid: nothing sent', async () => {
    expect(await ms.sendWarning({ db: {}, target: { id: 'P1' }, reason: 'x', actor })).toBe(false);
    expect(await ms.sendWarning({ db: {}, target: { email: 'p1@x.com' }, reason: 'Spam', actor })).toBe(false);
    expect(database.push).not.toHaveBeenCalled();
  });

  test('the player reads them once, oldest first, then clears them', async () => {
    mockDb.nodes.set('mod_warnings/P1', { b: { reason: 'Second', at: 20 }, a: { reason: 'First', at: 10 }, c: { at: 5 } });
    const list = await ms.readMyWarnings({}, 'P1');
    expect(list.map((w) => w.reason)).toEqual(['First', 'Second']);
    await ms.clearMyWarnings({}, 'P1');
    expect(await ms.readMyWarnings({}, 'P1')).toEqual([]);
    expect(await ms.readMyWarnings({}, null)).toEqual([]);
  });
});

describe('deletes and ban requests', () => {
  test('logDelete sends a delete row with the count', async () => {
    await ms.logDelete({ targetUid: 'P1', targetName: 'P1', count: 12, actor: { id: 'M1', displayName: 'M', role: 'moderator' } });
    expect(logModAction).toHaveBeenCalledWith(expect.objectContaining({ action: 'delete', targetUid: 'P1', itemCount: 12, source: 'group_chat' }));
    logModAction.mockClear();
    expect(await ms.logDelete({ targetUid: null, actor: {} })).toBe(false);
    expect(logModAction).not.toHaveBeenCalled();
  });

  test('createBanRequest / admin calls pass their arguments', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: { ok: true, id: 4 }, error: null });
    await ms.createBanRequest({ target: { id: 'P1', email: 'p1@x.com', displayName: 'P1' }, reason: ' Scam links ', evidenceUrls: ['https://a'], actorName: 'Mod' });
    expect(supabase.rpc).toHaveBeenLastCalledWith('ban_request_create', {
      p_target_email: 'p1@x.com', p_target_uid: 'P1', p_target_name: 'P1', p_reason: 'Scam links', p_evidence: ['https://a'], p_actor_name: 'Mod',
    });
    supabase.rpc.mockResolvedValueOnce({ data: { items: [], next: null, pending: 2 }, error: null });
    expect((await ms.adminBanRequests('pending', { before: 9 })).pending).toBe(2);
    expect(supabase.rpc).toHaveBeenLastCalledWith('ban_requests_admin_list', { p_view: 'pending', p_before: 9, p_limit: 20 });
    supabase.rpc.mockResolvedValueOnce({ data: { ok: true }, error: null });
    await ms.decideBanRequest(4, 'rejected', 'Not enough proof');
    expect(supabase.rpc).toHaveBeenLastCalledWith('ban_request_decide', { p_id: 4, p_decision: 'rejected', p_note: 'Not enough proof' });
  });

  test('every ban_request_create refusal has a message', () => {
    const sql = read('supabase/066_mod_tools_steps.sql');
    const fn = sql.slice(sql.indexOf('function public.ban_request_create'), sql.indexOf('function public.ban_requests_admin_list'));
    const reasons = [...fn.matchAll(/'reason', '(\w+)'/g)].map((m) => m[1]);
    expect(reasons.length).toBeGreaterThanOrEqual(7);
    const generic = ms.banRequestReasonText({ reason: 'nope' });
    for (const r of reasons) expect([r, ms.banRequestReasonText({ reason: r })]).not.toEqual([r, generic]);
  });
});

describe('warning modal translations', () => {
  const langs = fs.readdirSync(path.join(ROOT, 'Code/Translation')).filter((f) => f.endsWith('.json'));
  const en = JSON.parse(read('Code/Translation/en.json')).mod_warning;
  const used = [...read('Code/Engagement/ModWarningGate.jsx').matchAll(/t\('mod_warning\.([a-z_]+)'/g)].map((m) => m[1]);

  test('keys and wording', () => {
    expect(used.sort()).toEqual(['body', 'more', 'ok', 'title']);
    expect(en.body).toBe('A moderator warned you: {{reason}}. Please follow the chat rules.');
  });

  test.each(langs)('%s has the warning strings, translated, with {{reason}}', (file) => {
    const block = JSON.parse(read(`Code/Translation/${file}`)).mod_warning || {};
    expect(used.filter((k) => !block[k])).toEqual([]);
    expect(block.body).toContain('{{reason}}');
    expect(block.more).toContain('{{count}}');
    if (file !== 'en.json') expect(Object.keys(en).filter((k) => block[k] === en[k])).toEqual([]);
  });
});
