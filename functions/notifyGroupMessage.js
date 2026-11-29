/**
 * notifyGroupMessage — HTTPS webhook handler for new group messages.
 *
 * Triggered by a Supabase Database Webhook configured in
 *   Dashboard -> Database -> Webhooks
 *   Table:  public.group_messages
 *   Event:  INSERT
 *   Method: POST
 *   URL:    <this CF's HTTPS URL>
 *   Header: x-webhook-secret = <SUPABASE_WEBHOOK_SECRET>
 *
 * Reads (mostly unchanged from the old RTDB-triggered version):
 *   - Firestore /groups/{groupId}.memberIds   group membership
 *   - /activeGroupChats/{groupId}/{userId}    presence-based push suppression
 *   - /users/{userId}/fcmToken                FCM device token
 *   - /users/{userId}/notificationSettings    per-user master toggle
 *   - Supabase group_meta_data                per-user muted flag + group_name
 *
 * Replaces the old RTDB onWrite trigger at
 *   /group_meta_data/{userId}/{groupId}/unreadCount
 *
 * Required secrets:
 *   firebase functions:secrets:set SUPABASE_WEBHOOK_SECRET
 *
 * Deployment:
 *   firebase deploy --only functions:notifyGroupMessage
 */

const admin = require('firebase-admin');
const functions = require('firebase-functions/v1');
const { getSupabaseAdmin } = require('./_supabaseAdmin');
const { langOf } = require('./_pushLang');

// Members' push languages, kept 10 minutes per warm instance (2026-11-29):
// a busy group re-sends to the same members every few seconds, and reading
// every member's users/{uid}/lang on every message doubled this function's
// time (0.55 s → 1.1 s). A language change reaches group pushes within
// 10 minutes. Capped so a long-lived instance can't grow without bound.
const LANG_CACHE_MS = 10 * 60 * 1000;
const LANG_CACHE_MAX = 5000;
const _langCache = new Map(); // uid → { lang, at }
const cachedLangOf = async (uid, now = Date.now()) => {
  const hit = _langCache.get(uid);
  if (hit && now - hit.at < LANG_CACHE_MS) return hit.lang;
  const lang = await langOf(uid);
  if (_langCache.size >= LANG_CACHE_MAX) _langCache.delete(_langCache.keys().next().value);
  _langCache.set(uid, { lang, at: now });
  return lang;
};
const { chatT, chatPreview } = require('./_pushTexts');

if (!admin.apps.length) {
  admin.initializeApp();
}

const ACTIVITY_WRITE_EVERY_MS = 60 * 60 * 1000;

function validateWebhookOrSend(req, res) {
  if (req.method !== 'POST') {
    res.status(405).send('Method Not Allowed');
    return null;
  }
  const expected = (process.env.SUPABASE_WEBHOOK_SECRET || '').trim();
  const got = (req.headers['x-webhook-secret'] || '').trim();
  if (!expected || got !== expected) {
    res.status(401).send('Unauthorized');
    return null;
  }
  const { type, record } = req.body || {};
  if (type !== 'INSERT' || !record) {
    res.status(200).send('Skipped: not an INSERT');
    return null;
  }
  return record;
}

// Preview text in the recipient's language (functions/_pushTexts.js).
const previewFor = (r, lang) => chatPreview(r, lang);

exports.notifyGroupMessage = functions
  .runWith({
    secrets: ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_WEBHOOK_SECRET'],
    memory: '256MB',
    timeoutSeconds: 60,
  })
  .https.onRequest(async (req, res) => {
    const record = validateWebhookOrSend(req, res);
    if (!record) return;

    const groupId = record.group_id;
    const senderId = record.sender_id;
    if (!groupId || !senderId) {
      res.status(200).send('Skipped: missing group/sender');
      return;
    }

    try {
      // Membership still lives in Firestore — no replication.
      const groupDoc = await admin.firestore().doc(`groups/${groupId}`).get();
      if (!groupDoc.exists) {
        res.status(200).send('Skipped: group not found');
        return;
      }
      const groupData = groupDoc.data() || {};
      // A message makes the group active again: cleanupGroups deletes groups
      // quiet for 15 days and the app counts down from lastActivityAt. At most
      // one write an hour per group.
      const now = Date.now();
      if (!(Number(groupData.lastActivityAt) > now - ACTIVITY_WRITE_EVERY_MS)) {
        await groupDoc.ref.update({ lastActivityAt: now })
          .catch((e) => console.warn(`lastActivityAt ${groupId}: ${e.message}`));
      }
      const memberIds = (groupData.memberIds || []).filter((id) => id && id !== senderId);
      if (memberIds.length === 0) {
        res.status(200).send('Skipped: no other members');
        return;
      }

      // Parallel: mute flags + group_name (Supabase) AND active-chat
      // presence (RTDB) for every member.
      const supabase = getSupabaseAdmin();
      const [metaResult, activeGroupSnap] = await Promise.all([
        supabase
          .from('group_meta_data')
          .select('user_id, muted, group_name')
          .eq('group_id', groupId)
          .in('user_id', memberIds),
        admin.database().ref(`/activeGroupChats/${groupId}`).once('value'),
      ]);

      const mutedSet = new Set();
      // No name anywhere → 'Group Chat' in each recipient's language below.
      let groupName = groupData.name || '';
      for (const r of metaResult?.data || []) {
        if (r.muted) mutedSet.add(r.user_id);
        if (r.group_name) groupName = r.group_name;
      }

      const activeMap = activeGroupSnap.val() || {};
      const activeSet = new Set(
        Object.keys(activeMap).filter((uid) => activeMap[uid] === true),
      );

      const wantTokenFor = memberIds.filter(
        (id) => !mutedSet.has(id) && !activeSet.has(id),
      );
      if (wantTokenFor.length === 0) {
        res.status(200).send('Skipped: all muted or active in chat');
        return;
      }

      // Parallel fcmToken + per-user notificationSettings + app language
      // reads. One bad record shouldn't kill the rest (langOf never throws).
      const userReads = await Promise.all(
        wantTokenFor.map((uid) =>
          Promise.all([
            admin.database().ref(`/users/${uid}/fcmToken`).once('value').catch(() => null),
            admin.database().ref(`/users/${uid}/notificationSettings`).once('value').catch(() => null),
            cachedLangOf(uid),
          ]).then(([tokenSnap, prefsSnap, lang]) => ({
            uid,
            token: tokenSnap?.val(),
            prefs: prefsSnap?.val() || {},
            lang,
          })),
        ),
      );

      // One multicast per language.
      const tokensByLang = new Map();
      const tokensToUid = new Map();
      for (const u of userReads) {
        if (u.prefs && u.prefs.groupChatNotifications === false) continue;
        if (!u.token || typeof u.token !== 'string') continue;
        if (!tokensByLang.has(u.lang)) tokensByLang.set(u.lang, []);
        tokensByLang.get(u.lang).push(u.token);
        tokensToUid.set(u.token, u.uid);
      }
      if (tokensByLang.size === 0) {
        res.status(200).send('Skipped: no fcm tokens');
        return;
      }

      // sendEachForMulticast handles per-token errors so one bad token
      // doesn't tank the rest of the fan-out.
      const sendForLang = async (lang, tokens) => {
        const senderName = record.sender_name || chatT(lang, 'someone');
        const messageBody = previewFor(record, lang);
        const result = await admin.messaging().sendEachForMulticast({
          tokens,
          notification: {
            title: groupName || chatT(lang, 'groupChat'),
            body: `${senderName}: ${messageBody}`,
          },
          data: {
            type: 'groupChat',
            groupId: String(groupId),
            senderId: String(senderId),
            messageId: String(record.id || ''),
            timestamp: record.created_at
              ? String(Date.parse(record.created_at))
              : String(Date.now()),
          },
          android: {
            priority: 'high',
            notification: { channelId: 'default', sound: 'default' },
          },
          apns: {
            payload: { aps: { sound: 'default', badge: 1 } },
          },
        });

        // Prune dead tokens — same behaviour the old function had per-token.
        if (result?.responses) {
          const cleanup = [];
          result.responses.forEach((resp, i) => {
            if (resp.success) return;
            const code = resp.error?.code;
            if (code === 'messaging/invalid-registration-token'
             || code === 'messaging/registration-token-not-registered') {
              const uid = tokensToUid.get(tokens[i]);
              if (uid) cleanup.push(admin.database().ref(`/users/${uid}/fcmToken`).remove().catch(() => {}));
            }
          });
          if (cleanup.length > 0) await Promise.all(cleanup);
        }
      };
      await Promise.all([...tokensByLang].map(([lang, tokens]) => sendForLang(lang, tokens)));

      res.status(200).send('OK');
    } catch (err) {
      console.error('[notifyGroupMessage] error:', err);
      res.status(500).send('Error');
    }
  });

// Tests only (not a deployed function).
exports._langCache = { cachedLangOf, _langCache, LANG_CACHE_MS };
