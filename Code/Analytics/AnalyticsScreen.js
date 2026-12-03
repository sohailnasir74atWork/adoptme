/**
 * AnalyticsScreen — "Market" (rebuilt 2026-11-27; the old 5-tab screen showed
 * trade-volume % on tiny counts as trends, predictions, and the same demand
 * lists four times — features LOG "Market screen rebuilt").
 *
 * One scroll, five short cards, real numbers only (rules in marketData.js):
 *   trades this week + fair share · values this month (up/down) · most wanted
 *   (wishlists) · asked for in trades (20+) · hard / easy to find.
 * Pro keeps: "Check any pet", all value changes, and the full lists.
 *
 * 2026-12-03 (features LOG "Value push opens what changed"): a tapped
 * "values updated" push opens this screen (params fromPush, pushAt). On top,
 * the player's own pets that changed (MyValueChangesCard), then "Last value
 * update" — the publish the push was about (diff.json). From a push, the
 * diff is fetched past every cache and the values are checked for a newer
 * upload (GlobelStats fetchStockData checkNow), once per tap.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, Image, RefreshControl,
  TextInput, ActivityIndicator,
} from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { useGlobalState } from '../GlobelStats';
import { useLocalState } from '../LocalGlobelStats';
import { getThemeColors } from '../Helper/themeColors';
import ScreenBottomBanner from '../Ads/ScreenBottomBanner';
import SubscriptionScreen from '../SettingScreen/OfferWall';
import { trackGrowthEvent } from '../Helper/growthAnalytics';
import { loadItemHistory } from '../Helper/valueHistoryHelper';
import {
  FREE_ROWS, FREE_VALUE_ROWS, MIN_TRADES, fairPct, mostWanted, askedInTrades, hardToFind, easyToFind,
  petMarket, valueCandidates, loadMonthChanges, changeOverDays, latestUpdate,
} from './marketData';
import { fetchValueChangesText } from '../Helper/analyticsDataHelper';
import MyValueChangesCard from '../ValuesScreen/MyValueChangesCard';
import { showValue } from '../Helper/myValueChanges';
import { isMatch } from '../Helper/searchHelper';

let cache;
try {
  const { createMMKV } = require('react-native-mmkv');
  cache = createMMKV({ id: 'analytics-cache' });
} catch (e) {
  cache = { getString: () => undefined, set: () => {} };
}

const ANALYTICS_CDN_URL = 'https://analytics.b-cdn.net';
const ANALYTICS_CACHE_MS = 30 * 60 * 1000;
const MONTH_CACHE_KEY = 'market_month_v1';
const MONTH_CACHE_MS = 12 * 60 * 60 * 1000;
const UP = '#16A34A';
const DOWN = '#EF4444';

const readCache = (key, maxAge) => {
  try {
    const raw = cache.getString(key);
    const ts = Number(cache.getString(`${key}_time`) || 0);
    if (!raw) return null;
    return { data: JSON.parse(raw), fresh: Date.now() - ts < maxAge };
  } catch (e) { return null; }
};
const writeCache = (key, data) => {
  try { cache.set(key, JSON.stringify(data)); cache.set(`${key}_time`, String(Date.now())); } catch (e) { /* full */ }
};

const parseCatalog = (raw) => {
  try {
    if (!raw) return [];
    const p = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return p && typeof p === 'object' ? Object.values(p).filter((i) => i?.name) : [];
  } catch (e) { return []; }
};

const Row = ({ name, image, right, rightColor, imgUrl, s }) => (
  <View style={s.row}>
    {imgUrl(image, name) ? <Image source={{ uri: imgUrl(image, name) }} style={s.rowImg} resizeMode="contain" /> : <View style={s.rowImg} />}
    <Text style={s.rowName} numberOfLines={1}>{name}</Text>
    <Text style={[s.rowRight, rightColor && { color: rightColor }]} numberOfLines={1}>{right}</Text>
  </View>
);

const Segment = ({ options, value, onChange, s }) => (
  <View style={s.seg}>
    {options.map((o) => (
      <TouchableOpacity key={o.key} style={[s.segBtn, value === o.key && s.segOn]} onPress={() => onChange(o.key)} activeOpacity={0.8}>
        <Text style={[s.segText, value === o.key && s.segTextOn]}>{o.label}</Text>
      </TouchableOpacity>
    ))}
  </View>
);

const MoreButton = ({ label, locked, onPress, s }) => (
  <TouchableOpacity style={s.more} onPress={onPress} activeOpacity={0.8}>
    <Text style={s.moreText}>{label}</Text>
    {locked ? <View style={s.proPill}><Text style={s.proText}>PRO</Text></View> : <Icon name="chevron-down" size={14} color={s.moreText.color} />}
  </TouchableOpacity>
);

const DIFF_CHECK_MS = 15 * 60 * 1000; // same as MyValueChangesCard; 304 when unchanged

const AnalyticsScreen = ({ navigation, route }) => {
  const { theme, single_offer_wall, fetchStockData } = useGlobalState();
  const { localState } = useLocalState();
  const { t } = useTranslation();
  const isDark = theme === 'dark';
  const c = getThemeColors(isDark);
  const s = useMemo(() => makeStyles(c, isDark), [c, isDark]);
  const isPro = !!localState.isPro;

  const [analytics, setAnalytics] = useState(() => readCache('analytics', ANALYTICS_CACHE_MS)?.data || null);
  const [loading, setLoading] = useState(!analytics);
  const [refreshing, setRefreshing] = useState(false);
  const [month, setMonth] = useState(() => readCache(MONTH_CACHE_KEY, MONTH_CACHE_MS)?.data || null);
  const [monthLoading, setMonthLoading] = useState(false);
  const [valTab, setValTab] = useState('up');
  const [findTab, setFindTab] = useState('hard');
  const [open, setOpen] = useState({}); // Pro: expanded lists
  const [offer, setOffer] = useState({ visible: false, trigger: null });
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState(null); // Check any pet result
  const [diffText, setDiffText] = useState(undefined); // undefined = not loaded yet
  const [updTab, setUpdTab] = useState('up');
  const pushAt = route?.params?.fromPush ? route?.params?.pushAt || 1 : 0;

  const catalog = useMemo(() => parseCatalog(localState.data), [localState.data]);
  // Some lists (wishlists) carry no image; fall back to the catalogue row by name.
  const catalogImage = useMemo(() => {
    const m = new Map();
    catalog.forEach((i) => { if (i.image) m.set(String(i.name).toLowerCase(), i.image); });
    return m;
  }, [catalog]);
  const imgUrl = useCallback((image, name) => {
    image = image || catalogImage.get(String(name || '').toLowerCase());
    if (!image) return '';
    if (/^https?:/.test(image)) return image;
    const base = typeof localState.imgurl === 'string' ? localState.imgurl.replace(/"/g, '').replace(/\/$/, '') : '';
    return `${base}/${String(image).replace(/^\//, '')}`;
  }, [localState.imgurl, catalogImage]);

  const fetchAnalytics = useCallback(async (force = false) => {
    const cached = readCache('analytics', ANALYTICS_CACHE_MS);
    if (cached?.fresh && !force) { setAnalytics(cached.data); return cached.data; }
    try {
      const res = await fetch(`${ANALYTICS_CDN_URL}?cb=${Date.now()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      writeCache('analytics', data);
      setAnalytics(data);
      return data;
    } catch (e) {
      if (cached?.data) setAnalytics(cached.data);
      return cached?.data || null;
    }
  }, []);

  const fetchMonth = useCallback(async (a, force = false) => {
    const cached = readCache(MONTH_CACHE_KEY, MONTH_CACHE_MS);
    if (cached?.fresh && !force) { setMonth(cached.data); return; }
    if (!a || catalog.length === 0) return;
    setMonthLoading(true);
    try {
      const m = await loadMonthChanges(valueCandidates(a), catalog);
      writeCache(MONTH_CACHE_KEY, m);
      setMonth(m);
    } finally { setMonthLoading(false); }
  }, [catalog]);

  // The stack header (App.js) says "Market Analytics"; the screen is now just "Market".
  useEffect(() => { navigation.setOptions?.({ title: t('market.title') }); }, [navigation, t]);

  useEffect(() => {
    let live = true;
    (async () => {
      const a = await fetchAnalytics();
      if (!live) return;
      setLoading(false);
      fetchMonth(a);
    })();
    trackGrowthEvent('market_open', { pro: isPro ? 1 : 0 });
    return () => { live = false; };
  }, [fetchAnalytics, fetchMonth]); // eslint-disable-line react-hooks/exhaustive-deps

  // Last value update. A value push (pushAt changes on every tap) loads it
  // fresh and asks GlobelStats for newer values once.
  useEffect(() => {
    let live = true;
    if (pushAt) fetchStockData?.(false, { checkNow: true });
    fetchValueChangesText(pushAt ? { fresh: true } : { maxAgeMs: DIFF_CHECK_MS })
      .then((text) => { if (live) setDiffText(text || null); });
    if (pushAt) trackGrowthEvent('market_open_push', {});
    return () => { live = false; };
  }, [pushAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const onRefresh = async () => {
    setRefreshing(true);
    const a = await fetchAnalytics(true);
    const [, text] = await Promise.all([fetchMonth(a, true), fetchValueChangesText({ maxAgeMs: 0 })]);
    if (text) setDiffText(text);
    setRefreshing(false);
  };

  const lockOr = (trigger, key) => {
    if (isPro) { setOpen((o) => ({ ...o, [key]: !o[key] })); return; }
    trackGrowthEvent('market_lock_tap', { spot: trigger });
    setOffer({ visible: true, trigger });
  };

  // ── Check any pet (Pro) ──
  const suggestions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    return catalog.filter((i) => isMatch(i.name, q)).slice(0, 6);
  }, [query, catalog]);
  const pickPet = async (item) => {
    setQuery('');
    const market = petMarket(analytics, item.name);
    setPicked({ item, market, change: null, loading: true });
    trackGrowthEvent('market_pet_check', {});
    try {
      const { points, status } = await loadItemHistory(item, 'D', { appendCurrent: true });
      setPicked({ item, market, change: status === 'ok' ? changeOverDays(points) : null, loading: false });
    } catch (e) { setPicked({ item, market, change: null, loading: false }); }
  };

  const ago = useMemo(() => {
    const ts = analytics?.updatedAt || (analytics?.computedAt ? Date.parse(analytics.computedAt) : 0);
    if (!ts) return '';
    const h = Math.max(0, Math.round((Date.now() - ts) / 3600000));
    return h < 1 ? t('market.updated_now') : h < 48 ? t('market.updated_hours', { n: h }) : t('market.updated_days', { n: Math.round(h / 24) });
  }, [analytics, t]);

  const wanted = useMemo(() => mostWanted(analytics), [analytics]);
  const asked = useMemo(() => askedInTrades(analytics), [analytics]);
  const hard = useMemo(() => hardToFind(analytics), [analytics]);
  const easy = useMemo(() => easyToFind(analytics), [analytics]);
  const vals = (valTab === 'up' ? month?.up : month?.down) || [];
  const upd = useMemo(() => latestUpdate(diffText), [diffText]);
  const updRows = updTab === 'up' ? upd.up : upd.down;
  const updDate = upd.days == null ? '' : upd.days === 0
    ? t('market.update_today', { defaultValue: 'Today' })
    : t('market.update_days', { defaultValue: '{{n}} days ago', n: upd.days });
  const ownedPets = Array.isArray(localState?.ownedPets) ? localState.ownedPets : null;
  const wishlistPets = Array.isArray(localState?.wishlistPets) ? localState.wishlistPets : null;
  const fair = fairPct(analytics?.statusDistribution);
  const find = findTab === 'hard' ? hard : easy;

  if (loading && !analytics) {
    return <View style={[s.screen, s.center]}><ActivityIndicator size="large" color="#FF6666" /></View>;
  }

  return (
    <View style={s.screen}>
      <ScrollView contentContainerStyle={s.pad} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
        {/* The player's own pets in the last update (nothing when none moved) */}
        {diffText !== undefined && (
          <MyValueChangesCard owned={ownedPets} wishlist={wishlistPets} isDarkMode={isDark}
            imageBase={localState?.imgurl} diffText={diffText} dismissible={false} />
        )}
        {!analytics ? (
          <View style={s.card}><Text style={s.sub}>{t('market.no_data')}</Text></View>
        ) : (
          <>
            {!!ago && <Text style={s.updated}>{ago}</Text>}

            {/* Stats */}
            <View style={s.stats}>
              <View style={s.stat}><Text style={s.statNum}>{(analytics.tradeVolume?.thisWeek || 0).toLocaleString()}</Text><Text style={s.statLbl}>{t('market.trades_week')}</Text></View>
              {fair != null && <View style={s.stat}><Text style={s.statNum}>{fair}%</Text><Text style={s.statLbl}>{t('market.fair_share')}</Text></View>}
            </View>

            {/* Check any pet (Pro) */}
            {isPro ? (
              <View style={s.search}>
                <Icon name="search" size={16} color={c.textMuted} />
                <TextInput style={s.searchInput} placeholder={t('market.check_pet')} placeholderTextColor={c.placeholder} value={query} onChangeText={setQuery} autoCorrect={false} />
              </View>
            ) : (
              <TouchableOpacity style={s.search} onPress={() => lockOr('analytics_search', 'search')} activeOpacity={0.8}>
                <Icon name="search" size={16} color={c.textMuted} />
                <Text style={[s.searchInput, { color: c.placeholder }]}>{t('market.check_pet')}</Text>
                <View style={s.proPill}><Text style={s.proText}>PRO</Text></View>
              </TouchableOpacity>
            )}
            {suggestions.length > 0 && (
              <View style={s.card}>
                {suggestions.map((i) => (
                  <TouchableOpacity key={String(i.id || i.name)} onPress={() => pickPet(i)}>
                    <Row name={i.name} image={i.image} right="" imgUrl={imgUrl} s={s} />
                  </TouchableOpacity>
                ))}
              </View>
            )}
            {picked && (
              <View style={s.card}>
                <View style={s.cardHead}>
                  <Text style={s.cardTitle} numberOfLines={1}>{picked.item.name}</Text>
                  <TouchableOpacity onPress={() => setPicked(null)}><Icon name="close" size={18} color={c.textMuted} /></TouchableOpacity>
                </View>
                {picked.loading ? <ActivityIndicator color="#FF6666" /> : (
                  <Text style={[s.big, picked.change && { color: picked.change.pct >= 0 ? UP : DOWN }]}>
                    {picked.change ? t(picked.change.pct >= 0 ? 'market.pet_value_up' : 'market.pet_value_down', { pct: Math.abs(picked.change.pct) }) : t('market.pet_value_same')}
                  </Text>
                )}
                <Text style={s.sub}>{t('market.pet_counts', picked.market)}</Text>
              </View>
            )}

            {/* Last value update (diff.json): what the "values updated" push was about */}
            {(upd.up.length > 0 || upd.down.length > 0) && (
              <View style={s.card}>
                <View style={s.cardHead}>
                  <Text style={s.cardTitle}>{t('market.value_update', { defaultValue: 'Last value update' })}</Text>
                  {!!updDate && <Text style={[s.cardTag, upd.stale && { color: DOWN }]}>{updDate}</Text>}
                </View>
                {upd.stale && <Text style={s.sub}>{t('market.update_old', { defaultValue: 'No value changes since then. Values are still current.' })}</Text>}
                <Segment s={s} value={updTab} onChange={setUpdTab} options={[
                  { key: 'up', label: `${t('market.went_up')} (${upd.up.length})` },
                  { key: 'down', label: `${t('market.went_down')} (${upd.down.length})` },
                ]} />
                {updRows.length === 0 ? (
                  <Text style={s.sub}>{t('market.no_changes')}</Text>
                ) : (open.update ? updRows : updRows.slice(0, FREE_VALUE_ROWS)).map((x) => (
                  <Row key={`${x.type}|${x.name}`} name={x.variant ? `${x.name} · ${x.variant}` : x.name} image={x.image} imgUrl={imgUrl} s={s}
                    right={`${showValue(x.from)} → ${showValue(x.to)}  ${x.pct > 0 ? '▲' : '▼'}${Math.abs(x.pct)}%`}
                    rightColor={x.pct > 0 ? UP : DOWN} />
                ))}
                {updRows.length > FREE_VALUE_ROWS && (
                  <MoreButton s={s} locked={!isPro} onPress={() => lockOr('analytics_all_movers', 'update')}
                    label={open.update ? t('market.show_less') : t('market.see_all_changes', { n: upd.up.length + upd.down.length })} />
                )}
              </View>
            )}

            {/* Values this month */}
            <View style={s.card}>
              <View style={s.cardHead}><Text style={s.cardTitle}>{t('market.values_month')}</Text><Text style={s.cardTag}>{t('market.last_30')}</Text></View>
              <Segment s={s} value={valTab} onChange={setValTab} options={[{ key: 'up', label: t('market.went_up') }, { key: 'down', label: t('market.went_down') }]} />
              {monthLoading && !month ? <ActivityIndicator color="#FF6666" style={s.spin} /> : vals.length === 0 ? (
                <Text style={s.sub}>{t('market.no_changes')}</Text>
              ) : (open.values ? vals : vals.slice(0, FREE_VALUE_ROWS)).map((x) => (
                <Row key={x.name} name={x.name} image={x.image} imgUrl={imgUrl} s={s}
                  right={`${x.pct > 0 ? '▲ +' : '▼ '}${x.pct}%`} rightColor={x.pct > 0 ? UP : DOWN} />
              ))}
              {vals.length > FREE_VALUE_ROWS && (
                <MoreButton s={s} locked={!isPro} onPress={() => lockOr('analytics_all_movers', 'values')}
                  label={open.values ? t('market.show_less') : t('market.see_all_changes', { n: (month?.up?.length || 0) + (month?.down?.length || 0) })} />
              )}
            </View>

            {/* Most wanted (wishlists) */}
            {wanted.length > 0 && (
              <View style={s.card}>
                <View style={s.cardHead}><Text style={s.cardTitle}>{t('market.most_wanted')}</Text><Text style={s.cardTag}>{t('market.wishlists')}</Text></View>
                <Text style={s.sub}>{t('market.most_wanted_sub')}</Text>
                {(open.wanted ? wanted.slice(0, 50) : wanted.slice(0, FREE_ROWS)).map((x) => (
                  <Row key={x.name} name={x.name} image={x.image} imgUrl={imgUrl} s={s} right={t('market.players', { n: x.count })} />
                ))}
                <MoreButton s={s} locked={!isPro} onPress={() => lockOr('analytics_full_demand', 'wanted')} label={open.wanted ? t('market.show_less') : t('market.see_top', { n: 50 })} />
              </View>
            )}

            {/* Asked for in trades (20+) */}
            {asked.length > 0 && (
              <View style={s.card}>
                <View style={s.cardHead}><Text style={s.cardTitle}>{t('market.asked')}</Text><Text style={s.cardTag}>{t('market.this_week')}</Text></View>
                <Text style={s.sub}>{t('market.asked_sub', { n: MIN_TRADES })}</Text>
                {asked.slice(0, FREE_ROWS).map((x) => (
                  <Row key={x.name} name={x.name} image={x.image} imgUrl={imgUrl} s={s} right={t('market.trades_n', { n: x.count })} />
                ))}
              </View>
            )}

            {/* Hard / easy to find */}
            {(hard.length > 0 || easy.length > 0) && (
              <View style={s.card}>
                <View style={s.cardHead}><Text style={s.cardTitle}>{t('market.find_title')}</Text><Text style={s.cardTag}>{t('market.this_week')}</Text></View>
                <Segment s={s} value={findTab} onChange={setFindTab} options={[{ key: 'hard', label: t('market.hard') }, { key: 'easy', label: t('market.easy') }]} />
                {(open.find ? find.slice(0, 30) : find.slice(0, FREE_VALUE_ROWS)).map((x) => (
                  <Row key={x.name} name={x.name} image={x.image} imgUrl={imgUrl} s={s}
                    right={findTab === 'hard' ? t('market.want_offer', { want: x.want, offer: x.offer }) : t('market.offered_n', { n: x.count })} />
                ))}
                {find.length > FREE_VALUE_ROWS && (
                  <MoreButton s={s} locked={!isPro} onPress={() => lockOr('analytics_full_supply', 'find')} label={open.find ? t('market.show_less') : t('market.see_full')} />
                )}
              </View>
            )}

            <Text style={s.foot}>{t('market.footer', { n: (analytics.tradeVolume?.thisWeek || 0).toLocaleString() })}</Text>
          </>
        )}
      </ScrollView>

      <ScreenBottomBanner background={c.bg} collapsible />
      <SubscriptionScreen
        trigger={offer.trigger}
        visible={offer.visible}
        onClose={() => setOffer({ visible: false, trigger: null })}
        track="Analytics"
        showoffer={!single_offer_wall}
        oneWallOnly={single_offer_wall}
      />
    </View>
  );
};

const makeStyles = (c, isDark) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: c.bg },
  center: { alignItems: 'center', justifyContent: 'center' },
  updated: { fontSize: 11, color: c.textSecondary, textAlign: 'right' },
  pad: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 40, gap: 10 },
  stats: { flexDirection: 'row', gap: 10 },
  stat: { flex: 1, borderRadius: 14, padding: 12, backgroundColor: isDark ? c.bgAlt : '#fff' },
  statNum: { fontSize: 20, fontWeight: '800', color: c.text },
  statLbl: { fontSize: 11, color: c.textSecondary, marginTop: 2 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 12, paddingHorizontal: 12, height: 44, borderWidth: 1, borderColor: c.border, backgroundColor: isDark ? c.bgAlt : '#fff' },
  searchInput: { flex: 1, fontSize: 14, color: c.text },
  proPill: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, backgroundColor: '#F59E0B' },
  proText: { color: '#fff', fontSize: 10, fontWeight: '900' },
  card: { borderRadius: 16, padding: 12, backgroundColor: isDark ? c.bgAlt : '#fff' },
  cardHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, marginBottom: 2 },
  cardTitle: { fontSize: 16, fontWeight: '800', color: c.text, flexShrink: 1 },
  cardTag: { fontSize: 11, color: c.textSecondary },
  sub: { fontSize: 12, color: c.textSecondary, marginBottom: 6, lineHeight: 17 },
  big: { fontSize: 16, fontWeight: '800', color: c.text, marginVertical: 4 },
  spin: { marginVertical: 12 },
  seg: { flexDirection: 'row', borderRadius: 10, padding: 3, marginVertical: 6, backgroundColor: isDark ? c.bgElevated : '#F1F5F9' },
  segBtn: { flex: 1, borderRadius: 8, paddingVertical: 7, alignItems: 'center' },
  segOn: { backgroundColor: isDark ? c.bgAlt : '#fff' },
  segText: { fontSize: 13, fontWeight: '700', color: c.textSecondary },
  segTextOn: { color: c.text },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border },
  rowImg: { width: 34, height: 34, borderRadius: 8 },
  rowName: { flex: 1, fontSize: 14, fontWeight: '600', color: c.text },
  rowRight: { fontSize: 13, fontWeight: '700', color: c.textSecondary },
  more: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 8, paddingVertical: 9, borderRadius: 10, borderWidth: 1, borderStyle: 'dashed', borderColor: c.border },
  moreText: { fontSize: 13, fontWeight: '700', color: c.textSecondary },
  foot: { fontSize: 11, color: c.textSecondary, textAlign: 'center', marginTop: 4, paddingHorizontal: 16 },
});

export default AnalyticsScreen;
