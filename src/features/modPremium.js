'use strict';

const { PermissionFlagsBits: P, ChannelType } = require('discord.js');
const DB = require('../../db');
const { logInfo, logWarn, logError } = require('../logger');
const { fmtDuration, getEmoji, getEmbedColor, parseEmojiObject, isOwner } = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2ModPanel, v2Notice, v2Payload, replyV2,
} = require('../v2');
const { markModHandled, logActionCase } = require('./logging');

const MAX_BULK_TARGETS = 50;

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

function getMod() {
  return require('./moderation');
}

function parseBulkUserIds(rawText) {
  const ids = [];
  for (const m of String(rawText || '').matchAll(/<@!?(\d{17,20})>|(?<!\d)(\d{17,20})(?!\d)/g)) {
    ids.push(m[1] || m[2]);
  }
  return [...new Set(ids)];
}

// ── Mass Ban & Mass Kick ────────────────────────────────────────
async function executeMassBan(guild, modMember, {
  rawTargets, deleteSeconds = 0, reason = 'Mass ban', dmUsers = true,
}) {
  const mod = getMod();
  const cfg = DB.getConfig(guild.id);
  const ids = parseBulkUserIds(rawTargets).slice(0, MAX_BULK_TARGETS);
  if (!ids.length) {
    return { ok: false, error: 'provide one or more @mentions or user IDs (up to 50).' };
  }

  const nativeDel = Number(deleteSeconds) === -1
    ? 604800
    : Math.max(0, Math.min(604800, Number(deleteSeconds) || 0));
  const reasonText = String(reason || 'Mass ban').trim() || 'Mass ban';

  const banned = [];
  const skipped = [];

  for (const id of ids) {
    const user = await guild.client.users.fetch(id).catch(() => null);
    if (!user) {
      skipped.push(`\`${id}\` (user not found)`);
      continue;
    }
    if (await mod.isTargetImmune(guild, id, cfg)) {
      skipped.push(`<@${id}> (immune)`);
      continue;
    }
    const targetMember = await guild.members.fetch(id).catch(() => null);
    const h = mod.checkHierarchy(guild, modMember, targetMember);
    if (!h.ok) {
      skipped.push(`<@${id}> (${h.reason})`);
      continue;
    }
    if (targetMember && !targetMember.bannable) {
      skipped.push(`<@${id}> (not bannable)`);
      continue;
    }

    const entry = DB.addModCase({
      guildId: guild.id,
      action: 'ban',
      targetId: id,
      targetTag: user.tag || id,
      modId: modMember.id,
      modTag: modMember.user.tag,
      reason: `[Mass Ban] ${reasonText}`,
      appealable: Boolean(cfg?.mod_appeal_defaults?.ban),
      active: true,
    });

    if (dmUsers) {
      await mod.sendPunishmentDm(guild, entry).catch(() => false);
    }

    markModHandled(guild.id, 'ban', id);
    const ok = await guild.bans.create(id, {
      deleteMessageSeconds: nativeDel,
      reason: `Mass Ban Case #${entry.case_num} by ${modMember.user.tag}: ${reasonText}`,
    }).then(() => true).catch(err => {
      skipped.push(`<@${id}> (${err.message})`);
      return false;
    });

    if (ok) {
      await logActionCase(guild, entry);
      banned.push({ id, caseNum: entry.case_num });
    }
  }

  if (!banned.length) {
    return {
      ok: false,
      error: `nobody was banned:\n${skipped.slice(0, 12).join('\n')}`,
    };
  }

  const bulkCase = DB.addModCase({
    guildId: guild.id,
    action: 'massban',
    targetId: guild.id,
    targetTag: `${banned.length} user(s)`,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason: reasonText,
    active: false,
  });
  await logActionCase(guild, bulkCase);
  logInfo('MOD', `Mass ban in ${guild.name}: ${banned.length} banned, ${skipped.length} skipped by ${modMember.user.tag}`);

  const lines = [
    `${getEmoji(cfg, 'modBan')}   **banned**  ·  **${banned.length}** user(s)${nativeDel ? ` *(purged ${fmtDuration(nativeDel * 1000)})*` : ''}`,
    `· ${banned.slice(0, 20).map(x => `<@${x.id}> (#${x.caseNum})`).join(' ')}${banned.length > 20 ? ` *+${banned.length - 20} more*` : ''}`,
  ];
  if (skipped.length) {
    lines.push('', `**skipped (${skipped.length})**`, skipped.slice(0, 10).map(s => `· ${s}`).join('\n'));
  }
  lines.push('', `${getEmoji(cfg, 'scroll')}   **reason**`, `> *${reasonText}*`);

  return {
    ok: true,
    bannedCount: banned.length,
    panel: v2ModPanel({
      title: `${getEmoji(cfg, 'modBan')}   **mass ban complete  ·  case #${bulkCase.case_num}**`,
      subtitle: `moderator  ·  ${modMember.user.tag}`,
      body: lines.join('\n'),
      footer: `logged to actions channel · ${dmUsers ? 'dms attempted' : 'no dms'}`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

async function executeMassKick(guild, modMember, {
  rawTargets, reason = 'Mass kick', dmUsers = true,
}) {
  const mod = getMod();
  const cfg = DB.getConfig(guild.id);
  const ids = parseBulkUserIds(rawTargets).slice(0, MAX_BULK_TARGETS);
  if (!ids.length) {
    return { ok: false, error: 'provide one or more @mentions or user IDs (up to 50).' };
  }

  const reasonText = String(reason || 'Mass kick').trim() || 'Mass kick';
  const kicked = [];
  const skipped = [];

  for (const id of ids) {
    const member = await guild.members.fetch(id).catch(() => null);
    if (!member) {
      skipped.push(`\`${id}\` (not in server)`);
      continue;
    }
    if (await mod.isTargetImmune(guild, member, cfg)) {
      skipped.push(`<@${id}> (immune)`);
      continue;
    }
    const h = mod.checkHierarchy(guild, modMember, member);
    if (!h.ok) {
      skipped.push(`<@${id}> (${h.reason})`);
      continue;
    }
    if (!member.kickable) {
      skipped.push(`<@${id}> (not kickable)`);
      continue;
    }

    const entry = DB.addModCase({
      guildId: guild.id,
      action: 'kick',
      targetId: id,
      targetTag: member.user.tag,
      modId: modMember.id,
      modTag: modMember.user.tag,
      reason: `[Mass Kick] ${reasonText}`,
      appealable: Boolean(cfg?.mod_appeal_defaults?.kick),
      active: false,
    });

    if (dmUsers) {
      await mod.sendPunishmentDm(guild, entry).catch(() => false);
    }

    markModHandled(guild.id, 'kick', id);
    const ok = await member.kick(`Mass Kick Case #${entry.case_num} by ${modMember.user.tag}: ${reasonText}`)
      .then(() => true)
      .catch(err => {
        skipped.push(`<@${id}> (${err.message})`);
        return false;
      });

    if (ok) {
      await logActionCase(guild, entry);
      kicked.push({ id, caseNum: entry.case_num });
    }
  }

  if (!kicked.length) {
    return {
      ok: false,
      error: `nobody was kicked:\n${skipped.slice(0, 12).join('\n')}`,
    };
  }

  const bulkCase = DB.addModCase({
    guildId: guild.id,
    action: 'masskick',
    targetId: guild.id,
    targetTag: `${kicked.length} member(s)`,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason: reasonText,
    active: false,
  });
  await logActionCase(guild, bulkCase);
  logInfo('MOD', `Mass kick in ${guild.name}: ${kicked.length} kicked, ${skipped.length} skipped by ${modMember.user.tag}`);

  const lines = [
    `${getEmoji(cfg, 'modExcl')}   **kicked**  ·  **${kicked.length}** member(s)`,
    `· ${kicked.slice(0, 20).map(x => `<@${x.id}> (#${x.caseNum})`).join(' ')}${kicked.length > 20 ? ` *+${kicked.length - 20} more*` : ''}`,
  ];
  if (skipped.length) {
    lines.push('', `**skipped (${skipped.length})**`, skipped.slice(0, 10).map(s => `· ${s}`).join('\n'));
  }
  lines.push('', `${getEmoji(cfg, 'scroll')}   **reason**`, `> *${reasonText}*`);

  return {
    ok: true,
    kickedCount: kicked.length,
    panel: v2ModPanel({
      title: `${getEmoji(cfg, 'modExcl')}   **mass kick complete  ·  case #${bulkCase.case_num}**`,
      subtitle: `moderator  ·  ${modMember.user.tag}`,
      body: lines.join('\n'),
      footer: `logged to actions channel · ${dmUsers ? 'dms attempted' : 'no dms'}`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

// ── Hardban & Unban All ─────────────────────────────────────────
async function executeHardban(guild, modMember, { targetUser, reason = 'Hardbanned by Admin' }) {
  const mod = getMod();
  const cfg = DB.getConfig(guild.id);
  const targetMember = await guild.members.fetch(targetUser.id).catch(() => null);
  const h = mod.checkHierarchy(guild, modMember, targetMember);
  if (!h.ok) return { ok: false, error: h.reason };
  if (targetMember && !targetMember.bannable) {
    return { ok: false, error: 'Discord prevents me from banning this user.' };
  }

  const list = Array.isArray(cfg?.mod_hardban_ids) ? [...cfg.mod_hardban_ids] : [];
  if (!list.includes(targetUser.id)) {
    list.push(targetUser.id);
    DB.setConfigField(guild.id, 'mod_hardban_ids', list);
  }

  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'hardban',
    targetId: targetUser.id,
    targetTag: targetUser.tag || targetUser.id,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    appealable: false,
    active: true,
  });

  const dmSent = await mod.sendPunishmentDm(guild, entry);
  markModHandled(guild.id, 'ban', targetUser.id);
  await guild.bans.create(targetUser.id, {
    deleteMessageSeconds: 604800,
    reason: `Hardban Case #${entry.case_num} by ${modMember.user.tag}: ${reason}`,
  });
  await logActionCase(guild, entry);
  logInfo('MOD', `Hardbanned ${targetUser.tag || targetUser.id} in ${guild.name} by ${modMember.user.tag}`);

  return {
    ok: true,
    caseEntry: entry,
    panel: v2ModPanel({
      title: `${getEmoji(cfg, 'modBan')}   **case #${entry.case_num}  ·  user hardbanned**`,
      subtitle: `moderator  ·  ${modMember.user.tag}`,
      body:
        `${getEmoji(cfg, 'pin')}   **target**  ·  <@${targetUser.id}>  *(\`${targetUser.tag || targetUser.id}\`)*\n` +
        `${getEmoji(cfg, 'modLock')}   **lock**  ·  cannot be unbanned by regular moderators\n\n` +
        `${getEmoji(cfg, 'scroll')}   **reason**\n> *${entry.reason}*`,
      footer: `dm · ${dmSent ? 'sent' : 'closed / failed'}   ·   lift with /hardban remove`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

async function executeUnhardban(guild, modMember, { userId, reason = 'Hardban lifted' }) {
  const cfg = DB.getConfig(guild.id);
  const list = Array.isArray(cfg?.mod_hardban_ids) ? [...cfg.mod_hardban_ids] : [];
  if (!list.includes(userId)) {
    return { ok: false, error: `\`${userId}\` is not on the hardban list.` };
  }
  DB.setConfigField(guild.id, 'mod_hardban_ids', list.filter(id => id !== userId));

  const banInfo = await guild.bans.fetch(userId).catch(() => null);
  if (banInfo) {
    markModHandled(guild.id, 'unban', userId);
    await guild.bans.remove(userId, `Hardban removed by ${modMember.user.tag}: ${reason}`).catch(() => {});
  }

  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'unhardban',
    targetId: userId,
    targetTag: banInfo?.user?.tag || userId,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    active: false,
  });
  await logActionCase(guild, entry);

  return {
    ok: true,
    panel: v2ModPanel({
      title: `${getEmoji(cfg, 'check')}   **case #${entry.case_num}  ·  hardban lifted**`,
      subtitle: `moderator  ·  ${modMember.user.tag}`,
      body: `**target**  ·  <@${userId}>  *(\`${banInfo?.user?.tag || userId}\`)*\n\n**reason**\n> *${entry.reason}*`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

async function executeUnbanAll(guild, modMember, reason = 'Server unban-all') {
  const cfg = DB.getConfig(guild.id);
  const hardbanned = new Set(Array.isArray(cfg?.mod_hardban_ids) ? cfg.mod_hardban_ids : []);
  const bans = await guild.bans.fetch().catch(() => null);
  if (!bans) return { ok: false, error: 'could not fetch guild bans list.' };

  const targets = [...bans.values()].filter(b => !hardbanned.has(b.user.id));
  if (!targets.length) {
    return { ok: false, error: bans.size ? 'all banned users are hardbanned (protected).' : 'the ban list is already empty.' };
  }

  let count = 0;
  for (const b of targets) {
    markModHandled(guild.id, 'unban', b.user.id);
    const ok = await guild.bans.remove(b.user.id, `Unban-all by ${modMember.user.tag}: ${reason}`).then(() => true).catch(() => false);
    if (ok) {
      DB.deleteModTimer(guild.id, b.user.id, 'ban');
      count++;
    }
  }

  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'unbanall',
    targetId: guild.id,
    targetTag: `${count} user(s)`,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    active: false,
  });
  await logActionCase(guild, entry);
  logInfo('MOD', `Unban-all in ${guild.name}: unbanned ${count} user(s) by ${modMember.user.tag}`);

  return {
    ok: true,
    count,
    panel: v2ModPanel({
      title: `${getEmoji(cfg, 'check')}   **case #${entry.case_num}  ·  unbanned ${count} user(s)**`,
      subtitle: `moderator  ·  ${modMember.user.tag}`,
      body: `**hardbanned kept**  ·  \`${hardbanned.size}\`\n\n**reason**\n> *${reason}*`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

// ── Strip Dangerous Roles ───────────────────────────────────────
async function executeStrip(guild, modMember, { targetMember, reason = 'Staff roles stripped' }) {
  const mod = getMod();
  const cfg = DB.getConfig(guild.id);
  const h = mod.checkHierarchy(guild, modMember, targetMember);
  if (!h.ok) return { ok: false, error: h.reason };

  const me = guild.members.me;
  if (!me?.permissions?.has(P.ManageRoles)) {
    return { ok: false, error: 'I need the **Manage Roles** permission to strip roles.' };
  }

  const maxPos = me.roles.highest.position;
  const toRemove = targetMember.roles.cache.filter(r =>
    r.id !== guild.id && !r.managed && r.position < maxPos && DANGEROUS_PERMS.some(perm => r.permissions.has(perm))
  );

  if (!toRemove.size) {
    return { ok: false, error: 'this member has no removable staff/dangerous roles below my highest role.' };
  }

  const removedIds = [...toRemove.keys()];
  const ok = await targetMember.roles.remove(removedIds, `Stripped by ${modMember.user.tag}: ${reason}`).then(() => true).catch(() => false);
  if (!ok) return { ok: false, error: 'failed removing dangerous roles from target.' };

  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'strip',
    targetId: targetMember.id,
    targetTag: targetMember.user.tag,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    active: false,
  });
  const dmSent = await mod.sendPunishmentDm(guild, entry);
  await logActionCase(guild, entry);
  logInfo('MOD', `Stripped ${removedIds.length} role(s) from ${targetMember.user.tag} in ${guild.name}`);

  return {
    ok: true,
    panel: v2ModPanel({
      title: `${getEmoji(cfg, 'modHazard')}   **case #${entry.case_num}  ·  dangerous roles stripped**`,
      subtitle: `moderator  ·  ${modMember.user.tag}`,
      body:
        `${getEmoji(cfg, 'pin')}   **target**  ·  <@${targetMember.id}>  *(\`${targetMember.user.tag}\`)*\n` +
        `${getEmoji(cfg, 'modShield')}   **stripped (${removedIds.length})**  ·  ${removedIds.map(id => `<@&${id}>`).join(' ')}\n\n` +
        `${getEmoji(cfg, 'scroll')}   **reason**\n> *${reason}*`,
      footer: `dm · ${dmSent ? 'sent' : 'closed / failed'}`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

// ── Jail & Unjail ───────────────────────────────────────────────
async function ensureJailSetup(guild) {
  const cfg = DB.getConfig(guild.id);
  let jailRole = cfg?.mod_jail_role_id
    ? (guild.roles.cache.get(cfg.mod_jail_role_id) || await guild.roles.fetch(cfg.mod_jail_role_id).catch(() => null))
    : null;
  let jailChannel = cfg?.mod_jail_channel_id
    ? (guild.channels.cache.get(cfg.mod_jail_channel_id) || await guild.channels.fetch(cfg.mod_jail_channel_id).catch(() => null))
    : null;

  const me = guild.members.me;
  if (!jailRole) {
    if (!me?.permissions?.has(P.ManageRoles)) {
      return { error: 'set a jail role with `/setup mod jail-role` or grant me **Manage Roles** to auto-create one.' };
    }
    jailRole = await guild.roles.create({
      name: 'Jailed',
      color: 0x18191C,
      permissions: [],
      reason: 'Zuko auto-created Jail role',
    }).catch(() => null);
    if (!jailRole) return { error: 'failed to create Jailed role.' };
    DB.setConfigField(guild.id, 'mod_jail_role_id', jailRole.id);
  }

  if (!jailChannel && me?.permissions?.has(P.ManageChannels)) {
    jailChannel = guild.channels.cache.find(c => c.type === ChannelType.GuildText && c.name === 'jail') || null;
    if (!jailChannel) {
      jailChannel = await guild.channels.create({
        name: 'jail',
        type: ChannelType.GuildText,
        permissionOverwrites: [
          { id: guild.roles.everyone.id, deny: [P.ViewChannel] },
          { id: jailRole.id, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory] },
          { id: guild.client.user.id, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory] },
        ],
        reason: 'Zuko auto-created #jail channel',
      }).catch(() => null);
    }
    if (jailChannel) {
      DB.setConfigField(guild.id, 'mod_jail_channel_id', jailChannel.id);
      for (const ch of guild.channels.cache.values()) {
        if (ch.id === jailChannel.id || !ch.permissionOverwrites) continue;
        await ch.permissionOverwrites.edit(jailRole.id, {
          ViewChannel: false,
          SendMessages: false,
          Connect: false,
        }).catch(() => {});
      }
    }
  }

  return { jailRole, jailChannel };
}

async function executeJail(guild, modMember, {
  targetMember, durationMs = null, reason = 'No reason provided.', appeal = null,
}) {
  const mod = getMod();
  const cfg = DB.getConfig(guild.id);
  const h = mod.checkHierarchy(guild, modMember, targetMember);
  if (!h.ok) return { ok: false, error: h.reason };

  if (DB.getJailedMember(guild.id, targetMember.id)) {
    return { ok: false, error: `<@${targetMember.id}> is already jailed.` };
  }

  const setup = await ensureJailSetup(guild);
  if (setup.error) return { ok: false, error: setup.error };
  const { jailRole, jailChannel } = setup;

  const me = guild.members.me;
  const maxPos = me?.roles?.highest?.position ?? 0;
  if (jailRole.position >= maxPos) {
    return { ok: false, error: `move my highest role **above** <@&${jailRole.id}> first.` };
  }

  const savedRoles = targetMember.roles.cache
    .filter(r => r.id !== guild.id && !r.managed && r.id !== jailRole.id && r.position < maxPos)
    .map(r => r.id);

  if (savedRoles.length) {
    await targetMember.roles.remove(savedRoles, `Jailed by ${modMember.user.tag}`).catch(() => {});
  }
  await targetMember.roles.add(jailRole.id, `Jailed by ${modMember.user.tag}: ${reason}`).catch(() => {});

  const expiresAt = durationMs ? (Date.now() + durationMs) : null;
  const appealable = typeof appeal === 'boolean' ? appeal : Boolean(cfg?.mod_appeal_defaults?.mute);
  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'jail',
    targetId: targetMember.id,
    targetTag: targetMember.user.tag,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    durationMs,
    expiresAt,
    roleId: jailRole.id,
    appealable,
    active: true,
  });

  DB.setJailedMember(guild.id, targetMember.id, {
    role_ids: savedRoles,
    jail_role_id: jailRole.id,
    case_num: entry.case_num,
    jailed_at: Date.now(),
    expires_at: expiresAt,
    reason,
  });

  if (expiresAt) {
    DB.addModTimer({
      guildId: guild.id,
      userId: targetMember.id,
      kind: 'jail',
      caseNum: entry.case_num,
      roleId: jailRole.id,
      expiresAt,
    });
  }

  const dmSent = await mod.sendPunishmentDm(guild, entry);
  await logActionCase(guild, entry);
  logInfo('MOD', `Jailed ${targetMember.user.tag} in ${guild.name} (${savedRoles.length} roles saved)`);

  return {
    ok: true,
    caseEntry: entry,
    panel: v2ModPanel({
      title: `${getEmoji(cfg, 'modCuffs')}   **case #${entry.case_num}  ·  member jailed**`,
      subtitle: `moderator  ·  ${modMember.user.tag}`,
      body:
        `${getEmoji(cfg, 'pin')}   **target**  ·  <@${targetMember.id}>  *(\`${targetMember.user.tag}\`)*\n` +
        `${getEmoji(cfg, 'starOut')}   **duration**  ·  ${expiresAt ? `**${fmtDuration(durationMs)}** *(ends <t:${Math.floor(expiresAt / 1000)}:R>)*` : '**indefinite**'}\n` +
        (jailChannel ? `${getEmoji(cfg, 'modLock')}   **jail channel**  ·  <#${jailChannel.id}>\n` : '') +
        `${getEmoji(cfg, 'modShield')}   **roles backed up**  ·  \`${savedRoles.length}\`\n\n` +
        `${getEmoji(cfg, 'scroll')}   **reason**\n> *${reason}*`,
      footer: `dm · ${dmSent ? 'sent' : 'closed / failed'}`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

async function executeUnjail(guild, modMember, { targetMember, reason = 'Unjailed by moderator' }) {
  const mod = getMod();
  const cfg = DB.getConfig(guild.id);
  const jailRec = DB.getJailedMember(guild.id, targetMember.id);
  const jailRoleId = jailRec?.jail_role_id || cfg?.mod_jail_role_id;

  if (!jailRec && (!jailRoleId || !targetMember.roles.cache.has(jailRoleId))) {
    return { ok: false, error: `<@${targetMember.id}> is not currently jailed.` };
  }

  const me = guild.members.me;
  const maxPos = me?.roles?.highest?.position ?? 0;

  if (jailRoleId && targetMember.roles.cache.has(jailRoleId)) {
    await targetMember.roles.remove(jailRoleId, `Unjailed by ${modMember.user.tag}: ${reason}`).catch(() => {});
  }

  let restored = 0;
  if (Array.isArray(jailRec?.role_ids) && jailRec.role_ids.length) {
    const validRestore = jailRec.role_ids.filter(rid => {
      const r = guild.roles.cache.get(rid);
      return r && r.id !== guild.id && !r.managed && r.position < maxPos && !targetMember.roles.cache.has(rid);
    });
    if (validRestore.length) {
      const ok = await targetMember.roles.add(validRestore, `Restored roles on unjail`).then(() => true).catch(() => false);
      if (ok) restored = validRestore.length;
    }
  }

  DB.deleteJailedMember(guild.id, targetMember.id);
  DB.deleteModTimer(guild.id, targetMember.id, 'jail');

  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'unjail',
    targetId: targetMember.id,
    targetTag: targetMember.user.tag,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    active: false,
  });

  const dmSent = await mod.sendPunishmentDm(guild, entry);
  await logActionCase(guild, entry);
  logInfo('MOD', `Unjailed ${targetMember.user.tag} in ${guild.name} (restored ${restored} role(s))`);

  return {
    ok: true,
    caseEntry: entry,
    panel: v2ModPanel({
      title: `${getEmoji(cfg, 'check')}   **case #${entry.case_num}  ·  member unjailed**`,
      subtitle: `moderator  ·  ${modMember.user.tag}`,
      body:
        `${getEmoji(cfg, 'pin')}   **target**  ·  <@${targetMember.id}>  *(\`${targetMember.user.tag}\`)*\n` +
        `${getEmoji(cfg, 'modShield')}   **roles restored**  ·  \`${restored}\`\n\n` +
        `${getEmoji(cfg, 'scroll')}   **reason**\n> *${reason}*`,
      footer: `dm · ${dmSent ? 'sent' : 'closed / failed'}`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

// ── Channel Nuke & Server Lockdown ──────────────────────────────
async function executeChannelNuke(guild, modMember, channel, reason = 'Channel nuked') {
  const cfg = DB.getConfig(guild.id);
  if (!channel?.clone) return { ok: false, error: 'this channel cannot be nuked.' };

  const oldId = channel.id;
  const stickyRec = DB.getSticky(guild.id, oldId);

  const cloned = await channel.clone({
    reason: `Channel nuked by ${modMember.user.tag}: ${reason}`,
  }).catch(() => null);
  if (!cloned) {
    return { ok: false, error: 'failed to clone channel — check Manage Channels permission.' };
  }

  await cloned.setPosition(channel.position).catch(() => {});

  // Preserve sticky & configured references pointing to the old channel
  if (stickyRec) {
    DB.deleteSticky(guild.id, oldId);
    DB.setSticky(guild.id, cloned.id, { ...stickyRec, last_message_id: null });
  }
  const channelFields = [
    'welcome_channel_id', 'level_channel_id', 'mod_appeal_channel_id', 'mod_jail_channel_id',
    'logs_actions_channel_id', 'logs_messages_channel_id', 'logs_roles_channel_id',
    'logs_server_channel_id', 'logs_joins_channel_id', 'logs_voice_channel_id',
  ];
  for (const field of channelFields) {
    if (cfg?.[field] === oldId) DB.setConfigField(guild.id, field, cloned.id);
  }

  await channel.delete(`Nuked by ${modMember.user.tag}: ${reason}`).catch(() => {});

  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'nuke',
    targetId: cloned.id,
    targetTag: `#${cloned.name}`,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    active: false,
  });
  await logActionCase(guild, entry);
  logInfo('MOD', `Nuked #${cloned.name} in ${guild.name} by ${modMember.user.tag}`);

  const noticePanel = v2ModPanel({
    title: `${getEmoji(cfg, 'modHazard')}   **channel nuked**`,
    body: `**by**  ·  <@${modMember.id}>\n**reason**  ·  *${reason}*`,
    footer: `case #${entry.case_num}`,
    accentColor: getEmbedColor(cfg),
  });
  await cloned.send(v2Payload(noticePanel, { allowedMentions: { parse: [] }, guildId: guild.id })).catch(() => {});

  return { ok: true, cloned, caseEntry: entry };
}

async function executeLockdown(guild, modMember, start = true, reason = null) {
  const cfg = DB.getConfig(guild.id);
  const everyone = guild.roles.everyone;
  const reasonText = reason || (start ? 'Server lockdown activated' : 'Server lockdown lifted');

  if (start) {
    const lockedIds = [];
    for (const ch of guild.channels.cache.values()) {
      if (![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(ch.type)) continue;
      if (ch.id === cfg?.mod_jail_channel_id) continue;
      const perms = ch.permissionsFor(everyone);
      if (!perms?.has(P.ViewChannel) || !perms?.has(P.SendMessages)) continue;
      const ok = await ch.permissionOverwrites.edit(everyone, {
        SendMessages: false,
        SendMessagesInThreads: false,
      }, { reason: `Server lockdown by ${modMember.user.tag}: ${reasonText}` }).then(() => true).catch(() => false);
      if (ok) lockedIds.push(ch.id);
    }

    const merged = [...new Set([...(Array.isArray(cfg?.mod_lockdown_channels) ? cfg.mod_lockdown_channels : []), ...lockedIds])];
    DB.setConfigField(guild.id, 'mod_lockdown_channels', merged);

    const entry = DB.addModCase({
      guildId: guild.id,
      action: 'lockdown',
      targetId: guild.id,
      targetTag: `${lockedIds.length} channel(s)`,
      modId: modMember.id,
      modTag: modMember.user.tag,
      reason: reasonText,
      active: false,
    });
    await logActionCase(guild, entry);
    logInfo('MOD', `Lockdown started in ${guild.name}: ${lockedIds.length} channels locked`);

    return {
      ok: true,
      panel: v2ModPanel({
        title: `${getEmoji(cfg, 'modLock')}   **case #${entry.case_num}  ·  server lockdown active**`,
        body: `**locked channels**  ·  \`${lockedIds.length}\`\n**moderator**  ·  <@${modMember.id}>\n\n**reason**\n> *${reasonText}*`,
        footer: 'run /lockdown end to restore unlocked channels',
        accentColor: getEmbedColor(cfg),
      }),
    };
  }

  const stored = Array.isArray(cfg?.mod_lockdown_channels) ? cfg.mod_lockdown_channels : [];
  if (!stored.length) {
    return { ok: false, error: 'no active lockdown channels stored to unlock.' };
  }

  let unlocked = 0;
  for (const chId of stored) {
    const ch = guild.channels.cache.get(chId) || await guild.channels.fetch(chId).catch(() => null);
    if (!ch?.permissionOverwrites) continue;
    const ok = await ch.permissionOverwrites.edit(everyone, {
      SendMessages: null,
      SendMessagesInThreads: null,
    }, { reason: `Server lockdown ended by ${modMember.user.tag}: ${reasonText}` }).then(() => true).catch(() => false);
    if (ok) unlocked++;
  }
  DB.setConfigField(guild.id, 'mod_lockdown_channels', []);

  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'lockdown_end',
    targetId: guild.id,
    targetTag: `${unlocked} channel(s)`,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason: reasonText,
    active: false,
  });
  await logActionCase(guild, entry);
  logInfo('MOD', `Lockdown ended in ${guild.name}: ${unlocked} channels unlocked`);

  return {
    ok: true,
    panel: v2ModPanel({
      title: `${getEmoji(cfg, 'modUnlock')}   **case #${entry.case_num}  ·  server lockdown ended**`,
      body: `**unlocked channels**  ·  \`${unlocked}\`\n**moderator**  ·  <@${modMember.id}>\n\n**reason**\n> *${reasonText}*`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

// ── Forced Nickname ─────────────────────────────────────────────
async function executeForceNick(guild, modMember, { targetMember, nickname = null, reason = 'No reason provided.' }) {
  const mod = getMod();
  const cfg = DB.getConfig(guild.id);
  const h = mod.checkHierarchy(guild, modMember, targetMember);
  if (!h.ok) return { ok: false, error: h.reason };

  const cleanNick = nickname && !/^off$/i.test(nickname.trim()) ? nickname.trim().slice(0, 32) : null;
  const map = { ...(cfg?.mod_forced_nicks || {}) };

  if (!cleanNick) {
    if (!map[targetMember.id]) {
      return { ok: false, error: `<@${targetMember.id}> does not have a forced nickname.` };
    }
    delete map[targetMember.id];
    DB.setConfigField(guild.id, 'mod_forced_nicks', map);
    await targetMember.setNickname(null, `Force-nick cleared by ${modMember.user.tag}`).catch(() => {});
    return {
      ok: true,
      panel: v2Notice(`${getEmoji(cfg, 'check')}   removed forced nickname lock on <@${targetMember.id}>.`),
    };
  }

  map[targetMember.id] = cleanNick;
  DB.setConfigField(guild.id, 'mod_forced_nicks', map);
  const renamed = await targetMember.setNickname(cleanNick, `Force-nick by ${modMember.user.tag}: ${reason}`).then(() => true).catch(() => false);
  if (!renamed) {
    return { ok: false, error: 'failed to change nickname (check Manage Nicknames & role position).' };
  }

  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'forcenick',
    targetId: targetMember.id,
    targetTag: targetMember.user.tag,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason: `Forced nickname: "${cleanNick}" — ${reason}`,
    active: true,
  });
  const dmSent = await mod.sendPunishmentDm(guild, entry);
  await logActionCase(guild, entry);

  return {
    ok: true,
    panel: v2ModPanel({
      title: `${getEmoji(cfg, 'pin')}   **case #${entry.case_num}  ·  nickname locked**`,
      subtitle: `moderator  ·  ${modMember.user.tag}`,
      body: `**target**  ·  <@${targetMember.id}>  →  \`${cleanNick}\`\n\n**reason**\n> *${reason}*`,
      footer: `dm · ${dmSent ? 'sent' : 'closed / failed'}   ·   clear with /forcenick off`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

// ── Image Mute (imute) & Reaction Mute (rmute) ──────────────────
async function ensureMediaRestrictRole(guild, kind) {
  const cfg = DB.getConfig(guild.id);
  const isImg = kind === 'imute';
  const field = isImg ? 'mod_imute_role_id' : 'mod_rmute_role_id';
  let role = cfg?.[field]
    ? (guild.roles.cache.get(cfg[field]) || await guild.roles.fetch(cfg[field]).catch(() => null))
    : null;

  if (!role) {
    const me = guild.members.me;
    if (!me?.permissions?.has(P.ManageRoles)) {
      return { error: `missing **Manage Roles** permission to create the ${isImg ? 'Image Muted' : 'Reaction Muted'} role.` };
    }
    role = await guild.roles.create({
      name: isImg ? 'Image Muted' : 'Reaction Muted',
      color: 0x18191C,
      permissions: [],
      reason: `Zuko auto-created ${kind} role`,
    }).catch(() => null);
    if (!role) return { error: `failed to create ${kind} role.` };
    DB.setConfigField(guild.id, field, role.id);

    const overwritePatch = isImg
      ? { AttachFiles: false, EmbedLinks: false }
      : { AddReactions: false, UseExternalEmojis: false };
    for (const ch of guild.channels.cache.values()) {
      if (!ch.permissionOverwrites) continue;
      await ch.permissionOverwrites.edit(role.id, overwritePatch).catch(() => {});
    }
  }
  return { role };
}

async function executeMediaRestrict(guild, modMember, {
  targetMember, kind, restrict = true, durationMs = null, reason = 'No reason provided.',
}) {
  const mod = getMod();
  const cfg = DB.getConfig(guild.id);
  const h = mod.checkHierarchy(guild, modMember, targetMember);
  if (!h.ok) return { ok: false, error: h.reason };

  const setup = await ensureMediaRestrictRole(guild, kind);
  if (setup.error) return { ok: false, error: setup.error };
  const role = setup.role;

  const isImg = kind === 'imute';
  const label = isImg ? 'image mute' : 'reaction mute';
  const unLabel = isImg ? 'image unmute' : 'reaction unmute';
  const action = restrict ? kind : (isImg ? 'iunmute' : 'runmute');

  if (restrict) {
    await targetMember.roles.add(role.id, `${label} by ${modMember.user.tag}: ${reason}`).catch(() => {});
  } else {
    if (!targetMember.roles.cache.has(role.id)) {
      return { ok: false, error: `<@${targetMember.id}> does not have an active ${label}.` };
    }
    await targetMember.roles.remove(role.id, `${unLabel} by ${modMember.user.tag}: ${reason}`).catch(() => {});
    DB.deleteModTimer(guild.id, targetMember.id, kind);
  }

  const expiresAt = (restrict && durationMs) ? (Date.now() + durationMs) : null;
  const entry = DB.addModCase({
    guildId: guild.id,
    action,
    targetId: targetMember.id,
    targetTag: targetMember.user.tag,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    durationMs: restrict ? durationMs : null,
    expiresAt,
    roleId: role.id,
    active: restrict,
  });

  if (expiresAt) {
    DB.addModTimer({
      guildId: guild.id,
      userId: targetMember.id,
      kind,
      caseNum: entry.case_num,
      roleId: role.id,
      expiresAt,
    });
  }

  const dmSent = await mod.sendPunishmentDm(guild, entry);
  await logActionCase(guild, entry);

  return {
    ok: true,
    caseEntry: entry,
    panel: v2ModPanel({
      title: `${getEmoji(cfg, restrict ? 'modCuffs' : 'check')}   **case #${entry.case_num}  ·  ${restrict ? label : unLabel}**`,
      subtitle: `moderator  ·  ${modMember.user.tag}`,
      body:
        `${getEmoji(cfg, 'pin')}   **target**  ·  <@${targetMember.id}>  *(\`${targetMember.user.tag}\`)*\n` +
        (restrict
          ? `${getEmoji(cfg, 'starOut')}   **duration**  ·  ${expiresAt ? `**${fmtDuration(durationMs)}** *(ends <t:${Math.floor(expiresAt / 1000)}:R>)*` : '**permanent**'}\n`
          : '') +
        `\n${getEmoji(cfg, 'scroll')}   **reason**\n> *${reason}*`,
      footer: `dm · ${dmSent ? 'sent' : 'closed / failed'}`,
      accentColor: getEmbedColor(cfg),
    }),
  };
}

// ── Warn Threshold Auto-Punishment ──────────────────────────────
async function handleWarnEscalation(guild, modMember, targetMember, activeWarns) {
  const cfg = DB.getConfig(guild.id);
  const rules = Array.isArray(cfg?.mod_warn_thresholds) ? cfg.mod_warn_thresholds : [];
  const match = rules.find(r => Number(r.count) === Number(activeWarns));
  if (!match) return null;

  const mod = getMod();
  const reason = `Automatic escalation (${activeWarns} active warnings reached)`;
  if (match.action === 'mute') {
    const dur = Math.max(60_000, Number(match.duration_ms) || 3600_000);
    const res = await mod.executeMute(guild, modMember, { targetMember, durationMs: dur, reason });
    return res.ok ? `auto-muted for **${fmtDuration(dur)}** (Case #${res.caseEntry.case_num})` : null;
  }
  if (match.action === 'jail') {
    const res = await executeJail(guild, modMember, { targetMember, durationMs: match.duration_ms || null, reason });
    return res.ok ? `auto-jailed${match.duration_ms ? ` for **${fmtDuration(match.duration_ms)}**` : ''} (Case #${res.caseEntry.case_num})` : null;
  }
  if (match.action === 'kick') {
    const res = await mod.executeKick(guild, modMember, { targetMember, reason });
    return res.ok ? `auto-kicked (Case #${res.caseEntry.case_num})` : null;
  }
  if (match.action === 'ban') {
    const res = await mod.executeBan(guild, modMember, {
      targetUser: targetMember.user, reason, durationMs: match.duration_ms || null,
    });
    return res.ok ? `auto-banned (Case #${res.caseEntry.case_num})` : null;
  }
  return null;
}

// ── Enforcement Hooks (Rejoin + Nick Change) ────────────────────
async function enforceJailAndForcedNickOnJoin(member) {
  if (!member?.guild || member.user?.bot) return;
  const gid = member.guild.id;
  const cfg = DB.getConfig(gid);

  const jailRec = DB.getJailedMember(gid, member.id);
  const jailRoleId = jailRec?.jail_role_id || cfg?.mod_jail_role_id;
  if (jailRec && jailRoleId) {
    await member.roles.add(jailRoleId, 'Re-applied active jail on rejoin').catch(() => {});
  }

  const forcedNick = cfg?.mod_forced_nicks?.[member.id];
  if (forcedNick) {
    await member.setNickname(forcedNick, 'Enforcing forced nickname on rejoin').catch(() => {});
  }
}

async function enforceForcedNickOnUpdate(oldMember, newMember) {
  if (!newMember?.guild || newMember.user?.bot) return;
  const cfg = DB.getConfig(newMember.guild.id);
  const forcedNick = cfg?.mod_forced_nicks?.[newMember.id];
  if (!forcedNick) return;
  if (newMember.nickname !== forcedNick) {
    await newMember.setNickname(forcedNick, 'Enforcing locked forced nickname').catch(() => {});
  }
}

// ── Confirm Panels & Button Handler (UnbanAll & Nuke) ───────────
function buildConfirmActionPanel(guild, cfg, { kind, userId, channelId = null, detail }) {
  const ck = parseEmojiObject(getEmoji(cfg, 'check'));
  const cr = parseEmojiObject(getEmoji(cfg, 'cross'));

  const confirmId = kind === 'nuke'
    ? `modprem:nuke:confirm:${guild.id}:${userId}:${channelId}`
    : `modprem:unbanall:confirm:${guild.id}:${userId}`;
  const cancelId = kind === 'nuke'
    ? `modprem:nuke:cancel:${guild.id}:${userId}:${channelId}`
    : `modprem:unbanall:cancel:${guild.id}:${userId}`;

  const confirmBtn = new ButtonBuilder().setCustomId(confirmId).setLabel('confirm').setStyle(ButtonStyle.Secondary);
  const cancelBtn  = new ButtonBuilder().setCustomId(cancelId).setLabel('cancel').setStyle(ButtonStyle.Secondary);
  if (ck) try { confirmBtn.setEmoji(ck); } catch (_) {}
  if (cr) try { cancelBtn.setEmoji(cr); } catch (_) {}

  return v2ModPanel({
    title: `${getEmoji(cfg, 'modHazard')}   **confirm ${kind === 'nuke' ? 'channel nuke' : 'unban all'}**`,
    body: detail,
    footer: `only the invoking moderator can confirm`,
    innerRows: [new ActionRowBuilder().addComponents(confirmBtn, cancelBtn)],
    accentColor: getEmbedColor(cfg),
  });
}

async function handleModPremiumButton(interaction) {
  const cid = interaction.customId || '';
  if (!cid.startsWith('modprem:')) return false;

  const [, kind, step, guildId, ownerId, extraId] = cid.split(':');
  if (!interaction.guild || interaction.guild.id !== guildId) return true;

  const cfg = DB.getConfig(guildId);
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');

  if (ownerId && interaction.user.id !== ownerId && !isOwner(interaction.user.id)) {
    await replyV2(interaction, v2Notice(`${cross}   only <@${ownerId}> can confirm or cancel this action.`), {
      ephemeral: true, allowedMentions: { parse: [] },
    });
    return true;
  }

  if (step === 'cancel') {
    await interaction.update(v2Payload(v2Notice(`${cross}   cancelled **${kind}**.`), {
      allowedMentions: { parse: [] }, guildId,
    })).catch(() => {});
    return true;
  }

  if (kind === 'nuke') {
    const ch = interaction.guild.channels.cache.get(extraId)
      || await interaction.guild.channels.fetch(extraId).catch(() => null);
    if (!ch) {
      await interaction.update(v2Payload(v2Notice(`${cross}   channel no longer exists.`), { guildId })).catch(() => {});
      return true;
    }
    await interaction.deferUpdate().catch(() => {});
    const res = await executeChannelNuke(interaction.guild, interaction.member, ch, 'Confirmed channel nuke');
    if (!res.ok) {
      await interaction.editReply(v2Payload(v2Notice(`${cross}   ${res.error}`), { guildId })).catch(() => {});
    }
    return true;
  }

  if (kind === 'unbanall') {
    await interaction.update(v2Payload(v2Notice(`${getEmoji(cfg, 'sparkle')}   unbanning all non-hardbanned users...`), { guildId })).catch(() => {});
    const res = await executeUnbanAll(interaction.guild, interaction.member, 'Confirmed server unban-all');
    await interaction.editReply(v2Payload(
      res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`),
      { allowedMentions: { parse: [] }, guildId }
    )).catch(() => {});
    return true;
  }

  return true;
}

module.exports = {
  parseBulkUserIds,
  executeMassBan,
  executeMassKick,
  executeHardban,
  executeUnhardban,
  executeUnbanAll,
  executeStrip,
  ensureJailSetup,
  executeJail,
  executeUnjail,
  executeChannelNuke,
  executeLockdown,
  executeForceNick,
  executeMediaRestrict,
  handleWarnEscalation,
  enforceJailAndForcedNickOnJoin,
  enforceForcedNickOnUpdate,
  buildConfirmActionPanel,
  handleModPremiumButton,
};
