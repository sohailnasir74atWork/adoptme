// One line above auto-corrected results: "Showing results for “Lightning”".
// Tapping it searches exactly what was typed instead.
import React from 'react';
import {Text, TouchableOpacity, StyleSheet} from 'react-native';
import {useTranslation} from 'react-i18next';
import {getThemeColors} from './themeColors';

export default function SearchCorrection({to, from, allTabs, onKeep, isDarkMode, style}) {
  const {t} = useTranslation();
  const c = getThemeColors(isDarkMode);
  if (!to && !allTabs) return null;
  const text = to ? t('search.showing_for', {q: to}) : t('search.all_tabs');
  return (
    <TouchableOpacity activeOpacity={to && onKeep ? 0.7 : 1} disabled={!to || !onKeep} onPress={() => onKeep?.(from)} style={[styles.wrap, style]}>
      <Text style={[styles.text, {color: c.textSecondary}]} numberOfLines={1}>
        {text}
      </Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  wrap: {paddingHorizontal: 12, paddingVertical: 6},
  text: {fontSize: 12, fontStyle: 'italic'},
});
