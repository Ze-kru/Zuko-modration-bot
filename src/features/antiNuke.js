'use strict';

const { AuditLogEvent, ChannelType, PermissionFlagsBits: P } = require('discord.js');
const DB = require('../../db');
const { logInfo, logWarn } = require('../logger');
const { fmtDuration, getEmoji, getEmbedColor, isOwner } = require('../utils');
const { v2ModPanel, sendV2 } = require('../v2');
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

// `${guildId}:${executorId}` -> [{ ts, kind, targetId, targetLabel, snapshot }]
const burstBuckets = new Map();
// `${guildId}:${executorId}` -> { until, reason }
const responseCooldowns = new Map();
// Suppression keys for Zuko's own revert operations so updates/creates don't re-trigger
const revertSuppress = new Set();

function suppressRevertKey(key, ttlMs = 10_000) {
  revertSuppress.add(key);
  const t = setTimeout(() => revertSuppress.delete(key), ttlMs);
  if (typeof t.unref === 'function') t.unref();
}

function getAntiNukeSettings(cfg) {
  return {
    enabled: cfg?.antinuke_enabled !== false,
    revert: cfg?.antinuke_revert !== false,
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

function snapshotChannel(ch) {
  if (!ch || !ch.guild) return null;
  const overwrites = [];
  if (ch.permissionOverwrites?.cache) {
    for (const ow of ch.permissionOverwrites.cache.values()) {
      overwrites.push({
        id: ow.id,
        type: ow.type,
        allow: ow.allow?.bitfield?.toString?.() ?? '0',
        deny: ow.deny?.bitfield?.toString?.() ?? '0',
      });
    }
  }
  return {
    id: ch.id,
    name: ch.name,
    type: ch.type,
    topic: ch.topic ?? null,
    nsfw: Boolean(ch.nsfw),
    rateLimitPerUser: Number(ch.rateLimitPerUser) || 0,
    bitrate: Number(ch.bitrate) || null,
    userLimit: Number(ch.userLimit) || null,
    parentId: ch.parentId || null,
    position: typeof ch.rawPosition === 'number' ? ch.rawPosition : (typeof ch.position === 'number' ? ch.position : 0),
    overwrites,
  };
}

function snapshotRole(role) {
  if (!role || !role.guild) return null;
  let memberIds = [];
  try {
    if (role.members && typeof role.members.keys === 'function') {
      memberIds = [...role.members.keys()];
    }
  } catch (_) {}
  return {
    id: role.id,
    name: role.name,
    color: typeof role.color === 'number' ? role.color : 0,
    colors: role.colors || undefined,
    hoist: Boolean(role.hoist),
    permissions: role.permissions?.bitfield?.toString?.() ?? '0',
    mentionable: Boolean(role.mentionable),
    position: typeof role.position === 'number' ? role.position : 1,
    memberIds,
  };
}

function channelOverwritesDiffer(oldCh, newCh) {
  const a = oldCh?.permissionOverwrites?.cache;
  const b = newCh?.permissionOverwrites?.cache;
  if (!a && !b) return false;
  if (!a || !b || a.size !== b.size) return true;
  for (const [id, owA] of a.entries()) {
    const owB = b.get(id);
    if (!owB) return true;
    if (owA.allow?.bitfield !== owB.allow?.bitfield || owA.deny?.bitfield !== owB.deny?.bitfield) {
      return true;
    }
  }
  return false;
}

function resolveRestoredOverwrites(guild, rawOverwrites = [], roleMap = new Map()) {
  const out = [];
  for (const ow of rawOverwrites) {
    const mappedId = roleMap.get(ow.id) || ow.id;
    // type 0 = Role overwrite: ensure role still exists (either in cache or mapped)
    if (ow.type === 0 && !guild.roles?.cache?.has(mappedId) && !roleMap.has(ow.id)) {
      continue;
    }
    out.push({
      id: mappedId,
      type: ow.type,
      allow: BigInt(ow.allow || '0'),
      deny: BigInt(ow.deny || '0'),
    });
  }
  return out;
}

async function restoreDeletedRole(guild, snap, roleMap, reason) {
  if (!snap || !guild?.roles?.create) return { reverted: false };
  const botMaxPos = guild.members?.me?.roles?.highest?.position ?? 1;
  const targetPos = Math.max(1, Math.min(snap.position || 1, Math.max(1, botMaxPos - 1)));
  const botPerms = guild.members?.me?.permissions?.bitfield ?? null;
  let permBits = BigInt(snap.permissions || '0');
  if (typeof botPerms === 'bigint') {
    permBits = permBits & botPerms;
  }

  const created = await guild.roles.create({
    name: snap.name || 'restored-role',
    color: snap.color || 0,
    ...(snap.colors ? { colors: snap.colors } : {}),
    hoist: Boolean(snap.hoist),
    permissions: permBits,
    mentionable: Boolean(snap.mentionable),
    position: targetPos,
    reason,
  }).catch(() => null);

  if (!created) return { reverted: false };
  suppressRevertKey(`rolecreate:${guild.id}:${created.id}`);
  roleMap.set(snap.id, created.id);

  // Best-effort restore role to cached members who previously held it
  if (Array.isArray(snap.memberIds) && snap.memberIds.length) {
    for (const uid of snap.memberIds.slice(0, 60)) {
      const m = guild.members?.cache?.get(uid);
      if (m?.roles?.add) {
        await m.roles.add(created.id, reason).catch(() => {});
      }
    }
  }
  return { reverted: true, kind: 'role_restored', id: created.id, name: created.name };
}

async function restoreDeletedChannel(guild, snap, categoryMap, roleMap, reason) {
  if (!snap || !guild?.channels?.create) return { reverted: false };
  const parent = snap.parentId ? (categoryMap.get(snap.parentId) || snap.parentId) : undefined;
  const overwrites = resolveRestoredOverwrites(guild, snap.overwrites, roleMap);

  const createOpts = {
    name: snap.name || 'restored-channel',
    type: snap.type ?? ChannelType.GuildText,
    ...(parent ? { parent } : {}),
    ...(typeof snap.position === 'number' ? { position: snap.position } : {}),
    ...(overwrites.length ? { permissionOverwrites: overwrites } : {}),
    reason,
  };
  if (snap.topic) createOpts.topic = snap.topic;
  if (typeof snap.nsfw === 'boolean') createOpts.nsfw = snap.nsfw;
  if (snap.rateLimitPerUser > 0) createOpts.rateLimitPerUser = snap.rateLimitPerUser;
  if (snap.bitrate && (snap.type === ChannelType.GuildVoice || snap.type === ChannelType.GuildStageVoice)) {
    createOpts.bitrate = snap.bitrate;
  }
  if (snap.userLimit && snap.type === ChannelType.GuildVoice) {
    createOpts.userLimit = snap.userLimit;
  }

  const created = await guild.channels.create(createOpts).catch(() => null);
  if (!created) return { reverted: false };
  suppressRevertKey(`chcreate:${guild.id}:${created.id}`);
  if (snap.type === ChannelType.GuildCategory) {
    categoryMap.set(snap.id, created.id);
  }
  return { reverted: true, kind: 'channel_restored', id: created.id, name: created.name };
}

async function revertSingleEvent(guild, ev, reason, context = null) {
  const categoryMap = context?.categoryMap || new Map();
  const roleMap = context?.roleMap || new Map();

  if (ev.kind === 'massban' && ev.targetId) {
    markModHandled(guild.id, 'unban', ev.targetId);
    const ok = await guild.bans?.remove?.(ev.targetId, reason).then(() => true).catch(() => false);
    return ok ? { reverted: true, bucket: 'bans' } : { reverted: false };
  }

  if (ev.kind === 'roledel' && ev.snapshot) {
    const res = await restoreDeletedRole(guild, ev.snapshot, roleMap, reason);
    return res.reverted ? { reverted: true, bucket: 'roles' } : { reverted: false };
  }

  if (ev.kind === 'chdel' && ev.snapshot) {
    const res = await restoreDeletedChannel(guild, ev.snapshot, categoryMap, roleMap, reason);
    return res.reverted ? { reverted: true, bucket: 'channels' } : { reverted: false };
  }

  if (ev.kind === 'chcreate' && ev.targetId) {
    const ch = guild.channels?.cache?.get(ev.targetId)
      || await guild.channels?.fetch?.(ev.targetId).catch(() => null);
    if (ch?.delete) {
      suppressRevertKey(`chdel:${guild.id}:${ch.id}`);
      const ok = await ch.delete(reason).then(() => true).catch(() => false);
      return ok ? { reverted: true, bucket: 'spamChannels' } : { reverted: false };
    }
    return { reverted: false };
  }

  if (ev.kind === 'rolecreate' && ev.targetId) {
    const role = guild.roles?.cache?.get(ev.targetId)
      || await guild.roles?.fetch?.(ev.targetId).catch(() => null);
    if (role?.delete && role.editable !== false) {
      suppressRevertKey(`roledel:${guild.id}:${role.id}`);
      const ok = await role.delete(reason).then(() => true).catch(() => false);
      return ok ? { reverted: true, bucket: 'spamRoles' } : { reverted: false };
    }
    return { reverted: false };
  }

  if (ev.kind === 'chupdate' && ev.snapshot?.oldData && ev.targetId) {
    const ch = guild.channels?.cache?.get(ev.targetId);
    const oldData = ev.snapshot.oldData;
    if (ch?.edit) {
      suppressRevertKey(`chupdate:${guild.id}:${ch.id}`);
      const overwrites = resolveRestoredOverwrites(guild, oldData.overwrites, roleMap);
      const ok = await ch.edit({
        name: oldData.name,
        ...(oldData.topic !== undefined ? { topic: oldData.topic } : {}),
        ...(typeof oldData.nsfw === 'boolean' ? { nsfw: oldData.nsfw } : {}),
        ...(typeof oldData.rateLimitPerUser === 'number' ? { rateLimitPerUser: oldData.rateLimitPerUser } : {}),
        ...(overwrites.length ? { permissionOverwrites: overwrites } : {}),
        reason,
      }).then(() => true).catch(() => false);
      return ok ? { reverted: true, bucket: 'edits' } : { reverted: false };
    }
    return { reverted: false };
  }

  if (ev.kind === 'roleupdate' && ev.snapshot?.oldData && ev.targetId) {
    const role = guild.roles?.cache?.get(ev.targetId);
    const oldData = ev.snapshot.oldData;
    if (role?.edit && role.editable !== false) {
      suppressRevertKey(`roleupdate:${guild.id}:${role.id}`);
      const ok = await role.edit({
        name: oldData.name,
        color: oldData.color,
        hoist: oldData.hoist,
        permissions: BigInt(oldData.permissions || '0'),
        mentionable: oldData.mentionable,
        reason,
      }).then(() => true).catch(() => false);
      return ok ? { reverted: true, bucket: 'edits' } : { reverted: false };
    }
    return { reverted: false };
  }

  return { reverted: false };
}

async function revertAntiNukeEvents(guild, events, reason) {
  const stats = { bans: 0, roles: 0, channels: 0, spamChannels: 0, spamRoles: 0, edits: 0 };
  const context = { categoryMap: new Map(), roleMap: new Map() };

  // Order carefully:
  // 1. Deleted roles (so recreated channel overwrites can reference restored role IDs)
  // 2. Deleted category channels (so child channels can reattach to restored categories)
  // 3. Deleted non-category channels
  // 4. Everything else (unbans, spam deletes, role/channel edit rollbacks)
  const roleDels = events.filter(e => e.kind === 'roledel');
  const catDels = events.filter(e => e.kind === 'chdel' && e.snapshot?.type === ChannelType.GuildCategory);
  const childDels = events.filter(e => e.kind === 'chdel' && e.snapshot?.type !== ChannelType.GuildCategory);
  const rest = events.filter(e => !['roledel', 'chdel'].includes(e.kind));

  for (const ev of [...roleDels, ...catDels, ...childDels, ...rest]) {
    const res = await revertSingleEvent(guild, ev, reason, context);
    if (res.reverted && res.bucket) {
      stats[res.bucket] = (stats[res.bucket] || 0) + 1;
    }
  }

  const total = Object.values(stats).reduce((a, b) => a + b, 0);
  const parts = [];
  if (stats.roles) parts.push(`${stats.roles} deleted role(s)`);
  if (stats.channels) parts.push(`${stats.channels} deleted channel(s)`);
  if (stats.bans) parts.push(`${stats.bans} ban(s)`);
  if (stats.spamChannels) parts.push(`${stats.spamChannels} spam channel(s)`);
  if (stats.spamRoles) parts.push(`${stats.spamRoles} spam role(s)`);
  if (stats.edits) parts.push(`${stats.edits} edited permission/name(s)`);

  return { total, stats, summary: parts.length ? parts.join(', ') : null, context };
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

  // Revert changes made by the actor during the nuke burst
  let revertRes = { total: 0, summary: null, context: { categoryMap: new Map(), roleMap: new Map() } };
  if (settings.revert) {
    revertRes = await revertAntiNukeEvents(guild, events, `Anti-Nuke revert: action by ${executorUser.tag || executorUser.id}`);
  }

  const key = `${guild.id}:${executorUser.id}`;
  responseCooldowns.set(key, {
    until: Date.now() + 30_000,
    reason: `Anti-Nuke revert: follow-up by ${executorUser.tag || executorUser.id}`,
    context: revertRes.context,
  });

  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'antinuke',
    targetId: executorUser.id,
    targetTag: executorUser.tag || executorUser.username || executorUser.id,
    modId: botId,
    modTag: 'Zuko Anti-Nuke',
    reason: `${reason} -> ${outcome}${revertRes.summary ? ` | reverted: ${revertRes.summary}` : ''}`,
    active: false,
  });

  logWarn('ANTINUKE', `Triggered in ${guild.name}: actor=${executorUser.tag || executorUser.id} (${events.length} actions) -> ${outcome}${revertRes.summary ? ` | reverted ${revertRes.summary}` : ''}`);

  const alertPanel = v2ModPanel({
    title: `${getEmoji(cfg, 'modHazard')}   **anti-nuke triggered  ·  case #${entry.case_num}**`,
    subtitle: guild.name,
    body:
      `${getEmoji(cfg, 'pin')}   **actor**  ·  <@${executorUser.id}>  *(\`${executorUser.tag || executorUser.id}\`${executorUser.bot ? ' · BOT' : ''})*\n` +
      (whoInvitedBot ? `${getEmoji(cfg, 'modInfo')}   **bot invited by**  ·  <@${whoInvitedBot}>\n` : '') +
      `${getEmoji(cfg, 'modShield')}   **action taken**  ·  ${outcome}\n` +
      (settings.revert
        ? `${getEmoji(cfg, 'check')}   **reverted**  ·  ${revertRes.summary || '*no revertible changes*'}\n`
        : '') +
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

  return { triggered: true, outcome, reverted: revertRes, caseEntry: entry };
}

async function recordAntiNukeEvent(guild, {
  kind, auditType, targetId = null, targetLabel = null, snapshot = null, mockExecutor = null, mockMember = null,
}) {
  if (!guild) return { triggered: false };
  if (targetId && revertSuppress.has(`${kind}:${guild.id}:${targetId}`)) {
    return { triggered: false, suppressed: true };
  }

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
  const cd = responseCooldowns.get(key);
  if (cd && cd.until > now) {
    // Also immediately revert straggler actions from an already-triggered nuker
    let reverted = false;
    if (settings.revert) {
      const r = await revertSingleEvent(guild, { ts: now, kind, targetId, targetLabel, snapshot }, cd.reason, cd.context);
      reverted = Boolean(r.reverted);
    }
    return { triggered: false, cooledDown: true, reverted };
  }

  const prev = burstBuckets.get(key) || [];
  const next = prev.filter(e => (now - e.ts) <= settings.windowMs);
  next.push({ ts: now, kind, targetId, targetLabel, snapshot });
  burstBuckets.set(key, next);

  // Use higher threshold (min 5) for non-destructive spam creates so normal setup doesn't false-positive
  const required = ['chcreate', 'rolecreate'].includes(kind)
    ? Math.max(settings.threshold, 5)
    : settings.threshold;

  if (next.length >= required) {
    burstBuckets.delete(key);
    return applyAntiNukePunishment(guild, executor, member, next, settings);
  }

  return { triggered: false, count: next.length };
}

function resetAntiNukeTracker() {
  burstBuckets.clear();
  responseCooldowns.clear();
  revertSuppress.clear();
}

module.exports = {
  getAntiNukeSettings,
  isAntiNukeExempt,
  snapshotChannel,
  snapshotRole,
  channelOverwritesDiffer,
  revertAntiNukeEvents,
  recordAntiNukeEvent,
  resetAntiNukeTracker,
};
