import React from 'react';
import { getThemeColors } from '../../Helper/themeColors';
import { View, Text, TouchableOpacity } from 'react-native';
import BadgeManager from '../../Helper/BadgeManager';
import { nextStep, strikeAllowed, muteProblem, STEP_LABEL, MOD_MUTE_CHIPS, JMD_MUTE_CHIPS } from '../../Helper/modSteps';

const ProfileAdminActions = ({
  isAdmin, isDarkMode, isBanned, mergedUser,
  handleApplyStrike, handleMuteUser, handleUnbanUser,
  handlePromoteModerator, handleDemoteModerator,
  isBabyMod = false, isModerator = false, isStaff = true,
  canManageBabyMod = false, targetIsBabyMod = false,
  canManageModerator = false,
  handleMakeBabyMod, handleRemoveBabyMod,
  // Badges (Trusted / CMSR / Helper + colours + custom badges): one panel,
  // Code/Helper/BadgeManager.jsx. It writes RTDB itself and reports changes
  // back through onTargetChange so the drawer's merged user stays current.
  canManageBadges = false, badgeAllowed = true, targetSquad = 0, badgeMinSquad = 3,
  appdatabase, targetUid, userName, viewerUid, onTargetChange,
  canResetAvatar = false, targetHasAvatar = false, handleResetAvatar,
  handleDeleteUserData, deletingUser = false,
  canDeleteUser = false,
  canSanction = true, targetIsStaff = false,
  // "Rules for mods" (066): what was already done to this player (null while
  // loading), and the Warn / Ask-admin actions. See Helper/modSteps.js.
  steps = null, handleWarnUser, handleAskBan,
}) => {
  const c = getThemeColors(isDarkMode);
  const isBabyModOnly = isBabyMod && !isAdmin && !isModerator;
  // 2026-09-20: staff are off-limits to non-admins. Folded into the same flag
  // the strike/mute/unban blocks already test, so there is one condition to
  // reason about rather than two overlapping ones.
  // A user who only holds the Staff Access grant (Admin Dashboard) is not
  // staff: no strikes, no mute, no unban, no badges, no delete. They get
  // exactly two chips — Make/Remove Mod and Make/Remove Junior Mod.
  const grantOnly = !isStaff;
  const noSanctions = grantOnly || !canSanction;

  const bg = c.bg;
  const border = c.border;
  const dim = c.textMuted;

  const Chip = ({ label, color = '#6366f1', onPress, disabled = false, highlight = false }) => (
    <TouchableOpacity onPress={onPress} activeOpacity={0.7} disabled={disabled}
      style={{ paddingVertical: 5, paddingHorizontal: 10, borderRadius: 6, opacity: disabled ? 0.35 : 1,
        backgroundColor: color + (highlight ? '30' : '18'), borderWidth: highlight ? 2 : 1, borderColor: highlight ? color : color + '40' }}>
      <Text style={{ fontSize: 11, fontWeight: highlight ? '800' : '600', color }}>{highlight ? `→ ${label}` : label}</Text>
    </TouchableOpacity>
  );

  // Step by step (Rules for mods): warn → strike 1 → strike 2 → ask an admin.
  // Admins may do anything; MOD / JMD can't skip a step or mute before a warning.
  const strikeNow = steps?.strikeCount || 0;
  const step = steps ? nextStep(steps) : null;
  const warnFirst = !isAdmin && steps && muteProblem(5, { isAdmin, warn24h: steps.warn24h }) === 'warn_first';

  return (
    <View style={{ marginTop: 6, backgroundColor: bg, borderRadius: 12,
      borderWidth: 1, borderColor: border, marginBottom: 10, padding: 12 }}>

      <Text style={{ fontSize: 10, fontWeight: '700', color: dim,
        textTransform: 'uppercase', letterSpacing: 1, marginBottom: 10 }}>
        {isAdmin ? 'Admin' : isModerator ? 'Moderator' : grantOnly ? 'Staff Access' : 'Junior Mod'}
      </Text>

      {targetIsStaff && !canSanction && (
        <Text style={{ fontSize: 11, color: dim, marginBottom: 10, lineHeight: 16 }}>
          This user is a staff member. Only an admin can strike, mute or ban them.
        </Text>
      )}

      {!noSanctions && (
        <View style={{ marginBottom: 10 }}>
          <Text style={{ fontSize: 11, color: dim, lineHeight: 16 }}>
            {steps
              ? `Warnings (30 days): ${steps.warn30} · Current strike: ${strikeNow || 'none'}`
              : 'Loading this player’s history…'}
          </Text>
          {steps?.lastWarnReason ? (
            <Text style={{ fontSize: 11, color: dim, lineHeight: 16 }} numberOfLines={2}>
              Last warning: “{steps.lastWarnReason}”{steps.lastWarnBy ? ` by ${steps.lastWarnBy}` : ''}
            </Text>
          ) : null}
          {step && (
            <Text style={{ fontSize: 11, color: '#3b82f6', fontWeight: '700', marginTop: 2 }}>
              Next step: {STEP_LABEL[step]}
            </Text>
          )}
          {steps?.pendingBanRequest && (
            <Text style={{ fontSize: 11, color: '#f59e0b', fontWeight: '700', marginTop: 2 }}>
              A ban request is waiting for an admin.
            </Text>
          )}
        </View>
      )}

      {!noSanctions && handleWarnUser && (
        <View style={{ marginBottom: 10 }}>
          <Text style={{ fontSize: 10, color: dim, fontWeight: '600', marginBottom: 6 }}>Warn (the player sees it once)</Text>
          <View style={{ flexDirection: 'row', gap: 6 }}>
            <Chip label="Warn" color="#0ea5e9" onPress={handleWarnUser} highlight={step === 'warn'} />
          </View>
        </View>
      )}

      {!isBabyModOnly && !noSanctions && (
        <View style={{ marginBottom: 10 }}>
          <Text style={{ fontSize: 10, color: dim, fontWeight: '600', marginBottom: 6 }}>Strikes</Text>
          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
            <Chip label="Strike 1" color="#f97316" onPress={() => handleApplyStrike(1)}
              disabled={!strikeAllowed(1, { isAdmin, strikeCount: strikeNow })} highlight={step === 'strike1'} />
            <Chip label="Strike 2" color="#ef4444" onPress={() => handleApplyStrike(2)}
              disabled={!strikeAllowed(2, { isAdmin, strikeCount: strikeNow })} highlight={step === 'strike2'} />
            {isAdmin && <Chip label="Strike 3" color="#dc2626" onPress={() => handleApplyStrike(3)} />}
          </View>
        </View>
      )}

      {/* Permanent ban = admin only. MOD / JMD ask an admin, with proof. */}
      {!isAdmin && !noSanctions && handleAskBan && (
        <View style={{ marginBottom: 10 }}>
          <Chip label="Ask admin for permanent ban" color="#dc2626" onPress={handleAskBan}
            disabled={!!steps?.pendingBanRequest} highlight={step === 'ban_request'} />
        </View>
      )}

      {!noSanctions && (
      <View style={{ marginBottom: 10 }}>
        <Text style={{ fontSize: 10, color: dim, fontWeight: '600', marginBottom: 6 }}>
          Mute (max 2h){warnFirst ? ' — warn first: no warning in the last 24 h' : ''}
        </Text>
        <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
          {(isBabyModOnly ? JMD_MUTE_CHIPS : MOD_MUTE_CHIPS).map(m => (
            <Chip key={m} label={m >= 60 ? `${m/60}h` : `${m}m`} color="#7c3aed" onPress={() => handleMuteUser(m)}
              disabled={!!warnFirst} />
          ))}
        </View>
      </View>
      )}

      {!noSanctions && <View style={{ height: 1, backgroundColor: border, marginBottom: 10 }} />}

      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        {!isBabyModOnly && !noSanctions && isBanned && (
          <Chip label="Unban" color="#10b981" onPress={handleUnbanUser} />
        )}
        {/* MOD / JMD: elected (Elections screen), or appointed right here by an
            admin or by a user listed in Admin Dashboard → Staff Access — no
            squad / age / record bar applies. Shown to grant-only users too:
            appointing is the point of the grant, so these are the staff
            actions that survive the `grantOnly` suppression above. */}
        {canManageModerator && (
          <Chip
            label={mergedUser?.isModerator ? 'Remove Mod' : 'Make Mod'}
            color={mergedUser?.isModerator ? '#f59e0b' : '#3b82f6'}
            onPress={mergedUser?.isModerator ? handleDemoteModerator : handlePromoteModerator}
          />
        )}
        {/* A sitting MOD is above JMD, so "Make Junior Mod" is not offered for one. */}
        {canManageBabyMod && (targetIsBabyMod || !mergedUser?.isModerator) && (
          <Chip
            label={targetIsBabyMod ? 'Remove Junior Mod' : 'Make Junior Mod'}
            color={targetIsBabyMod ? '#f59e0b' : '#3b82f6'}
            onPress={targetIsBabyMod ? handleRemoveBabyMod : handleMakeBabyMod}
          />
        )}
        {/* Only offered when there's a custom avatar to clear — resetting a
            user who already shows the default would be a no-op. */}
        {canResetAvatar && targetHasAvatar && handleResetAvatar && (
          <Chip
            label="Reset Avatar"
            color="#ef4444"
            onPress={handleResetAvatar}
          />
        )}
      </View>

      {/* Badges: worn list with colours, add (role or custom, max 3), create custom. */}
      {canManageBadges && targetUid && (
        <View style={{ marginTop: 12 }}>
          <View style={{ height: 1, backgroundColor: border, marginBottom: 10 }} />
          <BadgeManager
            appdatabase={appdatabase}
            targetUid={targetUid}
            userName={userName}
            target={mergedUser}
            viewerUid={viewerUid}
            canGrant={badgeAllowed}
            targetSquad={targetSquad}
            badgeMinSquad={badgeMinSquad}
            onTargetChange={onTargetChange}
            isDarkMode={isDarkMode}
          />
        </View>
      )}

      {/* Delete User Data — admins + owner UID */}
      {canDeleteUser && handleDeleteUserData && (
        <>
          <View style={{ height: 1, backgroundColor: border, marginTop: 10, marginBottom: 10 }} />
          <TouchableOpacity
            onPress={handleDeleteUserData}
            disabled={deletingUser}
            activeOpacity={0.7}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              paddingVertical: 10,
              borderRadius: 8,
              backgroundColor: '#dc262618',
              borderWidth: 1,
              borderColor: '#dc262640',
              opacity: deletingUser ? 0.5 : 1,
            }}
          >
            {deletingUser ? (
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#dc2626' }}>Deleting...</Text>
            ) : (
              <>
                <Text style={{ fontSize: 14 }}>🗑️</Text>
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#dc2626' }}>Delete This User</Text>
              </>
            )}
          </TouchableOpacity>
        </>
      )}
    </View>
  );
};

export default React.memo(ProfileAdminActions);
