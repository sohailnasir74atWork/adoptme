// myValueChanges.js — "Your pets that changed" on the Values screen
// (2026-11-29, features LOG "My items that changed"; owner: one general
// "values updated" push, then the app shows the player's own items first).
//
// Pure: matches the latest Elvebredd diff (check-diff-adoptme.b-cdn.net/diff.json,
// written by the values publisher) against the pets the player owns or wants
// (LocalGlobelStats ownedPets / wishlistPets). Nothing is sent anywhere and
// nothing extra is read from Firestore.
//
// Each saved pet carries its variant — valueType 'd' | 'n' | 'm' (normal /
// neon / mega) plus isFly / isRide — so the row shows the price of THAT pet:
// e.g. a Neon Fly Ride Frost Dragon reads "nvalue - fly&ride". Only Elvebredd
// has a diff; pets saved from the GG list (valueSource 'gg') are skipped, and
// the card is hidden while the app shows GG values (ValueScreen).

export const DIFF_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // same as analyticsDataHelper

const norm = (s) => String(s || '').toLowerCase().trim().replace(/\s+/g, ' ');

const move = (v) => {
  if (!v || typeof v !== 'object') return null;
  const oldVal = Number(v.oldVal);
  const newVal = Number(v.newVal);
  if (!Number.isFinite(oldVal) || !Number.isFinite(newVal) || oldVal <= 0 || newVal <= 0) return null;
  if (oldVal === newVal) return null;
  return { oldVal, newVal, pct: ((newVal - oldVal) / oldVal) * 100 };
};

/** The diff keys to try for one saved pet, most specific first. */
export const fieldsFor = (pet) => {
  const p = pet?.valueType === 'n' ? 'n' : pet?.valueType === 'm' ? 'm' : 'r';
  const potion = pet?.isFly && pet?.isRide ? 'fly&ride' : pet?.isFly ? 'fly' : pet?.isRide ? 'ride' : 'nopotion';
  return [`${p}value - ${potion}`, `${p}value`, 'value'];
};

/** diff.json (object or text) → { at, byKey, byName } or null when missing / older than 7 days. */
export const readDiff = (raw, now = Date.now()) => {
  let d = raw;
  if (typeof raw === 'string') {
    try { d = JSON.parse(raw); } catch (_) { return null; }
  }
  if (!d || typeof d !== 'object' || !Array.isArray(d.changed)) return null;
  const at = Date.parse(d.meta?.generatedAt || '');
  if (!Number.isFinite(at) || now - at > DIFF_MAX_AGE_MS) return null;
  const byKey = {};
  const byName = {};
  for (const it of d.changed) {
    if (!it?.name) continue;
    byKey[`${norm(it.type)}|${norm(it.name)}`] = it;
    if (!byName[norm(it.name)]) byName[norm(it.name)] = it;
  }
  return { at, byKey, byName };
};

/** "Neon FR", "Mega F", "R", "" */
export const variantLabel = (pet) => {
  const base = pet?.valueType === 'n' ? 'Neon' : pet?.valueType === 'm' ? 'Mega' : '';
  const potion = `${pet?.isFly ? 'F' : ''}${pet?.isRide ? 'R' : ''}`;
  return [base, potion].filter(Boolean).join(' ');
};

/**
 * The player's pets whose value changed in the latest update, biggest move first.
 * owned / wishlist: saved pets { name, category, valueType, isFly, isRide, imageUrl, valueSource }.
 * The same pet + variant on both lists shows once, as owned.
 * → [{ name, variant, oldVal, newVal, pct, list, image }]
 */
export const myChanges = (diff, owned = [], wishlist = []) => {
  if (!diff?.byKey) return [];
  const out = new Map();
  const add = (list, tag) => {
    for (const pet of Array.isArray(list) ? list : []) {
      const name = pet?.name ?? pet?.Name;
      if (!name || pet?.valueSource === 'gg') continue;
      const entry = (pet.category && diff.byKey[`${norm(pet.category)}|${norm(name)}`]) || diff.byName[norm(name)];
      if (!entry) continue;
      // The diff lists only fields that moved. When it carries potion variants
      // ("rvalue - fly"), only this pet's exact variant counts: a Fly Ride price
      // moving says nothing about a no-potion pet. Plain keys are the fallback
      // for items without variants (eggs, toys…).
      const hasVariants = Object.keys(entry).some((k) => k.includes(' - '));
      const [exact, ...plain] = fieldsFor(pet);
      const m = hasVariants ? move(entry[exact]) : move(entry[plain.find((f) => entry[f])]);
      if (!m) continue;
      const variant = variantLabel(pet);
      const key = `${norm(entry.type)}|${norm(entry.name)}|${variant}`;
      if (out.has(key)) continue;
      out.set(key, { name: entry.name, variant, ...m, list: tag, image: pet.imageUrl || null, path: entry.image || null });
    }
  };
  add(owned, 'owned');
  add(wishlist, 'wishlist');
  return [...out.values()].sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));
};

/** Card numbers: up to 2 decimals under 100, whole numbers above. */
export const showValue = (n) => {
  const v = Number(n) || 0;
  return v.toLocaleString(undefined, { maximumFractionDigits: Math.abs(v) < 100 ? 2 : 0 });
};
