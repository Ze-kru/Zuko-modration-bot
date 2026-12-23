'use strict';

const DB = require('../../db');
const { logInfo } = require('../logger');
const { PREFIX, DEFAULT_EMBED_COLOR, BOT_NAME } = require('../constants');
const {
  fmt, fmtDuration, parseHexColor, formatHexColor, getEmoji, getEmbedColor,
  isOwnerOrAdmin, isAuthorized, hasCommandAccess,
} = require('../utils');
const { v2Notice, v2Panel, v2Payload, sendV2, replyV2 } = require('../v2');
const { sendHelpMenu } = require('../help');
const { handleModPrefixCommand } = require('../features/moderation');
const { sendWhoisCard } = require('../features/whois');
const {
  getGuildTemplates, normalizeTemplateKey, buildTemplateMessagePayload,
} = require('../features/templates');
const {
  scanGuildMessageHistory, buildMessageScanProgressPanel, requestStopMessageScan,
} = require('../features/messages');
const {
  syncGuildLevelsFromMessageStats, handleLevelCardReply, handleLevelLeaderboardReply,
} = require('../features/leveling');

async function handlePrefixCommand(client, message, cfg) {
  if (!message.content.startsWith(PREFIX)) return;

  const args    = message.content.slice(PREFIX.length).trim().split(/\s+/);
  const command = (args.shift() || '').toLowerCase();
  if (!command) return;

  const gid = message.guild.id;
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');
  logInfo('PREFIX', `${message.author?.tag || message.author?.id} ran ${PREFIX}${command} in #${message.channel?.name || message.channelId} (${message.guild.name})`);

  if (command === 'help') {
    return sendHelpMenu(message, message.author.id, client, false, args[0] || 'general');
  }

  if (command === 'ahelp') {
    if (!hasCommandAccess(message.member, cfg, 'ahelp')) {
      return replyV2(message, v2Notice(`${cross}   you don't have permission to view the staff menu.`));
    }
    return sendHelpMenu(message, message.author.id, client, true, args[0] || 'moderation');
  }

  if (command === 'level' || command === 'lvl' || command === 'rank') {
    const subArg = (args[0] || '').toLowerCase();
    if (['lb', 'top', 'leaderboard'].includes(subArg)) {
      const mArg = (args[1] || '').toLowerCase();
      const mode = ['vc', 'voice'].includes(mArg) ? 'voice' : ['text', 'chat', 'msg'].includes(mArg) ? 'text' : 'all';
      return handleLevelLeaderboardReply(message, mode);
    }
    const targetUser = message.mentions.users.first() || message.author;
    const targetMember = targetUser.id === message.author.id
      ? message.member
      : await message.guild.members.fetch(targetUser.id).catch(() => null);
    return handleLevelCardReply(message, targetUser, targetMember);
  }

  if (command === 'say') {
    if (!hasCommandAccess(message.member, cfg, 'say')) {
      return replyV2(message, v2Notice(`${cross}   you don't have permission to use \`${PREFIX}say\`.`));
    }
    let targetCh = message.channel;
    let rest = args;
    const chMatch = String(args[0] || '').match(/^<#(\d{17,20})>$/);
    if (chMatch) {
      const found = message.guild.channels.cache.get(chMatch[1]);
      if (found?.isTextBased?.()) {
        targetCh = found;
        rest = args.slice(1);
      }
    }
    const text = rest.join(' ').trim();
    if (!text) {
      return replyV2(message, v2Notice(`${cross}   usage  ·  \`${PREFIX}say [#channel] <message>\``));
    }
    await message.delete().catch(() => {});
    await targetCh.send({
      content: text.slice(0, 2000),
      allowedMentions: isOwnerOrAdmin(message.member) ? { parse: ['users', 'roles'] } : { parse: [] },
    }).catch(() => {});
    return;
  }

  if (command === 'template' || command === 'tpl') {
    if (!hasCommandAccess(message.member, cfg, 'template')) {
      return replyV2(message, v2Notice(`${cross}   you don't have permission to use templates.`));
    }
    const rawSub = (args[0] || '').toLowerCase();
    const isSend = rawSub === 'send' || rawSub === 'post';
    const nameArg = isSend ? args[1] : args[0];
    const chArg = isSend ? args[2] : args[1];

    if (!nameArg) {
      return replyV2(message, v2Notice(`${cross}   usage  ·  \`${PREFIX}template send <name> [#channel]\` (upload/manage via \`/template\`)`));
    }
    const key = normalizeTemplateKey(nameArg);
    const templates = getGuildTemplates(gid);
    const tpl = templates[key] || Object.values(templates).find(t => t.name.toLowerCase() === nameArg.toLowerCase());
    if (!tpl) {
      return replyV2(message, v2Notice(`${cross}   template \`${nameArg}\` not found.`));
    }
    const chMatch = String(chArg || '').match(/^<#(\d{17,20})>$/);
    let targetCh = chMatch ? message.guild.channels.cache.get(chMatch[1]) : null;
    if (!targetCh && tpl.channelId) {
      targetCh = message.guild.channels.cache.get(tpl.channelId)
        || await message.guild.channels.fetch(tpl.channelId).catch(() => null);
    }
    targetCh = targetCh || message.channel;

    const payload = buildTemplateMessagePayload(tpl, message.guild, targetCh, message.author, {
      allowPings: isOwnerOrAdmin(message.member),
    });
    const sent = await targetCh.send(payload).catch(() => null);
    if (!sent) {
      return replyV2(message, v2Notice(`${cross}   failed to post template in <#${targetCh.id}>.`));
    }
    if (targetCh.id !== message.channel.id) {
      return replyV2(message, v2Notice(`${check}   sent template **${tpl.name}** in <#${targetCh.id}>.`));
    }
    return;
  }

  if (command === 'whois') {
    if (!hasCommandAccess(message.member, cfg, 'whois')) {
      return replyV2(message, v2Notice(`${cross}   you don't have permission to use \`${PREFIX}whois\`.`));
    }
    const mentioned = message.mentions.users.first();
    const idArg = String(args[0] || '').replace(/[<@!>]/g, '');
    const targetUser = mentioned
      || (/^\d{17,20}$/.test(idArg) ? await client.users.fetch(idArg).catch(() => null) : null)
      || message.author;
    return sendWhoisCard(message, targetUser);
  }

  if (command === 'setup' && (args[0] || '').toLowerCase() === 'color') {
    if (!isOwnerOrAdmin(message.member)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the owner can change the general color.`));
    }
    const raw = (args[1] || '').trim();
    if (!raw) return replyV2(message, v2Notice(`${cross}   usage  ·  \`${PREFIX}setup color <#hex|reset>\``));
    if (raw.toLowerCase() === 'reset') {
      DB.setConfigField(gid, 'embed_color', undefined);
      return replyV2(message, v2Notice(`${check}   reset general embed color to \`${formatHexColor(DEFAULT_EMBED_COLOR)}\`.`));
    }
    const parsed = parseHexColor(raw);
    if (parsed === null) {
      return replyV2(message, v2Notice(`${cross}   invalid hex color — example: \`#18191C\` or \`reset\`.`));
    }
    DB.setConfigField(gid, 'embed_color', parsed);
    return replyV2(message, v2Notice(`${check}   updated general embed color across ${BOT_NAME} to \`${formatHexColor(parsed)}\`.`));
  }

  if (await handleModPrefixCommand(client, message, command, args, cfg)) {
    return;
  }

  if (command === 'messagescan' || command === 'msgscan') {
    if (!isOwnerOrAdmin(message.member)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the server owner can run a server message scan.`));
    }
    if ((args[0] || '').toLowerCase() === 'stop') {
      const stopped = requestStopMessageScan(gid);
      return replyV2(message, v2Notice(stopped ? `${check}   stopping message scan...` : `${getEmoji(cfg, 'modInfo')}   no scan running.`));
    }
    const statusMsg = await sendV2(message.channel, v2Notice(`${getEmoji(cfg, 'sparkle')}   starting server message scan...`), { guildId: gid });
    const res = await scanGuildMessageHistory(message.guild, {
      onProgress: (snapshot) => statusMsg?.edit?.(v2Payload(buildMessageScanProgressPanel(snapshot), { allowedMentions: { parse: [] }, guildId: gid })).catch(() => {}),
      startedBy: message.author.id,
    });
    if (res.ok && (!res.stopped || res.savedPartial)) syncGuildLevelsFromMessageStats(gid);
    const panel = !res.ok
      ? (res.alreadyRunning && res.active ? buildMessageScanProgressPanel(res.active) : v2Notice(`${cross}   ${res.error}`))
      : v2Panel({
          title: `${res.stopped ? getEmoji(cfg, 'modWarn') : check}   **${res.stopped ? 'message scan stopped' : 'message scan complete'}**`,
          body: `· **channels**  —  **${fmt(res.channelsScanned)}**\n· **messages**  —  **${fmt(res.totalMessagesScanned)}**\n· **members**  —  **${fmt(res.userCount)}**` +
            (res.elapsedMs ? `\n· **duration**  —  **${fmtDuration(res.elapsedMs)}**` : ''),
          accentColor: getEmbedColor(cfg),
        });
    return statusMsg
      ? statusMsg.edit(v2Payload(panel, { allowedMentions: { parse: [] }, guildId: gid })).catch(() => {})
      : sendV2(message.channel, panel, { allowedMentions: { parse: [] }, guildId: gid });
  }
}

module.exports = { handlePrefixCommand };
