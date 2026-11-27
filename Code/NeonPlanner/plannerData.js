/**
 * plannerData.js — the planner's bridges to the rest of the app:
 *   - pets and values from the value catalogue (active source),
 *   - My Stuff counts for pre-filling a goal,
 *   - "Find missing pets": the pet goes on the wishlist (public), so Trade
 *     Match can find players who have it,
 *   - "I made it!": the Neon / Mega goes into My Stuff and the pets used up
 *     come out (the player confirms first),
 *   - pet pen reminders (local notification, notifee).
 * The My Stuff writes copy TradeJournal.savePets: user_profiles + the old
 * reviews doc, then MMKV and Trade Match sync.
 */
import { doc, getDoc, setDoc, serverTimestamp } from '@react-native-firebase/firestore';
import { valueOf, normalizeName, VALUE_SOURCE, VALUE_UNIT, DEFAULT_VALUE_SOURCE } from '../Helper/valueSources';
import { syncTradeInventory } from '../Helper/tradeMatch';
import { KIND, SLOTS } from './plannerMath';

const PET_TYPES = ['PETS', 'PET'];
export const isPetType = (type) => PET_TYPES.includes(String(type || '').toUpperCase());

const parse = (raw) => {
  try {
    if (!raw) return [];
    const p = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return p && typeof p === 'object' ? Object.values(p) : [];
  } catch (e) { return []; }
};

/** Pets from the Elvebredd catalogue (it lists every pet), for the picker. */
export const catalogPets = (localState) => parse(localState?.data).filter((i) => i?.name && isPetType(i.type));

export const imageUrlFor = (item, baseImgUrl) => {
  if (!item?.image || !baseImgUrl) return '';
  return `${String(baseImgUrl).replace(/"/g, '').replace(/\/$/, '')}/${String(item.image).replace(/^\//, '')}`;
};

/** r / n / m values for a goal pet in the active source (falls back to Elvebredd). */
export const goalValues = (localState, goal) => {
  const source = localState?.valueSource || DEFAULT_VALUE_SOURCE;
  const rows = source === VALUE_SOURCE.GG && localState?.ggData ? parse(localState.ggData) : parse(localState?.data);
  const key = normalizeName(goal?.name);
  let item = rows.find((d) => normalizeName(d?.name) === key);
  let src = source;
  if (!item && source === VALUE_SOURCE.GG) {
    item = parse(localState?.data).find((d) => normalizeName(d?.name) === key);
    src = VALUE_SOURCE.ELVEBREDD;
  }
  // Rarity comes from the Elvebredd catalogue (it carries it for every pet).
  const base = src === VALUE_SOURCE.ELVEBREDD ? item : parse(localState?.data).find((d) => normalizeName(d?.name) === key);
  const rarity = base?.rarity || item?.rarity || null;
  if (!item) return { r: 0, n: 0, m: 0, rPlain: 0, nPlain: 0, source: src, rarity };
  const opt = (valueType, potions = true) => ({
    source: src, unit: VALUE_UNIT.SHARK, valueType,
    isFly: potions && !!goal.isFly, isRide: potions && !!goal.isRide,
  });
  return {
    r: valueOf(item, opt('d')), n: valueOf(item, opt('n')), m: valueOf(item, opt('m')),
    rPlain: valueOf(item, opt('d', false)), nPlain: valueOf(item, opt('n', false)),
    source: src, rarity,
  };
};

const samePet = (p, name) => normalizeName(p?.name || p?.Name) === normalizeName(name);

/** How many of this pet the player has in My Stuff (regular / neon). */
export const ownedCounts = (ownedPets, name) => {
  const list = Array.isArray(ownedPets) ? ownedPets : [];
  const mine = list.filter((p) => samePet(p, name));
  return {
    regularOwned: mine.filter((p) => !p.valueType || p.valueType === 'd').length,
    neonOwned: mine.filter((p) => p.valueType === 'n').length,
  };
};

const petEntry = (item, goal, valueType, value, localState) => ({
  Name: item?.Name ?? item?.name ?? goal.name,
  name: item?.name ?? goal.name,
  value: Number(value) || 0,
  valueType,
  isFly: !!goal.isFly,
  isRide: !!goal.isRide,
  imageUrl: goal.imageUrl || imageUrlFor(item, localState?.imgurl),
  category: item?.type || goal.type || 'pets',
  id: item?.id,
  valueSource: localState?.valueSource || DEFAULT_VALUE_SOURCE,
  valueUnit: VALUE_UNIT.SHARK,
});

const readLists = async (firestoreDB, uid) => {
  let snap = await getDoc(doc(firestoreDB, 'user_profiles', uid));
  if (!snap.exists()) snap = await getDoc(doc(firestoreDB, 'reviews', uid));
  const data = snap.exists() ? snap.data() : {};
  return {
    owned: Array.isArray(data?.ownedPets) ? data.ownedPets : [],
    wishlist: Array.isArray(data?.wishlistPets) ? data.wishlistPets : [],
  };
};

const writeLists = async (firestoreDB, uid, owned, wishlist, updateLocalState) => {
  const payload = { ownedPets: owned, wishlistPets: wishlist, updatedAt: serverTimestamp() };
  await Promise.all([
    setDoc(doc(firestoreDB, 'user_profiles', uid), payload, { merge: true }),
    setDoc(doc(firestoreDB, 'reviews', uid), payload, { merge: true }), // backward compat, as My Stuff
  ]);
  updateLocalState?.('ownedPets', owned);
  updateLocalState?.('wishlistPets', wishlist);
  syncTradeInventory(uid, owned, wishlist);
};

/** Put the regular pet on the public wishlist (once). Returns true when added. */
export const addMissingToWishlist = async ({ firestoreDB, uid, goal, localState, updateLocalState }) => {
  const { owned, wishlist } = await readLists(firestoreDB, uid);
  const already = wishlist.some((p) => samePet(p, goal.name) && (!p.valueType || p.valueType === 'd'));
  if (already) return false;
  const item = catalogPets(localState).find((i) => samePet(i, goal.name));
  const { rPlain } = goalValues(localState, goal);
  const entry = { ...petEntry(item, { ...goal, isFly: false, isRide: false }, 'd', rPlain, localState), availableForTrade: true };
  await writeLists(firestoreDB, uid, owned, [...wishlist, entry], updateLocalState);
  return true;
};

/**
 * The goal is made: add the Neon (or Mega) to My Stuff and remove up to 4
 * regular pets (or 4 Neons) of that kind that went into it.
 * Returns how many were removed.
 */
export const addMadeToMyStuff = async ({ firestoreDB, uid, goal, localState, updateLocalState }) => {
  const { owned, wishlist } = await readLists(firestoreDB, uid);
  const usedType = goal.kind === KIND.MEGA ? 'n' : 'd';
  let toRemove = SLOTS;
  const kept = [];
  for (const p of owned) {
    const type = p?.valueType || 'd';
    if (toRemove > 0 && samePet(p, goal.name) && type === usedType) { toRemove -= 1; continue; }
    kept.push(p);
  }
  const item = catalogPets(localState).find((i) => samePet(i, goal.name));
  const vals = goalValues(localState, goal);
  const madeType = goal.kind === KIND.MEGA ? 'm' : 'n';
  const entry = petEntry(item, goal, madeType, madeType === 'm' ? vals.m : vals.n, localState);
  await writeLists(firestoreDB, uid, [...kept, entry], wishlist, updateLocalState);
  return SLOTS - toRemove;
};

// ── Pet pen reminders ───────────────────────────────────────────────────────


/** Schedules "check your pet pen" in `hours`. Returns { id, at } or null. */
export const scheduleReminder = async ({ goal, hours, title, body }) => {
  try {
    const notifee = require('@notifee/react-native').default;
    const { TriggerType, AndroidImportance } = require('@notifee/react-native');
    const perm = await notifee.requestPermission();
    if (perm?.authorizationStatus === 0) return null; // denied
    // Same channel as the push handler (FrontendNotificationHandling), same name.
    const i18n = require('../../i18n').default;
    await notifee.createChannel({ id: 'default', name: i18n.t('misc.notification_channel_name'), importance: AndroidImportance.HIGH });
    if (goal.reminderId) await notifee.cancelTriggerNotification(goal.reminderId).catch(() => {});
    const at = Date.now() + hours * 60 * 60 * 1000;
    const id = await notifee.createTriggerNotification(
      {
        title,
        body,
        data: { type: 'neon_planner', goalId: goal.id },
        android: { channelId: 'default', smallIcon: 'ic_notification', pressAction: { id: 'default' } },
      },
      { type: TriggerType.TIMESTAMP, timestamp: at },
    );
    return { id, at };
  } catch (e) {
    console.warn('[NeonPlanner] reminder failed:', e?.message);
    return null;
  }
};

export const cancelReminder = async (reminderId) => {
  if (!reminderId) return;
  try {
    const notifee = require('@notifee/react-native').default;
    await notifee.cancelTriggerNotification(reminderId);
  } catch (e) { /* already fired or gone */ }
};
