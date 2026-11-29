/**
 * onCommunityWallpaperReviewed — Firestore trigger on community_wallpapers/{id}
 * (2026-11-27). When staff move a submission out of "pending":
 *   approved → push "Your wallpaper is live" + STAR_REWARD stars
 *              (users/{uid}/dailyStars/starBalance and totalStarsEarned)
 *   rejected → push with the reason
 * Each submission is rewarded at most once (rewardedAt on the doc).
 *
 * Deploy: ./functions-deploy/deploy.sh onCommunityWallpaperReviewed
 */
const admin = require('firebase-admin');
const functions = require('firebase-functions/v1');
const { langOf } = require('./_pushLang');
const { wallpaperMessage } = require('./_pushTexts');

if (!admin.apps.length) admin.initializeApp();

const STAR_REWARD = 10;
// Rejection reasons and all wording: functions/_pushTexts.js (WALLPAPER).

// `after` = the reviewed doc; the text is built in the owner's language.
const sendPush = async (uid, after, data) => {
  const [tokenSnap, lang] = await Promise.all([
    admin.database().ref(`/users/${uid}/fcmToken`).once('value'),
    langOf(uid), // 'en' when none saved; never throws
  ]);
  const token = tokenSnap.val();
  if (!token) return;
  const { title, body } = wallpaperMessage(lang, after, STAR_REWARD);
  try {
    await admin.messaging().send({
      token,
      notification: { title, body },
      data: { type: 'community_wallpaper', ...data, timestamp: Date.now().toString() },
      android: { priority: 'high', notification: { channelId: 'default', sound: 'default' } },
      apns: { payload: { aps: { sound: 'default' } } },
    });
  } catch (e) {
    if (e.code === 'messaging/invalid-registration-token' || e.code === 'messaging/registration-token-not-registered') {
      await admin.database().ref(`/users/${uid}/fcmToken`).remove();
    } else {
      console.error('push failed', uid, e.message);
    }
  }
};

exports.onCommunityWallpaperReviewed = functions.firestore
  .document('community_wallpapers/{id}')
  .onUpdate(async (change, context) => {
    const before = change.before.data() || {};
    const after = change.after.data() || {};
    if (before.status !== 'pending' || after.status === 'pending' || !after.userId) return null;
    const { id } = context.params;

    if (after.status === 'approved') {
      if (!after.rewardedAt) {
        const stars = admin.database().ref(`/users/${after.userId}/dailyStars`);
        await stars.child('starBalance').transaction((n) => (Number(n) || 0) + STAR_REWARD);
        await stars.child('totalStarsEarned').transaction((n) => (Number(n) || 0) + STAR_REWARD);
        await change.after.ref.update({ rewardedAt: admin.firestore.FieldValue.serverTimestamp() });
      }
      await sendPush(after.userId, after, { wallpaperId: id, status: 'approved' });
    } else if (after.status === 'rejected') {
      await sendPush(after.userId, after, { wallpaperId: id, status: 'rejected' });
    }
    return null;
  });
