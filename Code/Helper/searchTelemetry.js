// What players search for and do not find, so the search lists can learn
// (DataFetching/search-aliases: learn.mjs / weekly.mjs). GA4 only, free.
// The logic is shared with the websites (searchCore.createSearchTelemetry):
//
//   search_miss {term, screen, lang}   the player settled on a term that shows
//       nothing (typing "lighti" -> "lighting" sends one miss, after
//       config log.idleMs without typing, an unrelated term, or the app going
//       to the background)
//   search_pick {term, item, via, screen, lang}
//       via auto (from auto-corrected results), suggestion / popular (chips),
//       retype (after a miss), alias / words (found through a local name)
//
// Privacy: no user id, no free text beyond the filtered term (2–30 chars,
// no digits, no "@", no links/app names; see safeTerm). The config on the CDN
// can turn either event off (log.miss / log.pick) or sample it (log.sample).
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

const telemetry = createSearchTelemetry({
  send: (event, params) => trackGrowthEvent(event, params),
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
