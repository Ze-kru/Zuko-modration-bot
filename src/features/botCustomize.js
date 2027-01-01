'use strict';

const net = require('net');
const DB = require('../../db');
const { BOT_NAME } = require('../constants');
const { logInfo, logWarn } = require('../logger');
const { getEmoji, getEmbedColor, getPrefix } = require('../utils');
const { v2ModPanel } = require('../v2');

const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB Discord cap

// Mathematical / aesthetic Unicode display name style transformers
const STYLE_META = Object.freeze({
  plain:        { label: 'Plain (Default)', sample: 'Zuko' },
  smallcaps:    { label: 'Small Caps',      sample: 'ᴢᴜᴋᴏ' },
  serif_bold:   { label: 'Serif Bold',      sample: '𝐙𝐮𝐤𝐨' },
  serif_italic: { label: 'Serif Italic',    sample: '𝑍𝑢𝑘𝑜' },
  serif_bi:     { label: 'Serif Bold Italic', sample: '𝒁𝒖𝒌𝒐' },
  sans_bold:    { label: 'Sans Bold',       sample: '𝗭𝘂𝗸𝗼' },
  sans_italic:  { label: 'Sans Italic',     sample: '𝘡𝘶𝘬𝘰' },
  script:       { label: 'Script',          sample: '𝒵𝓊𝓀𝑜' },
  script_bold:  { label: 'Script Bold',     sample: '𝓩𝓾𝓴𝓸' },
  fraktur:      { label: 'Gothic / Fraktur', sample: '𝔷𝔲𝔨𝔬' },
  fraktur_bold: { label: 'Gothic Bold',     sample: '𝖅𝖚𝖐𝖔' },
  mono:         { label: 'Monospace',       sample: '𝚉𝚞𝚔𝚘' },
  double:       { label: 'Double Struck',   sample: 'ℤ𝕦𝕜𝕠' },
  bubble:       { label: 'Bubble / Circled', sample: 'Ⓩⓤⓚⓞ' },
});

const SMALLCAPS_MAP = {
  a: 'ᴀ', b: 'ʙ', c: 'ᴄ', d: 'ᴅ', e: 'ᴇ', f: 'ғ', g: 'ɢ', h: 'ʜ', i: 'ɪ',
  j: 'ᴊ', k: 'ᴋ', l: 'ʟ', m: 'ᴍ', n: 'ɴ', o: 'ᴏ', p: 'ᴘ', q: 'ǫ', r: 'ʀ',
  s: 's', t: 'ᴛ', u: 'ᴜ', v: 'ᴠ', w: 'ᴡ', x: 'x', y: 'ʏ', z: 'ᴢ',
};

// Unicode codepoint bases + exceptions for mathematical blocks
const SCRIPT_EXC = { B: 0x212C, E: 0x2130, F: 0x2131, H: 0x210B, I: 0x2110, L: 0x2112, M: 0x2133, R: 0x211B, e: 0x212F, g: 0x210A, o: 0x2134 };
const FRAKTUR_EXC = { C: 0x212D, H: 0x210C, I: 0x2111, R: 0x211C, Z: 0x2128 };
const DOUBLE_EXC  = { C: 0x2102, H: 0x210D, N: 0x2115, P: 0x2119, Q: 0x211A, R: 0x211D, Z: 0x2124 };

function mapLinearBlock(ch, upperBase, lowerBase, digitBase = null, exceptions = null) {
  if (exceptions && exceptions[ch]) return String.fromCodePoint(exceptions[ch]);
  const code = ch.charCodeAt(0);
  if (code >= 65 && code <= 90) return String.fromCodePoint(upperBase + (code - 65));
  if (code >= 97 && code <= 122) return String.fromCodePoint(lowerBase + (code - 97));
  if (digitBase !== null && code >= 48 && code <= 57) return String.fromCodePoint(digitBase + (code - 48));
  return ch;
}

function transformChar(ch, styleKey) {
  switch (styleKey) {
    case 'smallcaps':
      return SMALLCAPS_MAP[ch.toLowerCase()] || ch;
    case 'serif_bold':
      return mapLinearBlock(ch, 0x1D400, 0x1D41A, 0x1D7CE);
    case 'serif_italic':
      if (ch === 'h') return '\u210E';
      return mapLinearBlock(ch, 0x1D434, 0x1D44E);
    case 'serif_bi':
      return mapLinearBlock(ch, 0x1D468, 0x1D482);
    case 'sans_bold':
      return mapLinearBlock(ch, 0x1D5D4, 0x1D5EE, 0x1D7EC);
    case 'sans_italic':
      return mapLinearBlock(ch, 0x1D608, 0x1D622);
    case 'script':
      return mapLinearBlock(ch, 0x1D49C, 0x1D4B6, null, SCRIPT_EXC);
    case 'script_bold':
      return mapLinearBlock(ch, 0x1D4D0, 0x1D4EA);
    case 'fraktur':
      return mapLinearBlock(ch, 0x1D504, 0x1D51E, null, FRAKTUR_EXC);
    case 'fraktur_bold':
      return mapLinearBlock(ch, 0x1D56C, 0x1D586);
    case 'mono':
      return mapLinearBlock(ch, 0x1D670, 0x1D68A, 0x1D7F6);
    case 'double':
      return mapLinearBlock(ch, 0x1D538, 0x1D552, 0x1D7D8, DOUBLE_EXC);
    case 'bubble':
      if (ch === '0') return '\u24EA';
      return mapLinearBlock(ch, 0x24B6, 0x24D0, 0x2460 - 1);
    default:
      return ch;
  }
}

/**
 * Transforms text into a stylized Unicode display name and safely clamps to Discord's 32 UTF-16 code unit limit.
 */
function stylizeDisplayName(rawText, styleKey = 'plain', maxCodeUnits = 32) {
  const key = STYLE_META[styleKey] ? styleKey : 'plain';
  const input = String(rawText || '').trim();
  if (!input) return '';

  let out = '';
  for (const cp of input) {
    const mapped = key === 'plain' ? cp : transformChar(cp, key);
    if (out.length + mapped.length > maxCodeUnits) break;
    out += mapped;
  }
  return out.trim();
}

function isBlockedPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (net.isIPv4(h)) {
    const parts = h.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
  }
  if (net.isIPv6(h) && (h === '::1' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd'))) {
    return true;
  }
  return false;
}

function detectImageMime(buf, headerMime = '') {
  if (buf.length >= 6) {
    const head = buf.subarray(0, 6).toString('ascii');
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
  }
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) {
    return 'image/png';
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  if (buf.length >= 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) {
    return 'image/jpeg';
  }
  const cleanHeader = String(headerMime || '').split(';')[0].trim().toLowerCase();
  if (['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp'].includes(cleanHeader)) {
    return cleanHeader === 'image/jpg' ? 'image/jpeg' : cleanHeader;
  }
  return null;
}

async function fetchImageDataUri(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (s.startsWith('data:image/')) {
    if (s.length > MAX_IMAGE_BYTES * 1.4) {
      return { ok: false, error: 'image data URI exceeds the 10 MB limit.' };
    }
    return { ok: true, dataUri: s };
  }

  let parsed;
  try {
    parsed = new URL(s);
  } catch (_) {
    return { ok: false, error: 'invalid image URL — provide an `https://` image link or attach an image.' };
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || isBlockedPrivateHost(parsed.hostname)) {
    return { ok: false, error: 'image URL must be a public `http://` or `https://` address.' };
  }

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 10_000);
  try {
    const res = await fetch(parsed.toString(), { signal: ac.signal });
    if (!res.ok) {
      return { ok: false, error: `failed downloading image (HTTP ${res.status}).` };
    }
    const lenHdr = Number(res.headers.get('content-length') || 0);
    if (lenHdr > MAX_IMAGE_BYTES) {
      return { ok: false, error: 'image is larger than Discord\'s 10 MB limit.' };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > MAX_IMAGE_BYTES) {
      return { ok: false, error: !buf.length ? 'downloaded file was empty.' : 'image is larger than Discord\'s 10 MB limit.' };
    }
    const mime = detectImageMime(buf, res.headers.get('content-type'));
    if (!mime) {
      return { ok: false, error: 'file is not a supported image (use PNG, JPG, WEBP, or GIF).' };
    }
    return { ok: true, dataUri: `data:${mime};base64,${buf.toString('base64')}`, mime };
  } catch (err) {
    return { ok: false, error: `could not fetch image: ${err.message}` };
  } finally {
    clearTimeout(timer);
  }
}

function getStoredBotProfile(cfg = {}) {
  const raw = cfg?.bot_profile && typeof cfg.bot_profile === 'object' ? cfg.bot_profile : {};
  return {
    base_name: String(raw.base_name || '').trim(),
    name_style: STYLE_META[raw.name_style] ? raw.name_style : 'plain',
    nick: String(raw.nick || '').trim(),
    bio: String(raw.bio || '').trim(),
    avatar_url: String(raw.avatar_url || '').trim(),
    banner_url: String(raw.banner_url || '').trim(),
  };
}

function formatDiscordCustomizeError(err) {
  const msg = String(err?.message || err || 'Discord rejected the profile update.');
  if (/rate limit|retry|too fast|429/i.test(msg)) {
    return 'Discord rate-limited profile changes for a few minutes — please try again shortly.';
  }
  if (/Missing Permissions|50013/i.test(msg)) {
    return 'Zuko lacks **Change Nickname** permission in this server to update its server nickname.';
  }
  return msg;
}

/**
 * Updates Zuko's per-server profile (avatar, banner, bio, nickname + optional font style)
 * via Discord's Modify Current Member endpoint (`guild.members.editMe`).
 */
async function applyGuildBotProfile(guild, actorUser, opts = {}) {
  const cfg = DB.getConfig(guild.id) || {};
  const prev = getStoredBotProfile(cfg);
  const patch = {};
  const nextMeta = { ...prev };

  // Server Avatar
  if (opts.resetAvatar) {
    patch.avatar = null;
    nextMeta.avatar_url = '';
  } else if (opts.avatarUrl) {
    const img = await fetchImageDataUri(opts.avatarUrl);
    if (!img.ok) return img;
    patch.avatar = img.dataUri;
    nextMeta.avatar_url = String(opts.avatarUrl).startsWith('http') ? String(opts.avatarUrl).trim() : '';
  }

  // Server Banner
  if (opts.resetBanner) {
    patch.banner = null;
    nextMeta.banner_url = '';
  } else if (opts.bannerUrl) {
    const img = await fetchImageDataUri(opts.bannerUrl);
    if (!img.ok) return img;
    patch.banner = img.dataUri;
    nextMeta.banner_url = String(opts.bannerUrl).startsWith('http') ? String(opts.bannerUrl).trim() : '';
  }

  // Server Bio
  if (opts.resetBio) {
    patch.bio = null;
    nextMeta.bio = '';
  } else if (opts.bio !== undefined && opts.bio !== null) {
    const cleanBio = String(opts.bio).trim().slice(0, 190);
    patch.bio = cleanBio || null;
    nextMeta.bio = cleanBio;
  }

  // Server Display Name + Style
  if (opts.resetName) {
    patch.nick = null;
    nextMeta.base_name = '';
    nextMeta.name_style = 'plain';
    nextMeta.nick = '';
  } else if (opts.name !== undefined || opts.style !== undefined) {
    const styleKey = opts.style && STYLE_META[opts.style] ? opts.style : prev.name_style;
    const rawBase = opts.name !== undefined
      ? String(opts.name).trim()
      : (prev.base_name || guild.members.me?.nickname || guild.client?.user?.username || BOT_NAME);
    if (!rawBase) {
      patch.nick = null;
      nextMeta.base_name = '';
      nextMeta.nick = '';
    } else {
      const styled = stylizeDisplayName(rawBase, styleKey, 32);
      if (!styled) return { ok: false, error: 'display name cannot be empty.' };
      patch.nick = styled;
      nextMeta.base_name = rawBase.slice(0, 32);
      nextMeta.name_style = styleKey;
      nextMeta.nick = styled;
    }
  }

  if (!Object.keys(patch).length) {
    return { ok: false, error: 'no customization changes provided.' };
  }

  try {
    if (typeof guild.members?.editMe === 'function') {
      await guild.members.editMe({ ...patch, reason: `Customized by ${actorUser?.tag || actorUser?.id || 'admin'}` });
    } else if (guild.client?.rest) {
      await guild.client.rest.patch(`/guilds/${guild.id}/members/@me`, { body: patch });
    }
  } catch (err) {
    logWarn('CUSTOMIZE', `[${guild.name}] editMe failed: ${err.message}`);
    return { ok: false, error: formatDiscordCustomizeError(err) };
  }

  nextMeta.updated_by = actorUser?.id || null;
  nextMeta.updated_at = Date.now();
  DB.setConfigField(guild.id, 'bot_profile', nextMeta);
  logInfo('CUSTOMIZE', `[${guild.name}] Updated server bot profile (${Object.keys(patch).join(', ')}) by ${actorUser?.tag || actorUser?.id}`);
  return { ok: true, profile: nextMeta, updatedFields: Object.keys(patch) };
}

async function resetGuildBotProfile(guild, actorUser) {
  return applyGuildBotProfile(guild, actorUser, {
    resetAvatar: true,
    resetBanner: true,
    resetBio: true,
    resetName: true,
  });
}

/**
 * Updates Zuko's global Discord application user profile (Bot Owner ONLY).
 */
async function applyGlobalBotProfile(client, actorUser, opts = {}) {
  const patch = {};
  if (opts.resetAvatar) patch.avatar = null;
  else if (opts.avatarUrl) {
    const img = await fetchImageDataUri(opts.avatarUrl);
    if (!img.ok) return img;
    patch.avatar = img.dataUri;
  }

  if (opts.resetBanner) patch.banner = null;
  else if (opts.bannerUrl) {
    const img = await fetchImageDataUri(opts.bannerUrl);
    if (!img.ok) return img;
    patch.banner = img.dataUri;
  }

  if (opts.username) {
    const uname = String(opts.username).trim().slice(0, 32);
    if (uname.length < 2) return { ok: false, error: 'bot username must be 2–32 characters.' };
    patch.username = uname;
  }

  if (!Object.keys(patch).length) {
    return { ok: false, error: 'no global profile changes provided.' };
  }

  try {
    await client.user.edit(patch);
  } catch (err) {
    logWarn('CUSTOMIZE', `Global bot profile edit failed: ${err.message}`);
    return { ok: false, error: formatDiscordCustomizeError(err) };
  }

  logInfo('CUSTOMIZE', `Global bot profile updated (${Object.keys(patch).join(', ')}) by ${actorUser?.tag || actorUser?.id}`);
  return { ok: true, updatedFields: Object.keys(patch) };
}

function buildCustomizeViewPanel(guild, cfg) {
  const sp = getEmoji(cfg, 'sparkle');
  const pin = getEmoji(cfg, 'pin');
  const me = guild.members?.me;
  const stored = getStoredBotProfile(cfg);
  const px = getPrefix(cfg);

  const displayName = me?.displayName || stored.nick || guild.client?.user?.username || BOT_NAME;
  const guildAv = me?.avatarURL?.({ size: 512, forceStatic: false }) || null;
  const guildBan = me?.bannerURL?.({ size: 1024, forceStatic: false }) || null;
  const styleLabel = STYLE_META[stored.name_style]?.label || 'Plain (Default)';

  const lines = [
    `${sp}   **display name**  ·  \`${displayName}\``,
    `${sp}   **name style**  ·  \`${styleLabel}\``,
    `${sp}   **server bio**  ·  ${stored.bio ? `> *${stored.bio}*` : '*default*'}`,
    `${pin}   **server avatar**  ·  ${guildAv ? `[custom image](${guildAv})` : '*using global avatar*'}`,
    `${pin}   **server banner**  ·  ${guildBan ? `[custom banner](${guildBan})` : '*using global banner*'}`,
  ];

  return v2ModPanel({
    title: `${getEmoji(cfg, 'sparkle')}   **bot server profile  ·  ${guild.name}**`,
    subtitle: 'per-server avatar, banner, bio & stylized display name',
    body: lines.join('\n'),
    thumbnailUrl: guildAv || me?.displayAvatarURL?.({ size: 256 }) || null,
    imageUrl: guildBan || null,
    footer: `customize via /customize or ${px}customize <avatar|banner|bio|name|namestyle|reset>`,
    accentColor: getEmbedColor(cfg),
  });
}

function buildStyleCatalogPanel(cfg, sampleWord = 'Zuko') {
  const sp = getEmoji(cfg, 'sparkle');
  const lines = Object.entries(STYLE_META).map(([key, meta]) => {
    const preview = stylizeDisplayName(sampleWord, key, 32);
    return `${sp}   \`${key.padEnd(13, ' ')}\`  ·  **${preview}**  *(${meta.label})*`;
  }).join('\n');

  return v2ModPanel({
    title: `${getEmoji(cfg, 'sparkle')}   **display name font styles**`,
    body: lines,
    footer: `usage: /customize namestyle style:<name> or ${getPrefix(cfg)}customize namestyle <style> [text]`,
    accentColor: getEmbedColor(cfg),
  });
}

module.exports = {
  STYLE_META,
  stylizeDisplayName,
  fetchImageDataUri,
  getStoredBotProfile,
  applyGuildBotProfile,
  resetGuildBotProfile,
  applyGlobalBotProfile,
  buildCustomizeViewPanel,
  buildStyleCatalogPanel,
};
