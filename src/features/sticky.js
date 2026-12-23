'use strict';

const { ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const DB = require('../../db');
const { logInfo, logError } = require('../logger');
const { getEmoji, getEmbedColor, hasCommandAccess } = require('../utils');
const { v2Panel, v2Notice, replyV2 } = require('../v2');
const { replyNoModPerms } = require('./moderation');
const {
  downloadAttachmentText, parseTemplateInput, buildTemplateMessagePayload,
} = require('./templates');

const DEFAULT_DELAY_MS = 5_000;
const MIN_DELAY_MS     = 2_500;
const MAX_DELAY_MS     = 120_000;

const stickyTimers = new Map();       // channelId -> timeout
const repostingChannels = new Set();  // channelId while delete+send is in flight
const pendingResend = new Set();      // channelId if another message arrived mid-repost

function clearStickyTimer(channelId) {
  const t = stickyTimers.get(channelId);
  if (t) {
    clearTimeout(t);
    stickyTimers.delete(channelId);
  }
}

function buildStickyPayload(guild, record, actorUser = null) {
  const cfg = DB.getConfig(guild.id);
  if (record.spec) {
    const pseudoTpl = {
      name: record.title || 'sticky',
      mode: record.spec.mode,
      channelId: record.channel_id,
      spec: record.spec,
    };
    return buildTemplateMessagePayload(pseudoTpl, guild, { id: record.channel_id }, actorUser, {
      allowPings: false,
    });
  }

  const pin = getEmoji(cfg, 'pin');
  if (record.plain_text) {
    const header = record.title ? `${pin}  **${record.title}**\n` : '';
    return {
      content: `${header}${record.content || ''}`.slice(0, 2000),
      allowedMentions: { parse: [] },
    };
  }

  return {
    ...require('../v2').v2Payload(
      v2Panel({
        title: record.title ? `${pin}   **${record.title}**` : `${pin}   **pinned note**`,
        body: record.content || ' ',
        footer: 'sticky message',
        accentColor: getEmbedColor(cfg),
      }),
      { allowedMentions: { parse: [] }, guildId: guild.id }
    ),
  };
}

async function repostSticky(channel, record, actorUser = null) {
  if (!channel?.guild || !channel.isTextBased?.() || !record || record.paused) return null;
  const channelId = channel.id;

  if (repostingChannels.has(channelId)) {
    pendingResend.add(channelId);
    return null;
  }

  repostingChannels.add(channelId);
  try {
    if (record.last_message_id) {
      await channel.messages.delete(record.last_message_id).catch(() => {});
    }
    const payload = buildStickyPayload(channel.guild, record, actorUser);
    const sent = await channel.send(payload).catch(err => {
      logError('STICKY', `Failed posting in #${channel.name || channelId}`, err);
      return null;
    });
    if (sent) {
      DB.updateStickyLastMessage(channel.guild.id, channelId, sent.id, true);
      logInfo('STICKY', `Posted sticky in #${channel.name || channelId} (${channel.guild.name})`);
    }
    return sent;
  } finally {
    repostingChannels.delete(channelId);
    if (pendingResend.delete(channelId)) {
      const fresh = DB.getSticky(channel.guild.id, channelId);
      if (fresh && !fresh.paused) {
        scheduleStickyRepost(channel, fresh);
      }
    }
  }
}

function scheduleStickyRepost(channel, record) {
  const channelId = channel.id;
  clearStickyTimer(channelId);
  const delay = Math.min(MAX_DELAY_MS, Math.max(MIN_DELAY_MS, Number(record.cooldown_ms) || DEFAULT_DELAY_MS));

  const timer = setTimeout(() => {
    stickyTimers.delete(channelId);
    const latest = DB.getSticky(channel.guild.id, channelId);
    if (!latest || latest.paused) return;
    repostSticky(channel, latest).catch(() => {});
  }, delay);
  timer.unref?.();
  stickyTimers.set(channelId, timer);
}

function handleMessageForSticky(message) {
  if (!message?.guild || message.system || message.author?.bot) return;
  const record = DB.getSticky(message.guild.id, message.channel.id);
  if (!record || record.paused) return;
  scheduleStickyRepost(message.channel, record);
}

function handleChannelDeleteForSticky(channel) {
  if (!channel?.guild) return;
  clearStickyTimer(channel.id);
  DB.deleteSticky(channel.guild.id, channel.id);
}

function showStickySetModal(interaction, targetChannelId, delaySec, plainText) {
  const existing = DB.getSticky(interaction.guild.id, targetChannelId);
  const modal = new ModalBuilder()
    .setCustomId(`sticky:modal:${targetChannelId}:${delaySec}:${plainText ? '1' : '0'}`)
    .setTitle('Set Channel Sticky Message');

  const titleInput = new TextInputBuilder()
    .setCustomId('title')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(120)
    .setPlaceholder('Optional title (e.g. channel rules)');
  if (existing?.title) titleInput.setValue(existing.title.slice(0, 120));

  const bodyInput = new TextInputBuilder()
    .setCustomId('body')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(3500)
    .setPlaceholder('Enter sticky message text OR paste Discohook / V2 JSON...');
  if (existing?.content) bodyInput.setValue(existing.content.slice(0, 3500));

  modal.addLabelComponents(
    new LabelBuilder().setLabel('Title (optional)').setTextInputComponent(titleInput),
    new LabelBuilder().setLabel('Sticky Content or JSON').setTextInputComponent(bodyInput)
  );

  return interaction.showModal(modal);
}

async function saveAndPostSticky(guild, channel, { title, content, spec, delaySec, plainText, actorUser }) {
  const existing = DB.getSticky(guild.id, channel.id);
  clearStickyTimer(channel.id);
  if (existing?.last_message_id) {
    await channel.messages.delete(existing.last_message_id).catch(() => {});
  }

  const record = DB.setSticky(guild.id, channel.id, {
    title: title || null,
    content: content || '',
    spec: spec || null,
    plain_text: Boolean(plainText),
    cooldown_ms: Math.min(MAX_DELAY_MS, Math.max(MIN_DELAY_MS, (Number(delaySec) || 5) * 1000)),
    paused: false,
    last_message_id: null,
    created_by: actorUser?.id || null,
    updated_at: Date.now(),
  });

  const sent = await repostSticky(channel, record, actorUser);
  return { record, sent };
}

async function handleStickyModalSubmit(interaction) {
  if (!interaction.customId?.startsWith('sticky:modal:')) return false;
  const [, , chId, delayStr, plainStr] = interaction.customId.split(':');
  const gid = interaction.guild?.id;
  const cfg = gid ? DB.getConfig(gid) : null;
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');

  if (!gid || !hasCommandAccess(interaction.member, cfg, 'sticky')) {
    await replyNoModPerms(interaction, cfg);
    return true;
  }

  const ch = interaction.guild.channels.cache.get(chId)
    || await interaction.guild.channels.fetch(chId).catch(() => null);
  if (!ch?.isTextBased?.()) {
    await replyV2(interaction, v2Notice(`${cross}   target channel is unavailable.`), { ephemeral: true });
    return true;
  }

  const title = interaction.fields.getTextInputValue('title')?.trim() || null;
  const rawBody = interaction.fields.getTextInputValue('body')?.trim() || '';
  if (!rawBody) {
    await replyV2(interaction, v2Notice(`${cross}   sticky content cannot be empty.`), { ephemeral: true });
    return true;
  }

  let spec = null;
  if (rawBody.startsWith('{') || rawBody.startsWith('[')) {
    const parsed = parseTemplateInput(rawBody, gid, { allowPlainFallback: false });
    if (!parsed.ok) {
      await replyV2(interaction, v2Notice(`${cross}   ${parsed.error}`), { ephemeral: true });
      return true;
    }
    spec = parsed.spec;
  }

  await interaction.deferReply({ ephemeral: true });
  const { record, sent } = await saveAndPostSticky(interaction.guild, ch, {
    title,
    content: rawBody,
    spec,
    delaySec: Number(delayStr) || 5,
    plainText: plainStr === '1',
    actorUser: interaction.user,
  });

  await replyV2(interaction, v2Notice(
    sent
      ? `${check}   sticky message set in <#${ch.id}> *(${Math.round(record.cooldown_ms / 1000)}s repost delay)*.`
      : `${cross}   saved sticky for <#${ch.id}>, but failed to post there — check bot channel permissions.`
  ), { ephemeral: true });
  return true;
}

async function handleStickySlash(interaction) {
  const gid = interaction.guild.id;
  const cfg = DB.getConfig(gid);
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');

  if (!hasCommandAccess(interaction.member, cfg, 'sticky')) {
    return replyNoModPerms(interaction, cfg);
  }

  const sub = interaction.options.getSubcommand(true);

  if (sub === 'list') {
    const list = DB.getGuildStickies(gid);
    const body = list.length
      ? list.map(s => {
        const state = s.paused ? '*(paused)*' : '*(active)*';
        const preview = s.spec
          ? `json (${s.spec.mode})`
          : (s.title || s.content || '').replace(/\s+/g, ' ').slice(0, 60);
        return `· <#${s.channel_id}>  —  ${preview}  \`${Math.round((s.cooldown_ms || DEFAULT_DELAY_MS) / 1000)}s\`  ${state}`;
      }).join('\n')
      : '*no sticky messages configured in this server.*';
    return replyV2(interaction, v2Panel({
      title: `${getEmoji(cfg, 'pin')}   **sticky messages**`,
      body,
      accentColor: getEmbedColor(cfg),
    }), { ephemeral: true, allowedMentions: { parse: [] } });
  }

  const ch = interaction.options.getChannel('channel') || interaction.channel;
  if (!ch?.isTextBased?.()) {
    return replyV2(interaction, v2Notice(`${cross}   pick a valid text channel.`), { ephemeral: true });
  }

  if (sub === 'set') {
    const file = interaction.options.getAttachment('file');
    const msgText = interaction.options.getString('message');
    const title = interaction.options.getString('title')?.trim() || null;
    const delaySec = interaction.options.getInteger('delay') ?? 5;
    const plainText = interaction.options.getBoolean('plain_text') ?? false;

    if (!file && !msgText) {
      return showStickySetModal(interaction, ch.id, delaySec, plainText);
    }

    await interaction.deferReply({ ephemeral: true });
    let rawContent = msgText?.trim() || '';
    let spec = null;

    if (file) {
      try {
        rawContent = await downloadAttachmentText(file.url);
      } catch (err) {
        return replyV2(interaction, v2Notice(`${cross}   ${err.message}`), { ephemeral: true });
      }
      const parsed = parseTemplateInput(rawContent, gid, { allowPlainFallback: true });
      if (!parsed.ok) {
        return replyV2(interaction, v2Notice(`${cross}   ${parsed.error}`), { ephemeral: true });
      }
      if (parsed.spec.mode !== 'plain') spec = parsed.spec;
    } else if (rawContent.startsWith('{') || rawContent.startsWith('[')) {
      const parsed = parseTemplateInput(rawContent, gid, { allowPlainFallback: false });
      if (!parsed.ok) {
        return replyV2(interaction, v2Notice(`${cross}   ${parsed.error}`), { ephemeral: true });
      }
      spec = parsed.spec;
    }

    const { record, sent } = await saveAndPostSticky(interaction.guild, ch, {
      title,
      content: rawContent,
      spec,
      delaySec,
      plainText,
      actorUser: interaction.user,
    });

    return replyV2(interaction, v2Notice(
      sent
        ? `${check}   sticky message set in <#${ch.id}> *(${Math.round(record.cooldown_ms / 1000)}s repost delay)*.`
        : `${cross}   saved sticky for <#${ch.id}>, but could not post in that channel — check permissions.`
    ), { ephemeral: true });
  }

  const existing = DB.getSticky(gid, ch.id);
  if (!existing) {
    return replyV2(interaction, v2Notice(`${cross}   no sticky message is set in <#${ch.id}>.`), { ephemeral: true });
  }

  if (sub === 'remove') {
    clearStickyTimer(ch.id);
    if (existing.last_message_id) {
      await ch.messages.delete(existing.last_message_id).catch(() => {});
    }
    DB.deleteSticky(gid, ch.id);
    return replyV2(interaction, v2Notice(`${check}   removed sticky message from <#${ch.id}>.`));
  }

  if (sub === 'pause') {
    clearStickyTimer(ch.id);
    DB.setSticky(gid, ch.id, { ...existing, paused: true });
    return replyV2(interaction, v2Notice(`${check}   paused sticky message in <#${ch.id}>.`));
  }

  if (sub === 'resume') {
    const updated = DB.setSticky(gid, ch.id, { ...existing, paused: false });
    await repostSticky(ch, updated, interaction.user);
    return replyV2(interaction, v2Notice(`${check}   resumed sticky message in <#${ch.id}>.`));
  }
}

module.exports = {
  buildStickyPayload,
  repostSticky,
  handleMessageForSticky,
  handleChannelDeleteForSticky,
  handleStickyModalSubmit,
  handleStickySlash,
};
