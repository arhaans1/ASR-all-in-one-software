---
title: Agency reports
summary: See all your client accounts side by side, with new leads, appointments, sales, revenue and webinar sign-ups for any date range, compared with the period before.
area: reporting
position: 90
---

**Reports** in the agency menu (`/agency/<your agency>/reports`) puts every client account side by side, so you can see
at a glance which clients are growing and which need attention. It shows totals across all clients at the top and one
row per client account below, for the date range you pick, compared with the same length of time just before.

For one client's detailed reports (attribution, pipeline, appointments, conversations, emails, team and custom reports),
open the client account and use its Reporting page; see [Reporting](/help/reporting). For what your agency earns from
selling client accounts, see [SaaS income](/help/saas-income).

## Who can use it

Everyone with access to the agency pages can open Reports. The numbers follow each person's own access, so someone who
can only see some records in an account sees totals for those.

Team members assigned only to some client accounts don't see the agency pages; they use each account's own Reporting.

## Read the report

**The four tiles at the top** add up every client account:

| Tile | What it counts |
|---|---|
| **New leads** | Contacts created in the period |
| **Appointments** | Bookings made in the period, not counting cancelled ones |
| **Sales** | Orders paid in the period |
| **Revenue** | The amount of those paid orders, across your clients' own payment accounts, shown in rupees |

Each tile compares the period with the one just before it, so you can see whether it went up or down.

**The table** has one row per client account with the same numbers plus **Webinar sign-ups** (webinar registrations in
the period). Deleted client accounts aren't included.

- Click a column heading (**New leads**, **Appointments**, **Sales**, **Revenue** or **Webinar sign-ups**) to sort by it,
  highest first. The sorted column shows an arrow. It sorts by **Revenue** by default.
- Click a client's name to open that account's Reporting page.
- Click a client's revenue to open that account's Revenue report for the same dates.

## Pick a date range

Use the **Date range** picker above the tiles:

- **Today**, **Yesterday**, **This week** (from Monday)
- **Last 7 days**, **Last 30 days** (the default), **Last 90 days**
- **This month**, **Last month**
- **Last 12 months**
- **This financial year**, **Last financial year** (India's financial year, 1 April to 31 March)
- **Custom dates…**: a first and a last day, both included

Days follow India time. A custom range can be up to 3 years and can't end in the future. The page's description shows
the range you're looking at.

The **Your SaaS income** link at the top opens [SaaS income](/help/saas-income) for the same date range.

## Tips

- Sort by **New leads** to spot clients whose ads or funnels have slowed down.
- Compare **Appointments** with **Sales** to see which clients book calls but don't close.
- A client with leads but no revenue may not have connected payments yet; revenue only counts paid orders recorded in
  the client account's Payments.

## How it connects

- [Reporting](/help/reporting): each client account's own dashboards and reports.
- [Payments](/help/payments): where orders and revenue come from.
- [Calendars](/help/calendars), [Contacts](/help/contacts) and [Webinars](/help/webinars): the source of appointments,
  leads and sign-ups.
- [Agency Meta Ads](/help/agency-meta-ads): clients' ad results next to their leads and sales.

## Use it from AI apps (MCP)

- `get_agency_report`: every client account of an agency with its leads, deals, bookings, payments and messages over the
  last 7, 30 or 90 days.

## Troubleshooting

- **A client shows 0 revenue but they made sales.** Only paid orders recorded in the client account's Payments count.
  Sales taken outside the app don't appear.
- **Numbers differ from the client's own dashboard.** Check both use the same date range. Appointments here count bookings
  made in the period (not the meeting date) and leave out cancelled ones.
- **A client is missing from the table.** Deleted accounts aren't shown. Restore it on **Client accounts** within 7 days
  if it was deleted by mistake.
- **Totals look low.** The report follows your own access. If your records setting in an account is "Only records assigned
  to them", you only see your own records there.
