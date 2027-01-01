'use strict';

const {
  ChannelType, PermissionFlagsBits: P, AttachmentBuilder,
  StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const DB = require('../../db');
const { PREFIX } = require('../constants');
const { logInfo, logWarn, logError } = require('../logger');
const {
  fmtDuration, parseHexColor, parseEmojiObject, getEmoji, getEmbedColor,
  isOwner, isOwnerOrAdmin, isAuthorized, memberHasRole, getPrefix,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2ModPanel, v2Notice, v2Payload, replyV2, sendV2,
} = require('../v2');
const {
  signDashboardUrl, signTranscriptUrl, hasConfiguredPublicUrl, isOAuthConfigured,
} = require('./ticketLinks');

const DEFAULT_CREATOR_PERMS = Object.freeze({
  send_messages: true,
  read_message_history: true,
  attach_files: true,
  embed_links: true,
  use_external_emojis: true,
  use_external_stickers: true,
  add_reactions: true,
  manage_messages: false,
  mention_everyone: false,
});

const CREATOR_PERM_FLAGS = Object.freeze({
  send_messages: P.SendMessages,
  read_message_history: P.ReadMessageHistory,
  attach_files: P.AttachFiles,
  embed_links: P.EmbedLinks,
  use_external_emojis: P.UseExternalEmojis,
  use_external_stickers: P.UseExternalStickers,
  add_reactions: P.AddReactions,
  manage_messages: P.ManageMessages,
  mention_everyone: P.MentionEveryone,
});

const DEFAULT_PANEL = Object.freeze({
  id: 'support',
  name: 'General Support',
  description: 'Get help from our support team.',
  emoji: '',
  button_label: 'Open Ticket',
  button_style: 'Secondary',
  panel_title: 'support tickets',
  panel_subtitle: 'need help? click below to open a private ticket',
  panel_body: 'please describe your issue clearly once your ticket opens.\na staff member will be with you shortly.',
  panel_footer: 'one active ticket per issue · be respectful',
  panel_image_url: '',
  panel_color: '',
  welcome_title: 'ticket #{padded_count}  ·  {panel}',
  welcome_body: 'hello {user} — a support member will assist you shortly.\n\n▸ **panel**  ·  {panel}\n▸ **opened by**  ·  {tag}',
  welcome_image_url: '',
  mode: 'channel', // 'channel' | 'thread'
  thread_parent_channel_id: null,
  category_id: null,
  overflow_category_id: null,
  closed_category_id: null,
  support_role_ids: [],
  ping_role_ids: [],
  required_role_ids: [],
  blacklisted_role_ids: [],
  ping_creator: true,
  creator_permissions: DEFAULT_CREATOR_PERMS,
  max_open_per_user: 1,
  naming_format: 'ticket-{padded_count}',
  form_questions: [],
  posted_channel_id: null,
  posted_message_id: null,
});

function defaultTicketConfig() {
  return {
    enabled: true,
    transcript_channel_id: null,
    global_support_role_ids: [],
    global_required_role_ids: [],
    global_blacklisted_role_ids: [],
    global_max_open: 3,
    close_mode: 'archive', // 'archive' | 'delete'
    require_close_reason: false,
    confirm_close: false,
    dm_on_close: true,
    dm_transcript_button: true,
    enable_feedback: true,
    close_on_leave: false,
    auto_close_hours: 0,
    claim_locks_other_support: false,
    default_closed_category_id: null,
    panels: [],
    multipanels: [],
  };
}

function getTicketConfig(guildId) {
  const cfg = DB.getConfig(guildId);
  const base = defaultTicketConfig();
  const raw = cfg?.ticket_config && typeof cfg.ticket_config === 'object' ? cfg.ticket_config : {};
  return {
    ...base,
    ...raw,
    global_support_role_ids: Array.isArray(raw.global_support_role_ids) ? raw.global_support_role_ids.filter(Boolean) : [],
    global_required_role_ids: Array.isArray(raw.global_required_role_ids) ? raw.global_required_role_ids.filter(Boolean) : [],
    global_blacklisted_role_ids: Array.isArray(raw.global_blacklisted_role_ids) ? raw.global_blacklisted_role_ids.filter(Boolean) : [],
    panels: Array.isArray(raw.panels) ? raw.panels.map(normalizePanel) : [],
    multipanels: Array.isArray(raw.multipanels) ? raw.multipanels.map(normalizeMultiPanel) : [],
  };
}

function saveTicketConfig(guildId, nextTicketCfg) {
  const cur = getTicketConfig(guildId);
  const merged = {
    ...cur,
    ...nextTicketCfg,
    global_support_role_ids: Array.isArray(nextTicketCfg.global_support_role_ids) ? nextTicketCfg.global_support_role_ids.filter(Boolean) : cur.global_support_role_ids,
    global_required_role_ids: Array.isArray(nextTicketCfg.global_required_role_ids) ? nextTicketCfg.global_required_role_ids.filter(Boolean) : cur.global_required_role_ids,
    global_blacklisted_role_ids: Array.isArray(nextTicketCfg.global_blacklisted_role_ids) ? nextTicketCfg.global_blacklisted_role_ids.filter(Boolean) : cur.global_blacklisted_role_ids,
    panels: Array.isArray(nextTicketCfg.panels) ? nextTicketCfg.panels.slice(0, 25).map(normalizePanel) : cur.panels,
    multipanels: Array.isArray(nextTicketCfg.multipanels) ? nextTicketCfg.multipanels.slice(0, 15).map(normalizeMultiPanel) : cur.multipanels,
  };
  DB.setConfigField(guildId, 'ticket_config', merged);
  return merged;
}

function slugifyId(raw, fallback = 'panel') {
  const cleaned = String(raw || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return cleaned || fallback;
}

function normalizeCreatorPerms(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const [k, def] of Object.entries(DEFAULT_CREATOR_PERMS)) {
    out[k] = typeof src[k] === 'boolean' ? src[k] : def;
  }
  return out;
}

function buildCreatorOverwrite(memberId, panel) {
  const cp = normalizeCreatorPerms(panel?.creator_permissions);
  const allow = [P.ViewChannel];
  const deny = [];
  for (const [k, bit] of Object.entries(CREATOR_PERM_FLAGS)) {
    if (cp[k]) allow.push(bit);
    else deny.push(bit);
  }
  return { id: memberId, allow, ...(deny.length ? { deny } : {}) };
}

function buildCreatorReopenEdit(panel) {
  const cp = normalizeCreatorPerms(panel?.creator_permissions);
  return {
    ViewChannel: true,
    SendMessages: cp.send_messages,
    ReadMessageHistory: cp.read_message_history,
    AttachFiles: cp.attach_files,
    EmbedLinks: cp.embed_links,
    UseExternalEmojis: cp.use_external_emojis,
    UseExternalStickers: cp.use_external_stickers,
    AddReactions: cp.add_reactions,
    ManageMessages: cp.manage_messages,
    MentionEveryone: cp.mention_everyone,
  };
}

function normalizePanel(raw = {}) {
  const qs = Array.isArray(raw.form_questions) ? raw.form_questions.slice(0, 5) : [];
  return {
    ...DEFAULT_PANEL,
    ...raw,
    id: slugifyId(raw.id || raw.name, 'support'),
    name: String(raw.name || DEFAULT_PANEL.name).slice(0, 80),
    description: String(raw.description || '').slice(0, 100),
    emoji: String(raw.emoji || '').trim(),
    button_label: String(raw.button_label || raw.name || 'Open Ticket').slice(0, 80),
    button_style: ['Primary', 'Secondary', 'Success', 'Danger'].includes(raw.button_style) ? raw.button_style : 'Secondary',
    mode: raw.mode === 'thread' ? 'thread' : 'channel',
    support_role_ids: Array.isArray(raw.support_role_ids) ? raw.support_role_ids.filter(Boolean) : [],
    ping_role_ids: Array.isArray(raw.ping_role_ids) ? raw.ping_role_ids.filter(Boolean) : [],
    required_role_ids: Array.isArray(raw.required_role_ids) ? raw.required_role_ids.filter(Boolean) : [],
    blacklisted_role_ids: Array.isArray(raw.blacklisted_role_ids) ? raw.blacklisted_role_ids.filter(Boolean) : [],
    ping_creator: raw.ping_creator !== false,
    creator_permissions: normalizeCreatorPerms(raw.creator_permissions),
    max_open_per_user: Math.max(1, Math.min(10, Number(raw.max_open_per_user) || 1)),
    naming_format: String(raw.naming_format || 'ticket-{padded_count}').slice(0, 80),
    form_questions: qs.map((q, idx) => ({
      id: slugifyId(q.id || `q_${idx + 1}`, `q_${idx + 1}`),
      label: String(q.label || `Question ${idx + 1}`).slice(0, 45),
      placeholder: String(q.placeholder || '').slice(0, 100),
      style: q.style === 'paragraph' ? 'paragraph' : 'short',
      required: q.required !== false,
    })),
  };
}

function normalizeMultiPanel(raw = {}) {
  return {
    id: slugifyId(raw.id || raw.name, 'main'),
    name: String(raw.name || 'Support Center').slice(0, 80),
    layout: raw.layout === 'select' ? 'select' : 'buttons',
    placeholder: String(raw.placeholder || 'Choose a ticket category...').slice(0, 100),
    title: String(raw.title || 'support center').slice(0, 120),
    subtitle: String(raw.subtitle || 'select an option below to open a ticket').slice(0, 200),
    body: String(raw.body || 'our staff team will respond as soon as possible.').slice(0, 2000),
    footer: String(raw.footer || '').slice(0, 200),
    image_url: String(raw.image_url || '').trim(),
    panel_color: String(raw.panel_color || '').trim(),
    panel_ids: Array.isArray(raw.panel_ids) ? raw.panel_ids.filter(Boolean).slice(0, 25) : [],
    posted_channel_id: raw.posted_channel_id || null,
    posted_message_id: raw.posted_message_id || null,
  };
}

function mapButtonStyle(name) {
  switch (name) {
    case 'Primary':   return ButtonStyle.Primary;
    case 'Success':   return ButtonStyle.Success;
    case 'Danger':    return ButtonStyle.Danger;
    default:          return ButtonStyle.Secondary;
  }
}

function resolvePanelEmoji(rawEmoji, cfg) {
  if (!rawEmoji) return undefined;
  const trimmed = String(rawEmoji).trim();
  // Allow slot name lookup e.g. "modMail" or "ticket"
  if (/^[a-zA-Z0-9_]+$/.test(trimmed)) {
    const slotVal = getEmoji(cfg, trimmed);
    if (slotVal) return parseEmojiObject(slotVal);
  }
  return parseEmojiObject(trimmed) || undefined;
}

function formatTicketVars(template, { user, member, guild, panel, num, channelId }) {
  const padded = String(num || 0).padStart(4, '0');
  const uname = (member?.user?.username || user?.username || 'user').replace(/[^a-zA-Z0-9_-]/g, '').toLowerCase() || 'user';
  return String(template || '')
    .replace(/\{user\}/gi, user ? `<@${user.id}>` : '@user')
    .replace(/\{username\}/gi, uname)
    .replace(/\{tag\}/gi, user?.tag || user?.username || 'user')
    .replace(/\{userid\}/gi, user?.id || '0')
    .replace(/\{server\}/gi, guild?.name || 'Server')
    .replace(/\{panel\}/gi, panel?.name || 'Support')
    .replace(/\{count\}/gi, String(num || 0))
    .replace(/\{padded_count\}/gi, padded)
    .replace(/\{channel\}/gi, channelId ? `<#${channelId}>` : '#ticket');
}

function resolveTicketAccent(rawHex, guildCfg) {
  const parsed = rawHex ? parseHexColor(rawHex) : null;
  return parsed !== null ? parsed : getEmbedColor(guildCfg);
}

function isTicketStaff(member, guildCfg, panel = null, tCfg = null) {
  if (!member) return false;
  if (isAuthorized(member, guildCfg)) return true;
  if (member.permissions?.has?.(P.Administrator) || member.permissions?.has?.(P.ManageChannels)) return true;
  const ticketCfg = tCfg || getTicketConfig(member.guild?.id);
  const supportRoles = new Set([
    ...(ticketCfg.global_support_role_ids || []),
    ...(panel?.support_role_ids || []),
  ]);
  for (const rid of supportRoles) {
    if (memberHasRole(member, rid)) return true;
  }
  return false;
}

function isUserTicketBlacklisted(member, panel, tCfg) {
  const blocked = new Set([
    ...(tCfg.global_blacklisted_role_ids || []),
    ...(panel?.blacklisted_role_ids || []),
  ]);
  for (const rid of blocked) {
    if (memberHasRole(member, rid)) return true;
  }
  return false;
}

function getMissingRequiredRoles(guild, member, panel, tCfg) {
  const validIds = (ids) => [...new Set((ids || []).filter(Boolean))].filter(rid => guild.roles?.cache?.has?.(rid));
  const globalReq = validIds(tCfg?.global_required_role_ids);
  if (globalReq.length && !globalReq.some(rid => memberHasRole(member, rid))) {
    return { scope: 'global', roles: globalReq };
  }
  const panelReq = validIds(panel?.required_role_ids);
  if (panelReq.length && !panelReq.some(rid => memberHasRole(member, rid))) {
    return { scope: 'panel', roles: panelReq };
  }
  return null;
}

function checkTicketEligibility(guild, member, panel, tCfg) {
  const guildCfg = DB.getConfig(guild.id);
  const cross = getEmoji(guildCfg, 'cross');
  if (!tCfg.enabled) {
    return { ok: false, error: `${cross}   the ticket system is currently disabled.` };
  }
  if (isUserTicketBlacklisted(member, panel, tCfg)) {
    return { ok: false, error: `${cross}   you are blacklisted from opening tickets.` };
  }
  const missingReq = getMissingRequiredRoles(guild, member, panel, tCfg);
  if (missingReq) {
    const roleMentions = missingReq.roles.map(rid => `<@&${rid}>`).join(', ');
    const targetLabel = missingReq.scope === 'global' ? 'tickets on this server' : `**${panel.name}** tickets`;
    return {
      ok: false,
      error: `${cross}   you need one of these required role(s) to open ${targetLabel}: ${roleMentions}`,
    };
  }
  const allTickets = DB.getGuildTickets(guild.id);
  const userOpen = allTickets.filter(t => t.user_id === member.id && t.status === 'open');
  if (userOpen.length >= tCfg.global_max_open) {
    return { ok: false, error: `${cross}   you already have **${userOpen.length}** open ticket(s) (server limit: ${tCfg.global_max_open}).` };
  }
  const panelOpen = userOpen.filter(t => t.panel_id === panel.id);
  if (panelOpen.length >= (panel.max_open_per_user || 1)) {
    const existing = panelOpen[0]?.channel_id ? ` (<#${panelOpen[0].channel_id}>)` : '';
    return { ok: false, error: `${cross}   you already have an open **${panel.name}** ticket${existing}.` };
  }
  return { ok: true };
}

function resolveOpenCategoryId(guild, panel) {
  const primary = panel.category_id;
  if (!primary) return null;
  let count = 0;
  for (const c of (guild.channels?.cache?.values?.() || [])) {
    if (c.parentId === primary) count += 1;
  }
  if (count >= 49 && panel.overflow_category_id) {
    return panel.overflow_category_id;
  }
  return primary;
}

// ── Build Live Discord Panel & Multi-Panel Messages ─────────────
function buildSinglePanelComponents(guild, panel) {
  const guildCfg = DB.getConfig(guild.id);
  const color = resolveTicketAccent(panel.panel_color, guildCfg);
  const icon = panel.emoji ? `${panel.emoji}   ` : `${getEmoji(guildCfg, 'modMail')}   `;

  const btn = new ButtonBuilder()
    .setCustomId(`tkt:open:${panel.id}`)
    .setLabel(panel.button_label || panel.name || 'Open Ticket')
    .setStyle(mapButtonStyle(panel.button_style));
  const parsedEmoji = resolvePanelEmoji(panel.emoji, guildCfg);
  if (parsedEmoji) btn.setEmoji(parsedEmoji);

  return {
    components: v2ModPanel({
      title: `${icon}**${panel.panel_title || panel.name}**`,
      subtitle: panel.panel_subtitle || null,
      body: panel.panel_body || panel.description || 'click below to open a ticket.',
      imageUrl: panel.panel_image_url || null,
      footer: panel.panel_footer || null,
      innerRows: [new ActionRowBuilder().addComponents(btn)],
      accentColor: color,
    }),
    preserveColors: Boolean(parseHexColor(panel.panel_color) !== null),
  };
}

function buildMultiPanelComponents(guild, multi) {
  const guildCfg = DB.getConfig(guild.id);
  const tCfg = getTicketConfig(guild.id);
  const color = resolveTicketAccent(multi.panel_color, guildCfg);
  const childPanels = (multi.panel_ids || [])
    .map(pid => tCfg.panels.find(p => p.id === pid))
    .filter(Boolean)
    .slice(0, 25);

  const rows = [];
  if (multi.layout === 'select' && childPanels.length > 0) {
    const select = new StringSelectMenuBuilder()
      .setCustomId(`tkt:select:${multi.id}`)
      .setPlaceholder(multi.placeholder || 'Choose a ticket category...');
    for (const p of childPanels) {
      const opt = {
        label: (p.button_label || p.name).slice(0, 100),
        value: p.id,
        description: (p.description || `Open a ${p.name} ticket`).slice(0, 100),
      };
      const pe = resolvePanelEmoji(p.emoji, guildCfg);
      if (pe) opt.emoji = pe;
      select.addOptions(opt);
    }
    rows.push(new ActionRowBuilder().addComponents(select));
  } else {
    for (let i = 0; i < childPanels.length; i += 5) {
      const chunk = childPanels.slice(i, i + 5);
      const btns = chunk.map(p => {
        const b = new ButtonBuilder()
          .setCustomId(`tkt:open:${p.id}`)
          .setLabel((p.button_label || p.name).slice(0, 80))
          .setStyle(mapButtonStyle(p.button_style));
        const pe = resolvePanelEmoji(p.emoji, guildCfg);
        if (pe) b.setEmoji(pe);
        return b;
      });
      rows.push(new ActionRowBuilder().addComponents(...btns));
    }
  }

  const icon = `${getEmoji(guildCfg, 'modMail')}   `;
  return {
    components: v2ModPanel({
      title: `${icon}**${multi.title || multi.name}**`,
      subtitle: multi.subtitle || null,
      body: multi.body || 'select a category below to open a ticket.',
      imageUrl: multi.image_url || null,
      footer: multi.footer || null,
      innerRows: rows,
      accentColor: color,
    }),
    preserveColors: Boolean(parseHexColor(multi.panel_color) !== null),
  };
}

async function deployTicketPanel(guild, panelId, channelId) {
  const tCfg = getTicketConfig(guild.id);
  const idx = tCfg.panels.findIndex(p => p.id === panelId);
  if (idx === -1) return { ok: false, error: `Panel \`${panelId}\` not found.` };
  const panel = tCfg.panels[idx];

  const targetChannel = guild.channels.cache.get(channelId)
    || await guild.channels.fetch(channelId).catch(() => null);
  if (!targetChannel?.isTextBased?.()) {
    return { ok: false, error: 'Target channel must be a readable text channel.' };
  }

  const { components, preserveColors } = buildSinglePanelComponents(guild, panel);
  const payload = v2Payload(components, { guildId: guild.id, preserveColors });

  let sent = null;
  if (panel.posted_channel_id === targetChannel.id && panel.posted_message_id) {
    const existing = await targetChannel.messages.fetch(panel.posted_message_id).catch(() => null);
    if (existing) {
      sent = await existing.edit(payload).catch(() => null);
    }
  }
  if (!sent) {
    sent = await targetChannel.send(payload).catch(err => {
      logError('TICKET', `Failed posting panel ${panel.id} in ${targetChannel.id}`, err);
      return null;
    });
  }
  if (!sent) return { ok: false, error: 'Failed sending panel message — check Zuko permissions in that channel.' };

  tCfg.panels[idx] = { ...panel, posted_channel_id: targetChannel.id, posted_message_id: sent.id };
  saveTicketConfig(guild.id, { panels: tCfg.panels });
  return { ok: true, messageId: sent.id, channelId: targetChannel.id, panel: tCfg.panels[idx] };
}

async function deployMultiPanel(guild, multiId, channelId) {
  const tCfg = getTicketConfig(guild.id);
  const idx = tCfg.multipanels.findIndex(m => m.id === multiId);
  if (idx === -1) return { ok: false, error: `Multi-panel \`${multiId}\` not found.` };
  const multi = tCfg.multipanels[idx];
  if (!multi.panel_ids?.length) {
    return { ok: false, error: 'Add at least 1 child panel to this multi-panel first.' };
  }

  const targetChannel = guild.channels.cache.get(channelId)
    || await guild.channels.fetch(channelId).catch(() => null);
  if (!targetChannel?.isTextBased?.()) {
    return { ok: false, error: 'Target channel must be a readable text channel.' };
  }

  const { components, preserveColors } = buildMultiPanelComponents(guild, multi);
  const payload = v2Payload(components, { guildId: guild.id, preserveColors });

  let sent = null;
  if (multi.posted_channel_id === targetChannel.id && multi.posted_message_id) {
    const existing = await targetChannel.messages.fetch(multi.posted_message_id).catch(() => null);
    if (existing) sent = await existing.edit(payload).catch(() => null);
  }
  if (!sent) {
    sent = await targetChannel.send(payload).catch(() => null);
  }
  if (!sent) return { ok: false, error: 'Failed sending multi-panel message — check channel permissions.' };

  tCfg.multipanels[idx] = { ...multi, posted_channel_id: targetChannel.id, posted_message_id: sent.id };
  saveTicketConfig(guild.id, { multipanels: tCfg.multipanels });
  return { ok: true, messageId: sent.id, channelId: targetChannel.id, multipanel: tCfg.multipanels[idx] };
}

// ── Ticket Welcome Card & Controls ──────────────────────────────
function buildTicketWelcomeComponents(guild, ticket, panel) {
  const cfg = DB.getConfig(guild.id);
  const sp = getEmoji(cfg, 'sparkle');
  const mail = getEmoji(cfg, 'modMail');
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');
  const openerUser = guild.client?.users?.cache?.get(ticket.user_id) || { id: ticket.user_id, tag: ticket.user_tag, username: ticket.user_tag };

  const title = formatTicketVars(panel?.welcome_title || 'ticket #{padded_count}  ·  {panel}', {
    user: openerUser,
    guild,
    panel: panel || { name: ticket.panel_name },
    num: ticket.num,
    channelId: ticket.channel_id,
  });
  const bodyIntro = formatTicketVars(panel?.welcome_body || 'welcome {user} — staff will assist you shortly.', {
    user: openerUser,
    guild,
    panel: panel || { name: ticket.panel_name },
    num: ticket.num,
    channelId: ticket.channel_id,
  });

  const metaLines = [
    `${sp}   **status**  ·  \`${ticket.status}\`${ticket.claimed_by ? `  *(claimed by <@${ticket.claimed_by}>)*` : ''}`,
    ...(ticket.priority && ticket.priority !== 'normal' ? [`${sp}   **priority**  ·  \`${ticket.priority}\``] : []),
  ];

  const sections = [bodyIntro, metaLines.join('\n')];
  if (Array.isArray(ticket.answers) && ticket.answers.length) {
    const qaText = ticket.answers.map(a => `**${a.label}**\n> ${String(a.value || '*none*').replace(/\n/g, '\n> ')}`).join('\n\n');
    sections.push(qaText);
  }

  const rowBtns = [];
  if (ticket.status === 'open') {
    const claimBtn = new ButtonBuilder()
      .setCustomId(ticket.claimed_by ? `tkt:unclaim:${ticket.id}` : `tkt:claim:${ticket.id}`)
      .setLabel(ticket.claimed_by ? 'Unclaim' : 'Claim')
      .setStyle(ticket.claimed_by ? ButtonStyle.Secondary : ButtonStyle.Primary);
    const cEmoji = resolvePanelEmoji(ticket.claimed_by ? 'cross' : 'check', cfg);
    if (cEmoji) claimBtn.setEmoji(cEmoji);

    const closeBtn = new ButtonBuilder()
      .setCustomId(`tkt:close:${ticket.id}`)
      .setLabel('Close')
      .setStyle(ButtonStyle.Danger);
    const clEmoji = resolvePanelEmoji('modLock', cfg);
    if (clEmoji) closeBtn.setEmoji(clEmoji);

    rowBtns.push(claimBtn, closeBtn);
  } else {
    const reopenBtn = new ButtonBuilder()
      .setCustomId(`tkt:reopen:${ticket.id}`)
      .setLabel('Reopen')
      .setStyle(ButtonStyle.Secondary);
    if (check) {
      const re = parseEmojiObject(check);
      if (re) reopenBtn.setEmoji(re);
    }
    const delBtn = new ButtonBuilder()
      .setCustomId(`tkt:delete:${ticket.id}`)
      .setLabel('Delete')
      .setStyle(ButtonStyle.Danger);
    if (cross) {
      const de = parseEmojiObject(cross);
      if (de) delBtn.setEmoji(de);
    }
    rowBtns.push(reopenBtn, delBtn);
  }

  return v2ModPanel({
    title: `${mail}   **${title}**`,
    sections,
    imageUrl: panel?.welcome_image_url || null,
    footer: `ticket #${String(ticket.num).padStart(4, '0')}  ·  opened <t:${Math.floor((ticket.created_at || Date.now()) / 1000)}:R>`,
    innerRows: rowBtns.length ? [new ActionRowBuilder().addComponents(...rowBtns)] : [],
    accentColor: resolveTicketAccent(panel?.panel_color, cfg),
  });
}

async function refreshTicketWelcomeMessage(guild, ticket) {
  if (!ticket?.channel_id || !ticket?.welcome_message_id) return false;
  const tCfg = getTicketConfig(guild.id);
  const panel = tCfg.panels.find(p => p.id === ticket.panel_id) || null;
  const ch = guild.channels.cache.get(ticket.channel_id)
    || await guild.channels.fetch(ticket.channel_id).catch(() => null);
  if (!ch?.messages) return false;
  const msg = await ch.messages.fetch(ticket.welcome_message_id).catch(() => null);
  if (!msg) return false;
  const comps = buildTicketWelcomeComponents(guild, ticket, panel);
  await msg.edit(v2Payload(comps, {
    guildId: guild.id,
    preserveColors: Boolean(parseHexColor(panel?.panel_color) !== null),
    allowedMentions: { parse: [] },
  })).catch(() => null);
  return true;
}

// ── Ticket Opening ──────────────────────────────────────────────
async function openTicketFromPanel(guild, member, panel, answers = [], { sourceChannel = null } = {}) {
  const guildCfg = DB.getConfig(guild.id);
  const tCfg = getTicketConfig(guild.id);
  const cross = getEmoji(guildCfg, 'cross');

  const eligibility = checkTicketEligibility(guild, member, panel, tCfg);
  if (!eligibility.ok) return eligibility;

  const num = DB.nextTicketNum(guild.id);
  const rawChName = formatTicketVars(panel.naming_format || 'ticket-{padded_count}', {
    user: member.user,
    member,
    guild,
    panel,
    num,
  });
  const chName = rawChName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90) || `ticket-${num}`;

  const supportRoleIds = [...new Set([
    ...(tCfg.global_support_role_ids || []),
    ...(panel.support_role_ids || []),
    guildCfg?.staff_role_id,
    guildCfg?.mod_role_id,
    guildCfg?.mod_admin_role_id,
  ].filter(Boolean))].filter(rid => guild.roles.cache.has(rid));

  let createdChannel = null;
  const isThread = panel.mode === 'thread';

  if (isThread) {
    const parentCh = (panel.thread_parent_channel_id && guild.channels.cache.get(panel.thread_parent_channel_id))
      || sourceChannel
      || (panel.posted_channel_id && guild.channels.cache.get(panel.posted_channel_id));
    if (!parentCh?.threads?.create) {
      return { ok: false, error: `${cross}   thread ticket mode needs a valid text parent channel.` };
    }
    createdChannel = await parentCh.threads.create({
      name: chName,
      type: ChannelType.PrivateThread,
      invitable: false,
      reason: `Ticket #${num} opened by ${member.user.tag}`,
    }).catch(err => {
      logError('TICKET', `Failed creating private thread`, err);
      return null;
    });
    if (!createdChannel) {
      return { ok: false, error: `${cross}   failed creating private ticket thread (check Zuko permissions).` };
    }
    await createdChannel.members.add(member.id).catch(() => {});
  } else {
    const parentCatId = resolveOpenCategoryId(guild, panel);
    const botId = guild.client.user.id;
    const overwrites = [
      { id: guild.id, deny: [P.ViewChannel] },
      buildCreatorOverwrite(member.id, panel),
      { id: botId, allow: [P.ViewChannel, P.SendMessages, P.ManageChannels, P.ManageMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks, P.UseExternalEmojis] },
    ];
    for (const rid of supportRoleIds) {
      overwrites.push({
        id: rid,
        allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks, P.UseExternalEmojis],
      });
    }

    createdChannel = await guild.channels.create({
      name: chName,
      type: ChannelType.GuildText,
      ...(parentCatId ? { parent: parentCatId } : {}),
      topic: `Zuko Ticket #${String(num).padStart(4, '0')} | Owner: ${member.user.tag} (${member.id}) | Panel: ${panel.name}`,
      permissionOverwrites: overwrites,
      reason: `Ticket #${num} opened by ${member.user.tag}`,
    }).catch(err => {
      logError('TICKET', `Failed creating ticket channel`, err);
      return null;
    });
    if (!createdChannel) {
      return { ok: false, error: `${cross}   failed creating ticket channel (check Manage Channels permission or category capacity).` };
    }
  }

  const now = Date.now();
  const ticket = DB.upsertTicket(guild.id, {
    id: String(num),
    num,
    panel_id: panel.id,
    panel_name: panel.name,
    mode: isThread ? 'thread' : 'channel',
    channel_id: createdChannel.id,
    parent_channel_id: isThread ? createdChannel.parentId : null,
    user_id: member.id,
    user_tag: member.user.tag,
    added_users: [],
    added_roles: [],
    answers,
    status: 'open',
    priority: 'normal',
    claimed_by: null,
    claimed_at: null,
    closed_by: null,
    closed_at: null,
    close_reason: null,
    rating: null,
    rating_comment: null,
    welcome_message_id: null,
    last_activity_at: now,
    created_at: now,
  });

  // Ping roles / creator cleanly before posting card, then delete ephemeral ping or keep clean
  const pingList = [];
  if (panel.ping_creator) pingList.push(`<@${member.id}>`);
  for (const rid of (panel.ping_role_ids || [])) {
    if (guild.roles.cache.has(rid)) pingList.push(`<@&${rid}>`);
  }
  if (pingList.length) {
    const pingMsg = await createdChannel.send({
      content: pingList.join(' '),
      allowedMentions: { users: [member.id], roles: panel.ping_role_ids || [] },
    }).catch(() => null);
    if (pingMsg && !isThread) {
      // Keep ping clean without clutter; short delay keeps channel spotless while firing notifications!
      const t = setTimeout(() => pingMsg.delete().catch(() => {}), 1500);
      if (typeof t.unref === 'function') t.unref();
    }
  }

  const welcomeComps = buildTicketWelcomeComponents(guild, ticket, panel);
  const welcomeMsg = await sendV2(createdChannel, welcomeComps, {
    guildId: guild.id,
    preserveColors: Boolean(parseHexColor(panel.panel_color) !== null),
    allowedMentions: { users: [member.id] },
  });
  if (welcomeMsg) {
    ticket.welcome_message_id = welcomeMsg.id;
    DB.upsertTicket(guild.id, ticket);
  }

  logInfo('TICKET', `[${guild.name}] #${ticket.num} opened by ${member.user.tag} in #${createdChannel.name} (panel=${panel.id})`);
  return { ok: true, ticket, channel: createdChannel };
}

// ── Transcript Capture & HTML Export ────────────────────────────
function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function captureTicketTranscript(guild, ticket) {
  const ch = guild.channels.cache.get(ticket.channel_id)
    || await guild.channels.fetch(ticket.channel_id).catch(() => null);
  const collected = [];

  if (ch?.messages) {
    let before = undefined;
    while (collected.length < 1000) {
      const batch = await ch.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
      if (!batch?.size) break;
      for (const m of batch.values()) {
        collected.push({
          id: m.id,
          author_id: m.author?.id || '0',
          author_tag: m.author?.tag || m.author?.username || 'Unknown',
          author_avatar: m.author?.displayAvatarURL?.({ extension: 'png', size: 64 }) || null,
          bot: Boolean(m.author?.bot),
          content: m.content || '',
          created_at: m.createdTimestamp || Date.now(),
          attachments: [...(m.attachments?.values() || [])].map(a => ({ name: a.name, url: a.url })),
          embeds_count: m.embeds?.length || 0,
        });
      }
      if (batch.size < 100) break;
      before = batch.last()?.id;
      if (!before) break;
    }
  }

  collected.sort((a, b) => a.created_at - b.created_at);

  const payload = {
    guild_id: guild.id,
    guild_name: guild.name,
    ticket_id: ticket.id,
    ticket_num: ticket.num,
    panel_name: ticket.panel_name,
    opener_id: ticket.user_id,
    opener_tag: ticket.user_tag,
    claimed_by: ticket.claimed_by,
    closed_by: ticket.closed_by,
    close_reason: ticket.close_reason,
    rating: ticket.rating || null,
    rating_comment: ticket.rating_comment || null,
    answers: ticket.answers || [],
    created_at: ticket.created_at,
    closed_at: ticket.closed_at || Date.now(),
    messages: collected,
  };
  DB.saveTranscriptFile(guild.id, ticket.id, payload);
  return payload;
}

function renderStandaloneTranscriptHtml(tr) {
  const rows = (tr.messages || []).map(m => {
    const timeStr = new Date(m.created_at).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
    const attHtml = (m.attachments || []).map(a => `<div class="att"><a href="${escapeHtml(a.url)}" target="_blank">${escapeHtml(a.name || a.url)}</a></div>`).join('');
    const contentHtml = m.content ? `<div class="txt">${escapeHtml(m.content).replace(/\n/g, '<br>')}</div>` : '';
    return `<div class="msg">
      <div class="meta"><strong>${escapeHtml(m.author_tag)}</strong>${m.bot ? '<span class="bot">APP</span>' : ''}<span>${timeStr}</span></div>
      ${contentHtml}${attHtml}
    </div>`;
  }).join('\n');

  const qaHtml = (tr.answers || []).length
    ? `<div class="card"><h3>Form Answers</h3>${tr.answers.map(a => `<p><strong>${escapeHtml(a.label)}</strong><br>${escapeHtml(a.value)}</p>`).join('')}</div>`
    : '';

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Zuko Transcript #${String(tr.ticket_num).padStart(4, '0')}</title>
<style>
  body{background:#0f1013;color:#e6e7eb;font-family:system-ui,-apple-system,sans-serif;max-width:860px;margin:28px auto;padding:0 16px;}
  .card{background:#18191c;border:1px solid #2b2d33;border-radius:10px;padding:16px 20px;margin-bottom:16px;}
  h1{font-size:20px;margin:0 0 8px} h3{margin:0 0 10px;font-size:14px;color:#b5bac1;text-transform:uppercase;}
  .meta-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;font-size:13px;color:#b5bac1;}
  .msg{background:#18191c;border-left:3px solid #2b2d33;padding:10px 14px;margin-bottom:8px;border-radius:6px;}
  .meta{font-size:12px;color:#949ba4;margin-bottom:4px;display:flex;gap:8px;align-items:center;}
  .meta strong{color:#fff;font-size:14px;}
  .bot{background:#5865f2;color:#fff;font-size:10px;padding:1px 5px;border-radius:4px;}
  .txt{font-size:14px;line-height:1.45;word-break:break-word;}
  .att a{color:#7da6ff;font-size:13px;}
</style></head><body>
  <div class="card">
    <h1>${escapeHtml(tr.guild_name)} · Ticket #${String(tr.ticket_num).padStart(4, '0')} (${escapeHtml(tr.panel_name)})</h1>
    <div class="meta-grid">
      <div><strong>Opener:</strong> ${escapeHtml(tr.opener_tag)}</div>
      <div><strong>Claimed By:</strong> ${escapeHtml(tr.claimed_by || 'Unclaimed')}</div>
      <div><strong>Closed By:</strong> ${escapeHtml(tr.closed_by || 'System')}</div>
      <div><strong>Close Reason:</strong> ${escapeHtml(tr.close_reason || 'None')}</div>
      ${tr.rating ? `<div><strong>Feedback Rating:</strong> ${'★'.repeat(tr.rating)}${'☆'.repeat(5 - tr.rating)}</div>` : ''}
    </div>
  </div>
  ${qaHtml}
  ${rows || '<div class="card">No messages recorded.</div>'}
</body></html>`;
}

// ── Close, Reopen, Delete, Claim Actions ────────────────────────
async function finalizeCloseTicket(guild, ticket, actorUser, reason = 'Ticket resolved.') {
  const cfg = DB.getConfig(guild.id);
  const tCfg = getTicketConfig(guild.id);
  const panel = tCfg.panels.find(p => p.id === ticket.panel_id) || null;
  const check = getEmoji(cfg, 'check');
  const sp = getEmoji(cfg, 'sparkle');
  const lockEmoji = getEmoji(cfg, 'modLock');
  const pin = getEmoji(cfg, 'pin');

  const updated = DB.upsertTicket(guild.id, {
    ...ticket,
    status: 'closed',
    closed_by: actorUser?.id || guild.client.user.id,
    closed_at: Date.now(),
    close_reason: reason || 'Ticket resolved.',
  });

  const transcript = await captureTicketTranscript(guild, updated);
  const webUrl = signTranscriptUrl(guild.id, updated.id);
  const htmlBuf = Buffer.from(renderStandaloneTranscriptHtml(transcript), 'utf8');
  const htmlAtt = new AttachmentBuilder(htmlBuf, { name: `ticket-${String(updated.num).padStart(4, '0')}.html` });

  await refreshTicketWelcomeMessage(guild, updated);

  // Send transcript summary to configured Transcript Channel
  if (tCfg.transcript_channel_id) {
    const tCh = guild.channels.cache.get(tCfg.transcript_channel_id)
      || await guild.channels.fetch(tCfg.transcript_channel_id).catch(() => null);
    if (tCh?.isTextBased?.()) {
      const linkBtn = new ButtonBuilder()
        .setLabel('View Web Transcript')
        .setStyle(ButtonStyle.Link)
        .setURL(webUrl);
      const tPanel = v2ModPanel({
        title: `${lockEmoji}   **ticket #${String(updated.num).padStart(4, '0')} closed**`,
        body:
          `${pin}   **opener**  ·  <@${updated.user_id}> *(\`${updated.user_tag}\`)*\n` +
          `${sp}   **panel**  ·  ${updated.panel_name}\n` +
          `${sp}   **claimed by**  ·  ${updated.claimed_by ? `<@${updated.claimed_by}>` : '*unclaimed*'}\n` +
          `${sp}   **closed by**  ·  <@${updated.closed_by}>  ·  **messages**  ·  \`${transcript.messages.length}\`\n\n` +
          `${getEmoji(cfg, 'scroll')}   **reason**\n> *${updated.close_reason}*`,
        innerRows: [new ActionRowBuilder().addComponents(linkBtn)],
        footer: `opened ${fmtDuration((updated.closed_at || Date.now()) - (updated.created_at || Date.now()))} ago`,
        accentColor: getEmbedColor(cfg),
      });
      await tCh.send({
        ...v2Payload(tPanel, { guildId: guild.id, allowedMentions: { parse: [] } }),
        files: [htmlAtt],
      }).catch(() => {});
    }
  }

  // DM ticket creator with summary + web transcript + feedback stars
  if (tCfg.dm_on_close && updated.user_id) {
    const opener = await guild.client.users.fetch(updated.user_id).catch(() => null);
    if (opener) {
      const dmRows = [];
      if (tCfg.dm_transcript_button) {
        dmRows.push(new ActionRowBuilder().addComponents(
          new ButtonBuilder().setLabel('View Transcript').setStyle(ButtonStyle.Link).setURL(webUrl)
        ));
      }
      if (tCfg.enable_feedback) {
        const starBtns = [1, 2, 3, 4, 5].map(n =>
          new ButtonBuilder()
            .setCustomId(`tkt:rate:${guild.id}:${updated.id}:${n}`)
            .setLabel(`${n} ★`)
            .setStyle(ButtonStyle.Secondary)
        );
        dmRows.push(new ActionRowBuilder().addComponents(...starBtns));
      }

      const dmPanel = v2ModPanel({
        title: `${lockEmoji}   **ticket closed in ${guild.name}**`,
        body:
          `${sp}   **ticket**  ·  #${String(updated.num).padStart(4, '0')} (${updated.panel_name})\n` +
          `${sp}   **closed by**  ·  <@${updated.closed_by}>\n\n` +
          `${getEmoji(cfg, 'scroll')}   **reason**\n> *${updated.close_reason}*` +
          (tCfg.enable_feedback ? `\n\n-# tap a rating below to review the support you received` : ''),
        innerRows: dmRows,
        accentColor: getEmbedColor(cfg),
      });
      await sendV2(opener, dmPanel, { guildId: guild.id, allowedMentions: { parse: [] } }).catch(() => {});
    }
  }

  const ch = guild.channels.cache.get(updated.channel_id)
    || await guild.channels.fetch(updated.channel_id).catch(() => null);
  if (ch) {
    if (tCfg.close_mode === 'delete') {
      await sendV2(ch, v2Notice(`${check}   ticket closed — deleting channel in **5 seconds**...`), { guildId: guild.id }).catch(() => {});
      const t = setTimeout(() => ch.delete(`Ticket #${updated.num} closed & auto-deleted`).catch(() => {}), 5_000);
      if (typeof t.unref === 'function') t.unref();
    } else if (ch.isThread?.()) {
      await ch.setLocked(true, `Ticket #${updated.num} closed`).catch(() => {});
      await ch.setArchived(true, `Ticket #${updated.num} closed`).catch(() => {});
    } else {
      await ch.permissionOverwrites?.edit(updated.user_id, { SendMessages: false }, { reason: `Ticket #${updated.num} closed` }).catch(() => {});
      const closedCat = panel?.closed_category_id || tCfg.default_closed_category_id;
      if (closedCat && guild.channels.cache.has(closedCat)) {
        await ch.setParent(closedCat, { lockPermissions: false }).catch(() => {});
      }
      const trBtn = new ButtonBuilder().setLabel('Web Transcript').setStyle(ButtonStyle.Link).setURL(webUrl);
      const reopenBtn = new ButtonBuilder().setCustomId(`tkt:reopen:${updated.id}`).setLabel('Reopen').setStyle(ButtonStyle.Secondary);
      const delBtn = new ButtonBuilder().setCustomId(`tkt:delete:${updated.id}`).setLabel('Delete').setStyle(ButtonStyle.Danger);
      await sendV2(ch, v2ModPanel({
        title: `${lockEmoji}   **ticket closed**`,
        body: `${sp}   closed by <@${updated.closed_by}>  ·  reason: *${updated.close_reason}*`,
        innerRows: [new ActionRowBuilder().addComponents(trBtn, reopenBtn, delBtn)],
        accentColor: getEmbedColor(cfg),
      }), { guildId: guild.id, allowedMentions: { parse: [] } }).catch(() => {});
    }
  }

  logInfo('TICKET', `[${guild.name}] #${updated.num} closed by ${actorUser?.tag || actorUser?.id}`);
  return { ok: true, ticket: updated, webUrl };
}

async function reopenTicket(guild, ticket, actorUser) {
  const tCfg = getTicketConfig(guild.id);
  const panel = tCfg.panels.find(p => p.id === ticket.panel_id) || null;
  const updated = DB.upsertTicket(guild.id, {
    ...ticket,
    status: 'open',
    closed_by: null,
    closed_at: null,
    close_reason: null,
    last_activity_at: Date.now(),
  });

  const ch = guild.channels.cache.get(updated.channel_id)
    || await guild.channels.fetch(updated.channel_id).catch(() => null);
  if (ch) {
    if (ch.isThread?.()) {
      await ch.setArchived(false, `Ticket #${updated.num} reopened`).catch(() => {});
      await ch.setLocked(false, `Ticket #${updated.num} reopened`).catch(() => {});
    } else {
      await ch.permissionOverwrites?.edit(updated.user_id, buildCreatorReopenEdit(panel), { reason: `Ticket #${updated.num} reopened` }).catch(() => {});
      if (panel?.category_id && guild.channels.cache.has(panel.category_id)) {
        await ch.setParent(panel.category_id, { lockPermissions: false }).catch(() => {});
      }
    }
  }

  await refreshTicketWelcomeMessage(guild, updated);
  return { ok: true, ticket: updated };
}

async function deleteTicket(guild, ticket, actorUser) {
  const tCfg = getTicketConfig(guild.id);
  const cfg = DB.getConfig(guild.id);
  const check = getEmoji(cfg, 'check');

  if (ticket.status !== 'closed') {
    const updated = DB.upsertTicket(guild.id, {
      ...ticket,
      status: 'closed',
      closed_by: actorUser?.id || guild.client.user.id,
      closed_at: Date.now(),
      close_reason: ticket.close_reason || 'Deleted by staff',
    });
    await captureTicketTranscript(guild, updated);
  }

  const ch = guild.channels.cache.get(ticket.channel_id)
    || await guild.channels.fetch(ticket.channel_id).catch(() => null);
  if (ch) {
    await sendV2(ch, v2Notice(`${check}   deleting ticket channel in **3 seconds**...`), { guildId: guild.id }).catch(() => {});
    const t = setTimeout(() => ch.delete(`Ticket #${ticket.num} deleted by ${actorUser?.tag || actorUser?.id}`).catch(() => {}), 3_000);
    if (typeof t.unref === 'function') t.unref();
  }
  logInfo('TICKET', `[${guild.name}] #${ticket.num} deleted by ${actorUser?.tag || actorUser?.id}`);
  return { ok: true };
}

// ── Interactions: Buttons, Select Menus & Modals ────────────────
function buildOpenModal(panel) {
  const modal = new ModalBuilder()
    .setCustomId(`tkt:modal:open:${panel.id}`)
    .setTitle(panel.name.slice(0, 45));
  for (const q of (panel.form_questions || []).slice(0, 5)) {
    const input = new TextInputBuilder()
      .setCustomId(`q:${q.id}`)
      .setLabel(q.label.slice(0, 45))
      .setStyle(q.style === 'paragraph' ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(q.required !== false);
    if (q.placeholder) input.setPlaceholder(q.placeholder.slice(0, 100));
    modal.addComponents(new ActionRowBuilder().addComponents(input));
  }
  return modal;
}

async function handleOpenTrigger(interaction, panelId) {
  const tCfg = getTicketConfig(interaction.guild.id);
  const cfg = DB.getConfig(interaction.guild.id);
  const panel = tCfg.panels.find(p => p.id === panelId);
  if (!panel) {
    return replyV2(interaction, v2Notice(`${getEmoji(cfg, 'cross')}   this ticket panel no longer exists.`), { ephemeral: true });
  }

  const eligibility = checkTicketEligibility(interaction.guild, interaction.member, panel, tCfg);
  if (!eligibility.ok) {
    return replyV2(interaction, v2Notice(eligibility.error), { ephemeral: true, allowedMentions: { parse: [] } });
  }

  if (panel.form_questions?.length > 0) {
    return interaction.showModal(buildOpenModal(panel));
  }

  await interaction.deferReply({ ephemeral: true });
  const res = await openTicketFromPanel(interaction.guild, interaction.member, panel, [], { sourceChannel: interaction.channel });
  if (!res.ok) return replyV2(interaction, v2Notice(res.error), { ephemeral: true, allowedMentions: { parse: [] } });
  return replyV2(interaction, v2Notice(
    `${getEmoji(cfg, 'check')}   opened your ticket in <#${res.channel.id}>.`
  ), { ephemeral: true });
}

async function handleTicketButton(interaction) {
  const id = interaction.customId || '';
  if (!id.startsWith('tkt:')) return false;

  const parts = id.split(':');
  const action = parts[1];
  const cfg = DB.getConfig(interaction.guild?.id);

  // DM rating feedback button: tkt:rate:<guildId>:<ticketId>:<stars>
  if (action === 'rate') {
    const [, , gid, ticketId, starsRaw] = parts;
    const stars = Math.max(1, Math.min(5, parseInt(starsRaw, 10) || 5));
    const modal = new ModalBuilder()
      .setCustomId(`tkt:modal:rate:${gid}:${ticketId}:${stars}`)
      .setTitle(`Rate Ticket (${stars}/5 Stars)`);
    modal.addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('comment')
        .setLabel('Optional feedback for our team')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(false)
        .setPlaceholder('How was the support experience?')
        .setMaxLength(500)
    ));
    await interaction.showModal(modal);
    return true;
  }

  if (!interaction.guild) return true;
  const gid = interaction.guild.id;
  const tCfg = getTicketConfig(gid);
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');

  if (action === 'open') {
    await handleOpenTrigger(interaction, parts[2]);
    return true;
  }

  const ticketId = parts[2];
  const ticket = DB.getTicket(gid, ticketId);
  if (!ticket) {
    await replyV2(interaction, v2Notice(`${cross}   ticket record not found.`), { ephemeral: true });
    return true;
  }
  const panel = tCfg.panels.find(p => p.id === ticket.panel_id) || null;
  const isStaff = isTicketStaff(interaction.member, cfg, panel, tCfg);

  if (action === 'claim' || action === 'unclaim') {
    if (!isStaff) {
      await replyV2(interaction, v2Notice(`${cross}   only support staff can claim tickets.`), { ephemeral: true });
      return true;
    }
    const claiming = action === 'claim';
    const updated = DB.upsertTicket(gid, {
      ...ticket,
      claimed_by: claiming ? interaction.user.id : null,
      claimed_at: claiming ? Date.now() : null,
    });
    await refreshTicketWelcomeMessage(interaction.guild, updated);
    await replyV2(interaction, v2Notice(
      claiming
        ? `${check}   ticket claimed by <@${interaction.user.id}>.`
        : `${check}   ticket unclaimed.`
    ), { allowedMentions: { parse: [] } });
    return true;
  }

  if (action === 'close') {
    if (!isStaff && interaction.user.id !== ticket.user_id) {
      await replyV2(interaction, v2Notice(`${cross}   only support staff or the ticket opener can close this ticket.`), { ephemeral: true });
      return true;
    }
    if (ticket.status === 'closed') {
      await replyV2(interaction, v2Notice(`${cross}   this ticket is already closed.`), { ephemeral: true });
      return true;
    }
    if (tCfg.require_close_reason) {
      const modal = new ModalBuilder()
        .setCustomId(`tkt:modal:closereason:${ticket.id}`)
        .setTitle(`Close Ticket #${String(ticket.num).padStart(4, '0')}`);
      modal.addComponents(new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('reason')
          .setLabel('Close Reason')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setPlaceholder('Issue resolved, duplicate, inactive...')
          .setMaxLength(300)
      ));
      await interaction.showModal(modal);
      return true;
    }
    if (tCfg.confirm_close) {
      const cBtn = new ButtonBuilder().setCustomId(`tkt:closeconfirm:${ticket.id}`).setLabel('Confirm Close').setStyle(ButtonStyle.Danger);
      const xBtn = new ButtonBuilder().setCustomId(`tkt:closecancel:${ticket.id}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary);
      await replyV2(interaction, v2ModPanel({
        title: `${getEmoji(cfg, 'modWarn')}   **confirm close**`,
        body: `are you sure you want to close ticket **#${String(ticket.num).padStart(4, '0')}**?`,
        innerRows: [new ActionRowBuilder().addComponents(cBtn, xBtn)],
        accentColor: getEmbedColor(cfg),
      }), { ephemeral: true });
      return true;
    }

    await interaction.deferReply({ ephemeral: true });
    await finalizeCloseTicket(interaction.guild, ticket, interaction.user, 'Closed via button');
    await replyV2(interaction, v2Notice(`${check}   ticket closed.`), { ephemeral: true });
    return true;
  }

  if (action === 'closeconfirm') {
    await interaction.deferUpdate().catch(() => {});
    await finalizeCloseTicket(interaction.guild, ticket, interaction.user, 'Closed via confirmation');
    return true;
  }

  if (action === 'closecancel' || action === 'reqcancel') {
    await interaction.update(v2Payload(v2Notice(`${check}   close request cancelled.`), { guildId: gid })).catch(() => {});
    return true;
  }

  if (action === 'reqaccept') {
    await interaction.deferUpdate().catch(() => {});
    await finalizeCloseTicket(interaction.guild, ticket, interaction.user, ticket.requested_close_reason || 'Accepted close request');
    return true;
  }

  if (action === 'reopen') {
    if (!isStaff) {
      await replyV2(interaction, v2Notice(`${cross}   only support staff can reopen tickets.`), { ephemeral: true });
      return true;
    }
    await interaction.deferReply({ ephemeral: true });
    await reopenTicket(interaction.guild, ticket, interaction.user);
    await replyV2(interaction, v2Notice(`${check}   ticket reopened.`), { ephemeral: true });
    return true;
  }

  if (action === 'delete') {
    if (!isStaff) {
      await replyV2(interaction, v2Notice(`${cross}   only support staff can delete tickets.`), { ephemeral: true });
      return true;
    }
    await interaction.deferReply({ ephemeral: true });
    await deleteTicket(interaction.guild, ticket, interaction.user);
    await replyV2(interaction, v2Notice(`${check}   ticket scheduled for deletion.`), { ephemeral: true });
    return true;
  }

  return true;
}

async function handleTicketSelect(interaction) {
  const id = interaction.customId || '';
  if (!id.startsWith('tkt:')) return false;
  const chosenPanelId = interaction.values?.[0];
  if (!chosenPanelId) return true;
  await handleOpenTrigger(interaction, chosenPanelId);
  return true;
}

async function handleTicketModal(interaction) {
  const id = interaction.customId || '';
  if (!id.startsWith('tkt:modal:')) return false;
  const parts = id.split(':');
  const sub = parts[2];

  if (sub === 'rate') {
    const [, , , gid, ticketId, starsRaw] = parts;
    const stars = Math.max(1, Math.min(5, parseInt(starsRaw, 10) || 5));
    const comment = interaction.fields.getTextInputValue('comment')?.trim() || '';
    const ticket = DB.getTicket(gid, ticketId);
    if (ticket) {
      DB.upsertTicket(gid, { ...ticket, rating: stars, rating_comment: comment });
      const tr = DB.loadTranscriptFile(gid, ticketId);
      if (tr) {
        tr.rating = stars;
        tr.rating_comment = comment;
        DB.saveTranscriptFile(gid, ticketId, tr);
      }
    }
    const cfg = DB.getConfig(gid);
    await replyV2(interaction, v2Notice(
      `${getEmoji(cfg, 'check')}   thank you for rating **${'★'.repeat(stars)}${'☆'.repeat(5 - stars)}**${comment ? ` — *"${comment}"*` : ''}!`
    ), { ephemeral: true });
    return true;
  }

  if (!interaction.guild) return true;
  const gid = interaction.guild.id;
  const cfg = DB.getConfig(gid);
  const tCfg = getTicketConfig(gid);

  if (sub === 'open') {
    const panelId = parts[3];
    const panel = tCfg.panels.find(p => p.id === panelId);
    if (!panel) {
      await replyV2(interaction, v2Notice(`${getEmoji(cfg, 'cross')}   panel not found.`), { ephemeral: true });
      return true;
    }
    const answers = (panel.form_questions || []).map(q => ({
      id: q.id,
      label: q.label,
      value: interaction.fields.getTextInputValue(`q:${q.id}`)?.trim() || '',
    }));
    await interaction.deferReply({ ephemeral: true });
    const res = await openTicketFromPanel(interaction.guild, interaction.member, panel, answers, { sourceChannel: interaction.channel });
    if (!res.ok) return replyV2(interaction, v2Notice(res.error), { ephemeral: true, allowedMentions: { parse: [] } });
    await replyV2(interaction, v2Notice(`${getEmoji(cfg, 'check')}   opened your ticket in <#${res.channel.id}>.`), { ephemeral: true });
    return true;
  }

  if (sub === 'closereason') {
    const ticketId = parts[3];
    const ticket = DB.getTicket(gid, ticketId);
    if (!ticket) {
      await replyV2(interaction, v2Notice(`${getEmoji(cfg, 'cross')}   ticket not found.`), { ephemeral: true });
      return true;
    }
    const reason = interaction.fields.getTextInputValue('reason')?.trim() || 'Resolved';
    await interaction.deferReply({ ephemeral: true });
    await finalizeCloseTicket(interaction.guild, ticket, interaction.user, reason);
    await replyV2(interaction, v2Notice(`${getEmoji(cfg, 'check')}   ticket closed.`), { ephemeral: true });
    return true;
  }

  return true;
}

// ── Quick Setup ─────────────────────────────────────────────────
async function executeTicketQuickSetup(guild, channel) {
  const botMember = guild.members.me;
  let cat = guild.channels.cache.find(c => c.type === ChannelType.GuildCategory && /^tickets$/i.test(c.name));
  if (!cat && botMember?.permissions?.has?.(P.ManageChannels)) {
    cat = await guild.channels.create({
      name: 'Tickets',
      type: ChannelType.GuildCategory,
      reason: 'Zuko Ticket Quick Setup',
    }).catch(() => null);
  }

  const tCfg = getTicketConfig(guild.id);
  const existingIdx = tCfg.panels.findIndex(p => p.id === 'support');
  const panel = normalizePanel({
    ...(existingIdx >= 0 ? tCfg.panels[existingIdx] : {}),
    id: 'support',
    name: 'General Support',
    description: 'Open a support ticket with our staff team.',
    category_id: cat?.id || tCfg.panels[existingIdx]?.category_id || null,
  });

  if (existingIdx >= 0) tCfg.panels[existingIdx] = panel;
  else tCfg.panels.push(panel);
  saveTicketConfig(guild.id, { enabled: true, panels: tCfg.panels });

  let posted = null;
  if (channel?.isTextBased?.()) {
    posted = await deployTicketPanel(guild, panel.id, channel.id);
  }
  return { panel, category: cat, posted };
}

// ── Slash & Prefix Handlers ─────────────────────────────────────
async function handleTicketSlash(interaction) {
  const cmd = interaction.commandName;
  if (cmd !== 'ticket' && cmd !== 'new') return false;

  const guild = interaction.guild;
  const gid = guild.id;
  const cfg = DB.getConfig(gid);
  const tCfg = getTicketConfig(gid);
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');
  const sp = getEmoji(cfg, 'sparkle');
  const mail = getEmoji(cfg, 'modMail');

  if (cmd === 'new') {
    const chosenId = interaction.options.getString('panel');
    if (chosenId) {
      await handleOpenTrigger(interaction, chosenId);
      return true;
    }
    if (!tCfg.panels.length) {
      await replyV2(interaction, v2Notice(`${cross}   no ticket panels configured yet — admins can run \`/ticket quicksetup\`.`), { ephemeral: true });
      return true;
    }
    if (tCfg.panels.length === 1) {
      await handleOpenTrigger(interaction, tCfg.panels[0].id);
      return true;
    }
    const sel = new StringSelectMenuBuilder()
      .setCustomId('tkt:select:quicknew')
      .setPlaceholder('Choose a ticket category...');
    for (const p of tCfg.panels.slice(0, 25)) {
      const opt = { label: p.name.slice(0, 100), value: p.id, description: (p.description || 'Open ticket').slice(0, 100) };
      const pe = resolvePanelEmoji(p.emoji, cfg);
      if (pe) opt.emoji = pe;
      sel.addOptions(opt);
    }
    await replyV2(interaction, v2ModPanel({
      title: `${mail}   **open a ticket**`,
      body: `${sp}   pick a category below to create a ticket.`,
      innerRows: [new ActionRowBuilder().addComponents(sel)],
      accentColor: getEmbedColor(cfg),
    }), { ephemeral: true });
    return true;
  }

  const group = interaction.options.getSubcommandGroup(false);
  const sub = interaction.options.getSubcommand(true);

  if (sub === 'set-url') {
    if (!isOwner(interaction.user.id)) {
      await replyV2(interaction, v2Notice(`${cross}   only the **bot owner** can change the global dashboard URL.`), { ephemeral: true });
      return true;
    }
    if (interaction.options.getBoolean('clear')) {
      DB.setBotWebUrl(null);
      await replyV2(interaction, v2Notice(`${check}   cleared custom dashboard URL.`), { ephemeral: true });
      return true;
    }
    const raw = (interaction.options.getString('url') || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[a-z0-9.-]+(?::\d+)?(?:\/.*)?$/i.test(raw)) {
      await replyV2(interaction, v2Notice(`${cross}   enter a valid \`https://...\` or \`http://...\` URL (example: \`https://your-bot.apps.bot-hosting.cloud\`).`), { ephemeral: true });
      return true;
    }
    const saved = DB.setBotWebUrl(raw);
    const dashUrl = signDashboardUrl(gid, 'tickets', interaction.user.id);
    await replyV2(interaction, v2ModPanel({
      title: `${check}   **dashboard url saved**`,
      body: `${sp}   **public url**  ·  \`${saved}\`\n${sp}   **dashboard**  ·  ${dashUrl}`,
      innerRows: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('Open Zuko Ticket Dashboard').setStyle(ButtonStyle.Link).setURL(dashUrl)
      )],
      accentColor: getEmbedColor(cfg),
    }), { ephemeral: true });
    return true;
  }

  if (sub === 'dashboard') {
    if (!isOwnerOrAdmin(interaction.member, cfg)) {
      await replyV2(interaction, v2Notice(`${cross}   only admins or the server owner can access the web dashboard.`), { ephemeral: true });
      return true;
    }
    if (interaction.options.getBoolean('regenerate')) {
      if (!isOwner(interaction.user.id)) {
        await replyV2(interaction, v2Notice(`${cross}   only the **bot owner** can regenerate global web session secrets.`), { ephemeral: true });
        return true;
      }
      DB.regenerateWebSecret();
    }
    const url = signDashboardUrl(gid, 'tickets', interaction.user.id);
    const setupNote = !hasConfiguredPublicUrl()
      ? `\n\n-# first time on bot-hosting.net? go to **Domains → Activate domains** in your bot panel, then run \`/ticket set-url url:https://your-domain.apps.bot-hosting.cloud\``
      : '';
    const linkBtn = new ButtonBuilder().setLabel('Open Zuko Ticket Dashboard').setStyle(ButtonStyle.Link).setURL(url);
    await replyV2(interaction, v2ModPanel({
      title: `${mail}   **zuko ticket web dashboard**`,
      subtitle: 'panels  ·  forms  ·  multi-panels  ·  categories  ·  transcripts',
      body:
        `${sp}   **your personal dashboard link** *(bound to your Discord admin account)*\n` +
        `▸ ${url}\n\n` +
        `-# customize tickets and all other Zuko modules straight from the webpage${setupNote}`,
      innerRows: [new ActionRowBuilder().addComponents(linkBtn)],
      footer: 'links verify your live admin permissions · /dashboard opens all sections',
      accentColor: getEmbedColor(cfg),
    }), { ephemeral: true });
    return true;
  }

  if (sub === 'quicksetup') {
    if (!isOwnerOrAdmin(interaction.member, cfg)) {
      await replyV2(interaction, v2Notice(`${cross}   only admins or the server owner can run quicksetup.`), { ephemeral: true });
      return true;
    }
    await interaction.deferReply({ ephemeral: true });
    const res = await executeTicketQuickSetup(guild, interaction.channel);
    const url = signDashboardUrl(gid, 'tickets', interaction.user.id);
    await replyV2(interaction, v2ModPanel({
      title: `${check}   **ticket system ready**`,
      body:
        `${sp}   **default panel**  ·  \`${res.panel.name}\` posted in <#${interaction.channel.id}>\n` +
        `${sp}   **category**  ·  ${res.category ? `<#${res.category.id}>` : '*configure in dashboard*'}\n` +
        `${sp}   **web customizer**  ·  ${url}`,
      innerRows: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('Customize on Webpage').setStyle(ButtonStyle.Link).setURL(url)
      )],
      accentColor: getEmbedColor(cfg),
    }), { ephemeral: true });
    return true;
  }

  if (group === 'panel') {
    if (!isOwnerOrAdmin(interaction.member, cfg)) {
      await replyV2(interaction, v2Notice(`${cross}   only admins or the server owner can manage ticket panels.`), { ephemeral: true });
      return true;
    }
    if (sub === 'list') {
      const pLines = tCfg.panels.length
        ? tCfg.panels.map(p => {
            const reqText = p.required_role_ids?.length
              ? ` · req: ${p.required_role_ids.map(r => `<@&${r}>`).join(', ')}`
              : '';
            return `▸ \`${p.id}\`  ·  **${p.name}** *(${p.mode}, ${p.form_questions?.length || 0} form qs${reqText})*`;
          }).join('\n')
        : '*no panels yet — run `/ticket quicksetup` or open `/ticket dashboard`.*';
      await replyV2(interaction, v2ModPanel({
        title: `${mail}   **ticket panels (${tCfg.panels.length})**`,
        body: pLines,
        accentColor: getEmbedColor(cfg),
      }), { ephemeral: true, allowedMentions: { parse: [] } });
      return true;
    }
    if (sub === 'require-role') {
      const panelId = interaction.options.getString('panel', true);
      const act = interaction.options.getString('action', true);
      const role = interaction.options.getRole('role');
      const idx = tCfg.panels.findIndex(p => p.id === panelId);
      if (idx === -1) {
        await replyV2(interaction, v2Notice(`${cross}   panel \`${panelId}\` not found.`), { ephemeral: true });
        return true;
      }
      const curPanel = tCfg.panels[idx];
      let nextIds = [...(curPanel.required_role_ids || [])];
      if (act === 'clear') {
        nextIds = [];
      } else {
        if (!role) {
          await replyV2(interaction, v2Notice(`${cross}   pick a **role** when adding or removing a required role.`), { ephemeral: true });
          return true;
        }
        if (act === 'add') {
          if (!nextIds.includes(role.id)) nextIds.push(role.id);
        } else {
          nextIds = nextIds.filter(r => r !== role.id);
        }
      }
      tCfg.panels[idx] = normalizePanel({ ...curPanel, required_role_ids: nextIds });
      saveTicketConfig(gid, { panels: tCfg.panels });
      const summary = nextIds.length
        ? nextIds.map(r => `<@&${r}>`).join(', ')
        : '*none (everyone allowed)*';
      await replyV2(interaction, v2Notice(
        `${check}   required roles for **${curPanel.name}**: ${summary}`
      ), { ephemeral: true, allowedMentions: { parse: [] } });
      return true;
    }
    if (sub === 'send') {
      const panelId = interaction.options.getString('panel', true);
      const targetCh = interaction.options.getChannel('channel') || interaction.channel;
      const res = await deployTicketPanel(guild, panelId, targetCh.id);
      await replyV2(interaction, v2Notice(
        res.ok ? `${check}   posted panel **${res.panel.name}** in <#${targetCh.id}>.` : `${cross}   ${res.error}`
      ), { ephemeral: true });
      return true;
    }
  }

  if (sub === 'open') {
    const panelId = interaction.options.getString('panel') || tCfg.panels[0]?.id;
    if (!panelId) {
      await replyV2(interaction, v2Notice(`${cross}   no ticket panels configured yet.`), { ephemeral: true });
      return true;
    }
    await handleOpenTrigger(interaction, panelId);
    return true;
  }

  // Ticket-channel-scoped commands
  const ticket = DB.getTicketByChannel(gid, interaction.channelId);
  if (!ticket) {
    await replyV2(interaction, v2Notice(`${cross}   run this command inside a ticket channel or thread.`), { ephemeral: true });
    return true;
  }
  const panel = tCfg.panels.find(p => p.id === ticket.panel_id) || null;
  const isStaff = isTicketStaff(interaction.member, cfg, panel, tCfg);

  if (sub === 'claim' || sub === 'unclaim') {
    if (!isStaff) {
      await replyV2(interaction, v2Notice(`${cross}   only support staff can claim tickets.`), { ephemeral: true });
      return true;
    }
    const claiming = sub === 'claim';
    const updated = DB.upsertTicket(gid, {
      ...ticket,
      claimed_by: claiming ? interaction.user.id : null,
      claimed_at: claiming ? Date.now() : null,
    });
    await refreshTicketWelcomeMessage(guild, updated);
    await replyV2(interaction, v2Notice(
      claiming ? `${check}   ticket claimed by <@${interaction.user.id}>.` : `${check}   ticket unclaimed.`
    ), { allowedMentions: { parse: [] } });
    return true;
  }

  if (sub === 'close') {
    if (!isStaff && interaction.user.id !== ticket.user_id) {
      await replyV2(interaction, v2Notice(`${cross}   only support staff or the opener can close this ticket.`), { ephemeral: true });
      return true;
    }
    const reason = interaction.options.getString('reason') || 'Closed by staff';
    await interaction.deferReply({ ephemeral: true });
    await finalizeCloseTicket(guild, ticket, interaction.user, reason);
    await replyV2(interaction, v2Notice(`${check}   ticket closed.`), { ephemeral: true });
    return true;
  }

  if (sub === 'requestclose') {
    if (!isStaff) {
      await replyV2(interaction, v2Notice(`${cross}   only support staff can request ticket closure.`), { ephemeral: true });
      return true;
    }
    const reason = interaction.options.getString('reason') || 'Issue appears resolved';
    const hours = interaction.options.getInteger('auto_hours') || 0;
    const autoAt = hours > 0 ? Date.now() + hours * 3_600_000 : null;
    DB.upsertTicket(gid, { ...ticket, requested_close_reason: reason, requested_close_at: autoAt });
    const acceptBtn = new ButtonBuilder().setCustomId(`tkt:reqaccept:${ticket.id}`).setLabel('Accept & Close').setStyle(ButtonStyle.Danger);
    const cancelBtn = new ButtonBuilder().setCustomId(`tkt:reqcancel:${ticket.id}`).setLabel('Keep Open').setStyle(ButtonStyle.Secondary);
    await replyV2(interaction, v2ModPanel({
      title: `${getEmoji(cfg, 'modWarn')}   **close requested**`,
      body: `<@${ticket.user_id}> — staff requested to close this ticket.\n> *${reason}*` + (autoAt ? `\n-# auto-closes <t:${Math.floor(autoAt / 1000)}:R> if left unanswered` : ''),
      innerRows: [new ActionRowBuilder().addComponents(acceptBtn, cancelBtn)],
      accentColor: getEmbedColor(cfg),
    }), { allowedMentions: { users: [ticket.user_id] } });
    return true;
  }

  if (sub === 'reopen') {
    if (!isStaff) return replyV2(interaction, v2Notice(`${cross}   staff only.`), { ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    await reopenTicket(guild, ticket, interaction.user);
    await replyV2(interaction, v2Notice(`${check}   ticket reopened.`), { ephemeral: true });
    return true;
  }

  if (sub === 'delete') {
    if (!isStaff) return replyV2(interaction, v2Notice(`${cross}   staff only.`), { ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    await deleteTicket(guild, ticket, interaction.user);
    await replyV2(interaction, v2Notice(`${check}   deleting ticket...`), { ephemeral: true });
    return true;
  }

  if (sub === 'add' || sub === 'remove') {
    if (!isStaff) return replyV2(interaction, v2Notice(`${cross}   staff only.`), { ephemeral: true });
    const targetUser = interaction.options.getUser('user');
    const targetRole = interaction.options.getRole('role');
    if (!targetUser && !targetRole) {
      await replyV2(interaction, v2Notice(`${cross}   pick a **user** or **role**.`), { ephemeral: true });
      return true;
    }
    const adding = sub === 'add';
    const ch = interaction.channel;
    if (ch.isThread?.()) {
      if (targetUser) {
        if (adding) await ch.members.add(targetUser.id).catch(() => {});
        else await ch.members.remove(targetUser.id).catch(() => {});
      }
    } else {
      const targetId = targetUser?.id || targetRole?.id;
      if (adding) {
        await ch.permissionOverwrites.edit(targetId, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true }).catch(() => {});
      } else {
        await ch.permissionOverwrites.delete(targetId).catch(() => {});
      }
    }
    const mention = targetUser ? `<@${targetUser.id}>` : `<@&${targetRole.id}>`;
    await replyV2(interaction, v2Notice(
      `${check}   ${adding ? 'added' : 'removed'} ${mention} ${adding ? 'to' : 'from'} this ticket.`
    ), { allowedMentions: { parse: [] } });
    return true;
  }

  if (sub === 'rename') {
    if (!isStaff) return replyV2(interaction, v2Notice(`${cross}   staff only.`), { ephemeral: true });
    const raw = interaction.options.getString('name', true);
    const cleaned = raw.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90);
    if (!cleaned) return replyV2(interaction, v2Notice(`${cross}   provide a valid channel name.`), { ephemeral: true });
    await interaction.channel.setName(cleaned).catch(() => {});
    await replyV2(interaction, v2Notice(`${check}   renamed ticket to **#${cleaned}**.`));
    return true;
  }

  if (sub === 'move') {
    if (!isStaff) return replyV2(interaction, v2Notice(`${cross}   staff only.`), { ephemeral: true });
    if (interaction.channel.isThread?.()) {
      await replyV2(interaction, v2Notice(`${cross}   thread tickets cannot be moved between categories.`), { ephemeral: true });
      return true;
    }
    const cat = interaction.options.getChannel('category', true);
    await interaction.channel.setParent(cat.id, { lockPermissions: false }).catch(() => {});
    await replyV2(interaction, v2Notice(`${check}   moved ticket to **${cat.name}**.`));
    return true;
  }

  if (sub === 'priority') {
    if (!isStaff) return replyV2(interaction, v2Notice(`${cross}   staff only.`), { ephemeral: true });
    const level = interaction.options.getString('level', true);
    const updated = DB.upsertTicket(gid, { ...ticket, priority: level });
    await refreshTicketWelcomeMessage(guild, updated);
    await replyV2(interaction, v2Notice(`${check}   ticket priority set to **${level}**.`));
    return true;
  }

  if (sub === 'transcript') {
    if (!isStaff && interaction.user.id !== ticket.user_id) {
      await replyV2(interaction, v2Notice(`${cross}   no permission to export this transcript.`), { ephemeral: true });
      return true;
    }
    await interaction.deferReply({ ephemeral: true });
    const tr = await captureTicketTranscript(guild, ticket);
    const url = signTranscriptUrl(gid, ticket.id);
    const att = new AttachmentBuilder(Buffer.from(renderStandaloneTranscriptHtml(tr), 'utf8'), {
      name: `ticket-${String(ticket.num).padStart(4, '0')}.html`,
    });
    const linkBtn = new ButtonBuilder().setLabel('View Web Transcript').setStyle(ButtonStyle.Link).setURL(url);
    await interaction.editReply({
      ...v2Payload(v2ModPanel({
        title: `${getEmoji(cfg, 'scroll')}   **transcript generated**`,
        body: `${sp}   captured **${tr.messages.length}** message(s) for ticket **#${String(ticket.num).padStart(4, '0')}**.`,
        innerRows: [new ActionRowBuilder().addComponents(linkBtn)],
        accentColor: getEmbedColor(cfg),
      }), { ephemeral: true, guildId: gid }),
      files: [att],
    }).catch(() => {});
    return true;
  }

  return true;
}

function handleTicketAutocomplete(interaction) {
  if (interaction.commandName !== 'ticket' && interaction.commandName !== 'new') return false;
  const focused = interaction.options.getFocused(true);
  if (focused?.name !== 'panel') return false;
  const tCfg = getTicketConfig(interaction.guild.id);
  const q = String(focused.value || '').toLowerCase();
  const hits = tCfg.panels
    .filter(p => !q || p.id.includes(q) || p.name.toLowerCase().includes(q))
    .slice(0, 25)
    .map(p => ({ name: `${p.name} (${p.id})`.slice(0, 100), value: p.id }));
  interaction.respond(hits).catch(() => {});
  return true;
}

async function handleTicketPrefix(message, command, args, cfg) {
  const ticketCmds = ['ticket', 'tickets', 'new', 'close', 'claim', 'unclaim', 'tadd', 'tremove', 'trename', 'transcript'];
  if (!ticketCmds.includes(command)) return false;

  const gid = message.guild.id;
  const px = getPrefix(cfg);
  const cross = getEmoji(cfg, 'cross');
  const check = getEmoji(cfg, 'check');
  const tCfg = getTicketConfig(gid);

  if (command === 'ticket' || command === 'tickets') {
    const sub = String(args[0] || '').toLowerCase();
    if (sub === 'dashboard' || sub === 'web' || sub === 'panel' && !args[1]) {
      if (!isOwnerOrAdmin(message.member, cfg)) {
        await replyV2(message, v2Notice(`${cross}   admins only.`));
        return true;
      }
      const url = signDashboardUrl(gid, 'tickets', message.author.id);
      if (isOAuthConfigured()) {
        await replyV2(message, v2ModPanel({
          title: `${getEmoji(cfg, 'modMail')}   **ticket web dashboard**`,
          body: `${getEmoji(cfg, 'sparkle')}   sign in with Discord to customize **${message.guild.name}** tickets:\n▸ ${url}`,
          innerRows: [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setLabel('Open Ticket Dashboard').setStyle(ButtonStyle.Link).setURL(url)
          )],
          accentColor: getEmbedColor(cfg),
        }));
        return true;
      }
      await sendV2(message.author, v2ModPanel({
        title: `${getEmoji(cfg, 'modMail')}   **ticket web customizer**`,
        body: `${getEmoji(cfg, 'sparkle')}   **your personal link**  ·  ${url}`,
        innerRows: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setLabel('Open Dashboard').setStyle(ButtonStyle.Link).setURL(url)
        )],
        accentColor: getEmbedColor(cfg),
      }), { guildId: gid }).catch(() => {});
      await replyV2(message, v2Notice(`${check}   sent your private dashboard link to your DMs *(or run \`/dashboard\`)* .`));
      return true;
    }
    if (sub === 'quicksetup') {
      if (!isOwnerOrAdmin(message.member, cfg)) {
        await replyV2(message, v2Notice(`${cross}   admins only.`));
        return true;
      }
      const res = await executeTicketQuickSetup(message.guild, message.channel);
      await replyV2(message, v2Notice(`${check}   ticket panel **${res.panel.name}** created & posted in <#${message.channel.id}>. run \`/ticket dashboard\` to customize it on the web.`));
      return true;
    }
    // Route `-ticket claim`, `-ticket close`, etc.
    command = sub || 'new';
    args = args.slice(1);
  }

  if (command === 'new') {
    const targetId = (args[0] || '').toLowerCase();
    const panel = (targetId && tCfg.panels.find(p => p.id === targetId || p.name.toLowerCase().includes(targetId))) || tCfg.panels[0];
    if (!panel) {
      await replyV2(message, v2Notice(`${cross}   no ticket panels configured — admins can run \`${px}ticket quicksetup\`.`));
      return true;
    }
    const res = await openTicketFromPanel(message.guild, message.member, panel, [], { sourceChannel: message.channel });
    await replyV2(message, v2Notice(res.ok ? `${check}   opened your ticket in <#${res.channel.id}>.` : res.error), { allowedMentions: { parse: [] } });
    return true;
  }

  const ticket = DB.getTicketByChannel(gid, message.channel.id);
  if (!ticket) {
    await replyV2(message, v2Notice(`${cross}   this command can only be used inside a ticket channel.`));
    return true;
  }
  const panel = tCfg.panels.find(p => p.id === ticket.panel_id) || null;
  const isStaff = isTicketStaff(message.member, cfg, panel, tCfg);

  if (command === 'claim' || command === 'unclaim') {
    if (!isStaff) { await replyV2(message, v2Notice(`${cross}   staff only.`)); return true; }
    const claiming = command === 'claim';
    const updated = DB.upsertTicket(gid, { ...ticket, claimed_by: claiming ? message.author.id : null, claimed_at: claiming ? Date.now() : null });
    await refreshTicketWelcomeMessage(message.guild, updated);
    await replyV2(message, v2Notice(claiming ? `${check}   claimed by <@${message.author.id}>.` : `${check}   unclaimed.`));
    return true;
  }

  if (command === 'close') {
    if (!isStaff && message.author.id !== ticket.user_id) {
      await replyV2(message, v2Notice(`${cross}   staff or ticket opener only.`));
      return true;
    }
    const reason = args.join(' ').trim() || 'Closed by user';
    await finalizeCloseTicket(message.guild, ticket, message.author, reason);
    return true;
  }

  if (command === 'tadd' || command === 'tremove' || command === 'add' || command === 'remove') {
    if (!isStaff) { await replyV2(message, v2Notice(`${cross}   staff only.`)); return true; }
    const adding = command === 'tadd' || command === 'add';
    const user = message.mentions.users?.first();
    const role = message.mentions.roles?.first();
    const targetId = user?.id || role?.id || (args[0] || '').replace(/[<@!&>]/g, '');
    if (!/^\d{17,20}$/.test(targetId)) {
      await replyV2(message, v2Notice(`${cross}   mention a \`@user\` or \`@role\`.`));
      return true;
    }
    if (message.channel.isThread?.()) {
      if (adding) await message.channel.members.add(targetId).catch(() => {});
      else await message.channel.members.remove(targetId).catch(() => {});
    } else if (adding) {
      await message.channel.permissionOverwrites.edit(targetId, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true }).catch(() => {});
    } else {
      await message.channel.permissionOverwrites.delete(targetId).catch(() => {});
    }
    await replyV2(message, v2Notice(`${check}   ${adding ? 'added' : 'removed'} <@${targetId}>.`));
    return true;
  }

  if (command === 'trename' || command === 'rename') {
    if (!isStaff) { await replyV2(message, v2Notice(`${cross}   staff only.`)); return true; }
    const cleaned = args.join('-').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90);
    if (!cleaned) { await replyV2(message, v2Notice(`${cross}   usage: \`${px}trename <new-name>\``)); return true; }
    await message.channel.setName(cleaned).catch(() => {});
    await replyV2(message, v2Notice(`${check}   renamed to **#${cleaned}**.`));
    return true;
  }

  if (command === 'transcript') {
    if (!isStaff && message.author.id !== ticket.user_id) {
      await replyV2(message, v2Notice(`${cross}   no permission.`));
      return true;
    }
    const tr = await captureTicketTranscript(message.guild, ticket);
    const url = signTranscriptUrl(gid, ticket.id);
    await replyV2(message, v2Notice(`${check}   transcript saved (${tr.messages.length} msgs): ${url}`));
    return true;
  }

  return false;
}

// ── Activity Tracking, Member Leave Auto-Close & Sweeper ────────
function touchTicketActivity(message) {
  if (!message?.guild || message.author?.bot) return;
  const ticket = DB.getTicketByChannel(message.guild.id, message.channelId);
  if (ticket && ticket.status === 'open') {
    // Update in-memory / disk lazily on next save or direct upsert
    ticket.last_activity_at = Date.now();
  }
}

async function handleTicketMemberRemove(member) {
  if (!member?.guild || member.user?.bot) return;
  const tCfg = getTicketConfig(member.guild.id);
  const openTickets = DB.getGuildTickets(member.guild.id).filter(t => t.user_id === member.id && t.status === 'open');
  if (!openTickets.length) return;

  for (const t of openTickets) {
    if (tCfg.close_on_leave) {
      await finalizeCloseTicket(member.guild, t, member.guild.client.user, 'Ticket opener left the server').catch(() => {});
    } else {
      const ch = member.guild.channels.cache.get(t.channel_id);
      if (ch?.isTextBased?.()) {
        await sendV2(ch, v2Notice(
          `${getEmoji(DB.getConfig(member.guild.id), 'modWarn')}   **${member.user?.tag || member.id}** has left the server.`
        ), { guildId: member.guild.id }).catch(() => {});
      }
    }
  }
}

function startTicketSweeper(client) {
  const timer = setInterval(async () => {
    const now = Date.now();
    for (const guild of client.guilds.cache.values()) {
      const tCfg = getTicketConfig(guild.id);
      const open = DB.getGuildTickets(guild.id).filter(t => t.status === 'open');
      for (const t of open) {
        if (t.requested_close_at && now >= t.requested_close_at) {
          await finalizeCloseTicket(guild, t, client.user, t.requested_close_reason || 'Requested close timed out').catch(() => {});
          continue;
        }
        if (tCfg.auto_close_hours > 0 && t.last_activity_at) {
          const idleMs = now - t.last_activity_at;
          if (idleMs >= tCfg.auto_close_hours * 3_600_000) {
            await finalizeCloseTicket(guild, t, client.user, `Auto-closed after ${tCfg.auto_close_hours}h of inactivity`).catch(() => {});
          }
        }
      }
    }
  }, 5 * 60_000);
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

module.exports = {
  DEFAULT_PANEL,
  defaultTicketConfig,
  getTicketConfig,
  saveTicketConfig,
  normalizePanel,
  normalizeMultiPanel,
  buildSinglePanelComponents,
  buildMultiPanelComponents,
  deployTicketPanel,
  deployMultiPanel,
  openTicketFromPanel,
  finalizeCloseTicket,
  reopenTicket,
  deleteTicket,
  captureTicketTranscript,
  renderStandaloneTranscriptHtml,
  executeTicketQuickSetup,
  handleTicketButton,
  handleTicketSelect,
  handleTicketModal,
  handleTicketSlash,
  handleTicketAutocomplete,
  handleTicketPrefix,
  touchTicketActivity,
  handleTicketMemberRemove,
  startTicketSweeper,
};
