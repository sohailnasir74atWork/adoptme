#!/usr/bin/env node
/**
 * Egg Dash functions on this Mac, for a debug build (no deploy, no production writes).
 * Runs the real handlers (functions/eggDash.js) with Firestore + RTDB on the Firebase emulators;
 * ID tokens are checked against the real adoptme-7b50c Auth (read-only).
 *
 *   npx firebase emulators:start --only firestore,database --project demo-eggdash
 *   node scripts/egg-dash/local-server.js            # http://0.0.0.0:5055
 *   (scripts/egg-dash/e2e.sh runs it against the Auth emulator too, with a scripted run)
 * then in the debug app (Hermes CDP / dev console): globalThis.__EGG_DASH_URL = 'http://10.0.2.2:5055'
 */
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
process.env.FIREBASE_DATABASE_EMULATOR_HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST || '127.0.0.1:9000';
const http = require('http');
const path = require('path');
const admin = require(path.join(__dirname, '../../functions/node_modules/firebase-admin'));

const data = admin.initializeApp({ projectId: 'demo-eggdash', databaseURL: `http://${process.env.FIREBASE_DATABASE_EMULATOR_HOST}?ns=demo-eggdash` }, 'data');
// EGG_AUTH_PROJECT=demo-eggdash + FIREBASE_AUTH_EMULATOR_HOST checks tokens from the Auth emulator instead.
const auth = admin.initializeApp({ projectId: process.env.EGG_AUTH_PROJECT || 'adoptme-7b50c' }, 'auth');
const fns = require('../../functions/eggDash');
const core = fns._internal.core;
Object.assign(core.io, {
  fs: () => data.firestore(),
  db: () => data.database(),
  verifyIdToken: (t) => auth.auth().verifyIdToken(t),
});

const ROUTES = {
  eggDashState: core.getState, eggDashStart: core.startRun, eggDashFinish: core.finishRun,
  eggDashRescue: core.rescueRun, eggDashCollect: core.collectPen, eggDashRewarded: core.rewardRun,
};
http.createServer((req, res) => {
  const name = req.url.replace(/^\//, '').split('?')[0];
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', async () => {
    const shim = { status: (s) => ({ json: (j) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); console.log(new Date().toISOString(), name, s, JSON.stringify(j).slice(0, 160)); } }) };
    if (!ROUTES[name]) { shim.status(404).json({ error: 'generic' }); return; }
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch (_) { /* empty */ }
    await fns._internal.handleRequest(ROUTES[name], { method: req.method, headers: req.headers, body }, shim);
  });
}).listen(Number(process.env.PORT) || 5055, '0.0.0.0', () => console.log('egg dash local functions on :' + (Number(process.env.PORT) || 5055)));
