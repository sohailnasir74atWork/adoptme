jest.mock('@react-native-firebase/firestore', () => ({}));
import { checkPicture, cleanTitle, waitMs, DAY_MS, MAX_TITLE } from '../Code/Wallpapers/communityWallpapers';

describe('checkPicture', () => {
  it('needs a picture', () => expect(checkPicture(null)).toBe('no_picture'));
  it('rejects landscape and square', () => {
    expect(checkPicture({ uri: 'a', width: 1920, height: 1080 })).toBe('not_tall');
    expect(checkPicture({ uri: 'a', width: 2000, height: 2000 })).toBe('not_tall');
  });
  it('rejects small portrait', () => expect(checkPicture({ uri: 'a', width: 720, height: 1280 })).toBe('too_small'));
  it('accepts HD portrait', () => expect(checkPicture({ uri: 'a', width: 1080, height: 1920 })).toBeNull());
});

describe('cleanTitle', () => {
  it('trims and collapses spaces', () => expect(cleanTitle('  Neon   Shadow \n Dragon ')).toBe('Neon Shadow Dragon'));
  it('caps length', () => expect(cleanTitle('x'.repeat(99))).toHaveLength(MAX_TITLE));
  it('handles empty', () => expect(cleanTitle(undefined)).toBe(''));
});

describe('waitMs', () => {
  const now = 1_000_000_000_000;
  it('is 0 with no last submit', () => expect(waitMs(0, now)).toBe(0));
  it('counts down within a day', () => expect(waitMs(now - 3600000, now)).toBe(DAY_MS - 3600000));
  it('is 0 after a day', () => expect(waitMs(now - DAY_MS - 1, now)).toBe(0));
  it('reads Firestore timestamps', () => expect(waitMs({ toMillis: () => now }, now)).toBe(DAY_MS));
});
