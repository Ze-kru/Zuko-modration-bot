'use strict';

const {
  ChannelType,
  ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle,
  StringSelectMenuBuilder, RoleSelectMenuBuilder, ChannelSelectMenuBuilder,
  UserSelectMenuBuilder,
} = require('discord.js');
const DB = require('../../db');
const { IGNORE_CATEGORIES } = require('../constants');
const {
  fmtDuration, parseDuration, getEmoji, getButtonEmoji, getEmbedColor,
  isOwner, isOwnerOrAdmin, GRANTABLE_COMMANDS,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2Separator, v2Section, v2Notice, v2Payload, replyV2,
} = require('../v2');
const { getAntiNukeSettings } = require('./antiNuke');
const { getAntiRaidSettings, isAntiRaidActive, activateRaidMode, deactivateRaidMode } = require('./antiRaid');
const { getFilterSettings } = require('./filters');
const { FAKE_PERM_DEFS, normalizeFakePerm, mutateTargetFakePerms } = require('./fakePerms');
const { getLevelSettings, getLevelRoleMap, backfillLevelRoles } = require('./leveling');
const { getGuildTemplates, parseTemplateInput, saveGuildTemplate, buildTemplateMessagePayload, deleteGuildTemplate } = require('./templates');
const { buildWelcomePayload } = require('./welcome');

function bm() {
  return require('./bleedMenus');
}

// ── 1. Antinuke Menu (exact docs.bleed.bot layout) ───────────────
function buildAntinukeMenu(guild, userId, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const an = getAntiNukeSettings(cfg);
  const { makeEditButton, makeToggleButton, makeViewButton, makeBackButton } = bm();
  const onIc = getEmoji(cfg, 'toggleOn');
  const offIc = getEmoji(cfg, 'toggleOff');
  const shield = getEmoji(cfg, 'modShield');
  const modState = (on) => (on ? onIc : offIc);
  const secs = Math.round(an.windowMs / 1000);

  const modSelect = new StringSelectMenuBuilder()
    .setCustomId(`zsub:anmod:${userId}`)
    .setPlaceholder('Edit antinuke rules & settings...')
    .addOptions([
      { label: 'Core Threshold & Punishment', value: 'core', description: `Trigger: ${an.threshold} actions in ${secs}s → ${an.punishment}` },
      { label: 'Toggle Mass Bans / Kicks', value: 'toggle_enabled', description: `Master Antinuke is currently ${an.enabled ? 'ON' : 'OFF'}` },
      { label: 'Toggle Auto-Revert Changes', value: 'toggle_revert', description: `Restore deleted roles/channels & unban (${an.revert ? 'ON' : 'OFF'})` },
    ]);

  const inner = [
    v2Section([
      `${shield}   **Antinuke**`,
      `-# Threshold: \`${an.threshold}\` actions in \`${secs}s\` · Punishment: **${an.punishment}**`,
    ], makeToggleButton(cfg, `zsub:antog:${userId}:antinuke_enabled`, an.enabled)),
    v2Separator(true, 1),
    v2Text(
      `**Modules**\n` +
      `${modState(an.enabled)} Mass Bans   ${modState(an.enabled)} Mass Kicks   ${modState(an.enabled)} Role Deletes\n` +
      `${modState(an.enabled)} Channel Deletes   ${modState(an.enabled)} Dangerous Perms`
    ),
    new ActionRowBuilder().addComponents(modSelect).toJSON(),
    v2Separator(true, 1),
    v2Section([
      `${an.revert ? onIc : offIc} **Auto-Revert Nuke Damage**`,
      '-# Automatically recreate deleted roles/channels & unban victims',
    ], makeToggleButton(cfg, `zsub:antog:${userId}:antinuke_revert`, an.revert)),
    v2Section([
      `${an.dmOwner ? onIc : offIc} **DM Server Owner on Alert**`,
    ], makeToggleButton(cfg, `zsub:antog:${userId}:antinuke_dm_owner`, an.dmOwner)),
    v2Section([
      `**Whitelist:** ${an.whitelistIds.length} member(s)/bot(s), ${an.whitelistRoles.length} role(s)`,
    ], makeViewButton(`zsub:anwl:${userId}`)),
    v2Section([
      `**Trusted Role Whitelist:** ${an.whitelistRoles.length} role(s)`,
    ], makeViewButton(`zsub:anroles:${userId}`)),
    v2Section([
      `**Mod Log:** ${an.logChannelId ? `<#${an.logChannelId}>` : '*Default Actions Log*'}`,
    ], makeEditButton(cfg, `zsub:anlog:${userId}`)),
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`zsub:anmodal:${userId}`).setLabel('Edit Threshold & Punishment').setStyle(ButtonStyle.Secondary),
      makeBackButton(`zmenu:back:${userId}:security`),
    ).toJSON(),
  ];

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 2. Antiraid Menu (exact docs.bleed.bot layout) ───────────────
function buildAntiraidMenu(guild, userId, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const ar = getAntiRaidSettings(cfg);
  const active = isAntiRaidActive(guild.id);
  const { makeEditButton, makeToggleButton, makeViewButton, makeBackButton } = bm();
  const onIc = getEmoji(cfg, 'toggleOn');
  const offIc = getEmoji(cfg, 'toggleOff');
  const shield = getEmoji(cfg, 'modShield');
  const secs = Math.round(ar.windowMs / 1000);

  const inner = [
    v2Section([
      `${shield}   **Antiraid**`,
      active
        ? `-# ⚠️ **RAID MODE ACTIVE** — new joins obey \`${ar.punishment}\``
        : '-# Mass-join shield, new account gate & no-avatar filter',
    ], new ButtonBuilder()
      .setCustomId(`zsub:arnow:${userId}`)
      .setLabel(active ? 'End Raid Mode' : 'Start Raid Mode')
      .setStyle(active ? ButtonStyle.Danger : ButtonStyle.Secondary)
      .toJSON()),
    v2Separator(true, 1),
    v2Section([
      `${ar.enabled ? onIc : offIc} **Mass Joins:** ${ar.punishment}`,
      `-# ${ar.threshold} joins in ${secs}s · Duration: ${fmtDuration(ar.raidDurationMs)}`,
    ], makeEditButton(cfg, `zsub:armass:${userId}`)),
    v2Section([
      `${ar.minAccountAgeDays > 0 ? onIc : offIc} **New Accounts:** ${ar.minAccountAgeDays > 0 ? ar.newAccountAction : 'Off'}`,
      `-# ${ar.minAccountAgeDays > 0 ? `Under ${ar.minAccountAgeDays} day(s) old` : 'Age gate disabled'}`,
    ], makeEditButton(cfg, `zsub:arage:${userId}`)),
    v2Section([
      `${ar.kickNoAvatar ? onIc : offIc} **Default Avatars:** ${ar.kickNoAvatar ? ar.newAccountAction : 'Off'}`,
    ], makeToggleButton(cfg, `zsub:artog:${userId}:antiraid_no_avatar`, ar.kickNoAvatar)),
    v2Section([
      `${ar.dmOwner ? onIc : offIc} **DM Server Owner on Trigger**`,
    ], makeToggleButton(cfg, `zsub:artog:${userId}:antiraid_dm_owner`, ar.dmOwner)),
    v2Separator(true, 1),
    v2Section([
      `**Whitelist:** ${ar.whitelistIds.length} user(s)`,
    ], makeViewButton(`zsub:arwl:${userId}`)),
    v2Section([
      `**Mod Log:** ${ar.logChannelId ? `<#${ar.logChannelId}>` : '*Default Actions Log / Owner DM*'}`,
    ], makeEditButton(cfg, `zsub:arlog:${userId}`)),
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`zsub:artog:${userId}:antiraid_enabled`).setLabel(ar.enabled ? 'Turn Auto-Detection Off' : 'Turn Auto-Detection On').setStyle(ButtonStyle.Secondary),
      makeBackButton(`zmenu:back:${userId}:security`),
    ).toJSON(),
  ];

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 3. Auto-mod / Filters Menu (exact docs.bleed.bot layout) ─────
const FILTER_ITEMS = [
  { key: 'scam',     field: 'filter_scam_enabled',     name: 'Scam / Phishing', desc: (s) => `Action: ${s.action} · Lookalike links & Nitro bait` },
  { key: 'words',    field: 'filter_words_enabled',    name: 'Blocked Words',   desc: (s) => `Action: ${s.action} · ${s.words.length} blocked term(s)` },
  { key: 'invites',  field: 'filter_invites_enabled',  name: 'Discord Invites', desc: (s) => `Action: ${s.action} · ${s.allowedInvites.length} allowed code(s)` },
  { key: 'links',    field: 'filter_links_enabled',    name: 'External Links',  desc: (s) => `Action: ${s.action} · ${s.allowedDomains.length} allowed domain(s)` },
  { key: 'spam',     field: 'filter_spam_enabled',     name: 'Anti-Spam',       desc: (s) => `Threshold: ${s.spamCount} msgs / ${fmtDuration(s.spamWindowMs)}` },
  { key: 'caps',     field: 'filter_caps_enabled',     name: 'Caps Lock',       desc: (s) => `Threshold: ${s.capsPercent}%+ (min ${s.capsMinLen} chars)` },
  { key: 'mentions', field: 'filter_mentions_enabled', name: 'Mass Mentions',   desc: (s) => `Threshold: ${s.mentionsLimit}+ mentions` },
  { key: 'emojis',   field: 'filter_emojis_enabled',   name: 'Emoji Spam',      desc: (s) => `Threshold: ${s.emojisLimit}+ emojis` },
];

function buildFilterMenu(guild, userId, cfg = null, tab = 'filters', page = 0) {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const s = getFilterSettings(cfg);
  const { makeEditButton, makeToggleButton, makeBackButton } = bm();
  const onIc = getEmoji(cfg, 'toggleOn');
  const offIc = getEmoji(cfg, 'toggleOff');
  const shield = getEmoji(cfg, 'modShield');

  const tabSelect = new StringSelectMenuBuilder()
    .setCustomId(`zsub:fltab:${userId}`)
    .setPlaceholder('Select filter view...')
    .addOptions([
      { label: 'Filters',           value: 'filters',    description: 'Turn filters on/off and edit each module', default: tab === 'filters' },
      { label: 'Words & Lists',     value: 'lists',      description: 'Manage blocked words, allowed domains & invites', default: tab === 'lists' },
      { label: 'Actions & Strikes', value: 'actions',    description: 'Default punishment, mute duration & strike escalation', default: tab === 'actions' },
      { label: 'Exemptions',        value: 'exemptions', description: 'Exempt roles, users & channels from auto-filters', default: tab === 'exemptions' },
    ]);

  const inner = [
    v2Section([
      `${shield}   **Auto-mod**`,
      `-# Master: ${s.enabled ? 'On' : 'Off'} · Action: \`${s.action}\` · Staff Ignore: ${s.ignoreStaff ? 'Yes' : 'No'}`,
    ], makeToggleButton(cfg, `zsub:fltog:${userId}:filter_enabled:${tab}:${page}`, s.enabled)),
    new ActionRowBuilder().addComponents(tabSelect).toJSON(),
    v2Separator(true, 1),
  ];

  if (tab === 'filters') {
    const perPage = 3;
    const totalPages = Math.max(1, Math.ceil(FILTER_ITEMS.length / perPage));
    const safePage = Math.max(0, Math.min(totalPages - 1, page));
    const slice = FILTER_ITEMS.slice(safePage * perPage, safePage * perPage + perPage);

    const stateVal = {
      scam: s.scamEnabled, words: s.wordsEnabled, invites: s.invitesEnabled, links: s.linksEnabled,
      spam: s.spamEnabled, caps: s.capsEnabled, mentions: s.mentionsEnabled, emojis: s.emojisEnabled,
    };

    for (const item of slice) {
      const isOn = Boolean(stateVal[item.key]);
      inner.push(v2Section([
        `${isOn ? onIc : offIc} **${item.name}**`,
        `-# ${item.desc(s)}`,
      ], makeEditButton(cfg, `zsub:fledit:${userId}:${item.key}:${safePage}`)));
    }

    const prevBtn = new ButtonBuilder()
      .setCustomId(`zsub:flpg:${userId}:${Math.max(0, safePage - 1)}`)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(safePage === 0);
    const prevEm = getButtonEmoji(cfg, 'prevArrow', '◀');
    if (prevEm) try { prevBtn.setEmoji(prevEm); } catch (_) { prevBtn.setLabel('<'); }

    const nextBtn = new ButtonBuilder()
      .setCustomId(`zsub:flpg:${userId}:${Math.min(totalPages - 1, safePage + 1)}`)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(safePage >= totalPages - 1);
    const nextEm = getButtonEmoji(cfg, 'nextArrow', '▶');
    if (nextEm) try { nextBtn.setEmoji(nextEm); } catch (_) { nextBtn.setLabel('>'); }

    inner.push(
      v2Separator(true, 1),
      new ActionRowBuilder().addComponents(
        prevBtn,
        new ButtonBuilder().setCustomId(`zsub:flnoop:${userId}`).setLabel(`${safePage + 1}/${totalPages}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
        nextBtn,
        makeBackButton(`zmenu:back:${userId}:security`),
      ).toJSON()
    );
  } else if (tab === 'lists') {
    inner.push(
      v2Section([
        `**Blocked Words (${s.words.length})**`,
        `-# ${s.words.length ? s.words.slice(0, 15).map(w => `\`${w}\``).join(' · ') + (s.words.length > 15 ? ` +${s.words.length - 15} more` : '') : '*None*'}`,
      ], makeEditButton(cfg, `zsub:fledit:${userId}:words:0`)),
      v2Section([
        `**Allowed Domains (${s.allowedDomains.length}) & Invites (${s.allowedInvites.length})**`,
        `-# Domains: ${s.allowedDomains.length ? s.allowedDomains.slice(0, 8).join(', ') : '*none*'} · Invites: ${s.allowedInvites.length ? s.allowedInvites.slice(0, 6).join(', ') : '*none*'}`,
      ], makeEditButton(cfg, `zsub:fllists:${userId}`)),
      v2Separator(true, 1),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`zsub:flclearwords:${userId}`).setLabel('Clear Blocked Words').setStyle(ButtonStyle.Secondary).setDisabled(!s.words.length),
        makeBackButton(`zmenu:back:${userId}:security`),
      ).toJSON()
    );
  } else if (tab === 'actions') {
    inner.push(
      v2Section([
        `**Default Action:** \`${s.action}\` (Mute: ${fmtDuration(s.muteDurationMs)})`,
        `-# Repeat Strikes: ${s.strikeThreshold > 0 ? `${s.strikeThreshold} strikes in ${fmtDuration(s.strikeWindowMs)} → ${s.strikeAction}` : 'Off'}`,
      ], makeEditButton(cfg, `zsub:flactmodal:${userId}`)),
      v2Section([
        `${s.ignoreStaff ? onIc : offIc} **Ignore Staff & Mods**`,
      ], makeToggleButton(cfg, `zsub:fltog:${userId}:filter_ignore_staff:actions:0`, s.ignoreStaff)),
      v2Section([
        `${s.notifyChat ? onIc : offIc} **Send Ephemeral/Chat Warning Notice**`,
      ], makeToggleButton(cfg, `zsub:fltog:${userId}:filter_notify_chat:actions:0`, s.notifyChat)),
      v2Separator(true, 1),
      new ActionRowBuilder().addComponents(makeBackButton(`zmenu:back:${userId}:security`)).toJSON()
    );
  } else {
    inner.push(
      v2Text(
        `▸ **exempt roles (${s.exemptRoles.length}):** ${s.exemptRoles.length ? s.exemptRoles.map(id => `<@&${id}>`).join(' ') : '*none*'}\n` +
        `▸ **exempt users (${s.exemptUsers.length}):** ${s.exemptUsers.length ? s.exemptUsers.map(id => `<@${id}>`).join(' ') : '*none*'}\n` +
        `▸ **exempt channels (${s.exemptChannels.length}):** ${s.exemptChannels.length ? s.exemptChannels.map(id => `<#${id}>`).join(' ') : '*none*'}`
      ),
      new ActionRowBuilder().addComponents(
        new RoleSelectMenuBuilder().setCustomId(`zsub:flexroles:${userId}`).setPlaceholder('Pick exempt roles (replaces list)...').setMinValues(0).setMaxValues(10)
      ).toJSON(),
      new ActionRowBuilder().addComponents(
        new UserSelectMenuBuilder().setCustomId(`zsub:flexusers:${userId}`).setPlaceholder('Pick exempt users (replaces list)...').setMinValues(0).setMaxValues(10)
      ).toJSON(),
      new ActionRowBuilder().addComponents(
        new ChannelSelectMenuBuilder().setCustomId(`zsub:flexchs:${userId}`).setPlaceholder('Pick exempt channels (replaces list)...').setMinValues(0).setMaxValues(10)
      ).toJSON(),
      v2Separator(true, 1),
      new ActionRowBuilder().addComponents(makeBackButton(`zmenu:back:${userId}:security`)).toJSON()
    );
  }

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 4. Fake Permissions & Command Access Menus ───────────────────
function buildFakePermsMenu(guild, userId, cfg = null, page = 0) {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const { numBadge, makeBackButton } = bm();
  const keyIc = getEmoji(cfg, 'key');

  const entries = [
    ...Object.entries(cfg.fake_permissions || {}).filter(([, arr]) => Array.isArray(arr) && arr.length).map(([id, arr]) => ({ kind: 'role', id, arr })),
    ...Object.entries(cfg.fake_user_permissions || {}).filter(([, arr]) => Array.isArray(arr) && arr.length).map(([id, arr]) => ({ kind: 'user', id, arr })),
  ];
  const perPage = 5;
  const totalPages = Math.max(1, Math.ceil(entries.length / perPage));
  const safePage = Math.max(0, Math.min(totalPages - 1, page));
  const slice = entries.slice(safePage * perPage, safePage * perPage + perPage);

  const listText = slice.length
    ? slice.map((e, idx) => `${numBadge(cfg, idx + 1)} ${e.kind === 'role' ? `<@&${e.id}>` : `<@${e.id}>`} — ${e.arr.map(p => `\`${p}\``).join(' ')}`).join('\n')
    : '*No fake permissions assigned yet. Pick a role below to grant permissions!*';

  const rolePick = new RoleSelectMenuBuilder()
    .setCustomId(`zsub:fprolepick:${userId}`)
    .setPlaceholder('Select a role to edit its Fake Permissions...');

  const inner = [
    v2Text(`${keyIc}   **Fake Permissions**`),
    v2Text(`-# ${entries.length} target(s) configured · Server/Bot Owner only`),
    v2Separator(true, 1),
    v2Text(listText),
    new ActionRowBuilder().addComponents(rolePick).toJSON(),
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`zsub:fpuserbtn:${userId}`).setLabel('Edit User Perms').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`zsub:fpcatalog:${userId}`).setLabel('Permission Keys').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`zsub:openaccess:${userId}`).setLabel('Command Access').setStyle(ButtonStyle.Secondary),
      makeBackButton(`zmenu:back:${userId}:moderation`),
    ).toJSON(),
  ];

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

function buildCommandAccessMenu(guild, userId, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const { makeEditButton, makeBackButton } = bm();
  const keyIc = getEmoji(cfg, 'key');
  const map = cfg.command_access || {};

  const inner = [
    v2Text(`${keyIc}   **Command Access Overrides**`),
    v2Text('-# Grant specific roles permission to run individual staff commands'),
    v2Separator(true, 1),
  ];

  for (const [k, meta] of Object.entries(GRANTABLE_COMMANDS)) {
    const roles = Array.isArray(map[k]) ? map[k] : [];
    inner.push(v2Section([
      `**${meta.label}** — ${roles.length ? roles.map(id => `<@&${id}>`).join(' ') : '*Staff / Admins default*'}`,
      `-# ${meta.desc}`,
    ], makeEditButton(cfg, `zsub:accedit:${userId}:${k}`)));
  }

  inner.push(
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(makeBackButton(`zmenu:back:${userId}:moderation`)).toJSON()
  );

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 5. Levels Config & Level Role Rewards (exact docs.bleed.bot) ─
function buildLevelsMenu(guild, userId, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const s = getLevelSettings(cfg);
  const roleMap = getLevelRoleMap(cfg);
  const roleCount = Object.keys(roleMap).length;
  const ignoredCount = (Array.isArray(cfg.level_ignored_users) ? cfg.level_ignored_users.length : 0);
  const { makeEditButton, makeToggleButton, makeViewButton, makeBackButton } = bm();
  const onIc = getEmoji(cfg, 'toggleOn');
  const offIc = getEmoji(cfg, 'toggleOff');
  const crown = getEmoji(cfg, 'crown');

  const chSel = new ChannelSelectMenuBuilder()
    .setCustomId(`zsub:lvlchpick:${userId}`)
    .setPlaceholder(cfg.level_channel_id ? `Level-Up Channel: #${guild.channels.cache.get(cfg.level_channel_id)?.name || cfg.level_channel_id}` : 'Select Level-Up Announce Channel...')
    .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);

  const inner = [
    v2Section([
      `${crown}   **Levels**`,
      `-# Chat + ${s.vcIntervalMin}-minute Voice Channel leveling`,
    ], makeToggleButton(cfg, `zsub:lvltog:${userId}:level_enabled`, s.enabled)),
    v2Separator(true, 1),
    v2Section([
      `${cfg.level_channel_id ? onIc : offIc} **Level Up Messages:** ${cfg.level_channel_id ? `<#${cfg.level_channel_id}>` : '*Disabled*'}`,
    ], new ButtonBuilder().setCustomId(`zsub:lvlchclear:${userId}`).setLabel('Disable Channel').setStyle(ButtonStyle.Secondary).setDisabled(!cfg.level_channel_id).toJSON()),
    new ActionRowBuilder().addComponents(chSel).toJSON(),
    v2Section([
      `${s.voiceEnabled ? onIc : offIc} **Voice Leveling:** Every \`${s.vcIntervalMin}m\` in VC`,
    ], makeToggleButton(cfg, `zsub:lvltog:${userId}:level_voice_enabled`, s.voiceEnabled)),
    v2Section([
      `**XP Rate:** \`${s.msgXp}\` Chat XP · \`${s.vcXp}\` VC XP / ${s.vcIntervalMin}m`,
      `-# Cooldown: ${Math.round(s.cooldownMs / 1000)}s`,
    ], makeEditButton(cfg, `zsub:lvlmodal:${userId}`)),
    v2Separator(true, 1),
    v2Section([
      `**Level Roles:** ${roleCount} reward(s)`,
    ], makeViewButton(`zsub:lvlroles:${userId}:0`)),
    v2Section([
      `**No XP / Ignored Users:** ${ignoredCount} user(s)`,
    ], makeViewButton(`zsub:lvlign:${userId}`)),
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(makeBackButton(`zmenu:back:${userId}:community`)).toJSON(),
  ];

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

function buildLevelRolesMenu(guild, userId, cfg = null, page = 0) {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const { numBadge, makeBackButton } = bm();
  const crown = getEmoji(cfg, 'crown');
  const entries = Object.entries(getLevelRoleMap(cfg)).sort((a, b) => Number(a[0]) - Number(b[0]));
  const perPage = 5;
  const totalPages = Math.max(1, Math.ceil(entries.length / perPage));
  const safePage = Math.max(0, Math.min(totalPages - 1, page));
  const slice = entries.slice(safePage * perPage, safePage * perPage + perPage);

  const listText = slice.length
    ? slice.map(([lvl, rid], i) => `${numBadge(cfg, i + 1)} **Level ${lvl}** → <@&${rid}>`).join('\n')
    : '*No level role rewards configured yet.*';

  const prevBtn = new ButtonBuilder().setCustomId(`zsub:lvlroles:${userId}:${Math.max(0, safePage - 1)}`).setStyle(ButtonStyle.Secondary).setDisabled(safePage === 0);
  const prevEm = getButtonEmoji(cfg, 'prevArrow', '◀');
  if (prevEm) try { prevBtn.setEmoji(prevEm); } catch (_) { prevBtn.setLabel('<'); }

  const nextBtn = new ButtonBuilder().setCustomId(`zsub:lvlroles:${userId}:${Math.min(totalPages - 1, safePage + 1)}`).setStyle(ButtonStyle.Secondary).setDisabled(safePage >= totalPages - 1);
  const nextEm = getButtonEmoji(cfg, 'nextArrow', '▶');
  if (nextEm) try { nextBtn.setEmoji(nextEm); } catch (_) { nextBtn.setLabel('>'); }

  const inner = [
    v2Text(`${crown}   **Level Role Rewards**`),
    v2Text(`-# ${entries.length}/100 roles${totalPages > 1 ? ` · page ${safePage + 1}/${totalPages}` : ''}`),
    v2Separator(true, 1),
    v2Text(listText),
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(
      prevBtn,
      new ButtonBuilder().setCustomId(`zsub:lvlroleadd:${userId}`).setLabel('Add').setStyle(ButtonStyle.Secondary),
      makeBackButton(`zmenu:back:${userId}:leveling`),
      new ButtonBuilder().setCustomId(`zsub:lvlrolerm:${userId}`).setLabel('Remove').setStyle(ButtonStyle.Secondary).setDisabled(!entries.length),
      nextBtn,
    ).toJSON(),
  ];

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 6. Welcome, Templates & Channel Ignores Menus ────────────────
function buildWelcomeMenu(guild, userId, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const { makeEditButton, makeToggleButton, makeViewButton, makeBackButton } = bm();
  const sp = getEmoji(cfg, 'sparkle');
  const onIc = getEmoji(cfg, 'toggleOn');
  const offIc = getEmoji(cfg, 'toggleOff');
  const wOn = cfg.welcome_enabled !== false;
  const chId = cfg.welcome_channel_id;
  const delMode = cfg.welcome_delete_mode || '24h';
  const waitOnb = cfg.welcome_wait_onboarding !== false;
  const joinCount = Array.isArray(cfg.join_role_ids) ? cfg.join_role_ids.length : 0;

  const chSel = new ChannelSelectMenuBuilder()
    .setCustomId(`zsub:welchpick:${userId}`)
    .setPlaceholder(chId ? `Welcome Channel: #${guild.channels.cache.get(chId)?.name || chId}` : 'Select Welcome Channel...')
    .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);

  const inner = [
    v2Section([
      `${sp}   **Welcome Messages & Join Roles**`,
      `-# Layout: \`${cfg.welcome_custom_json ? cfg.welcome_custom_json.mode : 'default v2'}\` · Delete on leave: \`${delMode}\``,
    ], makeToggleButton(cfg, `zsub:weltog:${userId}:welcome_enabled`, wOn)),
    v2Separator(true, 1),
    v2Section([
      `${chId ? onIc : offIc} **Welcome Channel:** ${chId ? `<#${chId}>` : '*Off*'}`,
    ], new ButtonBuilder().setCustomId(`zsub:welchclear:${userId}`).setLabel('Clear Channel').setStyle(ButtonStyle.Secondary).setDisabled(!chId).toJSON()),
    new ActionRowBuilder().addComponents(chSel).toJSON(),
    v2Section([
      `${cfg.welcome_custom_json ? onIc : offIc} **Custom Message / JSON Script**`,
      '-# Supports Discohook embeds, Components V2 JSON & variables',
    ], makeEditButton(cfg, `zsub:welmodal:${userId}`)),
    v2Section([
      `${waitOnb ? onIc : offIc} **Wait for Discord Onboarding**`,
      '-# Waits up to 30s until member finishes onboarding questions',
    ], makeToggleButton(cfg, `zsub:weltog:${userId}:welcome_wait_onboarding`, waitOnb)),
    v2Section([
      `**Auto Join Roles:** ${joinCount} role(s) (${cfg.join_roles_include_bots ? 'humans + bots' : 'humans only'})`,
    ], makeViewButton(`zsub:weljr:${userId}`)),
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`zsub:weltest:${userId}`).setLabel('Preview / Test').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`zsub:welreset:${userId}`).setLabel('Reset JSON').setStyle(ButtonStyle.Secondary).setDisabled(!cfg.welcome_custom_json),
      makeBackButton(`zmenu:back:${userId}:community`),
    ).toJSON(),
  ];

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

function buildTemplatesMenu(guild, userId, cfg = null, page = 0) {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const { numBadge, makeBackButton } = bm();
  const scr = getEmoji(cfg, 'scroll');
  const list = Object.values(getGuildTemplates(guild.id)).sort((a, b) => a.name.localeCompare(b.name));
  const perPage = 5;
  const totalPages = Math.max(1, Math.ceil(list.length / perPage));
  const safePage = Math.max(0, Math.min(totalPages - 1, page));
  const slice = list.slice(safePage * perPage, safePage * perPage + perPage);

  const body = slice.length
    ? slice.map((t, i) => `${numBadge(cfg, i + 1)} **${t.name}** (\`${t.mode || 'json'}\`)${t.channelId ? ` → <#${t.channelId}>` : ''}`).join('\n')
    : '*No templates saved yet.*';

  const prevBtn = new ButtonBuilder().setCustomId(`zsub:tplpg:${userId}:${Math.max(0, safePage - 1)}`).setStyle(ButtonStyle.Secondary).setDisabled(safePage === 0);
  const prevEm = getButtonEmoji(cfg, 'prevArrow', '◀');
  if (prevEm) try { prevBtn.setEmoji(prevEm); } catch (_) { prevBtn.setLabel('<'); }

  const nextBtn = new ButtonBuilder().setCustomId(`zsub:tplpg:${userId}:${Math.min(totalPages - 1, safePage + 1)}`).setStyle(ButtonStyle.Secondary).setDisabled(safePage >= totalPages - 1);
  const nextEm = getButtonEmoji(cfg, 'nextArrow', '▶');
  if (nextEm) try { nextBtn.setEmoji(nextEm); } catch (_) { nextBtn.setLabel('>'); }

  const inner = [
    v2Text(`${scr}   **Saved Embed & V2 Templates**`),
    v2Text(`-# ${list.length} template(s)${totalPages > 1 ? ` · page ${safePage + 1}/${totalPages}` : ''}`),
    v2Separator(true, 1),
    v2Text(body),
  ];

  if (list.length) {
    const pick = new StringSelectMenuBuilder()
      .setCustomId(`zsub:tplpick:${userId}`)
      .setPlaceholder('Post a saved template to its set channel...')
      .addOptions(list.slice(0, 25).map(t => ({
        label: `Send: ${t.name}`.slice(0, 100),
        value: t.key,
        description: t.channelId ? `Posts to #${guild.channels.cache.get(t.channelId)?.name || t.channelId}` : 'Posts in current channel',
      })));
    inner.push(new ActionRowBuilder().addComponents(pick).toJSON());
  }

  inner.push(
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(
      prevBtn,
      new ButtonBuilder().setCustomId(`zsub:tpladd:${userId}`).setLabel('Add').setStyle(ButtonStyle.Secondary),
      makeBackButton(`zmenu:back:${userId}:community`),
      new ButtonBuilder().setCustomId(`zsub:tplrm:${userId}`).setLabel('Remove').setStyle(ButtonStyle.Secondary).setDisabled(!list.length),
      nextBtn,
    ).toJSON()
  );

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

function buildIgnoresMenu(guild, userId, cfg = null, category = 'leveling') {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const { makeBackButton } = bm();
  const info = getEmoji(cfg, 'modInfo');
  const ignored = DB.getIgnoredChannels(guild.id);
  const catMeta = IGNORE_CATEGORIES[category] || Object.values(IGNORE_CATEGORIES)[0];
  const curIds = ignored[category] || [];

  const catSelect = new StringSelectMenuBuilder()
    .setCustomId(`zsub:igncat:${userId}`)
    .setPlaceholder('Choose ignore category...')
    .addOptions(Object.entries(IGNORE_CATEGORIES).map(([k, m]) => ({
      label: m.label,
      value: k,
      description: `${(ignored[k] || []).length} ignored channel(s)`,
      default: k === category,
    })));

  const chSelect = new ChannelSelectMenuBuilder()
    .setCustomId(`zsub:ignchs:${userId}:${category}`)
    .setPlaceholder(`Pick channels to ignore for ${catMeta.label} (replaces list)...`)
    .setMinValues(0)
    .setMaxValues(15);

  const summary = Object.entries(IGNORE_CATEGORIES).map(([k, m]) => {
    const ids = ignored[k] || [];
    return `▸ **${m.label}** (${ids.length}): ${ids.length ? ids.map(id => `<#${id}>`).join(' ') : '*none*'}`;
  }).join('\n');

  const inner = [
    v2Text(`${info}   **Channel Ignores**`),
    v2Text(`-# Editing category: **${catMeta.label}** (${curIds.length} channel(s))`),
    new ActionRowBuilder().addComponents(catSelect).toJSON(),
    v2Separator(true, 1),
    v2Text(summary),
    new ActionRowBuilder().addComponents(chSelect).toJSON(),
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(makeBackButton(`zmenu:back:${userId}:community`)).toJSON(),
  ];

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 7. Sub-Menu Interaction Handler (`zsub:`) ────────────────────
async function handleBleedSubMenuInteraction(interaction) {
  const cid = interaction.customId || '';
  if (!cid.startsWith('zsub:')) return false;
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
    if (action === 'manmodal') {
      if (!isOwner(interaction.user.id) && interaction.user.id !== interaction.guild.ownerId) {
        await replyV2(interaction, v2Notice(`${cross}   Server Owner or Bot Owner only.`), { ephemeral: true });
        return true;
      }
      const onOff = interaction.fields.getStringSelectValues('enabled')?.[0] === 'on';
      const pun = interaction.fields.getStringSelectValues('punishment')?.[0] || 'strip';
      const thresh = Math.max(2, Math.min(20, parseInt(interaction.fields.getTextInputValue('threshold'), 10) || 3));
      const winSec = Math.max(5, Math.min(120, parseInt(interaction.fields.getTextInputValue('window'), 10) || 15));
      DB.setConfigField(gid, 'antinuke_enabled', onOff);
      DB.setConfigField(gid, 'antinuke_punishment', pun);
      DB.setConfigField(gid, 'antinuke_threshold', thresh);
      DB.setConfigField(gid, 'antinuke_window_ms', winSec * 1000);
      await interaction.update(buildAntinukeMenu(interaction.guild, uid, DB.getConfig(gid))).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   updated Antinuke rules.`), { ephemeral: true });
      });
      return true;
    }

    if (action === 'marmass') {
      const onOff = interaction.fields.getStringSelectValues('enabled')?.[0] === 'on';
      const pun = interaction.fields.getStringSelectValues('punishment')?.[0] || 'kick';
      const thresh = Math.max(3, Math.min(100, parseInt(interaction.fields.getTextInputValue('threshold'), 10) || 15));
      const winSec = Math.max(3, Math.min(120, parseInt(interaction.fields.getTextInputValue('window'), 10) || 10));
      const durStr = (interaction.fields.getTextInputValue('duration') || '').trim();
      const durMs = durStr ? parseDuration(durStr) : null;
      DB.setConfigField(gid, 'antiraid_enabled', onOff);
      DB.setConfigField(gid, 'antiraid_punishment', pun);
      DB.setConfigField(gid, 'antiraid_threshold', thresh);
      DB.setConfigField(gid, 'antiraid_window_ms', winSec * 1000);
      if (durMs) DB.setConfigField(gid, 'antiraid_duration_ms', durMs);
      await interaction.update(buildAntiraidMenu(interaction.guild, uid, DB.getConfig(gid))).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   updated Antiraid Mass Joins.`), { ephemeral: true });
      });
      return true;
    }

    if (action === 'marage') {
      const days = Math.max(0, Math.min(365, parseInt(interaction.fields.getTextInputValue('days'), 10) || 0));
      const act = interaction.fields.getStringSelectValues('age_action')?.[0] || 'kick';
      DB.setConfigField(gid, 'antiraid_min_age_days', days);
      DB.setConfigField(gid, 'antiraid_age_action', act);
      await interaction.update(buildAntiraidMenu(interaction.guild, uid, DB.getConfig(gid))).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   updated New Accounts age gate.`), { ephemeral: true });
      });
      return true;
    }

    if (action === 'mfledit') {
      const fKey = parts[3];
      const page = parseInt(parts[4] || '0', 10) || 0;
      const onOff = interaction.fields.getStringSelectValues('enabled')?.[0] === 'on';
      const item = FILTER_ITEMS.find(x => x.key === fKey);
      if (item) DB.setConfigField(gid, item.field, onOff);
      const act = interaction.fields.getStringSelectValues('action')?.[0];
      if (act) DB.setConfigField(gid, 'filter_action', act);

      if (fKey === 'words') {
        const raw = interaction.fields.getTextInputValue('extra') || '';
        const words = [...new Set(raw.split(/[,\n]+/).map(w => w.trim().toLowerCase()).filter(Boolean))];
        DB.setConfigField(gid, 'filter_words', words);
      } else if (fKey === 'spam') {
        const n = parseInt(interaction.fields.getTextInputValue('extra'), 10);
        if (n >= 3 && n <= 30) DB.setConfigField(gid, 'filter_spam_count', n);
      } else if (fKey === 'caps') {
        const n = parseInt(interaction.fields.getTextInputValue('extra'), 10);
        if (n >= 40 && n <= 100) DB.setConfigField(gid, 'filter_caps_percent', n);
      } else if (fKey === 'mentions') {
        const n = parseInt(interaction.fields.getTextInputValue('extra'), 10);
        if (n >= 2 && n <= 50) DB.setConfigField(gid, 'filter_mentions_limit', n);
      } else if (fKey === 'emojis') {
        const n = parseInt(interaction.fields.getTextInputValue('extra'), 10);
        if (n >= 3 && n <= 50) DB.setConfigField(gid, 'filter_emojis_limit', n);
      }
      await interaction.update(buildFilterMenu(interaction.guild, uid, DB.getConfig(gid), 'filters', page)).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   updated filter settings.`), { ephemeral: true });
      });
      return true;
    }

    if (action === 'mfllists') {
      const domRaw = interaction.fields.getTextInputValue('domains') || '';
      const invRaw = interaction.fields.getTextInputValue('invites') || '';
      DB.setConfigField(gid, 'filter_allowed_domains', [...new Set(domRaw.split(/[,\n]+/).map(s => s.trim().toLowerCase()).filter(Boolean))]);
      DB.setConfigField(gid, 'filter_allowed_invites', [...new Set(invRaw.split(/[,\n]+/).map(s => s.trim()).filter(Boolean))]);
      await interaction.update(buildFilterMenu(interaction.guild, uid, DB.getConfig(gid), 'lists', 0)).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   updated allowed domains & invites.`), { ephemeral: true });
      });
      return true;
    }

    if (action === 'mflact') {
      const act = interaction.fields.getStringSelectValues('action')?.[0] || 'delete';
      const muteDur = parseDuration(interaction.fields.getTextInputValue('mute_dur') || '');
      const strikes = Math.max(0, Math.min(20, parseInt(interaction.fields.getTextInputValue('strikes'), 10) || 0));
      const strikeAct = interaction.fields.getStringSelectValues('strike_action')?.[0] || 'mute';
      DB.setConfigField(gid, 'filter_action', act);
      if (muteDur) DB.setConfigField(gid, 'filter_mute_duration_ms', muteDur);
      DB.setConfigField(gid, 'filter_strike_threshold', strikes);
      DB.setConfigField(gid, 'filter_strike_action', strikeAct);
      await interaction.update(buildFilterMenu(interaction.guild, uid, DB.getConfig(gid), 'actions', 0)).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   updated filter actions & strike escalation.`), { ephemeral: true });
      });
      return true;
    }

    if (action === 'mfprole') {
      if (!isOwner(interaction.user.id) && interaction.user.id !== interaction.guild.ownerId) {
        await replyV2(interaction, v2Notice(`${cross}   Server Owner or Bot Owner only.`), { ephemeral: true });
        return true;
      }
      const roleId = parts[3];
      const selected = interaction.fields.getStringSelectValues('perms') || [];
      mutateTargetFakePerms(gid, 'role', roleId, 'set', selected);
      await interaction.update(buildFakePermsMenu(interaction.guild, uid, DB.getConfig(gid), 0)).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   updated Fake Permissions for <@&${roleId}> (${selected.length} perms).`), { ephemeral: true, allowedMentions: { parse: [] } });
      });
      return true;
    }

    if (action === 'mfpuser') {
      if (!isOwner(interaction.user.id) && interaction.user.id !== interaction.guild.ownerId) {
        await replyV2(interaction, v2Notice(`${cross}   Server Owner or Bot Owner only.`), { ephemeral: true });
        return true;
      }
      const targetUser = interaction.fields.getSelectedUsers('user', true)?.first();
      const selected = interaction.fields.getStringSelectValues('perms') || [];
      if (targetUser) mutateTargetFakePerms(gid, 'user', targetUser.id, 'set', selected);
      await interaction.update(buildFakePermsMenu(interaction.guild, uid, DB.getConfig(gid), 0)).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   updated Fake Permissions for <@${targetUser?.id}>.`), { ephemeral: true, allowedMentions: { parse: [] } });
      });
      return true;
    }

    if (action === 'maccedit') {
      const cmdKey = parts[3];
      const roleIds = interaction.fields.getSelectedRoles('roles', false)?.map(r => r.id).filter(id => id !== gid) || [];
      const curMap = { ...(cfg.command_access || {}) };
      if (roleIds.length) curMap[cmdKey] = roleIds;
      else delete curMap[cmdKey];
      DB.setConfigField(gid, 'command_access', curMap);
      await interaction.update(buildCommandAccessMenu(interaction.guild, uid, DB.getConfig(gid))).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   updated access roles for \`${cmdKey}\`.`), { ephemeral: true });
      });
      return true;
    }

    if (action === 'mlvlxp') {
      const msgXp = Math.max(1, Math.min(500, parseInt(interaction.fields.getTextInputValue('msg_xp'), 10) || 20));
      const vcXp = Math.max(1, Math.min(1000, parseInt(interaction.fields.getTextInputValue('vc_xp'), 10) || 50));
      const cdSec = Math.max(5, Math.min(300, parseInt(interaction.fields.getTextInputValue('cd_sec'), 10) || 45));
      DB.setConfigField(gid, 'level_msg_xp', msgXp);
      DB.setConfigField(gid, 'level_vc_xp', vcXp);
      DB.setConfigField(gid, 'level_cooldown_ms', cdSec * 1000);
      await interaction.update(buildLevelsMenu(interaction.guild, uid, DB.getConfig(gid))).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   updated leveling XP rates.`), { ephemeral: true });
      });
      return true;
    }

    if (action === 'mlvlroleadd') {
      const lvl = Math.max(1, Math.min(100, parseInt(interaction.fields.getTextInputValue('level'), 10) || 5));
      const role = interaction.fields.getSelectedRoles('role', true)?.first();
      if (role && role.id !== gid && !role.managed) {
        const curMap = { ...getLevelRoleMap(cfg), [String(lvl)]: role.id };
        DB.setConfigField(gid, 'level_roles', curMap);
        if (lvl === 5) DB.setConfigField(gid, 'level5_role_id', role.id);
        await backfillLevelRoles(interaction.guild).catch(() => {});
      }
      await interaction.update(buildLevelRolesMenu(interaction.guild, uid, DB.getConfig(gid), 0)).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   saved Level ${lvl} role reward.`), { ephemeral: true });
      });
      return true;
    }

    if (action === 'mlvlrolerm') {
      const lvls = new Set(interaction.fields.getStringSelectValues('levels') || []);
      const curMap = { ...getLevelRoleMap(cfg) };
      for (const l of lvls) {
        delete curMap[l];
        if (l === '5') DB.setConfigField(gid, 'level5_role_id', undefined);
      }
      DB.setConfigField(gid, 'level_roles', Object.keys(curMap).length ? curMap : undefined);
      await interaction.update(buildLevelRolesMenu(interaction.guild, uid, DB.getConfig(gid), 0)).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   removed level role reward(s).`), { ephemeral: true });
      });
      return true;
    }

    if (action === 'mwelmodal') {
      const delMode = interaction.fields.getStringSelectValues('delete_mode')?.[0] || '24h';
      const pingRole = interaction.fields.getSelectedRoles('ping_role', false)?.first()?.id;
      const rawScript = (interaction.fields.getTextInputValue('script') || '').trim();
      DB.setConfigField(gid, 'welcome_delete_mode', delMode);
      DB.setConfigField(gid, 'welcome_ping_role_id', pingRole && pingRole !== gid ? pingRole : undefined);
      if (rawScript) {
        const parsed = parseTemplateInput(rawScript, gid, { allowPlainFallback: true });
        if (!parsed.ok) {
          await replyV2(interaction, v2Notice(`${cross}   ${parsed.error}`), { ephemeral: true });
          return true;
        }
        DB.setConfigField(gid, 'welcome_custom_json', parsed.spec);
      }
      await interaction.update(buildWelcomeMenu(interaction.guild, uid, DB.getConfig(gid))).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   updated Welcome message & settings.`), { ephemeral: true });
      });
      return true;
    }

    if (action === 'mtpladd') {
      const nameRaw = (interaction.fields.getTextInputValue('name') || '').trim();
      const chId = interaction.fields.getSelectedChannels('channel', false)?.first()?.id || null;
      const rawJson = (interaction.fields.getTextInputValue('json') || '').trim();
      const key = nameRaw.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
      const parsed = parseTemplateInput(rawJson, gid, { allowPlainFallback: true });
      if (!key || !parsed.ok) {
        await replyV2(interaction, v2Notice(`${cross}   ${parsed.error || 'invalid template name.'}`), { ephemeral: true });
        return true;
      }
      saveGuildTemplate(gid, key, {
        key, name: nameRaw, mode: parsed.spec.mode, channelId: chId,
        data: parsed.spec, createdBy: interaction.user.id, updatedAt: Date.now(),
      });
      await interaction.update(buildTemplatesMenu(interaction.guild, uid, DB.getConfig(gid), 0)).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   saved template **${nameRaw}**.`), { ephemeral: true });
      });
      return true;
    }

    if (action === 'mtplrm') {
      const keys = interaction.fields.getStringSelectValues('keys') || [];
      for (const k of keys) deleteGuildTemplate(gid, k);
      await interaction.update(buildTemplatesMenu(interaction.guild, uid, DB.getConfig(gid), 0)).catch(async () => {
        await replyV2(interaction, v2Notice(`${check}   deleted ${keys.length} template(s).`), { ephemeral: true });
      });
      return true;
    }

    return true;
  }

  if (uid && uid !== interaction.user.id) {
    await replyV2(interaction, v2Notice(`${cross}   open this menu yourself to make changes.`), { ephemeral: true });
    return true;
  }

  // Select Menus
  if (interaction.isStringSelectMenu()) {
    if (action === 'anmod') {
      const v = interaction.values?.[0];
      if (v === 'core') {
        return handleBleedSubMenuInteraction({
          ...interaction,
          customId: `zsub:anmodal:${uid}`,
          isStringSelectMenu: () => false,
          isButton: () => true,
        });
      }
      if (v === 'toggle_enabled') DB.setConfigField(gid, 'antinuke_enabled', !(cfg.antinuke_enabled !== false));
      if (v === 'toggle_revert') DB.setConfigField(gid, 'antinuke_revert', !(cfg.antinuke_revert !== false));
      await interaction.update(buildAntinukeMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'fltab') {
      const tab = interaction.values?.[0] || 'filters';
      await interaction.update(buildFilterMenu(interaction.guild, uid, cfg, tab, 0)).catch(() => {});
      return true;
    }
    if (action === 'tplpick') {
      const key = interaction.values?.[0];
      const tpl = getGuildTemplates(gid)[key];
      if (!tpl) return true;
      const targetCh = (tpl.channelId && interaction.guild.channels.cache.get(tpl.channelId)) || interaction.channel;
      const payload = buildTemplateMessagePayload(tpl, interaction.guild, targetCh, interaction.user, { allowPings: isOwnerOrAdmin(interaction.member, cfg) });
      await targetCh.send(payload).catch(() => {});
      await replyV2(interaction, v2Notice(`${check}   sent template **${tpl.name}** in <#${targetCh.id}>.`), { ephemeral: true });
      return true;
    }
    if (action === 'igncat') {
      const cat = interaction.values?.[0] || 'leveling';
      await interaction.update(buildIgnoresMenu(interaction.guild, uid, cfg, cat)).catch(() => {});
      return true;
    }
  }

  if (interaction.isChannelSelectMenu()) {
    if (action === 'anlogch') {
      DB.setConfigField(gid, 'antinuke_log_channel_id', interaction.values?.[0] || undefined);
      await interaction.update(buildAntinukeMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'arlogch') {
      DB.setConfigField(gid, 'antiraid_log_channel_id', interaction.values?.[0] || undefined);
      await interaction.update(buildAntiraidMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'flexchs') {
      DB.setConfigField(gid, 'filter_exempt_channels', interaction.values || []);
      await interaction.update(buildFilterMenu(interaction.guild, uid, DB.getConfig(gid), 'exemptions', 0)).catch(() => {});
      return true;
    }
    if (action === 'lvlchpick') {
      DB.setConfigField(gid, 'level_channel_id', interaction.values?.[0] || undefined);
      await interaction.update(buildLevelsMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'welchpick') {
      DB.setConfigField(gid, 'welcome_channel_id', interaction.values?.[0] || undefined);
      await interaction.update(buildWelcomeMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'ignchs') {
      const cat = parts[3] || 'leveling';
      const ignored = DB.getIgnoredChannels(gid);
      for (const oldId of (ignored[cat] || [])) DB.setCategoryIgnored(gid, cat, oldId, false);
      for (const newId of (interaction.values || [])) DB.setCategoryIgnored(gid, cat, newId, true);
      await interaction.update(buildIgnoresMenu(interaction.guild, uid, DB.getConfig(gid), cat)).catch(() => {});
      return true;
    }
  }

  if (interaction.isRoleSelectMenu()) {
    if (action === 'flexroles') {
      DB.setConfigField(gid, 'filter_exempt_roles', (interaction.values || []).filter(id => id !== gid));
      await interaction.update(buildFilterMenu(interaction.guild, uid, DB.getConfig(gid), 'exemptions', 0)).catch(() => {});
      return true;
    }
    if (action === 'fprolepick') {
      if (!isOwner(interaction.user.id) && interaction.user.id !== interaction.guild.ownerId) {
        await replyV2(interaction, v2Notice(`${cross}   Server Owner or Bot Owner only.`), { ephemeral: true });
        return true;
      }
      const roleId = interaction.values?.[0];
      if (!roleId || roleId === gid) return true;
      const curPerms = new Set(cfg.fake_permissions?.[roleId] || []);
      const modal = new ModalBuilder().setCustomId(`zsub:mfprole:${uid}:${roleId}`).setTitle('Role Fake Permissions');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Permissions (select all for this role)').setStringSelectMenuComponent(
          new StringSelectMenuBuilder().setCustomId('perms').setMinValues(0).setMaxValues(Object.keys(FAKE_PERM_DEFS).length).addOptions(
            Object.entries(FAKE_PERM_DEFS).map(([k, m]) => ({
              label: m.label, value: k, description: m.desc.slice(0, 100), default: curPerms.has(k),
            }))
          )
        )
      );
      await interaction.showModal(modal);
      return true;
    }
  }

  if (interaction.isUserSelectMenu()) {
    if (action === 'flexusers') {
      DB.setConfigField(gid, 'filter_exempt_users', interaction.values || []);
      await interaction.update(buildFilterMenu(interaction.guild, uid, DB.getConfig(gid), 'exemptions', 0)).catch(() => {});
      return true;
    }
  }

  // Buttons
  if (interaction.isButton()) {
    if (action === 'antog') {
      if (!isOwner(interaction.user.id) && interaction.user.id !== interaction.guild.ownerId) {
        await replyV2(interaction, v2Notice(`${cross}   Server Owner or Bot Owner only.`), { ephemeral: true });
        return true;
      }
      const field = parts[3];
      DB.setConfigField(gid, field, !(cfg[field] !== false));
      await interaction.update(buildAntinukeMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'anwl') {
      await interaction.update(bm().buildPaginatedListMenu(interaction.guild, uid, cfg, 'antinuke', 0)).catch(() => {});
      return true;
    }
    if (action === 'anroles') {
      await interaction.update(bm().buildPaginatedListMenu(interaction.guild, uid, cfg, 'antinuke_roles', 0)).catch(() => {});
      return true;
    }
    if (action === 'anlog') {
      const chSel = new ChannelSelectMenuBuilder().setCustomId(`zsub:anlogch:${uid}`).setPlaceholder('Pick Antinuke Alert Log Channel...').setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);
      await interaction.reply({ ...v2Payload([v2Container([v2Text('**Antinuke Alert Log Channel**'), new ActionRowBuilder().addComponents(chSel).toJSON()], getEmbedColor(cfg))], { guildId: gid }), ephemeral: true }).catch(() => {});
      return true;
    }
    if (action === 'anmodal') {
      const an = getAntiNukeSettings(cfg);
      const modal = new ModalBuilder().setCustomId(`zsub:manmodal:${uid}`).setTitle('Antinuke Core Rules');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Status').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('enabled').addOptions(
          { label: 'On (Active)', value: 'on', default: an.enabled },
          { label: 'Off (Paused)', value: 'off', default: !an.enabled },
        )),
        new LabelBuilder().setLabel('Punishment').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('punishment').addOptions(
          { label: 'Strip Dangerous Roles', value: 'strip', default: an.punishment === 'strip' },
          { label: 'Jail', value: 'jail', default: an.punishment === 'jail' },
          { label: 'Kick', value: 'kick', default: an.punishment === 'kick' },
          { label: 'Ban', value: 'ban', default: an.punishment === 'ban' },
        )),
        new LabelBuilder().setLabel('Action Threshold (2-20)').setTextInputComponent(new TextInputBuilder().setCustomId('threshold').setStyle(TextInputStyle.Short).setValue(String(an.threshold))),
        new LabelBuilder().setLabel('Detection Window Seconds (5-120)').setTextInputComponent(new TextInputBuilder().setCustomId('window').setStyle(TextInputStyle.Short).setValue(String(Math.round(an.windowMs / 1000))))
      );
      await interaction.showModal(modal);
      return true;
    }

    if (action === 'arnow') {
      if (isAntiRaidActive(gid)) await deactivateRaidMode(interaction.guild, 'Ended from Antiraid menu', interaction.user.id);
      else await activateRaidMode(interaction.guild, { reason: 'Started from Antiraid menu', triggeredBy: interaction.user.id });
      await interaction.update(buildAntiraidMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'artog') {
      const field = parts[3];
      const next = field === 'antiraid_dm_owner' ? !(cfg.antiraid_dm_owner !== false) : !Boolean(cfg[field]);
      DB.setConfigField(gid, field, next);
      await interaction.update(buildAntiraidMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'arwl') {
      await interaction.update(bm().buildPaginatedListMenu(interaction.guild, uid, cfg, 'antiraid', 0)).catch(() => {});
      return true;
    }
    if (action === 'arlog') {
      const chSel = new ChannelSelectMenuBuilder().setCustomId(`zsub:arlogch:${uid}`).setPlaceholder('Pick Antiraid Alert Channel...').setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);
      await interaction.reply({ ...v2Payload([v2Container([v2Text('**Antiraid Alert Channel**'), new ActionRowBuilder().addComponents(chSel).toJSON()], getEmbedColor(cfg))], { guildId: gid }), ephemeral: true }).catch(() => {});
      return true;
    }
    if (action === 'armass') {
      const ar = getAntiRaidSettings(cfg);
      const modal = new ModalBuilder().setCustomId(`zsub:marmass:${uid}`).setTitle('Mass Joins');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Status').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('enabled').addOptions(
          { label: 'On', value: 'on', default: ar.enabled },
          { label: 'Off', value: 'off', default: !ar.enabled },
        )),
        new LabelBuilder().setLabel('Punishment').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('punishment').addOptions(
          { label: 'No Punishment (Alert / Log Only)', value: 'none', default: ar.punishment === 'none' },
          { label: 'Kick Raiders', value: 'kick', default: ar.punishment === 'kick' },
          { label: 'Ban Raiders', value: 'ban', default: ar.punishment === 'ban' },
          { label: 'Lockdown Public Channels', value: 'lockdown', default: ar.punishment === 'lockdown' },
        )),
        new LabelBuilder().setLabel('Joins Threshold (3-100, e.g. 15)').setTextInputComponent(new TextInputBuilder().setCustomId('threshold').setStyle(TextInputStyle.Short).setValue(String(ar.threshold))),
        new LabelBuilder().setLabel('Window Seconds (3-120)').setTextInputComponent(new TextInputBuilder().setCustomId('window').setStyle(TextInputStyle.Short).setValue(String(Math.round(ar.windowMs / 1000)))),
        new LabelBuilder().setLabel('Raid Mode Duration (e.g. 3m, 10m)').setTextInputComponent(new TextInputBuilder().setCustomId('duration').setStyle(TextInputStyle.Short).setRequired(false).setValue(fmtDuration(ar.raidDurationMs)))
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'arage') {
      const ar = getAntiRaidSettings(cfg);
      const modal = new ModalBuilder().setCustomId(`zsub:marage:${uid}`).setTitle('New Accounts Gate');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Minimum Account Age in Days (0 = Off)').setTextInputComponent(new TextInputBuilder().setCustomId('days').setStyle(TextInputStyle.Short).setValue(String(ar.minAccountAgeDays))),
        new LabelBuilder().setLabel('Punishment').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('age_action').addOptions(
          { label: 'No Punishment (Alert Only)', value: 'none', default: ar.newAccountAction === 'none' },
          { label: 'Kick', value: 'kick', default: ar.newAccountAction === 'kick' },
          { label: 'Ban', value: 'ban', default: ar.newAccountAction === 'ban' },
        ))
      );
      await interaction.showModal(modal);
      return true;
    }

    if (action === 'flpg') {
      const page = parseInt(parts[3] || '0', 10) || 0;
      await interaction.update(buildFilterMenu(interaction.guild, uid, cfg, 'filters', page)).catch(() => {});
      return true;
    }
    if (action === 'fltog') {
      const field = parts[3];
      const tab = parts[4] || 'filters';
      const page = parseInt(parts[5] || '0', 10) || 0;
      const cur = (field === 'filter_enabled' || field === 'filter_ignore_staff' || field === 'filter_notify_chat')
        ? (cfg[field] !== false)
        : Boolean(cfg[field]);
      DB.setConfigField(gid, field, !cur);
      await interaction.update(buildFilterMenu(interaction.guild, uid, DB.getConfig(gid), tab, page)).catch(() => {});
      return true;
    }
    if (action === 'flclearwords') {
      DB.setConfigField(gid, 'filter_words', []);
      await interaction.update(buildFilterMenu(interaction.guild, uid, DB.getConfig(gid), 'lists', 0)).catch(() => {});
      return true;
    }
    if (action === 'fledit') {
      const fKey = parts[3];
      const page = parseInt(parts[4] || '0', 10) || 0;
      const item = FILTER_ITEMS.find(x => x.key === fKey);
      if (!item) return true;
      const s = getFilterSettings(cfg);
      const isOn = { scam: s.scamEnabled, words: s.wordsEnabled, invites: s.invitesEnabled, links: s.linksEnabled, spam: s.spamEnabled, caps: s.capsEnabled, mentions: s.mentionsEnabled, emojis: s.emojisEnabled }[fKey];
      const modal = new ModalBuilder().setCustomId(`zsub:mfledit:${uid}:${fKey}:${page}`).setTitle(`Edit ${item.name}`);
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Status').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('enabled').addOptions(
          { label: 'On', value: 'on', default: Boolean(isOn) },
          { label: 'Off', value: 'off', default: !Boolean(isOn) },
        )),
        new LabelBuilder().setLabel('Default Action').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('action').addOptions(
          { label: 'Delete Only', value: 'delete', default: s.action === 'delete' },
          { label: 'Warn', value: 'warn', default: s.action === 'warn' },
          { label: 'Mute', value: 'mute', default: s.action === 'mute' },
          { label: 'Jail', value: 'jail', default: s.action === 'jail' },
          { label: 'Kick', value: 'kick', default: s.action === 'kick' },
          { label: 'Ban', value: 'ban', default: s.action === 'ban' },
        ))
      );
      if (fKey === 'words') {
        modal.addLabelComponents(new LabelBuilder().setLabel('Blocked Words (comma separated)').setTextInputComponent(new TextInputBuilder().setCustomId('extra').setStyle(TextInputStyle.Paragraph).setRequired(false).setValue(s.words.join(', '))));
      } else if (fKey === 'spam') {
        modal.addLabelComponents(new LabelBuilder().setLabel('Messages Count Threshold (3-30)').setTextInputComponent(new TextInputBuilder().setCustomId('extra').setStyle(TextInputStyle.Short).setValue(String(s.spamCount))));
      } else if (fKey === 'caps') {
        modal.addLabelComponents(new LabelBuilder().setLabel('Caps Percent Threshold (40-100)').setTextInputComponent(new TextInputBuilder().setCustomId('extra').setStyle(TextInputStyle.Short).setValue(String(s.capsPercent))));
      } else if (fKey === 'mentions') {
        modal.addLabelComponents(new LabelBuilder().setLabel('Mentions Limit (2-50)').setTextInputComponent(new TextInputBuilder().setCustomId('extra').setStyle(TextInputStyle.Short).setValue(String(s.mentionsLimit))));
      } else if (fKey === 'emojis') {
        modal.addLabelComponents(new LabelBuilder().setLabel('Emoji Limit (3-50)').setTextInputComponent(new TextInputBuilder().setCustomId('extra').setStyle(TextInputStyle.Short).setValue(String(s.emojisLimit))));
      }
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'fllists') {
      const s = getFilterSettings(cfg);
      const modal = new ModalBuilder().setCustomId(`zsub:mfllists:${uid}`).setTitle('Allowed Domains & Invites');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Allowed Domains (comma separated)').setTextInputComponent(new TextInputBuilder().setCustomId('domains').setStyle(TextInputStyle.Paragraph).setRequired(false).setValue(s.allowedDomains.join(', '))),
        new LabelBuilder().setLabel('Allowed Invite Codes (comma separated)').setTextInputComponent(new TextInputBuilder().setCustomId('invites').setStyle(TextInputStyle.Paragraph).setRequired(false).setValue(s.allowedInvites.join(', ')))
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'flactmodal') {
      const s = getFilterSettings(cfg);
      const modal = new ModalBuilder().setCustomId(`zsub:mflact:${uid}`).setTitle('Filter Actions & Escalation');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Default Action').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('action').addOptions(
          { label: 'Delete', value: 'delete', default: s.action === 'delete' },
          { label: 'Warn', value: 'warn', default: s.action === 'warn' },
          { label: 'Mute', value: 'mute', default: s.action === 'mute' },
          { label: 'Jail', value: 'jail', default: s.action === 'jail' },
          { label: 'Kick', value: 'kick', default: s.action === 'kick' },
          { label: 'Ban', value: 'ban', default: s.action === 'ban' },
        )),
        new LabelBuilder().setLabel('Mute Duration (e.g. 10m, 1h)').setTextInputComponent(new TextInputBuilder().setCustomId('mute_dur').setStyle(TextInputStyle.Short).setValue(fmtDuration(s.muteDurationMs))),
        new LabelBuilder().setLabel('Repeat Strikes Threshold (0 = Off)').setTextInputComponent(new TextInputBuilder().setCustomId('strikes').setStyle(TextInputStyle.Short).setValue(String(s.strikeThreshold))),
        new LabelBuilder().setLabel('Repeat Strikes Punishment').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('strike_action').addOptions(
          { label: 'Warn', value: 'warn', default: s.strikeAction === 'warn' },
          { label: 'Mute', value: 'mute', default: s.strikeAction === 'mute' },
          { label: 'Jail', value: 'jail', default: s.strikeAction === 'jail' },
          { label: 'Kick', value: 'kick', default: s.strikeAction === 'kick' },
          { label: 'Ban', value: 'ban', default: s.strikeAction === 'ban' },
        ))
      );
      await interaction.showModal(modal);
      return true;
    }

    if (action === 'fpuserbtn') {
      const modal = new ModalBuilder().setCustomId(`zsub:mfpuser:${uid}`).setTitle('User Fake Permissions');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Select User').setUserSelectMenuComponent(new UserSelectMenuBuilder().setCustomId('user').setRequired(true).setMaxValues(1)),
        new LabelBuilder().setLabel('Select Fake Permissions').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('perms').setMinValues(0).setMaxValues(Object.keys(FAKE_PERM_DEFS).length).addOptions(
          Object.entries(FAKE_PERM_DEFS).map(([k, m]) => ({ label: m.label, value: k, description: m.desc.slice(0, 100) }))
        ))
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'fpcatalog') {
      const { buildFakePermCatalog } = require('./fakePerms');
      await replyV2(interaction, buildFakePermCatalog(cfg), { ephemeral: true });
      return true;
    }
    if (action === 'openaccess') {
      await interaction.update(buildCommandAccessMenu(interaction.guild, uid, cfg)).catch(() => {});
      return true;
    }
    if (action === 'accedit') {
      const cmdKey = parts[3];
      const modal = new ModalBuilder().setCustomId(`zsub:maccedit:${uid}:${cmdKey}`).setTitle(`Access: ${GRANTABLE_COMMANDS[cmdKey]?.label || cmdKey}`);
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Allowed Roles (empty = clear overrides)').setRoleSelectMenuComponent(new RoleSelectMenuBuilder().setCustomId('roles').setRequired(false).setMinValues(0).setMaxValues(10))
      );
      await interaction.showModal(modal);
      return true;
    }

    if (action === 'lvltog') {
      const field = parts[3];
      const next = !(cfg[field] !== false);
      DB.setConfigField(gid, field, next);
      if (field === 'level_enabled') {
        const { syncGuildSlashCommands } = require('../commands/slash');
        await syncGuildSlashCommands(interaction.guild, interaction.client).catch(() => {});
      }
      await interaction.update(buildLevelsMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'lvlchclear') {
      DB.setConfigField(gid, 'level_channel_id', undefined);
      await interaction.update(buildLevelsMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'lvlmodal') {
      const s = getLevelSettings(cfg);
      const modal = new ModalBuilder().setCustomId(`zsub:mlvlxp:${uid}`).setTitle('Leveling XP Rates');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('XP per Message').setTextInputComponent(new TextInputBuilder().setCustomId('msg_xp').setStyle(TextInputStyle.Short).setValue(String(s.msgXp))),
        new LabelBuilder().setLabel('XP per 5-Min Voice').setTextInputComponent(new TextInputBuilder().setCustomId('vc_xp').setStyle(TextInputStyle.Short).setValue(String(s.vcXp))),
        new LabelBuilder().setLabel('Message Cooldown (Seconds)').setTextInputComponent(new TextInputBuilder().setCustomId('cd_sec').setStyle(TextInputStyle.Short).setValue(String(Math.round(s.cooldownMs / 1000))))
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'lvlroles') {
      const page = parseInt(parts[3] || '0', 10) || 0;
      await interaction.update(buildLevelRolesMenu(interaction.guild, uid, cfg, page)).catch(() => {});
      return true;
    }
    if (action === 'lvlign') {
      await interaction.update(bm().buildPaginatedListMenu(interaction.guild, uid, cfg, 'level_ignored_users', 0)).catch(() => {});
      return true;
    }
    if (action === 'lvlroleadd') {
      const modal = new ModalBuilder().setCustomId(`zsub:mlvlroleadd:${uid}`).setTitle('Add Level Role Reward');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Target Level (1-100)').setTextInputComponent(new TextInputBuilder().setCustomId('level').setStyle(TextInputStyle.Short).setValue('5')),
        new LabelBuilder().setLabel('Reward Role').setRoleSelectMenuComponent(new RoleSelectMenuBuilder().setCustomId('role').setRequired(true).setMaxValues(1))
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'lvlrolerm') {
      const entries = Object.entries(getLevelRoleMap(cfg)).sort((a, b) => Number(a[0]) - Number(b[0]));
      const modal = new ModalBuilder().setCustomId(`zsub:mlvlrolerm:${uid}`).setTitle('Remove Level Role');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Select Reward(s) to Remove').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('levels').setMinValues(1).setMaxValues(Math.min(25, entries.length)).addOptions(
          entries.slice(0, 25).map(([lvl, rid]) => ({ label: `Level ${lvl} — @${interaction.guild.roles.cache.get(rid)?.name || rid}`, value: lvl }))
        ))
      );
      await interaction.showModal(modal);
      return true;
    }

    if (action === 'weltog') {
      const field = parts[3];
      DB.setConfigField(gid, field, !(cfg[field] !== false));
      await interaction.update(buildWelcomeMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'welchclear') {
      DB.setConfigField(gid, 'welcome_channel_id', undefined);
      await interaction.update(buildWelcomeMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'weljr') {
      await interaction.update(bm().buildPaginatedListMenu(interaction.guild, uid, cfg, 'joinroles', 0)).catch(() => {});
      return true;
    }
    if (action === 'welmodal') {
      const modal = new ModalBuilder().setCustomId(`zsub:mwelmodal:${uid}`).setTitle('Welcome Message');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Auto-Delete When Member Leaves').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('delete_mode').addOptions(
          { label: 'Within 24 Hours (Default)', value: '24h', default: !cfg.welcome_delete_mode || cfg.welcome_delete_mode === '24h' },
          { label: 'Within 7 Days', value: '7d', default: cfg.welcome_delete_mode === '7d' },
          { label: 'Always Delete on Leave', value: 'always', default: cfg.welcome_delete_mode === 'always' },
          { label: 'Off (Never Auto-Delete)', value: 'off', default: cfg.welcome_delete_mode === 'off' },
        )),
        new LabelBuilder().setLabel('Quick Ping Role (optional)').setRoleSelectMenuComponent(new RoleSelectMenuBuilder().setCustomId('ping_role').setRequired(false).setMaxValues(1)),
        new LabelBuilder().setLabel('Message / Embed / V2 JSON ({user.mention} {server.name})').setTextInputComponent(new TextInputBuilder().setCustomId('script').setStyle(TextInputStyle.Paragraph).setRequired(false).setPlaceholder('Leave empty to keep current'))
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'weltest') {
      const payload = buildWelcomePayload(interaction.guild, interaction.member, { isTest: true });
      await interaction.reply({ ...payload, ephemeral: true }).catch(() => {});
      return true;
    }
    if (action === 'welreset') {
      DB.setConfigField(gid, 'welcome_custom_json', undefined);
      await interaction.update(buildWelcomeMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }

    if (action === 'tplpg') {
      const page = parseInt(parts[3] || '0', 10) || 0;
      await interaction.update(buildTemplatesMenu(interaction.guild, uid, cfg, page)).catch(() => {});
      return true;
    }
    if (action === 'tpladd') {
      const modal = new ModalBuilder().setCustomId(`zsub:mtpladd:${uid}`).setTitle('Save Embed / V2 Template');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Template Name').setTextInputComponent(new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setPlaceholder('e.g. rules')),
        new LabelBuilder().setLabel('Target Channel (optional)').setChannelSelectMenuComponent(new ChannelSelectMenuBuilder().setCustomId('channel').setRequired(false).setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)),
        new LabelBuilder().setLabel('Embed or Components V2 JSON').setTextInputComponent(new TextInputBuilder().setCustomId('json').setStyle(TextInputStyle.Paragraph).setPlaceholder('{"embeds":[...]} or Discohook JSON'))
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'tplrm') {
      const list = Object.values(getGuildTemplates(gid));
      const modal = new ModalBuilder().setCustomId(`zsub:mtplrm:${uid}`).setTitle('Delete Template(s)');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Select Template(s)').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('keys').setMinValues(1).setMaxValues(Math.min(25, list.length)).addOptions(
          list.slice(0, 25).map(t => ({ label: t.name, value: t.key }))
        ))
      );
      await interaction.showModal(modal);
      return true;
    }
  }

  return true;
}

module.exports = {
  buildAntinukeMenu,
  buildAntiraidMenu,
  buildFilterMenu,
  buildFakePermsMenu,
  buildCommandAccessMenu,
  buildLevelsMenu,
  buildLevelRolesMenu,
  buildWelcomeMenu,
  buildTemplatesMenu,
  buildIgnoresMenu,
  handleBleedSubMenuInteraction,
};
