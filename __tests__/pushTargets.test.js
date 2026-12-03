// Every Adopt Me push type → what a tap opens (Code/Helper/pushTargets.js).
// Payloads copied from functions/*.js. A new push type gets a row here.

const { targetForPushData, pressDataFor } = require('../Code/Helper/pushTargets');

const chat = (screen) => ({ name: 'MainTabs', params: { screen: 'Chat', params: { screen, initial: false } } });
const feed = (params) => ({
  name: 'MainTabs',
  params: { screen: 'Designs', params: { screen: 'DesignScreen', params, merge: true } },
});

describe('push → screen', () => {
  test.each([
    ['trade match', { type: 'trade_match', route: 'TradeMatch', petKey: 'p', fromUid: 'u' }, 'TradeMatch'],
    ['birthday', { type: 'birthday', route: 'Birthdays' }, 'Birthdays'],
    ['squad', { type: 'squad', kind: 'joined', route: 'Squad' }, 'Squad'],
    ['elections', { type: 'elections', route: 'Elections' }, 'Elections'],
    ['news', { type: 'news', route: 'News' }, 'News'],
  ])('%s keeps its route', (_, data, route) => {
    expect(targetForPushData(data)).toEqual({ route });
  });

  test('values update → Market screen with the changes (route kept for old builds)', () => {
    expect(targetForPushData({ type: 'values_update', route: 'ValueScreen' }))
      .toEqual({ name: 'ValueChanges', params: { fromPush: true, pushAt: expect.any(Number) } });
  });

  test('post comment → feed, post pinned, comments open', () => {
    expect(targetForPushData({ type: 'postComment', postId: 'p1', commentId: 'c', commenterId: 'u', senderId: 'u' }))
      .toEqual(feed({ focusPostId: 'p1', openComments: true, pushAt: expect.any(Number) }));
  });

  test('post reaction → feed, post pinned, comments closed', () => {
    expect(targetForPushData({ type: 'postReaction', postId: 'p1', reactorId: 'u', senderId: 'u' }))
      .toEqual(feed({ focusPostId: 'p1', openComments: false, pushAt: expect.any(Number) }));
  });

  test('post push with an unusable postId → plain feed', () => {
    expect(targetForPushData({ type: 'postReaction', postId: '' })).toEqual(feed({}));
    expect(targetForPushData({ type: 'postComment', postId: 'a/b' })).toEqual(feed({}));
  });

  test('group pushes → Groups list', () => {
    expect(targetForPushData({ type: 'groupChat', groupId: 'g', senderId: 'u', messageId: 'm' })).toEqual(chat('Groups'));
    expect(targetForPushData({ type: 'groupInvitation', inviteId: 'i', groupId: 'g' })).toEqual(chat('Groups'));
    expect(targetForPushData({ type: 'groupJoinRequest', requestId: 'r', groupId: 'g', requesterId: 'u' })).toEqual(chat('Groups'));
  });

  test('private message → Inbox only', () => {
    expect(targetForPushData({ type: 'private_message', chatId: 'c', senderId: 'u', messageId: 'm' })).toEqual(chat('Inbox'));
  });

  test('unknown or empty → only open the app', () => {
    expect(targetForPushData(null)).toBeNull();
    expect(targetForPushData({})).toBeNull();
    expect(targetForPushData({ type: 'something_new' })).toBeNull();
  });
});

describe('pressDataFor (foreground notifications keep what the tap needs)', () => {
  test('keeps routing fields as strings, drops the rest', () => {
    expect(pressDataFor({ type: 'postComment', postId: 'p1', commenterName: 'x', timestamp: 5 }))
      .toEqual({ type: 'postComment', postId: 'p1' });
    expect(pressDataFor({ type: 'values_update', route: 'ValueScreen' })).toEqual({ type: 'values_update', route: 'ValueScreen' });
  });
  test('round-trips through the router', () => {
    const data = { type: 'private_message', chatId: 'c', senderId: 'u', messageId: 'm' };
    expect(targetForPushData(pressDataFor(data))).toEqual(chat('Inbox'));
  });
  test('nothing usable → undefined', () => {
    expect(pressDataFor({})).toBeUndefined();
    expect(pressDataFor(null)).toBeUndefined();
  });
});
