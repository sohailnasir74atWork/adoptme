/**
 * functions/_pushTexts.js — per-player push wording in every app language.
 *   cd functions && node --test test/pushTexts.test.js
 * No emulator, no network: RTDB and FCM are tiny fakes.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');

const { LANGS } = require('../_broadcastTopics');
const P = require('../_pushTexts');

const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

// Today's English strings, copied from the senders before the change.
const OLD_EN = {
  CHAT: {
    photo: '📷 Photo',
    petOne: '🐾 Sent a pet',
    petMany: '🐾 Sent {count} pets',
    newMessage: 'New message',
    newMessageTitle: 'New Message',
    someone: 'Someone',
    groupChat: 'Group Chat',
  },
  GROUP: {
    inviteTitle: 'Group Invitation',
    inviteBody: '{name} invited you to join "{group}"',
    joinTitle: 'Join Request',
    joinBody: '{name} wants to join "{group}"',
    group: 'Group',
    someone: 'Someone',
  },
  TRADE_ALERT: {
    buyTitle: 'Items Available to Buy!',
    saleTitle: 'Someone Needs Your Items!',
    buyBody: '🔥 Wow! {names} matched and available for buy now! Check trades.',
    saleBody: '🔥 Wow! {names} matched and available for sell now! Check trades.',
  },
  TRADE: {
    acceptedTitle: '🤝 Trade Accepted!',
    pingTitle: '📢 Trade Ping!',
    closedTitle: '📴 Trade No Longer Available',
    acceptedBody: '{name} accepted your trade!',
    pingBody: '{name} wants to trade with you!',
    pingItems: '{name} wants to trade with you! {items}',
    closedBody: 'A trade you accepted is no longer available.',
    someone: 'Someone',
  },
  WALLPAPER: {
    yourWallpaper: 'Your wallpaper',
    approvedTitle: 'Your wallpaper is live! 🎉',
    approvedBody: '"{title}" is now in Community wallpapers. You got {stars} stars ⭐',
    rejectedTitle: 'Wallpaper not approved',
    rejectedBody: '"{title}" was not approved because {reason}. You can send another one tomorrow.',
    reason_not_adopt_me: 'it is not about Adopt Me',
    reason_low_quality: 'the picture quality is too low',
    reason_not_yours: 'it looks like someone else\'s picture',
    reason_inappropriate: 'it is not allowed in the app',
    reason_other: 'it does not fit the rules',
  },
  COMMENT: {
    creatorTitle: 'New Comment on Your Post',
    creatorBody: '{name} commented on your post: "{desc}"',
    commenterTitle: 'New Comment on Post',
    commenterBody: '{name} also commented on "{desc}"',
    likerTitle: 'New Comment on Post You Liked',
    likerBody: '{name} commented on a post you liked: "{desc}"',
    aPost: 'a post',
    someone: 'Someone',
  },
  REACTION: {
    creatorTitle: 'New Reaction on Your Post',
    creatorBody: '{name} reacted {emoji} to your post: "{desc}"',
    commenterTitle: 'New Reaction on Post',
    commenterBody: '{name} reacted {emoji} on a post you commented on: "{desc}"',
    likerTitle: 'New Reaction on Post You Liked',
    likerBody: '{name} reacted {emoji} on a post you liked: "{desc}"',
    aPost: 'a post',
    someone: 'Someone',
  },
};

test('every key has every app language, as a non-empty string', () => {
  for (const [table, rows] of Object.entries(P.TEXTS)) {
    for (const [key, row] of Object.entries(rows)) {
      for (const lang of LANGS) {
        assert.equal(typeof row[lang], 'string', `${table}.${key}.${lang} missing`);
        assert.ok(row[lang].trim().length > 0, `${table}.${key}.${lang} empty`);
      }
      assert.deepEqual(Object.keys(row).sort(), [...LANGS].sort(), `${table}.${key} has extra languages`);
    }
  }
});

test('English rows are exactly the old strings, and nothing is left out', () => {
  assert.deepEqual(Object.keys(P.TEXTS).sort(), Object.keys(OLD_EN).sort());
  for (const [table, rows] of Object.entries(OLD_EN)) {
    assert.deepEqual(Object.keys(P.TEXTS[table]).sort(), Object.keys(rows).sort(), `${table} keys`);
    for (const [key, en] of Object.entries(rows)) assert.equal(P.TEXTS[table][key].en, en, `${table}.${key}`);
  }
});

test('every translation keeps the English placeholders', () => {
  for (const [table, rows] of Object.entries(P.TEXTS)) {
    for (const [key, row] of Object.entries(rows)) {
      const want = placeholders(row.en);
      for (const lang of LANGS) assert.deepEqual(placeholders(row[lang]), want, `${table}.${key}.${lang}`);
    }
  }
});

test('emojis in the English wording are kept in every language', () => {
  const emoji = (s) => [...String(s).matchAll(/\p{Extended_Pictographic}/gu)].map((m) => m[0]).sort();
  for (const [table, rows] of Object.entries(P.TEXTS)) {
    for (const [key, row] of Object.entries(rows)) {
      for (const lang of LANGS) assert.deepEqual(emoji(row[lang]), emoji(row.en), `${table}.${key}.${lang}`);
    }
  }
});

// ── builders: English output equals the old inline code ────────────────
const oldPreview = (r) => {
  if (r.text && String(r.text).trim()) return r.text;
  if (r.image_url || (Array.isArray(r.image_urls) && r.image_urls.length > 0)) return '📷 Photo';
  if (Array.isArray(r.fruits) && r.fruits.length > 0) {
    return r.fruits.length === 1 ? '🐾 Sent a pet' : `🐾 Sent ${r.fruits.length} pets`;
  }
  return 'New message';
};

test('chatPreview: English identical to the old previewFor; user text never translated', () => {
  const rows = [
    { text: 'hi {name} $& ok' }, { text: '   ', image_url: 'x' }, { image_urls: ['a'] }, { fruits: [1] },
    { fruits: [1, 2, 3] }, {}, { text: '' }, { image_urls: [] },
  ];
  for (const r of rows) assert.equal(P.chatPreview(r, 'en'), oldPreview(r));
  assert.equal(P.chatPreview({ text: 'hallo' }, 'de'), 'hallo');
  assert.equal(P.chatPreview({ image_url: 'x' }, 'de'), '📷 Foto');
  assert.equal(P.chatPreview({ fruits: [1, 2] }, 'ko'), '🐾 펫 2마리를 보냈어요');
  assert.equal(P.chatPreview({}, 'xx'), 'New message'); // unknown language → English
});

test('tradeTitle / tradeBody: English identical to the old code', () => {
  const oldTitle = (type) => (type === 'trade_accepted' ? '🤝 Trade Accepted!' : type === 'trade_ping' ? '📢 Trade Ping!' : '📴 Trade No Longer Available');
  const oldBody = ({ type, message, fromName }) => message || (type === 'trade_accepted'
    ? `${fromName || 'Someone'} accepted your trade!`
    : type === 'trade_ping'
      ? `${fromName || 'Someone'} wants to trade with you!`
      : 'A trade you accepted is no longer available.');
  for (const type of ['trade_accepted', 'trade_ping', 'trade_closed']) {
    assert.equal(P.tradeTitle('en', type), oldTitle(type));
    for (const fromName of [undefined, '', 'Bunny']) {
      for (const message of [undefined, '', 'Bunny wants to trade with you! (A → B)', 'custom text']) {
        const d = { type, message, fromName };
        assert.equal(P.tradeBody('en', d), oldBody(d), JSON.stringify(d));
      }
    }
  }
});

test('tradeBody: the app\'s English ping is rebuilt in other languages, items kept as written', () => {
  const ping = (message) => ({ type: 'trade_ping', fromName: 'Bunny', message });
  assert.equal(P.tradeBody('de', ping('Bunny wants to trade with you! (Frost Dragon → Shadow)')),
    'Bunny will mit dir traden! (Frost Dragon → Shadow)');
  assert.equal(P.tradeBody('es', ping('Bunny wants to trade with you! ')), '¡Bunny quiere tradear contigo!');
  assert.equal(P.tradeBody('ko', ping('Bunny wants to trade with you!')), 'Bunny 님이 거래하고 싶대요!');
  // Not the app's exact shape → unchanged.
  assert.equal(P.tradeBody('de', ping('Someone else wants to trade with you! (x)')), 'Someone else wants to trade with you! (x)');
  assert.equal(P.tradeBody('de', { type: 'trade_accepted', fromName: 'Bunny', message: 'Bunny accepted' }), 'Bunny accepted');
  assert.equal(P.tradeBody('fr', { type: 'trade_closed' }), 'Un échange que tu as accepté n\'est plus disponible.');
  assert.equal(P.tradeBody('ru', { type: 'trade_accepted' }), 'Кто-то соглашается на твой трейд!');
});

test('wallpaperMessage: English identical to the old code', () => {
  const REASON_TEXT = {
    not_adopt_me: 'it is not about Adopt Me',
    low_quality: 'the picture quality is too low',
    not_yours: 'it looks like someone else\'s picture',
    inappropriate: 'it is not allowed in the app',
  };
  for (const t of [undefined, '', 'Sunset {stars} $1']) {
    const title = t || 'Your wallpaper';
    assert.deepEqual(P.wallpaperMessage('en', { status: 'approved', title: t }, 10), {
      title: 'Your wallpaper is live! 🎉',
      body: `"${title}" is now in Community wallpapers. You got ${10} stars ⭐`,
    });
    for (const reason of [...Object.keys(REASON_TEXT), 'other', undefined]) {
      assert.deepEqual(P.wallpaperMessage('en', { status: 'rejected', title: t, reason }, 10), {
        title: 'Wallpaper not approved',
        body: `"${title}" was not approved because ${REASON_TEXT[reason] || 'it does not fit the rules'}. You can send another one tomorrow.`,
      });
    }
  }
  assert.equal(P.wallpaperMessage('en', { status: 'pending' }, 10), null);
  assert.equal(P.wallpaperMessage('de', { status: 'rejected', title: 'Mein Bild', reason: 'low_quality' }, 10).body,
    '„Mein Bild“ wurde nicht freigegeben, weil die Bildqualität zu niedrig ist. Du kannst morgen ein neues senden.');
});

test('comment / reaction text: English identical to the old code', () => {
  const long = 'x'.repeat(60);
  for (const post of [{}, { desc: 'Nice pet' }, { description: 'Old field' }, { desc: long }]) {
    const pd = post.desc || post.description || 'a post';
    const d = pd.length > 50 ? pd.substring(0, 50) + '...' : pd;
    assert.equal(P.postSnippet(post, 'en'), d);
    const n = 'Bunny';
    assert.deepEqual(P.commentMessage('en', 'creator', { name: n, desc: d }),
      { title: 'New Comment on Your Post', body: `${n} commented on your post: "${d}"` });
    assert.deepEqual(P.commentMessage('en', 'commenter', { name: n, desc: d }),
      { title: 'New Comment on Post', body: `${n} also commented on "${d}"` });
    assert.deepEqual(P.commentMessage('en', 'liker', { name: n, desc: d }),
      { title: 'New Comment on Post You Liked', body: `${n} commented on a post you liked: "${d}"` });
    const e = '🔥';
    assert.deepEqual(P.reactionMessage('en', 'creator', { name: n, emoji: e, desc: d }),
      { title: 'New Reaction on Your Post', body: `${n} reacted ${e} to your post: "${d}"` });
    assert.deepEqual(P.reactionMessage('en', 'commenter', { name: n, emoji: e, desc: d }),
      { title: 'New Reaction on Post', body: `${n} reacted ${e} on a post you commented on: "${d}"` });
    assert.deepEqual(P.reactionMessage('en', 'liker', { name: n, emoji: e, desc: d }),
      { title: 'New Reaction on Post You Liked', body: `${n} reacted ${e} on a post you liked: "${d}"` });
  }
  assert.equal(P.postSnippet({}, 'fr'), 'un post');
  assert.equal(P.postSnippet({ desc: 'Mon post' }, 'fr'), 'Mon post'); // user text untouched
});

// ── language source ────────────────────────────────────────────────────
const fakeDb = (users, { fail = false } = {}) => ({
  ref: (path) => ({
    once: async () => {
      if (fail) throw new Error('rtdb down');
      const v = String(path).split('/').filter(Boolean).reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), { users });
      return { val: () => (v === undefined ? null : v) };
    },
    remove: async () => {},
  }),
});

test('savedLangOf: saved supported code, else null; never throws', async () => {
  const db = fakeDb({ a: { lang: 'ko' }, b: {}, c: { lang: 'pt' }, d: { lang: 'es-ES' }, e: { lang: 'en' } });
  assert.equal(await P.savedLangOf('a', db), 'ko');
  assert.equal(await P.savedLangOf('b', db), null);
  assert.equal(await P.savedLangOf('c', db), null);
  assert.equal(await P.savedLangOf('d', db), 'es');
  assert.equal(await P.savedLangOf('e', db), 'en');
  assert.equal(await P.savedLangOf('', db), null);
  assert.equal(await P.savedLangOf('a', fakeDb({}, { fail: true })), null);
});

// ── already-localized senders: Korean added, users/{uid}/lang preferred ─
test('notifyTradeMatch / notifySquadEvent / runStaffElections have Korean', () => {
  const tm = require('../notifyTradeMatch');
  const sq = require('../notifySquadEvent');
  const { COPY: staff } = require('../runStaffElections')._internals;
  const en = tm.buildMessage({ lang: 'en', from_name: 'Bunny', pet_name: 'Shadow Dragon' });
  assert.equal(en.title, '🎯 Your dream pet is up for trade!');
  assert.equal(en.body, 'Bunny has Shadow Dragon for trade. Tap to see your match.');
  const ko = tm.buildMessage({ lang: 'ko', from_name: 'Bunny', pet_name: 'Shadow Dragon' });
  assert.equal(ko.body, 'Bunny의 Shadow Dragon 거래가 올라왔어요! 눌러서 매치를 확인해 보세요.');
  for (const kind of ['member_joined', 'member_qualified', 'reward']) {
    const r = { kind, friend_name: 'Bunny', count: 3, days: 7 };
    const k = sq.buildMessage({ ...r, lang: 'ko' });
    assert.notDeepEqual(k, sq.buildMessage({ ...r, lang: 'en' }), kind);
    assert.doesNotMatch(k.title + k.body, /\{\w+\}/, kind);
  }
  assert.deepEqual(Object.keys(staff.ko).sort(), Object.keys(staff.en).sort());
  for (const lang of LANGS) assert.ok(staff[lang], `staff COPY ${lang}`);
});

test('notifyBirthdays / notifyBirthdayWishes: users/{uid}/lang wins over squad_codes.lang', async () => {
  const sent = [];
  Object.defineProperty(admin, 'messaging', {
    configurable: true,
    value: () => ({ send: async (m) => { sent.push(m); return 'id'; } }),
  });
  try {
    const db = fakeDb({
      a: { fcmToken: 'ta', lang: 'ko' }, // app says Korean, squad_codes says Russian
      b: { fcmToken: 'tb' }, // no app language → squad_codes (de)
      c: { fcmToken: 'tc' }, // nothing anywhere → English
    });
    const supabase = (rpcRows) => ({
      rpc: async (name) => ({ data: name === 'birthday_thanks_push_batch' ? [] : rpcRows, error: null }),
      from: () => ({ select: () => ({ in: async () => ({ data: [{ uid: 'a', lang: 'ru' }, { uid: 'b', lang: 'de' }], error: null }) }) }),
    });
    const bd = require('../notifyBirthdays')._internals;
    await bd.run(db, supabase(['a', 'b', 'c']));
    const byToken = Object.fromEntries(sent.map((m) => [m.token, m.notification.title]));
    assert.deepEqual(byToken, { ta: bd.COPY.ko.title, tb: bd.COPY.de.title, tc: bd.COPY.en.title });

    sent.length = 0;
    const bw = require('../notifyBirthdayWishes')._internals;
    await bw.run(db, supabase([{ uid: 'a', kind: 'first', from_name: 'Bunny' }, { uid: 'c', kind: 'summary', wishes: 4 }]));
    const t = Object.fromEntries(sent.map((m) => [m.token, m.notification.title]));
    assert.deepEqual(t, { ta: bw.COPY.ko.first('Bunny').title, tc: '🎉 You got 4 birthday wishes!' });
  } finally {
    delete admin.messaging;
  }
});
