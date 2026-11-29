/**
 * NeonPlannerScreen — "Neon & Mega Planner": the list of goals + New goal.
 * Replaced the Pet Tracker (2026-11-27). Goals live on the phone
 * (plannerStorage); My Stuff is read to pre-fill a new goal.
 */
import React, { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, FlatList, Modal, TextInput, Image, ScrollView,
  KeyboardAvoidingView, Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { useNavigation } from '@react-navigation/native';
import { useGlobalState } from '../GlobelStats';
import { useLocalState } from '../LocalGlobelStats';
import { getThemeColors } from '../Helper/themeColors';
import BannerAdComponent from '../Ads/bannerAds';
import { trackGrowthEvent } from '../Helper/growthAnalytics';
import { getGoals, subscribe, createGoal } from './plannerStorage';
import { KIND, progressPct, nextStep } from './plannerMath';
import { catalogPets, imageUrlFor, ownedCounts } from './plannerData';
import { ProgressBar } from '../PetTracker/trackerShared';
import { isMatch } from '../Helper/searchHelper';

export const NEON_GREEN = '#22C55E';
export const MEGA_PURPLE = '#A855F7';
const kindColor = (kind) => (kind === KIND.MEGA ? MEGA_PURPLE : NEON_GREEN);

export const stepText = (t, goal) => {
  const s = nextStep(goal);
  switch (s.key) {
    case 'done': return t('neon_planner.step_done');
    case 'ready_neon': return t('neon_planner.step_ready_neon');
    case 'ready_mega': return t('neon_planner.step_ready_mega');
    case 'make_neon': return t('neon_planner.step_make_neon', { count: s.count });
    case 'get_pets': return t('neon_planner.step_get_pets', { count: s.count });
    default: return t('neon_planner.step_grow', { count: s.count });
  }
};

const GoalCard = ({ goal, c, t, onPress }) => {
  const pct = goal.doneAt ? 100 : progressPct(goal);
  const color = kindColor(goal.kind);
  return (
    <TouchableOpacity style={[styles.card, { backgroundColor: c.bgAlt, borderColor: c.border }]} onPress={onPress} activeOpacity={0.85}>
      <View style={[styles.petImgWrap, { backgroundColor: color + '1A' }]}>
        {goal.imageUrl ? <Image source={{ uri: goal.imageUrl }} style={styles.petImg} resizeMode="contain" /> : null}
      </View>
      <View style={styles.flex1}>
        <View style={styles.rowCenter}>
          <Text style={[styles.cardTitle, { color: c.text }]} numberOfLines={1}>{goal.name}</Text>
          <View style={[styles.kindChip, { backgroundColor: color }]}>
            <Text style={styles.kindChipText}>{goal.kind === KIND.MEGA ? t('neon_planner.mega') : t('neon_planner.neon')}</Text>
          </View>
        </View>
        <Text style={[styles.cardSub, { color: c.textSecondary }]} numberOfLines={1}>{stepText(t, goal)}</Text>
        <View style={styles.rowCenter}>
          <ProgressBar pct={pct} color={color} trackColor={c.border} height={6} style={styles.flex1} />
          <Text style={[styles.pct, { color: c.textSecondary }]}>{pct}%</Text>
        </View>
      </View>
      <Ionicons name="chevron-forward" size={18} color={c.textMuted} />
    </TouchableOpacity>
  );
};

const HowItWorks = ({ c, t }) => (
  <View style={[styles.howCard, { backgroundColor: c.bgAlt, borderColor: c.border }]}>
    {[
      ['albums-outline', t('neon_planner.how_1')],
      ['trending-up-outline', t('neon_planner.how_2')],
      ['search-outline', t('neon_planner.how_3')],
      ['alarm-outline', t('neon_planner.how_4')],
    ].map(([icon, text]) => (
      <View key={icon} style={styles.howRow}>
        <View style={[styles.howIcon, { backgroundColor: NEON_GREEN + '22' }]}>
          <Ionicons name={icon} size={16} color={NEON_GREEN} />
        </View>
        <Text style={[styles.howText, { color: c.text }]}>{text}</Text>
      </View>
    ))}
  </View>
);

const NewGoalModal = ({ visible, onClose, c, t, onCreate, pets, imgurl, ownedPets }) => {
  const [search, setSearch] = useState('');
  const [pet, setPet] = useState(null);
  const [kind, setKind] = useState(KIND.NEON);
  const [isFly, setFly] = useState(false);
  const [isRide, setRide] = useState(false);

  const list = useMemo(() => {
    const q = search.toLowerCase().trim();
    const base = q ? pets.filter((p) => isMatch(p.name, q)) : pets;
    return base.slice(0, 80);
  }, [pets, search]);
  const counts = pet ? ownedCounts(ownedPets, pet.name) : null;

  const reset = () => { setSearch(''); setPet(null); setKind(KIND.NEON); setFly(false); setRide(false); };
  const close = () => { reset(); onClose(); };
  const create = () => {
    if (!pet) return;
    onCreate({ pet, kind, isFly, isRide, counts });
    reset();
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={close}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[styles.sheetBackdrop, { backgroundColor: c.overlay }]}>
        <View style={[styles.sheet, { backgroundColor: c.bg }]}>
          <View style={styles.sheetHead}>
            <Text style={[styles.sheetTitle, { color: c.text }]}>{pet ? pet.name : t('neon_planner.pick_pet')}</Text>
            <TouchableOpacity onPress={pet ? () => setPet(null) : close} style={[styles.closeBtn, { backgroundColor: c.closeBg }]}>
              <Ionicons name={pet ? 'arrow-back' : 'close'} size={18} color={c.text} />
            </TouchableOpacity>
          </View>

          {!pet ? (
            <>
              <View style={[styles.searchWrap, { backgroundColor: c.inputBg, borderColor: c.inputBorder }]}>
                <Ionicons name="search" size={16} color={c.textMuted} />
                <TextInput
                  style={[styles.searchInput, { color: c.inputText }]}
                  placeholder={t('neon_planner.search')}
                  placeholderTextColor={c.placeholder}
                  value={search}
                  onChangeText={setSearch}
                  autoCorrect={false}
                />
              </View>
              <FlatList
                data={list}
                keyExtractor={(p) => String(p.id || p.name)}
                numColumns={3}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={styles.gridPad}
                renderItem={({ item }) => (
                  <TouchableOpacity style={[styles.pickTile, { backgroundColor: c.bgAlt }]} onPress={() => setPet(item)} activeOpacity={0.8}>
                    <Image source={{ uri: imageUrlFor(item, imgurl) }} style={styles.pickImg} resizeMode="contain" />
                    <Text style={[styles.pickName, { color: c.text }]} numberOfLines={1}>{item.name}</Text>
                  </TouchableOpacity>
                )}
              />
            </>
          ) : (
            <ScrollView contentContainerStyle={styles.setupPad}>
              <Image source={{ uri: imageUrlFor(pet, imgurl) }} style={styles.setupImg} resizeMode="contain" />
              <Text style={[styles.label, { color: c.textSecondary }]}>{t('neon_planner.what_to_make')}</Text>
              <View style={styles.choiceRow}>
                {[KIND.NEON, KIND.MEGA].map((k) => {
                  const on = kind === k;
                  const color = kindColor(k);
                  return (
                    <TouchableOpacity key={k} onPress={() => setKind(k)} activeOpacity={0.85}
                      style={[styles.choice, { borderColor: on ? color : c.border, backgroundColor: on ? color + '1F' : c.bgAlt }]}>
                      <Text style={[styles.choiceTitle, { color: on ? color : c.text }]}>{k === KIND.MEGA ? t('neon_planner.mega') : t('neon_planner.neon')}</Text>
                      <Text style={[styles.choiceSub, { color: c.textSecondary }]}>{k === KIND.MEGA ? t('neon_planner.mega_recipe') : t('neon_planner.neon_recipe')}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
              <Text style={[styles.label, { color: c.textSecondary }]}>{t('neon_planner.potions')}</Text>
              <View style={styles.choiceRow}>
                {[['fly', isFly, setFly, t('neon_planner.fly')], ['ride', isRide, setRide, t('neon_planner.ride')]].map(([k, on, set, label]) => (
                  <TouchableOpacity key={k} onPress={() => set(!on)} activeOpacity={0.85}
                    style={[styles.toggle, { borderColor: on ? '#3B82F6' : c.border, backgroundColor: on ? '#3B82F61F' : c.bgAlt }]}>
                    <Ionicons name={on ? 'checkbox' : 'square-outline'} size={18} color={on ? '#3B82F6' : c.textMuted} />
                    <Text style={[styles.toggleText, { color: c.text }]}>{label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              {counts && (counts.regularOwned > 0 || counts.neonOwned > 0) ? (
                <View style={[styles.note, { backgroundColor: NEON_GREEN + '18' }]}>
                  <Ionicons name="checkmark-circle" size={16} color={NEON_GREEN} />
                  <Text style={[styles.noteText, { color: c.text }]}>
                    {t('neon_planner.found_in_stuff', { regular: counts.regularOwned, neon: counts.neonOwned })}
                  </Text>
                </View>
              ) : null}
              <TouchableOpacity style={[styles.primaryBtn, { backgroundColor: kindColor(kind) }]} onPress={create} activeOpacity={0.88}>
                <Text style={styles.primaryBtnText}>{t('neon_planner.start_goal')}</Text>
              </TouchableOpacity>
            </ScrollView>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
};

const NeonPlannerScreen = () => {
  const navigation = useNavigation();
  const { t } = useTranslation();
  const { theme } = useGlobalState();
  const { localState } = useLocalState();
  const c = getThemeColors(theme === 'dark');
  const goals = useSyncExternalStore(subscribe, useCallback(() => JSON.stringify(getGoals()), []));
  const list = useMemo(() => JSON.parse(goals), [goals]);
  const pets = useMemo(() => catalogPets(localState), [localState?.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const [showNew, setShowNew] = useState(false);

  const onCreate = ({ pet, kind, isFly, isRide, counts }) => {
    const goal = createGoal({
      name: pet.name, type: pet.type, imageUrl: imageUrlFor(pet, localState.imgurl), kind, isFly, isRide,
      regularOwned: counts?.regularOwned || 0, neonOwned: kind === KIND.MEGA ? (counts?.neonOwned || 0) : 0,
    });
    trackGrowthEvent('planner_goal_create', { kind, from_stuff: (counts?.regularOwned || 0) + (counts?.neonOwned || 0) });
    setShowNew(false);
    navigation.navigate('NeonGoal', { id: goal.id });
  };

  return (
    <SafeAreaView style={[styles.flex1, { backgroundColor: c.bg }]} edges={['top']}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={[styles.closeBtn, { backgroundColor: c.closeBg }]}>
          <Ionicons name="arrow-back" size={20} color={c.text} />
        </TouchableOpacity>
        <View style={styles.flex1}>
          <Text style={[styles.title, { color: c.text }]}>{t('neon_planner.title')}</Text>
          <Text style={[styles.sub, { color: c.textSecondary }]}>{t('neon_planner.subtitle')}</Text>
        </View>
      </View>

      <FlatList
        data={list}
        keyExtractor={(g) => g.id}
        contentContainerStyle={styles.listPad}
        ListHeaderComponent={list.length === 0 ? <HowItWorks c={c} t={t} /> : null}
        renderItem={({ item }) => <GoalCard goal={item} c={c} t={t} onPress={() => navigation.navigate('NeonGoal', { id: item.id })} />}
        ListFooterComponent={(
          <TouchableOpacity style={[styles.primaryBtn, { backgroundColor: NEON_GREEN }]} onPress={() => setShowNew(true)} activeOpacity={0.88}>
            <Ionicons name="add" size={20} color="#fff" />
            <Text style={styles.primaryBtnText}>{t('neon_planner.new_goal')}</Text>
          </TouchableOpacity>
        )}
      />

      <NewGoalModal
        visible={showNew}
        onClose={() => setShowNew(false)}
        c={c}
        t={t}
        pets={pets}
        imgurl={localState.imgurl}
        ownedPets={localState.ownedPets}
        onCreate={onCreate}
      />
      {!localState.isPro && <BannerAdComponent collapsible />}
    </SafeAreaView>
  );
};

export const styles = StyleSheet.create({
  flex1: { flex: 1 },
  rowCenter: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  title: { fontSize: 22, fontWeight: '800' },
  sub: { fontSize: 12.5, marginTop: 1 },
  listPad: { padding: 16, gap: 10, paddingBottom: 40 },
  card: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 16, borderWidth: 1 },
  petImgWrap: { width: 56, height: 56, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  petImg: { width: 48, height: 48 },
  cardTitle: { fontSize: 15, fontWeight: '800', flexShrink: 1 },
  cardSub: { fontSize: 12, marginTop: 2, marginBottom: 6 },
  kindChip: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  kindChipText: { color: '#fff', fontSize: 10, fontWeight: '800' },
  pct: { fontSize: 11, fontWeight: '700', minWidth: 32, textAlign: 'right' },
  howCard: { borderRadius: 16, borderWidth: 1, padding: 14, gap: 12, marginBottom: 4 },
  howRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  howIcon: { width: 30, height: 30, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  howText: { flex: 1, fontSize: 13, lineHeight: 18 },
  primaryBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: 14, paddingVertical: 14, marginTop: 8 },
  primaryBtnText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  closeBtn: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  sheetBackdrop: { flex: 1, justifyContent: 'flex-end' },
  sheet: { height: '86%', borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingTop: 14 },
  sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, marginBottom: 10 },
  sheetTitle: { fontSize: 18, fontWeight: '800', flex: 1 },
  searchWrap: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1 },
  searchInput: { flex: 1, height: 42, fontSize: 14 },
  gridPad: { padding: 12, paddingBottom: 40 },
  pickTile: { flex: 1 / 3, margin: 4, borderRadius: 12, alignItems: 'center', paddingVertical: 8, paddingHorizontal: 4 },
  pickImg: { width: 56, height: 56 },
  pickName: { fontSize: 11, fontWeight: '600', marginTop: 4 },
  setupPad: { padding: 16, gap: 10, paddingBottom: 40 },
  setupImg: { width: 96, height: 96, alignSelf: 'center' },
  label: { fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6, marginTop: 6 },
  choiceRow: { flexDirection: 'row', gap: 10 },
  choice: { flex: 1, borderRadius: 14, borderWidth: 2, padding: 12 },
  choiceTitle: { fontSize: 15, fontWeight: '800' },
  choiceSub: { fontSize: 11.5, marginTop: 3, lineHeight: 15 },
  toggle: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 12, borderWidth: 1.5, padding: 11 },
  toggleText: { fontSize: 14, fontWeight: '600' },
  note: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 12, padding: 10 },
  noteText: { flex: 1, fontSize: 12.5 },
});

export default NeonPlannerScreen;
