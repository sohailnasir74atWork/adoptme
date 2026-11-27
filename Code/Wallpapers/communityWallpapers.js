/* global atob */
/**
 * communityWallpapers.js — player-submitted wallpapers (2026-11-27).
 *
 *   submit  → picture uploaded to Bunny (post-gag/community-wallpapers/<uid>/…)
 *             + Firestore community_wallpapers/{id} { status: 'pending' }
 *   staff   → status 'approved' (public) or 'rejected' (+ reason)
 *   server  → onCommunityWallpaperReviewed pushes the result to the author and
 *             adds the star reward on approval.
 *
 * Rules (firestore.rules, community_wallpapers): anyone reads approved ones,
 * authors read their own, staff read all; only staff change status; anyone
 * signed in may add/remove their own like and bump downloads by one.
 * One submission per 24 h is enforced by the rules via wallpaperLimits/{uid}.
 * Queries avoid composite indexes (single where, sorted on the phone).
 */
import {
  collection, doc, getDoc, getDocs, writeBatch, query, where, limit, updateDoc, deleteDoc,
  serverTimestamp, increment, deleteField,
} from '@react-native-firebase/firestore';

export const COLLECTION = 'community_wallpapers';
const LIMITS = 'wallpaperLimits'; // server-checked daily stamp (firestore.rules)
export const MIN_WIDTH = 1080;
export const MIN_HEIGHT = 1920;
export const MAX_TITLE = 40;
export const STAR_REWARD = 10;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const REJECT_REASONS = ['not_adopt_me', 'low_quality', 'not_yours', 'inappropriate'];

// Same Bunny storage zone the feed's post pictures use (UploadModal.js).
const BUNNY_STORAGE_HOST = 'storage.bunnycdn.com';
const BUNNY_STORAGE_ZONE = 'post-gag';
const BUNNY_ACCESS_KEY = '1b7e1a85-dff7-4a98-ba701fc7f9b9-6542-46e2';
export const CDN_BASE = 'https://pull-gag.b-cdn.net';
export const FOLDER = 'community-wallpapers';

/** Is the picked picture a usable phone wallpaper? Returns an error key or null. */
export const checkPicture = (asset) => {
  const w = Number(asset?.width) || 0;
  const h = Number(asset?.height) || 0;
  if (!asset?.uri) return 'no_picture';
  if (h <= w) return 'not_tall';
  if (w < MIN_WIDTH || h < MIN_HEIGHT) return 'too_small';
  return null;
};

export const cleanTitle = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);

/** Ms until this player may submit again (0 = now), from wallpaperLimits/{uid}.lastAt. */
export const waitMs = (lastAt, now = Date.now()) => {
  const last = typeof lastAt?.toMillis === 'function' ? lastAt.toMillis() : Number(lastAt) || 0;
  return Math.max(0, last + DAY_MS - now);
};

const toMs = (ts) => (typeof ts?.toMillis === 'function' ? ts.toMillis() : Number(ts) || 0);
const newestFirst = (a, b) => toMs(b.createdAt) - toMs(a.createdAt);
const rows = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

/** Upload the picture bytes; returns the public CDN URL. */
export const uploadPicture = async (uid, uri) => {
  const RNFS = require('react-native-fs');
  const name = `${Date.now()}-${Math.floor(Math.random() * 1e6)}.jpg`;
  const path = `${FOLDER}/${encodeURIComponent(uid)}/${name}`;
  const base64 = await RNFS.readFile(uri.replace('file://', ''), 'base64');
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const res = await fetch(`https://${BUNNY_STORAGE_HOST}/${BUNNY_STORAGE_ZONE}/${path}`, {
    method: 'PUT',
    headers: { AccessKey: BUNNY_ACCESS_KEY, 'Content-Type': 'application/octet-stream' },
    body: bytes,
  });
  if (!res.ok) throw new Error(`upload ${res.status}`);
  return `${CDN_BASE}/${decodeURIComponent(path)}`;
};

/** Upload, then create the pending submission and move the daily stamp in one
 *  batch (the rules refuse the wallpaper unless the stamp moves with it). */
export const submitWallpaper = async (db, user, asset, title) => {
  const url = await uploadPicture(user.id, asset.uri);
  const ref = doc(collection(db, COLLECTION));
  const batch = writeBatch(db);
  batch.set(ref, {
    userId: user.id,
    displayName: user.displayName || '',
    title: cleanTitle(title),
    url,
    width: Number(asset.width) || 0,
    height: Number(asset.height) || 0,
    status: 'pending',
    createdAt: serverTimestamp(),
    likes: {},
    downloads: 0,
  });
  batch.set(doc(db, LIMITS, user.id), { lastAt: serverTimestamp() });
  await batch.commit();
  return ref.id;
};

export const loadApproved = async (db) =>
  rows(await getDocs(query(collection(db, COLLECTION), where('status', '==', 'approved'), limit(200)))).sort(newestFirst);

export const loadMine = async (db, uid) =>
  rows(await getDocs(query(collection(db, COLLECTION), where('userId', '==', uid), limit(50)))).sort(newestFirst);

export const loadPending = async (db) =>
  rows(await getDocs(query(collection(db, COLLECTION), where('status', '==', 'pending'), limit(100))))
    .sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt)); // oldest first: fair queue

export const loadLastSubmitAt = async (db, uid) => {
  const snap = await getDoc(doc(db, LIMITS, uid)).catch(() => null);
  return snap?.exists?.() ? snap.data()?.lastAt || 0 : 0;
};

export const approve = (db, id, staffId) =>
  updateDoc(doc(db, COLLECTION, id), { status: 'approved', reviewedBy: staffId, reviewedAt: serverTimestamp(), reason: deleteField() });

export const reject = (db, id, staffId, reason) =>
  updateDoc(doc(db, COLLECTION, id), { status: 'rejected', reviewedBy: staffId, reviewedAt: serverTimestamp(), reason: REJECT_REASONS.includes(reason) ? reason : 'low_quality' });

export const removeSubmission = (db, id) => deleteDoc(doc(db, COLLECTION, id));

export const setLike = (db, id, uid, on) =>
  updateDoc(doc(db, COLLECTION, id), { [`likes.${uid}`]: on ? true : deleteField() });

export const countDownload = (db, id) =>
  updateDoc(doc(db, COLLECTION, id), { downloads: increment(1) }).catch(() => {});

export const likeCount = (w) => Object.keys(w?.likes || {}).length;
