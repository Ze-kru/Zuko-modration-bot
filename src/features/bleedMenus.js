'use strict';

const {
  ChannelType,
  ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle,
  StringSelectMenuBuilder, RoleSelectMenuBuilder, ChannelSelectMenuBuilder,
  UserSelectMenuBuilder, FileUploadBuilder,
} = require('discord.js');
const DB = require('../../db');
const {
  getEmoji, getButtonEmoji, getEmbedColor, formatHexColor, parseHexColor,
  getPrefix, normalizePrefix, isOwner, isOwnerOrAdmin, fmtDuration, parseDuration,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2Separator, v2Section, v2Notice, v2Payload, replyV2,
} = require('../v2');
const { getSetupAdminRoleIds, STAFF_ACTION_ORDER } = require('./moderation');
const { getAntiNukeSettings } = require('./antiNuke');
const { getAntiRaidSettings } = require('./antiRaid');
const { getFilterSettings } = require('./filters');
const { getLevelSettings } = require('./leveling');
const { fetchImageDataUri, buildBotCustomizeMenu, buildNameStyleStudioMessage, getStoredBotProfile, DISCORD_FONTS, DISCORD_EFFECTS } = require('./botCustomize');

const MENU_STATE = new Map(); // `${guildId}:${userId}` -> { cat, page, logDraftGroups, logDraftChannel, selectedRoleId }

const LOG_GROUPS = Object.freeze({
  actions:  { field: 'logs_actions_channel_id',  label: 'Moderation & Security', desc: 'Warns, bans, kicks, mutes, jails, antinuke and filters' },
  messages: { field: 'logs_messages_channel_id', label: 'Messages',              desc: 'Message deletes, bulk purges and message edits' },
  roles:    { field: 'logs_roles_channel_id',    label: 'Member Roles',          desc: 'Role assignments, removals, creates, edits and deletes' },
  server:   { field: 'logs_server_channel_id',   label: 'Server & Channels',     desc: 'Channel, server, emoji and invite changes' },
  joins:    { field: 'logs_joins_channel_id',    label: 'Joins & Leaves',        desc: 'Member joins, account age and leaves' },
  voice:    { field: 'logs_voice_channel_id',    label: 'Voice Activity',        desc: 'Voice joins, leaves, moves and streaming' },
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
    const em = getButtonEmoji(cfg, 'editIcon');
    if (em) try { btn.setEmoji(em); } catch (_) { btn.setLabel('Edit'); }
    else btn.setLabel('Edit');
  }
  return btn.toJSON();
}

function makeToggleButton(cfg, customId, isOn) {
  const btn = new ButtonBuilder().setCustomId(customId).setStyle(ButtonStyle.Secondary);
  const em = getButtonEmoji(cfg, isOn ? 'toggleOn' : 'toggleOff');
  if (em) try { btn.setEmoji(em); } catch (_) { btn.setLabel(isOn ? 'On' : 'Off'); }
  else btn.setLabel(isOn ? 'On' : 'Off');
  return btn.toJSON();
}

function makeViewButton(customId, label = 'View') {
  return new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(ButtonStyle.Secondary).toJSON();
}

function makeBackButton(customId, label = 'Back') {
  return new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(ButtonStyle.Danger);
}

function makeArrowButton(cfg, customId, isNext, disabled) {
  const btn = new ButtonBuilder()
    .setCustomId(`${customId}:${isNext ? 'n' : 'p'}`)
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(disabled);
  const em = getButtonEmoji(cfg, isNext ? 'nextArrow' : 'prevArrow');
  if (em) try { btn.setEmoji(em); } catch (_) { btn.setLabel(isNext ? '>' : '<'); }
  else btn.setLabel(isNext ? '>' : '<');
  return btn;
}

function numBadge(cfg, oneBased) {
  const slot = `num${oneBased}`;
  return oneBased >= 1 && oneBased <= 5 ? (getEmoji(cfg, slot) || `\`${oneBased}\``) : `\`${oneBased}\``;
}

// ── 1. Server Settings Hub (exact docs.bleed.bot layout) ─────────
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
    { label: 'Moderation',            value: 'moderation', description: 'Mod logs, jail, mute roles, appeals and warn rules' },
    { label: 'Roles & Auto-Assign',   value: 'roles',      description: 'Staff, admin, immune, join roles and role styling' },
    { label: 'Server Logs',           value: 'logs',       description: 'Event log groups and log exemptions' },
    { label: 'Security & Filters',    value: 'security',   description: 'Antinuke, antiraid, auto-mod and fake permissions' },
    { label: 'Welcome & Leveling',    value: 'community',  description: 'Welcome script, voice leveling, templates and ignores' },
    { label: 'Bot Customization',     value: 'customize',  description: 'Prefix, color, avatar, banner, bio and name style' },
  ].map(o => ({ ...o, default: o.value === cat }));

  const catSelect = new StringSelectMenuBuilder()
    .setCustomId(`zmenu:cat:${userId}`)
    .setPlaceholder('Select configuration category...')
    .addOptions(catOptions);

  const inner = [
    v2Section([
      `${settingsIc} **Server Settings**`,
      `-# Prefix: ${px} · Color: ${hex}`,
    ], makeEditButton(cfg, `zmenu:quick:${userId}`)),
    new ActionRowBuilder().addComponents(catSelect).toJSON(),
    v2Separator(true, 1),
  ];

  const editBtn = (key) => makeEditButton(cfg, `zmenu:open:${userId}:${key}`);
  const viewBtn = (key) => makeViewButton(`zmenu:open:${userId}:${key}`);

  if (cat === 'moderation') {
    const modLog = cfg.logs_actions_channel_id;
    const muteCount = [cfg.mod_mute_role_id, cfg.mod_jail_role_id, cfg.mod_imute_role_id, cfg.mod_rmute_role_id].filter(Boolean).length;
    const appealCh = cfg.mod_appeal_channel_id;
    const warnRules = Array.isArray(cfg.mod_warn_thresholds) ? cfg.mod_warn_thresholds.length : 0;
    const actionsEnabled = STAFF_ACTION_ORDER.filter(k => cfg.mod_staff_actions?.[k]).length;

    inner.push(
      v2Section([`${modLog ? onIc : offIc} **Mod Log:** ${modLog ? `<#${modLog}>` : 'Off'}`], editBtn('log_actions')),
      v2Section([
        `${muteCount ? onIc : offIc} **Mute & Jail Roles:** ${muteCount} of 4`,
        `-# Text: ${cfg.mod_mute_role_id ? `<@&${cfg.mod_mute_role_id}>` : 'None'} · Jail: ${cfg.mod_jail_role_id ? `<@&${cfg.mod_jail_role_id}>` : 'None'}`,
      ], editBtn('jail_menu')),
      v2Section([`${appealCh ? onIc : offIc} **Appeals:** ${appealCh ? `<#${appealCh}>` : 'Off'}`], editBtn('appeals')),
      v2Section([`${actionsEnabled ? onIc : offIc} **Staff Actions:** ${actionsEnabled} of ${STAFF_ACTION_ORDER.length}`], viewBtn('staff_actions')),
      v2Section([`${warnRules ? onIc : offIc} **Warn Escalations:** ${warnRules} rule(s)`], viewBtn('warn_rules'))
    );
  } else if (cat === 'roles') {
    const staffList = [...new Set([...(cfg.staff_role_id ? [cfg.staff_role_id] : []), ...(Array.isArray(cfg.staff_role_ids) ? cfg.staff_role_ids : [])])];
    const admins = getSetupAdminRoleIds(cfg);
    const immune = Array.isArray(cfg.mod_immune_role_ids) ? cfg.mod_immune_role_ids : [];
    const joins = Array.isArray(cfg.join_role_ids) ? cfg.join_role_ids : [];
    inner.push(
      v2Section([`${staffList.length ? onIc : offIc} **Staff Roles:** ${staffList.length}`], viewBtn('list_staff')),
      v2Section([`${admins.length ? onIc : offIc} **Admin Roles:** ${admins.length}`], viewBtn('list_admins')),
      v2Section([`${immune.length ? onIc : offIc} **Immune Roles:** ${immune.length}`], viewBtn('list_immune')),
      v2Section([
        `${joins.length ? onIc : offIc} **Join Roles:** ${joins.length}`,
        `-# Apply to: ${cfg.join_roles_include_bots ? 'Humans & Bots' : 'Humans only'}`,
      ], viewBtn('list_joinroles')),
      v2Section([`**Role Icons & Emojis:** Customize role appearance`], editBtn('role_style'))
    );
  } else if (cat === 'logs') {
    const activeGroups = Object.entries(LOG_GROUPS).filter(([, m]) => Boolean(cfg[m.field]));
    const igUsers = Array.isArray(cfg.logs_ignored_user_ids) ? cfg.logs_ignored_user_ids.length : 0;
    const igRoles = Array.isArray(cfg.logs_ignored_role_ids) ? cfg.logs_ignored_role_ids.length : 0;
    inner.push(
      v2Section([
        `${activeGroups.length ? onIc : offIc} **Server Logs:** ${activeGroups.length} of ${Object.keys(LOG_GROUPS).length} groups`,
        `-# ${activeGroups.length ? activeGroups.map(([, m]) => m.label).join(' · ') : 'No log channels configured'}`,
      ], viewBtn('logs_menu')),
      v2Section([
        `${(igUsers || igRoles) ? onIc : offIc} **Log Exemptions:** ${igRoles} role(s), ${igUsers} user(s)`,
        `-# Ignored user mod actions: ${cfg.logs_ignored_users_show_mod_actions ? 'Shown by default' : 'Per-user / Off'}`,
      ], viewBtn('logs_exempt'))
    );
  } else if (cat === 'security') {
    const an = getAntiNukeSettings(cfg);
    const ar = getAntiRaidSettings(cfg);
    const fl = getFilterSettings(cfg);
    const fpCount = Object.keys(cfg.fake_permissions || {}).length + Object.keys(cfg.fake_user_permissions || {}).length;
    inner.push(
      v2Section([`${an.enabled ? onIc : offIc} **Antinuke:** ${an.threshold} in ${Math.round(an.windowMs / 1000)}s · ${an.punishment}`], editBtn('antinuke')),
      v2Section([`${ar.enabled ? onIc : offIc} **Antiraid:** ${ar.threshold} joins in ${Math.round(ar.windowMs / 1000)}s · ${ar.punishment}`], editBtn('antiraid')),
      v2Section([`${fl.enabled ? onIc : offIc} **Auto-mod Filters:** ${fl.words.length} word(s) · Scam ${fl.scamEnabled ? 'On' : 'Off'}`], editBtn('filters')),
      v2Section([`${fpCount ? onIc : offIc} **Fake Permissions:** ${fpCount} target(s)`], viewBtn('fakeperms_menu'))
    );
  } else if (cat === 'community') {
    const lv = getLevelSettings(cfg);
    const wOn = cfg.welcome_enabled !== false;
    const tplCount = Object.keys(cfg.templates || {}).length;
    const ign = DB.getIgnoredChannels(guild.id);
    const ignTotal = Object.values(ign).reduce((s, a) => s + (Array.isArray(a) ? a.length : 0), 0);
    inner.push(
      v2Section([`${wOn ? onIc : offIc} **Welcome Messages:** ${cfg.welcome_channel_id ? `<#${cfg.welcome_channel_id}>` : 'Off'}`], editBtn('welcome_menu')),
      v2Section([`${lv.enabled ? onIc : offIc} **Levels:** ${lv.msgXp} chat · ${lv.vcXp} VC XP (${lv.vcIntervalMin}m)`], editBtn('leveling_menu')),
      v2Section([`${tplCount ? onIc : offIc} **Templates:** ${tplCount} saved`], viewBtn('templates_menu')),
      v2Section([`${ignTotal ? onIc : offIc} **Channel Ignores:** ${ignTotal} channel(s)`], editBtn('ignores_menu'))
    );
  } else {
    const stored = getStoredBotProfile(cfg);
    const ns = stored.display_name_style;
    inner.push(
      v2Section([`**Prefix & Color:** ${px} · ${hex}`], editBtn('quick')),
      v2Section([`${(stored.avatar_url || stored.banner_url || stored.bio || stored.nick) ? onIc : offIc} **Bot Profile:** Avatar, Banner, Bio & Name`], editBtn('customize_menu')),
      v2Section([
        `${ns ? onIc : offIc} **Display Name Style:** ${ns ? `${DISCORD_FONTS[ns.font]?.label || ns.font} · ${DISCORD_EFFECTS[ns.effect]?.label || ns.effect}` : 'Default'}`,
      ], editBtn('namestyle_studio'))
    );
  }

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 2. Server Logs Menu (exact docs.bleed.bot layout) ───────────
function buildServerLogsMenu(guild, userId, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const settingsIc = getEmoji(cfg, 'settingsIcon');
  const onIc = getEmoji(cfg, 'toggleOn');
  const activeEntries = Object.entries(LOG_GROUPS).filter(([, m]) => Boolean(cfg[m.field]));

  const inner = [
    v2Text(`${settingsIc} **Server Logs**\n-# Logging ${activeEntries.length} group(s)`),
    v2Separator(true, 1),
  ];

  if (!activeEntries.length) {
    inner.push(v2Text('There are no log groups configured yet.'));
  } else {
    for (const [key, meta] of activeEntries) {
      const chId = cfg[meta.field];
      inner.push(v2Section([
        `${onIc} **${meta.label}**`,
        `-# Logging to <#${chId}>`,
      ], makeEditButton(cfg, `zmenu:logedit:${userId}:${key}`)));
    }
  }

  inner.push(
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`zmenu:logadd:${userId}`).setLabel('Add').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`zmenu:logrm:${userId}`).setLabel('Remove').setStyle(ButtonStyle.Secondary).setDisabled(!activeEntries.length),
      new ButtonBuilder().setCustomId(`zmenu:logex:${userId}`).setLabel('Settings').setStyle(ButtonStyle.Secondary),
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
    v2Text('**New Log Group**\n-# Provide the events and the channel to log to'),
    new ActionRowBuilder().addComponents(grpSelect).toJSON(),
    new ActionRowBuilder().addComponents(chSelect).toJSON(),
  ];

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

function buildLogExemptionsPanel(guild, userId, cfg) {
  const settingsIc = getEmoji(cfg, 'settingsIcon');
  const onIc = getEmoji(cfg, 'toggleOn');
  const offIc = getEmoji(cfg, 'toggleOff');
  const igRoles = Array.isArray(cfg.logs_ignored_role_ids) ? cfg.logs_ignored_role_ids : [];
  const igUsers = Array.isArray(cfg.logs_ignored_user_ids) ? cfg.logs_ignored_user_ids : [];
  const modMap = cfg.logs_ignored_user_mod_map || {};
  const fallbackShow = Boolean(cfg.logs_ignored_users_show_mod_actions);

  const roleMenu = new RoleSelectMenuBuilder()
    .setCustomId(`zmenu:logigroles:${userId}`)
    .setPlaceholder('Select roles to ignore...')
    .setMinValues(0)
    .setMaxValues(10);

  const userMenu = new UserSelectMenuBuilder()
    .setCustomId(`zmenu:logigusers:${userId}`)
    .setPlaceholder('Select users to ignore...')
    .setMinValues(0)
    .setMaxValues(10);

  const inner = [
    v2Text(`${settingsIc} **Log Exemptions**`),
    v2Separator(true, 1),
    v2Text(
      `**Ignored Roles (${igRoles.length}):** ${igRoles.length ? igRoles.map(id => `<@&${id}>`).join(' ') : 'None'}\n` +
      `**Ignored Users (${igUsers.length}):** ${igUsers.length ? igUsers.map(id => `<@${id}> (${(typeof modMap[id] === 'boolean' ? modMap[id] : fallbackShow) ? 'Actions: On' : 'Actions: Off'})`).join(', ') : 'None'}`
    ),
    v2Section([
      `${fallbackShow ? onIc : offIc} **Show Ignored Users' Mod Actions**`,
      '-# Log warn, ban and mute done by ignored users',
    ], makeToggleButton(cfg, `zmenu:logdefmod:${userId}`, fallbackShow)),
    new ActionRowBuilder().addComponents(roleMenu).toJSON(),
    new ActionRowBuilder().addComponents(userMenu).toJSON(),
  ];

  if (igUsers.length) {
    const userModSelect = new StringSelectMenuBuilder()
      .setCustomId(`zmenu:logumodpick:${userId}`)
      .setPlaceholder('Toggle warn/ban/mute logging for a user...')
      .addOptions(igUsers.slice(0, 25).map(uid => {
        const u = guild.members.cache.get(uid)?.user || guild.client?.users?.cache?.get(uid);
        const cur = typeof modMap[uid] === 'boolean' ? modMap[uid] : fallbackShow;
        return {
          label: `${u?.tag || uid}`,
          value: uid,
          description: `Moderator action logs: ${cur ? 'On' : 'Off'} (click to toggle)`,
        };
      }));
    inner.push(new ActionRowBuilder().addComponents(userModSelect).toJSON());
  }

  inner.push(new ActionRowBuilder().addComponents(makeBackButton(`zmenu:open:${userId}:logs_menu`, 'Back')).toJSON());

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 3. Paginated Role / User Lists (exact Bleed Staff Roles layout) ─
const LIST_CONFIG = Object.freeze({
  staff:               { title: 'Staff Roles',              max: 35, noun: 'roles',  emojiSlot: 'modShield', backCat: 'roles',     isUsers: false },
  admins:              { title: 'Admin Roles',              max: 25, noun: 'roles',  emojiSlot: 'modShield', backCat: 'roles',     isUsers: false },
  immune:              { title: 'Immune Roles',             max: 25, noun: 'roles',  emojiSlot: 'modShield', backCat: 'roles',     isUsers: false },
  joinroles:           { title: 'Join Roles',               max: 10, noun: 'roles',  emojiSlot: 'sparkle',   backCat: 'roles',     isUsers: false },
  antinuke:            { title: 'Antinuke Whitelist',       max: 25, noun: 'members',emojiSlot: 'crown',     backCat: 'antinuke',  isUsers: true  },
  antinuke_roles:      { title: 'Antinuke Whitelist Roles', max: 25, noun: 'roles',  emojiSlot: 'modShield', backCat: 'antinuke',  isUsers: false },
  antiraid:            { title: 'Antiraid Whitelist',       max: 50, noun: 'users',  emojiSlot: 'antiraidIcon', backCat: 'antiraid', isUsers: true },
  level_ignored_users: { title: 'No XP Users',              max: 50, noun: 'users',  emojiSlot: 'modInfo',   backCat: 'leveling',  isUsers: true  },
});

function getListItems(cfg, kind) {
  if (kind === 'staff') {
    const out = new Set();
    if (cfg.staff_role_id) out.add(cfg.staff_role_id);
    if (Array.isArray(cfg.staff_role_ids)) for (const id of cfg.staff_role_ids) if (id) out.add(id);
    return [...out];
  }
  if (kind === 'admins') return getSetupAdminRoleIds(cfg);
  if (kind === 'immune') return Array.isArray(cfg.mod_immune_role_ids) ? cfg.mod_immune_role_ids : [];
  if (kind === 'joinroles') return Array.isArray(cfg.join_role_ids) ? cfg.join_role_ids : [];
  if (kind === 'antinuke') return Array.isArray(cfg.antinuke_whitelist_ids) ? cfg.antinuke_whitelist_ids : [];
  if (kind === 'antinuke_roles') return Array.isArray(cfg.antinuke_whitelist_roles) ? cfg.antinuke_whitelist_roles : [];
  if (kind === 'antiraid') return Array.isArray(cfg.antiraid_whitelist_ids) ? cfg.antiraid_whitelist_ids : [];
  if (kind === 'level_ignored_users') return Array.isArray(cfg.level_ignored_users) ? cfg.level_ignored_users : [];
  return [];
}

function saveListItems(gid, kind, nextArr) {
  if (kind === 'staff') {
    DB.setConfigField(gid, 'staff_role_ids', nextArr.length ? nextArr : undefined);
    DB.setConfigField(gid, 'staff_role_id', nextArr[0] || undefined);
    return;
  }
  const fieldMap = {
    admins: 'setup_admin_role_ids',
    immune: 'mod_immune_role_ids',
    joinroles: 'join_role_ids',
    antinuke: 'antinuke_whitelist_ids',
    antinuke_roles: 'antinuke_whitelist_roles',
    antiraid: 'antiraid_whitelist_ids',
    level_ignored_users: 'level_ignored_users',
  };
  if (fieldMap[kind]) DB.setConfigField(gid, fieldMap[kind], nextArr);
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
    : `There are no ${meta.noun} configured yet.`;

  const btns = [
    makeArrowButton(cfg, `zmenu:pg:${userId}:${kind}:${Math.max(0, safePage - 1)}`, false, safePage === 0),
    new ButtonBuilder().setCustomId(`zmenu:listadd:${userId}:${kind}`).setLabel('Add').setStyle(ButtonStyle.Secondary),
    makeBackButton(`zmenu:back:${userId}:${meta.backCat}`),
    new ButtonBuilder().setCustomId(`zmenu:listrm:${userId}:${kind}`).setLabel('Remove').setStyle(ButtonStyle.Secondary).setDisabled(!items.length),
    makeArrowButton(cfg, `zmenu:pg:${userId}:${kind}:${Math.min(totalPages - 1, safePage + 1)}`, true, safePage >= totalPages - 1),
  ];

  const inner = [
    v2Text(`${getEmoji(cfg, meta.emojiSlot)} **${meta.title}**\n-# ${items.length}/${meta.max} ${meta.noun}${totalPages > 1 ? ` · Page ${safePage + 1}/${totalPages}` : ''}`),
    v2Separator(true, 1),
    v2Text(listText),
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(...btns).toJSON(),
  ];

  if (kind === 'joinroles') {
    const botsOn = Boolean(cfg.join_roles_include_bots);
    inner.push(
      v2Separator(false, 1),
      v2Section([
        `${getEmoji(cfg, botsOn ? 'toggleOn' : 'toggleOff')} **Include Bots:** ${botsOn ? 'On' : 'Off'}`,
      ], makeToggleButton(cfg, `zmenu:toggle:${userId}:join_roles_include_bots`, botsOn))
    );
  }

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 4. Jail & Warn Rules (compact Bleed cards — pickers inside Modals) ─
function buildJailConfigMenu(guild, userId, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const cuffs = getEmoji(cfg, 'modCuffs');
  const onIc = getEmoji(cfg, 'toggleOn');
  const offIc = getEmoji(cfg, 'toggleOff');
  const jailCh = cfg.mod_jail_channel_id;
  const jailRole = cfg.mod_jail_role_id;
  const muteRole = cfg.mod_mute_role_id;
  const imuteRole = cfg.mod_imute_role_id;
  const rmuteRole = cfg.mod_rmute_role_id;
  const appealCh = cfg.mod_appeal_channel_id;
  const appDef = cfg.mod_appeal_defaults || {};
  const muteCount = [muteRole, imuteRole, rmuteRole].filter(Boolean).length;
  const jailedCount = Object.keys(DB.read?.().jailed_members?.[guild.id] || {}).length;

  const inner = [
    v2Text(`${cuffs} **Jail, Mutes & Appeals**\n-# Jailed: ${jailedCount} member(s)`),
    v2Separator(true, 1),
    v2Section([`${jailCh ? onIc : offIc} **Channel:** ${jailCh ? `<#${jailCh}>` : 'Not set'}`], makeEditButton(cfg, `zmenu:mopen:${userId}:jail_ch`)),
    v2Section([`${jailRole ? onIc : offIc} **Role:** ${jailRole ? `<@&${jailRole}>` : 'Not set'}`], makeEditButton(cfg, `zmenu:mopen:${userId}:jail_role`)),
    v2Section([
      `${muteCount ? onIc : offIc} **Mute Roles:** ${muteCount} of 3`,
      `-# Text: ${muteRole ? `<@&${muteRole}>` : 'None'} · Image: ${imuteRole ? `<@&${imuteRole}>` : 'None'} · Reaction: ${rmuteRole ? `<@&${rmuteRole}>` : 'None'}`,
    ], makeEditButton(cfg, `zmenu:open:${userId}:punishment_roles`)),
    v2Separator(true, 1),
    v2Section([
      `${appealCh ? onIc : offIc} **Appeal Channel:** ${appealCh ? `<#${appealCh}>` : 'Off'}`,
      `-# Defaults: Warn ${appDef.warn ? 'On' : 'Off'} · Mute ${appDef.mute ? 'On' : 'Off'} · Kick ${appDef.kick ? 'On' : 'Off'} · Ban ${appDef.ban ? 'On' : 'Off'}`,
    ], makeEditButton(cfg, `zmenu:mopen:${userId}:appeals`)),
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(makeBackButton(`zmenu:back:${userId}:moderation`)).toJSON(),
  ];

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

function buildWarnRulesMenu(guild, userId, cfg = null, page = 0) {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const rules = (Array.isArray(cfg.mod_warn_thresholds) ? [...cfg.mod_warn_thresholds] : [])
    .sort((a, b) => a.count - b.count);
  const perPage = 5;
  const totalPages = Math.max(1, Math.ceil(rules.length / perPage));
  const safePage = Math.max(0, Math.min(totalPages - 1, page));
  const slice = rules.slice(safePage * perPage, safePage * perPage + perPage);

  const body = slice.length
    ? slice.map((r, i) => `${numBadge(cfg, i + 1)} **${r.count} warn(s)** → ${r.action}${r.duration_ms ? ` (${fmtDuration(r.duration_ms)})` : ''}`).join('\n')
    : 'There are no warn escalation rules configured yet.';

  const inner = [
    v2Text(`${getEmoji(cfg, 'modWarn')} **Warn Escalation Rules**\n-# ${rules.length}/25 rules${totalPages > 1 ? ` · Page ${safePage + 1}/${totalPages}` : ''}`),
    v2Separator(true, 1),
    v2Text(body),
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(
      makeArrowButton(cfg, `zmenu:warnpg:${userId}:${Math.max(0, safePage - 1)}`, false, safePage === 0),
      new ButtonBuilder().setCustomId(`zmenu:warnadd:${userId}`).setLabel('Add').setStyle(ButtonStyle.Secondary),
      makeBackButton(`zmenu:back:${userId}:moderation`),
      new ButtonBuilder().setCustomId(`zmenu:warnrm:${userId}`).setLabel('Remove').setStyle(ButtonStyle.Secondary).setDisabled(!rules.length),
      makeArrowButton(cfg, `zmenu:warnpg:${userId}:${Math.min(totalPages - 1, safePage + 1)}`, true, safePage >= totalPages - 1),
    ).toJSON(),
  ];

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 5. Role Icon, Emoji & Color Studio (`/role`) ─────────────────
function buildRoleStyleMenu(guild, userId, cfg, roleId = null) {
  const sp = getEmoji(cfg, 'sparkle');
  const picked = roleId ? guild.roles.cache.get(roleId) : null;
  const roleSelect = new RoleSelectMenuBuilder()
    .setCustomId(`zmenu:rolesel:${userId}`)
    .setPlaceholder(picked ? `@${picked.name}` : 'Select a role to customize...')
    .setMinValues(1)
    .setMaxValues(1);

  const inner = [
    v2Text(`${sp} **Role Icon, Emoji & Color Studio**`),
    v2Text(picked
      ? `**Role:** <@&${picked.id}> (${picked.hexColor || '#000000'})\n-# Emoji: ${picked.unicodeEmoji || 'None'} · Icon: ${picked.iconURL?.() ? `[Custom](${picked.iconURL()})` : 'None'}`
      : '-# Pick a role to edit its icon, emoji, or color (Level 2+ boost required for icons)'),
    new ActionRowBuilder().addComponents(roleSelect).toJSON(),
  ];

  if (picked) {
    inner.push(
      v2Separator(true, 1),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`zmenu:rolemodal:${userId}:${picked.id}`).setLabel('Edit Icon / Emoji / Color').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`zmenu:roleclearicon:${userId}:${picked.id}`).setLabel('Clear Icon & Emoji').setStyle(ButtonStyle.Secondary),
        makeBackButton(`zmenu:back:${userId}:roles`),
      ).toJSON()
    );
  }

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 6. Router (`zmenu:`) ─────────────────────────────────────────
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
      await interaction.update(buildServerSettingsMenu(interaction.guild, uid, DB.getConfig(gid))).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   updated server prefix & theme color.`), { ephemeral: true });
      });
      return true;
    }

    if (action === 'mlistadd') {
      const kind = parts[3];
      const meta = LIST_CONFIG[kind];
      const selected = meta.isUsers
        ? (interaction.fields.getSelectedUsers('targets', false)?.map(u => u.id) || [])
        : (interaction.fields.getSelectedRoles('targets', false)?.map(r => r.id) || []);
      const cur = new Set(getListItems(cfg, kind));
      for (const id of selected) if (id !== gid) cur.add(id);
      const nextArr = [...cur].slice(0, meta.max);
      saveListItems(gid, kind, nextArr);
      await interaction.update(buildPaginatedListMenu(interaction.guild, uid, DB.getConfig(gid), kind, 0)).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   updated ${meta.title} (${nextArr.length}).`), { ephemeral: true });
      });
      return true;
    }

    if (action === 'mlistrm') {
      const kind = parts[3];
      const meta = LIST_CONFIG[kind];
      const toRemove = new Set(interaction.fields.getStringSelectValues('remove_ids') || []);
      const nextArr = getListItems(cfg, kind).filter(id => !toRemove.has(id));
      saveListItems(gid, kind, nextArr);
      await interaction.update(buildPaginatedListMenu(interaction.guild, uid, DB.getConfig(gid), kind, 0)).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   removed ${toRemove.size} ${meta.noun}.`), { ephemeral: true });
      });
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
      await interaction.update(buildJailConfigMenu(interaction.guild, uid, DB.getConfig(gid))).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   updated punishment roles & jail channel.`), { ephemeral: true });
      });
      return true;
    }

    if (action === 'mjailch') {
      const ch = interaction.fields.getSelectedChannels('channel', false)?.first()?.id;
      DB.setConfigField(gid, 'mod_jail_channel_id', ch || undefined);
      await interaction.update(buildJailConfigMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }

    if (action === 'mjailrole') {
      const rid = interaction.fields.getSelectedRoles('role', false)?.first()?.id;
      DB.setConfigField(gid, 'mod_jail_role_id', rid && rid !== gid ? rid : undefined);
      await interaction.update(buildJailConfigMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }

    if (action === 'mappeals') {
      const ch = interaction.fields.getSelectedChannels('channel', false)?.first()?.id;
      const selected = new Set(interaction.fields.getStringSelectValues('defaults') || []);
      DB.setConfigField(gid, 'mod_appeal_channel_id', ch || undefined);
      DB.setConfigField(gid, 'mod_appeal_defaults', {
        warn: selected.has('warn'),
        mute: selected.has('mute'),
        kick: selected.has('kick'),
        ban:  selected.has('ban'),
      });
      await interaction.update(buildJailConfigMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }

    if (action === 'mwarnrule') {
      const count = Math.max(1, Math.min(25, parseInt(interaction.fields.getTextInputValue('warns'), 10) || 3));
      const pun = interaction.fields.getStringSelectValues('punishment')?.[0] || 'mute';
      const durStr = (interaction.fields.getTextInputValue('duration') || '').trim();
      const durMs = durStr ? parseDuration(durStr) : (pun === 'mute' ? 3600_000 : null);
      const cur = Array.isArray(cfg.mod_warn_thresholds) ? [...cfg.mod_warn_thresholds] : [];
      const next = [...cur.filter(r => r.count !== count), { count, action: pun, ...(durMs ? { duration_ms: durMs } : {}) }];
      DB.setConfigField(gid, 'mod_warn_thresholds', next);
      await interaction.update(buildWarnRulesMenu(interaction.guild, uid, DB.getConfig(gid), 0)).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   saved warn rule (${count} warns → ${pun}).`), { ephemeral: true });
      });
      return true;
    }

    if (action === 'mwarnrm') {
      const counts = new Set((interaction.fields.getStringSelectValues('counts') || []).map(Number));
      const next = (Array.isArray(cfg.mod_warn_thresholds) ? cfg.mod_warn_thresholds : []).filter(r => !counts.has(r.count));
      DB.setConfigField(gid, 'mod_warn_thresholds', next);
      await interaction.update(buildWarnRulesMenu(interaction.guild, uid, DB.getConfig(gid), 0)).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   removed warn rule(s).`), { ephemeral: true });
      });
      return true;
    }

    if (action === 'mlogmod') {
      const ch = interaction.fields.getSelectedChannels('channel', false)?.first()?.id;
      DB.setConfigField(gid, 'logs_actions_channel_id', ch || undefined);
      await interaction.update(buildServerSettingsMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }

    if (action === 'mlogedit') {
      const groupKey = parts[3];
      const ch = interaction.fields.getSelectedChannels('channel', false)?.first()?.id;
      if (LOG_GROUPS[groupKey]) DB.setConfigField(gid, LOG_GROUPS[groupKey].field, ch || undefined);
      await interaction.update(buildServerLogsMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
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
        if (['reset', 'clear'].includes(emojiRaw.toLowerCase())) editBody.unicodeEmoji = null;
        else {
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
        if (['reset', 'clear'].includes(iconUrlRaw.toLowerCase())) editBody.icon = null;
        else {
          const img = await fetchImageDataUri(uploaded || iconUrlRaw);
          if (!img.ok) { await replyV2(interaction, v2Notice(`${cross}   ${img.error}`), { ephemeral: true }); return true; }
          editBody.icon = img.dataUri;
        }
      }
      if (!Object.keys(editBody).length) {
        await replyV2(interaction, v2Notice(`${cross}   no changes entered.`), { ephemeral: true });
        return true;
      }
      try {
        await role.edit({ ...editBody, reason: `Role styled by ${interaction.user.tag}` });
        await replyV2(interaction, v2Notice(`${check}   updated <@&${role.id}>!`), { ephemeral: true, allowedMentions: { parse: [] } });
      } catch (err) {
        await replyV2(interaction, v2Notice(`${cross}   failed updating role (requires Manage Roles & Server Boost Level 2 for custom icons): ${err.message}`), { ephemeral: true });
      }
      return true;
    }

    return true;
  }

  if (uid && uid !== interaction.user.id) {
    await replyV2(interaction, v2Notice(`${cross}   open this menu yourself to make changes.`), { ephemeral: true });
    return true;
  }

  const state = getMenuState(gid, interaction.user.id);

  if (interaction.isStringSelectMenu()) {
    if (action === 'cat') {
      const cat = interaction.values?.[0] || 'moderation';
      await interaction.update(buildServerSettingsMenu(interaction.guild, interaction.user.id, cfg, cat)).catch(() => {});
      return true;
    }
    if (action === 'lognewgrp') {
      state.logDraftGroups = interaction.values || [];
      if (state.logDraftGroups.length && state.logDraftChannel) {
        for (const k of state.logDraftGroups) if (LOG_GROUPS[k]) DB.setConfigField(gid, LOG_GROUPS[k].field, state.logDraftChannel);
        const cnt = state.logDraftGroups.length;
        const ch = state.logDraftChannel;
        state.logDraftGroups = [];
        state.logDraftChannel = null;
        await interaction.update(v2Payload(v2Notice(`${check}   configured ${cnt} log group(s) → <#${ch}>.`), { guildId: gid })).catch(() => {});
        return true;
      }
      await interaction.update(buildNewLogGroupPanel(interaction.guild, interaction.user.id, cfg, state)).catch(() => {});
      return true;
    }
    if (action === 'logrmpick') {
      for (const k of (interaction.values || [])) if (LOG_GROUPS[k]) DB.setConfigField(gid, LOG_GROUPS[k].field, undefined);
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
        for (const k of state.logDraftGroups) if (LOG_GROUPS[k]) DB.setConfigField(gid, LOG_GROUPS[k].field, state.logDraftChannel);
        const cnt = state.logDraftGroups.length;
        const ch = state.logDraftChannel;
        state.logDraftGroups = [];
        state.logDraftChannel = null;
        await interaction.update(v2Payload(v2Notice(`${check}   configured ${cnt} log group(s) → <#${ch}>.`), { guildId: gid })).catch(() => {});
        return true;
      }
      await interaction.update(buildNewLogGroupPanel(interaction.guild, interaction.user.id, cfg, state)).catch(() => {});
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

  if (interaction.isButton()) {
    if (action === 'back') {
      const dest = parts[3] || state.cat || 'moderation';
      const sub = require('./bleedSubMenus');
      if (dest === 'antinuke') { await interaction.update(sub.buildAntinukeMenu(interaction.guild, interaction.user.id, cfg)).catch(() => {}); return true; }
      if (dest === 'antiraid') { await interaction.update(sub.buildAntiraidMenu(interaction.guild, interaction.user.id, cfg)).catch(() => {}); return true; }
      if (dest === 'leveling') { await interaction.update(sub.buildLevelsMenu(interaction.guild, interaction.user.id, cfg)).catch(() => {}); return true; }
      await interaction.update(buildServerSettingsMenu(interaction.guild, interaction.user.id, cfg, dest)).catch(() => {});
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
      const modal = new ModalBuilder().setCustomId(`zmenu:mlistadd:${interaction.user.id}:${kind}`).setTitle(`Add to ${meta.title}`);
      const picker = meta.isUsers
        ? new UserSelectMenuBuilder().setCustomId('targets').setRequired(true).setMinValues(1).setMaxValues(10)
        : new RoleSelectMenuBuilder().setCustomId('targets').setRequired(true).setMinValues(1).setMaxValues(10);
      modal.addLabelComponents(
        new LabelBuilder().setLabel(meta.isUsers ? 'Users / Bots' : 'Roles')[meta.isUsers ? 'setUserSelectMenuComponent' : 'setRoleSelectMenuComponent'](picker)
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'listrm') {
      const kind = parts[3];
      const meta = LIST_CONFIG[kind];
      const items = getListItems(cfg, kind);
      const modal = new ModalBuilder().setCustomId(`zmenu:mlistrm:${interaction.user.id}:${kind}`).setTitle(`Remove from ${meta.title}`);
      const sel = new StringSelectMenuBuilder()
        .setCustomId('remove_ids').setRequired(true).setMinValues(1).setMaxValues(Math.min(25, items.length))
        .addOptions(items.slice(0, 25).map(id => {
          const obj = meta.isUsers ? (interaction.guild.members.cache.get(id)?.user || interaction.client.users.cache.get(id)) : interaction.guild.roles.cache.get(id);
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
      const modal = new ModalBuilder().setCustomId(`zmenu:mlogedit:${interaction.user.id}:${groupKey}`).setTitle(`${meta?.label || groupKey} Log`);
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Log Channel (empty = disable)').setChannelSelectMenuComponent(
          new ChannelSelectMenuBuilder().setCustomId('channel').setRequired(false).setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        )
      );
      await interaction.showModal(modal);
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
      if (field === 'join_roles_include_bots') {
        DB.setConfigField(gid, 'join_roles_include_bots', !Boolean(cfg.join_roles_include_bots));
        await interaction.update(buildPaginatedListMenu(interaction.guild, interaction.user.id, DB.getConfig(gid), 'joinroles', 0)).catch(() => {});
        return true;
      }
      return true;
    }
    if (action === 'mopen') {
      const which = parts[3];
      if (which === 'jail_ch') {
        const modal = new ModalBuilder().setCustomId(`zmenu:mjailch:${interaction.user.id}`).setTitle('Jail Channel');
        modal.addLabelComponents(new LabelBuilder().setLabel('Channel (empty = clear)').setChannelSelectMenuComponent(
          new ChannelSelectMenuBuilder().setCustomId('channel').setRequired(false).setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        ));
        await interaction.showModal(modal);
        return true;
      }
      if (which === 'jail_role') {
        const modal = new ModalBuilder().setCustomId(`zmenu:mjailrole:${interaction.user.id}`).setTitle('Jail Role');
        modal.addLabelComponents(new LabelBuilder().setLabel('Role (empty = clear)').setRoleSelectMenuComponent(
          new RoleSelectMenuBuilder().setCustomId('role').setRequired(false)
        ));
        await interaction.showModal(modal);
        return true;
      }
      if (which === 'appeals') {
        const appDef = cfg.mod_appeal_defaults || {};
        const modal = new ModalBuilder().setCustomId(`zmenu:mappeals:${interaction.user.id}`).setTitle('Appeals Settings');
        modal.addLabelComponents(
          new LabelBuilder().setLabel('Appeal Review Channel').setChannelSelectMenuComponent(
            new ChannelSelectMenuBuilder().setCustomId('channel').setRequired(false).setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          ),
          new LabelBuilder().setLabel('Default Appealable Actions').setStringSelectMenuComponent(
            new StringSelectMenuBuilder().setCustomId('defaults').setMinValues(0).setMaxValues(4).addOptions(
              { label: 'Warn', value: 'warn', default: Boolean(appDef.warn) },
              { label: 'Mute', value: 'mute', default: Boolean(appDef.mute) },
              { label: 'Kick', value: 'kick', default: Boolean(appDef.kick) },
              { label: 'Ban',  value: 'ban',  default: Boolean(appDef.ban) },
            )
          )
        );
        await interaction.showModal(modal);
        return true;
      }
    }
    if (action === 'warnpg') {
      await interaction.update(buildWarnRulesMenu(interaction.guild, interaction.user.id, cfg, parseInt(parts[3] || '0', 10) || 0)).catch(() => {});
      return true;
    }
    if (action === 'warnadd') {
      const modal = new ModalBuilder().setCustomId(`zmenu:mwarnrule:${interaction.user.id}`).setTitle('Add / Update Warn Rule');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Active Warnings Count (1-25)').setTextInputComponent(new TextInputBuilder().setCustomId('warns').setStyle(TextInputStyle.Short).setValue('3')),
        new LabelBuilder().setLabel('Automatic Punishment').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('punishment').addOptions(
          { label: 'Mute', value: 'mute', default: true },
          { label: 'Jail', value: 'jail' },
          { label: 'Kick', value: 'kick' },
          { label: 'Ban',  value: 'ban' },
        )),
        new LabelBuilder().setLabel('Duration (optional, e.g. 1h, 1d)').setTextInputComponent(new TextInputBuilder().setCustomId('duration').setStyle(TextInputStyle.Short).setRequired(false).setValue('1h'))
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'warnrm') {
      const rules = (Array.isArray(cfg.mod_warn_thresholds) ? [...cfg.mod_warn_thresholds] : []).sort((a, b) => a.count - b.count);
      const modal = new ModalBuilder().setCustomId(`zmenu:mwarnrm:${interaction.user.id}`).setTitle('Remove Warn Rule');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Select Rule(s) to Remove').setStringSelectMenuComponent(
          new StringSelectMenuBuilder().setCustomId('counts').setMinValues(1).setMaxValues(Math.min(25, rules.length)).addOptions(
            rules.slice(0, 25).map(r => ({ label: `${r.count} warn(s) → ${r.action}`, value: String(r.count) }))
          )
        )
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'open') {
      const key = parts[3];
      const sub = require('./bleedSubMenus');
      if (key === 'logs_menu') { await interaction.update(buildServerLogsMenu(interaction.guild, interaction.user.id, cfg)).catch(() => {}); return true; }
      if (key === 'logs_exempt') { await interaction.update(buildLogExemptionsPanel(interaction.guild, interaction.user.id, cfg)).catch(() => {}); return true; }
      if (key === 'log_actions') {
        const modal = new ModalBuilder().setCustomId(`zmenu:mlogmod:${interaction.user.id}`).setTitle('Mod Actions Log Channel');
        modal.addLabelComponents(new LabelBuilder().setLabel('Mod Log Channel (empty = disable)').setChannelSelectMenuComponent(
          new ChannelSelectMenuBuilder().setCustomId('channel').setRequired(false).setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        ));
        await interaction.showModal(modal);
        return true;
      }
      if (key === 'jail_menu' || key === 'appeals') { await interaction.update(buildJailConfigMenu(interaction.guild, interaction.user.id, cfg)).catch(() => {}); return true; }
      if (key === 'warn_rules') { await interaction.update(buildWarnRulesMenu(interaction.guild, interaction.user.id, cfg, 0)).catch(() => {}); return true; }
      if (key === 'list_staff') { await interaction.update(buildPaginatedListMenu(interaction.guild, interaction.user.id, cfg, 'staff', 0)).catch(() => {}); return true; }
      if (key === 'list_admins') { await interaction.update(buildPaginatedListMenu(interaction.guild, interaction.user.id, cfg, 'admins', 0)).catch(() => {}); return true; }
      if (key === 'list_immune') { await interaction.update(buildPaginatedListMenu(interaction.guild, interaction.user.id, cfg, 'immune', 0)).catch(() => {}); return true; }
      if (key === 'list_joinroles') { await interaction.update(buildPaginatedListMenu(interaction.guild, interaction.user.id, cfg, 'joinroles', 0)).catch(() => {}); return true; }
      if (key === 'list_antinuke') { await interaction.update(buildPaginatedListMenu(interaction.guild, interaction.user.id, cfg, 'antinuke', 0)).catch(() => {}); return true; }
      if (key === 'antinuke') { await interaction.update(sub.buildAntinukeMenu(interaction.guild, interaction.user.id, cfg)).catch(() => {}); return true; }
      if (key === 'antiraid') { await interaction.update(sub.buildAntiraidMenu(interaction.guild, interaction.user.id, cfg)).catch(() => {}); return true; }
      if (key === 'filters') { await interaction.update(sub.buildFilterMenu(interaction.guild, interaction.user.id, cfg)).catch(() => {}); return true; }
      if (key === 'welcome_menu') { await interaction.update(sub.buildWelcomeMenu(interaction.guild, interaction.user.id, cfg)).catch(() => {}); return true; }
      if (key === 'leveling_menu') { await interaction.update(sub.buildLevelsMenu(interaction.guild, interaction.user.id, cfg)).catch(() => {}); return true; }
      if (key === 'fakeperms_menu') { await interaction.update(sub.buildFakePermsMenu(interaction.guild, interaction.user.id, cfg)).catch(() => {}); return true; }
      if (key === 'access_menu') { await interaction.update(sub.buildCommandAccessMenu(interaction.guild, interaction.user.id, cfg)).catch(() => {}); return true; }
      if (key === 'templates_menu') { await interaction.update(sub.buildTemplatesMenu(interaction.guild, interaction.user.id, cfg)).catch(() => {}); return true; }
      if (key === 'ignores_menu') { await interaction.update(sub.buildIgnoresMenu(interaction.guild, interaction.user.id, cfg)).catch(() => {}); return true; }
      if (key === 'customize_menu') { await interaction.update(buildBotCustomizeMenu(interaction.guild, interaction.user.id, cfg)).catch(() => {}); return true; }
      if (key === 'namestyle_studio') { await interaction.reply({ ...buildNameStyleStudioMessage(interaction.guild, interaction.user.id, cfg), ephemeral: true }).catch(() => {}); return true; }
      if (key === 'role_style') { await interaction.update(buildRoleStyleMenu(interaction.guild, interaction.user.id, cfg, state.selectedRoleId)).catch(() => {}); return true; }
      if (key === 'staff_actions') {
        const { buildStaffActionsPanel } = require('./moderation');
        await interaction.reply({ ...v2Payload(buildStaffActionsPanel(interaction.guild, cfg, interaction.user.id), { guildId: gid }), ephemeral: true, allowedMentions: { parse: [] } }).catch(() => {});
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
      if (role) await role.edit({ icon: null, unicodeEmoji: null }, `Cleared by ${interaction.user.tag}`).catch(() => {});
      await interaction.update(buildRoleStyleMenu(interaction.guild, interaction.user.id, cfg, roleId)).catch(() => {});
      return true;
    }
  }

  return true;
}

module.exports = {
  LOG_GROUPS,
  LIST_CONFIG,
  makeEditButton,
  makeToggleButton,
  makeViewButton,
  makeBackButton,
  makeArrowButton,
  numBadge,
  getMenuState,
  buildServerSettingsMenu,
  buildServerLogsMenu,
  buildNewLogGroupPanel,
  buildLogExemptionsPanel,
  buildPaginatedListMenu,
  buildJailConfigMenu,
  buildWarnRulesMenu,
  buildRoleStyleMenu,
  handleBleedMenuInteraction,
};
