// Language picker. Lived on the Home hero (flag button) until the simpler
// Home (2026-11-27); now opened from Settings ▸ Appearance ▸ Language.
import React from 'react';
import { Modal, Text, TouchableOpacity } from 'react-native';
import { useTranslation } from 'react-i18next';
import { setAppLanguage, loadLanguage, AVAILABLE_LANGUAGES } from '../../i18n';

export const currentLanguage = (code) => AVAILABLE_LANGUAGES.find((l) => l.code === code) || AVAILABLE_LANGUAGES[0];

const LanguagePickerModal = ({ visible, onClose, isDarkMode }) => {
  const { t, i18n } = useTranslation();

  const changeLanguage = async (langCode) => {
    await loadLanguage(langCode);
    await setAppLanguage(langCode);
    onClose();
  };

  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
      <TouchableOpacity
        style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', alignItems: 'center', padding: 24 }}
        activeOpacity={1}
        onPress={onClose}
      >
        <TouchableOpacity activeOpacity={1} style={{
          backgroundColor: isDarkMode ? '#1e293b' : '#fff',
          borderRadius: 20, padding: 20, width: '100%', maxWidth: 340,
        }}>
          <Text style={{ fontSize: 18, fontWeight: '800', color: isDarkMode ? '#f1f5f9' : '#111', marginBottom: 16, textAlign: 'center' }}>
            {t('home_tab.choose_language')}
          </Text>
          {AVAILABLE_LANGUAGES.map((lang) => {
            const isActive = i18n.language === lang.code;
            return (
              <TouchableOpacity
                key={lang.code}
                style={{
                  flexDirection: 'row', alignItems: 'center', paddingVertical: 11, paddingHorizontal: 14,
                  borderRadius: 12, marginBottom: 4,
                  backgroundColor: isActive ? (isDarkMode ? '#3B82F620' : '#EFF6FF') : 'transparent',
                }}
                onPress={() => changeLanguage(lang.code)}
              >
                <Text style={{ fontSize: 22, marginRight: 12 }}>{lang.flag}</Text>
                <Text style={{ fontSize: 14, fontWeight: isActive ? '800' : '500', color: isDarkMode ? '#f1f5f9' : '#111', flex: 1 }}>
                  {lang.name}
                </Text>
                {isActive && <Text style={{ fontSize: 14, color: '#3B82F6' }}>✓</Text>}
              </TouchableOpacity>
            );
          })}
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
  );
};

export default LanguagePickerModal;
