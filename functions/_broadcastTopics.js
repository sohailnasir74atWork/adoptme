/**
 * _broadcastTopics — send an all-devices push in every app language
 * (2026-11-29, owner: "make notifications in native languages"; AI_Projects
 * Ops/features/LOG.md).
 *
 * App builds from 2026-11-29 join only `value-updates-<app language>`
 * (Code/Helper/valueUpdatesLang.js) and leave the plain `value-updates`.
 * Older builds are still on the plain topic. So every broadcast goes English
 * to `value-updates` + once per language to `value-updates-<lang>`. A topic
 * nobody has joined yet delivers to no one. FCM sends are free.
 *
 * LANGS must match the app's Code/Translation/*.json and the publisher's
 * DataFetching/publish-all/lib/pushText.js. Same file in the three apps
 * except this list.
 */
const LANGS = ['en', 'ar', 'de', 'es', 'fr', 'ko', 'ru'];
const BASE_TOPIC = 'value-updates';

const targets = () => [{ topic: BASE_TOPIC, lang: 'en' }, ...LANGS.map((lang) => ({ topic: `${BASE_TOPIC}-${lang}`, lang }))];

/**
 * msg: a complete FCM message (its topic is replaced). titleFor(lang) /
 * bodyFor(lang) return the text for that language, or a falsy value to keep
 * the message's own. Returns { sent, failed }; never throws.
 */
async function sendToAllLanguages(messaging, msg, { titleFor = () => null, bodyFor = () => null } = {}) {
  let sent = 0;
  const failed = [];
  for (const { topic, lang } of targets()) {
    const title = titleFor(lang) || msg.notification?.title;
    const body = bodyFor(lang) || msg.notification?.body;
    const { token, condition, ...rest } = msg; // eslint-disable-line no-unused-vars
    try {
      await messaging.send({ ...rest, topic, notification: { ...(msg.notification || {}), title, body } });
      sent++;
    } catch (e) {
      failed.push(`${topic}: ${e.message}`);
    }
  }
  return { sent, failed };
}

module.exports = { LANGS, BASE_TOPIC, targets, sendToAllLanguages };
