# Zuko Bot Embed & UI Styling Guide

Zuko uses **Discord Components V2** exclusively across moderation panels, action/audit logs, configuration views, `/help`, `/whois`, leveling, anti-nuke/anti-raid alerts, filters, and notice replies — avoiding legacy multi-color embed bars in favor of a single configurable plain card style paired with monochrome custom emojis.

---

## 1. Core Design Philosophy

- **Components V2 Only (`type: 17`)**: Panels are built as top-level V2 Containers (`COMPONENTS_V2_FLAG = 32768`, i.e. `1 << 15`), never legacy `embeds: [...]` (except when a server explicitly uploads custom Discohook/legacy embed JSON for `/template` or `/conf welcome set-json`).
- **Single General Color (No Status Colors)**:
  - Default general accent color: `DEFAULT_EMBED_COLOR = 0x18191C` (defined in `src/constants.js`).
  - Per-guild override via `/conf color hex:#XXXXXX` (or `hex:reset`, or `-conf color #18191C`), stored in `guild_config[guildId].embed_color`.
  - There are **no** green/red/yellow status colors. Success, warnings, errors, kicks, bans, mutes, and logs all share the same configured `embed_color`.
  - `v2Payload` automatically runs `applyGuildColor()` so every `type: 17` container receives the guild's configured color unless `preserveColors: true` is passed.
- **Visual Meaning Through Monochrome Custom Emojis**: Clarity between actions/states comes from Zuko's monochrome custom portal emojis (`zuko_*`) rather than color changes.
- **Airy Plain Typography**: Clean lowercase titles, triple-space padding between icon and bold labels, middle-dot separators (`·`), subtext headers/footers (`-# ...`), and breathing room between sections (`dividers: false`, `spacing: 1`).

---

## 2. Components V2 Primitives (`src/v2.js`)

| Helper | Discord Type | Output Shape | Purpose |
| :--- | :---: | :--- | :--- |
| `v2Container(components, accentColor)` | `17` | `{ type: 17, accent_color, components }` | Root bordered card container |
| `v2Text(content)` | `10` | `{ type: 10, content }` | Markdown text display block |
| `v2Separator(divider, spacing)` | `14` | `{ type: 14, divider, spacing }` | Vertical spacer (`divider = false`, `spacing = 1`) or hairline (`divider = true`) |
| `v2Section(lines, accessory)` | `9` | `{ type: 9, components, accessory }` | Text block paired with a thumbnail (`type: 11`) or button |
| `v2Thumbnail(url)` | `11` | `{ type: 11, media: { url } }` | Side thumbnail inside a `v2Section` |
| `v2Media(url)` | `12` | `{ type: 12, items: [{ media: { url } }] }` | Full-width banner or proof image |

### Message Flags & Senders (`src/v2.js` & `src/constants.js`)
- `COMPONENTS_V2_FLAG = 32768` (`1 << 15`)
- `EPHEMERAL_FLAG = 64` (`1 << 6`)
- `v2Payload(components, { ephemeral, allowedMentions, guildId, preserveColors })` applies `applyGuildColor`, sets `flags` (`32768` or `32768 | 64`), and passes `allowedMentions`.
- `replyV2(interactionOrMsg, components, opts)` automatically chooses `editReply` (if deferred/replied), `reply` (slash interaction with optional `fetchReply`), or `message.reply`.
- `sendV2(target, components, opts)` sends a V2 payload to any text channel or DM target.

---

## 3. Standard Card Builders

### `v2Panel(opts)` / `v2ModPanel(opts)`
`v2ModPanel(opts)` calls `v2Panel({ ...opts, dividers: opts.dividers ?? false })` so sections are separated by clean blank spacing (`v2Separator(false, 1)`) instead of horizontal rules by default.

**Options object:**
- `bannerUrl`: optional full-width `v2Media` image placed at the top
- `title`: primary header string (usually `${emoji}   **lowercase title**`)
- `subtitle`: optional subtext rendered directly below title as `-# ${subtitle}`
- `thumbnailUrl`: optional side avatar/icon attached to the header via `v2Section` + `v2Thumbnail`
- `body`: main markdown text block
- `sections`: array of additional text blocks or raw V2 nodes inserted cleanly with `v2Separator(dividers, 1)` between them
- `imageUrl`: optional `v2Media` proof/attachment image below body/sections
- `footer`: small bottom caption rendered as `-# ${footer}` after an invisible spacer
- `innerRows`: action rows (`ActionRowBuilder` serialized via `toJSON()`) placed inside the `type: 17` container
- `outerRows`: action rows placed below the container
- `accentColor`: defaults to `DEFAULT_EMBED_COLOR` (`0x18191C`), then overlaid with guild `embed_color` by `v2Payload`

```js
return v2ModPanel({
  title: `${icon}   **case #${c.case_num}  ·  ${label}**`,
  subtitle: `target  ·  ${who}`,
  body: lines.join('\n'),
  imageUrl: isImg ? c.proof_url : null,
  footer: `id ${c.target_id}  ·  <t:${unix}:f>`,
  accentColor: getEmbedColor(cfg),
});
```

### `v2Notice(text, accentColor = DEFAULT_EMBED_COLOR)`
Used for command confirmations, validation errors, permission denials, and short auto-deleting filter notices:
```js
[v2Container([v2Text(text)], accentColor)]
```
Example:
```js
v2Notice(`${getEmoji(cfg, 'check')}   **staff role** set to <@&${role.id}>.`)
```

---

## 4. Typography & Plain Formatting Helpers (`src/utils.js`)

Zuko follows consistent spacing and Markdown conventions:

- **Lowercase Headings & Labels**: Titles, section labels, and footers are lowercase (e.g., `**case #12  ·  ban**`, `**zuko config  ·  moderation**`, `**target**`, `**moderator**`, `**reason**`).
- **Triple-Space Icon Gap**: Emojis before headings or list items are followed by three spaces:
  ```
  ${icon}   **label**  ·  value
  ```
- **Double-Space Middle Dot Separator (`  ·  `)**: Used inline between key/value fields, subtitles, and footer metadata (or `   |   ` when pairing two short fields on one line).
- **Subtext Captions (`-# ...`)**: Used for subtitles under headings, footer metadata, and hint lines.
- **Blockquote Reasons (`> *...*`)**: Moderation reasons and case notes are placed on their own line below a blank line using italicized blockquotes:
  ```markdown
  📜   **reason**
  > *Spamming phishing links in general*
  ```
- **Helper Utilities in `src/utils.js`**:
  - `plainHeader(cfg, title, iconKey = 'sparkle', trailKey = null)` -> `${icon}   **${title}**   ${trail}`
  - `plainLine(cfg, iconKey, label, value)` -> `${icon}   **${label}**  ·  ${value}`
  - `plainSub(text)` -> `-# ${text}`
  - `plainDivider(cfg)` -> `.  ${loop}  ｡  ${loop}  ｡  ${loop}  .` (or `·   ⌒   ·   ⌒   ·` fallback)

---

## 5. Monochrome Custom Emoji System (`src/constants.js`)

- Zuko maintains **58 custom application emojis** named `zuko_*` across four groups:
  - **Moderation**: `modHammer`, `modBan`, `modCuffs`, `modWarn`, `modHazard`, `modExcl`, `modInfo`, `modLock`, `modUnlock`, `modDelete`, `modMail`, `modShield`, `modEye`, `modChat`, `bell`, `announce`
  - **Status & UI**: `check`, `verified`, `verifiedBlk`, `cross`, `pin`, `scroll`, `folder`, `seen`, `key`, `lockHeart`, `globe`, `arrow`
  - **Leveling & Voice**: `mic`, `micOff`, `vc`, `headphones`, `crown`, `crownAnim`, `crownBlk`, `star`, `starOut`, `starsTrio`, `sparkle`, `twinkle`
  - **Plain Aesthetic & Framing**: `braceL`, `braceR`, `swirlL`, `swirlR`, `loop`, `ribbon`, `bowTiny`, `heartOut`, `heartSlash`, `heartDot`, `dash`, `kaomojiDot`, `kaomojiWave`, `spider`, `wingL`, `wingR`, `leaf`, `moon`
- `FALLBACK_EMOJIS` hardcodes the Discord Developer Portal emoji IDs so embeds work immediately offline or before sync; `applyPortalEmojis()` refreshes `EMOJIS` on `ClientReady` and via `/conf emojis sync`.
- Guilds can override any slot via `/conf emojis set` or inspect them with `/conf emojis list`.
- Always resolve emojis through `getEmoji(cfg, slotKey)` so per-guild overrides are respected.

---

## 6. Interactive Panels & Navigation Styling

- Multi-tab panels (`/help`, `/conf view`, `/whois`, `/modlogs`) place `ActionRowBuilder` button rows **inside** the V2 container (`innerRows`).
- **Active tab highlight**: Current active tab uses `ButtonStyle.Primary` (optional `emoji: parseEmojiObject(...)`); inactive tabs use `ButtonStyle.Secondary` (`src/configView.js`, `src/help.js`, `src/features/whois.js`).
- **Expired collectors**: Disable interactive buttons on timeout (`setDisabled(true)`).
- **Safe Mentions**: Configuration, modlog, appeal, and status panels pass `allowedMentions: { parse: [] }` so `<@user>` and `<@&role>` tags render cleanly without unwanted mass pings.

---

## 7. Quick Checklist When Adding a New Embed / Response

1. Build cards with `v2ModPanel({ title, subtitle, body, sections, imageUrl, thumbnailUrl, footer, innerRows, accentColor: getEmbedColor(cfg) })` or `v2Notice(...)` — **pass an options object, never an array**, and always ensure at least one child component exists inside the container.
2. Never pass `v2Payload(...)` into `sendV2(...)` or `replyV2(...)` — both helpers already wrap components with `v2Payload(...)`.
3. Never hardcode green, red, or yellow hex colors — always use `getEmbedColor(cfg)` and express state with `getEmoji(cfg, 'check' | 'cross' | 'modWarn' | 'modShield' | ...)`.
4. Use lowercase headers/labels, `   ` after icons, `  ·  ` between metadata pairs, `-# ` for subtitles/footers, and `allowedMentions: { parse: [] }` when mentioning users or roles in logs/panels.
