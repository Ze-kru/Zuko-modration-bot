'use strict';

const { ActivityType } = require('discord.js');
const {
  OWNER_ID, PREFIX, EMOJIS, DEFAULT_EMBED_COLOR,
} = require('./constants');
const { hasFakePermission } = require('./features/fakePerms');

const fmt = (n) => Math.round(Number(n) || 0).toLocaleString('en-US');

function normalizePrefix(raw) {
  const cleaned = String(raw ?? '').trim();
  if (!cleaned) return { ok: false, error: 'prefix cannot be empty.' };
  if (cleaned.length > 10) return { ok: false, error: 'prefix can be at most 10 characters long.' };
  if (/\s/.test(cleaned)) return { ok: false, error: 'prefix cannot contain spaces.' };
  if (cleaned.startsWith('<@') || cleaned.startsWith('<#')) {
    return { ok: false, error: 'prefix cannot be a Discord mention.' };
  }
  return { ok: true, prefix: cleaned };
}

function getPrefix(cfgOrGuildId = null) {
  if (cfgOrGuildId && typeof cfgOrGuildId === 'object') {
    const p = String(cfgOrGuildId.prefix || '').trim();
    return p || PREFIX;
  }
  if (typeof cfgOrGuildId === 'string' && cfgOrGuildId) {
    const c = require('../db').getConfig(cfgOrGuildId);
    const p = String(c?.prefix || '').trim();
    return p || PREFIX;
  }
  return PREFIX;
}

function getEmoji(cfg, key) {
  return cfg?.emojis?.[key] || EMOJIS[key] || '';
}

function isCustomEmojiBound(cfg, key) {
  return /^<a?:\w+:\d{17,20}>$/.test(getEmoji(cfg, key));
}

function parseEmojiObject(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  const m = s.match(/^<(a)?:(\w+):(\d{17,20})>$/);
  if (m) return { id: m[3], name: m[2], animated: !!m[1] };
  return /\p{Extended_Pictographic}/u.test(s) ? s : null;
}

function getButtonEmoji(cfg, slot, fallbackUnicode = null) {
  const raw = getEmoji(cfg, slot);
  const parsed = parseEmojiObject(raw);
  if (parsed) return parsed;
  return fallbackUnicode || undefined;
}

function parseHexColor(raw) {
  if (!raw) return null;
  const hex = String(raw).trim().replace(/^#|^0x/i, '');
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return null;
  return parseInt(hex, 16);
}

function formatHexColor(num) {
  return `#${Number(num).toString(16).padStart(6, '0').toUpperCase()}`;
}

function getEmbedColor(cfg) {
  if (typeof cfg?.embed_color === 'number') return cfg.embed_color;
  return DEFAULT_EMBED_COLOR;
}

// Plain aesthetic header & spacing helpers (matching the clean dark plain look)
function plainHeader(cfg, title, iconKey = 'sparkle', trailKey = null) {
  const icon = iconKey ? getEmoji(cfg, iconKey) : '';
  const trail = trailKey ? getEmoji(cfg, trailKey) : '';
  const left = icon ? `${icon}   ` : '';
  const right = trail ? `   ${trail}` : '';
  return `${left}**${title}**${right}`;
}

function plainLine(cfg, iconKey, label, value) {
  const icon = iconKey ? getEmoji(cfg, iconKey) : '·';
  return `${icon}   **${label}**  ·  ${value}`;
}

function plainSub(text) {
  return `-# ${text}`;
}

function plainDivider(cfg) {
  const loop = getEmoji(cfg, 'loop');
  if (isCustomEmojiBound(cfg, 'loop')) {
    return `.  ${loop}  ｡  ${loop}  ｡  ${loop}  .`;
  }
  return '·   ⌒   ·   ⌒   ·';
}

function memberHasRole(member, roleId) {
  if (!member || !roleId) return false;
  if (member.roles?.cache?.has?.(roleId)) return true;
  if (Array.isArray(member._roles) && member._roles.includes(roleId)) return true;
  if (Array.isArray(member.roles) && member.roles.includes(roleId)) return true;
  return false;
}

function resolveMemberCfg(member, cfg = null) {
  if (cfg) return cfg;
  const gid = member?.guild?.id;
  return gid ? require('../db').getConfig(gid) : null;
}

function isOwner(userId) {
  return Boolean(OWNER_ID && userId === OWNER_ID);
}

function isDiscordAdminOrOwner(member) {
  if (!member) return false;
  if (isOwner(member.id)) return true;
  if (member.guild?.ownerId && member.id === member.guild.ownerId) return true;
  return member.permissions?.has?.('Administrator') || false;
}

function hasConfiguredAdminRole(member, cfg = null) {
  const c = resolveMemberCfg(member, cfg);
  if (!c) return false;
  if (c.mod_admin_role_id && memberHasRole(member, c.mod_admin_role_id)) return true;
  if (Array.isArray(c.setup_admin_role_ids) && c.setup_admin_role_ids.some(rid => memberHasRole(member, rid))) return true;
  return false;
}

function isOwnerOrAdmin(member, cfg = null) {
  if (!member) return false;
  if (isDiscordAdminOrOwner(member)) return true;
  return hasConfiguredAdminRole(member, cfg);
}

function isAuthorized(member, cfg = null) {
  if (!member) return false;
  const c = resolveMemberCfg(member, cfg);
  if (isOwnerOrAdmin(member, c)) return true;
  if (c?.staff_role_id && memberHasRole(member, c.staff_role_id)) return true;
  if (Array.isArray(c?.staff_role_ids) && c.staff_role_ids.some(rid => memberHasRole(member, rid))) return true;
  if (c?.mod_role_id && memberHasRole(member, c.mod_role_id)) return true;
  return false;
}

const GRANTABLE_COMMANDS = Object.freeze({
  template: { label: '/template', desc: 'Create, edit, preview & post JSON templates' },
  say:      { label: '/say · -say', desc: 'Send a message as Zuko' },
  whois:    { label: '/whois · -whois', desc: 'Inspect member info, roles & stats' },
  help:     { label: '/help · -help', desc: 'View staff & admin command menu' },
});

function hasCommandAccess(member, cfg, cmdKey) {
  if (!member) return false;
  if (isAuthorized(member, cfg)) return true;
  if (hasFakePermission(member, cfg, 'Administrator')) return true;
  const key = String(cmdKey || '').toLowerCase();
  const allowedRoles = cfg?.command_access?.[key];
  if (Array.isArray(allowedRoles) && allowedRoles.some(rid => member.roles?.cache?.has(rid))) return true;
  return false;
}

async function tryDelete(msg) {
  try { if (msg?.deletable) await msg.delete(); } catch (_) {}
}

function parseDuration(str) {
  if (!str) return null;
  const match = String(str).trim().match(
    /^(\d+)\s*(w|wk|wks|week|weeks|d|day|days|h|hr|hrs|hour|hours|m|min|mins|minute|minutes|s|sec|secs|second|seconds)$/i
  );
  if (!match) return null;
  const value = parseInt(match[1], 10);
  const unit  = match[2].toLowerCase();
  if (unit.startsWith('w')) return value * 7 * 24 * 60 * 60 * 1000;
  if (unit.startsWith('d')) return value * 24 * 60 * 60 * 1000;
  if (unit.startsWith('h')) return value * 60 * 60 * 1000;
  if (unit.startsWith('m')) return value * 60 * 1000;
  if (unit.startsWith('s')) return value * 1000;
  return null;
}

function fmtDuration(ms) {
  if (!ms || ms <= 0) return '0s';
  if (ms < 60_000) return `${Math.ceil(ms / 1000)}s`;
  const days = Math.floor(ms / 86_400_000);
  const hrs  = Math.floor((ms % 86_400_000) / 3_600_000);
  const mins = Math.floor((ms % 3_600_000) / 60_000);
  if (days > 0 && hrs > 0) return `${days}d ${hrs}h`;
  if (days > 0) return `${days}d`;
  if (hrs > 0 && mins > 0) return `${hrs}h ${mins}m`;
  if (hrs > 0) return `${hrs}h`;
  return `${mins}m`;
}

function fmtVoiceMinutes(totalMinutes) {
  const mins = Math.max(0, Math.floor(Number(totalMinutes) || 0));
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${hrs}h ${rem}m` : `${hrs}h`;
}

function fmtHoursDetailed(ms) {
  const safeMs = Math.max(0, Number(ms) || 0);
  const totalMins = Math.floor(safeMs / 60_000);
  const decHours = (safeMs / 3_600_000).toFixed(1);
  if (totalMins < 60) return `**${decHours} hrs** *(${totalMins}m)*`;
  const hrs = Math.floor(totalMins / 60);
  const rem = totalMins % 60;
  return `**${decHours} hrs** *(${hrs}h ${rem}m)*`;
}

function getPTDateParts(atMs = Date.now()) {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(atMs)).reduce((acc, x) => { acc[x.type] = x.value; return acc; }, {});
  return { y: parseInt(p.year, 10), m: parseInt(p.month, 10), d: parseInt(p.day, 10) };
}

function dayKey(p) {
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

function todayKey(atMs = Date.now()) {
  return dayKey(getPTDateParts(atMs));
}

function getStatRangeKeys(mode, nowMs = Date.now()) {
  const daysBack = mode === 'week' ? 7 : mode === 'month' ? 30 : 1;
  const keys = [];
  for (let i = 0; i < daysBack; i++) {
    keys.push(todayKey(nowMs - i * 86_400_000));
  }
  return keys;
}

const PRESENCE_ACTIVITY_TYPES = Object.freeze({
  playing:   ActivityType.Playing,
  listening: ActivityType.Listening,
  watching:  ActivityType.Watching,
  competing: ActivityType.Competing,
  custom:    ActivityType.Custom,
});

function applyBotPresence(client, presence = {}) {
  if (!client?.user) return null;
  const status = ['online', 'idle', 'dnd', 'invisible'].includes(presence.status)
    ? presence.status
    : 'dnd';
  const typeKey = String(presence.activity_type || 'none').toLowerCase();
  const rawText = String(presence.activity_text || '').trim();

  let activities = [];
  if (typeKey !== 'none' && rawText) {
    const guildCount = client.guilds?.cache?.size || 0;
    const memberCount = client.guilds?.cache?.reduce((sum, g) => sum + (g.memberCount || 0), 0) || 0;
    const resolvedText = rawText
      .replace(/\{servers\}/gi, fmt(guildCount))
      .replace(/\{members\}/gi, fmt(memberCount))
      .slice(0, 128);

    const mappedType = PRESENCE_ACTIVITY_TYPES[typeKey] ?? ActivityType.Watching;
    if (mappedType === ActivityType.Custom) {
      activities = [{ name: resolvedText, type: ActivityType.Custom, state: resolvedText }];
    } else {
      activities = [{ name: resolvedText, type: mappedType }];
    }
  }

  if (typeof client.user.setPresence === 'function') {
    client.user.setPresence({ status, activities });
  }
  return { status, activity_type: activities.length ? typeKey : 'none', activity_text: activities[0]?.name || '' };
}

module.exports = {
  fmt,
  normalizePrefix,
  getPrefix,
  getEmoji,
  getButtonEmoji,
  isCustomEmojiBound,
  parseEmojiObject,
  parseHexColor,
  formatHexColor,
  getEmbedColor,
  plainHeader,
  plainLine,
  plainSub,
  plainDivider,
  isOwner,
  isDiscordAdminOrOwner,
  hasConfiguredAdminRole,
  memberHasRole,
  isOwnerOrAdmin,
  isAuthorized,
  GRANTABLE_COMMANDS,
  hasCommandAccess,
  tryDelete,
  parseDuration,
  fmtDuration,
  fmtVoiceMinutes,
  fmtHoursDetailed,
  todayKey,
  getStatRangeKeys,
  applyBotPresence,
};
