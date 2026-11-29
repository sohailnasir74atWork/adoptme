/**
 * MoreHubScreen.jsx
 * The More tab's home. Each tile pushes its screen onto the More stack
 * (./MoreNavigator) or the root stack, so the tab bar stays visible.
 *
 * One even icon grid, 3 per row (owner picked "Option A", 2026-11-27, More
 * demo in Ops/features/adoptme-more-demo-2026-11-27). Two groups, most-used
 * first (GA4 monthly users Oct 30–Nov 26): Community — Birthdays 3,625,
 * Leaderboard 1,103, Mods 966, Friends 671, Invite; Tools — Scammer DB 1,326,
 * Neon Planner (ex Pet Tracker 1,283), Private Servers 908, Complaints 576,
 * HD Wallpapers 503 (was the big banner), News 437. Icons:
 * scripts/more-hub/make-icons.mjs and scripts/home-actions/make-icons.mjs.
 */

import React, { useState } from 'react';
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, Image, StatusBar, Share, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Icon from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { useGlobalState } from '../GlobelStats';
import { getThemeColors } from '../Helper/themeColors';
import { useHaptic } from '../Helper/HepticFeedBack';
import config from '../Helper/Environment';
import GuidesScreen from '../SettingScreen/GuidesScreen';
import SignInDrawer from '../Firebase/SigninDrawer';

export const MORE_ICONS = {
  more: require('../../assets/more-hub/more.png'),
  wallpaper: require('../../assets/more-hub/wallpaper.png'),
  servers: require('../../assets/more-hub/servers.png'),
  scammer: require('../../assets/more-hub/scammer.png'),
  news: require('../../assets/more-hub/news.png'),
  admin: require('../../assets/more-hub/admin.png'),
  birthdays: require('../../assets/more-hub/birthdays.png'),
  reports: require('../../assets/more-hub/reports.png'),
  planner: require('../../assets/home-actions/neon-planner.png'),
  leaderboard: require('../../assets/home-actions/leaderboard.png'),
  friends: require('../../assets/home-actions/friends.png'),
  mods: require('../../assets/home-actions/mods.png'),
  invite: require('../../assets/home-cards/squad.png'),
};

const COLUMNS = 3;
const rowsOf = (items) => {
  const rows = [];
  for (let i = 0; i < items.length; i += COLUMNS) rows.push(items.slice(i, i + COLUMNS));
  return rows;
};

const MoreHubScreen = ({ navigation, background }) => {
  const { t } = useTranslation();
  const { theme, isAdmin, user } = useGlobalState();
  const [showGuides, setShowGuides] = useState(false);
  const [signinMessage, setSigninMessage] = useState('');
  const { triggerHapticFeedback } = useHaptic();
  const insets = useSafeAreaInsets();
  const isDarkMode = theme === 'dark';
  const c = getThemeColors(isDarkMode);

  const open = (screen) => {
    triggerHapticFeedback('impactLight');
    navigation.navigate(screen);
  };

  const invite = async () => {
    triggerHapticFeedback('impactLight');
    const link = Platform.OS === 'ios' ? config.IOsShareLink : config.andriodShareLink;
    try { await Share.share({ message: t('home_tab.share_message', { link }) }); } catch (_) { /* dismissed */ }
  };

  const community = [
    { key: 'birthdays', label: t('birthdays.title'), onPress: () => open('Birthdays') },
    { key: 'leaderboard', label: t('home_tab.action_leaderboard'), onPress: () => open('LeaderboardScreen') },
    { key: 'mods', label: t('home_tab.action_mods'), onPress: () => open('ModsScreen') },
    {
      key: 'friends', label: t('home_tab.action_friends'),
      onPress: () => (user?.id ? open('SocialDashboardScreen') : setSigninMessage(t('home_tab.signin_friends'))),
    },
    { key: 'invite', label: t('more_hub.invite'), onPress: invite },
  ];

  const tools = [
    { key: 'scammer', label: t('tabs.scammer_db'), onPress: () => open('MoreScammers') },
    { key: 'planner', label: t('more_hub.planner_title'), isNew: true, onPress: () => open('NeonPlanner') },
    { key: 'servers', label: t('more_hub.servers_title'), onPress: () => open('MoreServers') },
    { key: 'reports', label: t('reports.title'), onPress: () => open('MoreReport') },
    { key: 'wallpaper', label: t('tabs.hd_wallpaper'), onPress: () => open('MoreWallpapers') },
    { key: 'news', label: t('tabs.news'), onPress: () => open('MoreNews') },
  ];
  // Staff group, shown only to staff and left in English like the rest of the
  // staff tools. The dashboard used to be the shield icon in the community
  // chat header (moved here 2026-11-27 with the cleaner chat top bar).
  const isStaff = isAdmin || !!user?.isModerator;
  const staff = [];
  if (isStaff) staff.push({ key: 'admin', label: 'Staff dashboard', onPress: () => open('Admin') });
  if (isStaff) staff.push({ key: 'wallpaper', label: 'Wallpaper review', onPress: () => open('MoreWallpaperReview') });
  if (isAdmin) staff.push({ key: 'reports', label: 'Reports inbox', onPress: () => open('MoreAdmin') });

  const tileBg = isDarkMode ? c.bgAlt : '#FFFFFF';

  const grid = (items) => rowsOf(items).map((row) => (
    <View key={row[0].key} style={styles.row}>
      {row.map((item) => (
        <TouchableOpacity
          key={item.key}
          style={[styles.tile, { backgroundColor: tileBg }]}
          onPress={item.onPress}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityLabel={item.label}
        >
          {item.isNew && (
            <View style={styles.newBadge}><Text style={styles.newText}>{t('home_tab.new')}</Text></View>
          )}
          <Image resizeMethod="resize" source={MORE_ICONS[item.key]} style={styles.tileIcon} resizeMode="contain" />
          <Text style={[styles.tileLabel, { color: c.text }]} numberOfLines={2}>{item.label}</Text>
        </TouchableOpacity>
      ))}
      {Array.from({ length: COLUMNS - row.length }, (_, i) => <View key={`pad${i}`} style={styles.tileSpacer} />)}
    </View>
  ));

  return (
    <View style={[styles.flex1, { backgroundColor: background || c.bg }]}>
      <StatusBar barStyle={isDarkMode ? 'light-content' : 'dark-content'} />
      <ScrollView
        contentContainerStyle={[styles.scrollContent, { paddingTop: insets.top + 12 }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <Text style={[styles.headerTitle, styles.flex1, { color: c.text }]}>{t('tabs.more')}</Text>
          <Image resizeMethod="resize" source={MORE_ICONS.more} style={styles.headerIcon} resizeMode="contain" />
        </View>

        <Text style={[styles.groupTitle, { color: c.textSecondary }]}>{t('more_hub.community')}</Text>
        {grid(community)}

        <Text style={[styles.groupTitle, { color: c.textSecondary }]}>{t('more_hub.tools')}</Text>
        {grid(tools)}

        {staff.length > 0 && (
          <>
            <Text style={[styles.groupTitle, { color: c.textSecondary }]}>Staff</Text>
            {grid(staff)}
          </>
        )}

        <TouchableOpacity style={styles.guidesLink} onPress={() => setShowGuides(true)} activeOpacity={0.7}>
          <Icon name="help-circle-outline" size={16} color={c.textSecondary} />
          <Text style={[styles.guidesText, { color: c.textSecondary }]}>
            {t('guides.link_text', { defaultValue: 'How It Works — Learn about all features' })}
          </Text>
        </TouchableOpacity>
      </ScrollView>

      <GuidesScreen visible={showGuides} onClose={() => setShowGuides(false)} />
      <SignInDrawer
        visible={!!signinMessage}
        onClose={() => setSigninMessage('')}
        selectedTheme={{ colors: { background: c.bg, text: c.text } }}
        screen="More"
        message={signinMessage}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  scrollContent: { paddingHorizontal: 14, paddingBottom: 32 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 6, paddingHorizontal: 2 },
  headerTitle: { fontSize: 28, fontWeight: '800', letterSpacing: -0.3 },
  headerIcon: { width: 40, height: 40 },
  groupTitle: { fontSize: 12, fontWeight: '800', letterSpacing: 0.8, textTransform: 'uppercase', marginTop: 14, marginBottom: 8, marginLeft: 4 },
  row: { flexDirection: 'row', gap: 10, marginBottom: 10 },
  tile: {
    flex: 1, flexBasis: 0, minWidth: 0, minHeight: 104, borderRadius: 18, alignItems: 'center', justifyContent: 'center',
    paddingTop: 12, paddingBottom: 10, paddingHorizontal: 6, gap: 6,
  },
  // Same horizontal padding as a tile, so a short row splits evenly.
  tileSpacer: { flex: 1, flexBasis: 0, minWidth: 0, paddingHorizontal: 6 },
  tileIcon: { width: 50, height: 50 },
  tileLabel: { fontSize: 12.5, fontWeight: '700', textAlign: 'center', lineHeight: 16 },
  newBadge: { position: 'absolute', top: 7, right: 7, backgroundColor: '#EF4444', borderRadius: 7, paddingHorizontal: 5, paddingVertical: 1 },
  newText: { color: '#fff', fontSize: 10, fontWeight: '900' },
  guidesLink: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 16 },
  guidesText: { fontSize: 13, fontWeight: '500' },
});

export default MoreHubScreen;
