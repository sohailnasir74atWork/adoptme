/**
 * EggDashScreen.jsx — Egg Dash, the daily meadow run (2026-11-27, daily-games plan step 3).
 * Concept: Ops/features/daily-games-demo-2026-11-27/daily-games-demo.html (Game 2, Adopt Me).
 *
 * The game is an HTML5 canvas page (Code/EggDash/game/eggdash.html, packed into
 * eggDashGameHtml.js by `npm run eggdash:build`) in react-native-webview. It ships inside the
 * app: no download, no remote code. This screen is the frame around it (same pattern as
 * Pet Runway here and Blox's Sea Beast Raid):
 *   - writes the language strings, the saved how-to flag and today's server state into the page
 *     (window.__EGG_INIT, see withInit);
 *   - every run gets a server ticket + seed (eggDashStart); the end of a run asks the server to
 *     hatch the eggs (eggDashFinish). Pets, the pen's stars and the Big Egg are decided there
 *     (functions/eggDash.js) and worded by the game. No ticket = no run;
 *   - XP for a counted run (addXP, like the other mini games);
 *   - haptics, Android Back, background pause (__egg.pause);
 *   - ads (owner 2026-11-27): never during a run and never on the first run of the day. A
 *     rewarded video only when the player taps "+1 run", "Collect 2×" or "Rescue eggs"; one
 *     interstitial when leaving the results card from the 2nd run of the day (every 2nd run);
 *     a plain banner under the menu and results only. Pro: no ads, 3 runs, perks without video.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, StatusBar, StyleSheet, AppState, BackHandler, I18nManager, ActivityIndicator } from 'react-native';
import { WebView } from 'react-native-webview';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useGlobalState } from '../GlobelStats';
import { useLocalState } from '../LocalGlobelStats';
import { useHaptic } from '../Helper/HepticFeedBack';
import { trackGrowthEvent } from '../Helper/growthAnalytics';
import InterstitialAdManager from '../Ads/IntAd';
import RewardedAdManager from '../Ads/RewardedAdManager';
import ScreenBottomBanner from '../Ads/ScreenBottomBanner';
import SignInDrawer from '../Firebase/SigninDrawer';
import { addXP } from '../Engagement/xpUtils';
import EGG_HTML from './eggDashGameHtml';
import { EGG_KEYS } from './eggDashKeys';
import {
  BANNER_SCREENS, HAPTIC_TYPES, cleanPrefs, indexList, parseMessage, shouldShowInterstitial, withInit, xpFor,
} from './eggDashBridge';
import { getState, startRun, finishRun, rescueRun, collectPen, rewardRun } from './eggDashApi';

const BG = '#CFF5FF';
const PREFS_KEY = 'prefs';
const STATE_WAIT_MS = 2500;
const AD_PLACEMENT = { run: 'egg_dash_run', double: 'egg_dash_double', rescue: 'egg_dash_rescue' };

let storage;
try {
  const { createMMKV } = require('react-native-mmkv');
  storage = createMMKV({ id: 'egg_dash' });
} catch (e) {
  const mem = new Map();
  storage = { getString: (k) => mem.get(k), set: (k, v) => mem.set(k, v) };
}
const readJSON = (key, fallback) => {
  try {
    const raw = storage.getString(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (e) {
    return fallback;
  }
};
const writeJSON = (key, v) => { try { storage.set(key, JSON.stringify(v)); } catch (e) { /* the next write retries */ } };
// The last server state per account, so the game opens at once next time.
const stateKey = (uid) => `state:${uid}`;

const EggDashScreen = () => {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { t, i18n } = useTranslation();
  const { appdatabase: db, user, theme } = useGlobalState();
  const { localState } = useLocalState();
  const { triggerHapticFeedback } = useHaptic();
  const web = useRef(null);
  const readyRef = useRef(false);
  const stateRef = useRef(null);
  const pendingBigEgg = useRef(0);
  const uid = user?.id || null;
  const isPro = !!localState?.isPro;
  const adFree = isPro || InterstitialAdManager.isAdFree();
  // null = not known yet; the cached copy (or {} when signed out) opens the game at once.
  const [serverState, setServerState] = useState(() => (uid ? readJSON(stateKey(uid), null) : {}));
  const [screen, setScreen] = useState('menu');
  const [signinVis, setSigninVis] = useState(false);
  const selectedTheme = useMemo(() => ({ colors: { text: theme === 'dark' ? '#fff' : '#000', background: theme === 'dark' ? '#121212' : '#fff' } }), [theme]);

  const call = useCallback((js) => web.current?.injectJavaScript(`try{${js}}catch(e){}; true;`), []);
  const send = useCallback((fn, ...args) => call(`window.__egg && window.__egg.${fn}(${args.map((a) => JSON.stringify(a ?? null)).join(', ')})`), [call]);

  const keepState = useCallback((st) => {
    if (!st || !st.day) return;
    stateRef.current = st;
    if (uid) writeJSON(stateKey(uid), st);
  }, [uid]);

  const refreshState = useCallback(async () => {
    if (!uid) return;
    const r = await getState(isPro);
    if (!r || r.error || !r.state) return;
    keepState(r.state);
    setServerState(r.state);
    if (r.bigEggStars > 0) {
      trackGrowthEvent('egg_dash_big_egg_paid', { stars: r.bigEggStars });
      pendingBigEgg.current = r.bigEggStars;
    }
    if (readyRef.current) {
      send('setState', r.state);
      if (pendingBigEgg.current) { send('bigEggPaid', pendingBigEgg.current); pendingBigEgg.current = 0; }
    }
  }, [uid, isPro, send, keepState]);

  useEffect(() => {
    if (!uid) return undefined;
    let alive = true;
    const timer = setTimeout(() => { if (alive) setServerState((s) => s || {}); }, STATE_WAIT_MS);
    refreshState();
    return () => { alive = false; clearTimeout(timer); };
  }, [uid, refreshState]);

  useEffect(() => { trackGrowthEvent('egg_dash_open', { signed_in: uid ? 1 : 0, pro: isPro ? 1 : 0 }); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Built once, when a state is known; later states go in through setState.
  const html = useMemo(() => {
    if (!serverState) return null;
    const strings = {};
    for (const k of EGG_KEYS) {
      const v = t(`egg_dash.${k}`, { defaultValue: '' });
      if (v) strings[k] = v;
    }
    const prefs = cleanPrefs(readJSON(PREFS_KEY, {}));
    return withInit(EGG_HTML, {
      lang: i18n.language, rtl: I18nManager.isRTL, strings, signedIn: !!uid, isPro, howSeen: prefs.howSeen,
      state: serverState && serverState.day ? serverState : null,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!serverState]);

  useEffect(() => {
    if (!adFree) { try { RewardedAdManager.prepare(); } catch (_) { /* no ad */ } }
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') call('window.__egg && window.__egg.pause()');
    });
    return () => sub.remove();
  }, [call, adFree]);

  // Signed in from the drawer: tell the game and load the account's state.
  useEffect(() => {
    if (!uid || !readyRef.current) return;
    send('setAccount', { signedIn: true, isPro });
    refreshState();
  }, [uid]); // eslint-disable-line react-hooks/exhaustive-deps

  useFocusEffect(useCallback(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (signinVis) return false;
      call('window.__egg && window.__egg.back()');
      return true; // the game posts 'exit' when Back is pressed on its menu
    });
    return () => sub.remove();
  }, [call, signinVis]));

  // A rewarded video for a perk; Pro and ad-free players skip it. → 'earned' | 'adfree' | 'closed' | 'unavailable'
  const watch = useCallback(async (purpose) => {
    if (adFree) return 'adfree';
    try { return await RewardedAdManager.showForResult(AD_PLACEMENT[purpose] || 'mini_game'); } catch (_) { return 'unavailable'; }
  }, [adFree]);

  const onMessage = useCallback(async (e) => {
    const msg = parseMessage(e.nativeEvent.data);
    if (!msg) return;
    switch (msg.type) {
      case 'ready':
        readyRef.current = true;
        if (stateRef.current) send('setState', stateRef.current);
        if (pendingBigEgg.current) { send('bigEggPaid', pendingBigEgg.current); pendingBigEgg.current = 0; }
        break;
      case 'screen':
        setScreen(String(msg.name));
        break;
      case 'save':
        writeJSON(PREFS_KEY, cleanPrefs(msg));
        break;
      case 'haptic':
        if (HAPTIC_TYPES[msg.kind]) triggerHapticFeedback(HAPTIC_TYPES[msg.kind]);
        break;
      case 'start': {
        const r = uid ? await startRun(isPro) : { error: 'sign_in' };
        if (r && r.state) keepState(r.state);
        trackGrowthEvent('egg_dash_start', { result: r && !r.error ? 'ok' : String((r && r.error) || 'generic'), guardian: String((r && r.guardian) || ''), run_n: r && r.state ? r.state.runsUsed : 0, pro: isPro ? 1 : 0 });
        send('ticket', r);
        break;
      }
      case 'run_end': {
        const banked = indexList(msg.banked);
        const dropped = indexList(msg.dropped);
        const r = uid && msg.ticket ? await finishRun(String(msg.ticket), banked, dropped, isPro) : { error: 'sign_in' };
        let xp = 0;
        if (r && !r.error) {
          keepState(r.state);
          xp = xpFor(r.eggs);
          if (db && uid && xp) addXP(db, uid, xp).catch(() => {});
        }
        trackGrowthEvent('egg_dash_finish', {
          eggs: banked.length, dropped: dropped.length, caught: Number(msg.caught) || 0, secs: Number(msg.secs) || 0,
          guardian: String(msg.guardian || ''), result: r && !r.error ? 'ok' : String((r && r.error) || 'generic'),
          legendary: r && r.hatched ? r.hatched.filter((h) => h.r === 'legendary').length : 0,
        });
        send('result', r && !r.error ? { ...r, xp } : r);
        break;
      }
      case 'results_leave': {
        const go = () => send('proceed');
        const runsUsed = stateRef.current ? stateRef.current.runsUsed : 0;
        if (shouldShowInterstitial(runsUsed, adFree)) {
          trackGrowthEvent('egg_dash_interstitial', { run_n: runsUsed });
          InterstitialAdManager.showAd(go, go, 'egg_dash_results');
        } else go();
        break;
      }
      case 'collect': {
        const r = uid ? await collectPen(false, isPro) : { error: 'sign_in' };
        if (r && r.state) keepState(r.state);
        trackGrowthEvent('egg_dash_collect', { double: 0, stars: (r && r.stars) || 0, result: r && !r.error ? 'ok' : String((r && r.error) || 'generic') });
        send('collected', r);
        break;
      }
      case 'rewarded_request': {
        const purpose = ['run', 'double', 'rescue'].includes(msg.purpose) ? msg.purpose : null;
        if (!purpose) break;
        const ad = await watch(purpose);
        let r = { error: ad === 'closed' ? 'ad_closed' : 'ad' };
        if ((ad === 'earned' || ad === 'adfree') && uid) {
          if (purpose === 'run') r = await rewardRun(isPro);
          else if (purpose === 'double') r = await collectPen(true, isPro);
          else r = await rescueRun(String(msg.ticket || ''), isPro);
        }
        if (r && r.state) keepState(r.state);
        trackGrowthEvent('egg_dash_ad', { kind: purpose, ad: String(ad), result: r && !r.error ? 'ok' : String((r && r.error) || 'generic') });
        send(purpose === 'run' ? 'rewarded' : purpose === 'double' ? 'collected' : 'rescued', r);
        break;
      }
      case 'signin':
        setSigninVis(true);
        break;
      case 'exit':
        navigation.goBack();
        break;
      default:
        break;
    }
  }, [send, uid, isPro, adFree, db, navigation, triggerHapticFeedback, keepState, watch]);

  return (
    <View style={[styles.flex1, { paddingTop: insets.top }]}>
      <StatusBar barStyle="dark-content" backgroundColor={BG} />
      {html ? (
        <WebView
          ref={web}
          style={styles.web}
          source={{ html }}
          originWhitelist={['*']}
          onMessage={onMessage}
          javaScriptEnabled
          domStorageEnabled={false}
          scrollEnabled={false}
          bounces={false}
          overScrollMode="never"
          setSupportMultipleWindows={false}
          allowFileAccess={false}
          textZoom={100}
          // The game has no links; anything that tries to navigate away stays put.
          onShouldStartLoadWithRequest={(req) => req.url === 'about:blank' || req.url.startsWith('data:')}
          androidLayerType="hardware"
          webviewDebuggingEnabled={__DEV__}
          accessibilityLabel={t('mini_games.eggdash_name')}
        />
      ) : (
        <ActivityIndicator style={styles.flex1} color="#FF4F86" />
      )}
      {/* Banner only under the menu and results, never during a run; nothing for Pro. Not collapsible: it would cover the results card. */}
      <ScreenBottomBanner background={BG} ad={BANNER_SCREENS.has(screen) && !adFree} collapsible={false} />
      <SignInDrawer visible={signinVis} onClose={() => setSigninVis(false)} selectedTheme={selectedTheme} screen="EggDash" message={t('egg_dash_app.sign_in')} />
    </View>
  );
};

const styles = StyleSheet.create({
  flex1: { flex: 1, backgroundColor: BG },
  web: { flex: 1, backgroundColor: BG },
});

export default EggDashScreen;
