# Dates and date ranges

Every screen that filters or reports by date uses one list of presets, one resolver and one picker.

| Part | Where |
| --- | --- |
| Presets, parsing, days and moments (browser-safe, no database) | `packages/core/src/date-range.ts` |
| The same dates in SQL, in the account's time zone | `packages/core/src/report-window.ts` |
| The picker | `apps/web/src/components/date-range-picker.tsx` |
| A report page's dates from its address | `apps/web/src/lib/report-dates.ts` |
| Dates for the MCP report tools | `apps/web/src/lib/mcp/date-args.ts` |

## Presets

| `range=` | Means |
| --- | --- |
| `all` (or nothing, in a filter) | Any time |
| `today`, `yesterday` | That day |
| `this_week` | Monday to today |
| `7d`, `30d`, `90d`, `365d` | That many calendar days, today included |
| `this_month` | The 1st to today |
| `last_month` | The whole month before |
| `custom` with `from` and `to` | Those days, both included |

Revenue pages also have the last 12 months and the financial years. The Appointments list adds **Upcoming** and
**Past**. Reports have no "Any time": they show the last 30 days until something is picked, and custom dates cover up
to 3 years.

**Days are the account's own.** "Today" starts at midnight in the client account's time zone (Asia/Kolkata when it has
none), never UTC midnight; agency and platform pages use India time. The end of a range is the start of the day after
its last one, so the last day counts in full.

**Ads and Google Analytics end yesterday.** There, "Last 7 / 14 / 30 / 90 days" leaves today out, as in Ads Manager,
and the picker says so. Their addresses keep `since` and `until`, and `last_7d`, `last_30d` and so on.

## Old links and saved filters

These still work: `days=7` (30, 90, 365), `last_7d` and the other `last_Nd` names, `from` / `to` without a `range`,
smart lists saved with "added within N days" (N × 24 hours, shown until other dates are picked), and custom reports
saved with `days`. When an address has several, a valid preset wins, then `from` / `to`, then `days`.

## Using it

- **Report page**: `startReport(id, searchParams, (range) => asUser(...))` gives `{ data, dates }`; show
  `<DateRangePicker value={pickedDates(dates)} />`. It links to the same page and keeps the other values in the address.
- **Filter**: `resolveDateFilter(q, { tz })` with `FILTER_DATE_OPTIONS`; in SQL, `dateFilterWhere(account, column, value)`.
- **GET form**: `<DateRangeInput>` sends `range`, `from` and `to` with the form's other fields.
- **Client state**: pass `onChange`.
- Links and exports: `dateRangeQuery(dates)`, file names `dateRangeSlug(dates)`.

Add a preset in `date-range.ts` (days in `presetDays`, SQL in `report-window.ts`; `date-range-sql.test.ts` checks that
the two agree in several time zones). Don't write another list of presets or work out days in a page.
