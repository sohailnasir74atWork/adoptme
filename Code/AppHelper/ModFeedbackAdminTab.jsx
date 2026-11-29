/**
 * ModFeedbackAdminTab — Admin Dashboard → Mod Feedback.
 *
 *   Overview  every MOD/JMD, last 30 days: thanks, private ★ average and
 *             count (appeals and blanket raters left out, as in the mod's
 *             own summary), rating tags, appeal / blanket counts, pending
 *             notes, open reports. Players never see these numbers. Tap a
 *             mod to see everything about them.
 *   Reports   private ratings an admin should read (a comment, <= 2 stars,
 *             a critical tag, or an appeal) → Mark handled
 *   Review    every thank-you note waiting for approval, plus notes hidden
 *             by 3 player reports, reported once, or disputed by the mod
 *             → Approve / Keep or Remove
 *   Done      what admins already decided
 *   Rules     which MODs / JMDs accepted the current Mod Rules (065)
 *   Concerns  what mods raised privately from Mod Tools, newest first,
 *             with the writer and the mod it is about → Mark done
 *
 * Reports from "Report this mod" sit in Reports with a REPORT mark (no
 * stars; reasons match the Mod Rules).
 *
 * Every item shows who wrote it, an APPEAL mark when this mod muted /
 * struck / banned the writer in the last 30 days, and a BLANKET mark when
 * the writer rated 4+ mods within 24 h. Admin-only; supabase/063b + 064
 * check on the server.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, TouchableOpacity, FlatList, ActivityIndicator, Alert, RefreshControl, StyleSheet,
} from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { adminOverview, adminQueue, adminAct, tagMeta, tagLabel, flagLabel } from '../Helper/modFeedback';
import { adminRulesList, adminConcerns, adminConcernDone } from '../Helper/modRules';

const WARN = '#FF9500';
const PURPLE = '#7C3AED';
const OK = '#34C759';

const fmt = (iso) => (iso
  ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  : '');
const daysAgo = (iso) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 86400000));
const flagText = (t, flags) => Object.entries(flags || {})
  .map(([k, n]) => `${flagLabel(t, k)} ×${n}`)
  .join(', ');
const tagCounts = (t, tags) => Object.entries(tags || {})
  .sort((a, b) => b[1] - a[1])
  .map(([k, n]) => `${tagMeta(k).emoji} ${tagLabel(t, k)} ${n}`)
  .join('  ·  ');
const starText = (n) => '★'.repeat(n || 0) + '☆'.repeat(Math.max(0, 5 - (n || 0)));
const BLUE = '#0EA5E9';

export default function ModFeedbackAdminTab({ C, accent, danger, bottomInset = 0 }) {
  const { t } = useTranslation();
  const [view, setView] = useState('overview');
  const [overview, setOverview] = useState(null);
  const [modFilter, setModFilter] = useState(null); // { uid, name }
  const [items, setItems] = useState([]);
  const [next, setNext] = useState(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [rules, setRules] = useState(null); // { version, accepted, total, mods }
  const [openConcerns, setOpenConcerns] = useState(0);

  const loadOverview = useCallback(async () => {
    try {
      setOverview(await adminOverview());
    } catch (e) {
      Alert.alert('Could not load Mod Feedback', e?.message || 'Try again.');
    }
  }, []);

  const loadQueue = useCallback(async (before = null) => {
    if (view === 'overview') return;
    if (view === 'rules') {
      try { setRules(await adminRulesList()); } catch (e) { Alert.alert('Could not load', e?.message || 'Try again.'); }
      return;
    }
    setLoading(true);
    try {
      if (view === 'concerns' || view === 'concerns_done') {
        const page = await adminConcerns(view === 'concerns' ? 'open' : 'done', { before });
        setItems((prev) => (before ? [...prev, ...(page.items || [])] : (page.items || [])));
        setNext(page.next || null);
        setOpenConcerns(page.open || 0);
        return;
      }
      const page = await adminQueue(view, { mod: modFilter?.uid || null, before });
      setItems((prev) => (before ? [...prev, ...(page.items || [])] : (page.items || [])));
      setNext(page.next || null);
    } catch (e) {
      Alert.alert('Could not load', e?.message || 'Try again.');
    } finally {
      setLoading(false);
    }
  }, [view, modFilter]);

  useEffect(() => { loadOverview(); }, [loadOverview]);
  // Open-concerns count for the tab label: one paged read when the tab opens.
  useEffect(() => {
    adminConcerns('open').then((p) => setOpenConcerns(p?.open || 0)).catch(() => {});
  }, []);
  useEffect(() => { setItems([]); setNext(null); loadQueue(); }, [loadQueue]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([loadOverview(), loadQueue()]);
    setRefreshing(false);
  }, [loadOverview, loadQueue]);

  const act = useCallback(async (item, action) => {
    setBusyId(item.id);
    try {
      const res = await adminAct(item.id, action);
      if (!res?.ok) {
        Alert.alert('Not done', res?.reason || 'Try again.');
        return;
      }
      // 'all' keeps the item (now decided); the queues drop it.
      if (view === 'all') loadQueue();
      else setItems((prev) => prev.filter((x) => x.id !== item.id));
      loadOverview();
    } catch (e) {
      Alert.alert('Not done', e?.message || 'Try again.');
    } finally {
      setBusyId(null);
    }
  }, [view, loadQueue, loadOverview]);

  const markConcernDone = useCallback(async (item) => {
    setBusyId(item.id);
    try {
      const res = await adminConcernDone(item.id);
      if (!res?.ok) {
        Alert.alert('Not done', res?.reason || 'Try again.');
        return;
      }
      setItems((prev) => prev.filter((x) => x.id !== item.id));
      setOpenConcerns((n) => Math.max(0, n - 1));
    } catch (e) {
      Alert.alert('Not done', e?.message || 'Try again.');
    } finally {
      setBusyId(null);
    }
  }, []);

  const confirmRemove = (item) => {
    Alert.alert(
      'Remove this note?',
      'It disappears for everyone, and the writer can’t post another note about this mod.',
      [{ text: 'Cancel', style: 'cancel' }, { text: 'Remove', style: 'destructive', onPress: () => act(item, 'remove') }],
    );
  };

  const openMod = (m) => {
    setModFilter({ uid: m.uid, name: m.name || m.uid });
    setView('all');
  };

  const tabs = [
    { key: 'overview', label: 'Overview' },
    { key: 'reports', label: 'Reports', count: overview?.reports },
    { key: 'review', label: 'Review', count: overview?.review },
    { key: 'done', label: 'Done' },
    { key: 'rules', label: 'Rules' },
    { key: 'concerns', label: 'Concerns', count: openConcerns },
  ];

  const pill = (text, color) => (
    <View style={[styles.pill, { backgroundColor: `${color}1F` }]}>
      <Text style={[styles.pillText, { color }]}>{text}</Text>
    </View>
  );

  const renderMod = ({ item: m }) => (
    <TouchableOpacity onPress={() => openMod(m)} style={[styles.card, { backgroundColor: C.surface, borderColor: C.border }]}>
      <View style={styles.rowBetween}>
        <Text style={[styles.title, { color: C.text }]} numberOfLines={1}>{m.name || m.uid}</Text>
        {pill(m.role === 'mod' ? 'MOD' : 'JMD', m.role === 'mod' ? '#3B82F6' : '#8B5CF6')}
      </View>
      <View style={styles.statRow}>
        <Text style={[styles.stat, { color: C.textMuted }]}>❤️ {m.thanks30 || 0} thanks / 30d ({m.thanks || 0} all)</Text>
        <Text style={[styles.stat, { color: m.avgStars30 != null && m.avgStars30 < 3 ? danger : C.textMuted }]}>
          {m.ratings30 > 0 ? `★${Number(m.avgStars30).toFixed(1)} from ${m.ratings30}` : 'No ratings'} / 30d
        </Text>
        <Text style={[styles.stat, { color: C.textMuted }]}>💬 {m.notes} notes</Text>
      </View>
      <View style={styles.statRow}>
        {m.held > 0 && <Text style={[styles.stat, { color: WARN }]}>⏸ {m.held} pending</Text>}
        <Text style={[styles.stat, { color: m.openReports > 0 ? danger : C.textMuted }]}>🔒 {m.openReports} open</Text>
        <Text style={[styles.stat, { color: m.reports30 >= 3 ? danger : C.textMuted }]}>{m.reports30} private / 30d</Text>
        {m.appeal30 > 0 && <Text style={[styles.stat, { color: WARN }]}>⚖️ {m.appeal30} appeal</Text>}
        {m.blanket30 > 0 && <Text style={[styles.stat, { color: PURPLE }]}>📋 {m.blanket30} blanket</Text>}
      </View>
      {Object.keys(m.ratingTags30 || {}).length > 0 && (
        <Text style={[styles.small, { color: C.textMuted }]} numberOfLines={2}>
          Private: {tagCounts(t, m.ratingTags30)}
        </Text>
      )}
      {Object.keys(m.tags || {}).length > 0 && (
        <Text style={[styles.small, { color: C.textFaint }]} numberOfLines={2}>
          Public: {tagCounts(t, m.tags)}
        </Text>
      )}
    </TouchableOpacity>
  );

  const renderItem = ({ item }) => {
    const isPublic = item.kind === 'public';
    const busy = busyId === item.id;
    const statusColor = { visible: OK, held: WARN, removed: danger, open: PURPLE, closed: C.textMuted }[item.status] || C.textMuted;
    return (
      <View style={[styles.card, { backgroundColor: C.surface, borderColor: item.sanction ? WARN : C.border }]}>
        <View style={styles.rowBetween}>
          <View style={styles.rowGap}>
            {pill(isPublic ? 'Public note' : item.report ? 'Report' : 'Private feedback', isPublic ? accent : item.report ? danger : PURPLE)}
            {pill(item.holdReason === 'pending' && item.status === 'held' ? 'pending' : item.status, statusColor)}
            {item.appeal && pill('Appeal', WARN)}
            {item.blanket && pill('Blanket', PURPLE)}
          </View>
          <Text style={[styles.small, { color: C.textFaint }]}>{fmt(item.at)}</Text>
        </View>

        <Text style={[styles.small, { color: C.textMuted }]}>
          About <Text style={{ color: C.text, fontWeight: '700' }}>{item.modName || item.modUid}</Text>
          {'  ·  '}From <Text style={{ color: C.text, fontWeight: '700' }}>{item.authorName || 'Unknown'}</Text>
          <Text style={{ color: C.textFaint }}> ({item.authorUid})</Text>
        </Text>

        {item.sanction && (
          <View style={[styles.warnBox, { backgroundColor: `${WARN}1A` }]}>
            <Ionicons name="warning-outline" size={14} color={WARN} />
            <Text style={[styles.warnText, { color: C.text }]}>
              This mod gave the writer a {item.sanction.action} {daysAgo(item.sanction.at)}d ago
              {item.sanction.reason ? `: “${item.sanction.reason}”` : ''}.{isPublic ? ' Could be a revenge note.' : ' Treat it as an appeal; it is left out of the mod’s summary.'}
            </Text>
          </View>
        )}

        {item.blanket && (
          <Text style={[styles.small, { color: PURPLE }]}>
            Blanket: this player rated 4+ mods within 24 h. Left out of the mod’s summary.
          </Text>
        )}
        {item.stars > 0 && (
          <Text style={[styles.stars, { color: item.stars <= 2 ? danger : WARN }]}>{starText(item.stars)}</Text>
        )}
        {(item.tags || []).length > 0 && (
          <View style={styles.rowGap}>
            {item.tags.map((k) => (
              <Text key={k} style={[styles.tag, { color: tagMeta(k).positive ? BLUE : WARN, backgroundColor: C.surfaceAlt || C.fieldBg }]}>
                {tagMeta(k).emoji} {tagLabel(t, k)}
              </Text>
            ))}
          </View>
        )}
        {item.body ? (
          <Text style={[styles.body, { color: C.text }]}>{item.body}</Text>
        ) : (
          <Text style={[styles.small, { color: C.textFaint }]}>No text</Text>
        )}
        {item.editedAt && <Text style={[styles.small, { color: C.textFaint }]}>Edited {fmt(item.editedAt)}</Text>}

        {item.holdReason === 'flags' && (
          <Text style={[styles.small, { color: WARN }]}>Hidden: 3 players reported it.</Text>
        )}
        {Object.keys(item.flags || {}).length > 0 && (
          <Text style={[styles.small, { color: C.textMuted }]}>
            Reports: {flagText(t, item.flags)}{item.staffFlags > 0 ? ` (${item.staffFlags} from staff, not counted)` : ''}
          </Text>
        )}
        {item.dispute && (
          <View style={[styles.warnBox, { backgroundColor: `${PURPLE}14` }]}>
            <Ionicons name="hand-left-outline" size={14} color={PURPLE} />
            <Text style={[styles.warnText, { color: C.text }]}>
              The mod disputes it: “{item.dispute.reason}”
            </Text>
          </View>
        )}
        {item.reviewedAt && (
          <Text style={[styles.small, { color: C.textFaint }]}>
            Decided {fmt(item.reviewedAt)}{item.reviewNote ? ` · ${item.reviewNote}` : ''}
          </Text>
        )}

        <View style={styles.actions}>
          {busy ? <ActivityIndicator color={accent} /> : isPublic ? (
            <>
              {(item.needsReview || item.status !== 'visible') && (
                <TouchableOpacity onPress={() => act(item, 'approve')} style={[styles.btn, { backgroundColor: OK }]}>
                  <Text style={styles.btnText}>{item.status === 'visible' ? 'Keep' : item.status === 'removed' ? 'Put back' : 'Approve'}</Text>
                </TouchableOpacity>
              )}
              {item.status !== 'removed' && (
                <TouchableOpacity onPress={() => confirmRemove(item)} style={[styles.btn, { backgroundColor: danger }]}>
                  <Text style={styles.btnText}>Remove</Text>
                </TouchableOpacity>
              )}
            </>
          ) : item.status === 'open' ? (
            <TouchableOpacity onPress={() => act(item, 'close')} style={[styles.btn, { backgroundColor: PURPLE }]}>
              <Text style={styles.btnText}>Mark handled</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>
    );
  };

  const renderRule = ({ item: m }) => (
    <View style={[styles.card, { backgroundColor: C.surface, borderColor: m.acceptedAt ? C.border : WARN }]}>
      <View style={styles.rowBetween}>
        <Text style={[styles.title, { color: C.text }]} numberOfLines={1}>{m.name || m.uid}</Text>
        {pill(m.role === 'mod' ? 'MOD' : 'JMD', m.role === 'mod' ? '#3B82F6' : '#8B5CF6')}
      </View>
      <Text style={[styles.small, { color: m.acceptedAt ? OK : WARN, fontWeight: '700' }]}>
        {m.acceptedAt ? `✓ Accepted ${fmt(m.acceptedAt)}` : 'Not accepted yet (asked next time they open Mod Tools)'}
      </Text>
    </View>
  );

  const renderConcern = ({ item: c }) => (
    <View style={[styles.card, { backgroundColor: C.surface, borderColor: c.status === 'open' ? PURPLE : C.border }]}>
      <View style={styles.rowBetween}>
        <View style={styles.rowGap}>
          {pill('Concern', PURPLE)}
          {pill(c.status, c.status === 'open' ? PURPLE : C.textMuted)}
        </View>
        <Text style={[styles.small, { color: C.textFaint }]}>{fmt(c.at)}</Text>
      </View>
      <Text style={[styles.small, { color: C.textMuted }]}>
        From <Text style={{ color: C.text, fontWeight: '700' }}>{c.authorName || 'Unknown'}</Text>
        <Text style={{ color: C.textFaint }}> ({c.authorUid})</Text>
        {'  ·  '}About {c.aboutUid
          ? <Text style={{ color: C.text, fontWeight: '700' }}>{c.aboutName || c.aboutUid}</Text>
          : <Text style={{ color: C.textFaint }}>no mod picked</Text>}
      </Text>
      <Text style={[styles.body, { color: C.text }]}>{c.body}</Text>
      {c.doneAt && <Text style={[styles.small, { color: C.textFaint }]}>Done {fmt(c.doneAt)}</Text>}
      <View style={styles.actions}>
        {busyId === c.id ? <ActivityIndicator color={accent} /> : c.status === 'open' ? (
          <TouchableOpacity onPress={() => markConcernDone(c)} style={[styles.btn, { backgroundColor: PURPLE }]}>
            <Text style={styles.btnText}>Mark done</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    </View>
  );

  const listData = view === 'overview' ? (overview?.mods || []) : view === 'rules' ? (rules?.mods || []) : items;
  const listRender = view === 'overview' ? renderMod : view === 'rules' ? renderRule
    : (view === 'concerns' || view === 'concerns_done') ? renderConcern : renderItem;
  const listHeader = view === 'overview' ? (
    <Text style={[styles.small, { color: C.textMuted, marginBottom: 8 }]}>
      Only admins see these numbers. Players see thanks and approved notes, never a score. Mods see only their own month summary (5+ fair ratings).
    </Text>
  ) : view === 'rules' ? (
    <Text style={[styles.small, { color: C.textMuted, marginBottom: 8 }]}>
      {rules ? `Rules version ${rules.version}: ${rules.accepted} of ${rules.total} MODs / JMDs accepted.` : ''}
    </Text>
  ) : (view === 'concerns' || view === 'concerns_done') ? (
    <View style={[styles.rowGap, { marginBottom: 8 }]}>
      <Text style={[styles.small, { color: C.textMuted, flex: 1 }]}>
        Mods raise these privately from Mod Tools. Other mods never see them.
      </Text>
      <TouchableOpacity onPress={() => setView(view === 'concerns' ? 'concerns_done' : 'concerns')}>
        <Text style={{ color: accent, fontWeight: '700', fontSize: 12 }}>{view === 'concerns' ? 'Show done' : 'Show open'}</Text>
      </TouchableOpacity>
    </View>
  ) : null;

  const emptyText = {
    overview: 'No MODs or JMDs yet.',
    reports: 'No private feedback waiting.',
    review: 'No notes waiting for approval.',
    done: 'Nothing decided yet.',
    all: 'No feedback about this mod yet.',
    rules: 'No MODs or JMDs yet.',
    concerns: 'No open concerns.',
    concerns_done: 'No concerns marked done yet.',
  }[view];

  return (
    <View style={{ flex: 1 }}>
      <View style={[styles.tabs, { flexWrap: 'wrap' }]}>
        {tabs.map((tab) => {
          const on = (view === tab.key || (tab.key === 'concerns' && view === 'concerns_done')) && !(modFilter && view === 'all');
          return (
            <TouchableOpacity
              key={tab.key}
              onPress={() => { setModFilter(null); setView(tab.key); }}
              style={[styles.tab, { backgroundColor: on ? accent : C.surface, borderColor: on ? accent : C.border }]}
            >
              <Text style={[styles.tabText, { color: on ? '#FFF' : C.textMuted }]}>
                {tab.label}{tab.count > 0 ? ` (${tab.count})` : ''}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {modFilter && (
        <TouchableOpacity onPress={() => { setModFilter(null); setView('overview'); }} style={[styles.filter, { backgroundColor: `${accent}1A` }]}>
          <Text style={[styles.filterText, { color: accent }]}>Everything about {modFilter.name}</Text>
          <Ionicons name="close" size={16} color={accent} />
        </TouchableOpacity>
      )}

      <FlatList
        data={listData}
        keyExtractor={(x) => (view === 'overview' || view === 'rules' ? x.uid : String(x.id))}
        renderItem={listRender}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: bottomInset + 24 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={
          (view === 'overview' ? !overview : view === 'rules' ? !rules : loading)
            ? <ActivityIndicator style={{ marginTop: 32 }} color={accent} />
            : <Text style={[styles.empty, { color: C.textMuted }]}>{emptyText}</Text>
        }
        ListFooterComponent={view !== 'overview' && view !== 'rules' && next ? (
          <TouchableOpacity onPress={() => loadQueue(next)} disabled={loading} style={styles.more}>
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
  filter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginHorizontal: 16, marginBottom: 8, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 },
  filterText: { fontSize: 13, fontWeight: '700' },
  card: { borderWidth: 1, borderRadius: 14, padding: 12, marginBottom: 10, gap: 8 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  rowGap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  title: { flex: 1, fontSize: 15, fontWeight: '800' },
  statRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  stat: { fontSize: 12, fontWeight: '700' },
  pill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 },
  pillText: { fontSize: 11, fontWeight: '800', textTransform: 'capitalize' },
  small: { fontSize: 12, lineHeight: 17 },
  tag: { fontSize: 11, fontWeight: '700', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 7, overflow: 'hidden' },
  body: { fontSize: 14, lineHeight: 20 },
  stars: { fontSize: 16, letterSpacing: 2 },
  warnBox: { flexDirection: 'row', gap: 6, alignItems: 'flex-start', padding: 8, borderRadius: 8 },
  warnText: { flex: 1, fontSize: 12, lineHeight: 17 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, minHeight: 34, alignItems: 'center' },
  btn: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10 },
  btnText: { color: '#FFF', fontSize: 13, fontWeight: '800' },
  empty: { textAlign: 'center', marginTop: 32, fontSize: 14 },
  more: { alignItems: 'center', paddingVertical: 14 },
});
