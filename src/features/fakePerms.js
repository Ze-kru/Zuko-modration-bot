'use strict';

const { PermissionFlagsBits: P } = require('discord.js');
const DB = require('../../db');
const { OWNER_ID, EMOJIS, DEFAULT_EMBED_COLOR } = require('../constants');
const {
  v2ModPanel, v2Notice, replyV2,
} = require('../v2');

// Bleed-compatible Fake Permission catalog
const FAKE_PERM_DEFS = Object.freeze({
  administrator:    { label: 'Administrator',    desc: 'All Zuko moderation & filter permissions (except owner-only commands)' },
  ban_members:      { label: 'Ban Members',      desc: 'ban, unban, softban' },
  kick_members:     { label: 'Kick Members',     desc: 'kick members' },
  moderate_members: { label: 'Moderate Members', desc: 'mute, unmute, timeout, warn' },
  manage_messages:  { label: 'Manage Messages',  desc: 'purge, clear, imute, rmute' },
  manage_channels:  { label: 'Manage Channels',  desc: 'lock, unlock, lockdown, slowmode, nuke' },
  manage_nicknames: { label: 'Manage Nicknames', desc: 'nick, forcenick' },
  manage_roles:     { label: 'Manage Roles',     desc: 'strip roles' },
  jail:             { label: 'Jail',             desc: 'jail & unjail members' },
  warn:             { label: 'Warn',             desc: 'warn, warns, clearwarns' },
  imute:            { label: 'Media Mute',       desc: 'imute & rmute' },
  bypass_filter:    { label: 'Bypass Filter',    desc: 'ignore automod, word, invite, link & scam filters' },
  view_logs:        { label: 'View Logs',        desc: 'modlogs & case history' },
});

const FAKE_PERM_ALIASES = Object.freeze({
  admin: 'administrator',
  administrator: 'administrator',
  all: 'administrator',
  ban: 'ban_members',
  banmembers: 'ban_members',
  ban_members: 'ban_members',
  softban: 'ban_members',
  unban: 'ban_members',
  kick: 'kick_members',
  kickmembers: 'kick_members',
  kick_members: 'kick_members',
  mute: 'moderate_members',
  unmute: 'moderate_members',
  timeout: 'moderate_members',
  moderatemembers: 'moderate_members',
  moderate_members: 'moderate_members',
  purge: 'manage_messages',
  clear: 'manage_messages',
  managemessages: 'manage_messages',
  manage_messages: 'manage_messages',
  lock: 'manage_channels',
  unlock: 'manage_channels',
  lockdown: 'manage_channels',
  nuke: 'manage_channels',
  slowmode: 'manage_channels',
  managechannels: 'manage_channels',
  manage_channels: 'manage_channels',
  nick: 'manage_nicknames',
  forcenick: 'manage_nicknames',
  managenicknames: 'manage_nicknames',
  manage_nicknames: 'manage_nicknames',
  role: 'manage_roles',
  roles: 'manage_roles',
  strip: 'manage_roles',
  manageroles: 'manage_roles',
  manage_roles: 'manage_roles',
  jail: 'jail',
  unjail: 'jail',
  warn: 'warn',
  warns: 'warn',
  clearwarns: 'warn',
  imute: 'imute',
  rmute: 'imute',
  mediamute: 'imute',
  bypass: 'bypass_filter',
  bypassfilter: 'bypass_filter',
  bypass_filter: 'bypass_filter',
  filterbypass: 'bypass_filter',
  ignorefilter: 'bypass_filter',
  viewlogs: 'view_logs',
  view_logs: 'view_logs',
  modlogs: 'view_logs',
  cases: 'view_logs',
});

// Mapping from moderation actionKey -> accepted fake permission keys
const ACTION_TO_FAKE_PERMS = Object.freeze({
  ban:      ['ban_members'],
  unban:    ['ban_members'],
  softban:  ['ban_members'],
  kick:     ['kick_members'],
  mute:     ['moderate_members'],
  unmute:   ['moderate_members'],
  warn:     ['warn', 'moderate_members'],
  purge:    ['manage_messages'],
  lock:     ['manage_channels'],
  unlock:   ['manage_channels'],
  slowmode: ['manage_channels'],
  lockdown: ['manage_channels'],
  nuke:     ['manage_channels'],
  nick:     ['manage_nicknames'],
  forcenick:['manage_nicknames'],
  jail:     ['jail', 'moderate_members'],
  unjail:   ['jail', 'moderate_members'],
  imute:    ['imute', 'manage_messages'],
  rmute:    ['imute', 'manage_messages'],
  hardban:  ['administrator'],
  unbanall: ['administrator'],
  strip:    ['administrator', 'manage_roles'],
  view_logs:['view_logs'],
});

function emojiOf(cfg, key) {
  return cfg?.emojis?.[key] || EMOJIS[key] || '';
}

function resolveColor(cfg) {
  return typeof cfg?.embed_color === 'number' ? cfg.embed_color : DEFAULT_EMBED_COLOR;
}

function normalizeFakePerm(raw) {
  if (!raw) return null;
  const cleaned = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (FAKE_PERM_DEFS[cleaned]) return cleaned;
  const compact = cleaned.replace(/_/g, '');
  return FAKE_PERM_ALIASES[cleaned] || FAKE_PERM_ALIASES[compact] || null;
}

function parseFakePermInput(raw) {
  const tokens = String(raw || '')
    .split(/[,\s]+/)
    .map(t => t.trim())
    .filter(Boolean);

  const valid = [];
  const invalid = [];
  for (const tok of tokens) {
    const norm = normalizeFakePerm(tok);
    if (norm) {
      if (!valid.includes(norm)) valid.push(norm);
    } else {
      invalid.push(tok);
    }
  }
  return { valid, invalid };
}

function discordPermToFakePerm(requiredPerm) {
  if (!requiredPerm) return null;
  if (requiredPerm === P.Administrator || requiredPerm === 'Administrator') return 'administrator';
  if (requiredPerm === P.BanMembers || requiredPerm === 'BanMembers') return 'ban_members';
  if (requiredPerm === P.KickMembers || requiredPerm === 'KickMembers') return 'kick_members';
  if (requiredPerm === P.ModerateMembers || requiredPerm === 'ModerateMembers') return 'moderate_members';
  if (requiredPerm === P.ManageMessages || requiredPerm === 'ManageMessages') return 'manage_messages';
  if (requiredPerm === P.ManageChannels || requiredPerm === 'ManageChannels') return 'manage_channels';
  if (requiredPerm === P.ManageNicknames || requiredPerm === 'ManageNicknames') return 'manage_nicknames';
  if (requiredPerm === P.ManageRoles || requiredPerm === 'ManageRoles') return 'manage_roles';
  return null;
}

function getMemberFakePerms(member, cfg) {
  const granted = new Set();
  if (!member || !cfg) return granted;

  const roleMap = cfg.fake_permissions && typeof cfg.fake_permissions === 'object'
    ? cfg.fake_permissions
    : {};
  if (member.roles?.cache) {
    for (const rid of member.roles.cache.keys()) {
      const list = roleMap[rid];
      if (Array.isArray(list)) {
        for (const p of list) granted.add(p);
      }
    }
  }

  const userMap = cfg.fake_user_permissions && typeof cfg.fake_user_permissions === 'object'
    ? cfg.fake_user_permissions
    : {};
  const userList = userMap[member.id];
  if (Array.isArray(userList)) {
    for (const p of userList) granted.add(p);
  }

  return granted;
}

function hasFakePermission(member, cfg, requiredPerm = null, actionKey = null) {
  if (!member || !cfg) return false;
  const granted = getMemberFakePerms(member, cfg);
  if (granted.size === 0) return false;
  if (granted.has('administrator')) return true;

  if (actionKey) {
    const allowed = ACTION_TO_FAKE_PERMS[String(actionKey).toLowerCase()] || [];
    if (allowed.some(k => granted.has(k))) return true;
  }

  const mapped = discordPermToFakePerm(requiredPerm);
  if (mapped && granted.has(mapped)) return true;

  return false;
}

function hasBypassFilterPerm(member, cfg) {
  if (!member || !cfg) return false;
  const granted = getMemberFakePerms(member, cfg);
  return granted.has('administrator') || granted.has('bypass_filter');
}

function canManageFakePerms(member) {
  if (!member) return false;
  if (OWNER_ID && member.id === OWNER_ID) return true;
  if (member.guild?.ownerId && member.id === member.guild.ownerId) return true;
  return false;
}

function replyOwnerOnlyFakePerm(target, cfg) {
  return replyV2(target, v2Notice(
    `${emojiOf(cfg, 'modLock')}   only the **server owner** or **bot owner** can manage fake permissions.`
  ), { ephemeral: true });
}

function mutateTargetFakePerms(guildId, targetKind, targetId, mode, permList) {
  const cfg = DB.getConfig(guildId);
  const field = targetKind === 'user' ? 'fake_user_permissions' : 'fake_permissions';
  const map = { ...(cfg[field] || {}) };
  const current = new Set(Array.isArray(map[targetId]) ? map[targetId] : []);

  if (mode === 'add') {
    for (const p of permList) current.add(p);
  } else if (mode === 'remove') {
    for (const p of permList) current.delete(p);
  } else if (mode === 'set') {
    current.clear();
    for (const p of permList) current.add(p);
  } else if (mode === 'clear') {
    current.clear();
  }

  if (current.size === 0) {
    delete map[targetId];
  } else {
    map[targetId] = [...current];
  }

  DB.setConfigField(guildId, field, map);
  return map[targetId] || [];
}

function formatPermBadges(perms) {
  if (!perms?.length) return '*none*';
  return perms.map(p => `\`${p}\``).join('  ·  ');
}

function buildFakePermOverview(guild, cfg, filterTarget = null) {
  const key = emojiOf(cfg, 'key');
  const sp = emojiOf(cfg, 'sparkle');
  const roleMap = cfg.fake_permissions || {};
  const userMap = cfg.fake_user_permissions || {};

  if (filterTarget) {
    const map = filterTarget.kind === 'user' ? userMap : roleMap;
    const list = Array.isArray(map[filterTarget.id]) ? map[filterTarget.id] : [];
    const mention = filterTarget.kind === 'user' ? `<@${filterTarget.id}>` : `<@&${filterTarget.id}>`;
    return v2ModPanel({
      title: `${key}   **fake permissions**  ·  ${mention}`,
      body:
        `${sp}   **assigned (${list.length})**\n` +
        `${formatPermBadges(list)}`,
      footer: 'bot-only permissions · does not modify discord role settings',
      accentColor: resolveColor(cfg),
    });
  }

  const roleLines = Object.entries(roleMap)
    .filter(([, arr]) => Array.isArray(arr) && arr.length > 0)
    .map(([rid, arr]) => `▸ <@&${rid}>\n  ${formatPermBadges(arr)}`);

  const userLines = Object.entries(userMap)
    .filter(([, arr]) => Array.isArray(arr) && arr.length > 0)
    .map(([uid, arr]) => `▸ <@${uid}>\n  ${formatPermBadges(arr)}`);

  const sections = [
    `${sp}   **roles (${roleLines.length})**\n` +
    (roleLines.length ? roleLines.join('\n') : '*no role fake permissions configured*'),
  ];

  if (userLines.length) {
    sections.push(
      `${sp}   **users (${userLines.length})**\n` +
      userLines.join('\n')
    );
  }

  return v2ModPanel({
    title: `${key}   **fake permissions**`,
    subtitle: 'grant zuko-only permissions to roles or users without real discord permissions',
    sections,
    footer: 'use /fakeperm perms to see available permission keys',
    accentColor: resolveColor(cfg),
  });
}

function buildFakePermCatalog(cfg) {
  const key = emojiOf(cfg, 'key');
  const sp = emojiOf(cfg, 'sparkle');
  const lines = Object.entries(FAKE_PERM_DEFS).map(
    ([id, meta]) => `${sp}   \`${id}\`  —  ${meta.desc}`
  );
  return v2ModPanel({
    title: `${key}   **available fake permissions**`,
    subtitle: 'bleed-style zuko-only permissions',
    body: lines.join('\n'),
    footer: 'example: /fakeperm add role:@Mod permissions:ban_members, kick_members, jail',
    accentColor: resolveColor(cfg),
  });
}

async function handleFakePermAction({ target, guild, actor, mode, targetRole, targetUser, permsRaw }) {
  const cfg = DB.getConfig(guild.id);
  if (!canManageFakePerms(actor)) {
    return replyOwnerOnlyFakePerm(target, cfg);
  }

  if (mode === 'perms' || mode === 'catalog') {
    return replyV2(target, buildFakePermCatalog(cfg), { ephemeral: true });
  }

  const chosen = targetRole
    ? { kind: 'role', id: targetRole.id, mention: `<@&${targetRole.id}>`, name: `@${targetRole.name}` }
    : targetUser
      ? { kind: 'user', id: targetUser.id, mention: `<@${targetUser.id}>`, name: targetUser.tag || targetUser.id }
      : null;

  if (mode === 'menu' || (mode === 'list' && !chosen)) {
    const { buildFakePermsMenu } = require('./bleedSubMenus');
    const actorId = target?.user?.id || target?.author?.id || actor?.id;
    return target.reply({ ...buildFakePermsMenu(guild, actorId, cfg, 0), allowedMentions: { parse: [] } }).catch(() => {});
  }

  if (mode === 'list') {
    return replyV2(target, buildFakePermOverview(guild, cfg, chosen), { ephemeral: false });
  }

  if (!chosen) {
    return replyV2(target, v2Notice(
      `${emojiOf(cfg, 'cross')}   specify a **role** or **user** target.`
    ), { ephemeral: true });
  }

  const check = emojiOf(cfg, 'check');
  const cross = emojiOf(cfg, 'cross');
  const keyEmoji = emojiOf(cfg, 'key');

  if (mode === 'clear') {
    mutateTargetFakePerms(guild.id, chosen.kind, chosen.id, 'clear', []);
    return replyV2(target, v2ModPanel({
      title: `${keyEmoji}   **fake permissions cleared**`,
      body: `${check}   removed all fake permissions from ${chosen.mention}.`,
      footer: 'bot-only permissions updated',
      accentColor: resolveColor(cfg),
    }), { allowedMentions: { parse: [] } });
  }

  const { valid, invalid } = parseFakePermInput(permsRaw);
  if (!valid.length) {
    return replyV2(target, v2Notice(
      `${cross}   no valid permission keys found${invalid.length ? ` (${invalid.map(x => `\`${x}\``).join(', ')})` : ''}. use \`/fakeperm perms\` to see the list.`
    ), { ephemeral: true });
  }

  const updated = mutateTargetFakePerms(guild.id, chosen.kind, chosen.id, mode, valid);
  const verb = mode === 'add' ? 'granted' : 'revoked';
  const warnNote = invalid.length ? `\n-# ignored unknown: ${invalid.map(x => `\`${x}\``).join(', ')}` : '';

  return replyV2(target, v2ModPanel({
    title: `${keyEmoji}   **fake permissions ${verb}**  ·  ${chosen.mention}`,
    body:
      `${check}   **${verb}**  ·  ${formatPermBadges(valid)}\n` +
      `▸ **current**  ·  ${formatPermBadges(updated)}${warnNote}`,
    footer: `managed by ${actor.user?.tag || actor.id}`,
    accentColor: resolveColor(cfg),
  }), { allowedMentions: { parse: [] } });
}

async function handleFakePermSlash(client, interaction) {
  const sub = interaction.options.getSubcommand();
  const targetRole = interaction.options.getRole('role');
  const targetUser = interaction.options.getUser('user');
  const permsRaw = interaction.options.getString('permissions') || '';
  return handleFakePermAction({
    target: interaction,
    guild: interaction.guild,
    actor: interaction.member,
    mode: sub,
    targetRole,
    targetUser,
    permsRaw,
  });
}

async function handleFakePermPrefix(client, message, args, cfg) {
  const sub = String(args[0] || 'list').toLowerCase();
  if (['perms', 'catalog', 'help'].includes(sub)) {
    return handleFakePermAction({
      target: message,
      guild: message.guild,
      actor: message.member,
      mode: 'perms',
    });
  }

  if (!canManageFakePerms(message.member)) {
    return replyOwnerOnlyFakePerm(message, cfg);
  }

  const mode = ['add', 'grant', 'give'].includes(sub) ? 'add'
    : ['remove', 'rem', 'revoke', 'del', 'delete'].includes(sub) ? 'remove'
      : ['clear', 'reset'].includes(sub) ? 'clear'
        : ['menu', 'config'].includes(sub) ? 'menu'
          : 'list';

  // Resolve target role or user from remaining args or mentions
  const rest = mode === 'list' && !['list', 'show'].includes(sub) ? args : args.slice(1);
  let targetRole = message.mentions.roles?.first() || null;
  let targetUser = message.mentions.users?.first() || null;
  let consumedIdx = -1;

  if (!targetRole && !targetUser && rest[0]) {
    const rawId = rest[0].replace(/[<@!&>]/g, '');
    if (/^\d{17,20}$/.test(rawId)) {
      targetRole = message.guild.roles.cache.get(rawId) || null;
      if (!targetRole) {
        targetUser = client.users.cache.get(rawId) || await client.users.fetch(rawId).catch(() => null);
      }
      consumedIdx = 0;
    } else {
      const q = rest[0].toLowerCase();
      targetRole = message.guild.roles.cache.find(r => r.name.toLowerCase() === q) || null;
      if (targetRole) consumedIdx = 0;
    }
  } else if (rest[0] && /^<@!?&?\d{17,20}>$/.test(rest[0])) {
    consumedIdx = 0;
  }

  const permTokens = consumedIdx === 0 ? rest.slice(1) : rest.filter(t => !/^<@!?&?\d{17,20}>$/.test(t));
  const permsRaw = permTokens.join(' ');

  return handleFakePermAction({
    target: message,
    guild: message.guild,
    actor: message.member,
    mode,
    targetRole,
    targetUser,
    permsRaw,
  });
}

function getFakePermAutocompleteChoices(query) {
  const q = String(query || '').trim().toLowerCase();
  const entries = Object.entries(FAKE_PERM_DEFS);
  const filtered = entries.filter(([k, v]) => !q || k.includes(q) || v.label.toLowerCase().includes(q));
  return filtered.slice(0, 25).map(([k, v]) => ({
    name: `${k} — ${v.desc}`.slice(0, 100),
    value: k,
  }));
}

module.exports = {
  FAKE_PERM_DEFS,
  FAKE_PERM_ALIASES,
  ACTION_TO_FAKE_PERMS,
  normalizeFakePerm,
  parseFakePermInput,
  getMemberFakePerms,
  hasFakePermission,
  hasBypassFilterPerm,
  canManageFakePerms,
  mutateTargetFakePerms,
  buildFakePermOverview,
  buildFakePermCatalog,
  handleFakePermSlash,
  handleFakePermPrefix,
  getFakePermAutocompleteChoices,
};
