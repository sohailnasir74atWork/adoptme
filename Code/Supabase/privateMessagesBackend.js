// Private (1-on-1) message body backend — Supabase-native.
//
// Replaces the RTDB /private_messages/{chatId}/messages/{key} subtree
// with a flat Postgres table. Same shape as public chat: idempotent
// sends via client_msg_id, soft-delete with audit trail, realtime
// INSERT/UPDATE/DELETE stream filtered by chat_id.
//
// Schema: supabase/005_private_messages.sql
// Meta RPC: supabase/009_send_private_chat_meta.sql
//
// Notification CF: this module does NOT send pushes. A Supabase
// Database Webhook on INSERT of public.private_messages POSTs to the
// HTTPS notifyNewMessage Cloud Function. See functions/notifyNewMessage.js.
//
// API surface mirrors what PrivateChat.jsx already consumes (id +
// senderId + text + imageUrl + imageUrls + fruits + replyTo + timestamp),
// so the screen swap is a transport change, not a render rewrite.

import { supabase } from './client';
import { openResilientChannel } from './resilientChannel';
import { uuidv4 } from './uuid';
import { uniqueTopic } from './chatBackend';
import { isTradeOffer } from '../CounterOffer/counterOffer';

const PAGE_SIZE_DEFAULT = 15;

// Egress: only the columns fromPrivateMessageRow maps. Skips updated_at /
// deleted_at / deleted_by on every paginated history fetch.
const PRIVATE_MSG_COLS_BASE =
  'id,client_msg_id,chat_id,sender_id,recipient_id,text,image_url,image_urls,' +
  'fruits,reply_to,os,deleted,report_count,created_at';

// `tpl` is dropped from the projection if the migration hasn't been applied, so
// an app build that ships ahead of the database still renders history instead
// of showing every thread as empty (selectPrivateMessages handles the retry).
const privateMsgCols = () =>
  tplColumnSupported ? `${PRIVATE_MSG_COLS_BASE},tpl` : PRIVATE_MSG_COLS_BASE;

// Canonical chat id used by both RTDB and the Supabase chat_id column.
// Sort the two UIDs alphabetically and join with an underscore.
export function chatIdForPair(uidA, uidB) {
  return [uidA, uidB].sort().join('_');
}

export function newClientMsgId() {
  return uuidv4();
}

// =====================================================================
// Row mapper
// =====================================================================
// DB columns → camelCase shape PrivateChat.jsx + PrivateMessageList render.
// Field names match the existing RTDB shape so there is no UI rewrite.
export function fromPrivateMessageRow(row) {
  if (!row) return null;
  const ts = row.created_at ? new Date(row.created_at).getTime() : Date.now();
  return {
    id: row.id,                                  // uuid — React key + cursor
    clientMsgId: row.client_msg_id ?? null,
    // Only present on rows the RPCs return (PRIVATE_MSG_COLS omits it on
    // the hot path). The admin viewer uses it to dedupe a backfilled
    // message against its original RTDB copy.
    rtdbKey: row.rtdb_key ?? null,
    chatId: row.chat_id,
    senderId: row.sender_id,
    recipientId: row.recipient_id,
    text: row.text ?? null,
    // Vetted-template id (ChatScreen/safeTemplates.js). Present on every
    // message sent from the quick-message drawer and on everything sent in a
    // safe chat. Lets the reader render the phrase in their OWN language while
    // `text` keeps the canonical English for old builds, push previews and
    // moderator review.
    tpl: row.tpl ?? null,
    imageUrl: row.image_url ?? null,
    imageUrls: Array.isArray(row.image_urls) ? row.image_urls : (row.image_urls ?? null),
    fruits: Array.isArray(row.fruits) ? row.fruits : [],
    // A counter offer stores an OBJECT in `fruits` (CounterOffer/counterOffer.js).
    // Older builds see `fruits: []` and render only the text fallback.
    tradeOffer: isTradeOffer(row.fruits) ? row.fruits : null,
    replyTo: row.reply_to ?? null,
    OS: row.os ?? null,
    deleted: !!row.deleted,
    reportCount: row.report_count ?? 0,
    timestamp: ts,                               // ms epoch — UI sort key
    serverTime: ts,                              // mirrors RTDB serverTime
    // Raw Postgres timestamp (microsecond precision). Pagination cursors use
    // this instead of `timestamp`, which is truncated to ms and would make a
    // `lt`/`gt` cursor skip or repeat rows that share a millisecond.
    createdAt: row.created_at ?? null,
  };
}

// Set false the first time Postgres tells us the column doesn't exist, so a
// database whose migration hasn't been applied yet keeps sending messages
// instead of failing every insert. Resets on app restart.
let originColumnSupported = true;
let tplColumnSupported = true;

function toInsertPayload({
  chatId, clientMsgId, senderId, recipientId,
  text, imageUrl, imageUrls, fruits, replyTo, OS, origin, tpl,
}) {
  return {
    chat_id: chatId,
    client_msg_id: clientMsgId ?? null,
    sender_id: senderId,
    recipient_id: recipientId,
    text: text ?? null,
    image_url: imageUrl ?? null,
    image_urls: imageUrls ?? null,
    fruits: fruits ?? [],
    reply_to: replyTo ?? null,
    os: OS ?? null,
    // Which door this message came through: 'trade' (Trades screen) or
    // 'general' (everywhere else). Lets the server enforce the recipient's
    // chat-availability switches instead of trusting the sending client —
    // old app versions don't know the switches exist. Null from those old
    // clients, which the server treats as 'general'. Omitted entirely when the
    // column isn't there, so the insert stays valid either way.
    ...(originColumnSupported ? { origin: origin ?? null } : {}),
    // Vetted-template id, or null for a free-typed message. In a safe chat
    // (either participant under 13) the server REQUIRES this and checks the
    // text against the canonical copy — see supabase/028_safe_chat_minors.sql.
    ...(tplColumnSupported ? { tpl: tpl ?? null } : {}),
  };
}

// PostgREST reports an unknown column as 42703 (or PGRST204 on newer builds).
const isUnknownColumn = (error, column) =>
  !!error && (error.code === '42703' || error.code === 'PGRST204') &&
  String(error.message || '').includes(column);

// =====================================================================
// Reads
// =====================================================================

// Runs a built query, and on "no such column: tpl" retries once without it.
// `build(cols)` must return a fresh PostgREST query each call — they are
// single-use.
async function selectPrivateMessages(build, label) {
  let { data, error } = await build(privateMsgCols());
  if (isUnknownColumn(error, 'tpl')) {
    tplColumnSupported = false;
    ({ data, error } = await build(privateMsgCols()));
  }
  if (error) {
    console.warn(`[privateMessagesBackend] ${label} error:`, error.message);
    return [];
  }
  return (data || []).map(fromPrivateMessageRow);
}

// Initial / paginated load. `before` is a cursor: { createdAt: ISO, id }
// returned by the previous page's last row. Newest-first within a chat.
export async function loadPrivateMessages(chatId, { limit = PAGE_SIZE_DEFAULT, before = null } = {}) {
  if (!chatId) return [];
  return selectPrivateMessages((cols) => {
    let q = supabase
      .from('private_messages')
      .select(cols)
      .eq('chat_id', chatId)
      .eq('deleted', false)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit);

    if (before?.createdAt) {
      // Composite cursor — Postgres evaluates this as a row comparison;
      // the (chat_id, created_at desc, id desc) index serves it.
      q = q.or(
        `created_at.lt.${before.createdAt},and(created_at.eq.${before.createdAt},id.lt.${before.id})`,
      );
    }
    return q;
  }, 'loadPrivateMessages');
}

// Forward pagination: messages strictly newer than `since`. Used for
// gap-fill on reconnect so events missed while the WebSocket was dead
// are backfilled. Returns newest-first to match render order.
export async function loadPrivateMessagesSince(chatId, since = null, { limit = 200 } = {}) {
  if (!chatId) return [];
  return selectPrivateMessages((cols) => {
    let q = supabase
      .from('private_messages')
      .select(cols)
      .eq('chat_id', chatId)
      .eq('deleted', false)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit);

    if (since?.createdAt) {
      q = q.or(
        `created_at.gt.${since.createdAt},and(created_at.eq.${since.createdAt},id.gt.${since.id})`,
      );
    }
    return q;
  }, 'loadPrivateMessagesSince');
}

// =====================================================================
// Realtime
// =====================================================================

// Subscribe to INSERT / UPDATE / DELETE on a single chat.
//
// onInsert(msg) fires for new messages (own + partner's).
// onUpdate(msg) fires for soft-delete + any edit. UI usually treats
//   msg.deleted === true as a removal.
// onDelete(id) fires for hard delete (rare, mod path).
//
// Returns an unsubscribe function.
export function subscribeToPrivateMessages(chatId, { onInsert, onUpdate, onDelete, onStatus } = {}) {
  if (!chatId) return () => {};

  // Unique topic: reopening a chat right after leaving it used to get the
  // still-closing channel back, and never received a live message.
  // Rejoins by itself when Realtime drops the subscription (resilientChannel.js).
  return openResilientChannel({ topic: () => uniqueTopic(`pvt-messages:${chatId}`), label: 'privateMessages', onStatus, bind: (ch) => ch
    // ONE binding for all events (2026-09): each `.on('postgres_changes')` is a
    // separate server-side subscription evaluated per change — same deliveries,
    // a third of the DB work. Callbacks unchanged, dispatched on eventType.
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'private_messages', filter: `chat_id=eq.${chatId}` },
      (payload) => {
        try {
          const type = payload?.eventType;
          if (type === 'INSERT') onInsert?.(fromPrivateMessageRow(payload.new));
          else if (type === 'UPDATE') onUpdate?.(fromPrivateMessageRow(payload.new));
          else if (type === 'DELETE') {
            const id = payload.old?.id;
            if (id) onDelete?.(id);
          }
        } catch (e) {
          console.warn('[privateMessagesBackend] realtime handler failed:', e?.message);
        }
      },
    ) });
}

// =====================================================================
// Writes
// =====================================================================

// Send a message. Idempotent across retries via UNIQUE(chat_id,
// client_msg_id). Returns the row in the UI shape so callers can
// optimistic-update + reconcile on resolve.
export async function sendPrivateMessage({
  chatId, senderId, recipientId,
  text = null, imageUrl = null, imageUrls = null,
  fruits = [], replyTo = null,
  OS = null, clientMsgId = null, origin = null, tpl = null,
}) {
  if (!chatId || !senderId || !recipientId) {
    throw new Error('sendPrivateMessage: chatId + senderId + recipientId required');
  }

  const buildPayload = () => toInsertPayload({
    chatId,
    clientMsgId: clientMsgId ?? newClientMsgId(),
    senderId,
    recipientId,
    text,
    imageUrl,
    imageUrls,
    fruits,
    replyTo,
    OS,
    origin,
    tpl,
  });

  let payload = buildPayload();
  let { data, error } = await supabase
    .from('private_messages')
    .insert(payload)
    .select()
    .single();

  // Schema hasn't caught up: drop the unknown column and send again rather than
  // losing the message. One wasted round-trip, once per column per app session.
  if (isUnknownColumn(error, 'origin') || isUnknownColumn(error, 'tpl')) {
    if (isUnknownColumn(error, 'origin')) originColumnSupported = false;
    if (isUnknownColumn(error, 'tpl')) tplColumnSupported = false;
    payload = buildPayload();
    ({ data, error } = await supabase
      .from('private_messages')
      .insert(payload)
      .select()
      .single());
  }

  if (error) {
    // Idempotency: a previous retry already landed → fetch + return it
    // so the caller can swap their optimistic placeholder cleanly.
    if (error.code === '23505' && payload.client_msg_id) {
      const { data: existing, error: selectErr } = await supabase
        .from('private_messages')
        .select('*')
        .eq('chat_id', chatId)
        .eq('client_msg_id', payload.client_msg_id)
        .maybeSingle();
      if (selectErr) throw selectErr;
      if (existing) return fromPrivateMessageRow(existing);
    }
    throw error;
  }
  return fromPrivateMessageRow(data);
}

// Atomic two-sided chat-meta upsert via SECURITY DEFINER RPC.
// Replaces the multi-path RTDB update PrivateChat.jsx does today
// (sender row + receiver row + unread_count increment). RPC determines
// the caller's UID from the JWT, computes the canonical pair_id, and
// preserves muted on existing rows.
export async function sendPrivateChatMeta({
  partnerUid, lastMessage, timestampMs,
  senderName = null, senderAvatar = null,
  receiverName = null, receiverAvatar = null,
}) {
  if (!partnerUid) throw new Error('sendPrivateChatMeta: partnerUid required');

  const { error } = await supabase.rpc('send_private_chat_meta', {
    p_partner_uid:     partnerUid,
    p_last_message:    lastMessage ?? '',
    p_timestamp_ms:    timestampMs ?? Date.now(),
    p_sender_name:     senderName,
    p_sender_avatar:   senderAvatar,
    p_receiver_name:   receiverName,
    p_receiver_avatar: receiverAvatar,
  });
  if (error) throw error;
}

// Counter offer status change (CounterOffer/counterOffer.js): one UPDATE of
// the offer message's `fruits` object. Either participant may update a row
// ("private_messages update by participant", 005), so the receiver can write
// the sender's message. Compare-and-set on the previous status: when both
// sides tap at once only the first write lands; false means "someone got
// there first" and the realtime UPDATE brings the real state.
// Note: trg_aa_chat_ban (045) fires on UPDATE OF fruits, so a chat-banned user
// cannot change an offer either.
export async function updatePrivateMessageOffer(messageId, nextOffer, expectedStatus = null) {
  if (!messageId || !isTradeOffer(nextOffer)) throw new Error('updatePrivateMessageOffer: messageId + offer required');
  let q = supabase
    .from('private_messages')
    .update({ fruits: nextOffer })
    .eq('id', messageId)
    .eq('deleted', false);
  if (expectedStatus) q = q.eq('fruits->>status', expectedStatus);
  const { data, error } = await q.select('id');
  if (error) throw error;
  return Array.isArray(data) && data.length > 0;
}

// Soft-delete a single message. UI filters deleted rows out via
// loadPrivateMessages and subscribeToPrivateMessages.onUpdate.
export async function softDeletePrivateMessage(messageId, deletedBy = null) {
  if (!messageId) return;
  const { error } = await supabase
    .from('private_messages')
    .update({
      deleted: true,
      deleted_at: new Date().toISOString(),
      deleted_by: deletedBy,
    })
    .eq('id', messageId);
  if (error) throw error;
}

// Report a private message. Increments report_count; when the count
// crosses REPORT_THRESHOLD the message is soft-deleted and the caller
// escalates the ban. Returns { action } so callers can branch UI.
const REPORT_THRESHOLD = 10;
export async function reportPrivateMessage(messageId, reporterId = null) {
  if (!messageId) throw new Error('reportPrivateMessage: messageId required');

  const { data: existing, error: selectErr } = await supabase
    .from('private_messages')
    .select('report_count')
    .eq('id', messageId)
    .maybeSingle();
  if (selectErr) throw selectErr;
  if (!existing) throw new Error('Message not found');

  const nextCount = (existing.report_count ?? 0) + 1;

  if (nextCount >= REPORT_THRESHOLD) {
    const { error } = await supabase
      .from('private_messages')
      .update({
        report_count: nextCount,
        deleted: true,
        deleted_at: new Date().toISOString(),
        deleted_by: reporterId,
      })
      .eq('id', messageId);
    if (error) throw error;
    return { action: 'deleted' };
  }

  const { error } = await supabase
    .from('private_messages')
    .update({ report_count: nextCount })
    .eq('id', messageId);
  if (error) throw error;
  return { action: 'reported' };
}

// Soft-delete every non-deleted message in a chat. PostgREST doesn't
// expose UPDATE..ORDER BY..LIMIT so this is two round-trips.
export async function softDeleteAllInChat(chatId, deletedBy = null) {
  if (!chatId) return { count: 0 };
  const { data, error: selectErr } = await supabase
    .from('private_messages')
    .select('id')
    .eq('chat_id', chatId)
    .eq('deleted', false);
  if (selectErr) throw selectErr;
  if (!data?.length) return { count: 0 };

  const ids = data.map((r) => r.id);
  const { error: updateErr } = await supabase
    .from('private_messages')
    .update({
      deleted: true,
      deleted_at: new Date().toISOString(),
      deleted_by: deletedBy,
    })
    .in('id', ids);
  if (updateErr) throw updateErr;
  return { count: ids.length };
}

// =====================================================================
// Admin / moderation reads
// =====================================================================
// SECURITY DEFINER RPCs from 024_admin_private_messages.sql. The table's
// own RLS is participant-only, so an admin querying private_messages
// directly gets 0 rows back — these are the only cross-user path.
// A non-admin calling them gets a 42501 from Postgres.

// Full-conversation read for the AdminDashboard chat viewer. Newest-first,
// same composite cursor as loadPrivateMessages. Unlike the participant
// read this does NOT filter deleted=false — soft-deleted messages are
// exactly what a moderator needs to see, and carry `deleted: true` so the
// UI can tag them.
export async function adminLoadPrivateMessages(chatId, { limit = 200, before = null } = {}) {
  if (!chatId) return [];
  const { data, error } = await supabase.rpc('admin_list_private_messages', {
    p_chat_id: chatId,
    p_cursor_created: before?.createdAt ?? null,
    p_cursor_id: before?.id ?? null,
    p_limit: limit,
  });
  if (error) throw error;
  return (data || []).map(fromPrivateMessageRow);
}

// Hard-deletes every message row in a conversation. Pairs with
// adminDeleteChatPair (chatMetaBackend), which clears the inbox rows.
// Returns the number of rows removed.
export async function adminDeletePrivateChat(chatId) {
  if (!chatId) throw new Error('adminDeletePrivateChat: chatId required');
  const { data, error } = await supabase.rpc('admin_delete_private_chat', {
    p_chat_id: chatId,
  });
  if (error) throw error;
  return typeof data === 'number' ? data : 0;
}
