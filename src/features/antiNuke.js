'use strict';

const { AuditLogEvent, PermissionFlagsBits: P } = require('discord.js');
const DB = require('../../db');
const { logInfo, logWarn, logError } = require('../logger');
const { fmtDuration, getEmoji, getEmbedColor, isOwner } = require('../utils');
const { v2ModPanel, v2Payload, sendV2 } = require('../v2');
const { markModHandled, logActionCase } = require('./logging');

const DEFAULT_THRESHOLD = 3;
const DEFAULT_WINDOW_MS = 15_000;

const DANGEROUS_PERMS = [
  P.Administrator,
  P.ManageGuild,
  P.ManageRoles,
  P.ManageChannels,
  P.BanMembers,
  P.KickMembers,
  P.ManageMessages,
  P.ModerateMembers,
  P.MentionEveryone,
  P.ManageWebhooks,
];

// `${guildId}:${executorId}` -> [{ ts, kind, targetId, targetLabel }]
const burstBuckets = new Map();
// `${guildId}:${executorId}` -> cooldownUntilMs
const responseCooldowns = new Map();

function getAntiNukeSettings(cfg) {
  return {
    enabled: cfg?.antinuke_enabled !== false,
    threshold: Math.max(2, Math.min(20, Number(cfg?.antinuke_threshold) || DEFAULT_THRESHOLD)),
    windowMs: Math.max(5_000, Math.min(120_000, Number(cfg?.antinuke_window_ms) || DEFAULT_WINDOW_MS)),
    punishment: ['strip', 'ban', 'kick', 'jail'].includes(cfg?.antinuke_punishment) ? cfg.antinuke_punishment : 'strip',
    dmOwner: cfg?.antinuke_dm_owner !== false,
    logChannelId: cfg?.antinuke_log_channel_id || cfg?.logs_actions_channel_id || null,
    whitelistIds: Array.isArray(cfg?.antinuke_whitelist_ids) ? cfg.antinuke_whitelist_ids : [],
    whitelistRoles: Array.isArray(cfg?.antinuke_whitelist_roles) ? cfg.antinuke_whitelist_roles : [],
  };
}

function isAntiNukeExempt(guild, executorId, member = null, cfg = null) {
  if (!guild || !executorId) return true;
  if (executorId === guild.client?.user?.id) return true;
  if (executorId === guild.ownerId) return true;
  if (isOwner(executorId)) return true;

  const s = getAntiNukeSettings(cfg || DB.getConfig(guild.id));
  if (s.whitelistIds.includes(executorId)) return true;
  if (member?.roles?.cache && s.whitelistRoles.some(rid => member.roles.cache.has(rid))) return true;
  return false;
}

async function fetchAuditEntryWithRetry(guild, auditType, targetId) {
  const tryFetch = async () => {
    const logs = await guild.fetchAuditLogs({ type: auditType, limit: 6 }).catch(() => null);
    if (!logs?.entries?.size) return null;
    const now = Date.now();
    return logs.entries.find(e =>
      (now - e.createdTimestamp) < 12_000 && (!targetId || e.target?.id === targetId)
    ) || null;
  };

  let hit = await tryFetch();
  if (!hit) {
    await new Promise(r => setTimeout(r, 450));
    hit = await tryFetch();
  }
  return hit;
}

async function applyAntiNukePunishment(guild, executorUser, executorMember, events, settings) {
  const cfg = DB.getConfig(guild.id);
  const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
  const botId = guild.client?.user?.id || 'bot';
  const maxPos = botMember?.roles?.highest?.position ?? 0;

  let outcome = '';
  const summaryLines = events.map(e => `${e.kind}:${e.targetLabel || e.targetId}`).slice(-6).join(', ');
  const reason = `Anti-Nuke triggered (${events.length} actions in ${fmtDuration(settings.windowMs)}: ${summaryLines})`;

  let whoInvitedBot = null;
  if (executorUser?.bot) {
    const botAddLogs = await guild.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 10 }).catch(() => null);
    const entries = botAddLogs?.entries;
    const addHit = typeof entries?.find === 'function'
      ? entries.find(e => e.target?.id === executorUser.id)
      : (entries ? [...entries.values()].find(e => e.target?.id === executorUser.id) : null);
    if (addHit?.executor?.id) whoInvitedBot = addHit.executor.id;
  }

  let effectiveMode = settings.punishment;
  // Managed bot roles cannot be stripped — escalate rogue external bots to kick/ban so the nuke actually stops
  if (executorUser?.bot && effectiveMode === 'strip') {
    const removableCount = executorMember?.roles?.cache
      ? [...executorMember.roles.cache.values()].filter(r => r.id !== guild.id && !r.managed && r.position < maxPos).length
      : 0;
    if (removableCount === 0) {
      effectiveMode = executorMember?.kickable ? 'kick' : 'ban';
    }
  }

  if (effectiveMode === 'ban') {
    markModHandled(guild.id, 'ban', executorUser.id);
    const ok = await guild.bans.create(executorUser.id, {
      deleteMessageSeconds: 0,
      reason,
    }).then(() => true).catch(err => {
      logWarn('ANTINUKE', `Failed banning ${executorUser.id}: ${err.message}`);
      return false;
    });
    outcome = ok ? 'banned from server' : 'ban failed (check role height / BanMembers perm)';
  } else if (effectiveMode === 'kick') {
    if (executorMember?.kickable) {
      markModHandled(guild.id, 'kick', executorUser.id);
      const ok = await executorMember.kick(reason).then(() => true).catch(() => false);
      outcome = ok ? 'kicked from server' : 'kick failed (check role height)';
    } else {
      outcome = 'kick failed (target not kickable / higher than Zuko)';
    }
  } else if (effectiveMode === 'jail' && executorMember && !executorUser?.bot) {
    const prem = require('./modPremium');
    const res = await prem.executeJail(guild, botMember, {
      targetMember: executorMember,
      reason,
      appeal: false,
    }).catch(() => ({ ok: false, error: 'jail error' }));
    outcome = res.ok ? 'jailed (all roles backed up & stripped)' : `jail failed (${res.error})`;
  } else if (executorMember) {
    const dangerous = executorMember.roles.cache.filter(r =>
      r.id !== guild.id && !r.managed && r.position < maxPos && DANGEROUS_PERMS.some(p => r.permissions.has(p))
    );
    const removeIds = [...dangerous.keys()];
    if (removeIds.length) {
      const ok = await executorMember.roles.remove(removeIds, reason).then(() => true).catch(() => false);
      outcome = ok
        ? `stripped **${removeIds.length}** dangerous role(s)`
        : 'failed stripping roles (move Zuko role higher)';
    } else if (executorUser?.bot && executorMember.kickable) {
      markModHandled(guild.id, 'kick', executorUser.id);
      const ok = await executorMember.kick(reason).then(() => true).catch(() => false);
      outcome = ok ? 'kicked rogue bot (no removable roles)' : 'rogue bot sits above Zuko';
    } else {
      outcome = 'no removable dangerous roles below Zuko';
    }
  } else {
    outcome = 'executor left guild before punishment';
  }

  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'antinuke',
    targetId: executorUser.id,
    targetTag: executorUser.tag || executorUser.username || executorUser.id,
    modId: botId,
    modTag: 'Zuko Anti-Nuke',
    reason: `${reason} -> ${outcome}`,
    active: false,
  });

  logWarn('ANTINUKE', `Triggered in ${guild.name}: actor=${executorUser.tag || executorUser.id} (${events.length} actions) -> ${outcome}`);

  const alertPanel = v2ModPanel({
    title: `${getEmoji(cfg, 'modHazard')}   **anti-nuke triggered  ·  case #${entry.case_num}**`,
    subtitle: guild.name,
    body:
      `${getEmoji(cfg, 'pin')}   **actor**  ·  <@${executorUser.id}>  *(\`${executorUser.tag || executorUser.id}\`${executorUser.bot ? ' · BOT' : ''})*\n` +
      (whoInvitedBot ? `${getEmoji(cfg, 'modInfo')}   **bot invited by**  ·  <@${whoInvitedBot}>\n` : '') +
      `${getEmoji(cfg, 'modShield')}   **action taken**  ·  ${outcome}\n` +
      `${getEmoji(cfg, 'modExcl')}   **burst detected**  ·  **${events.length}** destructive action(s) in **${fmtDuration(settings.windowMs)}**\n\n` +
      events.slice(-6).map(e => `· \`${e.kind}\`  —  ${e.targetLabel || e.targetId}`).join('\n'),
    footer: 'move Zuko role above staff/admin bots for maximum protection · /conf antinuke',
    accentColor: getEmbedColor(cfg),
  });

  if (settings.logChannelId) {
    const ch = guild.channels.cache.get(settings.logChannelId)
      || await guild.channels.fetch(settings.logChannelId).catch(() => null);
    if (ch?.isTextBased?.()) {
      await sendV2(ch, alertPanel, { allowedMentions: { parse: [] }, guildId: guild.id }).catch(() => {});
    }
  } else {
    await logActionCase(guild, entry).catch(() => {});
  }

  if (settings.dmOwner && guild.ownerId) {
    const ownerUser = await guild.client.users.fetch(guild.ownerId).catch(() => null);
    if (ownerUser) {
      await sendV2(ownerUser, alertPanel, { allowedMentions: { parse: [] }, guildId: guild.id }).catch(() => {});
    }
  }

  return { triggered: true, outcome, caseEntry: entry };
}

async function recordAntiNukeEvent(guild, {
  kind, auditType, targetId = null, targetLabel = null, mockExecutor = null, mockMember = null,
}) {
  if (!guild) return { triggered: false };
  const cfg = DB.getConfig(guild.id);
  const settings = getAntiNukeSettings(cfg);
  if (!settings.enabled) return { triggered: false };

  let executor = mockExecutor;
  if (!executor) {
    const auditHit = await fetchAuditEntryWithRetry(guild, auditType, targetId);
    executor = auditHit?.executor || null;
  }
  if (!executor?.id) return { triggered: false };

  const member = mockMember || await guild.members.fetch(executor.id).catch(() => null);
  if (isAntiNukeExempt(guild, executor.id, member, cfg)) {
    return { triggered: false, exempt: true };
  }

  const key = `${guild.id}:${executor.id}`;
  const now = Date.now();
  const lockUntil = responseCooldowns.get(key) || 0;
  if (lockUntil > now) {
    return { triggered: false, cooledDown: true };
  }

  const prev = burstBuckets.get(key) || [];
  const next = prev.filter(e => (now - e.ts) <= settings.windowMs);
  next.push({ ts: now, kind, targetId, targetLabel });
  burstBuckets.set(key, next);

  if (next.length >= settings.threshold) {
    burstBuckets.delete(key);
    responseCooldowns.set(key, now + 30_000);
    return applyAntiNukePunishment(guild, executor, member, next, settings);
  }

  return { triggered: false, count: next.length };
}

function resetAntiNukeTracker() {
  burstBuckets.clear();
  responseCooldowns.clear();
}

module.exports = {
  getAntiNukeSettings,
  isAntiNukeExempt,
  recordAntiNukeEvent,
  resetAntiNukeTracker,
};
