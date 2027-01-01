'use strict';

const {
  ChannelType, PermissionFlagsBits: P,
  ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle,
  StringSelectMenuBuilder, RoleSelectMenuBuilder, ChannelSelectMenuBuilder,
  UserSelectMenuBuilder, FileUploadBuilder,
} = require('discord.js');
const DB = require('../../db');
const { BOT_NAME } = require('../constants');
const {
  getEmoji, getButtonEmoji, getEmbedColor, formatHexColor, parseHexColor,
  getPrefix, normalizePrefix, isOwner, isOwnerOrAdmin,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2Separator, v2Section, v2Notice, v2Payload, replyV2,
} = require('../v2');
const { getSetupAdminRoleIds, STAFF_ACTION_ORDER, STAFF_ACTION_META } = require('./moderation');
const { getAntiNukeSettings } = require('./antiNuke');
const { getAntiRaidSettings, isAntiRaidActive, activateRaidMode, deactivateRaidMode } = require('./antiRaid');
const { getFilterSettings } = require('./filters');
const { getLevelSettings, getLevelRoleMap } = require('./leveling');
const { fetchImageDataUri, buildBotCustomizeMenu, buildNameStyleStudioMessage, getStoredBotProfile, DISCORD_FONTS, DISCORD_EFFECTS } = require('./botCustomize');

const MENU_STATE = new Map(); // `${guildId}:${userId}` -> { cat, page, logDraftGroups, logDraftChannel, selectedRoleId }

const LOG_GROUPS = Object.freeze({
  actions:  { field: 'logs_actions_channel_id',  label: 'Moderation & Security Actions', desc: 'Warns, bans, kicks, mutes, jails, anti-nuke & filters' },
  messages: { field: 'logs_messages_channel_id', label: 'Messages',                     desc: 'Message deletes, bulk purges & message edits' },
  roles:    { field: 'logs_roles_channel_id',    label: 'Member Roles',                 desc: 'Role assignments, removals, creates, edits & deletes' },
  server:   { field: 'logs_server_channel_id',   label: 'Server & Channels',            desc: 'Channel, server, emoji & invite changes' },
  joins:    { field: 'logs_joins_channel_id',    label: 'Joins & Leaves',               desc: 'Member joins, account age & leaves' },
  voice:    { field: 'logs_voice_channel_id',    label: 'Voice Activity',               desc: 'Voice joins, leaves, moves & streaming' },
});

function getMenuState(guildId, userId) {
  const k = `${guildId}:${userId}`;
  if (!MENU_STATE.has(k)) {
    MENU_STATE.set(k, { cat: 'moderation', page: 0, logDraftGroups: [], logDraftChannel: null, selectedRoleId: null });
  }
  return MENU_STATE.get(k);
}

function makeEditButton(cfg, customId, labelFallback = null) {
  const btn = new ButtonBuilder().setCustomId(customId).setStyle(ButtonStyle.Secondary);
  if (labelFallback) {
    btn.setLabel(labelFallback);
  } else {
    const em = getButtonEmoji(cfg, 'editIcon', '✏️');
    if (em) try { btn.setEmoji(em); } catch (_) { btn.setLabel('Edit'); }
    else btn.setLabel('Edit');
  }
  return btn.toJSON();
}

function numBadge(cfg, oneBased) {
  const slot = `num${oneBased}`;
  return oneBased >= 1 && oneBased <= 5 ? (getEmoji(cfg, slot) || `\`${oneBased}\``) : `\`${oneBased}\``;
}

// ── 1. Server Settings Hub (Bleed `settings config` style) ──────
function buildServerSettingsMenu(guild, userId, cfg = null, catOverride = null) {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const st = getMenuState(guild.id, userId);
  if (catOverride) st.cat = catOverride;
  const cat = st.cat || 'moderation';

  const px = getPrefix(cfg);
  const hex = formatHexColor(getEmbedColor(cfg));
  const settingsIc = getEmoji(cfg, 'settingsIcon');
  const onIc = getEmoji(cfg, 'toggleOn');
  const offIc = getEmoji(cfg, 'toggleOff');

  const catOptions = [
    { label: 'Moderation',            value: 'moderation', description: 'Logs, mute/jail roles, appeals & staff actions' },
    { label: 'Staff, Mod & Auto Roles', value: 'roles',    description: 'Staff role, mod role, admin roles, immune & join roles' },
    { label: 'Server Logs',           value: 'logs',       description: 'Configure log groups & ignored users/roles' },
    { label: 'Security & Filters',    value: 'security',   description: 'Anti-Nuke admins, Anti-Raid shield & auto-filters' },
    { label: 'Welcome & Leveling',    value: 'community',  description: 'Welcome JSON, leave delete & chat/5m VC leveling' },
    { label: 'Bot Customize & Theme', value: 'customize',  description: 'Prefix, color, server avatar, banner & Name Style' },
  ].map(o => ({ ...o, default: o.value === cat }));

  const catSelect = new StringSelectMenuBuilder()
    .setCustomId(`zmenu:cat:${userId}`)
    .setPlaceholder('Select configuration category...')
    .addOptions(catOptions);

  const inner = [
    v2Section([
      `${settingsIc}   **Server Settings**`,
      `-# Prefix: \`${px}\` · Theme: \`${hex}\` · Server: **${guild.name}**`,
    ], makeEditButton(cfg, `zmenu:quick:${userId}`)),
    new ActionRowBuilder().addComponents(catSelect).toJSON(),
    v2Separator(true, 1),
  ];

  const rowBtn = (key) => makeEditButton(cfg, `zmenu:open:${userId}:${key}`);

  if (cat === 'moderation') {
    const modLog = cfg.logs_actions_channel_id;
    const muteCount = [cfg.mod_mute_role_id, cfg.mod_jail_role_id, cfg.mod_imute_role_id, cfg.mod_rmute_role_id].filter(Boolean).length;
    const staffRole = cfg.staff_role_id;
    const modRole = cfg.mod_role_id;
    const appealCh = cfg.mod_appeal_channel_id;
    const appDef = cfg.mod_appeal_defaults || {};
    const actionsEnabled = STAFF_ACTION_ORDER.filter(k => cfg.mod_staff_actions?.[k]).length;

    inner.push(
      v2Section([`${modLog ? onIc : offIc} **Mod Log:** ${modLog ? `<#${modLog}>` : '*Off*'}`], rowBtn('log_actions')),
      v2Section([
        `${(staffRole || modRole) ? onIc : offIc} **Staff & Mod Roles:** ${[staffRole, modRole].filter(Boolean).length} of 2`,
        `-# Staff: ${staffRole ? `<@&${staffRole}>` : '*none*'} · Mod: ${modRole ? `<@&${modRole}>` : '*none*'}`,
      ], rowBtn('staff_mod_roles')),
      v2Section([
        `${muteCount ? onIc : offIc} **Punishment Roles:** ${muteCount} of 4`,
        `-# Mute: ${cfg.mod_mute_role_id ? `<@&${cfg.mod_mute_role_id}>` : '*none*'} · Jail: ${cfg.mod_jail_role_id ? `<@&${cfg.mod_jail_role_id}>` : '*none*'} · Image/React: ${[cfg.mod_imute_role_id, cfg.mod_rmute_role_id].filter(Boolean).length}/2`,
      ], rowBtn('punishment_roles')),
      v2Section([
        `${actionsEnabled ? onIc : offIc} **Staff Action Matrix:** ${actionsEnabled}/${STAFF_ACTION_ORDER.length} enabled`,
      ], rowBtn('staff_actions')),
      v2Section([
        `${appealCh ? onIc : offIc} **Appeals:** ${appealCh ? `<#${appealCh}>` : '*Off*'}`,
        `-# Appealable: warn ${appDef.warn ? onIc : offIc} · mute ${appDef.mute ? onIc : offIc} · kick ${appDef.kick ? onIc : offIc} · ban ${appDef.ban ? onIc : offIc}`,
      ], rowBtn('appeals'))
    );
  } else if (cat === 'roles') {
    const admins = getSetupAdminRoleIds(cfg);
    const immune = Array.isArray(cfg.mod_immune_role_ids) ? cfg.mod_immune_role_ids : [];
    const joins = Array.isArray(cfg.join_role_ids) ? cfg.join_role_ids : [];
    inner.push(
      v2Section([
        `${(cfg.staff_role_id || cfg.mod_role_id) ? onIc : offIc} **Staff & Mod Roles**`,
        `-# Staff: ${cfg.staff_role_id ? `<@&${cfg.staff_role_id}>` : '*none*'} · Mod: ${cfg.mod_role_id ? `<@&${cfg.mod_role_id}>` : '*none*'}`,
      ], rowBtn('staff_mod_roles')),
      v2Section([`${admins.length ? onIc : offIc} **Zuko Admin Roles:** ${admins.length} role(s)`], rowBtn('list_admins')),
      v2Section([`${immune.length ? onIc : offIc} **Mod-Immune Roles:** ${immune.length} role(s)`], rowBtn('list_immune')),
      v2Section([`${joins.length ? onIc : offIc} **Auto Join Roles:** ${joins.length} role(s) (${cfg.join_roles_include_bots ? 'humans + bots' : 'humans only'})`], rowBtn('list_joinroles')),
      v2Section([`${getEmoji(cfg, 'sparkle')} **Role Icons & Emojis:** customize role look`], rowBtn('role_style'))
    );
  } else if (cat === 'logs') {
    const activeGroups = Object.entries(LOG_GROUPS).filter(([, m]) => Boolean(cfg[m.field]));
    const igUsers = Array.isArray(cfg.logs_ignored_user_ids) ? cfg.logs_ignored_user_ids.length : 0;
    const igRoles = Array.isArray(cfg.logs_ignored_role_ids) ? cfg.logs_ignored_role_ids.length : 0;
    inner.push(
      v2Section([
        `${activeGroups.length ? onIc : offIc} **Server Logs Menu:** ${activeGroups.length}/${Object.keys(LOG_GROUPS).length} groups active`,
        `-# ${activeGroups.length ? activeGroups.map(([, m]) => m.label).join(' · ') : 'No log channels configured yet'}`,
      ], rowBtn('logs_menu')),
      v2Section([
        `${(igUsers || igRoles) ? onIc : offIc} **Log Exemptions:** ${igRoles} role(s) · ${igUsers} user(s)`,
        `-# Ignored user mod actions: ${cfg.logs_ignored_users_show_mod_actions ? 'shown by default' : 'per-user / hidden'}`,
      ], rowBtn('logs_exempt'))
    );
  } else if (cat === 'security') {
    const an = getAntiNukeSettings(cfg);
    const ar = getAntiRaidSettings(cfg);
    const fl = getFilterSettings(cfg);
    const raidNow = isAntiRaidActive(guild.id);
    inner.push(
      v2Section([
        `${an.enabled ? onIc : offIc} **Anti-Nuke:** \`${an.threshold}/${Math.round(an.windowMs / 1000)}s → ${an.punishment}\`${an.revert ? ' *(auto-revert)*' : ''}`,
      ], rowBtn('antinuke')),
      v2Section([
        `${(an.whitelistIds.length || an.whitelistRoles.length) ? onIc : offIc} **Antinuke Admins / Whitelist:** ${an.whitelistIds.length} user(s) · ${an.whitelistRoles.length} role(s)`,
      ], rowBtn('list_antinuke')),
      v2Section([
        `${ar.enabled ? onIc : offIc} **Anti-Raid:** \`${ar.threshold}/${Math.round(ar.windowMs / 1000)}s → ${ar.punishment}\`${raidNow ? ' *(RAID ACTIVE)*' : ''}`,
      ], rowBtn('antiraid')),
      v2Section([
        `${fl.enabled ? onIc : offIc} **Filters & Scam:** Scam ${fl.scamEnabled ? 'ON' : 'OFF'} · ${fl.words.length} blocked word(s)`,
      ], rowBtn('filters'))
    );
  } else if (cat === 'community') {
    const lv = getLevelSettings(cfg);
    const wOn = cfg.welcome_enabled !== false;
    inner.push(
      v2Section([
        `${wOn ? onIc : offIc} **Welcome Messages:** ${cfg.welcome_channel_id ? `<#${cfg.welcome_channel_id}>` : '*not set*'}`,
        `-# Layout: ${cfg.welcome_custom_json ? cfg.welcome_custom_json.mode : 'default v2'} · Delete on leave: ${cfg.welcome_delete_mode || '24h'}`,
      ], rowBtn('welcome_menu')),
      v2Section([
        `${lv.enabled ? onIc : offIc} **Leveling (Text & 5m VC):** ${lv.enabled ? 'Active' : 'Disabled'}`,
        `-# Channel: ${cfg.level_channel_id ? `<#${cfg.level_channel_id}>` : '*disabled*'} · ${lv.msgXp} msg / ${lv.vcXp} vc XP`,
      ], rowBtn('leveling_menu'))
    );
  } else {
    const stored = getStoredBotProfile(cfg);
    const ns = stored.display_name_style;
    inner.push(
      v2Section([`${onIc} **Prefix & Theme Color:** \`${px}\` · \`${hex}\``], rowBtn('quick')),
      v2Section([
        `${(stored.avatar_url || stored.banner_url || stored.bio || stored.nick) ? onIc : offIc} **Bot Server Profile:** Avatar, Banner, Bio & Name`,
      ], rowBtn('customize_menu')),
      v2Section([
        `${ns ? onIc : offIc} **Nitro Display Name Style:** ${ns ? `${DISCORD_FONTS[ns.font]?.label || ns.font} · ${DISCORD_EFFECTS[ns.effect]?.label || ns.effect}` : '*Default*'}`,
      ], rowBtn('namestyle_studio'))
    );
  }

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 2. Server Logs Menu (Bleed `logs menu` Screenshots #2/#3) ───
function buildServerLogsMenu(guild, userId, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const settingsIc = getEmoji(cfg, 'settingsIcon');
  const onIc = getEmoji(cfg, 'toggleOn');
  const offIc = getEmoji(cfg, 'toggleOff');

  const activeEntries = Object.entries(LOG_GROUPS).filter(([, m]) => Boolean(cfg[m.field]));

  const inner = [
    v2Text(`${settingsIc}   **Server Logs**`),
    v2Text(`-# Logging across **${activeEntries.length}** active group(s)`),
    v2Separator(true, 1),
  ];

  if (!activeEntries.length) {
    inner.push(v2Text('There are no log groups configured yet.'));
  } else {
    for (const [key, meta] of activeEntries) {
      const chId = cfg[meta.field];
      inner.push(v2Section([
        `${onIc} **${meta.label}**`,
        `${meta.desc}`,
        `Logging to <#${chId}>`,
      ], makeEditButton(cfg, `zmenu:logedit:${userId}:${key}`)));
    }
  }

  inner.push(
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`zmenu:logadd:${userId}`).setLabel('Add').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`zmenu:logrm:${userId}`).setLabel('Remove').setStyle(ButtonStyle.Secondary).setDisabled(!activeEntries.length),
      new ButtonBuilder().setCustomId(`zmenu:logex:${userId}`).setLabel('Settings').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`zmenu:back:${userId}:logs`).setLabel('Back').setStyle(ButtonStyle.Danger),
    ).toJSON()
  );

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

function buildNewLogGroupPanel(guild, userId, cfg, state = getMenuState(guild.id, userId)) {
  const grpSelect = new StringSelectMenuBuilder()
    .setCustomId(`zmenu:lognewgrp:${userId}`)
    .setPlaceholder('Select Event Group(s)...')
    .setMinValues(1)
    .setMaxValues(Object.keys(LOG_GROUPS).length)
    .addOptions(Object.entries(LOG_GROUPS).map(([k, m]) => ({
      label: m.label,
      value: k,
      description: m.desc.slice(0, 100),
      default: (state.logDraftGroups || []).includes(k),
    })));

  const chSelect = new ChannelSelectMenuBuilder()
    .setCustomId(`zmenu:lognewch:${userId}`)
    .setPlaceholder('Select a Log Channel...')
    .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
    .setMinValues(1)
    .setMaxValues(1);

  const inner = [
    v2Text('**New Log Group**'),
    v2Text('-# Provide the events and the channel to log to'),
    new ActionRowBuilder().addComponents(grpSelect).toJSON(),
    new ActionRowBuilder().addComponents(chSelect).toJSON(),
  ];

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

function buildLogExemptionsPanel(guild, userId, cfg) {
  const sp = getEmoji(cfg, 'sparkle');
  const onIc = getEmoji(cfg, 'toggleOn');
  const offIc = getEmoji(cfg, 'toggleOff');
  const igRoles = Array.isArray(cfg.logs_ignored_role_ids) ? cfg.logs_ignored_role_ids : [];
  const igUsers = Array.isArray(cfg.logs_ignored_user_ids) ? cfg.logs_ignored_user_ids : [];
  const modMap = cfg.logs_ignored_user_mod_map || {};
  const fallbackShow = Boolean(cfg.logs_ignored_users_show_mod_actions);

  const roleMenu = new RoleSelectMenuBuilder()
    .setCustomId(`zmenu:logigroles:${userId}`)
    .setPlaceholder('Pick roles to ignore in logs (overwrites list)...')
    .setMinValues(0)
    .setMaxValues(10);

  const userMenu = new UserSelectMenuBuilder()
    .setCustomId(`zmenu:logigusers:${userId}`)
    .setPlaceholder('Pick users to ignore in logs (overwrites list)...')
    .setMinValues(0)
    .setMaxValues(10);

  const inner = [
    v2Text(`${getEmoji(cfg, 'settingsIcon')}   **Log Exemptions**`),
    v2Text(
      `▸ **ignored roles (${igRoles.length}):** ${igRoles.length ? igRoles.map(id => `<@&${id}>`).join(' ') : '*none*'}\n` +
      `▸ **ignored users (${igUsers.length}):** ${igUsers.length ? igUsers.map(id => `<@${id}> (${(typeof modMap[id] === 'boolean' ? modMap[id] : fallbackShow) ? 'mod actions: ON' : 'mod actions: OFF'})`).join(', ') : '*none*'}`
    ),
    v2Section([
      `${fallbackShow ? onIc : offIc} **Default: Show Ignored Users' Mod Actions**`,
      '-# Let warn/ban/mute performed by ignored users show in Action Logs',
    ], new ButtonBuilder().setCustomId(`zmenu:logdefmod:${userId}`).setLabel(fallbackShow ? 'Turn Off' : 'Turn On').setStyle(ButtonStyle.Secondary).toJSON()),
    new ActionRowBuilder().addComponents(roleMenu).toJSON(),
    new ActionRowBuilder().addComponents(userMenu).toJSON(),
  ];

  if (igUsers.length) {
    const userModSelect = new StringSelectMenuBuilder()
      .setCustomId(`zmenu:logumodpick:${userId}`)
      .setPlaceholder('Toggle warn/ban/mute logging for an ignored user...')
      .addOptions(igUsers.slice(0, 25).map(uid => {
        const u = guild.members.cache.get(uid)?.user || guild.client?.users?.cache?.get(uid);
        const cur = typeof modMap[uid] === 'boolean' ? modMap[uid] : fallbackShow;
        return {
          label: `${u?.tag || uid}`,
          value: uid,
          description: `Currently: ${cur ? 'SHOW moderator actions' : 'HIDE moderator actions'} — tap to toggle`,
        };
      }));
    inner.push(new ActionRowBuilder().addComponents(userModSelect).toJSON());
  }

  inner.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`zmenu:open:${userId}:logs_menu`).setLabel('Back to Server Logs').setStyle(ButtonStyle.Secondary)
  ).toJSON());

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 3. Paginated Role / Admin Menus (Screenshots #4, #5, #6, #8) ─
const LIST_CONFIG = Object.freeze({
  admins:    { title: 'Zuko Admin Roles',    max: 25, noun: 'roles',  emojiSlot: 'modShield', backCat: 'roles',    isUsers: false },
  immune:    { title: 'Mod-Immune Roles',    max: 25, noun: 'roles',  emojiSlot: 'modShield', backCat: 'roles',    isUsers: false },
  joinroles: { title: 'Auto Join Roles',     max: 10, noun: 'roles',  emojiSlot: 'sparkle',   backCat: 'roles',    isUsers: false },
  antinuke:  { title: 'Antinuke Admins',     max: 25, noun: 'admins', emojiSlot: 'crown',     backCat: 'security', isUsers: true  },
});

function getListItems(cfg, kind) {
  if (kind === 'admins') return getSetupAdminRoleIds(cfg);
  if (kind === 'immune') return Array.isArray(cfg.mod_immune_role_ids) ? cfg.mod_immune_role_ids : [];
  if (kind === 'joinroles') return Array.isArray(cfg.join_role_ids) ? cfg.join_role_ids : [];
  if (kind === 'antinuke') return Array.isArray(cfg.antinuke_whitelist_ids) ? cfg.antinuke_whitelist_ids : [];
  return [];
}

function buildPaginatedListMenu(guild, userId, cfg, kind, page = 0) {
  const meta = LIST_CONFIG[kind];
  const items = getListItems(cfg, kind);
  const perPage = 5;
  const totalPages = Math.max(1, Math.ceil(items.length / perPage));
  const safePage = Math.max(0, Math.min(totalPages - 1, page));
  const slice = items.slice(safePage * perPage, safePage * perPage + perPage);

  const listText = slice.length
    ? slice.map((id, idx) => `${numBadge(cfg, idx + 1)} ${meta.isUsers ? `<@${id}>` : `<@&${id}>`}`).join('\n')
    : '*None configured yet.*';

  const prevBtn = new ButtonBuilder()
    .setCustomId(`zmenu:pg:${userId}:${kind}:${Math.max(0, safePage - 1)}`)
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(safePage === 0);
  const prevEm = getButtonEmoji(cfg, 'prevArrow', '◀');
  if (prevEm) try { prevBtn.setEmoji(prevEm); } catch (_) { prevBtn.setLabel('<'); }
  else prevBtn.setLabel('<');

  const nextBtn = new ButtonBuilder()
    .setCustomId(`zmenu:pg:${userId}:${kind}:${Math.min(totalPages - 1, safePage + 1)}`)
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(safePage >= totalPages - 1);
  const nextEm = getButtonEmoji(cfg, 'nextArrow', '▶');
  if (nextEm) try { nextBtn.setEmoji(nextEm); } catch (_) { nextBtn.setLabel('>'); }
  else nextBtn.setLabel('>');

  const row = new ActionRowBuilder().addComponents(
    prevBtn,
    new ButtonBuilder().setCustomId(`zmenu:listadd:${userId}:${kind}`).setLabel('Add').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`zmenu:back:${userId}:${meta.backCat}`).setLabel('Back').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`zmenu:listrm:${userId}:${kind}`).setLabel('Remove').setStyle(ButtonStyle.Secondary).setDisabled(!items.length),
    nextBtn,
  );

  const inner = [
    v2Text(`${getEmoji(cfg, meta.emojiSlot)}   **${meta.title}**`),
    v2Text(`-# ${items.length}/${meta.max} ${meta.noun}${totalPages > 1 ? ` · page ${safePage + 1}/${totalPages}` : ''}`),
    v2Separator(true, 1),
    v2Text(listText),
    v2Separator(true, 1),
    row.toJSON(),
  ];

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 4. Security, Welcome, Leveling & Role Icon/Emoji Menus ──────
function buildSecuritySubMenu(guild, userId, cfg, kind) {
  const onIc = getEmoji(cfg, 'toggleOn');
  const offIc = getEmoji(cfg, 'toggleOff');
  if (kind === 'antinuke') {
    const an = getAntiNukeSettings(cfg);
    const inner = [
      v2Section([`${an.enabled ? onIc : offIc} **Anti-Nuke Protection**`, `-# Threshold: ${an.threshold} actions / ${Math.round(an.windowMs / 1000)}s · Punishment: ${an.punishment}`],
        new ButtonBuilder().setCustomId(`zmenu:toggle:${userId}:antinuke_enabled`).setLabel(an.enabled ? 'Disable' : 'Enable').setStyle(an.enabled ? ButtonStyle.Danger : ButtonStyle.Primary).toJSON()),
      v2Section([`${an.revert ? onIc : offIc} **Auto-Revert Nuke Damage**`, '-# Restores deleted channels, roles & unbans victims'],
        new ButtonBuilder().setCustomId(`zmenu:toggle:${userId}:antinuke_revert`).setLabel(an.revert ? 'Disable' : 'Enable').setStyle(ButtonStyle.Secondary).toJSON()),
      v2Section([`**Rules & Alert Channel**`, `-# ${an.threshold}/${Math.round(an.windowMs / 1000)}s → ${an.punishment}`], makeEditButton(cfg, `zmenu:modal:${userId}:antinuke`)),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`zmenu:open:${userId}:list_antinuke`).setLabel('Whitelist / Admins').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`zmenu:back:${userId}:security`).setLabel('Back').setStyle(ButtonStyle.Danger),
      ).toJSON(),
    ];
    return v2Payload([v2Container(inner, getEmbedColor(cfg))], { guildId: guild.id });
  }
  if (kind === 'antiraid') {
    const ar = getAntiRaidSettings(cfg);
    const active = isAntiRaidActive(guild.id);
    const inner = [
      v2Section([`${ar.enabled ? onIc : offIc} **Automatic Anti-Raid**`, `-# ${ar.threshold} joins / ${Math.round(ar.windowMs / 1000)}s → ${ar.punishment}`],
        new ButtonBuilder().setCustomId(`zmenu:toggle:${userId}:antiraid_enabled`).setLabel(ar.enabled ? 'Disable' : 'Enable').setStyle(ar.enabled ? ButtonStyle.Danger : ButtonStyle.Primary).toJSON()),
      v2Section([`${active ? onIc : offIc} **Live Raid Mode**`, `-# Emergency shield right now`],
        new ButtonBuilder().setCustomId(`zmenu:toggle:${userId}:raid_now`).setLabel(active ? 'Lift Raid Mode' : 'Activate Now').setStyle(ButtonStyle.Secondary).toJSON()),
      v2Section([`**Thresholds & Punishment (OwO Tunable)**`, `-# Includes "none" (alert-only) option`], makeEditButton(cfg, `zmenu:modal:${userId}:antiraid`)),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`zmenu:back:${userId}:security`).setLabel('Back').setStyle(ButtonStyle.Danger)
      ).toJSON(),
    ];
    return v2Payload([v2Container(inner, getEmbedColor(cfg))], { guildId: guild.id });
  }
  const fl = getFilterSettings(cfg);
  const inner = [
    v2Section([`${fl.enabled ? onIc : offIc} **Auto-Filter System**`],
      new ButtonBuilder().setCustomId(`zmenu:toggle:${userId}:filter_enabled`).setLabel(fl.enabled ? 'Disable' : 'Enable').setStyle(fl.enabled ? ButtonStyle.Danger : ButtonStyle.Primary).toJSON()),
    v2Section([`${fl.scamEnabled ? onIc : offIc} **Scam & Phishing Filter**`],
      new ButtonBuilder().setCustomId(`zmenu:toggle:${userId}:filter_scam_enabled`).setLabel(fl.scamEnabled ? 'Disable' : 'Enable').setStyle(ButtonStyle.Secondary).toJSON()),
    v2Section([`**Blocked Words (${fl.words.length}) & Exemptions**`, `-# Action: ${fl.action} · Exempt Roles: ${fl.exemptRoles.length}`], makeEditButton(cfg, `zmenu:modal:${userId}:filter`)),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`zmenu:back:${userId}:security`).setLabel('Back').setStyle(ButtonStyle.Danger)
    ).toJSON(),
  ];
  return v2Payload([v2Container(inner, getEmbedColor(cfg))], { guildId: guild.id });
}

function buildRoleStyleMenu(guild, userId, cfg, roleId = null) {
  const sp = getEmoji(cfg, 'sparkle');
  const picked = roleId ? guild.roles.cache.get(roleId) : null;
  const roleSelect = new RoleSelectMenuBuilder()
    .setCustomId(`zmenu:rolesel:${userId}`)
    .setPlaceholder(picked ? `@${picked.name}` : 'Pick a role to customize icon / emoji / color...')
    .setMinValues(1)
    .setMaxValues(1);

  const inner = [
    v2Text(`${sp}   **Role Icon, Emoji & Color Studio**`),
    v2Text(picked
      ? `▸ **selected role:** <@&${picked.id}> (\`${picked.hexColor || '#000000'}\`)\n▸ **unicode emoji:** ${picked.unicodeEmoji || '*none*'} · **icon:** ${picked.iconURL?.() ? `[custom](${picked.iconURL()})` : '*none*'}`
      : '-# Select any role below to change its **Role Icon**, **Role Emoji**, **Name**, or **Color**. *(Discord requires Server Level 2+ for custom Role Icons)*'),
    new ActionRowBuilder().addComponents(roleSelect).toJSON(),
  ];

  if (picked) {
    inner.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`zmenu:rolemodal:${userId}:${picked.id}`).setLabel('Edit Icon / Emoji / Color').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`zmenu:roleclearicon:${userId}:${picked.id}`).setLabel('Clear Icon & Emoji').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`zmenu:back:${userId}:roles`).setLabel('Back').setStyle(ButtonStyle.Danger),
    ).toJSON());
  } else {
    inner.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`zmenu:back:${userId}:roles`).setLabel('Back').setStyle(ButtonStyle.Danger)
    ).toJSON());
  }

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 5. Modals & Menu Interaction Router (`zmenu:`) ─────────────
async function handleBleedMenuInteraction(interaction) {
  const cid = interaction.customId || '';
  if (!cid.startsWith('zmenu:')) return false;
  if (!interaction.guild) return true;

  const gid = interaction.guild.id;
  const cfg = DB.getConfig(gid) || {};
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');

  if (!isOwnerOrAdmin(interaction.member, cfg)) {
    await replyV2(interaction, v2Notice(`${cross}   only admins or the server owner can change server settings.`), { ephemeral: true });
    return true;
  }

  const parts = cid.split(':');
  const action = parts[1];
  const uid = parts[2];

  // Modal Submissions
  if (interaction.isModalSubmit()) {
    if (action === 'mquick') {
      const rawPx = (interaction.fields.getTextInputValue('prefix') || '').trim();
      const rawCol = (interaction.fields.getTextInputValue('color') || '').trim();
      if (rawPx) {
        if (['reset', 'default'].includes(rawPx.toLowerCase())) DB.setConfigField(gid, 'prefix', undefined);
        else {
          const pRes = normalizePrefix(rawPx);
          if (!pRes.ok) { await replyV2(interaction, v2Notice(`${cross}   ${pRes.error}`), { ephemeral: true }); return true; }
          DB.setConfigField(gid, 'prefix', pRes.prefix);
        }
      }
      if (rawCol) {
        if (['reset', 'default'].includes(rawCol.toLowerCase())) DB.setConfigField(gid, 'embed_color', undefined);
        else {
          const c = parseHexColor(rawCol);
          if (c === null) { await replyV2(interaction, v2Notice(`${cross}   invalid hex color (e.g. \`#18191C\`).`), { ephemeral: true }); return true; }
          DB.setConfigField(gid, 'embed_color', c);
        }
      }
      await replyV2(interaction, v2Notice(`${check}   updated server prefix & theme color.`), { ephemeral: true });
      return true;
    }

    if (action === 'mlistadd') {
      const kind = parts[3];
      const meta = LIST_CONFIG[kind];
      const selected = meta.isUsers
        ? (interaction.fields.getSelectedUsers('targets', false)?.map(u => u.id) || [])
        : (interaction.fields.getSelectedRoles('targets', false)?.map(r => r.id) || []);
      const cur = new Set(getListItems(cfg, kind));
      for (const id of selected) {
        if (id !== gid) cur.add(id);
      }
      const nextArr = [...cur].slice(0, meta.max);
      const field = kind === 'admins' ? 'setup_admin_role_ids'
        : kind === 'immune' ? 'mod_immune_role_ids'
          : kind === 'joinroles' ? 'join_role_ids'
            : 'antinuke_whitelist_ids';
      DB.setConfigField(gid, field, nextArr);
      await interaction.update(buildPaginatedListMenu(interaction.guild, uid, DB.getConfig(gid), kind, 0)).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   updated **${meta.title}** (${nextArr.length} total).`), { ephemeral: true });
      });
      return true;
    }

    if (action === 'mlistrm') {
      const kind = parts[3];
      const meta = LIST_CONFIG[kind];
      const toRemove = new Set(interaction.fields.getStringSelectValues('remove_ids') || []);
      const nextArr = getListItems(cfg, kind).filter(id => !toRemove.has(id));
      const field = kind === 'admins' ? 'setup_admin_role_ids'
        : kind === 'immune' ? 'mod_immune_role_ids'
          : kind === 'joinroles' ? 'join_role_ids'
            : 'antinuke_whitelist_ids';
      DB.setConfigField(gid, field, nextArr);
      await interaction.update(buildPaginatedListMenu(interaction.guild, uid, DB.getConfig(gid), kind, 0)).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   removed **${toRemove.size}** entry(s) from **${meta.title}**.`), { ephemeral: true });
      });
      return true;
    }

    if (action === 'mstaffmod') {
      const staff = interaction.fields.getSelectedRoles('staff', false)?.first()?.id;
      const mod = interaction.fields.getSelectedRoles('mod', false)?.first()?.id;
      DB.setConfigField(gid, 'staff_role_id', staff || undefined);
      DB.setConfigField(gid, 'mod_role_id', mod || undefined);
      await replyV2(interaction, v2Notice(`${check}   updated **staff role** & **mod role**.`), { ephemeral: true });
      return true;
    }

    if (action === 'mpunish') {
      const muteR = interaction.fields.getSelectedRoles('mute', false)?.first()?.id;
      const jailR = interaction.fields.getSelectedRoles('jail', false)?.first()?.id;
      const imuteR = interaction.fields.getSelectedRoles('imute', false)?.first()?.id;
      const rmuteR = interaction.fields.getSelectedRoles('rmute', false)?.first()?.id;
      const jailCh = interaction.fields.getSelectedChannels('jailch', false)?.first()?.id;
      DB.setConfigField(gid, 'mod_mute_role_id', muteR || undefined);
      DB.setConfigField(gid, 'mod_jail_role_id', jailR || undefined);
      DB.setConfigField(gid, 'mod_imute_role_id', imuteR || undefined);
      DB.setConfigField(gid, 'mod_rmute_role_id', rmuteR || undefined);
      DB.setConfigField(gid, 'mod_jail_channel_id', jailCh || undefined);
      await replyV2(interaction, v2Notice(`${check}   updated punishment roles & jail channel.`), { ephemeral: true });
      return true;
    }

    if (action === 'mantinuke') {
      if (!isOwner(interaction.user.id) && interaction.user.id !== interaction.guild.ownerId) {
        await replyV2(interaction, v2Notice(`${cross}   Server Owner or Bot Owner only.`), { ephemeral: true });
        return true;
      }
      const thresh = Math.max(2, Math.min(20, parseInt(interaction.fields.getTextInputValue('threshold'), 10) || 3));
      const winSec = Math.max(5, Math.min(120, parseInt(interaction.fields.getTextInputValue('window'), 10) || 15));
      const pun = interaction.fields.getStringSelectValues('punishment')?.[0] || 'strip';
      DB.setConfigField(gid, 'antinuke_threshold', thresh);
      DB.setConfigField(gid, 'antinuke_window_ms', winSec * 1000);
      DB.setConfigField(gid, 'antinuke_punishment', pun);
      await replyV2(interaction, v2Notice(`${check}   anti-nuke updated: \`${thresh}/${winSec}s → ${pun}\`.`), { ephemeral: true });
      return true;
    }

    if (action === 'mantiraid') {
      const thresh = Math.max(3, Math.min(100, parseInt(interaction.fields.getTextInputValue('threshold'), 10) || 15));
      const winSec = Math.max(3, Math.min(120, parseInt(interaction.fields.getTextInputValue('window'), 10) || 10));
      const pun = interaction.fields.getStringSelectValues('punishment')?.[0] || 'none';
      DB.setConfigField(gid, 'antiraid_threshold', thresh);
      DB.setConfigField(gid, 'antiraid_window_ms', winSec * 1000);
      DB.setConfigField(gid, 'antiraid_punishment', pun);
      await replyV2(interaction, v2Notice(`${check}   anti-raid updated: \`${thresh} joins/${winSec}s → ${pun}\`.`), { ephemeral: true });
      return true;
    }

    if (action === 'mfilter') {
      const wordsRaw = interaction.fields.getTextInputValue('words') || '';
      const words = [...new Set(wordsRaw.split(/[,\n]+/).map(w => w.trim().toLowerCase()).filter(Boolean))];
      const act = interaction.fields.getStringSelectValues('action')?.[0] || 'delete';
      const exemptRoles = interaction.fields.getSelectedRoles('exempt_roles', false)?.map(r => r.id) || [];
      DB.setConfigField(gid, 'filter_words', words);
      DB.setConfigField(gid, 'filter_action', act);
      DB.setConfigField(gid, 'filter_exempt_roles', exemptRoles);
      await replyV2(interaction, v2Notice(`${check}   updated filters (**${words.length}** words · action \`${act}\` · **${exemptRoles.length}** exempt roles).`), { ephemeral: true });
      return true;
    }

    if (action === 'mwelcome') {
      const ch = interaction.fields.getSelectedChannels('channel', false)?.first()?.id;
      const delMode = interaction.fields.getStringSelectValues('delete_mode')?.[0] || '24h';
      const rawJson = (interaction.fields.getTextInputValue('json') || '').trim();
      DB.setConfigField(gid, 'welcome_channel_id', ch || undefined);
      DB.setConfigField(gid, 'welcome_delete_mode', delMode);
      if (rawJson) {
        const { parseTemplateInput } = require('./templates');
        const parsed = parseTemplateInput(rawJson);
        if (!parsed.ok) { await replyV2(interaction, v2Notice(`${cross}   ${parsed.error}`), { ephemeral: true }); return true; }
        DB.setConfigField(gid, 'welcome_custom_json', parsed.spec);
      }
      await replyV2(interaction, v2Notice(`${check}   updated welcome channel & delete mode (\`${delMode}\`).`), { ephemeral: true });
      return true;
    }

    if (action === 'mleveling') {
      const ch = interaction.fields.getSelectedChannels('channel', false)?.first()?.id;
      const msgXp = Math.max(1, Math.min(500, parseInt(interaction.fields.getTextInputValue('msg_xp'), 10) || 20));
      const vcXp = Math.max(1, Math.min(1000, parseInt(interaction.fields.getTextInputValue('vc_xp'), 10) || 50));
      DB.setConfigField(gid, 'level_channel_id', ch || undefined);
      DB.setConfigField(gid, 'level_msg_xp', msgXp);
      DB.setConfigField(gid, 'level_vc_xp', vcXp);
      await replyV2(interaction, v2Notice(`${check}   updated leveling (**${msgXp} msg XP** · **${vcXp} VC XP/5m**).`), { ephemeral: true });
      return true;
    }

    if (action === 'mrole') {
      const roleId = parts[3];
      const role = interaction.guild.roles.cache.get(roleId);
      if (!role) { await replyV2(interaction, v2Notice(`${cross}   role not found.`), { ephemeral: true }); return true; }
      const colorRaw = (interaction.fields.getTextInputValue('color') || '').trim();
      const emojiRaw = (interaction.fields.getTextInputValue('emoji') || '').trim();
      const uploaded = interaction.fields.getUploadedFiles('icon', false)?.first()?.url || '';
      const iconUrlRaw = (interaction.fields.getTextInputValue('icon_url') || '').trim();
      await interaction.deferReply({ ephemeral: true });

      const editBody = {};
      if (colorRaw) {
        if (['reset', 'clear'].includes(colorRaw.toLowerCase())) editBody.color = 0;
        else {
          const parsedCol = parseHexColor(colorRaw);
          if (parsedCol === null) { await replyV2(interaction, v2Notice(`${cross}   invalid hex color.`), { ephemeral: true }); return true; }
          editBody.color = parsedCol;
        }
      }
      if (emojiRaw) {
        if (['reset', 'clear'].includes(emojiRaw.toLowerCase())) {
          editBody.unicodeEmoji = null;
        } else {
          const cm = emojiRaw.match(/^<a?:[a-zA-Z0-9_]+:(\d{17,20})>$/);
          if (cm) {
            const anim = emojiRaw.startsWith('<a:');
            const img = await fetchImageDataUri(`https://cdn.discordapp.com/emojis/${cm[1]}.${anim ? 'gif' : 'png'}?size=256`);
            if (!img.ok) { await replyV2(interaction, v2Notice(`${cross}   ${img.error}`), { ephemeral: true }); return true; }
            editBody.icon = img.dataUri;
          } else {
            editBody.unicodeEmoji = emojiRaw;
          }
        }
      }
      if (uploaded || iconUrlRaw) {
        if (['reset', 'clear'].includes(iconUrlRaw.toLowerCase())) {
          editBody.icon = null;
        } else {
          const img = await fetchImageDataUri(uploaded || iconUrlRaw);
          if (!img.ok) { await replyV2(interaction, v2Notice(`${cross}   ${img.error}`), { ephemeral: true }); return true; }
          editBody.icon = img.dataUri;
        }
      }

      if (!Object.keys(editBody).length) {
        await replyV2(interaction, v2Notice(`${cross}   no role changes entered.`), { ephemeral: true });
        return true;
      }
      try {
        await role.edit({ ...editBody, reason: `Role styled by ${interaction.user.tag}` });
        await replyV2(interaction, v2Notice(`${check}   updated <@&${role.id}> appearance!`), { ephemeral: true, allowedMentions: { parse: [] } });
      } catch (err) {
        await replyV2(interaction, v2Notice(`${cross}   failed updating role (check Manage Roles / role hierarchy / Server Boost Level 2 for icons): ${err.message}`), { ephemeral: true });
      }
      return true;
    }

    return true;
  }

  // Ownership check on non-modal menu controls
  if (uid && uid !== interaction.user.id) {
    await replyV2(interaction, v2Notice(`${cross}   run \`/conf\` yourself to change settings.`), { ephemeral: true });
    return true;
  }

  const state = getMenuState(gid, interaction.user.id);

  // Select Menus
  if (interaction.isStringSelectMenu()) {
    if (action === 'cat') {
      const cat = interaction.values?.[0] || 'moderation';
      await interaction.update(buildServerSettingsMenu(interaction.guild, interaction.user.id, cfg, cat)).catch(() => {});
      return true;
    }
    if (action === 'lognewgrp') {
      state.logDraftGroups = interaction.values || [];
      if (state.logDraftGroups.length && state.logDraftChannel) {
        for (const k of state.logDraftGroups) {
          if (LOG_GROUPS[k]) DB.setConfigField(gid, LOG_GROUPS[k].field, state.logDraftChannel);
        }
        const cnt = state.logDraftGroups.length;
        const ch = state.logDraftChannel;
        state.logDraftGroups = [];
        state.logDraftChannel = null;
        await interaction.update(v2Payload(v2Notice(`${check}   configured **${cnt}** log group(s) → <#${ch}>.`), { guildId: gid })).catch(() => {});
        return true;
      }
      await interaction.update(buildNewLogGroupPanel(interaction.guild, interaction.user.id, cfg, state)).catch(() => {});
      return true;
    }
    if (action === 'logrmpick') {
      for (const k of (interaction.values || [])) {
        if (LOG_GROUPS[k]) DB.setConfigField(gid, LOG_GROUPS[k].field, undefined);
      }
      await interaction.update(buildServerLogsMenu(interaction.guild, interaction.user.id, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'logumodpick') {
      const targetUid = interaction.values?.[0];
      if (targetUid) {
        const curMap = { ...(cfg.logs_ignored_user_mod_map || {}) };
        const curVal = typeof curMap[targetUid] === 'boolean' ? curMap[targetUid] : Boolean(cfg.logs_ignored_users_show_mod_actions);
        curMap[targetUid] = !curVal;
        DB.setConfigField(gid, 'logs_ignored_user_mod_map', curMap);
      }
      await interaction.update(buildLogExemptionsPanel(interaction.guild, interaction.user.id, DB.getConfig(gid))).catch(() => {});
      return true;
    }
  }

  if (interaction.isChannelSelectMenu()) {
    if (action === 'lognewch') {
      state.logDraftChannel = interaction.values?.[0] || null;
      if (state.logDraftGroups.length && state.logDraftChannel) {
        for (const k of state.logDraftGroups) {
          if (LOG_GROUPS[k]) DB.setConfigField(gid, LOG_GROUPS[k].field, state.logDraftChannel);
        }
        const cnt = state.logDraftGroups.length;
        const ch = state.logDraftChannel;
        state.logDraftGroups = [];
        state.logDraftChannel = null;
        await interaction.update(v2Payload(v2Notice(`${check}   configured **${cnt}** log group(s) → <#${ch}>.`), { guildId: gid })).catch(() => {});
        return true;
      }
      await interaction.update(buildNewLogGroupPanel(interaction.guild, interaction.user.id, cfg, state)).catch(() => {});
      return true;
    }
    if (action === 'logedit_ch') {
      const groupKey = parts[3];
      const chId = interaction.values?.[0];
      if (LOG_GROUPS[groupKey]) DB.setConfigField(gid, LOG_GROUPS[groupKey].field, chId || undefined);
      await interaction.update(buildServerLogsMenu(interaction.guild, interaction.user.id, DB.getConfig(gid))).catch(() => {});
      return true;
    }
  }

  if (interaction.isRoleSelectMenu()) {
    if (action === 'logigroles') {
      DB.setConfigField(gid, 'logs_ignored_role_ids', (interaction.values || []).filter(id => id !== gid));
      await interaction.update(buildLogExemptionsPanel(interaction.guild, interaction.user.id, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'rolesel') {
      state.selectedRoleId = interaction.values?.[0] || null;
      await interaction.update(buildRoleStyleMenu(interaction.guild, interaction.user.id, cfg, state.selectedRoleId)).catch(() => {});
      return true;
    }
  }

  if (interaction.isUserSelectMenu()) {
    if (action === 'logigusers') {
      DB.setConfigField(gid, 'logs_ignored_user_ids', interaction.values || []);
      await interaction.update(buildLogExemptionsPanel(interaction.guild, interaction.user.id, DB.getConfig(gid))).catch(() => {});
      return true;
    }
  }

  // Buttons
  if (interaction.isButton()) {
    if (action === 'back') {
      const cat = parts[3] || state.cat || 'moderation';
      await interaction.update(buildServerSettingsMenu(interaction.guild, interaction.user.id, cfg, cat)).catch(() => {});
      return true;
    }
    if (action === 'pg') {
      const kind = parts[3];
      const page = parseInt(parts[4] || '0', 10) || 0;
      await interaction.update(buildPaginatedListMenu(interaction.guild, interaction.user.id, cfg, kind, page)).catch(() => {});
      return true;
    }
    if (action === 'listadd') {
      const kind = parts[3];
      const meta = LIST_CONFIG[kind];
      const modal = new ModalBuilder()
        .setCustomId(`zmenu:mlistadd:${interaction.user.id}:${kind}`)
        .setTitle(`Add to ${meta.title}`);
      const picker = meta.isUsers
        ? new UserSelectMenuBuilder().setCustomId('targets').setRequired(true).setMinValues(1).setMaxValues(10)
        : new RoleSelectMenuBuilder().setCustomId('targets').setRequired(true).setMinValues(1).setMaxValues(10);
      modal.addLabelComponents(
        new LabelBuilder()
          .setLabel(meta.isUsers ? 'Users / Bots' : 'Roles')
          .setDescription(`Pick ${meta.noun} to add to ${meta.title}`)
          [meta.isUsers ? 'setUserSelectMenuComponent' : 'setRoleSelectMenuComponent'](picker)
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'listrm') {
      const kind = parts[3];
      const meta = LIST_CONFIG[kind];
      const items = getListItems(cfg, kind);
      const modal = new ModalBuilder()
        .setCustomId(`zmenu:mlistrm:${interaction.user.id}:${kind}`)
        .setTitle(`Remove from ${meta.title}`);
      const sel = new StringSelectMenuBuilder()
        .setCustomId('remove_ids')
        .setRequired(true)
        .setMinValues(1)
        .setMaxValues(Math.min(25, items.length))
        .addOptions(items.slice(0, 25).map(id => {
          const obj = meta.isUsers
            ? (interaction.guild.members.cache.get(id)?.user || interaction.client.users.cache.get(id))
            : interaction.guild.roles.cache.get(id);
          return { label: obj ? (meta.isUsers ? (obj.tag || obj.username) : `@${obj.name}`) : id, value: id };
        }));
      modal.addLabelComponents(new LabelBuilder().setLabel(`Select ${meta.noun} to remove`).setStringSelectMenuComponent(sel));
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'logadd') {
      state.logDraftGroups = [];
      state.logDraftChannel = null;
      await interaction.reply({ ...buildNewLogGroupPanel(interaction.guild, interaction.user.id, cfg, state), ephemeral: true }).catch(() => {});
      return true;
    }
    if (action === 'logrm') {
      const active = Object.entries(LOG_GROUPS).filter(([, m]) => Boolean(cfg[m.field]));
      const rmSelect = new StringSelectMenuBuilder()
        .setCustomId(`zmenu:logrmpick:${interaction.user.id}`)
        .setPlaceholder('Select log group(s) to disable...')
        .setMinValues(1)
        .setMaxValues(active.length)
        .addOptions(active.map(([k, m]) => ({ label: m.label, value: k, description: `#${interaction.guild.channels.cache.get(cfg[m.field])?.name || 'channel'}` })));
      await interaction.reply({
        ...v2Payload([v2Container([v2Text('**Remove Log Group**'), new ActionRowBuilder().addComponents(rmSelect).toJSON()], getEmbedColor(cfg))], { guildId: gid }),
        ephemeral: true,
      }).catch(() => {});
      return true;
    }
    if (action === 'logedit') {
      const groupKey = parts[3];
      const meta = LOG_GROUPS[groupKey];
      const chSel = new ChannelSelectMenuBuilder()
        .setCustomId(`zmenu:logedit_ch:${interaction.user.id}:${groupKey}`)
        .setPlaceholder(`Pick new channel for ${meta?.label || groupKey}...`)
        .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);
      await interaction.reply({
        ...v2Payload([v2Container([v2Text(`**Edit ${meta?.label || groupKey} Log**`), new ActionRowBuilder().addComponents(chSel).toJSON()], getEmbedColor(cfg))], { guildId: gid }),
        ephemeral: true,
      }).catch(() => {});
      return true;
    }
    if (action === 'logex') {
      await interaction.update(buildLogExemptionsPanel(interaction.guild, interaction.user.id, cfg)).catch(() => {});
      return true;
    }
    if (action === 'logdefmod') {
      DB.setConfigField(gid, 'logs_ignored_users_show_mod_actions', !Boolean(cfg.logs_ignored_users_show_mod_actions));
      await interaction.update(buildLogExemptionsPanel(interaction.guild, interaction.user.id, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'quick') {
      const modal = new ModalBuilder().setCustomId(`zmenu:mquick:${interaction.user.id}`).setTitle('Server Prefix & Theme');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Server Prefix (or "reset")').setTextInputComponent(
          new TextInputBuilder().setCustomId('prefix').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(10).setValue(getPrefix(cfg))
        ),
        new LabelBuilder().setLabel('Theme Hex Color (or "reset")').setTextInputComponent(
          new TextInputBuilder().setCustomId('color').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(10).setValue(formatHexColor(getEmbedColor(cfg)))
        )
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'toggle') {
      const field = parts[3];
      if (field === 'raid_now') {
        if (isAntiRaidActive(gid)) await deactivateRaidMode(interaction.guild, 'Lifted via Settings Menu', interaction.user.id);
        else await activateRaidMode(interaction.guild, 'Activated via Settings Menu');
        await interaction.update(buildSecuritySubMenu(interaction.guild, interaction.user.id, DB.getConfig(gid), 'antiraid')).catch(() => {});
        return true;
      }
      const nextVal = field === 'filter_enabled' ? (cfg.filter_enabled === false) : !Boolean(cfg[field] ?? true);
      DB.setConfigField(gid, field, nextVal);
      const secKind = field.startsWith('antinuke') ? 'antinuke' : field.startsWith('antiraid') ? 'antiraid' : 'filter';
      await interaction.update(buildSecuritySubMenu(interaction.guild, interaction.user.id, DB.getConfig(gid), secKind)).catch(() => {});
      return true;
    }
    if (action === 'open') {
      const key = parts[3];
      if (key === 'logs_menu') { await interaction.update(buildServerLogsMenu(interaction.guild, interaction.user.id, cfg)).catch(() => {}); return true; }
      if (key === 'logs_exempt') { await interaction.update(buildLogExemptionsPanel(interaction.guild, interaction.user.id, cfg)).catch(() => {}); return true; }
      if (key === 'log_actions') {
        const chSel = new ChannelSelectMenuBuilder().setCustomId(`zmenu:logedit_ch:${interaction.user.id}:actions`).setPlaceholder('Select Mod Actions Log Channel...').setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);
        await interaction.reply({ ...v2Payload([v2Container([v2Text('**Select Mod Log Channel**'), new ActionRowBuilder().addComponents(chSel).toJSON()], getEmbedColor(cfg))], { guildId: gid }), ephemeral: true }).catch(() => {});
        return true;
      }
      if (key === 'list_admins') { await interaction.update(buildPaginatedListMenu(interaction.guild, interaction.user.id, cfg, 'admins', 0)).catch(() => {}); return true; }
      if (key === 'list_immune') { await interaction.update(buildPaginatedListMenu(interaction.guild, interaction.user.id, cfg, 'immune', 0)).catch(() => {}); return true; }
      if (key === 'list_joinroles') { await interaction.update(buildPaginatedListMenu(interaction.guild, interaction.user.id, cfg, 'joinroles', 0)).catch(() => {}); return true; }
      if (key === 'list_antinuke') { await interaction.update(buildPaginatedListMenu(interaction.guild, interaction.user.id, cfg, 'antinuke', 0)).catch(() => {}); return true; }
      if (key === 'antinuke' || key === 'antiraid' || key === 'filters') { await interaction.update(buildSecuritySubMenu(interaction.guild, interaction.user.id, cfg, key === 'filters' ? 'filter' : key)).catch(() => {}); return true; }
      if (key === 'customize_menu') { await interaction.update(buildBotCustomizeMenu(interaction.guild, interaction.user.id, cfg)).catch(() => {}); return true; }
      if (key === 'namestyle_studio') { await interaction.reply({ ...buildNameStyleStudioMessage(interaction.guild, interaction.user.id, cfg), ephemeral: true }).catch(() => {}); return true; }
      if (key === 'role_style') { await interaction.update(buildRoleStyleMenu(interaction.guild, interaction.user.id, cfg, state.selectedRoleId)).catch(() => {}); return true; }
      if (key === 'staff_actions') {
        const { buildStaffActionsPanel } = require('./moderation');
        await interaction.reply({ ...v2Payload(buildStaffActionsPanel(cfg), { guildId: gid }), ephemeral: true }).catch(() => {});
        return true;
      }
      if (key === 'staff_mod_roles') {
        const modal = new ModalBuilder().setCustomId(`zmenu:mstaffmod:${interaction.user.id}`).setTitle('Staff & Mod Roles');
        modal.addLabelComponents(
          new LabelBuilder().setLabel('Staff Role').setRoleSelectMenuComponent(new RoleSelectMenuBuilder().setCustomId('staff').setRequired(false).setMaxValues(1)),
          new LabelBuilder().setLabel('Moderator Role').setRoleSelectMenuComponent(new RoleSelectMenuBuilder().setCustomId('mod').setRequired(false).setMaxValues(1))
        );
        await interaction.showModal(modal);
        return true;
      }
      if (key === 'punishment_roles') {
        const modal = new ModalBuilder().setCustomId(`zmenu:mpunish:${interaction.user.id}`).setTitle('Mute & Jail Roles');
        modal.addLabelComponents(
          new LabelBuilder().setLabel('Muted Role').setRoleSelectMenuComponent(new RoleSelectMenuBuilder().setCustomId('mute').setRequired(false).setMaxValues(1)),
          new LabelBuilder().setLabel('Jailed Role').setRoleSelectMenuComponent(new RoleSelectMenuBuilder().setCustomId('jail').setRequired(false).setMaxValues(1)),
          new LabelBuilder().setLabel('Image Mute Role').setRoleSelectMenuComponent(new RoleSelectMenuBuilder().setCustomId('imute').setRequired(false).setMaxValues(1)),
          new LabelBuilder().setLabel('Reaction Mute Role').setRoleSelectMenuComponent(new RoleSelectMenuBuilder().setCustomId('rmute').setRequired(false).setMaxValues(1)),
          new LabelBuilder().setLabel('Jail Channel').setChannelSelectMenuComponent(new ChannelSelectMenuBuilder().setCustomId('jailch').setRequired(false).setChannelTypes(ChannelType.GuildText))
        );
        await interaction.showModal(modal);
        return true;
      }
      if (key === 'welcome_menu') {
        const modal = new ModalBuilder().setCustomId(`zmenu:mwelcome:${interaction.user.id}`).setTitle('Welcome Settings');
        modal.addLabelComponents(
          new LabelBuilder().setLabel('Welcome Channel').setChannelSelectMenuComponent(new ChannelSelectMenuBuilder().setCustomId('channel').setRequired(false).setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)),
          new LabelBuilder().setLabel('Auto-Delete When Member Leaves').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('delete_mode').setRequired(true).addOptions(
            { label: 'Always delete on leave', value: 'always', default: cfg.welcome_delete_mode === 'always' },
            { label: 'Delete if left within 24h', value: '24h', default: !cfg.welcome_delete_mode || cfg.welcome_delete_mode === '24h' },
            { label: 'Never auto-delete', value: 'never', default: cfg.welcome_delete_mode === 'never' },
          )),
          new LabelBuilder().setLabel('Custom Welcome JSON (optional)').setTextInputComponent(new TextInputBuilder().setCustomId('json').setStyle(TextInputStyle.Paragraph).setRequired(false).setPlaceholder('Leave empty to keep current'))
        );
        await interaction.showModal(modal);
        return true;
      }
      if (key === 'leveling_menu') {
        const lv = getLevelSettings(cfg);
        const modal = new ModalBuilder().setCustomId(`zmenu:mleveling:${interaction.user.id}`).setTitle('Leveling Settings');
        modal.addLabelComponents(
          new LabelBuilder().setLabel('Level-Up Announce Channel').setChannelSelectMenuComponent(new ChannelSelectMenuBuilder().setCustomId('channel').setRequired(false).setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)),
          new LabelBuilder().setLabel('XP per Message').setTextInputComponent(new TextInputBuilder().setCustomId('msg_xp').setStyle(TextInputStyle.Short).setValue(String(lv.msgXp))),
          new LabelBuilder().setLabel('XP per 5-Min Voice').setTextInputComponent(new TextInputBuilder().setCustomId('vc_xp').setStyle(TextInputStyle.Short).setValue(String(lv.vcXp)))
        );
        await interaction.showModal(modal);
        return true;
      }
      if (key === 'appeals') {
        await replyV2(interaction, v2Notice(`use \`/conf mod appeals\` or the Web Dashboard (\`/dashboard\`) to configure appeal channels & defaults.`), { ephemeral: true });
        return true;
      }
    }
    if (action === 'modal') {
      const which = parts[3];
      if (which === 'antinuke') {
        const an = getAntiNukeSettings(cfg);
        const modal = new ModalBuilder().setCustomId(`zmenu:mantinuke:${interaction.user.id}`).setTitle('Anti-Nuke Rules');
        modal.addLabelComponents(
          new LabelBuilder().setLabel('Action Threshold (2-20)').setTextInputComponent(new TextInputBuilder().setCustomId('threshold').setStyle(TextInputStyle.Short).setValue(String(an.threshold))),
          new LabelBuilder().setLabel('Time Window Seconds (5-120)').setTextInputComponent(new TextInputBuilder().setCustomId('window').setStyle(TextInputStyle.Short).setValue(String(Math.round(an.windowMs / 1000)))),
          new LabelBuilder().setLabel('Punishment').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('punishment').addOptions(
            { label: 'Strip Roles', value: 'strip', default: an.punishment === 'strip' },
            { label: 'Jail', value: 'jail', default: an.punishment === 'jail' },
            { label: 'Kick', value: 'kick', default: an.punishment === 'kick' },
            { label: 'Ban', value: 'ban', default: an.punishment === 'ban' },
          ))
        );
        await interaction.showModal(modal);
        return true;
      }
      if (which === 'antiraid') {
        const ar = getAntiRaidSettings(cfg);
        const modal = new ModalBuilder().setCustomId(`zmenu:mantiraid:${interaction.user.id}`).setTitle('Anti-Raid Settings');
        modal.addLabelComponents(
          new LabelBuilder().setLabel('Joins Threshold (3-100, e.g. 15)').setTextInputComponent(new TextInputBuilder().setCustomId('threshold').setStyle(TextInputStyle.Short).setValue(String(ar.threshold))),
          new LabelBuilder().setLabel('Window Seconds (3-120)').setTextInputComponent(new TextInputBuilder().setCustomId('window').setStyle(TextInputStyle.Short).setValue(String(Math.round(ar.windowMs / 1000)))),
          new LabelBuilder().setLabel('Punishment').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('punishment').addOptions(
            { label: 'No Punishment (Alert Only)', value: 'none', default: ar.punishment === 'none' },
            { label: 'Kick Raiders', value: 'kick', default: ar.punishment === 'kick' },
            { label: 'Ban Raiders', value: 'ban', default: ar.punishment === 'ban' },
            { label: 'Lockdown Channels', value: 'lockdown', default: ar.punishment === 'lockdown' },
          ))
        );
        await interaction.showModal(modal);
        return true;
      }
      if (which === 'filter') {
        const fl = getFilterSettings(cfg);
        const modal = new ModalBuilder().setCustomId(`zmenu:mfilter:${interaction.user.id}`).setTitle('Filters & Exemptions');
        modal.addLabelComponents(
          new LabelBuilder().setLabel('Blocked Words (comma separated)').setTextInputComponent(new TextInputBuilder().setCustomId('words').setStyle(TextInputStyle.Paragraph).setRequired(false).setValue(fl.words.join(', '))),
          new LabelBuilder().setLabel('Punishment').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('action').addOptions(
            { label: 'Delete Only', value: 'delete', default: fl.action === 'delete' },
            { label: 'Warn', value: 'warn', default: fl.action === 'warn' },
            { label: 'Mute', value: 'mute', default: fl.action === 'mute' },
            { label: 'Jail', value: 'jail', default: fl.action === 'jail' },
            { label: 'Kick', value: 'kick', default: fl.action === 'kick' },
            { label: 'Ban', value: 'ban', default: fl.action === 'ban' },
          )),
          new LabelBuilder().setLabel('Exempt Roles (replaces exempt roles list)').setRoleSelectMenuComponent(new RoleSelectMenuBuilder().setCustomId('exempt_roles').setRequired(false).setMinValues(0).setMaxValues(10))
        );
        await interaction.showModal(modal);
        return true;
      }
    }
    if (action === 'rolemodal') {
      const roleId = parts[3];
      const role = interaction.guild.roles.cache.get(roleId);
      if (!role) return true;
      const modal = new ModalBuilder().setCustomId(`zmenu:mrole:${interaction.user.id}:${roleId}`).setTitle(`Style @${role.name}`.slice(0, 45));
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Role Hex Color (or "reset")').setTextInputComponent(new TextInputBuilder().setCustomId('color').setStyle(TextInputStyle.Short).setRequired(false).setValue(role.hexColor)),
        new LabelBuilder().setLabel('Role Emoji (Unicode or <:name:id>, or "reset")').setTextInputComponent(new TextInputBuilder().setCustomId('emoji').setStyle(TextInputStyle.Short).setRequired(false).setValue(role.unicodeEmoji || '')),
        new LabelBuilder().setLabel('Upload Custom Role Icon').setFileUploadComponent(new FileUploadBuilder().setCustomId('icon').setRequired(false).setMaxValues(1)),
        new LabelBuilder().setLabel('Or Role Icon URL (or "reset")').setTextInputComponent(new TextInputBuilder().setCustomId('icon_url').setStyle(TextInputStyle.Short).setRequired(false).setPlaceholder('https://...'))
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'roleclearicon') {
      const roleId = parts[3];
      const role = interaction.guild.roles.cache.get(roleId);
      if (role) {
        await role.edit({ icon: null, unicodeEmoji: null }, `Cleared role icon/emoji by ${interaction.user.tag}`).catch(() => {});
      }
      await interaction.update(buildRoleStyleMenu(interaction.guild, interaction.user.id, cfg, roleId)).catch(() => {});
      return true;
    }
  }

  return true;
}

module.exports = {
  LOG_GROUPS,
  LIST_CONFIG,
  buildServerSettingsMenu,
  buildServerLogsMenu,
  buildNewLogGroupPanel,
  buildLogExemptionsPanel,
  buildPaginatedListMenu,
  buildRoleStyleMenu,
  handleBleedMenuInteraction,
};
