/**
 * BanRequestsAdminTab — Admin Dashboard → Ban requests (066).
 *
 * A permanent ban is admin-only ("Rules for mods"). MODs / JMDs send a
 * request with a reason and 1-3 screenshots (Helper/modSteps.js). Pending
 * requests come first, newest first, 20 at a time.
 *
 *   Approve  runs the existing admin ban path (setUserStrike to strike 3 =
 *            permanent, logged with source 'ban_request'), then records the
 *            decision (ban_request_decide).
 *   Reject   with an optional note the asking mod can read.
 *
 * Staff-only screen: English like the rest of the dashboard.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, TouchableOpacity, FlatList, ActivityIndicator, Alert, RefreshControl, StyleSheet, TextInput, Image,
} from 'react-native';
import { setUserStrike } from '../ChatScreen/utils';
import { adminBanRequests, decideBanRequest } from '../Helper/modSteps';

const WARN = '#FF9500';

const fmt = (iso) => (iso
  ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  : '');

export default function BanRequestsAdminTab({ C, accent, danger, bottomInset = 0, actorInfo, onOpenUser, onViewEvidence }) {
  const [view, setView] = useState('pending');
  const [items, setItems] = useState([]);
  const [next, setNext] = useState(null);
  const [pending, setPending] = useState(0);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [rejecting, setRejecting] = useState(null); // id
  const [note, setNote] = useState('');

  const load = useCallback(async (before = null) => {
    setLoading(true);
    try {
      const page = await adminBanRequests(view, { before });
      setItems((prev) => (before ? [...prev, ...(page.items || [])] : (page.items || [])));
      setNext(page.next || null);
      setPending(page.pending || 0);
    } catch (e) {
      Alert.alert('Could not load ban requests', e?.message || 'Try again.');
    } finally {
      setLoading(false);
    }
  }, [view]);

  useEffect(() => { setItems([]); setNext(null); load(); }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const decided = (id, status, decisionNote = null) => {
    setItems((prev) => (view === 'pending'
      ? prev.filter((x) => x.id !== id)
      : prev.map((x) => (x.id === id ? { ...x, status, decisionNote, decidedAt: new Date().toISOString() } : x))));
    setPending((n) => Math.max(0, n - 1));
  };

  const approve = (item) => {
    Alert.alert(
      'Ban permanently?',
      `${item.targetName || item.targetEmail} gets a permanent ban (strike 3). This uses the normal admin ban.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Ban', style: 'destructive', onPress: async () => {
            setBusyId(item.id);
            try {
              const banned = await setUserStrike(
                item.targetEmail, 3, item.targetUid || null, true, actorInfo,
                { id: item.targetUid || null, displayName: item.targetName || null },
                `Ban request from ${item.actorName || 'a mod'}: ${item.reason}`.slice(0, 500),
                'ban_request', item.evidenceUrls || null,
              );
              if (!banned) return; // setUserStrike already said why
              const res = await decideBanRequest(item.id, 'approved', null);
              if (!res?.ok) {
                Alert.alert('Banned, but not marked', `The ban is in place; the request could not be marked approved (${res?.reason || 'error'}). Refresh and try again.`);
                return;
              }
              decided(item.id, 'approved');
            } catch (e) {
              Alert.alert('Not done', e?.message || 'Try again.');
            } finally {
              setBusyId(null);
            }
          },
        },
      ],
    );
  };

  const reject = async (item) => {
    setBusyId(item.id);
    try {
      const res = await decideBanRequest(item.id, 'rejected', note.trim() || null);
      if (!res?.ok) {
        Alert.alert('Not done', res?.reason || 'Try again.');
        return;
      }
      decided(item.id, 'rejected', note.trim() || null);
      setRejecting(null);
      setNote('');
    } catch (e) {
      Alert.alert('Not done', e?.message || 'Try again.');
    } finally {
      setBusyId(null);
    }
  };

  const pill = (text, color) => (
    <View style={[styles.pill, { backgroundColor: `${color}1F` }]}>
      <Text style={[styles.pillText, { color }]}>{text}</Text>
    </View>
  );

  const renderItem = ({ item }) => {
    const busy = busyId === item.id;
    const color = item.status === 'pending' ? WARN : item.status === 'approved' ? danger : C.textMuted;
    return (
      <View style={[styles.card, { backgroundColor: C.surface, borderColor: item.status === 'pending' ? WARN : C.border }]}>
        <View style={styles.rowBetween}>
          {pill(item.status, color)}
          <Text style={[styles.small, { color: C.textFaint }]}>{fmt(item.at)}</Text>
        </View>
        <TouchableOpacity onPress={() => onOpenUser?.({ id: item.targetUid, email: item.targetEmail, displayName: item.targetName || item.targetEmail })}>
          <Text style={[styles.title, { color: C.text }]} numberOfLines={1}>{item.targetName || item.targetEmail}</Text>
          <Text style={[styles.small, { color: C.textFaint }]} numberOfLines={1}>{item.targetEmail} · open profile ›</Text>
        </TouchableOpacity>
        <Text style={[styles.small, { color: C.textMuted }]}>
          Asked by <Text style={{ color: C.text, fontWeight: '700' }}>{item.actorName || item.actorUid}</Text>
          {item.actorRole ? ` (${item.actorRole.replace('_', ' ')})` : ''}
        </Text>
        <Text style={[styles.body, { color: C.text }]}>{item.reason}</Text>
        <View style={styles.rowGap}>
          {(item.evidenceUrls || []).map((u, i) => (
            <TouchableOpacity key={u} onPress={() => onViewEvidence?.(item.evidenceUrls, i)}>
              <Image source={{ uri: u }} style={[styles.thumb, { borderColor: C.border }]} />
            </TouchableOpacity>
          ))}
        </View>
        {item.decidedAt && (
          <Text style={[styles.small, { color: C.textFaint }]}>
            Decided {fmt(item.decidedAt)}{item.decisionNote ? ` · ${item.decisionNote}` : ''}
          </Text>
        )}
        {item.status === 'pending' && (
          rejecting === item.id ? (
            <View style={{ gap: 8 }}>
              <TextInput
                value={note}
                onChangeText={setNote}
                placeholder="Note for the mod (optional)"
                placeholderTextColor={C.textFaint}
                maxLength={300}
                style={[styles.input, { color: C.text, backgroundColor: C.border }]}
              />
              <View style={styles.actions}>
                <TouchableOpacity onPress={() => { setRejecting(null); setNote(''); }} style={[styles.btn, { backgroundColor: C.border }]}>
                  <Text style={[styles.btnText, { color: C.text }]}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => reject(item)} disabled={busy} style={[styles.btn, { backgroundColor: C.textMuted }]}>
                  {busy ? <ActivityIndicator color="#FFF" /> : <Text style={styles.btnText}>Reject</Text>}
                </TouchableOpacity>
              </View>
            </View>
          ) : (
            <View style={styles.actions}>
              {busy ? <ActivityIndicator color={accent} /> : (
                <>
                  <TouchableOpacity onPress={() => { setRejecting(item.id); setNote(''); }} style={[styles.btn, { backgroundColor: C.textMuted }]}>
                    <Text style={styles.btnText}>Reject…</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => approve(item)} style={[styles.btn, { backgroundColor: danger }]}>
                    <Text style={styles.btnText}>Approve ban</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
          )
        )}
      </View>
    );
  };

  const tabs = [
    { key: 'pending', label: 'Pending', count: pending },
    { key: 'all', label: 'All' },
    { key: 'decided', label: 'Decided' },
  ];

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.tabs}>
        {tabs.map((tab) => {
          const on = view === tab.key;
          return (
            <TouchableOpacity
              key={tab.key}
              onPress={() => setView(tab.key)}
              style={[styles.tab, { backgroundColor: on ? accent : C.surface, borderColor: on ? accent : C.border }]}
            >
              <Text style={[styles.tabText, { color: on ? '#FFF' : C.textMuted }]}>
                {tab.label}{tab.count > 0 ? ` (${tab.count})` : ''}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
      <FlatList
        data={items}
        keyExtractor={(x) => String(x.id)}
        renderItem={renderItem}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: bottomInset + 24 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        ListHeaderComponent={
          <Text style={[styles.small, { color: C.textMuted, marginBottom: 8 }]}>
            MODs and Junior Mods can't ban permanently. They ask here with a reason and proof; you decide.
            Approve applies the normal permanent ban (strike 3).
          </Text>
        }
        ListEmptyComponent={loading
          ? <ActivityIndicator style={{ marginTop: 32 }} color={accent} />
          : <Text style={[styles.empty, { color: C.textMuted }]}>{view === 'pending' ? 'No requests waiting.' : 'No requests yet.'}</Text>}
        ListFooterComponent={next ? (
          <TouchableOpacity onPress={() => load(next)} disabled={loading} style={styles.more}>
            {loading ? <ActivityIndicator color={accent} /> : <Text style={{ color: accent, fontWeight: '700' }}>Load more</Text>}
          </TouchableOpacity>
        ) : null}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  tabs: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingVertical: 10 },
  tab: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1 },
  tabText: { fontSize: 13, fontWeight: '700' },
  card: { borderWidth: 1, borderRadius: 14, padding: 12, marginBottom: 10, gap: 8 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  rowGap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  title: { fontSize: 15, fontWeight: '800' },
  pill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 },
  pillText: { fontSize: 11, fontWeight: '800', textTransform: 'capitalize' },
  small: { fontSize: 12, lineHeight: 17 },
  body: { fontSize: 14, lineHeight: 20 },
  thumb: { width: 64, height: 64, borderRadius: 8, borderWidth: 1 },
  input: { borderRadius: 10, padding: 10, fontSize: 14 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, minHeight: 34, alignItems: 'center' },
  btn: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10 },
  btnText: { color: '#FFF', fontSize: 13, fontWeight: '800' },
  empty: { textAlign: 'center', marginTop: 32, fontSize: 14 },
  more: { alignItems: 'center', paddingVertical: 14 },
});

