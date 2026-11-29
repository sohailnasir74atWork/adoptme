// Pinned chats in the Inbox.
//
// Kept on this phone only (MMKV), one list per account: no reads, writes or
// listeners on the server. The Inbox already holds every chat row in memory
// (the full chat_meta list is loaded for the unread badge), so a pinned chat
// that would sit far down the list is always there to lift to the top — no
// extra fetch for it.
//
// Stored shape: { [partnerId]: pinnedAtMs }. Pinned rows are shown newest pin
// first, so the order the player chose doesn't jump when a message arrives.
import { useCallback, useEffect, useRef, useState } from 'react';

let storage = null;
try {
  const { createMMKV } = require('react-native-mmkv');
  storage = createMMKV();
} catch (_) {}

export const MAX_PINS = 5;

const keyFor = (uid) => `inboxPins:${uid}`;

export function loadPins(uid) {
  if (!uid) return {};
  try {
    const raw = storage?.getString(keyFor(uid));
    const parsed = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out = {};
    for (const [id, at] of Object.entries(parsed)) {
      if (id && typeof at === 'number') out[id] = at;
    }
    return out;
  } catch (_) {
    return {};
  }
}

export function savePins(uid, pins) {
  if (!uid) return;
  try { storage?.set(keyFor(uid), JSON.stringify(pins || {})); } catch (_) {}
}

// Pinned chats first (newest pin on top), then the rest in their own order.
export function orderWithPins(chats, pins) {
  if (!Array.isArray(chats) || !pins || Object.keys(pins).length === 0) return chats;
  const pinned = [];
  const rest = [];
  for (const chat of chats) {
    if (chat && pins[chat.otherUserId]) pinned.push(chat);
    else rest.push(chat);
  }
  if (pinned.length === 0) return chats;
  pinned.sort((a, b) => pins[b.otherUserId] - pins[a.otherUserId]);
  return pinned.concat(rest);
}

// Toggle one pin. `presentIds` (the partner ids in the inbox right now) lets
// pins of chats that are gone stop counting toward the cap — they're dropped
// on the next pin. Returns { pins, result: 'pinned' | 'unpinned' | 'full' }.
export function togglePin(pins, partnerId, presentIds, now = Date.now()) {
  const current = pins || {};
  if (!partnerId) return { pins: current, result: 'unpinned' };
  if (current[partnerId]) {
    const next = { ...current };
    delete next[partnerId];
    return { pins: next, result: 'unpinned' };
  }
  const live = {};
  for (const [id, at] of Object.entries(current)) {
    if (!presentIds || presentIds.has(id)) live[id] = at;
  }
  if (Object.keys(live).length >= MAX_PINS) return { pins: current, result: 'full' };
  live[partnerId] = now;
  return { pins: live, result: 'pinned' };
}

// Drop pins for these partners (blocked, deleted). Same object when nothing changed.
export function dropPins(pins, partnerIds) {
  if (!pins || !partnerIds) return pins;
  let next = null;
  for (const id of partnerIds) {
    if (pins[id]) {
      if (!next) next = { ...pins };
      delete next[id];
    }
  }
  return next || pins;
}

// Pins for the signed-in account. Switching account reads that account's list.
export function useInboxPins(uid) {
  const [state, setState] = useState(() => ({ uid, pins: loadPins(uid) }));
  let pins = state.pins;
  if (state.uid !== uid) {
    pins = loadPins(uid);
    setState({ uid, pins });
  }
  const pinsRef = useRef(pins);
  pinsRef.current = pins;
  const uidRef = useRef(uid);
  uidRef.current = uid;

  const commit = useCallback((next) => {
    if (next === pinsRef.current) return;
    pinsRef.current = next;
    savePins(uidRef.current, next);
    setState({ uid: uidRef.current, pins: next });
  }, []);

  return { pins, pinsRef, commit };
}

// Quietly unpin anyone the player has blocked.
export function useDropBlockedPins(bannedUsers, pinsRef, commit, pins) {
  useEffect(() => {
    if (!Array.isArray(bannedUsers) || bannedUsers.length === 0) return;
    commit(dropPins(pinsRef.current, bannedUsers));
  }, [bannedUsers, pins, pinsRef, commit]);
}
