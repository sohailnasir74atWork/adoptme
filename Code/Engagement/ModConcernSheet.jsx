/**
 * ModConcernSheet — "Raise a concern" from Mod Tools. A MOD / JMD writes
 * privately to the admins (10-1000 characters), optionally picking which
 * mod it is about. Only admins read it (supabase/065 mod_concern_submit,
 * 5 a day); other mods never can.
 *
 * The mod list comes from the Mods screen's cached roster when there is
 * one, otherwise one small RTDB read of `mods` when the sheet opens.
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, Modal, StyleSheet, ActivityIndicator,
  KeyboardAvoidingView, Platform, ScrollView, Alert,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Icon from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { ref, get } from '@react-native-firebase/database';
import { useLocalState } from '../LocalGlobelStats';
import { CONCERN_LIMITS, concernProblem, submitConcern, rulesReasonText } from '../Helper/modRules';

const ACCENT = '#7C3AED';

const ModConcernSheet = ({ visible, viewerUid, defaultAbout, appdatabase, isDarkMode, onClose, onSent }) => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { localState } = useLocalState();
  const [body, setBody] = useState('');
  const [about, setAbout] = useState(null);
  const [roster, setRoster] = useState([]);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setBody('');
    setSending(false);
    const cached = localState?.modsRoster?.data;
    const pick = (list) => {
      const mods = (list || []).filter((m) => m.uid && m.uid !== viewerUid);
      setRoster(mods);
      setAbout(mods.some((m) => m.uid === defaultAbout) ? defaultAbout : null);
    };
    if (cached?.length) { pick(cached); return; }
    if (!appdatabase) { pick([]); return; }
    let live = true;
    get(ref(appdatabase, 'mods'))
      .then((snap) => {
        if (!live) return;
        pick(snap.exists()
          ? Object.entries(snap.val()).map(([uid, d]) => ({ uid, displayName: d?.displayName || 'Unknown', role: d?.role || 'mod' }))
          : []);
      })
      .catch(() => live && pick([]));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const colors = useMemo(() => ({
    sheet: isDarkMode ? '#0f172a' : '#ffffff',
    text: isDarkMode ? '#f1f5f9' : '#1a1a2e',
    sub: isDarkMode ? '#94a3b8' : '#64748b',
    field: isDarkMode ? '#1e293b' : '#f8fafc',
    border: isDarkMode ? '#334155' : '#e2e8f0',
  }), [isDarkMode]);

  const problem = concernProblem(body);
  const canSend = !problem && !sending;
  const trimmed = body.trim();
  const short = trimmed.length > 0 && trimmed.length < CONCERN_LIMITS.min;

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    try {
      const res = await submitConcern(trimmed, about);
      if (!res?.ok) {
        Alert.alert(t('mod_rules.not_sent'), rulesReasonText(t, res));
        return;
      }
      onSent?.();
      Alert.alert(t('mod_rules.concern_sent_title'), t('mod_rules.concern_sent'));
    } catch (e) {
      Alert.alert(t('mod_rules.not_sent'), t('mod_rules.err_network'));
    } finally {
      setSending(false);
    }
  };

  const chip = (key, label, on) => (
    <TouchableOpacity
      key={key ?? 'none'}
      onPress={() => setAbout(key)}
      activeOpacity={0.7}
      style={[styles.chip, { borderColor: on ? ACCENT : colors.border, backgroundColor: on ? ACCENT + '1A' : colors.field }]}
    >
      <Text style={[styles.chipText, { color: on ? ACCENT : colors.text }]} numberOfLines={1}>{label}</Text>
    </TouchableOpacity>
  );

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
        <View style={[styles.sheet, { backgroundColor: colors.sheet, paddingBottom: insets.bottom + 12 }]}>
          <View style={[styles.grabber, { backgroundColor: colors.border }]} />
          <View style={styles.head}>
            <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>{t('mod_rules.concern_title')}</Text>
            <TouchableOpacity onPress={onClose} hitSlop={10}>
              <Icon name="close" size={22} color={colors.sub} />
            </TouchableOpacity>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 4 }}>
            <Text style={[styles.label, { color: colors.text }]}>{t('mod_rules.concern_about')}</Text>
            <View style={styles.chips}>
              {chip(null, t('mod_rules.concern_no_mod'), about === null)}
              {roster.map((m) => chip(m.uid, m.displayName, about === m.uid))}
            </View>
            <Text style={[styles.label, { color: colors.text }]}>{t('mod_rules.concern_body_label')}</Text>
            <TextInput
              value={body}
              onChangeText={setBody}
              placeholder={t('mod_rules.concern_hint')}
              placeholderTextColor={colors.sub}
              maxLength={CONCERN_LIMITS.max}
              multiline
              textAlignVertical="top"
              style={[styles.input, { backgroundColor: colors.field, color: colors.text, borderColor: colors.border }]}
            />
            <View style={styles.counterRow}>
              <Text style={[styles.counter, { color: short ? '#EF4444' : colors.sub }]}>
                {short
                  ? t('mod_feedback.min_chars', { count: CONCERN_LIMITS.min - trimmed.length })
                  : `${body.length}/${CONCERN_LIMITS.max}`}
              </Text>
            </View>
            <View style={[styles.privacy, { backgroundColor: ACCENT + '12' }]}>
              <Icon name="lock-closed-outline" size={15} color={ACCENT} />
              <Text style={[styles.privacyText, { color: colors.sub }]}>{t('mod_rules.concern_privacy')}</Text>
            </View>
          </ScrollView>
          <TouchableOpacity
            onPress={send}
            disabled={!canSend}
            activeOpacity={0.85}
            style={[styles.sendBtn, { backgroundColor: ACCENT, opacity: canSend ? 1 : 0.45 }]}
          >
            {sending ? <ActivityIndicator color="#fff" /> : <Text style={styles.sendText}>{t('mod_rules.concern_send')}</Text>}
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingHorizontal: 16, paddingTop: 8, maxHeight: '90%' },
  grabber: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, marginBottom: 10 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  title: { flex: 1, fontSize: 18, fontWeight: '800' },
  label: { fontSize: 13, fontWeight: '700', marginTop: 12, marginBottom: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 11, paddingVertical: 7, borderRadius: 16, borderWidth: 1, maxWidth: '100%' },
  chipText: { fontSize: 13, fontWeight: '600' },
  input: { minHeight: 110, maxHeight: 200, borderWidth: 1, borderRadius: 12, padding: 12, fontSize: 14, lineHeight: 20 },
  counterRow: { alignItems: 'flex-end', marginTop: 4 },
  counter: { fontSize: 11 },
  privacy: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', padding: 10, borderRadius: 10, marginTop: 10 },
  privacyText: { flex: 1, fontSize: 12, lineHeight: 17 },
  sendBtn: { height: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginTop: 12 },
  sendText: { color: '#fff', fontSize: 15, fontWeight: '800' },
});

export default React.memo(ModConcernSheet);
