/**
 * ModRulesContent — the bundled Mod Rules text (mod_rules.* in
 * Code/Translation; no server read). Two sets (owner, 2026-11-29):
 *
 *   public  "What you can expect from our mods" — every player.
 *   mod     "Rules for mods" + what happens when a mod breaks them — only
 *           shown to MOD / JMD / admin (display only; not secret). This is
 *           also what mods accept once (ModRulesSheet, RULES_VERSION).
 *
 * Used by ModRulesScreen (from the Mods screen) and ModRulesSheet.
 */

import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { PUBLIC_RULE_KEYS, MOD_RULE_KEYS } from '../Helper/modRules';

const RuleList = ({ keys, color, textColor, t }) => keys.map((k, i) => (
  <View key={k} style={styles.ruleRow}>
    <View style={[styles.num, { backgroundColor: color }]}><Text style={styles.numText}>{i + 1}</Text></View>
    <Text style={[styles.ruleText, { color: textColor }]}>{t(`mod_rules.${k}`)}</Text>
  </View>
));

const ModRulesContent = ({ colors, showPublic = true, showMod = false, showModOnlyNote = false }) => {
  const { t } = useTranslation();
  const { card, text, sub } = colors;
  return (
    <View>
      {showPublic && (
        <View style={[styles.section, { backgroundColor: card }]}>
          <Text style={[styles.title, { color: text }]}>{t('mod_rules.public_title')}</Text>
          <RuleList keys={PUBLIC_RULE_KEYS} color="#3B82F6" textColor={text} t={t} />
        </View>
      )}
      {showMod && (
        <>
          <View style={[styles.section, { backgroundColor: card }]}>
            <View style={styles.titleRow}>
              <Icon name="shield-checkmark-outline" size={16} color="#7C3AED" />
              <Text style={[styles.title, { color: text, flex: 1 }]}>{t('mod_rules.mod_title')}</Text>
            </View>
            {showModOnlyNote && <Text style={[styles.small, { color: sub }]}>{t('mod_rules.mod_only')}</Text>}
            <RuleList keys={MOD_RULE_KEYS} color="#7C3AED" textColor={text} t={t} />
          </View>
          <View style={[styles.note, { backgroundColor: 'rgba(239,68,68,0.10)' }]}>
            <Icon name="alert-circle-outline" size={17} color="#EF4444" />
            <Text style={[styles.noteText, { color: text }]}>{t('mod_rules.consequence')}</Text>
          </View>
        </>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  section: { padding: 14, borderRadius: 16, marginBottom: 10, gap: 10 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { fontSize: 15, fontWeight: '800' },
  small: { fontSize: 12, lineHeight: 17 },
  ruleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  num: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  numText: { color: '#fff', fontSize: 12, fontWeight: '800' },
  ruleText: { flex: 1, fontSize: 14, fontWeight: '600', lineHeight: 21, paddingTop: 1 },
  note: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', padding: 12, borderRadius: 14, marginBottom: 10 },
  noteText: { flex: 1, fontSize: 13, lineHeight: 19, fontWeight: '600' },
});

export default React.memo(ModRulesContent);
