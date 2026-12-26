'use strict';

const http = require('http');
const { URL } = require('url');
const { ChannelType } = require('discord.js');
const DB = require('../../db');
const { EMOJIS } = require('../constants');
const { logInfo, logWarn, logError } = require('../logger');
const { getEmbedColor, formatHexColor } = require('../utils');
const {
  getTicketConfig, saveTicketConfig, normalizePanel, normalizeMultiPanel,
  deployTicketPanel, deployMultiPanel, finalizeCloseTicket, reopenTicket,
  deleteTicket, captureTicketTranscript, renderStandaloneTranscriptHtml,
} = require('./tickets');
const {
  setActiveBoundPort, getTicketWebPort, resolvePublicBaseUrl,
  verifyDashboardToken, verifyTranscriptSig, signTranscriptUrl,
} = require('./ticketLinks');

let serverInstance = null;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(html);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (_) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function authorizeRequest(query, body = {}) {
  const guildId = String(query.guild || body.guild || '').trim();
  const exp = query.exp || body.exp;
  const sig = query.sig || body.sig;
  if (!verifyDashboardToken(guildId, exp, sig)) return null;
  return guildId;
}

function buildGuildPayload(client, guildId) {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return null;
  const cfg = DB.getConfig(guildId);
  const tCfg = getTicketConfig(guildId);
  const allTickets = DB.getGuildTickets(guildId);

  const channels = [];
  const categories = [];
  for (const ch of guild.channels.cache.values()) {
    if (ch.type === ChannelType.GuildCategory) {
      categories.push({ id: ch.id, name: ch.name, position: ch.rawPosition ?? 0 });
    } else if (ch.type === ChannelType.GuildText || ch.type === ChannelType.GuildAnnouncement) {
      channels.push({ id: ch.id, name: ch.name, parentId: ch.parentId || null, position: ch.rawPosition ?? 0 });
    }
  }
  channels.sort((a, b) => a.position - b.position);
  categories.sort((a, b) => a.position - b.position);

  const roles = [...guild.roles.cache.values()]
    .filter(r => r.id !== guild.id && !r.managed)
    .sort((a, b) => b.position - a.position)
    .map(r => ({ id: r.id, name: r.name, color: r.hexColor || '#99aab5' }));

  const rated = allTickets.filter(t => typeof t.rating === 'number');
  const avgRating = rated.length ? Number((rated.reduce((s, t) => s + t.rating, 0) / rated.length).toFixed(2)) : null;
  const claimed = allTickets.filter(t => t.claimed_at && t.created_at);
  const avgClaimSec = claimed.length
    ? Math.round(claimed.reduce((s, t) => s + Math.max(0, t.claimed_at - t.created_at), 0) / claimed.length / 1000)
    : null;

  const ticketsOut = allTickets.slice(0, 150).map(t => ({
    ...t,
    transcript_url: signTranscriptUrl(guildId, t.id),
  }));

  return {
    guild: {
      id: guild.id,
      name: guild.name,
      icon: guild.iconURL({ extension: 'png', size: 128 }) || null,
      memberCount: guild.memberCount || 0,
      defaultColor: formatHexColor(getEmbedColor(cfg)),
    },
    channels,
    categories,
    roles,
    emojiSlots: Object.keys(EMOJIS),
    ticketConfig: tCfg,
    tickets: ticketsOut,
    stats: {
      total: allTickets.length,
      open: allTickets.filter(t => t.status === 'open').length,
      closed: allTickets.filter(t => t.status === 'closed').length,
      claimed: allTickets.filter(t => t.status === 'open' && t.claimed_by).length,
      avgRating,
      ratingCount: rated.length,
      avgClaimSec,
    },
  };
}

function renderLandingHtml() {
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>Zuko Ticket Dashboard</title>'
    + '<style>body{margin:0;background:#0d0e11;color:#e6e7eb;font-family:Inter,system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;}'
    + '.box{max-width:480px;background:#18191c;border:1px solid #2b2d33;border-radius:14px;padding:28px;text-align:center;}'
    + 'h1{margin:0 0 8px;font-size:20px;font-weight:700;}p{color:#9ca3af;font-size:14px;line-height:1.55;margin:0 0 14px;}code{background:#101114;padding:3px 7px;border-radius:6px;border:1px solid #2b2d33;color:#f3f4f6;}</style>'
    + '</head><body><div class="box"><h1>Zuko Ticket Customizer</h1>'
    + '<p>Web server is online. Run <code>/ticket dashboard</code> in your Discord server to get your authenticated setup link.</p>'
    + '<p style="font-size:12px;color:#6b7280">Sessions are signed per-server using HMAC tokens.</p></div></body></html>';
}

function renderTranscriptWebHtml(tr, guildId, authQs) {
  const msgsHtml = (tr.messages || []).map(m => {
    const dt = new Date(m.created_at || Date.now()).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
    const atts = (m.attachments || []).map(a => {
      const isImg = /\.(png|jpe?g|gif|webp)(\?|$)/i.test(a.url || '');
      return isImg
        ? '<a href="' + esc(a.url) + '" target="_blank"><img src="' + esc(a.url) + '" alt="' + esc(a.name) + '" style="max-width:340px;max-height:240px;border-radius:8px;margin-top:8px;display:block;border:1px solid #2b2d33"></a>'
        : '<div style="margin-top:6px"><a href="' + esc(a.url) + '" target="_blank" style="color:#93c5fd;font-size:13px">' + esc(a.name || a.url) + '</a></div>';
    }).join('');
    const av = m.author_avatar
      ? '<img src="' + esc(m.author_avatar) + '" style="width:36px;height:36px;border-radius:50%;object-fit:cover;flex-shrink:0">'
      : '<div style="width:36px;height:36px;border-radius:50%;background:#26282e;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px;flex-shrink:0">' + esc((m.author_tag || '?').slice(0, 2).toUpperCase()) + '</div>';
    return '<div class="m">' + av + '<div style="min-width:0;flex:1">'
      + '<div class="mh"><strong>' + esc(m.author_tag) + '</strong>' + (m.bot ? '<span class="tag">APP</span>' : '') + '<span>' + esc(dt) + '</span></div>'
      + (m.content ? '<div class="mc">' + esc(m.content).replace(/\n/g, '<br>') + '</div>' : '')
      + atts + '</div></div>';
  }).join('');

  const qaHtml = (tr.answers || []).length
    ? '<div class="card"><div class="lbl">Submitted Form Answers</div>'
      + tr.answers.map(a => '<div class="qa"><strong>' + esc(a.label) + '</strong><div>' + esc(a.value || '—').replace(/\n/g, '<br>') + '</div></div>').join('')
      + '</div>'
    : '';

  const downloadUrl = '/api/transcript-html?guild=' + encodeURIComponent(guildId) + '&id=' + encodeURIComponent(tr.ticket_id) + authQs;

  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>Transcript #' + String(tr.ticket_num).padStart(4, '0') + ' · ' + esc(tr.guild_name) + '</title>'
    + '<style>*{box-sizing:border-box}body{margin:0;background:#0d0e11;color:#e6e7eb;font-family:Inter,system-ui,-apple-system,sans-serif;padding:24px 16px;}'
    + '.wrap{max-width:920px;margin:0 auto}.card{background:#18191c;border:1px solid #2b2d33;border-radius:12px;padding:18px 20px;margin-bottom:16px;}'
    + '.top{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px}'
    + 'h1{margin:0;font-size:19px}.btn{background:#26282e;color:#fff;border:1px solid #353840;padding:8px 14px;border-radius:8px;text-decoration:none;font-size:13px;font-weight:600}'
    + '.btn:hover{background:#31343d}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;font-size:13px;color:#b5bac1}'
    + '.lbl{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:#8e9297;margin-bottom:10px;font-weight:700}'
    + '.qa{padding:8px 12px;background:#111216;border-radius:8px;margin-bottom:8px;border:1px solid #23252b;font-size:13px}.qa strong{display:block;color:#fff;margin-bottom:3px}'
    + '.m{display:flex;gap:12px;padding:12px 16px;border-bottom:1px solid #22242a}.m:last-child{border-bottom:none}'
    + '.mh{display:flex;align-items:center;gap:8px;font-size:12px;color:#8e9297;margin-bottom:4px}.mh strong{color:#fff;font-size:14px}'
    + '.tag{background:#3a3f4b;color:#fff;font-size:10px;padding:1px 6px;border-radius:4px;font-weight:700}'
    + '.mc{font-size:14px;line-height:1.45;color:#dbdee1;word-break:break-word}</style></head><body><div class="wrap">'
    + '<div class="card"><div class="top"><h1>' + esc(tr.guild_name) + ' · Ticket #' + String(tr.ticket_num).padStart(4, '0') + '</h1>'
    + '<a class="btn" href="' + downloadUrl + '">Download .html</a></div>'
    + '<div class="grid"><div><strong>Panel:</strong> ' + esc(tr.panel_name) + '</div>'
    + '<div><strong>Opener:</strong> ' + esc(tr.opener_tag) + '</div>'
    + '<div><strong>Messages:</strong> ' + (tr.messages?.length || 0) + '</div>'
    + '<div><strong>Close Reason:</strong> ' + esc(tr.close_reason || 'None') + '</div>'
    + (tr.rating ? '<div><strong>Rating:</strong> ' + '★'.repeat(tr.rating) + '☆'.repeat(5 - tr.rating) + (tr.rating_comment ? ' (' + esc(tr.rating_comment) + ')' : '') + '</div>' : '')
    + '</div></div>' + qaHtml
    + '<div class="card" style="padding:4px 0"><div class="lbl" style="padding:12px 16px 4px">Conversation History</div>'
    + (msgsHtml || '<div style="padding:16px;color:#8e9297">No messages found.</div>')
    + '</div></div></body></html>';
}

function renderDashboardHtml(initialData, authParams) {
  const safeDataJson = JSON.stringify(initialData).replace(/</g, '\\u003c');
  const safeAuthJson = JSON.stringify(authParams).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(initialData.guild.name)} — Zuko Ticket Customizer</title>
<style>
  :root {
    --bg: #0d0e11;
    --panel: #141519;
    --card: #18191c;
    --card2: #1f2126;
    --border: #2a2d35;
    --text: #eceef2;
    --muted: #9398a3;
    --accent: #e5e7eb;
    --primary: #f3f4f6;
    --danger: #dc2626;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font-family: Inter, system-ui, -apple-system, sans-serif; min-height: 100vh; display: flex; flex-direction: column; }
  header { background: var(--panel); border-bottom: 1px solid var(--border); padding: 14px 24px; display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; position: sticky; top: 0; z-index: 30; }
  .brand { display: flex; align-items: center; gap: 12px; }
  .brand img, .g-fallback { width: 38px; height: 38px; border-radius: 10px; object-fit: cover; border: 1px solid var(--border); background: var(--card2); display: flex; align-items: center; justify-content: center; font-weight: 700; }
  .brand h1 { margin: 0; font-size: 16px; font-weight: 700; }
  .brand small { color: var(--muted); font-size: 12px; display: block; }
  nav { display: flex; gap: 8px; flex-wrap: wrap; }
  .tab-btn { background: transparent; color: var(--muted); border: 1px solid transparent; padding: 8px 14px; border-radius: 8px; cursor: pointer; font-size: 13px; font-weight: 600; transition: .15s; }
  .tab-btn:hover { color: var(--text); background: var(--card); }
  .tab-btn.active { background: var(--card2); color: #fff; border-color: var(--border); }
  main { max-width: 1280px; width: 100%; margin: 22px auto; padding: 0 20px 48px; flex: 1; }
  .grid { display: grid; gap: 16px; }
  .stats-grid { grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); margin-bottom: 20px; }
  .stat { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 16px; }
  .stat .k { font-size: 11px; text-transform: uppercase; letter-spacing: .07em; color: var(--muted); font-weight: 700; }
  .stat .v { font-size: 26px; font-weight: 700; margin-top: 6px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 18px 20px; }
  .split { display: grid; grid-template-columns: 1.25fr .9fr; gap: 18px; align-items: start; }
  @media (max-width: 960px) { .split { grid-template-columns: 1fr; } }
  h2 { margin: 0 0 6px; font-size: 16px; }
  h3 { margin: 0 0 12px; font-size: 14px; color: var(--muted); text-transform: uppercase; letter-spacing: .06em; }
  .sub { color: var(--muted); font-size: 13px; margin-bottom: 16px; }
  .field { margin-bottom: 14px; }
  .field label { display: block; font-size: 12px; font-weight: 600; color: #c7cbd4; margin-bottom: 5px; }
  .row2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .row3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 12px; }
  @media (max-width: 680px) { .row2, .row3 { grid-template-columns: 1fr; } }
  input[type="text"], input[type="number"], input[type="url"], select, textarea {
    width: 100%; background: #101114; color: var(--text); border: 1px solid var(--border);
    border-radius: 8px; padding: 9px 11px; font-size: 13px; font-family: inherit; outline: none;
  }
  input:focus, select:focus, textarea:focus { border-color: #5b6170; }
  textarea { min-height: 76px; resize: vertical; }
  .toggle-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 12px; background: #101114; border: 1px solid var(--border); border-radius: 8px; margin-bottom: 8px; }
  .toggle-row span { font-size: 13px; font-weight: 500; }
  .toggle-row small { display: block; font-size: 11px; color: var(--muted); }
  .btn { background: #262932; color: #fff; border: 1px solid #383c47; padding: 8px 14px; border-radius: 8px; cursor: pointer; font-size: 13px; font-weight: 600; display: inline-flex; align-items: center; gap: 6px; text-decoration: none; }
  .btn:hover { background: #313540; }
  .btn.primary { background: #e5e7eb; color: #111317; border-color: #e5e7eb; }
  .btn.primary:hover { background: #ffffff; }
  .btn.danger { background: rgba(220,38,38,.14); color: #fca5a5; border-color: rgba(220,38,38,.35); }
  .btn.danger:hover { background: rgba(220,38,38,.25); }
  .btn-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .list-item { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 12px 14px; background: #111216; border: 1px solid var(--border); border-radius: 10px; margin-bottom: 8px; cursor: pointer; }
  .list-item.selected { border-color: #8b92a5; background: #171920; }
  .chip { display: inline-block; padding: 2px 8px; border-radius: 99px; font-size: 11px; font-weight: 600; background: var(--card2); border: 1px solid var(--border); color: var(--muted); }
  .chip.open { color: #e5e7eb; border-color: #4b5563; }
  .chip.closed { color: #9ca3af; opacity: .75; }
  .pills { display: flex; flex-wrap: wrap; gap: 6px; background: #101114; border: 1px solid var(--border); padding: 8px; border-radius: 8px; max-height: 130px; overflow-y: auto; }
  .pill { font-size: 12px; padding: 4px 9px; border-radius: 6px; background: #1b1d24; border: 1px solid #2e313b; cursor: pointer; user-select: none; color: var(--muted); }
  .pill.on { background: #e5e7eb; color: #111317; border-color: #e5e7eb; font-weight: 600; }
  .q-box { background: #101114; border: 1px solid var(--border); border-radius: 10px; padding: 12px; margin-bottom: 10px; }
  /* Discord V2 Live Preview */
  .dc-wrap { background: #313338; border-radius: 12px; padding: 16px; border: 1px solid #232428; }
  .dc-bot { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; font-size: 14px; font-weight: 600; color: #fff; }
  .dc-app { background: #5865f2; font-size: 10px; padding: 1px 5px; border-radius: 4px; color: #fff; }
  .dc-v2 { background: #2b2d31; border: 1px solid #3f4147; border-left: 4px solid #18191c; border-radius: 8px; padding: 14px 16px; }
  .dc-title { font-size: 15px; font-weight: 700; color: #fff; margin-bottom: 2px; }
  .dc-sub { font-size: 12px; color: #b5bac1; margin-bottom: 10px; }
  .dc-body { font-size: 13.5px; color: #dbdee1; line-height: 1.45; white-space: pre-wrap; margin-bottom: 12px; }
  .dc-footer { font-size: 11.5px; color: #949ba4; margin-top: 8px; margin-bottom: 10px; }
  .dc-btn { display: inline-flex; align-items: center; gap: 6px; padding: 7px 14px; border-radius: 5px; font-size: 13px; font-weight: 600; color: #fff; background: #4e5058; border: none; }
  .dc-btn.Primary { background: #5865f2; } .dc-btn.Success { background: #248046; } .dc-btn.Danger { background: #da373c; }
  .toast { position: fixed; right: 20px; bottom: 20px; background: #1f2229; border: 1px solid #4b5060; color: #fff; padding: 11px 16px; border-radius: 10px; font-size: 13px; font-weight: 600; display: none; z-index: 90; box-shadow: 0 10px 30px rgba(0,0,0,.45); }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 10px 10px; border-bottom: 1px solid var(--border); }
  th { font-size: 11px; text-transform: uppercase; color: var(--muted); letter-spacing: .06em; }
  .vars-help { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 5px; }
  .vars-help span { font-size: 11px; background: #101114; border: 1px solid var(--border); padding: 2px 6px; border-radius: 5px; color: var(--muted); font-family: monospace; }
</style>
</head>
<body>
<header>
  <div class="brand">
    <div id="guildIconWrap"></div>
    <div>
      <h1 id="guildTitle">Zuko Ticket Customizer</h1>
      <small id="guildSub">Panels · Forms · Multi-Panels · Categories · Transcripts</small>
    </div>
  </div>
  <nav>
    <button class="tab-btn active" onclick="switchTab('overview', this)">Overview & Tickets</button>
    <button class="tab-btn" onclick="switchTab('panels', this)">Panel Customizer</button>
    <button class="tab-btn" onclick="switchTab('multipanels', this)">Multi-Panels</button>
    <button class="tab-btn" onclick="switchTab('settings', this)">Settings & Automation</button>
  </nav>
</header>

<main id="app"></main>
<div class="toast" id="toast"></div>

<script>
const AUTH = ${safeAuthJson};
let DATA = ${safeDataJson};
let TAB = 'overview';
let SELECTED_PANEL_ID = DATA.ticketConfig.panels[0]?.id || null;
let SELECTED_MULTI_ID = DATA.ticketConfig.multipanels[0]?.id || null;
let TICKET_SEARCH = '';

function qsAuth() {
  return 'guild=' + encodeURIComponent(AUTH.guild) + '&exp=' + encodeURIComponent(AUTH.exp) + '&sig=' + encodeURIComponent(AUTH.sig);
}
function toast(msg, isErr) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.style.borderColor = isErr ? '#dc2626' : '#6b7280';
  el.style.display = 'block';
  clearTimeout(window.__tt);
  window.__tt = setTimeout(() => { el.style.display = 'none'; }, 3200);
}
async function apiPost(path, body) {
  const res = await fetch(path + '?' + qsAuth(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, ...AUTH }),
  });
  const json = await res.json();
  if (!res.ok || json.error) throw new Error(json.error || 'Request failed');
  return json;
}
async function refreshData() {
  const res = await fetch('/api/guild?' + qsAuth());
  const json = await res.json();
  if (res.ok && json.guild) DATA = json;
}
function h(str) {
  return String(str ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function switchTab(t, btn) {
  TAB = t;
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  render();
}
function initHeader() {
  const iw = document.getElementById('guildIconWrap');
  if (DATA.guild.icon) iw.innerHTML = '<img src="' + h(DATA.guild.icon) + '">';
  else iw.innerHTML = '<div class="g-fallback">' + h(DATA.guild.name.slice(0,2).toUpperCase()) + '</div>';
  document.getElementById('guildTitle').textContent = DATA.guild.name + ' · Zuko Tickets';
}

function renderOverview() {
  const s = DATA.stats;
  const rows = (DATA.tickets || []).filter(t => {
    if (!TICKET_SEARCH) return true;
    const q = TICKET_SEARCH.toLowerCase();
    return String(t.num).includes(q) || (t.user_tag || '').toLowerCase().includes(q) || (t.panel_name || '').toLowerCase().includes(q) || (t.status || '').includes(q);
  });
  return '<div class="grid stats-grid">'
    + '<div class="stat"><div class="k">Total Tickets</div><div class="v">' + s.total + '</div></div>'
    + '<div class="stat"><div class="k">Open Now</div><div class="v">' + s.open + '</div></div>'
    + '<div class="stat"><div class="k">Closed</div><div class="v">' + s.closed + '</div></div>'
    + '<div class="stat"><div class="k">Panels</div><div class="v">' + DATA.ticketConfig.panels.length + '</div></div>'
    + '<div class="stat"><div class="k">Avg Rating</div><div class="v">' + (s.avgRating !== null ? s.avgRating + ' ★' : '—') + '</div></div>'
    + '<div class="stat"><div class="k">Avg Claim Time</div><div class="v">' + (s.avgClaimSec !== null ? s.avgClaimSec + 's' : '—') + '</div></div>'
    + '</div>'
    + '<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px">'
    + '<div><h2 style="margin:0">Live & Archived Tickets</h2><div class="sub" style="margin:2px 0 0">Inspect transcripts or manage open tickets directly from the web</div></div>'
    + '<input type="text" placeholder="Search #num, username, panel..." style="max-width:260px" value="' + h(TICKET_SEARCH) + '" oninput="TICKET_SEARCH=this.value;render()">'
    + '</div>'
    + '<div style="overflow-x:auto"><table><thead><tr><th>Ticket</th><th>Panel</th><th>Opener</th><th>Status</th><th>Claimed</th><th>Rating</th><th>Actions</th></tr></thead><tbody>'
    + (rows.length ? rows.map(t => '<tr>'
      + '<td><strong>#' + String(t.num).padStart(4,'0') + '</strong></td>'
      + '<td>' + h(t.panel_name) + '</td>'
      + '<td>' + h(t.user_tag) + '</td>'
      + '<td><span class="chip ' + h(t.status) + '">' + h(t.status) + '</span></td>'
      + '<td>' + (t.claimed_by ? '<code>' + h(t.claimed_by) + '</code>' : '—') + '</td>'
      + '<td>' + (t.rating ? '★'.repeat(t.rating) : '—') + '</td>'
      + '<td class="btn-row">'
      + '<a class="btn" href="' + h(t.transcript_url) + '" target="_blank">Transcript</a>'
      + (t.status === 'open'
        ? '<button class="btn" onclick="ticketAction(\\'' + h(t.id) + '\\',\\'close\\')">Close</button>'
        : '<button class="btn" onclick="ticketAction(\\'' + h(t.id) + '\\',\\'reopen\\')">Reopen</button>')
      + '<button class="btn danger" onclick="ticketAction(\\'' + h(t.id) + '\\',\\'delete\\')">Delete</button>'
      + '</td></tr>').join('') : '<tr><td colspan="7" style="color:var(--muted)">No tickets yet.</td></tr>')
    + '</tbody></table></div></div>';
}

async function ticketAction(ticketId, action) {
  try {
    await apiPost('/api/tickets/action', { ticketId, action });
    await refreshData();
    toast('Ticket ' + action + ' complete');
    render();
  } catch (e) { toast(e.message, true); }
}

function getEditingPanel() {
  const list = DATA.ticketConfig.panels;
  let p = list.find(x => x.id === SELECTED_PANEL_ID);
  if (!p && list.length) { SELECTED_PANEL_ID = list[0].id; p = list[0]; }
  return p;
}

function rolePills(selectedIds, containerId, prefix) {
  return '<div class="pills" id="' + containerId + '">'
    + DATA.roles.map(r => {
      const on = (selectedIds || []).includes(r.id);
      return '<div class="pill ' + (on ? 'on' : '') + '" data-id="' + h(r.id) + '" onclick="this.classList.toggle(\\'on\\');' + (prefix || '') + '">' + h('@' + r.name) + '</div>';
    }).join('')
    + '</div>';
}

function readPills(containerId) {
  return [...document.querySelectorAll('#' + containerId + ' .pill.on')].map(el => el.dataset.id);
}

function catOptions(selectedId, noneLabel) {
  return '<option value="">' + h(noneLabel || 'None') + '</option>'
    + DATA.categories.map(c => '<option value="' + h(c.id) + '"' + (c.id === selectedId ? ' selected' : '') + '>' + h(c.name) + '</option>').join('');
}

function chOptions(selectedId, noneLabel) {
  return '<option value="">' + h(noneLabel || 'Select a channel...') + '</option>'
    + DATA.channels.map(c => '<option value="' + h(c.id) + '"' + (c.id === selectedId ? ' selected' : '') + '>#' + h(c.name) + '</option>').join('');
}

function renderPanelsTab() {
  const panels = DATA.ticketConfig.panels;
  const p = getEditingPanel();
  const listHtml = panels.map(x => '<div class="list-item ' + (p?.id === x.id ? 'selected' : '') + '" onclick="SELECTED_PANEL_ID=\\'' + h(x.id) + '\\';render()">'
    + '<div><strong>' + h(x.name) + '</strong><div style="font-size:12px;color:var(--muted)"><code>' + h(x.id) + '</code> · ' + h(x.mode) + ' · ' + (x.form_questions?.length || 0) + ' form Qs</div></div>'
    + '<span class="chip">' + h(x.button_style) + '</span></div>').join('');

  if (!p) {
    return '<div class="card"><h2>No Panels Yet</h2><p class="sub">Create your first customizable ticket panel (up to 25 per server).</p>'
      + '<button class="btn primary" onclick="createNewPanel()">+ New Ticket Panel</button></div>';
  }

  const qHtml = (p.form_questions || []).map((q, idx) => '<div class="q-box" data-qidx="' + idx + '">'
    + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><strong>Question #' + (idx+1) + '</strong>'
    + '<button class="btn danger" style="padding:4px 9px;font-size:11px" onclick="removeFormQuestion(' + idx + ')">Remove</button></div>'
    + '<div class="row2"><div class="field"><label>Label (max 45 chars)</label><input type="text" class="qf-label" value="' + h(q.label) + '"></div>'
    + '<div class="field"><label>Placeholder</label><input type="text" class="qf-ph" value="' + h(q.placeholder) + '"></div></div>'
    + '<div class="row2"><div class="field"><label>Input Size</label><select class="qf-style"><option value="short"' + (q.style==='short'?' selected':'') + '>Short</option><option value="paragraph"' + (q.style==='paragraph'?' selected':'') + '>Paragraph</option></select></div>'
    + '<div class="field"><label>Required?</label><select class="qf-req"><option value="true"' + (q.required!==false?' selected':'') + '>Required</option><option value="false"' + (q.required===false?' selected':'') + '>Optional</option></select></div></div>'
    + '</div>').join('');

  return '<div class="split"><div>'
    + '<div class="card" style="margin-bottom:16px"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">'
    + '<h2 style="margin:0">Panels (' + panels.length + '/25)</h2><button class="btn primary" onclick="createNewPanel()">+ New Panel</button></div>'
    + listHtml + '</div>'
    + '<div class="card">'
    + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px"><h2 style="margin:0">Edit: ' + h(p.name) + '</h2>'
    + '<div class="btn-row"><button class="btn" onclick="cloneCurrentPanel()">Clone</button><button class="btn danger" onclick="deleteCurrentPanel()">Delete</button></div></div>'
    + '<div class="row2"><div class="field"><label>Panel Name</label><input id="pf_name" type="text" value="' + h(p.name) + '" oninput="updatePanelPreview()"></div>'
    + '<div class="field"><label>Panel ID (slug)</label><input id="pf_id" type="text" value="' + h(p.id) + '" readonly style="opacity:.7"></div></div>'
    + '<div class="field"><label>Short Description (used in dropdowns)</label><input id="pf_desc" type="text" value="' + h(p.description) + '"></div>'
    + '<div class="row3"><div class="field"><label>Ticket Mode</label><select id="pf_mode"><option value="channel"' + (p.mode==='channel'?' selected':'') + '>Private Channel</option><option value="thread"' + (p.mode==='thread'?' selected':'') + '>Private Thread</option></select></div>'
    + '<div class="field"><label>Channel Naming Format</label><input id="pf_naming" type="text" value="' + h(p.naming_format) + '"><div class="vars-help"><span>{padded_count}</span><span>{count}</span><span>{username}</span><span>{panel}</span></div></div>'
    + '<div class="field"><label>Max Open / User</label><input id="pf_maxopen" type="number" min="1" max="10" value="' + h(p.max_open_per_user) + '"></div></div>'
    + '<div class="row3"><div class="field"><label>Open Category</label><select id="pf_cat">' + catOptions(p.category_id, 'None (Top Level)') + '</select></div>'
    + '<div class="field"><label>Overflow Category (50-ch limit)</label><select id="pf_ocat">' + catOptions(p.overflow_category_id, 'None') + '</select></div>'
    + '<div class="field"><label>Closed Category (Archive)</label><select id="pf_ccat">' + catOptions(p.closed_category_id, 'Use Global Default') + '</select></div></div>'
    + '<div class="field"><label>Thread Parent Channel (only for Private Thread mode)</label><select id="pf_threadch">' + chOptions(p.thread_parent_channel_id, 'Same channel as panel') + '</select></div>'
    + '<h3>Panel Card & Button Styling</h3>'
    + '<div class="row3"><div class="field"><label>Button Label</label><input id="pf_blabel" type="text" value="' + h(p.button_label) + '" oninput="updatePanelPreview()"></div>'
    + '<div class="field"><label>Button Style</label><select id="pf_bstyle" onchange="updatePanelPreview()"><option value="Secondary"' + (p.button_style==='Secondary'?' selected':'') + '>Secondary (Dark Grey)</option><option value="Primary"' + (p.button_style==='Primary'?' selected':'') + '>Primary (Blurple)</option><option value="Success"' + (p.button_style==='Success'?' selected':'') + '>Success (Green)</option><option value="Danger"' + (p.button_style==='Danger'?' selected':'') + '>Danger (Red)</option></select></div>'
    + '<div class="field"><label>Emoji (Unicode, <:id>, or slot name)</label><input id="pf_emoji" type="text" value="' + h(p.emoji) + '" oninput="updatePanelPreview()"></div></div>'
    + '<div class="row2"><div class="field"><label>Card Title</label><input id="pf_ptitle" type="text" value="' + h(p.panel_title) + '" oninput="updatePanelPreview()"></div>'
    + '<div class="field"><label>Card Accent Hex (blank = ' + h(DATA.guild.defaultColor) + ')</label><input id="pf_pcolor" type="text" placeholder="#18191C" value="' + h(p.panel_color) + '" oninput="updatePanelPreview()"></div></div>'
    + '<div class="field"><label>Card Subtitle</label><input id="pf_psub" type="text" value="' + h(p.panel_subtitle) + '" oninput="updatePanelPreview()"></div>'
    + '<div class="field"><label>Card Body</label><textarea id="pf_pbody" oninput="updatePanelPreview()">' + h(p.panel_body) + '</textarea></div>'
    + '<div class="row2"><div class="field"><label>Card Footer</label><input id="pf_pfoot" type="text" value="' + h(p.panel_footer) + '" oninput="updatePanelPreview()"></div>'
    + '<div class="field"><label>Panel Banner Image URL (optional)</label><input id="pf_pimg" type="url" value="' + h(p.panel_image_url) + '"></div></div>'
    + '<h3>Ticket Welcome Card (Inside Opened Ticket)</h3>'
    + '<div class="field"><label>Welcome Title</label><input id="pf_wtitle" type="text" value="' + h(p.welcome_title) + '"></div>'
    + '<div class="field"><label>Welcome Message</label><textarea id="pf_wbody">' + h(p.welcome_body) + '</textarea><div class="vars-help"><span>{user}</span><span>{username}</span><span>{tag}</span><span>{server}</span><span>{panel}</span><span>{padded_count}</span></div></div>'
    + '<div class="field"><label>Welcome Image URL (optional)</label><input id="pf_wimg" type="url" value="' + h(p.welcome_image_url) + '"></div>'
    + '<h3>Roles & Permissions</h3>'
    + '<div class="field"><label>Panel Support Team Roles</label>' + rolePills(p.support_role_ids, 'pills_support') + '</div>'
    + '<div class="field"><label>Roles to Ping When Ticket Opens</label>' + rolePills(p.ping_role_ids, 'pills_ping') + '</div>'
    + '<div class="field"><label>Blacklisted Roles (cannot open this panel)</label>' + rolePills(p.blacklisted_role_ids, 'pills_bl') + '</div>'
    + '<div class="toggle-row"><span>Ping Ticket Creator Inside New Ticket</span><input id="pf_pingcreator" type="checkbox"' + (p.ping_creator!==false?' checked':'') + '></div>'
    + '<div style="display:flex;justify-content:space-between;align-items:center;margin:16px 0 8px"><h3 style="margin:0">Form Questions Modal (' + (p.form_questions?.length || 0) + '/5)</h3>'
    + ((p.form_questions?.length || 0) < 5 ? '<button class="btn" onclick="addFormQuestion()">+ Add Question</button>' : '') + '</div>'
    + (qHtml || '<p class="sub" style="margin-bottom:10px">No modal questions — ticket opens on 1 click.</p>')
    + '<div class="btn-row" style="margin-top:16px"><button class="btn primary" onclick="saveCurrentPanel()">Save Panel Changes</button></div>'
    + '</div></div>'
    + '<div style="position:sticky;top:84px"><div class="card" style="margin-bottom:16px">'
    + '<h3>Live Discord Panel Preview</h3>'
    + '<div class="dc-wrap"><div class="dc-bot"><span>Zuko</span><span class="dc-app">APP</span></div>'
    + '<div class="dc-v2" id="dcPreviewBox"><div class="dc-title" id="pvTitle"></div><div class="dc-sub" id="pvSub"></div><div class="dc-body" id="pvBody"></div><div class="dc-footer" id="pvFoot"></div><button class="dc-btn" id="pvBtn"></button></div></div></div>'
    + '<div class="card"><h3>Deploy Live to Discord</h3>'
    + '<div class="field"><label>Target Channel</label><select id="deploy_ch">' + chOptions(p.posted_channel_id) + '</select></div>'
    + '<button class="btn primary" style="width:100%;justify-content:center" onclick="deployCurrentPanel()">Post / Update Live Panel in Discord</button>'
    + (p.posted_message_id ? '<div style="font-size:12px;color:var(--muted);margin-top:8px">Last posted message ID: <code>' + h(p.posted_message_id) + '</code></div>' : '')
    + '</div></div></div>';
}

function updatePanelPreview() {
  const box = document.getElementById('dcPreviewBox');
  if (!box) return;
  const col = (document.getElementById('pf_pcolor')?.value || '').trim() || DATA.guild.defaultColor;
  box.style.borderLeftColor = /^#?[0-9a-f]{6}$/i.test(col) ? (col.startsWith('#') ? col : '#' + col) : '#18191c';
  const em = (document.getElementById('pf_emoji')?.value || '').trim();
  const title = (document.getElementById('pf_ptitle')?.value || document.getElementById('pf_name')?.value || 'support');
  document.getElementById('pvTitle').textContent = (em && !em.startsWith('<') ? em + '  ' : '') + title;
  const sub = document.getElementById('pf_psub')?.value || '';
  document.getElementById('pvSub').style.display = sub ? 'block' : 'none';
  document.getElementById('pvSub').textContent = sub;
  document.getElementById('pvBody').textContent = document.getElementById('pf_pbody')?.value || '';
  const foot = document.getElementById('pf_pfoot')?.value || '';
  document.getElementById('pvFoot').style.display = foot ? 'block' : 'none';
  document.getElementById('pvFoot').textContent = foot;
  const b = document.getElementById('pvBtn');
  b.textContent = document.getElementById('pf_blabel')?.value || 'Open Ticket';
  b.className = 'dc-btn ' + (document.getElementById('pf_bstyle')?.value || 'Secondary');
}

function collectPanelForm() {
  const p = getEditingPanel();
  const qs = [...document.querySelectorAll('.q-box')].map((box, i) => ({
    id: 'q_' + (i+1),
    label: box.querySelector('.qf-label').value,
    placeholder: box.querySelector('.qf-ph').value,
    style: box.querySelector('.qf-style').value,
    required: box.querySelector('.qf-req').value === 'true',
  }));
  return {
    ...p,
    name: document.getElementById('pf_name').value,
    description: document.getElementById('pf_desc').value,
    mode: document.getElementById('pf_mode').value,
    naming_format: document.getElementById('pf_naming').value,
    max_open_per_user: Number(document.getElementById('pf_maxopen').value) || 1,
    category_id: document.getElementById('pf_cat').value || null,
    overflow_category_id: document.getElementById('pf_ocat').value || null,
    closed_category_id: document.getElementById('pf_ccat').value || null,
    thread_parent_channel_id: document.getElementById('pf_threadch').value || null,
    button_label: document.getElementById('pf_blabel').value,
    button_style: document.getElementById('pf_bstyle').value,
    emoji: document.getElementById('pf_emoji').value,
    panel_title: document.getElementById('pf_ptitle').value,
    panel_color: document.getElementById('pf_pcolor').value,
    panel_subtitle: document.getElementById('pf_psub').value,
    panel_body: document.getElementById('pf_pbody').value,
    panel_footer: document.getElementById('pf_pfoot').value,
    panel_image_url: document.getElementById('pf_pimg').value,
    welcome_title: document.getElementById('pf_wtitle').value,
    welcome_body: document.getElementById('pf_wbody').value,
    welcome_image_url: document.getElementById('pf_wimg').value,
    support_role_ids: readPills('pills_support'),
    ping_role_ids: readPills('pills_ping'),
    blacklisted_role_ids: readPills('pills_bl'),
    ping_creator: document.getElementById('pf_pingcreator').checked,
    form_questions: qs,
  };
}

function addFormQuestion() {
  const p = getEditingPanel();
  if (!p) return;
  p.form_questions ||= [];
  if (p.form_questions.length >= 5) return;
  p.form_questions.push({ id: 'q_' + (p.form_questions.length+1), label: 'How can we help?', placeholder: 'Describe your issue...', style: 'paragraph', required: true });
  render();
}
function removeFormQuestion(idx) {
  const p = getEditingPanel();
  if (!p) return;
  p.form_questions.splice(idx, 1);
  render();
}
async function createNewPanel() {
  const name = prompt('Enter name for the new ticket panel (e.g. Partnerships, Billing, Bug Report):');
  if (!name) return;
  try {
    const res = await apiPost('/api/panels/save', { panel: { name }, isNew: true });
    await refreshData();
    SELECTED_PANEL_ID = res.panel.id;
    toast('Panel created!');
    render();
  } catch (e) { toast(e.message, true); }
}
async function cloneCurrentPanel() {
  const p = collectPanelForm();
  try {
    const res = await apiPost('/api/panels/save', { panel: { ...p, id: '', name: p.name + ' Copy', posted_channel_id: null, posted_message_id: null }, isNew: true });
    await refreshData();
    SELECTED_PANEL_ID = res.panel.id;
    toast('Panel cloned!');
    render();
  } catch (e) { toast(e.message, true); }
}
async function saveCurrentPanel() {
  try {
    const res = await apiPost('/api/panels/save', { panel: collectPanelForm() });
    await refreshData();
    SELECTED_PANEL_ID = res.panel.id;
    toast('Saved panel "' + res.panel.name + '"');
    render();
  } catch (e) { toast(e.message, true); }
}
async function deleteCurrentPanel() {
  const p = getEditingPanel();
  if (!p || !confirm('Delete panel "' + p.name + '"?')) return;
  try {
    await apiPost('/api/panels/delete', { panelId: p.id });
    await refreshData();
    SELECTED_PANEL_ID = DATA.ticketConfig.panels[0]?.id || null;
    toast('Panel deleted');
    render();
  } catch (e) { toast(e.message, true); }
}
async function deployCurrentPanel() {
  const chId = document.getElementById('deploy_ch')?.value;
  if (!chId) return toast('Select a target Discord channel first', true);
  try {
    const saved = await apiPost('/api/panels/save', { panel: collectPanelForm() });
    await apiPost('/api/panels/deploy', { panelId: saved.panel.id, channelId: chId });
    await refreshData();
    toast('Panel posted to Discord!');
    render();
  } catch (e) { toast(e.message, true); }
}

function renderMultiPanelsTab() {
  const multis = DATA.ticketConfig.multipanels;
  let m = multis.find(x => x.id === SELECTED_MULTI_ID);
  if (!m && multis.length) { SELECTED_MULTI_ID = multis[0].id; m = multis[0]; }

  const listHtml = multis.map(x => '<div class="list-item ' + (m?.id===x.id?'selected':'') + '" onclick="SELECTED_MULTI_ID=\\'' + h(x.id) + '\\';render()">'
    + '<div><strong>' + h(x.name) + '</strong><div style="font-size:12px;color:var(--muted)"><code>' + h(x.id) + '</code> · ' + h(x.layout) + ' · ' + (x.panel_ids?.length||0) + ' panels</div></div></div>').join('');

  if (!m) {
    return '<div class="card"><h2>Multi-Panels</h2><p class="sub">Combine multiple ticket panels into one clean message using Buttons or a Dropdown Menu.</p>'
      + '<button class="btn primary" onclick="createMultiPanel()">+ New Multi-Panel</button></div>';
  }

  const panelPills = '<div class="pills" id="mp_panels">' + DATA.ticketConfig.panels.map(p => {
    const on = (m.panel_ids || []).includes(p.id);
    return '<div class="pill ' + (on?'on':'') + '" data-id="' + h(p.id) + '" onclick="this.classList.toggle(\\'on\\')">' + h(p.name) + '</div>';
  }).join('') + '</div>';

  return '<div class="split"><div><div class="card" style="margin-bottom:16px">'
    + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px"><h2 style="margin:0">Multi-Panels</h2><button class="btn primary" onclick="createMultiPanel()">+ New Multi-Panel</button></div>'
    + listHtml + '</div><div class="card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px"><h2 style="margin:0">Edit: ' + h(m.name) + '</h2>'
    + '<button class="btn danger" onclick="deleteMultiPanel(\\'' + h(m.id) + '\\')">Delete</button></div>'
    + '<div class="row2"><div class="field"><label>Name</label><input id="mp_name" type="text" value="' + h(m.name) + '"></div>'
    + '<div class="field"><label>Interaction Style</label><select id="mp_layout"><option value="buttons"' + (m.layout==='buttons'?' selected':'') + '>Buttons Grid (up to 25)</option><option value="select"' + (m.layout==='select'?' selected':'') + '>Dropdown Menu</option></select></div></div>'
    + '<div class="field"><label>Select Child Panels Included</label>' + panelPills + '</div>'
    + '<div class="row2"><div class="field"><label>Card Title</label><input id="mp_title" type="text" value="' + h(m.title) + '"></div>'
    + '<div class="field"><label>Accent Color Hex (blank = guild color)</label><input id="mp_color" type="text" value="' + h(m.panel_color) + '"></div></div>'
    + '<div class="field"><label>Subtitle</label><input id="mp_sub" type="text" value="' + h(m.subtitle) + '"></div>'
    + '<div class="field"><label>Body</label><textarea id="mp_body">' + h(m.body) + '</textarea></div>'
    + '<div class="row2"><div class="field"><label>Dropdown Placeholder</label><input id="mp_ph" type="text" value="' + h(m.placeholder) + '"></div>'
    + '<div class="field"><label>Footer</label><input id="mp_foot" type="text" value="' + h(m.footer) + '"></div></div>'
    + '<div class="field"><label>Banner Image URL (optional)</label><input id="mp_img" type="url" value="' + h(m.image_url) + '"></div>'
    + '<button class="btn primary" onclick="saveMultiPanel()">Save Multi-Panel</button></div></div>'
    + '<div class="card"><h3>Deploy Multi-Panel to Discord</h3>'
    + '<div class="field"><label>Target Channel</label><select id="mp_deploy_ch">' + chOptions(m.posted_channel_id) + '</select></div>'
    + '<button class="btn primary" style="width:100%;justify-content:center" onclick="deployCurrentMultiPanel()">Post / Update Multi-Panel in Discord</button></div></div>';
}

async function createMultiPanel() {
  const name = prompt('Enter Multi-Panel name (e.g. Support Hub):');
  if (!name) return;
  try {
    const res = await apiPost('/api/multipanels/save', { multipanel: { name, panel_ids: DATA.ticketConfig.panels.slice(0,5).map(p=>p.id) }, isNew: true });
    await refreshData();
    SELECTED_MULTI_ID = res.multipanel.id;
    toast('Multi-Panel created');
    render();
  } catch (e) { toast(e.message, true); }
}
function collectMultiForm() {
  return {
    id: SELECTED_MULTI_ID,
    name: document.getElementById('mp_name').value,
    layout: document.getElementById('mp_layout').value,
    panel_ids: readPills('mp_panels'),
    title: document.getElementById('mp_title').value,
    panel_color: document.getElementById('mp_color').value,
    subtitle: document.getElementById('mp_sub').value,
    body: document.getElementById('mp_body').value,
    placeholder: document.getElementById('mp_ph').value,
    footer: document.getElementById('mp_foot').value,
    image_url: document.getElementById('mp_img').value,
  };
}
async function saveMultiPanel() {
  try {
    const res = await apiPost('/api/multipanels/save', { multipanel: collectMultiForm() });
    await refreshData();
    SELECTED_MULTI_ID = res.multipanel.id;
    toast('Multi-Panel saved');
    render();
  } catch (e) { toast(e.message, true); }
}
async function deleteMultiPanel(id) {
  if (!confirm('Delete this multi-panel?')) return;
  try {
    await apiPost('/api/multipanels/delete', { multiId: id });
    await refreshData();
    SELECTED_MULTI_ID = DATA.ticketConfig.multipanels[0]?.id || null;
    toast('Deleted multi-panel');
    render();
  } catch (e) { toast(e.message, true); }
}
async function deployCurrentMultiPanel() {
  const chId = document.getElementById('mp_deploy_ch')?.value;
  if (!chId) return toast('Pick a Discord channel', true);
  try {
    const saved = await apiPost('/api/multipanels/save', { multipanel: collectMultiForm() });
    await apiPost('/api/multipanels/deploy', { multiId: saved.multipanel.id, channelId: chId });
    await refreshData();
    toast('Multi-Panel posted to Discord!');
    render();
  } catch (e) { toast(e.message, true); }
}

function renderSettingsTab() {
  const t = DATA.ticketConfig;
  return '<div class="split"><div class="card"><h2>Global Ticket Configuration</h2><div class="sub">Applies across all panels unless overridden per-panel</div>'
    + '<div class="toggle-row"><div><span>Ticket System Enabled</span><small>Master switch for opening new tickets</small></div><input id="st_enabled" type="checkbox"' + (t.enabled?' checked':'') + '></div>'
    + '<div class="toggle-row"><div><span>Require Close Reason Modal</span><small>Prompt for a reason whenever Close button is clicked</small></div><input id="st_reqreason" type="checkbox"' + (t.require_close_reason?' checked':'') + '></div>'
    + '<div class="toggle-row"><div><span>Two-Step Close Confirmation</span><small>Ask for confirmation before closing a ticket</small></div><input id="st_confirm" type="checkbox"' + (t.confirm_close?' checked':'') + '></div>'
    + '<div class="toggle-row"><div><span>DM Ticket Opener on Close</span><small>Send summary card to user when their ticket closes</small></div><input id="st_dmonclose" type="checkbox"' + (t.dm_on_close?' checked':'') + '></div>'
    + '<div class="toggle-row"><div><span>Include Web Transcript Button in DM</span><small>Attach a clickable link to the web transcript in close DMs</small></div><input id="st_dmbtn" type="checkbox"' + (t.dm_transcript_button?' checked':'') + '></div>'
    + '<div class="toggle-row"><div><span>Enable 1–5★ Support Feedback Ratings</span><small>Let users rate staff support when a ticket is closed</small></div><input id="st_feedback" type="checkbox"' + (t.enable_feedback?' checked':'') + '></div>'
    + '<div class="toggle-row"><div><span>Auto-Close Ticket When Member Leaves Server</span><small>Closes open tickets automatically if creator leaves</small></div><input id="st_onleave" type="checkbox"' + (t.close_on_leave?' checked':'') + '></div>'
    + '<div class="row2" style="margin-top:12px">'
    + '<div class="field"><label>Transcript Log Channel</label><select id="st_trch">' + chOptions(t.transcript_channel_id, 'None') + '</select></div>'
    + '<div class="field"><label>Default Closed Archive Category</label><select id="st_ccat">' + catOptions(t.default_closed_category_id, 'Keep in same category') + '</select></div></div>'
    + '<div class="row3">'
    + '<div class="field"><label>Close Behavior</label><select id="st_closemode"><option value="archive"' + (t.close_mode==='archive'?' selected':'') + '>Archive (Reopen / Transcript / Delete)</option><option value="delete"' + (t.close_mode==='delete'?' selected':'') + '>Auto-Delete After 5s</option></select></div>'
    + '<div class="field"><label>Global Max Open / User</label><input id="st_maxopen" type="number" min="1" max="20" value="' + h(t.global_max_open) + '"></div>'
    + '<div class="field"><label>Inactivity Auto-Close (Hours, 0 = Off)</label><input id="st_autoclose" type="number" min="0" max="720" value="' + h(t.auto_close_hours) + '"></div></div>'
    + '<button class="btn primary" style="margin-top:8px" onclick="saveSettings()">Save Global Settings</button>'
    + '</div><div class="card"><h3>Global Roles</h3>'
    + '<div class="field"><label>Global Support Team Roles (can view/claim all tickets)</label>' + rolePills(t.global_support_role_ids, 'st_pills_sup') + '</div>'
    + '<div class="field"><label>Global Blacklisted Roles (blocked from all tickets)</label>' + rolePills(t.global_blacklisted_role_ids, 'st_pills_bl') + '</div>'
    + '</div></div>';
}

async function saveSettings() {
  try {
    await apiPost('/api/settings', {
      settings: {
        enabled: document.getElementById('st_enabled').checked,
        require_close_reason: document.getElementById('st_reqreason').checked,
        confirm_close: document.getElementById('st_confirm').checked,
        dm_on_close: document.getElementById('st_dmonclose').checked,
        dm_transcript_button: document.getElementById('st_dmbtn').checked,
        enable_feedback: document.getElementById('st_feedback').checked,
        close_on_leave: document.getElementById('st_onleave').checked,
        transcript_channel_id: document.getElementById('st_trch').value || null,
        default_closed_category_id: document.getElementById('st_ccat').value || null,
        close_mode: document.getElementById('st_closemode').value,
        global_max_open: Number(document.getElementById('st_maxopen').value) || 3,
        auto_close_hours: Number(document.getElementById('st_autoclose').value) || 0,
        global_support_role_ids: readPills('st_pills_sup'),
        global_blacklisted_role_ids: readPills('st_pills_bl'),
      }
    });
    await refreshData();
    toast('Global ticket settings saved');
    render();
  } catch (e) { toast(e.message, true); }
}

function render() {
  const root = document.getElementById('app');
  if (TAB === 'overview') root.innerHTML = renderOverview();
  else if (TAB === 'panels') { root.innerHTML = renderPanelsTab(); updatePanelPreview(); }
  else if (TAB === 'multipanels') root.innerHTML = renderMultiPanelsTab();
  else root.innerHTML = renderSettingsTab();
}

initHeader();
render();
</script>
</body>
</html>`;
}

function createTicketWebHandler(client) {
  return async (req, res) => {
    try {
      const parsed = new URL(req.url || '/', 'http://localhost');
      const pathname = parsed.pathname || '/';
      const query = Object.fromEntries(parsed.searchParams.entries());

      if (req.method === 'GET' && pathname === '/') {
        return sendHtml(res, 200, renderLandingHtml());
      }

      if (req.method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, { ok: true, guilds: client.guilds.cache.size });
      }

      // Signed Transcript Viewer: /transcript/<guildId>/<ticketId>?sig=...
      const trMatch = pathname.match(/^\/transcript\/([^/]+)\/([^/]+)$/);
      if (req.method === 'GET' && trMatch) {
        const guildId = decodeURIComponent(trMatch[1]);
        const ticketId = decodeURIComponent(trMatch[2]);
        const sigOk = verifyTranscriptSig(guildId, ticketId, query.sig)
          || verifyDashboardToken(guildId, query.exp, query.sig);
        if (!sigOk) {
          return sendHtml(res, 403, '<h1>403 Forbidden</h1><p>Invalid or expired transcript link.</p>');
        }
        let tr = DB.loadTranscriptFile(guildId, ticketId);
        if (!tr) {
          const guild = client.guilds.cache.get(guildId);
          const ticket = DB.getTicket(guildId, ticketId);
          if (guild && ticket) {
            tr = await captureTicketTranscript(guild, ticket);
          }
        }
        if (!tr) {
          return sendHtml(res, 404, '<h1>Transcript Not Found</h1><p>No archived transcript found for this ticket.</p>');
        }
        const authQs = '&sig=' + encodeURIComponent(query.sig || '') + (query.exp ? '&exp=' + encodeURIComponent(query.exp) : '');
        return sendHtml(res, 200, renderTranscriptWebHtml(tr, guildId, authQs));
      }

      if (req.method === 'GET' && pathname === '/api/transcript-html') {
        const guildId = String(query.guild || '');
        const ticketId = String(query.id || '');
        const sigOk = verifyTranscriptSig(guildId, ticketId, query.sig)
          || verifyDashboardToken(guildId, query.exp, query.sig);
        if (!sigOk) return sendJson(res, 403, { error: 'Forbidden' });
        const tr = DB.loadTranscriptFile(guildId, ticketId);
        if (!tr) return sendJson(res, 404, { error: 'Transcript not found' });
        const html = renderStandaloneTranscriptHtml(tr);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Disposition': `attachment; filename="ticket-${String(tr.ticket_num).padStart(4, '0')}.html"`,
        });
        return res.end(html);
      }

      // Dedicated Dashboard Page
      if (req.method === 'GET' && pathname === '/dashboard') {
        const guildId = authorizeRequest(query);
        if (!guildId) {
          return sendHtml(res, 403, '<h1>403 Invalid or Expired Link</h1><p>Run <code>/ticket dashboard</code> in Discord to generate a fresh link.</p>');
        }
        const data = buildGuildPayload(client, guildId);
        if (!data) {
          return sendHtml(res, 404, '<h1>Server Not Found</h1><p>Zuko is not currently in that Discord server.</p>');
        }
        return sendHtml(res, 200, renderDashboardHtml(data, {
          guild: guildId,
          exp: String(query.exp),
          sig: String(query.sig),
        }));
      }

      // Authenticated API routes
      if (req.method === 'GET' && pathname === '/api/guild') {
        const guildId = authorizeRequest(query);
        if (!guildId) return sendJson(res, 403, { error: 'Unauthorized or expired session' });
        const data = buildGuildPayload(client, guildId);
        return data ? sendJson(res, 200, data) : sendJson(res, 404, { error: 'Guild not found' });
      }

      if (req.method === 'POST' && pathname.startsWith('/api/')) {
        const body = await readJsonBody(req);
        const guildId = authorizeRequest(query, body);
        if (!guildId) return sendJson(res, 403, { error: 'Unauthorized or expired session' });
        const guild = client.guilds.cache.get(guildId);
        if (!guild) return sendJson(res, 404, { error: 'Guild not found' });
        const tCfg = getTicketConfig(guildId);

        if (pathname === '/api/settings') {
          const next = { ...(body.settings || {}) };
          delete next.panels;
          delete next.multipanels;
          const saved = saveTicketConfig(guildId, next);
          return sendJson(res, 200, { ok: true, ticketConfig: saved });
        }

        if (pathname === '/api/panels/save') {
          const rawPanel = body.panel || {};
          const panels = [...tCfg.panels];
          const norm = normalizePanel(rawPanel);
          if (body.isNew) {
            let uniqueId = norm.id;
            let n = 2;
            while (panels.some(p => p.id === uniqueId)) {
              uniqueId = `${norm.id.slice(0, 26)}-${n++}`;
            }
            norm.id = uniqueId;
            if (panels.length >= 25) return sendJson(res, 400, { error: 'Maximum of 25 panels reached' });
            panels.push(norm);
          } else {
            const idx = panels.findIndex(p => p.id === rawPanel.id || p.id === norm.id);
            if (idx >= 0) panels[idx] = { ...panels[idx], ...norm, id: panels[idx].id };
            else panels.push(norm);
          }
          saveTicketConfig(guildId, { panels });
          return sendJson(res, 200, { ok: true, panel: norm });
        }

        if (pathname === '/api/panels/delete') {
          const nextPanels = tCfg.panels.filter(p => p.id !== body.panelId);
          saveTicketConfig(guildId, { panels: nextPanels });
          return sendJson(res, 200, { ok: true });
        }

        if (pathname === '/api/panels/deploy') {
          const resDeploy = await deployTicketPanel(guild, body.panelId, body.channelId);
          if (!resDeploy.ok) return sendJson(res, 400, { error: resDeploy.error });
          return sendJson(res, 200, resDeploy);
        }

        if (pathname === '/api/multipanels/save') {
          const rawMulti = body.multipanel || {};
          const multis = [...tCfg.multipanels];
          const norm = normalizeMultiPanel(rawMulti);
          if (body.isNew) {
            let uid = norm.id;
            let n = 2;
            while (multis.some(m => m.id === uid)) uid = `${norm.id.slice(0, 26)}-${n++}`;
            norm.id = uid;
            multis.push(norm);
          } else {
            const idx = multis.findIndex(m => m.id === rawMulti.id || m.id === norm.id);
            if (idx >= 0) multis[idx] = { ...multis[idx], ...norm, id: multis[idx].id };
            else multis.push(norm);
          }
          saveTicketConfig(guildId, { multipanels: multis });
          return sendJson(res, 200, { ok: true, multipanel: norm });
        }

        if (pathname === '/api/multipanels/delete') {
          const nextM = tCfg.multipanels.filter(m => m.id !== body.multiId);
          saveTicketConfig(guildId, { multipanels: nextM });
          return sendJson(res, 200, { ok: true });
        }

        if (pathname === '/api/multipanels/deploy') {
          const resDeploy = await deployMultiPanel(guild, body.multiId, body.channelId);
          if (!resDeploy.ok) return sendJson(res, 400, { error: resDeploy.error });
          return sendJson(res, 200, resDeploy);
        }

        if (pathname === '/api/tickets/action') {
          const ticket = DB.getTicket(guildId, body.ticketId);
          if (!ticket) return sendJson(res, 404, { error: 'Ticket not found' });
          if (body.action === 'close') {
            await finalizeCloseTicket(guild, ticket, client.user, 'Closed from Zuko Web Dashboard');
          } else if (body.action === 'reopen') {
            await reopenTicket(guild, ticket, client.user);
          } else if (body.action === 'delete') {
            await deleteTicket(guild, ticket, client.user);
          } else {
            return sendJson(res, 400, { error: 'Unknown action' });
          }
          return sendJson(res, 200, { ok: true });
        }
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      logError('WEB', `Request error: ${err.message}`);
      return sendJson(res, 500, { error: err.message || 'Internal error' });
    }
  };
}

function startTicketWebServer(client, portOverride = null) {
  if (serverInstance) return Promise.resolve(serverInstance);
  const port = portOverride !== null ? portOverride : getTicketWebPort();
  const host = process.env.TICKET_WEB_HOST || '0.0.0.0';
  const server = http.createServer(createTicketWebHandler(client));

  return new Promise((resolve) => {
    server.once('error', (err) => {
      logWarn('WEB', `Ticket web server failed on ${host}:${port} (${err.code || err.message}) — bot stays online without web server.`);
      resolve(null);
    });
    server.listen(port, host, () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      setActiveBoundPort(boundPort);
      serverInstance = server;
      logInfo('WEB', `Zuko Ticket Web Customizer listening on ${resolvePublicBaseUrl()} (port=${boundPort})`);
      resolve(server);
    });
  });
}

function stopTicketWebServer() {
  if (!serverInstance) return Promise.resolve();
  return new Promise((resolve) => {
    const s = serverInstance;
    serverInstance = null;
    s.close(() => resolve());
  });
}

module.exports = {
  createTicketWebHandler,
  startTicketWebServer,
  stopTicketWebServer,
};
