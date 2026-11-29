import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Image, TouchableOpacity, View, Text, Modal, FlatList, StyleSheet } from 'react-native';
import { setThemedNavBar } from '../Helper/systemNavBar';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import Icon from 'react-native-vector-icons/Ionicons';
import CalculatorTab, { CalcValuesSwitch, CALC_VIEW } from '../Homescreen/CalculatorTab';
import { subscribeCounterRequest } from '../CounterOffer/counterOffer';
import { subscribeCalcView, CALC_REQUEST } from '../Homescreen/calcRequests';
import ValueScreen from '../ValuesScreen/ValueScreen';

import { ChatStack } from '../ChatScreen/ChatNavigator';
import { TradeStack } from '../Trades/TradeNavigator';
import { useTranslation } from 'react-i18next';
import config from '../Helper/Environment';
import FontAwesome from 'react-native-vector-icons/FontAwesome6';
import { useGlobalState } from '../GlobelStats';
import { useLocalState } from '../LocalGlobelStats';
import DesignUploader from '../Design/DesignMainScreen';
import DesignStack from '../Design/DesignNavigation';
import HomeTabScreen from '../HomeTab/HomeTabScreen';
import { MoreStack } from '../More/MoreNavigator';
import { setAppLanguage, loadLanguage } from '../../i18n';
import { syncMyCosmetics, setCachedUsername, setCachedAvatar } from '../Helper/cosmeticsCache';
import { useNavigation } from '@react-navigation/native';
import { checkDailyStreak, syncReviewBadges } from '../ChatScreen/GroupChat/badgeUtils';
import InterstitialAdManager from '../Ads/IntAd';
import { NATURAL_BREAK } from '../Ads/adPolicy';

// Natural-break interstitial on a tab switch, gentle form (revenue LOG
// 2026-11-18, owner approved; removed 2026-11-04 by the "Ad diet"): the
// manager allows at most one per session (RTDB /natural_break_per_session),
// never on the first press, not in the first 2 min or a user's first 24 h,
// 3 min after any full-screen ad, never for Pro, and never waits for a fill,
// so the switch itself is never delayed. Pressing the already active tab
// (scroll-to-top) and entering Chat are not breaks.
const tabScreenListeners = ({ navigation, route }) => ({
  tabPress: () => {
    if (navigation.isFocused()) return;
    if (NATURAL_BREAK.EXCLUDED_TABS.includes(route.name)) return;
    InterstitialAdManager.showAtNaturalBreak(`tab:${route.name}`);
  },
});

const Tab = createBottomTabNavigator();
const HIDDEN_TAB = { display: 'none' };

// Glossy tab icons from scripts/tab-icons/make-icons.mjs: colour when selected, soft grey otherwise.
const TAB_IMAGES = {
  Home: [require('../../assets/tab-icons/home.png'), require('../../assets/tab-icons/home-off.png')],
  Calculator: [require('../../assets/tab-icons/calculator.png'), require('../../assets/tab-icons/calculator-off.png')],
  Trade: [require('../../assets/tab-icons/trade.png'), require('../../assets/tab-icons/trade-off.png')],
  Designs: [require('../../assets/tab-icons/feed.png'), require('../../assets/tab-icons/feed-off.png')],
  Chat: [require('../../assets/tab-icons/chat.png'), require('../../assets/tab-icons/chat-off.png')],
  More: [require('../../assets/tab-icons/more.png'), require('../../assets/tab-icons/more-off.png')],
};

const TabIcon = React.memo(({ routeName, iconName, color, size, focused }) => {
  const images = TAB_IMAGES[routeName];
  if (!images) {
    return <FontAwesome name={iconName} size={size} color={color} solid={focused} />;
  }
  return (
    <Image resizeMethod="resize"
      source={focused ? images[0] : images[1]}
      style={{ width: 26, height: 26, transform: [{ scale: focused ? 1.08 : 1 }] }}
      resizeMode="contain"
    />
  );
});


// ✅ PERF: Extracted TabBarButton to avoid recreating inline component on every render
// Accessibility (Apple audit #6): React Navigation's own button carries the tab
// role, selected state and label; this custom button has to pass them on so
// VoiceOver / TalkBack hear "Home, tab, selected".
const TabBarButton = React.memo(({ onPress, onLongPress, testID, accessibilityLabel, children, isSelected, isDarkMode, tabBarButtonStyles }) => (
  <TouchableOpacity
    onPress={onPress}
    onLongPress={onLongPress}
    testID={testID}
    accessibilityRole="tab"
    accessibilityState={{ selected: !!isSelected }}
    accessibilityLabel={accessibilityLabel}
    activeOpacity={0.9}
    style={{
      ...tabBarButtonStyles.base,
      backgroundColor: isSelected
        ? (isDarkMode ? tabBarButtonStyles.selected.dark : tabBarButtonStyles.selected.light)
        : 'transparent',
    }}
  >
    {children}
  </TouchableOpacity>
));

// Tab labels: 10 pt (was 9). 11 pt does not fit "Calculator" (and the longer
// es / fr / ru words) in a 60 dp tab on a 360 dp phone, so 10 is the size;
// adjustsFontSizeToFit shrinks only a word that still would not fit, instead
// of cutting it off with "…".
const TAB_LABEL_SIZE = 10;
// Label colours (contrast on the tab bar #f2f2f7 / #0f172a and on the
// selected pill #f3d0c7 / #5c4c49): inactive 4.83:1 / 6.96:1 (were #94a3b8
// 2.3:1, #64748b 3.6:1); selected 4.59:1 / 4.58:1 (were #FF6666 2.0:1 / 2.8:1).
const TAB_LABEL_INACTIVE = { light: '#5f6b7f', dark: '#94a3b8' };
const TAB_LABEL_SELECTED = { light: '#B42318', dark: '#FFADAD' };
const renderTabLabel = ({ color, children }) => (
  <Text
    numberOfLines={1}
    adjustsFontSizeToFit
    minimumFontScale={0.8}
    style={{ fontSize: TAB_LABEL_SIZE, fontWeight: 'bold', color, textAlign: 'center' }}
  >
    {children}
  </Text>
);

const MainTabs = React.memo(({ selectedTheme, chatFocused, setChatFocused, modalVisibleChatinfo, setModalVisibleChatinfo }) => {
  const { t, i18n } = useTranslation();
  const { isAdmin, user, theme, appdatabase, firestoreDB } = useGlobalState();
  const { localState } = useLocalState();
  const hideChatTab = !!localState?.hideChatTab;

  // 🔥 Daily login streak check + cosmetics sync (fire-and-forget)
  useEffect(() => {
    if (user?.id && appdatabase) {
      checkDailyStreak(appdatabase, user.id);
      syncMyCosmetics(appdatabase, user.id, true); // force=true on app start
      if (user.displayName) setCachedUsername(user.displayName);
      if (user.avatar) setCachedAvatar(user.avatar);
      // 🏅 One-time backfill of Reviewer/5-Star badges (MMKV-gated, fire-and-forget)
      if (firestoreDB) syncReviewBadges(appdatabase, firestoreDB, user.id);
    }
  }, [user?.id, appdatabase, firestoreDB]);

  // ── Set Android system navigation bar color to match theme ──
  useEffect(() => {
    setThemedNavBar(theme);
  }, [theme]);





  // ✅ Memoize icons object to avoid recreation
  const icons = useMemo(() => ({
    Home: ['house', 'house'],
    Calculator: ['calculator', 'calculator'],
    Stock: ['cart-shopping', 'cart-shopping'],
    Trade: ['handshake', 'handshake'],
    Chat: ['envelope', 'envelope'],
    Designs: ['house-chimney-crack', 'house-chimney-crack'],
    More: ['angles-right', 'angles-right'],
  }), []);

  const getTabIcon = useCallback((routeName, focused) => {
    return icons[routeName] ? (focused ? icons[routeName][0] : icons[routeName][1]) : 'alert-circle-outline';
  }, [icons]);

  // ✅ Memoize isDarkMode to avoid recalculation
  const isDarkMode = useMemo(() => theme === 'dark', [theme]);

  // ✅ Memoize headerRight component — only Admin trophy
  const headerRight = useCallback((navigation) => (
    <>
      {isAdmin && (
        <TouchableOpacity onPress={() => navigation.navigate('Admin')}>
          <Image resizeMethod="resize"
            source={require('../../assets/trophy.webp')}
            style={{ width: 20, height: 20, marginRight: 16 }}
          />
        </TouchableOpacity>
      )}
    </>
  ), [isAdmin]);





  // ✅ Memoize tabBarButton styles
  const tabBarButtonStyles = useMemo(() => ({
    selected: {
      dark: '#5c4c49',
      light: '#f3d0c7',
    },
    base: {
      flex: 1,
      borderRadius: 12,
      marginHorizontal: 4,
      marginVertical: 2,
      justifyContent: 'center',
      alignItems: 'center',
    },
  }), []);


  // ✅ PERF: Memoize screenOptions — prevents recreation on every render cycle
  const screenOptions = useCallback(({ route }) => ({
    tabBarIcon: ({ focused }) => (
      <TabIcon
        focused={focused}
        routeName={route.name}
        iconName={getTabIcon(route.name, focused)}
        color={focused ? config.colors.primary : (isDarkMode ? '#64748b' : '#94a3b8')}
        size={18}
      />
    ),
    tabBarButton: (props) => (
      <TabBarButton
        onPress={props.onPress}
        onLongPress={props.onLongPress}
        testID={props.testID}
        accessibilityLabel={props['aria-label'] || props.accessibilityLargeContentTitle}
        isSelected={props?.['aria-selected']}
        isDarkMode={isDarkMode}
        tabBarButtonStyles={tabBarButtonStyles}
      >
        {props.children}
      </TabBarButton>
    ),
    tabBarStyle: {
      backgroundColor: selectedTheme.colors.background,
      paddingTop: 4,
    },
    tabBarLabel: renderTabLabel,
    tabBarLabelStyle: {
      fontSize: TAB_LABEL_SIZE,
      fontWeight: 'bold',
    },
    tabBarActiveTintColor: isDarkMode ? TAB_LABEL_SELECTED.dark : TAB_LABEL_SELECTED.light,
    tabBarInactiveTintColor: isDarkMode ? TAB_LABEL_INACTIVE.dark : TAB_LABEL_INACTIVE.light,
    headerStyle: {
      backgroundColor: selectedTheme.colors.background,
    },
    headerTintColor: selectedTheme.colors.text,
    headerTitleStyle: { fontWeight: 'bold', fontSize: 24 },
    lazy: true, // ✅ PERF: Only mount tab screen when first visited
  }), [isDarkMode, selectedTheme, getTabIcon, tabBarButtonStyles]);

  // ✅ PERF: Memoize all tab children with useCallback to prevent remounting on tab switch
  const renderHome = useCallback(() => <HomeTabScreen selectedTheme={selectedTheme} />, [selectedTheme]);
  // Calculator | Values switch lives in the Calculator tab's header (CalculatorTab.jsx).
  const [calcView, setCalcView] = useState(CALC_VIEW.CALC);
  // A feed "Counter" lands on the calculator, never on Values.
  useEffect(() => subscribeCounterRequest(() => setCalcView(CALC_VIEW.CALC)), []);
  // Home quick actions: "Pet Values" lands on Values, "Scanner" on the calculator.
  useEffect(() => subscribeCalcView((kind) => setCalcView(kind === CALC_REQUEST.VALUES ? CALC_VIEW.VALUES : CALC_VIEW.CALC)), []);
  const renderCalculator = useCallback(() => <CalculatorTab view={calcView} selectedTheme={selectedTheme} />, [calcView, selectedTheme]);
  const renderTrade = useCallback(() => (
    <TradeStack
      selectedTheme={selectedTheme}
      setChatFocused={setChatFocused}
      modalVisibleChatinfo={modalVisibleChatinfo}
      setModalVisibleChatinfo={setModalVisibleChatinfo}
    />
  ), [selectedTheme, setChatFocused, modalVisibleChatinfo, setModalVisibleChatinfo]);
  const renderDesigns = useCallback(() => <DesignStack selectedTheme={selectedTheme} />, [selectedTheme]);
  const renderChat = useCallback(() => (
    <ChatStack
      selectedTheme={selectedTheme}
      setChatFocused={setChatFocused}
      modalVisibleChatinfo={modalVisibleChatinfo}
      setModalVisibleChatinfo={setModalVisibleChatinfo}
    />
  ), [selectedTheme, setChatFocused, modalVisibleChatinfo, setModalVisibleChatinfo]);
  const renderMore = useCallback(() => <MoreStack selectedTheme={selectedTheme} />, [selectedTheme]);

  return (
    <>
      <Tab.Navigator screenOptions={screenOptions} screenListeners={tabScreenListeners}>
        <Tab.Screen
          name="Home"
          options={({ navigation }) => ({
            title: t('tabs.home'),
            headerShown: false,
          })}
        >
          {renderHome}
        </Tab.Screen>

        <Tab.Screen
          name="Calculator"
          options={({ navigation }) => ({
            title: t('tabs.calculator'),
            headerTitleAlign: 'center',
            headerTitle: () => (
              <CalcValuesSwitch value={calcView} onChange={setCalcView} isDarkMode={isDarkMode} accent={config.colors.primary} />
            ),
            headerRight: () => headerRight(navigation),
          })}
        >
          {renderCalculator}
        </Tab.Screen>



        <Tab.Screen
          name="Trade"
          options={{
            headerShown: false,
            title: t('tabs.trade'), // Translation applied here
          }}
        >
          {renderTrade}
        </Tab.Screen>
        <Tab.Screen
          name="Designs"
          options={{
            title: t('tabs.feed'), // Translation applied here
            headerShown: false
          }}
        >
          {renderDesigns}
        </Tab.Screen>

        <Tab.Screen
          name="Chat"
          options={{
            headerShown: false,
            // Settings ▸ Privacy and chat ▸ "Show the Chat tab" (2026-11-27):
            // players who only want values can hide chat from their app.
            tabBarItemStyle: hideChatTab ? HIDDEN_TAB : undefined,
            title: t('tabs.chat'), // Translation applied here
            tabBarBadge: chatFocused ? "" : null,
            tabBarBadgeStyle: {
              maxWidth: 4,
              height: 8,
              borderRadius: 4,
              fontSize: 10,

              color: 'white',
            },
          }}
        >
          {renderChat}
        </Tab.Screen>


        <Tab.Screen
          name="More"
          options={{
            title: t('tabs.more'), // Translation applied here
            headerShown: false,
          }}
        >
          {renderMore}
        </Tab.Screen>

      </Tab.Navigator>
    </>
  );
});

export default MainTabs;
