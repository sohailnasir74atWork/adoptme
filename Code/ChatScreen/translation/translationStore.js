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
//
// Settings (Pro, auto on/off, reader language) are pushed in by
// useTranslationSettings (TranslationHost) from LocalGlobelStats + i18n.
import { translateBatch, MAX_BATCH, MAX_TEXT_CHARS, MAX_BATCH_CHARS } from '../../Helper/chatTranslate';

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

// Tests only.
export const _internal = {
  reset: () => {
    entries.clear(); listeners.clear(); globalListeners.clear(); queue.clear();
    if (timer) clearTimeout(timer);
    timer = null; limitDay = null; paywallRequests = 0; serverSaysFree = false;
    Object.assign(settings, { isPro: false, auto: true, lang: 'en' });
  },
  flush,
  queueSize: () => queue.size,
};
