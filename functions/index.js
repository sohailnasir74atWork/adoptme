// Cloud Functions entry point — adoptme-7b50c.
//
// 2026-09-04: this repo is now the single deploy source. Every export below is
// a function that was live in production (verified against `gcloud functions
// list` and 30 days of Cloud Monitoring invocation counts); each module is the
// same source the deployed archive contained (recovered 2026-09-02) plus the
// cosmetics-compare fix in mirrorUsersToSupabase.
//
// Deliberately NOT exported (0 invocations in 30 days — manual HTTPS triggers):
//   fetchWorldCupDataNow, updateLeaderboardCacheManual
// Deploying this codebase with `--only functions` never deletes a live function
// that is missing here; delete those two explicitly:
//   firebase functions:delete fetchWorldCupDataNow updateLeaderboardCacheManual --project adoptme-7b50c
//
// Repo modules that are NOT deployed (legacy, kept for reference only):
//   mirrorChatMetaToRtdb, mirrorChatMetaToSupabase, mirrorPrivateMessageToRtdb,
//   mirrorPrivateMessageToSupabase, notifyGroupMessageLegacy,
//   notifyNewMessageLegacy, sendDeprecationCountdown, sendUpdateNoticeMessage,
//   syncBadgeRoster, *.local.js
//
// Deploy:  firebase deploy --only functions --project adoptme-7b50c
// One:     firebase deploy --only functions:mirrorUsersToSupabase --project adoptme-7b50c

// ── RTDB → Supabase mirrors ────────────────────────────────────────────
exports.mirrorUsersToSupabase = require('./mirrorUsersToSupabase').mirrorUsersToSupabase;
exports.mirrorUsersPrivateToSupabase = require('./mirrorUsersToSupabase').mirrorUsersPrivateToSupabase;
// Mod badge colours + custom badges (worn_badges/{uid} → user_roles.badge_styles / custom_badges, 060).
exports.mirrorWornBadges = require('./mirrorWornBadges').mirrorWornBadges;
exports.mirrorGroupMetaToSupabase = require('./mirrorGroupMetaToSupabase').mirrorGroupMetaToSupabase;
exports.syncGroupNameLower = require('./syncGroupNameLower').syncGroupNameLower;

// ── Private email / date of birth (round 2, 2026-09) ──────────────────
// privatizeUserPII is a group (…-email, …-decodedEmail, …-dateOfBirth):
// deploy it at CUTOVER only. privatizePostEmail too: some older builds ban a
// post's author from the admin menu using the email stored on the post.
// See functions/privatizeUserPII.js.
const privatize = require('./privatizeUserPII');
exports.privatizeUserPII = privatize.privatizeUserPII;
exports.privatizePostEmail = privatize.privatizePostEmail;

// ── Supabase auth bridge ───────────────────────────────────────────────
exports.setSupabaseRoleClaim = require('./setSupabaseRoleClaim').setSupabaseRoleClaim;

// New-account posting gate: accounts made after 2026-10-28 cannot post in
// public chat or Feed until they sign in on the app or are 72 h old.
// See functions/postingGate.js, supabase/059, firestore.rules postingGateOk().
const postingGate = require('./postingGate');
exports.initPostingGate = postingGate.initPostingGate;
exports.markPostingGateAppSeen = postingGate.markPostingGateAppSeen;

// ── Push notifications ─────────────────────────────────────────────────
exports.notifyNewMessage = require('./notifyNewMessage').notifyNewMessage;
exports.notifyGroupMessage = require('./notifyGroupMessage').notifyGroupMessage;
exports.notifyGroupInvitation = require('./notifyGroupInvitation').notifyGroupInvitation;
exports.notifyGroupJoinRequest = require('./notifyGroupJoinRequest').notifyGroupJoinRequest;
exports.notifyFromTrade = require('./notifyFromTrade').notifyFromTrade;
exports.notifyTradeAccept = require('./notifyTradeAccept').notifyTradeAccept;
exports.notifyTradeMatch = require('./notifyTradeMatch').notifyTradeMatch;
exports.notifySquadEvent = require('./notifySquadEvent').notifySquadEvent;

// ── Public profile projection (no Private pets for other players) ─────
exports.mirrorPublicProfile = require('./mirrorPublicProfile').mirrorPublicProfile;
exports.notifyPostComment = require('./notifyPostComment').notifyPostComment;
exports.notifyPostReaction = require('./notifyPostReaction').notifyPostReaction;

// ── Scheduled maintenance ──────────────────────────────────────────────
exports.cleanupExpiredStatuses = require('./cleanupExpiredStatuses').cleanupExpiredStatuses;
exports.cleanupGroups = require('./cleanupGroups').cleanupGroups;
// Retired 2026-10-05: cleanupGroupChatMessages, cleanupOldPrivateChats,
// cleanupOldPublicChats and sendScheduledPromoMessageMM2 only touched the
// RTDB chat paths that have been write-locked since the 2026-05 Supabase
// cut-over (the promo posted where no client reads). Supabase retention is
// pg_cron (supabase/025_chat_retention.sql).
exports.cleanupOldPosts = require('./cleanupOldPosts').cleanupOldPosts;
exports.cleanupOldTrades = require('./cleanupOldTrades').cleanupOldTrades;
exports.expireFeaturedTrades = require('./expireFeaturedTrades').expireFeaturedTrades;
exports.clearPresenceNode = require('./clearPresenceNode').clearPresenceNode;
exports.scheduledFunction = require('./scheduledFunction').scheduledFunction;

// ── Feeds, leaderboards, analytics ────────────────────────────────────
exports.computeFeedRanking = require('./computeFeedRanking').computeFeedRanking;
exports.onCommunityWallpaperReviewed = require('./onCommunityWallpaperReviewed').onCommunityWallpaperReviewed;
exports.notifyNewPoll = require('./notifyNewPoll').notifyNewPoll;
exports.aggregateTradeAnalytics = require('./aggregateTradeAnalytics').aggregateTradeAnalytics;

// Trade activity per item (2026-11-29): every 12 h, players offering / wanting
// each item in trades_new this week and last → Firestore trade_activity/current.
exports.tradeActivityRefresh = require('./tradeActivity').tradeActivityRefresh;
exports.updateLeaderboardCache = require('./updateLeaderboardCache').updateLeaderboardCache;
exports.updateTrustedTraders = require('./updateTrustedTraders').updateTrustedTraders; // v2

// ── Roles mirror safety net (6-hourly RTDB ⇄ Supabase user_roles diff) ─
exports.reconcileRolesMirror = require('./reconcileRolesMirror').reconcileRolesMirror;

// ── Mod / badge rosters ───────────────────────────────────────────────
const modRoles = require('./syncModRole_Moderator');
exports.syncModRole_Moderator = modRoles.syncModRole_Moderator;
exports.syncModRole_BabyMod = modRoles.syncModRole_BabyMod;

// Firestore `staff/{uid}` mirror of RTDB admin/isModerator (read by firestore.rules)
const staffMirror = require('./mirrorStaffToFirestore');
exports.syncStaff_Admin = staffMirror.syncStaff_Admin;
exports.syncStaff_Moderator = staffMirror.syncStaff_Moderator;
exports.reconcileStaffMirror = staffMirror.reconcileStaffMirror;
exports.seedModRoster = require('./syncModRoster').seedModRoster;
const rosters = require('./syncRosterMaintenance');
exports.refreshAllRosters = rosters.refreshAllRosters;
exports.seedAllRosters = rosters.seedAllRosters;

// ── Staff elections (supabase/038 + 040 + 041): count closed races, tell the
// admins, apply the ADMIN's appoint / remove decisions to RTDB, mirror squad
// sizes for the badge rule. Nothing is appointed without an admin.
// See functions/runStaffElections.js.
exports.runStaffElections = require('./runStaffElections').runStaffElections;

// Birthday push: once a day, today's birthdays (supabase/049). See functions/notifyBirthdays.js.
exports.notifyBirthdays = require('./notifyBirthdays').notifyBirthdays;

// A player corrects their birthday's month/day once (supabase/050). See functions/updateBirthday.js.
exports.updateBirthday = require('./updateBirthday').updateBirthday;

// Birthday-wish pushes: first wish + one summary 8 h later (supabase/051). See functions/notifyBirthdayWishes.js.
exports.notifyBirthdayWishes = require('./notifyBirthdayWishes').notifyBirthdayWishes;

// Birthday email through Brevo, once a year on the day, 13+ only (supabase/055). See functions/notifyBirthdayEmails.js.
exports.notifyBirthdayEmails = require('./notifyBirthdayEmails').notifyBirthdayEmails;

// The unsubscribe link in those emails: turns RTDB email_prefs/{uid}.optIn off. See functions/emailUnsubscribe.js.
exports.emailUnsubscribe = require('./emailUnsubscribe').emailUnsubscribe;

// One-time Auth email list (email_import/{uid}): a player leaves it on unsubscribe,
// any in-app email choice, or account deletion. See functions/emailImportCleanup.js.
const emailImportCleanup = require('./emailImportCleanup');
exports.pruneEmailImportOnPrefs = emailImportCleanup.pruneEmailImportOnPrefs;
exports.pruneEmailImportOnAccountDelete = emailImportCleanup.pruneEmailImportOnAccountDelete;

// Keeps two owner-moderated reviews (one dispute) from being edited (2026-10-07).
exports.guardLockedReviews = require('./guardLockedReviews').guardLockedReviews;

// Mod ratings: server-counted tally (skips banned/muted and new accounts).
// See functions/modVoteTally.js.
const modVotes = require('./modVoteTally');
exports.countModVote = modVotes.countModVote;
exports.rebuildModVoteTally = modVotes.rebuildModVoteTally;

// ── Moderation ────────────────────────────────────────────────────────
// Stamps `bannedAt` onto any ban record that arrives without one. Needed
// because old app builds still in the field write `appliedAt` only, and the
// admin dashboard's list query (orderByChild('bannedAt')) cannot see a
// record missing that key. See functions/stampBanTimestamp.js.
exports.stampBanTimestamp = require('./stampBanTimestamp').stampBanTimestamp;

// Copies staff-made bans (banned_users_by_email) and the /links_allowed switch
// into Supabase chat_bans / chat_settings, where supabase/045's triggers
// enforce them for the website and raw API calls too. Non-staff edits to the
// ban node are deliberately NOT mirrored. See functions/mirrorBansToSupabase.js.
const banMirror = require('./mirrorBansToSupabase');
exports.mirrorBansToSupabase = banMirror.mirrorBansToSupabase;
exports.mirrorLinksAllowedToSupabase = banMirror.mirrorLinksAllowedToSupabase;

// A staff-made permanent ban also disables the Firebase Auth account; unban
// re-enables it. See functions/banDisablesAccount.js.
exports.banDisablesAccount = require('./banDisablesAccount').banDisablesAccount;

// ── World Cup 2026 ────────────────────────────────────────────────────
const worldCup = require('./fetchWorldCupData');
exports.fetchWorldCupDataScheduled = worldCup.fetchWorldCupDataScheduled;
exports.updateWorldCupLeaderboard = worldCup.updateWorldCupLeaderboard;

// ── Egg Dash (2026-11-27): the daily meadow run. Tickets, hatching, the pen's
// stars and the shared Big Egg are decided here. See functions/eggDash.js.
const eggDash = require('./eggDash');
exports.eggDashState = eggDash.eggDashState;
exports.eggDashStart = eggDash.eggDashStart;
exports.eggDashFinish = eggDash.eggDashFinish;
exports.eggDashRescue = eggDash.eggDashRescue;
exports.eggDashCollect = eggDash.eggDashCollect;
exports.eggDashRewarded = eggDash.eggDashRewarded;

// Daily moderator report (2026-12-03): server-side ban log + who closed
// each complaint. See functions/modReportLog.js.
const modReportLog = require('./modReportLog');
exports.logBanChangeToModActions = modReportLog.logBanChangeToModActions;
exports.stampReportResolution = modReportLog.stampReportResolution;

// Remote app settings file for the app (2026-12-09): RTDB /supabase_server
// (cloud ↔ self-hosted Supabase switch) → Bunny adoptme-diff-de
// config/app.json, on every write + every 6 h. Needs secret
// BUNNY_ADOPTME_DIFF_KEY. See functions/publishAppConfig.js.
const publishAppConfig = require('./publishAppConfig');
exports.publishAppConfigOn_supabase_server = publishAppConfig.publishAppConfigOn_supabase_server;
exports.publishAppConfigScheduled = publishAppConfig.publishAppConfigScheduled;
