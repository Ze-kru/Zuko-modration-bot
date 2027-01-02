'use strict';

const { PermissionFlagsBits: P } = require('discord.js');
const DB = require('../../db');
const { logInfo, logWarn, logError } = require('../logger');
const { fmtDuration, parseDuration, getEmoji, getEmbedColor, isOwner, isOwnerOrAdmin } = require('../utils');
const { v2ModPanel, v2Notice, replyV2, sendV2 } = require('../v2');
const { logActionCase } = require('./logging');
const { hasBypassFilterPerm } = require('./fakePerms');

// In-memory spam & strike trackers (guildId:userId -> timestamps[])
const spamBuckets = new Map();
const strikeBuckets = new Map();
const recentPunishLocks = new Set();

// Known high-confidence phishing / scam patterns & lookalike brands
const SCAM_LOOKALIKE_HOSTS = [
  'dlscord', 'discorcl', 'discrod', 'disc0rd', 'dicsord', 'dlscrod', 'discoord',
  'discord-nitro', 'discordgift', 'discord-gift', 'discord-app', 'discord-airdrop',
  'discord-claim', 'discord-steam', 'discord-events',
  'stearncommunity', 'steamcornmunity', 'steamcommunlty', 'steamcommunitu',
  'steamcommunity-', 'steam-nitro', 'stearnpowered', 'steampowered-gift',
  'nitro-drop', 'nitro-gift', 'free-nitro', 'freenitro', 'airdrop-nitro',
  'robiox', 'r0blox', 'rblx-claim',
];

const SCAM_BAIT_RE = /\b(?:free\s+nitro|discord\s+nitro\s+gift|claim\s+(?:your\s+)?nitro|steam\s+gift\s+(?:from|for)|\$?\d{2,3}\s+steam\s+gift|who\s+is\s+(?:first|quick)|airdrop\s+claim|wallet\s+connect\s+bonus|test(?:ing)?\s+my\s+new\s+game)\b/i;
const DANGEROUS_FILE_RE = /(?:https?:\/\/\S+\/|\b)[\w.-]+\.(?:scr|exe|bat|cmd|vbs|hta|pif|lnk|ps1|msi)(?:\?[^\s]*)?$/i;
const URL_RE = /https?:\/\/(?:www\.)?([a-z0-9.-]+\.[a-z]{2,})([^\s<>()]*)/gi;
const INVITE_RE = /(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord(?:app)?\.com\/invite|dsc\.gg|discord\.me|invite\.gg)\/([a-z0-9-]+)/gi;
const MD_SPOOF_RE = /\[([^\]]*https?:\/\/[^\]]+|[^\]]*discord\.gg\/[^\]]+)\]\((https?:\/\/[^)\s]+)\)/gi;
const UNICODE_EMOJI_RE = /\p{Extended_Pictographic}/gu;
const CUSTOM_EMOJI_RE = /<a?:\w+:\d{17,20}>/g;

function getFilterSettings(cfg) {
  return {
    enabled: cfg?.filter_enabled !== false,
    ignoreStaff: cfg?.filter_ignore_staff !== false,
    notifyChat: cfg?.filter_notify_chat !== false,
    // Action config
    action: ['delete', 'warn', 'mute', 'jail', 'kick', 'ban'].includes(cfg?.filter_action) ? cfg.filter_action : 'delete',
    muteDurationMs: Math.max(10_000, Number(cfg?.filter_mute_duration_ms) || 10 * 60_000),
    strikeThreshold: Math.max(0, Math.min(20, Number(cfg?.filter_strike_threshold) || 3)),
    strikeWindowMs: Math.max(60_000, Number(cfg?.filter_strike_window_ms) || 15 * 60_000),
    strikeAction: ['warn', 'mute', 'jail', 'kick', 'ban'].includes(cfg?.filter_strike_action) ? cfg.filter_strike_action : 'mute',
    // Modules
    scamEnabled: cfg?.filter_scam_enabled !== false,
    wordsEnabled: cfg?.filter_words_enabled !== false,
    invitesEnabled: cfg?.filter_invites_enabled === true,
    linksEnabled: cfg?.filter_links_enabled === true,
    spamEnabled: cfg?.filter_spam_enabled === true,
    capsEnabled: cfg?.filter_caps_enabled === true,
    mentionsEnabled: cfg?.filter_mentions_enabled === true,
    emojisEnabled: cfg?.filter_emojis_enabled === true,
    // Thresholds & lists
    words: Array.isArray(cfg?.filter_words) ? cfg.filter_words : [],
    allowedDomains: Array.isArray(cfg?.filter_allowed_domains) ? cfg.filter_allowed_domains : [],
    allowedInvites: Array.isArray(cfg?.filter_allowed_invites) ? cfg.filter_allowed_invites : [],
    spamCount: Math.max(3, Math.min(30, Number(cfg?.filter_spam_count) || 5)),
    spamWindowMs: Math.max(2_000, Math.min(60_000, Number(cfg?.filter_spam_window_ms) || 5_000)),
    capsPercent: Math.max(40, Math.min(100, Number(cfg?.filter_caps_percent) || 70)),
    capsMinLen: Math.max(5, Math.min(200, Number(cfg?.filter_caps_min_len) || 10)),
    mentionsLimit: Math.max(2, Math.min(50, Number(cfg?.filter_mentions_limit) || 5)),
    emojisLimit: Math.max(3, Math.min(50, Number(cfg?.filter_emojis_limit) || 8)),
    // Exemptions
    exemptRoles: Array.isArray(cfg?.filter_exempt_roles) ? cfg.filter_exempt_roles : [],
    exemptUsers: Array.isArray(cfg?.filter_exempt_users) ? cfg.filter_exempt_users : [],
    exemptChannels: Array.isArray(cfg?.filter_exempt_channels) ? cfg.filter_exempt_channels : [],
  };
}

function isFilterExempt(member, channelId, cfg) {
  if (!member) return true;
  if (member.user?.bot) return true;
  if (isOwner(member.id)) return true;
  if (member.guild?.ownerId && member.id === member.guild.ownerId) return true;
  if (hasBypassFilterPerm(member, cfg)) return true;

  const s = getFilterSettings(cfg);
  if (channelId && s.exemptChannels.includes(channelId)) return true;
  if (s.exemptUsers.includes(member.id)) return true;
  if (member.roles?.cache && s.exemptRoles.some(rid => member.roles.cache.has(rid))) return true;

  if (s.ignoreStaff) {
    if (isOwnerOrAdmin(member)) return true;
    if (cfg?.staff_role_id && member.roles?.cache?.has(cfg.staff_role_id)) return true;
    if (cfg?.mod_role_id && member.roles?.cache?.has(cfg.mod_role_id)) return true;
    if (cfg?.mod_admin_role_id && member.roles?.cache?.has(cfg.mod_admin_role_id)) return true;
    if (Array.isArray(cfg?.setup_admin_role_ids) && cfg.setup_admin_role_ids.some(r => member.roles?.cache?.has(r))) return true;
    if (member.permissions?.has(P.ManageMessages)) return true;
  }

  return false;
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchBlockedWord(content, words) {
  if (!content || !words.length) return null;
  const lower = content.toLowerCase();
  const stripped = lower.replace(/[\u200B-\u200D\uFEFF]/g, '');

  for (const rawWord of words) {
    const pattern = String(rawWord || '').trim().toLowerCase();
    if (!pattern) continue;

    if (pattern.includes('*')) {
      const rx = new RegExp(pattern.split('*').map(escapeRegex).join('\\S*'), 'i');
      if (rx.test(stripped)) return rawWord;
    } else if (/\s/.test(pattern)) {
      if (stripped.includes(pattern)) return rawWord;
    } else {
      const rx = new RegExp(`(?:^|[^a-z0-9_])${escapeRegex(pattern)}(?:$|[^a-z0-9_])`, 'i');
      if (rx.test(stripped)) return rawWord;
    }
  }
  return null;
}

function detectScamContent(message, content) {
  const urls = [];
  let match;
  URL_RE.lastIndex = 0;
  while ((match = URL_RE.exec(content)) !== null) {
    urls.push({ host: match[1].toLowerCase(), full: match[0] });
  }

  // 1. Disguised markdown link spoofing: [https://discord.com/...](https://phishing.xyz)
  MD_SPOOF_RE.lastIndex = 0;
  while ((match = MD_SPOOF_RE.exec(content)) !== null) {
    const shownHost = (match[1].match(/([a-z0-9.-]+\.[a-z]{2,})/i) || [])[1]?.toLowerCase();
    const realHost = (match[2].match(/https?:\/\/(?:www\.)?([a-z0-9.-]+\.[a-z]{2,})/i) || [])[1]?.toLowerCase();
    if (shownHost && realHost && shownHost !== realHost && !realHost.endsWith(`.${shownHost}`)) {
      return { hit: true, detail: `Disguised phishing link (${shownHost} -> ${realHost})` };
    }
  }

  // 2. Lookalike / typo-squatted scam hosts
  for (const u of urls) {
    const cleanHost = u.host;
    // Exact legitimate domains never flagged here
    const isLegitDiscord = cleanHost === 'discord.com' || cleanHost.endsWith('.discord.com')
      || cleanHost === 'discord.gg' || cleanHost === 'discordapp.com' || cleanHost === 'cdn.discordapp.com';
    const isLegitSteam = cleanHost === 'steamcommunity.com' || cleanHost === 'store.steampowered.com';
    if (!isLegitDiscord && !isLegitSteam) {
      for (const bad of SCAM_LOOKALIKE_HOSTS) {
        if (cleanHost.includes(bad)) {
          return { hit: true, detail: `Phishing / lookalike domain (\`${cleanHost}\`)` };
        }
      }
    }
  }

  // 3. Dangerous executable / stealer attachments or URLs
  if (DANGEROUS_FILE_RE.test(content)) {
    return { hit: true, detail: 'Suspicious executable / malware link' };
  }
  if (message.attachments?.size) {
    for (const att of message.attachments.values()) {
      if (att?.name && /\.(?:scr|exe|bat|cmd|vbs|hta|pif|lnk|ps1|msi)$/i.test(att.name)) {
        return { hit: true, detail: `Dangerous attachment (\`${att.name}\`)` };
      }
    }
  }

  // 4. Bait phrasing + URL or mass ping
  if (SCAM_BAIT_RE.test(content) && (urls.length > 0 || /@(?:everyone|here)/i.test(content))) {
    return { hit: true, detail: 'Scam bait message with link/ping' };
  }

  return { hit: false };
}

function detectInviteViolation(message, content, s) {
  INVITE_RE.lastIndex = 0;
  let m;
  const codes = [];
  while ((m = INVITE_RE.exec(content)) !== null) {
    if (m[1]) codes.push(m[1]);
  }
  if (!codes.length) return { hit: false };

  const allowedSet = new Set(s.allowedInvites.map(x => String(x).toLowerCase()));
  const ownGuildInvites = message.guild?.invites?.cache;
  const unallowed = codes.filter(code => {
    if (allowedSet.has(code.toLowerCase())) return false;
    if (ownGuildInvites?.has(code)) return false;
    return true;
  });

  if (!unallowed.length) return { hit: false };
  return { hit: true, detail: `Unauthorized Discord invite (\`${unallowed[0]}\`)` };
}

function detectLinkViolation(content, s) {
  URL_RE.lastIndex = 0;
  let m;
  while ((m = URL_RE.exec(content)) !== null) {
    const host = m[1].toLowerCase();
    // Skip discord.gg / invite URLs if invite filter handles invites separately only when allowed? No: links filters external links.
    const allowed = s.allowedDomains.some(dom => {
      const d = String(dom).toLowerCase().replace(/^www\./, '');
      return host === d || host.endsWith(`.${d}`);
    });
    if (!allowed) {
      return { hit: true, detail: `Blocked link (\`${host}\`)` };
    }
  }
  return { hit: false };
}

function inspectMessageFilters(message, cfg, isEdit = false) {
  const s = getFilterSettings(cfg);
  if (!s.enabled) return null;
  if (!message?.guild || !message?.member) return null;
  if (isFilterExempt(message.member, message.channelId, cfg)) return null;

  const content = String(message.content || '');

  // Priority order: Scam -> Custom Words -> Invites -> Links -> Spam -> Mentions -> Caps -> Emojis
  if (s.scamEnabled) {
    const res = detectScamContent(message, content);
    if (res.hit) return { module: 'scam', detail: res.detail, settings: s };
  }

  if (s.wordsEnabled && s.words.length > 0) {
    const wordHit = matchBlockedWord(content, s.words);
    if (wordHit) return { module: 'words', detail: `Filtered word/phrase (\`${wordHit}\`)`, settings: s };
  }

  if (s.invitesEnabled) {
    const inv = detectInviteViolation(message, content, s);
    if (inv.hit) return { module: 'invites', detail: inv.detail, settings: s };
  }

  if (s.linksEnabled) {
    const lnk = detectLinkViolation(content, s);
    if (lnk.hit) return { module: 'links', detail: lnk.detail, settings: s };
  }

  if (!isEdit && s.spamEnabled) {
    const now = Date.now();
    const key = `${message.guild.id}:${message.author.id}`;
    const arr = (spamBuckets.get(key) || []).filter(ts => (now - ts) <= s.spamWindowMs);
    arr.push(now);
    spamBuckets.set(key, arr);
    if (arr.length >= s.spamCount) {
      spamBuckets.set(key, []);
      return { module: 'spam', detail: `Message flood (${s.spamCount} msgs in ${fmtDuration(s.spamWindowMs)})`, settings: s };
    }
  }

  if (s.mentionsEnabled) {
    const mentionCount = (message.mentions?.users?.size || 0) + (message.mentions?.roles?.size || 0);
    if (mentionCount >= s.mentionsLimit) {
      return { module: 'mentions', detail: `Mass mentions (${mentionCount} >= ${s.mentionsLimit})`, settings: s };
    }
  }

  if (s.capsEnabled && content.length >= s.capsMinLen) {
    const letters = content.replace(/[^a-zA-Z]/g, '');
    if (letters.length >= s.capsMinLen) {
      const upper = letters.replace(/[^A-Z]/g, '').length;
      const pct = Math.round((upper / letters.length) * 100);
      if (pct >= s.capsPercent) {
        return { module: 'caps', detail: `Excessive caps (${pct}% >= ${s.capsPercent}%)`, settings: s };
      }
    }
  }

  if (s.emojisEnabled) {
    const customHits = content.match(CUSTOM_EMOJI_RE) || [];
    const strippedCustom = content.replace(CUSTOM_EMOJI_RE, '');
    const unicodeHits = strippedCustom.match(UNICODE_EMOJI_RE) || [];
    const total = customHits.length + unicodeHits.length;
    if (total >= s.emojisLimit) {
      return { module: 'emojis', detail: `Emoji spam (${total} >= ${s.emojisLimit})`, settings: s };
    }
  }

  return null;
}

function recordFilterStrike(guildId, userId, settings) {
  if (!settings.strikeThreshold || settings.strikeThreshold <= 0) return { count: 0, escalated: false };
  const now = Date.now();
  const key = `${guildId}:${userId}`;
  const arr = (strikeBuckets.get(key) || []).filter(ts => (now - ts) <= settings.strikeWindowMs);
  arr.push(now);
  if (arr.length >= settings.strikeThreshold) {
    strikeBuckets.delete(key);
    return { count: arr.length, escalated: true };
  }
  strikeBuckets.set(key, arr);
  return { count: arr.length, escalated: false };
}

async function applyFilterPunishment(message, hit, cfg) {
  const guild = message.guild;
  const member = message.member;
  const s = hit.settings;
  const botUser = guild.client?.user;
  const lockKey = `${guild.id}:${member.id}`;

  // Always delete violating message
  await message.delete().catch(() => {});

  // Strike tracking (scam defaults to immediate action or configured action)
  const strikeRes = recordFilterStrike(guild.id, member.id, s);
  let effectiveAction = s.action;
  let escalated = false;
  if (strikeRes.escalated && s.strikeAction) {
    effectiveAction = s.strikeAction;
    escalated = true;
  }

  // Force scam filter to at least warn/mute? No — respect configured action, but if strike escalated apply strikeAction.
  const reason = `Auto-Filter [${hit.module}]: ${hit.detail}${escalated ? ` (${s.strikeThreshold} strikes)` : ''}`;

  // Chat notice (auto-deletes cleanly after 5s)
  if (s.notifyChat && message.channel?.isTextBased?.()) {
    const warnEmoji = getEmoji(cfg, hit.module === 'scam' ? 'modHazard' : 'modShield');
    const actionLabel = effectiveAction === 'delete'
      ? 'message removed'
      : `message removed  ·  action: \`${effectiveAction}\``;
    const noticeMsg = await sendV2(message.channel, v2Notice(
      `${warnEmoji}   <@${member.id}>  ·  **${hit.module} filter** triggered *(${actionLabel})*`
    ), { allowedMentions: { users: [member.id] }, guildId: guild.id }).catch(() => null);
    if (noticeMsg) {
      const delTimer = setTimeout(() => noticeMsg.delete().catch(() => {}), 5_000);
      if (typeof delTimer.unref === 'function') delTimer.unref();
    }
  }

  // Avoid racing two punishments in the same second on spam bursts
  if (effectiveAction !== 'delete') {
    if (recentPunishLocks.has(lockKey)) return { deleted: true, action: 'delete', strikeRes };
    recentPunishLocks.add(lockKey);
    const t = setTimeout(() => recentPunishLocks.delete(lockKey), 3_000);
    if (typeof t.unref === 'function') t.unref();
  }

  let appliedAction = 'delete';
  let durationMs = null;

  try {
    if (effectiveAction === 'mute' && member.moderatable) {
      durationMs = s.muteDurationMs;
      await member.timeout(durationMs, reason);
      appliedAction = 'mute';
    } else if (effectiveAction === 'kick' && member.kickable) {
      await member.kick(reason);
      appliedAction = 'kick';
    } else if (effectiveAction === 'ban' && member.bannable) {
      await member.ban({ deleteMessageSeconds: 3600, reason });
      appliedAction = 'ban';
    } else if (effectiveAction === 'jail' && cfg?.jail_role_id && member.manageable) {
      const savedRoles = member.roles.cache
        .filter(r => r.id !== guild.id && !r.managed && r.id !== cfg.jail_role_id)
        .map(r => r.id);
      DB.setJailedUser(guild.id, member.id, { roles: savedRoles, jailedBy: botUser?.id || 'bot', reason, at: Date.now() });
      await member.roles.set([cfg.jail_role_id], reason);
      appliedAction = 'jail';
    } else if (effectiveAction === 'warn') {
      appliedAction = 'warn';
    }
  } catch (err) {
    logWarn('FILTER', `Punishment ${effectiveAction} failed on ${member.id}: ${err.message}`);
  }

  // Record case & log card
  const entry = DB.addModCase({
    guildId: guild.id,
    action: appliedAction === 'delete' ? 'filter' : appliedAction,
    targetId: member.id,
    targetTag: member.user?.tag || member.id,
    modId: botUser?.id || 'bot',
    modTag: botUser?.tag || 'Zuko Auto-Filter',
    reason,
    durationMs,
    appealable: appliedAction === 'ban' || appliedAction === 'jail' || appliedAction === 'mute',
    active: appliedAction === 'jail' || appliedAction === 'mute',
  });
  await logActionCase(guild, entry).catch(() => {});

  if (appliedAction !== 'delete') {
    const { sendPunishmentDm } = require('./moderation');
    await sendPunishmentDm(guild, entry).catch(() => {});
  }

  logInfo('FILTER', `[${guild.name}] ${member.user?.tag || member.id} triggered ${hit.module} -> ${appliedAction} (${hit.detail})`);
  return { deleted: true, action: appliedAction, strikeRes, entry };
}

/**
 * Runs Bleed-style auto-filters on incoming or edited messages.
 * Returns { deleted: boolean, hit?: object }
 */
async function processAutoFilterMessage(message, isEdit = false) {
  if (!message?.guild || message.author?.bot || message.system) return { deleted: false };
  const cfg = DB.getConfig(message.guild.id);
  const hit = inspectMessageFilters(message, cfg, isEdit);
  if (!hit) return { deleted: false };
  const res = await applyFilterPunishment(message, hit, cfg);
  return { deleted: true, hit, ...res };
}

function buildFilterStatusPanel(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const s = getFilterSettings(cfg);
  const shield = getEmoji(cfg, 'modShield');
  const sp = getEmoji(cfg, 'sparkle');
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');
  const stateIcon = (on) => (on ? `${check} on` : `${cross} off`);

  const modulesText = [
    `${sp}   **master switch**  ·  ${stateIcon(s.enabled)}`,
    `${sp}   **scam / phishing**  ·  ${stateIcon(s.scamEnabled)} *(lookalike domains, nitro bait, spoofed links)*`,
    `${sp}   **word blacklist**  ·  ${stateIcon(s.wordsEnabled)} *(${s.words.length} term(s))*`,
    `${sp}   **invites**  ·  ${stateIcon(s.invitesEnabled)} *(${s.allowedInvites.length} allowed)*`,
    `${sp}   **external links**  ·  ${stateIcon(s.linksEnabled)} *(${s.allowedDomains.length} allowed domains)*`,
    `${sp}   **anti-spam**  ·  ${stateIcon(s.spamEnabled)} *(${s.spamCount} msgs / ${fmtDuration(s.spamWindowMs)})*`,
    `${sp}   **caps lock**  ·  ${stateIcon(s.capsEnabled)} *(${s.capsPercent}%+, min ${s.capsMinLen} chars)*`,
    `${sp}   **mass mentions**  ·  ${stateIcon(s.mentionsEnabled)} *(${s.mentionsLimit}+ mentions)*`,
    `${sp}   **emoji spam**  ·  ${stateIcon(s.emojisEnabled)} *(${s.emojisLimit}+ emojis)*`,
  ].join('\n');

  const configText = [
    `${sp}   **action**  ·  \`${s.action}\`${s.action === 'mute' ? ` (\`${fmtDuration(s.muteDurationMs)}\`)` : ''}`,
    `${sp}   **repeat strikes**  ·  ${s.strikeThreshold > 0 ? `\`${s.strikeThreshold}\` in \`${fmtDuration(s.strikeWindowMs)}\` -> \`${s.strikeAction}\`` : 'off'}`,
    `${sp}   **ignore staff**  ·  ${s.ignoreStaff ? 'yes' : 'no'}  ·  **chat notice**  ·  ${s.notifyChat ? 'yes' : 'no'}`,
  ].join('\n');

  const exemptText = [
    `${sp}   **roles**  ·  ${s.exemptRoles.length ? s.exemptRoles.map(id => `<@&${id}>`).join(', ') : '*none*'}`,
    `${sp}   **users**  ·  ${s.exemptUsers.length ? s.exemptUsers.map(id => `<@${id}>`).join(', ') : '*none*'}`,
    `${sp}   **channels**  ·  ${s.exemptChannels.length ? s.exemptChannels.map(id => `<#${id}>`).join(', ') : '*none*'}`,
  ].join('\n');

  return v2ModPanel({
    title: `${shield}   **auto-filter & scam protection**`,
    subtitle: 'runs on message send & edit',
    sections: [modulesText, configText, exemptText],
    footer: 'use /filter toggle, /filter config, /filter exempt, or -filter',
    accentColor: getEmbedColor(cfg),
  });
}

const MODULE_FIELD_MAP = Object.freeze({
  master:       'filter_enabled',
  scam:         'filter_scam_enabled',
  words:        'filter_words_enabled',
  invites:      'filter_invites_enabled',
  links:        'filter_links_enabled',
  spam:         'filter_spam_enabled',
  caps:         'filter_caps_enabled',
  mentions:     'filter_mentions_enabled',
  emojis:       'filter_emojis_enabled',
  ignore_staff: 'filter_ignore_staff',
  notify_chat:  'filter_notify_chat',
});

async function handleFilterSlash(interaction) {
  const guild = interaction.guild;
  const sub = interaction.options.getSubcommand();
  let cfg = DB.getConfig(guild.id);
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');
  const shield = getEmoji(cfg, 'modShield');

  if (sub === 'status' || sub === 'menu') {
    const { buildFilterMenu } = require('./bleedSubMenus');
    return interaction.reply({ ...buildFilterMenu(guild, interaction.user.id, cfg), allowedMentions: { parse: [] } }).catch(err => logError('MENU', '/filter menu reply failed', err));
  }

  if (sub === 'add') {
    const raw = interaction.options.getString('words', true);
    const terms = raw.split(/,+/).map(t => t.trim().toLowerCase()).filter(Boolean);
    const set = new Set(Array.isArray(cfg.filter_words) ? cfg.filter_words : []);
    for (const t of terms) set.add(t);
    cfg = DB.setConfigField(guild.id, 'filter_words', [...set]);
    return replyV2(interaction, v2ModPanel({
      title: `${shield}   **filter words updated**`,
      body: `${check}   added ${terms.length} term(s)  ·  total blocked: **${set.size}**`,
      accentColor: getEmbedColor(cfg),
    }), { ephemeral: true });
  }

  if (sub === 'remove') {
    const raw = interaction.options.getString('words', true);
    const terms = raw.split(/,+/).map(t => t.trim().toLowerCase()).filter(Boolean);
    const next = (Array.isArray(cfg.filter_words) ? cfg.filter_words : []).filter(w => !terms.includes(w.toLowerCase()));
    cfg = DB.setConfigField(guild.id, 'filter_words', next);
    return replyV2(interaction, v2Notice(
      `${check}   updated blocked words  ·  remaining: **${next.length}**`
    ), { ephemeral: true });
  }

  if (sub === 'list') {
    const words = Array.isArray(cfg.filter_words) ? cfg.filter_words : [];
    const domains = Array.isArray(cfg.filter_allowed_domains) ? cfg.filter_allowed_domains : [];
    const invites = Array.isArray(cfg.filter_allowed_invites) ? cfg.filter_allowed_invites : [];
    return replyV2(interaction, v2ModPanel({
      title: `${shield}   **filter lists**`,
      body:
        `**blocked words (${words.length})**\n${words.length ? words.map(w => `\`${w}\``).join('  ·  ') : '*none*'}\n\n` +
        `**allowed domains (${domains.length})**\n${domains.length ? domains.map(d => `\`${d}\``).join('  ·  ') : '*none*'}\n\n` +
        `**allowed invites (${invites.length})**\n${invites.length ? invites.map(c => `\`${c}\``).join('  ·  ') : '*none*'}`,
      accentColor: getEmbedColor(cfg),
    }), { ephemeral: true });
  }

  if (sub === 'clear') {
    cfg = DB.setConfigField(guild.id, 'filter_words', []);
    return replyV2(interaction, v2Notice(`${check}   cleared all custom blocked words.`), { ephemeral: true });
  }

  if (sub === 'toggle') {
    const modName = interaction.options.getString('module', true);
    const field = MODULE_FIELD_MAP[modName];
    if (!field) {
      return replyV2(interaction, v2Notice(`${cross}   unknown module \`${modName}\`.`), { ephemeral: true });
    }
    const explicit = interaction.options.getBoolean('enabled');
    const s = getFilterSettings(cfg);
    const currentMap = {
      master: s.enabled, scam: s.scamEnabled, words: s.wordsEnabled, invites: s.invitesEnabled,
      links: s.linksEnabled, spam: s.spamEnabled, caps: s.capsEnabled, mentions: s.mentionsEnabled,
      emojis: s.emojisEnabled, ignore_staff: s.ignoreStaff, notify_chat: s.notifyChat,
    };
    const nextVal = explicit !== null ? explicit : !currentMap[modName];
    cfg = DB.setConfigField(guild.id, field, nextVal);
    return replyV2(interaction, buildFilterStatusPanel(guild, cfg), { ephemeral: true });
  }

  if (sub === 'config') {
    const action = interaction.options.getString('action');
    const muteDurRaw = interaction.options.getString('mute_duration');
    const strikes = interaction.options.getInteger('strikes');
    const strikeAction = interaction.options.getString('strike_action');
    const spamCount = interaction.options.getInteger('spam_count');
    const spamWindowSec = interaction.options.getInteger('spam_window_seconds');
    const capsPercent = interaction.options.getInteger('caps_percent');
    const mentionsLimit = interaction.options.getInteger('mentions_limit');
    const emojisLimit = interaction.options.getInteger('emojis_limit');

    if (!action && !muteDurRaw && strikes === null && !strikeAction && spamCount === null && spamWindowSec === null && capsPercent === null && mentionsLimit === null && emojisLimit === null) {
      const { buildFilterMenu } = require('./bleedSubMenus');
      return interaction.reply({ ...buildFilterMenu(guild, interaction.user.id, cfg), allowedMentions: { parse: [] } }).catch(err => logError('MENU', '/filter menu reply failed', err));
    }

    if (action) cfg = DB.setConfigField(guild.id, 'filter_action', action);
    if (muteDurRaw) {
      const ms = parseDuration(muteDurRaw);
      if (ms) cfg = DB.setConfigField(guild.id, 'filter_mute_duration_ms', ms);
    }
    if (strikes !== null) cfg = DB.setConfigField(guild.id, 'filter_strike_threshold', strikes);
    if (strikeAction) cfg = DB.setConfigField(guild.id, 'filter_strike_action', strikeAction);
    if (spamCount !== null) cfg = DB.setConfigField(guild.id, 'filter_spam_count', spamCount);
    if (spamWindowSec !== null) cfg = DB.setConfigField(guild.id, 'filter_spam_window_ms', spamWindowSec * 1000);
    if (capsPercent !== null) cfg = DB.setConfigField(guild.id, 'filter_caps_percent', capsPercent);
    if (mentionsLimit !== null) cfg = DB.setConfigField(guild.id, 'filter_mentions_limit', mentionsLimit);
    if (emojisLimit !== null) cfg = DB.setConfigField(guild.id, 'filter_emojis_limit', emojisLimit);

    return replyV2(interaction, buildFilterStatusPanel(guild, cfg), { ephemeral: true });
  }

  if (sub === 'exempt') {
    const mode = interaction.options.getString('mode', true);
    const role = interaction.options.getRole('role');
    const user = interaction.options.getUser('user');
    const channel = interaction.options.getChannel('channel');

    if (mode === 'list') {
      return replyV2(interaction, buildFilterStatusPanel(guild, cfg), { ephemeral: true });
    }
    if (mode === 'clear') {
      DB.setConfigField(guild.id, 'filter_exempt_roles', []);
      DB.setConfigField(guild.id, 'filter_exempt_users', []);
      cfg = DB.setConfigField(guild.id, 'filter_exempt_channels', []);
      return replyV2(interaction, buildFilterStatusPanel(guild, cfg), { ephemeral: true });
    }
    if (!role && !user && !channel) {
      return replyV2(interaction, v2Notice(`${cross}   pick a **role**, **user**, or **channel** to ${mode}.`), { ephemeral: true });
    }

    const updateArr = (field, id) => {
      if (!id) return;
      const set = new Set(Array.isArray(cfg[field]) ? cfg[field] : []);
      if (mode === 'add') set.add(id);
      if (mode === 'remove') set.delete(id);
      cfg = DB.setConfigField(guild.id, field, [...set]);
    };
    if (role) updateArr('filter_exempt_roles', role.id);
    if (user) updateArr('filter_exempt_users', user.id);
    if (channel) updateArr('filter_exempt_channels', channel.id);

    return replyV2(interaction, buildFilterStatusPanel(guild, cfg), { ephemeral: true });
  }

  if (sub === 'allow') {
    const kind = interaction.options.getString('type', true);
    const mode = interaction.options.getString('mode', true);
    const value = String(interaction.options.getString('value') || '').trim().toLowerCase();
    const field = kind === 'invite' ? 'filter_allowed_invites' : 'filter_allowed_domains';

    if (mode === 'clear') {
      cfg = DB.setConfigField(guild.id, field, []);
    } else if (value) {
      const cleaned = kind === 'invite'
        ? value.replace(/^https?:\/\/(?:www\.)?(?:discord\.gg|discord(?:app)?\.com\/invite|dsc\.gg)\//i, '')
        : value.replace(/^https?:\/\/(?:www\.)?/i, '').split('/')[0];
      const set = new Set(Array.isArray(cfg[field]) ? cfg[field] : []);
      if (mode === 'add') set.add(cleaned);
      if (mode === 'remove') set.delete(cleaned);
      cfg = DB.setConfigField(guild.id, field, [...set]);
    }
    return replyV2(interaction, buildFilterStatusPanel(guild, cfg), { ephemeral: true });
  }

  return replyV2(interaction, buildFilterStatusPanel(guild, cfg), { ephemeral: true });
}

async function handleFilterPrefix(message, args, cfg) {
  const sub = String(args[0] || 'status').toLowerCase();
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');

  if (sub === 'status' || sub === 'info') {
    if (!args.length || ['menu', 'config', 'status'].includes(sub)) {
    const { buildFilterMenu } = require('./bleedSubMenus');
    return message.reply({ ...buildFilterMenu(message.guild, message.author.id, cfg), allowedMentions: { parse: [] } }).catch(() => {});
  }

  return replyV2(message, buildFilterStatusPanel(message.guild, cfg));
  }

  if (sub === 'add' && args.length > 1) {
    const raw = args.slice(1).join(' ');
    const terms = raw.split(/,+/).map(t => t.trim().toLowerCase()).filter(Boolean);
    const set = new Set(Array.isArray(cfg.filter_words) ? cfg.filter_words : []);
    for (const t of terms) set.add(t);
    cfg = DB.setConfigField(message.guild.id, 'filter_words', [...set]);
    return replyV2(message, v2Notice(`${check}   added ${terms.length} term(s) to filter (**${set.size}** total).`));
  }

  if ((sub === 'remove' || sub === 'rem' || sub === 'del') && args.length > 1) {
    const raw = args.slice(1).join(' ');
    const terms = raw.split(/,+/).map(t => t.trim().toLowerCase()).filter(Boolean);
    const next = (Array.isArray(cfg.filter_words) ? cfg.filter_words : []).filter(w => !terms.includes(w.toLowerCase()));
    cfg = DB.setConfigField(message.guild.id, 'filter_words', next);
    return replyV2(message, v2Notice(`${check}   removed matching term(s) (**${next.length}** remaining).`));
  }

  if (sub === 'clear') {
    DB.setConfigField(message.guild.id, 'filter_words', []);
    return replyV2(message, v2Notice(`${check}   cleared all blocked words.`));
  }

  if (sub === 'list') {
    const words = Array.isArray(cfg.filter_words) ? cfg.filter_words : [];
    return replyV2(message, v2Notice(
      `**blocked words (${words.length})**  ·  ${words.length ? words.map(w => `\`${w}\``).join(', ') : '*none*'}`
    ));
  }

  if (MODULE_FIELD_MAP[sub] || sub === 'toggle') {
    const modKey = sub === 'toggle' ? String(args[1] || '').toLowerCase() : sub;
    const stateArg = sub === 'toggle' ? String(args[2] || '').toLowerCase() : String(args[1] || '').toLowerCase();
    const field = MODULE_FIELD_MAP[modKey];
    if (!field) {
      return replyV2(message, v2Notice(
        `${cross}   unknown module \`${modKey}\`. try \`scam\`, \`words\`, \`invites\`, \`links\`, \`spam\`, \`caps\`, \`mentions\`, \`emojis\`.`
      ));
    }
    const s = getFilterSettings(cfg);
    const cur = {
      master: s.enabled, scam: s.scamEnabled, words: s.wordsEnabled, invites: s.invitesEnabled,
      links: s.linksEnabled, spam: s.spamEnabled, caps: s.capsEnabled, mentions: s.mentionsEnabled,
      emojis: s.emojisEnabled, ignore_staff: s.ignoreStaff, notify_chat: s.notifyChat,
    }[modKey];
    const nextVal = ['on', 'enable', 'true'].includes(stateArg) ? true
      : ['off', 'disable', 'false'].includes(stateArg) ? false
        : !cur;
    cfg = DB.setConfigField(message.guild.id, field, nextVal);
    if (!args.length || ['menu', 'config', 'status'].includes(sub)) {
    const { buildFilterMenu } = require('./bleedSubMenus');
    return message.reply({ ...buildFilterMenu(message.guild, message.author.id, cfg), allowedMentions: { parse: [] } }).catch(() => {});
  }

  return replyV2(message, buildFilterStatusPanel(message.guild, cfg));
  }

  if (sub === 'exempt' || sub === 'ignore') {
    const mode = ['add', 'remove', 'rem', 'clear', 'list'].includes(String(args[1] || '').toLowerCase())
      ? String(args[1]).toLowerCase().replace('rem', 'remove')
      : 'add';
    if (mode === 'list') return replyV2(message, buildFilterStatusPanel(message.guild, cfg));
    if (mode === 'clear') {
      DB.setConfigField(message.guild.id, 'filter_exempt_roles', []);
      DB.setConfigField(message.guild.id, 'filter_exempt_users', []);
      cfg = DB.setConfigField(message.guild.id, 'filter_exempt_channels', []);
      if (!args.length || ['menu', 'config', 'status'].includes(sub)) {
    const { buildFilterMenu } = require('./bleedSubMenus');
    return message.reply({ ...buildFilterMenu(message.guild, message.author.id, cfg), allowedMentions: { parse: [] } }).catch(() => {});
  }

  return replyV2(message, buildFilterStatusPanel(message.guild, cfg));
    }

    const rIds = [...(message.mentions.roles?.keys() || [])];
    const uIds = [...(message.mentions.users?.keys() || [])];
    const cIds = [...(message.mentions.channels?.keys() || [])];
    // Also support raw IDs
    for (const tok of args.slice(1)) {
      const id = tok.replace(/[<#@!&>]/g, '');
      if (!/^\d{17,20}$/.test(id)) continue;
      if (message.guild.roles.cache.has(id) && !rIds.includes(id)) rIds.push(id);
      else if (message.guild.channels.cache.has(id) && !cIds.includes(id)) cIds.push(id);
      else if (!uIds.includes(id)) uIds.push(id);
    }

    if (!rIds.length && !uIds.length && !cIds.length) {
      return replyV2(message, v2Notice(`${cross}   mention a \`@role\`, \`@user\`, or \`#channel\` to ${mode}.`));
    }
    const applyIds = (field, ids) => {
      if (!ids.length) return;
      const set = new Set(Array.isArray(cfg[field]) ? cfg[field] : []);
      for (const id of ids) mode === 'remove' ? set.delete(id) : set.add(id);
      cfg = DB.setConfigField(message.guild.id, field, [...set]);
    };
    applyIds('filter_exempt_roles', rIds);
    applyIds('filter_exempt_users', uIds);
    applyIds('filter_exempt_channels', cIds);
    if (!args.length || ['menu', 'config', 'status'].includes(sub)) {
    const { buildFilterMenu } = require('./bleedSubMenus');
    return message.reply({ ...buildFilterMenu(message.guild, message.author.id, cfg), allowedMentions: { parse: [] } }).catch(() => {});
  }

  return replyV2(message, buildFilterStatusPanel(message.guild, cfg));
  }

  if (!args.length || ['menu', 'config', 'status'].includes(sub)) {
    const { buildFilterMenu } = require('./bleedSubMenus');
    return message.reply({ ...buildFilterMenu(message.guild, message.author.id, cfg), allowedMentions: { parse: [] } }).catch(() => {});
  }

  return replyV2(message, buildFilterStatusPanel(message.guild, cfg));
}

function resetFilterTrackers() {
  spamBuckets.clear();
  strikeBuckets.clear();
  recentPunishLocks.clear();
}

module.exports = {
  getFilterSettings,
  isFilterExempt,
  inspectMessageFilters,
  processAutoFilterMessage,
  buildFilterStatusPanel,
  handleFilterSlash,
  handleFilterPrefix,
  resetFilterTrackers,
};
