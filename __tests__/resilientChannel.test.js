// openResilientChannel: rejoin after Realtime drops a postgres_changes
// subscription (system error), back-fill signal after a server-side
// re-subscribe (second system ok), and clean close.

jest.mock('../Code/Supabase/client', () => {
  const channels = [];
  const makeChannel = (topic) => {
    const ch = {
      topic,
      handlers: { system: [], postgres_changes: [] },
      statusCb: null,
      removed: false,
      on(type, _filter, cb) { this.handlers[type].push(cb); return this; },
      subscribe(cb) { this.statusCb = cb; return this; },
      emitSystem(p) { this.handlers.system.forEach((h) => h(p)); },
      emitStatus(s) { this.statusCb?.(s); },
    };
    channels.push(ch);
    return ch;
  };
  const switchFns = new Set();
  return {
    supabase: {
      channel: jest.fn(makeChannel),
      removeChannel: jest.fn((ch) => { ch.removed = true; ch.statusCb?.('CLOSED'); }),
    },
    onServerSwitch: (fn) => { switchFns.add(fn); return () => switchFns.delete(fn); },
    __switch: (s) => switchFns.forEach((fn) => fn(s)),
    __channels: channels,
  };
});

const { supabase, __channels, __switch } = require('../Code/Supabase/client');
const { openResilientChannel } = require('../Code/Supabase/resilientChannel');

const ERR = { extension: 'postgres_changes', status: 'error', message: 'Unable to subscribe to changes with given parameters' };
const OK = { extension: 'postgres_changes', status: 'ok', message: 'Subscribed to PostgreSQL' };

let n = 0;
const topic = () => `t${++n}`;

beforeEach(() => {
  jest.useFakeTimers();
  __channels.length = 0;
  supabase.channel.mockClear();
  supabase.removeChannel.mockClear();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  console.warn.mockRestore();
});

test('binds postgres_changes, subscribes and forwards status', () => {
  const statuses = [];
  const bind = jest.fn((ch) => ch.on('postgres_changes', {}, () => {}));
  openResilientChannel({ topic, bind, onStatus: (s) => statuses.push(s) });
  expect(bind).toHaveBeenCalledTimes(1);
  __channels[0].emitStatus('SUBSCRIBED');
  __channels[0].emitSystem(OK);
  expect(statuses).toEqual(['SUBSCRIBED']);
});

test('system error → CLOSED, drops the channel, rejoins after backoff, SUBSCRIBED again', () => {
  const statuses = [];
  openResilientChannel({ topic, bind: (ch) => ch, onStatus: (s) => statuses.push(s) });
  const first = __channels[0];
  first.emitStatus('SUBSCRIBED');
  first.emitSystem(OK);

  first.emitSystem(ERR);
  expect(first.removed).toBe(true);
  expect(statuses).toEqual(['SUBSCRIBED', 'CLOSED']); // removal's own CLOSED is not doubled
  expect(__channels).toHaveLength(1);

  jest.advanceTimersByTime(13000); // 10 s ± jitter
  expect(__channels).toHaveLength(2);
  const second = __channels[1];
  expect(second.topic).not.toBe(first.topic);
  second.emitStatus('SUBSCRIBED');
  second.emitSystem(OK);
  expect(statuses).toEqual(['SUBSCRIBED', 'CLOSED', 'SUBSCRIBED']);
});

test('keeps retrying while the table is still out of the publication', () => {
  openResilientChannel({ topic, bind: (ch) => ch, onStatus: () => {} });
  __channels[0].emitSystem(ERR);
  jest.advanceTimersByTime(13000);
  expect(__channels).toHaveLength(2);
  __channels[1].emitStatus('SUBSCRIBED');
  __channels[1].emitSystem(ERR); // still dropped
  jest.advanceTimersByTime(14000);
  expect(__channels).toHaveLength(2); // second wait is 20 s ± jitter
  jest.advanceTimersByTime(12000);
  expect(__channels).toHaveLength(3);
});

test('second system ok on the same channel → CLOSED + SUBSCRIBED (caller back-fills)', () => {
  const statuses = [];
  openResilientChannel({ topic, bind: (ch) => ch, onStatus: (s) => statuses.push(s) });
  const ch = __channels[0];
  ch.emitStatus('SUBSCRIBED');
  ch.emitSystem(OK);
  ch.emitSystem(OK); // server re-subscribed us after its own restart
  expect(statuses).toEqual(['SUBSCRIBED', 'CLOSED', 'SUBSCRIBED']);
  expect(ch.removed).toBe(false);
});

test('close() reports CLOSED once, removes the channel and cancels a pending rejoin', () => {
  const statuses = [];
  const close = openResilientChannel({ topic, bind: (ch) => ch, onStatus: (s) => statuses.push(s) });
  __channels[0].emitStatus('SUBSCRIBED');
  __channels[0].emitSystem(ERR); // rejoin pending
  close();
  close();
  jest.advanceTimersByTime(120000);
  expect(__channels).toHaveLength(1);
  expect(statuses).toEqual(['SUBSCRIBED', 'CLOSED', 'CLOSED']);
});

test('ignores system messages from other extensions and from replaced channels', () => {
  const statuses = [];
  openResilientChannel({ topic, bind: (ch) => ch, onStatus: (s) => statuses.push(s) });
  const first = __channels[0];
  first.emitSystem({ extension: 'presence', status: 'error' });
  expect(first.removed).toBe(false);
  first.emitSystem(ERR);
  jest.advanceTimersByTime(13000);
  first.emitSystem(ERR); // late message on the dropped channel
  first.emitStatus('SUBSCRIBED');
  expect(__channels).toHaveLength(2);
  expect(statuses).toEqual(['CLOSED']);
});

test('server switch: every open channel reports CLOSED and joins again on the new server', () => {
  const statuses = [];
  const mine = () => __channels.filter((c) => c.tag === 'sw1');
  openResilientChannel({ topic, bind: (ch) => { ch.tag = 'sw1'; return ch; }, onStatus: (s) => statuses.push(s) });
  const first = mine()[0];
  first.emitStatus('SUBSCRIBED');
  __switch('self');
  expect(mine()).toHaveLength(2);               // a fresh channel, right away
  first.emitStatus('CLOSED');                    // old client tearing down: ignored
  mine()[1].emitStatus('SUBSCRIBED');
  expect(statuses).toEqual(['SUBSCRIBED', 'CLOSED', 'SUBSCRIBED']); // → screen back-fills
});

test('a closed channel is not reopened by a later switch', () => {
  const mine = () => __channels.filter((c) => c.tag === 'sw2');
  const close = openResilientChannel({ topic, bind: (ch) => { ch.tag = 'sw2'; return ch; }, onStatus: () => {} });
  close();
  __switch('cloud');
  expect(mine()).toHaveLength(1);
});
