// What players search for and do not find, so the search lists can learn
// (DataFetching/search-aliases: learn.mjs / weekly.mjs). GA4 only, free.
// The logic is shared with the websites (searchCore.createSearchTelemetry):
//
//   search_hit  {screen, lang, script, device_lang}  the settled search showed
//       something (no term: it only counts searches, so a miss rate per writing
//       system is misses / (misses + hits)); config log.hit = false turns it off
//   search_miss {term, screen, lang, script, device_lang}   the player settled on
//       a term that shows nothing (typing "lighti" -> "lighting" sends one miss,
//       after config log.idleMs without typing, an unrelated term, or the app
//       going to the background)
//   search_pick {term, item, via, screen, lang, script, device_lang}
//       via auto (from auto-corrected results), suggestion / popular (chips),
//       retype (after a miss), alias / words (found through a local name),
//       typing (found only thanks to the 2026-12-07 input fixes)
//
// Privacy: no user id, no free text beyond the filtered term (2–30 chars,
// no digits, no "@", no links/app names; see safeTerm). The config on the CDN
// can turn either event off (log.miss / log.pick / log.hit) or sample it (log.sample).
//
// 2026-12-11: merged Search v2 (shared telemetry core, 2026-12-01) with the
// 2026-12-07 search_hit / script / device_lang work.
import {AppState} from 'react-native';
import {trackGrowthEvent} from './growthAnalytics';
import {createSearchTelemetry} from './searchCore';
import {getSearchConfig} from './searchRemote';

const lang = () => {
  try {
    return String(require('../../i18n').default.language || 'en').split('-')[0];
  } catch (_) {
    return 'en';
  }
};

// `lang` is the app language; a Korean player may run the app in English, so
// the phone's language and the script of the term say more (2026-12-07).
const deviceLang = () => {
  try {
    const l = require('react-native-localize').getLocales()[0];
    return String((l && l.languageCode) || 'unknown').toLowerCase();
  } catch (_) {
    return 'unknown';
  }
};

const telemetry = createSearchTelemetry({
  send: (event, params) => trackGrowthEvent(event, {...params, device_lang: deviceLang()}),
  lang,
  config: getSearchConfig,
});

try {
  AppState.addEventListener('change', state => {
    if (state !== 'active') telemetry.flush();
  });
} catch (_) {}

// Call on every result change of a search box. `fixedTo` = the auto-correction
// shown ("Showing results for …"), or null.
export function reportSearchResults(screen, query, count, fixedTo = null) {
  telemetry.results(screen, query, count, fixedTo);
}

// Call when the player opens / adds an item while a search is typed.
// via: 'suggestion' | 'popular' | undefined (picked from the results)
export function reportSearchPick(screen, itemName, query, via) {
  telemetry.pick(screen, itemName, query, via);
}

// A search screen closes: send what is held.
export const flushSearchTelemetry = () => telemetry.flush();
