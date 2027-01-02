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

// Hardcoded Developer Portal Application Emojis (also auto-refreshed on startup via /setup emojis sync)
const FALLBACK_EMOJIS = Object.freeze({
  modHammer:   '<:zuko_hammer:1582770742129332234>',
  modBan:      '<:zuko_ban_silver:1582770706544861196>',
  modCuffs:    '<:zuko_cuffs:1582770717861085346>',
  modWarn:     '<:zuko_warn:1582770763356836011>',
  modHazard:   '<:zuko_hazard:1582770745006620754>',
  modExcl:     '<:zuko_excl:1582770730171506749>',
  modInfo:     '<:zuko_info:1582770747934384288>',
  modLock:     '<:zuko_lock:1582770750765400234>',
  modUnlock:   '<:zuko_unlock:1582770760001261719>',
  modDelete:   '<:zuko_delete:1582770727155933194>',
  modMail:     '<:zuko_mail:1582770753248432233>',
  modShield:   '<:zuko_shield:1582770756771782727>',
  modEye:      '<a:zuko_eye:1582770737775779912>',
  modChat:     '<:zuko_chat:1582770713943613713>',
  bell:        '<:zuko_bell:1582770710777176074>',
  announce:    '<:zuko_announce:1582770703462039603>',

  check:       '<:zuko_check:1582771053577379940>',
  verified:    '<a:zuko_verified:1582771085680713728>',
  verifiedBlk: '<a:zuko_verified_b:1582771090512421066>',
  cross:       '<:zuko_cross1:1586539906476539924>',
  toggleOn:    '<:zuko_check:1582771053577379940>',
  toggleOff:   '<:zuko_cross1:1586539906476539924>',
  editIcon:    '',
  settingsIcon:'<:zuko_shield:1582770756771782727>',
  prevArrow:   '',
  nextArrow:   '',
  boostIcon:   '<:zuko_sparkle:1582771259064848565>',
  filterIcon:  '<:zuko_shield:1582770756771782727>',
  antiraidIcon:'<:zuko_shield:1582770756771782727>',
  num1:        '`1`',
  num2:        '`2`',
  num3:        '`3`',
  num4:        '`4`',
  num5:        '`5`',
  pin:         '<:zuko_pin:1582771072850460734>',
  scroll:      '<:zuko_scroll:1582771076142727228>',
  folder:      '<:zuko_folder:1582771059923361942>',
  seen:        '<:zuko_seen:1582771078802182355>',
  key:         '<a:zuko_key:1582771066579718144>',
  lockHeart:   '<:zuko_lock_heart:1582771069696090303>',
  globe:       '<a:zuko_globe:1582771064075980941>',
  arrow:       '<a:zuko_arrow:1582771050175926353>',

  mic:         '<:zuko_mic:1582771253566243069>',
  micOff:      '<:zuko_mic_off:1582771256363585690>',
  vc:          '<:zuko_vc:1582771275095347281>',
  headphones:  '<:zuko_headphones:1582771250734956635>',
  crown:       '<:zuko_crown:1582771233806622851>',
  crownAnim:   '<a:zuko_crown_w:1582771247245426818>',
  crownBlk:    '<:zuko_crown_b:1582771237258789005>',
  star:        '<:zuko_star:1582771263120875701>',
  starOut:     '<:zuko_star_out:1582771265989644459>',
  starsTrio:   '<:zuko_stars_trio:1582771269051351231>',
  sparkle:     '<:zuko_sparkle:1582771259064848565>',
  twinkle:     '<a:zuko_twinkle:1582771272243351582>',

  braceL:      '<:zuko_brace_l:1582771355202355343>',
  braceR:      '<:zuko_brace_r:1582771358058684456>',
  swirlL:      '<:zuko_swirl_l:1582771395606356048>',
  swirlR:      '<:zuko_swirl_r:1582771398664003696>',
  loop:        '<:zuko_loop:1582771382817792162>',
  ribbon:      '<:zuko_ribbon:1582771390178656427>',
  bowTiny:     '<:zuko_bow_tiny:1582771351863959642>',
  heartOut:    '<a:zuko_heart_out:1582771367630209125>',
  heartSlash:  '<:zuko_heart_slash:1582771370603970590>',
  heartDot:    '<:zuko_heart_dot:1582771364027301998>',
  dash:        '<:zuko_dash:1582771360764141618>',
  kaomojiDot:  '<:zuko_kaomoji_dot:1582771373640515716>',
  kaomojiWave: '<a:zuko_kaomoji_wave:1582771376631062690>',
  spider:      '<:zuko_spider:1582771392909414571>',
  wingL:       '<a:zuko_wing_l:1582771404108070922>',
  wingR:       '<a:zuko_wing_r:1582771409124462763>',
  leaf:        '<a:zuko_leaf:1582771379286184016>',
  moon:        '<:zuko_moon:1582771386902913064>',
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
