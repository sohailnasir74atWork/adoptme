// What players search for and do not find, so the alias lists can grow
// (weekly job, Ops/features/i18n-search-review-2026-11-29.md). GA4 only, free.
//
//   search_hit  {screen, lang, script, device_lang}  the settled search showed
//       something (no term: it only counts searches, so a miss rate per writing
//       system is misses / (misses + hits)); config log.hit = false turns it off
//   search_miss {term, screen, lang, script, device_lang}   nothing matched (sent
//                                       once the player stops typing for 1.2 s)
//   search_pick {term, item, via, screen, lang, script, device_lang}
//       the player found an item: right after a miss (via = suggestion,
//       popular or retype), or through a local name (via = alias / words)
//
// Privacy: no user id, no free text beyond the filtered term (2–30 chars,
// no digits, no "@", no links/app names; see safeTerm). The config on the CDN
// can turn either event off (log.miss / log.pick) or sample it (log.sample).
import {trackGrowthEvent} from './growthAnalytics';
import {matchHow, safeTerm} from './itemSearch';
import {getSearchConfig} from './searchRemote';
import {scriptOf} from './searchCore';

const MISS_IDLE_MS = 1200;
const PICK_WINDOW_MS = 90 * 1000;

const timers = new Map(); // screen -> timeout
const lastSent = new Map(); // screen -> term, avoids repeats while results stay empty
let lastMiss = null; // {term, at, screen}

const sampled = () => {
  const s = Number(getSearchConfig()?.log?.sample ?? 1);
  return s >= 1 || Math.random() < s;
};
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

// Call on every result change of a search box.
export function reportSearchResults(screen, query, count) {
  const prev = timers.get(screen);
  if (prev) clearTimeout(prev);
  const raw = String(query || '').trim();
  if (!raw) {
    lastSent.delete(screen);
    return;
  }
  timers.set(
    screen,
    setTimeout(() => {
      timers.delete(screen);
      if (count > 0) {
        lastSent.delete(screen);
        const cfg = getSearchConfig();
        if (cfg?.log?.hit !== false && sampled()) {
          trackGrowthEvent('search_hit', {screen, lang: lang(), script: scriptOf(raw), device_lang: deviceLang()});
        }
        return;
      }
      const term = safeTerm(raw);
      if (!term) return;
      lastMiss = {term, at: Date.now(), screen};
      if (lastSent.get(screen) === term) return;
      lastSent.set(screen, term);
      const cfg = getSearchConfig();
      if (cfg?.log?.miss === false || !sampled()) return;
      trackGrowthEvent('search_miss', {term, screen, lang: lang(), script: scriptOf(term), device_lang: deviceLang()});
    }, MISS_IDLE_MS),
  );
}

// Call when the player opens / adds an item from a search.
// via: 'suggestion' | 'popular' | undefined (picked from normal results)
export function reportSearchPick(screen, itemName, query, via) {
  const cfg = getSearchConfig();
  if (cfg?.log?.pick === false) return;
  const item = String(itemName || '').slice(0, 100);
  if (!item) return;
  const now = Date.now();
  if (lastMiss && now - lastMiss.at <= PICK_WINDOW_MS) {
    const term = lastMiss.term;
    lastMiss = null;
    if (!sampled()) return;
    trackGrowthEvent('search_pick', {term, item, via: via || 'retype', screen, lang: lang(), script: scriptOf(term), device_lang: deviceLang()});
    return;
  }
  // Found straight away, but only through a local name: confirms that alias.
  const how = query ? matchHow(itemName, query) : false;
  if (how === 'alias' || how === 'words') {
    const term = safeTerm(query);
    if (term && sampled()) trackGrowthEvent('search_pick', {term, item, via: how, screen, lang: lang(), script: scriptOf(term), device_lang: deviceLang()});
  }
}
