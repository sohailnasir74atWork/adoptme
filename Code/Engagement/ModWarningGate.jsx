/**
 * ModWarningGate — shows a moderator's warning to the player once.
 *
 * Mods warn before any mute ("Rules for mods"). The warning sits at RTDB
 * mod_warnings/{uid} (Helper/modSteps.js sendWarning). This reads the
 * signed-in user's own node ONCE per app session (tiny; usually empty),
 * shows a calm modal, and deletes the entries when the player taps OK.
 * Waits while another full-screen step (DOB gate, ATT primer) is up.
 */

import React, { useEffect, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, Modal, StyleSheet } from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { readMyWarnings, clearMyWarnings } from '../Helper/modSteps';

const START_DELAY_MS = 4000; // not on top of the launch

const ModWarningGate = ({ user, appdatabase, isDarkMode, blocked = false }) => {
  const { t } = useTranslation();
  const uid = user?.id || null;
  const [warnings, setWarnings] = useState([]);
  const checkedFor = useRef(null);

  useEffect(() => {
    if (!uid || !appdatabase || blocked || checkedFor.current === uid) return undefined;
    const timer = setTimeout(async () => {
      checkedFor.current = uid;
      const list = await readMyWarnings(appdatabase, uid);
      if (list.length) setWarnings(list);
    }, START_DELAY_MS);
    return () => clearTimeout(timer);
  }, [uid, appdatabase, blocked]);

  const close = () => {
    setWarnings([]);
    clearMyWarnings(appdatabase, uid);
  };

  const visible = warnings.length > 0 && !blocked;
  const bg = isDarkMode ? '#1e293b' : '#ffffff';
  const text = isDarkMode ? '#f1f5f9' : '#1a1a2e';
  const sub = isDarkMode ? '#94a3b8' : '#64748b';
  const latest = warnings[warnings.length - 1];

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={close}>
      <View style={styles.backdrop}>
        <View style={[styles.card, { backgroundColor: bg }]}>
          <View style={styles.iconWrap}>
            <Icon name="shield-checkmark-outline" size={26} color="#3B82F6" />
          </View>
          <Text style={[styles.title, { color: text }]}>{t('mod_warning.title')}</Text>
          <Text style={[styles.body, { color: text }]}>
            {t('mod_warning.body', { reason: latest?.reason || '' })}
          </Text>
          {warnings.length > 1 && (
            <Text style={[styles.more, { color: sub }]}>{t('mod_warning.more', { count: warnings.length })}</Text>
          )}
          <TouchableOpacity onPress={close} style={styles.btn} activeOpacity={0.85}>
            <Text style={styles.btnText}>{t('mod_warning.ok')}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', paddingHorizontal: 24 },
  card: { borderRadius: 18, padding: 20, alignItems: 'center' },
  iconWrap: { width: 48, height: 48, borderRadius: 24, backgroundColor: 'rgba(59,130,246,0.12)', alignItems: 'center', justifyContent: 'center', marginBottom: 10 },
  title: { fontSize: 17, fontWeight: '800', textAlign: 'center' },
  body: { fontSize: 14, lineHeight: 21, textAlign: 'center', marginTop: 8 },
  more: { fontSize: 12, marginTop: 6, textAlign: 'center' },
  btn: { marginTop: 16, height: 44, borderRadius: 12, backgroundColor: '#3B82F6', alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center' },
  btnText: { color: '#fff', fontSize: 15, fontWeight: '800' },
});

export default React.memo(ModWarningGate);
