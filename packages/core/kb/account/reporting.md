---
title: Reporting
summary: See how leads, bookings, sales and follow-up are doing, with ready-made reports for attribution, appointments, pipeline, conversations, emails and your team, plus custom reports you build and save yourself.
area: reporting
position: 190
---

Reporting shows a client account's numbers for the dates you pick, in the account's time zone: goals, new leads, bookings, sales and where your leads came from. The date button at the top has **Today**, **Yesterday**, **This week** (from Monday), **Last 7 days**, **This month**, **Last month**, **Last 30 days**, **Last 90 days**, **Last year** or **Custom dates…** (a first and a last day, both included); it starts on the last 30 days. From there you can open detailed reports and build your own.

Open it from **Reporting** in the account's menu. Pick the range with the tabs at the top right.

Everything you see is counted as you: if you can only see contacts assigned to you, the numbers only include those, and a module you can't open counts as zero.

## Who can use it

- The account's plan must include the **Reporting** module.
- **Open reports** (reporting.view) is needed to see the Reporting pages. The built-in **Client reviewer** role has it.
- Each report only counts data from modules you can open (for example, the appointment report needs Calendars, the conversation and email reports need Conversations, the pipeline report needs Opportunities).
- Admins can add and edit goals on the Reporting page.

## The Reporting page

- **Goals**: your goals with their progress for the current period. See [Goals](/help/goals).
- Tiles, each compared with the period before where it applies:
  - **New leads**
  - **Appointments booked** (with the no-show rate; click it for the appointment report)
  - **Sales** and **Revenue**
  - **Form submissions**
  - **Webinar sign-ups** (with the share who attended and how many clicked the offer)
  - **Messages sent** (with replies received; click it for the conversation report)
  - **Automations completed**
- **New leads per day** and **Revenue per day** charts.
- **Where leads came from**, with a link to the **Attribution report**.
- **Open deals by stage** for a pipeline, with a link to the **Pipeline report**.
- Links at the bottom to the **Attribution**, **Appointments**, **Pipeline**, **Conversations**, **Emails** and **Team** reports and **Custom reports**.

Every detailed report keeps the same 7, 30 or 90 day choice and has **Download CSV**, which exports the same range and grouping.

## Attribution report

Answers "which ads and campaigns brought leads, sales and won deals?". Columns: **Leads** (contacts added), **Sales** (paid orders, including ones later refunded), **Revenue** (before refunds), **Won deals** and **Won value**.

- **Attribution model**: **First touch** (the default) credits the contact's first tracked visit; **Last touch** credits the latest. For a sale, last touch uses the visit that bought when it had a UTM source or click id.
- **Group by**: source, source / medium, campaign or ad.
- The source is the visit's UTM source; without one, the ad network of its click id (Facebook, Google, Bing), then the referring site, then "(no tracking)". Sources are matched without case, so "Facebook" and "facebook" are one row.
- The table shows the top 50 rows; the rest are added up as "Everything else".
- Only the main currency (the one with the most revenue in the range) is counted.
- Below the table: **Deals closed** (won by the day they were won; lost and abandoned by when they last changed) and **Why deals were lost** (the top 10 reasons typed when marking deals lost).

Tracking comes from your pages' tracker and forms (UTM parameters and click ids saved on each contact). See [Forms](/help/forms) and [Funnels and websites](/help/funnels-and-websites).

## Appointments report

What happened to your bookings: **Appointments**, **Upcoming**, **Not marked** (the time passed but nobody marked showed or no-show), **Showed**, **No-show**, **Cancelled** and **Show rate** (showed out of showed plus no-show).

- **Count by**: appointment date (the default) or the date it was booked.
- **Group by**: calendar, team member, or where it was booked from (the booking page or the team).
- **Mark appointments** opens the appointment list so you can mark them.

Unpaid holds of paid bookings aren't counted. See [Calendars](/help/calendars).

## Pipeline report

How deals move through one pipeline (tabs pick the pipeline when you have more than one). For each stage: **Reached** (deals that entered it in the range, and their value), **Moved on** (went to a later stage or were won), **Conversion**, **Avg. time in stage**, and **Open now** with its value. Tiles show new deals, won deals, win rate and open deals now. See [Opportunities](/help/opportunities).

## Conversations report

Your inbox over the range: messages **Received** and **Sent** (email, WhatsApp, website chat, Facebook and Instagram), **Conversations**, **Waiting for a reply**, **Reply rate** and **Median first reply**.

- **Group by**: channel (the default), or who sent it (each team member, AI replies, the mailbox itself, automations, broadcasts and other sends).
- Internal notes, scheduled ("Send later") and cancelled messages aren't counted.

See [Conversations](/help/conversations).

## Emails report

Every email the account sent: **Sent**, **Delivered**, **Opened**, **Clicked** (with rates out of delivered), **Bounced**, **Failed** (never left) and **Unsubscribed**.

- **Group by**: source (the default), email (each subject, with the automation it came from; the 50 most sent) or day.
- Opens and clicks come from the built-in email's tracking. Emails sent through your own mailbox or SMTP server show as sent only.

See [Email channels](/help/email-channels).

## Team report

What each team member did: messages sent, first replies and the median time to them, appointments assigned and their show rate, deals won with their value and deals lost, tasks done and tasks overdue now. Everyone on the team gets a row, busiest first; people who have left are added up as **Former team members**. Columns follow the modules you can see.

## Custom reports

Build your own report, see it as you go, and save it for the team.

1. Go to **Reporting**, then **Custom reports**, and click **New report**.
2. Pick the **Data**: Contacts (by when they were added), Deals (when added; won deals when won), Appointments (appointment time) or Payments (when paid). Only data from modules you can open is offered.
3. Pick the **Measure**: **How many**, or for deals their value and for payments the amount received less refunds.
4. Pick **Group by**: total only, day, week (from Monday) or month, or per data: lead source, owner or tag (contacts); pipeline, stage, status or owner (deals); calendar, status or team member (appointments); product or payment provider (payments).
5. Add filters if you like: **Only contacts tagged**, **Pipeline** and **Deal status**, **Calendar** and **Appointment status**, or **Product**.
6. Pick **Show as**: bar chart, table (with a total) or a single number, and the **Dates** (a preset, which stays up to date in a saved report, or custom dates).
7. Check the **Preview**, enter a **Report name** and click **Save report**.

Good to know:

- Groups show the top 25; the rest are added up as "Everything else" (not for tags, where a contact with two tags is in both groups).
- A saved report stores only its settings. The numbers are counted each time someone opens it, as that person.
- Everyone with Reporting sees the account's saved reports and can save their own. The person who made a report, or an admin, can **Edit** or **Delete** it.
- **Download CSV** on a report exports it.
- **Show on my dashboard** adds a saved report to a **My reports** section on your Dashboard (for you only, up to 24 across your accounts). **Remove from my dashboard** takes it off. See [Dashboard](/help/dashboard).

## Other reports in the app

- **Revenue report** (Payments → Analytics): net revenue, refunds, subscriptions, MRR and renewals. See [Payments](/help/payments).
- **Webinar analytics** (each webinar's Analytics tab). See [Webinars](/help/webinars).
- Funnel stats, form analytics and Meta ads results live in their own features. See [Funnels and websites](/help/funnels-and-websites), [Forms](/help/forms) and [Meta Ads](/help/meta-ads).

## Use it from AI apps (MCP)

With the [MCP connector](/help/mcp-connector), an AI app can use:

- `get_report`: headline numbers for 7, 30 or 90 days, a preset or custom dates (new leads, deals and value won, bookings, payments, messages, by day).
- `get_attribution_report`: where leads, paid sales and won deals came from, by first or last touch.
- `get_appointment_report`: appointments by what happened to them, with the show rate.
- `get_conversation_report`: messages received and sent, reply rate and median first reply, by channel.
- `get_email_report`: emails sent, delivered, opened, clicked, bounced, failed and unsubscribed.
- `get_email_events`: each email with when it was opened and clicked, or why it bounced, for one contact, broadcast or automation.
- `get_team_report`: what each team member did.
- `list_custom_reports`, `run_custom_report`: list saved custom reports, or build, run and optionally save one.

## Troubleshooting

- **A tile or report shows zero**: you may not have access to that module (for example Calendars or Conversations), or your role only sees records assigned to you. Ask an admin to check your access in [Account team](/help/account-team).
- **Revenue looks different between pages**: the Reporting tiles and attribution report count one main currency; other currencies aren't included. The attribution report shows revenue before refunds, while the Revenue report (Payments → Analytics) subtracts refunds.
- **Sources show "(no tracking)"**: the contact came in without UTM parameters, a click id or a referrer. Add UTM parameters to your ad links.
- **"Not marked" appointments**: mark them showed or no-show with **Mark appointments** so the show rate is accurate.
- **Lost deals from long ago appear in this range**: lost and abandoned deals are dated by when they last changed, so editing an old lost deal brings it into the current range.
- **A custom report shows "Nothing in this range"**: try a longer range or different filters.
