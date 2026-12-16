'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } = require('discord.js');
const DB = require('../db');
const { DEFAULT_EMBED_COLOR, COMPONENTS_V2_FLAG, EPHEMERAL_FLAG } = require('./constants');

function v2Text(content) {
  return { type: 10, content: String(content) };
}

function v2Separator(divider = false, spacing = 1) {
  return { type: 14, divider, spacing };
}

function v2Section(lines, accessory) {
  const texts = Array.isArray(lines) ? lines : [lines];
  return {
    type: 9,
    components: texts.map(t => (typeof t === 'string' ? v2Text(t) : t)),
    accessory,
  };
}

function v2Thumbnail(url) {
  return { type: 11, media: { url } };
}

function v2Media(url) {
  return { type: 12, items: [{ media: { url } }] };
}

function v2Container(components, accentColor = DEFAULT_EMBED_COLOR) {
  return {
    type: 17,
    accent_color: accentColor,
    components,
  };
}

function rowJson(builder) {
  return typeof builder?.toJSON === 'function' ? builder.toJSON() : builder;
}

function resolveGuildColor(guildId) {
  if (!guildId) return DEFAULT_EMBED_COLOR;
  const cfg = DB.getConfig(guildId);
  return typeof cfg?.embed_color === 'number' ? cfg.embed_color : DEFAULT_EMBED_COLOR;
}

/**
 * Plain-aesthetic Components V2 panel builder:
 * airy line spacing, clean typography, single general guild color, no rainbow accents.
 */
function v2Panel({
  title = null,
  subtitle = null,
  body = null,
  sections = null,
  footer = null,
  thumbnailUrl = null,
  imageUrl = null,
  bannerUrl = null,
  innerRows = [],
  outerRows = [],
  accentColor = DEFAULT_EMBED_COLOR,
  dividers = false,
}) {
  const inner = [];

  if (bannerUrl) {
    inner.push(v2Media(bannerUrl));
  }

  if (title || subtitle) {
    const hdr = [
      title ? `${title}` : null,
      subtitle ? `-# ${subtitle}` : null,
    ].filter(Boolean).join('\n');

    if (inner.length) inner.push(v2Separator(dividers, 1));
    if (thumbnailUrl) {
      inner.push(v2Section([hdr], v2Thumbnail(thumbnailUrl)));
    } else {
      inner.push(v2Text(hdr));
    }
  }

  if (body) {
    if (inner.length) inner.push(v2Separator(dividers, 1));
    inner.push(v2Text(body));
  }

  if (Array.isArray(sections)) {
    for (const sec of sections) {
      if (!sec) continue;
      if (inner.length) inner.push(v2Separator(dividers, 1));
      inner.push(typeof sec === 'string' ? v2Text(sec) : sec);
    }
  }

  if (imageUrl) {
    inner.push(v2Media(imageUrl));
  }

  if (footer) {
    if (inner.length) inner.push(v2Separator(false, 1));
    inner.push(v2Text(`-# ${footer}`));
  }

  if (Array.isArray(innerRows) && innerRows.length) {
    if (inner.length) inner.push(v2Separator(false, 1));
    for (const r of innerRows) {
      if (r) inner.push(rowJson(r));
    }
  }

  const top = [v2Container(inner, accentColor)];
  for (const r of outerRows || []) {
    if (r) top.push(rowJson(r));
  }
  return top;
}

// Unified plain card for moderation, logs, appeals, and info panels — always uses general guild color
function v2ModPanel(opts = {}) {
  return v2Panel({
    ...opts,
    dividers: opts.dividers ?? false,
  });
}

// Plain V2 notice — always uses general guild color (no green/red/yellow variants)
function v2Notice(text, accentColor = DEFAULT_EMBED_COLOR) {
  return [v2Container([v2Text(text)], accentColor)];
}

function applyGuildColor(components, guildId) {
  const color = resolveGuildColor(guildId);
  if (!Array.isArray(components)) return components;
  return components.map(c => (c && c.type === 17)
    ? { ...c, accent_color: color }
    : c
  );
}

function v2Payload(components, { ephemeral = false, allowedMentions = undefined, guildId = null, preserveColors = false } = {}) {
  const finalComps = (!preserveColors && guildId) ? applyGuildColor(components, guildId) : components;
  const payload = {
    components: finalComps,
    flags: ephemeral ? (COMPONENTS_V2_FLAG | EPHEMERAL_FLAG) : COMPONENTS_V2_FLAG,
  };
  if (allowedMentions !== undefined) payload.allowedMentions = allowedMentions;
  return payload;
}

async function sendV2(target, components, opts = {}) {
  const guildId = opts.guildId || target?.guild?.id || null;
  return target.send(v2Payload(components, { ...opts, guildId })).catch(() => null);
}

async function replyV2(interactionOrMsg, components, opts = {}) {
  const guildId = opts.guildId || interactionOrMsg?.guild?.id || null;
  if (typeof interactionOrMsg.replied === 'boolean' || typeof interactionOrMsg.deferred === 'boolean') {
    const payload = v2Payload(components, { ...opts, guildId });
    if (interactionOrMsg.deferred || interactionOrMsg.replied) {
      return interactionOrMsg.editReply(payload).catch(() => null);
    }
    if (opts.fetchReply) payload.fetchReply = true;
    return interactionOrMsg.reply(payload).catch(() => null);
  }
  return interactionOrMsg.reply(v2Payload(components, { ...opts, guildId })).catch(() => null);
}

module.exports = {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  v2Text,
  v2Separator,
  v2Section,
  v2Thumbnail,
  v2Media,
  v2Container,
  v2Panel,
  v2ModPanel,
  v2Notice,
  resolveGuildColor,
  applyGuildColor,
  v2Payload,
  sendV2,
  replyV2,
};
