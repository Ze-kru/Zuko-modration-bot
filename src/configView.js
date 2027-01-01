'use strict';

const { ComponentType } = require('discord.js');
const DB = require('../db');
const { BOT_NAME, IGNORE_CATEGORIES } = require('./constants');
const { fmt, getEmoji, getEmbedColor, formatHexColor, parseEmojiObject, getPrefix } = require('./utils');
const {
  STAFF_ACTION_ORDER, STAFF_ACTION_META, getSetupAdminRoleIds, getStaffModActions,
} = require('./features/moderation');
const { getLevelSettings, getLevelRoleMap } = require('./features/leveling');
const { getGuildTemplates } = require('./features/templates');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2Separator, v2Payload, replyV2,
} = require('./v2');

function chLabel(id)   { return id ? `<#${id}>` : '*not set*'; }
function roleLabel(id) { return id ? `<@&${id}>` : '*not set*'; }

const VIEW_CATEGORIES = [
  { id: 'moderation', label: 'moderation', emojiKey: 'modHammer', summary: 'mod/admin/immune/mute roles, appeals & staff actions' },
  { id: 'logs',       label: 'audit logs', emojiKey: 'modInfo',   summary: 'actions, messages, roles, server, join & voice logs' },
  { id: 'leveling',   label: 'leveling',   emojiKey: 'crown',     summary: 'chat & 5-min voice leveling, cooldown & role rewards' },
  { id: 'theme',      label: 'theme',      emojiKey: 'sparkle',   summary: 'general embed color & developer portal emojis' },
  { id: 'tools',      label: 'tools',      emojiKey: 'scroll',    summary: 'templates, channel ignores & role access overrides' },
];

function resolveViewTab(input) {
  const key = String(input || '').trim().toLowerCase();
  return VIEW_CATEGORIES.some(c => c.id === key) ? key : 'moderation';
}

function buildConfigSectionBody(guildId, tab, cfg) {
  const sp = getEmoji(cfg, 'sparkle');
  const st = getEmoji(cfg, 'starOut');
  const onIcon = getEmoji(cfg, 'check');
  const offIcon = getEmoji(cfg, 'cross');

  if (tab === 'moderation') {
    const admins = getSetupAdminRoleIds(cfg);
    const immune = Array.isArray(cfg?.mod_immune_role_ids) ? cfg.mod_immune_role_ids : [];
    const staffActions = getStaffModActions(cfg);
    const enabledStaff = STAFF_ACTION_ORDER.filter(k => staffActions[k]).map(k => STAFF_ACTION_META[k].label);
    const appDef = cfg?.mod_appeal_defaults || {};
    const hardbans = Array.isArray(cfg?.mod_hardban_ids) ? cfg.mod_hardban_ids.length : 0;
    const warnRules = Array.isArray(cfg?.mod_warn_thresholds) ? cfg.mod_warn_thresholds.length : 0;
    const anEnabled = cfg?.antinuke_enabled !== false;
    const anThresh = Number(cfg?.antinuke_threshold) || 3;
    const anWin = Math.round((Number(cfg?.antinuke_window_ms) || 15_000) / 1000);
    const anMode = cfg?.antinuke_punishment || 'strip';
    const arEnabled = cfg?.antiraid_enabled === true;
    const arThresh = Number(cfg?.antiraid_threshold) || 15;
    const arWin = Math.round((Number(cfg?.antiraid_window_ms) || 10_000) / 1000);
    const filterWords = Array.isArray(cfg?.filter_words) ? cfg.filter_words.length : 0;
    const scamOn = cfg?.filter_scam_enabled !== false;
    const fpRoles = Object.keys(cfg?.fake_permissions || {}).length;
    return {
      subtitle: 'moderation, anti-nuke, anti-raid, filter & fakeperms',
      body:
        `${sp}   **staff role**  ·  ${roleLabel(cfg?.staff_role_id)}   |   **mod role**  ·  ${roleLabel(cfg?.mod_role_id)}\n` +
        `${sp}   **admin roles**  ·  ${admins.length ? admins.map(id => `<@&${id}>`).join(' ') : '*administrators only*'}\n` +
        `${sp}   **mute role**  ·  ${roleLabel(cfg?.mod_mute_role_id)}   |   **jail role**  ·  ${roleLabel(cfg?.mod_jail_role_id)}\n` +
        `${sp}   **jail channel**  ·  ${chLabel(cfg?.mod_jail_channel_id)}   |   **hardbans**  ·  \`${hardbans}\`   |   **warn rules**  ·  \`${warnRules}\`\n` +
        `${sp}   **anti-nuke**  ·  ${anEnabled ? onIcon : offIcon} \`${anThresh}/${anWin}s → ${anMode}\`   |   **anti-raid**  ·  ${arEnabled ? onIcon : offIcon} \`${arThresh}/${arWin}s\`\n` +
        `${sp}   **scam filter**  ·  ${scamOn ? onIcon : offIcon}   |   **blocked words**  ·  \`${filterWords}\`   |   **fakeperm roles**  ·  \`${fpRoles}\`\n` +
        `${sp}   **immune roles (${immune.length})**  ·  ${immune.length ? immune.map(id => `<@&${id}>`).join(' ') : '*none*'}\n\n` +
        `${st}   **appeal channel**  ·  ${chLabel(cfg?.mod_appeal_channel_id)}\n` +
        `${st}   **default appealable**  ·  warn ${appDef.warn ? onIcon : offIcon}  ·  mute ${appDef.mute ? onIcon : offIcon}  ·  kick ${appDef.kick ? onIcon : offIcon}  ·  ban ${appDef.ban ? onIcon : offIcon}\n` +
        `${st}   **staff actions**  ·  ${enabledStaff.length ? enabledStaff.join(', ') : '*none*'}`,
    };
  }

  if (tab === 'logs') {
    const igRoles = Array.isArray(cfg?.logs_ignored_role_ids) ? cfg.logs_ignored_role_ids : [];
    const igUsers = Array.isArray(cfg?.logs_ignored_user_ids) ? cfg.logs_ignored_user_ids : [];
    return {
      subtitle: 'audit & event log channels',
      body:
        `${sp}   **actions log**  ·  ${chLabel(cfg?.logs_actions_channel_id)}\n` +
        `${sp}   **messages log**  ·  ${chLabel(cfg?.logs_messages_channel_id)}\n` +
        `${sp}   **roles log**  ·  ${chLabel(cfg?.logs_roles_channel_id)}\n` +
        `${sp}   **server log**  ·  ${chLabel(cfg?.logs_server_channel_id)}\n` +
        `${sp}   **joins log**  ·  ${chLabel(cfg?.logs_joins_channel_id)}\n` +
        `${sp}   **voice log**  ·  ${chLabel(cfg?.logs_voice_channel_id)}\n\n` +
        `${st}   **ignored roles**  ·  ${igRoles.length ? igRoles.map(id => `<@&${id}>`).join(' ') : '*none*'}\n` +
        `${st}   **ignored users**  ·  ${igUsers.length ? igUsers.map(id => `<@${id}>`).join(' ') : '*none*'}`,
    };
  }

  if (tab === 'leveling') {
    const s = getLevelSettings(cfg);
    const roleMap = getLevelRoleMap(cfg);
    const rolesTxt = Object.keys(roleMap).length
      ? Object.entries(roleMap).sort((a, b) => Number(a[0]) - Number(b[0])).map(([l, r]) => `lv.${l} → <@&${r}>`).join('  ·  ')
      : '*none*';
    const ignored = Array.isArray(cfg?.level_ignored_users) ? cfg.level_ignored_users : [];
    return {
      subtitle: 'text & 5-min voice leveling',
      body:
        `${sp}   **status**  ·  ${s.enabled ? `${onIcon} active` : `${offIcon} paused`}\n` +
        `${sp}   **voice leveling**  ·  ${s.voiceEnabled ? `${onIcon} active` : `${offIcon} paused`}\n` +
        `${sp}   **announce channel**  ·  ${chLabel(cfg?.level_channel_id)}\n\n` +
        `${st}   **chat xp**  ·  \`${s.msgXp} xp\` / msg *(cooldown ${Math.round(s.cooldownMs / 1000)}s)*\n` +
        `${st}   **voice xp**  ·  \`${s.vcXp} xp\` every \`${s.vcIntervalMin}m\` in vc\n` +
        `${st}   **role rewards**  ·  ${rolesTxt}\n` +
        `${st}   **ignored users**  ·  ${ignored.length ? ignored.length : 0}`,
    };
  }

  if (tab === 'theme') {
    const hex = formatHexColor(getEmbedColor(cfg));
    const overrides = Object.keys(cfg?.emojis || {}).length;
    return {
      subtitle: 'prefix, general color & emojis',
      body:
        `${sp}   **server prefix**  ·  \`${getPrefix(cfg)}\`\n` +
        `${sp}   **general embed color**  ·  \`${hex}\`\n` +
        `${sp}   **manual emoji overrides**  ·  \`${overrides}\` slot(s)\n\n` +
        `-# change prefix anytime with \`/conf prefix\` or color with \`/conf color hex:#18191C\`\n` +
        `-# sync uploaded portal emojis with \`/conf emojis sync\``,
    };
  }

  const templates = Object.keys(getGuildTemplates(guildId)).length;
  const ignores = DB.getIgnoredChannels(guildId);
  const igLines = Object.entries(IGNORE_CATEGORIES).map(([k, meta]) => {
    const list = ignores[k] || [];
    return `· **${meta.label}**  —  ${list.length ? list.map(id => `<#${id}>`).join(' ') : '*none*'}`;
  }).join('\n');
  const accessMap = DB.getCommandAccessMap(guildId);
  const accessCount = Object.keys(accessMap).length;
  const welcomeState = cfg.welcome_enabled === false ? `${offIcon} disabled` : `${onIcon} active`;
  const welcomeCh = cfg.welcome_channel_id ? `<#${cfg.welcome_channel_id}>` : '*not set*';
  const welcomeJson = cfg.welcome_custom_json ? `custom (${cfg.welcome_custom_json.mode})` : 'default v2';
  const welcomePing = cfg.welcome_ping_role_id ? `<@&${cfg.welcome_ping_role_id}>` : '*none*';
  const welcomeOnb = cfg.welcome_wait_onboarding !== false ? 'wait' : 'instant';
  const welcomeDel = cfg.welcome_delete_mode || '24h';
  const joinRoles = Array.isArray(cfg.join_role_ids) ? cfg.join_role_ids : [];
  const joinRoleLine = joinRoles.length
    ? `${joinRoles.map(id => `<@&${id}>`).join(' ')} *(${cfg.join_roles_include_bots ? 'humans + bots' : 'humans only'})*`
    : '*none*';
  const tCfg = cfg.ticket_config || {};
  const ticketPanels = Array.isArray(tCfg.panels) ? tCfg.panels.length : 0;
  const ticketMultis = Array.isArray(tCfg.multipanels) ? tCfg.multipanels.length : 0;

  return {
    subtitle: 'welcome, join roles, tickets, templates & access',
    body:
      `${sp}   **welcome status**  ·  ${welcomeState}   |   **channel**  ·  ${welcomeCh}\n` +
      `${sp}   **welcome layout**  ·  \`${welcomeJson}\`   |   **ping role**  ·  ${welcomePing}\n` +
      `${sp}   **onboarding**  ·  \`${welcomeOnb}\`   |   **delete on leave**  ·  \`${welcomeDel}\`\n` +
      `${sp}   **join role(s)**  ·  ${joinRoleLine}\n` +
      `${sp}   **tickets**  ·  ${tCfg.enabled !== false ? onIcon : offIcon} \`${ticketPanels}\` panel(s) · \`${ticketMultis}\` multi-panel(s) *(/ticket dashboard)*\n\n` +
      `${sp}   **saved templates**  ·  \`${templates}\`\n` +
      `${sp}   **command access rules**  ·  \`${accessCount}\`\n\n` +
      `**ignored channels**\n${igLines}`,
  };
}

function buildConfigViewComponents(guild, cfg, activeTab, disabled = false) {
  const tab = resolveViewTab(activeTab);
  const info = buildConfigSectionBody(guild.id, tab, cfg);
  const catMeta = VIEW_CATEGORIES.find(c => c.id === tab) || VIEW_CATEGORIES[0];

  const row = new ActionRowBuilder().addComponents(
    ...VIEW_CATEGORIES.map(c => {
      const b = new ButtonBuilder()
        .setCustomId(`cfgv:${c.id}`)
        .setLabel(c.label)
        .setStyle(c.id === tab ? ButtonStyle.Primary : ButtonStyle.Secondary)
        .setDisabled(disabled);
      const em = parseEmojiObject(getEmoji(cfg, c.emojiKey));
      if (em) try { b.setEmoji(em); } catch (_) {}
      return b;
    })
  );

  return [
    v2Container([
      v2Text(`${getEmoji(cfg, catMeta.emojiKey)}   **${BOT_NAME.toLowerCase()} config  ·  ${catMeta.label}**\n-# ${info.subtitle}`),
      v2Separator(false, 1),
      v2Text(info.body),
      v2Separator(false, 1),
      row.toJSON(),
    ], getEmbedColor(cfg)),
  ];
}

async function sendConfigView(interaction, invokerId, guildId, initialTab = 'moderation') {
  const guild = interaction.guild;
  const cfg = DB.getConfig(guildId);
  let tab = resolveViewTab(initialTab);

  const sent = await replyV2(interaction, buildConfigViewComponents(guild, cfg, tab, false), {
    ephemeral: true,
    allowedMentions: { parse: [] },
    fetchReply: true,
    guildId,
  });
  if (!sent) return;

  const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: 180_000 });
  collector.on('collect', async (i) => {
    if (i.user.id !== invokerId) return i.reply({ content: 'Run `/conf view` yourself.', ephemeral: true }).catch(() => {});
    if (!i.customId.startsWith('cfgv:')) return;
    tab = i.customId.slice('cfgv:'.length);
    await i.update(v2Payload(buildConfigViewComponents(guild, DB.getConfig(guildId), tab, false), {
      allowedMentions: { parse: [] },
      guildId,
    })).catch(() => {});
  });
  collector.on('end', () => {
    sent.edit(v2Payload(buildConfigViewComponents(guild, DB.getConfig(guildId), tab, true), {
      allowedMentions: { parse: [] },
      guildId,
    })).catch(() => {});
  });
}

module.exports = {
  VIEW_CATEGORIES,
  sendConfigView,
};
