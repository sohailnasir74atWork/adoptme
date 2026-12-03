// MyValueChangesCard — "Your pets that changed" at the top of the Values list
// (2026-11-29, features LOG "My items that changed").
//
// Shows only when the latest Elvebredd value update (diff.json, at most 7
// days old) moved a pet the player owns or has on the wishlist, priced for
// that pet's own variant (Neon / Mega, Fly / Ride). Three rows, then
// "Show all N". The × hides it until the next update. No new reads: the diff
// check is a 304-cheap conditional request (fetchValueChangesText) and the
// lists are on the phone. Renders nothing when there is nothing to show.
import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, TouchableOpacity, Image, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';
import Icon from 'react-native-vector-icons/Ionicons';
import { fetchValueChangesText } from '../Helper/analyticsDataHelper';
import { readDiff, myChanges, showValue } from '../Helper/myValueChanges';

let store = null;
try {
  const { createMMKV } = require('react-native-mmkv');
  store = createMMKV({ id: 'my-value-changes' });
} catch (_) {}
const DISMISS_KEY = 'dismissedAt';
const CHECK_MS = 15 * 60 * 1000; // re-check the diff at most every 15 min (304 when unchanged)
const SHOW = 3;
const UP = '#16A34A';
const DOWN = '#EF4444';

// diffText: the diff the parent already loaded (the Market screen, 2026-12-03);
// when given, the card does not fetch its own. dismissible={false}: no ×, and
// an earlier × does not hide it (a tapped value push opened the screen for it).
const MyValueChangesCard = ({ owned, wishlist, isDarkMode, imageBase, diffText, dismissible = true }) => {
  const { t } = useTranslation();
  const [diff, setDiff] = useState(null);
  const [open, setOpen] = useState(false);
  const [dismissedAt, setDismissedAt] = useState(() => store?.getNumber(DISMISS_KEY) || 0);

  useEffect(() => {
    if (diffText !== undefined) {
      setDiff(readDiff(diffText));
      return undefined;
    }
    let alive = true;
    fetchValueChangesText({ maxAgeMs: CHECK_MS }).then((text) => {
      if (alive) setDiff(readDiff(text));
    });
    return () => { alive = false; };
  }, [diffText]);

  const rows = useMemo(() => myChanges(diff, owned, wishlist), [diff, owned, wishlist]);
  if (!diff || !rows.length || (dismissible && dismissedAt === diff.at)) return null;

  const shown = open ? rows : rows.slice(0, SHOW);
  const text = isDarkMode ? '#f1f5f9' : '#0f172a';
  const sub = isDarkMode ? '#94a3b8' : '#64748b';

  const dismiss = () => {
    store?.set(DISMISS_KEY, diff.at);
    setDismissedAt(diff.at);
  };

  return (
    <View style={[styles.card, isDarkMode ? styles.cardDark : styles.cardLight]}>
      <View style={styles.head}>
        <Text style={[styles.title, { color: text }]} numberOfLines={1}>
          {t('value.my_changes_title', { defaultValue: 'Your pets that changed' })}
        </Text>
        {dismissible && (
          <TouchableOpacity onPress={dismiss} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityLabel={t('value.my_changes_hide', { defaultValue: 'Hide until the next update' })}>
            <Icon name="close" size={18} color={sub} />
          </TouchableOpacity>
        )}
      </View>

      {shown.map((r) => {
        const up = r.newVal > r.oldVal;
        const uri = r.image || (r.path && imageBase ? `${imageBase}${r.path}` : null);
        const pct = Math.abs(r.pct);
        return (
          <View key={`${r.name}|${r.variant}|${r.list}`} style={styles.row}>
            {uri ? <Image source={{ uri }} style={styles.img} resizeMethod="resize" /> : <View style={styles.img} />}
            <View style={styles.mid}>
              <Text style={[styles.name, { color: text }]} numberOfLines={1}>
                {r.variant ? `${r.name} · ${r.variant}` : r.name}
              </Text>
              <Text style={[styles.tag, { color: sub }]} numberOfLines={1}>
                {r.list === 'owned'
                  ? t('value.my_changes_owned', { defaultValue: 'In your inventory' })
                  : t('value.my_changes_wishlist', { defaultValue: 'On your wishlist' })}
              </Text>
            </View>
            <View style={styles.right}>
              <Text style={[styles.vals, { color: text }]} numberOfLines={1}>
                {showValue(r.oldVal)} → {showValue(r.newVal)}
              </Text>
              <Text style={[styles.pct, { color: up ? UP : DOWN }]}>
                {up ? '▲' : '▼'} {pct < 1 ? pct.toFixed(1) : Math.round(pct)}%
              </Text>
            </View>
          </View>
        );
      })}

      {rows.length > SHOW && (
        <TouchableOpacity onPress={() => setOpen((o) => !o)} style={styles.more}>
          <Text style={[styles.moreText, { color: sub }]}>
            {open
              ? t('value.my_changes_less', { defaultValue: 'Show less' })
              : t('value.my_changes_all', { defaultValue: 'Show all {{count}}', count: rows.length })}
          </Text>
        </TouchableOpacity>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  card: { borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, marginTop: 10, marginBottom: 6, marginHorizontal: 4 },
  cardLight: { backgroundColor: '#f1f5f9' },
  cardDark: { backgroundColor: '#1f2937' },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 },
  title: { fontSize: 13, fontWeight: '700', flexShrink: 1 },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 5 },
  img: { width: 30, height: 30, borderRadius: 8, marginRight: 10 },
  mid: { flex: 1, minWidth: 0 },
  name: { fontSize: 13, fontWeight: '600' },
  tag: { fontSize: 11, marginTop: 1 },
  right: { alignItems: 'flex-end', marginLeft: 8 },
  vals: { fontSize: 12, fontWeight: '600' },
  pct: { fontSize: 11, fontWeight: '700', marginTop: 1 },
  more: { paddingTop: 6, alignItems: 'center' },
  moreText: { fontSize: 12, fontWeight: '600' },
});

export default MyValueChangesCard;
