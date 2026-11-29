// valueUpdatesLang.js — the "values updated" / announcement pushes in the
// player's own language (2026-11-29, owner: "make notifications in native
// languages"; AI_Projects Ops/features/LOG.md).
//
// The publisher (DataFetching/publish-all/lib/pushText.js) sends every
// broadcast once per app language to `value-updates-<lang>`, plus English to
// the plain `value-updates` topic for builds older than this file. So this
// build joins ONLY the topic of its app language and leaves the plain one
// (and the previous language's topic after a language change) — never two,
// so nobody gets the same push twice. FCM topic calls are free.
//
// SUPPORTED must match LANGS.<app> in pushText.js (= Code/Translation/*.json).
// Same file in all three apps except this list.
export const SUPPORTED = ['en', 'ar', 'de', 'es', 'fr', 'ko', 'ru'];
export const BASE_TOPIC = 'value-updates';
export const LANG_TOPIC_KEY = 'valueUpdatesLangTopic'; // MMKV: the language topic this device joined

/** 'de' → 'value-updates-de'; 'pt-BR' → 'value-updates-pt'; unknown → '-en'. */
export const langTopic = (lng) => {
  const l = String(lng || '');
  const code = SUPPORTED.includes(l) ? l : SUPPORTED.includes(l.split('-')[0]) ? l.split('-')[0] : 'en';
  return `${BASE_TOPIC}-${code}`;
};

/**
 * Which topics to join and leave. Pure.
 *   on  → join the language topic; leave the plain topic and an older language topic
 *   off → leave all of them
 * save: the topic to remember in MMKV (null = forget).
 */
export const topicPlan = ({ on, lng, prev }) => {
  const target = langTopic(lng);
  const uniq = (list) => [...new Set(list.filter(Boolean))];
  if (!on) return { join: [], leave: uniq([BASE_TOPIC, target, prev]), save: null };
  return { join: [target], leave: uniq([BASE_TOPIC, prev]).filter((t) => t !== target), save: target };
};

/**
 * Carry out a plan. Joins first and stops if a join fails (the old topics stay,
 * so the device keeps getting pushes, in English, rather than none). Every
 * leave is tried; a failed one makes the result false so the caller retries
 * (a missed leave = a double push, or pushes after switching them off).
 * call(fn) wraps each FCM call (timeouts). Resolves true only when every call
 * landed; never rejects.
 */
export const applyTopicPlan = async (plan, { subscribe, unsubscribe, storage, call = (p) => p }) => {
  try {
    for (const t of plan.join) await call(subscribe(t));
  } catch (_) {
    return false;
  }
  let ok = true;
  for (const t of plan.leave) {
    try { await call(unsubscribe(t)); } catch (_) { ok = false; }
  }
  try {
    if (plan.save) storage?.set(LANG_TOPIC_KEY, plan.save);
    else if (ok) (storage?.remove || storage?.delete)?.call(storage, LANG_TOPIC_KEY);
  } catch (_) {}
  return ok;
};
