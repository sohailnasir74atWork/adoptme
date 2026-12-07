import { useSafeAreaInsets } from 'react-native-safe-area-context';
import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  Pressable,
  Image,
  ActivityIndicator,
  ScrollView,
  Alert,
  Linking,
  Platform,
  Dimensions,
  Animated,
  TextInput,
  KeyboardAvoidingView,
  Keyboard,
} from 'react-native';
import { useGlobalState } from '../../GlobelStats';
import config from '../../Helper/Environment';
import Icon from 'react-native-vector-icons/Ionicons';
import UserBadgeRail from '../../Helper/UserBadgeRail';
import { getStyles } from '../../SettingScreen/settingstyle';
import { useLocalState } from '../../LocalGlobelStats';
import { useTranslation } from 'react-i18next';
import { showSuccessMessage } from '../../Helper/MessageHelper';
import Clipboard from '@react-native-clipboard/clipboard';
import { useHaptic } from '../../Helper/HepticFeedBack';
import SwipeableBottomDrawer from '../../Helper/SwipeableBottomDrawer';
import { useModalHandoff, useModalTransition } from '../../Helper/modalPresentation';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  orderBy,
  limit,
  startAfter,           // ✅ moved here
  setDoc,
  deleteDoc,
  serverTimestamp,
  getCountFromServer, // ✅ Added for follower count
  writeBatch,
} from '@react-native-firebase/firestore';
import { ref, get, set, update, remove } from '@react-native-firebase/database';
import { getOrFetchFullProfile, invalidateFullProfile, setRoleOverride, getRoleOverride } from '../../Helper/profileCache';
import { getIdentity, getIdentityBatch, getRoles, getCosmetics, getRoblox, getBadges } from '../../Supabase/userBackend';
import { getUserEmail, getPrivateProfile } from '../../Helper/privateProfile';

// Kill-switch: set to false to revert to the original 16-get fetch path.
const BOTTOM_DRAWER_CACHE_ENABLED = true;
import auth from '@react-native-firebase/auth';
import dayjs from 'dayjs';
import { banUserwithEmail, unbanUserWithEmail, checkBanStatus, makeModerator, removeModerator, setUserStrike, muteUser, useOnlineStatus, canStaffBanMute, canSanctionTarget } from '../utils';
import { canGrantBadge, BADGE_MIN_SQUAD } from '../../Helper/staffElections';
import { fetchWornBadges } from '../../Helper/customBadges';
import ModEvidencePicker from '../../AppHelper/ModEvidencePicker';
import { uploadEvidence } from '../../Helper/modEvidenceUpload';
import relativeTime from 'dayjs/plugin/relativeTime';
import CompactPortfolio from './CompactPortfolio';
import ProfileAdminActions from './ProfileAdminActions';
import ModRulesSheet from '../../Engagement/ModRulesSheet';
import ModConcernSheet from '../../Engagement/ModConcernSheet';
import { isModOrJmd, checkRules } from '../../Helper/modRules';
import {
  fetchPlayerSteps, sendWarning, createBanRequest, banRequestReasonText, reasonOk, strikeAllowed, muteProblem,
  QUICK_REASONS,
} from '../../Helper/modSteps';
import StaffEligibilityCard from '../../Elections/StaffEligibilityCard';
import ProfileReviewsSection from './ProfileReviewsSection';
import { openReportForm, reviewForReport } from '../../Reports/openReportForm';
import ProfileTradesSection from './ProfileTradesSection';
import ProfilePostsSection from './ProfilePostsSection';
import BadgeShowcase from './BadgeShowcase';
import { computeBadges, checkInfluencerBadge, BADGE_IMAGES, BADGE_DEFINITIONS } from './badgeUtils';
import XPBar from '../../Engagement/XPBar';
import ProfileShowcase from '../../PetCards/ProfileShowcase';
import { getUserXP } from '../../Engagement/xpUtils';
import FramedAvatar from './FramedAvatar';
import { getThemeColors } from '../../Helper/themeColors';
import { getPublicProfile } from '../../Helper/publicProfile';
import { canSeeCountryFlags } from '../../Helper/countryFlag';
import { tradeStatus as wflStatus } from '../../Helper/tradeStatus';
import { BirthdayProfileLine } from '../../Birthdays/BirthdayBits';

dayjs.extend(relativeTime);

// The bio Setting.jsx saves for users who never wrote one. It is stored in
// English, so it is swapped for the translated default when displayed.
const DEFAULT_BIO_EN = 'Hi there, I am new here';

// Post tags are stored in English ('Scam Alert'); show the feed.tags label.
const getPostTagLabel = (t, tag) => {
  const tagKey = String(tag || '').toLowerCase().replace(/\s+/g, '_').replace(/\.+/g, '');
  return t(`feed.tags.${tagKey}`, { defaultValue: tag });
};

const REVIEWS_PAGE_SIZE = 3; // how many reviews per page (unfiltered)
const FILTERED_REVIEWS_PAGE_SIZE = 5; // how many reviews per page when star filter is active

// ✅ Helper function to format fruit names for image URLs
const formatName = (name) => {
  if (!name || typeof name !== 'string') return '';
  return name.replace(/^\+/, '').replace(/\s+/g, '-');
};

// Helper function to format trade item names
const formatTradeName = (name) => {
  if (!name || typeof name !== 'string') return '';
  let formattedName = name.replace(/^\+/, '');
  formattedName = formattedName.replace(/\s+/g, '-');
  return formattedName;
};

// Helper function to format values
const formatTradeValue = (value) => {
  if (!value || typeof value !== 'number') return '0';
  if (value >= 1_000_000_000) {
    return `${(value / 1_000_000_000).toFixed(1)}B`;
  } else if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}M`;
  } else if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1)}K`;
  } else if (value < 1) {
    return value.toFixed(2);
  } else {
    return value % 1 === 0 ? value.toLocaleString() : value.toFixed(2);
  }
};

// Helper function to group items
const groupTradeItems = (items) => {
  if (!Array.isArray(items)) return [];
  const grouped = {};
  items.forEach(({ name, type }) => {
    const key = `${name}-${type}`;
    if (grouped[key]) {
      grouped[key].count += 1;
    } else {
      grouped[key] = { name, type, count: 1 };
    }
  });
  return Object.values(grouped);
};

// Helper function to get trade deal
const getTradeDeal = (hasTotal, wantsTotal) => {
  // Handle both number and object formats
  const hasValue = typeof hasTotal === 'number' ? hasTotal : hasTotal?.value;
  const wantsValue = typeof wantsTotal === 'number' ? wantsTotal : wantsTotal?.value;

  if (!hasValue || hasValue <= 0) {
    return { deal: { label: "trade.unknown_deal", color: "#8E8E93" }, tradeRatio: 0 };
  }

  const tradeRatio = wantsValue ? wantsValue / hasValue : 0;
  let deal;

  // Fair is the shared 5% rule (Helper/tradeStatus); great and decent
  // stretch to meet it, as fair used to span 0.75-1.25 here.
  if (wflStatus(hasValue, wantsValue) === 'fair') {
    deal = { label: "trade.fair_deal", color: "#FFCC00" };
  } else if (tradeRatio >= 0.05 && tradeRatio <= 0.6) {
    deal = { label: "trade.best_deal", color: "#34C759" };
  } else if (tradeRatio > 0.6 && tradeRatio < 1) {
    deal = { label: "trade.great_deal", color: "#32D74B" };
  } else if (tradeRatio > 1 && tradeRatio <= 1.4) {
    deal = { label: "trade.decent_deal", color: "#FF9F0A" };
  } else if (tradeRatio > 1.4 && tradeRatio <= 1.55) {
    deal = { label: "trade.weak_deal", color: "#D65A31" };
  } else {
    deal = { label: "trade.risky_deal", color: "#7D1128" };
  }

  return { deal, tradeRatio };
};

// ─── Standalone image carousel for post viewer ───────────────────────────────
const PostImageCarousel = React.memo(({ images, isDarkMode, screenWidth }) => {
  const [activeIndex, setActiveIndex] = React.useState(0);
  const c = getThemeColors(isDarkMode);

  if (!images || images.length === 0) return null;

  const onScroll = (e) => {
    const index = Math.round(e.nativeEvent.contentOffset.x / screenWidth);
    setActiveIndex(index);
  };

  return (
    <View style={{ marginVertical: 10 }}>
      {/* Horizontal paging scroll */}
      <ScrollView
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={16}
        style={{ width: screenWidth }}
      >
        {images.map((imgUrl, idx) => (
          <View
            key={idx}
            style={{
              width: screenWidth,
              paddingHorizontal: 16,
            }}
          >
            <Image resizeMethod="resize"
              source={{ uri: imgUrl }}
              style={{
                width: screenWidth - 32,
                height: (screenWidth - 32) * 0.65,
                borderRadius: 12,
                backgroundColor: c.border,
              }}
              resizeMode="cover"
            />
          </View>
        ))}
      </ScrollView>

      {/* Pagination: dots + counter badge */}
      {images.length > 1 && (
        <>
          {/* Dot indicators */}
          <View style={{ flexDirection: 'row', justifyContent: 'center', marginTop: 8, gap: 5 }}>
            {images.map((_, idx) => (
              <View
                key={idx}
                style={{
                  width: idx === activeIndex ? 16 : 6,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: idx === activeIndex
                    ? (c.text)
                    : (isDarkMode ? '#374151' : '#d1d5db'),
                }}
              />
            ))}
          </View>
          {/* Counter badge */}
          <View style={{ position: 'absolute', top: 10, right: 24, backgroundColor: 'rgba(0,0,0,0.5)', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 }}>
            <Text style={{ color: '#fff', fontSize: 11, fontWeight: '600' }}>{activeIndex + 1}/{images.length}</Text>
          </View>
        </>
      )}
    </View>
  );
});

const ProfileBottomDrawer = ({
  isVisible,
  toggleModal,
  startChat,
  selectedUser,
  isOnline: isOnlineProp, // kept for backward compat, overridden by real-time hook
  bannedUsers,
  fromPvtChat,
}) => {
  const insets = useSafeAreaInsets();
  const { theme, firestoreDB, appdatabase, isAdmin, user, modControlsEnabled, canGrantJmd, canGrantBadgeAnySquad } = useGlobalState();
  const { updateLocalState, localState } = useLocalState();
  const { t } = useTranslation();
  const { triggerHapticFeedback } = useHaptic();
  // Only staff load another user's email / date of birth, and with them the
  // ban status (round 2, 2026-09: both are private to the owner and staff).
  const isStaffViewer = !!isAdmin || !!user?.isModerator || !!user?.isBabyMod;

  const isDarkMode = theme === 'dark';
  const c = getThemeColors(isDarkMode);
  // ✅ Memoize styles
  const styles = useMemo(() => getStyles(isDarkMode), [isDarkMode]);

  const selectedUserId = selectedUser?.senderId || selectedUser?.id || null;

  // Android / iOS of the viewed user (users/{uid}/OS), admins only. Falls back
  // to the OS stamped on the chat message the drawer was opened from.
  const [userOS, setUserOS] = useState(null);
  useEffect(() => {
    setUserOS(null);
    if (!isVisible || !isAdmin || !selectedUserId || !appdatabase) return;
    let alive = true;
    get(ref(appdatabase, `users/${selectedUserId}/OS`))
      .then((snap) => { if (alive && snap.exists()) setUserOS(snap.val()); })
      .catch(() => {});
    return () => { alive = false; };
  }, [isVisible, isAdmin, selectedUserId, appdatabase]);
  const platformOS = userOS || selectedUser?.OS || null;
  // Self view (Setting.jsx "View my public profile"): the drawer renders
  // exactly what another player sees, minus the actions that only make
  // sense on someone else (block, chat, follow, mod tools).
  const isOwnProfile = !!user?.id && (selectedUserId === user.id || selectedUserId === user.senderId);

  // ✅ FIXED: Real-time online status listener instead of stale one-shot prop
  const isOnline = useOnlineStatus(isVisible ? selectedUserId : null);
  const avatar = selectedUser?.avatar || null;

  // 🔒 ban state - ✅ Safety check for array
  const isBlock = Array.isArray(bannedUsers) && bannedUsers.includes(selectedUserId);

  // ⭐ rating summary (from Firestore user_ratings_summary - single source of truth)
  const [ratingSummary, setRatingSummary] = useState(null);
  const [loadingRating, setLoadingRating] = useState(false);
  const [userBio, setUserBio] = useState(null);

  // 👥 Follower Count (New)
  const [followersCount, setFollowersCount] = useState(0);

  // joined text
  const [createdAtText, setCreatedAtText] = useState(null);

  // 💰 user points
  const [userPoints, setUserPoints] = useState(null);

  // 📝 reviews list (from Firestore /reviews where toUserId == selectedUserId)
  const [reviews, setReviews] = useState([]);
  const [loadingReviews, setLoadingReviews] = useState(false);
  const [lastReviewDoc, setLastReviewDoc] = useState(null);
  const [hasMoreReviews, setHasMoreReviews] = useState(false);
  const [starFilter, setStarFilter] = useState(null); // null = All, 1-5 = specific star

  // 🐾 pets (owned + wishlist) from Firestore doc /reviews/{userId}
  const [ownedPets, setOwnedPets] = useState([]);
  const [wishlistPets, setWishlistPets] = useState([]);
  const [loadingPets, setLoadingPets] = useState(false);

  // 💼 trades list (from Firestore /trades_new where userId == selectedUserId)
  const [trades, setTrades] = useState([]);
  const [loadingTrades, setLoadingTrades] = useState(false);
  const [lastTradeDoc, setLastTradeDoc] = useState(null);
  const [hasMoreTrades, setHasMoreTrades] = useState(false);

  // 🖼️ Posts list (from Firestore /designPosts where userId == selectedUserId)
  const [posts, setPosts] = useState([]);
  const [loadingPosts, setLoadingPosts] = useState(false);
  const [lastPostDoc, setLastPostDoc] = useState(null);
  const [hasMorePosts, setHasMorePosts] = useState(false);
  const [selectedPost, setSelectedPost] = useState(null);
  const [savedBadges, setSavedBadges] = useState({});
  const [userCreatedAtMs, setUserCreatedAtMs] = useState(0);

  // toggle details
  const [loadDetails, setLoadDetails] = useState(false);

  // ✅ State for fetched user data (roblox username, verified status, etc.)
  const [userData, setUserData] = useState(null);
  // selectedUser is whatever record opened the drawer (a chat message, trade
  // card, inbox row…) and carries the name stored when that record was
  // written. The fetched profile has the current one, so a renamed player
  // shows their new name here once it loads.
  const userName = userData?.displayName || selectedUser?.sender || null;
  const [isBanned, setIsBanned] = useState(false);
  const [isFollowing, setIsFollowing] = useState(false);
  const [followLoading, setFollowLoading] = useState(false);
  const [xpData, setXpData] = useState({ total: 0, level: 1 });
  const [showModTools, setShowModTools] = useState(false);
  // Mod Rules (065): a MOD / JMD accepts the rules once before Mod Tools
  // opens; "Raise a concern" writes privately to the admins.
  const [showRulesSheet, setShowRulesSheet] = useState(false);
  const [showConcern, setShowConcern] = useState(false);
  const viewerIsModOrJmd = isModOrJmd(user);
  const toggleModTools = useCallback(async () => {
    if (showModTools) { setShowModTools(false); return; }
    if (viewerIsModOrJmd && user?.id) {
      const st = await checkRules(user.id); // local flag, else one read per session
      if (!st.accepted) { setShowRulesSheet(true); return; }
    }
    setShowModTools(true);
  }, [showModTools, viewerIsModOrJmd, user?.id]);
  const [activeCosmetics, setActiveCosmetics] = useState({ profileFrame: null, chatTextColor: null });
  // What was already done to this player (Rules for mods, 066): read when
  // Mod Tools opens — one RTDB record + one small RPC, staff only.
  const [playerSteps, setPlayerSteps] = useState(null);

  // ✅ Admin Reason Modal States
  const [showReasonModal, setShowReasonModal] = useState(false);
  const [reasonActionType, setReasonActionType] = useState(null); 
  const [adminReason, setAdminReason] = useState('');
  // Proof attached to this sanction. Local uris until Confirm — see
  // ModEvidencePicker for why the upload is deferred to then.
  const [adminEvidence, setAdminEvidence] = useState([]);
  const [adminEvidenceBusy, setAdminEvidenceBusy] = useState(false);

  // The reason modal is a SIBLING of the drawer, not a child: opening it in
  // the same tick as toggleModal() asks iOS to present it while the drawer's
  // view controller is still animating out, which UIKit refuses. The handoff
  // waits for the drawer's onDismiss before presenting. Also tell the ad
  // layer the drawer is animating so a full-screen ad isn't presented into
  // the same transition.
  const { handoff, onDismiss: onDrawerDismiss } = useModalHandoff();
  useModalTransition(isVisible && !selectedPost);

  // A review's flag: close the drawer, then open Complaints & ideas with the
  // review attached (Reports/openReportForm).
  const reportReview = useCallback((rev) => {
    const payload = reviewForReport(rev, selectedUserId);
    handoff(toggleModal, () => openReportForm({ category: 'false_review', review: payload }));
  }, [handoff, toggleModal, selectedUserId]);

  // Every route that dismisses the reason modal must also drop the pending
  // action: reasonActionType is what tells the "reset when drawer closes"
  // effect below that a sanction is still in flight.
  const closeReasonModal = useCallback(() => {
    setShowReasonModal(false);
    setReasonActionType(null);
  }, []);

  // ✅ Reset all user-specific state when switching profiles to prevent stale data flash
  useEffect(() => {
    setRatingSummary(null);
    setLoadingRating(false);
    setUserBio(null);
    setFollowersCount(0);
    setCreatedAtText(null);
    setUserPoints(null);
    setReviews([]);
    setLastReviewDoc(null);
    setHasMoreReviews(false);
    setStarFilter(null);
    setOwnedPets([]);
    setWishlistPets([]);
    setTrades([]);
    setLastTradeDoc(null);
    setHasMoreTrades(false);
    setPosts([]);
    setLastPostDoc(null);
    setHasMorePosts(false);
    setSelectedPost(null);
    setSavedBadges({});
    setUserCreatedAtMs(0);
    setLoadDetails(false);
    setUserData(null);
    setIsBanned(false);
    setIsFollowing(false);
    setXpData({ total: 0, level: 1 });
    setShowModTools(false);
    setPlayerSteps(null);
    setActiveCosmetics({ profileFrame: null, chatTextColor: null });
    setShowReasonModal(false);
    setReasonActionType(null);
    setAdminReason('');
  }, [selectedUserId]);

  // ✅ Fetch user data from Firebase
  // Only while the drawer is open (2026-12-07): PostCard and every Trades row
  // keep a hidden drawer mounted, and this effect used to run for all of
  // them — 5 Supabase point reads + RTDB XP/cosmetics per card, again on
  // every re-render (PostCard passes a fresh selectedUser object). That
  // drained adoptme-chat's Disk IO budget on 2026-12-06.
  useEffect(() => {
    if (!isVisible || !selectedUserId || !appdatabase) return;

    let isMounted = true;

    // Build the userData shape from a raw /users/{uid} record (single source of truth).
    // null/undefined are preserved for role flags so mergedUser's `??` chain falls
    // through to the message's role_flags snapshot. (Some admins are identified by
    // hardcoded email in GlobelStats.js and don't have `admin: true` in RTDB.)
    const buildFromRecord = (rec) => {
      const r = rec || {};
      const has = (k) => Object.prototype.hasOwnProperty.call(r, k);
      const valOrNull = (k) => has(k) ? r[k] : null;
      return {
        displayName: valOrNull('displayName'),
        avatar: valOrNull('avatar'),
        robloxUsername: valOrNull('robloxUsername'),
        robloxUserId: valOrNull('robloxUserId'),
        robloxUsernameVerified: has('robloxUsernameVerified') ? !!r.robloxUsernameVerified : false,
        isPro: has('isPro') ? !!r.isPro : false,
        isModerator: valOrNull('isModerator'),
        // RTDB field is `admin`, exposed to consumers as `isAdmin` (legacy name).
        isAdmin: valOrNull('admin'),
        // email / dateOfBirth are loaded separately, for staff only (below).
        topBadge: valOrNull('topBadge'),
        isBabyMod: valOrNull('isBabyMod'),
        isTrusted: valOrNull('isTrusted'),
        isCMSR: valOrNull('isCMSR'),
        isArtCMSR: valOrNull('isArtCMSR'),
        isHelper: valOrNull('isHelper'),
        flage: valOrNull('flage'),
      };
    };

    const fetchUserData = async () => {
      try {
        let newUserData;
        let badgesValue;

        if (BOTTOM_DRAWER_CACHE_ENABLED) {
          // Fetch migrated fields from Supabase (5 tables in one round-trip set).
          // Falls back to getOrFetchFullProfile (full RTDB read) when all
          // Supabase rows are missing.
          // Roles we wrote moments ago; beats the Supabase mirror until it catches up.
          const roleOv = getRoleOverride(selectedUserId);
          const [identityRow, rolesRow, cosmeticsRow, robloxRow, badgesMap] = await Promise.all([
            getIdentity(selectedUserId).catch(() => null),
            getRoles(selectedUserId).catch(() => null),
            getCosmetics(selectedUserId).catch(() => null),
            getRoblox(selectedUserId).catch(() => null),
            getBadges(selectedUserId).catch(() => null),
          ]);

          if (!isMounted) return;

          const hasSupabaseData = identityRow || rolesRow || cosmeticsRow || robloxRow;
          let rtdbRecord = null;

          if (hasSupabaseData) {
            // Per-row RTDB fallback for roles. The full-RTDB fallback below
            // only triggers when ALL Supabase rows are missing — that's not
            // enough for partial-mirror cases (e.g. identity row backfilled
            // but user_roles never written for an admin granted pre-mirror).
            // Without this, admin/mod/jmd/trusted/cmsr/helper pills silently
            // miss in the drawer header for those users.
            let roleFb = null;
            if (!rolesRow) {
              const [adminSnap, modSnap, jmdSnap, trustedSnap, cmsrSnap, artCmsrSnap, helperSnap] = await Promise.all([
                get(ref(appdatabase, `users/${selectedUserId}/admin`)).catch(() => null),
                get(ref(appdatabase, `users/${selectedUserId}/isModerator`)).catch(() => null),
                get(ref(appdatabase, `users/${selectedUserId}/isBabyMod`)).catch(() => null),
                get(ref(appdatabase, `users/${selectedUserId}/isTrusted`)).catch(() => null),
                get(ref(appdatabase, `users/${selectedUserId}/isCMSR`)).catch(() => null),
                get(ref(appdatabase, `users/${selectedUserId}/isArtCMSR`)).catch(() => null),
                get(ref(appdatabase, `users/${selectedUserId}/isHelper`)).catch(() => null),
              ]);
              if (!isMounted) return;
              roleFb = {
                isAdmin:     adminSnap?.exists()   ? adminSnap.val()   : null,
                isModerator: modSnap?.exists()     ? modSnap.val()     : null,
                isBabyMod:   jmdSnap?.exists()     ? jmdSnap.val()     : null,
                isTrusted:   trustedSnap?.exists() ? trustedSnap.val() : null,
                isCMSR:      cmsrSnap?.exists()    ? cmsrSnap.val()    : null,
                isArtCMSR:   artCmsrSnap?.exists() ? artCmsrSnap.val() : null,
                isHelper:    helperSnap?.exists()  ? helperSnap.val()  : null,
              };
            }

            newUserData = {
              displayName:             identityRow?.displayName          ?? null,
              avatar:                  identityRow?.avatar               ?? null,
              // The user_identity view returns these only to staff (031).
              email:                   isStaffViewer ? (identityRow?.email ?? null) : null,
              dateOfBirth:             isStaffViewer ? (identityRow?.dateOfBirth ?? null) : null,
              isPro:                   cosmeticsRow?.isPro               ?? false,
              topBadge:                cosmeticsRow?.topBadge            ?? null,
              squadCount:              cosmeticsRow?.squadCount          ?? 0,
              // Pet Cards showcase + collector score (same cosmetics row, no extra read).
              cardScore:               cosmeticsRow?.cardScore           ?? 0,
              cardShowcase:            cosmeticsRow?.cardShowcase        ?? [],
              isAdmin:                 rolesRow?.isAdmin                 ?? roleFb?.isAdmin     ?? null,
              isModerator:             roleOv?.isModerator               ?? rolesRow?.isModerator ?? roleFb?.isModerator ?? null,
              isBabyMod:               roleOv?.isBabyMod                 ?? rolesRow?.isBabyMod ?? roleFb?.isBabyMod   ?? null,
              isTrusted:               rolesRow?.isTrusted               ?? roleFb?.isTrusted   ?? null,
              isCMSR:                  rolesRow?.isCMSR                  ?? roleFb?.isCMSR      ?? null,
              isArtCMSR:               rolesRow?.isArtCMSR               ?? roleFb?.isArtCMSR   ?? null,
              isHelper:                rolesRow?.isHelper                ?? roleFb?.isHelper    ?? null,
              robloxUsername:          robloxRow?.robloxUsername         ?? null,
              robloxUserId:            robloxRow?.robloxUserId           ?? null,
              robloxUsernameVerified:  robloxRow?.robloxUsernameVerified ?? false,
              flage:                   identityRow?.flag                 ?? null,
            };
            // Badge colours + custom badges (Code/Helper/customBadges.js): the
            // 060 columns on the roles row, else the one worn_badges leaf.
            if (rolesRow && rolesRow.badgeStyles !== undefined) {
              newUserData.badgeStyles = rolesRow.badgeStyles || null;
              newUserData.customBadges = rolesRow.customBadges || null;
            } else {
              const worn = await fetchWornBadges(appdatabase, selectedUserId);
              if (!isMounted) return;
              newUserData.badgeStyles = worn.styles;
              newUserData.customBadges = worn.custom;
            }
          } else {
            // Full RTDB fallback — mirror lag or brand-new user.
            rtdbRecord = await getOrFetchFullProfile(appdatabase, selectedUserId);
            if (!isMounted) return;
            newUserData = buildFromRecord(rtdbRecord);
            const worn = await fetchWornBadges(appdatabase, selectedUserId);
            if (!isMounted) return;
            newUserData.badgeStyles = worn.styles;
            newUserData.customBadges = worn.custom;
          }

          if (badgesMap && badgesMap.size > 0) {
            const flat = {};
            for (const id of badgesMap.keys()) flat[id] = true;
            badgesValue = flat;
          } else if (rtdbRecord) {
            // Already on the full-RTDB fallback path — reuse the record.
            badgesValue = rtdbRecord.badges || null;
          } else {
            // Supabase had no badges row. Most users simply have no badges,
            // so this fired on nearly every drawer open — read just the
            // badges LEAF instead of the whole users/{uid} record.
            const badgesSnap = await get(ref(appdatabase, `users/${selectedUserId}/badges`)).catch(() => null);
            if (!isMounted) return;
            badgesValue = badgesSnap?.exists?.() ? badgesSnap.val() : null;
          }
        } else {
          // Original 16-get fallback (kill-switch path). email / decodedEmail /
          // dateOfBirth are no longer read here — staff get them below.
          const [
            isProSnap,
            isModeratorSnap,
            isAdminSnap,
            badgesSnap,
            avatarSnap,
            topBadgeSnap,
            isBabyModSnap,
            isTrustedSnap,
            isCMSRSnap,
            isArtCMSRSnap,
            isHelperSnap,
            supaBadgesMap,
            supaRobloxRow,
            displayNameSnap,
          ] = await Promise.all([
            get(ref(appdatabase, `users/${selectedUserId}/isPro`)).catch(() => null),
            get(ref(appdatabase, `users/${selectedUserId}/isModerator`)).catch(() => null),
            get(ref(appdatabase, `users/${selectedUserId}/admin`)).catch(() => null),
            get(ref(appdatabase, `users/${selectedUserId}/badges`)).catch(() => null),
            get(ref(appdatabase, `users/${selectedUserId}/avatar`)).catch(() => null),
            get(ref(appdatabase, `users/${selectedUserId}/topBadge`)).catch(() => null),
            get(ref(appdatabase, `users/${selectedUserId}/isBabyMod`)).catch(() => null),
            get(ref(appdatabase, `users/${selectedUserId}/isTrusted`)).catch(() => null),
            get(ref(appdatabase, `users/${selectedUserId}/isCMSR`)).catch(() => null),
            get(ref(appdatabase, `users/${selectedUserId}/isArtCMSR`)).catch(() => null),
            get(ref(appdatabase, `users/${selectedUserId}/isHelper`)).catch(() => null),
            getBadges(selectedUserId).catch(() => null),
            getRoblox(selectedUserId).catch(() => null),
            get(ref(appdatabase, `users/${selectedUserId}/displayName`)).catch(() => null),
          ]);
          if (!isMounted) return;
          // If Supabase roblox row missing, keep null — the kill-switch path
          // is rarely active (BOTTOM_DRAWER_CACHE_ENABLED=true in prod) and
          // getOrFetchFullProfile already contains roblox fields from RTDB.
          newUserData = {
            displayName: displayNameSnap?.exists() ? displayNameSnap.val() : null,
            avatar: avatarSnap?.exists() ? avatarSnap.val() : null,
            robloxUsername: supaRobloxRow?.robloxUsername ?? null,
            robloxUserId: supaRobloxRow?.robloxUserId ?? null,
            robloxUsernameVerified: supaRobloxRow?.robloxUsernameVerified ?? false,
            isPro: isProSnap?.exists() ? isProSnap.val() : false,
            isModerator: isModeratorSnap?.exists() ? isModeratorSnap.val() : null,
            isAdmin: isAdminSnap?.exists() ? isAdminSnap.val() : null,
            topBadge: topBadgeSnap?.exists() ? topBadgeSnap.val() : null,
            isBabyMod: isBabyModSnap?.exists() ? isBabyModSnap.val() : null,
            isTrusted: isTrustedSnap?.exists() ? isTrustedSnap.val() : null,
            isCMSR: isCMSRSnap?.exists() ? isCMSRSnap.val() : null,
            isArtCMSR: isArtCMSRSnap?.exists() ? isArtCMSRSnap.val() : null,
            isHelper: isHelperSnap?.exists() ? isHelperSnap.val() : null,
          };
          if (supaBadgesMap && supaBadgesMap.size > 0) {
            const flat = {};
            for (const id of supaBadgesMap.keys()) flat[id] = true;
            badgesValue = flat;
          } else {
            badgesValue = badgesSnap?.exists() ? (badgesSnap.val() || null) : null;
          }
        }

        // Load saved badges
        setSavedBadges(badgesValue || {});

        // Country flag, admin viewers only (Code/Helper/countryFlag.js). The
        // identity mirror carries it as `flag`; when that is empty (mirror lag,
        // kill-switch path) read the one RTDB leaf so an admin sees it on every
        // profile, not just the ones opened from a message that embedded it.
        if (canSeeCountryFlags(isAdmin) && !newUserData.flage) {
          const flagSnap = await get(ref(appdatabase, `users/${selectedUserId}/flage`)).catch(() => null);
          if (!isMounted) return;
          newUserData.flage = flagSnap?.exists?.() ? (flagSnap.val() || null) : null;
        }

        // Email + date of birth, and the ban status keyed by that email: staff
        // only (round 2). users_private is unreadable to everyone else, and the
        // ban chip is a moderation aid, so non-staff skip all of it.
        let emailToCheck = null;
        if (isStaffViewer) {
          if (!newUserData.email || !newUserData.dateOfBirth) {
            const priv = await getPrivateProfile(appdatabase, selectedUserId);
            if (!isMounted) return;
            newUserData.email = newUserData.email || priv.email;
            newUserData.dateOfBirth = newUserData.dateOfBirth || priv.dateOfBirth;
          }
          emailToCheck = newUserData.email || selectedUser?.email || null;
        }
        if (emailToCheck) {
          const banStatus = await checkBanStatus(emailToCheck);
          if (isMounted) setIsBanned(banStatus.isBanned);
        } else {
          if (isMounted) setIsBanned(false);
        }

        setUserData(newUserData);
      } catch (error) {
        console.error('Error fetching user data in BottomDrawer:', error);
        if (isMounted) setUserData(null);
      }
    };

    fetchUserData();

    // ✅ Fetch XP data
    const fetchXP = async () => {
      if (!selectedUserId || !appdatabase) return;
      // Use user.id for own profile (consistent with MysteryEgg/shopUtils)
      const uid = (user?.id && (selectedUserId === user.id || selectedUserId === user.senderId)) ? user.id : selectedUserId;
      const data = await getUserXP(appdatabase, uid);
      setXpData(data);
    };
    fetchXP();


    // ✅ Fetch active cosmetics (profile frame + text color)
    // Reset immediately to prevent showing previous user's cosmetics
    const isOwnProfile = user?.id && (selectedUserId === user.id || selectedUserId === user.senderId);
    if (isOwnProfile) {
      const { getMyCosmetics } = require('../../Helper/cosmeticsCache');
      setActiveCosmetics(getMyCosmetics());
    } else {
      // ✅ Use embedded message data as instant preview (no flash)
      setActiveCosmetics({
        profileFrame: selectedUser?.profileFrame || null,
        chatTextColor: selectedUser?.chatTextColor || null,
        chatBubbleBg: selectedUser?.chatBubbleBg || null,
        tradeCardBg: null,
        profileBanner: null,
      });
      // Then fetch full cosmetics async (in case message data is stale)
      const fetchOtherCosmetics = async () => {
        try {
          const { getActiveCosmetics } = require('../../Engagement/shopUtils');
          const cosmetics = await getActiveCosmetics(appdatabase, selectedUserId);
          if (isMounted) setActiveCosmetics(cosmetics);
        } catch { /* graceful fallback */ }
      };
      fetchOtherCosmetics();
    }

    return () => {
      isMounted = false;
    };
  }, [isVisible, selectedUserId, selectedUser, appdatabase, isStaffViewer, isAdmin]);

  // ✅ Merge selectedUser (message data) with fetched userData (RTDB)
  // userData wins for fresh data, selectedUser provides instant preview
  const mergedUser = useMemo(() => {
    if (!userData) return selectedUser;
    return {
      ...selectedUser,
      avatar: userData.avatar || selectedUser?.avatar,
      displayName: userData.displayName || selectedUser?.displayName || selectedUser?.sender || selectedUser?.userName || 'Unknown User',
      robloxUsername: selectedUser?.robloxUsername || userData.robloxUsername,
      robloxUserId: selectedUser?.robloxUserId || userData.robloxUserId,
      robloxUsernameVerified: userData.robloxUsernameVerified ?? selectedUser?.robloxUsernameVerified ?? false,
      isPro: userData.isPro ?? selectedUser?.isPro ?? false,
      isModerator: userData.isModerator ?? selectedUser?.isModerator ?? false,
      isAdmin: userData.isAdmin ?? selectedUser?.isAdmin ?? false,
      email: selectedUser?.email || selectedUser?.decodedEmail || selectedUser?.user?.email || userData.email || userData.decodedEmail,
      topBadge: userData.topBadge || selectedUser?.topBadge || null,
      squadCount: userData.squadCount ?? selectedUser?.squadCount ?? 0,
      cardScore: userData.cardScore ?? 0,
      cardShowcase: userData.cardShowcase ?? [],
      isBabyMod: userData.isBabyMod ?? selectedUser?.isBabyMod ?? false,
      isTrusted: userData.isTrusted ?? selectedUser?.isTrusted ?? false,
      isCMSR: userData.isCMSR ?? selectedUser?.isCMSR ?? false,
      isArtCMSR: userData.isArtCMSR ?? selectedUser?.isArtCMSR ?? false,
      isHelper: userData.isHelper ?? selectedUser?.isHelper ?? false,
      dateOfBirth: userData.dateOfBirth || null,
      flage: userData.flage ?? selectedUser?.flage ?? null,
      // Mod badge colours + custom badges (worn_badges / its mirror; a grant
      // made on this device wins over the mirror until it catches up).
      badgeStyles: getRoleOverride(selectedUserId)?.badgeStyles ?? userData.badgeStyles ?? selectedUser?.badgeStyles ?? null,
      customBadges: getRoleOverride(selectedUserId)?.customBadges ?? userData.customBadges ?? selectedUser?.customBadges ?? null,
    };
  }, [selectedUser, userData, selectedUserId]);

  // ✅ Check if current user is following this user (Firestore)
  // Only while open: hidden drawers (PostCard, Trades rows) paid a Firestore
  // query each otherwise.
  useEffect(() => {
    if (!isVisible) return;
    if (!user?.id || !selectedUserId || !firestoreDB || user.id === selectedUserId) {
      setIsFollowing(false);
      return;
    }

    const checkFollowStatus = async () => {
      try {
        const followSnapshot = await getDocs(
          query(
            collection(firestoreDB, 'following'),
            where('followerId', '==', user.id),
            where('followingId', '==', selectedUserId)
          )
        );
        setIsFollowing(!followSnapshot.empty);
      } catch (err) {
        console.error('Error checking follow status:', err);
        setIsFollowing(false);
      }
    };

    checkFollowStatus();
  }, [isVisible, user?.id, selectedUserId, firestoreDB]);

  // ✅ Follow / Unfollow toggle (Firestore)
  const handleFollowToggle = useCallback(async () => {
    if (!user?.id || !selectedUserId || !firestoreDB || user.id === selectedUserId) return;

    setFollowLoading(true);
    try {
      if (isFollowing) {
        // Unfollow - find and delete the document
        const followSnapshot = await getDocs(
          query(
            collection(firestoreDB, 'following'),
            where('followerId', '==', user.id),
            where('followingId', '==', selectedUserId)
          )
        );

        if (!followSnapshot.empty) {
          // Delete all matching docs (should be just one)
          const batch = firestoreDB.batch ? firestoreDB.batch() : null;
          if (batch) {
            followSnapshot.docs.forEach(docSnap => batch.delete(docSnap.ref));
            await batch.commit();
          } else {
            // Fallback if batch not available
            await Promise.all(followSnapshot.docs.map(docSnap =>
              deleteDoc(doc(firestoreDB, 'following', docSnap.id))
            ));
          }
        }
        setIsFollowing(false);
        triggerHapticFeedback('impactLight');
      } else {
        // Follow - create a new document
        await setDoc(doc(collection(firestoreDB, 'following')), {
          followerId: user.id,
          followingId: selectedUserId,
          createdAt: serverTimestamp(),
        });
        setIsFollowing(true);
        triggerHapticFeedback('notificationSuccess');
        // 🏅 Check Influencer badge for the followed user (fire-and-forget)
        checkInfluencerBadge(appdatabase, firestoreDB, selectedUserId);
      }
    } catch (err) {
      console.error('Error toggling follow:', err);
      Alert.alert(t('home.alert.error'), t('profile.follow_update_failed'));
    } finally {
      setFollowLoading(false);
    }
  }, [user?.id, selectedUserId, firestoreDB, isFollowing, triggerHapticFeedback, t]);

  // ─────────────────────────────────────────────
  // Clipboard
  const copyToClipboard = (code) => {
    triggerHapticFeedback('impactLight');
    Clipboard.setString(code);
    showSuccessMessage(t('value.copy'), t('value.copy_success'));
  };

  // ─────────────────────────────────────────────
  // Open Roblox Profile
  const handleOpenRobloxProfile = useCallback(async () => {
    const robloxUsername = mergedUser?.robloxUsername;
    const robloxUserId = mergedUser?.robloxUserId;

    if (!robloxUsername && !robloxUserId) {
      return;
    }

    triggerHapticFeedback('impactLight');

    try {
      // Construct URLs
      let robloxAppUrl = null;
      let robloxWebUrl = null;

      if (robloxUserId) {
        // Use userId for app deep link (most reliable)
        robloxAppUrl = `roblox://users/${robloxUserId}`;
        // Use search URL format for web (works with username)
        robloxWebUrl = robloxUsername
          ? `https://www.roblox.com/search/users?keyword=${encodeURIComponent(robloxUsername)}`
          : `https://www.roblox.com/users/${robloxUserId}`;
      } else if (robloxUsername) {
        // Use search URL format with username
        robloxWebUrl = `https://www.roblox.com/search/users?keyword=${encodeURIComponent(robloxUsername)}`;
      }

      if (!robloxWebUrl) {
        Alert.alert(t('home.alert.error'), t('profile.roblox_app_error'));
        return;
      }

      // Try to open in Roblox app first (only if we have userId)
      if (robloxAppUrl) {
        try {
          const canOpenApp = await Linking.canOpenURL(robloxAppUrl);
          if (canOpenApp) {
            await Linking.openURL(robloxAppUrl);
            return; // Successfully opened in app
          }
        } catch (appError) {
          console.log('Could not open in Roblox app, falling back to browser:', appError);
        }
      }

      // Fallback to browser with search URL
      await Linking.openURL(robloxWebUrl);
    } catch (error) {
      console.error('Error opening Roblox profile:', error);
      Alert.alert(t('home.alert.error'), t('profile.roblox_error'));
    }
  }, [mergedUser?.robloxUsername, mergedUser?.robloxUserId, triggerHapticFeedback, t]);

  // ✅ Memoize formatCreatedAt — shows readable date (e.g. "Jan 15, 2024")
  const formatCreatedAt = useCallback((timestamp) => {
    if (!timestamp) return null;

    const now = Date.now();
    if (timestamp > now + 86400000) return null; // more than 1 day in the future = invalid

    const date = new Date(timestamp);
    if (isNaN(date.getTime())) return null;

    return date.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  }, []);

  // ✅ Memoize getTimestampMs
  const getTimestampMs = useCallback((ts) => {
    if (!ts) return null;

    // Firestore Timestamp instance
    if (typeof ts.toDate === 'function') {
      return ts.toDate().getTime();
    }

    // { seconds, nanoseconds }
    if (typeof ts.seconds === 'number') {
      return ts.seconds * 1000 + Math.floor((ts.nanoseconds || 0) / 1e6);
    }

    // already a number?
    if (typeof ts === 'number') return ts;

    return null;
  }, []);

  // ─────────────────────────────────────────────
  // Ban / Unban
  const handleBanToggle = async () => {
    if (!selectedUserId) return;

    const action = isBlock ? t('chat.unblock') : t('chat.block');

    Alert.alert(
      `${action}`,
      isBlock
        ? t('profile.unblock_confirm', { name: userName })
        : t('profile.block_confirm', { name: userName }),
      [
        { text: t('chat.cancel'), style: 'cancel' },
        {
          text: action,
          style: 'destructive',
          onPress: async () => {
            try {
              let updatedBannedUsers;

              // ✅ Safety check for array
              const currentBanned = Array.isArray(bannedUsers) ? bannedUsers : [];
              if (isBlock) {
                updatedBannedUsers = currentBanned.filter(
                  (id) => id !== selectedUserId,
                );
              } else {
                updatedBannedUsers = [...currentBanned, selectedUserId];
              }

              await updateLocalState('bannedUsers', updatedBannedUsers);

              // ✅ Sync to RTDB for server-side notification filtering
              if (user?.id && appdatabase) {
                const blockedRef = ref(appdatabase, `users/${user.id}/blocked_users/${selectedUserId}`);
                if (isBlock) {
                  // Unblocking — remove from DB
                  await set(blockedRef, null);
                } else {
                  // Blocking — add to DB
                  await set(blockedRef, true);
                }
              }

              setTimeout(() => {
                showSuccessMessage(
                  t('home.alert.success'),
                  isBlock
                    ? t('profile.user_unblocked', { name: userName })
                    : t('profile.user_blocked', { name: userName }),
                );
              }, 100);
            } catch (error) {
              console.error('❌ Error toggling ban status:', error);
            }
          },
        },
      ],
    );
  };
  // ─────────────────────────────────────────────
  // Moderator Actions
  const loadPlayerSteps = useCallback(async () => {
    if (!selectedUserId || !appdatabase) return;
    let email = mergedUser?.email || null;
    if (!email) {
      try { email = await getUserEmail(appdatabase, selectedUserId); } catch (e) { email = null; }
    }
    setPlayerSteps(await fetchPlayerSteps({ db: appdatabase, email, uid: selectedUserId }));
  }, [selectedUserId, appdatabase, mergedUser?.email]);

  useEffect(() => {
    if (showModTools && (isAdmin || user?.isModerator || user?.isBabyMod)) loadPlayerSteps();
  }, [showModTools, isAdmin, user?.isModerator, user?.isBabyMod, loadPlayerSteps]);

  // Opens the reason prompt for warn / ban_request (same email fallback as
  // strike and mute below).
  const openReasonFor = async (type, value = null) => {
    let email = mergedUser?.email || null;
    if (!email && selectedUserId && appdatabase) {
      try { email = await getUserEmail(appdatabase, selectedUserId); } catch (e) { email = null; }
    }
    if (!email) { Alert.alert('Error', 'User email not found.'); return; }
    setReasonActionType({ type, value, email });
    setAdminReason('');
    handoff(toggleModal, () => setShowReasonModal(true));
  };
  const handleWarnUser = () => openReasonFor('warn');
  const handleAskBan = () => openReasonFor('ban_request');

  const handleApplyStrike = async (strikeCount) => {
    // Step by step: MOD / JMD can't skip a strike (admins can).
    if (!strikeAllowed(strikeCount, { isAdmin, strikeCount: playerSteps?.strikeCount || 0 })) {
      Alert.alert('One step at a time', 'Mods go warning → strike 1 → strike 2. For anything more, ask an admin for a permanent ban.');
      return;
    }
    if (!mergedUser?.email) {
      // Try users_private (staff-readable), then the legacy users/{uid} leaf
      if (selectedUserId && appdatabase) {
        try {
          const fallbackEmail = await getUserEmail(appdatabase, selectedUserId);
          if (fallbackEmail) {
            // Update mergedUser isn't possible from here, so use it directly
            setReasonActionType({ type: 'strike', value: strikeCount, email: fallbackEmail });
            setAdminReason('');
            handoff(toggleModal, () => setShowReasonModal(true));
            return;
          }
        } catch (e) {
          console.log('[MOD] Fallback email lookup failed:', e);
        }
      }
      Alert.alert("Error", "User email not found.");
      return;
    }
    setReasonActionType({ type: 'strike', value: strikeCount, email: mergedUser.email });
    setAdminReason('');
    handoff(toggleModal, () => setShowReasonModal(true));
  };

  const handleMuteUser = async (minutes) => {
    const muteNo = muteProblem(minutes, { isAdmin, warn24h: playerSteps?.warn24h || 0 });
    if (muteNo === 'warn_first') {
      Alert.alert('Warn first', 'Give the player a warning and a reason before any mute.');
      return;
    }
    if (muteNo === 'too_long') {
      Alert.alert('Too long', 'Mods can mute for up to 2 hours.');
      return;
    }
    if (!mergedUser?.email) {
      if (selectedUserId && appdatabase) {
        try {
          const fallbackEmail = await getUserEmail(appdatabase, selectedUserId);
          if (fallbackEmail) {
            setReasonActionType({ type: 'mute', value: minutes, email: fallbackEmail });
            setAdminReason('');
            handoff(toggleModal, () => setShowReasonModal(true));
            return;
          }
        } catch (e) {
          console.log('[MOD] Fallback email lookup failed:', e);
        }
      }
      Alert.alert("Error", "User email not found.");
      return;
    }
    setReasonActionType({ type: 'mute', value: minutes, email: mergedUser.email });
    setAdminReason('');
    handoff(toggleModal, () => setShowReasonModal(true));
  };

  // ─────────────────────────────────────────────
  // Admin/Mod: Delete ALL user data across Firebase
  const [deletingUser, setDeletingUser] = useState(false);

  const handleDeleteUserData = useCallback(async () => {
    if (!selectedUserId || !firestoreDB || !appdatabase) return;
    if (!isAdmin) return; // admin only

    const targetName = mergedUser?.displayName || mergedUser?.sender || userName || 'this user';

    const confirmStep1 = () => new Promise((resolve, reject) => {
      Alert.alert(
        '⚠️ Delete User Data',
        `This will permanently delete ALL data for "${targetName}" (${selectedUserId}).\n\nThis includes:\n• Profile & user node\n• All reviews (given & received)\n• All trades\n• All posts\n• Followers/following\n• Chat metadata\n• Group memberships\n• Streaks, notifications, cosmetics\n\nThis action CANNOT be undone.`,
        [
          { text: 'Cancel', style: 'cancel', onPress: reject },
          { text: 'Continue', style: 'destructive', onPress: resolve },
        ]
      );
    });

    const confirmStep2 = () => new Promise((resolve, reject) => {
      Alert.alert(
        '🔴 Final Confirmation',
        `Are you ABSOLUTELY sure you want to delete all data for "${targetName}"?\n\nType the action to confirm.`,
        [
          { text: 'Cancel', style: 'cancel', onPress: reject },
          { text: 'DELETE EVERYTHING', style: 'destructive', onPress: resolve },
        ]
      );
    });

    try {
      await confirmStep1();
      await confirmStep2();

      setDeletingUser(true);

      const uid = selectedUserId;
      const errors = [];

      // ── 1. RTDB: Remove user nodes ──────────────────────────
      const rtdbPaths = [
        `users/${uid}`,           // profile, xp, shop, cosmetics, badges, blocked_users
        `presence/${uid}`,        // online status
        `chat_meta_data/${uid}`,  // private chat metadata
        `group_meta_data/${uid}`, // group chat metadata
        `reward/${uid}`,          // reward center data
        `activeChats/${uid}`,     // active chat session tracking
      ];
      for (const path of rtdbPaths) {
        try { await remove(ref(appdatabase, path)); }
        catch (e) { errors.push(`RTDB ${path}: ${e.message}`); }
      }


      // ── 2. Firestore: Delete documents where userId matches ──
      // Helper: query + batch-delete all matching docs (handles >500 doc limit)
      const deleteQueryDocs = async (collectionName, field, value) => {
        try {
          const q = query(collection(firestoreDB, collectionName), where(field, '==', value));
          const snap = await getDocs(q);
          if (snap.empty) return 0;
          // writeBatch has a 500-ops limit, so chunk
          const CHUNK = 450;
          for (let i = 0; i < snap.docs.length; i += CHUNK) {
            const batch = writeBatch(firestoreDB);
            snap.docs.slice(i, i + CHUNK).forEach(d => batch.delete(d.ref));
            await batch.commit();
          }
          return snap.size;
        } catch (e) {
          errors.push(`Firestore ${collectionName}[${field}]: ${e.message}`);
          return 0;
        }
      };

      // Helper: delete single doc by ID (silently skips if doc doesn't exist)
      const deleteSingleDoc = async (collectionName, docId) => {
        try { await deleteDoc(doc(firestoreDB, collectionName, docId)); }
        catch (e) { errors.push(`Firestore ${collectionName}/${docId}: ${e.message}`); }
      };

      // Reviews (given by this user)
      await deleteQueryDocs('reviews', 'fromUserId', uid);
      // Reviews (received by this user)
      await deleteQueryDocs('reviews', 'toUserId', uid);
      // Reviews profile doc (stores ownedPets, wishlistPets, bio)
      await deleteSingleDoc('reviews', uid);

      // Ratings summary doc
      await deleteSingleDoc('user_ratings_summary', uid);

      // User profile doc
      await deleteSingleDoc('user_profiles', uid);

      // Game stats
      await deleteSingleDoc('game_stats', uid);

      // Trades
      await deleteQueryDocs('trades_new', 'userId', uid);

      // Following (user follows others)
      await deleteQueryDocs('following', 'followerId', uid);
      // Following (others follow user)
      await deleteQueryDocs('following', 'followingId', uid);

      // Notifications (sent to user + about user)
      await deleteQueryDocs('notifications', 'userId', uid);
      await deleteQueryDocs('notifications', 'targetUserId', uid);

      // Design Posts
      await deleteQueryDocs('designPosts', 'userId', uid);

      // Group invitations
      await deleteQueryDocs('group_invitations', 'invitedUserId', uid);
      await deleteQueryDocs('group_invitations', 'invitedBy', uid);

      // Group join requests
      await deleteQueryDocs('group_join_requests', 'userId', uid);

      // User activity
      await deleteQueryDocs('user_activity', 'userId', uid);

      // Cosmetics inventory
      await deleteSingleDoc('cosmetics_inventory', uid);

      // Streaks (Firestore — fields may be user1/user2 or participantIds)
      try {
        const streaksRef = collection(firestoreDB, 'streaks');
        const q1 = query(streaksRef, where('user1', '==', uid));
        const q2 = query(streaksRef, where('user2', '==', uid));
        const [s1, s2] = await Promise.all([getDocs(q1), getDocs(q2)]);
        const allDocs = [...s1.docs, ...s2.docs];
        // Dedupe (same doc may appear in both queries)
        const seen = new Set();
        const uniqueDocs = allDocs.filter(d => {
          if (seen.has(d.id)) return false;
          seen.add(d.id);
          return true;
        });
        if (uniqueDocs.length > 0) {
          const CHUNK = 450;
          for (let i = 0; i < uniqueDocs.length; i += CHUNK) {
            const batch = writeBatch(firestoreDB);
            uniqueDocs.slice(i, i + CHUNK).forEach(d => batch.delete(d.ref));
            await batch.commit();
          }
        }
      } catch (e) { errors.push(`Firestore streaks: ${e.message}`); }

      setDeletingUser(false);

      if (errors.length > 0) {
        console.warn('[DeleteUser] Partial errors:', errors);
        Alert.alert(
          'Deletion Complete (with warnings)',
          `User data for "${targetName}" has been deleted.\n\n${errors.length} non-critical error(s) occurred. Check console for details.`
        );
      } else {
        Alert.alert(
          '✅ User Deleted',
          `All data for "${targetName}" has been permanently removed.`
        );
      }

      toggleModal();
    } catch (e) {
      // User cancelled or error
      setDeletingUser(false);
      if (e?.message) {
        console.error('[DeleteUser] Error:', e);
        Alert.alert('Error', `Failed to delete user data: ${e.message}`);
      }
    }
  }, [selectedUserId, firestoreDB, appdatabase, isAdmin, mergedUser, userName, toggleModal]);

  const handleBanUser = async () => {
    if (!mergedUser?.email) {
      if (selectedUserId && appdatabase) {
        try {
          const fallbackEmail = await getUserEmail(appdatabase, selectedUserId);
          if (fallbackEmail) {
            setReasonActionType({ type: 'ban', email: fallbackEmail });
            setAdminReason('');
            handoff(toggleModal, () => setShowReasonModal(true));
            return;
          }
        } catch (e) {
          console.log('[MOD] Fallback email lookup failed:', e);
        }
      }
      Alert.alert("Error", "User email not found.");
      return;
    }
    setReasonActionType({ type: 'ban', email: mergedUser.email });
    setAdminReason('');
    handoff(toggleModal, () => setShowReasonModal(true));
  };

  const confirmAdminAction = async () => {
    if (!reasonActionType) return;
    // Rules for mods: no warn / mute / strike / ban without a reason.
    if (!reasonOk(adminReason)) {
      Alert.alert('Reason needed', 'Pick a reason or write at least 5 characters.');
      return;
    }
    if (reasonActionType.type === 'ban_request' && adminEvidence.length === 0) {
      Alert.alert('Proof needed', 'Attach at least one screenshot for the admin.');
      return;
    }
    Keyboard.dismiss();

    // Ban/mute/strike can be disabled for moderators by an admin. Admins are
    // never blocked. Moderators keep delete powers regardless of this switch.
    const gatedActions = ['ban', 'mute', 'strike'];
    if (
      gatedActions.includes(reasonActionType.type) &&
      !canStaffBanMute({ isAdmin, isModerator: user?.isModerator, isBabyMod: user?.isBabyMod, modControlsEnabled })
    ) {
      setShowReasonModal(false);
      setReasonActionType(null);
      Alert.alert('Disabled', 'Moderator ban & mute are currently turned off by an admin.');
      return;
    }

    // Only an admin may sanction staff. utils.js re-checks this inside
    // ban/strike/mute, but that call only sees whatever uid the caller hands
    // it — here `selectedUserId` is unambiguous, so check it at the source
    // and fail before the evidence upload rather than after.
    if ([...gatedActions, 'warn', 'ban_request'].includes(reasonActionType.type)) {
      const actorRole = isAdmin ? 'admin' : (user?.isModerator ? 'moderator' : (user?.isBabyMod ? 'baby_mod' : null));
      const allowed = await canSanctionTarget({
        targetUid: selectedUserId,
        bannerInfo: { role: actorRole },
        showAlert: true,
      });
      if (!allowed) {
        setShowReasonModal(false);
        setReasonActionType(null);
        return;
      }
    }

    setShowReasonModal(false);

    const currentUser = auth().currentUser;
    // Name + picture from the in-app profile. The Firebase Auth ones are the
    // Google account's and never change when a MOD renames in the app, so the
    // ban record and the mod log carried that name forever.
    const bannerInfo = {
      id: currentUser?.uid,
      displayName: user?.displayName || currentUser?.displayName || 'Admin',
      avatar: user?.avatar || currentUser?.photoURL,
      // Recorded on the audit-log row so the history shows what authority
      // the action was taken under, not just who took it.
      role: isAdmin ? 'admin' : (user?.isModerator ? 'moderator' : (user?.isBabyMod ? 'baby_mod' : null)),
    };
    
    // Use fallback email from reasonActionType if mergedUser.email is missing
    const actionEmail = mergedUser?.email || reasonActionType.email;
    if (!actionEmail) {
      Alert.alert('Error', 'User email not found.');
      setReasonActionType(null);
      return;
    }

    // Fallback default reason logic
    const finalReason = adminReason.trim() !== '' ? adminReason.trim() : undefined;

    // Upload the screenshots before anything is applied. uploadEvidence
    // throws; a sanction that lands with its proof silently dropped is worse
    // than one the mod has to retry while the images are still to hand.
    let evidenceUrls = null;
    if (adminEvidence.length > 0) {
      setAdminEvidenceBusy(true);
      try {
        evidenceUrls = await uploadEvidence(adminEvidence);
      } catch (e) {
        setAdminEvidenceBusy(false);
        setShowReasonModal(true);   // reopen: the mod still has their picks
        // Let the sheet finish presenting before the alert goes up. An alert
        // is a UIAlertController presented from the topmost view controller,
        // and UIKit refuses to present into a modal that is still animating
        // in — the mod would be left with neither, on an error path where
        // they most need to read the message.
        setTimeout(() => {
          Alert.alert(
            'Screenshots did not upload',
            `${e?.message || 'Upload failed.'}\n\nNothing has been applied. Try again, or remove the screenshots to proceed without them.`,
          );
        }, 400);
        return;
      }
      setAdminEvidenceBusy(false);
    }

    if (reasonActionType.type === 'warn') {
      const sent = await sendWarning({
        db: appdatabase,
        target: { id: selectedUserId, email: actionEmail, displayName: mergedUser?.displayName || userName },
        reason: finalReason,
        actor: bannerInfo,
      });
      Alert.alert(sent ? 'Warning sent' : 'Not sent', sent
        ? 'The player sees it the next time they open the app.'
        : 'Could not send the warning. Try again.');
      if (sent) loadPlayerSteps();

    } else if (reasonActionType.type === 'ban_request') {
      try {
        const res = await createBanRequest({
          target: { id: selectedUserId, email: actionEmail, displayName: mergedUser?.displayName || userName },
          reason: finalReason,
          evidenceUrls,
          actorName: bannerInfo.displayName,
        });
        Alert.alert(res?.ok ? 'Sent to the admins' : 'Not sent', res?.ok
          ? 'An admin will look at the proof and decide.'
          : banRequestReasonText(res));
        if (res?.ok) loadPlayerSteps();
      } catch (e) {
        Alert.alert('Not sent', 'Check your connection and try again.');
      }

    } else if (reasonActionType.type === 'strike') {
      const strikeCount = reasonActionType.value;
      const success = await setUserStrike(
        actionEmail,
        strikeCount,
        selectedUserId,
        true,
        bannerInfo,
        mergedUser,
        finalReason,
        'group_chat',
        evidenceUrls
      );
      if (success) {
        invalidateFullProfile(selectedUserId);
        setIsBanned(true);
        loadPlayerSteps();
      }

    } else if (reasonActionType.type === 'mute') {
      const minutes = reasonActionType.value;
      const success = await muteUser(
        actionEmail,
        minutes,
        mergedUser,
        bannerInfo,
        true,
        finalReason,
        'group_chat',
        evidenceUrls
      );
      if (success) {
        invalidateFullProfile(selectedUserId);
        setIsBanned(true);
        loadPlayerSteps();
      }

    } else if (reasonActionType.type === 'ban') {
      const success = await banUserwithEmail(
        actionEmail,
        isAdmin,
        selectedUserId,
        mergedUser,
        bannerInfo,
        finalReason,
        'group_chat',
        evidenceUrls
      );
      if (success) {
        invalidateFullProfile(selectedUserId);
        setIsBanned(true);
        loadPlayerSteps();
      }
    }
    
    setReasonActionType(null);
    setAdminEvidence([]);
  };

  const handleUnbanUser = async () => {
    if (!mergedUser?.email) return;

    const confirm = await new Promise((resolve) => {
      Alert.alert(
        "Unban User",
        `Are you sure you want to unban ${userName}?`,
        [
          { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
          { text: "Unban", onPress: () => resolve(true) }
        ]
      );
    });

    if (!confirm) return;

    const me = auth().currentUser;
    const success = await unbanUserWithEmail(mergedUser.email, true, {
      id: me?.uid,
      displayName: user?.displayName || me?.displayName || 'Admin',
      role: isAdmin ? 'admin' : (user?.isModerator ? 'moderator' : (user?.isBabyMod ? 'baby_mod' : null)),
    }, null, 'group_chat');
    if (success) {
      invalidateFullProfile(selectedUserId);
      setIsBanned(false);
    }
  };

  const handlePromoteModerator = async () => {
    const confirm = await new Promise((resolve) => {
      Alert.alert(
        "Promote to Moderator",
        `Are you sure you want to make ${userName} a Moderator?`,
        [
          { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
          { text: "Promote", onPress: () => resolve(true) }
        ]
      );
    });

    if (!confirm) return;

    const success = await makeModerator(selectedUserId);
    if (success) {
      invalidateFullProfile(selectedUserId);
      // makeModerator also clears isBabyMod: a JMD promoted to MOD leaves the JMD seat.
      setRoleOverride(selectedUserId, { isModerator: true, isBabyMod: false });
      setUserData(prev => ({ ...prev, isModerator: true, isBabyMod: false }));
    }
  };

  const handleDemoteModerator = async () => {
    const confirm = await new Promise((resolve) => {
      Alert.alert(
        "Remove Moderator",
        `Are you sure you want to remove Moderator status from ${userName}?`,
        [
          { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
          { text: "Remove", style: "destructive", onPress: () => resolve(true) }
        ]
      );
    });

    if (!confirm) return;

    const success = await removeModerator(selectedUserId);
    if (success) {
      invalidateFullProfile(selectedUserId);
      setRoleOverride(selectedUserId, { isModerator: false });
      setUserData(prev => ({ ...prev, isModerator: false }));
    }
  };


  // ─────────────────────────────────────────────
  // Start chat
  const handleStartChat = () => {
    if (startChat) startChat();
  };

  // ── MOD / Junior Mod ──
  // Elections (supabase/038) are one way in. Since 2026-10-03 an admin can
  // also appoint a MOD or JMD straight from this panel, with no squad / age /
  // record bar (the owner's call: the bar kept blocking appointments). The
  // same power can be delegated: an admin lists a user in Admin Dashboard →
  // Staff Access (RTDB /jmd_granters/{uid}); GlobelStats resolves that into
  // `canGrantJmd`, and the /users rule carries the matching carve-out for
  // isModerator and isBabyMod. A granter gets exactly these chips and no
  // other staff power. Removing a MOD / JMD who was elected closes their
  // term (runStaffElections).
  const canManageBabyMod = isAdmin || !!canGrantJmd;
  const canManageModerator = isAdmin || !!canGrantJmd;
  const canManageBadges = isAdmin || !!user?.isModerator;
  // Trusted / CMSR (house, art) / Helper go only to players with BADGE_MIN_SQUAD squad
  // friends (the RTDB rule checks /squad_size; this is the matching UI).
  // A MOD on Admin Dashboard → Badge Access (/badge_granters) skips the bar.
  const targetSquad = Number(mergedUser?.squadCount) || 0;
  const badgeAllowed = canGrantBadge({ isAdmin, anySquad: !!canGrantBadgeAnySquad, targetSquad });
  const canDeleteUser = isAdmin;
  // Staff targets are off-limits to everyone but admins (2026-09-20). Drives
  // the UI only; utils.js/canSanctionTarget and the RTDB rule are what
  // actually enforce it.
  const targetIsStaff = !!(mergedUser?.isModerator || mergedUser?.isBabyMod
    || mergedUser?.isAdmin || mergedUser?.admin);
  const canSanction = isAdmin || !targetIsStaff;

  const handleMakeBabyMod = async () => {
    if (!selectedUserId || !appdatabase) return;
    const confirm = await new Promise((resolve) => {
      Alert.alert('Make Junior Mod', `Make ${userName} a Junior Mod? They can only mute users for up to 2 hours.`, [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Confirm', onPress: () => resolve(true) }
      ]);
    });
    if (!confirm) return;
    try {
      // One atomic write: the flag + a rolesUpdatedAt stamp, so the Supabase
      // mirror always runs (even if the flag value did not change).
      await update(ref(appdatabase, `users/${selectedUserId}`), { isBabyMod: true, rolesUpdatedAt: Date.now() });
      invalidateFullProfile(selectedUserId);
      setRoleOverride(selectedUserId, { isBabyMod: true });
      setUserData(prev => ({ ...prev, isBabyMod: true }));
      Alert.alert('Success', `${userName} is now a Junior Mod`);
    } catch (err) {
      Alert.alert('Error', 'Failed to set Junior Mod');
    }
  };

  const handleRemoveBabyMod = async () => {
    if (!selectedUserId || !appdatabase) return;
    const confirm = await new Promise((resolve) => {
      Alert.alert('Remove Junior Mod', `Remove Junior Mod role from ${userName}?`, [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Remove', style: 'destructive', onPress: () => resolve(true) }
      ]);
    });
    if (!confirm) return;
    try {
      // `null` inside update() still deletes the key; the stamp makes a repeat
      // removal a real write so a stale Supabase copy gets re-mirrored.
      await update(ref(appdatabase, `users/${selectedUserId}`), { isBabyMod: null, rolesUpdatedAt: Date.now() });
      invalidateFullProfile(selectedUserId);
      setRoleOverride(selectedUserId, { isBabyMod: false });
      setUserData(prev => ({ ...prev, isBabyMod: false }));
      Alert.alert('Success', `${userName} is no longer a Junior Mod`);
    } catch (err) {
      Alert.alert('Error', 'Failed to remove Junior Mod');
    }
  };

  // ── Avatar moderation ──
  // Clears users/{uid}/avatar so the profile falls back to the default
  // display-pic everywhere it's rendered. No Supabase write needed: `avatar` is
  // in mirrorUsersToSupabase's IDENTITY_KEYS (and in mirrorModsRoster), so the
  // existing RTDB trigger propagates the clear on its own.
  const handleResetAvatar = async () => {
    if (!selectedUserId || !appdatabase) return;
    const confirm = await new Promise((resolve) => {
      Alert.alert(
        'Reset Avatar',
        `Reset ${userName}'s profile picture back to the default?`,
        [
          { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
          { text: 'Reset', style: 'destructive', onPress: () => resolve(true) },
        ]
      );
    });
    if (!confirm) return;
    try {
      await update(ref(appdatabase, `users/${selectedUserId}`), { avatar: null });
      invalidateFullProfile(selectedUserId);
      setUserData(prev => ({ ...prev, avatar: null }));
      Alert.alert('Success', `${userName}'s avatar has been reset to the default`);
    } catch (err) {
      Alert.alert('Error', 'Failed to reset avatar');
    }
  };


  // Reset when drawer closes
  useEffect(() => {
    // reasonActionType is set before the drawer is closed, and the reason
    // modal only opens once the drawer has finished dismissing. Without it in
    // this guard the profile data would be wiped during that gap and the
    // sanction sheet would open against a blank user.
    if (!isVisible && !showReasonModal && !reasonActionType) {
      setLoadDetails(false);
      setRatingSummary(null);
      setUserBio(null);
      setFollowersCount(0); // ✅ Reset count
      setOwnedPets([]);
      setWishlistPets([]);
      setReviews([]);
      lastReviewDocRef.current = null;
      isLoadingRef.current = false;
      setLastReviewDoc(null);
      setHasMoreReviews(false);
      setStarFilter(null);
      setCreatedAtText(null);
      setUserPoints(null);
      setUserData(null); // ✅ Clear fetched user data
      setShowModTools(false); // ✅ Hide mod tools on close
      setTrades([]);
      setLastTradeDoc(null);
      setHasMoreTrades(false);
    }
  }, [isVisible, showReasonModal, reasonActionType]);

  // ─────────────────────────────────────────────
  // Load rating summary + joined
  useEffect(() => {
    if (!isVisible || !selectedUserId || !loadDetails) return;

    let isMounted = true;

    const loadRatingSummary = async () => {
      setLoadingRating(true);
      try {
        // ✅ OPTIMIZED: Fetch only specific fields instead of full user object
        // ✅ MIGRATED: Read rating summary from Firestore user_ratings_summary (single source of truth)
        // Bio comes from the PUBLIC profile copy (see Code/Helper/publicProfile.js),
        // shared with the portfolio loader: one read, never the Private pets.
        const [summaryDocSnap, createdSnap, rewardPointsSnap, publicProfile, countSnapshot, identityForDates] = await Promise.all([
          getDoc(doc(firestoreDB, 'user_ratings_summary', selectedUserId)),
          get(ref(appdatabase, `users/${selectedUserId}/createdAt`)),
          get(ref(appdatabase, `users/${selectedUserId}/xp/total`)).catch(() => null),
          getPublicProfile(firestoreDB, selectedUserId).catch(() => null),
          getCountFromServer(
            query(collection(firestoreDB, 'following'), where('followingId', '==', selectedUserId))
          ).catch(err => { console.error("Error fetching followers:", err); return { data: () => ({ count: 0 }) }; }),
          getIdentity(selectedUserId).catch(() => null),
        ]);

        if (!isMounted) return;

        // ✅ Set Follower Count
        if (countSnapshot && typeof countSnapshot.data === 'function') {
          setFollowersCount(countSnapshot.data().count);
        } else if (countSnapshot && countSnapshot.data) {
          // fallback for catch return
          setFollowersCount(0);
        }


        // ✅ FIRESTORE ONLY: Load rating summary from user_ratings_summary
        if (summaryDocSnap.exists()) {
          const summaryData = summaryDocSnap.data();
          if (summaryData) {
            setRatingSummary({
              value: Number(summaryData.averageRating || 0),
              count: Number(summaryData.count || 0),
            });
          }
        } else {
          // ✅ COST-OPTIMIZED: Only recalculate if summary truly missing (one-time per user)
          // Check RTDB first (free) before expensive Firestore query
          const avgSnap = await get(ref(appdatabase, `averageRatings/${selectedUserId}`));
          if (avgSnap.exists()) {
            // ✅ RTDB has data - migrate it (cheap: 1 RTDB read + 1 Firestore write)
            const avgData = avgSnap.val();
            const avgValue = Number(avgData.value || 0);
            const avgCount = Number(avgData.count || 0);

            setRatingSummary({
              value: avgValue,
              count: avgCount,
            });

            if (avgValue > 0 || avgCount > 0) {
              setDoc(
                doc(firestoreDB, 'user_ratings_summary', selectedUserId),
                {
                  averageRating: avgValue,
                  count: avgCount,
                  updatedAt: serverTimestamp(),
                },
                { merge: true }
              ).catch(err => console.error('Error migrating rating summary to Firestore:', err));
            }
          } else {
            // ✅ Only query Firestore reviews if RTDB also has no data (expensive operation)
            // This ensures we don't waste reads if RTDB migration is possible
            try {
              const reviewsQuery = query(
                collection(firestoreDB, 'reviews'),
                where('toUserId', '==', selectedUserId),
                limit(100) // ✅ COST LIMIT: Max 100 reviews per calculation (prevents huge reads)
              );
              const reviewsSnapshot = await getDocs(reviewsQuery);

              if (!reviewsSnapshot.empty) {
                let totalRating = 0;
                let ratingCount = 0;

                reviewsSnapshot.docs.forEach((doc) => {
                  const reviewData = doc.data();
                  if (reviewData.rating && typeof reviewData.rating === 'number') {
                    totalRating += reviewData.rating;
                    ratingCount += 1;
                  }
                });

                if (ratingCount > 0) {
                  const calculatedAverage = totalRating / ratingCount;

                  setRatingSummary({
                    value: parseFloat(calculatedAverage.toFixed(2)),
                    count: ratingCount,
                  });

                  // ✅ Create summary (prevents future recalculations)
                  await setDoc(
                    doc(firestoreDB, 'user_ratings_summary', selectedUserId),
                    {
                      averageRating: parseFloat(calculatedAverage.toFixed(2)),
                      count: ratingCount,
                      updatedAt: serverTimestamp(),
                    },
                    { merge: true }
                  );
                } else {
                  setRatingSummary(null);
                }
              } else {
                setRatingSummary(null);
              }
            } catch (error) {
              console.error('Error calculating summary from reviews:', error);
              setRatingSummary(null);
            }
          }
        }

        const bioValue = publicProfile?.bio || null;
        // null → the translated default is shown at render time.
        setUserBio(bioValue && bioValue !== DEFAULT_BIO_EN ? bioValue : null);

        // Prefer Supabase user_identity for created_at_ms / last_activity_ms —
        // those are already there from the backfill. Fall back to RTDB createdAt
        // (already fetched above) for brand-new users or mirror-lag cases.
        const supaCreatedMs = identityForDates?.createdAt ?? null; // user_identity.created_at_ms
        const supaLastActivityMs = identityForDates?.lastActivity ?? null; // user_identity.last_activity_ms

        const resolveTs = (raw) => {
          if (raw == null) return NaN;
          if (typeof raw === 'number') return raw < 1e12 ? raw * 1000 : raw;
          return Date.parse(raw);
        };

        const createdTs = supaCreatedMs
          ? resolveTs(supaCreatedMs)
          : resolveTs(createdSnap.exists() ? createdSnap.val() : null);

        if (!Number.isNaN(createdTs)) {
          setCreatedAtText(formatCreatedAt(createdTs));
          setUserCreatedAtMs(createdTs);
        } else {
          // Last resort: lastActivity from Supabase or RTDB
          const lastActivityTs = resolveTs(supaLastActivityMs);
          if (!Number.isNaN(lastActivityTs)) {
            setCreatedAtText(formatCreatedAt(lastActivityTs));
            setUserCreatedAtMs(lastActivityTs);
          } else {
            try {
              const lastActivitySnap = await get(ref(appdatabase, `users/${selectedUserId}/lastActivity`));
              const ts = resolveTs(lastActivitySnap.exists() ? lastActivitySnap.val() : null);
              setCreatedAtText(!Number.isNaN(ts) ? formatCreatedAt(ts) : null);
              if (!Number.isNaN(ts)) setUserCreatedAtMs(ts);
            } catch {
              setCreatedAtText(null);
            }
          }
        }

        // ✅ Load user XP (RTDB)
        if (rewardPointsSnap?.exists()) {
          setUserPoints(rewardPointsSnap.val() || 0);
        } else {
          setUserPoints(0);
        }
      } catch (err) {
        console.log('Rating load error:', err);
        if (isMounted) {
          setRatingSummary(null);
          setCreatedAtText(null);
          setUserPoints(null);
        }
      } finally {
        if (isMounted) setLoadingRating(false);
      }
    };

    loadRatingSummary();

    return () => {
      isMounted = false;
    };
  }, [isVisible, selectedUserId, loadDetails, appdatabase, firestoreDB]);

  // ─────────────────────────────────────────────
  // Load pets
  useEffect(() => {
    if (!isVisible || !selectedUserId || !loadDetails) return;

    let isMounted = true;

    const loadPets = async () => {
      setLoadingPets(true);
      try {
        // Only the PUBLIC part: "For Trade" pets, "Looking for" wishes. The full
        // user_profiles doc (with Private pets) is never downloaded for others.
        const pub = await getPublicProfile(firestoreDB, selectedUserId);
        if (!isMounted) return;
        setOwnedPets(pub.forTrade);
        setWishlistPets(pub.lookingFor);
      } catch (err) {
        console.log('Pets load error:', err);
        if (isMounted) {
          setOwnedPets([]);
          setWishlistPets([]);
        }
      } finally {
        if (isMounted) setLoadingPets(false);
      }
    };

    loadPets();

    return () => {
      isMounted = false;
    };
  }, [isVisible, selectedUserId, loadDetails, firestoreDB]);

  // ─────────────────────────────────────────────
  // Load reviews (paged) — ✅ Memoized with useCallback
  // ✅ Use refs to track state and avoid dependency issues
  const lastReviewDocRef = useRef(null);
  const isLoadingRef = useRef(false);

  const loadReviews = useCallback(async (reset = false, ratingFilter = null) => {
    if (!firestoreDB || !selectedUserId) return;

    // ✅ Prevent duplicate calls using ref (avoids dependency issues)
    if (isLoadingRef.current) {
      console.log('🔄 [BottomDrawer] Already loading reviews, skipping...');
      return;
    }

    isLoadingRef.current = true;
    setLoadingReviews(true);
    try {
      // ✅ Use larger page size when a star filter is active
      const pageSize = ratingFilter ? FILTERED_REVIEWS_PAGE_SIZE : REVIEWS_PAGE_SIZE;

      // ✅ Build query constraints based on filter
      const constraints = [
        collection(firestoreDB, 'reviews'),
        where('toUserId', '==', selectedUserId),
      ];

      // ⭐ Add rating filter if active
      if (ratingFilter) {
        constraints.push(where('rating', '==', ratingFilter));
      }

      constraints.push(orderBy('updatedAt', 'desc'));

      if (!reset && lastReviewDocRef.current) {
        constraints.push(startAfter(lastReviewDocRef.current));
      }

      constraints.push(limit(pageSize + 1)); // Fetch one extra to check if more exist

      const q = query(...constraints);
      const snap = await getDocs(q);

      // ✅ Check if we got more than page size (means there are more reviews)
      const hasMoreResults = snap.docs.length > pageSize;

      // ✅ Only take pageSize documents (discard the extra one)
      const docsToUse = snap.docs.slice(0, pageSize);

      // A review stores the reviewer's name from when it was written; show
      // their current one (stored name stays the fallback).
      const reviewerIds = docsToUse.map((d) => d.data()?.fromUserId).filter(Boolean);
      const reviewers = reviewerIds.length
        ? await getIdentityBatch(reviewerIds).catch(() => new Map())
        : new Map();

      const batch = docsToUse.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ...data,
          userName: reviewers.get(data.fromUserId)?.displayName || data.userName,
        };
      });

      setReviews((prev) => (reset ? batch : [...prev, ...batch]));

      // ✅ Use the last document from the actual batch (not the extra one)
      const newLastDoc = docsToUse[docsToUse.length - 1] || null;
      lastReviewDocRef.current = newLastDoc;
      setLastReviewDoc(newLastDoc);

      // ✅ hasMoreReviews is true only if we got more results than page size
      setHasMoreReviews(hasMoreResults);
    } catch (err) {
      console.log('Reviews load error:', err);
      if (reset) setReviews([]);
      setHasMoreReviews(false);
    } finally {
      isLoadingRef.current = false;
      setLoadingReviews(false);
    }
  }, [firestoreDB, selectedUserId]); // ✅ Removed loadingReviews from deps to prevent re-renders

  // initial reviews load when opening details
  useEffect(() => {
    if (!isVisible || !selectedUserId || !loadDetails) return;
    // reset pagination when details open
    lastReviewDocRef.current = null;
    setLastReviewDoc(null);
    setHasMoreReviews(false);
    loadReviews(true, starFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVisible, selectedUserId, loadDetails]); // ✅ Removed loadReviews from deps to prevent re-renders

  // ⭐ Re-fetch reviews when star filter changes
  useEffect(() => {
    if (!isVisible || !selectedUserId || !loadDetails) return;
    // Reset pagination and re-fetch with new filter
    lastReviewDocRef.current = null;
    setLastReviewDoc(null);
    setHasMoreReviews(false);
    setReviews([]);
    loadReviews(true, starFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [starFilter]);

  // ✅ Memoize handleLoadMoreReviews
  const handleLoadMoreReviews = useCallback(() => {
    if (!hasMoreReviews || loadingReviews) return;
    loadReviews(false, starFilter);
  }, [hasMoreReviews, loadingReviews, loadReviews, starFilter]);

  // ─────────────────────────────────────────────
  // Load trades (paged) — ✅ Initially show 1, then load 2 by 2
  const INITIAL_TRADES_SIZE = 1; // Show 1 trade initially
  const LOAD_MORE_TRADES_SIZE = 2; // Load 2 trades at a time when loading more

  const loadTrades = useCallback(async (reset = false) => {
    if (!firestoreDB || !selectedUserId) return;
    if (loadingTrades) return;

    setLoadingTrades(true);
    try {
      // Determine the limit based on whether it's initial load or load more
      const limitSize = reset ? INITIAL_TRADES_SIZE : LOAD_MORE_TRADES_SIZE;

      let q;
      if (!reset && lastTradeDoc) {
        q = query(
          collection(firestoreDB, 'trades_new'),
          where('userId', '==', selectedUserId),
          orderBy('timestamp', 'desc'),
          startAfter(lastTradeDoc),
          limit(limitSize + 1), // Fetch one extra to check if more exist
        );
      } else {
        q = query(
          collection(firestoreDB, 'trades_new'),
          where('userId', '==', selectedUserId),
          orderBy('timestamp', 'desc'),
          limit(limitSize + 1), // Fetch one extra to check if more exist
        );
      }

      const snap = await getDocs(q);

      // Check if we got more than page size
      const hasMoreResults = snap.docs.length > limitSize;

      // Only take limitSize documents (discard the extra one)
      const docsToUse = snap.docs.slice(0, limitSize);

      const batch = docsToUse.map((d) => ({
        id: d.id,
        ...d.data(),
      }));

      setTrades((prev) => (reset ? batch : [...prev, ...batch]));

      const newLastDoc = docsToUse[docsToUse.length - 1] || null;
      setLastTradeDoc(newLastDoc);
      setHasMoreTrades(hasMoreResults);
    } catch (err) {
      console.error('Trades load error:', err);
      if (reset) setTrades([]);
      setHasMoreTrades(false);
    } finally {
      setLoadingTrades(false);
    }
  }, [firestoreDB, selectedUserId, lastTradeDoc, loadingTrades]);

  // Initial trades load when opening details
  useEffect(() => {
    if (!isVisible || !selectedUserId || !loadDetails) return;
    setLastTradeDoc(null);
    setHasMoreTrades(false);
    loadTrades(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVisible, selectedUserId, loadDetails]);

  // ✅ Memoize handleLoadMoreTrades
  const handleLoadMoreTrades = useCallback(() => {
    if (!hasMoreTrades || loadingTrades) return;
    loadTrades(false);
  }, [hasMoreTrades, loadingTrades, loadTrades]);

  // ─────────────────────────────────────────────
  // Load Posts (paged) — ✅ Initially show 3, then load 3 by 3
  const INITIAL_POSTS_SIZE = 3;
  const LOAD_MORE_POSTS_SIZE = 3;

  const loadPosts = useCallback(async (reset = false) => {
    if (!firestoreDB || !selectedUserId) return;
    if (loadingPosts) return;

    setLoadingPosts(true);
    try {
      const limitSize = reset ? INITIAL_POSTS_SIZE : LOAD_MORE_POSTS_SIZE;
      let q;

      if (!reset && lastPostDoc) {
        q = query(
          collection(firestoreDB, 'designPosts'),
          where('userId', '==', selectedUserId),
          orderBy('createdAt', 'desc'),
          startAfter(lastPostDoc),
          limit(limitSize + 1)
        );
      } else {
        q = query(
          collection(firestoreDB, 'designPosts'),
          where('userId', '==', selectedUserId),
          orderBy('createdAt', 'desc'),
          limit(limitSize + 1)
        );
      }

      const snap = await getDocs(q);
      const hasMoreResults = snap.docs.length > limitSize;
      const docsToUse = snap.docs.slice(0, limitSize);

      const batch = docsToUse.map((d) => ({
        id: d.id,
        ...d.data(),
      }));

      setPosts((prev) => (reset ? batch : [...prev, ...batch]));
      setLastPostDoc(docsToUse[docsToUse.length - 1] || null);
      setHasMorePosts(hasMoreResults);
    } catch (err) {
      console.error('Posts load error:', err);
      if (reset) setPosts([]);
      setHasMorePosts(false);
    } finally {
      setLoadingPosts(false);
    }
  }, [firestoreDB, selectedUserId, lastPostDoc, loadingPosts]);

  // Initial posts load when opening details
  useEffect(() => {
    if (!isVisible || !selectedUserId || !loadDetails) return;
    setLastPostDoc(null);
    setHasMorePosts(false);
    loadPosts(true);
  }, [isVisible, selectedUserId, loadDetails]);

  // Handle Load More Posts
  const handleLoadMorePosts = useCallback(() => {
    if (!hasMorePosts || loadingPosts) return;
    loadPosts(false);
  }, [hasMorePosts, loadingPosts, loadPosts]);

  // ─────────────────────────────────────────────
  // Helpers for rendering - ✅ Memoized

  const renderStars = useCallback((value) => {
    const rounded = Math.round(value || 0);
    const full = '★'.repeat(Math.min(rounded, 5));
    const empty = '☆'.repeat(Math.max(0, 5 - rounded));
    return (
      <Text style={{ color: '#ffb700be', fontSize: 14, fontWeight: '600' }}>
        {full}
        <Text style={{ color: '#999' }}>{empty}</Text>
      </Text>
    );
  }, []);

  const renderPetBubble = useCallback((pet, index) => {
    // ✅ Safety checks
    if (!pet || typeof pet !== 'object') return null;

    const valueType = (pet.valueType || 'd').toLowerCase();
    const NON_PET_TYPES = ['EGGS', 'VEHICLES', 'PET WEAR', 'OTHER', 'TOYS', 'FOOD', 'STROLLERS', 'GIFTS', 'STICKERS'];
    const isPet = !NON_PET_TYPES.includes((pet.category || '').toUpperCase());
    let rarityBg = '#FF6666';
    if (valueType === 'n') rarityBg = '#2ecc71';
    if (valueType === 'm') rarityBg = '#9b59b6';

    return (
      <View
        key={`${pet.id || pet.name || index}-${index}`}
        style={{
          width: 42,
          height: 42,
          marginRight: 6,
          borderRadius: 10,
          overflow: 'hidden',
          backgroundColor: c.bg,
        }}
      >
        <Image resizeMethod="resize"
          source={{ uri: resolvePetImageUrl(pet) }}
          style={{ width: '100%', height: '100%' }}
        />
        {isPet && (
          <View
            style={{
              position: 'absolute',
              right: 2,
              bottom: 2,
              flexDirection: 'row',
              alignItems: 'center',
            }}
          >
            {/* Rarity badge */}
            <View
              style={{
                paddingHorizontal: 3,
                paddingVertical: 1,
                borderRadius: 999,
                backgroundColor: rarityBg,
                marginLeft: 2,
              }}
            >
              <Text
                style={{
                  fontSize: 8,
                  fontWeight: '700',
                  color: '#fff',
                }}
              >
                {valueType.toUpperCase()}
              </Text>
            </View>

            {/* Fly badge */}
            {pet.isFly && (
              <View
                style={{
                  paddingHorizontal: 3,
                  paddingVertical: 1,
                  borderRadius: 999,
                  backgroundColor: '#3498db',
                  marginLeft: 2,
                }}
              >
                <Text
                  style={{ fontSize: 8, fontWeight: '700', color: '#fff' }}
                >
                  F
                </Text>
              </View>
            )}

            {/* Ride badge */}
            {pet.isRide && (
              <View
                style={{
                  paddingHorizontal: 3,
                  paddingVertical: 1,
                  borderRadius: 999,
                  backgroundColor: '#e74c3c',
                  marginLeft: 2,
                }}
              >
                <Text
                  style={{ fontSize: 8, fontWeight: '700', color: '#fff' }}
                >
                  R
                </Text>
              </View>
            )}
          </View>
        )}
      </View>
    );
  }, [isDarkMode]);

  // ✅ Parse values data for image lookup
  const parsedValuesData = useMemo(() => {
    try {
      const rawData = localState.data;
      if (!rawData) return [];

      const parsed = typeof rawData === 'string' ? JSON.parse(rawData) : rawData;
      return typeof parsed === 'object' && parsed !== null ? Object.values(parsed) : [];
    } catch (error) {
      console.error("❌ Error parsing data:", error);
      return [];
    }
  }, [localState.data]);

  // ── Resolve pet image URL (handles relative paths) ──
  const resolvePetImageUrl = useCallback((pet) => {
    const raw = pet?.imageUrl || pet?.image;
    if (!raw) {
      // Try finding image from values data by name
      if (pet?.name && parsedValuesData.length > 0) {
        const found = parsedValuesData.find(
          (i) => (i?.name || '').toLowerCase() === pet.name.toLowerCase()
        );
        if (found?.image) {
          const base = (localState.imgurl || '').replace(/"/g, '').replace(/\/$/, '');
          const path = found.image.startsWith('/') ? found.image : `/${found.image}`;
          return `${base}${path}`;
        }
      }
      return 'https://bloxfruitscalc.com/wp-content/uploads/2025/display-pic.png';
    }
    if (raw.startsWith('http')) return raw;
    const base = (localState.imgurl || '').replace(/"/g, '').replace(/\/$/, '');
    const path = raw.startsWith('/') ? raw : `/${raw}`;
    return `${base}${path}`;
  }, [localState.imgurl, parsedValuesData]);

  // ── Real-time pet value lookup from RTDB data ──
  const lookupPetValue = useCallback((pet) => {
    if (!pet?.name || parsedValuesData.length === 0) return Number(pet?.value) || 0;
    const petName = (pet.name || '').toLowerCase().trim();
    const item = parsedValuesData.find(d => (d?.name || '').toLowerCase().trim() === petName);
    if (!item) return Number(pet?.value) || 0;

    const simpleCategories = ['eggs', 'vehicles', 'pet wear', 'other', 'toys', 'food', 'strollers', 'gifts'];
    if (simpleCategories.includes(item.type?.toLowerCase())) {
      return Number(item.type?.toLowerCase() === 'eggs' ? item.rvalue : item.value) || 0;
    }

    const vType = pet.valueType || 'd';
    const valueKey = vType === 'n' ? 'nvalue' : vType === 'm' ? 'mvalue' : 'rvalue';
    const isFly = pet.isFly || false;
    const isRide = pet.isRide || false;
    const suffix = isFly && isRide ? ' - fly&ride' :
      isFly ? ' - fly' : isRide ? ' - ride' : ' - nopotion';

    return Number(item[valueKey + suffix]) || Number(item.rvalue) || 0;
  }, [parsedValuesData]);

  // ✅ Render trade item
  const renderTradeItem = useCallback((trade) => {
    const { deal, tradeRatio } = getTradeDeal(trade.hasTotal, trade.wantsTotal);
    const tradePercentage = Math.abs(((tradeRatio - 1) * 100).toFixed(0));
    const isProfit = tradeRatio > 1;
    const neutral = tradeRatio === 1;
    const formattedTime = trade.timestamp ? dayjs(trade.timestamp.toDate()).fromNow() : t('profile.time_unknown');

    const groupedHasItems = groupTradeItems(trade.hasItems || []);
    const groupedWantsItems = groupTradeItems(trade.wantsItems || []);

    // Helper to get adoptme image URL (matching Trades.jsx getImageUrl)
    // Helper to get adoptme image URL (matching Trades.jsx getImageUrl)
    const getTradeItemImageUrl = (item) => {
      if (!item || !item.name) return '';

      const baseImgUrl = localState.imgurl;
      if (!baseImgUrl) return '';

      // Try to find item in parsedValuesData to get image path
      if (parsedValuesData.length > 0) {
        const foundItem = parsedValuesData.find(
          (i) => (i?.name || i?.Name || '').toLowerCase() === item.name.toLowerCase()
        );
        if (foundItem?.image) {
          const path = foundItem.image.startsWith('/') ? foundItem.image : `/${foundItem.image}`;
          return `${baseImgUrl.replace(/"/g, '').replace(/\/$/, '')}${path}`;
        }
      }

      // Fallback: try item.image if available
      if (item.image) {
        const path = item.image.startsWith('/') ? item.image : `/${item.image}`;
        return `${baseImgUrl.replace(/"/g, '').replace(/\/$/, '')}${path}`;
      }

      return '';
    };

    return (
      <View
        key={trade.id}
        style={{
          backgroundColor: c.bg,
          borderRadius: 12,
          padding: 10,
          marginBottom: 10,
          borderWidth: 1,
          borderColor: c.border,
        }}
      >
        {/* Trade Header */}
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <View style={{ flex: 1 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 4 }}>
              {trade.isFeatured && (
                <View style={{
                  backgroundColor: config.colors.hasBlockGreen,
                  paddingVertical: 1,
                  paddingHorizontal: 6,
                  borderRadius: 6,
                  marginRight: 5,
                  flexShrink: 0,
                  flexGrow: 0,
                }}>
                  <Text style={{ color: 'white', fontWeight: '600', fontSize: 8, textAlign: 'center' }}>{t('trade.featured_badge')}</Text>
                </View>
              )}
              <Text style={{ fontSize: 10, color: c.textSecondary }}>
                {formattedTime}
              </Text>
            </View>
            {/* Status and Mode Badges - Side by side like Trades.jsx */}
            <View style={{
              flexDirection: 'row',
              alignItems: 'center',
              marginTop: 4,
              alignSelf: 'flex-start',
              flexShrink: 1,
              flexGrow: 0,
              flexWrap: 'nowrap',
              width: undefined,
            }}>
              {/* Status Badge (Win/Lose/Fair) - Only show if status field exists */}
              {trade.status && (
                <View style={{
                  backgroundColor: trade.status === 'w' ? '#10B981' : // Green for win
                    trade.status === 'f' ? config.colors.secondary : // Blue for fair
                      config.colors.primary, // Pink/red for lose
                  paddingVertical: 1,
                  paddingHorizontal: 6,
                  borderRadius: 6,
                  marginRight: 5,
                  flexShrink: 0,
                  flexGrow: 0,
                }}>
                  <Text style={{ color: 'white', fontWeight: '600', fontSize: 8, textAlign: 'center' }}>
                    {trade.status === 'w' ? t('home.win') : trade.status === 'f' ? t('home.fair') : t('home.lose')}
                  </Text>
                </View>
              )}
              {trade.isSharkMode !== undefined && (
                <View style={{
                  backgroundColor: trade.isSharkMode === true ? config.colors.secondary : config.colors.hasBlockGreen,
                  paddingVertical: 1,
                  paddingHorizontal: 6,
                  borderRadius: 6,
                  flexShrink: 0,
                  flexGrow: 0,
                }}>
                  <Text style={{ color: 'white', fontWeight: '600', fontSize: 8, textAlign: 'center' }}>
                    {trade.isSharkMode === true ? t('home.shark') : t('home.frost')}
                  </Text>
                </View>
              )}
            </View>
            {(groupedHasItems.length > 0 && groupedWantsItems.length > 0) && (
              <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 4 }}>
                <View style={{
                  backgroundColor: deal.color,
                  paddingHorizontal: 4,
                  paddingVertical: 2,
                  borderRadius: 6,
                  marginRight: 8,
                }}>
                  <Text style={{ color: '#fff', fontSize: 8, fontWeight: '600' }}>
                    {t(deal.label) || deal.label}
                  </Text>
                </View>
                <Text style={{
                  fontSize: 11,
                  color: !isProfit ? config.colors.hasBlockGreen : config.colors.wantBlockRed,
                  fontWeight: '600'
                }}>
                  {tradePercentage}% {!neutral && (
                    <Icon
                      name={isProfit ? 'arrow-down-outline' : 'arrow-up-outline'}
                      size={10}
                      color={isProfit ? config.colors.wantBlockRed : config.colors.hasBlockGreen}
                    />
                  )}
                </Text>
              </View>
            )}
          </View>
        </View>

        {/* Trade Items - Matching Trades.jsx structure */}
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginVertical: 10 }}>
          {/* Has Items Grid */}
          {trade.hasItems && trade.hasItems.length > 0 ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', width: '48%' }}>
              {Array.from({
                length: Math.max(4, Math.ceil(trade.hasItems.length / 4) * 4)
              }).map((_, idx) => {
                const tradeItem = trade.hasItems[idx];
                return (
                  <View key={idx} style={{ width: '22%', height: 40, margin: 1, alignItems: 'center', justifyContent: 'center', position: 'relative', marginBottom: 10 }}>
                    {tradeItem ? (
                      <>
                        <Image resizeMethod="resize"
                          source={{ uri: getTradeItemImageUrl(tradeItem) || 'https://bloxfruitscalc.com/wp-content/uploads/2025/display-pic.png' }}
                          style={{ width: 30, height: 30, borderRadius: 6 }}
                          resizeMode="contain"
                          defaultSource={{ uri: 'https://bloxfruitscalc.com/wp-content/uploads/2025/display-pic.png' }}
                        />
                        <View style={{ position: 'absolute', bottom: -5, right: 0, flexDirection: 'row', gap: 1, padding: 1, alignItems: 'center', justifyContent: 'center' }}>
                          {tradeItem.isFly && (
                            <Text style={{ color: 'white', backgroundColor: '#3498db', borderRadius: 10, width: 10, height: 10, fontSize: 6, textAlign: 'center', lineHeight: 10, fontWeight: '600', overflow: 'hidden', padding: 0, margin: 0 }}>F</Text>
                          )}
                          {tradeItem.isRide && (
                            <Text style={{ color: 'white', backgroundColor: '#e74c3c', borderRadius: 10, width: 10, height: 10, fontSize: 6, textAlign: 'center', lineHeight: 10, fontWeight: '600', overflow: 'hidden', padding: 0, margin: 0 }}>R</Text>
                          )}
                          {tradeItem.valueType && tradeItem.valueType !== 'd' && (
                            <Text style={{
                              color: 'white',
                              backgroundColor: tradeItem.valueType === 'm' ? '#9b59b6' : '#2ecc71',
                              borderRadius: 10,
                              width: 10,
                              height: 10,
                              fontSize: 6,
                              textAlign: 'center',
                              lineHeight: 10,
                              fontWeight: '600',
                              overflow: 'hidden',
                              padding: 0,
                              margin: 0
                            }}>{tradeItem.valueType.toUpperCase()}</Text>
                          )}
                        </View>
                      </>
                    ) : null}
                  </View>
                );
              })}
            </View>
          ) : (
            <View style={{ width: '48%', alignItems: 'center', justifyContent: 'center' }}>
              <View style={{
                backgroundColor: 'black',
                paddingVertical: 1,
                paddingHorizontal: 6,
                borderRadius: 6,
                flexShrink: 0,
                flexGrow: 0,
              }}>
                <Text style={{ color: 'white', fontWeight: '600', fontSize: 8, textAlign: 'center' }}>{t('trade.give_offer')}</Text>
              </View>
            </View>
          )}

          {/* Transfer Icon */}
          <View style={{ justifyContent: 'center', alignItems: 'center' }}>
            <Image resizeMethod="resize" source={require('../../../assets/left-right.png')} style={{ width: 20, height: 20, borderRadius: 5 }} />
          </View>

          {/* Wants Items Grid */}
          {trade.wantsItems && trade.wantsItems.length > 0 ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', width: '48%' }}>
              {Array.from({
                length: Math.max(4, Math.ceil(trade.wantsItems.length / 4) * 4)
              }).map((_, idx) => {
                const tradeItem = trade.wantsItems[idx];
                return (
                  <View key={idx} style={{ width: '22%', height: 40, margin: 1, alignItems: 'center', justifyContent: 'center', position: 'relative', marginBottom: 10 }}>
                    {tradeItem ? (
                      <>
                        <Image resizeMethod="resize"
                          source={{ uri: getTradeItemImageUrl(tradeItem) || 'https://bloxfruitscalc.com/wp-content/uploads/2025/display-pic.png' }}
                          style={{ width: 30, height: 30, borderRadius: 6 }}
                          resizeMode="contain"
                          defaultSource={{ uri: 'https://bloxfruitscalc.com/wp-content/uploads/2025/display-pic.png' }}
                        />
                        <View style={{ position: 'absolute', bottom: -5, right: 0, flexDirection: 'row', gap: 1, padding: 1, alignItems: 'center', justifyContent: 'center' }}>
                          {tradeItem.isFly && (
                            <Text style={{ color: 'white', backgroundColor: '#3498db', borderRadius: 10, width: 10, height: 10, fontSize: 6, textAlign: 'center', lineHeight: 10, fontWeight: '600', overflow: 'hidden', padding: 0, margin: 0 }}>F</Text>
                          )}
                          {tradeItem.isRide && (
                            <Text style={{ color: 'white', backgroundColor: '#e74c3c', borderRadius: 10, width: 10, height: 10, fontSize: 6, textAlign: 'center', lineHeight: 10, fontWeight: '600', overflow: 'hidden', padding: 0, margin: 0 }}>R</Text>
                          )}
                          {tradeItem.valueType && tradeItem.valueType !== 'd' && (
                            <Text style={{
                              color: 'white',
                              backgroundColor: tradeItem.valueType === 'm' ? '#9b59b6' : '#2ecc71',
                              borderRadius: 10,
                              width: 10,
                              height: 10,
                              fontSize: 6,
                              textAlign: 'center',
                              lineHeight: 10,
                              fontWeight: '600',
                              overflow: 'hidden',
                              padding: 0,
                              margin: 0
                            }}>{tradeItem.valueType.toUpperCase()}</Text>
                          )}
                        </View>
                      </>
                    ) : null}
                  </View>
                );
              })}
            </View>
          ) : (
            <View style={{ width: '48%', alignItems: 'center', justifyContent: 'center' }}>
              <View style={{
                backgroundColor: 'black',
                paddingVertical: 1,
                paddingHorizontal: 6,
                borderRadius: 6,
                flexShrink: 0,
                flexGrow: 0,
              }}>
                <Text style={{ color: 'white', fontWeight: '600', fontSize: 8, textAlign: 'center' }}>{t('trade.give_offer')}</Text>
              </View>
            </View>
          )}
        </View>

        {/* Trade Totals - Matching Trades.jsx structure */}
        <View style={{ flexDirection: 'row', justifyContent: 'center', width: '100%', marginTop: 10 }}>
          {trade.hasItems && trade.hasItems.length > 0 && (
            <Text style={{
              fontSize: 8,
              fontWeight: 'bold',
              color: 'white',
              textAlign: 'center',
              alignSelf: 'center',
              marginHorizontal: 'auto',
              paddingHorizontal: 4,
              paddingVertical: 2,
              borderRadius: 6,
              backgroundColor: config.colors.hasBlockGreen
            }}>
              {t('profile.trade_me_total', { value: formatTradeValue(typeof trade.hasTotal === 'number' ? trade.hasTotal : trade.hasTotal?.value || 0) })}
            </Text>
          )}
          <View style={{ justifyContent: 'center', alignItems: 'center', marginHorizontal: 8 }}>
            {(trade.hasItems && trade.hasItems.length > 0 && trade.wantsItems && trade.wantsItems.length > 0) && (
              <>
                {(() => {
                  const hasValue = typeof trade.hasTotal === 'number' ? trade.hasTotal : trade.hasTotal?.value || 0;
                  const wantsValue = typeof trade.wantsTotal === 'number' ? trade.wantsTotal : trade.wantsTotal?.value || 0;
                  if (hasValue > wantsValue) {
                    return (
                      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                        <Icon name="arrow-up-outline" size={12} color="green" />
                        <Text style={{ fontSize: 8, fontWeight: 'bold', color: 'green', textAlign: 'center', alignSelf: 'center', marginHorizontal: 'auto', paddingHorizontal: 4, paddingVertical: 2, borderRadius: 6 }}>
                          {formatTradeValue(hasValue - wantsValue)}
                        </Text>
                      </View>
                    );
                  } else if (hasValue < wantsValue) {
                    return (
                      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                        <Icon name="arrow-down-outline" size={12} color={config.colors.hasBlockGreen} />
                        <Text style={{ fontSize: 8, fontWeight: 'bold', color: config.colors.hasBlockGreen, textAlign: 'center', alignSelf: 'center', marginHorizontal: 'auto', paddingHorizontal: 4, paddingVertical: 2, borderRadius: 6 }}>
                          {formatTradeValue(wantsValue - hasValue)}
                        </Text>
                      </View>
                    );
                  } else {
                    return <Text style={{ fontSize: 8, fontWeight: 'bold', color: config.colors.primary, textAlign: 'center' }}>-</Text>;
                  }
                })()}
              </>
            )}
          </View>
          {trade.wantsItems && trade.wantsItems.length > 0 && (
            <Text style={{
              fontSize: 8,
              fontWeight: 'bold',
              color: 'white',
              textAlign: 'center',
              alignSelf: 'center',
              marginHorizontal: 'auto',
              paddingHorizontal: 4,
              paddingVertical: 2,
              borderRadius: 6,
              backgroundColor: config.colors.wantBlockRed
            }}>
              {t('profile.trade_you_total', { value: formatTradeValue(typeof trade.wantsTotal === 'number' ? trade.wantsTotal : trade.wantsTotal?.value || 0) })}
            </Text>
          )}
        </View>

        {/* Description */}
        {trade.description && (
          <Text style={{
            fontSize: 10,
            color: c.textSecondary,
            marginTop: 6,
            paddingTop: 6,
            borderTopWidth: 1,
            borderTopColor: c.border,
          }}>
            {trade.description}
          </Text>
        )}
      </View>
    );
  }, [isDarkMode, t, localState.imgurl, parsedValuesData]);

  // ✅ Render Post Item
  const renderPostItem = useCallback((post) => {
    const timeLabel = post.createdAt ? dayjs(post.createdAt.toDate ? post.createdAt.toDate() : post.createdAt).fromNow() : t('settings.time.just_now');
    const images = Array.isArray(post.imageUrl) ? post.imageUrl : (post.imageUrl ? [post.imageUrl] : []);
    const likeCount = post.likes ? Object.keys(post.likes).length : 0;
    const tags = Array.isArray(post.selectedTags) ? post.selectedTags : [];

    const getTagColor = (tag) => {
      switch ((tag || '').toLowerCase()) {
        case 'scam alert': return '#FF3B30';
        case 'looking for trade': return '#34C759';
        case 'discussion': return '#5AC8FA';
        case 'real or fake': return '#AF52DE';
        case 'need help': return '#FF9500';
        case 'misc': case 'misc.': return '#8E8E93';
        default: return config.colors.primary;
      }
    };

    return (
      <TouchableOpacity
        key={post.id}
        activeOpacity={0.8}
        onPress={() => setSelectedPost(post)}
        style={{
          backgroundColor: c.bg,
          borderRadius: 12,
          marginBottom: 8,
          borderWidth: 1,
          borderColor: isDarkMode ? '#1e293b' : '#e5e7eb',
          overflow: 'hidden',
        }}
      >
        {/* Post Image */}
        {images.length > 0 && (
          <Image resizeMethod="resize"
            source={{ uri: images[0] }}
            style={{ width: '100%', height: 140, borderTopLeftRadius: 12, borderTopRightRadius: 12 }}
            resizeMode="cover"
          />
        )}

        {/* Content */}
        <View style={{ padding: 10 }}>
          {/* Tags row */}
          {tags.length > 0 && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
              {tags.map((tag, idx) => (
                <View key={idx} style={{
                  paddingHorizontal: 7, paddingVertical: 2,
                  borderRadius: 999, backgroundColor: getTagColor(tag),
                }}>
                  <Text style={{ fontSize: 9, color: '#fff', fontWeight: '700' }}>{getPostTagLabel(t, tag)}</Text>
                </View>
              ))}
            </View>
          )}

          {/* Description */}
          {!!post.desc && (
            <Text
              style={{
                fontSize: 12, lineHeight: 17,
                color: c.text,
                marginBottom: 6,
              }}
              numberOfLines={3}
            >
              {post.desc}
            </Text>
          )}

          {/* Footer: time + stats */}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Text style={{ fontSize: 10, color: c.textMuted }}>
              {timeLabel}
            </Text>
            {likeCount > 0 && (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                <Icon name="heart" size={10} color="#EF4444" />
                <Text style={{ fontSize: 10, fontWeight: '600', color: c.textSecondary }}>
                  {likeCount}
                </Text>
              </View>
            )}
            {post.commentCount > 0 && (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                <Icon name="chatbubble-outline" size={10} color={c.textMuted} />
                <Text style={{ fontSize: 10, fontWeight: '600', color: c.textSecondary }}>
                  {post.commentCount}
                </Text>
              </View>
            )}
          </View>
        </View>
      </TouchableOpacity>
    );
  }, [isDarkMode, t]);

  // ─────────────────────────────────────────────
  // Post Viewer Modal
  const screenWidth = Dimensions.get('window').width;

  const getTagColor = useCallback((tag) => {
    switch ((tag || '').toLowerCase()) {
      case 'scam alert': return '#FF3B30';
      case 'looking for trade': return '#34C759';
      case 'discussion': return '#5AC8FA';
      case 'real or fake': return '#AF52DE';
      case 'need help': return '#FF9500';
      case 'misc': case 'misc.': return '#8E8E93';
      default: return config.colors.primary;
    }
  }, []);

  const renderPostViewerModal = useMemo(() => {
    if (!selectedPost) return null;

    const post = selectedPost;
    const timeLabel = post.createdAt
      ? dayjs(post.createdAt.toDate ? post.createdAt.toDate() : post.createdAt).fromNow()
      : t('settings.time.just_now');
    const images = Array.isArray(post.imageUrl) ? post.imageUrl : (post.imageUrl ? [post.imageUrl] : []);
    const likeCount = post.likes ? Object.keys(post.likes).length : 0;
    const tags = Array.isArray(post.selectedTags) ? post.selectedTags : [];

    return (
      <Modal
        animationType="slide"
        transparent={true}
        visible={!!selectedPost}
        onRequestClose={() => setSelectedPost(null)}
      >
        <Pressable
          style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' }}
          onPress={() => setSelectedPost(null)}
        >
          <Pressable
            onPress={() => { }}
            style={{
              backgroundColor: isDarkMode ? '#111827' : '#ffffff',
              borderTopLeftRadius: 20,
              borderTopRightRadius: 20,
              maxHeight: '85%',
              // Was a hardcoded platform guess. An Android 3-button nav
              // bar is 48dp, so 20 left the sheet's last row under it.
              paddingBottom: (Platform.OS === 'ios' ? 34 : 20) + insets.bottom,
            }}
          >
            {/* Header */}
            <View style={{
              flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
              paddingHorizontal: 16, paddingVertical: 14,
              borderBottomWidth: 1, borderBottomColor: c.border,
            }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}>
                <Image resizeMethod="resize"
                  source={{ uri: post.avatar || avatar || 'https://bloxfruitscalc.com/wp-content/uploads/2025/display-pic.png' }}
                  style={{ width: 36, height: 36, borderRadius: 18, marginRight: 10 }}
                />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 14, fontWeight: '600', color: isDarkMode ? '#f3f4f6' : '#111827' }} numberOfLines={1}>
                    {post.displayName || userName || t('profile.anonymous')}
                  </Text>
                  <Text style={{ fontSize: 11, color: c.textSecondary }}>{timeLabel}</Text>
                </View>
              </View>
              <TouchableOpacity onPress={() => setSelectedPost(null)} style={{ padding: 4 }}>
                <Icon name="close" size={24} color={isDarkMode ? '#e5e7eb' : '#374151'} />
              </TouchableOpacity>
            </View>

            {/* Images carousel */}
            {images.length > 0 && (
              <PostImageCarousel images={images} isDarkMode={isDarkMode} screenWidth={screenWidth} />
            )}

            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16 }}>
              {/* Tags */}
              {tags.length > 0 && (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 12, marginBottom: 4 }}>
                  {tags.map((tag, idx) => (
                    <View key={idx} style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, backgroundColor: getTagColor(tag) }}>
                      <Text style={{ fontSize: 11, color: '#fff', fontWeight: '600' }}>{getPostTagLabel(t, tag)}</Text>
                    </View>
                  ))}
                </View>
              )}

              {/* Description */}
              {post.desc ? (
                <Text style={{ fontSize: 14, color: c.text, lineHeight: 20, marginTop: 10, marginBottom: 10 }}>
                  {post.desc}
                </Text>
              ) : null}

              {/* Like count */}
              <View style={{
                flexDirection: 'row', alignItems: 'center', paddingVertical: 10,
                borderTopWidth: 1, borderTopColor: c.border, marginBottom: 10,
              }}>
                <Icon name="heart" size={16} color="#EF4444" />
                <Text style={{ fontSize: 12, fontWeight: '600', color: c.text, marginLeft: 6 }}>
                  {t('profile.likes_count', { count: likeCount })}
                </Text>
                {post.commentCount > 0 && (
                  <>
                    <Text style={{ color: isDarkMode ? '#4b5563' : '#d1d5db', marginHorizontal: 8 }}>•</Text>
                    <Icon name="chatbubble-outline" size={14} color={config.colors.primary} />
                    <Text style={{ fontSize: 12, fontWeight: '600', color: c.text, marginLeft: 4 }}>
                      {t('profile.comments_count', { count: post.commentCount })}
                    </Text>
                  </>
                )}
              </View>
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    );
  }, [selectedPost, isDarkMode, avatar, userName, screenWidth, getTagColor, t]);

  // ── Default gradient — neutral gray so purchased banners pop ──
  const DEFAULT_BANNER = ['#64748b', '#94a3b8', '#cbd5e1'];
  // Override with active cosmetic banner if available
  const activeBannerGradient = activeCosmetics?.profileBanner?.gradient;
  const bannerColor = activeBannerGradient?.[0] || DEFAULT_BANNER[0];
  const bannerColorEnd = activeBannerGradient?.[2] || DEFAULT_BANNER[2];

  // ─────────────────────────────────────────────
  return (
    <>
      {renderPostViewerModal}
      <Modal
        animationType="slide"
        transparent={true}
        visible={isVisible && !selectedPost}
        onRequestClose={toggleModal}
        onDismiss={onDrawerDismiss}
      >
        {/* Overlay */}
        <Pressable style={[styles.overlay, { backgroundColor: 'rgba(0,0,0,0.5)' }]} onPress={toggleModal} />

        {/* Drawer Content */}
        <View style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}>
          <SwipeableBottomDrawer onClose={toggleModal} showPill={false} style={[styles.drawer, { padding: 0, paddingBottom: 0, backgroundColor: 'rgba(0,0,0,0.5)', shadowOpacity: 0, elevation: 0 }]}>

            <ScrollView
              showsVerticalScrollIndicator={false}
              style={{ maxHeight: loadDetails ? Dimensions.get('window').height * 0.85 : 500, backgroundColor: 'rgba(0,0,0,0.5)' }}
            >
              {/* ═══ GRADIENT BANNER ═══ */}
              <View style={{
                height: 90,
                backgroundColor: bannerColor,
                overflow: 'hidden',
                position: 'relative',
              }}>
                {/* Drag Handle — overlaid on banner */}
                <View style={{ alignItems: 'center', position: 'absolute', top: 0, left: 0, right: 0, zIndex: 10 }}>
                  <View style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.4)', marginTop: 8 }} />
                </View>
                {/* Decorative gradient circles */}
                <View style={{
                  position: 'absolute', top: -20, right: -20,
                  width: 80, height: 80, borderRadius: 40,
                  backgroundColor: bannerColorEnd, opacity: 0.3,
                }} />
                <View style={{
                  position: 'absolute', bottom: -15, left: 30,
                  width: 50, height: 50, borderRadius: 25,
                  backgroundColor: '#ffffff', opacity: 0.1,
                }} />
                <View style={{
                  position: 'absolute', top: 10, left: -10,
                  width: 60, height: 60, borderRadius: 30,
                  backgroundColor: bannerColorEnd, opacity: 0.2,
                }} />

                {/* PRO badge on banner */}
                {mergedUser?.isPro && (
                  <View style={{
                    position: 'absolute', top: 12, right: 14,
                    flexDirection: 'row', alignItems: 'center', gap: 4,
                    backgroundColor: 'rgba(255,255,255,0.2)',
                    paddingHorizontal: 10, paddingVertical: 4,
                    borderRadius: 999,
                  }}>
                    <Image resizeMethod="resize" source={require('../../../assets/pro.png')} style={{ width: 11, height: 11 }} />
                    <Text style={{ color: '#fff', fontSize: 9, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 1 }}>Pro</Text>
                  </View>
                )}

                {/* Ban/Block icon on banner; on your own profile a "public view" chip instead */}
                {isOwnProfile ? (
                  <View style={{
                    position: 'absolute', top: 12, left: 14,
                    flexDirection: 'row', alignItems: 'center', gap: 4,
                    backgroundColor: 'rgba(255,255,255,0.2)',
                    paddingHorizontal: 10, paddingVertical: 4,
                    borderRadius: 999,
                  }}>
                    <Icon name="eye-outline" size={12} color="#fff" />
                    <Text style={{ color: '#fff', fontSize: 9, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 1 }}>
                      {t('profile.public_view')}
                    </Text>
                  </View>
                ) : (
                  <TouchableOpacity
                    onPress={handleBanToggle}
                    style={{
                      position: 'absolute', top: 12, left: 14,
                      padding: 6, borderRadius: 999,
                      backgroundColor: 'rgba(255,255,255,0.15)',
                    }}
                  >
                    <Icon
                      name={isBlock ? 'shield-checkmark-outline' : 'ban-outline'}
                      size={16}
                      color="#fff"
                    />
                  </TouchableOpacity>
                )}
              </View>

              {/* ═══ CONTENT AREA (white/dark bg below banner) ═══ */}
              <View style={{ backgroundColor: c.bg, paddingBottom: 12 }}>

                {/* ═══ CENTERED AVATAR (overlapping banner) ═══ */}
                <View style={{ alignItems: 'center', marginTop: -36, zIndex: 10 }}>
                  <FramedAvatar
                    avatarUri={mergedUser?.avatar || avatar || 'https://bloxfruitscalc.com/wp-content/uploads/2025/display-pic.png'}
                    frame={activeCosmetics?.profileFrame}
                    isDarkMode={isDarkMode}
                    avatarSize={72}
                  />
                </View>

                {/* ═══ NAME + BADGES (centered) ═══ */}
                <View style={{ alignItems: 'center', marginTop: 8, paddingHorizontal: 12 }}>
                  {/* Name row */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
                    <Text
                      style={{
                        fontSize: 20, fontWeight: '800',
                        color: c.text,
                      }}
                      numberOfLines={1}
                    >
                      {userName}
                    </Text>
                    {/* Country flag: admin viewers only (Code/Helper/countryFlag.js) */}
                    {canSeeCountryFlags(isAdmin) && mergedUser?.flage ? (
                      <Text style={{ fontSize: 18 }}>{mergedUser.flage}</Text>
                    ) : null}
                    <TouchableOpacity onPress={() => copyToClipboard(userName)} style={{ padding: 2 }}>
                      <Icon name="copy-outline" size={14} color={c.textMuted} />
                    </TouchableOpacity>
                  </View>

                  {/* Badge pills: every badge with its label (Code/Helper/UserBadgeRail.jsx) */}
                  <UserBadgeRail user={mergedUser} variant="full" isDarkMode={isDarkMode} style={{ marginTop: 5 }}>
                    {mergedUser?.robloxUsername && !mergedUser?.robloxUsernameVerified && (
                      <View style={{
                        flexDirection: 'row', alignItems: 'center', gap: 4,
                        backgroundColor: isDarkMode ? 'rgba(251,191,36,0.15)' : 'rgba(217,119,6,0.1)',
                        borderWidth: 1, borderColor: isDarkMode ? 'rgba(251,191,36,0.3)' : 'rgba(217,119,6,0.25)',
                        paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999,
                      }}>
                        <Icon name="alert-circle-outline" size={10} color={isDarkMode ? '#fbbf24' : '#d97706'} />
                        <Text style={{ fontSize: 9, fontWeight: '700', color: isDarkMode ? '#fbbf24' : '#d97706' }}>{t('profile.unverified')}</Text>
                      </View>
                    )}
                  </UserBadgeRail>

                  {/* Roblox username subtitle */}
                  {mergedUser?.robloxUsername && (
                    <TouchableOpacity
                      onPress={handleOpenRobloxProfile}
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 }}
                      activeOpacity={0.7}
                    >
                      <Icon name="game-controller" size={12} color={c.textMuted} />
                      <Text style={{ fontSize: 12, color: c.textSecondary, fontWeight: '600' }}>
                        {mergedUser.robloxUsername}
                      </Text>
                    </TouchableOpacity>
                  )}

                  {/* User ID (copyable) */}
                  {selectedUserId && (
                    <TouchableOpacity
                      onPress={() => copyToClipboard(selectedUserId)}
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 }}
                      activeOpacity={0.7}
                    >
                      <Icon name="finger-print-outline" size={12} color={c.textMuted} />
                      <Text style={{ fontSize: 11, color: c.textMuted, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' }}>
                        {selectedUserId}
                      </Text>
                      <Icon name="copy-outline" size={11} color={c.textMuted} />
                    </TouchableOpacity>
                  )}
                </View>

                {/* ═══ STATS STRIP ═══ */}
                {loadDetails && !loadingRating && (
                  <View style={{
                    flexDirection: 'row', alignItems: 'center',
                    marginTop: 14, marginHorizontal: 12,
                    paddingVertical: 10,
                    borderTopWidth: 1, borderBottomWidth: 1,
                    borderColor: isDarkMode ? '#1e293b' : '#f1f5f9',
                  }}>
                    {/* Rating */}
                    {ratingSummary && (
                      <View style={{ flex: 1, alignItems: 'center' }}>
                        <Text style={{ fontSize: 9, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.8, color: c.textMuted }}>{t('profile.rating')}</Text>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 3 }}>
                          <Text style={{ fontSize: 12, color: '#fbbf24' }}>★</Text>
                          <Text style={{ fontSize: 13, fontWeight: '800', color: c.text }}>
                            {ratingSummary.value.toFixed(1)}
                          </Text>
                          <Text style={{ fontSize: 10, fontWeight: '600', color: c.textMuted }}>({ratingSummary.count})</Text>
                        </View>
                      </View>
                    )}
                    {/* Followers */}
                    <View style={{
                      flex: 1, alignItems: 'center',
                      borderLeftWidth: ratingSummary ? 1 : 0,
                      borderColor: c.border,
                    }}>
                      <Text style={{ fontSize: 9, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.8, color: c.textMuted }}>{t('profile.followers')}</Text>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 3 }}>
                        <Icon name="people" size={12} color="#8b5cf6" />
                        <Text style={{ fontSize: 13, fontWeight: '800', color: c.text }}>
                          {followersCount || 0}
                        </Text>
                      </View>
                    </View>
                    {/* XP */}
                    {userPoints !== null && userPoints > 0 && (
                      <View style={{
                        flex: 1, alignItems: 'center',
                        borderLeftWidth: 1, borderColor: c.border,
                      }}>
                        <Text style={{ fontSize: 9, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.8, color: c.textMuted }}>{t('profile.xp')}</Text>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 3 }}>
                          <Text style={{ fontSize: 12 }}>⚡</Text>
                          <Text style={{ fontSize: 13, fontWeight: '800', color: c.text }}>
                            {Number(userPoints).toLocaleString()}
                          </Text>
                        </View>
                      </View>
                    )}
                  </View>
                )}

                {/* ═══ JOINED DATE (under stats) ═══ */}
                {loadDetails && !loadingRating && createdAtText && (
                  <View style={{ alignItems: 'center', marginTop: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                      <Icon name="calendar-outline" size={11} color={c.textMuted} />
                      <Text style={{ fontSize: 10, color: c.textMuted, fontWeight: '500' }}>
                        {t('settings.joined', { time: createdAtText })}
                      </Text>
                    </View>
                  </View>
                )}

                {/* Android / iOS: admins only */}
                {isAdmin && (platformOS === 'android' || platformOS === 'ios') && (
                  <View style={{ alignItems: 'center', marginTop: 4 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                      <Icon name={platformOS === 'ios' ? 'logo-apple' : 'logo-android'} size={11} color={platformOS === 'ios' ? '#007AFF' : '#34C759'} />
                      <Text style={{ fontSize: 10, color: c.textMuted, fontWeight: '500' }}>
                        {platformOS === 'ios' ? 'iOS' : 'Android'}
                      </Text>
                    </View>
                  </View>
                )}

                {/* ═══ BIRTHDAY: "🎂 12 Oct", only if they show it (Code/Birthdays) ═══ */}
                {loadDetails && !loadingRating && selectedUserId && (
                  <BirthdayProfileLine uid={selectedUserId} color={c.textMuted} />
                )}

                {/* ═══ PET CARDS: showcased cards + collector score (Code/PetCards/ProfileShowcase.jsx) ═══ */}
                {loadDetails && !loadingRating && (
                  <ProfileShowcase cards={mergedUser?.cardShowcase} score={mergedUser?.cardScore} isDarkMode={isDarkMode} />
                )}

                {/* ═══ AGE — admin/mod only ═══ */}
                {loadDetails && (isAdmin || !!user?.isModerator) && mergedUser?.dateOfBirth && (() => {
                  const dob = new Date(mergedUser.dateOfBirth);
                  const age = Math.floor((Date.now() - dob.getTime()) / (1000 * 60 * 60 * 24 * 365.25));
                  return (
                    <View style={{ alignItems: 'center', marginTop: 4 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#FF950015', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 }}>
                        <Icon name="shield-checkmark-outline" size={11} color="#FF9500" />
                        <Text style={{ fontSize: 10, color: '#FF9500', fontWeight: '600' }}>
                          Age: {age} ({mergedUser.dateOfBirth})
                        </Text>
                      </View>
                    </View>
                  );
                })()}

                {/* Loading indicator for details */}
                {loadDetails && loadingRating && (
                  <View style={{ alignItems: 'center', paddingVertical: 20 }}>
                    <ActivityIndicator size="small" color={config.colors.primary} />
                  </View>
                )}


                {/* 📝 Bio Section */}
                {loadDetails && (
                  <View style={{
                    borderRadius: 14, padding: 12, marginHorizontal: 12,
                    backgroundColor: c.bgAlt,
                    marginTop: 8,
                  }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                      <View style={{
                        width: 24, height: 24, borderRadius: 8,
                        backgroundColor: isDarkMode ? 'rgba(96,165,250,0.15)' : 'rgba(96,165,250,0.1)',
                        alignItems: 'center', justifyContent: 'center',
                      }}>
                        <Icon name="person" size={12} color="#60a5fa" />
                      </View>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: c.text }}>
                        {t('profile.bio')}
                      </Text>
                    </View>
                    <Text style={{
                      fontSize: 13, lineHeight: 19,
                      color: c.text,
                    }}>
                      {userBio || t('profile.bio_default')}
                    </Text>
                  </View>
                )}

                {/* 🏅 Badge Showcase */}
                {loadDetails && (
                  <View style={{ marginHorizontal: 12, marginTop: 8 }}>
                    <BadgeShowcase
                      isDarkMode={isDarkMode}
                      t={t}
                      earnedBadges={computeBadges({ createdAt: userCreatedAtMs }, savedBadges)}
                    />
                  </View>
                )}

                {/* ⭐ XP & Level Progress */}
                {loadDetails && (
                  <View style={{ marginHorizontal: 12, marginTop: 8 }}>
                    <XPBar xp={xpData.total} isDarkMode={isDarkMode} />
                  </View>
                )}

                {/* 🐾 Pets & Portfolio */}
                {loadDetails && (
                  <View style={{ marginHorizontal: 12 }}>
                    <CompactPortfolio
                      ownedPets={ownedPets}
                      wishlistPets={wishlistPets}
                      isDarkMode={isDarkMode}
                      t={t}
                      loadingPets={loadingPets}
                      renderPetBubble={renderPetBubble}
                      lookupPetValue={lookupPetValue}
                    />
                  </View>
                )}

                {loadDetails && (
                  <View style={{ marginHorizontal: 12 }}>
                    <ProfileReviewsSection
                      isDarkMode={isDarkMode}
                      t={t}
                      reviews={reviews}
                      loadingReviews={loadingReviews}
                      hasMoreReviews={hasMoreReviews}
                      handleLoadMoreReviews={handleLoadMoreReviews}
                      renderStars={renderStars}
                      getTimestampMs={getTimestampMs}
                      formatCreatedAt={formatCreatedAt}
                      starFilter={starFilter}
                      setStarFilter={setStarFilter}
                      onReportReview={user?.id ? reportReview : null}
                      viewerId={user?.id || null}
                    />
                  </View>
                )}

                {loadDetails && (
                  <View style={{ marginHorizontal: 12 }}>
                    <ProfileTradesSection
                      isDarkMode={isDarkMode}
                      t={t}
                      trades={trades}
                      loadingTrades={loadingTrades}
                      hasMoreTrades={hasMoreTrades}
                      handleLoadMoreTrades={handleLoadMoreTrades}
                      renderTradeItem={renderTradeItem}
                    />
                  </View>
                )}

                {loadDetails && (
                  <View style={{ marginHorizontal: 12 }}>
                    <ProfilePostsSection
                      isDarkMode={isDarkMode}
                      t={t}
                      posts={posts}
                      loadingPosts={loadingPosts}
                      hasMorePosts={hasMorePosts}
                      handleLoadMorePosts={handleLoadMorePosts}
                      renderPostItem={renderPostItem}
                    />
                  </View>
                )}

                {/* ═══ ACTION BUTTONS (Premium Pill Style) ═══ */}
                <View style={{
                  marginTop: 10, marginBottom: 10,
                  paddingHorizontal: 12,
                  gap: 7,
                }}>
                  {/* Top row: Chat + Follow (or Chat + Roblox if no follow) */}
                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    {/* Chat Action */}
                    {!fromPvtChat && !isOwnProfile && (
                      <TouchableOpacity
                        onPress={handleStartChat}
                        activeOpacity={0.85}
                        style={{
                          flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
                          gap: 7, paddingVertical: 10, borderRadius: 12,
                          backgroundColor: bannerColor,
                          shadowColor: bannerColor, shadowOffset: { width: 0, height: 5 },
                          shadowOpacity: 0.35, shadowRadius: 10, elevation: 6,
                        }}
                      >
                        {/* Inner glow */}
                        <View style={{
                          position: 'absolute', top: 1.5, left: 1.5, right: 1.5, bottom: 1.5,
                          borderRadius: 13, borderWidth: 1,
                          borderColor: 'rgba(255,255,255,0.2)',
                        }} />
                        <Icon name="chatbubble" size={18} color="#fff" />
                        <Text style={{ color: '#fff', fontSize: 13, fontWeight: '700' }}>
                          {t('chat.start_chat')}
                        </Text>
                      </TouchableOpacity>
                    )}

                    {/* Follow/Unfollow Action */}
                    {!fromPvtChat && user?.id !== selectedUserId && (
                      <TouchableOpacity
                        onPress={handleFollowToggle}
                        disabled={followLoading}
                        activeOpacity={0.85}
                        style={{
                          flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
                          gap: 7, paddingVertical: 10, borderRadius: 12,
                          backgroundColor: isFollowing
                            ? (isDarkMode ? '#1e293b' : '#f1f5f9')
                            : (isDarkMode ? '#059669' : '#10b981'),
                          borderWidth: isFollowing ? 1.5 : 0,
                          borderColor: isFollowing
                            ? (c.border)
                            : 'transparent',
                          shadowColor: isFollowing ? (isDarkMode ? '#000' : '#94a3b8') : '#10b981',
                          shadowOffset: { width: 0, height: isFollowing ? 3 : 5 },
                          shadowOpacity: isFollowing ? 0.15 : 0.35,
                          shadowRadius: isFollowing ? 6 : 10,
                          elevation: isFollowing ? 3 : 6,
                        }}
                      >
                        {!isFollowing && (
                          <View style={{
                            position: 'absolute', top: 1.5, left: 1.5, right: 1.5, bottom: 1.5,
                            borderRadius: 13, borderWidth: 1,
                            borderColor: 'rgba(255,255,255,0.2)',
                          }} />
                        )}
                        {followLoading ? (
                          <ActivityIndicator size="small" color={isFollowing ? (c.textSecondary) : '#fff'} />
                        ) : (
                          <>
                            <Icon
                              name={isFollowing ? "person-remove" : "person-add"}
                              size={18}
                              color={isFollowing ? (c.textSecondary) : '#fff'}
                            />
                            <Text style={{
                              fontSize: 13, fontWeight: '700',
                              color: isFollowing ? (c.textSecondary) : '#fff',
                            }}>
                              {isFollowing ? t('social.unfollow') : t('social.follow')}
                            </Text>
                          </>
                        )}
                      </TouchableOpacity>
                    )}
                  </View>

                  {/* Second row: Roblox + View Profile */}
                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    {/* Roblox Profile */}
                    {mergedUser?.robloxUsername && (
                      <TouchableOpacity
                        onPress={handleOpenRobloxProfile}
                        activeOpacity={0.85}
                        style={{
                          flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
                          gap: 7, paddingVertical: 9, borderRadius: 12,
                          backgroundColor: isDarkMode ? '#1e293b' : '#f1f5f9',
                          borderWidth: 1.5,
                          borderColor: c.border,
                          shadowColor: isDarkMode ? '#000' : '#94a3b8',
                          shadowOffset: { width: 0, height: 3 },
                          shadowOpacity: 0.12, shadowRadius: 6, elevation: 3,
                        }}
                      >
                        <Icon name="game-controller" size={16} color={isDarkMode ? '#60a5fa' : '#2563eb'} />
                        <Text style={{
                          fontSize: 12, fontWeight: '700',
                          color: isDarkMode ? '#60a5fa' : '#2563eb',
                        }}>Roblox</Text>
                      </TouchableOpacity>
                    )}

                    {/* View Profile — only on initial view */}
                    {!loadDetails && (
                      <TouchableOpacity
                        onPress={() => setLoadDetails(true)}
                        activeOpacity={0.85}
                        style={{
                          flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
                          gap: 7, paddingVertical: 9, borderRadius: 12,
                          backgroundColor: isDarkMode ? '#1e293b' : '#f1f5f9',
                          borderWidth: 1.5,
                          borderColor: c.border,
                          shadowColor: isDarkMode ? '#000' : '#94a3b8',
                          shadowOffset: { width: 0, height: 3 },
                          shadowOpacity: 0.12, shadowRadius: 6, elevation: 3,
                        }}
                      >
                        <Icon name="person" size={16} color={isDarkMode ? '#e2e8f0' : '#475569'} />
                        <Text style={{
                          fontSize: 12, fontWeight: '700',
                          color: isDarkMode ? '#e2e8f0' : '#475569',
                        }}>{t('profile.view_detail_profile')}</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>

                {/* Users holding only the Staff Access grant are not staff, but
                    still need this panel to reach the Make/Remove Mod and
                    Junior Mod chips. `isStaff` below keeps strike/mute/unban
                    out of their hands. */}
                {!loadDetails && !isOwnProfile && (isAdmin || user?.isModerator || user?.isBabyMod || canManageBabyMod) && (
                  <View>
                    {/* Admin only (040): can this player apply for MOD / JMD, and
                        do they have an application waiting. */}
                    {isAdmin && !!selectedUserId && (
                      <StaffEligibilityCard uid={selectedUserId} isDarkMode={isDarkMode} />
                    )}
                    <TouchableOpacity
                      onPress={toggleModTools}
                      style={{
                        flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
                        paddingVertical: 8, marginTop: 8, gap: 6,
                        backgroundColor: showModTools
                          ? (isDarkMode ? 'rgba(239,68,68,0.15)' : 'rgba(239,68,68,0.08)')
                          : (isDarkMode ? 'rgba(100,116,139,0.15)' : 'rgba(100,116,139,0.08)'),
                        borderRadius: 10,
                      }}
                    >
                      <Icon name={showModTools ? 'shield' : 'shield-outline'} size={16}
                        color={showModTools ? '#EF4444' : (c.textSecondary)} />
                      <Text style={{
                        fontSize: 12, fontWeight: '600',
                        color: showModTools ? '#EF4444' : (c.textSecondary),
                      }}>
                        {showModTools ? 'Hide Mod Tools' : 'Mod Tools'}
                      </Text>
                    </TouchableOpacity>
                    {showModTools && (
                      <ProfileAdminActions
                        isAdmin={isAdmin}
                        isDarkMode={isDarkMode}
                        isBanned={isBanned}
                        mergedUser={mergedUser}
                        handleApplyStrike={handleApplyStrike}
                        handleMuteUser={handleMuteUser}
                        steps={playerSteps}
                        handleWarnUser={handleWarnUser}
                        handleAskBan={handleAskBan}
                        handleUnbanUser={handleUnbanUser}
                        handlePromoteModerator={handlePromoteModerator}
                        handleDemoteModerator={handleDemoteModerator}
                        isBabyMod={!!user?.isBabyMod}
                        isModerator={!!user?.isModerator}
                        isStaff={isAdmin || !!user?.isModerator || !!user?.isBabyMod}
                        canSanction={canSanction}
                        targetIsStaff={targetIsStaff}
                        canManageBabyMod={canManageBabyMod}
                        canManageModerator={canManageModerator}
                        targetIsBabyMod={!!mergedUser?.isBabyMod}
                        handleMakeBabyMod={handleMakeBabyMod}
                        handleRemoveBabyMod={handleRemoveBabyMod}
                        canManageBadges={canManageBadges}
                        badgeAllowed={badgeAllowed}
                        targetSquad={targetSquad}
                        badgeMinSquad={BADGE_MIN_SQUAD}
                        appdatabase={appdatabase}
                        targetUid={selectedUserId}
                        userName={userName}
                        viewerUid={user?.id}
                        onTargetChange={(patch) => setUserData((prev) => ({ ...(prev || {}), ...patch }))}
                        canResetAvatar={canManageBadges}
                        targetHasAvatar={!!mergedUser?.avatar}
                        handleResetAvatar={handleResetAvatar}
                        handleDeleteUserData={handleDeleteUserData}
                        deletingUser={deletingUser}
                        canDeleteUser={canDeleteUser}
                      />
                    )}
                    {showModTools && viewerIsModOrJmd && (
                      <TouchableOpacity
                        onPress={() => setShowConcern(true)}
                        style={{
                          flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
                          paddingVertical: 9, marginTop: 10, gap: 6, borderRadius: 10,
                          backgroundColor: isDarkMode ? 'rgba(124,58,237,0.18)' : 'rgba(124,58,237,0.08)',
                        }}
                      >
                        <Icon name="chatbox-ellipses-outline" size={16} color="#7C3AED" />
                        <Text style={{ fontSize: 12, fontWeight: '700', color: '#7C3AED' }}>
                          {t('mod_rules.concern_btn')}
                        </Text>
                      </TouchableOpacity>
                    )}
                    {viewerIsModOrJmd && (
                      <>
                        <ModRulesSheet
                          visible={showRulesSheet}
                          uid={user?.id}
                          isDarkMode={isDarkMode}
                          onClose={() => setShowRulesSheet(false)}
                          onAccepted={() => { setShowRulesSheet(false); setShowModTools(true); }}
                        />
                        <ModConcernSheet
                          visible={showConcern}
                          viewerUid={user?.id}
                          defaultAbout={selectedUserId}
                          appdatabase={appdatabase}
                          isDarkMode={isDarkMode}
                          onClose={() => setShowConcern(false)}
                          onSent={() => setShowConcern(false)}
                        />
                      </>
                    )}
                  </View>
                )}
              </View>{/* end content area */}
            </ScrollView >
          </SwipeableBottomDrawer >

        </View >
      </Modal >

      {/* Admin Reason Modal - standalone modal shown after profile drawer closes */}
      <Modal visible={showReasonModal} transparent animationType="fade" onRequestClose={closeReasonModal}>
        {/* KAV only on iOS: Android already resizes via adjustResize, and KAV
            behavior="height" on top of it makes the modal flicker when the
            keyboard closes — taps then miss the Confirm button. */}
        <KeyboardAvoidingView behavior="padding" enabled={Platform.OS === 'ios'} style={{ flex: 1 }}>
          <Pressable onPress={closeReasonModal} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', alignItems: 'center', paddingHorizontal: 20 }}>
            <Pressable onPress={(e) => e.stopPropagation()} style={{ width: '100%', backgroundColor: c.bg, borderRadius: 16, padding: 20, borderWidth: 1, borderColor: c.border }}>
              <Text style={{ fontSize: 16, fontWeight: '700', color: c.text, marginBottom: 10 }}>
                {reasonActionType?.type === 'strike' && `Apply Strike ${reasonActionType.value}`}
                {reasonActionType?.type === 'mute' && `Mute User for ${reasonActionType.value}m`}
                {reasonActionType?.type === 'ban' && `Ban User`}
                {reasonActionType?.type === 'warn' && 'Warn the player'}
                {reasonActionType?.type === 'ban_request' && 'Ask an admin for a permanent ban'}
              </Text>
              <Text style={{ fontSize: 12, color: c.textMuted, marginBottom: 15 }}>
                {reasonActionType?.type === 'warn'
                  ? 'The player sees this reason once, the next time they open the app. Say which rule was broken.'
                  : reasonActionType?.type === 'ban_request'
                    ? 'Only for serious cases (scams, threats, hate, unsafe content, ban evasion). Add a reason and at least one screenshot; an admin decides.'
                    : 'A reason is required. It is shown in the Admin Dashboard.'}
              </Text>
              <TextInput
                style={{
                  backgroundColor: c.bgAlt,
                  color: c.text,
                  borderRadius: 10,
                  padding: 12,
                  minHeight: 80,
                  borderWidth: 1,
                  borderColor: c.border,
                  textAlignVertical: 'top'
                }}
                placeholder="e.g. Scammer, inappropriate language, spamming..."
                placeholderTextColor={c.textMuted}
                multiline
                value={adminReason}
                onChangeText={setAdminReason}
                maxLength={300}
                autoFocus
              />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
                {QUICK_REASONS.map((r) => (
                  <TouchableOpacity
                    key={r}
                    onPress={() => setAdminReason(r)}
                    style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14, backgroundColor: adminReason === r ? '#3b82f6' : c.border }}
                  >
                    <Text style={{ fontSize: 11, fontWeight: '600', color: adminReason === r ? '#fff' : c.textMuted }}>{r}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <ModEvidencePicker
                uris={adminEvidence}
                onChange={setAdminEvidence}
                isDark={isDarkMode}
                disabled={adminEvidenceBusy}
              />

              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 20 }}>
                <TouchableOpacity
                  disabled={adminEvidenceBusy}
                  onPress={() => { closeReasonModal(); setAdminEvidence([]); }}
                  style={{ paddingVertical: 10, paddingHorizontal: 16, borderRadius: 8, backgroundColor: isDarkMode ? '#334155' : '#e2e8f0' }}
                >
                  <Text style={{ color: c.text, fontWeight: '600' }}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={confirmAdminAction}
                  disabled={adminEvidenceBusy || !reasonOk(adminReason)
                    || (reasonActionType?.type === 'ban_request' && adminEvidence.length === 0)}
                  style={{
                    paddingVertical: 10, paddingHorizontal: 16, borderRadius: 8,
                    backgroundColor: reasonActionType?.type === 'warn' ? '#0ea5e9' : '#ef4444',
                    opacity: adminEvidenceBusy || !reasonOk(adminReason)
                      || (reasonActionType?.type === 'ban_request' && adminEvidence.length === 0) ? 0.45 : 1,
                  }}
                >
                  {adminEvidenceBusy
                    ? <ActivityIndicator size="small" color="#fff" />
                    : <Text style={{ color: '#fff', fontWeight: '600' }}>Confirm</Text>}
                </TouchableOpacity>
              </View>
            </Pressable>
          </Pressable>
        </KeyboardAvoidingView>
      </Modal>

      {/* Admin Reason Modal */}

    </>
  );
};

export default ProfileBottomDrawer;
