// The free-translation limit sheet (2026-11-29). Mounted once in
// TranslationHost; opened by translationStore.openLimitSheet(text) when a
// free player's 🌐 tap hits the server's daily limit.
//
//   "You've used your free translations. Watch a short ad to unlock 25 more."
//   [▶ Watch ad]  [Go Pro]  Not now
//
// Watch ad → the app's rewarded ad (RewardedAdManager, same unit as the mini
// games) → only on EARNED_REWARD: unlockMore() (server +25) → the tapped
// message is translated. No ad / closed early / server refusal → a short
// message in the sheet, nothing granted. When today's unlocks are used up
// (server canUnlock false) the sheet offers only Go Pro.
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { View, Text, Modal, Pressable, TouchableOpacity, StyleSheet, ActivityIndicator } from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import config from '../../Helper/Environment';
import { useThemeColors } from '../../Helper/themeColors';
import RewardedAdManager from '../../Ads/RewardedAdManager';
import {
  subscribeGlobal, getSheet, getQuota, closeLimitSheet, unlockMore, unlockOutcome, request, openPaywall,
} from './translationStore';

const TranslateLimitSheet = () => {
  const { t } = useTranslation();
  const c = useThemeColors();
  const insets = useSafeAreaInsets();
  const sheet = useSyncExternalStore(subscribeGlobal, getSheet);
  const quota = useSyncExternalStore(subscribeGlobal, getQuota);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  // Warm the ad as soon as the sheet opens; reset the message per opening.
  useEffect(() => {
    if (!sheet) return;
    setMsg(null);
    try { RewardedAdManager.prepare(); } catch (_) { /* no ad */ }
  }, [sheet]);

  if (!sheet) return null;
  const amount = quota?.unlockAmount || 25;
  const canUnlock = quota?.canUnlock === true;
  const close = () => { if (!busy) closeLimitSheet(); };

  const watch = async () => {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    const { text, src } = sheet;
    let ad = 'unavailable';
    try { ad = await RewardedAdManager.showForResult('translate_unlock'); } catch (_) { ad = 'unavailable'; }
    const unlocked = ad === 'earned' ? await unlockMore() : null;
    setBusy(false);
    const out = unlockOutcome(ad, unlocked);
    if (!out.retry) { setMsg(out.msg); return; }
    closeLimitSheet();
    request(text, { manual: true, src });
  };

  const goPro = () => {
    closeLimitSheet();
    // Let this sheet's slide-out finish before the offer's modal presents.
    setTimeout(openPaywall, 350);
  };

  return (
    <Modal visible transparent animationType="slide" onRequestClose={close}>
      <Pressable style={s.backdrop} onPress={close} />
      <View style={[s.panel, { backgroundColor: c.bgElevated, borderColor: c.border, paddingBottom: insets.bottom + 18 }]}>
        <View style={[s.grabber, { backgroundColor: c.border }]} />
        <View style={s.titleRow}>
          <Icon name="language-outline" size={20} color={config.colors.primary} />
          <Text style={[s.title, { color: c.text }]}>{t('chat.tr.unlock_title')}</Text>
        </View>
        <Text style={[s.body, { color: c.text }]}>
          {canUnlock ? t('chat.tr.unlock_body', { count: amount }) : t('chat.tr.unlock_cap_body')}
        </Text>
        <Text style={[s.info, { color: c.textSecondary }]}>
          {t('chat.tr.unlock_info', { free: quota?.free || 25, count: amount })}
        </Text>
        {msg ? <Text style={[s.msg, { color: c.textSecondary }]}>{t(msg)}</Text> : null}

        {canUnlock ? (
          <TouchableOpacity
            style={[s.primary, { backgroundColor: config.colors.primary }, busy && s.busy]}
            onPress={watch}
            disabled={busy}
            accessibilityRole="button"
          >
            {busy ? <ActivityIndicator size="small" color="#fff" /> : <Icon name="play-circle-outline" size={18} color="#fff" />}
            <Text style={s.primaryText}>{busy ? t('chat.tr.unlock_loading') : t('chat.tr.unlock_watch')}</Text>
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity
          style={[s.secondary, { borderColor: config.colors.primary }]}
          onPress={goPro}
          disabled={busy}
          accessibilityRole="button"
        >
          <Text style={[s.secondaryText, { color: config.colors.primary }]}>{t('chat.tr.go_pro')}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={s.later} onPress={close} disabled={busy} accessibilityRole="button">
          <Text style={[s.laterText, { color: c.textSecondary }]}>{t('chat.tr.not_now')}</Text>
        </TouchableOpacity>
      </View>
    </Modal>
  );
};

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  panel: { borderTopLeftRadius: 22, borderTopRightRadius: 22, borderWidth: StyleSheet.hairlineWidth, padding: 18 },
  grabber: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, marginBottom: 12 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flex: 1, fontSize: 17, fontWeight: '700' },
  body: { fontSize: 14.5, lineHeight: 20, marginTop: 8 },
  info: { fontSize: 12.5, lineHeight: 17, marginTop: 6 },
  msg: { fontSize: 13, lineHeight: 18, marginTop: 10, fontWeight: '600' },
  primary: { marginTop: 16, borderRadius: 999, paddingVertical: 13, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  busy: { opacity: 0.8 },
  primaryText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  secondary: { marginTop: 10, borderRadius: 999, paddingVertical: 12, borderWidth: 1.5, alignItems: 'center' },
  secondaryText: { fontSize: 15, fontWeight: '700' },
  later: { marginTop: 6, paddingVertical: 10, alignItems: 'center' },
  laterText: { fontSize: 14, fontWeight: '600' },
});

export default TranslateLimitSheet;
