/**
 * ChatRoomPicker — the language-room switch as one small flag button
 * (cleaner chat, 2026-11-27). Replaces the row of language chips; it sits at
 * the start of the pinned-message line. Tapping opens the list of rooms.
 */
import React, { useState } from 'react';
import { View, Text, TouchableOpacity, Modal, StyleSheet, ScrollView } from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import config from '../../Helper/Environment';

const ChatRoomPicker = ({ channels, active, onPick, isDarkMode, title }) => {
  const [open, setOpen] = useState(false);
  const bg = isDarkMode ? '#1e293b' : '#FFFFFF';
  const text = isDarkMode ? '#f1f5f9' : '#0f172a';
  const border = isDarkMode ? '#334155' : '#E5E7EB';

  return (
    <>
      <TouchableOpacity
        onPress={() => setOpen(true)}
        activeOpacity={0.75}
        style={[styles.btn, { borderColor: border, backgroundColor: bg }]}
        accessibilityRole="button"
        accessibilityLabel={active?.label}
      >
        <Text style={styles.flag}>{active?.flag}</Text>
        <Icon name="chevron-down" size={12} color={isDarkMode ? '#94a3b8' : '#64748b'} />
      </TouchableOpacity>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <TouchableOpacity style={styles.backdrop} activeOpacity={1} onPress={() => setOpen(false)}>
          <View style={[styles.sheet, { backgroundColor: bg }]}>
            {!!title && <Text style={[styles.title, { color: text }]}>{title}</Text>}
            <ScrollView>
              {channels.map((ch) => {
                const on = ch.id === active?.id;
                return (
                  <TouchableOpacity
                    key={ch.id}
                    style={[styles.row, on && { backgroundColor: isDarkMode ? '#3B82F620' : '#FFF1F1' }]}
                    onPress={() => { setOpen(false); if (!on) onPick(ch); }}
                    activeOpacity={0.7}
                  >
                    <Text style={styles.rowFlag}>{ch.flag}</Text>
                    <Text style={[styles.rowLabel, { color: text }, on && styles.rowLabelOn]}>{ch.label}</Text>
                    {on && <Icon name="checkmark" size={18} color={config.colors.primary} />}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        </TouchableOpacity>
      </Modal>
    </>
  );
};

const styles = StyleSheet.create({
  btn: { flexDirection: 'row', alignItems: 'center', gap: 2, borderWidth: 1, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 3 },
  flag: { fontSize: 15 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 28 },
  sheet: { borderRadius: 18, paddingVertical: 10, maxHeight: '70%' },
  title: { fontSize: 16, fontWeight: '800', textAlign: 'center', marginBottom: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, paddingHorizontal: 18 },
  rowFlag: { fontSize: 20 },
  rowLabel: { flex: 1, fontSize: 15, fontWeight: '500' },
  rowLabelOn: { fontWeight: '800' },
});

export default ChatRoomPicker;
