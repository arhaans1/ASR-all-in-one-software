# Portal theme

Each member portal (community) has **one custom theme**. There are no light and dark modes, and members get no
light/dark switch anywhere: the account menu has only My profile, Install app and Sign out. A dark look is a dark theme
(the Futuristic Dark preset or the admin's own dark colours).

## Shape

`portal_settings.theme` (jsonb, null by default), checked by `parsePortalTheme` in `packages/core/src/portal-theme.ts`
(browser-safe, imported as `@asr/core/portal-theme`):

```ts
{
  preset: "warm-beige" | "soft-blush" | "crisp-white" | "futuristic-dark" | "custom",
  colors: {
    bg, surface, surfaceAlt, text, muted, primary, primaryFg, primarySoft,
    secondary, secondaryFg, link, border, success, warning, danger,   // #rrggbb
    tier: { [tierKey]: "#rrggbb" },                                    // optional
    medal: { gold, silver, bronze },
  },
  background: { type: "flat" }
            | { type: "gradient", gradient: { from, to, angle } }
            | { type: "pattern", pattern: { kind: dots|polka|grid|diagonal|dashes, color, size 8-64, opacity 0.02-0.2 } }
            | { type: "image", imageUrl: "https://…", tile },
  radius: { card: 12..16, control: 8..12 },
  font: one of the ten portal fonts,
  menus: { left: MenuStyle, top: MenuStyle },                          // optional: only what was changed
}
```

Colours must be `#rrggbb`; unknown keys anywhere are refused with the field named. Colours left out come from the
preset (Crisp White for `custom`).

## Menu styling

The **left menu** (Feed and its channels, Messages, Members, groups, links; the drawer on phones) and the **top menu**
(Feed, Courses, Events, Leaderboard and the menu tabs; the bottom tabs on phones) are styled apart, in `theme.menus`
(`packages/core/src/portal-menus.ts`, exported from `@asr/core/portal-theme`):

| Field | What | Left default | Top default |
|---|---|---|---|
| `background` | Card or box behind the menu, on or off | on | off (on once it has a `backgroundColor`) |
| `backgroundColor` | Its colour | the theme's card (`surface`) | `surfaceAlt` |
| `radius` | Its corners, 0–24 px | the theme's card corners | 24 |
| `font` | One of the ten portal fonts | the theme's | the theme's |
| `size` | Text size: left 13–18 px, top 13–17 px | 15 (channels 1 px less) | 15 |
| `color` | Text | the theme's text | the theme's text |
| `bold`, `italic`, `underline` | Text style | bold | bold |
| `activeBackground`, `activeColor` | The current page | `primarySoft`, and the main colour | same |

- **Only what was set is stored.** The rest is worked out from the theme each time (`resolveMenus`), so every portal,
  old or new, gets the defaults and keeps following its own colours. On a dark page whose cards are light, the left
  card is a soft dark one (the page's colour, a little lighter), never white. Default text and highlight colours are
  moved until they reach 4.5:1 on whatever background was picked.
- **Portals without a theme** store `{ menus }` alone (`isMenusOnly`): their colours still come from Branding and the
  brand kit, and publishing it doesn't touch `brand_color`, `accent_color` or `font`.
- **Changes merge** (`mergeMenus`, `draftMenuStyles`): only the fields sent change, `null` puts a field or a whole menu
  back to its default. Sizes and corners out of range are moved into it and reported; unknown keys are refused. Saving
  the theme's colours or applying a preset keeps the menus. Two changes at once both land (an advisory lock per portal).
- **It's part of the theme's draft** (key `theme`): the same Publish and Discard.
- **Contrast** (`checkMenuContrast`): the text on its background (or the page, or the top bar, when there's none) and
  the highlighted text on its highlight, 4.5:1. A warning, not a block. A background image can't be checked.
- **Layout**: labels are cut with an ellipsis (the full name on hover). The top menu stays on one line: on a narrow bar
  the menu tabs move under More, then the padding and the icons go. Phone tabs use 10–12 px (the size less 4),
  whatever is set, in columns that fit their labels.

It's drawn by the `.portal-menu-…` rules in `globals.css` from the variables `--menu-left-…` / `--menu-top-…`
(`menuCssVars`); the Design tab's preview uses the same rules. Never give a menu item its own colour or size.

## No change on deploy

With `theme` null, the portal draws its theme from the older Branding fields (`legacyTheme`): light greys with
`brand_color` as `primary` and `accent_color` as `link`, the Branding font. That's how portals looked before, so
existing portals keep their colours, font and background. `default_theme` is still stored and returned but no longer switches palettes, and the
old `asr_pt_<sub>` cookies are ignored. Publishing a theme keeps `brand_color` = `primary`, `accent_color` = `link` and
`font` in step, so emails and other places that read the Branding colours match.

`set_portal_branding` still accepts `theme` (light, dark, system) and saves it, with no visual effect.

## Drawing it

`themeCssVars(theme)` gives the CSS variables put on the portal's wrapper (`data-portal-theme="custom"` in
`learn/[subAccountId]/layout.tsx`): `--bg`, `--surface`, `--surface-alt`, `--text`, `--muted`, `--primary`,
`--primary-fg`, `--primary-soft`, `--secondary`, `--secondary-fg`, `--link`, `--border`, `--success`, `--warning`,
`--danger`, `--medal-*`, `--radius-card`, `--radius-control`, `--font-portal`, the background (`--portal-canvas`,
`--pattern*`) and Tailwind's `--color-white` (cards) and `--color-black` (text), so the portal's existing `bg-white` /
`text-black` classes follow the theme. `data-portal-dark` is set when the cards are dark (`isDarkTheme`): it switches
`color-scheme` and shows `logo_dark_url` instead of the logo.

Type: body line height 1.6, headings 1.3; Noto Sans Devanagari loads after the theme's font for Hindi and Marathi text.
Transitions are 150–250 ms and stop with reduced motion.

## The content canvas

Every page in the portal's shell puts its content in `PortalCanvas` (`_ui/ui.tsx`): a rounded, bordered sheet in
`--sheet` (white at 88% on a light theme; the theme's own page and card colours at 92% on a dark one) over a 12px blur,
so titles, counts, date headings and toolbars never sit on the wallpaper, which stays visible in the margins. The footer
and the sign-in pages' legal links use the same `.portal-sheet` class; Messages draws its panes in the same colour. The
blur is on `.portal-sheet::before`: `backdrop-filter` on the sheet itself would trap `position: fixed` dialogs inside it.

Text uses the theme's reading colours, worked out by `portalInks(theme)`. A colour the team picked that is already
readable stays as it is; one that isn't is moved darker (lighter on a dark theme) only as far as needed, on cards, tints
and the canvas over any background:

| Variable | For | At least |
| --- | --- | --- |
| `--text` | headings, body | 7:1 |
| `--text-soft` | descriptions, sublines | 6:1 |
| `--muted` | notes, counts, times | 4.5:1 |
| `--link`, `--primary-ink`, `--success`, `--warning`, `--danger` | links and coloured text | 4.5:1 |

`--primary` stays the brand colour for fills (with `--primary-fg` on it); as text use `--primary-ink`. Colours the team
picks for tiers, badges and tags go through `inkOf()` (`_ui/ink.ts`) when drawn as text. Never use `text-black/<n>`.

Sizes: page titles 24–28px (`PageTitle`), section headings 18px (`sectionTitle`), body 15px, notes and counts 13px or
more; 12px only for bold badges and counts. `apps/web/test/portal-readability.test.ts` keeps to these, and
`apps/e2e/tests/335-portal-readability.spec.ts` measures contrast, sizes and overflow on every page.

## Contrast

`checkThemeContrast(colors)` checks text on the background and on cards, secondary text on cards and links on cards
(4.5:1), and button text on the main colour (3:1). The Design tab and `set_portal_theme` show the failing pairs; saving
needs the admin to confirm ("Save anyway" / `accept_contrast_warnings: true`). The menus have their own check ("Menu
styling").

## Editing

Courses & Community → **Design** → Theme (account admins), or MCP: `get_portal_theme`, `list_portal_theme_presets`,
`apply_portal_theme_preset`, `set_portal_theme`, `check_portal_theme_contrast`, and for the menus
`get_portal_menu_style`, `set_portal_menu_style`, `reset_portal_menu_style`. Changes are drafts until published
(docs/COMMUNITY.md "Design and drafts").
