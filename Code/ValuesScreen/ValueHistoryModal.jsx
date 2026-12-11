/**
 * ValueHistoryModal.jsx — the item detail screen.
 *
 * Opened by tapping a row in the Values list (browse mode only — in the
 * chat/settings pickers a tap still adds the item to the selection).
 *
 * 2026-12-11: grew from a bottom sheet with only the value chart into a full
 * screen: chart, every version's value, pet facts (release date, event, price,
 * limited / trade-only) and the written guide from adoptmevalues.app (about,
 * how to get it, Neon & Mega Neon look, tips, questions) in the app language.
 * The guide comes from one ~1.3 KB CDN file per pet (petGuideHelper.js);
 * items without one (stickers, toys, …) show the chart part only.
 *
 * Chart coverage is uneven by design of the upstream data: 729 of 762 pets
 * chart cleanly, but most stickers and pet wear have a single snapshot or
 * nothing at all. Every non-chartable case gets an explicit empty state rather
 * than a blank or misleadingly flat graph.
 */

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  View,
  Text,
  Image,
  Modal,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  useWindowDimensions,
} from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { getThemeColors } from '../Helper/themeColors';
import ValueHistoryChart from './ValueHistoryChart';
import TradeActivityBlock from './TradeActivityBlock';
import config from '../Helper/Environment';
import { useModalWindowInsets } from '../Helper/useNavBarInset';
import ScreenBottomBanner from '../Ads/ScreenBottomBanner';
import {
  SERIES,
  loadItemHistory,
  getCurrentValueFor,
} from '../Helper/valueHistoryHelper';
import { loadPetGuide } from '../Helper/petGuideHelper';

const isPetType = (type) => ['PETS', 'PET'].includes(String(type || '').toUpperCase());

// Chart ranges (2026-11-05, features LOG batch 3). Points are dated
// 'YYYY-MM-DD'; a range keeps the points on/after its cutoff plus the one just
// before it, so the line starts at the value the range opened with.
const RANGES = [
  { key: '1m', days: 30, label: '1M' },
  { key: '3m', days: 91, label: '3M' },
  { key: '1y', days: 365, label: '1Y' },
  { key: 'all', days: null, label: null },
];

const pointsInRange = (points, days) => {
  if (!days || points.length < 2) return points;
  const cutoff = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const first = points.findIndex((p) => String(p.date) >= cutoff);
  if (first === -1) return points.slice(-2);
  return points.slice(Math.max(0, first - 1));
};

// The feed stores this as a double-encoded string ('"true"'), so a plain
// truthiness check passes for '"false"' too.
const hasFlyRide = (item) =>
  String(item?.['fly&ride?'] ?? '').replace(/"/g, '').toLowerCase() === 'true';

const formatValue = (n) => {
  const num = Number(n) || 0;
  return num.toLocaleString(undefined, {
    maximumFractionDigits: Math.abs(num) < 0.01 ? 4 : 2,
  });
};

const formatDate = (iso, lng) => {
  if (!iso) return '';
  const d = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return d.toLocaleDateString(lng, { day: 'numeric', month: 'short', year: 'numeric' });
  } catch (e) {
    return iso;
  }
};

const formatPrice = (price, t) =>
  (price || [])
    .filter((p) => p && !p.off)
    .slice(0, 2)
    .map((p) => {
      if (String(p.c).toLowerCase() === 'free') return t('value.detail.free');
      const amount = Number(p.n);
      return `${Number.isFinite(amount) ? amount.toLocaleString() : p.n} ${p.c}${p.s ? ` (${p.s})` : ''}`;
    })
    .join(' / ');

// VERSION_SERIES: the "All versions" tiles. Fly & Ride stays a chart tab only.
const VERSION_SERIES = [
  { key: 'D', labelKey: 'value.detail.v_regular' },
  { key: 'N', labelKey: 'value.detail.v_neon' },
  { key: 'M', labelKey: 'value.detail.v_mega' },
];

// liveValues=false: the item's own values are from another source (GG) than
// the history feed (Elvebredd), so the chart shows the feed alone.
const ValueHistoryModal = ({
  visible,
  item,
  imageUrl,
  isDarkMode,
  onClose,
  liveValues = true,
  rarityColor,
  demand,
  liquidity,
}) => {
  const { t, i18n } = useTranslation();
  const lng = i18n.language || 'en';
  const { width: screenWidth } = useWindowDimensions();
  const c = getThemeColors(isDarkMode);
  const styles = useMemo(() => getStyles(c), [c]);
  // Drawn edge-to-edge: the header clears the status bar, the banner the nav bar.
  const insets = useModalWindowInsets();

  const [seriesKey, setSeriesKey] = useState('D');
  const [state, setState] = useState({ status: 'loading', points: [] });
  // Guards against a slow fetch for item A resolving after the user has already
  // opened item B.
  const requestRef = useRef(0);

  const [guide, setGuide] = useState(null);
  const [openFaq, setOpenFaq] = useState(0);
  const isPet = isPetType(item?.type);

  // Which bands make sense for this item. Neon/Mega/Fly&Ride are pet-only
  // concepts; showing them on a sticker would offer four identical empty charts.
  const availableSeries = useMemo(() => {
    if (!item) return [];
    if (!isPetType(item.type)) return SERIES.filter((s) => s.key === 'D');
    return SERIES.filter((s) => {
      if (s.key === 'FR') return hasFlyRide(item);
      return true;
    });
  }, [item]);

  // Reset to the default band whenever a different item opens, and drop a
  // selection the new item doesn't offer.
  useEffect(() => {
    if (!visible || !item) return;
    setSeriesKey((prev) =>
      availableSeries.some((s) => s.key === prev) ? prev : (availableSeries[0]?.key || 'D')
    );
  }, [visible, item, availableSeries]);

  const fetchHistory = useCallback(async () => {
    if (!visible || !item) return;
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    setState({ status: 'loading', points: [] });
    try {
      const result = await loadItemHistory(item, seriesKey, { appendCurrent: liveValues });
      if (requestRef.current !== requestId) return; // superseded
      setState(result);
    } catch (e) {
      if (requestRef.current !== requestId) return;
      setState({ status: 'error', points: [] });
    }
  }, [visible, item, seriesKey, liveValues]);

  useEffect(() => {
    fetchHistory();
  }, [fetchHistory]);

  // Guide + facts: pets only, one small cached file per pet and language.
  useEffect(() => {
    let alive = true;
    setGuide(null);
    setOpenFaq(0);
    if (!visible || !item || !isPetType(item.type)) return undefined;
    loadPetGuide(item.name, lng)
      .then((g) => { if (alive) setGuide(g); })
      .catch(() => {});
    return () => { alive = false; };
  }, [visible, item, lng]);

  const [rangeKey, setRangeKey] = useState('all');
  const activeRange = RANGES.find((r) => r.key === rangeKey) || RANGES[RANGES.length - 1];
  const rangePoints = useMemo(() => pointsInRange(state.points, activeRange.days), [state.points, activeRange]);
  const activeSpec = SERIES.find((s) => s.key === seriesKey) || SERIES[0];
  const chartWidth = Math.min(screenWidth, 560) - 24 - 24; // screen − page margin − card padding

  const stats = useMemo(() => {
    const pts = rangePoints;
    if (!pts.length) return null;
    const values = pts.map((p) => p.value);
    const current = (liveValues ? getCurrentValueFor(item, seriesKey) : null) ?? values[values.length - 1];
    const start = values[0];
    return {
      high: Math.max(...values),
      low: Math.min(...values),
      current,
      change: start > 0 && pts.length > 1 ? ((values[values.length - 1] - start) / start) * 100 : null,
      count: state.points.length,
    };
  }, [rangePoints, state.points.length, item, seriesKey, liveValues]);

  const versions = useMemo(() => {
    if (!item || !isPetType(item.type)) return [];
    return VERSION_SERIES.map((v) => ({
      ...v,
      color: (SERIES.find((s) => s.key === v.key) || SERIES[0]).color,
      value: getCurrentValueFor(item, v.key),
    })).filter((v) => v.value != null);
  }, [item]);

  const facts = guide?.facts;
  const factRows = useMemo(() => {
    if (!facts) return [];
    const rows = [];
    if (facts.r) rows.push({ k: t('value.detail.came_out'), v: formatDate(facts.r, lng) });
    if (facts.left) rows.push({ k: t('value.detail.left_game'), v: formatDate(facts.left, lng) });
    if (facts.ev) rows.push({ k: t('value.detail.event'), v: facts.ev });
    const price = formatPrice(facts.price, t);
    if (price) rows.push({ k: t('value.detail.original_price'), v: price });
    if (facts.eggs?.length) rows.push({ k: t('value.detail.eggs'), v: facts.eggs.slice(0, 3).join(', ') });
    if (facts.st) {
      const no = facts.st === 'trade';
      rows.push({
        k: t('value.detail.get_now'),
        v: no ? t('value.detail.get_now_no') : t('value.detail.get_now_yes'),
        color: no ? '#dc2626' : '#16a34a',
      });
    }
    return rows;
  }, [facts, lng, t]);

  const renderChartBody = () => {
    if (state.status === 'loading') {
      return (
        <View style={styles.stateBox}>
          <ActivityIndicator color={activeSpec.color} />
        </View>
      );
    }

    if (state.status === 'ok') {
      return (
        <ValueHistoryChart
          points={rangePoints}
          color={activeSpec.color}
          isDarkMode={isDarkMode}
          width={chartWidth}
        />
      );
    }

    const copy = {
      thin: {
        icon: 'analytics-outline',
        title: t('value.history.thin_title', { defaultValue: 'History not available for this item' }),
        body: t('value.history.thin_body', {
          defaultValue: 'Only one price has been recorded so far, so there is nothing to chart yet. It will appear once a second value is published.',
        }),
      },
      none: {
        icon: 'help-circle-outline',
        title: t('value.history.none_title', { defaultValue: 'History not available for this item' }),
        body: t('value.history.none_body', {
          defaultValue: "This item isn't tracked in the value-history feed. Most pets and eggs are covered; newer and cosmetic items often aren't.",
        }),
      },
      error: {
        icon: 'cloud-offline-outline',
        title: t('value.history.error_title', { defaultValue: "Couldn't load history" }),
        body: t('value.history.error_body', { defaultValue: 'Check your connection and try again.' }),
      },
    }[state.status] || {};

    return (
      <View style={styles.stateBox}>
        <Icon name={copy.icon} size={30} color={c.textMuted} />
        <Text style={styles.stateTitle}>{copy.title}</Text>
        <Text style={styles.stateBody}>{copy.body}</Text>
        {state.status === 'error' && (
          <TouchableOpacity style={styles.retryBtn} onPress={fetchHistory} activeOpacity={0.85}>
            <Text style={styles.retryText}>
              {t('value.history.retry', { defaultValue: 'Try again' })}
            </Text>
          </TouchableOpacity>
        )}
      </View>
    );
  };

  if (!item) return null;

  const rarityLabel = item.rarity
    ? t(`rarities.${String(item.rarity).trim().replace(/[\s_]+/g, '-').toUpperCase()}`, { defaultValue: item.rarity })
    : null;
  const rc = rarityColor || '#888';
  const hasText = !!(guide && (guide.summary || guide.howToGet || guide.neon || guide.megaNeon || guide.tips?.length || guide.faq?.length));

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View style={[styles.page, { paddingTop: insets.top }]}>
        <View style={styles.topBar}>
          <TouchableOpacity
            onPress={onClose}
            style={styles.backBtn}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel={t('value.detail.back')}
          >
            <Icon name="arrow-back" size={24} color={c.text} />
          </TouchableOpacity>
          <Text style={styles.topTitle} numberOfLines={1}>{item.name}</Text>
        </View>

        <ScrollView style={styles.flex} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          {/* Hero */}
          <View style={[styles.card, styles.hero]}>
            {!!imageUrl && (
              <View style={[styles.heroImgWrap, { backgroundColor: rc + '18' }]}>
                <Image resizeMethod="resize" source={{ uri: imageUrl }} style={styles.heroImg} resizeMode="contain" />
              </View>
            )}
            <View style={styles.flex}>
              <Text style={styles.heroName} numberOfLines={2}>{item.name}</Text>
              <View style={styles.chipRow}>
                {!!rarityLabel && (
                  <View style={[styles.chip, { backgroundColor: rc + '20' }]}>
                    <View style={[styles.chipDot, { backgroundColor: rc }]} />
                    <Text style={[styles.chipText, { color: rc }]}>{rarityLabel}</Text>
                  </View>
                )}
                {!rarityLabel && (
                  <View style={[styles.chip, { backgroundColor: c.tagBg }]}>
                    <Text style={[styles.chipText, { color: c.textSecondary }]}>
                      {t(`categories.${String(item.type || '').toUpperCase()}`, { defaultValue: item.type })}
                    </Text>
                  </View>
                )}
                {facts?.lim && (
                  <View style={[styles.chip, { backgroundColor: '#f59e0b22' }]}>
                    <Text style={[styles.chipText, { color: '#d97706' }]}>{t('value.detail.limited')}</Text>
                  </View>
                )}
                {facts?.st === 'trade' && (
                  <View style={[styles.chip, { backgroundColor: '#dc262618' }]}>
                    <Text style={[styles.chipText, { color: '#dc2626' }]}>{t('value.detail.trade_only')}</Text>
                  </View>
                )}
                {facts?.st === 'avail' && (
                  <View style={[styles.chip, { backgroundColor: '#16a34a18' }]}>
                    <Text style={[styles.chipText, { color: '#16a34a' }]}>{t('value.detail.available')}</Text>
                  </View>
                )}
              </View>
              {!!facts?.ev && <Text style={styles.heroSub} numberOfLines={1}>{facts.ev}</Text>}
            </View>
          </View>

          {/* Version tabs for the chart */}
          {availableSeries.length > 1 && (
            <View style={styles.seriesRow}>
              {availableSeries.map((s) => {
                const isActive = s.key === seriesKey;
                return (
                  <TouchableOpacity
                    key={s.key}
                    style={[styles.seriesBtn, isActive && { backgroundColor: s.color, borderColor: s.color }]}
                    onPress={() => setSeriesKey(s.key)}
                    activeOpacity={0.85}
                  >
                    <Text style={[styles.seriesText, isActive && styles.seriesTextActive]}>
                      {t(s.labelKey, { defaultValue: s.fallback })}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          )}

          {/* Value + chart */}
          <View style={styles.card}>
            {renderChartBody()}

            {state.status === 'ok' && stats && (
              <>
                <View style={styles.rangeRow}>
                  {RANGES.map((r) => {
                    const on = r.key === rangeKey;
                    return (
                      <TouchableOpacity
                        key={r.key}
                        style={[styles.rangeBtn, on && styles.rangeBtnActive]}
                        onPress={() => setRangeKey(r.key)}
                        activeOpacity={0.85}
                        accessibilityRole="button"
                        accessibilityState={{ selected: on }}
                      >
                        <Text style={[styles.rangeText, on && styles.rangeTextActive]}>
                          {r.label || t('history_range.all', { defaultValue: 'All' })}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                <View style={styles.statsRow}>
                  <Stat
                    label={rangeKey === 'all' ? t('value.history.stat_high', { defaultValue: 'All-time high' }) : t('history_range.high', { defaultValue: 'High' })}
                    value={formatValue(stats.high)}
                    styles={styles}
                  />
                  <Stat
                    label={rangeKey === 'all' ? t('value.history.stat_low', { defaultValue: 'All-time low' }) : t('history_range.low', { defaultValue: 'Low' })}
                    value={formatValue(stats.low)}
                    styles={styles}
                  />
                  {demand ? (
                    <Stat label={t('value.detail.demand')} value={`\u{1F525} ${demand.label}`} styles={styles} />
                  ) : (
                    <Stat label={t('value.history.stat_current', { defaultValue: 'Current' })} value={formatValue(stats.current)} styles={styles} />
                  )}
                </View>
                <Text style={styles.footnote}>
                  {t('value.history.recorded_prices', { count: stats.count })}
                  {!liveValues ? ` · ${t('value.history.elvebredd_only')}` : ''}
                </Text>
              </>
            )}
          </View>

          {/* Every version's value at a glance */}
          {versions.length > 1 && (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>{t('value.detail.all_versions')}</Text>
              <View style={styles.versionRow}>
                {versions.map((v) => (
                  <View key={v.key} style={[styles.versionBox, { backgroundColor: v.color + '1c' }]}>
                    <Text style={[styles.versionLabel, { color: v.color }]} numberOfLines={1}>{t(v.labelKey)}</Text>
                    <Text style={styles.versionValue} numberOfLines={1}>{formatValue(v.value)}</Text>
                  </View>
                ))}
              </View>
              {!!liquidity && (
                <Text style={[styles.liquidity, liquidity !== 'fast' && styles.liquiditySlow]}>
                  {liquidity === 'fast' ? '\u{26A1} ' : '\u{1F422} '}
                  {t(liquidity === 'fast' ? 'trade_advice.tag_fast' : 'trade_advice.tag_slow')}
                </Text>
              )}
            </View>
          )}

          {/* Pet facts */}
          {factRows.length > 0 && (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>{t('value.detail.facts')}</Text>
              {factRows.map((r, i) => (
                <View key={r.k} style={[styles.factRow, i === factRows.length - 1 && styles.factRowLast]}>
                  <Text style={styles.factKey}>{r.k}</Text>
                  <Text style={[styles.factVal, r.color && { color: r.color }]}>{r.v}</Text>
                </View>
              ))}
            </View>
          )}

          {hasText && guide.fb && <Text style={styles.fbNote}>{t('value.detail.english_note')}</Text>}

          {!!guide?.summary && (
            <Section title={t('value.detail.about')} styles={styles}>
              <Text style={styles.body}>{guide.summary}</Text>
            </Section>
          )}

          {!!guide?.howToGet && (
            <Section title={t('value.detail.how_to_get')} styles={styles}>
              <Text style={styles.body}>{guide.howToGet}</Text>
            </Section>
          )}

          {!!(guide?.neon || guide?.megaNeon) && (
            <Section title={t('value.detail.looks')} styles={styles}>
              <View style={styles.lookRow}>
                {!!guide.neon && (
                  <View style={[styles.lookBox, { backgroundColor: '#2ecc711c' }]}>
                    <Text style={[styles.lookTitle, { color: '#22a85a' }]}>{t('value.detail.v_neon')}</Text>
                    <Text style={styles.lookBody}>{guide.neon}</Text>
                  </View>
                )}
                {!!guide.megaNeon && (
                  <View style={[styles.lookBox, { backgroundColor: '#9b59b61c' }]}>
                    <Text style={[styles.lookTitle, { color: '#9b59b6' }]}>{t('value.detail.v_mega')}</Text>
                    <Text style={styles.lookBody}>{guide.megaNeon}</Text>
                  </View>
                )}
              </View>
            </Section>
          )}

          {!!guide?.tips?.length && (
            <Section title={t('value.detail.tips')} styles={styles}>
              {guide.tips.map((tip) => (
                <View key={tip} style={styles.tipRow}>
                  <Text style={styles.tipDot}>{'•'}</Text>
                  <Text style={[styles.body, styles.flex]}>{tip}</Text>
                </View>
              ))}
            </Section>
          )}

          {!!guide?.faq?.length && (
            <Section title={t('value.detail.faq')} styles={styles}>
              {guide.faq.map((f, i) => {
                const open = openFaq === i;
                return (
                  <TouchableOpacity
                    key={f.q}
                    style={[styles.faqItem, i === 0 && styles.faqFirst]}
                    onPress={() => setOpenFaq(open ? -1 : i)}
                    activeOpacity={0.8}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: open }}
                  >
                    <View style={styles.faqHead}>
                      <Text style={styles.faqQ}>{f.q}</Text>
                      <Icon name={open ? 'remove' : 'add'} size={18} color={c.textSecondary} />
                    </View>
                    {open && <Text style={styles.faqA}>{f.a}</Text>}
                  </TouchableOpacity>
                );
              })}
            </Section>
          )}

          {/* Players wanting / offering it in this week's trade ads (2026-11-29).
              Renders nothing for quiet items or when the data is not there. */}
          <TradeActivityBlock item={item} isDarkMode={isDarkMode} accent={config.colors.primary} />

          {!!facts && <Text style={styles.source}>{t('value.detail.source')}</Text>}
        </ScrollView>

        <ScreenBottomBanner background={c.bg} />
      </View>
    </Modal>
  );
};

const Section = ({ title, styles, children }) => (
  <View style={styles.card}>
    <Text style={styles.cardTitle}>{title}</Text>
    {children}
  </View>
);

const Stat = ({ label, value, styles, valueStyle }) => (
  <View style={styles.statBox}>
    <Text style={styles.statLabel} numberOfLines={1}>{label}</Text>
    <Text style={[styles.statValue, valueStyle]} numberOfLines={1}>{value}</Text>
  </View>
);

const getStyles = (c) =>
  StyleSheet.create({
    flex: { flex: 1 },
    page: { flex: 1, backgroundColor: c.bg },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 14,
      paddingVertical: 10,
    },
    backBtn: { padding: 2 },
    topTitle: { flex: 1, fontSize: 18, fontWeight: '800', color: c.text },
    scrollContent: { paddingHorizontal: 12, paddingBottom: 16 },
    card: {
      backgroundColor: c.cardBg,
      borderWidth: 1,
      borderColor: c.cardBorder,
      borderRadius: 14,
      padding: 12,
      marginBottom: 10,
    },
    cardTitle: { fontSize: 14, fontWeight: '800', color: c.text, marginBottom: 8 },
    hero: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    heroImgWrap: { width: 78, height: 78, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
    heroImg: { width: 66, height: 66 },
    heroName: { fontSize: 20, fontWeight: '800', color: c.text, marginBottom: 5 },
    heroSub: { fontSize: 11.5, color: c.textSecondary, marginTop: 1 },
    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginBottom: 3 },
    chip: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 99 },
    chipDot: { width: 5, height: 5, borderRadius: 3 },
    chipText: { fontSize: 10.5, fontWeight: '800', textTransform: 'uppercase' },
    seriesRow: { flexDirection: 'row', gap: 6, marginBottom: 10 },
    seriesBtn: {
      flex: 1,
      paddingVertical: 7,
      borderRadius: 9,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.bgAlt,
      alignItems: 'center',
      justifyContent: 'center',
    },
    seriesText: { fontSize: 12, fontWeight: '700', color: c.textSecondary },
    seriesTextActive: { color: '#fff' },
    stateBox: { minHeight: 190, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18 },
    stateTitle: { fontSize: 14, fontWeight: '800', color: c.text, marginTop: 10, textAlign: 'center' },
    stateBody: { fontSize: 12, color: c.textSecondary, marginTop: 5, textAlign: 'center', lineHeight: 17 },
    retryBtn: {
      marginTop: 14,
      paddingVertical: 8,
      paddingHorizontal: 18,
      borderRadius: 9,
      backgroundColor: c.bgAlt,
      borderWidth: 1,
      borderColor: c.border,
    },
    retryText: { fontSize: 12, fontWeight: '700', color: c.text },
    rangeRow: { flexDirection: 'row', gap: 6, marginTop: 10 },
    rangeBtn: { flex: 1, paddingVertical: 6, borderRadius: 8, backgroundColor: c.bgAlt, alignItems: 'center' },
    rangeBtnActive: { backgroundColor: c.textSecondary },
    rangeText: { fontSize: 12, fontWeight: '700', color: c.textSecondary },
    rangeTextActive: { color: c.bgElevated },
    up: { color: '#16a34a' },
    down: { color: '#dc2626' },
    statsRow: { flexDirection: 'row', gap: 8, marginTop: 10 },
    statBox: {
      flex: 1,
      borderWidth: 1,
      borderColor: c.cardBorder,
      borderRadius: 12,
      paddingVertical: 8,
      paddingHorizontal: 6,
      alignItems: 'center',
    },
    statLabel: { fontSize: 10, color: c.textSecondary, fontWeight: '600' },
    statValue: { fontSize: 14, fontWeight: '800', color: c.text, marginTop: 3 },
    footnote: { fontSize: 10.5, color: c.textMuted, textAlign: 'center', marginTop: 8, lineHeight: 15 },
    versionRow: { flexDirection: 'row', gap: 6 },
    versionBox: { flex: 1, borderRadius: 10, paddingVertical: 8, alignItems: 'center' },
    versionLabel: { fontSize: 11, fontWeight: '800' },
    versionValue: { fontSize: 16, fontWeight: '800', color: c.text, marginTop: 2 },
    liquidity: { fontSize: 11.5, fontWeight: '700', color: '#16a34a', marginTop: 8 },
    liquiditySlow: { color: c.textSecondary },
    factRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      gap: 12,
      paddingVertical: 7,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    factRowLast: { borderBottomWidth: 0 },
    factKey: { fontSize: 12.5, color: c.textSecondary },
    factVal: { fontSize: 12.5, fontWeight: '700', color: c.text, flexShrink: 1, textAlign: 'right' },
    fbNote: { fontSize: 11, color: c.textMuted, textAlign: 'center', marginBottom: 8 },
    body: { fontSize: 13, lineHeight: 19, color: c.text },
    lookRow: { flexDirection: 'row', gap: 8 },
    lookBox: { flex: 1, borderRadius: 10, padding: 9 },
    lookTitle: { fontSize: 12, fontWeight: '800', marginBottom: 3 },
    lookBody: { fontSize: 12, lineHeight: 17, color: c.text },
    tipRow: { flexDirection: 'row', gap: 6, marginBottom: 5 },
    tipDot: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
    faqItem: { paddingVertical: 9, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border },
    faqFirst: { borderTopWidth: 0, paddingTop: 0 },
    faqHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    faqQ: { flex: 1, fontSize: 13, fontWeight: '700', color: c.text },
    faqA: { fontSize: 12.5, lineHeight: 18, color: c.textSecondary, marginTop: 5 },
    source: { fontSize: 10.5, color: c.textMuted, textAlign: 'center', marginTop: 4 },
  });

export default React.memo(ValueHistoryModal);
