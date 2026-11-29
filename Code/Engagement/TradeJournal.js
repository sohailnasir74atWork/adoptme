/**
 * TradeJournal.js — Pet Portfolio Hub
 *
 * 3-tab hub:
 * 🎒 My Pets — owned pets grid, add new, total value
 * ⭐ Goals  — wishlist with progress bars + goal tracking
 * 📈 Timeline — logged trade history feed + stats dashboard
 *
 * Active/Saved trades were removed from here — the Trades feed
 * now has My Trades / Saved filters for instant access.
 * Timeline is fed by the "Log Trade" flow on the Calculator screen
 * (TradeCompletion.js → RTDB tradeJournal/{uid} + tradeStats/{uid}).
 */

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  View, Text, TouchableOpacity, FlatList, Image,
  StyleSheet, Dimensions, ActivityIndicator, Alert, ScrollView, TextInput,
} from 'react-native';
import { useNavigation, useIsFocused, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  doc, getDoc, setDoc, serverTimestamp as fsServerTimestamp,
} from '@react-native-firebase/firestore';
import { ref, get, set, remove, query as rtdbQuery, orderByChild, limitToLast, endBefore } from '@react-native-firebase/database';
import FontAwesome from 'react-native-vector-icons/FontAwesome6';
import { useTranslation } from 'react-i18next';
import PetModal from '../ChatScreen/PrivateChat/PetsModel';
import { useLocalState } from '../LocalGlobelStats';
import { fetchAnalyticsData, getDemandScore, getHotStatus, getMarket, normalizeName } from '../Helper/analyticsDataHelper';
import { getThemeColors } from '../Helper/themeColors';
import { syncTradeInventory, setDreamKeyLocal } from '../Helper/tradeMatch';
import { maybeAskForReview } from '../AppHelper/reviewPrompt';
import ProfileBottomDrawer from '../ChatScreen/GroupChat/BottomDrawer';
import { useGlobalState } from '../GlobelStats';
import BannerAdComponent from '../Ads/bannerAds';
import { RARITY_COLORS } from '../PetTracker/trackerShared';
import {
  VALUE_SOURCE,
  VALUE_UNIT,
  DEFAULT_VALUE_SOURCE,
  valueOf,
  resolveItemImage,
} from '../Helper/valueSources';
import TradeScannerModal from '../TradeScanner/TradeScannerModal';
import { showSuccessMessage } from '../Helper/MessageHelper';
import { trackGrowthEvent } from '../Helper/growthAnalytics';
import { isMatch } from '../Helper/searchHelper';

const { width: SCREEN_WIDTH } = Dimensions.get('window');
const PET_CARD_SIZE = (SCREEN_WIDTH - 64) / 3;

const RESULT_META = {
  win:  { emoji: '🏆', label: 'trade_journal.results.i_won',  color: '#10B981' },
  fair: { emoji: '🤝', label: 'trade_journal.results.even', color: '#F59E0B' },
  loss: { emoji: '📉', label: 'trade_journal.results.i_lost', color: '#EF4444' },
};

const formatValue = (v) => {
  if (!v || typeof v !== 'number') return '0';
  if (v >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  if (v < 1) return v.toFixed(2);
  return v % 1 === 0 ? v.toString() : v.toFixed(2);
};

const formatPlain = (v) => {
  if (!v || typeof v !== 'number') return '0';
  if (v % 1 === 0) return v.toLocaleString('en-US');
  return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

const TAB_COLORS = {
  pets: '#3B82F6',
  goals: '#F59E0B',
  timeline: '#8B5CF6',
};

const TABS = [
  { key: 'pets', icon: 'bag-shopping', label: 'trade_journal.tabs.my_pets' },
  { key: 'goals', icon: 'star', label: 'trade_journal.tabs.goals' },
  { key: 'timeline', icon: 'clock-rotate-left', label: 'trade_journal.tabs.done_trades' },
];

// Trade history pages 5 at a time (server-side, RTDB)
const PAGE_SIZE = 5;

// Select-by-rarity chips on My Pets. Both value feeds spell it 'ultra rare';
// RARITY_COLORS and the `rarities.*` translation keys use 'ultra-rare', so
// spaces/underscores become hyphens. Elvebredd's 'none' (21 items) and any
// unexpected value fall into the "Other" group.
const RARITY_ORDER = ['legendary', 'ultra-rare', 'rare', 'uncommon', 'common'];
const OTHER_RARITY = 'other';
const normalizeRarityKey = (rarity) => {
  const key = String(rarity || '').toLowerCase().trim().replace(/[\s_]+/g, '-');
  return RARITY_ORDER.includes(key) ? key : null;
};

// My Pets filters. Within a group a pet needs ANY chosen option, across groups
// ALL of them — except Fly and Ride, which each must be present, so "Neon" +
// "Fly" means neon fly pets while "Neon" + "Mega" means either.
const VARIANT_COLORS = { neon: '#22C55E', mega: '#A855F7', fly: '#0EA5E9', ride: '#EC4899' };
const petTypeKey = (pet) => String(pet?.category || '').toLowerCase().trim() || 'other';
const petHasVariant = (pet, key) => (
  key === 'neon' ? pet?.valueType === 'n'
    : key === 'mega' ? pet?.valueType === 'm'
      : key === 'fly' ? !!pet?.isFly
        : key === 'ride' ? !!pet?.isRide
          : false
);
const emptyFilters = () => ({ status: new Set(), variant: new Set(), type: new Set(), rarity: new Set(), market: new Set() });

// Market tier of one pet — the same rule as the Hot / Rising / Low counts on
// the My Pets card: demand 7+ = hot, else value up this week = rising, else
// demand 3 or less = low; null = no data. (2026-11-20: players asked to see
// WHICH pets are hot and low, not only how many — the counts filter the grid.)
const MARKET_TIERS = [
  { key: 'hot', labelKey: 'trade_journal.my_pets.hot', color: '#EF4444' },
  { key: 'rising', labelKey: 'trade_journal.my_pets.rising', color: '#10B981' },
  { key: 'low', labelKey: 'trade_journal.my_pets.low', color: '#94a3b8' },
];
const marketTier = (pet, maps) => {
  const d = getDemandScore(pet?.name, maps?.demandMap);
  if (d && d.score >= 7) return 'hot';
  const h = getHotStatus(pet?.name, maps?.hotMap);
  if (h && h.isHot) return 'rising';
  if (d && d.score <= 3) return 'low';
  return null;
};

const matchesFilters = (entry, f) => {
  const { pet } = entry;
  if (f.market?.size && !f.market.has(entry.market)) return false;
  if (f.status.size && !f.status.has(pet.availableForTrade ? 'trade' : 'private')) return false;
  if (f.variant.size) {
    const neonMega = ['neon', 'mega'].filter((k) => f.variant.has(k));
    if (neonMega.length && !neonMega.some((k) => petHasVariant(pet, k))) return false;
    if (f.variant.has('fly') && !pet.isFly) return false;
    if (f.variant.has('ride') && !pet.isRide) return false;
  }
  if (f.type.size && !f.type.has(entry.type)) return false;
  if (f.rarity.size && !f.rarity.has(entry.rarity)) return false;
  return true;
};

// One pet in the My Pets grid. Memoized, so tapping a card in select mode
// re-renders that card only, not the whole inventory.
const OwnedPetCard = React.memo(({
  entry, imageUri, selectMode, isSelected, demandScore, demandLabel, hotPct,
  isDarkMode, cardBg, textColor, subtextColor, t, onPress, onLongPress, onRemove, onToggleTrade,
}) => {
  const { pet, originalIndex, value } = entry;
  return (
    // Long-press starts select mode with this pet picked; the ✕ and the pill
    // stay their own buttons outside select mode.
    <TouchableOpacity
      accessible={selectMode}
      accessibilityRole={selectMode ? 'checkbox' : undefined}
      accessibilityState={selectMode ? { checked: isSelected } : undefined}
      activeOpacity={selectMode ? 0.7 : 0.9}
      delayLongPress={350}
      onPress={selectMode ? () => onPress(originalIndex) : undefined}
      onLongPress={() => onLongPress(originalIndex)}
      style={[
        styles.petCard,
        { backgroundColor: cardBg },
        selectMode && styles.petCardSelectable,
        isSelected && [styles.petCardSelected, { backgroundColor: isDarkMode ? '#1e3a5f' : '#EFF6FF' }],
      ]}
    >
      {selectMode ? (
        <View style={styles.petSelectBadge}>
          <FontAwesome
            name={isSelected ? 'circle-check' : 'circle'}
            solid={isSelected}
            size={16}
            color={isSelected ? '#3B82F6' : subtextColor}
          />
        </View>
      ) : (
        <TouchableOpacity style={styles.petRemoveBtn} onPress={() => onRemove(originalIndex)} hitSlop={6}>
          <Text style={styles.petRemoveText}>✕</Text>
        </TouchableOpacity>
      )}
      <Image source={{ uri: imageUri }} style={styles.petImage} resizeMode="contain" resizeMethod="resize" />
      <Text style={[styles.petName, { color: textColor }]} numberOfLines={1}>{pet.name}</Text>
      {value > 0 && (
        <Text style={[styles.petValue, { color: subtextColor }]}>{formatPlain(value)}</Text>
      )}
      {demandScore >= 7 ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2, marginTop: 2 }}>
          <Text style={{ fontSize: 8, color: demandScore >= 8 ? '#EF4444' : '#F59E0B' }}>🔥 {demandLabel}</Text>
        </View>
      ) : hotPct != null ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2, marginTop: 2 }}>
          <Text style={{ fontSize: 8, color: '#10B981' }}>📈 +{hotPct}%</Text>
        </View>
      ) : null}
      {pet.addedVia === 'trade' && (
        // Select mode puts the check badge top-left, so 🔄 moves to the
        // corner the hidden ✕ vacated.
        <View style={selectMode ? styles.tradeBadgeRight : styles.tradeBadge}>
          <Text style={styles.tradeBadgeText}>🔄</Text>
        </View>
      )}
      {/* Disabled in select mode: the tap falls through to the card */}
      <TouchableOpacity
        disabled={selectMode}
        onPress={() => onToggleTrade(originalIndex)}
        style={{
          marginTop: 4,
          paddingVertical: 4,
          paddingHorizontal: 7,
          borderRadius: 6,
          backgroundColor: pet.availableForTrade
            ? (isDarkMode ? '#10B98120' : '#D1FAE5')
            : (isDarkMode ? '#F59E0B20' : '#FEF3C7'),
          borderWidth: 1,
          borderColor: pet.availableForTrade ? '#10B981' : '#F59E0B',
        }}
      >
        <Text style={{
          fontSize: 8,
          fontWeight: '800',
          color: pet.availableForTrade ? '#10B981' : '#D97706',
          textAlign: 'center',
        }}>
          {pet.availableForTrade ? t('trade_journal.my_pets.pill_for_trade') : t('trade_journal.my_pets.pill_private')}
        </Text>
      </TouchableOpacity>
    </TouchableOpacity>
  );
});

const TradeJournal = ({
  firestoreDB, db, uid, isDarkMode,
}) => {
  const { t } = useTranslation();
  const navigation = useNavigation();
  const route = useRoute();
  const visible = useIsFocused();
  const insets = useSafeAreaInsets();
  const initialTabParam = route.params?.initialTab;
  const [tab, setTab] = useState(TABS.some(t => t.key === initialTabParam) ? initialTabParam : 'pets');
  const { localState, updateLocalState } = useLocalState();
  const [ownedPets, setOwnedPets] = useState(localState.ownedPets || []);
  const [wishlistPets, setWishlistPets] = useState(localState.wishlistPets || []);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(true);
  const [showPetPicker, setShowPetPicker] = useState(false);
  const [petPickerMode, setPetPickerMode] = useState('owned');
  const [petSearch, setPetSearch] = useState('');
  const [petSort, setPetSort] = useState('recent'); // 'recent' | 'value-desc' | 'value-asc' | 'name'
  const [showMyProfile, setShowMyProfile] = useState(false);
  // Bulk select on the My Pets grid. Holds ORIGINAL indices into ownedPets
  // (not display positions), so it survives search and sort changes.
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(() => new Set());
  // My Pets filters (see matchesFilters) and the "Removed · Undo" bar.
  const [filters, setFilters] = useState(emptyFilters);
  const [showFilters, setShowFilters] = useState(false);
  const [undo, setUndo] = useState(null); // { owned: list before the removals, count }
  const undoTimerRef = useRef(null);
  const { user } = useGlobalState();

  const exitSelectMode = useCallback(() => {
    setSelectMode(false);
    setSelectedIdx(prev => (prev.size ? new Set() : prev));
  }, []);

  // Leave select mode on tab switch or when the screen loses focus.
  useEffect(() => { exitSelectMode(); }, [tab, visible, exitSelectMode]);

  // Any change to the owned list (add, remove, re-sync on focus) can shift
  // indices, so a stale selection could point at different pets.
  useEffect(() => {
    setSelectedIdx(prev => (prev.size ? new Set() : prev));
    if (ownedPets.length === 0) setSelectMode(false);
  }, [ownedPets]);

  // Sync tab when navigating from notification
  useEffect(() => {
    const paramTab = route.params?.initialTab;
    if (paramTab && TABS.some(t => t.key === paramTab)) {
      setTab(paramTab);
      navigation.setParams({ initialTab: undefined, highlightTradeId: undefined });
    }
  }, [route.params?.initialTab]);

  // Refs to avoid stale closures in PetModal onClose
  const ownedPetsRef = useRef(ownedPets);
  const wishlistPetsRef = useRef(wishlistPets);
  useEffect(() => { ownedPetsRef.current = ownedPets; }, [ownedPets]);
  useEffect(() => { wishlistPetsRef.current = wishlistPets; }, [wishlistPets]);

  // Image URL helper
  const getImgUrl = useCallback((imgPath) => {
    if (!imgPath) return 'https://bloxfruitscalc.com/wp-content/uploads/2025/display-pic.png';
    if (imgPath.startsWith('http')) return imgPath;
    const base = (localState?.imgurl || 'https://elvebredd.com').replace(/"/g, '').replace(/\/$/, '');
    const path = imgPath.startsWith('/') ? imgPath : `/${imgPath}`;
    return `${base}${path}`;
  }, [localState?.imgurl]);

  // ── Fetch owned + wishlist pets ──
  // 📅 2026-03-13: Migrated from reviews/{userId} → user_profiles/{userId}.
  //    Reads user_profiles first, falls back to reviews for backward compat with older app versions.
  //    🔮 FUTURE CLEANUP: Once all users have updated, remove the reviews fallback read (line with 'reviews', uid).
  const fetchPets = useCallback(async () => {
    if (!firestoreDB || !uid) return;
    try {
      let snap = await getDoc(doc(firestoreDB, 'user_profiles', uid));
      // ⬇️ BACKWARD COMPAT (2026-03-13): Remove this fallback once all users updated
      if (!snap.exists()) {
        snap = await getDoc(doc(firestoreDB, 'reviews', uid));
      }
      if (snap.exists()) {
        const data = snap.data();
        const owned = Array.isArray(data?.ownedPets) ? data.ownedPets : [];
        const wishlist = Array.isArray(data?.wishlistPets) ? data.wishlistPets : [];
        setOwnedPets(owned);
        setWishlistPets(wishlist);
        // Sync to MMKV so next open is instant
        updateLocalState('ownedPets', owned);
        updateLocalState('wishlistPets', wishlist);
        // Trade Match: keep the public lists current (no-op when unchanged).
        if ('dreamPetKey' in data) setDreamKeyLocal(uid, data.dreamPetKey || null);
        syncTradeInventory(uid, owned, wishlist);
      }
    } catch (err) {
      console.warn('[MyStuff] fetch pets error:', err?.message);
    }
  }, [firestoreDB, uid, updateLocalState]);

  // ── Trade stats (lightweight separate node) ──
  const [tradeStats, setTradeStats] = useState(null);
  const fetchTradeStats = useCallback(async () => {
    if (!db || !uid) return;
    try {
      const snap = await get(ref(db, `tradeStats/${uid}`));
      setTradeStats(snap.exists() ? snap.val() : null);
    } catch (err) {
      console.warn('[MyStuff] fetch stats error:', err?.message);
    }
  }, [db, uid]);

  const updateTradeStats = useCallback(async (rating, gaveValue, gotValue, delta = 1) => {
    if (!db || !uid) return;
    try {
      const snap = await get(ref(db, `tradeStats/${uid}`));
      const current = snap.exists() ? snap.val() : { total: 0, wins: 0, fairs: 0, losses: 0, totalGave: 0, totalGot: 0 };
      const updated = {
        total: (current.total || 0) + delta,
        wins: (current.wins || 0) + (rating === 'win' ? delta : 0),
        fairs: (current.fairs || 0) + (rating === 'fair' ? delta : 0),
        losses: (current.losses || 0) + (rating === 'loss' ? delta : 0),
        totalGave: (current.totalGave || 0) + (gaveValue * delta),
        totalGot: (current.totalGot || 0) + (gotValue * delta),
      };
      await set(ref(db, `tradeStats/${uid}`), updated);
      setTradeStats(updated);
    } catch (err) {
      console.warn('[MyStuff] update stats error:', err?.message);
    }
  }, [db, uid]);

  // ── Fetch trade history (server-side paginated — 5 at a time) ──
  const historyLastTimestampRef = useRef(null);
  const fetchHistory = useCallback(async (loadMore = false) => {
    if (!db || !uid) return;
    try {
      let q;
      const histRef = ref(db, `tradeJournal/${uid}`);
      if (loadMore && historyLastTimestampRef.current !== null) {
        q = rtdbQuery(histRef, orderByChild('completedAt'), endBefore(historyLastTimestampRef.current), limitToLast(PAGE_SIZE));
      } else {
        q = rtdbQuery(histRef, orderByChild('completedAt'), limitToLast(PAGE_SIZE));
      }
      const snap = await get(q);
      if (!snap.exists()) {
        if (!loadMore) setHistory([]);
        setHasMoreHistory(false);
        return;
      }
      const data = snap.val();
      const arr = Object.entries(data).map(([id, val]) => ({ id, ...val }));
      arr.sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0));
      setHasMoreHistory(arr.length >= PAGE_SIZE);
      if (loadMore) {
        if (arr.length > 0) historyLastTimestampRef.current = arr[arr.length - 1].completedAt || 0;
        setHistory(prev => [...prev, ...arr]);
      } else {
        historyLastTimestampRef.current = arr.length > 0 ? arr[arr.length - 1].completedAt || 0 : null;
        setHistory(arr);
      }
    } catch (err) {
      console.warn('[MyStuff] fetch history error:', err?.message);
    }
  }, [db, uid]);

  // ── Clear trade history ──
  const clearHistory = useCallback(() => {
    Alert.alert(
      t('trade_journal.alerts.clear_history_title'),
      t('trade_journal.alerts.clear_history_msg'),
      [
        { text: t('trade_journal.alerts.cancel'), style: 'cancel' },
        {
          text: t('trade_journal.alerts.clear_all'), style: 'destructive',
          onPress: async () => {
            try {
              if (db && uid) {
                await remove(ref(db, `tradeJournal/${uid}`));
                await remove(ref(db, `tradeStats/${uid}`));
              }
              setHistory([]);
              setTradeStats(null);
              historyLastTimestampRef.current = null;
              setHasMoreHistory(false);
              Alert.alert(t('trade_journal.alerts.done'), t('trade_journal.alerts.history_cleared'));
            } catch (err) {
              Alert.alert(t('trade_journal.alerts.error'), t('trade_journal.alerts.could_not_clear'));
            }
          },
        },
      ]
    );
  }, [db, uid, t]);

  const initialLoadDoneRef = useRef(false);
  useEffect(() => {
    if (visible) {
      // Only fetch pets/goals/history once — they only change via user actions
      // which already update state directly.
      if (!initialLoadDoneRef.current) {
        setLoading(true);
        setHasMoreHistory(true);
        Promise.all([fetchPets(), fetchHistory(), fetchTradeStats()])
          .finally(() => {
            setLoading(false);
            initialLoadDoneRef.current = true;
            setTimeout(() => { hasFetchedRef.current = true; }, 200);
          });
        fetchAnalyticsData().then(setAnalyticsMaps).catch(() => {});
      } else {
        // On re-focus, refresh history/stats only — a trade may have just been
        // logged from the Calculator screen. One 5-row RTDB get, no listener.
        historyLastTimestampRef.current = null;
        setHasMoreHistory(true);
        Promise.all([fetchHistory(), fetchTradeStats()]);

        // Logging a trade rewrites the inventory (gave items out, got items in)
        // and mirrors it to MMKV. Pull that in rather than re-reading Firestore.
        // hasFetchedRef is parked so the auto-save effect doesn't echo the same
        // list straight back to Firestore.
        const cachedOwned = localState.ownedPets;
        if (Array.isArray(cachedOwned) && JSON.stringify(cachedOwned) !== JSON.stringify(ownedPetsRef.current)) {
          hasFetchedRef.current = false;
          setOwnedPets(cachedOwned);
          setTimeout(() => { hasFetchedRef.current = true; }, 200);
        }
      }
    }
    // localState.ownedPets is read, not depended on: adding it would re-run this
    // effect (and re-fetch history) on every pet add/remove made on this screen.
    // Focus changes are the only trigger we want.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, fetchPets, fetchHistory, fetchTradeStats]);


  // ── Save pets to Firestore ──
  // 📅 2026-03-13: Dual-write to user_profiles (new primary) + reviews (backward compat).
  //    🔮 FUTURE CLEANUP: Once all users updated, remove the setDoc to 'reviews' below.
  const savePets = useCallback(async (newOwned, newWishlist) => {
    if (!firestoreDB || !uid) return;
    try {
      const payload = {
        ownedPets: newOwned,
        wishlistPets: newWishlist,
        updatedAt: fsServerTimestamp(),
      };
      await Promise.all([
        setDoc(doc(firestoreDB, 'user_profiles', uid), payload, { merge: true }),
        // ⬇️ BACKWARD COMPAT (2026-03-13): Remove this line once all users updated
        setDoc(doc(firestoreDB, 'reviews', uid), payload, { merge: true }),
      ]);

      // 🐾 Check petParent (20+ pets) and collector (100+ pets) badges
      if (db && uid && newOwned.length >= 20) {
        try {
          const { checkPetParentBadge, checkCollectorBadge } = require('../ChatScreen/GroupChat/badgeUtils');
          checkPetParentBadge(db, uid, newOwned.length);
          if (newOwned.length >= 100) checkCollectorBadge(db, uid, newOwned.length);
        } catch (e) {}
      }
      // Sync MMKV immediately so HomeScreen & next open reflect changes
      updateLocalState('ownedPets', newOwned);
      updateLocalState('wishlistPets', newWishlist);
      syncTradeInventory(uid, newOwned, newWishlist);
      trackGrowthEvent('my_stuff_save', { owned: newOwned.length, wishlist: newWishlist.length }); // analytics 2026-11-27
    } catch (err) {
      console.warn('[MyStuff] save error:', err?.message);
    }
  }, [firestoreDB, uid, updateLocalState]);

  // ── Auto-save pets when they change (debounced) ──
  const hasFetchedRef = useRef(false);
  const saveTimerRef = useRef(null);
  const petCountRef = useRef(0);
  useEffect(() => {
    const petCount = (ownedPets?.length || 0) + (wishlistPets?.length || 0);
    const grew = petCount > petCountRef.current;
    petCountRef.current = petCount;
    if (!hasFetchedRef.current) return; // Skip initial fetch
    if (grew) maybeAskForReview('collection');
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      savePets(ownedPets, wishlistPets);
    }, 300);
    return () => { if (saveTimerRef.current) clearTimeout(saveTimerRef.current); };
  }, [ownedPets, wishlistPets, savePets]);

  // ── Removing pets: instant, with "Removed · Undo" for a few seconds ──
  // (no "are you sure?" for every pet). Removals inside the window add up,
  // and Undo brings all of them back.
  const showUndo = useCallback((before, count) => {
    clearTimeout(undoTimerRef.current);
    setUndo(prev => ({ owned: prev ? prev.owned : before, count: (prev?.count || 0) + count }));
    undoTimerRef.current = setTimeout(() => setUndo(null), 8000);
  }, []);
  useEffect(() => () => clearTimeout(undoTimerRef.current), []);

  const doUndo = useCallback(() => {
    if (!undo) return;
    clearTimeout(undoTimerRef.current);
    setOwnedPets(undo.owned);
    savePets(undo.owned, wishlistPetsRef.current);
    setUndo(null);
  }, [undo, savePets]);

  // ── Remove pet from owned ──
  const removePet = useCallback((index) => {
    const before = ownedPetsRef.current;
    const newOwned = before.filter((_, i) => i !== index);
    setOwnedPets(newOwned);
    savePets(newOwned, wishlistPetsRef.current);
    showUndo(before, 1);
  }, [savePets, showUndo]);

  // ── Remove pet from wishlist ──
  const removeWishlistPet = useCallback((index) => {
    const newWishlist = wishlistPets.filter((_, i) => i !== index);
    setWishlistPets(newWishlist);
    savePets(ownedPets, newWishlist);
  }, [ownedPets, wishlistPets, savePets]);

  // ── Clear all owned pets ──
  const clearOwnedPets = useCallback(() => {
    Alert.alert(
      t('trade_journal.alerts.clear_pets_title', { defaultValue: 'Clear inventory?' }),
      t('trade_journal.alerts.clear_pets_msg', {
        count: ownedPets.length,
        defaultValue: 'This removes all {{count}} pets from your inventory. Your wishlist and trade history are not affected.',
      }),
      [
        { text: t('trade_journal.alerts.cancel', { defaultValue: 'Cancel' }), style: 'cancel' },
        {
          text: t('trade_journal.alerts.clear_all', { defaultValue: 'Clear all' }),
          style: 'destructive',
          onPress: async () => {
            setOwnedPets([]);
            try {
              await savePets([], wishlistPets);
            } catch {
              Alert.alert(
                t('trade_journal.alerts.error', { defaultValue: 'Error' }),
                t('trade_journal.alerts.could_not_clear_inventory')
              );
            }
          },
        },
      ]
    );
  }, [ownedPets.length, wishlistPets, savePets, t]);

  // ── Clear all wishlist pets ──
  const clearWishlistPets = useCallback(() => {
    Alert.alert(
      t('trade_journal.alerts.clear_wishlist_title', { defaultValue: 'Clear wishlist?' }),
      t('trade_journal.alerts.clear_wishlist_msg', {
        count: wishlistPets.length,
        defaultValue: 'This removes all {{count}} pets from your wishlist. Your inventory and trade history are not affected.',
      }),
      [
        { text: t('trade_journal.alerts.cancel', { defaultValue: 'Cancel' }), style: 'cancel' },
        {
          text: t('trade_journal.alerts.clear_all', { defaultValue: 'Clear all' }),
          style: 'destructive',
          onPress: async () => {
            setWishlistPets([]);
            try {
              await savePets(ownedPets, []);
            } catch {
              Alert.alert(
                t('trade_journal.alerts.error', { defaultValue: 'Error' }),
                t('trade_journal.alerts.could_not_clear_wishlist')
              );
            }
          },
        },
      ]
    );
  }, [wishlistPets.length, ownedPets, savePets, t]);

  // ── Toggle pet available for trade ──
  const toggleAvailableForTrade = useCallback((index, listType) => {
    const flip = (list) => list.map((pet, i) =>
      i === index ? { ...pet, availableForTrade: !pet.availableForTrade } : pet
    );
    if (listType === 'owned') setOwnedPets(flip);
    else setWishlistPets(flip);
  }, []);
  const toggleOwnedForTrade = useCallback((index) => toggleAvailableForTrade(index, 'owned'), [toggleAvailableForTrade]);

  // ── Real-time pet value lookup from the ACTIVE value source ──
  //
  // Re-priced live against whichever catalogue the calculator is set to, not
  // against the snapshot stored when the pet was added. Same rule as the Home
  // tab's "My Stuff Worth" — if one screen quoted Elvebredd while another
  // quoted GG, the two would disagree by roughly 1.9x with nothing on screen
  // to explain why.
  const valueSource = localState?.valueSource || DEFAULT_VALUE_SOURCE;

  const parsedPetData = useMemo(() => {
    try {
      // Falls back to Elvebredd until the GG feed arrives, so a cold start
      // shows the old total rather than zero.
      const raw = (valueSource === VALUE_SOURCE.GG && localState?.ggData)
        ? localState.ggData
        : localState?.data;
      if (!raw) return [];
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      return typeof parsed === 'object' && parsed !== null ? Object.values(parsed) : [];
    } catch { return []; }
  }, [localState?.data, localState?.ggData, valueSource]);

  // name → item, built once per feed: a find() over ~3,500 items for every
  // pet on every render was the slowest thing on this screen.
  const valueIndex = useMemo(() => {
    const map = new Map();
    parsedPetData.forEach((d) => {
      const key = (d?.name || '').toLowerCase().trim();
      if (key && !map.has(key)) map.set(key, d);
    });
    return map;
  }, [parsedPetData]);

  const lookupPetValue = useCallback((pet) => {
    if (!pet?.name || valueIndex.size === 0) return Number(pet?.value) || 0;
    const item = valueIndex.get((pet.name || '').toLowerCase().trim());
    // The active source may not list this pet — 2,363 Elvebredd names are
    // absent from GG. Fall back to the stored snapshot rather than zero, so a
    // pet never vanishes from the total just because the source changed.
    if (!item) return Number(pet?.value) || 0;

    // `unit` applies to Elvebredd only. GG is shown exactly as GG publishes
    // it — see the GG exemption in valueSources.convert(). Converting GG to
    // Sharks used its own 0.0105 Shark anchor, which disagrees with
    // Elvebredd's by 1.905x and pulled every GG number to ~0.618x.
    return valueOf(item, {
      source: valueSource,
      unit: VALUE_UNIT.SHARK,
      valueType: pet.valueType || 'd',
      isFly: pet.isFly || false,
      isRide: pet.isRide || false,
    }) || Number(pet?.value) || 0;
  }, [valueIndex, valueSource]);

  // ── Scan pets (2026-11-27): an inventory screenshot → the Trade Scanner in
  // inventory mode → the player checks / fixes the list → all added at once.
  // The scanner names pets from the Elvebredd catalogue (as in the
  // calculator); each added pet is stored exactly like one picked by hand.
  const [petScanOpen, setPetScanOpen] = useState(false);
  const scanRecords = useMemo(() => {
    try {
      const raw = localState?.data;
      if (!raw) return [];
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      return parsed && typeof parsed === 'object' ? Object.values(parsed) : [];
    } catch { return []; }
  }, [localState?.data]);
  const scanImageFor = useCallback((record) => resolveItemImage(record, localState?.imgurl), [localState?.imgurl]);
  const scanValueFor = useCallback((record, variant, fly, ride) => lookupPetValue({
    name: record?.name, value: 0, valueType: variant || 'd', isFly: !!fly, isRide: !!ride,
  }), [lookupPetValue]);
  const addScannedPets = useCallback(({ mine }) => {
    const entries = (mine || []).map(({ record, variant, fly, ride }) => {
      const pet = {
        Name: record.Name ?? record.name,
        name: record.name,
        valueType: variant || 'd',
        isFly: !!fly,
        isRide: !!ride,
        imageUrl: resolveItemImage(record, localState?.imgurl),
        category: record.type,
        id: record.id,
        valueSource,
        valueUnit: VALUE_UNIT.SHARK,
      };
      return { ...pet, value: Number(lookupPetValue({ ...pet, value: 0 })) || 0 };
    });
    setPetScanOpen(false);
    if (!entries.length) return;
    setOwnedPets((prev) => [...(prev || []), ...entries]);
    showSuccessMessage(
      t('trade_journal.my_pets.scan_added_title', { defaultValue: 'Pets added 🎉' }),
      t('trade_journal.my_pets.scan_added', { defaultValue: '{{n}} pets added to My Pets.', n: entries.length }),
    );
  }, [localState?.imgurl, valueSource, lookupPetValue, t]);

  // ── Demand data ──
  const [rawAnalyticsMaps, setAnalyticsMaps] = useState({ demandMap: {}, hotMap: {} });
  // Value movers come from Elvebredd's diff. In GG mode the numbers on screen
  // are GG's, so an Elvebredd "+X%" beside them would be someone else's move.
  const analyticsMaps = useMemo(
    () => (valueSource === VALUE_SOURCE.GG ? { ...rawAnalyticsMaps, hotMap: {}, dropMap: {} } : rawAnalyticsMaps),
    [rawAnalyticsMaps, valueSource],
  );

  // ── Computed values ──
  const portfolioValue = useMemo(() =>
    ownedPets.reduce((s, p) => s + lookupPetValue(p), 0)
  , [ownedPets, lookupPetValue]);

  // Net value needs real-time calculation from loaded history
  const netValue = useMemo(() => {
    if (history.length === 0) return 0;
    let gaveSum = 0, gotSum = 0;
    history.forEach(h => {
      (h.gave || []).forEach(p => { gaveSum += lookupPetValue(p); });
      (h.got || []).forEach(p => { gotSum += lookupPetValue(p); });
    });
    return gotSum - gaveSum;
  }, [history, lookupPetValue]);

  // Merge stored stats with real-time net value
  const stats = useMemo(() => {
    if (!tradeStats) return null;
    const total = tradeStats.total || 0;
    return {
      total,
      wins: tradeStats.wins || 0,
      fairs: tradeStats.fairs || 0,
      losses: tradeStats.losses || 0,
      winRate: total > 0 ? Math.round(((tradeStats.wins || 0) / total) * 100) : 0,
      netValue,
    };
  }, [tradeStats, netValue]);

  // ── Rarity for the Rarity filter ──
  // Owned rows don't store rarity, and parsedPetData may be the GG feed, so
  // rarity comes from Elvebredd (`data`) first, with GG filling only names
  // Elvebredd lacks. Keyed by `name|type` as well as `name`: a dozen names
  // repeat across item types with different rarities.
  const rarityByName = useMemo(() => {
    const map = new Map();
    const addFeed = (raw) => {
      if (!raw) return;
      let list;
      try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        list = parsed && typeof parsed === 'object' ? Object.values(parsed) : [];
      } catch { return; }
      list.forEach(item => {
        const rarity = normalizeRarityKey(item?.rarity);
        if (!rarity || !item?.name) return;
        const name = String(item.name).toLowerCase().trim();
        const typed = `${name}|${String(item.type || '').toLowerCase().trim()}`;
        if (!map.has(typed)) map.set(typed, rarity);
        if (!map.has(name)) map.set(name, rarity);
      });
    };
    addFeed(localState?.data);
    addFeed(localState?.ggData);
    return map;
  }, [localState?.data, localState?.ggData]);

  const getPetRarity = useCallback((pet) => {
    const name = String(pet?.name || '').toLowerCase().trim();
    const type = String(pet?.category || '').toLowerCase().trim();
    return rarityByName.get(`${name}|${type}`)
      || rarityByName.get(name)
      || normalizeRarityKey(pet?.rarity)
      || OTHER_RARITY;
  }, [rarityByName]);

  // Every owned pet with what the grid and the filters need, worked out once.
  // originalIndex keeps removePet and selection on the canonical ownedPets
  // array whatever the display order.
  const petEntries = useMemo(() => ownedPets.map((pet, originalIndex) => ({
    pet,
    originalIndex,
    value: lookupPetValue(pet),
    type: petTypeKey(pet),
    rarity: getPetRarity(pet),
    market: marketTier(pet, analyticsMaps),
  })), [ownedPets, lookupPetValue, getPetRarity, analyticsMaps]);

  // Filter options: only what this inventory has, each with its count.
  const filterOptions = useMemo(() => {
    const counts = { status: new Map(), variant: new Map(), type: new Map(), rarity: new Map(), market: new Map() };
    const bump = (group, key) => counts[group].set(key, (counts[group].get(key) || 0) + 1);
    petEntries.forEach((e) => {
      if (e.market) bump('market', e.market);
      bump('status', e.pet.availableForTrade ? 'trade' : 'private');
      ['neon', 'mega', 'fly', 'ride'].forEach((k) => { if (petHasVariant(e.pet, k)) bump('variant', k); });
      bump('type', e.type);
      bump('rarity', e.rarity);
    });
    const opts = (group, list) => list
      .filter((o) => counts[group].has(o.key))
      .map((o) => ({ ...o, count: counts[group].get(o.key) }));
    return [
      {
        key: 'market',
        title: t('trade_journal.my_pets.filter_market', { defaultValue: 'Market' }),
        options: opts('market', MARKET_TIERS.map((m) => ({
          key: m.key, label: t(m.labelKey), color: m.color,
        }))),
      },
      {
        key: 'status',
        title: t('trade_journal.my_pets.filter_status', { defaultValue: 'Status' }),
        options: opts('status', [
          { key: 'trade', label: t('trade_journal.my_pets.bulk_for_trade', { defaultValue: 'For Trade' }), color: '#10B981' },
          { key: 'private', label: t('trade_journal.my_pets.bulk_private', { defaultValue: 'Private' }), color: '#D97706' },
        ]),
      },
      {
        key: 'variant',
        title: t('trade_journal.my_pets.filter_variant', { defaultValue: 'Variant' }),
        options: opts('variant', ['neon', 'mega', 'fly', 'ride'].map((k) => ({
          key: k, label: t(`value.variant_${k}`, { defaultValue: k[0].toUpperCase() + k.slice(1) }), color: VARIANT_COLORS[k],
        }))),
      },
      {
        key: 'type',
        title: t('trade_journal.my_pets.filter_type', { defaultValue: 'Type' }),
        options: opts('type', [...counts.type.keys()]
          .sort((a, b) => counts.type.get(b) - counts.type.get(a))
          .map((k) => ({
            key: k,
            label: t(`categories.${k.toUpperCase()}`, { defaultValue: k.replace(/(^|\s)[a-z]/g, (m) => m.toUpperCase()) }),
            color: '#3B82F6',
          }))),
      },
      {
        key: 'rarity',
        title: t('trade_journal.my_pets.filter_rarity', { defaultValue: 'Rarity' }),
        options: opts('rarity', [...RARITY_ORDER, OTHER_RARITY].map((k) => ({
          key: k,
          label: k === OTHER_RARITY
            ? t('trade_journal.my_pets.select_other', { defaultValue: 'Other' })
            : t(`rarities.${k.toUpperCase()}`, { defaultValue: k.replace(/(^|-)[a-z]/g, (m) => m.toUpperCase()) }),
          color: RARITY_COLORS[k] || '#888',
        }))),
      },
    ].filter((g) => g.options.length > 0);
  }, [petEntries, t]);

  const activeFilterCount = filters.status.size + filters.variant.size + filters.type.size + filters.rarity.size
    + (filters.market?.size || 0);

  const toggleFilter = useCallback((group, key) => {
    setFilters(prev => {
      const next = new Set(prev[group]);
      if (next.has(key)) next.delete(key); else next.add(key);
      return { ...prev, [group]: next };
    });
  }, []);
  const clearFilters = useCallback(() => setFilters(emptyFilters()), []);

  // Pets list as the user sees it: search, then filters, then the chosen sort.
  const displayedPets = useMemo(() => {
    const q = petSearch.trim().toLowerCase();
    const filtered = petEntries.filter((e) =>
      (!q || isMatch(e.pet.name, q))
      && (activeFilterCount === 0 || matchesFilters(e, filters)));
    if (petSort === 'recent') return filtered;
    const sorted = [...filtered];
    if (petSort === 'value-desc') sorted.sort((a, b) => b.value - a.value);
    else if (petSort === 'value-asc') sorted.sort((a, b) => a.value - b.value);
    else if (petSort === 'name') sorted.sort((a, b) => (a.pet.name || '').localeCompare(b.pet.name || ''));
    return sorted;
  }, [petEntries, petSearch, petSort, filters, activeFilterCount]);

  const displayedIndices = useMemo(
    () => displayedPets.map(d => d.originalIndex),
    [displayedPets]
  );

  const toggleSelected = useCallback((originalIndex) => {
    setSelectedIdx(prev => {
      const next = new Set(prev);
      if (next.has(originalIndex)) next.delete(originalIndex);
      else next.add(originalIndex);
      return next;
    });
  }, []);

  // Long-press a pet: start selecting, with that pet already picked.
  const startSelectWith = useCallback((originalIndex) => {
    setSelectMode(true);
    setSelectedIdx(prev => {
      const next = new Set(prev);
      next.add(originalIndex);
      return next;
    });
  }, []);

  // If the whole group is already selected, drop it; otherwise add the
  // missing ones — so Legendary + Ultra-Rare can be combined.
  const toggleGroup = useCallback((indices) => {
    setSelectedIdx(prev => {
      const allIn = indices.length > 0 && indices.every(i => prev.has(i));
      const next = new Set(prev);
      indices.forEach(i => { if (allIn) next.delete(i); else next.add(i); });
      return next;
    });
  }, []);

  const bulkSetForTrade = useCallback((available) => {
    if (selectedIdx.size === 0) return;
    const newOwned = ownedPets.map((pet, i) =>
      selectedIdx.has(i) ? { ...pet, availableForTrade: available } : pet
    );
    setOwnedPets(newOwned);
    savePets(newOwned, wishlistPets);
    exitSelectMode();
  }, [selectedIdx, ownedPets, wishlistPets, savePets, exitSelectMode]);

  const bulkRemove = useCallback(() => {
    const count = selectedIdx.size;
    if (count === 0) return;
    const before = ownedPets;
    const newOwned = before.filter((_, i) => !selectedIdx.has(i));
    setOwnedPets(newOwned);
    savePets(newOwned, wishlistPets);
    exitSelectMode();
    showUndo(before, count);
  }, [selectedIdx, ownedPets, wishlistPets, savePets, exitSelectMode, showUndo]);

  // Colors
  const c = getThemeColors(isDarkMode);
  const bg = c.bg;
  const cardBg = c.bgAlt;
  const textColor = c.text;
  const subtextColor = c.textSecondary;

  // ════════════════════════════════════════════════
  // TAB 1: MY PETS
  // ════════════════════════════════════════════════
  // The summary card at the top of My Pets. Memoized: with the grid in a
  // FlatList its header re-renders on every selection tap.
  const heroCard = useMemo(() => (
        <View style={[styles.heroCard, { backgroundColor: isDarkMode ? '#1e293b' : '#f0f9ff' }]}>
          <Text style={[styles.heroLabel, { color: subtextColor }]}>{t('trade_journal.my_pets.worth')}</Text>
          <Text style={[styles.heroValue, { color: '#3B82F6' }]}>{formatPlain(portfolioValue)}</Text>
          <Text style={[styles.heroSub, { color: subtextColor }]}>{t('trade_journal.my_pets.pets_count', { count: ownedPets.length })}</Text>
          <TouchableOpacity
            onPress={() => setShowMyProfile(true)}
            style={{
              marginTop: 10,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 5,
              backgroundColor: isDarkMode ? '#1e3a5f' : '#dbeafe',
              paddingHorizontal: 12,
              paddingVertical: 6,
              borderRadius: 20,
            }}
          >
            <FontAwesome name="user" size={11} color="#3B82F6" />
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#3B82F6' }}>
              {t('trade_journal.my_pets.view_my_profile', { defaultValue: 'View my profile' })}
            </Text>
          </TouchableOpacity>
          {ownedPets.length > 0 && (() => {
            // Demand breakdown of entire portfolio
            let highDemand = [], risingPets = [], lowDemand = 0, noDemand = 0;
            ownedPets.forEach(p => {
              const d = getDemandScore(p.name, analyticsMaps.demandMap);
              const h = getHotStatus(p.name, analyticsMaps.hotMap);
              if (d && d.score >= 7) highDemand.push({ ...p, demandScore: d.score });
              else if (h && h.isHot) risingPets.push({ ...p, pct: h.pct });
              else if (d && d.score <= 3) lowDemand++;
              else noDemand++;
            });
            const totalTracked = highDemand.length + risingPets.length + lowDemand;
            const portfolioStrength = totalTracked > 0
              ? highDemand.length >= 3 ? t('trade_journal.my_pets.power_strong') : highDemand.length >= 1 ? t('trade_journal.my_pets.power_decent') : t('trade_journal.my_pets.power_weak')
              : null;
            return (
              <View style={{ marginTop: 10, width: '100%' }}>
                {/* Demand tier breakdown — tap a count to show those pets in the grid */}
                <View style={{ flexDirection: 'row', justifyContent: 'space-around', marginBottom: 6 }}>
                  {MARKET_TIERS.map((m) => {
                    const n = m.key === 'hot' ? highDemand.length : m.key === 'rising' ? risingPets.length : lowDemand;
                    const on = filters.market?.has(m.key);
                    return (
                      <TouchableOpacity
                        key={m.key}
                        disabled={n === 0}
                        onPress={() => toggleFilter('market', m.key)}
                        activeOpacity={0.7}
                        accessibilityRole="button"
                        accessibilityState={{ selected: !!on, disabled: n === 0 }}
                        style={{
                          alignItems: 'center',
                          paddingHorizontal: 12,
                          paddingVertical: 4,
                          borderRadius: 10,
                          borderWidth: 1,
                          borderColor: on ? m.color : 'transparent',
                          backgroundColor: on ? `${m.color}1F` : 'transparent',
                        }}
                      >
                        <Text style={{ fontSize: 16, fontWeight: '700', color: m.color }}>{n}</Text>
                        <Text style={{ fontSize: 9, color: subtextColor }}>{t(m.labelKey)}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                {(highDemand.length + risingPets.length + lowDemand) > 0 && (
                  <Text style={{ fontSize: 9, color: subtextColor, textAlign: 'center', marginBottom: 4 }}>
                    {t('trade_journal.my_pets.tap_tier_hint', { defaultValue: 'Tap a number to see those pets' })}
                  </Text>
                )}
                {/* Portfolio strength */}
                {portfolioStrength && (
                  <Text style={{ fontSize: 11, color: '#3B82F6', textAlign: 'center', fontWeight: '600' }}>
                    {portfolioStrength}
                  </Text>
                )}
                {/* Best assets */}
                {highDemand.length > 0 && (
                  <Text style={{ fontSize: 10, color: subtextColor, textAlign: 'center', marginTop: 4 }}>
                    {t('trade_journal.my_pets.best_assets')} {highDemand.sort((a, b) => b.demandScore - a.demandScore).slice(0, 3).map(p => p.name).join(', ')}
                  </Text>
                )}
                {/* Your pets this week: value moves + the one most asked for */}
                {(() => {
                  const seen = new Set();
                  let up = null, down = null, wanted = null;
                  ownedPets.forEach((p) => {
                    const key = normalizeName(p.name);
                    if (!key || seen.has(key)) return;
                    seen.add(key);
                    const h = analyticsMaps.hotMap?.[key];
                    const d = analyticsMaps.dropMap?.[key];
                    const m = getMarket(p.name, analyticsMaps.marketMap);
                    if (h && (!up || h.pct > up.pct)) up = { name: p.name, pct: h.pct };
                    if (d && (!down || d.pct < down.pct)) down = { name: p.name, pct: Math.abs(d.pct) };
                    if (m?.liquidity === 'fast' && (!wanted || m.wanted > wanted.count)) wanted = { name: p.name, count: m.wanted };
                  });
                  if (!up && !down && !wanted) return null;
                  return (
                    <View style={{ marginTop: 10, borderRadius: 10, padding: 10, backgroundColor: isDarkMode ? '#0f172a' : '#F8FAFC', gap: 4 }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: textColor }}>{t('trade_journal.market.title')}</Text>
                      {up && <Text style={{ fontSize: 11, color: '#10B981', fontWeight: '600' }}>📈 {t('trade_journal.market.went_up', up)}</Text>}
                      {down && <Text style={{ fontSize: 11, color: '#EF4444', fontWeight: '600' }}>📉 {t('trade_journal.market.went_down', down)}</Text>}
                      {wanted && (
                        <TouchableOpacity activeOpacity={0.7} onPress={() => navigation.navigate('TradeMatch')} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                          <Text style={{ flex: 1, fontSize: 11, color: '#3B82F6', fontWeight: '600' }}>
                            ⚡ {t('trade_journal.market.in_demand', wanted)}
                          </Text>
                          <Text style={{ fontSize: 11, color: '#3B82F6', fontWeight: '800' }}>{t('trade_journal.market.find_trade')} ›</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  );
                })()}
              </View>
            );
          })()}
        </View>
  ), [isDarkMode, subtextColor, textColor, portfolioValue, ownedPets, analyticsMaps, navigation, t, filters, toggleFilter]);

  const renderPetItem = useCallback(({ item }) => {
    const demand = getDemandScore(item.pet.name, analyticsMaps.demandMap);
    const hot = getHotStatus(item.pet.name, analyticsMaps.hotMap);
    return (
      <OwnedPetCard
        entry={item}
        imageUri={getImgUrl(item.pet.imageUrl || item.pet.image)}
        selectMode={selectMode}
        isSelected={selectMode && selectedIdx.has(item.originalIndex)}
        demandScore={demand?.score || 0}
        demandLabel={demand?.label}
        hotPct={hot ? hot.pct : null}
        isDarkMode={isDarkMode}
        cardBg={cardBg}
        textColor={textColor}
        subtextColor={subtextColor}
        t={t}
        onPress={toggleSelected}
        onLongPress={startSelectWith}
        onRemove={removePet}
        onToggleTrade={toggleOwnedForTrade}
      />
    );
  }, [analyticsMaps, getImgUrl, selectMode, selectedIdx, isDarkMode, cardBg, textColor, subtextColor, t,
    toggleSelected, startSelectWith, removePet, toggleOwnedForTrade]);

  const renderMyPets = () => {
    const sortOptions = [
      { key: 'recent', label: t('trade_journal.my_pets.sort_recent', { defaultValue: 'Recent' }) },
      { key: 'value-desc', label: t('trade_journal.my_pets.sort_value_desc', { defaultValue: 'Value ↓' }) },
      { key: 'value-asc', label: t('trade_journal.my_pets.sort_value_asc', { defaultValue: 'Value ↑' }) },
      { key: 'name', label: t('trade_journal.my_pets.sort_name', { defaultValue: 'A–Z' }) },
    ];
    const allShownSelected = displayedIndices.length > 0 && displayedIndices.every(i => selectedIdx.has(i));

    const header = (
      <>
        {heroCard}

        {/* Trade visibility hint */}
        <View style={{
          flexDirection: 'row',
          alignItems: 'flex-start',
          gap: 8,
          backgroundColor: isDarkMode ? '#1e3a5f40' : '#EFF6FF',
          borderRadius: 10,
          paddingHorizontal: 12,
          paddingVertical: 10,
          marginVertical: 8,
          borderLeftWidth: 3,
          borderLeftColor: '#3B82F6',
        }}>
          <FontAwesome name="circle-info" size={13} color="#3B82F6" style={{ marginTop: 1 }} />
          <Text style={{ flex: 1, fontSize: 11, color: isDarkMode ? '#cbd5e1' : '#475569', lineHeight: 15 }}>
            {t('trade_journal.my_pets.trade_visibility_hint', { defaultValue: 'Tap the pill below each pet to toggle between ✅ For Trade and 🔒 Private. Only items marked For Trade appear on your profile for others to trade with.' })}
          </Text>
        </View>

        {/* Add pet / Scan pets (scan an inventory screenshot, 2026-11-27) */}
        <View style={styles.addPetRow}>
          <TouchableOpacity
            style={[styles.addPetBtn, styles.addPetHalf, { backgroundColor: isDarkMode ? '#1e293b' : '#f0fdf4' }]}
            onPress={() => { setPetPickerMode('owned'); setShowPetPicker(true); }}
          >
            <Text style={[styles.addPetText, { color: '#10B981' }]} numberOfLines={1}>{t('trade_journal.my_pets.add_pet')}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.addPetBtn, styles.addPetHalf, { backgroundColor: isDarkMode ? '#1e293b' : '#EEF2FF' }]}
            onPress={() => { trackGrowthEvent('inventory_scan_open', {}); setPetScanOpen(true); }}
          >
            <FontAwesome name="camera" size={13} color="#6366F1" />
            <Text style={[styles.addPetText, { color: '#6366F1' }]} numberOfLines={1}>{t('trade_journal.my_pets.scan_pets', { defaultValue: 'Scan pets' })}</Text>
          </TouchableOpacity>
        </View>

        {/* Search, sort, filters, select */}
        {ownedPets.length > 0 && (
          <View style={{ marginBottom: 8 }}>
            <View style={[styles.searchBox, { backgroundColor: cardBg }]}>
              <FontAwesome name="magnifying-glass" size={12} color={subtextColor} />
              <TextInput
                value={petSearch}
                onChangeText={setPetSearch}
                placeholder={t('trade_journal.my_pets.search_placeholder', { defaultValue: 'Search pets...' })}
                placeholderTextColor={subtextColor}
                style={{ flex: 1, marginLeft: 8, color: textColor, fontSize: 13, padding: 0 }}
                autoCorrect={false}
                autoCapitalize="none"
                returnKeyType="search"
              />
              {petSearch.length > 0 && (
                <TouchableOpacity onPress={() => setPetSearch('')} hitSlop={8}>
                  <Text style={{ color: subtextColor, fontSize: 14 }}>✕</Text>
                </TouchableOpacity>
              )}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {sortOptions.map(opt => {
                const active = petSort === opt.key;
                return (
                  <TouchableOpacity
                    key={opt.key}
                    onPress={() => setPetSort(opt.key)}
                    style={[styles.sortChip, { backgroundColor: active ? '#3B82F6' : cardBg }]}
                  >
                    <Text style={[styles.sortChipText, { color: active ? '#fff' : subtextColor }]}>{opt.label}</Text>
                  </TouchableOpacity>
                );
              })}
              {/* Filters and Select: outlined so they don't read as sort options */}
              <TouchableOpacity
                onPress={() => setShowFilters(v => !v)}
                style={[styles.selectToggle, (showFilters || activeFilterCount > 0) && styles.selectToggleActive]}
              >
                <FontAwesome name="filter" size={10} color={(showFilters || activeFilterCount > 0) ? '#fff' : '#3B82F6'} />
                <Text style={[styles.selectToggleText, (showFilters || activeFilterCount > 0) && styles.selectToggleTextActive]}>
                  {activeFilterCount > 0
                    ? t('trade_journal.my_pets.filters_count', { count: activeFilterCount, defaultValue: 'Filters · {{count}}' })
                    : t('trade_journal.my_pets.filters', { defaultValue: 'Filters' })}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => (selectMode ? exitSelectMode() : setSelectMode(true))}
                style={[styles.selectToggle, selectMode && styles.selectToggleActive]}
              >
                <FontAwesome
                  name={selectMode ? 'xmark' : 'list-check'}
                  size={10}
                  color={selectMode ? '#fff' : '#3B82F6'}
                />
                <Text style={[styles.selectToggleText, selectMode && styles.selectToggleTextActive]}>
                  {selectMode
                    ? t('trade_journal.my_pets.select_cancel', { defaultValue: 'Cancel' })
                    : t('trade_journal.my_pets.select', { defaultValue: 'Select' })}
                </Text>
              </TouchableOpacity>
            </View>

            {/* Filter panel: pick any mix, e.g. Private + Eggs */}
            {showFilters && (
              <View style={[styles.filterPanel, { backgroundColor: cardBg }]}>
                {filterOptions.map(group => (
                  <View key={group.key} style={styles.filterGroup}>
                    <Text style={[styles.filterGroupTitle, { color: subtextColor }]}>{group.title}</Text>
                    <View style={styles.filterChips}>
                      {group.options.map(o => {
                        const active = filters[group.key].has(o.key);
                        return (
                          <TouchableOpacity
                            key={o.key}
                            onPress={() => toggleFilter(group.key, o.key)}
                            style={[styles.filterChip, { borderColor: o.color, backgroundColor: active ? o.color : o.color + '14' }]}
                          >
                            {active && <FontAwesome name="check" size={9} color="#fff" />}
                            <Text style={[styles.filterChipText, { color: active ? '#fff' : o.color }]}>
                              {o.label} · {o.count}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </View>
                ))}
              </View>
            )}

            {activeFilterCount > 0 && (
              <View style={styles.filterSummary}>
                <Text style={[styles.filterSummaryText, { color: subtextColor }]}>
                  {t('trade_journal.my_pets.showing', {
                    shown: displayedPets.length,
                    total: ownedPets.length,
                    defaultValue: 'Showing {{shown}} of {{total}}',
                  })}
                </Text>
                <TouchableOpacity onPress={clearFilters} hitSlop={8}>
                  <Text style={styles.filterClearText}>
                    {t('trade_journal.my_pets.clear_filters', { defaultValue: 'Clear filters' })}
                  </Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        )}

        {/* Select mode: everything shown (after search and filters) at once */}
        {selectMode && displayedPets.length > 0 && (
          <View style={styles.selectChipRow}>
            <TouchableOpacity
              onPress={() => toggleGroup(displayedIndices)}
              style={[styles.selectChip, { borderColor: '#3B82F6', backgroundColor: allShownSelected ? '#3B82F6' : '#3B82F620' }]}
            >
              {allShownSelected && <FontAwesome name="check" size={9} color="#fff" />}
              <Text style={[styles.selectChipText, { color: allShownSelected ? '#fff' : '#3B82F6' }]}>
                {t('trade_journal.my_pets.select_all', { count: displayedIndices.length, defaultValue: 'All ({{count}})' })}
              </Text>
            </TouchableOpacity>
            {selectedIdx.size > 0 && (
              <TouchableOpacity
                onPress={() => setSelectedIdx(new Set())}
                style={[styles.selectChip, { borderColor: subtextColor, backgroundColor: 'transparent' }]}
              >
                <Text style={[styles.selectChipText, { color: subtextColor }]}>
                  {t('trade_journal.my_pets.select_none', { defaultValue: 'Select none' })}
                </Text>
              </TouchableOpacity>
            )}
          </View>
        )}
      </>
    );

    return (
      <FlatList
        data={displayedPets}
        keyExtractor={(e) => `${e.pet.name}-${e.originalIndex}`}
        renderItem={renderPetItem}
        numColumns={3}
        columnWrapperStyle={styles.petsRow}
        ListHeaderComponent={header}
        ListEmptyComponent={ownedPets.length === 0 ? (
          <View style={styles.emptyWrap}>
            <Text style={{ fontSize: 40 }}>🎒</Text>
            <Text style={[styles.emptyTitle, { color: textColor }]}>{t('trade_journal.my_pets.empty_title')}</Text>
            <Text style={[styles.emptySub, { color: subtextColor }]}>
              {t('trade_journal.my_pets.empty_sub')}
            </Text>
          </View>
        ) : (
          <View style={styles.emptyWrap}>
            <Text style={{ fontSize: 40 }}>🔍</Text>
            <Text style={[styles.emptyTitle, { color: textColor }]}>
              {t('trade_journal.my_pets.no_match_title', { defaultValue: 'No pets match' })}
            </Text>
            <Text style={[styles.emptySub, { color: subtextColor }]}>
              {activeFilterCount > 0
                ? t('trade_journal.my_pets.no_match_filters', { defaultValue: 'Try a different search, or clear the filters.' })
                : t('trade_journal.my_pets.no_match_sub', { defaultValue: 'Try a different search.' })}
            </Text>
          </View>
        )}
        ListFooterComponent={ownedPets.length > 0 && !selectMode ? (
          // Hidden in select mode — the action bar's Remove covers it there
          <TouchableOpacity style={styles.clearHistoryBtn} onPress={clearOwnedPets}>
            <Text style={styles.clearHistoryText}>
              {t('trade_journal.my_pets.clear_inventory', { defaultValue: '🗑 Clear inventory' })}
            </Text>
          </TouchableOpacity>
        ) : null}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={18}
        maxToRenderPerBatch={18}
        windowSize={7}
        // RN 0.87 Fabric: clipping crashes in addViewAt (see adoptme-167).
        removeClippedSubviews={false}
      />
    );
  };

  // ════════════════════════════════════════════════
  // TAB 2: GOALS (Wishlist)
  // ════════════════════════════════════════════════
  const renderGoals = () => {
    // Pre-compute owned pets with values for suggestions
    const ownedWithValues = ownedPets.map(op => ({
      name: op.name,
      value: lookupPetValue(op),
      demand: getDemandScore(op.name, analyticsMaps.demandMap)?.score || 0,
    })).filter(op => op.value > 0).sort((a, b) => b.value - a.value);

    const bestOwnedValue = ownedWithValues.length > 0 ? ownedWithValues[0].value : 0;

    return (
      <ScrollView contentContainerStyle={styles.listContent} showsVerticalScrollIndicator={false}>
        <TouchableOpacity
          style={[styles.addPetBtn, { backgroundColor: isDarkMode ? '#1e293b' : '#fefce8' }]}
          onPress={() => { setPetPickerMode('wishlist'); setShowPetPicker(true); }}
        >
          <Text style={[styles.addPetText, { color: '#F59E0B' }]}>{t('trade_journal.goals.add_dream')}</Text>
        </TouchableOpacity>

        {/* Trade visibility hint */}
        {wishlistPets.length > 0 && (
          <View style={{
            flexDirection: 'row',
            alignItems: 'flex-start',
            gap: 8,
            backgroundColor: isDarkMode ? '#1e3a5f40' : '#EFF6FF',
            borderRadius: 10,
            paddingHorizontal: 12,
            paddingVertical: 10,
            marginBottom: 10,
            borderLeftWidth: 3,
            borderLeftColor: '#3B82F6',
          }}>
            <FontAwesome name="circle-info" size={13} color="#3B82F6" style={{ marginTop: 1 }} />
            <Text style={{ flex: 1, fontSize: 11, color: isDarkMode ? '#cbd5e1' : '#475569', lineHeight: 15 }}>
              {t('trade_journal.goals.trade_visibility_hint', { defaultValue: 'Tap ✅ Trading / 🔒 Private on each pet to control visibility. Only pets marked Trading show on your profile so others know you\'re looking for them.' })}
            </Text>
          </View>
        )}

        {wishlistPets.length === 0 ? (
          <View style={styles.emptyWrap}>
            <Text style={{ fontSize: 40 }}>✨</Text>
            <Text style={[styles.emptyTitle, { color: textColor }]}>{t('trade_journal.goals.empty_title')}</Text>
            <Text style={[styles.emptySub, { color: subtextColor }]}>
              {t('trade_journal.goals.empty_sub')}
            </Text>
          </View>
        ) : (
          wishlistPets.map((pet, index) => {
            const petVal = lookupPetValue(pet);

            // ── Correct progress: based on your BEST single pet vs dream pet ──
            // In Adopt Me, trades are typically 1-for-1 or small combos,
            // so the best indicator is your best pet's value vs the target
            const progress = petVal > 0 && bestOwnedValue > 0
              ? Math.min(1, bestOwnedValue / petVal) : 0;
            const canAfford = petVal > 0 && bestOwnedValue >= petVal;

            // ── Find your best trade option(s) ──
            const closestPet = ownedWithValues.find(
              op => op.value >= petVal * 0.7 && op.value <= petVal * 2.5
            );
            // If no single pet is close, find best combo (up to 3 pets)
            let comboOffer = [];
            let comboValue = 0;
            if (!closestPet && petVal > 0) {
              for (const op of ownedWithValues) {
                if (comboValue >= petVal) break;
                comboOffer.push(op);
                comboValue += op.value;
                if (comboOffer.length >= 3) break;
              }
            }

            // ── Demand & difficulty (factors in BOTH demand AND value) ──
            // A cheap pet should never show as "Hard" just because demand is high
            const demand = getDemandScore(pet.name, analyticsMaps.demandMap);
            const demandScore = demand?.score || 0;
            // Value tiers: cheap < 50, mid < 200, expensive >= 200
            const isCheap = petVal > 0 && petVal < 50;
            const isMid = petVal >= 50 && petVal < 200;
            let difficulty;
            if (isCheap) {
              // Cheap pets are always Easy or at most Medium
              difficulty = demandScore >= 8
                ? { label: t('trade_journal.goals.diff_medium'), color: '#3B82F6', bg: '#DBEAFE', emoji: '🎯' }
                : { label: t('trade_journal.goals.diff_easy'), color: '#10B981', bg: '#D1FAE5', emoji: '✅' };
            } else if (isMid) {
              // Mid-value: cap at Hard
              difficulty = demandScore >= 8
                ? { label: t('trade_journal.goals.diff_hard'), color: '#F59E0B', bg: '#FEF3C7', emoji: '⚡' }
                : demandScore >= 5
                  ? { label: t('trade_journal.goals.diff_medium'), color: '#3B82F6', bg: '#DBEAFE', emoji: '🎯' }
                  : { label: t('trade_journal.goals.diff_easy'), color: '#10B981', bg: '#D1FAE5', emoji: '✅' };
            } else {
              // Expensive pets: full difficulty scale
              difficulty = demandScore >= 8
                ? { label: t('trade_journal.goals.diff_very_hard'), color: '#EF4444', bg: '#FEE2E2', emoji: '🔥' }
                : demandScore >= 6
                  ? { label: t('trade_journal.goals.diff_hard'), color: '#F59E0B', bg: '#FEF3C7', emoji: '⚡' }
                  : demandScore >= 3
                    ? { label: t('trade_journal.goals.diff_medium'), color: '#3B82F6', bg: '#DBEAFE', emoji: '🎯' }
                    : { label: t('trade_journal.goals.diff_easy'), color: '#10B981', bg: '#D1FAE5', emoji: '✅' };
            }

            // ── Kid-friendly tip based on situation ──
            let tip = null;
            if (canAfford && closestPet) {
              tip = { emoji: '🎉', text: t('trade_journal.goals.tip_trade_for', { name: closestPet.name }), color: '#10B981' };
            } else if (closestPet && closestPet.value >= petVal * 0.7 && closestPet.value < petVal) {
              const gap = petVal - closestPet.value;
              tip = { emoji: '🤏', text: t('trade_journal.goals.tip_close', { name: closestPet.name, gap: formatValue(gap) }), color: '#3B82F6' };
            } else if (comboOffer.length > 1 && comboValue >= petVal) {
              tip = { emoji: '🧩', text: t('trade_journal.goals.tip_combo', { combo: comboOffer.map(o => o.name).join(' + ') }), color: '#8B5CF6' };
            } else if (ownedPets.length === 0) {
              tip = { emoji: '🎒', text: t('trade_journal.goals.tip_add_first'), color: '#F59E0B' };
            } else if (petVal > 0 && bestOwnedValue > 0 && bestOwnedValue < petVal * 0.3) {
              tip = { emoji: '📈', text: t('trade_journal.goals.tip_keep_trading'), color: '#F59E0B' };
            } else if (petVal > 0 && bestOwnedValue >= petVal * 0.3) {
              tip = { emoji: '💪', text: t('trade_journal.goals.tip_getting_closer'), color: '#3B82F6' };
            }

            // ── Demand label for display ──
            const hot = getHotStatus(pet.name, analyticsMaps.hotMap);
            const demandLabel = demandScore >= 7
              ? { text: t('trade_journal.goals.demand_high'), color: '#EF4444' }
              : demandScore >= 4
                ? { text: t('trade_journal.goals.demand_mid'), color: '#F59E0B' }
                : hot?.isHot
                  ? { text: `📈 +${hot.pct}%`, color: '#10B981' }
                  : demandScore > 0
                    ? { text: t('trade_journal.goals.demand_low'), color: '#94a3b8' }
                    : null;

            return (
              <View key={`wish-${pet.name}-${index}`}
                style={{
                  backgroundColor: cardBg,
                  borderRadius: 14,
                  padding: 12,
                  marginBottom: 8,
                  borderLeftWidth: 3,
                  borderLeftColor: difficulty.color,
                }}
              >
                {/* Row: Image + Info + Delete */}
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  {/* Compact pet image */}
                  <Image resizeMethod="resize"
                    source={{ uri: getImgUrl(pet.imageUrl || pet.image) }}
                    style={{ width: 42, height: 42, borderRadius: 12, backgroundColor: isDarkMode ? '#0f172a' : '#f1f5f9' }}
                    resizeMode="contain"
                  />

                  {/* Name + pills row */}
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 14, fontWeight: '700', color: textColor }} numberOfLines={1}>{pet.name}</Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 3, flexWrap: 'wrap' }}>
                      {petVal > 0 && (
                        <View style={{ backgroundColor: isDarkMode ? '#1e3a5f' : '#EFF6FF', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 }}>
                          <Text style={{ fontSize: 9, fontWeight: '700', color: '#3B82F6' }}>🏷️ {formatPlain(petVal)}</Text>
                        </View>
                      )}
                      <View style={{ backgroundColor: difficulty.bg, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 }}>
                        <Text style={{ fontSize: 9, fontWeight: '700', color: difficulty.color }}>{difficulty.emoji} {difficulty.label}</Text>
                      </View>
                      {demandLabel && (
                        <View style={{ backgroundColor: isDarkMode ? '#1e293b' : '#f8fafc', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 }}>
                          <Text style={{ fontSize: 9, fontWeight: '600', color: demandLabel.color }}>{demandLabel.text}</Text>
                        </View>
                      )}
                    </View>
                  </View>

                  {/* Toggle available for trade */}
                  <TouchableOpacity
                    onPress={() => toggleAvailableForTrade(index, 'wishlist')}
                    style={{
                      marginRight: 4,
                      backgroundColor: pet.availableForTrade
                        ? (isDarkMode ? '#10B98120' : '#D1FAE5')
                        : (isDarkMode ? '#F59E0B20' : '#FEF3C7'),
                      borderRadius: 6,
                      borderWidth: 1,
                      borderColor: pet.availableForTrade ? '#10B981' : '#F59E0B',
                      paddingHorizontal: 8,
                      paddingVertical: 4,
                    }}
                  >
                    <Text style={{
                      fontSize: 10,
                      fontWeight: '800',
                      color: pet.availableForTrade ? '#10B981' : '#D97706',
                    }}>
                      {pet.availableForTrade ? t('trade_journal.goals.pill_trading') : t('trade_journal.goals.pill_private')}
                    </Text>
                  </TouchableOpacity>
                  {/* Delete */}
                  <TouchableOpacity onPress={() => removeWishlistPet(index)} style={{ padding: 4 }}>
                    <FontAwesome name="xmark" size={12} color="#cbd5e1" />
                  </TouchableOpacity>
                </View>

                {/* Thin progress bar — no labels, just visual */}
                {petVal > 0 && ownedPets.length > 0 && (
                  <View style={{ marginTop: 8, borderRadius: 3, height: 4, backgroundColor: isDarkMode ? '#0f172a' : '#e2e8f0', overflow: 'hidden' }}>
                    <View style={{
                      width: `${Math.max(3, Math.round(progress * 100))}%`,
                      height: 4,
                      borderRadius: 3,
                      backgroundColor: canAfford ? '#10B981' : progress >= 0.7 ? '#3B82F6' : '#94a3b8',
                    }} />
                  </View>
                )}

                {/* Compact tip — single line */}
                {tip && (
                  <Text style={{ fontSize: 10, color: tip.color, fontWeight: '600', marginTop: 6 }}>
                    {tip.emoji} {tip.text}
                  </Text>
                )}
              </View>
            );
          })
        )}

        {wishlistPets.length > 0 && (
          <TouchableOpacity style={styles.clearHistoryBtn} onPress={clearWishlistPets}>
            <Text style={styles.clearHistoryText}>
              {t('trade_journal.goals.clear_wishlist', { defaultValue: '🗑 Clear wishlist' })}
            </Text>
          </TouchableOpacity>
        )}
      </ScrollView>
    );
  };

  // ════════════════════════════════════════════════
  // TAB 3: TIMELINE (Logged / completed trades)
  // ════════════════════════════════════════════════
  // ── Delete single history item ──
  const deleteHistoryItem = useCallback((item) => {
    Alert.alert(t('trade_journal.alerts.delete_trade_title'), t('trade_journal.timeline.delete_msg', { defaultValue: 'This will remove this trade record.' }), [
      { text: t('trade_journal.alerts.cancel'), style: 'cancel' },
      {
        text: t('trade_journal.alerts.delete'), style: 'destructive',
        onPress: async () => {
          try {
            if (db && uid && item.id) {
              await remove(ref(db, `tradeJournal/${uid}/${item.id}`));
            }
            setHistory(prev => prev.filter(h => h.id !== item.id));
            // Decrement stats
            const gv = (item.gave || []).reduce((s, p) => s + (Number(p.value) || 0), 0) || Number(item.gaveValue) || 0;
            const gtv = (item.got || []).reduce((s, p) => s + (Number(p.value) || 0), 0) || Number(item.gotValue) || 0;
            updateTradeStats(item.result, gv, gtv, -1);
          } catch {
            Alert.alert(t('trade_journal.alerts.error'), t('trade_journal.alerts.could_not_delete'));
          }
        },
      },
    ]);
  }, [db, uid, updateTradeStats, t]);

  const renderTimelineItem = useCallback(({ item }) => {
    const meta = RESULT_META[item.result] || RESULT_META.fair;
    const gaveItems = item.gave || [];
    const gotItems = item.got || [];
    const gaveVal = item.gaveValue || gaveItems.reduce((s, p) => s + (Number(p.value) || 0), 0);
    const gotVal = item.gotValue || gotItems.reduce((s, p) => s + (Number(p.value) || 0), 0);
    const netVal = gotVal - gaveVal;

    // Format date
    let dateStr = '';
    if (item.completedAt) {
      try {
        const d = typeof item.completedAt === 'object' && item.completedAt.toDate
          ? item.completedAt.toDate()
          : new Date(typeof item.completedAt === 'number' ? item.completedAt : item.completedAt);
        if (!isNaN(d.getTime())) {
          const now = new Date();
          const diffMs = now - d;
          const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
          if (diffDays === 0) dateStr = t('trade_journal.timeline.today');
          else if (diffDays === 1) dateStr = t('trade_journal.timeline.yesterday');
          else if (diffDays < 7) dateStr = t('trade_journal.timeline.days_ago', { count: diffDays });
          else dateStr = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        }
      } catch {}
    }

    return (
      <View style={[styles.tlCard, { backgroundColor: cardBg }]}>
        <View style={styles.tlDotWrap}>
          <View style={[styles.tlDot, { backgroundColor: meta.color }]} />
          <View style={styles.tlLine} />
        </View>
        <View style={styles.tlContent}>
          {/* Date */}
          {dateStr ? (
            <Text style={[styles.tlDate, { color: subtextColor }]}>{dateStr}</Text>
          ) : null}

          {/* Result badge + net value + scam */}
          <View style={styles.tlBadgeRow}>
            <View style={[styles.tlResultBadge, { backgroundColor: meta.color + '20' }]}>
              <Text style={[styles.tlResultText, { color: meta.color }]}>
                {meta.emoji} {t(meta.label)}
              </Text>
            </View>
            {netVal !== 0 && (
              <View style={[styles.tlNetBadge, {
                backgroundColor: netVal >= 0 ? '#10B98115' : '#EF444415',
              }]}>
                <FontAwesome
                  name={netVal >= 0 ? 'arrow-trend-up' : 'arrow-trend-down'}
                  size={10}
                  color={netVal >= 0 ? '#10B981' : '#EF4444'}
                />
                <Text style={[styles.tlNetText, { color: netVal >= 0 ? '#10B981' : '#EF4444' }]}>
                  {netVal >= 0 ? '+' : ''}{formatValue(netVal)}
                </Text>
              </View>
            )}
            {item.didScam && (
              <View style={[styles.tlNetBadge, { backgroundColor: '#FEE2E2' }]}>
                <Text style={{ fontSize: 10, color: '#EF4444', fontWeight: '700' }}>⚠️ {t('trade_journal.timeline.scam')}</Text>
              </View>
            )}
          </View>

          {/* Pet images: Gave → Got */}
          <View style={styles.tlTradeVisual}>
            <View style={styles.tlSide}>
              <Text style={[styles.tlSideLabel, { color: '#EF4444' }]}>{t('trade_journal.timeline.i_gave')}</Text>
              <View style={[styles.tlPetBubbles, { flexWrap: 'wrap', gap: 4 }]}>
                {gaveItems.map((pet, i) => {
                  const demand = getDemandScore(pet.name, analyticsMaps.demandMap);
                  return (
                    <View key={`g-${i}`} style={{ alignItems: 'center' }}>
                      <Image resizeMethod="resize"
                        source={{ uri: getImgUrl(pet.image) }}
                        style={styles.tlPetImg}
                        resizeMode="contain"
                      />
                      {demand && demand.score >= 7 && (
                        <Text style={{ fontSize: 7, color: '#EF4444' }}>🔥{demand.label}</Text>
                      )}
                    </View>
                  );
                })}
              </View>
              {gaveVal > 0 && <Text style={[styles.tlValText, { color: '#EF4444' }]}>{formatValue(gaveVal)}</Text>}
            </View>

            <View style={styles.tlArrowWrap}>
              <FontAwesome name="arrow-right" size={12} color={subtextColor} />
            </View>

            <View style={[styles.tlSide, { alignItems: 'flex-end' }]}>
              <Text style={[styles.tlSideLabel, { color: '#10B981' }]}>{t('trade_journal.timeline.i_got')}</Text>
              <View style={[styles.tlPetBubbles, { justifyContent: 'flex-end', flexWrap: 'wrap', gap: 4 }]}>
                {gotItems.map((pet, i) => {
                  const demand = getDemandScore(pet.name, analyticsMaps.demandMap);
                  return (
                    <View key={`r-${i}`} style={{ alignItems: 'center' }}>
                      <Image resizeMethod="resize"
                        source={{ uri: getImgUrl(pet.image) }}
                        style={styles.tlPetImg}
                        resizeMode="contain"
                      />
                      {demand && demand.score >= 7 && (
                        <Text style={{ fontSize: 7, color: '#10B981' }}>🔥{demand.label}</Text>
                      )}
                    </View>
                  );
                })}
              </View>
              {gotVal > 0 && <Text style={[styles.tlValText, { color: '#10B981' }]}>{formatValue(gotVal)}</Text>}
            </View>
          </View>
          {/* Demand-aware trade analysis */}
          {(() => {
            let maxGaveDemand = 0, maxGotDemand = 0, gaveName = '', gotName = '';
            gaveItems.forEach(p => { const d = getDemandScore(p.name, analyticsMaps.demandMap); if (d && d.score > maxGaveDemand) { maxGaveDemand = d.score; gaveName = p.name; } });
            gotItems.forEach(p => { const d = getDemandScore(p.name, analyticsMaps.demandMap); if (d && d.score > maxGotDemand) { maxGotDemand = d.score; gotName = p.name; } });
            if (maxGotDemand >= 7 && maxGaveDemand < maxGotDemand) return (
              <View style={{ backgroundColor: '#10B98110', borderRadius: 6, padding: 6, marginTop: 6 }}>
                <Text style={{ fontSize: 10, color: '#10B981' }}>{t('trade_journal.timeline.smart_trade', { got: gotName, gotD: maxGotDemand })}</Text>
              </View>
            );
            if (maxGaveDemand >= 7 && maxGotDemand < maxGaveDemand) return (
              <View style={{ backgroundColor: '#F59E0B10', borderRadius: 6, padding: 6, marginTop: 6 }}>
                <Text style={{ fontSize: 10, color: '#F59E0B' }}>{t('trade_journal.timeline.bad_trade', { gave: gaveName, gaveD: maxGaveDemand })}</Text>
              </View>
            );
            if (maxGaveDemand >= 7 && maxGotDemand >= 7) return (
              <View style={{ backgroundColor: '#3B82F610', borderRadius: 6, padding: 6, marginTop: 6 }}>
                <Text style={{ fontSize: 10, color: '#3B82F6' }}>{t('trade_journal.timeline.fair_swap')}</Text>
              </View>
            );
            return null;
          })()}
          {/* Delete button */}
          <TouchableOpacity
            style={styles.cardDeleteBtn}
            onPress={() => deleteHistoryItem(item)}
            activeOpacity={0.7}
          >
            <FontAwesome name="trash-can" size={11} color="#EF4444" />
            <Text style={styles.cardDeleteText}>{t('trade_journal.timeline.delete')}</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }, [isDarkMode, cardBg, textColor, subtextColor, getImgUrl, deleteHistoryItem, analyticsMaps, t]);

  const renderTimeline = () => (
    <FlatList
      removeClippedSubviews={false}
      data={history}
      keyExtractor={(item, i) => item.id || `t-${i}`}
      contentContainerStyle={styles.listContent}
      renderItem={(props) => (
        <View>
          {renderTimelineItem(props)}
        </View>
      )}
      ListFooterComponent={
        hasMoreHistory && history.length > 0 ? (
          <TouchableOpacity
            style={[styles.loadMoreBtn, { backgroundColor: cardBg }]}
            onPress={async () => {
              setLoadingMore(true);
              await fetchHistory(true);
              setLoadingMore(false);
            }}
            activeOpacity={0.7}
            disabled={loadingMore}
          >
            {loadingMore ? (
              <ActivityIndicator size="small" color={textColor} />
            ) : (
              <Text style={[styles.loadMoreText, { color: textColor }]}>{t('trade_journal.timeline.load_more')}</Text>
            )}
          </TouchableOpacity>
        ) : null
      }
      ListHeaderComponent={stats ? (
        <View style={{ marginBottom: 12 }}>
          {/* ── Bar Chart: Win / Fair / Loss Distribution ── */}
          <View style={[styles.statsCard, { backgroundColor: cardBg }]}>
            <Text style={[styles.statsCardTitle, { color: textColor }]}>{t('trade_journal.timeline.trade_results')}</Text>
            <View style={styles.barChartWrap}>
              {stats.wins > 0 && (
                <View style={[styles.barSegment, { flex: stats.wins, backgroundColor: '#10B981', borderTopLeftRadius: 8, borderBottomLeftRadius: 8, borderTopRightRadius: stats.fairs === 0 && stats.losses === 0 ? 8 : 0, borderBottomRightRadius: stats.fairs === 0 && stats.losses === 0 ? 8 : 0 }]}>
                  <Text style={styles.barSegmentText}>{stats.wins}</Text>
                </View>
              )}
              {stats.fairs > 0 && (
                <View style={[styles.barSegment, { flex: stats.fairs, backgroundColor: '#F59E0B', borderTopLeftRadius: stats.wins === 0 ? 8 : 0, borderBottomLeftRadius: stats.wins === 0 ? 8 : 0, borderTopRightRadius: stats.losses === 0 ? 8 : 0, borderBottomRightRadius: stats.losses === 0 ? 8 : 0 }]}>
                  <Text style={styles.barSegmentText}>{stats.fairs}</Text>
                </View>
              )}
              {stats.losses > 0 && (
                <View style={[styles.barSegment, { flex: stats.losses, backgroundColor: '#EF4444', borderTopRightRadius: 8, borderBottomRightRadius: 8, borderTopLeftRadius: stats.wins === 0 && stats.fairs === 0 ? 8 : 0, borderBottomLeftRadius: stats.wins === 0 && stats.fairs === 0 ? 8 : 0 }]}>
                  <Text style={styles.barSegmentText}>{stats.losses}</Text>
                </View>
              )}
            </View>
            <View style={styles.barLegend}>
              <View style={styles.legendItem}>
                <View style={[styles.legendDot, { backgroundColor: '#10B981' }]} />
                <Text style={[styles.legendText, { color: subtextColor }]}>{t('trade_journal.timeline.win')}</Text>
              </View>
              <View style={styles.legendItem}>
                <View style={[styles.legendDot, { backgroundColor: '#F59E0B' }]} />
                <Text style={[styles.legendText, { color: subtextColor }]}>{t('trade_journal.timeline.fair')}</Text>
              </View>
              <View style={styles.legendItem}>
                <View style={[styles.legendDot, { backgroundColor: '#EF4444' }]} />
                <Text style={[styles.legendText, { color: subtextColor }]}>{t('trade_journal.timeline.loss')}</Text>
              </View>
            </View>
          </View>

          {/* ── Quick Stats Grid ── */}
          <View style={styles.statsGridRow}>
            <View style={[styles.statsGridItem, { backgroundColor: cardBg }]}>
              <Text style={{ fontSize: 20 }}>📦</Text>
              <Text style={[styles.statsGridValue, { color: textColor }]}>{stats.total}</Text>
              <Text style={[styles.statsGridLabel, { color: subtextColor }]}>{t('trade_journal.timeline.total_trades')}</Text>
            </View>
            <View style={[styles.statsGridItem, { backgroundColor: cardBg }]}>
              <Text style={{ fontSize: 20 }}>🏆</Text>
              <Text style={[styles.statsGridValue, { color: '#10B981' }]}>{stats.winRate}%</Text>
              <Text style={[styles.statsGridLabel, { color: subtextColor }]}>{t('trade_journal.timeline.win_rate')}</Text>
            </View>
            <View style={[styles.statsGridItem, { backgroundColor: cardBg }]}>
              <Text style={{ fontSize: 20 }}>{stats.netValue >= 0 ? '📈' : '📉'}</Text>
              <Text style={[styles.statsGridValue, { color: stats.netValue >= 0 ? '#10B981' : '#EF4444' }]}>
                {stats.netValue >= 0 ? '+' : ''}{formatValue(stats.netValue)}
              </Text>
              <Text style={[styles.statsGridLabel, { color: subtextColor }]}>{t('trade_journal.timeline.net_value')}</Text>
            </View>
          </View>

          {/* ── Demand Insight ── */}
          {(() => {
            let gotHighDemand = 0, gaveHighDemand = 0;
            history.forEach(h => {
              (h.got || []).forEach(p => { const d = getDemandScore(p.name, analyticsMaps.demandMap); if (d && d.score >= 7) gotHighDemand++; });
              (h.gave || []).forEach(p => { const d = getDemandScore(p.name, analyticsMaps.demandMap); if (d && d.score >= 7) gaveHighDemand++; });
            });
            if (gotHighDemand > gaveHighDemand && gotHighDemand >= 2) return (
              <View style={{ paddingHorizontal: 4, marginBottom: 8 }}>
                <View style={[styles.statsGridItem, { backgroundColor: cardBg }]}>
                  <Text style={{ fontSize: 12, color: '#10B981', fontWeight: '600', textAlign: 'center' }}>{t('trade_journal.timeline.smart_trader')}</Text>
                </View>
              </View>
            );
            if (gaveHighDemand > gotHighDemand && gaveHighDemand >= 2) return (
              <View style={{ paddingHorizontal: 4, marginBottom: 8 }}>
                <View style={[styles.statsGridItem, { backgroundColor: cardBg }]}>
                  <Text style={{ fontSize: 12, color: '#F59E0B', fontWeight: '600', textAlign: 'center' }}>{t('trade_journal.timeline.generous_trader')}</Text>
                </View>
              </View>
            );
            return null;
          })()}

          {/* ── Clear History ── */}
          <TouchableOpacity
            style={styles.clearHistoryBtn}
            onPress={clearHistory}
            activeOpacity={0.7}
          >
            <FontAwesome name="trash-can" size={12} color="#EF4444" />
            <Text style={styles.clearHistoryText}>{t('trade_journal.timeline.clear_history')}</Text>
          </TouchableOpacity>
        </View>
      ) : null}
      ListEmptyComponent={
        <View style={styles.emptyWrap}>
          <Text style={{ fontSize: 40 }}>📈</Text>
          <Text style={[styles.emptyTitle, { color: textColor }]}>{t('trade_journal.timeline.empty_title')}</Text>
          <Text style={[styles.emptySub, { color: subtextColor }]}>
            {t('trade_journal.timeline.empty_sub')}
          </Text>
        </View>
      }
    />
  );

  if (!visible) return null;

  return (
    <>
      <View style={[styles.container, { backgroundColor: bg }]}>
        {/* Tabs — pill style */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={[styles.tabScroll, { borderBottomColor: isDarkMode ? '#1e293b' : '#f0f0f0' }]}
          contentContainerStyle={styles.tabBar}
        >
          {TABS.map(tabItem => {
            const isActive = tab === tabItem.key;
            const color = TAB_COLORS[tabItem.key] || '#3B82F6';
            return (
              <TouchableOpacity
                key={tabItem.key}
                style={[styles.tabPill, isActive && { backgroundColor: color + '20' }]}
                onPress={() => setTab(tabItem.key)}
                activeOpacity={0.8}
              >
                <FontAwesome name={tabItem.icon} size={11}
                  color={isActive ? color : subtextColor}
                  solid={isActive}
                />
                <Text style={[
                  styles.tabPillText,
                  { color: subtextColor },
                  isActive && { color, fontWeight: '800' },
                ]}>
                  {t(tabItem.label)}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {/* Content */}
        {loading ? (
          <View style={styles.loadingWrap}>
            <ActivityIndicator size="large" color="#3B82F6" />
          </View>
        ) : (
          <>
            {tab === 'pets' && renderMyPets()}
            {tab === 'goals' && renderGoals()}
            {tab === 'timeline' && renderTimeline()}
          </>
        )}

        {/* "Removed · Undo" — a few seconds after a removal */}
        {!loading && tab === 'pets' && undo && (
          <View style={styles.undoBar}>
            <Text style={styles.undoText} numberOfLines={1}>
              {t('trade_journal.my_pets.removed', { count: undo.count })}
            </Text>
            <TouchableOpacity onPress={doUndo} hitSlop={10}>
              <Text style={styles.undoBtn}>{t('trade_journal.my_pets.undo', { defaultValue: 'Undo' })}</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Bulk action bar — outside the ScrollView so it's always visible */}
        {!loading && tab === 'pets' && selectMode && (() => {
          const count = selectedIdx.size;
          const none = count === 0;
          const barBorder = isDarkMode ? '#1e293b' : '#e2e8f0';
          // With no banner below, the bar itself must clear the system nav.
          const barPadBottom = localState?.isPro ? 10 + insets.bottom : 10;
          const actions = [
            {
              key: 'trade',
              icon: 'circle-check',
              label: t('trade_journal.my_pets.bulk_for_trade', { defaultValue: 'For Trade' }),
              color: '#10B981',
              bg: '#10B98120',
              fg: '#10B981',
              onPress: () => bulkSetForTrade(true),
            },
            {
              key: 'private',
              icon: 'lock',
              label: t('trade_journal.my_pets.bulk_private', { defaultValue: 'Private' }),
              color: '#D97706',
              bg: '#D9770620',
              fg: '#D97706',
              onPress: () => bulkSetForTrade(false),
            },
            {
              key: 'remove',
              icon: 'trash-can',
              label: t('trade_journal.my_pets.bulk_remove', { defaultValue: 'Remove' }),
              color: '#EF4444',
              bg: '#EF4444',
              fg: '#fff',
              onPress: bulkRemove,
            },
          ];
          return (
            <View style={[
              styles.selectBar,
              { backgroundColor: cardBg, borderTopColor: barBorder, paddingBottom: barPadBottom },
            ]}>
              <Text style={[styles.selectBarCount, { color: none ? subtextColor : textColor }]} numberOfLines={1}>
                {none
                  ? t('trade_journal.my_pets.select_hint', { defaultValue: 'Tap pets to select them' })
                  : t('trade_journal.my_pets.selected_count', { count, defaultValue: '{{count}} selected' })}
              </Text>
              <View style={styles.selectBarActions}>
                {actions.map(a => (
                  <TouchableOpacity
                    key={a.key}
                    disabled={none}
                    onPress={a.onPress}
                    activeOpacity={0.7}
                    style={[
                      styles.selectBarBtn,
                      { borderColor: a.color, backgroundColor: a.bg },
                      none && styles.selectBarBtnDisabled,
                    ]}
                  >
                    <FontAwesome name={a.icon} solid size={11} color={a.fg} />
                    <Text style={[styles.selectBarBtnText, { color: a.fg }]} numberOfLines={1}>
                      {a.label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          );
        })()}

        {/* Sticky Banner Ad (outside tab content) — pad bottom for system nav */}
        {!localState?.isPro && (
          <View style={{ paddingBottom: insets.bottom }}>
            <BannerAdComponent collapsible />
          </View>
        )}
      </View>

      {/* Own profile viewer */}
      <ProfileBottomDrawer
        isVisible={showMyProfile}
        toggleModal={() => setShowMyProfile(false)}
        startChat={null}
        selectedUser={{
          senderId: user?.id,
          sender: user?.displayName || t('trade_journal.my_pets.you', { defaultValue: 'You' }),
          avatar: user?.avatar || null,
        }}
        isOnline={true}
        bannedUsers={[]}
      />

      {/* Pet Picker Modal */}
      <TradeScannerModal
        mode="inventory"
        visible={petScanOpen}
        onClose={() => setPetScanOpen(false)}
        onApply={addScannedPets}
        records={scanRecords}
        maxPerSide={60}
        isDarkMode={isDarkMode}
        imageFor={scanImageFor}
        valueFor={scanValueFor}
        verdictFor={() => 'fair'}
        formatValue={formatValue}
        tester={!!(user?.admin || user?.isModerator || user?.isBabyMod)}
      />
      <PetModal
        fromSetting={true}
        visible={showPetPicker}
        owned={petPickerMode === 'owned'}
        ownedPets={ownedPets}
        setOwnedPets={setOwnedPets}
        wishlistPets={wishlistPets}
        setWishlistPets={setWishlistPets}
        onClose={() => setShowPetPicker(false)}
      />
    </>
  );
};

// ══════════════════════════════════════
// STYLES
// ══════════════════════════════════════
const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingHorizontal: 20, paddingTop: 16, paddingBottom: 12, borderBottomWidth: 1,
  },
  title: { fontSize: 22, fontWeight: '800' },
  tabScroll: { flexGrow: 0, flexShrink: 0, borderBottomWidth: 1 },
  tabBar: { flexDirection: 'row', paddingHorizontal: 8, paddingVertical: 8, gap: 4, alignItems: 'center' },
  tabPill: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    paddingVertical: 7, paddingHorizontal: 14, borderRadius: 20, gap: 6,
  },
  tabPillText: { fontSize: 11, fontWeight: '700' },
  listContent: { padding: 16, paddingBottom: 100 },
  loadingWrap: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  // Hero
  heroCard: { borderRadius: 16, padding: 20, alignItems: 'center', marginBottom: 12 },
  heroLabel: { fontSize: 10, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 4 },
  heroValue: { fontSize: 36, fontWeight: '900', letterSpacing: -1 },
  heroSub: { fontSize: 12, marginTop: 4 },
  heroSubRow: { flexDirection: 'row', marginTop: 14 },
  heroSubItem: { flex: 1, alignItems: 'center' },
  heroSubDivider: { width: 1, marginVertical: 2 },
  heroSubLabel: { fontSize: 10, fontWeight: '600', marginBottom: 2 },
  heroSubVal: { fontSize: 16, fontWeight: '800' },
  // Add pet
  addPetBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    paddingVertical: 12, borderRadius: 12, marginBottom: 14,
    borderWidth: 1, borderColor: 'rgba(0,0,0,0.08)', borderStyle: 'dashed',
  },
  addPetText: { fontSize: 14, fontWeight: '600' },
  addPetRow: { flexDirection: 'row', gap: 8 },
  addPetHalf: { flex: 1, paddingHorizontal: 6 },
  // Pets grid
  petsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  petsRow: { gap: 8, marginBottom: 8 },
  searchBox: {
    flexDirection: 'row', alignItems: 'center', borderRadius: 10,
    paddingHorizontal: 10, height: 36, marginBottom: 8,
  },
  sortChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14 },
  sortChipText: { fontSize: 11, fontWeight: '600' },
  filterPanel: { marginTop: 8, borderRadius: 12, padding: 10, gap: 10 },
  filterGroup: { gap: 6 },
  filterGroupTitle: { fontSize: 10, fontWeight: '800', letterSpacing: 0.6, textTransform: 'uppercase' },
  filterChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  filterChip: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14, borderWidth: 1,
  },
  filterChipText: { fontSize: 11, fontWeight: '700' },
  filterSummary: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 8 },
  filterSummaryText: { fontSize: 11, fontWeight: '600' },
  filterClearText: { fontSize: 11, fontWeight: '800', color: '#3B82F6' },
  undoBar: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    marginHorizontal: 12, marginBottom: 8, paddingHorizontal: 14, paddingVertical: 10,
    borderRadius: 12, backgroundColor: '#1F2937',
  },
  undoText: { flex: 1, color: '#F9FAFB', fontSize: 13, fontWeight: '600' },
  undoBtn: { color: '#60A5FA', fontSize: 13, fontWeight: '900', textTransform: 'uppercase' },
  petCard: {
    width: PET_CARD_SIZE, alignItems: 'center', padding: 10, borderRadius: 12,
  },
  petImage: { width: 44, height: 44, borderRadius: 8, marginBottom: 4 },
  petRemoveBtn: {
    position: 'absolute', top: 2, right: 2, zIndex: 1,
    width: 18, height: 18, borderRadius: 9,
    backgroundColor: 'rgba(239,68,68,0.85)', alignItems: 'center', justifyContent: 'center',
  },
  petRemoveText: { color: '#FFF', fontSize: 10, fontWeight: '700' },
  petName: { fontSize: 10, fontWeight: '600', textAlign: 'center' },
  petValue: { fontSize: 9, fontWeight: '500', marginTop: 1 },
  tradeBadge: { position: 'absolute', top: 4, left: 4 },
  tradeBadgeRight: { position: 'absolute', top: 4, right: 4 },
  tradeBadgeText: { fontSize: 10 },
  // Bulk select
  selectToggle: {
    marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingHorizontal: 10, paddingVertical: 4, borderRadius: 14,
    borderWidth: 1, borderColor: '#3B82F6',
  },
  selectToggleActive: { backgroundColor: '#3B82F6' },
  selectToggleText: { fontSize: 11, fontWeight: '700', color: '#3B82F6' },
  selectToggleTextActive: { color: '#fff' },
  selectChipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 },
  selectChip: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14, borderWidth: 1,
  },
  selectChipText: { fontSize: 11, fontWeight: '700' },
  petCardSelectable: { borderWidth: 2, borderColor: 'transparent' },
  petCardSelected: { borderColor: '#3B82F6' },
  petSelectBadge: { position: 'absolute', top: 4, left: 4, zIndex: 1 },
  selectBar: {
    paddingHorizontal: 16, paddingTop: 10, borderTopWidth: 1,
  },
  selectBarCount: { fontSize: 12, fontWeight: '700', marginBottom: 8 },
  selectBarActions: { flexDirection: 'row', gap: 8 },
  selectBarBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5,
    paddingVertical: 9, paddingHorizontal: 6, borderRadius: 10, borderWidth: 1,
  },
  selectBarBtnText: { fontSize: 12, fontWeight: '700', flexShrink: 1 },
  selectBarBtnDisabled: { opacity: 0.4 },
  // Goals
  goalCard: { borderRadius: 16, padding: 16, marginBottom: 12, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.06, shadowRadius: 8, elevation: 2 },
  goalHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 10 },
  goalImage: { width: 40, height: 40, borderRadius: 8 },
  goalName: { fontSize: 14, fontWeight: '700' },
  goalValue: { fontSize: 11 },
  affordBadge: { backgroundColor: '#D1FAE5', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  affordText: { color: '#10B981', fontSize: 11, fontWeight: '700' },
  goalDeleteBtn: { padding: 6, marginLeft: 4 },
  progressBg: { height: 8, borderRadius: 4, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 4 },
  progressText: { fontSize: 11, marginTop: 4 },
  // Stats dashboard (History header)
  statsCard: { borderRadius: 14, padding: 14, marginBottom: 10 },
  statsCardTitle: { fontSize: 14, fontWeight: '700', marginBottom: 10 },
  barChartWrap: { flexDirection: 'row', height: 28, borderRadius: 8, overflow: 'hidden', gap: 2 },
  barSegment: { alignItems: 'center', justifyContent: 'center', minWidth: 24 },
  barSegmentText: { color: '#FFF', fontSize: 11, fontWeight: '800' },
  barLegend: { flexDirection: 'row', justifyContent: 'center', gap: 16, marginTop: 8 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  legendDot: { width: 8, height: 8, borderRadius: 4 },
  legendText: { fontSize: 11, fontWeight: '500' },
  statsGridRow: { flexDirection: 'row', gap: 8, marginBottom: 8 },
  statsGridItem: { flex: 1, alignItems: 'center', padding: 12, borderRadius: 12 },
  statsGridValue: { fontSize: 18, fontWeight: '800', marginTop: 4 },
  statsGridLabel: { fontSize: 10, fontWeight: '500', marginTop: 2 },
  // Date on trade card
  tlDate: { fontSize: 10, fontWeight: '600', marginBottom: 4 },
  // Clear history
  clearHistoryBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingVertical: 8, marginTop: 4,
  },
  clearHistoryText: { fontSize: 12, fontWeight: '600', color: '#EF4444' },
  // Per-item delete inside card
  cardDeleteBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 4,
    paddingTop: 4, marginTop: 4,
  },
  cardDeleteText: { fontSize: 11, fontWeight: '600', color: '#EF4444' },
  // Load more
  loadMoreBtn: {
    alignItems: 'center', paddingVertical: 12, borderRadius: 12, marginTop: 8,
  },
  loadMoreText: { fontSize: 13, fontWeight: '700' },
  // Active trade card
  activeCard: { borderRadius: 14, padding: 14, marginBottom: 12 },
  completionOptions: { flexDirection: 'row', gap: 8, marginTop: 12 },
  completeAsIsBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingVertical: 10, borderRadius: 10,
  },
  completeAsIsText: { fontSize: 12, fontWeight: '700' },
  editItemsBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: 'rgba(0,0,0,0.08)',
  },
  editItemsText: { fontSize: 12, fontWeight: '600' },
  editHint: { fontSize: 10, textAlign: 'center', marginTop: 8, fontStyle: 'italic' },
  rateTitle: { fontSize: 12, fontWeight: '600', marginBottom: 6 },
  addItemBubble: {
    width: 36, height: 36, borderRadius: 18,
    borderWidth: 2, borderColor: 'rgba(0,0,0,0.1)', borderStyle: 'dashed',
    justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(255,255,255,0.5)',
  },
  // Rating
  ratingRow: { flexDirection: 'row', gap: 6, marginTop: 8 },
  ratingPill: {
    flex: 1, alignItems: 'center', gap: 2, paddingVertical: 6, borderRadius: 8, borderWidth: 1.5,
  },
  ratingLabel: { fontSize: 10, fontWeight: '600' },
  completeBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    backgroundColor: '#3B82F6', paddingVertical: 8, borderRadius: 8, marginTop: 10,
  },
  completeBtnText: { color: '#FFF', fontSize: 12, fontWeight: '700' },
  cancelBtn: { flex: 1, paddingVertical: 8, alignItems: 'center', borderRadius: 8 },
  confirmBtn: { flex: 2, paddingVertical: 8, alignItems: 'center', borderRadius: 8 },
  confirmBtnText: { color: '#FFF', fontSize: 12, fontWeight: '700' },
  // Stats
  statsGrid: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  statCard: { flex: 1, alignItems: 'center', padding: 14, borderRadius: 12 },
  statNumber: { fontSize: 20, fontWeight: '800', marginTop: 4 },
  statLabel: { fontSize: 10, fontWeight: '600', marginTop: 2 },
  breakdownCard: { borderRadius: 12, padding: 14 },
  breakdownTitle: { fontSize: 13, fontWeight: '700', marginBottom: 10 },
  breakdownBar: { flexDirection: 'row', height: 10, borderRadius: 6, overflow: 'hidden', marginBottom: 10 },
  barSeg: { height: '100%' },
  legendRow: { flexDirection: 'row', justifyContent: 'space-around' },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  legendDot: { width: 8, height: 8, borderRadius: 4 },
  legendText: { fontSize: 11, fontWeight: '600' },
  // Timeline styles
  tlCard: {
    flexDirection: 'row', marginBottom: 4, paddingBottom: 4,
  },
  tlDotWrap: { width: 24, alignItems: 'center', paddingTop: 14 },
  tlDot: { width: 10, height: 10, borderRadius: 5, zIndex: 1 },
  tlLine: {
    width: 2, flex: 1, backgroundColor: 'rgba(148,163,184,0.2)', marginTop: 2,
  },
  tlContent: {
    flex: 1, borderRadius: 14, padding: 14, marginLeft: 6,
  },
  tlBadgeRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  tlResultBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 },
  tlResultText: { fontSize: 12, fontWeight: '700' },
  tlNetBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6,
  },
  tlNetText: { fontSize: 11, fontWeight: '700' },
  tlTradeVisual: { flexDirection: 'row', alignItems: 'center' },
  tlSide: { flex: 1 },
  tlSideLabel: { fontSize: 8, fontWeight: '800', letterSpacing: 0.8, marginBottom: 4 },
  tlPetBubbles: { flexDirection: 'row', alignItems: 'center' },
  tlPetImg: {
    width: 36, height: 36, borderRadius: 18,
    borderWidth: 2, borderColor: 'rgba(255,255,255,0.8)',
    backgroundColor: '#f1f5f9',
  },
  tlPetMore: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: '#334155', justifyContent: 'center', alignItems: 'center',
    borderWidth: 2, borderColor: 'rgba(255,255,255,0.8)',
  },
  tlPetMoreText: { color: '#FFF', fontSize: 10, fontWeight: '700' },
  tlValText: { fontSize: 11, fontWeight: '700', marginTop: 4 },
  tlArrowWrap: { width: 30, alignItems: 'center' },
  tlNoItems: { fontSize: 16 },
  // Empty
  emptyWrap: { alignItems: 'center', paddingTop: 50 },
  emptyTitle: { fontSize: 16, fontWeight: '700', marginTop: 8 },
  emptySub: { fontSize: 13, marginTop: 4, textAlign: 'center', paddingHorizontal: 40 },
  // Bottom
  bottomBar: {
    position: 'absolute', bottom: 0, left: 0, right: 0,
    padding: 16, paddingBottom: 34, borderTopWidth: 1,
  },
  logNewBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    backgroundColor: '#3B82F6', paddingVertical: 14, borderRadius: 12,
  },
  logNewBtnText: { color: '#FFF', fontSize: 15, fontWeight: '700' },
});

export default React.memo(TradeJournal);
