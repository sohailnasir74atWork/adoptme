/**
 * usePhotoEditor() + EditPhotoButton — how a picture flow plugs in the editor.
 *
 *   const { openEditor, editorElement } = usePhotoEditor();
 *   ...thumbnail...
 *   <EditPhotoButton onPress={() => openEditor(uri, (newUri) => replace(uri, newUri))} />
 *   ...
 *   {editorElement}
 *
 * Sending without editing is unchanged: the editor only opens from the button.
 */
import React, { useCallback, useState } from 'react';
import { TouchableOpacity, StyleSheet, View, Image } from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import PhotoEditorModal from './PhotoEditorModal';

export function usePhotoEditor(options = {}) {
  const [state, setState] = useState(null); // { uri, onDone }

  const openEditor = useCallback((uri, onDone) => {
    if (!uri) return;
    setState({ uri, onDone });
  }, []);

  const close = useCallback(() => setState(null), []);

  const handleDone = useCallback(
    (newUri) => {
      const cb = state?.onDone;
      const original = state?.uri;
      setState(null);
      if (cb && newUri && newUri !== original) cb(newUri);
    },
    [state],
  );

  const editorElement = (
    <PhotoEditorModal
      visible={!!state}
      uri={state?.uri}
      onCancel={close}
      onDone={handleDone}
      maxBytes={options.maxBytes}
      compressOptions={options.compressOptions}
    />
  );

  return { openEditor, editorElement };
}

/** Small pencil badge for a picture thumbnail (bottom-left corner). */
export function EditPhotoButton({ onPress, style, size = 13 }) {
  const { t } = useTranslation();
  return (
    <TouchableOpacity
      onPress={onPress}
      style={[styles.badge, style]}
      hitSlop={8}
      accessibilityLabel={t('photo_editor.edit')}
    >
      <Icon name="pencil" size={size} color="#fff" />
    </TouchableOpacity>
  );
}

/**
 * Small picture chip for chat inputs: tap the picture (pencil) to edit,
 * tap the x to remove it.
 */
export function EditableThumb({ uri, onEdit, onRemove, isDark }) {
  const { t } = useTranslation();
  return (
    <View style={styles.thumbWrap}>
      <TouchableOpacity onPress={onEdit} activeOpacity={0.8} accessibilityLabel={t('photo_editor.edit')}>
        <Image source={{ uri }} style={styles.thumb} resizeMethod="resize" />
        <View style={styles.thumbPen}>
          <Icon name="pencil" size={10} color="#fff" />
        </View>
      </TouchableOpacity>
      <TouchableOpacity onPress={onRemove} style={styles.thumbX} hitSlop={8}>
        <Icon name="close-circle" size={17} color={isDark ? '#ddd' : '#555'} />
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  thumbWrap: { marginLeft: 6, marginTop: 4 },
  thumb: { width: 38, height: 38, borderRadius: 6, backgroundColor: '#333' },
  thumbPen: {
    position: 'absolute',
    left: 2,
    bottom: 2,
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: 'rgba(30,136,229,0.95)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbX: { position: 'absolute', right: -7, top: -7, backgroundColor: 'transparent' },
  badge: {
    position: 'absolute',
    left: 3,
    bottom: 3,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(30,136,229,0.92)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#fff',
  },
});

export { PhotoEditorModal };
