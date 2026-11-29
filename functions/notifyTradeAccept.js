/**
 * RECOVERED 2026-09-02 from the deployed Cloud Functions source archive:
 *   gs://gcf-sources-541413670501-us-central1/  (or gcf-v2-sources-… for v2)
 *
 * This function was running in production but had no source anywhere in this
 * repo — the historical deploy flow was one folder per function, with the
 * module renamed to index.js, so nothing here tracked it. Recovered verbatim
 * from the live archive so the repo is the complete source of truth again and
 * a full-codebase deploy can no longer silently delete it.
 *
 * Renamed from index.js to notifyTradeAccept.js to match this folder's convention.
 * Contents otherwise unmodified.
 */

/**
 * Cloud Function: Send push notifications for trade accepts and pings
 * 
 * Triggers when a new notification doc is created in Firestore 'notifications' collection.
 * Reads the recipient's FCM token and sends a push notification.
 * 
 * Supports types: trade_accepted, trade_ping
 * 
 * Deployment:
 * firebase deploy --only functions:notifyTradeAccept
 */

const admin = require('firebase-admin');
const functions = require('firebase-functions/v1');
const { langOf } = require('./_pushLang');
const { tradeTitle, tradeBody } = require('./_pushTexts');

// Initialize admin if not already initialized
if (!admin.apps.length) {
  admin.initializeApp();
}

exports.notifyTradeAccept = functions
  .runWith({ memory: '128MB', timeoutSeconds: 10 })
  .firestore
  .document('notifications/{notifId}')
  .onCreate(async (snap, context) => {
    const data = snap.data();
    if (!data) return null;

    const { toUid, type, message, fromName } = data;

    // Only handle trade-related notifications
    if (!['trade_accepted', 'trade_ping', 'trade_closed'].includes(type)) {
      return null;
    }

    console.log(`🔔 Trade notification: type=${type}, to=${toUid}, from=${fromName}`);

    // ✅ 2 targeted reads in parallel — no excess data pulled
    let fcmToken = null;
    let isMuted = false;
    let lang = 'en';
    try {
      const [tokenSnap, muteSnap, userLang] = await Promise.all([
        admin.database().ref(`users/${toUid}/fcmToken`).once('value'),
        admin.database().ref(`users/${toUid}/muteTradeNotifs`).once('value'),
        langOf(toUid), // 'en' when none saved; never throws
      ]);
      fcmToken = tokenSnap.val() || null;
      isMuted = muteSnap.val() === true;
      lang = userLang;
    } catch (e) {
      console.error('Error fetching user data:', e);
      return null;
    }

    if (!fcmToken) {
      console.log(`⚠️ No FCM token for user: ${toUid}`);
      return null;
    }

    if (isMuted) {
      console.log(`🔇 User ${toUid} has muted trade notifications, skipping push`);
      return null;
    }

    // Build notification content in the recipient's language
    // (functions/_pushTexts.js). The app writes `message` in English; it is
    // kept for English, and rebuilt for other languages only when it is the
    // app's exact ping wording.
    const title = tradeTitle(lang, type);
    const body = tradeBody(lang, { type, message, fromName });

    const payload = {
      notification: { title, body },
      data: {
        type: type,
        fromUid: data.fromUid || '',
        tradeId: data.tradeId || '',
        timestamp: Date.now().toString(),
      },
      token: fcmToken,
      android: {
        priority: 'high',
        notification: { channelId: 'default', sound: 'default' },
      },
      apns: {
        payload: { aps: { sound: 'default', badge: 1 } },
      },
    };

    try {
      await admin.messaging().send(payload);
      console.log(`✅ Push sent to ${toUid} for ${type}`);
    } catch (error) {
      console.error('❌ Failed to send push:', error);
      // Clean up invalid token
      if (error.code === 'messaging/invalid-registration-token' ||
        error.code === 'messaging/registration-token-not-registered') {
        await admin.database().ref(`users/${toUid}/fcmToken`).remove();
      }
    }

    return null;
  });
