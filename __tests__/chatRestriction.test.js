jest.mock('../Code/Reports/openReportForm', () => ({ openReportForm: jest.fn() }));
jest.mock('../Code/Helper/serverTime', () => ({ serverNowMs: () => 0 }));
import { activeRestriction } from '../Code/ChatScreen/moderation/ChatRestrictionBar';

describe('activeRestriction', () => {
  const now = 1_000_000;
  it('nothing when no info and not blocked', () => expect(activeRestriction(null, false, now)).toBeNull());
  it('permanent ban', () => expect(activeRestriction({ bannedUntil: 'permanent', strikeCount: 3, reason: 'spam' }, true, now))
    .toEqual({ permanent: true, msLeft: 0, strike: 3, reason: 'spam' }));
  it('timed strike still running', () => expect(activeRestriction({ bannedUntil: now + 60000, strikeCount: 1 }, false, now).msLeft).toBe(60000));
  it('expired strike, not blocked → nothing', () => expect(activeRestriction({ bannedUntil: now - 1 }, false, now)).toBeNull());
  it('blocked without timing still shows', () => expect(activeRestriction(null, true, now)).toEqual({ permanent: false, msLeft: 0, strike: 1, reason: '' }));
});
