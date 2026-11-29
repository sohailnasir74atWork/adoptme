import React, { useState, useCallback, useMemo } from 'react';
import { View, TextInput, TouchableOpacity, Text, Alert } from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import { getStyles } from '../Style';
import config from '../../Helper/Environment';
import { useGlobalState } from '../../GlobelStats';
import { useTranslation } from 'react-i18next';
import InterstitialAdManager from '../../Ads/IntAd';
import { CHAT_MESSAGES_PER_AD } from '../../Ads/adPolicy';
import { useLocalState } from '../../LocalGlobelStats';
import { safeCompressImage } from '../../Helper/safeCompressImage';
import { MAX_MESSAGE_LENGTH, capMessageText } from '../ChatHelper';
import { launchImageLibrary } from 'react-native-image-picker';
import RNFS from 'react-native-fs';
import { validateContent, containsLink, isAllowedLink } from '../../Helper/ContentModeration';
import { showMessage } from 'react-native-flash-message';
import { usePhotoEditor, EditableThumb } from '../../Helper/PhotoEditor';

const BUNNY_STORAGE_HOST = 'storage.bunnycdn.com';
const BUNNY_STORAGE_ZONE = 'post-gag';
const BUNNY_ACCESS_KEY = '1b7e1a85-dff7-4a98-ba701fc7f9b9-6542-46e2';
const BUNNY_CDN_BASE = 'https://pull-gag.b-cdn.net';

const base64ToBytes = (base64) => {
  if (!base64 || typeof base64 !== 'string') {
    throw new Error('Invalid base64 input');
  }

  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
  let str = base64.replace(/[\r\n]+/g, '');
  let output = [];

  let i = 0;
  while (i < str.length) {
    const enc1 = chars.indexOf(str.charAt(i++));
    const enc2 = chars.indexOf(str.charAt(i++));
    const enc3 = chars.indexOf(str.charAt(i++));
    const enc4 = chars.indexOf(str.charAt(i++));

    if (enc1 === -1 || enc2 === -1 || enc3 === -1 || enc4 === -1) {
      throw new Error('Invalid base64 character');
    }

    const chr1 = (enc1 << 2) | (enc2 >> 4);
    const chr2 = ((enc2 & 15) << 4) | (enc3 >> 2);
    const chr3 = ((enc3 & 3) << 6) | enc4;

    if (enc3 !== 64) {
      output.push(chr1, chr2);
    } else {
      output.push(chr1);
    }
    if (enc4 !== 64 && enc3 !== 64) {
      output.push(chr3);
    }
  }

  return Uint8Array.from(output);
};

// Input icons are ~26 x 32 pt with 7 pt between them; this makes each about
// 32 x 44 pt to tap without overlapping its neighbour or changing the look.
const ICON_HIT_SLOP = { top: 6, bottom: 6, left: 3, right: 3 };

const GroupMessageInput = ({
  onSend,
  isBanned,
  petModalVisible,
  setPetModalVisible,
  selectedFruits,
  setSelectedFruits,
  replyTo, // Message being replied to
  onCancelReply, // Callback to cancel reply
}) => {
  const [input, setInput] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [messageCount, setMessageCount] = useState(0);
  const [imageUris, setImageUris] = useState([]); // Array to hold up to 3 images
  const { openEditor, editorElement } = usePhotoEditor();

  const { localState } = useLocalState();
  const { theme, user, isAdmin, linksAllowed } = useGlobalState();
  const canBypassModeration = !!isAdmin || (!!user?.isModerator && !user?.isBabyMod);
  const isDark = theme === 'dark';
  const { t } = useTranslation();

  const styles = useMemo(() => getStyles(isDark), [isDark]);

  const uploadToBunny = useCallback(async (imagePath) => {
    try {
      // Handle both file:// and content:// URIs
      const localPath = imagePath.startsWith('file://') ? imagePath.replace('file://', '') : imagePath;
      const base64 = await RNFS.readFile(localPath, 'base64');
      const bytes = base64ToBytes(base64);
      const fileName = `chat_${Date.now()}_${Math.random().toString(36).substr(2, 9)}.jpg`;
      const remotePath = `chat/${fileName}`;

      const response = await fetch(`https://${BUNNY_STORAGE_HOST}/${BUNNY_STORAGE_ZONE}/${remotePath}`, {
        method: 'PUT',
        headers: {
          AccessKey: BUNNY_ACCESS_KEY,
          'Content-Type': 'image/jpeg',
        },
        body: bytes,
      });

      if (!response.ok) {
        throw new Error('Upload failed');
      }

      return `${BUNNY_CDN_BASE}/${remotePath}`;
    } catch (error) {
      console.error('Error uploading to BunnyCDN:', error);
      throw error;
    }
  }, []);

  const handlePickImage = useCallback(async () => {
    if (isBanned) return;

    // Calculate how many more images can be selected
    const currentCount = imageUris.length;
    const maxImages = 3;
    const remainingSlots = maxImages - currentCount;

    if (remainingSlots <= 0) {
      Alert.alert(t('chat.limit_reached'), t('chat.image_limit_reached'));
      return;
    }

    let response;
    try {
      response = await launchImageLibrary({
        mediaType: 'photo',
        selectionLimit: remainingSlots,
        quality: 0.8,
        maxWidth: 1920,
        maxHeight: 1920,
      });
    } catch (launchError) {
      console.warn('Image picker launch error:', launchError);
      return;
    }

    try {
      if (!response || response.didCancel) return;

      if (response.errorCode) {
        console.warn('ImagePicker error:', response.errorMessage);
        return;
      }

      const assets = response?.assets || [];
      if (assets.length > 0) {
        const MAX_SIZE_BYTES = 1024 * 1024; // 1 MB
        const validUris = [];
        const rejectedCount = [];

        for (const asset of assets) {
          if (!asset?.uri || typeof asset.uri !== 'string') continue;

          try {
            let fileSize = asset.fileSize || 0;

            if (!fileSize && asset.uri.startsWith('file://')) {
              try {
                const filePath = asset.uri.replace('file://', '');
                const fileInfo = await RNFS.stat(filePath);
                fileSize = fileInfo.size || 0;
              } catch (statError) {
                console.warn('RNFS.stat failed, will compress as fallback:', statError?.message);
                fileSize = MAX_SIZE_BYTES + 1;
              }
            } else if (!fileSize) {
              fileSize = MAX_SIZE_BYTES + 1;
            }

            if (fileSize > MAX_SIZE_BYTES) {
              const { uri: compressedUri } = await safeCompressImage(asset.uri, {
                maxWidth: 1024,
                quality: 0.7,
                returnableOutputType: 'uri',
              });
              validUris.push(compressedUri);
            } else {
              validUris.push(asset.uri);
            }
          } catch (error) {
            console.warn('Error processing image:', error);
            const { uri: compressedUri } = await safeCompressImage(asset.uri, {
              maxWidth: 1024,
              quality: 0.7,
              returnableOutputType: 'uri',
            });
            if (compressedUri) {
              validUris.push(compressedUri);
            } else {
              rejectedCount.push(asset.fileName || 'image');
            }
          }
        }

        if (rejectedCount.length > 0) {
          Alert.alert(
            t('chat.image_processing_failed_title'),
            t('chat.images_not_processed', { count: rejectedCount.length })
          );
        }

        if (validUris.length > 0) {
          setImageUris(prev => {
            const combined = [...prev, ...validUris];
            return combined.slice(0, maxImages);
          });
        }
      }
    } catch (callbackError) {
      console.warn('Image picker callback error:', callbackError);
    }
  }, [isBanned, imageUris.length, t]);

  const handleSend = useCallback(async () => {
    if (isSending) return;

    const textToSend = input.trim();
    const imagesToSend = Array.isArray(imageUris) && imageUris.length > 0 ? [...imageUris] : [];
    const fruitsToSend = Array.isArray(selectedFruits) ? selectedFruits : [];

    if (!textToSend && imagesToSend.length === 0 && fruitsToSend.length === 0) {
      return;
    }

    if (textToSend) {
      // If message contains a link, only allow YouTube and TikTok for everyone; block everything else
      // — unless an admin turned on "Links & emails in chat" (RTDB /links_allowed).
      if (containsLink(textToSend) && !isAllowedLink(textToSend) && !canBypassModeration && !linksAllowed) {
        showMessage({ message: t('chat.only_youtube_tiktok_links'), type: 'danger', duration: 3000 });
        return;
      }
      // Run other content checks (profanity, spam, etc.) — link check handled above
      const validation = validateContent(textToSend, { skipLinkCheck: true, skipAll: canBypassModeration });
      if (!validation.isValid) {
        showMessage({ message: validation.reason || t('chat.message_not_allowed'), type: 'danger', duration: 3000 });
        return;
      }
    }

    setIsSending(true);
    setInput('');
    setImageUris([]);
    if (setSelectedFruits && typeof setSelectedFruits === 'function') {
      setSelectedFruits([]);
    }

    setMessageCount((prevCount) => {
      const newCount = prevCount + 1;
      if (!localState?.isPro && newCount % CHAT_MESSAGES_PER_AD === CHAT_MESSAGES_PER_AD - 1) InterstitialAdManager.prepare();
      if (!localState?.isPro && newCount % CHAT_MESSAGES_PER_AD === 0) {
        // Show interstitial ad every CHAT_MESSAGES_PER_AD-th message for non-pro users
        InterstitialAdManager.showAd(() => { }, undefined, 'group_chat');
      }
      return newCount;
    });

    try {
      let imageUrls = [];

      // Upload all images in parallel
      if (imagesToSend.length > 0) {
        const uploadPromises = imagesToSend.map(uri => uploadToBunny(uri));
        imageUrls = await Promise.all(uploadPromises);
        // Filter out any failed uploads (null values)
        imageUrls = imageUrls.filter(url => url !== null);
      }

      // Send single image URL if only one, or array if multiple
      const imageUrlToSend = imageUrls.length === 1 ? imageUrls[0] : (imageUrls.length > 1 ? imageUrls : null);

      await onSend(textToSend, imageUrlToSend, fruitsToSend, replyTo);

      // Clear reply after successful send
      if (onCancelReply) {
        onCancelReply();
      }
    } catch (error) {
      console.error('Error sending message:', error);
      Alert.alert(t('chat.error'), t('chat.send_error'));
    } finally {
      setIsSending(false);
    }
  }, [
    t,
    input,
    imageUris,
    selectedFruits,
    isSending,
    onSend,
    setSelectedFruits,
    localState?.isPro,
    uploadToBunny,
    replyTo,
    onCancelReply,
  ]);

  const hasFruits = useMemo(
    () => Array.isArray(selectedFruits) && selectedFruits.length > 0,
    [selectedFruits]
  );

  const hasContent = useMemo(
    () => (input || '').trim().length > 0 || (Array.isArray(imageUris) && imageUris.length > 0) || hasFruits,
    [input, imageUris, hasFruits]
  );

  // Get reply preview text
  const getReplyPreview = (replyTo) => {
    if (!replyTo) return t('chat.deleted_message_placeholder');
    if (replyTo.text && replyTo.text.trim().length > 0) {
      return capMessageText(replyTo.text);
    }
    if (replyTo.imageUrl) {
      return t('chat.reply_preview_image');
    }
    if (replyTo.hasFruits || (Array.isArray(replyTo.fruits) && replyTo.fruits.length > 0)) {
      const count = replyTo.fruitsCount || (Array.isArray(replyTo.fruits) ? replyTo.fruits.length : 0);
      return count > 0 ? t('chat.reply_preview_items', { count }) : t('chat.reply_preview_items_none');
    }
    return t('chat.deleted_message_placeholder');
  };

  return (
    <View style={styles.inputWrapper}>
      {/* Reply context UI */}
      {replyTo && (
        <View style={[styles.replyContainer, {
          backgroundColor: isDark ? '#374151' : '#E5E7EB',
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
        }]}>
          <Text style={[styles.replyText, { color: isDark ? '#9CA3AF' : '#6B7280', flex: 1 }]} numberOfLines={1}>
            {t('chat.replying_to_text', { text: getReplyPreview(replyTo) })}
          </Text>
          <TouchableOpacity
            onPress={onCancelReply}
            style={styles.cancelReplyButton}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <Icon name="close" size={18} color={isDark ? '#9CA3AF' : '#6B7280'} />
          </TouchableOpacity>
        </View>
      )}
      <View style={styles.inputContainer}>
        {/* Pets drawer icon */}
        <TouchableOpacity
          style={[styles.sendButton, { marginRight: 3, paddingHorizontal: 3 }]}
          hitSlop={ICON_HIT_SLOP}
          onPress={() => {
            if (setPetModalVisible && typeof setPetModalVisible === 'function') {
              setPetModalVisible(true);
            }
          }}
          disabled={isSending || isBanned}
        >
          <Icon name="logo-octocat" size={20} color={isDark ? '#FFF' : '#000'} />
        </TouchableOpacity>

        {/* Attach image */}
        <TouchableOpacity
          style={[styles.sendButton, { marginRight: 3, paddingHorizontal: 3 }]}
          hitSlop={ICON_HIT_SLOP}
          onPress={handlePickImage}
          disabled={isSending || isBanned}
        >
          <Icon name="attach" size={20} color={isDark ? '#FFF' : '#000'} />
        </TouchableOpacity>

        <TextInput
          style={[styles.input, { color: isDark ? '#FFF' : '#000' }]}
          placeholder={t('chat.type_message')}
          placeholderTextColor="#888"
          value={input}
          onChangeText={setInput}
          maxLength={MAX_MESSAGE_LENGTH}
          multiline
          editable={!isBanned}
        />

        {/* Send */}
        <TouchableOpacity
          style={[
            styles.sendButton,
            {
              backgroundColor: hasContent && !isSending ? '#1E88E5' : config.colors.primary,
            },
          ]}
          onPress={handleSend}
          disabled={!hasContent || isSending || isBanned}
        >
          <Text style={styles.sendButtonText}>
            {isSending ? t('chat.sending') : t('chat.send')}
          </Text>
        </TouchableOpacity>
      </View>

      {/* Attached images indicator */}
      {Array.isArray(imageUris) && imageUris.length > 0 && (
        <View
          style={{
            paddingHorizontal: 10,
            paddingTop: 4,
            flexDirection: 'row',
            alignItems: 'center',
            flexWrap: 'wrap',
          }}
        >
          <Text style={{ color: isDark ? '#ccc' : '#555', fontSize: 12, marginRight: 8 }}>
            {t('chat.images_attached', { count: imageUris.length })}
          </Text>
          {imageUris.map((uri, index) => (
            <EditableThumb
              key={`${uri}-${index}`}
              uri={uri}
              isDark={isDark}
              onEdit={() => openEditor(uri, (edited) => setImageUris(prev => prev.map((u, i) => (i === index && u === uri ? edited : u))))}
              onRemove={() => setImageUris(prev => prev.filter((_, i) => i !== index))}
            />
          ))}
        </View>
      )}

      {/* Selected fruits indicator */}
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
            {t('chat.items_selected', { count: selectedFruits.length })}
          </Text>
          <TouchableOpacity
            onPress={() => {
              if (setSelectedFruits && typeof setSelectedFruits === 'function') {
                setSelectedFruits([]);
              }
            }}
            style={{ marginLeft: 8 }}
          >
            <Icon name="close-circle" size={18} color={isDark ? '#ccc' : '#555'} />
          </TouchableOpacity>
        </View>
      )}
      {editorElement}
    </View>
  );
};

export default React.memo(GroupMessageInput);

