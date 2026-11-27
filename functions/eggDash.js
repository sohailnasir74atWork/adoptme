/**
 * eggDash.js — Egg Dash Cloud Functions (2026-11-27).
 * Rules in _eggDashLogic.js, reads/writes in _eggDashCore.js; this file only
 * wires them (same shape as MM2's functions/manor/index.js).
 *
 * HTTPS, POST JSON, Authorization: Bearer <Firebase ID token>. 200 with the
 * result, or 4xx/5xx { error } where error is one of sign_in, capped,
 * no_round, too_fast, expired, bad_run, nothing, done, generic:
 *   eggDashState, eggDashStart, eggDashFinish, eggDashRescue, eggDashCollect, eggDashRewarded
 *
 * Deploy by name only (owner OK first):
 *   ./functions-deploy/deploy.sh eggDashState eggDashStart eggDashFinish eggDashRescue eggDashCollect eggDashRewarded
 * No rules change: eggdash_players / eggdash_days have no rule, so clients
 * cannot touch them; the Admin SDK ignores rules.
 */

const functions = require('firebase-functions/v1');
const core = require('./_eggDashCore');

const { io, EggDashError } = core;

async function handleRequest(handler, req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'generic' });
    return;
  }
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  let uid = null;
  if (m) {
    try {
      uid = (await io.verifyIdToken(m[1])).uid;
    } catch (_) {
      uid = null;
    }
  }
  if (!uid) {
    res.status(401).json({ error: 'sign_in' });
    return;
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  try {
    res.status(200).json(await handler({ uid, body }));
  } catch (e) {
    if (e instanceof EggDashError) res.status(e.status || 400).json({ error: e.code });
    else {
      console.error('[eggDash]', e && e.message);
      res.status(500).json({ error: 'generic' });
    }
  }
}

const endpoint = (handler) => functions
  .runWith({ memory: '256MB', timeoutSeconds: 30 })
  .https.onRequest((req, res) => handleRequest(handler, req, res));

exports.eggDashState = endpoint(core.getState);
exports.eggDashStart = endpoint(core.startRun);
exports.eggDashFinish = endpoint(core.finishRun);
exports.eggDashRescue = endpoint(core.rescueRun);
exports.eggDashCollect = endpoint(core.collectPen);
exports.eggDashRewarded = endpoint(core.rewardRun);

Object.defineProperty(exports, '_internal', { value: { handleRequest, core }, enumerable: false });
