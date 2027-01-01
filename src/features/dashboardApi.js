'use strict';

const DB = require('../../db');
const { PREFIX, EMOJIS, IGNORE_CATEGORIES } = require('../constants');
const {
  parseHexColor, formatHexColor, getEmbedColor, applyBotPresence, GRANTABLE_COMMANDS, getPrefix, normalizePrefix,
} = require('../utils');
const {
  STAFF_ACTION_ORDER, STAFF_ACTION_META, getSetupAdminRoleIds, getStaffModActions,
} = require('./moderation');
const { FAKE_PERM_DEFS } = require('./fakePerms');
const { getAntiNukeSettings } = require('./antiNuke');
const {
  getAntiRaidSettings, isAntiRaidActive, activateRaidMode, deactivateRaidMode,
} = require('./antiRaid');
const { getFilterSettings } = require('./filters');
const { getLevelSettings, getLevelRoleMap } = require('./leveling');
const { getGuildTemplates, normalizeTemplateKey, parseTemplateInput, buildTemplateMessagePayload } = require('./templates');
const { buildWelcomePayload } = require('./welcome');
const {
  DISCORD_FONTS, DISCORD_EFFECTS, STYLE_META, getStoredBotProfile, applyGuildBotProfile, resetGuildBotProfile,
} = require('./botCustomize');

function buildFullBotPayload(client, guildId) {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return null;
  const cfg = DB.getConfig(guildId) || {};
  const presence = DB.getBotPresence();
  const antiNuke = getAntiNukeSettings(cfg);
  const antiRaid = getAntiRaidSettings(cfg);
  const filter = getFilterSettings(cfg);
  const level = getLevelSettings(cfg);
  const templatesRaw = getGuildTemplates(guildId);

  const templates = Object.values(templatesRaw).map(t => ({
    key: t.key,
    name: t.name,
    mode: t.mode || 'json',
    channelId: t.channelId || null,
    rawJson: JSON.stringify(t.spec || t, null, 2),
  }));

  const emojiMap = {};
  for (const k of Object.keys(EMOJIS)) {
    emojiMap[k] = cfg?.emojis?.[k] || '';
  }
  const storedBp = getStoredBotProfile(cfg);
  const me = guild.members?.me;

  return {
    appearance: {
      prefix: getPrefix(cfg),
      default_prefix: PREFIX,
      embed_color: formatHexColor(getEmbedColor(cfg)),
      level_enabled: cfg.level_enabled !== false,
      welcome_enabled: cfg.welcome_enabled !== false,
      presence_status: presence.status || 'dnd',
      presence_type: presence.activity_type || 'none',
      presence_text: presence.activity_text || '',
      emojis: emojiMap,
      portal_defaults: EMOJIS,
      bot_profile: {
        ...storedBp,
        live_nick: me?.displayName || storedBp.nick || client.user?.username || 'Zuko',
        live_avatar: me?.avatarURL?.({ size: 256, forceStatic: false }) || storedBp.avatar_url || '',
        live_banner: me?.bannerURL?.({ size: 512, forceStatic: false }) || storedBp.banner_url || '',
        ns_colors_hex: (storedBp.display_name_style?.colors || [0x6B0000, 0xFF5555]).map(formatHexColor).join(', '),
      },
      discord_fonts: DISCORD_FONTS,
      discord_effects: DISCORD_EFFECTS,
      style_catalog: STYLE_META,
    },
    moderation: {
      staff_role_id: cfg.staff_role_id || null,
      mod_role_id: cfg.mod_role_id || null,
      mod_admin_role_id: cfg.mod_admin_role_id || null,
      setup_admin_role_ids: getSetupAdminRoleIds(cfg),
      mod_mute_role_id: cfg.mod_mute_role_id || null,
      mod_jail_role_id: cfg.mod_jail_role_id || null,
      mod_jail_channel_id: cfg.mod_jail_channel_id || null,
      mod_imute_role_id: cfg.mod_imute_role_id || null,
      mod_rmute_role_id: cfg.mod_rmute_role_id || null,
      mod_appeal_channel_id: cfg.mod_appeal_channel_id || null,
      mod_immune_role_ids: Array.isArray(cfg.mod_immune_role_ids) ? cfg.mod_immune_role_ids : [],
      staff_actions: getStaffModActions(cfg),
      appeal_defaults: cfg.mod_appeal_defaults || { warn: false, mute: false, kick: false, ban: false },
      warn_thresholds: Array.isArray(cfg.mod_warn_thresholds) ? cfg.mod_warn_thresholds : [],
      fake_permissions: cfg.fake_permissions && typeof cfg.fake_permissions === 'object' ? cfg.fake_permissions : {},
      fake_user_permissions: cfg.fake_user_permissions && typeof cfg.fake_user_permissions === 'object' ? cfg.fake_user_permissions : {},
      command_access: cfg.command_access && typeof cfg.command_access === 'object' ? cfg.command_access : {},
    },
    security: {
      antinuke: antiNuke,
      antiraid: { ...antiRaid, active_now: isAntiRaidActive(guildId) },
      filter,
    },
    logs: {
      logs_actions_channel_id: cfg.logs_actions_channel_id || null,
      logs_messages_channel_id: cfg.logs_messages_channel_id || null,
      logs_roles_channel_id: cfg.logs_roles_channel_id || null,
      logs_server_channel_id: cfg.logs_server_channel_id || null,
      logs_joins_channel_id: cfg.logs_joins_channel_id || null,
      logs_voice_channel_id: cfg.logs_voice_channel_id || null,
      logs_ignored_role_ids: Array.isArray(cfg.logs_ignored_role_ids) ? cfg.logs_ignored_role_ids : [],
      logs_ignored_user_ids: Array.isArray(cfg.logs_ignored_user_ids) ? cfg.logs_ignored_user_ids : [],
      logs_ignored_users_show_mod_actions: Boolean(cfg.logs_ignored_users_show_mod_actions),
      logs_ignored_user_mod_map: cfg.logs_ignored_user_mod_map && typeof cfg.logs_ignored_user_mod_map === 'object' ? cfg.logs_ignored_user_mod_map : {},
      logs_ignored_users_meta: (Array.isArray(cfg.logs_ignored_user_ids) ? cfg.logs_ignored_user_ids : []).map(uid => {
        const m = guild.members.cache.get(uid);
        const u = m?.user || client.users.cache.get(uid);
        const mapVal = cfg.logs_ignored_user_mod_map?.[uid];
        return {
          id: uid,
          tag: u?.tag || u?.username || uid,
          show_mod_actions: typeof mapVal === 'boolean' ? mapVal : Boolean(cfg.logs_ignored_users_show_mod_actions),
        };
      }),
    },
    welcome: {
      welcome_enabled: cfg.welcome_enabled !== false,
      welcome_channel_id: cfg.welcome_channel_id || null,
      welcome_ping_role_id: cfg.welcome_ping_role_id || null,
      welcome_wait_onboarding: cfg.welcome_wait_onboarding !== false,
      welcome_delete_mode: cfg.welcome_delete_mode || '24h',
      welcome_custom_json_text: cfg.welcome_custom_json ? JSON.stringify(cfg.welcome_custom_json, null, 2) : '',
      join_role_ids: Array.isArray(cfg.join_role_ids) ? cfg.join_role_ids : [],
      join_roles_include_bots: Boolean(cfg.join_roles_include_bots),
      join_roles_wait_screening: cfg.join_roles_wait_screening !== false,
    },
    templates,
    leveling: {
      ...level,
      cooldown_sec: Math.round((level.cooldownMs || 5000) / 1000),
      level_channel_id: cfg.level_channel_id || null,
      level_roles: getLevelRoleMap(cfg),
      level_ignored_users: Array.isArray(cfg.level_ignored_users) ? cfg.level_ignored_users : [],
      ignored_channels: DB.getIgnoredChannels(guildId),
    },
    catalogs: {
      staff_actions: STAFF_ACTION_ORDER.map(k => ({ key: k, ...STAFF_ACTION_META[k] })),
      fake_perms: Object.entries(FAKE_PERM_DEFS).map(([key, meta]) => ({ key, ...meta })),
      grantable_commands: Object.entries(GRANTABLE_COMMANDS).map(([key, meta]) => ({ key, ...meta })),
      ignore_categories: Object.entries(IGNORE_CATEGORIES).map(([key, meta]) => ({ key, ...meta })),
    },
  };
}

function parseIdList(arr) {
  if (Array.isArray(arr)) return [...new Set(arr.map(x => String(x).trim()).filter(x => /^\d{17,20}$/.test(x)))];
  return [...new Set(String(arr || '').split(/[,\s]+/).map(x => x.trim()).filter(x => /^\d{17,20}$/.test(x)))];
}

function parseCsvStrings(raw) {
  if (Array.isArray(raw)) return [...new Set(raw.map(x => String(x).trim()).filter(Boolean))];
  return [...new Set(String(raw || '').split(/[,\n]+/).map(x => x.trim()).filter(Boolean))];
}

async function handleDashboardApiPost(client, guild, pathname, body, actorInfo = {}) {
  const gid = guild.id;
  const isBotOwner = Boolean(actorInfo.isBotOwner);
  const isStrictOwner = Boolean(actorInfo.isStrictOwner);

  if (pathname === '/api/bot/appearance') {
    if (body.action === 'sync_emojis') {
      if (!isBotOwner) {
        return { status: 403, data: { error: 'Only the Bot Owner can sync global application emojis.' } };
      }
      const { syncApplicationEmojis } = require('../commands/slash');
      const res = await syncApplicationEmojis(client);
      return { status: 200, data: { ok: true, ...res } };
    }

    const d = body.data || {};
    const prevCfg = DB.getConfig(gid) || {};
    const prevLvl = prevCfg.level_enabled !== false;

    if (d.prefix !== undefined) {
      const rawPx = String(d.prefix || '').trim();
      if (!rawPx || ['reset', 'default'].includes(rawPx.toLowerCase())) {
        DB.setConfigField(gid, 'prefix', undefined);
      } else {
        const parsedPx = normalizePrefix(rawPx);
        if (!parsedPx.ok) return { status: 400, data: { error: parsedPx.error } };
        DB.setConfigField(gid, 'prefix', parsedPx.prefix);
      }
    }

    if (d.embed_color === 'reset' || d.embed_color === '') {
      DB.setConfigField(gid, 'embed_color', undefined);
    } else if (d.embed_color) {
      const parsed = parseHexColor(d.embed_color);
      if (parsed === null) return { status: 400, data: { error: 'Invalid hex color (use #18191C)' } };
      DB.setConfigField(gid, 'embed_color', parsed);
    }

    if (typeof d.level_enabled === 'boolean') DB.setConfigField(gid, 'level_enabled', d.level_enabled);
    if (typeof d.welcome_enabled === 'boolean') DB.setConfigField(gid, 'welcome_enabled', d.welcome_enabled);

    if (d.emojis && typeof d.emojis === 'object') {
      const clean = {};
      for (const [slot, val] of Object.entries(d.emojis)) {
        if ((slot in EMOJIS) && String(val || '').trim()) {
          clean[slot] = String(val).trim();
        }
      }
      DB.setConfigField(gid, 'emojis', Object.keys(clean).length ? clean : undefined);
    }

    if (isBotOwner && (d.presence_status || d.presence_type || d.presence_text !== undefined)) {
      const savedPres = DB.setBotPresence({
        status: d.presence_status || 'dnd',
        activity_type: d.presence_type || 'none',
        activity_text: String(d.presence_text || '').trim(),
      });
      applyBotPresence(client, savedPres);
    }

    const nextLvl = (DB.getConfig(gid)?.level_enabled) !== false;
    if (prevLvl !== nextLvl) {
      const { syncGuildSlashCommands } = require('../commands/slash');
      await syncGuildSlashCommands(guild, client).catch(() => {});
    }

    return { status: 200, data: { ok: true } };
  }

  if (pathname === '/api/bot/customize') {
    if (body.action === 'reset') {
      const res = await resetGuildBotProfile(guild, { id: actorInfo.uid || 'web', tag: actorInfo.userTag || 'Dashboard Admin' });
      return { status: res.ok ? 200 : 400, data: res.ok ? res : { error: res.error } };
    }
    const d = body.data || {};
    const opts = {};
    if (d.reset_avatar) opts.resetAvatar = true;
    else if (d.avatar_url) opts.avatarUrl = d.avatar_url;
    if (d.reset_banner) opts.resetBanner = true;
    else if (d.banner_url) opts.bannerUrl = d.banner_url;
    if (d.reset_bio) opts.resetBio = true;
    else if (d.bio !== undefined) opts.bio = d.bio;
    if (d.reset_name) opts.resetName = true;
    else {
      if (d.name !== undefined && String(d.name).trim()) opts.name = d.name;
      if (d.unicode_style !== undefined) opts.unicodeStyle = d.unicode_style;
    }
    if (d.reset_name_style) opts.resetNameStyle = true;
    else if (d.name_style && typeof d.name_style === 'object') opts.nameStyle = d.name_style;
    const res = await applyGuildBotProfile(guild, { id: actorInfo.uid || 'web', tag: actorInfo.userTag || 'Dashboard Admin' }, opts);
    return { status: res.ok ? 200 : 400, data: res.ok ? res : { error: res.error } };
  }

  if (pathname === '/api/bot/moderation') {
    const d = body.data || {};
    DB.setConfigField(gid, 'staff_role_id', d.staff_role_id || undefined);
    DB.setConfigField(gid, 'mod_role_id', d.mod_role_id || undefined);
    DB.setConfigField(gid, 'mod_admin_role_id', d.mod_admin_role_id || undefined);
    DB.setConfigField(gid, 'setup_admin_role_ids', Array.isArray(d.setup_admin_role_ids) ? d.setup_admin_role_ids : []);
    DB.setConfigField(gid, 'mod_mute_role_id', d.mod_mute_role_id || undefined);
    DB.setConfigField(gid, 'mod_jail_role_id', d.mod_jail_role_id || undefined);
    DB.setConfigField(gid, 'mod_jail_channel_id', d.mod_jail_channel_id || undefined);
    DB.setConfigField(gid, 'mod_imute_role_id', d.mod_imute_role_id || undefined);
    DB.setConfigField(gid, 'mod_rmute_role_id', d.mod_rmute_role_id || undefined);
    DB.setConfigField(gid, 'mod_appeal_channel_id', d.mod_appeal_channel_id || undefined);
    DB.setConfigField(gid, 'mod_immune_role_ids', Array.isArray(d.mod_immune_role_ids) ? d.mod_immune_role_ids : []);

    if (d.staff_actions && typeof d.staff_actions === 'object') {
      DB.setConfigField(gid, 'mod_staff_actions', d.staff_actions);
    }
    if (d.appeal_defaults && typeof d.appeal_defaults === 'object') {
      DB.setConfigField(gid, 'mod_appeal_defaults', d.appeal_defaults);
    }
    if (Array.isArray(d.warn_thresholds)) {
      const cleaned = d.warn_thresholds
        .map(r => ({
          count: Math.max(1, Math.min(25, Number(r.count) || 1)),
          action: ['mute', 'jail', 'kick', 'ban'].includes(r.action) ? r.action : 'mute',
          ...(r.durationMs ? { durationMs: Number(r.durationMs) } : {}),
        }))
        .sort((a, b) => a.count - b.count);
      DB.setConfigField(gid, 'mod_warn_thresholds', cleaned);
    }
    if (d.fake_permissions && typeof d.fake_permissions === 'object' && isStrictOwner) {
      const cleanFp = {};
      for (const [rid, arr] of Object.entries(d.fake_permissions)) {
        if (Array.isArray(arr) && arr.length) cleanFp[rid] = [...new Set(arr.filter(k => k in FAKE_PERM_DEFS))];
      }
      DB.setConfigField(gid, 'fake_permissions', cleanFp);
    }
    if (d.command_access && typeof d.command_access === 'object') {
      const cleanAcc = {};
      for (const [cmd, arr] of Object.entries(d.command_access)) {
        if (Array.isArray(arr) && arr.length) cleanAcc[cmd] = [...new Set(arr)];
      }
      DB.setConfigField(gid, 'command_access', Object.keys(cleanAcc).length ? cleanAcc : undefined);
    }
    return { status: 200, data: { ok: true } };
  }

  if (pathname === '/api/bot/security') {
    if (body.raidAction === 'activate') {
      await activateRaidMode(guild, {
        reason: 'Manual raid mode toggled from web dashboard',
        punishment: body.punishment || undefined,
        durationMs: 0,
      });
      return { status: 200, data: { ok: true } };
    }
    if (body.raidAction === 'deactivate') {
      await deactivateRaidMode(guild, 'Lifted from web dashboard');
      return { status: 200, data: { ok: true } };
    }

    const d = body.data || {};
    if (isStrictOwner) {
      const an = d.antinuke || {};
      DB.setConfigField(gid, 'antinuke_enabled', Boolean(an.enabled));
      DB.setConfigField(gid, 'antinuke_revert', an.revert !== false);
      DB.setConfigField(gid, 'antinuke_threshold', Math.max(2, Math.min(20, Number(an.threshold) || 3)));
      DB.setConfigField(gid, 'antinuke_window_ms', Math.max(5_000, Math.min(120_000, (Number(an.windowSec) || 15) * 1000)));
      DB.setConfigField(gid, 'antinuke_punishment', ['strip', 'ban', 'kick', 'jail'].includes(an.punishment) ? an.punishment : 'strip');
      DB.setConfigField(gid, 'antinuke_dm_owner', an.dmOwner !== false);
      DB.setConfigField(gid, 'antinuke_log_channel_id', an.logChannelId || undefined);
      DB.setConfigField(gid, 'antinuke_whitelist_ids', parseIdList(an.whitelistIds));
      DB.setConfigField(gid, 'antinuke_whitelist_roles', Array.isArray(an.whitelistRoles) ? an.whitelistRoles : []);
    }

    const ar = d.antiraid || {};
    DB.setConfigField(gid, 'antiraid_enabled', Boolean(ar.enabled));
    DB.setConfigField(gid, 'antiraid_threshold', Math.max(3, Math.min(100, Number(ar.threshold) || 15)));
    DB.setConfigField(gid, 'antiraid_window_ms', Math.max(3_000, Math.min(120_000, (Number(ar.windowSec) || 10) * 1000)));
    DB.setConfigField(gid, 'antiraid_punishment', ['none', 'kick', 'ban', 'lockdown'].includes(ar.punishment) ? ar.punishment : 'kick');
    DB.setConfigField(gid, 'antiraid_duration_ms', Math.max(30_000, Math.min(3_600_000, (Number(ar.durationMin) || 3) * 60_000)));
    DB.setConfigField(gid, 'antiraid_min_age_days', Math.max(0, Math.min(365, Number(ar.minAccountAgeDays) || 0)));
    DB.setConfigField(gid, 'antiraid_age_action', ['none', 'kick', 'ban'].includes(ar.newAccountAction) ? ar.newAccountAction : 'kick');
    DB.setConfigField(gid, 'antiraid_no_avatar', Boolean(ar.kickNoAvatar));
    DB.setConfigField(gid, 'antiraid_dm_owner', ar.dmOwner !== false);
    DB.setConfigField(gid, 'antiraid_log_channel_id', ar.logChannelId || undefined);
    DB.setConfigField(gid, 'antiraid_whitelist_ids', parseIdList(ar.whitelistIds));

    const fl = d.filter || {};
    DB.setConfigField(gid, 'filter_enabled', fl.enabled !== false);
    DB.setConfigField(gid, 'filter_scam_enabled', fl.scamEnabled !== false);
    DB.setConfigField(gid, 'filter_words_enabled', fl.wordsEnabled !== false);
    DB.setConfigField(gid, 'filter_invites_enabled', Boolean(fl.invitesEnabled));
    DB.setConfigField(gid, 'filter_links_enabled', Boolean(fl.linksEnabled));
    DB.setConfigField(gid, 'filter_spam_enabled', Boolean(fl.spamEnabled));
    DB.setConfigField(gid, 'filter_caps_enabled', Boolean(fl.capsEnabled));
    DB.setConfigField(gid, 'filter_mentions_enabled', Boolean(fl.mentionsEnabled));
    DB.setConfigField(gid, 'filter_emojis_enabled', Boolean(fl.emojisEnabled));
    DB.setConfigField(gid, 'filter_ignore_staff', fl.ignoreStaff !== false);
    DB.setConfigField(gid, 'filter_notify_chat', fl.notifyChat !== false);
    DB.setConfigField(gid, 'filter_action', ['delete', 'warn', 'mute', 'jail', 'kick', 'ban'].includes(fl.action) ? fl.action : 'delete');
    DB.setConfigField(gid, 'filter_mute_duration_ms', Math.max(10_000, (Number(fl.muteMin) || 10) * 60_000));
    DB.setConfigField(gid, 'filter_strike_threshold', Math.max(0, Math.min(20, Number(fl.strikeThreshold) ?? 3)));
    DB.setConfigField(gid, 'filter_strike_action', ['warn', 'mute', 'jail', 'kick', 'ban'].includes(fl.strikeAction) ? fl.strikeAction : 'mute');
    DB.setConfigField(gid, 'filter_spam_count', Math.max(3, Math.min(30, Number(fl.spamCount) || 5)));
    DB.setConfigField(gid, 'filter_spam_window_ms', Math.max(2_000, Math.min(60_000, (Number(fl.spamWindowSec) || 5) * 1000)));
    DB.setConfigField(gid, 'filter_caps_percent', Math.max(40, Math.min(100, Number(fl.capsPercent) || 70)));
    DB.setConfigField(gid, 'filter_mentions_limit', Math.max(2, Math.min(50, Number(fl.mentionsLimit) || 5)));
    DB.setConfigField(gid, 'filter_emojis_limit', Math.max(3, Math.min(50, Number(fl.emojisLimit) || 8)));
    DB.setConfigField(gid, 'filter_words', parseCsvStrings(fl.words).map(w => w.toLowerCase()));
    DB.setConfigField(gid, 'filter_allowed_domains', parseCsvStrings(fl.allowedDomains).map(x => x.toLowerCase()));
    DB.setConfigField(gid, 'filter_allowed_invites', parseCsvStrings(fl.allowedInvites));
    DB.setConfigField(gid, 'filter_exempt_roles', Array.isArray(fl.exemptRoles) ? fl.exemptRoles : []);
    DB.setConfigField(gid, 'filter_exempt_users', parseIdList(fl.exemptUsers));
    DB.setConfigField(gid, 'filter_exempt_channels', Array.isArray(fl.exemptChannels) ? fl.exemptChannels : []);

    return { status: 200, data: { ok: true } };
  }

  if (pathname === '/api/bot/logs') {
    const d = body.data || {};
    DB.setConfigField(gid, 'logs_actions_channel_id', d.logs_actions_channel_id || undefined);
    DB.setConfigField(gid, 'logs_messages_channel_id', d.logs_messages_channel_id || undefined);
    DB.setConfigField(gid, 'logs_roles_channel_id', d.logs_roles_channel_id || undefined);
    DB.setConfigField(gid, 'logs_server_channel_id', d.logs_server_channel_id || undefined);
    DB.setConfigField(gid, 'logs_joins_channel_id', d.logs_joins_channel_id || undefined);
    DB.setConfigField(gid, 'logs_voice_channel_id', d.logs_voice_channel_id || undefined);
    DB.setConfigField(gid, 'logs_ignored_role_ids', Array.isArray(d.logs_ignored_role_ids) ? d.logs_ignored_role_ids : []);
    const nextUsers = parseIdList(d.logs_ignored_user_ids);
    DB.setConfigField(gid, 'logs_ignored_user_ids', nextUsers);
    DB.setConfigField(gid, 'logs_ignored_users_show_mod_actions', Boolean(d.logs_ignored_users_show_mod_actions));
    const rawMap = d.logs_ignored_user_mod_map && typeof d.logs_ignored_user_mod_map === 'object' ? d.logs_ignored_user_mod_map : {};
    const prevMap = DB.getConfig(gid)?.logs_ignored_user_mod_map || {};
    const nextMap = {};
    for (const uid of nextUsers) {
      if (typeof rawMap[uid] === 'boolean') nextMap[uid] = rawMap[uid];
      else if (typeof prevMap[uid] === 'boolean') nextMap[uid] = prevMap[uid];
      else nextMap[uid] = Boolean(d.logs_ignored_users_show_mod_actions);
    }
    DB.setConfigField(gid, 'logs_ignored_user_mod_map', nextMap);
    return { status: 200, data: { ok: true } };
  }

  if (pathname === '/api/bot/welcome') {
    if (body.action === 'test') {
      const chId = body.channelId || DB.getConfig(gid)?.welcome_channel_id;
      const ch = chId ? (guild.channels.cache.get(chId) || await guild.channels.fetch(chId).catch(() => null)) : null;
      if (!ch?.isTextBased?.()) return { status: 400, data: { error: 'Pick a valid Welcome or target channel first.' } };
      const targetMember = guild.members.me || [...guild.members.cache.values()][0];
      if (!targetMember) return { status: 400, data: { error: 'No cached member available for preview.' } };
      const payload = buildWelcomePayload(guild, targetMember, { isTest: true });
      const sent = await ch.send(payload).catch(() => null);
      if (!sent) return { status: 400, data: { error: 'Failed posting welcome test — check channel permissions or JSON validity.' } };
      return { status: 200, data: { ok: true, messageId: sent.id } };
    }

    const d = body.data || {};
    DB.setConfigField(gid, 'welcome_enabled', d.welcome_enabled !== false);
    DB.setConfigField(gid, 'welcome_channel_id', d.welcome_channel_id || undefined);
    DB.setConfigField(gid, 'welcome_ping_role_id', d.welcome_ping_role_id || undefined);
    DB.setConfigField(gid, 'welcome_wait_onboarding', d.welcome_wait_onboarding !== false);
    DB.setConfigField(gid, 'welcome_delete_mode', ['24h', '7d', 'always', 'off'].includes(d.welcome_delete_mode) ? d.welcome_delete_mode : '24h');
    DB.setConfigField(gid, 'join_role_ids', Array.isArray(d.join_role_ids) ? d.join_role_ids.slice(0, 10) : []);
    DB.setConfigField(gid, 'join_roles_include_bots', Boolean(d.join_roles_include_bots));
    DB.setConfigField(gid, 'join_roles_wait_screening', d.join_roles_wait_screening !== false);

    const jsonText = String(d.welcome_custom_json_text || '').trim();
    if (!jsonText) {
      DB.setConfigField(gid, 'welcome_custom_json', undefined);
    } else {
      const parsed = parseTemplateInput(jsonText, gid, { allowPlainFallback: false });
      if (!parsed.ok) return { status: 400, data: { error: `Welcome JSON error: ${parsed.error}` } };
      DB.setConfigField(gid, 'welcome_custom_json', parsed.spec);
    }
    return { status: 200, data: { ok: true } };
  }

  if (pathname === '/api/bot/templates') {
    const map = { ...getGuildTemplates(gid) };
    if (body.action === 'delete') {
      delete map[body.key];
      DB.setConfigField(gid, 'templates', Object.keys(map).length ? map : undefined);
      return { status: 200, data: { ok: true } };
    }
    if (body.action === 'send') {
      const tpl = map[body.key];
      if (!tpl) return { status: 404, data: { error: 'Template not found' } };
      const chId = body.channelId || tpl.channelId;
      const ch = chId ? (guild.channels.cache.get(chId) || await guild.channels.fetch(chId).catch(() => null)) : null;
      if (!ch?.isTextBased?.()) return { status: 400, data: { error: 'Select a valid target text channel' } };
      const payload = buildTemplateMessagePayload(tpl, guild, ch, client.user, { allowPings: true });
      const sent = await ch.send(payload).catch(() => null);
      if (!sent) return { status: 400, data: { error: 'Failed posting template to channel' } };
      return { status: 200, data: { ok: true, messageId: sent.id } };
    }
    // save
    const rawName = String(body.name || '').trim();
    const key = normalizeTemplateKey(body.key || rawName);
    if (!key) return { status: 400, data: { error: 'Template name required' } };
    const parsed = parseTemplateInput(String(body.rawJson || ''), gid, { allowPlainFallback: true });
    if (!parsed.ok) return { status: 400, data: { error: parsed.error } };
    const existing = map[key];
    map[key] = {
      key,
      name: rawName || existing?.name || key,
      mode: parsed.spec.mode,
      spec: parsed.spec,
      channelId: body.channelId || null,
      createdBy: existing?.createdBy || client.user.id,
      createdAt: existing?.createdAt || Date.now(),
      updatedAt: Date.now(),
    };
    DB.setConfigField(gid, 'templates', map);
    return { status: 200, data: { ok: true, key } };
  }

  if (pathname === '/api/bot/leveling') {
    const d = body.data || {};
    const prevLvl = (DB.getConfig(gid)?.level_enabled) !== false;
    DB.setConfigField(gid, 'level_enabled', d.enabled !== false);
    DB.setConfigField(gid, 'level_voice_enabled', d.voiceEnabled !== false);
    DB.setConfigField(gid, 'level_channel_id', d.level_channel_id || undefined);
    DB.setConfigField(gid, 'level_msg_xp', Math.max(1, Math.min(1000, Number(d.msgXp) || 20)));
    DB.setConfigField(gid, 'level_cooldown_ms', Math.max(0, Math.min(300_000, (Number(d.cooldown_sec) ?? 5) * 1000)));
    DB.setConfigField(gid, 'level_vc_xp', Math.max(1, Math.min(2000, Number(d.vcXp) || 50)));
    DB.setConfigField(gid, 'level_vc_interval_min', Math.max(1, Math.min(60, Number(d.vcIntervalMin) || 5)));
    DB.setConfigField(gid, 'level_ignore_commands', Boolean(d.ignoreCommands));
    DB.setConfigField(gid, 'level_vc_ignore_self_deaf', d.vcIgnoreSelfDeaf !== false);
    DB.setConfigField(gid, 'level_vc_require_non_alone', Boolean(d.vcRequireNonAlone));
    DB.setConfigField(gid, 'level_ignored_users', parseIdList(d.level_ignored_users));

    if (d.level_roles && typeof d.level_roles === 'object') {
      const cleanRoles = {};
      for (const [lvl, rid] of Object.entries(d.level_roles)) {
        const n = parseInt(lvl, 10);
        if (n >= 1 && n <= 100 && /^\d{17,20}$/.test(String(rid))) {
          cleanRoles[String(n)] = String(rid);
        }
      }
      DB.setConfigField(gid, 'level_roles', Object.keys(cleanRoles).length ? cleanRoles : undefined);
    }

    if (d.ignored_channels && typeof d.ignored_channels === 'object') {
      const cleanIg = {};
      for (const cat of Object.keys(IGNORE_CATEGORIES)) {
        if (Array.isArray(d.ignored_channels[cat]) && d.ignored_channels[cat].length) {
          cleanIg[cat] = [...new Set(d.ignored_channels[cat])];
        }
      }
      DB.setConfigField(gid, 'ignored_channels', Object.keys(cleanIg).length ? cleanIg : undefined);
    }

    const nextLvl = (DB.getConfig(gid)?.level_enabled) !== false;
    if (prevLvl !== nextLvl) {
      const { syncGuildSlashCommands } = require('../commands/slash');
      await syncGuildSlashCommands(guild, client).catch(() => {});
    }
    return { status: 200, data: { ok: true } };
  }

  return null;
}

module.exports = {
  buildFullBotPayload,
  handleDashboardApiPost,
};
