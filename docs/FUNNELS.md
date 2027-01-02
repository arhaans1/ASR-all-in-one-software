# Funnels

A funnel is a type (free webinar, paid webinar, long-form call booking, VSL call booking, paid VSL
call booking, CAM, lead magnet), its **settings** (event time, links, host, price), and everything its **template**
created: pages, a popup form, automations, a pipeline, a linked webinar, tags and custom values.
Everything starts as a **draft**: nothing sends until the funnel is published.

| Where | What |
|---|---|
| `packages/db/src/schema/funnels.ts` | `funnels` (name, type, status, settings, assets, checklist ticks) and `funnel_steps` (position, kind, page, ref, url) |
| `packages/core/src/funnel-settings.ts` | Browser-safe: types, the settings schema, `{{funnel.*}}` merge fields |
| `packages/core/src/funnel-templates/` | One file per template, plus `types.ts` (the format below) and `index.ts` (the registry) |
| `packages/core/src/funnels.ts` | `instantiateFunnelTemplate`, `saveFunnelSettings`, `publishFunnel`, `unpublishFunnel`, `getFunnel`, `syncFunnelFormRedirects` |
| `packages/core/src/funnel-steps.ts` | The step editor: `renameFunnelStep`, `setFunnelStepPath`, `setFunnelStepUrl`, `moveFunnelStep`, `addFunnelStep`, `publishFunnelStepPage`, `funnelStepReferences`, `removeFunnelStep` |
| `apps/web/src/app/s/[subAccountId]/funnels/` | List, "Create funnel" type picker, funnel page with tabs: Overview (step editor), Settings, Products, Publishing |
| MCP | `list_funnel_types`, `create_funnel_from_template`, `list_funnels`, `get_funnel`, `list_funnel_steps`, `add_funnel_step`, `update_funnel_step`, `remove_funnel_step`, `update_funnel` (settings and checklist), `publish_funnel` (on or off, same checks as Publish) |

## Creating a funnel

`instantiateFunnelTemplate(tx, scope, { type, name, settings })` runs inside the caller's single
transaction (as the signed-in admin, so RLS applies) and creates, in order:

1. the funnel row (the name is made unique: "March class (2)"), checked against the plan's funnel limit (`FUNNEL_LIMITS`);
2. the pipeline and its stages;
3. the linked webinar (any room; with Zoom or Meet it holds the outside link), as a live webinar at the event time with its **built-in reminder emails off**, since the funnel's automations send them;
4. the forms (paused);
5. the pages (drafts, with unique slugs: `<funnel>`, `<funnel>-thank-you`, …), wiring the popup form (lead validation is on for these forms, see docs/FORMS.md);
6. the forms' redirect to their next step (e.g. the thank-you page);
7. the automations (drafts), in a folder on the Automations page named after the funnel;
8. the steps, in order;
9. the custom values `whatsapp_group_link`, `join_link`, `replay_link`, `offer_link` and `host_name`, so `{{custom_values.*}}` tags work. These are per account, while `{{funnel.*}}` is per funnel: a new funnel only fills ones that are empty, and saving a funnel's settings sets the ones it has a value for (never blanking one another funnel filled).

`funnels.assets` records the ids of what was created, so the funnel can publish it all, re-point (or, when asked,
reset) its automations, and let the runner find "the funnel this workflow belongs to".

## Settings and merge fields

Settings (`funnelSettingsSchema`): `eventTitle`, `eventStart` (ISO, UTC), `timezone` (default
Asia/Kolkata), `durationMinutes`, `room` (`in_app` | `zoom` | `meet`), `joinLink`, `replayLink`,
`whatsappGroupLink`, `hostName`, `offerLink`, `offerProductId`, `price`, `calendarId`,
`whatsappChannel` (`qr` | `api` | `none`).

`{{funnel.*}}` fields (`funnelMergeFields`): `event_title`, `event_start` ("Saturday, 14 March,
7:00 pm IST"), `event_start_iso`, `event_date`, `event_time`, `timezone`, `join_link` / `room_link`,
`replay_link`, `whatsapp_group_link`, `host_name`, `offer_link`, `price`, `calendar_link` (Google
Calendar "add event"), `name`.

- **In automations** they come from the funnel the workflow belongs to. With our own room,
  `join_link` (and `replay_link` when none is set) is the contact's own signed room link, known
  once "Register for webinar" has run.
- **On live pages** (`getPublishedPage`), `{{funnel.*}}` (for a funnel's pages) and
  `{{custom_values.*}}` are filled in every text and link through `app.published_page_values`,
  which returns only the custom values the page mentions. Countdowns use
  `{{funnel.event_start_iso}}`, so changing the date never needs a page edit.

Saving settings updates the linked webinar (time, length, offer button, host) and the custom
values. The funnel's automations are only re-pointed, never built again from the template (next section). The
webinar room and the lead gen delivery email can't change while the funnel is live (unpublish first).

## Settings and the funnel's automations

Every funnel type works the same way (`syncFunnelAutomations` in `packages/core/src/funnel-automation-sync.ts`, called
by `saveFunnelSettings` and so by `updatePaidVsl`, the settings form and the MCP tools). Each of the funnel's
automations (`funnels.assets.workflows`) is compared with the template built with the **old** settings:

- **Nobody edited it** (the same trigger, steps and stop rules as the template's): it's built again with the new
  settings, keeping its name. Nothing of anyone's is lost.
- **Someone edited it:** only what points at the change moves.
  - A new calendar, product or webinar: the trigger's calendar / product / webinar ids (where the template's trigger
    had the old one; a trigger changed by hand is left alone and reported), and the template's own steps that point at
    them: "Wait for an event" on the appointment (`source`, `ref`), "Register for webinar" and "Update appointment"
    calendars.
  - A new WhatsApp channel: the `channel` on its WhatsApp steps that used the old one. The text stays.
  - Copy, waits, deal names, tags, extra steps, step order and the name stay exactly as they are.
- **Asked first** (nothing is saved until the person confirms; `AutomationChangesNeedConfirm`, code
  `confirm_automation_changes`, rolls the whole save back): moving free-text WhatsApp steps from QR to the API (outside
  the 24-hour window Meta only delivers approved templates), turning WhatsApp off (its steps are removed), and steps the
  template adds or removes for the new settings (e.g. the lead gen delivery email; an added step goes after the same
  step it follows in the template). The form shows the list in "Change these automation steps?"; MCP answers
  `needsConfirmation` with `automationChanges`, and the call is repeated with `confirm_automation_changes: true`.
- **Left as they are, reported** (`automations.notUpdated`; an amber list with links under the form): a trigger changed
  by hand, API → QR steps without text of their own (template-only), steps the template adds inside a branch, a step
  whose anchor step was deleted, and an automation whose save fails its checks.

Automations people add themselves (not in `assets.workflows`) are never touched. Each change is saved with
`saveWorkflow`, so the previous version is in the automation's History.

**Reset automations to template** (under the funnel's Automations list, admins; type RESET to confirm;
`resetFunnelAutomations`, MCP `reset_funnel_automations` with `confirm: true`) is the only way to build them again from
the template with the current settings. It runs only when someone asks for it.

## Funnels list and folders

The Funnels list (`funnels/page.tsx`, `listFunnelsOverview` in `packages/core/src/funnel-list.ts`) shows every funnel
with its folder, steps, first page, domain and its last-30-day numbers: unique visitors across its pages, opt-ins made
on them (forms, webinar sign-ups and bookings; each visitor once) and sales by those visitors afterwards (after
refunds), in one query, read as the person (RLS). Search matches the name, a step page's name or address, or the
domain; filters: status (live / draft) and type; sort: updated, name, visitors, sales. Admins tick funnels in the list or the grid (or every
funnel shown, with the box in the header or **Select all** above the grid) to move them to a folder or **Delete…** them together (`deleteFunnels`, MCP
`delete_funnels`), as the row's Delete.

**Rename** (row menu and the funnel page's header; `renameFunnel`, MCP `rename_funnel`) changes only the funnel's name,
unique per client account ignoring case; a linked webinar without its own event title follows.

Deleting a funnel (the row's Delete, the bulk Delete, or **Delete funnel** under Settings; `deleteFunnel` /
`deleteFunnels`) deletes its step pages too, as GHL does, live ones included: their addresses stop working. The
confirmation says how many pages go, and **Keep the pages** (MCP `keep_pages`) deletes only the funnel, leaving its
pages in All pages. A page that is also a step of another funnel is always kept (named in the toast). Forms,
automations, the pipeline and the webinar stay.

**Folders** (`asset_folders`, `packages/core/src/folders.ts`, migrations 0950–0951) organise the Funnels list
(`kind` funnel → `funnels.folder_id`), the Websites list (website → `websites.folder_id`) and the pages inside one
website (page, with `website_id` → `pages.site_folder_id`). One level for now (`parent_id` is kept for nesting later).
A folder column only takes a folder of its kind (and a page only a folder of its own website; a page that leaves its
site leaves the folder: trigger `app.asset_folder_ref_check`). Deleting a folder keeps what was in it: the folder
columns are `ON DELETE SET NULL (column)`. Anyone with Pages & funnels reads them; `funnels.edit` changes them;
moving a funnel writes `funnels`, which stays admin-only.

## Websites

A website (`websites`, `packages/core/src/websites.ts`) is a set of pages (`pages.website_id`) in folders with one
menu (`nav`: items linking to a page of the account or an address, one level of sub-items, and an optional button),
a footer (text, links, whether the menu repeats) and a look (`theme`), optionally on its own domain (`domain_id`;
the domain's root opens the site's home page). The menu, footer and look are a draft; `publishWebsite` copies them to
`published_chrome` (and publishes the site's pages with unpublished changes), which is all visitors ever see. The
page renderer reads it with `getSiteChrome(tx, pageId, { base })` (withAnon → `app.page_site_chrome`): the site's
published menu with each linked page's current address (only published pages; `base` is "" on the client's domain and
`/p/<account>` on the app's address), the active item marked. The home page is `/` on the client's domain; on the app's
address the menu and the site name keep its own `/p/<account>/<slug>`, since nothing is served at `/p/<account>` itself. A page in no site, or a site not published, gets null
and renders exactly as before. Both renderers show it: `PublishedPageBody` (`components/page/published-page.tsx`)
and light pages (`lib/page-lite-document.ts`, `LitePageData.chrome`, so the browser takes over the same HTML), with
`<SiteHeader>` above the page's sections and `<SiteFooter>` below them (`loadSiteChrome` in `components/site-chrome.tsx`;
plain HTML and CSS). Website (HTML) pages are whole documents served as written, so they keep their own header and
footer. The site's footer takes the place of the page's plain "© year business" line. The signed-in preview (`/preview/...`) and the page builder's canvas show the site's draft menu and footer (`getDraftSiteChrome`); in the builder they're read-only, with a "Website menu · Edit" / "Website footer · Edit" link to the website, and something dropped on the menu goes to the start of the page (on the footer, to its end). Publishing a site, or a page joining or leaving one, marks the account's edge cache.
Deleting a website keeps its pages (in no site); its page folders go with it. On the Websites list, ticked websites (or every
website shown) can be moved to a folder, published or deleted together (`websitesBulk`, one transaction; MCP `publish_websites`, `delete_websites`). Ticking **Also delete its pages** in the delete dialog (MCP `delete_website` with `delete_pages`) deletes them for good too, as Delete on the Pages tab does: pages that are a funnel step are kept, in no website.

In the app, **Websites** (next to Funnels in the sidebar) lists the sites with folders (drag a row onto a folder),
search (name, a page's name or address, or domain), sort (updated, name, pages, views), pages and 30-day views. A row's menu has **Rename** (`updateWebsiteAction` with the name; MCP `update_website`), **Open live site** (the domain's root when it's
connected, else the live home page's app address, or another live page's; `homeSlug`; greyed out with a hint while
nothing is live), **Publish** (admins: `publishWebsite`, as on the
site's header), **Duplicate** (`duplicateWebsite`: "<name> (copy)" with
a draft copy of every page via `duplicatePage`, the page folders, and the menu, footer and look pointing at the copies;
links to pages outside the site stay; no domain, not published; up to 100 pages) and, for admins of another client account
of the same agency, **Copy to another client account…** (`copyWebsiteToAccount`, MCP `copy_website_to_account`: the same
draft made there, keeping the name unless it's taken, each page's address unless it's taken ("-2"), and copies of the forms
its pages show, re-pointed like a funnel copy (`swapIds`, also `/p/<account>/<slug>` links to the site's pages). Booking
calendars and products are cleared, menu and footer links to pages outside the site are left out, and page code is left
out without `funnels.custom_code` there; the toast lists them as things to set again). A website has six tabs:

- **Pages**: a page tree (the site's folders, each with its pages, and the top level; drag a page row onto a folder)
  and a table of pages (address, an "In menu" switch, status Draft / Live / Unpublished changes, views, updated).
  Each row has the same quick actions as a funnel step: the pencil changes the address inline (the old one keeps
  working with a 308), the gear opens the quick-settings drawer (name, address, search and share details, the page's
  own code, where its forms send people; `savePageQuickSettings`), open the live page (off until it's published;
  Preview shows the draft), edit and preview in a new tab, copy the address, and a menu: publish, unpublish (a live
  page), set as home page, duplicate, move to a folder, remove from the website or delete the page. "Add page" makes a blank page
  (`createWebsitePage`) or adds pages that are in no website and no funnel. People who can change pages can tick pages
  (or every page shown) for **Publish**, **Unpublish** (below), **Move to folder**, **Move to website** (another site of the account;
  `addPagesToWebsite`, not into its menu), **Remove from website** (`websitePagesBulkAction`; the pages are kept), or
  **Delete…** (below). A page that moves to another website always leaves the old one's draft menu and home page first.
- **Navigation**: the menu editor (drag to reorder, indent for one level of sub-items, links to a page of the site or
  any address, a button, the footer's text and links) with a live preview of the header and footer. "Save draft"
  keeps it as a draft; "Save and publish" puts it on every page. That publishes the menu and footer only: a page with its
  own unpublished edits keeps them, and the toast and the site's header badge say so ("1 page has unpublished changes";
  "Menu changes not published" when only the menu waits). The menu's draft and published copy are compared as JSON
  values, not as text, since jsonb reorders keys (`sameJson`).
- **Stats** (`websiteStats`: views and visitors per day and per page), **Tracking** (the account's dataset and code,
  and which pages have their own code), **Settings** (name, home page, logo, colour, light or dark, delete) and
  **Domain** (connect, switch or disconnect one of the account's domains; once one is connected, admins also set its 404
  page and favicon there, the same form and `saveSiteSettingsAction` as the domain's own page, which keeps redirects and
  robots.txt).

Migration 0952 gave every client account that had pages outside funnels a draft "<Business> website" with those pages
(not A/B test variants), on the domain whose home page is one of them. Its menu is empty and it isn't published, so
nothing changed for visitors.

## All pages

The Pages & websites item in the sidebar is now **All pages** (`/s/<account>/pages`): every page of the account,
grouped by the funnel it's a step of (`pageFunnels`), the website it's in (`pageWebsites`), or "Not in a funnel or
website", with one search over page names, addresses and funnel or website names and a filter (In funnels, In
websites, Unassigned). A funnel's group says when some of its steps aren't pages ("4 pages of 5 steps (Checkout isn't
a page)"; `pageFunnels` returns `steps` and `nonPageSteps`). People who can change pages (admins) can tick pages (or a
whole group) and **Add to website…** (`addPagesToWebsite`, optionally into the menu; pages in another site move) or
**Publish** them (`publishPagesAction`), **Unpublish** them (`unpublishPages`, MCP `unpublish_pages`, after a confirmation: up to 200 live pages go offline, drafts kept; steps of a live funnel are kept live and named in the toast, since one offline step would break the funnel: unpublish the funnel instead; the same on a website's Pages tab, per page or ticked) or **Delete…** them (`deletePages`, MCP `delete_pages`, after a confirmation: up to 200, deleted for good; pages that are a funnel step are kept and named in the toast; a page in a website leaves its menu and home page first). Domains, Tracking, New page and New HTML page stay on this page.

## Steps tab

A funnel's page has the tabs **Steps · Stats · Sales · Tracking · Settings · A/B tests · Publishing** (old links with
`?tab=overview` open Steps, `?tab=products` opens Sales). The Steps tab (`steps-workspace.tsx`) is two columns:

- **Left: the steps**, numbered and joined by a line, each with its icon, address (or link), the last 30 days' key number
  (opt-in rate on opt-in, registration and booking pages; sales on sales, order and upsell pages; else views) and a
  status dot. Drag a card to reorder (the forms' "next step" follows, `syncFunnelFormRedirects`); **+ Add step** at the end.
- **Right: the selected step's panel.** Clicking a step switches the panel without reloading (the step and sub-tab
  are kept in the address as `?step=…&panel=…`). The header shows the name (rename with the pencil), status (Draft,
  Published, Unpublished changes), page type, the full live address (the connected domain's when there is one, with a
  QR code), **Preview**, **Edit with AI** (W2's builder; "coming soon" until `AI_BUILDER_PATH` in
  `lib/ai-builder-links.ts` is set), **Edit page**, and **Publish** for a draft page in a live funnel. Sub-tabs:
  **Overview** (thumbnail, 30-day numbers, address, next step, forms, tracking and A/B status), **Page settings** (name,
  address, search title and description, share image, hide from search, where the forms send people), **Stats**,
  **Tracking** (the funnel's Meta dataset, Conversions API token, which automatic events this page sends, and the page's
  own head / body code) and **A/B test**. Everything is loaded once with the page (`funnelStepDetails`, `funnelStats`).

**Quick actions** sit on every step card and in the panel header: a **pencil** to change the address inline (Enter
saves, Escape cancels, with a note that the old address keeps working with a 308), a **gear** opening the quick-settings
drawer (name, address, search and share details, head / body code, and where the page's forms send people; one save,
`saveFunnelStepSettings`), **open the live page** in a new tab (off, with a tooltip, until the page is published:
Preview shows the draft), **edit** and **preview** in a new tab, **copy the address**, and a menu with **Duplicate step**,
**Copy to another funnel** (`duplicateFunnelStep` with `toFunnelId`, GHL's Clone: a copy with the same name, and for a
page step a new draft page at its own address, becomes the other funnel's last step; the original stays),
**Move to another funnel** (`moveFunnelStepToFunnel`: the step goes to the end of the other funnel with its page,
address and stats; both funnels' forms are re-pointed), **Move up / down**, and **Remove or delete…** (the page stays
under Pages, or, with "Delete the page too", it's deleted and its address stops working). Over MCP: `get_funnel_step`,
`update_funnel_step_settings`, `copy_funnel_step_to_funnel`, `move_funnel_step_to_funnel`, `delete_funnel_step` (docs/MCP-TOOLS.md).

The **Settings** tab also lists what the funnel created (forms, automations, pipeline, webinar, tags), the Funnel look
and **Delete funnel**. **Sales** shows the funnel's product, its checkout and offer steps, and each step's 30-day sales
and revenue; **A/B tests** lists each page step's split test.

## Editing the steps

Admins edit the steps on the funnel page (`funnel-steps.ts`; the same `funnel_steps` RLS as the rest of
the funnel, so only account admins can write):

- **Rename** a step (1 to 80 characters).
- **Change a page's web address** (`pages.slug`, lowercase letters, numbers and dashes, unique per
  client account), with the full address shown, a copy button and an open link. The old address keeps
  working: a trigger on `pages` records it in `page_slug_history`, and the proxy answers it with a
  **308** to the current address, keeping the query string (UTMs, fbclid), on the app's `/p/…` links and
  on the client's own domain. `app.page_slug_redirect` (anon) only redirects to published pages, and
  never while a published page holds that address itself. Renaming twice sends both old addresses
  straight to the newest one. This applies to any slug change, including Pages → page settings.
  The funnel's forms (redirect and "not a fit" links) and link steps that pointed at the old address
  are rewritten.
- **Set a link or checkout step's link**: a full `https://` link or one `{{funnel.*}}` field
  (`{{funnel.offer_link}}`). The webinar step's link comes from the settings.
- **Reorder** by dragging a step (the grip on the left) or with the up and down arrows. **Each form sends people to the next step after the page
  that shows it** (popup or form section): the next page, or the next checkout or link step whose link
  is set. While the funnel is live, draft pages are skipped. A form not shown on any step keeps the
  template's choice. `syncFunnelFormRedirects` runs after every step change and on every settings
  save, so the order is the single source of truth; template funnels that were never edited behave
  exactly as before. The templates' "Not a fit" page is never "the next step" (`NOT_A_NEXT_STEP` in
  `funnel-next-step.ts`; disqualified answers still go there).
- **A booking calendar on a step's page sends people to the next step too** once they've booked (usually the
  thank-you page), instead of "You're booked!": the same rule, worked out when the page is shown (only published pages
  count), on the funnel's verified domain when its pages are live on one (`https://<domain>/<slug>`), else the app's
  address. The calendar's own booking link keeps its Confirmed step (docs/CALENDARS.md "Booking calendar in a funnel").
- **Add a step**: a draft page (address `<funnel>-<name>`, made unique) or an outside link, after any
  step. A page has a **page type** (opt-in, sales, order / checkout, upsell, thank-you, booking, webinar
  registration, watch page or custom; `FUNNEL_PAGE_TYPES`, stored in the step key as `<type>_<8 hex>`
  and shown on the step) and starts as a **blank page** (a heading only), the type's **starter layout**
  (`funnelPageStarter`: e.g. an opt-in page gets a hero pointing at `#form`, three bullets and a form
  section; an order page a checkout section; a booking page a booking section) or **a copy of one of
  the account's pages** (its draft sections with new ids, theme and popup). In a live funnel the new
  page stays a draft and forms skip it until it's published with the step's **Publish** button.
- **Duplicate a step** (`duplicateFunnelStep`): a page step gets a new draft page with the same content
  and its own address, right after the original as "<name> (copy)"; link and checkout steps are copied
  as they are. Webinar, form and calendar steps belong to the template and aren't copied.
- **Remove a step**: the dialog lists what still points at the page (other forms that send people
  there, "not a fit" links, the funnel form it shows, automations whose messages link to it) and asks
  to confirm. The page itself is kept under Pages, so those links keep working. A template funnel's
  only step can't be removed; a funnel started from scratch can be emptied (it then shows "No steps yet").
- **MCP** `remove_funnel_step` (admins): removes the step and keeps its page. When forms or automations still point
  at the page it removes nothing and returns them as `references`; call again with `force: true` once the user agrees.
- **MCP** `update_funnel_step` (admins): name, path, url and position (1 = first) in one call; replies
  with the steps and the old address that now redirects. With `page_id` it puts another page on a page step (see
  "Use your own page for a step" below).
- **MCP** `add_funnel_step` (admins): attach an **existing page** (`page_id`: a built page or an HTML
  website page; it keeps its web address, and a page is a step of one funnel only), or add a draft
  page (`name` and / or `page_type`, `start`: `blank` | `layout` | `copy` with `copy_page_id`) or a link
  step (`name` + `url`), at `position` (default: the end); `publish: true` makes the page live and
  re-points the forms. `duplicate_funnel_step` and `remove_funnel_step` (`force: true` when a form or
  automation still points at it) do the same as the buttons; steps in replies carry `pageType`. `list_funnel_steps` lists the steps with their live
  links on the app and on the account's connected domains. `publish_page` / `unpublish_page` on a
  funnel step's page also re-point the funnel's forms (`syncPageFunnels`).

Tabs: **Overview** (steps and what the funnel created), **Settings** (settings and WhatsApp templates),
**Stats** (views, unique visitors, opt-ins and sales per step, see "Stats" below), **Products** (the funnel's product, its checkout page, the checkout and link steps) and **Publishing**
(publish or unpublish, every page's address and state, the setup checklist).

## Duplicating a funnel

**Duplicate** in the funnel's header (admins) or the MCP tool `duplicate_funnel` runs `duplicateFunnel` (funnels.ts):
a draft funnel named "<name> (copy)" (then "(copy 2)", …) of the same type and settings, with its own pipeline (same
stages), linked webinar (time from the settings; the original's room, video, interactions and replay), forms (paused),
pages (drafts; the original's address prefix swapped for the new name's, made unique) and automations (drafts; one with
the inbound webhook trigger gets its own URL), renamed `<new name>: …`. Steps keep their keys, names and order. Every id
(forms, pages, automations, pipeline and stages, webinar) and every `/p/<account>/<old address>` link is then swapped
in the copies' JSON, so the copy's forms send people to the copy's pages and its automations start on the copy's forms.
A page's head / body code comes along only if the person may add custom code (`funnels.custom_code`). The plan's
funnel limit applies. All as the signed-in admin (RLS). Contacts, deals, submissions, stats and A/B tests stay with the
original, which isn't changed.

## Copying a funnel to another client account

**Copy to account** in the funnel's header (admins; shown when the agency has another client account the person
manages with Funnels turned on) or the MCP tool `copy_funnel_to_account` runs `copyFunnelToAccount` (funnels.ts): the
same copy as Duplicate, made in the other account. It keeps the funnel's name, its forms' and automations' names and
its page addresses (made unique there), and the copies' links point at the other account's pages. Only accounts of the
same agency are offered, and the person must manage both (RLS checks every row written). Things that belong to the
first account don't come along: the offer product, booking calendar and Meta dataset in the settings are cleared, and
checkout / upsell steps lose their product; the toast (or `gaps` over MCP) says what to set again. The automations are
drafts, so check their messages and sender (WhatsApp number, email domain) before publishing. Links to pages outside the
funnel and custom values aren't changed. The plan's funnel limit applies in the other account.

## Publishing

`publishFunnel` checks that the event time is set and in the future. A Zoom or Meet webinar can go live without its link:
the reply's `warning` and a banner on the funnel (`missingJoinLink`) say to add it in Funnel → Settings before the start.
It refuses while placeholder text is left (`funnelPlaceholders`, `packages/core/src/placeholders.ts`):
the `[EDIT]` marker or one of the templates' own `[bracket placeholders]` in a funnel page (named, with the
placeholders found) or an automation step (named, with how many steps), unless the user confirms "Publish anyway"
(`allowPlaceholders`). Then it publishes the pages, turns on the forms and automations, and opens the webinar.

Placeholder text is caught everywhere a message leaves: a conversation message or "Send later" (`queueMessage`) and an
email broadcast (`startBroadcast`) are refused, an automation can't be turned on while a step has any
(`setWorkflowStatus`; only a funnel published anyway turns them on), and the runner skips (never sends) a message that
still has some. What counts: `[EDIT]`, the exact `[bracket]` strings the funnel templates ship with, and a few
hand-written ones (`[Insert …]`, `[Your name]`, `[TBD]`…). Other brackets (`[FREE]` in a subject, `[1]`, markdown
links) are left alone. `unpublishFunnel` reverses that; people already
registered keep their room link. Deleting a funnel deletes it and its step pages (unless **Keep the pages**); its
forms, automations, pipeline and webinar stay.

## Stats

A funnel's **Stats** tab shows each step's numbers for the dates picked, in the account's time zone:

| Column | Counts |
|---|---|
| Views | times the step's page was opened |
| Unique | visitors who opened it, each once over the whole range |
| Opt-ins | form submissions, webinar sign-ups and bookings made on the page, each visitor once (sends without a visitor id count one each) |
| Opt-in rate | opt-ins ÷ unique visitors |
| Sales | the page's visitors who paid (or were later refunded) after their first view in the range |
| Revenue | those orders' amounts after refunds, per currency |

- **Views** come from the published page's tracker: once it loads, it sends the page's signed token and the visitor
  id (`_asr_vid` cookie) to `POST /api/track/view`, which calls `app.record_page_view` (withService). Robots, the
  app's previews (no token), draft pages and forged tokens aren't counted, and the route drops floods (60 a minute per
  IP, 600 per page). One row per page, visitor and day (`page_visits`), with that day's view count. A visitor in an A/B
  test's version B counts for the test's page (version B keeps page A's id).
- **Opt-ins on a page**: the send's address (`event_source_url`) ends in the page's address, on the app's address or
  the client's domain. Forms on outside pages (forms.js) count for no step.
- **Checkout steps** have no page: their sales are paid orders of the step's product (else the funnel's product).
- Steps that aren't pages (webinar room, outside links) show no views.
- Views older than 100 days are removed by the jobs tick (5000 at a time, every 10 minutes; not written to the
  activity log). Deleting a page removes its views.

Code: `funnelStats` in `packages/core/src/funnel-stats.ts`. MCP: `get_funnel_stats` (docs/MCP-TOOLS.md).

## Sales

The **Sales** tab shows the funnel's product, its checkout and offer steps, each step's sales for the dates picked, and
**Orders**: GoHighLevel's funnel sales list. For the dates picked (docs/DATE-RANGES.md; the account's time zone), newest first, an order is
the funnel's when it was paid (or later refunded) in the range and:

- it is for one of the funnel's products (`product`): a checkout step's product (else the funnel's offer product) or
  the funnel's `assets.productId`; it counts for that checkout step, or
- the buyer opened one of the funnel's pages before paying (`page`, the Stats tab's rule: the visitor id on the order's
  contact, views from a day before the range); it counts for the first of those pages, or
- it is an upsell or downsell (`parent_order_id`) taken after one of those (`offer`).

Each row has the paid time, the buyer (the order's contact, else the checkout's name and email), product (and
Upsell / Downsell), amount after refunds, the step, and **Came from**: the order's own tracking (`utm_campaign`, and
`utm_ad`, else `utm_adset`; else `utm_source`). Totals count every order in the range: orders, refunds and revenue
after refunds per currency. The page lists the newest 200; **Export CSV** (`/s/<account>/funnels/<id>/sales/export?range=`, always
shown next to the range, also with no orders, when it has just the header row) has up to 1000, with the order id. Orders are read as the person (RLS): without the Payments module the card says so
and the CSV is empty.

Code: `funnelSales`, `funnelSalesCsv` in `packages/core/src/funnel-sales.ts`. MCP: `list_funnel_sales`.

## Template format (`funnel-templates/types.ts`)

```ts
const template: FunnelTemplate = {
  type: "free_webinar",
  ready: true,                       // false = scaffold; unfinished parts are checklist items with todo: true
  webinar: true,                     // create a linked live webinar (any room)
  defaults: (now) => ({ eventStart: nextEventStart(...), room: "in_app", whatsappChannel: "qr" }),
  tags: ["fn-fw-registered", ...],
  pipeline: { stages: [{ key: "registered", name: "Registered" }, ...] },
  forms: [{ key: "registration", name, fields: POPUP_FORM_FIELDS, submitLabel, successMessage, tags, redirectStep: "thank_you" }],
  steps: [
    { key: "registration", name, kind: "page", slugSuffix: "", page: (ctx) => ({ title, sections, popupForm: "registration", popup }) },
    { key: "room", name, kind: "webinar", url: "{{funnel.join_link}}" },
    { key: "offer", name, kind: "link", url: "{{funnel.offer_link}}" },
  ],
  workflows: [{ key: "registered", name, build: (ctx) => ({ trigger, steps, exitOn }) }],
  checklist: ({ settings, webinarId }) => [{ key, label, detail, done? }, ...],
  whatsappTemplates: [{ name, category, body, example }],   // shown when the channel is the official API
};
```

- Builders get `ctx = { funnelName, settings, ids }`, where `ids` holds what was already created
  (`pipelineId`, `stages`, `webinarId`, `forms`, `pagePaths`), keyed by the template's own keys.
- Page sections are the normal page schema (`page-schema.ts`). Buttons linking to `#popup` open the
  page's popup form.
- Workflow steps are the normal automation steps. Funnel templates mostly use:
  - **Wait until event time** (`wait_event`): before or after, or "on the day of" at a set time; with
    `source: "webinar"` (the contact's own session) or `"funnel"` (the funnel's event time), and
    `ifPassed: "skip_messages"` so late registrants don't get stale reminders.
  - **Register for webinar** (`register_webinar`): the contact gets their own room, and attendance,
    no-show and offer clicks are tracked.
  - **Move deal to stage**, **Notify team**, and the WhatsApp and email steps.
- **WhatsApp by channel.** QR sends free text. The official API sends approved templates only;
  free text there works only within 24 h of the contact's last message. "None" sends nothing.
  Messages are skipped, not failed, when the channel isn't connected.
- **Copy** is plain English with merge-tag fallbacks (`{{contact.first_name | there}}`) and no em
  dashes. Message bodies start with `[EDIT]`; page placeholders are `[in square brackets]`.
- Checklist items with `done` are worked out from the settings. Items without it are ticked by
  hand, and `todo: true` marks parts a scaffold doesn't build yet, so they're never faked.

## Free webinar (reference template)

- **Steps:**
  1. Registration page: hero with the date, countdown, what you'll learn, host, proof, FAQ, final call to action. Both buttons open the popup.
  2. Thank-you page: WhatsApp group button (`{{custom_values.whatsapp_group_link}}`), add to calendar, countdown.
  3. The webinar room and replay: our own room, Zoom or Meet.
  4. The offer link.
- **Popup "Webinar registration":** name, WhatsApp number (India default, stored as E.164), email and consent (UTMs and the rest are captured automatically, see FORMS.md → Tracking; funnels made earlier keep their hidden UTM fields). It tags `fn-fw-registered` and redirects to the thank-you page.
- **W1, registered** (trigger: the form):
  - Tag the contact, register them for the linked webinar, and create the deal in Registered.
  - Confirmation by email and WhatsApp.
  - Reminders at T-1 day, 09:00 on the day, T-3 h (WhatsApp), T-1 h, T-15 min and T. Each is skipped if already past.
- **W2, attended** (Attended stage): replay and offer at +2 h, then objection (+1 d), proof (+2 d) and closing (+3 d). Stops if they book or pay.
- **W3, missed** (No-show stage): replay at +1 h, replay expiry at +1 d, softer offer at +3 d. Stops if they book or pay.
- **W4, offer clicked** (Offer clicked stage): notify the team, WhatsApp at +30 min (QR only), FAQ email at +1 d. Stops if they pay or book.
- **Zoom and Meet:** `{{funnel.join_link}}` is the linked webinar's tracked join link (`/w/join/<webinar>`, with the contact's signed token in automations). Joining through it marks them as attended and sends them to the Zoom or Meet link, so W2 and W3 start from attendance and no-shows as with our own room. While the Zoom or Meet link isn't added yet, `/w/join` and `/w/room` show a waiting message (`awaitsJoinLink`; the page looks again every minute) and nobody is marked as attended; messages already sent work once it's added. Funnels made before this keep the tags `fn-fw-attended`, `fn-fw-no-show` and `fn-fw-offer-clicked` until they get a linked webinar (saving the settings while a draft adds one).
- **W5, bought the offer** (L1 purchased stage): a payment for the funnel's product moves the deal.
- **W6, booked a call** (Call booked stage): a booking on the funnel's calendar moves the deal.
- **Pipeline:** Registered, Attended, No-show, Offer clicked, L1 purchased, Call booked, Won, Lost.

### Stages that follow payments and bookings

Every funnel's pipeline has its stages wired to what people do:

| Funnel | Stage | Moves when |
|---|---|---|
| Free webinar | Registered, Attended, No-show, Offer clicked | They register, join, miss it, click the offer (W1 to W4) |
| Free webinar | L1 purchased | They pay for the funnel's product (W5) |
| Free webinar | Call booked | They book on the funnel's calendar (W6) |
| Paid webinar | Lead (not paid), Paid, Attended, No-show | They save their details, pay, join, miss it (VIP upgrade is moved by hand) |
| Paid webinar | Call booked | They book on the funnel's calendar (W5) |
| Call booking (long-form, VSL) | Applied, Call booked, No-show, Call done, Won | They apply, book, miss or finish the call, pay (Follow-up is by hand) |
| Paid VSL call booking | Registered, Paid, Watched, Booked | They fill the pop-up, pay, watch long enough to unlock the button, book |
| CAM | Lead, Bought course, Assessment unlocked, Call booked, No-show, Call done | They opt in, buy, finish module 3, book, miss or finish the call |
| Lead magnet | Opted in, Engaged | They opt in, click the trigger link |
| Lead magnet | Call booked, Won | They book on the funnel's calendar (W3), pay for its product (W4) |

The payment and booking workflows only move deals **already in this funnel's pipeline**. They never
create one, so with "Any product" or "Any calendar" picked, buyers who never came through the funnel
are left alone. Pick the funnel's product and calendar in its settings to narrow them further;
changing either re-points the automations, also while the funnel is live. Funnels made before
these stages existed keep their pipelines and automations as they are.
- **WhatsApp API templates:** `webinar_registered`, `webinar_reminder_24h`, `webinar_reminder_1h` (also used for the morning, 3 h and 15 min reminders with a "when" parameter), `webinar_live_now` and `webinar_replay`. Their texts appear on the funnel page.

## Starter templates

Funnel type keys (`FUNNEL_KINDS`) are reserved (`RESERVED_FUNNEL_KEYS`, which also holds `paid_vsl_call`).
Agency-defined funnel types for projects (S3) use keys that start with `agency_` (`isAgencyFunnelKey`) and
map to one of these builder types, so an agency type never clashes with a template.

These create their pages, forms, automations and pipeline like the free webinar. Every part they
need now exists, so none has "to do" items left; the checklist says what to set up by hand (for
example the order bump on the paid webinar's ticket product). Copy is placeholder text, and nothing
is faked.

| Type | Pages | Automations | Defaults and notes |
|---|---|---|---|
| Paid webinar | Sales page (popup saves the lead **before** payment), checkout link, thank-you with the VIP one-time offer, room | W1 payment not finished (15 min, 2 h, 24 h, 3 d; stops on payment), W2 paid (confirmation, register, the free webinar's reminders), W3 attended, W4 missed (replay straight away) | Ticket ₹19, order bump ₹199, VIP ₹999 (all editable). The order bump and coupons are set on the ticket product in Payments |
| Long-form call booking | Long sales page, application popup, booking page, not-a-fit page, confirmation | W0 started the application, didn't finish (step 1 saved; +20 min WhatsApp and email, 1 d, 3 d; stops when they submit or book), W1 applied, not booked (now, 15 min, 2 h, 1 d, 3 d, 7 d; notify team; stops on booking), W2 booked (prep at call -24 h; the calendar's own reminders do 2 h and 30 min), W3 no-show (+5 min, 1 d, 3 d, 7 d), W4 call done (+1 d, 3 d, 7 d), W5 paid (Won) | Qualifying questions and revenue ranges are placeholder form fields. **Disqualify rules are empty**: the user sets them, and nothing is hardcoded. W3 and W4 start when the call is marked No-show or Completed in Appointments (and tag the contact). The application has two steps: name, phone and email first (saved straight away, see docs/FORMS.md), then the questions |
| VSL call booking | Short page with the VSL video (button after 120 s), application, booking, not-a-fit, confirmation with a second video | Same as long-form, with a shorter recovery (1 h, 1 d, 2 d) | As long-form |
| Paid VSL call booking | Registration page (its button opens a pop-up: name, WhatsApp, email), checkout link, locked watch page, booking page, confirmation | W1 registered, payment not finished (15 min, 2 h, 24 h, 3 d; stops on payment), W2 paid (the watch link by email and WhatsApp), W3 watched (book your call: now, 15 min, then daily; stops on booking), W4 booked (prep before the call), W5 no-show (rebook) | ₹99, button after 10 min of watching (both editable). See "Paid VSL call booking" below |
| CAM | Course sales page, opt-in popup, checkout link, welcome page, assessment form page, booking page, thank-you | W1 lead recovery (15 touches over 2 weeks), W2 buyer onboarding (20 emails over 3 weeks), W3 assessment unlock with 3 days to book (day 0, 1, 2, 3; stops on booking), W4 booked, W5 no-show, W6 call done | ₹699. W3 starts when the student completes module 3 (every lesson in it); W5 and W6 start when the call is marked No-show or Completed. The course and community access steps need the user's course |
| Lead generation | Opt-in page with the form on the page (name, email, phone, consent; hero button scrolls to `#form`), thank-you / download page (**Download now** → `{{funnel.resource_link}}`) | "Lead form submitted" (form submitted: tag `fn-lg-lead`, deal at **New lead** in the funnel's pipeline, the delivery email if **Email the lead magnet** is on, notify the team), "Paid: deal to Won" | No WhatsApp, no nurture. The lead magnet is any https link or a Library file (**Lead magnet link** in Settings). The delivery email has no `[EDIT]` copy, so it publishes straight away; turning the email off or on (while unpublished) adds or removes just that step, asking first if the automation was edited. Meta's **Lead** event fires on the form automatically once a Meta pixel (dataset) is picked on the Tracking tab (see "Automatic Meta events") |
| Start from scratch | None: the admin adds them (see "Editing the steps") | None | Type `blank`: no pipeline, forms or automations. Add pages by type, rename, drag to reorder, duplicate and remove; the first page gets the funnel's own address. Forms on its pages send people to the next step like any funnel |
| Lead magnet | Opt-in page with popup, delivery page (resource and next step) | W1 delivery and 7-day nurture (WhatsApp on days 0, 2, 5; stops on booking or payment; tags nurture complete), W2 trigger link clicked (Engaged, notify team) | Optional tripwire: a low-priced product's checkout link as the next step |

Forms with `redirectSetting` (paid webinar and CAM: the checkout) follow that setting whenever the
settings are saved. Until it's set, they go to the next page. Booking sections on the funnel's pages follow the settings' **Booking calendar** the same way, live
pages included; a booking section someone pointed at another calendar keeps it. Links to the funnel's own pages, such
as the booking page in call recovery messages, are written into the messages as full addresses.

## Paid VSL call booking

Pop-up form → small payment (₹99 by default) → a locked video → a "Book your call" button once they've
really watched for the set time → the booking calendar with qualifying questions.

- **The product** is made with the funnel (`<funnel>: video access`, the funnel's price) and goes on sale when the
  funnel is published. After paying, the checkout sends buyers straight to the watch page with a signed thank-you
  reference (`?asr_ty=`).
- **The gateway** is the account's own: the product takes the first connected of Razorpay, PayU, Cashfree, Instamojo
  and Stripe when the funnel is made, and **gateway** (`update_paid_vsl_funnel`, or the product's provider in
  Payments, or the funnel's Settings tab → **Payment gateway**) switches it to another connected one. PayPal is
  picked only when it's the only one that takes the product's currency, never for INR. PayU, Cashfree
  and Instamojo return through `/pay/return` like the others, so the thank-you reference and the paid automations
  work the same (docs/PAYMENTS.md). Connecting or removing a gateway, and publishing, move funnel products whose
  gateway isn't connected to the first connected one (`alignFunnelProductGateways`), so connecting PayU later is
  enough. While no gateway is connected, the funnel page shows a warning (`funnelGatewayWarning`), the create dialog
  says to connect one, `publishFunnel` still goes live but returns the warning (shown after Publish, and as `warning`
  from MCP `publish_funnel`), MCP `get_funnel` returns it as `paymentWarning` and `get_paid_vsl_funnel` as
  `payment.warning`; the checkout itself says payments aren't set up yet and names no gateway.
- **The watch page** has a "VSL watch" section. It opens only for a paid order for the funnel's product (from that
  reference) or the contact's own signed watch link (`?v=`, sent by W2 and available as `{{funnel.watch_link}}`).
  Anyone else sees the locked message. After paying, the buyer lands there on the funnel's own domain when it has one
  (docs/PAYMENTS.md "After paying: the next step"). The reference opens it for 24 hours after the payment and only while
  the order is paid (`app.vsl_watch_open`); `?v=` links never expire.
- **The watch pass.** The first visit with `?asr_ty=` or `?v=` sets a signed watch-pass cookie (`asr_vw`: contact,
  expiry and an HMAC over host, page and contact; 90 days; host-only, the page's path, httpOnly, Secure, SameSite=Lax)
  and 303s to the same address without the token (`apps/web/src/lib/vsl-pass.ts`; on the app's address through
  `/api/vsl/pass`). Later visits open from the cookie. A visit from the payment also keeps the reference for 15 minutes
  (`asr_vty`), so the Purchase Pixel event still fires with the server event's id. Either cookie skips the edge cache
  (`hasPersonalParams`, the proxy's matcher and next.config's CDN rules), and the unlocked page is `no-store`, so it's
  never cached or shown to anyone else. Like the `?v=` link, the pass isn't withdrawn by a refund (the reference is).
- **Links on the client's domain.** `{{funnel.watch_link}}` is `https://<domain>/<watch page>?v=…` when the watch page
  is live on a verified domain (else the app's address; old links keep working). The watch page's "Book your call"
  button opens the booking page at `/<slug>` on that domain with the buyer's contact link (`vslBookHref`), so the
  booking form is filled in and books the same contact; an old `/p/<account>/<slug>` address on the client's domain
  308s to `/<slug>`. A full link typed into the button (`https://<domain>/<slug>`) counts as the account's own page
  when the domain is the page's own or one of the account's connected site domains (`vslBookLink`): it gets the
  contact link too, and on the same domain it becomes `/<slug>`. Buttons, menu links and pop-up links to a page on the
  same site open in the same tab (the page's saved contact goes with them); only links to other sites open a new tab
  (`newTabProps`). The video can't be skipped ahead or sped up, pauses when the tab is hidden,
  and resumes where they left off. Until the button appears a line under the video counts down ("Keep watching: the
  button to book your call appears in 9:41."): the section's `unlockNote` changes it (`{time}` is the time left) or
  hides it (`""`), on the canvas (click the line to edit it; cleared, it goes back to the default), in the section's
  settings ("Line under the video…", "Hide this line"), or MCP `update_section` / `update_node` and the funnel-level
  `update_paid_vsl_funnel` (`player.unlock_note`; `get_paid_vsl_funnel` returns it and the line shown). Its classes for custom CSS: `.asr-vsl`, `.asr-vsl-countdown`, `.asr-vsl-button`, `.asr-vsl-locked`.
- **Your own Book button.** The player's `unlockButtonHtml` (section settings "Your own button (HTML and CSS)", MCP
  `update_paid_vsl_funnel` `player.unlock_button_html`, `update_section` / `update_node`; at most 20,000 characters)
  replaces the default "Book your call" button once the video unlocks. `{href}` in it becomes the same link the default
  button gets (`vslBookHref`: the funnel's own domain when the page is served there, the buyer's `asr_c` contact link).
  The server cleans it (`vslButtonHtml` in `packages/core/src/vsl-gate.ts`, sanitize-html: no scripts, event handlers,
  iframes or `javascript:` links; `target` is removed so it opens in the same tab) and the browser draws it in a shadow
  root (`<asr-vsl-button>`, `:host { all: initial }`), so the page's CSS and its CSS don't touch each other. It needs
  `{href}` on an `<a href>` (or `data-href` on any element, e.g. a `<button>`); empty, only spaces, without `{href}`,
  broken past repair, or drawn invisible / zero-sized / failing in the browser, the default button shows instead.
  `get_paid_vsl_funnel` returns it and `unlockButtonShown` (`custom` or `default`).
- **Hide until the video unlocks.** Any block, section, row, column or element on a page (not the locked video itself)
  can be hidden until the visitor's video unlocks: the node's `hideUntilVideoUnlocks` (builder: Advanced → "Locked
  video", or a section's settings; MCP `insert_node` / `update_node` / `update_section` `hide_until_video_unlocks`;
  `get_page_tree` and `get_page` show it). The builder marks such parts with a dashed outline and "Hidden until video
  unlocks", and Layers with "after video". While the video is locked the server leaves them out of everything it sends
  (`visitorContent` → `withheldVslContent`: the server HTML, the page data, cached copies): only an empty marker
  (`{ id, type, props: {} }`) keeps the part's place, and the player's own button and booking link are left out too.
  Once `app.vsl_watch` says the video is unlocked, the beat to `/api/vsl/watch` that asked for them (`r: 1` with the
  page's address) gets the published page's gated parts (`vslReveal`: only when the published page at that address is
  the watch token's page), their style sheet, forms and calendars, the booking link and the cleaned own button; the
  page draws them in place without a reload (code blocks size themselves as usual). Their links to the account's own
  pages get the buyer's contact link and the funnel's domain like the Book button (`unlockedContent`). A visitor whose
  video is already unlocked (a return visit, another device with the watch link) gets the whole page from the server
  at once. No migration: the unlock is `vsl_watch_progress.unlocked_at`. Order form (checkout) blocks can't be hidden
  this way (they're drawn on the server).
- **Watch time** is counted in the browser only while it plays and is in view, sent every ~15 s to
  `/api/vsl/watch`, and capped on the server by `app.vsl_watch` (no more than the time since the last beat, at most
  60 s per beat). Progress is kept per contact and page in `vsl_watch_progress` (read by the team with the funnels
  module; only the server writes). When it reaches the unlock time the button appears, a note is added to the contact and the unlock tag
  (`fn-pvsl-watched`) starts W3 and moves the deal to Watched.
- **The Book button's delay** has one stored value: the funnel's `bookAfterMinutes` (whole seconds; minutes may be
  decimal, `0.5` is 30 s, and the field also takes `m:ss`; 10 min if unset). It's edited on the **watch page**: in the
  page editor, the locked video section's settings ("Show the button after") read and write the funnel's value, save it
  straight away (not with the page draft) and the live watch page uses it at once. Funnel → Settings only shows it, and
  saving that form leaves it alone. MCP: `update_paid_vsl_funnel`'s `book_after_minutes` (and its alias
  `player.unlock_minutes`) set it; `get_paid_vsl_funnel` returns it as `settings.bookAfterMinutes` and
  `watch.player.effectiveUnlockMinutes`. A watch section's own `unlockMinutes` counts only on a page outside a funnel;
  on a funnel's watch page it's cleared whenever the page is saved (`app.vsl_watch_page` ignores it there too).
- **Owner preview**: admins get **Preview watch page** on the funnel page. It opens the signed-in draft preview
  (`/preview/<account>/<page>`, the person's own session and RLS), which plays the locked video with the funnel's
  video link and delay without paying. Watch time is counted in the browser only and nothing is saved. To check it
  without signing in (or to send it to someone), use a signed preview link (below).
- **Placeholder copy**: messages still marked `[EDIT]` (or holding a template's `[bracket placeholder]`) are skipped
  by the automation runner (logged as not sent), however the automation was switched on, so placeholder text never
  reaches contacts. See "Publishing".
- **Booking**: the booking page uses the funnel's calendar; its booking questions are the qualifying questions.
- **MCP**: `create_paid_vsl_funnel`, `get_paid_vsl_funnel`, `update_paid_vsl_funnel` (price, gateway, video, unlock minutes,
  calendar, WhatsApp channel, landing hero, pop-up, player, qualifying questions, stage names),
  `set_paid_vsl_followup` (the abandoned-payment follow-up), `list_paid_vsl_leads`, `list_paid_vsl_payments`,
  `get_vsl_watch_progress`; `list_funnels` (type `paid_vsl_call`), `publish_funnel` and `delete_funnel` work as for
  every funnel.

## Paid long-form call booking

`paid_long_form_call` (`funnel-templates/paid-long-form.ts`), the builder template for the Paid long-form call
booking funnel type (docs/ONBOARDING-REVAMP.md "Built-in funnel types"): people apply, pay, then book.

- **Steps:** Sales letter (the long-form call booking letter; "Apply for a call" opens the application pop-up) →
  Checkout (`{{funnel.offer_link}}`) → Booking page → Not a fit page (only for disqualified answers, never "the next
  step") → Thank-you page.
- **Application:** the call-booking application (two steps, the lead is saved after step 1; placeholder qualifying
  questions). It goes on to the checkout; the disqualify rules (left for the owner to set) send people to the Not a fit
  page, so they never reach the payment.
- **Payment before the call:** the funnel makes its own product (₹499 by default, the "Price to book a call" setting;
  archived until the funnel is published, like the Paid VSL's) whose buyers go straight to the booking page. The
  Payment gateway card and the "connect a gateway" notice work as for the Paid VSL.
- **Pipeline:** Applied → Paid → Call booked → No-show → Call done → Follow-up → Won → Lost.
- **Automations:** W0 started the application, W1 applied but not paid (payment reminders until they pay), W2 paid but
  not booked (book your call), W3 booked (confirmation and prep), W4 no-show (rebook: the payment still covers the
  call), W5 call done (follow-ups with the owner's offer link).
- Creating a funnel without settings (e.g. MCP `create_funnel_from_template` with none) keeps the template's defaults;
  only the settings passed replace them.

## Videos for VSLs and webinars

A paid VSL's video (the funnel's **Video link**, and a VSL watch section's own link) and an evergreen webinar's video
take a video from the Library (MP4 or MOV, up to 50 MB, the Supabase file limit; the field's **Add from Library** button
picks one), or a
YouTube (unlisted) or Vimeo link. Google Drive links are refused when saved (`assertNoNewDriveVideo` in
`drive-video.ts`, called by `instantiateFunnelTemplate`, `saveFunnelSettings`, `savePageContent` for `vsl_watch`
sections and `updateWebinar`, so the app, MCP and imports all get the same message, `NO_DRIVE_VIDEO`): Google limits
how often a Drive file can be streamed ("too many users have viewed or downloaded this file"), and a busy VSL or
webinar then gets stuck for everyone.

- **Videos already saved** as Drive links keep playing as before (the Drive fallback in the locked player stays) and
  saving the same link again is allowed, so nothing breaks. They're flagged instead: a warning under the field
  ("This Drive video still plays for now; replace it soon"), the paid VSL checklist's video item ("Replace the Google
  Drive video") and the Funnels list's health note for live funnels.
- **Longer videos** than 50 MB go on YouTube (unlisted) or Vimeo.
- Course lessons and ordinary page Video sections still take Drive links (there the Drive player is an acceptable
  fallback); see docs/COURSES.md.

## Checkout on your domain

A funnel's checkout looks and lives like the rest of the funnel:

- **Same address.** Forms, the pop-up and the payment return keep the links stored on the app's address (made before
  a domain is attached, and used in emails), but when the visitor is on the account's own verified domain, the
  redirect is moved onto it as it's followed (`linkOnClientDomain`, `linkForRequest`): the form's submit and headless
  submit replies, and `/pay/return`'s thank-you and offer redirects. `/pay/<product>` and the other shared paths are
  served on every domain, and the account's own pages `/p/<account>/<slug>` become `/<slug>`. Anything else (other
  sites, other accounts' pages, the app) is left alone, and nothing moves to a plain http address.
- **Same look.** The checkout of a funnel's product (its own product, or the product it sells) takes the funnel's look
  (`app.product_funnel_look`, trusted server step): what `get_funnel_look` shows, i.e. the first section page's theme
  (its draft, which `set_funnel_look` writes; else its live version). Website (HTML) pages are skipped, so a client's
  own HTML landing page in front (whose stored theme is only the default) doesn't reset it to indigo. Brand colour, light / dark, fonts and
  theme tokens, as `--ck-*` variables (`lib/checkout-look.ts`) read by the checkout card and form; buttons use the
  gradient, button text and corners, and the card the surface and radius. Products outside a funnel keep the plain
  checkout.
- **The funnel's gateway.** "Secure payment by …" names the gateway the product uses (Razorpay, PayU, …), and only once
  it is connected. Without one the checkout says payments aren't set up yet (`getPublicProduct`'s `unavailable`:
  `no_gateway`, `inactive` or `no_webhook`), and MCP flags it (see Paid VSL call booking above).
- **Phone country.** Its phone field starts on the account's country (docs/FORMS.md "Phone country").
- **Checkout links on the domain.** So the visitor's id (`_asr_vid`), Meta's `_fbc` / `_fbp` and the campaign stay on one
  domain from the first page to the thank-you page, the funnel's own checkout link is on its live domain
  (`checkoutLinkOn`; `app.funnel_live_host`, the domain of the funnel's first published page step, for the team with
  funnels view; `app.product_live_host` for the server). The funnel's offer link (`settings.offerLink`, the opt-in
  form's redirect, `{{funnel.offer_link}}` and the `offer_link` custom value) moves there when the funnel is published
  or its settings are saved, while it's still the product's own `/pay/<product>` link (a link someone pointed
  elsewhere is left alone); the funnel page's "Checkout page" link shows it. Funnels already live before this were
  moved once by migration `1437_funnel_links_backfill` (the offer link, the funnel's own forms' redirects and the
  `offer_link` custom value, only where they still pointed at the old link). `{{order.checkout_link}}` (a "Checkout
  abandoned" message) is on the live domain of the funnel that sells the product (live funnels first). No domain: the
  app's address. `/pay/<product>` works on both, so old links keep working; the checkout's back / cancel address stays
  on the domain it was opened on.

## A funnel's domain

A funnel's links are on one of the account's active **site** domains (never a portal domain). Settings → **Domain** picks it
(admins; `funnels.domain_id`, migration 1499; MCP `domain_id` on `create_funnel_from_template` and `update_funnel`,
returned by `get_funnel` and `list_funnels`):

- **Automatic** (null, the default): the domain whose home page is in the funnel, else the oldest (`primarySiteDomain`).
- **A picked domain:** the steps' links (Steps tab, `get_funnel_step`, first in `list_funnel_steps`), the checkout link and
  where people go after paying or booking (`app.page_live_host`) use it. It can be a website's domain too.
- A picked domain that isn't active is skipped until it is; a removed one puts the funnel back on Automatic. Portal
  domains, ones that aren't live yet and other accounts' are refused (the foreign key includes `sub_account_id`).
- Duplicating keeps it; copying to another client account starts on Automatic.
- It only chooses links: published pages still open on every site domain of the account.

`update_funnel` changes only what's passed (`updateFunnelSettings`, `funnelSettingsPatchSchema`). Don't use
`funnelSettingsSchema.partial()` for a change: Zod 4 fills the defaults of left-out fields, which resets saved settings.

## Links in messages on the client's domain

Every link the CRM makes for a client's own audience opens on that account's working domain, so people never see the app's
address. One lookup decides, for every sender: `clientOrigins` / `clientPublicOrigin` in `packages/core/src/client-origin.ts`
over `app.client_public_hosts` (migration 1513; a run looks each account up once with `clientOriginsForRun`). Web pages use
`audienceOrigins` (`apps/web/src/lib/audience-origin.ts`) and the MCP tools `ctx.audience(...)`, as the signed-in person.

- **Which address:** the working domain the link was asked for on, else the oldest `active` site domain, else an `active`
  member portal domain (shared links only, it has no pages), else the agency's own app domain when the person was on it,
  else the app's address (`APP_URL`). Domains that are waiting for DNS, issuing SSL or have a problem are never used, and
  a lookup that fails never stops a message: its links stay on the app's address.
- **What uses it:** unsubscribe links and the `List-Unsubscribe` header of broadcasts and automation emails, the emails' own
  logo and countdown pictures, trigger links, links from the app pasted into a message or an email design
  (`textOnClientDomain`), booking and reschedule / cancel links, webinar registration, join and room links, checkout,
  payment-failed and order links, invoices, credit notes, documents, reminders to sign, billing details forms, review
  requests, the watch page, Library files' public and short links, form, page and booking links the team copies. The member portal has its own
  address (`app.portal_address_of`, docs/COURSES.md "Portal address").
- **What stays on the app's address:** the team's own links (alerts, invitations, "Open the contact"), previews and studio
  reviews, embed codes and scripts, webhooks, sign-in callbacks, and agency or ASR plan payments.
- **Serving them:** the proxy lets these paths through on a client's domain as they are (`isPublicApi` and `SHARED_PATH`);
  a new public path that goes into a message must be added there, and tested in `apps/web/test/proxy.test.ts`. Routes redirect
  with relative addresses, so the server's own host never shows.
- **Links already sent** on the app's address keep working: the tokens name the record, not the address. A link sent on a
  domain works while the domain is connected, so removing a domain breaks the links already sent on it.

## Preview links

`get_preview_link` (MCP) gives a signed link to a page's saved draft that opens without signing in or paying:
`/preview/<account>/<page>?pt=<token>`. Use it for drafts and for steps that are locked for visitors, such as a Paid
VSL watch page (the video plays, the Book button unlocks after the funnel's delay, nothing is saved). Give `page_id`,
or `funnel_id` and `step` (key, name or id); a checkout step returns its public checkout. Links last 24 hours by
default (`expires_hours`, at most 168).

- The token names the page and its expiry, signed with a key only for these links (`page-preview-links.ts`), so it
  opens that page of that account and nothing else; a person needs the funnels module to make one, and only for
  pages they can read.
- The page is read with `app.preview_page` (trusted server step) once the link checks out; the proxy lets `/preview`
  through without a session only when the request carries `pt`. Website (HTML) pages are served as written at
  `/preview/<account>/<page>/html` in the same sandbox as when published (on the pages host when there is one, see
  "The pages host"), without tracking. Both are `noindex`.
- Expired or changed links show "This preview link has expired". Forms, bookings and order forms on a preview are
  real, as in the signed-in preview.

## Tracking (Meta Pixel, Conversions API, head / body code)

Admins manage it under **Pages → Tracking** (site-wide) and on a funnel's **Tracking** tab.

- **Meta datasets** (`meta_datasets`): name, dataset (pixel) ID, an optional Conversions API token and
  an optional test event code. The token is encrypted with `APP_ENCRYPTION_KEY` (like AI keys); people
  can't read the column back (column grants), the UI only shows its last four characters, and the
  server reads it through `app.get_meta_dataset()` with `withService`. **Send test event** sends a
  `PageView` with the test event code (Events Manager → Test events) and saves the result on the row.
  Events go to `https://graph.facebook.com/{META_GRAPH_VERSION, default v27.0}/{pixel}/events` with
  `partner_agent: "asr-all-in-one"`; errors are reduced to Meta's message with tokens masked.
- **Which dataset a page loads**: its funnel's (`funnelSettings.metaDatasetId`, if switched on), else
  the site default (`site_tracking_settings.meta_dataset_id`, same client account only, cleared when
  the dataset is removed). The default is chosen under **Every page → Default Meta dataset (all published
  pages)** or with **Make default** on a dataset (`setDefaultMetaDataset`, MCP `set_default_meta_dataset`,
  which changes only the default); the dataset then shows **Default for all pages**.
- **Head / body code** at three levels, in this order after the Pixel: site
  (`site_tracking_settings.head_code/body_code`), funnel (`funnelSettings.headCode/bodyCode`) and page
  (`pages.content.headCode/bodyCode`, edited under the page's ⋯ → Tracking code, live once published).
  Up to 20,000 characters each. Adding or changing code needs the permission
  `funnels.custom_code` ("Custom code on pages (head/body scripts)"; on by default, a role can have it turned off), enforced by the `app.guard_custom_code` trigger;
  saving other settings that leave the code unchanged doesn't.
- **Where it runs** (security): the code runs in visitors' browsers, and the app's own addresses carry
  signed-in sessions. So:
  - Built (section) pages add the head / body code **only on the client's own verified domain**
    (`isOwnClientDomain`: not an app host, and `resolve_domain` maps it to the page's client account).
    The **Meta Pixel** (Meta's fixed base code and a digits-only pixel id, with PageView) loads on the app's
    `/p/…` addresses too (`buildTrackingParts(…, { pixelOnly: true })`, also the cached `/cdn/p-page` copy
    and the lite `/site` route), never the code; the Tracking screens say so. Ads should still point at
    the client's domain, where the Pixel's cookies belong to the client's site.
  - Website (HTML) pages (`/site/…`) always get the code injected into the document (before
    `</head>` / `</body>`), inside the CSP sandbox. On the client's own verified domain the sandbox adds
    `allow-same-origin` (and `allow-presentation`) so tracking cookies and video players work
    (`SITE_SANDBOX_CLIENT_DOMAIN`). On app hosts the page runs on the isolated pages host the same way ("The pages host"),
    or stays opaque (`SITE_SANDBOX`) when none is set up.
  - For Meta, the domain should also be verified in Business Settings → Brand safety → Domains.
- **Native tracker:** every public page also sets the first-party tracking cookies and fills the forms' tracking (see FORMS.md → Tracking). It needs no Pixel and runs on app addresses too.
- Visitors' pages read all this through `app.published_page_tracking(page_id)` (anon, published pages
  only): the pixel id and the code, never the token.

### Meta events (the "Send Meta event" workflow step)

An automation step that sends one Conversions API event (`meta_event` in `workflow-schema.ts`; runner in
`meta-events.ts`; payload built by the pure `buildCapiEvent` in `meta-capi.ts`).

- **Dataset**: the step's own, or (left empty) the dataset of the funnel the workflow belongs to. A
  workflow can't be turned on without one. A dataset with a test event code shows a **Test mode** badge
  and its events go to Events Manager → Test events.
- **Event**: any of Meta's 17 standard events (AddPaymentInfo, AddToCart, AddToWishlist,
  CompleteRegistration, Contact, CustomizeProduct, Donate, FindLocation, InitiateCheckout, Lead,
  Purchase, Schedule, Search, StartTrial, SubmitApplication, Subscribe, ViewContent), or a custom name
  (`^[A-Za-z][A-Za-z0-9_]{0,39}$`), sent server-side through the Conversions API like any other. The
  picker (`MetaEventPicker`, also used for a form's Meta event and button clicks) points out a custom
  name that looks like a standard one ("lead" → Lead), since Meta counts them separately.
- **Action source**: automatic (`website` for form, booking, checkout, webinar sign-up and link-click
  triggers; `system_generated` for tags, pipeline and other triggers) or picked by hand.
- **Value and currency** (INR by default; a Purchase needs a value). Merge fields work, and `₹1,999`
  reads as 1999. On "Payment received", an empty value sends the order's amount and currency, and
  `order_id` is always added. Extra `custom_data` rows (key / value, merge fields in values). The
  builder suggests Meta's documented parameters for the chosen event (`metaParamsForEvent`:
  content_ids, content_name, content_type, content_category, num_items, search_string, status,
  predicted_ltv, delivery_category) and sends them in Meta's types (`coerceMetaParam`): content_ids as a
  list (comma-separated in the builder), num_items and predicted_ltv as numbers.
- **Event id** (deduplication with the browser Pixel): "from the trigger" uses the form submission's
  `event_id` (website forms: the contact's latest, set by the same submission) or the order id; otherwise,
  and with "unique to this run", `wf:<workflow>:<step>:<contact>:<enrollment>`, so a retry never counts
  twice.
- **Customer information**: automatic (email, phone, first and last name, city, state, PIN code,
  country from the contact; the contact id as `external_id`; `fbc`, `fbp`, IP and browser from the
  tracking of the record that started the run, else the contact's tracking fields) or a custom mapping
  with merge fields (IP and browser still from tracking). Without `fbc` but with `fbclid`, `fbc` is
  rebuilt as `fb.1.<when the click was first seen>.<fbclid>`, never with the time of sending.
  Normalising follows Meta: emails trimmed and lowercase; phones digits with the country code (+91
  added to 10-digit numbers); names and places lowercase without spaces or punctuation; countries as
  two-letter codes. Everything is SHA-256 hashed except IP, browser, `fbc` and `fbp`.
- **event_source_url**: the tracking's last page, else the landing page. **event_time**: when the
  contact entered the workflow (the trigger's time).
- **Outcomes**: sent; *skipped* when the dataset is missing, off or has no token, the event is older
  than 7 days, or there isn't enough customer information (needs an email, a phone, or IP and browser);
  *failed* on a 4xx (no retry), a bad Purchase, or a reply that doesn't confirm the event (`events_received`
  0 or missing: "Meta received 0 events" with Meta's message). A 5xx, rate limit (429 / throttling codes) or timeout
  (10 s) is retried 3 times, 1, 5 and 15 minutes later (the enrollment waits on the step), then given up.
  Page events relayed from the browser are tried once more right away. A rejected token (401 / 403, code 190)
  is also written to the server log.
  The workflow always carries on, and a step that was already sent isn't sent again.
- **Delivery log** (`meta_event_log`, migration 0169): one line per attempt with the dataset, workflow,
  step, contact, run, source (`workflow`, `auto` or `browser_relay`, see below), event name and id,
  action source, status, test mode, HTTP status, events received, fbtrace id, error (up to 500
  characters, tokens masked), Meta's error code (`error_code`, migration 1403), Meta's warnings and messages from
  its reply (`messages`, up to 10 of 300 characters, shown as "Meta said: …") and `match_keys` (which kinds of information matched, e.g. `em`, `fbc`;
  never the hashes, payload or token). Written only by `app.record_meta_event` (`withService`); read by
  account admins (RLS); audited; kept 90 days (`app.meta_event_log_prune` from the tick job). Shown under
  **Pages → Tracking → Recent events**, as "Meta events" under a contact's History, and in the
  workflow's activity ("Meta event: Lead: sent (test mode), matched on …").
- **Tracking health** (Pages → Tracking, `metaTrackingHealth` in `meta-health.ts`, read as the admin from the
  delivery log): a checklist (default dataset for all published pages; published funnels with no dataset of their
  own and no default; a test event code still on for a dataset in use; the Conversions API token; the last event
  Meta accepted) and a red banner when Meta rejected a token or 3 sends in a row failed since the last accepted one.
  Each dataset shows its failures since then and the last error; **Check token** asks Meta for the dataset with
  the token in the Authorization header (`GET /{pixel}?fields=id,name`: no event, nothing saved). It never changes
  the test event code or the datasets.
- **MCP**: `list_meta_datasets` (read-only: datasets without tokens, test mode, recent events with `error_code` and
  `meta_messages`), `get_tracking_health`, `check_meta_token`, `set_default_meta_dataset`, and `get_workflow`
  lists the step types including `meta_event`.

### Automatic Meta events (no automation needed)

The server sends the common events itself (Conversions API) and the page fires the same event in the
browser (Pixel) with the same event id, so Meta counts each once.

- **Switches** (Pages → Tracking for the site; a funnel's Tracking tab for that funnel), one each, on
  until someone turns them off (`autoEvents` on `site_tracking_settings` / `funnels.settings`, migration
  0170; `AUTO_META_EVENTS` in `meta-event-schema.ts`). Nothing is sent without a dataset that is on and
  has a token. Inside a funnel the funnel's switch and dataset apply (its dataset, else the site's);
  outside, the site's. A record belongs to a funnel when its form, calendar, product, webinar or page is
  one of the funnel's assets or steps, or is placed on one of its pages (`app.meta_record_funnel`).
  - **Lead** on a form submit (the form's own **Meta event** name if set, in the form builder), on
    section-page forms and on website (HTML) page forms. Event id: the submission's `event_id`.
  - **Schedule** on a booking made by the visitor (booking pages, booking sections, round-robin team calendars), not ones staff add in the app.
  - **Purchase** on a paid order. Event id = the order id. The first payment of an instalment plan is
    a Purchase too; renewals and later instalments aren't sent automatically.
  - **Subscribe** on a subscription's first payment (`sub:<id>`), **StartTrial** when a free trial
    starts (`trial:<id>`).
  - **CompleteRegistration** on a webinar registration by the visitor: the registration page and the
    tracked join link (`/w/join`, its email step). Registrations an automation makes after a form are
    left out (the form already sent its Lead). The registration page (`/w/<webinar>`) loads the Pixel of the
    dataset that gets it (`app.webinar_meta_pixel`, migration 1410: the webinar's funnel's, else the site's; only when
    it can send) and, after a sign-up, fires the event (its name, renamed or not) with the registration's event id and
    the person's hashes (`knownVisitorForRegistration`, `app.meta_registration_contact`). The join link opens the room
    straight away, so its registrations have the server's copy only.
  - **PageView** (always) and **ViewContent** (a switch, off until turned on): the Pixel fires each with its own event
    id (`pixelSnippet` queues `[name, id, time]` on `window.asrPixelEvents`), and the page tracker sends the same ids
    to `POST /api/track/event` (relayed to the Conversions API, source `browser_relay`) once the Pixel has set `_fbp`
    and the visit is known (at most 3 seconds; at once if the visitor leaves first), each once. Only published pages
    (they have a signed page token) send the server copy; known visitors get advanced matching on PageView from the
    Pixel's init (below).
- **How it's sent**: triggers on `form_submissions`, `appointments`, `orders`, `subscriptions` and
  `webinar_registrations` (and `app.submit_site_form`) put a row in `meta_event_queue` (migration 0170;
  readable by account admins, written only by the database). Queuing never fails the visitor's request.
  The tick job's `runMetaAutoEvents` claims due rows (`app.meta_auto_claim`, `withService`), builds the
  event like the workflow step (customer information and tracking from the record) and records it in the
  delivery log with source `auto`. 5xx, rate limits and timeouts retry 3 times (1, 5, 15 minutes).
  Lead, Schedule and CompleteRegistration carry `custom_data.content_name`: the funnel's name when the form,
  calendar or webinar is in one, else the form's, calendar's or webinar's own name (`app.meta_auto_context`,
  migration 1403; website (HTML) page forms have none).
- **One Lead per person in a funnel**: only a person's first Lead form in a funnel sends Lead (server and
  Pixel); their next one there within 24 hours sends nothing, and an assessment or application form sends
  SubmitApplication (docs/FORMS.md "Meta event": form type, `app.meta_form_event_name`).
- **Renaming**: each switch (except Lead, which uses the form's own "Meta event") has **Send … as**, the
  same event picker: any standard event or a custom name. Stored as `autoEvents.names` keyed by the
  default name (`{ "Schedule": "Booked_Call" }`); a funnel uses its own names, things outside funnels the
  site's. `app.meta_auto_event_name` applies it when queueing and on the thank-you page, and published
  pages pass it to the tracker (`asrTracking.name('Schedule')`), so the browser copy keeps the same name
  and Meta still counts it once.
- **Browser side** (same event id, wherever the Pixel runs: the client's own domain and the app's `/p/…` addresses):
  - Forms (section pages, popups, website pages) fire `Lead` (or the form's event name) after a
    successful submit with the submission's `event_id`; booking widgets fire `Schedule`.
  - After a payment, the product's thank-you address gets `?asr_ty=<signed reference>`. A page opened
    with it fires the Purchase / Subscribe / StartTrial with the server's event name, id and amount, only
    for a payment of the page's own client account in the last two days (`app.meta_thankyou_event`), and
    initialises the Pixel with the buyer's hashed details (advanced matching: the same person and `external_id`
    as the server's event).
- **Custom browser events**: `window.asrTracking.event(name, data)` on any published page fires the
  Pixel event (standard names with `track`, others with `trackCustom`) with a new event id and sends it
  to `POST /api/track/event`, which relays it to the Conversions API with the same id (source
  `browser_relay`). The dataset comes only from the page's signed token (`pageEventToken`), never from
  the browser. The route always answers 204 and quietly drops forged tokens, bad names, bodies over 8 KB
  and more than 30 events a minute from one IP (300 per page); IP and browser come from the request.
  Section pages: each button has **Track click as Meta event** in its section's settings (the same
  event picker; stored as `events` on the section, keyed by the button's path: the name, or
  `{ name, value, currency }` when a value is set), which calls `asrTracking.event(name, { value,
  currency })` on click. The AI connector sets them with `update_section` `events` (null removes them); a replaced
  section keeps them.
- **Deduplication**: before sending, `app.meta_event_sent(dataset, name, event_id)` checks the log. If
  an automation's "Send Meta event" step for the same thing (or the automatic event) already sent it, the
  second copy is *skipped* and shows in the Events log as "already sent by …". The step's builder warns
  when its trigger overlaps an automatic event; nothing is suppressed silently.
- **Datasets card** shows "Last event received" per dataset (the newest sent event from any source).
- **Matching the person (Event Match Quality; tracking audit P1)**:
  - Every Conversions API event hashes email, phone, first and last name, city, state, PIN code, country and the
    contact id (external_id), plus IP, browser, fbc and fbp as they are. external_id also carries the browser's visitor
    id (`_asr_vid`, from the record's or page's tracking; `metaExternalIds`), so an anonymous visitor's PageViews and
    their later Lead are one person to Meta; before a form, a relayed PageView's external_id is the visitor id alone. Contacts have no address columns, so city,
    state, PIN code and country come from custom fields with the usual keys (`city`/`town`/`district`,
    `state`/`region`/`province`, `pincode`/`pin`/`zip`/`postal_code`/`postcode`, `country`/`country_code`). With no country,
    the phone's calling code names it (+91 is `in`; `countryFromPhone`; +1 and +7 name none).
  - **Pixel advanced matching**: after a form (hosted forms, pop-ups, embeds, headless forms, and website forms sent by
    script) the reply carries `am` (the same SHA-256 hashes the server sends, one value each: em, ph, fn, ln, country,
    external_id = the hashed contact id; never the details) and `ak`, a signed visitor key (`visitorKey`: account,
    contact and a 90-day expiry; no details). `asrTracking.identify(am, ak)` keeps both in this browser
    (`localStorage` `asr_am`, 90 days, the site's own origin) and initialises every Pixel on the page again with the
    hashes before the Lead fires, so the browser and server events carry the same person and external_id. In a pop-up or
    embed the frame passes them to the page around it (`asr:form:submitted`). The Pixel's own init reads the stored
    hashes on later pages (`pixelSnippet`), so edge-cached pages stay the same for everyone. Website (HTML) pages at the
    app's address run in an opaque-origin sandbox without storage (on the pages host: storage in memory), so nothing is kept there; on the client's own domain
    the sandbox allows the site's origin and they keep it like any page. Plain website form posts (no script) get no
    advanced matching.
  - **Bookings** do the same: the booking reply (`/api/book/<calendar>`, booking widgets and booking.js) carries `am` and
    `ak` for the contact of the booking just made (`knownVisitorForAppointment`, `app.meta_appointment_contact`: made in
    the last 10 minutes), and the page calls `asrTracking.identify` before the Schedule fires. A **thank-you page** after a
    payment initialises the Pixel with the buyer's hashes from the signed reference (`thankYouPixelEvent`).
  - **Relayed events** (`asrTracking.event`) send the stored visitor key (`ak`) and the time they fired (`at`). The
    server checks the key's signature and that it names a contact of the page's own account (`visitorIdentity`, through
    `app.contact_link_contact`), then sends that contact's email, phone, name and contact id. The event time is the
    browser's when it's within the last 10 minutes (`relayEventTime`), else now.
  - **Missing fbc**: an event sent without fbc for a contact who came from a Facebook / Instagram ad (`cameFromMetaAd`:
    their first or latest source, or site source fb/ig/msg/an) keeps a note in the delivery log (and the server logs a
    warning). The contact's Meta events list shows **Event match quality hints** for its newest sent event
    (`metaMatchHints`: what's missing and how to add it); `list_meta_datasets` returns them as `match_hints`.

## Gallery, logos, map, header menu and footer sections

Sections for pages built from sections (Pages → a page → **Add section**), like GoHighLevel's image gallery,
logo strip, map, navigation menu and footer elements:

- **Gallery:** an optional heading and subheading, then pictures in a grid (two columns on phones, three
  on wider screens, four when there are exactly four), each with alt text and an optional caption. A picture
  without an image is left out of the live page.
- **Logos:** an optional heading ("As featured in" by default) and a row of client or press logos, shown
  in grey. A logo without a picture shows its name instead.
- **Map:** an optional heading ("Find us") and the address on Google Maps (Google's public embed, no API key
  or account needed), the address under it and a **Get directions** link. Zoom: city, area or street. A map
  without an address is left out of the live page.
- **Header menu:** the logo (or the business name until one is set), up to 8 links and an optional button.
  Links go to a section (`#pricing`, `#faq`, `#contact`…), another page or any https address (opened in a
  new tab); `#popup` opens the page's popup form. **Stay at the top while scrolling** is on by default
  (not in the editor, where it would cover the toolbars). On phones the links fold into a menu button.
- **Footer:** a name or tagline, contact lines (address, phone, hours) and up to 12 links, with
  "© year business name" under them. A page with a Footer section doesn't get the plain "©" line.

Pictures come from the media library or an https link, like every other image field. Text is edited on the
page; links, pictures and the sticky switch in the section's settings. The AI page builder doesn't add
these sections itself (it has no real pictures or address, and the menu and footer are the same across a site's pages);
add them in the editor or through MCP `update_page` (`list_section_types` describes them).

## Steps, team and social links sections

Three more sections for pages built from sections, like GoHighLevel's process, team and social icons elements:

- **Steps:** a heading ("How it works"), an optional subheading and numbered steps (title and a sentence each),
  side by side on wider screens and one under another on phones. The AI page builder can write and rewrite this one.
- **Team:** an optional heading and subheading, then each person's photo (round), name, optional role and optional
  short bio. A person without a photo shows the first letter of their name.
- **Social links:** an optional heading ("Follow us") and up to 8 buttons in each network's colour: Facebook,
  Instagram, YouTube, LinkedIn, X, WhatsApp (a `https://wa.me/91…` link), Telegram or Website (the page's colour).
  Pick the network and paste the profile link in the section's settings; links open in a new tab. A network
  without a link is left out of the live page, and the section too when none has one.

Team and Social links need real people and profiles, so the AI page builder doesn't add them; add them in the
editor or through MCP `update_page`.

## Order form section

Sell on a funnel page itself, like GoHighLevel's order form element, instead of sending visitors to a separate
checkout page. Pages → a page → **Add section** → **Order form**, then pick the product in the section's settings.
The heading ("Get instant access" by default) and subheading are edited on the page.

- The section shows the product's own checkout: price, name / email / phone, the order bump, coupons, GST, and the
  pay button. It's the same checkout as `/pay/<product id>`, so stock limits, quantities, subscriptions and trials,
  the thank-you page and upsells all work the same; nothing is set twice.
- Buyers come back to the product's thank-you page (or its redirect) after paying, with the tracking of the page they
  bought on.
- In the editor the form shows as it will look but can't be filled in. The preview link and the live page take real
  payments.
- Only products of the same client account can be picked; an archived or deleted product, or one from another account,
  isn't shown on the live page. The section has the id `order`, so a button or menu link to `#order` scrolls to it.
- The AI page builder doesn't add it (it can't pick a product for you). Through MCP, add `{"type": "checkout",
  "heading": …, "subheading": …, "productId": …}` with `update_page` or `update_section` (`list_section_types`
  describes it; product ids from `list_products`).
## Image and text section

A picture beside a heading, a short paragraph, up to 8 ticked lines and an optional button (GHL's image feature
element). **Picture on the** left or right (alternate them down a sales page); on phones the picture comes first.
Without a picture the live page shows the text alone. Lines are edited on the page or in the section's settings (add,
change, remove). The AI page builder can write and rewrite this section (with no picture unless one was given).

## Progress bar and audio sections

- **Progress bar:** a line of text ("Step 2 of 3") and a bar in the page's colour filled to a percentage (0 to 100),
  for multi-step funnels (GHL's progress bar element). Screen readers hear it as a progress bar with its value.
- **Audio:** an optional heading and a player for an https link to an audio file (.mp3, .m4a, .ogg or .wav; a podcast
  episode, a guided meditation). The file isn't uploaded or copied; the visitor's browser plays it from the link.
  Without a link the section is left out of the live page.

The AI page builder doesn't add either (funnel steps and real files); add them in the editor or through MCP
`update_page`.

## Tabs, image slider and dividers

- **Tabs:** an optional heading and up to 6 tabs, each a label and its text ("Who it's for", "What you get", "How it
  works"). Visitors click a tab, or use the arrow keys, Home and End once a tab has focus; screen readers hear real
  tabs. The AI page builder can write this section.
- **Image slider:** an optional heading and up to 12 pictures (link, description for screen readers, optional
  caption), one at a time with previous and next arrows and a dot per picture. **Move to the next picture every 5 seconds**
  turns on autoplay; it pauses while the pointer or keyboard focus is on the slider, and is off for visitors who ask
  their device for less motion and inside the editor. Pictures without a link are left out of the live page. Not for
  the AI builder (it needs real pictures).
- **Divider / space:** **Show** a thin line, three dots or just space, with **Space** small, medium or large, to
  separate sections. Not for the AI builder.

## Reviews section

**Reviews** shows the account's own reviews on the page: the newest ones the team chose to show in Reputation (**Show on
website**), each allowed by the customer on their rating page (docs/REPUTATION.md "Reviews widget"). Settings: a
heading and **How many reviews** (1 to 24). Cards have the stars, the customer's words, first name and last initial,
and the month. The live page leaves the section out until there's a review to show (or while Reputation is off); the
editor says what to do instead. Read signed out through `app.public_reviews` (`loadPageReviews` in
`apps/web/src/lib/page-forms.ts`). Not for the AI builder (real customers' words only).

## Order confirmation

**Order confirmation** goes on the thank-you page a checkout sends buyers to. After a payment it shows the order: number
and date, the product, the order bump, upsells and downsells taken after it, the coupon discount, GST and the total paid;
for a subscription or instalment plan, how it renews (and when a free trial ends). The heading may use `{{first_name}}`
(the buyer's first name, "there" without one); a note goes under the total. The checkout's return address carries the
signed thank-you reference (`asr_ty`, the one the browser Purchase event uses); the page server checks it
(`thankYouOrder` in `packages/core/src/order-confirmation.ts`) and reads the order with `app.thankyou_order`
(withService), shown only when it's a payment of the page's own account made in the last two days. No email or phone is
shown, so a forwarded link shows little. Anyone who opens the page without paying sees nothing in its place; the editor
and preview show a sample order. Not for the AI builder (a real order only). From the MCP it's a section like any other
(`list_section_types`, `update_section`).

## Section backgrounds

Every section's settings have **Background**: the page's (the default), a light tint of the brand colour, the brand
colour, dark or white (GHL's section background). Text, links, buttons, the header menu and forms set to "Match page"
follow it: on the brand colour, buttons turn white with brand-coloured text. It's stored on the page's section as
`tone` (`"soft"`, `"brand"`, `"dark"` or `"light"`). The AI connector sets it with `update_section` `tone` (null goes
back to the page's), also without resending the section; a replaced section keeps it. `update_page` replaces every
section and doesn't keep it. On a
global section the background is part of the global section, so every page using it shows the same.

## Show on phones or computers

Every section's settings end with **Show on**: phones and computers (the default), **phones only** or **computers
only** (GHL's device visibility). The split is at 768 pixels wide, the same point where the header menu turns into its
phone menu. The live page leaves the section out on the other kind of screen; the editor still shows it, marked
"Phones only" or "Computers only" in its top-left corner. It's stored on the page's section as `hideOn: "mobile"`
(computers only) or `"desktop"` (phones only). The AI connector sets it with `update_section` `hide_on` (null shows
it on both); a replaced section keeps it, `update_page` doesn't. On a global
section it belongs to each page: pages using it choose for themselves.

## Announcement bar

A thin bar in the page's colour for a short notice (GHL's sticky announcement bar): one line of text ("Limited offer:
20% off this week only"), an optional **countdown** (days, hours, minutes and seconds on one line, hidden once the time
has passed) and an optional button (to `#popup`, a section or another page). **Stay at the top while scrolling** is on
by default; put the bar first. If the page also has a sticky header menu, turn it off on one of them (two sticky bars
would cover each other). Pages of a site usually share one bar: make it a global section (below). The AI page builder
doesn't add it; add it in the editor (Add section → Announcement bar) or through MCP `update_page`.

## Evergreen countdowns

A Countdown section, and the announcement bar's countdown, can count down to a date and time or (**Counts down to → A
set time from each visitor's first visit**, GHL's evergreen timer) run for a set length, from 1 minute to 30 days, from
the first time each visitor opens the page. The start is kept in the visitor's browser (per page and section), so
coming back doesn't restart it; when it's over the Countdown shows its "time is up" text and the bar's timer goes. In
the editor the timer starts afresh each time. In the page's JSON (`update_page`, the AI page builder) it's
`endsAt: "evergreen:<minutes>"`, e.g. `"evergreen:1440"` for 24 hours.

### Countdown: when time is up

The Countdown section's **When time is up** setting picks what happens once the time has passed: **Show a message**
(the default, and what older countdowns do), **Hide this section** (heading, timer and button all go), or **Go to
another page**: a page of the site (`/offer-closed`) or a full http(s) link, where visitors are sent as soon as the
browser sees the time is up, including when they open the page after it ended. #anchors, the pop-up, `mailto:` and
`tel:` links aren't followed (`countdownRedirect` in `packages/core/src/page-links.ts`). The editor keeps showing the
message, with a note saying what the live page does. Works with evergreen timers too, so each visitor's own deadline
can close the offer. In the page's JSON (`update_section`, `update_page`): `onExpire: "text" | "hide" | "redirect"` and
`expireHref`.

## Pop-up triggers

A page's pop-up form (More → **Popup form** in the page editor) opens from buttons linking to `#popup`. It can also
**open by itself** (GHL's pop-up timing):

- **After some seconds** on the page (1 to 300, 10 by default);
- **After scrolling down** part of the page (10% to 100%, half by default);
- **When they're about to leave**: the mouse leaves the page towards the browser's tabs or address bar (exit intent).
  Phones have no such movement, so it doesn't open by itself there.

**How often:** once per visit (the browser tab; the default), once a week, or every time the page opens. It never opens
by itself again on that browser once the form was sent from the pop-up, and never while another pop-up is open.
Buttons still open it any time. The choice is stored on the page's `popup` (`autoOpen`, `autoDelay`, `autoScroll`,
`autoRepeat`) and goes live when the page is published; the visitor's side is kept in their browser only
(`asr_popup_<form id>` in session and local storage). The AI connector sets it with `set_page_popup` (`auto_open`,
`auto_delay_seconds`, `auto_scroll_percent`, `auto_repeat`).

## Pop-ups

A page can have up to 10 pop-ups (`popups` on the page's content; `packages/core/src/page-popups.ts`). Each shows a
form, or a short message with a heading, text, image and a button (an exit offer, a notice). The first one is the
page's **main pop-up**, opened by `#popup` links (on older pages it's the single `popup` field, kept as it was); the
others are opened by `#popup:<id>` links, where the id is `pp-` and letters (never a form id, so the forms script's
`#popup:<form id>` keeps working on its own). Each pop-up has:

- a **name** for the team, and the header above its form (as in "Pop-up header" in docs/FORMS.md);
- **when it opens by itself** (as in "Pop-up triggers" below): only from buttons and links, after some seconds, after
  scrolling, or on exit intent; and **how often**;
- its **size** (small, medium, large) and **position** on computers: centred, or in a bottom corner without a dark
  backdrop. Phones always get a sheet from the bottom.

Two pop-ups never open by themselves at once, and one never opens by itself again on a browser that sent its form
(remembered per pop-up: `asr_popup_<id>`, and for the main one `asr_popup_<form id>` as before). The forms of all
pop-ups load with the page (`loadPageForms`).

**Back closes the pop-up** (every kind, and `/forms.js` pop-ups on HTML pages and other sites). Opening one adds a history
entry at the same address, with the page's own `history.state` plus `asrPopup: 1` (`asrForm: 1` for forms.js), so the
phone's Back closes only the pop-up and the next Back leaves. Closed with ×, Esc or a tap outside, the page steps back off
that entry, so Back is never needed twice; a reload with a pop-up open does the same. Safari ignores an entry added without
a recent tap, so a pop-up that opened by itself gets its entry at the visitor's first touch of it (on an iPhone, Back
before any touch still leaves the page); Chrome on Android closes an untouched one through `CloseWatcher` (not forms.js).
While a payment window is open over the pop-up, Back never closes the pop-up under it: Razorpay handles Back itself, and our
Stripe and PayPal windows close. Code: `apps/web/src/lib/popup-back.ts`, `bkAdd` in `packages/core/src/forms-script.ts`.

**Book a call pop-ups** show one of the account's booking calendars instead of a form (`calendarId`; a pop-up has a
form or a calendar, never both, and the main pop-up keeps its form). In the Pop-ups panel pick it under **Book a call:
a calendar…**; it opens from buttons, wide on computers (large: the calendar's details, month and times side by side;
small or medium: one column), with no heading of its own unless one is set (the calendar shows its name), and **Edit
calendar** opens the calendar in a new tab. Visitors book right in it: on a funnel page the booking goes on to the next
step as in a booking section, and once booked it never opens by itself again on that browser. Its calendar loads with
the page (`loadPageCalendars`, `popupCalendarIds`); the booking widget's chunk only downloads when it opens. Through
MCP: `embed_calendar` with `mode` `popup` or `cta` (the page's free buttons open it), and `calendar_id` in
`set_page_popups`.

**Buy now pop-ups** show a product's order form (its checkout) instead (`productId`; a pop-up shows one form, calendar
or order form, and the main pop-up keeps its form). In the Pop-ups panel pick it under **Buy now: an order form…**
(medium by default; the order form's own card sits on the pop-up), and **Edit products in Payments** opens Payments in
a new tab. A pop-up whose form, calendar or product can't be found, or whose product is archived, never opens on the
live page; the panel says so under its picker (and `list_page_popups` with `opens` false and the `problem`). The buyer fills in their details and pays from it, as in an Order form section: one-time payments go to the
gateway's page, and so do subscriptions, which elsewhere open Razorpay's own window (that window can't be used under
the pop-up). The checkout is rendered by the app on the server with the page (`loadPageCheckouts`, `popupProductIds`),
so a page with one is never a light page ("Speed"). The editor's preview shows it but it can't be filled in. Through
MCP: `embed_order_form` with `mode` `popup` or `cta`, and `product_id` in `set_page_popups`.

### Pop-up numbers

In the editor's **Pop-ups** panel each pop-up shows its **last 30 days on this page**: how many people it opened for,
and for form and calendar pop-ups how many sent the form or booked, with the rate ("Last 30 days: opened for 42 people ·
7 sent the form (17%)"). Order form and message pop-ups only count openings; sales show under Payments. The published
page's tracker sends them (`asrTracking.popup(id, 'open' | 'convert')`, called by `PopupProvider` when a pop-up opens
and when its form is sent or a call is booked in it) to `/api/track/popup` with the page's signed token and the visitor
id. The server drops a forged token, robots, bad ids and floods, and `app.record_popup_event` (withService) counts only
pop-ups the live page has, one row per page, pop-up, person and day in the account's time zone (`page_popup_visits`;
read by the account's Funnels users, RLS). Rows older than 100 days are removed by the jobs tick
(`app.page_popup_visits_prune`). Until a pop-up has opened on the live page, a form pop-up shows its form's numbers
instead (people who saw the form and submissions, wherever it shows; `popupFormNumbers` in `page-embeds.ts`, from form
analytics in docs/FORMS.md). Form pop-ups link to **Edit form** and **Form analytics** (both open in a new tab).
Through MCP: `list_page_popups` with `with_numbers` gives each pop-up's `page_numbers` (`opens`, `visitors`,
`conversions`) and each form pop-up's form `numbers`.

**Preview**
shows a pop-up over the page in the editor as it stands, unsaved changes included, with sending off (the form doesn't
submit and its links don't leave the editor; `previewPagePopup` in `components/page/page-popups.tsx`). A form chosen
since the last save loads once the page is saved.

## Create in place

Forms, calendars and order forms can be made from the page builder without leaving it (the drawers in
`apps/web/src/components/page-embeds/`), from "Build with AI" and from the MCP tools (docs/MCP-TOOLS.md "Forms,
pop-ups, calendars and order forms on pages"). They're the normal records: a form shows up under Forms, a calendar
under Calendars, a product under Payments.

- **After a form is sent** people go to the funnel's **next step** by default (on a page that is a funnel step): the
  form is added to the funnel (`assets.forms`, listed with its forms) so it keeps following the steps when they're
  reordered, like the template's forms. It can show a message or go to a link instead. On a page outside a funnel it
  shows its message.
- **Calendars** made here get the usual Monday to Friday hours in the account's time zone, slots as long as the call,
  and on a funnel page a booking goes on to the next step (docs/CALENDARS.md "Booking calendar in a funnel").
- **Order forms** use an existing product or create a one-time product with its price; the order bump and upsell are
  other products of the account.
- `embedForm` puts a form on a page **inline** (a form section), as a **pop-up**, or as a pop-up the page's buttons
  open (**cta**); doing it again updates what's there instead of adding a second one. For **cta** with all buttons,
  only free buttons are taken over: ones with no link yet, already opening this pop-up, or opening a pop-up the page
  doesn't have (`freeButton`). Buttons that already go to a page, a section, a checkout or another pop-up keep their
  link unless they're named.

In the editor:

- **⋯ → Pop-ups** lists the page's pop-ups (form, calendar, order form or message, header, offer, when it opens by
  itself, how often, size, position and the link that opens it) and adds new ones: a new form, a form the account has,
  a message, a "Book a call" calendar or a "Buy now" order form.
- A button's link (in a section's settings) is a **When clicked** choice: go to a link, open a pop-up (one of the
  page's, a form the account has, or **Create new form**; or a "Book a call" pop-up with **Book a call: new calendar**
  or a calendar the account has; or a "Buy now" pop-up with **Buy now: order form**, for a new product or one the
  account has), scroll to a section, or go to another funnel step. A pop-up
  made from a button is wired to that button on the server (call to action, hero and pricing buttons, and on a page
  tree its button elements; other links choose one of the page's pop-ups). "Scroll to" links are `#form`, `#booking`,
  `#checkout`, `#pricing`…: the first section of that type at the page's top level carries the anchor. On a builder page
  a form, booking calendar or order form placed inside a section has none, so the page's script finds the first one
  shown (never one in a pop-up) and scrolls to it, on click and on arriving with that `#…` (`scrollFallbackTarget` in
  `components/page/page-popups.tsx`). Through MCP, `list_page_buttons` shows each button's "When clicked" and
  `set_button_action` sets it (core `listPageButtons`, `setButtonAction` in `page-embeds.ts`).
- Form, booking calendar and order form sections have **Create new form / calendar / product** under their picker.
  Once one is chosen, a link next to it opens it in a new tab: **Edit form**, **Edit calendar**, or **See checkout**
  (the product's checkout page).

Each drawer first saves the editor's changes, then the server creates the record, puts it in the page's draft and
the editor reloads with it (`apps/web/src/components/page-embeds/actions.ts`, as the signed-in person: RLS applies).

## Page fonts

Section pages use the **Modern** (sans) or **Classic** (serif) font by default. **Google fonts** in the page editor's
toolbar sets any Google font for **headings** (h1 to h4) and for **text** (everything else: paragraphs, buttons, and
forms with "Match page" on), as GHL's typography settings do. The boxes suggest 20 popular fonts; any family on
fonts.google.com works, and a system font such as Georgia is used without loading anything. Leave a box empty to go
back to Modern / Classic.

Stored on the page's `theme` as `headingFont` and `bodyFont` (letters, digits and spaces, 40 characters at most; checked
by `storedThemeSchema` in `packages/core/src/page-schema.ts`), live when the page is published. The renderer
(`pageFonts`) adds one Google Fonts stylesheet per family (weights 400 to 700, `display=swap`, so text shows at once in
the fallback font) and sets the CSS from the checked names only. Website (HTML) pages set fonts in their own HTML.
The AI connector uses `set_page_fonts` (`heading_font`, `body_font`; null clears one); `get_page` shows them and
`update_page` keeps them unless its theme sets them.

## Funnel look

A funnel's **Settings** tab (admins) has a **Funnel look** card: brand colour, Light / Dark, Modern / Classic and the
Google fonts for headings and text. **Apply to all pages** sets them on every section page of the funnel at once, as
GHL's funnel-wide settings do, so the opt-in, sales, checkout and thank-you pages match. It changes the drafts;
**Publish funnel** makes them live. Website (HTML) pages keep their own look, and the card says how many there are.
Nothing is stored on the funnel: each page keeps its own `theme`, and a page can still be changed on its own later.
A font box left empty goes back to Modern / Classic. The form starts from the first section page's look.

Code: `setFunnelLook` / `getFunnelLook` in `packages/core/src/funnel-look.ts` (runs as the person, so RLS applies; a
page shared by two steps is changed once). The AI connector uses `set_funnel_look` (`primary_color`, `style`, `font`,
`heading_font`, `body_font`; omitted fields are kept, null or "" clears a font; with no fields it only reads the look).

**Matching from the start.** A new funnel's pages start in the account's brand: the brand kit's main colour (else the
agency's) and its font, light (`brandPageTheme` in `packages/core/src/brand-kit.ts`, used by
`instantiateFunnelTemplate`). A step added later (`addFunnelStep`, blank or starter layout) starts in the funnel's own
look: its first section page's colour, style, fonts and theme tokens, else the brand. The template forms use Match page
and the booking calendar reads the page, so a funnel built in the app or by the AI connector (`create_funnel_from_template`,
`create_paid_vsl_funnel`, `add_funnel_step`) matches from the opt-in and its pop-up to the booking step and the thank-you
page without a separate `set_funnel_look`. That is still the way to change the whole funnel at once (e.g. to match the
client's own landing page).

### Funnel theme (tokens)

To make the whole funnel match a design, such as the client's own HTML landing page, the look also takes **theme
tokens** (`content.theme.tokens` on each section page; `PageTokens` in `packages/core/src/page-tokens.ts`):
`background`, `surface` (cards, the booking box, the pop-up box), `text`, `heading`, `muted`, `border` (#rrggbb),
`accent2` (buttons become a gradient from the brand colour to it), `buttonText`, `radius` (cards and boxes, 0–40 px)
and `buttonRadius` (buttons and inputs, 0–40 px; 40 is a pill). Only #rrggbb colours and whole numbers are stored
(`pageTokensSchema`), so nothing else can reach the CSS.

- **Pages:** the renderer sets CSS variables on the page root only when tokens exist (`pageTokenVars`: `--page-bg`,
  `--page-text`, `--page-surface`, `--page-heading`, `--page-muted`, `--page-border`, `--btn-bg`, `--btn-text`,
  `--btn-r`, `--card-r`), so pages without tokens look exactly as before. Buttons, cards, the locked VSL player
  (watch page: no seeking, the Book button after the delay and the watch tracking are unchanged), the booking
  calendar (selected day, Confirm, Move, the meeting link) and the thank-you page's booking box read them, each
  with its old look as the fallback.
- **Forms:** `set_funnel_look` also gives the funnel's forms (`assets.forms` and the forms its pages show) the same
  look as their own theme (`formThemeForPage`: light or dark from the surface, the button colour and gradient, the
  surface as the form's background, text, borders, button text, corners from `buttonRadius`, and the fonts),
  with Match page off. `apply_to_forms: false` (`forms: false`) leaves them alone. Form themes take a
  `buttonGradient` and `headingFont` for this (docs/FORMS.md).
- **Pop-ups:** the pop-up box (forms.js on HTML pages, and the section-page pop-up) takes the form's background,
  text, font, heading font and corners, so a pop-up opened from an HTML landing page looks native to it.
- **Changing them:** a token set to null is cleared and the others kept; `tokens: null` (`clear_tokens`) removes them
  all. Like the rest of the look it changes drafts and runs as the person (RLS: whoever can edit the pages).
- **MCP:** `set_funnel_look` takes `background`, `surface`, `text_color`, `heading_color`, `muted_color`,
  `border_color`, `accent_2`, `button_text`, `radius`, `button_radius`, `clear_tokens` and `apply_to_forms`, and
  replies with `updatedPages`, `skippedHtmlPages`, `updatedForms` and the look; `get_funnel_look` reads it.

### Use your own page for a step

A page step can show another page of the account instead of the one the template made, for example a website
(HTML) page with the client's own design as the landing page (`replaceFunnelStepPage` in `funnel-steps.ts`, admins;
MCP `update_funnel_step` with `page_id`). The step keeps its role (key, position, stats), so a Paid VSL funnel's
registration form still sends people to the checkout, then the watch page.

- Any domain whose home page was the old page opens the new one.
- With `keep_address` (default) the new page takes over the step's web address; the old page moves to `<address>-old` (made unique) and stays under Pages. With `keep_address:
  false` the new page keeps its own address.
- It refuses link and checkout steps, the step's own page and a page that is already another funnel's step.
- The funnel's form redirects are re-pointed (`syncFunnelFormRedirects`). On an HTML page, buttons with
  `data-asr-popup="<form id>"` (plus the `data-asr-popup-title`, `-price`… header attributes, docs/CUSTOM-PAGES.md)
  open the funnel's form as a pop-up in the funnel's look; the form is then counted as shown on that step, so it
  sends people to the next step. The reply lists the forms the old page showed, with a hint for any the new page
  doesn't show yet.
- The Paid VSL overview (`get_paid_vsl_funnel`) reports such a landing page as `kind: "html"` with its pop-up form
  and whether a button opens it; its hero and pop-up headings are then edited in the HTML (`update_website_page`),
  not with `update_paid_vsl_funnel`.

## Undo and redo, phone preview

The page editor's toolbar has **Undo** and **Redo** next to the save badge; Ctrl+Z (Cmd+Z on a Mac) undoes and
Ctrl+Shift+Z or Ctrl+Y redoes while the focus isn't in a text box (text boxes keep their own undo). Every edit in this
visit counts: text, section settings, adding, moving, duplicating and deleting sections, colour, font and style, SEO and
the pop-up. Changes to the same field within a second (dragging the colour picker, typing in one settings box) are one
step. An undo is saved like any other edit, so it reaches the live page when you publish. Up to 100 steps; the history
starts fresh when the editor is opened again. The MCP has no undo: `get_page` / `update_page` read and set the content
directly.

**Phone preview** (next to Preview) saves any pending edits and shows the draft in a 390 px wide frame inside the
editor, the layout phones get; **Reload** after more edits. Preview still opens the full-width draft in a new tab.

## Pages that can't be read

A page's stored content can stop matching the page format: a page seeded straight into the database (for example as
`{}`), or a section saved before its shape changed. Such a page still opens. `readPageContent` (`@asr/core`
page-schema) keeps every part that is valid: an unreadable colour / font falls back to the defaults, unreadable search
settings are cleared, and sections (or the pop-up, HTML, head / body code) that don't parse are left out. The editor
shows a notice listing what was left out; the next change saves the page without those parts. MCP `get_page` returns
the same list as `contentIssues`. A live page with a broken section shows visitors the rest instead of an error.

## Global sections

A section used on several pages, such as the header menu, the footer or a testimonials block, can be a **global
section** (GHL's global sections): set it up once, change it in one place.

- **Make global** (the layers button on a section in the page editor) saves it under a name. The page's section is
  now linked to it (a "Global: <name>" badge).
- **Add section** lists the account's global sections above the blank ones; adding one puts a linked copy on the page.
- **Changing it on any page** changes it everywhere: saving the page updates the global section and the drafts of
  every page using it. Live pages change when they're published, as with any edit; publishing a page also puts its
  global sections on the live version of every other published page that uses them.
- **Detach** (the unlink button) makes that page's copy its own again; later changes to the global section don't
  reach it.
- **More → Global sections** lists them with how many pages use each, to rename or delete one. Deleting keeps every
  page's copy (draft and live) as its own.

Each page keeps a full copy of the section, so published pages, previews, A/B tests and duplicates work as before.
An editor left open while someone changed the global section on another page doesn't undo that change: only the
global sections changed in that editor are saved from it, and the others come back up to date. Everyone with the
Funnels module can use them (like pages). Stored in `global_sections` (`section` is the section without its per-page
`id`); pages hold it with `globalId`. Code: `packages/core/src/global-sections.ts` (`syncGlobalSections` runs from
`savePageContent` and `publishPage`).

The AI connector: `list_global_sections`, `make_section_global` (a page's saved section, under a name),
`rename_global_section`, `delete_global_section` (pages keep their copies), and `update_section` with
`global_section_id` inserts one; replacing a
section with a `globalId` changes it on every page (as in the editor). `update_page` replaces the whole draft with the
page's own sections, so links to global sections are dropped there. Pages copied from a template keep a link only if
the global section is in the same account.

## Website (HTML) pages

Besides pages built from sections, a page can be a whole HTML document: a custom website page written
by an AI app (through MCP) or pasted in. They live under Pages with an "HTML" label.

- **Build:** MCP tools `create_website_page` (title, optional web address, HTML), `update_website_page`,
  `get_page` (returns the HTML), `publish_page`, `unpublish_page`, and `add_funnel_step` to put the
  page in a funnel (docs/CUSTOM-PAGES.md "Building it through MCP"). One page per web address (home,
  about, contact…); pages link to each other by web address alone (`href="about"`), which works on the
  app's links and on the client's own domain. In the app: **New HTML page** (paste HTML), and an editor
  with the code, a live preview, Save draft, Publish / Update live page, Unpublish, details and delete.
- **Serving:** published HTML pages are served exactly as written (no merge fields except
  `{{form_action}}`) from `/site/<sub-account>/<slug>`; the proxy sends `/p/<sub-account>/<slug>` and
  the client's domain there (`app.published_page_kind`, cached 30 s). The response carries a
  `Content-Security-Policy: sandbox …` header: the page runs as an opaque origin, so its scripts can't
  read the app's cookies or call the app as the signed-in person, while links, forms, popups and
  scripts still work. The app's own previews use the same sandbox in an iframe. With the pages host set up, pages at the
  app's addresses get a real origin there instead (next section).
- **Forms:** `<form method="post" action="{{form_action}}">` (it becomes `/api/forms/site/<page>`).
  Fields named `name` (or `first_name` / `last_name`), `email` and `phone` (also `mobile`,
  `whatsapp`…) fill the contact; any other fields are saved as a note. Email or phone is required.
  Optional hidden fields: `_redirect` (a path like `/thank-you` or an https link to go to after
  sending) and `_hp` (a honeypot left empty). Without `_redirect` people see a short thank-you page.
  Script-sent forms (JSON, or `Accept: application/json`) get JSON back (CORS open, since the page is an
  opaque origin). Rate limit: 10 per page per IP in 10 minutes. Files are never accepted.
- **Leads:** `app.submit_site_form` creates or updates the contact (matched by email, then phone
  digits; tag `website-lead`, source "Website: <page>"), adds the note, and gives them a deal at
  **New Lead** in the sub-account's **Website Leads** pipeline (New Lead, Contacted, Qualified, Won,
  Lost), made on the first lead. Someone with an open deal there isn't given a second one. It then
  starts automations with the trigger **Website form submitted**.
- **Using one of the account's forms instead:** `<form data-asr-form="<form id>">` (your own design, inputs by
  name), pop-up buttons (`data-asr-popup="<form id>"`) and embeds (`data-asr-embed`) go through the form itself:
  its fields, validation, tags, "Form submitted" automations and Meta event. The forms script is added to the
  page automatically when it uses them. See docs/CUSTOM-PAGES.md.

Section pages can hold your own HTML too: the **Custom code** section (sandboxed frame, as tall as its content;
custom forms and pop-up buttons work inside it). Buttons on section pages linking to `#popup:<form id>` open that
form in a pop-up (plain `#popup` still opens the page's own popup form). See docs/CUSTOM-PAGES.md.

## The pages host

A sandbox reaches every frame inside the page, so in the opaque sandbox the Vimeo and YouTube players have no origin
either and stay blank. `allow-same-origin` on the app's own address would fix that and hand the page's scripts the app's
sign-in. So custom HTML at the app's addresses runs on a host of its own, on a **separate registrable domain** without any
cookie of the app: `PUBLIC_PAGES_ORIGIN`, e.g. `https://pages.asrcdn.com`. Clients' own domains don't need it.

**Setting it up** (in this order; until the last step nothing changes):
1. Add `pages.asrcdn.com` to the app's Vercel project (Domains) and the DNS record Vercel asks for in Cloudflare
   (DNS only, or proxied with the Host header left as it is). No redirect to or from another domain.
2. Check that `https://pages.asrcdn.com/` answers with a valid certificate.
3. Set `PUBLIC_PAGES_ORIGIN=https://pages.asrcdn.com` in Vercel's settings and **redeploy**: the browser's half and the
   host's rewrites are written in at build time. `NEXT_PUBLIC_PAGES_ORIGIN` works as another name for it.
   `https://pages.asrcdn.com/login` must answer 404.

To turn it off, unset it (or set it to `off`) and redeploy. Never put this host in `APP_URL` or `APP_HOSTNAMES`. The setting is
ignored (`parsePagesOrigin` in `apps/web/src/lib/pages-origin.ts`) when it isn't https, is a host of the app or
`*.vercel.app`, or shares a parent domain with one (`pages.asrmediapro.com` could share cookies with
`crm.asrmediapro.com`): pages then keep the opaque sandbox. Locally: `http://pages.localhost:<port>` with the app on
`http://localhost:<port>`.

**How a visit works.** Addresses stay the same. `/p/<account>/<slug>` on an app host (or an agency's app domain) answers with
a shell (`lib/page-shell.ts`): the page's title, description, link preview and icons written again from their values, and
one full-window frame of `<pages host>/site/<account>/<slug>` with the visitor's query string. Nothing else of the page
reaches the app's address; the shell's CSP allows only its own script. The frame's address also carries `asr_fr`
(`lib/pages-frame.ts`): the page's own address, the referrer and the visit's tracking, since the app's cookies don't
exist there; that's what keeps split tests, UTMs and `fbc` / `fbp` right. A script at the top of the page takes the parameter out
of the address again and offers `window.asrFrame` (`url`, `out(href)`, `go(href)`), which the tracker, forms.js and
booking.js use. Links and plain forms open in the whole window at the app's address; `#anchors` stay; a plain form's
redirect and a script's `location.href = …` ask the shell to go there (`asr:navigate`). When another website frames
`/p/…`, the page is served in the opaque sandbox as before, because the pages host may only be framed by the app.

**What the host answers** (`lib/pages-host.ts`, `pagesHostRewrites` in `next.config.ts`): an allowlist. `/site/…`,
`/preview/…/html` with a signed link, `/f`, `/book`, `/pay`, `/chat`, `/api/forms`, `/api/book`, `/api/pay`, `/api/track`,
`/api/chat`, `/api/geo`, the image and font helpers, `/api/page-frame`, `forms.js`, `booking.js`, `chat.js` and static
files. Everything else is a 404 (the app, sign-in, portals, invoices, every other API), decided before any session is
looked at. `/p/…` there goes back to the app. Responses carry `SITE_SANDBOX_CLIENT_DOMAIN`, `frame-ancestors` (the app and
agencies' app domains) and `X-Robots-Tag: noindex, indexifembedded`. **Never add an address that knows who's signed in,
and never keep anything private there**: all accounts' pages share this one origin. So `localStorage` / `sessionStorage` are
in memory in custom pages there (`PRIVATE_STORAGE`), and forms, bookings and chats embedded in them (`/f`, `/book`, `/chat`)
keep the opaque sandbox and get no cookies (`pagesHostEmbed`); checkouts keep a real origin, which payment windows need.

**Custom code sections and the editors' previews** (`EmbedFrame`, `lib/isolated-frame.ts`): their HTML stays in `srcdoc` with an
opaque origin, unless it has a frame or a Vimeo, YouTube or Wistia player. Then it runs in `<pages host>/api/page-frame`, an empty
page that takes the HTML from the page around it (the app, agencies' app domains and clients' verified domains only). If the
host doesn't answer in 6 seconds it falls back to `srcdoc`. `allow-same-origin` must never be given to a `srcdoc` frame or
one on the app's address: it would be the app's own origin.

**Limits.** The Meta Pixel in a page at an app address reports the pages host as its page (our Conversions API copy has the
real address): a client with a domain allow list in Events Manager adds the pages host there. Browsers without
the Navigation API open a script's own `location.href = …` inside the frame. Ads should point at the client's domain.

## Version history

Every page (built from sections or HTML) keeps its earlier versions in `page_versions` (migrations 0445/0446). The
`app.page_version` trigger on `pages` writes them, so every way of changing a page is covered (the editor's autosave,
the HTML editor, AI rewrites, the MCP connector):

- **Draft**: the draft as it was before an edit, at most one every 10 minutes (so autosave doesn't fill the list), with
  the time it was last saved.
- **Published**: each new published copy (publishing the same copy again adds nothing).
- **Before a restore**: the draft that a restore replaced, always, so a restore can be undone.

The newest 50 per page are kept (older ones are pruned by the trigger, unaudited; people can't insert, change or remove
versions, and deleting the page removes them, audited). Anyone who can open the account's pages can read them (RLS on
the `funnels` module).

In the editor: **More → Version history** lists them newest first (when, kind, a short summary of the sections, who).
**Restore** (`restorePageVersion`, page-versions.ts) copies a version into the draft; the live page changes only when
it's published. The page's own tracking code is left as it is (it's edited separately and needs the custom code
permission). MCP: `list_page_versions`, `get_page_version` (with the content) and `restore_page_version`.

**What changed** compares two versions (`comparePageVersions` in page-versions.ts, `diffPages` in
`page-tree/diff.ts`). Each version has **What changed** (from the version before it to it) and **Compare with the draft**,
and a From / To picker above the list compares any two, the live page or the current draft too (the history's address
takes `?from=&to=`: version ids, `draft` or `live`). It lists:

- **Page**: the page's own settings that changed: title, look (each theme setting), SEO, custom CSS, pop-ups, tracking code.
- **Added** and **Removed**: parts, with their words (only the outermost: a section added with everything in it is one line).
- **Moved**: to another section, row or column, or to another place among the same neighbours (only the parts that
  actually moved, not the ones that shifted along).
- **Changed**: which settings (`style.color`, `mobile: style.fontSize`, `hidden on tablet`, `name`, a block's `heading`…)
  and its words before and after.

Parts are matched by id, which every version of a page keeps; older section pages are read as a tree first, as the builder
opens them. Website (HTML) pages are compared as a whole (whether the HTML changed, and its size). MCP:
`compare_page_versions`.

## A/B tests

Any published page (built from sections, or HTML) can split its visitors between itself (A) and another
page of the same kind (B), at A's own web address. Page editor → **More → A/B test**
(`apps/web/src/app/s/[subAccountId]/pages/[pageId]/split-test`, `packages/core/src/ab-tests.ts`).

- **Start:** B is a new draft copy of the page ("<title> (B)", address `<slug>-b`, without the page's own
  tracking code) or another page of the same kind. Pick the share of new visitors who see B (1-99%,
  default 50) and the goal: opt-ins (form submissions, webinar registrations and new contacts from
  website forms), bookings or sales. Starting, changing and ending tests needs `funnels.publish`. One
  running test per page; a page is in at most one running test (as A or B). Until B is published
  everyone sees A.
- **Splitting:** the proxy's first-party visitor id (`_asr_vid`, docs/FORMS.md "Tracking") decides.
  `app.page_ab_variant` (granted to visitors) picks a version for a new visitor at the test's split and
  records it in `page_ab_visits`; after that they always get the same one. Robots, link previews and
  prefetches have no visitor id: they see A and aren't counted. B is served at A's address with A's id,
  so its forms, website-form address, Meta dataset, Pixel and automatic events, funnel merge fields and
  page tracking code are page A's; its sections or HTML and SEO are B's. B's own address still shows B.
- **Results:** per version, visitors and how many of them opted in, booked or bought (each visitor once
  per kind) between their first view and the end of the test, matched by the visitor id those records
  carry; sales are paid orders net of refunds. Read as the signed-in person, so payments they can't open
  aren't counted. A winner is called when each version has at least 100 visitors and a two-proportion
  z-test gives 95% confidence or more.
- **End:** pick a winner (or none). With B as the winner, "copy B's design into this page" copies B's
  draft and live content into page A, which keeps its address, funnel step and tracking code. Ended
  tests and their results stay listed.
- **Not counted:** a website-form lead who was already a contact and submits from a new browser (website
  forms keep the visitor id only on new contacts); headless forms (ROADMAP 8b) will count like built-in forms.


## Connecting a domain

The Home page and 404 page dropdowns (`listDomainPageChoices`) show each page's address and mark pages that are not published
or unused (in no funnel and no published website); published pages come first, live funnels' steps at the top. A domain whose
home page isn't published shows a warning: its root is Not Found until the page is published or another one is picked.

`packages/core/src/vercel-domains.ts`, for site, funnel and portal domains alike (`connectClientDomain`,
`checkClientDomain`, `disconnectClientDomain`; agencies' app domains use the plain Vercel steps):

- **Status** (`domains.status`): `pending` (Waiting for DNS) → `issuing_ssl` (Issuing SSL certificate: Vercel has verified the
  DNS, but `https://<domain>/` doesn't answer with a valid certificate yet) → `active` (Connected), or `error` (Problem). The
  jobs tick (`app.custom_domains_to_check`) checks the first every 5 minutes for a week, then every 6 hours for 90 days, the
  second when its next certificate attempt is due, and connected domains daily. Links use a domain only while it's `active`.
- **Connected means seen working:** Vercel must say the DNS is right, and `https://<domain>/` must answer with a valid
  certificate and Vercel's own headers, so an old host that still answers while a DNS change spreads doesn't count. A timeout
  or a missing header doesn't take a connected domain back to `issuing_ssl`; a wrong certificate does.
- **SSL certificates** (`packages/core/src/domain-ssl.ts`): Vercel asks for one itself when a domain is added, but gives up when
  DNS is only pointed days later. So once DNS is right and HTTPS isn't ready, `issueCertOnVercel` asks for it
  (`POST /v8/certs`) and the domain is looked at again. Attempts: at once, then after 2, 5, 15, 30 and 60 minutes, or later when
  Vercel says so (`retry-after`). After the sixth, or at once for a CAA record that blocks Let's Encrypt, the domain turns
  `error` with what to do in plain words (`status_detail`; the raw error is in `ssl_last_error`) and is still tried daily.
  A certificate that was issued isn't asked for again while only the address still has to change over (Let's Encrypt allows
  5 identical ones a week). `domains.ssl_*` keep the count; it starts again once the domain is connected or waits for DNS.
- **Agency alert:** a domain that turns `error` over its certificate is emailed once (`ssl_alerted_at`) to the agency's own
  address and its alert emails (`runDomainSslAlerts`, `app.domain_ssl_alerts_claim`), with a link to its page.
- **Try again now** (Domains, Courses & Community → Domain, a website's Domain tab; `verify_domain` with `force_cert_issue`)
  asks for the certificate at once, at most every 45 seconds. It doesn't use up the automatic attempts, and on a domain with
  a problem it starts them again.
- **Before DNS is switched:** Vercel can make a certificate early from a `_acme-challenge` TXT record, but only through its
  dashboard and CLI (its REST API documents no way to get the record), so the page shows a tip instead: lower the TTL first.
- **www.:** a root domain (`isApexDomain`: example.com, example.co.in) also gets `www.<domain>` on the Vercel project as a 308
  redirect to it, when it's added and again at any later check that finds it missing. It's left alone if it's already on the
  project, is a domain here itself (`app.hostname_in_use`), or the root domain redirects; if another Vercel project owns it,
  that's logged. When its DNS points here its certificate is asked for along with the root domain's; one that isn't ready never
  holds the root domain back: it's said in `status_detail` and tried hourly. It's removed with the root domain. Adding `www.<domain>` as a domain of its own turns the redirect off; only
  the account with the root domain (or its agency, as its app domain) can.

## Sitemap, robots.txt and redirects

Each connected domain (Pages & websites → Domains → **Redirects & SEO**; **Redirects** on a community's domain,
`apps/web/src/app/s/[subAccountId]/pages/domains/[domainId]`, `packages/core/src/site-redirects.ts`) has:

- **Redirects:** an old address on the domain (e.g. `/old-offer`) sends visitors to a path on the same domain
  or any http(s) link, permanent (301, the default) or temporary (302). Addresses are stored lower case,
  without the query, hash or trailing slash (a pasted full link is cut to its address); the domain's root
  can't be redirected (choose its home page instead), and a redirect can't point to itself. Up to 1,000 per
  domain; saving the same address again changes its target. A published page at the same address always
  wins (the table marks those), and so do a page's old addresses (`page_slug_redirect`, 308). The proxy asks
  `app.domain_redirect(host, path)` (granted to visitors) only when nothing is live at the address and caches
  the answer for 30 seconds per instance. The visitor's query string (UTMs, fbclid) is kept when the target
  has none. **Community (member portal) domains** redirect the same way: there the portal's own pages win
  (`isPortalPath`, `packages/core/src/portal-paths.ts`; a new portal route must be added, checked by
  `apps/web/test/portal-paths.test.ts`) and are never looked up; any other address, such as an old community's
  `/communities/groups/<name>/home`, follows its saved redirect before the portal's "not found" (`portalAnswer` in the
  proxy; `/cdn/site` for signed-out visits to one-part addresses). Only admins add or remove redirects (`site_redirects`, like `domains`); everyone with Pages &
  websites can see them.
- **robots.txt:** `https://<domain>/robots.txt` shows the domain's own text (`domains.robots_txt`, up to 10,000
  characters; empty means "allow everything"). A `Sitemap:` line pointing at the domain's sitemap is added when
  the text has none, and `Disallow: /files/` to every group of it: Library files' public links are never for search
  engines (docs/ONBOARDING-REVAMP.md §4 "Public links").
- **sitemap.xml:** `https://<domain>/sitemap.xml` lists the account's published pages (up to 5,000): the home
  page at the root and the others at `/<slug>`, each with when it was last published. Drafts and pages hidden
  from search engines (below) are left out; it updates by itself.

Both files are served by `app/site-files/[file]/route.ts` (the proxy rewrites them on client domains) from
`app.domain_site_files(host)` (granted to visitors), cached for 5 minutes. The app's own addresses and portal domains have
no sitemap, and a robots.txt that only disallows `/files/`.

MCP: `list_redirects`, `add_redirect`, `remove_redirect`, `set_robots_txt` (docs/MCP-TOOLS.md "Domains").

## Site settings

**Per page** (page editor → More → **Page details & SEO**; MCP `set_page_seo`), stored in the page's `seo` and live
once the page is published:

- **Share image:** an https image (pick one from the media library) used as `og:image` and a large Twitter / X card
  when the link is shared on WhatsApp, Facebook or LinkedIn.
- **Hide from search engines:** `<meta name="robots" content="noindex, follow">`, and the page is left out of the
  domain's sitemap (`app.domain_site_files` skips `seo.noindex`). Website (HTML) pages write their own head; the flag
  (set through MCP) still adds the robots tag and leaves them out of the sitemap.

`update_page` (MCP) keeps the share image and the flag when it changes the title and description.

**Per domain** (Domains → **Redirects & SEO** → Site settings; MCP `set_site_settings`), admins only:

- **404 page:** one of the account's pages (`domains.not_found_page_id`; the `domains_write` policy checks it's the
  same account's). At an address with nothing on it (no page, old address or redirect) the proxy asks
  `app.domain_settings(host)` (granted to visitors; only a published page counts) and names the page in the
  `x-asr-not-found-page` request header, which it drops from incoming requests. Pages built from sections show
  through `app/p/[subAccountId]/[slug]/not-found.tsx`, website pages through `/site/…`. Either way the answer is
  still a 404 with `noindex`, so search engines don't list it. Without one, the standard "Page not found".
  Addresses of files a page domain never has (`/.env`, `/wp-login.php`, `/assets/js/app.js`: `NOT_A_PAGE` in
  `proxy.ts`), which only scanners ask for, get a plain 404 from the proxy without starting the page function;
  `robots.txt`, `sitemap.xml` and page-like addresses (`/about.html` too) are not affected.
- **Favicon:** an https image (`domains.favicon_url`). Pages on the domain link `/site-icon`, which the proxy sends to
  `app/site-files/[file]/route.ts` and which redirects to the image (cached for an hour); website pages get the
  link added unless their HTML names an icon. The app's own addresses show no client icon.

## Page builder

The drag-and-drop page builder (GHL / Elementor style; W1 of the builder overhaul) works on **content v2**, a tree of
nodes, while every v1 page keeps working. Files: `packages/core/src/page-tree/` (`types.ts`, `native.ts` props,
`walk.ts`, `ops.ts`, `catalog.ts`, `style.ts`, `rich-text.ts`, `server.ts`), `page-schema.ts` (`parseTreeContent`),
`apps/web/src/components/page/tree-nodes.tsx` with `tree-context.ts`, and `page-renderer.tsx`.

- **Content v2** = `{ version: 2, theme, seo, root: Node[], popup?, popups?, headCode?, bodyCode?, sections }`.
  `Node = { id, type, props, children?, responsive?: { tablet?, mobile? }, hidden?: { desktop?, tablet?, mobile? }, globalId?, name? }`.
  Hierarchy: the root holds sections and blocks; a section holds rows, tab groups, elements and blocks; a row holds
  columns; a column holds elements, blocks, tab groups, accordions and rows (one level of inner rows); a tab group holds
  tabs and an accordion its items; a tab or item holds rows, elements and blocks (no tab group or accordion straight inside
  one). At most 1,500 nodes, 8 deep, 200 blocks, 8 tabs a group, 20 items an accordion.
- **Node types:** layout `section` (boxed or full width, content width, background preset `tone`, sticky), `row`
  (columns stack on phones by default, or on tablets too, or never; reversed when stacked), `column` (`width` in % of
  the row; unset ones share what's left), `tab_group` (the **Tabs** element, library key `tabs`: `variant` `underline` or
  `pills`, `align` of the tab names `left`, `center`, `right` or `stretch`) and `tab` (one panel, named by `label`),
  `accordion` (library key `accordion`: `variant` `boxed` or `lines`, `exclusive` keeps one item open at a time) and
  `accordion_item` (`title`, `open` when the page loads); native
  elements `heading` (h1–h6, optional link; plain `text`, or `html` with inline formatting: bold, italic, underline,
  strikethrough, word colours and highlights, line breaks. The Inspector's headline box writes `html` only when there's
  formatting, and `text` always holds the plain words for search, layers and AI; a plain text edit, such as on the
  canvas, drops the formatting; a formatted headline is edited in the Inspector), `paragraph`
  (rich text: an allowlist of tags, cleaned when saved and again when drawn; in the builder bold, italic, underline,
  strikethrough, word colours (`<span style="color:#hex">`), highlights (`<mark style="background-color:#hex">`, the
  brand colours first), links and lists; colours an editor reads back as `rgb()` are kept as hex), `button` (link, `#popup`,
  `#popup:<form id>`, variants, sizes, an icon, a second line, a Meta event on click), `picture`, `video_embed`,
  `list`, `icon`, `spacer`; and **blocks**: every v1 section type (`hero`, `features`, `pricing`, `form`, `booking`,
  `checkout`…) with exactly its v1 props (plus `tone` and `events`).
- **Style and per-device props:** every native node has `style` (colours incl. `"brand"`, background image, gradient
  and overlay, font, size, weight, line height, spacing, alignment, padding and margin `[t, r, b, l]`, border, radius,
  shadow, width, max width, min height, gap, opacity), the Advanced props `anchor`, `className` and `attrs` (data-*
  and aria-* only), and `animation` (below). `responsive.tablet` / `responsive.mobile` hold only what differs on that device (tablet applies to
  phones too); objects such as `style` merge key by key. Breakpoints: tablet ≤ 1023 px, phone ≤ 767 px.
- **Upgrade:** a v1 page opens as a tree of its sections, one block each (`readContentV2`), and looks exactly as before
  (top-level blocks draw through the same code as v1 sections). It's stored as v2 on its next save from the builder.
- **`sections` stays:** on every save `sections` is derived from the tree (every block, in page order, as a v1
  section), so the database's functions, the page's forms, calendars, checkouts and reviews, A/B tests, the paid VSL
  and global sections all work unchanged. A v1 editor or MCP tool that changes `sections` on a v2 page has its changes
  applied back to the tree (`applySectionsToTree`): changed blocks update, removed ones go, new ones are added at the
  top level after the block before them (on a page of blocks only, the new order is followed too).
- **Ops** (`page-tree/ops.ts`, pure, shared by the editor, the AI builder and MCP): `insertNode` (an element put at the
  top of the page is wrapped in a section, row and column), `updateNodeProps` (per device; `null` removes a key),
  `clearNodeOverride`, `moveNode`, `duplicateNode`, `removeNode`, `wrapInSection`, `setNodeHidden`, `renameNode`,
  `createFromCatalog`, `findNode`, `readContentV2`, `withTree`. Server: `getPageTree`, `savePageTree` and
  `changePageTree` (`page-tree/server.ts`) save through `savePageContent`, so versions, global sections and RLS apply.
- **Live pages stay fast:** the tree's look is one small style sheet (`treeCss`): nodes are addressed by an `n-<id>`
  class, per-device changes and hiding are media queries, and the base layout rules sit in their own cascade layer
  (`asr-tree`, after Tailwind's). It's made on the server (light pages put it in `<head>`), so the visitor's script
  doesn't carry the code that writes it, and the native elements' part (`tree-nodes.tsx`) is a separate chunk that only
  pages with native elements download. Published HTML has no editor attributes (`data-node-id` only in the editor).
- **Tabs need no script:** a tab group draws one hidden radio button per tab, then the bar of tab names (labels for the
  radios), then the panels; the base rules show the checked radio's panel and mark its name (the first tab when none is
  checked), so tabs switch on light pages and with JavaScript off, and keyboard users move between them with the arrow
  keys. Older pages' ready-made Tabs block (`block:tabs`, text only) is unchanged. In the builder a tab's name is edited
  in place and selects that tab; selecting anything in a panel (on the canvas or in Layers) opens its tab; the Tabs'
  Content tab sets the look and **Add tab**. Dropping an element on the tab bar puts it before or after the Tabs; MCP
  `insert_node` with an element straight into a `tab_group` gives it a new tab.
- **Accordions need no script either:** on live pages each item is a `<details>` with its title as the `<summary>`, so
  the browser opens and closes it (an `exclusive` accordion gives its items one `name`, so opening one closes the
  others). The editor draws them as divs with the title edited in place; selecting an item, or anything in it, opens it.
  The Accordion's Content tab sets the look, "Opening one item closes the others" and **Add item**; an item's sets its
  title and "Open when the page loads". Older pages' FAQ block (text answers) is unchanged.
- **Animations:** every native part (sections, rows and columns too) can have `animation`: an `entrance` (fade in, up,
  down, from the left or right; slide; bounce in, up, down, from the left or right; flip, flip in X or Y; rotate in; zoom
  in, with the size it starts at as `scale`; light speed from the left or right) with `duration` (0.1–3 s, default 0.8),
  `delay` (0–5 s) and `easing`, and a `loop` (pulse, glow, rocking, bounce, float) that starts once the entrance has
  played. They're CSS keyframes in the tree's style sheet (only the ones the page uses). On a page with animations a
  tiny inline script (`ANIMATION_SCRIPT`, before the parts) holds each animated part at its first frame until a little
  of it is on screen, then lets it play once; without script, or for visitors whose device asks for less motion, nothing
  waits (and with reduced motion nothing moves). Parts coming in from the side don't widen the page. In the builder
  they're under Advanced → Animation and play on the canvas. Buttons also have a `hover` effect (`effect`: none (no
  lift), grow, shrink, pulse, float, rotate, skew, wobble, buzz, fade to colour, sweep to the right, sweep down, ring,
  underline, shadow, glow; `duration` 0.1–3 s; `color` for fade, sweeps, ring and glow, default the brand colour),
  under Advanced → Hover. Hover effects apply only on devices that really hover and screens 1024 px and wider, so phones
  never get stuck in one; without one a button lifts a little. See docs/BUILDER-GHL-PARITY.md for what's left to match
  GoHighLevel's builder.
- **Background video:** a section, row or column can have `backgroundVideo`, an https link to an .mp4 or .webm file
  (Style → Background and border, or the Library's videos). It plays muted, looped and inline behind the part's content,
  over its background colour and image (the image shows while the video loads), with the `overlay` colour on top. It's
  plain HTML (`muted` in the markup, so browsers autoplay it), `preload="metadata"`, and hidden for visitors who ask for
  less motion. Keep these files short and small: they play on phones too.
- **Show and hide on click:** a button's `toggle` (`show` and `hide`, lists of part ids, at most 30 each) makes a click
  hide some parts and show others instead of following the button's link, like GoHighLevel's "Hide & Show Elements".
  A part to show starts hidden (Advanced → Show on); its hiding gives way (`:not(.asr-shown)`) once a click shows it,
  and a hidden part gets `asr-hid`. One small delegated script (`TOGGLE_SCRIPT`) is on pages that use it. In the builder:
  the button's Content tab → "Show or hide parts on click…", picking parts by their Layers name or text.
- **Custom CSS:** a page's `customCss` (builder Theme panel → Custom CSS; MCP `set_page_look` `custom_css`), at most
  20,000 characters, drawn in a `<style>` after the page's own styles on the live page, previews and the builder's canvas
  (its own frame), so it wins. A part's own class is `.n-<node id>` (shown under Advanced → CSS classes, which also takes
  classes of your own). It loads nothing and can't leave its `<style>`: no `url()`, `image-set()`, `src()`, `@import`,
  `@font-face`, `<` or backslashes (`page-tree/custom-css.ts`, checked when saved and again when drawn); images go in
  Background image, fonts in the Theme panel. The builder saves it while it can be used, else says why and keeps the
  last CSS that could. Unlike the page's head and body code it needs no verified domain, because it can't run or load
  anything. Not in the classic section editor. It also reaches inside custom code sections: their sandboxed frame gets
  it as `<style data-asr-page-css>` before the section's own code, whose CSS still wins (`codeDocument`). The booking
  calendar, forms and the paid VSL player are drawn in the page itself (no frame, no shadow root), so page and element CSS
  reach them directly.
- **Same as the builder:** the live page (`/p/…`, custom domains, the edge-cached copy) and every preview (signed-in,
  signed preview links, versions, the paid VSL watch preview) draw a section page through the same v2 tree the builder
  shows (`asBuilderContent` in `page-schema.ts`, used by `getPublishedPage`, `previewPage` and the preview routes). A
  page still stored as v1 (sections only, e.g. one set up by `update_section` or `set_page_look` and never saved in the
  builder) is upgraded on the fly exactly as the builder upgrades it, so its blocks get the same `.n-<id>` classes, tree
  styles (`<style data-asr-tree>`), element CSS and custom CSS (`<style data-custom-css>`, after the theme styles) as in
  the editor. Before this, v1 pages left custom CSS out of the live page and previews altogether.
- **Element CSS:** any part (section, row, column, element or block) can have `css` of its own (Advanced → Custom CSS;
  MCP `update_node` `css`; `get_page_tree` returns it). It's drawn after the tree's styles inside the part's own rule,
  `.n-<id>{…}` (native CSS nesting), in the builder, previews and the live page alike: declarations style the part,
  nested rules (`& h2 {…}`, `&:hover {…}`, `& .asr-bk-times::-webkit-scrollbar-thumb {…}`, `@media (max-width: 767px)
  {…}`) style what's inside it. At most 5,000 characters, braces balanced, and the same rules as page custom CSS (it
  loads nothing; `nodeCssProblem` / `safeNodeCss` in `page-tree/custom-css.ts`, checked when saved and again when
  drawn).
- **Booking calendar look:** a booking block's `look` (Style → the calendar's groups in the builder, per device; MCP
  `update_node` `props.look`, schema in `list_element_types` `bookingLook`; `page-tree/booking-look.ts`): accent and
  text, muted and line colours, font, the card (background, border colour and width, radius, padding, shadow), days
  (background, text, radius, the chosen day's background and text), time buttons (background, text, border colour and
  width, radius, hover colours), the time list's height, its scrollbar (width, thumb, thumb on hover, track, radius),
  the steps (number background and text, line, or hidden) and the buttons and inputs. Colours are `#rrggbb`,
  `#rrggbbaa`, `transparent` or `brand`. `treeCss` turns it into CSS variables and rules on `.n-<id>`, so the builder,
  previews and the live page match. The calendar's defaults live in `BOOKING_BASE_CSS` (`@layer asr-bk`: beats Tailwind,
  loses to the look, element CSS and custom CSS): every booking page's time list (and the time zone list) has a thin,
  rounded scrollbar in the calendar's own accent colour on a clear track, in light and dark themes. Chrome and Safari
  draw it with `::-webkit-scrollbar`; Firefox with `scrollbar-width: thin` / `scrollbar-color`, which are set only where
  `::-webkit-scrollbar` isn't supported (Chrome 121+ ignores the webkit rules once those are set). Its parts have stable
  classes for CSS: `.asr-bk`, `.asr-bk-card`, `.asr-bk-head`, `.asr-bk-heading`, `.asr-bk-sub`, `.asr-bk-info`,
  `.asr-bk-steps`, `.asr-bk-step`, `.asr-bk-step-on`, `.asr-bk-step-n`, `.asr-bk-step-line`, `.asr-bk-month`,
  `.asr-bk-day` (`aria-pressed="true"` when chosen), `.asr-bk-times` (the scrolling list), `.asr-bk-slot`,
  `.asr-bk-form`, `.asr-bk-input`, `.asr-bk-btn`, `.asr-bk-done`, `.asr-bk-tz`.
- **What the custom code permission covers:** `funnels.custom_code` ("Custom code on pages (head/body scripts)",
  on by default in every agency and client role since migration 1500; a role or person can have it turned off) is needed only to add or change **head / body code**: the site's, a funnel's and a page's
  tracking code (`headCode` / `bodyCode`; builder ⋯ → Tracking code, the funnel and website Tracking tabs, MCP
  `set_page_code` and `set_tracking`), because that code runs on the client's own domain. The database enforces it
  (`app.guard_custom_code`) and nothing else checks it. **Plain CSS never needs it**, in the builder, on save, through
  MCP, on the live page or in previews: page custom CSS, element CSS and a booking block's look are always allowed,
  with the save checks above (no `url()`, `@import`, `<` and the rest). Custom code sections (sandboxed HTML, no access
  to the page or its cookies) don't need it either. Before the label said "Custom JS/CSS on pages" (renamed in migration
  1428).
- **Text shadow, rotate and slant:** `style.textShadow` (`soft`, `strong`, or `glow` in the brand colour) on text, and
  `style.rotate` (−180 to 180 degrees) and `style.skewX` / `style.skewY` (slant, −45 to 45 degrees) on any part but
  sections and blocks, all per device (Style → Typography, Spacing and size). Rotation uses the CSS `rotate` property, so
  entrance animations, which move with `transform`, keep it. Slant is a transform kept in `--asr-tf`, which every
  animation's keyframes add after their own move (`keepSkew` in `animation.ts`), so a loop never straightens the part;
  animated parts reset it (`.asr-anim{--asr-tf:initial}`) so they don't take a slanted parent's.
- **Video options:** the video element's `autoplay` (always muted, which browsers require), `loop`, `controls`
  (false hides them), `cover` (an https image shown until the visitor clicks play; the player isn't loaded until then,
  so the page opens faster, and the click starts it with sound) and `sticky` (once the visitor has seen it and scrolled
  past, it keeps playing in a corner, 360 px wide at most, with a close button). YouTube, Vimeo, Bunny and Loom take
  them as player address options (`videoPlayerSrc` in `page-tree/video.ts`; a provider ignores what it doesn't
  support, e.g. Bunny's controls), video files as `<video>` attributes (the cover is their poster). Google Drive files
  keep their own player. In the builder: the video's Content tab. A video inside a part with a loop animation or a
  slant can't pin to the corner (the transform holds it in place).
- **Video border and glow:** the video element, the Video section and the Locked video section (`vsl_watch`) take
  `border` (a ring around the player, off by default), `glow` (a soft light around it), `borderColor` (#hex; unset or
  `"brand"` follows the page's brand colour, so it changes with the brand colour) and `borderWidth` (1–12 px, default
  2). Both are drawn with `box-shadow` on the player's own box (`videoFrameShadow` in `page-tree/video.ts`; the
  `.asr-vid-in` rule for the element, a `.asr-vid-frame` wrapper for the sections), so they follow its corner radius,
  take no room and fit every screen size. In the builder: the video's Content tab (element) or the section's settings;
  through MCP: `update_node` / `update_section` with the same fields.
- **Icons:** the icon element, bullet list markers and buttons' icons choose from about 230 icons (Lucide, ISC licence;
  `page-tree/icon-set.ts`), searchable by name in the builder's icon picker. The first 16 (`ICONS`, also used by the
  ready-made sections) stay components; the rest are drawn as CSS masks (`icon-mask.ts`): an empty `<svg class="asr-svg
  asr-i-<name>">` filled with the text colour through the icon's shape, whose mask `treeCss` writes for the icons the
  page uses, on the server for live pages. So a page carries only its own icons and the visitor's script none.
- **Fixed (parallax) background and image size:** with a background image, Style → Background and border also has
  "Image size" (`style.backgroundSize`: fill, show all, actual size), "Image position" (`style.backgroundPosition`) and
  "Fixed while scrolling (parallax)" (`style.backgroundFixed`): the image stays still while the content scrolls over it.
  Touch screens scroll it normally (`background-attachment:var(--asr-bga,fixed)`, and `--asr-bga:scroll` under
  `@media (hover:none)`), because iPhones draw fixed backgrounds hugely zoomed.
- **Click to enlarge:** an image's `zoom` (Content tab → "Click to enlarge (full screen)") opens it full screen over a
  dark backdrop on the live page; a click, the × or Escape closes it, and focus goes back to the image. An image with a
  link follows the link instead. The full-size original loads only on click. In a portal on `<body>`, so it stays full
  screen inside a rotated, slanted or animated part.

### The builder (editor)

`apps/web/src/app/s/[subAccountId]/pages/[pageId]/builder/`. It is the page editor; the classic section editor is still
there (More → Classic editor, or `?builder=classic`), and links back. `PAGE_BUILDER` set to `off` gives everyone the
classic editor, or to client account ids (comma-separated) gives only those the builder; `?builder=new` opens the
builder for one visit either way (the e2e run sets `off`, so the older specs keep the classic editor). A page is saved as content v2 on its first change in the builder.

- **Top bar:** the breadcrumb and page switcher, which start where the page lives (`pagePlace`): Funnels › the funnel ›
  its step, switching between the funnel's steps in order; Websites › the site › the page, switching between the site's
  pages; Pages / the page otherwise (back goes to the funnel, the website or Pages). Desktop / Tablet / Mobile (the canvas is that wide, so the page's own
  breakpoints apply), zoom (Fit, 50–125 %), Undo / Redo, "Saved · just now", History (page versions), Preview, Save,
  Publish / Update live, and More (page details & SEO, tracking code, A/B test, duplicate, global sections, the classic
  editor, unpublish, delete).
- **Left rail:** Add (the element library: Layout, Basic, Forms & booking, Advanced, and every section type as a block;
  drag onto the page or click to add after the selection), Layers (the tree: click to select, drag to reorder, the eye
  hides a part on the device being edited, double-click renames), Pages (the funnel's steps or the website's pages first,
  then the account's other pages), Saved (global sections), Media (Library images
  and videos), Theme (brand colour, light / dark, fonts, and Colours and corners: the page's theme tokens of "Funnel theme" (background,
  cards and boxes, text, headings, secondary text, lines, button gradient and button text, card and button corners), each
  "Default" until set and cleared again with Clear) and AI (rewrite a ready-made section, write a new one, with the
  account's AI connection; the canvas's "Ask AI" also fires a `asr:page-ai` window event with the page and node ids for
  the AI chat, which changes the page through Build with AI; docs/AI-BUILDER.md "In the page editor").
- **Canvas:** the page drawn by `PageRenderer` inside an iframe (the app's styles mirrored into it), with node ids on
  every part. Hover outlines and tags (sections green, rows and columns blue, elements purple), and on the selected part
  a toolbar above it: drag to move, select the part around it, duplicate, ask AI, delete (a grey strip above the page,
  in the editor only, leaves room for it, so it never covers the first headline). Text is edited in place: plain words
  (headlines, buttons) where they are; a paragraph or a headline also as rich text by clicking it again once it's
  selected (or a double click), which swaps it for the Inspector's rich text box in the page's own look, the cursor where
  it was clicked (words already typed into the headline are saved first), with its toolbar
  (bold, italic, underline, strike, text colour, highlight, link, lists) floating below it; Escape or selecting anything
  else ends (`richText` in `TreeRender.editor`, `rich-value.ts` writes the same props as the Inspector). Drag and drop
  is the builder's own (pointer events, no library): the innermost part under the pointer that takes the item, between
  its children by their middles, else before / after it, climbing outwards; an element dropped at the top of the page
  gets a section (and a row and column), and "2 columns" dropped into a new section's empty column take its row's place.
- **Right panel:** the breadcrumb, then Content (per element; ready-made sections show their section settings),
  Style (text, background and border, spacing and size) and Advanced (show on each device, the Layers name, anchor id,
  classes, data- / aria- attributes). Style changes made with Tablet or Mobile chosen apply to that device only; a
  tablet / phone icon marks a field a smaller screen changes, and Reset takes the bigger screen's value back.
- **Saving and shortcuts:** every change saves about a second later (and before Preview, Publish and AI); Undo / Redo
  keep 100 steps (typing in one field is one step). Ctrl/Cmd+Z, Shift+Z or Y, Ctrl/Cmd+D duplicate, Delete removes,
  Ctrl/Cmd+C / V copy and paste (also between pages: the copy is kept in the browser), Ctrl/Cmd+Alt+C / V copy and paste
  a part's style (`nodeLook` / `pasteNodeLook` in `page-tree/ops.ts`: its style and each device's style change replace
  the other part's; content, links, anchor and other settings stay; also between pages), Alt+↑ / Alt+↓ move the selected
  part one place up or down among its neighbours (`moveNode`; with several selected, each of them, selected neighbours
  as a block, a part already first or last staying put: `nudgeNodes`), Enter edits the selected
  paragraph or headline in place, Esc selects the part around it, Ctrl/Cmd+S saves. With a part selected (and not
  typing), ↑ / ↓ select the part before or after it among its neighbours, ← the part around it, → the first part inside
  it, and Shift+↑ / ↓ add the next one to the selection; the canvas scrolls to it. The arrows stay a control's own on
  radios, tabs, menus and sliders.
- **Right-click menu:** a right click on a part on the canvas, or on its row in Layers, selects it and opens its menu: Edit text (paragraphs and
  headlines; also a button on the part's toolbar), Copy, Paste, Duplicate, Copy style, Paste style (off until a style
  is copied), Move up, Move down (off at either end), Select the part around it, Ask AI, Delete. Arrow keys move through it; Escape or a click elsewhere closes
  it. Over MCP, `copy_node_style` copies one part's look onto other parts, on the same page or from another page.
- **Selecting several parts:** Shift+click (or Ctrl / Cmd + click) on the canvas or in Layers adds a part to the
  selection, or takes it out. Every selected part is outlined; the Inspector shows the last one clicked, under a bar
  saying how many are selected, with Duplicate all, Hide on (the device being edited), Paste style and Delete all.
  Delete, Ctrl+D and Ctrl+Alt+V, the toolbar's Duplicate and Delete, and the right-click menu on a selected part act on
  all of them, as one undo step (`removeNodes`, `duplicateNodes`; a part inside another selected one goes with it).
  The copies become the selection. **Style** tab changes (and a device's Reset) go to every selected part, in one undo
  step; Content and Advanced stay the shown part's own, as the bar says. The canvas toolbar reads "N parts" (Move N
  parts, Duplicate N parts, Delete N parts; no Edit text or Ask AI), and dragging its Move, or any selected row in
  Layers, moves them all together in page order (`moveNodes`; an element dropped at the top of the page or in a row
  gets a section or column, as one dropped alone does); they stay selected. A plain click selects one part again; Esc
  clears the selection (with one part selected, Esc selects the part around it). Move up /
  down, Edit text and Copy are for one part. Over MCP, `remove_node`, `duplicate_node` and `move_node` take
  `node_ids`.
- **Pop-ups on builder pages:** `content.popups` is W4's list (`pagePopupsSchema` in `page-popups.ts`; "Pop-ups"
  above), typed as such on the tree (`PageTreeFields.popups`). The builder's Pop-ups panel writes it with
  `applyPagePopups`, so the main pop-up ("#popup") stays in the older `popup` field and `pagePopups(content)` reads both
  as one list, as on v1 pages; a v1 page opened in the builder keeps both fields unchanged. Saving checks the list as a
  whole; reading an older page keeps each pop-up that reads, with today's defaults for settings it didn't have, and
  leaves out only one that doesn't (`readPagePopups` in `page-schema.ts`; the editor says how many).
- **Changed elsewhere:** each save sends the fingerprint of the tree the builder last loaded or saved (`treeStamp` in
  `page-tree/ops.ts`, `pageTreeStamp` in `pages.ts`); if the stored page changed since (another tab, a teammate, MCP or
  the AI), `saveTreeAction` saves nothing and the builder shows a banner: **Load the latest** (reloads the page as
  stored, dropping the changes made here since the last save) or **Keep my version** (saves over it). Copies of global
  sections count only by their place, so a global section changed on another page isn't a conflict. Anything that
  changes the page while the builder is open can fire the window event `asr:page-changed` with `{ pageId }`: the
  builder reloads the page when it has nothing unsaved, else the next save asks.

### Saved sections

Saved parts of pages live in `global_sections`, with `kind`: `global` (a global section, above: every page holds a
linked copy that changes with it) or `template` (a saved section: any page-tree node, from a whole section down to a
row, column, element or block, kept under a name and copied onto pages with new ids; copies are the page's own, so
nothing syncs). In the builder, a part's Advanced tab has **Save as template** and **Make global** (a global
part shows **Detach** instead, and the parts inside it say which global section they belong to); the Saved panel lists both kinds, to drag onto the page or click to
add, with **Rename** (the pencil, or right-click) and **Delete** (asks first) on each. Deleting a template leaves its
copies alone; deleting a global section makes every page's copy its own section (this page's too, at once). Templates
are checked like a page's tree when saved and when read, and lose links to global sections. The global section
functions only touch `kind = 'global'` rows and the template ones only templates. MCP: `save_section_template`,
`list_section_templates`, `rename_section_template`, `delete_section_template`, `insert_node` with `template_id`
(`packages/core/src/global-sections.ts`).

Global sections made from the builder's own parts (a section, row, column or element, not a ready-made block) keep the
node itself in their `global_sections` row (its native `type` tells it from a block's section body; `listGlobalNodes`,
`createGlobalNode`). Each page holds a linked copy in its tree (`globalId` on the copy's top node) with its own node
ids; the copy's name and per-device visibility stay the page's. On save (`savePageContent` → `syncGlobalNodes`) a copy
that was edited becomes the global section (the builder sends the ones that differ from what it last saved, or, for a
copy just added, from the global section; MCP tree changes send the copies they changed), and the other pages' drafts
get it, keeping their ids where the parts line up; copies that weren't edited are brought up to date. Publishing a page
updates the copies on the other pages' live versions, as with blocks. Deleting one unlinks every page's copy (draft and
live). Global sections inside a part that's made global become its own parts. MCP: `make_node_global`, `insert_node`
with `global_id`, `update_node` with `detach`, and `list_global_sections` (these come with an `outline`).

## Speed (edge cache)

Live pages on clients' domains come from Vercel's edge cache, so a visit doesn't start a function or touch the database.
Files: `apps/web/next.config.ts` (the rewrites; next.config may not import the app's own files), the proxy's matcher,
`apps/web/src/app/cdn/` (cached copies), `packages/core/src/public-cache.ts`, `apps/web/src/lib/public-cache.ts`,
`apps/web/src/lib/cdn-internal.ts`, `packages/core/src/html-speed.ts`, `apps/web/src/form-lite/` with
`apps/web/scripts/build-form-lite.mjs` (the light form and section pages), `apps/web/src/page-lite/` with
`apps/web/src/lib/page-lite-document.ts` (light section pages), `packages/core/src/html-fonts.ts` with
`apps/web/src/app/api/font/route.ts` (fonts from the page's own address), migrations `0844_public_cache.sql`,
`0846_public_warm_targets.sql` and `0847_deploy_warm.sql`.

- **No function for a plain visit:** a GET for `/` or `/<slug>` on a host that isn't one of the app's own addresses is
  rewritten by Vercel's routing (`clientDomainRewrites`, before the proxy) to `/cdn/site/<host>/<slug>` (`_` is the
  home page). That route is static (ISR): on a cache HIT the visitor gets the stored copy and nothing else runs. The
  proxy's matcher skips those visits, so it never starts for them either.
- **App addresses too:** a built page's `/p/<account>/<slug>` address (what accounts without their own domain share, for
  every funnel type) comes from the edge cache for a plain visit: the proxy sends it to `/cdn/p/<account>/<slug>` (light
  pages) or `/cdn/p-page/<account>/<slug>` (pages with an Order form section), with the visit's tracking in `_asr_pv`.
  These copies never run the Meta Pixel or custom code (only clients' domains do). Per visit, as on domains: split-test
  visitors, thank-you pages, watch links, the app's own navigations and server actions, and website (HTML) pages, whose
  sandbox (or frame on the pages host) can't read the visit's cookie on the app's addresses. They're purged with the account (`site:<account>`) and
  warmed with it, for accounts without an active domain (`app.public_warm_app_pages`, migration 0849, given `APP_URL`).
  The proxy learns what lives at the address (a website page or sections, and whether it renders light) from
  `/api/page-route/<account>/<slug>`, an edge-cached answer tagged `site:<account>`, as `/api/site-route` does for domains,
  and keeps it 30 seconds per instance. A burst of visitors starts many fresh proxy instances: when each asked the
  database itself, 300 visits at once used up the pooler's 200 client connections (live burst test, 11 Dec 2026). The
  database is the fallback when that answer can't be had, and a lookup that fails is never remembered.
- **Portal domains** (docs/COURSES.md "Portal domain"): a domain with `purpose = 'portal'` serves the member portal. Its
  cached copy is a 307 to `/login` (signed-out visitors); members carry `asr_learn` (path `/` there), which sends their
  visits through the proxy, and `/api/site-route` answers `portal: true` so the proxy rewrites them to `/learn/<account>/…`.
  Pages' addresses are never shown on one: `siteDomains` leaves them out and `primarySiteDomain` picks the domain for a
  funnel's Steps tab and `get_funnel_step` (`packages/core/src/domains.ts`); a website can't be put on one.
- **Still through the proxy** (each rule is listed in `NEEDS_PROXY`): visitors in an A/B test (cookie `_asr_ab`), signed-in members on a
  portal domain (cookie `asr_learn`), a thank-you page after paying (`?asr_ty=`), a paid video's watch link (`?v=`), Next's own navigation requests, form
  posts (`next-action`), anyone signed in to the app, every other path (`/f/…`, `/pay/…`, `/robots.txt`…) and slugs that
  aren't page slugs. Those keep the per-visit lookups.
- **A cache MISS** renders the copy in one database transaction (`withAnon`): which account and page live at the address
  (`resolve_domain`, the published page, its tracking, whether an A/B test runs). Old addresses and the domain's own
  redirects get a small page that moves the browser on (it keeps the query and `#`); unknown addresses get the domain's
  404 page. Sections pages are drawn by `/cdn/page/<host>/<slug>`, which only the server can ask for (header `x-asr-cdn`).
- **A/B tests:** the cached copy of a page in a running test sets `_asr_ab` for that address and reloads once; from then
  on that visitor goes through the proxy, which shows their own version (`page_ab_variant`). When the test ends, the
  proxy clears the cookie and the visitor is back on the cached copy.
- **The visitor's tracking** (UTMs, click ids, first page, the tracker's cookies) can't be in a shared copy. On a first
  visit the page's tracker posts the address and referrer to `/api/track/visit` (same domain, 4 KB, rate limited), which
  answers the visit's tracking fields and sets the first-party cookies, as the proxy does for visits it sees. Pages from
  the proxy still get the short-lived `_asr_pv` cookie. `forms.js` hands the tracking to an embedded form after
  `#asr_trk=`, not in the query, so the form's address stays cacheable.
- **Pop-ups and the visit's timing:** while the page is still waiting for `/api/track/visit` (`asrTracking.pending`),
  `forms.js` holds back the pop-up preload (at most 2.5 s), so the form loads with the visit and its cookies and never
  starts a second visitor. The page also sends its tracking to each loaded frame (`asr:trk`), and right before a
  submission the form asks for it again (`asrTracking.sync`, `asr:trk:get`; the page answers once it has the visit, at
  most 2.5 s; the form waits at most 3 s). With no ad parameters from the server, the form takes the UTMs and click
  ids from the page's address. With that tracking the page sends its own referrer (`'direct'` if none), which the
  submission keeps as `meta.referrer` (inside the frame, `document.referrer` is the page itself). Robots get no visit:
  the tracker treats user agents with `bot`, `crawl`, `lighthouse`, `preview`, our own `ASR-cache-warm` and the like as
  robots (`shouldTrack`). Headless Chrome is not one: it runs the page like a person's browser, and launch tests use it
  (e2e 206 submits a pop-up from headless Chromium at once, a few seconds in and after the preload, and checks the
  visitor and session ids, fbp, UTMs, fbclid and referrer on the submission and the contact).
- **Refreshing:** cached copies carry the tags `site:<client account>` and `domain:<host>`. Database triggers on pages,
  funnels, forms, domains, tracking, custom values, calendars and the rest queue the tags in `app.public_cache_dirty`.
  The every-minute tick claims them (`app.public_cache_claim`), purges them (`purgePublicCache`) and warms the
  account's pages again (`warmAccountPages`, which usually takes the one fresh render), so a change is live within about
  a minute. Publishing or unpublishing in the app or through MCP purges the account at once, so the person sees their
  change straight away. A purge empties the cache for its account, so needless ones cost hit rate: bookkeeping
  updates don't queue anything (migration 1400): a custom domain's background check
  (`status_detail`, `verification`, `checked_at`) and a booking's reminders, calendar sync, meeting link, notes and
  tracking; a booking made, moved, reassigned or cancelled still does. Booking pages refresh every minute (open times);
  everything else every hour at the latest.
- **Cache headers:** `/cdn/p` and `/cdn/site` are ISR (`force-static`, `revalidate`): Next sends the CDN
  `s-maxage=<seconds>, stale-while-revalidate=<a year less that>`, and the answers set no cookie and vary on nothing, so
  one cached copy serves every visitor (`apps/web/test/app-address-cache.test.ts`). Stored image copies (`/cdn/img`) send
  `public, max-age=31536000, s-maxage=31536000, immutable` (and the same as `CDN-Cache-Control`); a missing copy is a
  404 cached for ten minutes. Each new deployment starts with an empty edge cache, so frequent deploys lower hit rates
  however the headers are set; the warm-up below makes up for that on the busiest addresses.
- **Warming:** after a purge (publishing, or the tick), the server waits two seconds and asks each live address of the
  account once (`app.public_warm_targets`: verified domains and published pages, newest 40), so the first real visitor
  gets a HIT. These requests run no page scripts, so they record no visits. `PUBLIC_CACHE_WARM=off` turns it off.
  **After every deploy** too: a new deployment starts with an empty cache, so the first tick on it claims the deployment
  (`app.deploy_warm_claim`, once per deployment id, whichever instance gets there first) and starts `/api/jobs/warm`
  (CRON_SECRET), which asks every live address of every account once (`app.public_warm_all`, newest 500, six at a time,
  within four and a half minutes). Every warm asks for the **pages only**, not their image and font copies: a page's
  cached copy (ISR) serves every edge location, but `/cdn/img`, `/api/thumb` and font copies are kept by each edge
  location on its own and emptied by the next deploy, so asking for them from the function's region filled one location
  nobody else reads. On a day with dozens of deploys those requests were nearly all of `/cdn/img`'s traffic, every one
  a miss (15 Dec 2026: 197 misses and no hits in 24 hours, next to about 100 real page hits), and each ran a function.
  The warm after a purge asked for them until later that month: about 37,000 requests in four days, for a location where
  real visitors made 68 image requests in a week. Frequent deploys remain the main cause of low
  hit rates: merge in batches, and use `[skip deploy]` on merges that can wait.
- **Pages load faster as served** (the page's saved HTML isn't changed): Google Fonts stylesheets and `@import`s on
  website pages become non-blocking preloads with `display=swap`, with a preconnect to Google's font servers, and the first
  large image (not a logo or icon) gets `fetchpriority="high"` unless the page set its own priority or lazy loading.
  Images after it load lazily (`loading="lazy"`, unless the page chose). Images in the project's public storage
  (`media`, `branding`) get a `srcset` of resized WebP copies from `/api/thumb` (320–1920 px, up to twice the width
  the page shows them at when it says, cached for a year: file names change when an image does), on website and
  sections pages. The hero gets one too, with `fetchpriority="high"`; so does a logo among the first three images
  when its width is known: its stored copies up to twice that width, by width with `sizes` set to it, so each screen
  takes the smallest copy that's sharp enough (a 168 px logo on a 1.75x phone takes the 320 px copy, not the 480);
  `1x` / `2x` `/api/thumb` copies for images without stored copies. Warming asks for these first-screen copies right after the page, so
  no visitor waits for one to be made.
- **Stored image copies** (`image-variants.ts`, migrations 0872–0873): every Library image (PNG, JPEG, WebP in the
  `media` bucket, uploaded anywhere: Library, page builder, funnels, courses, MCP, the AI generator) gets WebP copies
  made by the jobs tick within a minute of upload, and existing images are copied a few a minute as a backfill. One copy
  at each of 320, 640, 960, 1280 and 1920 px clearly below the image's own width, and one at its own width (at most
  1920), stored next to the original as `<path without extension>.w<width>.webp` with a one-year cache (quality 75,
  turned upright, metadata dropped). The original stays as it is (emails and downloads use it). `media_assets.variants`
  lists the widths (null: not made yet; empty: none, the file can't be read). Published pages, website and sections,
  point their `srcset` (and background `image-set`) at the copies through `/_img/media/<path>` on the page's own
  domain: `/cdn/img` passes the file through from storage and the CDN keeps it for a year (next.config.ts
  `imageVariantRewrites`, only copy names match). It isn't a straight rewrite to storage because storage's CDN sets a
  cookie on every answer, and Vercel's CDN never keeps an answer that sets a cookie. Images without copies keep `/api/thumb`. Recording an
  image's copies refreshes the cached pages of its account that show it. The page looks up its images' copies with
  `app.page_image_variants` (visitors; only its own account's images). On website pages the hero's copies are also
  preloaded from `<head>` (`imagesrcset`, `fetchpriority="high"`). On sections pages the images of the first section
  below the menu load at once with `fetchpriority="high"` (above it: at once; the rest lazily); sections give their
  images a fixed aspect ratio, so nothing shifts as they load. MCP `list_library` shows each image's `pageCopies`.
- **Website pages' fonts come from the page's own address** (`html-fonts.ts`): Google Fonts stylesheets and `@import`s
  are replaced by the `@font-face` rules inline, with every file cut to the characters the page shows (Google's own
  `text=` subsetting: its text, form placeholders and values, CSS `content:` strings, digits and common punctuation),
  `font-display: swap`, and the body font preloaded. The files come through `/_font/l/<kit>/<skey>/<v>` (a subset kit)
  or `/_font/s/<family>/<v>/<file>.woff2`, which the CDN fetches from fonts.gstatic.com and keeps for a year without
  running a function (next.config.ts `fontRewrites`; any other Google address through `/api/font?u=`), so the page
  needs no connection to Google and gets one file per
  family and style instead of seven or so. The fonts keep every variable axis (weight and optical size), so the page
  looks the same. The answers are kept in memory; if Google can't be reached the page keeps its stylesheet (still
  non-blocking). The light form does the same with its theme fonts.
- **Less style and layout work on website pages** (`html-speed.ts`): `<style>` blocks are minified; on long pages (three
  or more top-level `<section>`s) every top-level section after the first, and the `<footer>`, get `data-asr-cv`
  (`content-visibility: auto`, so the browser skips laying out what's off screen). Not a section holding a
  fixed-position element (it would stick to the section instead of the screen), one marked `data-asr-cv="off"`, or a
  page that uses `content-visibility` itself. Endless CSS animations (`animation: … infinite`) are held still until the
  page has loaded and the browser is idle (or the first scroll, tap or key), so they don't compete with the first
  paint. Background images in storage (`url(…)` in a top-level rule) get resized WebP copies with `image-set` (960 /
  1920 px, 640 / 960 on phones) in an `@supports` rule right after the page's own, which older browsers keep.
- **Light section pages:** pages built from sections aren't the Next.js app on clients' domains: `lib/page-lite-document.ts`
  answers one HTML document with the page already rendered by the app's own `PageRenderer`, built with Preact
  (`src/page-lite`, `renderToString`), its stylesheet inline (Tailwind built from the files the page script is made
  of), its fonts from `/api/font` as on website pages (Geist when the page sets none), the tracker, the Meta Pixel and
  head / body code, and one module script, `/_asr/page/page-lite.<hash>.js` (about 20 KB gzipped plus 25 KB shared,
  budget 60 KB, checked by `test/page-lite.test.ts`), which takes over the HTML. Booking, forms and the pop-up are
  separate chunks loaded only on pages that show them (`next/dynamic` is swapped for `src/page-lite/dynamic-shim.tsx`:
  the server notes which ones the page showed, and the browser loads those before taking over). `/cdn/site` renders
  them itself (no second request to `/cdn/page`); visits of their own (split tests, thank-you pages, watch links, and
  `/p/<account>/<slug>` addresses) go to `/site/<account>/<slug>` instead of `/p`. Pages with an Order form section
  or a "Buy now" pop-up stay on the Next.js app (`/cdn/page`, `/p`), because their checkout is rendered by it, and so do pages with an Order
  confirmation section, which reads the buyer's order on the server. `PAGE_LITE=off` sends every
  built page back to the Next.js app.
- **Timing headers:** every response from `/cdn/site` has `server-timing: render;dur=…;desc="cached copy made <time>"`
  (the time the copy was made, so an old date means a HIT), alongside Vercel's `x-vercel-cache`. Pages drawn per visit
  (`/site`) answer `x-asr-cache: BYPASS` and `server-timing` with the database and total time.
- **On the client's own domain:** the proxy marks the visits it sends to `/site` and `/p` with the account
  (`x-asr-client-domain`, with the server's key), so those routes know the page may run its tracking code without asking
  the database again.
- **Pop-up forms:** `forms.js` loads up to three of the page's pop-up forms out of sight on the visitor's first scroll,
  tap, key or mouse move (or when they point at a pop-up button), else three seconds after the page loaded and then when
  the browser is idle, so the form never competes with the page's own loading. It shows the loaded one when a button
  is clicked (one that isn't loaded yet loads at once). On a website page whose only forms are pop-up buttons (no
  `data-asr-form` or `data-asr-embed`), `forms.js` itself is asked for once the page has loaded, or at the visitor's
  first move (`FORMS_SCRIPT_LATER`, a few hundred bytes inline): on a slow phone every byte asked for before the first
  paint delays it. A move counts for the preload above; a pop-up button clicked before the script arrived opens once
  it has. Pages with custom or embedded forms load it at once (deferred), so those work and show their first step
  from the start.
- **The light form:** pop-ups and embeds (`/cdn/form/<form>/<popup|embed>/<look>`) aren't a Next.js page: the route
  answers a small HTML document with the form already rendered (Preact, `renderToString`), the form's stylesheet inline
  (Tailwind built from the form's own files only) and one script, `/_asr/form-lite.<hash>.js` (about 41 KB gzipped,
  budget 50 KB, checked by `build-form-lite.mjs --check` in `next build` and by `test/form-lite.test.ts`), which takes
  over that HTML. It's the same `PublicForm` the app uses, built with Preact instead of React, so every form feature
  works the same. Phone numbers: countries and dial codes are built in; libphonenumber's metadata
  (`/_asr/phone-meta.<hash>.json`, 19 KB gzipped) is fetched the first time a phone field gets focus (forms, and the
  booking widget on light section pages; `form-lite/phone-focus.ts`), and until then numbers get a rough length check
  (the server checks them again). Without a theme font, the form uses the device's sans-serif instead of
  downloading the app's font. Files under `/_asr/` are cached for a year (their names carry a hash) and are never
  rewritten or sent through the proxy. The outputs are built before `next dev`, `next build`, typecheck and tests, and
  aren't committed. A closed pop-up stays loaded unless it was submitted.
