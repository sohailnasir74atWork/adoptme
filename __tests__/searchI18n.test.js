import * as core from '../Code/Helper/searchCore';

const names = ['Shadow Dragon', 'Frost Dragon', 'Bat Dragon', 'Cat', 'Caterpillar', 'Skelicorn',
  'Mistletroll', 'T-Rex', 'Ride A Pet Potion Forever', 'Arctic Fox', 'Stitches', 'Chicken', 'Phoenix', 'Owl'];

const es = {lang: 'es', n: {
  'shadow dragon': ['Dragón sombra'], 'frost dragon': ['Dragón de escarcha'], cat: ['Gato'],
  skelicorn: ['Skelicornio'], mistletroll: ['Navitrol'], owl: ['Búho'],
}, w: {}};
const ru = {lang: 'ru', n: {}, w: {dragon: ['дракон'], frost: ['ледяной', 'фрост'], cat: ['кот', 'кошка'], shadow: ['теневой']}};
const ko = {lang: 'ko', n: {}, w: {dragon: ['드래곤', '용'], cat: ['고양이']}};

const found = q => names.filter(n => core.matchesItemName(n, q, true));

beforeEach(() => core.setAliasLists([es, ru, ko]));

test('accents, case, spaces and hyphens do not matter', () => {
  core.setAliasLists([]);
  expect(found('T REX')).toEqual(['T-Rex']);
  expect(found('trex')).toEqual(['T-Rex']);
  expect(found('phœnix')).toEqual(['Phoenix']);
  expect(found(' frost ')).toEqual(['Frost Dragon']);
});

test('all words in any order', () => {
  expect(found('ride potion')).toEqual(['Ride A Pet Potion Forever']);
  expect(found('dragon shadow')).toEqual(['Shadow Dragon']);
});

test('official Spanish names, with or without accents and filler words', () => {
  expect(found('dragón')).toEqual(expect.arrayContaining(['Shadow Dragon', 'Frost Dragon']));
  expect(found('dragon sombra')).toEqual(['Shadow Dragon']);
  expect(found('dragón de las sombras')).toEqual(['Shadow Dragon']);
  expect(found('skelicornio')).toEqual(['Skelicorn']);
  expect(found('navitrol')).toEqual(['Mistletroll']);
  expect(found('buho')).toEqual(['Owl']);
  expect(found('gato')).toEqual(['Cat']);
});

test('Russian and Korean word lists', () => {
  expect(found('ледяной дракон')).toEqual(['Frost Dragon']);
  expect(found('дракон')).toEqual(['Shadow Dragon', 'Frost Dragon', 'Bat Dragon']);
  expect(found('кошка')).toEqual(['Cat']);
  expect(found('고양이')).toEqual(['Cat']);
  expect(found('드래곤')).toHaveLength(3);
});

test('aliases do not leak into unrelated items', () => {
  expect(found('кошка')).not.toContain('Caterpillar');
  expect(found('теневой дракон')).toEqual(['Shadow Dragon']);
  expect(found('gato')).not.toContain('Caterpillar');
});

test('did you mean: typos of English names', () => {
  expect(core.suggestNames('artic', names)[0]).toBe('Arctic Fox');
  expect(core.suggestNames('stiches', names)[0]).toBe('Stitches');
  expect(core.suggestNames('chiken', names)[0]).toBe('Chicken');
  expect(core.suggestNames('pheonix', names)[0]).toBe('Phoenix');
  expect(core.suggestNames('zz', names)).toEqual([]);
});

test('a local name becomes the English name for the trade index', () => {
  expect(core.resolveAlias('Dragón sombra', names)).toBe('Shadow Dragon');
  expect(core.resolveAlias('shadow dragon', names)).toBe('Shadow Dragon');
  expect(core.resolveAlias('dragon', names)).toBe(null);
});

test('only safe terms may be sent to analytics', () => {
  expect(core.safeTerm('  Dragón  Sombra ')).toBe('dragon sombra');
  expect(core.safeTerm('a')).toBe(null);
  expect(core.safeTerm('my number 0300')).toBe(null);
  expect(core.safeTerm('me@mail')).toBe(null);
  expect(core.safeTerm('add me on discord')).toBe(null);
  expect(core.safeTerm('x'.repeat(31))).toBe(null);
});

test('Arabic letter variants and hiragana fold', () => {
  core.setAliasLists([{lang: 'ar', n: {}, w: {turtle: ['سلحفاة']}}, {lang: 'ja', n: {}, w: {dragon: ['ドラゴン']}}]);
  const n2 = ['Turtle', 'Frost Dragon'];
  expect(n2.filter(n => core.matchesItemName(n, 'سلحفاه'))).toEqual(['Turtle']); // ة typed as ه
  expect(n2.filter(n => core.matchesItemName(n, 'どらごん'))).toEqual(['Frost Dragon']); // hiragana
});

test('Vietnamese tones, Persian letters and one-character CJK words', () => {
  core.setAliasLists([
    {lang: 'vi', n: {}, w: {dragon: ['rồng'], control: ['điều khiển']}},
    {lang: 'fa', n: {}, w: {ice: ['یخ']}},
    {lang: 'zh', n: {}, w: {dragon: ['龍', '龙']}},
  ]);
  const n2 = ['Frost Dragon', 'Ice', 'Control'];
  const f = q => n2.filter(n => core.matchesItemName(n, q));
  expect(f('rong')).toEqual(['Frost Dragon']); // typed without tone marks
  expect(f('dieu khien')).toEqual(['Control']); // đ typed as d
  expect(f('يخ')).toEqual(['Ice']); // Arabic ي for Persian ی
  expect(f('龍')).toEqual(['Frost Dragon']);
  expect(f('龙')).toEqual(['Frost Dragon']);
});

test('a keystroke over 3,500 names stays fast', () => {
  const big = [];
  for (let i = 0; i < 3500; i++) big.push(`${names[i % names.length]} ${i}`);
  big.forEach(n => core.matchesItemName(n, 'warm')); // build entries once
  const t0 = Date.now();
  for (let k = 0; k < 10; k++) big.filter(n => core.matchesItemName(n, `drag${k}`));
  expect((Date.now() - t0) / 10).toBeLessThan(25);
});

describe('telemetry', () => {
  jest.useFakeTimers();
  const events = [];
  jest.doMock('../Code/Helper/growthAnalytics', () => ({trackGrowthEvent: (e, p) => events.push([e, p])}));
  const tele = require('../Code/Helper/searchTelemetry');

  beforeEach(() => { events.length = 0; });

  test('typing collapses to one miss after the pause, then a chip pick names the typed term', () => {
    tele.reportSearchResults('values', 'drago', 3);
    tele.reportSearchResults('values', 'dragonn', 0);
    jest.advanceTimersByTime(2600);
    expect(events).toEqual([['search_miss', expect.objectContaining({term: 'dragonn', screen: 'values', lang: 'en', script: 'latin', device_lang: expect.any(String)})]]);
    tele.reportSearchPick('values', 'Shadow Dragon', 'dragonn', 'suggestion');
    expect(events[1]).toEqual(['search_pick', expect.objectContaining({term: 'dragonn', item: 'Shadow Dragon', via: 'suggestion', screen: 'values', lang: 'en', script: 'latin'})]);
  });

  test('results found: only a search_hit, without the term; unsafe term: nothing sent', () => {
    tele.reportSearchResults('values', 'dragon', 5);
    tele.reportSearchResults('calculator', 'call 0300 1234', 0);
    jest.advanceTimersByTime(2600);
    expect(events).toEqual([['search_hit', expect.objectContaining({screen: 'values', script: 'latin'})]]);
    expect(events[0][1].term).toBeUndefined();
  });

  test('a pick from auto-corrected results is sent as via auto', () => {
    tele.reportSearchResults('calculator', 'frost dragn', 4, 'Frost Dragon');
    tele.reportSearchPick('calculator', 'Frost Dragon', 'frost dragn');
    // the search ended in a pick: it is also counted as a search that found something
    expect(events.find(e => e[0] === 'search_pick')).toEqual(['search_pick', expect.objectContaining({term: 'frost dragn', item: 'Frost Dragon', via: 'auto', screen: 'calculator', lang: 'en'})]);
  });
});

describe('search v2: auto-correct and remote switches', () => {
  const item = require('../Code/Helper/itemSearch');
  test('auto-correct only when nothing matches', () => {
    core.setAliasLists([]);
    expect(item.correctQuery('frost dragn', names).to).toBe('Frost Dragon');
    expect(item.correctQuery('frost', names).to).toBe(null);
    expect(item.correctQuery('qqqqq', names).to).toBe(null);
  });
  test('the all-tabs fallback is on unless the config switches it off', () => {
    expect(item.tabFallbackOn()).toBe(true);
  });
  test('a learned list matches typed old names for every language', () => {
    core.setAliasLists([{lang: 'learned', n: {'ride a pet potion forever': ['ride potion forever', 'rpp']}}]);
    expect(found('rpp')).toEqual(['Ride A Pet Potion Forever']);
  });
});
