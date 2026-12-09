// Self-healing Realtime channel for postgres_changes (2026-12-02).
// Copied from the Blox app (Blox_Fruit/Code/Supabase/resilientChannel.js);
// keep the two in sync. Adopt Me's own cleanup does not touch the publication,
// but the hosted-Supabase restarts below hit this project too.
//
// Supabase Realtime can drop a channel's postgres_changes subscription on the
// server while the WebSocket and the channel itself stay "joined":
//   - when a table leaves the supabase_realtime publication (our nightly chat
//     cleanup, supabase/051, does this at 00:30 UTC), Realtime sends ONE
//     `system` message { extension: 'postgres_changes', status: 'error',
//     message: 'Unable to subscribe to changes …' } and deletes the
//     subscription. Nothing arrives after that, even once the table is back,
//     and supabase-js never reports CHANNEL_ERROR — the screen looks live but
//     is dead until the user leaves and re-enters the chat.
//   - after its own replication restarts (rebalance / slot errors, several
//     times a day on hosted Supabase) Realtime can re-subscribe the channel by
//     itself and send a second `system` "ok"; changes in between are lost.
// Reproduced on the self-hosted test stack (selfhost-test/blox/test/
// rt_signal_probe.js): before this fix 0 of 10 later inserts arrived.
//
// openResilientChannel() wraps one channel and handles both:
//   - system error → close it, report CLOSED, reopen a fresh channel after a
//     backoff (10 s, 20 s, then every 30 s, with jitter so every phone does
//     not rejoin in the same second). While the table is still out of the
//     publication the reopen gets the same error and simply waits again.
//   - a second system "ok" on the same channel → report CLOSED then
//     SUBSCRIBED, so the screen's existing reconnect path back-fills the gap.
// Callers already treat "SUBSCRIBED after a non-SUBSCRIBED status" as a
// reconnect (gap-fill / delta sync), so no screen needs new logic.
//
// Server timing seen on the test stack: Realtime notices a publication change
// on its ~1-minute poll, so the error arrives up to ~60 s after the cleanup
// starts, and after the table is back it can take another ~60 s before events
// flow (it then sends the second "ok" handled above). Nothing is lost: the
// caller's gap-fill picks up everything sent meanwhile (8 of 8 in the test).
//
// Cost: no polling. A rejoin is a channel join (not a billed message) plus the
// caller's one gap-fill read, and it only happens after the server says the
// subscription is gone (each night: a few rejoins per open chat screen).

import { supabase, onServerSwitch } from './client';

const RETRY_DELAYS_MS = [10000, 20000, 30000];
const MAX_REJOINS = 120; // ~1 hour of retries, then give up until the screen reopens

const withJitter = (ms) => Math.round(ms * (0.75 + Math.random() * 0.5));

// Every open resilient channel, so a server switch (client.js, remote setting
// `supabase_server`) can move them all to the new server at once.
const openChannels = new Set();
if (typeof onServerSwitch === 'function') {
  onServerSwitch(() => { openChannels.forEach((h) => { try { h.reopen(); } catch (_) {} }); });
}

// topic():  returns a fresh, unique topic string for every open.
// bind(ch): adds the .on('postgres_changes', …) bindings and returns ch.
// onStatus(status, err): receives SUBSCRIBED / CLOSED / CHANNEL_ERROR / TIMED_OUT.
// Returns close(): removes the channel, stops retries, reports CLOSED once.
export function openResilientChannel({ topic, bind, onStatus, label = 'realtime' }) {
  let closed = false;
  let current = null;
  let retryTimer = null;
  let rejoins = 0;

  const report = (status, err) => {
    if (closed) return;
    try { onStatus?.(status, err); } catch (e) {
      console.warn(`[${label}] onStatus handler failed:`, e?.message);
    }
  };

  const drop = (ch) => {
    try { supabase.removeChannel(ch); } catch {}
  };

  const open = () => {
    if (closed) return;
    let sawOk = false;
    const ch = bind(supabase.channel(topic()));

    ch.on('system', {}, (payload) => {
      if (closed || ch !== current) return;
      if (payload?.extension !== 'postgres_changes') return;

      if (payload.status === 'error') {
        // The server removed our subscription. Rejoin on a fresh channel.
        current = null;
        drop(ch);
        report('CLOSED');
        if (rejoins >= MAX_REJOINS) {
          console.warn(`[${label}] subscription dropped by server; giving up after ${rejoins} rejoins`);
          return;
        }
        const delay = withJitter(RETRY_DELAYS_MS[Math.min(rejoins, RETRY_DELAYS_MS.length - 1)]);
        rejoins += 1;
        console.warn(`[${label}] subscription dropped by server (${payload.message || 'no reason'}); rejoining in ${Math.round(delay / 1000)} s`);
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = setTimeout(() => { retryTimer = null; open(); }, delay);
        return;
      }

      if (payload.status === 'ok') {
        if (sawOk) {
          // Re-subscribed by the server after a hiccup on its side: anything
          // sent in between never reached us. Make the caller back-fill.
          report('CLOSED');
          report('SUBSCRIBED');
        }
        sawOk = true;
        rejoins = 0;
      }
    });

    current = ch;
    ch.subscribe((status, err) => {
      if (ch !== current) return; // a channel we already replaced or closed
      report(status, err);
    });
  };

  open();

  // Server switch: the old client has already been torn down (its channels
  // removed there), so just report CLOSED and join again — supabase.channel()
  // now goes to the new server. SUBSCRIBED after CLOSED makes the screen
  // back-fill, so nothing sent during the switch is missed.
  const handle = {
    reopen: () => {
      if (closed) return;
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      current = null;
      report('CLOSED');
      rejoins = 0;
      open();
    },
  };
  openChannels.add(handle);

  return () => {
    if (closed) return;
    openChannels.delete(handle);
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    const ch = current;
    current = null;
    // Keep the old behaviour: removing a channel reported CLOSED to the caller
    // (chat_meta / group_meta use it to delta-sync on the next SUBSCRIBED).
    report('CLOSED');
    closed = true;
    if (ch) drop(ch);
  };
}
