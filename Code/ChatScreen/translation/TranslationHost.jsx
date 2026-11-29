// Mounted ONCE at the app root (App.js), so every TranslatableText — chats,
// profile reviews, the staff screens — works on any screen. It
//   1. pushes the player's settings into translationStore: Pro, auto-translate
//      on/off (MMKV localState.autoTranslate, default on) and the reader
//      language (the app language, region dropped: es-ES → es);
//   2. opens the Pro offer when a bubble or the header switch asks for it;
//   3. holds the free-translation limit sheet (watch an ad for 25 more,
//      TranslateLimitSheet, 2026-11-29).
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocalState } from '../../LocalGlobelStats';
import SubscriptionScreen from '../../SettingScreen/OfferWall';
import { setSettings, subscribeGlobal, getPaywallRequests } from './translationStore';
import TranslateLimitSheet from './TranslateLimitSheet';

export function useTranslationSettings() {
  const { localState } = useLocalState();
  const { i18n } = useTranslation();
  const isPro = localState?.isPro === true;
  const auto = localState?.autoTranslate !== false;
  const lang = String(i18n.language || 'en').split('-')[0].toLowerCase();
  useEffect(() => { setSettings({ isPro, auto, lang }); }, [isPro, auto, lang]);
}

const TranslationHost = () => {
  useTranslationSettings();
  const requests = useSyncExternalStore(subscribeGlobal, getPaywallRequests);
  const seen = useRef(requests);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (requests !== seen.current) {
      seen.current = requests;
      setOpen(true);
    }
  }, [requests]);

  return (
    <>
      <TranslateLimitSheet />
      {open ? (
        <SubscriptionScreen trigger="chat_translate" visible={open} onClose={() => setOpen(false)} track="Chat" />
      ) : null}
    </>
  );
};

export default TranslationHost;
