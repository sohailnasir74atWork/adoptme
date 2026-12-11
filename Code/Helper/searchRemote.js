// Remote control for item search (Ops/features/i18n-search-review-2026-11-29.md).
//
// config.json on the Bunny CDN (zone adoptme-diff-de, path search/adoptme/)
// says which alias list each language uses, which lists every language uses
// (`always`: the learned list of typos / old names, grown weekly by
// DataFetching/search-aliases/weekly.mjs), the typo-matching numbers (`tune`),
// auto-correct (`fuzzy.auto`), the calculator all-tabs fallback (`tabs`),
// missed-search logging, which items to show when nothing matches, and can
// switch the remote lists off. The lists are content-hashed files, so a
// list is downloaded once per version and kept on the phone (MMKV).
//
// Cost: one ~0.5 KB config read per app start (Bunny), a list (5–40 KB
// gzipped) only when its version changes. No Firebase / Supabase.
// i18n and react-native-localize are required lazily: this module is also
// loaded by plain logic tests, where neither native module exists.
const getI18n = () => {
  try {
    return require('../../i18n').default;
  } catch (_) {
    return null;
  }
};
const deviceLanguages = () => {
  try {
    return require('react-native-localize').getLocales().map(l => l.languageCode);
  } catch (_) {
    return [];
  }
};

export const SEARCH_CONFIG_URL = 'https://check-diff-adoptme.b-cdn.net/search/adoptme/config.json';
const K_CONFIG = 'search.config.v1';
const K_LIST = lang => `search.list.${lang}`; // {file, list}: one per language, old versions overwritten
const MAX_LISTS = 2; // app language + phone language

let storage = null;
try {
  const {createMMKV} = require('react-native-mmkv');
  storage = createMMKV();
} catch (_) {}

const readJson = key => {
  try {
    const s = storage?.getString(key);
    return s ? JSON.parse(s) : null;
  } catch (_) {
    return null;
  }
};
const writeJson = (key, value) => {
  try {
    storage?.set(key, JSON.stringify(value));
  } catch (_) {}
};

const DEFAULT_CONFIG = {
  enabled: true,
  lists: {},
  always: {},
  tune: {},
  tabs: {fallback: true},
  fuzzy: {enabled: true, max: 3, auto: true},
  log: {miss: true, pick: true, sample: 1},
  popular: [],
  hints: {},
  block: [],
};

let config = {...DEFAULT_CONFIG, ...(readJson(K_CONFIG) || {})};
let lists = [];
const listeners = new Set();
const configListeners = new Set();

export const getSearchConfig = () => config;

export function subscribeSearchLists(fn) {
  listeners.add(fn);
  if (lists.length) fn(lists);
  return () => listeners.delete(fn);
}
export function subscribeSearchConfig(fn) {
  configListeners.add(fn);
  return () => configListeners.delete(fn);
}

const wantedLanguages = () => {
  const out = [];
  const add = l => {
    const code = String(l || '').toLowerCase().split(/[-_]/)[0];
    if (code && code !== 'en' && !out.includes(code)) out.push(code);
  };
  add(getI18n()?.language);
  for (const code of deviceLanguages()) add(code);
  return out.slice(0, MAX_LISTS);
};

const blockFilter = list => {
  const block = new Set((config.block || []).map(s => String(s).toLowerCase().trim()));
  if (!block.size) return list;
  const clean = m => {
    const out = {};
    for (const [k, arr] of Object.entries(m || {})) {
      const kept = arr.filter(a => !block.has(String(a).toLowerCase().trim()));
      if (kept.length) out[k] = kept;
    }
    return out;
  };
  return {...list, n: clean(list.n), w: clean(list.w)};
};

async function fetchJson(url, ms = 8000) {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), ms) : null;
  try {
    const res = await fetch(url, {headers: {'Cache-Control': 'no-cache'}, signal: ctl?.signal});
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function publish(next) {
  lists = next;
  for (const fn of listeners) {
    try {
      fn(lists);
    } catch (_) {}
  }
}

// Lists from the phone first (instant, offline), then whatever the config
// says is newer.
async function loadLists(force = false) {
  if (config.enabled === false) {
    publish([]);
    return;
  }
  // the phone's languages, plus the lists used for every language
  // (config.always, e.g. the learned list of typos and old names)
  const wanted = wantedLanguages()
    .map(lang => ({lang, file: config.lists?.[lang]}))
    .concat(Object.entries(config.always || {}).map(([key, file]) => ({lang: `@${key}`, file})))
    .filter(x => x.file);
  // what the phone holds (may be an older version), at once
  const held = wanted.map(x => readJson(K_LIST(x.lang))).filter(h => h && h.list);
  if (held.length) publish(held.map(h => blockFilter(h.list)));
  const base = config.base || SEARCH_CONFIG_URL.replace(/config\.json$/, '');
  const fresh = [];
  let changed = false;
  for (const {lang, file} of wanted) {
    const h = readJson(K_LIST(lang));
    if (h && h.file === file && h.list) {
      fresh.push(h.list);
      continue;
    }
    try {
      const list = await fetchJson(base + file, 15000);
      if (list && (list.n || list.w)) {
        writeJson(K_LIST(lang), {file, list});
        fresh.push(list);
        changed = true;
        continue;
      }
    } catch (_) {}
    if (h && h.list) fresh.push(h.list); // keep the older version over nothing
  }
  if (force || changed || fresh.length !== held.length) publish(fresh.map(blockFilter));
}

let started = false;
export function initSearchRemote() {
  if (started) return;
  started = true;
  // what the phone already knows, at once
  loadLists().catch(() => {});
  // then the CDN's current config
  fetchJson(SEARCH_CONFIG_URL)
    .then(next => {
      if (!next || typeof next !== 'object') return;
      const old = JSON.stringify(config);
      config = {...DEFAULT_CONFIG, ...next};
      writeJson(K_CONFIG, config);
      if (JSON.stringify(config) !== old) {
        for (const fn of configListeners) {
          try {
            fn(config);
          } catch (_) {}
        }
        return loadLists(true); // blocklist or lists may have changed
      }
    })
    .catch(() => {});
  try {
    getI18n()?.on('languageChanged', () => loadLists().catch(() => {}));
  } catch (_) {}
}
