'use strict';

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderFullDashboardHtml(initialData, authParams, initialSection = 'overview') {
  const safeDataJson = JSON.stringify(initialData).replace(/</g, '\\u003c');
  const safeAuthJson = JSON.stringify(authParams).replace(/</g, '\\u003c');
  const safeSectionJson = JSON.stringify(initialSection || 'overview').replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(initialData.guild.name)} — Zuko Web Dashboard</title>
<style>
  :root {
    --bg: #0b0c0f;
    --sidebar: #111216;
    --card: #16181d;
    --card2: #1c1f26;
    --input: #0e1014;
    --border: #262933;
    --text: #eceef2;
    --muted: #9096a3;
    --primary: #f3f4f6;
    --accent: ${escHtml(initialData.appearance?.embed_color || '#18191C')};
    --danger: #ef4444;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font-family: Inter, system-ui, -apple-system, sans-serif; min-height: 100vh; display: flex; }
  .sidebar { width: 256px; background: var(--sidebar); border-right: 1px solid var(--border); padding: 18px 14px; display: flex; flex-direction: column; gap: 6px; position: sticky; top: 0; height: 100vh; overflow-y: auto; flex-shrink: 0; }
  .s-brand { display: flex; align-items: center; gap: 11px; padding: 6px 8px 14px; border-bottom: 1px solid var(--border); margin-bottom: 8px; }
  .s-brand img, .g-fallback { width: 38px; height: 38px; border-radius: 10px; object-fit: cover; border: 1px solid var(--border); background: var(--card2); display: flex; align-items: center; justify-content: center; font-weight: 700; flex-shrink: 0; }
  .s-brand h1 { margin: 0; font-size: 14.5px; font-weight: 700; line-height: 1.25; word-break: break-word; }
  .s-brand small { color: var(--muted); font-size: 11.5px; }
  .nav-lbl { font-size: 10.5px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: #676d79; padding: 10px 10px 4px; }
  .nav-btn { width: 100%; text-align: left; background: transparent; color: var(--muted); border: 1px solid transparent; padding: 9px 12px; border-radius: 9px; cursor: pointer; font-size: 13.5px; font-weight: 600; display: flex; align-items: center; justify-content: space-between; transition: .12s; }
  .nav-btn:hover { color: var(--text); background: var(--card); }
  .nav-btn.active { background: var(--card2); color: #fff; border-color: var(--border); }
  .content { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .topbar { background: var(--sidebar); border-bottom: 1px solid var(--border); padding: 14px 26px; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; position: sticky; top: 0; z-index: 20; }
  .topbar h2 { margin: 0; font-size: 17px; }
  .topbar small { color: var(--muted); font-size: 12.5px; display: block; margin-top: 2px; }
  main { padding: 22px 26px 60px; max-width: 1240px; width: 100%; margin: 0 auto; }
  @media (max-width: 860px) {
    body { flex-direction: column; }
    .sidebar { width: 100%; height: auto; position: static; flex-direction: row; flex-wrap: wrap; gap: 6px; padding: 12px; }
    .s-brand { width: 100%; }
    .nav-lbl { display: none; }
    .nav-btn { width: auto; flex: 1 1 auto; justify-content: center; font-size: 12.5px; padding: 7px 10px; }
    main { padding: 16px 14px 48px; }
  }
  .grid { display: grid; gap: 16px; }
  .stats-grid { grid-template-columns: repeat(auto-fit, minmax(165px, 1fr)); margin-bottom: 18px; }
  .stat { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 15px 17px; }
  .stat .k { font-size: 11px; text-transform: uppercase; letter-spacing: .07em; color: var(--muted); font-weight: 700; }
  .stat .v { font-size: 24px; font-weight: 700; margin-top: 6px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 18px 20px; margin-bottom: 16px; }
  .split { display: grid; grid-template-columns: 1.25fr .9fr; gap: 18px; align-items: start; }
  @media (max-width: 980px) { .split { grid-template-columns: 1fr; } }
  h3 { margin: 16px 0 10px; font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: .07em; }
  h3:first-child { margin-top: 0; }
  .sub { color: var(--muted); font-size: 13px; margin: 4px 0 14px; }
  .field { margin-bottom: 13px; }
  .field label { display: block; font-size: 12px; font-weight: 600; color: #c7cbd4; margin-bottom: 5px; }
  .row2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .row3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 12px; }
  @media (max-width: 680px) { .row2, .row3 { grid-template-columns: 1fr; } }
  input[type="text"], input[type="number"], input[type="url"], select, textarea {
    width: 100%; background: var(--input); color: var(--text); border: 1px solid var(--border);
    border-radius: 8px; padding: 9px 11px; font-size: 13px; font-family: inherit; outline: none;
  }
  input:focus, select:focus, textarea:focus { border-color: #626878; }
  textarea { min-height: 78px; resize: vertical; }
  textarea.code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; min-height: 150px; }
  .toggle-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 12px; background: var(--input); border: 1px solid var(--border); border-radius: 8px; margin-bottom: 8px; }
  .toggle-row span { font-size: 13px; font-weight: 500; }
  .toggle-row small { display: block; font-size: 11px; color: var(--muted); }
  .btn { background: #262932; color: #fff; border: 1px solid #383c47; padding: 8px 14px; border-radius: 8px; cursor: pointer; font-size: 13px; font-weight: 600; display: inline-flex; align-items: center; gap: 6px; text-decoration: none; }
  .btn:hover { background: #313540; }
  .btn.primary { background: #e5e7eb; color: #111317; border-color: #e5e7eb; }
  .btn.primary:hover { background: #ffffff; }
  .btn.danger { background: rgba(239,68,68,.14); color: #fca5a5; border-color: rgba(239,68,68,.35); }
  .btn-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .subtabs { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
  .subtab { background: var(--card); border: 1px solid var(--border); color: var(--muted); padding: 7px 13px; border-radius: 8px; cursor: pointer; font-size: 13px; font-weight: 600; }
  .subtab.active { background: var(--card2); color: #fff; border-color: #5b6170; }
  .list-item { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 11px 13px; background: var(--input); border: 1px solid var(--border); border-radius: 9px; margin-bottom: 8px; cursor: pointer; }
  .list-item.selected { border-color: #8b92a5; background: #171a22; }
  .chip { display: inline-block; padding: 2px 8px; border-radius: 99px; font-size: 11px; font-weight: 600; background: var(--card2); border: 1px solid var(--border); color: var(--muted); }
  .pills { display: flex; flex-wrap: wrap; gap: 6px; background: var(--input); border: 1px solid var(--border); padding: 8px; border-radius: 8px; max-height: 145px; overflow-y: auto; }
  .pill { font-size: 12px; padding: 4px 9px; border-radius: 6px; background: #1b1d24; border: 1px solid #2e313b; cursor: pointer; user-select: none; color: var(--muted); }
  .pill.on { background: #e5e7eb; color: #111317; border-color: #e5e7eb; font-weight: 600; }
  .q-box { background: var(--input); border: 1px solid var(--border); border-radius: 10px; padding: 12px; margin-bottom: 10px; }
  .dc-wrap { background: #313338; border-radius: 12px; padding: 16px; border: 1px solid #232428; }
  .dc-bot { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; font-size: 14px; font-weight: 600; color: #fff; }
  .dc-app { background: #5865f2; font-size: 10px; padding: 1px 5px; border-radius: 4px; color: #fff; }
  .dc-v2 { background: #2b2d31; border: 1px solid #3f4147; border-left: 4px solid #18191c; border-radius: 8px; padding: 14px 16px; }
  .dc-title { font-size: 15px; font-weight: 700; color: #fff; margin-bottom: 2px; }
  .dc-sub { font-size: 12px; color: #b5bac1; margin-bottom: 10px; }
  .dc-body { font-size: 13.5px; color: #dbdee1; line-height: 1.45; white-space: pre-wrap; margin-bottom: 10px; }
  .dc-footer { font-size: 11.5px; color: #949ba4; margin-top: 8px; margin-bottom: 8px; }
  .dc-sep { border-top: 1px solid #3f4147; margin: 9px 0; }
  .dc-em { width: 17px; height: 17px; vertical-align: -3px; object-fit: contain; display: inline-block; }
  .dc-btn { display: inline-flex; align-items: center; gap: 6px; padding: 7px 14px; border-radius: 5px; font-size: 13px; font-weight: 600; color: #fff; background: #4e5058; border: none; }
  .dc-btn .dc-em { width: 16px; height: 16px; vertical-align: 0; flex-shrink: 0; }
  .dc-btn.Primary { background: #5865f2; } .dc-btn.Success { background: #248046; } .dc-btn.Danger { background: #da373c; }
  .dc-img { max-width: 100%; border-radius: 6px; margin-top: 8px; display: none; max-height: 210px; object-fit: cover; }
  .dc-code { background: #1e1f22; padding: 1px 5px; border-radius: 4px; font-family: ui-monospace, monospace; font-size: 12px; }
  .dc-mention { background: rgba(88,101,242,.28); color: #c9cdfb; padding: 0 4px; border-radius: 3px; font-weight: 500; }
  .dc-quote { border-left: 3px solid #4e5058; padding-left: 8px; color: #b5bac1; margin: 2px 0; display: block; }
  .dc-btn-row { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
  .dc-select-box { margin-top: 8px; background: #1e1f22; border: 1px solid #3f4147; border-radius: 6px; overflow: hidden; }
  .dc-select-head { display: flex; align-items: center; justify-content: space-between; padding: 8px 11px; font-size: 13px; color: #b5bac1; border-bottom: 1px solid #2b2d31; }
  .dc-select-opt { display: flex; align-items: center; gap: 8px; padding: 7px 11px; font-size: 12.5px; color: #dbdee1; border-bottom: 1px solid #26282d; }
  .dc-select-opt:last-child { border-bottom: none; }
  .dc-select-opt small { display: block; font-size: 11px; color: #949ba4; }
  .toast { position: fixed; right: 20px; bottom: 20px; background: #1f2229; border: 1px solid #4b5060; color: #fff; padding: 11px 16px; border-radius: 10px; font-size: 13px; font-weight: 600; display: none; z-index: 90; box-shadow: 0 10px 30px rgba(0,0,0,.45); }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 9px 10px; border-bottom: 1px solid var(--border); }
  th { font-size: 11px; text-transform: uppercase; color: var(--muted); letter-spacing: .06em; }
  .vars-help { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 5px; }
  .vars-help span { font-size: 11px; background: var(--input); border: 1px solid var(--border); padding: 2px 6px; border-radius: 5px; color: var(--muted); font-family: monospace; }
</style>
</head>
<body>
<aside class="sidebar">
  <div class="s-brand">
    <div id="guildIconWrap"></div>
    <div>
      <h1 id="guildTitle">Zuko Dashboard</h1>
      <small id="guildSub">All-in-One Control</small>
    </div>
  </div>
  <div class="nav-lbl">General</div>
  <button class="nav-btn" data-sec="overview" onclick="setSection('overview')">Overview</button>
  <button class="nav-btn" data-sec="appearance" onclick="setSection('appearance')">Bot &amp; Theme</button>
  <div class="nav-lbl">Support &amp; Community</div>
  <button class="nav-btn" data-sec="tickets" onclick="setSection('tickets')">Tickets</button>
  <button class="nav-btn" data-sec="welcome" onclick="setSection('welcome')">Welcome &amp; Templates</button>
  <button class="nav-btn" data-sec="leveling" onclick="setSection('leveling')">Leveling &amp; Ignores</button>
  <div class="nav-lbl">Protection &amp; Staff</div>
  <button class="nav-btn" data-sec="moderation" onclick="setSection('moderation')">Moderation &amp; Roles</button>
  <button class="nav-btn" data-sec="security" onclick="setSection('security')">Security &amp; Filters</button>
  <button class="nav-btn" data-sec="logs" onclick="setSection('logs')">Audit Logs</button>
</aside>

<div class="content">
  <div class="topbar">
    <div>
      <h2 id="pageTitle">Overview</h2>
      <small id="pageSub">Manage every Zuko feature live from one webpage</small>
    </div>
    <div class="btn-row">
      <span id="authBadge" class="chip"></span>
      <a id="serversLink" class="btn" href="/" style="display:none">Servers</a>
      <a id="logoutLink" class="btn" href="/auth/logout" style="display:none">Logout</a>
      <button class="btn" onclick="reloadAll()">Refresh</button>
    </div>
  </div>
  <main id="app"></main>
</div>
<div class="toast" id="toast"></div>

<script>
const AUTH = ${safeAuthJson};
let DATA = ${safeDataJson};
let SECTION = ${safeSectionJson};
let TICKET_SUB = 'live';
let SELECTED_PANEL_ID = DATA.ticketConfig?.panels?.[0]?.id || null;
let SELECTED_MULTI_ID = DATA.ticketConfig?.multipanels?.[0]?.id || null;
let SELECTED_TPL_KEY = DATA.templates?.[0]?.key || null;
let SELECTED_FP_ROLE_ID = DATA.roles?.[0]?.id || null;
let TICKET_SEARCH = '';
let EMOJI_SEARCH = '';

const SECTION_META = {
  overview:   ['Server Overview', 'Quick switches and live stats across Zuko'],
  appearance: ['Bot & Theme', 'Single general V2 color, bot status sentence & Developer Portal emojis'],
  tickets:    ['Ticket System', 'Panels, custom modals, multi-panels, overflow categories & web transcripts'],
  welcome:    ['Welcome, Join Roles & Templates', 'Custom JSON welcomes, auto join roles & reusable message templates'],
  leveling:   ['Leveling & Ignored Channels', 'Chat & 5-min VC XP, role rewards and channel exclusions'],
  moderation: ['Moderation & Staff Roles', 'Staff/Mod/Admin roles, action matrix, warn rules & Bleed Fake Permissions'],
  security:   ['Security & Auto-Filters', 'Anti-Nuke rollback, OwO-safe Anti-Raid & Scam/Auto-Filters'],
  logs:       ['Audit & Event Logs', 'Route 6 log categories and manage log-ignored roles/users'],
};

function h(str) {
  return String(str ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function qsAuth() {
  let q = 'guild=' + encodeURIComponent(AUTH.guild);
  if (AUTH.uid) q += '&uid=' + encodeURIComponent(AUTH.uid);
  if (AUTH.exp) q += '&exp=' + encodeURIComponent(AUTH.exp);
  if (AUTH.sig) q += '&sig=' + encodeURIComponent(AUTH.sig);
  return q;
}
function toast(msg, isErr) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.style.borderColor = isErr ? '#ef4444' : '#6b7280';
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
async function reloadAll() {
  await refreshData();
  toast('Synced with live Discord cache');
  render();
}
function setSection(sec) {
  SECTION = sec;
  render();
}

function chSelect(idAttr, selectedId, noneLabel) {
  return '<select id="' + idAttr + '"><option value="">' + h(noneLabel || 'None') + '</option>'
    + DATA.channels.map(c => '<option value="' + h(c.id) + '"' + (c.id === selectedId ? ' selected' : '') + '>#' + h(c.name) + '</option>').join('')
    + '</select>';
}
function catSelect(idAttr, selectedId, noneLabel) {
  return '<select id="' + idAttr + '"><option value="">' + h(noneLabel || 'None') + '</option>'
    + DATA.categories.map(c => '<option value="' + h(c.id) + '"' + (c.id === selectedId ? ' selected' : '') + '>' + h(c.name) + '</option>').join('')
    + '</select>';
}
function roleSelect(idAttr, selectedId, noneLabel, extraAttr) {
  return '<select id="' + idAttr + '" ' + (extraAttr || '') + '><option value="">' + h(noneLabel || 'Not set') + '</option>'
    + DATA.roles.map(r => '<option value="' + h(r.id) + '"' + (r.id === selectedId ? ' selected' : '') + '>@' + h(r.name) + '</option>').join('')
    + '</select>';
}
function rolePills(selectedIds, containerId) {
  return '<div class="pills" id="' + containerId + '">' + DATA.roles.map(r => {
    const on = (selectedIds || []).includes(r.id);
    return '<div class="pill ' + (on ? 'on' : '') + '" data-id="' + h(r.id) + '" onclick="this.classList.toggle(\\'on\\')">@' + h(r.name) + '</div>';
  }).join('') + '</div>';
}
function chPills(selectedIds, containerId) {
  return '<div class="pills" id="' + containerId + '">' + DATA.channels.map(c => {
    const on = (selectedIds || []).includes(c.id);
    return '<div class="pill ' + (on ? 'on' : '') + '" data-id="' + h(c.id) + '" onclick="this.classList.toggle(\\'on\\')">#' + h(c.name) + '</div>';
  }).join('') + '</div>';
}
function readPills(containerId) {
  return [...document.querySelectorAll('#' + containerId + ' .pill.on')].map(el => el.dataset.id);
}

// ── 1. OVERVIEW ─────────────────────────────────────────────────
function renderOverview() {
  const s = DATA.stats;
  const sec = DATA.security;
  const app = DATA.appearance;
  return '<div class="grid stats-grid">'
    + '<div class="stat"><div class="k">Server Members</div><div class="v">' + DATA.guild.memberCount + '</div></div>'
    + '<div class="stat"><div class="k">Open Tickets</div><div class="v">' + s.open + '</div></div>'
    + '<div class="stat"><div class="k">Ticket Panels</div><div class="v">' + DATA.ticketConfig.panels.length + '</div></div>'
    + '<div class="stat"><div class="k">Saved Templates</div><div class="v">' + DATA.templates.length + '</div></div>'
    + '<div class="stat"><div class="k">Avg Ticket Rating</div><div class="v">' + (s.avgRating !== null ? s.avgRating + ' ★' : '—') + '</div></div>'
    + '<div class="stat"><div class="k">Theme Accent</div><div class="v" style="font-size:18px;display:flex;align-items:center;gap:8px"><span style="width:18px;height:18px;border-radius:4px;background:' + h(app.embed_color) + ';border:1px solid var(--border);display:inline-block"></span>' + h(app.embed_color) + '</div></div>'
    + '</div>'
    + '<div class="split">'
    + '<div class="card"><h3>Quick Module Status</h3>'
    + '<div class="toggle-row"><div><span>Ticket System</span><small>' + DATA.ticketConfig.panels.length + ' panel(s) configured</small></div><button class="btn" onclick="setSection(\\'tickets\\')">Manage</button></div>'
    + '<div class="toggle-row"><div><span>Welcome &amp; Join Roles</span><small>' + (app.welcome_enabled ? 'Active' : 'Disabled') + ' · ' + DATA.welcome.join_role_ids.length + ' join role(s)</small></div><button class="btn" onclick="setSection(\\'welcome\\')">Customize</button></div>'
    + '<div class="toggle-row"><div><span>Text &amp; 5-Min VC Leveling</span><small>' + (app.level_enabled ? 'Active' : 'Disabled') + '</small></div><button class="btn" onclick="setSection(\\'leveling\\')">Configure</button></div>'
    + '<div class="toggle-row"><div><span>Anti-Nuke + Auto-Revert</span><small>' + (sec.antinuke.enabled ? sec.antinuke.threshold + '/' + Math.round(sec.antinuke.windowMs/1000) + 's → ' + sec.antinuke.punishment : 'Disabled') + '</small></div><button class="btn" onclick="setSection(\\'security\\')">Configure</button></div>'
    + '<div class="toggle-row"><div><span>Anti-Raid Shield</span><small>' + (sec.antiraid.enabled ? sec.antiraid.threshold + '/' + Math.round(sec.antiraid.windowMs/1000) + 's → ' + sec.antiraid.punishment : 'Standby / Disabled') + '</small></div><button class="btn" onclick="setSection(\\'security\\')">Configure</button></div>'
    + '<div class="toggle-row"><div><span>Scam &amp; Auto-Filters</span><small>Scam: ' + (sec.filter.scamEnabled ? 'ON' : 'OFF') + ' · ' + sec.filter.words.length + ' blocked words</small></div><button class="btn" onclick="setSection(\\'security\\')">Configure</button></div>'
    + '</div>'
    + '<div class="card"><h3>Quick ' + (DATA.auth?.isBotOwner ? 'Presence, Prefix &amp; Color' : 'Server Prefix &amp; Theme') + '</h3>'
    + '<div class="field"><label>Server Command Prefix (default: ' + h(app.default_prefix || '-') + ')</label><input id="ov_prefix" type="text" maxlength="10" value="' + h(app.prefix || app.default_prefix || '-') + '"></div>'
    + '<div class="field"><label>Server Embed Color</label><input id="ov_color" type="text" value="' + h(app.embed_color) + '"></div>'
    + (DATA.auth?.isBotOwner
      ? '<div class="field"><label>Bot Status (Bot Owner Only)</label><select id="ov_status"><option value="online"' + (app.presence_status==='online'?' selected':'') + '>Online</option><option value="idle"' + (app.presence_status==='idle'?' selected':'') + '>Idle</option><option value="dnd"' + (app.presence_status==='dnd'?' selected':'') + '>DND</option><option value="invisible"' + (app.presence_status==='invisible'?' selected':'') + '>Invisible</option></select></div>'
        + '<div class="field"><label>Activity Text (Bot Owner Only)</label><input id="ov_text" type="text" placeholder="Watching over {members} members" value="' + h(app.presence_text) + '"></div>'
      : '')
    + '<button class="btn primary" onclick="saveQuickOverview()">Save Quick Settings</button>'
    + '</div></div>';
}

async function saveQuickOverview() {
  try {
    const payloadData = {
      prefix: document.getElementById('ov_prefix').value,
      embed_color: document.getElementById('ov_color').value,
    };
    if (DATA.auth?.isBotOwner && document.getElementById('ov_status')) {
      payloadData.presence_status = document.getElementById('ov_status').value;
      payloadData.presence_type = DATA.appearance.presence_type === 'none' && document.getElementById('ov_text').value ? 'watching' : DATA.appearance.presence_type;
      payloadData.presence_text = document.getElementById('ov_text').value;
    }
    await apiPost('/api/bot/appearance', { data: payloadData });
    await refreshData();
    toast('Saved quick settings');
    render();
  } catch (e) { toast(e.message, true); }
}

// ── 2. BOT & THEME ──────────────────────────────────────────────
function renderAppearance() {
  const a = DATA.appearance;
  const slots = Object.keys(a.portal_defaults || {}).filter(k => !EMOJI_SEARCH || k.toLowerCase().includes(EMOJI_SEARCH.toLowerCase()));
  const presenceHtml = DATA.auth?.isBotOwner
    ? '<h3>Bot Presence &amp; Watching Text (Bot Owner Only)</h3>'
      + '<div class="row3"><div class="field"><label>Status</label><select id="ap_status"><option value="online"' + (a.presence_status==='online'?' selected':'') + '>Online</option><option value="idle"' + (a.presence_status==='idle'?' selected':'') + '>Idle</option><option value="dnd"' + (a.presence_status==='dnd'?' selected':'') + '>DND</option><option value="invisible"' + (a.presence_status==='invisible'?' selected':'') + '>Invisible</option></select></div>'
      + '<div class="field"><label>Activity Type</label><select id="ap_type"><option value="watching"' + (a.presence_type==='watching'?' selected':'') + '>Watching</option><option value="playing"' + (a.presence_type==='playing'?' selected':'') + '>Playing</option><option value="listening"' + (a.presence_type==='listening'?' selected':'') + '>Listening to</option><option value="competing"' + (a.presence_type==='competing'?' selected':'') + '>Competing in</option><option value="custom"' + (a.presence_type==='custom'?' selected':'') + '>Custom</option><option value="none"' + (a.presence_type==='none'?' selected':'') + '>None</option></select></div>'
      + '<div class="field"><label>Activity Sentence</label><input id="ap_text" type="text" placeholder="{members} members · /help" value="' + h(a.presence_text) + '"></div></div>'
    : '';

  return '<div class="split"><div>'
    + '<div class="card"><h3>Server Prefix &amp; Theme Color (Components V2)</h3>'
    + '<div class="field"><label>Server Command Prefix (1–10 chars, default: ' + h(a.default_prefix || '-') + ')</label><input id="ap_prefix" type="text" maxlength="10" value="' + h(a.prefix || a.default_prefix || '-') + '"></div>'
    + '<div class="row2"><div class="field"><label>Hex Color Picker</label><input id="ap_picker" type="color" style="height:40px;width:100%;background:var(--input);border:1px solid var(--border);border-radius:8px;padding:3px" value="' + h(a.embed_color) + '" oninput="document.getElementById(\\'ap_hex\\').value=this.value.toUpperCase();updateThemePreview()"></div>'
    + '<div class="field"><label>Hex Code</label><input id="ap_hex" type="text" value="' + h(a.embed_color) + '" oninput="updateThemePreview()"></div></div>'
    + '<div class="toggle-row"><div><span>Leveling Module Enabled</span><small>When off, hides /level slash command, help entries &amp; profile lines</small></div><input id="ap_lvl" type="checkbox"' + (a.level_enabled?' checked':'') + '></div>'
    + '<div class="toggle-row"><div><span>Welcome Module Enabled</span><small>When off, hides welcome announcements and /help welcome entries</small></div><input id="ap_wel" type="checkbox"' + (a.welcome_enabled?' checked':'') + '></div>'
    + presenceHtml
    + '<div class="btn-row"><button class="btn primary" onclick="saveAppearance()">Save Theme &amp; Modules</button>'
    + '<button class="btn" onclick="resetThemeColor()">Reset Color (#18191C)</button>'
    + (DATA.auth?.isBotOwner ? '<button class="btn" onclick="syncPortalEmojis()">Sync Portal Emojis</button>' : '')
    + '</div>'
    + '</div>'
    + renderBotProfileCard(a)
    + '<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:10px"><h3 style="margin:0">Custom Emoji Overrides (' + slots.length + ')</h3>'
    + '<input type="text" placeholder="Filter emoji slots..." style="max-width:210px" value="' + h(EMOJI_SEARCH) + '" oninput="EMOJI_SEARCH=this.value;render()"></div>'
    + '<div style="max-height:300px;overflow-y:auto">' + slots.map(k => '<div class="row2" style="margin-bottom:8px;align-items:center"><div style="font-size:12.5px"><code>' + h(k) + '</code> <small style="color:var(--muted)">default set</small></div><input class="ap-em" data-slot="' + h(k) + '" type="text" placeholder="Leave blank for portal default" value="' + h(a.emojis[k] || '') + '"></div>').join('') + '</div>'
    + '<button class="btn primary" style="margin-top:8px" onclick="saveAppearance()">Save Emoji Overrides</button></div>'
    + '</div>'
    + '<div class="card" style="position:sticky;top:84px"><h3>Live Components V2 Card Preview</h3>'
    + '<div class="dc-wrap"><div class="dc-bot"><span>Zuko</span><span class="dc-app">APP</span></div>'
    + '<div class="dc-v2" id="apPreviewBox" style="border-left-color:' + h(a.embed_color) + '"><div class="dc-title">zuko moderation  ·  case #0042</div><div class="dc-sub">plain Components V2 container preview</div><div class="dc-body">target  ·  @member<br>moderator  ·  @staff<br><br>reason<br>&gt; spam &amp; phishing links removed</div><div class="dc-footer">single general color across all logs &amp; actions</div></div></div></div></div>';
}

function updateThemePreview() {
  const hex = document.getElementById('ap_hex')?.value || '#18191C';
  const box = document.getElementById('apPreviewBox');
  if (box && /^#[0-9a-f]{6}$/i.test(hex.trim())) box.style.borderLeftColor = hex.trim();
}
async function resetThemeColor() {
  document.getElementById('ap_hex').value = '#18191C';
  await saveAppearance('reset');
}
async function syncPortalEmojis() {
  try {
    const res = await apiPost('/api/bot/appearance', { action: 'sync_emojis' });
    await refreshData();
    toast('Synced ' + res.bound + '/' + res.total + ' Developer Portal emojis');
    render();
  } catch (e) { toast(e.message, true); }
}
async function saveAppearance(colorMode) {
  const emojis = {};
  document.querySelectorAll('.ap-em').forEach(el => {
    const val = el.value.trim();
    if (val) emojis[el.dataset.slot] = val;
  });
  const payloadData = {
    prefix: document.getElementById('ap_prefix').value,
    embed_color: colorMode === 'reset' ? 'reset' : document.getElementById('ap_hex').value,
    level_enabled: document.getElementById('ap_lvl').checked,
    welcome_enabled: document.getElementById('ap_wel').checked,
    emojis,
  };
  if (DATA.auth?.isBotOwner && document.getElementById('ap_status')) {
    payloadData.presence_status = document.getElementById('ap_status').value;
    payloadData.presence_type = document.getElementById('ap_type').value;
    payloadData.presence_text = document.getElementById('ap_text').value;
  }
  try {
    await apiPost('/api/bot/appearance', { data: payloadData });
    await refreshData();
    toast('Saved bot theme & presence');
    render();
  } catch (e) { toast(e.message, true); }
}

function renderBotProfileCard(a) {
  const bp = a.bot_profile || {};
  const fonts = a.discord_fonts || {};
  const effects = a.discord_effects || {};
  const catalog = a.style_catalog || {};
  const curNs = bp.display_name_style || { font: 'headbang', effect: 'gradient' };
  const fontOpts = Object.entries(fonts).map(([k, m]) =>
    '<option value="' + h(k) + '"' + (curNs.font===k?' selected':'') + '>' + h(m.label + ' — ' + m.desc) + '</option>'
  ).join('');
  const effOpts = Object.entries(effects).map(([k, m]) =>
    '<option value="' + h(k) + '"' + (curNs.effect===k?' selected':'') + '>' + h(m.label + ' — ' + m.desc) + '</option>'
  ).join('');
  const styleOpts = Object.entries(catalog).map(([k, m]) =>
    '<option value="' + h(k) + '"' + ((bp.unicode_style||'plain')===k?' selected':'') + '>' + h(m.label + ' — ' + m.sample) + '</option>'
  ).join('');
  return '<div class="card"><h3>Server Bot Profile &amp; Nitro Display Name Styles</h3>'
    + '<p class="sub" style="margin-top:0">Bleed-style per-server customization for <strong>' + h(DATA.guild.name) + '</strong> (animated GIFs + 12 Discord fonts &amp; 7 effects).</p>'
    + '<div class="row2"><div class="field"><label>Server Display Name (Base Text)</label><input id="bp_nick" type="text" maxlength="32" placeholder="' + h(bp.live_nick || 'Zuko') + '" value="' + h(bp.base_name || '') + '"></div>'
    + '<div class="field"><label>Optional Unicode Font</label><select id="bp_style">' + styleOpts + '</select></div></div>'
    + '<h3>Discord Nitro Display Name Style</h3>'
    + '<div class="row3"><div class="field"><label>Discord Font (12)</label><select id="bp_dfont" onchange="updateStyleBarPreview()">' + fontOpts + '</select></div>'
    + '<div class="field"><label>Effect (7)</label><select id="bp_deff" onchange="updateStyleBarPreview()">' + effOpts + '</select></div>'
    + '<div class="field"><label>Colors (comma hex)</label><input id="bp_dcols" type="text" placeholder="#6B0000, #FF5555" value="' + h(bp.ns_colors_hex || '#6B0000, #FF5555') + '" oninput="updateStyleBarPreview()"></div></div>'
    + '<div id="bpStyleBar" style="height:14px;border-radius:8px;margin-bottom:14px;border:1px solid var(--border);background:linear-gradient(90deg,#6B0000,#FF5555)"></div>'
    + '<div class="row2"><div class="field"><label>Server Avatar URL (PNG/JPG/WEBP/GIF)</label><input id="bp_avatar" type="url" placeholder="https://... (leave blank to keep current)" value=""></div>'
    + '<div class="field"><label>Server Banner URL (PNG/JPG/WEBP/GIF)</label><input id="bp_banner" type="url" placeholder="https://... (leave blank to keep current)" value=""></div></div>'
    + '<div class="field"><label>Server Bio (About Me, max 190 chars)</label><textarea id="bp_bio" maxlength="190" placeholder="Custom server bio for Zuko...">' + h(bp.bio || '') + '</textarea></div>'
    + '<div class="row3" style="margin-bottom:10px">'
    + '<div class="toggle-row"><span>Reset Avatar</span><input id="bp_rst_av" type="checkbox"></div>'
    + '<div class="toggle-row"><span>Reset Banner</span><input id="bp_rst_ban" type="checkbox"></div>'
    + '<div class="toggle-row"><span>Reset Name Style</span><input id="bp_rst_ns" type="checkbox"></div>'
    + '</div>'
    + '<div class="btn-row"><button class="btn primary" onclick="saveBotProfile()">Apply Server Profile &amp; Style</button>'
    + '<button class="btn danger" onclick="resetBotProfile()">Reset All Server Profile</button></div></div>';
}
function updateStyleBarPreview() {
  const bar = document.getElementById('bpStyleBar');
  const eff = document.getElementById('bp_deff')?.value || 'solid';
  const raw = document.getElementById('bp_dcols')?.value || '';
  if (!bar) return;
  const cols = raw.split(/[\\s,;]+/).map(s => s.trim()).filter(s => /^#[0-9a-f]{6}$/i.test(s));
  if (!cols.length) return;
  if ((eff === 'gradient' || eff === 'prism') && cols.length >= 2) {
    bar.style.background = 'linear-gradient(90deg,' + cols.join(',') + ')';
  } else {
    bar.style.background = cols[0];
  }
}
async function saveBotProfile() {
  try {
    const bioEl = document.getElementById('bp_bio');
    const bioVal = bioEl ? bioEl.value.trim() : '';
    const rstNs = document.getElementById('bp_rst_ns').checked;
    await apiPost('/api/bot/customize', {
      data: {
        name: document.getElementById('bp_nick').value,
        unicode_style: document.getElementById('bp_style').value,
        avatar_url: document.getElementById('bp_avatar').value.trim() || undefined,
        banner_url: document.getElementById('bp_banner').value.trim() || undefined,
        bio: bioVal,
        reset_bio: !bioVal && Boolean(DATA.appearance?.bot_profile?.bio),
        reset_avatar: document.getElementById('bp_rst_av').checked,
        reset_banner: document.getElementById('bp_rst_ban').checked,
        reset_name_style: rstNs,
        ...(!rstNs ? { name_style: { font: document.getElementById('bp_dfont').value, effect: document.getElementById('bp_deff').value, colors: document.getElementById('bp_dcols').value } } : {}),
      }
    });
    await refreshData();
    toast('Updated server bot profile on Discord');
    render();
  } catch (e) { toast(e.message, true); }
}
async function resetBotProfile() {
  if (!confirm('Reset Zuko server avatar, banner, bio and nickname in this server?')) return;
  try {
    await apiPost('/api/bot/customize', { action: 'reset' });
    await refreshData();
    toast('Reset server bot profile');
    render();
  } catch (e) { toast(e.message, true); }
}

// ── 3. MODERATION & ROLES ───────────────────────────────────────
function renderModeration() {
  const m = DATA.moderation;
  const actionsHtml = DATA.catalogs.staff_actions.map(a => {
    const checked = m.staff_actions[a.key] ? ' checked' : '';
    return '<div class="toggle-row"><div><span>' + h(a.label) + '</span><small>' + h(a.desc) + '</small></div><input class="mod-act" data-key="' + h(a.key) + '" type="checkbox"' + checked + '></div>';
  }).join('');

  const rulesHtml = (m.warn_thresholds || []).map((r, i) => '<div class="row3" style="margin-bottom:8px;align-items:center">'
    + '<input type="number" class="wr-cnt" min="1" max="25" value="' + h(r.count) + '">'
    + '<select class="wr-act"><option value="mute"' + (r.action==='mute'?' selected':'') + '>Mute</option><option value="jail"' + (r.action==='jail'?' selected':'') + '>Jail</option><option value="kick"' + (r.action==='kick'?' selected':'') + '>Kick</option><option value="ban"' + (r.action==='ban'?' selected':'') + '>Ban</option></select>'
    + '<button class="btn danger" onclick="removeWarnRule(' + i + ')">Remove</button></div>').join('');

  const fpSet = m.fake_permissions?.[SELECTED_FP_ROLE_ID] || [];
  const fpGrid = DATA.catalogs.fake_perms.map(fp => '<div class="toggle-row"><div><span><code>' + h(fp.key) + '</code> — ' + h(fp.label) + '</span><small>' + h(fp.desc) + '</small></div><input class="fp-chk" data-key="' + h(fp.key) + '" type="checkbox"' + (fpSet.includes(fp.key)?' checked':'') + '></div>').join('');

  const accessHtml = DATA.catalogs.grantable_commands.map(c => '<div class="field"><label>' + h(c.label) + ' <small style="color:var(--muted)">(' + h(c.desc) + ')</small></label>' + rolePills(m.command_access[c.key] || [], 'acc_' + c.key) + '</div>').join('');

  return '<div class="split"><div>'
    + '<div class="card"><h3>Core Moderation &amp; Staff Roles</h3>'
    + '<div class="row3"><div class="field"><label>Staff Role</label>' + roleSelect('m_staff', m.staff_role_id) + '</div>'
    + '<div class="field"><label>Moderator Role</label>' + roleSelect('m_mod', m.mod_role_id) + '</div>'
    + '<div class="field"><label>Primary Mod Admin Role</label>' + roleSelect('m_admin', m.mod_admin_role_id) + '</div></div>'
    + '<div class="row3"><div class="field"><label>Mute Role</label>' + roleSelect('m_mute', m.mod_mute_role_id) + '</div>'
    + '<div class="field"><label>Jail Role</label>' + roleSelect('m_jail', m.mod_jail_role_id) + '</div>'
    + '<div class="field"><label>Jail Channel</label>' + chSelect('m_jailch', m.mod_jail_channel_id) + '</div></div>'
    + '<div class="row3"><div class="field"><label>Image Mute Role</label>' + roleSelect('m_imute', m.mod_imute_role_id) + '</div>'
    + '<div class="field"><label>Reaction Mute Role</label>' + roleSelect('m_rmute', m.mod_rmute_role_id) + '</div>'
    + '<div class="field"><label>Appeal Review Channel</label>' + chSelect('m_appealch', m.mod_appeal_channel_id) + '</div></div>'
    + '<div class="field"><label>Zuko Admin Roles (full moderation + setup access)</label>' + rolePills(m.setup_admin_role_ids, 'm_admins') + '</div>'
    + '<div class="field"><label>Moderation Immune Roles (cannot be targeted by staff)</label>' + rolePills(m.mod_immune_role_ids, 'm_immune') + '</div>'
    + '<h3>Default Appealable Punishments</h3>'
    + '<div class="row2">'
    + '<div class="toggle-row"><span>Warns Appealable</span><input id="m_ap_warn" type="checkbox"' + (m.appeal_defaults.warn?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Mutes Appealable</span><input id="m_ap_mute" type="checkbox"' + (m.appeal_defaults.mute?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Kicks Appealable</span><input id="m_ap_kick" type="checkbox"' + (m.appeal_defaults.kick?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Bans Appealable</span><input id="m_ap_ban" type="checkbox"' + (m.appeal_defaults.ban?' checked':'') + '></div></div>'
    + '<button class="btn primary" style="margin-top:10px" onclick="saveModeration()">Save Moderation Settings</button></div>'
    + '<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><h3 style="margin:0">Auto-Warn Escalation Rules</h3><button class="btn" onclick="addWarnRule()">+ Add Rule</button></div>'
    + (rulesHtml || '<p class="sub">No warning escalation rules set.</p>')
    + '<button class="btn primary" style="margin-top:8px" onclick="saveModeration()">Save Escalation Rules</button></div>'
    + '<div class="card"><h3>Command Access Role Overrides</h3>' + accessHtml + '<button class="btn primary" onclick="saveModeration()">Save Access Rules</button></div>'
    + '</div><div>'
    + '<div class="card"><h3>Staff Mod Action Permissions (/conf action)</h3>' + actionsHtml + '<button class="btn primary" style="margin-top:8px;width:100%;justify-content:center" onclick="saveModeration()">Save Staff Actions</button></div>'
    + '<div class="card"><h3>Bleed Fake Permissions (Server/Bot Owner Only)</h3>'
    + (!DATA.auth?.isStrictOwner ? '<p class="sub">Read-only — only the Server Owner or Bot Owner can change Fake Permissions.</p>' : '')
    + '<div class="field"><label>Select Role to Edit Fake Permissions</label>' + roleSelect('fp_role', SELECTED_FP_ROLE_ID, 'Pick a role...', 'onchange="SELECTED_FP_ROLE_ID=this.value;render()"') + '</div>'
    + (SELECTED_FP_ROLE_ID ? fpGrid + (DATA.auth?.isStrictOwner ? '<button class="btn primary" style="margin-top:8px;width:100%;justify-content:center" onclick="saveModeration()">Save Role Fake Permissions</button>' : '') : '<p class="sub">Select a role above.</p>')
    + '</div></div></div>';
}

function addWarnRule() {
  DATA.moderation.warn_thresholds ||= [];
  DATA.moderation.warn_thresholds.push({ count: 3, action: 'mute' });
  render();
}
function removeWarnRule(idx) {
  DATA.moderation.warn_thresholds.splice(idx, 1);
  render();
}
async function saveModeration() {
  const staff_actions = {};
  document.querySelectorAll('.mod-act').forEach(el => { staff_actions[el.dataset.key] = el.checked; });
  const warn_thresholds = [...document.querySelectorAll('.wr-cnt')].map((el, i) => ({
    count: Number(el.value) || 3,
    action: document.querySelectorAll('.wr-act')[i].value,
  }));
  const fake_permissions = { ...(DATA.moderation.fake_permissions || {}) };
  if (SELECTED_FP_ROLE_ID) {
    const selectedFp = [...document.querySelectorAll('.fp-chk')].filter(el => el.checked).map(el => el.dataset.key);
    if (selectedFp.length) fake_permissions[SELECTED_FP_ROLE_ID] = selectedFp;
    else delete fake_permissions[SELECTED_FP_ROLE_ID];
  }
  const command_access = {};
  DATA.catalogs.grantable_commands.forEach(c => {
    const ids = readPills('acc_' + c.key);
    if (ids.length) command_access[c.key] = ids;
  });

  try {
    await apiPost('/api/bot/moderation', {
      data: {
        staff_role_id: document.getElementById('m_staff').value || null,
        mod_role_id: document.getElementById('m_mod').value || null,
        mod_admin_role_id: document.getElementById('m_admin').value || null,
        setup_admin_role_ids: readPills('m_admins'),
        mod_mute_role_id: document.getElementById('m_mute').value || null,
        mod_jail_role_id: document.getElementById('m_jail').value || null,
        mod_jail_channel_id: document.getElementById('m_jailch').value || null,
        mod_imute_role_id: document.getElementById('m_imute').value || null,
        mod_rmute_role_id: document.getElementById('m_rmute').value || null,
        mod_appeal_channel_id: document.getElementById('m_appealch').value || null,
        mod_immune_role_ids: readPills('m_immune'),
        staff_actions,
        appeal_defaults: {
          warn: document.getElementById('m_ap_warn').checked,
          mute: document.getElementById('m_ap_mute').checked,
          kick: document.getElementById('m_ap_kick').checked,
          ban: document.getElementById('m_ap_ban').checked,
        },
        warn_thresholds,
        fake_permissions,
        command_access,
      }
    });
    await refreshData();
    toast('Saved moderation & permissions');
    render();
  } catch (e) { toast(e.message, true); }
}

// ── 4. SECURITY & FILTERS ───────────────────────────────────────
function renderSecurity() {
  const an = DATA.security.antinuke;
  const ar = DATA.security.antiraid;
  const fl = DATA.security.filter;
  return '<div class="split"><div>'
    + '<div class="card"><h3>Anti-Nuke &amp; Automatic Server Rollback' + (!DATA.auth?.isStrictOwner ? ' (Owner Only)' : '') + '</h3>'
    + '<div class="toggle-row"><div><span>Anti-Nuke Protection Enabled</span><small>Stops compromised admins &amp; rogue bots</small></div><input id="an_on" type="checkbox"' + (an.enabled?' checked':'') + '></div>'
    + '<div class="toggle-row"><div><span>Auto-Revert Nuke Changes</span><small>Recreates deleted roles/channels &amp; unbans victims</small></div><input id="an_rev" type="checkbox"' + (an.revert?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>DM Server Owner on Trigger</span><input id="an_dm" type="checkbox"' + (an.dmOwner?' checked':'') + '></div>'
    + '<div class="row3"><div class="field"><label>Threshold</label><input id="an_th" type="number" min="2" max="20" value="' + h(an.threshold) + '"></div>'
    + '<div class="field"><label>Window (Seconds)</label><input id="an_win" type="number" min="5" max="120" value="' + Math.round(an.windowMs/1000) + '"></div>'
    + '<div class="field"><label>Punishment</label><select id="an_pun"><option value="strip"' + (an.punishment==='strip'?' selected':'') + '>Strip Roles</option><option value="jail"' + (an.punishment==='jail'?' selected':'') + '>Jail</option><option value="kick"' + (an.punishment==='kick'?' selected':'') + '>Kick</option><option value="ban"' + (an.punishment==='ban'?' selected':'') + '>Ban</option></select></div></div>'
    + '<div class="row2"><div class="field"><label>Alert Log Channel</label>' + chSelect('an_ch', an.logChannelId, 'Use Actions Log') + '</div>'
    + '<div class="field"><label>Whitelisted User/Bot IDs (comma separated)</label><input id="an_uids" type="text" value="' + h((an.whitelistIds||[]).join(', ')) + '"></div></div>'
    + '<div class="field"><label>Whitelisted Roles</label>' + rolePills(an.whitelistRoles, 'an_roles') + '</div></div>'

    + '<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><h3 style="margin:0">Anti-Raid Protection (OwO Tunable)</h3>'
    + '<button class="btn ' + (ar.active_now?'danger':'') + '" onclick="toggleRaidNow(' + (!ar.active_now) + ')">' + (ar.active_now ? 'Lift Active Raid Mode' : 'Activate Raid Mode Now') + '</button></div>'
    + '<div class="toggle-row"><span>Automatic Anti-Raid Enabled</span><input id="ar_on" type="checkbox"' + (ar.enabled?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Kick/Action Accounts Without Custom Avatar</span><input id="ar_noav" type="checkbox"' + (ar.kickNoAvatar?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>DM Owner on Raid Alert</span><input id="ar_dm" type="checkbox"' + (ar.dmOwner?' checked':'') + '></div>'
    + '<div class="row3"><div class="field"><label>Joins Trigger (3–100)</label><input id="ar_th" type="number" min="3" max="100" value="' + h(ar.threshold) + '"></div>'
    + '<div class="field"><label>Window (Seconds)</label><input id="ar_win" type="number" min="3" max="120" value="' + Math.round(ar.windowMs/1000) + '"></div>'
    + '<div class="field"><label>Punishment</label><select id="ar_pun"><option value="none"' + (ar.punishment==='none'?' selected':'') + '>No Punishment (Alert Only)</option><option value="kick"' + (ar.punishment==='kick'?' selected':'') + '>Kick Raiders</option><option value="ban"' + (ar.punishment==='ban'?' selected':'') + '>Ban Raiders</option><option value="lockdown"' + (ar.punishment==='lockdown'?' selected':'') + '>Lockdown Channels</option></select></div></div>'
    + '<div class="row3"><div class="field"><label>Raid Duration (Minutes)</label><input id="ar_dur" type="number" min="1" max="60" value="' + Math.round(ar.raidDurationMs/60000) + '"></div>'
    + '<div class="field"><label>Min Account Age (Days, 0=Off)</label><input id="ar_age" type="number" min="0" max="365" value="' + h(ar.minAccountAgeDays) + '"></div>'
    + '<div class="field"><label>Age Gate Action</label><select id="ar_ageact"><option value="none"' + (ar.newAccountAction==='none'?' selected':'') + '>Alert Only</option><option value="kick"' + (ar.newAccountAction==='kick'?' selected':'') + '>Kick</option><option value="ban"' + (ar.newAccountAction==='ban'?' selected':'') + '>Ban</option></select></div></div>'
    + '<div class="row2"><div class="field"><label>Alert Log Channel</label>' + chSelect('ar_ch', ar.logChannelId, 'Use Actions Log') + '</div>'
    + '<div class="field"><label>Whitelisted User IDs</label><input id="ar_uids" type="text" value="' + h((ar.whitelistIds||[]).join(', ')) + '"></div></div>'
    + '</div></div>'

    + '<div><div class="card"><h3>Bleed-Style Filters &amp; Scam Protection</h3>'
    + '<div class="row2">'
    + '<div class="toggle-row"><span>Master Switch</span><input id="fl_on" type="checkbox"' + (fl.enabled?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Scam / Phishing</span><input id="fl_scam" type="checkbox"' + (fl.scamEnabled?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Blocked Words</span><input id="fl_words_on" type="checkbox"' + (fl.wordsEnabled?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Discord Invites</span><input id="fl_inv" type="checkbox"' + (fl.invitesEnabled?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>External Links</span><input id="fl_lnk" type="checkbox"' + (fl.linksEnabled?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Anti-Spam Flood</span><input id="fl_spam" type="checkbox"' + (fl.spamEnabled?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Caps Lock</span><input id="fl_caps" type="checkbox"' + (fl.capsEnabled?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Mass Mentions</span><input id="fl_ment" type="checkbox"' + (fl.mentionsEnabled?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Emoji Spam</span><input id="fl_emj" type="checkbox"' + (fl.emojisEnabled?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Ignore Staff Roles</span><input id="fl_igstaff" type="checkbox"' + (fl.ignoreStaff?' checked':'') + '></div>'
    + '</div>'
    + '<div class="toggle-row"><span>Post Auto-Deleting Chat Notice</span><input id="fl_notice" type="checkbox"' + (fl.notifyChat?' checked':'') + '></div>'
    + '<div class="row2"><div class="field"><label>Immediate Action</label><select id="fl_act"><option value="delete"' + (fl.action==='delete'?' selected':'') + '>Delete Only</option><option value="warn"' + (fl.action==='warn'?' selected':'') + '>Warn</option><option value="mute"' + (fl.action==='mute'?' selected':'') + '>Mute</option><option value="jail"' + (fl.action==='jail'?' selected':'') + '>Jail</option><option value="kick"' + (fl.action==='kick'?' selected':'') + '>Kick</option><option value="ban"' + (fl.action==='ban'?' selected':'') + '>Ban</option></select></div>'
    + '<div class="field"><label>Mute Duration (Minutes)</label><input id="fl_mutemin" type="number" min="1" max="1440" value="' + Math.round(fl.muteDurationMs/60000) + '"></div></div>'
    + '<div class="row2"><div class="field"><label>Strike Escalation Count (0=Off)</label><input id="fl_st" type="number" min="0" max="20" value="' + h(fl.strikeThreshold) + '"></div>'
    + '<div class="field"><label>Strike Action</label><select id="fl_stact"><option value="warn"' + (fl.strikeAction==='warn'?' selected':'') + '>Warn</option><option value="mute"' + (fl.strikeAction==='mute'?' selected':'') + '>Mute</option><option value="jail"' + (fl.strikeAction==='jail'?' selected':'') + '>Jail</option><option value="kick"' + (fl.strikeAction==='kick'?' selected':'') + '>Kick</option><option value="ban"' + (fl.strikeAction==='ban'?' selected':'') + '>Ban</option></select></div></div>'
    + '<div class="row3"><div class="field"><label>Spam Msgs</label><input id="fl_scnt" type="number" min="3" max="30" value="' + h(fl.spamCount) + '"></div>'
    + '<div class="field"><label>Spam Sec</label><input id="fl_swin" type="number" min="2" max="60" value="' + Math.round(fl.spamWindowMs/1000) + '"></div>'
    + '<div class="field"><label>Caps %</label><input id="fl_cpct" type="number" min="40" max="100" value="' + h(fl.capsPercent) + '"></div></div>'
    + '<div class="row2"><div class="field"><label>Mentions Limit</label><input id="fl_mlim" type="number" min="2" max="50" value="' + h(fl.mentionsLimit) + '"></div>'
    + '<div class="field"><label>Emojis Limit</label><input id="fl_elim" type="number" min="3" max="50" value="' + h(fl.emojisLimit) + '"></div></div>'
    + '<div class="field"><label>Blocked Words (comma or newline separated, *wildcard* supported)</label><textarea id="fl_words">' + h((fl.words||[]).join(', ')) + '</textarea></div>'
    + '<div class="row2"><div class="field"><label>Allowed Domains</label><input id="fl_doms" type="text" placeholder="youtube.com, tenor.com" value="' + h((fl.allowedDomains||[]).join(', ')) + '"></div>'
    + '<div class="field"><label>Allowed Invites</label><input id="fl_invs" type="text" placeholder="code1, code2" value="' + h((fl.allowedInvites||[]).join(', ')) + '"></div></div>'
    + '<div class="field"><label>Exempt Roles</label>' + rolePills(fl.exemptRoles, 'fl_ex_roles') + '</div>'
    + '<div class="field"><label>Exempt Channels</label>' + chPills(fl.exemptChannels, 'fl_ex_chs') + '</div>'
    + '<div class="field"><label>Exempt User IDs</label><input id="fl_ex_users" type="text" value="' + h((fl.exemptUsers||[]).join(', ')) + '"></div>'
    + '<button class="btn primary" style="width:100%;justify-content:center" onclick="saveSecurity()">Save All Security &amp; Filters</button>'
    + '</div></div></div>';
}

async function toggleRaidNow(enable) {
  try {
    await apiPost('/api/bot/security', { raidAction: enable ? 'activate' : 'deactivate' });
    await refreshData();
    toast(enable ? 'Raid Mode activated' : 'Raid Mode lifted');
    render();
  } catch (e) { toast(e.message, true); }
}
async function saveSecurity() {
  try {
    await apiPost('/api/bot/security', {
      data: {
        antinuke: {
          enabled: document.getElementById('an_on').checked,
          revert: document.getElementById('an_rev').checked,
          dmOwner: document.getElementById('an_dm').checked,
          threshold: Number(document.getElementById('an_th').value),
          windowSec: Number(document.getElementById('an_win').value),
          punishment: document.getElementById('an_pun').value,
          logChannelId: document.getElementById('an_ch').value || null,
          whitelistIds: document.getElementById('an_uids').value,
          whitelistRoles: readPills('an_roles'),
        },
        antiraid: {
          enabled: document.getElementById('ar_on').checked,
          kickNoAvatar: document.getElementById('ar_noav').checked,
          dmOwner: document.getElementById('ar_dm').checked,
          threshold: Number(document.getElementById('ar_th').value),
          windowSec: Number(document.getElementById('ar_win').value),
          punishment: document.getElementById('ar_pun').value,
          durationMin: Number(document.getElementById('ar_dur').value),
          minAccountAgeDays: Number(document.getElementById('ar_age').value),
          newAccountAction: document.getElementById('ar_ageact').value,
          logChannelId: document.getElementById('ar_ch').value || null,
          whitelistIds: document.getElementById('ar_uids').value,
        },
        filter: {
          enabled: document.getElementById('fl_on').checked,
          scamEnabled: document.getElementById('fl_scam').checked,
          wordsEnabled: document.getElementById('fl_words_on').checked,
          invitesEnabled: document.getElementById('fl_inv').checked,
          linksEnabled: document.getElementById('fl_lnk').checked,
          spamEnabled: document.getElementById('fl_spam').checked,
          capsEnabled: document.getElementById('fl_caps').checked,
          mentionsEnabled: document.getElementById('fl_ment').checked,
          emojisEnabled: document.getElementById('fl_emj').checked,
          ignoreStaff: document.getElementById('fl_igstaff').checked,
          notifyChat: document.getElementById('fl_notice').checked,
          action: document.getElementById('fl_act').value,
          muteMin: Number(document.getElementById('fl_mutemin').value),
          strikeThreshold: Number(document.getElementById('fl_st').value),
          strikeAction: document.getElementById('fl_stact').value,
          spamCount: Number(document.getElementById('fl_scnt').value),
          spamWindowSec: Number(document.getElementById('fl_swin').value),
          capsPercent: Number(document.getElementById('fl_cpct').value),
          mentionsLimit: Number(document.getElementById('fl_mlim').value),
          emojisLimit: Number(document.getElementById('fl_elim').value),
          words: document.getElementById('fl_words').value,
          allowedDomains: document.getElementById('fl_doms').value,
          allowedInvites: document.getElementById('fl_invs').value,
          exemptRoles: readPills('fl_ex_roles'),
          exemptChannels: readPills('fl_ex_chs'),
          exemptUsers: document.getElementById('fl_ex_users').value,
        },
      }
    });
    await refreshData();
    toast('Saved Anti-Nuke, Anti-Raid & Auto-Filters');
    render();
  } catch (e) { toast(e.message, true); }
}

// ── 5. AUDIT LOGS ───────────────────────────────────────────────
function renderLogs() {
  const l = DATA.logs;
  return '<div class="split"><div class="card"><h3>Log Channels</h3>'
    + '<div class="row2">'
    + '<div class="field"><label>Moderation Actions &amp; Security Log</label>' + chSelect('lg_actions', l.logs_actions_channel_id) + '</div>'
    + '<div class="field"><label>Messages Log (Deletes &amp; Edits)</label>' + chSelect('lg_messages', l.logs_messages_channel_id) + '</div>'
    + '<div class="field"><label>Member Roles &amp; Role Changes</label>' + chSelect('lg_roles', l.logs_roles_channel_id) + '</div>'
    + '<div class="field"><label>Server &amp; Channel Changes</label>' + chSelect('lg_server', l.logs_server_channel_id) + '</div>'
    + '<div class="field"><label>Joins &amp; Leaves Log</label>' + chSelect('lg_joins', l.logs_joins_channel_id) + '</div>'
    + '<div class="field"><label>Voice Activity Log</label>' + chSelect('lg_voice', l.logs_voice_channel_id) + '</div>'
    + '</div><button class="btn primary" onclick="saveLogs()">Save Audit Log Settings</button></div>'
    + '<div class="card"><h3>Log Exemptions</h3>'
    + '<div class="field"><label>Ignored Roles in Audit Logs</label>' + rolePills(l.logs_ignored_role_ids, 'lg_roles_ig') + '</div>'
    + '<div class="field"><label>Ignored User IDs (comma separated)</label><input id="lg_users_ig" type="text" value="' + h((l.logs_ignored_user_ids||[]).join(', ')) + '"></div>'
    + '<div class="toggle-row"><div><span>Default for Ignored Users: Log Mod Actions</span><small>When enabled, warn/ban/mute performed by ignored users still shows in Action Logs unless overridden below</small></div><input id="lg_users_show_mod" type="checkbox"' + (l.logs_ignored_users_show_mod_actions?' checked':'') + '></div>'
    + ((l.logs_ignored_users_meta||[]).length
        ? '<div class="field" style="margin-top:10px"><label>Per-User Action Log Setting (warn / ban / mute)</label>'
          + (l.logs_ignored_users_meta||[]).map(u => '<div class="toggle-row"><div><span>' + h(u.tag) + '</span><small><code>' + h(u.id) + '</code> — show their moderator actions in Action Logs</small></div><input class="lg-u-mod" data-uid="' + h(u.id) + '" type="checkbox"' + (u.show_mod_actions?' checked':'') + '></div>').join('')
          + '</div>'
        : '')
    + '<button class="btn primary" onclick="saveLogs()">Save Log Exemptions</button></div></div>';
}
async function saveLogs() {
  try {
    const userModMap = {};
    document.querySelectorAll('.lg-u-mod').forEach(el => {
      if (el.dataset.uid) userModMap[el.dataset.uid] = Boolean(el.checked);
    });
    await apiPost('/api/bot/logs', {
      data: {
        logs_actions_channel_id: document.getElementById('lg_actions').value || null,
        logs_messages_channel_id: document.getElementById('lg_messages').value || null,
        logs_roles_channel_id: document.getElementById('lg_roles').value || null,
        logs_server_channel_id: document.getElementById('lg_server').value || null,
        logs_joins_channel_id: document.getElementById('lg_joins').value || null,
        logs_voice_channel_id: document.getElementById('lg_voice').value || null,
        logs_ignored_role_ids: readPills('lg_roles_ig'),
        logs_ignored_user_ids: document.getElementById('lg_users_ig').value,
        logs_ignored_users_show_mod_actions: document.getElementById('lg_users_show_mod').checked,
        logs_ignored_user_mod_map: userModMap,
      }
    });
    await refreshData();
    toast('Audit log settings saved');
    render();
  } catch (e) { toast(e.message, true); }
}

// ── 6. WELCOME, JOIN ROLES & TEMPLATES ──────────────────────────
function renderWelcome() {
  const w = DATA.welcome;
  const tpl = DATA.templates.find(t => t.key === SELECTED_TPL_KEY) || DATA.templates[0] || null;
  if (tpl) SELECTED_TPL_KEY = tpl.key;

  const tplList = DATA.templates.map(t => '<div class="list-item ' + (tpl?.key===t.key?'selected':'') + '" onclick="SELECTED_TPL_KEY=\\'' + h(t.key) + '\\';render()">'
    + '<div><strong>' + h(t.name) + '</strong><div style="font-size:12px;color:var(--muted)"><code>' + h(t.key) + '</code> · ' + h(t.mode) + '</div></div></div>').join('');

  return '<div class="split"><div>'
    + '<div class="card"><h3>Welcome System</h3>'
    + '<div class="toggle-row"><span>Enable Welcome Messages</span><input id="wl_on" type="checkbox"' + (w.welcome_enabled?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Wait for Discord Onboarding Before Posting</span><input id="wl_onb" type="checkbox"' + (w.welcome_wait_onboarding?' checked':'') + '></div>'
    + '<div class="row3"><div class="field"><label>Welcome Channel</label>' + chSelect('wl_ch', w.welcome_channel_id) + '</div>'
    + '<div class="field"><label>Quick Ping Role</label>' + roleSelect('wl_ping', w.welcome_ping_role_id) + '</div>'
    + '<div class="field"><label>Delete on Leave</label><select id="wl_del"><option value="24h"' + (w.welcome_delete_mode==='24h'?' selected':'') + '>Within 24h</option><option value="7d"' + (w.welcome_delete_mode==='7d'?' selected':'') + '>Within 7d</option><option value="always"' + (w.welcome_delete_mode==='always'?' selected':'') + '>Always</option><option value="off"' + (w.welcome_delete_mode==='off'?' selected':'') + '>Off</option></select></div></div>'
    + '<div class="field"><label>Custom Welcome JSON (Discohook / Components V2 — leave blank for Zuko default)</label><textarea id="wl_json" class="code" placeholder="Paste Discohook JSON or leave empty for default Zuko V2 card...">' + h(w.welcome_custom_json_text) + '</textarea></div>'
    + '<h3>Auto Join Roles</h3>'
    + '<div class="field"><label>Roles Assigned on Join (max 10)</label>' + rolePills(w.join_role_ids, 'wl_joinroles') + '</div>'
    + '<div class="row2"><div class="toggle-row"><span>Include Bots</span><input id="wl_bots" type="checkbox"' + (w.join_roles_include_bots?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Wait Screening</span><input id="wl_scr" type="checkbox"' + (w.join_roles_wait_screening?' checked':'') + '></div></div>'
    + '<div class="btn-row"><button class="btn primary" onclick="saveWelcome()">Save Welcome &amp; Join Roles</button>'
    + '<button class="btn" onclick="testWelcomeNow()">Send Test Welcome</button></div></div></div>'

    + '<div><div class="card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><h3 style="margin:0">JSON Message Templates (' + DATA.templates.length + ')</h3>'
    + '<button class="btn primary" onclick="newTemplate()">+ New Template</button></div>'
    + (tplList || '<p class="sub">No templates saved yet.</p>')
    + (tpl ? '<div style="margin-top:14px;border-top:1px solid var(--border);padding-top:14px">'
      + '<div class="row2"><div class="field"><label>Template Name</label><input id="tp_name" type="text" value="' + h(tpl.name) + '"></div>'
      + '<div class="field"><label>Default Channel</label>' + chSelect('tp_ch', tpl.channelId) + '</div></div>'
      + '<div class="field"><label>JSON / Components V2 Payload</label><textarea id="tp_json" class="code">' + h(tpl.rawJson) + '</textarea></div>'
      + '<div class="btn-row"><button class="btn primary" onclick="saveTemplate(\\'' + h(tpl.key) + '\\')">Save Template</button>'
      + '<button class="btn" onclick="sendTemplateNow(\\'' + h(tpl.key) + '\\')">Post to Channel</button>'
      + '<button class="btn danger" onclick="deleteTemplate(\\'' + h(tpl.key) + '\\')">Delete</button></div></div>' : '')
    + '</div></div></div>';
}

async function saveWelcome() {
  try {
    await apiPost('/api/bot/welcome', {
      data: {
        welcome_enabled: document.getElementById('wl_on').checked,
        welcome_wait_onboarding: document.getElementById('wl_onb').checked,
        welcome_channel_id: document.getElementById('wl_ch').value || null,
        welcome_ping_role_id: document.getElementById('wl_ping').value || null,
        welcome_delete_mode: document.getElementById('wl_del').value,
        welcome_custom_json_text: document.getElementById('wl_json').value,
        join_role_ids: readPills('wl_joinroles'),
        join_roles_include_bots: document.getElementById('wl_bots').checked,
        join_roles_wait_screening: document.getElementById('wl_scr').checked,
      }
    });
    await refreshData();
    toast('Saved welcome & join roles');
    render();
  } catch (e) { toast(e.message, true); }
}
async function testWelcomeNow() {
  try {
    await saveWelcome();
    await apiPost('/api/bot/welcome', { action: 'test', channelId: document.getElementById('wl_ch').value || null });
    toast('Posted test welcome in Discord!');
  } catch (e) { toast(e.message, true); }
}
async function newTemplate() {
  const name = prompt('Enter new template name (e.g. rules, info):');
  if (!name) return;
  try {
    const res = await apiPost('/api/bot/templates', { name, rawJson: '{"embeds":[{"title":"' + name + '","description":"Edit me!"}]}' });
    await refreshData();
    SELECTED_TPL_KEY = res.key;
    toast('Template created');
    render();
  } catch (e) { toast(e.message, true); }
}
async function saveTemplate(key) {
  try {
    await apiPost('/api/bot/templates', {
      key,
      name: document.getElementById('tp_name').value,
      channelId: document.getElementById('tp_ch').value || null,
      rawJson: document.getElementById('tp_json').value,
    });
    await refreshData();
    toast('Template saved');
    render();
  } catch (e) { toast(e.message, true); }
}
async function sendTemplateNow(key) {
  try {
    await saveTemplate(key);
    await apiPost('/api/bot/templates', { action: 'send', key, channelId: document.getElementById('tp_ch').value || null });
    toast('Template posted to Discord!');
  } catch (e) { toast(e.message, true); }
}
async function deleteTemplate(key) {
  if (!confirm('Delete template "' + key + '"?')) return;
  try {
    await apiPost('/api/bot/templates', { action: 'delete', key });
    await refreshData();
    SELECTED_TPL_KEY = DATA.templates[0]?.key || null;
    toast('Template deleted');
    render();
  } catch (e) { toast(e.message, true); }
}

// ── 7. LEVELING & CHANNEL IGNORES ───────────────────────────────
function renderLeveling() {
  const lv = DATA.leveling;
  const roleEntries = Object.entries(lv.level_roles || {}).sort((a,b) => Number(a[0]) - Number(b[0]));
  const rewardsHtml = roleEntries.map(([levelNum, rid], idx) => '<div class="row3" style="margin-bottom:8px;align-items:center">'
    + '<input type="number" class="lv-num" min="1" max="100" value="' + h(levelNum) + '">'
    + '<select class="lv-rid">' + DATA.roles.map(r => '<option value="' + h(r.id) + '"' + (r.id===rid?' selected':'') + '>@' + h(r.name) + '</option>').join('') + '</select>'
    + '<button class="btn danger" onclick="removeLevelReward(\\'' + h(levelNum) + '\\')">Remove</button></div>').join('');

  return '<div class="split"><div class="card"><h3>Text &amp; 5-Minute Voice Leveling</h3>'
    + '<div class="toggle-row"><span>Enable Leveling System</span><input id="lv_on" type="checkbox"' + (lv.enabled?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Enable Voice Leveling</span><input id="lv_vc_on" type="checkbox"' + (lv.voiceEnabled?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Ignore Prefix Commands for XP</span><input id="lv_igcmd" type="checkbox"' + (lv.ignoreCommands?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Pause VC XP While Self-Deafened</span><input id="lv_deaf" type="checkbox"' + (lv.vcIgnoreSelfDeaf?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Require 2+ Humans in VC</span><input id="lv_alone" type="checkbox"' + (lv.vcRequireNonAlone?' checked':'') + '></div>'
    + '<div class="field" style="margin-top:10px"><label>Level-Up Announcement Channel</label>' + chSelect('lv_ch', lv.level_channel_id) + '</div>'
    + '<div class="row2"><div class="field"><label>Chat XP / Message</label><input id="lv_mxp" type="number" min="1" max="1000" value="' + h(lv.msgXp) + '"></div>'
    + '<div class="field"><label>Chat Cooldown (Seconds)</label><input id="lv_cd" type="number" min="0" max="300" value="' + h(lv.cooldown_sec) + '"></div></div>'
    + '<div class="row2"><div class="field"><label>VC XP / Tick</label><input id="lv_vxp" type="number" min="1" max="2000" value="' + h(lv.vcXp) + '"></div>'
    + '<div class="field"><label>VC Interval (Minutes)</label><input id="lv_vmin" type="number" min="1" max="60" value="' + h(lv.vcIntervalMin) + '"></div></div>'
    + '<div class="field"><label>Level-Ignored User IDs</label><input id="lv_igus" type="text" value="' + h((lv.level_ignored_users||[]).join(', ')) + '"></div>'
    + '<button class="btn primary" onclick="saveLeveling()">Save Leveling &amp; Ignores</button></div>'

    + '<div><div class="card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><h3 style="margin:0">Level Role Rewards</h3>'
    + '<button class="btn" onclick="addLevelReward()">+ Add Reward</button></div>'
    + (rewardsHtml || '<p class="sub">No level rewards configured yet.</p>')
    + '<button class="btn primary" style="margin-top:8px" onclick="saveLeveling()">Save Rewards</button></div>'
    + '<div class="card"><h3>Ignored Channels</h3>'
    + '<div class="field"><label>Ignored for Leveling</label>' + chPills(lv.ignored_channels?.leveling || [], 'ig_leveling') + '</div>'
    + '<div class="field"><label>Ignored for Message Stats</label>' + chPills(lv.ignored_channels?.messages || [], 'ig_messages') + '</div>'
    + '<button class="btn primary" onclick="saveLeveling()">Save Ignored Channels</button></div></div></div>';
}

function addLevelReward() {
  DATA.leveling.level_roles ||= {};
  let nextLvl = 5;
  while (DATA.leveling.level_roles[String(nextLvl)]) nextLvl += 5;
  const firstRole = DATA.roles[0]?.id;
  if (!firstRole) return toast('No roles found in server', true);
  DATA.leveling.level_roles[String(nextLvl)] = firstRole;
  render();
}
function removeLevelReward(lvlKey) {
  delete DATA.leveling.level_roles[lvlKey];
  render();
}
async function saveLeveling() {
  const level_roles = {};
  document.querySelectorAll('.lv-num').forEach((el, idx) => {
    const rid = document.querySelectorAll('.lv-rid')[idx].value;
    if (el.value && rid) level_roles[String(el.value)] = rid;
  });
  try {
    await apiPost('/api/bot/leveling', {
      data: {
        enabled: document.getElementById('lv_on').checked,
        voiceEnabled: document.getElementById('lv_vc_on').checked,
        ignoreCommands: document.getElementById('lv_igcmd').checked,
        vcIgnoreSelfDeaf: document.getElementById('lv_deaf').checked,
        vcRequireNonAlone: document.getElementById('lv_alone').checked,
        level_channel_id: document.getElementById('lv_ch').value || null,
        msgXp: Number(document.getElementById('lv_mxp').value),
        cooldown_sec: Number(document.getElementById('lv_cd').value),
        vcXp: Number(document.getElementById('lv_vxp').value),
        vcIntervalMin: Number(document.getElementById('lv_vmin').value),
        level_ignored_users: document.getElementById('lv_igus').value,
        level_roles,
        ignored_channels: {
          leveling: readPills('ig_leveling'),
          messages: readPills('ig_messages'),
        },
      }
    });
    await refreshData();
    toast('Saved leveling & channel ignores');
    render();
  } catch (e) { toast(e.message, true); }
}

// ── 8. TICKETS (FULL 4-SUBTAB SUITE) ─────────────────────────────
function getEditingPanel() {
  const list = DATA.ticketConfig.panels;
  let p = list.find(x => x.id === SELECTED_PANEL_ID);
  if (!p && list.length) { SELECTED_PANEL_ID = list[0].id; p = list[0]; }
  return p;
}

function renderTicketsSection() {
  const subNav = '<div class="subtabs">'
    + '<button class="subtab ' + (TICKET_SUB==='live'?'active':'') + '" onclick="TICKET_SUB=\\'live\\';render()">Live Tickets &amp; Transcripts</button>'
    + '<button class="subtab ' + (TICKET_SUB==='panels'?'active':'') + '" onclick="TICKET_SUB=\\'panels\\';render()">Panel Customizer (' + DATA.ticketConfig.panels.length + '/25)</button>'
    + '<button class="subtab ' + (TICKET_SUB==='multi'?'active':'') + '" onclick="TICKET_SUB=\\'multi\\';render()">Multi-Panels</button>'
    + '<button class="subtab ' + (TICKET_SUB==='settings'?'active':'') + '" onclick="TICKET_SUB=\\'settings\\';render()">Ticket Settings &amp; Automation</button>'
    + '</div>';

  if (TICKET_SUB === 'live') return subNav + renderTicketLive();
  if (TICKET_SUB === 'panels') return subNav + renderTicketPanels();
  if (TICKET_SUB === 'multi') return subNav + renderTicketMulti();
  return subNav + renderTicketSettings();
}

function renderTicketLive() {
  const rows = (DATA.tickets || []).filter(t => {
    if (!TICKET_SEARCH) return true;
    const q = TICKET_SEARCH.toLowerCase();
    return String(t.num).includes(q) || (t.user_tag || '').toLowerCase().includes(q) || (t.panel_name || '').toLowerCase().includes(q) || (t.status || '').includes(q);
  });
  return '<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px">'
    + '<div><h3 style="margin:0">Live &amp; Archived Tickets (' + DATA.tickets.length + ')</h3></div>'
    + '<input type="text" placeholder="Search #num, username, panel..." style="max-width:260px" value="' + h(TICKET_SEARCH) + '" oninput="TICKET_SEARCH=this.value;render()"></div>'
    + '<div style="overflow-x:auto"><table><thead><tr><th>Ticket</th><th>Panel</th><th>Opener</th><th>Status</th><th>Claimed</th><th>Rating</th><th>Actions</th></tr></thead><tbody>'
    + (rows.length ? rows.map(t => '<tr>'
      + '<td><strong>#' + String(t.num).padStart(4,'0') + '</strong></td>'
      + '<td>' + h(t.panel_name) + '</td>'
      + '<td>' + h(t.user_tag) + '</td>'
      + '<td><span class="chip">' + h(t.status) + '</span></td>'
      + '<td>' + (t.claimed_by ? '<code>' + h(t.claimed_by) + '</code>' : '—') + '</td>'
      + '<td>' + (t.rating ? '★'.repeat(t.rating) : '—') + '</td>'
      + '<td class="btn-row">'
      + '<a class="btn" href="' + h(t.transcript_url) + '" target="_blank">Transcript</a>'
      + (t.status==='open' ? '<button class="btn" onclick="ticketAction(\\'' + h(t.id) + '\\',\\'close\\')">Close</button>' : '<button class="btn" onclick="ticketAction(\\'' + h(t.id) + '\\',\\'reopen\\')">Reopen</button>')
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

function renderTicketPanels() {
  const panels = DATA.ticketConfig.panels;
  const p = getEditingPanel();
  const listHtml = panels.map(x => '<div class="list-item ' + (p?.id===x.id?'selected':'') + '" onclick="SELECTED_PANEL_ID=\\'' + h(x.id) + '\\';render()">'
    + '<div><strong>' + h(x.name) + '</strong><div style="font-size:12px;color:var(--muted)"><code>' + h(x.id) + '</code> · ' + h(x.mode) + ' · ' + (x.form_questions?.length||0) + ' Qs</div></div>'
    + '<span class="chip">' + h(x.button_style) + '</span></div>').join('');

  if (!p) {
    return '<div class="card"><h3>No Ticket Panels Yet</h3><p class="sub">Create your first customizable ticket panel (up to 25 per server).</p>'
      + '<button class="btn primary" onclick="createNewPanel()">+ New Ticket Panel</button></div>';
  }

  const qHtml = (p.form_questions || []).map((q, idx) => '<div class="q-box" data-qidx="' + idx + '">'
    + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><strong>Question #' + (idx+1) + '</strong>'
    + '<button class="btn danger" style="padding:4px 9px;font-size:11px" onclick="removeFormQuestion(' + idx + ')">Remove</button></div>'
    + '<div class="row2"><div class="field"><label>Label (max 45 chars)</label><input type="text" class="qf-label" value="' + h(q.label) + '" oninput="updatePanelPreview()"></div>'
    + '<div class="field"><label>Placeholder</label><input type="text" class="qf-ph" value="' + h(q.placeholder) + '"></div></div>'
    + '<div class="row2"><div class="field"><label>Input Size</label><select class="qf-style"><option value="short"' + (q.style==='short'?' selected':'') + '>Short</option><option value="paragraph"' + (q.style==='paragraph'?' selected':'') + '>Paragraph</option></select></div>'
    + '<div class="field"><label>Required?</label><select class="qf-req"><option value="true"' + (q.required!==false?' selected':'') + '>Required</option><option value="false"' + (q.required===false?' selected':'') + '>Optional</option></select></div></div>'
    + '</div>').join('');

  return '<div class="split"><div>'
    + '<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><h3 style="margin:0">Panels (' + panels.length + '/25)</h3><button class="btn primary" onclick="createNewPanel()">+ New Panel</button></div>' + listHtml + '</div>'
    + '<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px"><h3 style="margin:0">Edit: ' + h(p.name) + '</h3>'
    + '<div class="btn-row"><button class="btn" onclick="cloneCurrentPanel()">Clone</button><button class="btn danger" onclick="deleteCurrentPanel()">Delete</button></div></div>'
    + '<div class="row2"><div class="field"><label>Panel Name</label><input id="pf_name" type="text" value="' + h(p.name) + '" oninput="updatePanelPreview()"></div>'
    + '<div class="field"><label>Panel ID</label><input id="pf_id" type="text" value="' + h(p.id) + '" readonly style="opacity:.7"></div></div>'
    + '<div class="field"><label>Short Description</label><input id="pf_desc" type="text" value="' + h(p.description) + '"></div>'
    + '<div class="row3"><div class="field"><label>Mode</label><select id="pf_mode"><option value="channel"' + (p.mode==='channel'?' selected':'') + '>Private Channel</option><option value="thread"' + (p.mode==='thread'?' selected':'') + '>Private Thread</option></select></div>'
    + '<div class="field"><label>Channel Naming Format</label><input id="pf_naming" type="text" value="' + h(p.naming_format) + '"><div class="vars-help"><span>{padded_count}</span><span>{username}</span><span>{panel}</span></div></div>'
    + '<div class="field"><label>Max Open / User</label><input id="pf_maxopen" type="number" min="1" max="10" value="' + h(p.max_open_per_user) + '"></div></div>'
    + '<div class="row3"><div class="field"><label>Open Category</label>' + catSelect('pf_cat', p.category_id, 'None') + '</div>'
    + '<div class="field"><label>Overflow Category</label>' + catSelect('pf_ocat', p.overflow_category_id, 'None') + '</div>'
    + '<div class="field"><label>Closed Category</label>' + catSelect('pf_ccat', p.closed_category_id, 'Use Global') + '</div></div>'
    + '<div class="field"><label>Thread Parent Channel (if mode = Private Thread)</label>' + chSelect('pf_threadch', p.thread_parent_channel_id, 'Same channel as panel') + '</div>'
    + '<h3>Panel Card &amp; Button</h3>'
    + '<div class="row3"><div class="field"><label>Button Label</label><input id="pf_blabel" type="text" value="' + h(p.button_label) + '" oninput="updatePanelPreview()"></div>'
    + '<div class="field"><label>Button Style</label><select id="pf_bstyle" onchange="updatePanelPreview()"><option value="Secondary"' + (p.button_style==='Secondary'?' selected':'') + '>Secondary</option><option value="Primary"' + (p.button_style==='Primary'?' selected':'') + '>Primary</option><option value="Success"' + (p.button_style==='Success'?' selected':'') + '>Success</option><option value="Danger"' + (p.button_style==='Danger'?' selected':'') + '>Danger</option></select></div>'
    + '<div class="field"><label>Emoji</label><input id="pf_emoji" type="text" value="' + h(p.emoji) + '" oninput="updatePanelPreview()"></div></div>'
    + '<div class="row2"><div class="field"><label>Card Title</label><input id="pf_ptitle" type="text" value="' + h(p.panel_title) + '" oninput="updatePanelPreview()"></div>'
    + '<div class="field"><label>Accent Color Hex</label><input id="pf_pcolor" type="text" placeholder="' + h(DATA.appearance.embed_color) + '" value="' + h(p.panel_color) + '" oninput="updatePanelPreview()"></div></div>'
    + '<div class="field"><label>Card Subtitle</label><input id="pf_psub" type="text" value="' + h(p.panel_subtitle) + '" oninput="updatePanelPreview()"></div>'
    + '<div class="field"><label>Card Body</label><textarea id="pf_pbody" oninput="updatePanelPreview()">' + h(p.panel_body) + '</textarea></div>'
    + '<div class="row2"><div class="field"><label>Card Footer</label><input id="pf_pfoot" type="text" value="' + h(p.panel_footer) + '" oninput="updatePanelPreview()"></div>'
    + '<div class="field"><label>Panel Banner Image URL</label><input id="pf_pimg" type="url" value="' + h(p.panel_image_url) + '" oninput="updatePanelPreview()"></div></div>'
    + '<h3>Ticket Welcome Card</h3>'
    + '<div class="field"><label>Welcome Title</label><input id="pf_wtitle" type="text" value="' + h(p.welcome_title) + '" oninput="updatePanelPreview()"><div class="vars-help"><span>{padded_count}</span><span>{panel}</span><span>{user}</span></div></div>'
    + '<div class="field"><label>Welcome Message</label><textarea id="pf_wbody" oninput="updatePanelPreview()">' + h(p.welcome_body) + '</textarea><div class="vars-help"><span>{user}</span><span>{tag}</span><span>{panel}</span><span>{server}</span></div></div>'
    + '<div class="field"><label>Welcome Image URL</label><input id="pf_wimg" type="url" value="' + h(p.welcome_image_url) + '" oninput="updatePanelPreview()"></div>'
    + '<h3>Roles</h3>'
    + '<div class="field"><label>Support Team Roles</label>' + rolePills(p.support_role_ids, 'pills_support') + '</div>'
    + '<div class="field"><label>Ping Roles When Opened</label>' + rolePills(p.ping_role_ids, 'pills_ping') + '</div>'
    + '<div class="field"><label>Required Roles (user needs at least 1; empty = everyone)</label>' + rolePills(p.required_role_ids, 'pills_req') + '</div>'
    + '<div class="field"><label>Blacklisted Roles</label>' + rolePills(p.blacklisted_role_ids, 'pills_bl') + '</div>'
    + '<div class="toggle-row"><span>Ping Ticket Creator Inside Ticket</span><input id="pf_pingcreator" type="checkbox"' + (p.ping_creator!==false?' checked':'') + '></div>'
    + '<h3>Ticket Creator Channel Permissions</h3>'
    + '<div class="row2">'
    + '<div class="toggle-row"><span>Send Messages</span><input id="cp_send_messages" type="checkbox"' + (p.creator_permissions?.send_messages!==false?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Read Message History</span><input id="cp_read_message_history" type="checkbox"' + (p.creator_permissions?.read_message_history!==false?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Attach Files</span><input id="cp_attach_files" type="checkbox"' + (p.creator_permissions?.attach_files!==false?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Embed Links</span><input id="cp_embed_links" type="checkbox"' + (p.creator_permissions?.embed_links!==false?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Use External Emojis</span><input id="cp_use_external_emojis" type="checkbox"' + (p.creator_permissions?.use_external_emojis!==false?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Use External Stickers</span><input id="cp_use_external_stickers" type="checkbox"' + (p.creator_permissions?.use_external_stickers!==false?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Add Reactions</span><input id="cp_add_reactions" type="checkbox"' + (p.creator_permissions?.add_reactions!==false?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Manage Messages</span><input id="cp_manage_messages" type="checkbox"' + (p.creator_permissions?.manage_messages?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Mention Everyone</span><input id="cp_mention_everyone" type="checkbox"' + (p.creator_permissions?.mention_everyone?' checked':'') + '></div>'
    + '</div>'
    + '<div style="display:flex;justify-content:space-between;align-items:center;margin:14px 0 8px"><h3 style="margin:0">Form Questions (' + (p.form_questions?.length||0) + '/5)</h3>'
    + ((p.form_questions?.length||0)<5 ? '<button class="btn" onclick="addFormQuestion()">+ Add Question</button>' : '') + '</div>'
    + (qHtml || '<p class="sub">No modal questions — ticket opens on 1 click.</p>')
    + '<button class="btn primary" onclick="saveCurrentPanel()">Save Panel Changes</button></div></div>'
    + '<div style="position:sticky;top:84px"><div class="card"><h3>Live Discord Panel Preview</h3>'
    + '<div class="dc-wrap"><div class="dc-bot"><span>Zuko</span><span class="dc-app">APP</span></div>'
    + '<div class="dc-v2" id="dcPreviewBox"><div class="dc-title" id="pvTitle"></div><div class="dc-sub" id="pvSub"></div><div class="dc-body" id="pvBody"></div><img class="dc-img" id="pvImg" alt="Panel banner"><div class="dc-footer" id="pvFoot"></div><button class="dc-btn" id="pvBtn"></button></div></div></div>'
    + '<div class="card"><h3>Live Ticket Welcome Card Preview</h3>'
    + '<div class="dc-wrap"><div class="dc-bot"><span>Zuko</span><span class="dc-app">APP</span></div>'
    + '<div class="dc-v2" id="dcWelcomePreviewBox">'
    + '<div class="dc-title" id="wvTitle"></div>'
    + '<div class="dc-body" id="wvBody" style="margin-top:8px"></div>'
    + '<div class="dc-sep"></div>'
    + '<div class="dc-body" id="wvMeta" style="margin:0"></div>'
    + '<div id="wvQaWrap" style="display:none"><div class="dc-sep"></div><div class="dc-body" id="wvQa" style="margin:0"></div></div>'
    + '<img class="dc-img" id="wvImg" alt="Welcome banner">'
    + '<div class="dc-footer" id="wvFoot"></div>'
    + '<div id="wvBtns" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px"></div>'
    + '</div></div></div>'
    + '<div class="card"><h3>Deploy Live to Discord</h3><div class="field"><label>Target Channel</label>' + chSelect('deploy_ch', p.posted_channel_id, 'Pick a channel...') + '</div>'
    + '<button class="btn primary" style="width:100%;justify-content:center" onclick="deployCurrentPanel()">Post / Update Live Panel</button></div></div></div>';
}

function resolveSlotEmoji(slot) {
  return (DATA.appearance?.emojis?.[slot] || DATA.appearance?.portal_defaults?.[slot] || '').trim();
}
function renderEmojiHtml(raw) {
  let val = String(raw || '').trim();
  if (!val) return '';
  if (/^[a-zA-Z0-9_]+$/.test(val)) {
    val = resolveSlotEmoji(val);
    if (!val) return '';
  }
  const m = val.match(/^<(a?):([a-zA-Z0-9_~-]+):(\\d{15,22})>$/);
  if (m) {
    const ext = m[1] === 'a' ? 'gif' : 'webp';
    const src = 'https://cdn.discordapp.com/emojis/' + m[3] + '.' + ext + '?size=44&quality=lossless';
    return '<img class="dc-em" src="' + src + '" alt=":' + h(m[2]) + ':" onerror="this.remove()">';
  }
  return h(val);
}
function renderDiscordRich(raw) {
  let s = h(raw || '');
  s = s.replace(/&lt;(a?):([a-zA-Z0-9_~-]+):(\\d{15,22})&gt;/g, (_, a, n, id) => {
    const ext = a === 'a' ? 'gif' : 'webp';
    return '<img class="dc-em" src="https://cdn.discordapp.com/emojis/' + id + '.' + ext + '?size=44&quality=lossless" alt=":' + n + ':" onerror="this.remove()">';
  });
  s = s.replace(/\\x60([^\\x60\\n]+)\\x60/g, '<code class="dc-code">$1</code>');
  s = s.replace(/\\*\\*([^*\\n]+)\\*\\*/g, '<strong>$1</strong>');
  s = s.replace(/\\*([^*\\n]+)\\*/g, '<em>$1</em>');
  return s;
}
function formatPreviewVars(raw, panelName) {
  const uname = (DATA.auth?.userTag || 'user').split('#')[0];
  return renderDiscordRich(raw)
    .replace(/\\{user\\}/gi, '<span class="dc-mention">@' + h(uname) + '</span>')
    .replace(/\\{username\\}/gi, h(uname.toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'user'))
    .replace(/\\{tag\\}/gi, h(DATA.auth?.userTag || 'Zky#0'))
    .replace(/\\{userid\\}/gi, h(DATA.auth?.uid || '1234567890'))
    .replace(/\\{server\\}/gi, h(DATA.guild?.name || 'Server'))
    .replace(/\\{panel\\}/gi, h(panelName || 'Support'))
    .replace(/\\{padded_count\\}/gi, '0001')
    .replace(/\\{count\\}/gi, '1')
    .replace(/\\{channel\\}/gi, '<span class="dc-mention">#ticket-0001</span>');
}
function updatePanelPreview() {
  const box = document.getElementById('dcPreviewBox');
  if (!box) return;
  const col = (document.getElementById('pf_pcolor')?.value || '').trim() || DATA.appearance.embed_color;
  const borderHex = /^#?[0-9a-f]{6}$/i.test(col) ? (col.startsWith('#') ? col : '#' + col) : '#18191c';
  box.style.borderLeftColor = borderHex;

  const panelName = document.getElementById('pf_name')?.value || 'Support';
  const emRaw = (document.getElementById('pf_emoji')?.value || '').trim();
  const emHtml = renderEmojiHtml(emRaw);
  const mailHtml = renderEmojiHtml('modMail');
  const sparkleHtml = renderEmojiHtml('sparkle');
  const checkHtml = renderEmojiHtml('check');
  const lockHtml = renderEmojiHtml('modLock');

  const title = (document.getElementById('pf_ptitle')?.value || panelName || 'support');
  const titleLead = emHtml || mailHtml;
  document.getElementById('pvTitle').innerHTML = (titleLead ? titleLead + '&nbsp;&nbsp;' : '') + renderDiscordRich(title);

  const sub = document.getElementById('pf_psub')?.value || '';
  document.getElementById('pvSub').style.display = sub ? 'block' : 'none';
  document.getElementById('pvSub').innerHTML = renderDiscordRich(sub);
  document.getElementById('pvBody').innerHTML = renderDiscordRich(document.getElementById('pf_pbody')?.value || '');

  const pImgEl = document.getElementById('pvImg');
  const pImgUrl = (document.getElementById('pf_pimg')?.value || '').trim();
  if (pImgEl) {
    if (pImgUrl.startsWith('http://') || pImgUrl.startsWith('https://')) { pImgEl.src = pImgUrl; pImgEl.style.display = 'block'; }
    else { pImgEl.style.display = 'none'; }
  }

  const foot = document.getElementById('pf_pfoot')?.value || '';
  document.getElementById('pvFoot').style.display = foot ? 'block' : 'none';
  document.getElementById('pvFoot').innerHTML = renderDiscordRich(foot);

  const b = document.getElementById('pvBtn');
  const bLabel = h(document.getElementById('pf_blabel')?.value || 'Open Ticket');
  b.innerHTML = (emHtml ? emHtml : '') + '<span>' + bLabel + '</span>';
  b.className = 'dc-btn ' + (document.getElementById('pf_bstyle')?.value || 'Secondary');

  // Welcome Card Preview
  const wBox = document.getElementById('dcWelcomePreviewBox');
  if (wBox) {
    wBox.style.borderLeftColor = borderHex;
    const wTitleRaw = document.getElementById('pf_wtitle')?.value || 'ticket #{padded_count}  ·  {panel}';
    const wBodyRaw = document.getElementById('pf_wbody')?.value || 'welcome {user} — staff will assist you shortly.';
    document.getElementById('wvTitle').innerHTML = (mailHtml ? mailHtml + '&nbsp;&nbsp;' : '') + formatPreviewVars(wTitleRaw, panelName);
    document.getElementById('wvBody').innerHTML = formatPreviewVars(wBodyRaw, panelName);
    document.getElementById('wvMeta').innerHTML = (sparkleHtml ? sparkleHtml + '&nbsp;&nbsp;' : '') + '<strong>status</strong> &nbsp;·&nbsp; <code class="dc-code">open</code>';

    const qLabels = [...document.querySelectorAll('.qf-label')].map(el => el.value.trim()).filter(Boolean);
    const qaWrap = document.getElementById('wvQaWrap');
    const qaEl = document.getElementById('wvQa');
    if (qaWrap && qaEl) {
      if (qLabels.length) {
        qaWrap.style.display = 'block';
        qaEl.innerHTML = qLabels.map(lbl => '<strong>' + h(lbl) + '</strong><span class="dc-quote">example answer...</span>').join('<div style="height:6px"></div>');
      } else {
        qaWrap.style.display = 'none';
      }
    }

    const wImgEl = document.getElementById('wvImg');
    const wImgUrl = (document.getElementById('pf_wimg')?.value || '').trim();
    if (wImgEl) {
      if (wImgUrl.startsWith('http://') || wImgUrl.startsWith('https://')) { wImgEl.src = wImgUrl; wImgEl.style.display = 'block'; }
      else { wImgEl.style.display = 'none'; }
    }

    document.getElementById('wvFoot').textContent = 'ticket #0001  ·  opened just now';
    document.getElementById('wvBtns').innerHTML =
      '<button class="dc-btn Primary" type="button">' + (checkHtml || '') + '<span>Claim</span></button>'
      + '<button class="dc-btn Danger" type="button">' + (lockHtml || '') + '<span>Close</span></button>';
  }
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
    required_role_ids: readPills('pills_req'),
    blacklisted_role_ids: readPills('pills_bl'),
    ping_creator: document.getElementById('pf_pingcreator').checked,
    creator_permissions: {
      send_messages: document.getElementById('cp_send_messages').checked,
      read_message_history: document.getElementById('cp_read_message_history').checked,
      attach_files: document.getElementById('cp_attach_files').checked,
      embed_links: document.getElementById('cp_embed_links').checked,
      use_external_emojis: document.getElementById('cp_use_external_emojis').checked,
      use_external_stickers: document.getElementById('cp_use_external_stickers').checked,
      add_reactions: document.getElementById('cp_add_reactions').checked,
      manage_messages: document.getElementById('cp_manage_messages').checked,
      mention_everyone: document.getElementById('cp_mention_everyone').checked,
    },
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
  const name = prompt('Enter new ticket panel name (e.g. Partnerships, Billing):');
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
    toast('Saved panel');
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
  if (!chId) return toast('Pick a Discord channel first', true);
  try {
    const saved = await apiPost('/api/panels/save', { panel: collectPanelForm() });
    await apiPost('/api/panels/deploy', { panelId: saved.panel.id, channelId: chId });
    await refreshData();
    toast('Panel posted to Discord!');
    render();
  } catch (e) { toast(e.message, true); }
}

function renderTicketMulti() {
  const multis = DATA.ticketConfig.multipanels;
  let m = multis.find(x => x.id === SELECTED_MULTI_ID);
  if (!m && multis.length) { SELECTED_MULTI_ID = multis[0].id; m = multis[0]; }
  const listHtml = multis.map(x => '<div class="list-item ' + (m?.id===x.id?'selected':'') + '" onclick="SELECTED_MULTI_ID=\\'' + h(x.id) + '\\';render()">'
    + '<div><strong>' + h(x.name) + '</strong><div style="font-size:12px;color:var(--muted)"><code>' + h(x.id) + '</code> · ' + h(x.layout) + ' · ' + (x.panel_ids?.length||0) + ' panels</div></div></div>').join('');

  if (!m) {
    return '<div class="card"><h3>Multi-Panels</h3><p class="sub">Combine multiple ticket panels into one Buttons or Dropdown card.</p>'
      + '<button class="btn primary" onclick="createMultiPanel()">+ New Multi-Panel</button></div>';
  }
  const panelPills = '<div class="pills" id="mp_panels">' + DATA.ticketConfig.panels.map(p => {
    const on = (m.panel_ids || []).includes(p.id);
    return '<div class="pill ' + (on?'on':'') + '" data-id="' + h(p.id) + '" onclick="this.classList.toggle(\\'on\\');updateMultiPanelPreview()">' + h(p.name) + '</div>';
  }).join('') + '</div>';

  return '<div class="split"><div><div class="card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><h3 style="margin:0">Multi-Panels</h3><button class="btn primary" onclick="createMultiPanel()">+ New Multi-Panel</button></div>' + listHtml + '</div>'
    + '<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px"><h3 style="margin:0">Edit: ' + h(m.name) + '</h3>'
    + '<button class="btn danger" onclick="deleteMultiPanel(\\'' + h(m.id) + '\\')">Delete</button></div>'
    + '<div class="row2"><div class="field"><label>Name</label><input id="mp_name" type="text" value="' + h(m.name) + '" oninput="updateMultiPanelPreview()"></div>'
    + '<div class="field"><label>Style</label><select id="mp_layout" onchange="updateMultiPanelPreview()"><option value="buttons"' + (m.layout==='buttons'?' selected':'') + '>Buttons Grid</option><option value="select"' + (m.layout==='select'?' selected':'') + '>Dropdown Menu</option></select></div></div>'
    + '<div class="field"><label>Child Panels Included</label>' + panelPills + '</div>'
    + '<div class="row2"><div class="field"><label>Title</label><input id="mp_title" type="text" value="' + h(m.title) + '" oninput="updateMultiPanelPreview()"></div>'
    + '<div class="field"><label>Color Hex</label><input id="mp_color" type="text" placeholder="' + h(DATA.appearance.embed_color) + '" value="' + h(m.panel_color) + '" oninput="updateMultiPanelPreview()"></div></div>'
    + '<div class="field"><label>Subtitle</label><input id="mp_sub" type="text" value="' + h(m.subtitle) + '" oninput="updateMultiPanelPreview()"></div>'
    + '<div class="field"><label>Body</label><textarea id="mp_body" oninput="updateMultiPanelPreview()">' + h(m.body) + '</textarea></div>'
    + '<div class="row2"><div class="field"><label>Dropdown Placeholder</label><input id="mp_ph" type="text" value="' + h(m.placeholder) + '" oninput="updateMultiPanelPreview()"></div>'
    + '<div class="field"><label>Footer</label><input id="mp_foot" type="text" value="' + h(m.footer) + '" oninput="updateMultiPanelPreview()"></div></div>'
    + '<div class="field"><label>Banner URL</label><input id="mp_img" type="url" value="' + h(m.image_url) + '" oninput="updateMultiPanelPreview()"></div>'
    + '<button class="btn primary" onclick="saveMultiPanel()">Save Multi-Panel</button></div></div>'
    + '<div style="position:sticky;top:84px"><div class="card"><h3>Live Multi-Panel Preview</h3>'
    + '<div class="dc-wrap"><div class="dc-bot"><span>Zuko</span><span class="dc-app">APP</span></div>'
    + '<div class="dc-v2" id="dcMultiPreviewBox"><div class="dc-title" id="mpvTitle"></div><div class="dc-sub" id="mpvSub"></div><div class="dc-body" id="mpvBody"></div><img class="dc-img" id="mpvImg" alt="Multi-panel banner"><div class="dc-footer" id="mpvFoot"></div><div id="mpvControls"></div></div></div></div>'
    + '<div class="card"><h3>Deploy Multi-Panel</h3><div class="field"><label>Target Channel</label>' + chSelect('mp_deploy_ch', m.posted_channel_id, 'Pick channel...') + '</div>'
    + '<button class="btn primary" style="width:100%;justify-content:center" onclick="deployCurrentMultiPanel()">Post / Update Multi-Panel</button></div></div></div>';
}

function updateMultiPanelPreview() {
  const box = document.getElementById('dcMultiPreviewBox');
  if (!box) return;
  const col = (document.getElementById('mp_color')?.value || '').trim() || DATA.appearance.embed_color;
  box.style.borderLeftColor = /^#?[0-9a-f]{6}$/i.test(col) ? (col.startsWith('#') ? col : '#' + col) : '#18191c';

  const mailHtml = renderEmojiHtml('modMail');
  const title = document.getElementById('mp_title')?.value || document.getElementById('mp_name')?.value || 'support center';
  document.getElementById('mpvTitle').innerHTML = (mailHtml ? mailHtml + '&nbsp;&nbsp;' : '') + renderDiscordRich(title);

  const sub = document.getElementById('mp_sub')?.value || '';
  document.getElementById('mpvSub').style.display = sub ? 'block' : 'none';
  document.getElementById('mpvSub').innerHTML = renderDiscordRich(sub);

  document.getElementById('mpvBody').innerHTML = renderDiscordRich(document.getElementById('mp_body')?.value || 'select a category below to open a ticket.');

  const imgEl = document.getElementById('mpvImg');
  const imgUrl = (document.getElementById('mp_img')?.value || '').trim();
  if (imgEl) {
    if (imgUrl.startsWith('http://') || imgUrl.startsWith('https://')) { imgEl.src = imgUrl; imgEl.style.display = 'block'; }
    else { imgEl.style.display = 'none'; }
  }

  const foot = document.getElementById('mp_foot')?.value || '';
  document.getElementById('mpvFoot').style.display = foot ? 'block' : 'none';
  document.getElementById('mpvFoot').innerHTML = renderDiscordRich(foot);

  const selectedIds = readPills('mp_panels');
  const childPanels = selectedIds
    .map(pid => (DATA.ticketConfig?.panels || []).find(p => p.id === pid))
    .filter(Boolean)
    .slice(0, 25);

  const ctrlEl = document.getElementById('mpvControls');
  const layout = document.getElementById('mp_layout')?.value || 'buttons';
  if (!ctrlEl) return;

  if (!childPanels.length) {
    ctrlEl.innerHTML = '<div style="margin-top:8px;font-size:12px;color:#949ba4">Select at least 1 child panel to preview ' + (layout === 'select' ? 'dropdown options' : 'buttons') + '.</div>';
    return;
  }

  if (layout === 'select') {
    const ph = document.getElementById('mp_ph')?.value || 'Choose a ticket category...';
    const optsHtml = childPanels.map(p => {
      const em = renderEmojiHtml(p.emoji);
      const desc = p.description || ('Open a ' + p.name + ' ticket');
      return '<div class="dc-select-opt">' + (em || '') + '<div><strong>' + h(p.button_label || p.name) + '</strong><small>' + h(desc) + '</small></div></div>';
    }).join('');
    ctrlEl.innerHTML = '<div class="dc-select-box"><div class="dc-select-head"><span>' + h(ph) + '</span><span>▾</span></div>' + optsHtml + '</div>';
  } else {
    let rowsHtml = '';
    for (let i = 0; i < childPanels.length; i += 5) {
      const chunk = childPanels.slice(i, i + 5);
      rowsHtml += '<div class="dc-btn-row">' + chunk.map(p => {
        const em = renderEmojiHtml(p.emoji);
        const st = ['Primary', 'Secondary', 'Success', 'Danger'].includes(p.button_style) ? p.button_style : 'Secondary';
        return '<button class="dc-btn ' + st + '" type="button">' + (em || '') + '<span>' + h(p.button_label || p.name) + '</span></button>';
      }).join('') + '</div>';
    }
    ctrlEl.innerHTML = rowsHtml;
  }
}

async function createMultiPanel() {
  const name = prompt('Enter Multi-Panel name:');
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
  if (!confirm('Delete multi-panel?')) return;
  try {
    await apiPost('/api/multipanels/delete', { multiId: id });
    await refreshData();
    SELECTED_MULTI_ID = DATA.ticketConfig.multipanels[0]?.id || null;
    toast('Deleted');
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
    toast('Multi-Panel posted!');
    render();
  } catch (e) { toast(e.message, true); }
}

function renderTicketSettings() {
  const t = DATA.ticketConfig;
  return '<div class="split"><div class="card"><h3>Global Ticket Settings &amp; Automation</h3>'
    + '<div class="toggle-row"><span>Ticket System Enabled</span><input id="st_enabled" type="checkbox"' + (t.enabled?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Require Close Reason Modal</span><input id="st_reqreason" type="checkbox"' + (t.require_close_reason?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Two-Step Close Confirmation</span><input id="st_confirm" type="checkbox"' + (t.confirm_close?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>DM Ticket Opener on Close</span><input id="st_dmonclose" type="checkbox"' + (t.dm_on_close?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Include Web Transcript Button in DM</span><input id="st_dmbtn" type="checkbox"' + (t.dm_transcript_button?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Enable 1–5★ Support Feedback Ratings</span><input id="st_feedback" type="checkbox"' + (t.enable_feedback?' checked':'') + '></div>'
    + '<div class="toggle-row"><span>Auto-Close Ticket When Opener Leaves</span><input id="st_onleave" type="checkbox"' + (t.close_on_leave?' checked':'') + '></div>'
    + '<div class="row2" style="margin-top:10px"><div class="field"><label>Transcript Log Channel</label>' + chSelect('st_trch', t.transcript_channel_id) + '</div>'
    + '<div class="field"><label>Closed Archive Category</label>' + catSelect('st_ccat', t.default_closed_category_id, 'Keep in same category') + '</div></div>'
    + '<div class="row3"><div class="field"><label>Close Behavior</label><select id="st_closemode"><option value="archive"' + (t.close_mode==='archive'?' selected':'') + '>Archive</option><option value="delete"' + (t.close_mode==='delete'?' selected':'') + '>Auto-Delete (5s)</option></select></div>'
    + '<div class="field"><label>Global Max Open / User</label><input id="st_maxopen" type="number" min="1" max="20" value="' + h(t.global_max_open) + '"></div>'
    + '<div class="field"><label>Auto-Close Hours (0=Off)</label><input id="st_autoclose" type="number" min="0" max="720" value="' + h(t.auto_close_hours) + '"></div></div>'
    + '<button class="btn primary" onclick="saveTicketSettings()">Save Ticket Settings</button></div>'
    + '<div class="card"><h3>Global Ticket Roles</h3>'
    + '<div class="field"><label>Global Support Team Roles</label>' + rolePills(t.global_support_role_ids, 'st_pills_sup') + '</div>'
    + '<div class="field"><label>Global Required Roles (empty = everyone)</label>' + rolePills(t.global_required_role_ids, 'st_pills_req') + '</div>'
    + '<div class="field"><label>Global Blacklisted Roles</label>' + rolePills(t.global_blacklisted_role_ids, 'st_pills_bl') + '</div>'
    + '</div></div>';
}
async function saveTicketSettings() {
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
        global_required_role_ids: readPills('st_pills_req'),
        global_blacklisted_role_ids: readPills('st_pills_bl'),
      }
    });
    await refreshData();
    toast('Ticket settings saved');
    render();
  } catch (e) { toast(e.message, true); }
}

function initShell() {
  const iw = document.getElementById('guildIconWrap');
  if (DATA.guild.icon) iw.innerHTML = '<img src="' + h(DATA.guild.icon) + '">';
  else iw.innerHTML = '<div class="g-fallback">' + h(DATA.guild.name.slice(0,2).toUpperCase()) + '</div>';
  document.getElementById('guildTitle').textContent = DATA.guild.name;
  const auth = DATA.auth || {};
  const badge = document.getElementById('authBadge');
  if (badge) {
    badge.textContent = auth.userTag
      ? '@' + auth.userTag + (auth.mode === 'oauth' ? ' · Discord Verified' : ' · Personal Link')
      : 'Authenticated';
  }
  if (auth.mode === 'oauth') {
    const sl = document.getElementById('serversLink');
    const ll = document.getElementById('logoutLink');
    if (sl) sl.style.display = 'inline-flex';
    if (ll) ll.style.display = 'inline-flex';
  }
}

function render() {
  document.querySelectorAll('.nav-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.sec === SECTION);
  });
  const meta = SECTION_META[SECTION] || SECTION_META.overview;
  document.getElementById('pageTitle').textContent = meta[0];
  document.getElementById('pageSub').textContent = meta[1];

  const root = document.getElementById('app');
  if (SECTION === 'overview') root.innerHTML = renderOverview();
  else if (SECTION === 'appearance') root.innerHTML = renderAppearance();
  else if (SECTION === 'tickets') {
    root.innerHTML = renderTicketsSection();
    if (TICKET_SUB === 'panels') updatePanelPreview();
    else if (TICKET_SUB === 'multi') updateMultiPanelPreview();
  }
  else if (SECTION === 'welcome') root.innerHTML = renderWelcome();
  else if (SECTION === 'leveling') root.innerHTML = renderLeveling();
  else if (SECTION === 'moderation') root.innerHTML = renderModeration();
  else if (SECTION === 'security') root.innerHTML = renderSecurity();
  else root.innerHTML = renderLogs();
}

initShell();
render();
</script>
</body>
</html>`;
}

module.exports = {
  renderFullDashboardHtml,
};
