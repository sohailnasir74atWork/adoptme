/**
 * notifyNewPoll — Firestore onCreate on polls/{id} (2026-11-27).
 *
 * Only staff can create polls (firestore.rules /polls: create if isStaff()),
 * from Admin dashboard ▸ Polls. Each new active poll sends ONE push to every
 * device: "📊 New poll — vote now!" with the question as the body and the
 * poll picture when it has one.
 *
 * Audience: the FCM topic `value-updates` (English, older builds) plus
 * `value-updates-<lang>` per app language (_broadcastTopics.js, 2026-11-29). It is the app's only all-devices
 * channel (guests included, default ON, Settings ▸ Value Update Notifications
 * turns it off — see Code/Helper/valueUpdatesTopic.js), so players who muted
 * app updates are not pushed polls either.
 *
 * Tap: data.route 'Feed' (polls live at the top of the Feed tab). Builds that
 * do not know the route simply open the app.
 *
 * Sent at most once per poll (notifiedAt on the doc). Polls created as
 * inactive, or with no question, send nothing.
 *
 * Deploy: ./functions-deploy/deploy.sh notifyNewPoll
 */
const admin = require('firebase-admin');
const functions = require('firebase-functions/v1');
const { sendToAllLanguages } = require('./_broadcastTopics');

if (!admin.apps.length) admin.initializeApp();

const TOPIC = 'value-updates';
const MAX_BODY = 160;
// The title in each app language (_broadcastTopics.js); the question itself is
// sent as written. MM2's 'es-ES' uses 'es'.
const POLL_TITLE = {
  en: '📊 New poll — vote now!',
  ar: '📊 استطلاع جديد — صوّت الآن!',
  de: '📊 Neue Umfrage – jetzt abstimmen!',
  es: '📊 Nueva encuesta: ¡vota ya!',
  fr: '📊 Nouveau sondage — vote maintenant !',
  ko: '📊 새 투표 — 지금 투표하세요!',
  ru: '📊 Новый опрос — голосуй!',
};
const pollTitle = (lang) => POLL_TITLE[lang] || POLL_TITLE[String(lang).split('-')[0]];

const clip = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** The FCM message for a poll, or null when nothing should be sent. */
const buildPollMessage = (id, poll) => {
  if (!poll || poll.active === false) return null;
  const question = clip(poll.question, MAX_BODY);
  if (!question) return null;
  const image = typeof poll.imageUrl === 'string' && /^https:\/\//.test(poll.imageUrl) ? poll.imageUrl : null;
  return {
    topic: TOPIC,
    notification: { title: '📊 New poll — vote now!', body: question, ...(image ? { imageUrl: image } : {}) },
    data: { type: 'poll', pollId: id, route: 'Feed', timestamp: Date.now().toString() },
    android: { priority: 'high', notification: { channelId: 'default', sound: 'default', ...(image ? { imageUrl: image } : {}) } },
    apns: {
      payload: { aps: { sound: 'default', 'mutable-content': 1 } },
      ...(image ? { fcmOptions: { imageUrl: image } } : {}),
    },
  };
};

exports.notifyNewPoll = functions.firestore
  .document('polls/{id}')
  .onCreate(async (snap, context) => {
    const { id } = context.params;
    const msg = buildPollMessage(id, snap.data());
    if (!msg) return null;

    // Claim the send first so a retried event cannot push twice.
    const claimed = await admin.firestore().runTransaction(async (tx) => {
      const cur = await tx.get(snap.ref);
      if (!cur.exists || cur.get('notifiedAt')) return false;
      tx.update(snap.ref, { notifiedAt: admin.firestore.FieldValue.serverTimestamp() });
      return true;
    });
    if (!claimed) return null;

    try {
      // English to value-updates + each app language's topic.
      const res = await sendToAllLanguages(admin.messaging(), msg, { titleFor: pollTitle });
      console.log('poll push sent', id, `${res.sent} topics`, res.failed.join('; '));
    } catch (e) {
      console.error('poll push failed', id, e.message);
    }
    return null;
  });

exports._test = { buildPollMessage, clip };
