// Shown when an item search finds nothing: says what was searched, that the
// list uses English names, offers "Did you mean" matches (typo tolerant, only
// computed after a miss) and the popular items from the remote config.
// Tapping a chip puts that English name in the search box.
import React, {useEffect, useMemo, useState} from 'react';
import {View, Text, TouchableOpacity, StyleSheet} from 'react-native';
import {useTranslation} from 'react-i18next';
import {getThemeColors} from './themeColors';
import {suggestNames} from './itemSearch';
import {getSearchConfig, subscribeSearchConfig} from './searchRemote';
import {reportSearchPick} from './searchTelemetry';

export default function SearchEmptyState({query, names, onPickName, screen, isDarkMode, rank, style}) {
  const {t, i18n} = useTranslation();
  const c = getThemeColors(isDarkMode);
  // the CDN config may arrive after this mounts: redraw when it does
  const [cfg, setCfg] = useState(getSearchConfig);
  useEffect(() => subscribeSearchConfig(next => setCfg(next)), []);
  const q = String(query || '').trim();

  const suggestions = useMemo(() => {
    if (!q || cfg?.fuzzy?.enabled === false || !names?.length) return [];
    try {
      return suggestNames(q, names, {limit: Number(cfg?.fuzzy?.max) || 3, rank});
    } catch (_) {
      return [];
    }
  }, [q, names, cfg, rank]);

  const popular = useMemo(() => {
    const have = new Set((names || []).map(n => String(n)));
    return (cfg?.popular || []).filter(n => have.has(n) && !suggestions.includes(n)).slice(0, 6);
  }, [cfg, names, suggestions]);

  const lang = String(i18n.language || 'en').split('-')[0];
  const hint = cfg?.hints?.[lang] || t('search.english_hint');

  const chip = (name, via) => (
    <TouchableOpacity
      key={`${via}-${name}`}
      style={[styles.chip, {backgroundColor: c.bgAlt, borderColor: c.border}]}
      activeOpacity={0.8}
      onPress={() => {
        reportSearchPick(screen, name, q, via);
        onPickName?.(name);
      }}>
      <Text style={[styles.chipText, {color: c.text}]} numberOfLines={1}>
        {name}
      </Text>
    </TouchableOpacity>
  );

  return (
    <View style={[styles.wrap, style]}>
      <Text style={[styles.title, {color: c.text}]}>
        {q ? t('search.no_match_title', {q}) : t('value.no_results')}
      </Text>
      <Text style={[styles.hint, {color: c.textSecondary}]}>{hint}</Text>
      {suggestions.length > 0 && (
        <>
          <Text style={[styles.label, {color: c.textSecondary}]}>{t('search.did_you_mean')}</Text>
          <View style={styles.row}>{suggestions.map(n => chip(n, 'suggestion'))}</View>
        </>
      )}
      {popular.length > 0 && (
        <>
          <Text style={[styles.label, {color: c.textSecondary}]}>{t('search.popular')}</Text>
          <View style={styles.row}>{popular.map(n => chip(n, 'popular'))}</View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {paddingHorizontal: 16, paddingTop: 20, paddingBottom: 12, alignItems: 'center'},
  title: {fontSize: 15, fontWeight: '600', textAlign: 'center', marginBottom: 6},
  hint: {fontSize: 13, textAlign: 'center', marginBottom: 14, lineHeight: 18},
  label: {fontSize: 12, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 8, marginTop: 4},
  row: {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginBottom: 10},
  chip: {borderWidth: 1, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 7, maxWidth: 220},
  chipText: {fontSize: 13, fontWeight: '500'},
});
