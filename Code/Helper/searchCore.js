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

// Folded, with spaces and punctuation removed: "T-Rex" == "t rex" == "trex".
export const compact = value => fold(value).split(SEP).join('');
export const tokens = value => fold(value).split(SEP).filter(Boolean);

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
  e = {
    nameKey: compact(key),
    aliasKeys,
    toks,
    // all words in one string, each preceded by \u0001: one native `includes`
    // finds a word prefix, instead of a loop per word (the hot path on Hermes)
    tokStr: '\u0001' + toks.join('\u0001'),
    initials: nameTokens.map(t => t[0] || '').join(''),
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
  lastRaw = raw;
  lastPrepared = { raw, qc, qt: content, needles, ascii: /^[a-z0-9]*$/.test(qc) };
  return lastPrepared;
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
  } else if (q.needles.length === 1 && (q.qt[0].length >= 2 || q.qt[0].charCodeAt(0) >= 0x2e80)) {
    // (one Chinese/Japanese/Korean character is already a word: 龍, 氷)
    // single word: a translated word ("дракон", "gato") matches the name's words
    if (hasWord(e, q.needles[0])) return 'words';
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
  if (q.qc.length < tune.autoMinLen) return keep;
  for (const n of names) if (matchHow(n, q, { acronym: true }) !== false) return keep;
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

// ---- search telemetry (apps and websites) ------------------------------------
// One logic for every screen, so app and web data mean the same thing:
//   search_miss {term, screen, lang}  the player settled on a term that shows
//       nothing. Typing is collapsed: "lighti" -> "lighting" sends one miss,
//       sent after `log.idleMs` without typing, when an unrelated term starts,
//       or on flush() (page hidden / screen left).
//   search_pick {term, item, via, screen, lang}  the player took an item:
//       via auto       from auto-corrected results (term = what was typed)
//           suggestion / popular  from the empty-state chips
//           retype     after a miss, within `log.pickWindowMs`
//           alias / words  found straight away through a local name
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
    if (!report || h.count > 0) return;
    lastMiss = { term: h.term, at: now(), screen };
    if (lastSent.get(screen) === h.term) return;
    lastSent.set(screen, h.term);
    if (log().miss === false || !sampled()) return;
    emit('search_miss', { term: h.term, screen, lang: lang() });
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
      if (h) { clearTimeout(h.timer); held.delete(screen); }
      const windowMs = Number(log().pickWindowMs) || 90000;
      const t = now();
      let term = null;
      let how = via || null;
      if (how === 'suggestion' || how === 'popular') term = typed;
      else if (lastFix && lastFix.screen === screen && typed && lastFix.term === typed && t - lastFix.at <= windowMs) { term = typed; how = 'auto'; }
      else if (lastMiss && lastMiss.screen === screen && t - lastMiss.at <= windowMs) { term = lastMiss.term; how = 'retype'; }
      else if (typed) {
        const m = matchHow(name, query);
        if (m === 'alias' || m === 'words') { term = typed; how = m; }
      }
      lastMiss = null;
      if (!term || !sampled()) return;
      emit('search_pick', { term, item: name, via: how, screen, lang: lang() });
    },
    // Page hidden / screen closed: send what is held.
    flush() { for (const screen of [...held.keys()]) settle(screen, true); },
  };
}
