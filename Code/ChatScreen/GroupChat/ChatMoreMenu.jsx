/**
 * ChatMoreMenu — the "⋯" button in the community chat top bar (2026-11-27).
 * Holds the less-used header actions so the bar keeps only Messages, Groups
 * and Translate: Online players and Blocked users. (The staff shield moved to
 * More ▸ Staff.)
 */
import React, { useState } from 'react';
import { View, Text, TouchableOpacity, Modal, StyleSheet } from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';

const ChatMoreMenu = ({ isDarkMode, onOnlineUsers, onBlockedUsers, onOpen }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const bg = isDarkMode ? '#1e293b' : '#FFFFFF';
  const text = isDarkMode ? '#f1f5f9' : '#0f172a';

  const pick = (fn) => { setOpen(false); fn?.(); };

  const items = [
    { key: 'online', icon: 'globe-outline', color: '#22C55E', label: t('chat.online_users'), onPress: onOnlineUsers },
    { key: 'blocked', icon: 'ban-outline', color: '#9CA3AF', label: t('chat.blocked_users'), onPress: onBlockedUsers },
  ];

  return (
    <>
      <TouchableOpacity
        onPress={() => { onOpen?.(); setOpen(true); }}
        activeOpacity={0.7}
        style={styles.btn}
        accessibilityRole="button"
        accessibilityLabel={t('tabs.more')}
      >
        <View style={[styles.circle, { backgroundColor: isDarkMode ? '#37415140' : '#F3F4F6' }]}>
          <Icon name="ellipsis-horizontal" size={18} color={isDarkMode ? '#9CA3AF' : '#6B7280'} />
        </View>
      </TouchableOpacity>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <TouchableOpacity style={styles.backdrop} activeOpacity={1} onPress={() => setOpen(false)}>
          <View style={[styles.menu, { backgroundColor: bg }]}>
            {items.map((it) => (
              <TouchableOpacity key={it.key} style={styles.row} onPress={() => pick(it.onPress)} activeOpacity={0.7}>
                <Icon name={it.icon} size={20} color={it.color} />
                <Text style={[styles.label, { color: text }]}>{it.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </TouchableOpacity>
      </Modal>
    </>
  );
};

const styles = StyleSheet.create({
  // Same button size as the other top-bar icons (CommunityChatHeader iconBtn / iconCircle).
  btn: { position: 'relative', padding: 6 },
  circle: { width: 28, height: 28, borderRadius: 14, justifyContent: 'center', alignItems: 'center' },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.25)', alignItems: 'flex-end', paddingTop: 90, paddingRight: 10 },
  menu: {
    minWidth: 200, borderRadius: 14, paddingVertical: 6,
    shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 6,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  label: { fontSize: 15, fontWeight: '600' },
});

export default ChatMoreMenu;
