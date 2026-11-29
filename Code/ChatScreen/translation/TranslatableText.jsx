// A chat bubble's text that can flip to its translation in place
// (2026-11-26; replaces the long-press "Translate" + Alert).
//
//   - Free: a small 🌐 under another player's message. Tap → the bubble
//     shows the translation with "Translated from Spanish · Show original".
//   - Pro with auto-translate on: the translation is fetched as the bubble
//     is drawn and shown straight away, same footer.
//   - Messages already in the reader's language, the player's own messages
//     and text without letters are shown as they are.
//
// `renderText(str)` draws a string with the bubble's own text styles (rainbow
// colours, mentions, links), so the translation looks like the original.
import React, { memo, useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { View, Text, TouchableOpacity, ActivityIndicator, Alert } from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import {
  getEntry, subscribe, subscribeGlobal, isAutoOn, isTranslatable, request, getSettings, openPaywall,
  openLimitSheet, getQuota,
} from './translationStore';
import { hideTranslateTip } from '../TranslateTip';

const HIT = { top: 8, bottom: 8, left: 8, right: 8 };

// Free players get the limit sheet (watch an ad for 25 more / Go Pro,
// TranslateLimitSheet); Pro keeps the plain "resets tomorrow" alert.
export function showTranslationLimit(t, text, src) {
  if (getSettings().isPro) {
    Alert.alert(t('chat.tr.limit_title'), t('chat.tr.limit_body_pro'));
    return;
  }
  if (text) { openLimitSheet(text, src); return; }
  Alert.alert(t('chat.tr.limit_title'), t('chat.tr.limit_body'), [
    { text: t('chat.tr.not_now'), style: 'cancel' },
    { text: t('chat.tr.go_pro'), onPress: openPaywall },
  ]);
}

// Long-press on the 🌐 (free players): how many are left and how to get more.
export function showTranslateInfo(t) {
  const q = getQuota();
  const lines = [t('chat.tr.unlock_info', { free: q?.free || 25, count: q?.unlockAmount || 25 })];
  if (q) lines.unshift(t('chat.tr.left_today', { count: q.remaining }));
  Alert.alert(t('chat.tr.translate'), lines.join('\n\n'));
}

// `source`: the screen name sent with the request for the usage stats.
// `inlineGlobe`: put the untapped 🌐 at the end of the text line instead of on
// its own line (community chat rows, 2026-11-27). Other states keep the footer.
const TranslatableText = ({ text, isMine, isDarkMode, renderText, source = 'other', inlineGlobe = false }) => {
  const { t } = useTranslation();
  const can = !isMine && isTranslatable(text);
  const entry = useSyncExternalStore(
    useCallback((cb) => subscribe(text, cb), [text]),
    () => getEntry(text),
  );
  const auto = useSyncExternalStore(subscribeGlobal, isAutoOn);
  const [showOriginal, setShowOriginal] = useState(false);

  useEffect(() => {
    if (can && auto && !entry) request(text, { src: source });
  }, [can, auto, entry, text, source]);

  if (!can) return renderText(text);

  const link = isDarkMode ? '#93C5FD' : '#2563EB';
  const muted = isDarkMode ? '#9CA3AF' : '#6B7280';
  const small = { fontSize: 11, fontWeight: '600' };

  const tap = () => {
    hideTranslateTip(); // they found the 🌐: the one-time tip is done
    if (!request(text, { manual: true, src: source }) && getEntry(text)?.status === 'limit') showTranslationLimit(t, text, source);
    setShowOriginal(false);
  };

  const status = entry?.status;
  const translated = status === 'done' && !entry.same;
  // An automatic attempt that failed shows the plain globe again; only a
  // failed tap says "Couldn't translate · Retry".
  const autoFailed = status === 'failed' && !entry.manual;

  let footer = null;
  let plainGlobe = false;
  if (translated) {
    footer = showOriginal ? (
      <TouchableOpacity onPress={() => setShowOriginal(false)} hitSlop={HIT} style={styles.row}>
        <Icon name="language-outline" size={13} color={link} />
        <Text style={[small, { color: link }]}>{t('chat.tr.show_translation')}</Text>
      </TouchableOpacity>
    ) : (
      <TouchableOpacity onPress={() => setShowOriginal(true)} hitSlop={HIT} style={styles.row}>
        <Icon name="language-outline" size={13} color={muted} />
        <Text style={[small, { color: muted, fontWeight: '500' }]} numberOfLines={1}>
          {entry.from ? t('chat.tr.translated_from', { lang: entry.from }) : t('chat.tr.translated')}
          {' · '}
          <Text style={{ color: link, fontWeight: '600' }}>{t('chat.tr.show_original')}</Text>
        </Text>
      </TouchableOpacity>
    );
  } else if (status === 'loading') {
    footer = (
      <View style={styles.row}>
        <ActivityIndicator size="small" color={muted} style={{ transform: [{ scale: 0.6 }] }} />
        <Text style={[small, { color: muted, fontWeight: '500' }]}>{t('chat.tr.translating')}</Text>
      </View>
    );
  } else if (status === 'failed' && !autoFailed) {
    footer = (
      <TouchableOpacity onPress={tap} hitSlop={HIT} style={styles.row}>
        <Icon name="refresh-outline" size={13} color={link} />
        <Text style={[small, { color: link }]}>{t('chat.tr.retry')}</Text>
      </TouchableOpacity>
    );
  } else if ((!status && !auto) || autoFailed || status === 'skip') {
    // Not asked yet (free), or an automatic try failed: just the globe.
    plainGlobe = true;
    footer = (
      <TouchableOpacity
        onPress={tap}
        onLongPress={getSettings().isPro ? undefined : () => showTranslateInfo(t)}
        hitSlop={HIT}
        style={[styles.row, { alignSelf: 'flex-start' }]}
        accessibilityRole="button"
        accessibilityLabel={t('chat.tr.translate')}
      >
        <Icon name="language-outline" size={15} color={muted} />
      </TouchableOpacity>
    );
  } else if (status === 'limit') {
    footer = (
      // After an unlock the same tap translates; still at the limit → the sheet.
      <TouchableOpacity onPress={tap} hitSlop={HIT} style={styles.row}>
        <Icon name="language-outline" size={13} color={muted} />
        <Text style={[small, { color: muted }]}>{t('chat.tr.translate')}</Text>
      </TouchableOpacity>
    );
  }

  if (inlineGlobe && plainGlobe) {
    return (
      <View style={styles.inline}>
        <View style={styles.inlineText}>{renderText(text)}</View>
        <View style={styles.inlineGlobe}>{footer}</View>
      </View>
    );
  }

  return (
    <View>
      {renderText(translated && !showOriginal ? entry.t : text)}
      {footer}
    </View>
  );
};

const styles = {
  row: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
  inline: { flexDirection: 'row', alignItems: 'flex-end' },
  inlineText: { flexShrink: 1 },
  // Cancels the footer row's top margin so the globe sits on the last text line.
  inlineGlobe: { marginLeft: 6, marginTop: -4, marginBottom: 1 },
};

export default memo(TranslatableText);
