'use strict';

const crypto = require('crypto');
const DB = require('../../db');

let activeBoundPort = null;

function setActiveBoundPort(port) {
  activeBoundPort = Number(port) || null;
}

function getTicketWebPort() {
  const envPort = Number(
    process.env.TICKET_WEB_PORT
    || process.env.PORT
    || process.env.SERVER_PORT
    || 3000
  );
  return activeBoundPort || (Number.isFinite(envPort) && envPort > 0 ? envPort : 3000);
}

function hasConfiguredPublicUrl() {
  return Boolean(
    process.env.PUBLIC_URL
    || process.env.DASHBOARD_URL
    || process.env.WEB_URL
    || DB.getBotWebUrl?.()
  );
}

function resolvePublicBaseUrl() {
  const raw = process.env.PUBLIC_URL || process.env.DASHBOARD_URL || process.env.WEB_URL || DB.getBotWebUrl?.() || '';
  const cleaned = String(raw).trim().replace(/\/+$/, '');
  if (cleaned) return cleaned;
  return `http://localhost:${getTicketWebPort()}`;
}

function getDiscordClientSecret() {
  return String(process.env.DISCORD_CLIENT_SECRET || process.env.CLIENT_SECRET || '').trim();
}

function isOAuthConfigured() {
  return getDiscordClientSecret().length >= 16;
}

function getOAuthRedirectUri() {
  const explicit = String(process.env.DISCORD_REDIRECT_URI || process.env.REDIRECT_URI || '').trim();
  if (explicit) return explicit;
  return `${resolvePublicBaseUrl()}/auth/callback`;
}

function hmacSign(payload, length = 32) {
  const secret = DB.getWebSecret();
  return crypto.createHmac('sha256', secret).update(String(payload)).digest('hex').slice(0, length);
}

function safeEqualStr(a, b) {
  const sA = String(a || '');
  const sB = String(b || '');
  if (!sA || sA.length !== sB.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(sA), Buffer.from(sB));
  } catch (_) {
    return false;
  }
}

// Short-lived (2h) user-bound link parameters (used when OAuth2 secret is not configured yet)
function signDashboardParams(guildId, userId = '', ttlMs = 2 * 3_600_000) {
  const uid = String(userId || '').trim();
  const exp = Date.now() + ttlMs;
  const sig = hmacSign(`dash:${guildId}:${uid}:${exp}`);
  return { guildId, uid, exp, sig };
}

function signDashboardUrl(guildId, section = null, userId = '', ttlMs = 2 * 3_600_000) {
  const base = resolvePublicBaseUrl();
  if (isOAuthConfigured()) {
    const secQs = section ? `&sec=${encodeURIComponent(section)}` : '';
    return `${base}/dashboard?guild=${encodeURIComponent(guildId)}${secQs}`;
  }
  const { uid, exp, sig } = signDashboardParams(guildId, userId, ttlMs);
  const secQs = section ? `&sec=${encodeURIComponent(section)}` : '';
  return `${base}/dashboard?guild=${encodeURIComponent(guildId)}&uid=${encodeURIComponent(uid)}&exp=${exp}&sig=${sig}${secQs}`;
}

function verifyDashboardToken(guildId, uidRaw, expRaw, sig) {
  if (!guildId || !uidRaw || !expRaw || !sig) return false;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || Date.now() > exp) return false;
  const expected = hmacSign(`dash:${guildId}:${String(uidRaw).trim()}:${exp}`);
  return safeEqualStr(expected, sig);
}

// Discord OAuth2 Cookie Session
function signSessionCookie(user, ttlMs = 7 * 86_400_000) {
  const data = {
    id: String(user.id),
    username: String(user.global_name || user.username || user.id),
    avatar: user.avatar ? String(user.avatar) : null,
    exp: Date.now() + ttlMs,
  };
  const b64 = Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
  const sig = hmacSign(`sess:${b64}`, 32);
  return `${b64}.${sig}`;
}

function verifySessionCookieValue(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') return null;
  const parts = rawToken.split('.');
  if (parts.length !== 2) return null;
  const [b64, sig] = parts;
  const expected = hmacSign(`sess:${b64}`, 32);
  if (!safeEqualStr(expected, sig)) return null;
  try {
    const data = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
    if (!data?.id || !Number.isFinite(data.exp) || Date.now() > data.exp) return null;
    return data;
  } catch (_) {
    return null;
  }
}

function parseCookies(cookieHeader) {
  const out = {};
  for (const part of String(cookieHeader || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch (_) { out[k] = v; }
  }
  return out;
}

function getSessionFromRequest(req) {
  const cookies = parseCookies(req?.headers?.cookie);
  return verifySessionCookieValue(cookies.zuko_session);
}

function signOAuthState(nextPath = '/') {
  const safeNext = String(nextPath || '/').startsWith('/') ? String(nextPath) : '/';
  const payload = Buffer.from(JSON.stringify({ n: safeNext, exp: Date.now() + 10 * 60_000 }), 'utf8').toString('base64url');
  const sig = hmacSign(`st:${payload}`, 24);
  return `${payload}.${sig}`;
}

function verifyOAuthState(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const [payload, sig] = raw.split('.');
  if (!payload || !sig) return null;
  if (!safeEqualStr(hmacSign(`st:${payload}`, 24), sig)) return null;
  try {
    const obj = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!obj || Date.now() > obj.exp) return null;
    return String(obj.n || '/').startsWith('/') ? String(obj.n || '/') : '/';
  } catch (_) {
    return null;
  }
}

function buildOAuthAuthorizeUrl(clientId, nextPath = '/') {
  const params = new URLSearchParams({
    client_id: String(clientId),
    redirect_uri: getOAuthRedirectUri(),
    response_type: 'code',
    scope: 'identify',
    state: signOAuthState(nextPath),
  });
  return `https://discord.com/api/oauth2/authorize?${params.toString()}`;
}

function signTranscriptSig(guildId, ticketId) {
  return hmacSign(`tr:${guildId}:${ticketId}`);
}

function signTranscriptUrl(guildId, ticketId) {
  const sig = signTranscriptSig(guildId, ticketId);
  return `${resolvePublicBaseUrl()}/transcript/${encodeURIComponent(guildId)}/${encodeURIComponent(ticketId)}?sig=${sig}`;
}

function verifyTranscriptSig(guildId, ticketId, sig) {
  if (!guildId || !ticketId || !sig) return false;
  const expected = signTranscriptSig(guildId, ticketId);
  return safeEqualStr(expected, sig);
}

module.exports = {
  setActiveBoundPort,
  getTicketWebPort,
  hasConfiguredPublicUrl,
  resolvePublicBaseUrl,
  getDiscordClientSecret,
  isOAuthConfigured,
  getOAuthRedirectUri,
  signDashboardParams,
  signDashboardUrl,
  verifyDashboardToken,
  signSessionCookie,
  verifySessionCookieValue,
  getSessionFromRequest,
  signOAuthState,
  verifyOAuthState,
  buildOAuthAuthorizeUrl,
  signTranscriptSig,
  signTranscriptUrl,
  verifyTranscriptSig,
};
