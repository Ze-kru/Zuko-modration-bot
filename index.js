'use strict';
require('dotenv').config();

const { Client, GatewayIntentBits, Partials, Events, AuditLogEvent, Options, version: djsVersion } = require('discord.js');
const DB = require('./db');
const { BOT_NAME, PREFIX, OWNER_ID } = require('./src/constants');
const { logInfo, logWarn, logError } = require('./src/logger');
const { applyBotPresence, getEmoji, getPrefix } = require('./src/utils');
const { v2Notice, replyV2 } = require('./src/v2');
const { reconcileAllModTimers, enforceActiveMuteOnJoin, startModSweeper } = require('./src/features/moderation');
const { enforceJailAndForcedNickOnJoin, enforceForcedNickOnUpdate } = require('./src/features/modPremium');
const {
  recordAntiNukeEvent, snapshotChannel, snapshotRole, channelOverwritesDiffer,
} = require('./src/features/antiNuke');
const { handleMemberJoinAntiRaid } = require('./src/features/antiRaid');
const { processAutoFilterMessage } = require('./src/features/filters');
const {
  startTicketSweeper, handleTicketMemberRemove, touchTicketActivity,
} = require('./src/features/tickets');
const { startTicketWebServer, stopTicketWebServer } = require('./src/features/ticketWeb');
const {
  handleGuildMemberAdd, handleGuildMemberUpdate, handleGuildMemberRemove,
  applyJoinRoles, handleJoinRoleMemberUpdate,
} = require('./src/features/welcome');
const { recordLiveUserMessage } = require('./src/features/messages');
const {
  syncGuildLevelsFromMessageStats, processLevelMessage,
  handleVoiceStateForLeveling, startVoiceLevelTicker,
} = require('./src/features/leveling');
const {
  logMessageDelete, logMessageUpdate, logMessageDeleteBulk,
  logMemberRoleUpdate, logMemberJoin, logMemberLeave, logVoiceStateUpdate,
  logChannelCreate, logChannelDelete, logChannelUpdate, logRoleChange, logInviteEvent,
  handleGuildBanAdd, handleGuildBanRemove,
} = require('./src/features/logging');
const { syncApplicationEmojis, registerSlashCommands, handleSlashInteraction } = require('./src/commands/slash');
const { handlePrefixCommand } = require('./src/commands/prefix');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildInvites,
  ],
  partials: [
    Partials.Message,
    Partials.Channel,
    Partials.GuildMember,
    Partials.User,
  ],
  makeCache: Options.cacheWithLimits({
    ...Options.DefaultMakeCacheSettings,
    MessageManager: 1000,
  }),
});

const dbSummary = DB.getDbSummary();
logInfo('BOOT', `Starting ${BOT_NAME} (Node ${process.version}, discord.js v${djsVersion})`);
logInfo(
  'DB',
  `Loaded data.json (guilds=${dbSummary.guilds}, cases=${dbSummary.cases}, jailed=${dbSummary.jailed})`
);
logInfo('CONFIG', `Prefix="${PREFIX}" | OWNER_ID=${OWNER_ID ? 'set' : 'not set'}`);

process.on('unhandledRejection', (reason) => {
  logError('PROCESS', 'Unhandled promise rejection', reason instanceof Error ? reason : new Error(String(reason)));
});
process.on('uncaughtException', (err) => {
  logError('PROCESS', 'Uncaught exception', err);
});
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    logInfo('SHUTDOWN', `Received ${sig} — flushing database and closing Discord client...`);
    try { DB.flushSave(); } catch (_) {}
    stopTicketWebServer().catch(() => {});
    try { client.destroy(); } catch (_) {}
    process.exit(0);
  });
}

client.on('error', (err) => logError('GATEWAY', 'Discord client error', err));
client.on('warn', (msg) => logWarn('GATEWAY', msg));
client.on('shardError', (err, shardId) => logError('SHARD', `Shard ${shardId} error`, err));
client.on('shardDisconnect', (evt, shardId) => logWarn('SHARD', `Shard ${shardId} disconnected (code=${evt?.code ?? 'unknown'})`));
client.on('shardReconnecting', (shardId) => logInfo('SHARD', `Shard ${shardId} reconnecting...`));
client.on('shardResume', (shardId, replayed) => logInfo('SHARD', `Shard ${shardId} resumed (replayed ${replayed} events)`));

client.once(Events.ClientReady, async () => {
  logInfo('READY', `${BOT_NAME} online -> ${client.user.tag} (id=${client.user.id}, guilds=${client.guilds.cache.size})`);

  const emojiRes = await syncApplicationEmojis(client);
  logInfo('EMOJIS', `Bound ${emojiRes.bound}/${emojiRes.total} application emojis`);

  await registerSlashCommands(client);

  await reconcileAllModTimers(client).catch(err =>
    logError('MOD', 'Timer reconcile failed', err)
  );
  startModSweeper(client);
  startVoiceLevelTicker(client);
  startTicketSweeper(client);
  startTicketWebServer(client).catch(err => logError('WEB', 'Web server failed to start', err));
  DB.pruneWelcomeSent();

  const pres = applyBotPresence(client, DB.getBotPresence());
  logInfo('PRESENCE', `Applied status="${pres?.status || 'dnd'}" activity="${pres?.activity_type || 'none'}"${pres?.activity_text ? ` text="${pres.activity_text}"` : ''}`);

  for (const guild of client.guilds.cache.values()) {
    guild.members.fetch().catch(() => {});
    try { syncGuildLevelsFromMessageStats(guild.id); } catch (_) {}
  }
});

client.on('guildMemberAdd', async (member) => {
  logInfo('MEMBER', `${member.user?.tag || member.id} joined ${member.guild?.name || member.guild?.id}`);
  const raidRes = await handleMemberJoinAntiRaid(member).catch(err => {
    logError('ANTIRAID', 'Join check failed', err);
    return { blocked: false };
  });
  if (raidRes?.blocked) return;
  enforceActiveMuteOnJoin(member).catch(err => logError('MOD', 'Mute rejoin check failed', err));
  enforceJailAndForcedNickOnJoin(member).catch(err => logError('MOD', 'Jail/nick rejoin check failed', err));
  applyJoinRoles(member).catch(err => logError('JOINROLE', 'Join role assignment failed', err));
  handleGuildMemberAdd(member);
  logMemberJoin(member).catch(() => {});
});

client.on('guildMemberUpdate', (oldMember, newMember) => {
  enforceForcedNickOnUpdate(oldMember, newMember).catch(() => {});
  handleJoinRoleMemberUpdate(oldMember, newMember);
  handleGuildMemberUpdate(oldMember, newMember);
  logMemberRoleUpdate(oldMember, newMember).catch(() => {});
});

client.on('guildMemberRemove', (member) => {
  handleGuildMemberRemove(member).catch(err => console.error('[Welcome] remove error:', err.message));
  handleTicketMemberRemove(member).catch(() => {});
  logMemberLeave(member).catch(() => {});
  recordAntiNukeEvent(member.guild, {
    kind: 'masskick',
    auditType: AuditLogEvent.MemberKick,
    targetId: member.id,
    targetLabel: member.user?.tag || member.id,
  }).catch(() => {});
});

client.on('voiceStateUpdate', (oldState, newState) => {
  handleVoiceStateForLeveling(client, oldState, newState);
  logVoiceStateUpdate(oldState, newState).catch(() => {});
});

client.on('messageDelete', (message) => {
  logMessageDelete(message).catch(() => {});
});

client.on('messageDeleteBulk', (messages, channel) => {
  logMessageDeleteBulk(messages, channel).catch(() => {});
});

client.on('messageUpdate', async (oldMessage, newMessage) => {
  if (newMessage?.partial) {
    newMessage = await newMessage.fetch().catch(() => newMessage);
  }
  if (newMessage?.guild && !newMessage.author?.bot) {
    const fRes = await processAutoFilterMessage(newMessage, true).catch(() => ({ deleted: false }));
    if (fRes?.deleted) return;
  }
  logMessageUpdate(oldMessage, newMessage).catch(() => {});
});

client.on('channelCreate', (channel) => {
  logChannelCreate(channel).catch(() => {});
  if (channel.guild) {
    recordAntiNukeEvent(channel.guild, {
      kind: 'chcreate',
      auditType: AuditLogEvent.ChannelCreate,
      targetId: channel.id,
      targetLabel: `#${channel.name}`,
      snapshot: { channelId: channel.id },
    }).catch(() => {});
  }
});

client.on('channelDelete', (channel) => {
  const snap = snapshotChannel(channel);
  logChannelDelete(channel).catch(() => {});
  if (channel.guild) {
    recordAntiNukeEvent(channel.guild, {
      kind: 'chdel',
      auditType: AuditLogEvent.ChannelDelete,
      targetId: channel.id,
      targetLabel: `#${channel.name}`,
      snapshot: snap,
    }).catch(() => {});
  }
});

client.on('channelUpdate', (oldCh, newCh) => {
  logChannelUpdate(oldCh, newCh).catch(() => {});
  if (newCh?.guild && (oldCh?.name !== newCh.name || channelOverwritesDiffer(oldCh, newCh))) {
    recordAntiNukeEvent(newCh.guild, {
      kind: 'chupdate',
      auditType: AuditLogEvent.ChannelUpdate,
      targetId: newCh.id,
      targetLabel: `#${newCh.name}`,
      snapshot: { channelId: newCh.id, oldData: snapshotChannel(oldCh) },
    }).catch(() => {});
  }
});

client.on('roleCreate', (role) => {
  logRoleChange(role.guild, 'create', role).catch(() => {});
  if (role.guild && !role.managed) {
    recordAntiNukeEvent(role.guild, {
      kind: 'rolecreate',
      auditType: AuditLogEvent.RoleCreate,
      targetId: role.id,
      targetLabel: `@${role.name}`,
      snapshot: { roleId: role.id },
    }).catch(() => {});
  }
});

client.on('roleDelete', (role) => {
  const snap = snapshotRole(role);
  logRoleChange(role.guild, 'delete', role).catch(() => {});
  recordAntiNukeEvent(role.guild, {
    kind: 'roledel',
    auditType: AuditLogEvent.RoleDelete,
    targetId: role.id,
    targetLabel: `@${role.name}`,
    snapshot: snap,
  }).catch(() => {});
});

client.on('roleUpdate', (oldRole, newRole) => {
  logRoleChange(newRole.guild, 'update', newRole, oldRole).catch(() => {});
  if (newRole?.guild && !newRole.managed && (oldRole?.name !== newRole.name || !oldRole?.permissions?.equals?.(newRole.permissions))) {
    recordAntiNukeEvent(newRole.guild, {
      kind: 'roleupdate',
      auditType: AuditLogEvent.RoleUpdate,
      targetId: newRole.id,
      targetLabel: `@${newRole.name}`,
      snapshot: { roleId: newRole.id, oldData: snapshotRole(oldRole) },
    }).catch(() => {});
  }
});

client.on('inviteCreate', (invite) => {
  logInviteEvent(invite, true).catch(() => {});
});

client.on('inviteDelete', (invite) => {
  logInviteEvent(invite, false).catch(() => {});
});

client.on('guildBanAdd', (ban) => {
  handleGuildBanAdd(ban).catch(() => {});
  recordAntiNukeEvent(ban.guild, {
    kind: 'massban',
    auditType: AuditLogEvent.MemberBanAdd,
    targetId: ban.user?.id,
    targetLabel: ban.user?.tag || ban.user?.id,
  }).catch(() => {});
});

client.on('guildBanRemove', (ban) => {
  handleGuildBanRemove(ban).catch(() => {});
});

client.on('interactionCreate', async (interaction) => {
  await handleSlashInteraction(client, interaction).catch(err =>
    console.error('[Interaction] Error:', err)
  );
});

client.on('messageCreate', async (message) => {
  if (!message.guild) return;

  const gid = message.guild.id;
  const cfg = DB.getConfig(gid);

  if (!message.system && !message.author?.bot && message.author?.id) {
    const fRes = await processAutoFilterMessage(message, false).catch(err => {
      logError('FILTER', 'Filter check failed', err);
      return { deleted: false };
    });
    if (fRes?.deleted) return;
  }

  if (!message.system && !message.author?.bot && message.author?.id) {
    touchTicketActivity(message);
    recordLiveUserMessage(gid, message.author.id, message.createdTimestamp || Date.now());
    void processLevelMessage(client, message, cfg).catch(err =>
      console.error('[Leveling] message error:', err.message)
    );
  }

  if (!message.author?.bot && message.content) {
    const px = getPrefix(cfg);
    if (message.content.startsWith(px)) {
      await handlePrefixCommand(client, message, cfg).catch(err =>
        console.error('[Prefix] Error:', err)
      );
      return;
    }

    if (client.user?.id) {
      const mentionMatch = message.content.match(new RegExp(`^<@!?${client.user.id}>(?:\\s*,|\\s*:|\\s+|$)([\\s\\S]*)$`));
      if (mentionMatch) {
        const after = String(mentionMatch[1] || '').trim();
        if (!after) {
          const sp = getEmoji(cfg, 'sparkle');
          await replyV2(message, v2Notice(
            `${sp}   prefix is \`${px}\`  ·  try \`/help\` or \`@${BOT_NAME} help\``
          ), { allowedMentions: { parse: [] } }).catch(() => {});
          return;
        }
        await handlePrefixCommand(client, message, cfg, after).catch(err =>
          console.error('[Prefix Mention] Error:', err)
        );
      }
    }
  }
});

if (!process.env.BOT_TOKEN) {
  logError('AUTH', 'BOT_TOKEN missing in environment / .env — add BOT_TOKEN and OWNER_ID before starting Zuko.');
  process.exit(1);
}

logInfo('GATEWAY', 'Logging in to Discord...');
client.login(process.env.BOT_TOKEN).catch(err => {
  logError('AUTH', 'Discord login failed', err);
  process.exit(1);
});
