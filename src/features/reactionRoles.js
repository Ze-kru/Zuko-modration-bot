'use strict';

const { StringSelectMenuBuilder } = require('discord.js');
const DB = require('../../db');
const { logInfo, logWarn, logError } = require('../logger');
const { getEmoji, getEmbedColor, parseEmojiObject, hasCommandAccess } = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Panel, v2Notice, v2Payload, replyV2,
} = require('../v2');
const { replyNoModPerms } = require('./moderation');

function normalizePanelKey(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function parseReactionEmojiInput(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const customMatch = s.match(/^<(a)?:([a-zA-Z0-9_]+):(\d{17,20})>$/);
  if (customMatch) {
    return {
      key: customMatch[3],
      raw: s,
      reactValue: `${customMatch[2]}:${customMatch[3]}`,
    };
  }
  const idOnly = s.match(/^(\d{17,20})$/);
  if (idOnly) {
    return { key: idOnly[1], raw: s, reactValue: idOnly[1] };
  }
  return { key: s, raw: s, reactValue: s };
}

function reactionEmojiKey(emoji) {
  if (!emoji) return '';
  return emoji.id ? String(emoji.id) : String(emoji.name || '');
}

async function resolveTargetMessage(guild, rawTarget, fallbackChannel) {
  const input = String(rawTarget || '').trim();
  const urlMatch = input.match(/discord\.com\/channels\/(\d+)\/(\d+)\/(\d+)/i);

  let channel = fallbackChannel;
  let messageId = input;

  if (urlMatch) {
    if (urlMatch[1] !== guild.id) {
      return { error: 'message link belongs to another server.' };
    }
    channel = guild.channels.cache.get(urlMatch[2])
      || await guild.channels.fetch(urlMatch[2]).catch(() => null);
    messageId = urlMatch[3];
  } else if (!/^\d{17,20}$/.test(messageId)) {
    return { error: 'provide a valid Discord message ID or message link.' };
  }

  if (!channel?.isTextBased?.()) {
    return { error: 'target channel not found or is not text-based.' };
  }

  const msg = await channel.messages.fetch(messageId).catch(() => null);
  if (!msg) {
    return { error: `could not find message \`${messageId}\` in <#${channel.id}> — pick the right \`channel\` option or paste the full message link.` };
  }
  return { channel, message: msg };
}

function canManageTargetRole(guild, role) {
  if (!role || role.id === guild.id || role.managed) {
    return { ok: false, error: 'pick a regular assignable role (not `@everyone` or an integration/bot role).' };
  }
  const me = guild.members.me;
  if (!me?.permissions?.has?.('ManageRoles')) {
    return { ok: false, error: 'I need the **Manage Roles** permission.' };
  }
  const botHighest = me.roles?.highest?.position ?? 0;
  if (role.position >= botHighest) {
    return { ok: false, error: `move my highest role **above** <@&${role.id}> in Server Settings → Roles first.` };
  }
  return { ok: true };
}

async function applyRoleDelta(member, addIds = [], removeIds = [], reason = 'Zuko reaction roles') {
  const guild = member?.guild;
  if (!guild) return { added: [], removed: [] };
  const me = guild.members.me || await guild.members.fetchMe().catch(() => null);
  if (!me?.permissions?.has?.('ManageRoles')) return { added: [], removed: [] };

  const maxPos = me.roles?.highest?.position ?? 0;
  const filterAssignable = async (ids) => {
    const out = [];
    for (const rid of ids) {
      const role = guild.roles.cache.get(rid) || await guild.roles.fetch(rid).catch(() => null);
      if (!role || role.id === guild.id || role.managed || role.position >= maxPos) continue;
      out.push(role.id);
    }
    return out;
  };

  const validAdd = (await filterAssignable(addIds)).filter(id => !member.roles.cache.has(id));
  const validRem = (await filterAssignable(removeIds)).filter(id => member.roles.cache.has(id));

  const added = [];
  const removed = [];
  if (validRem.length) {
    const ok = await member.roles.remove(validRem, reason).then(() => true).catch(() => false);
    if (ok) removed.push(...validRem);
  }
  if (validAdd.length) {
    const ok = await member.roles.add(validAdd, reason).then(() => true).catch(err => {
      logWarn('RR', `Role add failed for ${member.id}: ${err.message}`);
      return false;
    });
    if (ok) added.push(...validAdd);
  }
  return { added, removed };
}

// ── Classic Emoji Reaction Roles ─────────────────────────────────
async function handleReactionAdd(reaction, user) {
  if (!user || user.bot) return;
  if (reaction.partial) {
    try { await reaction.fetch(); } catch { return; }
  }
  if (user.partial) {
    try { await user.fetch(); } catch { return; }
  }
  const msg = reaction.message;
  const guild = msg?.guild;
  if (!guild) return;

  const record = DB.getReactionRoleMessage(guild.id, msg.id);
  if (!record || !Array.isArray(record.bindings) || !record.bindings.length) return;

  const eKey = reactionEmojiKey(reaction.emoji);
  const binding = record.bindings.find(b => b.emoji_key === eKey);
  if (!binding) return;

  const member = await guild.members.fetch(user.id).catch(() => null);
  if (!member) return;

  const removeIds = [];
  if (record.mode === 'unique') {
    for (const b of record.bindings) {
      if (b.role_id !== binding.role_id && member.roles.cache.has(b.role_id)) {
        removeIds.push(b.role_id);
      }
      if (b.emoji_key !== eKey) {
        const otherReaction = msg.reactions.cache.find(r => reactionEmojiKey(r.emoji) === b.emoji_key);
        if (otherReaction) otherReaction.users.remove(user.id).catch(() => {});
      }
    }
  }

  await applyRoleDelta(member, [binding.role_id], removeIds, 'Zuko emoji reaction role');
  logInfo('RR', `${member.user?.tag || member.id} reacted ${binding.emoji_raw} (+role ${binding.role_id}) in ${guild.name}`);
}

async function handleReactionRemove(reaction, user) {
  if (!user || user.bot) return;
  if (reaction.partial) {
    try { await reaction.fetch(); } catch { return; }
  }
  const msg = reaction.message;
  const guild = msg?.guild;
  if (!guild) return;

  const record = DB.getReactionRoleMessage(guild.id, msg.id);
  if (!record || record.mode === 'verify' || !Array.isArray(record.bindings)) return;

  const eKey = reactionEmojiKey(reaction.emoji);
  const binding = record.bindings.find(b => b.emoji_key === eKey);
  if (!binding) return;

  const member = await guild.members.fetch(user.id).catch(() => null);
  if (!member) return;

  await applyRoleDelta(member, [], [binding.role_id], 'Zuko emoji reaction role removed');
  logInfo('RR', `${member.user?.tag || member.id} unreacted ${binding.emoji_raw} (-role ${binding.role_id}) in ${guild.name}`);
}

// ── Plain Components V2 Button / Select Role Panels ───────────────
function buildRolePanelComponents(guild, cfg, panel) {
  const hd = getEmoji(cfg, 'heartDot');
  const sp = getEmoji(cfg, 'sparkle');
  const items = Array.isArray(panel.roles) ? panel.roles : [];

  const innerRows = [];
  if (items.length) {
    if (panel.style === 'select') {
      const maxVals = panel.mode === 'unique' ? 1 : Math.min(items.length, 25);
      const menu = new StringSelectMenuBuilder()
        .setCustomId(`rr:sel:${panel.key}`)
        .setPlaceholder(panel.mode === 'unique' ? 'choose 1 role...' : 'select your roles...')
        .setMinValues(0)
        .setMaxValues(maxVals)
        .addOptions(
          items.slice(0, 25).map(item => {
            const opt = {
              label: String(item.label || guild.roles.cache.get(item.role_id)?.name || 'Role').slice(0, 100),
              value: item.role_id,
            };
            const em = item.emoji ? parseEmojiObject(item.emoji) : null;
            if (em) opt.emoji = em;
            return opt;
          })
        );
      innerRows.push(new ActionRowBuilder().addComponents(menu));
    } else {
      for (let i = 0; i < Math.min(items.length, 25); i += 5) {
        const chunk = items.slice(i, i + 5);
        const row = new ActionRowBuilder().addComponents(
          ...chunk.map(item => {
            const label = String(item.label || guild.roles.cache.get(item.role_id)?.name || 'role').slice(0, 80);
            const btn = new ButtonBuilder()
              .setCustomId(`rr:btn:${panel.key}:${item.role_id}`)
              .setLabel(label)
              .setStyle(ButtonStyle.Secondary);
            const em = item.emoji ? parseEmojiObject(item.emoji) : null;
            if (em) try { btn.setEmoji(em); } catch (_) {}
            return btn;
          })
        );
        innerRows.push(row);
      }
    }
  }

  const modeHint = panel.mode === 'unique'
    ? 'pick one role'
    : (panel.mode === 'verify' ? 'click to claim' : 'toggle anytime');

  const roleSummary = items.length
    ? items.map(it => `${it.emoji ? `${it.emoji}  ` : `${hd}  `}<@&${it.role_id}>`).join('\n')
    : '*no roles added yet — use `/reactionrole panel-add`.*';

  const body = panel.description
    ? `${panel.description}\n\n${roleSummary}`
    : roleSummary;

  return v2Panel({
    title: `${sp}   **${panel.title || panel.name || 'roles'}**`,
    body,
    footer: modeHint,
    innerRows,
    accentColor: getEmbedColor(cfg),
  });
}

async function handleReactionRoleInteraction(interaction) {
  const cid = interaction.customId || '';
  if (!cid.startsWith('rr:btn:') && !cid.startsWith('rr:sel:')) return false;

  const guild = interaction.guild;
  const member = interaction.member;
  if (!guild || !member) return true;

  const cfg = DB.getConfig(guild.id);
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');
  const info  = getEmoji(cfg, 'modInfo');

  if (cid.startsWith('rr:btn:')) {
    const [, , panelKey, roleId] = cid.split(':');
    const panel = DB.getRolePanel(guild.id, panelKey);
    const panelItem = panel?.roles?.find(r => r.role_id === roleId);
    if (!panel || !panelItem) {
      await replyV2(interaction, v2Notice(`${cross}   that role button is no longer configured.`), { ephemeral: true });
      return true;
    }

    const hasRole = member.roles.cache.has(roleId);
    if (panel.mode === 'verify') {
      if (hasRole) {
        await replyV2(interaction, v2Notice(`${info}   you already have <@&${roleId}>.`), { ephemeral: true, allowedMentions: { parse: [] } });
        return true;
      }
      const res = await applyRoleDelta(member, [roleId], [], `Zuko role panel (${panelKey})`);
      await replyV2(interaction, v2Notice(
        res.added.length
          ? `${check}   added <@&${roleId}>.`
          : `${cross}   could not assign <@&${roleId}> — check bot role position.`
      ), { ephemeral: true, allowedMentions: { parse: [] } });
      return true;
    }

    if (hasRole) {
      const res = await applyRoleDelta(member, [], [roleId], `Zuko role panel (${panelKey})`);
      await replyV2(interaction, v2Notice(
        res.removed.length
          ? `${check}   removed <@&${roleId}>.`
          : `${cross}   could not remove <@&${roleId}> — check bot role position.`
      ), { ephemeral: true, allowedMentions: { parse: [] } });
      return true;
    }

    const removeIds = panel.mode === 'unique'
      ? panel.roles.map(r => r.role_id).filter(id => id !== roleId && member.roles.cache.has(id))
      : [];
    const res = await applyRoleDelta(member, [roleId], removeIds, `Zuko role panel (${panelKey})`);
    if (!res.added.length) {
      await replyV2(interaction, v2Notice(`${cross}   could not assign <@&${roleId}> — check bot role position.`), { ephemeral: true, allowedMentions: { parse: [] } });
      return true;
    }
    const extra = res.removed.length ? `\n-# replaced  ·  ${res.removed.map(id => `<@&${id}>`).join(' ')}` : '';
    await replyV2(interaction, v2Notice(`${check}   added <@&${roleId}>.${extra}`), { ephemeral: true, allowedMentions: { parse: [] } });
    return true;
  }

  // Select menu: rr:sel:<panelKey>
  if (cid.startsWith('rr:sel:') && interaction.isStringSelectMenu?.()) {
    const panelKey = cid.slice('rr:sel:'.length);
    const panel = DB.getRolePanel(guild.id, panelKey);
    if (!panel) {
      await replyV2(interaction, v2Notice(`${cross}   that role menu is no longer configured.`), { ephemeral: true });
      return true;
    }
    const panelRoleIds = panel.roles.map(r => r.role_id);
    const selectedSet = new Set(interaction.values || []);

    const addIds = panelRoleIds.filter(id => selectedSet.has(id) && !member.roles.cache.has(id));
    const remIds = panel.mode === 'verify'
      ? []
      : panelRoleIds.filter(id => !selectedSet.has(id) && member.roles.cache.has(id));

    const res = await applyRoleDelta(member, addIds, remIds, `Zuko role menu (${panelKey})`);
    const parts = [];
    if (res.added.length) parts.push(`${check}   added ${res.added.map(id => `<@&${id}>`).join(' ')}`);
    if (res.removed.length) parts.push(`${check}   removed ${res.removed.map(id => `<@&${id}>`).join(' ')}`);
    if (!parts.length) parts.push(`${info}   no role changes applied.`);
    await replyV2(interaction, v2Notice(parts.join('\n')), { ephemeral: true, allowedMentions: { parse: [] } });
    return true;
  }

  return false;
}

function handleReactionRoleAutocomplete(interaction) {
  const focused = interaction.options.getFocused(true);
  if (!focused || (focused.name !== 'name' && focused.name !== 'target')) return false;
  const gid = interaction.guild?.id;
  if (!gid) return false;

  const q = String(focused.value || '').toLowerCase();
  const panels = Object.values(DB.getGuildRolePanels(gid)).map(p => ({
    name: `panel: ${p.title || p.name} (${(p.roles || []).length} roles)`.slice(0, 100),
    value: p.key,
  }));

  let choices = panels;
  if (focused.name === 'target') {
    const msgs = DB.getGuildReactionRoles(gid).map(m => ({
      name: `msg: ${m.message_id} (${(m.bindings || []).length} emojis)`.slice(0, 100),
      value: m.message_id,
    }));
    choices = [...panels, ...msgs];
  }

  const filtered = choices
    .filter(c => c.name.toLowerCase().includes(q) || c.value.toLowerCase().includes(q))
    .slice(0, 25);
  interaction.respond(filtered).catch(() => {});
  return true;
}

async function handleReactionRoleSlash(interaction) {
  const gid = interaction.guild.id;
  const cfg = DB.getConfig(gid);
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');

  if (!hasCommandAccess(interaction.member, cfg, 'reactionrole')) {
    return replyNoModPerms(interaction, cfg);
  }

  const sub = interaction.options.getSubcommand(true);

  if (sub === 'list') {
    const rrMsgs = DB.getGuildReactionRoles(gid);
    const panels = Object.values(DB.getGuildRolePanels(gid));

    const rrLines = rrMsgs.length
      ? rrMsgs.map(m => {
        const pairs = (m.bindings || []).map(b => `${b.emoji_raw} → <@&${b.role_id}>`).join('  ·  ');
        return `· \`${m.message_id}\` (<#${m.channel_id}>, *${m.mode || 'normal'}*) — ${pairs || '*empty*'}`;
      }).join('\n')
      : '*no emoji reaction-role messages.*';

    const panelLines = panels.length
      ? panels.map(p => {
        const ch = p.channel_id ? `<#${p.channel_id}>` : '*not posted*';
        return `· **${p.key}** (*${p.style || 'buttons'}*, *${p.mode || 'toggle'}*, ${(p.roles || []).length} roles) — ${ch}`;
      }).join('\n')
      : '*no role panels created yet.*';

    return replyV2(interaction, v2Panel({
      title: `${getEmoji(cfg, 'heartOut')}   **reaction roles & panels**`,
      body: `**emoji reaction messages**\n${rrLines}\n\n**components v2 role panels**\n${panelLines}`,
      accentColor: getEmbedColor(cfg),
    }), { ephemeral: true, allowedMentions: { parse: [] } });
  }

  if (sub === 'add') {
    const targetRaw = interaction.options.getString('message_id', true);
    const emojiRaw  = interaction.options.getString('emoji', true);
    const role      = interaction.options.getRole('role', true);
    const chOpt     = interaction.options.getChannel('channel') || interaction.channel;
    const mode      = interaction.options.getString('mode');

    const roleCheck = canManageTargetRole(interaction.guild, role);
    if (!roleCheck.ok) {
      return replyV2(interaction, v2Notice(`${cross}   ${roleCheck.error}`), { ephemeral: true, allowedMentions: { parse: [] } });
    }

    const parsedEmoji = parseReactionEmojiInput(emojiRaw);
    if (!parsedEmoji) {
      return replyV2(interaction, v2Notice(`${cross}   provide a valid standard or custom emoji.`), { ephemeral: true });
    }

    await interaction.deferReply({ ephemeral: true });
    const resolved = await resolveTargetMessage(interaction.guild, targetRaw, chOpt);
    if (resolved.error) {
      return replyV2(interaction, v2Notice(`${cross}   ${resolved.error}`), { ephemeral: true });
    }

    try {
      await resolved.message.react(parsedEmoji.reactValue);
    } catch (err) {
      return replyV2(interaction, v2Notice(`${cross}   failed to react with ${emojiRaw}: \`${err.message}\``), { ephemeral: true });
    }

    const existing = DB.getReactionRoleMessage(gid, resolved.message.id) || {
      guild_id: gid,
      channel_id: resolved.channel.id,
      message_id: resolved.message.id,
      mode: mode || 'normal',
      bindings: [],
    };
    const nextBindings = (existing.bindings || []).filter(b => b.emoji_key !== parsedEmoji.key);
    nextBindings.push({
      emoji_key: parsedEmoji.key,
      emoji_raw: parsedEmoji.raw,
      role_id: role.id,
    });

    DB.setReactionRoleMessage(gid, resolved.message.id, {
      ...existing,
      channel_id: resolved.channel.id,
      mode: mode || existing.mode || 'normal',
      bindings: nextBindings,
    });

    return replyV2(interaction, v2Notice(
      `${check}   bound ${parsedEmoji.raw} → <@&${role.id}> on message \`${resolved.message.id}\` in <#${resolved.channel.id}>.`
    ), { ephemeral: true, allowedMentions: { parse: [] } });
  }

  if (sub === 'remove') {
    const targetRaw = interaction.options.getString('message_id', true);
    const emojiRaw  = interaction.options.getString('emoji');
    const roleOpt   = interaction.options.getRole('role');
    const chOpt     = interaction.options.getChannel('channel') || interaction.channel;

    const idMatch = targetRaw.match(/(\d{17,20})$/);
    const msgId = idMatch ? idMatch[1] : targetRaw.trim();
    const record = DB.getReactionRoleMessage(gid, msgId);
    if (!record) {
      return replyV2(interaction, v2Notice(`${cross}   no reaction roles found on message \`${msgId}\`.`), { ephemeral: true });
    }

    const parsedEmoji = emojiRaw ? parseReactionEmojiInput(emojiRaw) : null;
    const msgChannel = interaction.guild.channels.cache.get(record.channel_id) || chOpt;
    const targetMsg = await msgChannel?.messages?.fetch(msgId).catch(() => null);

    if (!parsedEmoji && !roleOpt) {
      DB.deleteReactionRoleMessage(gid, msgId);
      if (targetMsg) {
        for (const b of (record.bindings || [])) {
          const r = targetMsg.reactions.cache.find(rx => reactionEmojiKey(rx.emoji) === b.emoji_key);
          if (r) r.users.remove(interaction.client.user.id).catch(() => {});
        }
      }
      return replyV2(interaction, v2Notice(`${check}   cleared all reaction roles from message \`${msgId}\`.`));
    }

    const kept = [];
    const removedBindings = [];
    for (const b of (record.bindings || [])) {
      const matchEmoji = parsedEmoji && b.emoji_key === parsedEmoji.key;
      const matchRole  = roleOpt && b.role_id === roleOpt.id;
      if (matchEmoji || matchRole) removedBindings.push(b);
      else kept.push(b);
    }

    if (!removedBindings.length) {
      return replyV2(interaction, v2Notice(`${cross}   no matching reaction-role binding found on \`${msgId}\`.`), { ephemeral: true });
    }

    if (targetMsg) {
      for (const b of removedBindings) {
        const r = targetMsg.reactions.cache.find(rx => reactionEmojiKey(rx.emoji) === b.emoji_key);
        if (r) r.users.remove(interaction.client.user.id).catch(() => {});
      }
    }

    if (kept.length) {
      DB.setReactionRoleMessage(gid, msgId, { ...record, bindings: kept });
    } else {
      DB.deleteReactionRoleMessage(gid, msgId);
    }
    return replyV2(interaction, v2Notice(
      `${check}   removed **${removedBindings.length}** binding(s) from message \`${msgId}\`.`
    ), { ephemeral: true });
  }

  // ── V2 Role Panel subcommands ─────────────────────────────────
  if (sub === 'panel-create') {
    const rawName = interaction.options.getString('name', true);
    const key     = normalizePanelKey(rawName);
    if (!key) return replyV2(interaction, v2Notice(`${cross}   invalid panel name.`), { ephemeral: true });

    const existing    = DB.getRolePanel(gid, key);
    const title       = interaction.options.getString('title')?.trim() || existing?.title || rawName.trim();
    const description = interaction.options.getString('description')?.trim() ?? existing?.description ?? null;
    const style       = interaction.options.getString('style') || existing?.style || 'buttons';
    const mode        = interaction.options.getString('mode') || existing?.mode || 'toggle';

    DB.setRolePanel(gid, key, {
      name: rawName.trim(),
      title,
      description,
      style,
      mode,
      roles: existing?.roles || [],
      channel_id: existing?.channel_id || null,
      message_id: existing?.message_id || null,
    });

    return replyV2(interaction, v2Notice(
      `${check}   ${existing ? 'updated' : 'created'} role panel **${key}** (*${style}*, *${mode}*).\n` +
      `-# add roles with \`/reactionrole panel-add\`, then post with \`/reactionrole panel-post\``
    ), { ephemeral: true });
  }

  if (sub === 'panel-add') {
    const key = normalizePanelKey(interaction.options.getString('name', true));
    const panel = DB.getRolePanel(gid, key);
    if (!panel) {
      return replyV2(interaction, v2Notice(`${cross}   panel \`${key}\` not found — create it first with \`/reactionrole panel-create\`.`), { ephemeral: true });
    }
    const role  = interaction.options.getRole('role', true);
    const roleCheck = canManageTargetRole(interaction.guild, role);
    if (!roleCheck.ok) {
      return replyV2(interaction, v2Notice(`${cross}   ${roleCheck.error}`), { ephemeral: true, allowedMentions: { parse: [] } });
    }
    const label = interaction.options.getString('label')?.trim() || role.name;
    const emoji = interaction.options.getString('emoji')?.trim() || null;
    if (emoji && !parseEmojiObject(emoji)) {
      return replyV2(interaction, v2Notice(`${cross}   invalid emoji \`${emoji}\`.`), { ephemeral: true });
    }

    const nextRoles = (panel.roles || []).filter(r => r.role_id !== role.id);
    if (nextRoles.length >= 25) {
      return replyV2(interaction, v2Notice(`${cross}   a panel can hold up to 25 roles.`), { ephemeral: true });
    }
    nextRoles.push({ role_id: role.id, label: label.slice(0, 80), emoji });
    const updated = DB.setRolePanel(gid, key, { ...panel, roles: nextRoles });

    // Auto-refresh posted panel message if it already exists
    if (updated.channel_id && updated.message_id) {
      const ch = interaction.guild.channels.cache.get(updated.channel_id)
        || await interaction.guild.channels.fetch(updated.channel_id).catch(() => null);
      const msg = ch ? await ch.messages.fetch(updated.message_id).catch(() => null) : null;
      if (msg) {
        await msg.edit(v2Payload(buildRolePanelComponents(interaction.guild, DB.getConfig(gid), updated), {
          allowedMentions: { parse: [] },
          guildId: gid,
        })).catch(() => {});
      }
    }

    return replyV2(interaction, v2Notice(
      `${check}   added <@&${role.id}> as **${label}** to panel **${key}** *(${nextRoles.length} role(s))*.`
    ), { ephemeral: true, allowedMentions: { parse: [] } });
  }

  if (sub === 'panel-remove') {
    const key = normalizePanelKey(interaction.options.getString('name', true));
    const panel = DB.getRolePanel(gid, key);
    if (!panel) return replyV2(interaction, v2Notice(`${cross}   panel \`${key}\` not found.`), { ephemeral: true });

    const role = interaction.options.getRole('role', true);
    const nextRoles = (panel.roles || []).filter(r => r.role_id !== role.id);
    if (nextRoles.length === (panel.roles || []).length) {
      return replyV2(interaction, v2Notice(`${cross}   <@&${role.id}> is not in panel \`${key}\`.`), { ephemeral: true, allowedMentions: { parse: [] } });
    }
    const updated = DB.setRolePanel(gid, key, { ...panel, roles: nextRoles });

    if (updated.channel_id && updated.message_id) {
      const ch = interaction.guild.channels.cache.get(updated.channel_id)
        || await interaction.guild.channels.fetch(updated.channel_id).catch(() => null);
      const msg = ch ? await ch.messages.fetch(updated.message_id).catch(() => null) : null;
      if (msg) {
        await msg.edit(v2Payload(buildRolePanelComponents(interaction.guild, DB.getConfig(gid), updated), {
          allowedMentions: { parse: [] },
          guildId: gid,
        })).catch(() => {});
      }
    }

    return replyV2(interaction, v2Notice(`${check}   removed <@&${role.id}> from panel **${key}**.`), {
      ephemeral: true, allowedMentions: { parse: [] },
    });
  }

  if (sub === 'panel-post') {
    const key = normalizePanelKey(interaction.options.getString('name', true));
    const panel = DB.getRolePanel(gid, key);
    if (!panel) return replyV2(interaction, v2Notice(`${cross}   panel \`${key}\` not found.`), { ephemeral: true });
    if (!panel.roles?.length) {
      return replyV2(interaction, v2Notice(`${cross}   add at least 1 role first with \`/reactionrole panel-add\`.`), { ephemeral: true });
    }

    const ch = interaction.options.getChannel('channel') || interaction.channel;
    if (!ch?.isTextBased?.()) return replyV2(interaction, v2Notice(`${cross}   pick a text channel.`), { ephemeral: true });

    await interaction.deferReply({ ephemeral: true });
    const payload = v2Payload(buildRolePanelComponents(interaction.guild, cfg, panel), {
      allowedMentions: { parse: [] },
      guildId: gid,
    });

    let sent = null;
    if (panel.channel_id === ch.id && panel.message_id) {
      const existingMsg = await ch.messages.fetch(panel.message_id).catch(() => null);
      if (existingMsg) {
        sent = await existingMsg.edit(payload).catch(() => null);
      }
    }
    if (!sent) {
      sent = await ch.send(payload).catch(() => null);
    }

    if (!sent) {
      return replyV2(interaction, v2Notice(`${cross}   could not post panel in <#${ch.id}> — check permissions.`), { ephemeral: true });
    }

    DB.setRolePanel(gid, key, { ...panel, channel_id: ch.id, message_id: sent.id });
    return replyV2(interaction, v2Notice(`${check}   posted role panel **${key}** in <#${ch.id}>.`), { ephemeral: true });
  }

  if (sub === 'delete') {
    const raw = interaction.options.getString('target', true).trim();
    const panelKey = normalizePanelKey(raw);
    const panel = DB.getRolePanel(gid, panelKey);
    if (panel) {
      if (panel.channel_id && panel.message_id) {
        const ch = interaction.guild.channels.cache.get(panel.channel_id);
        const msg = await ch?.messages?.fetch(panel.message_id).catch(() => null);
        if (msg) await msg.delete().catch(() => {});
      }
      DB.deleteRolePanel(gid, panelKey);
      return replyV2(interaction, v2Notice(`${check}   deleted role panel **${panelKey}**.`));
    }

    if (DB.deleteReactionRoleMessage(gid, raw)) {
      return replyV2(interaction, v2Notice(`${check}   removed reaction-role bindings for message \`${raw}\`.`));
    }
    return replyV2(interaction, v2Notice(`${cross}   no role panel or reaction-role message matching \`${raw}\`.`), { ephemeral: true });
  }
}

module.exports = {
  parseReactionEmojiInput,
  buildRolePanelComponents,
  handleReactionAdd,
  handleReactionRemove,
  handleReactionRoleInteraction,
  handleReactionRoleAutocomplete,
  handleReactionRoleSlash,
};
