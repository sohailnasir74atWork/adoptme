/**
 * UserBadgeRail — every badge a player wears, drawn once for all surfaces.
 *
 *   inline (chat rows, online list, post and trade cards, chat header):
 *     Pro icon, then every badge as an icon, never wrapping, and the one
 *     authority pill (Admin / Mod / JMD) last: it is the only one that keeps
 *     its label, because moderation trust has to be readable in chat. Pro and
 *     the icons are all drawn at `size` so the row reads evenly. The name
 *     next to it should have flexShrink: 1 so it ellipsizes instead of
 *     pushing the rail off-row.
 *
 *   full (profile drawer): every badge as a labelled pill, wrapping, squad
 *     from the first counted friend. Pro is left to the banner.
 *
 * Which badges and in what order: Code/Helper/badgeRail.js. Tapping a name
 * already opens the profile drawer, which is where the full set lives.
 *
 * 2026-10-31: a MOD can recolour a role badge (`user.badgeStyles[key]`,
 * drawn as a ring of that colour around the coin inline and as the pill
 * colour on the profile) and grant custom badges (`user.customBadges`,
 * 'custom:<id>' keys; definitions from the registry in
 * Code/Helper/customBadges.js, white mark on a circle of the badge colour).
 */

import React from 'react';
import { View, Text, Image, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';
import Icon from 'react-native-vector-icons/Ionicons';
import UserBadgePill, { CustomGlyph } from './UserBadgePill';
import SquadBadge from '../Squad/SquadBadge';
import { badgeKeysFor, inlineOrder, AUTHORITY } from './badgeRail';
import { useCustomBadges, resolveCustomBadge, isCustomKey, customIdOf } from './customBadges';

const PRO = require('../../assets/pro.png');
const VERIFIED = require('../../assets/verification.png');
const ROLE = {
  trusted: require('../../assets/role-badges/trusted.png'),
  cmsr_house: require('../../assets/role-badges/cmsr_house.png'),
  cmsr_art: require('../../assets/role-badges/cmsr_art.png'),
  helper: require('../../assets/role-badges/helper.png'),
};

// Per-theme colours for the labelled pills (full variant).
const TONES = {
  squad: {
    light: { bg: 'rgba(124,58,237,0.1)', border: 'rgba(124,58,237,0.25)', text: '#6d28d9' },
    dark: { bg: 'rgba(124,58,237,0.2)', border: 'rgba(167,139,250,0.4)', text: '#c4b5fd' },
  },
  verified: {
    light: { bg: 'rgba(14,165,233,0.1)', border: 'rgba(14,165,233,0.25)', text: '#0ea5e9' },
    dark: { bg: 'rgba(56,189,248,0.15)', border: 'rgba(56,189,248,0.3)', text: '#38bdf8' },
  },
};
const tone = (key, isDarkMode) => TONES[key][isDarkMode ? 'dark' : 'light'];

const Glyph = ({ k, user, size, custom }) => {
  if (k === 'squad') return <SquadBadge count={user.squadCount} size={size} />;
  if (custom) return <CustomGlyph image={custom.image} color={custom.color} size={size} />;
  const src = k === 'verified' ? VERIFIED : ROLE[k];
  if (!src) return null;
  const icon = <Image resizeMethod="resize" source={src} style={{ width: size, height: size }} resizeMode="contain" />;
  const tint = user.badgeStyles?.[k];
  if (!tint) return icon;
  // Recoloured role badge: the coin keeps its art, the ring shows the MOD's colour.
  return (
    <View style={{ width: size + 4, height: size + 4, borderRadius: (size + 4) / 2, backgroundColor: tint, alignItems: 'center', justifyContent: 'center' }}>
      {icon}
    </View>
  );
};

const SquadPill = ({ count, isDarkMode, t }) => {
  const c = tone('squad', isDarkMode);
  return (
    <View style={[styles.pill, { backgroundColor: c.bg, borderColor: c.border }]}>
      <SquadBadge count={count} size={14} />
      <Text style={[styles.pillText, { color: c.text }]}>{t('squad.pill', { count })}</Text>
    </View>
  );
};

const VerifiedPill = ({ isDarkMode, t }) => {
  const c = tone('verified', isDarkMode);
  return (
    <View style={[styles.pill, { backgroundColor: c.bg, borderColor: c.border }]}>
      <Icon name="checkmark-circle" size={10} color={c.text} />
      <Text style={[styles.pillTextLight, { color: c.text }]}>{t('profile.verified')}</Text>
    </View>
  );
};

/**
 * @param user     {isAdmin, isModerator, isBabyMod, isTrusted, isCMSR, isArtCMSR, isHelper,
 *                  isPro, robloxUsernameVerified, squadCount, badgeStyles, customBadges}
 * @param variant  'inline' | 'full'
 * @param size     inline icon size in px (Pro and every badge icon)
 * @param allowed  badge keys this surface may show (badgeRail.ORDER by default)
 * @param children extra pills appended after the badges (full variant)
 */
const UserBadgeRail = React.memo(({
  user, variant = 'inline', size = 14, isDarkMode = false, allowed, style, children, max,
}) => {
  const { t } = useTranslation();
  // Subscribes to the custom-badge registry so a renamed / recoloured /
  // deleted badge redraws without a reload.
  useCustomBadges();
  if (!user) return null;
  const full = variant === 'full';
  // A custom badge whose definition is unknown (deleted, or the registry has
  // not answered yet on a cold start) is left out rather than drawn blank.
  const customOf = (k) => (isCustomKey(k) ? resolveCustomBadge(customIdOf(k), user.customBadges?.[customIdOf(k)]) : null);
  const keys = badgeKeysFor(user, { allowed, squad: full ? 'any' : 'rank' })
    .filter((k) => !isCustomKey(k) || !!customOf(k));
  const shown = full ? keys : inlineOrder(keys);
  const showPro = !full && !!user.isPro;
  if (!showPro && shown.length === 0 && !children) return null;
  // One pill flashes: the first on the profile, the authority chip inline.
  // Icons never do.
  const glow = full ? shown[0] : shown.find((k) => AUTHORITY.includes(k));

  if (full) {
    return (
      <View style={[styles.full, style]}>
        {shown.map((k) => {
          if (k === 'squad') return <SquadPill key={k} count={user.squadCount} isDarkMode={isDarkMode} t={t} />;
          if (k === 'verified') return <VerifiedPill key={k} isDarkMode={isDarkMode} t={t} />;
          const custom = customOf(k);
          if (custom) return <UserBadgePill key={k} custom={custom} size="md" isDarkMode={isDarkMode} glow={glow === k} />;
          return <UserBadgePill key={k} type={k} color={user.badgeStyles?.[k]} size="md" isDarkMode={isDarkMode} glow={glow === k} />;
        })}
        {children}
      </View>
    );
  }

  // `max` (inline only): show the first N items (Pro counts as one), then "+M".
  // Used by the community chat rows (2026-11-27) so a name keeps one line.
  const room = max > 0 ? Math.max(0, max - (showPro ? 1 : 0)) : shown.length;
  const visible = shown.slice(0, room);
  const extra = shown.length - visible.length;
  return (
    <View style={[styles.inline, style]}>
      {showPro && <Image resizeMethod="resize" source={PRO} style={{ width: size, height: size }} resizeMode="contain" />}
      {visible.map((k) => (AUTHORITY.includes(k)
        ? <UserBadgePill key={k} type={k} size="sm" isDarkMode={isDarkMode} glow={glow === k} />
        : <Glyph key={k} k={k} user={user} size={size} custom={customOf(k)} />))}
      {extra > 0 && (
        <Text style={[styles.more, { color: isDarkMode ? '#94a3b8' : '#64748b' }]}>+{extra}</Text>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  inline: { flexDirection: 'row', alignItems: 'center', gap: 3, flexShrink: 0 },
  full: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 5 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  pillText: { fontSize: 9, fontWeight: '800' },
  pillTextLight: { fontSize: 9, fontWeight: '700' },
  more: { fontSize: 10, fontWeight: '800', marginLeft: 1 },
});

export default UserBadgeRail;
