# GoHighLevel parity notes

Sources: HighLevel help centre ("Creating and managing custom fields", "Custom fields for
opportunities", "How to use Custom Values", "Merge fields & fallback values", "Conditional logic
in forms/surveys", "Quick add custom fields in forms") and the HighLevel API reference, read
30 Nov 2026. Status refreshed 5 Dec 2026.

## Custom fields

| | GoHighLevel | ASR All-in-One |
| --- | --- | --- |
| Text | Single line, multi-line, text-box list, rich text | Single line, multi-line, text-box list (up to 20 entries, one per line; CSV cells may use semicolons; shown with commas). Rich text: not planned (plain text everywhere it's sent) |
| Contact info | Email, phone, URL | Email, phone, URL |
| Numbers | Number, monetary | Number, money (₹) |
| Choices | Dropdown (single/multi), radio, checkbox group | Dropdown (one choice), checkboxes (many choices; GHL's multi-select and checkbox group), radio, yes/no |
| Dates | Date, time, date-time | Date, time, date and time (typed "30/11/2026 2:30 pm" or picked; shown Indian style; stored as the account's local time) |
| Files | File upload, signature | Signature on forms (stored on the submission). File upload questions: up to 5 files each, chosen types, checked by their bytes, in a private bucket (docs/FORMS.md "File upload") |
| Other | User picker | Not a field type: contacts have an owner and deals an assigned person, which is what GHL's user picker is mostly used for (filters, bulk "assign owner", automations) |
| Records | Contacts, opportunities, companies, custom objects | Contacts, deals, companies (docs/CONTACTS.md "Companies"), custom objects with their own fields, linked to contacts, deals and companies (associations, shown on both sides) and imported from CSV (docs/CONTACTS.md "Custom objects"); the "Custom object record added or changed" automation trigger and the "Create or update custom object record" step, with `{{record.*}}`, export to CSV and a contacts filter by record (docs/AUTOMATIONS-MCP.md) |
| Organisation | Folders (groups), placeholder, description, unique key | Groups (create, rename, reorder, delete, bulk move, drag to reorder fields), placeholder, stable key (merge tag) |
| On the contact | Sections per folder | "Contact details" card, then one collapsible section per group (remembered per person), "Hide empty fields" and a search box |
| AI contact search | Search contacts by describing them (AI) | **Find with AI** in Filters: a sentence becomes tag, date, field, owner and deal filters, checked against the account's real tags, fields, people and pipelines, then shown for review before applying (docs/CONTACTS.md "Find with AI") |
| System fields | Attribution fields | "Qualifying details" and "Tracking details" groups in every account; read-only system fields (tracking fills them) |
| Bulk import | CSV with mapping | CSV with auto-mapping, duplicate handling, problem report |
| Contact bulk actions | Tags, owner, edit a field, workflow, add to pipeline (opportunity), DND, send email / SMS, review requests, merge, delete | Same on the contacts list (SMS: WhatsApp instead), including **Send broadcast** (a draft email or WhatsApp broadcast to exactly the ticked contacts), **Update field** (Company, Source or a custom field set or cleared in bulk, checked by type), **Add to pipeline** (a deal per contact in a stage, skipping open ones) and **Do not disturb** on / off per channel, for ticked contacts or every match up to 5,000 (docs/CONTACTS.md "Bulk actions") |
| Contacts table columns | Manage fields: pick and order the table's columns, custom fields included | **Columns** on the contacts list: pick up to 12 (email, phone, tags, company, source, owner, lead score, Do not disturb, email status, added, updated, any custom field) and their order; kept per person and account in the browser (docs/CONTACTS.md "Choose columns") |
| Deal import / export | Opportunities CSV import and export | CSV import into a pipeline (contacts found by email or phone, or added; stage by name; skip or update the same deal; problem report) and CSV export of a pipeline's deals by status (docs/CONTACTS.md "Import and export deals") |
| Deal views | Board (kanban) and list views, bulk actions | Board and list (`?view=list`): search, sort by any column, open a deal, bulk move to a stage, set status, assign owner, tag the deals' contacts, add them to an automation or delete (docs/CONTACTS.md "Deals list view"); filters by owner, contact tag, source, value and date added on both (docs/CONTACTS.md "Deal filters"); a lost reason asked for when marking lost, from the account's past reasons (docs/CONTACTS.md "Lost reasons") |
| Filters on fields | Is, contains, empty, before / after, greater / less than | Is, is not, contains, empty; before / after on date, time and date-and-time fields; more / less than on number and amount fields (smart lists save them) |
| Filters on deals | Opportunity pipeline, stage, status | Has / has no deal, by pipeline, stage and status (smart lists save it) |
| Tag manager | Settings › Tags: list, rename, delete | Contacts › Tags: every tag with its contact count and where it's used; rename everywhere (merging into an existing tag) or delete from every contact, without firing tag automations (docs/CONTACTS.md "Manage tags") |
| Log a call, pinned notes | Contact › Log a call (outcome, duration, notes); pin notes to the top | Contact page **Calls** card: outgoing or incoming, outcome, minutes, when and notes, newest first; pinned notes stay on top (docs/CONTACTS.md "Call log", "Pinned notes") |
| Contact activity | Contact › Activity: messages, calls, appointments, payments… in one timeline | Contact page **Activity** card: messages, calls, notes, tasks, appointments, deals, payments, forms and automations, newest first, with filter chips; each part follows the person's modules (docs/CONTACTS.md "Activity") |

## Custom values and merge fields

| | GoHighLevel | ASR All-in-One |
| --- | --- | --- |
| Account-wide reusable values | Yes, with folders | Yes, with folders |
| Merge syntax | `{{custom_values.key}}`, `{{contact.first_name}}`, `{{location.name}}`… | Same syntax |
| Fallbacks | Yes (email) | Yes, everywhere: `{{contact.first_name \| there}}` |
| Where used | SMS, email, workflows, funnels, social | Email, WhatsApp, automations, broadcasts, pages and forms |
| Trigger links | Yes | Yes (automations: "Trigger link clicked") |
| Lead scoring | Contact score, "Update lead score" action, score trigger, scoring rules | Lead score on every contact, "Change lead score" step, "Lead score reached" trigger, If / else and filters on it, and **scoring rules** (event → points, saved as automations in a "Lead scoring" folder) (docs/CONTACTS.md "Lead score") |
| Task and DND triggers | Task added, task due reminder, contact DND changed | Same: "Task added" (by a team member), "Task due" (X minutes before, `{{task.*}}` in the run), "Do not disturb turned on or off" (email / WhatsApp) |
| Scheduler trigger | Start a workflow daily, weekly or monthly at a time, for a set of contacts | Same: "Scheduler" (every day, chosen weekdays or a day of the month, at a time in the account's time zone), for every contact or those with any of the chosen tags, once per contact per run |
| Quiz and AI bot actions | Course quiz events; turn the Conversation AI bot on / off for a contact in a workflow | Trigger "Quiz submitted" (course, passed / failed, `{{quiz.*}}` in the run) and step "AI replies on / off" for the contact's conversation |
| Remove opportunity, more If / else | Remove opportunity action; If / else on opportunity status and membership | Step "Remove deal" (latest or all, a pipeline or any, optionally open ones only) and If / else "they're in a community" and "they have a deal that's open / won / lost / abandoned" |
| Owner and conversation actions | Remove assigned user, edit conversation (read / unread, archive) | "Remove owner"; "Edit conversation": read, unread, star, unstar, close, reopen |
| Delete contact action | "Delete contact" workflow action | Step "Delete contact": deletes the contact for good and ends the run (their other runs stop); must be the last step of its branch, and only people who can delete contacts can save it (docs/AUTOMATIONS-MCP.md `delete_contact`) |
| Workflow to workflow | "Add to workflow", "Remove from workflow" | "Start another automation", "End another automation" (one or every other) |
| A/B split in workflows | Split by percentage | If / else "a random split (A/B test)": 1-99% go down Yes |
| Multi-branch If / else | If / else with several branches (segments) | "Add else if" on an If / else: up to 8 branches between Yes and No, each with its own condition and steps; the first that matches runs, No runs when none does |
| Workflow re-entry | "Allow re-entry" setting | "Contacts can go through it more than once" in the builder (on by default); off, a contact who went through it once is never started again (enforced in the database; test runs don't count) |
| Workflow time window | "Time window" setting (actions only run on chosen days and hours) | Same for messages: **Time window** in the builder (days, from, until in the account's time zone); email and WhatsApp steps outside it wait until it opens, other steps run on; MCP `send_window` |
| Goal event | "Goal event" action: jump ahead when a goal is met | "Goal event" step: when the contact books, pays, replies, submits a form or gets a tag, they jump to it from any earlier step (waits included); reached without the goal it goes on, waits for it or ends the run |
| Inbound webhook trigger | Yes (premium action) | Yes, free: own URL per automation, contact matched or created, `{{webhook.*}}` fields (docs/AUTOMATIONS-MCP.md "Inbound webhook") |
| Custom webhook action (method, headers, body, use the response) | Yes (premium action) | Yes, free: GET / POST / PUT / PATCH / DELETE, headers, JSON / form / text body with merge fields; the answer is `{{webhook_response.*}}` in later steps and can fill contact fields (docs/AUTOMATIONS-MCP.md `custom_webhook`) |

## Forms (Phase 2)

GoHighLevel forms combine standard fields, any contact custom field, and quick-add elements
(captcha, T&C, HTML, image, payment, rating, file upload, signature) with conditional logic
(show/hide, redirect, custom message, disqualify, survey jump-to). Our forms will be generated
by the AI page builder (no drag-and-drop) from the same custom field types, so every field type
above will be usable in forms; conditional logic and file/signature fields come with that work.

**Status (forms v1, done):** standard contact fields, any contact custom field, short/long answer,
dropdown, single/multiple choice, date, number, consent checkbox, hidden fields from link
parameters (UTM), text blocks; show-if conditions; tags; custom thank-you message or redirect;
hosted link, iframe embed and page section. Since then: signature field, multi-step forms and
one question per screen, scored surveys, team notifications, confirmation emails to the person,
lead validation, custom-designed (headless) forms and pop-ups (docs/FORMS.md, docs/CUSTOM-PAGES.md).
Disqualify rules are done (tag, alternate message/redirect, optional booking block). Decided not
to do: CAPTCHA (lead validation instead). File upload questions are done (docs/FORMS.md "File upload"). Survey "jump to"
between steps is done too: an answer can skip ahead to a later step or finish the form (docs/FORMS.md "Jump to a step"). Submissions download as a CSV (docs/FORMS.md "Export submissions").
Rating questions (1 to 5 stars, or 0 to 10 / NPS) are done too (docs/FORMS.md "Rating questions").
QR codes for share links (forms, funnel and website pages, payment links, webinars) are done too (docs/FORMS.md "QR codes").
An AI form builder is done too: **Build with AI** on Forms turns a sentence into a checked form that uses the account's own contact custom fields, on the client's own AI key (docs/FORMS.md "Build with AI").
Form analytics are done too: views, starts, submissions, conversion and step-by-step drop-off for the last 7, 30 or 90 days (docs/FORMS.md "Analytics").
Filling a form in from its link (query-string prefill) is done too: `?first_name=…&email=…`, custom fields and questions by their key, also in pop-ups and embeds, with a ready link of merge tags for messages (docs/FORMS.md "Fill in from the link").
Submissions can be searched (answers, phone digits), filtered by date and Disqualified, paged and deleted (admins; one or many), and the CSV export follows the filter (docs/FORMS.md "Find and delete submissions").

## Conversations

| | GoHighLevel | ASR All-in-One |
| --- | --- | --- |
| Channels | SMS, email, WhatsApp, Facebook / Instagram DMs, web chat, calls | Email (built-in or own mailbox, two-way), WhatsApp (official API and QR), website chat widget, internal notes. SMS and calls: skipped (decided) |
| Inbox tools | Assign, snippets, scheduled messages, star, mark unread | Assign, snippets, send later, star, mark unread, files (docs/CONVERSATIONS.md) |
| Mobile notifications | Push notifications in the LeadConnector mobile app for new messages and assignments | Phone and desktop notifications through the browser / installed app (Web Push, no app store): new messages in conversations assigned to you, grouped per conversation, and team alerts; turned on per device under Your account → Notifications (docs/PUSH.md) |
| Links in messages | Payment link and calendar link buttons in the composer | A **Links** menu in the composer: payment (checkout), booking, form, page and webinar links, put in at the cursor (docs/CONVERSATIONS.md "Insert a link") |
| Text2Pay | Send a payment request for any amount from the conversation | **Request payment** in the composer: what it's for, amount and GST make a one-line invoice for the contact, marked sent, with a pay-online link when a gateway is connected; its link goes into the reply (docs/CONVERSATIONS.md "Request a payment"); `request_payment` over MCP |
| Email signature | Per-user email signature, added to emails from the inbox | Same: each person's own signature (My profile → Email), added under inbox emails with "Add my signature" (ticked by default, can be unticked per email) (docs/CONVERSATIONS.md "Email signature") |
| Email campaigns | Audience by smart list or tags, resend to non-openers, A/B tests, campaign stats, test email | Same: a smart list and / or tags (with exclusions), "Resend to non-openers / non-clickers" as a new draft, A/B tests of two subject lines (and messages) on 10-50% of the audience with the winner by opens or clicks sent to the rest, sent / delivered / opened / clicked / bounced / unsubscribed per broadcast, and "Send test" to you or your team (docs/CONVERSATIONS.md "Broadcasts") |
| Chat widget | Bubble on any site, name / email / phone, replies in the inbox; office hours with an away message | Same (docs/CONVERSATIONS.md "Website chat widget"), with office hours on the account's clock, an away message and the button on the left or right ("Office hours"); no files on the public side |
| Conversation AI knowledge base | Knowledge base from FAQs, website pages (crawler) and files | Business details (services, prices, hours, FAQs) plus **Add from a page**: the text of one of the account's own pages or any public web page, added for review (docs/CONVERSATIONS.md "AI replies"). Files: not planned (no uploads) |
| Internal comments | @mention a teammate in an internal note; they get a notification | Same: "@Name" in an internal note alerts them in the app and by email, with a link to the note (docs/CONVERSATIONS.md "Mention a teammate in a note") |
| Inbox filters | Filter by channel, status, assignment | Open, mine, unassigned, unread, starred, closed, plus a channel row (email, WhatsApp, website chat, Facebook / Instagram) with search (docs/CONVERSATIONS.md "Filter by channel") |
| Conversation AI | AI bot replies on chat, SMS, WhatsApp, social DMs; hand-off to a human | AI replies on website chat, WhatsApp (API) and WhatsApp (QR) with the account's own AI key, instructions and business details; hands off with a note (asked for, can't help, reply limit), a team member's reply stops it (docs/CONVERSATIONS.md "AI replies") |
| Suggestive AI replies | Conversation AI drafts a reply for the team member to edit and send | **Suggest a reply** in the composer: drafts from the last 20 messages, the brand kit and the AI replies settings with the account's own AI key; nothing is sent (docs/CONVERSATIONS.md "Suggest a reply") |
| Conversation summary | AI summary of a conversation for the team | **Summarise** in the conversation header: bullet points and a next step from the account's own AI; **Add as note** keeps it (docs/CONVERSATIONS.md "Summarise") |
| Content AI for emails | AI writing help in the email builder | **Write with AI** / **Improve with AI** in the email designer (subject, preview text and words) with the account's own AI key; nothing is sent until the person does (docs/EMAIL-TEMPLATES.md "Write with AI") |
| AI contact summary | Conversation AI summary of a contact's history | **AI summary** card on the contact: a short summary of their messages, notes, deals, bookings, tasks and orders plus a suggested next step, on the client's own AI key; save it as a note (docs/CONTACTS.md "Summarise with AI") |

## Email builder

| | GoHighLevel | ASR All-in-One |
| --- | --- | --- |
| Video and social | Video element (thumbnail linking to the video), social icons | Same: a Video block (a YouTube video's own picture, or yours, with a "Watch" link) and Social links (up to 8 networks as coloured buttons that show even with images off) (docs/EMAIL-TEMPLATES.md "Video and social links") |
| Columns | Multi-column rows (image beside text) | Image + text block: a picture on the left or right of a heading, text and button, side by side on computers and stacked on phones, also in Outlook (docs/EMAIL-TEMPLATES.md "Image + text") |
| Countdown timer | Countdown timer element in emails | Same: a Countdown block (date, time zone, colour, message once it's over), a live picture worked out each time the email is opened, also usable in Custom HTML (docs/EMAIL-TEMPLATES.md "Countdown timer") |
| Product and coupon | Product element (picture, price, buy button) and coupon element | Same: a Product block filled from one of the account's products (name, price as at checkout, description, "Buy now" to its checkout link) and a Coupon block (the code in a dashed box, text and an optional button) (docs/EMAIL-TEMPLATES.md "Product and coupon") |

## Calendars

| | GoHighLevel | ASR All-in-One |
| --- | --- | --- |
| Booking by staff | Book an appointment for a contact from the calendar or contact, outside availability | Same (docs/CALENDARS.md "Booking for a contact"); clashes refused, confirmation optional |
| Views | Calendar (day / week / month) and appointment list, drag an appointment to reschedule it | Same, with filters and CSV export; drag a booking in the week or day view to another time and confirm (docs/CALENDARS.md "Calendar view and appointment list") |
| Team calendars | Round robin, collective | Round robin (by availability or equally) with lead assignment, and the team can change who a booking is with (docs/CALENDARS.md "Changing who it's with"); collective: everyone attends, a time is open when all are free (docs/CALENDARS.md "Collective calendars") |
| Pick a team member | Visitors choose the staff member | A round robin calendar can let visitors pick who they meet, or anyone available (docs/CALENDARS.md "Visitors pick who they meet") |
| Recurring appointments | Book a recurring appointment series | **Repeat** when the team books for a contact: every week, 2 weeks, 4 weeks or month, 2 to 12 bookings, all or nothing if one clashes, one confirmation, each booking its own afterwards (docs/CALENDARS.md "Repeat bookings") |
| Multiple durations | Let the invitee choose the meeting length | Same: **Other lengths visitors can pick** (up to 4 besides the calendar's own); the booking page asks how long and shows the times that fit, and the database refuses any other length (docs/CALENDARS.md "Lengths to choose from") |
| Calendar groups / service menu | Group several calendars on one booking page | **Booking menus**: one link listing up to 20 of the account's calendars in a chosen order, each card opening its own booking page, with logo, length, price and description, embeddable (docs/CALENDARS.md "Booking menus") |
| Block off time | Block a calendar or a user's time so it can't be booked | Same: **Block off time** on the Calendar tab, for a team member (every calendar they're on) or one calendar, a time range or whole days; booking pages leave it out like connected-calendar busy times, team calendars book someone else, the team can still book over it (docs/CALENDARS.md "Blocking off time") |
| Daily booking limit | Maximum bookings per day on a calendar | Same: **Most bookings a day** (1 to 100) per calendar; full days leave the booking page and the database refuses more from visitors, while the team can still book over it (docs/CALENDARS.md "Most bookings a day") |
| Calendar colours | Event colour per calendar in the calendar view | Same: **Colour in the Calendar view** per calendar (12 colours, any other, or automatic), used when the view is coloured by calendar, also over MCP (docs/CALENDARS.md "Calendar colours") |
| Meeting invite title | Custom title for the calendar event, with contact fields | Same: **Event title in connected calendars** per calendar with contact and calendar fields, used for the Google or Outlook event and the Zoom meeting, also over MCP (docs/CALENDARS.md "Event title") |
| Buffers | Pre- and post-buffer time around appointments | Same: **Gap before each appointment** and **Gap after each appointment** (0 to 240 minutes each), checked on the booking page and again by the database, for team calendars too (docs/CALENDARS.md "Gaps before and after") |
| Look busy | Hide a share of open slots so the calendar looks busy | Same: **Look busy** (0 to 50 %) hides that share of each day's open times, always the same ones, at least one left; display only (docs/CALENDARS.md "Look busy") |

## Documents, estimates and invoices

| | GoHighLevel | ASR All-in-One |
| --- | --- | --- |
| Document types | Proposals, estimates, contracts, invoices | Same, each converting to the next with its lines and client (docs/DOCUMENTS.md) |
| E-signature | Signature and initials fields | A drawn signature with the signer's name, time and IP when accepting; contracts always need one |
| Documents AI writer | Content AI in Documents & Contracts | **Write with AI** / **Improve with AI** under a proposal's or contract's text, from a one-line description, the client, the lines and the brand kit, on the client's own AI key; placeholders instead of invented facts (docs/DOCUMENTS.md "Write with AI") |
| Fillable fields | Text, date, initials and checkbox fields the recipient fills in | Same: up to 20 fields for the client (short / long answer, date, number, initials, box to tick), required or not, filled when they accept or sign and shown on the document (docs/DOCUMENTS.md "Fields for the client") |
| Client portal billing | Clients see their invoices, estimates and contracts in the client portal | Same: the portal's My account lists everything sent to the contact with what's left to pay, due / overdue dates and what's waiting on them, opening each on its signed link (docs/DOCUMENTS.md "In the client portal") |
| Multiple signers | More signers per document, countersigning | Up to 5 more contacts sign on their own links, and the business can countersign in the app; the document is signed once everyone has, and locked once anyone has (docs/DOCUMENTS.md "More signers and countersigning") |
| Document reminders | Automatic reminders to sign or accept | Every 1 to 14 days, up to 1 to 5 per person, to the client and each other signer on their own link, until they answer; off until the account turns them on (docs/DOCUMENTS.md "Reminders to sign") |
| Line prices | Products with per-line overrides | Same; prices before GST, the product's price unchanged |
| Optional items | Optional line items and quantities the client can change | Same on proposals and estimates: optional lines (ticked or not to start) and quantities the client picks up to a maximum, with a live total; what they pick becomes the lines when they accept (docs/DOCUMENTS.md "Optional items and quantities") |
| Tax | Tax rates | GST bills (CGST + SGST or IGST by place of supply, GSTINs, HSN/SAC) or non-GST bills |
| Numbering | Prefix and next number | Per type, with separate GST and non-GST invoice series, manual numbers with a duplicate check |
| Payment | Online payment, record manual payments | Bank details and UPI on the document, record bank / UPI / cash / cheque payments, a Razorpay payment link per document that marks it paid and emails the paid invoice, recurring estimates: a Razorpay subscription with a paid invoice per charge, and invoices paid in parts with an optional payment schedule (advance / balance, each part paid online in turn) |
| Reminders | Automatic invoice reminders before / after the due date | Payment reminders by email on the days the account picks (7 days before to 30 days after), per invoice on or off, for the next part of a schedule too; an Overdue badge (docs/DOCUMENTS.md "Payment reminders") |
| Client details | Typed in | Prefilled from the contact and company; a hosted form asks the client for them |
| Templates | Document templates | Save any document as a template (lines, text, settings, due days and schedule as days after its date), start new ones from it with merge fields filled for the contact, edit or replace them (docs/DOCUMENTS.md "Templates") |
| Recurring | Recurring invoices | An invoice template sent to a client every 1 to 12 weeks, months or years from a first date, optionally stopping after a number of invoices, made by the jobs tick and emailed automatically or left as drafts, pause / resume, paused with the reason when one can't be made (docs/DOCUMENTS.md "Recurring invoices") |

## Sites

| | GoHighLevel | ASR All-in-One |
| --- | --- | --- |
| URL redirects | Domain redirects (301 / 302) from a path to a page or URL | Same per connected domain, the visitor's query string kept; a live page at the address wins (docs/FUNNELS.md "Sitemap, robots.txt and redirects") |
| Sitemap and robots.txt | Generated sitemap, editable robots.txt | Same: `/sitemap.xml` lists every published page, `/robots.txt` is the domain's own text or "allow all", with the sitemap line added |
| Page SEO | Title, description, social image, "hide from search engines" per page | Same: share image for WhatsApp / Facebook / LinkedIn previews and a noindex switch that also leaves the page out of the sitemap (docs/FUNNELS.md "Site settings") |
| Favicon and 404 page | Favicon and a custom 404 page per site | Per connected domain: an https favicon on every page, and one of the account's pages shown at missing addresses, still answering 404 |
| Page version history | Page revisions: see and restore earlier versions of a funnel or website page | Same for every page (sections or HTML): the draft before edits (one every 10 minutes at most), every published copy and the draft before a restore, newest 50 kept; **More → Version history** → Restore puts one back into the draft (undoable); **What changed** lists the parts added, removed, moved and changed (with the words before and after) between any two versions, the live page or the draft; also from the MCP connector (docs/FUNNELS.md "Version history") |
| Copy sections between pages | Copy a section and paste it into another page | **Copy to another page** on a section in the page editor: into another section page's draft, at the top or the end; `copy_section` over MCP (docs/FUNNELS.md "Copying a section to another page") |
| Image gallery and logos | Gallery and logo-strip page elements | Gallery section (pictures in a grid with captions) and Logos section (a grey row of logos, the name when there is no picture) in the page editor (docs/FUNNELS.md "Gallery, logos, map, header menu and footer sections") |
| Navigation menu and footer | Menu and footer elements on website pages | Header menu section (logo or name, up to 8 links, a button, sticky by default, a menu button on phones) and Footer section (tagline, contact lines, links, "©" line) (same section of docs/FUNNELS.md) |
| Undo, redo and mobile view | Undo / redo and a desktop / mobile switch in the builder | Page editor: Undo and Redo buttons and Ctrl+Z / Ctrl+Shift+Z (typing in one field is one step, up to 100 steps per visit), and **Phone preview**, the saved draft in a 390 px frame (docs/FUNNELS.md "Undo and redo, phone preview") |
| Global sections | Save a section as global; edits apply on every page that uses it | Same: **Make global** on a section, add it to other pages from Add section, change it on any page (drafts at once, live pages on publish), **Detach**, rename and delete (pages keep their copies) (docs/FUNNELS.md "Global sections") |
| Pop-up timing | Pop-ups that open after a delay, on scroll or on exit intent, with how often | Same for the page's pop-up form: after N seconds, after scrolling N%, or on exit intent (computers); once per visit, once a week or every view; never again after it was sent (docs/FUNNELS.md "Pop-up triggers") |
| Announcement bar | A sticky top bar with a message, countdown and button | "Announcement bar" page section: one line, optional one-line countdown (hidden once over), optional button, sticky by default; can be a global section (docs/FUNNELS.md "Announcement bar") |
| Evergreen countdown | Countdown timers that start for each visitor | Countdown section and announcement bar: "A set time from each visitor's first visit" (1 minute to 30 days), kept in their browser; or a fixed date and time; when time is up: show a message, hide the section or go to another page (docs/FUNNELS.md "Evergreen countdowns") |
| Image feature | A picture beside text, bullets and a button | "Image and text" page section: picture left or right, heading, paragraph, up to 8 ticked lines, optional button; the AI builder can write it (docs/FUNNELS.md "Image and text section") |
| Device visibility | Hide an element on mobile or desktop | Every page section: **Show on** phones and computers, phones only or computers only; marked in the editor (docs/FUNNELS.md "Show on phones or computers") |
| Section backgrounds | A background colour per section | Every page section: **Background** (page, light brand tint, brand colour, dark, white); text, buttons, header and matching forms follow it (docs/FUNNELS.md "Section backgrounds") |
| Progress bar and audio | Progress bar and audio player elements | "Progress bar" section (text and a bar filled 0 to 100%) and "Audio" section (a player for an https audio file link) (docs/FUNNELS.md "Progress bar and audio sections") |
| Process, team and social icons | Steps, team and social icon elements | Steps section ("How it works", numbered), Team section (photo, name, role, bio) and Social links section (up to 8 networks as coloured buttons) (docs/FUNNELS.md "Steps, team and social links sections") |
| Map | Google Maps element | Map section: the address on Google Maps (public embed, no key) with a "Get directions" link (same section of docs/FUNNELS.md) |
| Page fonts | Typography: Google fonts for headings and text | **Google fonts** in the page editor: any Google font for headings and for text, buttons and matching forms; Modern / Classic when empty; MCP `set_page_fonts` (docs/FUNNELS.md "Page fonts") |
| Funnel look | Funnel-wide colours and fonts | **Funnel look** on the funnel Overview: brand colour, light/dark and Google fonts applied to every section page at once; MCP `set_funnel_look` (docs/FUNNELS.md "Funnel look") |
| Tabs, image slider and divider | Tabs, image carousel/slider and divider elements | Tabs section (up to 6, keyboard friendly; the AI builder can write it), Image slider section (arrows, dots, optional autoplay that pauses on hover) and Divider / space section (line, dots or space; three sizes) (docs/FUNNELS.md "Tabs, image slider and dividers") |
| Order confirmation | Order confirmation element on thank-you pages (products, bump, upsells, total) | Same: "Order confirmation" page section with the product, order bump, upsells and downsells, coupon, GST and total of the order just paid (subscriptions: how it renews); greets by first name; a sample in the editor, nothing for visitors who didn't pay (docs/FUNNELS.md "Order confirmation") |

## Everyday tools

| | GoHighLevel | ASR All-in-One |
| --- | --- | --- |
| Clone / duplicate | Clone funnels, workflows, forms, campaigns, email templates, courses, products and pages | Same: **Duplicate** on automations (as a draft, own webhook URL), forms (own link), broadcasts (a draft, even from a sent one), email templates, courses (a draft with every module and lesson), products, pages (a draft at its own address) and whole funnels (a draft with its own pages, forms, automations, pipeline and webinar, all re-linked) (docs/DUPLICATE.md) |
| Folders | Folders and subfolders for workflows | Nested folders like GHL (5 levels): breadcrumbs, counts, new folder / workflow inside the open folder, rename, move, delete (contents move up), **Move**, tick several (or select all) and **Move to…** any folder or subfolder, or drag and drop, search across folders; MCP `list_workflow_folders`, `create_workflow_folder`, `update_workflow_folder`, `delete_workflow_folder`, `move_workflows_to_folder` (docs/AUTOMATIONS-MCP.md "Folders") |
| Recurring tasks | Tasks that repeat daily, weekly, monthly or yearly | Same: a task's **Repeat** (every day, week, 2 weeks, month, 3 or 6 months, year; any "every N days / weeks / months / years" through the AI connector). Marking it done adds the next one, due that much later at the same time in the account's time zone (docs/CONTACTS.md "Recurring tasks") |
| AI quiz questions | Generate quiz questions with AI | Same: **Write questions with AI** in a lesson's quiz writes 5 multiple-choice questions from the lesson's title and notes with the account's own AI key, added for the person to check (docs/COURSES.md "Quizzes") |
| Client portal purchases | Client portal: the customer's invoices and payment history | Same in the member portal's My account: **Purchases** lists their paid orders (amount, refunds, instalment number) with links to the GST invoice and credit notes (docs/PAYMENTS.md "Member portal purchases") |
| Course assignments | Memberships assignments: students hand in work, the team reviews it | Same for written answers: a lesson's **Assignment**, handed in from the portal; the course's Assignments tab approves or asks for changes with feedback; "must be approved" completes the lesson only on approval; the bell tells the student; with **Students can attach files**, up to 3 files (PDF, Word, Excel, PowerPoint or photos, 10 MB each) the team downloads from the tab; reviewers get an alert (bell, push, email) when an answer comes in, and automations start from "Assignment handed in" or "Assignment reviewed" (docs/COURSES.md "Assignments") |
| Free preview lessons | Memberships: lessons marked "free preview" can be watched before buying | Same: tick **Free preview** on a lesson; a signed-in contact without the course sees those lessons under **Watch free** on the locked course page (video, notes, files; no quiz, assignment or progress) (docs/COURSES.md "Free preview") |
| Complete with the video | Memberships: mark a lesson complete when its video ends | Same per course: **Lessons with a video** completes the lesson when a YouTube video or video file ends, or shows Mark as complete only after it ends (docs/COURSES.md "Completing with the video") |
| Resume videos | Memberships: a lesson video picks up where the student left off | Same for YouTube videos and video files in lessons: the place is saved every 15 seconds and the lesson says where it picks up (docs/COURSES.md "Picking up where they left off") |
| Drip by date, lessons in order | Memberships: drip content after X days or on a date; lock lessons until the previous one is complete | Same: a module opens days after enrolling or on a date (midnight in the account's time zone); course setting **Lessons in order** opens each lesson once the ones before are complete, required quizzes and assignments included (docs/COURSES.md "Drip and lessons in order") |
| Course analytics | Per course: enrolled, started, completed, progress per lesson | Same on the course's Progress tab: students, started, finished, average progress, and how many finished each lesson in order (docs/COURSES.md "Progress") |
| Course AI builder | Memberships: describe a course and AI drafts the outline | **Build with AI** on Courses: a sentence becomes a draft course with modules, lessons and lesson notes (goal, talking points, an action), on the client's own AI key; add videos and publish (docs/COURSES.md "Build with AI") |
| Unlock courses by level | Communities: a course unlocks when a member reaches a level | Same: a course's "Unlock at a community level" (2-9); members at that level open it themselves, free, from the portal, and it can still be sold (docs/COURSES.md "Unlock at a level") |
| Contact record: payments and memberships | Transactions and course / community access on the contact | Same: **Payments** (orders, subscriptions, total spent) and **Courses and communities** cards on the contact's page, with give / remove access from there (docs/CONTACTS.md "Payments and access") |
| Pause subscription | Pause and resume a customer's recurring payments | Same: **Pause** / **Resume** on a subscription (Razorpay and Stripe), access kept, nothing charged while paused, provider-side pauses followed by webhook, left out of MRR (docs/PAYMENTS.md "Pausing") |
| Failed recurring payments (dunning) | Failed-payment emails and access rules | Same, automatic: a failed instalment or renewal pauses the course and community it gave, emails the buyer a **Pay now** link to the provider's page, and gives the access back once it's paid; each failure is on the contact's Payments card and in MCP `list_payment_failures` / `send_payment_retry_link` (docs/PAYMENTS.md "When a recurring payment fails") |
| Reviews widget | Show reviews on your website with an embeddable widget | Same for reviews from the rating link: customers allow their words to be shown, the team picks them, and `/reviews/<account>` with an iframe embed code, or a **Reviews** page section, shows them (docs/REPUTATION.md "Reviews widget"). Google reviews themselves need Google's API approval |
| Community polls | Polls in community posts | Same on team posts: 2 to 6 answers, members vote (and change or take back their vote) in the portal and see the results; the team sees the counts and closes the poll (docs/COMMUNITY.md "Polls") |
| Recurring community events | Events that repeat daily, weekly or monthly | Same: **Repeats** every day, every weekday, every week, every 2 weeks or every month, until a day or for good, on the account's clock; **Skip** single dates; each date on the portal's Calendar, reminders before each, **Add to calendar** adds the series (docs/COMMUNITY.md "Repeating events") |
| Community event reminders | Email reminders before community events | Same: per event, "A day before" and / or "An hour before", from the client's own email to members who haven't turned announcement emails off; moved events remind again (docs/COMMUNITY.md "Event reminders") |
| Product inventory | Track a product's quantity; out of stock stops sales | Same: a product's **Limited stock** (seats, copies) with an optional "Only N left" on the checkout; sold out stops checkouts, drops the order bump and skips the upsell; refunds free a place (docs/PAYMENTS.md "Limited stock") |
| Community chat | Members message each other privately in the community | Same, off until the team turns it on: a Chats tab and Message buttons on Members; private to the two members (the team can't read them), block, limits, and "X sent you a message" emails without the text (docs/COMMUNITY.md "Member chat") |
| Scheduled community posts | Schedule a community post for later | Same for team posts: **Post later** with a date and time on the account's clock; the jobs tick posts it (title, image, poll); Move, Post now and Delete from the Feed; waits while Community is locked (docs/COMMUNITY.md "Scheduled posts") |
| Community post approval | Require admin approval before members' posts appear | Same, per community or group: **Check members' posts before they go up**; members see their own waiting posts; admins and moderators approve (it goes up dated then) or decline (docs/COMMUNITY.md "Post approval") |
| Edit community posts and comments | Members edit their own posts and comments | Same in the member portal: **Edit my post** (title and text) and **Edit** on their comments, shown as **Edited** afterwards; off in spaces that check members' posts first (docs/COMMUNITY.md "Editing your posts and comments") |
| Like community comments | Members like comments, not just posts | Same in the member portal: a heart under each comment with its like count; a like on your comment is a leaderboard point, like one on your post (docs/COMMUNITY.md "Likes on comments") |
| Reply to community comments | Threaded replies under a comment | Same in the member portal and on the team's post page: **Reply** under each comment, replies indented under it (one level, `@Name` for a reply to a reply); the comment's author gets the reply email and a bell notification (docs/COMMUNITY.md "Replies to comments") |
| Follow community posts | Follow a post to hear about new comments | Same in the member portal: **Follow** / **Unfollow** under a post, and commenting follows it; the bell shows one line per post with how many new comments (docs/COMMUNITY.md "Following posts") |
| Join requests and membership questions | Members request to join a private group and answer questions; admins approve | Same for groups without a course: **Any member can ask; you approve** with up to 3 questions, or **join with one click**; requests with answers on the group's Members tab (docs/COMMUNITY.md "Joining groups") |
| Links and videos in community posts | Clickable links in posts and comments; video links embed in the post | Same in the member portal and the team's views: addresses in posts, comments, lesson comments, member chat and event descriptions open in a new tab; the first YouTube, Vimeo, Loom or Bunny link in a post plays under it, with a thumbnail and play button in the feed (docs/COMMUNITY.md "Links and videos in posts") |
| Payment gateways | Stripe, PayPal, Authorize.net, NMI and others (one integration each) | Razorpay and Stripe for everything; **PayU, Cashfree and Instamojo** (the client's own account, Test or Live) for one-time payments: product checkout (funnels, order forms, courses), order bumps, upsells / downsells and documents paid online. Subscriptions and instalments stay Razorpay / Stripe (docs/PAYMENTS.md "PayU, Cashfree and Instamojo") |
| Page view trigger | Funnel / website page view starts a workflow | Same: the **Visited a page** trigger (one page or any page) for contacts we know from an earlier form, booking or order in that browser, once a day per page (docs/AUTOMATIONS-MCP.md "Visited a page") |
| Workflow recipes | Ready-made workflow recipes to start from | Same: **Start from** a recipe in the New workflow dialog (8 recipes: new lead, reviews, after purchase, abandoned checkout, no-show, failed payment, course completed, sales page visit), filled in as a draft to edit (docs/AUTOMATIONS-MCP.md "Recipes") |
| Workflow version history | See earlier versions of a workflow and restore one | Same: **History** in the builder lists the versions earlier saves replaced (newest 50: name, trigger, steps, who and when) and **Restore** puts one back, itself undoable; MCP `list_workflow_versions` / `restore_workflow_version` (docs/AUTOMATIONS-MCP.md "Version history") |
| Test workflow | Run a workflow on a test contact, skipping waits | Same: **Test** in the builder runs it as saved for a contact you pick, even as a draft or paused, with the waits skipped and every step really done; MCP `test_workflow` (docs/AUTOMATIONS-MCP.md "Test run") |
| Manual actions | Workflow "Manual action" (call / SMS) steps: a queue the team works through; the workflow waits until each is completed or skipped | Same for calls, WhatsApp messages, emails and anything else: the **Manual action** step (given to the owner, a teammate or anyone) waits in **Contacts → Manual actions** with Call / WhatsApp / Email / Conversation buttons; **Mark done** or **Skip** with a note and the run carries on at once; MCP `list_manual_actions` / `finish_manual_action` (docs/AUTOMATIONS-MCP.md "Manual actions") |
| Workflow AI builder | Describe an automation; AI builds the workflow | **Build with AI** on the Automations page: the account's own AI writes the trigger, steps and exit goals from a description using the account's forms, calendars, products, courses and pipelines; checked like MCP `create_workflow` and saved as a draft (docs/AUTOMATIONS-MCP.md "Build with AI") |

## Funnel and checkout extras (items 105-121)

Arhaan's decision, 8 Dec 2026: everything in 105-121 stays in scope except three items, which are **skipped by Arhaan** and
won't be built (their PRs were closed).

| # | GoHighLevel | ASR All-in-One |
| --- | --- | --- |
| 114 | Order form: a product's checkout inside a funnel page | In scope: **Order form** page section (PR #461) |
| 115 | Product catalog / store | **Skipped by Arhaan** (8 Dec 2026) |
| 116 | Digital downloads delivered after purchase | **Skipped by Arhaan** (8 Dec 2026); course and community access cover digital delivery |
| 117 | Quantity on the order form | In scope: buyers pick how many of a one-time product (PR #493) |
| 118 | Shipping address on the order form | **Skipped by Arhaan** (8 Dec 2026) |
| 119 | Pay in full or in instalments on one checkout | In scope, approved: two prices per product, the buyer picks (PR #455). A failed instalment or renewal pauses access until it's paid, with a pay link by email (docs/PAYMENTS.md) |

## Reporting

| | GoHighLevel | ASR All-in-One |
| --- | --- | --- |
| Dashboard | Home dashboard with widgets (tasks, appointments, conversations, opportunities, key numbers), customisable | Same: the account opens on its Dashboard; widgets follow the person's modules and row-level security, and each person shows, hides and reorders them (docs/REPORTING.md "Dashboard") |
| Attribution report | Leads, sales and revenue by source, first or last attribution | Same: new leads, paid sales and revenue and won deals by first or last touch, grouped by source, source / medium, campaign or ad, for 7, 30 or 90 days, with CSV export (docs/REPORTING.md "Attribution") |
| Deal outcomes | Won / lost / abandoned counts and lost reasons | Deals closed in the range (won, lost, abandoned) and the top reasons deals were lost, same reasons typed differently counted once (docs/REPORTING.md "Deals closed") |
| Appointment report | Booked, confirmed, showed, no-show and cancelled by calendar and user, by appointment date or date added | Same: upcoming, not marked yet, showed, no-show and cancelled with show and cancel rates, by calendar, team member or where it was booked from, by appointment date or date booked, with CSV export (docs/REPORTING.md "Appointments") |
| Conversation report | Messages by channel and user, response times | Received / sent, reply rate and median first reply by channel or sender (team member, AI, automations, broadcasts), CSV, MCP (docs/REPORTING.md "Conversations") |
| Copy funnel to another account | Share or copy a funnel into another sub-account | **Copy to account** on a funnel: a draft copy, with its own pages, forms, automations, pipeline and webinar, in another client account of the agency; `copy_funnel_to_account` over MCP (docs/FUNNELS.md "Copying a funnel to another client account") |
| Team report | Agent reporting: each user's calls, messages, appointments and deals | Same without calls (no phone system): per team member messages sent, first replies and median reply time, appointments and show rate, deals won (value) and lost, tasks done and overdue, CSV, MCP `get_team_report` (docs/REPORTING.md "Team") |
| Email report | Sent, delivered, opened, clicked, bounced and unsubscribed across all emails, by date range | Same for 7, 30 or 90 days: by source (inbox, AI, automations, broadcasts), by email (subject and automation) or by day, open and click rates, a sent-per-day chart and CSV; MCP `get_email_report` (docs/REPORTING.md "Emails") |
| Funnel stats | Page views, unique views, opt-ins, opt-in rate and sales per funnel step, by date range | Same on each funnel's Stats tab for 7, 30 or 90 days: views and unique visitors from the published pages, opt-ins made on the page, sales by its visitors and revenue after refunds; checkout steps count the product's paid orders (docs/FUNNELS.md "Stats") |
| Funnel sales | A funnel's Sales tab lists its transactions | Same: the funnel's **Orders** on its Sales tab for 7, 30 or 90 days: its products' orders, orders by people who opened its pages first, and upsells / downsells, with buyer, amount after refunds, the step, and the campaign and ad the buyer came from; totals, CSV and MCP `list_funnel_sales` (docs/FUNNELS.md "Sales") |
| Funnel builder | Build a funnel step by step (opt-in, sales, order form, upsell, thank-you…), reorder, clone and delete steps, start from a template or blank | Same: templates per funnel type (webinars, VSL, call booking, CAM, lead magnet, **Lead generation**), or **Start from scratch** with no steps; add pages by type (blank, a starter layout or a copy of a page), drag to reorder, duplicate, rename and remove steps, also over MCP (docs/FUNNELS.md "Editing the steps", "Starter templates") |
| Custom reports | Build reports from contacts, opportunities, appointments and payments: metric, group by, chart, filters, date range; save and share | Same for contacts, deals, appointments and payments: how many or value, by day / week / month or by source, owner, tag, pipeline, stage, status, calendar, team member, product or provider; filters, bar / table / number, 7 days to 12 months, saved for the team, CSV, counted under the viewer's access (docs/REPORTING.md "Custom reports"). No scheduled report emails yet |
| Report PDFs | Download a report as PDF | **Print or save as PDF** on every report: the report alone, without the app's menu, in the chosen date range (docs/REPORTING.md "Print or save as PDF") |
| Paid VSL funnel | Order form → paid video → calendar, built by hand from steps | A ready funnel type: pop-up form → ₹99 payment → locked watch page (no skipping, watch time counted on the server) → "Book your call" after the set minutes → booking with qualifying questions, with its pipeline, abandoned-payment follow-up and MCP tools (docs/FUNNELS.md "Paid VSL call booking") |

## Social planner

| | GoHighLevel | ASR All-in-One |
| --- | --- | --- |
| Bulk scheduling (CSV) | Upload a CSV of posts with dates and times; review, then schedule | Same for Facebook Pages and Instagram: up to 100 posts per file (date, time, text, first comment, pictures or videos from the media library), added as drafts, sent for approval or scheduled in the account's time zone; rows with problems are listed by row number and the rest are added (docs/SOCIAL.md "Bulk upload (CSV)") |
| Content AI in the planner | Write or rewrite a post with AI in the composer | **Write with AI** / **Rewrite with AI** under the post text: platform-aware hashtags, brand kit voice and facts, the account's own AI key (docs/SOCIAL.md "Write with AI") |
| RSS feeds | Turn a blog or YouTube feed into posts: review, send for approval or post at set times | Same: **RSS feeds** in the planner (RSS or Atom): new items become drafts, posts sent for approval, or scheduled as found or one a day at a time; post text with `{{title}}`, `{{link}}`, `{{summary}}`; Facebook Pages (Instagram: drafts, it needs a picture) (docs/SOCIAL.md "RSS feeds") |
| Facebook lead forms | "Facebook lead form submitted" trigger; leads become contacts with their answers | Same, behind `SOCIAL_META_LEADS=1` until Meta approves `leads_retrieval` and `pages_manage_ads`: each lead is matched by email / phone or added, answers fill contact fields with the same key and go in a note, repeat deliveries are ignored, and the trigger can be narrowed to a Page and forms (docs/SOCIAL.md "Lead forms") |

## Agency white-label

| | GoHighLevel | ASR All-in-One |
| --- | --- | --- |
| Prospecting | Audit a prospect's website and send a branded report (SEO, listings, ads, reviews) | Website audit from the agency's Prospecting page: 25 checks across being found on Google, turning visitors into leads, ad tracking and trust, each miss with how to fix it, a score per area, saved for the team, printable or saved as PDF (docs/PROSPECTING.md). No paid listings or ads-spend data |
| Custom menu links | Links in sub-account menus, per account or all, opened in a new tab or inside the app | Same, with `{{account.id}}` / `{{account.name}}` in the link and up / down ordering (docs/HIERARCHY.md "Custom menu links") |
| Snapshots | Save an account's setup; load it into a new or existing sub-account | Templates: same, loading into new accounts (or by plan) and into existing ones as drafts, nothing in the account changed (docs/HIERARCHY.md "Templates"). Push updates: refresh a template from its account, then push it to accounts made from it; copies the account changed, switched-on automations and published funnels are left alone (docs/HIERARCHY.md "Pushing updates"). Share links: send a template to another agency, which imports a copy without secrets (docs/HIERARCHY.md "Share links") |
