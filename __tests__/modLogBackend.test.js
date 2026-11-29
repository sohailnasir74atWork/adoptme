/**
 * Supabase/modLogBackend.js logModAction — the 066 actions (warn, delete).
 */
const mockInsert = jest.fn(async () => ({ error: null }));
jest.mock('../Code/Supabase/client', () => ({ supabase: { from: jest.fn(() => ({ insert: mockInsert })), rpc: jest.fn() } }));
const { logModAction } = require('../Code/Supabase/modLogBackend');

beforeEach(() => mockInsert.mockClear());

test('warn is logged like the other actions', async () => {
  expect(await logModAction({ action: 'warn', targetEmail: 'P1@X(dot)com', targetUid: 'P1', reason: ' Spam ', actorUid: 'M1' })).toBe(true);
  expect(mockInsert).toHaveBeenCalledWith(expect.objectContaining({ action: 'warn', target_email: 'p1@x.com', reason: 'Spam' }));
});

test('delete needs only the uid and keeps the count', async () => {
  expect(await logModAction({ action: 'delete', targetUid: 'P1', itemCount: 12.4, actorUid: 'M1', source: 'group_chat' })).toBe(true);
  const row = mockInsert.mock.calls[0][0];
  expect(row).toMatchObject({ action: 'delete', target_email: null, target_uid: 'P1', item_count: 12, source: 'group_chat' });
});

test('other actions still need an email; unknown actions are skipped', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  expect(await logModAction({ action: 'mute', targetUid: 'P1' })).toBe(false);
  expect(await logModAction({ action: 'delete' })).toBe(false);
  expect(await logModAction({ action: 'nuke', targetEmail: 'p1@x.com' })).toBe(false);
  expect(mockInsert).not.toHaveBeenCalled();
});

test('item_count is only sent for deletes', async () => {
  await logModAction({ action: 'mute', targetEmail: 'p1@x.com', itemCount: 3 });
  expect(mockInsert.mock.calls[0][0]).not.toHaveProperty('item_count');
});
