/**
 * ModRulesSheet — shown to a MOD / JMD the first time they open Mod Tools
 * after "Rules for mods" (version RULES_VERSION) came out. "I agree" stores the
 * acceptance on the server (mod_rules_accept) and on the phone, so it is
 * never asked again. Closing without agreeing keeps Mod Tools closed.
 */

import React, { useMemo, useState } from 'react';
import {
  View, Text, TouchableOpacity, Modal, ScrollView, StyleSheet, ActivityIndicator, Alert,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Icon from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import ModRulesContent from './ModRulesContent';
import { acceptRules, rulesReasonText } from '../Helper/modRules';

const ModRulesSheet = ({ visible, uid, isDarkMode, onClose, onAccepted }) => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [busy, setBusy] = useState(false);

  const colors = useMemo(() => ({
    sheet: isDarkMode ? '#0f172a' : '#ffffff',
    card: isDarkMode ? '#1e293b' : '#f8fafc',
    text: isDarkMode ? '#f1f5f9' : '#1a1a2e',
    sub: isDarkMode ? '#94a3b8' : '#64748b',
    border: isDarkMode ? '#334155' : '#e2e8f0',
  }), [isDarkMode]);

  const agree = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await acceptRules(uid);
      if (!res?.ok) {
        Alert.alert(t('mod_rules.not_saved'), rulesReasonText(t, res));
        return;
      }
      onAccepted?.();
    } catch (e) {
      Alert.alert(t('mod_rules.not_saved'), t('mod_rules.err_network'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
        <View style={[styles.sheet, { backgroundColor: colors.sheet, paddingBottom: insets.bottom + 12 }]}>
          <View style={[styles.grabber, { backgroundColor: colors.border }]} />
          <View style={styles.head}>
            <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>📜 {t('mod_rules.mod_title')}</Text>
            <TouchableOpacity onPress={onClose} hitSlop={10}>
              <Icon name="close" size={22} color={colors.sub} />
            </TouchableOpacity>
          </View>
          <Text style={[styles.sub, { color: colors.sub }]}>{t('mod_rules.accept_sub')}</Text>
          <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ paddingBottom: 4 }}>
            <ModRulesContent colors={colors} showPublic={false} showMod />
          </ScrollView>
          <TouchableOpacity
            onPress={agree}
            disabled={busy}
            activeOpacity={0.85}
            style={[styles.btn, { opacity: busy ? 0.6 : 1 }]}
          >
            {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.btnText}>{t('mod_rules.agree')}</Text>}
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingHorizontal: 16, paddingTop: 8, maxHeight: '90%' },
  grabber: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, marginBottom: 10 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  title: { flex: 1, fontSize: 18, fontWeight: '800' },
  sub: { fontSize: 12, lineHeight: 17, marginTop: 2, marginBottom: 10 },
  btn: { height: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginTop: 12, backgroundColor: '#3B82F6' },
  btnText: { color: '#fff', fontSize: 15, fontWeight: '800' },
});

export default React.memo(ModRulesSheet);
