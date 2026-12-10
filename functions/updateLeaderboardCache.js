/**
 * updateLeaderboardCache — pre-computes the "Top Picks" (Top Rated) leaderboard.
 *
 * Writes Firestore leaderboard_cache/top50, the one document
 * Code/ChatScreen/GroupChat/LeaderboardScreen.jsx reads.
 *
 * Daily at 00:00 UTC:
 *   1. Read every doc in user_ratings_summary
 *   2. Keep users with >= 1 review AND averageRating >= MIN_RATING_THRESHOLD
 *   3. Sort by review count desc, average rating breaks ties
 *   4. From the best CANDIDATE_POOL, drop players inactive for 30+ days
 *      (Supabase user_identity_base.last_activity_ms, written by the app's
 *      set_last_activity() heartbeat since 2026-05-24; no row / null = never
 *      seen since then) — owner decision 2026-12-10
 *   5. Attach displayName + avatar from RTDB users/{uid}; a uid with no
 *      users/{uid} is a deleted account and is skipped (MM2 fix 2026-10-13)
 *   6. Write the top 50 to one document
 *
 * If the activity lookup fails, step 4 is skipped (fail open), so a Supabase
 * outage never blanks or shrinks the board.
 *
 * The unauthenticated updateLeaderboardCacheManual twin was removed from this
 * file 2026-12-10 (index.js already listed it for deletion from production).
 *
 * Document shape (unchanged, every app build reads it):
 *   users: [{ userId, ratingCount, averageRating, displayName, avatar, rank, updatedAt }]
 *   lastUpdated, version, minRatingThreshold, totalUsers
 *   + inactiveDays, hiddenInactive (informational, 2026-12-10)
 */

const functions = require('firebase-functions/v1');
const admin = require('firebase-admin');
const { getSupabaseAdmin } = require('./_supabaseAdmin');
const { INACTIVE_DAYS, dropInactive } = require('./_leaderboardSelect');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
const MIN_RATING_THRESHOLD = 3.7;
const TOP_USERS_LIMIT = 50;
const CANDIDATE_POOL = 200;   // best-ranked users checked for activity per run
const ACTIVITY_CHUNK = 100;   // uids per Supabase .in() query (keeps the URL short)
const RTDB_CONCURRENCY = 10;
const DEFAULT_AVATAR = 'https://bloxfruitscalc.com/wp-content/uploads/2025/display-pic.png';

/** user_ratings_summary → qualifying users, best first. */
async function collectEligible() {
  const snapshot = await db.collection('user_ratings_summary').get();
  const eligible = [];
  snapshot.docs.forEach((docSnap) => {
    const data = docSnap.data() || {};
    const ratingCount = data.count || 0;
    const averageRating = data.averageRating || 0;
    if (ratingCount > 0 && averageRating >= MIN_RATING_THRESHOLD) {
      eligible.push({
        userId: docSnap.id,
        ratingCount,
        averageRating,
        updatedAt: typeof data.updatedAt?.toMillis === 'function'
          ? data.updatedAt.toMillis()
          : (typeof data.updatedAt === 'number' ? data.updatedAt : Date.now()),
      });
    }
  });
  eligible.sort((a, b) => (
    b.ratingCount !== a.ratingCount
      ? b.ratingCount - a.ratingCount
      : b.averageRating - a.averageRating
  ));
  return eligible;
}

/** uid → last_activity_ms for the given uids, or null when the lookup fails. */
async function loadLastActivity(uids) {
  try {
    const supabase = getSupabaseAdmin();
    const map = new Map();
    for (let i = 0; i < uids.length; i += ACTIVITY_CHUNK) {
      const chunk = uids.slice(i, i + ACTIVITY_CHUNK);
      const { data, error } = await supabase
        .from('user_identity_base')
        .select('uid, last_activity_ms')
        .in('uid', chunk);
      if (error) throw error;
      (data || []).forEach((r) => map.set(r.uid, r.last_activity_ms));
    }
    return map;
  } catch (error) {
    console.error('[Leaderboard] activity lookup failed, not filtering:', error?.message || error);
    return null;
  }
}

/** Attach RTDB profiles, skip deleted accounts, stop at TOP_USERS_LIMIT. */
async function attachProfiles(candidates) {
  const database = admin.database();
  const out = [];
  for (let i = 0; i < candidates.length && out.length < TOP_USERS_LIMIT; i += RTDB_CONCURRENCY) {
    const batch = candidates.slice(i, i + RTDB_CONCURRENCY);
    const resolved = await Promise.all(batch.map(async (user) => {
      let profile = null;
      try {
        const snap = await database.ref(`users/${user.userId}`).once('value');
        if (!snap.exists()) return null; // deleted account
        profile = snap.val();
      } catch (error) {
        // A failed read is not a deleted account: keep the entry.
        console.error(`[Leaderboard] profile read failed for ${user.userId}:`, error?.message);
      }
      return {
        userId: user.userId,
        ratingCount: user.ratingCount,
        averageRating: user.averageRating,
        displayName: profile?.displayName || 'Anonymous',
        avatar: profile?.avatar || DEFAULT_AVATAR,
        updatedAt: user.updatedAt,
      };
    }));
    out.push(...resolved.filter(Boolean));
  }
  return out.slice(0, TOP_USERS_LIMIT).map((u, idx) => ({ ...u, rank: idx + 1 }));
}

async function buildAndStoreLeaderboard() {
  const eligible = await collectEligible();
  if (eligible.length === 0) {
    console.log('[Leaderboard] No users met the criteria — leaving the existing cache in place.');
    return { success: false, userCount: 0, reason: 'no-eligible-users' };
  }

  const pool = eligible.slice(0, CANDIDATE_POOL);
  const activity = await loadLastActivity(pool.map((u) => u.userId));
  const { kept, hidden, filtered } = activity
    ? dropInactive(pool, (u) => activity.get(u.userId), Date.now())
    : { kept: pool, hidden: [], filtered: false };

  const users = await attachProfiles(kept);
  if (users.length === 0) {
    console.log('[Leaderboard] Nothing left after filtering — leaving the existing cache in place.');
    return { success: false, userCount: 0, reason: 'empty-after-filter' };
  }

  // Count only the hidden players who would otherwise rank above the last shown one.
  const lastIdx = users.length ? pool.findIndex((u) => u.userId === users[users.length - 1].userId) : -1;
  const hiddenAbove = hidden.filter((h) => pool.indexOf(h) < lastIdx).length;

  await db.collection('leaderboard_cache').doc('top50').set({
    users,
    lastUpdated: admin.firestore.FieldValue.serverTimestamp(),
    version: '1.1-active',
    minRatingThreshold: MIN_RATING_THRESHOLD,
    totalUsers: users.length,
    inactiveDays: filtered ? INACTIVE_DAYS : null,
    hiddenInactive: hiddenAbove,
  }, { merge: false });

  console.log(`[Leaderboard] Cached ${users.length} users; activity filter ${filtered ? 'on' : 'OFF'}, ${hiddenAbove} inactive hidden above the last shown player.`);
  return { success: true, userCount: users.length, hiddenInactive: hiddenAbove, filtered };
}

exports.updateLeaderboardCache = functions
  .runWith({ secrets: ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'], memory: '256MB', timeoutSeconds: 120 })
  .pubsub
  .schedule('0 0 * * *') // daily 00:00 UTC
  .timeZone('UTC')
  .onRun(async () => {
    try {
      return await buildAndStoreLeaderboard();
    } catch (error) {
      console.error('[Leaderboard] Update failed:', error);
      throw error; // let Firebase retry
    }
  });
