// TradeActivityBlock — "This week in trade ads" inside ValueHistoryModal (the pet sheet)
// (2026-11-29, features LOG "Trade activity per item"; ported from MM2).
//
// Two numbers (players who want it / offer it), one thin bar for the balance,
// and a one-line hint only when one side clearly wins. Renders nothing when
// the item had fewer than MIN_PLAYERS players this week or the data is not
// there (offline, not deployed yet) — no empty states, no spinners.
// Same sizes as the sheet: 11px labels, 16px bold numbers, 12–14px radius.
import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';
import { loadTradeActivity, describeActivity } from '../Helper/tradeActivity';

const WANT = '#34C759';

const TradeActivityBlock = ({ item, isDarkMode, accent, unit = 'players' }) => {
  // Blox counts "ads, at most one per player per day" (functions/tradeActivityLogic.js), so it says ads.
  const ads = unit === 'ads';
  const { t } = useTranslation();
  const [data, setData] = useState(null);

  useEffect(() => {
    let alive = true;
    loadTradeActivity().then((d) => { if (alive) setData(d); });
    return () => { alive = false; };
  }, []);

  const a = item ? describeActivity(data, item.type || item.category, item.name) : null;
  if (!a) return null;

  const sub = isDarkMode ? '#94a3b8' : '#64748b';
  const text = isDarkMode ? '#f1f5f9' : '#0f172a';
  const track = isDarkMode ? '#334155' : '#e2e8f0';
  const total = a.wanted + a.offered;
  const wantShare = total ? a.wanted / total : 0.5;
  const up = a.trendPct != null && a.trendPct > 0;

  const hint =
    a.lean === 'wanted' ? t('value.activity_lean_wanted', { defaultValue: 'Hard to find: more players want it than offer it' })
      : a.lean === 'offered' ? t('value.activity_lean_offered', { defaultValue: 'Easy to find: more players offer it than want it' })
        : null;

  return (
    <View style={styles.wrap} accessible accessibilityLabel={t('value.activity_a11y', {
      defaultValue: 'This week in trade ads: {{want}} players want it, {{offer}} offer it',
      want: a.wanted, offer: a.offered,
    })}>
      <View style={styles.head}>
        <Text style={[styles.title, { color: sub }]} numberOfLines={1}>
          {t('value.activity_title', { defaultValue: 'This week in trade ads' })}
        </Text>
        {a.trendPct != null && (
          <Text style={[styles.trend, { color: up ? WANT : '#FF9500' }]} numberOfLines={1}>
            {t(up ? 'value.activity_trend_up' : 'value.activity_trend_down', {
              defaultValue: up ? '↑ {{pct}}% vs last week' : '↓ {{pct}}% vs last week',
              pct: Math.abs(a.trendPct),
            })}
          </Text>
        )}
      </View>

      <View style={styles.numbers}>
        <View style={styles.stat}>
          <Text style={[styles.num, { color: WANT }]}>{a.wanted.toLocaleString()}</Text>
          <Text style={[styles.cap, { color: sub }]} numberOfLines={1}>
            {ads
              ? t('value.activity_want_ads', { defaultValue: 'ads looking for it' })
              : t('value.activity_want', { defaultValue: 'players want it' })}
          </Text>
        </View>
        <View style={[styles.stat, styles.statRight]}>
          <Text style={[styles.num, { color: text }]}>{a.offered.toLocaleString()}</Text>
          <Text style={[styles.cap, { color: sub }]} numberOfLines={1}>
            {ads
              ? t('value.activity_offer_ads', { defaultValue: 'ads offering it' })
              : t('value.activity_offer', { defaultValue: 'players offer it' })}
          </Text>
        </View>
      </View>

      <View style={[styles.bar, { backgroundColor: track }]}>
        <View style={[styles.barWant, { flex: Math.max(wantShare, 0.04), backgroundColor: WANT }]} />
        <View style={{ flex: Math.max(1 - wantShare, 0.04) }} />
      </View>

      {!!hint && (
        <Text style={[styles.hint, { color: a.lean === 'wanted' ? accent : sub }]} numberOfLines={2}>{hint}</Text>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: { marginTop: 14 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { fontSize: 11, fontWeight: '600', flexShrink: 1 },
  trend: { fontSize: 11, fontWeight: '700' },
  numbers: { flexDirection: 'row', marginTop: 6 },
  stat: { flex: 1 },
  statRight: { alignItems: 'flex-end' },
  num: { fontSize: 16, fontWeight: '700' },
  cap: { fontSize: 11, marginTop: 1 },
  bar: { flexDirection: 'row', height: 6, borderRadius: 3, overflow: 'hidden', marginTop: 8 },
  barWant: { borderTopLeftRadius: 3, borderBottomLeftRadius: 3 },
  hint: { fontSize: 12, fontWeight: '600', marginTop: 6 },
});

export default TradeActivityBlock;
