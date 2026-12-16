'use strict';

const { ComponentType } = require('discord.js');
const DB = require('../db');
const { BOT_NAME, PREFIX } = require('./constants');
const { getEmoji, getEmbedColor, parseEmojiObject } = require('./utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2Separator, v2Payload, replyV2,
} = require('./v2');

const PLAYER_CATEGORIES = [
  {
    id: 'general',
    label: 'leveling & general',
    emojiKey: 'crown',
    commands: [
      { name: `${PREFIX}help  ·  /help`, desc: 'open this command guide' },
      { name: `/level view [@user]  ·  ${PREFIX}lvl [@user]`, desc: 'view text + 5-min vc level progress' },
      { name: `/level leaderboard [mode]  ·  ${PREFIX}lvl lb`, desc: 'top members by level, chat, or voice' },
    ],
  },
];

const ADMIN_CATEGORIES = [
  {
    id: 'moderation',
    label: 'moderation',
    emojiKey: 'modHammer',
    commands: [
      { name: `/ban  ·  ${PREFIX}ban @user [dur|all] [reason]`, desc: 'ban member with optional duration & delete ALL messages' },
      { name: `/unban  ·  ${PREFIX}unban <id> [reason]`, desc: 'unban user by ID' },
      { name: `/softban  ·  ${PREFIX}softban @user [all] [reason]`, desc: 'ban + unban to purge messages' },
      { name: `/kick  ·  ${PREFIX}kick @user [reason]`, desc: 'kick member' },
      { name: `/mute  ·  ${PREFIX}mute @user <dur> [reason]`, desc: 'timeout or mute-role a member' },
      { name: `/unmute  ·  ${PREFIX}unmute @user [reason]`, desc: 'remove timeout and mute role' },
      { name: `/warn  ·  ${PREFIX}warn @user <reason>`, desc: 'issue a warning case' },
      { name: `/warnings  ·  ${PREFIX}warns [@user]`, desc: 'view active warnings' },
      { name: `/delwarn <id>  ·  /clearwarns @user`, desc: 'remove one or all active warnings' },
      { name: `/modlogs @user  ·  /case <id>  ·  /reason <id> <text>`, desc: 'inspect or update moderation cases' },
      { name: `/appeal toggle|accept|deny|list`, desc: 'manage punishment appeals' },
    ],
  },
  {
    id: 'channels',
    label: 'channels & roles',
    emojiKey: 'modLock',
    commands: [
      { name: `/lock · /unlock  ·  ${PREFIX}lock · ${PREFIX}unlock`, desc: 'lock or unlock channel for @everyone' },
      { name: `/hide · /unhide  ·  ${PREFIX}hide · ${PREFIX}unhide`, desc: 'hide or unhide channel for @everyone' },
      { name: `/slowmode <dur|off>  ·  ${PREFIX}slowmode`, desc: 'set or clear slowmode' },
      { name: `/purge <1-100>  ·  ${PREFIX}purge <1-100>`, desc: 'bulk delete recent messages' },
      { name: `/nick @user [name]  ·  ${PREFIX}nick`, desc: 'change or reset member nickname' },
      { name: `/temprole add|remove|list  ·  ${PREFIX}tr`, desc: 'assign or remove temporary roles' },
    ],
  },
  {
    id: 'templates',
    label: 'say & templates',
    emojiKey: 'scroll',
    commands: [
      { name: `/say <message> [channel] [reply_to]`, desc: 'send a message as Zuko' },
      { name: `/template create|set-json <name> [channel] [file]`, desc: 'upload embed/V2 JSON (.json file or paste) with optional set channel' },
      { name: `/template send <name> [channel]`, desc: 'post saved JSON template to its set channel (or target channel)' },
      { name: `/template set-channel · edit · preview · list · json · delete`, desc: 'manage saved JSON templates' },
      { name: `/whois [@user]  ·  ${PREFIX}whois [@user]`, desc: 'inspect member info, roles & activity' },
    ],
  },
  {
    id: 'setup',
    label: 'setup & leveling',
    emojiKey: 'sparkle',
    commands: [
      { name: `/setup color <hex|reset>`, desc: 'set the single general embed color across Zuko' },
      { name: `/setup status [status] [type] [text]`, desc: 'change bot status (online/idle/dnd) and activity text' },
      { name: `/setup view · /setup action`, desc: 'inspect config or toggle staff mod permissions' },
      { name: `/setup welcome ...`, desc: 'welcome channel, JSON code/file, onboarding wait & leave delete' },
      { name: `/setup joinrole add|remove|list|clear|bots`, desc: 'auto-assign role(s) when members join the server' },
      { name: `/setup mod ...  ·  /setup admin ...`, desc: 'configure mod, admin, mute, immune & appeal settings' },
      { name: `/setup logs set|clear|ignore-role|ignore-user`, desc: 'configure audit & event logs' },
      { name: `/setup emojis sync|list|set|reset`, desc: 'sync Developer Portal emojis or override slots' },
      { name: `/level channel|config|role|reset|ignore`, desc: 'configure text + 5-min voice leveling & role rewards' },
      { name: `/message-scan · /access · /ignore`, desc: 'scan history, grant command access & ignore channels' },
    ],
  },
];

function buildHelpComponents(guild, cfg, cats, activeId, adminMode, disabled = false) {
  const cat = cats.find(c => c.id === activeId) || cats[0];
  const sp = getEmoji(cfg, 'sparkle');
  const body = cat.commands.map(c => `${sp}   **${c.name}**\n-# ${c.desc}`).join('\n\n');

  const inner = [
    v2Text(`${getEmoji(cfg, cat.emojiKey)}   **${BOT_NAME.toLowerCase()} ${adminMode ? 'staff ' : ''}help  ·  ${cat.label}**`),
    v2Separator(false, 1),
    v2Text(body),
  ];

  if (cats.length > 1) {
    const row = new ActionRowBuilder().addComponents(
      ...cats.map(c => {
        const b = new ButtonBuilder()
          .setCustomId(`zhelp:${adminMode ? 'a' : 'p'}:${c.id}`)
          .setLabel(c.label)
          .setStyle(c.id === cat.id ? ButtonStyle.Primary : ButtonStyle.Secondary)
          .setDisabled(disabled);
        const em = parseEmojiObject(getEmoji(cfg, c.emojiKey));
        if (em) try { b.setEmoji(em); } catch (_) {}
        return b;
      })
    );
    inner.push(v2Separator(false, 1), row.toJSON());
  }

  return [v2Container(inner, getEmbedColor(cfg))];
}

async function sendHelpMenu(target, invokerId, client, adminMode = false, initialCat = 'moderation') {
  const gid = target.guild?.id;
  const cfg = gid ? DB.getConfig(gid) : null;
  const cats = adminMode ? ADMIN_CATEGORIES : PLAYER_CATEGORIES;
  let activeId = cats.some(c => c.id === initialCat) ? initialCat : cats[0].id;

  const sent = await replyV2(target, buildHelpComponents(target.guild, cfg, cats, activeId, adminMode, false), {
    allowedMentions: { parse: [] },
    fetchReply: true,
    guildId: gid,
  });
  if (!sent || cats.length <= 1) return;

  const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: 180_000 });
  collector.on('collect', async (i) => {
    if (i.user.id !== invokerId) return i.reply({ content: 'Run `/help` yourself to browse.', ephemeral: true }).catch(() => {});
    const parts = i.customId.split(':');
    if (parts[0] !== 'zhelp') return;
    activeId = parts[2];
    await i.update(v2Payload(buildHelpComponents(target.guild, DB.getConfig(gid), cats, activeId, adminMode, false), {
      allowedMentions: { parse: [] },
      guildId: gid,
    })).catch(() => {});
  });
  collector.on('end', () => {
    sent.edit(v2Payload(buildHelpComponents(target.guild, DB.getConfig(gid), cats, activeId, adminMode, true), {
      allowedMentions: { parse: [] },
      guildId: gid,
    })).catch(() => {});
  });
}

module.exports = {
  PLAYER_CATEGORIES,
  ADMIN_CATEGORIES,
  sendHelpMenu,
};
