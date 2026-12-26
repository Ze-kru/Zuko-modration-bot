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

function hmacSign(payload) {
  const secret = DB.getWebSecret();
  return crypto.createHmac('sha256', secret).update(String(payload)).digest('hex').slice(0, 32);
}

function safeEqualHex(a, b) {
  const sA = String(a || '');
  const sB = String(b || '');
  if (!sA || sA.length !== sB.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(sA), Buffer.from(sB));
  } catch (_) {
    return false;
  }
}

function signDashboardParams(guildId, ttlMs = 7 * 86_400_000) {
  const exp = Date.now() + ttlMs;
  const sig = hmacSign(`dash:${guildId}:${exp}`);
  return { guildId, exp, sig };
}

function signDashboardUrl(guildId, section = null, ttlMs = 7 * 86_400_000) {
  const { exp, sig } = signDashboardParams(guildId, ttlMs);
  const secQs = section ? `&sec=${encodeURIComponent(section)}` : '';
  return `${resolvePublicBaseUrl()}/dashboard?guild=${encodeURIComponent(guildId)}&exp=${exp}&sig=${sig}${secQs}`;
}

function verifyDashboardToken(guildId, expRaw, sig) {
  if (!guildId || !expRaw || !sig) return false;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || Date.now() > exp) return false;
  const expected = hmacSign(`dash:${guildId}:${exp}`);
  return safeEqualHex(expected, sig);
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
  return safeEqualHex(expected, sig);
}

module.exports = {
  setActiveBoundPort,
  getTicketWebPort,
  hasConfiguredPublicUrl,
  resolvePublicBaseUrl,
  signDashboardParams,
  signDashboardUrl,
  verifyDashboardToken,
  signTranscriptSig,
  signTranscriptUrl,
  verifyTranscriptSig,
};
