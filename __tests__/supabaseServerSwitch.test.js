// Remote server switch in Code/Supabase/client.js (ported from Blox
// 2026-12-09): the app's `supabase` object forwards to the client of the
// chosen server; only the two built-in servers can be chosen; a switch moves
// to a new client, tells listeners (resilientChannel reopens every chat
// channel) and closes the old one. While the self server's key is the
// placeholder, "self" is refused and the app stays on cloud.

function load({ initialConfig = null, selfKey = 'k-self' } = {}) {
  jest.resetModules();
  const made = [];
  const cfg = { listener: null };
  jest.doMock('react-native-url-polyfill/auto', () => ({}));
  jest.doMock('@react-native-firebase/auth', () => ({
    getAuth: () => ({ currentUser: null }),
    getIdToken: async () => null,
    getIdTokenResult: async () => null,
    onAuthStateChanged: () => () => {},
  }));
  jest.doMock('../Code/Helper/Environment', () => ({
    __esModule: true,
    default: {
      supabaseUrl: 'https://cloud.example', supabasePublishableKey: 'k-cloud',
      supabaseSelfUrl: 'https://self.example', supabaseSelfPublishableKey: selfKey,
    },
  }));
  jest.doMock('../Code/Helper/appConfig', () => ({
    getAppConfig: () => initialConfig,
    onAppConfig: (fn) => { cfg.listener = fn; return () => {}; },
  }));
  jest.doMock('@supabase/supabase-js', () => ({
    createClient: (url, key, opts) => {
      const c = {
        url, key, opts,
        removed: 0, disconnected: 0,
        from: function from(t) { return { table: t, url: this.url }; },
        removeAllChannels() { this.removed++; },
        realtime: { disconnect() { c.disconnected++; }, connect() {}, getChannels: () => [] },
      };
      made.push(c);
      return c;
    },
  }));
  jest.useFakeTimers();
  const mod = require('../Code/Supabase/client');
  return { mod, made, cfg };
}

beforeEach(() => { jest.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { jest.useRealTimers(); console.warn.mockRestore(); });

test('starts on cloud when nothing is set (released-build behaviour)', () => {
  const { mod, made } = load();
  expect(mod.getSupabaseServer()).toBe('cloud');
  expect(made).toHaveLength(1);
  expect(made[0].url).toBe('https://cloud.example');
  expect(made[0].key).toBe('k-cloud');
  expect(typeof made[0].opts.accessToken).toBe('function'); // Firebase token auth kept
  expect(mod.supabase.from('messages')).toEqual({ table: 'messages', url: 'https://cloud.example' });
});

test('starts on self when the cached setting says self', () => {
  const { mod, made } = load({ initialConfig: { v: 1, supabase_server: 'self' } });
  expect(mod.getSupabaseServer()).toBe('self');
  expect(mod.supabase.from('x').url).toBe('https://self.example');
  expect(typeof made[0].opts.accessToken).toBe('function');
});

test('any other value (even an address) means cloud', () => {
  for (const v of ['https://evil.example', 'SELF', 1, true, {}]) {
    const { mod } = load({ initialConfig: { v: 1, supabase_server: v } });
    expect(mod.getSupabaseServer()).toBe('cloud');
  }
});

test('a live switch builds the new client, notifies listeners, closes the old one', () => {
  const { mod, made, cfg } = load();
  const seen = [];
  mod.onServerSwitch((s) => seen.push(s));
  cfg.listener({ v: 1, supabase_server: 'self' });
  expect(mod.getSupabaseServer()).toBe('self');
  expect(seen).toEqual(['self']);
  expect(mod.supabase.from('m').url).toBe('https://self.example');
  expect(mod.supabase.realtime).toBe(made[1].realtime);
  jest.runAllTimers();
  expect(made[0].removed).toBe(1);
  expect(made[0].disconnected).toBe(1);
  // switching back works the same way
  cfg.listener({ v: 1, supabase_server: 'cloud' });
  expect(mod.supabase.from('m').url).toBe('https://cloud.example');
  expect(seen).toEqual(['self', 'cloud']);
});

test('the same value again does nothing', () => {
  const { mod, made, cfg } = load();
  const seen = jest.fn();
  mod.onServerSwitch(seen);
  cfg.listener({ v: 1, supabase_server: 'cloud' });
  cfg.listener({ v: 1 });
  expect(made).toHaveLength(1);
  expect(seen).not.toHaveBeenCalled();
});

test('placeholder self key: "self" is refused, app stays on cloud and warns', () => {
  const { mod, made, cfg } = load({
    initialConfig: { v: 1, supabase_server: 'self' },
    selfKey: 'SELF_PUBLISHABLE_KEY_PENDING',
  });
  expect(mod.getSupabaseServer()).toBe('cloud');
  expect(made[0].url).toBe('https://cloud.example');
  const seen = jest.fn();
  mod.onServerSwitch(seen);
  cfg.listener({ v: 1, supabase_server: 'self' });
  expect(mod.getSupabaseServer()).toBe('cloud');
  expect(made).toHaveLength(1);
  expect(seen).not.toHaveBeenCalled();
  expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/staying on cloud/));
});
