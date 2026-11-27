/**
 * NeonGoalScreen — one Neon or Mega goal: the pets by age (one tap each),
 * make-or-trade value check, find missing pets (Trade Match), pet pen
 * reminder, and "I made it!" (adds it to My Stuff).
 */
import React, { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { View, Text, TouchableOpacity, ScrollView, Image, Modal, Alert, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useGlobalState } from '../GlobelStats';
import { useLocalState } from '../LocalGlobelStats';
import { getThemeColors } from '../Helper/themeColors';
import { formatValue } from '../Helper/valueSources';
import { trackGrowthEvent } from '../Helper/growthAnalytics';
import SignInDrawer from '../Firebase/SigninDrawer';
import BannerAdComponent from '../Ads/bannerAds';
import InterstitialAdManager from '../Ads/IntAd';
import { ProgressRing } from '../PetTracker/trackerShared';
import { getGoal, saveGoal, deleteGoal, subscribe } from './plannerStorage';
import {
  KIND, STAGES, LAST_STAGE, progressPct, missingPets, goalReady, neonSlotReady,
  makeOrTrade, setSlotStage, setPetStage, makeNeonInSlot, goalAging, nextAgeHours,
} from './plannerMath';
import {
  goalValues, addMissingToWishlist, addMadeToMyStuff, scheduleReminder, cancelReminder,
} from './plannerData';
import { styles as base, NEON_GREEN, MEGA_PURPLE, stepText } from './NeonPlannerScreen';

const stageName = (t, kind, i) => t(`tracker.stage_${STAGES[kind][i]}`);

/** 5 → "5 h", 50 → "2 days" (rounded, kid-readable). */
const timeText = (t, hours) => {
  if (hours < 1) return t('neon_planner.time_hours', { n: 1 });
  if (hours < 48) return t('neon_planner.time_hours', { n: Math.round(hours) });
  return t('neon_planner.time_days', { n: Math.round(hours / 24) });
};

/** Bottom sheet: "How old is it?" — "Don't have it yet" + the 6 ages. */
const StageSheet = ({ target, onPick, onClose, c, t }) => {
  if (!target) return null;
  const stages = STAGES[target.ages];
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <TouchableOpacity style={[base.sheetBackdrop, { backgroundColor: c.overlay }]} activeOpacity={1} onPress={onClose}>
        <TouchableOpacity activeOpacity={1} style={[s.stageSheet, { backgroundColor: c.bg }]}>
          <Text style={[base.sheetTitle, s.sheetTitleFix, { color: c.text }]}>{target.title}</Text>
          <TouchableOpacity onPress={() => onPick(null)} style={[s.stageRow, { borderColor: c.border, backgroundColor: !target.have ? c.bgAlt : 'transparent' }]}>
            <Ionicons name="help-circle-outline" size={20} color={c.textMuted} />
            <Text style={[s.stageText, { color: c.text }]}>{t('neon_planner.dont_have')}</Text>
            {!target.have && <Ionicons name="checkmark" size={18} color={NEON_GREEN} />}
          </TouchableOpacity>
          {stages.map((key, i) => {
            const on = target.have && target.stage === i;
            return (
              <TouchableOpacity key={key} onPress={() => onPick(i)} style={[s.stageRow, { borderColor: c.border, backgroundColor: on ? c.bgAlt : 'transparent' }]}>
                <View style={[s.stageDot, { backgroundColor: i === LAST_STAGE ? NEON_GREEN : c.border }]}>
                  <Text style={s.stageDotText}>{i + 1}</Text>
                </View>
                <Text style={[s.stageText, { color: c.text }]}>{t(`tracker.stage_${key}`)}</Text>
                {on && <Ionicons name="checkmark" size={18} color={NEON_GREEN} />}
              </TouchableOpacity>
            );
          })}
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
  );
};

/** One pet (or Neon) tile. */
const Slot = ({ have, stage, ages, imageUrl, c, t, onPress, small, color }) => {
  const done = have && stage === LAST_STAGE;
  return (
    <TouchableOpacity onPress={onPress} activeOpacity={0.8}
      style={[small ? s.slotSmall : s.slot, { backgroundColor: c.bgAlt, borderColor: done ? color : have ? c.border : c.borderAccent, borderStyle: have ? 'solid' : 'dashed' }]}>
      {imageUrl ? <Image source={{ uri: imageUrl }} style={[small ? s.slotImgSmall : s.slotImg, !have && s.ghost]} resizeMode="contain" /> : null}
      <Text style={[s.slotLabel, { color: have ? (done ? color : c.text) : c.textMuted }]} numberOfLines={1}>
        {have ? stageName(t, ages, stage) : t('neon_planner.need')}
      </Text>
      {done && <View style={[s.doneBadge, { backgroundColor: color }]}><Ionicons name="checkmark" size={10} color="#fff" /></View>}
    </TouchableOpacity>
  );
};

const NeonGoalScreen = () => {
  const navigation = useNavigation();
  const { id } = useRoute().params || {};
  const { t } = useTranslation();
  const { theme, user, firestoreDB } = useGlobalState();
  const { localState, updateLocalState } = useLocalState();
  const c = getThemeColors(theme === 'dark');
  const raw = useSyncExternalStore(subscribe, useCallback(() => JSON.stringify(getGoal(id)), [id]));
  const goal = useMemo(() => JSON.parse(raw), [raw]);
  const [sheet, setSheet] = useState(null); // { title, ages, have, stage, i, j? }
  const [busy, setBusy] = useState(false);
  const [signin, setSignin] = useState('');

  const vals = useMemo(() => (goal ? goalValues(localState, goal) : { r: 0, n: 0, m: 0 }), [goal?.name, goal?.isFly, goal?.isRide, localState?.data, localState?.ggData, localState?.valueSource]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!goal) {
    return (
      <SafeAreaView style={[base.flex1, { backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center' }]}>
        <TouchableOpacity onPress={() => navigation.goBack()}><Text style={{ color: c.text }}>{t('neon_planner.back')}</Text></TouchableOpacity>
      </SafeAreaView>
    );
  }

  const isMega = goal.kind === KIND.MEGA;
  const color = isMega ? MEGA_PURPLE : NEON_GREEN;
  const pct = goal.doneAt ? 100 : progressPct(goal);
  const missing = missingPets(goal);
  const verdict = makeOrTrade(goal.kind, vals);
  const aging = goalAging(goal, vals.rarity);
  const nextHours = nextAgeHours(goal, vals.rarity);
  const fmt = (v) => formatValue(v);

  const pick = (stage) => {
    const tgt = sheet;
    setSheet(null);
    if (!tgt) return;
    const next = tgt.j == null ? setSlotStage(goal, tgt.i, stage) : setPetStage(goal, tgt.i, tgt.j, stage);
    saveGoal(next);
    trackGrowthEvent('planner_stage_set', { kind: goal.kind, stage: stage == null ? 'none' : String(stage) });
  };

  const findMissing = async () => {
    if (!user?.id) { setSignin(t('neon_planner.sign_in_find')); return; }
    setBusy(true);
    try {
      await addMissingToWishlist({ firestoreDB, uid: user.id, goal, localState, updateLocalState });
      trackGrowthEvent('planner_find_pets', { kind: goal.kind, missing });
      navigation.navigate('TradeMatch');
    } catch (e) {
      Alert.alert(t('neon_planner.error_title'), t('neon_planner.error_save'));
    } finally { setBusy(false); }
  };

  const setReminder = async (hours) => {
    if (!(hours > 0)) return;
    const r = await scheduleReminder({
      goal, hours,
      title: t('neon_planner.reminder_title'),
      body: t('neon_planner.reminder_body', { pet: goal.name }),
    });
    if (!r) { Alert.alert(t('neon_planner.reminder_off_title'), t('neon_planner.reminder_off_msg')); return; }
    saveGoal({ ...goal, reminderId: r.id, reminderAt: r.at });
    trackGrowthEvent('planner_reminder_set', { hours: Math.round(hours) });
  };
  const clearReminder = async () => {
    await cancelReminder(goal.reminderId);
    saveGoal({ ...goal, reminderId: null, reminderAt: null });
  };
  const reminderLive = goal.reminderAt && goal.reminderAt > Date.now();

  const finish = () => {
    const what = isMega ? t('neon_planner.mega') : t('neon_planner.neon');
    const done = async (toStuff) => {
      setBusy(true);
      try {
        if (toStuff && user?.id) await addMadeToMyStuff({ firestoreDB, uid: user.id, goal, localState, updateLocalState });
        if (goal.reminderId) await cancelReminder(goal.reminderId);
        saveGoal({ ...goal, doneAt: Date.now(), reminderId: null, reminderAt: null });
        trackGrowthEvent('planner_made', { kind: goal.kind, to_stuff: toStuff ? 1 : 0 });
        // Natural break: the goal is finished (2026-11-27). Pro / cooldown
        // rules live in the manager; the screen never waits on the ad.
        InterstitialAdManager.showAd(() => {}, undefined, 'planner_made');
      } catch (e) {
        Alert.alert(t('neon_planner.error_title'), t('neon_planner.error_save'));
      } finally { setBusy(false); }
    };
    if (!user?.id) { done(false); return; }
    Alert.alert(
      t('neon_planner.made_title', { what }),
      t(isMega ? 'neon_planner.made_msg_mega' : 'neon_planner.made_msg_neon', { pet: goal.name }),
      [
        { text: t('neon_planner.cancel'), style: 'cancel' },
        { text: t('neon_planner.just_mark'), onPress: () => done(false) },
        { text: t('neon_planner.add_to_stuff'), onPress: () => done(true) },
      ],
    );
  };

  const remove = () => Alert.alert(t('neon_planner.delete_title'), t('neon_planner.delete_msg'), [
    { text: t('neon_planner.cancel'), style: 'cancel' },
    { text: t('neon_planner.delete'), style: 'destructive', onPress: async () => { await cancelReminder(goal.reminderId); deleteGoal(goal.id); navigation.goBack(); } },
  ]);

  return (
    <SafeAreaView style={[base.flex1, { backgroundColor: c.bg }]} edges={['top']}>
      <View style={base.header}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={[base.closeBtn, { backgroundColor: c.closeBg }]}>
          <Ionicons name="arrow-back" size={20} color={c.text} />
        </TouchableOpacity>
        <Text style={[base.title, base.flex1, { color: c.text }]} numberOfLines={1}>
          {isMega ? t('neon_planner.mega_of', { pet: goal.name }) : t('neon_planner.neon_of', { pet: goal.name })}
        </Text>
        <TouchableOpacity onPress={remove} style={[base.closeBtn, { backgroundColor: c.closeBg }]}>
          <Ionicons name="trash-outline" size={18} color={c.textSecondary} />
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={s.pad}>
        {/* Hero: ring + next step */}
        <View style={[s.hero, { backgroundColor: color + '18', borderColor: color + '55' }]}>
          <ProgressRing size={84} stroke={8} pct={pct} color={color} trackColor={c.border}>
            {goal.imageUrl ? <Image source={{ uri: goal.imageUrl }} style={s.heroImg} resizeMode="contain" /> : null}
          </ProgressRing>
          <View style={base.flex1}>
            <Text style={[s.heroPct, { color }]}>{pct}%</Text>
            <Text style={[s.heroStep, { color: c.text }]}>{stepText(t, goal)}</Text>
            <Text style={[s.heroSub, { color: c.textSecondary }]}>
              {[isMega ? t('neon_planner.mega_recipe') : t('neon_planner.neon_recipe'), goal.isFly && t('neon_planner.fly'), goal.isRide && t('neon_planner.ride')].filter(Boolean).join(' · ')}
            </Text>
          </View>
        </View>

        {goalReady(goal) && !goal.doneAt && (
          <TouchableOpacity disabled={busy} onPress={finish} style={[base.primaryBtn, { backgroundColor: color }]} activeOpacity={0.88}>
            <Ionicons name="sparkles" size={18} color="#fff" />
            <Text style={base.primaryBtnText}>{isMega ? t('neon_planner.i_made_mega') : t('neon_planner.i_made_neon')}</Text>
          </TouchableOpacity>
        )}

        {/* Pets */}
        <Text style={[base.label, { color: c.textSecondary }]}>{isMega ? t('neon_planner.your_neons') : t('neon_planner.your_pets')}</Text>
        <Text style={[s.hint, { color: c.textMuted }]}>{t('neon_planner.tap_hint')}</Text>
        {!isMega ? (
          <View style={s.slotRow}>
            {goal.slots.map((sl, i) => (
              <Slot key={i} {...sl} ages="regular" imageUrl={goal.imageUrl} c={c} t={t} color={color}
                onPress={() => setSheet({ i, ages: 'regular', have: sl.have, stage: sl.stage, title: t('neon_planner.how_old', { n: i + 1 }) })} />
            ))}
          </View>
        ) : goal.slots.map((sl, i) => (
          <View key={i} style={[s.megaRow, { backgroundColor: c.bgAlt, borderColor: c.border }]}>
            <View style={base.rowCenter}>
              <Text style={[s.megaTitle, { color: c.text }]}>{t('neon_planner.neon_n', { n: i + 1 })}</Text>
              {sl.have ? (
                <TouchableOpacity onPress={() => setSheet({ i, ages: 'neon', have: true, stage: sl.stage, title: t('neon_planner.how_old_neon', { n: i + 1 }) })}
                  style={[s.neonChip, { backgroundColor: sl.stage === LAST_STAGE ? MEGA_PURPLE : NEON_GREEN }]}>
                  <Text style={s.neonChipText}>{stageName(t, 'neon', sl.stage)}</Text>
                  <Ionicons name="chevron-down" size={12} color="#fff" />
                </TouchableOpacity>
              ) : (
                <TouchableOpacity onPress={() => setSheet({ i, ages: 'neon', have: false, stage: 0, title: t('neon_planner.how_old_neon', { n: i + 1 }) })}>
                  <Text style={[s.link, { color: NEON_GREEN }]}>{t('neon_planner.have_this_neon')}</Text>
                </TouchableOpacity>
              )}
            </View>
            {!sl.have && (
              <>
                <View style={s.slotRow}>
                  {(sl.pets || []).map((p, j) => (
                    <Slot key={j} small {...p} ages="regular" imageUrl={goal.imageUrl} c={c} t={t} color={NEON_GREEN}
                      onPress={() => setSheet({ i, j, ages: 'regular', have: p.have, stage: p.stage, title: t('neon_planner.how_old', { n: j + 1 }) })} />
                  ))}
                </View>
                {neonSlotReady(sl) && (
                  <TouchableOpacity onPress={() => { saveGoal(makeNeonInSlot(goal, i)); trackGrowthEvent('planner_neon_in_mega', {}); }}
                    style={[s.smallBtn, { backgroundColor: NEON_GREEN }]}>
                    <Text style={s.smallBtnText}>{t('neon_planner.made_this_neon')}</Text>
                  </TouchableOpacity>
                )}
              </>
            )}
          </View>
        ))}

        {/* How long? — official Needs chart, potions or pet pen time */}
        {aging && aging.needs > 0 && !goal.doneAt && (
          <View style={[s.box, { backgroundColor: c.bgAlt, borderColor: c.border }]}>
            <View style={base.rowCenter}>
              <Ionicons name="time-outline" size={20} color={color} />
              <Text style={[s.boxTitle, { color: c.text }]}>{t('neon_planner.time_title')}</Text>
            </View>
            <Text style={[s.big, { color: c.text }]}>{t('neon_planner.time_potions', { count: aging.potions })}</Text>
            <Text style={[s.hint, { color: c.textSecondary }]}>
              {t('neon_planner.time_pen', { time: timeText(t, aging.penHoursOffline), fast: timeText(t, aging.penHoursOnline) })}
            </Text>
          </View>
        )}

        {/* Worth making? — one answer, numbers small */}
        {verdict && !goal.doneAt && (
          <View style={[s.box, { backgroundColor: (verdict.delta >= 0 ? NEON_GREEN : '#EF4444') + '14', borderColor: (verdict.delta >= 0 ? NEON_GREEN : '#EF4444') + '55' }]}>
            <View style={base.rowCenter}>
              <Ionicons name={verdict.delta >= 0 ? 'thumbs-up' : 'swap-horizontal'} size={20} color={verdict.delta >= 0 ? NEON_GREEN : '#EF4444'} />
              <Text style={[s.boxTitle, { color: c.text }]}>{t('neon_planner.worth_it')}</Text>
            </View>
            <Text style={[s.big, { color: c.text }]}>
              {verdict.delta >= 0 ? t('neon_planner.verdict_gain', { pct: verdict.pct }) : t('neon_planner.verdict_loss', { pct: Math.abs(verdict.pct) })}
            </Text>
            <Text style={[s.hint, { color: c.textSecondary }]}>
              {t('neon_planner.value_line', { input: fmt(verdict.input), output: fmt(verdict.output), what: isMega ? t('neon_planner.mega') : t('neon_planner.neon') })}
            </Text>
          </View>
        )}

        {/* Find missing pets */}
        {missing > 0 && !goal.doneAt && (
          <TouchableOpacity disabled={busy} onPress={findMissing} style={[s.action, { backgroundColor: '#7C3AED' }]} activeOpacity={0.88}>
            <Image source={require('../../assets/home-cards/match.png')} style={s.actionImg} />
            <View style={base.flex1}>
              <Text style={s.actionTitle}>{t('neon_planner.find_title', { count: missing })}</Text>
              <Text style={s.actionSub}>{t('neon_planner.find_sub')}</Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color="#fff" />
          </TouchableOpacity>
        )}

        {/* Pet pen reminder: one button, timed to the next age */}
        {!goal.doneAt && (reminderLive ? (
          <View style={[s.action, { backgroundColor: c.bgAlt, borderWidth: 1, borderColor: c.border }]}>
            <Ionicons name="alarm" size={24} color={NEON_GREEN} />
            <Text style={[s.reminderText, { color: c.text }]}>
              {t('neon_planner.reminder_at', { time: new Date(goal.reminderAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) })}
            </Text>
            <TouchableOpacity onPress={clearReminder}><Text style={[s.link, { color: '#EF4444' }]}>{t('neon_planner.cancel')}</Text></TouchableOpacity>
          </View>
        ) : nextHours ? (
          <TouchableOpacity onPress={() => setReminder(nextHours)} style={[s.action, { backgroundColor: c.bgAlt, borderWidth: 1, borderColor: c.border }]} activeOpacity={0.85}>
            <Ionicons name="alarm-outline" size={24} color={NEON_GREEN} />
            <View style={base.flex1}>
              <Text style={[s.reminderText, { color: c.text }]}>{t('neon_planner.remind_btn', { time: timeText(t, nextHours) })}</Text>
              <Text style={[s.hint, { color: c.textSecondary }]}>{t('neon_planner.remind_sub')}</Text>
            </View>
          </TouchableOpacity>
        ) : null)}

        {/* One small tip */}
        {!goal.doneAt && (
          <View style={[s.tip, { backgroundColor: c.bgAlt }]}>
            <Ionicons name="bulb-outline" size={16} color="#F59E0B" />
            <Text style={[s.tipText, { color: c.textSecondary }]}>{t('neon_planner.tip_friendship')}</Text>
          </View>
        )}
      </ScrollView>

      {!localState.isPro && <BannerAdComponent collapsible />}
      <StageSheet target={sheet} onPick={pick} onClose={() => setSheet(null)} c={c} t={t} />
      <SignInDrawer visible={!!signin} onClose={() => setSignin('')} selectedTheme={{ colors: { text: c.text, background: c.bg } }} screen="NeonPlanner" message={signin} />
    </SafeAreaView>
  );
};

const s = StyleSheet.create({
  pad: { padding: 16, gap: 10, paddingBottom: 48 },
  hero: { flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: 18, borderWidth: 1, padding: 14 },
  heroImg: { width: 54, height: 54 },
  heroPct: { fontSize: 26, fontWeight: '900' },
  heroStep: { fontSize: 14, fontWeight: '700', marginTop: 2 },
  heroSub: { fontSize: 11.5, marginTop: 3 },
  hint: { fontSize: 12, lineHeight: 17 },
  slotRow: { flexDirection: 'row', gap: 8 },
  slot: { flex: 1, borderRadius: 14, borderWidth: 1.5, alignItems: 'center', paddingVertical: 10, paddingHorizontal: 4 },
  slotSmall: { flex: 1, borderRadius: 12, borderWidth: 1.5, alignItems: 'center', paddingVertical: 6, paddingHorizontal: 2 },
  slotImg: { width: 48, height: 48 },
  slotImgSmall: { width: 34, height: 34 },
  ghost: { opacity: 0.25 },
  slotLabel: { fontSize: 10.5, fontWeight: '700', marginTop: 4 },
  doneBadge: { position: 'absolute', top: 4, right: 4, width: 16, height: 16, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  megaRow: { borderRadius: 14, borderWidth: 1, padding: 10, gap: 8 },
  megaTitle: { fontSize: 14, fontWeight: '800', flex: 1 },
  neonChip: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  neonChipText: { color: '#fff', fontSize: 12, fontWeight: '800' },
  link: { fontSize: 12.5, fontWeight: '700' },
  smallBtn: { borderRadius: 10, paddingVertical: 9, alignItems: 'center' },
  smallBtnText: { color: '#fff', fontSize: 13, fontWeight: '800' },
  box: { borderRadius: 14, borderWidth: 1, padding: 12, gap: 6 },
  boxTitle: { fontSize: 13, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.4 },
  big: { fontSize: 16, fontWeight: '800', lineHeight: 21 },
  reminderText: { fontSize: 14, fontWeight: '700', flexShrink: 1 },
  tip: { flexDirection: 'row', gap: 8, borderRadius: 12, padding: 10, alignItems: 'flex-start' },
  tipText: { flex: 1, fontSize: 12, lineHeight: 17 },
  action: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 16, padding: 14, marginTop: 4 },
  actionImg: { width: 40, height: 40 },
  actionTitle: { color: '#fff', fontSize: 15, fontWeight: '800' },
  actionSub: { color: 'rgba(255,255,255,0.85)', fontSize: 12, marginTop: 2 },
  sheetTitleFix: { flex: 0, marginBottom: 6 },
  stageSheet: { borderTopLeftRadius: 22, borderTopRightRadius: 22, padding: 16, gap: 6, paddingBottom: 30 },
  stageRow: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 12, borderWidth: 1, paddingVertical: 11, paddingHorizontal: 12 },
  stageDot: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  stageDotText: { color: '#fff', fontSize: 11, fontWeight: '800' },
  stageText: { flex: 1, fontSize: 14, fontWeight: '600' },
});

export default NeonGoalScreen;
