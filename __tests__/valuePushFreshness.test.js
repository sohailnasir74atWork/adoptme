// Value push → "what changed" (2026-12-03): the CDN version check and the
// Market screen's "Last value update" rows.
const { feedVersion, versionedUrl, newerOnCdn, newestAt } = require('../Code/Helper/feedFreshness');

jest.mock('../Code/Helper/valueHistoryHelper', () => ({ loadItemHistory: jest.fn() }));
const { latestUpdate, variantOfKey } = require('../Code/Analytics/marketData');

const headers = (h) => ({ get: (k) => h[k.toLowerCase()] ?? null });

describe('feedFreshness', () => {
  afterEach(() => { delete global.fetch; });

  test('HEAD → upload time and a shared version URL', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, headers: headers({ 'last-modified': 'Thu, 03 Dec 2026 02:09:09 GMT', etag: 'W/"abc"' }) });
    const v = await feedVersion('https://adoptme.b-cdn.net/data.json');
    expect(global.fetch).toHaveBeenCalledWith('https://adoptme.b-cdn.net/data.json', expect.objectContaining({ method: 'HEAD' }));
    expect(v.at).toBe(Date.parse('2026-12-03T02:09:09Z'));
    expect(versionedUrl('https://adoptme.b-cdn.net/data.json', v)).toBe(`https://adoptme.b-cdn.net/data.json?v=${v.at.toString(36)}`);
  });

  test('failures answer null and keep the plain URL', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('offline'));
    expect(await feedVersion('u')).toBeNull();
    global.fetch = jest.fn().mockResolvedValue({ ok: false, headers: headers({}) });
    expect(await feedVersion('u')).toBeNull();
    expect(versionedUrl('https://x/data.json', null)).toBe('https://x/data.json');
  });

  test('newer only when an upload is after both the save and the last reaction', () => {
    const v = [{ at: 1000 }, { at: 500 }];
    expect(newerOnCdn(v, 900, 0)).toBe(true);
    expect(newerOnCdn(v, 1000, 0)).toBe(false);
    // phone clock behind: reacted once (seenAt), never again for the same upload
    expect(newerOnCdn(v, 10, 1000)).toBe(false);
    expect(newerOnCdn([null, null], 0, 0)).toBe(false);
    expect(newestAt(v)).toBe(1000);
  });
});

describe('latestUpdate (Market "Last value update")', () => {
  const now = Date.parse('2026-12-03T12:00:00Z');
  const diff = {
    meta: { generatedAt: '2026-12-03T02:09:01.377Z' },
    changed: [
      { name: 'Bat Dragon', type: 'pets', image: '/images/pets/Bat Dragon.png', rvalue: { oldVal: 40, newVal: 42 }, 'rvalue - fly': { oldVal: 38, newVal: 40 } },
      { name: 'Frost Dragon', type: 'pets', nvalue: { oldVal: 100, newVal: 90 } },
      { name: 'Owl', type: 'pets', 'mvalue - fly&ride': { oldVal: 10, newVal: 11 } },
      { name: 'Rank only', type: 'pets', score: { oldVal: 3, newVal: 5 } },
      { name: 'Same', type: 'toys', value: { oldVal: 2, newVal: 2 } },
    ],
  };

  test('one row per pet, regular price first, variants labelled, rank ignored', () => {
    const u = latestUpdate(JSON.stringify(diff), now);
    expect(u.days).toBe(0);
    expect(u.stale).toBe(false);
    expect(u.up.map((r) => [r.name, r.variant, r.from, r.to, r.pct])).toEqual([
      ['Owl', 'Mega FR', 10, 11, 10],
      ['Bat Dragon', '', 40, 42, 5],
    ]);
    expect(u.down).toEqual([expect.objectContaining({ name: 'Frost Dragon', variant: 'Neon', pct: -10 })]);
  });

  test('old or missing diff', () => {
    expect(latestUpdate(diff, now + 9 * 86400000).stale).toBe(true);
    expect(latestUpdate(null)).toEqual(expect.objectContaining({ up: [], down: [], days: null }));
    expect(latestUpdate('not json').up).toEqual([]);
    expect(variantOfKey('nvalue - ride')).toBe('Neon R');
  });
});
