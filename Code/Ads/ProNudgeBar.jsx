// ProNudgeBar.jsx — the small top bar for in-the-moment Pro offers
// (Code/Helper/proNudge.js decides WHEN; this only shows it). Mounted once in
// AppEntry.js. Identical layout in Adopt Me, MM2 and Blox; copy per spot:
//   ad_close     → "Tired of ads?" · "Pro removes every ad."
//   trade_posted → "Want more offers?" · "Pro puts your trade at the top for 12 hours."
// Shown at the TOP (owner check 2026-12-03): at the bottom it would cover the
// banner ad above the tab bar, which AdMob does not allow. Hides itself after 10 s. "Go Pro" opens the offer wall (paywall_trigger
// nudge_<spot>); × closes it.
import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Animated, DeviceEventEmitter, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import Icon from 'react-native-vector-icons/Ionicons';
import { useGlobalState } from '../GlobelStats';
import { useLocalState } from '../LocalGlobelStats';
import { PRO_NUDGE_EVENT } from '../Helper/proNudge';
import { trackGrowthEvent } from '../Helper/growthAnalytics';
import SubscriptionScreen from '../SettingScreen/OfferWall';

const SHOW_MS = 10000;
const COPY = {
  ad_close: { icon: 'sparkles', title: 'pro_nudge.ad_close_title', body: 'pro_nudge.ad_close_body' },
  trade_posted: { icon: 'rocket', title: 'pro_nudge.trade_title', body: 'pro_nudge.trade_body' },
};
const GOLD = '#F59E0B';

const ProNudgeBar = () => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { theme } = useGlobalState();
  const { localState } = useLocalState();
  const dark = theme === 'dark';
  const [spot, setSpot] = useState(null);
  const [wallSpot, setWallSpot] = useState(null);
  const y = useRef(new Animated.Value(-200)).current;
  const timer = useRef(null);

  const hide = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    Animated.timing(y, { toValue: -200, duration: 200, useNativeDriver: true }).start(() => setSpot(null));
  }, [y]);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener(PRO_NUDGE_EVENT, ({ spot: s } = {}) => {
      if (!COPY[s]) return;
      setSpot(s);
      y.setValue(-200);
      Animated.spring(y, { toValue: 0, useNativeDriver: true, friction: 8 }).start();
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        trackGrowthEvent('pro_nudge_close', { spot: s, how: 'timeout' });
        hide();
      }, SHOW_MS);
    });
    return () => { sub.remove(); if (timer.current) clearTimeout(timer.current); };
  }, [y, hide]);

  // Bought Pro elsewhere while it was up.
  useEffect(() => { if (localState?.isPro && spot) hide(); }, [localState?.isPro, spot, hide]);

  const onGo = () => {
    trackGrowthEvent('pro_nudge_tap', { spot });
    setWallSpot(spot);
    hide();
  };
  const onClose = () => {
    trackGrowthEvent('pro_nudge_close', { spot, how: 'x' });
    hide();
  };

  const copy = spot ? COPY[spot] : null;
  return (
    <>
      {copy ? (
        <Animated.View
          pointerEvents="box-none"
          style={[styles.wrap, { top: insets.top + 8, transform: [{ translateY: y }] }]}
        >
          <View style={[styles.card, { backgroundColor: dark ? '#1e293b' : '#ffffff' }]}>
            <View style={styles.iconBox}>
              <Icon name={copy.icon} size={20} color={GOLD} />
            </View>
            <View style={styles.texts}>
              <Text style={[styles.title, { color: dark ? '#f8fafc' : '#0f172a' }]} numberOfLines={1}>{t(copy.title)}</Text>
              <Text style={[styles.body, { color: dark ? '#94a3b8' : '#475569' }]} numberOfLines={2}>{t(copy.body)}</Text>
            </View>
            <TouchableOpacity onPress={onGo} style={styles.go} activeOpacity={0.8}>
              <Text style={styles.goText}>{t('pro_nudge.go_pro')}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={onClose} hitSlop={10} style={styles.x}>
              <Icon name="close" size={16} color={dark ? '#64748b' : '#94a3b8'} />
            </TouchableOpacity>
          </View>
        </Animated.View>
      ) : null}
      {wallSpot ? (
        <SubscriptionScreen
          visible
          onClose={() => setWallSpot(null)}
          track="Nudge"
          trigger={`nudge_${wallSpot}`}
        />
      ) : null}
    </>
  );
};

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 12, right: 12 },
  card: {
    flexDirection: 'row', alignItems: 'center', borderRadius: 16, paddingVertical: 10, paddingLeft: 10, paddingRight: 8,
    shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 8,
  },
  iconBox: { width: 36, height: 36, borderRadius: 18, backgroundColor: GOLD + '22', alignItems: 'center', justifyContent: 'center' },
  texts: { flex: 1, marginHorizontal: 10 },
  title: { fontSize: 14, fontWeight: '800' },
  body: { fontSize: 12, fontWeight: '600', marginTop: 1 },
  go: { backgroundColor: GOLD, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 8 },
  goText: { color: '#fff', fontWeight: '800', fontSize: 13 },
  x: { paddingLeft: 8 },
});

export default ProNudgeBar;
