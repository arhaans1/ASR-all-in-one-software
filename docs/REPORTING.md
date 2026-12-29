# Reporting

The **Reporting** page of a client account (`/s/<account>/reporting`, the `reporting` module) shows the account's
numbers for the dates picked (docs/DATE-RANGES.md) in the account's time zone: goals (docs/GOALS.md), contacts, bookings,
sales and where leads came from. Everything is read as the signed-in person (row-level security), so a module the
person can't open counts as zero rather than failing.

At the top, **Ads to revenue** puts Meta's ad spend next to the account's leads, appointments, sales, revenue and won
deals, with cost per lead, cost per booking, CAC and true ROAS, for its own dates (the Meta Ads presets or Custom) and
First touch / Last touch. Spend comes from Meta's stored daily numbers (docs/META_ADS.md "Ads to revenue" and "Daily
insights"), so it shows without calling Meta.

## Print or save as PDF

Every report (the Reporting page, Attribution, Appointments, Pipeline, Conversations, Team, Emails, each custom
report, a form's Analytics and the agency's Reports page) has **Print or save as PDF** at the top. It opens the browser's print dialog, where "Save as PDF" is one of the
printers. The printed page shows the report alone: the app's menu and top bar, the button itself, the links to other
reports and a custom report's Edit / Delete buttons are left off, and the chart colours are kept. The date range
chosen at the top is printed with it.

## Dashboard

Opening a client account (`/s/<account>`) lands on its **Dashboard** (`/s/<account>/dashboard`), GHL's home screen;
it's also the first item in the menu. Someone with no modules yet still sees "Nothing here yet".

| Widget | Module | Shows |
|---|---|---|
| Your numbers (the last 30 days until other dates are picked) | Reporting | New leads, appointments booked, sales and revenue, with the change against the same number of days before |
| My tasks | Contacts | Your open tasks (assigned to you): how many, due today, overdue, and the next five by due time |
| Upcoming appointments | Calendars | The next seven days' appointments (not cancelled or waiting for payment): how many and the next six |
| Unread conversations | Conversations | Conversations with unread messages: how many and the five latest, each opening in the inbox |
| Open deals | Opportunities | Open deals and their value, per pipeline, and the deals won this calendar month |
| Newest contacts | Contacts | The five newest contacts with their source, and how many were added today |

- A widget shows only to people who can open its module, and everything is read as the signed-in person
  (row-level security), so someone who sees only their assigned contacts sees only their tasks, deals and contacts.
- **Customize** shows or hides each widget and moves it up or down. The layout is each person's own (saved in
  `user_preferences.prefs.dashboard` as `{ order, hidden }`) and is the same in every account they open; widgets
  added later appear at the end.
- Code: `packages/core/src/dashboard.ts` (`dashboardSlots`, `layoutFromSlots`, one loader per widget and `loadDashboard`), the page
  in `apps/web/src/app/s/[subAccountId]/dashboard/`.

### Speed

- **One transaction.** `loadDashboard` reads every shown widget in one transaction, its queries sent together. Each
  server instance has 3 database connections, so a transaction per widget queued behind the others.
- **Only what's shown.** "Your numbers" has its own query (`dashboardNumbers`), not the whole Reporting page's; a test
  keeps the two equal.
- **Newest contacts** and "added today" read `contacts_sub_account_created_asc_idx` (migration 1535, backwards): a plain
  `order by created_at desc` can't use an index that is `desc nulls last`, and under
  row-level security a date filter with `coalesce(<time zone>, …)` in it can't use any index, so the day's start and end are
  subqueries.
- **Kept for 30 seconds** (`apps/web/src/lib/dashboard-cache.ts`), per person, account, permissions, widgets and dates,
  in the server instance's memory only. Access is still checked on every visit. An action done in the account forgets it
  there at once; changes from elsewhere (a form, a webhook, another instance) show within 30 seconds.
  `DASHBOARD_CACHE_SECONDS` (0-60) changes it; 0 turns it off.
- **The project card, the tabs' badges and pinned reports stream in** after the widgets.
- `/s/<account>` is sent to the Dashboard by the proxy, before any page work (`apps/web/src/proxy.ts`).

## Attribution

**Reporting → Attribution report** (`/s/<account>/reporting/attribution`) answers "which ads and campaigns
brought leads, sales and won deals?".

| Column | Counts |
|---|---|
| Leads | contacts added in the range |
| Sales | paid (or later refunded) orders paid in the range, in the main currency |
| Revenue | those orders' amounts, before refunds |
| Won deals | deals marked won in the range, with a contact |
| Won value | those deals' values |

**Main currency**: the currency with the most paid revenue in the range (INR when there is none). Orders in other
currencies aren't counted.

### Where a contact came from

The website tracker and forms save each contact's visits in its system fields (the "Tracking details" group,
docs/FORMS.md): the first ad click or campaign visit (`first_utm_source`, `first_fbclid`, …) and the latest one
(`utm_source`, `fbclid`, …).

- **Source** is the visit's `utm_source`. With no UTM source it's the ad network of its click id (`fbclid` →
  facebook, `gclid` → google, `msclkid` → bing), then the site of the first referrer (`youtube.com`), then
  "(no tracking)". Sources are lower-cased, so "Facebook" and "facebook" are one row.
- **First touch** (the default) counts each lead, sale and won deal for the contact's first tracked visit, falling
  back to the latest one when the first wasn't saved.
- **Last touch** counts leads and won deals for the contact's latest visit. A sale counts for the visit that bought
  (the order's own tracking) when that visit had a UTM source or click id, and the contact's latest visit otherwise.
- An order without a contact uses its own tracking in both models.

**Group by**: source; source / medium (`facebook / paid`, "(none)" with no medium); campaign
(`Summer · facebook`, "(no campaign)"); or ad (`utm_ad`, else `utm_content`, else "(no ad)", with the source).

The table shows the top 50 rows by revenue, then leads. The rest are added together as "Everything else (n)", and the
totals cover every row. **Download CSV** exports the same range, model and grouping (money in rupees; cells that
start like a formula are prefixed with `'`).

### Deals closed

Below the table:

- **Deals closed**: deals won in the range, by the day they were won (`won_at`), and deals lost or abandoned in the
  range. Deals have no "closed on" date, so lost and abandoned deals are dated by **when they last changed**
  (`updated_at`). Editing an old lost deal brings it into the current range.
- **Why deals were lost**: the reasons typed when deals were marked lost, the top 10 by count. Reasons typed
  differently in case or spacing ("Too expensive", "too expensive ") count as one; deals with no reason show as
  "(no reason given)".

Code: `attributionReport` and `attributionTable` in `packages/core/src/attribution.ts`. MCP:
`get_attribution_report` (docs/MCP-TOOLS.md "Attribution").

## Appointments

**Reporting → Appointments booked** (the tile) opens the appointment report (`/s/<account>/reporting/appointments`):
what happened to the account's bookings over the dates picked.

| Column | Counts |
|---|---|
| Appointments | every booking in the range except unpaid holds of paid bookings ("pending payment", not a booking yet) |
| Upcoming | still booked and starting later |
| Not marked | still "booked" though the time has passed: nobody marked it showed or no-show (**Mark appointments** opens the appointment list) |
| Showed / No-show / Cancelled | the appointment's status |
| Show rate | showed ÷ (showed + no-show): of the bookings marked either way, how many came. "—" when none are marked |

- **Count by**: *Appointment date* (the default) counts appointments whose time falls in the range, up to the end of
  today; *Date booked* counts appointments made in the range, whenever they take place (so future ones show as upcoming).
- **Group by**: calendar; team member (the person the booking went to, e.g. by round robin, else "(not assigned)");
  or where it was booked from (the booking page, or booked by the team).
- The tiles add up every group: appointments, show rate, cancelled (with the cancel rate) and not marked yet.
- **Download CSV** exports the same range, date and grouping, with show and cancel rates in %.

It reads as the signed-in person: without the Calendars module there is nothing to count. Code: `appointmentReport`
and `appointmentTable` in `packages/core/src/appointment-report.ts`. MCP: `get_appointment_report`
(docs/MCP-TOOLS.md "Appointment report").

## Pipeline

**Reporting → Open deals by stage → Pipeline report** opens the pipeline report (`/s/<account>/reporting/pipeline`):
how deals move through one pipeline over the dates picked (GHL's opportunity / stage conversion report).
With more than one pipeline, tabs pick which.

| Column | Counts |
|---|---|
| Reached | deals that entered the stage in the range, each counted once, and their value |
| Moved on | of those, deals that later went to a later stage, or were won |
| Conversion | moved on ÷ reached; "—" when none reached it |
| Avg. time in stage | average days between entering the stage and moving to another one, for deals that entered in the range and left |
| Open now / Open value | open deals in the stage today, whenever they arrived |

The tiles: new deals (reached the first stage), won in the range (by when they were marked won), win rate (won ÷
new deals) and open deals now.

Stage history: each time a deal is added or its stage (or pipeline) changes, the database writes a row to
`deal_stage_moves` (the trigger `app.opportunity_stage_move`, migration 0427), with the stage it came from (same
pipeline only), the stage it went to, who moved it and when. Nobody writes or edits it by hand; it goes when the deal is
deleted. Deals added before the history began count as entering their current stage when they were added. It reads as
the signed-in person: the Opportunities module and their data scope (a person who sees only their own deals sees only
those deals' moves). Code: `pipelineReport` in `packages/core/src/pipeline-report.ts`. MCP: `get_pipeline_report`
(docs/MCP-TOOLS.md "Pipeline report").

## Conversations

**Reporting → Messages sent** (the tile) opens the conversation report (`/s/<account>/reporting/conversations`): the
inbox over the dates picked (GHL's conversation reporting).

| Column | Counts |
|---|---|
| Received / Sent | messages from contacts and messages sent to them on email, WhatsApp (API and QR), website chat, Facebook and Instagram. Internal notes, scheduled ("Send later") and cancelled messages aren't counted |
| Conversations | conversations with a message in the range |
| Waiting for a reply | the contact's messages that waited for an answer: their first after one of yours, or their very first (two in a row wait once) |
| Reply rate | of those, how many got a reply (by anyone: a team member, an AI reply, an automation…) |
| Median first reply | the median time from the waiting message to that first reply |

- **Group by**: *Channel* (the default), or *Sent by*: each team member, AI replies, messages sent from the mailbox
  itself, automations, and broadcasts and other sends; there "First replies" is how many first replies each sent and
  how fast, and the row *From contacts* counts what came in and the messages still waiting.
- The tiles cover the whole account: received (with conversations), sent, median first reply and reply rate (with how
  many are still waiting).
- **Download CSV** exports the same range and grouping (reply rate in %, median first reply in minutes).

It reads as the signed-in person: without the Conversations module there is nothing to count. Code:
`conversationReport` and `conversationTable` in `packages/core/src/conversation-report.ts`. MCP:
`get_conversation_report` (docs/MCP-TOOLS.md "Conversation and email reports").

## Team

**Reporting → Team report** (`/s/<account>/reporting/team`): what each team member did over the dates picked,
in one table (GHL's agent reporting).

| Column | Counts |
|---|---|
| Messages sent | messages they sent to contacts (not internal notes, "Send later" or cancelled messages) |
| First replies / Median first reply | customers' messages that waited for an answer (as in the conversation report) whose first reply came from them, and the median time to it |
| Appointments / Show rate | appointments assigned to them whose time falls in the range (up to the end of today), and showed ÷ (showed + no-show); hover for the counts |
| Deals won / Won value / Deals lost | deals they own: won in the range (by the day won) with their value, and lost in the range (by when they last changed) |
| Tasks done / Overdue now | tasks they marked done in the range, and open tasks assigned to them that are past due right now |

- Everyone on the account's team gets a row, busiest first, zeros included. Messages, deals or tasks from people who
  have since left are added up as **Former team members**.
- The tiles: first replies (with the median), show rate, deals won (with their value) and tasks done (with how many are
  overdue).
- Columns follow the modules the signed-in person can see (Conversations, Calendars, Opportunities, Contacts); it
  reads as them (row-level security), so a module they can't see counts nothing.
- **Download CSV** exports the same range (show rate in %, median first reply in minutes, won value in rupees).

Code: `teamReport` and `teamTable` in `packages/core/src/team-report.ts`. MCP: `get_team_report`
(docs/MCP-TOOLS.md "Conversation and email reports").

## Emails

**Reporting → Emails report** (the links under the charts) opens the email report (`/s/<account>/reporting/emails`):
every email the account sent in the dates picked (GHL's email reporting), from automations, broadcasts, the
inbox and AI replies.

| Column | Counts |
|---|---|
| Sent | emails that left, bounces included. Scheduled ("Send later") and cancelled ones aren't counted |
| Delivered | accepted by the person's mail server (or opened, which proves it) |
| Opened / Clicked | first opens and first clicks from the built-in email's tracking (docs/AMAZON_SES.md), with the rate out of delivered |
| Bounced | the address doesn't exist or the mailbox refused it (the contact's email is marked bounced) |
| Failed | never left: e.g. no sending domain, or the account's mail server refused it |
| Unsubscribed | contacts who unsubscribed after this email and before the next one they got |

- **Group by**: *Source* (the default: team members in the inbox, AI replies, sent from the mailbox, automations,
  broadcasts and other), *Email* (each subject, with the automation it came from; the 50 most sent) or *Day* (in
  the account's time zone).
- The tiles cover the whole account: sent (and how many couldn't be sent), open rate, click rate, bounced (and
  unsubscribed); the chart shows emails sent per day.
- Emails sent from the client's own mailbox or SMTP server aren't tracked, so they show as sent only.
- **Download CSV** exports the same range and grouping (rates in %).

It reads as the signed-in person: without the Conversations module there is nothing to count. Code: `emailReport`
and `emailTable` in `packages/core/src/email-report.ts`. MCP: `get_email_report` (docs/MCP-TOOLS.md "Conversation
and email reports").

### Email events

The same emails one at a time, for the AI connector (`get_email_events`; GHL's per-contact and per-campaign email
stats): who each went to, when, and whether it was delivered, opened (when), clicked (when), bounced (with the reason
from `error`, "Bounced: …") or failed. Filter by contact, broadcast (through `broadcast_recipients.message_id`) or
automation (`messages.workflow_id`), by event, over 1–365 days, up to 500 at a time, newest first; `totals` count every
email that matches. Same rules as the report: as the signed-in person, so without the Conversations module (or for a
contact out of their scope) there is nothing; the client's own mailbox or SMTP server isn't tracked. Code:
`emailEvents` in `packages/core/src/email-report.ts`.

## Custom reports

Reporting → **Custom reports** (GoHighLevel's custom report builder): build a report, see it as you go, save it for
the team.

| Field | Choices |
| --- | --- |
| Data | Contacts (dated by when they were added), Deals (when added; won deals when won), Appointments (appointment time), Payments (when paid). Only the data whose module the person can open is offered |
| Measure | How many; for deals their value, for payments the amount received less refunds |
| Group by | Total only, day, week (from Monday) or month in the account's time zone, and per data: lead source, owner or tag (contacts: a contact with two tags is in both, the total counts it once); pipeline, stage, status or owner (deals); calendar, status or team member (appointments); product or payment provider (payments) |
| Filters | Contacts: a tag. Deals: pipeline, status. Appointments: calendar, status. Payments: product |
| Show as | Bar chart, table (with a total) or a single number |
| Dates | The date picker's presets or custom dates (docs/DATE-RANGES.md); a preset stays up to date in a saved report |

- The builder's fields are a plain form: each change redraws the preview, which is the report exactly as it would be
  saved. Changing the data keeps what still fits and resets the rest.
- Groups are the top 25 by value; the rest are added up as "Everything else" (not for tags).
- A saved report stores only its definition (`custom_reports`, checked by `customReportSchema`); the numbers are
  counted when it's opened, **as the viewer**: row-level security applies, so someone limited to their own contacts
  counts only theirs, and someone without Opportunities sees no deals.
- Everyone with Reporting sees the account's reports and saves their own; the person who made one, or an admin of the
  account, edits or deletes it (`0815_custom_reports_fns.sql`). **Download CSV** on a report.
- Code: `packages/core/src/custom-reports.ts`; pages under `apps/web/src/app/s/[subAccountId]/reporting/custom`.
  MCP: `run_custom_report` (build, run, optionally save) and `list_custom_reports` (docs/MCP-TOOLS.md).
  Tests: `packages/core/test/custom-reports.test.ts`, `packages/db/test/rls.test.ts` ("custom reports"), e2e
  `187-custom-reports.spec.ts`.

### On your dashboard

**Show on my dashboard** on a saved report adds it to a **My reports** section under the Dashboard's widgets, for you
only (your preferences, `dashboardReports`, up to 24 across your accounts; the Dashboard shows the ones of the account
you're in). They're counted as you each time the Dashboard opens. **Remove from my dashboard** takes it off; a
deleted report drops off by itself.
