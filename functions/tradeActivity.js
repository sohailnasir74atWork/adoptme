const functions = require('firebase-functions/v1');
const admin = require('firebase-admin');

if (!admin.apps.length) admin.initializeApp();

/**
 * tradeActivity — "This week in trade ads" for every item (2026-11-29,
 * features LOG "Trade activity per item"; ported from MM2 mm2values d4cf496).
 *
 * SCHEDULED, once a day (owner 2026-11-29: keep cost low; was every 12 h). Reads the trade ads of the last 7 days from
 * `trades_new` (≈1,400 docs in Nov 2026, so ≈2.8k reads a day) and writes ONE
 * document, `trade_activity/current`, that the app reads at most once per
 * 3 days per device, and only when someone opens an item (ItemDetailSheet).
 *
 * What is counted: for each item, how many DIFFERENT PLAYERS offered it and
 * how many wanted it in their trade ads, this week and the week before.
 *   - Players, not ads: one player who posts the same Icewing in 20 ads counts
 *     once, so spamming ads cannot inflate an item.
 *   - Only `userId` and item names/types are used. trades_new is written by the
 *     client, so its stored values, verdicts and ratings are never read here
 *     (same rule as MM2; Adopt Me trades_new is client-written too).
 *
 * Item key: `${type}|${name}`, both lowercased and space-collapsed — the same
 * function as the app's Code/Helper/tradeActivity.js (keep the two in step;
 * __tests__/tradeActivity.test.js checks the app side). The type (pets,
 * eggs, pet wear…) keeps same-named items in different categories apart.
 *
 * Document shape (compact on purpose — every byte is downloaded by each reader):
 *   {
 *     v: 1,
 *     updatedAt: <server timestamp>, updatedAtMs: <number>,
 *     windowDays: 7,
 *     ads: <ads this week>, players: <distinct players this week>,
 *     items: { "<type>|<name>": [offeredBy, wantedBy, offeredByPrevWeek, wantedByPrevWeek] }
 *   }
 * Only items with at least MIN_PLAYERS (3) players this week are written —
 * the app hides the rest anyway — which keeps the document ~6 KB.
 *
 * Firestore rules: `match /trade_activity/{id} { allow read: if true; allow write: if false; }`
 * (server only), next to trade_analytics.
 *
 * Deployment (never a bare --only functions, see STATUS hazards):
 *   ./functions-deploy/deploy.sh tradeActivityRefresh        (stages this file + tradeActivityLogic.js)
 *   firebase deploy --only firestore:rules --project adoptme-7b50c
 */

const { aggregateTradeActivity, itemKey, norm, DAY_MS, WINDOW_DAYS, MIN_PLAYERS } = require('./tradeActivityLogic');

exports.tradeActivityRefresh = functions
  .runWith({ timeoutSeconds: 120, memory: '512MB' })
  .pubsub.schedule('every 24 hours')
  .onRun(async () => {
    const db = admin.firestore();
    const now = Date.now();
    // Adopt Me deletes trade ads after ~7 days (1,382 this week vs 144 the week
    // before, 2026-11-29), so last week cannot be counted: read 7 days only.
    // The previous-week slots stay 0 and the app shows no trend.
    const since = admin.firestore.Timestamp.fromMillis(now - WINDOW_DAYS * DAY_MS);

    // Only the fields the count needs: less to transfer (reads cost the same).
    const snap = await db.collection('trades_new')
      .where('timestamp', '>=', since)
      .select('userId', 'timestamp', 'hasItems', 'wantsItems')
      .get();

    const doc = aggregateTradeActivity(snap.docs.map((d) => d.data()), now, { minPlayers: MIN_PLAYERS });
    await db.collection('trade_activity').doc('current').set({
      ...doc,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAtMs: now,
    });
    console.log(`tradeActivityRefresh: ${snap.size} ads read (7 d), ${doc.ads} this week, ${doc.players} players, ${Object.keys(doc.items).length} items`);
    return null;
  });

exports._test = { aggregateTradeActivity, itemKey, norm, WINDOW_DAYS }; // kept for old callers; tests use tradeActivityLogic.js
