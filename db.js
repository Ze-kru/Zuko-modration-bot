'use strict';

const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');

const DATA_FILE       = path.join(__dirname, 'data.json');
const TMP_FILE        = DATA_FILE + '.tmp';
const TRANSCRIPTS_DIR = path.join(__dirname, 'data', 'transcripts');

function emptyState() {
  return {
    guild_config:  {},
    mod_cases:     [],
    mod_timers:    [],
    mod_appeals:   [],
    message_stats: {},
    level_data:    {},
    voice_stats:    {},
    welcome_sent:   [],
    jailed_members: {},
    tickets:        {},
    web_secret:     null,
    portal_emoji_pack_ver: 0,
    bot_presence:   { status: 'dnd', activity_type: 'none', activity_text: '' },
    _nextId: { mod_appeals: 1 },
  };
}

function load() {
  if (!fs.existsSync(DATA_FILE)) return emptyState();
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const base = emptyState();
    return {
      ...base,
      ...parsed,
      _nextId: { ...base._nextId, ...(parsed._nextId || {}) },
    };
  } catch (err) {
    console.error('[DB] Failed to read data.json, starting fresh:', err.message);
    return emptyState();
  }
}

let state = load();
let deferredSaveTimer = null;

function save() {
  if (deferredSaveTimer) {
    clearTimeout(deferredSaveTimer);
    deferredSaveTimer = null;
  }
  fs.writeFileSync(TMP_FILE, JSON.stringify(state, null, 2));
  fs.renameSync(TMP_FILE, DATA_FILE);
}

function scheduleDeferredSave(delayMs = 2000) {
  if (deferredSaveTimer) return;
  deferredSaveTimer = setTimeout(() => {
    deferredSaveTimer = null;
    try { save(); } catch (err) { console.error('[DB] Deferred save error:', err.message); }
  }, delayMs);
  deferredSaveTimer.unref?.();
}

function flushSave() {
  if (deferredSaveTimer) {
    save();
  }
}

function getDbSummary() {
  return {
    guilds: Object.keys(state.guild_config || {}).length,
    cases: (state.mod_cases || []).length,
    jailed: Object.values(state.jailed_members || {}).reduce((n, g) => n + Object.keys(g || {}).length, 0),
    welcomeSent: (state.welcome_sent || []).length,
  };
}

function nextId(table) {
  const id = state._nextId[table] || 1;
  state._nextId[table] = id + 1;
  return id;
}

// ── Guild Config ────────────────────────────────────────────────
function getConfig(guildId) {
  return state.guild_config[guildId] || null;
}

function setConfigField(guildId, field, value) {
  if (!state.guild_config[guildId]) state.guild_config[guildId] = { guild_id: guildId };
  if (value === undefined) delete state.guild_config[guildId][field];
  else state.guild_config[guildId][field] = value;
  save();
  return state.guild_config[guildId];
}

// ── Channel Ignores ─────────────────────────────────────────────
function getIgnoredChannels(guildId) {
  return state.guild_config?.[guildId]?.ignored_channels || {};
}

function isCategoryIgnored(guildId, category, channelId) {
  const list = state.guild_config?.[guildId]?.ignored_channels?.[category];
  return Array.isArray(list) && list.includes(channelId);
}

function setCategoryIgnored(guildId, category, channelId, ignored) {
  if (!state.guild_config[guildId]) state.guild_config[guildId] = { guild_id: guildId };
  const map = { ...(state.guild_config[guildId].ignored_channels || {}) };
  const cur = Array.isArray(map[category]) ? [...map[category]] : [];
  if (ignored) {
    if (!cur.includes(channelId)) cur.push(channelId);
    map[category] = cur;
  } else {
    const next = cur.filter(id => id !== channelId);
    if (next.length) map[category] = next;
    else delete map[category];
  }
  state.guild_config[guildId].ignored_channels = map;
  save();
  return map;
}

// ── Per-Command Role Access Control ─────────────────────────────
function getCommandAccessMap(guildId) {
  return { ...(state.guild_config?.[guildId]?.command_access || {}) };
}

function getCommandAccessRoles(guildId, cmdKey) {
  const map = state.guild_config?.[guildId]?.command_access;
  const list = map?.[String(cmdKey || '').toLowerCase()];
  return Array.isArray(list) ? [...list] : [];
}

function grantCommandAccessRole(guildId, cmdKey, roleId) {
  const key = String(cmdKey || '').toLowerCase();
  const map = getCommandAccessMap(guildId);
  const cur = Array.isArray(map[key]) ? [...map[key]] : [];
  if (!cur.includes(roleId)) cur.push(roleId);
  map[key] = cur;
  setConfigField(guildId, 'command_access', map);
  return cur;
}

function revokeCommandAccessRole(guildId, cmdKey, roleId) {
  const key = String(cmdKey || '').toLowerCase();
  const map = getCommandAccessMap(guildId);
  const cur = Array.isArray(map[key]) ? map[key].filter(id => id !== roleId) : [];
  if (cur.length) map[key] = cur;
  else delete map[key];
  setConfigField(guildId, 'command_access', Object.keys(map).length ? map : undefined);
  return cur;
}

function clearCommandAccess(guildId, cmdKey = null) {
  if (!cmdKey) {
    setConfigField(guildId, 'command_access', undefined);
    return {};
  }
  const key = String(cmdKey || '').toLowerCase();
  const map = getCommandAccessMap(guildId);
  delete map[key];
  setConfigField(guildId, 'command_access', Object.keys(map).length ? map : undefined);
  return map;
}

// ── Moderation Cases, Timers & Appeals ──────────────────────────
function nextModCaseNum(guildId) {
  let maxNum = 0;
  for (const c of state.mod_cases) {
    if (c.guild_id === guildId && Number(c.case_num) > maxNum) maxNum = Number(c.case_num);
  }
  return maxNum + 1;
}

function addModCase({
  guildId, action, targetId, targetTag = null, modId, modTag = null,
  reason = 'No reason provided.', durationMs = null, expiresAt = null,
  proofUrl = null, appealable = false, logChannelId = null, logMessageId = null, active = true, roleId = null,
}) {
  const entry = {
    guild_id: guildId,
    case_num: nextModCaseNum(guildId),
    action,
    target_id: String(targetId),
    target_tag: targetTag ? String(targetTag) : null,
    mod_id: String(modId),
    mod_tag: modTag ? String(modTag) : null,
    reason: String(reason || 'No reason provided.'),
    duration_ms: durationMs ? Number(durationMs) : null,
    expires_at: expiresAt ? Number(expiresAt) : null,
    proof_url: proofUrl || null,
    appealable: Boolean(appealable),
    log_channel_id: logChannelId || null,
    log_message_id: logMessageId || null,
    role_id: roleId ? String(roleId) : null,
    active: Boolean(active),
    created_at: Date.now(),
  };
  state.mod_cases.push(entry);
  save();
  return entry;
}

function getModCase(guildId, caseNum) {
  return state.mod_cases.find(c => c.guild_id === guildId && c.case_num === Number(caseNum)) || null;
}

function getModCasesForUser(guildId, userId) {
  return state.mod_cases
    .filter(c => c.guild_id === guildId && c.target_id === String(userId))
    .sort((a, b) => b.case_num - a.case_num);
}

function getActiveWarningsForUser(guildId, userId) {
  return state.mod_cases
    .filter(c => c.guild_id === guildId && c.target_id === String(userId) && c.action === 'warn' && c.active !== false)
    .sort((a, b) => b.case_num - a.case_num);
}

function updateModCase(guildId, caseNum, patch) {
  const entry = getModCase(guildId, caseNum);
  if (!entry) return null;
  Object.assign(entry, patch);
  save();
  return entry;
}

function deactivateWarningsForUser(guildId, userId) {
  let count = 0;
  for (const c of state.mod_cases) {
    if (c.guild_id === guildId && c.target_id === String(userId) && c.action === 'warn' && c.active !== false) {
      c.active = false;
      count++;
    }
  }
  if (count) save();
  return count;
}

function addModTimer({ guildId, userId, kind, caseNum = null, roleId = null, modId = null, reason = null, expiresAt }) {
  state.mod_timers = state.mod_timers.filter(t => {
    if (t.guild_id !== guildId || t.user_id !== String(userId) || t.kind !== kind) return true;
    if (kind === 'temprole') return t.role_id !== (roleId ? String(roleId) : null);
    return false;
  });
  const entry = {
    guild_id: guildId,
    user_id: String(userId),
    kind,
    case_num: caseNum,
    role_id: roleId ? String(roleId) : null,
    mod_id: modId ? String(modId) : null,
    reason: reason ? String(reason) : null,
    expires_at: Number(expiresAt),
  };
  state.mod_timers.push(entry);
  save();
  return entry;
}

function getAllModTimers() {
  return [...state.mod_timers];
}

function deleteModTimer(guildId, userId, kind, roleId = null) {
  const before = state.mod_timers.length;
  state.mod_timers = state.mod_timers.filter(t => {
    if (t.guild_id !== guildId || t.user_id !== String(userId) || t.kind !== kind) return true;
    if (roleId) return t.role_id !== String(roleId);
    return false;
  });
  if (state.mod_timers.length !== before) save();
}

function addAppeal({ guildId, caseNum, userId, userTag = null, action, reasonText, extraText = null, staffChannelId = null, staffMessageId = null }) {
  const entry = {
    id: nextId('mod_appeals'),
    guild_id: guildId,
    case_num: Number(caseNum),
    user_id: String(userId),
    user_tag: userTag ? String(userTag) : null,
    action,
    status: 'pending',
    reason_text: String(reasonText || ''),
    extra_text: extraText ? String(extraText) : null,
    reviewed_by: null,
    review_note: null,
    staff_channel_id: staffChannelId || null,
    staff_message_id: staffMessageId || null,
    created_at: Date.now(),
    reviewed_at: null,
  };
  state.mod_appeals.push(entry);
  save();
  return entry;
}

function getAppealById(id) {
  return state.mod_appeals.find(a => a.id === Number(id)) || null;
}

function getAppealByCase(guildId, caseNum) {
  return state.mod_appeals.find(a => a.guild_id === guildId && a.case_num === Number(caseNum)) || null;
}

function getPendingAppeals(guildId) {
  return state.mod_appeals
    .filter(a => a.guild_id === guildId && a.status === 'pending')
    .sort((a, b) => a.created_at - b.created_at);
}

function updateAppeal(id, patch) {
  const entry = getAppealById(id);
  if (!entry) return null;
  Object.assign(entry, patch);
  save();
  return entry;
}

// ── Message Stats ───────────────────────────────────────────────
function incrementUserMessage(guildId, userId, dKey) {
  state.message_stats ||= {};
  state.message_stats[guildId] ||= {};
  let entry = state.message_stats[guildId][userId];
  if (!entry) {
    entry = { total: 0, days: {} };
    state.message_stats[guildId][userId] = entry;
  }
  entry.total = (Number(entry.total) || 0) + 1;
  if (dKey) {
    entry.days ||= {};
    entry.days[dKey] = (Number(entry.days[dKey]) || 0) + 1;
  }
  scheduleDeferredSave();
  return entry;
}

function replaceGuildMessageStats(guildId, mapObj) {
  state.message_stats ||= {};
  state.message_stats[guildId] = mapObj || {};
  save();
}

function getUserMessageStats(guildId, userId, today = null, weekKeys = [], monthKeys = []) {
  const entry = state.message_stats?.[guildId]?.[userId];
  if (!entry) return { today: 0, week: 0, month: 0, total: 0 };
  const days = entry.days || {};
  const sumKeys = (keys) => keys.reduce((acc, k) => acc + (Number(days[k]) || 0), 0);
  return {
    today: today ? (Number(days[today]) || 0) : 0,
    week: weekKeys.length ? sumKeys(weekKeys) : 0,
    month: monthKeys.length ? sumKeys(monthKeys) : 0,
    total: Number(entry.total) || 0,
  };
}

function getAllMessageStatsForGuild(guildId) {
  return state.message_stats?.[guildId] || {};
}

// ── Leveling Data (Text + Voice XP) ─────────────────────────────
function getLevelEntry(guildId, userId) {
  return state.level_data?.[guildId]?.[userId] || null;
}

function getGuildLevelEntries(guildId) {
  return state.level_data?.[guildId] || {};
}

function setLevelEntry(guildId, userId, entry, defer = false) {
  state.level_data ||= {};
  state.level_data[guildId] ||= {};
  if (entry) state.level_data[guildId][userId] = entry;
  else delete state.level_data[guildId][userId];
  if (defer) scheduleDeferredSave();
  else save();
}

function replaceGuildLevelEntries(guildId, entriesObj) {
  state.level_data ||= {};
  state.level_data[guildId] = entriesObj || {};
  save();
}

// ── Voice & Stream Duration Stats ───────────────────────────────
function getVoiceStats(guildId, userId) {
  const row = state.voice_stats?.[guildId]?.[userId];
  return {
    voice_ms: Math.max(0, Number(row?.voice_ms) || 0),
    stream_ms: Math.max(0, Number(row?.stream_ms) || 0),
    updated_at: Number(row?.updated_at) || 0,
  };
}

function addVoiceDuration(guildId, userId, { voiceMs = 0, streamMs = 0 } = {}, defer = true) {
  const vAdd = Math.max(0, Math.floor(Number(voiceMs) || 0));
  const sAdd = Math.max(0, Math.floor(Number(streamMs) || 0));
  if (!vAdd && !sAdd) return getVoiceStats(guildId, userId);

  state.voice_stats ||= {};
  state.voice_stats[guildId] ||= {};
  const prev = state.voice_stats[guildId][userId] || { voice_ms: 0, stream_ms: 0, updated_at: 0 };
  state.voice_stats[guildId][userId] = {
    voice_ms: (Number(prev.voice_ms) || 0) + vAdd,
    stream_ms: (Number(prev.stream_ms) || 0) + sAdd,
    updated_at: Date.now(),
  };
  if (defer) scheduleDeferredSave();
  else save();
  return state.voice_stats[guildId][userId];
}

// ── Welcome Sent Tracking (for auto-delete on leave) ────────────
function addWelcomeSent({ guildId, userId, channelId, messageId, joinedAt }) {
  state.welcome_sent ||= [];
  state.welcome_sent = state.welcome_sent.filter(
    w => !(w.guild_id === guildId && w.user_id === String(userId))
  );
  state.welcome_sent.push({
    guild_id: guildId,
    user_id: String(userId),
    channel_id: String(channelId),
    message_id: String(messageId),
    joined_at: Number(joinedAt) || Date.now(),
  });
  save();
}

function getWelcomeSent(guildId, userId) {
  return (state.welcome_sent || []).find(
    w => w.guild_id === guildId && w.user_id === String(userId)
  ) || null;
}

function deleteWelcomeSent(guildId, userId) {
  state.welcome_sent ||= [];
  const before = state.welcome_sent.length;
  state.welcome_sent = state.welcome_sent.filter(
    w => !(w.guild_id === guildId && w.user_id === String(userId))
  );
  if (state.welcome_sent.length !== before) save();
}

function pruneWelcomeSent(maxAgeMs = 30 * 24 * 60 * 60 * 1000) {
  if (!Array.isArray(state.welcome_sent) || !state.welcome_sent.length) return;
  const cutoff = Date.now() - maxAgeMs;
  const before = state.welcome_sent.length;
  state.welcome_sent = state.welcome_sent.filter(w => (w.joined_at || 0) >= cutoff);
  if (state.welcome_sent.length !== before) save();
}

// ── Global Bot Presence ─────────────────────────────────────────
function getBotPresence() {
  const p = state.bot_presence || {};
  return {
    status: p.status || 'dnd',
    activity_type: p.activity_type || 'none',
    activity_text: String(p.activity_text || ''),
  };
}

function setBotPresence(patch = {}) {
  const cur = getBotPresence();
  state.bot_presence = {
    status: patch.status !== undefined ? patch.status : cur.status,
    activity_type: patch.activity_type !== undefined ? patch.activity_type : cur.activity_type,
    activity_text: patch.activity_text !== undefined ? String(patch.activity_text || '') : cur.activity_text,
  };
  save();
  return state.bot_presence;
}

// ── Jailed Members ──────────────────────────────────────────────
function getJailedMember(guildId, userId) {
  return state.jailed_members?.[guildId]?.[String(userId)] || null;
}

function getGuildJailedMembers(guildId) {
  return Object.values(state.jailed_members?.[guildId] || {});
}

function setJailedMember(guildId, userId, record) {
  state.jailed_members ||= {};
  state.jailed_members[guildId] ||= {};
  state.jailed_members[guildId][String(userId)] = { ...record, guild_id: guildId, user_id: String(userId) };
  save();
  return state.jailed_members[guildId][String(userId)];
}

function deleteJailedMember(guildId, userId) {
  if (!state.jailed_members?.[guildId]?.[String(userId)]) return false;
  delete state.jailed_members[guildId][String(userId)];
  save();
  return true;
}

// ── Web Secret & Tickets ────────────────────────────────────────
function getWebSecret() {
  if (process.env.WEB_SECRET && String(process.env.WEB_SECRET).trim().length >= 16) {
    return String(process.env.WEB_SECRET).trim();
  }
  if (!state.web_secret || typeof state.web_secret !== 'string' || state.web_secret.length < 32) {
    state.web_secret = crypto.randomBytes(32).toString('hex');
    save();
  }
  return state.web_secret;
}

function regenerateWebSecret() {
  state.web_secret = crypto.randomBytes(32).toString('hex');
  save();
  return state.web_secret;
}

function getBotWebUrl() {
  return state.web_url || null;
}

function setBotWebUrl(url) {
  if (!url) delete state.web_url;
  else state.web_url = String(url).trim().replace(/\/+$/, '');
  save();
  return state.web_url || null;
}

function ensureTicketGuild(guildId) {
  state.tickets ||= {};
  if (!state.tickets[guildId]) {
    state.tickets[guildId] = { nextNum: 1, items: {} };
  }
  state.tickets[guildId].items ||= {};
  if (!Number.isFinite(state.tickets[guildId].nextNum) || state.tickets[guildId].nextNum < 1) {
    state.tickets[guildId].nextNum = 1;
  }
  return state.tickets[guildId];
}

function nextTicketNum(guildId) {
  const bucket = ensureTicketGuild(guildId);
  const num = bucket.nextNum;
  bucket.nextNum += 1;
  save();
  return num;
}

function upsertTicket(guildId, record) {
  const bucket = ensureTicketGuild(guildId);
  const id = String(record.id || record.num);
  bucket.items[id] = { ...record, id, guild_id: guildId };
  save();
  return bucket.items[id];
}

function getTicket(guildId, ticketId) {
  return state.tickets?.[guildId]?.items?.[String(ticketId)] || null;
}

function getTicketByChannel(guildId, channelId) {
  const items = state.tickets?.[guildId]?.items;
  if (!items || !channelId) return null;
  return Object.values(items).find(t => t.channel_id === channelId) || null;
}

function getGuildTickets(guildId) {
  const items = state.tickets?.[guildId]?.items;
  if (!items) return [];
  return Object.values(items).sort((a, b) => (Number(b.num) || 0) - (Number(a.num) || 0));
}

function deleteTicketRecord(guildId, ticketId) {
  const items = state.tickets?.[guildId]?.items;
  if (!items?.[String(ticketId)]) return false;
  delete items[String(ticketId)];
  save();
  return true;
}

function getTranscriptPath(guildId, ticketId) {
  const safeGuild = String(guildId).replace(/[^a-zA-Z0-9_-]/g, '');
  const safeTicket = String(ticketId).replace(/[^a-zA-Z0-9_-]/g, '');
  return path.join(TRANSCRIPTS_DIR, safeGuild, `${safeTicket}.json`);
}

function saveTranscriptFile(guildId, ticketId, data) {
  const filePath = getTranscriptPath(guildId, ticketId);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
  return filePath;
}

function loadTranscriptFile(guildId, ticketId) {
  const filePath = getTranscriptPath(guildId, ticketId);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_) {
    return null;
  }
}

function getPortalEmojiPackVer() {
  return Number(state.portal_emoji_pack_ver) || 0;
}

function setPortalEmojiPackVer(ver) {
  state.portal_emoji_pack_ver = Number(ver) || 0;
  save();
  return state.portal_emoji_pack_ver;
}

module.exports = {
  getConfig,
  setConfigField,
  getIgnoredChannels,
  isCategoryIgnored,
  setCategoryIgnored,
  getCommandAccessMap,
  getCommandAccessRoles,
  grantCommandAccessRole,
  revokeCommandAccessRole,
  clearCommandAccess,
  addModCase,
  getModCase,
  getModCasesForUser,
  getActiveWarningsForUser,
  updateModCase,
  deactivateWarningsForUser,
  addModTimer,
  getAllModTimers,
  deleteModTimer,
  addAppeal,
  getAppealById,
  getAppealByCase,
  getPendingAppeals,
  updateAppeal,
  incrementUserMessage,
  replaceGuildMessageStats,
  getUserMessageStats,
  getAllMessageStatsForGuild,
  getLevelEntry,
  getGuildLevelEntries,
  setLevelEntry,
  replaceGuildLevelEntries,
  getVoiceStats,
  addVoiceDuration,
  addWelcomeSent,
  getWelcomeSent,
  deleteWelcomeSent,
  pruneWelcomeSent,
  getBotPresence,
  setBotPresence,
  getJailedMember,
  getGuildJailedMembers,
  setJailedMember,
  deleteJailedMember,
  getWebSecret,
  regenerateWebSecret,
  getPortalEmojiPackVer,
  setPortalEmojiPackVer,
  getBotWebUrl,
  setBotWebUrl,
  nextTicketNum,
  upsertTicket,
  getTicket,
  getTicketByChannel,
  getGuildTickets,
  deleteTicketRecord,
  saveTranscriptFile,
  loadTranscriptFile,
  flushSave,
  getDbSummary,
};
