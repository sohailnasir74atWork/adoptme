// Remote app settings from the CDN (2026-12-09). Ported from the Blox app
// (Blox_Fruit/Code/Helper/appConfig.js), trimmed to what Adopt Me uses today:
// ONLY `supabase_server` ("cloud" | "self", read by Code/Supabase/client.js).
//
// The value is edited in the Realtime Database (/supabase_server); a Cloud
// Function (functions/publishAppConfig.js) re-publishes it to Bunny on every
// write and every 6 h:
//   https://check-diff-adoptme.b-cdn.net/config/app.json  (zone adoptme-diff-de)
//   { "v": 1, "updated": <ms>, "supabase_server": "cloud" }
//
// Cost: one tiny CDN request on launch, on return to the foreground (at most
// once per 5-minute bucket) and every 5 min while the app is open — nothing
// in the background, no RTDB connection. Only if the CDN file cannot be read
// AND nothing is cached on the phone yet does the app read /supabase_server
// from RTDB, once per launch.
//
// Never put secrets in that file: it is public.
import { AppState } from 'react-native';
import { getApp, getApps } from '@react-native-firebase/app';
import { getDatabase, ref, get } from '@react-native-firebase/database';

export const APP_CONFIG_URL = 'https://check-diff-adoptme.b-cdn.net/config/app.json';
const BUCKET_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8000;
const K_CONFIG = 'appConfigV1';

let storage = null;
try {
  const { createMMKV } = require('react-native-mmkv');
  storage = createMMKV();
} catch (_) {}

const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch (_) { return null; } };

let config = parse(storage?.getString(K_CONFIG));
let lastFetchAt = 0;
let inflight = null;
let rtdbFallbackTried = false;
const listeners = new Set();

export const getAppConfig = () => config;

// Called with the new config whenever a fresh copy arrives. Returns unsubscribe.
export const onAppConfig = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

const accept = (next) => {
  config = next;
  try { storage?.set(K_CONFIG, JSON.stringify(next)); } catch (_) {}
  listeners.forEach((fn) => { try { fn(next); } catch (_) {} });
};

const fetchWithTimeout = (url) => {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const t = ctrl ? setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS) : null;
  return fetch(url, ctrl ? { signal: ctrl.signal } : undefined).finally(() => t && clearTimeout(t));
};

// One-time RTDB read of /supabase_server, only when the CDN failed and the
// phone has no cached copy (e.g. first launch while the CDN is unreachable).
async function rtdbFallback() {
  if (config || rtdbFallbackTried) return;
  rtdbFallbackTried = true;
  try {
    if (!getApps().length) return;
    const snap = await get(ref(getDatabase(getApp()), 'supabase_server'));
    accept({ v: 1, supabase_server: snap.exists() ? snap.val() : null, src: 'rtdb' });
  } catch (e) {
    if (__DEV__) console.warn('[appConfig] RTDB fallback failed:', e?.message);
  }
}

// Re-read the file at most once per 5-minute bucket (force = timer tick).
export function refreshAppConfig({ force = false } = {}) {
  if (!force && config && Date.now() - lastFetchAt < BUCKET_MS) return Promise.resolve(config);
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const bucket = Math.floor(Date.now() / BUCKET_MS);
      const res = await fetchWithTimeout(`${APP_CONFIG_URL}?b=${bucket}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const next = await res.json();
      if (!next || typeof next !== 'object' || next.v !== 1) throw new Error('bad file');
      lastFetchAt = Date.now();
      accept(next);
    } catch (e) {
      // keep the cached copy; with none, read the one value from RTDB once
      if (__DEV__) console.warn('[appConfig] fetch failed:', e?.message);
      await rtdbFallback();
    } finally {
      inflight = null;
    }
    return config;
  })();
  return inflight;
}

export const getAppConfigFetchedAt = () => lastFetchAt; // diagnostics

// Launch + every return to the foreground (once per bucket at most), and every
// 5 min while the app is open, so a remote switch reaches phones that stay
// open. The timer checks the app state itself: at module load
// AppState.currentState is often 'unknown' (before Android reports 'active'),
// so starting only on 'active' would leave it off for the whole session
// (Blox bug found 2026-12-04). Every tick re-reads the file (force) — the tick
// IS the 5-minute gate.
let openTimer = null;
const startOpenTimer = () => {
  if (openTimer) return;
  openTimer = setInterval(() => {
    if (AppState.currentState === 'background') return;
    refreshAppConfig({ force: true });
  }, BUCKET_MS);
};
const stopOpenTimer = () => { if (openTimer) { clearInterval(openTimer); openTimer = null; } };

refreshAppConfig();
try {
  if (AppState.currentState !== 'background') startOpenTimer();
  AppState.addEventListener('change', (s) => {
    if (s === 'active') { refreshAppConfig(); startOpenTimer(); } else if (s === 'background') stopOpenTimer();
  });
} catch (_) {}
