'use strict';

const { ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const DB = require('../../db');
const { logInfo, logWarn, logError } = require('../logger');
const { COMPONENTS_V2_FLAG } = require('../constants');
const {
  getEmoji, getEmbedColor, isOwnerOrAdmin, parseEmojiObject,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Panel, v2Notice, replyV2,
} = require('../v2');
const {
  stripUnsupportedFields, collectAttachmentRefs, parseTemplateInput,
} = require('./templates');

const COMPLETED_ONBOARDING_FLAG = 2; // GuildMemberFlags.CompletedOnboarding (1 << 1)
const ONBOARDING_DELAY_MS       = 2_000;
const FALLBACK_DELAY_MS         = 30_000;

const DELETE_WINDOW_MS_MAP = Object.freeze({
  '24h':    24 * 60 * 60 * 1000,
  '7d':     7 * 24 * 60 * 60 * 1000,
  'always': Infinity,
  'off':    0,
});

const pendingWelcomes = new Map(); // `${guildId}:${userId}` -> { joinedAt, fallbackTimer, sendTimer }

function applyWelcomePlaceholders(value, ctx) {
  if (typeof value === 'string') {
    return value
      .replace(/\{(?:user\.mention|member\.mention|user|member)\}/gi, `<@${ctx.userId}>`)
      .replace(/\{(?:user\.username|user\.name|member\.name|username)\}/gi, ctx.username)
      .replace(/\{(?:user\.tag|member\.tag|tag)\}/gi, ctx.tag)
      .replace(/\{(?:user\.displayname|member\.displayname|displayname|nick)\}/gi, ctx.displayName)
      .replace(/\{(?:user\.id|userid)\}/gi, ctx.userId)
      .replace(/\{(?:user\.avatar|member\.avatar|avatar)\}/gi, ctx.avatarUrl)
      .replace(/\{(?:server\.name|guild\.name|server|guild)\}/gi, ctx.serverName)
      .replace(/\{(?:server\.id|guild\.id)\}/gi, ctx.guildId || '')
      .replace(/\{(?:server\.icon|guild\.icon)\}/gi, ctx.serverIcon || '')
      .replace(/\{(?:server\.membercount|server\.members|server\.member_count|membercount)\}/gi, String(ctx.memberCount))
      .replace(/\{(?:channel\.mention|channel)\}/gi, ctx.channelId ? `<#${ctx.channelId}>` : '');
  }
  if (Array.isArray(value)) return value.map(item => applyWelcomePlaceholders(item, ctx));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = applyWelcomePlaceholders(v, ctx);
    return out;
  }
  return value;
}

function getMissingWelcomeAttachments(spec, savedAttachments = []) {
  const refs = collectAttachmentRefs(spec?.components || spec?.embeds || []);
  if (!refs.length) return [];
  const savedSet = new Set((savedAttachments || []).map(a => String(a?.name || '').toLowerCase()));
  return refs.filter(name => !savedSet.has(name.toLowerCase()));
}

function buildDefaultWelcomeComponents(guild, member, cfg) {
  const sp = getEmoji(cfg, 'sparkle');
  const hd = getEmoji(cfg, 'heartDot');
  const displayName = member?.displayName || member?.user?.username || 'member';
  const avatarUrl = (member?.displayAvatarURL?.({ extension: 'png', size: 256 })
    || member?.user?.displayAvatarURL?.({ extension: 'png', size: 256 })
    || null);

  const innerRows = [];
  if (cfg?.welcome_ping_role_id) {
    const btn = new ButtonBuilder()
      .setCustomId('welcome_ping')
      .setLabel('quick ping role')
      .setStyle(ButtonStyle.Secondary);
    const em = parseEmojiObject(getEmoji(cfg, 'bell'));
    if (em) try { btn.setEmoji(em); } catch (_) {}
    innerRows.push(new ActionRowBuilder().addComponents(btn));
  }

  return v2Panel({
    title: `${sp}   **welcome to ${guild.name}**`,
    subtitle: `member #${guild.memberCount}`,
    thumbnailUrl: avatarUrl,
    body:
      `${hd}   hey <@${member.id}> (*${displayName}*)\n\n` +
      `-# glad to have you here  ·  enjoy your stay`,
    innerRows,
    accentColor: getEmbedColor(cfg),
  });
}

function buildWelcomeFiles(spec, cfg) {
  const refs = collectAttachmentRefs(spec?.components || spec?.embeds || []);
  if (!refs.length) return [];
  const saved = Array.isArray(cfg?.welcome_attachments) ? cfg.welcome_attachments : [];
  if (!saved.length) return [];
  const byName = new Map(saved.map(a => [String(a.name || '').toLowerCase(), a]));
  const files = [];
  for (const refName of refs) {
    const match = byName.get(refName.toLowerCase());
    if (match?.base64) {
      files.push({ attachment: Buffer.from(match.base64, 'base64'), name: refName });
    }
  }
  return files;
}

function buildWelcomePayload(guild, member, { isTest = false } = {}) {
  const cfg = DB.getConfig(guild.id);
  const custom = cfg?.welcome_custom_json;
  const ctx = {
    userId: member.id,
    username: member.user?.username || member.displayName || 'user',
    tag: member.user?.tag || member.user?.username || member.id,
    displayName: member.displayName || member.user?.username || 'user',
    avatarUrl: (member.displayAvatarURL?.({ extension: 'png', size: 256 })
      || member.user?.displayAvatarURL?.({ extension: 'png', size: 256 })
      || ''),
    guildId: guild.id,
    serverName: guild.name,
    serverIcon: (guild.iconURL?.({ extension: 'png', size: 256 }) || ''),
    memberCount: guild.memberCount,
    channelId: cfg?.welcome_channel_id || '',
  };

  const allowedMentions = isTest ? { parse: [] } : { users: [member.id] };

  if (custom) {
    const files = buildWelcomeFiles(custom, cfg);
    if (custom.mode === 'v2') {
      return {
        components: applyWelcomePlaceholders(stripUnsupportedFields(custom.components), ctx),
        flags: COMPONENTS_V2_FLAG,
        allowedMentions,
        ...(files.length ? { files } : {}),
      };
    }
    if (custom.mode === 'classic') {
      const payload = { allowedMentions, ...(files.length ? { files } : {}) };
      if (custom.content) payload.content = applyWelcomePlaceholders(custom.content, ctx);
      if (custom.embeds?.length) payload.embeds = applyWelcomePlaceholders(stripUnsupportedFields(custom.embeds), ctx);
      if (custom.components?.length) payload.components = applyWelcomePlaceholders(stripUnsupportedFields(custom.components), ctx);
      return payload;
    }
    if (custom.mode === 'plain') {
      return {
        content: applyWelcomePlaceholders(custom.content, ctx).slice(0, 2000),
        allowedMentions,
      };
    }
  }

  return {
    components: buildDefaultWelcomeComponents(guild, member, cfg),
    flags: COMPONENTS_V2_FLAG,
    allowedMentions,
  };
}

function clearPendingWelcome(key) {
  const entry = pendingWelcomes.get(key);
  if (!entry) return;
  if (entry.fallbackTimer) clearTimeout(entry.fallbackTimer);
  if (entry.sendTimer) clearTimeout(entry.sendTimer);
  pendingWelcomes.delete(key);
}

async function dispatchWelcome(guild, userId, joinedAt) {
  const key = `${guild.id}:${userId}`;
  clearPendingWelcome(key);

  const cfg = DB.getConfig(guild.id);
  if (cfg?.welcome_enabled === false || !cfg?.welcome_channel_id) return;

  // Verify member hasn't already left before timer fired
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) return;

  const ch = guild.channels.cache.get(cfg.welcome_channel_id)
    || await guild.channels.fetch(cfg.welcome_channel_id).catch(() => null);
  if (!ch?.isTextBased?.()) return;

  const payload = buildWelcomePayload(guild, member, { isTest: false });
  const sent = await ch.send(payload).catch(err => {
    logError('WELCOME', `Failed to send welcome for ${member.user?.tag || member.id}`, err);
    return null;
  });

  if (sent) {
    logInfo('WELCOME', `Posted welcome for ${member.user?.tag || member.id} in #${ch.name || ch.id} (${guild.name})`);
    DB.addWelcomeSent({
      guildId: guild.id,
      userId: member.id,
      channelId: ch.id,
      messageId: sent.id,
      joinedAt,
    });
  }
}

function hasCompletedOnboarding(member) {
  return ((member?.flags?.bitfield ?? 0) & COMPLETED_ONBOARDING_FLAG) !== 0;
}

function handleGuildMemberAdd(member) {
  if (!member?.guild || member.user?.bot) return;
  const cfg = DB.getConfig(member.guild.id);
  if (cfg?.welcome_enabled === false || !cfg?.welcome_channel_id) return;

  const key      = `${member.guild.id}:${member.id}`;
  const joinedAt = member.joinedTimestamp || Date.now();
  clearPendingWelcome(key);

  const waitOnboarding = cfg.welcome_wait_onboarding !== false;
  if (!waitOnboarding) {
    const sendTimer = setTimeout(() => {
      dispatchWelcome(member.guild, member.id, joinedAt);
    }, 1000);
    pendingWelcomes.set(key, { joinedAt, fallbackTimer: null, sendTimer });
    return;
  }

  if (hasCompletedOnboarding(member)) {
    const sendTimer = setTimeout(() => {
      dispatchWelcome(member.guild, member.id, joinedAt);
    }, ONBOARDING_DELAY_MS);
    pendingWelcomes.set(key, { joinedAt, fallbackTimer: null, sendTimer });
    return;
  }

  const fallbackTimer = setTimeout(() => {
    dispatchWelcome(member.guild, member.id, joinedAt);
  }, FALLBACK_DELAY_MS);
  pendingWelcomes.set(key, { joinedAt, fallbackTimer, sendTimer: null });
}

function handleGuildMemberUpdate(oldMember, newMember) {
  if (!newMember?.guild || newMember.user?.bot) return;
  const cfg = DB.getConfig(newMember.guild.id);
  if (cfg?.welcome_enabled === false) {
    clearPendingWelcome(`${newMember.guild.id}:${newMember.id}`);
    return;
  }
  const key   = `${newMember.guild.id}:${newMember.id}`;
  const entry = pendingWelcomes.get(key);
  if (!entry || entry.sendTimer) return;

  if (!hasCompletedOnboarding(oldMember) && hasCompletedOnboarding(newMember)) {
    if (entry.fallbackTimer) {
      clearTimeout(entry.fallbackTimer);
      entry.fallbackTimer = null;
    }
    entry.sendTimer = setTimeout(() => {
      dispatchWelcome(newMember.guild, newMember.id, entry.joinedAt);
    }, ONBOARDING_DELAY_MS);
  }
}

async function handleGuildMemberRemove(member) {
  if (!member?.guild) return;
  const key = `${member.guild.id}:${member.id}`;
  clearPendingWelcome(key);

  const record = DB.getWelcomeSent(member.guild.id, member.id);
  if (!record) return;

  DB.deleteWelcomeSent(member.guild.id, member.id);

  const cfg = DB.getConfig(member.guild.id);
  const mode = cfg?.welcome_delete_mode || '24h';
  const windowMs = DELETE_WINDOW_MS_MAP[mode] ?? DELETE_WINDOW_MS_MAP['24h'];
  if (windowMs <= 0) return;

  if (windowMs === Infinity || (Date.now() - record.joined_at <= windowMs)) {
    const ch = member.guild.channels.cache.get(record.channel_id)
      || await member.guild.channels.fetch(record.channel_id).catch(() => null);
    if (ch) {
      const msg = await ch.messages.fetch(record.message_id).catch(() => null);
      if (msg) await msg.delete().catch(() => {});
    }
    logInfo('WELCOME', `Deleted welcome message for ${member.user?.tag || member.id} (mode=${mode})`);
  }
}

async function handleWelcomeQuickPingButton(interaction) {
  if (!interaction.guild || !interaction.member) return;
  const cfg    = DB.getConfig(interaction.guild.id);
  const roleId = cfg?.welcome_ping_role_id;
  const check  = getEmoji(cfg, 'check');
  const cross  = getEmoji(cfg, 'cross');

  if (!roleId) {
    return replyV2(interaction, v2Notice(`${getEmoji(cfg, 'modInfo')}   no welcome ping role is configured yet.`), { ephemeral: true });
  }

  const role = interaction.guild.roles.cache.get(roleId)
    || await interaction.guild.roles.fetch(roleId).catch(() => null);
  if (!role) {
    return replyV2(interaction, v2Notice(`${cross}   that ping role is not configured properly yet.`), { ephemeral: true });
  }

  const hasRole = interaction.member.roles.cache.has(role.id);
  if (hasRole) {
    await interaction.member.roles.remove(role).catch(() => {});
    return replyV2(interaction, v2Notice(`${check}   removed <@&${role.id}>.`), { ephemeral: true, allowedMentions: { parse: [] } });
  }
  await interaction.member.roles.add(role).catch(() => {});
  return replyV2(interaction, v2Notice(`${check}   added <@&${role.id}>.`), { ephemeral: true, allowedMentions: { parse: [] } });
}

function formatWelcomeJsonExport(custom) {
  if (!custom) return '';
  if (custom.mode === 'v2') {
    return JSON.stringify({ flags: COMPONENTS_V2_FLAG, components: custom.components }, null, 2);
  }
  if (custom.mode === 'classic') {
    return JSON.stringify({
      ...(custom.content ? { content: custom.content } : {}),
      ...(custom.embeds?.length ? { embeds: custom.embeds } : {}),
      ...(custom.components?.length ? { components: custom.components } : {}),
    }, null, 2);
  }
  return custom.content || '';
}

function showWelcomeJsonModal(interaction) {
  const cfg = DB.getConfig(interaction.guild.id);
  const existingStr = formatWelcomeJsonExport(cfg?.welcome_custom_json);

  const modal = new ModalBuilder()
    .setCustomId('welcome:modal:json')
    .setTitle('Upload Welcome Embed / V2 JSON');

  const jsonInput = new TextInputBuilder()
    .setCustomId('json_payload')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(4000)
    .setPlaceholder('{"embeds":[{"title":"Welcome!","description":"Hey {user}, welcome to {server}!"}]}');
  if (existingStr && existingStr.length <= 4000) {
    jsonInput.setValue(existingStr);
  }

  modal.addLabelComponents(
    new LabelBuilder()
      .setLabel('Paste JSON ({user}, {username}, {avatar}, {server}, {membercount})')
      .setTextInputComponent(jsonInput)
  );

  return interaction.showModal(modal);
}

async function handleWelcomeModalSubmit(interaction) {
  if (interaction.customId !== 'welcome:modal:json') return false;
  const gid = interaction.guild?.id;
  const cfg = gid ? DB.getConfig(gid) : null;
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');

  if (!isOwnerOrAdmin(interaction.member)) {
    await replyV2(interaction, v2Notice(`${cross}   only admins or the bot owner can edit welcome JSON.`), { ephemeral: true });
    return true;
  }

  const rawText = interaction.fields.getTextInputValue('json_payload');
  const parsed = parseTemplateInput(rawText, gid, { allowPlainFallback: true });
  if (!parsed.ok) {
    await replyV2(interaction, v2Notice(`${cross}   ${parsed.error}`), { ephemeral: true });
    return true;
  }

  DB.setConfigField(gid, 'welcome_custom_json', parsed.spec);
  const missing = getMissingWelcomeAttachments(parsed.spec, cfg?.welcome_attachments);
  const missingNote = missing.length
    ? `\n\n${getEmoji(cfg, 'modWarn')}   **missing attachment file${missing.length > 1 ? 's' : ''}:** ${missing.map(m => `\`attachment://${m}\``).join(', ')}\n-# discohook \`blob:\` links only work in your browser — attach the image via \`/conf welcome set-json image:<file>\` or replace it with an \`https://\` image link`
    : `\n-# preview anytime with \`/conf welcome test\``;
  await replyV2(interaction, v2Notice(
    `${check}   saved custom **${parsed.spec.mode}** welcome JSON.${missingNote}`
  ), { ephemeral: true });
  return true;
}

async function applyJoinRoles(member) {
  if (!member?.guild) return { assigned: 0 };
  const cfg = DB.getConfig(member.guild.id);
  const roleIds = Array.isArray(cfg?.join_role_ids) ? cfg.join_role_ids : [];
  if (!roleIds.length) return { assigned: 0 };

  if (member.user?.bot && !cfg?.join_roles_include_bots) return { assigned: 0 };
  if (cfg?.join_roles_wait_screening !== false && member.pending) return { deferred: true, assigned: 0 };

  const me = member.guild.members.me
    || await member.guild.members.fetchMe().catch(() => null);
  if (!me?.permissions?.has?.('ManageRoles')) {
    console.warn(`[JoinRole] Missing ManageRoles permission in ${member.guild.name}`);
    return { assigned: 0 };
  }

  const maxPos = me.roles?.highest?.position ?? 0;
  const toAdd = [];
  for (const rid of roleIds) {
    const role = member.guild.roles.cache.get(rid)
      || await member.guild.roles.fetch(rid).catch(() => null);
    if (!role || role.id === member.guild.id || role.managed) continue;
    if (role.position >= maxPos) continue;
    if (!member.roles?.cache?.has?.(role.id)) toAdd.push(role.id);
  }
  if (!toAdd.length) return { assigned: 0 };

  const ok = await member.roles.add(toAdd, 'Zuko auto join role').then(() => true).catch(err => {
    logError('JOINROLE', `Failed adding role(s) to ${member.id}`, err);
    return false;
  });
  if (ok) {
    logInfo('JOINROLE', `Assigned ${toAdd.length} join role(s) to ${member.user?.tag || member.id} in ${member.guild.name}`);
  }
  return { assigned: ok ? toAdd.length : 0 };
}

function handleJoinRoleMemberUpdate(oldMember, newMember) {
  if (oldMember?.pending && !newMember?.pending) {
    applyJoinRoles(newMember).catch(err => console.error('[JoinRole] Post-screening error:', err.message));
  }
}

module.exports = {
  buildWelcomePayload,
  getMissingWelcomeAttachments,
  handleGuildMemberAdd,
  handleGuildMemberUpdate,
  handleGuildMemberRemove,
  handleWelcomeQuickPingButton,
  showWelcomeJsonModal,
  handleWelcomeModalSubmit,
  applyJoinRoles,
  handleJoinRoleMemberUpdate,
};
