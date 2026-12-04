// insights.js — analytics that answer "why do players stay or leave?"
// (owner 2026-12-03, AI_Projects Ops/features/LOG.md "More analytics").
// Identical in Adopt Me, MM2 and Blox. Free: GA4 events + user properties only.
//
// 1. Install source (Android, once per install): Play install referrer →
//    GA4 user properties install_source / install_medium / install_campaign
//    ("organic" when Play gives no utm_source). Tells which channel (pins,
//    YouTube, website, store search) brings players who stay.
// 2. First-time actions (once per install): first_calc / first_trade_post /
//    first_chat / first_scan / first_value_changes / first_pro_offer_tap,
//    each with days_since_install. Lets us compare day-7 return of players
//    who did X on day 0 with those who did not.
// 3. Where players leave: app_leave {screen, session_sec} when the app goes to
//    the background (screen = the route on top).
import { AppState, Platform } from 'react-native';
import { getAnalytics, logEvent, setUserProperty } from '@react-native-firebase/analytics';

let storage = null;
try {
  const { createMMKV } = require('react-native-mmkv');
  storage = createMMKV();
} catch (_) {}

const log = (event, params) => {
  try { Promise.resolve(logEvent(getAnalytics(), event, params)).catch(() => {}); } catch (_) {}
};

let installedAt = null;
try {
  const DeviceInfo = require('react-native-device-info');
  (DeviceInfo.getFirstInstallTime || DeviceInfo.default?.getFirstInstallTime)()
    .then((t) => { if (typeof t === 'number' && t > 0) installedAt = t; })
    .catch(() => {});
} catch (_) {}
const daysSinceInstall = () =>
  (installedAt ? Math.max(0, Math.floor((Date.now() - installedAt) / 86400000)) : -1);

// growthAnalytics event → first-time event logged once per install.
export const FIRST_EVENTS = {
  calc_item_add: 'first_calc',
  trade_posted: 'first_trade_post',
  chat_message_send: 'first_chat',
  trade_scan: 'first_scan',
  value_changes_open: 'first_value_changes',
  pro_nudge_tap: 'first_pro_offer_tap',
};

export const firstEventFor = (event, seen) => {
  const first = FIRST_EVENTS[event];
  return first && !seen ? first : null;
};

// Called by trackGrowthEvent for every event it logs.
export const noteFirst = (event) => {
  try {
    if (!FIRST_EVENTS[event] || !storage) return;
    const key = `insFirst_${event}`;
    const first = firstEventFor(event, storage.getBoolean(key) === true);
    if (!first) return;
    storage.set(key, true);
    log(first, { days_since_install: daysSinceInstall() });
  } catch (_) {}
};

// Play referrer string → { source, medium, campaign } (GA4 values ≤ 36 chars).
export const parseReferrer = (ref) => {
  const out = { source: 'organic', medium: '', campaign: '' };
  if (!ref || typeof ref !== 'string') return out;
  const q = {};
  ref.split('&').forEach((kv) => {
    const [k, v = ''] = kv.split('=');
    try { q[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (_) { q[k] = v; }
  });
  const clean = (v) => String(v || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '_').slice(0, 36);
  if (q.utm_source && q.utm_source !== '(not set)') out.source = clean(q.utm_source);
  if (q.utm_medium && q.utm_medium !== '(not set)') out.medium = clean(q.utm_medium);
  if (q.utm_campaign && q.utm_campaign !== '(not set)') out.campaign = clean(q.utm_campaign);
  return out;
};

const captureInstallSource = async () => {
  if (Platform.OS !== 'android' || !storage || storage.getBoolean('insSourceSet')) return;
  try {
    const DeviceInfo = require('react-native-device-info');
    const read = DeviceInfo.getInstallReferrer || DeviceInfo.default?.getInstallReferrer;
    const { source, medium, campaign } = parseReferrer(await read());
    const a = getAnalytics();
    await setUserProperty(a, 'install_source', source);
    if (medium) await setUserProperty(a, 'install_medium', medium);
    if (campaign) await setUserProperty(a, 'install_campaign', campaign);
    storage.set('insSourceSet', true);
  } catch (_) {
    // try again next launch
  }
};

let started = false;
export const initInsights = () => {
  if (started) return;
  started = true;
  captureInstallSource();
  let activeSince = Date.now();
  AppState.addEventListener('change', (state) => {
    if (state === 'active') { activeSince = Date.now(); return; }
    if (state !== 'background') return;
    let screen = 'unknown';
    try {
      const { navigationRef } = require('./navigationService');
      if (navigationRef?.isReady?.()) screen = navigationRef.getCurrentRoute()?.name || 'unknown';
    } catch (_) {}
    log('app_leave', {
      screen: String(screen).slice(0, 100),
      session_sec: Math.round((Date.now() - activeSince) / 1000),
    });
  });
};
