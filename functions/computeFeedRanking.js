const functions = require('firebase-functions/v1');
const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp();
const firestore = admin.firestore();
const rtdb = admin.database();
/**
 * computeFeedRanking
 *
 * SCHEDULED Cloud Function — runs every 30 minutes.
 * Reads recent posts from Firestore `designPosts` (server-side = zero user cost).
 * Computes Hot & Trending scores, writes ranked post IDs to RTDB `/feedRanking`.
 *
 * Client reads the pre-computed list from RTDB (cheap),
 * then fetches individual post docs by ID (~20 reads per user).
 *
 * Scoring:
 *   Hot      = (reactions + commenters×2) / (hoursAge + 2)^1.5
 *   Trending = (reactions + commenters×2) / (hoursAge + 0.5)^2
 *
 *   reactions  = players other than the author who liked / reacted
 *   commenters = players other than the author who commented, each once
 *   (2026-11-27: an author commenting "blah" ten times on their own post
 *   pushed it into Hot — commentCount counted every comment, theirs too.)
 *
 * Deployment:
 *   firebase deploy --only functions:computeFeedRanking
 */
// ── Helper: players (not the author) who liked or reacted ──
const countReactions = (post) => {
  const users = new Set([
    ...(post.reactions && typeof post.reactions === 'object' ? Object.keys(post.reactions) : []),
    ...(post.likes && typeof post.likes === 'object' ? Object.keys(post.likes) : []),
  ]);
  if (post.userId) users.delete(post.userId);
  return users.size;
};

// ── Helper: players (not the author) who commented, each counted once ──
const countCommenters = (commenterIds, authorId) => {
  const users = new Set((commenterIds || []).filter(Boolean));
  if (authorId) users.delete(authorId);
  return users.size;
};

const MAX_COMMENTS_READ = 300; // per post; plenty to tell 1 commenter from many

// Commenter ids for one post (field mask: only userId is read back).
const loadCommenterIds = async (postId) => {
  try {
    const snap = await firestore.collection('designPosts').doc(postId).collection('comments')
      .select('userId').limit(MAX_COMMENTS_READ).get();
    return snap.docs.map((d) => d.get('userId'));
  } catch (e) {
    console.warn(`⚠️ comments for ${postId}:`, e.message);
    return null; // fall back to 0 commenters for this post
  }
};

const engagementFor = (post, commenterIds) => {
  const reactions = countReactions(post);
  const comments = countCommenters(commenterIds, post.userId);
  return { reactions, comments, engagement: reactions + comments * 2 };
};
// ── Helper: get hours since post creation ──
const getHoursAge = (post, now) => {
  const createdAt = post.createdAt?.toDate ? post.createdAt.toDate() : new Date(post.createdAt);
  return Math.max(0, (now - createdAt.getTime()) / (1000 * 60 * 60));
};
// ── Scheduled function: runs every 30 minutes ──
exports.computeFeedRanking = functions
  .runWith({ timeoutSeconds: 120, memory: '256MB' })
  .pubsub.schedule('every 30 minutes')
  .onRun(async (context) => {
    try {
      const now = Date.now();
      const twoDaysAgo = new Date(now - 48 * 60 * 60 * 1000);
      // ── Fetch posts from last 48 hours ──
      const snapshot = await firestore
        .collection('designPosts')
        .where('createdAt', '>=', admin.firestore.Timestamp.fromDate(twoDaysAgo))
        .orderBy('createdAt', 'desc')
        .limit(200)
        .get();
      if (snapshot.empty) {
        console.log('ℹ️ No recent posts found. Writing empty rankings.');
        await rtdb.ref('feedRanking').set({
          hot: [],
          trending: [],
          updatedAt: admin.database.ServerValue.TIMESTAMP,
        });
        return null;
      }
      const posts = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
      console.log(`📦 Fetched ${posts.length} posts from last 48h`);
      // Who commented, for posts that have comments (8 at a time).
      // Cost guard (audit 2026-11-28): the distinct commenters of each post
      // are kept in RTDB feedRankingCommenters/{postId} = { n: commentCount, c: [ids] },
      // and a post's comments are read again only when its commentCount changed.
      // Without this every run re-read up to 300 comment docs per post.
      const commenters = {};
      const withComments = posts.filter((p) => (p.commentCount || 0) > 0);
      let prev = {};
      try { prev = (await rtdb.ref('feedRankingCommenters').once('value')).val() || {}; } catch (e) { prev = {}; }
      const nextCache = {};
      const stale = [];
      withComments.forEach((p) => {
        const hit = prev[p.id];
        if (hit && hit.n === p.commentCount && Array.isArray(hit.c)) {
          commenters[p.id] = hit.c;
          nextCache[p.id] = hit;
        } else {
          stale.push(p);
        }
      });
      for (let i = 0; i < stale.length; i += 8) {
        const batch = stale.slice(i, i + 8);
        const ids = await Promise.all(batch.map((p) => loadCommenterIds(p.id)));
        batch.forEach((p, k) => {
          commenters[p.id] = ids[k];
          if (ids[k]) nextCache[p.id] = { n: p.commentCount, c: [...new Set(ids[k].filter(Boolean))] };
        });
      }
      console.log(`💬 commenters: ${withComments.length - stale.length} cached, ${stale.length} re-read`);
      // Only posts still in the 48 h window stay in the cache.
      try { await rtdb.ref('feedRankingCommenters').set(nextCache); } catch (e) { console.warn('⚠️ commenter cache write:', e.message); }
      // ── Compute scores ──
      const scored = posts.map(post => {
        const { reactions, comments, engagement } = engagementFor(post, commenters[post.id]);
        const hoursAge = getHoursAge(post, now);
        // Hot: engagement decays slowly (rewards sustained popularity)
        const hotScore = engagement / Math.pow(hoursAge + 2, 1.5);
        // Trending: steeper decay (rewards recent bursts)
        const trendingScore = engagement / Math.pow(hoursAge + 0.5, 2);
        return {
          postId: post.id,
          hotScore,
          trendingScore,
          engagement,
          reactions,
          comments,
          hoursAge: Math.round(hoursAge * 10) / 10,
          userId: post.userId || null,
          // Store a preview snippet for quick list display (optional)
          preview: (post.desc || '').substring(0, 80) || null,
          hasImage: Array.isArray(post.imageUrl) && post.imageUrl.length > 0,
          createdAt: post.createdAt?.toDate ? post.createdAt.toDate().toISOString() : null,
        };
      });
      // ── Rank: Hot (top 10) — filter out zero-engagement posts ──
      const hot = scored
        .filter(p => p.engagement > 0)
        .sort((a, b) => b.hotScore - a.hotScore)
        .slice(0, 10)
        .map(({ postId, hotScore, engagement, reactions, comments }) => ({
          postId,
          score: Math.round(hotScore * 1000) / 1000,
          engagement,
          reactions,
          comments,
        }));
      // ── Rank: Trending (top 10) — filter out zero-engagement posts ──
      const trending = scored
        .filter(p => p.engagement > 0)
        .sort((a, b) => b.trendingScore - a.trendingScore)
        .slice(0, 10)
        .map(({ postId, trendingScore, engagement, reactions, comments }) => ({
          postId,
          score: Math.round(trendingScore * 1000) / 1000,
          engagement,
          reactions,
          comments,
        }));
      // ── Write to RTDB ──
      await rtdb.ref('feedRanking').set({
        hot,
        trending,
        totalPostsScanned: posts.length,
        updatedAt: admin.database.ServerValue.TIMESTAMP,
        computedAt: new Date().toISOString(),
      });
      console.log(`✅ Feed ranking done: ${hot.length} hot, ${trending.length} trending from ${posts.length} posts`);
      return null;
    } catch (error) {
      console.error('❌ Error computing feed ranking:', error);
      return null;
    }
  });

// Exported for tests.
exports._test = { countReactions, countCommenters, engagementFor };
