// Header button for auto-translate (community and private chat headers).
//   - Pro: turns auto-translate on/off (MMKV localState.autoTranslate).
//   - Free: shows a small lock; tapping explains it is a Pro feature and
//     offers the Pro offer (tapping 🌐 on a message still works for free).
import React, { useSyncExternalStore } from 'react';
import { TouchableOpacity, View, Alert } from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { useLocalState } from '../../LocalGlobelStats';
import { showSuccessMessage } from '../../Helper/MessageHelper';
import config from '../../Helper/Environment';
import { getSettings, subscribeGlobal, openPaywall } from './translationStore';

const snapshot = () => `${getSettings().isPro ? 1 : 0}${getSettings().auto ? 1 : 0}`;

const AutoTranslateToggle = ({ color = config.colors.primary, size = 24, style }) => {
  const { t } = useTranslation();
  const { updateLocalState } = useLocalState();
  const s = useSyncExternalStore(subscribeGlobal, snapshot);
  const isPro = s[0] === '1';
  const on = isPro && s[1] === '1';

  const press = () => {
    if (!isPro) {
      Alert.alert(t('chat.tr.auto_pro_title'), t('chat.tr.auto_pro_body'), [
        { text: t('chat.tr.not_now'), style: 'cancel' },
        { text: t('chat.tr.go_pro'), onPress: openPaywall },
      ]);
      return;
    }
    updateLocalState('autoTranslate', !on);
    showSuccessMessage(t('chat.tr.auto_title'), on ? t('chat.tr.auto_off') : t('chat.tr.auto_on'));
  };

  return (
    <TouchableOpacity
      onPress={press}
      style={[{ padding: 8 }, style]}
      accessibilityRole="switch"
      accessibilityState={{ checked: on }}
      accessibilityLabel={t('chat.tr.auto_title')}
    >
      <View>
        <Icon name={on ? 'language' : 'language-outline'} size={size} color={color} />
        {!isPro && (
          <View style={{ position: 'absolute', right: -4, bottom: -2, backgroundColor: '#F59E0B', borderRadius: 7, padding: 1.5 }}>
            <Icon name="lock-closed" size={8} color="#fff" />
          </View>
        )}
      </View>
    </TouchableOpacity>
  );
};

export default AutoTranslateToggle;
