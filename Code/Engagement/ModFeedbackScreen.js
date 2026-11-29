/**
 * ModFeedbackScreen.js — One mod's page (opened from ModsScreen).
 *
 * Public, positive only: the thanks count, the compliments players picked,
 * and up to 20 approved thank-you notes ("Anonymous player"). A player can
 * thank the mod, leave or edit a thank-you note (held until an admin
 * approves it), report a note, or send private feedback (stars, tags,
 * comment) that only admins read. If this mod acted on the player in the
 * last 30 days the private form says so and the server marks it an appeal.
 * "Report this mod" opens the same composer with reasons that match the Mod
 * Rules (Helper/modRules.js); reports go to the admins only.
 *
 * MODs / JMDs looking at another mod get no note / feedback / report buttons
 * (the server refuses them too): a hint sends them to Mod Tools ▸ Raise a
 * concern. The one-tap Thank stays.
 *
 * A 💬 button next to Thank opens a private chat with the mod (hidden on
 * your own page).
 *
 * The mod reading their own page sees their month summary (>= 5 fair
 * ratings) and can dispute a note. Never a score, never private feedback.
 *
 * Data: Helper/modFeedback.js → supabase/063b + 064. One mod_feedback_list
 * call when the screen opens (pull to refresh repeats it); nothing realtime.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View, Text, FlatList, StyleSheet, Image, TouchableOpacity, ActivityIndicator,
  RefreshControl, Alert, Modal, TextInput, KeyboardAvoidingView, Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation, useRoute } from '@react-navigation/native';
import Icon from 'react-native-vector-icons/Ionicons';
import FontAwesome from 'react-native-vector-icons/FontAwesome6';
import { useTranslation } from 'react-i18next';
import { useGlobalState } from '../GlobelStats';
import config from '../Helper/Environment';
import ScreenBottomBanner from '../Ads/ScreenBottomBanner';
import ModFeedbackComposer from './ModFeedbackComposer';
import {
  PUBLIC_TAGS, FLAG_REASONS, LIMITS, listNotes, flagNote, reasonText, tagLabel, flagLabel, tagMeta,
  thankMod, syncThanked, monthText,
} from '../Helper/modFeedback';
import { isModOrJmd } from '../Helper/modRules';

const ROLE_META = {
  mod:  { labelKey: 'mods.role_mod',  color: '#3B82F6', icon: 'shield-halved' },
  jmod: { labelKey: 'mods.role_jmod', color: '#8B5CF6', icon: 'shield' },
};

const ago = (iso, t) => {
  const ms = Date.now() - Date.parse(iso || '');
  if (!Number.isFinite(ms)) return '';
  const min = Math.floor(ms / 60000);
  if (min < 1) return t('mod_feedback.just_now');
  if (min < 60) return t('mod_feedback.min_ago', { count: min });
  const h = Math.floor(min / 60);
  if (h < 24) return t('mod_feedback.h_ago', { count: h });
  const d = Math.floor(h / 24);
  if (d < 30) return t('mod_feedback.d_ago', { count: d });
  return new Date(Date.parse(iso)).toLocaleDateString();
};

// ─── One note ───
const NoteCard = React.memo(({ note, isSelf, colors, onFlag }) => {
  const { t } = useTranslation();
  const { card, text, sub, chip } = colors;
  return (
    <View style={[styles.note, { backgroundColor: card }]}>
      <View style={styles.noteHead}>
        <View style={[styles.anonAvatar, { backgroundColor: chip }]}>
          <FontAwesome name="user-secret" size={13} color={sub} solid />
        </View>
        <Text style={[styles.noteWho, { color: text }]}>
          {note.mine
            ? t('mod_feedback.your_note')
            : t('mod_feedback.anonymous')}
        </Text>
        <Text style={[styles.noteWhen, { color: sub }]}>
          · {ago(note.at, t)}{note.edited ? ` · ${t('mod_feedback.edited')}` : ''}
        </Text>
      </View>
      <View style={styles.tagRow}>
        {(note.tags || []).map((k) => {
          const m = tagMeta(k);
          const tone = '#0EA5E9';
          return (
            <View key={k} style={[styles.noteTag, { backgroundColor: tone + '18' }]}>
              <Text style={[styles.noteTagText, { color: tone }]}>{m.emoji} {tagLabel(t, k)}</Text>
            </View>
          );
        })}
      </View>
      {!!note.body && <Text style={[styles.noteBody, { color: text }]}>{note.body}</Text>}
      {!note.mine && (
        <View style={styles.noteFoot}>
          {isSelf && note.disputed ? (
            <Text style={[styles.footText, { color: '#7C3AED' }]}>
              {t('mod_feedback.disputed')}
            </Text>
          ) : !isSelf && note.flagged ? (
            <Text style={[styles.footText, { color: sub }]}>{t('mod_feedback.flagged')}</Text>
          ) : (
            <TouchableOpacity onPress={() => onFlag(note)} hitSlop={8} style={styles.footBtn}>
              <Icon name={isSelf ? 'hand-left-outline' : 'flag-outline'} size={13} color={sub} />
              <Text style={[styles.footText, { color: sub }]}>
                {isSelf
                  ? t('mod_feedback.dispute')
                  : t('mod_feedback.report')}
              </Text>
            </TouchableOpacity>
          )}
        </View>
      )}
    </View>
  );
});

// ─── Flag (players) or dispute (the mod) ───
const FlagSheet = ({ note, isSelf, isDarkMode, onClose, onDone }) => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setReason(''); setBusy(false); }, [note]);

  const sheetBg = isDarkMode ? '#0f172a' : '#ffffff';
  const text = isDarkMode ? '#f1f5f9' : '#1a1a2e';
  const sub = isDarkMode ? '#94a3b8' : '#64748b';
  const field = isDarkMode ? '#1e293b' : '#f8fafc';
  const border = isDarkMode ? '#334155' : '#e2e8f0';

  const send = async (value) => {
    setBusy(true);
    try {
      const res = await flagNote(note.id, value);
      if (!res?.ok) {
        Alert.alert(t('mod_feedback.not_sent'), reasonText(t, res));
        return;
      }
      onDone(res);
    } catch (e) {
      Alert.alert(t('mod_feedback.not_sent'), t('mod_feedback.err_network'));
    } finally {
      setBusy(false);
    }
  };

  const disputeOk = reason.trim().length >= LIMITS.disputeMin && !busy;

  return (
    <Modal visible={!!note} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
        <View style={[styles.sheet, { backgroundColor: sheetBg, paddingBottom: insets.bottom + 12 }]}>
          <Text style={[styles.sheetTitle, { color: text }]}>
            {isSelf
              ? t('mod_feedback.dispute_title')
              : t('mod_feedback.report_title')}
          </Text>
          <Text style={[styles.sheetSub, { color: sub }]}>
            {isSelf
              ? t('mod_feedback.dispute_sub')
              : t('mod_feedback.report_sub')}
          </Text>
          {isSelf ? (
            <>
              <TextInput
                value={reason}
                onChangeText={setReason}
                placeholder={t('mod_feedback.dispute_hint')}
                placeholderTextColor={sub}
                maxLength={LIMITS.disputeMax}
                multiline
                textAlignVertical="top"
                style={[styles.disputeInput, { backgroundColor: field, color: text, borderColor: border }]}
              />
              <TouchableOpacity
                disabled={!disputeOk}
                onPress={() => send(reason.trim())}
                style={[styles.sheetBtn, { backgroundColor: '#7C3AED', opacity: disputeOk ? 1 : 0.45 }]}
              >
                {busy ? <ActivityIndicator color="#fff" /> : (
                  <Text style={styles.sheetBtnText}>{t('mod_feedback.send_dispute')}</Text>
                )}
              </TouchableOpacity>
            </>
          ) : (
            FLAG_REASONS.map((f) => (
              <TouchableOpacity
                key={f.key}
                disabled={busy}
                onPress={() => send(f.key)}
                style={[styles.reasonRow, { borderColor: border }]}
              >
                <Text style={[styles.reasonText, { color: text }]}>{flagLabel(t, f.key)}</Text>
                <Icon name="chevron-forward" size={16} color={sub} />
              </TouchableOpacity>
            ))
          )}
          <TouchableOpacity onPress={onClose} style={styles.cancelBtn}>
            <Text style={[styles.cancelText, { color: sub }]}>{t('mod_feedback.cancel')}</Text>
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
};

// ─── Screen ───
const ModFeedbackScreen = () => {
  const { theme, user } = useGlobalState();
  const { t } = useTranslation();
  const navigation = useNavigation();
  const route = useRoute();
  const insets = useSafeAreaInsets();
  const isDarkMode = theme === 'dark';
  const mod = route?.params?.mod || {};
  const roleMeta = ROLE_META[mod.role] || ROLE_META.mod;

  const [items, setItems] = useState([]);
  const [mine, setMine] = useState(null);
  const [stats, setStats] = useState({ notes: 0, tags: {}, thanks: 0 });
  const [isSelf, setIsSelf] = useState(false);
  const [thanked, setThanked] = useState(false);
  const [thanking, setThanking] = useState(false);
  const [myRating, setMyRating] = useState(null);
  const [appeal, setAppeal] = useState(false);
  const [month, setMonth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [composer, setComposer] = useState(null); // 'public' | 'private' | 'report'
  const viewerIsStaff = isModOrJmd(user);
  const [flagging, setFlagging] = useState(null);

  const colors = useMemo(() => ({
    bg: isDarkMode ? '#0f172a' : '#f8fafc',
    card: isDarkMode ? '#1e293b' : '#ffffff',
    text: isDarkMode ? '#f1f5f9' : '#1a1a2e',
    sub: isDarkMode ? '#94a3b8' : '#64748b',
    chip: isDarkMode ? '#334155' : '#f1f5f9',
    border: isDarkMode ? '#1e293b' : '#e2e8f0',
  }), [isDarkMode]);

  const load = useCallback(async () => {
    if (!mod.uid) return;
    try {
      const page = await listNotes(mod.uid);
      setItems(page.items || []);
      setMine(page.mine || null);
      setStats(page.stats || { notes: 0, tags: {}, thanks: 0 });
      setIsSelf(!!page.isSelf);
      setThanked(!!page.thankedUntil);
      syncThanked(mod.uid, page.thankedUntil);
      setMyRating(page.myRating || null);
      setAppeal(!!page.appeal);
      setMonth(page.month || null);
      setFailed(false);
    } catch (e) {
      setFailed(true);
    }
  }, [mod.uid]);

  useEffect(() => {
    load().finally(() => setLoading(false));
  }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const needSignIn = useCallback(() => {
    if (user?.id) return false;
    Alert.alert(t('signin.title_signin'), t('mod_feedback.sign_in'));
    return true;
  }, [user?.id, t]);

  // Same route + params as the Mods list's chat (ModsScreen
  // handleStartChatFromDrawer). Signed out: the list's sign-in prompt.
  const onChat = useCallback(() => {
    if (!user?.id) {
      Alert.alert(t('signin.title_signin'), t('mods.sign_in_to_view'));
      return;
    }
    try {
      navigation.navigate('PrivateChatRoot', {
        selectedUser: {
          senderId: mod.uid,
          sender: mod.displayName,
          avatar: mod.avatar,
        },
      });
    } catch (e) {
      console.warn('[ModFeedbackScreen] Chat navigation failed:', e?.message);
    }
  }, [user?.id, t, navigation, mod.uid, mod.displayName, mod.avatar]);

  const onThank = useCallback(async () => {
    if (needSignIn() || thanked || thanking) return;
    setThanking(true);
    try {
      const res = await thankMod(mod.uid);
      if (!res?.ok) {
        Alert.alert(t('mod_feedback.not_sent'), reasonText(t, res));
        return;
      }
      setThanked(true);
      if (!res.already) {
        setStats((prev) => ({ ...prev, thanks: res.thanks > 0 ? res.thanks : (prev.thanks || 0) + 1 }));
      }
    } catch (e) {
      Alert.alert(t('mod_feedback.not_sent'), t('mod_feedback.err_network'));
    } finally {
      setThanking(false);
    }
  }, [needSignIn, thanked, thanking, mod.uid, t]);

  const openComposer = useCallback((kind) => {
    if (needSignIn()) return;
    if (kind === 'public' && mine?.status === 'removed') {
      Alert.alert(t('mod_feedback.not_sent'), reasonText(t, { reason: 'removed' }));
      return;
    }
    setComposer(kind);
  }, [needSignIn, mine?.status, t]);

  const onSent = useCallback((res) => {
    const kind = composer;
    setComposer(null);
    if (kind === 'report') {
      Alert.alert(t('mod_feedback.sent_report_title'), t('mod_feedback.sent_report'));
    } else {
      Alert.alert(
        kind === 'private' ? t('mod_feedback.sent_private_title') : t('mod_feedback.sent_title'),
        kind === 'private' ? t('mod_feedback.sent_private') : t('mod_feedback.sent_held'),
      );
    }
    load();
  }, [composer, load, t]);

  const onFlag = useCallback((note) => {
    if (needSignIn()) return;
    setFlagging(note);
  }, [needSignIn]);

  const onFlagged = useCallback((res) => {
    const id = flagging?.id;
    setFlagging(null);
    setItems((prev) => prev.map((n) => (n.id === id
      ? { ...n, flagged: !res.disputed || n.flagged, disputed: !!res.disputed || n.disputed }
      : n)));
    Alert.alert(
      t('mod_feedback.thank_you'),
      res.disputed
        ? t('mod_feedback.disputed_sent')
        : t('mod_feedback.flag_sent'),
    );
  }, [flagging?.id, t]);

  const compliments = PUBLIC_TAGS.filter((x) => stats.tags?.[x.key] > 0)
    .map((x) => ({ ...x, count: stats.tags[x.key] }))
    .sort((a, b) => b.count - a.count);

  const mineStatus = mine?.status === 'held'
    ? { text: t('mod_feedback.status_held'), color: '#F59E0B' }
    : mine?.status === 'removed'
      ? { text: t('mod_feedback.status_removed'), color: '#EF4444' }
      : { text: t('mod_feedback.status_live'), color: '#10B981' };

  const header = (
    <View>
      {/* Mod */}
      <View style={[styles.hero, { backgroundColor: colors.card }]}>
        {mod.avatar ? (
          <Image resizeMethod="resize" source={{ uri: mod.avatar }} style={styles.heroAvatar} />
        ) : (
          <View style={[styles.heroAvatar, { backgroundColor: roleMeta.color + '20', alignItems: 'center', justifyContent: 'center' }]}>
            <FontAwesome name="user" size={24} color={roleMeta.color} solid />
          </View>
        )}
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={[styles.heroName, { color: colors.text }]} numberOfLines={1}>{mod.displayName}</Text>
          <View style={styles.tagRow}>
            <View style={[styles.rolePill, { backgroundColor: roleMeta.color + '18' }]}>
              <FontAwesome name={roleMeta.icon} size={9} color={roleMeta.color} solid />
              <Text style={[styles.roleText, { color: roleMeta.color }]}>{t(roleMeta.labelKey)}</Text>
            </View>
            <Text style={[styles.heroNotes, { color: colors.sub }]}>
              {t('mod_feedback.thanks_count', { count: stats.thanks || 0 })}
            </Text>
          </View>
        </View>
        {!isSelf && !(user?.id && user.id === mod.uid) && (
          <TouchableOpacity
            onPress={onChat}
            style={styles.chatBtn}
            activeOpacity={0.6}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={t('chat.start_chat')}
          >
            <FontAwesome name="comment" size={14} color={roleMeta.color} solid />
          </TouchableOpacity>
        )}
        {!isSelf && (
          <TouchableOpacity
            onPress={onThank}
            disabled={thanked || thanking}
            style={[styles.thankBtn, { backgroundColor: thanked ? colors.chip : '#EC4899' }]}
            activeOpacity={0.8}
          >
            {thanking ? <ActivityIndicator color="#fff" size="small" /> : (
              <>
                <FontAwesome name="heart" size={13} color={thanked ? colors.sub : '#fff'} solid />
                <Text style={[styles.thankText, { color: thanked ? colors.sub : '#fff' }]}>
                  {thanked ? t('mod_feedback.thanked') : t('mod_feedback.thank')}
                </Text>
              </>
            )}
          </TouchableOpacity>
        )}
      </View>

      {/* What players picked */}
      {compliments.length > 0 && (
        <View style={[styles.section, { backgroundColor: colors.card }]}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            {t('mod_feedback.players_say')}
          </Text>
          <View style={styles.tagRow}>
            {compliments.map((x) => {
              const tone = '#0EA5E9';
              return (
                <View key={x.key} style={[styles.statChip, { backgroundColor: tone + '14' }]}>
                  <Text style={[styles.statChipText, { color: tone }]}>{x.emoji} {tagLabel(t, x.key)}</Text>
                  <Text style={[styles.statChipCount, { color: tone }]}>{x.count}</Text>
                </View>
              );
            })}
          </View>
        </View>
      )}

      {/* Actions */}
      {isSelf ? (
        <>
          <View style={[styles.section, { backgroundColor: colors.card }]}>
            <Text style={[styles.sectionTitle, { color: colors.text, marginBottom: 4 }]}>
              {t('mod_feedback.month_title')}
            </Text>
            <Text style={[styles.monthText, { color: month?.enough ? '#7C3AED' : colors.sub }]}>
              {monthText(t, month)}
            </Text>
          </View>
          <View style={[styles.selfBanner, { backgroundColor: 'rgba(124,58,237,0.10)' }]}>
            <Icon name="information-circle-outline" size={18} color="#7C3AED" />
            <Text style={[styles.selfText, { color: colors.sub }]}>
              {t('mod_feedback.self_hint')}
            </Text>
          </View>
        </>
      ) : viewerIsStaff ? (
        <View style={[styles.selfBanner, { backgroundColor: 'rgba(124,58,237,0.10)' }]}>
          <Icon name="information-circle-outline" size={18} color="#7C3AED" />
          <Text style={[styles.selfText, { color: colors.sub }]}>
            {t('mod_feedback.staff_hint')}
          </Text>
        </View>
      ) : (
        <>
        <View style={styles.actions}>
          <TouchableOpacity style={[styles.primaryBtn, { backgroundColor: '#0EA5E9' }]} onPress={() => openComposer('public')} activeOpacity={0.85}>
            <Icon name={mine ? 'create-outline' : 'chatbubble-ellipses-outline'} size={17} color="#fff" />
            <Text style={styles.primaryText}>
              {mine
                ? t('mod_feedback.edit_btn')
                : t('mod_feedback.write_btn')}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.secondaryBtn, { borderColor: '#7C3AED' }]} onPress={() => openComposer('private')} activeOpacity={0.85}>
            <Icon name="lock-closed-outline" size={15} color="#7C3AED" />
            <Text style={[styles.secondaryText, { color: '#7C3AED' }]}>
              {myRating ? t('mod_feedback.private_edit_btn') : t('mod_feedback.private_btn')}
            </Text>
          </TouchableOpacity>
        </View>
        <TouchableOpacity style={[styles.reportBtn, { borderColor: colors.border }]} onPress={() => openComposer('report')} activeOpacity={0.85}>
          <Icon name="flag-outline" size={15} color="#EF4444" />
          <Text style={[styles.reportText, { color: '#EF4444' }]}>{t('mod_feedback.report_mod_btn')}</Text>
        </TouchableOpacity>
        </>
      )}

      {/* The player's own note when it isn't in the public list */}
      {mine && mine.status !== 'visible' && (
        <View style={[styles.section, { backgroundColor: colors.card }]}>
          <View style={styles.mineHead}>
            <Text style={[styles.sectionTitle, { color: colors.text, marginBottom: 0 }]}>
              {t('mod_feedback.your_note')}
            </Text>
            <Text style={[styles.mineStatus, { color: mineStatus.color }]}>● {mineStatus.text}</Text>
          </View>
          {!!mine.body && <Text style={[styles.noteBody, { color: colors.sub }]}>{mine.body}</Text>}
        </View>
      )}

      <Text style={[styles.listTitle, { color: colors.sub }]}>
        {t('mod_feedback.recent')}
      </Text>
    </View>
  );

  return (
    <View style={[styles.container, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.backBtn}>
          <Icon name="arrow-back" size={22} color={colors.text} />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: colors.text }]}>
          {t('mod_feedback.title')}
        </Text>
        <View style={{ width: 36 }} />
      </View>

      {loading ? (
        <View style={{ flex: 1 }}><ActivityIndicator size="large" color={config.colors.primary} style={{ marginTop: 40 }} /></View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(n) => String(n.id)}
          renderItem={({ item }) => <NoteCard note={item} isSelf={isSelf} colors={colors} onFlag={onFlag} />}
          ListHeaderComponent={header}
          contentContainerStyle={{ padding: 12, paddingBottom: 24 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={config.colors.primary} />}
          ListEmptyComponent={
            <View style={styles.empty}>
              <Text style={styles.emptyEmoji}>{failed ? '📡' : '💬'}</Text>
              <Text style={[styles.emptyText, { color: colors.sub }]}>
                {failed
                  ? t('mod_feedback.load_failed')
                  : t('mod_feedback.empty')}
              </Text>
            </View>
          }
        />
      )}
      <ScreenBottomBanner background={colors.bg} />

      <ModFeedbackComposer
        visible={!!composer}
        kind={composer || 'public'}
        mod={mod}
        initial={composer === 'public'
          ? (mine ? { tags: mine.tags, body: mine.body } : null)
          : composer === 'private' && myRating
            ? { stars: myRating.stars, tags: myRating.tags, body: myRating.body }
            : null}
        appeal={(composer === 'private' || composer === 'report') && appeal}
        isDarkMode={isDarkMode}
        onClose={() => setComposer(null)}
        onSent={onSent}
      />
      <FlagSheet
        note={flagging}
        isSelf={isSelf}
        isDarkMode={isDarkMode}
        onClose={() => setFlagging(null)}
        onDone={onFlagged}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 12, paddingVertical: 12, borderBottomWidth: 1,
  },
  backBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { fontSize: 17, fontWeight: '700' },

  hero: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14, borderRadius: 16, marginBottom: 10 },
  heroAvatar: { width: 58, height: 58, borderRadius: 29 },
  heroName: { fontSize: 18, fontWeight: '800' },
  heroNotes: { fontSize: 12, fontWeight: '600' },
  thankBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, height: 38, borderRadius: 19 },
  thankText: { fontSize: 13, fontWeight: '800' },
  // Same as ModsScreen chatBtn.
  chatBtn: { width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(59,130,246,0.08)', marginRight: -6 },
  monthText: { fontSize: 14, fontWeight: '700', lineHeight: 20 },
  rolePill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 7 },
  roleText: { fontSize: 11, fontWeight: '700' },

  section: { padding: 14, borderRadius: 16, marginBottom: 10 },
  sectionTitle: { fontSize: 14, fontWeight: '800', marginBottom: 10 },
  statChip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14 },
  statChipText: { fontSize: 12, fontWeight: '700' },
  statChipCount: { fontSize: 12, fontWeight: '900' },

  actions: { flexDirection: 'row', gap: 10, marginBottom: 10 },
  primaryBtn: { flex: 1.4, flexDirection: 'row', gap: 7, height: 46, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  primaryText: { color: '#fff', fontSize: 14, fontWeight: '800' },
  secondaryBtn: { flex: 1, flexDirection: 'row', gap: 6, height: 46, borderRadius: 14, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  secondaryText: { fontSize: 13, fontWeight: '800' },
  reportBtn: { flexDirection: 'row', gap: 6, height: 40, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center', marginBottom: 10 },
  reportText: { fontSize: 13, fontWeight: '700' },
  selfBanner: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', padding: 12, borderRadius: 14, marginBottom: 10 },
  selfText: { flex: 1, fontSize: 12, lineHeight: 17 },
  mineHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  mineStatus: { fontSize: 12, fontWeight: '700' },
  listTitle: { fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.6, marginTop: 6, marginBottom: 8, marginLeft: 4 },

  note: { padding: 12, borderRadius: 14, marginBottom: 8, gap: 8 },
  noteHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  anonAvatar: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  noteWho: { fontSize: 13, fontWeight: '700' },
  noteWhen: { fontSize: 12 },
  tagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  noteTag: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 },
  noteTagText: { fontSize: 11, fontWeight: '700' },
  noteBody: { fontSize: 14, lineHeight: 20 },
  noteFoot: { flexDirection: 'row', justifyContent: 'flex-end' },
  footBtn: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  footText: { fontSize: 12, fontWeight: '600' },

  empty: { alignItems: 'center', paddingVertical: 36, paddingHorizontal: 24, gap: 8 },
  emptyEmoji: { fontSize: 34 },
  emptyText: { fontSize: 14, textAlign: 'center', lineHeight: 20 },

  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingHorizontal: 16, paddingTop: 16 },
  sheetTitle: { fontSize: 17, fontWeight: '800' },
  sheetSub: { fontSize: 12, lineHeight: 17, marginTop: 4, marginBottom: 12 },
  reasonRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 14, borderBottomWidth: 1 },
  reasonText: { fontSize: 15, fontWeight: '600' },
  disputeInput: { minHeight: 100, borderWidth: 1, borderRadius: 12, padding: 12, fontSize: 14 },
  sheetBtn: { height: 46, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginTop: 12 },
  sheetBtnText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  cancelBtn: { alignItems: 'center', paddingVertical: 14 },
  cancelText: { fontSize: 15, fontWeight: '600' },
});

export default React.memo(ModFeedbackScreen);
