'use strict';
require('dotenv').config();

const { Client, GatewayIntentBits, Partials, Options } = require('discord.js');
const DB = require('./db');
const { BOT_NAME, PREFIX } = require('./src/constants');
const { applyBotPresence } = require('./src/utils');
const { reconcileAllModTimers, enforceActiveMuteOnJoin, startModSweeper } = require('./src/features/moderation');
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

client.once('ready', async () => {
  console.log(`✓ ${BOT_NAME} online → ${client.user.tag}`);

  const emojiRes = await syncApplicationEmojis(client);
  console.log(`[Emojis] Bound ${emojiRes.bound}/${emojiRes.total} application emojis`);

  await registerSlashCommands(client);

  await reconcileAllModTimers(client).catch(err =>
    console.error('[Mod] reconcile error:', err.message)
  );
  startModSweeper(client);
  startVoiceLevelTicker(client);
  DB.pruneWelcomeSent();

  applyBotPresence(client, DB.getBotPresence());

  for (const guild of client.guilds.cache.values()) {
    guild.members.fetch().catch(() => {});
    try { syncGuildLevelsFromMessageStats(guild.id); } catch (_) {}
  }
});

client.on('guildMemberAdd', (member) => {
  enforceActiveMuteOnJoin(member).catch(err => console.error('[Mod] Mute rejoin error:', err.message));
  applyJoinRoles(member).catch(err => console.error('[JoinRole] Join error:', err.message));
  handleGuildMemberAdd(member);
  logMemberJoin(member).catch(() => {});
});

client.on('guildMemberUpdate', (oldMember, newMember) => {
  handleJoinRoleMemberUpdate(oldMember, newMember);
  handleGuildMemberUpdate(oldMember, newMember);
  logMemberRoleUpdate(oldMember, newMember).catch(() => {});
});

client.on('guildMemberRemove', (member) => {
  handleGuildMemberRemove(member).catch(err => console.error('[Welcome] remove error:', err.message));
  logMemberLeave(member).catch(() => {});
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

client.on('messageUpdate', (oldMessage, newMessage) => {
  logMessageUpdate(oldMessage, newMessage).catch(() => {});
});

client.on('channelCreate', (channel) => {
  logChannelCreate(channel).catch(() => {});
});

client.on('channelDelete', (channel) => {
  logChannelDelete(channel).catch(() => {});
});

client.on('channelUpdate', (oldCh, newCh) => {
  logChannelUpdate(oldCh, newCh).catch(() => {});
});

client.on('roleCreate', (role) => {
  logRoleChange(role.guild, 'create', role).catch(() => {});
});

client.on('roleDelete', (role) => {
  logRoleChange(role.guild, 'delete', role).catch(() => {});
});

client.on('roleUpdate', (oldRole, newRole) => {
  logRoleChange(newRole.guild, 'update', newRole, oldRole).catch(() => {});
});

client.on('inviteCreate', (invite) => {
  logInviteEvent(invite, true).catch(() => {});
});

client.on('inviteDelete', (invite) => {
  logInviteEvent(invite, false).catch(() => {});
});

client.on('guildBanAdd', (ban) => {
  handleGuildBanAdd(ban).catch(() => {});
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
    recordLiveUserMessage(gid, message.author.id, message.createdTimestamp || Date.now());
    void processLevelMessage(client, message, cfg).catch(err =>
      console.error('[Leveling] message error:', err.message)
    );
  }

  if (!message.author?.bot && message.content?.startsWith(PREFIX)) {
    await handlePrefixCommand(client, message, cfg).catch(err =>
      console.error('[Prefix] Error:', err)
    );
  }
});

if (!process.env.BOT_TOKEN) {
  console.error('✕ BOT_TOKEN missing in .env — add BOT_TOKEN and OWNER_ID before starting Zuko.');
  process.exit(1);
}

client.login(process.env.BOT_TOKEN).catch(err => {
  console.error('✕ Login failed:', err.message);
  process.exit(1);
});
