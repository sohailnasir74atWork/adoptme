import {trackGrowthEvent} from './Helper/growthAnalytics';
import { startCustomBadgeRegistry } from './Helper/customBadges';
import { fetchCatalog, refreshCatalog, usableCatalog, withDeadline } from './Helper/catalogNetwork';
import { FEED_CHECK_MS, feedVersion, versionedUrl, newerOnCdn, newestAt } from './Helper/feedFreshness';
import React, { createContext, useContext, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { getApp, getApps, initializeApp } from '@react-native-firebase/app';
import { getAuth, onAuthStateChanged, signOut, signInWithCredential, GoogleAuthProvider } from '@react-native-firebase/auth';
import { ref, set, update, get, onDisconnect, getDatabase, onValue, remove, query, orderByValue, equalTo } from '@react-native-firebase/database';
import { getFirestore, doc, onSnapshot } from '@react-native-firebase/firestore';
import { createNewUser, registerForNotifications } from './Globelhelper';
import { saveOwnPrivateProfile } from './Helper/privateProfile';
import { getBlocks, getRoblox, getIdentity, getRoles, getCosmetics, setLastActivity } from './Supabase/userBackend';
import { useLocalState } from './LocalGlobelStats';
import { requestPermission } from './Helper/PermissionCheck';
import { useColorScheme, AppState, Appearance, Platform } from 'react-native';
import { getFlag } from './Helper/CountryCheck';
import { setLinksAllowed } from './Helper/linksSwitch';
import { generateOnePieceUsername } from './Helper/RendomNamegen';
import { getCrashlytics, setUserId as setCrashlyticsUserId, setAttribute as setCrashlyticsAttribute, log as crashlyticsLog, recordError as crashlyticsRecordError } from '@react-native-firebase/crashlytics';
import { getAnalytics, logEvent } from '@react-native-firebase/analytics';
import { GoogleSignin } from '@react-native-google-signin/google-signin';
import { ensureGoogleSignInConfigured } from './Firebase/googleSignInConfig';
import { markSignOutIntent, takeSignOutIntent } from './Firebase/signOutIntent';
import {
  VALUE_SOURCE,
  SOURCE_URL,
  deriveFactor,
  indexSource,
  // factorHealth is used in HomeScreen, where the RTDB `factor` lives.
} from './Helper/valueSources';

// ── Auth diagnostics + silent re-login state (2026-09-04) ───────────────
// Users reported "logged out for no reason, can't log back in until I clear
// app data". Causes found: the Android Firebase Auth encrypted-persistence
// regression (firebase-auth 24.0.1), Google-side token revocations turning
// into a silent native sign-out, and a stale cached Google account breaking
// the next sign-in. These helpers (a) attribute every automatic sign-out in
// Crashlytics and (b) try one silent Google re-login per launch before the
// app shows the logged-out UI.
const _launchedAt = Date.now();
let _silentReloginTried = false;
let _lastAuthUid = null;
// `issue` also records the message as a Crashlytics non-fatal, grouped under
// that name. RNFB inserts the name as the top stack frame, which is what
// Crashlytics groups by; without it every recorded auth event shared
// logAuthEvent's frame and landed in ONE issue, titled after whichever message
// was sampled (2026-09-29: reads-unreachable and native-null, 443 events).
const logAuthEvent = (message, issue) => {
  try {
    const c = getCrashlytics();
    crashlyticsLog(c, message);
    if (issue) crashlyticsRecordError(c, new Error(message), issue);
  } catch (_) {}
};

// Startup timings go to Analytics, NOT just Crashlytics (2026-09-21).
//
// crashlyticsLog only writes a breadcrumb, which is attached to a crash report
// and is visible ONLY if that session later crashes. For "how long does the app
// take to become usable" that is the worst possible sample: it answers the
// question for crashing sessions only. Analytics aggregates across every user,
// which is the distribution we actually want.
//
// The breadcrumb is kept as well, because when a session DOES crash, knowing
// that startup took 9s beforehand is useful context.
//
// Analytics limits: event/param names <= 40 chars, string values <= 100.
const logStartupTiming = (name, params) => {
  try {
    crashlyticsLog(getCrashlytics(), `${name} ${JSON.stringify(params)}`);
  } catch (_) {}
  try {
    logEvent(getAnalytics(), name, params);
  } catch (_) {}
};

// Back-off between profile reloads after a failed login read (see
// reloadProfileWhenConnected); its length is the per-launch reload cap.
const PROFILE_RELOAD_DELAYS = [2000, 8000, 20000, 45000, 90000];

// The profile's "Joined" date: when the Firebase Auth account was created,
// not when this login ran. Stamping Date.now() gave every account whose record
// lacked createdAt (or was recreated) the date of some later login (21,683
// Adopt Me users corrected 2026-10-21). In @react-native-firebase 25
// metadata.creationTime is an ISO string and the getter throws when absent.
const authCreatedAtMs = (authUser) => {
  try {
    const ms = Date.parse(authUser?.metadata?.creationTime);
    if (Number.isFinite(ms) && ms > 0) return ms;
  } catch (_) {}
  return Date.now();
};
import { getDeviceFingerprint } from './Helper/deviceFingerprint';
import { setSquadUser } from './Helper/squad';
import { getServerTime, warmServerTime } from './Helper/serverTime';



const app = getApps().length ? getApp() : null;
const auth = getAuth(app);
const firestoreDB = getFirestore(app);
const appdatabase = getDatabase(app);
const GlobalStateContext = createContext();



// Custom hook to access global state
export const useGlobalState = () => useContext(GlobalStateContext);

export const GlobalStateProvider = ({ children }) => {
  const { localState, updateLocalState, catalogHydrated } = useLocalState()

  const colorScheme = useColorScheme(); // 'light' or 'dark' or null

  const resolveTheme = (userPref, systemScheme) =>
    userPref === 'system' ? (systemScheme || 'light') : userPref;

  const [theme, setTheme] = useState(() => resolveTheme(localState.theme, colorScheme));
  const [api, setApi] = useState(null);
  const [freeTranslation, setFreeTranslation] = useState(null);
  const [currentUserEmail, setCurrentuserEmail] = useState('')
  const [single_offer_wall, setSingle_offer_wall] = useState(false)
  // Moderator ban/mute kill switch. Default true (mods can ban/mute); admins
  // flip RTDB /mod_controls_enabled = false in the Admin Dashboard to strip
  // ban/mute/strike from moderators. Admins are never affected.
  const [modControlsEnabled, setModControlsEnabled] = useState(true);
  // Staff elections switch. OFF by default: the Home button reads "Coming
  // soon" until an admin flips RTDB /elections_enabled = true (Admin
  // Dashboard → Elections), and only an explicit `true` turns it on.
  const [electionsEnabled, setElectionsEnabled] = useState(false);
  // Delegated "Make MOD / Junior Mod" grant (RTDB /jmd_granters/{uid}), issued
  // by an admin in Admin Dashboard → Staff Access. Admins never depend on it.
  const [canGrantJmd, setCanGrantJmd] = useState(false);
  // Badge Access (RTDB /badge_granters/{uid}), issued by an admin in Admin
  // Dashboard → Badge Access: a MOD on the list may give Trusted / CMSR /
  // Helper to players under the squad bar. Admins never depend on it.
  const [canGrantBadgeAnySquad, setCanGrantBadgeAnySquad] = useState(false);
  // "Links & emails in chat" switch (RTDB /links_allowed). OFF by default:
  // links stay blocked for players until an admin turns it on in Admin
  // Dashboard → Restrictions. Mirrored into Helper/linksSwitch.js so every
  // validateContent call site honours it; this state is for the UI.
  const [linksAllowed, setLinksAllowedState] = useState(false);
  const [tradingServerLink, setTradingServerLink] = useState(null); // Trading server link from admin servers



  const [isAdmin, setIsAdmin] = useState(false);
  const [isInActiveGame, setIsInActiveGame] = useState(false); // ✅ Track if user is in active game
  const [acceptedInviteRoom, setAcceptedInviteRoom] = useState(null); // ✅ { roomId, gameType } from toast accept
  const [user, setUser] = useState({
    id: null,
    // selectedFruits: [],
    // isReminderEnabled: false,
    // isSelectedReminderEnabled: false,
    displayName: '',
    avatar: null,
    // rewardPoints: 0,
    isBlock: false,
    fcmToken: null,
    lastActivity: null,
    online: false,
    isPro: false,
    createdAt: null


  });

  const [loading, setLoading] = useState(false);
  const [catalogStatus, setCatalogStatus] = useState('ready');
  const [isRTDBConnected, setIsRTDBConnected] = useState(true); // optimistic — avoids blocking sends before first Firebase handshake

  // Ban state — email-keyed and device-keyed are tracked separately so a
  // banned user can't escape by re-registering with a fresh email on the
  // same device. `isUserBlocked` is the OR of both — gates should read it
  // instead of either flag in isolation.
  const [_isEmailBanned, setIsEmailBanned] = useState(false);
  const [_isDeviceBanned, setIsDeviceBanned] = useState(false);
  const isUserBlocked = _isEmailBanned || _isDeviceBanned;
  const [strikeInfo, setStrikeInfo] = useState(null);
  // Full payload from `banned_devices/{fp}` when this device is flagged.
  // Carries the email + userId of the ORIGINAL banned account so the
  // ban-card UI can show "your associated account is banned" copy.
  const [deviceBanInfo, setDeviceBanInfo] = useState(null);

  // const [robloxUsername, setRobloxUsername] = useState('');
  const robloxUsernameRef = useRef('');
  // Last isPro value known to be in RTDB (users/{uid} read at login, or our own
  // last write) so updateUserProStatus only writes when the value changes —
  // every /users write fans out to two Cloud Functions.
  const lastKnownIsProRef = useRef({ uid: null, value: undefined });

  // Keep localState.theme in a ref so the Appearance listener can read it without stale closures
  const themeSettingRef = useRef(localState.theme);
  useEffect(() => { themeSettingRef.current = localState.theme; }, [localState.theme]);

  // Track theme changes from useColorScheme
  useEffect(() => {
    setTheme(resolveTheme(localState.theme, colorScheme));
  }, [localState.theme, colorScheme]);

  // Robust fallback: Appearance.addChangeListener catches system theme changes
  // even when useColorScheme hook doesn't re-trigger (known RN issue on some devices)
  useEffect(() => {
    const sub = Appearance.addChangeListener(({ colorScheme: newScheme }) => {
      if (themeSettingRef.current === 'system') {
        setTheme(newScheme || 'light');
      }
    });
    return () => sub?.remove();
  }, []);

  // const isAdmin = user?.id  ? user?.id == '3CAAolfaX3UE3BLTZ7ghFbNnY513' : false

  // ✅ Store updateLocalState in ref to avoid dependency issues
  const updateLocalStateRef = useRef(updateLocalState);
  useEffect(() => {
    updateLocalStateRef.current = updateLocalState;
  }, [updateLocalState]);

  // ✅ Keep localState accessible via ref for memoized callbacks (avoids stale closures)
  const localStateRef = useRef(localState);
  // fetchStockData: the run in flight, and when the CDN was last asked for newer values.
  const stockFetchRef = useRef(null);
  const lastFeedCheckRef = useRef(0);
  useEffect(() => {
    localStateRef.current = localState;
  }, [localState]);

  // ✅ Memoize updateLocalStateAndDatabase to prevent infinite loops and duplicate writes
  const updateLocalStateAndDatabase = useCallback(async (keyOrUpdates, value) => {
    try {
      let updates = {};

      if (typeof keyOrUpdates === 'string') {
        updates = { [keyOrUpdates]: value };
        await updateLocalStateRef.current(keyOrUpdates, value); // ✅ Use ref to avoid dependency
      } else if (typeof keyOrUpdates === 'object') {
        updates = keyOrUpdates;
        for (const [key, val] of Object.entries(updates)) {
          await updateLocalStateRef.current(key, val); // ✅ Use ref to avoid dependency
        }
      } else {
        throw new Error('Invalid arguments for update.');
      }

      // ✅ Update in-memory user state and Firebase in one functional update (prevents duplicate writes)
      setUser((prev) => {
        // ✅ Check if updates are actually different to prevent duplicate writes
        const hasChanges = Object.keys(updates).some(key => prev[key] !== updates[key]);
        if (!hasChanges && prev?.id) {
          // No changes, skip Firebase write
          return prev;
        }

        const updatedUser = { ...prev, ...updates };

        // ✅ Update Firebase only if user is logged in and there are actual changes
        // ✅ Exclude 'online' field from user data (it's stored in presence/{uid} node)
        if (prev?.id && appdatabase && hasChanges) {
          const userRef = ref(appdatabase, `users/${prev.id}`);
          const userDataUpdates = { ...updates };
          delete userDataUpdates.online; // ✅ Don't sync online to user data
          update(userRef, userDataUpdates).catch((error) => {
            // Silently handle Firebase errors
          });
        }

        return updatedUser;
      });
    } catch (error) {
      // console.error('❌ Error updating user state or database:', error);
    }
  }, [appdatabase]); // ✅ Removed updateLocalState from deps, using ref instead



  // ✅ Use ref to track if flag has been set for current user (prevents infinite loop)
  const flagSetForUserRef = useRef(null);
  const updateLocalStateAndDatabaseRef = useRef(updateLocalStateAndDatabase);

  // ✅ Keep ref updated with latest function
  useEffect(() => {
    updateLocalStateAndDatabaseRef.current = updateLocalStateAndDatabase;
  }, [updateLocalStateAndDatabase]);

  // ✅ PERF FIX #8: Removed user?.flage from deps to prevent circular re-triggering.
  // The effect itself calls setUser({...prev, flage}), which changed user?.flage,
  // which re-triggered this effect. Now we use a ref to track the current flag state.
  const userFlageRef = useRef(user?.flage);
  useEffect(() => { userFlageRef.current = user?.flage; }, [user?.flage]);

  // Country flag (Code/Helper/countryFlag.js): saved for every signed-in user,
  // admins included, and refreshed when the device region changes. It is a
  // moderation aid that only admins ever see, so there is no user switch and
  // nothing is ever cleared. One write per sign-in at most; none when the
  // stored flag already matches.
  useEffect(() => {
    if (!user?.id || !appdatabase) return;
    const flagValue = getFlag();
    if (!flagValue) return;
    const alreadyChecked = flagSetForUserRef.current === user.id;
    if (alreadyChecked && userFlageRef.current === flagValue) return;
    flagSetForUserRef.current = user.id;
    if (userFlageRef.current !== flagValue) {
      updateLocalStateAndDatabaseRef.current({ flage: flagValue });
    }
  }, [user?.id, appdatabase]);

  // ✅ Memoize resetUserState to prevent unnecessary re-renders
  const resetUserState = useCallback(() => {
    setUser({
      id: null,
      // selectedFruits: [],
      // isReminderEnabled: false,
      // isSelectedReminderEnabled: false,
      displayName: '',
      avatar: null,
      // rewardPoints: 0,
      isBlock: false,
      fcmToken: null,
      lastActivity: null,
      online: false,
      isPro: false,
      createdAt: null
    });
    setIsAdmin(false);
  }, []); // No dependencies, so it never re-creates

  // Minimal-profile recovery (2026-09-29). When no login read gets through,
  // handleUserLogin keeps the user signed in on a minimal profile (no roles,
  // no profile fields). Its comment said a reconnect would re-run it, but
  // nothing did before the next auth change, so the stripped profile lasted
  // the whole session. This waits for RTDB to report connected (at once if it
  // already is) and re-runs it for the same user.
  //
  // 2026-10-01: a connected socket is not a fast one. On a slow phone, reads
  // pass the 10 s cap with RTDB still connected, so the reload fired at once,
  // timed out the same way three times in ~30 s and gave up. The profile
  // then stayed stripped all session (Lv.1, 0 XP, no Pro). It also never ran
  // at all when only SOME reads failed. Now: any failed read schedules a
  // reload, each run waits for connected and then backs off, and the
  // reloads (which no longer gate the splash) get a longer cap.
  const handleUserLoginRef = useRef(null);
  const profileReloadRef = useRef({ uid: null, unsub: null, timer: null, runs: 0 });
  // What the user state currently holds for whom: 'minimal' | 'partial' | 'full'.
  // A reload that gets less than that must not replace it.
  const profileLevelRef = useRef({ uid: null, level: null });
  const cancelProfileReload = useCallback(() => {
    const pending = profileReloadRef.current;
    if (pending.unsub) {
      pending.unsub();
      pending.unsub = null;
    }
    if (pending.timer) {
      clearTimeout(pending.timer);
      pending.timer = null;
    }
  }, []);
  const reloadProfileWhenConnected = useCallback((uid) => {
    const pending = profileReloadRef.current;
    if (pending.uid !== uid) {
      pending.uid = uid;
      pending.runs = 0;
    }
    if (pending.unsub || pending.timer || pending.runs >= PROFILE_RELOAD_DELAYS.length) return;
    pending.unsub = onValue(ref(appdatabase, '.info/connected'), (snap) => {
      if (snap.val() !== true) return;
      cancelProfileReload();
      pending.timer = setTimeout(() => {
        pending.timer = null;
        pending.runs += 1;
        if (auth.currentUser?.uid === uid) handleUserLoginRef.current?.(auth.currentUser, { reload: true });
      }, PROFILE_RELOAD_DELAYS[pending.runs]);
    });
  }, [cancelProfileReload]);

  // ✅ Memoize handleUserLogin
  const handleUserLogin = useCallback(async (loggedInUser, { reload = false } = {}) => {
    if (!loggedInUser) {
      lastKnownIsProRef.current = { uid: null, value: undefined };
      setSquadUser(null); // signed out: Squad Pro stops counting on this phone
      resetUserState(); // No longer recreates resetUserState
      return;
    }
    try {
      const userId = loggedInUser.uid;
      const userRef = ref(appdatabase, `users/${userId}`);

      // 2026-09-04: a read that FAILS (offline, denied, hung socket) must never
      // look like "this user has no record" — that path used to run the
      // new-user branch and could overwrite a real profile, or hang forever
      // leaving Firebase signed in while the UI stayed logged out. Every read
      // below is capped at 10 s and failures are tagged READ_FAILED.
      const READ_FAILED = Symbol('read-failed');
      let readsUnreachable = false;
      // Some read failed, so `existing` may lack fields the user really has:
      // show what we got, and reload (see reloadProfileWhenConnected).
      let readsPartial = false;
      // Projection fields whose read FAILED, as opposed to coming back empty.
      // The self-heal writes below must never treat these as missing.
      const failedFields = new Set();
      // Reloads run behind the UI, not the splash, so they can wait longer.
      const withTimeout = (p, ms = reload ? 20000 : 10000) => Promise.race([
        p,
        new Promise((_, reject) => setTimeout(() => reject(new Error('read-timeout')), ms)),
      ]);

      // ── RTDB-read reduction (login is the #1 RTDB read source) ─────────
      // This used to fan out into ~21 individual RTDB leaf reads
      // (users/{uid}/email, /displayName, /admin, …) on every login. Most of
      // those fields are now mirrored into Supabase (user_identity /
      // user_roles / user_cosmetics / user_roblox), so we read them there and
      // only hit RTDB for the handful of leaves not yet mirrored.
      //
      // RTDB stays the source of truth — every write path is unchanged and the
      // mirror CF keeps Supabase fresh. If the Supabase identity row is missing
      // (brand-new user, mirror lag, or a not-yet-authed Supabase session) we
      // fall back to the original full RTDB projection, so behaviour is
      // identical in every edge case; we only skip the RTDB reads on the common
      // path where the mirror already has the row. A partial mirror (identity
      // present but roles/cosmetics missing) selectively re-reads just those
      // leaves from RTDB so isPro / role flags can never be transiently lost.
      // No email / decodedEmail (round 2, 2026-09): the own email comes from
      // Firebase Auth and lives in users_private/{uid}, not users/{uid}.
      // `dateOfBirth` stays as the pre-migration fallback for the own DOB.
      const PROJECTION = [
        'createdAt',
        'displayName', 'avatar', 'userName',
        'isPro', 'admin', 'isModerator', 'isBabyMod', 'isTrusted', 'isCMSR', 'isArtCMSR', 'isHelper',
        'topBadge', 'flage', 'dateOfBirth', 'lastProfileEditAt',
        'rewardPoints', 'isPlaying',
        'chatOffTrade', 'chatOffGeneral',
      ];
      // Leaves not yet mirrored to Supabase — still authoritative on RTDB.
      // `flage` stays here too: the mirror renames it to `flag`, so reading the
      // original leaf keeps country flags exactly correct.
      const RTDB_ONLY = ['userName', 'flage', 'rewardPoints', 'isPlaying', 'chatOffTrade', 'chatOffGeneral'];

      // Startup instrumentation (2026-09-21). These reads gate the boot splash:
      // 4 Supabase calls + 6 RTDB leaves + xp = 11 round trips, each capped at
      // 10s by withTimeout. They run in parallel, so the splash costs roughly
      // the slowest one - but on a bad connection that is the 10s cap, and the
      // user stares at the logo the whole time. Nobody has ever measured what
      // this actually costs in the field, so measure it.
      // 2026-09-29: the Supabase calls had no cap, so one hung request held the
      // splash far past 10 s (p90 43 s on logins where every read failed). A
      // capped call that gives up is a miss, which the RTDB fallbacks handle.
      const _profileReadsAt = Date.now();
      const [identityRow, rolesRow, cosmeticsRow, robloxRow, rtdbOnlySnaps, xpSnap, privateSnap] = await Promise.all([
        withTimeout(getIdentity(userId)).catch(() => null),
        withTimeout(getRoles(userId)).catch(() => null),
        withTimeout(getCosmetics(userId)).catch(() => null),
        withTimeout(getRoblox(userId)).catch(() => null),
        Promise.all(RTDB_ONLY.map((f) => withTimeout(get(ref(appdatabase, `users/${userId}/${f}`))).catch(() => null))),
        withTimeout(get(ref(appdatabase, `users/${userId}/xp`))).catch(() => null),
        // Own users_private/{uid} ({ email, dateOfBirth }) — owner-readable only.
        withTimeout(get(ref(appdatabase, `users_private/${userId}`))).catch(() => null),
      ]);
      logStartupTiming('startup_profile_reads', {
        ms: Date.now() - _profileReadsAt,
        supabase_ok: [identityRow, rolesRow, cosmeticsRow, robloxRow].filter(Boolean).length,
        rtdb_ok: rtdbOnlySnaps.filter(Boolean).length,
        rtdb_total: RTDB_ONLY.length,
      });

      // A failed RTDB read is null here; a successful one is a snapshot even
      // when the leaf does not exist.
      if (rtdbOnlySnaps.some((s) => !s) || !xpSnap || !privateSnap) readsPartial = true;

      const xpVal = xpSnap && xpSnap.exists() ? xpSnap.val() : undefined;
      const rtdbOnly = {};
      RTDB_ONLY.forEach((f, i) => {
        const s = rtdbOnlySnaps[i];
        if (s && s.exists()) rtdbOnly[f] = s.val();
      });

      let existing = null;
      if (identityRow) {
        // Map mirrored Supabase rows back onto the RTDB leaf names the rest of
        // this function (and the app) consume. Only present keys are set,
        // matching how the old per-snapshot rebuild behaved.
        existing = { ...rtdbOnly };
        if (identityRow.createdAt != null)         existing.createdAt = identityRow.createdAt;
        if (identityRow.displayName != null)       existing.displayName = identityRow.displayName;
        if (identityRow.avatar != null)            existing.avatar = identityRow.avatar;
        if (identityRow.dateOfBirth != null)       existing.dateOfBirth = identityRow.dateOfBirth;
        if (identityRow.lastProfileEditAt != null) existing.lastProfileEditAt = identityRow.lastProfileEditAt;
        if (identityRow.OS != null)                existing.OS = identityRow.OS;
        if (cosmeticsRow) {
          existing.isPro = cosmeticsRow.isPro;
          if (cosmeticsRow.topBadge != null) existing.topBadge = cosmeticsRow.topBadge;
        }
        if (rolesRow) {
          existing.admin = rolesRow.isAdmin;
          existing.isModerator = rolesRow.isModerator;
          existing.isBabyMod = rolesRow.isBabyMod;
          existing.isTrusted = rolesRow.isTrusted;
          existing.isCMSR = rolesRow.isCMSR;
          existing.isArtCMSR = rolesRow.isArtCMSR;
          existing.isHelper = rolesRow.isHelper;
        }
        // Selective RTDB fallback for any table the mirror hasn't filled yet.
        const missing = [];
        if (!cosmeticsRow) missing.push('isPro', 'topBadge');
        if (!rolesRow) missing.push('admin', 'isModerator', 'isBabyMod', 'isTrusted', 'isCMSR', 'isArtCMSR', 'isHelper');
        if (missing.length) {
          const snaps = await Promise.all(
            missing.map((p) => withTimeout(get(ref(appdatabase, `users/${userId}/${p}`))).catch(() => null))
          );
          missing.forEach((p, i) => {
            if (!snaps[i]) readsPartial = true;
            else if (snaps[i].exists()) existing[p] = snaps[i].val();
          });
        }
        if (xpVal !== undefined) existing.xp = xpVal;
      } else if (rtdbOnlySnaps.every((s) => !s) && !xpSnap && !privateSnap) {
        // Every RTDB read above already failed (in the field: at the 10 s cap),
        // so the full projection below would fail the same way; it only added
        // a second 10 s of splash (2026-09-29: these users waited a median 22 s).
        readsUnreachable = true;
      } else {
        // Supabase identity miss → authoritative full RTDB projection (the
        // original path). Disambiguates brand-new vs mirror-lag so we never
        // clobber an existing RTDB user by treating them as new.
        const fieldSnaps = await Promise.all(
          PROJECTION.map((f) => withTimeout(get(ref(appdatabase, `users/${userId}/${f}`))).catch(() => READ_FAILED))
        );
        const anyExists = fieldSnaps.some((s) => s && s !== READ_FAILED && s.exists()) || xpVal !== undefined;
        PROJECTION.forEach((f, i) => { if (fieldSnaps[i] === READ_FAILED) failedFields.add(f); });
        if (failedFields.size) readsPartial = true;
        if (anyExists) {
          existing = {};
          PROJECTION.forEach((f, i) => {
            if (fieldSnaps[i] && fieldSnaps[i] !== READ_FAILED && fieldSnaps[i].exists()) existing[f] = fieldSnaps[i].val();
          });
          if (xpVal !== undefined) existing.xp = xpVal;
        } else if (failedFields.size) {
          // Nothing found, but some reads failed → we cannot tell new from
          // existing. (This used to require EVERY read to fail; with only
          // some failing, an existing user ran the new-user branch below and
          // had createNewUser's defaults merged over their real record.)
          readsUnreachable = true;
        }
      }

      if (existing === null && readsUnreachable) {
        // Backend unreachable: keep the user SIGNED IN with a minimal profile
        // (no RTDB writes — never treat an existing user as new here). The full
        // record loads as soon as RTDB reconnects (reloadProfileWhenConnected).
        logAuthEvent(`auth_login_reads_unreachable uid=${userId} reload=${reload ? 1 : 0}`, 'auth_login_reads_unreachable');
        // A failed reload keeps whatever profile is already on screen.
        if (profileLevelRef.current.uid !== userId) {
          const minimal = {
            id: userId,
            email: loggedInUser.email || null,
            displayName: loggedInUser.displayName || 'Anonymous',
            avatar: loggedInUser.photoURL || null,
            createdAt: authCreatedAtMs(loggedInUser),
            // Fields are missing because they weren't read, not because the
            // user lacks them: gates like the DOB prompt must wait (App.js).
            profileIncomplete: true,
          };
          setCurrentuserEmail(loggedInUser.email);
          setUser(minimal);
          profileLevelRef.current = { uid: userId, level: 'minimal' };
        }
        reloadProfileWhenConnected(userId);
        return;
      }

      const exists = existing !== null;
      let userData;

      // Admin identity comes from the real, already-mirrored role flag
      // (RTDB users/{uid}/admin → Supabase user_roles.is_admin) — the same
      // field every badge and profile read already trusts. To make someone an
      // owner, set that flag; there is no UID hardcoded anywhere any more.
      // The founder emails stay ONLY as a bootstrap so the first admin can
      // always sign in and set the flag on others (and can never be locked out
      // by a bad write). Always assign, so a revoked flag actually clears.
      const makeadmin = loggedInUser.email === 'thesolanalabs@gmail.com' || loggedInUser.email === 'sohailnasir74business@gmail.com' || loggedInUser.email === 'sohailnasir74@gmail.com';
      setIsAdmin(makeadmin || existing?.admin === true);
      setCurrentuserEmail(loggedInUser.email)

      if (exists) {
        // ⏳ USER EXISTS → existing built above (Supabase mirror or RTDB fallback)
        // (The old email "self-heal" into users/{uid} is gone — see the
        // users_private block below.)

        userData = {
          ...existing,
          id: userId,
          createdAt: existing.createdAt || authCreatedAtMs(loggedInUser)   // fallback if missing
        };

        // Platform ('android' | 'ios') on the user record, for the admin-only
        // line in the profile drawer. Written only when missing or changed
        // (the account moved to another phone), so most sign-ins write nothing.
        if (existing.OS !== Platform.OS) {
          userData.OS = Platform.OS;
          update(userRef, { OS: Platform.OS }).catch(() => {});
        }

        // ✅ SELF-HEALING: Persist createdAt to RTDB if it was missing
        // so other users (e.g. BottomDrawer) can see the joined date
        if (!existing.createdAt && userData.createdAt && !failedFields.has('createdAt')) {
          update(userRef, { createdAt: userData.createdAt }).catch(() => {});
        }

        // ✅ SELF-HEALING: Fix users stuck with 'Anonymous' or empty displayName
        if ((!userData.displayName || userData.displayName === 'Anonymous') && !failedFields.has('displayName')) {
          const newName = generateOnePieceUsername();
          if (newName) {
            userData.displayName = newName;
            await update(userRef, { displayName: newName }).catch(() => {});
          }
        }

      } else {
        // 🆕 NEW USER → Set createdAt once
        userData = {
          ...createNewUser(userId, loggedInUser, robloxUsernameRef?.current),
          createdAt: authCreatedAtMs(loggedInUser)
        };

        // update() instead of set(): identical for a genuinely new node, but if
        // this branch is ever reached for an existing user it merges instead
        // of wiping fields the projection does not carry (roles, coins, shop…).
        await update(userRef, userData);
      }

      // Round 2 (2026-09): email and date of birth live in users_private/{uid}
      // (owner + staff only), never on the publicly readable users/{uid}. The
      // own email is whatever Firebase Auth says. The DOB is the private copy,
      // else the pre-migration one (own Supabase row / users/{uid}/dateOfBirth).
      // Whatever the private node lacks is written there — fire-and-forget,
      // sign-in never waits on it.
      const privateData = privateSnap && privateSnap.exists() ? (privateSnap.val() || {}) : {};
      const authEmail = loggedInUser.email ? loggedInUser.email.trim().toLowerCase() : null;
      const dateOfBirth = privateData.dateOfBirth || userData.dateOfBirth || null;
      const privateUpdates = {};
      if (authEmail && privateData.email !== authEmail) privateUpdates.email = authEmail;
      if (dateOfBirth && !privateData.dateOfBirth) privateUpdates.dateOfBirth = dateOfBirth;
      if (Object.keys(privateUpdates).length) saveOwnPrivateProfile(appdatabase, userId, privateUpdates);
      // Local state only (News feedback, email opt-in, DOB gate) — set after
      // the users/{uid} write above so neither ever lands there.
      userData.email = loggedInUser.email || null;
      userData.dateOfBirth = dateOfBirth;

      // Merge Supabase roblox fields. Supabase wins; fall back to whatever
      // PROJECTION returned (brand-new user: robloxUsernameRef from signup).
      if (robloxRow) {
        userData.robloxUsername = robloxRow.robloxUsername ?? userData.robloxUsername ?? null;
        userData.robloxUserId = robloxRow.robloxUserId ?? userData.robloxUserId ?? null;
        userData.robloxUsernameVerified = robloxRow.robloxUsernameVerified ?? false;
      }

      lastKnownIsProRef.current = {
        uid: userId,
        value: typeof userData?.isPro === 'boolean' ? userData.isPro : undefined,
      };
      // A reload that is itself partial merges over the profile on screen, so
      // a field it failed to read keeps the value an earlier run got.
      if (readsPartial) userData.profileIncomplete = true;
      const keepEarlier = reload && readsPartial && profileLevelRef.current.uid === userId;
      setUser(keepEarlier ? (prev) => ({ ...prev, ...userData }) : userData);
      profileLevelRef.current = { uid: userId, level: readsPartial ? 'partial' : 'full' };
      if (readsPartial) {
        logStartupTiming('profile_reads_partial', { reload: reload ? 1 : 0 });
        reloadProfileWhenConnected(userId);
      } else if (reload) {
        logStartupTiming('profile_reload_ok', { runs: profileReloadRef.current.runs });
      }

      // 🔥 Crashlytics: tag this user so crash reports show who was affected
      try {
        const crashlyticsInstance = getCrashlytics();
        setCrashlyticsUserId(crashlyticsInstance, userId);
        if (loggedInUser.email) setCrashlyticsAttribute(crashlyticsInstance, 'email', loggedInUser.email);
        if (userData.displayName) setCrashlyticsAttribute(crashlyticsInstance, 'displayName', userData.displayName);
      } catch (_) {}

      // 🔥 Refresh and update FCM token.
      // Fire-and-forget on purpose. This runs after setUser() above, so the
      // user state the tree renders from is already in place and nothing on
      // screen is waiting on it — but awaiting it held the boot splash up for
      // a full network round trip on first launch. Failures are already
      // non-fatal (a missing token only costs push delivery until next login).
      registerForNotifications(userId).catch(() => {});

      // Stamp the current device's fingerprint on users/{uid}/deviceId so
      // mirrorBanToDevice can lock this device when the account is banned
      // from any other session. Best-effort, fire-and-forget — failure here
      // (Keychain locked, RTDB write rejected) only weakens device-ban
      // enforcement for the current session, not core auth.
      // 2026-09: deviceId is not part of the login projection above, so read
      // the single leaf first and only write when it differs — a read is far
      // cheaper than a /users write (which fires two Cloud Functions). A
      // failed read falls through to the write, i.e. the previous behaviour.
      getDeviceFingerprint().then(async (fp) => {
        if (!fp) return;
        let current;
        try {
          const snap = await get(ref(appdatabase, `users/${userId}/deviceId`));
          current = snap && snap.exists() ? snap.val() : undefined;
        } catch (_) {
          current = undefined;
        }
        if (current === fp) return;
        update(ref(appdatabase, `users/${userId}`), { deviceId: fp }).catch(() => {});
      }).catch(() => {});

    } catch (error) {
      // console.error("❌ Auth state change error:", error);
    }
  }, [appdatabase, resetUserState, reloadProfileWhenConnected]); // ✅ Uses memoized resetUserState
  useEffect(() => {
    handleUserLoginRef.current = handleUserLogin;
  }, [handleUserLogin]);
  // ✅ PERF FIX #10: Removed duplicate registerForNotifications useEffect.
  // FCM registration is already called in handleUserLogin (line 277) and
  // onAuthStateChanged (line 312). This extra useEffect was a 3rd redundant call.


  // ✅ Ensure useEffect runs only when necessary
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (loggedInUser) => {
      // A new auth state supersedes any profile reload queued for the old one.
      cancelProfileReload();
      // ── Silent sign-out attribution + one silent Google re-login per launch ──
      if (!loggedInUser) {
        const prevUid = _lastAuthUid;
        _lastAuthUid = null;
        // The app's own sign-outs (Settings logout, account deletion, the
        // unverified-email checks) are not drops: log the reason as a
        // breadcrumb only, and never silently sign that user back in.
        const intent = takeSignOutIntent();
        if (intent && prevUid) {
          logAuthEvent(`auth_signed_out reason=${intent} prevUid=${prevUid} msSinceLaunch=${Date.now() - _launchedAt}`);
        }
        if (!intent && !_silentReloginTried) {
          _silentReloginTried = true;
          try {
            ensureGoogleSignInConfigured();
            const hasPrev = typeof GoogleSignin.hasPreviousSignIn === 'function'
              ? GoogleSignin.hasPreviousSignIn()
              : false;
            if (hasPrev) {
              const res = await GoogleSignin.signInSilently();
              const idToken = res?.idToken || res?.data?.idToken;
              if (idToken) {
                // With the access token: see SigninDrawer (RNFB 25 + Android).
                const accessToken = await GoogleSignin.getTokens()
                  .then((tk) => tk?.accessToken || null)
                  .catch(() => null);
                await signInWithCredential(auth, GoogleAuthProvider.credential(idToken, accessToken));
                logAuthEvent(`auth_silent_relogin_ok hadPrevUid=${prevUid ? 1 : 0} msSinceLaunch=${Date.now() - _launchedAt}`);
                return; // this listener fires again with the restored user
              }
            }
          } catch (e) {
            logAuthEvent(`auth_silent_relogin_failed code=${e?.code || ''} msg=${String(e?.message || '').slice(0, 80)}`);
          }
        }
        if (!intent && prevUid) {
          logAuthEvent(`auth_signed_out reason=native-null prevUid=${prevUid} msSinceLaunch=${Date.now() - _launchedAt}`, 'auth_signed_out_native_null');
        }
      } else {
        _lastAuthUid = loggedInUser.uid;
      }

      // Enforce email verification ONLY for the email/password provider.
      // onAuthStateChanged fires with the PERSISTED session on every cold
      // start / token refresh, so signing out every emailVerified=false user
      // here was logging social-login users out on each launch — Apple (and
      // some Google) accounts report emailVerified=false. Email/password
      // verification is already enforced at sign-in (SigninDrawer register +
      // login both sign the user out until verified), so this is just a
      // backstop for that one provider; trusted social providers pass through.
      // 2026-09-29: in practice it was almost never a backstop — 190 of 191 of
      // these sign-outs in a week came mid-session, i.e. while the drawer was
      // still sending the verification email. Signing out under it either
      // stopped the email (no current user to send it for) or made the
      // drawer's own signOut fail, which swapped its "check your inbox" modal
      // for "Failed to sign in". So give the drawer a few seconds, and only
      // sign out a user who is still here: a restored session, or a drawer
      // flow that failed part-way.
      const isPasswordUser = !!loggedInUser?.providerData?.some(p => p?.providerId === 'password');
      if (loggedInUser && isPasswordUser && !loggedInUser.emailVerified) {
        const uid = loggedInUser.uid;
        setTimeout(() => {
          if (auth.currentUser?.uid !== uid) return; // the drawer already signed out
          markSignOutIntent('password-unverified'); // logged when the null arrives
          signOut(auth).catch(() => {});
        }, 3000);
        return;
      }

      requestIdleCallback(async () => {
        // isAppReady is ONLY the boot-splash gate (App.js calls
        // RNBootSplash.hide on it — nothing else reads it), so what we await
        // before setting it is exactly what a first-launch user spends staring
        // at the logo. Everything that does not have to be on screen before
        // the first frame belongs below it, not above.
        try {
          // This one DOES gate the splash: it ends in setUser(), and the whole
          // tree renders from that user object. Showing the UI first would
          // flash a signed-out app at an already signed-in user.
          // It swallows its own errors internally, so it should not throw.
          await handleUserLogin(loggedInUser);
        } catch (e) {
          logAuthEvent(`auth_handle_login_failed msg=${String(e?.message || e).slice(0, 80)}`);
        } finally {
          // In `finally` so a throw above can never strand the splash on
          // screen forever. Before this change the splash hide sat at the very
          // end of this callback with two un-caught awaits in front of it —
          // one rejection there and the user was left looking at the logo with
          // no way out but a reinstall.
          // Time-to-interactive, not time-to-first-draw. `am start -W` stops
          // when MainActivity draws (~235ms on a release build), which is only
          // the splash appearing. THIS is the moment the user can actually use
          // the app, and it sits behind handleUserLogin's 13 network calls.
          // Pair it with startup_profile_reads above to see how much of the
          // wait is the network versus everything else.
          logStartupTiming('startup_ready', { ms: Date.now() - _launchedAt });
          await updateLocalState('isAppReady', true);
        }

        // ── Below here: background hydration. Never block the first frame. ──
        //
        // registerForNotifications is deliberately NOT called here.
        // handleUserLogin already registers the FCM token (see "Refresh and
        // update FCM token" in it), so the call that used to sit on this line
        // was a second identical network round trip on every single login —
        // and it was awaited, so the splash paid for both.
        if (loggedInUser?.uid) {
          // Hydrate localState.bannedUsers from Supabase user_blocks once per
          // login. The list lives in MMKV across launches, so subsequent
          // block/unblock writes still update it locally + RTDB (mirror CF
          // replays to Supabase). This seed only runs at sign-in to cover
          // first-install or device-switch cases where MMKV is empty — and in
          // exactly that case (fresh install) there is nothing to hydrate, so
          // letting it land a moment after the first frame costs nothing.
          // RTDB fallback (full /users/{uid}/blocked_users read) only fires
          // if Supabase returns an error — null result for "no blocks" is
          // an empty Set, not an error.
          try {
            const supaBlocks = await getBlocks(loggedInUser.uid);
            if (supaBlocks instanceof Set) {
              await updateLocalState('bannedUsers', [...supaBlocks]);
            } else if (appdatabase) {
              const snap = await get(ref(appdatabase, `users/${loggedInUser.uid}/blocked_users`));
              const obj = snap.exists() ? (snap.val() || {}) : {};
              await updateLocalState('bannedUsers', Object.keys(obj));
            }
          } catch {}
        }
      });
    });

    return () => unsubscribe();
  }, []);



  useEffect(() => {
    const fetchAPIKeys = async () => {
      try {
        const apiRef = ref(appdatabase, 'api');
        const paywallSecondOnlyFlagRef = ref(appdatabase, 'single_offer_wall');
        const freeRef = ref(appdatabase, 'free_translation');

        const [snapshotApi, paywallSecondOnlyFlag, snapshotFree] = await Promise.all([
          get(apiRef),
          get(paywallSecondOnlyFlagRef),
          get(freeRef),
        ]);

        if (snapshotApi.exists()) {
          const value = snapshotApi.val();
          setApi(value);
        } else {
          // console.warn('⚠️ No Google Translate API key found at /api');
        }

        if (snapshotFree.exists()) {
          const value = snapshotFree.val();
          setFreeTranslation(value);
        } else {
          // console.warn('⚠️ No free translation key found at /free_translation');
        }
        if (paywallSecondOnlyFlag.exists()) {
          const value = paywallSecondOnlyFlag.val();
          // console.log('chec', value)
          setSingle_offer_wall(value);
          // console.log('🔑 [Firebase] Free Translation Key from /free_translation:', value);
        } else {
          console.warn('⚠️ No free translation key found at /free_translation');
        }


      } catch (error) {
        // console.error('🔥 Error fetching API keys from Firebase:', error);
      }
    };

    fetchAPIKeys();
  }, []);

  // Moderator ban/mute kill switch — live subscription so an admin flipping it
  // takes effect on every moderator's device immediately. Default stays ON;
  // only an explicit `false` strips ban/mute/strike from moderators.
  // NOTE: requires an RTDB read rule on /mod_controls_enabled — without it the
  // read is denied and the flag stays ON (the OFF state would not propagate).
  useEffect(() => {
    if (!appdatabase) return;
    const r = ref(appdatabase, 'mod_controls_enabled');
    const unsub = onValue(
      r,
      (snap) => setModControlsEnabled(snap.val() !== false),
      () => { /* denied / offline → leave ON */ }
    );
    return () => { try { unsub(); } catch (e) { /* noop */ } };
  }, [appdatabase]);

  // Staff elections switch: live, so turning it on reaches open apps at once.
  // One tiny leaf for the whole session; denied/offline leaves it OFF.
  useEffect(() => {
    if (!appdatabase) return;
    const unsub = onValue(
      ref(appdatabase, 'elections_enabled'),
      (snap) => setElectionsEnabled(snap.val() === true),
      () => { /* denied / offline → stay OFF */ }
    );
    return () => { try { unsub(); } catch (e) { /* noop */ } };
    // appdatabase is a module-level constant, not a reactive dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appdatabase]);

  // "Links & emails in chat" switch: live, so flipping it reaches open apps
  // at once. The module flag is what validateContent reads; the state drives
  // the one explicit link check in GroupMessageInput. Denied/offline → OFF.
  useEffect(() => {
    if (!appdatabase) return;
    const unsub = onValue(
      ref(appdatabase, 'links_allowed'),
      (snap) => {
        const on = snap.val() === true;
        setLinksAllowed(on);
        setLinksAllowedState(on);
      },
      () => { setLinksAllowed(false); setLinksAllowedState(false); }
    );
    return () => { try { unsub(); } catch (e) { /* noop */ } };
    // appdatabase is a module-level constant, not a reactive dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appdatabase]);

  // Delegated MOD / JMD grant for the signed-in user. One leaf listener on
  // /jmd_granters/{uid} — negligible RTDB cost, and a revoke reaches the
  // device immediately. Denied/offline reads leave the flag OFF (fail closed).
  useEffect(() => {
    if (!appdatabase || !user?.id) { setCanGrantJmd(false); return; }
    const unsub = onValue(
      ref(appdatabase, `jmd_granters/${user.id}`),
      (snap) => setCanGrantJmd(!!(snap && snap.exists() && snap.val() !== false)),
      () => setCanGrantJmd(false),
    );
    return () => { try { unsub(); } catch (e) { /* noop */ } };
  }, [user?.id]);

  // Custom badge definitions (RTDB /custom_badges): one listener for the
  // session, read by every badge rail (Code/Helper/customBadges.js).
  useEffect(() => {
    if (!appdatabase) return;
    try { startCustomBadgeRegistry(appdatabase); } catch (e) { /* cosmetic */ }
  }, []);

  // Badge Access for the signed-in user — same one-leaf pattern, fail closed.
  useEffect(() => {
    if (!appdatabase || !user?.id) { setCanGrantBadgeAnySquad(false); return; }
    const unsub = onValue(
      ref(appdatabase, `badge_granters/${user.id}`),
      (snap) => setCanGrantBadgeAnySquad(!!(snap && snap.exists() && snap.val() !== false)),
      () => setCanGrantBadgeAnySquad(false),
    );
    return () => { try { unsub(); } catch (e) { /* noop */ } };
  }, [user?.id]);

  // Live role flags for the signed-in user (2026-09-04): a demoted moderator /
  // junior mod loses the powers immediately instead of at next login. Two leaf
  // listeners for the whole session — negligible RTDB cost. Denied/offline
  // reads keep the current value.
  useEffect(() => {
    if (!appdatabase || !user?.id) return;
    const uid = user.id;
    const unsubs = ['isModerator', 'isBabyMod'].map((flag) => onValue(
      ref(appdatabase, `users/${uid}/${flag}`),
      (snap) => {
        const v = !!(snap && snap.exists() && snap.val() === true);
        setUser((prev) => (prev && prev.id === uid && prev[flag] !== v ? { ...prev, [flag]: v } : prev));
      },
      () => { /* denied / offline → keep current value */ },
    ));
    return () => unsubs.forEach((u) => { try { u(); } catch (e) { /* noop */ } });
    // appdatabase is a module-level constant, not a reactive dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  // Fetch trading server link with 3 hour caching
  // ✅ FIXED: Run once on mount only — deps no longer include values this effect updates
  useEffect(() => {
    if (!appdatabase) return;

    const fetchTradingServerLink = async () => {
      try {
        // Read from MMKV directly to avoid stale closure
        const cachedLink = localState.tradingServerLink;
        const lastFetch = localState.lastServerFetch ? new Date(localState.lastServerFetch).getTime() : 0;
        const now = Date.now();
        const EXPIRY_LIMIT = 3 * 60 * 60 * 1000; // 3 hours

        if ((now - lastFetch) > EXPIRY_LIMIT || !cachedLink) {
          const serverRef = ref(appdatabase, 'server');
          const snapshot = await get(serverRef);

          if (snapshot.exists()) {
            const serverData = snapshot.val();
            const serverList = Object.entries(serverData).map(([id, value]) => ({ id, ...value }));
            const firstServer = serverList.length > 0 ? serverList[0] : null;
            const serverLink = firstServer?.link || null;

            if (serverLink) {
              setTradingServerLink(serverLink);
              updateLocalStateRef.current('tradingServerLink', serverLink);
              updateLocalStateRef.current('lastServerFetch', new Date().toISOString());
            }
          }
        } else if (cachedLink) {
          setTradingServerLink(cachedLink);
        }
      } catch (error) {
        console.error('Error fetching trading server link:', error);
        if (localState.tradingServerLink) {
          setTradingServerLink(localState.tradingServerLink);
        }
      }
    };

    fetchTradingServerLink();
  }, [appdatabase]); // ✅ Only re-run if appdatabase changes (once)

  // ✅ PERF: Memoize updateUserProStatus to prevent recreation every render
  const updateUserProStatus = useCallback(() => {
    if (!user?.id || !appdatabase) return;
    const nextIsPro = localState?.isPro;
    const known = lastKnownIsProRef.current;
    // Skip the write when RTDB already holds this value (login read / last write).
    if (known?.uid === user.id && known.value === nextIsPro) return;
    const userIsProRef = ref(appdatabase, `users/${user.id}/isPro`);
    set(userIsProRef, nextIsPro)
      .then(() => {
        lastKnownIsProRef.current = { uid: user.id, value: nextIsPro };
      })
      .catch(() => {});
  }, [user?.id, appdatabase, localState?.isPro]);

  useEffect(() => {
    const id = requestIdleCallback(updateUserProStatus);
    return () => cancelIdleCallback(id);
  }, [updateUserProStatus]);

  useEffect(() => {
    // Stored as ms epoch (number) so it lines up with createdAt and the
    // Supabase user_identity.last_activity_ms column (bigint). Used for
    // "inactive 30+ days" cohort queries — daily resolution is plenty,
    // so we throttle to ~1 heartbeat per active user per day.
    //
    // The write goes STRAIGHT to Supabase (set_last_activity RPC, see
    // supabase/018_user_last_activity.sql) instead of going through
    // RTDB → mirrorUsersToSupabase. The mirror CF was firing on every
    // 6h heartbeat for no other mirrored field's benefit — that was
    // the largest remaining cost lever per the cost-reduction handoff.
    const HEARTBEAT_THROTTLE_MS = 6 * 60 * 60 * 1000; // 6h
    const prev = localStateRef.current?.lastActivity;
    const prevMs = typeof prev === 'number'
      ? prev
      : (prev ? new Date(prev).getTime() : 0);
    const now = Date.now();
    if (Number.isFinite(prevMs) && now - prevMs < HEARTBEAT_THROTTLE_MS) return;
    // Persist locally so the throttle survives app restarts.
    updateLocalStateRef.current('lastActivity', now);
    // Supabase-only write — skips the RTDB heartbeat and its CF fan-out.
    setLastActivity().catch(() => {});
  }, []);



  // ✅ FIXED: Memoize fetchStockData to prevent contextValue from changing every render
  // This was causing ALL 80+ useGlobalState consumers to re-render on every cycle
  const fetchStockDataOnce = useCallback(async (refresh, { checkNow = false } = {}) => {
    let catalogRefreshed = true;
    try {
      const ls = localStateRef.current;
      const now = Date.now();

      // ── Cache policy: 24h, or whenever the user pulls to refresh ──────────
      //
      // The app now fetches TWO catalogues (~105 KB gzipped each, ~1.2 MB raw),
      // so the old 3-minute expiry meant a pair of full downloads every few
      // minutes per active user. Values only change when the pipeline is
      // re-run, which is roughly daily — a 24h TTL costs one pair of requests
      // per user per day and loses nothing.
      //
      // The clock was also the wrong variable: it read `lastActivity`, the
      // user-presence heartbeat (throttled to one write per 6h), not "when did
      // I last fetch". That made the cadence unpredictable and unrelated to
      // the data. `fetchDataTime` already existed in local state for exactly
      // this and was never written; it is now.
      const VALUES_TTL_MS = 24 * 60 * 60 * 1000;
      const lastFetched = Number(ls.fetchDataTime) || 0;
      const isStale = now - lastFetched > VALUES_TTL_MS;

      // An explicit pull-to-refresh always goes to the network. Everything
      // else is served from the cached copy until the TTL expires.
      let shouldFetch =
        refresh ||
        isStale ||
        !ls.data ||
        !Object.keys(ls.data).length ||
        !usableCatalog(ls.ggData) ||
        !ls.imgurl;

      // New values published since this phone saved its copy? (2026-12-03,
      // Helper/feedFreshness.js). Two HEAD requests, at most every 30 min
      // (app start, back to the app) or at once for a value push, so a
      // values update shows the same day instead of after the 24 h TTL. The
      // versions also key the download URL: the phone's HTTP cache keeps the
      // bare URL for days (Bunny max-age 3 / 30 days) and could answer an
      // old copy.
      let versions = null;
      if (!refresh && (shouldFetch || checkNow || now - lastFeedCheckRef.current > FEED_CHECK_MS)) {
        lastFeedCheckRef.current = now;
        versions = await Promise.all([
          feedVersion(SOURCE_URL[VALUE_SOURCE.ELVEBREDD]),
          feedVersion(SOURCE_URL[VALUE_SOURCE.GG]),
        ]);
        if (!shouldFetch && newerOnCdn(versions, lastFetched, ls.valuesSeenAt)) shouldFetch = true;
      }

      if (shouldFetch) {
        setLoading(true);
        // The cache-buster and `no-store` are for an EXPLICIT refresh only.
        // Applying them to every fetch made each request a unique URL, so the
        // CDN edge cache and the HTTP layer were both bypassed — no 304s, a
        // full download every time. A normal fetch uses the version URL
        // (one shared URL per upload, see above), or the plain URL when the
        // version check failed.
        const bust = refresh ? `?cb=${Date.now()}` : '';
        const elvebreddUrl = bust ? `${SOURCE_URL[VALUE_SOURCE.ELVEBREDD]}${bust}` : versionedUrl(SOURCE_URL[VALUE_SOURCE.ELVEBREDD], versions?.[0]);
        const ggUrl = bust ? `${SOURCE_URL[VALUE_SOURCE.GG]}${bust}` : versionedUrl(SOURCE_URL[VALUE_SOURCE.GG], versions?.[1]);

        const catalogStartedAt = Date.now();
        // A fresh install (no usable cache) retries a dropped CDN connection
        // twice before showing the error state; see refreshCatalog.
        const firstLoadRetries = [1000, 3000];
        const results = await Promise.all([
          refreshCatalog({
            load: () => fetchCatalog(elvebreddUrl), cached: ls.data,
            save: value => updateLocalStateRef.current('data', value),
            retryDelaysMs: firstLoadRetries,
          }),
          refreshCatalog({
            load: () => fetchCatalog(ggUrl), cached: ls.ggData,
            save: value => updateLocalStateRef.current('ggData', value),
            retryDelaysMs: firstLoadRetries,
          }),
        ]);
        catalogRefreshed = results.every(r => r.fresh);
        trackGrowthEvent('catalog_load_result', {
          duration_ms: Date.now() - catalogStartedAt,
          fresh_feeds: results.filter(r => r.fresh).length,
          available_feeds: results.filter(r => r.available).length,
          manual_refresh: refresh ? 1 : 0,
        });
        setCatalogStatus(results.every(r => r.fresh) ? 'ready' :
          results[0].available ? 'cached' : 'unavailable');
        // Do not mark a failed secondary feed fresh for another 24 hours.
        if (results.every(r => r.fresh)) {
          await updateLocalStateRef.current('fetchDataTime', now);
          if (newestAt(versions)) await updateLocalStateRef.current('valuesSeenAt', newestAt(versions));
        }

        // 🔹 Fetch shared image_url only if missing (essentially static config)
        if (!ls.imgurl) {
          const imageSnapShot = await withDeadline(() => get(ref(appdatabase, 'image_url')));
          if (imageSnapShot.exists()) {
            await updateLocalStateRef.current('imgurl', imageSnapShot.val());
          }
        }
        // console.log('updated everything')
      }
    } catch (error) {
      catalogRefreshed = false;
      // console.error("❌ Error fetching stock data:", error);
    } finally {
      setLoading(false);
    }
    return catalogRefreshed;
  }, [appdatabase]); // ✅ Stable — only changes if appdatabase changes (once)

  // opts.checkNow: ask the CDN for newer values now, skipping the 30-min gap
  // (a tapped "values updated" push). Calls while one runs share it.
  const fetchStockData = useCallback((refresh, opts) => {
    if (stockFetchRef.current && !refresh && !opts?.checkNow) return stockFetchRef.current;
    const run = fetchStockDataOnce(refresh, opts);
    stockFetchRef.current = run;
    run.finally(() => { if (stockFetchRef.current === run) stockFetchRef.current = null; });
    return run;
  }, [fetchStockDataOnce]);

  // Runs once the MMKV catalogues have hydrated. Without that gate this
  // effect's idle callback was queued ahead of LocalGlobelStats' hydration
  // (child effects register first), so fetchStockData saw `data: null`,
  // treated the cache as empty, and re-downloaded, parsed and re-wrote both
  // ~1.2 MB catalogues on every cold start — the 24 h TTL never applied.
  useEffect(() => {
    if (!catalogHydrated) return undefined;
    const id = requestIdleCallback(() => {
      fetchStockData();
    });

    return () => cancelIdleCallback(id);
  }, [fetchStockData, catalogHydrated]);

  // Back to the app: newer values since the last check? (30-min gap inside.)
  useEffect(() => {
    if (!catalogHydrated) return undefined;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') fetchStockData();
    });
    return () => sub.remove();
  }, [fetchStockData, catalogHydrated]);

  const reload = useCallback(() => {
    return fetchStockData(true);
  }, [fetchStockData]);

  /**
   * Derive ELVEBREDD's Shark<->Frost factor from its own feed, and index both
   * catalogues for cross-source lookups. Runs whenever either changes.
   *
   * Only Elvebredd has a factor. Shark and Frost are its benchmark pets; GG is
   * a separate system that is shown exactly as published, so it is indexed but
   * never given a factor (see valueSources.js).
   *
   * Deriving it means it can never drift: the factor is simply the Frost
   * Dragon's price in Sharks on that site, which arrives with every scrape.
   * It replaced the RTDB `factor`, which sat at 163.94 — GG's Frost:Shark
   * ratio, applied to Elvebredd data — and inflated every Frost reading by
   * ~1.91x for 342 days.
   */
  useEffect(() => {
    const asArray = (raw) => {
      if (!raw) return null;
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (Array.isArray(parsed)) return parsed;
      return parsed && typeof parsed === 'object' ? Object.values(parsed) : null;
    };

    try {
      const elvebredd = asArray(localState?.data);
      if (elvebredd?.length) {
        deriveFactor(VALUE_SOURCE.ELVEBREDD, elvebredd);
        indexSource(VALUE_SOURCE.ELVEBREDD, elvebredd);
      }

      // Indexed, not factored: GG carries no units to derive one from.
      const gg = asArray(localState?.ggData);
      if (gg?.length) {
        indexSource(VALUE_SOURCE.GG, gg);
      }

    } catch (e) {
      // A malformed cached catalogue must not take the provider down; the
      // fallback factors in valueSources keep the app approximately right.
      console.warn('⚠️ Could not derive value factors:', e.message);
    }
  }, [localState?.data, localState?.ggData]);



  // ✅ Track Firebase RTDB WebSocket connection state globally.
  // Exposed so chat screens can warn users on WiFi networks that block WebSockets
  // before a send attempt — instead of showing a generic error after the fact.
  // Starts as `true` (optimistic) so app launch doesn't briefly block sends while
  // Firebase completes its first handshake.
  useEffect(() => {
    if (!appdatabase) return;
    const connectedRef = ref(appdatabase, '.info/connected');
    const unsub = onValue(connectedRef, (snap) => {
      setIsRTDBConnected(snap.val() === true);
    });
    return () => unsub();
  }, [appdatabase]);

  // Warm the authoritative server-time offset early (and again whenever the
  // app returns to foreground — the user may have changed the clock while
  // backgrounded). The synchronous serverNowMs()/getServerTimeQuick() helpers
  // (translation daily cap, cosmetic countdowns) read this cached offset, and
  // the ban listeners only probe when a ban actually exists — so without this,
  // a never-banned user's offset would stay cold and those sync paths would
  // fall back to the raw device clock.
  useEffect(() => {
    if (!appdatabase) return;
    const probeUid = user?.id || 'anon';
    warmServerTime(appdatabase, probeUid);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') warmServerTime(appdatabase, probeUid);
    });
    return () => sub.remove();
  }, [appdatabase, user?.id]);

  // Email-side ban listener — server-time-validated so a banned user can't
  // roll their device clock backward to bypass the gate. `bannedUntil` is
  // compared against authoritative server time (getServerTime probe), and a
  // setTimeout (monotonic, immune to wall-clock changes) auto-clears when
  // the ban actually expires. AppState 'active' triggers a re-probe so a
  // user who changes the clock while backgrounded still gets re-evaluated.
  useEffect(() => {
    if (!currentUserEmail || !appdatabase) {
      setIsEmailBanned(false);
      setStrikeInfo(null);
      return;
    }

    const encodedEmail = currentUserEmail.replace(/\./g, '(dot)');
    const banRef = ref(appdatabase, `banned_users_by_email/${encodedEmail}`);

    let currentBan = null;
    let expiryTimer = null;
    let cancelled = false;

    const evaluate = async () => {
      if (cancelled) return;
      const banData = currentBan;
      if (expiryTimer) { clearTimeout(expiryTimer); expiryTimer = null; }

      if (!banData) {
        setIsEmailBanned(false);
        return;
      }
      const { bannedUntil } = banData;
      if (bannedUntil === 'permanent') {
        setIsEmailBanned(true);
        return;
      }
      if (typeof bannedUntil !== 'number') {
        setIsEmailBanned(false);
        return;
      }

      const probeUid = user?.id || currentUserEmail;
      const serverNow = (await getServerTime(appdatabase, probeUid)).getTime();
      if (cancelled) return;
      const remaining = bannedUntil - serverNow;
      if (remaining <= 0) {
        setIsEmailBanned(false);
        return;
      }
      setIsEmailBanned(true);
      // Cap the timer at ~24h so long bans don't sit on a stale offset.
      const wait = Math.min(remaining, 24 * 60 * 60 * 1000);
      expiryTimer = setTimeout(evaluate, wait);
    };

    const unsubscribe = onValue(banRef, (snapshot) => {
      const banData = snapshot.val();
      currentBan = banData || null;
      setStrikeInfo(currentBan);
      evaluate();
    });

    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') evaluate();
    });

    return () => {
      cancelled = true;
      if (expiryTimer) clearTimeout(expiryTimer);
      appStateSub.remove();
      unsubscribe();
    };
  }, [currentUserEmail, appdatabase, user?.id]);

  // Device-side ban listener. Closes the "ban the email, sign up with a
  // fresh one on the same device" bypass. banned_devices entries are
  // written by banUserwithEmail / setUserStrike when a user is banned,
  // and removed by unbanUserWithEmail. Server-time-validated for the
  // same reason as the email listener above.
  useEffect(() => {
    if (!appdatabase) {
      setIsDeviceBanned(false);
      return;
    }

    let unsub = null;
    let cancelled = false;
    let currentBan = null;
    let expiryTimer = null;
    let appStateSub = null;

    const evaluate = async () => {
      if (cancelled) return;
      const data = currentBan;
      if (expiryTimer) { clearTimeout(expiryTimer); expiryTimer = null; }

      if (!data) {
        setIsDeviceBanned(false);
        setDeviceBanInfo(null);
        return;
      }
      const { bannedUntil } = data;
      if (bannedUntil === 'permanent') {
        setIsDeviceBanned(true);
        setDeviceBanInfo(data);
        return;
      }
      if (typeof bannedUntil !== 'number') {
        setIsDeviceBanned(false);
        setDeviceBanInfo(null);
        return;
      }
      const probeUid = user?.id || data?.userId || 'anon';
      const serverNow = (await getServerTime(appdatabase, probeUid)).getTime();
      if (cancelled) return;
      const remaining = bannedUntil - serverNow;
      if (remaining <= 0) {
        setIsDeviceBanned(false);
        setDeviceBanInfo(null);
        return;
      }
      setIsDeviceBanned(true);
      setDeviceBanInfo(data);
      const wait = Math.min(remaining, 24 * 60 * 60 * 1000);
      expiryTimer = setTimeout(evaluate, wait);
    };

    getDeviceFingerprint().then((fp) => {
      if (cancelled || !fp) {
        setIsDeviceBanned(false);
        setDeviceBanInfo(null);
        return;
      }
      const deviceBanRef = ref(appdatabase, `banned_devices/${fp}`);
      unsub = onValue(deviceBanRef, (snapshot) => {
        currentBan = snapshot.val() || null;
        evaluate();
      });
      appStateSub = AppState.addEventListener('change', (state) => {
        if (state === 'active') evaluate();
      });
    }).catch(() => {
      setIsDeviceBanned(false);
      setDeviceBanInfo(null);
    });

    return () => {
      cancelled = true;
      if (expiryTimer) clearTimeout(expiryTimer);
      if (appStateSub) appStateSub.remove();
      if (unsub) unsub();
    };
  }, [appdatabase, user?.id]);

  // ✅ Set up online status tracking using separate presence node (RTDB-only, optimized for scale)
  // ✅ Foreground-only presence (ACTIVE = online, background/inactive = offline)
  // ✅ Uses presence/{uid} instead of users/{uid}/online for better scalability
  // ✅ FIXED: Added throttling to prevent RejectedExecutionException from thread pool exhaustion
  useEffect(() => {
    if (!user?.id || !appdatabase) return;

    const uid = user.id;
    const presenceRef = ref(appdatabase, `presence/${uid}`); // ✅ Separate presence node
    const connectedRef = ref(appdatabase, ".info/connected")

    let isConnected = false;
    let currentAppState = AppState.currentState; // 'active' | 'background' | 'inactive'
    let armedOnDisconnect = false;
    let lastUpdateTime = 0; // ✅ For throttling
    const THROTTLE_MS = 500; // ✅ Minimum 500ms between presence updates

    const setLocalOnline = (val) => {
      // Same value → same object. A new `user` identity re-renders every
      // consumer of the global context, and this fires on each
      // .info/connected flap and AppState change.
      setUser((prev) => (prev?.id && prev.online !== val ? { ...prev, online: val } : prev));
    };

    const forceOffline = async () => {
      try {
        await set(presenceRef, false);
      } catch (e) {
        // log if you want: console.log("forceOffline error", e);
      }
      setLocalOnline(false);
    };

    let onDisconnectHandler = null;

    const armOnDisconnect = async () => {
      if (armedOnDisconnect) return;
      try {
        onDisconnectHandler = onDisconnect(presenceRef);
        await onDisconnectHandler.set(false);
        armedOnDisconnect = true;
      } catch (e) {
        // Handle error silently
      }
    };

    let running = false;
    let pending = false;

    const updatePresence = async () => {
      // ✅ THROTTLE: Prevent rapid-fire updates that cause thread pool exhaustion
      const now = Date.now();
      if (now - lastUpdateTime < THROTTLE_MS) {
        // Schedule a delayed update instead of firing immediately
        if (!pending) {
          pending = true;
          setTimeout(() => {
            pending = false;
            lastUpdateTime = Date.now();
            updatePresence();
          }, THROTTLE_MS);
        }
        return;
      }
      lastUpdateTime = now;

      if (running) {
        pending = true;
        return;
      }
      running = true;

      try {
        if (localState?.showOnlineStatus === false) {
          try {
            if (onDisconnectHandler) {
              await onDisconnectHandler.cancel();
            }
          } catch { }
          armedOnDisconnect = false;
          await forceOffline();
          return;
        }

        if (!isConnected || currentAppState !== "active") {
          await forceOffline();
          return;
        }

        await armOnDisconnect();
        await set(presenceRef, true);
        setLocalOnline(true);

      } catch (e) {
        // console.log("updatePresence error", e);
      } finally {
        running = false;

        // ✅ if something changed while we were running, apply latest state once more
        if (pending) {
          pending = false;
          // ✅ Use setTimeout to prevent synchronous recursion (thread pool issue)
          setTimeout(updatePresence, 100);
        }
      }
    };



    // Listen to RTDB connection state - wrapped in try-catch to prevent crashes
    const unsubConnected = onValue(connectedRef, (snap) => {
      try {
        isConnected = snap.val() === true;
        updatePresence();
      } catch (e) {
        // ✅ FIXED: Catch errors to prevent RejectedExecutionException crash
        console.warn('Presence update error (ignored):', e?.message || e);
      }
    });

    // Listen to AppState changes
    const sub = AppState.addEventListener("change", (nextState) => {
      try {
        currentAppState = nextState;
        // immediately offline when background/inactive
        updatePresence();
      } catch (e) {
        // ✅ FIXED: Catch errors to prevent crash
        console.warn('AppState presence error (ignored):', e?.message || e);
      }
    });

    // Initial sync
    updatePresence();

    return () => {
      // ✅ Cleanup: Mark user offline when component unmounts or user.id changes (logout)
      sub.remove();
      if (typeof unsubConnected === "function") unsubConnected();

      // ✅ Cancel onDisconnect handler if it exists
      if (onDisconnectHandler) {
        onDisconnectHandler.cancel().catch(() => { });
      }

      // ✅ Mark offline in RTDB (using closure to capture the old uid)
      // This ensures when user.id changes to null (logout), the previous user is marked offline
      set(presenceRef, false).catch(() => { });
      setLocalOnline(false);
    };
  }, [user?.id, appdatabase, localState?.showOnlineStatus]);



  // console.log(user)

  const contextValue = useMemo(
    () => ({
      user, auth,
      firestoreDB,
      appdatabase,
      theme,
      setUser,
      updateLocalStateAndDatabase,
      fetchStockData,
      loading,
      catalogStatus,
      freeTranslation,
      isAdmin,
      reload,
      robloxUsernameRef, api, currentUserEmail, single_offer_wall, tradingServerLink,
      isInActiveGame, // ✅ Game state for invite notifications
      setIsInActiveGame, // ✅ Set game state
      acceptedInviteRoom, // ✅ Accepted invite from toast
      setAcceptedInviteRoom, // ✅ Set accepted invite
      isRTDBConnected, // ✅ Firebase RTDB WebSocket connection state
      strikeInfo, // ban payload from banned_users_by_email — used for displaying ban reason/duration
      deviceBanInfo, // device-side ban payload — carries originating email/userId
      isUserBlocked, // canonical gate: email-ban OR device-ban
      electionsEnabled, // staff elections switch (RTDB /elections_enabled), OFF = "Coming soon"
      modControlsEnabled, // moderator ban/mute kill switch (RTDB /mod_controls_enabled)
      canGrantJmd, // delegated "can make MOD / Junior Mod" grant (RTDB /jmd_granters/{uid})
      canGrantBadgeAnySquad, // Badge Access: MOD may badge under the squad bar (RTDB /badge_granters/{uid})
      linksAllowed, // links & emails allowed in chat for everyone (RTDB /links_allowed)
    }),
    [user, theme, loading, catalogStatus, robloxUsernameRef, api, freeTranslation, currentUserEmail, tradingServerLink, isAdmin, single_offer_wall, isInActiveGame, acceptedInviteRoom, isRTDBConnected, strikeInfo, deviceBanInfo, isUserBlocked, modControlsEnabled, electionsEnabled, canGrantJmd, canGrantBadgeAnySquad, linksAllowed]
  );

  return (
    <GlobalStateContext.Provider value={contextValue}>
      {children}
    </GlobalStateContext.Provider>
  );
};


