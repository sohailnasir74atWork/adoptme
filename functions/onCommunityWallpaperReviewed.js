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

if (!admin.apps.length) admin.initializeApp();

const STAR_REWARD = 10;
const REASON_TEXT = {
  not_adopt_me: 'it is not about Adopt Me',
  low_quality: 'the picture quality is too low',
  not_yours: 'it looks like someone else\'s picture',
  inappropriate: 'it is not allowed in the app',
};

const sendPush = async (uid, title, body, data) => {
  const token = (await admin.database().ref(`/users/${uid}/fcmToken`).once('value')).val();
  if (!token) return;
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
    const title = after.title || 'Your wallpaper';

    if (after.status === 'approved') {
      if (!after.rewardedAt) {
        const stars = admin.database().ref(`/users/${after.userId}/dailyStars`);
        await stars.child('starBalance').transaction((n) => (Number(n) || 0) + STAR_REWARD);
        await stars.child('totalStarsEarned').transaction((n) => (Number(n) || 0) + STAR_REWARD);
        await change.after.ref.update({ rewardedAt: admin.firestore.FieldValue.serverTimestamp() });
      }
      await sendPush(after.userId, 'Your wallpaper is live! 🎉',
        `"${title}" is now in Community wallpapers. You got ${STAR_REWARD} stars ⭐`, { wallpaperId: id, status: 'approved' });
    } else if (after.status === 'rejected') {
      await sendPush(after.userId, 'Wallpaper not approved',
        `"${title}" was not approved because ${REASON_TEXT[after.reason] || 'it does not fit the rules'}. You can send another one tomorrow.`,
        { wallpaperId: id, status: 'rejected' });
    }
    return null;
  });
