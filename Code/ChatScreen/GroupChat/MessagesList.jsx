import React, { useCallback, useMemo, useState, useEffect, useRef } from 'react';
import { getSafeTextColor, RainbowText, isMultiColorText, getMultiColorPalette } from '../../Helper/contrastHelper';
import {
  FlatList,
  View,
  Text,
  TouchableOpacity,
  RefreshControl,
  Image,
  Alert,
  Keyboard,
  StyleSheet,
  Animated,
} from 'react-native';
import { getStyles } from './../Style';
import { bannerAware, FLOATING_BUTTON_ICON_SIZE, aboveChatInputAndBanner } from '../../Helper/floatingButtonLayout';
import { useBannerHeight } from '../../Ads/bannerHeight';
import { Menu, MenuOptions, MenuOption, MenuTrigger } from 'react-native-popup-menu';
import ReportPopup from './../ReportPopUp';
import { parseMessageText, capMessageText } from '../ChatHelper';
import { useHaptic } from '../../Helper/HepticFeedBack';
import Icon from 'react-native-vector-icons/Ionicons';
import config from '../../Helper/Environment';
import UserBadgeRail from '../../Helper/UserBadgeRail';
import { useTranslation } from 'react-i18next';
import { useGlobalState } from '../../GlobelStats';
import { getThemeColors } from '../../Helper/themeColors';
import Clipboard from '@react-native-clipboard/clipboard';
import { showSuccessMessage } from '../../Helper/MessageHelper';
import axios from 'axios';
import { useLocalState } from '../../LocalGlobelStats';
import { getDeviceLanguage } from '../../../i18n';
import { FRUIT_KEYWORDS } from '../../Helper/filter';
import TranslatableText from '../translation/TranslatableText';
import MessageActionDrawer from './MessageActionDrawer';
import { loadReactionsFor } from '../../Supabase/chatBackend';
import { resolveProfile, seedFromMessage, warmProfileCache, getCachedProfile } from '../../Helper/profileCache';

import FramedAvatar from './FramedAvatar';
import { sourceStatement, sourceOfItems } from '../../Helper/valueSources';
import { BirthdayCake } from '../../Birthdays/BirthdayBits';

// Above this many items a message switches to the compact two-column grid.
const COMPACT_FRUITS_THRESHOLD = 9;
// Messages with this many pets or more show a picture strip + total first;
// tapping it opens the full list (cleaner chat, 2026-11-27).
const PET_STRIP_MIN = 3;
const PET_STRIP_SHOW = 6;

// Fresh reactions for one message, for the staff "who reacted" list (public
// chat reactions are not live). Module-level so the drawer prop stays stable.
const loadMessageReactions = async (messageId) =>
  (await loadReactionsFor([messageId]))[messageId] || {};



const MessagesList = ({
  messages,
  isAtBottom, setIsAtBottom,
  handleLoadMore,
  user,
  isDarkMode,
  onPinMessage,
  onDeleteMessage,
  onReply,
  // isAdmin,
  refreshing,
  flatListRef,
  onRefresh,
  banUser,
  makeadmin,
  removeAdmin,
  unbanUser,
  onUnpinMessage,
  // isOwner,
  toggleDrawer,
  setMessages,
  onDeleteAllMessage,
  handlePinMessage,
  onReaction, // Callback to react to a message
  supabaseRoomId, // set when messages live in Supabase (public chat)
  pendingCount = 0,

}) => {
  // Floating buttons clear the real banner height (Ads/bannerHeight.js).
  const bannerHeight = useBannerHeight();
  const c = getThemeColors(isDarkMode);
  // ✅ Memoize styles
  const styles = useMemo(() => getStyles(isDarkMode), [isDarkMode]);

  const [selectedMessage, setSelectedMessage] = useState(null);
  const [showReportPopup, setShowReportPopup] = useState(false);
  const [highlightedMessageId, setHighlightedMessageId] = useState(null);
  // Message ids whose pet strip was tapped open to the full list.
  const [expandedPets, setExpandedPets] = useState(() => new Set());
  const togglePets = useCallback((id) => {
    setExpandedPets((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);
  const [actionDrawerVisible, setActionDrawerVisible] = useState(false);
  // frameBorderColorIndex removed — was causing unnecessary FlatList re-renders
  const { triggerHapticFeedback } = useHaptic();
  const scrollButtonOpacity = useMemo(() => new Animated.Value(0), []);

  // Dedup-by-id before render. Realtime INSERT can race with pagination
  // backfill (same row arrives via both paths), and the Supabase channel
  // can replay its buffer on resubscribe — both produce the duplicate-key
  // FlatList crash. Same guard PrivateMessageList and GroupMessageList
  // already have.
  const dedupedMessages = useMemo(() => {
    if (!Array.isArray(messages)) return [];
    const seen = new Set();
    const out = [];
    for (const m of messages) {
      const id = m?.id != null ? String(m.id) : null;
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      out.push(m);
    }
    return out;
  }, [messages]);

  // ✅ PERF: Store messages in a ref so renderMessage doesn't depend on the array
  const messagesRef = useRef(dedupedMessages);
  messagesRef.current = dedupedMessages;

  // Warm the profile cache for the UNIQUE senders in view so avatar frames
  // render in the main public chat. Messages here are slim (Supabase room —
  // no frame in the payload), so resolveProfile has nothing to show unless
  // the cache is populated — that's why frames weren't appearing. Unique
  // senders + uncached-only + 30-min TTL keep it cheap; bump the version so
  // the memoised rows re-render via extraData once it lands.
  const [profileCacheVersion, setProfileCacheVersion] = useState(0);
  useEffect(() => {
    if (!appdatabase) return;
    const senders = [...new Set(dedupedMessages.map(m => m?.senderId).filter(Boolean))]
      .filter(id => id !== user?.id && !getCachedProfile(id));
    if (senders.length === 0) return;
    let cancelled = false;
    warmProfileCache(appdatabase, senders)
      .then(() => { if (!cancelled) setProfileCacheVersion(v => v + 1); })
      .catch(() => { });
    return () => { cancelled = true; };
  }, [dedupedMessages, appdatabase, user?.id]);

  const { t } = useTranslation();
  const { isAdmin, api, freeTranslation, appdatabase } = useGlobalState();
  const isAdminOrMod = isAdmin || !!user?.isModerator;
  const { localState } = useLocalState();
  const deviceLanguage = useMemo(() => getDeviceLanguage(), []);

  // ✅ Memoize handleCopy
  const handleCopy = useCallback((message) => {
    if (!message || !message.text) return;
    Clipboard.setString(message.text);
    triggerHapticFeedback('impactLight');
    showSuccessMessage(t('chat.success'), t('chat.message_copied'));
  }, [triggerHapticFeedback, t]);
  // useEffect(() => {
  //   if (!messages || messages.length === 0) return;
  //   if (!isAtBottom) return; // only when user is at bottom

  //   const newest = messages[0]; // because FlatList is inverted
  //   if (!newest?.id) return;

  //   setHighlightedMessageId(newest.id);

  //   const timer = setTimeout(() => {
  //     setHighlightedMessageId((current) =>
  //       current === newest.id ? null : current,
  //     );
  //   }, 1500);

  //   return () => clearTimeout(timer);
  // }, [messages, isAtBottom]);



  const scrollToMessageTimerRef = useRef(null);
  const scrollToMessage = useCallback(
    (targetId) => {
      if (!flatListRef?.current || !targetId) return;

      const index = messagesRef.current.findIndex((m) => m.id === targetId);
      if (index === -1) return;

      try {
        flatListRef.current.scrollToIndex({
          index,
          animated: true,
          viewPosition: 0.5,
        });

        // highlight only the scrolled-to message
        setHighlightedMessageId(targetId);

        if (scrollToMessageTimerRef.current) clearTimeout(scrollToMessageTimerRef.current);
        scrollToMessageTimerRef.current = setTimeout(() => {
          setHighlightedMessageId((current) =>
            current === targetId ? null : current,
          );
        }, 1500);
      } catch (e) {
        console.log('scrollToIndex error:', e);
      }
    },
    [flatListRef],
  );

  // Cleanup timer on unmount
  useEffect(() => {
    return () => {
      if (scrollToMessageTimerRef.current) clearTimeout(scrollToMessageTimerRef.current);
    };
  }, []);

  // ✅ Scroll to bottom handler
  const handleScrollToBottom = useCallback(() => {
    if (!flatListRef?.current) return;

    triggerHapticFeedback('impactLight');

    try {
      // Since FlatList is inverted, index 0 is the bottom (newest message)
      flatListRef.current.scrollToIndex({
        index: 0,
        animated: true,
        viewPosition: 0,
      });
      setIsAtBottom(true);
    } catch (error) {
      // Fallback: scroll to offset 0
      flatListRef.current.scrollToOffset({ offset: 0, animated: true });
      setIsAtBottom(true);
    }
  }, [flatListRef, triggerHapticFeedback, setIsAtBottom]);

  // ✅ Animate scroll button visibility
  useEffect(() => {
    Animated.timing(scrollButtonOpacity, {
      toValue: isAtBottom ? 0 : 1,
      duration: 200,
      useNativeDriver: true,
    }).start();
  }, [isAtBottom, scrollButtonOpacity]);





  const fruitColors = useMemo(
    () => ({
      wrapperBg: isDarkMode ? '#0f172a55' : '#e5e7eb55',
      name: isDarkMode ? '#f9fafb' : '#111827',
      value: c.textSecondary,
      divider: isDarkMode ? '#ffffff22' : '#00000011',
      totalLabel: c.textSecondary,
      totalValue: isDarkMode ? '#f97373' : '#b91c1c',
    }),
    [isDarkMode],
  );

  // ✅ Memoize handleLongPress
  const handleLongPress = useCallback((item) => {
    if (!user?.id || !item) return;
    triggerHapticFeedback('impactMedium');
    setSelectedMessage(item);
    setActionDrawerVisible(true);
  }, [user?.id, triggerHapticFeedback]);

  // ✅ Memoize handleReport
  const handleReport = useCallback((message) => {
    if (!message) return;
    triggerHapticFeedback('impactLight');
    setSelectedMessage(message);
    setShowReportPopup(true);
  }, [triggerHapticFeedback]);

  // ✅ Memoize handleReportSuccess
  const handleReportSuccess = useCallback((reportedMessageId) => {
    if (!reportedMessageId) return;
    triggerHapticFeedback('impactLight');
    if (setMessages && typeof setMessages === 'function') {
      setMessages(prevMessages => {
        if (!Array.isArray(prevMessages)) return prevMessages;
        return prevMessages.map(msg =>
          msg?.id === reportedMessageId
            ? { ...msg, isReportedByUser: true }
            : msg
        );
      });
    }
  }, [triggerHapticFeedback, setMessages]);

  // ✅ Memoize handleProfileClick
  const handleProfileClick = useCallback((item) => {
    if (!item || !user?.id) return;
    if (toggleDrawer && typeof toggleDrawer === 'function') {
      toggleDrawer(item);
      triggerHapticFeedback('impactLight');
    }
  }, [user?.id, toggleDrawer, triggerHapticFeedback]);
  // ✅ Move getReplyPreview outside and memoize
  const getReplyPreview = useCallback((replyTo) => {
    if (!replyTo || typeof replyTo !== 'object') return t('chat.deleted_message_placeholder');

    if (replyTo.text && typeof replyTo.text === 'string' && replyTo.text.trim().length > 0) {
      return capMessageText(replyTo.text);
    }

    if (replyTo.gif) {
      return t('chat.emoji_placeholder');
    }

    if (replyTo.hasFruits || (Array.isArray(replyTo.fruits) && replyTo.fruits.length > 0)) {
      const count = replyTo.fruitsCount || (Array.isArray(replyTo.fruits) ? replyTo.fruits.length : 0);
      return count > 0
        ? t('chat.reply_preview_items', { count })
        : t('chat.reply_preview_items_none');
    }

    return t('chat.deleted_message_placeholder');
  }, [t]);

  // Date header label: Today / Yesterday / a localised date. The comparison
  // below still uses toDateString() (a stable key); only the display changes —
  // toDateString() itself always renders in English ("Tue Sep 29 2026").
  const getDateLabel = useCallback((timestamp) => {
    if (!timestamp) return '';
    const msgDate = new Date(timestamp);
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    if (msgDate.toDateString() === today.toDateString()) return t('chat.today');
    if (msgDate.toDateString() === yesterday.toDateString()) return t('chat.yesterday');
    return msgDate.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }, [t]);

  const renderMessage = useCallback(({ item, index }) => {
    // ✅ Safety checks
    if (!item || typeof item !== 'object') return null;

    const previousMessage = messagesRef.current[index + 1];
    const currentDate = item.timestamp ? new Date(item.timestamp).toDateString() : null;
    const previousDate = previousMessage?.timestamp
      ? new Date(previousMessage.timestamp).toDateString()
      : null;
    const shouldShowDateHeader = currentDate !== previousDate;

    const fruits = Array.isArray(item.fruits) ? item.fruits : [];
    const hasFruits = fruits.length > 0;
    // Past 9 items the single-column list grows taller than the screen, so
    // switch to two columns — 18 items then occupy the same 9 rows.
    const isCompactFruits = fruits.length > COMPACT_FRUITS_THRESHOLD;
    const totalFruitValue = hasFruits
      ? fruits.reduce((sum, f) => sum + (Number(f?.value) || 0), 0)
      : 0;

    // ✅ PHASE 0A: Resolve profile from message → cache → defaults
    // Old messages have avatar/sender/isPro embedded → used first
    // New slim messages miss these → cache fills in
    // If cache misses too → sensible defaults (no crash)
    const profile = resolveProfile(item);
    seedFromMessage(item); // Free cache population from old-format messages

    return (
      <View>
        {/* Display the date header if it's a new day */}
        {shouldShowDateHeader && currentDate && (
          <View>
            <Text style={styles.dateSeparator}>{getDateLabel(item.timestamp)}</Text>
          </View>
        )}

        {/* Render the message */}
        {!item.isReportedByUser && (
          <View
            style={{
              flexDirection: 'row',
              alignSelf: item.senderId === user?.id ? 'flex-end' : 'flex-start',
              alignItems: 'flex-start',
              maxWidth: hasFruits ? '96%' : '82%',
              width: hasFruits ? '96%' : undefined,
              marginBottom: 6,
              marginHorizontal: 8,
              ...(item.id === highlightedMessageId ? { borderWidth: 2, borderColor: '#F59E0B', borderRadius: 18 } : {}),
            }}
          >
            {/* Avatar — left side for others */}
            {item.senderId !== user?.id && (
              <TouchableOpacity onPress={() => handleProfileClick(item)} style={{ marginRight: 6, marginBottom: 2 }}>
                <FramedAvatar
                  avatarUri={profile.avatar || 'https://bloxfruitscalc.com/wp-content/uploads/2025/display-pic.png'}
                  frame={profile.profileFrame}
                  isDarkMode={isDarkMode}
                  avatarSize={28}
                  forceDetail
                />
              </TouchableOpacity>
            )}

            <View style={[styles.messageTextBox, messageLayoutStyles.content, hasFruits && messageLayoutStyles.withItems]}>
              {/* Render reply context if present */}
              {item.replyTo && (
                <TouchableOpacity
                  style={styles.replyContainer}
                  activeOpacity={0.7}
                  onPress={() => scrollToMessage(item.replyTo.id)}
                >
                  <Text style={styles.replyText} numberOfLines={2}>
                    {t('chat.replying_to')} {'\n'}
                    {getReplyPreview(item.replyTo)}
                  </Text>
                </TouchableOpacity>
              )}


              {/* Render main message */}

              <TouchableOpacity
                activeOpacity={1}
                onLongPress={() => handleLongPress(item)}
              >

                <View style={[item.senderId === user?.id ? styles.myMessageText : styles.otherMessageText, isAdminOrMod && item.strikeCount === 1
                  ? { backgroundColor: 'pink' }
                  : isAdminOrMod && item.strikeCount >= 2
                    ? { backgroundColor: 'red' }
                    : profile.chatBubbleBg
                      ? { backgroundColor: isDarkMode ? profile.chatBubbleBg.darkColor : profile.chatBubbleBg.color }
                      : null,]}>
                  <View style={[styles.nameRow, messageLayoutStyles.nameRow]}>
                    <TouchableOpacity onPress={() => handleProfileClick(item)} activeOpacity={0.7} style={messageLayoutStyles.name}>
                      <Text style={styles.userNameText}>{profile.displayName}</Text>
                    </TouchableOpacity>
                    <BirthdayCake uid={item.senderId} />

                    <UserBadgeRail
                      user={{
                        isAdmin: item.isAdmin, isModerator: item.isModerator, isBabyMod: item.isBabyMod,
                        isTrusted: profile.isTrusted, isCMSR: profile.isCMSR, isArtCMSR: profile.isArtCMSR, isHelper: profile.isHelper,
                        isPro: profile.isPro, robloxUsernameVerified: profile.robloxUsernameVerified,
                        squadCount: profile.squadCount,
                        badgeStyles: profile.badgeStyles, customBadges: profile.customBadges,
                      }}
                      isDarkMode={isDarkMode}
                      max={2}
                    />

                    {isAdmin && item.OS && (
                      <View style={styles.platformBadge}>
                        <Icon
                          name={item.OS === 'ios' ? 'logo-apple' : 'logo-android'}
                          size={12}
                          color={item.OS === 'ios' ? '#007AFF' : '#34C759'}
                        />
                      </View>
                    )}
                    {/* Time on the name line (cleaner chat 2026-11-27; was a row under the text). */}
                    <Text style={[rowStyles.inlineTime, {
                      color: item.senderId === user?.id
                        ? (isDarkMode ? '#ffffffaa' : '#00000066')
                        : (isDarkMode ? '#ffffff77' : '#00000055'),
                    }]}>
                      {item.timestamp
                        ? new Date(item.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                        : ''}
                    </Text>
                  </View>



                  {item.gif && !/\.gif(\?|$)/i.test(item.gif) && (
                    <View>
                      <Image resizeMethod="resize"
                        source={{ uri: item.gif }}
                        style={{ height: 88, width: 88, resizeMode: 'contain' }}
                      />
                    </View>
                  )}
                  {/* {'\n'} */}
                  {item?.text && (
                    // 🌐 flip / Pro auto-translate in place (ChatScreen/translation).
                    <TranslatableText source="community_chat" inlineGlobe
                      text={item.text}
                      isMine={item.senderId === user?.id}
                      isDarkMode={isDarkMode}
                      renderText={(str) => (isMultiColorText(profile.chatTextColor)
                        ? <RainbowText
                            colors={getMultiColorPalette(profile.chatTextColor)}
                            style={[item.senderId === user?.id ? styles.myMessageTextOnly : styles.otherMessageTextOnly]}
                          >{capMessageText(str)}</RainbowText>
                        : <Text style={[
                            item.senderId === user?.id ? styles.myMessageTextOnly : styles.otherMessageTextOnly,
                            profile.chatTextColor ? { color: getSafeTextColor(profile.chatTextColor, profile.chatBubbleBg ? (isDarkMode ? profile.chatBubbleBg.darkColor : profile.chatBubbleBg.color) : null) } : null,
                          ]}>
                            {parseMessageText(str)}
                          </Text>)}
                    />
                  )}

                </View>
                {hasFruits && fruits.length >= PET_STRIP_MIN && !expandedPets.has(item.id) ? (
                  // 🐾 Pets as a picture strip + total (cleaner chat 2026-11-27); tap for the full list.
                  <TouchableOpacity
                    activeOpacity={0.8}
                    onPress={() => togglePets(item.id)}
                    onLongPress={() => handleLongPress(item)}
                    style={[fruitStyles.strip, { backgroundColor: fruitColors.wrapperBg }]}
                  >
                    {fruits.slice(0, PET_STRIP_SHOW).map((fruit, index) => (
                      <Image resizeMethod="resize" key={`${fruit.id || fruit.name}-${index}`} source={{ uri: fruit.imageUrl }} style={fruitStyles.stripImage} />
                    ))}
                    {fruits.length > PET_STRIP_SHOW && (
                      <Text style={[fruitStyles.stripMore, { color: fruitColors.totalLabel }]}>+{fruits.length - PET_STRIP_SHOW}</Text>
                    )}
                    <View style={fruitStyles.stripTotal}>
                      <Text style={[fruitStyles.totalValue, { color: fruitColors.totalValue }]}>{t('chat.total_label')}{totalFruitValue.toLocaleString()}</Text>
                      <Icon name="chevron-down" size={14} color={fruitColors.totalLabel} />
                    </View>
                  </TouchableOpacity>
                ) : hasFruits && (
                  <View
                    style={[
                      fruitStyles.fruitsWrapper,
                      isCompactFruits && fruitStyles.fruitsWrapperCompact,
                      { backgroundColor: fruitColors.wrapperBg },
                    ]}
                  >
                    {fruits.map((fruit, index) => {
                      const { name: nameColor, value: valueColor } = fruitColors;
                      const valueType = (fruit.valueType || 'd').toLowerCase(); // 'd' | 'n' | 'm'
                      const NON_PET_TYPES = ['EGGS', 'VEHICLES', 'PET WEAR', 'OTHER', 'TOYS', 'FOOD', 'STROLLERS', 'GIFTS', 'STICKERS'];
                      const isPet = !NON_PET_TYPES.includes((fruit.category || '').toUpperCase());

                      let valueBadgeStyle = fruitStyles.badgeDefault;
                      if (valueType === 'n') valueBadgeStyle = fruitStyles.badgeNeon;
                      if (valueType === 'm') valueBadgeStyle = fruitStyles.badgeMega;

                      return (
                        <View
                          key={`${fruit.id || fruit.name}-${index}`}
                          style={[fruitStyles.fruitCard, isCompactFruits && fruitStyles.fruitCardCompact]}
                        >
                          <Image resizeMethod="resize"
                            source={{ uri: fruit.imageUrl }}
                            style={[fruitStyles.fruitImage, isCompactFruits && fruitStyles.fruitImageCompact]}
                          />

                          <View style={[fruitStyles.fruitInfo, isCompactFruits && fruitStyles.fruitInfoCompact]}>
                            <Text
                              style={[fruitStyles.fruitName, isCompactFruits && fruitStyles.fruitNameCompact, { color: nameColor }]}
                              numberOfLines={1}
                              ellipsizeMode="tail"
                            >
                              {`${fruit.name || fruit.Name}  `}
                            </Text>

                            <Text
                              style={[fruitStyles.fruitValue, isCompactFruits && fruitStyles.fruitValueCompact, { color: valueColor }]}
                              numberOfLines={1}
                            >
                              {t('chat.value_label')}{Number(fruit.value || 0).toLocaleString()}
                              {/* {fruit.category
                ? `  ·  ${String(fruit.category).toUpperCase()}  `
                : ''} */}{' '}
                            </Text>

                            {isPet && (
                              <View style={fruitStyles.badgeRow}>
                                {/* D / N / M badge */}
                                <View style={[fruitStyles.badge, valueBadgeStyle]}>
                                  <Text style={fruitStyles.badgeText}>
                                    {valueType.toUpperCase()}
                                  </Text>
                                </View>

                                {/* Fly badge */}
                                {fruit.isFly && (
                                  <View style={[fruitStyles.badge, fruitStyles.badgeFly]}>
                                    <Text style={fruitStyles.badgeText}>F</Text>
                                  </View>
                                )}

                                {/* Ride badge */}
                                {fruit.isRide && (
                                  <View style={[fruitStyles.badge, fruitStyles.badgeRide]}>
                                    <Text style={fruitStyles.badgeText}>R</Text>
                                  </View>
                                )}
                              </View>
                            )}
                          </View>
                        </View>
                      );
                    })}

                    {/* ✅ Total row – only if more than one fruit */}
                    {fruits.length > 1 && (
                      <View
                        style={[
                          fruitStyles.totalRow,
                          isCompactFruits && fruitStyles.totalRowCompact,
                          { borderTopColor: fruitColors.divider },
                        ]}
                      >
                        <Text
                          style={[fruitStyles.totalLabel, { color: fruitColors.totalLabel }]}
                        >
                          {t('chat.total_label')}
                        </Text>
                        <Text
                          style={[fruitStyles.totalValue, { color: fruitColors.totalValue }]}
                        >
                          {totalFruitValue.toLocaleString()}
                        </Text>
                      </View>
                    )}

                {/* Which catalogue priced this list. The two sites disagree by
                    a median 16.5% on the pets they share, and 2,363 Elvebredd
                    items are not on GG at all — so a reader needs to know which
                    one these numbers came from. Lists shared before 2026-09
                    carry no valueSource, and Elvebredd is the honest answer for
                    those: it was the only catalogue then. */}
                  <Text style={[fruitStyles.sourceStatement, { color: c?.text || '#888' }]}>
                    {sourceStatement(sourceOfItems(fruits), t)}
                  </Text>
                  </View>
                )}
              </TouchableOpacity>

              {/* ✅ Reaction badges */}
              {item.reactions && Object.keys(item.reactions).length > 0 && (() => {
                const counts = {};
                Object.values(item.reactions).forEach(emoji => {
                  counts[emoji] = (counts[emoji] || 0) + 1;
                });
                const myReaction = item.reactions[user?.id] || null;
                return (
                  <View style={{
                    flexDirection: 'row',
                    flexWrap: 'wrap',
                    gap: 4,
                    marginTop: -8,
                    marginBottom: 4,
                    marginLeft: 8,
                    zIndex: 1,
                  }}>
                    {Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([emoji, count]) => (
                      <TouchableOpacity
                        key={emoji}
                        onPress={() => onReaction && onReaction(item.id, emoji)}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          paddingHorizontal: 6,
                          paddingVertical: 2,
                          borderRadius: 999,
                          backgroundColor: c.bgAlt,
                          gap: 3,
                          borderWidth: 1,
                          borderColor: c.border,
                          ...(myReaction === emoji ? {
                            backgroundColor: isDarkMode ? '#1e3a5f' : '#dbeafe',
                            borderColor: isDarkMode ? '#3b82f6' : '#60a5fa',
                          } : {}),
                        }}
                      >
                        <Text style={{ fontSize: 12 }}>{emoji}</Text>
                        <Text style={{
                          fontSize: 10,
                          fontWeight: '600',
                          color: myReaction === emoji
                            ? (isDarkMode ? '#93c5fd' : '#2563eb')
                            : (c.textSecondary),
                        }}>{count}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                );
              })()}

            </View>

            {/* Avatar — right side for own messages */}
            {item.senderId === user?.id && (
              <TouchableOpacity onPress={() => handleProfileClick(item)} style={{ marginLeft: 6, marginBottom: 2 }}>
                <FramedAvatar
                  avatarUri={profile.avatar || 'https://bloxfruitscalc.com/wp-content/uploads/2025/display-pic.png'}
                  frame={profile.profileFrame}
                  isDarkMode={isDarkMode}
                  avatarSize={28}
                  forceDetail
                />
              </TouchableOpacity>
            )}
          </View>
        )}
      </View>
    );
  }, [highlightedMessageId, user?.id, styles, getReplyPreview, getDateLabel, handleCopy, handleReport, handleLongPress, handleProfileClick, scrollToMessage, isAdmin, isAdminOrMod, t, fruitColors, onReply, onDeleteMessage, onDeleteAllMessage, onReaction, isDarkMode, expandedPets, togglePets]);

  return (
    <>
      <FlatList
        data={dedupedMessages}
        keyExtractor={(item) => String(item.id)}
        renderItem={renderMessage}
        contentContainerStyle={styles.chatList}
        inverted
        extraData={`${highlightedMessageId}-${profileCacheVersion}-${expandedPets.size}`}
        ref={flatListRef}
        scrollEventThrottle={16}
        onScroll={({ nativeEvent }) => {
          const { contentOffset } = nativeEvent;
          // Threshold is generous on purpose: a small overshoot while reading
          // the newest message shouldn't flip us into "queue pending" mode,
          // or new messages stop appearing live and users think chat broke.
          const atBottom = contentOffset.y <= 200;
          setIsAtBottom(atBottom);
        }}
        onEndReachedThreshold={0.1}
        onEndReached={handleLoadMore}
        initialNumToRender={20}
        maxToRenderPerBatch={10}
        windowSize={21}
        // Detach off-screen rows from the native view tree to keep memory
        // bounded as the user scrolls back through long histories.
        // PrivateMessageList already enables this; group chat was missing it.
        removeClippedSubviews={false}

        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={c.text}
          />
        }
        // onScroll={() => Keyboard.dismiss()}
        onTouchStart={() => Keyboard.dismiss()}
        keyboardShouldPersistTaps="handled" // Ensures taps o
      />
      {/* ✅ Scroll to Bottom Button */}
      {!isAtBottom && (
        <Animated.View
          style={[
            styles.scrollToBottomButton,
            // hasComposer: group chat has a message input bar beneath this,
            // which Trades and the Feed do not.
            { bottom: bannerAware(aboveChatInputAndBanner(bannerHeight), !!localState?.isPro, bannerHeight) },
            {
              opacity: scrollButtonOpacity,
              transform: [
                {
                  scale: scrollButtonOpacity.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0.8, 1],
                  }),
                },
              ],
            },
          ]}
        >
          <TouchableOpacity
            onPress={handleScrollToBottom}
            activeOpacity={0.8}
            style={styles.scrollToBottomTouchable}
          >
            <Icon
              name="chevron-down-circle"
              size={FLOATING_BUTTON_ICON_SIZE}
              color={'#3b82f6'}
            />
            {pendingCount > 0 && (
              <View style={pendingBadgeStyles.badge} pointerEvents="none">
                <Text style={pendingBadgeStyles.text} numberOfLines={1}>
                  {pendingCount > 99 ? '99+' : pendingCount}
                </Text>
              </View>
            )}
          </TouchableOpacity>
        </Animated.View>
      )}
      <ReportPopup
        visible={showReportPopup}
        message={selectedMessage}
        supabaseRoomId={supabaseRoomId}
        onClose={(success) => {
          if (success) {
            handleReportSuccess(selectedMessage.id);
          }
          setSelectedMessage(null);
          setShowReportPopup(false);
        }}
      />
      <MessageActionDrawer
        visible={actionDrawerVisible}
        message={selectedMessage}
        onClose={() => {
          setActionDrawerVisible(false);
          setSelectedMessage(null);
        }}
        onReaction={onReaction}
        onCopy={(msg) => handleCopy(msg)}
        onReply={onReply ? (msg) => onReply(msg) : null}
        onReport={(msg) => handleReport(msg)}
        onDelete={onDeleteMessage ? (msgId) => onDeleteMessage(msgId) : null}
        onDeleteAll={onDeleteAllMessage ? (senderId) => onDeleteAllMessage(senderId) : null}
        onPinMessage={onPinMessage ? (msg) => onPinMessage(msg) : null}
        isAdminOrMod={isAdminOrMod}
        userId={user?.id}
        isDarkMode={isDarkMode}
        // Public chat: no self-delete. Messages stay so the conversation and any
        // moderation history remain intact; admins/mods can still remove them.
        allowSelfDelete={false}
        onUserPress={toggleDrawer}
        loadReactions={supabaseRoomId ? loadMessageReactions : null}
      />
    </>
  );
};
const rowStyles = StyleSheet.create({
  // Same 9 pt as the old under-text timestamp; pushed to the end of the name row.
  inlineTime: { fontSize: 11, marginLeft: 'auto', paddingLeft: 8 },
});

const messageLayoutStyles = StyleSheet.create({
  content: {
    maxWidth: '100%',
    minWidth: 0,
    flexShrink: 1,
  },
  withItems: {
    flex: 1,
  },
  // No wrap: the name ellipsizes and the badge rail is capped (UserBadgeRail),
  // so badges never spill onto a second line under a message.
  nameRow: {
    flexWrap: 'nowrap',
    marginBottom: 3,
  },
  name: {
    maxWidth: '100%',
    flexShrink: 1,
    minWidth: 0,
  },
});

export const fruitStyles = StyleSheet.create({
  // Pet picture strip (cleaner chat 2026-11-27).
  strip: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 10, paddingVertical: 5, paddingHorizontal: 6, marginTop: 4 },
  stripImage: { width: 24, height: 24, borderRadius: 5, backgroundColor: '#0001' },
  stripMore: { fontSize: 11, fontWeight: '800', paddingHorizontal: 2 },
  stripTotal: { marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 2, paddingLeft: 6 },
  fruitsWrapper: {
    marginTop: 1,
    // gap: 1,
    backgroundColor: '#1E293B15', // subtle blue-ish bg
    padding: 4,
    borderRadius: 8,

  },
  // Two-column grid, used when a message carries more than 9 items. 18 items
  // in a single column ran ~18 rows tall and swallowed the screen; at two
  // columns the same 18 occupy 9 rows.
  //
  // space-between opens a real channel between the columns, rather than the
  // old padding INSIDE each card which let a long name run up to its
  // neighbour and made the two columns read as one jumbled list.
  fruitsWrapperCompact: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: 2,
  },
  fruitCardCompact: {
    // 48 + 48 leaves a 4% gutter the cards never grow into, so the columns
    // stay aligned however long the names are.
    width: '48%',
  },
  fruitImageCompact: {
    width: 15,
    height: 15,
  },
  fruitInfoCompact: {
    gap: 2,
  },
  // Half-width columns leave much less room, so the name is cut earlier and
  // set a little smaller. fruitName already carries flex + minWidth, which is
  // what lets numberOfLines ellipsise instead of shoving the value aside.
  fruitNameCompact: {
    fontSize: 10,
  },
  // The value is the whole point of the list, so it keeps its width and the
  // name is what gives way.
  fruitValueCompact: {
    fontSize: 10,
  },
  // Total and source line span both columns rather than sitting in one.
  totalRowCompact: {
    width: '100%',
  },
  sourceStatement: {
    width: '100%',
    fontSize: 10,
    marginTop: 4,
    opacity: 0.6,
  },
  fruitCard: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 2,
    justifyContent: 'flex-start',
  },
  fruitImage: {
    flexShrink: 0,
    width: 20,
    height: 20,
    borderRadius: 2,
    marginRight: 2,
    backgroundColor: '#0002',
  },
  fruitInfo: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    gap: 3,
    justifyContent: 'flex-start',
    alignItems: 'center'
  },
  fruitName: {
    flex: 1,
    minWidth: 0,
    fontSize: 12,
    fontWeight: '500',
    // color: '#fff',
  },
  fruitValue: {
    flexShrink: 0,
    fontSize: 11,
    // color: '#e5e5e5',
    marginTop: 2,
  },
  badgeRow: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    // marginTop: 4,
  },
  badge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 8,
    // minWidth: 16,
    // justifyContent: 'center',
    alignItems: 'center',
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '600',
    color: '#fff',
  },
  badgeDefault: {
    backgroundColor: '#FF6666', // D
  },
  badgeNeon: {
    backgroundColor: '#2ecc71', // N
  },
  badgeMega: {
    backgroundColor: '#9b59b6', // M
  },
  badgeFly: {
    backgroundColor: '#3498db', // F
  },
  badgeRide: {
    backgroundColor: '#e74c3c', // R
  },
  totalRow: {
    flexWrap: 'wrap',
    flexDirection: 'row',
    // justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 4,
    paddingTop: 4,
    borderTopWidth: 1,
    borderTopColor: '#ffffff22',
  },
  totalLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#888',
  },
  totalValue: {
    fontSize: 11,
    fontWeight: '700',
    color: '#FF6666',
  },
});
const pendingBadgeStyles = StyleSheet.create({
  badge: {
    position: 'absolute',
    top: -2,
    right: -2,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 5,
    backgroundColor: '#EF4444',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#fff',
  },
  text: {
    color: '#fff',
    fontSize: 10,
    fontWeight: '700',
  },
});

export default React.memo(MessagesList);