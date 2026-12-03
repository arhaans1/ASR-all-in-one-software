# Roadmap

Five phases; each ends with a real client using it end to end before the next starts.

1. **Foundation and CRM** — done when ASR's own clients use it instead of the current app.
2. **Funnels (AI page builder), calendars and payments** — done when a client funnel is
   published and takes bookings and payments end to end.
3. **Conversations and automations** — done when a new lead gets the full follow-up sequence
   with no manual steps.
4. **Courses and community** — done when a CAM client's course and community run fully on
   the platform.
5. **Webinars and extras** — done when a webinar funnel runs from ad to live room to sale.

## Phase 1 checklist

### Done
- [x] Monorepo (Turborepo + pnpm), shared TypeScript config, CI
- [x] Tenancy model: agencies → sub-accounts → users, roles, per-module permissions
- [x] Row-level security on every table, with automated isolation tests
- [x] Audit log written by database triggers
- [x] Sign-in / sign-up with Supabase Auth, session refresh, sign-out
- [x] Agency onboarding, workspace chooser, sub-account creation (with a starter pipeline)
- [x] Menus built from permissions; hidden modules return 404
- [x] Contacts: create, edit, delete, tags, search, duplicate-email check, notes timeline
- [x] Opportunities: pipeline board, add deals, move between stages, mark won/lost
- [x] Supabase + Vercel set up, migrations applied, first deploy (Singapore)
- [x] Super admin: see every agency, create agencies with an owner invite
- [x] Invitation links for the agency team and client teams; roles and module access; remove people
- [x] Agency settings: name, brand colour (readability-checked) and logo, shown across the agency and its client accounts
- [x] Modern design system and app shell (sidebar, workspace switcher, dialogs, side panels, toasts, dark mode, mobile menu)
- [x] Contacts: custom fields (text, number, date, dropdown, yes/no, link); CSV import with column matching, duplicate handling and problem report; CSV export; tag filter; bulk tag/untag/delete
- [x] GoHighLevel parity for fields: 12 custom field types (incl. multi-line, phone, email, money, multi-select, radio), deal (opportunity) fields, groups (Fields | Groups settings, contact sections, system groups), placeholders; custom values with {{…}} merge tags, fallbacks and a message preview
- [x] Pipeline editor: multiple pipelines; add, rename, reorder (drag or keyboard) and delete stages; drag-and-drop deals; deal side panel; won/lost/abandoned views
- [x] Plans and usage: Free / Starter / Pro / Unlimited limits on client accounts, team seats (incl. pending invites) and contacts, enforced on create/import/invite; monthly meters for email, SMS, WhatsApp and AI; "Plan & usage" page; super admin sets each agency's plan
- [x] Activity: readable audit history for the agency, each client account (managers) and each contact

### Next
- [x] Custom app domain per agency (app.youragency.com) with its own login page: set in Agency settings (owners), DNS records shown, automatic HTTPS through the Vercel API when `VERCEL_API_TOKEN` is set, sign-in page with the agency's name, logo and colour, invitations link there once live
- [ ] Sentry error tracking

### Phase 2 (in progress, in this order)
- [x] AI page builder: clients add their own Claude / ChatGPT / Grok key (encrypted); AI writes whole pages and single sections from a description; click-to-edit text; reorder, duplicate, rewrite sections; links/images/items panel; colours and fonts; publish to a public link
- [x] MCP server (`/api/mcp`): clients connect Claude, ChatGPT, Grok or any MCP app with a private link from AI settings; tools to read the brand kit and create, edit and publish pages; revocable keys that act as their creator
- [x] Website (HTML) pages: AI apps build whole HTML pages through MCP (`create_website_page`, `update_website_page`, `publish_page`, `unpublish_page`), or people paste HTML; viewed, edited (code and live preview), published and unpublished under Pages. Served as written in a CSP sandbox (scripts can't reach the app's cookies). Their forms (`action="{{form_action}}"`) create or update the contact, add a note and a deal at "New Lead" in an auto-made "Website Leads" pipeline, and start "Website form submitted" automations. See docs/FUNNELS.md
- [x] Custom domains for client pages: add a domain, home page at the root, other pages at /slug, DNS instructions (apex vs subdomain, incl. .co.in), status checks; optional automatic HTTPS via the Vercel API (needs `VERCEL_API_TOKEN`); background re-checks every 5 minutes while waiting for DNS (a domain missing from the project is added again), daily once connected; `scripts/domain-check.sh` checks a live domain end to end
- [x] Forms: builder (contact fields, contact custom fields, questions, consent, hidden UTM fields, headings), show-if rules, tags, thank-you message or redirect; hosted link, iframe embed and a Form section in pages; submissions create/update the contact (with a note) and are listed per form; spam trap and rate limit
- [x] Forms: disqualify rules (an answer tags the lead, shows a different message or page, and calendars can refuse bookings from tagged contacts)
- [x] Forms: multi-step ("New step" breaks with titles, a progress bar, Back / Next that checks each step's required fields) and team notifications (each new response emailed to the team members the form names, through platform email; only people who can work in that client account)
- [x] Forms: lead validation (per-form toggle, on for new forms): emails checked for syntax, throwaway domains and mail servers (MX), mainstream providers accepted; phones must be valid (mobiles in India) and not junk; checked on blur and again on submit, Next/Submit blocked until they pass; optional per-agency ZeroBounce/NeverBounce key and a phone OTP hook (both off by default). See docs/FORMS.md
- [ ] Forms later: signature, multi-step surveys, email notifications (with SES)
- Decided: no file uploads on public forms, ever; no CAPTCHA (lead validation instead)
- [x] Calendars and booking: weekly hours per calendar (multiple ranges a day), slot length and interval, buffers, minimum notice, booking window, days off, time zones; public booking page, embed and a Booking section in pages (times shown in the visitor's time zone, "Add to Google Calendar"); bookings create/update the contact (tags, note); double-booking blocked by the database; appointments list with completed / no-show / cancel; appointments on the contact page
- [x] Google / Outlook calendar sync: admins connect a booking calendar to their Google or Microsoft account; busy times there block slots, bookings are added as events and removed when cancelled; problems shown on the calendar page; off until the OAuth app settings are added
- [x] Booking messages: per-calendar confirmation and up to three reminders by email (client's own account) and/or WhatsApp (QR number, or approved API templates), editable text with merge fields; off until the calendar turns them on
- [x] Visitor manage link: signed cancel / reschedule page (in every message and after booking), cutoff hours and on/off per calendar; moves update the Google/Outlook event, cancellations remove it; contact notes record both
- [x] Round-robin team calendars: client or agency team members with priority and their own hours; "optimize for availability" or "equal distribution"; a member is busy whenever they have a booking on any calendar; the visitor's reschedule keeps the same person when free
- [x] Your calendar: each person connects their own Google or Outlook calendar once (Account → Your calendar); it blocks their busy times on every calendar they host (round-robin members too) and gets their bookings; a one-person calendar has a chosen host
- [x] Google Meet links: calendars set to "Google Meet" get a Meet link per booking in the host's Google Calendar event, the confirmation page, the manage page and messages ({{meeting_link}}); setup and Google verification checklist in docs/GOOGLE_OAUTH.md
- [x] Two-way moves: when the host moves a booked event in their Google or Outlook calendar, the booking moves too (checked every 10 minutes for upcoming bookings; a contact note records it, reminders restart so the visitor gets the new time, a Zoom meeting follows). A move onto another booking is refused with a note; deleting the event there leaves the booking as is
- [x] Zoom links: people connect Zoom (Account → Your calendar) through Composio's managed Zoom app (free tier; consent screen names Composio); calendars set to Zoom get a meeting in the host's own Zoom per booking (moved and deleted with it); join link in messages, pages and the calendar event; only the host can start it (start link fetched fresh)
- [x] Paid bookings: a calendar can charge a one-time product; the visitor pays on the client's Razorpay or Stripe page and the time is held for 30 minutes ("Awaiting payment"), then given back if unpaid; once paid the booking is confirmed (messages, calendar event, automations, manage page). Booked without paying through the MCP connector is refused (docs/CALENDARS.md)
- [x] Client payments: clients connect their own Razorpay or Stripe (keys checked, stored encrypted, money goes straight to them); products with one-time prices; hosted checkout link; orders confirmed only by the provider (status check on return + signed webhooks, idempotent); buyers become tagged contacts with a note; orders and revenue per product
- [x] Agency billing: agency owners subscribe to Starter / Pro through ASR's Razorpay (Checkout with a signed callback back to the usage page) or Stripe (hosted checkout), plan follows signed webhooks (past due keeps the plan, cancelled drops to Free), cancel at period end; off until the PLATFORM_* settings are added
- [x] Order bumps and coupons: a tick-box on the checkout adds a second product to the same payment (its tags, course, community and "Payment received" automations follow); coupon codes (% or amount off, limited to products, max uses, end date, archive) typed at checkout or filled in from ?coupon=CODE; the price is always worked out on the server and re-checked when the order is recorded; the breakdown shows on orders and the contact note (docs/PAYMENTS.md)
- [x] Refunds from the app: full or partial, by people with payments.refund, sent with the client's own Razorpay or Stripe; optional removal of the course and community access the order gave; refunds made in the provider's dashboard recorded from signed webhooks; "Payment refunded in full" automation trigger; revenue net of refunds (docs/PAYMENTS.md)
- [x] Subscriptions and instalments for client products: charged every week, month or year until cancelled, or a set number of times, through the client's own Razorpay Subscriptions or Stripe Billing; every charge is a paid order (tags, notes, courses, refunds); cancel now or at period end; access removed when a subscription ends early; "Subscription renewed / payment failed / ended" automation triggers (docs/PAYMENTS.md)
- [x] Subscriptions: buyers cancel their own subscription from the member portal (My account, ends at period end); step-by-step Razorpay/Stripe setup help with copyable webhook URL and events on recurring products
- [x] Subscriptions: free trials (days per product, and per ASR plan with PLATFORM_PLAN_TRIALS): card or mandate set up at checkout, access straight away, first charge when the trial ends, one trial per buyer / agency, "Free trial started" automation trigger
- [x] Subscriptions: plan changes. Client products switch within a plan group (buyer from My account or the team): upgrades now with the provider charging the difference, downgrades from the next renewal; agency plans Starter ⇄ Pro the same way; "Subscription plan changed" automation trigger
- [x] SaaS mode: agencies sell client accounts on a subscription (free trial optional) or instalments from their own workspace; the first charge or trial creates the account and invites the owner; a failed payment pauses it after a grace period, a cancellation pauses it at once, a payment brings it back; pause/resume by hand; "Sell client accounts" on Plans & features
- [x] GST invoices for client accounts: GSTIN, legal name, address, HSN/SAC, rate and invoice prefix on the Business profile; per-product GST (inclusive or exclusive, HSN/SAC override); invoices PREFIX/2026-27/0001 issued when a GST order is paid (subscription charges included), printable, with a signed link for the buyer (docs/PAYMENTS.md)
- [x] GST on agency billing: buyer state and GSTIN asked at upgrade, ASR/2026-27/0001 invoices per plan payment (IGST or CGST + SGST), ASR's details in Super admin (docs/PAYMENTS.md)
- [x] Payments later: GST credit notes for refunds of invoiced orders. Issued when the refund succeeds (from the app or the provider's dashboard), numbered PREFIX/CN2627/0001, split across the invoice's lines, cancelled if the provider reverses the refund, printable, and "Issue credit note" for older refunds (docs/PAYMENTS.md)

### Phase 3 (in progress, in this order)
- [x] Conversations inbox: one thread per contact; clients connect their own email (SMTP) and WhatsApp Business (Cloud API) accounts; incoming WhatsApp via signed webhooks (new contacts created by phone), replies within the 24-hour window, delivery/read ticks, email from the contact page, internal notes; usage counted against the plan
- [x] Automations: workflows with triggers (form submitted, appointment booked, appointment no-show, appointment completed, course module completed, payment received, contact created, tag added) and steps (wait, email, WhatsApp text or approved template, add/remove tag, create deal) with merge tags; enrollments in Postgres (who is on which step, history, stop per contact); runner at /api/jobs/tick called every minute by Supabase pg_cron + pg_net (free)
- [x] Automations: a trigger can name several forms, calendars, products or webinars (none picked = any). Contacts from forms, bookings, checkouts, webinars and messages are matched by email, then by phone digits (the last 10), so "+91 98765 43210" and "098765-43210" are the same person
- [x] Email broadcasts: plain-text campaigns to everyone or to tags (with exclusions), live audience count, send now or schedule, sent in batches every minute from the client's own email account, progress and failures, cancel; signed unsubscribe link + List-Unsubscribe header in every email; unsubscribed contacts are skipped by broadcasts and automation emails
- [x] Sequences: automations end a contact's run early when they book, pay, reply or get a tag (exit goals), and "Stop if" steps check booked / paid / replied / tags mid-sequence
- [x] Built-in email (Amazon SES): default for every client account, no setup; own sending domains with Easy DKIM (DNS records with copy buttons, Verify button + background checks, status badges, custom MAIL FROM); shared alias <account>@mail.asrmediapro.com with the client's reply-to; every send tagged with the account; SES → SNS events (signature-checked) update delivery/opens/clicks, hard bounces and complaints suppress the address; daily usage per account and an agency table; marketing mail carries postal address, unsubscribe link and one-click List-Unsubscribe headers; automatic pause above 2% bounces / 0.1% complaints with an email to the agency owner; own SMTP remains an option; billing hook ready (email_usage), billing itself later
- [ ] Conversations later: inbound email, WhatsApp templates (with automations), SMS, assignment, attachments

### Phase 4 (done)
- [x] Courses: modules (drip: unlock N days after enrollment) and lessons with embedded video from the client's own YouTube / Vimeo / Bunny / Loom / Drive, notes and downloads; access manually, on payment (product → course) or by an automation step; student portal with sign-in links sent from the client's email account, progress, locked modules; student list with progress
- [x] Community: members-only spaces in the student portal with channels (team-only announcements), posts, comments, likes, pinning and moderation; members join manually, on payment (product → community) or by an automation step; members delete their own posts
- [x] Community + courses blend, C1: one main community per account (everyone with access) plus groups; every course gets its own group, and course access (payments, refunds, cancellations, automations, the team) drives group access; groups link/unlink to courses; locked groups and courses come with what to buy (docs/COMMUNITY.md)
- [x] Community + courses blend, C2: Skool-style portal tabs (Community, Groups, Learning, Profile), locked groups and courses with Pay buttons that open the checkout and come back to the portal with access
- [x] Community + courses blend, C3: Members and Leaderboard tabs, points (posts, comments, likes, lessons) and levels 1-9, member profiles (bio, link) and email settings, reply emails
- [x] Community + courses blend, C4: admin tools (which products give each group, a product's Access, announcement emails, delete from the feed and a recent-activity list)
- [ ] Community later: ~~mentions~~ (done: in-portal notifications), ~~events calendar~~ (done), ~~images on team posts~~ (done), member image uploads (needs a decision: portal members have no Supabase session for Storage)
- [x] Courses later: ~~quizzes, certificates, comments, course bundles~~ (done, docs/COURSES.md). Videos stay unlisted YouTube links through the wrapped player (no video uploads)

### Phase 5 (in progress)
- [x] Webinars: live (client's YouTube Live / Zoom) or evergreen (recording replayed at daily times, in sync per session); registration page with session picker; confirmation, 1-hour and "we're live" emails from the client's email account; room with countdown, synced video, offer button at a set minute; attendance and offer clicks tracked; automation triggers "registered" / "attended"
- [x] Reporting dashboards (client dashboard with 7/30/90-day ranges; agency side-by-side report)
- [x] Mobile: installable web app (Add to Home Screen) for the team app and for each client's student portal (own icon, no ASR branding); phone layout fixes (no sideways scrolling, no zoom on form fields)
- [x] WhatsApp QR (unofficial, Baileys): always-on worker (apps/worker, Docker; free host Oracle Cloud Always Free), QR linking under Channels, send and receive in the inbox, "Send WhatsApp (QR)" automation step. Going live needs the server set up (Arhaan) and a `wa.` DNS record
- [x] WhatsApp Cloud API templates: in-app editor, submitted to Meta, approval/rejection by webhook + Refresh; picker in inbox, automations and broadcasts (WhatsApp broadcasts)
- [x] Deal cards: choose card fields per person, created/updated dates, conversation and notes icons; light/dark mode per person
- [x] MCP connector with OAuth 2.1 (Claude, Grok, ChatGPT), 54 tools, scoped by role; OpenRouter one-click AI connect
- [ ] Native iOS/Android apps (store fees): skipped

### Webinar parity (Arhaan's priority)
- [x] Wrapped YouTube player (unlisted links; no YouTube logo, links or suggestions; no seeking in evergreen sessions) for webinars and course lessons
- [x] Evergreen (EverWebinar): weekdays, one-off dates, blackout dates, just-in-time, watch now, late-join redirect, viewer time zones, password; scripted chat (CSV import), attendee count, timed offers (countdown, spots), polls, handouts, announcements; questions answered from the dashboard; replays; reminders (confirmation, 24 h, 1 h, 15 min, live, replay for attended/missed); analytics (show-up, watch time, drop-off, offers, polls); Zoom-style room
- [x] Live (WebinarJam): host console (go live/end, push offers/polls/handouts, banner, pin/highlight/hide chat, Q&A with private answers, mute, live count) on a YouTube Live stream; realtime updates; replica replay and "make an evergreen copy"; Connect YouTube (creates the unlisted ultra-low-latency stream, RTMP + key, live/complete from the console) — off until `YOUTUBE_OAUTH_ENABLED=true` (the YouTube scope is a later, separate Google verification; docs/GOOGLE_OAUTH.md)
- [x] Webinar analytics and reminders: editable reminder emails (on/off, wording, merge fields), "missed a webinar" and "clicked a webinar offer" automation triggers, funnel, per-session numbers, live chat counts, registrants CSV
- [x] Funnel pipelines follow payments and bookings: free webinar adds "L1 purchased" and "Call booked", paid webinar "Call booked", lead magnet's "Call booked" and "Won" are wired; these move only deals already in the funnel's pipeline. Every funnel type can pick its product and booking calendar, and changing them re-points the automations
- [x] Tracked webinar join link (/w/join/<webinar>): live webinars can be held on Zoom, Google Meet or another platform. People with their signed link (or who joined before on that device) are marked as attended ("Attended a webinar" automations) and sent straight to the outside link; anyone else types their email and, if new, becomes a contact and attendee. Joining runs in the browser, so link previews and mail scanners don't count. Free and paid webinar funnels with a Zoom or Meet room now get a linked webinar too, so registrations, attendance and no-shows drive the follow-ups instead of hand-added tags
- [x] Webinar watch time (our own webinar page: YouTube Live and recorded/evergreen sessions). The room counts seconds only while the video plays and the page is visible, and sends a beat about every 30 s plus on pause, end, hiding the tab and closing the page (sendBeacon). Each page load is a viewing session, so rejoins show; recordings also keep the furthest point and skips ahead. The server caps each beat by the time since the last one. An optional pitch time (else the first offer's time) gives "stayed to the pitch". The Analytics tab shows watchers, % stayed to the pitch, average % watched, rejoins, groups (under 2 min, 2-15, 15-45, over 45 before the pitch, stayed to the pitch, stayed to the end) and a per-attendee table, with a watch-time CSV. Automations: "Watched a webinar for X minutes", "Stayed to the webinar pitch" and "Left a webinar before the pitch" triggers; contacts get the fields webinar_watch_minutes and webinar_reached_pitch, and If / else can check "a number field is at least". People on a bare /w/join link type their name and email first, so watch time always belongs to a contact
- [x] WhatsApp via QR (unofficial) on a small always-on server (see Phase 5)
- [x] Revenue report per client account (Payments → Revenue report): date presets and custom range in India time, previous-period comparison, month on month, one-time vs recurring, refunds netted, GST shown, courses and subscriptions sold, per product and per sales role (L1, course, upsell, bump), MRR, trials, renewals in 30 days, expected revenue 30/60/90 days, churn and failing payments, CSV
- [x] Agency SaaS income (Agency → SaaS income): client accounts sold, MRR/ARR, paying, trial, paused and cancelled client plans, renewals, expected revenue, churn, accounts by plan, CSV; the clients Reports page has the same date picker with previous-period comparison
- [x] Platform revenue for the platform owner (/admin/revenue): agencies sold and by plan, billing revenue month on month, first payments vs renewals, MRR/ARR, active/trial/failing/cancelled agency plans, renewals, expected revenue, churn, GST collected (CGST/SGST/IGST), invoices CSV

### Very end
Move over from the current ASR app (arhaans1/ASR-Interal-Project-Management):
- [x] Projects: VSL / Webinar / CAM templates, phases with team and client tasks, due dates in business days from onboarding or the client's approval, "Pending client approval" stage, road to launch, team notes; agency-wide project list with "Managed by me"
- [x] Client onboarding view: the client signs in (client-account user with "Client onboarding"), ticks their steps with guides (agency Meta Business ID and welcome video in Settings), sees the road to launch, phases and an updates inbox with a daily 10am nudge
- [x] Meta Ads dashboards (agency's system-user token, or the client's own; read-only; free API)
- [x] Team task boards (personal, hand tasks to colleagues, project tasks assigned to you), team-only chat per client with unread counts, quick notes per client
- [x] MCP tools for projects
- ~~Import the old app's data~~: not needed (Arhaan: the app starts fresh with new accounts)

### Next, in priority order (💰 money · 🧑 Arhaan's input · 🌐 needs crm.asrmediapro.com)
0. ~~**Hierarchy, roles and permissions** (docs/HIERARCHY.md), one PR per phase: 1 catalog, system roles, memberships, `app.can`; 2 permission settings, agency custom roles, data scope; 3 plan and feature gating; 4 onboarding (manual, template, checkout); 5 log in as, support grants, audit; 6 Project Studio review rails~~ (done)
1. ~~MCP tools for projects~~ (done)
2. ~~Importer~~: dropped (the app starts fresh)
3. ~~Calendars: reminders, reschedule/cancel links, round-robin, own Google connection with Meet links, Zoom links, two-way moves~~ (done)
4. ~~Automations: if/else branches, outbound webhook action, trigger links, date-based triggers~~ (done)
5. ~~Conversations: assignment, inbound email (client's mailbox over IMAP), attachments~~ (done; WhatsApp QR files later). SMS: on hold (email + WhatsApp only for now)
6. ~~Rich HTML email builder for broadcasts and automations~~ (done: block designer; ~~templates library~~ done, docs/EMAIL-TEMPLATES.md; ~~image uploads~~ done, docs/EMAIL-TEMPLATES.md "Images")
7. Forms: ~~phone field with country picker (India default, E.164); popup forms on CTAs (plus video and countdown page sections); multi-step forms; team notifications; lead validation~~ (done). Decided: no file uploads on public forms, ever; CAPTCHA dropped (lead validation instead)
8. Funnels: funnel types with auto-created pages, forms, automations (~~free webinar; starter templates for paid webinar, long-form and VSL call booking, CAM, lead magnet~~ done, see docs/FUNNELS.md; ~~order bumps, coupons~~ done; ~~multi-step forms, no-show, call-done and module-completed triggers, saving the lead after step 1 of the two-step application~~ done; ~~upsell/downsell after checkout (one click with Stripe)~~ done, docs/PAYMENTS.md; ~~A/B tests~~ done, docs/FUNNELS.md "A/B tests")
8b. ~~**High priority (after A/B tests): custom-designed pages and forms with our features kept.** Arhaan's pages are designed in HTML with AI; keep full design freedom without losing contacts, automations, tracking or Meta events: (1) headless forms: `data-asr-form="<form id>"` on any `<form>` in an HTML page (or the forms script on an outside page) posts into one of our forms, inputs mapped by `name` to the form's fields and hidden fields, with the same lead validation and typo hint, contact matching, tags, "Form submitted" automations, tracking and Pixel + Conversions API Lead with one event id; optional steps and inline errors by attributes; (2) an embed script for built-in forms (auto-height iframe that passes the parent page's UTMs, fbclid, referrer and Meta cookies); (3) a custom code (HTML) block in section pages, sandboxed like HTML pages; (4) form theming: custom CSS per form and a one-question-per-screen layout; (5) docs/CUSTOM-PAGES.md with a copy-paste prompt for Claude Code; (6) pop-up forms from any button or link: `data-asr-popup="<form id>"` opens that form in a modal on section pages, HTML pages and outside pages (forms script), built-in or headless and multi-step, with every hidden tracking field filled from the page address and cookies (utm_source/medium/campaign/term/content, fbclid, gclid, fbc/fbp, referrer, landing page; first-touch UTMs kept across pages), keeping the redirect or thank-you, automations and Pixel + Conversions API dedup (today only one `#popup` form per section page)~~ (done, docs/CUSTOM-PAGES.md)
8a. AI CAM generators (docs/AI-GENERATORS.md), in Project Studio inside each client account: ~~PR A providers, keys, price book, usage, budget caps; PR B skill library, job queue, sales-page and image-ad copy, sales/thank-you page build into draft CAM funnel pages; PR C product mockups, LMS banners, Meta image ads, media library, vision QA, Batch; PR D budgets dashboard~~ (done). Later: ~~MCP tools to start a generator, poll it, fetch outputs and request a revision~~ (done, docs/AI-GENERATORS.md "MCP connector"); ~~nurture sequences~~ (done, docs/AI-GENERATORS.md "Nurture sequences"; ~~one-click draft automations~~ done); Drive import
9. Payments: ~~coupons, order bumps, refunds, subscriptions and instalments, GST invoices for client accounts, GST on agency billing~~ (done, docs/PAYMENTS.md)
10. ~~Contacts: smart lists, filters (tags, dates, source, owner, marketing email, custom and tracking fields), bulk actions on every matching contact, assign owner, add to automation, duplicate merge~~ (done, docs/CONTACTS.md)
11. ~~Courses: quizzes, certificates, comments, bundles~~ (done, docs/COURSES.md; videos stay unlisted YouTube)
12. Community: ~~profiles, leaderboard, reply emails, events, in-portal notifications, images on team posts, mentions~~ (done, docs/COMMUNITY.md); member image uploads wait for a decision (portal members have no Supabase session, so they can't write to Storage)
13. ~~Reputation: review requests~~ (done, docs/REPUTATION.md: private rating page, review link for everyone, private feedback); ~~automation step~~ (done: "Ask for a review"); ~~bulk requests~~ (done: "Ask for a review" on the contacts list, up to 200 at a time); later: reading Google reviews
14. ~~crm.asrmediapro.com as the main address; platform email through Resend~~ (done); Google OAuth verification (YouTube, Calendar, Meet)
15. 🧑🌐 WhatsApp QR worker go-live (Oracle signup, `wa.` DNS)
16. Sentry error tracking (built; on once the DSN is added); 🧑 visibility hierarchy (super admin / agency / sub-account) discussion
17. ~~🌐 Custom app domain per agency with white-label login~~ (done; branded auth emails per agency later)

### Later (agreed to postpone)
- [ ] Two-factor sign-in (Supabase MFA)
- [ ] Platform emails (invitations, sign-in) stay on Resend; clients' email uses SES (above)
- [ ] Built-in email later: agency-level sending domains shared by client accounts, SES tenants per account, billing from email_usage
- [ ] Paid in-browser live video (LiveKit etc.): on hold (💰)
