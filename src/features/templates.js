'use strict';

const https = require('https');
const { AttachmentBuilder, ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const DB = require('../../db');
const { COMPONENTS_V2_FLAG } = require('../constants');
const {
  parseHexColor, getEmbedColor, getEmoji, hasCommandAccess, isOwnerOrAdmin,
} = require('../utils');
const { v2Panel, v2Notice, replyV2 } = require('../v2');

const pendingTemplateForms = new Map(); // token -> { guildId, key, name, channelId, postNow, isEdit, expiresAt }

function getGuildTemplates(guildId) {
  return DB.getConfig(guildId)?.templates || {};
}

function normalizeTemplateKey(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .slice(0, 60);
}

function saveGuildTemplate(guildId, key, tpl) {
  const all = { ...getGuildTemplates(guildId) };
  if (tpl) all[key] = tpl;
  else delete all[key];
  DB.setConfigField(guildId, 'templates', all);
}

function downloadAttachmentText(url, maxBytes = 512 * 1024) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Attachment download failed (HTTP ${res.statusCode}).`));
      }
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          req.destroy(new Error('JSON attachment exceeds 512 KB limit.'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    req.on('error', reject);
    req.setTimeout(10_000, () => req.destroy(new Error('Attachment download timed out.')));
  });
}

function stripUnsupportedFields(node) {
  if (Array.isArray(node)) return node.map(stripUnsupportedFields);
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'flow' || k.startsWith('_')) continue; // Strip Discohook-internal flow & _key metadata
    out[k] = stripUnsupportedFields(v);
  }
  return out;
}

function downloadAttachmentBuffer(url, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Attachment download failed (HTTP ${res.statusCode}).`));
      }
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          req.destroy(new Error(`Image attachment exceeds ${(maxBytes / (1024 * 1024)).toFixed(0)} MB limit.`));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });
    req.on('error', reject);
    req.setTimeout(10_000, () => req.destroy(new Error('Attachment download timed out.')));
  });
}

function resolveAttachmentUrls(node, urlMap) {
  if (typeof node === 'string') {
    if (node.startsWith('attachment://')) {
      const name = node.slice('attachment://'.length).trim().toLowerCase();
      if (urlMap.has(name)) return urlMap.get(name);
    }
    return node;
  }
  if (Array.isArray(node)) return node.map(item => resolveAttachmentUrls(item, urlMap));
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) out[k] = resolveAttachmentUrls(v, urlMap);
  return out;
}

function collectAttachmentRefs(node, out = new Set()) {
  if (typeof node === 'string') {
    const m = /^attachment:\/\/(.+)$/i.exec(node.trim());
    if (m?.[1]) out.add(m[1].trim());
    return [...out];
  }
  if (Array.isArray(node)) {
    for (const item of node) collectAttachmentRefs(item, out);
  } else if (node && typeof node === 'object') {
    for (const v of Object.values(node)) collectAttachmentRefs(v, out);
  }
  return [...out];
}

function normalizeClassicEmbed(rawEmbed, fallbackColor) {
  if (!rawEmbed || typeof rawEmbed !== 'object') return null;
  const embed = stripUnsupportedFields({ ...rawEmbed });
  if (typeof embed.color === 'string') {
    const parsed = parseHexColor(embed.color);
    embed.color = parsed !== null ? parsed : fallbackColor;
  } else if (typeof embed.color !== 'number') {
    embed.color = fallbackColor;
  }
  if (typeof embed.description === 'string' && embed.description.trim() === '') delete embed.description;
  if (Array.isArray(embed.description)) embed.description = embed.description.join('\n');
  if (!embed.title && !embed.description && !embed.image?.url && !embed.thumbnail?.url && !embed.fields?.length && !embed.author?.name && !embed.footer?.text) {
    return null;
  }
  return embed;
}

function normalizeV2Containers(components, fallbackColor) {
  if (!Array.isArray(components)) return [];
  return components.map(c => {
    if (!c || typeof c !== 'object') return c;
    if (c.type === 17) {
      const next = { ...c };
      if (typeof next.accent_color === 'string') {
        const parsed = parseHexColor(next.accent_color);
        next.accent_color = parsed !== null ? parsed : fallbackColor;
      } else if (typeof next.accent_color !== 'number') {
        next.accent_color = fallbackColor;
      }
      return next;
    }
    return c;
  });
}

function parseTemplateInput(rawText, guildId, { allowPlainFallback = false } = {}) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'template code/content cannot be empty.' };
  }

  const cfg = DB.getConfig(guildId);
  const fallbackColor = getEmbedColor(cfg);

  let parsed = null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      return { ok: false, error: `invalid JSON syntax: ${err.message}` };
    }
  } else if (!allowPlainFallback) {
    return { ok: false, error: 'paste valid JSON (Components V2, Discohook, or Discord embed JSON).' };
  } else {
    return {
      ok: true,
      spec: {
        mode: 'plain',
        content: trimmed.slice(0, 2000),
      },
    };
  }

  // Map any real HTTPS attachment entries from Discohook exports (ignore browser-local blob: URLs)
  const httpsAttachmentMap = new Map();
  if (parsed && !Array.isArray(parsed) && Array.isArray(parsed.attachments)) {
    for (const att of parsed.attachments) {
      const fname = String(att?.filename || '').trim().toLowerCase();
      const url = String(att?.url || '').trim();
      if (fname && /^https?:\/\//i.test(url) && !/^http:\/\/localhost/i.test(url)) {
        httpsAttachmentMap.set(fname, url);
      }
    }
  }
  if (httpsAttachmentMap.size > 0) {
    parsed = resolveAttachmentUrls(parsed, httpsAttachmentMap);
  }

  // Allow wrapping a bare array of embeds or V2 components
  if (Array.isArray(parsed)) {
    if (!parsed.length) return { ok: false, error: 'JSON array cannot be empty.' };
    const looksLikeV2 = parsed.some(c => c && (c.type === 17 || c.type === 10 || c.type === 9 || c.type === 12 || c.type === 14));
    if (looksLikeV2) {
      return {
        ok: true,
        spec: {
          mode: 'v2',
          components: normalizeV2Containers(stripUnsupportedFields(parsed), fallbackColor),
        },
      };
    }
    const embeds = parsed.map(e => normalizeClassicEmbed(e, fallbackColor)).filter(Boolean).slice(0, 10);
    if (!embeds.length) return { ok: false, error: 'JSON array had no displayable embeds.' };
    return {
      ok: true,
      spec: { mode: 'classic', content: null, embeds },
    };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'JSON root must be an object (Discord embed, Discohook, or Components V2 JSON).' };
  }

  // Case 1: Components V2 JSON
  const isV2 = Array.isArray(parsed.components)
    && (((Number(parsed.flags) || 0) & COMPONENTS_V2_FLAG) === COMPONENTS_V2_FLAG
        || parsed.components.some(c => c && (c.type === 17 || c.type === 10 || c.type === 9 || c.type === 12 || c.type === 14)));

  if (isV2) {
    const cleanComps = normalizeV2Containers(stripUnsupportedFields(parsed.components), fallbackColor);
    if (!cleanComps.length) return { ok: false, error: 'V2 JSON `components` array cannot be empty.' };
    return {
      ok: true,
      spec: {
        mode: 'v2',
        components: cleanComps,
      },
    };
  }

  // Case 2: Bare single embed object
  if (!parsed.content && !parsed.embeds && (parsed.title || parsed.description || parsed.fields || parsed.image || parsed.thumbnail || parsed.author || parsed.footer)) {
    const embed = normalizeClassicEmbed(parsed, fallbackColor);
    if (!embed) return { ok: false, error: 'embed JSON has no displayable title, description, fields, or image.' };
    return {
      ok: true,
      spec: {
        mode: 'classic',
        content: null,
        embeds: [embed],
      },
    };
  }

  // Case 3: Standard Discord message JSON ({ content, embeds, components })
  const content = typeof parsed.content === 'string' && parsed.content.trim()
    ? parsed.content.slice(0, 2000)
    : null;
  const embeds = Array.isArray(parsed.embeds)
    ? parsed.embeds.map(e => normalizeClassicEmbed(e, fallbackColor)).filter(Boolean).slice(0, 10)
    : [];
  const components = Array.isArray(parsed.components) && parsed.components.length
    ? stripUnsupportedFields(parsed.components).slice(0, 5)
    : null;

  if (!content && !embeds.length) {
    return { ok: false, error: 'JSON must contain `content`, `embeds`, or Components V2 `components`.' };
  }

  return {
    ok: true,
    spec: {
      mode: 'classic',
      content,
      embeds,
      ...(components ? { components } : {}),
    },
  };
}

function applyTemplatePlaceholders(value, ctx) {
  if (typeof value === 'string') {
    return value
      .replace(/\{user\}/gi, `<@${ctx.userId}>`)
      .replace(/\{username\}/gi, ctx.username)
      .replace(/\{server\}/gi, ctx.serverName)
      .replace(/\{channel\}/gi, `<#${ctx.channelId}>`);
  }
  if (Array.isArray(value)) return value.map(item => applyTemplatePlaceholders(item, ctx));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = applyTemplatePlaceholders(v, ctx);
    return out;
  }
  return value;
}

function buildTemplateMessagePayload(tpl, guild, channel, actorUser, { allowPings = false, replyTo = null } = {}) {
  const allowedMentions = allowPings ? { parse: ['users', 'roles'] } : { parse: [] };
  const replyOpt = replyTo && /^\d{17,20}$/.test(replyTo)
    ? { reply: { messageReference: replyTo, failIfNotExists: false } }
    : {};

  const ctx = {
    userId: actorUser?.id || '',
    username: actorUser?.username || '',
    serverName: guild?.name || '',
    channelId: channel?.id || tpl.channelId || '',
  };

  if (tpl.spec) {
    if (tpl.spec.mode === 'v2') {
      return {
        components: applyTemplatePlaceholders(tpl.spec.components, ctx),
        flags: COMPONENTS_V2_FLAG,
        allowedMentions,
        ...replyOpt,
      };
    }
    if (tpl.spec.mode === 'classic') {
      const payload = { allowedMentions, ...replyOpt };
      if (tpl.spec.content) payload.content = applyTemplatePlaceholders(tpl.spec.content, ctx);
      if (tpl.spec.embeds?.length) payload.embeds = applyTemplatePlaceholders(tpl.spec.embeds, ctx);
      if (tpl.spec.components?.length) payload.components = applyTemplatePlaceholders(tpl.spec.components, ctx);
      return payload;
    }
    if (tpl.spec.mode === 'plain') {
      return {
        content: applyTemplatePlaceholders(tpl.spec.content, ctx).slice(0, 2000),
        allowedMentions,
        ...replyOpt,
      };
    }
  }

  return {
    content: applyTemplatePlaceholders(String(tpl.content || ''), ctx).slice(0, 2000),
    allowedMentions,
    ...replyOpt,
  };
}

function formatTemplateJsonExport(tpl) {
  if (!tpl.spec) return JSON.stringify({ content: tpl.content || '' }, null, 2);
  if (tpl.spec.mode === 'v2') {
    return JSON.stringify({ flags: COMPONENTS_V2_FLAG, components: tpl.spec.components }, null, 2);
  }
  if (tpl.spec.mode === 'classic') {
    return JSON.stringify({
      ...(tpl.spec.content ? { content: tpl.spec.content } : {}),
      ...(tpl.spec.embeds?.length ? { embeds: tpl.spec.embeds } : {}),
      ...(tpl.spec.components?.length ? { components: tpl.spec.components } : {}),
    }, null, 2);
  }
  return JSON.stringify({ content: tpl.spec.content || '' }, null, 2);
}

function cleanupExpiredTemplateForms() {
  const now = Date.now();
  for (const [k, v] of pendingTemplateForms) {
    if (v.expiresAt <= now) pendingTemplateForms.delete(k);
  }
}

function openTemplateJsonModal(interaction, { guildId, key, name, channelId = null, postNow = false, presetJson = '', isEdit = false }) {
  cleanupExpiredTemplateForms();
  const token = interaction.id;
  pendingTemplateForms.set(token, {
    guildId,
    key,
    name,
    channelId,
    postNow,
    isEdit,
    expiresAt: Date.now() + 15 * 60 * 1000,
  });

  const modal = new ModalBuilder()
    .setCustomId(`tpl:modal:${token}`)
    .setTitle(`${isEdit ? 'Edit' : 'Upload'} Template — ${name}`.slice(0, 45));

  const jsonInput = new TextInputBuilder()
    .setCustomId('json_payload')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(4000)
    .setPlaceholder('{"embeds":[{"title":"Rules","description":"...","color":"#18191C"}]}');
  if (presetJson && presetJson.length <= 4000) {
    jsonInput.setValue(presetJson);
  }

  modal.addLabelComponents(
    new LabelBuilder()
      .setLabel('Paste Embed / Components V2 JSON (or plain text)')
      .setTextInputComponent(jsonInput)
  );

  return interaction.showModal(modal);
}

async function postTemplateToTarget(interaction, tpl, targetChannel, { allowPings = false, replyTo = null } = {}) {
  const payload = buildTemplateMessagePayload(tpl, interaction.guild, targetChannel, interaction.user, { allowPings, replyTo });
  let sendError = null;
  const sent = await targetChannel.send(payload).catch(err => {
    sendError = err?.message || 'missing permissions or invalid JSON.';
    return null;
  });
  return { sent, sendError };
}

async function handleTemplateModalSubmit(interaction) {
  if (!interaction.customId?.startsWith('tpl:modal:')) return false;
  const token = interaction.customId.slice('tpl:modal:'.length);
  const meta = pendingTemplateForms.get(token);
  const cfg = interaction.guild ? DB.getConfig(interaction.guild.id) : null;
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');

  if (!meta) {
    await replyV2(interaction, v2Notice(`${cross}   this template form expired — run \`/template create\` or \`/template set-json\` again.`), { ephemeral: true });
    return true;
  }
  pendingTemplateForms.delete(token);

  const gid = meta.guildId;
  if (!hasCommandAccess(interaction.member, cfg, 'template')) {
    await replyV2(interaction, v2Notice(`${cross}   you don't have permission to manage templates.`), { ephemeral: true });
    return true;
  }

  const rawText = interaction.fields.getTextInputValue('json_payload');
  const parsed = parseTemplateInput(rawText, gid, { allowPlainFallback: true });
  if (!parsed.ok) {
    await replyV2(interaction, v2Notice(`${cross}   ${parsed.error}`), { ephemeral: true });
    return true;
  }

  const existing = getGuildTemplates(gid)[meta.key];
  const targetChannelId = meta.channelId !== undefined ? meta.channelId : (existing?.channelId || null);
  const tpl = {
    key: meta.key,
    name: existing?.name || meta.name,
    mode: parsed.spec.mode,
    spec: parsed.spec,
    channelId: targetChannelId,
    createdBy: existing?.createdBy || interaction.user.id,
    createdAt: existing?.createdAt || Date.now(),
    updatedAt: Date.now(),
  };
  saveGuildTemplate(gid, meta.key, tpl);

  if (meta.postNow) {
    const ch = (tpl.channelId
      ? (interaction.guild.channels.cache.get(tpl.channelId) || await interaction.guild.channels.fetch(tpl.channelId).catch(() => null))
      : null) || interaction.channel;

    if (ch?.isTextBased?.()) {
      const { sent, sendError } = await postTemplateToTarget(interaction, tpl, ch);
      if (!sent) {
        return replyV2(interaction, v2Notice(
          `${check}   saved template **${tpl.name}** (\`${tpl.mode}\`), but failed to post in <#${ch.id}>: ${sendError}`
        ), { ephemeral: true });
      }
      return replyV2(interaction, v2Notice(
        `${check}   saved & posted template **${tpl.name}** (\`${tpl.mode}\`) in <#${ch.id}>.`
      ), { ephemeral: true });
    }
  }

  const chNote = tpl.channelId ? `\n-# target channel  ·  <#${tpl.channelId}>` : '';
  return replyV2(interaction, v2Notice(
    `${check}   ${meta.isEdit ? 'updated' : 'saved'} template **${tpl.name}** (\`${tpl.mode}\`).${chNote}\n-# use \`/template send name:${tpl.key}\` to post anytime`
  ), { ephemeral: true });
}

function handleTemplateAutocomplete(interaction) {
  const focused = interaction.options.getFocused(true);
  if (focused?.name !== 'name' || !interaction.guild) return false;
  const q = String(focused.value || '').toLowerCase();
  const templates = getGuildTemplates(interaction.guild.id);
  const matches = Object.values(templates)
    .filter(t => t.key.includes(q) || t.name.toLowerCase().includes(q))
    .slice(0, 25)
    .map(t => ({
      name: `${t.name} (${t.mode || 'json'}${t.channelId ? ' · channel set' : ''})`.slice(0, 100),
      value: t.key,
    }));
  interaction.respond(matches).catch(() => {});
  return true;
}

async function handleTemplateSlash(interaction) {
  const gid = interaction.guild.id;
  const cfg = DB.getConfig(gid);
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');
  const scr   = getEmoji(cfg, 'scroll');

  if (!hasCommandAccess(interaction.member, cfg, 'template')) {
    return replyV2(interaction, v2Notice(`${cross}   you don't have permission to use \`/template\`.`), { ephemeral: true });
  }

  const sub = interaction.options.getSubcommand(true);

  if (sub === 'list') {
    const list = Object.values(getGuildTemplates(gid)).sort((a, b) => a.name.localeCompare(b.name));
    const body = list.length
      ? list.map(t =>
          `· **${t.name}** (\`${t.key}\`)  ·  \`${t.mode || 'json'}\`` +
          (t.channelId ? `  ·  <#${t.channelId}>` : '') +
          `  ·  <@${t.createdBy}>`
        ).join('\n')
      : '*no templates saved yet — upload one with `/template create` or `/template set-json`.*';
    return replyV2(interaction, v2Panel({
      title: `${scr}   **saved templates (${list.length})**`,
      body,
      footer: 'post any template with /template send',
      accentColor: getEmbedColor(cfg),
    }), { ephemeral: true, allowedMentions: { parse: [] } });
  }

  if (sub === 'create' || sub === 'set-json') {
    const rawName = interaction.options.getString('name', true).trim();
    const key = normalizeTemplateKey(rawName);
    if (!key) return replyV2(interaction, v2Notice(`${cross}   template name cannot be empty.`), { ephemeral: true });

    const existing = getGuildTemplates(gid)[key];
    if (sub === 'create' && existing) {
      return replyV2(interaction, v2Notice(`${cross}   template **${existing.name}** (\`${key}\`) already exists — use \`/template set-json\` or \`/template edit\`.`), { ephemeral: true });
    }

    const file = interaction.options.getAttachment('file');
    const inlineCode = interaction.options.getString('code');
    const ch = interaction.options.getChannel('channel');
    const postNow = interaction.options.getBoolean('post_now') ?? false;
    const channelId = ch ? ch.id : (existing?.channelId || null);

    if (!file && !inlineCode) {
      return openTemplateJsonModal(interaction, {
        guildId: gid,
        key,
        name: existing?.name || rawName,
        channelId,
        postNow,
        presetJson: existing ? formatTemplateJsonExport(existing) : '',
        isEdit: Boolean(existing),
      });
    }

    await interaction.deferReply({ ephemeral: true });
    let rawText = inlineCode || '';
    if (file) {
      try {
        rawText = await downloadAttachmentText(file.url);
      } catch (err) {
        return replyV2(interaction, v2Notice(`${cross}   ${err.message}`), { ephemeral: true });
      }
    }

    const parsed = parseTemplateInput(rawText, gid, { allowPlainFallback: Boolean(inlineCode && !file) });
    if (!parsed.ok) {
      return replyV2(interaction, v2Notice(`${cross}   ${parsed.error}`), { ephemeral: true });
    }

    const tpl = {
      key,
      name: existing?.name || rawName,
      mode: parsed.spec.mode,
      spec: parsed.spec,
      channelId,
      createdBy: existing?.createdBy || interaction.user.id,
      createdAt: existing?.createdAt || Date.now(),
      updatedAt: Date.now(),
    };
    saveGuildTemplate(gid, key, tpl);

    if (postNow) {
      const targetCh = (tpl.channelId
        ? (interaction.guild.channels.cache.get(tpl.channelId) || await interaction.guild.channels.fetch(tpl.channelId).catch(() => null))
        : null) || interaction.channel;

      if (targetCh?.isTextBased?.()) {
        const { sent, sendError } = await postTemplateToTarget(interaction, tpl, targetCh);
        if (!sent) {
          return replyV2(interaction, v2Notice(
            `${check}   saved template **${tpl.name}** (\`${tpl.mode}\`), but failed to post in <#${targetCh.id}>: ${sendError}`
          ), { ephemeral: true });
        }
        return replyV2(interaction, v2Notice(
          `${check}   saved & posted template **${tpl.name}** (\`${tpl.mode}\`) in <#${targetCh.id}>.`
        ), { ephemeral: true });
      }
    }

    const chNote = tpl.channelId ? `\n-# target channel  ·  <#${tpl.channelId}>` : '';
    return replyV2(interaction, v2Notice(
      `${check}   saved template **${tpl.name}** (\`${tpl.mode}\`).${chNote}\n-# use \`/template send name:${tpl.key}\` to post anytime`
    ), { ephemeral: true });
  }

  const rawName = interaction.options.getString('name', true);
  const key = normalizeTemplateKey(rawName);
  const templates = getGuildTemplates(gid);
  const tpl = templates[key] || Object.values(templates).find(t => t.name.toLowerCase() === rawName.trim().toLowerCase());

  if (!tpl) {
    return replyV2(interaction, v2Notice(`${cross}   no template found matching \`${rawName}\` — run \`/template list\`.`), { ephemeral: true });
  }

  if (sub === 'delete') {
    saveGuildTemplate(gid, tpl.key, null);
    return replyV2(interaction, v2Notice(`${check}   deleted template **${tpl.name}**.`), { ephemeral: true });
  }

  if (sub === 'set-channel') {
    const clear = interaction.options.getBoolean('clear') ?? false;
    const ch = interaction.options.getChannel('channel');
    if (clear) {
      saveGuildTemplate(gid, tpl.key, { ...tpl, channelId: null, updatedAt: Date.now() });
      return replyV2(interaction, v2Notice(`${check}   cleared default channel for **${tpl.name}**.`), { ephemeral: true });
    }
    if (!ch) return replyV2(interaction, v2Notice(`${cross}   pick a \`channel\` or set \`clear: True\`.`), { ephemeral: true });
    saveGuildTemplate(gid, tpl.key, { ...tpl, channelId: ch.id, updatedAt: Date.now() });
    return replyV2(interaction, v2Notice(`${check}   default channel for **${tpl.name}** set to <#${ch.id}>.`), { ephemeral: true });
  }

  if (sub === 'json') {
    const rawJson = formatTemplateJsonExport(tpl);
    const file = new AttachmentBuilder(Buffer.from(rawJson, 'utf8'), { name: `${tpl.key}.json` });
    return interaction.reply({
      content: `${scr}   JSON for **${tpl.name}**`,
      files: [file],
      ephemeral: true,
    }).catch(() => {});
  }

  if (sub === 'preview') {
    const payload = buildTemplateMessagePayload(tpl, interaction.guild, interaction.channel, interaction.user, { allowPings: false });
    if (tpl.spec?.mode === 'v2') {
      return replyV2(interaction, payload.components, {
        ephemeral: true,
        allowedMentions: { parse: [] },
        preserveColors: true,
      });
    }
    return interaction.reply({
      ...payload,
      allowedMentions: { parse: [] },
      ephemeral: true,
    }).catch(() => {});
  }

  if (sub === 'edit') {
    const file = interaction.options.getAttachment('file');
    const ch = interaction.options.getChannel('channel');
    const nextChannelId = ch ? ch.id : (tpl.channelId || null);

    if (file) {
      await interaction.deferReply({ ephemeral: true });
      let rawText;
      try {
        rawText = await downloadAttachmentText(file.url);
      } catch (err) {
        return replyV2(interaction, v2Notice(`${cross}   ${err.message}`), { ephemeral: true });
      }
      const parsed = parseTemplateInput(rawText, gid, { allowPlainFallback: false });
      if (!parsed.ok) {
        return replyV2(interaction, v2Notice(`${cross}   ${parsed.error}`), { ephemeral: true });
      }
      saveGuildTemplate(gid, tpl.key, {
        ...tpl,
        mode: parsed.spec.mode,
        spec: parsed.spec,
        channelId: nextChannelId,
        updatedAt: Date.now(),
      });
      return replyV2(interaction, v2Notice(`${check}   updated template **${tpl.name}** (\`${parsed.spec.mode}\`).`), { ephemeral: true });
    }

    return openTemplateJsonModal(interaction, {
      guildId: gid,
      key: tpl.key,
      name: tpl.name,
      channelId: nextChannelId,
      postNow: false,
      presetJson: formatTemplateJsonExport(tpl),
      isEdit: true,
    });
  }

  if (sub === 'send') {
    const explicitCh = interaction.options.getChannel('channel');
    let ch = explicitCh;
    if (!ch && tpl.channelId) {
      ch = interaction.guild.channels.cache.get(tpl.channelId)
        || await interaction.guild.channels.fetch(tpl.channelId).catch(() => null);
    }
    ch = ch || interaction.channel;
    if (!ch?.isTextBased?.()) {
      return replyV2(interaction, v2Notice(`${cross}   pick a valid text channel to send the template into.`), { ephemeral: true });
    }

    const replyTo = interaction.options.getString('reply_to')?.trim() || null;
    const allowPings = (interaction.options.getBoolean('allow_pings') ?? false) && isOwnerOrAdmin(interaction.member);

    const { sent, sendError } = await postTemplateToTarget(interaction, tpl, ch, { allowPings, replyTo });
    if (!sent) {
      return replyV2(interaction, v2Notice(`${cross}   failed to send template in <#${ch.id}>: ${sendError}`), { ephemeral: true });
    }
    return replyV2(interaction, v2Notice(
      `${check}   sent template **${tpl.name}** (\`${tpl.mode || 'json'}\`) in <#${ch.id}>.`
    ), { ephemeral: true });
  }
}

module.exports = {
  getGuildTemplates,
  normalizeTemplateKey,
  downloadAttachmentText,
  downloadAttachmentBuffer,
  stripUnsupportedFields,
  collectAttachmentRefs,
  parseTemplateInput,
  buildTemplateMessagePayload,
  handleTemplateSlash,
  handleTemplateAutocomplete,
  handleTemplateModalSubmit,
};
