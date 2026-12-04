// proNudge.js — small "go Pro" offers at the moment they make sense
// (owner 2026-12-03, AI_Projects Ops/features/LOG.md "Pro offers in features").
// Identical in Adopt Me, MM2 and Blox.
//
// Spots that pop the bottom bar (ProNudgeBar.jsx), at most ONE per player per
// day across all spots, never for Pro, never in the first day after install:
//   'ad_close'     — right after a full-screen interstitial closes (IntAd.js)
//   'trade_posted' — right after a trade is posted (and its post ad closed)
// The Calculator chip (calc_trend) is inline, not a pop-up, so it is not capped.
//
// Analytics: pro_nudge_view / pro_nudge_tap / pro_nudge_close {spot}; the offer
// wall opened from a nudge reports paywall_trigger `nudge_<spot>`.
import { DeviceEventEmitter } from 'react-native';
import DeviceInfo from 'react-native-device-info';
import { trackGrowthEvent } from './growthAnalytics';

export const PRO_NUDGE_EVENT = 'proNudgeRequest';
const DAY_KEY = 'proNudgeDay';
const FIRST_DAY_MS = 24 * 60 * 60 * 1000;

let storage = null;
try {
  const { createMMKV } = require('react-native-mmkv');
  storage = createMMKV();
} catch (_) {}

let installedAt = null;
try {
  DeviceInfo.getFirstInstallTime()
    .then((t) => { if (typeof t === 'number' && t > 0) installedAt = t; })
    .catch(() => {});
} catch (_) {}

const isPro = () => {
  try { return storage ? storage.getBoolean('isPro') === true : false; } catch (_) { return false; }
};

// Local calendar day, so "once a day" matches the player's day.
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

// Pure rule, exported for tests.
export const nudgeAllowed = ({ pro, lastDay, day, installedAtMs, now }) => {
  if (pro) return false;
  if (lastDay === day) return false;
  if (!installedAtMs || now - installedAtMs < FIRST_DAY_MS) return false;
  return true;
};

// Ask for the bar. Returns true when it will show (and uses up today's nudge).
export const requestProNudge = (spot) => {
  try {
    const day = today();
    const lastDay = storage ? storage.getString(DAY_KEY) : null;
    if (!nudgeAllowed({ pro: isPro(), lastDay, day, installedAtMs: installedAt, now: Date.now() })) return false;
    if (storage) storage.set(DAY_KEY, day);
    DeviceEventEmitter.emit(PRO_NUDGE_EVENT, { spot });
    trackGrowthEvent('pro_nudge_view', { spot });
    return true;
  } catch (_) {
    return false;
  }
};
