/**
 * pushTargets.js — where a tapped push leads (2026-11-27).
 *
 * Pure: no native modules, so __tests__/pushTargets.test.js can pin every
 * push type → screen. navigationService.openPushTarget does the navigating.
 *
 * Returns one of
 *   { route }          a data.route push; openPushRoute checks its allowlist
 *                      (TradeMatch, Squad, Elections, Birthdays, ValueScreen, News)
 *   { name, params }   a screen inside a tab, as navigate() arguments
 *   null               only open the app
 *
 * Senders: functions/notifyPostComment.js, notifyPostReaction.js,
 * notifyGroupMessage.js, notifyGroupInvitation.js, notifyGroupJoinRequest.js,
 * notifyNewMessage.js; route pushes from notifyTradeMatch, notifyBirthdays,
 * notifySquadEvent, runStaffElections, the value-updates and news publishers.
 */

// Push data comes from the server: an id is only used as a route param when
// it looks like a plain document id.
const isPlainId = (v) => typeof v === 'string' && v.length > 0 && v.length <= 128 && !/[/\s]/.test(v);

const POST_PUSH_TYPES = ['postComment', 'postReaction'];
const GROUP_PUSH_TYPES = ['groupChat', 'groupInvitation', 'groupJoinRequest'];

// A screen in the Chat tab's stack; `initial: false` keeps the community
// chat under it so Back leads somewhere sensible after a cold start.
const inChatStack = (screen) => ({
  name: 'MainTabs',
  params: { screen: 'Chat', params: { screen, initial: false } },
});

export function targetForPushData(data) {
  if (!data || typeof data !== 'object') return null;
  // "Values updated" (DataFetching/publish-all lib/notify.js, 2026-12-03):
  // the Market screen with what changed in that update, the player's own
  // pets first, and fresh values (AnalyticsScreen `fromPush`). The payload
  // keeps route 'ValueScreen', which builds before this still open.
  if (data.type === 'values_update') return { name: 'ValueChanges', params: { fromPush: true, pushAt: Date.now() } };
  if (typeof data.route === 'string' && data.route) return { route: data.route };

  // Comment / reaction on a post: the Feed tab with that post pinned on top;
  // a comment push also opens its comments. No usable postId → the feed.
  // merge: keeps DesignScreen's initialParams (selectedTheme, bannedUsers).
  if (POST_PUSH_TYPES.includes(data.type)) {
    const params = isPlainId(data.postId)
      ? { focusPostId: data.postId, openComments: data.type === 'postComment', pushAt: Date.now() }
      : {};
    return {
      name: 'MainTabs',
      params: { screen: 'Designs', params: { screen: 'DesignScreen', params, merge: true } },
    };
  }

  // Group pushes open the Groups list and DMs the Inbox (owner 2026-11-27):
  // the user picks the chat, so a tap never marks anything read.
  if (GROUP_PUSH_TYPES.includes(data.type)) return inChatStack('Groups');
  if (data.type === 'private_message') return inChatStack('Inbox');

  return null;
}

/**
 * The data a notifee notification shown in the foreground carries to its
 * press: every field the router reads, as strings (notifee requires them).
 */
export function pressDataFor(data) {
  if (!data || typeof data !== 'object') return undefined;
  const out = {};
  for (const k of ['type', 'route', 'postId', 'groupId', 'chatId', 'senderId']) {
    if (data[k] != null && data[k] !== '') out[k] = String(data[k]);
  }
  return Object.keys(out).length ? out : undefined;
}
