/**
 * ValueGuess.jsx — the daily mystery pet (2026-11-27, owner-approved
 * daily-games plan, demo Ops/features/daily-games-demo-2026-11-27).
 *
 * Everyone gets the same pet each UTC day (rules: valueGuessLogic.js). The
 * player picks pets from a search; each guess shows four clues (rarity,
 * group, value, neon value) as green / yellow / red with ↑↓. 6 tries, Pro +1,
 * one "+2 tries" video a day. Solving pays XP through addXP (the same path
 * as Daily Quiz); signed-out players play for the streak only.
 *
 * Ads (owner rules): never during play or on the first visit of the day;
 * rewarded only when tapped (+2 tries, 2× XP, save streak); one interstitial
 * on the result card when the player comes back to a finished puzzle later
 * that day. Pro sees no ads (the managers check Pro themselves too).
 *
 * Progress and streak live on the phone in their own MMKV store
 * ('value-guess'), so nothing new is written to the server except XP.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, Modal, ScrollView, StyleSheet, Image, Share, Platform, ActivityIndicator,
} from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import SwipeableBottomDrawer from '../Helper/SwipeableBottomDrawer';
import { getThemeColors } from '../Helper/themeColors';
import { useGlobalState } from '../GlobelStats';
import { useLocalState } from '../LocalGlobelStats';
import { useModalTransition } from '../Helper/modalPresentation';
import { getServerTimeQuick } from '../Helper/serverTime';
import { resolveItemImage } from '../Helper/valueSources';
import { addXP } from './xpUtils';
import { watchGameAd, adNoteKey } from './gameAds';
import InterstitialAdManager from '../Ads/IntAd';
import { trackGrowthEvent } from '../Helper/growthAnalytics';
import config from '../Helper/Environment';
import {
  buildPool, buildChoices, pickMystery, compareGuess, emojiRow, dayNumber, puzzleNumber, triesAllowed,
  xpFor, streakStatus, currentStreak, saveStreak, finishStreak, hitsChest, CHEST_XP, shortValue, shareText, groupOf,
} from './valueGuessLogic';
import { petRecords } from './petCatalog';
import { isMatch } from '../Helper/searchHelper';

let store = null;
const getStore = () => {
  if (store) return store;
  try {
    const { createMMKV } = require('react-native-mmkv');
    store = createMMKV({ id: 'value-guess' });
  } catch (_) { store = null; }
  return store;
};
const readJSON = (key, fallback) => {
  try { const s = getStore()?.getString(key); return s ? JSON.parse(s) : fallback; } catch (_) { return fallback; }
};
const writeJSON = (key, value) => { try { getStore()?.set(key, JSON.stringify(value)); } catch (_) { /* phone storage full */ } };

const ACCENT = '#6C4CF1';
const COLORS = { ok: '#1F9D62', close: '#F2A93B', no: '#D9443A' };
const ARROW = { up: ' ↑', down: ' ↓', '': '' };

const ValueGuess = ({ visible, onClose }) => {
  useModalTransition(visible);
  const { t } = useTranslation();
  const { appdatabase: db, user, theme } = useGlobalState();
  const { localState } = useLocalState();
  const isDark = theme === 'dark';
  const c = getThemeColors(isDark);
  const uid = user?.id;
  const isPro = !!localState?.isPro;

  // GameHub keeps this component mounted while closed, so nothing heavy may
  // run until the first open (2026-11-28: opening the Game Hub froze while the
  // 1.3 MB pet catalogue was parsed here). The parse starts after the slide-in
  // animation; the sheet shows its loading line until then.
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (!visible || active) return undefined;
    // InteractionManager is gone in RN 0.87: a short timer lets the slide start first.
    const timer = setTimeout(() => setActive(true), 250);
    return () => clearTimeout(timer);
  }, [visible, active]);

  const records = useMemo(() => {
    if (!active) return [];
    return petRecords(localState?.data);
  }, [localState?.data, active]);
  const pool = useMemo(() => buildPool(records), [records]);
  const choices = useMemo(() => buildChoices(records), [records]);
  const byName = useMemo(() => new Map(choices.map((p) => [p.name, p])), [choices]);

  const [day, setDay] = useState(() => dayNumber(getServerTimeQuick().getTime()));
  const answer = useMemo(() => pickMystery(pool, day), [pool, day]);
  const puzzle = puzzleNumber(day);

  const [game, setGame] = useState({ day, guesses: [], adExtra: false, done: false, won: false, xpDoubled: false, visits: 0 });
  const [streak, setStreak] = useState(() => readJSON('streak', null));
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const [chest, setChest] = useState(false);
  const shownInterstitial = useRef(false);

  // Open: load today's game (or start it) and count the visit.
  useEffect(() => {
    if (!visible) return;
    const today = dayNumber(getServerTimeQuick().getTime());
    setDay(today);
    const saved = readJSON('game', null);
    const g = saved && saved.day === today ? saved : { day: today, guesses: [], adExtra: false, done: false, won: false, xpDoubled: false, visits: 0 };
    const next = { ...g, visits: (g.visits || 0) + 1 };
    setGame(next);
    writeJSON('game', next);
    setStreak(readJSON('streak', null));
    setQuery('');
    setNote(null);
    setChest(false);
    trackGrowthEvent('value_guess_open', { done: next.done ? 1 : 0, signed_in: uid ? 1 : 0 });
    // Coming back to a finished puzzle later today: one interstitial on the result card.
    if (next.done && next.visits > 1 && !isPro && !shownInterstitial.current) {
      shownInterstitial.current = true;
      setTimeout(() => {
        try { InterstitialAdManager.showAd(() => {}, undefined, 'value_guess_result'); } catch (_) { /* no ad */ }
      }, 600);
    }
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  const allowed = triesAllowed({ isPro, adExtra: game.adExtra });
  const rows = useMemo(() => (answer ? game.guesses.map((n) => byName.get(n)).filter(Boolean).map((p) => ({ pet: p, cmp: compareGuess(p, answer) })) : []), [game.guesses, answer, byName]);
  const triesLeft = Math.max(0, allowed - rows.length);
  const shownStreak = currentStreak(streak, day);
  const status = streakStatus(streak, day);

  const save = (g) => { setGame(g); writeJSON('game', g); };

  const finish = useCallback((g, won) => {
    const tries = g.guesses.length;
    const nextStreak = finishStreak(readJSON('streak', null), g.day, won);
    writeJSON('streak', nextStreak);
    setStreak(nextStreak);
    let xp = xpFor(won, tries);
    if (won && hitsChest(nextStreak.streak)) { xp += CHEST_XP; setChest(true); }
    if (db && uid) addXP(db, uid, xp).catch(() => {});
    trackGrowthEvent('value_guess_finish', { won: won ? 1 : 0, tries, streak: nextStreak.streak || 0 });
  }, [db, uid]);

  const guess = (pet) => {
    if (!answer || game.done || !pet || game.guesses.includes(pet.name) || triesLeft <= 0) return;
    const guesses = [...game.guesses, pet.name];
    const won = pet.name === answer.name;
    const done = won || guesses.length >= allowed;
    const g = { ...game, guesses, done, won };
    save(g);
    setQuery('');
    trackGrowthEvent('value_guess_guess', { n: guesses.length });
    if (done) finish(g, won);
  };

  const watch = async (kind) => {
    if (busy) return;
    setBusy(true); setNote(null);
    trackGrowthEvent('value_guess_ad', { kind });
    const outcome = await watchGameAd();
    setBusy(false);
    setNote(adNoteKey(outcome));
    if (outcome !== 'earned') return;
    if (kind === 'tries') save({ ...game, adExtra: true, done: false });
    if (kind === 'double' && db && uid) {
      addXP(db, uid, xpFor(game.won, game.guesses.length)).catch(() => {});
      save({ ...game, xpDoubled: true });
    }
    if (kind === 'streak') {
      const s = saveStreak(readJSON('streak', null), day);
      writeJSON('streak', s); setStreak(s);
    }
  };

  const share = async () => {
    trackGrowthEvent('value_guess_share', { won: game.won ? 1 : 0 });
    const link = Platform.OS === 'ios' ? config.IOsShareLink : config.andriodShareLink;
    const text = shareText({ puzzle, won: game.won, tries: game.guesses.length, allowed, streak: currentStreak(streak, day), rows: rows.map((r) => emojiRow(r.cmp)) });
    try { await Share.share({ message: `${text}\n${link || ''}`.trim() }); } catch (_) { /* dismissed */ }
  };

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    return choices.filter((p) => isMatch(p.name, q) && !game.guesses.includes(p.name)).slice(0, 8);
  }, [query, choices, game.guesses]);

  const cell = (cmp, text, key) => (
    <View key={key} style={[styles.cell, { backgroundColor: COLORS[cmp.state] }]}>
      <Text style={styles.cellText} numberOfLines={2}>{text}{ARROW[cmp.arrow]}</Text>
    </View>
  );

  const outOfTries = !game.done && triesLeft === 0;
  const canBuyTries = !game.adExtra && !isPro && rows.length >= allowed - 1 && !game.done;

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={[styles.overlay, { backgroundColor: isDark ? 'rgba(0,0,0,0.9)' : 'rgba(0,0,0,0.6)' }]}>
        <SwipeableBottomDrawer onClose={onClose} isDarkMode={isDark} style={[styles.sheet, { backgroundColor: isDark ? c.bgAlt : '#FFFFFF' }]}>
          <View style={styles.header}>
            <View style={styles.flex1}>
              <Text style={[styles.title, { color: c.text }]}>{t('value_guess.title')}</Text>
              <Text style={[styles.sub, styles.subLeft, { color: c.textSecondary }]}>{t('value_guess.puzzle_n', { n: puzzle })}</Text>
            </View>
            <View style={styles.streakPill}>
              <Text style={styles.streakText}>🔥 {shownStreak}</Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.close} accessibilityLabel={t('value_guess.close')}>
              <Icon name="close" size={22} color={c.textSecondary} />
            </TouchableOpacity>
          </View>

          <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            {!answer ? (
              <View style={styles.center}><ActivityIndicator color={ACCENT} /><Text style={[styles.sub, { color: c.textSecondary }]}>{t('value_guess.loading')}</Text></View>
            ) : (
              <>
                {status === 'missed' && !game.done && (
                  <View style={[styles.banner, { backgroundColor: isDark ? '#3A2A12' : '#FFF4DE' }]}>
                    <Text style={[styles.bannerText, { color: c.text }]}>{t('value_guess.streak_missed', { n: streak?.streak || 0 })}</Text>
                    <TouchableOpacity style={styles.adBtn} onPress={() => watch('streak')} disabled={busy}>
                      <Text style={styles.adBtnText}>{t('value_guess.save_streak')} ▶</Text>
                    </TouchableOpacity>
                  </View>
                )}

                {rows.length === 0 && !game.done && (
                  <Text style={[styles.intro, { color: c.textSecondary }]}>{t('value_guess.intro', { n: allowed })}</Text>
                )}

                {rows.length > 0 && (
                  <View style={styles.gridHead}>
                    <Text style={[styles.headCell, styles.nameCol, { color: c.textSecondary }]}>{t('value_guess.col_pet')}</Text>
                    <Text style={[styles.headCell, { color: c.textSecondary }]}>{t('value_guess.col_rarity')}</Text>
                    <Text style={[styles.headCell, { color: c.textSecondary }]}>{t('value_guess.col_group')}</Text>
                    <Text style={[styles.headCell, { color: c.textSecondary }]}>{t('value_guess.col_value')}</Text>
                    <Text style={[styles.headCell, { color: c.textSecondary }]}>{t('value_guess.col_neon')}</Text>
                  </View>
                )}
                {rows.map(({ pet, cmp }) => (
                  <View key={pet.name} style={styles.gridRow}>
                    <View style={[styles.nameCell, styles.nameCol, { borderColor: c.border }]}>
                      <Image source={{ uri: resolveItemImage(pet, localState?.imgurl) }} style={styles.thumb} resizeMethod="resize" />
                      <Text style={[styles.nameText, { color: c.text }]} numberOfLines={2}>{pet.name}</Text>
                    </View>
                    {cell(cmp.rarity, pet.rarity, 'r')}
                    {cell(cmp.group, groupOf(pet) || '—', 'g')}
                    {cell(cmp.value, shortValue(pet.rvalue), 'v')}
                    {cell(cmp.neon, shortValue(pet.nvalue), 'n')}
                  </View>
                ))}

                {!game.done && triesLeft > 0 && (
                  <View style={styles.pickWrap}>
                    <Text style={[styles.left, { color: c.textSecondary }]}>{t('value_guess.tries_left', { n: triesLeft })}</Text>
                    <TextInput
                      value={query}
                      onChangeText={setQuery}
                      placeholder={t('value_guess.search')}
                      placeholderTextColor={c.placeholder}
                      style={[styles.input, { color: c.text, backgroundColor: c.inputBg, borderColor: c.inputBorder }]}
                      autoCorrect={false}
                      autoCapitalize="none"
                    />
                    {matches.map((p) => (
                      <TouchableOpacity key={p.name} style={[styles.match, { borderColor: c.border }]} onPress={() => guess(p)} activeOpacity={0.8}>
                        <Image source={{ uri: resolveItemImage(p, localState?.imgurl) }} style={styles.thumb} resizeMethod="resize" />
                        <Text style={[styles.matchText, { color: c.text }]} numberOfLines={1}>{p.name}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                )}

                {canBuyTries && (
                  <TouchableOpacity style={[styles.adBtn, styles.wide]} onPress={() => watch('tries')} disabled={busy}>
                    <Text style={styles.adBtnText}>{t('value_guess.more_tries')} ▶</Text>
                  </TouchableOpacity>
                )}
                {outOfTries && canBuyTries && <Text style={[styles.sub, { color: c.textSecondary }]}>{t('value_guess.out_of_tries')}</Text>}

                {game.done && (
                  <View style={[styles.result, { backgroundColor: isDark ? '#241D44' : '#F1ECFF' }]}>
                    <Text style={[styles.resultTitle, { color: c.text }]}>
                      {game.won ? t('value_guess.won', { n: game.guesses.length }) : t('value_guess.lost', { pet: answer.name })}
                    </Text>
                    {game.won && (
                      <View style={styles.answerRow}>
                        <Image source={{ uri: resolveItemImage(answer, localState?.imgurl) }} style={styles.answerImg} resizeMethod="resize" />
                        <Text style={[styles.answerName, { color: c.text }]}>{answer.name}</Text>
                      </View>
                    )}
                    <Text style={styles.emoji}>{rows.map((r) => emojiRow(r.cmp)).join('\n')}</Text>
                    {chest && <Text style={[styles.chest, { color: c.text }]}>{t('value_guess.chest', { xp: CHEST_XP })}</Text>}
                    <Text style={[styles.sub, { color: c.textSecondary }]}>
                      {uid ? t('value_guess.xp_earned', { xp: xpFor(game.won, game.guesses.length) * (game.xpDoubled ? 2 : 1) }) : t('value_guess.sign_in_xp')}
                    </Text>
                    {uid && !game.xpDoubled && !isPro && (
                      <TouchableOpacity style={[styles.adBtn, styles.wide]} onPress={() => watch('double')} disabled={busy}>
                        <Text style={styles.adBtnText}>{t('value_guess.double_xp')} ▶</Text>
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity style={[styles.shareBtn, styles.wide]} onPress={share}>
                      <Icon name="share-social" size={16} color="#fff" />
                      <Text style={styles.shareText}>{t('value_guess.share')}</Text>
                    </TouchableOpacity>
                    <Text style={[styles.sub, { color: c.textSecondary }]}>{t('value_guess.come_back')}</Text>
                  </View>
                )}
                {busy && <ActivityIndicator color={ACCENT} style={styles.busy} />}
                {note && <Text style={[styles.sub, { color: c.textSecondary }]}>{t(note)}</Text>}
                <Text style={[styles.legend, { color: c.textSecondary }]}>{t('value_guess.legend')}</Text>
              </>
            )}
          </ScrollView>
        </SwipeableBottomDrawer>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  overlay: { flex: 1, justifyContent: 'flex-end' },
  sheet: { width: '100%', padding: 16, maxHeight: '90%', borderTopLeftRadius: 22, borderTopRightRadius: 22 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  title: { fontSize: 20, fontWeight: '800' },
  sub: { fontSize: 12.5, textAlign: 'center', marginTop: 6 },
  subLeft: { textAlign: 'left', marginTop: 2 },
  close: { padding: 6 },
  streakPill: { backgroundColor: '#FFF1D6', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  streakText: { color: '#B45309', fontWeight: '800', fontSize: 13 },
  center: { alignItems: 'center', paddingVertical: 30, gap: 8 },
  intro: { fontSize: 14, lineHeight: 20, marginBottom: 10 },
  banner: { borderRadius: 14, padding: 10, gap: 8, marginBottom: 10 },
  bannerText: { fontSize: 13, fontWeight: '600' },
  gridHead: { flexDirection: 'row', gap: 4, marginBottom: 4 },
  headCell: { flex: 1, fontSize: 10, fontWeight: '800', textTransform: 'uppercase', textAlign: 'center' },
  nameCol: { flex: 1.7 },
  gridRow: { flexDirection: 'row', gap: 4, marginBottom: 4 },
  nameCell: { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderRadius: 8, padding: 3 },
  nameText: { flex: 1, fontSize: 11, fontWeight: '700' },
  thumb: { width: 26, height: 26 },
  cell: { flex: 1, borderRadius: 8, minHeight: 34, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 2 },
  cellText: { color: '#fff', fontSize: 10.5, fontWeight: '800', textAlign: 'center', textTransform: 'capitalize' },
  pickWrap: { marginTop: 8, gap: 6 },
  left: { fontSize: 12.5, fontWeight: '700' },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
  match: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 10, padding: 6 },
  matchText: { flex: 1, fontSize: 14, fontWeight: '600' },
  wide: { alignSelf: 'stretch' },
  adBtn: { backgroundColor: '#F2A93B', borderRadius: 12, paddingVertical: 10, paddingHorizontal: 14, alignItems: 'center', marginTop: 8 },
  adBtnText: { color: '#1D1838', fontWeight: '800', fontSize: 14 },
  result: { borderRadius: 16, padding: 14, marginTop: 10, alignItems: 'center', gap: 6 },
  resultTitle: { fontSize: 17, fontWeight: '800', textAlign: 'center' },
  answerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  answerImg: { width: 44, height: 44 },
  answerName: { fontSize: 16, fontWeight: '800' },
  emoji: { fontSize: 16, letterSpacing: 2, lineHeight: 22, textAlign: 'center' },
  chest: { fontSize: 14, fontWeight: '800' },
  shareBtn: { backgroundColor: ACCENT, borderRadius: 12, paddingVertical: 10, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  shareText: { color: '#fff', fontWeight: '800', fontSize: 14 },
  busy: { marginTop: 8 },
  legend: { fontSize: 11, textAlign: 'center', marginTop: 12, marginBottom: 8, lineHeight: 16 },
});

export default ValueGuess;
