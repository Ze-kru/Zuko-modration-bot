'use strict';

const DB = require('../../db');
const { PREFIX } = require('../constants');
const {
  fmt, fmtVoiceMinutes, getEmoji, getEmbedColor, isOwner, getPrefix,
} = require('../utils');
const { v2Panel, v2Container, v2Text, replyV2, sendV2 } = require('../v2');

const MAX_LEVEL = 100;
const DEFAULT_LEVEL_COOLDOWN_MS = 5_000;
const DEFAULT_MSG_XP = 20;
const DEFAULT_VC_XP = 50;
const DEFAULT_VC_INTERVAL_MIN = 5;

const levelCooldowns = new Map();       // `${guildId}:${userId}` -> timestamp
const activeVoiceSessions = new Map();  // `${guildId}:${userId}` -> { guildId, userId, channelId, lastCheckAt, carryMs }
const liveVoicePresence = new Map();    // `${guildId}:${userId}` -> { guildId, userId, inVc, isStreaming, lastStatsAt }
let voiceTickerTimer = null;

function isVoicePresenceActive(vs, guild) {
  if (!vs || !vs.channelId) return false;
  if (guild?.afkChannelId && vs.channelId === guild.afkChannelId) return false;
  return true;
}

function flushVoicePresenceEntry(sess, now, defer = true) {
  if (!sess) return;
  const elapsed = Math.max(0, now - sess.lastStatsAt);
  sess.lastStatsAt = now;
  if (elapsed <= 0) return;
  const voiceMs = sess.inVc ? elapsed : 0;
  const streamMs = (sess.inVc && sess.isStreaming) ? elapsed : 0;
  if (voiceMs > 0 || streamMs > 0) {
    DB.addVoiceDuration(sess.guildId, sess.userId, { voiceMs, streamMs }, defer);
  }
}

function getLiveVoiceAndStreamTotals(guildId, userId) {
  const stats = DB.getVoiceStats(guildId, userId);
  const lvl = DB.getLevelEntry(guildId, userId);
  let voiceMs = Math.max(stats.voice_ms || 0, (lvl?.voice_minutes || 0) * 60_000);
  let streamMs = stats.stream_ms || 0;

  const sess = liveVoicePresence.get(`${guildId}:${userId}`);
  if (sess && sess.inVc) {
    const delta = Math.max(0, Date.now() - sess.lastStatsAt);
    voiceMs += delta;
    if (sess.isStreaming) streamMs += delta;
  }
  return { voiceMs, streamMs };
}

function isLevelIgnored(cfg, userId) {
  const list = cfg?.level_ignored_users;
  return Array.isArray(list) && list.includes(userId);
}

function getLevelSettings(cfg) {
  return {
    enabled: cfg?.level_enabled !== false,
    voiceEnabled: cfg?.level_voice_enabled !== false,
    cooldownMs: typeof cfg?.level_cooldown_ms === 'number' ? cfg.level_cooldown_ms : DEFAULT_LEVEL_COOLDOWN_MS,
    ignoreCommands: Boolean(cfg?.level_ignore_commands),
    msgXp: typeof cfg?.level_msg_xp === 'number' && cfg.level_msg_xp >= 1 ? cfg.level_msg_xp : DEFAULT_MSG_XP,
    vcXp: typeof cfg?.level_vc_xp === 'number' && cfg.level_vc_xp >= 1 ? cfg.level_vc_xp : DEFAULT_VC_XP,
    vcIntervalMin: typeof cfg?.level_vc_interval_min === 'number' && cfg.level_vc_interval_min >= 1 ? cfg.level_vc_interval_min : DEFAULT_VC_INTERVAL_MIN,
    vcIgnoreSelfDeaf: Boolean(cfg?.level_vc_ignore_self_deaf),
    vcRequireNonAlone: Boolean(cfg?.level_vc_require_non_alone),
  };
}

// XP needed to advance from L-1 -> L: 75 + 50 * L
function xpForLevel(level) {
  const L = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(level) || 1)));
  return 75 + 50 * L;
}

// Cumulative XP required to reach level L: 25 * L^2 + 100 * L
function cumulativeXpForLevel(level) {
  const L = Math.max(0, Math.min(MAX_LEVEL, Math.floor(Number(level) || 0)));
  if (L === 0) return 0;
  return 25 * L * L + 100 * L;
}

const MAX_XP_CAP = cumulativeXpForLevel(MAX_LEVEL);

function calculateLevelProgress(rawXp = 0) {
  const xp = Math.max(0, Math.floor(Number(rawXp) || 0));

  let level = 0;
  if (xp >= MAX_XP_CAP) {
    level = MAX_LEVEL;
  } else {
    for (let L = 1; L <= MAX_LEVEL; L++) {
      if (cumulativeXpForLevel(L) <= xp) level = L;
      else break;
    }
  }

  if (level >= MAX_LEVEL) {
    const capReq = xpForLevel(MAX_LEVEL);
    return {
      xp,
      level: MAX_LEVEL,
      currentMilestone: MAX_XP_CAP,
      nextMilestone: MAX_XP_CAP,
      progress: capReq,
      neededForNext: capReq,
      remaining: 0,
      pct: 100,
      isMax: true,
    };
  }

  const currentMilestone = cumulativeXpForLevel(level);
  const nextMilestone = cumulativeXpForLevel(level + 1);
  const neededForNext = nextMilestone - currentMilestone;
  const progress = Math.max(0, xp - currentMilestone);
  const remaining = Math.max(0, nextMilestone - xp);
  const pct = neededForNext > 0 ? Math.min(100, Math.floor((progress / neededForNext) * 100)) : 100;

  return {
    xp,
    level,
    currentMilestone,
    nextMilestone,
    progress,
    neededForNext,
    remaining,
    pct,
    isMax: false,
  };
}

function formatLevelProgressBar(calc) {
  const barLen = 10;
  const pct = calc.isMax ? 100 : Math.min(100, Math.max(0, calc.pct));
  const filled = Math.round((pct / 100) * barLen);
  const bar = '●'.repeat(filled) + '○'.repeat(barLen - filled);

  if (calc.isMax) {
    return `\`${bar}\` \`100%\` *(max level ${MAX_LEVEL})*`;
  }
  return `\`${bar}\` \`${pct}%\` (**${fmt(calc.progress)} / ${fmt(calc.neededForNext)} xp**)`;
}

function getLevelRoleMap(cfg) {
  const map = { ...(cfg?.level_roles || {}) };
  if (cfg?.level5_role_id && !map['5']) {
    map['5'] = cfg.level5_role_id;
  }
  return map;
}

async function grantMilestoneRoles(guild, memberOrId, level, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const roleMap = getLevelRoleMap(cfg);
  const entries = Object.entries(roleMap)
    .map(([lvl, rid]) => ({ lvl: Number(lvl), rid }))
    .filter(x => Number.isFinite(x.lvl) && x.lvl > 0 && x.rid && level >= x.lvl);

  if (!entries.length) return;
  const uid = typeof memberOrId === 'string' ? memberOrId : memberOrId?.id;
  if (!uid || isOwner(uid) || isLevelIgnored(cfg, uid)) return;

  const member = typeof memberOrId === 'object' && memberOrId?.roles
    ? memberOrId
    : await guild.members.fetch(uid).catch(() => null);
  if (!member || member.user?.bot) return;

  for (const { lvl, rid } of entries) {
    if (!member.roles.cache.has(rid)) {
      await member.roles.add(rid, `Reached Level ${lvl}`).catch(() => {});
    }
  }
}

function normalizeEntry(raw, msgXp = DEFAULT_MSG_XP) {
  if (!raw) {
    return {
      xp: 0,
      text_xp: 0,
      voice_xp: 0,
      messages: 0,
      voice_minutes: 0,
      voice_ticks: 0,
      level: 0,
      initialized_from_stats: false,
      updated_at: 0,
    };
  }
  const messages = Math.max(0, Number(raw.messages ?? raw.count) || 0);
  const textXp = typeof raw.text_xp === 'number' ? Math.max(0, raw.text_xp) : messages * msgXp;
  const voiceXp = Math.max(0, Number(raw.voice_xp) || 0);
  const xp = typeof raw.xp === 'number' ? Math.max(0, raw.xp) : (textXp + voiceXp);
  const calc = calculateLevelProgress(xp);
  return {
    ...raw,
    xp,
    text_xp: textXp,
    voice_xp: voiceXp,
    messages,
    voice_minutes: Math.max(0, Number(raw.voice_minutes) || 0),
    voice_ticks: Math.max(0, Number(raw.voice_ticks) || 0),
    level: calc.level,
  };
}

function ensureMemberLevelInitialized(guildId, userId, { defer = true } = {}) {
  const cfg = DB.getConfig(guildId);
  const settings = getLevelSettings(cfg);
  if (isLevelIgnored(cfg, userId)) {
    return { ...normalizeEntry(null), initialized_from_stats: true, ignored: true };
  }

  const existing = DB.getLevelEntry(guildId, userId);
  if (existing && (existing.initialized_from_stats || existing.reset_at)) {
    return normalizeEntry(existing, settings.msgXp);
  }

  const msgStatsTotal = Math.max(0, Number(DB.getUserMessageStats(guildId, userId)?.total) || 0);
  const norm = normalizeEntry(existing, settings.msgXp);
  const nextMessages = Math.max(norm.messages, msgStatsTotal);
  const nextTextXp = Math.max(norm.text_xp, msgStatsTotal * settings.msgXp);
  const nextXp = nextTextXp + norm.voice_xp;
  const calc = calculateLevelProgress(nextXp);

  const entry = {
    ...norm,
    messages: nextMessages,
    text_xp: nextTextXp,
    xp: nextXp,
    level: calc.level,
    initialized_from_stats: true,
    updated_at: norm.updated_at || Date.now(),
  };

  if (nextXp > 0 || !existing) {
    if (nextXp > 0) DB.setLevelEntry(guildId, userId, entry, defer);
  }
  return entry;
}

function syncGuildLevelsFromMessageStats(guildId) {
  const cfg = DB.getConfig(guildId);
  const settings = getLevelSettings(cfg);
  const msgMap = DB.getAllMessageStatsForGuild(guildId);
  const curLevels = { ...DB.getGuildLevelEntries(guildId) };
  let updatedCount = 0;

  for (const [userId, st] of Object.entries(msgMap)) {
    if (isLevelIgnored(cfg, userId)) continue;
    const prevRaw = curLevels[userId];
    if (prevRaw && prevRaw.reset_at) continue;

    const prev = normalizeEntry(prevRaw, settings.msgXp);
    const histTotal = Math.max(0, Number(st?.total) || 0);
    const nextMessages = Math.max(prev.messages, histTotal);
    const nextTextXp = Math.max(prev.text_xp, histTotal * settings.msgXp);
    const nextXp = nextTextXp + prev.voice_xp;
    const nextCalc = calculateLevelProgress(nextXp);

    if (!prevRaw || prev.xp !== nextXp || prev.level !== nextCalc.level || !prevRaw.initialized_from_stats) {
      curLevels[userId] = {
        ...prev,
        messages: nextMessages,
        text_xp: nextTextXp,
        xp: nextXp,
        level: nextCalc.level,
        initialized_from_stats: true,
        updated_at: prev.updated_at || Date.now(),
      };
      updatedCount++;
    }
  }

  if (updatedCount > 0) {
    DB.replaceGuildLevelEntries(guildId, curLevels);
  }
  return { syncedUsers: Object.keys(curLevels).length, updatedCount };
}

function buildEffectiveLevelScores(guildId) {
  const cfg = DB.getConfig(guildId);
  const settings = getLevelSettings(cfg);
  const ignoredSet = new Set(Array.isArray(cfg?.level_ignored_users) ? cfg.level_ignored_users : []);
  const allEntries = DB.getGuildLevelEntries(guildId);
  const msgMap = DB.getAllMessageStatsForGuild(guildId);
  const scores = new Map();

  for (const [uid, st] of Object.entries(msgMap)) {
    if (ignoredSet.has(uid)) continue;
    const msgs = Math.max(0, Number(st?.total) || 0);
    if (msgs > 0) {
      scores.set(uid, {
        xp: msgs * settings.msgXp,
        textXp: msgs * settings.msgXp,
        voiceXp: 0,
        messages: msgs,
        voiceMinutes: 0,
      });
    }
  }

  for (const [uid, raw] of Object.entries(allEntries)) {
    if (ignoredSet.has(uid)) {
      scores.delete(uid);
      continue;
    }
    const norm = normalizeEntry(raw, settings.msgXp);
    if (raw?.reset_at) {
      if (norm.xp > 0) {
        scores.set(uid, {
          xp: norm.xp,
          textXp: norm.text_xp,
          voiceXp: norm.voice_xp,
          messages: norm.messages,
          voiceMinutes: norm.voice_minutes,
        });
      } else {
        scores.delete(uid);
      }
    } else {
      const prev = scores.get(uid) || { xp: 0, textXp: 0, voiceXp: 0, messages: 0, voiceMinutes: 0 };
      const textXp = Math.max(prev.textXp, norm.text_xp);
      const voiceXp = Math.max(prev.voiceXp, norm.voice_xp);
      const xp = Math.max(prev.xp, textXp + voiceXp);
      if (xp > 0) {
        scores.set(uid, {
          xp,
          textXp,
          voiceXp,
          messages: Math.max(prev.messages, norm.messages),
          voiceMinutes: Math.max(prev.voiceMinutes, norm.voice_minutes),
        });
      }
    }
  }
  return { scores, ignoredSet };
}

function getMemberLevelSnapshot(guildId, userId) {
  const { scores, ignoredSet } = buildEffectiveLevelScores(guildId);
  if (ignoredSet.has(userId)) {
    return {
      ...calculateLevelProgress(0),
      textXp: 0,
      voiceXp: 0,
      messages: 0,
      voiceMinutes: 0,
      voiceTicks: 0,
      rank: null,
      totalRanked: scores.size,
      ignored: true,
    };
  }

  const entry = ensureMemberLevelInitialized(guildId, userId, { defer: true });
  const calc = calculateLevelProgress(entry.xp || 0);
  if (calc.xp > 0 && !entry.reset_at) {
    const prev = scores.get(userId) || { xp: 0, textXp: 0, voiceXp: 0, messages: 0, voiceMinutes: 0 };
    scores.set(userId, {
      xp: Math.max(prev.xp, calc.xp),
      textXp: Math.max(prev.textXp, entry.text_xp || 0),
      voiceXp: Math.max(prev.voiceXp, entry.voice_xp || 0),
      messages: Math.max(prev.messages, entry.messages || 0),
      voiceMinutes: Math.max(prev.voiceMinutes, entry.voice_minutes || 0),
    });
  }

  const sorted = [...scores.entries()].sort((a, b) => b[1].xp - a[1].xp);
  const rankIdx = sorted.findIndex(([uid]) => uid === userId);
  return {
    ...calc,
    textXp: entry.text_xp || 0,
    voiceXp: entry.voice_xp || 0,
    messages: entry.messages || 0,
    voiceMinutes: entry.voice_minutes || 0,
    voiceTicks: entry.voice_ticks || 0,
    rank: rankIdx >= 0 ? rankIdx + 1 : null,
    totalRanked: sorted.length,
    ignored: false,
  };
}

function getLevelLeaderboard(guildId, limit = 10, mode = 'all') {
  const { scores } = buildEffectiveLevelScores(guildId);
  const rows = [...scores.entries()].map(([userId, s]) => ({
    userId,
    ...calculateLevelProgress(s.xp),
    textXp: s.textXp,
    voiceXp: s.voiceXp,
    messages: s.messages,
    voiceMinutes: s.voiceMinutes,
  }));

  if (mode === 'voice') {
    return rows.filter(r => r.voiceMinutes > 0 || r.voiceXp > 0)
      .sort((a, b) => b.voiceMinutes - a.voiceMinutes || b.voiceXp - a.voiceXp)
      .slice(0, limit);
  }
  if (mode === 'text') {
    return rows.filter(r => r.messages > 0 || r.textXp > 0)
      .sort((a, b) => b.messages - a.messages || b.textXp - a.textXp)
      .slice(0, limit);
  }
  return rows.sort((a, b) => b.level - a.level || b.xp - a.xp).slice(0, limit);
}

async function resetUserLevel(guild, userId) {
  const cfg = DB.getConfig(guild.id);
  DB.setLevelEntry(guild.id, userId, {
    xp: 0,
    text_xp: 0,
    voice_xp: 0,
    messages: 0,
    voice_minutes: 0,
    voice_ticks: 0,
    level: 0,
    initialized_from_stats: true,
    reset_at: Date.now(),
    updated_at: Date.now(),
  }, false);
  levelCooldowns.delete(`${guild.id}:${userId}`);

  const roleMap = getLevelRoleMap(cfg);
  const member = guild.members.cache.get(userId) || await guild.members.fetch(userId).catch(() => null);
  if (member) {
    for (const rid of Object.values(roleMap)) {
      if (rid && member.roles?.cache?.has(rid)) {
        await member.roles.remove(rid, 'User level reset').catch(() => {});
      }
    }
  }
}

async function setUserLevelIgnored(guild, userId, ignored, { reset = false } = {}) {
  const cfg = DB.getConfig(guild.id);
  const list = Array.isArray(cfg?.level_ignored_users) ? [...cfg.level_ignored_users] : [];
  const nextList = ignored
    ? (list.includes(userId) ? list : [...list, userId])
    : list.filter(id => id !== userId);
  DB.setConfigField(guild.id, 'level_ignored_users', nextList.length ? nextList : undefined);
  if (ignored && reset) await resetUserLevel(guild, userId);
  return nextList;
}

async function announceLevelUp(guild, user, oldLevel, nextCalc, { source = 'chat', voiceMinutes = 0, messages = 0 } = {}) {
  const cfg = DB.getConfig(guild.id);
  const announceChannelId = cfg?.level_channel_id;
  if (!announceChannelId) return;

  const ch = guild.channels.cache.get(announceChannelId)
    || await guild.channels.fetch(announceChannelId).catch(() => null);
  if (!ch?.isTextBased?.()) return;

  const sp = getEmoji(cfg, 'sparkle');
  const cr = getEmoji(cfg, 'crown');
  const srcIcon = source === 'voice' ? getEmoji(cfg, 'vc') : getEmoji(cfg, 'modChat');
  const bar = formatLevelProgressBar(nextCalc);

  await sendV2(ch, v2Panel({
    title: `${cr}   **level ${nextCalc.level} reached**`,
    subtitle: `${guild.name}  ·  ${source === 'voice' ? 'voice activity' : 'chat activity'}`,
    thumbnailUrl: user.displayAvatarURL({ extension: 'png', size: 256 }),
    body:
      `${srcIcon}   <@${user.id}> advanced from **lv.${oldLevel}** → **lv.${nextCalc.level}**\n\n` +
      `${sp}   **total xp**  ·  **${fmt(nextCalc.xp)}**\n` +
      `${sp}   **chat**  ·  ${fmt(messages)} msgs   ·   **voice**  ·  ${fmtVoiceMinutes(voiceMinutes)}\n` +
      (nextCalc.isMax
        ? `${sp}   **max level reached**  ·  level ${MAX_LEVEL} unlocked`
        : `${sp}   **next (lv.${nextCalc.level + 1})**  ·  ${bar}`),
    footer: `level ${nextCalc.level} / ${MAX_LEVEL}`,
    accentColor: getEmbedColor(cfg),
  }), { allowedMentions: { users: [user.id] }, guildId: guild.id });
}

// ── Text Message Leveling ───────────────────────────────────────
async function processLevelMessage(client, message, cfg = null) {
  if (!message?.guild || message.system || message.author?.bot || !message.author?.id) return;
  const gid = message.guild.id;
  cfg = cfg || DB.getConfig(gid);
  const settings = getLevelSettings(cfg);
  if (!settings.enabled) return;
  if (isLevelIgnored(cfg, message.author.id)) return;

  const trimmed = String(message.content || '').trim();
  if (!trimmed) return;
  if (settings.ignoreCommands && trimmed.startsWith(getPrefix(cfg))) return;
  if (DB.isCategoryIgnored(gid, 'leveling', message.channel.id)) return;

  const now = message.createdTimestamp || Date.now();
  const cdKey = `${gid}:${message.author.id}`;
  if (settings.cooldownMs > 0) {
    const lastAt = levelCooldowns.get(cdKey) || 0;
    if (now - lastAt < settings.cooldownMs) return;
  }
  levelCooldowns.set(cdKey, now);
  if (levelCooldowns.size > 10_000) {
    const oldest = levelCooldowns.keys().next().value;
    levelCooldowns.delete(oldest);
  }

  const prevRaw = DB.getLevelEntry(gid, message.author.id);
  const statsTotal = Math.max(0, Number(DB.getUserMessageStats(gid, message.author.id)?.total) || 0);
  const prev = normalizeEntry(prevRaw, settings.msgXp);

  let oldLevel;
  let newMessages;
  let newTextXp;
  if (!prevRaw) {
    newMessages = Math.max(1, statsTotal);
    newTextXp = newMessages * settings.msgXp;
    oldLevel = calculateLevelProgress(Math.max(0, newTextXp - settings.msgXp)).level;
  } else {
    oldLevel = prev.level;
    const baseMsgs = prevRaw.reset_at ? prev.messages : Math.max(prev.messages, Math.max(0, statsTotal - 1));
    newMessages = baseMsgs + 1;
    newTextXp = prev.text_xp + settings.msgXp;
  }

  const newXp = newTextXp + prev.voice_xp;
  const nextCalc = calculateLevelProgress(newXp);
  const leveledUp = nextCalc.level > oldLevel && oldLevel < MAX_LEVEL;

  DB.setLevelEntry(gid, message.author.id, {
    xp: newXp,
    text_xp: newTextXp,
    voice_xp: prev.voice_xp,
    messages: newMessages,
    voice_minutes: prev.voice_minutes,
    voice_ticks: prev.voice_ticks,
    level: nextCalc.level,
    initialized_from_stats: true,
    ...(prevRaw?.reset_at ? { reset_at: prevRaw.reset_at } : {}),
    updated_at: now,
  }, !leveledUp);

  await grantMilestoneRoles(message.guild, message.member || message.author.id, nextCalc.level, cfg);

  if (!leveledUp) return;
  await announceLevelUp(message.guild, message.author, oldLevel, nextCalc, {
    source: 'chat',
    messages: newMessages,
    voiceMinutes: prev.voice_minutes,
  });
}

// ── Voice Channel Leveling (every 5 minutes in VC) ──────────────
function isVoiceStateEligible(voiceState, cfg) {
  if (!voiceState?.guild || !voiceState.channelId || !voiceState.member) return false;
  const member = voiceState.member;
  if (member.user?.bot) return false;
  if (isLevelIgnored(cfg, member.id)) return false;

  const settings = getLevelSettings(cfg);
  if (!settings.enabled || !settings.voiceEnabled) return false;

  const ch = voiceState.channel;
  if (!ch) return false;
  if (voiceState.guild.afkChannelId && ch.id === voiceState.guild.afkChannelId) return false;
  if (DB.isCategoryIgnored(voiceState.guild.id, 'leveling', ch.id)) return false;
  if (voiceState.serverDeaf) return false;
  if (settings.vcIgnoreSelfDeaf && voiceState.selfDeaf) return false;

  if (settings.vcRequireNonAlone) {
    const humans = [...(ch.members?.values() || [])].filter(m => !m.user?.bot);
    if (humans.length < 2) return false;
  }
  return true;
}

async function awardVoiceTick(guild, userId, ticks = 1) {
  if (ticks <= 0) return;
  const cfg = DB.getConfig(guild.id);
  const settings = getLevelSettings(cfg);
  if (!settings.enabled || !settings.voiceEnabled || isLevelIgnored(cfg, userId)) return;

  const prevRaw = DB.getLevelEntry(guild.id, userId);
  const entry = prevRaw
    ? normalizeEntry(prevRaw, settings.msgXp)
    : ensureMemberLevelInitialized(guild.id, userId, { defer: true });

  const oldLevel = entry.level;
  const addedMinutes = ticks * settings.vcIntervalMin;
  const addedXp = ticks * settings.vcXp;

  const newVoiceMinutes = entry.voice_minutes + addedMinutes;
  const newVoiceTicks = entry.voice_ticks + ticks;
  const newVoiceXp = entry.voice_xp + addedXp;
  const newXp = entry.text_xp + newVoiceXp;
  const nextCalc = calculateLevelProgress(newXp);
  const leveledUp = nextCalc.level > oldLevel && oldLevel < MAX_LEVEL;

  DB.setLevelEntry(guild.id, userId, {
    xp: newXp,
    text_xp: entry.text_xp,
    voice_xp: newVoiceXp,
    messages: entry.messages,
    voice_minutes: newVoiceMinutes,
    voice_ticks: newVoiceTicks,
    level: nextCalc.level,
    initialized_from_stats: true,
    ...(prevRaw?.reset_at ? { reset_at: prevRaw.reset_at } : {}),
    updated_at: Date.now(),
  }, !leveledUp);

  const member = guild.members.cache.get(userId) || await guild.members.fetch(userId).catch(() => null);
  if (member) {
    await grantMilestoneRoles(guild, member, nextCalc.level, cfg);
  }

  if (leveledUp) {
    const user = member?.user || await guild.client.users.fetch(userId).catch(() => null);
    if (user) {
      await announceLevelUp(guild, user, oldLevel, nextCalc, {
        source: 'voice',
        messages: entry.messages,
        voiceMinutes: newVoiceMinutes,
      });
    }
  }
}

function handleVoiceStateForLeveling(client, oldState, newState) {
  const state = newState || oldState;
  const guild = state?.guild;
  const member = state?.member;
  if (!guild || !member || member.user?.bot) return;

  const key = `${guild.id}:${member.id}`;
  const cfg = DB.getConfig(guild.id);
  const now = Date.now();

  const prevPresence = liveVoicePresence.get(key);
  if (prevPresence) flushVoicePresenceEntry(prevPresence, now, true);
  if (isVoicePresenceActive(newState, guild)) {
    liveVoicePresence.set(key, {
      guildId: guild.id,
      userId: member.id,
      inVc: true,
      isStreaming: Boolean(newState?.streaming),
      lastStatsAt: now,
    });
  } else {
    liveVoicePresence.delete(key);
  }

  const eligibleNow = isVoiceStateEligible(newState, cfg);
  const prevSess = activeVoiceSessions.get(key);

  if (prevSess) {
    const elapsed = Math.max(0, now - prevSess.lastCheckAt);
    prevSess.carryMs += elapsed;
    prevSess.lastCheckAt = now;
  }

  if (!eligibleNow) {
    activeVoiceSessions.delete(key);
    return;
  }

  if (prevSess) {
    prevSess.channelId = newState.channelId;
    prevSess.lastCheckAt = now;
  } else {
    activeVoiceSessions.set(key, {
      guildId: guild.id,
      userId: member.id,
      channelId: newState.channelId,
      lastCheckAt: now,
      carryMs: 0,
    });
  }
}

async function processVoiceTickSweep(client) {
  const now = Date.now();
  for (const [key, sess] of [...liveVoicePresence.entries()]) {
    const guild = client.guilds.cache.get(sess.guildId);
    if (!guild) {
      liveVoicePresence.delete(key);
      continue;
    }
    const vs = guild.voiceStates.cache.get(sess.userId);
    flushVoicePresenceEntry(sess, now, true);
    if (!isVoicePresenceActive(vs, guild)) {
      liveVoicePresence.delete(key);
      continue;
    }
    sess.isStreaming = Boolean(vs.streaming);
  }

  for (const [key, sess] of [...activeVoiceSessions.entries()]) {
    const guild = client.guilds.cache.get(sess.guildId);
    if (!guild) {
      activeVoiceSessions.delete(key);
      continue;
    }
    const cfg = DB.getConfig(guild.id);
    const settings = getLevelSettings(cfg);
    const intervalMs = settings.vcIntervalMin * 60_000;

    const vs = guild.voiceStates.cache.get(sess.userId);
    if (!vs || !isVoiceStateEligible(vs, cfg)) {
      activeVoiceSessions.delete(key);
      continue;
    }

    const elapsed = Math.max(0, now - sess.lastCheckAt);
    sess.carryMs += elapsed;
    sess.lastCheckAt = now;

    if (sess.carryMs >= intervalMs) {
      const ticks = Math.floor(sess.carryMs / intervalMs);
      sess.carryMs -= ticks * intervalMs;
      await awardVoiceTick(guild, sess.userId, ticks).catch(err =>
        console.error('[Leveling VC] tick award error:', err.message)
      );
    }
  }
}

function restoreVoiceSessionsForLeveling(client) {
  const now = Date.now();
  let count = 0;
  for (const guild of client.guilds.cache.values()) {
    const cfg = DB.getConfig(guild.id);
    for (const vs of guild.voiceStates.cache.values()) {
      const key = `${guild.id}:${vs.id}`;
      if (!vs.member?.user?.bot && isVoicePresenceActive(vs, guild) && !liveVoicePresence.has(key)) {
        liveVoicePresence.set(key, {
          guildId: guild.id,
          userId: vs.id,
          inVc: true,
          isStreaming: Boolean(vs.streaming),
          lastStatsAt: now,
        });
      }
      if (!isVoiceStateEligible(vs, cfg)) continue;
      if (!activeVoiceSessions.has(key)) {
        activeVoiceSessions.set(key, {
          guildId: guild.id,
          userId: vs.id,
          channelId: vs.channelId,
          lastCheckAt: now,
          carryMs: 0,
        });
        count++;
      }
    }
  }
  return count;
}

function startVoiceLevelTicker(client) {
  if (voiceTickerTimer) clearInterval(voiceTickerTimer);
  restoreVoiceSessionsForLeveling(client);
  voiceTickerTimer = setInterval(() => {
    processVoiceTickSweep(client).catch(err =>
      console.error('[Leveling VC] sweep error:', err.message)
    );
  }, 30_000);
  voiceTickerTimer.unref?.();
}

// ── Level Card & Leaderboard Builders ───────────────────────────
function buildLevelCardComponents(guild, targetUser, member, cfg = null) {
  const gid = guild.id;
  cfg = cfg || DB.getConfig(gid);
  const settings = getLevelSettings(cfg);

  if (isOwner(targetUser.id)) {
    return [v2Container([v2Text('\u200b')], getEmbedColor(cfg))];
  }

  const snap = getMemberLevelSnapshot(gid, targetUser.id);
  const sp = getEmoji(cfg, 'sparkle');
  const st = getEmoji(cfg, 'starOut');
  const cr = getEmoji(cfg, 'crown');
  const vc = getEmoji(cfg, 'vc');
  const ch = getEmoji(cfg, 'modChat');
  const displayName = member?.displayName || targetUser.username;
  const barLine = formatLevelProgressBar(snap);

  const lines = [
    `${cr}   **level**  ·  **${snap.level}** / ${MAX_LEVEL}${snap.rank ? `   ·   **rank**  ·  **#${snap.rank}** / ${fmt(snap.totalRanked)}` : ''}`,
    `${sp}   **total xp**  ·  **${fmt(snap.xp)}**`,
    '',
    `${ch}   **messages**  ·  **${fmt(snap.messages)}** *(${fmt(snap.textXp)} xp)*`,
    `${vc}   **voice time**  ·  **${fmtVoiceMinutes(snap.voiceMinutes)}** *(${fmt(snap.voiceXp)} xp)*`,
    '',
    snap.isMax
      ? `${st}   **progress**  ·  ${barLine}`
      : `${st}   **to lv.${snap.level + 1}**  ·  ${barLine}`,
  ];

  if (snap.ignored) {
    lines.push(`${sp}   *level progression is currently ignored for this member.*`);
  } else if (!snap.isMax) {
    lines.push(`${sp}   **needed**  ·  **${fmt(snap.remaining)} xp** more`);
  }

  return v2Panel({
    title: `${cr}   **${displayName}'s level**`,
    subtitle: guild.name,
    thumbnailUrl: (member || targetUser).displayAvatarURL({ extension: 'png', size: 256 }),
    body: lines.join('\n'),
    footer: `chat · ${settings.msgXp}xp/msg   ·   voice · ${settings.vcXp}xp / ${settings.vcIntervalMin}m`,
    accentColor: getEmbedColor(cfg),
  });
}

function buildLevelLeaderboardComponents(guild, cfg = null, mode = 'all') {
  const gid = guild.id;
  cfg = cfg || DB.getConfig(gid);
  const rows = getLevelLeaderboard(gid, 10, mode);
  const sp = getEmoji(cfg, 'sparkle');
  const cr = getEmoji(cfg, 'crown');

  const modeTitle = mode === 'voice' ? 'voice leaderboard' : mode === 'text' ? 'chat leaderboard' : 'level leaderboard';
  const body = rows.length
    ? rows.map((r, i) => {
        const badge = `\`${String(i + 1).padStart(2, '0')}.\``;
        if (mode === 'voice') {
          return `${badge}   <@${r.userId}>  —  **${fmtVoiceMinutes(r.voiceMinutes)}** · **${fmt(r.voiceXp)} xp**`;
        }
        if (mode === 'text') {
          return `${badge}   <@${r.userId}>  —  **${fmt(r.messages)} msgs** · **${fmt(r.textXp)} xp**`;
        }
        return `${badge}   <@${r.userId}>  —  **lv.${r.level}** · ${fmt(r.xp)} xp · ${fmtVoiceMinutes(r.voiceMinutes)} vc`;
      }).join('\n')
    : `${sp}   *no activity tracked yet.*`;

  return v2Panel({
    title: `${cr}   **${modeTitle}**`,
    subtitle: guild.name,
    body,
    footer: `top ${rows.length} members  ·  max level ${MAX_LEVEL}`,
    accentColor: getEmbedColor(cfg),
  });
}

async function backfillLevelRoles(guild) {
  const cfg = DB.getConfig(guild.id);
  const roleMap = getLevelRoleMap(cfg);
  if (!Object.keys(roleMap).length) return 0;
  await guild.members.fetch().catch(() => {});
  let granted = 0;
  for (const member of guild.members.cache.values()) {
    if (member.user?.bot || isOwner(member.id) || isLevelIgnored(cfg, member.id)) continue;
    const snap = getMemberLevelSnapshot(guild.id, member.id);
    for (const [lvlStr, rid] of Object.entries(roleMap)) {
      const lvl = Number(lvlStr);
      if (snap.level >= lvl && rid && !member.roles.cache.has(rid)) {
        const ok = await member.roles.add(rid, `Reached Level ${lvl}`).then(() => true).catch(() => false);
        if (ok) granted++;
      }
    }
  }
  return granted;
}

async function handleLevelCardReply(target, targetUser, member = null) {
  const guild = target.guild;
  const cfg = DB.getConfig(guild.id);
  if (cfg?.level_enabled === false) return null;
  const resolvedMember = member || await guild.members.fetch(targetUser.id).catch(() => null);
  if (resolvedMember) {
    const snap = getMemberLevelSnapshot(guild.id, targetUser.id);
    await grantMilestoneRoles(guild, resolvedMember, snap.level);
  }
  const panel = buildLevelCardComponents(guild, targetUser, resolvedMember, cfg);
  return replyV2(target, panel, { allowedMentions: { parse: [] }, guildId: guild.id });
}

async function handleLevelLeaderboardReply(target, mode = 'all') {
  const guild = target.guild;
  const cfg = DB.getConfig(guild.id);
  if (cfg?.level_enabled === false) return null;
  const panel = buildLevelLeaderboardComponents(guild, cfg, mode);
  return replyV2(target, panel, { allowedMentions: { parse: [] }, guildId: guild.id });
}

module.exports = {
  MAX_LEVEL,
  DEFAULT_LEVEL_COOLDOWN_MS,
  DEFAULT_MSG_XP,
  DEFAULT_VC_XP,
  DEFAULT_VC_INTERVAL_MIN,
  getLevelSettings,
  getLevelRoleMap,
  xpForLevel,
  cumulativeXpForLevel,
  calculateLevelProgress,
  formatLevelProgressBar,
  ensureMemberLevelInitialized,
  syncGuildLevelsFromMessageStats,
  isLevelIgnored,
  resetUserLevel,
  setUserLevelIgnored,
  getMemberLevelSnapshot,
  getLevelLeaderboard,
  processLevelMessage,
  handleVoiceStateForLeveling,
  restoreVoiceSessionsForLeveling,
  startVoiceLevelTicker,
  backfillLevelRoles,
  getLiveVoiceAndStreamTotals,
  buildLevelCardComponents,
  buildLevelLeaderboardComponents,
  handleLevelCardReply,
  handleLevelLeaderboardReply,
};
