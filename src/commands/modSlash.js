'use strict';

const {
  SlashCommandBuilder, ChannelType, PermissionFlagsBits: P,
} = require('discord.js');
const DB = require('../../db');
const { logError } = require('../logger');
const { parseDuration, fmtDuration, getEmoji, getEmbedColor, isOwner, isOwnerOrAdmin, isDiscordAdminOrOwner } = require('../utils');
const { v2ModPanel, v2Notice, replyV2 } = require('../v2');
const { sendConfigView } = require('../configView');
const {
  buildServerSettingsMenu, buildPaginatedListMenu, buildJailConfigMenu, buildWarnRulesMenu, buildLogExemptionsPanel,
} = require('../features/bleedMenus');
const {
  BAN_DELETE_CHOICES, STAFF_ACTION_ORDER, STAFF_ACTION_META,
  getSetupAdminRoleIds, isModAdmin, getStaffModActions, buildStaffActionsPanel,
  isModAuthorized, isTargetImmune, replyNoModPerms, replyImmuneBlocked, resolveProofUrl, checkHierarchy,
  executeBan, executeUnban, executeKick, executeMute, executeUnmute, executeWarn,
  executeChannelLock, executeChannelVisibility, executeChannelAdd, saveHideMessages, cleanupHideMessages,
  executePurge, executeTempRoleAdd, executeTempRoleRemove, buildTempRoleListPanel,
  resolveAppealDecision, sendPunishmentDm, sendModLogsCard,
} = require('../features/moderation');
const { buildActionCasePanel, editActionLogCase } = require('../features/logging');
const prem = require('../features/modPremium');

const TEXT_CH = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

const LOG_TYPE_CHOICES = [
  { name: 'Actions Log', value: 'actions' },
  { name: 'Messages Log', value: 'messages' },
  { name: 'Roles Log', value: 'roles' },
  { name: 'Server Log', value: 'server' },
  { name: 'Joins Log', value: 'joins' },
  { name: 'Voice Log', value: 'voice' },
];

const LOG_FIELD_MAP = {
  actions:  'logs_actions_channel_id',
  messages: 'logs_messages_channel_id',
  roles:    'logs_roles_channel_id',
  server:   'logs_server_channel_id',
  joins:    'logs_joins_channel_id',
  voice:    'logs_voice_channel_id',
};

function attachModAndLogSetupGroups(setupBuilder) {
  return setupBuilder
    .addSubcommandGroup(g => g
      .setName('mod')
      .setDescription('Moderation roles & appeals')
      .addSubcommand(s => s
        .setName('staff-role')
        .setDescription('Set Staff role (moderation & /help, /whois, /say, /template access)')
        .addRoleOption(o => o.setName('role').setDescription('Staff role'))
        .addBooleanOption(o => o.setName('clear').setDescription('Clear'))
      )
      .addSubcommand(s => s
        .setName('mod-role')
        .setDescription('Set Moderator role (same staff permissions as staff-role)')
        .addRoleOption(o => o.setName('role').setDescription('Role'))
        .addBooleanOption(o => o.setName('clear').setDescription('Clear'))
      )
      .addSubcommand(s => s
        .setName('admin-role')
        .setDescription('Set Mod Admin role')
        .addRoleOption(o => o.setName('role').setDescription('Role'))
        .addBooleanOption(o => o.setName('clear').setDescription('Clear'))
      )
      .addSubcommand(s => s
        .setName('mute-role')
        .setDescription('Set Mute role')
        .addRoleOption(o => o.setName('role').setDescription('Role'))
        .addBooleanOption(o => o.setName('clear').setDescription('Clear'))
      )
      .addSubcommand(s => s
        .setName('immune-role')
        .setDescription('Manage immune roles')
        .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(
          { name: 'Add', value: 'add' },
          { name: 'Remove', value: 'remove' },
          { name: 'List', value: 'list' },
          { name: 'Clear', value: 'clear' },
        ))
        .addRoleOption(o => o.setName('role').setDescription('Role'))
      )
      .addSubcommand(s => s
        .setName('appeal-channel')
        .setDescription('Set appeal review channel')
        .addChannelOption(o => o.setName('channel').setDescription('Channel').addChannelTypes(...TEXT_CH))
        .addBooleanOption(o => o.setName('clear').setDescription('Disable'))
      )
      .addSubcommand(s => s
        .setName('appeal-defaults')
        .setDescription('Default appealability')
        .addStringOption(o => o.setName('action').setDescription('Type').setRequired(true).addChoices(
          { name: 'Warn', value: 'warn' },
          { name: 'Mute', value: 'mute' },
          { name: 'Ban', value: 'ban' },
          { name: 'Kick', value: 'kick' },
        ))
        .addBooleanOption(o => o.setName('enabled').setDescription('Allow').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('view')
        .setDescription('View mod & logs config')
      )
      .addSubcommand(s => s
        .setName('menu')
        .setDescription('Configure jail, mute roles, and appeals')
      )
      .addSubcommand(s => s
        .setName('jail-role')
        .setDescription('Set or clear the Jail role')
        .addRoleOption(o => o.setName('role').setDescription('Jail role'))
        .addBooleanOption(o => o.setName('clear').setDescription('Clear'))
      )
      .addSubcommand(s => s
        .setName('jail-channel')
        .setDescription('Set or clear the #jail channel')
        .addChannelOption(o => o.setName('channel').setDescription('Jail channel').addChannelTypes(...TEXT_CH))
        .addBooleanOption(o => o.setName('clear').setDescription('Clear'))
      )
      .addSubcommand(s => s
        .setName('imute-role')
        .setDescription('Set or clear the Image Mute role')
        .addRoleOption(o => o.setName('role').setDescription('Role'))
        .addBooleanOption(o => o.setName('clear').setDescription('Clear'))
      )
      .addSubcommand(s => s
        .setName('rmute-role')
        .setDescription('Set or clear the Reaction Mute role')
        .addRoleOption(o => o.setName('role').setDescription('Role'))
        .addBooleanOption(o => o.setName('clear').setDescription('Clear'))
      )
      .addSubcommand(s => s
        .setName('warn-action')
        .setDescription('Auto-punish when a user reaches N active warnings')
        .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(
          { name: 'Set / Add Rule', value: 'set' },
          { name: 'Remove Rule', value: 'remove' },
          { name: 'List Rules', value: 'list' },
          { name: 'Clear All Rules', value: 'clear' },
        ))
        .addIntegerOption(o => o.setName('warns').setDescription('Active warning count trigger (1-25)').setMinValue(1).setMaxValue(25))
        .addStringOption(o => o.setName('punishment').setDescription('Automatic punishment').addChoices(
          { name: 'Mute', value: 'mute' },
          { name: 'Jail', value: 'jail' },
          { name: 'Kick', value: 'kick' },
          { name: 'Ban', value: 'ban' },
        ))
        .addStringOption(o => o.setName('duration').setDescription('Optional duration for mute/jail/ban (e.g. 1h, 1d)'))
      )
    )
    .addSubcommandGroup(g => g
      .setName('logs')
      .setDescription('Audit & event log channels')
      .addSubcommand(s => s
        .setName('set')
        .setDescription('Set log channel')
        .addStringOption(o => o.setName('type').setDescription('Category').setRequired(true).addChoices(...LOG_TYPE_CHOICES))
        .addChannelOption(o => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('clear')
        .setDescription('Disable log channel')
        .addStringOption(o => o.setName('type').setDescription('Category').setRequired(true).addChoices(...LOG_TYPE_CHOICES))
      )
      .addSubcommand(s => s
        .setName('ignore-role')
        .setDescription('Ignore role in logs')
        .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(
          { name: 'Add', value: 'add' },
          { name: 'Remove', value: 'remove' },
          { name: 'List', value: 'list' },
          { name: 'Clear', value: 'clear' },
        ))
        .addRoleOption(o => o.setName('role').setDescription('Role'))
      )
      .addSubcommand(s => s
        .setName('ignore-user')
        .setDescription('Ignore user in logs (with option for moderator action logs)')
        .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(
          { name: 'Add', value: 'add' },
          { name: 'Remove', value: 'remove' },
          { name: 'List', value: 'list' },
          { name: 'Clear', value: 'clear' },
        ))
        .addUserOption(o => o.setName('user').setDescription('User'))
        .addBooleanOption(o => o.setName('show_mod_actions').setDescription('Still log their moderator actions (warn, ban, mute) in action logs? (default: False)'))
      )
    )
    .addSubcommand(s => s
      .setName('action')
      .setDescription('Configure Staff mod permissions')
      .addStringOption(o => o
        .setName('action')
        .setDescription('Mod action')
        .addChoices(...STAFF_ACTION_ORDER.map(k => ({ name: STAFF_ACTION_META[k].label, value: k })))
      )
      .addBooleanOption(o => o.setName('allowed').setDescription('Allow for Staff'))
    )
    .addSubcommandGroup(g => g
      .setName('admin')
      .setDescription('Manage Zuko Admin roles')
      .addSubcommand(s => s
        .setName('menu')
        .setDescription('Open interactive paginated Admin Roles menu')
      )
      .addSubcommand(s => s
        .setName('add')
        .setDescription('Add Admin role')
        .addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('remove')
        .setDescription('Remove Admin role')
        .addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('list')
        .setDescription('List Admin roles')
      )
      .addSubcommand(s => s
        .setName('clear')
        .setDescription('Clear Admin roles')
      )
    );
}

async function handleSetupModAndLogsSlash(interaction, group, sub) {
  const gid = interaction.guild.id;
  const cfg = DB.getConfig(gid);
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');
  const warn  = getEmoji(cfg, 'modWarn');
  const shield = getEmoji(cfg, 'modShield');

  if (!group && sub === 'action') {
    if (!isModAdmin(interaction.member, cfg)) {
      return replyV2(interaction, v2Notice(`${cross}   only mod admins, administrators, or the owner can configure staff moderation actions.`), { ephemeral: true });
    }
    const actionKey = interaction.options.getString('action');
    const allowed = interaction.options.getBoolean('allowed');
    if (!actionKey) {
      if (allowed !== null) {
        return replyV2(interaction, v2Notice(`${cross}   pick an \`action\` when specifying \`allowed\`, or omit both to open the panel.`), { ephemeral: true });
      }
      return replyV2(interaction, buildStaffActionsPanel(interaction.guild, cfg, interaction.user.id), {
        ephemeral: true,
        allowedMentions: { parse: [] },
      });
    }
    const meta = STAFF_ACTION_META[actionKey];
    if (!meta) return replyV2(interaction, v2Notice(`${cross}   unknown moderation action.`), { ephemeral: true });

    const current = getStaffModActions(cfg);
    const nextVal = allowed !== null ? allowed : !current[actionKey];
    DB.setConfigField(gid, 'mod_staff_actions', { ...current, [actionKey]: nextVal });
    return replyV2(interaction, buildStaffActionsPanel(interaction.guild, null, interaction.user.id), {
      ephemeral: true,
      allowedMentions: { parse: [] },
    });
  }

  if (group === 'admin') {
    if (!isDiscordAdminOrOwner(interaction.member)) {
      return replyV2(interaction, v2Notice(`${cross}   only the bot owner, server owner, or Discord Administrators can manage Zuko Admin roles.`), { ephemeral: true });
    }
    const current = getSetupAdminRoleIds(cfg);
    if (sub === 'menu' || sub === 'list') {
      return interaction.reply({
        ...buildPaginatedListMenu(interaction.guild, interaction.user.id, cfg, 'admins', 0),
        allowedMentions: { parse: [] },
      }).catch(err => logError('MENU', '/conf admin menu reply failed', err));
    }
    if (sub === 'clear') {
      DB.setConfigField(gid, 'setup_admin_role_ids', []);
      if (cfg?.mod_admin_role_id) DB.setConfigField(gid, 'mod_admin_role_id', undefined);
      return replyV2(interaction, v2Notice(`${check}   cleared all configured Zuko Admin roles.`));
    }
    const role = interaction.options.getRole('role', true);
    if (sub === 'remove') {
      if (!current.includes(role.id)) {
        return replyV2(interaction, v2Notice(`${warn}   <@&${role.id}> is not configured as a Zuko Admin role.`), { ephemeral: true, allowedMentions: { parse: [] } });
      }
      const remaining = (Array.isArray(cfg?.setup_admin_role_ids) ? cfg.setup_admin_role_ids : []).filter(id => id !== role.id);
      DB.setConfigField(gid, 'setup_admin_role_ids', remaining);
      if (cfg?.mod_admin_role_id === role.id) DB.setConfigField(gid, 'mod_admin_role_id', undefined);
      return replyV2(interaction, v2Notice(`${check}   removed <@&${role.id}> from Zuko Admin roles.`), { allowedMentions: { parse: [] } });
    }
    if (role.id === gid || role.managed) {
      return replyV2(interaction, v2Notice(`${cross}   choose a regular assignable role.`), { ephemeral: true });
    }
    if (current.includes(role.id)) {
      return replyV2(interaction, v2Notice(`${warn}   <@&${role.id}> is already a Zuko Admin role.`), { ephemeral: true, allowedMentions: { parse: [] } });
    }
    const nextIds = [...new Set([...(Array.isArray(cfg?.setup_admin_role_ids) ? cfg.setup_admin_role_ids : []), ...(cfg?.mod_admin_role_id ? [cfg.mod_admin_role_id] : []), role.id])];
    DB.setConfigField(gid, 'setup_admin_role_ids', nextIds);
    return replyV2(interaction, v2Notice(`${check}   added <@&${role.id}> as a **Zuko Admin** role.`), { allowedMentions: { parse: [] } });
  }

  if (group === 'mod') {
    if (sub === 'menu') {
      return interaction.reply({
        ...buildJailConfigMenu(interaction.guild, interaction.user.id, cfg),
        allowedMentions: { parse: [] },
      }).catch(err => logError('MENU', '/conf mod menu reply failed', err));
    }
    if (sub === 'view') {
      return interaction.reply({
        ...buildServerSettingsMenu(interaction.guild, interaction.user.id, cfg, 'moderation'),
        allowedMentions: { parse: [] },
      }).catch(err => logError('MENU', '/conf mod view reply failed', err));
    }
    if (sub === 'jail-channel') {
      const clear = interaction.options.getBoolean('clear');
      const ch = interaction.options.getChannel('channel');
      if (clear) {
        DB.setConfigField(gid, 'mod_jail_channel_id', undefined);
        return replyV2(interaction, v2Notice(`${check}   cleared the jail channel.`));
      }
      if (!ch) {
        return interaction.reply({
          ...buildJailConfigMenu(interaction.guild, interaction.user.id, cfg),
          allowedMentions: { parse: [] },
        }).catch(err => logError('MENU', '/conf mod jail-channel menu reply failed', err));
      }
      DB.setConfigField(gid, 'mod_jail_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`${check}   jail channel set to <#${ch.id}>.`));
    }
    if (sub === 'warn-action') {
      const action = interaction.options.getString('action', true);
      const count = interaction.options.getInteger('warns');
      const punishment = interaction.options.getString('punishment');
      const durStr = interaction.options.getString('duration');
      const current = Array.isArray(cfg?.mod_warn_thresholds) ? [...cfg.mod_warn_thresholds] : [];

      if (action === 'list') {
        return interaction.reply({
          ...buildWarnRulesMenu(interaction.guild, interaction.user.id, cfg, 0),
          allowedMentions: { parse: [] },
        }).catch(err => logError('MENU', '/conf mod warn-action list reply failed', err));
      }
      if (action === 'clear') {
        DB.setConfigField(gid, 'mod_warn_thresholds', []);
        return replyV2(interaction, v2Notice(`${check}   cleared all warn threshold rules.`));
      }
      if (!count) return replyV2(interaction, v2Notice(`${cross}   provide \`warns\` count (1–25).`), { ephemeral: true });
      if (action === 'remove') {
        const next = current.filter(r => r.count !== count);
        DB.setConfigField(gid, 'mod_warn_thresholds', next);
        return replyV2(interaction, v2Notice(`${check}   removed warn threshold for **${count} warn(s)**.`));
      }
      if (!punishment) return replyV2(interaction, v2Notice(`${cross}   select a \`punishment\` (mute/jail/kick/ban).`), { ephemeral: true });
      const durationMs = durStr ? parseDuration(durStr) : (punishment === 'mute' ? 3600_000 : null);
      if (durStr && !durationMs) return replyV2(interaction, v2Notice(`${cross}   invalid \`duration\` (e.g. \`1h\`, \`1d\`).`), { ephemeral: true });

      const next = [...current.filter(r => r.count !== count), { count, action: punishment, ...(durationMs ? { duration_ms: durationMs } : {}) }];
      DB.setConfigField(gid, 'mod_warn_thresholds', next);
      return replyV2(interaction, v2Notice(
        `${check}   at **${count} active warn(s)** → auto **${punishment}**${durationMs ? ` for **${fmtDuration(durationMs)}**` : ''}.`
      ));
    }
    if (sub === 'appeal-defaults') {
      const action = interaction.options.getString('action', true);
      const enabled = interaction.options.getBoolean('enabled', true);
      const defaults = { ...(cfg?.mod_appeal_defaults || {}), [action]: enabled };
      DB.setConfigField(gid, 'mod_appeal_defaults', defaults);
      return replyV2(interaction, v2Notice(`${check}   default appeals for **${action}** set to **${enabled ? 'enabled' : 'disabled'}**.`));
    }
    if (sub === 'appeal-channel') {
      const clear = interaction.options.getBoolean('clear');
      const ch = interaction.options.getChannel('channel');
      if (clear) {
        DB.setConfigField(gid, 'mod_appeal_channel_id', undefined);
        return replyV2(interaction, v2Notice(`${check}   cleared the appeal review channel.`));
      }
      if (!ch) return replyV2(interaction, v2Notice(`${cross}   pick a \`channel\` or set \`clear: True\`.`), { ephemeral: true });
      DB.setConfigField(gid, 'mod_appeal_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`${check}   appeal submissions will be sent to <#${ch.id}>.`));
    }

    if (sub === 'immune-role') {
      const action = interaction.options.getString('action', true);
      const role = interaction.options.getRole('role');
      const current = Array.isArray(cfg?.mod_immune_role_ids) ? [...cfg.mod_immune_role_ids] : [];

      if (action === 'list') {
        return interaction.reply({
          ...buildPaginatedListMenu(interaction.guild, interaction.user.id, cfg, 'immune', 0),
          allowedMentions: { parse: [] },
        }).catch(err => logError('MENU', '/conf mod immune-role list reply failed', err));
      }
      if (action === 'clear') {
        DB.setConfigField(gid, 'mod_immune_role_ids', []);
        return replyV2(interaction, v2Notice(`${check}   cleared all moderation immune roles.`));
      }
      if (!role) return replyV2(interaction, v2Notice(`${cross}   pick a \`role\` for \`add\` or \`remove\`.`), { ephemeral: true });
      if (action === 'remove') {
        if (!current.includes(role.id)) {
          return replyV2(interaction, v2Notice(`${warn}   <@&${role.id}> is not currently immune.`), { ephemeral: true, allowedMentions: { parse: [] } });
        }
        DB.setConfigField(gid, 'mod_immune_role_ids', current.filter(id => id !== role.id));
        return replyV2(interaction, v2Notice(`${check}   removed moderation immunity from <@&${role.id}>.`), { allowedMentions: { parse: [] } });
      }
      if (role.id === gid || role.managed) {
        return replyV2(interaction, v2Notice(`${cross}   choose a regular assignable role.`), { ephemeral: true });
      }
      if (current.includes(role.id)) {
        return replyV2(interaction, v2Notice(`${warn}   <@&${role.id}> is already immune.`), { ephemeral: true, allowedMentions: { parse: [] } });
      }
      DB.setConfigField(gid, 'mod_immune_role_ids', [...current, role.id]);
      return replyV2(interaction, v2Notice(`${check}   added <@&${role.id}> to moderation immune roles.`), { allowedMentions: { parse: [] } });
    }

    const roleMap = {
      'staff-role': ['staff_role_id', 'staff role'],
      'mod-role':   ['mod_role_id', 'moderator role'],
      'admin-role': ['mod_admin_role_id', 'mod admin role'],
      'mute-role':  ['mod_mute_role_id', 'mute role'],
      'jail-role':  ['mod_jail_role_id', 'jail role'],
      'imute-role': ['mod_imute_role_id', 'image mute role'],
      'rmute-role': ['mod_rmute_role_id', 'reaction mute role'],
    };
    const [field, label] = roleMap[sub];
    const clear = interaction.options.getBoolean('clear');
    const role = interaction.options.getRole('role');
    if (clear) {
      DB.setConfigField(gid, field, undefined);
      return replyV2(interaction, v2Notice(`${check}   cleared the **${label}**.`));
    }
    if (!role) {
      if (sub === 'staff-role') {
        return interaction.reply({
          ...buildPaginatedListMenu(interaction.guild, interaction.user.id, cfg, 'staff', 0),
          allowedMentions: { parse: [] },
        }).catch(err => logError('MENU', '/conf mod staff-role menu reply failed', err));
      }
      if (sub === 'admin-role') {
        return interaction.reply({
          ...buildPaginatedListMenu(interaction.guild, interaction.user.id, cfg, 'admins', 0),
          allowedMentions: { parse: [] },
        }).catch(err => logError('MENU', '/conf mod admin-role menu reply failed', err));
      }
      if (['mute-role', 'jail-role', 'imute-role', 'rmute-role'].includes(sub)) {
        return interaction.reply({
          ...buildJailConfigMenu(interaction.guild, interaction.user.id, cfg),
          allowedMentions: { parse: [] },
        }).catch(err => logError('MENU', '/conf mod role menu reply failed', err));
      }
      return replyV2(interaction, v2Notice(`${cross}   pick a \`role\` or set \`clear: True\`.`), { ephemeral: true });
    }
    if (role.id === gid || role.managed) {
      return replyV2(interaction, v2Notice(`${cross}   choose a regular assignable role.`), { ephemeral: true });
    }
    DB.setConfigField(gid, field, role.id);
    return replyV2(interaction, v2Notice(`${check}   **${label}** set to <@&${role.id}>.`), { allowedMentions: { parse: [] } });
  }

  if (group === 'logs') {
    if (sub === 'ignore-role' || sub === 'ignore-user') {
      if (!isOwnerOrAdmin(interaction.member)) {
        return replyV2(interaction, v2Notice(`${cross}   only the owner or Administrators can manage log ignores.`), { ephemeral: true });
      }
      const action = interaction.options.getString('action', true);
      const isRole = sub === 'ignore-role';
      const field = isRole ? 'logs_ignored_role_ids' : 'logs_ignored_user_ids';
      const current = Array.isArray(cfg?.[field]) ? [...cfg[field]] : [];
      const fmtMention = (id) => (isRole ? `<@&${id}>` : `<@${id}>`);
      const kindLabel = isRole ? 'role' : 'user';

      if (action === 'list') {
        return interaction.reply({
          ...buildLogExemptionsPanel(interaction.guild, interaction.user.id, cfg),
          allowedMentions: { parse: [] },
        }).catch(err => logError('MENU', '/conf logs ignore list reply failed', err));
      }
      if (action === 'clear') {
        DB.setConfigField(gid, field, []);
        if (!isRole) DB.setConfigField(gid, 'logs_ignored_user_mod_map', {});
        return replyV2(interaction, v2Notice(`${check}   cleared all log-ignored ${kindLabel}s.`));
      }

      const target = isRole ? interaction.options.getRole('role') : interaction.options.getUser('user');
      if (!target) return replyV2(interaction, v2Notice(`${cross}   pick a \`${kindLabel}\` for \`${action}\`.`), { ephemeral: true });

      if (action === 'remove') {
        if (!current.includes(target.id)) {
          return replyV2(interaction, v2Notice(`${warn}   ${fmtMention(target.id)} is not currently ignored in logs.`), { ephemeral: true, allowedMentions: { parse: [] } });
        }
        DB.setConfigField(gid, field, current.filter(id => id !== target.id));
        if (!isRole && cfg?.logs_ignored_user_mod_map?.[target.id] !== undefined) {
          const nextMap = { ...cfg.logs_ignored_user_mod_map };
          delete nextMap[target.id];
          DB.setConfigField(gid, 'logs_ignored_user_mod_map', nextMap);
        }
        return replyV2(interaction, v2Notice(`${check}   removed ${fmtMention(target.id)} from log ignores.`), { allowedMentions: { parse: [] } });
      }
      if (isRole && target.id === gid) {
        return replyV2(interaction, v2Notice(`${cross}   cannot ignore \`@everyone\` in logs.`), { ephemeral: true });
      }
      const showModOpt = !isRole ? interaction.options.getBoolean('show_mod_actions') : null;
      if (current.includes(target.id)) {
        if (!isRole && showModOpt !== null) {
          const nextMap = { ...(cfg?.logs_ignored_user_mod_map || {}), [target.id]: showModOpt };
          DB.setConfigField(gid, 'logs_ignored_user_mod_map', nextMap);
          return replyV2(interaction, v2Notice(
            `${check}   updated ${fmtMention(target.id)}  ·  mod actions (warn/ban/mute) in action logs: **${showModOpt ? 'shown' : 'hidden'}**.`
          ), { allowedMentions: { parse: [] } });
        }
        return replyV2(interaction, v2Notice(`${warn}   ${fmtMention(target.id)} is already ignored in logs.`), { ephemeral: true, allowedMentions: { parse: [] } });
      }
      DB.setConfigField(gid, field, [...current, target.id]);
      if (!isRole) {
        const effectiveShow = showModOpt !== null ? showModOpt : Boolean(cfg?.logs_ignored_users_show_mod_actions);
        const nextMap = { ...(cfg?.logs_ignored_user_mod_map || {}), [target.id]: effectiveShow };
        DB.setConfigField(gid, 'logs_ignored_user_mod_map', nextMap);
        return replyV2(interaction, v2Notice(
          `${check}   added ${fmtMention(target.id)} to log ignores  ·  mod actions (warn/ban/mute) in action logs: **${effectiveShow ? 'shown' : 'hidden'}**.`
        ), { allowedMentions: { parse: [] } });
      }
      return replyV2(interaction, v2Notice(`${check}   added ${fmtMention(target.id)} to log ignores.`), { allowedMentions: { parse: [] } });
    }

    const type = interaction.options.getString('type', true);
    const field = LOG_FIELD_MAP[type];
    if (sub === 'clear') {
      DB.setConfigField(gid, field, undefined);
      return replyV2(interaction, v2Notice(`${check}   disabled **${type}** logging.`));
    }
    const ch = interaction.options.getChannel('channel', true);
    DB.setConfigField(gid, field, ch.id);
    return replyV2(interaction, v2Notice(`${check}   **${type}** logs will be sent to <#${ch.id}>.`));
  }
}

function buildModSlashCommands() {
  const ban = new SlashCommandBuilder()
    .setName('ban')
    .setDescription('Ban a member with optional duration, message deletion (1h–all), proof & appeal')
    .addUserOption(o => o.setName('user').setDescription('Member or user ID to ban').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for the ban'))
    .addStringOption(o => o.setName('duration').setDescription('Optional duration (e.g. 7d, 1d, 12h) — omit for permanent'))
    .addIntegerOption(o => o.setName('delete_messages').setDescription('Delete their messages (including ALL messages)').addChoices(...BAN_DELETE_CHOICES))
    .addAttachmentOption(o => o.setName('proof').setDescription('Optional proof screenshot/attachment'))
    .addBooleanOption(o => o.setName('appeal').setDescription('Allow the user to appeal via DM button?'));

  const unban = new SlashCommandBuilder()
    .setName('unban')
    .setDescription('Unban a user by their Discord user ID')
    .addStringOption(o => o.setName('user_id').setDescription('Banned user ID').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for unban'));

  const softban = new SlashCommandBuilder()
    .setName('softban')
    .setDescription('Ban and immediately unban a user to purge their messages')
    .addUserOption(o => o.setName('user').setDescription('Member to softban').setRequired(true))
    .addIntegerOption(o => o.setName('delete_messages').setDescription('Delete messages range (1h to ALL)').addChoices(...BAN_DELETE_CHOICES.slice(1)))
    .addStringOption(o => o.setName('reason').setDescription('Reason for softban'));

  const kick = new SlashCommandBuilder()
    .setName('kick')
    .setDescription('Kick a member from the server')
    .addUserOption(o => o.setName('user').setDescription('Member to kick').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for kick'))
    .addAttachmentOption(o => o.setName('proof').setDescription('Optional proof attachment'))
    .addBooleanOption(o => o.setName('appeal').setDescription('Allow the user to appeal via DM button?'));

  const mute = new SlashCommandBuilder()
    .setName('mute')
    .setDescription('Timeout/mute a member for a duration')
    .addUserOption(o => o.setName('user').setDescription('Member to mute').setRequired(true))
    .addStringOption(o => o.setName('duration').setDescription('Duration (e.g. 10m, 1h, 1d, 7d)').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for mute'))
    .addAttachmentOption(o => o.setName('proof').setDescription('Optional proof attachment'))
    .addBooleanOption(o => o.setName('appeal').setDescription('Allow the user to appeal via DM button?'));

  const unmute = new SlashCommandBuilder()
    .setName('unmute')
    .setDescription('Remove active timeout and mute role from a member')
    .addUserOption(o => o.setName('user').setDescription('Member to unmute').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for unmute'));

  const warn = new SlashCommandBuilder()
    .setName('warn')
    .setDescription('Issue an official warning to a member')
    .addUserOption(o => o.setName('user').setDescription('Member to warn').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for warning').setRequired(true))
    .addAttachmentOption(o => o.setName('proof').setDescription('Optional proof attachment'))
    .addBooleanOption(o => o.setName('appeal').setDescription('Allow the user to appeal via DM button?'));

  const warnings = new SlashCommandBuilder()
    .setName('warnings')
    .setDescription('View active warnings for a member')
    .addUserOption(o => o.setName('user').setDescription('Member to inspect'));

  const delwarn = new SlashCommandBuilder()
    .setName('delwarn')
    .setDescription('Remove a specific active warning by Case ID')
    .addIntegerOption(o => o.setName('case_id').setDescription('Warning Case #').setRequired(true).setMinValue(1));

  const clearwarns = new SlashCommandBuilder()
    .setName('clearwarns')
    .setDescription('Clear all active warnings for a member')
    .addUserOption(o => o.setName('user').setDescription('Member to clear').setRequired(true));

  const modlogs = new SlashCommandBuilder()
    .setName('modlogs')
    .setDescription('View paginated moderation history for a user')
    .addUserOption(o => o.setName('user').setDescription('User to inspect').setRequired(true));

  const modCase = new SlashCommandBuilder()
    .setName('case')
    .setDescription('Inspect details for a moderation Case #')
    .addIntegerOption(o => o.setName('case_id').setDescription('Case number').setRequired(true).setMinValue(1));

  const reason = new SlashCommandBuilder()
    .setName('reason')
    .setDescription('Update the reason or proof on an existing moderation Case #')
    .addIntegerOption(o => o.setName('case_id').setDescription('Case number').setRequired(true).setMinValue(1))
    .addStringOption(o => o.setName('reason').setDescription('Updated reason').setRequired(true))
    .addAttachmentOption(o => o.setName('proof').setDescription('Optional updated proof image'));

  const appeal = new SlashCommandBuilder()
    .setName('appeal')
    .setDescription('Manage punishment appeals for moderation cases')
    .addSubcommand(s => s
      .setName('toggle')
      .setDescription('Enable or disable appeal eligibility on an existing Case #')
      .addIntegerOption(o => o.setName('case_id').setDescription('Case number').setRequired(true).setMinValue(1))
      .addBooleanOption(o => o.setName('allowed').setDescription('Allow appeal?').setRequired(true))
      .addBooleanOption(o => o.setName('send_dm').setDescription('Send/re-send DM with Appeal button if enabled'))
    )
    .addSubcommand(s => s
      .setName('accept')
      .setDescription('Approve a pending appeal (auto-unbans/unmutes/clears warn)')
      .addIntegerOption(o => o.setName('appeal_id').setDescription('Appeal ID').setRequired(true).setMinValue(1))
      .addStringOption(o => o.setName('note').setDescription('Optional staff note'))
    )
    .addSubcommand(s => s
      .setName('deny')
      .setDescription('Deny a pending appeal')
      .addIntegerOption(o => o.setName('appeal_id').setDescription('Appeal ID').setRequired(true).setMinValue(1))
      .addStringOption(o => o.setName('note').setDescription('Optional denial reason sent to user'))
    )
    .addSubcommand(s => s.setName('list').setDescription('List all pending punishment appeals'));

  const lock = new SlashCommandBuilder()
    .setName('lock')
    .setDescription('Lock a channel for @everyone')
    .addChannelOption(o => o.setName('channel').setDescription('Channel to lock (defaults to current)').addChannelTypes(...TEXT_CH))
    .addStringOption(o => o.setName('reason').setDescription('Reason for locking'));

  const unlock = new SlashCommandBuilder()
    .setName('unlock')
    .setDescription('Unlock a channel for @everyone')
    .addChannelOption(o => o.setName('channel').setDescription('Channel to unlock (defaults to current)').addChannelTypes(...TEXT_CH))
    .addStringOption(o => o.setName('reason').setDescription('Reason for unlocking'));

  const hide = new SlashCommandBuilder()
    .setName('hide')
    .setDescription('Hide a channel from @everyone')
    .addChannelOption(o => o.setName('channel').setDescription('Channel to hide (defaults to current)').addChannelTypes(...TEXT_CH))
    .addStringOption(o => o.setName('reason').setDescription('Optional reason'));

  const unhide = new SlashCommandBuilder()
    .setName('unhide')
    .setDescription('Unhide a channel for @everyone and clear hide/unhide messages')
    .addChannelOption(o => o.setName('channel').setDescription('Channel to unhide (defaults to current)').addChannelTypes(...TEXT_CH))
    .addStringOption(o => o.setName('reason').setDescription('Optional reason'));

  const slowmode = new SlashCommandBuilder()
    .setName('slowmode')
    .setDescription('Set or remove slowmode in a channel')
    .addStringOption(o => o.setName('duration').setDescription('e.g. 5s, 30s, 1m, 1h, or "off"').setRequired(true))
    .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH));

  const add = new SlashCommandBuilder()
    .setName('add')
    .setDescription('Add a user to a channel with basic chat and attach file permissions')
    .addUserOption(o => o.setName('user').setDescription('User to add to the channel').setRequired(true))
    .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(
      ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice,
      ChannelType.GuildForum, ChannelType.GuildCategory
    ));

  const purge = new SlashCommandBuilder()
    .setName('purge')
    .setDescription('Bulk-delete recent messages in this channel (1–100)')
    .addIntegerOption(o => o.setName('amount').setDescription('Number of messages (1–100)').setRequired(true).setMinValue(1).setMaxValue(100))
    .addUserOption(o => o.setName('user').setDescription('Only delete messages from this user'))
    .addBooleanOption(o => o.setName('bots_only').setDescription('Only delete bot messages'))
    .addStringOption(o => o.setName('contains').setDescription('Only delete messages containing this text'))
    .addStringOption(o => o.setName('has').setDescription('Filter messages containing specific content').addChoices(
      { name: 'Links / URLs', value: 'links' },
      { name: 'Images / Attachments', value: 'images' },
      { name: 'Embeds', value: 'embeds' },
      { name: 'Mentions', value: 'mentions' },
    ));

  const nick = new SlashCommandBuilder()
    .setName('nick')
    .setDescription('Change or reset a member nickname')
    .addUserOption(o => o.setName('user').setDescription('Target member').setRequired(true))
    .addStringOption(o => o.setName('nickname').setDescription('New nickname (omit to reset)'));

  const temprole = new SlashCommandBuilder()
    .setName('temprole')
    .setDescription('Temporarily assign or remove a role for one or more members')
    .addSubcommand(s => s
      .setName('add')
      .setDescription('Temporarily give a role to one or more members')
      .addRoleOption(o => o.setName('role').setDescription('Role to temporarily assign').setRequired(true))
      .addStringOption(o => o.setName('duration').setDescription('Duration (e.g. 30m, 12h, 24h, 7d)').setRequired(true))
      .addUserOption(o => o.setName('user').setDescription('Single member (or use "users" to tag many)'))
      .addStringOption(o => o.setName('users').setDescription('Multiple members (@user1 @user2 or IDs)'))
      .addStringOption(o => o.setName('reason').setDescription('Reason for temporary role'))
    )
    .addSubcommand(s => s
      .setName('remove')
      .setDescription('Remove a temporary role early from one or more members')
      .addRoleOption(o => o.setName('role').setDescription('Role to remove').setRequired(true))
      .addUserOption(o => o.setName('user').setDescription('Single member (or use "users" to tag many)'))
      .addStringOption(o => o.setName('users').setDescription('Multiple members (@user1 @user2 or IDs)'))
      .addStringOption(o => o.setName('reason').setDescription('Reason for removal'))
    )
    .addSubcommand(s => s
      .setName('list')
      .setDescription('View active temporary role timers')
      .addUserOption(o => o.setName('user').setDescription('Filter by member'))
      .addRoleOption(o => o.setName('role').setDescription('Filter by role'))
    );

  const massban = new SlashCommandBuilder()
    .setName('massban')
    .setDescription('Ban multiple users at once by mentions or user IDs (Owner / Server Owner only)')
    .addStringOption(o => o.setName('users').setDescription('Space/comma-separated @mentions or user IDs').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for mass ban'))
    .addIntegerOption(o => o.setName('delete_messages').setDescription('Delete messages range').addChoices(...BAN_DELETE_CHOICES))
    .addBooleanOption(o => o.setName('dm_users').setDescription('Attempt to DM each user before banning (default True)'));

  const masskick = new SlashCommandBuilder()
    .setName('masskick')
    .setDescription('Kick multiple members at once by mentions or user IDs (Owner / Server Owner only)')
    .addStringOption(o => o.setName('users').setDescription('Space/comma-separated @mentions or user IDs').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for mass kick'))
    .addBooleanOption(o => o.setName('dm_users').setDescription('Attempt to DM each member before kicking (default True)'));

  const hardban = new SlashCommandBuilder()
    .setName('hardban')
    .setDescription('Manage Admin-locked permanent hardbans (regular mods cannot unban)')
    .addSubcommand(s => s
      .setName('add')
      .setDescription('Hardban a user permanently')
      .addUserOption(o => o.setName('user').setDescription('User or user ID to hardban').setRequired(true))
      .addStringOption(o => o.setName('reason').setDescription('Reason'))
    )
    .addSubcommand(s => s
      .setName('remove')
      .setDescription('Lift a hardban and unban the user')
      .addStringOption(o => o.setName('user_id').setDescription('Hardbanned user ID').setRequired(true))
      .addStringOption(o => o.setName('reason').setDescription('Reason'))
    )
    .addSubcommand(s => s.setName('list').setDescription('List all hardbanned user IDs'));

  const unbanall = new SlashCommandBuilder()
    .setName('unbanall')
    .setDescription('Unban all regular banned users in the server (Admin+, skips hardbans)');

  const jail = new SlashCommandBuilder()
    .setName('jail')
    .setDescription('Jail a member (backs up roles, restricts to #jail, optional duration)')
    .addUserOption(o => o.setName('user').setDescription('Member to jail').setRequired(true))
    .addStringOption(o => o.setName('duration').setDescription('Optional duration (e.g. 30m, 1h, 1d)'))
    .addStringOption(o => o.setName('reason').setDescription('Reason for jail'))
    .addBooleanOption(o => o.setName('appeal').setDescription('Allow user to appeal via DM button?'));

  const unjail = new SlashCommandBuilder()
    .setName('unjail')
    .setDescription('Release a jailed member and restore their backed-up roles')
    .addUserOption(o => o.setName('user').setDescription('Jailed member').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for release'));

  const strip = new SlashCommandBuilder()
    .setName('strip')
    .setDescription('Remove all dangerous or staff roles from a member')
    .addUserOption(o => o.setName('user').setDescription('Member to strip').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for stripping roles'));

  const nuke = new SlashCommandBuilder()
    .setName('nuke')
    .setDescription('Clone and delete a channel to wipe all history (with confirmation)')
    .addChannelOption(o => o.setName('channel').setDescription('Channel to nuke (defaults to current)').addChannelTypes(...TEXT_CH));

  const lockdown = new SlashCommandBuilder()
    .setName('lockdown')
    .setDescription('Lock or unlock all public text channels server-wide')
    .addStringOption(o => o.setName('action').setDescription('Start or end lockdown').setRequired(true).addChoices(
      { name: 'Start Lockdown', value: 'start' },
      { name: 'End Lockdown', value: 'end' },
    ))
    .addStringOption(o => o.setName('reason').setDescription('Optional reason'));

  const forcenick = new SlashCommandBuilder()
    .setName('forcenick')
    .setDescription('Lock a member\'s nickname so they cannot change it (or pass "off" to clear)')
    .addUserOption(o => o.setName('user').setDescription('Target member').setRequired(true))
    .addStringOption(o => o.setName('nickname').setDescription('Locked nickname, or "off" to remove lock').setRequired(true).setMaxLength(32))
    .addStringOption(o => o.setName('reason').setDescription('Reason'));

  const imute = new SlashCommandBuilder()
    .setName('imute')
    .setDescription('Image-mute a member (revoke Attach Files & Embed Links)')
    .addUserOption(o => o.setName('user').setDescription('Target member').setRequired(true))
    .addStringOption(o => o.setName('duration').setDescription('Optional duration (e.g. 1h, 1d)'))
    .addStringOption(o => o.setName('reason').setDescription('Reason'));

  const iunmute = new SlashCommandBuilder()
    .setName('iunmute')
    .setDescription('Remove an active image mute from a member')
    .addUserOption(o => o.setName('user').setDescription('Target member').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason'));

  const rmute = new SlashCommandBuilder()
    .setName('rmute')
    .setDescription('Reaction-mute a member (revoke Add Reactions & External Emojis)')
    .addUserOption(o => o.setName('user').setDescription('Target member').setRequired(true))
    .addStringOption(o => o.setName('duration').setDescription('Optional duration (e.g. 1h, 1d)'))
    .addStringOption(o => o.setName('reason').setDescription('Reason'));

  const runmute = new SlashCommandBuilder()
    .setName('runmute')
    .setDescription('Remove an active reaction mute from a member')
    .addUserOption(o => o.setName('user').setDescription('Target member').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason'));

  return [
    ban, unban, softban, kick, mute, unmute, warn,
    massban, masskick, hardban, unbanall, jail, unjail, strip, nuke, lockdown, forcenick,
    imute, iunmute, rmute, runmute,
    warnings, delwarn, clearwarns, modlogs, modCase, reason, appeal,
    lock, unlock, hide, unhide, slowmode, add, purge, nick, temprole,
  ];
}

const MOD_SLASH_NAMES = new Set([
  'ban', 'unban', 'softban', 'kick', 'mute', 'unmute', 'warn',
  'massban', 'masskick', 'hardban', 'unbanall', 'jail', 'unjail', 'strip', 'nuke', 'lockdown', 'forcenick',
  'imute', 'iunmute', 'rmute', 'runmute',
  'warnings', 'delwarn', 'clearwarns', 'modlogs', 'case', 'reason', 'appeal',
  'lock', 'unlock', 'hide', 'unhide', 'slowmode', 'add', 'purge', 'nick', 'temprole',
]);

async function handleModSlash(client, interaction) {
  const cmd = interaction.commandName;
  if (!MOD_SLASH_NAMES.has(cmd)) return false;

  const gid = interaction.guild.id;
  const cfg = DB.getConfig(gid);
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');

  const permMap = {
    ban: P.BanMembers, unban: P.BanMembers, softban: P.BanMembers,
    massban: P.BanMembers, hardban: P.Administrator, unbanall: P.Administrator,
    kick: P.KickMembers, masskick: P.KickMembers,
    mute: P.ModerateMembers, unmute: P.ModerateMembers,
    jail: P.ModerateMembers, unjail: P.ModerateMembers,
    imute: P.ModerateMembers, iunmute: P.ModerateMembers, rmute: P.ModerateMembers, runmute: P.ModerateMembers,
    strip: P.Administrator, nuke: P.ManageChannels, lockdown: P.ManageChannels,
    warn: P.ModerateMembers, lock: P.ManageChannels, unlock: P.ManageChannels,
    hide: P.ManageChannels, unhide: P.ManageChannels,
    slowmode: P.ManageChannels, add: P.ManageChannels, purge: P.ManageMessages,
    nick: P.ManageNicknames, forcenick: P.ManageNicknames,
    temprole: P.ManageRoles,
  };
  const actionMap = {
    ban: 'ban', unban: 'ban', softban: 'ban',
    massban: 'mass', masskick: 'mass', nuke: 'mass', lockdown: 'mass',
    kick: 'kick',
    mute: 'mute', unmute: 'mute',
    jail: 'jail', unjail: 'jail', imute: 'jail', iunmute: 'jail', rmute: 'jail', runmute: 'jail',
    warn: 'warn', warnings: 'warn', delwarn: 'warn', clearwarns: 'warn',
    modlogs: 'cases', case: 'cases', reason: 'cases',
    appeal: 'appeals',
    lock: 'channel', unlock: 'channel', hide: 'channel', unhide: 'channel', slowmode: 'channel', add: 'channel',
    purge: 'purge',
    nick: 'nick', forcenick: 'nick',
    temprole: 'temprole',
  };

  if (['massban', 'masskick'].includes(cmd)) {
    if (!isOwner(interaction.user.id) && interaction.user.id !== interaction.guild.ownerId) {
      await replyV2(interaction, v2Notice(`${cross}   only the **server owner** or **bot owner** can run \`/${cmd}\`.`), { ephemeral: true });
      return true;
    }
  } else if (['hardban', 'unbanall', 'strip'].includes(cmd)) {
    if (!isModAdmin(interaction.member, cfg)) {
      await replyNoModPerms(interaction, cfg);
      return true;
    }
  } else if (!isModAuthorized(interaction.member, cfg, permMap[cmd] || P.ModerateMembers, actionMap[cmd])) {
    await replyNoModPerms(interaction, cfg, actionMap[cmd]);
    return true;
  }

  if (cmd === 'ban' || cmd === 'softban') {
    const user = interaction.options.getUser('user', true);
    if (await isTargetImmune(interaction.guild, user.id, cfg)) {
      await replyImmuneBlocked(interaction, cfg);
      return true;
    }
    const reasonStr = interaction.options.getString('reason') || 'No reason provided.';
    const durStr = cmd === 'ban' ? interaction.options.getString('duration') : null;
    const durationMs = durStr ? parseDuration(durStr) : null;
    if (durStr && !durationMs) {
      await replyV2(interaction, v2Notice(`${cross}   invalid duration — examples: \`1d\`, \`7d\`, \`12h\`.`), { ephemeral: true });
      return true;
    }
    const delSec = interaction.options.getInteger('delete_messages') ?? (cmd === 'softban' ? 86400 : 0);
    const proof = cmd === 'ban' ? interaction.options.getAttachment('proof') : null;
    const appealOpt = cmd === 'ban' ? interaction.options.getBoolean('appeal') : false;

    await interaction.deferReply();
    const res = await executeBan(interaction.guild, interaction.member, {
      targetUser: user,
      reason: reasonStr,
      durationMs,
      deleteSeconds: delSec,
      proofUrl: resolveProofUrl(proof),
      appeal: appealOpt,
      soft: cmd === 'softban',
    });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`));
    return true;
  }

  if (cmd === 'unban') {
    const rawId = interaction.options.getString('user_id', true).trim().replace(/[<@!>]/g, '');
    const reasonStr = interaction.options.getString('reason') || 'No reason provided.';
    await interaction.deferReply();
    const res = await executeUnban(interaction.guild, interaction.member, { userId: rawId, reason: reasonStr });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`));
    return true;
  }

  if (cmd === 'kick') {
    const user = interaction.options.getUser('user', true);
    const targetMember = await interaction.guild.members.fetch(user.id).catch(() => null);
    if (!targetMember) {
      await replyV2(interaction, v2Notice(`${cross}   that user is not in this server.`), { ephemeral: true });
      return true;
    }
    if (await isTargetImmune(interaction.guild, targetMember, cfg)) {
      await replyImmuneBlocked(interaction, cfg);
      return true;
    }
    const reasonStr = interaction.options.getString('reason') || 'No reason provided.';
    const proof = interaction.options.getAttachment('proof');
    const appealOpt = interaction.options.getBoolean('appeal');
    await interaction.deferReply();
    const res = await executeKick(interaction.guild, interaction.member, {
      targetMember,
      reason: reasonStr,
      proofUrl: resolveProofUrl(proof),
      appeal: appealOpt,
    });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`));
    return true;
  }

  if (cmd === 'mute') {
    const user = interaction.options.getUser('user', true);
    const targetMember = await interaction.guild.members.fetch(user.id).catch(() => null);
    if (!targetMember) {
      await replyV2(interaction, v2Notice(`${cross}   that user is not in this server.`), { ephemeral: true });
      return true;
    }
    if (await isTargetImmune(interaction.guild, targetMember, cfg)) {
      await replyImmuneBlocked(interaction, cfg);
      return true;
    }
    const durStr = interaction.options.getString('duration', true);
    const durationMs = parseDuration(durStr);
    if (!durationMs) {
      await replyV2(interaction, v2Notice(`${cross}   invalid duration — examples: \`10m\`, \`1h\`, \`1d\`, \`7d\`.`), { ephemeral: true });
      return true;
    }
    const reasonStr = interaction.options.getString('reason') || 'No reason provided.';
    const proof = interaction.options.getAttachment('proof');
    const appealOpt = interaction.options.getBoolean('appeal');
    await interaction.deferReply();
    const res = await executeMute(interaction.guild, interaction.member, {
      targetMember,
      durationMs,
      reason: reasonStr,
      proofUrl: resolveProofUrl(proof),
      appeal: appealOpt,
    });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`));
    return true;
  }

  if (cmd === 'unmute') {
    const user = interaction.options.getUser('user', true);
    const targetMember = await interaction.guild.members.fetch(user.id).catch(() => null);
    if (!targetMember) {
      await replyV2(interaction, v2Notice(`${cross}   that user is not in this server.`), { ephemeral: true });
      return true;
    }
    if (await isTargetImmune(interaction.guild, targetMember, cfg)) {
      await replyImmuneBlocked(interaction, cfg);
      return true;
    }
    const reasonStr = interaction.options.getString('reason') || 'No reason provided.';
    await interaction.deferReply();
    const res = await executeUnmute(interaction.guild, interaction.member, { targetMember, reason: reasonStr });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`));
    return true;
  }

  if (cmd === 'warn') {
    const user = interaction.options.getUser('user', true);
    const targetMember = await interaction.guild.members.fetch(user.id).catch(() => null);
    if (!targetMember) {
      await replyV2(interaction, v2Notice(`${cross}   that user is not in this server.`), { ephemeral: true });
      return true;
    }
    if (await isTargetImmune(interaction.guild, targetMember, cfg)) {
      await replyImmuneBlocked(interaction, cfg);
      return true;
    }
    const reasonStr = interaction.options.getString('reason', true);
    const proof = interaction.options.getAttachment('proof');
    const appealOpt = interaction.options.getBoolean('appeal');
    await interaction.deferReply();
    const res = await executeWarn(interaction.guild, interaction.member, {
      targetMember,
      reason: reasonStr,
      proofUrl: resolveProofUrl(proof),
      appeal: appealOpt,
    });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`));
    return true;
  }

  if (cmd === 'warnings') {
    const user = interaction.options.getUser('user') || interaction.user;
    const warns = DB.getActiveWarningsForUser(gid, user.id);
    const body = warns.length
      ? warns.map(w => `**#${w.case_num}**  ·  <t:${Math.floor(w.created_at / 1000)}:d>  ·  by <@${w.mod_id}>\n› ${w.reason}`).join('\n\n')
      : '*no active warnings.*';
    await replyV2(interaction, v2ModPanel({
      title: `${getEmoji(cfg, 'modWarn')}   **active warnings  ·  ${user.tag}**`,
      body,
      footer: `${warns.length} active warning(s)`,
      accentColor: getEmbedColor(cfg),
    }), { allowedMentions: { parse: [] } });
    return true;
  }

  if (cmd === 'delwarn') {
    const caseId = interaction.options.getInteger('case_id', true);
    const c = DB.getModCase(gid, caseId);
    if (!c || c.action !== 'warn' || c.active === false) {
      await replyV2(interaction, v2Notice(`${cross}   active warning Case ID not found.`), { ephemeral: true });
      return true;
    }
    if (await isTargetImmune(interaction.guild, c.target_id, cfg)) {
      await replyImmuneBlocked(interaction, cfg);
      return true;
    }
    DB.updateModCase(gid, caseId, { active: false });
    await editActionLogCase(interaction.guild, DB.getModCase(gid, caseId));
    await replyV2(interaction, v2Notice(`${check}   removed warning **case #${caseId}** for <@${c.target_id}>.`));
    return true;
  }

  if (cmd === 'clearwarns') {
    const user = interaction.options.getUser('user', true);
    if (await isTargetImmune(interaction.guild, user.id, cfg)) {
      await replyImmuneBlocked(interaction, cfg);
      return true;
    }
    const count = DB.deactivateWarningsForUser(gid, user.id);
    await replyV2(interaction, v2Notice(`${check}   cleared **${count}** active warning(s) for <@${user.id}>.`));
    return true;
  }

  if (cmd === 'modlogs') {
    const user = interaction.options.getUser('user', true);
    await sendModLogsCard(interaction, user);
    return true;
  }

  if (cmd === 'case') {
    const caseId = interaction.options.getInteger('case_id', true);
    const c = DB.getModCase(gid, caseId);
    if (!c) {
      await replyV2(interaction, v2Notice(`${cross}   case not found.`), { ephemeral: true });
      return true;
    }
    await replyV2(interaction, buildActionCasePanel(cfg, c), { allowedMentions: { parse: [] } });
    return true;
  }

  if (cmd === 'reason') {
    const caseId = interaction.options.getInteger('case_id', true);
    const newReason = interaction.options.getString('reason', true);
    const proof = interaction.options.getAttachment('proof');
    const existing = DB.getModCase(gid, caseId);
    if (!existing) {
      await replyV2(interaction, v2Notice(`${cross}   case not found.`), { ephemeral: true });
      return true;
    }
    const patch = { reason: newReason };
    if (proof?.url) patch.proof_url = proof.url;
    const updated = DB.updateModCase(gid, caseId, patch);
    await editActionLogCase(interaction.guild, updated);
    await replyV2(interaction, v2Notice(`${check}   updated **case #${caseId}**.`));
    return true;
  }

  if (cmd === 'appeal') {
    const sub = interaction.options.getSubcommand(true);
    if (sub === 'toggle') {
      const caseId = interaction.options.getInteger('case_id', true);
      const allowed = interaction.options.getBoolean('allowed', true);
      const sendDm = interaction.options.getBoolean('send_dm') ?? false;
      const c = DB.getModCase(gid, caseId);
      if (!c) {
        await replyV2(interaction, v2Notice(`${cross}   case \`#${caseId}\` not found.`), { ephemeral: true });
        return true;
      }
      const updated = DB.updateModCase(gid, caseId, { appealable: allowed });
      await editActionLogCase(interaction.guild, updated);
      let dmNote = '';
      if (allowed && sendDm) {
        const sent = await sendPunishmentDm(interaction.guild, updated);
        dmNote = sent ? '  ·  dm sent with appeal button' : '  ·  could not dm user';
      }
      await replyV2(interaction, v2Notice(`${check}   appeals for **case #${caseId}** set to **${allowed ? 'enabled' : 'disabled'}**${dmNote}`));
      return true;
    }
    if (sub === 'accept' || sub === 'deny') {
      const appealId = interaction.options.getInteger('appeal_id', true);
      const note = interaction.options.getString('note') || null;
      await interaction.deferReply({ ephemeral: true });
      const res = await resolveAppealDecision(interaction.guild, interaction.user.id, appealId, sub === 'accept', note);
      if (!res.ok) {
        await replyV2(interaction, v2Notice(`${cross}   ${res.error}`), { ephemeral: true });
        return true;
      }
      await replyV2(interaction, v2Notice(
        `${sub === 'accept' ? check : cross}   appeal **#${appealId}** ${sub === 'accept' ? 'approved' : 'denied'}.`
      ), { ephemeral: true });
      return true;
    }
    if (sub === 'list') {
      const pending = DB.getPendingAppeals(gid);
      const body = pending.length
        ? pending.slice(0, 15).map(a => `**#${a.id}**  ·  case \`#${a.case_num}\` (${a.action})  ·  <@${a.user_id}>  ·  <t:${Math.floor(a.created_at / 1000)}:R>`).join('\n')
        : '*no pending appeals.*';
      await replyV2(interaction, v2ModPanel({
        title: `${getEmoji(cfg, 'modMail')}   **pending appeals**`,
        body,
        footer: `${pending.length} pending`,
        accentColor: getEmbedColor(cfg),
      }), { ephemeral: true, allowedMentions: { parse: [] } });
      return true;
    }
  }

  if (cmd === 'lock' || cmd === 'unlock') {
    const ch = interaction.options.getChannel('channel') || interaction.channel;
    const reasonStr = interaction.options.getString('reason') || 'No reason provided.';
    await interaction.deferReply();
    const panel = await executeChannelLock(interaction.guild, interaction.member, ch, cmd === 'lock', reasonStr);
    await replyV2(interaction, panel);
    return true;
  }

  if (cmd === 'hide' || cmd === 'unhide') {
    const ch = interaction.options.getChannel('channel') || interaction.channel;
    const reasonStr = interaction.options.getString('reason') || 'No reason provided.';
    const hideFlag = cmd === 'hide';
    await interaction.deferReply();
    const panel = await executeChannelVisibility(interaction.guild, interaction.member, ch, hideFlag, reasonStr);
    if (hideFlag) {
      const sent = await replyV2(interaction, panel, { fetchReply: true });
      saveHideMessages(gid, ch.id, {
        msgChannelId: interaction.channel.id,
        hideCmdMsgId: null,
        hideReplyMsgId: sent?.id || null,
      });
    } else {
      await cleanupHideMessages(interaction.guild, ch.id);
      await replyV2(interaction, panel);
      setTimeout(() => interaction.deleteReply().catch(() => {}), 2000);
    }
    return true;
  }

  if (cmd === 'slowmode') {
    const ch = interaction.options.getChannel('channel') || interaction.channel;
    const raw = interaction.options.getString('duration', true).trim().toLowerCase();
    const sec = (raw === 'off' || raw === '0') ? 0 : Math.floor((parseDuration(raw) || 0) / 1000);
    if (raw !== 'off' && raw !== '0' && (sec <= 0 || sec > 21600)) {
      await replyV2(interaction, v2Notice(`${cross}   slowmode must be \`off\` or between \`1s\` and \`6h\`.`), { ephemeral: true });
      return true;
    }
    await ch.setRateLimitPerUser(sec, `Slowmode by ${interaction.user.tag}`).catch(() => {});
    await replyV2(interaction, v2Notice(`${check}   slowmode set to **${sec ? `${sec}s` : 'off'}** in <#${ch.id}>.`));
    return true;
  }

  if (cmd === 'add') {
    const targetUser = interaction.options.getUser('user', true);
    const ch = interaction.options.getChannel('channel') || interaction.channel;
    await interaction.deferReply();
    const res = await executeChannelAdd(interaction.guild, interaction.member, ch, targetUser);
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
    return true;
  }

  if (cmd === 'purge') {
    const amount = interaction.options.getInteger('amount', true);
    const user = interaction.options.getUser('user');
    const botsOnly = interaction.options.getBoolean('bots_only') ?? false;
    const contains = interaction.options.getString('contains');
    const hasFilter = interaction.options.getString('has');
    await interaction.deferReply({ ephemeral: true });
    const res = await executePurge(interaction.guild, interaction.member, interaction.channel, amount, {
      user, botsOnly, contains, hasFilter,
    });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { ephemeral: true });
    return true;
  }

  if (cmd === 'massban') {
    const usersRaw = interaction.options.getString('users', true);
    const reasonStr = interaction.options.getString('reason') || 'Mass ban';
    const delSec = interaction.options.getInteger('delete_messages') ?? 0;
    const dmUsers = interaction.options.getBoolean('dm_users') ?? true;
    await interaction.deferReply();
    const res = await prem.executeMassBan(interaction.guild, interaction.member, {
      rawTargets: usersRaw, deleteSeconds: delSec, reason: reasonStr, dmUsers,
    });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
    return true;
  }

  if (cmd === 'masskick') {
    const usersRaw = interaction.options.getString('users', true);
    const reasonStr = interaction.options.getString('reason') || 'Mass kick';
    const dmUsers = interaction.options.getBoolean('dm_users') ?? true;
    await interaction.deferReply();
    const res = await prem.executeMassKick(interaction.guild, interaction.member, {
      rawTargets: usersRaw, reason: reasonStr, dmUsers,
    });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
    return true;
  }

  if (cmd === 'hardban') {
    const sub = interaction.options.getSubcommand(true);
    if (sub === 'list') {
      const ids = Array.isArray(cfg?.mod_hardban_ids) ? cfg.mod_hardban_ids : [];
      const body = ids.length ? ids.map(id => `· <@${id}>  *(\`${id}\`)*`).join('\n') : '*no hardbanned users.*';
      await replyV2(interaction, v2ModPanel({
        title: `${getEmoji(cfg, 'modBan')}   **hardban list**`,
        body,
        footer: `${ids.length} hardbanned user(s)`,
        accentColor: getEmbedColor(cfg),
      }), { ephemeral: true, allowedMentions: { parse: [] } });
      return true;
    }
    if (sub === 'remove') {
      const uid = interaction.options.getString('user_id', true).trim().replace(/[<@!>]/g, '');
      const reasonStr = interaction.options.getString('reason') || 'Hardban lifted';
      await interaction.deferReply();
      const res = await prem.executeUnhardban(interaction.guild, interaction.member, { userId: uid, reason: reasonStr });
      await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
      return true;
    }
    const user = interaction.options.getUser('user', true);
    if (await isTargetImmune(interaction.guild, user.id, cfg)) { await replyImmuneBlocked(interaction, cfg); return true; }
    const reasonStr = interaction.options.getString('reason') || 'Hardbanned by Admin';
    await interaction.deferReply();
    const res = await prem.executeHardban(interaction.guild, interaction.member, { targetUser: user, reason: reasonStr });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
    return true;
  }

  if (cmd === 'unbanall') {
    const panel = prem.buildConfirmActionPanel(interaction.guild, cfg, {
      kind: 'unbanall',
      userId: interaction.user.id,
      detail: 'click **confirm** to unban all regular banned users (hardbanned users stay protected).',
    });
    await replyV2(interaction, panel, { ephemeral: true, allowedMentions: { parse: [] } });
    return true;
  }

  if (cmd === 'jail' || cmd === 'unjail') {
    const user = interaction.options.getUser('user', true);
    const targetMember = await interaction.guild.members.fetch(user.id).catch(() => null);
    if (!targetMember) {
      await replyV2(interaction, v2Notice(`${cross}   that user is not in this server.`), { ephemeral: true });
      return true;
    }
    if (await isTargetImmune(interaction.guild, targetMember, cfg)) { await replyImmuneBlocked(interaction, cfg); return true; }
    const reasonStr = interaction.options.getString('reason') || (cmd === 'jail' ? 'No reason provided.' : 'Unjailed by moderator');

    if (cmd === 'jail') {
      const durStr = interaction.options.getString('duration');
      const durationMs = durStr ? parseDuration(durStr) : null;
      if (durStr && !durationMs) {
        await replyV2(interaction, v2Notice(`${cross}   invalid duration — examples: \`30m\`, \`1h\`, \`1d\`.`), { ephemeral: true });
        return true;
      }
      const appealOpt = interaction.options.getBoolean('appeal');
      await interaction.deferReply();
      const res = await prem.executeJail(interaction.guild, interaction.member, {
        targetMember, durationMs, reason: reasonStr, appeal: appealOpt,
      });
      await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
      return true;
    }

    await interaction.deferReply();
    const res = await prem.executeUnjail(interaction.guild, interaction.member, { targetMember, reason: reasonStr });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
    return true;
  }

  if (cmd === 'strip') {
    const user = interaction.options.getUser('user', true);
    const targetMember = await interaction.guild.members.fetch(user.id).catch(() => null);
    if (!targetMember) {
      await replyV2(interaction, v2Notice(`${cross}   that user is not in this server.`), { ephemeral: true });
      return true;
    }
    if (await isTargetImmune(interaction.guild, targetMember, cfg)) { await replyImmuneBlocked(interaction, cfg); return true; }
    const reasonStr = interaction.options.getString('reason') || 'Staff roles stripped';
    await interaction.deferReply();
    const res = await prem.executeStrip(interaction.guild, interaction.member, { targetMember, reason: reasonStr });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
    return true;
  }

  if (cmd === 'nuke') {
    const ch = interaction.options.getChannel('channel') || interaction.channel;
    const panel = prem.buildConfirmActionPanel(interaction.guild, cfg, {
      kind: 'nuke',
      userId: interaction.user.id,
      channelId: ch.id,
      detail: `this will **clone and delete** <#${ch.id}> to wipe all message history.`,
    });
    await replyV2(interaction, panel, { ephemeral: true, allowedMentions: { parse: [] } });
    return true;
  }

  if (cmd === 'lockdown') {
    const act = interaction.options.getString('action', true);
    const reasonStr = interaction.options.getString('reason') || null;
    await interaction.deferReply();
    const res = await prem.executeLockdown(interaction.guild, interaction.member, act === 'start', reasonStr);
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
    return true;
  }

  if (cmd === 'forcenick') {
    const user = interaction.options.getUser('user', true);
    const targetMember = await interaction.guild.members.fetch(user.id).catch(() => null);
    if (!targetMember) {
      await replyV2(interaction, v2Notice(`${cross}   that user is not in this server.`), { ephemeral: true });
      return true;
    }
    if (await isTargetImmune(interaction.guild, targetMember, cfg)) { await replyImmuneBlocked(interaction, cfg); return true; }
    const nickname = interaction.options.getString('nickname', true);
    const reasonStr = interaction.options.getString('reason') || 'No reason provided.';
    await interaction.deferReply();
    const res = await prem.executeForceNick(interaction.guild, interaction.member, {
      targetMember, nickname, reason: reasonStr,
    });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
    return true;
  }

  if (['imute', 'iunmute', 'rmute', 'runmute'].includes(cmd)) {
    const user = interaction.options.getUser('user', true);
    const targetMember = await interaction.guild.members.fetch(user.id).catch(() => null);
    if (!targetMember) {
      await replyV2(interaction, v2Notice(`${cross}   that user is not in this server.`), { ephemeral: true });
      return true;
    }
    if (await isTargetImmune(interaction.guild, targetMember, cfg)) { await replyImmuneBlocked(interaction, cfg); return true; }
    const restrict = cmd === 'imute' || cmd === 'rmute';
    const kind = cmd.startsWith('i') ? 'imute' : 'rmute';
    const durStr = restrict ? interaction.options.getString('duration') : null;
    const durationMs = durStr ? parseDuration(durStr) : null;
    if (durStr && !durationMs) {
      await replyV2(interaction, v2Notice(`${cross}   invalid duration — examples: \`1h\`, \`1d\`.`), { ephemeral: true });
      return true;
    }
    const reasonStr = interaction.options.getString('reason') || 'No reason provided.';
    await interaction.deferReply();
    const res = await prem.executeMediaRestrict(interaction.guild, interaction.member, {
      targetMember, kind, restrict, durationMs, reason: reasonStr,
    });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
    return true;
  }

  if (cmd === 'nick') {
    const user = interaction.options.getUser('user', true);
    const targetMember = await interaction.guild.members.fetch(user.id).catch(() => null);
    if (!targetMember) {
      await replyV2(interaction, v2Notice(`${cross}   that user is not in this server.`), { ephemeral: true });
      return true;
    }
    if (await isTargetImmune(interaction.guild, targetMember, cfg)) {
      await replyImmuneBlocked(interaction, cfg);
      return true;
    }
    const h = checkHierarchy(interaction.guild, interaction.member, targetMember);
    if (!h.ok) {
      await replyV2(interaction, v2Notice(`${cross}   ${h.reason}`), { ephemeral: true });
      return true;
    }
    const newNick = interaction.options.getString('nickname')?.trim() || null;
    await targetMember.setNickname(newNick, `Changed by ${interaction.user.tag}`);
    await replyV2(interaction, v2Notice(
      newNick
        ? `${check}   changed <@${user.id}>'s nickname to \`${newNick}\`.`
        : `${check}   reset <@${user.id}>'s nickname.`
    ), { allowedMentions: { parse: [] } });
    return true;
  }

  if (cmd === 'temprole') {
    const sub = interaction.options.getSubcommand(true);

    if (sub === 'list') {
      const userOpt = interaction.options.getUser('user');
      const roleOpt = interaction.options.getRole('role');
      await replyV2(interaction, buildTempRoleListPanel(interaction.guild, {
        filterUserId: userOpt?.id || null,
        filterRoleId: roleOpt?.id || null,
      }), { allowedMentions: { parse: [] } });
      return true;
    }

    const role = interaction.options.getRole('role', true);
    const singleUser = interaction.options.getUser('user');
    const multiRaw = interaction.options.getString('users') || '';
    const reasonStr = interaction.options.getString('reason') || 'No reason provided.';

    const ids = [];
    if (singleUser) ids.push(singleUser.id);
    for (const m of multiRaw.matchAll(/<@!?(\d{17,20})>|(?<!\d)(\d{17,20})(?!\d)/g)) {
      ids.push(m[1] || m[2]);
    }
    const targetIds = [...new Set(ids)];
    if (!targetIds.length) {
      await replyV2(interaction, v2Notice(`${cross}   select a \`user\` or enter one or more mentions/IDs in \`users\`.`), { ephemeral: true });
      return true;
    }

    if (sub === 'remove') {
      await interaction.deferReply();
      const res = await executeTempRoleRemove(interaction.guild, interaction.member, {
        role, targetIds, reason: reasonStr,
      });
      await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
      return true;
    }

    const durStr = interaction.options.getString('duration', true);
    const durationMs = parseDuration(durStr);
    if (!durationMs) {
      await replyV2(interaction, v2Notice(`${cross}   invalid duration — examples: \`30m\`, \`12h\`, \`24h\`, \`7d\`.`), { ephemeral: true });
      return true;
    }

    await interaction.deferReply();
    const res = await executeTempRoleAdd(interaction.guild, interaction.member, {
      role, durationMs, targetIds, reason: reasonStr,
    });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`${cross}   ${res.error}`), { allowedMentions: { parse: [] } });
    return true;
  }

  return false;
}

module.exports = {
  attachModAndLogSetupGroups,
  handleSetupModAndLogsSlash,
  buildModSlashCommands,
  handleModSlash,
};
