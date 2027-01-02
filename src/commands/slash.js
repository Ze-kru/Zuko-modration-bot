'use strict';

const { SlashCommandBuilder, ChannelType, ComponentType, REST, Routes } = require('discord.js');
const DB = require('../../db');
const { logInfo, logError } = require('../logger');
const {
  BOT_NAME, PREFIX, EMOJIS, DEFAULT_EMBED_COLOR, IGNORE_CATEGORIES, applyPortalEmojis,
} = require('../constants');
const {
  fmt, fmtDuration, parseHexColor, formatHexColor, getEmoji, getEmbedColor,
  isOwner, isOwnerOrAdmin, isAuthorized, GRANTABLE_COMMANDS, hasCommandAccess, applyBotPresence, normalizePrefix,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Panel, v2Notice, v2Payload, replyV2, sendV2,
} = require('../v2');
const { sendHelpMenu } = require('../help');
const { VIEW_CATEGORIES, sendConfigView } = require('../configView');
const {
  isModAdmin, handleStaffActionToggleButton, handleModAppealInteraction, replyNoModPerms,
} = require('../features/moderation');
const {
  attachModAndLogSetupGroups, handleSetupModAndLogsSlash, buildModSlashCommands, handleModSlash,
} = require('./modSlash');
const { sendWhoisCard } = require('../features/whois');
const {
  DISCORD_FONTS, DISCORD_EFFECTS, STYLE_META, parseStyleColors,
  applyGuildBotProfile, resetGuildBotProfile, applyGlobalBotProfile,
  buildNameStyleStudioMessage, buildBotCustomizeMenu, handleCustomizeInteraction, buildCustomizeViewPanel,
} = require('../features/botCustomize');
const {
  buildServerSettingsMenu, buildServerLogsMenu, buildPaginatedListMenu,
  buildJailConfigMenu, buildWarnRulesMenu, buildRoleStyleMenu, handleBleedMenuInteraction,
} = require('../features/bleedMenus');
const {
  buildAntinukeMenu, buildAntiraidMenu, buildFilterMenu, buildFakePermsMenu,
  buildCommandAccessMenu, buildLevelsMenu, buildWelcomeMenu, buildTemplatesMenu,
  buildIgnoresMenu, handleBleedSubMenuInteraction,
} = require('../features/bleedSubMenus');
const {
  downloadAttachmentText, downloadAttachmentBuffer, parseTemplateInput,
  handleTemplateSlash, handleTemplateAutocomplete, handleTemplateModalSubmit,
} = require('../features/templates');
const {
  buildWelcomePayload, getMissingWelcomeAttachments, handleWelcomeQuickPingButton, showWelcomeJsonModal, handleWelcomeModalSubmit,
} = require('../features/welcome');
const { handleModPremiumButton } = require('../features/modPremium');
const { getAntiNukeSettings } = require('../features/antiNuke');
const { handleAntiRaidSlash } = require('../features/antiRaid');
const { handleFilterSlash } = require('../features/filters');
const {
  handleFakePermSlash, getFakePermAutocompleteChoices, hasFakePermission,
} = require('../features/fakePerms');
const {
  handleTicketSlash, handleTicketButton, handleTicketSelect, handleTicketModal, handleTicketAutocomplete,
} = require('../features/tickets');
const { signDashboardUrl, isOAuthConfigured } = require('../features/ticketLinks');
const {
  buildMessageScanProgressPanel, handleMessageScanButton, scanGuildMessageHistory, requestStopMessageScan,
} = require('../features/messages');
const {
  DEFAULT_LEVEL_COOLDOWN_MS, syncGuildLevelsFromMessageStats, backfillLevelRoles,
  isLevelIgnored, resetUserLevel, setUserLevelIgnored, getLevelSettings, getLevelRoleMap,
  handleLevelCardReply, handleLevelLeaderboardReply,
} = require('../features/leveling');

const TEXT_CH = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const IGNORE_CHOICES = Object.entries(IGNORE_CATEGORIES).map(([value, meta]) => ({
  name: `${meta.label} (${value})`,
  value,
}));

async function syncApplicationEmojis(client) {
  const appId = client?.application?.id || client?.user?.id;
  if (!appId || !client?.rest) return { bound: 0, total: 0 };
  const fs = require('fs');
  const path = require('path');
  try {
    const res = await client.rest.get(`/applications/${appId}/emojis`);
    const items = Array.isArray(res?.items) ? [...res.items] : (Array.isArray(res) ? [...res] : []);
    const existing = new Set(items.map(e => String(e?.name || '').toLowerCase()));

    // Auto-upload bundled Bleed UI PNG icons if missing from Developer Portal
    const emojiDir = path.join(__dirname, '..', 'assets', 'emojis');
    if (fs.existsSync(emojiDir)) {
      const files = fs.readdirSync(emojiDir).filter(f => /\.(png|gif)$/i.test(f));
      for (const file of files) {
        const ename = file.replace(/\.(png|gif)$/i, '').toLowerCase();
        if (existing.has(ename)) continue;
        try {
          const buf = fs.readFileSync(path.join(emojiDir, file));
          const ext = file.toLowerCase().endsWith('.gif') ? 'gif' : 'png';
          const created = await client.rest.post(`/applications/${appId}/emojis`, {
            body: { name: ename, image: `data:image/${ext};base64,${buf.toString('base64')}` },
          });
          if (created?.id) {
            items.push(created);
            existing.add(ename);
          }
        } catch (_) {}
      }
    }

    return applyPortalEmojis(items);
  } catch (err) {
    console.warn('[Emojis] Could not fetch/sync application emojis:', err.message);
    return { bound: 0, total: Object.keys(EMOJIS).length };
  }
}

async function createLongScanUpdater(interaction) {
  await interaction.deferReply();
  const replyMsg = await interaction.fetchReply().catch(() => null);
  let editing = false;

  const editStatus = async (components) => {
    if (editing) return;
    editing = true;
    const payload = v2Payload(components, { allowedMentions: { parse: [] }, guildId: interaction.guild.id });
    try {
      if (Date.now() - interaction.createdTimestamp < 12 * 60 * 1000) {
        const edited = await interaction.editReply(payload).catch(() => null);
        if (edited) return true;
      }
      if (replyMsg && interaction.channel?.messages) {
        const edited = await interaction.channel.messages.edit(replyMsg.id, payload).catch(() => null);
        if (edited) return true;
      }
      return false;
    } finally {
      editing = false;
    }
  };

  const finish = async (components) => {
    const payload = v2Payload(components, { allowedMentions: { parse: [] }, guildId: interaction.guild.id });
    if (Date.now() - interaction.createdTimestamp < 12 * 60 * 1000) {
      const edited = await interaction.editReply(payload).catch(() => null);
      if (edited) return edited;
    }
    if (replyMsg && interaction.channel?.messages) {
      const edited = await interaction.channel.messages.edit(replyMsg.id, payload).catch(() => null);
      if (edited) return edited;
    }
    if (interaction.channel) {
      return sendV2(interaction.channel, components, { allowedMentions: { parse: [] }, guildId: interaction.guild.id });
    }
    return null;
  };

  return { editStatus, finish };
}

function buildSlashCommands(cfg = null) {
  const levelEnabled = cfg?.level_enabled !== false;
  const setup = new SlashCommandBuilder()
    .setName('conf')
    .setDescription(`Configure ${BOT_NAME} server settings`)
    .addSubcommand(s => s
      .setName('menu')
      .setDescription('Open interactive Bleed-style Server Settings menu')
    )
    .addSubcommand(s => s
      .setName('view')
      .setDescription('View server settings')
      .addStringOption(o => o.setName('section').setDescription('Jump to a config section').setAutocomplete(true))
    )
    .addSubcommand(s => s
      .setName('color')
      .setDescription('Set the single general embed color across Zuko')
      .addStringOption(o => o.setName('hex').setDescription('Hex color (e.g. #18191C) or "reset"').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('prefix')
      .setDescription('Set a custom command prefix for this server (or "reset")')
      .addStringOption(o => o.setName('value').setDescription('Prefix (1–10 chars, e.g. !, ?, .) or "reset"').setRequired(true).setMaxLength(10))
    )
    .addSubcommand(s => s
      .setName('staff-role')
      .setDescription('Set or clear the Staff role (access to /help, /whois, /say, /template & enabled mod actions)')
      .addRoleOption(o => o.setName('role').setDescription('Staff role'))
      .addBooleanOption(o => o.setName('clear').setDescription('Clear the Staff role'))
    )
    .addSubcommand(s => s
      .setName('leveling')
      .setDescription('Enable or disable leveling (hides /level slash command, help entries & level embeds)')
      .addBooleanOption(o => o.setName('enabled').setDescription('True = enable leveling, False = disable & hide completely'))
    )
    .addSubcommand(s => s
      .setName('status')
      .setDescription('Change Zuko\'s Discord status (online/idle/dnd/invisible) & activity sentence')
      .addStringOption(o => o.setName('status').setDescription('Online status').addChoices(
        { name: 'Online', value: 'online' },
        { name: 'Idle', value: 'idle' },
        { name: 'Do Not Disturb (DND)', value: 'dnd' },
        { name: 'Invisible / Offline', value: 'invisible' },
      ))
      .addStringOption(o => o.setName('type').setDescription('Activity type').addChoices(
        { name: 'Watching', value: 'watching' },
        { name: 'Playing', value: 'playing' },
        { name: 'Listening to', value: 'listening' },
        { name: 'Competing in', value: 'competing' },
        { name: 'Custom Status', value: 'custom' },
        { name: 'Clear Activity', value: 'none' },
      ))
      .addStringOption(o => o.setName('text').setDescription('Activity sentence (supports {servers} and {members})').setMaxLength(128))
      .addBooleanOption(o => o.setName('clear').setDescription('Clear the activity sentence completely'))
    )
    .addSubcommandGroup(g => g
      .setName('emojis')
      .setDescription('Sync or override Developer Portal emojis')
      .addSubcommand(s => s.setName('sync').setDescription('Fetch & bind all zuko_* emojis from Discord Developer Portal'))
      .addSubcommand(s => s.setName('list').setDescription('List all emoji slots and current bindings'))
      .addSubcommand(s => s
        .setName('set')
        .setDescription('Override an emoji slot manually')
        .addStringOption(o => o.setName('slot').setDescription('Emoji slot').setRequired(true).setAutocomplete(true))
        .addStringOption(o => o.setName('emoji').setDescription('Emoji (<:name:id> or unicode)').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('reset')
        .setDescription('Reset an emoji slot back to portal default')
        .addStringOption(o => o.setName('slot').setDescription('Emoji slot').setRequired(true).setAutocomplete(true))
      )
    )
    .addSubcommandGroup(g => g
      .setName('welcome')
      .setDescription('Configure welcome toggle, channel, custom JSON layout & delete-on-leave')
      .addSubcommand(s => s
        .setName('toggle')
        .setDescription('Enable or disable welcomes (hides /conf welcome from /help when disabled)')
        .addBooleanOption(o => o.setName('enabled').setDescription('True = enable welcomes, False = disable & hide from /help'))
      )
      .addSubcommand(s => s
        .setName('channel')
        .setDescription('Set or disable the welcome channel')
        .addChannelOption(o => o.setName('channel').setDescription('Welcome channel').addChannelTypes(...TEXT_CH))
        .addBooleanOption(o => o.setName('clear').setDescription('Disable welcome messages'))
      )
      .addSubcommand(s => s
        .setName('set-json')
        .setDescription('Upload a custom welcome embed or Components V2 JSON (file, code, or modal)')
        .addAttachmentOption(o => o.setName('file').setDescription('Upload a .json/.txt file (Discohook / V2 JSON)'))
        .addStringOption(o => o.setName('code').setDescription('Or paste inline JSON directly (omit to open modal)'))
        .addAttachmentOption(o => o.setName('image').setDescription('Optional image/gif used as attachment://filename in your JSON'))
      )
      .addSubcommand(s => s
        .setName('reset-json')
        .setDescription('Reset welcome message back to default Zuko plain V2 card')
      )
      .addSubcommand(s => s
        .setName('pingrole')
        .setDescription('Set or clear the quick ping button role on default welcome cards')
        .addRoleOption(o => o.setName('role').setDescription('Ping role'))
        .addBooleanOption(o => o.setName('clear').setDescription('Remove quick ping role'))
      )
      .addSubcommand(s => s
        .setName('onboarding')
        .setDescription('Wait for Discord onboarding completion before posting welcome')
        .addBooleanOption(o => o.setName('wait').setDescription('True = wait up to 30s for onboarding, False = post on join').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('delete-on-leave')
        .setDescription('Auto-delete the welcome message if the member leaves')
        .addStringOption(o => o.setName('mode').setDescription('Leave deletion window').setRequired(true).addChoices(
          { name: 'Within 24 hours (Default)', value: '24h' },
          { name: 'Within 7 days', value: '7d' },
          { name: 'Always delete on leave', value: 'always' },
          { name: 'Off (Never delete)', value: 'off' },
        ))
      )
      .addSubcommand(s => s
        .setName('test')
        .setDescription('Preview the configured welcome message in this channel')
      )
      .addSubcommand(s => s
        .setName('menu')
        .setDescription('Open interactive Bleed-style Welcome & Join Roles menu')
      )
    )
    .addSubcommandGroup(g => g
      .setName('joinrole')
      .setDescription('Auto-assign role(s) when members join the server')
      .addSubcommand(s => s.setName('menu').setDescription('Open interactive paginated Join Roles menu'))
      .addSubcommand(s => s
        .setName('add')
        .setDescription('Add a role to automatically give new members on join')
        .addRoleOption(o => o.setName('role').setDescription('Role to assign on join').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('remove')
        .setDescription('Remove a role from the auto join role list')
        .addRoleOption(o => o.setName('role').setDescription('Role to remove').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('list')
        .setDescription('View configured join role(s) and settings')
      )
      .addSubcommand(s => s
        .setName('clear')
        .setDescription('Disable & clear all configured join roles')
      )
      .addSubcommand(s => s
        .setName('bots')
        .setDescription('Choose whether bots also receive join roles')
        .addBooleanOption(o => o.setName('include').setDescription('True = give join roles to bots too, False = humans only').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('screening')
        .setDescription('Wait for Discord Membership Screening acceptance before assigning join roles')
        .addBooleanOption(o => o.setName('wait').setDescription('True = wait until member passes screening (Recommended)').setRequired(true))
      )
    )
    .addSubcommandGroup(g => g
      .setName('antinuke')
      .setDescription('Anti-nuke & compromised admin/bot protection (Server/Bot Owner only)')
      .addSubcommand(s => s
        .setName('config')
        .setDescription('Configure Anti-Nuke threshold, punishment & alert logging')
        .addBooleanOption(o => o.setName('enabled').setDescription('Enable or disable Anti-Nuke protection'))
        .addIntegerOption(o => o.setName('threshold').setDescription('Max destructive actions within window before trigger (2-20, default 3)').setMinValue(2).setMaxValue(20))
        .addIntegerOption(o => o.setName('window_sec').setDescription('Detection window in seconds (5-120, default 15)').setMinValue(5).setMaxValue(120))
        .addStringOption(o => o.setName('punishment').setDescription('Action taken against rogue admin/bot').addChoices(
          { name: 'Strip Dangerous Roles (Default — kicks/bans rogue bots)', value: 'strip' },
          { name: 'Ban Actor', value: 'ban' },
          { name: 'Kick Actor', value: 'kick' },
          { name: 'Jail Actor', value: 'jail' },
        ))
        .addChannelOption(o => o.setName('log_channel').setDescription('Dedicated Anti-Nuke alert channel (defaults to Actions Log)').addChannelTypes(...TEXT_CH))
        .addBooleanOption(o => o.setName('revert').setDescription('Automatically revert nuker changes (restore roles/channels/unban, default True)'))
        .addBooleanOption(o => o.setName('dm_owner').setDescription('DM the server owner when Anti-Nuke triggers (default True)'))
      )
      .addSubcommand(s => s
        .setName('whitelist')
        .setDescription('Whitelist or unwhitelist a trusted admin, bot, or role from Anti-Nuke')
        .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(
          { name: 'Add', value: 'add' },
          { name: 'Remove', value: 'remove' },
          { name: 'List', value: 'list' },
          { name: 'Clear All', value: 'clear' },
        ))
        .addUserOption(o => o.setName('user').setDescription('Trusted admin or bot'))
        .addRoleOption(o => o.setName('role').setDescription('Trusted role'))
      )
      .addSubcommand(s => s
        .setName('status')
        .setDescription('Open interactive Antinuke menu & view whitelist')
      )
      .addSubcommand(s => s
        .setName('menu')
        .setDescription('Open interactive Bleed-style Antinuke menu')
      )
    )
    .addSubcommandGroup(g => g
      .setName('antiraid')
      .setDescription('Bleed-style Anti-Raid mass-join & account-age protection (Admin+)')
      .addSubcommand(s => s
        .setName('menu')
        .setDescription('Open interactive Bleed-style Antiraid menu')
      )
      .addSubcommand(s => s
        .setName('status')
        .setDescription('View current Anti-Raid settings, raid state & whitelist')
      )
      .addSubcommand(s => s
        .setName('state')
        .setDescription('Manually turn Raid Mode on or off (can lock public channels or auto-kick/ban joins)')
        .addBooleanOption(o => o.setName('active').setDescription('True = enable Raid Mode now, False = lift Raid Mode').setRequired(true))
        .addStringOption(o => o.setName('action').setDescription('Action while Raid Mode is active').addChoices(
          { name: 'No Punishment (Alert / Log Only)', value: 'none' },
          { name: 'Kick New Joins', value: 'kick' },
          { name: 'Ban New Joins', value: 'ban' },
          { name: 'Lockdown Public Channels', value: 'lockdown' },
        ))
        .addStringOption(o => o.setName('duration').setDescription('Auto-expire duration (e.g. 5m, 30m — omit for manual lift)'))
      )
      .addSubcommand(s => s
        .setName('config')
        .setDescription('Configure mass-join threshold, punishment, account age gate & alert log')
        .addBooleanOption(o => o.setName('enabled').setDescription('Enable or disable automatic Anti-Raid detection'))
        .addIntegerOption(o => o.setName('threshold').setDescription('Joins within window before triggering raid mode (3-100, default 15)').setMinValue(3).setMaxValue(100))
        .addIntegerOption(o => o.setName('window_seconds').setDescription('Join burst window in seconds (3-120, default 10)').setMinValue(3).setMaxValue(120))
        .addStringOption(o => o.setName('punishment').setDescription('Action when mass-join raid triggers').addChoices(
          { name: 'No Punishment (Alert / Log Only)', value: 'none' },
          { name: 'Kick Raiders (Default)', value: 'kick' },
          { name: 'Ban Raiders', value: 'ban' },
          { name: 'Lockdown Public Channels', value: 'lockdown' },
        ))
        .addStringOption(o => o.setName('raid_duration').setDescription('How long auto-raid mode stays active (e.g. 3m, 10m)'))
        .addIntegerOption(o => o.setName('min_account_age_days').setDescription('Minimum Discord account age in days (0 = off)').setMinValue(0).setMaxValue(365))
        .addStringOption(o => o.setName('age_action').setDescription('Action on accounts below min age').addChoices(
          { name: 'No Punishment (Alert Only)', value: 'none' },
          { name: 'Kick', value: 'kick' },
          { name: 'Ban', value: 'ban' },
        ))
        .addBooleanOption(o => o.setName('kick_no_avatar').setDescription('Action incoming joins that have the default avatar'))
        .addBooleanOption(o => o.setName('dm_owner').setDescription('DM server owner on Anti-Raid triggers'))
        .addChannelOption(o => o.setName('log_channel').setDescription('Dedicated Anti-Raid alert channel').addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('whitelist')
        .setDescription('Exempt or unexempt a user/bot ID from Anti-Raid')
        .addStringOption(o => o.setName('mode').setDescription('Action').setRequired(true).addChoices(
          { name: 'Add', value: 'add' },
          { name: 'Remove', value: 'remove' },
          { name: 'Clear All', value: 'clear' },
        ))
        .addUserOption(o => o.setName('user').setDescription('User or bot to whitelist'))
      )
    );

  attachModAndLogSetupGroups(setup);

  const help = new SlashCommandBuilder()
    .setName('help')
    .setDescription(`View ${BOT_NAME} staff & moderation command menu`)
    .addStringOption(o => o.setName('category').setDescription('Jump to category').addChoices(
      { name: 'Moderation', value: 'moderation' },
      { name: 'Channels & Roles', value: 'channels' },
      { name: 'Tickets & Web', value: 'tickets' },
      { name: 'Say & Templates', value: 'templates' },
      { name: 'Setup', value: 'setup' },
    ))
    .addStringOption(o => o.setName('command').setDescription('Inspect a specific command (syntax, example & required permission)'));

  const say = new SlashCommandBuilder()
    .setName('say')
    .setDescription(`Make ${BOT_NAME} say a message (Staff+)`)
    .addStringOption(o => o.setName('message').setDescription('Message content to send').setRequired(true).setMaxLength(2000))
    .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH))
    .addStringOption(o => o.setName('reply_to').setDescription('Optional message ID in target channel to reply to'))
    .addBooleanOption(o => o.setName('allow_pings').setDescription('Allow user/role mentions (Admin+ only)'));

  const template = new SlashCommandBuilder()
    .setName('template')
    .setDescription('Upload embed/V2 JSON templates and post them to a set channel (Staff+)')
    .addSubcommand(s => s
      .setName('create')
      .setDescription('Create a template by uploading .json or pasting JSON code')
      .addStringOption(o => o.setName('name').setDescription('Template name (e.g. rules)').setRequired(true).setMaxLength(60))
      .addChannelOption(o => o.setName('channel').setDescription('Target channel where /template send will post it').addChannelTypes(...TEXT_CH))
      .addAttachmentOption(o => o.setName('file').setDescription('Upload a .json embed / Components V2 file (omit to paste in modal)'))
      .addStringOption(o => o.setName('code').setDescription('Optional inline JSON or text (omit to paste in modal)').setMaxLength(2000))
      .addBooleanOption(o => o.setName('post_now').setDescription('Immediately post in the target channel after saving'))
    )
    .addSubcommand(s => s
      .setName('set-json')
      .setDescription('Upload or replace JSON code for a template (creates if missing)')
      .addStringOption(o => o.setName('name').setDescription('Template name').setRequired(true).setAutocomplete(true).setMaxLength(60))
      .addChannelOption(o => o.setName('channel').setDescription('Target channel to post in').addChannelTypes(...TEXT_CH))
      .addAttachmentOption(o => o.setName('file').setDescription('Optional .json file (leave empty to paste JSON in modal)'))
      .addStringOption(o => o.setName('code').setDescription('Optional inline JSON').setMaxLength(2000))
      .addBooleanOption(o => o.setName('post_now').setDescription('Immediately post in the target channel after saving'))
    )
    .addSubcommand(s => s
      .setName('set-channel')
      .setDescription('Set or clear the default posting channel for a template')
      .addStringOption(o => o.setName('name').setDescription('Template name').setRequired(true).setAutocomplete(true))
      .addChannelOption(o => o.setName('channel').setDescription('Target channel').addChannelTypes(...TEXT_CH))
      .addBooleanOption(o => o.setName('clear').setDescription('Clear saved target channel'))
    )
    .addSubcommand(s => s
      .setName('send')
      .setDescription('Post a saved template in its set channel (or a chosen channel)')
      .addStringOption(o => o.setName('name').setDescription('Template name').setRequired(true).setAutocomplete(true))
      .addChannelOption(o => o.setName('channel').setDescription('Override channel (defaults to template channel or current)').addChannelTypes(...TEXT_CH))
      .addStringOption(o => o.setName('reply_to').setDescription('Optional message ID to reply to'))
      .addBooleanOption(o => o.setName('allow_pings').setDescription('Allow user/role mentions (Admin+ only)'))
    )
    .addSubcommand(s => s
      .setName('edit')
      .setDescription('Edit an existing template JSON via modal or .json upload')
      .addStringOption(o => o.setName('name').setDescription('Template name').setRequired(true).setAutocomplete(true))
      .addAttachmentOption(o => o.setName('file').setDescription('Optional .json file replacement'))
      .addChannelOption(o => o.setName('channel').setDescription('Update default target channel').addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('preview')
      .setDescription('Preview a saved template privately')
      .addStringOption(o => o.setName('name').setDescription('Template name').setRequired(true).setAutocomplete(true))
    )
    .addSubcommand(s => s
      .setName('json')
      .setDescription('Download the raw saved JSON of a template')
      .addStringOption(o => o.setName('name').setDescription('Template name').setRequired(true).setAutocomplete(true))
    )
    .addSubcommand(s => s.setName('menu').setDescription('Open interactive Bleed-style Templates menu'))
    .addSubcommand(s => s.setName('list').setDescription('List all saved templates'))
    .addSubcommand(s => s
      .setName('delete')
      .setDescription('Delete a saved template')
      .addStringOption(o => o.setName('name').setDescription('Template name').setRequired(true).setAutocomplete(true))
    );

  const whois = new SlashCommandBuilder()
    .setName('whois')
    .setDescription('Inspect member info, account/join age, roles & activity (Staff+)')
    .addUserOption(o => o.setName('user').setDescription('User to inspect (defaults to you)'));

  const levelCmd = new SlashCommandBuilder()
    .setName('level')
    .setDescription('Text & 5-minute voice leveling, leaderboard & settings')
    .addSubcommand(s => s
      .setName('menu')
      .setDescription('Open interactive Bleed-style Levels & Role Rewards menu (Admin+)')
    )
    .addSubcommand(s => s
      .setName('view')
      .setDescription('View your (or another member\'s) level, chat & voice progress')
      .addUserOption(o => o.setName('user').setDescription('Member to inspect (defaults to you)'))
    )
    .addSubcommand(s => s
      .setName('leaderboard')
      .setDescription('View top members by level, chat, or voice')
      .addStringOption(o => o.setName('mode').setDescription('Ranking mode').addChoices(
        { name: 'Combined Level (Chat + Voice)', value: 'all' },
        { name: 'Voice Time', value: 'voice' },
        { name: 'Chat Messages', value: 'text' },
      ))
    )
    .addSubcommand(s => s
      .setName('channel')
      .setDescription('Set or disable the level-up announcement channel (Admin+)')
      .addChannelOption(o => o.setName('channel').setDescription('Announcement channel').addChannelTypes(...TEXT_CH))
      .addBooleanOption(o => o.setName('disable').setDescription('Disable level-up announcements'))
    )
    .addSubcommand(s => s
      .setName('config')
      .setDescription('Configure text & 5-minute voice leveling (Admin+)')
      .addBooleanOption(o => o.setName('enabled').setDescription('Enable or pause leveling'))
      .addBooleanOption(o => o.setName('voice_enabled').setDescription('Enable or pause 5-min VC leveling'))
      .addIntegerOption(o => o.setName('cooldown').setDescription('Seconds between counted messages (0-300, default 5)').setMinValue(0).setMaxValue(300))
      .addIntegerOption(o => o.setName('msg_xp').setDescription('XP per eligible message (default 20)').setMinValue(1).setMaxValue(1000))
      .addIntegerOption(o => o.setName('vc_xp').setDescription('XP awarded per VC interval (default 50)').setMinValue(1).setMaxValue(2000))
      .addIntegerOption(o => o.setName('vc_interval_min').setDescription('Minutes in VC per reward tick (default 5)').setMinValue(1).setMaxValue(60))
      .addBooleanOption(o => o.setName('ignore_commands').setDescription('Exclude prefix commands from leveling'))
      .addBooleanOption(o => o.setName('vc_ignore_self_deaf').setDescription('Pause VC XP while self-deafened'))
      .addBooleanOption(o => o.setName('vc_require_non_alone').setDescription('Require 2+ humans in VC to earn VC XP'))
      .addRoleOption(o => o.setName('level5_role').setDescription('Role awarded upon reaching Level 5'))
      .addBooleanOption(o => o.setName('clear_level5_role').setDescription('Clear the Level 5 reward role'))
      .addBooleanOption(o => o.setName('sync').setDescription('Sync levels from scanned message totals now'))
    )
    .addSubcommand(s => s
      .setName('role')
      .setDescription('Manage level milestone role rewards (Admin+)')
      .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(
        { name: 'Set / Add', value: 'set' },
        { name: 'Remove', value: 'remove' },
        { name: 'List', value: 'list' },
        { name: 'Clear All', value: 'clear' },
      ))
      .addIntegerOption(o => o.setName('level').setDescription('Level milestone (1-100)').setMinValue(1).setMaxValue(100))
      .addRoleOption(o => o.setName('role').setDescription('Role to award at that level'))
    )
    .addSubcommand(s => s
      .setName('reset')
      .setDescription('Reset a member\'s level, text XP & voice XP back to 0 (Admin+)')
      .addUserOption(o => o.setName('user').setDescription('Member whose level to reset').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('ignore')
      .setDescription('Ignore or unignore a member\'s level progression (Admin+)')
      .addUserOption(o => o.setName('user').setDescription('Member to toggle (omit to view list)'))
      .addBooleanOption(o => o.setName('ignored').setDescription('Set True to ignore or False to unignore'))
      .addBooleanOption(o => o.setName('reset_level').setDescription('Also reset their level back to 0'))
    );

  const messageScan = new SlashCommandBuilder()
    .setName('message-scan')
    .setDescription('Scan readable server channels & threads to sync message counts & levels (Admin+)')
    .addBooleanOption(o => o.setName('stop').setDescription('Stop a currently running message scan'));

  const ignore = new SlashCommandBuilder()
    .setName('ignore')
    .setDescription('Ignore specific channels for leveling or message counting (Admin+)')
    .addSubcommand(s => s
      .setName('set')
      .setDescription('Ignore or enable a channel for a category')
      .addStringOption(o => o.setName('category').setDescription('Category').setRequired(true).addChoices(...IGNORE_CHOICES))
      .addChannelOption(o => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(...TEXT_CH, ChannelType.GuildVoice))
      .addStringOption(o => o.setName('mode').setDescription('Action').setRequired(true).addChoices(
        { name: 'Ignore', value: 'ignore' },
        { name: 'Enable', value: 'enable' },
      ))
    )
    .addSubcommand(s => s.setName('menu').setDescription('Open interactive Bleed-style Channel Ignores menu'))
    .addSubcommand(s => s.setName('list').setDescription('List all ignored channels'));

  const accessCmd = new SlashCommandBuilder()
    .setName('access')
    .setDescription('Grant or revoke role access to utility commands (Admin+)')
    .addSubcommand(s => s.setName('menu').setDescription('Open interactive Command Access menu'))
    .addSubcommand(s => s
      .setName('grant')
      .setDescription('Allow a role to use a command')
      .addStringOption(o => o.setName('command').setDescription('Command key (e.g. template, say, whois)').setRequired(true).setAutocomplete(true))
      .addRoleOption(o => o.setName('role').setDescription('Role to grant access to').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('revoke')
      .setDescription('Remove a role\'s access from a command')
      .addStringOption(o => o.setName('command').setDescription('Command key').setRequired(true).setAutocomplete(true))
      .addRoleOption(o => o.setName('role').setDescription('Role to remove').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('list')
      .setDescription('List all role-based command access grants')
      .addStringOption(o => o.setName('command').setDescription('Filter by command key').setAutocomplete(true))
    )
    .addSubcommand(s => s
      .setName('clear')
      .setDescription('Clear role overrides for one command or all commands')
      .addStringOption(o => o.setName('command').setDescription('Command key (omit to clear all)').setAutocomplete(true))
    );

  const filterCmd = new SlashCommandBuilder()
    .setName('filter')
    .setDescription('Bleed-style Auto-Filter, Scam Filters & Exemptions (Admin+)')
    .addSubcommand(s => s.setName('menu').setDescription('Open interactive Bleed-style Auto-mod & Filters menu'))
    .addSubcommand(s => s.setName('status').setDescription('View active filter modules, auto-action config & exemptions'))
    .addSubcommand(s => s
      .setName('add')
      .setDescription('Add blocked word(s) or wildcard patterns (comma-separated)')
      .addStringOption(o => o.setName('words').setDescription('Word(s) or *wildcard* separated by commas').setRequired(true).setMaxLength(1000))
    )
    .addSubcommand(s => s
      .setName('remove')
      .setDescription('Remove word(s) from the blocked list (comma-separated)')
      .addStringOption(o => o.setName('words').setDescription('Word(s) to remove').setRequired(true).setMaxLength(1000))
    )
    .addSubcommand(s => s.setName('list').setDescription('List blocked words, allowed domains & allowed invites'))
    .addSubcommand(s => s.setName('clear').setDescription('Clear all custom blocked words'))
    .addSubcommand(s => s
      .setName('toggle')
      .setDescription('Toggle Scam Filters, Words, Invites, Links, Spam, Caps, Mentions or Emojis')
      .addStringOption(o => o.setName('module').setDescription('Filter module to toggle').setRequired(true).addChoices(
        { name: 'Scam & Phishing Filters (Default ON)', value: 'scam' },
        { name: 'Blocked Words', value: 'words' },
        { name: 'Discord Invites', value: 'invites' },
        { name: 'External Links', value: 'links' },
        { name: 'Anti-Spam Flood', value: 'spam' },
        { name: 'Excessive Caps', value: 'caps' },
        { name: 'Mass Mentions', value: 'mentions' },
        { name: 'Emoji Spam', value: 'emojis' },
        { name: 'Master Filter Switch', value: 'master' },
        { name: 'Ignore Staff Automatically', value: 'ignore_staff' },
        { name: 'Send Auto-Deleting Chat Notice', value: 'notify_chat' },
      ))
      .addBooleanOption(o => o.setName('enabled').setDescription('Explicit On/Off (omit to flip)'))
    )
    .addSubcommand(s => s
      .setName('config')
      .setDescription('Configure auto-punishment action, repeat strikes & thresholds')
      .addStringOption(o => o.setName('action').setDescription('Immediate action on violation').addChoices(
        { name: 'Delete Only (Default)', value: 'delete' },
        { name: 'Delete + Warn Case', value: 'warn' },
        { name: 'Delete + Timeout Mute', value: 'mute' },
        { name: 'Delete + Jail', value: 'jail' },
        { name: 'Delete + Kick', value: 'kick' },
        { name: 'Delete + Ban', value: 'ban' },
      ))
      .addStringOption(o => o.setName('mute_duration').setDescription('Timeout duration when action/escalation is mute (e.g. 10m, 1h)'))
      .addIntegerOption(o => o.setName('strikes').setDescription('Violations within 15m before escalation (0 = off, default 3)').setMinValue(0).setMaxValue(20))
      .addStringOption(o => o.setName('strike_action').setDescription('Escalated punishment when strike threshold hits').addChoices(
        { name: 'Warn', value: 'warn' },
        { name: 'Timeout Mute (Default)', value: 'mute' },
        { name: 'Jail', value: 'jail' },
        { name: 'Kick', value: 'kick' },
        { name: 'Ban', value: 'ban' },
      ))
      .addIntegerOption(o => o.setName('spam_count').setDescription('Messages in spam window before flood trigger (3-30, default 5)').setMinValue(3).setMaxValue(30))
      .addIntegerOption(o => o.setName('spam_window_seconds').setDescription('Spam flood detection window in seconds (2-60, default 5)').setMinValue(2).setMaxValue(60))
      .addIntegerOption(o => o.setName('caps_percent').setDescription('Uppercase percentage threshold (40-100, default 70)').setMinValue(40).setMaxValue(100))
      .addIntegerOption(o => o.setName('mentions_limit').setDescription('Max user/role mentions per message (2-50, default 5)').setMinValue(2).setMaxValue(50))
      .addIntegerOption(o => o.setName('emojis_limit').setDescription('Max emojis per message (3-50, default 8)').setMinValue(3).setMaxValue(50))
    )
    .addSubcommand(s => s
      .setName('exempt')
      .setDescription('Ignore or unignore a Role, User, or Channel from filters')
      .addStringOption(o => o.setName('mode').setDescription('Action').setRequired(true).addChoices(
        { name: 'Add Exemption', value: 'add' },
        { name: 'Remove Exemption', value: 'remove' },
        { name: 'View Status & Exemptions', value: 'list' },
        { name: 'Clear All Exemptions', value: 'clear' },
      ))
      .addRoleOption(o => o.setName('role').setDescription('Role to exempt from filters'))
      .addUserOption(o => o.setName('user').setDescription('User to exempt from filters'))
      .addChannelOption(o => o.setName('channel').setDescription('Channel to exempt from filters').addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('allow')
      .setDescription('Whitelist a domain (when link filter is on) or invite code (when invite filter is on)')
      .addStringOption(o => o.setName('type').setDescription('Whitelist category').setRequired(true).addChoices(
        { name: 'Domain (e.g. youtube.com)', value: 'domain' },
        { name: 'Invite Code (e.g. zuko)', value: 'invite' },
      ))
      .addStringOption(o => o.setName('mode').setDescription('Action').setRequired(true).addChoices(
        { name: 'Add', value: 'add' },
        { name: 'Remove', value: 'remove' },
        { name: 'Clear All', value: 'clear' },
      ))
      .addStringOption(o => o.setName('value').setDescription('Domain name or invite code'))
    );

  const fakePermCmd = new SlashCommandBuilder()
    .setName('fakeperm')
    .setDescription('Manage Bleed-style bot-only Fake Permissions for roles/users (Owner only)')
    .addSubcommand(s => s.setName('menu').setDescription('Open interactive Bleed-style Fake Permissions menu'))
    .addSubcommand(s => s
      .setName('add')
      .setDescription('Grant one or more fake permissions to a role or user')
      .addStringOption(o => o.setName('permissions').setDescription('Permission key(s) e.g. ban_members, jail, bypass_filter').setRequired(true).setAutocomplete(true))
      .addRoleOption(o => o.setName('role').setDescription('Target role'))
      .addUserOption(o => o.setName('user').setDescription('Or target user'))
    )
    .addSubcommand(s => s
      .setName('remove')
      .setDescription('Revoke fake permission(s) from a role or user')
      .addStringOption(o => o.setName('permissions').setDescription('Permission key(s) to revoke').setRequired(true).setAutocomplete(true))
      .addRoleOption(o => o.setName('role').setDescription('Target role'))
      .addUserOption(o => o.setName('user').setDescription('Or target user'))
    )
    .addSubcommand(s => s
      .setName('list')
      .setDescription('View configured fake permissions')
      .addRoleOption(o => o.setName('role').setDescription('Optional role filter'))
      .addUserOption(o => o.setName('user').setDescription('Optional user filter'))
    )
    .addSubcommand(s => s
      .setName('clear')
      .setDescription('Remove all fake permissions from a role or user')
      .addRoleOption(o => o.setName('role').setDescription('Target role'))
      .addUserOption(o => o.setName('user').setDescription('Or target user'))
    )
    .addSubcommand(s => s
      .setName('perms')
      .setDescription('List all available fake permission keys and what they unlock')
    );

  const ticketCmd = new SlashCommandBuilder()
    .setName('ticket')
    .setDescription('Zuko Ticket System & Dedicated Web Customizer')
    .addSubcommand(s => s
      .setName('dashboard')
      .setDescription('Get your authenticated link to the Zuko Ticket Web Customizer (Admin+)')
      .addBooleanOption(o => o.setName('regenerate').setDescription('Invalidate old dashboard links & issue a fresh token'))
    )
    .addSubcommand(s => s
      .setName('set-url')
      .setDescription('Set your Bot-Hosting public domain URL for the dashboard & transcripts (Admin+)')
      .addStringOption(o => o.setName('url').setDescription('Public HTTPS URL (e.g. https://your-bot.apps.bot-hosting.cloud)'))
      .addBooleanOption(o => o.setName('clear').setDescription('Clear the saved public URL'))
    )
    .addSubcommand(s => s
      .setName('quicksetup')
      .setDescription('Create a default Tickets category & Support panel and post it here (Admin+)')
    )
    .addSubcommand(s => s
      .setName('open')
      .setDescription('Open a new ticket from a configured panel')
      .addStringOption(o => o.setName('panel').setDescription('Ticket panel').setAutocomplete(true))
    )
    .addSubcommand(s => s.setName('claim').setDescription('Claim the current ticket (Support Staff)'))
    .addSubcommand(s => s.setName('unclaim').setDescription('Unclaim the current ticket (Support Staff)'))
    .addSubcommand(s => s
      .setName('close')
      .setDescription('Close this ticket & generate transcript')
      .addStringOption(o => o.setName('reason').setDescription('Reason for closing'))
    )
    .addSubcommand(s => s
      .setName('requestclose')
      .setDescription('Ask the ticket creator to confirm closing')
      .addStringOption(o => o.setName('reason').setDescription('Reason for close request'))
      .addIntegerOption(o => o.setName('auto_hours').setDescription('Auto-close after N hours if unanswered').setMinValue(1).setMaxValue(168))
    )
    .addSubcommand(s => s.setName('reopen').setDescription('Reopen a closed ticket (Support Staff)'))
    .addSubcommand(s => s.setName('delete').setDescription('Delete this ticket channel/thread (Support Staff)'))
    .addSubcommand(s => s
      .setName('add')
      .setDescription('Add a user or role to this ticket')
      .addUserOption(o => o.setName('user').setDescription('User to add'))
      .addRoleOption(o => o.setName('role').setDescription('Role to add'))
    )
    .addSubcommand(s => s
      .setName('remove')
      .setDescription('Remove a user or role from this ticket')
      .addUserOption(o => o.setName('user').setDescription('User to remove'))
      .addRoleOption(o => o.setName('role').setDescription('Role to remove'))
    )
    .addSubcommand(s => s
      .setName('rename')
      .setDescription('Rename the current ticket channel/thread')
      .addStringOption(o => o.setName('name').setDescription('New ticket name').setRequired(true).setMaxLength(90))
    )
    .addSubcommand(s => s
      .setName('move')
      .setDescription('Move this ticket channel to another category')
      .addChannelOption(o => o.setName('category').setDescription('Target category').addChannelTypes(ChannelType.GuildCategory).setRequired(true))
    )
    .addSubcommand(s => s
      .setName('priority')
      .setDescription('Set priority tag on this ticket')
      .addStringOption(o => o.setName('level').setDescription('Priority level').setRequired(true).addChoices(
        { name: 'Low', value: 'low' },
        { name: 'Normal', value: 'normal' },
        { name: 'High', value: 'high' },
        { name: 'Urgent', value: 'urgent' },
      ))
    )
    .addSubcommand(s => s.setName('transcript').setDescription('Generate & download a transcript of this ticket'))
    .addSubcommandGroup(g => g
      .setName('panel')
      .setDescription('Manage & post ticket panels')
      .addSubcommand(s => s
        .setName('send')
        .setDescription('Post or update a configured ticket panel in a channel')
        .addStringOption(o => o.setName('panel').setDescription('Panel to post').setRequired(true).setAutocomplete(true))
        .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('require-role')
        .setDescription('Require a role to open tickets on a panel')
        .addStringOption(o => o.setName('panel').setDescription('Ticket panel').setRequired(true).setAutocomplete(true))
        .addStringOption(o => o.setName('action').setDescription('Add, remove, or clear required roles').setRequired(true).addChoices(
          { name: 'Add Required Role', value: 'add' },
          { name: 'Remove Required Role', value: 'remove' },
          { name: 'Clear All (Allow Everyone)', value: 'clear' },
        ))
        .addRoleOption(o => o.setName('role').setDescription('Role required to open tickets'))
      )
      .addSubcommand(s => s.setName('list').setDescription('List all configured ticket panels'))
    );

  const newTicketCmd = new SlashCommandBuilder()
    .setName('new')
    .setDescription('Open a new support ticket')
    .addStringOption(o => o.setName('panel').setDescription('Choose a ticket category').setAutocomplete(true));

  const dashboardCmd = new SlashCommandBuilder()
    .setName('dashboard')
    .setDescription('Open the All-in-One Zuko Web Dashboard to customize every bot feature (Admin+)')
    .addStringOption(o => o.setName('section').setDescription('Jump directly to a dashboard section').addChoices(
      { name: 'Overview', value: 'overview' },
      { name: 'Tickets & Transcripts', value: 'tickets' },
      { name: 'Moderation, Roles & FakePerms', value: 'moderation' },
      { name: 'Security, Anti-Nuke, Anti-Raid & Filters', value: 'security' },
      { name: 'Audit Logs', value: 'logs' },
      { name: 'Welcome, Join Roles & Templates', value: 'welcome' },
      { name: 'Leveling & Ignores', value: 'leveling' },
      { name: 'Bot Appearance & Theme', value: 'appearance' },
    ))
    .addBooleanOption(o => o.setName('regenerate').setDescription('Invalidate old dashboard links & issue a fresh token'));

  const discordFontChoices = Object.entries(DISCORD_FONTS).map(([value, m]) => ({
    name: `${m.label} — ${m.desc}`.slice(0, 100),
    value,
  }));
  const discordEffectChoices = Object.entries(DISCORD_EFFECTS).map(([value, m]) => ({
    name: `${m.label} — ${m.desc}`.slice(0, 100),
    value,
  }));
  const unicodeFontChoices = Object.entries(STYLE_META).map(([value, m]) => ({
    name: `${m.label} (${m.sample})`,
    value,
  }));

  const customizeCmd = new SlashCommandBuilder()
    .setName('customize')
    .setDescription('Customize Zuko per-server avatar, banner, bio & Nitro display name styles (Bleed-style)')
    .addSubcommand(s => s.setName('menu').setDescription('Open interactive Bleed-style Bot Customization menu'))
    .addSubcommand(s => s
      .setName('avatar')
      .setDescription('Set Zuko server avatar (PNG, JPG, WEBP, or animated GIF)')
      .addAttachmentOption(o => o.setName('image').setDescription('Upload an avatar image or GIF'))
      .addStringOption(o => o.setName('url').setDescription('Direct image/GIF URL'))
      .addBooleanOption(o => o.setName('reset').setDescription('Reset server avatar back to default'))
    )
    .addSubcommand(s => s
      .setName('banner')
      .setDescription('Set Zuko server banner (PNG, JPG, WEBP, or animated GIF)')
      .addAttachmentOption(o => o.setName('image').setDescription('Upload a banner image or GIF'))
      .addStringOption(o => o.setName('url').setDescription('Direct image/GIF URL'))
      .addBooleanOption(o => o.setName('reset').setDescription('Reset server banner back to default'))
    )
    .addSubcommand(s => s
      .setName('bio')
      .setDescription('Set Zuko server About Me bio (up to 190 chars)')
      .addStringOption(o => o.setName('text').setDescription('Server bio text').setMaxLength(190))
      .addBooleanOption(o => o.setName('reset').setDescription('Reset server bio'))
    )
    .addSubcommand(s => s
      .setName('name')
      .setDescription('Set Zuko server nickname (or reset)')
      .addStringOption(o => o.setName('text').setDescription('Display name / nickname (max 32 chars)').setMaxLength(32))
      .addStringOption(o => o.setName('unicode_font').setDescription('Optional Unicode font transform').addChoices(...unicodeFontChoices))
      .addBooleanOption(o => o.setName('reset').setDescription('Reset server nickname'))
    )
    .addSubcommand(s => s
      .setName('namestyle')
      .setDescription('Open Bleed-style Discord Display Name Style studio (12 fonts, 7 effects, colors)')
      .addStringOption(o => o.setName('font').setDescription('Discord Font (gg sans, Tempo, Sakura, Headbang, etc.)').addChoices(...discordFontChoices))
      .addStringOption(o => o.setName('effect').setDescription('Discord Effect (Solid, Gradient, Neon, Toon, Pop, Gummy, Prism)').addChoices(...discordEffectChoices))
      .addStringOption(o => o.setName('colors').setDescription('Comma-separated hex colors (1 for Solid/Neon/etc, 2 for Gradient, up to 5 for Prism)'))
      .addBooleanOption(o => o.setName('reset').setDescription('Remove Nitro display name style'))
    )
    .addSubcommand(s => s.setName('view').setDescription('Preview Zuko current per-server avatar, banner, bio & Nitro style'))
    .addSubcommand(s => s.setName('reset').setDescription('Reset all per-server Zuko profile customizations (avatar, banner, bio, name, style)'))
    .addSubcommandGroup(g => g
      .setName('global')
      .setDescription('Bot Owner ONLY: update Zuko global profile across all servers')
      .addSubcommand(s => s
        .setName('avatar')
        .setDescription('Set global bot avatar (Bot Owner only)')
        .addAttachmentOption(o => o.setName('image').setDescription('Upload avatar image/GIF'))
        .addStringOption(o => o.setName('url').setDescription('Direct image/GIF URL'))
        .addBooleanOption(o => o.setName('reset').setDescription('Clear global avatar'))
      )
      .addSubcommand(s => s
        .setName('banner')
        .setDescription('Set global bot banner (Bot Owner only)')
        .addAttachmentOption(o => o.setName('image').setDescription('Upload banner image/GIF'))
        .addStringOption(o => o.setName('url').setDescription('Direct image/GIF URL'))
        .addBooleanOption(o => o.setName('reset').setDescription('Clear global banner'))
      )
      .addSubcommand(s => s
        .setName('username')
        .setDescription('Set global bot username (Bot Owner only)')
        .addStringOption(o => o.setName('name').setDescription('New global username (2–32 chars)').setRequired(true).setMinLength(2).setMaxLength(32))
      )
      .addSubcommand(s => s
        .setName('namestyle')
        .setDescription('Set global Discord Nitro display name style (Bot Owner only)')
        .addStringOption(o => o.setName('font').setDescription('Discord Font').addChoices(...discordFontChoices))
        .addStringOption(o => o.setName('effect').setDescription('Discord Effect').addChoices(...discordEffectChoices))
        .addStringOption(o => o.setName('colors').setDescription('Comma-separated hex colors'))
        .addBooleanOption(o => o.setName('reset').setDescription('Clear global display name style'))
      )
    );

  const logsCmd = new SlashCommandBuilder()
    .setName('logs')
    .setDescription('Open interactive Bleed-style Server Logs menu')
    .addSubcommand(s => s.setName('menu').setDescription('Open interactive Server Logs configuration menu'));

  const roleCmd = new SlashCommandBuilder()
    .setName('role')
    .setDescription('Customize a role icon, unicode/custom emoji & color (Bleed-style)')
    .addRoleOption(o => o.setName('role').setDescription('Role to customize (optional)'));

  const list = [
    help, dashboardCmd, customizeCmd, setup, logsCmd, roleCmd, ticketCmd, newTicketCmd, filterCmd, fakePermCmd, say, template, whois,
    ...(levelEnabled ? [levelCmd] : []),
    messageScan, ignore, accessCmd,
    ...buildModSlashCommands(),
  ];
  return list.map(c => c.toJSON());
}

async function syncGuildSlashCommands(guild, client = null) {
  const c = client || guild?.client;
  const token = process.env.BOT_TOKEN;
  if (!token || !c?.user?.id || !guild?.id) return false;
  const rest = new REST({ version: '10' }).setToken(token);
  const body = buildSlashCommands(DB.getConfig(guild.id));
  try {
    await rest.put(Routes.applicationGuildCommands(c.user.id, guild.id), { body });
    logInfo('SLASH', `Synced ${body.length} commands in ${guild.name} (${guild.id})`);
    return true;
  } catch (err) {
    logError('SLASH', `Failed syncing commands in ${guild.name || guild.id}`, err);
    return false;
  }
}

async function registerSlashCommands(client) {
  for (const guild of client.guilds.cache.values()) {
    await syncGuildSlashCommands(guild, client);
  }
}

async function handleSetupSlash(interaction) {
  const group = interaction.options.getSubcommandGroup(false);
  const sub   = interaction.options.getSubcommand(true);
  const gid   = interaction.guild.id;
  const cfg   = DB.getConfig(gid);
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');

  if (!group && sub === 'menu') {
    if (!isOwnerOrAdmin(interaction.member, cfg)) {
      return replyV2(interaction, v2Notice(`${cross}   only admins or the owner can open the Server Settings menu.`), { ephemeral: true });
    }
    return interaction.reply({
      ...buildServerSettingsMenu(interaction.guild, interaction.user.id, cfg),
      allowedMentions: { parse: [] },
    }).catch(() => {});
  }

  if (!group && sub === 'view') {
    if (!isAuthorized(interaction.member, cfg)) {
      return replyV2(interaction, v2Notice(`${cross}   only staff, admins, or the owner can view config.`), { ephemeral: true });
    }
    const section = interaction.options.getString('section') || 'moderation';
    return sendConfigView(interaction, interaction.user.id, gid, section);
  }

  if (!group && sub === 'action') {
    if (!isModAdmin(interaction.member, cfg)) {
      return replyV2(interaction, v2Notice(`${cross}   only mod admins, administrators, or the owner can configure staff moderation actions.`), { ephemeral: true });
    }
    return handleSetupModAndLogsSlash(interaction, group, sub);
  }

  if (!isOwnerOrAdmin(interaction.member)) {
    return replyV2(interaction, v2Notice(`${cross}   only admins or the bot owner can change config.`), { ephemeral: true });
  }

  if (group === 'antinuke') {
    if (!isOwner(interaction.user.id) && interaction.user.id !== interaction.guild.ownerId) {
      return replyV2(interaction, v2Notice(`${cross}   only the **server owner** or **bot owner** can manage Anti-Nuke security.`), { ephemeral: true });
    }

    if (sub === 'status' || sub === 'menu') {
      return interaction.reply({
        ...buildAntinukeMenu(interaction.guild, interaction.user.id, cfg),
        allowedMentions: { parse: [] },
      }).catch(() => {});
    }

    if (sub === 'config') {
      const enabled = interaction.options.getBoolean('enabled');
      const threshold = interaction.options.getInteger('threshold');
      const windowSec = interaction.options.getInteger('window_sec');
      const punishment = interaction.options.getString('punishment');
      const logCh = interaction.options.getChannel('log_channel');
      const revert = interaction.options.getBoolean('revert');
      const dmOwner = interaction.options.getBoolean('dm_owner');

      if (enabled === null && threshold === null && windowSec === null && !punishment && !logCh && revert === null && dmOwner === null) {
        return interaction.reply({
          ...buildAntinukeMenu(interaction.guild, interaction.user.id, cfg),
          allowedMentions: { parse: [] },
        }).catch(() => {});
      }

      if (enabled !== null) DB.setConfigField(gid, 'antinuke_enabled', enabled);
      if (threshold !== null) DB.setConfigField(gid, 'antinuke_threshold', threshold);
      if (windowSec !== null) DB.setConfigField(gid, 'antinuke_window_ms', windowSec * 1000);
      if (punishment) DB.setConfigField(gid, 'antinuke_punishment', punishment);
      if (logCh) DB.setConfigField(gid, 'antinuke_log_channel_id', logCh.id);
      if (revert !== null) DB.setConfigField(gid, 'antinuke_revert', revert);
      if (dmOwner !== null) DB.setConfigField(gid, 'antinuke_dm_owner', dmOwner);

      const s = getAntiNukeSettings(DB.getConfig(gid));
      return replyV2(interaction, v2Notice(
        `${check}   anti-nuke updated  ·  **${s.enabled ? 'active' : 'disabled'}** | \`${s.threshold}\` actions / \`${Math.round(s.windowMs / 1000)}s\` | punishment **${s.punishment}** | revert **${s.revert ? 'on' : 'off'}**`
      ), { ephemeral: true });
    }

    if (sub === 'whitelist') {
      const action = interaction.options.getString('action', true);
      const user = interaction.options.getUser('user');
      const role = interaction.options.getRole('role');
      const curUsers = Array.isArray(cfg?.antinuke_whitelist_ids) ? [...cfg.antinuke_whitelist_ids] : [];
      const curRoles = Array.isArray(cfg?.antinuke_whitelist_roles) ? [...cfg.antinuke_whitelist_roles] : [];

      if (action === 'list') {
        return replyV2(interaction, v2Notice(
          `${getEmoji(cfg, 'modShield')}   **users/bots**  ·  ${curUsers.length ? curUsers.map(id => `<@${id}>`).join(' ') : '*none*'}\n` +
          `**roles**  ·  ${curRoles.length ? curRoles.map(id => `<@&${id}>`).join(' ') : '*none*'}`
        ), { ephemeral: true, allowedMentions: { parse: [] } });
      }
      if (action === 'clear') {
        DB.setConfigField(gid, 'antinuke_whitelist_ids', []);
        DB.setConfigField(gid, 'antinuke_whitelist_roles', []);
        return replyV2(interaction, v2Notice(`${check}   cleared all Anti-Nuke whitelist entries.`), { ephemeral: true });
      }
      if (!user && !role) {
        return replyV2(interaction, v2Notice(`${cross}   pick a \`user\` (or bot) or \`role\`.`), { ephemeral: true });
      }
      const notes = [];
      if (user) {
        const nextU = action === 'add' ? [...new Set([...curUsers, user.id])] : curUsers.filter(id => id !== user.id);
        DB.setConfigField(gid, 'antinuke_whitelist_ids', nextU);
        notes.push(`${action === 'add' ? 'whitelisted' : 'removed'} <@${user.id}>`);
      }
      if (role && role.id !== gid) {
        const nextR = action === 'add' ? [...new Set([...curRoles, role.id])] : curRoles.filter(id => id !== role.id);
        DB.setConfigField(gid, 'antinuke_whitelist_roles', nextR);
        notes.push(`${action === 'add' ? 'whitelisted' : 'removed'} <@&${role.id}>`);
      }
      return replyV2(interaction, v2Notice(`${check}   ${notes.join(' · ')}.`), { ephemeral: true, allowedMentions: { parse: [] } });
    }
  }

  if (group === 'antiraid') {
    return handleAntiRaidSlash(interaction);
  }

  if (group === 'mod' || group === 'logs' || group === 'admin') {
    return handleSetupModAndLogsSlash(interaction, group, sub);
  }

  if (group === 'welcome') {
    if (sub === 'menu') {
      return interaction.reply({
        ...buildWelcomeMenu(interaction.guild, interaction.user.id, cfg),
        allowedMentions: { parse: [] },
      }).catch(() => {});
    }

    if (sub === 'toggle') {
      const curEnabled = cfg?.welcome_enabled !== false;
      const opt = interaction.options.getBoolean('enabled');
      const nextEnabled = opt !== null ? opt : !curEnabled;
      DB.setConfigField(gid, 'welcome_enabled', nextEnabled);
      return replyV2(interaction, v2Notice(
        nextEnabled
          ? `${check}   **welcome system enabled** — member welcomes and \`/help\` welcome entries are active.`
          : `${check}   **welcome system disabled** — stopped welcomes and hid \`/conf welcome\` from \`/help\`.`
      ));
    }

    if (sub === 'channel') {
      const clear = interaction.options.getBoolean('clear');
      const ch = interaction.options.getChannel('channel');
      if (clear) {
        DB.setConfigField(gid, 'welcome_channel_id', null);
        return replyV2(interaction, v2Notice(`${check}   disabled welcome messages.`));
      }
      if (!ch) {
        return replyV2(interaction, v2Notice(`${cross}   pick a \`channel\` or pass \`clear: True\`.`), { ephemeral: true });
      }
      DB.setConfigField(gid, 'welcome_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`${check}   welcome channel set to <#${ch.id}>.`));
    }

    if (sub === 'set-json') {
      const file = interaction.options.getAttachment('file');
      const inlineCode = interaction.options.getString('code');
      const imageAtt = interaction.options.getAttachment('image');
      if (!file && !inlineCode && !imageAtt) {
        return showWelcomeJsonModal(interaction);
      }

      if (file || imageAtt) {
        await interaction.deferReply({ ephemeral: true });
      }

      let savedAttachments = Array.isArray(cfg?.welcome_attachments) ? [...cfg.welcome_attachments] : [];
      if (imageAtt) {
        try {
          const buf = await downloadAttachmentBuffer(imageAtt.url, 2 * 1024 * 1024);
          const fname = String(imageAtt.name || 'image.png').trim();
          savedAttachments = [
            ...savedAttachments.filter(a => String(a.name || '').toLowerCase() !== fname.toLowerCase()),
            { name: fname, base64: buf.toString('base64') },
          ].slice(-5);
          DB.setConfigField(gid, 'welcome_attachments', savedAttachments);
        } catch (err) {
          return replyV2(interaction, v2Notice(`${cross}   image upload failed: ${err.message}`), { ephemeral: true });
        }
      }

      if (!file && !inlineCode) {
        const currentSpec = cfg?.welcome_custom_json;
        const missing = currentSpec ? getMissingWelcomeAttachments(currentSpec, savedAttachments) : [];
        const extra = missing.length
          ? `\n${getEmoji(cfg, 'modWarn')}   still missing: ${missing.map(m => `\`attachment://${m}\``).join(', ')}`
          : '\n-# run `/conf welcome test` to preview';
        return replyV2(interaction, v2Notice(
          `${check}   attached \`${imageAtt.name}\` for welcome messages.${extra}`
        ), { ephemeral: true });
      }

      let rawText = inlineCode || '';
      if (file) {
        try {
          rawText = await downloadAttachmentText(file.url);
        } catch (err) {
          return replyV2(interaction, v2Notice(`${cross}   ${err.message}`), { ephemeral: true });
        }
      }

      const parsed = parseTemplateInput(rawText, gid, { allowPlainFallback: true });
      if (!parsed.ok) {
        return replyV2(interaction, v2Notice(`${cross}   ${parsed.error}`), { ephemeral: true });
      }
      DB.setConfigField(gid, 'welcome_custom_json', parsed.spec);
      const missing = getMissingWelcomeAttachments(parsed.spec, savedAttachments);
      const missingNote = missing.length
        ? `\n\n${getEmoji(cfg, 'modWarn')}   **missing attachment file${missing.length > 1 ? 's' : ''}:** ${missing.map(m => `\`attachment://${m}\``).join(', ')}\n-# discohook \`blob:\` links cannot be fetched — attach the file with \`/conf welcome set-json image:<file>\` or use an \`https://\` image link`
        : `\n-# preview anytime with \`/conf welcome test\``;
      return replyV2(interaction, v2Notice(
        `${check}   saved custom **${parsed.spec.mode}** welcome JSON.${missingNote}`
      ), { ephemeral: true });
    }

    if (sub === 'reset-json') {
      DB.setConfigField(gid, 'welcome_custom_json', null);
      DB.setConfigField(gid, 'welcome_attachments', null);
      return replyV2(interaction, v2Notice(`${check}   reset welcome layout to default Zuko plain V2 card.`));
    }

    if (sub === 'pingrole') {
      const clear = interaction.options.getBoolean('clear');
      const role = interaction.options.getRole('role');
      if (clear) {
        DB.setConfigField(gid, 'welcome_ping_role_id', null);
        return replyV2(interaction, v2Notice(`${check}   cleared welcome quick ping role.`));
      }
      if (!role || role.id === gid || role.managed) {
        return replyV2(interaction, v2Notice(`${cross}   pick a regular assignable role (or pass \`clear: True\`).`), { ephemeral: true });
      }
      DB.setConfigField(gid, 'welcome_ping_role_id', role.id);
      return replyV2(interaction, v2Notice(`${check}   welcome quick ping role set to <@&${role.id}>.`), { allowedMentions: { parse: [] } });
    }

    if (sub === 'onboarding') {
      const wait = interaction.options.getBoolean('wait', true);
      DB.setConfigField(gid, 'welcome_wait_onboarding', wait);
      return replyV2(interaction, v2Notice(
        wait
          ? `${check}   welcome will wait for Discord onboarding completion (30s fallback).`
          : `${check}   welcome will post immediately on join.`
      ));
    }

    if (sub === 'delete-on-leave') {
      const mode = interaction.options.getString('mode', true);
      DB.setConfigField(gid, 'welcome_delete_mode', mode);
      return replyV2(interaction, v2Notice(`${check}   welcome delete-on-leave set to **${mode}**.`));
    }

    if (sub === 'test') {
      await interaction.deferReply({ ephemeral: true });
      const missing = cfg?.welcome_custom_json
        ? getMissingWelcomeAttachments(cfg.welcome_custom_json, cfg.welcome_attachments)
        : [];
      if (missing.length) {
        return replyV2(interaction, v2Notice(
          `${cross}   JSON references missing local file${missing.length > 1 ? 's' : ''}: ${missing.map(m => `\`attachment://${m}\``).join(', ')}\n` +
          `-# discohook \`blob:\` links only live in your browser — upload it with \`/conf welcome set-json image:<file>\` or swap \`attachment://...\` for a direct \`https://\` link`
        ), { ephemeral: true });
      }
      const payload = buildWelcomePayload(interaction.guild, interaction.member, { isTest: true });
      let sendErr = null;
      const sent = await interaction.channel.send(payload).catch(err => {
        sendErr = err;
        console.error('[Welcome Test] error:', err?.rawError || err?.message);
        return null;
      });
      if (!sent) {
        const detail = sendErr?.rawError?.message || sendErr?.message || 'unknown Discord API error';
        return replyV2(interaction, v2Notice(`${cross}   failed to send preview: \`${String(detail).slice(0, 300)}\``), { ephemeral: true });
      }
      return replyV2(interaction, v2Notice(`${check}   posted welcome preview in <#${interaction.channel.id}>.`), { ephemeral: true });
    }
  }

  if (group === 'joinrole') {
    const currentRoles = Array.isArray(cfg?.join_role_ids) ? [...cfg.join_role_ids] : [];

    if (sub === 'list') {
      const roleLines = currentRoles.length
        ? currentRoles.map(id => `· <@&${id}>`).join('\n')
        : '*none configured — add one with `/conf joinrole add`.*';
      return replyV2(interaction, v2Panel({
        title: `${getEmoji(cfg, 'modShield')}   **auto join roles**`,
        body:
          `${roleLines}\n\n` +
          `**bots**  ·  \`${cfg?.join_roles_include_bots ? 'included' : 'skipped'}\`   |   ` +
          `**screening wait**  ·  \`${cfg?.join_roles_wait_screening !== false ? 'on' : 'off'}\``,
        accentColor: getEmbedColor(cfg),
      }), { ephemeral: true, allowedMentions: { parse: [] } });
    }

    if (sub === 'menu' || sub === 'list') {
      return interaction.reply({
        ...buildPaginatedListMenu(interaction.guild, interaction.user.id, cfg, 'joinroles', 0),
        allowedMentions: { parse: [] },
      }).catch(() => {});
    }

    if (sub === 'clear') {
      DB.setConfigField(gid, 'join_role_ids', []);
      return replyV2(interaction, v2Notice(`${check}   cleared all auto join roles.`));
    }

    if (sub === 'bots') {
      const include = interaction.options.getBoolean('include', true);
      DB.setConfigField(gid, 'join_roles_include_bots', include);
      return replyV2(interaction, v2Notice(
        include
          ? `${check}   auto join roles will now apply to **both humans and bots**.`
          : `${check}   auto join roles will now apply to **humans only**.`
      ));
    }

    if (sub === 'screening') {
      const wait = interaction.options.getBoolean('wait', true);
      DB.setConfigField(gid, 'join_roles_wait_screening', wait);
      return replyV2(interaction, v2Notice(
        wait
          ? `${check}   join roles will wait until members complete Discord Membership Screening.`
          : `${check}   join roles will apply immediately on join without waiting for screening.`
      ));
    }

    const role = interaction.options.getRole('role', true);
    if (sub === 'add') {
      if (role.id === gid || role.managed) {
        return replyV2(interaction, v2Notice(`${cross}   pick a regular assignable role (not \`@everyone\` or an integration/bot role).`), { ephemeral: true });
      }
      const botHighest = interaction.guild.members.me?.roles?.highest?.position ?? 0;
      if (botHighest && role.position >= botHighest) {
        return replyV2(interaction, v2Notice(
          `${cross}   move ${BOT_NAME}'s highest role **above** <@&${role.id}> in Server Settings → Roles first.`
        ), { ephemeral: true, allowedMentions: { parse: [] } });
      }
      if (currentRoles.includes(role.id)) {
        return replyV2(interaction, v2Notice(`${getEmoji(cfg, 'modInfo')}   <@&${role.id}> is already an auto join role.`), { ephemeral: true, allowedMentions: { parse: [] } });
      }
      if (currentRoles.length >= 10) {
        return replyV2(interaction, v2Notice(`${cross}   maximum of 10 auto join roles allowed.`), { ephemeral: true });
      }
      currentRoles.push(role.id);
      DB.setConfigField(gid, 'join_role_ids', currentRoles);
      return replyV2(interaction, v2Notice(
        `${check}   added <@&${role.id}> to auto join roles.\n-# new members will now receive ${currentRoles.map(id => `<@&${id}>`).join(' ')}`
      ), { allowedMentions: { parse: [] } });
    }

    if (sub === 'remove') {
      const nextRoles = currentRoles.filter(id => id !== role.id);
      if (nextRoles.length === currentRoles.length) {
        return replyV2(interaction, v2Notice(`${cross}   <@&${role.id}> is not in the auto join role list.`), { ephemeral: true, allowedMentions: { parse: [] } });
      }
      DB.setConfigField(gid, 'join_role_ids', nextRoles);
      return replyV2(interaction, v2Notice(
        `${check}   removed <@&${role.id}> from auto join roles.${nextRoles.length ? `\n-# remaining  ·  ${nextRoles.map(id => `<@&${id}>`).join(' ')}` : ''}`
      ), { allowedMentions: { parse: [] } });
    }
  }

  if (!group && sub === 'staff-role') {
    const clear = interaction.options.getBoolean('clear');
    const role = interaction.options.getRole('role');
    if (!clear && !role) {
      return interaction.reply({
        ...buildPaginatedListMenu(interaction.guild, interaction.user.id, cfg, 'staff', 0),
        allowedMentions: { parse: [] },
      }).catch(() => {});
    }
    if (clear) {
      DB.setConfigField(gid, 'staff_role_id', undefined);
      return replyV2(interaction, v2Notice(`${check}   cleared the **staff role**.`), { ephemeral: true });
    }
    if (!role) return replyV2(interaction, v2Notice(`${cross}   pick a \`role\` or set \`clear: True\`.`), { ephemeral: true });
    if (role.id === gid || role.managed) {
      return replyV2(interaction, v2Notice(`${cross}   choose a regular assignable role.`), { ephemeral: true });
    }
    DB.setConfigField(gid, 'staff_role_id', role.id);
    return replyV2(interaction, v2Notice(
      `${check}   **staff role** set to <@&${role.id}>.\n-# customize which mod commands staff can run via \`/conf action\``
    ), { allowedMentions: { parse: [] } });
  }

  if (!group && sub === 'color') {
    const raw = interaction.options.getString('hex', true).trim();
    if (raw.toLowerCase() === 'reset') {
      DB.setConfigField(gid, 'embed_color', undefined);
      return replyV2(interaction, v2Notice(`${check}   reset general embed color to \`${formatHexColor(DEFAULT_EMBED_COLOR)}\`.`));
    }
    const parsed = parseHexColor(raw);
    if (parsed === null) {
      return replyV2(interaction, v2Notice(`${cross}   invalid hex color — example: \`#18191C\` or \`reset\`.`), { ephemeral: true });
    }
    DB.setConfigField(gid, 'embed_color', parsed);
    return replyV2(interaction, v2Notice(`${check}   updated general embed color across ${BOT_NAME} to \`${formatHexColor(parsed)}\`.`));
  }

  if (!group && sub === 'prefix') {
    const raw = interaction.options.getString('value', true).trim();
    if (['reset', 'default'].includes(raw.toLowerCase())) {
      DB.setConfigField(gid, 'prefix', undefined);
      return replyV2(interaction, v2Notice(`${check}   reset server command prefix to default \`${PREFIX}\`.`));
    }
    const parsed = normalizePrefix(raw);
    if (!parsed.ok) {
      return replyV2(interaction, v2Notice(`${cross}   ${parsed.error}`), { ephemeral: true });
    }
    DB.setConfigField(gid, 'prefix', parsed.prefix);
    return replyV2(interaction, v2Notice(`${check}   server command prefix set to \`${parsed.prefix}\` *(try \`${parsed.prefix}help\`)*.`));
  }

  if (!group && sub === 'leveling') {
    const curEnabled = cfg?.level_enabled !== false;
    const opt = interaction.options.getBoolean('enabled');
    const nextEnabled = opt !== null ? opt : !curEnabled;
    await interaction.deferReply({ ephemeral: true });
    DB.setConfigField(gid, 'level_enabled', nextEnabled);
    await syncGuildSlashCommands(interaction.guild, interaction.client);
    return replyV2(interaction, v2Notice(
      nextEnabled
        ? `${check}   **leveling enabled** — \`/level\`, help entries & profile level lines are now visible.`
        : `${check}   **leveling disabled** — removed \`/level\` slash command and hid level from \`/help\` & embeds.`
    ), { ephemeral: true });
  }

  if (!group && sub === 'status') {
    if (!isOwner(interaction.user.id)) {
      return replyV2(interaction, v2Notice(`${cross}   only the **bot owner** can view or change ${BOT_NAME}'s global Discord status.`), { ephemeral: true });
    }
    const nextStatus = interaction.options.getString('status');
    const nextType   = interaction.options.getString('type');
    const nextText   = interaction.options.getString('text');
    const clearAct   = interaction.options.getBoolean('clear');
    const cur        = DB.getBotPresence();

    if (!nextStatus && !nextType && nextText === null && !clearAct) {
      const actLabel = cur.activity_type !== 'none' && cur.activity_text
        ? `${cur.activity_type} "${cur.activity_text}"`
        : 'none';
      return replyV2(interaction, v2Notice(
        `${getEmoji(cfg, 'modInfo')}   **current bot status:** \`${cur.status}\`   |   **activity:** \`${actLabel}\`\n` +
        `-# pass \`status\`, \`type\`, \`text\`, or \`clear: True\` to update`
      ), { ephemeral: true });
    }

    const patch = {};
    if (nextStatus) patch.status = nextStatus;
    if (clearAct || nextType === 'none') {
      patch.activity_type = 'none';
      patch.activity_text = '';
    } else {
      if (nextType) patch.activity_type = nextType;
      if (nextText !== null) {
        patch.activity_text = nextText.trim();
        if (!nextType && cur.activity_type === 'none') patch.activity_type = 'watching';
      }
    }

    const saved   = DB.setBotPresence(patch);
    const applied = applyBotPresence(interaction.client, saved);
    const actDesc = applied?.activity_type && applied.activity_type !== 'none' && applied.activity_text
      ? `**${applied.activity_type}** \`${applied.activity_text}\``
      : '*cleared*';
    return replyV2(interaction, v2Notice(
      `${check}   updated ${BOT_NAME} presence  ·  **status** \`${saved.status}\`  |  **activity** ${actDesc}`
    ));
  }

  if (group === 'emojis') {
    if (sub === 'sync') {
      if (!isOwner(interaction.user.id)) {
        return replyV2(interaction, v2Notice(`${cross}   only the **bot owner** can sync global Developer Portal emojis.`), { ephemeral: true });
      }
      await interaction.deferReply({ ephemeral: true });
      const res = await syncApplicationEmojis(interaction.client);
      return replyV2(interaction, v2Notice(
        `${getEmoji(DB.getConfig(gid), 'check')}   synced **${res.bound}/${res.total}** portal emojis from Discord Developer Portal.`
      ), { ephemeral: true });
    }

    const emojis = { ...(cfg?.emojis || {}) };
    if (sub === 'list') {
      const lines = Object.keys(EMOJIS).map(k =>
        `\`${k}\`  ·  ${emojis[k] || EMOJIS[k]}${emojis[k] ? ' *(override)*' : ''}`
      ).join('\n');
      return replyV2(interaction, v2Panel({
        title: `${getEmoji(cfg, 'sparkle')}   **emoji slots**`,
        body: lines,
        footer: 'use /conf emojis sync after uploading to Developer Portal, or /conf emojis set',
        accentColor: getEmbedColor(cfg),
      }), { ephemeral: true });
    }

    const slot = interaction.options.getString('slot', true).trim();
    if (!(slot in EMOJIS)) {
      return replyV2(interaction, v2Notice(`${cross}   unknown emoji slot \`${slot}\` — run \`/conf emojis list\`.`), { ephemeral: true });
    }

    if (sub === 'reset') {
      delete emojis[slot];
      DB.setConfigField(gid, 'emojis', emojis);
      return replyV2(interaction, v2Notice(`${check}   reset emoji slot \`${slot}\` to ${EMOJIS[slot]}.`), { ephemeral: true });
    }

    const raw = interaction.options.getString('emoji', true).trim();
    emojis[slot] = raw;
    DB.setConfigField(gid, 'emojis', emojis);
    return replyV2(interaction, v2Notice(`${check}   bound \`${slot}\` to ${raw}.`), { ephemeral: true });
  }
}

async function handleSlashInteraction(client, interaction) {
  if (interaction.isAutocomplete()) {
    if (interaction.commandName === 'template' && handleTemplateAutocomplete(interaction)) return;
    if (handleTicketAutocomplete(interaction)) return;
    const focused = interaction.options.getFocused(true);
    if (interaction.commandName === 'access' && focused?.name === 'command') {
      const q = String(focused.value || '').toLowerCase();
      const matches = Object.entries(GRANTABLE_COMMANDS)
        .filter(([k, meta]) => k.includes(q) || meta.label.toLowerCase().includes(q) || meta.desc.toLowerCase().includes(q))
        .slice(0, 25)
        .map(([k, meta]) => ({ name: `${k} (${meta.label}) — ${meta.desc}`.slice(0, 100), value: k }));
      return interaction.respond(matches).catch(() => {});
    }
    if (focused?.name === 'slot') {
      const q = String(focused.value || '').toLowerCase();
      const matches = Object.keys(EMOJIS)
        .filter(k => k.toLowerCase().includes(q))
        .slice(0, 25)
        .map(k => ({ name: k, value: k }));
      return interaction.respond(matches).catch(() => {});
    }
    if (interaction.commandName === 'fakeperm' && focused?.name === 'permissions') {
      return interaction.respond(getFakePermAutocompleteChoices(focused.value)).catch(() => {});
    }
    if (interaction.commandName === 'conf' && focused?.name === 'section') {
      const q = String(focused.value || '').toLowerCase();
      const matches = VIEW_CATEGORIES
        .filter(c => c.id.includes(q) || c.label.toLowerCase().includes(q) || c.summary.toLowerCase().includes(q))
        .slice(0, 25)
        .map(c => ({ name: `${c.label} — ${c.summary}`.slice(0, 100), value: c.id }));
      return interaction.respond(matches).catch(() => {});
    }
    return;
  }

  if (interaction.isModalSubmit()) {
    if (await handleBleedSubMenuInteraction(interaction)) return;
    if (await handleBleedMenuInteraction(interaction)) return;
    if (await handleCustomizeInteraction(interaction)) return;
    if (await handleTicketModal(interaction)) return;
    if (interaction.customId === 'welcome:modal:json') return handleWelcomeModalSubmit(interaction);
    if (interaction.customId?.startsWith('tpl:modal:')) return handleTemplateModalSubmit(interaction);
    if (interaction.customId?.startsWith('mod_app:')) return handleModAppealInteraction(client, interaction);
    return;
  }

  if (interaction.isStringSelectMenu()) {
    if (await handleBleedSubMenuInteraction(interaction)) return;
    if (await handleBleedMenuInteraction(interaction)) return;
    if (await handleCustomizeInteraction(interaction)) return;
    if (await handleTicketSelect(interaction)) return;
    return;
  }

  if (interaction.isChannelSelectMenu() || interaction.isRoleSelectMenu() || interaction.isUserSelectMenu()) {
    if (await handleBleedSubMenuInteraction(interaction)) return;
    if (await handleBleedMenuInteraction(interaction)) return;
    return;
  }

  if (interaction.isButton()) {
    if (await handleBleedSubMenuInteraction(interaction)) return;
    if (await handleBleedMenuInteraction(interaction)) return;
    if (await handleCustomizeInteraction(interaction)) return;
    if (await handleTicketButton(interaction)) return;
    if (interaction.customId === 'welcome_ping' || interaction.customId === 'p_364463715065532423') {
      return handleWelcomeQuickPingButton(interaction);
    }
    if (interaction.customId.startsWith('modprem:')) return handleModPremiumButton(interaction);
    if (interaction.customId.startsWith('modact:toggle:')) return handleStaffActionToggleButton(interaction);
    if (interaction.customId.startsWith('mod_app:')) return handleModAppealInteraction(client, interaction);
    if (interaction.customId.startsWith('msgscan:')) return handleMessageScanButton(interaction);
    return;
  }

  if (!interaction.isChatInputCommand() || !interaction.guild) return;

  const cmd = interaction.commandName;
  const gid = interaction.guild.id;
  const cfg = DB.getConfig(gid);
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');
  const subGroup = interaction.options.getSubcommandGroup(false);
  const subCmd = interaction.options.getSubcommand(false);
  const cmdLabel = [cmd, subGroup, subCmd].filter(Boolean).join(' ');
  logInfo('CMD', `${interaction.user?.tag || interaction.user?.id} ran /${cmdLabel} in #${interaction.channel?.name || interaction.channelId} (${interaction.guild.name})`);

  if (await handleModSlash(client, interaction)) return;

  if (await handleTicketSlash(interaction)) return;

  if (cmd === 'customize') {
    if (!isOwnerOrAdmin(interaction.member, cfg)) {
      return replyV2(interaction, v2Notice(`${cross}   only admins or the server owner can customize ${BOT_NAME}.`), { ephemeral: true });
    }
    const group = interaction.options.getSubcommandGroup(false);
    const sub = interaction.options.getSubcommand(true);

    if (group === 'global') {
      if (!isOwner(interaction.user.id)) {
        return replyV2(interaction, v2Notice(`${cross}   only the **bot owner** can modify ${BOT_NAME}'s global profile across all servers.`), { ephemeral: true });
      }
      await interaction.deferReply({ ephemeral: true });
      if (sub === 'avatar' || sub === 'banner') {
        const reset = interaction.options.getBoolean('reset');
        const att = interaction.options.getAttachment('image');
        const url = interaction.options.getString('url');
        if (!reset && !att?.url && !url) {
          return replyV2(interaction, v2Notice(`${cross}   upload an \`image\`, pass a \`url\`, or set \`reset: True\`.`), { ephemeral: true });
        }
        const opts = sub === 'avatar'
          ? (reset ? { resetAvatar: true } : { avatarUrl: att?.url || url })
          : (reset ? { resetBanner: true } : { bannerUrl: att?.url || url });
        const res = await applyGlobalBotProfile(interaction.client, interaction.user, opts);
        return replyV2(interaction, v2Notice(
          res.ok
            ? `${check}   ${reset ? `cleared ${BOT_NAME}'s global ${sub}` : `updated ${BOT_NAME}'s global **${sub}**`}.`
            : `${cross}   ${res.error}`
        ), { ephemeral: true });
      }
      if (sub === 'username') {
        const uname = interaction.options.getString('name', true);
        const res = await applyGlobalBotProfile(interaction.client, interaction.user, { username: uname });
        return replyV2(interaction, v2Notice(
          res.ok ? `${check}   updated ${BOT_NAME}'s global username to \`${uname}\`.` : `${cross}   ${res.error}`
        ), { ephemeral: true });
      }
      if (sub === 'namestyle') {
        const reset = interaction.options.getBoolean('reset');
        const font = interaction.options.getString('font') || 'gg_sans';
        const effect = interaction.options.getString('effect') || 'solid';
        const colors = interaction.options.getString('colors') || '';
        const res = await applyGlobalBotProfile(
          interaction.client,
          interaction.user,
          reset ? { resetNameStyle: true } : { nameStyle: { font, effect, colors } }
        );
        return replyV2(interaction, v2Notice(
          res.ok
            ? (reset
                ? `${check}   cleared ${BOT_NAME}'s global display name style.`
                : `${check}   updated ${BOT_NAME}'s global display name style to **${DISCORD_FONTS[font]?.label} · ${DISCORD_EFFECTS[effect]?.label}**.`)
            : `${cross}   ${res.error}`
        ), { ephemeral: true });
      }
    }

    if (sub === 'menu') {
      return interaction.reply({
        ...buildBotCustomizeMenu(interaction.guild, interaction.user.id, cfg),
        allowedMentions: { parse: [] },
      }).catch(() => {});
    }

    if (sub === 'menu') {
      if (!isOwnerOrAdmin(interaction.member)) {
        return replyV2(interaction, v2Notice(`${cross}   only admins or the server owner can configure leveling.`), { ephemeral: true });
      }
      return interaction.reply({
        ...buildLevelsMenu(interaction.guild, interaction.user.id, cfg),
        allowedMentions: { parse: [] },
      }).catch(() => {});
    }
    if (sub === 'view') {
      return replyV2(interaction, buildCustomizeViewPanel(interaction.guild, cfg, interaction.user.id), { allowedMentions: { parse: [] } });
    }

    if (sub === 'namestyle') {
      const reset = interaction.options.getBoolean('reset');
      const font = interaction.options.getString('font');
      const effect = interaction.options.getString('effect');
      const colors = interaction.options.getString('colors');
      if (!reset && !font && !effect && colors === null) {
        return interaction.reply({
          ...buildNameStyleStudioMessage(interaction.guild, interaction.user.id, cfg),
          ephemeral: true,
        }).catch(() => {});
      }
      await interaction.deferReply({ ephemeral: true });
      if (reset) {
        const res = await applyGuildBotProfile(interaction.guild, interaction.user, { resetNameStyle: true });
        return replyV2(interaction, v2Notice(
          res.ok ? `${check}   reset ${BOT_NAME}'s display name style in **${interaction.guild.name}**.` : `${cross}   ${res.error}`
        ), { ephemeral: true });
      }
      const res = await applyGuildBotProfile(interaction.guild, interaction.user, {
        nameStyle: { font: font || 'gg_sans', effect: effect || 'solid', colors: colors || '' },
      });
      return replyV2(interaction, v2Notice(
        res.ok
          ? `${check}   applied **${DISCORD_FONTS[res.profile.display_name_style.font]?.label} · ${DISCORD_EFFECTS[res.profile.display_name_style.effect]?.label}** (${res.profile.display_name_style.colors.map(c => `\`${formatHexColor(c)}\``).join(', ')}) to ${BOT_NAME}.`
          : `${cross}   ${res.error}`
      ), { ephemeral: true });
    }

    await interaction.deferReply({ ephemeral: true });
    if (sub === 'reset') {
      const res = await resetGuildBotProfile(interaction.guild, interaction.user);
      return replyV2(interaction, v2Notice(
        res.ok ? `${check}   reset ${BOT_NAME}'s per-server avatar, banner, bio, nickname & name style.` : `${cross}   ${res.error}`
      ), { ephemeral: true });
    }

    if (sub === 'avatar' || sub === 'banner') {
      const reset = interaction.options.getBoolean('reset');
      const att = interaction.options.getAttachment('image');
      const url = interaction.options.getString('url');
      if (!reset && !att?.url && !url) {
        return replyV2(interaction, v2Notice(`${cross}   upload an \`image\`, pass a \`url\`, or set \`reset: True\`.`), { ephemeral: true });
      }
      const opts = sub === 'avatar'
        ? (reset ? { resetAvatar: true } : { avatarUrl: att?.url || url })
        : (reset ? { resetBanner: true } : { bannerUrl: att?.url || url });
      const res = await applyGuildBotProfile(interaction.guild, interaction.user, opts);
      return replyV2(interaction, v2Notice(
        res.ok
          ? `${check}   ${reset ? `reset ${BOT_NAME}'s server ${sub}` : `updated ${BOT_NAME}'s server **${sub}**`}.`
          : `${cross}   ${res.error}`
      ), { ephemeral: true });
    }

    if (sub === 'bio') {
      const reset = interaction.options.getBoolean('reset');
      const text = interaction.options.getString('text');
      if (!reset && text === null) {
        return replyV2(interaction, v2Notice(`${cross}   enter bio \`text\` or set \`reset: True\`.`), { ephemeral: true });
      }
      const res = await applyGuildBotProfile(interaction.guild, interaction.user, reset ? { resetBio: true } : { bio: text });
      return replyV2(interaction, v2Notice(
        res.ok
          ? (reset ? `${check}   cleared ${BOT_NAME}'s server bio.` : `${check}   updated ${BOT_NAME}'s server bio.`)
          : `${cross}   ${res.error}`
      ), { ephemeral: true });
    }

    if (sub === 'name') {
      const reset = interaction.options.getBoolean('reset');
      const text = interaction.options.getString('text');
      const unicodeStyle = interaction.options.getString('unicode_font');
      if (!reset && text === null && !unicodeStyle) {
        return replyV2(interaction, v2Notice(`${cross}   provide \`text\`, choose a \`unicode_font\`, or set \`reset: True\`.`), { ephemeral: true });
      }
      const res = await applyGuildBotProfile(
        interaction.guild,
        interaction.user,
        reset ? { resetName: true } : { ...(text !== null ? { name: text } : {}), ...(unicodeStyle ? { unicodeStyle } : {}) }
      );
      return replyV2(interaction, v2Notice(
        res.ok
          ? (reset
              ? `${check}   reset ${BOT_NAME}'s server nickname.`
              : `${check}   updated ${BOT_NAME}'s server display name to **${res.profile.nick}**.`)
          : `${cross}   ${res.error}`
      ), { ephemeral: true });
    }
  }

  if (cmd === 'dashboard') {
    if (!isOwnerOrAdmin(interaction.member, cfg)) {
      return replyV2(interaction, v2Notice(`${cross}   only admins or the server owner can open the Zuko web dashboard.`), { ephemeral: true });
    }
    if (interaction.options.getBoolean('regenerate')) {
      if (!isOwner(interaction.user.id)) {
        return replyV2(interaction, v2Notice(`${cross}   only the **bot owner** can regenerate global session secrets.`), { ephemeral: true });
      }
      DB.regenerateWebSecret();
    }
    const sec = interaction.options.getString('section') || 'overview';
    const url = signDashboardUrl(gid, sec, interaction.user.id);
    const linkBtn = new ButtonBuilder().setLabel('Open Zuko Web Dashboard').setStyle(ButtonStyle.Link).setURL(url);
    return replyV2(interaction, v2ModPanel({
      title: `${getEmoji(cfg, 'sparkle')}   **zuko all-in-one web dashboard**`,
      subtitle: 'tickets · moderation · anti-nuke · anti-raid · filters · welcome · leveling · theme',
      body: isOAuthConfigured()
        ? `${getEmoji(cfg, 'key')}   **dashboard link** *(sign in with your Discord account to authorize)*\n▸ ${url}`
        : `${getEmoji(cfg, 'key')}   **your personal dashboard link** *(bound to your Discord admin account)*\n▸ ${url}`,
      innerRows: [new ActionRowBuilder().addComponents(linkBtn)],
      footer: 'dashboard verifies your live Discord admin & owner permissions',
      accentColor: getEmbedColor(cfg),
    }), { ephemeral: true });
  }

  if (cmd === 'help') {
    if (!hasCommandAccess(interaction.member, cfg, 'help')) {
      return replyV2(interaction, v2Notice(`${cross}   only staff, admins, or authorized roles can view the help menu.`), { ephemeral: true });
    }
    const category = interaction.options.getString('category') || 'moderation';
    const commandQuery = interaction.options.getString('command');
    return sendHelpMenu(interaction, interaction.user.id, client, category, commandQuery);
  }

  if (cmd === 'conf') return handleSetupSlash(interaction);

  if (cmd === 'logs') {
    if (!isOwnerOrAdmin(interaction.member, cfg)) {
      return replyV2(interaction, v2Notice(`${cross}   only admins or the server owner can manage Server Logs.`), { ephemeral: true });
    }
    return interaction.reply({
      ...buildServerLogsMenu(interaction.guild, interaction.user.id, cfg),
      allowedMentions: { parse: [] },
    }).catch(() => {});
  }

  if (cmd === 'role') {
    if (!isOwnerOrAdmin(interaction.member, cfg) && !hasFakePermission(interaction.member, cfg, 'ManageRoles')) {
      return replyV2(interaction, v2Notice(`${cross}   you need **Manage Roles** or Admin access to customize roles.`), { ephemeral: true });
    }
    const pickedRole = interaction.options.getRole('role');
    const roleId = pickedRole && pickedRole.id !== gid && !pickedRole.managed ? pickedRole.id : null;
    return interaction.reply({
      ...buildRoleStyleMenu(interaction.guild, interaction.user.id, cfg, roleId),
      allowedMentions: { parse: [] },
    }).catch(() => {});
  }

  if (cmd === 'fakeperm') return handleFakePermSlash(client, interaction);

  if (cmd === 'filter') {
    if (!isOwnerOrAdmin(interaction.member) && !hasFakePermission(interaction.member, cfg, 'Administrator')) {
      return replyV2(interaction, v2Notice(`${cross}   only admins or the server owner can manage auto-filters.`), { ephemeral: true });
    }
    return handleFilterSlash(interaction);
  }

  if (cmd === 'say') {
    if (!hasCommandAccess(interaction.member, cfg, 'say')) return replyNoModPerms(interaction, cfg);
    const text = interaction.options.getString('message', true);
    const ch = interaction.options.getChannel('channel') || interaction.channel;
    const replyTo = interaction.options.getString('reply_to')?.trim();
    const allowPings = (interaction.options.getBoolean('allow_pings') ?? false) && isOwnerOrAdmin(interaction.member);

    const payload = {
      content: text,
      allowedMentions: allowPings ? { parse: ['users', 'roles'] } : { parse: [] },
    };
    if (replyTo && /^\d{17,20}$/.test(replyTo)) {
      payload.reply = { messageReference: replyTo, failIfNotExists: false };
    }
    const sent = await ch.send(payload).catch(() => null);
    if (!sent) {
      return replyV2(interaction, v2Notice(`${cross}   failed to send message in that channel.`), { ephemeral: true });
    }
    return replyV2(interaction, v2Notice(`${check}   sent in <#${ch.id}>.`), { ephemeral: true });
  }

  if (cmd === 'template') {
    if (subCmd === 'menu' || subCmd === 'list') {
      if (!hasCommandAccess(interaction.member, cfg, 'template')) {
        return replyV2(interaction, v2Notice(`${cross}   you don't have permission to use \`/template\`.`), { ephemeral: true });
      }
      return interaction.reply({
        ...buildTemplatesMenu(interaction.guild, interaction.user.id, cfg, 0),
        allowedMentions: { parse: [] },
      }).catch(() => {});
    }
    return handleTemplateSlash(interaction);
  }

  if (cmd === 'whois') {
    if (!hasCommandAccess(interaction.member, cfg, 'whois')) {
      return replyV2(interaction, v2Notice(`${cross}   only staff, admins, or authorized roles can use \`/whois\`.`), { ephemeral: true });
    }
    const targetUser = interaction.options.getUser('user') || interaction.user;
    return sendWhoisCard(interaction, targetUser);
  }

  if (cmd === 'level') {
    if (cfg?.level_enabled === false) {
      return replyV2(interaction, v2Notice(`${cross}   leveling is currently disabled on this server.`), { ephemeral: true });
    }
    const sub = interaction.options.getSubcommand(true);
    if (sub === 'menu') {
      return interaction.reply({
        ...buildBotCustomizeMenu(interaction.guild, interaction.user.id, cfg),
        allowedMentions: { parse: [] },
      }).catch(() => {});
    }

    if (sub === 'menu') {
      if (!isOwnerOrAdmin(interaction.member)) {
        return replyV2(interaction, v2Notice(`${cross}   only admins or the server owner can configure leveling.`), { ephemeral: true });
      }
      return interaction.reply({
        ...buildLevelsMenu(interaction.guild, interaction.user.id, cfg),
        allowedMentions: { parse: [] },
      }).catch(() => {});
    }
    if (sub === 'view') {
      const targetUser = interaction.options.getUser('user') || interaction.user;
      const targetMember = targetUser.id === interaction.user.id
        ? interaction.member
        : await interaction.guild.members.fetch(targetUser.id).catch(() => null);
      return handleLevelCardReply(interaction, targetUser, targetMember);
    }
    if (sub === 'leaderboard') {
      const mode = interaction.options.getString('mode') || 'all';
      return handleLevelLeaderboardReply(interaction, mode);
    }
    if (!isOwnerOrAdmin(interaction.member)) {
      return replyV2(interaction, v2Notice(`${cross}   only admins or the server owner can configure leveling.`), { ephemeral: true });
    }
    if (sub === 'channel') {
      const disable = interaction.options.getBoolean('disable');
      const ch = interaction.options.getChannel('channel');
      if (disable) {
        DB.setConfigField(gid, 'level_channel_id', undefined);
        return replyV2(interaction, v2Notice(`${check}   level-up announcements disabled.`), { ephemeral: true });
      }
      if (!ch) return replyV2(interaction, v2Notice(`${cross}   pick a \`channel\` or set \`disable: True\`.`), { ephemeral: true });
      DB.setConfigField(gid, 'level_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`${check}   level-up announcements will be posted in <#${ch.id}>.`), { ephemeral: true });
    }
    if (sub === 'role') {
      const action = interaction.options.getString('action', true);
      const lvl = interaction.options.getInteger('level');
      const role = interaction.options.getRole('role');
      const curMap = { ...(cfg?.level_roles || {}) };
      if (cfg?.level5_role_id && !curMap['5']) curMap['5'] = cfg.level5_role_id;

      if (action === 'list') {
        const lines = Object.keys(curMap).length
          ? Object.entries(curMap).sort((a, b) => Number(a[0]) - Number(b[0])).map(([l, rid]) => `· **lv.${l}**  —  <@&${rid}>`).join('\n')
          : '*no level role rewards configured.*';
        return replyV2(interaction, v2Panel({
          title: `${getEmoji(cfg, 'crown')}   **level role rewards**`,
          body: lines,
          accentColor: getEmbedColor(cfg),
        }), { ephemeral: true, allowedMentions: { parse: [] } });
      }
      if (action === 'clear') {
        DB.setConfigField(gid, 'level_roles', undefined);
        DB.setConfigField(gid, 'level5_role_id', undefined);
        return replyV2(interaction, v2Notice(`${check}   cleared all level role rewards.`), { ephemeral: true });
      }
      if (!lvl) return replyV2(interaction, v2Notice(`${cross}   provide a \`level\` (1–100).`), { ephemeral: true });
      if (action === 'remove') {
        delete curMap[String(lvl)];
        if (lvl === 5) DB.setConfigField(gid, 'level5_role_id', undefined);
        DB.setConfigField(gid, 'level_roles', Object.keys(curMap).length ? curMap : undefined);
        return replyV2(interaction, v2Notice(`${check}   removed role reward for **level ${lvl}**.`), { ephemeral: true });
      }
      if (!role || role.id === gid || role.managed) {
        return replyV2(interaction, v2Notice(`${cross}   pick a regular assignable \`role\`.`), { ephemeral: true });
      }
      curMap[String(lvl)] = role.id;
      DB.setConfigField(gid, 'level_roles', curMap);
      if (lvl === 5) DB.setConfigField(gid, 'level5_role_id', role.id);
      const granted = await backfillLevelRoles(interaction.guild);
      return replyV2(interaction, v2Notice(
        `${check}   set **level ${lvl}** reward to <@&${role.id}>${granted ? ` *(granted to ${granted} eligible member(s))*` : ''}.`
      ), { ephemeral: true, allowedMentions: { parse: [] } });
    }
    if (sub === 'config') {
      const enabled = interaction.options.getBoolean('enabled');
      const voiceEnabled = interaction.options.getBoolean('voice_enabled');
      const cd = interaction.options.getInteger('cooldown');
      const msgXp = interaction.options.getInteger('msg_xp');
      const vcXp = interaction.options.getInteger('vc_xp');
      const vcInt = interaction.options.getInteger('vc_interval_min');
      const ignoreCmds = interaction.options.getBoolean('ignore_commands');
      const vcIgnoreDeaf = interaction.options.getBoolean('vc_ignore_self_deaf');
      const vcNonAlone = interaction.options.getBoolean('vc_require_non_alone');
      const level5Role = interaction.options.getRole('level5_role');
      const clearLevel5Role = interaction.options.getBoolean('clear_level5_role');
      const doSync = interaction.options.getBoolean('sync');
      if (enabled === null && voiceEnabled === null && cd === null && msgXp === null && vcXp === null && vcInt === null && ignoreCmds === null && vcIgnoreDeaf === null && vcNonAlone === null && !level5Role && !clearLevel5Role && !doSync) {
        return interaction.reply({
          ...buildLevelsMenu(interaction.guild, interaction.user.id, cfg),
          allowedMentions: { parse: [] },
        }).catch(() => {});
      }
      const notes = [];

      if (enabled !== null) {
        DB.setConfigField(gid, 'level_enabled', enabled);
        await syncGuildSlashCommands(interaction.guild, interaction.client);
        notes.push(`· **leveling**  —  ${enabled ? 'enabled' : 'disabled (hidden from slash, help & embeds)'}`);
      }
      if (voiceEnabled !== null) { DB.setConfigField(gid, 'level_voice_enabled', voiceEnabled); notes.push(`· **voice leveling**  —  ${voiceEnabled ? 'enabled' : 'paused'}`); }
      if (cd !== null) { DB.setConfigField(gid, 'level_cooldown_ms', cd * 1000); notes.push(`· **cooldown**  —  \`${cd}s\``); }
      if (msgXp !== null) { DB.setConfigField(gid, 'level_msg_xp', msgXp); notes.push(`· **message xp**  —  \`${msgXp} xp\``); }
      if (vcXp !== null) { DB.setConfigField(gid, 'level_vc_xp', vcXp); notes.push(`· **voice xp**  —  \`${vcXp} xp\``); }
      if (vcInt !== null) { DB.setConfigField(gid, 'level_vc_interval_min', vcInt); notes.push(`· **vc interval**  —  \`${vcInt}m\``); }
      if (ignoreCmds !== null) { DB.setConfigField(gid, 'level_ignore_commands', ignoreCmds); notes.push(`· **ignore commands**  —  ${ignoreCmds ? 'yes' : 'no'}`); }
      if (vcIgnoreDeaf !== null) { DB.setConfigField(gid, 'level_vc_ignore_self_deaf', vcIgnoreDeaf); notes.push(`· **ignore self-deaf**  —  ${vcIgnoreDeaf ? 'yes' : 'no'}`); }
      if (vcNonAlone !== null) { DB.setConfigField(gid, 'level_vc_require_non_alone', vcNonAlone); notes.push(`· **require 2+ in vc**  —  ${vcNonAlone ? 'yes' : 'no'}`); }
      if (clearLevel5Role) {
        DB.setConfigField(gid, 'level5_role_id', undefined);
        notes.push('· **level 5 role**  —  *cleared*');
      } else if (level5Role) {
        if (level5Role.id === gid || level5Role.managed) {
          return replyV2(interaction, v2Notice(`${cross}   choose a regular assignable role.`), { ephemeral: true });
        }
        DB.setConfigField(gid, 'level5_role_id', level5Role.id);
        const granted = await backfillLevelRoles(interaction.guild);
        notes.push(`· **level 5 role**  —  <@&${level5Role.id}>${granted ? ` *(${granted} granted)*` : ''}`);
      }
      if (doSync) {
        const res = syncGuildLevelsFromMessageStats(gid);
        const granted = await backfillLevelRoles(interaction.guild);
        notes.push(`· **synced stats**  —  **${fmt(res.syncedUsers)}** members (**${fmt(res.updatedCount)}** updated${granted ? `, **${granted}** got role` : ''})`);
      }

      const freshCfg = DB.getConfig(gid);
      const s = getLevelSettings(freshCfg);
      if (!notes.length) {
        notes.push(
          `· **status**  —  ${s.enabled ? 'active' : 'paused'}`,
          `· **voice leveling**  —  ${s.voiceEnabled ? 'active' : 'paused'} (${s.vcXp} xp / ${s.vcIntervalMin}m)`,
          `· **chat leveling**  —  ${s.msgXp} xp / msg (cooldown ${Math.round(s.cooldownMs / 1000)}s)`,
          `· **announcements**  —  ${freshCfg?.level_channel_id ? `<#${freshCfg.level_channel_id}>` : '*disabled*'}`,
          `· **ignore self-deaf / alone**  —  ${s.vcIgnoreSelfDeaf ? 'yes' : 'no'} / ${s.vcRequireNonAlone ? 'yes' : 'no'}`,
        );
      }
      return replyV2(interaction, v2Panel({
        title: `${getEmoji(cfg, 'crown')}   **leveling configuration**`,
        body: notes.join('\n'),
        accentColor: getEmbedColor(freshCfg),
      }), { ephemeral: true, allowedMentions: { parse: [] } });
    }
    if (sub === 'reset') {
      const targetUser = interaction.options.getUser('user', true);
      if (targetUser.bot) return replyV2(interaction, v2Notice(`${cross}   bots do not have levels.`), { ephemeral: true });
      await resetUserLevel(interaction.guild, targetUser.id);
      return replyV2(interaction, v2Notice(`${check}   reset <@${targetUser.id}>'s level & XP back to **level 0**.`), {
        ephemeral: true, allowedMentions: { parse: [] },
      });
    }
    if (sub === 'ignore') {
      const targetUser = interaction.options.getUser('user');
      if (!targetUser) {
        const list = Array.isArray(cfg?.level_ignored_users) ? cfg.level_ignored_users : [];
        return replyV2(interaction, v2Panel({
          title: `${getEmoji(cfg, 'modInfo')}   **level-ignored members**`,
          body: list.length ? list.map(id => `· <@${id}>`).join('\n') : '*no members are currently excluded.*',
          accentColor: getEmbedColor(cfg),
        }), { ephemeral: true, allowedMentions: { parse: [] } });
      }
      if (targetUser.bot) return replyV2(interaction, v2Notice(`${cross}   bots are already excluded.`), { ephemeral: true });
      const explicitFlag = interaction.options.getBoolean('ignored');
      const resetFlag = interaction.options.getBoolean('reset_level') ?? false;
      const nextIgnored = explicitFlag !== null ? explicitFlag : !isLevelIgnored(cfg, targetUser.id);
      await setUserLevelIgnored(interaction.guild, targetUser.id, nextIgnored, { reset: resetFlag });
      return replyV2(interaction, v2Notice(
        nextIgnored
          ? `${check}   <@${targetUser.id}> will now be ignored for level progression${resetFlag ? ' *(and reset to 0)*' : ''}.`
          : `${check}   <@${targetUser.id}> is no longer ignored for level progression.`
      ), { ephemeral: true, allowedMentions: { parse: [] } });
    }
  }

  if (cmd === 'message-scan') {
    if (!isOwnerOrAdmin(interaction.member)) {
      return replyV2(interaction, v2Notice(`${cross}   only admins or the server owner can run a server message scan.`), { ephemeral: true });
    }
    if (interaction.options.getBoolean('stop')) {
      const stopped = requestStopMessageScan(gid);
      return replyV2(interaction, v2Notice(
        stopped ? `${check}   stopping message scan and saving progress...` : `${getEmoji(cfg, 'modInfo')}   no message scan is currently running.`
      ), { ephemeral: true });
    }
    const { editStatus, finish } = await createLongScanUpdater(interaction);
    const res = await scanGuildMessageHistory(interaction.guild, {
      onProgress: (snapshot) => editStatus(buildMessageScanProgressPanel(snapshot)),
      startedBy: interaction.user.id,
    });
    if (res.ok && (!res.stopped || res.savedPartial)) syncGuildLevelsFromMessageStats(gid);
    if (!res.ok) {
      if (res.alreadyRunning && res.active) return finish(buildMessageScanProgressPanel(res.active));
      return finish(v2Notice(`${cross}   ${res.error}`));
    }
    return finish(v2Panel({
      title: `${res.stopped ? getEmoji(cfg, 'modWarn') : check}   **${res.stopped ? 'message scan stopped' : 'message scan complete'}**`,
      body:
        `· **channels**  —  **${fmt(res.channelsScanned)}**${res.channelsSkipped ? ` *(${res.channelsSkipped} skipped)*` : ''}\n` +
        `· **messages counted**  —  **${fmt(res.totalMessagesScanned)}**\n` +
        `· **members recorded**  —  **${fmt(res.userCount)}**` +
        (res.elapsedMs ? `\n· **duration**  —  **${fmtDuration(res.elapsedMs)}**` : ''),
      accentColor: getEmbedColor(cfg),
    }));
  }

  if (cmd === 'ignore') {
    if (!isOwnerOrAdmin(interaction.member)) {
      return replyV2(interaction, v2Notice(`${cross}   only admins or the owner can manage channel ignores.`), { ephemeral: true });
    }
    const sub = interaction.options.getSubcommand(true);
    if (sub === 'menu' || sub === 'list') {
      return interaction.reply({
        ...buildIgnoresMenu(interaction.guild, interaction.user.id, cfg),
        allowedMentions: { parse: [] },
      }).catch(() => {});
    }
    const category = interaction.options.getString('category', true);
    const channel  = interaction.options.getChannel('channel', true);
    const ignoreIt = interaction.options.getString('mode', true) === 'ignore';
    DB.setCategoryIgnored(gid, category, channel.id, ignoreIt);
    const label = IGNORE_CATEGORIES[category]?.label || category;
    return replyV2(interaction, v2Notice(
      ignoreIt
        ? `${check}   **${label}** will now be **ignored** in <#${channel.id}>.`
        : `${check}   **${label}** is now **enabled** in <#${channel.id}>.`
    ));
  }

  if (cmd === 'access') {
    if (!isOwnerOrAdmin(interaction.member)) {
      return replyV2(interaction, v2Notice(`${cross}   only admins or the server owner can manage role command access.`), { ephemeral: true });
    }
    const sub = interaction.options.getSubcommand(true);
    if (sub === 'menu' || (sub === 'list' && !interaction.options.getString('command'))) {
      return interaction.reply({
        ...buildCommandAccessMenu(interaction.guild, interaction.user.id, cfg),
        allowedMentions: { parse: [] },
      }).catch(() => {});
    }
    if (sub === 'list') {
      const filterCmd = interaction.options.getString('command')?.trim().toLowerCase();
      if (filterCmd && !GRANTABLE_COMMANDS[filterCmd]) {
        return replyV2(interaction, v2Notice(`${cross}   unknown command key \`${filterCmd}\`.`), { ephemeral: true });
      }
      const map = DB.getCommandAccessMap(gid);
      const entries = Object.entries(map).filter(([k, rids]) => (!filterCmd || k === filterCmd) && Array.isArray(rids) && rids.length);
      const body = entries.length
        ? entries.map(([k, rids]) => `· **${k}** (${GRANTABLE_COMMANDS[k]?.label || k})  →  ${rids.map(id => `<@&${id}>`).join(', ')}`).join('\n')
        : '*no custom role command grants configured.*';
      return replyV2(interaction, v2Panel({
        title: `${getEmoji(cfg, 'modShield')}   **role command access**`,
        body,
        accentColor: getEmbedColor(cfg),
      }), { ephemeral: true, allowedMentions: { parse: [] } });
    }
    if (sub === 'menu' || sub === 'list') {
      return interaction.reply({
        ...buildPaginatedListMenu(interaction.guild, interaction.user.id, cfg, 'joinroles', 0),
        allowedMentions: { parse: [] },
      }).catch(() => {});
    }

    if (sub === 'clear') {
      const targetCmd = interaction.options.getString('command')?.trim().toLowerCase() || null;
      if (targetCmd && !GRANTABLE_COMMANDS[targetCmd]) {
        return replyV2(interaction, v2Notice(`${cross}   unknown command key \`${targetCmd}\`.`), { ephemeral: true });
      }
      DB.clearCommandAccess(gid, targetCmd);
      return replyV2(interaction, v2Notice(
        targetCmd ? `${check}   cleared role access overrides for \`${targetCmd}\`.` : `${check}   cleared all custom role command access overrides.`
      ), { ephemeral: true });
    }
    const cmdKey = interaction.options.getString('command', true).trim().toLowerCase();
    const role = interaction.options.getRole('role', true);
    if (!GRANTABLE_COMMANDS[cmdKey]) {
      return replyV2(interaction, v2Notice(`${cross}   unknown command key \`${cmdKey}\`.`), { ephemeral: true });
    }
    if (role.id === gid || role.managed) {
      return replyV2(interaction, v2Notice(`${cross}   pick a regular assignable role.`), { ephemeral: true });
    }
    if (sub === 'grant') {
      const rolesAfter = DB.grantCommandAccessRole(gid, cmdKey, role.id);
      return replyV2(interaction, v2Notice(
        `${check}   granted <@&${role.id}> access to **${cmdKey}**.\n-# allowed  ·  ${rolesAfter.map(id => `<@&${id}>`).join(', ')}`
      ), { ephemeral: true, allowedMentions: { parse: [] } });
    }
    if (sub === 'revoke') {
      const rolesAfter = DB.revokeCommandAccessRole(gid, cmdKey, role.id);
      return replyV2(interaction, v2Notice(
        `${check}   revoked <@&${role.id}> access from **${cmdKey}**.${rolesAfter.length ? `\n-# remaining  ·  ${rolesAfter.map(id => `<@&${id}>`).join(', ')}` : ''}`
      ), { ephemeral: true, allowedMentions: { parse: [] } });
    }
  }
}

module.exports = {
  syncApplicationEmojis,
  buildSlashCommands,
  syncGuildSlashCommands,
  registerSlashCommands,
  handleSlashInteraction,
};
