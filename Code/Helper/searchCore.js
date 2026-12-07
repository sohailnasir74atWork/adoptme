// GENERATED COPY of /Volumes/Sohail/DataFetching/search-aliases/core/searchCore.mjs
// Edit the source there and run `node sync-core.mjs`; do not edit this copy.
// Shared item search core: one file, copied unchanged into
//   - the 3 apps: Code/Helper/searchCore.js (React Native / Hermes)
//   - the 3 sites: src/lib/search/searchCore.js or lib/search/searchCore.js (Next.js)
//   - DataFetching/search-aliases (build, learning, evaluation)
// Edit it HERE, then run `node sync-core.mjs` to copy it.
//
// Rules: plain string work only. No Intl, no localeCompare, no
// String.prototype.normalize, no Unicode property escapes (slow or missing on
// Hermes for Android). Everything expensive happens once per item name and is
// cached; a keystroke only does `includes` / `startsWith` on prepared strings.
//
// Alias list format (CDN file aliases-<lang>.<hash>.json):
//   { lang, v, n: { "<english name, lowercase>": ["local name", ...] },
//              w: { "<english word, lowercase>": ["local word", ...] } }
// `n` are whole-name aliases (official in-game names), `w` translate single
// words so names without an `n` entry still match ("ледяной" + "дракон").

const FOLD = {
  à: 'a', á: 'a', â: 'a', ã: 'a', ä: 'a', å: 'a', ā: 'a', ą: 'a',
  ç: 'c', ć: 'c', č: 'c', ď: 'd', è: 'e', é: 'e', ê: 'e', ë: 'e', ē: 'e', ę: 'e', ě: 'e',
  ğ: 'g', ì: 'i', í: 'i', î: 'i', ï: 'i', ī: 'i', ı: 'i', ł: 'l', ñ: 'n', ń: 'n', ň: 'n',
  ò: 'o', ó: 'o', ô: 'o', õ: 'o', ö: 'o', ø: 'o', ō: 'o', ő: 'o', ř: 'r', ś: 's', š: 's', ş: 's',
  ť: 't', ù: 'u', ú: 'u', û: 'u', ü: 'u', ū: 'u', ů: 'u', ű: 'u', ý: 'y', ÿ: 'y',
  ź: 'z', ż: 'z', ž: 'z', ß: 'ss', œ: 'oe', æ: 'ae',
  ё: 'е', // Russian: ё is usually typed as е
  // Arabic letter variants players type interchangeably
  أ: 'ا', إ: 'ا', آ: 'ا', ٱ: 'ا', ة: 'ه', ى: 'ي', ؤ: 'و', ئ: 'ي',
  // Persian keyboards type ی / ک where Arabic has ي / ك
  ی: 'ي', ک: 'ك',
  đ: 'd', // Vietnamese
};
// Vietnamese vowels with tone marks (a player may type them with or without)
for (const [base, letters] of [
  ['a', 'ảạăằắẳẵặầấẩẫậ'], ['e', 'ẻẽẹềếểễệ'], ['i', 'ỉĩị'], ['o', 'ỏọồốổỗộơờớởỡợ'],
  ['u', 'ủũụưừứửữự'], ['y', 'ỳỷỹỵ'],
]) for (const ch of letters) FOLD[ch] = base;

const foldCache = new Map();

// Lowercase + fold accents/variants. Hiragana becomes katakana, full-width
// Latin becomes ASCII, Arabic diacritics (harakat, tatweel) are dropped.
export function fold(value) {
  const s = String(value == null ? '' : value);
  const hit = foldCache.get(s);
  if (hit !== undefined) return hit;
  const lower = s.toLowerCase();
  let out = '';
  for (let i = 0; i < lower.length; i++) {
    const ch = lower[i];
    const code = lower.charCodeAt(i);
    if (code < 128) { out += ch; continue; }
    const f = FOLD[ch];
    if (f !== undefined) { out += f; continue; }
    if (code >= 0x3041 && code <= 0x3096) { out += String.fromCharCode(code + 0x60); continue; } // hiragana → katakana
    if (code >= 0xff01 && code <= 0xff5e) { out += String.fromCharCode(code - 0xfee0).toLowerCase(); continue; } // full-width
    if ((code >= 0x064b && code <= 0x065f) || code === 0x0640 || code === 0x0670) continue; // Arabic harakat / tatweel
    if (code >= 0x0300 && code <= 0x036f) continue; // stray combining accents
    if (code === 0x2019 || code === 0x2018) { out += "'"; continue; }
    out += ch;
  }
  out = out.trim();
  if (foldCache.size > 20000) foldCache.clear();
  foldCache.set(s, out);
  return out;
}

const SEP = /[\s'".,()[\]/\\!?:;_\-+&*#~|]+/;

// Small kana typed as large ones (and the other way): ヘルフア == ヘルファイア.
// Only for matching keys; fold() (and so telemetry terms) keeps them.
const SMALL_KANA = { ァ: 'ア', ィ: 'イ', ゥ: 'ウ', ェ: 'エ', ォ: 'オ', ッ: 'ツ', ャ: 'ヤ', ュ: 'ユ', ョ: 'ヨ', ヮ: 'ワ', ヵ: 'カ', ヶ: 'ケ' };
const HAS_SMALL_KANA = /[ァィゥェォッャュョヮヵヶ]/;
function bigKana(s) {
  if (!HAS_SMALL_KANA.test(s)) return s;
  let out = '';
  for (let i = 0; i < s.length; i++) { const f = SMALL_KANA[s[i]]; out += f === undefined ? s[i] : f; }
  return out;
}

// Folded, with spaces and punctuation removed: "T-Rex" == "t rex" == "trex".
export const compact = value => bigKana(fold(value)).split(SEP).join('');
export const tokens = value => bigKana(fold(value)).split(SEP).filter(Boolean);

// ---- input-method leftovers ---------------------------------------------------
// What a phone keyboard shows mid-word, so a search typed that far still finds
// the item. All of it is plain char-code arithmetic, prepared once per query.

// Korean: the last syllable may still be composing. 부엉ㄴ / 부엉냐 → 부엉냥,
// 펭ㄱ → 펭귄, 고 → 과, 달 → 닭 or 다+리 (the final moves to the next syllable).
const HANGUL = 0xac00, HANGUL_END = 0xd7a3;
// compatibility jamo (ㄱ 0x3131 …) → initial index, or a compound final split in two
const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const JONG = ' ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ';
const JONG_SPLIT = { 3: [1, 'ㅅ'], 5: [4, 'ㅈ'], 6: [4, 'ㅎ'], 9: [8, 'ㄱ'], 10: [8, 'ㅁ'], 11: [8, 'ㅂ'], 12: [8, 'ㅅ'], 13: [8, 'ㅌ'], 14: [8, 'ㅍ'], 15: [8, 'ㅎ'], 18: [17, 'ㅅ'] };
const JONG_MORE = { 1: [3], 4: [5, 6], 8: [9, 10, 11, 12, 13, 14, 15], 17: [18] }; // 달 may become 닭
const JUNG_MORE = { 8: [9, 10, 11], 13: [14, 15, 16], 18: [19] }; // 고 may become 과
const syl = (i, m, f) => String.fromCharCode(HANGUL + (i * 21 + m) * 28 + f);
const initialIs = i => c => c >= HANGUL && c <= HANGUL_END && Math.floor((c - HANGUL) / 588) === i;

function hangulPartial(qc) {
  const last = qc.charCodeAt(qc.length - 1);
  const head = qc.slice(0, -1);
  if (last >= 0x3131 && last <= 0x314e) { // a lone consonant: the next syllable's first letter
    const i = CHO.indexOf(qc[qc.length - 1]);
    return i < 0 ? null : [{ head, next: initialIs(i), si: String.fromCharCode(0x100 + i) }];
  }
  if (last < HANGUL || last > HANGUL_END) return null;
  const n = last - HANGUL;
  const i = Math.floor(n / 588), m = Math.floor((n % 588) / 28), f = n % 28;
  const out = [];
  const fs = JONG_MORE[f]; // a few whole strings: plain includes
  if (fs) out.push({ any: fs.map(x => head + syl(i, m, x)) });
  // (with an empty head an open syllable is checked against each word's first
  // letter only: e.sim, see matchHow)
  if (f === 0) {
    const ms = [m].concat(JUNG_MORE[m] || []);
    return [{ head, next: c => c >= HANGUL && c <= HANGUL_END && Math.floor((c - HANGUL) / 588) === i && ms.indexOf(Math.floor(((c - HANGUL) % 588) / 28)) >= 0, sim: ms.map(x => String.fromCharCode(0x100 + i * 21 + x)) }];
  }
  const split = JONG_SPLIT[f];
  const keep = split ? split[0] : 0;
  const nextI = CHO.indexOf(split ? split[1] : JONG[f]);
  if (nextI >= 0) out.push({ head: head + syl(i, m, keep), next: initialIs(nextI) });
  return out.length ? out : null;
}

// Japanese: romaji still in the box after kana (ヘr, エイk, ドラg). Complete
// syllables are turned into kana, a trailing consonant must start the next kana.
const KANA_ROWS = [
  ['', 'アイウエオ'], ['k', 'カキクケコ'], ['g', 'ガギグゲゴ'], ['s', 'サシスセソ'], ['z', 'ザジズゼゾ'],
  ['t', 'タチツテト'], ['d', 'ダヂヅデド'], ['n', 'ナニヌネノ'], ['h', 'ハヒフヘホ'], ['b', 'バビブベボ'],
  ['p', 'パピプペポ'], ['m', 'マミムメモ'], ['y', 'ヤ ユ ヨ'], ['r', 'ラリルレロ'], ['w', 'ワ   ヲ'],
];
const ROMAJI = { shi: 'シ', chi: 'チ', tsu: 'ツ', fu: 'フ', ji: 'ジ', nn: 'ン', vu: 'ヴ' }; // romaji → kana (small kana already big)
const KANA_SPELL = { ン: ['n'], ヴ: ['v'], シ: ['sh'], チ: ['ch', 'c'], ツ: ['ts'], フ: ['f'], ジ: ['j'] }; // kana → extra starts
for (const [c, row] of KANA_ROWS) {
  for (let v = 0; v < 5; v++) {
    const k = row[v];
    if (k === ' ') continue;
    ROMAJI[c + 'aiueo'[v]] = ROMAJI[c + 'aiueo'[v]] || k;
    (KANA_SPELL[k] = KANA_SPELL[k] || []).push(c || 'aiueo'[v]);
    if (v === 1 && c && c !== 'y' && c !== 'w') {
      KANA_SPELL[k].push(c + 'y');
      ROMAJI[c + 'ya'] = k + 'ヤ'; ROMAJI[c + 'yu'] = k + 'ユ'; ROMAJI[c + 'yo'] = k + 'ヨ';
    }
  }
}
for (const [p, k] of [['sh', 'シ'], ['ch', 'チ'], ['j', 'ジ']]) { ROMAJI[p + 'a'] = k + 'ヤ'; ROMAJI[p + 'u'] = k + 'ユ'; ROMAJI[p + 'o'] = k + 'ヨ'; }
ROMAJI.si = 'シ'; ROMAJI.ti = 'チ'; ROMAJI.tu = 'ツ'; ROMAJI.hu = 'フ'; ROMAJI.zi = 'ジ';
const KANA_STARTS = [].concat(...Object.values(KANA_SPELL));
const isKana = c => c >= 0x30a1 && c <= 0x30fc;
const TRAILING_LATIN = /[a-z]{1,4}$/;

function kanaPartial(qc) {
  const m = TRAILING_LATIN.exec(qc);
  if (!m || m.index === 0 || !isKana(qc.charCodeAt(m.index - 1))) return null;
  let head = qc.slice(0, m.index);
  const r = m[0];
  let i = 0;
  while (i < r.length) {
    const c = r[i];
    if (c === r[i + 1] && c !== 'n' && 'aiueo'.indexOf(c) < 0) { head += 'ツ'; i += 1; continue; } // kk → ッ
    if (c === 'n' && i + 1 < r.length && 'aiueoy'.indexOf(r[i + 1]) < 0) { head += 'ン'; i += 1; continue; }
    const k = ROMAJI[r.slice(i, i + 3)] || ROMAJI[r.slice(i, i + 2)] || ROMAJI[c];
    if (!k) break;
    head += k;
    i += ROMAJI[r.slice(i, i + 3)] ? 3 : ROMAJI[r.slice(i, i + 2)] ? 2 : 1;
  }
  const rest = r.slice(i);
  const starts = x => x.startsWith(rest) || rest.startsWith(x);
  // leftover consonant(s): the next kana must start with them; when no kana
  // can (x, l, q: small-kana keys or a slip), only the kana typed so far count
  if (!rest || !KANA_STARTS.some(starts)) return [{ head, next: null }];
  const spelled = c => { const sp = KANA_SPELL[String.fromCharCode(c)]; return !!sp && sp.some(starts); };
  // ッ (folded to ツ) is typed by doubling the next consonant: フェニk → フェニック
  const sokuon = rest.length === 1 && rest !== 'n';
  return [{ head, next: (c, c2) => spelled(c) || (sokuon && c === 0x30c4 && spelled(c2)) }];
}

// Kana keyboard (flick): ゛ ゜ come after the kana, so マク is on its way to マグ.
const VOICE_BASE = 'カキクケコサシスセソタチツテトハヒフヘホウ';
const VOICED = 'ガギグゲゴザジズゼゾダヂヅデドバビブベボヴ';
const HALF = { ハ: 'パ', ヒ: 'ピ', フ: 'プ', ヘ: 'ペ', ホ: 'ポ' };
function voicePartial(qc) {
  const ch = qc[qc.length - 1];
  const j = VOICE_BASE.indexOf(ch);
  if (j < 0) return null;
  const head = qc.slice(0, -1);
  const any = [head + VOICED[j]];
  if (HALF[ch]) any.push(head + HALF[ch]);
  return [{ any }];
}

// Prefix patterns for the end of a query ([{head, next}] or null).
function partialOf(qc) {
  if (!qc) return null;
  const last = qc.charCodeAt(qc.length - 1);
  if (last >= 0x3131 && last <= 0x318e || last >= HANGUL && last <= HANGUL_END) return hangulPartial(qc);
  if (last < 128) return kanaPartial(qc);
  if (isKana(last)) return voicePartial(qc);
  return null;
}

// `s` contains head followed by a char that passes next (or one of `any`).
// wordStart: only where a word of `s` starts (after \u0001). Patterns with an
// empty head are not checked here but on e.si / e.sim. (The head is searched without
// the \u0001 and the char before is checked: a needle starting with \u0001 is
// slow, every word in tokStr starts with one.)
function hasPartial(s, pats) {
  for (const p of pats) {
    if (p.any) {
      for (const x of p.any) {
        for (let i = s.indexOf(x); i >= 0; i = s.indexOf(x, i + 1)) if (!p.wordStart || s.charCodeAt(i - 1) === 1) return true;
      }
      continue;
    }
    if (!p.head) continue; // checked on e.si / e.sim in matchHow
    for (let i = s.indexOf(p.head); i >= 0; i = s.indexOf(p.head, i + 1)) {
      if (p.wordStart && s.charCodeAt(i - 1) !== 1) continue;
      const j = i + p.head.length;
      if (!p.next || p.next(s.charCodeAt(j), s.charCodeAt(j + 1))) return true;
    }
  }
  return false;
}

// English typed with a Russian keyboard layout: пщд = gol. Only the Cyrillic
// keys that sit on Latin letters (х ъ ж э б ю are punctuation keys there, so a
// word with them is real Russian). Ukrainian і is the s key. (The other way,
// lhfrjy = дракон, was tried on the 2026-12-07 data: it found mostly
// coincidences, so it is left out.)
const RU = 'йцукенгшщзфывапролдячсмитьі';
const EN = 'qwertyuiopasdfghjklzxcvbnms';
const ON_LETTER_KEYS = /^[йцукенгшщзфывапролдячсмитьі]+$/;
export function swapLayout(value) {
  const s = fold(value).split(SEP).join(' ').trim(); // fold: ё → е
  if (!s || !ON_LETTER_KEYS.test(s.split(' ').join(''))) return null;
  let out = '';
  for (let i = 0; i < s.length; i++) out += s[i] === ' ' ? ' ' : EN[RU.indexOf(s[i])];
  return out;
}

// ---- alias lists ---------------------------------------------------------

let lists = [];          // loaded alias files
let listsVersion = 0;    // bumps when lists change, so caches rebuild
const entryCache = new Map();

export function setAliasLists(next) {
  lists = (next || []).filter(l => l && (l.n || l.w));
  listsVersion += 1;
  entryCache.clear();
  vocabCache = null;
}
export const getAliasVersion = () => listsVersion;
export const hasAliasLists = () => lists.length > 0;

function aliasesFor(lowerName) {
  const out = [];
  for (const l of lists) {
    const a = l.n && l.n[lowerName];
    if (a) for (const x of a) out.push(x);
  }
  return out;
}

function wordAliases(word) {
  const out = [];
  for (const l of lists) {
    const a = l.w && l.w[word];
    if (a) for (const x of a) out.push(x);
  }
  return out;
}

// Where a query that is only a composing syllable (ㅂ, 브) may start: the first
// letter of the name, each alias and each word, as Korean initial (si) and
// initial+vowel (sim) codes, so a keystroke is a native includes.
function hangulStarts(words) {
  let si = '', sim = '';
  for (const w of words) {
    const c = w.charCodeAt(0);
    if (c >= HANGUL && c <= HANGUL_END) {
      const n = Math.floor((c - HANGUL) / 28);
      si += String.fromCharCode(0x100 + Math.floor(n / 21));
      sim += String.fromCharCode(0x100 + n);
    }
  }
  return { si, sim };
}

// Everything a name can be found by, prepared once.
function entryFor(name) {
  const key = String(name == null ? '' : name);
  let e = entryCache.get(key);
  if (e) return e;
  const lowerName = key.toLowerCase().trim();
  const nameTokens = tokens(key);
  const aliasNames = aliasesFor(lowerName);
  const aliasKeys = aliasNames.map(compact).filter(Boolean);
  const toks = nameTokens.slice();
  for (const a of aliasNames) for (const t of tokens(a)) toks.push(t);
  for (const t of nameTokens) for (const w of wordAliases(t)) for (const x of tokens(w)) toks.push(x);
  const nameKey = compact(key);
  e = {
    nameKey,
    aliasKeys,
    toks,
    // all words in one string, each preceded by \u0001: one native `includes`
    // finds a word prefix, instead of a loop per word (the hot path on Hermes)
    tokStr: '\u0001' + toks.join('\u0001'),
    initials: nameTokens.map(t => t[0] || '').join(''),
    ...hangulStarts([nameKey, ...aliasKeys, ...toks]),
    firsts: toks.map(t => t[0]).join(''), // first letter of each word (compound check)
  };
  if (entryCache.size > 50000) entryCache.clear();
  entryCache.set(key, e);
  return e;
}

// ---- matching --------------------------------------------------------------

// Filler words skipped when matching several words ("dragón de las sombras").
const STOP = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'le', 'les', 'du', 'des', 'der', 'die', 'das', 'the', 'of', 'a', 'an', 'y', 'e', 'et', 'und', 'и', 'в', 'из', 'da', 'do', 'dos', 'das', 'di']);

// How a query was understood, prepared once per keystroke (the last one is
// cached, because a list filter calls matchHow once per item with the same text).
let lastRaw = null;
let lastPrepared = null;
export function prepareQuery(query) {
  const raw = String(query == null ? '' : query);
  if (raw === lastRaw) return lastPrepared;
  const qc = compact(raw);
  const all = tokens(raw);
  const content = all.length > 1 ? all.filter(t => !STOP.has(t)) : all;
  // word needles: "\u0001dragon"; plural fallback "sombras" -> "sombra"
  const needles = content.map(t => {
    const alts = ['\u0001' + t];
    if (t.length >= 5 && t.endsWith('s')) alts.push('\u0001' + t.slice(0, t.endsWith('es') && t.length >= 6 ? -2 : -1));
    return alts;
  });
  // the end of the query may be mid-input (부엉ㄴ, ヘr): prefix patterns for the
  // whole query (names/aliases) and for its last word (word lists)
  const fixes = tune.inputFixes !== 0;
  const partial = fixes ? partialOf(qc) : null;
  const lastTok = content.length ? content[content.length - 1] : '';
  // word lists match from the start of a word (\u0001), like the needles above
  const pw = partial && content.length > 1 ? partialOf(lastTok) : partial;
  const partialWord = pw && pw.map(p => ({ any: p.any, head: p.head, next: p.next, si: p.si, sim: p.sim, wordStart: true }));
  lastRaw = raw;
  // a query that is one composing syllable (브, ㅂ): checked on each word's first letter
  let partialStart = null;
  if (content.length === 1 && partial) for (const p of partial) if (!p.any && !p.head) partialStart = p;
  // Chinese/Japanese/Korean typed without spaces: may be several of an item's words in a row
  const cjk = fixes && qc.length >= 2 && qc.charCodeAt(0) >= 0x2e80;
  lastPrepared = { raw, qc, qt: content, needles, ascii: /^[a-z0-9]*$/.test(qc), partial, partialWord, partialStart, cjk, fixes };
  return lastPrepared;
}

const startsWith = (e, p) => {
  if (p.si) return e.si.includes(p.si);
  if (p.sim) for (const x of p.sim) if (e.sim.includes(x)) return true;
  return false;
};

// `s` from `pos` is a run of the item's words (any order) with the last one
// typed only partly: ゴムニワ = ゴム + ニワ(トリ), 綠閃 = 綠 + 閃(電). With a
// pattern `p` (the query was mid-input), the char after `s` must pass p.next.
function compound(toks, s, pos, p, depth) {
  const rest = s.length - pos;
  if (rest === 0) {
    if (!p || !p.next) return true;
    for (const t of toks) if (p.next(t.charCodeAt(0), t.charCodeAt(1))) return true;
    return false;
  }
  for (const t of toks) {
    if (t.length <= rest) {
      // a whole word, then the rest (a few levels at most)
      if (depth < 6 && s.startsWith(t, pos) && compound(toks, s, pos + t.length, p, depth + 1)) return true;
    } else if (pos > 0 && t.startsWith(s.slice(pos))) {
      // the last word, typed partly (pos > 0: a single word is matched elsewhere)
      if (!p || !p.next || p.next(t.charCodeAt(rest), t.charCodeAt(rest + 1))) return true;
    }
  }
  return false;
}

const hasWord = (e, alts) => {
  for (const a of alts) if (e.tokStr.includes(a)) return true;
  return false;
};

// Returns false, or how the name matched: 'name' | 'alias' | 'words' | 'initials'.
export function matchHow(name, query, { acronym = false } = {}) {
  const q = typeof query === 'object' && query && 'qc' in query ? query : prepareQuery(query);
  if (!q.qc) return 'name';
  if (name == null || name === '') return false;
  const e = entryFor(name);
  if (e.nameKey.includes(q.qc)) return 'name';
  for (const k of e.aliasKeys) if (k.includes(q.qc)) return 'alias';
  if (q.needles.length > 1) {
    let all = true;
    for (const alts of q.needles) if (!hasWord(e, alts)) { all = false; break; }
    if (all) return 'words';
  } else if (q.needles.length === 1 && (q.qt[0].length >= 2 || q.qt[0].charCodeAt(0) >= (q.fixes === false ? 0x2e80 : 128))) {
    // (one Chinese/Japanese/Korean character is already a word: 龍, 氷; one
    // Cyrillic/Arabic letter starts a word as one Latin letter does in a name)
    // single word: a translated word ("дракон", "gato") matches the name's words
    if (hasWord(e, q.needles[0])) return 'words';
  }
  if (q.partialStart && startsWith(e, q.partialStart)) return 'words';
  if (q.partial) {
    if (hasPartial(e.nameKey, q.partial)) return 'name';
    for (const k of e.aliasKeys) if (hasPartial(k, q.partial)) return 'alias';
  }
  if (q.partialWord) {
    // every other word whole, the last one mid-input
    let all = true;
    for (let i = 0; i < q.needles.length - 1; i++) if (!hasWord(e, q.needles[i])) { all = false; break; }
    if (all && hasPartial(e.tokStr, q.partialWord)) return 'words';
    if (all && q.needles.length > 1) { // last word only a composing syllable (사탕 오 → 옥수수)
      for (const p of q.partialWord) if (!p.any && !p.head && startsWith(e, p)) return 'words';
    }
  }
  if (q.cjk && e.firsts.indexOf(q.qc[0]) >= 0) {
    if (compound(e.toks, q.qc, 0, null, 0)) return 'words';
    if (q.partial) for (const p of q.partial) {
      if (p.any) { for (const x of p.any) if (compound(e.toks, x, 0, null, 0)) return 'words'; } else if (p.head && compound(e.toks, p.head, 0, p, 0)) return 'words';
    }
  }
  if (acronym && q.ascii && q.qc.length >= 2 && q.qc.length <= 6 && e.initials.includes(q.qc)) return 'initials';
  return false;
}

export const matchesItemName = (name, query, acronym = false) => matchHow(name, query, { acronym }) !== false;

// Turn what a player typed into the English catalogue name when it is exactly
// a known alias ("dragón de las sombras" → "shadow dragon"). Used where the
// search runs on the server (trade feed array-contains), so the query stays one.
export function resolveAlias(query, names) {
  const qc = compact(query);
  if (!qc) return null;
  for (const n of names || []) {
    const e = entryFor(n);
    if (e.nameKey === qc) return String(n);
    for (const k of e.aliasKeys) if (k === qc) return String(n);
  }
  return null;
}

// ---- did you mean ----------------------------------------------------------

// Damerau-Levenshtein (optimal string alignment) with an early exit above max.
export function editDistance(a, b, max) {
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > max) return max + 1;
  let prev2 = null;
  let prev = new Array(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    const cur = new Array(lb + 1);
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= lb; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[lb];
}

let vocabCache = null; // { namesRef, map: token -> [names] }

// ---- remote tuning ---------------------------------------------------------
// Every number the typo matching uses can be changed from the CDN config
// (`tune`), so accuracy can be adjusted without an app update.
const TUNE_DEFAULTS = {
  minLen: 3,        // shortest typed word that gets typo matching
  maxShort: 1,      // edits allowed for a word shorter than longLen
  maxLong: 2,       // edits allowed for a word of longLen or more
  longLen: 8,
  prefixCost: 0.5,  // extra cost when only the start of a word is compared
  transCost: 0.25,  // extra cost when the near word is a translation
  autoMinLen: 4,    // auto-correct only queries at least this long
  autoMax: 1.5,     // auto-correct only when the best match costs at most this
  autoGap: 0.5,     // ...and the next different word costs at least this much more
  autoTrans: 0,     // 1 = auto-correct to translated words too (0: only English item words)
  autoWords: 0,     // 1 = a multi-word query may be corrected through one of its words
  autoShort: 6,     // a query shorter than this is auto-corrected only for a missing/extra
                    // letter or swapped pair, not a changed letter ("dear" is not "bear")
  inputFixes: 1,    // 0 = off: half-typed Korean/Japanese, CJK without spaces, one non-Latin
                    // letter, Russian keyboard layout (the 2026-12-07 additions)
};
let tune = { ...TUNE_DEFAULTS };
export function setTuning(next) {
  const t = { ...TUNE_DEFAULTS };
  if (next && typeof next === 'object') {
    for (const k of Object.keys(TUNE_DEFAULTS)) {
      const v = Number(next[k]);
      if (next[k] != null && Number.isFinite(v) && v >= 0 && v <= 20) t[k] = v;
    }
  }
  tune = t;
  lastRaw = null; // the prepared query depends on inputFixes
}
export const getTuning = () => tune;

function vocabulary(names) {
  if (vocabCache && vocabCache.namesRef === names && vocabCache.version === listsVersion) return vocabCache.map;
  const map = new Map();
  for (const n of names) {
    const e = entryFor(n);
    const seen = new Set();
    for (const t of e.toks) {
      if (t.length < 3 || seen.has(t)) continue;
      seen.add(t);
      let arr = map.get(t);
      if (!arr) { arr = []; map.set(t, arr); }
      arr.push(n);
    }
    const whole = e.nameKey;
    if (whole.length >= 4 && !seen.has(whole)) {
      let arr = map.get(whole);
      if (!arr) { arr = []; map.set(whole, arr); }
      arr.push(n);
    }
  }
  vocabCache = { namesRef: names, version: listsVersion, map };
  return map;
}

// Catalogue names close to a query that found nothing, best first:
// [{ name, cost, tok }] where tok is the catalogue word that was close.
function scoreNames(query, names, { wholeOnly = false } = {}) {
  const q = prepareQuery(query);
  if (!names || !names.length || q.qc.length < tune.minLen) return [];
  const vocab = vocabulary(names);
  const words = q.qt.length ? q.qt.slice().sort((a, b) => b.length - a.length) : [q.qc];
  const scored = new Map(); // name -> {cost, tok}
  for (const w of wholeOnly ? [q.qc] : [q.qc, ...words]) {
    if (w.length < tune.minLen) continue;
    const max = w.length >= tune.longLen ? tune.maxLong : tune.maxShort;
    for (const [tok, list] of vocab) {
      if (Math.abs(tok.length - w.length) > max + 3) continue;
      // compare against the token, and its prefix of the same length (typed part)
      // (a prefix within `max` edits counts, at a small extra cost)
      const full = editDistance(w, tok, max);
      const pre = tok.length > w.length ? editDistance(w, tok.slice(0, w.length), max) : max + 1;
      if (full > max && pre > max) continue;
      const d = Math.min(full <= max ? full : Infinity, pre <= max ? pre + tune.prefixCost : Infinity);
      for (const n of list) {
        // a typo of the English word beats a typo of a translated word
        const english = entryFor(n).nameKey.includes(tok);
        const dd = english ? d : d + tune.transCost;
        const old = scored.get(n);
        if (old === undefined || dd < old.cost) scored.set(n, { cost: dd, tok, english });
      }
    }
    if (scored.size >= 12) break;
  }
  return [...scored.entries()].map(([name, v]) => ({ name, cost: v.cost, tok: v.tok, english: v.english }));
}

// Up to `limit` catalogue names close to a query that found nothing.
// `rank(name)` (optional) breaks ties, higher first (e.g. popularity/value).
export function suggestNames(query, names, { limit = 3, rank } = {}) {
  return scoreNames(query, names)
    .sort((a, b) => a.cost - b.cost || (rank ? rank(b.name) - rank(a.name) : 0) || String(a.name).length - String(b.name).length)
    .slice(0, limit)
    .map(x => x.name);
}

// True when a and b (or b's start) differ only by one replaced letter.
function oneChangedLetter(a, b) {
  const t = b.length > a.length ? b.slice(0, a.length) : b;
  if (t.length !== a.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== t[i]) diff += 1;
  return diff === 1;
}

// Auto-correct: when nothing matches the query but one catalogue word is
// clearly what was meant ("lighting" -> lightning, "budh" -> buddha), return the
// query to search with instead. { q, from, to } — `to` is null when the query
// is kept. The screen filters with `q` and shows "Showing results for <to>".
// Never changes a query that already finds something.
export function correctQuery(query, names, { enabled = true } = {}) {
  const raw = String(query == null ? '' : query);
  const keep = { q: raw, from: raw, to: null };
  if (!enabled || !names || !names.length) return keep;
  const q = prepareQuery(raw);
  const finds = query => { for (const n of names) if (matchHow(n, query, { acronym: true }) !== false) return true; return false; };
  // Russian keyboard layout: пщд is "gol" typed with the wrong layout
  const swapped = tune.inputFixes !== 0 ? swapLayout(raw) : null;
  if (swapped && compact(swapped).length >= 2) {
    if (finds(q)) return keep;
    // a real match, not only item initials (вав = dfd = Donut Flying Disc)
    // (no typo-correction of the swapped text: a real Russian word that finds
    // nothing would be "corrected" into a random English name: утиная → Enby Flag)
    for (const n of names) if (matchHow(n, swapped) !== false) return { q: swapped, from: raw, to: swapped };
    if (q.qc.length < tune.autoMinLen) return keep;
  } else {
    if (q.qc.length < tune.autoMinLen) return keep;
    if (finds(q)) return keep;
  }
  // several words: only the whole query may be corrected, unless tune.autoWords
  let scored = scoreNames(raw, names, { wholeOnly: q.qt.length > 1 && !tune.autoWords }).sort((a, b) => a.cost - b.cost);
  if (!tune.autoTrans) scored = scored.filter(x => x.english);
  if (q.qc.length < tune.autoShort) scored = scored.filter(x => !oneChangedLetter(q.qc, x.tok));
  if (!scored.length || scored[0].cost > tune.autoMax) return keep;
  const best = scored[0];
  const rival = scored.find(x => x.tok !== best.tok);
  if (rival && rival.cost - best.cost < tune.autoGap) return keep; // two different words fit: let the player pick
  // show the catalogue's own spelling: the whole name when the word was the whole name
  let to = best.tok;
  const whole = names.find(n => entryFor(n).nameKey === best.tok);
  if (whole) to = String(whole);
  return { q: to, from: raw, to };
}

// ---- telemetry term filter -------------------------------------------------

// A search term safe to send to analytics: short, no digits, no contact/link
// shapes. Returns null when it must not be sent.
export function safeTerm(value) {
  const t = fold(value).replace(/\s+/g, ' ').trim();
  if (t.length < 2 || t.length > 30) return null;
  if (/[0-9@]/.test(t)) return null;
  if (/https?|www|\.com|\.net|\.gg|discord|tiktok|insta|snap|whats/.test(t)) return null;
  return t;
}

// Writing system of a search term, for analytics: `lang` is the page/app
// language, which says nothing about a Korean visitor on an English page.
export function scriptOf(value) {
  const s = String(value || '');
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) continue;
    if (c >= 0x0400 && c <= 0x04ff) return 'cyrillic';
    if (c >= 0x0600 && c <= 0x06ff) return 'arabic';
    if ((c >= 0xac00 && c <= 0xd7a3) || (c >= 0x3131 && c <= 0x318e)) return 'korean';
    if (c >= 0x3040 && c <= 0x30ff) return 'japanese';
    if (c >= 0x4e00 && c <= 0x9fff) return 'chinese';
    if (c >= 0x0e00 && c <= 0x0e7f) return 'thai';
    if (c >= 0x0900 && c <= 0x097f) return 'devanagari';
    if (c >= 0x00c0 && c <= 0x024f) continue; // accented Latin
    if (c >= 0x1e00 && c <= 0x1eff) continue; // Vietnamese
    return 'other';
  }
  return /[a-z]/i.test(s) ? 'latin' : 'other';
}

// matchHow as it was before the 2026-12-07 input fixes (telemetry only: tells
// a pick that was found only thanks to them).
function matchHowStrict(name, query) {
  const saved = tune;
  tune = { ...tune, inputFixes: 0 };
  lastRaw = null;
  try { return matchHow(name, query); } finally { tune = saved; lastRaw = null; }
}

// ---- search telemetry (apps and websites) ------------------------------------
// One logic for every screen, so app and web data mean the same thing:
//   search_hit {screen, lang, script}  a settled search that shows something
//       (no term: it only counts searches, so a miss rate per script is
//       misses / (misses + hits)). `log.hit` false switches it off.
//   search_miss {term, screen, lang, script}  the player settled on a term that shows
//       nothing. Typing is collapsed: "lighti" -> "lighting" sends one miss,
//       sent after `log.idleMs` without typing, when an unrelated term starts,
//       or on flush() (page hidden / screen left).
//   search_pick {term, item, via, screen, lang, script}  the player took an item:
//       via auto       from auto-corrected results (term = what was typed)
//           suggestion / popular  from the empty-state chips
//           retype     after a miss, within `log.pickWindowMs`
//           alias / words  found straight away through a local name
//           typing     found only thanks to the input fixes (half-typed Korean /
//                      Japanese, CJK without spaces, one non-Latin letter)
// Terms pass safeTerm (no digits, links, contact shapes). `log.miss` /
// `log.pick` false switch an event off; `log.sample` (0–1) samples both.
export function createSearchTelemetry({ send, lang = () => 'en', config = () => null, now = () => Date.now() }) {
  const held = new Map();     // screen -> { term, count, timer }
  const lastSent = new Map(); // screen -> last miss term sent (no repeats)
  let lastMiss = null;        // { term, at, screen }
  let lastFix = null;         // { term, to, at, screen }
  const log = () => ((config() || {}).log || {});
  const sampled = () => {
    const s = Number(log().sample ?? 1);
    return s >= 1 || Math.random() < s;
  };
  const emit = (event, params) => {
    try { send(event, params); } catch (_) { /* analytics never breaks search */ }
  };
  const settle = (screen, report) => {
    const h = held.get(screen);
    if (!h) return;
    clearTimeout(h.timer);
    held.delete(screen);
    if (!report) return;
    if (h.count > 0) {
      if (log().hit !== false && sampled()) emit('search_hit', { screen, lang: lang(), script: scriptOf(h.term) });
      return;
    }
    lastMiss = { term: h.term, at: now(), screen };
    if (lastSent.get(screen) === h.term) return;
    lastSent.set(screen, h.term);
    if (log().miss === false || !sampled()) return;
    emit('search_miss', { term: h.term, screen, lang: lang(), script: scriptOf(h.term) });
  };
  return {
    // Every time a search box's results change. `count` = items shown,
    // `fixedTo` = the auto-correction shown (or null).
    results(screen, query, count, fixedTo) {
      const term = safeTerm(query);
      if (!term) { settle(screen, true); lastSent.delete(screen); return; }
      if (fixedTo) lastFix = { term, to: fixedTo, at: now(), screen };
      const h = held.get(screen);
      if (h && h.term !== term) {
        const related = term.startsWith(h.term) || h.term.startsWith(term);
        if (!related) settle(screen, true);
        else {
          clearTimeout(h.timer);
          held.delete(screen);
          // "budh" (nothing) fixed by deleting to "bud" (found): remember the typo
          if (h.count === 0 && count > 0) lastMiss = { term: h.term, at: now(), screen };
        }
      } else if (h) {
        clearTimeout(h.timer);
        held.delete(screen);
      }
      const idle = Number(log().idleMs) || 2500;
      held.set(screen, { term, count, timer: setTimeout(() => settle(screen, true), idle) });
    },
    // The player opened / added an item while a search was typed.
    pick(screen, item, query, via) {
      if (log().pick === false) return;
      const name = String(item || '').slice(0, 100);
      if (!name) return;
      const typed = safeTerm(query);
      const h = held.get(screen);
      if (h) {
        clearTimeout(h.timer);
        held.delete(screen);
        // the search ended in a pick: still count it as a search that found something
        if (h.count > 0 && log().hit !== false && sampled()) emit('search_hit', { screen, lang: lang(), script: scriptOf(h.term) });
      }
      const windowMs = Number(log().pickWindowMs) || 90000;
      const t = now();
      let term = null;
      let how = via || null;
      if (how === 'suggestion' || how === 'popular') term = typed;
      else if (lastFix && lastFix.screen === screen && typed && lastFix.term === typed && t - lastFix.at <= windowMs) { term = typed; how = 'auto'; }
      else if (lastMiss && lastMiss.screen === screen && t - lastMiss.at <= windowMs) { term = lastMiss.term; how = 'retype'; }
      else if (typed) {
        const m = matchHow(name, query);
        if (m && matchHowStrict(name, query) === false) { term = typed; how = 'typing'; }
        else if (m === 'alias' || m === 'words') { term = typed; how = m; }
      }
      lastMiss = null;
      if (!term || !sampled()) return;
      emit('search_pick', { term, item: name, via: how, screen, lang: lang(), script: scriptOf(term) });
    },
    // Page hidden / screen closed: send what is held.
    flush() { for (const screen of [...held.keys()]) settle(screen, true); },
  };
}
