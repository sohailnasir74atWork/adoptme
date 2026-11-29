/**
 * _pushLang — text for pushes to ONE player, in that player's language
 * (2026-11-29, owner: "native languages, English as the default").
 *
 * The app saves its language at RTDB users/{uid}/lang (Code/Helper/
 * pushLanguage.js). No value, or one we don't know → 'en', so a player on an
 * older build gets exactly the English text they got before.
 *
 * Cost: one tiny RTDB read per recipient (a few bytes; RTDB bills bandwidth),
 * done in parallel with the token read the sender already makes.
 *
 * Usage:
 *   const { langOf, makeT } = require('./_pushLang');
 *   const T = makeT({ title: { en: 'Join Request', de: 'Beitrittsanfrage', … } });
 *   const lang = await langOf(uid);
 *   T(lang, 'title', { name })   // '{name}' placeholders filled; missing language → English
 * Same file in the three apps; LANGS comes from _broadcastTopics.js.
 */
const admin = require('firebase-admin');
const { LANGS } = require('./_broadcastTopics');

/** Any value → a supported language code, else 'en'. ('pt-BR' → 'pt') */
const normLang = (l) => {
  const s = String(l || '');
  if (LANGS.includes(s)) return s;
  const base = s.split('-')[0];
  return LANGS.includes(base) ? base : 'en';
};

/** users/{uid}/lang → code. Never throws; English on any problem. */
async function langOf(uid, db) {
  if (!uid) return 'en';
  try {
    const snap = await (db || admin.database()).ref(`users/${uid}/lang`).once('value');
    return normLang(snap.val());
  } catch (_) {
    return 'en';
  }
}

/** Many players at once → Map(uid → code), reads in parallel batches of 50. */
async function langsOf(uids, db) {
  const out = new Map();
  const list = [...new Set((uids || []).filter(Boolean))];
  for (let i = 0; i < list.length; i += 50) {
    const part = list.slice(i, i + 50);
    const codes = await Promise.all(part.map((u) => langOf(u, db)));
    part.forEach((u, j) => out.set(u, codes[j]));
  }
  return out;
}

const fill = (s, vars) => String(s).replace(/\{(\w+)\}/g, (m, k) => (vars && vars[k] != null ? String(vars[k]) : m));

/**
 * table: { key: { en: '…', de: '…', … } } → T(lang, key, vars).
 * Looks up the exact code, then its base ('es-ES' → 'es'), then English.
 */
const makeT = (table) => (lang, key, vars) => {
  const row = table[key] || {};
  const base = String(lang || '').split('-')[0];
  const s = row[lang] ?? row[base] ?? row.en ?? key;
  return fill(s, vars);
};

module.exports = { LANGS, normLang, langOf, langsOf, makeT, fill };
