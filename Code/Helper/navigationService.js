// navigationService.js — Global navigation ref for use outside NavigationContainer
import { createNavigationContainerRef } from '@react-navigation/native';
import { getCrashlytics, setAttribute, log as crashlyticsLog } from '@react-native-firebase/crashlytics';
import { getAnalytics, logEvent } from '@react-native-firebase/analytics';

export const navigationRef = createNavigationContainerRef();

// Screen names for crash reports (2026-10-05). Before this every Android crash
// breadcrumb said only "MainActivity", so the RN 0.87 Fabric addViewAt crash
// (~0.9% of users on 175) could not be tied to a screen. The screen_view event
// becomes a Crashlytics breadcrumb, the log line lands in the crash's logs, and
// the `screen` key shows where the app was at the moment it crashed.
// One analytics name per screen (UX review 2026-11-27): the same component
// is registered in several stacks (PrivateChat ×4, the image viewer ×2), which
// split one feature across many screen names. Log one name plus where it
// was opened from; the route names themselves stay (pushes and stacks use them).
const SCREEN_ALIASES = {
  PrivateChat: ['PrivateChat', 'chat'],
  PrivateChatTrade: ['PrivateChat', 'trade'],
  PrivateChatDesign: ['PrivateChat', 'feed'],
  PrivateChatRoot: ['PrivateChat', 'root'],
  ImageViewerScreen: ['ImageViewer', 'feed'],
  ImageViewerScreenChat: ['ImageViewer', 'chat'],
};
const screenViewParams = (route) => {
  const [screen, from] = SCREEN_ALIASES[route] || [route, null];
  return from ? { screen_name: screen, screen_class: screen, from } : { screen_name: screen, screen_class: screen };
};

let _lastScreen = null;
export function trackCurrentScreen() {
  const name = navigationRef.isReady() ? navigationRef.getCurrentRoute()?.name : null;
  if (!name || name === _lastScreen) return;
  _lastScreen = name;
  try {
    const c = getCrashlytics();
    crashlyticsLog(c, `screen ${name}`);
    setAttribute(c, 'screen', name).catch(() => {});
  } catch (_) {}
  try {
    logEvent(getAnalytics(), 'screen_view', screenViewParams(name)).catch(() => {});
  } catch (_) {}
}

/** Navigate from outside a screen (the global game-invite banner). No-op until the navigator is ready. */
export function navigate(name, params) {
  if (navigationRef.isReady()) {
    navigationRef.navigate(name, params);
  }
}

// Routes a push notification may open (data.route). Anything else is ignored.
// All are root-stack screens that open without params. ValueScreen is the
// values list, opened by the 'value-updates' topic push (values_update).
const PUSH_ROUTES = new Set(['TradeMatch', 'Squad', 'Elections', 'Birthdays', 'ValueScreen']);

// Push routes that live inside a tab's own stack, as navigate() arguments.
// 'News' (2026-11-26) opens More ▸ News for news-post pushes; `initial: false`
// keeps the More hub under it so Back lands there. Builds before this ignore
// the route and just open the app.
const NESTED_PUSH_ROUTES = {
  News: ['MainTabs', { screen: 'More', params: { screen: 'MoreNews', initial: false } }],
};

/**
 * Open what a tapped push points to (Helper/pushTargets.js), with the same
 * cold-start retry as openPushRoute. Never throws.
 */
export function openPushTarget(target, tries = 0) {
  if (!target) return;
  if (target.route) {
    openPushRoute(target.route);
    return;
  }
  try {
    if (navigationRef.isReady()) {
      navigationRef.navigate(target.name, target.params);
    } else if (tries < 20) {
      setTimeout(() => openPushTarget(target, tries + 1), 300);
    }
  } catch (_) {}
}

/**
 * Open the screen a tapped notification points to. On a cold start the
 * navigator mounts after the tap is delivered, so retry for a few seconds.
 */
export function openPushRoute(route, tries = 0) {
  const nested = Object.prototype.hasOwnProperty.call(NESTED_PUSH_ROUTES, route) ? NESTED_PUSH_ROUTES[route] : null;
  if (!nested && !PUSH_ROUTES.has(route)) return;
  if (navigationRef.isReady()) {
    if (nested) navigationRef.navigate(...nested);
    else navigationRef.navigate(route);
  } else if (tries < 20) {
    setTimeout(() => openPushRoute(route, tries + 1), 300);
  }
}
