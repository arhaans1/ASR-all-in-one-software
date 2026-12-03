# Funnels

A funnel is a type (free webinar, paid webinar, long-form call booking, VSL call booking, CAM,
lead magnet), its **settings** (event time, links, host, price), and everything its **template**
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
| MCP | `list_funnel_types`, `create_funnel_from_template`, `list_funnels`, `get_funnel`, `update_funnel_step` |

## Creating a funnel

`instantiateFunnelTemplate(tx, scope, { type, name, settings })` runs inside the caller's single
transaction (as the signed-in admin, so RLS applies) and creates, in order:

1. the funnel row (the name is made unique: "March class (2)"), checked against the plan's funnel limit (`FUNNEL_LIMITS`);
2. the pipeline and its stages;
3. the linked webinar (any room; with Zoom or Meet it holds the outside link), as a live webinar at the event time with its **built-in reminder emails off**, since the funnel's automations send them;
4. the forms (paused);
5. the pages (drafts, with unique slugs: `<funnel>`, `<funnel>-thank-you`, …), wiring the popup form (lead validation is on for these forms, see docs/FORMS.md);
6. the forms' redirect to their next step (e.g. the thank-you page);
7. the automations (drafts);
8. the steps, in order;
9. the custom values `whatsapp_group_link`, `join_link`, `replay_link`, `offer_link` and `host_name`, so `{{custom_values.*}}` tags work. The most recently saved funnel wins: these are per account, while `{{funnel.*}}` is per funnel.

`funnels.assets` records the ids of what was created, so the funnel can publish it all, rebuild its
automations, and let the runner find "the funnel this workflow belongs to".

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
values. Changing the room or the WhatsApp channel **rebuilds the template's automations** (draft
funnels only; a live funnel must be unpublished first).

## Editing the steps (Overview tab)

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
- **Reorder** with the up and down arrows. **Each form sends people to the next step after the page
  that shows it** (popup or form section): the next page, or the next checkout or link step whose link
  is set. While the funnel is live, draft pages are skipped. A form not shown on any step keeps the
  template's choice. `syncFunnelFormRedirects` runs after every step change and on every settings
  save, so the order is the single source of truth; template funnels that were never edited behave
  exactly as before.
- **Add a step**: a blank draft page (address `<funnel>-<name>`, made unique) or an outside link,
  after any step. In a live funnel the new page stays a draft and forms skip it until it's published
  with the step's **Publish** button.
- **Remove a step**: the dialog lists what still points at the page (other forms that send people
  there, "not a fit" links, the funnel form it shows, automations whose messages link to it) and asks
  to confirm. The page itself is kept under Pages, so those links keep working. A funnel's only step
  can't be removed.
- **MCP** `update_funnel_step` (admins): name, path, url and position (1 = first) in one call; replies
  with the steps and the old address that now redirects.

Tabs: **Overview** (steps and what the funnel created), **Settings** (settings and WhatsApp templates),
**Products** (the funnel's product, its checkout page, the checkout and link steps) and **Publishing**
(publish or unpublish, every page's address and state, the setup checklist).

## Publishing

`publishFunnel` checks that the event time is set and in the future (and the Zoom or Meet link for
outside rooms). It refuses while any automation message still contains the placeholder marker
`[EDIT]`, unless the user confirms (`allowPlaceholders`). Then it publishes the pages, turns on the
forms and automations, and opens the webinar. `unpublishFunnel` reverses that; people already
registered keep their room link. Deleting a funnel deletes only the funnel record.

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
- **Zoom and Meet:** `{{funnel.join_link}}` is the linked webinar's tracked join link (`/w/join/<webinar>`, with the contact's signed token in automations). Joining through it marks them as attended and sends them to the Zoom or Meet link, so W2 and W3 start from attendance and no-shows as with our own room. Funnels made before this keep the tags `fn-fw-attended`, `fn-fw-no-show` and `fn-fw-offer-clicked` until they get a linked webinar (saving the settings while a draft adds one).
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

These create their pages, forms, automations and pipeline like the free webinar. Every part they
need now exists, so none has "to do" items left; the checklist says what to set up by hand (for
example the order bump on the paid webinar's ticket product). Copy is placeholder text, and nothing
is faked.

| Type | Pages | Automations | Defaults and notes |
|---|---|---|---|
| Paid webinar | Sales page (popup saves the lead **before** payment), checkout link, thank-you with the VIP one-time offer, room | W1 payment not finished (15 min, 2 h, 24 h, 3 d; stops on payment), W2 paid (confirmation, register, the free webinar's reminders), W3 attended, W4 missed (replay straight away) | Ticket ₹19, order bump ₹199, VIP ₹999 (all editable). The order bump and coupons are set on the ticket product in Payments |
| Long-form call booking | Long sales page, application popup, booking page, not-a-fit page, confirmation | W0 started the application, didn't finish (step 1 saved; +20 min WhatsApp and email, 1 d, 3 d; stops when they submit or book), W1 applied, not booked (now, 15 min, 2 h, 1 d, 3 d, 7 d; notify team; stops on booking), W2 booked (prep at call -24 h; the calendar's own reminders do 2 h and 30 min), W3 no-show (+5 min, 1 d, 3 d, 7 d), W4 call done (+1 d, 3 d, 7 d), W5 paid (Won) | Qualifying questions and revenue ranges are placeholder form fields. **Disqualify rules are empty**: the user sets them, and nothing is hardcoded. W3 and W4 start when the call is marked No-show or Completed in Appointments (and tag the contact). The application has two steps: name, phone and email first (saved straight away, see docs/FORMS.md), then the questions |
| VSL call booking | Short page with the VSL video (button after 120 s), application, booking, not-a-fit, confirmation with a second video | Same as long-form, with a shorter recovery (1 h, 1 d, 2 d) | As long-form |
| CAM | Course sales page, opt-in popup, checkout link, welcome page, assessment form page, booking page, thank-you | W1 lead recovery (15 touches over 2 weeks), W2 buyer onboarding (20 emails over 3 weeks), W3 assessment unlock with 3 days to book (day 0, 1, 2, 3; stops on booking), W4 booked, W5 no-show, W6 call done | ₹699. W3 starts when the student completes module 3 (every lesson in it); W5 and W6 start when the call is marked No-show or Completed. The course and community access steps need the user's course |
| Lead magnet | Opt-in page with popup, delivery page (resource and next step) | W1 delivery and 7-day nurture (WhatsApp on days 0, 2, 5; stops on booking or payment; tags nurture complete), W2 trigger link clicked (Engaged, notify team) | Optional tripwire: a low-priced product's checkout link as the next step |

Forms with `redirectSetting` (paid webinar and CAM: the checkout) follow that setting whenever the
settings are saved. Until it's set, they go to the next page. Links to the funnel's own pages, such
as the booking page in call recovery messages, are written into the messages as full addresses.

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
  the dataset is removed).
- **Head / body code** at three levels, in this order after the Pixel: site
  (`site_tracking_settings.head_code/body_code`), funnel (`funnelSettings.headCode/bodyCode`) and page
  (`pages.content.headCode/bodyCode`, edited under the page's ⋯ → Tracking code, live once published).
  Up to 20,000 characters each. Adding or changing code needs the superadmin-gated permission
  `funnels.custom_code` ("Custom JS/CSS on pages"), enforced by the `app.guard_custom_code` trigger;
  saving other settings that leave the code unchanged doesn't.
- **Where it runs** (security): the code runs in visitors' browsers, and the app's own addresses carry
  signed-in sessions. So:
  - Built (section) pages add the Pixel and code **only on the client's own verified domain**
    (`isOwnClientDomain`: not an app host, and `resolve_domain` maps it to the page's client account).
    On `/p/…` at the app's address they're left out; the Tracking screens say so.
  - Website (HTML) pages (`/site/…`) always get the code injected into the document (before
    `</head>` / `</body>`), inside the CSP sandbox. On the client's own verified domain the sandbox adds
    `allow-same-origin` so tracking cookies work; on app hosts it stays opaque (`SITE_SANDBOX`).
  - For Meta, the domain should also be verified in Business Settings → Brand safety → Domains.
- **Native tracker:** every public page also sets the first-party tracking cookies and fills the forms' tracking (see FORMS.md → Tracking). It needs no Pixel and runs on app addresses too.
- Visitors' pages read all this through `app.published_page_tracking(page_id)` (anon, published pages
  only): the pixel id and the code, never the token.

## Website (HTML) pages

Besides pages built from sections, a page can be a whole HTML document: a custom website page written
by an AI app (through MCP) or pasted in. They live under Pages with an "HTML" label.

- **Build:** MCP tools `create_website_page` (title, optional web address, HTML), `update_website_page`,
  `get_page` (returns the HTML), `publish_page`, `unpublish_page`. One page per web address (home,
  about, contact…); pages link to each other by web address alone (`href="about"`), which works on the
  app's links and on the client's own domain. In the app: **New HTML page** (paste HTML), and an editor
  with the code, a live preview, Save draft, Publish / Update live page, Unpublish, details and delete.
- **Serving:** published HTML pages are served exactly as written (no merge fields except
  `{{form_action}}`) from `/site/<sub-account>/<slug>`; the proxy sends `/p/<sub-account>/<slug>` and
  the client's domain there (`app.published_page_kind`, cached 30 s). The response carries a
  `Content-Security-Policy: sandbox …` header: the page runs as an opaque origin, so its scripts can't
  read the app's cookies or call the app as the signed-in person, while links, forms, popups and
  scripts still work. The app's own previews use the same sandbox in an iframe.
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
