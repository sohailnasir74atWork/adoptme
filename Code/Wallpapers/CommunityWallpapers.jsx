/**
 * CommunityWallpapers — the "Community" tab of HD Wallpapers (2026-11-27):
 * approved player wallpapers with credit, a full-screen viewer (like +
 * download), "Submit your wallpaper" and "My submissions".
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, Image, TouchableOpacity, FlatList, Modal, TextInput, Alert, ActivityIndicator,
  StyleSheet, Platform, PermissionsAndroid, ScrollView, KeyboardAvoidingView,
} from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { launchImageLibrary } from 'react-native-image-picker';
import { useGlobalState } from '../GlobelStats';
import { getThemeColors } from '../Helper/themeColors';
import { trackGrowthEvent } from '../Helper/growthAnalytics';
import SignInDrawer from '../Firebase/SigninDrawer';
import BannerAdComponent from '../Ads/bannerAds';
import InterstitialAdManager from '../Ads/IntAd';
import { useLocalState } from '../LocalGlobelStats';
import {
  loadApproved, loadMine, loadLastSubmitAt, submitWallpaper, setLike, countDownload, likeCount,
  checkPicture, cleanTitle, waitMs, removeSubmission, MAX_TITLE, MIN_WIDTH, MIN_HEIGHT,
} from './communityWallpapers';

const RED = '#FF6666';

const askGallery = async () => {
  if (Platform.OS !== 'android' || Platform.Version >= 33) return true;
  const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE);
  return res === PermissionsAndroid.RESULTS.GRANTED;
};

const saveToGallery = async (w) => {
  const RNFS = require('react-native-fs');
  const { CameraRoll } = require('@react-native-camera-roll/camera-roll');
  const dest = `${RNFS.DocumentDirectoryPath}/community-${w.id}.jpg`;
  const res = await RNFS.downloadFile({ fromUrl: w.url, toFile: dest, connectionTimeout: 15000, readTimeout: 30000 }).promise;
  if (res.statusCode !== 200) throw new Error(`download ${res.statusCode}`);
  await CameraRoll.save(Platform.OS === 'android' ? `file://${dest}` : dest, { type: 'photo' });
};

const Tile = React.memo(({ w, onOpen, t }) => (
  <TouchableOpacity style={styles.tile} activeOpacity={0.9} onPress={() => onOpen(w)}>
    <Image source={{ uri: w.url }} style={styles.tileImg} resizeMethod="resize" />
    {!!w.displayName && <Text style={styles.by} numberOfLines={1}>{t('community_wp.by', { name: w.displayName })}</Text>}
    <View style={styles.stats}>
      <Text style={styles.stat}>♡ {likeCount(w)}</Text>
      <Text style={[styles.stat, styles.dl]}>⬇ {w.downloads || 0}</Text>
    </View>
  </TouchableOpacity>
));

const CommunityWallpapers = () => {
  const { t } = useTranslation();
  const { theme, user, firestoreDB } = useGlobalState();
  const insets = useSafeAreaInsets();
  const isDark = theme === 'dark';
  const c = getThemeColors(isDark);
  const [list, setList] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(false);
  const [showSubmit, setShowSubmit] = useState(false);
  const [showMine, setShowMine] = useState(false);
  const [signin, setSignin] = useState('');

  const load = useCallback(async () => {
    if (!firestoreDB) return;
    try { setList(await loadApproved(firestoreDB)); } catch (e) { setList([]); }
  }, [firestoreDB]);
  useEffect(() => { load(); }, [load]);

  const refresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const toggleLike = async (w) => {
    if (!user?.id) { setSignin(t('community_wp.sign_in')); return; }
    const on = !w.likes?.[user.id];
    const likes = { ...(w.likes || {}) };
    if (on) likes[user.id] = true; else delete likes[user.id];
    const next = { ...w, likes };
    setOpen(next);
    setList((l) => l.map((x) => (x.id === w.id ? next : x)));
    setLike(firestoreDB, w.id, user.id, on).catch(() => {});
  };

  const download = async (w) => {
    setBusy(true);
    try {
      if (!(await askGallery())) { Alert.alert(t('wallpaper.permission_title'), t('wallpaper.permission_message')); return; }
      await saveToGallery(w);
      countDownload(firestoreDB, w.id);
      trackGrowthEvent('wallpaper_download', { wallpaper_id: `c_${w.id}`, source: 'community' });
      const next = { ...w, downloads: (w.downloads || 0) + 1 };
      setOpen(next);
      setList((l) => l.map((x) => (x.id === w.id ? next : x)));
      Alert.alert(t('wallpaper.downloaded_title'), t('wallpaper.downloaded_message'));
    } catch (e) {
      Alert.alert(t('alert.error'), t('wallpaper.download_error'));
    } finally { setBusy(false); }
  };

  const startSubmit = () => {
    if (!user?.id) { setSignin(t('community_wp.sign_in')); return; }
    setShowSubmit(true);
  };

  return (
    <View style={styles.flex1}>
      <FlatList
        data={list || []}
        keyExtractor={(w) => w.id}
        numColumns={2}
        contentContainerStyle={styles.grid}
        columnWrapperStyle={styles.gridRow}
        renderItem={({ item }) => <Tile w={item} onOpen={setOpen} t={t} />}
        refreshing={refreshing}
        onRefresh={refresh}
        ListHeaderComponent={user?.id ? (
          <TouchableOpacity onPress={() => setShowMine(true)} style={styles.mineLink}>
            <Icon name="time-outline" size={15} color={c.textSecondary} />
            <Text style={[styles.mineText, { color: c.textSecondary }]}>{t('community_wp.my_submissions')}</Text>
          </TouchableOpacity>
        ) : null}
        ListEmptyComponent={list === null
          ? <ActivityIndicator style={styles.empty} color={RED} />
          : <Text style={[styles.emptyText, { color: c.textSecondary }]}>{t('community_wp.empty')}</Text>}
      />

      <TouchableOpacity style={styles.submitBtn} onPress={startSubmit} activeOpacity={0.88}>
        <Icon name="add" size={18} color="#fff" />
        <Text style={styles.submitText}>{t('community_wp.submit')}</Text>
      </TouchableOpacity>

      {/* Viewer */}
      <Modal visible={!!open} transparent animationType="fade" onRequestClose={() => setOpen(null)} statusBarTranslucent navigationBarTranslucent>
        <View style={styles.viewer}>
          {open && <Image source={{ uri: open.url }} style={styles.viewerImg} resizeMode="contain" />}
          <TouchableOpacity style={[styles.close, { top: insets.top + 8 }]} onPress={() => setOpen(null)}><Icon name="close" size={26} color="#fff" /></TouchableOpacity>
          {open && (
            <View style={[styles.viewerBar, { paddingBottom: insets.bottom + 16 }]}>
              <View style={styles.flex1}>
                <Text style={styles.viewerTitle} numberOfLines={1}>{open.title || ' '}</Text>
                {!!open.displayName && <Text style={styles.viewerBy}>{t('community_wp.by', { name: open.displayName })}</Text>}
              </View>
              <TouchableOpacity onPress={() => toggleLike(open)} style={styles.roundBtn}>
                <Icon name={user?.id && open.likes?.[user.id] ? 'heart' : 'heart-outline'} size={22} color="#ff6b81" />
                <Text style={styles.roundText}>{likeCount(open)}</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => download(open)} disabled={busy} style={[styles.roundBtn, styles.dlBtn]}>
                {busy ? <ActivityIndicator color="#111" /> : <Icon name="download-outline" size={22} color="#111" />}
              </TouchableOpacity>
            </View>
          )}
        </View>
      </Modal>

      <SubmitSheet visible={showSubmit} onClose={() => setShowSubmit(false)} c={c} t={t} user={user} db={firestoreDB}
        onDone={() => { setShowSubmit(false); setShowMine(true); }} />
      <MySubmissions visible={showMine} onClose={() => setShowMine(false)} c={c} t={t} user={user} db={firestoreDB} />
      <SignInDrawer visible={!!signin} onClose={() => setSignin('')} selectedTheme={{ colors: { text: c.text, background: c.bg } }} screen="CommunityWallpapers" message={signin} />
    </View>
  );
};

const SubmitSheet = ({ visible, onClose, c, t, user, db, onDone }) => {
  const [asset, setAsset] = useState(null);
  const [title, setTitle] = useState('');
  const [sending, setSending] = useState(false);
  const [wait, setWait] = useState(0);
  const insets = useSafeAreaInsets();
  const { localState } = useLocalState();

  useEffect(() => {
    if (!visible || !db || !user?.id) return;
    loadLastSubmitAt(db, user.id).then((at) => setWait(waitMs(at)));
  }, [visible, db, user?.id]);

  const reset = () => { setAsset(null); setTitle(''); setSending(false); };
  const close = () => { reset(); onClose(); };

  const pick = async () => {
    const res = await launchImageLibrary({ mediaType: 'photo', selectionLimit: 1, quality: 0.9, maxWidth: 1440, maxHeight: 3200 });
    if (res.didCancel || !res.assets?.[0]) return;
    const a = res.assets[0];
    const err = checkPicture(a);
    if (err) { Alert.alert(t('community_wp.picture_problem'), t(`community_wp.err_${err}`, { w: MIN_WIDTH, h: MIN_HEIGHT })); return; }
    setAsset(a);
  };

  const send = async () => {
    if (!asset || !cleanTitle(title) || sending) return;
    setSending(true);
    try {
      await submitWallpaper(db, user, asset, title);
      trackGrowthEvent('wallpaper_submit', {});
      reset();
      // Interstitial after a submission goes to the mods (owner 2026-11-27);
      // the "Sent!" note and My submissions follow when it closes.
      InterstitialAdManager.showAd(() => {
        Alert.alert(t('community_wp.sent_title'), t('community_wp.sent_body'));
        onDone();
      }, undefined, 'wallpaper_submit');
    } catch (e) {
      setSending(false);
      Alert.alert(t('alert.error'), t('community_wp.send_failed'));
    }
  };

  const hours = Math.ceil(wait / 3600000);
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={close} statusBarTranslucent navigationBarTranslucent>
      <KeyboardAvoidingView style={[styles.flex1, { backgroundColor: c.bg, paddingTop: insets.top, paddingBottom: insets.bottom }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[styles.sheetHead, { borderBottomColor: c.border }]}>
          <TouchableOpacity onPress={close}><Icon name="close" size={24} color={c.text} /></TouchableOpacity>
          <Text style={[styles.sheetTitle, { color: c.text }]}>{t('community_wp.submit_title')}</Text>
        </View>
        <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
          {wait > 0 ? (
            <View style={[styles.note, { backgroundColor: c.bgAlt }]}>
              <Icon name="time-outline" size={18} color={RED} />
              <Text style={[styles.noteText, { color: c.text }]}>{t('community_wp.wait', { h: hours })}</Text>
            </View>
          ) : (
            <>
              <TouchableOpacity style={[styles.pick, { backgroundColor: c.bgAlt, borderColor: c.border }]} onPress={pick} activeOpacity={0.85}>
                {asset ? <Image source={{ uri: asset.uri }} style={styles.pickImg} /> : (
                  <View style={styles.pickEmpty}>
                    <Icon name="image-outline" size={40} color={c.textMuted} />
                    <Text style={[styles.pickText, { color: c.textSecondary }]}>{t('community_wp.pick')}</Text>
                  </View>
                )}
                {asset && <Text style={styles.change}>{t('community_wp.change')}</Text>}
              </TouchableOpacity>
              <View style={[styles.field, { backgroundColor: c.bgAlt, borderColor: c.border }]}>
                <Text style={[styles.fieldLabel, { color: c.textSecondary }]}>{t('community_wp.title_label')}</Text>
                <TextInput value={title} onChangeText={setTitle} maxLength={MAX_TITLE} placeholder={t('community_wp.title_hint')}
                  placeholderTextColor={c.placeholder} style={[styles.input, { color: c.text }]} />
              </View>
              <Text style={[styles.rules, { color: c.textSecondary, backgroundColor: c.bgAlt }]}>{t('community_wp.rules', { w: MIN_WIDTH, h: MIN_HEIGHT })}</Text>
              <TouchableOpacity style={[styles.send, (!asset || !cleanTitle(title)) && styles.sendOff]} onPress={send} disabled={!asset || !cleanTitle(title) || sending}>
                {sending ? <ActivityIndicator color="#fff" /> : <Text style={styles.sendText}>{t('community_wp.send')}</Text>}
              </TouchableOpacity>
            </>
          )}
        </ScrollView>
        {!localState?.isPro && <BannerAdComponent />}
      </KeyboardAvoidingView>
    </Modal>
  );
};

const MySubmissions = ({ visible, onClose, c, t, user, db }) => {
  const [mine, setMine] = useState(null);
  const insets = useSafeAreaInsets();
  const { localState } = useLocalState();
  useEffect(() => {
    if (!visible || !db || !user?.id) return;
    setMine(null);
    loadMine(db, user.id).then(setMine).catch(() => setMine([]));
  }, [visible, db, user?.id]);

  const chip = (w) => {
    if (w.status === 'approved') return { text: t('community_wp.status_approved'), color: '#16A34A' };
    if (w.status === 'rejected') return { text: t('community_wp.status_rejected', { reason: t(`community_wp.reason_${w.reason || 'low_quality'}`) }), color: '#EF4444' };
    return { text: t('community_wp.status_pending'), color: '#F59E0B' };
  };
  const del = (w) => Alert.alert(t('community_wp.delete_title'), '', [
    { text: t('community_wp.cancel'), style: 'cancel' },
    { text: t('community_wp.delete'), style: 'destructive', onPress: async () => { await removeSubmission(db, w.id).catch(() => {}); setMine((m) => m.filter((x) => x.id !== w.id)); } },
  ]);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View style={[styles.flex1, { backgroundColor: c.bg, paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <View style={[styles.sheetHead, { borderBottomColor: c.border }]}>
          <TouchableOpacity onPress={onClose}><Icon name="close" size={24} color={c.text} /></TouchableOpacity>
          <Text style={[styles.sheetTitle, { color: c.text }]}>{t('community_wp.my_submissions')}</Text>
        </View>
        {mine === null ? <ActivityIndicator style={styles.empty} color={RED} /> : (
          <FlatList
            data={mine}
            keyExtractor={(w) => w.id}
            contentContainerStyle={styles.form}
            ListEmptyComponent={<Text style={[styles.emptyText, { color: c.textSecondary }]}>{t('community_wp.none_yet')}</Text>}
            renderItem={({ item: w }) => {
              const s = chip(w);
              return (
                <View style={[styles.mineRow, { backgroundColor: c.bgAlt }]}>
                  <Image source={{ uri: w.url }} style={styles.mineImg} />
                  <View style={styles.flex1}>
                    <Text style={[styles.mineTitle, { color: c.text }]} numberOfLines={1}>{w.title}</Text>
                    <Text style={[styles.mineStatus, { color: s.color }]}>{s.text}</Text>
                    {w.status === 'approved' && <Text style={[styles.mineMeta, { color: c.textSecondary }]}>♡ {likeCount(w)}   ⬇ {w.downloads || 0}</Text>}
                  </View>
                  <TouchableOpacity onPress={() => del(w)}><Icon name="trash-outline" size={18} color={c.textMuted} /></TouchableOpacity>
                </View>
              );
            }}
          />
        )}
        {!localState?.isPro && <BannerAdComponent />}
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  grid: { padding: 10, paddingBottom: 90 },
  gridRow: { justifyContent: 'space-between' },
  tile: { width: '48.5%', height: 260, borderRadius: 14, overflow: 'hidden', marginBottom: 10, backgroundColor: '#0002' },
  tileImg: { width: '100%', height: '100%' },
  by: { position: 'absolute', top: 8, left: 8, maxWidth: '80%', backgroundColor: 'rgba(0,0,0,0.55)', color: '#fff', fontSize: 11, fontWeight: '700', borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, overflow: 'hidden' },
  stats: { position: 'absolute', left: 8, right: 8, bottom: 8, flexDirection: 'row', justifyContent: 'space-between' },
  stat: { backgroundColor: 'rgba(0,0,0,0.45)', color: '#fff', fontSize: 11.5, fontWeight: '700', borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, overflow: 'hidden' },
  dl: { backgroundColor: '#fde047', color: '#111' },
  mineLink: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-end', paddingVertical: 4, paddingHorizontal: 4, marginBottom: 6 },
  mineText: { fontSize: 13, fontWeight: '700' },
  empty: { marginTop: 60 },
  emptyText: { textAlign: 'center', marginTop: 60, fontSize: 14, paddingHorizontal: 30, lineHeight: 20 },
  submitBtn: { position: 'absolute', alignSelf: 'center', bottom: 18, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: RED, borderRadius: 999, paddingHorizontal: 20, paddingVertical: 12, elevation: 6, shadowColor: RED, shadowOpacity: 0.4, shadowRadius: 8, shadowOffset: { width: 0, height: 4 } },
  submitText: { color: '#fff', fontSize: 14, fontWeight: '800' },
  viewer: { flex: 1, backgroundColor: '#000' },
  viewerImg: { flex: 1, width: '100%' },
  close: { position: 'absolute', top: 40, right: 16, padding: 6 },
  viewerBar: { position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', gap: 10, padding: 16, paddingBottom: 30, backgroundColor: 'rgba(0,0,0,0.55)' },
  viewerTitle: { color: '#fff', fontSize: 16, fontWeight: '800' },
  viewerBy: { color: '#ddd', fontSize: 12.5, marginTop: 2 },
  roundBtn: { minWidth: 48, height: 48, borderRadius: 24, paddingHorizontal: 10, backgroundColor: 'rgba(255,255,255,0.15)', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
  roundText: { color: '#fff', fontWeight: '700' },
  dlBtn: { backgroundColor: '#fde047' },
  sheetHead: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  sheetTitle: { fontSize: 18, fontWeight: '800' },
  form: { padding: 16, gap: 12, paddingBottom: 40 },
  pick: { height: 320, borderRadius: 16, borderWidth: 1, overflow: 'hidden' },
  pickImg: { width: '100%', height: '100%' },
  pickEmpty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  pickText: { fontSize: 14, fontWeight: '600' },
  change: { position: 'absolute', right: 10, bottom: 10, backgroundColor: 'rgba(0,0,0,0.55)', color: '#fff', fontSize: 12, fontWeight: '700', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, overflow: 'hidden' },
  field: { borderRadius: 12, borderWidth: 1, paddingHorizontal: 12, paddingTop: 8 },
  fieldLabel: { fontSize: 11, fontWeight: '800', letterSpacing: 0.4, textTransform: 'uppercase' },
  input: { fontSize: 15, paddingVertical: 8 },
  rules: { fontSize: 12.5, lineHeight: 18, borderRadius: 12, padding: 12, overflow: 'hidden' },
  send: { backgroundColor: RED, borderRadius: 14, paddingVertical: 14, alignItems: 'center' },
  sendOff: { opacity: 0.45 },
  sendText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  note: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 12, padding: 14 },
  noteText: { flex: 1, fontSize: 14, lineHeight: 20 },
  mineRow: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 14, padding: 10 },
  mineImg: { width: 54, height: 90, borderRadius: 8, backgroundColor: '#0002' },
  mineTitle: { fontSize: 14.5, fontWeight: '700' },
  mineStatus: { fontSize: 12.5, fontWeight: '700', marginTop: 3 },
  mineMeta: { fontSize: 12, marginTop: 3 },
});

export default CommunityWallpapers;
