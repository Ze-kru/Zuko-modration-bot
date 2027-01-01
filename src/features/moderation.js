'use strict';

const {
  PermissionFlagsBits: P,
  ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle,
  ComponentType,
} = require('discord.js');
const DB = require('../../db');
const { PREFIX } = require('../constants');
const {
  parseDuration, fmtDuration, getEmoji, getEmbedColor, parseEmojiObject,
  isOwner, isOwnerOrAdmin, memberHasRole, getPrefix,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2Separator, v2Section, v2ModPanel, v2Notice, v2Payload, replyV2, sendV2,
} = require('../v2');
const {
  markModHandled, logActionCase, editActionLogCase,
} = require('./logging');
const { hasFakePermission } = require('./fakePerms');

const MAX_TIMEOUT_MS = 28 * 24 * 60 * 60 * 1000;
const STAFF_ACTION_ORDER = ['mute', 'warn', 'cases', 'jail', 'kick', 'ban', 'mass', 'channel', 'purge', 'nick', 'temprole', 'appeals'];
const STAFF_ACTION_META = Object.freeze({
  mute:     { key: 'mute',     label: 'Mute & Unmute',          desc: '/mute, /unmute, -mute, -timeout',             defaultAllowed: true,  emojiKey: 'modCuffs' },
  warn:     { key: 'warn',     label: 'Warn & Warnings',        desc: '/warn, /warnings, /delwarn, /clearwarns',     defaultAllowed: true,  emojiKey: 'modWarn' },
  cases:    { key: 'cases',    label: 'Modlogs, Case & Reason', desc: '/modlogs, /case, /reason',                    defaultAllowed: true,  emojiKey: 'modInfo' },
  jail:     { key: 'jail',     label: 'Jail, IMute & RMute',    desc: '/jail, /unjail, /imute, /rmute',              defaultAllowed: false, emojiKey: 'modLock' },
  kick:     { key: 'kick',     label: 'Kick Members',           desc: '/kick, -kick',                                defaultAllowed: false, emojiKey: 'modExcl' },
  ban:      { key: 'ban',      label: 'Ban, Softban & Unban',   desc: '/ban, /softban, /unban',                      defaultAllowed: false, emojiKey: 'modBan' },
  mass:     { key: 'mass',     label: 'Lockdown & Nuke',        desc: '/lockdown, /nuke',                            defaultAllowed: false, emojiKey: 'modHazard' },
  channel:  { key: 'channel',  label: 'Lock, Hide & Slowmode',  desc: '/lock, /unlock, /hide, /unhide, /slowmode',   defaultAllowed: false, emojiKey: 'modLock' },
  purge:    { key: 'purge',    label: 'Purge Messages',         desc: '/purge, -purge, -purgebots, -purgelinks',     defaultAllowed: false, emojiKey: 'modDelete' },
  nick:     { key: 'nick',     label: 'Nick & ForceNick',       desc: '/nick, /forcenick, -nick, -forcenick',        defaultAllowed: false, emojiKey: 'pin' },
  temprole: { key: 'temprole', label: 'Temporary Roles',        desc: '/temprole, -temprole',                        defaultAllowed: false, emojiKey: 'sparkle' },
  appeals:  { key: 'appeals',  label: 'Review Appeals',         desc: '/appeal toggle/accept/deny & appeal buttons', defaultAllowed: false, emojiKey: 'modMail' },
});

// -1 = Delete ALL messages (7d native Discord ban purge + sweep older messages across channels)
const BAN_DELETE_CHOICES = [
  { name: "Don't delete messages", value: 0 },
  { name: 'Delete ALL messages (7d + sweep older)', value: -1 },
  { name: '1 hour', value: 3600 },
  { name: '6 hours', value: 21600 },
  { name: '12 hours', value: 43200 },
  { name: '1 day', value: 86400 },
  { name: '3 days', value: 259200 },
  { name: '7 days (Discord max)', value: 604800 },
];

let modSweeperTimer = null;

function getSetupAdminRoleIds(cfg) {
  const ids = new Set();
  if (cfg?.mod_admin_role_id) ids.add(cfg.mod_admin_role_id);
  if (Array.isArray(cfg?.setup_admin_role_ids)) {
    for (const id of cfg.setup_admin_role_ids) {
      if (id) ids.add(id);
    }
  }
  return [...ids];
}

function isModAdmin(member, cfg) {
  if (!member) return false;
  if (isOwner(member.id) || isOwnerOrAdmin(member, cfg)) return true;
  const adminRoleIds = getSetupAdminRoleIds(cfg);
  return adminRoleIds.some(rid => memberHasRole(member, rid));
}

function getStaffModActions(cfg) {
  const raw = cfg?.mod_staff_actions || {};
  const out = {};
  for (const key of STAFF_ACTION_ORDER) {
    out[key] = typeof raw[key] === 'boolean' ? raw[key] : STAFF_ACTION_META[key].defaultAllowed;
  }
  return out;
}

function isStaffMember(member, cfg) {
  if (!member) return false;
  return Boolean(
    (cfg?.mod_role_id && memberHasRole(member, cfg.mod_role_id))
    || (cfg?.staff_role_id && memberHasRole(member, cfg.staff_role_id))
    || (Array.isArray(cfg?.staff_role_ids) && cfg.staff_role_ids.some(rid => memberHasRole(member, rid)))
  );
}

function isModAuthorized(member, cfg, requiredPerm = null, actionKey = null) {
  if (!member) return false;
  if (isModAdmin(member, cfg)) return true;
  if (isStaffMember(member, cfg)) {
    if (!actionKey) return true;
    return Boolean(getStaffModActions(cfg)[actionKey]);
  }
  if (hasFakePermission(member, cfg, requiredPerm, actionKey)) return true;
  if (requiredPerm && member.permissions?.has(requiredPerm)) return true;
  return false;
}

function buildStaffActionsPanel(guild, cfg = null, ownerId = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const actions = getStaffModActions(cfg);
  const sp = getEmoji(cfg, 'sparkle');
  const adminRoles = getSetupAdminRoleIds(cfg);
  const staffRoles = [...new Set([
    ...(cfg?.staff_role_id ? [cfg.staff_role_id] : []),
    ...(Array.isArray(cfg?.staff_role_ids) ? cfg.staff_role_ids : []),
    ...(cfg?.mod_role_id ? [cfg.mod_role_id] : []),
  ])];

  const inner = [
    v2Text(
      `${getEmoji(cfg, 'settingsIcon')}   **Staff Action Permissions**\n` +
      `-# Toggle which moderation actions staff roles can run`
    ),
    v2Separator(true, 1),
  ];

  for (const key of STAFF_ACTION_ORDER) {
    const meta = STAFF_ACTION_META[key];
    const allowed = Boolean(actions[key]);
    const icon = getEmoji(cfg, meta.emojiKey);
    const pillIcon = getEmoji(cfg, allowed ? 'toggleOn' : 'toggleOff');
    const line = `${pillIcon} **${meta.label}**  ${icon}\n-# ${meta.desc}`;

    const btn = new ButtonBuilder()
      .setCustomId(`modact:toggle:${guild.id}:${ownerId || '0'}:${key}`)
      .setStyle(ButtonStyle.Secondary);
    const emojiObj = parseEmojiObject(pillIcon);
    if (emojiObj) {
      try { btn.setEmoji(emojiObj); } catch (_) { btn.setLabel(allowed ? 'On' : 'Off'); }
    } else {
      btn.setLabel(allowed ? 'On' : 'Off');
    }
    inner.push(v2Section([line], btn.toJSON()));
  }

  const adminText = adminRoles.length ? adminRoles.map(id => `<@&${id}>`).join(' ') : '*Administrators only*';
  const staffText = staffRoles.length ? staffRoles.map(id => `<@&${id}>`).join(' ') : '*None configured*';
  inner.push(
    v2Separator(true, 1),
    v2Text(
      `${sp}   **Admins:** ${adminText}\n` +
      `-# **Staff Roles:** ${staffText}`
    )
  );

  return [v2Container(inner, getEmbedColor(cfg))];
}

async function handleStaffActionToggleButton(interaction) {
  if (!interaction.isButton() || !interaction.customId?.startsWith('modact:toggle:')) return false;
  const parts = interaction.customId.split(':');
  const guildId = parts[2];
  const ownerId = parts.length >= 5 ? parts[3] : null;
  const actionKey = parts.length >= 5 ? parts[4] : parts[3];
  if (!interaction.guild || interaction.guild.id !== guildId || !STAFF_ACTION_META[actionKey]) return true;

  const cfg = DB.getConfig(guildId);
  if (ownerId && ownerId !== '0' && interaction.user.id !== ownerId) {
    await replyV2(interaction, v2Notice(`${getEmoji(cfg, 'cross')}   only <@${ownerId}> can use this menu — run \`/conf action\` yourself.`), {
      ephemeral: true,
      allowedMentions: { parse: [] },
    });
    return true;
  }

  if (!isModAdmin(interaction.member, cfg)) {
    await replyV2(interaction, v2Notice(`${getEmoji(cfg, 'cross')}   only mod admins or the server owner can edit staff permissions.`), { ephemeral: true });
    return true;
  }

  const cur = getStaffModActions(cfg);
  const nextMap = { ...cur, [actionKey]: !cur[actionKey] };
  DB.setConfigField(guildId, 'mod_staff_actions', nextMap);

  await interaction.update(v2Payload(buildStaffActionsPanel(interaction.guild, null, ownerId || interaction.user.id), {
    allowedMentions: { parse: [] },
    guildId,
  })).catch(() => {});
  return true;
}

function noModPermsPayload(cfg, ephemeral = true, member = null, actionKey = null) {
  const icon = getEmoji(cfg, 'cross');
  if (member && isStaffMember(member, cfg) && actionKey && STAFF_ACTION_META[actionKey]) {
    const label = STAFF_ACTION_META[actionKey].label;
    return {
      components: v2Notice(
        `${icon}   staff role doesn't have **${label}** enabled — an admin can toggle it in \`/conf action\`.`,
        getEmbedColor(cfg)
      ),
      ephemeral,
    };
  }
  return {
    components: v2Notice(`${icon}   you don't have permission to use moderation commands.`, getEmbedColor(cfg)),
    ephemeral,
  };
}

async function replyNoModPerms(target, cfg, actionKey = null) {
  const p = noModPermsPayload(cfg, typeof target.deferReply === 'function', target?.member || null, actionKey);
  return replyV2(target, p.components, { ephemeral: p.ephemeral });
}

async function isTargetImmune(guild, targetMemberOrId, cfg) {
  const immuneIds = Array.isArray(cfg?.mod_immune_role_ids) ? cfg.mod_immune_role_ids : [];
  if (!immuneIds.length || !guild || !targetMemberOrId) return false;
  const member = typeof targetMemberOrId === 'string'
    ? await guild.members.fetch(targetMemberOrId).catch(() => null)
    : targetMemberOrId;
  if (!member) return false;
  return immuneIds.some(rid => memberHasRole(member, rid));
}

async function replyImmuneBlocked(target, cfg) {
  const icon = getEmoji(cfg, 'modShield');
  const payload = v2Notice(`${icon}   you don't have permission to moderate this user.`, getEmbedColor(cfg));
  const isSlash = typeof target.deferReply === 'function';
  const sent = await replyV2(target, payload, { ephemeral: false, fetchReply: true, allowedMentions: { parse: [] } });
  setTimeout(() => {
    if (isSlash) target.deleteReply().catch(() => {});
    else sent?.delete?.().catch(() => {});
  }, 3000);
  return sent;
}

function defaultAppealFor(cfg, action) {
  return Boolean(cfg?.mod_appeal_defaults?.[action]);
}

function checkHierarchy(guild, modMember, targetMember) {
  if (!targetMember) return { ok: true };
  const cfg = DB.getConfig(guild.id);
  if (Array.isArray(cfg?.mod_immune_role_ids) && cfg.mod_immune_role_ids.some(rid => targetMember.roles?.cache?.has(rid))) {
    return { ok: false, immune: true, reason: "you don't have permission to moderate this user." };
  }
  if (targetMember.id === modMember.id) return { ok: false, reason: 'you cannot target yourself.' };
  if (targetMember.id === guild.client.user?.id) return { ok: false, reason: 'you cannot moderate the bot.' };
  if (targetMember.id === guild.ownerId) return { ok: false, reason: 'you cannot moderate the server owner.' };

  if (!isOwner(modMember.id) && modMember.id !== guild.ownerId) {
    if (targetMember.roles.highest.position >= modMember.roles.highest.position) {
      return { ok: false, reason: 'target has an equal or higher role than you.' };
    }
  }
  const me = guild.members.me;
  if (me && targetMember.roles.highest.position >= me.roles.highest.position) {
    return { ok: false, reason: 'my highest role must sit above the target to moderate them.' };
  }
  return { ok: true };
}

function resolveProofUrl(proofAttachment = null, proofUrlArg = null) {
  if (proofAttachment?.url) return proofAttachment.url;
  if (proofUrlArg && /^https?:\/\/\S+$/i.test(proofUrlArg.trim())) return proofUrlArg.trim();
  return null;
}

function isImageUrl(url) {
  return Boolean(url && /^https?:\/\/.+\.(?:png|jpe?g|gif|webp)(?:\?.*)?$/i.test(url));
}

// Sweep older (>7d) messages from a banned user across readable channels when "Delete ALL messages" is requested
async function sweepOlderUserMessages(guild, targetUserId, { maxPerChannel = 400 } = {}) {
  const me = guild.members.me;
  if (!me) return 0;

  const channels = [];
  await guild.channels.fetch().catch(() => null);
  for (const ch of guild.channels.cache.values()) {
    if (!ch?.isTextBased?.()) continue;
    const perms = ch.permissionsFor(me);
    if (perms?.has(P.ViewChannel) && perms?.has(P.ReadMessageHistory) && perms?.has(P.ManageMessages)) {
      channels.push(ch);
    }
  }

  const bulkCutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
  let totalDeleted = 0;

  for (const ch of channels) {
    let before = undefined;
    let scanned = 0;
    const bulkTargets = [];
    const oldTargets = [];

    while (scanned < maxPerChannel) {
      const batch = await ch.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
      if (!batch?.size) break;
      scanned += batch.size;
      for (const m of batch.values()) {
        if (m.author?.id === targetUserId) {
          if (m.createdTimestamp > bulkCutoff) bulkTargets.push(m);
          else oldTargets.push(m);
        }
      }
      if (batch.size < 100) break;
      before = batch.last()?.id;
      if (!before) break;
    }

    for (let i = 0; i < bulkTargets.length; i += 100) {
      const chunk = bulkTargets.slice(i, i + 100);
      if (chunk.length === 1) {
        const ok = await chunk[0].delete().then(() => true).catch(() => false);
        if (ok) totalDeleted += 1;
      } else {
        const res = await ch.bulkDelete(chunk, true).catch(() => null);
        totalDeleted += res?.size || 0;
      }
    }

    for (const m of oldTargets.slice(0, 50)) {
      const ok = await m.delete().then(() => true).catch(() => false);
      if (ok) totalDeleted += 1;
    }
  }

  return totalDeleted;
}

// ── DM Receipt + Appeal Button ──────────────────────────────────
async function sendPunishmentDm(guild, caseEntry) {
  const cfg = DB.getConfig(guild.id);
  const user = await guild.client.users.fetch(caseEntry.target_id).catch(() => null);
  if (!user) return false;

  const actionNames = {
    ban: 'banned',
    hardban: 'hardbanned',
    mute: 'muted',
    jail: 'jailed',
    unjail: 'unjailed',
    imute: 'image-muted',
    iunmute: 'image-unmuted',
    rmute: 'reaction-muted',
    runmute: 'reaction-unmuted',
    strip: 'stripped of dangerous roles',
    forcenick: 'nickname-locked',
    warn: 'warned',
    kick: 'kicked',
    softban: 'softbanned',
  };
  const label = actionNames[caseEntry.action] || caseEntry.action;
  const reasonText = caseEntry.reason || 'No reason provided.';
  const icon = getEmoji(
    cfg,
    caseEntry.action === 'warn'
      ? 'modWarn'
      : ['mute', 'jail', 'imute', 'rmute'].includes(caseEntry.action)
        ? 'modCuffs'
        : ['unjail', 'iunmute', 'runmute'].includes(caseEntry.action)
          ? 'check'
          : 'modBan'
  );
  const scr = getEmoji(cfg, 'scroll');

  const lines = [
    `**action**  ·  **${label}**`,
    caseEntry.duration_ms
      ? `**duration**  ·  **${fmtDuration(caseEntry.duration_ms)}**${caseEntry.expires_at ? `  *(ends <t:${Math.floor(caseEntry.expires_at / 1000)}:R>)*` : ''}`
      : null,
    '',
    `${scr}   **reason**`,
    `> *${reasonText}*`,
  ].filter(v => v !== null);

  if (caseEntry.proof_url && !isImageUrl(caseEntry.proof_url)) {
    lines.push('', `**proof**  ·  ${caseEntry.proof_url}`);
  }

  const innerRows = [];
  if (caseEntry.appealable && cfg?.mod_appeal_channel_id) {
    const appealActionWords = { ban: 'ban', mute: 'mute', warn: 'warning', kick: 'kick', softban: 'softban' };
    const btn = new ButtonBuilder()
      .setCustomId(`mod_app:open:${guild.id}:${caseEntry.case_num}`)
      .setLabel(`appeal ${appealActionWords[caseEntry.action] || 'punishment'}`)
      .setStyle(ButtonStyle.Secondary);
    const mailEmoji = parseEmojiObject(getEmoji(cfg, 'modMail'));
    if (mailEmoji) try { btn.setEmoji(mailEmoji); } catch (_) {}
    innerRows.push(new ActionRowBuilder().addComponents(btn));
  }

  const sent = await sendV2(user, v2ModPanel({
    title: `${icon}   **moderation notice  ·  you were ${label}**`,
    subtitle: `${guild.name}  ·  case #${caseEntry.case_num}`,
    body: lines.join('\n'),
    imageUrl: isImageUrl(caseEntry.proof_url) ? caseEntry.proof_url : null,
    footer: innerRows.length
      ? 'if you believe this was a mistake, submit an appeal below'
      : `${guild.name} moderation`,
    innerRows,
    accentColor: getEmbedColor(cfg),
  }), { guildId: guild.id }).catch(() => null);

  return Boolean(sent);
}

// ── Core Punishment Executors ───────────────────────────────────
async function executeBan(guild, modMember, {
  targetUser, reason = 'No reason provided.', durationMs = null,
  deleteSeconds = 0, proofUrl = null, appeal = null, soft = false,
}) {
  const cfg = DB.getConfig(guild.id);
  const targetMember = await guild.members.fetch(targetUser.id).catch(() => null);
  const h = checkHierarchy(guild, modMember, targetMember);
  if (!h.ok) return { ok: false, error: h.reason };

  if (targetMember && !targetMember.bannable) {
    return { ok: false, error: 'Discord prevents me from banning this user (missing Ban Members permission or role position).' };
  }

  const deleteAll = Number(deleteSeconds) === -1;
  const nativeDeleteSec = deleteAll
    ? 604800
    : Math.max(0, Math.min(604800, Number(deleteSeconds) || 0));

  const appealable = soft ? false : (typeof appeal === 'boolean' ? appeal : defaultAppealFor(cfg, 'ban'));
  const expiresAt = (!soft && durationMs) ? (Date.now() + durationMs) : null;

  const entry = DB.addModCase({
    guildId: guild.id,
    action: soft ? 'softban' : 'ban',
    targetId: targetUser.id,
    targetTag: targetUser.tag || targetUser.username || targetUser.id,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    durationMs: soft ? null : durationMs,
    expiresAt,
    proofUrl,
    appealable,
    active: !soft,
  });

  const dmSent = await sendPunishmentDm(guild, entry);

  markModHandled(guild.id, 'ban', targetUser.id);
  await guild.bans.create(targetUser.id, {
    deleteMessageSeconds: nativeDeleteSec,
    reason: `Case #${entry.case_num} by ${modMember.user.tag}: ${reason}`,
  });

  let sweptOlder = 0;
  if (deleteAll) {
    sweptOlder = await sweepOlderUserMessages(guild, targetUser.id).catch(() => 0);
  }

  if (soft) {
    markModHandled(guild.id, 'unban', targetUser.id);
    await guild.bans.remove(targetUser.id, `Softban Case #${entry.case_num}`).catch(() => {});
  } else if (expiresAt) {
    DB.addModTimer({ guildId: guild.id, userId: targetUser.id, kind: 'ban', caseNum: entry.case_num, expiresAt });
  }

  await logActionCase(guild, entry);

  const icon = getEmoji(cfg, 'modBan');
  const pin = getEmoji(cfg, 'pin');
  const del = getEmoji(cfg, 'modDelete');
  const scr = getEmoji(cfg, 'scroll');
  const st  = getEmoji(cfg, 'starOut');

  const purgeLine = deleteAll
    ? `${del}   **messages**  ·  all messages purged (7d native${sweptOlder ? ` + ${sweptOlder} older` : ''})\n`
    : nativeDeleteSec > 0
      ? `${del}   **messages**  ·  last ${fmtDuration(nativeDeleteSec * 1000)} purged\n`
      : '';

  return {
    ok: true,
    caseEntry: entry,
    dmSent,
    panel: v2ModPanel({
      title: `${icon}   **case #${entry.case_num}  ·  member ${soft ? 'softbanned' : 'banned'}**`,
      subtitle: `moderator  ·  ${modMember.user.tag}`,
      body:
        `${pin}   **target**  ·  <@${targetUser.id}>  *(\`${targetUser.tag || targetUser.id}\`)*\n` +
        `${st}   **duration**  ·  ${entry.duration_ms ? `**${fmtDuration(entry.duration_ms)}**  *(expires <t:${Math.floor(entry.expires_at / 1000)}:R>)*` : '**permanent**'}\n` +
        purgeLine +
        `\n${scr}   **reason**\n> *${entry.reason}*`,
      footer: `${!soft ? `appealable · ${entry.appealable ? 'yes' : 'no'}   ·   ` : ''}dm · ${dmSent ? 'sent' : 'closed / failed'}`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

async function executeUnban(guild, modMember, { userId, reason = 'No reason provided.' }) {
  const cfg = DB.getConfig(guild.id);
  if (Array.isArray(cfg?.mod_hardban_ids) && cfg.mod_hardban_ids.includes(String(userId))) {
    return { ok: false, error: `<@${userId}> is **hardbanned** — an Admin must lift it via \`/hardban remove\`.` };
  }
  const banInfo = await guild.bans.fetch(userId).catch(() => null);
  if (!banInfo) return { ok: false, error: `user \`${userId}\` is not currently banned.` };

  markModHandled(guild.id, 'unban', userId);
  await guild.bans.remove(userId, `By ${modMember.user.tag}: ${reason}`);
  DB.deleteModTimer(guild.id, userId, 'ban');

  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'unban',
    targetId: userId,
    targetTag: banInfo.user?.tag || userId,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    active: false,
  });
  await logActionCase(guild, entry);

  const icon = getEmoji(cfg, 'check');
  const pin  = getEmoji(cfg, 'pin');
  const scr  = getEmoji(cfg, 'scroll');

  return {
    ok: true,
    caseEntry: entry,
    panel: v2ModPanel({
      title: `${icon}   **case #${entry.case_num}  ·  member unbanned**`,
      subtitle: `moderator  ·  ${modMember.user.tag}`,
      body:
        `${pin}   **target**  ·  <@${userId}>  *(\`${banInfo.user?.tag || userId}\`)*\n\n` +
        `${scr}   **reason**\n> *${entry.reason}*`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

async function executeKick(guild, modMember, { targetMember, reason = 'No reason provided.', proofUrl = null, appeal = null }) {
  const cfg = DB.getConfig(guild.id);
  const h = checkHierarchy(guild, modMember, targetMember);
  if (!h.ok) return { ok: false, error: h.reason };
  if (!targetMember.kickable) return { ok: false, error: 'I lack Kick Members permission or role height to kick this user.' };

  const appealable = typeof appeal === 'boolean' ? appeal : defaultAppealFor(cfg, 'kick');
  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'kick',
    targetId: targetMember.id,
    targetTag: targetMember.user.tag,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    proofUrl,
    appealable,
    active: false,
  });

  const dmSent = await sendPunishmentDm(guild, entry);
  markModHandled(guild.id, 'kick', targetMember.id);
  await targetMember.kick(`Case #${entry.case_num} by ${modMember.user.tag}: ${reason}`);
  await logActionCase(guild, entry);

  const icon = getEmoji(cfg, 'modExcl');
  const pin  = getEmoji(cfg, 'pin');
  const scr  = getEmoji(cfg, 'scroll');

  return {
    ok: true,
    caseEntry: entry,
    panel: v2ModPanel({
      title: `${icon}   **case #${entry.case_num}  ·  member kicked**`,
      subtitle: `moderator  ·  ${modMember.user.tag}`,
      body:
        `${pin}   **target**  ·  <@${targetMember.id}>  *(\`${targetMember.user.tag}\`)*\n\n` +
        `${scr}   **reason**\n> *${entry.reason}*`,
      footer: `appealable · ${entry.appealable ? 'yes' : 'no'}   ·   dm · ${dmSent ? 'sent' : 'closed / failed'}`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

async function executeMute(guild, modMember, {
  targetMember, durationMs, reason = 'No reason provided.', proofUrl = null, appeal = null,
}) {
  const cfg = DB.getConfig(guild.id);
  const h = checkHierarchy(guild, modMember, targetMember);
  if (!h.ok) return { ok: false, error: h.reason };
  if (!durationMs || durationMs < 60_000) {
    return { ok: false, error: 'duration must be at least `1m` (e.g. `10m`, `1h`, `1d`, `7d`).' };
  }

  const useRole = durationMs > MAX_TIMEOUT_MS || Boolean(cfg?.mod_mute_role_id);
  const muteRoleId = cfg?.mod_mute_role_id || null;

  if (durationMs > MAX_TIMEOUT_MS && !muteRoleId) {
    return {
      ok: false,
      error: 'Discord timeouts cap at **28 days** — set a mute role via `/conf mod mute-role` for longer mutes.',
    };
  }

  const expiresAt = Date.now() + durationMs;
  const appealable = typeof appeal === 'boolean' ? appeal : defaultAppealFor(cfg, 'mute');

  if (muteRoleId) {
    const role = guild.roles.cache.get(muteRoleId) || await guild.roles.fetch(muteRoleId).catch(() => null);
    if (!role) return { ok: false, error: 'configured mute role no longer exists — re-set `/conf mod mute-role`.' };
    await targetMember.roles.add(role, `Mute by ${modMember.user.tag}: ${reason}`);
  }
  if (durationMs <= MAX_TIMEOUT_MS && targetMember.moderatable) {
    await targetMember.timeout(durationMs, `Mute by ${modMember.user.tag}: ${reason}`).catch(() => {});
  } else if (!useRole && !targetMember.moderatable) {
    return { ok: false, error: 'I lack Moderate Members permission or role height to timeout this user.' };
  }

  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'mute',
    targetId: targetMember.id,
    targetTag: targetMember.user.tag,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    durationMs,
    expiresAt,
    proofUrl,
    appealable,
    active: true,
  });

  if (muteRoleId) {
    DB.addModTimer({ guildId: guild.id, userId: targetMember.id, kind: 'mute', caseNum: entry.case_num, roleId: muteRoleId, expiresAt });
  }

  const dmSent = await sendPunishmentDm(guild, entry);
  await logActionCase(guild, entry);

  const icon = getEmoji(cfg, 'modCuffs');
  const pin  = getEmoji(cfg, 'pin');
  const st   = getEmoji(cfg, 'starOut');
  const scr  = getEmoji(cfg, 'scroll');

  return {
    ok: true,
    caseEntry: entry,
    panel: v2ModPanel({
      title: `${icon}   **case #${entry.case_num}  ·  member muted**`,
      subtitle: `moderator  ·  ${modMember.user.tag}`,
      body:
        `${pin}   **target**  ·  <@${targetMember.id}>  *(\`${targetMember.user.tag}\`)*\n` +
        `${st}   **duration**  ·  **${fmtDuration(durationMs)}**  *(expires <t:${Math.floor(expiresAt / 1000)}:R>)*\n\n` +
        `${scr}   **reason**\n> *${entry.reason}*`,
      footer: `appealable · ${entry.appealable ? 'yes' : 'no'}   ·   dm · ${dmSent ? 'sent' : 'closed / failed'}`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

async function executeUnmute(guild, modMember, { targetMember, reason = 'No reason provided.' }) {
  const cfg = DB.getConfig(guild.id);
  const muteRoleId = cfg?.mod_mute_role_id || null;
  const hasTimeout = Boolean(targetMember.communicationDisabledUntilTimestamp && targetMember.communicationDisabledUntilTimestamp > Date.now());
  const hasRole = Boolean(muteRoleId && targetMember.roles.cache.has(muteRoleId));

  if (!hasTimeout && !hasRole) {
    return { ok: false, error: `<@${targetMember.id}> is not currently muted or timed out.` };
  }

  if (hasTimeout && targetMember.moderatable) {
    await targetMember.timeout(null, `Unmuted by ${modMember.user.tag}: ${reason}`).catch(() => {});
  }
  if (hasRole) {
    await targetMember.roles.remove(muteRoleId, `Unmuted by ${modMember.user.tag}: ${reason}`).catch(() => {});
  }
  DB.deleteModTimer(guild.id, targetMember.id, 'mute');

  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'unmute',
    targetId: targetMember.id,
    targetTag: targetMember.user.tag,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    active: false,
  });
  await logActionCase(guild, entry);

  const icon = getEmoji(cfg, 'check');
  const pin  = getEmoji(cfg, 'pin');
  const scr  = getEmoji(cfg, 'scroll');

  return {
    ok: true,
    caseEntry: entry,
    panel: v2ModPanel({
      title: `${icon}   **case #${entry.case_num}  ·  member unmuted**`,
      subtitle: `moderator  ·  ${modMember.user.tag}`,
      body:
        `${pin}   **target**  ·  <@${targetMember.id}>  *(\`${targetMember.user.tag}\`)*\n\n` +
        `${scr}   **reason**\n> *${entry.reason}*`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

async function executeWarn(guild, modMember, { targetMember, reason, proofUrl = null, appeal = null }) {
  const cfg = DB.getConfig(guild.id);
  const h = checkHierarchy(guild, modMember, targetMember);
  if (!h.ok) return { ok: false, error: h.reason };

  const appealable = typeof appeal === 'boolean' ? appeal : defaultAppealFor(cfg, 'warn');
  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'warn',
    targetId: targetMember.id,
    targetTag: targetMember.user.tag,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    proofUrl,
    appealable,
    active: true,
  });

  const activeWarns = DB.getActiveWarningsForUser(guild.id, targetMember.id).length;
  const dmSent = await sendPunishmentDm(guild, entry);
  await logActionCase(guild, entry);
  const escalationNote = await require('./modPremium').handleWarnEscalation(guild, modMember, targetMember, activeWarns).catch(() => null);

  const icon = getEmoji(cfg, 'modWarn');
  const pin  = getEmoji(cfg, 'pin');
  const st   = getEmoji(cfg, 'starOut');
  const scr  = getEmoji(cfg, 'scroll');

  return {
    ok: true,
    caseEntry: entry,
    escalationNote,
    panel: v2ModPanel({
      title: `${icon}   **case #${entry.case_num}  ·  member warned**`,
      subtitle: `moderator  ·  ${modMember.user.tag}`,
      body:
        `${pin}   **target**  ·  <@${targetMember.id}>  *(\`${targetMember.user.tag}\`)*\n` +
        `${st}   **active warnings**  ·  **${activeWarns}**` +
        (escalationNote ? `\n${getEmoji(cfg, 'modHammer')}   **escalation**  ·  ${escalationNote}` : '') +
        `\n\n${scr}   **reason**\n> *${entry.reason}*`,
      footer: `appealable · ${entry.appealable ? 'yes' : 'no'}   ·   dm · ${dmSent ? 'sent' : 'closed / failed'}`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

async function executeChannelLock(guild, modMember, channel, lock = true, reason = 'No reason provided.') {
  const cfg = DB.getConfig(guild.id);
  await channel.permissionOverwrites.edit(guild.roles.everyone, {
    SendMessages: lock ? false : null,
    SendMessagesInThreads: lock ? false : null,
  }, { reason: `${lock ? 'Locked' : 'Unlocked'} by ${modMember.user.tag}: ${reason}` });

  const entry = DB.addModCase({
    guildId: guild.id,
    action: lock ? 'lock' : 'unlock',
    targetId: channel.id,
    targetTag: `#${channel.name}`,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    active: false,
  });
  await logActionCase(guild, entry);

  return v2ModPanel({
    title: `${getEmoji(cfg, lock ? 'modLock' : 'modUnlock')}   **channel ${lock ? 'locked' : 'unlocked'}**`,
    body: `**channel**  ·  <#${channel.id}>\n**reason**  ·  *${reason}*`,
    footer: `case #${entry.case_num}`,
    accentColor: getEmbedColor(cfg),
  });
}

function saveHideMessages(guildId, channelId, info) {
  const map = { ...(DB.getConfig(guildId)?.hidden_channel_msgs || {}) };
  if (info) map[channelId] = info;
  else delete map[channelId];
  DB.setConfigField(guildId, 'hidden_channel_msgs', map);
}

async function cleanupHideMessages(guild, channelId) {
  const map = DB.getConfig(guild.id)?.hidden_channel_msgs || {};
  const saved = map[channelId];
  if (!saved) return;
  saveHideMessages(guild.id, channelId, null);

  const msgChId = saved.msgChannelId || channelId;
  const ch = guild.channels.cache.get(msgChId) || await guild.channels.fetch(msgChId).catch(() => null);
  if (!ch?.isTextBased?.()) return;

  for (const mid of [saved.hideCmdMsgId, saved.hideReplyMsgId]) {
    if (!mid) continue;
    const msg = await ch.messages.fetch(mid).catch(() => null);
    if (msg) await msg.delete().catch(() => {});
  }
}

async function executeChannelVisibility(guild, modMember, channel, hide = true, reason = 'No reason provided.') {
  const cfg = DB.getConfig(guild.id);
  await channel.permissionOverwrites.edit(guild.roles.everyone, {
    ViewChannel: hide ? false : null,
  }, { reason: `${hide ? 'Hidden' : 'Unhidden'} by ${modMember.user.tag}: ${reason}` });

  return v2ModPanel({
    title: `${getEmoji(cfg, hide ? 'modLock' : 'modEye')}   **channel ${hide ? 'hidden' : 'unhidden'}**`,
    body: `**channel**  ·  <#${channel.id}>${reason && reason !== 'No reason provided.' ? `\n**reason**  ·  *${reason}*` : ''}`,
    footer: `by ${modMember.user.tag}`,
    accentColor: getEmbedColor(cfg),
  });
}

async function executeChannelAdd(guild, modMember, channel, targetUser) {
  const cfg = DB.getConfig(guild.id);
  try {
    if (channel.isThread?.()) {
      await channel.members.add(targetUser.id);
    } else if (channel.permissionOverwrites?.edit) {
      await channel.permissionOverwrites.edit(targetUser.id, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true,
        EmbedLinks: true,
        AttachFiles: true,
        UseExternalEmojis: true,
      }, { reason: `Added to #${channel.name} by ${modMember.user.tag}` });
    } else {
      return { ok: false, error: 'this channel does not support permission overwrites.' };
    }
  } catch (err) {
    return { ok: false, error: err?.message || 'failed updating channel permissions — check Zuko role hierarchy.' };
  }

  return {
    ok: true,
    panel: v2ModPanel({
      title: `${getEmoji(cfg, 'check')}   **user added to channel**`,
      body:
        `**user**  ·  <@${targetUser.id}>  *(\`${targetUser.tag || targetUser.username || targetUser.id}\`)*\n` +
        `**channel**  ·  <#${channel.id}>\n` +
        `**perms**  ·  \`view\`, \`send\`, \`history\`, \`embed links\`, \`external emojis\`, \`attach files\``,
      footer: `by ${modMember.user.tag}`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

async function executePurge(guild, modMember, channel, amount, {
  user = null, botsOnly = false, contains = null, hasFilter = null,
} = {}) {
  const cfg = DB.getConfig(guild.id);
  const clamped = Math.max(1, Math.min(100, Number(amount) || 10));
  const fetched = await channel.messages.fetch({ limit: Math.min(100, clamped + 1) }).catch(() => null);
  if (!fetched) return { ok: false, error: 'could not fetch messages in this channel.' };

  const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
  let candidates = [...fetched.values()].filter(m => m.createdTimestamp > cutoff);
  if (user) candidates = candidates.filter(m => m.author?.id === user.id);
  if (botsOnly) candidates = candidates.filter(m => m.author?.bot);
  if (contains) {
    const q = contains.toLowerCase();
    candidates = candidates.filter(m => (m.content || '').toLowerCase().includes(q));
  }
  if (hasFilter === 'links') {
    candidates = candidates.filter(m => /https?:\/\/\S+/i.test(m.content || ''));
  } else if (hasFilter === 'images') {
    candidates = candidates.filter(m => m.attachments?.size > 0 || m.embeds?.some(e => e.image || e.thumbnail));
  } else if (hasFilter === 'embeds') {
    candidates = candidates.filter(m => (m.embeds?.length || 0) > 0);
  } else if (hasFilter === 'mentions') {
    candidates = candidates.filter(m => m.mentions?.users?.size > 0 || m.mentions?.roles?.size > 0 || m.mentions?.everyone);
  }
  candidates = candidates.slice(0, clamped);
  if (!candidates.length) return { ok: false, error: 'no matching messages under 14 days old found to delete.' };

  const deleted = await channel.bulkDelete(candidates, true).catch(() => null);
  if (!deleted) return { ok: false, error: 'failed to delete messages (check Manage Messages permission).' };

  const filterNote = [
    user ? `user=${user.tag || user.id}` : null,
    botsOnly ? 'bots' : null,
    hasFilter ? `has=${hasFilter}` : null,
    contains ? `match="${contains.slice(0, 30)}"` : null,
  ].filter(Boolean).join(', ');

  const purgeCase = DB.addModCase({
    guildId: guild.id,
    action: 'purge',
    targetId: channel.id,
    targetTag: `#${channel.name}`,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason: `Purged ${deleted.size} message(s)${filterNote ? ` (${filterNote})` : ''}`,
    active: false,
  });
  await logActionCase(guild, purgeCase);

  return {
    ok: true,
    count: deleted.size,
    panel: v2ModPanel({
      title: `${getEmoji(cfg, 'modDelete')}   **purged ${deleted.size} message(s)**`,
      body: `**channel**  ·  <#${channel.id}>${user ? `\n**filtered user**  ·  <@${user.id}>` : ''}${hasFilter ? `\n**filter**  ·  \`${hasFilter}\`` : ''}`,
      footer: `case #${purgeCase.case_num}  ·  by ${modMember.user.tag}`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

// ── Appeal Queue UI & Interactions ──────────────────────────────
function buildAppealStaffPanel(guild, cfg, appeal, caseEntry) {
  const resolved = appeal.status !== 'pending';
  const statusBadge = appeal.status === 'approved' ? 'approved' : appeal.status === 'denied' ? 'denied' : 'pending review';

  const lines = [
    `**applicant**  ·  <@${appeal.user_id}> (\`${appeal.user_tag || appeal.user_id}\`)`,
    `**case**  ·  \`#${appeal.case_num}\` (${appeal.action})`,
    `**original reason**  ·  *${caseEntry?.reason || 'n/a'}*`,
    `**status**  ·  **${statusBadge}**`,
    '',
    `**why should this be lifted?**\n> ${appeal.reason_text}`,
    appeal.extra_text ? `\n**extra context**\n${appeal.extra_text}` : null,
    appeal.reviewed_by ? `\n**reviewed by**  ·  <@${appeal.reviewed_by}>${appeal.review_note ? ` — ${appeal.review_note}` : ''}` : null,
  ].filter(v => v !== null);

  const approveBtn = new ButtonBuilder()
    .setCustomId(`mod_app:approve:${guild.id}:${appeal.id}`)
    .setLabel('approve')
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(resolved);
  const denyBtn = new ButtonBuilder()
    .setCustomId(`mod_app:deny:${guild.id}:${appeal.id}`)
    .setLabel('deny')
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(resolved);

  const ck = parseEmojiObject(getEmoji(cfg, 'check'));
  const cr = parseEmojiObject(getEmoji(cfg, 'cross'));
  if (ck) try { approveBtn.setEmoji(ck); } catch (_) {}
  if (cr) try { denyBtn.setEmoji(cr); } catch (_) {}

  return v2ModPanel({
    title: `${getEmoji(cfg, 'modMail')}   **appeal #${appeal.id}  ·  case #${appeal.case_num}**`,
    body: lines.join('\n'),
    footer: `submitted <t:${Math.floor(appeal.created_at / 1000)}:f>`,
    innerRows: [new ActionRowBuilder().addComponents(approveBtn, denyBtn)],
    accentColor: getEmbedColor(cfg),
  });
}

async function resolveAppealDecision(guild, reviewerId, appealId, approved, note = null) {
  const appeal = DB.getAppealById(appealId);
  if (!appeal || appeal.guild_id !== guild.id) return { ok: false, error: 'appeal not found.' };
  if (appeal.status !== 'pending') return { ok: false, error: `appeal #${appealId} was already ${appeal.status}.` };

  const cfg = DB.getConfig(guild.id);
  const caseEntry = DB.getModCase(guild.id, appeal.case_num);

  DB.updateAppeal(appeal.id, {
    status: approved ? 'approved' : 'denied',
    reviewed_by: reviewerId,
    review_note: note || null,
    reviewed_at: Date.now(),
  });

  if (approved && caseEntry) {
    if (caseEntry.action === 'ban') {
      markModHandled(guild.id, 'unban', appeal.user_id);
      await guild.bans.remove(appeal.user_id, `Appeal #${appeal.id} approved`).catch(() => {});
      DB.deleteModTimer(guild.id, appeal.user_id, 'ban');
      DB.updateModCase(guild.id, caseEntry.case_num, { active: false });
    } else if (caseEntry.action === 'mute') {
      const m = await guild.members.fetch(appeal.user_id).catch(() => null);
      if (m) {
        if (m.moderatable) await m.timeout(null, `Appeal #${appeal.id} approved`).catch(() => {});
        if (cfg?.mod_mute_role_id && m.roles.cache.has(cfg.mod_mute_role_id)) {
          await m.roles.remove(cfg.mod_mute_role_id, `Appeal #${appeal.id} approved`).catch(() => {});
        }
      }
      DB.deleteModTimer(guild.id, appeal.user_id, 'mute');
      DB.updateModCase(guild.id, caseEntry.case_num, { active: false });
    } else {
      DB.updateModCase(guild.id, caseEntry.case_num, { active: false });
    }

    const logFollowup = DB.addModCase({
      guildId: guild.id,
      action: caseEntry.action === 'ban' ? 'unban' : caseEntry.action === 'mute' ? 'unmute' : caseEntry.action,
      targetId: appeal.user_id,
      targetTag: appeal.user_tag || appeal.user_id,
      modId: reviewerId,
      reason: `Appeal #${appeal.id} approved for Case #${appeal.case_num}${note ? ` — ${note}` : ''}`,
      active: false,
    });
    await logActionCase(guild, logFollowup);
  }

  const freshAppeal = DB.getAppealById(appeal.id);
  if (freshAppeal.staff_channel_id && freshAppeal.staff_message_id) {
    const ch = guild.channels.cache.get(freshAppeal.staff_channel_id)
      || await guild.channels.fetch(freshAppeal.staff_channel_id).catch(() => null);
    const msg = ch ? await ch.messages.fetch(freshAppeal.staff_message_id).catch(() => null) : null;
    if (msg) {
      await msg.edit(v2Payload(buildAppealStaffPanel(guild, cfg, freshAppeal, caseEntry), {
        allowedMentions: { parse: [] },
        guildId: guild.id,
      })).catch(() => {});
    }
  }

  const user = await guild.client.users.fetch(appeal.user_id).catch(() => null);
  if (user) {
    const reviewer = await guild.client.users.fetch(reviewerId).catch(() => null);
    const staffLabel = reviewer ? `<@${reviewerId}> (\`${reviewer.tag || reviewer.username}\`)` : `<@${reviewerId}>`;
    await sendV2(user, v2ModPanel({
      title: `${getEmoji(cfg, approved ? 'check' : 'cross')}   **appeal #${appeal.id} ${approved ? 'approved' : 'denied'}**`,
      body:
        `**${approved ? 'approved by' : 'reviewed by'}**  ·  ${staffLabel}\n` +
        `**case**  ·  \`#${appeal.case_num}\` (${appeal.action})` +
        (note ? `\n**staff note**  ·  ${note}` : ''),
      accentColor: getEmbedColor(cfg),
    }), { allowedMentions: { parse: [] }, guildId: guild.id }).catch(() => {});
  }

  return { ok: true, appeal: freshAppeal };
}

async function handleModAppealInteraction(client, interaction) {
  if (!interaction.customId?.startsWith('mod_app:')) return false;
  const [, action, guildId, idStr] = interaction.customId.split(':');
  const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
  if (!guild) {
    await replyV2(interaction, v2Notice('✕   server not found.'), { ephemeral: true });
    return true;
  }
  const cfg = DB.getConfig(guild.id);

  if (interaction.isButton() && action === 'open') {
    const caseNum = Number(idStr);
    const c = DB.getModCase(guild.id, caseNum);
    if (!c || c.target_id !== interaction.user.id || !c.appealable) {
      await replyV2(interaction, v2Notice(`${getEmoji(cfg, 'cross')}   this case is not eligible for appeal.`), { ephemeral: true, guildId: guild.id });
      return true;
    }
    const existing = DB.getAppealByCase(guild.id, caseNum);
    if (existing) {
      await replyV2(interaction, v2Notice(`${getEmoji(cfg, 'modInfo')}   you already submitted appeal #${existing.id} (${existing.status}).`), { ephemeral: true, guildId: guild.id });
      return true;
    }

    const modal = new ModalBuilder()
      .setCustomId(`mod_app:submit:${guild.id}:${caseNum}`)
      .setTitle(`Appeal Case #${caseNum}`);
    modal.addLabelComponents(
      new LabelBuilder().setLabel('Why should this punishment be lifted?').setTextInputComponent(
        new TextInputBuilder().setCustomId('why').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1000)
      ),
      new LabelBuilder().setLabel('Extra context or proof links (optional)').setTextInputComponent(
        new TextInputBuilder().setCustomId('extra').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(400)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && action === 'submit') {
    const caseNum = Number(idStr);
    const c = DB.getModCase(guild.id, caseNum);
    if (!c || c.target_id !== interaction.user.id || !c.appealable) {
      await replyV2(interaction, v2Notice(`${getEmoji(cfg, 'cross')}   this case is no longer appealable.`), { ephemeral: true, guildId: guild.id });
      return true;
    }
    if (DB.getAppealByCase(guild.id, caseNum)) {
      await replyV2(interaction, v2Notice(`${getEmoji(cfg, 'modInfo')}   you already submitted an appeal for this case.`), { ephemeral: true, guildId: guild.id });
      return true;
    }
    const chId = cfg?.mod_appeal_channel_id;
    const staffCh = chId ? (guild.channels.cache.get(chId) || await guild.channels.fetch(chId).catch(() => null)) : null;
    if (!staffCh?.isTextBased?.()) {
      await replyV2(interaction, v2Notice(`${getEmoji(cfg, 'cross')}   staff has not configured an appeals review channel yet.`), { ephemeral: true, guildId: guild.id });
      return true;
    }

    await interaction.deferReply({ ephemeral: true });
    const why = interaction.fields.getTextInputValue('why').trim();
    const extra = interaction.fields.fields.has('extra') ? interaction.fields.getTextInputValue('extra').trim() : null;

    const appeal = DB.addAppeal({
      guildId: guild.id,
      caseNum,
      userId: interaction.user.id,
      userTag: interaction.user.tag,
      action: c.action,
      reasonText: why,
      extraText: extra,
      staffChannelId: staffCh.id,
    });

    const sent = await sendV2(staffCh, buildAppealStaffPanel(guild, cfg, appeal, c), {
      allowedMentions: { parse: [] },
      guildId: guild.id,
    });
    if (sent) DB.updateAppeal(appeal.id, { staff_message_id: sent.id });

    await replyV2(interaction, v2Notice(`${getEmoji(cfg, 'check')}   submitted **appeal #${appeal.id}** for case #${caseNum} — staff will review it shortly.`), {
      ephemeral: true,
      guildId: guild.id,
    });
    return true;
  }

  if (interaction.isButton() && (action === 'approve' || action === 'deny')) {
    const member = await guild.members.fetch(interaction.user.id).catch(() => null);
    if (!isModAuthorized(member, cfg, P.BanMembers, 'appeals')) {
      return replyNoModPerms(interaction, cfg);
    }
    const appealId = Number(idStr);
    if (action === 'approve') {
      await interaction.deferReply({ ephemeral: true });
      const res = await resolveAppealDecision(guild, interaction.user.id, appealId, true);
      if (!res.ok) return replyV2(interaction, v2Notice(`${getEmoji(cfg, 'cross')}   ${res.error}`), { ephemeral: true, guildId: guild.id });
      return replyV2(interaction, v2Notice(`${getEmoji(cfg, 'check')}   approved **appeal #${appealId}**.`), { ephemeral: true, guildId: guild.id });
    }
    const modal = new ModalBuilder()
      .setCustomId(`mod_app:deny_submit:${guild.id}:${appealId}`)
      .setTitle(`Deny Appeal #${appealId}`);
    modal.addLabelComponents(
      new LabelBuilder().setLabel('Denial reason (optional)').setTextInputComponent(
        new TextInputBuilder().setCustomId('note').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(300)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && action === 'deny_submit') {
    const member = await guild.members.fetch(interaction.user.id).catch(() => null);
    if (!isModAuthorized(member, cfg, P.BanMembers, 'appeals')) return replyNoModPerms(interaction, cfg);
    const appealId = Number(idStr);
    const note = interaction.fields.fields.has('note') ? interaction.fields.getTextInputValue('note').trim() : null;
    await interaction.deferReply({ ephemeral: true });
    const res = await resolveAppealDecision(guild, interaction.user.id, appealId, false, note);
    if (!res.ok) return replyV2(interaction, v2Notice(`${getEmoji(cfg, 'cross')}   ${res.error}`), { ephemeral: true, guildId: guild.id });
    return replyV2(interaction, v2Notice(`${getEmoji(cfg, 'cross')}   denied **appeal #${appealId}**.`), { ephemeral: true, guildId: guild.id });
  }

  return false;
}

// ── Warnings, Modlogs & Case View Cards ─────────────────────────
function buildModLogsPanel(guild, cfg, targetUser, cases, page = 1) {
  const pageSize = 6;
  const totalPages = Math.max(1, Math.ceil(cases.length / pageSize));
  const safePage = Math.max(1, Math.min(page, totalPages));
  const slice = cases.slice((safePage - 1) * pageSize, safePage * pageSize);

  const lines = slice.length
    ? slice.map(c =>
        `**#${c.case_num}**  ·  \`${c.action}\`${c.action === 'warn' && c.active === false ? ' *(cleared)*' : ''}` +
        `  ·  <t:${Math.floor(c.created_at / 1000)}:d>\n› ${c.reason}  *(by <@${c.mod_id}>)*`
      ).join('\n\n')
    : '*no moderation cases recorded for this user.*';

  return v2ModPanel({
    title: `${getEmoji(cfg, 'modInfo')}   **modlogs  ·  ${targetUser.tag || targetUser.id}**`,
    body: lines,
    footer: `total ${cases.length} case(s)  ·  page ${safePage}/${totalPages}`,
    accentColor: getEmbedColor(cfg),
  });
}

async function sendModLogsCard(target, targetUser) {
  const gid = target.guild.id;
  const cfg = DB.getConfig(gid);
  const cases = DB.getModCasesForUser(gid, targetUser.id);
  const totalPages = Math.max(1, Math.ceil(cases.length / 6));
  let page = 1;

  const makeRow = (disabled = false) => totalPages > 1 ? [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ml_prev').setLabel('◀').setStyle(ButtonStyle.Secondary).setDisabled(disabled || page <= 1),
    new ButtonBuilder().setCustomId('ml_page').setLabel(`${page}/${totalPages}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
    new ButtonBuilder().setCustomId('ml_next').setLabel('▶').setStyle(ButtonStyle.Secondary).setDisabled(disabled || page >= totalPages),
  )] : [];

  const render = (disabled = false) => {
    const panel = buildModLogsPanel(target.guild, cfg, targetUser, cases, page);
    const rows = makeRow(disabled);
    if (rows.length) panel.push(rows[0].toJSON());
    return panel;
  };

  const sent = await replyV2(target, render(false), { allowedMentions: { parse: [] }, fetchReply: true, guildId: gid });
  if (!sent || totalPages <= 1) return;

  const invokerId = target.user?.id || target.author?.id;
  const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: 120_000 });
  collector.on('collect', async (i) => {
    if (i.user.id !== invokerId) return i.reply({ content: 'Open `/modlogs` yourself to browse.', ephemeral: true }).catch(() => {});
    if (i.customId === 'ml_prev') page = Math.max(1, page - 1);
    if (i.customId === 'ml_next') page = Math.min(totalPages, page + 1);
    await i.update(v2Payload(render(false), { allowedMentions: { parse: [] }, guildId: gid })).catch(() => {});
  });
  collector.on('end', () => {
    sent.edit(v2Payload(render(true), { allowedMentions: { parse: [] }, guildId: gid })).catch(() => {});
  });
}

// ── Expiry Sweeper & Mute Re-apply on Rejoin ────────────────────
async function reconcileAllModTimers(client) {
  const now = Date.now();
  for (const timer of DB.getAllModTimers()) {
    if (timer.expires_at > now) continue;
    const guild = client.guilds.cache.get(timer.guild_id);
    if (!guild) continue;

    if (timer.kind === 'ban') {
      markModHandled(guild.id, 'unban', timer.user_id);
      await guild.bans.remove(timer.user_id, `Timed ban expired (Case #${timer.case_num})`).catch(() => {});
      const entry = DB.addModCase({
        guildId: guild.id,
        action: 'unban',
        targetId: timer.user_id,
        modId: client.user.id,
        reason: `Auto unban — timed ban expired (Case #${timer.case_num})`,
        active: false,
      });
      await logActionCase(guild, entry);
      DB.deleteModTimer(guild.id, timer.user_id, 'ban');
    } else if (timer.kind === 'mute') {
      const m = await guild.members.fetch(timer.user_id).catch(() => null);
      if (m && timer.role_id && m.roles.cache.has(timer.role_id)) {
        await m.roles.remove(timer.role_id, `Mute expired (Case #${timer.case_num})`).catch(() => {});
      }
      const entry = DB.addModCase({
        guildId: guild.id,
        action: 'unmute',
        targetId: timer.user_id,
        targetTag: m?.user?.tag || timer.user_id,
        modId: client.user.id,
        reason: `Auto unmute — duration elapsed (Case #${timer.case_num})`,
        active: false,
      });
      await logActionCase(guild, entry);
      DB.deleteModTimer(guild.id, timer.user_id, 'mute');
    } else if (timer.kind === 'temprole') {
      const m = await guild.members.fetch(timer.user_id).catch(() => null);
      if (m && timer.role_id && m.roles.cache.has(timer.role_id)) {
        await m.roles.remove(timer.role_id, `Temp role expired${timer.case_num ? ` (Case #${timer.case_num})` : ''}`).catch(() => {});
      }
      const entry = DB.addModCase({
        guildId: guild.id,
        action: 'untemprole',
        targetId: timer.user_id,
        targetTag: m?.user?.tag || timer.user_id,
        modId: client.user.id,
        modTag: client.user.tag,
        roleId: timer.role_id || null,
        reason: `Auto removed temp role — duration elapsed${timer.case_num ? ` (Case #${timer.case_num})` : ''}`,
        active: false,
      });
      await logActionCase(guild, entry);
      DB.deleteModTimer(guild.id, timer.user_id, 'temprole', timer.role_id);
    } else if (timer.kind === 'jail') {
      const m = await guild.members.fetch(timer.user_id).catch(() => null);
      const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
      if (m && botMember) {
        await require('./modPremium').executeUnjail(guild, botMember, {
          targetMember: m,
          reason: `Auto unjail — duration elapsed (Case #${timer.case_num})`,
        }).catch(() => {});
      } else {
        DB.deleteJailedMember(guild.id, timer.user_id);
        DB.deleteModTimer(guild.id, timer.user_id, 'jail');
      }
    } else if (timer.kind === 'imute' || timer.kind === 'rmute') {
      const m = await guild.members.fetch(timer.user_id).catch(() => null);
      if (m && timer.role_id && m.roles.cache.has(timer.role_id)) {
        await m.roles.remove(timer.role_id, `Auto unmute (${timer.kind}) — duration elapsed`).catch(() => {});
      }
      const entry = DB.addModCase({
        guildId: guild.id,
        action: timer.kind === 'imute' ? 'iunmute' : 'runmute',
        targetId: timer.user_id,
        targetTag: m?.user?.tag || timer.user_id,
        modId: client.user.id,
        modTag: client.user.tag,
        roleId: timer.role_id || null,
        reason: `Auto ${timer.kind === 'imute' ? 'image unmute' : 'reaction unmute'} — duration elapsed${timer.case_num ? ` (Case #${timer.case_num})` : ''}`,
        active: false,
      });
      await logActionCase(guild, entry);
      DB.deleteModTimer(guild.id, timer.user_id, timer.kind);
    }
  }
}

async function enforceActiveMuteOnJoin(member) {
  if (!member?.guild) return;
  const now = Date.now();
  const active = DB.getAllModTimers().filter(t =>
    t.guild_id === member.guild.id
    && t.user_id === member.id
    && ['mute', 'temprole', 'imute', 'rmute'].includes(t.kind)
    && t.expires_at > now
    && t.role_id
  );
  for (const t of active) {
    await member.roles.add(t.role_id, `Re-applied active ${t.kind} on rejoin`).catch(() => {});
  }
}

function startModSweeper(client) {
  if (modSweeperTimer) clearInterval(modSweeperTimer);
  modSweeperTimer = setInterval(() => {
    reconcileAllModTimers(client).catch(err => console.error('[Mod] Sweeper error:', err.message));
  }, 60_000);
  modSweeperTimer.unref?.();
}

// ── Temporary Roles ─────────────────────────────────────────────
const MAX_TEMPROLE_MS = 365 * 24 * 60 * 60 * 1000;

function validateTempRoleAccess(guild, modMember, role) {
  if (!role) return { ok: false, error: 'role not found.' };
  if (role.id === guild.id) return { ok: false, error: 'you cannot temporarily assign `@everyone`.' };
  if (role.managed) return { ok: false, error: `<@&${role.id}> is a managed integration role and cannot be assigned manually.` };

  const me = guild.members.me;
  if (!me?.permissions?.has(P.ManageRoles) || role.position >= me.roles.highest.position) {
    return { ok: false, error: `my highest role must sit above <@&${role.id}> (with Manage Roles permission).` };
  }
  if (!isOwner(modMember.id) && modMember.id !== guild.ownerId && role.position >= modMember.roles.highest.position) {
    return { ok: false, error: `you cannot manage <@&${role.id}> because it is equal to or higher than your highest role.` };
  }
  return { ok: true };
}

async function executeTempRoleAdd(guild, modMember, {
  role, durationMs, targetIds = [], reason = 'No reason provided.',
}) {
  const cfg = DB.getConfig(guild.id);
  const access = validateTempRoleAccess(guild, modMember, role);
  if (!access.ok) return { ok: false, error: access.error };

  if (!durationMs || durationMs < 10_000 || durationMs > MAX_TEMPROLE_MS) {
    return { ok: false, error: 'duration must be between `10s` and `365d` (e.g. `30m`, `12h`, `24h`, `7d`).' };
  }

  const uniqueIds = [...new Set(targetIds.filter(Boolean).map(String))];
  if (!uniqueIds.length) return { ok: false, error: 'tag or provide at least one valid member.' };

  const reasonText = String(reason || 'No reason provided.').trim() || 'No reason provided.';
  const expiresAt = Date.now() + durationMs;
  const added = [];
  const skipped = [];

  for (const id of uniqueIds) {
    const member = await guild.members.fetch(id).catch(() => null);
    if (!member) {
      skipped.push(`<@${id}> *(not in server)*`);
      continue;
    }
    try {
      await member.roles.add(role, `Temp role (${fmtDuration(durationMs)}) by ${modMember.user.tag}: ${reasonText}`);
    } catch (err) {
      skipped.push(`<@${id}> *(${err.message || 'failed'})*`);
      continue;
    }

    const entry = DB.addModCase({
      guildId: guild.id,
      action: 'temprole',
      targetId: member.id,
      targetTag: member.user.tag,
      modId: modMember.id,
      modTag: modMember.user.tag,
      reason: reasonText,
      durationMs,
      expiresAt,
      roleId: role.id,
      active: true,
    });

    DB.addModTimer({
      guildId: guild.id,
      userId: member.id,
      kind: 'temprole',
      caseNum: entry.case_num,
      roleId: role.id,
      modId: modMember.id,
      reason: reasonText,
      expiresAt,
    });

    await logActionCase(guild, entry);
    added.push({ member, caseNum: entry.case_num });
  }

  if (!added.length) {
    return {
      ok: false,
      error: skipped.length
        ? `could not add <@&${role.id}>:\n${skipped.join('\n')}`
        : 'no valid target members found.',
    };
  }

  if (durationMs < 120_000 && guild.client) {
    setTimeout(() => reconcileAllModTimers(guild.client).catch(() => {}), durationMs + 500).unref?.();
  }

  const targetMentions = added.map(x => `<@${x.member.id}>`).join(' ');
  const caseSummary = added.length === 1 ? `case #${added[0].caseNum}` : `${added.length} member(s) updated`;

  const bodyLines = [
    `**role**  ·  <@&${role.id}>`,
    `**${added.length === 1 ? 'target' : `targets (${added.length})`}**  ·  ${targetMentions}`,
    `**duration**  ·  **${fmtDuration(durationMs)}**  *(expires <t:${Math.floor(expiresAt / 1000)}:R>)*`,
    `**moderator**  ·  <@${modMember.id}>`,
  ];
  if (skipped.length) bodyLines.push(`**skipped (${skipped.length})**  ·  ${skipped.join(', ')}`);
  bodyLines.push('', '**reason**', `> *${reasonText}*`);

  return {
    ok: true,
    addedCount: added.length,
    panel: v2ModPanel({
      title: `${getEmoji(cfg, 'check')}   **temporary role added**`,
      subtitle: `moderator  ·  ${modMember.user.tag}`,
      body: bodyLines.join('\n'),
      footer: `${caseSummary}  ·  expires <t:${Math.floor(expiresAt / 1000)}:f>`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

async function executeTempRoleRemove(guild, modMember, {
  role, targetIds = [], reason = 'No reason provided.',
}) {
  const cfg = DB.getConfig(guild.id);
  const access = validateTempRoleAccess(guild, modMember, role);
  if (!access.ok) return { ok: false, error: access.error };

  const uniqueIds = [...new Set(targetIds.filter(Boolean).map(String))];
  if (!uniqueIds.length) return { ok: false, error: 'tag or provide at least one valid member.' };

  const reasonText = String(reason || 'No reason provided.').trim() || 'No reason provided.';
  const timers = DB.getAllModTimers();
  const removed = [];
  const skipped = [];

  for (const id of uniqueIds) {
    const member = await guild.members.fetch(id).catch(() => null);
    const hasTimer = timers.some(t => t.guild_id === guild.id && t.user_id === id && t.kind === 'temprole' && t.role_id === role.id);
    const hasRole = Boolean(member?.roles?.cache?.has(role.id));

    if (!hasRole && !hasTimer) {
      skipped.push(`<@${id}> *(no role or timer)*`);
      continue;
    }

    if (hasRole) {
      try {
        await member.roles.remove(role, `Temp role removed by ${modMember.user.tag}: ${reasonText}`);
      } catch (err) {
        skipped.push(`<@${id}> *(${err.message || 'failed'})*`);
        continue;
      }
    }

    DB.deleteModTimer(guild.id, id, 'temprole', role.id);
    const entry = DB.addModCase({
      guildId: guild.id,
      action: 'untemprole',
      targetId: id,
      targetTag: member?.user?.tag || id,
      modId: modMember.id,
      modTag: modMember.user.tag,
      reason: reasonText,
      roleId: role.id,
      active: false,
    });
    await logActionCase(guild, entry);
    removed.push({ id, caseNum: entry.case_num });
  }

  if (!removed.length) {
    return {
      ok: false,
      error: skipped.length
        ? `nothing removed for <@&${role.id}>:\n${skipped.join('\n')}`
        : `none of those members hold <@&${role.id}>.`,
    };
  }

  const bodyLines = [
    `**role**  ·  <@&${role.id}>`,
    `**${removed.length === 1 ? 'target' : `targets (${removed.length})`}**  ·  ${removed.map(x => `<@${x.id}>`).join(' ')}`,
    `**moderator**  ·  <@${modMember.id}>`,
  ];
  if (skipped.length) bodyLines.push(`**skipped (${skipped.length})**  ·  ${skipped.join(', ')}`);
  bodyLines.push('', '**reason**', `> *${reasonText}*`);

  return {
    ok: true,
    removedCount: removed.length,
    panel: v2ModPanel({
      title: `${getEmoji(cfg, 'check')}   **temporary role removed**`,
      subtitle: `moderator  ·  ${modMember.user.tag}`,
      body: bodyLines.join('\n'),
      footer: removed.length === 1 ? `case #${removed[0].caseNum}` : `${removed.length} member(s) updated`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

function buildTempRoleListPanel(guild, { filterUserId = null, filterRoleId = null } = {}) {
  const cfg = DB.getConfig(guild.id);
  const timers = DB.getAllModTimers()
    .filter(t => t.guild_id === guild.id && t.kind === 'temprole')
    .filter(t => (!filterUserId || t.user_id === String(filterUserId)))
    .filter(t => (!filterRoleId || t.role_id === String(filterRoleId)))
    .sort((a, b) => a.expires_at - b.expires_at);

  const lines = timers.length
    ? timers.slice(0, 20).map(t =>
        `· <@${t.user_id}>  ·  <@&${t.role_id}>  ·  expires <t:${Math.floor(t.expires_at / 1000)}:R>` +
        `${t.mod_id ? `  *(by <@${t.mod_id}>)*` : ''}`
      ).join('\n')
    : '*no active temporary roles right now.*';

  return v2ModPanel({
    title: `${getEmoji(cfg, 'pin')}   **active temporary roles**`,
    body: lines,
    footer: `${timers.length} active timer(s)${timers.length > 20 ? ' · showing soonest 20' : ''}`,
    accentColor: getEmbedColor(cfg),
  });
}

// ── Prefix Moderation Dispatcher ────────────────────────────────
function parseMentionOrId(raw) {
  const m = String(raw || '').trim().match(/^<[@#]!?&?(\d{17,20})>$/) || String(raw || '').trim().match(/^(\d{17,20})$/);
  return m ? m[1] : null;
}

function parseUserMentionToken(raw) {
  const cleaned = String(raw || '').trim().replace(/^[,;]+|[,;]+$/g, '');
  if (!cleaned) return null;
  if (/^(?:<@!?\d{17,20}>[,;]*)+$/.test(cleaned)) {
    return [...cleaned.matchAll(/<@!?(\d{17,20})>/g)].map(m => m[1]);
  }
  const plain = cleaned.match(/^(\d{17,20})$/);
  return plain ? [plain[1]] : null;
}

const MOD_PREFIX_COMMANDS = new Set([
  'ban', 'unban', 'softban', 'kick', 'mute', 'timeout', 'unmute',
  'massban', 'masskick', 'hardban', 'unhardban', 'unbanall',
  'jail', 'unjail', 'strip', 'nuke', 'lockdown', 'forcenick',
  'imute', 'iunmute', 'rmute', 'runmute',
  'warn', 'warns', 'warnings', 'delwarn', 'clearwarns',
  'modlogs', 'case', 'reason', 'lock', 'unlock', 'hide', 'unhide', 'slowmode', 'add',
  'purge', 'purgebots', 'purgelinks', 'purgeimages', 'purgeuser',
  'nick', 'temprole', 'tr',
]);

async function handleModPrefixCommand(client, message, command, args, cfg) {
  if (!MOD_PREFIX_COMMANDS.has(command)) return false;

  const permMap = {
    ban: P.BanMembers, unban: P.BanMembers, softban: P.BanMembers,
    massban: P.BanMembers, hardban: P.Administrator, unhardban: P.Administrator, unbanall: P.Administrator,
    kick: P.KickMembers, masskick: P.KickMembers,
    mute: P.ModerateMembers, timeout: P.ModerateMembers, unmute: P.ModerateMembers,
    jail: P.ModerateMembers, unjail: P.ModerateMembers, imute: P.ModerateMembers, iunmute: P.ModerateMembers, rmute: P.ModerateMembers, runmute: P.ModerateMembers,
    strip: P.Administrator, nuke: P.ManageChannels, lockdown: P.ManageChannels,
    warn: P.ModerateMembers, lock: P.ManageChannels, unlock: P.ManageChannels,
    hide: P.ManageChannels, unhide: P.ManageChannels, slowmode: P.ManageChannels, add: P.ManageChannels,
    purge: P.ManageMessages, purgebots: P.ManageMessages, purgelinks: P.ManageMessages, purgeimages: P.ManageMessages, purgeuser: P.ManageMessages,
    nick: P.ManageNicknames, forcenick: P.ManageNicknames,
    temprole: P.ManageRoles, tr: P.ManageRoles,
  };
  const actionKeyMap = {
    ban: 'ban', unban: 'ban', softban: 'ban',
    massban: 'mass', masskick: 'mass', nuke: 'mass', lockdown: 'mass',
    kick: 'kick',
    mute: 'mute', timeout: 'mute', unmute: 'mute',
    jail: 'jail', unjail: 'jail', imute: 'jail', iunmute: 'jail', rmute: 'jail', runmute: 'jail',
    warn: 'warn', warns: 'warn', warnings: 'warn', delwarn: 'warn', clearwarns: 'warn',
    modlogs: 'cases', case: 'cases', reason: 'cases',
    lock: 'channel', unlock: 'channel', hide: 'channel', unhide: 'channel', slowmode: 'channel', add: 'channel',
    purge: 'purge', purgebots: 'purge', purgelinks: 'purge', purgeimages: 'purge', purgeuser: 'purge',
    nick: 'nick', forcenick: 'nick',
    temprole: 'temprole', tr: 'temprole',
  };
  if (['massban', 'masskick'].includes(command)) {
    if (!isOwner(message.member.id) && message.member.id !== message.guild.ownerId) {
      await replyV2(message, v2Notice(`${getEmoji(cfg, 'cross')}   only the **server owner** or **bot owner** can run \`${command}\`.`));
      return true;
    }
  } else if (['hardban', 'unhardban', 'unbanall', 'strip'].includes(command)) {
    if (!isModAdmin(message.member, cfg)) {
      await replyNoModPerms(message, cfg);
      return true;
    }
  } else if (!isModAuthorized(message.member, cfg, permMap[command] || P.ModerateMembers, actionKeyMap[command])) {
    await replyNoModPerms(message, cfg, actionKeyMap[command]);
    return true;
  }

  const gid = message.guild.id;
  const px = getPrefix(cfg);
  const modMember = message.member;
  const cross = getEmoji(cfg, 'cross');
  const check = getEmoji(cfg, 'check');

  const fetchTargetMember = async (arg) => {
    const id = parseMentionOrId(arg);
    if (!id) return null;
    return message.guild.members.fetch(id).catch(() => null);
  };

  if (command === 'ban' || command === 'softban') {
    const id = parseMentionOrId(args[0]);
    if (!id) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}${command} @user [duration|del:1h|all] [reason]\``));
      return true;
    }
    const targetUser = await client.users.fetch(id).catch(() => null);
    if (!targetUser) {
      await replyV2(message, v2Notice(`${cross}   user not found.`));
      return true;
    }
    if (await isTargetImmune(message.guild, id, cfg)) {
      await replyImmuneBlocked(message, cfg);
      return true;
    }
    let durationMs = null;
    let deleteSeconds = command === 'softban' ? 86400 : 0;
    const reasonParts = [];
    for (let i = 1; i < args.length; i++) {
      const tok = args[i];
      if (/^(?:all|del:all|delete:all)$/i.test(tok) && !reasonParts.length) {
        deleteSeconds = -1;
        continue;
      }
      if (/^del(?:ete)?:(.+)$/i.test(tok) && !reasonParts.length) {
        const ms = parseDuration(RegExp.$1);
        if (ms) deleteSeconds = Math.min(604800, Math.max(60, Math.floor(ms / 1000)));
        continue;
      }
      if (i === 1 && !durationMs && command === 'ban') {
        const ms = parseDuration(tok);
        if (ms) { durationMs = ms; continue; }
      }
      reasonParts.push(tok);
    }
    const res = await executeBan(message.guild, modMember, {
      targetUser,
      durationMs,
      deleteSeconds,
      reason: reasonParts.join(' ') || 'No reason provided.',
      proofUrl: message.attachments.first()?.url || null,
      soft: command === 'softban',
    });
    await replyV2(message, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`));
    return true;
  }

  if (command === 'unban') {
    const id = parseMentionOrId(args[0]);
    if (!id) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}unban <userId> [reason]\``));
      return true;
    }
    const res = await executeUnban(message.guild, modMember, { userId: id, reason: args.slice(1).join(' ') || 'No reason provided.' });
    await replyV2(message, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`));
    return true;
  }

  if (command === 'kick') {
    const targetMember = await fetchTargetMember(args[0]);
    if (!targetMember) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}kick @user [reason]\``));
      return true;
    }
    if (await isTargetImmune(message.guild, targetMember, cfg)) {
      await replyImmuneBlocked(message, cfg);
      return true;
    }
    const res = await executeKick(message.guild, modMember, {
      targetMember,
      reason: args.slice(1).join(' ') || 'No reason provided.',
      proofUrl: message.attachments.first()?.url || null,
    });
    await replyV2(message, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`));
    return true;
  }

  if (command === 'mute' || command === 'timeout') {
    const targetMember = await fetchTargetMember(args[0]);
    const durMs = parseDuration(args[1]);
    if (!targetMember || !durMs) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}mute @user <duration e.g. 10m|1h|1d> [reason]\``));
      return true;
    }
    if (await isTargetImmune(message.guild, targetMember, cfg)) {
      await replyImmuneBlocked(message, cfg);
      return true;
    }
    const res = await executeMute(message.guild, modMember, {
      targetMember,
      durationMs: durMs,
      reason: args.slice(2).join(' ') || 'No reason provided.',
      proofUrl: message.attachments.first()?.url || null,
    });
    await replyV2(message, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`));
    return true;
  }

  if (command === 'unmute') {
    const targetMember = await fetchTargetMember(args[0]);
    if (!targetMember) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}unmute @user [reason]\``));
      return true;
    }
    if (await isTargetImmune(message.guild, targetMember, cfg)) {
      await replyImmuneBlocked(message, cfg);
      return true;
    }
    const res = await executeUnmute(message.guild, modMember, { targetMember, reason: args.slice(1).join(' ') || 'No reason provided.' });
    await replyV2(message, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`));
    return true;
  }

  if (command === 'warn') {
    const targetMember = await fetchTargetMember(args[0]);
    const reason = args.slice(1).join(' ').trim();
    if (!targetMember || !reason) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}warn @user <reason>\``));
      return true;
    }
    if (await isTargetImmune(message.guild, targetMember, cfg)) {
      await replyImmuneBlocked(message, cfg);
      return true;
    }
    const res = await executeWarn(message.guild, modMember, {
      targetMember,
      reason,
      proofUrl: message.attachments.first()?.url || null,
    });
    await replyV2(message, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`));
    return true;
  }

  if (command === 'warns' || command === 'warnings') {
    const id = parseMentionOrId(args[0]) || message.author.id;
    const u = await client.users.fetch(id).catch(() => null);
    const warns = DB.getActiveWarningsForUser(gid, id);
    const body = warns.length
      ? warns.map(w => `**#${w.case_num}**  ·  <t:${Math.floor(w.created_at / 1000)}:d>  ·  by <@${w.mod_id}>\n› ${w.reason}`).join('\n\n')
      : '*no active warnings.*';
    await replyV2(message, v2ModPanel({
      title: `${getEmoji(cfg, 'modWarn')}   **active warnings  ·  ${u?.tag || id}**`,
      body,
      footer: `${warns.length} active warning(s)`,
      accentColor: getEmbedColor(cfg),
    }), { allowedMentions: { parse: [] } });
    return true;
  }

  if (command === 'delwarn') {
    const num = parseInt(args[0], 10);
    const c = Number.isInteger(num) ? DB.getModCase(gid, num) : null;
    if (!c || c.action !== 'warn' || c.active === false) {
      await replyV2(message, v2Notice(`${cross}   active warning case ID not found.`));
      return true;
    }
    if (await isTargetImmune(message.guild, c.target_id, cfg)) {
      await replyImmuneBlocked(message, cfg);
      return true;
    }
    DB.updateModCase(gid, num, { active: false });
    await editActionLogCase(message.guild, DB.getModCase(gid, num));
    await replyV2(message, v2Notice(`${check}   removed warning **case #${num}** for <@${c.target_id}>.`));
    return true;
  }

  if (command === 'clearwarns') {
    const id = parseMentionOrId(args[0]);
    if (!id) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}clearwarns @user\``));
      return true;
    }
    if (await isTargetImmune(message.guild, id, cfg)) {
      await replyImmuneBlocked(message, cfg);
      return true;
    }
    const cleared = DB.deactivateWarningsForUser(gid, id);
    await replyV2(message, v2Notice(`${check}   cleared **${cleared}** active warning(s) for <@${id}>.`));
    return true;
  }

  if (command === 'modlogs') {
    const id = parseMentionOrId(args[0]);
    if (!id) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}modlogs @user\``));
      return true;
    }
    const u = await client.users.fetch(id).catch(() => ({ id, tag: id }));
    await sendModLogsCard(message, u);
    return true;
  }

  if (command === 'case') {
    const num = parseInt(args[0], 10);
    const c = Number.isInteger(num) ? DB.getModCase(gid, num) : null;
    if (!c) {
      await replyV2(message, v2Notice(`${cross}   case not found.`));
      return true;
    }
    const { buildActionCasePanel } = require('./logging');
    await replyV2(message, buildActionCasePanel(cfg, c), { allowedMentions: { parse: [] } });
    return true;
  }

  if (command === 'reason') {
    const num = parseInt(args[0], 10);
    const reason = args.slice(1).join(' ').trim();
    if (!Number.isInteger(num) || !reason) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}reason <caseNum> <new reason>\``));
      return true;
    }
    const updated = DB.updateModCase(gid, num, { reason });
    if (!updated) {
      await replyV2(message, v2Notice(`${cross}   case not found.`));
      return true;
    }
    await editActionLogCase(message.guild, updated);
    await replyV2(message, v2Notice(`${check}   updated reason on **case #${num}**.`));
    return true;
  }

  if (command === 'lock' || command === 'unlock') {
    const chId = parseMentionOrId(args[0]);
    const targetCh = chId ? (message.guild.channels.cache.get(chId) || message.channel) : message.channel;
    const reason = (chId ? args.slice(1) : args).join(' ') || 'No reason provided.';
    const panel = await executeChannelLock(message.guild, modMember, targetCh, command === 'lock', reason);
    await replyV2(message, panel);
    return true;
  }

  if (command === 'hide' || command === 'unhide') {
    const chId = parseMentionOrId(args[0]);
    const targetCh = chId ? (message.guild.channels.cache.get(chId) || message.channel) : message.channel;
    const reason = (chId ? args.slice(1) : args).join(' ') || 'No reason provided.';
    const hide = command === 'hide';
    const panel = await executeChannelVisibility(message.guild, modMember, targetCh, hide, reason);

    if (hide) {
      const sent = await replyV2(message, panel, { fetchReply: true });
      saveHideMessages(message.guild.id, targetCh.id, {
        msgChannelId: message.channel.id,
        hideCmdMsgId: message.id,
        hideReplyMsgId: sent?.id || null,
      });
    } else {
      await cleanupHideMessages(message.guild, targetCh.id);
      await message.delete().catch(() => {});
      const sent = await sendV2(message.channel, panel);
      if (sent) setTimeout(() => sent.delete().catch(() => {}), 2000);
    }
    return true;
  }

  if (command === 'slowmode') {
    const raw = (args[0] || '').toLowerCase();
    const sec = raw === 'off' || raw === '0' ? 0 : Math.floor((parseDuration(raw) || 0) / 1000);
    if (!raw || (raw !== 'off' && raw !== '0' && sec <= 0) || sec > 21600) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}slowmode <5s|1m|1h|off>\` (max 6h).`));
      return true;
    }
    await message.channel.setRateLimitPerUser(sec, `Slowmode by ${modMember.user.tag}`).catch(() => {});
    await replyV2(message, v2Notice(`${check}   slowmode set to **${sec ? `${sec}s` : 'off'}** in <#${message.channel.id}>.`));
    return true;
  }

  if (command === 'add') {
    let targetChannel = message.channel;
    let userId = null;
    for (const tok of args) {
      const chMatch = String(tok || '').trim().match(/^<#(\d{17,20})>$/);
      if (chMatch && targetChannel.id === message.channel.id) {
        const chFound = message.guild.channels.cache.get(chMatch[1])
          || await message.guild.channels.fetch(chMatch[1]).catch(() => null);
        if (chFound) { targetChannel = chFound; continue; }
      }
      if (!userId) {
        const id = parseMentionOrId(tok);
        if (id) userId = id;
      }
    }
    const targetUser = userId ? await client.users.fetch(userId).catch(() => null) : null;
    if (!targetUser) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}add @user [#channel]\``));
      return true;
    }
    const res = await executeChannelAdd(message.guild, modMember, targetChannel, targetUser);
    await replyV2(message, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
    return true;
  }

  if (command === 'massban' || command === 'masskick') {
    const prem = require('./modPremium');
    const tokens = [];
    let deleteSeconds = 0;
    const reasonParts = [];
    for (const tok of args) {
      if (!reasonParts.length && parseUserMentionToken(tok)) {
        tokens.push(tok);
        continue;
      }
      if (command === 'massban' && !reasonParts.length && /^(?:all|del:all|delete:all)$/i.test(tok)) {
        deleteSeconds = -1;
        continue;
      }
      reasonParts.push(tok);
    }
    if (!tokens.length) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}${command} @user1 @user2 [reason]\``));
      return true;
    }
    const reasonStr = reasonParts.join(' ') || (command === 'massban' ? 'Mass ban' : 'Mass kick');
    const res = command === 'massban'
      ? await prem.executeMassBan(message.guild, modMember, { rawTargets: tokens.join(' '), deleteSeconds, reason: reasonStr })
      : await prem.executeMassKick(message.guild, modMember, { rawTargets: tokens.join(' '), reason: reasonStr });
    await replyV2(message, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
    return true;
  }

  if (command === 'hardban' || command === 'unhardban') {
    const prem = require('./modPremium');
    const id = parseMentionOrId(args[0]);
    if (!id) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}${command} @user_or_id [reason]\``));
      return true;
    }
    const reasonStr = args.slice(1).join(' ') || 'No reason provided.';
    if (command === 'hardban') {
      const targetUser = await client.users.fetch(id).catch(() => null);
      if (!targetUser) { await replyV2(message, v2Notice(`${cross}   user not found.`)); return true; }
      const res = await prem.executeHardban(message.guild, modMember, { targetUser, reason: reasonStr });
      await replyV2(message, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
      return true;
    }
    const res = await prem.executeUnhardban(message.guild, modMember, { userId: id, reason: reasonStr });
    await replyV2(message, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
    return true;
  }

  if (command === 'unbanall') {
    const prem = require('./modPremium');
    const panel = prem.buildConfirmActionPanel(message.guild, cfg, {
      kind: 'unbanall',
      userId: modMember.id,
      detail: 'click **confirm** to unban all regular banned members (hardbanned users stay banned).',
    });
    await replyV2(message, panel, { allowedMentions: { parse: [] } });
    return true;
  }

  if (command === 'jail' || command === 'unjail') {
    const prem = require('./modPremium');
    const targetMember = await fetchTargetMember(args[0]);
    if (!targetMember) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}${command} @user ${command === 'jail' ? '[duration] ' : ''}[reason]\``));
      return true;
    }
    if (await isTargetImmune(message.guild, targetMember, cfg)) { await replyImmuneBlocked(message, cfg); return true; }
    if (command === 'jail') {
      let durationMs = parseDuration(args[1]);
      const reasonStr = (durationMs ? args.slice(2) : args.slice(1)).join(' ') || 'No reason provided.';
      const res = await prem.executeJail(message.guild, modMember, { targetMember, durationMs, reason: reasonStr });
      await replyV2(message, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
      return true;
    }
    const res = await prem.executeUnjail(message.guild, modMember, { targetMember, reason: args.slice(1).join(' ') || 'Unjailed by moderator' });
    await replyV2(message, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
    return true;
  }

  if (command === 'strip') {
    const prem = require('./modPremium');
    const targetMember = await fetchTargetMember(args[0]);
    if (!targetMember) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}strip @user [reason]\``));
      return true;
    }
    if (await isTargetImmune(message.guild, targetMember, cfg)) { await replyImmuneBlocked(message, cfg); return true; }
    const res = await prem.executeStrip(message.guild, modMember, { targetMember, reason: args.slice(1).join(' ') || 'Staff roles stripped' });
    await replyV2(message, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
    return true;
  }

  if (command === 'nuke') {
    const prem = require('./modPremium');
    const panel = prem.buildConfirmActionPanel(message.guild, cfg, {
      kind: 'nuke',
      userId: modMember.id,
      channelId: message.channel.id,
      detail: `this will **clone and delete** <#${message.channel.id}> to wipe all message history.`,
    });
    await replyV2(message, panel, { allowedMentions: { parse: [] } });
    return true;
  }

  if (command === 'lockdown') {
    const prem = require('./modPremium');
    const first = (args[0] || '').toLowerCase();
    const isEnd = ['end', 'off', 'stop', 'unlock'].includes(first);
    const reasonStr = (isEnd || first === 'start' ? args.slice(1) : args).join(' ').trim() || null;
    const res = await prem.executeLockdown(message.guild, modMember, !isEnd, reasonStr);
    await replyV2(message, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
    return true;
  }

  if (command === 'forcenick') {
    const prem = require('./modPremium');
    const targetMember = await fetchTargetMember(args[0]);
    if (!targetMember || !args[1]) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}forcenick @user <nickname|off>\``));
      return true;
    }
    if (await isTargetImmune(message.guild, targetMember, cfg)) { await replyImmuneBlocked(message, cfg); return true; }
    const res = await prem.executeForceNick(message.guild, modMember, { targetMember, nickname: args.slice(1).join(' ') });
    await replyV2(message, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
    return true;
  }

  if (['imute', 'iunmute', 'rmute', 'runmute'].includes(command)) {
    const prem = require('./modPremium');
    const targetMember = await fetchTargetMember(args[0]);
    if (!targetMember) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}${command} @user ${command.endsWith('unmute') ? '[reason]' : '[duration] [reason]'}\``));
      return true;
    }
    if (await isTargetImmune(message.guild, targetMember, cfg)) { await replyImmuneBlocked(message, cfg); return true; }
    const restrict = command === 'imute' || command === 'rmute';
    const kind = command.startsWith('i') ? 'imute' : 'rmute';
    const durMs = restrict ? parseDuration(args[1]) : null;
    const reasonStr = (durMs ? args.slice(2) : args.slice(1)).join(' ') || 'No reason provided.';
    const res = await prem.executeMediaRestrict(message.guild, modMember, { targetMember, kind, restrict, durationMs: durMs, reason: reasonStr });
    await replyV2(message, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
    return true;
  }

  if (['purge', 'purgebots', 'purgelinks', 'purgeimages', 'purgeuser'].includes(command)) {
    if (command === 'purgeuser') {
      const targetId = parseMentionOrId(args[0]);
      const count = parseInt(args[1] || '50', 10);
      if (!targetId || !Number.isInteger(count) || count < 1 || count > 100) {
        await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}purgeuser @user [1-100]\``));
        return true;
      }
      const filterUser = await client.users.fetch(targetId).catch(() => null);
      await message.delete().catch(() => {});
      const res = await executePurge(message.guild, modMember, message.channel, count, { user: filterUser });
      const sent = await sendV2(message.channel, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`));
      if (sent && res.ok) setTimeout(() => sent.delete().catch(() => {}), 5000);
      return true;
    }
    const count = parseInt(args[0], 10);
    if (!Number.isInteger(count) || count < 1 || count > 100) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}${command} <1-100>${command === 'purge' ? ' [@user]' : ''}\``));
      return true;
    }
    const filterId = command === 'purge' ? parseMentionOrId(args[1]) : null;
    const filterUser = filterId ? await client.users.fetch(filterId).catch(() => null) : null;
    const botsOnly = command === 'purgebots';
    const hasFilter = command === 'purgelinks' ? 'links' : (command === 'purgeimages' ? 'images' : null);
    await message.delete().catch(() => {});
    const res = await executePurge(message.guild, modMember, message.channel, count, { user: filterUser, botsOnly, hasFilter });
    const sent = await sendV2(message.channel, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`));
    if (sent && res.ok) setTimeout(() => sent.delete().catch(() => {}), 5000);
    return true;
  }

  if (command === 'nick') {
    const targetMember = await fetchTargetMember(args[0]);
    if (!targetMember) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}nick @user [new nickname]\` (leave blank to reset)`));
      return true;
    }
    if (await isTargetImmune(message.guild, targetMember, cfg)) {
      await replyImmuneBlocked(message, cfg);
      return true;
    }
    const h = checkHierarchy(message.guild, modMember, targetMember);
    if (!h.ok) {
      await replyV2(message, v2Notice(`${cross}   ${h.reason}`));
      return true;
    }
    const nick = args.slice(1).join(' ').trim() || null;
    await targetMember.setNickname(nick, `Nickname updated by ${modMember.user.tag}`);
    await replyV2(message, v2Notice(
      nick
        ? `${check}   changed <@${targetMember.id}>'s nickname to \`${nick}\`.`
        : `${check}   reset <@${targetMember.id}>'s nickname.`
    ), { allowedMentions: { parse: [] } });
    return true;
  }

  if (command === 'temprole' || command === 'tr') {
    const rawSub = (args[0] || '').toLowerCase();
    const isExplicitSub = ['add', 'remove', 'rm', 'del', 'list'].includes(rawSub);
    const sub = isExplicitSub ? rawSub : 'add';
    const subArgs = isExplicitSub ? args.slice(1) : args;

    const resolveRoleArg = async (tok) => {
      if (!tok) return null;
      const roleMention = String(tok).trim().match(/^<@&(\d{17,20})>$/) || String(tok).trim().match(/^(\d{17,20})$/);
      if (roleMention) {
        return message.guild.roles.cache.get(roleMention[1]) || await message.guild.roles.fetch(roleMention[1]).catch(() => null);
      }
      const lower = String(tok).trim().toLowerCase();
      return message.guild.roles.cache.find(r => r.id !== gid && r.name.toLowerCase() === lower) || null;
    };

    if (sub === 'list') {
      const arg0 = subArgs[0];
      let filterUserId = null;
      let filterRoleId = null;
      if (arg0) {
        const rm = String(arg0).trim().match(/^<@&(\d{17,20})>$/);
        if (rm) filterRoleId = rm[1];
        else filterUserId = parseMentionOrId(arg0);
      }
      await replyV2(message, buildTempRoleListPanel(message.guild, { filterUserId, filterRoleId }), {
        allowedMentions: { parse: [] },
      });
      return true;
    }

    if (sub === 'remove' || sub === 'rm' || sub === 'del') {
      const role = await resolveRoleArg(subArgs[0]);
      if (!role) {
        await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}temprole remove @role @user1 [@user2...] [reason]\``));
        return true;
      }
      const targetIds = [];
      let idx = 1;
      while (idx < subArgs.length) {
        const parsed = parseUserMentionToken(subArgs[idx]);
        if (!parsed) break;
        targetIds.push(...parsed);
        idx++;
      }
      const reason = subArgs.slice(idx).join(' ').trim() || 'No reason provided.';
      const res = await executeTempRoleRemove(message.guild, modMember, { role, targetIds, reason });
      await replyV2(message, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
      return true;
    }

    const role = await resolveRoleArg(subArgs[0]);
    if (!role) {
      await replyV2(message, v2Notice(
        `${cross}   usage\n` +
        `· \`${px}temprole add @role <duration> @user1 [@user2...] [reason]\`\n` +
        `· \`${px}temprole remove @role @user1 [@user2...] [reason]\`\n` +
        `· \`${px}temprole list [@user|@role]\``
      ));
      return true;
    }

    let idx = 1;
    let durationMs = parseDuration(subArgs[idx]);
    if (durationMs) idx++;

    const targetIds = [];
    while (idx < subArgs.length) {
      const parsed = parseUserMentionToken(subArgs[idx]);
      if (!parsed) break;
      targetIds.push(...parsed);
      idx++;
    }

    if (!durationMs && idx < subArgs.length) {
      const afterDur = parseDuration(subArgs[idx]);
      if (afterDur) { durationMs = afterDur; idx++; }
    }

    if (!durationMs || !targetIds.length) {
      await replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}temprole add @role <duration e.g. 24h> @user1 [@user2...] [reason]\``));
      return true;
    }

    const reason = subArgs.slice(idx).join(' ').trim() || 'No reason provided.';
    const res = await executeTempRoleAdd(message.guild, modMember, { role, durationMs, targetIds, reason });
    await replyV2(message, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
    return true;
  }

  return false;
}

module.exports = {
  BAN_DELETE_CHOICES,
  MOD_PREFIX_COMMANDS,
  STAFF_ACTION_ORDER,
  STAFF_ACTION_META,
  getSetupAdminRoleIds,
  isModAdmin,
  isStaffMember,
  getStaffModActions,
  isModAuthorized,
  buildStaffActionsPanel,
  handleStaffActionToggleButton,
  isTargetImmune,
  replyNoModPerms,
  replyImmuneBlocked,
  checkHierarchy,
  resolveProofUrl,
  sendPunishmentDm,
  executeBan,
  executeUnban,
  executeKick,
  executeMute,
  executeUnmute,
  executeWarn,
  executeChannelLock,
  executeChannelVisibility,
  executeChannelAdd,
  saveHideMessages,
  cleanupHideMessages,
  executePurge,
  executeTempRoleAdd,
  executeTempRoleRemove,
  buildTempRoleListPanel,
  resolveAppealDecision,
  handleModAppealInteraction,
  sendModLogsCard,
  reconcileAllModTimers,
  enforceActiveMuteOnJoin,
  startModSweeper,
  handleModPrefixCommand,
};
