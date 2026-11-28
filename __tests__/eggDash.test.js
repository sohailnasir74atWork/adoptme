/**
 * Egg Dash (Code/EggDash): the bundled game matches its source, its rules match the server's
 * (functions/_eggDashLogic.js), every language has every text, and the ad rules hold.
 * Run `npm run eggdash:build` after any edit to Code/EggDash/game/eggdash.html.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { build } = require('../scripts/egg-dash/build-game');
const SERVER = require('../functions/_eggDashLogic');
import EGG_HTML from '../Code/EggDash/eggDashGameHtml';
import { EGG_KEYS } from '../Code/EggDash/eggDashKeys';
import {
  BANNER_SCREENS, cleanPrefs, indexList, parseMessage, shouldShowInterstitial, withInit, xpFor,
} from '../Code/EggDash/eggDashBridge';
import { GAMES, GAME_ICONS } from '../Code/Engagement/miniGames';

const LOCALES = ['en', 'ru', 'es', 'fr', 'de', 'ar', 'ko'];
const tr = (l) => JSON.parse(fs.readFileSync(path.join(__dirname, '../Code/Translation', `${l}.json`), 'utf8'));
const holes = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');
const built = build();
const script = built.html.slice(built.html.indexOf('<script>') + 8, built.html.lastIndexOf('</script>'));
// The game's own copies of the shared rules, run on their own (the rest of the script needs a page).
const grab = (re) => { const m = script.match(re); if (!m) throw new Error(`not found: ${re}`); return m[0]; };
const game = vm.runInNewContext(`${grab(/const RULES = [^\n]+/)}
${grab(/const PETS = \[[\s\S]*?\n\];/)}
${grab(/const GUARDIANS = [^\n]+/)}
${grab(/function eggHash\(seed, i\) \{[\s\S]*?\n\}/)}
${grab(/function eggRarity\(seed, i\) \{[\s\S]*?\n\}/)}
({ RULES, PETS, GUARDIANS, eggRarity });`);

describe('Egg Dash bundle', () => {
  it('eggDashGameHtml.js and eggDashKeys.js match the game source (run npm run eggdash:build)', () => {
    expect(EGG_HTML).toBe(built.html);
    expect(EGG_KEYS).toEqual(built.keys);
  });

  it('the game script parses', () => {
    // eslint-disable-next-line no-new-func
    expect(() => new Function(script)).not.toThrow();
  });

  it('loads nothing from the network', () => {
    expect(script.match(/https?:\/\/[a-z0-9.-]+/gi) || []).toEqual([]);
    expect(built.html).not.toMatch(/<link |<img |src=/);
  });
});

describe('Egg Dash rules match the server (functions/_eggDashLogic.js)', () => {
  it('same pets, guardians and caps', () => {
    expect(JSON.parse(JSON.stringify(game.PETS))).toEqual(SERVER.PETS);
    expect(Array.from(game.GUARDIANS)).toEqual(SERVER.GUARDIANS);
    expect(game.RULES.RUN_SECS).toBe(SERVER.RUN_SECS);
    expect(game.RULES.MAX_SPAWNS).toBe(SERVER.MAX_SPAWNS);
    expect(game.RULES.MAX_BANKED).toBe(SERVER.MAX_BANKED);
    expect(game.RULES.MAX_DROPPED).toBe(SERVER.MAX_DROPPED);
    expect(game.RULES.PEN_SLOTS).toBe(SERVER.PEN_SLOTS);
    // A full-length run is never refused as too short.
    expect(SERVER.MIN_RUN_MS).toBeLessThan(SERVER.RUN_SECS * 1000);
  });

  it('the game lays the same egg rarities the server pays for', () => {
    for (let s = 1; s < 3000; s += 29) {
      const seed = (s * 2654435761) >>> 0;
      for (let i = 0; i < SERVER.MAX_SPAWNS; i++) expect(game.eggRarity(seed, i)).toBe(SERVER.eggRarity(seed, i));
    }
  });

  it('every pet in the game has a name in the text table', () => {
    for (const p of SERVER.PETS) expect(built.en[`p_${p.id}`]).toBeTruthy();
    for (const g of SERVER.GUARDIANS) {
      expect(built.en[`g_${g}`]).toBeTruthy();
      expect(built.en[`tip_${g}`]).toBeTruthy();
    }
  });
});

describe('Egg Dash text in every language', () => {
  it.each(LOCALES)('%s has every game key with the same placeholders', (l) => {
    const t = tr(l);
    for (const k of EGG_KEYS) {
      expect(typeof t.egg_dash[k]).toBe('string');
      expect(`${k}:${holes(t.egg_dash[k])}`).toBe(`${k}:${holes(built.en[k])}`);
    }
    expect(Object.keys(t.egg_dash).sort()).toEqual([...EGG_KEYS].sort());
    for (const k of ['eggdash_name', 'eggdash_desc', 'eggdash_short']) expect(t.mini_games[k]).toBeTruthy();
    expect(t.egg_dash_app.sign_in).toBeTruthy();
  });

  it('non-English text is translated (not English copies), apart from names', () => {
    const en = tr('en').egg_dash;
    const same = new Set(['logo1', 'logo2', 'xp', 'p_panda', 'p_koala', 'p_flamingo', 'r_rare', 'paused', 'new_pet', 'p_dragon', 'unit_h', 'unit_m', 'unit_s', 'plus_run_ad', 'p_unicorn']);
    for (const l of LOCALES.filter((x) => x !== 'en')) {
      const t = tr(l).egg_dash;
      const copies = EGG_KEYS.filter((k) => !same.has(k) && t[k] === en[k]);
      expect(`${l}: ${copies.join(',')}`).toBe(`${l}: `);
    }
  });
});

describe('Egg Dash bridge', () => {
  it('interstitial: never on the 1st run of the day, then every 2nd run, never ad-free', () => {
    expect(shouldShowInterstitial(0, false)).toBe(false);
    expect(shouldShowInterstitial(1, false)).toBe(false);
    expect(shouldShowInterstitial(2, false)).toBe(true);
    expect(shouldShowInterstitial(3, false)).toBe(false);
    expect(shouldShowInterstitial(4, false)).toBe(true);
    expect(shouldShowInterstitial(2, true)).toBe(false);
  });

  it('banner only on the menu and results, never in a run', () => {
    expect(BANNER_SCREENS.has('menu')).toBe(true);
    expect(BANNER_SCREENS.has('results')).toBe(true);
    expect(BANNER_SCREENS.has('run')).toBe(false);
  });

  it('XP, prefs, messages and spawn lists are cleaned', () => {
    expect(xpFor(0)).toBe(5);
    expect(xpFor(7)).toBe(19);
    expect(xpFor(100)).toBe(40);
    expect(cleanPrefs({ howSeen: true, x: 1 })).toEqual({ howSeen: true });
    expect(cleanPrefs(null)).toEqual({ howSeen: false });
    expect(parseMessage('{"type":"ready"}')).toEqual({ type: 'ready' });
    expect(parseMessage('nope')).toBe(null);
    expect(parseMessage('{"a":1}')).toBe(null);
    expect(indexList([0, 1.5, -1, 'x', 39, 200])).toEqual([0, 39]);
    expect(indexList('0,1')).toEqual([]);
  });

  it('init is written ahead of the game script and cannot close the tag', () => {
    const out = withInit('<html><head><title>x</title></head></html>', { strings: { a: '</script><b>' } });
    expect(out.startsWith('<html><head><script>window.__EGG_INIT = ')).toBe(true);
    expect(out).not.toMatch(/<\/script><b>/);
  });

  it('Egg Dash is first in the Game Hub, with its icon', () => {
    expect(GAMES[0].id).toBe('eggdash');
    expect(GAME_ICONS.eggdash).toBeTruthy();
  });
});
