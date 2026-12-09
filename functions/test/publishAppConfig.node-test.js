// node --test functions/test/publishAppConfig.node-test.js
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo', databaseURL: 'https://demo.firebaseio.com' });
const test = require('node:test');
const assert = require('node:assert');
const mod = require('../publishAppConfig');
const { io, publish, PATHS } = mod._internals;

const DB = { supabase_server: 'self', api: 'SECRET-KEY' };

test('exports one onWrite trigger per path + the schedule', () => {
  assert.deepEqual(PATHS, ['supabase_server']);
  assert.ok(mod.publishAppConfigOn_supabase_server);
  assert.ok(mod.publishAppConfigScheduled);
});

test('publishes only the listed paths to the adoptme-diff-de zone', async () => {
  let sent;
  io.read = async (p) => DB[p];
  io.storageKey = () => 'k';
  io.now = () => 123;
  io.put = async (url, init) => { sent = { url, init }; return { ok: true }; };
  const r = await publish('test');
  assert.equal(r.ok, true);
  assert.equal(sent.url, 'https://storage.bunnycdn.com/adoptme-diff-de/config/app.json');
  assert.equal(sent.init.method, 'PUT');
  assert.equal(sent.init.headers.AccessKey, 'k');
  assert.deepEqual(JSON.parse(sent.init.body), { v: 1, updated: 123, supabase_server: 'self' });
  assert.ok(!sent.init.body.includes('SECRET-KEY'));
});

test('missing value is published as null (app treats it as cloud)', async () => {
  let sent;
  io.read = async () => undefined;
  io.storageKey = () => 'k';
  io.put = async (url, init) => { sent = init; return { ok: true }; };
  await publish('test');
  assert.equal(JSON.parse(sent.body).supabase_server, null);
});

test('no key → no upload', async () => {
  let called = false;
  io.storageKey = () => undefined;
  io.put = async () => { called = true; return { ok: true }; };
  const r = await publish('test');
  assert.equal(r.ok, false);
  assert.equal(called, false);
});

test('upload error is reported', async () => {
  io.storageKey = () => 'k';
  io.put = async () => ({ ok: false, status: 401 });
  const r = await publish('test');
  assert.deepEqual(r, { ok: false, status: 401 });
});
