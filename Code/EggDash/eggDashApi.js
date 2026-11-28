/**
 * eggDashApi.js — Egg Dash server calls (2026-11-27).
 *
 * Everything that pays (run tickets, which eggs hatch into which pets, the pen's stars, the
 * Big Egg) is decided by functions/eggDash.js (HTTPS + Firebase ID token, like MM2's manorApi).
 * Results go straight back to the game, which words every case: { ...payload } or { error }.
 *
 * `isPro` rides along: Pro gets 3 runs a day and the "+1 run" / "2×" / "rescue" perks without a
 * video (owner rule: Pro = no ads + 1 extra run).
 */

import { getAuth, getIdToken } from '@react-native-firebase/auth';

const FUNCTIONS_URL = 'https://us-central1-adoptme-7b50c.cloudfunctions.net';
const KNOWN_ERRORS = new Set(['sign_in', 'capped', 'no_round', 'too_fast', 'expired', 'bad_run', 'nothing', 'done', 'generic']);
const TIMEOUT_MS = 20000;

async function call(name, body) {
  const user = getAuth().currentUser;
  if (!user) return { error: 'sign_in' };
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), TIMEOUT_MS) : null;
  try {
    const token = await getIdToken(user);
    // Debug builds only: scripts/egg-dash/local-server.js (emulated Firestore/RTDB) via globalThis.__EGG_DASH_URL.
    const base = (__DEV__ && globalThis.__EGG_DASH_URL) || FUNCTIONS_URL;
    const res = await fetch(`${base}/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body || {}),
      signal: ctrl ? ctrl.signal : undefined,
    });
    const json = await res.json().catch(() => null);
    if (res.ok && json) return json;
    const code = json && json.error;
    return { error: KNOWN_ERRORS.has(code) ? code : 'generic' };
  } catch (e) {
    return { error: 'generic' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Today's guardian, runs, pen, Big Egg → { state, bigEggStars }. */
export const getState = (isPro) => call('eggDashState', { isPro: !!isPro });
/** Spends a run → { ticket, seed, guardian, state } or { error: 'capped' | ... }. */
export const startRun = (isPro) => call('eggDashStart', { isPro: !!isPro });
/** Closes the run → { eggs, dropped, hatched[], state } or { error }. */
export const finishRun = (ticket, banked, dropped, isPro) => call('eggDashFinish', { ticket, banked, dropped, isPro: !!isPro });
/** After the "rescue" video: the run's dropped eggs hatch → { eggs, hatched[], state }. */
export const rescueRun = (ticket, isPro) => call('eggDashRescue', { ticket, isPro: !!isPro });
/** The pen's whole stars into the wallet → { stars, doubled, state }. */
export const collectPen = (double, isPro) => call('eggDashCollect', { double: !!double, isPro: !!isPro });
/** After the "+1 run" video → { state }. */
export const rewardRun = (isPro) => call('eggDashRewarded', { isPro: !!isPro });

export const _internal = { call, FUNCTIONS_URL, KNOWN_ERRORS };
