'use strict';

const { PermissionFlagsBits, ChannelType } = require('discord.js');
const DB = require('../../db');
const { fmt, fmtDuration, getEmoji, getEmbedColor, isOwnerOrAdmin, todayKey } = require('../utils');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, v2Panel, v2Notice, v2Payload } = require('../v2');

const activeScans = new Map();

const SCAN_CONCURRENCY = 6;
const FETCH_TIMEOUT_MS = 25_000;
const FETCH_MAX_RETRIES = 2;
const STALL_TIMEOUT_MS = 180_000;

function addCount(map, userId, dKey, recentCutoffMs, ts) {
  let entry = map.get(userId);
  if (!entry) {
    entry = { total: 0, days: {} };
    map.set(userId, entry);
  }
  entry.total += 1;
  if (dKey && ts >= recentCutoffMs) {
    entry.days[dKey] = (entry.days[dKey] || 0) + 1;
  }
}

function recordLiveUserMessage(guildId, userId, createdAt = Date.now()) {
  if (!guildId || !userId) return;
  const dKey = todayKey(createdAt);
  DB.incrementUserMessage(guildId, userId, dKey);

  const scan = activeScans.get(guildId);
  if (scan && createdAt >= scan.startedAt) {
    addCount(scan.liveDelta, userId, dKey, scan.recentCutoffMs, createdAt);
  }
}

function getActiveMessageScan(guildId) {
  const s = activeScans.get(guildId);
  if (!s) return null;
  return {
    guildId: s.guildId,
    startedAt: s.startedAt,
    lastActivityAt: s.lastActivityAt,
    stopRequested: s.stopRequested,
    phase: s.phase,
    activeChannels: [...s.activeChannels.entries()].map(([id, msgs]) => ({ id, msgs })),
    completedChannels: s.channelsScanned + s.channelsSkipped,
    totalChannels: s.totalChannels,
    totalMessagesScanned: s.totalMessagesScanned,
    channelsScanned: s.channelsScanned,
    channelsSkipped: s.channelsSkipped,
  };
}

function requestStopMessageScan(guildId) {
  const s = activeScans.get(guildId);
  if (!s) return false;
  s.stopRequested = true;
  if (!s.abortReason) s.abortReason = 'stopped';
  return true;
}

function buildMessageScanProgressPanel(snapshot) {
  const cfg = DB.getConfig(snapshot.guildId);
  const elapsed = fmtDuration(Math.max(1000, Date.now() - snapshot.startedAt));
  const lastSec = Math.max(0, Math.floor((Date.now() - snapshot.lastActivityAt) / 1000));
  const sp = getEmoji(cfg, 'sparkle');
  const ch = getEmoji(cfg, 'modChat');

  let statusLine;
  if (snapshot.stopRequested) {
    statusLine = `${getEmoji(cfg, 'cross')}   stopping scan and saving scanned progress...`;
  } else if (snapshot.phase === 'collecting') {
    statusLine = `${sp}   collecting readable channels & threads...`;
  } else {
    const active = snapshot.activeChannels || [];
    const activeText = active.length
      ? active.slice(0, 4).map(c => `<#${c.id}> (${fmt(c.msgs)})`).join(', ')
        + (active.length > 4 ? ` *+${active.length - 4} more*` : '')
      : '*finishing up...*';

    statusLine =
      `${ch}   scanning **${fmt(snapshot.completedChannels)}/${fmt(snapshot.totalChannels)}** channels  —  **${fmt(snapshot.totalMessagesScanned)}** messages counted\n\n` +
      `· **active**  —  ${activeText}\n` +
      `· **elapsed**  —  ${elapsed}   ·   **last batch**  —  ${lastSec}s ago`;
  }

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`msgscan:stop:${snapshot.guildId}`)
      .setLabel(snapshot.stopRequested ? 'stopping...' : 'stop & save')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(Boolean(snapshot.stopRequested))
  );

  return v2Panel({
    title: `${sp}   **server message scan**`,
    body: statusLine,
    footer: 'counts non-bot messages across readable channels & threads',
    innerRows: [row],
    accentColor: getEmbedColor(cfg),
  });
}

async function handleMessageScanButton(interaction) {
  const parts = String(interaction.customId || '').split(':');
  if (parts[0] !== 'msgscan' || parts[1] !== 'stop') return;
  const gid = parts[2] || interaction.guild?.id;
  const cfg = gid ? DB.getConfig(gid) : null;
  const cross = getEmoji(cfg, 'cross');

  if (!isOwnerOrAdmin(interaction.member)) {
    return interaction.reply(v2Payload(v2Notice(`${cross}   only admins or the server owner can stop a message scan.`), { ephemeral: true, guildId: gid })).catch(() => {});
  }
  const active = activeScans.get(gid);
  if (active?.startedBy && interaction.user.id !== active.startedBy) {
    return interaction.reply(v2Payload(v2Notice(`${cross}   only <@${active.startedBy}> can use this button.`), { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid })).catch(() => {});
  }
  const stopped = requestStopMessageScan(gid);
  if (!stopped) {
    return interaction.reply(v2Payload(v2Notice(`${getEmoji(cfg, 'modInfo')}   no message scan is currently running.`), { ephemeral: true, guildId: gid })).catch(() => {});
  }
  const snap = getActiveMessageScan(gid);
  if (snap) {
    await interaction.update(v2Payload(buildMessageScanProgressPanel(snap), { allowedMentions: { parse: [] }, guildId: gid })).catch(() => {});
  } else {
    await interaction.reply(v2Payload(v2Notice(`${getEmoji(cfg, 'check')}   stop requested — finalizing partial results...`), { ephemeral: true, guildId: gid })).catch(() => {});
  }
}

async function fetchBatchWithTimeout(ch, opts) {
  for (let attempt = 0; attempt <= FETCH_MAX_RETRIES; attempt++) {
    let timer = null;
    try {
      const batch = await Promise.race([
        ch.messages.fetch(opts),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('FETCH_TIMEOUT')), FETCH_TIMEOUT_MS);
        }),
      ]);
      clearTimeout(timer);
      return { ok: true, batch };
    } catch (err) {
      if (timer) clearTimeout(timer);
      const code = err?.code;
      if (code === 50001 || code === 50013 || code === 10003) {
        return { ok: false, fatal: true, error: err.message };
      }
      if (attempt < FETCH_MAX_RETRIES) {
        await new Promise(r => setTimeout(r, 1500 * (attempt + 1)));
      } else {
        return { ok: false, fatal: false, error: err?.message || 'Fetch failed' };
      }
    }
  }
  return { ok: false, fatal: false, error: 'Fetch retries exhausted' };
}

async function collectScannableChannels(guild, botMember, scanState) {
  await guild.channels.fetch().catch(() => null);
  if (scanState.stopRequested) return [];
  scanState.lastActivityAt = Date.now();

  const activeThreadsRes = await guild.channels.fetchActiveThreads().catch(() => null);
  scanState.lastActivityAt = Date.now();

  const byId = new Map();
  const threadParents = [];

  const hasReadPerms = (ch) => {
    if (!ch || !botMember) return false;
    const perms = ch.permissionsFor(botMember);
    return Boolean(
      perms?.has(PermissionFlagsBits.ViewChannel)
      && perms?.has(PermissionFlagsBits.ReadMessageHistory)
    );
  };

  for (const ch of guild.channels.cache.values()) {
    if (!ch) continue;
    if (
      ch.type === ChannelType.GuildText
      || ch.type === ChannelType.GuildAnnouncement
      || ch.type === ChannelType.GuildForum
      || ch.type === ChannelType.GuildMedia
    ) {
      if (hasReadPerms(ch)) threadParents.push(ch);
    }
    if (ch.isTextBased?.() && !ch.isThread?.()) {
      if (hasReadPerms(ch)) byId.set(ch.id, ch);
    }
  }

  if (activeThreadsRes?.threads) {
    for (const th of activeThreadsRes.threads.values()) {
      if (th?.isTextBased?.() && hasReadPerms(th)) byId.set(th.id, th);
    }
  }

  for (const parent of threadParents) {
    if (scanState.stopRequested) break;
    if (!parent.threads?.fetchArchived) continue;
    for (const type of ['public', 'private']) {
      if (scanState.stopRequested) break;
      if (type === 'private' && !parent.permissionsFor(botMember)?.has(PermissionFlagsBits.ManageThreads)) {
        continue;
      }
      let before = undefined;
      while (!scanState.stopRequested) {
        const res = await parent.threads.fetchArchived({ type, limit: 100, ...(before ? { before } : {}) }).catch(() => null);
        scanState.lastActivityAt = Date.now();
        if (!res?.threads?.size) break;
        for (const th of res.threads.values()) {
          if (th?.isTextBased?.() && hasReadPerms(th)) byId.set(th.id, th);
        }
        if (!res.hasMore) break;
        const last = [...res.threads.values()].pop();
        if (!last || last.id === before) break;
        before = last.id;
      }
    }
  }

  return [...byId.values()];
}

async function scanGuildMessageHistory(guild, { onProgress = null, startedBy = null } = {}) {
  if (activeScans.has(guild.id)) {
    return {
      ok: false,
      alreadyRunning: true,
      active: getActiveMessageScan(guild.id),
      error: 'a server message scan is already running for this server.',
    };
  }

  const startedAt = Date.now();
  const recentCutoffMs = startedAt - (65 * 24 * 60 * 60 * 1000);
  const scanState = {
    guildId: guild.id,
    startedBy: startedBy ? String(startedBy) : null,
    startedAt,
    recentCutoffMs,
    lastActivityAt: startedAt,
    stopRequested: false,
    abortReason: null,
    phase: 'collecting',
    activeChannels: new Map(),
    totalChannels: 0,
    totalMessagesScanned: 0,
    channelsScanned: 0,
    channelsSkipped: 0,
    liveDelta: new Map(),
  };
  activeScans.set(guild.id, scanState);

  let heartbeat = null;
  let lastProgressAt = 0;
  const emitProgress = async (force = false) => {
    if (typeof onProgress !== 'function') return;
    if (!force && Date.now() - lastProgressAt < 3500) return;
    lastProgressAt = Date.now();
    await onProgress(getActiveMessageScan(guild.id)).catch(() => {});
  };

  try {
    await emitProgress(true);

    heartbeat = setInterval(() => {
      if (!scanState.stopRequested && Date.now() - scanState.lastActivityAt > STALL_TIMEOUT_MS) {
        scanState.stopRequested = true;
        scanState.abortReason = 'stalled';
      }
      void emitProgress(false);
    }, 8000);
    heartbeat.unref?.();

    const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
    const channels = await collectScannableChannels(guild, botMember, scanState);
    if (scanState.stopRequested) {
      return {
        ok: true,
        stopped: true,
        abortReason: scanState.abortReason || 'stopped',
        channelsScanned: 0,
        channelsSkipped: 0,
        totalChannels: channels.length,
        totalMessagesScanned: 0,
        userCount: 0,
        savedPartial: false,
      };
    }
    if (!channels.length) {
      return { ok: false, error: 'no readable channels found (`ViewChannel` + `ReadMessageHistory` required).' };
    }

    scanState.phase = 'scanning';
    scanState.totalChannels = channels.length;

    const scannedMap = new Map();
    const dayCache = new Map();
    const getFastDayKey = (ts) => {
      const bucket = Math.floor(ts / 900_000);
      let cached = dayCache.get(bucket);
      if (!cached) {
        cached = todayKey(ts);
        if (dayCache.size > 20_000) dayCache.clear();
        dayCache.set(bucket, cached);
      }
      return cached;
    };

    let queueIdx = 0;
    const workerCount = Math.min(SCAN_CONCURRENCY, channels.length);

    const scanSingleChannel = async (ch) => {
      scanState.activeChannels.set(ch.id, 0);
      await emitProgress(false);

      let before = undefined;
      let batches = 0;
      let hadError = false;

      try {
        while (!scanState.stopRequested) {
          const opts = before ? { limit: 100, before } : { limit: 100 };
          const res = await fetchBatchWithTimeout(ch, opts);
          scanState.lastActivityAt = Date.now();

          if (!res.ok) { hadError = true; break; }
          const batch = res.batch;
          if (!batch || batch.size === 0) break;

          let oldestId = null;
          let oldestTs = Infinity;
          let addedInBatch = 0;

          for (const msg of batch.values()) {
            const ts = msg.createdTimestamp || 0;
            if (ts < oldestTs) { oldestTs = ts; oldestId = msg.id; }
            if (!msg.author || msg.author.bot) continue;
            if (ts >= startedAt) continue;

            addedInBatch += 1;
            scanState.totalMessagesScanned += 1;
            const dKey = ts >= recentCutoffMs ? getFastDayKey(ts) : null;
            addCount(scannedMap, msg.author.id, dKey, recentCutoffMs, ts);
          }

          if (addedInBatch > 0) {
            scanState.activeChannels.set(ch.id, (scanState.activeChannels.get(ch.id) || 0) + addedInBatch);
          }

          batches += 1;
          if (Date.now() - lastProgressAt >= 4000) await emitProgress(true);
          if (batch.size < 100 || !oldestId || oldestId === before) break;
          before = oldestId;
          if (batches % 15 === 0) await new Promise(r => setTimeout(r, 5));
        }
      } finally {
        scanState.activeChannels.delete(ch.id);
        if (hadError) scanState.channelsSkipped += 1;
        else scanState.channelsScanned += 1;
      }
    };

    await emitProgress(true);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (!scanState.stopRequested) {
          const idx = queueIdx++;
          if (idx >= channels.length) break;
          await scanSingleChannel(channels[idx]);
        }
      })
    );

    for (const [userId, delta] of scanState.liveDelta.entries()) {
      let target = scannedMap.get(userId);
      if (!target) { target = { total: 0, days: {} }; scannedMap.set(userId, target); }
      target.total += delta.total;
      for (const [dk, cnt] of Object.entries(delta.days)) {
        target.days[dk] = (target.days[dk] || 0) + cnt;
      }
      scanState.totalMessagesScanned += delta.total;
    }

    const wasStopped = Boolean(scanState.stopRequested);
    const shouldSave = !wasStopped || scannedMap.size > 0;
    if (shouldSave) {
      const finalObj = {};
      for (const [userId, data] of scannedMap.entries()) finalObj[userId] = data;
      DB.replaceGuildMessageStats(guild.id, finalObj);
    }

    return {
      ok: true,
      stopped: wasStopped,
      abortReason: scanState.abortReason,
      savedPartial: wasStopped && shouldSave,
      channelsScanned: scanState.channelsScanned,
      channelsSkipped: scanState.channelsSkipped,
      totalChannels: scanState.totalChannels,
      totalMessagesScanned: scanState.totalMessagesScanned,
      userCount: scannedMap.size,
      elapsedMs: Date.now() - startedAt,
    };
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    activeScans.delete(guild.id);
  }
}

module.exports = {
  recordLiveUserMessage,
  getActiveMessageScan,
  requestStopMessageScan,
  buildMessageScanProgressPanel,
  handleMessageScanButton,
  scanGuildMessageHistory,
};
