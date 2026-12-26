'use strict';

const http = require('http');
const { URL } = require('url');
const { ChannelType } = require('discord.js');
const DB = require('../../db');
const { EMOJIS } = require('../constants');
const { logInfo, logWarn, logError } = require('../logger');
const { getEmbedColor, formatHexColor, isOwner, isOwnerOrAdmin } = require('../utils');
const {
  getTicketConfig, saveTicketConfig, normalizePanel, normalizeMultiPanel,
  deployTicketPanel, deployMultiPanel, finalizeCloseTicket, reopenTicket,
  deleteTicket, captureTicketTranscript, renderStandaloneTranscriptHtml,
} = require('./tickets');
const {
  setActiveBoundPort, getTicketWebPort, resolvePublicBaseUrl,
  getDiscordClientSecret, isOAuthConfigured, getOAuthRedirectUri,
  verifyDashboardToken, signSessionCookie, getSessionFromRequest,
  verifyOAuthState, buildOAuthAuthorizeUrl,
  verifyTranscriptSig, signTranscriptUrl,
} = require('./ticketLinks');
const { buildFullBotPayload, handleDashboardApiPost } = require('./dashboardApi');
const { renderFullDashboardHtml } = require('./dashboardUi');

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

function sendHtml(res, status, html, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(html);
}

function redirect(res, location, extraHeaders = {}) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', ...extraHeaders });
  res.end();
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

async function resolveGuildMemberLive(guild, userId) {
  if (!guild || !userId) return null;
  let member = guild.members?.cache?.get(userId) || null;
  if (!member && typeof guild.members?.fetch === 'function') {
    member = await guild.members.fetch(userId).catch(() => null);
  }
  return member;
}

/**
 * Authorizes every dashboard page & API call against a real Discord user ID
 * (via Discord OAuth2 cookie or short-lived user-bound personal token) AND checks
 * their live server Admin/Owner permissions inside the Discord guild.
 */
async function authorizeDashboardActor(req, client, guildId, query = {}, body = {}) {
  if (!guildId) return { ok: false, status: 400, error: 'Missing guild ID' };
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return { ok: false, status: 404, error: 'Server not found' };
  const cfg = DB.getConfig(guildId);

  let mode = null;
  let uid = null;
  let userTag = null;

  const session = getSessionFromRequest(req);
  if (session?.id) {
    mode = 'oauth';
    uid = session.id;
    userTag = session.username || session.id;
  } else if (!isOAuthConfigured() && process.env.REQUIRE_DISCORD_OAUTH !== 'true') {
    const qUid = String(query.uid || body.uid || '').trim();
    const exp = query.exp || body.exp;
    const sig = query.sig || body.sig;
    if (verifyDashboardToken(guildId, qUid, exp, sig)) {
      mode = 'token';
      uid = qUid;
    }
  }

  if (!uid) {
    return { ok: false, status: 401, needsOAuth: isOAuthConfigured(), error: 'Discord authorization required' };
  }

  const member = await resolveGuildMemberLive(guild, uid);
  const strictOwner = isOwner(uid) || (guild.ownerId && uid === guild.ownerId);
  const allowed = strictOwner || (member ? isOwnerOrAdmin(member, cfg) : false);

  if (!allowed) {
    return { ok: false, status: 403, error: 'Your Discord account does not have Admin or Owner permission in this server.' };
  }

  if (!userTag) {
    userTag = member?.user?.tag || member?.user?.username || uid;
  }

  return {
    ok: true,
    mode,
    guild,
    uid,
    userTag,
    isBotOwner: isOwner(uid),
    isStrictOwner: strictOwner,
  };
}

function buildGuildPayload(client, guildId, authCtx = null) {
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

  const botData = buildFullBotPayload(client, guildId) || {};

  return {
    guild: {
      id: guild.id,
      name: guild.name,
      icon: guild.iconURL({ extension: 'png', size: 128 }) || null,
      memberCount: guild.memberCount || 0,
      defaultColor: formatHexColor(getEmbedColor(cfg)),
    },
    auth: authCtx ? {
      mode: authCtx.mode,
      uid: authCtx.uid,
      userTag: authCtx.userTag,
      isBotOwner: Boolean(authCtx.isBotOwner),
      isStrictOwner: Boolean(authCtx.isStrictOwner),
    } : null,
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
    ...botData,
  };
}

async function renderLandingHtml(req, client) {
  const oauthReady = isOAuthConfigured();
  const session = getSessionFromRequest(req);
  const redirectUri = getOAuthRedirectUri();

  let contentHtml = '';
  if (session?.id) {
    const allowedGuilds = [];
    for (const g of client.guilds.cache.values()) {
      const member = await resolveGuildMemberLive(g, session.id);
      const cfg = DB.getConfig(g.id);
      if (isOwner(session.id) || session.id === g.ownerId || (member && isOwnerOrAdmin(member, cfg))) {
        allowedGuilds.push(g);
      }
    }

    const cardsHtml = allowedGuilds.length
      ? allowedGuilds.map(g => {
          const icon = g.iconURL({ extension: 'png', size: 128 });
          return '<a class="srv" href="/dashboard?guild=' + esc(g.id) + '">'
            + (icon ? '<img src="' + esc(icon) + '">' : '<div class="srv-ic">' + esc(g.name.slice(0, 2).toUpperCase()) + '</div>')
            + '<div style="text-align:left"><strong>' + esc(g.name) + '</strong><small>' + (g.memberCount || 0) + ' members</small></div>'
            + '<span class="go">Open</span></a>';
        }).join('')
      : '<p>No servers found where your Discord account has Zuko Admin or Owner permissions.</p>';

    contentHtml = '<div class="usr">Signed in as <strong>' + esc(session.username) + '</strong> · <a href="/auth/logout" style="color:#9ca3af">Logout</a></div>'
      + '<h1>Select a Server</h1>'
      + '<div class="srvs">' + cardsHtml + '</div>';
  } else if (oauthReady) {
    contentHtml = '<h1>Zuko Web Dashboard</h1>'
      + '<p>Sign in with your Discord account to manage servers where you have Admin or Owner permissions.</p>'
      + '<a class="login-btn" href="/auth/login">Sign in with Discord</a>';
  } else {
    contentHtml = '<h1>Zuko Web Dashboard</h1>'
      + '<p>Personal admin links from <code>/dashboard</code> are active &amp; bound to your Discord ID, or enable <strong>Sign in with Discord</strong> below:</p>'
      + '<div class="setup"><strong>Enable Discord OAuth2 (Recommended):</strong>'
      + '<ol><li>Open Discord Developer Portal → your app → <b>OAuth2</b></li>'
      + '<li>Under <b>Redirects</b>, add:<br><code>' + esc(redirectUri) + '</code></li>'
      + '<li>Copy your <b>Client Secret</b> into your host Environment variables (or <code>.env</code>) as:<br><code>DISCORD_CLIENT_SECRET=your_secret</code></li>'
      + '<li>Restart Zuko — everyone must then sign in with their Discord account.</li></ol></div>'
      + '<p style="font-size:12px;color:#6b7280;margin-top:12px">Until OAuth2 is enabled, only Server Admins/Owners can generate private 2-hour links with <code>/dashboard</code>.</p>';
  }

  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>Zuko Web Dashboard</title>'
    + '<style>body{margin:0;background:#0d0e11;color:#e6e7eb;font-family:Inter,system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;}'
    + '.box{max-width:520px;width:100%;background:#18191c;border:1px solid #2b2d33;border-radius:14px;padding:28px;text-align:center;}'
    + 'h1{margin:0 0 8px;font-size:20px;font-weight:700;}p{color:#9ca3af;font-size:14px;line-height:1.55;margin:0 0 14px;}code{background:#101114;padding:2px 6px;border-radius:6px;border:1px solid #2b2d33;color:#f3f4f6;font-size:12px;}'
    + '.login-btn{display:inline-block;background:#5865f2;color:#fff;text-decoration:none;font-weight:700;padding:11px 22px;border-radius:9px;margin-top:6px;font-size:14px;}'
    + '.setup{text-align:left;background:#111216;border:1px solid #262933;border-radius:10px;padding:14px 16px;font-size:13px;color:#c7cbd4;}'
    + '.setup ol{margin:8px 0 0;padding-left:18px;line-height:1.7;}'
    + '.usr{font-size:12.5px;color:#9ca3af;margin-bottom:14px;}'
    + '.srvs{display:flex;flex-direction:column;gap:8px;margin-top:14px;}'
    + '.srv{display:flex;align-items:center;gap:12px;padding:10px 14px;background:#111216;border:1px solid #262933;border-radius:10px;text-decoration:none;color:#fff;}'
    + '.srv:hover{border-color:#5b6170;background:#1a1c23;}'
    + '.srv img,.srv-ic{width:36px;height:36px;border-radius:9px;object-fit:cover;background:#26282e;display:flex;align-items:center;justify-content:center;font-weight:700;flex-shrink:0;}'
    + '.srv strong{display:block;font-size:14px;}.srv small{color:#9ca3af;font-size:12px;}'
    + '.go{margin-left:auto;background:#e5e7eb;color:#111317;padding:4px 10px;border-radius:6px;font-size:12px;font-weight:700;}</style>'
    + '</head><body><div class="box">' + contentHtml + '</div></body></html>';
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

function createTicketWebHandler(client) {
  return async (req, res) => {
    try {
      const parsed = new URL(req.url || '/', 'http://localhost');
      const pathname = parsed.pathname || '/';
      const query = Object.fromEntries(parsed.searchParams.entries());

      if (req.method === 'GET' && pathname === '/') {
        return sendHtml(res, 200, await renderLandingHtml(req, client));
      }

      if (req.method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, { ok: true, guilds: client.guilds.cache.size, oauth: isOAuthConfigured() });
      }

      // Discord OAuth2 Login / Callback / Logout
      if (req.method === 'GET' && pathname === '/auth/login') {
        if (!isOAuthConfigured() || !client.user?.id) {
          return sendHtml(res, 400, '<h1>Discord OAuth2 Not Configured</h1><p>Add <code>DISCORD_CLIENT_SECRET</code> in your host Environment settings first.</p>');
        }
        const nextPath = query.next && String(query.next).startsWith('/') ? String(query.next) : '/';
        return redirect(res, buildOAuthAuthorizeUrl(client.user.id, nextPath));
      }

      if (req.method === 'GET' && pathname === '/auth/callback') {
        if (!isOAuthConfigured() || !client.user?.id) {
          return sendHtml(res, 400, '<h1>OAuth2 Not Configured</h1>');
        }
        const nextPath = verifyOAuthState(query.state);
        if (!query.code || !nextPath) {
          return sendHtml(res, 400, '<h1>Invalid OAuth2 State</h1><p><a href="/">Return home</a> and try signing in again.</p>');
        }
        const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: client.user.id,
            client_secret: getDiscordClientSecret(),
            grant_type: 'authorization_code',
            code: String(query.code),
            redirect_uri: getOAuthRedirectUri(),
          }),
        });
        const tokenJson = await tokenRes.json().catch(() => null);
        if (!tokenRes.ok || !tokenJson?.access_token) {
          logWarn('WEB', `OAuth2 token exchange failed: ${tokenJson?.error_description || tokenJson?.error || tokenRes.status}`);
          return sendHtml(res, 401, '<h1>Discord Login Failed</h1><p>Check that your Discord Developer Portal Redirect URI matches <code>' + esc(getOAuthRedirectUri()) + '</code>.</p>');
        }
        const meRes = await fetch('https://discord.com/api/users/@me', {
          headers: { Authorization: `Bearer ${tokenJson.access_token}` },
        });
        const userJson = await meRes.json().catch(() => null);
        if (!meRes.ok || !userJson?.id) {
          return sendHtml(res, 401, '<h1>Failed Reading Discord Profile</h1>');
        }
        const cookieVal = signSessionCookie(userJson);
        const isHttps = resolvePublicBaseUrl().startsWith('https://');
        const cookieHdr = `zuko_session=${encodeURIComponent(cookieVal)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 86400}${isHttps ? '; Secure' : ''}`;
        return redirect(res, nextPath, { 'Set-Cookie': cookieHdr });
      }

      if (req.method === 'GET' && pathname === '/auth/logout') {
        const isHttps = resolvePublicBaseUrl().startsWith('https://');
        const clearHdr = `zuko_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isHttps ? '; Secure' : ''}`;
        return redirect(res, '/', { 'Set-Cookie': clearHdr });
      }

      // Transcript Viewer (signed per-ticket link OR authorized guild admin)
      const trMatch = pathname.match(/^\/transcript\/([^/]+)\/([^/]+)$/);
      if (req.method === 'GET' && trMatch) {
        const guildId = decodeURIComponent(trMatch[1]);
        const ticketId = decodeURIComponent(trMatch[2]);
        let allowed = verifyTranscriptSig(guildId, ticketId, query.sig);
        if (!allowed) {
          const authRes = await authorizeDashboardActor(req, client, guildId, query);
          allowed = authRes.ok;
        }
        if (!allowed) {
          return sendHtml(res, 403, '<h1>403 Forbidden</h1><p>Invalid transcript signature or unauthorized Discord account.</p>');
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
        const authQs = '&sig=' + encodeURIComponent(query.sig || '')
          + (query.uid ? '&uid=' + encodeURIComponent(query.uid) : '')
          + (query.exp ? '&exp=' + encodeURIComponent(query.exp) : '');
        return sendHtml(res, 200, renderTranscriptWebHtml(tr, guildId, authQs));
      }

      if (req.method === 'GET' && pathname === '/api/transcript-html') {
        const guildId = String(query.guild || '');
        const ticketId = String(query.id || '');
        let allowed = verifyTranscriptSig(guildId, ticketId, query.sig);
        if (!allowed) {
          const authRes = await authorizeDashboardActor(req, client, guildId, query);
          allowed = authRes.ok;
        }
        if (!allowed) return sendJson(res, 403, { error: 'Forbidden' });
        const tr = DB.loadTranscriptFile(guildId, ticketId);
        if (!tr) return sendJson(res, 404, { error: 'Transcript not found' });
        const html = renderStandaloneTranscriptHtml(tr);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Disposition': `attachment; filename="ticket-${String(tr.ticket_num).padStart(4, '0')}.html"`,
        });
        return res.end(html);
      }

      if (req.method === 'GET' && pathname === '/dashboard') {
        const guildId = String(query.guild || '').trim();
        const authCtx = await authorizeDashboardActor(req, client, guildId, query);
        if (!authCtx.ok) {
          if (authCtx.status === 401 && authCtx.needsOAuth) {
            return redirect(res, `/auth/login?next=${encodeURIComponent(req.url || '/dashboard')}`);
          }
          return sendHtml(res, authCtx.status, '<h1>Unauthorized</h1><p>' + esc(authCtx.error) + '</p><p><a href="/">Return Home</a></p>');
        }
        const data = buildGuildPayload(client, guildId, authCtx);
        if (!data) {
          return sendHtml(res, 404, '<h1>Server Not Found</h1><p>Zuko is not currently in that Discord server.</p>');
        }
        const allowedSecs = ['overview', 'appearance', 'tickets', 'welcome', 'leveling', 'moderation', 'security', 'logs'];
        const initSec = allowedSecs.includes(query.sec) ? query.sec : 'overview';
        return sendHtml(res, 200, renderFullDashboardHtml(data, {
          guild: guildId,
          uid: authCtx.mode === 'token' ? String(query.uid || '') : '',
          exp: authCtx.mode === 'token' ? String(query.exp || '') : '',
          sig: authCtx.mode === 'token' ? String(query.sig || '') : '',
        }, initSec));
      }

      if (req.method === 'GET' && pathname === '/api/guild') {
        const guildId = String(query.guild || '').trim();
        const authCtx = await authorizeDashboardActor(req, client, guildId, query);
        if (!authCtx.ok) return sendJson(res, authCtx.status, { error: authCtx.error });
        const data = buildGuildPayload(client, guildId, authCtx);
        return data ? sendJson(res, 200, data) : sendJson(res, 404, { error: 'Guild not found' });
      }

      if (req.method === 'POST' && pathname.startsWith('/api/')) {
        const body = await readJsonBody(req);
        const guildId = String(query.guild || body.guild || '').trim();
        const authCtx = await authorizeDashboardActor(req, client, guildId, query, body);
        if (!authCtx.ok) return sendJson(res, authCtx.status, { error: authCtx.error });
        const guild = authCtx.guild;

        if (pathname.startsWith('/api/bot/')) {
          const handled = await handleDashboardApiPost(client, guild, pathname, body, {
            uid: authCtx.uid,
            isBotOwner: authCtx.isBotOwner,
            isStrictOwner: authCtx.isStrictOwner,
          });
          if (handled) return sendJson(res, handled.status, handled.data);
          return sendJson(res, 404, { error: 'Unknown dashboard endpoint' });
        }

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
            await finalizeCloseTicket(guild, ticket, client.user, `Closed from Web Dashboard by ${authCtx.userTag}`);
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
      logWarn('WEB', `Zuko web server failed on ${host}:${port} (${err.code || err.message}) — bot stays online without web server.`);
      resolve(null);
    });
    server.listen(port, host, () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      setActiveBoundPort(boundPort);
      serverInstance = server;
      logInfo('WEB', `Zuko Web Dashboard listening on ${resolvePublicBaseUrl()} (port=${boundPort}, oauth2=${isOAuthConfigured() ? 'enabled' : 'token-fallback'})`);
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
