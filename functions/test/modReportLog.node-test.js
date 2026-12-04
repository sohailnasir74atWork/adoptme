const test = require('node:test');
const assert = require('node:assert');
const { classifyBanChange, roleFromFlags, decodeBanKey } = require('../_modReportLog');

const T = 1_800_000_000_000;
test('unban = record deleted', () => {
  assert.equal(classifyBanChange({ strikeCount: 1, bannedUntil: T + 1 }, null, T).action, 'unban');
});
test('first strike', () => {
  const r = classifyBanChange(null, { strikeCount: 1, bannedUntil: T + 12 * 3600e3, reason: 'Spam' }, T);
  assert.deepEqual([r.action, r.strikeCount, r.reason], ['strike', 1, 'Spam']);
});
test('mute keeps strike count and reports minutes', () => {
  const r = classifyBanChange({ strikeCount: 1, bannedUntil: T - 1 }, { strikeCount: 1, bannedUntil: T + 30 * 60e3 }, T);
  assert.deepEqual([r.action, r.durationMinutes, r.strikeCount], ['mute', 30, null]);
});
test('permanent = ban', () => {
  const r = classifyBanChange({ strikeCount: 2, bannedUntil: T }, { strikeCount: 3, bannedUntil: 'permanent' }, T);
  assert.deepEqual([r.action, r.isPermanent], ['ban', true]);
});
test('bannedAt stamp / device tag is not an action', () => {
  const b = { strikeCount: 1, bannedUntil: T + 5, reason: 'x', userId: 'u' };
  assert.equal(classifyBanChange(b, { ...b, bannedAt: T, deviceId: 'd' }, T), null);
});
test('roles + key', () => {
  assert.equal(roleFromFlags({ isBabyMod: true }), 'baby_mod');
  assert.equal(roleFromFlags({}, true), 'admin');
  assert.equal(roleFromFlags({ isTrusted: true }), null);
  assert.equal(decodeBanKey('A(dot)b@x(dot)com'), 'a.b@x.com');
});
