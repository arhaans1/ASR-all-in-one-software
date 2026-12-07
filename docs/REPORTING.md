# Reporting

The **Reporting** page of a client account (`/s/<account>/reporting`, the `reporting` module) shows the account's
numbers for the last 7, 30 or 90 days in the account's time zone: goals (docs/GOALS.md), contacts, bookings,
sales and where leads came from. Everything is read as the signed-in person (row-level security), so a module the
person can't open counts as zero rather than failing.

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
