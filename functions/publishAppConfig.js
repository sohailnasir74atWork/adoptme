/**
 * Publish the app's remote settings to Bunny CDN (2026-12-09, ported from the
 * Blox app's functions/publishAppConfig.js).
 *
 * Today the file carries ONE setting: `supabase_server` ("cloud" | "self"),
 * the remote switch for the app's Supabase client (Code/Supabase/client.js,
 * read through Code/Helper/appConfig.js). Only those two values mean
 * anything; the server addresses are built into the app, never in this file.
 *
 * The Realtime Database stays the place where the value is EDITED (owner, in
 * the console: /supabase_server). Every write re-publishes the file within
 * seconds; a schedule re-publishes every 6 h as a safety net.
 *
 * NEVER add secrets here — the file is public.
 *
 * File: https://check-diff-adoptme.b-cdn.net/config/app.json
 *       (storage zone adoptme-diff-de, which also serves diff.json and
 *       search/adoptme/config.json)
 * Secret: BUNNY_ADOPTME_DIFF_KEY = that storage zone's password (FTP & API
 *         access key).
 *
 * Cost: a handful of invocations a day (6 h schedule + rare manual edits),
 * one tiny PUT each — inside the free tier.
 */
const functions = require('firebase-functions/v1');
const admin = require('firebase-admin');

if (!admin.apps.length) admin.initializeApp();

const PATHS = [
  // Remote server switch for the app's Supabase client: "cloud" | "self".
  'supabase_server',
];
const STORAGE_URL = 'https://storage.bunnycdn.com/adoptme-diff-de/config/app.json';
const SECRET = 'BUNNY_ADOPTME_DIFF_KEY';

// Everything that leaves the process, so the test can stub it.
const io = {
  read: async (path) => (await admin.database().ref(path).get()).val(),
  storageKey: () => process.env[SECRET],
  put: (url, init) => fetch(url, init),
  now: () => Date.now(),
};

async function buildConfig() {
  const values = await Promise.all(PATHS.map((p) => io.read(p)));
  const cfg = { v: 1, updated: io.now() };
  PATHS.forEach((p, i) => { cfg[p] = values[i] === undefined ? null : values[i]; });
  return cfg;
}

async function publish(reason) {
  const key = io.storageKey();
  if (!key) {
    console.error(`[publishAppConfig] ${SECRET} is not set`);
    return { ok: false, reason: 'no-key' };
  }
  const cfg = await buildConfig();
  const body = JSON.stringify(cfg);
  const res = await io.put(STORAGE_URL, {
    method: 'PUT',
    headers: { AccessKey: key, 'Content-Type': 'application/json' },
    body,
  });
  if (!res.ok) {
    console.error(`[publishAppConfig] upload failed ${res.status} (${reason})`);
    return { ok: false, status: res.status };
  }
  console.log(`[publishAppConfig] published ${body.length} bytes (${reason})`);
  return { ok: true, bytes: body.length };
}

const RUNTIME = { secrets: [SECRET], memory: '128MB', timeoutSeconds: 30 };

// One trigger per edited path; all of them publish the whole (tiny) file.
const triggers = {};
for (const p of PATHS) {
  const name = `publishAppConfigOn_${p.replace(/[^A-Za-z0-9]/g, '_')}`;
  triggers[name] = functions.runWith(RUNTIME).database.ref(`/${p}`)
    .onWrite(() => publish(`write ${p}`));
}

const publishAppConfigScheduled = functions.runWith(RUNTIME)
  .pubsub.schedule('every 6 hours')
  .onRun(() => publish('schedule'));

// Plain `exports.<name> =` lines: functions-deploy/deploy.sh discovers deployable
// functions by grepping for them.
exports.publishAppConfigOn_supabase_server = triggers.publishAppConfigOn_supabase_server;
exports.publishAppConfigScheduled = publishAppConfigScheduled;
exports._internals = { io, buildConfig, publish, PATHS };
