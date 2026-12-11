/**
 * petGuideHelper.js — the written guide + wiki facts for one pet, for the pet
 * detail screen (ValueHistoryModal, 2026-12-11).
 *
 * Same text as the adoptmevalues.app pet pages. Published by the Adopt Me data
 * run (DataFetching adoptme `npm run all` -> facts/app-guide.mjs) as one small
 * file per pet per language (~1.3 KB), so opening a pet costs one tiny Bunny
 * request, and nothing at all for 7 days after that (MMKV cache). No Firebase /
 * Supabase reads.
 *
 *   https://adoptme-gg-values.b-cdn.net/guide/<lang>/<slug>.json
 *     = { n, facts, summary, howToGet, neon, megaNeon, tips, faq, fb }
 *
 * facts: r release date, left date it left the game, ev event, lim limited,
 * st 'trade' | 'avail', price [{ c currency, n amount, s where, off }], eggs.
 * fb: true = this language had no up-to-date translation, text is English.
 */

const GUIDE_BASE = 'https://adoptme-gg-values.b-cdn.net/guide';

const GUIDE_LANGS = ['en', 'ar', 'de', 'es', 'fr', 'it', 'ja', 'ko', 'pl', 'pt', 'ru', 'tr', 'uk'];
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 24 * 60 * 60 * 1000;

let cache;
try {
  const { createMMKV } = require('react-native-mmkv');
  cache = createMMKV({ id: 'pet-guide-cache' });
} catch (e) {
  cache = { getString: () => undefined, set: () => {}, remove: () => {} };
}

// Must match slugify() in DataFetching/adoptme/facts/app-guide.mjs.
export const slugForPet = (name) =>
  String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

export const guideLang = (lng) => {
  const l = String(lng || 'en').toLowerCase().split(/[-_]/)[0];
  return GUIDE_LANGS.includes(l) ? l : 'en';
};

const memo = new Map();

const fetchJson = async (url) => {
  const res = await fetch(url);
  if (res.status === 404) return { miss: true };
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { data: await res.json() };
};

/**
 * The pet's guide in `lng` (English when that language has none).
 * Resolves to the guide object, or null when there is none for this pet or the
 * network failed with nothing cached — the screen then just hides those parts.
 */
export const loadPetGuide = async (name, lng) => {
  const slug = slugForPet(name);
  if (!slug) return null;
  const lang = guideLang(lng);
  const key = `${lang}/${slug}`;
  if (memo.has(key)) return memo.get(key);

  let stale = null;
  const cached = cache.getString(key);
  if (cached) {
    try {
      const { t, d } = JSON.parse(cached);
      if (Date.now() - t < (d ? TTL_MS : MISS_TTL_MS)) {
        memo.set(key, d);
        return d;
      }
      stale = d;
    } catch (e) {
      cache.remove(key);
    }
  }

  try {
    const r = await fetchJson(`${GUIDE_BASE}/${lang}/${encodeURIComponent(slug)}.json`);
    const d = r.miss ? null : r.data;
    cache.set(key, JSON.stringify({ t: Date.now(), d }));
    memo.set(key, d);
    return d;
  } catch (e) {
    // offline / CDN error: fall back to a stale copy below
  }
  return stale;
};
