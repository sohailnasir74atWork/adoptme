import React, { useState, useMemo } from 'react';
import {
  Modal, View, Text, TextInput, TouchableOpacity, StyleSheet,
  Keyboard, TouchableWithoutFeedback,
} from 'react-native';
import { showMessage } from 'react-native-flash-message';
import { getFirestore, collection, doc, runTransaction } from '@react-native-firebase/firestore';
import { useLocalState } from '../../LocalGlobelStats';
import { useTranslation } from 'react-i18next';
import { useGlobalState } from '../../GlobelStats';
import { useThemeColors } from '../../Helper/themeColors';
import { sendReport, REPORT_TEXT_MAX } from '../../Reports/reportsApi';

// Builds the report text for a comment: the reporter's reason, then the
// comment itself and where it lives, so staff can find and remove it from
// More ▸ Admin ▸ reports.
const commentReportText = (reason, item) => {
  const quote = String(item.text || '').slice(0, 300);
  const where = `${item.collectionName || 'designPosts'}/${item.postId || '?'}/comments/${item.id}`;
  const tag = `\n\n[Feed comment ${where} · by ${item.displayName || '?'} (${item.userId || '?'})]\n"${quote}"`;
  return `${reason.slice(0, REPORT_TEXT_MAX - tag.length)}${tag}`;
};

// `item.type === 'comment'` reports a Feed / story comment instead of a post:
// it goes to RTDB user_reports (the More ▸ Complaints inbox staff read) via
// sendReport, which the existing database rules already accept. The item must
// carry postId and collectionName so staff can find the comment.
const ReportModal = ({ visible, onClose, item }) => {
  const [reportText, setReportText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const { updateLocalState, localState } = useLocalState()
  const { appdatabase, user } = useGlobalState();
  const { t } = useTranslation();
  const c = useThemeColors();
  const styles = useMemo(() => getStyles(c), [c]);
  const isComment = item?.type === 'comment';
  // console.log(localState.bannedUsers)

  // const handleBanToggle = async () => {
  //   const action = isBlock ? t("chat.unblock") : t("chat.block");

  //   Alert.alert(
  //     `${action}`,
  //     `${t("chat.are_you_sure")} ${action.toLowerCase()} ${userName}?`,
  //     [
  //       { text: t("chat.cancel"), style: 'cancel' },
  //       {
  //         text: action,
  //         style: 'destructive',
  //         onPress: async () => {
  //           try {
  //             let updatedBannedUsers;

  //             if (isBlock) {
  //               // ✅ Remove from bannedUsers (Unban)
  //               updatedBannedUsers = bannedUsers.filter(id => id !== selectedUser?.senderId);
  //             } else {
  //               // ✅ Add to bannedUsers (Ban)
  //               updatedBannedUsers = [...bannedUsers, selectedUser?.senderId];
  //             }

  //             // ✅ Update local storage & state
  //             await updateLocalState('bannedUsers', updatedBannedUsers);

  //             // ✅ Wait a bit before showing the confirmation (Fix MMKV Delay)
  //             setTimeout(() => {
  //               showSuccessMessage(
  //                 t("home.alert.success"),
  //                 isBlock ? `${userName} ${t("chat.user_unblocked")}` : `${userName} ${t("chat.user_blocked")}`
  //               );
  //             }, 100); // Small delay to ensure UI updates correctly
  //           } catch (error) {
  //             console.error('❌ Error toggling ban status:', error);
  //           }
  //         },
  //       },
  //     ]
  //   );
  // };
  const REPORT_THRESHOLD = 2;

  const handleSubmit = async () => {
    if (submitting) return;
    if (!item || !item.id) {
      showMessage({ message: t('feed.invalid_post'), type: 'danger' });
      return;
    }
    if (!reportText.trim()) {
      showMessage({ message: t('feed.reason_required'), type: 'warning' });
      return;
    }

    if (isComment) {
      setSubmitting(true);
      try {
        await sendReport(appdatabase, user, {
          type: 'complaint',
          category: 'other',
          text: commentReportText(reportText.trim(), item),
        });
        setReportText('');
        showMessage({ message: t('chat.report_submitted'), type: 'success' });
        onClose();
      } catch (e) {
        console.error('Comment report error:', e);
        showMessage({
          message: e?.code === 'too_soon' ? t('reports.err_too_soon') : t('feed.failed_submit_report'),
          type: 'danger',
        });
      } finally {
        setSubmitting(false);
      }
      return;
    }

    setSubmitting(true);
    const db = getFirestore();
    const postRef = doc(db, 'designPosts', item.id);

    try {
      // 1) Atomically check 'report' and update/delete
      const txResult = await runTransaction(db, async (tx) => {
        const snap = await tx.get(postRef);
        if (!snap.exists()) {
          return { status: 'missing' };
        }

        const currentCount = snap.get('reportCount') || 0;
        const nextCount = currentCount + 1;

        // Keep legacy boolean 'report' if your UI needs it
        const updates = {
          reportCount: nextCount,
          report: true,
        };

        // `banned` flags the POST as hidden — it has never meant the author
        // is banned, and since 2026-09-20 nothing here bans anyone at all.
        const alreadyHidden = !!snap.get('banned');
        const shouldHidePost = !alreadyHidden && nextCount >= REPORT_THRESHOLD;

        if (shouldHidePost) {
          updates.banned = true; // mark so future transactions don't re-hide
        }

        tx.update(postRef, updates);

        return { status: 'ok', shouldHidePost };
      });

      if (txResult.status === 'missing') {
        showMessage({ message: t('feed.post_not_found'), type: 'danger' });
        return;
      }

      // 2026-09-20: the auto-ban that used to fire here is gone. Reaching the
      // report threshold hides the post and nothing more — banning its author
      // is now a deliberate staff decision, taken from the profile drawer or
      // the admin dashboard where a reason and evidence are recorded.
      //
      // The local `bannedUsers` list below is the reporter's own client-side
      // block list, unrelated to the ban system; it stays.
      await updateLocalState('bannedUsers', [...localState.bannedUsers, item.userId]);
      setReportText('');
      onClose();
    } catch (e) {
      console.error('Report submit error:', e);
      showMessage({ message: t('feed.failed_submit_report'), type: 'danger' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <TouchableWithoutFeedback onPress={Keyboard.dismiss}>
        <View style={styles.overlay}>
          <View style={styles.modal}>
            <Text style={styles.title}>{isComment ? t('feed.report_comment') : t('feed.report_post')}</Text>
            <TextInput
              style={styles.input}
              placeholder={isComment ? t('feed.report_comment_placeholder') : t('feed.report_placeholder')}
              placeholderTextColor={c.placeholder}
              value={reportText}
              onChangeText={setReportText}
              editable={!submitting}
              multiline
              maxLength={250}
            />
            <Text style={styles.charCount}>{reportText.length}/250</Text>
            <View className="buttonsRow" style={styles.buttonsRow}>
              <TouchableOpacity
                onPress={handleSubmit}
                style={[styles.submitButton, submitting && { opacity: 0.6 }]}
                disabled={submitting}
              >
                <Text style={styles.buttonText}>{submitting ? t('feed.submitting') : t('feed.submit')}</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={onClose} style={styles.cancelButton} disabled={submitting}>
                <Text style={styles.cancelText}>{t('feed.cancel')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </TouchableWithoutFeedback>
    </Modal>
  );
};

// Follows the app theme (light / dark). Submit keeps its red (bold white on
// #FF3B30 is 3.55:1); Cancel was white on #aaa (2.32:1) and is now the theme's
// tag grey with primary text (>= 7:1 in both modes).
const getStyles = (c) => StyleSheet.create({
  overlay: { flex: 1, backgroundColor: '#000000aa', justifyContent: 'center', alignItems: 'center' },
  modal: { backgroundColor: c.bgElevated, width: '85%', padding: 20, borderRadius: 12, elevation: 6 },
  title: { fontSize: 18, fontWeight: '700', marginBottom: 10, color: c.text },
  input: { borderWidth: 1, borderColor: c.inputBorder, backgroundColor: c.bgAlt, padding: 12, borderRadius: 8, height: 100, textAlignVertical: 'top', fontSize: 14, color: c.inputText },
  charCount: { alignSelf: 'flex-end', fontSize: 12, color: c.textSecondary, marginTop: 4 },
  buttonsRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 15 },
  submitButton: { backgroundColor: '#FF3B30', paddingVertical: 10, paddingHorizontal: 20, borderRadius: 8, flex: 1, marginRight: 5 },
  cancelButton: { backgroundColor: c.tagBg, paddingVertical: 10, paddingHorizontal: 20, borderRadius: 8, flex: 1, marginLeft: 5 },
  buttonText: { color: '#fff', textAlign: 'center', fontWeight: '600' },
  cancelText: { color: c.text, textAlign: 'center', fontWeight: '600' },
});

export default ReportModal;
