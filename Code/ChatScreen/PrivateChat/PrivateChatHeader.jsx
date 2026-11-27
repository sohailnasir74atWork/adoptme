import React, { useEffect, useMemo, useState, useCallback } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Alert } from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import config from '../../Helper/Environment';
import AutoTranslateToggle from '../translation/AutoTranslateToggle';
import { useLocalState } from '../../LocalGlobelStats';
import { useTranslation } from 'react-i18next';
import { useOnlineStatus } from '../utils';
import { showSuccessMessage } from '../../Helper/MessageHelper';
import Clipboard from '@react-native-clipboard/clipboard';
import { useHaptic } from '../../Helper/HepticFeedBack';
import { useGlobalState } from '../../GlobelStats';
import { ref, get, set } from '@react-native-firebase/database';
import { getRoblox, getRoles, getCosmetics } from '../../Supabase/userBackend';
import { getCachedProfile, getRoleOverride } from '../../Helper/profileCache';
import { getThemeColors } from '../../Helper/themeColors';
import UserBadgeRail from '../../Helper/UserBadgeRail';
import FramedAvatar from '../GroupChat/FramedAvatar';

// Partner roles / Pro / Roblox link, per uid, for this app session. These
// change rarely; 10 minutes keeps a role change visible within one sitting.
const HEADER_CACHE_TTL_MS = 10 * 60 * 1000;
const headerUserCache = new Map(); // uid -> { data, at }

const Badge = ({ icon, label, color }) => (
  <View style={[styles.badge, { backgroundColor: color }]}>
    <Icon name={icon} size={9} color="#fff" />
    <Text style={styles.badgeText}>{label}</Text>
  </View>
);

const PrivateChatHeader = React.memo(({ selectedUser, selectedTheme, bannedUsers, isDrawerVisible, setIsDrawerVisible }) => {
  const { updateLocalState } = useLocalState();
  const { t } = useTranslation();
  const { triggerHapticFeedback } = useHaptic();
  const { appdatabase, user, theme } = useGlobalState();
  const isDarkMode = theme === 'dark';
  const c = getThemeColors(isDarkMode);

  const selectedUserId = selectedUser?.senderId || selectedUser?.id || null;

  // ✅ State for fetched user data (roblox username, etc.)
  const [userData, setUserData] = useState(null);

  // ✅ Memoize copyToClipboard
  const copyToClipboard = useCallback((code) => {
    if (!code || typeof code !== 'string') return;
    triggerHapticFeedback('impactLight');
    Clipboard.setString(code);
    showSuccessMessage(t("value.copy"), t('chat.copied_clipboard'));
  }, [triggerHapticFeedback, t]);

  // Fetch the partner's roles / Pro / Roblox link. Always: a trade card
  // passes robloxUsername in the route but never the roles, so skipping the
  // fetch when Roblox is present left trade DMs with no badges at all.
  useEffect(() => {
    const selectedUserId = selectedUser?.senderId || selectedUser?.id;
    if (!selectedUserId || !appdatabase) return;

    let isMounted = true;

    // Reopening the same chat reuses the last answer instead of three more
    // Supabase reads queued in front of the message load.
    const hit = headerUserCache.get(selectedUserId);
    if (hit && Date.now() - hit.at < HEADER_CACHE_TTL_MS) {
      setUserData(hit.data);
      return () => { isMounted = false; };
    }

    const fetchUserData = async () => {
      try {
        // profileFrame comes from profileCache (warmed by any prior
        // chat/drawer interaction with this user). Skipping the RTDB read
        // saves a read per chat open; cold cache degrades gracefully
        // (no frame until cache warms).
        const cached = getCachedProfile(selectedUserId);
        const [rolesRow, cosmeticsRow, robloxRow] = await Promise.all([
          getRoles(selectedUserId).catch(() => null),
          getCosmetics(selectedUserId).catch(() => null),
          getRoblox(selectedUserId).catch(() => null),
        ]);

        if (!isMounted) return;

        // Selective RTDB fallback — only fields whose Supabase table came back null.
        const missing = [];
        // RTDB stores admin under `admin` (legacy name); Supabase exposes it
        // as `isAdmin` via fromRolesRow. Use the correct RTDB leaf name in
        // the fallback so admin pills don't silently miss when the mirror
        // row is stale.
        if (!rolesRow)     missing.push('admin', 'isModerator', 'isBabyMod', 'isTrusted', 'isCMSR', 'isArtCMSR', 'isHelper');
        if (!cosmeticsRow) missing.push('isPro');
        if (!robloxRow)    missing.push('robloxUsername', 'robloxUserId', 'robloxUsernameVerified');
        let fb = null;
        if (missing.length > 0) {
          const snaps = await Promise.all(
            missing.map((p) => get(ref(appdatabase, `users/${selectedUserId}/${p}`)).catch(() => null))
          );
          if (!isMounted) return;
          fb = {};
          missing.forEach((p, i) => { if (snaps[i] && snaps[i].exists()) fb[p] = snaps[i].val(); });
        }

        const data = {
          robloxUsername:         robloxRow?.robloxUsername         ?? fb?.robloxUsername         ?? null,
          robloxUserId:           robloxRow?.robloxUserId           ?? fb?.robloxUserId           ?? null,
          robloxUsernameVerified: !!(robloxRow?.robloxUsernameVerified ?? fb?.robloxUsernameVerified),
          isPro:                  !!(cosmeticsRow?.isPro            ?? fb?.isPro),
          isAdmin:                !!(rolesRow?.isAdmin              ?? fb?.admin),
          isModerator:            !!(rolesRow?.isModerator          ?? fb?.isModerator),
          isBabyMod:              !!(rolesRow?.isBabyMod            ?? fb?.isBabyMod),
          isTrusted:              !!(rolesRow?.isTrusted            ?? fb?.isTrusted),
          isCMSR:                 !!(rolesRow?.isCMSR               ?? fb?.isCMSR),
          isArtCMSR:              !!(rolesRow?.isArtCMSR            ?? fb?.isArtCMSR),
          isHelper:               !!(rolesRow?.isHelper             ?? fb?.isHelper),
          squadCount:             Number(cosmeticsRow?.squadCount) || 0,
          profileFrame:           cached?.profileFrame ?? null,
          // Badge colours + custom badges: the 060 columns when the mirror has
          // them, else whatever profileCache already resolved (no extra read).
          badgeStyles:            rolesRow?.badgeStyles !== undefined ? (rolesRow.badgeStyles || null) : (cached?.badgeStyles ?? null),
          customBadges:           rolesRow?.customBadges !== undefined ? (rolesRow.customBadges || null) : (cached?.customBadges ?? null),
        };
        headerUserCache.set(selectedUserId, { data, at: Date.now() });
        if (!isMounted) return; // a reply for a player we already left
        setUserData(data);
      } catch (error) {
        console.error('Error fetching user data in PrivateChatHeader:', error);
        if (isMounted) setUserData(null);
      }
    };

    fetchUserData();

    return () => {
      isMounted = false;
    };
  }, [selectedUser?.senderId, selectedUser?.id, appdatabase]);

  // ✅ Merge selectedUser with fetched userData
  const mergedUser = useMemo(() => {
    if (!userData) return selectedUser;
    const roleOv = getRoleOverride(selectedUserId);
    return {
      ...selectedUser,
      robloxUsername: selectedUser?.robloxUsername || userData.robloxUsername,
      robloxUserId: selectedUser?.robloxUserId || userData.robloxUserId,
      robloxUsernameVerified: selectedUser?.robloxUsernameVerified !== undefined
        ? selectedUser.robloxUsernameVerified
        : userData.robloxUsernameVerified,
      isPro: selectedUser?.isPro !== undefined ? selectedUser.isPro : userData.isPro,
      // Roles: the fresh read wins over whatever the route carried (often a
      // flag frozen into an old message), as in BottomDrawer. A role granted
      // or revoked this session (getRoleOverride) wins over both.
      isAdmin: roleOv?.isAdmin ?? userData.isAdmin ?? selectedUser?.isAdmin ?? false,
      isModerator: roleOv?.isModerator ?? userData.isModerator ?? selectedUser?.isModerator ?? false,
      isBabyMod: roleOv?.isBabyMod ?? userData.isBabyMod ?? selectedUser?.isBabyMod ?? false,
      isTrusted: userData.isTrusted ?? selectedUser?.isTrusted ?? false,
      isCMSR: userData.isCMSR ?? selectedUser?.isCMSR ?? false,
      isArtCMSR: userData.isArtCMSR ?? selectedUser?.isArtCMSR ?? false,
      isHelper: userData.isHelper ?? selectedUser?.isHelper ?? false,
      squadCount: userData.squadCount ?? selectedUser?.squadCount ?? 0,
      profileFrame: selectedUser?.profileFrame || userData.profileFrame || null,
      badgeStyles: roleOv?.badgeStyles ?? userData.badgeStyles ?? null,
      customBadges: roleOv?.customBadges ?? userData.customBadges ?? null,
    };
  }, [selectedUser, userData, selectedUserId]);

  // ✅ Memoize avatarUri and userName
  // Prefer the freshest identity from profileCache (user_identity mirror,
  // warmed by the inbox / group chat) over the name/avatar frozen into the
  // navigation params — otherwise opening a chat from a stale inbox row would
  // keep showing the partner's old name/avatar. `userData` is in the deps so
  // this recomputes once the header's async fetch resolves (cache is warm by
  // then). Cache normalises a missing name to 'Anonymous', so treat that as
  // "no real value" and fall back to the passed-in value.
  const avatarUri = useMemo(() => {
    const cached = getCachedProfile(selectedUserId);
    return cached?.avatar || mergedUser?.avatar || 'https://bloxfruitscalc.com/wp-content/uploads/2025/display-pic.png';
  }, [mergedUser?.avatar, selectedUserId]);

  const userName = useMemo(() => {
    const cached = getCachedProfile(selectedUserId);
    const cachedName = cached?.displayName && cached.displayName !== 'Anonymous' ? cached.displayName : null;
    return cachedName || mergedUser?.sender || t('chat.user');
  }, [mergedUser?.sender, selectedUserId, t]);

  const isOnline = useOnlineStatus(selectedUserId);

  // ✅ Check if user is banned with array validation
  const isBanned = useMemo(() => {
    const selectedUserId = mergedUser?.senderId || mergedUser?.id;
    if (!selectedUserId) return false;
    const banned = Array.isArray(bannedUsers) ? bannedUsers : [];
    return banned.includes(selectedUserId);
  }, [bannedUsers, mergedUser?.senderId, mergedUser?.id]);

  // ✅ Memoize handleBanToggle
  const handleBanToggle = useCallback(async () => {
    const selectedUserId = mergedUser?.senderId || mergedUser?.id;
    if (!selectedUserId) {
      console.warn('Invalid user ID for ban toggle');
      return;
    }

    const action = !isBanned ? t('chat.block_action') : t('chat.unblock_action');
    Alert.alert(
      `${action}`,
      !isBanned ? t('profile.block_confirm', { name: userName }) : t('profile.unblock_confirm', { name: userName }),
      [
        { text: t("chat.cancel"), style: 'cancel' },
        {
          text: action,
          style: 'destructive',
          onPress: async () => {
            try {
              const currentBanned = Array.isArray(bannedUsers) ? bannedUsers : [];
              let updatedBannedUsers;

              if (isBanned) {
                updatedBannedUsers = currentBanned.filter(id => id !== selectedUserId);
              } else {
                updatedBannedUsers = [...currentBanned, selectedUserId];
              }

              if (updateLocalState && typeof updateLocalState === 'function') {
                await updateLocalState('bannedUsers', updatedBannedUsers);
              }

              if (user?.id && appdatabase) {
                const blockedRef = ref(appdatabase, `users/${user.id}/blocked_users/${selectedUserId}`);
                if (isBanned) {
                  await set(blockedRef, null);
                } else {
                  await set(blockedRef, true);
                }
              }
            } catch (error) {
              console.error('Error toggling ban status:', error);
            }
          },
        },
      ]
    );
  }, [isBanned, bannedUsers, mergedUser?.senderId, mergedUser?.id, userName, t, updateLocalState]);

  // ✅ Memoize drawer open handler
  const handleOpenDrawer = useCallback(() => {
    if (setIsDrawerVisible && typeof setIsDrawerVisible === 'function') {
      setIsDrawerVisible(true);
    }
  }, [setIsDrawerVisible]);

  return (
    <View style={styles.container}>
      {/* Avatar with online indicator */}
      <TouchableOpacity onPress={handleOpenDrawer} activeOpacity={0.7}>
        <FramedAvatar
          avatarUri={avatarUri}
          // Frame reads from the shared profileCache (user_cosmetics mirror),
          // the same source the inbox and group list use — so a user's frame
          // renders consistently everywhere instead of only where a live RTDB
          // read happened. Cache is warmed by the inbox / group chat before
          // navigation; falls back to the frame in mergedUser if one was
          // passed through the route.
          frame={getCachedProfile(selectedUserId)?.profileFrame || mergedUser?.profileFrame || null}
          isDarkMode={isDarkMode}
          avatarSize={32}
          isOnline={isOnline}
          forceDetail
        />
      </TouchableOpacity>

      {/* Name + badges + status */}
      <TouchableOpacity style={styles.infoContainer} onPress={handleOpenDrawer} activeOpacity={0.7}>
        {/* Top row: name + badge rail */}
        <View style={styles.nameRow}>
          <Text style={[styles.userName, { color: c.text }]} numberOfLines={1}>
            {userName}
          </Text>

          <UserBadgeRail user={mergedUser} isDarkMode={isDarkMode} />

          <TouchableOpacity
            onPress={() => copyToClipboard(userName)}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            style={styles.copyBtn}
          >
            <Icon name="copy-outline" size={13} color={c.textSecondary} />
          </TouchableOpacity>
        </View>

        {/* Bottom row: online status */}
        <View style={styles.metaRow}>
          <Text style={[styles.statusText, { color: isOnline ? '#22c55e' : c.textMuted }]}>
            {isOnline ? t('chat.online') : t('chat.offline')}
          </Text>

        </View>
      </TouchableOpacity>

      {/* 🌐 Auto-translate: Pro switch, free sees the Pro offer (2026-11-27). */}
      <AutoTranslateToggle size={20} color={config.colors.primary} style={{ paddingHorizontal: 6 }} />

      {/* Block/Unblock button */}
      <TouchableOpacity
        onPress={handleBanToggle}
        activeOpacity={0.6}
        style={[
          styles.actionBtn,
          { backgroundColor: isBanned ? 'rgba(34,197,94,0.1)' : 'rgba(239,68,68,0.08)' },
        ]}
        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
      >
        <Icon
          name={isBanned ? 'shield-checkmark-outline' : 'ban-outline'}
          size={18}
          color={isBanned ? '#22c55e' : '#ef4444'}
        />
      </TouchableOpacity>
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 2,
    gap: 8,
  },
  avatarWrapper: {
    position: 'relative',
  },
  avatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
  },
  onlineDot: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 1.5,
    borderColor: '#0f172a',
  },
  onlineDotGlow: {
    shadowColor: '#22c55e',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.6,
    shadowRadius: 3,
    elevation: 3,
  },
  infoContainer: {
    flex: 1,
    justifyContent: 'center',
    gap: 1,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  userName: {
    fontSize: 15,
    fontWeight: '700',
    flexShrink: 1,
    letterSpacing: -0.2,
  },
  inlineIcon: {
    width: 11,
    height: 11,
  },
  copyBtn: {
    padding: 2,
    marginLeft: 1,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexWrap: 'wrap',
  },
  statusText: {
    fontSize: 11,
    fontWeight: '500',
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 5,
    gap: 2,
  },
  badgeText: {
    color: '#fff',
    fontSize: 9,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.2,
  },
  actionBtn: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export default PrivateChatHeader;
