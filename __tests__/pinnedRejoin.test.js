// subscribeToPinned has no onStatus caller: after the self-healing channel
// rejoins (resilientChannel.js) it must re-fetch the pins once by itself.

jest.mock('../Code/Supabase/client', () => {
  const channels = [];
  return {
    supabase: {
      channel: jest.fn((topic) => {
        const ch = {
          topic, handlers: {}, statusCb: null,
          on(type, _f, cb) { (this.handlers[type] ||= []).push(cb); return this; },
          subscribe(cb) { this.statusCb = cb; return this; },
        };
        channels.push(ch);
        return ch;
      }),
      removeChannel: jest.fn(),
    },
    __channels: channels,
  };
});

jest.mock('@react-native-firebase/auth', () => ({ getAuth: () => ({ currentUser: null }), getIdToken: jest.fn() }));

const { __channels } = require('../Code/Supabase/client');
const { subscribeToPinned } = require('../Code/Supabase/chatBackend');

const sys = (ch, status) => ch.handlers.system.forEach((h) => h({ extension: 'postgres_changes', status }));

beforeEach(() => { jest.useFakeTimers(); jest.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { jest.useRealTimers(); console.warn.mockRestore(); });

test('pins re-fetched once after a server drop + rejoin, not on the first join', () => {
  const onChange = jest.fn();
  const unsub = subscribeToPinned('room1', { onChange });
  const first = __channels[0];
  first.statusCb('SUBSCRIBED');
  sys(first, 'ok');
  expect(onChange).not.toHaveBeenCalled();

  first.handlers.postgres_changes[0]({});
  expect(onChange).toHaveBeenCalledTimes(1);

  sys(first, 'error');
  jest.advanceTimersByTime(13000);
  const second = __channels[1];
  second.statusCb('SUBSCRIBED');
  expect(onChange).toHaveBeenCalledTimes(2);
  unsub();
});
