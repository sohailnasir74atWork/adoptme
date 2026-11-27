/**
 * ChatRestrictionBar — slim bar above the chat input while the player can't
 * chat (ban or timed strike), 2026-11-27. "Why?" shows the reason, the strike
 * number and the time left, with Send an appeal (same form as the Home ban
 * card). Before this the only explanation was a toast after pressing Send.
 */
import React, { useCallback } from 'react';
import { TouchableOpacity, Text, StyleSheet, Alert } from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { openReportForm } from '../../Reports/openReportForm';
import { serverNowMs } from '../../Helper/serverTime';

/** Active restriction for display, or null. Pure (tested). */
export const activeRestriction = (info, blocked, now) => {
  if (!info && !blocked) return null;
  const until = info?.bannedUntil;
  if (until === 'permanent') return { permanent: true, msLeft: 0, strike: info?.strikeCount || 1, reason: info?.reason || '' };
  if (typeof until === 'number' && until > now) return { permanent: false, msLeft: until - now, strike: info?.strikeCount || 1, reason: info?.reason || '' };
  if (blocked) return { permanent: false, msLeft: 0, strike: info?.strikeCount || 1, reason: info?.reason || '' };
  return null;
};

const ChatRestrictionBar = ({ info, blocked }) => {
  const { t } = useTranslation();
  const r = activeRestriction(info, blocked, serverNowMs());

  const explain = useCallback(() => {
    if (!r) return;
    let status;
    if (r.permanent) status = t('home_tab.ban_permanent');
    else if (r.msLeft > 0) {
      const hrs = Math.floor(r.msLeft / 3600000);
      const mins = Math.floor((r.msLeft % 3600000) / 60000);
      status = hrs > 24 ? t('home_tab.ban_remaining_days', { days: Math.floor(hrs / 24), hours: hrs % 24 })
        : hrs > 0 ? t('home_tab.ban_remaining_hours', { hours: hrs, minutes: mins })
          : t('home_tab.ban_remaining_minutes', { minutes: Math.max(1, mins) });
    }
    const lines = [
      status ? t('home_tab.ban_strike_status', { strike: r.strike, status }) : null,
      r.reason ? `${t('home_tab.ban_reason_title')}: ${r.reason}` : null,
    ].filter(Boolean);
    Alert.alert(t('chat.restricted_title'), lines.join('\n\n') || t('chat.restricted_no_reason'), [
      { text: t('chat.restricted_ok'), style: 'cancel' },
      { text: t('home_tab.ban_appeal_button'), onPress: () => openReportForm({ category: 'ban_appeal' }) },
    ]);
  }, [r, t]);

  if (!r) return null;
  return (
    <TouchableOpacity style={styles.bar} onPress={explain} activeOpacity={0.85}>
      <Icon name="volume-mute" size={15} color="#B91C1C" />
      <Text style={styles.text} numberOfLines={1}>{t('chat.restricted_bar')}</Text>
      <Text style={styles.why}>{t('chat.restricted_why')}</Text>
    </TouchableOpacity>
  );
};

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 7, paddingHorizontal: 14, backgroundColor: '#FEE2E2' },
  text: { flex: 1, color: '#991B1B', fontSize: 12.5, fontWeight: '600' },
  why: { color: '#B91C1C', fontSize: 12.5, fontWeight: '800', textDecorationLine: 'underline' },
});

export default ChatRestrictionBar;
