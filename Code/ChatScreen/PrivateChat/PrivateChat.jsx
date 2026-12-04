import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  View,
  ActivityIndicator,
  Alert,
  Text,
  Image,
  TouchableOpacity, TextInput,
  Platform,
} from 'react-native';
import { useFocusEffect, useRoute, useNavigation } from '@react-navigation/native';
import { getStyles } from '../Style';
import PrivateMessageInput from './PrivateMessageInput';
import PrivateMessageList from './PrivateMessageList';
import { useGlobalState } from '../../GlobelStats';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { clearActiveChat, useOnlineStatus, setActiveChat, updateLastRead, flushLastRead, useOtherLastRead } from '../utils';
import { resetUnreadCount, setActiveChatPartner, clearActiveChatPartner } from '../../Supabase/chatMetaBackend';
import {
  loadPrivateMessages,
  loadPrivateMessagesSince,
  sendPrivateMessage,
  sendPrivateChatMeta,
  subscribeToPrivateMessages,
  softDeletePrivateMessage,
  newClientMsgId,
  updatePrivateMessageOffer,
} from '../../Supabase/privateMessagesBackend';
import {
  isTradeOffer,
  offerFallbackText,
  canApplyOfferAction,
  applyOfferAction,
  notifyCounterSent,
} from '../../CounterOffer/counterOffer';
import { useLocalState } from '../../LocalGlobelStats';
// RTDB imports still needed for trade/post/ban subtrees, /activeChats, and
// per-user side data — chat metadata + message bodies are now on Supabase.
import { get, ref, update, set } from '@react-native-firebase/database';
import { useTranslation } from 'react-i18next';
import { showSuccessMessage, showErrorMessage } from '../../Helper/MessageHelper';
import { showMessage } from 'react-native-flash-message';
import { validateContent } from '../../Helper/ContentModeration';
import BannerAdComponent from '../../Ads/bannerAds';
import TranslateTip from '../TranslateTip';
import config from '../../Helper/Environment';
import { serverNowMs } from '../../Helper/serverTime';
import ConditionalKeyboardWrapper from '../../Helper/keyboardAvoidingContainer';
import PetModal from './PetsModel';
import { chatTypeForRoute, fetchChatAvailability, resolveChatBlock } from '../chatAvailability';
import { resolveSafeChat } from '../../Helper/ageGate';
import { isAllowedSafeMessage, GAME_ID_TEMPLATE_ID, TEMPLATE_BY_ID, TRADE_SERVER_TEMPLATE_ID } from '../safeTemplates';
import { incrementAndCheckBadge, checkFiveStarBadge, REVIEW_BADGE_THRESHOLDS } from '../GroupChat/badgeUtils';
import {
  doc,
  getDoc,
  setDoc,
  serverTimestamp,
} from '@react-native-firebase/firestore';
import ProfileBottomDrawer from '../GroupChat/BottomDrawer';
import { updateStreak } from '../../Helper/StreakHelper';
import { trackGrowthEvent } from '../../Helper/growthAnalytics';

// Cap on pets attached to one message. Raised from 9 once the message list
// gained a compact two-column grid, which keeps 18 pets the same height 9 used
// to be (see COMPACT_FRUITS_THRESHOLD in the message list components).
const MAX_FRUITS_PER_MESSAGE = 18;




const INITIAL_PAGE_SIZE = 10; // ✅ Initial load: 10 messages
const PAGE_SIZE = 10; // ✅ Pagination: load 10 messages per batch
// Cap the live in-memory list so a long session can't grow it unbounded
// (every insert re-sorts the whole array → JS-thread freeze over time).
// Scrolling past this re-fetches older pages from Supabase.
const MAX_LIVE = 150;

// Last messages seen per chat, in memory for this app session. Reopening a
// chat paints these instantly while the fresh page loads behind them, instead
// of a full-screen spinner on every visit. Keyed by chatKey (both UIDs), so a
// different signed-in account can never read another account's entries.
const CACHE_MAX_CHATS = 20;
const CACHE_PER_CHAT = 50;
const messageCache = new Map(); // chatKey -> messages, newest first

const writeCachedMessages = (key, msgs) => {
  if (!key || !Array.isArray(msgs) || msgs.length === 0) return;
  messageCache.delete(key); // re-insert = most recently used
  messageCache.set(key, msgs.slice(0, CACHE_PER_CHAT));
  if (messageCache.size > CACHE_MAX_CHATS) {
    messageCache.delete(messageCache.keys().next().value);
  }
};

// Supabase cursor for a message. Prefers the raw microsecond created_at; the
// ms `timestamp` fallback only covers rows mapped before that field existed.
const cursorOf = (m) => (m
  ? { createdAt: m.createdAt || new Date(m.timestamp).toISOString(), id: m.id }
  : null);

// Merge incoming rows into a newest-first list: skip ones already present (by
// id or client_msg_id), keep newest-first, and cap the live list.
const mergeIncoming = (prev, incoming) => {
  const list = Array.isArray(prev) ? prev : [];
  const ids = new Set();
  const clientIds = new Set();
  list.forEach((m) => {
    ids.add(String(m?.id));
    if (m?.clientMsgId) clientIds.add(String(m.clientMsgId));
  });
  const fresh = incoming.filter((m) => m
    && !ids.has(String(m.id))
    && !(m.clientMsgId && clientIds.has(String(m.clientMsgId))));
  if (fresh.length === 0) return list;
  const sorted = [...fresh, ...list].sort((a, b) => (b?.timestamp || 0) - (a?.timestamp || 0));
  return sorted.length > MAX_LIVE ? sorted.slice(0, MAX_LIVE) : sorted;
};

const PrivateChatScreen = ({ route, bannedUsers, isDrawerVisible, setIsDrawerVisible, noTabBar }) => {
  const { selectedUser, selectedTheme, item } = route.params || {};

  const { user, theme, appdatabase, updateLocalStateAndDatabase, firestoreDB, isRTDBConnected, isUserBlocked, deviceBanInfo, isAdmin, strikeInfo } = useGlobalState();
  const [trade, setTrade] = useState(null)
  const [post, setPost] = useState(null)
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [isPaginating, setIsPaginating] = useState(false);
  // Supabase pagination cursor: { createdAt: ISO, id: uuid } of the oldest
  // message in the current `messages` array. null = no older page known yet
  // OR end-of-history reached (handleLoadMore returns early when null).
  const oldestCursorRef = useRef(null);
  // Mirrors `messages` for callbacks that must read the latest list without
  // re-subscribing (realtime gap-fill).
  const messagesRef = useRef([]);
  // True once the fresh first page has landed. Until then a realtime
  // SUBSCRIBED needs no gap-fill — the in-flight first page covers it.
  const initialLoadDoneRef = useRef(false);
  const paginatingRef = useRef(false);
  const previousChatKeyRef = useRef(null); // ✅ Track previous chatKey to prevent unnecessary resets
  const [replyTo, setReplyTo] = useState(null);
  const [input, setInput] = useState('');
  const { localState } = useLocalState()
  const selectedUserId = selectedUser?.senderId;
  const myUserId = user?.id;
  const { t } = useTranslation();
  const [canRate, setCanRate] = useState(false);
  const [hasRated, setHasRated] = useState(false);
  const [showRatingModal, setShowRatingModal] = useState(false);
  const [rating, setRating] = useState(0);
  const [petModalVisible, setPetModalVisible] = useState(false);
  const [selectedFruits, setSelectedFruits] = useState([]);
  const [reviewText, setReviewText] = useState('');   // 👈 new
  const [startRating, setStartRating] = useState(false)
  // ✅ FIXED: Real-time online status via listener instead of one-shot get()
  const isOnline = useOnlineStatus(selectedUserId);
  // strikeInfo comes from GlobelStats context (app-wide ban listener) —
  // the per-screen duplicate banned_users_by_email listener was removed.
  const hasSentMessageRef = useRef(0); // ✅ Track number of messages sent (for exit ad)
  // ✅ Cost opt: write receiverName/receiverAvatar into chat_meta_data only once per session
  const metaIdentityWrittenRef = useRef(new Set());
  const chatEnterTimeRef = useRef(null); // ✅ Track when user entered chat (for exit ad)
  // Set true when a partner message lands while this chat is focused. The
  // sender's send_private_chat_meta bumps our unread_count server-side even
  // though we're reading the message live, so we reset once on blur — but
  // only if something actually arrived, to avoid a wasted write per visit.
  const unreadWhileFocusedRef = useRef(false);

  const [drawerMounted, setDrawerMounted] = useState(false);
  useEffect(() => {
    if (isDrawerVisible) setDrawerMounted(true);
  }, [isDrawerVisible]);

  const closeProfileDrawer = () => {
    setIsDrawerVisible(false);
  };

  // ✅ Check if current user is banned — global gate covers email + device
  const isMeBanned = isUserBlocked;
  const myBanDetails = strikeInfo || deviceBanInfo;

  // ✅ Detect if item is a trade or a post
  useEffect(() => {
    if (item) {
      if (item.hasItems || item.wantsItems) {
        setTrade(item);
        setPost(null);
      } else if (item.desc !== undefined || item.imageUrl) {
        setPost(item);
        setTrade(null);
      } else {
        setTrade(item);
        setPost(null);
      }
    }
  }, [item]);

  useEffect(() => {
    if (!Array.isArray(messages) || messages.length === 0) return;
    if (!myUserId || !selectedUserId) return;

    const myMsgs = messages.filter(m => m?.senderId === myUserId);
    const theirMsgs = messages.filter(m => m?.senderId === selectedUserId);

    if (myMsgs.length > 1 && theirMsgs.length > 1) {
      setCanRate(true);
    } else {
      setCanRate(false);
    }
  }, [messages, myUserId, selectedUserId]);

  // ✅ FIRESTORE ONLY: Check if user already rated
  useEffect(() => {
    if (!selectedUserId || !myUserId || !firestoreDB) return;

    const reviewDocId = `${selectedUserId}_${myUserId}`; // toUser_fromUser
    const reviewRef = doc(firestoreDB, "reviews", reviewDocId);

    getDoc(reviewRef)
      .then(snapshot => {
        if (snapshot.exists() && snapshot.data()?.rating) {
          setHasRated(true);
        } else {
          setHasRated(false);
        }
      })
      .catch(error => {
        console.error("Error checking existing rating:", error);
        setHasRated(false);
      });
  }, [selectedUserId, myUserId, firestoreDB]);


  // ✅ Safety check for bannedUsers array
  const isBanned = useMemo(() => {
    if (!selectedUserId) return false;
    const banned = Array.isArray(bannedUsers) ? bannedUsers : [];
    return banned.includes(selectedUserId);
  }, [bannedUsers, selectedUserId]);

  // ── Chat availability ────────────────────────────────────────────────────
  // Which switch applies is decided by the door: the Trades screen pushes
  // PrivateChatTrade, everything else (inbox, feed, leaderboard, online list,
  // profiles) is general. The same thread can therefore be trade-type now and
  // general-type when reopened from the inbox — that's intended.
  // Some navigators render this screen through a render-prop, so the `route`
  // prop isn't guaranteed to carry `name` — fall back to the hook.
  const navRoute = useRoute();
  const routeName = route?.name || navRoute?.name;
  const chatType = useMemo(() => chatTypeForRoute(routeName), [routeName]);

  const [theirAvailability, setTheirAvailability] = useState(null);
  useEffect(() => {
    let cancelled = false;
    if (!appdatabase || !selectedUserId) { setTheirAvailability(null); return undefined; }
    fetchChatAvailability(appdatabase, selectedUserId).then((a) => {
      if (!cancelled) setTheirAvailability(a);
    });
    return () => { cancelled = true; };
  }, [appdatabase, selectedUserId]);

  // Blocks in both directions: 'them' = they switched this door off,
  // 'me' = I did, and I can't message anyone through it either.
  const chatBlockedBy = useMemo(
    () => resolveChatBlock(chatType, user, theirAvailability),
    [chatType, user, theirAvailability]
  );
  const isChatUnavailable = !!chatBlockedBy;

  // Safe chat — 'me' | 'them' | 'both' | null. Turns on as soon as EITHER
  // participant is under 13, and then applies to BOTH of them: vetted
  // templates only, no free text, no photos. The partner's side comes from
  // the server (their DOB is private) and rides along on the availability
  // read, so this costs no extra round trip. See Helper/ageGate.js; the
  // Postgres trigger is what actually enforces it.
  const rawSafeChatMode = useMemo(
    () => resolveSafeChat(user?.dateOfBirth, theirAvailability?.safeChatMode),
    [user?.dateOfBirth, theirAvailability?.safeChatMode]
  );
  // Admins and full moderators keep a normal keyboard so support and
  // enforcement messages still work — the same two roles the profanity filter
  // already exempts, and the same exemption safe_chat_staff_exempt() applies
  // server-side. It is one-directional: the minor on the other side is still
  // restricted to templates.
  const canBypassSafeChat = !!isAdmin || (!!user?.isModerator && !user?.isBabyMod);
  const safeChatMode = canBypassSafeChat ? null : rawSafeChatMode;
  const isSafeChat = !!safeChatMode;

  const isDarkMode = theme === 'dark';
  const styles = useMemo(() => getStyles(isDarkMode), [isDarkMode]);

  // Generate a unique chat key
  const chatKey = useMemo(
    () =>
      myUserId < selectedUserId
        ? `${myUserId}_${selectedUserId}`
        : `${selectedUserId}_${myUserId}`,
    [myUserId, selectedUserId]
  );

  // ✅ Track other user's last-read timestamp for blue tick read receipts
  const otherLastRead = useOtherLastRead(myUserId, selectedUserId);

  // ✅ Memoize getUserPoints
  const getUserPoints = useCallback(async (userId) => {
    if (!userId || !appdatabase) return 0;
    try {
      const snapshot = await get(ref(appdatabase, `/users/${userId}/rewardPoints`));
      return snapshot.exists() ? Number(snapshot.val()) || 0 : 0;
    } catch (error) {
      console.error('Error getting user points:', error);
      return 0;
    }
  }, [appdatabase]);

  // ✅ Memoize updateUserPoints
  const updateUserPoints = useCallback(async (userId, pointsToAdd) => {
    if (!userId || !appdatabase) return;
    if (typeof pointsToAdd !== 'number' || isNaN(pointsToAdd)) {
      console.error('Invalid pointsToAdd value');
      return;
    }
    try {
      const latestPoints = await getUserPoints(userId);
      const newPoints = Number(latestPoints) + Number(pointsToAdd);
      await update(ref(appdatabase, `/users/${userId}`), { rewardPoints: newPoints });
      if (updateLocalStateAndDatabase && typeof updateLocalStateAndDatabase === 'function') {
        updateLocalStateAndDatabase('rewardPoints', newPoints);
      }
    } catch (error) {
      console.error('Error updating user points:', error);
    }
  }, [getUserPoints, appdatabase, updateLocalStateAndDatabase]);
  // (clearActiveChat on blur lives in the focus effect that sets it — a second
  // effect here wrote the same RTDB null on every exit.)
  // ✅ Memoize handleRating - FIRESTORE ONLY (no RTDB)
  const handleRating = useCallback(async () => {
    if (!rating || rating < 1 || rating > 5) {
      showErrorMessage(t('chat.error'), t('chat.rating_select_first'));
      return;
    }

    // ✅ Safety checks
    if (!selectedUserId || !myUserId || !firestoreDB) {
      showErrorMessage(t('chat.error'), t('chat.rating_missing_data'));
      return;
    }

    // ✅ Ban check — banned users cannot rate/review others (covers email + device ban)
    if (isMeBanned) {
      const reason = myBanDetails?.reason || 'Access Denied';
      showErrorMessage(t("chat.access_denied", { defaultValue: 'Access Denied' }), t("chat.banned_message", { defaultValue: `You are banned: ${reason}` }));
      return;
    }

    try {
      setStartRating(true);

      // ✅ FIRESTORE ONLY: Read existing rating from reviews collection
      const reviewDocId = `${selectedUserId}_${myUserId}`; // toUser_fromUser
      const reviewRef = doc(firestoreDB, "reviews", reviewDocId);
      const existingReviewSnap = await getDoc(reviewRef);
      const oldRating = existingReviewSnap.exists() ? existingReviewSnap.data()?.rating : undefined;

      // ✅ FIRESTORE ONLY: Read current summary from user_ratings_summary
      const summaryRef = doc(firestoreDB, 'user_ratings_summary', selectedUserId);
      const summarySnap = await getDoc(summaryRef);
      const summaryData = summarySnap.exists() ? summarySnap.data() : null;
      const oldAverage = summaryData?.averageRating || 0;
      const oldCount = summaryData?.count || 0;

      let newAverage = 0;
      let newCount = oldCount;

      // A summary reset to 0 (or one that lost count of my old rating) made the
      // update branch divide by zero; the NaN/Infinity average then failed the
      // Firestore rule (0..5) and the rating could never be saved. Count it as
      // new in that case, and keep the average inside the rule's range.
      if (oldRating !== undefined && oldRating !== null && oldCount > 0) {
        // 🔁 Updating existing rating
        newAverage = ((oldAverage * oldCount) - oldRating + rating) / oldCount;
      } else {
        // 🆕 New rating
        newCount = oldCount + 1;
        newAverage = ((oldAverage * oldCount) + rating) / newCount;
      }
      newAverage = Number.isFinite(newAverage) ? Math.min(5, Math.max(0, newAverage)) : rating;

      // ✅ FIRESTORE ONLY: Update user_ratings_summary (single source of truth)
      await setDoc(
        summaryRef,
        {
          averageRating: parseFloat(newAverage.toFixed(2)),
          count: newCount,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      // ✅ FIRESTORE ONLY: Save/update rating in reviews collection (even without text review)
      // This ensures we track who rated whom, even if they didn't write a review
      const now = serverTimestamp();
      const isUpdate = existingReviewSnap.exists();

      await setDoc(
        reviewRef,
        {
          fromUserId: myUserId,
          toUserId: selectedUserId,
          rating,
          userName: user?.displayName || user?.displayname || null,
          createdAt: isUpdate ? existingReviewSnap.data()?.createdAt ?? now : now,
          updatedAt: now,
          edited: isUpdate,
        },
        { merge: true }
      );

      // ✅ Optional review text in Firestore
      const trimmedReview = (reviewText || "").trim();
      let reviewWasSaved = false;
      let reviewWasUpdated = false;

      if (trimmedReview) {
        // Update review with text
        await setDoc(
          reviewRef,
          {
            review: trimmedReview,
            updatedAt: now,
            edited: isUpdate,
          },
          { merge: true }
        );

        reviewWasSaved = true;
        reviewWasUpdated = isUpdate;
      }

      // 🏅 Badge checks (fire-and-forget) — these were never wired up before,
      // so the promised Reviewer / 5-Star badges were never granted
      if (appdatabase) {
        if (!isUpdate) {
          // Reviewer badge: counts reviews I've left (25+ → 'reviewer')
          incrementAndCheckBadge(appdatabase, myUserId, 'reviewCount', REVIEW_BADGE_THRESHOLDS);
        }
        // 5-Star badge for the rated user (4.5+ avg with 50+ reviews)
        checkFiveStarBadge(appdatabase, selectedUserId, newAverage, newCount);
      }

      // 🎉 feedback based on whether we actually saved a text review
      showSuccessMessage(
        t('chat.success'),
        reviewWasSaved
          ? reviewWasUpdated
            ? t('chat.rating_review_updated')
            : t('chat.rating_thanks_review')
          : t('chat.rating_thanks_rating')
      );

      setShowRatingModal(false);
      setHasRated(true);
      setReviewText('');
      if (user?.id) {
        await updateUserPoints(user.id, 100);
      }
      setStartRating(false);

      // No ad after a rating/review (owner decision 2026-11-04, revenue LOG "Ad diet").

    } catch (error) {
      console.error("Rating error:", error);
      showErrorMessage(t('chat.error'), t('chat.rating_submit_error'));
      setStartRating(false);
    }
  }, [rating, selectedUserId, myUserId, firestoreDB, appdatabase, reviewText, user?.id, user?.displayName, updateUserPoints, localState?.isPro, isMeBanned, myBanDetails]);






  // Load messages with pagination. Supabase composite cursor on
  // (created_at desc, id desc); returns newest-first already, matching
  // the inverted-FlatList render order.
  const loadMessages = useCallback(
    async (reset = false) => {
      if (!chatKey) return;

      if (reset) {
        initialLoadDoneRef.current = false;
        const cached = messageCache.get(chatKey);
        if (cached?.length) {
          // Paint the last-seen messages now; the fresh page merges in below.
          setMessages(cached);
          setLoading(false);
          oldestCursorRef.current = cursorOf(cached[cached.length - 1]);
        } else {
          setLoading(true);
          setMessages([]);
          oldestCursorRef.current = null;
        }
      } else {
        if (paginatingRef.current) return;
        paginatingRef.current = true;
        setIsPaginating(true);
      }

      try {
        const limitSize = reset ? INITIAL_PAGE_SIZE : PAGE_SIZE;
        const before = reset ? null : oldestCursorRef.current;

        const parsedMessages = await loadPrivateMessages(chatKey, { limit: limitSize, before });

        if (parsedMessages.length === 0) {
          if (!reset) {
            // No more older messages — disable further pagination.
            oldestCursorRef.current = null;
          }
          return;
        }

        if (reset) {
          // The fresh newest page wins. Rows already on screen survive only
          // if they sit outside its time range: older ones (cached history the
          // user may be scrolled into) and newer ones (realtime inserts that
          // landed while this request was in flight). A row inside the range
          // but missing from it was deleted, so it goes.
          const newestFresh = parsedMessages[0]?.timestamp || 0;
          const oldestFresh = parsedMessages[parsedMessages.length - 1]?.timestamp || 0;
          const freshIds = new Set(parsedMessages.map(m => String(m?.id)));
          setMessages(prev => {
            const keep = (Array.isArray(prev) ? prev : []).filter(m => m
              && !freshIds.has(String(m.id))
              && ((m.timestamp || 0) < oldestFresh || (m.timestamp || 0) > newestFresh));
            const merged = [...parsedMessages, ...keep]
              .sort((a, b) => (b?.timestamp || 0) - (a?.timestamp || 0));
            oldestCursorRef.current = cursorOf(merged[merged.length - 1]);
            return merged;
          });
          return;
        }

        setMessages(prev => {
          if (!Array.isArray(prev)) return parsedMessages;
          const existingIds = new Set(prev.map(m => String(m?.id)));
          const onlyNew = parsedMessages.filter(m => !existingIds.has(String(m?.id)));
          // Append older page; resort to keep descending invariant.
          const combined = [...prev, ...onlyNew];
          return combined.sort((a, b) => (b?.timestamp || 0) - (a?.timestamp || 0));
        });

        // Cursor = oldest row in this page (last element after descending sort).
        oldestCursorRef.current = cursorOf(parsedMessages[parsedMessages.length - 1]);
      } catch (err) {
        console.warn('Error loading messages:', err);
      } finally {
        if (reset) {
          setLoading(false);
          initialLoadDoneRef.current = true;
        } else {
          paginatingRef.current = false;
          setIsPaginating(false);
        }
      }
    },
    [chatKey],
  );




  // ✅ Only load messages when chatKey actually changes (not when loadMessages reference changes)
  useEffect(() => {
    if (!chatKey) return;

    // Only reset if chatKey actually changed
    const currentChatKey = chatKey;
    const previousChatKey = previousChatKeyRef.current;

    if (currentChatKey !== previousChatKey) {
      // Chat changed - reset and load messages
      previousChatKeyRef.current = currentChatKey;
      loadMessages(true);
    } else if (previousChatKey === null) {
      // Initial load
      previousChatKeyRef.current = currentChatKey;
      loadMessages(true);
    }
    // If chatKey hasn't changed, don't reload (preserves existing messages)
  }, [chatKey, loadMessages]);

  const handleDeleteMessage = useCallback(async (messageId) => {
    if (!messageId) return;
    try {
      await softDeletePrivateMessage(messageId, myUserId);
      setMessages(prev => prev.filter(m => m.id !== messageId));
    } catch (e) {
      Alert.alert(t('chat.error'), t('chat.delete_error'));
    }
  }, [myUserId, t]);

  // Keep the session cache and the gap-fill ref in step with what's on screen.
  useEffect(() => {
    messagesRef.current = messages;
    writeCachedMessages(chatKey, messages);
  }, [chatKey, messages]);

  const handleLoadMore = useCallback(() => {
    // ✅ Prevent loading if already paginating or no more messages. The ref
    // (not the state) is the guard: onEndReached can fire twice before the
    // isPaginating re-render lands.
    if (paginatingRef.current || !oldestCursorRef.current) {
      return;
    }
    // explicitly say "this is NOT a reset"
    loadMessages(false);
  }, [loadMessages]);
  // ✅ Memoize groupItems
  const groupItems = useCallback((items) => {
    if (!Array.isArray(items)) return [];
    const grouped = {};
    items.forEach((item) => {
      if (!item || typeof item !== 'object') return;
      const key = `${item.name || ''}-${item.type || ''}`;
      if (grouped[key]) {
        grouped[key].count = (grouped[key].count || 0) + 1;
      } else {
        grouped[key] = {
          ...item,
          count: 1
        };
      }
    });
    return Object.values(grouped);
  }, []);

  // ✅ Memoize formatName
  const formatName = useCallback((name) => {
    if (!name || typeof name !== 'string') return '';
    let formattedName = name.replace(/^\+/, '');
    formattedName = formattedName.replace(/\s+/g, '-');
    return formattedName;
  }, []);

  useEffect(() => {
    if (!myUserId || !selectedUserId || !appdatabase) return;

    const chatId = [myUserId, selectedUserId].sort().join('_');
    const tradeRef = ref(appdatabase, `private_messages/${chatId}/trade`);
    const postRef = ref(appdatabase, `private_messages/${chatId}/post`);

    if (item && typeof item === 'object') {
      if (item.hasItems || item.wantsItems) {
        // ✅ Trade item — persist to trade ref
        setTrade(item);
        setPost(null);
        set(tradeRef, item).catch((error) => {
          console.error("Error updating trade in Firebase:", error);
        });
      } else if (item.desc !== undefined || item.imageUrl) {
        // ✅ Post item — persist to post ref
        setPost(item);
        setTrade(null);
        set(postRef, {
          desc: item.desc || '',
          imageUrl: Array.isArray(item.imageUrl) ? item.imageUrl.slice(0, 1) : [],
          displayName: item.displayName || '',
          selectedTags: item.selectedTags || [],
        }).catch((error) => {
          console.error("Error updating post in Firebase:", error);
        });
      } else {
        setTrade(item);
        setPost(null);
        set(tradeRef, item).catch((error) => {
          console.error("Error updating trade in Firebase:", error);
        });
      }
    } else {
      // ✅ No item in props — check Firebase for trade or post
      get(tradeRef)
        .then((snapshot) => {
          if (snapshot.exists()) {
            const tradeData = snapshot.val();
            if (tradeData && typeof tradeData === 'object') {
              setTrade(tradeData);
            }
          }
        })
        .catch((error) => {
          console.error("Error fetching trade from Firebase:", error);
        });
      get(postRef)
        .then((snapshot) => {
          if (snapshot.exists()) {
            const postData = snapshot.val();
            if (postData && typeof postData === 'object') {
              setPost(postData);
            }
          }
        })
        .catch((error) => {
          console.error("Error fetching post from Firebase:", error);
        });
    }
  }, [item, myUserId, selectedUserId, appdatabase]);

  // ✅ Memoize grouped items
  const groupedHasItems = useMemo(() => {
    if (!trade || !trade.hasItems || !Array.isArray(trade.hasItems)) return [];
    return groupItems(trade.hasItems);
  }, [trade?.hasItems, groupItems]);

  const groupedWantsItems = useMemo(() => {
    if (!trade || !trade.wantsItems || !Array.isArray(trade.wantsItems)) return [];
    return groupItems(trade.wantsItems);
  }, [trade?.wantsItems, groupItems]);


  // ✅ Memoize sendMessage
  // `offer` (6th arg): a trade_offer payload from the calculator's counter
  // flow (CounterOffer/counterOffer.js). It travels in `fruits` as an object,
  // with a readable `text` fallback for app versions that predate it.
  // Resolves true once the message is stored.
  const sendMessage = useCallback(async (text, image, fruits, replyToMsg, tpl = null, offer = null) => {
    const isOffer = isTradeOffer(offer);
    // Server-side guard for the availability switches. The input is already
    // disabled when this door is off, so this only catches a stale screen —
    // e.g. they switched it off while this chat was sitting open.
    if (chatBlockedBy) {
      showErrorMessage(
        t('home.alert.error'),
        chatBlockedBy === 'them'
          ? t(`chat.unavailable_them_${chatType}`, {
            defaultValue: chatType === 'trade'
              ? "This user isn't accepting trade chats right now."
              : "This user isn't accepting messages right now.",
          })
          : t(`chat.unavailable_me_${chatType}`, {
            defaultValue: chatType === 'trade'
              ? "You've turned off trade chat. Turn it back on in Settings to send messages."
              : "You've turned off general chat. Turn it back on in Settings to send messages.",
          })
      );
      return;
    }

    const trimmedText = isOffer ? offerFallbackText(offer, t) : (text || '').trim(); // safe guard
    // Handle both single image (string) and multiple images (array)
    const hasImage = !!image && (typeof image === 'string' || (Array.isArray(image) && image.length > 0));
    const hasFruits = Array.isArray(fruits) && fruits.length > 0;

    // ✅ Validate fruits count - maximum 18 fruits allowed
    if (hasFruits && fruits.length > MAX_FRUITS_PER_MESSAGE) {
      showErrorMessage(t("home.alert.error"), t('chat.max_items_per_message', { max: MAX_FRUITS_PER_MESSAGE }));
      return;
    }

    // Block only if there's no text, no image AND no fruits
    if (!trimmedText && !hasImage && !hasFruits && !isOffer) {
      showErrorMessage(t("home.alert.error"), t("chat.cannot_empty"));
      return;
    }

    // Safe chat (either side under 13): photos are out, and any text must be
    // an exact vetted template or the sender's own saved game ID. The input
    // renders no keyboard in this mode, so reaching here with free text means
    // a stale screen — the partner's age arrived after this view mounted.
    // The Postgres trigger rejects it regardless; failing here just turns a
    // confusing server error into a clear message.
    if (isSafeChat) {
      // An offer's item names and text are not vetted templates, so it never
      // goes into a safe chat (the trigger would reject the text anyway).
      if (isOffer) {
        showErrorMessage(
          t('chat.safe_mode_title', { defaultValue: 'Safe Chat' }),
          t('counter_offer.safe_chat_blocked', { defaultValue: "Counter offers can't be sent in this chat." })
        );
        return;
      }
      if (hasImage) {
        showErrorMessage(
          t('chat.safe_mode_title', { defaultValue: 'Safe Chat' }),
          t('chat.safe_mode_no_images', {
            defaultValue: 'Photos cannot be sent in this chat.',
          })
        );
        return;
      }
      if (trimmedText && !isAllowedSafeMessage(tpl, trimmedText)) {
        showErrorMessage(
          t('chat.safe_mode_title', { defaultValue: 'Safe Chat' }),
          t('chat.safe_mode_blocked', {
            defaultValue: 'In this chat you can only send ready-made messages. Tap the messages button to pick one.',
          })
        );
        return;
      }
    }

    // ✅ Ban check
    if (isMeBanned) {
      const reason = myBanDetails?.reason || 'Access Denied';
      showErrorMessage(t("chat.access_denied", { defaultValue: 'Access Denied' }), t("chat.banned_message", { defaultValue: `You are banned: ${reason}` }));
      return;
    }

    // ✅ Strike/Temporal Ban Check
    if (strikeInfo) {
      const { strikeCount, bannedUntil } = strikeInfo;
      // Server-time estimate — a raw Date.now() here let users roll the
      // device clock forward to slip past temp bans. (isMeBanned above is
      // the authoritative server-probed gate; this block is the friendly
      // time-remaining message.)
      const now = serverNowMs();

      // Permanent ban
      if (bannedUntil === 'permanent') {
        showMessage({
          message: t('chat.permanently_banned_title'),
          description: t('chat.permanently_banned_message'),
          type: 'danger',
        });
        return;
      }

      // Temporary ban (timestamp in ms)
      if (typeof bannedUntil === 'number' && now < bannedUntil) {
        const totalMinutes = Math.ceil((bannedUntil - now) / 60000);
        const hours = Math.floor(totalMinutes / 60);
        const minutes = totalMinutes % 60;
        const timeLeftText = hours > 0
          ? t('chat.duration_hours_minutes', { hours, minutes })
          : t('chat.duration_minutes', { minutes });

        showMessage({
          message: t('chat.strike_title', { count: strikeCount }),
          description: t('chat.strike_time_left', { time: timeLeftText }),
          type: 'warning',
          duration: 5000,
        });
        return;
      }
    }

    // ✅ Safety checks
    if (!myUserId || !selectedUserId || !appdatabase) {
      showErrorMessage(t("home.alert.error"), t('chat.rating_missing_data'));
      return;
    }

    // ✅ Content filter backstop (kid-safety) — profanity/abuse/NSFW words.
    // Input box already validates; this guards any other send path. Admins and
    // full moderators (not baby mods) bypass. Links handled at input layer.
    // An offer's text is built from catalogue names, not typed.
    if (trimmedText && !isOffer) {
      const canBypassModeration = !!isAdmin || (!!user?.isModerator && !user?.isBabyMod);
      const validation = validateContent(trimmedText, { skipLinkCheck: true, skipAll: canBypassModeration });
      if (!validation.isValid) {
        showErrorMessage(t('chat.content_not_allowed', { defaultValue: 'Content Not Allowed' }), validation.reason || t('chat.inappropriate_content', { defaultValue: 'Inappropriate content detected.' }));
        return;
      }
    }

    // Connection check — catches WiFi networks that block Firebase WebSocket connections.
    // Without this, the message silently queues in the local RTDB buffer, appears sent
    // to the sender, but never reaches Firebase servers or the other user.
    if (!isRTDBConnected) {
      showErrorMessage(t('chat.no_connection_title'), t('chat.no_connection_message'));
      return;
    }

    // ⚠️ NOTE: Block prevention check is missing here
    // Currently, blocked users can still send messages (they're just filtered on receiver's side)
    // See BLOCK_FUNCTIONALITY_ANALYSIS.md for details and recommended solution

    // An offer arrives from the calculator; whatever is typed in the box stays.
    if (!isOffer) setInput(''); // clear input, image & fruits already cleared in PrivateMessageInput

    const timestamp = Date.now();
    const chatId = [myUserId, selectedUserId].sort().join('_');

    // Normalize image input to single + array form. Supabase stores both;
    // the legacy single-image field stays for old-app fallback, the array
    // is the new canonical form for multi-image sends.
    let imageUrl = null;
    let imageUrls = null;
    if (hasImage) {
      if (Array.isArray(image)) {
        imageUrls = image;
        imageUrl = image[0] ?? null;
      } else {
        imageUrl = image;
      }
    }

    const replyToPayload = replyToMsg ? {
      id: replyToMsg.id,
      text: replyToMsg.text || '',
      senderId: replyToMsg.senderId,
      imageUrl: replyToMsg.imageUrl || null,
      imageUrls: replyToMsg.imageUrls || null,
      hasFruits: replyToMsg.fruits && replyToMsg.fruits.length > 0,
      fruitsCount: replyToMsg.fruits ? replyToMsg.fruits.length : 0,
    } : null;

    // What to show as last message in the inbox row.
    const imageCount = Array.isArray(image) ? image.length : (image ? 1 : 0);
    const lastMessagePreview = isOffer
      ? t('counter_offer.preview', { defaultValue: '🔁 Counter offer' })
      : (tpl === GAME_ID_TEMPLATE_ID
        ? t('chat.message_preview_game_id', {
          name: trimmedText,
          defaultValue: 'Game ID: {{name}}',
        })
        : trimmedText) ||
      (hasImage ? (imageCount > 1 ? t('chat.message_preview_photos', { count: imageCount }) : t('chat.message_preview_photo')) : hasFruits ? t('chat.message_preview_pets', { count: fruits.length }) : '');

    // Identity fields written only on first message per session — saves
    // ~200 bytes per subsequent send. RPC coalesces NULL → preserves
    // existing values, so passing null on subsequent sends is correct.
    const senderKey = `${myUserId}_${selectedUserId}`;
    const receiverKey = `${selectedUserId}_${myUserId}`;
    const writeSenderIdentity = !metaIdentityWrittenRef.current.has(senderKey);
    const writeReceiverIdentity = !metaIdentityWrittenRef.current.has(receiverKey);

    try {
      // Insert the message body. Realtime listener will feed it back into
      // the messages array; we don't optimistic-render (matches prior RTDB
      // behaviour — wait for server-side commit before reflecting).
      await sendPrivateMessage({
        chatId,
        senderId: myUserId,
        recipientId: selectedUserId,
        text: trimmedText || null,
        imageUrl,
        imageUrls,
        fruits: isOffer ? offer : (hasFruits ? fruits : []),
        replyTo: replyToPayload,
        OS: Platform.OS,
        // The offer id doubles as the idempotency key, so a retried send of the
        // same counter offer can never post it twice.
        clientMsgId: isOffer ? offer.id : newClientMsgId(),
        // Stamp the door so the server can enforce the recipient's chat
        // availability without trusting this client to have done it.
        origin: chatType,
        // Vetted-template id, so the reader can render the phrase in their own
        // language and the server can verify the text against the canonical
        // copy. Set on every drawer send, required on every safe-chat send.
        tpl,
      });
      trackGrowthEvent('chat_message_send', { room: 'private', chat_type: String(chatType || 'general'), offer: isOffer ? 1 : 0 }); // analytics 2026-11-27

      // Atomic two-sided chat_meta_data upsert. Replaces the prior
      // RTDB multi-path update. Sender stays at unread=0; receiver
      // unread bumps by 1. muted preserved on existing rows.
      // Fire-and-forget — meta lag is acceptable; mirror CF won't run for
      // new-app sends anyway since we no longer write RTDB chat_meta_data.
      sendPrivateChatMeta({
        partnerUid: selectedUserId,
        lastMessage: lastMessagePreview,
        timestampMs: timestamp,
        // Names are stored data shown to the other person — keep the
        // fallback English rather than the sender's UI language.
        senderName: writeReceiverIdentity ? (user?.displayName || 'Anonymous') : null,
        senderAvatar: writeReceiverIdentity
          ? (user?.avatar || 'https://bloxfruitscalc.com/wp-content/uploads/2025/display-pic.png')
          : null,
        receiverName: writeSenderIdentity ? (selectedUser?.sender || 'Anonymous') : null,
        receiverAvatar: writeSenderIdentity
          ? (selectedUser?.avatar || 'https://bloxfruitscalc.com/wp-content/uploads/2025/display-pic.png')
          : null,
      }).catch((err) => console.warn('[PrivateChat] sendPrivateChatMeta failed:', err?.message));

      if (writeSenderIdentity) metaIdentityWrittenRef.current.add(senderKey);
      if (writeReceiverIdentity) metaIdentityWrittenRef.current.add(receiverKey);

      setReplyTo(null);
      hasSentMessageRef.current += 1; // ✅ Track message count (for exit ad)

      // 🔥 Update streak (fire-and-forget, non-blocking)
      updateStreak(firestoreDB, myUserId, selectedUserId).catch(() => { });
      return true;
    } catch (error) {
      // The DB trigger rejects sends through a door the recipient has closed.
      // We only get here if they flipped the switch after this screen loaded —
      // so refresh their availability and let the banner explain, rather than
      // showing a generic failure.
      // Safe chat rejected it server-side. Reaching here means this screen
      // still thought the thread was unrestricted — the partner's DOB had not
      // landed yet when the send started. Refresh it so the input switches to
      // the template picker, and say plainly what happened.
      if (String(error?.message || '').includes('SAFE_CHAT_')) {
        if (appdatabase && selectedUserId) {
          fetchChatAvailability(appdatabase, selectedUserId).then(setTheirAvailability);
        }
        Alert.alert(
          t('chat.safe_mode_title', { defaultValue: 'Safe Chat' }),
          String(error.message).includes('NO_IMAGES')
            ? t('chat.safe_mode_no_images', {
              defaultValue: 'Photos cannot be sent in this chat.',
            })
            : t('chat.safe_mode_blocked', {
              defaultValue: 'In this chat you can only send ready-made messages. Tap the messages button to pick one.',
            })
        );
        return;
      }

      if (String(error?.message || '').includes('RECIPIENT_CHAT_UNAVAILABLE')) {
        if (appdatabase && selectedUserId) {
          fetchChatAvailability(appdatabase, selectedUserId).then(setTheirAvailability);
        }
        Alert.alert(
          t('chat.error'),
          t(`chat.disabled_banner_them_${chatType}`, {
            defaultValue: chatType === 'trade'
              ? 'This user has disabled trade chat. You cannot message them from a trade.'
              : 'This user has disabled chat. You cannot message them right now.',
          })
        );
        return;
      }
      console.error("Error sending message:", error);
      Alert.alert(t('chat.error'), t('chat.send_error'));
    }
  }, [myUserId, selectedUserId, selectedUser, user, t, strikeInfo, isMeBanned, myBanDetails, isRTDBConnected, firestoreDB, isAdmin, chatBlockedBy, chatType, appdatabase, isSafeChat]);

  // "Trade in game" line in the safety strip: the same invite as the
  // quick-messages drawer row. The strip's Join chip opens the server.
  const sendTradeInvite = useCallback(() => {
    const tpl = TEMPLATE_BY_ID[TRADE_SERVER_TEMPLATE_ID];
    return sendMessage(tpl.en, null, [], null, tpl.id);
  }, [sendMessage]);

  // ── Counter offer (CounterOffer/counterOffer.js) ─────────────────────────
  // The calculator opens this chat with route.params.pendingOffer. Sent once,
  // after the partner's availability has loaded (that read also carries the
  // safe-chat flag), so a closed door or a safe chat is caught before sending.
  const navigation = useNavigation();
  const pendingOffer = route?.params?.pendingOffer;
  const sentOfferIdsRef = useRef(new Set());
  useEffect(() => {
    if (!isTradeOffer(pendingOffer) || !myUserId || !selectedUserId) return;
    if (theirAvailability === null) return;
    if (sentOfferIdsRef.current.has(pendingOffer.id)) return;
    sentOfferIdsRef.current.add(pendingOffer.id);
    navigation.setParams({ pendingOffer: undefined });
    sendMessage(null, null, [], null, null, pendingOffer).then((ok) => {
      if (ok) notifyCounterSent(pendingOffer.id);
    });
  }, [pendingOffer, myUserId, selectedUserId, theirAvailability, sendMessage, navigation]);

  // Accept / Decline / Cancel / Mark completed / Didn't happen: one UPDATE of
  // the offer message, compare-and-set on the status it had on screen.
  const handleOfferAction = useCallback(async (message, action) => {
    const offer = message?.tradeOffer;
    if (!offer || !message?.id || !myUserId) return;
    const viewerIsSender = message.senderId === myUserId;
    if (!canApplyOfferAction(offer, action, viewerIsSender)) return;
    if (isMeBanned) {
      showErrorMessage(t('chat.access_denied', { defaultValue: 'Access Denied' }), t('chat.banned_message', { defaultValue: 'You are banned.' }));
      return;
    }
    const next = applyOfferAction(offer, action, myUserId);
    try {
      const ok = await updatePrivateMessageOffer(message.id, next, offer.status);
      if (!ok) {
        showErrorMessage(t('home.alert.error'), t('counter_offer.already_changed', { defaultValue: 'This offer was already updated.' }));
        return;
      }
      // Realtime echoes the same row; painting it now keeps the tap snappy.
      setMessages((prev) => (Array.isArray(prev)
        ? prev.map((m) => (String(m?.id) === String(message.id) ? { ...m, tradeOffer: next } : m))
        : prev));
    } catch (error) {
      console.warn('[PrivateChat] offer update failed:', error?.message);
      showErrorMessage(t('home.alert.error'), t('counter_offer.update_failed', { defaultValue: "Couldn't update the offer. Try again." }));
    }
  }, [myUserId, isMeBanned, t]);



  useFocusEffect(
    useCallback(() => {
      if (!user?.id || !selectedUserId) return;

      // Set activeChats FIRST so the notifyNewMessage HTTPS CF sees the
      // user as active before we reset unread_count — prevents the race
      // where a message arrives in the gap and sends a spurious push to
      // someone already in the chat. Then clear the badge in Supabase.
      // (We no longer write RTDB chat_meta_data — clean-cut: new app is
      // Supabase-only for chat metadata.)
      setActiveChat(user.id, chatKey).then(() => {
        resetUnreadCount(user.id, selectedUserId); // fire-and-forget
      });
      // While this chat is open the Inbox and the header badge show it as
      // read, even as the partner's messages raise the server count.
      setActiveChatPartner(user.id, selectedUserId);

      // ✅ Mark messages as read — but only if the user has read receipts ON.
      // Otherwise the other side would see a blue tick on their messages
      // even though we're hiding it locally — that's the user-visible bug
      // ("I turned off read receipts but they still see I read it").
      if (localState?.showReadReceipts !== false) {
        updateLastRead(selectedUserId);
      }

      // ✅ Reset refs when entering chat (for exit ad logic)
      hasSentMessageRef.current = 0;
      chatEnterTimeRef.current = Date.now();
      unreadWhileFocusedRef.current = false;

      return () => {
        clearActiveChat(user.id);
        // Land any debounced read receipt now instead of waiting out the window.
        flushLastRead(selectedUserId);
        // Phantom-badge fix: messages received while we were viewing bumped
        // our unread_count server-side. Clear it once on blur, but only if a
        // partner message actually arrived — keeps this to ~1 extra write per
        // visit (and zero for quiet visits). clearActiveChatPartner also
        // zeroes the cached Inbox row now, and reports whether the server
        // still holds unread for this chat (e.g. a message that landed
        // between the focus reset and the realtime subscription).
        const serverHasUnread = clearActiveChatPartner(user.id, selectedUserId);
        if (unreadWhileFocusedRef.current || serverHasUnread) {
          unreadWhileFocusedRef.current = false;
          resetUnreadCount(user.id, selectedUserId); // fire-and-forget
        }
      };
    }, [user?.id, selectedUserId, chatKey, localState?.isPro, localState?.showReadReceipts])
  );
  // console.log(selectedUser.senderId)

  // Stable so PrivateMessageList (memo) doesn't re-render on every keystroke.
  const handleReply = useCallback((message) => setReplyTo(message), []);
  const handleCancelReply = useCallback(() => setReplyTo(null), []);

  // Handle refresh
  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await loadMessages(true);
    setRefreshing(false);
  }, [loadMessages]);




  // ✅ Supabase realtime stream for INSERT / UPDATE / DELETE on this chat.
  // INSERTs feed new messages into state (own + partner's). UPDATEs cover
  // soft-deletes — we treat `deleted=true` as a removal. Hard DELETE is
  // rare (mod path) and removes by id. Uses useFocusEffect to detach the
  // channel when navigating away (prevents stale subscriptions piling up
  // on rapid nav).
  //
  // Realtime never replays what it missed. Every SUBSCRIBED — re-focus after
  // the image viewer, or the rejoin after client.js dropped the socket in the
  // background — fetches only the rows newer than the newest on screen.
  // Before this, a message that arrived in that gap stayed invisible until the
  // chat was closed and reopened.
  useFocusEffect(
    useCallback(() => {
      if (!chatKey) return undefined;

      let active = true;
      let gapFillInFlight = false;
      const gapFill = () => {
        // Before the first page lands there's nothing to fill: that request
        // already covers everything up to now.
        if (!active || gapFillInFlight || !initialLoadDoneRef.current) return;
        gapFillInFlight = true;
        loadPrivateMessagesSince(chatKey, cursorOf(messagesRef.current[0]), { limit: 50 })
          .then((rows) => {
            if (!active || rows.length === 0) return;
            // Partner rows fetched here raised the server unread count just
            // like realtime ones: the blur handler must reset it.
            if (rows.some(m => m?.senderId && m.senderId !== myUserId)) {
              unreadWhileFocusedRef.current = true;
            }
            setMessages(prev => mergeIncoming(prev, rows));
          })
          .catch((e) => console.warn('[PrivateChat] gap-fill failed:', e?.message))
          .finally(() => { gapFillInFlight = false; });
      };

      const unsubscribe = subscribeToPrivateMessages(chatKey, {
        onStatus: (status) => {
          if (status === 'SUBSCRIBED') gapFill();
        },
        onInsert: (newMessage) => {
          if (!newMessage) return;

          // Update lastRead when a partner message arrives while we're viewing.
          // Gated on the read-receipts toggle so a recipient with read
          // receipts off doesn't accidentally signal a blue tick.
          if (newMessage.senderId && newMessage.senderId !== myUserId) {
            // Mark that our unread_count was bumped while focused so the
            // blur cleanup clears it (see useFocusEffect above).
            unreadWhileFocusedRef.current = true;
            if (localState?.showReadReceipts !== false) {
              updateLastRead(selectedUserId);
            }
          }

          // Idempotent on id / client_msg_id, newest-first, capped at MAX_LIVE.
          setMessages(prev => mergeIncoming(prev, [newMessage]));
        },
        onUpdate: (updated) => {
          if (!updated) return;
          setMessages(prev => {
            if (!Array.isArray(prev)) return prev;
            if (updated.deleted) {
              // Soft-delete propagates to all clients as deleted=true.
              return prev.filter(m => String(m?.id) !== String(updated.id));
            }
            return prev.map(m => (String(m?.id) === String(updated.id) ? updated : m));
          });
        },
        onDelete: (id) => {
          if (!id) return;
          setMessages(prev =>
            Array.isArray(prev) ? prev.filter(m => String(m?.id) !== String(id)) : prev,
          );
        },
      });

      return () => {
        active = false;
        unsubscribe();
      };
    }, [chatKey, myUserId, localState?.showReadReceipts])
  );





  return (
    <>

      <GestureHandlerRootView>


        <View style={[styles.container, noTabBar && { paddingBottom: Platform.OS === 'ios' ? 34 : 48 }]}>

          <ConditionalKeyboardWrapper style={{ flex: 1 }} privatechatscreen={true}>
            {/* <View style={{ flex: 1 }}> */}
            {trade && (
              <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, paddingVertical: 4, borderBottomColor: isDarkMode ? '#333' : '#e5e7eb', borderBottomWidth: 0.5 }}>
                <View style={{ flex: 1, flexWrap: 'wrap', flexDirection: 'row', gap: 3 }}>
                  {groupedHasItems?.map((hasItem) => (
                    <View key={`${hasItem.name}-${hasItem.type}`} style={{ width: 28, alignItems: 'center' }}>
                      <Image resizeMethod="resize"
                        source={{ uri: `${localState?.imgurl?.replace(/"/g, "").replace(/\/$/, "")}/${hasItem.image?.replace(/^\//, "")}` }}
                        style={{ width: 24, height: 24 }}
                      />
                      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 1, marginTop: 1 }}>
                        {hasItem.isFly && (
                          <View style={{ backgroundColor: '#3498db', paddingHorizontal: 1, borderRadius: 3 }}>
                            <Text style={{ color: 'white', fontSize: 5 }}>F</Text>
                          </View>
                        )}
                        {hasItem.isRide && (
                          <View style={{ backgroundColor: '#e74c3c', paddingHorizontal: 1, borderRadius: 3 }}>
                            <Text style={{ color: 'white', fontSize: 5 }}>R</Text>
                          </View>
                        )}
                        {hasItem.valueType === 'm' && (
                          <View style={{ backgroundColor: '#9b59b6', paddingHorizontal: 1, borderRadius: 3 }}>
                            <Text style={{ color: 'white', fontSize: 5 }}>M</Text>
                          </View>
                        )}
                        {hasItem.valueType === 'n' && (
                          <View style={{ backgroundColor: '#2ecc71', paddingHorizontal: 1, borderRadius: 3 }}>
                            <Text style={{ color: 'white', fontSize: 5 }}>N</Text>
                          </View>
                        )}
                      </View>
                      {hasItem.count > 1 && (
                        <View style={{ position: 'absolute', top: -2, right: -2, backgroundColor: '#e74c3c', borderRadius: 6, paddingHorizontal: 2 }}>
                          <Text style={{ color: 'white', fontSize: 10 }}>{hasItem.count}</Text>
                        </View>
                      )}
                    </View>
                  ))}
                </View>
                <Image resizeMethod="resize" source={require('../../../assets/transfer.png')} style={{ width: 8, height: 8, marginHorizontal: 4 }} />
                <View style={{ flex: 1, flexWrap: 'wrap', flexDirection: 'row', gap: 3 }}>
                  {groupedWantsItems?.map((wantitem) => (
                    <View key={`${wantitem.name}-${wantitem.type}`} style={{ width: 28, alignItems: 'center' }}>
                      <Image resizeMethod="resize"
                        source={{ uri: `${localState?.imgurl?.replace(/"/g, "").replace(/\/$/, "")}/${wantitem.image?.replace(/^\//, "")}` }}
                        style={{ width: 24, height: 24 }}
                      />
                      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 1, marginTop: 1 }}>
                        {wantitem.isFly && (
                          <View style={{ backgroundColor: '#3498db', paddingHorizontal: 1, borderRadius: 3 }}>
                            <Text style={{ color: 'white', fontSize: 5 }}>F</Text>
                          </View>
                        )}
                        {wantitem.isRide && (
                          <View style={{ backgroundColor: '#e74c3c', paddingHorizontal: 1, borderRadius: 3 }}>
                            <Text style={{ color: 'white', fontSize: 5 }}>R</Text>
                          </View>
                        )}
                        {wantitem.valueType === 'm' && (
                          <View style={{ backgroundColor: '#9b59b6', paddingHorizontal: 1, borderRadius: 3 }}>
                            <Text style={{ color: 'white', fontSize: 5 }}>M</Text>
                          </View>
                        )}
                        {wantitem.valueType === 'n' && (
                          <View style={{ backgroundColor: '#2ecc71', paddingHorizontal: 1, borderRadius: 3 }}>
                            <Text style={{ color: 'white', fontSize: 5 }}>N</Text>
                          </View>
                        )}
                      </View>
                      {wantitem.count > 1 && (
                        <View style={{ position: 'absolute', top: -2, right: -2, backgroundColor: '#e74c3c', borderRadius: 6, paddingHorizontal: 2 }}>
                          <Text style={{ color: 'white', fontSize: 10 }}>{wantitem.count}</Text>
                        </View>
                      )}
                    </View>
                  ))}
                </View>
              </View>
            )}

            {/* ✅ Mini post reminder when coming from a post */}
            {!trade && post && (
              <View style={{
                flexDirection: 'row',
                alignItems: 'center',
                paddingHorizontal: 6,
                paddingVertical: 4,
                borderBottomColor: isDarkMode ? '#333' : '#e5e7eb',
                borderBottomWidth: 0.5,
                backgroundColor: isDarkMode ? '#1a1a2e' : '#F0F4FF',
                gap: 6,
              }}>
                {Array.isArray(post.imageUrl) && post.imageUrl.length > 0 && (
                  <Image resizeMethod="resize"
                    source={{ uri: post.imageUrl[0] }}
                    style={{ width: 28, height: 28, borderRadius: 4 }}
                  />
                )}
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 10, color: isDarkMode ? '#8B9DC3' : '#6B7280', fontWeight: '600' }}>
                    {t('feed.about_post')}
                  </Text>
                  {post.desc ? (
                    <Text
                      numberOfLines={1}
                      style={{ fontSize: 11, color: isDarkMode ? '#ddd' : '#333' }}
                    >
                      {post.desc}
                    </Text>
                  ) : null}
                  {post.selectedTags?.length > 0 && (
                    <View style={{ flexDirection: 'row', gap: 3, marginTop: 1 }}>
                      {post.selectedTags.slice(0, 3).map((tag, idx) => (
                        <View key={idx} style={{ backgroundColor: isDarkMode ? '#333' : '#E5E7EB', paddingHorizontal: 3, borderRadius: 3 }}>
                          <Text style={{ fontSize: 10, color: isDarkMode ? '#aaa' : '#666' }}>{tag}</Text>
                        </View>
                      ))}
                    </View>
                  )}
                </View>
              </View>
            )}

            {messages.length > 0 && <TranslateTip />}
            {messages.length === 0 ? (
              // No messages yet
              loading ? (
                // Still checking / loading
                <ActivityIndicator
                  size="large"
                  color="#1E88E5"
                  style={{ flex: 1, justifyContent: 'center' }}
                />
              ) : (
                // Finished loading, still empty
                <View style={styles.emptyContainer}>
                  <Text style={styles.emptyText}>{t('chat.no_messages_yet')}</Text>
                </View>
              )
            ) : (
              // We have messages → always render the list, no matter what `loading` is
              <PrivateMessageList
                messages={messages}
                userId={myUserId}
                handleLoadMore={handleLoadMore}
                refreshing={refreshing}
                onRefresh={handleRefresh}
                isBanned={isBanned}
                selectedUser={selectedUser}
                user={user}
                onReply={handleReply}
                onDeleteMessage={handleDeleteMessage}
                canRate={canRate}
                hasRated={hasRated}
                setShowRatingModal={setShowRatingModal}
                chatKey={chatKey}
                otherLastRead={otherLastRead}
                onTradeInvite={isChatUnavailable ? null : sendTradeInvite}
                onOfferAction={handleOfferAction}
              />
            )}

            {!localState.isPro && <BannerAdComponent />}

            {/* Availability notice — states plainly why the input is dead, so a
                disabled box never reads as the app being broken. */}
            {isChatUnavailable && (
              <View style={styles.chatUnavailableBanner}>
                <Text style={styles.chatUnavailableIcon}>🚫</Text>
                <Text style={styles.chatUnavailableText}>
                  {chatBlockedBy === 'them'
                    ? t(`chat.disabled_banner_them_${chatType}`, {
                      defaultValue: chatType === 'trade'
                        ? 'This user has disabled trade chat. You cannot message them from a trade.'
                        : 'This user has disabled chat. You cannot message them right now.',
                    })
                    : t(`chat.disabled_banner_me_${chatType}`, {
                      defaultValue: chatType === 'trade'
                        ? 'You have disabled trade chat. Turn it back on in Settings to message from trades.'
                        : 'You have disabled chat. Turn it back on in Settings to send messages.',
                    })}
                </Text>
              </View>
            )}

            <PrivateMessageInput
              onSend={sendMessage}
              isBanned={isBanned || isChatUnavailable}
              chatBlockedBy={chatBlockedBy}
              chatType={chatType}
              safeChatMode={safeChatMode}
              bannedUsers={bannedUsers}
              replyTo={replyTo}
              onCancelReply={handleCancelReply}
              input={input}
              setInput={setInput}
              selectedTheme={selectedTheme}
              petModalVisible={petModalVisible}
              setPetModalVisible={setPetModalVisible}
              selectedFruits={selectedFruits}
              setSelectedFruits={setSelectedFruits}
            />
            <PetModal
              fromChat={true}
              visible={petModalVisible}
              onClose={() => setPetModalVisible(false)}
              selectedFruits={selectedFruits}
              setSelectedFruits={setSelectedFruits}




            />
            {/* </View>  */}
          </ConditionalKeyboardWrapper>
        </View>
      </GestureHandlerRootView>
      {showRatingModal && (
        <View
          style={{
            position: 'absolute',
            top: 0, left: 0, right: 0, bottom: 0,
            backgroundColor: 'rgba(0,0,0,0.6)',
            justifyContent: 'center',
            alignItems: 'center',
            zIndex: 9999,
          }}
        >
          <View
            style={{
              backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
              padding: 20,
              borderRadius: 16,
              width: '82%',
              alignItems: 'center',
              position: 'relative',
              borderWidth: 1,
              borderColor: isDarkMode ? 'rgba(71,85,105,0.5)' : 'rgba(0,0,0,0.08)',
            }}
          >
            {/* ❌ Close Button */}
            <TouchableOpacity
              onPress={() => setShowRatingModal(false)}
              style={{
                position: 'absolute',
                top: 6,
                right: 8,
                zIndex: 100,
                padding: 5,
              }}
            >
              <Text style={{ fontSize: 16, color: isDarkMode ? '#94A3B8' : '#9CA3AF' }}>✕</Text>
            </TouchableOpacity>

            {/* Title */}
            <Text style={{
              fontSize: 15,
              marginBottom: 12,
              textAlign: 'center',
              fontWeight: '700',
              color: isDarkMode ? '#F1F5F9' : '#1F2937',
            }}>
              {t('chat.rating_title')}
            </Text>

            {/* Stars */}
            <View style={{ flexDirection: 'row', justifyContent: 'center', marginBottom: 14 }}>
              {[1, 2, 3, 4, 5].map((num) => (
                <TouchableOpacity key={num} onPress={() => setRating(num)}>
                  <Text style={{
                    fontSize: 30,
                    color: num <= rating
                      ? '#FBBF24'
                      : isDarkMode ? '#475569' : '#D1D5DB',
                    marginHorizontal: 3,
                  }}>
                    ★
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* Review input */}
            <TextInput
              style={{
                width: '100%',
                minHeight: 60,
                borderWidth: 1,
                borderColor: isDarkMode ? '#334155' : '#E5E7EB',
                borderRadius: 10,
                paddingHorizontal: 12,
                paddingVertical: 8,
                marginBottom: 14,
                textAlignVertical: 'top',
                fontSize: 13,
                color: isDarkMode ? '#E2E8F0' : '#1F2937',
                backgroundColor: isDarkMode ? '#0F172A' : '#F9FAFB',
              }}
              placeholder={t('chat.rating_placeholder')}
              placeholderTextColor={isDarkMode ? '#64748B' : '#9CA3AF'}
              multiline
              value={reviewText}
              onChangeText={setReviewText}
            />

            {/* Submit Button */}
            <TouchableOpacity
              style={{
                backgroundColor: isDarkMode ? '#6366F1' : config.colors.primary,
                paddingVertical: 10,
                paddingHorizontal: 20,
                borderRadius: 10,
                width: '100%',
              }}
              onPress={handleRating}
            >
              <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '600', textAlign: 'center' }}>
                {!startRating ? t('chat.rating_submit') : t('chat.rating_submitting')}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      )}


      {/* {!localState.isPro && <View style={{ alignSelf: 'center' }}>
        {isAdVisible && (
          <BannerAd
            unitId={bannerAdUnitId}
            size={BannerAdSize.ANCHORED_ADAPTIVE_BANNER}
            onAdLoaded={() => setIsAdVisible(true)}
            onAdFailedToLoad={() => setIsAdVisible(false)}
            requestOptions={{
              requestNonPersonalizedAdsOnly: true,
            }}
          />
        )}
      </View>} */}
      {/* Mounted on first open only: mounted hidden, it fetched the partner's
          full profile (5 Supabase reads + RTDB + Firestore) on every chat open,
          competing with the message load for the same connection slots. */}
      {(drawerMounted || isDrawerVisible) && <ProfileBottomDrawer
        isVisible={isDrawerVisible}
        toggleModal={closeProfileDrawer}
        startChat={() => { }}
        selectedUser={selectedUser}
        isOnline={isOnline}
        bannedUsers={bannedUsers}
        fromPvtChat={true}
      />}
    </>
  );
};

export default PrivateChatScreen;
