/**
 * ModFeedbackScreen + composer: what a player and the mod themself see, and
 * what Thank / private feedback send (supabase/064_mod_feedback_v2.sql).
 */
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Alert } from 'react-native';

jest.mock('../Code/Supabase/client', () => ({ supabase: { rpc: jest.fn() } }));
jest.mock('../Code/Helper/deviceFingerprint', () => ({ getDeviceFingerprint: jest.fn(async () => 'dev-test-123') }));
jest.mock('react-native-mmkv', () => {
  const m = new Map();
  return { createMMKV: () => ({ getString: (k) => m.get(k), set: (k, v) => m.set(k, v), remove: (k) => m.delete(k) }) };
});
const mockRoute = { params: { mod: { uid: 'M1', displayName: 'Mod One', avatar: '', role: 'mod' } } };
const mockNavigate = jest.fn();
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn(), navigate: mockNavigate }),
  useRoute: () => mockRoute,
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('react-native-vector-icons/Ionicons', () => 'Icon');
jest.mock('react-native-vector-icons/FontAwesome6', () => 'FA');
jest.mock('react-i18next', () => {
  const value = { t: (k, o) => (o ? `${k}|${JSON.stringify(o)}` : k), i18n: { language: 'en' } };
  return { useTranslation: () => value };
});
let mockUser = { id: 'P1' };
jest.mock('../Code/GlobelStats', () => ({ useGlobalState: () => ({ theme: 'light', user: mockUser }) }));
jest.mock('../Code/Helper/Environment', () => ({ colors: { primary: '#000' } }));
jest.mock('../Code/Ads/ScreenBottomBanner', () => () => null);
jest.mock('../Code/Helper/ContentModeration', () => ({ validateContent: () => ({ isValid: true }) }));

const { supabase } = require('../Code/Supabase/client');
const ModFeedbackScreen = require('../Code/Engagement/ModFeedbackScreen').default;

const texts = (r) => r.root.findAll((n) => n.type === 'Text').map((n) => [].concat(n.props.children).join(''));
const press = (r, label) => {
  const btn = r.root.findAll((n) => n.props && n.props.onPress
    && n.findAll((m) => m.type === 'Text' && [].concat(m.props.children).join('').includes(label)).length).pop();
  if (!btn) throw new Error(`no button ${label}`);
  return act(async () => { await btn.props.onPress(); });
};

const PAGE = {
  items: [{ id: 3, tags: ['kind'], body: 'Always kind to new players.', at: new Date().toISOString(), mine: false }],
  next: null, mine: null, stats: { notes: 1, tags: { kind: 1 }, thanks: 4 }, isSelf: false,
  thankedUntil: null, myRating: null, appeal: false, month: null,
};

const render = async (page, handler = async () => ({ data: { ok: true }, error: null })) => {
  supabase.rpc.mockImplementation(async (fn, args) => (fn === 'mod_feedback_list' ? { data: page, error: null } : handler(fn, args)));
  let r;
  await act(async () => { r = TestRenderer.create(<ModFeedbackScreen />); });
  return r;
};

describe('ModFeedbackScreen', () => {
  beforeEach(() => {
    supabase.rpc.mockReset();
    mockNavigate.mockReset();
    mockUser = { id: 'P1' };
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });

  it('a player sees thanks, compliments and notes, and can thank once', async () => {
    const r = await render(PAGE, async () => ({ data: { ok: true, thanks: 5, until: new Date(Date.now() + 864e5).toISOString() }, error: null }));
    let t = texts(r);
    expect(t).toContain('mod_feedback.thanks_count|{"count":4}');
    expect(t).toContain('Always kind to new players.');
    expect(t).toContain('mod_feedback.write_btn');
    expect(t).toContain('mod_feedback.private_btn');
    expect(t.some((x) => x.includes('month'))).toBe(false);
    await press(r, 'mod_feedback.thank');
    expect(supabase.rpc).toHaveBeenCalledWith('mod_feedback_thank', { p_mod: 'M1', p_device: 'dev-test-123' });
    t = texts(r);
    expect(t).toContain('mod_feedback.thanked');
    expect(t).toContain('mod_feedback.thanks_count|{"count":5}');
  });

  it('already thanked: the button says Thanked and sends nothing', async () => {
    const r = await render({ ...PAGE, thankedUntil: new Date(Date.now() + 864e5).toISOString() });
    expect(texts(r)).toContain('mod_feedback.thanked');
    await press(r, 'mod_feedback.thanked');
    expect(supabase.rpc.mock.calls.filter(([fn]) => fn === 'mod_feedback_thank')).toHaveLength(0);
  });

  it('private feedback: appeal notice, stars required, sends a rating', async () => {
    const r = await render({ ...PAGE, appeal: true }, async () => ({ data: { ok: true, appeal: true }, error: null }));
    await press(r, 'mod_feedback.private_btn');
    let t = texts(r);
    expect(t).toContain('mod_feedback.appeal_hint');
    expect(t).toContain('mod_feedback.private_privacy');
    const byLabel = new Map();
    for (const n of r.root.findAll((x) => x.props && x.props.accessibilityLabel && x.props.onPress
      && x.props.accessibilityLabel !== 'chat.start_chat')) {
      if (!byLabel.has(n.props.accessibilityLabel)) byLabel.set(n.props.accessibilityLabel, n);
    }
    const stars = [...byLabel.values()];
    expect(stars).toHaveLength(5);
    await act(async () => { stars[1].props.onPress(); });
    await press(r, 'mod_feedback.tag_rude');
    await press(r, 'mod_feedback.send_private');
    expect(supabase.rpc).toHaveBeenCalledWith('mod_feedback_rate', {
      p_mod: 'M1', p_stars: 2, p_tags: ['rude'], p_body: '', p_device: 'dev-test-123',
    });
    expect(Alert.alert).toHaveBeenCalledWith('mod_feedback.sent_private_title', 'mod_feedback.sent_private');
    t = texts(r);
    expect(t).not.toContain('mod_feedback.appeal_hint'); // sheet closed
  });

  it('a thank-you note offers positive tags only', async () => {
    const r = await render(PAGE, async () => ({ data: { ok: true, status: 'held' }, error: null }));
    await press(r, 'mod_feedback.write_btn');
    const t = texts(r);
    expect(t.some((x) => x.includes('tag_kind'))).toBe(true);
    expect(t.some((x) => x.includes('tag_rude') || x.includes('tag_too_strict'))).toBe(false);
    await press(r, 'mod_feedback.tag_fair');
    await press(r, 'mod_feedback.post');
    expect(supabase.rpc).toHaveBeenCalledWith('mod_feedback_submit', expect.objectContaining({ p_kind: 'public', p_tags: ['fair'], p_body: '' }));
    expect(Alert.alert).toHaveBeenCalledWith('mod_feedback.sent_title', 'mod_feedback.sent_held');
  });

  it('the mod sees their month summary, no Thank or private buttons', async () => {
    mockUser = { id: 'M1' };
    const r = await render({ ...PAGE, isSelf: true, month: { enough: true, avg: 4.6, count: 7, top: ['kind', 'fair'] } });
    const t = texts(r);
    expect(t.some((x) => x.startsWith('mod_feedback.month_summary|{"avg":"4.6","count":7}'))).toBe(true);
    expect(t).not.toContain('mod_feedback.thank');
    expect(t).not.toContain('mod_feedback.private_btn');
    expect(t).toContain('mod_feedback.dispute');
  });

  it('the mod with too few ratings sees "not enough"', async () => {
    mockUser = { id: 'M1' };
    const r = await render({ ...PAGE, isSelf: true, month: { enough: false } });
    expect(texts(r)).toContain('mod_feedback.month_not_enough');
  });

  it('report this mod: rule reasons, no stars, sent privately', async () => {
    const r = await render({ ...PAGE, appeal: true }, async () => ({ data: { ok: true, appeal: true }, error: null }));
    await press(r, 'mod_feedback.report_mod_btn');
    let t = texts(r);
    expect(t).toContain('mod_feedback.report_mod_title');
    expect(t).toContain('mod_feedback.report_mod_privacy');
    expect(t).toContain('mod_feedback.appeal_hint');
    expect(t).not.toContain('mod_feedback.stars_label');
    expect(t.some((x) => x.includes('report_tag_abuse'))).toBe(true);
    expect(t.some((x) => x.includes('tag_fair') || x.includes('tag_too_strict'))).toBe(false); // no positive or rating-only tags
    await press(r, 'mod_feedback.send_report'); // no reason picked: disabled
    expect(supabase.rpc.mock.calls.filter(([fn]) => fn === 'mod_feedback_report')).toHaveLength(0);
    await press(r, 'mod_feedback.report_tag_argued_public');
    await press(r, 'mod_feedback.send_report');
    expect(supabase.rpc).toHaveBeenCalledWith('mod_feedback_report', {
      p_mod: 'M1', p_tags: ['argued_public'], p_body: '', p_device: 'dev-test-123',
    });
    expect(Alert.alert).toHaveBeenCalledWith('mod_feedback.sent_report_title', 'mod_feedback.sent_report');
    t = texts(r);
    expect(t).not.toContain('mod_feedback.report_mod_title');
  });

  it('1-2 stars need a tag before sending', async () => {
    const r = await render(PAGE);
    await press(r, 'mod_feedback.private_btn');
    const stars = r.root.findAll((x) => x.props && x.props.accessibilityLabel && x.props.onPress
      && x.props.accessibilityLabel !== 'chat.start_chat');
    await act(async () => { stars[0].props.onPress(); });
    expect(texts(r)).toContain('mod_feedback.pick_rating_tags_needed');
    await press(r, 'mod_feedback.send_private');
    expect(supabase.rpc.mock.calls.filter(([fn]) => fn === 'mod_feedback_rate')).toHaveLength(0);
  });

  it('a mod looking at another mod gets the Raise a concern hint, no forms', async () => {
    mockUser = { id: 'M2', isModerator: true };
    const r = await render(PAGE);
    const t = texts(r);
    expect(t).toContain('mod_feedback.staff_hint');
    expect(t).not.toContain('mod_feedback.write_btn');
    expect(t).not.toContain('mod_feedback.private_btn');
    expect(t).not.toContain('mod_feedback.report_mod_btn');
    expect(t).toContain('mod_feedback.thank');
  });

  it('a JMD too', async () => {
    mockUser = { id: 'J1', isBabyMod: true };
    expect(texts(await render(PAGE))).toContain('mod_feedback.staff_hint');
  });

  it('the 💬 button opens a private chat with the mod, same params as the Mods list', async () => {
    const r = await render(PAGE);
    const chat = r.root.findAll((x) => x.props && x.props.accessibilityLabel === 'chat.start_chat' && x.props.onPress);
    expect(chat.length).toBeGreaterThan(0);
    await act(async () => { chat[0].props.onPress(); });
    expect(mockNavigate).toHaveBeenCalledWith('PrivateChatRoot', {
      selectedUser: { senderId: 'M1', sender: 'Mod One', avatar: '' },
    });
  });

  it('no 💬 button on your own page', async () => {
    mockUser = { id: 'M1' };
    const r = await render({ ...PAGE, isSelf: true });
    expect(r.root.findAll((x) => x.props && x.props.accessibilityLabel === 'chat.start_chat')).toHaveLength(0);
  });

  it('signed out: 💬 shows the sign-in prompt and does not navigate', async () => {
    mockUser = null;
    const r = await render(PAGE);
    const chat = r.root.findAll((x) => x.props && x.props.accessibilityLabel === 'chat.start_chat' && x.props.onPress);
    await act(async () => { chat[0].props.onPress(); });
    expect(Alert.alert).toHaveBeenCalledWith('signin.title_signin', 'mods.sign_in_to_view');
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
