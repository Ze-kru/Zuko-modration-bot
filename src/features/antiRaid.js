'use strict';

const { PermissionFlagsBits: P, ChannelType } = require('discord.js');
const DB = require('../../db');
const { logInfo, logWarn, logError } = require('../logger');
const { fmtDuration, getEmoji, getEmbedColor, isOwner, parseDuration } = require('../utils');
const { v2ModPanel, v2Notice, replyV2, sendV2 } = require('../v2');
const { logActionCase } = require('./logging');

const DEFAULT_THRESHOLD = 15;
const DEFAULT_WINDOW_MS = 10_000;
const DEFAULT_RAID_DURATION_MS = 180_000; // 3m

// guildId -> [{ memberId, tag, ts }]
const joinBuckets = new Map();
// guildId -> { activeUntil, reason, punishment, lockedChannelIds: string[], expiresTimer, lastAlertAt, suppressedCount }
const raidStates = new Map();
// Set of `${guildId}:${userId}` currently being processed to avoid duplicate punishments
const activeJoinActions = new Set();

function getAntiRaidSettings(cfg) {
  return {
    enabled: cfg?.antiraid_enabled === true,
    threshold: Math.max(3, Math.min(100, Number(cfg?.antiraid_threshold) || DEFAULT_THRESHOLD)),
    windowMs: Math.max(3_000, Math.min(120_000, Number(cfg?.antiraid_window_ms) || DEFAULT_WINDOW_MS)),
    punishment: ['none', 'kick', 'ban', 'lockdown'].includes(cfg?.antiraid_punishment) ? cfg.antiraid_punishment : 'kick',
    raidDurationMs: Math.max(30_000, Math.min(3_600_000, Number(cfg?.antiraid_duration_ms) || DEFAULT_RAID_DURATION_MS)),
    minAccountAgeDays: Math.max(0, Math.min(365, Number(cfg?.antiraid_min_age_days) || 0)),
    newAccountAction: ['none', 'kick', 'ban'].includes(cfg?.antiraid_age_action) ? cfg.antiraid_age_action : 'kick',
    kickNoAvatar: cfg?.antiraid_no_avatar === true,
    dmOwner: cfg?.antiraid_dm_owner !== false,
    logChannelId: cfg?.antiraid_log_channel_id || cfg?.antinuke_log_channel_id || cfg?.logs_actions_channel_id || null,
    whitelistIds: Array.isArray(cfg?.antiraid_whitelist_ids) ? cfg.antiraid_whitelist_ids : [],
  };
}

function isAntiRaidExempt(guild, memberId, cfg = null) {
  if (!guild || !memberId) return true;
  if (memberId === guild.client?.user?.id) return true;
  if (memberId === guild.ownerId) return true;
  if (isOwner(memberId)) return true;
  const s = getAntiRaidSettings(cfg || DB.getConfig(guild.id));
  return s.whitelistIds.includes(memberId);
}

function isAntiRaidActive(guildId) {
  const st = raidStates.get(guildId);
  if (!st) return false;
  if (st.activeUntil && Date.now() > st.activeUntil) {
    return false;
  }
  return true;
}

function getRaidState(guildId) {
  return raidStates.get(guildId) || null;
}

function resetAntiRaidTracker(guildId = null) {
  if (!guildId) {
    joinBuckets.clear();
    for (const st of raidStates.values()) {
      if (st?.expiresTimer) clearTimeout(st.expiresTimer);
    }
    raidStates.clear();
    activeJoinActions.clear();
    return;
  }
  joinBuckets.delete(guildId);
  const st = raidStates.get(guildId);
  if (st?.expiresTimer) clearTimeout(st.expiresTimer);
  raidStates.delete(guildId);
}

async function lockPublicChannelsForRaid(guild, reason) {
  const lockedIds = [];
  const everyone = guild.roles.everyone;
  const textChannels = guild.channels.cache.filter(
    ch => (ch.type === ChannelType.GuildText || ch.type === ChannelType.GuildAnnouncement)
      && ch.permissionsFor(guild.members.me)?.has(P.ManageChannels)
  );
  for (const ch of textChannels.values()) {
    const overwrite = ch.permissionOverwrites.cache.get(everyone.id);
    // Only lock channels where @everyone isn't already explicitly denied SendMessages
    if (!overwrite?.deny?.has(P.SendMessages)) {
      await ch.permissionOverwrites.edit(everyone, { SendMessages: false }, { reason }).catch(() => {});
      lockedIds.push(ch.id);
    }
  }
  return lockedIds;
}

async function unlockRaidChannels(guild, lockedIds, reason) {
  if (!guild || !Array.isArray(lockedIds) || !lockedIds.length) return 0;
  const everyone = guild.roles.everyone;
  let restored = 0;
  for (const cid of lockedIds) {
    const ch = guild.channels.cache.get(cid);
    if (!ch) continue;
    await ch.permissionOverwrites.edit(everyone, { SendMessages: null }, { reason }).catch(() => {});
    restored++;
  }
  return restored;
}

async function sendAntiRaidAlert(guild, title, bodyLines, settings, footerText = 'zuko anti-raid protection') {
  const cfg = DB.getConfig(guild.id);
  const shield = getEmoji(cfg, 'modShield');
  const components = v2ModPanel({
    title: `${shield}   **${title}**`,
    body: bodyLines.join('\n'),
    footer: footerText,
    accentColor: getEmbedColor(cfg),
  });

  if (settings.logChannelId) {
    const ch = guild.channels.cache.get(settings.logChannelId)
      || await guild.channels.fetch(settings.logChannelId).catch(() => null);
    if (ch?.isTextBased?.()) {
      await sendV2(ch, components, { allowedMentions: { parse: [] }, guildId: guild.id }).catch(() => {});
    }
  }

  if (settings.dmOwner && guild.ownerId) {
    const ownerUser = guild.client.users.cache.get(guild.ownerId)
      || await guild.client.users.fetch(guild.ownerId).catch(() => null);
    if (ownerUser) {
      await sendV2(ownerUser, components, { allowedMentions: { parse: [] }, guildId: guild.id }).catch(() => {});
    }
  }
}

async function punishRaiderMember(member, action, reason) {
  const key = `${member.guild.id}:${member.id}`;
  if (activeJoinActions.has(key)) return false;
  activeJoinActions.add(key);
  try {
    if (action === 'ban') {
      if (!member.bannable) return false;
      await member.ban({ deleteMessageSeconds: 86400, reason });
      return true;
    }
    if (action === 'kick') {
      if (!member.kickable) return false;
      await member.kick(reason);
      return true;
    }
    return false;
  } catch (_) {
    return false;
  } finally {
    const t = setTimeout(() => activeJoinActions.delete(key), 15_000);
    if (typeof t.unref === 'function') t.unref();
  }
}

async function activateRaidMode(guild, { reason, punishment = null, durationMs = null, triggeredBy = null, initialMembers = [] }) {
  const cfg = DB.getConfig(guild.id);
  const settings = getAntiRaidSettings(cfg);
  const chosenPunishment = punishment || settings.punishment;
  const dur = durationMs ?? settings.raidDurationMs;
  const activeUntil = dur > 0 ? Date.now() + dur : null;

  const prev = raidStates.get(guild.id);
  if (prev?.expiresTimer) clearTimeout(prev.expiresTimer);

  let lockedChannelIds = prev?.lockedChannelIds ? [...prev.lockedChannelIds] : [];
  if (chosenPunishment === 'lockdown' && lockedChannelIds.length === 0) {
    lockedChannelIds = await lockPublicChannelsForRaid(guild, reason);
  }

  let expiresTimer = null;
  if (activeUntil) {
    expiresTimer = setTimeout(() => {
      deactivateRaidMode(guild, 'Anti-Raid window expired automatically').catch(() => {});
    }, dur);
    if (typeof expiresTimer.unref === 'function') expiresTimer.unref();
  }

  raidStates.set(guild.id, {
    activeUntil,
    reason,
    punishment: chosenPunishment,
    lockedChannelIds,
    expiresTimer,
    lastAlertAt: Date.now(),
    suppressedCount: initialMembers.length,
  });

  // Retroactively sweep members from the triggering join burst
  let punishedCount = 0;
  if (chosenPunishment === 'kick' || chosenPunishment === 'ban') {
    for (const m of initialMembers) {
      if (!m || isAntiRaidExempt(guild, m.id, cfg)) continue;
      const ok = await punishRaiderMember(m, chosenPunishment, reason);
      if (ok) punishedCount++;
    }
  }

  logWarn('ANTIRAID', `${guild.name} (${guild.id}) raid mode ACTIVATED: ${reason} -> ${chosenPunishment}`);

  const warnEmoji = getEmoji(cfg, 'modWarn');
  const sp = getEmoji(cfg, 'sparkle');
  const lines = [
    `${warnEmoji}   **reason**  ·  ${reason}`,
    `${sp}   **action**  ·  \`${chosenPunishment}\`${lockedChannelIds.length ? ` *(${lockedChannelIds.length} channels locked)*` : ''}${chosenPunishment === 'none' ? ' *(alert only — no kicks/bans)*' : ''}`,
    `${sp}   **duration**  ·  ${dur > 0 ? fmtDuration(dur) : 'until manually disabled'}`,
  ];
  if (punishedCount > 0) {
    lines.push(`${sp}   **burst handled**  ·  ${punishedCount} member(s) ${chosenPunishment === 'ban' ? 'banned' : 'kicked'}`);
  }
  if (triggeredBy) {
    lines.push(`${sp}   **activated by**  ·  <@${triggeredBy}>`);
  }

  await sendAntiRaidAlert(guild, 'anti-raid mode activated', lines, settings);

  const botId = guild.client?.user?.id || 'bot';
  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'antiraid',
    targetId: guild.id,
    targetTag: guild.name,
    modId: triggeredBy || botId,
    modTag: triggeredBy ? (guild.members.cache.get(triggeredBy)?.user?.tag || triggeredBy) : (guild.client?.user?.tag || 'Zuko Anti-Raid'),
    reason: `${reason} -> ${chosenPunishment}`,
    durationMs: dur > 0 ? dur : null,
    appealable: false,
    active: true,
  });
  await logActionCase(guild, entry).catch(() => {});

  return raidStates.get(guild.id);
}

async function deactivateRaidMode(guild, reason = 'Anti-Raid mode disabled', actorId = null) {
  const st = raidStates.get(guild.id);
  if (!st) return false;
  if (st.expiresTimer) clearTimeout(st.expiresTimer);

  const restored = await unlockRaidChannels(guild, st.lockedChannelIds, reason);
  const suppressed = st.suppressedCount || 0;
  raidStates.delete(guild.id);
  joinBuckets.delete(guild.id);

  logInfo('ANTIRAID', `${guild.name} (${guild.id}) raid mode LIFTED: ${reason}`);

  const cfg = DB.getConfig(guild.id);
  const settings = getAntiRaidSettings(cfg);
  const check = getEmoji(cfg, 'check');
  const sp = getEmoji(cfg, 'sparkle');
  const lines = [
    `${check}   **status**  ·  shield returned to standby`,
    `${sp}   **reason**  ·  ${reason}`,
  ];
  if (restored > 0) lines.push(`${sp}   **channels unlocked**  ·  ${restored}`);
  if (suppressed > 0) lines.push(`${sp}   **joins filtered**  ·  ${suppressed}`);
  if (actorId) lines.push(`${sp}   **disabled by**  ·  <@${actorId}>`);

  await sendAntiRaidAlert(guild, 'anti-raid mode deactivated', lines, settings);
  return true;
}

/**
 * Evaluates an incoming member join against active raid mode, mass-join rate,
 * minimum account age, and missing-avatar rules.
 * Returns { blocked: boolean, reason?: string, action?: string }
 */
async function handleMemberJoinAntiRaid(member) {
  const guild = member?.guild;
  if (!guild) return { blocked: false };

  const cfg = DB.getConfig(guild.id);
  const settings = getAntiRaidSettings(cfg);
  if (!settings.enabled && !isAntiRaidActive(guild.id)) return { blocked: false };
  if (isAntiRaidExempt(guild, member.id, cfg)) return { blocked: false };

  const now = Date.now();
  const st = raidStates.get(guild.id);

  // 1. If Raid Mode is currently active, apply active punishment to new non-exempt joins
  if (st && (!st.activeUntil || now <= st.activeUntil)) {
    st.suppressedCount = (st.suppressedCount || 0) + 1;
    if (st.punishment === 'kick' || st.punishment === 'ban') {
      const ok = await punishRaiderMember(member, st.punishment, `Anti-Raid active (${st.reason})`);
      return { blocked: ok, reason: 'raid_mode_active', action: st.punishment };
    }
    return { blocked: false, reason: 'raid_lockdown_active', action: 'lockdown' };
  }

  // 2. Mass-Join rate check (ignores bots/normal slow traffic)
  if (settings.enabled) {
    const arr = (joinBuckets.get(guild.id) || []).filter(item => (now - item.ts) <= settings.windowMs);
    arr.push({ member, ts: now });
    joinBuckets.set(guild.id, arr);

    if (arr.length >= settings.threshold) {
      const burstMembers = arr.map(x => x.member);
      joinBuckets.delete(guild.id);
      await activateRaidMode(guild, {
        reason: `Mass join detected (${arr.length} joins in ${fmtDuration(settings.windowMs)})`,
        punishment: settings.punishment,
        durationMs: settings.raidDurationMs,
        initialMembers: burstMembers,
      });
      return {
        blocked: settings.punishment === 'kick' || settings.punishment === 'ban',
        reason: 'mass_join',
        action: settings.punishment,
      };
    }
  }

  // 3. New account minimum age gate
  if (settings.enabled && settings.minAccountAgeDays > 0 && member.user?.createdTimestamp) {
    const ageMs = now - member.user.createdTimestamp;
    const minAgeMs = settings.minAccountAgeDays * 86_400_000;
    if (ageMs < minAgeMs) {
      const reason = `Account younger than ${settings.minAccountAgeDays}d (age: ${fmtDuration(ageMs)})`;
      const ok = settings.newAccountAction === 'none'
        ? false
        : await punishRaiderMember(member, settings.newAccountAction, `Anti-Raid age gate: ${reason}`);
      if (ok || settings.newAccountAction === 'none') {
        const sp = getEmoji(cfg, 'sparkle');
        await sendAntiRaidAlert(guild, 'anti-raid age gate triggered', [
          `${sp}   **member**  ·  <@${member.id}> (${member.user?.tag || member.id})`,
          `${sp}   **action**  ·  \`${settings.newAccountAction}\``,
          `${sp}   **detail**  ·  ${reason}`,
        ], settings);
      }
      return { blocked: ok, reason: 'min_account_age', action: settings.newAccountAction };
    }
  }

  // 4. Default avatar gate
  if (settings.enabled && settings.kickNoAvatar && member.user && !member.user.avatar) {
    const reason = 'Default Discord avatar blocked while no-avatar gate is enabled';
    const ok = settings.newAccountAction === 'none'
      ? false
      : await punishRaiderMember(member, settings.newAccountAction, `Anti-Raid: ${reason}`);
    return { blocked: ok, reason: 'no_avatar', action: settings.newAccountAction };
  }

  return { blocked: false };
}

function buildAntiRaidStatusPanel(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const s = getAntiRaidSettings(cfg);
  const st = getRaidState(guild.id);
  const shield = getEmoji(cfg, 'modShield');
  const sp = getEmoji(cfg, 'sparkle');
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');

  const lines = [
    `${sp}   **protection**  ·  ${s.enabled ? `${check} enabled` : `${cross} disabled`}`,
    `${sp}   **raid mode now**  ·  ${st ? `active (\`${st.punishment}\`, expires ${st.activeUntil ? `<t:${Math.floor(st.activeUntil / 1000)}:R>` : 'manual'})` : 'standby'}`,
    `${sp}   **mass join trigger**  ·  \`${s.threshold}\` joins in \`${fmtDuration(s.windowMs)}\` -> \`${s.punishment}\` for \`${fmtDuration(s.raidDurationMs)}\``,
    `${sp}   **new account gate**  ·  ${s.minAccountAgeDays > 0 ? `< \`${s.minAccountAgeDays}d\` -> \`${s.newAccountAction}\`` : 'off'}`,
    `${sp}   **no-avatar gate**  ·  ${s.kickNoAvatar ? `${check} enabled` : 'off'}`,
    `${sp}   **dm owner on alert**  ·  ${s.dmOwner ? 'yes' : 'no'}`,
    `${sp}   **log channel**  ·  ${s.logChannelId ? `<#${s.logChannelId}>` : '*uses action log / owner dm*'}`,
    `${sp}   **whitelisted users**  ·  ${s.whitelistIds.length ? s.whitelistIds.map(id => `<@${id}>`).join(', ') : '*none*'}`,
  ];

  return v2ModPanel({
    title: `${shield}   **anti-raid configuration**`,
    subtitle: 'mass-join & new-account protection',
    body: lines.join('\n'),
    footer: 'use /conf antiraid config, state, or whitelist to adjust',
    accentColor: getEmbedColor(cfg),
  });
}

async function handleAntiRaidSlash(interaction) {
  const guild = interaction.guild;
  const sub = interaction.options.getSubcommand();
  let cfg = DB.getConfig(guild.id);
  const check = getEmoji(cfg, 'check');
  const shield = getEmoji(cfg, 'modShield');

  if (sub === 'status' || sub === 'menu') {
    const { buildAntiraidMenu } = require('./bleedSubMenus');
    return interaction.reply({ ...buildAntiraidMenu(guild, interaction.user.id, cfg), allowedMentions: { parse: [] } }).catch(err => logError('MENU', '/conf antiraid menu reply failed', err));
  }

  if (sub === 'state') {
    await interaction.deferReply({ ephemeral: true }).catch(() => {});
    const active = interaction.options.getBoolean('active', true);
    const action = interaction.options.getString('action');
    const durRaw = interaction.options.getString('duration');
    const durMs = durRaw ? parseDuration(durRaw) : null;

    if (active) {
      await activateRaidMode(guild, {
        reason: 'Manual raid mode enabled',
        punishment: action || undefined,
        durationMs: durMs || 0,
        triggeredBy: interaction.user.id,
      });
      return replyV2(interaction, v2ModPanel({
        title: `${shield}   **raid mode enabled**`,
        body: `${check}   anti-raid shield is now **active**${action ? ` (\`${action}\`)` : ''}.`,
        footer: 'run /conf antiraid state active:false to lift',
        accentColor: getEmbedColor(cfg),
      }), { ephemeral: true });
    } else {
      const lifted = await deactivateRaidMode(guild, 'Manually disabled by owner/admin', interaction.user.id);
      return replyV2(interaction, v2Notice(
        lifted ? `${check}   raid mode lifted and any locked channels restored.` : `${check}   raid mode is already inactive.`
      ), { ephemeral: true });
    }
  }

  if (sub === 'config') {
    const enabled = interaction.options.getBoolean('enabled');
    const threshold = interaction.options.getInteger('threshold');
    const windowSec = interaction.options.getInteger('window_seconds');
    const punishment = interaction.options.getString('punishment');
    const raidDurationRaw = interaction.options.getString('raid_duration');
    const minAgeDays = interaction.options.getInteger('min_account_age_days');
    const ageAction = interaction.options.getString('age_action');
    const noAvatar = interaction.options.getBoolean('kick_no_avatar');
    const dmOwner = interaction.options.getBoolean('dm_owner');
    const logChannel = interaction.options.getChannel('log_channel');

    if (enabled === null && threshold === null && windowSec === null && !punishment && !raidDurationRaw && minAgeDays === null && !ageAction && noAvatar === null && dmOwner === null && !logChannel) {
      const { buildAntiraidMenu } = require('./bleedSubMenus');
      return interaction.reply({ ...buildAntiraidMenu(guild, interaction.user.id, cfg), allowedMentions: { parse: [] } }).catch(err => logError('MENU', '/conf antiraid menu reply failed', err));
    }

    if (enabled !== null) cfg = DB.setConfigField(guild.id, 'antiraid_enabled', enabled);
    if (threshold !== null) cfg = DB.setConfigField(guild.id, 'antiraid_threshold', threshold);
    if (windowSec !== null) cfg = DB.setConfigField(guild.id, 'antiraid_window_ms', windowSec * 1000);
    if (punishment) cfg = DB.setConfigField(guild.id, 'antiraid_punishment', punishment);
    if (raidDurationRaw) {
      const ms = parseDuration(raidDurationRaw);
      if (ms) cfg = DB.setConfigField(guild.id, 'antiraid_duration_ms', ms);
    }
    if (minAgeDays !== null) cfg = DB.setConfigField(guild.id, 'antiraid_min_age_days', minAgeDays);
    if (ageAction) cfg = DB.setConfigField(guild.id, 'antiraid_age_action', ageAction);
    if (noAvatar !== null) cfg = DB.setConfigField(guild.id, 'antiraid_no_avatar', noAvatar);
    if (dmOwner !== null) cfg = DB.setConfigField(guild.id, 'antiraid_dm_owner', dmOwner);
    if (logChannel) cfg = DB.setConfigField(guild.id, 'antiraid_log_channel_id', logChannel.id);

    return replyV2(interaction, buildAntiRaidStatusPanel(guild, cfg), { ephemeral: true });
  }

  if (sub === 'whitelist') {
    const mode = interaction.options.getString('mode', true);
    const user = interaction.options.getUser('user');
    const list = new Set(Array.isArray(cfg.antiraid_whitelist_ids) ? cfg.antiraid_whitelist_ids : []);
    if (mode === 'add' && user) list.add(user.id);
    if (mode === 'remove' && user) list.delete(user.id);
    if (mode === 'clear') list.clear();
    cfg = DB.setConfigField(guild.id, 'antiraid_whitelist_ids', [...list]);
    return replyV2(interaction, buildAntiRaidStatusPanel(guild, cfg), { ephemeral: true });
  }

  return replyV2(interaction, buildAntiRaidStatusPanel(guild, cfg), { ephemeral: true });
}

async function handleAntiRaidPrefix(message, args, cfg) {
  const sub = String(args[0] || 'status').toLowerCase();
  const check = getEmoji(cfg, 'check');
  const shield = getEmoji(cfg, 'modShield');

  if (['on', 'enable', 'enabled', 'true'].includes(sub)) {
    cfg = DB.setConfigField(message.guild.id, 'antiraid_enabled', true);
    if (!args.length || ['menu', 'config', 'status'].includes(sub)) {
    const { buildAntiraidMenu } = require('./bleedSubMenus');
    return message.reply({ ...buildAntiraidMenu(message.guild, message.author.id, cfg), allowedMentions: { parse: [] } }).catch(() => {});
  }

  return replyV2(message, buildAntiRaidStatusPanel(message.guild, cfg), { allowedMentions: { parse: [] } });
  }
  if (['off', 'disable', 'disabled', 'false'].includes(sub)) {
    cfg = DB.setConfigField(message.guild.id, 'antiraid_enabled', false);
    await deactivateRaidMode(message.guild, 'Anti-Raid disabled via prefix', message.author.id).catch(() => {});
    if (!args.length || ['menu', 'config', 'status'].includes(sub)) {
    const { buildAntiraidMenu } = require('./bleedSubMenus');
    return message.reply({ ...buildAntiraidMenu(message.guild, message.author.id, cfg), allowedMentions: { parse: [] } }).catch(() => {});
  }

  return replyV2(message, buildAntiRaidStatusPanel(message.guild, cfg), { allowedMentions: { parse: [] } });
  }
  if (['raid', 'raidmode', 'state', 'lock', 'lift'].includes(sub)) {
    const next = String(args[1] || (sub === 'lift' ? 'off' : 'on')).toLowerCase();
    if (['off', 'disable', 'stop', 'lift', 'false'].includes(next)) {
      const lifted = await deactivateRaidMode(message.guild, 'Manually lifted', message.author.id);
      return replyV2(message, v2Notice(lifted ? `${check}   raid mode disabled.` : `${check}   raid mode is not active.`));
    }
    const modeAction = ['none', 'kick', 'ban', 'lockdown'].includes(String(args[2] || '').toLowerCase()) ? args[2].toLowerCase() : null;
    await activateRaidMode(message.guild, {
      reason: 'Manual raid mode enabled',
      punishment: modeAction || undefined,
      durationMs: 0,
      triggeredBy: message.author.id,
    });
    return replyV2(message, v2ModPanel({
      title: `${shield}   **raid mode enabled**`,
      body: `${check}   anti-raid shield active. run \`-antiraid lift\` to restore.`,
      accentColor: getEmbedColor(cfg),
    }));
  }

  if (!args.length || ['menu', 'config', 'status'].includes(sub)) {
    const { buildAntiraidMenu } = require('./bleedSubMenus');
    return message.reply({ ...buildAntiraidMenu(message.guild, message.author.id, cfg), allowedMentions: { parse: [] } }).catch(() => {});
  }

  return replyV2(message, buildAntiRaidStatusPanel(message.guild, cfg), { allowedMentions: { parse: [] } });
}

module.exports = {
  getAntiRaidSettings,
  isAntiRaidExempt,
  isAntiRaidActive,
  getRaidState,
  resetAntiRaidTracker,
  activateRaidMode,
  deactivateRaidMode,
  handleMemberJoinAntiRaid,
  buildAntiRaidStatusPanel,
  handleAntiRaidSlash,
  handleAntiRaidPrefix,
};
