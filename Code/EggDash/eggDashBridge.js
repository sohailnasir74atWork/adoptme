/**
 * eggDashBridge.js — the pure parts of the Egg Dash ↔ app bridge (2026-11-27).
 * No React, no native modules, so __tests__/eggDash.test.js can cover them.
 *
 * The game (Code/EggDash/game/eggdash.html) carries its own English text; the app sends the
 * player's language as `strings` (Code/Translation/*.json → "egg_dash", keys in eggDashKeys.js).
 * Placeholders are single-brace {name}: i18next only touches {{double}}, so they reach the game
 * unchanged and the game fills them in.
 *
 * Rewards are decided by the server (functions/_eggDashLogic.js). The test checks that the game's
 * copy of the egg/pet/guardian rules matches it.
 */

// Ads (owner 2026-11-27): never during a run, never on the first play of the day. An interstitial
// only when the player leaves the results card, from the 2nd run of the (UTC) day and every 2nd
// one after (runsUsed comes from the server, so it counts across app sessions). Never for Pro.
export const RUNS_PER_INTERSTITIAL = 2;
export const shouldShowInterstitial = (runsUsed, adFree) =>
  !adFree && runsUsed >= RUNS_PER_INTERSTITIAL && runsUsed % RUNS_PER_INTERSTITIAL === 0;

// The banner sits under the game's menu and results only (the 'run' screen has none).
export const BANNER_SCREENS = new Set(['menu', 'results']);

// XP for a counted run (the app's level system, client side like the other mini games).
export const xpFor = (eggs) => Math.min(40, 5 + 2 * Math.max(0, Number(eggs) || 0));

/** The player's local preferences, cleaned. */
export const cleanPrefs = (raw) => ({ howSeen: !!(raw && raw.howSeen === true) });

/** Parse one message from the game; null when it is not ours. */
export function parseMessage(data) {
  let msg;
  try {
    msg = typeof data === 'string' ? JSON.parse(data) : data;
  } catch (e) {
    return null;
  }
  return msg && typeof msg === 'object' && typeof msg.type === 'string' ? msg : null;
}

/** Only whole spawn numbers go to the server (the server checks them again). */
export const indexList = (v) => (Array.isArray(v) ? v.filter((n) => Number.isInteger(n) && n >= 0 && n < 100).slice(0, 40) : []);

// Game haptic names → react-native-haptic-feedback types.
export const HAPTIC_TYPES = {
  light: 'impactLight',
  medium: 'impactMedium',
  success: 'notificationSuccess',
  warning: 'notificationWarning',
  error: 'notificationError',
};

/** The window.__EGG_INIT assignment ('<' escaped, so no string can close the tag). */
export const initScript = (init) => `window.__EGG_INIT = ${JSON.stringify(init).replace(/</g, '\\u003c')}; true;`;

/**
 * The game page with its settings written in ahead of the game script (not
 * injectedJavaScriptBeforeContentLoaded: on Android that ran after the page's inline script).
 */
export const withInit = (html, init) => html.replace('<head>', `<head><script>${initScript(init)}</script>`);
