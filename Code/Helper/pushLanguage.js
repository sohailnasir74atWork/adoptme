// pushLanguage.js — tells the server which language this player's pushes
// should be in (2026-11-29, owner: "notifications in native languages,
// English as the default"; AI_Projects Ops/features/LOG.md).
//
// Saves the app language at RTDB users/{uid}/lang, next to fcmToken, so the
// Cloud Functions that push to ONE player (messages, trades, birthdays…) can
// pick that player's text (functions/_pushLang.js). Nothing saved → the
// server uses English, exactly as before.
//
// Cheap on purpose: written only when the (uid, language) pair changes —
// remembered in MMKV — so a normal app start writes nothing.
// Same file in all three apps; the language list comes from valueUpdatesLang.js.
import i18n from 'i18next';
import { getDatabase, ref, set } from '@react-native-firebase/database';
import { SUPPORTED } from './valueUpdatesLang';

let mmkv = null;
try {
  const { createMMKV } = require('react-native-mmkv');
  mmkv = createMMKV();
} catch (_) {}

const SAVED_KEY = 'pushLangSaved'; // "<uid>|<code>" last written

/** App language → one of SUPPORTED ('pt-BR' → 'pt'); anything else → 'en'. */
export const pushLangCode = (lng) => {
  const l = String(lng || '');
  if (SUPPORTED.includes(l)) return l;
  const base = l.split('-')[0];
  return SUPPORTED.includes(base) ? base : 'en';
};

let currentUid = null;
let inflight = null;

/** Save this player's push language if it changed. Never throws. */
export const syncPushLanguage = async (uid) => {
  const id = String(uid || '').trim();
  if (!id || /[.#$[\]]/.test(id)) return false;
  currentUid = id;
  const code = pushLangCode(i18n.language);
  const mark = `${id}|${code}`;
  try {
    if (mmkv?.getString(SAVED_KEY) === mark) return true;
  } catch (_) {}
  if (inflight === mark) return true;
  inflight = mark;
  try {
    await set(ref(getDatabase(), `users/${id}/lang`), code);
    mmkv?.set(SAVED_KEY, mark);
    return true;
  } catch (_) {
    return false;
  } finally {
    if (inflight === mark) inflight = null;
  }
};

// Changing the app language updates it right away (signed-in players only).
try {
  i18n.on('languageChanged', () => {
    if (currentUid) syncPushLanguage(currentUid);
  });
} catch (_) {}
