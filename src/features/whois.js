'use strict';

const { ComponentType, PermissionFlagsBits: P } = require('discord.js');
const DB = require('../../db');
const { OWNER_ID } = require('../constants');
const {
  fmt, fmtHoursDetailed, getEmoji, getEmbedColor, parseEmojiObject, todayKey, getStatRangeKeys, isOwner,
} = require('../utils');
const { getMemberLevelSnapshot, getLiveVoiceAndStreamTotals } = require('./leveling');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2ModPanel, v2Payload, replyV2,
} = require('../v2');

function formatAgeDetailed(ms) {
  if (!ms || ms < 0) return 'just now';
  let secs = Math.floor(ms / 1000);
  const years = Math.floor(secs / (365 * 86400)); secs %= 365 * 86400;
  const weeks = Math.floor(secs / (7 * 86400)); secs %= 7 * 86400;
  const days = Math.floor(secs / 86400); secs %= 86400;
  const hours = Math.floor(secs / 3600); secs %= 3600;
  const mins = Math.floor(secs / 60);

  const parts = [];
  if (years) parts.push(`${years}y`);
  if (weeks) parts.push(`${weeks}w`);
  if (days && parts.length < 3) parts.push(`${days}d`);
  if (hours && parts.length < 3) parts.push(`${hours}h`);
  if (!parts.length && mins) parts.push(`${mins}m`);
  return parts.join(' ') || '<1m';
}

function analyzeMemberRoles(guild, member, cfg) {
  const roles = member
    ? [...member.roles.cache.values()].filter(r => r.id !== guild.id).sort((a, b) => b.position - a.position)
    : [];

  const adminRoles = roles.filter(r =>
    r.id === cfg?.mod_admin_role_id
    || (Array.isArray(cfg?.setup_admin_role_ids) && cfg.setup_admin_role_ids.includes(r.id))
    || r.permissions?.has(P.Administrator)
  );
  const isGuildAdmin = Boolean(
    member && (member.id === guild.ownerId || member.permissions?.has(P.Administrator) || adminRoles.length)
  );

  const staffRoles = roles.filter(r =>
    r.id === cfg?.staff_role_id
    || r.id === cfg?.mod_role_id
    || /\b(?:staff|moderator|mod|admin)\b/i.test(r.name)
  );
  const isStaff = Boolean(staffRoles.length || member?.permissions?.has(P.ModerateMembers));

  return {
    allRoles: roles,
    isGuildAdmin,
    adminRoles,
    isStaff,
    staffRoles,
  };
}

function buildWhoisComponents(guild, targetUser, member, tab = 'overview', disabled = false) {
  const cfg = DB.getConfig(guild.id);

  if (isOwner(targetUser.id)) {
    return [v2Container([v2Text('\u200b')], getEmbedColor(cfg))];
  }

  if (guild.client?.user?.id && targetUser.id === guild.client.user.id) {
    const botAvatar = targetUser.displayAvatarURL({ extension: 'png', size: 256 });
    const ownerMention = OWNER_ID ? `<@${OWNER_ID}>` : 'bot owner';
    const lvlEnabled = cfg?.level_enabled !== false;
    return v2ModPanel({
      title: `${getEmoji(cfg, 'sparkle')}   **Zuko**`,
      subtitle: lvlEnabled
        ? 'moderation  ·  logging  ·  templates  ·  text & voice leveling'
        : 'moderation  ·  logging  ·  templates  ·  welcomes',
      body:
        (lvlEnabled
          ? `built in plain Components V2 with case management, appeals, audit logs, JSON embed templates, and text + 5-min VC leveling.\n\n`
          : `built in plain Components V2 with case management, appeals, audit logs, JSON embed templates, and custom welcomes.\n\n`) +
        `**developer**  ·  ${ownerMention}`,
      thumbnailUrl: botAvatar,
      accentColor: getEmbedColor(cfg),
    });
  }

  const analysis = analyzeMemberRoles(guild, member, cfg);
  const avatarUrl = (member?.displayAvatarURL({ extension: 'png', size: 256 })
    || targetUser.displayAvatarURL({ extension: 'png', size: 256 }));
  const createdUnix = Math.floor(targetUser.createdTimestamp / 1000);
  const joinedUnix = member?.joinedTimestamp ? Math.floor(member.joinedTimestamp / 1000) : null;

  let body;
  let sections = null;
  let footer = `${guild.name}`;

  if (tab === 'roles') {
    const checkYes = getEmoji(cfg, 'check');
    const checkNo  = getEmoji(cfg, 'cross');

    const adminVal = analysis.isGuildAdmin
      ? `${checkYes} yes — ${analysis.adminRoles.length ? analysis.adminRoles.map(r => `<@&${r.id}>`).join(' ') : (member?.id === guild.ownerId ? 'server owner' : 'administrator')}`
      : `${checkNo} no`;

    const staffVal = analysis.isStaff
      ? `${checkYes} yes — ${analysis.staffRoles.length ? analysis.staffRoles.map(r => `<@&${r.id}>`).join(' ') : 'moderation perm'}`
      : `${checkNo} no`;

    const roleList = analysis.allRoles.length
      ? analysis.allRoles.slice(0, 35).map(r => `<@&${r.id}>`).join(' ') + (analysis.allRoles.length > 35 ? ` *+${analysis.allRoles.length - 35} more*` : '')
      : '*none*';

    body =
      `**authority**\n` +
      `· admin  —  ${adminVal}\n` +
      `· staff / mod  —  ${staffVal}`;

    sections = [`**roles (${analysis.allRoles.length})**\n${roleList}`];
    footer = null;
  } else {
    const boostLine = member?.premiumSinceTimestamp
      ? `<t:${Math.floor(member.premiumSinceTimestamp / 1000)}:R>`
      : 'no';
    const msgStats = DB.getUserMessageStats(
      guild.id,
      targetUser.id,
      todayKey(),
      getStatRangeKeys('week'),
      getStatRangeKeys('month')
    );
    const lvlEnabled = cfg?.level_enabled !== false;
    const lvlSnap = lvlEnabled ? getMemberLevelSnapshot(guild.id, targetUser.id) : null;
    const vcTotals = getLiveVoiceAndStreamTotals(guild.id, targetUser.id);
    const activeWarns = DB.getActiveWarningsForUser(guild.id, targetUser.id).length;

    body =
      `**id**  ·  \`${targetUser.id}\`   |   **avatar**  ·  [link](${avatarUrl})\n` +
      `**created**  ·  <t:${createdUnix}:d> *(${formatAgeDetailed(Date.now() - targetUser.createdTimestamp)} ago)*\n` +
      (joinedUnix
        ? `**joined**  ·  <t:${joinedUnix}:d> *(${formatAgeDetailed(Date.now() - member.joinedTimestamp)} ago)*\n`
        : '**joined**  ·  *not in server*\n') +
      `**booster**  ·  ${boostLine}   |   **active warns**  ·  \`${activeWarns}\`\n\n` +
      `**activity**\n` +
      (lvlEnabled ? `· **level**  —  **lv.${lvlSnap.level}** (*${fmt(lvlSnap.xp)} xp*)\n` : '') +
      `· **vc time**  —  ${fmtHoursDetailed(vcTotals.voiceMs)}\n` +
      `· **streamed**  —  ${fmtHoursDetailed(vcTotals.streamMs)}\n` +
      `· **messages**  —  today \`${fmt(msgStats.today)}\`  ·  week \`${fmt(msgStats.week)}\`  ·  total \`${fmt(msgStats.total)}\``;
  }

  const infoEmoji = parseEmojiObject(getEmoji(cfg, 'modInfo'));
  const roleEmoji = parseEmojiObject(getEmoji(cfg, 'pin'));

  const makeBtn = (id, label, active, emojiObj) => {
    const b = new ButtonBuilder()
      .setCustomId(id)
      .setLabel(label)
      .setStyle(active ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(disabled);
    if (emojiObj) try { b.setEmoji(emojiObj); } catch (_) {}
    return b;
  };

  const row = new ActionRowBuilder().addComponents(
    makeBtn('whois:overview', 'info', tab === 'overview', infoEmoji),
    makeBtn('whois:roles', 'roles', tab === 'roles', roleEmoji),
  );

  return v2ModPanel({
    title: member ? `**${member.displayName}** (@${targetUser.username})` : `**${targetUser.tag}**`,
    subtitle: tab === 'roles' ? 'roles & authority' : 'member information',
    body,
    sections,
    thumbnailUrl: avatarUrl,
    footer,
    innerRows: [row],
    accentColor: getEmbedColor(cfg),
  });
}

async function sendWhoisCard(interactionOrMsg, targetUser) {
  const guild = interactionOrMsg.guild;
  const freshUser = await interactionOrMsg.client.users.fetch(targetUser.id, { force: true }).catch(() => targetUser);
  const member = await guild.members.fetch(targetUser.id).catch(() => null);
  let tab = 'overview';

  const sent = await replyV2(
    interactionOrMsg,
    buildWhoisComponents(guild, freshUser, member, tab, false),
    { allowedMentions: { parse: [] }, fetchReply: true, guildId: guild.id }
  );
  if (!sent || isOwner(freshUser.id) || (guild.client?.user?.id && freshUser.id === guild.client.user.id)) return;

  const invokerId = interactionOrMsg.user?.id || interactionOrMsg.author?.id;
  const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: 180_000 });
  collector.on('collect', async (i) => {
    if (i.user.id !== invokerId) {
      return i.reply({ content: 'Run `/whois` yourself to inspect sections.', ephemeral: true }).catch(() => {});
    }
    if (!i.customId.startsWith('whois:')) return;
    tab = i.customId.slice('whois:'.length) || 'overview';
    await i.update(v2Payload(buildWhoisComponents(guild, freshUser, member, tab, false), {
      allowedMentions: { parse: [] },
      guildId: guild.id,
    })).catch(() => {});
  });
  collector.on('end', () => {
    sent.edit(v2Payload(buildWhoisComponents(guild, freshUser, member, tab, true), {
      allowedMentions: { parse: [] },
      guildId: guild.id,
    })).catch(() => {});
  });
}

module.exports = {
  analyzeMemberRoles,
  buildWhoisComponents,
  sendWhoisCard,
};
