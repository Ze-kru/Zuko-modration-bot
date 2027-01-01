'use strict';

const DB = require('../../db');
const { logInfo } = require('../logger');
const { PREFIX, DEFAULT_EMBED_COLOR, BOT_NAME } = require('../constants');
const {
  fmt, fmtDuration, parseHexColor, formatHexColor, getEmoji, getEmbedColor,
  isOwner, isOwnerOrAdmin, isAuthorized, hasCommandAccess, getPrefix, normalizePrefix,
} = require('../utils');
const { v2Notice, v2Panel, v2Payload, sendV2, replyV2, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('../v2');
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
const { handleAntiRaidPrefix } = require('../features/antiRaid');
const { handleFilterPrefix } = require('../features/filters');
const { handleFakePermPrefix, hasFakePermission } = require('../features/fakePerms');
const { handleTicketPrefix } = require('../features/tickets');
const { signDashboardUrl, isOAuthConfigured } = require('../features/ticketLinks');
const {
  DISCORD_FONTS, DISCORD_EFFECTS, STYLE_META, normalizeFontKey, normalizeEffectKey,
  applyGuildBotProfile, resetGuildBotProfile, buildNameStyleStudioMessage,
  buildBotCustomizeMenu, buildCustomizeViewPanel, buildStyleCatalogPanel,
} = require('../features/botCustomize');
const {
  buildServerSettingsMenu, buildServerLogsMenu, buildRoleStyleMenu,
  buildPaginatedListMenu, buildJailConfigMenu, buildWarnRulesMenu,
} = require('../features/bleedMenus');
const {
  buildAntinukeMenu, buildWelcomeMenu, buildLevelsMenu,
  buildTemplatesMenu, buildIgnoresMenu, buildCommandAccessMenu,
} = require('../features/bleedSubMenus');

function parseTargetArgId(arg) {
  const m = String(arg || '').trim().match(/^<@!?(\d{17,20})>$/) || String(arg || '').trim().match(/^(\d{17,20})$/);
  return m ? m[1] : null;
}

async function handlePrefixCommand(client, message, cfg, overrideText = null) {
  const px = getPrefix(cfg);
  const rawBody = overrideText !== null
    ? String(overrideText).trim()
    : (message.content?.startsWith(px) ? message.content.slice(px.length).trim() : '');
  if (!rawBody) return;

  const args    = rawBody.split(/\s+/);
  const command = (args.shift() || '').toLowerCase();
  if (!command) return;

  const gid = message.guild.id;
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');
  const triggerLabel = overrideText !== null ? `@${BOT_NAME} ${command}` : `${px}${command}`;
  logInfo('PREFIX', `${message.author?.tag || message.author?.id} ran ${triggerLabel} in #${message.channel?.name || message.channelId} (${message.guild.name})`);

  if (command === 'prefix' || ((command === 'conf' || command === 'config') && (args[0] || '').toLowerCase() === 'prefix')) {
    const rawVal = command === 'prefix' ? (args[0] || '').trim() : (args[1] || '').trim();
    if (!rawVal) {
      return replyV2(message, v2Notice(
        `${getEmoji(cfg, 'sparkle')}   **server prefix**  ·  \`${px}\`  *(default: \`${PREFIX}\`)*\n` +
        `-# admins can change it via \`${px}prefix <symbol|reset>\` or \`/conf prefix\``
      ));
    }
    if (!isOwnerOrAdmin(message.member, cfg)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the server owner can change this server's prefix.`));
    }
    if (['reset', 'default'].includes(rawVal.toLowerCase())) {
      DB.setConfigField(gid, 'prefix', undefined);
      return replyV2(message, v2Notice(`${check}   reset server command prefix to default \`${PREFIX}\`.`));
    }
    const parsed = normalizePrefix(rawVal);
    if (!parsed.ok) {
      return replyV2(message, v2Notice(`${cross}   ${parsed.error}`));
    }
    DB.setConfigField(gid, 'prefix', parsed.prefix);
    return replyV2(message, v2Notice(`${check}   server command prefix set to \`${parsed.prefix}\` *(try \`${parsed.prefix}help\`)*.`));
  }

  if (
    command === 'settings'
    || ((command === 'conf' || command === 'config') && (!args.length || (args[0] || '').toLowerCase() === 'menu'))
  ) {
    if (!isOwnerOrAdmin(message.member, cfg)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the server owner can open Server Settings.`));
    }
    return message.reply({
      ...buildServerSettingsMenu(message.guild, message.author.id, cfg),
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }

  if (command === 'logs' || ((command === 'conf' || command === 'config') && (args[0] || '').toLowerCase() === 'logs' && (!args[1] || args[1].toLowerCase() === 'menu'))) {
    if (!isOwnerOrAdmin(message.member, cfg)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the server owner can open Server Logs.`));
    }
    return message.reply({
      ...buildServerLogsMenu(message.guild, message.author.id, cfg),
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }

  if (command === 'role' || command === 'roles') {
    if (!isOwnerOrAdmin(message.member, cfg) && !hasFakePermission(message.member, cfg, 'ManageRoles')) {
      return replyV2(message, v2Notice(`${cross}   you need **Manage Roles** or Admin access to customize roles.`));
    }
    const rawRole = String(args[0] || '').trim();
    const roleMatch = rawRole.match(/^<@&(\d{17,20})>$/) || rawRole.match(/^(\d{17,20})$/);
    const roleObj = roleMatch ? message.guild.roles.cache.get(roleMatch[1]) : null;
    const roleId = roleObj && roleObj.id !== gid && !roleObj.managed ? roleObj.id : null;
    return message.reply({
      ...buildRoleStyleMenu(message.guild, message.author.id, cfg, roleId),
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }

  if (command === 'antinuke' || ((command === 'conf' || command === 'config') && (args[0] || '').toLowerCase() === 'antinuke')) {
    if (!isOwner(message.author.id) && message.author.id !== message.guild.ownerId) {
      return replyV2(message, v2Notice(`${cross}   only the **server owner** or **bot owner** can manage Anti-Nuke.`));
    }
    return message.reply({
      ...buildAntinukeMenu(message.guild, message.author.id, cfg),
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }

  if (command === 'welcome' || ((command === 'conf' || command === 'config') && (args[0] || '').toLowerCase() === 'welcome' && (!args[1] || ['menu', 'config'].includes(args[1].toLowerCase())))) {
    if (!isOwnerOrAdmin(message.member, cfg)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the server owner can manage Welcome settings.`));
    }
    return message.reply({
      ...buildWelcomeMenu(message.guild, message.author.id, cfg),
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }

  if (command === 'joinrole' || command === 'joinroles' || ((command === 'conf' || command === 'config') && (args[0] || '').toLowerCase() === 'joinrole')) {
    if (!isOwnerOrAdmin(message.member, cfg)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the server owner can manage Auto Join Roles.`));
    }
    return message.reply({
      ...buildPaginatedListMenu(message.guild, message.author.id, cfg, 'joinroles', 0),
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }

  if (command === 'staff' || ((command === 'conf' || command === 'config') && (args[0] || '').toLowerCase() === 'staff')) {
    if (!isOwnerOrAdmin(message.member, cfg)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the server owner can manage Staff Roles.`));
    }
    return message.reply({
      ...buildPaginatedListMenu(message.guild, message.author.id, cfg, 'staff', 0),
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }

  if ((command === 'jail' && ['config', 'menu'].includes((args[0] || '').toLowerCase())) || ((command === 'conf' || command === 'config') && (args[0] || '').toLowerCase() === 'jail')) {
    if (!isOwnerOrAdmin(message.member, cfg)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the server owner can configure Jail settings.`));
    }
    return message.reply({
      ...buildJailConfigMenu(message.guild, message.author.id, cfg),
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }

  if (command === 'warnrules' || command === 'warnaction' || ((command === 'conf' || command === 'config') && (args[0] || '').toLowerCase() === 'warn-action')) {
    if (!isOwnerOrAdmin(message.member, cfg)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the server owner can manage warn escalation rules.`));
    }
    return message.reply({
      ...buildWarnRulesMenu(message.guild, message.author.id, cfg, 0),
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }

  if (command === 'ignore' || command === 'ignores') {
    if (!isOwnerOrAdmin(message.member, cfg)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the server owner can manage channel ignores.`));
    }
    return message.reply({
      ...buildIgnoresMenu(message.guild, message.author.id, cfg),
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }

  if (command === 'access') {
    if (!isOwnerOrAdmin(message.member, cfg)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the server owner can manage role command access.`));
    }
    return message.reply({
      ...buildCommandAccessMenu(message.guild, message.author.id, cfg),
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }

  if (command === 'dashboard' || command === 'dash' || command === 'web') {
    if (!isOwnerOrAdmin(message.member, cfg)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the server owner can open the web dashboard.`));
    }
    const url = signDashboardUrl(gid, 'overview', message.author.id);
    if (isOAuthConfigured()) {
      return replyV2(message, v2Panel({
        title: `${getEmoji(cfg, 'sparkle')}   **zuko web dashboard**`,
        body:
          `sign in with your Discord account to authorize and manage **${message.guild.name}**.\n` +
          `▸ ${url}`,
        innerRows: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setLabel('Open Zuko Dashboard').setStyle(ButtonStyle.Link).setURL(url)
        )],
        accentColor: getEmbedColor(cfg),
      }));
    }
    const reply = await replyV2(message, v2Panel({
      title: `${getEmoji(cfg, 'sparkle')}   **zuko web dashboard**`,
      body:
        `check your DMs for your private dashboard link *(never posted publicly in chat)*.\n` +
        `-# tip: configure \`DISCORD_CLIENT_SECRET\` to enable direct **"Sign in with Discord"**`,
      accentColor: getEmbedColor(cfg),
    }));
    const dmSent = await sendV2(message.author, v2Panel({
      title: `${getEmoji(cfg, 'sparkle')}   **zuko web dashboard**`,
      body: `▸ ${url}`,
      innerRows: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('Open Dashboard').setStyle(ButtonStyle.Link).setURL(url)
      )],
      accentColor: getEmbedColor(cfg),
    }), { guildId: gid }).catch(() => null);
    if (!dmSent && reply) {
      await reply.edit?.(v2Payload(v2Panel({
        title: `${getEmoji(cfg, 'sparkle')}   **zuko web dashboard**`,
        body: `couldn't DM you — use \`/dashboard\` instead so Discord keeps the link private to only you.`,
        accentColor: getEmbedColor(cfg),
      }), { guildId: gid })).catch(() => {});
    }
    return reply;
  }

  if (command === 'customize' || command === 'customise' || command === 'botprofile') {
    if (!isOwnerOrAdmin(message.member, cfg)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the server owner can customize ${BOT_NAME}.`));
    }
    const sub = (args[0] || 'menu').toLowerCase();
    const rest = args.slice(1);
    const firstTok = (rest[0] || '').trim().toLowerCase();
    const isResetWord = ['reset', 'clear', 'none', 'off', 'default'].includes(firstTok);

    if (sub === 'menu') {
      return message.reply({
        ...buildBotCustomizeMenu(message.guild, message.author.id, cfg),
        allowedMentions: { parse: [] },
      }).catch(() => null);
    }
    if (sub === 'view' || sub === 'show') {
      return replyV2(message, buildCustomizeViewPanel(message.guild, cfg, message.author.id), { allowedMentions: { parse: [] } });
    }
    if (sub === 'reset') {
      const res = await resetGuildBotProfile(message.guild, message.author);
      return replyV2(message, v2Notice(
        res.ok ? `${check}   reset ${BOT_NAME}'s server avatar, banner, bio, nickname & name style.` : `${cross}   ${res.error}`
      ));
    }
    if (['avatar', 'pfp', 'av', 'banner'].includes(sub)) {
      const isBanner = sub === 'banner';
      if (isResetWord) {
        const res = await applyGuildBotProfile(message.guild, message.author, isBanner ? { resetBanner: true } : { resetAvatar: true });
        return replyV2(message, v2Notice(res.ok ? `${check}   reset server ${isBanner ? 'banner' : 'avatar'}.` : `${cross}   ${res.error}`));
      }
      const imgUrl = message.attachments.first()?.url || (rest[0] || '').replace(/^<|>$/g, '');
      if (!imgUrl) {
        return replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}customize ${isBanner ? 'banner' : 'avatar'} <image url | attachment | reset>\``));
      }
      const res = await applyGuildBotProfile(message.guild, message.author, isBanner ? { bannerUrl: imgUrl } : { avatarUrl: imgUrl });
      return replyV2(message, v2Notice(res.ok ? `${check}   updated ${BOT_NAME}'s server **${isBanner ? 'banner' : 'avatar'}**.` : `${cross}   ${res.error}`));
    }
    if (sub === 'bio') {
      if (!rest.length) {
        return replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}customize bio <text | reset>\``));
      }
      const res = await applyGuildBotProfile(message.guild, message.author, isResetWord && rest.length === 1 ? { resetBio: true } : { bio: rest.join(' ') });
      return replyV2(message, v2Notice(res.ok ? `${check}   ${isResetWord && rest.length === 1 ? 'cleared server bio' : 'updated server bio'}.` : `${cross}   ${res.error}`));
    }
    if (sub === 'name' || sub === 'nick') {
      if (!rest.length) {
        return replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}customize name <new name | reset>\``));
      }
      const res = await applyGuildBotProfile(message.guild, message.author, isResetWord && rest.length === 1 ? { resetName: true } : { name: rest.join(' ') });
      return replyV2(message, v2Notice(res.ok ? `${check}   ${res.profile?.nick ? `server display name set to **${res.profile.nick}**` : 'reset server nickname'}.` : `${cross}   ${res.error}`));
    }
    if (['namestyle', 'style', 'font', 'styles', 'ns'].includes(sub)) {
      if (!rest.length) {
        return message.reply(buildNameStyleStudioMessage(message.guild, message.author.id, cfg)).catch(() => null);
      }
      if (['list', 'help'].includes(firstTok)) {
        return replyV2(message, buildStyleCatalogPanel(cfg));
      }
      if (isResetWord && rest.length === 1) {
        const res = await applyGuildBotProfile(message.guild, message.author, { resetNameStyle: true });
        return replyV2(message, v2Notice(res.ok ? `${check}   reset ${BOT_NAME}'s display name style.` : `${cross}   ${res.error}`));
      }
      const fontKey = normalizeFontKey(firstTok);
      if (!fontKey) {
        if (STYLE_META[firstTok]) {
          const customBase = rest.slice(1).join(' ').trim();
          const res = await applyGuildBotProfile(message.guild, message.author, {
            unicodeStyle: firstTok,
            ...(customBase ? { name: customBase } : {}),
          });
          return replyV2(message, v2Notice(
            res.ok ? `${check}   display name set to **${res.profile.nick}** *(${STYLE_META[firstTok].label})*.` : `${cross}   ${res.error}`
          ));
        }
        return replyV2(message, v2Notice(`${cross}   unknown font \`${firstTok}\` — run \`${px}customize namestyle\` or \`${px}customize namestyle list\`.`));
      }
      const secondTok = (rest[1] || '').trim().toLowerCase();
      const effKey = normalizeEffectKey(secondTok) || 'solid';
      const colorStartIdx = normalizeEffectKey(secondTok) ? 2 : 1;
      const rawColors = rest.slice(colorStartIdx).join(' ');
      const res = await applyGuildBotProfile(message.guild, message.author, {
        nameStyle: { font: fontKey, effect: effKey, colors: rawColors },
      });
      return replyV2(message, v2Notice(
        res.ok
          ? `${check}   applied **${DISCORD_FONTS[fontKey].label} · ${DISCORD_EFFECTS[effKey].label}** to ${BOT_NAME}.`
          : `${cross}   ${res.error}`
      ));
    }
    return replyV2(message, v2Notice(
      `${getEmoji(cfg, 'sparkle')}   **${px}customize** commands\n` +
      `▸ \`${px}customize avatar <url|attachment|reset>\`\n` +
      `▸ \`${px}customize banner <url|attachment|reset>\`\n` +
      `▸ \`${px}customize bio <text|reset>\`\n` +
      `▸ \`${px}customize name <text|reset>\`\n` +
      `▸ \`${px}customize namestyle <style|list> [name]\`\n` +
      `▸ \`${px}customize view\`  ·  \`${px}customize reset\``
    ));
  }

  if (await handleTicketPrefix(message, command, args, cfg)) {
    return;
  }

  if (command === 'help') {
    if (!hasCommandAccess(message.member, cfg, 'help')) {
      return replyV2(message, v2Notice(`${cross}   only staff, admins, or authorized roles can view the help menu.`));
    }
    const arg = (args[0] || '').toLowerCase();
    const isCat = ['moderation', 'channels', 'tickets', 'templates', 'setup'].includes(arg);
    return sendHelpMenu(message, message.author.id, client, isCat ? arg : 'moderation', isCat ? null : (arg || null));
  }

  if (command === 'level' || command === 'lvl' || command === 'rank' || command === 'levels') {
    if (cfg?.level_enabled === false && !['menu', 'config'].includes((args[0] || '').toLowerCase())) return;
    const subArg = (args[0] || '').toLowerCase();
    if (subArg === 'menu' || subArg === 'config') {
      if (!isOwnerOrAdmin(message.member, cfg)) {
        return replyV2(message, v2Notice(`${cross}   only admins or the server owner can configure leveling.`));
      }
      return message.reply({
        ...buildLevelsMenu(message.guild, message.author.id, cfg),
        allowedMentions: { parse: [] },
      }).catch(() => null);
    }
    if (['lb', 'top', 'leaderboard'].includes(subArg)) {
      const mArg = (args[1] || '').toLowerCase();
      const mode = ['vc', 'voice'].includes(mArg) ? 'voice' : ['text', 'chat', 'msg'].includes(mArg) ? 'text' : 'all';
      return handleLevelLeaderboardReply(message, mode);
    }
    const targetId = parseTargetArgId(args[0]);
    const targetUser = (targetId ? await client.users.fetch(targetId).catch(() => null) : null) || message.author;
    const targetMember = targetUser.id === message.author.id
      ? message.member
      : await message.guild.members.fetch(targetUser.id).catch(() => null);
    return handleLevelCardReply(message, targetUser, targetMember);
  }

  if (command === 'say') {
    if (!hasCommandAccess(message.member, cfg, 'say')) {
      return replyV2(message, v2Notice(`${cross}   you don't have permission to use \`${px}say\`.`));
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
      return replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}say [#channel] <message>\``));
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
    if (!rawSub || rawSub === 'menu' || rawSub === 'list') {
      return message.reply({
        ...buildTemplatesMenu(message.guild, message.author.id, cfg, 0),
        allowedMentions: { parse: [] },
      }).catch(() => null);
    }
    const isSend = rawSub === 'send' || rawSub === 'post';
    const nameArg = isSend ? args[1] : args[0];
    const chArg = isSend ? args[2] : args[1];

    if (!nameArg) {
      return replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}template send <name> [#channel]\` (upload/manage via \`/template\`)`));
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
      return replyV2(message, v2Notice(`${cross}   you don't have permission to use \`${px}whois\`.`));
    }
    const idArg = parseTargetArgId(args[0]);
    const targetUser = (idArg ? await client.users.fetch(idArg).catch(() => null) : null) || message.author;
    return sendWhoisCard(message, targetUser);
  }

  if (command === 'fakeperm' || command === 'fakeperms' || command === 'fp') {
    return handleFakePermPrefix(client, message, args, cfg);
  }

  if (command === 'filter' || command === 'antifilter' || command === 'automod') {
    if (!isOwnerOrAdmin(message.member)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the server owner can manage auto-filters.`));
    }
    return handleFilterPrefix(message, args, cfg);
  }

  if (command === 'antiraid' || command === 'raidmode') {
    if (!isOwnerOrAdmin(message.member)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the server owner can manage anti-raid.`));
    }
    const effectiveArgs = command === 'raidmode' ? ['raidmode', ...args] : args;
    return handleAntiRaidPrefix(message, effectiveArgs, cfg);
  }

  if ((command === 'conf' || command === 'config') && (args[0] || '').toLowerCase() === 'antiraid') {
    if (!isOwnerOrAdmin(message.member)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the server owner can manage anti-raid.`));
    }
    return handleAntiRaidPrefix(message, args.slice(1), cfg);
  }

  if ((command === 'conf' || command === 'config') && ['staffrole', 'staff-role', 'modrole', 'mod-role', 'adminrole', 'admin-role'].includes((args[0] || '').toLowerCase())) {
    if (!isOwnerOrAdmin(message.member)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the server owner can configure staff/mod roles.`));
    }
    const key = (args[0] || '').toLowerCase();
    const field = key.startsWith('admin') ? 'mod_admin_role_id' : key.startsWith('mod') ? 'mod_role_id' : 'staff_role_id';
    const label = key.startsWith('admin') ? 'mod admin role' : key.startsWith('mod') ? 'moderator role' : 'staff role';
    const arg = (args[1] || '').trim();
    if (!arg) {
      return replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}conf ${key} <@role|clear>\``));
    }
    if (['clear', 'off', 'none', 'reset'].includes(arg.toLowerCase())) {
      DB.setConfigField(gid, field, undefined);
      return replyV2(message, v2Notice(`${check}   cleared the **${label}**.`));
    }
    const role = message.mentions.roles?.first() || message.guild.roles.cache.get(arg.replace(/[<@&>]/g, ''));
    if (!role || role.id === gid || role.managed) {
      return replyV2(message, v2Notice(`${cross}   mention a valid assignable role (or \`clear\`).`));
    }
    DB.setConfigField(gid, field, role.id);
    return replyV2(message, v2Notice(`${check}   **${label}** set to <@&${role.id}>.`), { allowedMentions: { parse: [] } });
  }

  if ((command === 'conf' || command === 'config') && (args[0] || '').toLowerCase() === 'welcome') {
    if (!isOwnerOrAdmin(message.member)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the owner can toggle welcome messages.`));
    }
    const valRaw = (args[1] || '').toLowerCase();
    let nextEnabled;
    if (['on', 'true', 'enable', 'enabled', '1'].includes(valRaw)) nextEnabled = true;
    else if (['off', 'false', 'disable', 'disabled', '0'].includes(valRaw)) nextEnabled = false;
    else nextEnabled = cfg?.welcome_enabled === false;

    DB.setConfigField(gid, 'welcome_enabled', nextEnabled);
    return replyV2(message, v2Notice(
      nextEnabled
        ? `${check}   **welcome system enabled** — member welcomes and \`/help\` welcome entries are active.`
        : `${check}   **welcome system disabled** — stopped welcomes and hid \`/conf welcome\` from \`/help\`.`
    ));
  }

  if ((command === 'conf' || command === 'config') && ['level', 'leveling'].includes((args[0] || '').toLowerCase())) {
    if (!isOwnerOrAdmin(message.member)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the owner can toggle leveling.`));
    }
    const valRaw = (args[1] || '').toLowerCase();
    let nextEnabled;
    if (['on', 'true', 'enable', 'enabled', '1'].includes(valRaw)) nextEnabled = true;
    else if (['off', 'false', 'disable', 'disabled', '0'].includes(valRaw)) nextEnabled = false;
    else nextEnabled = cfg?.level_enabled === false;

    DB.setConfigField(gid, 'level_enabled', nextEnabled);
    const { syncGuildSlashCommands } = require('./slash');
    await syncGuildSlashCommands(message.guild, client);
    return replyV2(message, v2Notice(
      nextEnabled
        ? `${check}   **leveling enabled** — \`/level\`, help entries & profile level lines are now visible.`
        : `${check}   **leveling disabled** — removed \`/level\` slash command and hid level from \`/help\` & embeds.`
    ));
  }

  if ((command === 'conf' || command === 'config') && (args[0] || '').toLowerCase() === 'color') {
    if (!isOwnerOrAdmin(message.member)) {
      return replyV2(message, v2Notice(`${cross}   only admins or the owner can change the general color.`));
    }
    const raw = (args[1] || '').trim();
    if (!raw) return replyV2(message, v2Notice(`${cross}   usage  ·  \`${px}conf color <#hex|reset>\``));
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
