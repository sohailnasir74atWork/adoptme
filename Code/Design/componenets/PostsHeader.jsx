import React, { useLayoutEffect, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, Modal, StyleSheet } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import FontAwesome6 from 'react-native-vector-icons/FontAwesome6';
import { useTranslation } from 'react-i18next';
import config from '../../Helper/Environment';
import { useGlobalState } from '../../GlobelStats';

const TAG_CONFIG = {
  'Scam Alert': { icon: 'shield-halved', color: '#EF4444' },
  'Looking for Trade': { icon: 'handshake', color: '#10B981' },
  'Discussion': { icon: 'comments', color: '#3B82F6' },
  'Real or Fake': { icon: 'magnifying-glass', color: '#8B5CF6' },
  'Need Help': { icon: 'circle-question', color: '#F59E0B' },
  'Misc': { icon: 'ellipsis', color: '#6B7280' },
};

// Sort mode configuration
const SORT_MODES = [
  { key: 'latest', icon: 'clock', color: null },       // uses primary
  { key: 'hot', icon: 'fire-flame-curved', color: '#F97316' },
  { key: 'trending', icon: 'arrow-trend-up', color: '#10B981' },
];

const PostsHeader = ({
  selectedTag,
  filterMyPosts,
  setFilterMyPosts,
  filterFollowing,
  setFilterFollowing,
  setSelectedTag,
  fetchInitialPosts,
  fetchMyPosts,
  fetchFollowingPosts,
  fetchPostsByTag,
  activeSort = 'latest',
  onSortChange,
}) => {
  const { theme } = useGlobalState();
  const isDark = theme === 'dark';
  const { t } = useTranslation();

  const availableTags = [
    { label: t('feed.tags.scam_alert'), value: 'Scam Alert' },
    { label: t('feed.tags.looking_for_trade'), value: 'Looking for Trade' },
    { label: t('feed.tags.discussion'), value: 'Discussion' },
    { label: t('feed.tags.real_or_fake'), value: 'Real or Fake' },
    { label: t('feed.tags.need_help'), value: 'Need Help' },
    { label: t('feed.tags.misc'), value: 'Misc' },
  ];

  const handleSelectTag = (value) => {
    if (selectedTag === value) {
      setFilterMyPosts(false);
      setFilterFollowing(false);
      setSelectedTag(null);
      fetchInitialPosts();
    } else {
      setFilterMyPosts(false);
      setFilterFollowing(false);
      setSelectedTag(value);
      fetchPostsByTag(value);
    }
  };

  const handleMyPosts = () => {
    if (filterMyPosts) {
      setFilterMyPosts(false);
      setSelectedTag(null);
      fetchInitialPosts();
    } else {
      setFilterMyPosts(true);
      setFilterFollowing(false);
      setSelectedTag(null);
      fetchMyPosts();
    }
  };

  const handleFollowing = () => {
    if (filterFollowing) {
      setFilterFollowing(false);
      setSelectedTag(null);
      fetchInitialPosts();
    } else {
      setFilterFollowing(true);
      setFilterMyPosts(false);
      setSelectedTag(null);
      fetchFollowingPosts();
    }
  };

  const handleSortChange = (sortKey) => {
    if (!onSortChange) return;
    // Reset tag/my-posts/following filter when changing sort
    setFilterMyPosts(false);
    setFilterFollowing(false);
    setSelectedTag(null);
    onSortChange(sortKey);
  };


  // Translated sort labels
  const sortLabels = {
    latest: t('feed.latest', { defaultValue: 'Latest' }),
    hot: t('feed.hot', { defaultValue: 'Hot' }),
    trending: t('feed.trending', { defaultValue: 'Trending' }),
  };

  const followingColor = '#8B5CF6'; // Purple for Following
  const [menuOpen, setMenuOpen] = useState(false);
  const navigation = useNavigation();

  // What the one button says: the topic if one is picked, else the sort.
  const activeTag = selectedTag ? availableTags.find((x) => x.value === selectedTag) : null;
  const sortMode = SORT_MODES.find((m) => m.key === activeSort) || SORT_MODES[0];
  const btnIcon = activeTag ? (TAG_CONFIG[activeTag.value]?.icon || 'tag') : sortMode.icon;
  const btnColor = activeTag ? (TAG_CONFIG[activeTag.value]?.color || config.colors.primary) : (sortMode.color || config.colors.primary);
  const btnLabel = activeTag ? activeTag.label : sortLabels[sortMode.key];

  // Cleaner feed (2026-11-27): the chip row became the header's right side —
  // one "Latest ▾" button (sort + topics) and two round icons, My posts and
  // Following. The header title "Feed" stays one line and ends in "…".
  // Latest handlers for the header buttons, so the header only has to be
  // re-set when what it shows changes.
  const handlersRef = useRef({});
  handlersRef.current = { handleMyPosts, handleFollowing };
  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <View style={styles.headerRight}>
          <TouchableOpacity
            onPress={() => setMenuOpen(true)}
            activeOpacity={0.8}
            style={[styles.sortBtn, { backgroundColor: btnColor + '18', borderColor: btnColor + '40' }]}
          >
            <FontAwesome6 name={btnIcon} size={11} color={btnColor} solid />
            <Text style={[styles.sortBtnText, { color: btnColor }]} numberOfLines={1}>{btnLabel}</Text>
            <FontAwesome6 name="chevron-down" size={9} color={btnColor} />
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => handlersRef.current.handleMyPosts()}
            activeOpacity={0.8}
            style={[styles.roundBtn, { backgroundColor: filterMyPosts ? config.colors.primary + '30' : config.colors.primary + '14' }]}
            accessibilityLabel={t('feed.my_posts')}
          >
            <FontAwesome6 name="user" size={13} color={config.colors.primary} solid />
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => handlersRef.current.handleFollowing()}
            activeOpacity={0.8}
            style={[styles.roundBtn, { backgroundColor: filterFollowing ? followingColor + '30' : followingColor + '14' }]}
            accessibilityLabel={t('feed.following', { defaultValue: 'Following' })}
          >
            <FontAwesome6 name="user-group" size={12} color={followingColor} solid />
          </TouchableOpacity>
        </View>
      ),
    });
  }, [navigation, btnIcon, btnColor, btnLabel, filterMyPosts, filterFollowing, t]);

  const menuBg = isDark ? '#1e293b' : '#fff';
  const menuText = isDark ? '#f1f5f9' : '#0f172a';
  const pick = (fn) => { setMenuOpen(false); fn(); };

  return (
    <Modal visible={menuOpen} transparent animationType="fade" onRequestClose={() => setMenuOpen(false)}>
      <TouchableOpacity style={styles.backdrop} activeOpacity={1} onPress={() => setMenuOpen(false)}>
        <View style={[styles.menu, { backgroundColor: menuBg }]}>
          {SORT_MODES.map(({ key, icon, color }) => {
            const on = activeSort === key && !filterMyPosts && !filterFollowing && !selectedTag;
            const c = color || config.colors.primary;
            return (
              <TouchableOpacity key={key} style={styles.menuRow} onPress={() => pick(() => handleSortChange(key))}>
                <FontAwesome6 name={icon} size={14} color={c} solid />
                <Text style={[styles.menuText, { color: menuText }, on && styles.menuTextOn]}>{sortLabels[key]}</Text>
                {on && <FontAwesome6 name="check" size={12} color={c} />}
              </TouchableOpacity>
            );
          })}
          <View style={[styles.menuSep, { backgroundColor: isDark ? '#334155' : '#e2e8f0' }]} />
          {availableTags.map(({ label, value }) => {
            const cfg = TAG_CONFIG[value] || { icon: 'tag', color: config.colors.primary };
            const on = selectedTag === value;
            return (
              <TouchableOpacity key={value} style={styles.menuRow} onPress={() => pick(() => handleSelectTag(value))}>
                <FontAwesome6 name={cfg.icon} size={13} color={cfg.color} solid />
                <Text style={[styles.menuText, { color: menuText }, on && styles.menuTextOn]}>{label}</Text>
                {on && <FontAwesome6 name="check" size={12} color={cfg.color} />}
              </TouchableOpacity>
            );
          })}
        </View>
      </TouchableOpacity>
    </Modal>
  );
};

const styles = StyleSheet.create({
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 6, marginRight: 10 },
  sortBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6, maxWidth: 150 },
  sortBtnText: { fontSize: 12, fontWeight: '800', flexShrink: 1 },
  roundBtn: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.25)', alignItems: 'flex-end', paddingTop: 90, paddingRight: 12 },
  menu: { minWidth: 210, borderRadius: 14, paddingVertical: 6, elevation: 6, shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 10, shadowOffset: { width: 0, height: 4 } },
  menuRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 11 },
  menuText: { flex: 1, fontSize: 15, fontWeight: '500' },
  menuTextOn: { fontWeight: '800' },
  menuSep: { height: StyleSheet.hairlineWidth, marginVertical: 4, marginHorizontal: 12 },
});

export default PostsHeader;
