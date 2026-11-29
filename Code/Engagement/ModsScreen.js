/**
 * ModsScreen.js — Moderator & Junior Mod roster with fair, positive-only feedback
 *
 * Each card shows "❤️ N thanks", the one or two compliments players picked
 * most, and a Thank button (one per player per mod per 30 days, counted on
 * the server). Tapping a mod opens ModFeedbackScreen (thank-you notes and
 * private ratings). There is no public score and no ranking by feedback:
 * the thumbs up/down and "% positive" were dropped (2026-11) because most
 * votes were blanket votes. Spec: Ops/features/mod-feedback-spec-2026-11-28.md.
 *
 *   RTDB mods/{uid}                — roster, synced by cloud fn (~60 bytes per mod)
 *   Supabase mod_feedback_summary  — thanks, notes, tag counts per mod
 *                                    (Helper/modFeedback.js, cached 10 min)
 *   Supabase mod_feedback_my_month — only when the viewer is on the roster:
 *                                    their own month summary (cached 10 min)
 *
 * A "📜 Mod Rules" row at the top opens ModRulesScreen (bundled text, no
 * read) for every player.
 *
 * Builds before this one still write RTDB mod_votes_by_user and read
 * mod_votes_tally (functions/modVoteTally.js); nothing here reads them.
 */

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  View, Text, FlatList, StyleSheet, Image, TouchableOpacity,
  ActivityIndicator, RefreshControl, Alert,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import { ref, get } from '@react-native-firebase/database';
import Icon from 'react-native-vector-icons/Ionicons';
import FontAwesome from 'react-native-vector-icons/FontAwesome6';
import { useGlobalState } from '../GlobelStats';
import { useLocalState } from '../LocalGlobelStats';
import { useTranslation } from 'react-i18next';
import config from '../Helper/Environment';
import ProfileBottomDrawer from '../ChatScreen/GroupChat/BottomDrawer';
import ScreenBottomBanner from '../Ads/ScreenBottomBanner';
import {
  getSummary, getMyMonth, topCompliments, tagLabel, thankMod, thankedUntil, monthText, reasonText,
} from '../Helper/modFeedback';

// 30 min, like the profile cache: a MOD who renames or changes their
// picture shows the new one within half an hour (was 6 h). The roster
// is one small RTDB read.
const MODS_CACHE_MS = 30 * 60 * 1000;

const ROLE_META = {
  mod:  { labelKey: 'mods.role_mod',  color: '#3B82F6', icon: 'shield-halved' },
  jmod: { labelKey: 'mods.role_jmod', color: '#8B5CF6', icon: 'shield' },
};

// ─── Mod Card ───
const ModCard = React.memo(({ mod, isMe, thanked, myMonth, onOpen, onChat, onThank, isDarkMode }) => {
  const { t } = useTranslation();
  const roleMeta = ROLE_META[mod.role] || ROLE_META.mod;
  const cardBg = isDarkMode ? '#1e293b' : '#ffffff';
  const textColor = isDarkMode ? '#f1f5f9' : '#1a1a2e';
  const subColor = isDarkMode ? '#94a3b8' : '#64748b';
  const chipBg = isDarkMode ? '#334155' : '#f1f5f9';
  const top = topCompliments(mod.tags, 2);

  return (
    <TouchableOpacity style={[styles.card, { backgroundColor: cardBg }]} onPress={() => onOpen(mod)} activeOpacity={0.75}>
      {/* Avatar */}
      <View style={styles.avatarWrap}>
        {mod.avatar ? (
          <Image resizeMethod="resize" source={{ uri: mod.avatar }} style={styles.avatar} />
        ) : (
          <View style={[styles.avatar, { backgroundColor: roleMeta.color + '20', alignItems: 'center', justifyContent: 'center' }]}>
            <FontAwesome name="user" size={18} color={roleMeta.color} solid />
          </View>
        )}
        <View style={[styles.roleDot, { backgroundColor: roleMeta.color }]}>
          <FontAwesome name={roleMeta.icon} size={8} color="#fff" solid />
        </View>
      </View>

      {/* Info */}
      <View style={styles.info}>
        <Text style={[styles.name, { color: textColor }]} numberOfLines={1}>
          {mod.displayName}
        </Text>
        <View style={styles.metaRow}>
          <View style={[styles.rolePill, { backgroundColor: roleMeta.color + '18' }]}>
            <Text style={[styles.roleText, { color: roleMeta.color }]}>{t(roleMeta.labelKey)}</Text>
          </View>
          <Text style={[styles.notesText, { color: subColor }]}>
            {t('mod_feedback.thanks_count', { count: mod.thanks })}
          </Text>
        </View>
        {top.length > 0 && (
          <View style={styles.metaRow}>
            {top.map((x) => (
              <View key={x.key} style={[styles.tagChip, { backgroundColor: chipBg }]}>
                <Text style={[styles.tagChipText, { color: textColor }]} numberOfLines={1}>
                  {x.emoji} {tagLabel(t, x.key)} · {x.count}
                </Text>
              </View>
            ))}
          </View>
        )}
        {isMe && myMonth && (
          <Text style={[styles.monthText, { color: myMonth.enough ? '#7C3AED' : subColor }]} numberOfLines={2}>
            {monthText(t, myMonth)}
          </Text>
        )}
      </View>

      {/* Thank (not on your own card) */}
      {!isMe && (
        <TouchableOpacity
          onPress={() => onThank(mod)}
          disabled={thanked}
          style={[styles.thankBtn, { backgroundColor: thanked ? chipBg : '#EC489918' }]}
          activeOpacity={0.6}
          hitSlop={4}
        >
          <FontAwesome name="heart" size={12} color={thanked ? subColor : '#EC4899'} solid />
          <Text style={[styles.thankText, { color: thanked ? subColor : '#EC4899' }]}>
            {thanked ? t('mod_feedback.thanked') : t('mod_feedback.thank')}
          </Text>
        </TouchableOpacity>
      )}

      {/* Chat button */}
      <TouchableOpacity onPress={() => onChat(mod)} style={styles.chatBtn} activeOpacity={0.6} hitSlop={6}>
        <FontAwesome name="comment" size={14} color={roleMeta.color} solid />
      </TouchableOpacity>
    </TouchableOpacity>
  );
});

// ─── Main Screen ───
const ModsScreen = () => {
  const { theme, appdatabase, user, electionsEnabled } = useGlobalState();
  const { localState, updateLocalState } = useLocalState();
  const { t } = useTranslation();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const isDarkMode = theme === 'dark';

  // Prime from local cache so first paint is instant when fresh
  const initialFromCache = (() => {
    const cached = localState?.modsRoster;
    if (!cached?.data?.length || !cached.timestamp) return null;
    const age = Date.now() - cached.timestamp;
    return age >= 0 && age < MODS_CACHE_MS ? cached.data : null;
  })();

  const [roster, setRoster] = useState(initialFromCache || []);
  const [loading, setLoading] = useState(!initialFromCache);
  const [refreshing, setRefreshing] = useState(false);
  const [summary, setSummary] = useState({}); // { modUid: { notes, tags, thanks } }
  const [myMonth, setMyMonth] = useState(null); // the viewer's own, when they are a mod
  const [thankTick, setThankTick] = useState(0); // re-read thankedUntil() after a thank

  const bgColor = isDarkMode ? '#0f172a' : '#f8fafc';
  const textColor = isDarkMode ? '#f1f5f9' : '#1a1a2e';
  const subColor = isDarkMode ? '#94a3b8' : '#64748b';

  // Cached 10 min in modFeedback.js, and dropped when this player writes a
  // note, so re-reading on every focus is free.
  const fetchSummary = useCallback(async (force = false) => {
    setSummary(await getSummary({ force }));
  }, []);

  const isOnRoster = !!user?.id && roster.some((m) => m.uid === user.id);
  const fetchMyMonth = useCallback(async (force = false) => {
    if (!isOnRoster) { setMyMonth(null); return; }
    setMyMonth(await getMyMonth(user.id, { force }));
  }, [isOnRoster, user?.id]);

  const fetchMods = useCallback(async (isRefresh = false) => {
    if (!appdatabase) return;
    if (isRefresh) setRefreshing(true);

    try {
      if (isRefresh) { fetchSummary(true); fetchMyMonth(true); }
      const snap = await get(ref(appdatabase, 'mods'));
      const list = snap.exists()
        ? Object.entries(snap.val()).map(([uid, data]) => ({
            uid,
            displayName: data.displayName || 'Unknown',
            avatar: data.avatar || '',
            role: data.role || 'mod',
          }))
        : [];

      setRoster(list);
      updateLocalState('modsRoster', { data: list, timestamp: Date.now() });
    } catch (e) {
      console.warn('[ModsScreen] fetch error:', e?.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [appdatabase, updateLocalState, fetchSummary, fetchMyMonth]);

  // Roster: fetch only when cache is missing or stale (MODS_CACHE_MS).
  useEffect(() => {
    if (initialFromCache) return; // fresh cache already in state
    fetchMods();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useFocusEffect(useCallback(() => {
    fetchSummary();
    fetchMyMonth();
    setThankTick((n) => n + 1); // a thank sent from the mod page
  }, [fetchSummary, fetchMyMonth]));

  // Mods first, then jmods, then by name. No ranking by feedback.
  const mods = useMemo(() => {
    const list = roster.map((m) => {
      const s = summary[m.uid] || {};
      return { ...m, notes: s.notes > 0 ? s.notes : 0, thanks: s.thanks > 0 ? s.thanks : 0, tags: s.tags || {} };
    });
    list.sort((a, b) => {
      if (a.role !== b.role) return a.role === 'mod' ? -1 : 1;
      return (a.displayName || '').localeCompare(b.displayName || '');
    });
    return list;
  }, [roster, summary]);

  const handleOpen = useCallback((mod) => {
    navigation.navigate('ModFeedback', {
      mod: { uid: mod.uid, displayName: mod.displayName, avatar: mod.avatar, role: mod.role },
    });
  }, [navigation]);

  // One tap. The server allows one thank per player per mod per 30 days;
  // the phone remembers its own so the button can say "Thanked".
  const handleThank = useCallback(async (mod) => {
    if (!user?.id) {
      Alert.alert(t('signin.title_signin'), t('mod_feedback.sign_in'));
      return;
    }
    if (thankedUntil(mod.uid)) return;
    try {
      const res = await thankMod(mod.uid);
      if (!res?.ok) {
        Alert.alert(t('mod_feedback.not_sent'), reasonText(t, res));
        return;
      }
      setThankTick((n) => n + 1);
      if (!res.already) {
        setSummary((prev) => {
          const cur = prev[mod.uid] || { notes: 0, tags: {}, thanks: 0 };
          const thanks = res.thanks > 0 ? res.thanks : (cur.thanks || 0) + 1;
          return { ...prev, [mod.uid]: { ...cur, thanks } };
        });
      }
    } catch (e) {
      Alert.alert(t('mod_feedback.not_sent'), t('mod_feedback.err_network'));
    }
  }, [user?.id, t]);

  // Bottom drawer state
  const [drawerUser, setDrawerUser] = useState(null);
  const [isDrawerVisible, setIsDrawerVisible] = useState(false);

  const handleModPress = useCallback((mod) => {
    if (!user?.id) {
      Alert.alert(t('signin.title_signin'), t('mods.sign_in_to_view'));
      return;
    }
    setDrawerUser({
      senderId: mod.uid,
      sender: mod.displayName,
      avatar: mod.avatar,
    });
    setIsDrawerVisible(true);
  }, [user?.id, t]);

  const handleStartChatFromDrawer = useCallback(() => {
    if (!drawerUser) return;
    setIsDrawerVisible(false);
    setTimeout(() => {
      try {
        navigation.navigate('PrivateChatRoot', {
          selectedUser: {
            senderId: drawerUser.senderId,
            sender: drawerUser.sender,
            avatar: drawerUser.avatar,
          },
        });
      } catch (e) {
        console.warn('[ModsScreen] Chat navigation failed:', e?.message);
      }
    }, 300);
  }, [drawerUser, navigation]);

  const stats = useMemo(() => {
    const modCount = mods.filter(m => m.role === 'mod').length;
    const jmodCount = mods.filter(m => m.role === 'jmod').length;
    return { modCount, jmodCount };
  }, [mods]);

  const renderItem = useCallback(({ item }) => {
    const isMe = !!user?.id && item.uid === user.id;
    return (
      <ModCard
        mod={item}
        isMe={isMe}
        thanked={!isMe && thankTick >= 0 && thankedUntil(item.uid) > 0}
        myMonth={isMe ? myMonth : null}
        onOpen={handleOpen}
        onChat={handleModPress}
        onThank={handleThank}
        isDarkMode={isDarkMode}
      />
    );
  }, [isDarkMode, handleModPress, handleOpen, handleThank, user?.id, myMonth, thankTick]);

  return (
    <View style={[styles.container, { backgroundColor: bgColor, paddingTop: insets.top }]}>
      {/* Header */}
      <View style={[styles.header, { borderBottomColor: isDarkMode ? '#1e293b' : '#e2e8f0' }]}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.backBtn}>
          <Icon name="arrow-back" size={22} color={textColor} />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: textColor }]}>
          {t('mods.title', { defaultValue: 'Moderators' })}
        </Text>
        <View style={{ width: 36 }} />
      </View>

      {/* Mod Rules (everyone) */}
      <TouchableOpacity
        style={[styles.rulesRow, { backgroundColor: isDarkMode ? 'rgba(59,130,246,0.16)' : '#EFF6FF' }]}
        onPress={() => navigation.navigate('ModRules')}
        activeOpacity={0.85}
        accessibilityRole="button"
      >
        <Text style={styles.electionEmoji}>📜</Text>
        <View style={{ flex: 1 }}>
          <Text style={[styles.rulesTitle, { color: textColor }]} numberOfLines={1}>{t('mod_rules.title')}</Text>
          <Text style={[styles.rulesSub, { color: subColor }]} numberOfLines={1}>{t('mod_rules.row_sub')}</Text>
        </View>
        <Icon name="chevron-forward" size={16} color="#3B82F6" />
      </TouchableOpacity>

      {/* Stats bar */}
      <View style={[styles.statsBar, { borderBottomColor: isDarkMode ? '#1e293b' : '#e2e8f0' }]}>
        <View style={styles.statItem}>
          <FontAwesome name="shield-halved" size={12} color="#3B82F6" solid />
          <Text style={[styles.statNum, { color: textColor }]}>{stats.modCount}</Text>
          <Text style={[styles.statLabel, { color: subColor }]}>{t('mods.stat_mods')}</Text>
        </View>
        <View style={[styles.statDivider, { backgroundColor: isDarkMode ? '#334155' : '#e2e8f0' }]} />
        <View style={styles.statItem}>
          <FontAwesome name="shield" size={12} color="#8B5CF6" solid />
          <Text style={[styles.statNum, { color: textColor }]}>{stats.jmodCount}</Text>
          <Text style={[styles.statLabel, { color: subColor }]}>{t('mods.stat_jmods')}</Text>
        </View>
      </View>

      {/* Staff are elected (supabase/038_staff_elections.sql), once the
          backend switch /elections_enabled is on. */}
      {electionsEnabled && (
      <TouchableOpacity
        style={[styles.electionBanner, { backgroundColor: isDarkMode ? 'rgba(124,58,237,0.18)' : '#F5F3FF' }]}
        onPress={() => navigation.navigate('Elections')}
        activeOpacity={0.85}
      >
        <Text style={styles.electionEmoji}>🗳️</Text>
        <Text style={[styles.electionText, { color: textColor }]}>{t('elections.mods_banner')}</Text>
        <Icon name="chevron-forward" size={16} color="#7C3AED" />
      </TouchableOpacity>
      )}

      <View style={[styles.infoBanner, { backgroundColor: isDarkMode ? 'rgba(14,165,233,0.14)' : '#F0F9FF' }]}>
        <Icon name="heart-outline" size={16} color="#EC4899" />
        <Text style={[styles.infoText, { color: subColor }]}>
          {t('mod_feedback.roster_hint')}
        </Text>
      </View>

      {loading ? (
        <View style={{ flex: 1 }}><ActivityIndicator size="large" color={config.colors.primary} style={{ marginTop: 40 }} /></View>
      ) : (
        <FlatList
          removeClippedSubviews={false}
          data={mods}
          keyExtractor={item => item.uid}
          renderItem={renderItem}
          contentContainerStyle={{ padding: 12, paddingBottom: 24 }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => fetchMods(true)}
              tintColor={config.colors.primary}
            />
          }
          ListEmptyComponent={
            <View style={styles.emptyWrap}>
              <Text style={[styles.emptyTitle, { color: textColor }]}>
                {t('mods.empty', { defaultValue: 'No moderators yet' })}
              </Text>
            </View>
          }
        />
      )}
      <ScreenBottomBanner background={bgColor} />

      {/* Profile BottomDrawer */}
      <ProfileBottomDrawer
        isVisible={isDrawerVisible}
        toggleModal={() => setIsDrawerVisible(false)}
        startChat={handleStartChatFromDrawer}
        selectedUser={drawerUser}
        bannedUsers={[]}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  backBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { fontSize: 17, fontWeight: '700' },

  statsBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    gap: 16,
  },
  statItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  statNum: { fontSize: 14, fontWeight: '700' },
  statLabel: { fontSize: 11, fontWeight: '500' },
  statDivider: { width: 1, height: 16 },
  electionBanner: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 12, marginTop: 12, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 12 },
  electionEmoji: { fontSize: 18 },
  rulesRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 12, marginTop: 10, marginBottom: 2, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12 },
  rulesTitle: { fontSize: 13, fontWeight: '700', lineHeight: 18 },
  rulesSub: { fontSize: 11, marginTop: 1 },
  electionText: { flex: 1, fontSize: 13, fontWeight: '700', lineHeight: 18 },

  card: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 14,
    marginBottom: 8,
    gap: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 3,
    elevation: 1,
  },
  avatarWrap: { position: 'relative' },
  avatar: { width: 44, height: 44, borderRadius: 22 },
  roleDot: {
    position: 'absolute',
    bottom: -2,
    right: -2,
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: '#fff',
  },
  info: { flex: 1, gap: 4 },
  name: { fontSize: 14, fontWeight: '700' },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  rolePill: { alignSelf: 'flex-start', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 },
  roleText: { fontSize: 10, fontWeight: '700' },
  notesText: { fontSize: 11, fontWeight: '600' },
  tagChip: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 8, maxWidth: '100%' },
  tagChipText: { fontSize: 10, fontWeight: '600' },
  monthText: { fontSize: 11, fontWeight: '700' },
  thankBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, height: 30, borderRadius: 15, marginRight: 6 },
  thankText: { fontSize: 11, fontWeight: '800' },
  infoBanner: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 12, marginTop: 12, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12 },
  infoText: { flex: 1, fontSize: 12, lineHeight: 17 },

  chatBtn: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(59,130,246,0.08)',
  },

  emptyWrap: { alignItems: 'center', justifyContent: 'center', paddingTop: 60, gap: 8 },
  emptyTitle: { fontSize: 16, fontWeight: '700' },
});

export default React.memo(ModsScreen);
