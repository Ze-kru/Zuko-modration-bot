'use strict';

const BOT_NAME = 'Zuko';
const PREFIX   = process.env.PREFIX || '-';
const OWNER_ID = process.env.OWNER_ID || '';

// Single general plain embed color — overridden per-guild via /setup color
const DEFAULT_EMBED_COLOR = 0x18191C;

const COMPONENTS_V2_FLAG = 32768; // MessageFlags.IsComponentsV2 (1 << 15)
const EPHEMERAL_FLAG     = 64;    // MessageFlags.Ephemeral (1 << 6)

const IGNORE_CATEGORIES = Object.freeze({
  leveling: { label: 'Leveling (Text & VC)', desc: 'Skip XP & level-up tracking in these channels' },
  messages: { label: 'Message Stats',        desc: 'Exclude channels from message stat counting' },
});

// Portal emoji filename -> slot key mapping (auto-synced from Discord Application Emojis)
const PORTAL_EMOJI_NAMES = Object.freeze({
  // Moderation
  modHammer:   'zuko_hammer',
  modBan:      'zuko_ban_silver',
  modCuffs:    'zuko_cuffs',
  modWarn:     'zuko_warn',
  modHazard:   'zuko_hazard',
  modExcl:     'zuko_excl',
  modInfo:     'zuko_info',
  modLock:     'zuko_lock',
  modUnlock:   'zuko_unlock',
  modDelete:   'zuko_delete',
  modMail:     'zuko_mail',
  modShield:   'zuko_shield',
  modEye:      'zuko_eye',
  modChat:     'zuko_chat',
  bell:        'zuko_bell',
  announce:    'zuko_announce',

  // Status & UI
  check:       'zuko_check',
  verified:    'zuko_verified',
  verifiedBlk: 'zuko_verified_b',
  cross:       'zuko_cross1',
  toggleOn:    'zuko_toggle_on',
  toggleOff:   'zuko_toggle_off',
  editIcon:    'zuko_edit',
  settingsIcon:'zuko_settings',
  prevArrow:   'zuko_prev',
  nextArrow:   'zuko_next',
  boostIcon:   'zuko_boost',
  filterIcon:  'zuko_filter',
  antiraidIcon:'zuko_antiraid',
  num1:        'zuko_num_1',
  num2:        'zuko_num_2',
  num3:        'zuko_num_3',
  num4:        'zuko_num_4',
  num5:        'zuko_num_5',
  pin:         'zuko_pin',
  scroll:      'zuko_scroll',
  folder:      'zuko_folder',
  seen:        'zuko_seen',
  key:         'zuko_key',
  lockHeart:   'zuko_lock_heart',
  globe:       'zuko_globe',
  arrow:       'zuko_arrow',

  // Leveling & Voice
  mic:         'zuko_mic',
  micOff:      'zuko_mic_off',
  vc:          'zuko_vc',
  headphones:  'zuko_headphones',
  crown:       'zuko_crown',
  crownAnim:   'zuko_crown_w',
  crownBlk:    'zuko_crown_b',
  star:        'zuko_star',
  starOut:     'zuko_star_out',
  starsTrio:   'zuko_stars_trio',
  sparkle:     'zuko_sparkle',
  twinkle:     'zuko_twinkle',

  // Plain Aesthetic & Framing
  braceL:      'zuko_brace_l',
  braceR:      'zuko_brace_r',
  swirlL:      'zuko_swirl_l',
  swirlR:      'zuko_swirl_r',
  loop:        'zuko_loop',
  ribbon:      'zuko_ribbon',
  bowTiny:     'zuko_bow_tiny',
  heartOut:    'zuko_heart_out',
  heartSlash:  'zuko_heart_slash',
  heartDot:    'zuko_heart_dot',
  dash:        'zuko_dash',
  kaomojiDot:  'zuko_kaomoji_dot',
  kaomojiWave: 'zuko_kaomoji_wave',
  spider:      'zuko_spider',
  wingL:       'zuko_wing_l',
  wingR:       'zuko_wing_r',
  leaf:        'zuko_leaf',
  moon:        'zuko_moon',
});

// Clean monochrome text fallbacks when Developer Portal emojis have not synced yet
const FALLBACK_EMOJIS = Object.freeze({
  modHammer:   '✦',
  modBan:      '✦',
  modCuffs:    '✦',
  modWarn:     '!',
  modHazard:   '!',
  modExcl:     '!',
  modInfo:     '·',
  modLock:     '✦',
  modUnlock:   '✦',
  modDelete:   '✕',
  modMail:     '✦',
  modShield:   '✦',
  modEye:      '✦',
  modChat:     '✦',
  bell:        '✦',
  announce:    '✦',

  check:       '✓',
  verified:    '✓',
  verifiedBlk: '✓',
  cross:       '✕',
  toggleOn:    '',
  toggleOff:   '',
  editIcon:    '',
  settingsIcon:'✦',
  prevArrow:   '',
  nextArrow:   '',
  boostIcon:   '✦',
  filterIcon:  '✦',
  antiraidIcon:'✦',
  num1:        '`1`',
  num2:        '`2`',
  num3:        '`3`',
  num4:        '`4`',
  num5:        '`5`',
  pin:         '·',
  scroll:      '·',
  folder:      '·',
  seen:        '·',
  key:         '◈',
  lockHeart:   '✦',
  globe:       '✦',
  arrow:       '›',

  mic:         '✦',
  micOff:      '✕',
  vc:          '✦',
  headphones:  '✦',
  crown:       '✦',
  crownAnim:   '✦',
  crownBlk:    '✦',
  star:        '★',
  starOut:     '☆',
  starsTrio:   '✦',
  sparkle:     '✦',
  twinkle:     '✦',

  braceL:      '‹',
  braceR:      '›',
  swirlL:      '«',
  swirlR:      '»',
  loop:        '·',
  ribbon:      '✦',
  bowTiny:     '✦',
  heartOut:    '♡',
  heartSlash:  '♡',
  heartDot:    '·',
  dash:        '—',
  kaomojiDot:  '·',
  kaomojiWave: '~',
  spider:      '✦',
  wingL:       '‹',
  wingR:       '›',
  leaf:        '✦',
  moon:        '☾',
});

// Mutable live registry populated at startup / via /setup emojis sync
const EMOJIS = { ...FALLBACK_EMOJIS };

function applyPortalEmojis(appEmojiList = []) {
  const byName = new Map();
  for (const e of appEmojiList) {
    if (!e?.name || !e?.id) continue;
    const tag = `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>`;
    byName.set(String(e.name).toLowerCase(), tag);
  }
  let bound = 0;
  for (const [slot, portalName] of Object.entries(PORTAL_EMOJI_NAMES)) {
    const hit = byName.get(portalName.toLowerCase());
    if (hit) {
      EMOJIS[slot] = hit;
      bound++;
    } else {
      EMOJIS[slot] = FALLBACK_EMOJIS[slot];
    }
  }
  return { bound, total: Object.keys(PORTAL_EMOJI_NAMES).length };
}

module.exports = {
  BOT_NAME,
  PREFIX,
  OWNER_ID,
  DEFAULT_EMBED_COLOR,
  COMPONENTS_V2_FLAG,
  EPHEMERAL_FLAG,
  IGNORE_CATEGORIES,
  PORTAL_EMOJI_NAMES,
  FALLBACK_EMOJIS,
  EMOJIS,
  applyPortalEmojis,
};
