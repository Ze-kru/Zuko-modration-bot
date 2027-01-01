'use strict';

const { ComponentType } = require('discord.js');
const DB = require('../db');
const { BOT_NAME, PREFIX } = require('./constants');
const { getEmoji, getEmbedColor, parseEmojiObject, getPrefix } = require('./utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2Separator, v2Payload, replyV2,
} = require('./v2');

function buildHelpCategories(px) {
  return [
  {
    id: 'moderation',
    label: 'moderation',
    emojiKey: 'modHammer',
    commands: [
      { name: `/ban  ·  /massban  ·  /hardban  ·  /unbanall`, desc: 'ban, bulk-ban up to 50, admin-locked hardban, or lift bans' },
      { name: `/unban · /softban · /kick · /masskick`, desc: 'unban, purge-softban, kick, or bulk-kick up to 50' },
      { name: `/mute · /jail · /imute · /rmute`, desc: 'timeout, jail (backs up roles), image-mute, or reaction-mute' },
      { name: `/strip @user  ·  /forcenick @user <nick|off>`, desc: 'strip dangerous roles or lock member nickname' },
      { name: `/warn · /warnings · /delwarn · /clearwarns`, desc: 'warnings with DM notices, case logs & auto-punish rules' },
      { name: `/modlogs · /case · /reason · /appeal`, desc: 'inspect cases, update reasons & manage DM appeals' },
    ],
  },
  {
    id: 'channels',
    label: 'channels & roles',
    emojiKey: 'modLock',
    commands: [
      { name: `/lock · /unlock · /lockdown start|end`, desc: 'lock one channel or all public text channels server-wide' },
      { name: `/hide · /unhide · /slowmode · /nuke`, desc: 'hide channels, set slowmode, or clone-nuke a channel' },
      { name: `/add @user [#channel]  ·  ${px}add`, desc: 'add a user to a channel with basic chat & attach file permissions' },
      { name: `/purge [has:links|images|embeds|mentions]`, desc: 'bulk delete recent messages (-purgebots, -purgelinks, -purgeimages)' },
      { name: `/nick @user [name]  ·  ${px}nick`, desc: 'change or reset member nickname' },
      { name: `/role [@role]  ·  ${px}role [@role]`, desc: 'customize role icon, unicode/custom emoji & color in interactive menu' },
      { name: `/temprole add|remove|list  ·  ${px}tr`, desc: 'assign or remove temporary roles' },
    ],
  },
  {
    id: 'tickets',
    label: 'tickets',
    emojiKey: 'modMail',
    commands: [
      { name: `/ticket dashboard  ·  /ticket quicksetup`, desc: 'open the web customizer (panels, forms, transcripts) or auto-create a support panel' },
      { name: `/new [panel]  ·  /ticket panel send|list`, desc: 'open a ticket or post a panel card in a channel' },
      { name: `/ticket claim|unclaim  ·  /ticket close|requestclose`, desc: 'claim a ticket, close with transcript + DM rating, or ask opener to confirm' },
      { name: `/ticket reopen · delete · add · remove · rename · move · priority`, desc: 'full staff controls inside ticket channels & threads' },
      { name: `/ticket transcript  ·  ${px}close · ${px}claim`, desc: 'generate HTML + web transcripts anytime' },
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
      { name: `/whois [@user]  ·  ${px}whois [@user]`, desc: 'inspect member info, roles & activity' },
    ],
  },
  {
    id: 'setup',
    label: 'setup & leveling',
    emojiKey: 'sparkle',
    commands: [
      { name: `/dashboard [section]  ·  ${px}dashboard`, desc: 'open the All-in-One Sapphire-style web customizer for every Zuko feature' },
      { name: `/conf menu  ·  /logs  ·  /customize menu  ·  ${px}conf / ${px}logs`, desc: 'interactive Bleed-style menus with dropdowns, pickers & edit buttons' },
      { name: `/customize avatar|banner|bio|name|namestyle|view|reset  ·  ${px}customize`, desc: 'customize per-server bot avatar, banner, bio & Nitro display name styles' },
      { name: `/conf prefix <symbol|reset>  ·  ${px}prefix`, desc: 'set a custom command prefix for this server' },
      { name: `/conf color <hex|reset>`, desc: 'set the single general embed color across Zuko' },
      { name: `/conf status [status] [type] [text]`, desc: 'change bot status (online/idle/dnd) and activity text' },
      { name: `/conf leveling [enabled]`, desc: 'enable or disable leveling, /level slash command & level display' },
      { name: `/conf antinuke config|whitelist|status`, desc: 'compromised admin/bot protection (Server/Bot Owner only)' },
      { name: `/conf antiraid config|state|whitelist  ·  ${px}raidmode`, desc: 'mass-join raid shield, age gate & emergency channel lockdown' },
      { name: `/filter add|toggle|config|exempt  ·  ${px}filter`, desc: 'scam/phishing detection, words, invites, spam & role/user exemptions' },
      { name: `/fakeperm add|remove|list|perms  ·  ${px}fakeperm`, desc: 'grant bot-only permissions to roles/users (Owner only)' },
      { name: `/conf staff-role · /conf mod · /conf action`, desc: 'set staff/mod/admin roles & toggle which mod commands staff can run' },
      { name: `/conf view`, desc: 'inspect all server configuration tabs' },
      { name: `/conf welcome ...`, desc: 'welcome toggle, channel, JSON code/file, onboarding wait & leave delete', requiresWelcome: true },
      { name: `/conf joinrole add|remove|list|clear|bots`, desc: 'auto-assign role(s) when members join the server' },
      { name: `/conf mod ...  ·  /conf admin ...`, desc: 'configure mod, admin, mute, jail, warn rules & appeals' },
      { name: `/conf logs set|clear|ignore-role|ignore-user`, desc: 'configure audit & event logs' },
      { name: `/conf emojis sync|list|set|reset`, desc: 'sync Developer Portal emojis or override slots' },
      { name: `/level channel|config|role|reset|ignore`, desc: 'configure text + 5-min voice leveling & role rewards', requiresLevel: true },
      { name: `/message-scan · /access · /ignore`, desc: 'scan history, grant command access & ignore channels' },
      { name: `${px}<cmd>  ·  @${BOT_NAME} <cmd>`, desc: 'prefix & mention trigger supported for staff/mod commands' },
    ],
  },
  ];
}

const HELP_CATEGORIES = buildHelpCategories(PREFIX);

function getHelpCategories(cfg) {
  const lvlEnabled = cfg?.level_enabled !== false;
  const welcomeEnabled = cfg?.welcome_enabled !== false;
  const px = getPrefix(cfg);
  return buildHelpCategories(px).map(cat => ({
    ...cat,
    label: !lvlEnabled && cat.id === 'setup' ? 'setup' : cat.label,
    commands: cat.commands.filter(c => (lvlEnabled || !c.requiresLevel) && (welcomeEnabled || !c.requiresWelcome)),
  }));
}

function buildHelpComponents(guild, cfg, cats, activeId, disabled = false) {
  const cat = cats.find(c => c.id === activeId) || cats[0];
  const sp = getEmoji(cfg, 'sparkle');
  const body = cat.commands.map(c => `${sp}   **${c.name}**\n-# ${c.desc}`).join('\n\n');

  const inner = [
    v2Text(`${getEmoji(cfg, cat.emojiKey)}   **${BOT_NAME.toLowerCase()} help  ·  ${cat.label}**`),
    v2Separator(false, 1),
    v2Text(body),
  ];

  if (cats.length > 1) {
    const row = new ActionRowBuilder().addComponents(
      ...cats.map(c => {
        const b = new ButtonBuilder()
          .setCustomId(`zhelp:${c.id}`)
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

async function sendHelpMenu(target, invokerId, client, initialCat = 'moderation') {
  const gid = target.guild?.id;
  const cfg = gid ? DB.getConfig(gid) : null;
  const cats = getHelpCategories(cfg);
  const resolvedInit = typeof initialCat === 'string' ? initialCat : 'moderation';
  let activeId = cats.some(c => c.id === resolvedInit) ? resolvedInit : cats[0].id;

  const sent = await replyV2(target, buildHelpComponents(target.guild, cfg, cats, activeId, false), {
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
    activeId = parts[parts.length - 1];
    const freshCfg = gid ? DB.getConfig(gid) : null;
    const freshCats = getHelpCategories(freshCfg);
    await i.update(v2Payload(buildHelpComponents(target.guild, freshCfg, freshCats, activeId, false), {
      allowedMentions: { parse: [] },
      guildId: gid,
    })).catch(() => {});
  });
  collector.on('end', () => {
    const freshCfg = gid ? DB.getConfig(gid) : null;
    const freshCats = getHelpCategories(freshCfg);
    sent.edit(v2Payload(buildHelpComponents(target.guild, freshCfg, freshCats, activeId, true), {
      allowedMentions: { parse: [] },
      guildId: gid,
    })).catch(() => {});
  });
}

module.exports = {
  HELP_CATEGORIES,
  getHelpCategories,
  sendHelpMenu,
};
