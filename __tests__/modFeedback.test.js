jest.mock('../Code/Supabase/client', () => ({ supabase: { rpc: jest.fn() } }));
jest.mock('../Code/Helper/deviceFingerprint', () => ({ getDeviceFingerprint: jest.fn(async () => 'dev-test-123') }));
jest.mock('react-native-mmkv', () => {
  const stores = new Map();
  return {
    createMMKV: ({ id } = {}) => {
      if (!stores.has(id)) stores.set(id, new Map());
      const m = stores.get(id);
      return {
        getString: (k) => m.get(k),
        set: (k, v) => m.set(k, v),
        remove: (k) => m.delete(k),
      };
    },
  };
});

const fs = require('fs');
const path = require('path');
const { supabase } = require('../Code/Supabase/client');
const { getDeviceFingerprint } = require('../Code/Helper/deviceFingerprint');
const mf = require('../Code/Helper/modFeedback');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SQL063 = read('supabase/063b_mod_feedback.sql');
const SQL064 = read('supabase/064_mod_feedback_v2.sql');
const SQL065 = read('supabase/065_mod_rules.sql');
// The newest _mfb_rules() wins (065 replaces 064's).
const RULES = JSON.parse(SQL065.match(/_mfb_rules\(\)[\s\S]*?select '(\{[\s\S]*?\})'::jsonb/)[1]);
const t = (key, opts) => `${key}${opts ? JSON.stringify(opts) : ''}`;

beforeEach(() => {
  supabase.rpc.mockReset();
});

describe('kept in step with 065_mod_rules.sql', () => {
  test('tags', () => {
    expect(mf.PUBLIC_TAGS.map((x) => x.key)).toEqual(RULES.publicTags);
    expect(mf.PUBLIC_TAGS.every((x) => x.positive)).toBe(true);
    expect(mf.RATING_TAGS.map((x) => x.key)).toEqual(RULES.privateTags);
    expect(mf.RATING_TAGS.filter((x) => !x.positive).map((x) => x.key)).toEqual(RULES.negativeTags);
    expect(mf.REPORT_TAGS.map((x) => x.key)).toEqual(RULES.reportTags);
    // every report reason is also an allowed private tag (admin tab, old tags keep working)
    expect(RULES.reportTags.every((k) => RULES.privateTags.includes(k))).toBe(true);
    const old = JSON.parse(SQL064.match(/_mfb_rules\(\)[\s\S]*?select '(\{[\s\S]*?\})'::jsonb/)[1]);
    expect(old.privateTags.every((k) => RULES.privateTags.includes(k))).toBe(true);
  });

  test('flag reasons (063b)', () => {
    const inSql = SQL063.match(/reason in \('untrue'[^)]*\)/)[0].match(/'(\w+)'/g).map((s) => s.slice(1, -1));
    expect(mf.FLAG_REASONS.map((x) => x.key)).toEqual(inSql);
  });

  test('limits', () => {
    for (const k of ['publicMin', 'publicMax', 'privateMax', 'maxTags', 'thankDays', 'rateDays', 'summaryMin', 'tagStarsMax']) {
      expect([k, mf.LIMITS[k]]).toEqual([k, RULES[k]]);
    }
    expect(SQL063).toContain(`length(v_reason) not between ${mf.LIMITS.disputeMin} and ${mf.LIMITS.disputeMax}`);
  });

  test('every reason the server can return has its own message', () => {
    // 065's concern / rules reasons are covered by modRules.rulesReasonText (modRules.test.js).
    const feedback065 = SQL065.slice(0, SQL065.indexOf('-- Mods: accept the rules once'));
    const reasons = new Set([...`${SQL063}\n${SQL064}\n${feedback065}`.matchAll(/'reason', '(\w+)'/g)].map((m) => m[1]));
    reasons.delete('bad_kind'); // the app only sends 'public'
    reasons.delete('bad_action'); // admin-only, shown raw
    reasons.delete('retry'); // a double tap; the generic message fits
    reasons.delete('limit_mod'); // 063b private reports, replaced by mod_feedback_rate
    reasons.add('bad_stars');
    const generic = mf.reasonText(t, { reason: 'nope' });
    for (const r of reasons) {
      expect([r, mf.reasonText(t, { reason: r, min: 10, max: 200, days: 7 })]).not.toEqual([r, generic]);
    }
  });
});

describe('translations', () => {
  const FILES = ['Code/Helper/modFeedback.js', 'Code/Engagement/ModsScreen.js', 'Code/Engagement/ModFeedbackScreen.js',
    'Code/Engagement/ModFeedbackComposer.js', 'Code/AppHelper/ModFeedbackAdminTab.jsx'];
  const used = new Set();
  for (const f of FILES) {
    for (const m of read(f).matchAll(/t\('mod_feedback\.([a-z_]+)'/g)) used.add(m[1]);
  }
  for (const x of [...mf.PUBLIC_TAGS, ...mf.RATING_TAGS]) used.add(`tag_${x.key}`);
  for (const x of mf.REPORT_TAGS) used.add(`report_tag_${x.key}`);
  for (const x of mf.FLAG_REASONS) used.add(`flag_${x.key}`);
  const langs = fs.readdirSync(path.join(ROOT, 'Code/Translation')).filter((f) => f.endsWith('.json'));

  test('found the keys', () => {
    expect(used.size).toBeGreaterThan(80);
    expect(langs.length).toBeGreaterThanOrEqual(7);
  });

  test.each(langs)('%s has every mod_feedback key', (file) => {
    const block = JSON.parse(read(`Code/Translation/${file}`)).mod_feedback || {};
    const missing = [...used].filter((k) => !(k in block) && !(`${k}_other` in block));
    expect(missing).toEqual([]);
  });

  test.each(langs.filter((f) => f !== 'en.json'))('%s is translated, not English', (file) => {
    const en = JSON.parse(read('Code/Translation/en.json')).mod_feedback;
    const block = JSON.parse(read(`Code/Translation/${file}`)).mod_feedback;
    const same = Object.keys(en).filter((k) => block[k] === en[k] && en[k].length > 12);
    expect(same).toEqual([]);
  });
});

describe('topCompliments', () => {
  test('public tags only, most picked first', () => {
    const top = mf.topCompliments({ fair: 2, kind: 5, too_strict: 9, rude: 4, fast: 0 }, 2);
    expect(top.map((x) => [x.key, x.count])).toEqual([['kind', 5], ['fair', 2]]);
    expect(mf.topCompliments(undefined)).toEqual([]);
  });
});

describe('summary cache', () => {
  test('cached, forced, and an old copy when the call fails', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: { M1: { notes: 2, tags: { kind: 2 }, thanks: 3 } }, error: null });
    expect(await mf.getSummary({ force: true })).toEqual({ M1: { notes: 2, tags: { kind: 2 }, thanks: 3 } });
    expect(await mf.getSummary()).toEqual({ M1: { notes: 2, tags: { kind: 2 }, thanks: 3 } });
    expect(supabase.rpc).toHaveBeenCalledTimes(1);

    supabase.rpc.mockResolvedValueOnce({ data: null, error: new Error('offline') });
    expect((await mf.getSummary({ force: true })).M1.thanks).toBe(3);
  });

  test('a new thank drops the cache; an "already" does not', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: { M9: { notes: 0, tags: {}, thanks: 1 } }, error: null });
    await mf.getSummary({ force: true });

    supabase.rpc.mockResolvedValueOnce({ data: { ok: true, already: true, until: new Date(Date.now() + 86400000).toISOString() }, error: null });
    await mf.thankMod('M9');
    await mf.getSummary();
    expect(supabase.rpc).toHaveBeenCalledTimes(2); // still cached

    supabase.rpc.mockResolvedValueOnce({ data: { ok: true, thanks: 2, until: new Date(Date.now() + 86400000).toISOString() }, error: null });
    await mf.thankMod('M8');
    supabase.rpc.mockResolvedValueOnce({ data: { M9: { notes: 0, tags: {}, thanks: 1 }, M8: { thanks: 2 } }, error: null });
    expect((await mf.getSummary()).M8.thanks).toBe(2);
  });
});

describe('thanks', () => {
  test('sends the device id and remembers the window', async () => {
    const until = new Date(Date.now() + 30 * 86400000).toISOString();
    supabase.rpc.mockResolvedValueOnce({ data: { ok: true, thanks: 4, until }, error: null });
    expect(mf.thankedUntil('MX')).toBe(0);
    expect(await mf.thankMod('MX')).toEqual({ ok: true, thanks: 4, until });
    expect(supabase.rpc).toHaveBeenLastCalledWith('mod_feedback_thank', { p_mod: 'MX', p_device: 'dev-test-123' });
    expect(mf.thankedUntil('MX')).toBe(Date.parse(until));
  });

  test('a refusal is not remembered', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: { ok: false, reason: 'too_new', days: 7 }, error: null });
    expect((await mf.thankMod('MY')).reason).toBe('too_new');
    expect(mf.thankedUntil('MY')).toBe(0);
  });

  test('an expired window is forgotten; the mod page can sync it', () => {
    mf.syncThanked('MZ', new Date(Date.now() - 1000).toISOString());
    expect(mf.thankedUntil('MZ')).toBe(0);
    mf.syncThanked('MZ', new Date(Date.now() + 5000).toISOString());
    expect(mf.thankedUntil('MZ')).toBeGreaterThan(Date.now());
  });
});

describe('notes and ratings', () => {
  test('submitNote: public only, trimmed to the 200 limit', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: { ok: true, status: 'held' }, error: null });
    await mf.submitNote('M1', ['kind'], `  ${'x'.repeat(400)}`);
    const [fn, args] = supabase.rpc.mock.calls[0];
    expect(fn).toBe('mod_feedback_submit');
    expect(args).toMatchObject({ p_mod: 'M1', p_kind: 'public', p_tags: ['kind'], p_device: 'dev-test-123' });
    expect(args.p_body).toHaveLength(200);
  });

  test('rateMod passes stars, tags and the comment', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: { ok: true, appeal: true }, error: null });
    expect(await mf.rateMod('M1', 2, ['rude'], ' Muted me for nothing. ')).toEqual({ ok: true, appeal: true });
    expect(supabase.rpc).toHaveBeenLastCalledWith('mod_feedback_rate', {
      p_mod: 'M1', p_stars: 2, p_tags: ['rude'], p_body: 'Muted me for nothing.', p_device: 'dev-test-123',
    });
  });

  test('reportMod passes reasons and the comment', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: { ok: true, appeal: false, blanket: false }, error: null });
    expect((await mf.reportMod('M1', ['argued_public', 'rude'], '  In trade chat. ')).ok).toBe(true);
    expect(supabase.rpc).toHaveBeenLastCalledWith('mod_feedback_report', {
      p_mod: 'M1', p_tags: ['argued_public', 'rude'], p_body: 'In trade chat.', p_device: 'dev-test-123',
    });
    getDeviceFingerprint.mockResolvedValueOnce(null);
    expect(await mf.reportMod('M1', ['rude'], '')).toEqual({ ok: false, reason: 'device' });
  });

  test('no device id: nothing sent', async () => {
    getDeviceFingerprint.mockResolvedValueOnce(null);
    expect(await mf.rateMod('M1', 5, [], '')).toEqual({ ok: false, reason: 'device' });
    getDeviceFingerprint.mockResolvedValueOnce(null);
    expect(await mf.thankMod('M1')).toEqual({ ok: false, reason: 'device' });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  test('network errors throw', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: null, error: new Error('offline') });
    await expect(mf.submitNote('M1', ['kind'], '')).rejects.toThrow('offline');
  });

  test('listNotes fills in a missing field', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: { items: [], isSelf: true, month: { enough: false } }, error: null });
    const page = await mf.listNotes('M1');
    expect(supabase.rpc).toHaveBeenLastCalledWith('mod_feedback_list', { p_mod: 'M1', p_before: null, p_limit: 20 });
    expect(page).toMatchObject({ isSelf: true, month: { enough: false }, myRating: null, appeal: false, thankedUntil: null });
  });

  test('composerProblem mirrors the server rules', () => {
    expect(mf.composerProblem('public', { tags: [], body: '' })).toBe('bad_tags');
    expect(mf.composerProblem('public', { tags: ['kind', 'fair', 'clear', 'fast'], body: '' })).toBe('bad_tags');
    expect(mf.composerProblem('public', { tags: ['kind'], body: '' })).toBeNull(); // text is optional
    expect(mf.composerProblem('public', { tags: ['kind'], body: 'short' })).toBe('too_short');
    expect(mf.composerProblem('public', { tags: ['kind'], body: 'x'.repeat(201) })).toBe('too_long');
    expect(mf.composerProblem('private', { stars: 0, tags: [], body: '' })).toBe('bad_stars');
    expect(mf.composerProblem('private', { stars: 3, tags: [], body: '' })).toBeNull(); // tags and comment optional
    expect(mf.composerProblem('private', { stars: 3, tags: [], body: 'x'.repeat(501) })).toBe('too_long');
    expect(mf.composerProblem('private', { stars: 2, tags: [], body: '' })).toBe('need_tag'); // 065
    expect(mf.composerProblem('private', { stars: 1, tags: [], body: 'Long comment here.' })).toBe('need_tag');
    expect(mf.composerProblem('private', { stars: 1, tags: ['rude'], body: '' })).toBeNull();
    expect(mf.composerProblem('report', { tags: [], body: 'x' })).toBe('need_tag');
    expect(mf.composerProblem('report', { tags: ['rude'], body: '' })).toBeNull();
    expect(mf.composerProblem('report', { tags: ['rude'], body: 'x'.repeat(501) })).toBe('too_long');
  });
});

describe('the mod\'s month', () => {
  test('cached per account', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: { enough: true, avg: 4.6, count: 7, top: ['kind', 'fair'], staff: true }, error: null });
    expect((await mf.getMyMonth('M1', { force: true })).avg).toBe(4.6);
    expect((await mf.getMyMonth('M1')).count).toBe(7);
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(await mf.getMyMonth(null)).toBeNull();
  });

  test('monthText', () => {
    const tt = (key, o) => ({
      'mod_feedback.month_not_enough': 'Not enough feedback yet this month',
      'mod_feedback.month_summary': `Your feedback this month: ★${o?.avg} from ${o?.count} players`,
      'mod_feedback.month_top': `top: ${o?.tags}`,
      'mod_feedback.tag_kind': 'Kind',
      'mod_feedback.tag_fair': 'Fair',
    }[key] || key);
    expect(mf.monthText(tt, { enough: true, avg: 4.6, count: 7, top: ['kind', 'fair'] }))
      .toBe('Your feedback this month: ★4.6 from 7 players · top: Kind, Fair');
    expect(mf.monthText(tt, { enough: true, avg: '5', count: 5, top: [] })).toBe('Your feedback this month: ★5.0 from 5 players');
    expect(mf.monthText(tt, { enough: false })).toBe('Not enough feedback yet this month');
    expect(mf.monthText(tt, null)).toBe('Not enough feedback yet this month');
  });
});

describe('admin calls', () => {
  test('queue and act pass their arguments', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: { items: [], next: null }, error: null });
    await mf.adminQueue('reports', { mod: 'M1', before: 40 });
    expect(supabase.rpc).toHaveBeenLastCalledWith('mod_feedback_admin_queue', { p_view: 'reports', p_mod: 'M1', p_before: 40, p_limit: 20 });
    supabase.rpc.mockResolvedValueOnce({ data: { ok: true }, error: null });
    expect(await mf.adminAct(7, 'close')).toEqual({ ok: true });
    expect(supabase.rpc).toHaveBeenLastCalledWith('mod_feedback_admin_act', { p_id: 7, p_action: 'close', p_note: null });
  });
});
