import React, { useState, useCallback, memo, useEffect, useMemo } from 'react';
import {
  View, Text, Image, StyleSheet, TouchableOpacity, Alert, Animated,
} from 'react-native';
import Icon from 'react-native-vector-icons/FontAwesome';
import FontAwesome6 from 'react-native-vector-icons/FontAwesome6';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useNavigation } from '@react-navigation/native';
import CommentModal from './CommentsModal';
import config from '../../Helper/Environment';
import { useGlobalState } from '../../GlobelStats';
import { Menu, MenuOption, MenuOptions, MenuTrigger } from 'react-native-popup-menu';
import { showMessage } from 'react-native-flash-message';
import ReportModal from './ReportModal';
import UserBadgeRail from '../../Helper/UserBadgeRail';
import dayjs from 'dayjs';
import { get, getDatabase, ref, set } from '@react-native-firebase/database';
import ProfileBottomDrawer from '../../ChatScreen/GroupChat/BottomDrawer';
import { useTranslation } from 'react-i18next';
import TranslatableText from '../../ChatScreen/translation/TranslatableText';
import FramedAvatar from '../../ChatScreen/GroupChat/FramedAvatar';
import { getCachedProfile } from '../../Helper/profileCache';
import { canSaveToGallery, saveImagesToGallery } from '../../Helper/saveImageToGallery';
import { showErrorMessage, showSuccessMessage } from '../../Helper/MessageHelper';
import { trackGrowthEvent } from '../../Helper/growthAnalytics';

const REACTION_EMOJIS = ['❤️', '🔥', '😍', '💀', '🎯'];

const TAG_CONFIG = {
  'scam alert': { color: '#FF3B30', icon: 'shield-halved' },
  'looking for trade': { color: '#10B981', icon: 'handshake' },
  'discussion': { color: '#3B82F6', icon: 'comments' },
  'real or fake': { color: '#8B5CF6', icon: 'magnifying-glass' },
  'need help': { color: '#F59E0B', icon: 'circle-question' },
  'misc': { color: '#6B7280', icon: 'ellipsis' },
  'misc.': { color: '#6B7280', icon: 'ellipsis' },
};

const PostCard = ({ item, userId, onReaction, localState, appdatabase, onDelete, onDeleteAll, openCommentsKey }) => {
  const navigation = useNavigation();

  const mergedReactions = useMemo(() => {
    const map = {};
    if (item.likes) {
      Object.keys(item.likes).forEach(uid => {
        if (!item.reactions?.[uid]) map[uid] = '❤️';
      });
    }
    if (item.reactions) {
      Object.entries(item.reactions).forEach(([uid, emoji]) => {
        map[uid] = emoji;
      });
    }
    return map;
  }, [item.likes, item.reactions]);

  const myReaction = mergedReactions[userId] || null;
  const totalReactions = Object.keys(mergedReactions).length;

  const reactionCounts = useMemo(() => {
    const counts = {};
    Object.values(mergedReactions).forEach(emoji => {
      counts[emoji] = (counts[emoji] || 0) + 1;
    });
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3);
  }, [mergedReactions]);

  const [showComments, setShowComments] = useState(false);
  // A comment push tapped (DesignMainScreen): open the comments once per tap.
  useEffect(() => {
    if (openCommentsKey) setShowComments(true);
  }, [openCommentsKey]);
  const [showReportModal, setShowReportModal] = useState(false);
  const [isDrawerVisible, setIsDrawerVisible] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [heartScale] = useState(new Animated.Value(1));
  const { t } = useTranslation();
  const [bannedUsers, setBannedUsers] = useState([]);

  useEffect(() => {
    setBannedUsers(localState.bannedUsers);
  }, [localState.bannedUsers]);

  const { theme, isAdmin, user } = useGlobalState();
  const isDark = theme === 'dark';

  const getTagConfig = (tag) => TAG_CONFIG[tag.toLowerCase()] || { color: config.colors.primary, icon: 'tag' };
  const getTranslatedTag = (tag) => {
    const tagKey = tag.toLowerCase().replace(/\s+/g, '_').replace(/\.+/g, '');
    return t(`feed.tags.${tagKey}`, { defaultValue: tag });
  };


  const closeProfileDrawer = () => setIsDrawerVisible(false);

  const openProfileDrawer = async () => {
    if (!userId) {
      showMessage({ message: t('feed.signin_message'), type: 'warning' });
      return;
    }
    setIsDrawerVisible(true);
  };

  // Memoized: a fresh object each render re-ran the profile drawer's fetch.
  const selectedUser = useMemo(() => ({
    senderId: item.userId,
    sender: item.displayName,
    avatar: item.avatar,
    flage: item.flage ? item.flage : null,
    robloxUsername: item?.robloxUsername || null,
    robloxUsernameVerified: item?.robloxUsernameVerified || false,
  }), [item.userId, item.displayName, item.avatar, item.flage, item?.robloxUsername, item?.robloxUsernameVerified]);

  const handleChatNavigation = useCallback(() => {
    if (!userId) {
      showMessage({ message: t('feed.signin_message'), type: 'warning' });
      return;
    }
    navigation.navigate('PrivateChatDesign', { selectedUser, item });
  }, [userId, item, navigation]);

  const handleEmojiTap = useCallback((emoji) => {
    setShowEmojiPicker(false);
    // Animate the reaction
    Animated.sequence([
      Animated.spring(heartScale, { toValue: 1.4, useNativeDriver: true, speed: 40 }),
      Animated.spring(heartScale, { toValue: 1.0, useNativeDriver: true, speed: 40 }),
    ]).start();
    trackGrowthEvent('feed_action', { action: 'react' }); // analytics 2026-11-27
    onReaction(item, emoji);
  }, [item, onReaction]);

  const handleQuickReact = useCallback(() => {
    Animated.sequence([
      Animated.spring(heartScale, { toValue: 1.35, useNativeDriver: true, speed: 40 }),
      Animated.spring(heartScale, { toValue: 1.0, useNativeDriver: true, speed: 40 }),
    ]).start();
    trackGrowthEvent('feed_action', { action: myReaction ? 'unreact' : 'react' }); // analytics 2026-11-27
    if (myReaction) {
      onReaction(item, myReaction);
    } else {
      onReaction(item, '❤️');
    }
  }, [myReaction, item, onReaction]);

  const s = useMemo(() => getStyles(isDark), [isDark]);
  // Tag pills, drawn inline at the start of the text (cleaner feed 2026-11-27).
  const tagPills = (item.selectedTags || []).map((tag, idx) => {
    const cfg = getTagConfig(tag);
    return (
      <View key={idx} style={[s.overlayPill, s.inlinePill, { backgroundColor: cfg.color }]}>
        <FontAwesome6 name={cfg.icon} size={9} color="#fff" solid />
        <Text style={s.overlayPillText}>{getTranslatedTag(tag)}</Text>
      </View>
    );
  });
  const formattedTime = item.createdAt
    ? dayjs(item.createdAt.toDate()).fromNow()
    : t('chat.anonymous');

  const hasNoImages = !Array.isArray(item.imageUrl) || item.imageUrl.length === 0;

  const [savingImages, setSavingImages] = useState(false);
  const handleSaveImages = useCallback(async () => {
    if (hasNoImages || savingImages) return;
    setSavingImages(true);
    try {
      if (!(await canSaveToGallery())) {
        showErrorMessage(t('feed.save_permission'));
        return;
      }
      const saved = await saveImagesToGallery(item.imageUrl);
      if (saved > 0) {
        trackGrowthEvent('feed_image_save', { source: 'post_menu', count: saved });
        showSuccessMessage(t(saved > 1 && saved === item.imageUrl.length ? 'feed.images_saved' : 'feed.image_saved'));
      } else {
        showErrorMessage(t('feed.save_failed'));
      }
    } finally {
      setSavingImages(false);
    }
  }, [hasNoImages, savingImages, item.imageUrl, t]);

  return (
    <View style={s.card}>
      {/* ── Header ── */}
      <View style={s.header}>
        <TouchableOpacity onPress={openProfileDrawer} activeOpacity={0.8}>
          <View style={s.avatarWrapper}>
            <FramedAvatar
              avatarUri={item.avatar}
              frame={item.profileFrame || null}
              isDarkMode={isDark}
              avatarSize={40}
            />
          </View>
        </TouchableOpacity>

        <TouchableOpacity style={{ marginLeft: 10, flex: 1 }} onPress={openProfileDrawer} activeOpacity={0.8}>
          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'nowrap', gap: 3 }}>
            <Text style={[s.name, { flexShrink: 1, minWidth: 0 }]} numberOfLines={1}>{item.displayName}</Text>
            {(() => {
              const p = getCachedProfile(item.userId) || {};
              return (
                <UserBadgeRail
                  user={{
                    isAdmin: p.isAdmin ?? item.isAdmin, isModerator: p.isModerator ?? item.isModerator, isBabyMod: p.isBabyMod ?? item.isBabyMod,
                    isTrusted: p.isTrusted ?? item.isTrusted, isCMSR: p.isCMSR ?? item.isCMSR, isArtCMSR: p.isArtCMSR ?? item.isArtCMSR, isHelper: p.isHelper ?? item.isHelper,
                    isPro: item.isPro, robloxUsernameVerified: item.robloxUsernameVerified, squadCount: p.squadCount,
                    badgeStyles: p.badgeStyles, customBadges: p.customBadges,
                  }}
                  isDarkMode={isDark}
                  max={2}
                />
              );
            })()}
            {/* Time on the name line (cleaner feed 2026-11-27; was its own line). */}
            <Text style={[s.time, { marginLeft: 'auto', paddingLeft: 6, marginTop: 0 }]} numberOfLines={1}>{formattedTime}</Text>
          </View>
        </TouchableOpacity>

        {/* Kebab menu */}
        <Menu>
          <MenuTrigger>
            <View style={s.menuBtn}>
              <Icon name="ellipsis-v" size={14} color={isDark ? '#94a3b8' : '#64748b'} />
            </View>
          </MenuTrigger>
          <MenuOptions customStyles={{ optionsContainer: { borderRadius: 14, overflow: 'hidden', backgroundColor: isDark ? '#1e293b' : '#fff', shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 12, elevation: 8, minWidth: 160 } }}>
            {!hasNoImages && (
              <MenuOption onSelect={handleSaveImages} disabled={savingImages}>
                <View style={[s.menuItem, { borderBottomWidth: 1, borderBottomColor: isDark ? '#334155' : '#f1f5f9' }]}>
                  <FontAwesome6 name="download" size={12} color={config.colors.primary} solid />
                  <Text style={[s.menuItemText, { color: isDark ? '#e2e8f0' : '#0f172a' }]}>
                    {item.imageUrl.length > 1 ? t('feed.save_all_images') : t('feed.save_image')}
                  </Text>
                </View>
              </MenuOption>
            )}
            <MenuOption onSelect={() => setShowReportModal(true)}>
              <View style={s.menuItem}>
                <FontAwesome6 name="flag" size={12} color="#F59E0B" solid />
                <Text style={[s.menuItemText, { color: '#F59E0B' }]}>{t('feed.report_post')}</Text>
              </View>
            </MenuOption>
            {(userId === item.userId || isAdmin || user?.isModerator) && (
              <MenuOption onSelect={() => Alert.alert(t('feed.delete_post'), t('feed.delete_confirmation'), [
                { text: t('feed.cancel'), style: 'cancel' },
                { text: t('feed.delete'), onPress: () => onDelete(item.id), style: 'destructive' },
              ])}>
                <View style={[s.menuItem, { borderTopWidth: 1, borderTopColor: isDark ? '#334155' : '#f1f5f9' }]}>
                  <FontAwesome6 name="trash" size={12} color="#EF4444" solid />
                  <Text style={[s.menuItemText, { color: '#EF4444' }]}>{t('feed.delete')}</Text>
                </View>
              </MenuOption>
            )}
            {(isAdmin || user?.isModerator) && (
              <MenuOption onSelect={() => Alert.alert(t('feed.delete_post'), t('feed.delete_confirmation'), [
                { text: t('feed.cancel'), style: 'cancel' },
                { text: t('feed.delete'), onPress: () => onDeleteAll(item.userId), style: 'destructive' },
              ])}>
                <View style={[s.menuItem, { borderTopWidth: 1, borderTopColor: isDark ? '#334155' : '#f1f5f9' }]}>
                  <FontAwesome6 name="trash-can" size={12} color="#EF4444" solid />
                  <Text style={[s.menuItemText, { color: '#EF4444' }]}>{t('feed.delete_all')}</Text>
                </View>
              </MenuOption>
            )}
          </MenuOptions>
        </Menu>
      </View>

      {/* ── Text-only: tags row + desc ── */}
      {hasNoImages && (
        <View style={s.textOnlyWrapper}>
          {item.selectedTags?.length > 0 && !item?.desc && (
            <View style={s.textOnlyTagsRow}>{tagPills}</View>
          )}
          {!!item?.desc && (
            // Text on the left, tag(s) on the right beside the first line
            // (owner 2026-11-27: keep tags on the right, no line of their own).
            // The untapped 🌐 sits at the end of the text.
            <View style={s.textWithTags}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <TranslatableText source="posts"
                  text={item.desc}
                  isMine={!!user?.id && user.id === item.userId}
                  isDarkMode={isDark}
                  inlineGlobe
                  renderText={(str) => <Text style={s.desc}>{str}</Text>}
                />
              </View>
              {item.selectedTags?.length > 0 && <View style={s.sideTags}>{tagPills}</View>}
            </View>
          )}
        </View>
      )}

      {/* ── Image(s) with overlay tags ── */}
      {!hasNoImages && (
        <View style={s.imageWrapper}>
          {/* Tag overlay */}
          <View style={s.tagOverlay}>
            {item.selectedTags?.map((tag, idx) => {
              const cfg = getTagConfig(tag);
              return (
                <View key={idx} style={[s.overlayPill, { backgroundColor: cfg.color }]}>
                  <FontAwesome6 name={cfg.icon} size={9} color="#fff" solid />
                  <Text style={s.overlayPillText}>{getTranslatedTag(tag)}</Text>
                </View>
              );
            })}
          </View>

          <View style={s.imageContainer}>
            {item.imageUrl.length === 1 ? (
              <TouchableOpacity
                activeOpacity={0.95}
                onPress={() => navigation.navigate('ImageViewerScreen', { images: item.imageUrl, initialIndex: 0 })}
              >
                <Image resizeMethod="resize" source={{ uri: item.imageUrl[0] }} style={s.singleImage} />
              </TouchableOpacity>
            ) : (
              <View style={s.multiGrid}>
                {item.imageUrl.slice(0, 4).map((url, idx) => (
                  <TouchableOpacity
                    key={idx}
                    style={[
                      s.gridCell,
                      item.imageUrl.length === 3 && idx === 0 && s.gridCellWide,
                    ]}
                    activeOpacity={0.9}
                    onPress={() => navigation.navigate('ImageViewerScreen', { images: item.imageUrl, initialIndex: idx })}
                  >
                    <Image resizeMethod="resize" source={{ uri: url }} style={s.gridImage} />
                    {idx === 3 && item.imageUrl.length > 4 && (
                      <View style={s.moreOverlay}>
                        <Text style={s.moreText}>+{item.imageUrl.length - 4}</Text>
                      </View>
                    )}
                  </TouchableOpacity>
                ))}
              </View>
            )}
          </View>
          <ReportModal visible={showReportModal} onClose={() => setShowReportModal(false)} item={item} />
        </View>
      )}

      {/* ── Description below images ── */}
      {!hasNoImages && !!item?.desc && (
        <View style={{ paddingHorizontal: 14, paddingTop: 6, paddingBottom: 4 }}>
          <TranslatableText source="posts"
            text={item.desc}
            isMine={!!user?.id && user.id === item.userId}
            isDarkMode={isDark}
            inlineGlobe
            renderText={(str) => <Text style={s.desc}>{str}</Text>}
          />
        </View>
      )}

      {hasNoImages && (
        <ReportModal visible={showReportModal} onClose={() => setShowReportModal(false)} item={item} />
      )}

      {/* ── Action Bar ── */}
      <View style={s.actionBar}>
        {/* React button */}
        <Animated.View style={{ transform: [{ scale: heartScale }] }}>
          <TouchableOpacity
            style={[s.actionBtn, myReaction && s.actionBtnActive]}
            onPress={() => setShowEmojiPicker(v => !v)}
            activeOpacity={0.75}
          >
            <Text style={{ fontSize: 14 }}>{myReaction || '🤍'}</Text>
            {totalReactions > 0 && (
              <Text style={[s.actionBtnLabel, myReaction && { color: '#EF4444' }]}>{totalReactions}</Text>
            )}
            {/* Other players' reactions, inside the button (was a separate row, 2026-11-27). */}
            {reactionCounts.filter(([emoji]) => emoji !== myReaction).slice(0, 3).map(([emoji]) => (
              <Text key={emoji} style={{ fontSize: 11 }}>{emoji}</Text>
            ))}
          </TouchableOpacity>
        </Animated.View>

        {/* Comment button */}
        <TouchableOpacity style={s.actionBtn} onPress={() => setShowComments(true)} activeOpacity={0.75}>
          <Icon name="comment-o" size={14} color={isDark ? '#94a3b8' : '#64748b'} />
          <Text style={s.actionBtnLabel}>
            {item.commentCount ? t('feed.comment_count', { count: item.commentCount }) : t('feed.no_comments')}
          </Text>
        </TouchableOpacity>

        <View style={{ flex: 1 }} />

        {/* Chat / DM button */}
        <TouchableOpacity style={s.chatBtn} onPress={handleChatNavigation} activeOpacity={0.8}>
          <Icon name="paper-plane" size={11} color="#fff" />
          <Text style={s.chatBtnLabel}>{t('feed.chat')}</Text>
        </TouchableOpacity>
      </View>

      {/* ── Emoji Picker ── */}
      {showEmojiPicker && (
        <View style={s.emojiPicker}>
          {REACTION_EMOJIS.map((emoji) => (
            <TouchableOpacity
              key={emoji}
              style={[s.emojiBtn, myReaction === emoji && s.emojiBtnActive]}
              onPress={() => handleEmojiTap(emoji)}
              activeOpacity={0.8}
            >
              <Text style={{ fontSize: 22 }}>{emoji}</Text>
            </TouchableOpacity>
          ))}
        </View>
      )}

      <CommentModal
        visible={showComments}
        onClose={() => setShowComments(false)}
        postId={item.id}
        appdatabase={appdatabase}
      />

      <ProfileBottomDrawer
        isVisible={isDrawerVisible}
        toggleModal={closeProfileDrawer}
        startChat={handleChatNavigation}
        selectedUser={selectedUser}
        isOnline={false}
        bannedUsers={bannedUsers}
      />
    </View>
  );
};

const getStyles = (isDark) =>
  StyleSheet.create({
    card: {
      marginHorizontal: 12,
      marginVertical: 6,
      borderRadius: 20,
      backgroundColor: isDark ? '#1a2540' : '#ffffff',
      borderWidth: 1,
      borderColor: isDark ? '#243050' : '#f0f4ff',
      shadowColor: isDark ? '#000' : '#1a1a2e',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: isDark ? 0.35 : 0.07,
      shadowRadius: 12,
      elevation: isDark ? 6 : 3,
      overflow: 'hidden',
    },

    /* Header */
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 14,
      paddingTop: 14,
      paddingBottom: 10,
    },
    avatarWrapper: {
      shadowColor: config.colors.primary,
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.3,
      shadowRadius: 6,
    },
    avatar: {
      width: 42,
      height: 42,
      borderRadius: 21,
      borderWidth: 2.5,
      borderColor: config.colors.primary,
    },
    badge: {
      width: 11,
      height: 11,
    },
    roleBadge_admin: {
      flexDirection: 'row', alignItems: 'center', backgroundColor: '#EF4444',
      paddingHorizontal: 4, paddingVertical: 1, borderRadius: 5, gap: 2,
    },
    roleBadge_mod: {
      flexDirection: 'row', alignItems: 'center', backgroundColor: '#8B5CF6',
      paddingHorizontal: 4, paddingVertical: 1, borderRadius: 5, gap: 2,
    },
    roleBadge_jmd: {
      flexDirection: 'row', alignItems: 'center', backgroundColor: '#F59E0B',
      paddingHorizontal: 4, paddingVertical: 1, borderRadius: 5, gap: 2,
    },
    roleBadge_trusted: {
      flexDirection: 'row', alignItems: 'center', backgroundColor: '#10B981',
      paddingHorizontal: 4, paddingVertical: 1, borderRadius: 5, gap: 2,
    },
    roleBadge_cmsr: {
      flexDirection: 'row', alignItems: 'center', backgroundColor: '#F97316',
      paddingHorizontal: 4, paddingVertical: 1, borderRadius: 5, gap: 2,
    },
    roleBadgeText: {
      color: '#fff', fontSize: 10, fontWeight: '700', // was 7 (Apple audit #9)
      textTransform: 'uppercase', letterSpacing: 0.3,
    },
    name: {
      fontWeight: '800',
      fontSize: 14,
      color: isDark ? '#e2e8f0' : '#0f172a',
      letterSpacing: 0.1,
    },
    time: {
      fontSize: 11,
      color: isDark ? '#475569' : '#94a3b8',
      marginTop: 2,
    },
    menuBtn: {
      width: 30,
      height: 30,
      borderRadius: 15,
      backgroundColor: isDark ? '#243050' : '#f8fafc',
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: isDark ? '#334155' : '#e2e8f0',
    },
    menuItem: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingVertical: 12,
      paddingHorizontal: 14,
    },
    menuItemText: {
      fontSize: 13,
      fontWeight: '600',
    },

    /* Tags (text-only posts) */
    tagsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
      paddingHorizontal: 14,
      paddingBottom: 8,
    },
    tagPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 999,
      borderWidth: 1,
    },
    tagPillText: {
      fontSize: 11,
      fontWeight: '700',
      textTransform: 'capitalize',
    },

    /* Description */
    desc: {
      fontSize: 14,
      color: isDark ? '#cbd5e1' : '#374151',
      lineHeight: 21,
    },

    /* Images */
    textOnlyWrapper: {
      minHeight: 44,
      paddingHorizontal: 14,
      paddingBottom: 10,
    },
    inlinePill: { marginLeft: 6 },
    textWithTags: { flexDirection: 'row', alignItems: 'flex-start' },
    sideTags: { alignItems: 'flex-end', gap: 4, paddingTop: 2 },
    textOnlyTagsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'flex-end',
      gap: 4,
      marginBottom: 6,
    },
    imageWrapper: {
      marginHorizontal: 14,
      marginBottom: 8,
      borderRadius: 16,
      overflow: 'hidden',
    },
    tagOverlay: {
      position: 'absolute',
      top: 8,
      right: 8,
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 4,
      zIndex: 10,
    },
    overlayPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 999,
    },
    overlayPillText: {
      fontSize: 10,
      color: '#fff',
      fontWeight: '800',
    },
    imageContainer: {
      borderRadius: 16,
      overflow: 'hidden',
    },
    singleImage: {
      width: '100%',
      height: 230,
      resizeMode: 'cover',
    },
    multiGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 3,
    },
    gridCell: {
      width: '49.3%',
      height: 140,
      borderRadius: 10,
      overflow: 'hidden',
    },
    gridCellWide: {
      width: '100%',
      height: 180,
    },
    gridImage: {
      width: '100%',
      height: '100%',
      resizeMode: 'cover',
    },
    moreOverlay: {
      ...StyleSheet.absoluteFill,
      backgroundColor: 'rgba(0,0,0,0.55)',
      justifyContent: 'center',
      alignItems: 'center',
    },
    moreText: {
      color: '#fff',
      fontSize: 22,
      fontWeight: '800',
    },

    /* Reaction summary */
    reactionSummary: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 14,
      paddingBottom: 6,
      flexWrap: 'wrap',
    },
    reactionChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 999,
      backgroundColor: isDark ? '#1e293b' : '#f1f5f9',
      borderWidth: 1,
      borderColor: isDark ? '#334155' : '#e2e8f0',
    },
    reactionChipActive: {
      backgroundColor: isDark ? '#1e3a5f' : '#eff6ff',
      borderColor: isDark ? '#3b82f6' : '#bfdbfe',
    },
    reactionChipCount: {
      fontSize: 10,
      fontWeight: '700',
      color: isDark ? '#94a3b8' : '#64748b',
    },
    totalReactionsText: {
      fontSize: 10,
      color: isDark ? '#475569' : '#94a3b8',
      marginLeft: 2,
    },

    /* Action bar */
    actionBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 14,
      paddingBottom: 12,
      paddingTop: 6,
      borderTopWidth: 1,
      borderTopColor: isDark ? '#243050' : '#f1f5f9',
    },
    actionBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: isDark ? '#0f172a' : '#f8fafc',
      borderWidth: 1,
      borderColor: isDark ? '#334155' : '#e2e8f0',
    },
    actionBtnActive: {
      backgroundColor: isDark ? '#1e293b' : '#fff1f2',
      borderColor: '#EF4444',
    },
    actionBtnLabel: {
      fontSize: 11,
      fontWeight: '600',
      color: isDark ? '#94a3b8' : '#64748b',
    },
    chatBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 13,
      paddingVertical: 7,
      borderRadius: 999,
      backgroundColor: config.colors.primary,
      shadowColor: config.colors.primary,
      shadowOffset: { width: 0, height: 3 },
      shadowOpacity: 0.35,
      shadowRadius: 6,
      elevation: 4,
    },
    chatBtnLabel: {
      color: '#ffffff',
      fontWeight: '800',
      fontSize: 11,
    },

    /* Emoji picker */
    emojiPicker: {
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      gap: 6,
      paddingVertical: 10,
      marginHorizontal: 14,
      marginBottom: 10,
      backgroundColor: isDark ? '#0f172a' : '#f8fafc',
      borderRadius: 20,
      borderWidth: 1,
      borderColor: isDark ? '#334155' : '#e2e8f0',
    },
    emojiBtn: {
      width: 42,
      height: 42,
      borderRadius: 21,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: isDark ? '#1e293b' : '#ffffff',
      borderWidth: 1,
      borderColor: isDark ? '#334155' : '#e2e8f0',
    },
    emojiBtnActive: {
      backgroundColor: isDark ? '#1e3a5f' : '#eff6ff',
      borderWidth: 2,
      borderColor: config.colors.primary,
    },
  });

// ✅ PERF FIX #11: More complete memo comparison.
// Added item.commentCount (re-render on new comments), item.imageUrl,
// and callback refs to ensure PostCard updates when it should and skips when it shouldn't.
export default memo(PostCard, (prevProps, nextProps) => {
  return (
    prevProps.item.id === nextProps.item.id &&
    prevProps.item.likes === nextProps.item.likes &&
    prevProps.item.reactions === nextProps.item.reactions &&
    prevProps.item.commentCount === nextProps.item.commentCount &&
    prevProps.item.imageUrl === nextProps.item.imageUrl &&
    prevProps.userId === nextProps.userId &&
    prevProps.localState?.isPro === nextProps.localState?.isPro &&
    prevProps.appdatabase === nextProps.appdatabase &&
    prevProps.onReaction === nextProps.onReaction &&
    prevProps.onDelete === nextProps.onDelete &&
    prevProps.onDeleteAll === nextProps.onDeleteAll &&
    prevProps.openCommentsKey === nextProps.openCommentsKey
  );
});
