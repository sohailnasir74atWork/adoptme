import React, { useMemo, useCallback, useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Image,
  Alert,
  RefreshControl,
  ScrollView,
} from 'react-native';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import { useGlobalState } from '../../GlobelStats';
import { useLocalState } from '../../LocalGlobelStats';
import BannerAdComponent from '../../Ads/bannerAds';
import { getThemeColors } from '../../Helper/themeColors';
import Icon from 'react-native-vector-icons/Ionicons';
import config from '../../Helper/Environment';
import { Menu, MenuOptions, MenuOption, MenuTrigger } from 'react-native-popup-menu';
import { useTranslation } from 'react-i18next';
import { showSuccessMessage, showErrorMessage as showError, showWarningMessage } from '../../Helper/MessageHelper';
import { getMyStreaks } from '../../Helper/StreakHelper';
import FramedAvatar from '../GroupChat/FramedAvatar';
import { getCachedProfile, warmProfileCache } from '../../Helper/profileCache';
import {
  subscribeToChatMetaShared,
  refreshChatMetaShared,
  resetUnreadCount,
  setChatMuted,
  deleteChatMeta,
} from '../../Supabase/chatMetaBackend';
import { chatIdForPair } from '../../Supabase/privateMessagesBackend';
import { capMessageText } from '../ChatHelper';
import { ChatListSkeleton, SyncBanner } from './ChatListSkeleton';
import {
  MAX_PINS, orderWithPins, togglePin, dropPins, useInboxPins, useDropBlockedPins,
} from '../PrivateChat/inboxPins';

// While realtime updates stream in, the list is redrawn at most about this
// often (timer, then the next idle moment, capped at the same again).
const LIST_FLUSH_MS = 250;

// ✅ Constants for pagination (moved outside component to avoid recreation)
const INITIAL_LOAD = 15; // ✅ Initial chats to display
const LOAD_MORE = 10; // ✅ Load 10 more on scroll

const DEFAULT_AVATAR = 'https://bloxfruitscalc.com/wp-content/uploads/2025/display-pic.png';

// One inbox row. Memoized on primitive props so a streak/profile/mute update
// re-renders only the rows it touches — before this, every one of those
// (and every realtime batch) re-rendered every row, framed SVG avatar and
// popup Menu on screen, which is what made opening a long inbox stall.
const ChatRow = React.memo(({
  chatId, otherUserId, otherUserName, otherUserLabel, otherUserAvatar, frame,
  lastMessage, unreadCount, streak, muted, isDarkMode, styles, deleteLabel,
  pinned, pinLabel, onOpen, onToggleMute, onDelete, onTogglePin,
}) => (
  <View style={styles.itemContainer}>
    <TouchableOpacity
      style={styles.chatItem}
      onPress={() => onOpen(chatId, otherUserId, otherUserName, otherUserAvatar)}
      onLongPress={() => onTogglePin(otherUserId, otherUserLabel)}
      delayLongPress={400}
    >
      <View style={{ marginRight: 10 }}>
        <FramedAvatar
          avatarUri={otherUserAvatar}
          frame={frame}
          isDarkMode={isDarkMode}
          avatarSize={46}
          forceDetail
        />
      </View>
      <View style={styles.textContainer}>
        <Text style={styles.userName}>{otherUserLabel}</Text>
        {streak >= 2 && (
          <Text style={{ fontSize: 12, marginTop: 2, color: isDarkMode ? '#fff' : '#000' }}>🔥 {streak}</Text>
        )}
        <Text style={styles.lastMessage} numberOfLines={1}>
          {capMessageText(lastMessage)}
        </Text>
      </View>
      {pinned && <Text style={styles.pinMark}>📌</Text>}
      {unreadCount > 0 && (
        <View style={styles.unreadBadge}>
          <Text style={styles.unreadBadgeText}>
            {unreadCount > 99 ? '99+' : unreadCount}
          </Text>
        </View>
      )}
    </TouchableOpacity>
    <TouchableOpacity
      onPress={() => onToggleMute(otherUserId, otherUserLabel)}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      style={{ paddingHorizontal: 6 }}
    >
      <Icon
        name={muted ? 'notifications-off' : 'notifications-outline'}
        size={20}
        color={muted ? '#EF4444' : (isDarkMode ? '#94A3B8' : '#64748B')}
      />
    </TouchableOpacity>
    <Menu>
      <MenuTrigger>
        <Icon
          name="ellipsis-vertical-outline"
          size={20}
          color={config.colors.primary}
          style={{ paddingLeft: 10 }}
        />
      </MenuTrigger>
      <MenuOptions customStyles={{
        optionsContainer: {
          borderRadius: 8,
          padding: 4,
          backgroundColor: isDarkMode ? '#1e293b' : '#fff',
          shadowColor: '#000',
          shadowOffset: { width: 0, height: 2 },
          shadowOpacity: 0.15,
          shadowRadius: 4,
          elevation: 5,
          width: 150,
        },
      }}>
        <MenuOption onSelect={() => onTogglePin(otherUserId, otherUserLabel)}>
          <Text style={styles.pinOptionText}> {pinLabel}</Text>
        </MenuOption>
        <MenuOption onSelect={() => onDelete(chatId)}>
          <Text style={{ color: 'red', fontSize: 16, padding: 10 }}> {deleteLabel}</Text>
        </MenuOption>
      </MenuOptions>
    </Menu>
  </View>
));

const InboxScreen = ({ bannedUsers }) => {
  const navigation = useNavigation();
  const { user, theme, appdatabase, firestoreDB } = useGlobalState();
  const { localState } = useLocalState();
  const { t } = useTranslation();
  const [localLoading, setLocalLoading] = useState(false);
  const [localChats, setLocalChats] = useState([]);
  const [displayedChatsCount, setDisplayedChatsCount] = useState(INITIAL_LOAD); // ✅ Start with 15 chats
  const debounceTimerRef = useRef(null); // pending list flush (throttle, see updateChatsList)
  // The realtime rows behind the list, so open / delete can update them too.
  const chatsMapRef = useRef(new Map());
  const [streaks, setStreaks] = useState(new Map());
  const [mutedChats, setMutedChats] = useState({}); // { otherUserId: boolean }
  // Pinned chats: on this phone only, per account (see inboxPins.js).
  const { pins, pinsRef, commit: commitPins } = useInboxPins(user?.id);
  const dropPinRef = useRef(null);
  dropPinRef.current = (partnerId) => commitPins(dropPins(pinsRef.current, [partnerId]));
  // Bumped after warmProfileCache fills the cache so rows re-render with the
  // partner's frame + freshest name/avatar (see the warm effect below).
  const [profileCacheVersion, setProfileCacheVersion] = useState(0);
  const hasLoadedOnce = useRef(false); // ✅ Track if initial load is done
  // Realtime channel health — debounced so a quick blip doesn't flash
  // the "Reconnecting…" banner. Only shown if degraded for >1.5s.
  const [reconnecting, setReconnecting] = useState(false);
  const reconnectTimerRef = useRef(null);
  // Pull-to-refresh: user-initiated full resync (the escape hatch when
  // realtime silently missed an event). Costs one loadChatMeta per pull.
  const [refreshing, setRefreshing] = useState(false);

  // Banned list via ref: keeps the shared chat-meta subscription alive across
  // `bannedUsers` identity changes instead of re-subscribing (see ChatNavigator).
  const bannedUsersRef = useRef(bannedUsers);
  bannedUsersRef.current = bannedUsers;

  // Phase 5 clean-cut: this screen is Supabase-only for chat_meta_data
  // — reads via subscribeToChatMeta, writes via setChatMuted / resetUnreadCount
  // / deleteChatMeta. Mirrors PrivateChat's behaviour. Old-app builds
  // still write RTDB and the mirror CF replays those rows into Supabase,
  // so cross-version inbox state stays consistent during rollout.
  useEffect(() => {
    if (!user?.id || !appdatabase) {
      setLocalChats([]);
      setLocalLoading(false);
      return;
    }

    if (!hasLoadedOnce.current) setLocalLoading(true);

    const chatsMap = new Map();
    chatsMapRef.current = chatsMap;
    let cancelled = false;
    // Always the latest banned list (via ref) without being an effect dependency.
    const getBanned = () => (Array.isArray(bannedUsersRef.current) ? bannedUsersRef.current : []);

    const flushChatsList = () => {
      if (cancelled) return;
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      const updatedChats = Array.from(chatsMap.values())
        .sort((a, b) => b.lastMessageTimestamp - a.lastMessageTimestamp);
      setLocalChats(updatedChats);
      // Only seed the page size on the first load. Resetting it on every
      // realtime batch would snap the list back to 15 rows and discard
      // the user's "load more" progress whenever any chat updates.
      if (!hasLoadedOnce.current) {
        setDisplayedChatsCount(INITIAL_LOAD);
        hasLoadedOnce.current = true;
        setLocalLoading(false);
      }
    };

    const updateChatsList = () => {
      // First paint: the rows are usually already in memory (the shared
      // subscription replays them synchronously), so show them on the next
      // tick — a delay here held a re-opened inbox on the skeleton, then
      // "No chats", for up to 1.5 s.
      if (!hasLoadedOnce.current) {
        if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = setTimeout(flushChatsList, 0);
        return;
      }
      // Later updates: one redraw per LIST_FLUSH_MS window. Events in between
      // only update the map; the scheduled flush picks them up. (This used to
      // restart a 500 ms timer on every event, so a steady stream of messages
      // kept the list from updating at all until it stopped.)
      if (debounceTimerRef.current) return;
      debounceTimerRef.current = setTimeout(() => {
        requestIdleCallback(flushChatsList, { timeout: LIST_FLUSH_MS });
      }, LIST_FLUSH_MS);
    };

    const handleUpsert = (chatData) => {
      if (!chatData || !chatData.partnerId) return;

      const chatPartnerId = chatData.partnerId;
      const isBlocked = getBanned().includes(chatPartnerId);
      const rawUnread = chatData.unreadCount || 0;
      // A blocked partner's server count is reset by ChatNavigator, which
      // gets the same rows from the shared subscription; here it only shows 0.

      chatsMap.set(chatPartnerId, {
        // Some mirrored rows landed with chat_id = null (the source RTDB row
        // had no chatId), which the filteredChats guard would otherwise hide —
        // user gets the push but never sees the chat. chat_id is just the
        // sorted UID pair, so derive it when missing.
        chatId: chatData.chatId || (user?.id ? chatIdForPair(user.id, chatPartnerId) : null),
        otherUserId: chatPartnerId,
        // Empty preview is translated at render time (renderChatItem).
        lastMessage: chatData.lastMessage || null,
        lastMessageTimestamp: chatData.timestamp || 0,
        unreadCount: isBlocked ? 0 : rawUnread,
        otherUserAvatar: chatData.receiverAvatar || 'https://bloxfruitscalc.com/wp-content/uploads/2025/display-pic.png',
        otherUserName: chatData.receiverName || 'Anonymous',
      });

      // Derive mute state from the same row — avoids a second read.
      setMutedChats(prev => {
        const wasMuted = !!prev[chatPartnerId];
        const isMuted = !!chatData.muted;
        if (wasMuted === isMuted) return prev;
        const next = { ...prev };
        if (isMuted) next[chatPartnerId] = true; else delete next[chatPartnerId];
        return next;
      });

      updateChatsList();
    };

    const handleRemove = (partnerId) => {
      chatsMap.delete(partnerId);
      setMutedChats(prev => {
        if (!prev[partnerId]) return prev;
        const next = { ...prev };
        delete next[partnerId];
        return next;
      });
      updateChatsList();
    };

    const unsubscribe = subscribeToChatMetaShared(user.id, {
      onUpsert: handleUpsert,
      onRemove: handleRemove,
      // Empty-list path: subscribeToChatMeta still fires onReady once
      // initial load + SUBSCRIBED both land, so we drop the spinner
      // even when the user has zero chats.
      // Flush (not just drop the spinner): rows delivered before ready are
      // still waiting in chatsMap, and clearing loading without them showed
      // the "No chats" empty state for a moment.
      onReady: () => {
        if (!hasLoadedOnce.current) flushChatsList();
      },
      onStatus: (status) => {
        // Show the reconnecting pill only after the channel has been
        // degraded for >1.5s — a momentary handshake flicker shouldn't
        // toggle UI. Once SUBSCRIBED, clear immediately.
        if (status === 'SUBSCRIBED') {
          if (reconnectTimerRef.current) {
            clearTimeout(reconnectTimerRef.current);
            reconnectTimerRef.current = null;
          }
          setReconnecting(false);
          return;
        }
        if (!reconnectTimerRef.current) {
          reconnectTimerRef.current = setTimeout(() => {
            setReconnecting(true);
            reconnectTimerRef.current = null;
          }, 1500);
        }
      },
    });

    const loadingFallback = setTimeout(() => {
      if (!hasLoadedOnce.current) {
        hasLoadedOnce.current = true;
        setLocalLoading(false);
      }
    }, 2000);

    return () => {
      cancelled = true;
      unsubscribe();
      clearTimeout(loadingFallback);
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      setReconnecting(false);
    };
    // bannedUsers intentionally omitted: read via bannedUsersRef / getBanned().
  }, [user?.id, appdatabase]);

  // Hold the first row mount until the push animation ends. Mounting a page
  // of framed SVG avatars, images and popup Menus mid-fade is what stalled
  // the transition from the public chat; the skeleton is cheap to draw. The
  // timeout covers a transitionEnd that never fires (e.g. no animation).
  const [transitionDone, setTransitionDone] = useState(false);
  useEffect(() => {
    const unsubscribe = navigation.addListener('transitionEnd', (e) => {
      if (!e?.data?.closing) setTransitionDone(true);
    });
    const fallback = setTimeout(() => setTransitionDone(true), 400);
    return () => {
      unsubscribe();
      clearTimeout(fallback);
    };
  }, [navigation]);

  // 🔥 Fetch streaks on mount
  useEffect(() => {
    if (!user?.id || !firestoreDB) return;
    getMyStreaks(firestoreDB, user.id)
      .then(map => setStreaks(map))
      .catch(() => { });
  }, [user?.id, firestoreDB]);

  // ⤵️ Pull-to-refresh — force a full server resync through the shared
  // subscription so both this list and the unread badge recover any event
  // realtime silently missed, without needing an app restart.
  const handleRefresh = useCallback(async () => {
    if (!user?.id || refreshing) return;
    setRefreshing(true);
    try {
      await refreshChatMetaShared(user.id);
    } catch (error) {
      console.warn('[Inbox] refresh failed:', error?.message);
    } finally {
      setRefreshing(false);
    }
  }, [user?.id, refreshing]);

  // Latest mute map / chat list via refs so the row handlers below keep a
  // stable identity — otherwise every mute flip or realtime batch hands each
  // memoized ChatRow a new callback and re-renders the whole list.
  const mutedChatsRef = useRef(mutedChats);
  mutedChatsRef.current = mutedChats;
  const localChatsRef = useRef(localChats);
  localChatsRef.current = localChats;

  // 🔔 Toggle mute for a private chat
  const handleToggleMute = useCallback(async (otherUserId, otherUserName) => {
    if (!user?.id || !otherUserId) return;
    const currentMuted = mutedChatsRef.current[otherUserId] || false;
    const newMuted = !currentMuted;
    try {
      await setChatMuted(user.id, otherUserId, newMuted);
      setMutedChats(prev => ({ ...prev, [otherUserId]: newMuted }));
      showSuccessMessage(
        t('chat.success'),
        newMuted
          ? t('inbox.notifications_muted', { name: otherUserName })
          : t('inbox.notifications_enabled', { name: otherUserName })
      );
    } catch (error) {
      console.warn('[Inbox] toggle mute error:', error?.message);
      showError(t('chat.error'), t('inbox.errors.mute_failed'));
    }
  }, [user?.id, t]);

  const allChats = localChats;
  const displayLoading = localLoading || !transitionDone;

  // Safety: ban-filter + dedup-by-chatId so the FlatList never sees two rows
  // with the same key (can happen if upstream meta delivery double-fires
  // during reconnect / chat-meta sync churn).
  const filteredChats = useMemo(() => {
    if (!Array.isArray(allChats)) return [];
    const banned = Array.isArray(bannedUsers) ? bannedUsers : [];
    const seen = new Set();
    const out = [];
    for (const chat of allChats) {
      if (!chat?.chatId) continue;
      if (banned.includes(chat.otherUserId)) continue;
      if (seen.has(chat.chatId)) continue;
      seen.add(chat.chatId);
      out.push(chat);
    }
    // Pinned chats on top. Every chat row is already in memory, so a pinned
    // chat from far down the list needs no extra fetch.
    return orderWithPins(out, pins);
  }, [allChats, bannedUsers, pins]);

  useDropBlockedPins(bannedUsers, pinsRef, commitPins, pins);

  const handleTogglePin = useCallback((otherUserId, otherUserLabel) => {
    if (!otherUserId) return;
    const present = new Set((localChatsRef.current || []).map(c => c?.otherUserId));
    const { pins: next, result } = togglePin(pinsRef.current, otherUserId, present);
    if (result === 'full') {
      showWarningMessage(t('inbox.pin_limit_title'), t('inbox.pin_limit', { max: MAX_PINS }));
      return;
    }
    commitPins(next);
    showSuccessMessage(
      t('chat.success'),
      result === 'pinned'
        ? t('inbox.pinned_toast', { name: otherUserLabel })
        : t('inbox.unpinned_toast', { name: otherUserLabel }),
    );
  }, [t, commitPins, pinsRef]);

  // Warm the profile cache so avatar frames render and each row can prefer
  // the freshest name/avatar (user_identity mirror) over the denormalized
  // copy baked into the chat_meta_data row (which only refreshes when the
  // partner messages you). COST: warm ONLY the on-screen slice, not every
  // chat — a user with 100 chats would otherwise fetch 100 profiles on open.
  // As they scroll and load more rows this re-runs and warms the newly
  // revealed ones. warmProfileCache fetches uncached uids only + 30-min TTL,
  // so repeat opens are free. Bump profileCacheVersion once it lands.
  useEffect(() => {
    if (!appdatabase || filteredChats.length === 0) return;
    const uncached = filteredChats
      .slice(0, displayedChatsCount)
      .map(chat => chat.otherUserId)
      .filter(id => id && id !== user?.id && !getCachedProfile(id));
    if (uncached.length === 0) return;
    let cancelled = false;
    warmProfileCache(appdatabase, uncached)
      .then(() => { if (!cancelled) setProfileCacheVersion(v => v + 1); })
      .catch(() => { });
    return () => { cancelled = true; };
  }, [filteredChats, displayedChatsCount, appdatabase, user?.id]);

  // ✅ OPTIMIZED: Only display paginated chats (15 initially, then 10 more on scroll)
  const displayedChats = useMemo(() => {
    return filteredChats.slice(0, displayedChatsCount);
  }, [filteredChats, displayedChatsCount]);

  // ✅ Handle load more on scroll
  const handleLoadMore = useCallback(() => {
    if (displayedChatsCount < filteredChats.length) {
      setDisplayedChatsCount(prev => Math.min(prev + LOAD_MORE, filteredChats.length));
    }
  }, [displayedChatsCount, filteredChats.length]);

  // const [loading, setLoading] = useState(false);
  const isDarkMode = theme === 'dark';
  const c = getThemeColors(isDarkMode);
  // ✅ Memoize styles
  const styles = useMemo(() => getStyles(isDarkMode, c), [isDarkMode]);


  // ✅ Memoize handleDelete with useCallback
  const handleDelete = useCallback((chatId) => {
    // ✅ Safety check
    if (!chatId) {
      console.error('❌ Invalid chatId for handleDelete');
      return;
    }

    Alert.alert(
      t("chat.delete_chat"),
      t("chat.delete_chat_confirmation"),
      [
        { text: t("chat.cancel"), style: 'cancel' },
        {
          text: t("chat.delete"),
          style: 'destructive',
          onPress: async () => {
            try {
              // ✅ Safety checks
              if (!user?.id) {
                console.error('❌ User ID not available');
                return;
              }

              const chats = localChatsRef.current;
              if (!Array.isArray(chats) || chats.length === 0) {
                console.error('❌ Chats array not available');
                return;
              }

              const chatToDelete = chats.find(chat => chat?.chatId === chatId);
              if (!chatToDelete) {
                console.error('❌ Chat not found');
                return;
              }

              const otherUserId = chatToDelete.otherUserId;
              if (!otherUserId) {
                console.error('❌ Other user ID not available');
                return;
              }

              // Delete chat metadata for the current user only (other user keeps their chat)
              await deleteChatMeta(user.id, otherUserId);

              // Update local state (and the realtime map, or the next flush
              // would bring the row back before the delete echo arrives).
              chatsMapRef.current.delete(otherUserId);
              dropPinRef.current?.(otherUserId);
              setLocalChats((prevChats) => {
                if (!Array.isArray(prevChats)) return [];
                return prevChats.filter((chat) => chat?.chatId !== chatId);
              });

              showSuccessMessage(t("home.alert.success"), t("chat.chat_success_message"));
            } catch (error) {
              console.error('❌ Error deleting chat:', error);
              Alert.alert(t('chat.error'), t('inbox.errors.delete_failed'));
            }
          },
        },
      ],
      { cancelable: true }
    );
  }, [user?.id, t]);



  // ✅ Memoize handleOpenChat with useCallback
  // One chat at a time: a second tap before the first chat had opened changed
  // the open chat's person mid-navigation, so the header showed one player over
  // another player's messages (owner report, 2026-10-18). Released when the
  // inbox is focused again, or after 1.5 s if the navigation never happened.
  const openingChatRef = useRef(false);
  useFocusEffect(useCallback(() => { openingChatRef.current = false; }, []));

  const handleOpenChat = useCallback(async (chatId, otherUserId, otherUserName, otherUserAvatar) => {
    if (openingChatRef.current) return;
    openingChatRef.current = true;
    setTimeout(() => { openingChatRef.current = false; }, 1500);
    // ✅ Safety checks
    if (!user?.id) {
      console.error('❌ User ID not available');
      return;
    }

    if (!chatId || !otherUserId) {
      console.error('❌ Invalid chat parameters');
      return;
    }

    try {
      // Reset unread immediately in both local state and Supabase so the
      // badge clears without waiting for the mirror CF (which can lag
      // 100–500ms, more under disk IO pressure). The realtime map too:
      // otherwise the next flush shows the old count until the reset comes
      // back from the server.
      const mapped = chatsMapRef.current.get(otherUserId);
      if (mapped?.unreadCount) chatsMapRef.current.set(otherUserId, { ...mapped, unreadCount: 0 });
      setLocalChats((prevChats) => {
        if (!Array.isArray(prevChats)) return prevChats;
        return prevChats.map((chat) =>
          chat?.chatId === chatId ? { ...chat, unreadCount: 0 } : chat
        );
      });
      resetUnreadCount(user.id, otherUserId); // fire-and-forget

      // ✅ Navigate to PrivateChat with isOnline status
      if (navigation && typeof navigation.navigate === 'function') {
        navigation.navigate('PrivateChat', {
          selectedUser: {
            senderId: otherUserId,
            sender: otherUserName || 'Anonymous',
            avatar: otherUserAvatar || 'https://bloxfruitscalc.com/wp-content/uploads/2025/display-pic.png',
          },
        });
      }

    } catch (error) {
      console.error("Error opening chat:", error);
      Alert.alert(t('chat.error'), t('inbox.errors.open_failed'));
    }
  }, [user?.id, navigation, t]);







  // Rows read the props they need; ChatRow's memo skips the unchanged ones.
  // profileCacheVersion isn't referenced here; the FlatList `extraData`
  // prop below carries it so rows pick up the warmed cache.
  const renderChatItem = useCallback(({ item }) => {
    if (!item || typeof item !== 'object') return null;

    const otherUserId = item.otherUserId;
    // Prefer the freshest identity from profileCache (user_identity mirror)
    // over the denormalized receiverName/receiverAvatar snapshot in the
    // chat_meta_data row. The cache normalises a missing name to 'Anonymous',
    // so treat that as "no real value" and fall back to the meta copy; a
    // missing avatar is null in cache, so `|| item.otherUserAvatar` is safe.
    const cachedProfile = getCachedProfile(otherUserId);
    const cachedName = cachedProfile?.displayName && cachedProfile.displayName !== 'Anonymous'
      ? cachedProfile.displayName
      : null;
    // otherUserName is data (passed on as the chat partner's name); 'Anonymous'
    // is the stored placeholder, so only the on-screen label is translated.
    const otherUserName = cachedName || item.otherUserName || 'Anonymous';
    const otherUserAvatar = cachedProfile?.avatar || item.otherUserAvatar || DEFAULT_AVATAR;

    return (
      <ChatRow
        chatId={item.chatId}
        otherUserId={otherUserId}
        otherUserName={otherUserName}
        otherUserLabel={otherUserName === 'Anonymous' ? t('chat.anonymous') : otherUserName}
        otherUserAvatar={otherUserId !== user?.id ? otherUserAvatar : (user?.avatar || DEFAULT_AVATAR)}
        frame={cachedProfile?.profileFrame || null}
        lastMessage={item.lastMessage || t('inbox.no_messages_yet')}
        unreadCount={item.unreadCount || 0}
        streak={streaks.get(otherUserId) || 0}
        muted={!!mutedChats[otherUserId]}
        isDarkMode={isDarkMode}
        styles={styles}
        deleteLabel={t('chat.delete')}
        pinned={!!pins[otherUserId]}
        pinLabel={pins[otherUserId] ? t('inbox.unpin_chat') : t('inbox.pin_chat')}
        onOpen={handleOpenChat}
        onToggleMute={handleToggleMute}
        onDelete={handleDelete}
        onTogglePin={handleTogglePin}
      />
    );
  }, [styles, user?.id, user?.avatar, handleOpenChat, handleDelete, handleToggleMute, handleTogglePin, pins, mutedChats, isDarkMode, t, streaks]);

  // Shared pull-to-refresh control — used on both the list and the empty
  // state so a missing new chat can always be recovered with a pull.
  const refreshControl = (
    <RefreshControl
      refreshing={refreshing}
      onRefresh={handleRefresh}
      tintColor={isDarkMode ? '#94A3B8' : '#64748B'}
      colors={['#1E88E5']}
    />
  );

  return (
    <View style={styles.container}>
      <SyncBanner visible={reconnecting && !displayLoading} isDarkMode={isDarkMode} />
      {displayLoading ? (
        <ChatListSkeleton count={6} isDarkMode={isDarkMode} />
      ) : filteredChats.length === 0 ? (
        <ScrollView
          contentContainerStyle={styles.emptyContainer}
          refreshControl={refreshControl}
        >
          <Text style={styles.emptyText}> {t("chat.no_chats_available")}</Text>
        </ScrollView>
      ) : (
        <FlatList
          data={displayedChats}
          extraData={`${profileCacheVersion}-${displayedChatsCount}`}
          keyExtractor={(item, index) => item?.chatId || `chat-${index}`}
          renderItem={renderChatItem}
          refreshControl={refreshControl}
          removeClippedSubviews={false}
          maxToRenderPerBatch={10}
          windowSize={10}
          onEndReached={handleLoadMore}
          onEndReachedThreshold={0.5}
          ListFooterComponent={
            displayedChatsCount < filteredChats.length ? (
              <View style={styles.loadMoreContainer}>
                <ActivityIndicator size="small" color="#1E88E5" />
                <Text style={styles.loadMoreText}>
                  {t('inbox.loading_more', { shown: displayedChatsCount, total: filteredChats.length })}
                </Text>
              </View>
            ) : null
          }
        />
      )}
      {!localState.isPro && <BannerAdComponent />}
    </View>
  );
};

// Styles
const getStyles = (isDarkMode, c) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: isDarkMode ? '#0f172a' : '#f2f2f7',
    },
    itemContainer: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      borderBottomWidth: 1,
      borderBottomColor: isDarkMode ? '#333' : '#e5e7eb',
      paddingHorizontal: 10,
    },
    chatItem: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 15,
      justifyContent: 'space-between'
    },
    avatar: {
      width: 50,
      height: 50,
      borderRadius: 25,
      marginRight: 10,
      backgroundColor: 'white'
    },
    textContainer: {
      flex: 1,
    },
    userName: {
      fontSize: 15,
      fontWeight: 'bold',
      color: isDarkMode ? '#fff' : '#333',
    },
    lastMessage: {
      fontSize: 14,
      color: '#555',
    },
    pinMark: {
      fontSize: 13,
      marginHorizontal: 4,
    },
    pinOptionText: {
      color: isDarkMode ? '#fff' : '#111',
      fontSize: 16,
      padding: 10,
    },
    unreadBadge: {
      backgroundColor: config.colors.hasBlockGreen,
      borderRadius: 12,
      minWidth: 24,
      height: 24,
      justifyContent: 'center',
      alignItems: 'center',
    },
    unreadBadgeText: {
      color: '#fff',
      fontSize: 12,
    },
    emptyContainer: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
    },
    emptyText: {
      color: c.text,
      textAlign: 'center'
    },
    loadMoreContainer: {
      paddingVertical: 15,
      alignItems: 'center',
      justifyContent: 'center',
    },
    loadMoreText: {
      marginTop: 8,
      fontSize: 12,
      color: c.textSecondary,

    }
  });

export default React.memo(InboxScreen);
