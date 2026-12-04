// Group-list metadata backend — Supabase mirror of RTDB /group_meta_data.
//
// Sister of chatMetaBackend.js — same shape, different table. Writes
// (group create / accept invite / mute toggle / sendGroupMessage's
// per-member fan-out) stay on RTDB so notifyGroupMessage and the
// /activeGroupChats presence flow keep working unchanged. The
// mirrorGroupMetaToSupabase Cloud Function tails those RTDB writes and
// upserts the row here.
//
// The flat row shape exposed to the UI mirrors what ChatNavigator's
// `parseGroupData` already consumes:
//   { groupId, groupName, groupAvatar, lastMessage, lastMessageTimestamp,
//     unreadCount, memberCount, createdBy, muted,
//     lastMessageSenderId, lastMessageSenderName }

import { supabase } from './client';
import { openResilientChannel } from './resilientChannel';

export function fromGroupMetaRow(row) {
  if (!row) return null;
  return {
    groupId: row.group_id,
    groupName: row.group_name ?? null,
    groupAvatar: row.group_avatar ?? null,
    lastMessage: row.last_message ?? null,
    lastMessageTimestamp: row.last_message_timestamp_ms ?? 0,
    lastMessageSenderId: row.last_message_sender_id ?? null,
    lastMessageSenderName: row.last_message_sender_name ?? null,
    memberCount: row.member_count ?? 0,
    createdBy: row.created_by ?? null,
    unreadCount: row.unread_count ?? 0,
    muted: !!row.muted,
    joinedAt: row.joined_at_ms ?? null,
    lastReadAt: row.last_read_at_ms ?? null,
  };
}

// Toggle the muted flag directly in Supabase — sister of setChatMuted in
// chatMetaBackend.js. Supabase group_meta_data.muted is what
// notifyGroupMessage (CF) checks before pushing, so this write is the
// authoritative one; the caller also writes the RTDB leaf for legacy
// readers instead of relying on the RTDB→Supabase mirror CF round-trip.
export async function setGroupMuted(userId, groupId, muted) {
  if (!userId || !groupId) return;
  await supabase
    .from('group_meta_data')
    .update({ muted: !!muted, updated_at: new Date().toISOString() })
    .eq('user_id', userId)
    .eq('group_id', groupId);
  // Errors intentionally swallowed — RTDB + mirror CF is the fallback.
}

// Reset group unread count directly in Supabase — mirrors resetUnreadCount()
// in chatMetaBackend.js. Called when user opens a group so the badge clears
// instantly without waiting for the mirror CF.
export async function resetGroupUnreadCount(userId, groupId) {
  if (!userId || !groupId) return;
  await supabase
    .from('group_meta_data')
    .update({ unread_count: 0, updated_at: new Date().toISOString() })
    .eq('user_id', userId)
    .eq('group_id', groupId)
    .gt('unread_count', 0); // 2026-09: skip no-op updates (see chatMetaBackend)
  // Errors intentionally swallowed — RTDB + mirror CF is the fallback.
}

// Paginated via .range() because Supabase enforces a server-side
// max_rows cap (default 1000) that .limit(N) doesn't override. Same
// silent-truncation class as loadChatMeta — see that fn for context.
const GROUP_META_PAGE = 1000;

// Only the columns fromGroupMetaRow reads — sister of CHAT_META_COLS in
// chatMetaBackend.js (this table missed that egress-narrowing pass).
const GROUP_META_COLS =
  'group_id, group_name, group_avatar, last_message, ' +
  'last_message_timestamp_ms, last_message_sender_id, ' +
  'last_message_sender_name, member_count, created_by, unread_count, ' +
  'muted, joined_at_ms, last_read_at_ms';

export async function loadGroupMeta(userId) {
  if (!userId) return [];
  const out = [];
  let from = 0;
  while (true) {
    const { data, error } = await supabase
      .from('group_meta_data')
      .select(GROUP_META_COLS)
      .eq('user_id', userId)
      .order('last_message_timestamp_ms', { ascending: false, nullsFirst: false })
      .range(from, from + GROUP_META_PAGE - 1);
    if (error) {
      console.warn('[groupMetaBackend] loadGroupMeta error:', error.message);
      break;
    }
    if (!data || data.length === 0) break;
    for (const row of data) out.push(fromGroupMetaRow(row));
    if (data.length < GROUP_META_PAGE) break;
    from += GROUP_META_PAGE;
  }
  return out;
}

// Drop-in replacement for the group_meta_data onChildAdded/Changed/Removed
// listener in ChatNavigator. Same contract as subscribeToChatMeta:
//   * onUpsert fires once per existing row (initial load) then per
//     INSERT/UPDATE.
//   * onRemove fires per DELETE (when a user leaves a group, or
//     cleanupGroups removes the row).
//   * onReady fires once, when the initial load lands. It used to also wait
//     for the first SUBSCRIBED, so whenever realtime could not join (outage,
//     rejected join) the groups list sat on its skeleton forever although the
//     rows were already loaded (2026-10-14 reports). A SUBSCRIBED that lands
//     after the load gap-fills (see .subscribe below), so nothing is lost.
export function subscribeToGroupMeta(userId, { onUpsert, onRemove, onReady, onStatus } = {}) {
  if (!userId) return () => {};

  let cancelled = false;
  let initialDone = false;
  let readyFired = false;
  let prevStatus = null;   // last channel status (reconnect detection)
  let maxKnownTs = 0;      // newest last_message_timestamp_ms delivered
  let gapFillInFlight = false;

  const tryReady = () => {
    if (initialDone && !readyFired && !cancelled) {
      readyFired = true;
      onReady?.();
    }
  };

  const deliver = (row) => {
    if (!row || cancelled) return;
    if (row.lastMessageTimestamp > maxKnownTs) maxKnownTs = row.lastMessageTimestamp;
    onUpsert?.(row);
  };

  // Reconnect gap-fill, same as subscribeToChatMeta: realtime doesn't replay
  // what fired while the socket was down (client.js drops it after 20 s in
  // background), so group last-message / unread changes from that window
  // stayed missing until an app restart. Fetch only rows newer than the
  // newest seen — usually 0–few.
  const runGapFill = () => {
    if (cancelled || gapFillInFlight) return;
    gapFillInFlight = true;
    supabase
      .from('group_meta_data')
      .select(GROUP_META_COLS)
      .eq('user_id', userId)
      .gt('last_message_timestamp_ms', maxKnownTs || 0)
      .order('last_message_timestamp_ms', { ascending: false, nullsFirst: false })
      .limit(GROUP_META_PAGE)
      .then(({ data, error }) => {
        if (error) throw error;
        if (!cancelled) (data || []).forEach((r) => deliver(fromGroupMetaRow(r)));
      })
      .catch((e) => console.warn('[groupMetaBackend] gap-fill failed:', e?.message))
      .finally(() => { gapFillInFlight = false; });
  };

  // Per-call random suffix on the topic — supabase-js returns the
  // existing channel for a duplicate topic, which makes a second
  // subscriber land on an already-`subscribe()`d channel and any
  // `.on('postgres_changes', …)` chained onto it throws.
  // Self-healing (resilientChannel.js): rejoins by itself when Realtime drops
  // the subscription; the CLOSED → SUBSCRIBED it reports gap-fills below.
  const close = openResilientChannel({
    topic: () => `group-meta:${userId}:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    label: 'groupMetaBackend',
    bind: (ch) => ch
    // ONE binding for all events (2026-09) — see chatMetaBackend for why.
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'group_meta_data',
        filter: `user_id=eq.${userId}`,
      },
      (payload) => {
        if (cancelled) return;
        try {
          if (payload?.eventType === 'DELETE') {
            const groupId = payload.old?.group_id;
            if (groupId) onRemove?.(groupId);
          } else if (payload?.new) {
            deliver(fromGroupMetaRow(payload.new));
          }
        } catch (e) {
          console.warn('[groupMetaBackend] realtime handler failed:', e?.message);
        }
      },
    ),
    onStatus: (status, err) => {
      onStatus?.(status, err);
      if (status === 'SUBSCRIBED') {
        // SUBSCRIBED after a non-SUBSCRIBED status = reconnect. A first
        // subscribe that lands after the initial load (slow join — seen take
        // 5 min on a bad connection) also gap-fills: changes in between were
        // in neither the load nor the stream.
        if (prevStatus ? prevStatus !== 'SUBSCRIBED' : initialDone) runGapFill();
      }
      prevStatus = status;
    },
  });

  loadGroupMeta(userId)
    .then((rows) => {
      if (cancelled) return;
      rows.forEach(deliver);
      initialDone = true;
      tryReady();
    })
    .catch((e) => {
      console.warn('[groupMetaBackend] initial load failed:', e?.message);
      initialDone = true;
      tryReady();
    });

  return () => {
    cancelled = true;
    close();
  };
}

// -----------------------------------------------------------------
// Shared (ref-counted) group-meta subscription. Sister of
// subscribeToChatMetaShared — see that fn for rationale. Collapses the
// duplicate group_meta_data channels into one underlying subscription and
// replays cached rows / status to late-joining consumers.
// -----------------------------------------------------------------
const _groupMetaShared = new Map(); // userId -> entry

export function subscribeToGroupMetaShared(userId, handlers = {}) {
  if (!userId) return () => {};

  let entry = _groupMetaShared.get(userId);
  if (!entry) {
    entry = {
      listeners: new Set(),
      rows: new Map(),     // groupId -> row
      ready: false,
      lastStatus: null,
      unsubscribe: null,
    };
    _groupMetaShared.set(userId, entry);

    entry.unsubscribe = subscribeToGroupMeta(userId, {
      onUpsert: (row) => {
        if (row?.groupId) entry.rows.set(row.groupId, row);
        entry.listeners.forEach((l) => l.onUpsert?.(row));
      },
      onRemove: (groupId) => {
        entry.rows.delete(groupId);
        entry.listeners.forEach((l) => l.onRemove?.(groupId));
      },
      onReady: () => {
        entry.ready = true;
        entry.listeners.forEach((l) => l.onReady?.());
      },
      onStatus: (status, err) => {
        entry.lastStatus = status;
        entry.listeners.forEach((l) => l.onStatus?.(status, err));
      },
    });
  }

  entry.listeners.add(handlers);

  if (entry.rows.size > 0) {
    entry.rows.forEach((row) => handlers.onUpsert?.(row));
  }
  if (entry.lastStatus) handlers.onStatus?.(entry.lastStatus);
  if (entry.ready) handlers.onReady?.();

  return () => {
    entry.listeners.delete(handlers);
    if (entry.listeners.size === 0) {
      try { entry.unsubscribe?.(); } catch {}
      _groupMetaShared.delete(userId);
    }
  };
}
