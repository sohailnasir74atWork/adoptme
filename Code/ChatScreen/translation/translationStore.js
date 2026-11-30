// One shared store for chat translations (2026-11-26), used by every chat
// bubble (TranslatableText) in community, group and private chat.
//
//   - Free players tap 🌐 on a bubble → request(text, { manual: true }).
//   - Pro players with auto-translate on: every other player's bubble asks
//     for its translation when it is drawn → request(text).
//   - Requests are batched (up to MAX_BATCH per call, 250 ms window) and
//     remembered for the app session, keyed by reader language + text, so a
//     message is never asked twice and repeats across screens are instant.
//   - The daily limit is the server's (translateMessages). When it answers
//     429 the store stops automatic requests until tomorrow (UTC) and taps
//     show the limit prompt instead.
//   - Rewarded unlocks (2026-11-29): free players get 25 a day; the limit
//     sheet (TranslateLimitSheet, in TranslationHost) offers a short ad for
//     25 more. unlockMore() asks the server after the ad's reward, clears the
//     limit and the sheet retries the message the player tapped.
//
// Settings (Pro, auto on/off, reader language) are pushed in by
// useTranslationSettings (TranslationHost) from LocalGlobelStats + i18n.
import { translateBatch, unlockTranslations, MAX_BATCH, MAX_TEXT_CHARS, MAX_BATCH_CHARS } from '../../Helper/chatTranslate';

const FLUSH_MS = 250;

const entries = new Map(); // key → { status: 'loading'|'done'|'failed'|'limit', t?, same?, from? }
const listeners = new Map(); // key → Set<fn>
const globalListeners = new Set(); // settings / limit / paywall
const queue = new Map(); // key → { text, manual } (waiting for the next flush)
let timer = null;

const settings = { isPro: false, auto: true, lang: 'en' };
let limitDay = null; // UTC day the server said "daily_limit"
// The server is the judge of Pro: the phone's isPro can be a stale saved
// value for a few seconds at launch (expired Pro). Once the server answers
// "not unlimited", auto-translate stays off for this app session.
let serverSaysFree = false;
let paywallRequests = 0;
// Free allowance from the last server reply ({ free, remaining, limit,
// canUnlock, unlockAmount, unlocksLeft }); null until one arrives, for Pro,
// and from a server without rewarded unlocks.
let quota = null;
// The limit sheet: { text, src } of the bubble that hit the limit, or null.
let sheet = null;

const utcDay = () => new Date().toISOString().slice(0, 10);
const keyOf = (text, lang = settings.lang) => `${lang}\n${text}`;
const emit = (key) => (listeners.get(key) || []).forEach((fn) => fn());
const emitGlobal = () => globalListeners.forEach((fn) => fn());

// Worth translating: has letters (any script) and fits the server limits.
export const isTranslatable = (text) =>
  typeof text === 'string' && text.trim().length >= 2 && text.length <= MAX_TEXT_CHARS
  // Latin, Greek…Indic, CJK/kana/Hangul; not emoji (surrogate pairs D800–DFFF).
  && /[A-Za-zÀ-ɏͰ-῿぀-퟿豈-￯]/.test(text);

export const getSettings = () => settings;
export const isAutoOn = () => settings.isPro && settings.auto && !serverSaysFree;
export const limitReachedToday = () => limitDay === utcDay();

export function setSettings(next) {
  const changed = Object.keys(next).some((k) => settings[k] !== next[k]);
  if (!changed) return;
  Object.assign(settings, next);
  emitGlobal();
}

export const getEntry = (text) => entries.get(keyOf(text));

export function subscribe(text, fn) {
  const key = keyOf(text);
  if (!listeners.has(key)) listeners.set(key, new Set());
  listeners.get(key).add(fn);
  return () => {
    const set = listeners.get(key);
    if (!set) return;
    set.delete(fn);
    if (!set.size) listeners.delete(key);
  };
}

export function subscribeGlobal(fn) {
  globalListeners.add(fn);
  return () => globalListeners.delete(fn);
}

// Ask the paywall host (TranslationHost) to open the Pro offer.
export function openPaywall() {
  paywallRequests += 1;
  emitGlobal();
}
export const getPaywallRequests = () => paywallRequests;

export const getQuota = () => quota;
export const getSheet = () => sheet;

// Ask TranslationHost to show the limit sheet for this bubble.
export function openLimitSheet(text, src) {
  sheet = { text, src };
  emitGlobal();
}
export function closeLimitSheet() {
  if (!sheet) return;
  sheet = null;
  emitGlobal();
}

/**
 * After the rewarded ad's reward: ask the server for 25 more.
 * → 'ok' (limit lifted for now) | 'unlock_cap' | 'too_soon' | 'not_needed' | 'failed'
 */
export async function unlockMore() {
  const r = await unlockTranslations();
  if (r.quota) quota = r.quota;
  if (r.status === 'ok' || (r.status === 'refused' && r.why === 'not_needed')) {
    // not_needed: the server still has 25+ for today (e.g. a second phone
    // already unlocked), so trying again is right too.
    limitDay = null;
    emitGlobal();
    return 'ok';
  }
  emitGlobal();
  return r.status === 'refused' && r.why ? r.why : 'failed';
}


// Cost guard (2026-11-28 audit): automatic translation used to send every
// bubble to Gemini, even English text for an English reader (Gemini then
// answered "same" after being paid). For an English reader, an ASCII-only
// text that reads as English is skipped in auto mode; the 🌐 tap still works.
// 2026-11-30: real English chat often has emoji, iPhone curly quotes (I’m),
// "…" or dashes, which made the old ASCII-only test fail and sent it to Gemini
// anyway (staff/Pro auto mode). Normalise those first, ignore emoji/symbols,
// then look for a common English or trading word.
const EN_WORDS = /\b(the|an|and|or|but|so|if|is|are|was|were|be|been|am|you|ur|it|its|to|of|for|in|on|at|with|from|by|my|me|i|we|us|they|them|he|she|his|her|your|yours|this|that|these|those|what|how|who|why|when|where|which|have|has|had|do|does|did|can|could|will|would|should|not|no|yes|yeah|yep|nope|ok|okay|hi|hey|hello|bye|thanks|thank|thx|ty|tysm|lol|lmao|omg|idk|ngl|tbh|btw|fr|rn|pls|plz|please|sorry|trade|trades|trading|traded|trader|want|wants|need|needs|got|get|give|take|anyone|any|someone|some|all|offer|offers|value|values|worth|good|bad|nice|cool|bro|sis|sure|gg|im|ive|id|ill|dont|cant|wont|didnt|isnt|its|thats|whats|lets|just|like|love|really|very|too|also|only|still|now|then|here|there|more|less|much|many|one|two|new|old|win|lose|fair|lf|ft|wfl|dm|dms|add|join|pet|pets|neon|mega|legendary|rare|fly|ride|potion|potions|godly|ancient|chroma|fruit|fruits|perm|stock|gamepass|server|account|game|play|playing|chat|group|mod|mods|admin|ban|banned|muted)\b/i;
const looksLikeEnglish = (text) => {
  const s = String(text || '')
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[–—―]/g, '-')
    .replace(/…/g, '...')
    .replace(/ /g, ' ')
    // emoji, pictographs, flags, variation selectors, joiners, other symbols
    .replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}‍︎️⃣]|\p{So}|\p{Sk}/gu, '');
  if (!/^[\x00-\x7F]*$/.test(s)) return false; // accents or other scripts: not English
  if (!/[a-z]/i.test(s)) return true; // only numbers/punctuation once emoji are gone
  const w = s.replace(/'/g, '');
  // Stretched words ("okayyy", "tysmm") match once repeated letters collapse.
  return EN_WORDS.test(w) || EN_WORDS.test(w.replace(/([a-z])\1+/gi, '$1'));
};
export const _looksLikeEnglish = looksLikeEnglish; // tests

/**
 * Queue `text` for translation into the reader's language.
 * Returns false when nothing was queued (already known, not translatable,
 * or the daily limit is reached — the caller shows the limit prompt).
 */
// `src` names the screen (community_chat, reviews, comments…) for the
// server's usage stats.
export function request(text, { manual = false, src } = {}) {
  if (!isTranslatable(text)) return false;
  const key = keyOf(text);
  const cur = entries.get(key);
  if (cur && (cur.status === 'loading' || cur.status === 'done')) return true;
  if (limitReachedToday()) {
    if (manual) entries.set(key, { status: 'limit' });
    emit(key);
    return false;
  }
  if (!manual && !isAutoOn()) return false;
  if (!manual && /^en\b/i.test(String(settings.lang || 'en')) && looksLikeEnglish(text)) {
    if (!cur) { entries.set(key, { status: 'skip' }); emit(key); }
    return false;
  }
  entries.set(key, { status: 'loading', manual });
  emit(key);
  queue.set(key, { text, manual, src });
  if (!timer) timer = setTimeout(flush, FLUSH_MS);
  return true;
}

async function flush() {
  timer = null;
  if (!queue.size) return;
  // Take one batch within the server's count and size limits.
  const batch = [];
  let chars = 0;
  for (const [key, q] of queue) {
    if (batch.length >= MAX_BATCH || chars + q.text.length > MAX_BATCH_CHARS) break;
    batch.push([key, q.text, q.manual, q.src || 'other']);
    chars += q.text.length;
  }
  batch.forEach(([key]) => queue.delete(key));
  if (queue.size) timer = setTimeout(flush, FLUSH_MS);

  const lang = settings.lang;
  const r = await translateBatch(batch.map(([, text]) => text), lang, batch.map((b) => b[3]));
  if (r.quota) { quota = r.quota; emitGlobal(); }

  if ((r.status === 'ok' || r.status === 'limit') && r.unlimited === false && !serverSaysFree) {
    serverSaysFree = true;
    // Drop automatic requests still waiting; taps stay queued.
    for (const [key, q] of queue) {
      if (!q.manual) { queue.delete(key); entries.delete(key); emit(key); }
    }
    emitGlobal();
  }
  if (r.status === 'limit') {
    limitDay = utcDay();
    // Anything still waiting would only hit the limit too.
    for (const key of queue.keys()) { entries.set(key, { status: 'limit' }); emit(key); }
    queue.clear();
    emitGlobal();
  }
  batch.forEach(([key, , manual], i) => {
    const item = r.items[i];
    if (item) entries.set(key, { status: 'done', t: item.t, same: item.same, from: item.from });
    else entries.set(key, { status: r.status === 'limit' ? 'limit' : 'failed', manual });
    emit(key);
  });
}

// What a Watch-ad tap ends in. → { retry: true } (unlocked: close and
// translate the tapped message) or { msg } (stay open; msg null = the body
// already says it, e.g. today's unlocks are used up).
export const unlockOutcome = (adResult, unlockResult) => {
  if (adResult === 'unavailable') return { msg: 'chat.tr.unlock_no_ad' };
  if (adResult !== 'earned') return { msg: 'chat.tr.unlock_not_finished' };
  if (unlockResult === 'ok') return { retry: true };
  if (unlockResult === 'unlock_cap') return { msg: null };
  return { msg: 'chat.tr.unlock_failed' };
};

// Tests only.
export const _internal = {
  reset: () => {
    entries.clear(); listeners.clear(); globalListeners.clear(); queue.clear();
    if (timer) clearTimeout(timer);
    timer = null; limitDay = null; paywallRequests = 0; serverSaysFree = false;
    quota = null; sheet = null;
    Object.assign(settings, { isPro: false, auto: true, lang: 'en' });
  },
  flush,
  queueSize: () => queue.size,
};
