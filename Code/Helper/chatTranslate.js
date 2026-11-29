// Chat translation network call (ported from the MM2 app, 2026-11-27). Used only by
// Code/ChatScreen/translation/translationStore.js.
//
// Goes ONLY through the translateMessages Cloud Function (functions/
// translateMessages.js): Gemini, the daily limits counted per player on the
// server, every translation cached there for 30 days. No Google Translate and
// no RTDB /api key in this build (owner decision 2026-11-26).
//
// Item names are swapped for placeholders before sending and put back after,
// so pet names (Shadow Dragon, Frost Dragon…) don't come back translated.
import { FRUIT_KEYWORDS } from './filter';

const TRANSLATE_FN_URL = 'https://us-central1-adoptme-7b50c.cloudfunctions.net/translateMessages';
// +25 more after a rewarded ad (2026-11-29; same module on the server).
const UNLOCK_FN_URL = 'https://us-central1-adoptme-7b50c.cloudfunctions.net/unlockTranslations';
const TIMEOUT_MS = 20000; // a cold start of the function can take ~5 s
export const MAX_BATCH = 20; // server MAX_TEXTS
export const MAX_TEXT_CHARS = 2000; // server MAX_TEXT_CHARS
export const MAX_BATCH_CHARS = 8000; // server MAX_TOTAL_CHARS

const KEYWORD_RES = FRUIT_KEYWORDS.map((word, index) => ({
  re: new RegExp(`\\b${word}\\b`, 'gi'),
  placeholder: `__FRUIT_${index}__`,
  word,
}));

export const maskItemNames = (text) => {
  const placeholders = {};
  let masked = String(text);
  KEYWORD_RES.forEach(({ re, placeholder, word }) => {
    if (re.test(masked)) {
      re.lastIndex = 0;
      masked = masked.replace(re, placeholder);
      placeholders[placeholder] = word;
    }
    re.lastIndex = 0;
  });
  return { masked, placeholders };
};

export const unmaskItemNames = (translated, placeholders) => {
  let out = translated;
  Object.entries(placeholders).forEach(([placeholder, word]) => {
    out = out.split(placeholder).join(word);
  });
  return out;
};

// The free allowance from a server reply; null when it has none (Pro, or a
// server from before the rewarded unlocks).
export const parseQuota = (json) => {
  if (!json || json.unlimited === true || typeof json.unlockAmount !== 'number') return null;
  const num = (v) => (typeof v === 'number' && v >= 0 ? v : 0);
  return {
    free: num(json.free),
    remaining: num(json.remaining),
    limit: num(json.limit),
    canUnlock: json.canUnlock === true,
    unlockAmount: num(json.unlockAmount),
    unlocksLeft: num(json.unlocksLeft),
  };
};

const parseItems = (json, masks) => {
  const tr = Array.isArray(json?.translations) ? json.translations : [];
  const same = Array.isArray(json?.same) ? json.same : [];
  const from = Array.isArray(json?.from) ? json.from : [];
  return masks.map((m, i) => (typeof tr[i] === 'string'
    ? { t: unmaskItemNames(tr[i], m.placeholders), same: same[i] === true, from: typeof from[i] === 'string' ? from[i] : null }
    : null));
};

/**
 * Translate up to MAX_BATCH chat messages into `targetLang`. Never throws.
 * @returns {Promise<{
 *   status: 'ok' | 'limit' | 'failed',
 *   items: Array<{ t: string, same: boolean, from: string|null } | null>,
 *   remaining?: number|null, unlimited?: boolean,
 *   quota?: { remaining, limit, canUnlock, unlockAmount, unlocksLeft } | null
 * }>}  items is in the same order as `texts` (null = not translated).
 * `quota` is the free allowance the server reported (null for Pro / an
 * older server without rewarded unlocks).
 */
// `srcs` (optional): the screen each text came from, for the server's usage
// stats (translate_stats). Same order as `texts`.
export async function translateBatch(texts, targetLang, srcs) {
  const none = { status: 'failed', items: texts.map(() => null) };
  if (!texts.length || !targetLang) return none;
  // Required here, not at the top: keeps this module loadable in Jest
  // without the native auth module.
  const { getAuth, getIdToken } = require('@react-native-firebase/auth');
  const user = getAuth().currentUser;
  if (!user) return none;

  const masks = texts.map(maskItemNames);
  const send = async (forceRefresh) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      return await fetch(TRANSLATE_FN_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${await getIdToken(user, forceRefresh)}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ q: masks.map((m) => m.masked), target: targetLang, ...(srcs ? { src: srcs } : {}) }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    let res = await send(false);
    if (res.status === 401) res = await send(true);
    if (res.status === 429) {
      const json = await res.json().catch(() => ({}));
      return {
        status: 'limit', items: parseItems(json, masks), remaining: 0, unlimited: json?.unlimited === true, quota: parseQuota(json),
      };
    }
    if (!res.ok) return none;
    const json = await res.json();
    return {
      status: 'ok',
      items: parseItems(json, masks),
      remaining: typeof json.remaining === 'number' ? json.remaining : null,
      unlimited: json.unlimited === true,
      quota: parseQuota(json),
    };
  } catch (err) {
    if (__DEV__) console.warn('translateMessages unreachable:', err?.message || err);
    return none;
  }
}

/**
 * After a rewarded ad's EARNED_REWARD: ask the server for 25 more today.
 * Never throws.
 * @returns {Promise<{ status: 'ok' | 'refused' | 'failed', why?: string, quota?: object|null }>}
 *   refused = the server said no (unlock_cap / too_soon / not_needed).
 */
export async function unlockTranslations() {
  const { getAuth, getIdToken } = require('@react-native-firebase/auth');
  const user = getAuth().currentUser;
  if (!user) return { status: 'failed' };
  const send = async (forceRefresh) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      return await fetch(UNLOCK_FN_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${await getIdToken(user, forceRefresh)}`, 'Content-Type': 'application/json' },
        body: '{}',
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    let res = await send(false);
    if (res.status === 401) res = await send(true);
    const json = await res.json().catch(() => ({}));
    if (res.ok && json?.ok === true) return { status: 'ok', quota: parseQuota(json) };
    if (res.status === 429) return { status: 'refused', why: String(json?.error || ''), quota: parseQuota(json) };
    return { status: 'failed' };
  } catch (err) {
    if (__DEV__) console.warn('unlockTranslations unreachable:', err?.message || err);
    return { status: 'failed' };
  }
}
