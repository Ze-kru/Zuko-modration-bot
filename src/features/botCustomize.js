'use strict';

const fs = require('fs');
const net = require('net');
const path = require('path');
const zlib = require('zlib');
const {
  Routes, AttachmentBuilder, ModalBuilder, LabelBuilder, FileUploadBuilder,
  StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const DB = require('../../db');
const { BOT_NAME } = require('../constants');
const { logInfo, logWarn } = require('../logger');
const { getEmoji, getButtonEmoji, getEmbedColor, getPrefix, isOwnerOrAdmin, formatHexColor } = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2Separator, v2Section, v2Media, v2ModPanel, v2Notice, v2Payload, replyV2,
} = require('../v2');

const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB Discord cap

// Official Discord Display Name Style Fonts (Discord Nitro / Guild Profile font_id registry)
const DISCORD_FONTS = Object.freeze({
  gg_sans:     { id: 11, label: 'gg sans',     desc: 'Standard Discord font' },
  tempo:       { id: 12, label: 'Tempo',       desc: 'Zilla Slab bold editorial serif' },
  sakura:      { id: 3,  label: 'Sakura',      desc: 'Cherry Bomb One soft bubbly display' },
  jellybean:   { id: 4,  label: 'Jellybean',   desc: 'Chicle playful retro display' },
  modern:      { id: 6,  label: 'Modern',      desc: 'MuseoModerno clean geometric' },
  medieval:    { id: 7,  label: 'Medieval',    desc: 'Neo Castel gothic calligraphy' },
  '8bit':      { id: 8,  label: '8bit',        desc: 'Pixelify Sans retro pixel art' },
  vampyre:     { id: 10, label: 'Vampyre',     desc: 'Sinistre sharp gothic blackletter' },
  monkey_bars: { id: 13, label: 'Monkey Bars', desc: 'Playpen Sans rounded handwritten' },
  mainframe:   { id: 14, label: 'Mainframe',   desc: 'Orbitron futuristic sci-fi' },
  headbang:    { id: 15, label: 'Headbang',    desc: 'New Rocker heavy spiked display' },
  journal:     { id: 16, label: 'Journal',     desc: 'Kalam natural handwritten' },
});

// Official Discord Display Name Style Effects (Discord effect_id registry)
const DISCORD_EFFECTS = Object.freeze({
  solid:    { id: 1, label: 'Solid',    colorCount: [1, 1], desc: 'Single solid color (1 color)' },
  gradient: { id: 2, label: 'Gradient', colorCount: [2, 2], desc: 'Smooth two-color blend (2 colors)' },
  neon:     { id: 3, label: 'Neon',     colorCount: [1, 1], desc: 'Glowing neon aura (1 color)' },
  toon:     { id: 4, label: 'Toon',     colorCount: [1, 1], desc: 'Bold comic outline (1 color)' },
  pop:      { id: 5, label: 'Pop',      colorCount: [1, 1], desc: 'Layered 3D pop shadow (1 color)' },
  gummy:    { id: 8, label: 'Gummy',    colorCount: [1, 1], desc: 'Squishy glossy bounce (1 color)' },
  prism:    { id: 7, label: 'Prism',    colorCount: [2, 5], desc: 'Multi-color rainbow spectrum (up to 5 colors)' },
});

// Bonus Unicode text font transformers for plain nickname text
const UNICODE_STYLE_META = Object.freeze({
  plain:        { label: 'Plain (Default)', sample: 'Zuko' },
  smallcaps:    { label: 'Small Caps',      sample: 'ᴢᴜᴋᴏ' },
  serif_bold:   { label: 'Serif Bold',      sample: '𝐙𝐮𝐤𝐨' },
  serif_italic: { label: 'Serif Italic',    sample: '𝑍𝑢𝑘𝑜' },
  serif_bi:     { label: 'Serif Bold Italic', sample: '𝒁𝒖𝒌𝒐' },
  sans_bold:    { label: 'Sans Bold',       sample: '𝗭𝘂𝗸𝗼' },
  sans_italic:  { label: 'Sans Italic',     sample: '𝘡𝘶𝘬𝘰' },
  script:       { label: 'Script',          sample: '𝒵𝓊𝓀𝑜' },
  script_bold:  { label: 'Script Bold',     sample: '𝓩𝓾𝓴𝓸' },
  fraktur:      { label: 'Gothic / Fraktur', sample: '𝔷𝔲𝔨𝔬' },
  fraktur_bold: { label: 'Gothic Bold',     sample: '𝖅𝖚𝖐𝖔' },
  mono:         { label: 'Monospace',       sample: '𝚉𝚞𝚔𝚘' },
  double:       { label: 'Double Struck',   sample: 'ℤ𝕦𝕜𝕠' },
  bubble:       { label: 'Bubble / Circled', sample: 'Ⓩⓤⓚⓞ' },
});

// In-memory studio draft state per guild+user while browsing the studio
const STUDIO_DRAFTS = new Map(); // `${guildId}:${userId}` -> { font, effect, colors }

const SMALLCAPS_MAP = {
  a: 'ᴀ', b: 'ʙ', c: 'ᴄ', d: 'ᴅ', e: 'ᴇ', f: 'ғ', g: 'ɢ', h: 'ʜ', i: 'ɪ',
  j: 'ᴊ', k: 'ᴋ', l: 'ʟ', m: 'ᴍ', n: 'ɴ', o: 'ᴏ', p: 'ᴘ', q: 'ǫ', r: 'ʀ',
  s: 's', t: 'ᴛ', u: 'ᴜ', v: 'ᴠ', w: 'ᴡ', x: 'x', y: 'ʏ', z: 'ᴢ',
};
const SCRIPT_EXC  = { B: 0x212C, E: 0x2130, F: 0x2131, H: 0x210B, I: 0x2110, L: 0x2112, M: 0x2133, R: 0x211B, e: 0x212F, g: 0x210A, o: 0x2134 };
const FRAKTUR_EXC = { C: 0x212D, H: 0x210C, I: 0x2111, R: 0x211C, Z: 0x2128 };
const DOUBLE_EXC  = { C: 0x2102, H: 0x210D, N: 0x2115, P: 0x2119, Q: 0x211A, R: 0x211D, Z: 0x2124 };

function mapLinearBlock(ch, upperBase, lowerBase, digitBase = null, exceptions = null) {
  if (exceptions && exceptions[ch]) return String.fromCodePoint(exceptions[ch]);
  const code = ch.charCodeAt(0);
  if (code >= 65 && code <= 90) return String.fromCodePoint(upperBase + (code - 65));
  if (code >= 97 && code <= 122) return String.fromCodePoint(lowerBase + (code - 97));
  if (digitBase !== null && code >= 48 && code <= 57) return String.fromCodePoint(digitBase + (code - 48));
  return ch;
}

function transformChar(ch, styleKey) {
  switch (styleKey) {
    case 'smallcaps':    return SMALLCAPS_MAP[ch.toLowerCase()] || ch;
    case 'serif_bold':   return mapLinearBlock(ch, 0x1D400, 0x1D41A, 0x1D7CE);
    case 'serif_italic': return ch === 'h' ? '\u210E' : mapLinearBlock(ch, 0x1D434, 0x1D44E);
    case 'serif_bi':     return mapLinearBlock(ch, 0x1D468, 0x1D482);
    case 'sans_bold':    return mapLinearBlock(ch, 0x1D5D4, 0x1D5EE, 0x1D7EC);
    case 'sans_italic':  return mapLinearBlock(ch, 0x1D608, 0x1D622);
    case 'script':       return mapLinearBlock(ch, 0x1D49C, 0x1D4B6, null, SCRIPT_EXC);
    case 'script_bold':  return mapLinearBlock(ch, 0x1D4D0, 0x1D4EA);
    case 'fraktur':      return mapLinearBlock(ch, 0x1D504, 0x1D51E, null, FRAKTUR_EXC);
    case 'fraktur_bold': return mapLinearBlock(ch, 0x1D56C, 0x1D586);
    case 'mono':         return mapLinearBlock(ch, 0x1D670, 0x1D68A, 0x1D7F6);
    case 'double':       return mapLinearBlock(ch, 0x1D538, 0x1D552, 0x1D7D8, DOUBLE_EXC);
    case 'bubble':       return ch === '0' ? '\u24EA' : mapLinearBlock(ch, 0x24B6, 0x24D0, 0x2460 - 1);
    default:             return ch;
  }
}

/**
 * Transforms text into a Unicode font variant and safely clamps to Discord's 32 UTF-16 code unit limit.
 */
function stylizeDisplayName(rawText, styleKey = 'plain', maxCodeUnits = 32) {
  const key = UNICODE_STYLE_META[styleKey] ? styleKey : 'plain';
  const input = String(rawText || '').trim();
  if (!input) return '';
  let out = '';
  for (const cp of input) {
    const mapped = key === 'plain' ? cp : transformChar(cp, key);
    if (out.length + mapped.length > maxCodeUnits) break;
    out += mapped;
  }
  return out.trim();
}

function normalizeFontKey(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (DISCORD_FONTS[s]) return s;
  for (const [k, v] of Object.entries(DISCORD_FONTS)) {
    if (v.label.toLowerCase().replace(/[\s-]+/g, '_') === s || String(v.id) === s) return k;
  }
  return null;
}

function normalizeEffectKey(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (DISCORD_EFFECTS[s]) return s;
  for (const [k, v] of Object.entries(DISCORD_EFFECTS)) {
    if (v.label.toLowerCase() === s || String(v.id) === s) return k;
  }
  return null;
}

function parseStyleColors(rawInput, effectKey = 'solid') {
  const eff = DISCORD_EFFECTS[effectKey] || DISCORD_EFFECTS.solid;
  const [minC, maxC] = eff.colorCount;
  const tokens = Array.isArray(rawInput)
    ? rawInput.map(x => String(x).trim()).filter(Boolean)
    : String(rawInput || '').split(/[\s,;]+/).map(x => x.trim()).filter(Boolean);

  if (!tokens.length) {
    if (effectKey === 'gradient') return { ok: true, colors: [0x6B0000, 0xFF5555] };
    if (effectKey === 'prism') return { ok: true, colors: [0xD52D00, 0xFF9A56, 0xFFFFFF, 0xD362A4, 0x9B5DE5] };
    return { ok: true, colors: [0xFFFFFF] };
  }

  const parsed = [];
  for (const tok of tokens) {
    if (/^\d+$/.test(tok) && !tok.startsWith('#') && Number(tok) <= 0xFFFFFF) {
      parsed.push(Number(tok));
      continue;
    }
    const clean = tok.replace(/^#|^0x/i, '');
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
      return { ok: false, error: `invalid hex color \`${tok}\` — use 6-digit hex codes like \`#6B0000, #FF5555\`.` };
    }
    parsed.push(parseInt(clean, 16));
  }

  if (effectKey === 'gradient' && parsed.length === 1) {
    return { ok: false, error: '**Gradient** requires **2** comma-separated colors (e.g. `#6B0000, #FF5555`).' };
  }
  if (parsed.length < minC) {
    return { ok: false, error: `**${eff.label}** needs at least **${minC}** color(s).` };
  }
  return { ok: true, colors: parsed.slice(0, maxC) };
}

// ── Pure Node PNG Gradient / Solid Bar Generator ────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function intToRgb(n) {
  const c = Number(n) || 0;
  return [(c >> 16) & 255, (c >> 8) & 255, c & 255];
}

function renderStyleBarPng(colorInts = [0x6B0000, 0xFF5555], effectKey = 'gradient') {
  const w = 520;
  const h = 22;
  const stops = (colorInts && colorInts.length ? colorInts : [0xFFFFFF]).map(intToRgb);
  const stride = 1 + w * 4;
  const raw = Buffer.alloc(stride * h);
  const rCorner = 9;

  for (let x = 0; x < w; x++) {
    const t = w > 1 ? x / (w - 1) : 0;
    let rgb;
    if (stops.length === 1 || !['gradient', 'prism'].includes(effectKey)) {
      rgb = stops[0];
    } else {
      const scaled = t * (stops.length - 1);
      const idx = Math.min(stops.length - 2, Math.floor(scaled));
      const frac = scaled - idx;
      const a = stops[idx];
      const b = stops[idx + 1];
      rgb = [
        Math.round(a[0] + (b[0] - a[0]) * frac),
        Math.round(a[1] + (b[1] - a[1]) * frac),
        Math.round(a[2] + (b[2] - a[2]) * frac),
      ];
    }

    for (let y = 0; y < h; y++) {
      const rowStart = y * stride;
      if (x === 0) raw[rowStart] = 0;
      const px = rowStart + 1 + x * 4;
      // Smooth rounded pill corners
      const dx = x < rCorner ? rCorner - x : (x >= w - rCorner ? x - (w - rCorner - 1) : 0);
      const dy = y < rCorner ? rCorner - y : (y >= h - rCorner ? y - (h - rCorner - 1) : 0);
      const dist = Math.hypot(dx, dy);
      const alpha = (dx > 0 && dy > 0)
        ? (dist <= rCorner - 0.5 ? 255 : dist >= rCorner + 0.5 ? 0 : Math.round(255 * (rCorner + 0.5 - dist)))
        : 255;

      raw[px] = rgb[0];
      raw[px + 1] = rgb[1];
      raw[px + 2] = rgb[2];
      raw[px + 3] = alpha;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function encodeRgbaPng(w, h, rgba) {
  const stride = 1 + w * 4;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function decodeRgbaPng(buf) {
  let pos = 8;
  let w = 0;
  let h = 0;
  const idats = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString('ascii');
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
    } else if (type === 'IDAT') {
      idats.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idats));
  const bpp = 4;
  const stride = w * bpp;
  const out = Buffer.alloc(h * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
  };
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const rOff = y * (stride + 1) + 1;
    const oOff = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[rOff + x];
      const a = x >= bpp ? out[oOff + x - bpp] : 0;
      const b = y > 0 ? out[oOff - stride + x] : 0;
      const c = (x >= bpp && y > 0) ? out[oOff - stride + x - bpp] : 0;
      let recon = val;
      if (f === 1) recon = (val + a) & 255;
      else if (f === 2) recon = (val + b) & 255;
      else if (f === 3) recon = (val + ((a + b) >> 1)) & 255;
      else if (f === 4) recon = (val + paeth(a, b, c)) & 255;
      out[oOff + x] = recon;
    }
  }
  return { w, h, rgba: out };
}

let cachedGridBase = null;
function loadGridBase() {
  if (cachedGridBase) return cachedGridBase;
  const p = path.join(__dirname, '..', 'assets', 'namestyle-grid.png');
  if (!fs.existsSync(p)) return null;
  cachedGridBase = decodeRgbaPng(fs.readFileSync(p));
  return cachedGridBase;
}

function drawRoundedOutlineRgba(rgba, w, h, x0, y0, x1, y1, radius, stroke, rgb) {
  const [cr, cg, cb] = rgb;
  for (let y = Math.max(0, y0 - 1); y <= Math.min(h - 1, y1 + 1); y++) {
    for (let x = Math.max(0, x0 - 1); x <= Math.min(w - 1, x1 + 1); x++) {
      const dx = x < x0 + radius ? (x0 + radius - x) : (x > x1 - radius ? (x - (x1 - radius)) : 0);
      const dy = y < y0 + radius ? (y0 + radius - y) : (y > y1 - radius ? (y - (y1 - radius)) : 0);
      let sdf;
      if (dx > 0 && dy > 0) {
        sdf = Math.hypot(dx, dy) - radius;
      } else {
        sdf = Math.max(x0 - x, x - x1, y0 - y, y - y1);
      }
      if (sdf <= 0.5 && sdf >= -stroke) {
        const idx = (y * w + x) * 4;
        rgba[idx] = cr;
        rgba[idx + 1] = cg;
        rgba[idx + 2] = cb;
        rgba[idx + 3] = 255;
      }
    }
  }
}

/**
 * Composites active font & effect blue selection outlines + live gradient/solid bar onto namestyle-grid.png.
 */
function renderStyleGridPng(fontKey = 'headbang', effectKey = 'gradient', colorInts = [0x6B0000, 0xFF5555]) {
  const base = loadGridBase();
  if (!base) return renderStyleBarPng(colorInts, effectKey);

  const { w, h } = base;
  const rgba = Buffer.from(base.rgba);
  const padX = 16;
  const padY = 16;
  const gap = 12;
  const cols = 4;
  const cw = Math.floor((w - padX * 2 - gap * (cols - 1)) / cols);
  const ch = 100;
  const effYStart = padY + 3 * (ch + gap) + 22;

  const fontIdx = Object.keys(DISCORD_FONTS).indexOf(fontKey);
  if (fontIdx >= 0) {
    const r = Math.floor(fontIdx / cols);
    const c = fontIdx % cols;
    const x0 = padX + c * (cw + gap);
    const y0 = padY + r * (ch + gap);
    drawRoundedOutlineRgba(rgba, w, h, x0, y0, x0 + cw, y0 + ch, 14, 3, [88, 101, 242]);
  }

  const effIdx = Object.keys(DISCORD_EFFECTS).indexOf(effectKey);
  if (effIdx >= 0) {
    const r = Math.floor(effIdx / cols);
    const c = effIdx % cols;
    const x0 = padX + c * (cw + gap);
    const y0 = effYStart + r * (ch + gap);
    drawRoundedOutlineRgba(rgba, w, h, x0, y0, x0 + cw, y0 + ch, 14, 3, [88, 101, 242]);
  }

  // Fill bottom gradient bar groove (x=18..542, y=628..664)
  const stops = (colorInts && colorInts.length ? colorInts : [0xFFFFFF]).map(intToRgb);
  const bx0 = padX + 2;
  const bx1 = w - padX - 2;
  const by0 = 628;
  const by1 = 664;
  const br = 14;
  for (let x = bx0; x <= bx1; x++) {
    const t = (x - bx0) / Math.max(1, bx1 - bx0);
    let rgb;
    if (stops.length === 1 || !['gradient', 'prism'].includes(effectKey)) {
      rgb = stops[0];
    } else {
      const scaled = t * (stops.length - 1);
      const i0 = Math.min(stops.length - 2, Math.floor(scaled));
      const fr = scaled - i0;
      const a = stops[i0];
      const b = stops[i0 + 1];
      rgb = [
        Math.round(a[0] + (b[0] - a[0]) * fr),
        Math.round(a[1] + (b[1] - a[1]) * fr),
        Math.round(a[2] + (b[2] - a[2]) * fr),
      ];
    }
    for (let y = by0; y <= by1; y++) {
      const dx = x < bx0 + br ? (bx0 + br - x) : (x > bx1 - br ? (x - (bx1 - br)) : 0);
      const dy = y < by0 + br ? (by0 + br - y) : (y > by1 - br ? (y - (by1 - br)) : 0);
      if (dx > 0 && dy > 0 && Math.hypot(dx, dy) > br) continue;
      const idx = (y * w + x) * 4;
      rgba[idx] = rgb[0];
      rgba[idx + 1] = rgb[1];
      rgba[idx + 2] = rgb[2];
      rgba[idx + 3] = 255;
    }
  }

  return encodeRgbaPng(w, h, rgba);
}

// ── SSRF-Safe Image Fetching ────────────────────────────────────
function isBlockedPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (net.isIPv4(h)) {
    const parts = h.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
  }
  if (net.isIPv6(h) && (h === '::1' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd'))) {
    return true;
  }
  return false;
}

function detectImageMime(buf, headerMime = '') {
  if (buf.length >= 6) {
    const head = buf.subarray(0, 6).toString('ascii');
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
  }
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'image/png';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf.length >= 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'image/jpeg';
  const cleanHeader = String(headerMime || '').split(';')[0].trim().toLowerCase();
  if (['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp'].includes(cleanHeader)) {
    return cleanHeader === 'image/jpg' ? 'image/jpeg' : cleanHeader;
  }
  return null;
}

async function fetchImageDataUri(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (s.startsWith('data:image/')) {
    if (s.length > MAX_IMAGE_BYTES * 1.4) return { ok: false, error: 'image data URI exceeds the 10 MB limit.' };
    return { ok: true, dataUri: s };
  }
  let parsed;
  try {
    parsed = new URL(s);
  } catch (_) {
    return { ok: false, error: 'invalid image URL — provide an `https://` image link or attach an image.' };
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || isBlockedPrivateHost(parsed.hostname)) {
    return { ok: false, error: 'image URL must be a public `http://` or `https://` address.' };
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 10_000);
  try {
    const res = await fetch(parsed.toString(), { signal: ac.signal });
    if (!res.ok) return { ok: false, error: `failed downloading image (HTTP ${res.status}).` };
    const lenHdr = Number(res.headers.get('content-length') || 0);
    if (lenHdr > MAX_IMAGE_BYTES) return { ok: false, error: 'image is larger than Discord\'s 10 MB limit.' };
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > MAX_IMAGE_BYTES) {
      return { ok: false, error: !buf.length ? 'downloaded file was empty.' : 'image is larger than Discord\'s 10 MB limit.' };
    }
    const mime = detectImageMime(buf, res.headers.get('content-type'));
    if (!mime) return { ok: false, error: 'file is not a supported image (use PNG, JPG, WEBP, or GIF).' };
    return { ok: true, dataUri: `data:${mime};base64,${buf.toString('base64')}`, mime };
  } catch (err) {
    return { ok: false, error: `could not fetch image: ${err.message}` };
  } finally {
    clearTimeout(timer);
  }
}

// ── Stored Metadata & Discord API Application ───────────────────
function getStoredBotProfile(cfg = {}) {
  const raw = cfg?.bot_profile && typeof cfg.bot_profile === 'object' ? cfg.bot_profile : {};
  const ns = raw.display_name_style && typeof raw.display_name_style === 'object' ? raw.display_name_style : null;
  return {
    base_name: String(raw.base_name || '').trim(),
    unicode_style: UNICODE_STYLE_META[raw.unicode_style] ? raw.unicode_style : 'plain',
    nick: String(raw.nick || '').trim(),
    bio: String(raw.bio || '').trim(),
    avatar_url: String(raw.avatar_url || '').trim(),
    banner_url: String(raw.banner_url || '').trim(),
    display_name_style: ns ? {
      font: normalizeFontKey(ns.font) || 'gg_sans',
      effect: normalizeEffectKey(ns.effect) || 'solid',
      colors: Array.isArray(ns.colors) ? ns.colors.map(Number).filter(Number.isFinite) : [0xFFFFFF],
    } : null,
  };
}

function formatDiscordCustomizeError(err) {
  const msg = String(err?.message || err || 'Discord rejected the profile update.');
  if (/rate limit|retry|too fast|429/i.test(msg)) {
    return 'Discord rate-limited profile changes for a few minutes — please try again shortly.';
  }
  if (/Missing Permissions|50013/i.test(msg)) {
    return 'Zuko lacks **Change Nickname** permission in this server to update its server nickname.';
  }
  return msg;
}

/**
 * Updates Zuko's per-server profile (avatar, banner, bio, nickname & Discord Nitro display_name_styles)
 * via `PATCH /guilds/{guild.id}/members/@me`.
 */
async function applyGuildBotProfile(guild, actorUser, opts = {}) {
  const cfg = DB.getConfig(guild.id) || {};
  const prev = getStoredBotProfile(cfg);
  const patch = {};
  const nextMeta = { ...prev };

  // Server Avatar
  if (opts.resetAvatar) {
    patch.avatar = null;
    nextMeta.avatar_url = '';
  } else if (opts.avatarUrl) {
    const img = await fetchImageDataUri(opts.avatarUrl);
    if (!img.ok) return img;
    patch.avatar = img.dataUri;
    nextMeta.avatar_url = String(opts.avatarUrl).startsWith('http') ? String(opts.avatarUrl).trim() : '';
  }

  // Server Banner
  if (opts.resetBanner) {
    patch.banner = null;
    nextMeta.banner_url = '';
  } else if (opts.bannerUrl) {
    const img = await fetchImageDataUri(opts.bannerUrl);
    if (!img.ok) return img;
    patch.banner = img.dataUri;
    nextMeta.banner_url = String(opts.bannerUrl).startsWith('http') ? String(opts.bannerUrl).trim() : '';
  }

  // Server Bio
  if (opts.resetBio) {
    patch.bio = null;
    nextMeta.bio = '';
  } else if (opts.bio !== undefined && opts.bio !== null) {
    const cleanBio = String(opts.bio).trim().slice(0, 190);
    patch.bio = cleanBio || null;
    nextMeta.bio = cleanBio;
  }

  // Server Display Name + optional Unicode font
  if (opts.resetName) {
    patch.nick = null;
    nextMeta.base_name = '';
    nextMeta.unicode_style = 'plain';
    nextMeta.nick = '';
  } else if (opts.name !== undefined || opts.unicodeStyle !== undefined || opts.style !== undefined) {
    const uKey = opts.unicodeStyle || (UNICODE_STYLE_META[opts.style] ? opts.style : prev.unicode_style);
    const rawBase = opts.name !== undefined
      ? String(opts.name).trim()
      : (prev.base_name || guild.members.me?.nickname || guild.client?.user?.username || BOT_NAME);
    if (!rawBase) {
      patch.nick = null;
      nextMeta.base_name = '';
      nextMeta.nick = '';
    } else {
      const styled = stylizeDisplayName(rawBase, uKey, 32);
      if (!styled) return { ok: false, error: 'display name cannot be empty.' };
      patch.nick = styled;
      nextMeta.base_name = rawBase.slice(0, 32);
      nextMeta.unicode_style = UNICODE_STYLE_META[uKey] ? uKey : 'plain';
      nextMeta.nick = styled;
    }
  }

  // Native Discord Display Name Styles (font_id, effect_id, colors)
  if (opts.resetNameStyle) {
    patch.display_name_styles = null;
    nextMeta.display_name_style = null;
  } else if (opts.nameStyle && typeof opts.nameStyle === 'object') {
    const fontKey = normalizeFontKey(opts.nameStyle.font) || 'gg_sans';
    const effectKey = normalizeEffectKey(opts.nameStyle.effect) || 'solid';
    const colorCheck = parseStyleColors(opts.nameStyle.colors, effectKey);
    if (!colorCheck.ok) return colorCheck;
    patch.display_name_styles = {
      font_id: DISCORD_FONTS[fontKey].id,
      effect_id: DISCORD_EFFECTS[effectKey].id,
      colors: colorCheck.colors,
    };
    nextMeta.display_name_style = { font: fontKey, effect: effectKey, colors: colorCheck.colors };
  }

  if (!Object.keys(patch).length) {
    return { ok: false, error: 'no customization changes provided.' };
  }

  try {
    if (guild.client?.rest) {
      await guild.client.rest.patch(Routes.guildMember(guild.id, '@me'), {
        body: patch,
        reason: `Customized by ${actorUser?.tag || actorUser?.id || 'admin'}`,
      });
    } else if (typeof guild.members?.editMe === 'function') {
      await guild.members.editMe({ ...patch, reason: `Customized by ${actorUser?.tag || actorUser?.id || 'admin'}` });
    }
  } catch (err) {
    logWarn('CUSTOMIZE', `[${guild.name}] guild profile update failed: ${err.message}`);
    return { ok: false, error: formatDiscordCustomizeError(err) };
  }

  nextMeta.updated_by = actorUser?.id || null;
  nextMeta.updated_at = Date.now();
  DB.setConfigField(guild.id, 'bot_profile', nextMeta);
  logInfo('CUSTOMIZE', `[${guild.name}] Updated server bot profile (${Object.keys(patch).join(', ')}) by ${actorUser?.tag || actorUser?.id}`);
  return { ok: true, profile: nextMeta, updatedFields: Object.keys(patch) };
}

async function resetGuildBotProfile(guild, actorUser) {
  return applyGuildBotProfile(guild, actorUser, {
    resetAvatar: true,
    resetBanner: true,
    resetBio: true,
    resetName: true,
    resetNameStyle: true,
  });
}

/**
 * Updates Zuko's global Discord application user profile (Bot Owner ONLY).
 */
async function applyGlobalBotProfile(client, actorUser, opts = {}) {
  const patch = {};
  if (opts.resetAvatar) patch.avatar = null;
  else if (opts.avatarUrl) {
    const img = await fetchImageDataUri(opts.avatarUrl);
    if (!img.ok) return img;
    patch.avatar = img.dataUri;
  }

  if (opts.resetBanner) patch.banner = null;
  else if (opts.bannerUrl) {
    const img = await fetchImageDataUri(opts.bannerUrl);
    if (!img.ok) return img;
    patch.banner = img.dataUri;
  }

  if (opts.username) {
    const uname = String(opts.username).trim().slice(0, 32);
    if (uname.length < 2) return { ok: false, error: 'bot username must be 2–32 characters.' };
    patch.username = uname;
  }

  if (opts.resetNameStyle) {
    patch.display_name_styles = null;
  } else if (opts.nameStyle && typeof opts.nameStyle === 'object') {
    const fontKey = normalizeFontKey(opts.nameStyle.font) || 'gg_sans';
    const effectKey = normalizeEffectKey(opts.nameStyle.effect) || 'solid';
    const colorCheck = parseStyleColors(opts.nameStyle.colors, effectKey);
    if (!colorCheck.ok) return colorCheck;
    patch.display_name_styles = {
      font_id: DISCORD_FONTS[fontKey].id,
      effect_id: DISCORD_EFFECTS[effectKey].id,
      colors: colorCheck.colors,
    };
  }

  if (!Object.keys(patch).length) {
    return { ok: false, error: 'no global profile changes provided.' };
  }

  try {
    if (patch.display_name_styles !== undefined && client.rest) {
      await client.rest.patch(Routes.user('@me'), { body: patch });
    } else {
      await client.user.edit(patch);
    }
  } catch (err) {
    logWarn('CUSTOMIZE', `Global bot profile edit failed: ${err.message}`);
    return { ok: false, error: formatDiscordCustomizeError(err) };
  }

  logInfo('CUSTOMIZE', `Global bot profile updated (${Object.keys(patch).join(', ')}) by ${actorUser?.tag || actorUser?.id}`);
  return { ok: true, updatedFields: Object.keys(patch) };
}

// ── Bleed-Style Interactive Components V2 Studio & Modal ────────
function getStudioDraft(guildId, userId, cfg = null) {
  const k = `${guildId}:${userId}`;
  if (!STUDIO_DRAFTS.has(k)) {
    const stored = getStoredBotProfile(cfg || DB.getConfig(guildId) || {});
    const ns = stored.display_name_style || { font: 'headbang', effect: 'gradient', colors: [0x6B0000, 0xFF5555] };
    STUDIO_DRAFTS.set(k, {
      font: ns.font || 'gg_sans',
      effect: ns.effect || 'solid',
      colors: Array.isArray(ns.colors) && ns.colors.length ? [...ns.colors] : [0xFFFFFF],
    });
  }
  return STUDIO_DRAFTS.get(k);
}

function buildNameStyleStudioMessage(guild, userId, cfg) {
  const draft = getStudioDraft(guild.id, userId, cfg);
  const fontMeta = DISCORD_FONTS[draft.font] || DISCORD_FONTS.gg_sans;
  const effMeta = DISCORD_EFFECTS[draft.effect] || DISCORD_EFFECTS.solid;
  const colorsHex = (draft.colors || [0xFFFFFF]).map(formatHexColor);

  const fontSelect = new StringSelectMenuBuilder()
    .setCustomId(`zcust:font:${userId}`)
    .setPlaceholder('Select Discord font...')
    .addOptions(Object.entries(DISCORD_FONTS).map(([key, m]) => ({
      label: m.label,
      value: key,
      description: m.desc,
      default: key === draft.font,
    })));

  const effSelect = new StringSelectMenuBuilder()
    .setCustomId(`zcust:effect:${userId}`)
    .setPlaceholder('Select name effect...')
    .addOptions(Object.entries(DISCORD_EFFECTS).map(([key, m]) => ({
      label: m.label,
      value: key,
      description: m.desc,
      default: key === draft.effect,
    })));

  const customizeTopBtn = new ButtonBuilder()
    .setCustomId(`zcust:modal:${userId}`)
    .setLabel('Customize')
    .setStyle(ButtonStyle.Secondary);

  const btnRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`zcust:modal:${userId}`).setLabel('Edit Colors').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`zcust:apply:${userId}`).setLabel('Apply').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`zcust:reset:${userId}`).setLabel('Reset').setStyle(ButtonStyle.Danger),
  );

  const gridBuf = renderStyleGridPng(draft.font, draft.effect, draft.colors);
  const gridAtt = new AttachmentBuilder(gridBuf, { name: 'namestyle-preview.png' });

  const inner = [
    v2Section([
      `**Display Name Style**`,
      `-# ${fontMeta.label} · ${effMeta.label} (${colorsHex.join(', ')})`,
    ], customizeTopBtn.toJSON()),
    v2Media('attachment://namestyle-preview.png'),
    new ActionRowBuilder().addComponents(fontSelect).toJSON(),
    new ActionRowBuilder().addComponents(effSelect).toJSON(),
    btnRow.toJSON(),
  ];

  const payload = v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
  payload.files = [gridAtt];
  return payload;
}

function buildBotCustomizeMenu(guild, userId, cfg) {
  const settingsIc = getEmoji(cfg, 'settingsIcon');
  const onIc = getEmoji(cfg, 'toggleOn');
  const offIc = getEmoji(cfg, 'toggleOff');
  const editEm = getButtonEmoji(cfg, 'editIcon', '✏️');
  const stored = getStoredBotProfile(cfg);
  const me = guild.members?.me;
  const displayName = me?.displayName || stored.nick || guild.client?.user?.username || BOT_NAME;
  const hasGuildAv = Boolean(me?.avatarURL?.());
  const hasGuildBan = Boolean(me?.bannerURL?.());
  const ns = stored.display_name_style;

  const mkEdit = (field) => {
    const b = new ButtonBuilder().setCustomId(`zcust:editfield:${userId}:${field}`).setStyle(ButtonStyle.Secondary);
    if (editEm) try { b.setEmoji(editEm); } catch (_) { b.setLabel('Edit'); }
    else b.setLabel('Edit');
    return b.toJSON();
  };

  const inner = [
    v2Text(`${settingsIc}   **Bot Customization**`),
    v2Text(`-# ${guild.name} · per-server profile & Nitro display name styles`),
    v2Separator(true, 1),
    v2Section([`**Server Avatar:** ${hasGuildAv ? `${onIc} Custom` : `${offIc} Default`}`], mkEdit('avatar')),
    v2Section([`**Server Banner:** ${hasGuildBan ? `${onIc} Custom` : `${offIc} Default`}`], mkEdit('banner')),
    v2Section([`**Server Bio:** ${stored.bio ? `${onIc} Set` : `${offIc} Off`}`, ...(stored.bio ? [`-# ${stored.bio.slice(0, 80)}`] : [])], mkEdit('bio')),
    v2Section([`**Display Name:** \`${displayName}\``], mkEdit('name')),
    v2Section([
      `**Display Name Style:** ${ns ? `${onIc} ${DISCORD_FONTS[ns.font]?.label || ns.font} · ${DISCORD_EFFECTS[ns.effect]?.label || ns.effect}` : `${offIc} Default`}`,
    ], new ButtonBuilder().setCustomId(`zcust:openstudio:${userId}`).setLabel('Customize').setStyle(ButtonStyle.Secondary).toJSON()),
    v2Separator(true, 1),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`zcust:resetall:${userId}`).setLabel('Reset All').setStyle(ButtonStyle.Danger)
    ).toJSON(),
  ];

  return v2Payload([v2Container(inner, getEmbedColor(cfg))], {
    guildId: guild.id,
    allowedMentions: { parse: [] },
  });
}

function buildEditFieldModal(field, stored) {
  const titles = {
    avatar: 'Set Server Bot Avatar',
    banner: 'Set Server Bot Banner',
    bio:    'Set Server Bot Bio',
    name:   'Set Server Display Name',
  };
  const modal = new ModalBuilder()
    .setCustomId(`zcust:fieldmodal:${field}`)
    .setTitle(titles[field] || 'Customize Bot');

  if (field === 'avatar' || field === 'banner') {
    const upload = new FileUploadBuilder()
      .setCustomId('image')
      .setRequired(false)
      .setMaxValues(1);
    const urlInput = new TextInputBuilder()
      .setCustomId('url')
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setPlaceholder('Or paste https://... PNG/JPG/WEBP/GIF URL ("reset" to clear)');
    modal.addLabelComponents(
      new LabelBuilder().setLabel(`Upload ${field === 'avatar' ? 'Avatar' : 'Banner'} Image / GIF`).setFileUploadComponent(upload),
      new LabelBuilder().setLabel('Or Image URL (optional, type "reset" to clear)').setTextInputComponent(urlInput)
    );
  } else if (field === 'bio') {
    const bioInput = new TextInputBuilder()
      .setCustomId('bio')
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(false)
      .setMaxLength(190)
      .setValue(stored.bio || '')
      .setPlaceholder('Enter server About Me bio (leave empty to clear)');
    modal.addLabelComponents(new LabelBuilder().setLabel('Server Bio (max 190 chars)').setTextInputComponent(bioInput));
  } else {
    const nameInput = new TextInputBuilder()
      .setCustomId('name')
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setMaxLength(32)
      .setValue(stored.base_name || stored.nick || '')
      .setPlaceholder('Enter display name (leave empty to reset)');
    const fontSelect = new StringSelectMenuBuilder()
      .setCustomId('unicode_font')
      .setRequired(false)
      .addOptions(Object.entries(UNICODE_STYLE_META).map(([k, m]) => ({
        label: `${m.label} (${m.sample})`,
        value: k,
        default: (stored.unicode_style || 'plain') === k,
      })));
    modal.addLabelComponents(
      new LabelBuilder().setLabel('Display Name / Nickname').setTextInputComponent(nameInput),
      new LabelBuilder().setLabel('Optional Text Font Style').setStringSelectMenuComponent(fontSelect)
    );
  }
  return modal;
}

function buildNameStyleModal(draft) {
  const modal = new ModalBuilder()
    .setCustomId('zcust:modal:submit')
    .setTitle('Customize Name Style');

  const fontMenu = new StringSelectMenuBuilder()
    .setCustomId('font')
    .setRequired(true)
    .addOptions(Object.entries(DISCORD_FONTS).map(([key, m]) => ({
      label: m.label,
      value: key,
      default: key === draft.font,
    })));

  const effMenu = new StringSelectMenuBuilder()
    .setCustomId('effect')
    .setRequired(true)
    .addOptions(Object.entries(DISCORD_EFFECTS).map(([key, m]) => ({
      label: m.label,
      value: key,
      default: key === draft.effect,
    })));

  const hexStr = (draft.colors || [0x6B0000, 0xFF5555]).map(formatHexColor).join(', ');
  const colorsInput = new TextInputBuilder()
    .setCustomId('colors')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setPlaceholder('#6B0000, #FF5555')
    .setValue(hexStr)
    .setMaxLength(64);

  modal.addLabelComponents(
    new LabelBuilder().setLabel('Font').setStringSelectMenuComponent(fontMenu),
    new LabelBuilder().setLabel('Effect').setStringSelectMenuComponent(effMenu),
    new LabelBuilder()
      .setLabel('Colors')
      .setDescription('Separate colors with commas. Use 2 for Gradient, 5 for Prism, or 1 for other effects.')
      .setTextInputComponent(colorsInput)
  );
  return modal;
}

async function handleCustomizeInteraction(interaction) {
  const cid = interaction.customId || '';
  if (!cid.startsWith('zcust:')) return false;

  if (!interaction.guild) return true;
  const gid = interaction.guild.id;
  const cfg = DB.getConfig(gid);
  const check = getEmoji(cfg, 'check');
  const cross = getEmoji(cfg, 'cross');

  if (!isOwnerOrAdmin(interaction.member, cfg)) {
    await replyV2(interaction, v2Notice(`${cross}   only admins or the server owner can customize ${BOT_NAME}.`), { ephemeral: true });
    return true;
  }

  const parts = cid.split(':');
  const action = parts[1];
  const ownerUid = parts[2];

  if (interaction.isModalSubmit() && cid.startsWith('zcust:fieldmodal:')) {
    const field = parts[2];
    const stored = getStoredBotProfile(cfg);
    await interaction.deferReply({ ephemeral: true });
    let opts = {};
    if (field === 'avatar' || field === 'banner') {
      const uploaded = interaction.fields.getUploadedFiles('image', false)?.first()?.url || '';
      const rawUrl = (interaction.fields.getTextInputValue('url') || '').trim();
      if (['reset', 'clear'].includes(rawUrl.toLowerCase())) {
        opts = field === 'avatar' ? { resetAvatar: true } : { resetBanner: true };
      } else if (uploaded || rawUrl) {
        opts = field === 'avatar' ? { avatarUrl: uploaded || rawUrl } : { bannerUrl: uploaded || rawUrl };
      } else {
        await replyV2(interaction, v2Notice(`${cross}   upload an image/GIF, paste a URL, or type \`reset\`.`), { ephemeral: true });
        return true;
      }
    } else if (field === 'bio') {
      const bio = (interaction.fields.getTextInputValue('bio') || '').trim();
      opts = bio ? { bio } : { resetBio: true };
    } else if (field === 'name') {
      const name = (interaction.fields.getTextInputValue('name') || '').trim();
      const unicodeStyle = interaction.fields.getStringSelectValues('unicode_font')?.[0] || stored.unicode_style || 'plain';
      opts = name ? { name, unicodeStyle } : { resetName: true };
    }
    const res = await applyGuildBotProfile(interaction.guild, interaction.user, opts);
    await replyV2(interaction, v2Notice(res.ok ? `${check}   updated ${BOT_NAME}'s server **${field}**.` : `${cross}   ${res.error}`), { ephemeral: true });
    return true;
  }

  if (interaction.isModalSubmit() && cid === 'zcust:modal:submit') {
    const fontKey = interaction.fields.getStringSelectValues('font')?.[0] || 'gg_sans';
    const effectKey = interaction.fields.getStringSelectValues('effect')?.[0] || 'solid';
    const colorsRaw = interaction.fields.getTextInputValue('colors');

    const colorCheck = parseStyleColors(colorsRaw, effectKey);
    if (!colorCheck.ok) {
      await replyV2(interaction, v2Notice(`${cross}   ${colorCheck.error}`), { ephemeral: true });
      return true;
    }

    const draft = getStudioDraft(gid, interaction.user.id, cfg);
    draft.font = fontKey;
    draft.effect = effectKey;
    draft.colors = colorCheck.colors;

    await interaction.deferReply({ ephemeral: true });
    const res = await applyGuildBotProfile(interaction.guild, interaction.user, {
      nameStyle: { font: fontKey, effect: effectKey, colors: colorCheck.colors },
    });
    if (!res.ok) {
      await replyV2(interaction, v2Notice(`${cross}   ${res.error}`), { ephemeral: true });
      return true;
    }
    const fontLabel = DISCORD_FONTS[fontKey]?.label || fontKey;
    const effLabel = DISCORD_EFFECTS[effectKey]?.label || effectKey;
    await replyV2(interaction, v2Notice(
      `${check}   applied **${fontLabel} · ${effLabel}** (${colorCheck.colors.map(c => `\`${formatHexColor(c)}\``).join(', ')}) to ${BOT_NAME} in **${interaction.guild.name}**.`
    ), { ephemeral: true });
    return true;
  }

  if (ownerUid && ownerUid !== 'submit' && ownerUid !== interaction.user.id) {
    await replyV2(interaction, v2Notice(`${cross}   run \`/customize namestyle\` yourself to edit.`), { ephemeral: true });
    return true;
  }

  const draft = getStudioDraft(gid, interaction.user.id, cfg);

  if (interaction.isStringSelectMenu()) {
    const chosen = interaction.values?.[0];
    if (action === 'font' && DISCORD_FONTS[chosen]) {
      draft.font = chosen;
    } else if (action === 'effect' && DISCORD_EFFECTS[chosen]) {
      draft.effect = chosen;
      // Adapt color count cleanly for preview when switching effect
      if (chosen === 'gradient' && draft.colors.length < 2) {
        draft.colors = [draft.colors[0] || 0x6B0000, 0xFF5555];
      } else if (chosen === 'prism' && draft.colors.length < 3) {
        draft.colors = [0xD52D00, 0xFF9A56, 0xFFFFFF, 0xD362A4, 0x9B5DE5];
      } else if (!['gradient', 'prism'].includes(chosen) && draft.colors.length > 1) {
        draft.colors = [draft.colors[0]];
      }
    }
    await interaction.update(buildNameStyleStudioMessage(interaction.guild, interaction.user.id, cfg)).catch(() => {});
    return true;
  }

  if (interaction.isButton()) {
    if (action === 'editfield') {
      const field = parts[3];
      await interaction.showModal(buildEditFieldModal(field, getStoredBotProfile(cfg)));
      return true;
    }
    if (action === 'resetall') {
      await interaction.deferReply({ ephemeral: true });
      const res = await resetGuildBotProfile(interaction.guild, interaction.user);
      STUDIO_DRAFTS.delete(`${gid}:${interaction.user.id}`);
      await replyV2(interaction, v2Notice(res.ok ? `${check}   reset all server customizations for ${BOT_NAME}.` : `${cross}   ${res.error}`), { ephemeral: true });
      return true;
    }
    if (action === 'openstudio') {
      await interaction.reply({
        ...buildNameStyleStudioMessage(interaction.guild, interaction.user.id, cfg),
        ephemeral: true,
      }).catch(() => {});
      return true;
    }
    if (action === 'modal') {
      await interaction.showModal(buildNameStyleModal(draft));
      return true;
    }
    if (action === 'apply') {
      await interaction.deferReply({ ephemeral: true });
      const res = await applyGuildBotProfile(interaction.guild, interaction.user, {
        nameStyle: { font: draft.font, effect: draft.effect, colors: draft.colors },
      });
      await replyV2(interaction, v2Notice(
        res.ok
          ? `${check}   applied **${DISCORD_FONTS[draft.font]?.label} · ${DISCORD_EFFECTS[draft.effect]?.label}** to ${BOT_NAME}.`
          : `${cross}   ${res.error}`
      ), { ephemeral: true });
      return true;
    }
    if (action === 'reset') {
      await interaction.deferReply({ ephemeral: true });
      const res = await applyGuildBotProfile(interaction.guild, interaction.user, { resetNameStyle: true });
      STUDIO_DRAFTS.delete(`${gid}:${interaction.user.id}`);
      await replyV2(interaction, v2Notice(
        res.ok ? `${check}   reset ${BOT_NAME}'s display name style in **${interaction.guild.name}**.` : `${cross}   ${res.error}`
      ), { ephemeral: true });
      return true;
    }
  }

  return true;
}

function buildCustomizeViewPanel(guild, cfg, userId = null) {
  const sp = getEmoji(cfg, 'sparkle');
  const pin = getEmoji(cfg, 'pin');
  const me = guild.members?.me;
  const stored = getStoredBotProfile(cfg);
  const px = getPrefix(cfg);

  const displayName = me?.displayName || stored.nick || guild.client?.user?.username || BOT_NAME;
  const guildAv = me?.avatarURL?.({ size: 512, forceStatic: false }) || null;
  const guildBan = me?.bannerURL?.({ size: 1024, forceStatic: false }) || null;
  const ns = stored.display_name_style;
  const nsSummary = ns
    ? `\`${DISCORD_FONTS[ns.font]?.label || ns.font}\` · \`${DISCORD_EFFECTS[ns.effect]?.label || ns.effect}\` (${(ns.colors || []).map(c => `\`${formatHexColor(c)}\``).join(' ')})`
    : '*default (none)*';

  const lines = [
    `${sp}   **display name**  ·  \`${displayName}\``,
    `${sp}   **nitro name style**  ·  ${nsSummary}`,
    `${sp}   **server bio**  ·  ${stored.bio ? `> *${stored.bio}*` : '*default*'}`,
    `${pin}   **server avatar**  ·  ${guildAv ? `[custom image](${guildAv})` : '*using global avatar*'}`,
    `${pin}   **server banner**  ·  ${guildBan ? `[custom banner](${guildBan})` : '*using global banner*'}`,
  ];

  const studioBtn = new ButtonBuilder()
    .setCustomId(`zcust:openstudio:${userId || ''}`)
    .setLabel('Customize Name Style')
    .setStyle(ButtonStyle.Primary);

  return v2ModPanel({
    title: `${sp}   **bot server profile  ·  ${guild.name}**`,
    subtitle: 'per-server avatar, banner, bio & nitro display name styles',
    body: lines.join('\n'),
    thumbnailUrl: guildAv || me?.displayAvatarURL?.({ size: 256 }) || null,
    imageUrl: guildBan || null,
    innerRows: [new ActionRowBuilder().addComponents(studioBtn)],
    footer: `customize via /customize or ${px}customize <avatar|banner|bio|name|namestyle|reset>`,
    accentColor: getEmbedColor(cfg),
  });
}

function buildStyleCatalogPanel(cfg) {
  const sp = getEmoji(cfg, 'sparkle');
  const px = getPrefix(cfg);
  const fontLines = Object.entries(DISCORD_FONTS)
    .map(([k, m]) => `\`${k}\` (${m.label})`)
    .join('  ·  ');
  const effLines = Object.entries(DISCORD_EFFECTS)
    .map(([k, m]) => `\`${k}\` (${m.label})`)
    .join('  ·  ');

  return v2ModPanel({
    title: `${sp}   **discord nitro display name styles**`,
    body:
      `**12 fonts**\n${fontLines}\n\n` +
      `**7 effects**\n${effLines}\n\n` +
      `**usage**\n` +
      `▸ \`/customize namestyle\` *(opens interactive studio + modal)*\n` +
      `▸ \`${px}customize namestyle <font> <effect> <#hex1,#hex2>\``,
    footer: 'gradient uses 2 colors · prism uses up to 5 · others use 1',
    accentColor: getEmbedColor(cfg),
  });
}

module.exports = {
  DISCORD_FONTS,
  DISCORD_EFFECTS,
  STYLE_META: UNICODE_STYLE_META,
  UNICODE_STYLE_META,
  stylizeDisplayName,
  normalizeFontKey,
  normalizeEffectKey,
  parseStyleColors,
  renderStyleBarPng,
  renderStyleGridPng,
  fetchImageDataUri,
  getStoredBotProfile,
  applyGuildBotProfile,
  resetGuildBotProfile,
  applyGlobalBotProfile,
  buildBotCustomizeMenu,
  buildNameStyleStudioMessage,
  buildNameStyleModal,
  handleCustomizeInteraction,
  buildCustomizeViewPanel,
  buildStyleCatalogPanel,
};
