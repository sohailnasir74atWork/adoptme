import React, { useState, useMemo } from "react";
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  TextInput,
  StyleSheet,
  Alert,
  ActivityIndicator,
} from "react-native";
import { useGlobalState } from "../GlobelStats";
import { ref, get, update, remove } from "@react-native-firebase/database";
import { useTranslation } from "react-i18next";
import { reportMessage as sbReportMessage } from "../Supabase/chatBackend";
import { reportGroupMessage as sbReportGroupMessage } from "../Supabase/groupMessagesBackend";


// `groupMessage`: the message is a user-made group's message (Supabase
// group_messages). Reported through reportGroupMessage, which bumps
// report_count under the existing "group_messages update by member" RLS.
const ReportPopup = ({ visible, message, onClose, messagePath, supabaseRoomId, groupMessage = false }) => {
  const [selectedReason, setSelectedReason] = useState("Spam");
  const [customReason, setCustomReason] = useState("");
  const [showCustomInput, setShowCustomInput] = useState(false);
  const [loading, setLoading] = useState(false);
  const { theme, appdatabase, user } = useGlobalState();
  const isDarkMode = theme === "dark";
  const { t } = useTranslation();

  // Reason options: `value` is the stable English identifier (what
  // selectedReason holds, so it never depends on the UI language); `labelKey`
  // is translated only when rendered.
  const reasonOptions = useMemo(() => [
    { value: "Spam", labelKey: "chat.spam" },
    { value: "Religious", labelKey: "chat.religious" },
    { value: "Hate Speech", labelKey: "chat.hate_speech" },
  ], []);

  // ✅ Memoize styles
  const styles = useMemo(() => getStyles(isDarkMode), [isDarkMode]);

  const handleSubmit = async () => {
    if (!message || !message.id) {
      Alert.alert(t("chat.error"), t("chat.report_invalid_message"));
      return;
    }

    setLoading(true);

    // -----------------------------------------------------------------
    // Supabase path — public chat (new Trader.jsx). Uses the atomic
    // reportMessage backend that handles first-report vs second-report.
    // -----------------------------------------------------------------
    if (supabaseRoomId || groupMessage) {
      try {
        // 2026-09-20: auto-ban removed. Reports still count and still delete
        // the message at the backend threshold — they no longer ban the
        // sender. Banning is now a deliberate staff action only.
        if (groupMessage) {
          await sbReportGroupMessage(message.id, user?.id ?? null);
        } else {
          await sbReportMessage(message.id, user?.id ?? null);
        }
        setLoading(false);
        Alert.alert(t("chat.report_submitted"), t("chat.report_submitted_message"));
        onClose(true);
      } catch (error) {
        console.error("Error reporting message (supabase):", error);
        setLoading(false);
        Alert.alert(t("chat.error"), t("chat.report_failed"));
      }
      return;
    }

    // -----------------------------------------------------------------
    // RTDB path — still used by private chat and anywhere else that
    // passes a `messagePath` (or falls back to chat_new).
    // -----------------------------------------------------------------
    if (!appdatabase) {
      setLoading(false);
      Alert.alert(t("chat.error"), t("chat.report_connection_error"));
      return;
    }

    const messageId = message.id || '';
    const sanitizedId = messageId.startsWith("chat-")
      ? messageId.replace("chat-", "")
      : messageId;

    if (!sanitizedId || sanitizedId.trim().length === 0) {
      setLoading(false);
      Alert.alert(t("chat.error"), t("chat.report_invalid_message"));
      return;
    }

    const messageRef = messagePath
      ? ref(appdatabase, `${messagePath}/${sanitizedId}`)
      : ref(appdatabase, `chat_new/${sanitizedId}`);

    get(messageRef)
      .then((snapshot) => {
        if (!snapshot.exists()) throw new Error("Message not found");

        const data = snapshot.val();
        if (!data || typeof data !== 'object') {
          throw new Error("Invalid message data");
        }

        const reportCount = Number(data?.reportCount || 0);

        if (reportCount >= 1) {
          // 2026-09-20: auto-ban removed — see note on the Supabase path
          // above. The reported message is still deleted on the second
          // report; only the ban of its sender is gone.
          return remove(messageRef).then(() => ({ action: "deleted" }));
        }
        return update(messageRef, { reportCount: 1 }).then(() => ({ action: "reported" }));
      })
      .then(() => {
        setLoading(false);
        Alert.alert(t("chat.report_submitted"), t("chat.report_submitted_message"));
        onClose(true);
      })
      .catch((error) => {
        console.error("Error reporting message:", error);
        setLoading(false);
        Alert.alert(t("chat.error"), t("chat.report_failed"));
      });
  };

  // ✅ Early return if no message
  if (!message) {
    return null;
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.popup}>
          <Text style={styles.title}>{t("chat.report_message_title")}</Text>
          <Text style={styles.messageText}>{t("chat.report_message_quote", { text: message?.text || "" })}</Text>
          <Text style={styles.messageText}>{t("chat.report_sender", { name: message?.sender || t("chat.anonymous") })}</Text>

          {/* Standard Reasons */}
          <View style={styles.optionsContainer}>
            {reasonOptions.map((reason) => (
              <TouchableOpacity
                key={reason.value}
                style={[
                  styles.option,
                  selectedReason === reason.value && styles.selectedOption,
                ]}
                onPress={() => {
                  setSelectedReason(reason.value);
                  setShowCustomInput(false);
                }}
              >
                <Text
                  style={[
                    styles.optionText,
                    selectedReason === reason.value && styles.selectedOptionText,
                  ]}
                >
                  {t(reason.labelKey)}
                </Text>
              </TouchableOpacity>
            ))}

            {/* Custom Option */}
            <TouchableOpacity
              style={[
                styles.option,
                showCustomInput && styles.selectedOption,
              ]}
              onPress={() => setShowCustomInput(true)}
            >
              <Text
                style={[
                  styles.optionText,
                  showCustomInput && styles.selectedOptionText,
                ]}
              >
                {t("chat.other")}
              </Text>
            </TouchableOpacity>
          </View>

          {/* Custom Input for "Other" */}
          {showCustomInput && (
            <TextInput
              style={styles.input}
              placeholder={t("chat.custom_reason_placeholder")}
              placeholderTextColor="#888"
              value={customReason}
              onChangeText={setCustomReason}
            />
          )}

          {/* Action Buttons */}
          <View style={styles.actions}>
            <TouchableOpacity style={styles.button} onPress={onClose}>
              <Text style={styles.buttonText}>{t("home.cancel")}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.button,
                { backgroundColor: SMALL_TEXT_CORAL },
              ]}
              onPress={handleSubmit}
              disabled={loading}
            >
              {loading ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <Text style={styles.buttonText}> {t("chat.submit")}</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};

// Regular-weight white text under 18 pt needs 4.5:1: the brand coral a shade
// darker (#D93A3A, 4.55:1) instead of config.colors.primary.
const SMALL_TEXT_CORAL = "#D93A3A";

const getStyles = (isDarkMode) =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      backgroundColor: "rgba(0,0,0,0.5)",
      justifyContent: "center",
      alignItems: "center",
    },
    popup: {
      width: "80%",
      backgroundColor: isDarkMode ? "#0f172a" : "#f2f2f7",
      borderRadius: 10,
      padding: 20,
      elevation: 5,
    },
    title: {
      fontSize: 18,
      fontWeight: 'bold',
      marginBottom: 10,
      color: isDarkMode ? "white" : "black",
    },
    messageText: {
      fontSize: 14,
      color: isDarkMode ? "white" : "black",
      marginBottom: 15,
    },
    optionsContainer: {
      flexDirection: "row",
      flexWrap: "wrap",
      marginBottom: 10,
    },
    option: {
      paddingHorizontal: 3,
      backgroundColor: "#ddd",
      borderRadius: 10,
      marginRight: 10,
      marginBottom: 10,
    },
    selectedOption: {
      borderColor: SMALL_TEXT_CORAL,
      backgroundColor: SMALL_TEXT_CORAL,
    },
    optionText: {
      fontSize: 14,
      color: isDarkMode ? "#888" : "#444",
      paddingHorizontal: 5,
    },
    selectedOptionText: {
      color: "white",
    },
    input: {
      borderWidth: 1,
      borderColor: "#ddd",
      borderRadius: 5,
      padding: 5,
      marginTop: 10,
    },
    actions: {
      flexDirection: "row",
      justifyContent: "space-between",
      marginTop: 15,
    },
    button: {
      paddingVertical: 5,
      paddingHorizontal: 20,
      backgroundColor: SMALL_TEXT_CORAL,
      borderRadius: 5,
    },
    buttonText: {
      color: "white",
      fontSize: 16,
    },
  });

export default ReportPopup;
