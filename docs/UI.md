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

## Chat bubbles

Team Chat (docs/COMM-HUB.md "How messages look"): the messages are on `bg-chat`. Your own bubbles are `bg-bubble-own` (`--chat-accent` mixed
into the surface, `--bubble-own-mix`: 20% in light mode, 28% in dark), everyone else's `bg-bubble-other`; both have a faint
shadow and a clear border that Windows' high contrast mode draws. `--chat-accent` is the brand colour, or the platform's blue when the
brand is black, white or grey, whose tint would only look dirty (`chatAccent` in `packages/core/src/branding.ts`).
Text is `text-ink` on both. Links, mentions, names and reply counts are `text-bubble-link`, the accent pulled towards the ink;
times, ticks and labels are `text-bubble-meta`. On `bg-chat` use those two, not `text-muted`, `text-subtle` or `text-brand`.
`apps/web/test/chat-look.test.ts` checks every pair for WCAG AA (4.5:1; 3:1 for the read tick) over a range of brand colours.

## Chat boxes

- **Enter** (`chatEnterSends` in `apps/web/src/lib/chat-enter.ts`): with a mouse, Enter sends and Shift+Enter is a new
  line. On a phone or tablet (`pointer: coarse`, or the ASR CRM app) Enter is a new line and the Send button sends.
  Ctrl/Cmd+Enter always sends. Every chat box uses it, with `enterKeyHint="enter"`; an open @mention list takes Enter
  first. Conversations and the comment boxes send with Ctrl/Cmd+Enter only, everywhere.

## Chat screens

`ChatScreen` (`apps/web/src/components/shell/chat-screen.tsx`) wraps a chat that fills the page: Team Chat, the Client Hub
and an open thread in Conversations. Below `lg` the app frame is locked to the visible screen (`[data-chat-screen]` in
`globals.css`): the page never scrolls, only the message list does, and the message box stays at the bottom, also
above the keyboard (`useChatViewport` follows `visualViewport`, because an iPhone's keyboard doesn't change `100dvh`).
Don't add heights like `calc(100dvh - 3.5rem)` or a `min-h` on phones: the top bar is taller under a notch, and the page
then scrolls past the message box. Mark the message box `data-chat-composer`.

## Rows you can click anywhere

In a list, table or card grid whose items open something, the whole row opens it, not only the title's words
(`apps/web/src/components/row-link.tsx`):

```tsx
<tr data-click-row="" className={table.row}>
  <td className={table.td}><RowLink href={`${base}/${f.id}`} className="font-medium text-ink hover:underline">{f.name}</RowLink></td>
```

- **The title stays a real link** (`RowLink`), so Ctrl / Cmd + click, middle click and "Open in new tab" work. On a card or
  list item it's stretched over the whole box; in a table over its own cell only, because Safari doesn't keep a
  stretched link inside a `<tr>`. Clicks on a table row's other cells are passed on to the link (a right click there
  isn't), and text in them can still be selected.
- **A row that selects or opens in place**: `data-row-link` on its button, and `useRowClicks()` in the component.
- **Other controls** in the row (buttons, checkboxes, links, menus, anything with a `title`) sit above the link by
  themselves and never open the row. For a handle that isn't a button, add `data-row-ignore`.
- When only some rows open, set `data-click-row` to `undefined` on the others.

## Bottom tabs on phones

Below `md` (768px) every page of the app's frame (`AppShell`) has a tab bar at the bottom
(`apps/web/src/components/shell/bottom-tabs.tsx`), in the browser and in the phone app. Never from 768px up (iPads).

| Agency | Client account |
|---|---|
| Hub (Client Hub), Board, Clients, Meta Ads, More | Inbox (Conversations), Opportunities, Reporting, Chat (Team Chat), More |

- **Access**: the tabs are picked from the sidebar's own items (`bottomTabs` in `bottom-tabs-model.ts`), so a tab shows
  exactly when that menu item does. A locked item (onboarding) has no tab. Someone with none of the
  tabs' items, and paused or closed pages, get "More" alone.
- **My profile** (`/account/…`) keeps the tabs of the agency or client account they came from, else of their only one
  (`workspaceTabs` in `apps/web/src/lib/home-tabs.ts`: the same menu builders, `agencySections` and `accountSections`,
  and the same access checks). **Workspaces, super admin** and My profile without such a workspace pick theirs from the
  home sidebar (Home, Workspaces, Agencies, Revenue, Support). Pages outside the frame have no bar: sign-in, invitations,
  the OAuth consent, public pages, and the printable website audit.
- **More** opens the menu (the top bar's button still does too) and is lit on every page that isn't one of the tabs.
- **Hidden** in an open chat (Conversations, Team Chat, Client Hub) and in full-screen editors (`hidesBottomTabs`), and
  while someone types in a text box. A new full-screen editor goes in that list. Team Chat's Agency tab opens straight
  on its chat, so the bar is gone there too; its lists (Messages, Calls, My team) have it.
- **Unread** (`GET /api/nav-unread`): read only on a phone while the bar shows, after each move and every minute.
  Hub and Chat count messages, Inbox counts conversations.
- **Room**: the page's end is kept clear of the bar by `globals.css`. Anything else fixed or sticky at the bottom adds
  `var(--bottom-tabs, 0px)` to its `bottom` (0 when there's no bar); a full-height box subtracts
  `var(--bottom-tabs-room, 0px)`.
- **The phone's own bars** (Android's three buttons or gesture bar, the iPhone's home indicator): use `var(--safe-bottom)`
  (and `--safe-top`, `--safe-left`, `--safe-right`) from `globals.css`, not `env(safe-area-inset-bottom)`: Chrome on
  Android changes that one while the page scrolls, and it can be 0 in the Android app.

## Scrollbars

Every scrollbar in the app and the member portal, up-down and sideways, is 6px, rounded and on a clear track, from
`globals.css`; nothing to add on a scrolling box. Don't use `[scrollbar-width:thin]` or `scrollbar-color` on one: Chrome
then draws its own grey bar instead.

| Variable | Default |
|---|---|
| `--scrollbar-ink` | the colour the bar is made from: `--ink` in the app, the community theme's main colour (`colors.primary`) in the portal |
| `--scrollbar-rest` | how strong it is at rest: `18%` in the app, `32%` in the portal |
| `--scrollbar-hover` | how strong it is under the mouse: `38%` in the app, `60%` in the portal |
| `--scrollbar-thumb` | the ink at `--scrollbar-rest`, the rest see-through |
| `--scrollbar-thumb-hover` | the ink at `--scrollbar-hover` |
| `--scrollbar-track` | `transparent` |
| `--scrollbar-size` | `6px` |

- **Hidden**: `no-scrollbar` (or `[scrollbar-width:none]`) on tab strips and pill rows.
- **A panel that's always dark** (the webinar room): `data-scrollbar-on-dark` makes the bars inside it white-based.
- **The member portal** takes its bars from each community's theme, with nothing to set: `portalScrollbarVars` in
  `@asr/core/portal-theme` gives the ink and both strengths to the theme's wrapper (`themeCssVars`). A main colour too
  close to the page's background (under 2:1, such as black on a dark theme) is lightened or darkened just enough to show.
- **The portal's page scrollbar** is on `<html>`, outside that wrapper, so the portal's layout sets the same variables and
  the page's background there (`portalPageCss`).
- **Booking calendar**: its own look (`BOOKING_BASE_CSS`, and the block's `look`) wins over these.
- **Visitors' pages** (`data-light-page`), their pop-ups (`data-own-scrollbars`) and touch screens keep the browser's own
  scrollbars.
- **Never write `:has(…) *`** in `globals.css`: Chrome then searches the whole page once per element, which froze `/admin`
  with 600 agencies. Ask `:has()` of `:root` alone and use a plain ancestor check for the rest.

## Member portal

The portal (`/learn/...`) draws its own colours (`[data-portal-theme]` in `globals.css`). Its buttons filled with the
business's colour (an inline `background-color` on a `button` or link) turn near-white (`#f2f3f5`) with dark text
(`#0b0b10`) in the portal's dark theme, `#d4d6dc` on hover, for the same reason as above. Disabled portal buttons show the
not-allowed cursor.
