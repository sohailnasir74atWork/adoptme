// node --test test/groupLangCache.test.js — notifyGroupMessage keeps members'
// push languages for 10 minutes instead of re-reading them on every message.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

let reads = 0;
const pushLangPath = require.resolve(path.join(__dirname, '../_pushLang'));
require.cache[pushLangPath] = { id: pushLangPath, filename: pushLangPath, loaded: true,
  exports: { ...require('../_pushLang'), langOf: async (uid) => { reads++; return uid === 'kim' ? 'ko' : 'en'; } } };
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'adoptme-7b50c';
process.env.FIREBASE_CONFIG = process.env.FIREBASE_CONFIG || JSON.stringify({ projectId: 'adoptme-7b50c', databaseURL: 'https://adoptme-7b50c-default-rtdb.firebaseio.com' });
const { cachedLangOf, _langCache, LANG_CACHE_MS } = require('../notifyGroupMessage')._langCache;

test('reads a member once, then serves from the cache until it expires', async () => {
  _langCache.clear(); reads = 0;
  const t0 = 1_800_000_000_000;
  assert.equal(await cachedLangOf('kim', t0), 'ko');
  assert.equal(await cachedLangOf('kim', t0 + 1000), 'ko');
  assert.equal(await cachedLangOf('ann', t0 + 1000), 'en');
  assert.equal(reads, 2);
  assert.equal(await cachedLangOf('kim', t0 + LANG_CACHE_MS + 1), 'ko');
  assert.equal(reads, 3); // expired → read again
});
