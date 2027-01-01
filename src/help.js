'use strict';

const { ComponentType, StringSelectMenuBuilder } = require('discord.js');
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
      { name: `/conf antinuke · /conf antiraid · /filter  ·  ${px}antinuke / ${px}filter`, desc: 'interactive Bleed security, mass-join, scam & auto-mod menus' },
      { name: `/fakeperm · /access  ·  ${px}fakeperm / ${px}access`, desc: 'interactive Fake Permissions & role command access menus' },
      { name: `/conf mod menu · /conf action · /conf staff-role`, desc: 'interactive Jail, Mutes, Appeals, Staff Roles & Warn Escalations menus' },
      { name: `/conf welcome menu · /conf joinrole menu  ·  ${px}welcome / ${px}joinrole`, desc: 'interactive welcome JSON editor, delete-on-leave & auto join roles', requiresWelcome: true },
      { name: `/level menu · /level channel · /level config  ·  ${px}level config`, desc: 'interactive text + 5-min voice leveling & role rewards menu', requiresLevel: true },
      { name: `/template menu · /ignore menu  ·  ${px}template / ${px}ignore`, desc: 'interactive template publisher & channel ignores picker menus' },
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

const HELP_COMMAND_CARDS = Object.freeze({
  ban:       { syntax: '/ban [user] [reason] [duration] [delete_messages] [proof]', example: '/ban user:@raider reason:Mass spam delete_messages:All', perm: 'Ban Members', module: 'moderation' },
  kick:      { syntax: '/kick [user] [reason] [proof]', example: '/kick user:@user reason:Disruptive behavior', perm: 'Kick Members', module: 'moderation' },
  mute:      { syntax: '/mute [user] [duration] [reason]', example: '/mute user:@user duration:1h reason:Flooding', perm: 'Moderate Members', module: 'moderation' },
  jail:      { syntax: '/jail [user] [duration] [reason]', example: '/jail user:@user reason:Pending review', perm: 'Jail / Moderate Members', module: 'moderation' },
  warn:      { syntax: '/warn [user] [reason]', example: '/warn user:@user reason:Rule 2', perm: 'Warn / Staff', module: 'moderation' },
  conf:      { syntax: '/conf menu | /conf view | /conf <module>', example: '/conf menu', perm: 'Administrator', module: 'setup' },
  logs:      { syntax: '/logs menu', example: '/logs menu', perm: 'Administrator', module: 'setup' },
  antinuke:  { syntax: '/conf antinuke menu | status | whitelist', example: '/conf antinuke menu', perm: 'Server Owner', module: 'security' },
  antiraid:  { syntax: '/conf antiraid menu | config | state | whitelist', example: '/conf antiraid menu', perm: 'Administrator', module: 'security' },
  filter:    { syntax: '/filter menu | config | toggle | add | exempt', example: '/filter menu', perm: 'Administrator', module: 'security' },
  fakeperm:  { syntax: '/fakeperm menu | add | remove | list | perms', example: '/fakeperm menu', perm: 'Server Owner', module: 'security' },
  role:      { syntax: '/role [role]', example: '/role role:@VIP', perm: 'Manage Roles', module: 'channels & roles' },
  customize: { syntax: '/customize menu | namestyle | avatar | banner | bio | name', example: '/customize menu', perm: 'Administrator', module: 'customize' },
  level:     { syntax: '/level menu | view | leaderboard | config', example: '/level menu', perm: 'Administrator (config)', module: 'leveling' },
  welcome:   { syntax: '/conf welcome menu | channel | set-json | test', example: '/conf welcome menu', perm: 'Administrator', module: 'welcome' },
  template:  { syntax: '/template menu | create | send | list', example: '/template menu', perm: 'Staff / Command Access', module: 'templates' },
});

function buildHelpCommandCard(guild, cfg, cmdQuery) {
  const key = String(cmdQuery || '').replace(/^[/-]+/, '').trim().toLowerCase();
  const card = HELP_COMMAND_CARDS[key];
  if (!card) return null;
  const warnIc = getEmoji(cfg, 'modWarn');
  const inner = [
    v2Text(`**Command: /${key}**\n-# ${card.perm}`),
    v2Separator(true, 1),
    v2Text(
      `**Permission:** ${warnIc} ${card.perm}\n\n` +
      `**Syntax:** \`${card.syntax}\`\n` +
      `**Example:** \`${card.example}\``
    ),
    v2Separator(true, 1),
    v2Text(`-# Module: ${card.module}`),
  ];
  return [v2Container(inner, getEmbedColor(cfg))];
}

function buildHelpComponents(guild, cfg, cats, activeId, disabled = false) {
  const cat = cats.find(c => c.id === activeId) || cats[0];
  const sp = getEmoji(cfg, 'sparkle');
  const body = cat.commands.map(c => `${sp}   **${c.name}**\n-# ${c.desc}`).join('\n\n');

  const inner = [
    v2Text(`${getEmoji(cfg, cat.emojiKey)}   **${BOT_NAME.toLowerCase()} help  ·  ${cat.label}**`),
    v2Separator(true, 1),
    v2Text(body),
  ];

  if (cats.length > 1) {
    const sel = new StringSelectMenuBuilder()
      .setCustomId('zhelpsel')
      .setPlaceholder('Select help category...')
      .setDisabled(disabled)
      .addOptions(cats.map(c => ({
        label: c.label.charAt(0).toUpperCase() + c.label.slice(1),
        value: c.id,
        default: c.id === cat.id,
      })));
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
    inner.push(
      v2Separator(true, 1),
      new ActionRowBuilder().addComponents(sel).toJSON(),
      row.toJSON()
    );
  }

  return [v2Container(inner, getEmbedColor(cfg))];
}

async function sendHelpMenu(target, invokerId, client, initialCat = 'moderation', commandQuery = null) {
  const gid = target.guild?.id;
  const cfg = gid ? DB.getConfig(gid) : null;
  if (commandQuery) {
    const card = buildHelpCommandCard(target.guild, cfg, commandQuery);
    if (card) {
      return replyV2(target, card, { allowedMentions: { parse: [] }, guildId: gid });
    }
  }
  const cats = getHelpCategories(cfg);
  const resolvedInit = typeof initialCat === 'string' ? initialCat : 'moderation';
  let activeId = cats.some(c => c.id === resolvedInit) ? resolvedInit : cats[0].id;

  const sent = await replyV2(target, buildHelpComponents(target.guild, cfg, cats, activeId, false), {
    allowedMentions: { parse: [] },
    fetchReply: true,
    guildId: gid,
  });
  if (!sent || cats.length <= 1) return;

  const collector = sent.createMessageComponentCollector({ time: 180_000 });
  collector.on('collect', async (i) => {
    if (i.user.id !== invokerId) return i.reply({ content: 'Run `/help` yourself to browse.', ephemeral: true }).catch(() => {});
    if (i.customId === 'zhelpsel' && i.isStringSelectMenu()) {
      activeId = i.values?.[0] || activeId;
    } else if (i.customId.startsWith('zhelp:')) {
      const parts = i.customId.split(':');
      activeId = parts[parts.length - 1];
    } else return;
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
  buildHelpCommandCard,
  sendHelpMenu,
};
