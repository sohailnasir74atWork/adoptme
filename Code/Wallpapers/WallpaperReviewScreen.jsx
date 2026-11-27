/**
 * WallpaperReviewScreen — More ▸ Staff ▸ Wallpaper review (2026-11-27).
 * Oldest pending submission first; Approve publishes it (the server then
 * notifies the author and adds the stars), Reject asks for a reason.
 * Staff-only screen, kept in English like the other staff tools.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, Image, TouchableOpacity, FlatList, Modal, ActivityIndicator, StyleSheet, Alert } from 'react-native';
import { useGlobalState } from '../GlobelStats';
import { getThemeColors } from '../Helper/themeColors';
import { loadPending, approve, reject, REJECT_REASONS } from './communityWallpapers';

const REASON_LABEL = {
  not_adopt_me: 'Not Adopt Me',
  low_quality: 'Low quality',
  not_yours: 'Not their picture',
  inappropriate: 'Inappropriate',
};

const ago = (ts) => {
  const ms = typeof ts?.toMillis === 'function' ? ts.toMillis() : 0;
  if (!ms) return '';
  const h = Math.round((Date.now() - ms) / 3600000);
  return h < 1 ? 'just now' : h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
};

const WallpaperReviewScreen = () => {
  const { theme, user, firestoreDB, isAdmin } = useGlobalState();
  const c = getThemeColors(theme === 'dark');
  const [list, setList] = useState(null);
  const [full, setFull] = useState(null);
  const [rejecting, setRejecting] = useState(null);
  const isStaff = isAdmin || !!user?.isModerator;

  const load = useCallback(async () => {
    if (!firestoreDB || !isStaff) return;
    try { setList(await loadPending(firestoreDB)); } catch (e) { setList([]); Alert.alert('Could not load', e.message); }
  }, [firestoreDB, isStaff]);
  useEffect(() => { load(); }, [load]);

  const done = (id) => setList((l) => l.filter((w) => w.id !== id));
  const doApprove = async (w) => {
    try { await approve(firestoreDB, w.id, user.id); done(w.id); } catch (e) { Alert.alert('Approve failed', e.message); }
  };
  const doReject = async (w, reason) => {
    setRejecting(null);
    try { await reject(firestoreDB, w.id, user.id, reason); done(w.id); } catch (e) { Alert.alert('Reject failed', e.message); }
  };

  if (!isStaff) return <View style={[styles.center, { backgroundColor: c.bg }]}><Text style={{ color: c.text }}>Staff only.</Text></View>;

  return (
    <View style={[styles.flex1, { backgroundColor: c.bg }]}>
      <FlatList
        data={list || []}
        keyExtractor={(w) => w.id}
        contentContainerStyle={styles.pad}
        refreshing={false}
        onRefresh={load}
        ListHeaderComponent={<Text style={[styles.head, { color: c.textSecondary }]}>{list ? `${list.length} waiting · oldest first` : ''}</Text>}
        ListEmptyComponent={list === null ? <ActivityIndicator style={styles.empty} /> : <Text style={[styles.emptyText, { color: c.textSecondary }]}>Nothing to review.</Text>}
        renderItem={({ item: w }) => (
          <View style={[styles.card, { backgroundColor: c.bgAlt }]}>
            <TouchableOpacity onPress={() => setFull(w)}>
              <Image source={{ uri: w.url }} style={styles.img} resizeMethod="resize" />
            </TouchableOpacity>
            <View style={styles.meta}>
              <Text style={[styles.title, { color: c.text }]} numberOfLines={2}>{w.title}</Text>
              <Text style={[styles.sub, { color: c.textSecondary }]}>by {w.displayName || 'player'} · {ago(w.createdAt)}</Text>
              <Text style={[styles.sub, { color: c.textSecondary }]}>{w.width} × {w.height}</Text>
              <View style={styles.btns}>
                <TouchableOpacity style={[styles.btn, styles.ok]} onPress={() => doApprove(w)}><Text style={styles.okText}>Approve</Text></TouchableOpacity>
                <TouchableOpacity style={[styles.btn, { backgroundColor: c.bg }]} onPress={() => setRejecting(w)}><Text style={styles.noText}>Reject</Text></TouchableOpacity>
              </View>
            </View>
          </View>
        )}
      />

      <Modal visible={!!full} transparent onRequestClose={() => setFull(null)}>
        <TouchableOpacity style={styles.fullWrap} activeOpacity={1} onPress={() => setFull(null)}>
          {full && <Image source={{ uri: full.url }} style={styles.fullImg} resizeMode="contain" />}
        </TouchableOpacity>
      </Modal>

      <Modal visible={!!rejecting} transparent animationType="fade" onRequestClose={() => setRejecting(null)}>
        <TouchableOpacity style={styles.backdrop} activeOpacity={1} onPress={() => setRejecting(null)}>
          <View style={[styles.sheet, { backgroundColor: c.bgAlt }]}>
            <Text style={[styles.sheetTitle, { color: c.text }]}>Why reject?</Text>
            {REJECT_REASONS.map((r) => (
              <TouchableOpacity key={r} style={styles.reason} onPress={() => doReject(rejecting, r)}>
                <Text style={[styles.reasonText, { color: c.text }]}>{REASON_LABEL[r]}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </TouchableOpacity>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  pad: { padding: 12, gap: 10 },
  head: { fontSize: 12.5, fontWeight: '700', marginBottom: 2 },
  empty: { marginTop: 60 },
  emptyText: { textAlign: 'center', marginTop: 60, fontSize: 14 },
  card: { flexDirection: 'row', gap: 12, borderRadius: 16, padding: 10 },
  img: { width: 96, height: 170, borderRadius: 10, backgroundColor: '#0002' },
  meta: { flex: 1, gap: 4 },
  title: { fontSize: 15, fontWeight: '800' },
  sub: { fontSize: 12 },
  btns: { flexDirection: 'row', gap: 8, marginTop: 'auto' },
  btn: { flex: 1, borderRadius: 10, paddingVertical: 10, alignItems: 'center' },
  ok: { backgroundColor: '#16A34A' },
  okText: { color: '#fff', fontWeight: '800', fontSize: 13.5 },
  noText: { color: '#EF4444', fontWeight: '800', fontSize: 13.5 },
  fullWrap: { flex: 1, backgroundColor: '#000' },
  fullImg: { flex: 1, width: '100%' },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 30 },
  sheet: { borderRadius: 16, paddingVertical: 8 },
  sheetTitle: { fontSize: 16, fontWeight: '800', textAlign: 'center', paddingVertical: 10 },
  reason: { paddingVertical: 13, paddingHorizontal: 18 },
  reasonText: { fontSize: 15, fontWeight: '600' },
});

export default WallpaperReviewScreen;
