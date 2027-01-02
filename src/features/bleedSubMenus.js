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
  fmtDuration, parseDuration, getEmoji, getEmbedColor,
  isOwner, isOwnerOrAdmin, GRANTABLE_COMMANDS,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2Separator, v2Section, v2Notice, v2Payload, replyV2,
} = require('../v2');
const { getAntiNukeSettings } = require('./antiNuke');
const { getAntiRaidSettings, isAntiRaidActive, activateRaidMode, deactivateRaidMode } = require('./antiRaid');
const { getFilterSettings } = require('./filters');
const { FAKE_PERM_DEFS, mutateTargetFakePerms } = require('./fakePerms');
const { getLevelSettings, getLevelRoleMap, backfillLevelRoles } = require('./leveling');
const { getGuildTemplates, parseTemplateInput, saveGuildTemplate, buildTemplateMessagePayload, deleteGuildTemplate } = require('./templates');
const { buildWelcomePayload } = require('./welcome');

function bm() {
  return require('./bleedMenus');
}

function cap(s) {
  return String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1);
}

// ── 1. Antinuke (exact docs.bleed.bot layout) ───────────────────
function buildAntinukeMenu(guild, userId, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const an = getAntiNukeSettings(cfg);
  const { makeEditButton, makeToggleButton, makeViewButton, makeBackButton } = bm();
  const onIc = getEmoji(cfg, 'toggleOn');
  const offIc = getEmoji(cfg, 'toggleOff');
  const shield = getEmoji(cfg, 'modShield');
  const secs = Math.round(an.windowMs / 1000);
  const st = an.enabled ? onIc : offIc;

  const modSelect = new StringSelectMenuBuilder()
    .setCustomId(`zsub:anmod:${userId}`)
    .setPlaceholder('Edit antinuke rules...')
    .addOptions([
      { label: 'Core Threshold & Punishment', value: 'core', description: `${an.threshold} actions in ${secs}s · Punishment: ${cap(an.punishment)}` },
      { label: 'Toggle Master Protection', value: 'toggle_enabled', description: `Currently ${an.enabled ? 'On' : 'Off'}` },
      { label: 'Toggle Auto-Revert Changes', value: 'toggle_revert', description: `Currently ${an.revert ? 'On' : 'Off'}` },
    ]);

  const inner = [
    v2Section([
      `${shield} **Antinuke**`,
      `-# ${an.threshold} actions in ${secs}s · ${cap(an.punishment)}`,
    ], makeToggleButton(cfg, `zsub:antog:${userId}:antinuke_enabled`, an.enabled)),
    v2Separator(true, 1),
    v2Text(
      `**Modules**\n` +
      `${st} Mass Bans   ${st} Mass Kicks   ${st} Role Deletes\n` +
      `${st} Channel Deletes   ${st} Dangerous Perms`
    ),
    new ActionRowBuilder().addComponents(modSelect).toJSON(),
    v2Separator(true, 1),
    v2Section([`${an.revert ? onIc : offIc} **Auto-Revert Nuke Changes**`], makeToggleButton(cfg, `zsub:antog:${userId}:antinuke_revert`, an.revert)),
    v2Section([`${an.dmOwner ? onIc : offIc} **DM Server Owner on Alert**`], makeToggleButton(cfg, `zsub:antog:${userId}:antinuke_dm_owner`, an.dmOwner)),
    v2Section([`**Whitelist:** ${an.whitelistIds.length} member(s), ${an.whitelistRoles.length} role(s)`], makeViewButton(`zsub:anwl:${userId}`)),
    v2Section([`**Whitelist Roles:** ${an.whitelistRoles.length} role(s)`], makeViewButton(`zsub:anroles:${userId}`)),
    v2Section([`**Mod Log:** ${an.logChannelId ? `<#${an.logChannelId}>` : 'Actions Log'}`], makeEditButton(cfg, `zsub:anlog:${userId}`)),
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(makeBackButton(`zmenu:back:${userId}:security`)).toJSON(),
  ];

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 2. Antiraid (exact docs.bleed.bot layout) ───────────────────
function buildAntiraidMenu(guild, userId, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const ar = getAntiRaidSettings(cfg);
  const active = isAntiRaidActive(guild.id);
  const { makeEditButton, makeToggleButton, makeViewButton, makeBackButton } = bm();
  const onIc = getEmoji(cfg, 'toggleOn');
  const offIc = getEmoji(cfg, 'toggleOff');
  const arIc = getEmoji(cfg, 'antiraidIcon');
  const secs = Math.round(ar.windowMs / 1000);

  const inner = [
    v2Section([
      `${arIc} **Antiraid**`,
      active ? `-# Raid Mode Active · ${cap(ar.punishment)}` : '-# Mass-join and new-account protection',
    ], new ButtonBuilder()
      .setCustomId(`zsub:arnow:${userId}`)
      .setLabel(active ? 'End Raid Mode' : 'Start Raid Mode')
      .setStyle(active ? ButtonStyle.Danger : ButtonStyle.Secondary)
      .toJSON()),
    v2Separator(true, 1),
    v2Section([
      `${ar.enabled ? onIc : offIc} **Mass Joins:** ${cap(ar.punishment)}`,
      `-# ${ar.threshold} joins in ${secs}s · Duration: ${fmtDuration(ar.raidDurationMs)}`,
    ], makeEditButton(cfg, `zsub:armass:${userId}`)),
    v2Section([
      `${ar.minAccountAgeDays > 0 ? onIc : offIc} **New Accounts:** ${ar.minAccountAgeDays > 0 ? cap(ar.newAccountAction) : 'Off'}`,
      `-# ${ar.minAccountAgeDays > 0 ? `Under ${ar.minAccountAgeDays} day(s) old` : 'Age gate disabled'}`,
    ], makeEditButton(cfg, `zsub:arage:${userId}`)),
    v2Section([
      `${ar.kickNoAvatar ? onIc : offIc} **Default Avatars:** ${ar.kickNoAvatar ? cap(ar.newAccountAction) : 'Off'}`,
    ], makeToggleButton(cfg, `zsub:artog:${userId}:antiraid_no_avatar`, ar.kickNoAvatar)),
    v2Section([
      `${ar.dmOwner ? onIc : offIc} **DM Owner on Alert**`,
    ], makeToggleButton(cfg, `zsub:artog:${userId}:antiraid_dm_owner`, ar.dmOwner)),
    v2Separator(true, 1),
    v2Section([`**Whitelist:** ${ar.whitelistIds.length} user(s)`], makeViewButton(`zsub:arwl:${userId}`)),
    v2Section([`**Mod Log:** ${ar.logChannelId ? `<#${ar.logChannelId}>` : 'Actions Log'}`], makeEditButton(cfg, `zsub:arlog:${userId}`)),
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(makeBackButton(`zmenu:back:${userId}:security`)).toJSON(),
  ];

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 3. Auto-mod / Filters (exact docs.bleed.bot layout) ─────────
const FILTER_ITEMS = [
  { key: 'scam',     field: 'filter_scam_enabled',     name: 'Scam & Phishing', desc: (s) => `Action: ${cap(s.action)} · Lookalike links and Nitro bait` },
  { key: 'words',    field: 'filter_words_enabled',    name: 'Blocked Words',   desc: (s) => `Action: ${cap(s.action)} · ${s.words.length} term(s)` },
  { key: 'invites',  field: 'filter_invites_enabled',  name: 'Discord Invites', desc: (s) => `Action: ${cap(s.action)} · ${s.allowedInvites.length} allowed` },
  { key: 'links',    field: 'filter_links_enabled',    name: 'External Links',  desc: (s) => `Action: ${cap(s.action)} · ${s.allowedDomains.length} allowed domain(s)` },
  { key: 'spam',     field: 'filter_spam_enabled',     name: 'Anti-Spam',       desc: (s) => `Threshold: ${s.spamCount} msgs in ${fmtDuration(s.spamWindowMs)}` },
  { key: 'caps',     field: 'filter_caps_enabled',     name: 'Caps Lock',       desc: (s) => `Threshold: ${s.capsPercent}% uppercase (min ${s.capsMinLen})` },
  { key: 'mentions', field: 'filter_mentions_enabled', name: 'Mass Mentions',   desc: (s) => `Threshold: ${s.mentionsLimit} mentions` },
  { key: 'emojis',   field: 'filter_emojis_enabled',   name: 'Emoji Spam',      desc: (s) => `Threshold: ${s.emojisLimit} emojis` },
];

function buildFilterMenu(guild, userId, cfg = null, tab = 'filters', page = 0) {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const s = getFilterSettings(cfg);
  const { makeEditButton, makeToggleButton, makeBackButton, makeArrowButton } = bm();
  const onIc = getEmoji(cfg, 'toggleOn');
  const offIc = getEmoji(cfg, 'toggleOff');
  const filterIc = getEmoji(cfg, 'filterIcon');

  const tabSelect = new StringSelectMenuBuilder()
    .setCustomId(`zsub:fltab:${userId}`)
    .setPlaceholder('Select filter view...')
    .addOptions([
      { label: 'Filters',           value: 'filters',    description: 'Turn filters on or off and edit thresholds', default: tab === 'filters' },
      { label: 'Words & Lists',     value: 'lists',      description: 'Manage blocked words, allowed domains and invites', default: tab === 'lists' },
      { label: 'Actions & Strikes', value: 'actions',    description: 'Punishment, mute duration and strike escalation', default: tab === 'actions' },
      { label: 'Exemptions',        value: 'exemptions', description: 'Exempt roles, users and channels', default: tab === 'exemptions' },
    ]);

  const inner = [
    v2Section([
      `${filterIc} **Auto-mod**`,
      `-# Action: ${cap(s.action)} · Staff Ignore: ${s.ignoreStaff ? 'On' : 'Off'}`,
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

    inner.push(
      v2Separator(true, 1),
      new ActionRowBuilder().addComponents(
        makeArrowButton(cfg, `zsub:flpg:${userId}:${Math.max(0, safePage - 1)}`, false, safePage === 0),
        new ButtonBuilder().setCustomId(`zsub:flnoop:${userId}`).setLabel(`${safePage + 1}/${totalPages}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
        makeArrowButton(cfg, `zsub:flpg:${userId}:${Math.min(totalPages - 1, safePage + 1)}`, true, safePage >= totalPages - 1),
        makeBackButton(`zmenu:back:${userId}:security`),
      ).toJSON()
    );
  } else if (tab === 'lists') {
    inner.push(
      v2Section([
        `**Blocked Words:** ${s.words.length}`,
        `-# ${s.words.length ? s.words.slice(0, 12).join(', ') + (s.words.length > 12 ? ` (+${s.words.length - 12})` : '') : 'None'}`,
      ], makeEditButton(cfg, `zsub:fledit:${userId}:words:0`)),
      v2Section([
        `**Allowed Domains & Invites:** ${s.allowedDomains.length} domains, ${s.allowedInvites.length} invites`,
        `-# Domains: ${s.allowedDomains.length ? s.allowedDomains.slice(0, 6).join(', ') : 'None'}`,
      ], makeEditButton(cfg, `zsub:fllists:${userId}`)),
      v2Separator(true, 1),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`zsub:flclearwords:${userId}`).setLabel('Clear Words').setStyle(ButtonStyle.Secondary).setDisabled(!s.words.length),
        makeBackButton(`zmenu:back:${userId}:security`),
      ).toJSON()
    );
  } else if (tab === 'actions') {
    inner.push(
      v2Section([
        `**Default Action:** ${cap(s.action)} (Mute: ${fmtDuration(s.muteDurationMs)})`,
        `-# Strikes: ${s.strikeThreshold > 0 ? `${s.strikeThreshold} in ${fmtDuration(s.strikeWindowMs)} → ${cap(s.strikeAction)}` : 'Off'}`,
      ], makeEditButton(cfg, `zsub:flactmodal:${userId}`)),
      v2Section([`${s.ignoreStaff ? onIc : offIc} **Ignore Staff & Mods**`], makeToggleButton(cfg, `zsub:fltog:${userId}:filter_ignore_staff:actions:0`, s.ignoreStaff)),
      v2Section([`${s.notifyChat ? onIc : offIc} **Chat Warning Notice**`], makeToggleButton(cfg, `zsub:fltog:${userId}:filter_notify_chat:actions:0`, s.notifyChat)),
      v2Separator(true, 1),
      new ActionRowBuilder().addComponents(makeBackButton(`zmenu:back:${userId}:security`)).toJSON()
    );
  } else {
    inner.push(
      v2Section([`**Exempt Roles:** ${s.exemptRoles.length ? s.exemptRoles.map(id => `<@&${id}>`).join(' ') : 'None'}`], makeEditButton(cfg, `zsub:flexmod:${userId}:roles`)),
      v2Section([`**Exempt Users:** ${s.exemptUsers.length ? s.exemptUsers.map(id => `<@${id}>`).join(' ') : 'None'}`], makeEditButton(cfg, `zsub:flexmod:${userId}:users`)),
      v2Section([`**Exempt Channels:** ${s.exemptChannels.length ? s.exemptChannels.map(id => `<#${id}>`).join(' ') : 'None'}`], makeEditButton(cfg, `zsub:flexmod:${userId}:channels`)),
      v2Separator(true, 1),
      new ActionRowBuilder().addComponents(makeBackButton(`zmenu:back:${userId}:security`)).toJSON()
    );
  }

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 4. Fake Permissions & Command Access ────────────────────────
function buildFakePermsMenu(guild, userId, cfg = null, page = 0) {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const { numBadge, makeBackButton, makeArrowButton } = bm();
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
    ? slice.map((e, idx) => `${numBadge(cfg, idx + 1)} ${e.kind === 'role' ? `<@&${e.id}>` : `<@${e.id}>`} — ${e.arr.join(', ')}`).join('\n')
    : 'No fake permissions assigned yet.';

  const rolePick = new RoleSelectMenuBuilder()
    .setCustomId(`zsub:fprolepick:${userId}`)
    .setPlaceholder('Select a role to edit permissions...');

  const inner = [
    v2Text(`${keyIc} **Fake Permissions**\n-# ${entries.length} target(s) · Bot-only moderation permissions`),
    v2Separator(true, 1),
    v2Text(listText),
    new ActionRowBuilder().addComponents(rolePick).toJSON(),
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(
      makeArrowButton(cfg, `zsub:fppg:${userId}:${Math.max(0, safePage - 1)}`, false, safePage === 0),
      new ButtonBuilder().setCustomId(`zsub:fpuserbtn:${userId}`).setLabel('Edit User').setStyle(ButtonStyle.Secondary),
      makeBackButton(`zmenu:back:${userId}:moderation`),
      new ButtonBuilder().setCustomId(`zsub:fpcatalog:${userId}`).setLabel('Permissions').setStyle(ButtonStyle.Secondary),
      makeArrowButton(cfg, `zsub:fppg:${userId}:${Math.min(totalPages - 1, safePage + 1)}`, true, safePage >= totalPages - 1),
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
    v2Text(`${keyIc} **Command Access**\n-# Role overrides for utility commands`),
    v2Separator(true, 1),
  ];

  for (const [k, meta] of Object.entries(GRANTABLE_COMMANDS)) {
    const roles = Array.isArray(map[k]) ? map[k] : [];
    inner.push(v2Section([
      `**${meta.label}:** ${roles.length ? roles.map(id => `<@&${id}>`).join(' ') : 'Default'}`,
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

// ── 5. Levels & Rewards (exact docs.bleed.bot layout) ───────────
function buildLevelsMenu(guild, userId, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const s = getLevelSettings(cfg);
  const roleMap = getLevelRoleMap(cfg);
  const roleCount = Object.keys(roleMap).length;
  const ignoredCount = Array.isArray(cfg.level_ignored_users) ? cfg.level_ignored_users.length : 0;
  const { makeEditButton, makeToggleButton, makeViewButton, makeBackButton } = bm();
  const onIc = getEmoji(cfg, 'toggleOn');
  const offIc = getEmoji(cfg, 'toggleOff');
  const crown = getEmoji(cfg, 'crown');

  const inner = [
    v2Section([
      `${crown} **Levels**`,
      `-# Text + ${s.vcIntervalMin}-minute Voice Channel XP`,
    ], makeToggleButton(cfg, `zsub:lvltog:${userId}:level_enabled`, s.enabled)),
    v2Separator(true, 1),
    v2Section([
      `${cfg.level_channel_id ? onIc : offIc} **Level Up Messages:** ${cfg.level_channel_id ? `<#${cfg.level_channel_id}>` : 'Off'}`,
    ], makeEditButton(cfg, `zsub:lvlchedit:${userId}`)),
    v2Section([
      `${s.voiceEnabled ? onIc : offIc} **Voice Leveling:** Every ${s.vcIntervalMin}m in VC`,
    ], makeToggleButton(cfg, `zsub:lvltog:${userId}:level_voice_enabled`, s.voiceEnabled)),
    v2Section([
      `**XP Rate:** ${s.msgXp} Chat · ${s.vcXp} VC`,
      `-# Cooldown: ${Math.round(s.cooldownMs / 1000)}s`,
    ], makeEditButton(cfg, `zsub:lvlmodal:${userId}`)),
    v2Section([`**No XP Users:** ${ignoredCount}`], makeViewButton(`zsub:lvlign:${userId}`)),
    v2Separator(true, 1),
    v2Section([`**Level Roles:** ${roleCount}`], makeViewButton(`zsub:lvlroles:${userId}:0`)),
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
  const { numBadge, makeBackButton, makeArrowButton } = bm();
  const crown = getEmoji(cfg, 'crown');
  const entries = Object.entries(getLevelRoleMap(cfg)).sort((a, b) => Number(a[0]) - Number(b[0]));
  const perPage = 5;
  const totalPages = Math.max(1, Math.ceil(entries.length / perPage));
  const safePage = Math.max(0, Math.min(totalPages - 1, page));
  const slice = entries.slice(safePage * perPage, safePage * perPage + perPage);

  const listText = slice.length
    ? slice.map(([lvl, rid], i) => `${numBadge(cfg, i + 1)} Level ${lvl} → <@&${rid}>`).join('\n')
    : 'There are no level role rewards configured yet.';

  const inner = [
    v2Text(`${crown} **Level Role Rewards**\n-# ${entries.length}/100 roles${totalPages > 1 ? ` · Page ${safePage + 1}/${totalPages}` : ''}`),
    v2Separator(true, 1),
    v2Text(listText),
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(
      makeArrowButton(cfg, `zsub:lvlroles:${userId}:${Math.max(0, safePage - 1)}`, false, safePage === 0),
      new ButtonBuilder().setCustomId(`zsub:lvlroleadd:${userId}`).setLabel('Add').setStyle(ButtonStyle.Secondary),
      makeBackButton(`zmenu:back:${userId}:leveling`),
      new ButtonBuilder().setCustomId(`zsub:lvlrolerm:${userId}`).setLabel('Remove').setStyle(ButtonStyle.Secondary).setDisabled(!entries.length),
      makeArrowButton(cfg, `zsub:lvlroles:${userId}:${Math.min(totalPages - 1, safePage + 1)}`, true, safePage >= totalPages - 1),
    ).toJSON(),
  ];

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 6. Welcome, Templates & Channel Ignores (compact Bleed cards) ─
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

  const inner = [
    v2Section([
      `${sp} **Welcome Messages**`,
      `-# Leave Delete: ${delMode}`,
    ], makeToggleButton(cfg, `zsub:weltog:${userId}:welcome_enabled`, wOn)),
    v2Separator(true, 1),
    v2Section([`${chId ? onIc : offIc} **Channel:** ${chId ? `<#${chId}>` : 'Off'}`], makeEditButton(cfg, `zsub:welchedit:${userId}`)),
    v2Section([
      `${cfg.welcome_custom_json ? onIc : offIc} **Message / Script:** ${cfg.welcome_custom_json ? 'Custom' : 'Default'}`,
    ], makeEditButton(cfg, `zsub:welmodal:${userId}`)),
    v2Section([`${waitOnb ? onIc : offIc} **Wait for Onboarding**`], makeToggleButton(cfg, `zsub:weltog:${userId}:welcome_wait_onboarding`, waitOnb)),
    v2Section([`**Auto Join Roles:** ${joinCount}`], makeViewButton(`zsub:weljr:${userId}`)),
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`zsub:weltest:${userId}`).setLabel('Preview').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`zsub:welreset:${userId}`).setLabel('Reset').setStyle(ButtonStyle.Secondary).setDisabled(!cfg.welcome_custom_json),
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
  const { numBadge, makeBackButton, makeArrowButton } = bm();
  const scr = getEmoji(cfg, 'scroll');
  const list = Object.values(getGuildTemplates(guild.id)).sort((a, b) => a.name.localeCompare(b.name));
  const perPage = 5;
  const totalPages = Math.max(1, Math.ceil(list.length / perPage));
  const safePage = Math.max(0, Math.min(totalPages - 1, page));
  const slice = list.slice(safePage * perPage, safePage * perPage + perPage);

  const body = slice.length
    ? slice.map((t, i) => `${numBadge(cfg, i + 1)} **${t.name}**${t.channelId ? ` → <#${t.channelId}>` : ''}`).join('\n')
    : 'There are no templates saved yet.';

  const inner = [
    v2Text(`${scr} **Templates**\n-# ${list.length} saved${totalPages > 1 ? ` · Page ${safePage + 1}/${totalPages}` : ''}`),
    v2Separator(true, 1),
    v2Text(body),
  ];

  if (list.length) {
    const pick = new StringSelectMenuBuilder()
      .setCustomId(`zsub:tplpick:${userId}`)
      .setPlaceholder('Send a template...')
      .addOptions(list.slice(0, 25).map(t => ({
        label: t.name.slice(0, 100),
        value: t.key,
        description: t.channelId ? `Post to #${guild.channels.cache.get(t.channelId)?.name || t.channelId}` : 'Post in current channel',
      })));
    inner.push(new ActionRowBuilder().addComponents(pick).toJSON());
  }

  inner.push(
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(
      makeArrowButton(cfg, `zsub:tplpg:${userId}:${Math.max(0, safePage - 1)}`, false, safePage === 0),
      new ButtonBuilder().setCustomId(`zsub:tpladd:${userId}`).setLabel('Add').setStyle(ButtonStyle.Secondary),
      makeBackButton(`zmenu:back:${userId}:community`),
      new ButtonBuilder().setCustomId(`zsub:tplrm:${userId}`).setLabel('Remove').setStyle(ButtonStyle.Secondary).setDisabled(!list.length),
      makeArrowButton(cfg, `zsub:tplpg:${userId}:${Math.min(totalPages - 1, safePage + 1)}`, true, safePage >= totalPages - 1),
    ).toJSON()
  );

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

function buildIgnoresMenu(guild, userId, cfg = null, category = 'leveling') {
  cfg = cfg || DB.getConfig(guild.id) || {};
  const { makeEditButton, makeBackButton } = bm();
  const info = getEmoji(cfg, 'modInfo');
  const ignored = DB.getIgnoredChannels(guild.id);

  const inner = [
    v2Text(`${info} **Channel Ignores**\n-# Exclude channels from tracking`),
    v2Separator(true, 1),
  ];

  for (const [k, meta] of Object.entries(IGNORE_CATEGORIES)) {
    const ids = ignored[k] || [];
    inner.push(v2Section([
      `**${meta.label}:** ${ids.length ? ids.map(id => `<#${id}>`).join(' ') : 'None'}`,
    ], makeEditButton(cfg, `zsub:ignmodal:${userId}:${k}`)));
  }

  inner.push(
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(makeBackButton(`zmenu:back:${userId}:community`)).toJSON()
  );

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

// ── 7. Sub-Menu Router (`zsub:`) ────────────────────────────────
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
    if (action === 'manlog') {
      DB.setConfigField(gid, 'antinuke_log_channel_id', interaction.fields.getSelectedChannels('channel', false)?.first()?.id || undefined);
      await interaction.update(buildAntinukeMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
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
      await interaction.update(buildAntiraidMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'marage') {
      const days = Math.max(0, Math.min(365, parseInt(interaction.fields.getTextInputValue('days'), 10) || 0));
      const act = interaction.fields.getStringSelectValues('age_action')?.[0] || 'kick';
      DB.setConfigField(gid, 'antiraid_min_age_days', days);
      DB.setConfigField(gid, 'antiraid_age_action', act);
      await interaction.update(buildAntiraidMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'marlog') {
      DB.setConfigField(gid, 'antiraid_log_channel_id', interaction.fields.getSelectedChannels('channel', false)?.first()?.id || undefined);
      await interaction.update(buildAntiraidMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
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
        DB.setConfigField(gid, 'filter_words', [...new Set(raw.split(/[,\n]+/).map(w => w.trim().toLowerCase()).filter(Boolean))]);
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
      await interaction.update(buildFilterMenu(interaction.guild, uid, DB.getConfig(gid), 'filters', page)).catch(() => {});
      return true;
    }
    if (action === 'mfllists') {
      const domRaw = interaction.fields.getTextInputValue('domains') || '';
      const invRaw = interaction.fields.getTextInputValue('invites') || '';
      DB.setConfigField(gid, 'filter_allowed_domains', [...new Set(domRaw.split(/[,\n]+/).map(s => s.trim().toLowerCase()).filter(Boolean))]);
      DB.setConfigField(gid, 'filter_allowed_invites', [...new Set(invRaw.split(/[,\n]+/).map(s => s.trim()).filter(Boolean))]);
      await interaction.update(buildFilterMenu(interaction.guild, uid, DB.getConfig(gid), 'lists', 0)).catch(() => {});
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
      await interaction.update(buildFilterMenu(interaction.guild, uid, DB.getConfig(gid), 'actions', 0)).catch(() => {});
      return true;
    }
    if (action === 'mflex') {
      const kind = parts[3];
      if (kind === 'roles') DB.setConfigField(gid, 'filter_exempt_roles', (interaction.fields.getSelectedRoles('vals', false)?.map(r => r.id) || []).filter(id => id !== gid));
      if (kind === 'users') DB.setConfigField(gid, 'filter_exempt_users', interaction.fields.getSelectedUsers('vals', false)?.map(u => u.id) || []);
      if (kind === 'channels') DB.setConfigField(gid, 'filter_exempt_channels', interaction.fields.getSelectedChannels('vals', false)?.map(c => c.id) || []);
      await interaction.update(buildFilterMenu(interaction.guild, uid, DB.getConfig(gid), 'exemptions', 0)).catch(() => {});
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
      await interaction.update(buildFakePermsMenu(interaction.guild, uid, DB.getConfig(gid), 0)).catch(() => {});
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
      await interaction.update(buildFakePermsMenu(interaction.guild, uid, DB.getConfig(gid), 0)).catch(() => {});
      return true;
    }
    if (action === 'maccedit') {
      const cmdKey = parts[3];
      const roleIds = interaction.fields.getSelectedRoles('roles', false)?.map(r => r.id).filter(id => id !== gid) || [];
      const curMap = { ...(cfg.command_access || {}) };
      if (roleIds.length) curMap[cmdKey] = roleIds;
      else delete curMap[cmdKey];
      DB.setConfigField(gid, 'command_access', curMap);
      await interaction.update(buildCommandAccessMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'mlvlch') {
      DB.setConfigField(gid, 'level_channel_id', interaction.fields.getSelectedChannels('channel', false)?.first()?.id || undefined);
      await interaction.update(buildLevelsMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'mlvlxp') {
      const msgXp = Math.max(1, Math.min(500, parseInt(interaction.fields.getTextInputValue('msg_xp'), 10) || 20));
      const vcXp = Math.max(1, Math.min(1000, parseInt(interaction.fields.getTextInputValue('vc_xp'), 10) || 50));
      const cdSec = Math.max(5, Math.min(300, parseInt(interaction.fields.getTextInputValue('cd_sec'), 10) || 45));
      DB.setConfigField(gid, 'level_msg_xp', msgXp);
      DB.setConfigField(gid, 'level_vc_xp', vcXp);
      DB.setConfigField(gid, 'level_cooldown_ms', cdSec * 1000);
      await interaction.update(buildLevelsMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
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
      await interaction.update(buildLevelRolesMenu(interaction.guild, uid, DB.getConfig(gid), 0)).catch(() => {});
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
      await interaction.update(buildLevelRolesMenu(interaction.guild, uid, DB.getConfig(gid), 0)).catch(() => {});
      return true;
    }
    if (action === 'mwelch') {
      DB.setConfigField(gid, 'welcome_channel_id', interaction.fields.getSelectedChannels('channel', false)?.first()?.id || undefined);
      await interaction.update(buildWelcomeMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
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
        if (!parsed.ok) { await replyV2(interaction, v2Notice(`${cross}   ${parsed.error}`), { ephemeral: true }); return true; }
        DB.setConfigField(gid, 'welcome_custom_json', parsed.spec);
      }
      await interaction.update(buildWelcomeMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'mtpladd') {
      const nameRaw = (interaction.fields.getTextInputValue('name') || '').trim();
      const chId = interaction.fields.getSelectedChannels('channel', false)?.first()?.id || null;
      const rawJson = (interaction.fields.getTextInputValue('json') || '').trim();
      const key = nameRaw.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
      const parsed = parseTemplateInput(rawJson, gid, { allowPlainFallback: true });
      if (!key || !parsed.ok) { await replyV2(interaction, v2Notice(`${cross}   ${parsed.error || 'invalid template name.'}`), { ephemeral: true }); return true; }
      saveGuildTemplate(gid, key, {
        key, name: nameRaw, mode: parsed.spec.mode, channelId: chId,
        data: parsed.spec, createdBy: interaction.user.id, updatedAt: Date.now(),
      });
      await interaction.update(buildTemplatesMenu(interaction.guild, uid, DB.getConfig(gid), 0)).catch(() => {});
      return true;
    }
    if (action === 'mtplrm') {
      const keys = interaction.fields.getStringSelectValues('keys') || [];
      for (const k of keys) deleteGuildTemplate(gid, k);
      await interaction.update(buildTemplatesMenu(interaction.guild, uid, DB.getConfig(gid), 0)).catch(() => {});
      return true;
    }
    if (action === 'mign') {
      const cat = parts[3] || 'leveling';
      const ignored = DB.getIgnoredChannels(gid);
      const nextChs = interaction.fields.getSelectedChannels('channels', false)?.map(c => c.id) || [];
      for (const oldId of (ignored[cat] || [])) DB.setCategoryIgnored(gid, cat, oldId, false);
      for (const newId of nextChs) DB.setCategoryIgnored(gid, cat, newId, true);
      await interaction.update(buildIgnoresMenu(interaction.guild, uid, DB.getConfig(gid), cat)).catch(() => {});
      return true;
    }
    return true;
  }

  if (uid && uid !== interaction.user.id) {
    await replyV2(interaction, v2Notice(`${cross}   open this menu yourself to make changes.`), { ephemeral: true });
    return true;
  }

  if (interaction.isStringSelectMenu()) {
    if (action === 'anmod') {
      const v = interaction.values?.[0];
      if (v === 'core') {
        return handleBleedSubMenuInteraction({ ...interaction, customId: `zsub:anmodal:${uid}`, isStringSelectMenu: () => false, isButton: () => true });
      }
      if (v === 'toggle_enabled') DB.setConfigField(gid, 'antinuke_enabled', !(cfg.antinuke_enabled !== false));
      if (v === 'toggle_revert') DB.setConfigField(gid, 'antinuke_revert', !(cfg.antinuke_revert !== false));
      await interaction.update(buildAntinukeMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'fltab') {
      await interaction.update(buildFilterMenu(interaction.guild, uid, cfg, interaction.values?.[0] || 'filters', 0)).catch(() => {});
      return true;
    }
    if (action === 'tplpick') {
      const tpl = getGuildTemplates(gid)[interaction.values?.[0]];
      if (!tpl) return true;
      const targetCh = (tpl.channelId && interaction.guild.channels.cache.get(tpl.channelId)) || interaction.channel;
      await targetCh.send(buildTemplateMessagePayload(tpl, interaction.guild, targetCh, interaction.user, { allowPings: isOwnerOrAdmin(interaction.member, cfg) })).catch(() => {});
      await replyV2(interaction, v2Notice(`${check}   sent template **${tpl.name}** in <#${targetCh.id}>.`), { ephemeral: true });
      return true;
    }
  }

  if (interaction.isRoleSelectMenu()) {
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
        new LabelBuilder().setLabel('Permissions').setStringSelectMenuComponent(
          new StringSelectMenuBuilder().setCustomId('perms').setMinValues(0).setMaxValues(Object.keys(FAKE_PERM_DEFS).length).addOptions(
            Object.entries(FAKE_PERM_DEFS).map(([k, m]) => ({ label: m.label, value: k, description: m.desc.slice(0, 100), default: curPerms.has(k) }))
          )
        )
      );
      await interaction.showModal(modal);
      return true;
    }
  }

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
    if (action === 'anwl') { await interaction.update(bm().buildPaginatedListMenu(interaction.guild, uid, cfg, 'antinuke', 0)).catch(() => {}); return true; }
    if (action === 'anroles') { await interaction.update(bm().buildPaginatedListMenu(interaction.guild, uid, cfg, 'antinuke_roles', 0)).catch(() => {}); return true; }
    if (action === 'anlog') {
      const modal = new ModalBuilder().setCustomId(`zsub:manlog:${uid}`).setTitle('Antinuke Alert Channel');
      modal.addLabelComponents(new LabelBuilder().setLabel('Channel (empty = default Actions Log)').setChannelSelectMenuComponent(
        new ChannelSelectMenuBuilder().setCustomId('channel').setRequired(false).setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
      ));
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'anmodal') {
      const an = getAntiNukeSettings(cfg);
      const modal = new ModalBuilder().setCustomId(`zsub:manmodal:${uid}`).setTitle('Antinuke Core Rules');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Status').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('enabled').addOptions(
          { label: 'On', value: 'on', default: an.enabled },
          { label: 'Off', value: 'off', default: !an.enabled },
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
    if (action === 'arwl') { await interaction.update(bm().buildPaginatedListMenu(interaction.guild, uid, cfg, 'antiraid', 0)).catch(() => {}); return true; }
    if (action === 'arlog') {
      const modal = new ModalBuilder().setCustomId(`zsub:marlog:${uid}`).setTitle('Antiraid Log Channel');
      modal.addLabelComponents(new LabelBuilder().setLabel('Channel (empty = default Actions Log)').setChannelSelectMenuComponent(
        new ChannelSelectMenuBuilder().setCustomId('channel').setRequired(false).setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
      ));
      await interaction.showModal(modal);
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
          { label: 'No Punishment (Alert Only)', value: 'none', default: ar.punishment === 'none' },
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

    if (action === 'flpg') { await interaction.update(buildFilterMenu(interaction.guild, uid, cfg, 'filters', parseInt(parts[3] || '0', 10) || 0)).catch(() => {}); return true; }
    if (action === 'fltog') {
      const field = parts[3];
      const cur = (field === 'filter_enabled' || field === 'filter_ignore_staff' || field === 'filter_notify_chat') ? (cfg[field] !== false) : Boolean(cfg[field]);
      DB.setConfigField(gid, field, !cur);
      await interaction.update(buildFilterMenu(interaction.guild, uid, DB.getConfig(gid), parts[4] || 'filters', parseInt(parts[5] || '0', 10) || 0)).catch(() => {});
      return true;
    }
    if (action === 'flclearwords') { DB.setConfigField(gid, 'filter_words', []); await interaction.update(buildFilterMenu(interaction.guild, uid, DB.getConfig(gid), 'lists', 0)).catch(() => {}); return true; }
    if (action === 'flexmod') {
      const kind = parts[3];
      const modal = new ModalBuilder().setCustomId(`zsub:mflex:${uid}:${kind}`).setTitle(`Exempt ${cap(kind)}`);
      const picker = kind === 'roles'
        ? new RoleSelectMenuBuilder().setCustomId('vals').setRequired(false).setMinValues(0).setMaxValues(10)
        : kind === 'users'
          ? new UserSelectMenuBuilder().setCustomId('vals').setRequired(false).setMinValues(0).setMaxValues(10)
          : new ChannelSelectMenuBuilder().setCustomId('vals').setRequired(false).setMinValues(0).setMaxValues(10);
      modal.addLabelComponents(new LabelBuilder().setLabel(`Select ${kind} (replaces list)`)[kind === 'roles' ? 'setRoleSelectMenuComponent' : kind === 'users' ? 'setUserSelectMenuComponent' : 'setChannelSelectMenuComponent'](picker));
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'fledit') {
      const fKey = parts[3];
      const page = parseInt(parts[4] || '0', 10) || 0;
      const item = FILTER_ITEMS.find(x => x.key === fKey);
      if (!item) return true;
      const s = getFilterSettings(cfg);
      const isOn = { scam: s.scamEnabled, words: s.wordsEnabled, invites: s.invitesEnabled, links: s.linksEnabled, spam: s.spamEnabled, caps: s.capsEnabled, mentions: s.mentionsEnabled, emojis: s.emojisEnabled }[fKey];
      const modal = new ModalBuilder().setCustomId(`zsub:mfledit:${uid}:${fKey}:${page}`).setTitle(item.name);
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Status').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('enabled').addOptions(
          { label: 'On', value: 'on', default: Boolean(isOn) },
          { label: 'Off', value: 'off', default: !Boolean(isOn) },
        )),
        new LabelBuilder().setLabel('Action').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('action').addOptions(
          { label: 'Delete', value: 'delete', default: s.action === 'delete' },
          { label: 'Warn', value: 'warn', default: s.action === 'warn' },
          { label: 'Mute', value: 'mute', default: s.action === 'mute' },
          { label: 'Jail', value: 'jail', default: s.action === 'jail' },
          { label: 'Kick', value: 'kick', default: s.action === 'kick' },
          { label: 'Ban', value: 'ban', default: s.action === 'ban' },
        ))
      );
      if (fKey === 'words') modal.addLabelComponents(new LabelBuilder().setLabel('Blocked Words (comma separated)').setTextInputComponent(new TextInputBuilder().setCustomId('extra').setStyle(TextInputStyle.Paragraph).setRequired(false).setValue(s.words.join(', '))));
      else if (fKey === 'spam') modal.addLabelComponents(new LabelBuilder().setLabel('Messages Count (3-30)').setTextInputComponent(new TextInputBuilder().setCustomId('extra').setStyle(TextInputStyle.Short).setValue(String(s.spamCount))));
      else if (fKey === 'caps') modal.addLabelComponents(new LabelBuilder().setLabel('Caps Percent (40-100)').setTextInputComponent(new TextInputBuilder().setCustomId('extra').setStyle(TextInputStyle.Short).setValue(String(s.capsPercent))));
      else if (fKey === 'mentions') modal.addLabelComponents(new LabelBuilder().setLabel('Mentions Limit (2-50)').setTextInputComponent(new TextInputBuilder().setCustomId('extra').setStyle(TextInputStyle.Short).setValue(String(s.mentionsLimit))));
      else if (fKey === 'emojis') modal.addLabelComponents(new LabelBuilder().setLabel('Emoji Limit (3-50)').setTextInputComponent(new TextInputBuilder().setCustomId('extra').setStyle(TextInputStyle.Short).setValue(String(s.emojisLimit))));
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
      const modal = new ModalBuilder().setCustomId(`zsub:mflact:${uid}`).setTitle('Actions & Escalation');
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
        new LabelBuilder().setLabel('Strike Threshold (0 = Off)').setTextInputComponent(new TextInputBuilder().setCustomId('strikes').setStyle(TextInputStyle.Short).setValue(String(s.strikeThreshold))),
        new LabelBuilder().setLabel('Strike Punishment').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('strike_action').addOptions(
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

    if (action === 'fppg') { await interaction.update(buildFakePermsMenu(interaction.guild, uid, cfg, parseInt(parts[3] || '0', 10) || 0)).catch(() => {}); return true; }
    if (action === 'fpuserbtn') {
      const modal = new ModalBuilder().setCustomId(`zsub:mfpuser:${uid}`).setTitle('User Fake Permissions');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('User').setUserSelectMenuComponent(new UserSelectMenuBuilder().setCustomId('user').setRequired(true).setMaxValues(1)),
        new LabelBuilder().setLabel('Permissions').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('perms').setMinValues(0).setMaxValues(Object.keys(FAKE_PERM_DEFS).length).addOptions(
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
    if (action === 'accedit') {
      const cmdKey = parts[3];
      const modal = new ModalBuilder().setCustomId(`zsub:maccedit:${uid}:${cmdKey}`).setTitle(`Access: ${GRANTABLE_COMMANDS[cmdKey]?.label || cmdKey}`);
      modal.addLabelComponents(new LabelBuilder().setLabel('Allowed Roles (empty = clear)').setRoleSelectMenuComponent(new RoleSelectMenuBuilder().setCustomId('roles').setRequired(false).setMinValues(0).setMaxValues(10)));
      await interaction.showModal(modal);
      return true;
    }

    if (action === 'lvltog') {
      const field = parts[3];
      DB.setConfigField(gid, field, !(cfg[field] !== false));
      if (field === 'level_enabled') {
        const { syncGuildSlashCommands } = require('../commands/slash');
        await syncGuildSlashCommands(interaction.guild, interaction.client).catch(() => {});
      }
      await interaction.update(buildLevelsMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {});
      return true;
    }
    if (action === 'lvlchedit') {
      const modal = new ModalBuilder().setCustomId(`zsub:mlvlch:${uid}`).setTitle('Level Up Channel');
      modal.addLabelComponents(new LabelBuilder().setLabel('Channel (empty = disable)').setChannelSelectMenuComponent(
        new ChannelSelectMenuBuilder().setCustomId('channel').setRequired(false).setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
      ));
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'lvlmodal') {
      const s = getLevelSettings(cfg);
      const modal = new ModalBuilder().setCustomId(`zsub:mlvlxp:${uid}`).setTitle('XP Rates');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('XP per Message').setTextInputComponent(new TextInputBuilder().setCustomId('msg_xp').setStyle(TextInputStyle.Short).setValue(String(s.msgXp))),
        new LabelBuilder().setLabel('XP per 5-Min Voice').setTextInputComponent(new TextInputBuilder().setCustomId('vc_xp').setStyle(TextInputStyle.Short).setValue(String(s.vcXp))),
        new LabelBuilder().setLabel('Message Cooldown (Seconds)').setTextInputComponent(new TextInputBuilder().setCustomId('cd_sec').setStyle(TextInputStyle.Short).setValue(String(Math.round(s.cooldownMs / 1000))))
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'lvlroles') { await interaction.update(buildLevelRolesMenu(interaction.guild, uid, cfg, parseInt(parts[3] || '0', 10) || 0)).catch(() => {}); return true; }
    if (action === 'lvlign') { await interaction.update(bm().buildPaginatedListMenu(interaction.guild, uid, cfg, 'level_ignored_users', 0)).catch(() => {}); return true; }
    if (action === 'lvlroleadd') {
      const modal = new ModalBuilder().setCustomId(`zsub:mlvlroleadd:${uid}`).setTitle('Add Level Role');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Level (1-100)').setTextInputComponent(new TextInputBuilder().setCustomId('level').setStyle(TextInputStyle.Short).setValue('5')),
        new LabelBuilder().setLabel('Role').setRoleSelectMenuComponent(new RoleSelectMenuBuilder().setCustomId('role').setRequired(true).setMaxValues(1))
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'lvlrolerm') {
      const entries = Object.entries(getLevelRoleMap(cfg)).sort((a, b) => Number(a[0]) - Number(b[0]));
      const modal = new ModalBuilder().setCustomId(`zsub:mlvlrolerm:${uid}`).setTitle('Remove Level Role');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Select Role Reward(s)').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('levels').setMinValues(1).setMaxValues(Math.min(25, entries.length)).addOptions(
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
    if (action === 'welchedit') {
      const modal = new ModalBuilder().setCustomId(`zsub:mwelch:${uid}`).setTitle('Welcome Channel');
      modal.addLabelComponents(new LabelBuilder().setLabel('Channel (empty = disable)').setChannelSelectMenuComponent(
        new ChannelSelectMenuBuilder().setCustomId('channel').setRequired(false).setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
      ));
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'weljr') { await interaction.update(bm().buildPaginatedListMenu(interaction.guild, uid, cfg, 'joinroles', 0)).catch(() => {}); return true; }
    if (action === 'welmodal') {
      const modal = new ModalBuilder().setCustomId(`zsub:mwelmodal:${uid}`).setTitle('Welcome Message');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Delete on Leave').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('delete_mode').addOptions(
          { label: 'Within 24 Hours', value: '24h', default: !cfg.welcome_delete_mode || cfg.welcome_delete_mode === '24h' },
          { label: 'Within 7 Days', value: '7d', default: cfg.welcome_delete_mode === '7d' },
          { label: 'Always Delete on Leave', value: 'always', default: cfg.welcome_delete_mode === 'always' },
          { label: 'Off', value: 'off', default: cfg.welcome_delete_mode === 'off' },
        )),
        new LabelBuilder().setLabel('Ping Role (optional)').setRoleSelectMenuComponent(new RoleSelectMenuBuilder().setCustomId('ping_role').setRequired(false).setMaxValues(1)),
        new LabelBuilder().setLabel('Message / Embed / V2 JSON ({user.mention} {server.name})').setTextInputComponent(new TextInputBuilder().setCustomId('script').setStyle(TextInputStyle.Paragraph).setRequired(false))
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'weltest') { await interaction.reply({ ...buildWelcomePayload(interaction.guild, interaction.member, { isTest: true }), ephemeral: true }).catch(() => {}); return true; }
    if (action === 'welreset') { DB.setConfigField(gid, 'welcome_custom_json', undefined); await interaction.update(buildWelcomeMenu(interaction.guild, uid, DB.getConfig(gid))).catch(() => {}); return true; }

    if (action === 'tplpg') { await interaction.update(buildTemplatesMenu(interaction.guild, uid, cfg, parseInt(parts[3] || '0', 10) || 0)).catch(() => {}); return true; }
    if (action === 'tpladd') {
      const modal = new ModalBuilder().setCustomId(`zsub:mtpladd:${uid}`).setTitle('Save Template');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Template Name').setTextInputComponent(new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setPlaceholder('rules')),
        new LabelBuilder().setLabel('Target Channel (optional)').setChannelSelectMenuComponent(new ChannelSelectMenuBuilder().setCustomId('channel').setRequired(false).setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)),
        new LabelBuilder().setLabel('Embed / Components V2 JSON').setTextInputComponent(new TextInputBuilder().setCustomId('json').setStyle(TextInputStyle.Paragraph))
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
    if (action === 'ignmodal') {
      const cat = parts[3] || 'leveling';
      const meta = IGNORE_CATEGORIES[cat];
      const modal = new ModalBuilder().setCustomId(`zsub:mign:${uid}:${cat}`).setTitle(`Ignore: ${meta?.label || cat}`.slice(0, 45));
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Ignored Channels (replaces list)').setChannelSelectMenuComponent(
          new ChannelSelectMenuBuilder().setCustomId('channels').setRequired(false).setMinValues(0).setMaxValues(15)
        )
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
