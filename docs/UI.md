# UI: colours and buttons

The app's colours are design tokens in `apps/web/src/app/globals.css` (`:root` for light mode, and the dark-mode block
twice: once for the person's saved choice, `data-theme="dark"`, once for their device, `prefers-color-scheme`). Pages for
visitors (forms, booking, funnel pages; their `<main>` has `data-light-page`) never take the dark tokens.

## Buttons

Use `Button`, `ButtonLink` or `buttonClass(variant, size)` from `@/components/ui` for anything that looks like a button,
and the tokens below for a "selected" tab or pill. Don't hand-write `bg-brand text-on-brand` (or grey palette classes such
as `bg-neutral-900`) on buttons in the app: `apps/web/test/button-theme.test.ts` fails on a hand-made button or tab
filled with the brand colour.

| Token (Tailwind) | Light mode | Dark mode |
|---|---|---|
| `bg-action` | the brand colour (`--brand`) | `#f3f4f6`, near-white |
| `text-on-action` | the text on the brand colour (`--on-brand`) | `#111318`, near-black |
| `bg-action-hover` | the brand colour 15% darker (as `brand-strong`) | `#d4d6dc`, slightly dimmer |
| `border-control-border` | the line colour (`--line`) | `#7c818c`, a light grey |

In light mode the action tokens are unset and fall back to the brand and line colours, so light mode looks as before.

Why dark mode doesn't use the brand colour for buttons: an agency's dark brand colour (for example `#333333`) is
lightened to a mid grey so it shows on the dark sidebar (`brandTones` in `packages/core/src/branding.ts`), and a mid grey
fill with white text read as a disabled button. Primary buttons are now near-white with dark text in dark mode,
whatever the brand colour; links, badges, progress bars and chat bubbles still use the brand colour.

Variants:

- **primary**: `bg-action text-on-action`, `hover:bg-action-hover`.
- **secondary** and **danger**: a `border-control-border` outline on the surface colour, `text-ink` (or `text-danger`).
- **ghost**: muted text, a light fill on hover.
- **Disabled**: `disabled` on a button (Button also sets `aria-disabled="true"`), or `aria-disabled="true"` on a
  `ButtonLink` (it then doesn't navigate and leaves the tab order). Disabled buttons are faded (60%), show the
  not-allowed cursor and keep their look under the pointer; a disabled primary button is a flat grey with a thin
  outline, never a filled button.

Contrast (WCAG AA, checked by the test): text on primary is 16.9:1 (12.8:1 on hover); the near-white fill and the outline
border are at least 3:1 against every dark background (`--canvas`, `--surface`, `--surface-muted`; the border is 4.7:1
on `--surface`).

## Member portal

The portal (`/learn/...`) draws its own colours (`[data-portal-theme]` in `globals.css`). Its buttons filled with the
business's colour (an inline `background-color` on a `button` or link) turn near-white (`#f2f3f5`) with dark text
(`#0b0b10`) in the portal's dark theme, `#d4d6dc` on hover, for the same reason as above. Disabled portal buttons show the
not-allowed cursor.
