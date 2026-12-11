// Item search for every picker in the app. The matching itself lives in
// searchCore.js (shared with the website and the alias pipeline); this file
// adds the lists: a small built-in Russian list that works offline, plus the
// remote lists from the CDN (searchRemote.js) for the phone's languages.
// Canonical names, ids and trading values never change: aliases only decide
// which items a search shows.
import {useEffect, useState} from 'react';
import * as core from './searchCore';
import {getSearchConfig, initSearchRemote, subscribeSearchConfig, subscribeSearchLists} from './searchRemote';

// Built-in Russian aliases (2026-09-27), kept as the offline fallback.
// Whole English names / words -> Russian. Remote lists add to these.
const builtinRu = {

  'frost dragon': ['ледяной дракон', 'морозный дракон', 'фрост дракон'],
  'shadow dragon': ['теневой дракон', 'шадоу дракон'],
  'bat dragon': ['дракон летучая мышь', 'бэт дракон'],
  'ancient dragon': ['древний дракон'],
  'arctic reindeer': ['арктический олень'],
  'snow owl': ['снежная сова'],
  'safari egg': ['яйцо сафари'],
  'jungle egg': ['яйцо джунглей'],
  'royal egg': ['королевское яйцо'],
  'cracked egg': ['треснувшее яйцо'],
  'pet egg': ['яйцо питомца'],
  'icewing': ['ледяное крыло', 'айсвинг'],
  'chroma': ['хрома'],
  'harvester': ['харвестер', 'жнец'],
  'candy': ['конфета', 'кэнди'],
  'sugar': ['сахар', 'шугар'],
  'luger': ['люгер'],
  'icebreaker': ['ледокол', 'айсбрейкер'],
  'elderwood': ['элдервуд'],
  'lightbringer': ['лайтбрингер'],
  'darkbringer': ['даркбрингер'],
  'godly': ['годли'],
  'dragon': ['дракон'], 'unicorn': ['единорог'], 'owl': ['сова'],
  'parrot': ['попугай'], 'giraffe': ['жираф'], 'turtle': ['черепаха'],
  'kangaroo': ['кенгуру'], 'cow': ['корова'], 'dog': ['собака'],
  'cat': ['кот', 'кошка'], 'shark': ['акула'], 'egg': ['яйцо', 'яйца'],
  'phoenix': ['феникс'], 'buddha': ['будда'], 'dough': ['тесто'],
  'venom': ['яд', 'веном'], 'leopard': ['леопард'], 'kitsune': ['кицунэ', 'китсуне'],
  'yeti': ['йети'], 'gas': ['газ'], 'light': ['свет'], 'dark': ['тьма'],
  'ice': ['лёд', 'лед'], 'flame': ['пламя'], 'magma': ['магма'],
  'portal': ['портал'], 'rumble': ['грохот'], 'spirit': ['дух']
};

// Split into whole-name aliases and single-word aliases for the core format.
const BUILTIN = (() => {
  const n = {};
  const w = {};
  for (const [english, translations] of Object.entries(builtinRu)) {
    (english.includes(' ') ? n : w)[english] = translations;
  }
  return {lang: 'ru-builtin', n, w};
})();

let remoteLists = [];
const apply = () => core.setAliasLists([BUILTIN, ...remoteLists]);
apply();
subscribeSearchLists(lists => {
  remoteLists = lists;
  apply();
});
// Typo-matching numbers come from the CDN config too (config.tune).
core.setTuning(getSearchConfig()?.tune);
subscribeSearchConfig(cfg => core.setTuning(cfg?.tune));
// Not under jest: tests must not reach the CDN.
if (!(typeof process !== 'undefined' && process.env && process.env.JEST_WORKER_ID)) initSearchRemote();

// Multi-word built-in names ("frost dragon") match that exact item; related
// items ("Frost Dragon Plush") are found through the remote word lists
// (frost -> ледяной, dragon -> дракон).
export const matchesItemName = (name, query, acronym = false) => core.matchesItemName(name, query, acronym);
export const matchHow = (name, query, acronym = false) => core.matchHow(name, query, {acronym});
export const suggestNames = core.suggestNames;
export const resolveAlias = core.resolveAlias;
export const safeTerm = core.safeTerm;
export const getAliasVersion = core.getAliasVersion;

// Re-render a filtered list once remote alias lists arrive (or change).
// Returns a number to put in a useMemo dependency list.
export function useAliasVersion() {
  const [v, setV] = useState(core.getAliasVersion());
  useEffect(() => subscribeSearchLists(() => setV(core.getAliasVersion())), []);
  return v;
}

// Auto-correct: when nothing matches and one item word is clearly meant
// ("lighting" -> Lightning), search with that instead. Returns {q, from, to};
// `to` is null when the query is kept. Off when config fuzzy.auto is false.
export function correctQuery(query, names) {
  const cfg = getSearchConfig() || {};
  const on = cfg.fuzzy?.enabled !== false && cfg.fuzzy?.auto !== false;
  try {
    return core.correctQuery(query, names, {enabled: on});
  } catch (_) {
    const q = String(query || '');
    return {q, from: q, to: null};
  }
}

// Calculator: when the selected tab has nothing for the search, show matches
// from every tab (config tabs.fallback, default on).
export const tabFallbackOn = () => getSearchConfig()?.tabs?.fallback !== false;

// Re-render when the CDN config changes (auto-correct / tuning switches).
export function useSearchConfigVersion() {
  const [v, setV] = useState(0);
  useEffect(() => subscribeSearchConfig(() => setV(x => x + 1)), []);
  return v;
}
