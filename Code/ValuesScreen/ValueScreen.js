import useValueSearchTelemetry from '../Helper/useValueSearchTelemetry';
import CatalogStatus from '../Helper/CatalogStatus';
import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  TextInput,
  Image,
  FlatList,
  Modal,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import { debounce } from '../Helper/debounce';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import config from '../Helper/Environment';
import { getThemeColors } from '../Helper/themeColors';
import { useGlobalState } from '../GlobelStats';
import { useHaptic } from '../Helper/HepticFeedBack';
import { useLocalState } from '../LocalGlobelStats';
import {
  VALUE_SOURCE,
  VALUE_UNIT,
  DEFAULT_VALUE_SOURCE,
  SOURCE_LABEL,
  valueOf,
  categoriesFor,
  resolveItemImage,
} from '../Helper/valueSources';
import { useTranslation } from 'react-i18next';
import { ref, update } from '@react-native-firebase/database';
import { Menu, MenuOption, MenuOptions, MenuTrigger } from 'react-native-popup-menu';
import BannerAdComponent from '../Ads/bannerAds';
import ScreenBottomBanner from '../Ads/ScreenBottomBanner';
import { handleBloxFruit, handleadoptme } from '../SettingScreen/settinghelper';
import { showSuccessMessage, showErrorMessage } from '../Helper/MessageHelper';
import { isMatch } from '../Helper/searchHelper';
import { useAliasVersion, correctQuery, tabFallbackOn, useSearchConfigVersion } from '../Helper/itemSearch';
import SearchCorrection from '../Helper/SearchCorrection';
import { reportSearchResults, reportSearchPick } from '../Helper/searchTelemetry';
import SearchEmptyState from '../Helper/SearchEmptyState';
import { fetchAnalyticsData, getDemandScore, getHotStatus, getMarket } from '../Helper/analyticsDataHelper';
import { useNavigation } from '@react-navigation/native';
import ValueHistoryModal from './ValueHistoryModal';
import { prefetchHistoryIndex } from '../Helper/valueHistoryHelper';
import { trackGrowthEvent } from '../Helper/growthAnalytics';
import MyValueChangesCard from './MyValueChangesCard';


const VALUE_TYPES = ['D', 'N', 'M'];
const MODIFIERS = ['F', 'R'];


// const CATEGORY_FILTERS = ['PETS', 'EGGS', 'VEHICLES', 'PET WEAR', 'OTHER'];

// Rarity color mapping for badges
const RARITY_COLORS = {
  common: '#95a5a6',
  uncommon: '#2ecc71',
  rare: '#3498db',
  'ultra-rare': '#9b59b6',
  legendary: '#f39c12',
  premium: '#e74c3c',
  event: '#e91e63',
};
// Both value feeds spell it 'ultra rare'; the palette and the `rarities.*`
// translation keys use 'ultra-rare'.
const rarityKey = (rarity) => String(rarity || '').toLowerCase().trim().replace(/[\s_]+/g, '-');
const getRarityColor = (rarity) => {
  if (!rarity) return '#888';
  return RARITY_COLORS[rarityKey(rarity)] || '#888';
};

const ItemBadge = React.memo(({ type, style, styles }) => (
  <Text style={[styles.itemBadge, style]}>{type}</Text>
));

const BadgeButton = React.memo(({ badge, isActive, onPress, styles }) => {
  let activeColor;
  if (badge === 'M') {
    activeColor = '#9b59b6'; // Purple for Mega
  } else if (badge === 'N') {
    activeColor = '#2ecc71'; // Green for Neon
  } else if (badge === 'D') {
    activeColor = '#D93A3A'; // Default red
  } else if (badge === 'F') {
    activeColor = '#3498db'; // Blue for Fly
  } else if (badge === 'R') {
    activeColor = '#e74c3c'; // Red for Ride
  }

  return (
    <TouchableOpacity
      onPress={() => onPress(badge)}
      style={[
        styles.badgeButton,
        isActive && [styles.badgeButtonActive, { backgroundColor: activeColor }]
      ]}
    >
      <Text style={[styles.badgeButtonText, isActive && styles.badgeButtonTextActive]}>
        {badge}
      </Text>
    </TouchableOpacity>
  );
});

// Global variant toggles for the chat/trade pet picker. One tap re-prices the
// whole search result as Neon / Mega / Fly / Ride instead of making the user
// tap badges pet by pet. Colors match the per-item badges below.
const VARIANT_TOGGLES = [
  { badge: 'N', color: '#2ecc71', labelKey: 'value.variant_neon', fallback: 'Neon' },
  { badge: 'M', color: '#9b59b6', labelKey: 'value.variant_mega', fallback: 'Mega' },
  { badge: 'F', color: '#3498db', labelKey: 'value.variant_fly', fallback: 'Fly' },
  { badge: 'R', color: '#e74c3c', labelKey: 'value.variant_ride', fallback: 'Ride' },
];

const VariantToggle = React.memo(({ badge, color, label, isActive, onPress, styles }) => (
  <TouchableOpacity
    style={[styles.variantToggleBtn, isActive && { backgroundColor: color, borderColor: color }]}
    onPress={() => onPress(badge)}
    activeOpacity={0.8}
  >
    <Text style={[styles.variantToggleText, isActive && styles.variantToggleTextActive]}>
      {label}
    </Text>
  </TouchableOpacity>
));

const ItemImage = React.memo(({ uri, badges, styles }) => (
  <View style={styles.imageWrapper}>
    <Image resizeMethod="resize" source={{ uri }} style={styles.icon} resizeMode="cover" />
    <View style={styles.itemBadgesContainer}>
      {badges}
    </View>
  </View>
));

// ✅ PERF FIX: Moved to module level (was inside ValueScreen, recreated every render)
// Delegates to valueSources so GG-only items (36 Houses + 8 spelling
// mismatches) fall back to their amvgg art instead of rendering blank.
const getImageUrl = (item, baseImgUrl) => resolveItemImage(item, baseImgUrl);

// Rounding for displayed values. Two decimals is right for most of the catalog,
// but 613 items (toys, stickers, badges) are priced below 0.01 — at 2dp they all
// collapsed to 0.00, which read as worthless and made them impossible to isolate
// with the value-range filter. Nothing in the feed needs more than 4dp.
// 4 decimals below 100 so GG's published numbers survive: it is shown as
// published (see valueSources.convert) and 1.725 must not become 1.73. GG's
// whole catalogue is under 40, so only Elvebredd reaches the 2-decimal band.
const roundValue = (n) => {
  const num = Number(n);
  if (!Number.isFinite(num) || num === 0) return 0;
  return parseFloat(num.toFixed(Math.abs(num) < 100 ? 4 : 2));
};

// toLocaleString() defaults to 3 fraction digits, so it renders 0.0002 as "0"
// even once roundValue has preserved it. Widen it for the sub-cent range only;
// large values still get their thousands separators.
const formatValue = (n) => {
  const num = Number(n) || 0;
  // maximumFractionDigits never pads, so this shows 1.725 as "1.725" and 122
  // as "122". Matches roundValue's bands above.
  return num.toLocaleString(undefined, { maximumFractionDigits: Math.abs(num) < 100 ? 4 : 2 });
};

// ✅ PERF FIX: Moved to module level so React.memo actually works.
// When defined inside the component body, React creates a new component type every render,
// which defeats React.memo entirely.
//
// Allowlist — only pets get the value-type (D/N/M) and modifier (F/R) badges.
// Was a denylist (HIDE_BADGE_TYPES) but the data has variants the list didn't
// cover (PETWEAR no-space, FOODS plural, future categories like GAME PASS), so
// non-pet items were still showing M/F/R toggles.
const PET_TYPES = ['PETS', 'PET'];
const isPetType = (type) => PET_TYPES.includes(String(type || '').toUpperCase());
// Category filters are derived from the ACTIVE feed (see categoriesFor), not
// hardcoded — the two sources need not carry the same set. This constant is
// only the cold-start fallback for code paths that run before data loads.
const CATEGORIES_FALLBACK = ['ALL', 'PETS', 'EGGS', 'VEHICLES', 'TOYS', 'PET WEAR', 'FOOD', 'STROLLERS', 'GIFTS', 'STICKERS', 'OTHER'];

const ListItem = React.memo(({ item, itemSelection, onBadgePress, getItemValue, styles, onPress, demandMap, hotMap, marketMap, fromChat, fromSetting, imgurl, t }) => {
  const currentValue = getItemValue(item, itemSelection.valueType, itemSelection.isFly, itemSelection.isRide);
  const badges = [];

  // Only pets get value-type / modifier badges.
  if (isPetType(item.type)) {
    if (itemSelection.isFly) {
      badges.push(<ItemBadge key="fly" type="F" style={styles.itemBadgeFly} styles={styles} />);
    }
    if (itemSelection.isRide) {
      badges.push(<ItemBadge key="ride" type="R" style={styles.itemBadgeRide} styles={styles} />);
    }
    if (itemSelection.valueType !== 'd') {
      badges.push(
        <ItemBadge
          key="value"
          type={itemSelection.valueType.toUpperCase()}
          style={itemSelection.valueType === 'm' ? styles.itemBadgeMega : styles.itemBadgeNeon}
          styles={styles}
        />
      );
    }
  }

  // Browse mode used to be inert (disabled unless picking for chat/settings).
  // A tap there now opens the value-history sheet, so the row is always live.
  const isBrowse = !fromChat && !fromSetting;

  return (
    <TouchableOpacity style={[styles.itemContainer]} onPress={onPress}>
      {/* Affordance for the history sheet, parked in the card's top-right
          corner so it never competes with the name or value text. Shown on all
          browse-mode cards rather than only ones with data: resolving the
          history key needs the CDN index, and blocking the list render on that
          would cost more than the occasional empty sheet. Cards without a
          series say so explicitly when opened. */}
      {isBrowse && (
        <View style={styles.historyIconCorner} pointerEvents="none">
          <Icon name="stats-chart" size={16} color={config.colors.hasBlockGreen} />
        </View>
      )}
      <View style={styles.imageContainer}>
        <ItemImage
          uri={getImageUrl(item, imgurl)}
          badges={badges}
          styles={styles}
        />
        <View style={styles.itemInfo}>
          {/* Reserve the corner icon's width so long names truncate before they
              run underneath it ("Irish Water Spaniel", "Peppermint Penguin"). */}
          <Text style={[styles.name, isBrowse && styles.nameWithHistoryIcon]} numberOfLines={1}>
            {item.name}
          </Text>
          <Text style={styles.value}>{t('value.label')} {formatValue(currentValue)}</Text>
          {item.rarity && (
            <View style={[styles.rarityBadge, { backgroundColor: getRarityColor(item.rarity) + '20' }]}>
              <View style={[styles.rarityDot, { backgroundColor: getRarityColor(item.rarity) }]} />
              <Text style={[styles.rarityText, { color: getRarityColor(item.rarity) }]}>
                {t(`rarities.${rarityKey(item.rarity).toUpperCase()}`, { defaultValue: item.rarity })}
              </Text>
            </View>
          )}
          <View style={styles.analyticsRow}>
            {(() => {
              const demand = getDemandScore(item.name, demandMap);
              if (demand) {
                return (
                  <View style={[styles.demandBadge, demand.score >= 8 && styles.demandBadgeHigh]}>
                    <Text style={{ fontSize: 8 }}>{'\u{1F525}'}</Text>
                    <Text style={[styles.demandText, demand.score >= 8 && styles.demandTextHigh]}>
                      {demand.label}
                    </Text>
                  </View>
                );
              }
              return null;
            })()}
            {(() => {
              const hot = getHotStatus(item.name, hotMap);
              if (hot) {
                return (
                  <View style={styles.hotBadge}>
                    <Text style={{ fontSize: 8 }}>{'\u{1F4C8}'}</Text>
                    <Text style={styles.hotText}>+{hot.pct}%</Text>
                  </View>
                );
              }
              return null;
            })()}
            {(() => {
              // How easily it trades, from last week's trade posts.
              const liquidity = getMarket(item.name, marketMap)?.liquidity;
              if (!liquidity) return null;
              const fast = liquidity === 'fast';
              return (
                <View style={[styles.hotBadge, !fast && styles.slowBadge]}>
                  <Text style={{ fontSize: 8 }}>{fast ? '\u{26A1}' : '\u{1F422}'}</Text>
                  <Text style={[styles.hotText, !fast && styles.slowText]}>
                    {t(fast ? 'trade_advice.tag_fast' : 'trade_advice.tag_slow')}
                  </Text>
                </View>
              );
            })()}
          </View>
        </View>
      </View>

      {isPetType(item.type) && (
        <View style={styles.badgesContainer}>
          {VALUE_TYPES.map((badge) => (
            <BadgeButton
              key={badge}
              badge={badge}
              isActive={itemSelection.valueType === badge.toLowerCase()}
              onPress={() => onBadgePress(item.id, badge)}
              styles={styles}
            />
          ))}
          {MODIFIERS.map((badge) => (
            <BadgeButton
              key={badge}
              badge={badge}
              isActive={badge === 'F' ? itemSelection.isFly : itemSelection.isRide}
              onPress={() => onBadgePress(item.id, badge)}
              styles={styles}
            />
          ))}
        </View>
      )}
    </TouchableOpacity>
  );
});

const ValueScreen = React.memo(({ selectedTheme, fromChat, selectedFruits, setSelectedFruits, onRequestClose, fromSetting, ownedPets, setOwnedPets, wishlistPets, setWishlistPets, owned, inTab }) => {
  const [searchText, setSearchText] = useState('');
  // What the box shows (searchText follows it after the debounce); a tapped
  // "Did you mean" chip sets both.
  const [searchInput, setSearchInput] = useState('');

  // Value range filter — "show me everything worth X to Y". Kept as strings so
  // a half-typed "1." doesn't reset the field; parsed only when filtering.
  // Values are decimal (694 of 759 pets have them), so no integer coercion.
  const [minValue, setMinValue] = useState('');
  const [maxValue, setMaxValue] = useState('');
  const [showValueRange, setShowValueRange] = useState(false);
  const [selectedFilter, setSelectedFilter] = useState('All');
  const [selectedValueType, setSelectedValueType] = useState('d');
  const [isFlySelected, setIsFlySelected] = useState(false);
  const [isRideSelected, setIsRideSelected] = useState(false);
  const [filterDropdownVisible, setFilterDropdownVisible] = useState(false);
  const { analytics, appdatabase, isAdmin, reload, theme } = useGlobalState()
  const isDarkMode = theme === 'dark'
  const styles = useMemo(() => getStyles(isDarkMode), [isDarkMode]);
  const { localState, toggleAd, updateLocalState } = useLocalState()
  // Browse mode = the standalone Values list, not the chat/settings pet pickers.
  // Only browse mode opens the history sheet, so only it shows the hint.
  const isBrowseMode = !fromChat && !fromSetting;
  const showHistoryHint = isBrowseMode && !!localState?.showHistoryHint;
  const navigation = useNavigation();
  // Chat pet picker: default to the user's own inventory ("My Pets"), with a
  // toggle to the full catalog. Inventory = localState.ownedPets (kept in sync
  // from Trade Journal / My Stuff → Firestore user_profiles + MMKV via savePets).
  const [chatPetSource, setChatPetSource] = useState('mine'); // 'mine' | 'all'
  const myPets = useMemo(
    () => (Array.isArray(localState?.ownedPets) ? localState.ownedPets : []),
    [localState?.ownedPets]
  );
  const [valuesData, setValuesData] = useState([]);
  const { t } = useTranslation();
  const [filters, setFilters] = useState(['All']);
  const displayedFilter = selectedFilter === 'PREMIUM' ? t('categories.GAME PASS') : t(`categories.${selectedFilter.toUpperCase()}`, { defaultValue: selectedFilter });
  const [rawAnalyticsMaps, setAnalyticsMaps] = useState({ demandMap: {}, hotMap: {} });

  // Warm the history name->key index in the background so the first tap on a
  // row doesn't pay for the catalog download. Browse mode only — the chat and
  // settings pickers never open the sheet.
  useEffect(() => {
    if (fromChat || fromSetting) return;
    const id = requestIdleCallback(() => prefetchHistoryIndex());
    return () => cancelIdleCallback(id);
  }, [fromChat, fromSetting]);

  // Load analytics data for demand/hot badges
  useEffect(() => {
    const loadAnalytics = async () => {
      try {
        const data = await fetchAnalyticsData();
        setAnalyticsMaps(data);
      } catch (e) {
        console.warn('[ValueScreen] Analytics data load failed:', e.message);
      }
    };
    loadAnalytics();
  }, []);
  const formatName = (name) => name.replace(/^\+/, '').replace(/\s+/g, '-');
  const [isAdLoaded, setIsAdLoaded] = useState(false);
  const [isShowingAd, setIsShowingAd] = useState(false);
  const { triggerHapticFeedback } = useHaptic();

  const [isModalVisible, setIsModalVisible] = useState(false);
  // Value-history sheet. Holds the row plus its resolved image so the sheet
  // doesn't have to re-derive the URL from localState.
  const [historyTarget, setHistoryTarget] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [itemSelections, setItemSelections] = useState({});
  const [selectedCategory, setSelectedCategory] = useState('ALL');
  const [showAd1, setShowAd1] = useState(localState?.showAd1);
  const [sortOrder, setSortOrder] = useState('none'); // 'asc', 'desc', or 'none'

  // ✅ Add refs to track mounted state and debounce cleanup
  const isMountedRef = useRef(true);
  const debounceTimeoutRef = useRef(null);


  const editValuesRef = useRef({
    Value: '',
    Permanent: '',
    Biliprice: '',
    Robuxprice: '',
  });
  // ✅ Cleanup on unmount - Fixed: Use ref to track if ad was toggled to prevent infinite loop
  const hasToggledAdRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;

    // ✅ Only toggle ad once on mount, not on every render
    if (!hasToggledAdRef.current) {
      hasToggledAdRef.current = true;
      const newAdState = toggleAd();
      if (isMountedRef.current) {
        setShowAd1(newAdState);
      }
    }

    return () => {
      isMountedRef.current = false;
      // ✅ Cleanup debounce timeout
      if (debounceTimeoutRef.current) {
        clearTimeout(debounceTimeoutRef.current);
        debounceTimeoutRef.current = null;
      }
    };
  }, []); // ✅ Empty deps - only run once on mount, toggleAd is stable
  const CustomAd = () => (
    <View style={styles.adContainer}>
      <View style={styles.adContent}>
        <Image resizeMethod="resize"
          source={require('../../assets/icon.webp')} // Replace with your ad icon
          style={styles.adIcon}
        />
        <View>
          <Text style={styles.adTitle}>{t('value.blox_fruits_values')}</Text>
          <Text style={styles.tryNowText}>{t('value.try_other_app')}</Text>
        </View>
      </View>
      <TouchableOpacity style={styles.downloadButton} onPress={() => {
        handleBloxFruit(); triggerHapticFeedback('impactLight');
      }}>
        <Text style={styles.downloadButtonText}>{t('value.download')}</Text>
      </TouchableOpacity>
    </View>
  );

  const CustomAd2 = () => (
    <View style={styles.adContainer}>
      <View style={styles.adContent}>
        <Image resizeMethod="resize"
          source={require('../../assets/MM2logo.webp')}
          style={styles.adIcon}
        />
        <View>
          <Text style={styles.adTitle}>{t('value.mm2_values')}</Text>
          <Text style={styles.tryNowText}>{t('value.try_other_app')}</Text>
        </View>
      </View>
      <TouchableOpacity style={styles.downloadButton} onPress={() => {
        handleadoptme(); triggerHapticFeedback('impactLight');
      }}>
        <Text style={styles.downloadButtonText}>{t('value.download')}</Text>
      </TouchableOpacity>
    </View>
  );


  // Memoize the parsed data to prevent unnecessary re-parsing
  // Which site's values this list shows. Set on the calculator; the list
  // follows it so the two screens never disagree.
  const valueSource = localState?.valueSource || DEFAULT_VALUE_SOURCE;
  // "Your pets that changed" (MyValueChangesCard): the player's own lists from
  // the phone, Elvebredd only (the diff is Elvebredd's), never in the pickers.
  const cardOwnedPets = Array.isArray(localState?.ownedPets) ? localState.ownedPets : null;
  const cardWishlistPets = Array.isArray(localState?.wishlistPets) ? localState.wishlistPets : null;
  const showMyChanges = !fromChat && !fromSetting && !searchText && valueSource !== VALUE_SOURCE.GG;
  // Value movers come from Elvebredd's diff. In GG mode the numbers on screen
  // are GG's, so an Elvebredd "+X%" beside them would be someone else's move.
  const analyticsMaps = useMemo(
    () => (valueSource === VALUE_SOURCE.GG ? { ...rawAnalyticsMaps, hotMap: {}, dropMap: {} } : rawAnalyticsMaps),
    [rawAnalyticsMaps, valueSource],
  );

  const parsedValuesData = useMemo(() => {
    try {
      // The GG catalogue is its own list, not a re-pricing of the Elvebredd
      // one: it carries 36 Houses that Elvebredd has no category for, and
      // omits 2,363 near-worthless cosmetics that Elvebredd lists. Showing
      // the active source's own rows is the honest view.
      //
      // Falls back to Elvebredd if the GG feed has not arrived yet, so
      // picking GG on a cold start shows the old list rather than nothing.
      const rawData = (valueSource === VALUE_SOURCE.GG && localState.ggData)
        ? localState.ggData
        : localState.data;
      if (!rawData) return [];

      const parsed = typeof rawData === 'string' ? JSON.parse(rawData) : rawData;
      return typeof parsed === 'object' && parsed !== null ? Object.values(parsed) : [];
    } catch (error) {
      console.error("❌ Error parsing data:", error);
      return [];
    }
  }, [localState.data, localState.ggData, valueSource]);

  /**
   * Category filters, derived from whatever the active feed actually contains.
   *
   * Hardcoding them fails silently in both directions: a type the feed carries
   * but the list omits becomes unreachable, and a type the list names but the
   * feed lacks shows an empty filter. The two sources line up today only
   * because the pipeline maps GG's categories onto Elvebredd's names — that is
   * a mapping, not a guarantee.
   */
  const CATEGORIES = useMemo(
    () => (parsedValuesData.length
      ? categoriesFor(parsedValuesData, { prefix: ['ALL'] })
      : CATEGORIES_FALLBACK),
    [parsedValuesData]
  );

  // ✅ PERF FIX: getImageUrl moved to module level
  // Memoize the filters
  const availableFilters = useMemo(() => {
    const uniqueRarities = [...new Set(parsedValuesData.map(item =>
      item?.rarity ? item.rarity.toUpperCase() : null
    ).filter(Boolean))];
    return [...CATEGORIES, ...uniqueRarities.filter(r => !CATEGORIES.includes(r))];
  }, [parsedValuesData, CATEGORIES]); // ✅ Added CATEGORIES dependency

  // Optimize the search and filter logic




  // Optimize the getItemValue function
  // NOTE: Use exact property keys from data (English), NOT translated strings - data lookup keys must match
  const getItemValue = useCallback((item, selectedValueType, isFlySelected, isRideSelected) => {
    if (!item) return 0;

    // Elvebredd is shown in Sharks here; this list has no Shark/Frost toggle.
    // GG is shown exactly as GG publishes it, so a pet reads the same number
    // here as on the GG site — see the GG exemption in valueSources.convert().
    //
    // No lookup is needed: the rows already come from the active source
    // (see parsedValuesData), so their numbers are that source's own.
    const value = valueOf(item, {
      source: valueSource,
      unit: VALUE_UNIT.SHARK,
      valueType: selectedValueType,
      isFly: isFlySelected,
      isRide: isRideSelected,
    });

    if (value) return roundValue(value);

    // A few pets carry only a flat `value` and no variant keys at all
    // (Dylan / Pistachio / River today). Without the fallback they render as 0
    // despite being priced in the feed. Keyed on the variant key being ABSENT,
    // not on it being zero — a pet legitimately worth 0 keeps showing 0.
    if (!isPetType(item.type)) return 0;
    const valueKey = selectedValueType === 'n' ? 'nvalue' :
      selectedValueType === 'm' ? 'mvalue' : 'rvalue';
    const modifierSuffix = isFlySelected && isRideSelected ? ' - fly&ride' :
      isFlySelected ? ' - fly' :
        isRideSelected ? ' - ride' : ' - nopotion';
    if (item[valueKey + modifierSuffix] === undefined || item[valueKey + modifierSuffix] === null) {
      const flat = Number(item.value);
      return Number.isFinite(flat) ? roundValue(flat) : 0;
    }
    return 0;
  }, [valueSource]);
  // Remote alias lists (Spanish/Russian/Korean names) may arrive after the
  // first render; re-filter when they do.
  const aliasVersion = useAliasVersion();
  const searchCfgVersion = useSearchConfigVersion();
  const catalogNames = useMemo(
    () => (parsedValuesData || []).map(it => it?.name).filter(Boolean),
    [parsedValuesData],
  );
  // Auto-correct ("artic" -> Arctic) only when nothing matches at all (CDN config).
  const valFix = useMemo(
    () => correctQuery(searchText, catalogNames),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [searchText, catalogNames, aliasVersion, searchCfgVersion],
  );
  const valQuery = valFix.q;
  const valSearch = useMemo(() => {
    if (!Array.isArray(parsedValuesData) || parsedValuesData.length === 0) return { rows: [], allTabs: false };

    const searchLower = searchText.toLowerCase();
    const filterUpper = selectedFilter.toUpperCase();

    const defaultSelection = { valueType: selectedValueType, isFly: isFlySelected, isRide: isRideSelected };

    const minNum = parseFloat(minValue);
    const maxNum = parseFloat(maxValue);
    const hasMin = Number.isFinite(minNum);
    const hasMax = Number.isFinite(maxNum);

    const pass = (anyFilter) => parsedValuesData.filter((item) => {
      if (!item?.name) return false;

      // Same resolution renderItem uses: the item's own badge state, else the
      // global variant (which only the chat picker's toggle row can change).
      const sel = itemSelections[item.id] || defaultSelection;

      const matchesSearch = isMatch(item.name, valQuery);
      const matchesFilter = anyFilter || filterUpper === 'ALL' ||
        (CATEGORIES.includes(filterUpper) ?
          item.type?.toUpperCase() === filterUpper :
          item.rarity?.toUpperCase() === filterUpper);

      // Range tests the value the CARD SHOWS. Each card has its own D/N/M and
      // F/R badges, so a pet the user flipped to Neon displays its neon price —
      // filtering on the global variant instead would drop that pet from a range
      // its own card says it belongs in.
      let matchesRange = true;
      if (hasMin || hasMax) {
        const v = parseFloat(getItemValue(item, sel.valueType, sel.isFly, sel.isRide));
        if (!Number.isFinite(v)) return false;
        if (hasMin && v < minNum) matchesRange = false;
        if (hasMax && v > maxNum) matchesRange = false;
      }

      return matchesSearch && matchesFilter && matchesRange;
    });
    let filtered = pass(false);
    // Nothing under the chosen filter but the item exists elsewhere: show it
    // (config tabs.fallback).
    let allTabs = false;
    if (!filtered.length && filterUpper !== 'ALL' && valQuery.trim() && tabFallbackOn()) {
      filtered = pass(true);
      allTabs = filtered.length > 0;
    }

    // Apply sort
    if (sortOrder !== 'none') {
      filtered.sort((a, b) => {
        // Sort on the displayed value too, so range, sort and card all agree.
        const aSel = itemSelections[a.id] || defaultSelection;
        const bSel = itemSelections[b.id] || defaultSelection;
        const aValue = parseFloat(getItemValue(a, aSel.valueType, aSel.isFly, aSel.isRide));
        const bValue = parseFloat(getItemValue(b, bSel.valueType, bSel.isFly, bSel.isRide));
        return sortOrder === 'asc' ? aValue - bValue : bValue - aValue;
      });
    }

    return { rows: filtered, allTabs };
    // aliasVersion: re-filter when remote alias lists arrive (isMatch reads them)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aliasVersion, searchCfgVersion, parsedValuesData, valQuery, selectedFilter, sortOrder, selectedValueType, isFlySelected, isRideSelected, getItemValue, CATEGORIES, minValue, maxValue, itemSelections]); // ✅ Added getItemValue and CATEGORIES dependencies

  // Catalog lookup so "My Pets" can re-price each owned pet at the CURRENT value
  // using its saved variant (D/N/M + F/R), instead of the possibly-stale stored value.
  const filteredData = valSearch.rows;
  useValueSearchTelemetry(searchText, filteredData.length, parsedValuesData.length);
  // Missed searches feed the alias lists (searchTelemetry.js). Only the main
  // list counts; the chat "My Pets" view searches the player's own pets.
  const searchScreen = fromChat ? 'values_chat' : fromSetting ? 'values_mystuff' : 'values';
  const showingMine = fromChat && chatPetSource === 'mine';
  useEffect(() => {
    if (showingMine || !parsedValuesData.length) return;
    reportSearchResults(searchScreen, searchText, filteredData.length, valFix.to);
  }, [searchText, filteredData.length, parsedValuesData.length, searchScreen, showingMine, valFix.to]);
  const searchTextRef = useRef(searchText);
  searchTextRef.current = searchText;

  const catalogIndex = useMemo(() => {
    const byId = {}, byName = {};
    (parsedValuesData || []).forEach(it => {
      if (it?.id != null) byId[it.id] = it;
      const k = String(it?.name ?? '').toLowerCase().trim();
      if (k && !byName[k]) byName[k] = it;
    });
    return { byId, byName };
  }, [parsedValuesData]);

  // Chat "My Pets" mode data: the user's own inventory, each entry keeping its
  // saved variant badges and re-priced to the current catalog value. Tapping a
  // row sends THAT exact variant (so the message carries M/F/R + correct value).
  const myPetsView = useMemo(() => {
    if (!(fromChat && chatPetSource === 'mine')) return [];
    const q = searchText.trim().toLowerCase();
    return (myPets || [])
      .map((p, i) => {
        const cat = (p?.id != null && catalogIndex.byId[p.id]) ||
          catalogIndex.byName[String(p?.name ?? '').toLowerCase().trim()];
        const vt = String(p?.valueType || 'd').toLowerCase();
        const value = cat
          ? Number(getItemValue(cat, vt, !!p.isFly, !!p.isRide))
          : Number(p?.value || 0);
        return { ...p, valueType: vt, value, _idx: i };
      })
      .filter(p => !q || isMatch(p?.name, q));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- aliasVersion: re-filter when alias lists arrive
  }, [aliasVersion, fromChat, chatPetSource, myPets, searchText, catalogIndex, getItemValue]);


  // Optimize the handleItemBadgePress function
  const handleItemBadgePress = useCallback((itemId, badge) => {
    triggerHapticFeedback('impactLight');
    setItemSelections(prev => {
      const currentSelection = prev[itemId] || { valueType: 'd', isFly: false, isRide: false };
      const newSelection = { ...currentSelection };

      switch (badge) {
        case 'F': newSelection.isFly = !currentSelection.isFly; break;
        case 'R': newSelection.isRide = !currentSelection.isRide; break;
        default: newSelection.valueType = badge.toLowerCase();
      }

      return { ...prev, [itemId]: newSelection };
    });
  }, [triggerHapticFeedback]);

  // 👇 Add these inside ValueScreen, after your other hooks/useState
  const selectedList = useMemo(() => {
    if (fromChat) {
      return selectedFruits || [];
    }
    if (fromSetting) {
      return owned ? (ownedPets || []) : (wishlistPets || []);
    }
    return [];
  }, [fromChat, fromSetting, owned, selectedFruits, ownedPets, wishlistPets]);

  const handleRemoveSelected = useCallback(
    (index) => {
      if (fromChat) {
        setSelectedFruits?.((prev = []) => prev.filter((_, i) => i !== index));
      } else if (fromSetting) {
        if (owned) {
          setOwnedPets?.((prev = []) => prev.filter((_, i) => i !== index));
        } else {
          setWishlistPets?.((prev = []) => prev.filter((_, i) => i !== index));
        }
      }
    },
    [fromChat, fromSetting, owned, setSelectedFruits, setOwnedPets, setWishlistPets]
  );


  // Fallback variant for pets the user hasn't tweaked individually — this is what
  // the global Neon / Mega / Fly / Ride toggles drive. Defaults to normal/no-potion,
  // so screens without the toggle row (main Values list) behave exactly as before.
  const globalSelection = useMemo(
    () => ({ valueType: selectedValueType, isFly: isFlySelected, isRide: isRideSelected }),
    [selectedValueType, isFlySelected, isRideSelected]
  );

  // Optimize the renderItem function
  const renderItem = useCallback(
    ({ item }) => {
      // current selection for this item
      const itemSelection = itemSelections[item.id] || globalSelection;

      // value based on current badges
      const currentValue = getItemValue(
        item,
        itemSelection.valueType,
        itemSelection.isFly,
        itemSelection.isRide
      );

      // image url for this item
      const imageUrl = getImageUrl(
        item,
        localState.imgurl,
      );

      const handlePress = () => {
        if (!isMountedRef.current) return;
        if (searchTextRef.current) reportSearchPick(searchScreen, item.name, searchTextRef.current);

        const fruitObj = {
          Name: item.Name ?? item.name,
          name: item.name,
          value: Number(currentValue),
          valueType: itemSelection.valueType,
          isFly: itemSelection.isFly,
          isRide: itemSelection.isRide,
          imageUrl,
          category: item.type,
          id: item.id,
          // `value` above is a SNAPSHOT, taken in whichever source and unit were
          // active when the user tapped. Without these two fields it is an
          // unlabelled number: a portfolio total mixes Elvebredd Sharks with GG
          // Frosts and silently reads as nonsense, and the chat caption
          // ("Based on … values") has nothing to read and always says Elvebredd.
          //
          // The rows are also the only record — nothing re-prices them later.
          valueSource,
          valueUnit: VALUE_UNIT.SHARK,
          // GG-only. `type` is 'other' for both Elvebredd potions and GG Houses,
          // so this is what tells a portfolio or a filter which it is holding.
          ...(item.ggCategory ? { ggCategory: item.ggCategory } : {}),
        };

        // 👉 From chat: always add another copy
        if (fromChat && setSelectedFruits) {
          setSelectedFruits(prev => [...(prev || []), fruitObj]);
        }

        // 👉 From settings: always add another copy
        if (fromSetting) {
          if (owned && setOwnedPets) {
            setOwnedPets(prev => [...(prev || []), fruitObj]);
          } else if (setWishlistPets) {
            // Wishes start public ("Looking for") so Trade Match can find
            // them; the player can still switch one to Private.
            setWishlistPets(prev => [...(prev || []), { ...fruitObj, availableForTrade: true }]);
          }
        }

        // 👉 Browse mode: open the item detail screen (chart + pet facts + guide).
        //
        // Nothing else may set state here. Dismissing the hint used to happen on
        // this line, and the localState write re-rendered the subtree fast
        // enough to swallow the sheet — the very first tap after install opened
        // nothing, which is exactly the user the hint exists for. The dismissal
        // now runs on sheet close instead.
        if (!fromChat && !fromSetting) {
          triggerHapticFeedback('impactLight');
          trackGrowthEvent('value_history_open', { source: String(valueSource) }); // analytics 2026-11-27
          setHistoryTarget({
            item,
            imageUrl,
            // What the card already shows, so the detail screen matches it.
            rarityColor: item.rarity ? getRarityColor(item.rarity) : null,
            demand: getDemandScore(item.name, analyticsMaps.demandMap) || null,
            liquidity: getMarket(item.name, analyticsMaps.marketMap)?.liquidity || null,
          });
        }
      };

      // const isSelected = selectedFruits ? selectedFruits?.some(f => f.id === item.id): owned ? ownedPets?.some(f => f.id === item.id) : wishlistPets?.some(f => f.id === item.id) ;


      return (
        <ListItem
          item={item}
          itemSelection={itemSelection}
          onBadgePress={handleItemBadgePress}
          getItemValue={getItemValue}
          styles={styles}
          onPress={handlePress}
          demandMap={analyticsMaps.demandMap}
          hotMap={analyticsMaps.hotMap}
          marketMap={analyticsMaps.marketMap}
          fromChat={fromChat}
          fromSetting={fromSetting}
          imgurl={localState.imgurl}
          t={t}
        />
      );
    },
    [
      itemSelections,
      globalSelection,
      handleItemBadgePress,
      getItemValue,
      styles,
      setWishlistPets,
      analyticsMaps,
      fromChat,
      fromSetting,
      localState.imgurl,
      triggerHapticFeedback,
      searchScreen,
      t
    ]
  );

  // Renders one owned pet in chat "My Pets" mode. No interactive badge buttons —
  // the variant is fixed to what the user owns; tapping sends that exact pet so
  // the message carries its M/F/R + neon/mega badges and matching value.
  const renderOwnedItem = useCallback(
    ({ item }) => {
      const vt = String(item?.valueType || 'd').toLowerCase();
      const badges = [];
      if (item?.isFly) badges.push(<ItemBadge key="fly" type="F" style={styles.itemBadgeFly} styles={styles} />);
      if (item?.isRide) badges.push(<ItemBadge key="ride" type="R" style={styles.itemBadgeRide} styles={styles} />);
      if (vt !== 'd') {
        badges.push(
          <ItemBadge
            key="value"
            type={vt.toUpperCase()}
            style={vt === 'm' ? styles.itemBadgeMega : styles.itemBadgeNeon}
            styles={styles}
          />
        );
      }

      const imageUrl = item.imageUrl || getImageUrl(item, localState.imgurl);

      const handlePress = () => {
        if (!isMountedRef.current || !setSelectedFruits) return;
        triggerHapticFeedback('impactLight');
        setSelectedFruits(prev => [...(prev || []), {
          Name: item.Name ?? item.name,
          name: item.name,
          value: Number(item.value) || 0,
          valueType: vt,
          isFly: !!item.isFly,
          isRide: !!item.isRide,
          imageUrl,
          category: item.category,
          id: item.id,
        }]);
      };

      return (
        <TouchableOpacity style={[styles.itemContainer]} onPress={handlePress}>
          <View style={styles.imageContainer}>
            <ItemImage uri={imageUrl} badges={badges} styles={styles} />
            <View style={styles.itemInfo}>
              <Text style={styles.name} numberOfLines={1}>{item.name}</Text>
              <Text style={styles.value}>{t('value.label')} {formatValue(item.value || 0)}</Text>
            </View>
          </View>
        </TouchableOpacity>
      );
    },
    [styles, setSelectedFruits, triggerHapticFeedback, localState.imgurl, t]
  );


  // Update the useEffect for values data
  useEffect(() => {
    if (!isMountedRef.current) return;
    setValuesData(parsedValuesData);
    setFilters(availableFilters);
  }, [parsedValuesData, availableFilters]);

  const handleRefresh = useCallback(async () => {
    if (!isMountedRef.current) return;

    setRefreshing(true);

    try {
      const refreshed = await reload();
      if (refreshed === false) throw new Error('Catalog refresh incomplete'); // Re-fetch stock data
      if (!isMountedRef.current) return;
      // ✅ Show success message when values are reloaded
      showSuccessMessage(t('chat.success'), t('value.values_reloaded'));
    } catch (error) {
      console.error('Error refreshing data:', error);
      if (!isMountedRef.current) return;
      showErrorMessage(t('chat.error'), t('value.failed_reload'));
    } finally {
      if (isMountedRef.current) {
        setRefreshing(false);
      }
    }
  }, [reload]);



  const applyFilter = (filter) => {
    setSelectedFilter(filter);
  };

  // ✅ Memoize debounced search with cleanup
  const handleSearchChange = useCallback((text) => {
    // Clear existing timeout
    if (debounceTimeoutRef.current) {
      clearTimeout(debounceTimeoutRef.current);
    }

    // Set new timeout
    debounceTimeoutRef.current = setTimeout(() => {
      if (isMountedRef.current) {
        setSearchText(text);
      }
      debounceTimeoutRef.current = null;
    }, 300);
  }, []);
  const closeDrawer = () => {
    setFilterDropdownVisible(false);
  };



  // Drives the global variant toggles. Tapping the active value type again
  // clears it back to normal ("toggle on and off"), and per-pet badge tweaks are
  // reset so the toggle visibly applies to every pet in the list.
  const handleBadgePress = useCallback((badge) => {
    triggerHapticFeedback('impactLight');
    setItemSelections({});
    if (badge === 'F') {
      setIsFlySelected(prev => !prev);
    } else if (badge === 'R') {
      setIsRideSelected(prev => !prev);
    } else {
      const next = badge.toLowerCase();
      setSelectedValueType(prev => (prev === next ? 'd' : next));
    }
  }, [triggerHapticFeedback]);

  return (
    <>
      <GestureHandlerRootView>
        <View style={styles.container}>
          <CatalogStatus />
          {(fromChat || fromSetting) && selectedList?.length > 0 && (
            <View style={styles.selectedPetsSection}>
              <View style={styles.selectedPetsHeader}>
                <Text style={styles.selectedPetsTitle}>
                  {fromChat
                    ? t('value.selected_pets')
                    : owned
                      ? t('value.owned_pets')
                      : t('value.wishlist')}
                </Text>

                <Text style={styles.selectedPetsCount}>
                  {selectedList.length}
                </Text>
              </View>

              <FlatList
                removeClippedSubviews={false}
                horizontal
                data={selectedList}
                keyExtractor={(item, index) => `${item.id || item.name}-${index}`}
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.selectedPetsList}
                renderItem={({ item, index }) => (
                  <TouchableOpacity style={styles.selectedPetCard} onPress={() => handleRemoveSelected(index)}>
                    <Image resizeMethod="resize"
                      source={{ uri: item.imageUrl }}
                      style={styles.selectedPetImage}
                    />
                    <Text
                      style={styles.selectedPetName}
                      numberOfLines={1}
                    >
                      {item.name}
                    </Text>

                    <View
                      style={styles.removePetButton}

                    >
                      <Icon name="close" size={8} color="#fff" />
                    </View>
                  </TouchableOpacity>
                )}
              />
            </View>
          )}
          {/* {(!fromChat && !fromSetting) && (
  showAd1 ? <CustomAd /> : <CustomAd2 />
)} */}

          <View style={styles.searchFilterContainer}>

            <TextInput
              style={styles.searchInput}
              placeholder={t('value.search')}
              placeholderTextColor="#888"
              value={searchInput}
              onChangeText={text => { setSearchInput(text); handleSearchChange(text); }}
            />
            {/* Selected / owned pets strip (chat/settings only) */}


            <Menu>
              <MenuTrigger onPress={() => { }}>
                <View style={styles.filterButton}>
                  <Text style={styles.filterText}>{displayedFilter}</Text>
                  <Icon name="chevron-down-outline" size={18} color="white" />
                </View>
              </MenuTrigger>
              <MenuOptions customStyles={{ optionsContainer: styles.menuOptions }}>
                {filters.map((filter) => (
                  <MenuOption
                    key={filter}
                    onSelect={() => applyFilter(filter)}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                      <Text style={[styles.filterOptionText, selectedFilter === filter && styles.selectedOption]}>
                        {t(`categories.${filter.toUpperCase()}`, { defaultValue: filter.toUpperCase() })}
                      </Text>
                      {filter.toUpperCase() === 'STICKERS' && (
                        <View style={styles.newBadge}>
                          <Text style={styles.newBadgeText}>{t('value.new_badge')}</Text>
                        </View>
                      )}
                    </View>
                  </MenuOption>
                ))}
              </MenuOptions>

            </Menu>
            <TouchableOpacity
              style={[styles.filterButton, (minValue || maxValue) && styles.filterButtonActive]}
              onPress={() => {
                triggerHapticFeedback('impactLight');
                setShowValueRange(prev => !prev);
              }}
            >
              <Icon name="options-outline" size={16} color="white" />
              <Text style={[styles.filterText, { marginLeft: 4, marginRight: 0 }]}>
                {t('value.range', { defaultValue: 'Value' })}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.filterButton}
              onPress={() => {
                setSortOrder(prev =>
                  prev === 'asc' ? 'desc' : prev === 'desc' ? 'none' : 'asc'
                );
              }}
            >
              <Text style={styles.filterText}>
                {sortOrder === 'asc' ? t('value.sort_high') : sortOrder === 'desc' ? t('value.sort_low') : t('value.filter')}
              </Text>
            </TouchableOpacity>
            {!fromChat && !fromSetting && (
              <TouchableOpacity
                style={styles.filterButton}
                onPress={() => {
                  triggerHapticFeedback('impactLight');
                  handleRefresh();
                }}
                disabled={refreshing}
              >
                {refreshing ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <Icon name="refresh" size={18} color="white" />
                )}
              </TouchableOpacity>
            )}
            {selectedFruits?.length > 0 && <TouchableOpacity
              style={[styles.filterButton, { backgroundColor: 'purple' }]}
              onPress={onRequestClose}
            >
              <Text style={styles.filterText}>
                {t('value.done')}
              </Text>
            </TouchableOpacity>}
          </View>

          {/* Which site's values the list shows — the same setting as the
              Calculator's Shark / Frost / GG switch (2026-11-27). Players
              compare with Elvebredd in reviews, so the source is visible here. */}
          {!fromChat && !fromSetting && (
            <View style={styles.sourceRow}>
              <Text style={styles.sourceLabel}>{t('value.source_from')}</Text>
              {[VALUE_SOURCE.ELVEBREDD, VALUE_SOURCE.GG].map((src) => (
                <TouchableOpacity
                  key={src}
                  style={[styles.sourceChip, valueSource === src && styles.sourceChipOn]}
                  onPress={() => {
                    if (valueSource === src) return;
                    triggerHapticFeedback('impactLight');
                    updateLocalState('valueSource', src);
                    trackGrowthEvent('value_source_change', { mode: String(src), from: 'values' }); // analytics 2026-11-27
                    // GG is read in Sharks; keep the Calculator's pair valid.
                    if (src === VALUE_SOURCE.GG) updateLocalState('valueUnit', VALUE_UNIT.SHARK);
                  }}
                  activeOpacity={0.8}
                >
                  <Text style={[styles.sourceChipText, valueSource === src && styles.sourceChipTextOn]}>{SOURCE_LABEL[src]}</Text>
                </TouchableOpacity>
              ))}
            </View>
          )}

          {/* Value range — "show me everything worth X to Y". Filters on the same
              value the list sorts by, so the two can't disagree. Values are
              decimal, so the pads accept a decimal point. */}
          {showValueRange && (
            <View style={styles.valueRangeRow}>
              <TextInput
                style={styles.valueRangeInput}
                placeholder={t('value.range_min', { defaultValue: 'Min' })}
                placeholderTextColor="#888"
                keyboardType="decimal-pad"
                value={minValue}
                onChangeText={setMinValue}
              />
              <Text style={styles.valueRangeDash}>—</Text>
              <TextInput
                style={styles.valueRangeInput}
                placeholder={t('value.range_max', { defaultValue: 'Max' })}
                placeholderTextColor="#888"
                keyboardType="decimal-pad"
                value={maxValue}
                onChangeText={setMaxValue}
              />
              {(minValue || maxValue) ? (
                <TouchableOpacity
                  style={styles.valueRangeClear}
                  onPress={() => {
                    triggerHapticFeedback('impactLight');
                    setMinValue(''); setMaxValue('');
                  }}
                >
                  <Icon name="close-circle" size={18} color={config.colors.primary} />
                </TouchableOpacity>
              ) : null}
            </View>
          )}

          {fromChat && (
            <View style={styles.chatSourceToggle}>
              <TouchableOpacity
                style={[styles.chatSourceBtn, chatPetSource === 'mine' && styles.chatSourceBtnActive]}
                onPress={() => { triggerHapticFeedback('impactLight'); setChatPetSource('mine'); }}
                activeOpacity={0.8}
              >
                <Text style={[styles.chatSourceText, chatPetSource === 'mine' && styles.chatSourceTextActive]}>
                  {myPets.length ? t('value.my_pets_with_count', { number: myPets.length }) : t('value.my_pets')}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.chatSourceBtn, chatPetSource === 'all' && styles.chatSourceBtnActive]}
                onPress={() => { triggerHapticFeedback('impactLight'); setChatPetSource('all'); }}
                activeOpacity={0.8}
              >
                <Text style={[styles.chatSourceText, chatPetSource === 'all' && styles.chatSourceTextActive]}>
                  {t('value.all_pets')}
                </Text>
              </TouchableOpacity>
            </View>
          )}

          {/* Variant toggles — only in the "All" catalog search. "My Pets" rows keep
              the variant the user actually owns, so a global override would be wrong there. */}
          {fromChat && chatPetSource === 'all' && (
            <View style={styles.variantToggleRow}>
              {VARIANT_TOGGLES.map(({ badge, color, labelKey, fallback }) => (
                <VariantToggle
                  key={badge}
                  badge={badge}
                  color={color}
                  label={t(labelKey, { defaultValue: fallback })}
                  isActive={
                    badge === 'F'
                      ? isFlySelected
                      : badge === 'R'
                        ? isRideSelected
                        : selectedValueType === badge.toLowerCase()
                  }
                  onPress={handleBadgePress}
                  styles={styles}
                />
              ))}
            </View>
          )}

          {/* One-time discovery hint. The corner chart icon is easy to read as
              decoration, so this says it in words once and then gets out of the
              way — dismissed by the X, or automatically the first time a chart
              is opened. Browse mode only; the chat/settings pickers don't have
              the history sheet. */}
          {showHistoryHint && (
            <View style={styles.historyHint}>
              <Icon name="stats-chart" size={14} color={config.colors.hasBlockGreen} />
              <Text style={styles.historyHintText} numberOfLines={2}>
                {t('value.history.hint', {
                  defaultValue: 'Tap any item to see how its value changed over time',
                })}
              </Text>
              <TouchableOpacity
                onPress={() => updateLocalState('showHistoryHint', false)}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <Icon name="close" size={15} color={styles.historyHintText.color} />
              </TouchableOpacity>
            </View>
          )}

          {!(fromChat && chatPetSource === 'mine') && filteredData.length > 0 && (valFix.to || valSearch.allTabs) ? (
            <SearchCorrection to={valFix.to} allTabs={valSearch.allTabs} isDarkMode={isDarkMode} />
          ) : null}
          {((fromChat && chatPetSource === 'mine') ? myPetsView : filteredData).length > 0 ? (
            <FlatList
              data={(fromChat && chatPetSource === 'mine') ? myPetsView : filteredData}
              keyExtractor={(fromChat && chatPetSource === 'mine')
                ? (item, index) => `mine-${item.id ?? item.name}-${item._idx ?? index}`
                : (item) => item.id || item.name}
              renderItem={(fromChat && chatPetSource === 'mine') ? renderOwnedItem : renderItem}
              showsVerticalScrollIndicator={false}
              removeClippedSubviews={false}
              numColumns={2}
              columnWrapperStyle={styles.columnWrapper}
              refreshing={refreshing}
              onRefresh={handleRefresh}
              maxToRenderPerBatch={10}
              windowSize={5}
              initialNumToRender={10}
              ListHeaderComponent={showMyChanges
                ? <MyValueChangesCard owned={cardOwnedPets} wishlist={cardWishlistPets} isDarkMode={isDarkMode} imageBase={localState?.imgurl} />
                : null}
            />
          ) : (fromChat && chatPetSource === 'mine' && myPets.length === 0) ? (
            <View style={styles.emptyMyPets}>
              <Icon name="paw-outline" size={40} color={config.colors.hasBlockGreen} />
              <Text style={styles.emptyMyPetsTitle}>{t('value.no_owned_pets_title')}</Text>
              <Text style={styles.emptyMyPetsSub}>
                {t('value.no_owned_pets_sub')}
              </Text>
              <TouchableOpacity
                style={styles.emptyMyPetsBtn}
                onPress={() => {
                  triggerHapticFeedback('impactLight');
                  onRequestClose?.();
                  navigation.navigate('MyStuffScreen');
                }}
                activeOpacity={0.85}
              >
                <Text style={styles.emptyMyPetsBtnText}>{t('value.add_my_pets')}</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => setChatPetSource('all')} style={{ marginTop: 12 }}>
                <Text style={styles.emptyMyPetsLink}>{t('value.browse_all_pets')}</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <SearchEmptyState
              query={searchText}
              names={catalogNames}
              screen={searchScreen}
              isDarkMode={isDarkMode}
              onPickName={name => { setSearchInput(name); setSearchText(name); }}
            />
          )}
        </View>

        <ValueHistoryModal
          visible={!!historyTarget}
          item={historyTarget?.item}
          imageUrl={historyTarget?.imageUrl}
          rarityColor={historyTarget?.rarityColor}
          demand={historyTarget?.demand}
          liquidity={historyTarget?.liquidity}
          isDarkMode={isDarkMode}
          liveValues={valueSource !== VALUE_SOURCE.GG}
          onClose={() => {
            setHistoryTarget(null);
            // They opened a chart, so the hint has done its job. Retiring it
            // here rather than on open keeps the localState write off the same
            // render pass as the sheet mount — see the comment in handlePress.
            if (showHistoryHint) updateLocalState('showHistoryHint', false);
          }}
        />
      </GestureHandlerRootView>
      {/* Browse mode is the full-screen Pet Values page (no tab bar); the
          picker modes live inside a drawer that pads itself. */}
      {/* inTab: shown inside the Calculator tab (CalculatorTab.jsx), where the
          tab bar already sits above the nav bar — a plain banner, like any tab. */}
      {isBrowseMode && !inTab
        ? <ScreenBottomBanner background={getThemeColors(isDarkMode).bg} collapsible />
        : !localState.isPro && !fromChat && <BannerAdComponent collapsible />}
    </>
  );
});
export const getStyles = (isDarkMode) => {
  const c = getThemeColors(isDarkMode);
  return StyleSheet.create({
    // Chat pet picker: My Pets / All toggle
    chatSourceToggle: {
      flexDirection: 'row',
      backgroundColor: c.bgAlt,
      borderRadius: 10,
      padding: 3,
      marginBottom: 8,
      marginHorizontal: 2,
    },
    chatSourceBtn: {
      flex: 1,
      paddingVertical: 7,
      borderRadius: 8,
      alignItems: 'center',
      justifyContent: 'center',
    },
    chatSourceBtnActive: {
      backgroundColor: config.colors.hasBlockGreen,
    },
    chatSourceText: {
      fontSize: 13,
      fontWeight: '700',
      color: c.textSecondary,
    },
    chatSourceTextActive: {
      color: '#fff',
    },
    // Value range filter row
    valueRangeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginBottom: 8,
      marginHorizontal: 2,
    },
    valueRangeInput: {
      flex: 1,
      height: 38,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.bgAlt,
      paddingHorizontal: 10,
      fontSize: 14,
      color: c.text,
    },
    valueRangeDash: {
      color: c.textSecondary,
      fontSize: 14,
      fontWeight: '700',
    },
    valueRangeClear: {
      paddingHorizontal: 2,
    },
    filterButtonActive: {
      backgroundColor: config.colors.hasBlockGreen,
    },
    // Chat pet picker: global Neon / Mega / Fly / Ride variant toggles
    variantToggleRow: {
      flexDirection: 'row',
      gap: 6,
      marginBottom: 8,
      marginHorizontal: 2,
    },
    variantToggleBtn: {
      flex: 1,
      paddingVertical: 7,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.bgAlt,
      alignItems: 'center',
      justifyContent: 'center',
    },
    variantToggleText: {
      fontSize: 12,
      fontWeight: '700',
      color: c.textSecondary,
    },
    variantToggleTextActive: {
      color: '#fff',
    },
    // Chat pet picker: empty-inventory prompt
    emptyMyPets: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 30,
      paddingTop: 30,
    },
    emptyMyPetsTitle: {
      fontSize: 16,
      fontWeight: '800',
      color: c.text,
      marginTop: 12,
      textAlign: 'center',
    },
    emptyMyPetsSub: {
      fontSize: 13,
      color: c.textSecondary,
      marginTop: 6,
      textAlign: 'center',
      lineHeight: 18,
    },
    emptyMyPetsBtn: {
      marginTop: 18,
      backgroundColor: config.colors.hasBlockGreen,
      paddingVertical: 11,
      paddingHorizontal: 22,
      borderRadius: 10,
    },
    emptyMyPetsBtnText: {
      color: '#fff',
      fontWeight: '800',
      fontSize: 14,
    },
    emptyMyPetsLink: {
      color: config.colors.hasBlockGreen,
      fontWeight: '700',
      fontSize: 13,
    },
  container: {
    flex: 1,
    backgroundColor: c.bg,
    // paddingTop: 16,
  },
  columnWrapper: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    // marginBottom: 4,
  },
  sourceRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, marginTop: -2, marginBottom: 6 },
  sourceLabel: { fontSize: 12, color: isDarkMode ? '#9CA3AF' : '#6B7280', fontWeight: '600', marginRight: 2 },
  sourceChip: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, borderWidth: 1, borderColor: isDarkMode ? '#374151' : '#E5E7EB' },
  sourceChipOn: { backgroundColor: config.colors.primary, borderColor: config.colors.primary },
  sourceChipText: { fontSize: 12, fontWeight: '700', color: isDarkMode ? '#E5E7EB' : '#374151' },
  sourceChipTextOn: { color: '#fff' },
  searchFilterContainer: {
    flexDirection: 'row',
    marginVertical: 8,
    paddingHorizontal: 8,
    gap: 4,
    alignItems: 'center',
  },
  searchInput: {
    height: 40,
    backgroundColor: c.bgAlt,
    borderRadius: 8,
    paddingHorizontal: 20,
    color: c.text,
    flex: 1,
    fontSize: 12,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 2,
    elevation: 2,
  },

  itemContainer: {
    backgroundColor: c.bgAlt,
    borderRadius: 10,
    marginBottom: 8,
    padding: 10,
    width: '49%', // 2 per row with spacing
    alignSelf: 'flex-start',
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 1,
  },
  imageContainer: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 8,
  },
  imageWrapper: {
    position: 'relative',
    width: 48,
    height: 48,
    borderRadius: 12,
    backgroundColor: c.cardBg,
  },
  icon: {
    width: '100%',
    height: '100%',
    borderRadius: 12,
  },
  itemInfo: {
    flex: 1,
    justifyContent: 'center',
  },
  name: {
    fontSize: 14,
    fontWeight: '700',
    color: c.text,
    marginBottom: 2,
    letterSpacing: -0.5,
  },
  value: {
    fontSize: 12,
    color: c.textSecondary,
    marginBottom: 2,
    fontWeight: '500',
  },
  // One-time discovery strip above the list. Uses a theme surface rather than a
  // tinted accent: config.colors.hasBlockGreen is an 'rgb(...)' string, so the
  // `${color}1A` alpha trick produces an invalid color and Android falls back to
  // opaque — which is exactly how the first attempt at this shipped a red blob.
  historyHint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 8,
    marginBottom: 8,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: c.border,
    backgroundColor: c.bgAlt,
  },
  historyHintText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    color: c.textSecondary,
    lineHeight: 16,
  },
  // Top-right corner of the card. zIndex keeps it above the image on Android,
  // where absolute siblings don't stack by document order the way iOS does.
  historyIconCorner: {
    position: 'absolute',
    top: 6,
    right: 6,
    zIndex: 2,
    padding: 2,
  },
  nameWithHistoryIcon: {
    paddingRight: 18,
  },
  rarityBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    borderRadius: 4,
    marginTop: 2,
  },
  rarityDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    marginRight: 3,
  },
  rarityText: {
    fontSize: 10,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  analyticsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 2,
    flexWrap: 'wrap',
  },
  demandBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: isDarkMode ? '#FF6B0020' : '#FF6B0015',
    paddingHorizontal: 4,
    paddingVertical: 1.5,
    borderRadius: 4,
    gap: 2,
  },
  demandBadgeHigh: {
    backgroundColor: isDarkMode ? '#FF450030' : '#FF450020',
  },
  demandText: {
    fontSize: 9,
    fontWeight: '700',
    color: isDarkMode ? '#FF8C42' : '#E65100',
  },
  demandTextHigh: {
    color: '#FF3D00',
  },
  hotBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: isDarkMode ? '#10B98120' : '#10B98115',
    paddingHorizontal: 4,
    paddingVertical: 1.5,
    borderRadius: 4,
    gap: 2,
  },
  hotText: {
    fontSize: 9,
    fontWeight: '700',
    color: '#10B981',
  },
  slowBadge: {
    backgroundColor: isDarkMode ? '#94a3b820' : '#64748b15',
  },
  slowText: {
    color: isDarkMode ? '#94a3b8' : '#64748b',
  },
  itemBadgesContainer: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    flexDirection: 'row',
    gap: 1,
    padding: 1,
  },
  itemBadge: {
    color: 'white',
    padding: 1,
    borderRadius: 5,
    fontSize: 6,
    minWidth: 10,
    textAlign: 'center',
    overflow: 'hidden',
    fontWeight: '600',
  },
  itemBadgeFly: {
    backgroundColor: '#3498db',
  },
  itemBadgeRide: {
    backgroundColor: '#e74c3c',
  },
  itemBadgeMega: {
    backgroundColor: '#9b59b6',
  },
  itemBadgeNeon: {
    backgroundColor: '#2ecc71',
  },
  badgesContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 3,
    backgroundColor: c.bgAlt,
    // padding: 16,
    borderRadius: 16,
    marginTop: 8,
  },
  badgeButton: {
    paddingVertical: 7,
    paddingHorizontal: 15,
    borderRadius: 15,
    backgroundColor: c.bgElevated,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 3,
    elevation: 1,
  },
  badgeButtonActive: {
    backgroundColor: config.colors.primary,
  },
  badgeButtonText: {
    fontSize: 10,
    fontWeight: '600',
    color: c.text,
    textAlign: 'center',
  },
  badgeButtonTextActive: {
    color: '#ffffff',
  },
  filterText: {
    color: "white",
    fontSize: 14,
    fontWeight: '600',
    marginRight: 8,

  },
  filterOptionText: {
    fontSize: 14,
    padding: 10,
    color: c.text,
  },
  selectedOption: {
    fontWeight: '700',
    color: config.colors.primary,
  },
  menuOptions: {
    backgroundColor: c.bgAlt,
    borderRadius: 16,
    padding: 8,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 12,
    elevation: 8,
  },
  description: {
    fontSize: 16,
    textAlign: 'center',
    marginTop: 24,
    color: c.textSecondary,
    fontWeight: '500',
  },
  modalContainer: {
    backgroundColor: "#fff",
    padding: 20,
    borderRadius: 10,
    width: '80%',
    alignSelf: 'center', // Centers the modal horizontally
    position: 'absolute',
    top: '50%', // Moves modal halfway down the screen
    left: '10%', // Centers horizontally considering width: '80%'
    transform: [{ translateY: -150 }], // Adjusts for perfect vertical centering
    justifyContent: 'center',
    elevation: 5, // Adds a shadow on Android
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    marginBottom: 10,
  },
  input: {
    borderWidth: 1,
    borderColor: "#ccc",
    padding: 8,
    marginVertical: 5,
    borderRadius: 5,
  },
  saveButton: {
    backgroundColor: "#2ecc71",
    paddingVertical: 10,
    borderRadius: 5,
    marginTop: 10,
  },
  cencelButton: {
    backgroundColor: "red",
    paddingVertical: 10,
    borderRadius: 5,
    marginTop: 10,
  },
  headertext: {
    backgroundColor: '#D93A3A', // small white text: 4.55:1 (was #FF6666, 2.86:1)
    paddingVertical: 1,
    paddingHorizontal: 5,
    borderRadius: 5,
    color: 'white',
    fontSize: 10,
    justifyContent: 'center',
    alignItems: 'center',
    alignSelf: "flex-start",
    marginRight: 10

  },
  pointsBox: {
    width: '49%', // Ensures even spacing
    backgroundColor: c.bgAlt, // Dark: darker contrast, Light: White
    borderRadius: 8,
    padding: 10,
  },
  rowcenter: {
    flexDirection: 'row',
    alignItems: 'center',
    fontSize: 12,
    marginTop: 5,

  },
  menuContainer: {
    alignSelf: "center",
  },
  filterButton: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: config.colors.primary,
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: 8,
    // paddingHorizontal: 10,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 3,
    elevation: 2,
  },
  filterText: {
    color: "white",
    fontSize: 14,
    fontWeight: 'bold',
    marginRight: 5,
  },
  // filterOptionText: {
  //   fontSize: 14,
  //   padding: 10,
  //   color: "#333",
  // },
  selectedOption: {
    fontWeight: 'bold',
    color: "#34C759",
  },
  badgesContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 8,
  },
  badge: {
    color: 'white',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 12,
    fontSize: 12,
    fontWeight: 'bold',
    overflow: 'hidden',
    marginRight: 4,
  },
  badgeFly: {
    backgroundColor: '#3498db',
  },
  badgeRide: {
    backgroundColor: '#e74c3c',
  },
  badgeMega: {
    backgroundColor: '#9b59b6',
  },
  badgeNeon: {
    backgroundColor: '#2ecc71',
  },
  badgeContainer: {
    flexDirection: 'row',
    justifyContent: 'center',
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: c.border,
    marginTop: 8,
  },
  badgeButton: {
    // marginHorizontal: 1,
    paddingVertical: 5,
    paddingHorizontal: 8,
    borderRadius: 12,
    backgroundColor: c.bgAlt,
  },
  badgeButtonActive: {
    backgroundColor: '#D93A3A', // small white text: 4.55:1 (was #FF6666)
  },
  badgeButtonText: {
    fontSize: 10,
    fontWeight: '600',
    color: c.text,
  },
  badgeButtonTextActive: {
    color: '#fff',
  },
  itemInfo: {
    flex: 1,
  },
  imageWrapper: {
    position: 'relative',
    width: 60,
    height: 60,
  },
  icon: {
    width: '100%',
    height: '100%',
    borderRadius: 8,
  },
  itemBadgesContainer: {
    position: 'absolute',
    bottom: -10,
    left: 2,
    flexDirection: 'row',
    gap: 2,
  },
  itemBadge: {
    color: 'white',
    backgroundColor: '#D93A3A', // small white text: 4.55:1 (was #FF6666)
    padding: 2,
    borderRadius: 6,
    fontSize: 7,
    minWidth: 12,
    textAlign: 'center',
    overflow: 'hidden',
    fontWeight: '600',
  },
  itemBadgeFly: {
    backgroundColor: '#3498db',
  },
  itemBadgeRide: {
    backgroundColor: '#e74c3c',
  },
  itemBadgeMega: {
    backgroundColor: '#9b59b6',
  },
  itemBadgeNeon: {
    backgroundColor: '#2ecc71',
  },
  categoryBar: {
    marginBottom: 8,
    paddingVertical: 4,
    backgroundColor: c.bg,
  },
  categoryBarContent: {
    paddingHorizontal: 8,
    alignItems: 'center',
  },
  categoryButton: {
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: 16,
    backgroundColor: c.bgAlt,
    marginRight: 8,
  },
  categoryButtonActive: {
    backgroundColor: config.colors.primary,
  },
  categoryButtonText: {
    fontSize: 13,
    color: c.textSecondary,
    fontWeight: '600',
  },
  categoryButtonTextActive: {
    color: '#fff',
  },
  newBadge: {
    backgroundColor: '#FF3B30',
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
    marginLeft: 6,
  },
  newBadgeText: {
    color: '#fff',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  adContainer: {
    // backgroundColor: '#F5F5F5', // Light background color for the ad
    padding: 15,
    borderRadius: 10,
    marginBottom: 15,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderWidth: 1,
    marginHorizontal: 10

  },
  adContent: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-start', // Aligns text and image in a row
  },
  adIcon: {
    width: 50,
    height: 50,
    borderRadius: 5,
    marginRight: 15,
  },
  adTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: c.textSecondary,
    // marginBottom: 5, // Adds space below the title
  },
  tryNowText: {
    fontSize: 14,

    color: '#6A5ACD', // Adds a distinct color for the "Try Now" text
    // marginTop: 5, // Adds space between the title and the "Try Now" text
  },
  downloadButton: {
    backgroundColor: '#34C759',
    paddingVertical: 8,
    paddingHorizontal: 15,
    borderRadius: 5,
    marginTop: 10, // Adds spacing between the text and the button
  },
  downloadButtonText: {
    color: 'white',
    fontSize: 14,
    fontWeight: 'bold',
  },
  selectedPetsSection: {
    paddingHorizontal: 8,
    paddingTop: 4,
    paddingBottom: 2,
  },
  selectedPetsHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  selectedPetsTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: c.text,
  },
  selectedPetsCount: {
    fontSize: 11,
    fontWeight: '600',
    color: c.textSecondary,
  },
  selectedPetsList: {
    paddingVertical: 4,
  },
  selectedPetCard: {
    width: 40,
    marginRight: 8,
    borderRadius: 10,
    padding: 6,
    backgroundColor: c.bgAlt,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 2,
    elevation: 2,
  },
  selectedPetImage: {
    width: '100%',
    height: 15,
    borderRadius: 8,
    marginBottom: 1,
    backgroundColor: c.bg,
  },
  selectedPetName: {
    fontSize: 8,
    fontWeight: '500',
    color: c.text,
  },
  removePetButton: {
    position: 'absolute',
    top: 1,
    right: 1,
    width: 10,
    height: 10,
    borderRadius: 9,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.6)',
  },

});
};

export default ValueScreen;
