import React, { useState, useMemo, useCallback } from 'react';
import { View, TextInput, TouchableOpacity, Text } from 'react-native';
import StickerPicker from '../Stickers/StickerPicker';
import { getStyles } from './../Style';
import Icon from 'react-native-vector-icons/Ionicons';
import config from '../../Helper/Environment';
import { useHaptic } from '../../Helper/HepticFeedBack';
import { useTranslation } from 'react-i18next';
import { useLocalState } from '../../LocalGlobelStats';
import InterstitialAdManager from '../../Ads/IntAd';
import { CHAT_MESSAGES_PER_AD } from '../../Ads/adPolicy';
import { useGlobalState } from '../../GlobelStats';
import { validateContent } from '../../Helper/ContentModeration';
import { MAX_MESSAGE_LENGTH, capMessageText } from '../ChatHelper';
import { showMessage } from 'react-native-flash-message';


const MessageInput = ({
  handleSendMessage,
  selectedTheme,
  replyTo,
  selectedEmoji,
  onCancelReply,
  setPetModalVisible,
  selectedFruits,
  setSelectedFruits,
  setSelectedEmoji,
  activeChannelId
}) => {
  // ✅ Memoize styles
  const isDarkMode = selectedTheme?.colors?.text === 'white';
  const styles = useMemo(() => getStyles(isDarkMode), [isDarkMode]);

  const [isSending, setIsSending] = useState(false);
  const [messageCount, setMessageCount] = useState(0);
  // The draft lives here, not in Trader. Lifted up, every keystroke
  // re-rendered the whole room and, through a fresh onReply prop, every
  // message row. Trader only needs the trimmed text, which handleSend passes.
  const [input, setInput] = useState('');

  const { triggerHapticFeedback } = useHaptic();
  const { t } = useTranslation();
  const { localState } = useLocalState();
  const { theme, isAdmin, user } = useGlobalState();
  // Admins and full moderators (not baby mods) bypass content moderation.
  const canBypassModeration = !!isAdmin || (!!user?.isModerator && !user?.isBabyMod);
  const isDark = theme === 'dark';
  const [showEmojiPopup, setShowEmojiPopup] = useState(false);

  // ✅ Memoize computed values
  const hasFruits = useMemo(() => Array.isArray(selectedFruits) && selectedFruits.length > 0, [selectedFruits]);
  const hasContent = useMemo(() => {
    return (input || '').trim().length > 0 || hasFruits || !!selectedEmoji;
  }, [input, hasFruits, selectedEmoji]);

  // ✅ Memoize handleSend
  const handleSend = useCallback(async (emojiArg) => {
    triggerHapticFeedback('impactLight');

    const trimmedInput = (input || '').trim();

    const emojiFromArg = typeof emojiArg === 'string' ? emojiArg : undefined;
    const emojiToSend = emojiFromArg || selectedEmoji || null;
    const hasEmoji = !!emojiToSend;
    const fruits = hasFruits ? [...selectedFruits] : [];
    if (!trimmedInput && !hasFruits && !hasEmoji) return;
    if (isSending) return;

    // ✅ Comprehensive content moderation check
    if (trimmedInput) {
      const validation = validateContent(trimmedInput, { skipLinkCheck: canBypassModeration, skipAll: canBypassModeration });
      if (!validation.isValid) {
        showMessage({
          message: t('chat.inappropriate_content'),
          type: "danger",
          duration: 3000,
        });
        return;
      }
    }

    setIsSending(true);

    const adCallback = () => {
      setIsSending(false);
    };

    // Clear the draft before the send resolves so typing feels instant
    // (Trader used to do this from its own copy of the state).
    setInput('');
    try {
      await handleSendMessage(replyTo, trimmedInput, fruits, emojiToSend);

      // Clear reply UI
      setSelectedFruits([]);
      setSelectedEmoji(null)
      if (onCancelReply) onCancelReply();

      // Increment message count then maybe show ad
      const newCount = messageCount + 1;
      setMessageCount(newCount);

      if (!localState?.isPro && newCount % CHAT_MESSAGES_PER_AD === CHAT_MESSAGES_PER_AD - 1) InterstitialAdManager.prepare();
      if (!localState?.isPro && newCount % CHAT_MESSAGES_PER_AD === 0) {
        // Show interstitial ad every CHAT_MESSAGES_PER_AD-th message for non-pro users
        InterstitialAdManager.showAd(adCallback, undefined, 'trader_chat');
      } else {
        setIsSending(false);
      }
    } catch (error) {
      console.error('Error sending message:', error);
      setIsSending(false);
    }
  }, [input, hasFruits, selectedEmoji, replyTo, handleSendMessage, onCancelReply, setInput, setSelectedFruits, setSelectedEmoji, localState?.isPro, messageCount, triggerHapticFeedback]);

  // ✅ Memoize selectEmoji
  const selectEmoji = useCallback((emojiUrl) => {
    if (!emojiUrl || typeof emojiUrl !== 'string') return;
    setSelectedEmoji(emojiUrl);
    handleSend(emojiUrl);
    setShowEmojiPopup(false);
  }, [handleSend]);


  // console.log(selectedFruits);

  return (
    <View style={styles.inputWrapper}>
      {/* Reply context UI */}
      {replyTo && (
        <View style={styles.replyContainer}>
          <Text style={styles.replyText}>
            {t('chat.replying_to')}: {capMessageText(replyTo.text)}
          </Text>
          <TouchableOpacity
            onPress={onCancelReply}
            style={styles.cancelReplyButton}
          >
            <Icon name="close-circle" size={24} color="#e74c3c" />
          </TouchableOpacity>
        </View>
      )}

      <View style={styles.inputContainer}>
        <TouchableOpacity
          style={[styles.sendButton, { marginRight: 3, paddingHorizontal: 3 }]}
          onPress={() => setPetModalVisible && setPetModalVisible(true)}
          disabled={isSending}
        >
          <Icon
            name="logo-octocat"
            size={20}
            color={isDark ? '#FFF' : '#000'}
          />
        </TouchableOpacity>

        <TextInput
          style={[styles.input, { color: selectedTheme.colors.text }]}
          placeholder={t('chat.type_message')}
          placeholderTextColor="#888"
          value={input}
          onChangeText={setInput}
          maxLength={MAX_MESSAGE_LENGTH}
          multiline
        />

        <TouchableOpacity onPress={() => setShowEmojiPopup(true)} style={styles.gifButton}>
          <Text style={{ fontSize: 25 }}>😊</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.sendButton,
            {
              backgroundColor:
                hasContent && !isSending ? '#1E88E5' : config.colors.primary,
            },
          ]}
          onPress={handleSend}
          disabled={isSending || !hasContent}
        >
          <Text style={styles.sendButtonText}>
            {isSending ? t('chat.sending') : t('chat.send')}
          </Text>
        </TouchableOpacity>
      </View>

      {hasFruits && (
        <View
          style={{
            paddingHorizontal: 10,
            paddingTop: 4,
            flexDirection: 'row',
            alignItems: 'center',
          }}
        >
          <Text style={{ color: isDark ? '#ccc' : '#555', fontSize: 12 }}>
            {t('chat.pets_selected', { count: selectedFruits.length })}
          </Text>

          <TouchableOpacity
            onPress={() => setSelectedFruits([])}
            style={{ marginLeft: 8 }}
          >
            <Icon
              name="close-circle"
              size={18}
              color={isDark ? '#ccc' : '#555'}
            />
          </TouchableOpacity>
        </View>
      )}
      <StickerPicker
        visible={showEmojiPopup}
        onClose={() => setShowEmojiPopup(false)}
        onSelect={selectEmoji}
        isDark={isDark}
      />
    </View>
  );
};
export default React.memo(MessageInput);
