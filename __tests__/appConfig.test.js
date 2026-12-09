// Code/Helper/appConfig.js: CDN file for `supabase_server`, MMKV cache, and a
// one-time RTDB fallback only when the CDN fails and nothing is cached.

function load({ cached = null, fetchImpl, rtdbValue = 'cloud' } = {}) {
  jest.resetModules();
  const store = new Map(cached ? [['appConfigV1', JSON.stringify(cached)]] : []);
  const rtdb = { reads: 0 };
  jest.doMock('react-native', () => ({
    AppState: { currentState: 'active', addEventListener: jest.fn() },
  }));
  jest.doMock('react-native-mmkv', () => ({
    createMMKV: () => ({ getString: (k) => store.get(k), set: (k, v) => store.set(k, v) }),
  }));
  jest.doMock('@react-native-firebase/app', () => ({ getApp: () => ({}), getApps: () => [{}] }));
  jest.doMock('@react-native-firebase/database', () => ({
    getDatabase: () => ({}),
    ref: (_db, path) => ({ path }),
    get: async (r) => { rtdb.reads++; rtdb.path = r.path; return { exists: () => true, val: () => rtdbValue }; },
  }));
  global.fetch = jest.fn(fetchImpl);
  const mod = require('../Code/Helper/appConfig');
  return { mod, store, rtdb };
}

const ok = (body) => async () => ({ ok: true, json: async () => body });
const fail = async () => ({ ok: false, status: 404 });

beforeEach(() => { jest.useFakeTimers(); jest.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { jest.useRealTimers(); delete global.fetch; console.warn.mockRestore(); });

test('reads the CDN file, caches it, tells listeners; no RTDB read', async () => {
  const { mod, store, rtdb } = load({ fetchImpl: ok({ v: 1, supabase_server: 'self' }) });
  const seen = [];
  mod.onAppConfig((c) => seen.push(c.supabase_server));
  await mod.refreshAppConfig({ force: true });
  expect(global.fetch.mock.calls[0][0]).toMatch(/^https:\/\/check-diff-adoptme\.b-cdn\.net\/config\/app\.json\?b=\d+$/);
  expect(mod.getAppConfig().supabase_server).toBe('self');
  expect(JSON.parse(store.get('appConfigV1')).supabase_server).toBe('self');
  expect(seen).toContain('self');
  expect(rtdb.reads).toBe(0);
});

test('CDN fails with nothing cached → one RTDB read of /supabase_server, once per launch', async () => {
  const { mod, rtdb } = load({ fetchImpl: fail, rtdbValue: 'cloud' });
  await mod.refreshAppConfig({ force: true });
  await mod.refreshAppConfig({ force: true });
  await mod.refreshAppConfig({ force: true });
  expect(rtdb.reads).toBe(1);
  expect(rtdb.path).toBe('supabase_server');
  expect(mod.getAppConfig().supabase_server).toBe('cloud');
});

test('CDN fails with a cached copy → keeps the cache, no RTDB read', async () => {
  const { mod, rtdb } = load({ cached: { v: 1, supabase_server: 'self' }, fetchImpl: fail });
  expect(mod.getAppConfig().supabase_server).toBe('self');
  await mod.refreshAppConfig({ force: true });
  expect(rtdb.reads).toBe(0);
  expect(mod.getAppConfig().supabase_server).toBe('self');
});

test('a file without v:1 is ignored', async () => {
  const { mod } = load({ cached: { v: 1, supabase_server: 'cloud' }, fetchImpl: ok({ supabase_server: 'self' }) });
  await mod.refreshAppConfig({ force: true });
  expect(mod.getAppConfig().supabase_server).toBe('cloud');
});

test('the open timer re-reads the file every 5 minutes', async () => {
  const { mod } = load({ fetchImpl: ok({ v: 1, supabase_server: 'cloud' }) });
  await mod.refreshAppConfig();
  const before = global.fetch.mock.calls.length;
  jest.advanceTimersByTime(5 * 60 * 1000);
  expect(global.fetch.mock.calls.length).toBe(before + 1);
});
