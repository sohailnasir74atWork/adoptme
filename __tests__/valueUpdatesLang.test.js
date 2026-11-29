// Value-update pushes in the app language: which topics a device joins and leaves.
const { topicPlan, applyTopicPlan, langTopic, SUPPORTED, BASE_TOPIC, LANG_TOPIC_KEY } = require('../Code/Helper/valueUpdatesLang');

const other = SUPPORTED.find((l) => l !== 'en');

describe('langTopic', () => {
  it('uses the app language, its base language, or English', () => {
    expect(langTopic(other)).toBe(`${BASE_TOPIC}-${other}`);
    expect(langTopic(`${other}-XX`)).toBe(`${BASE_TOPIC}-${other}`);
    expect(langTopic('zz')).toBe(`${BASE_TOPIC}-en`);
    expect(langTopic(undefined)).toBe(`${BASE_TOPIC}-en`);
  });
});

describe('topicPlan', () => {
  it('ON: joins only the language topic and leaves the plain one (no double pushes)', () => {
    expect(topicPlan({ on: true, lng: other })).toEqual({ join: [`${BASE_TOPIC}-${other}`], leave: [BASE_TOPIC], save: `${BASE_TOPIC}-${other}` });
  });
  it('a language change leaves the old language topic', () => {
    const p = topicPlan({ on: true, lng: 'en', prev: `${BASE_TOPIC}-${other}` });
    expect(p.join).toEqual([`${BASE_TOPIC}-en`]);
    expect(p.leave).toEqual([BASE_TOPIC, `${BASE_TOPIC}-${other}`]);
  });
  it('OFF: leaves every value-update topic', () => {
    const p = topicPlan({ on: false, lng: other, prev: `${BASE_TOPIC}-en` });
    expect(p.join).toEqual([]);
    expect(p.leave.sort()).toEqual([BASE_TOPIC, `${BASE_TOPIC}-${other}`, `${BASE_TOPIC}-en`].sort());
    expect(p.save).toBeNull();
  });
});

describe('applyTopicPlan', () => {
  const store = () => { const m = {}; return { m, set: (k, v) => { m[k] = v; }, remove: (k) => { delete m[k]; } }; };

  it('joins first, then leaves, then remembers the topic', async () => {
    const calls = [];
    const s = store();
    const ok = await applyTopicPlan(topicPlan({ on: true, lng: other }), {
      subscribe: async (t) => calls.push(`+${t}`), unsubscribe: async (t) => calls.push(`-${t}`), storage: s,
    });
    expect(ok).toBe(true);
    expect(calls).toEqual([`+${BASE_TOPIC}-${other}`, `-${BASE_TOPIC}`]);
    expect(s.m[LANG_TOPIC_KEY]).toBe(`${BASE_TOPIC}-${other}`);
  });

  it('a failed join leaves the old topics alone (English pushes keep coming)', async () => {
    const calls = [];
    const ok = await applyTopicPlan(topicPlan({ on: true, lng: other }), {
      subscribe: async () => { throw new Error('offline'); }, unsubscribe: async (t) => calls.push(t), storage: store(),
    });
    expect(ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it('a failed leave is reported (retry next time) but the join is remembered', async () => {
    const s = store();
    const ok = await applyTopicPlan(topicPlan({ on: true, lng: other }), {
      subscribe: async () => {}, unsubscribe: async () => { throw new Error('offline'); }, storage: s,
    });
    expect(ok).toBe(false);
    expect(s.m[LANG_TOPIC_KEY]).toBe(`${BASE_TOPIC}-${other}`);
  });
});
