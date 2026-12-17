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
}
```

Colours must be `#rrggbb`; unknown keys anywhere are refused with the field named. Colours left out come from the
preset (Crisp White for `custom`).

## No change on deploy

With `theme` null, the portal draws its theme from the older Branding fields (`legacyTheme`): light greys with
`brand_color` as `primary` and `accent_color` as `link`, the Branding font. That's how portals looked before, so
existing portals don't change. `default_theme` is still stored and returned but no longer switches palettes, and the
old `asr_pt_<sub>` cookies are ignored. Publishing a theme keeps `brand_color` = `primary`, `accent_color` = `link` and
`font` in step, so emails and other places that read the Branding colours match.

`set_portal_branding` still accepts `theme` (light, dark, system) and saves it, with no visual effect.

## Drawing it

`themeCssVars(theme)` gives the CSS variables put on the portal's wrapper (`data-portal-theme="custom"` in
`learn/[subAccountId]/layout.tsx`): `--bg`, `--surface`, `--surface-alt`, `--text`, `--muted`, `--primary`,
`--primary-fg`, `--primary-soft`, `--secondary`, `--secondary-fg`, `--link`, `--border`, `--success`, `--warning`,
`--danger`, `--medal-*`, `--radius-card`, `--radius-control`, `--font-portal`, the background (`--portal-canvas`,
`--pattern*`) and Tailwind's `--color-white` (cards) and `--color-black` (text), so the portal's existing `bg-white` /
`text-black/60` classes follow the theme. `data-portal-dark` is set when the cards are dark (`isDarkTheme`): it switches
`color-scheme` and shows `logo_dark_url` instead of the logo.

Type: body line height 1.6, headings 1.3; Noto Sans Devanagari loads after the theme's font for Hindi and Marathi text.
Transitions are 150–250 ms and stop with reduced motion.

## Contrast

`checkThemeContrast(colors)` checks text on the background and on cards, secondary text on cards and links on cards
(4.5:1), and button text on the main colour (3:1). The Design tab and `set_portal_theme` show the failing pairs; saving
needs the admin to confirm ("Save anyway" / `accept_contrast_warnings: true`).

## Editing

Courses & Community → **Design** → Theme (account admins), or MCP: `get_portal_theme`, `list_portal_theme_presets`,
`apply_portal_theme_preset`, `set_portal_theme`, `check_portal_theme_contrast`. Changes are drafts until published
(docs/COMMUNITY.md "Design and drafts").
