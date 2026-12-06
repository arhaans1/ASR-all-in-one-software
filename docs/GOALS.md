# Goals

Targets for a client account, shown at the top of **Reporting**: for example "₹5,00,000 revenue this month",
"40 calls booked this week" or "100 sales of the ₹699 course between 1 and 15 December".

## What a goal measures

| Metric | Counts | Can be narrowed to |
|---|---|---|
| New contacts | contacts added in the period | — |
| Form submissions | submissions | one form |
| Appointments booked | bookings made in the period (booked, completed or no-show; not cancelled or awaiting payment) | one calendar |
| Appointments completed | appointments in the period marked completed | one calendar |
| Sales (paid orders) | paid orders, any currency | one product |
| Revenue | paid orders in the goal's currency, less refunds | one product |
| Deals won | deals marked won in the period | one pipeline |
| Value of deals won | their value, in the goal's currency | one pipeline |
| Webinar registrations | registrations | one webinar |

**Period**: this week (from Monday), this month, this quarter or this year, which start again on their own, or
**dates I choose** (up to 10 years). Periods are calendar days in the client account's time zone.

## Progress

- Nothing but the target is stored. Progress is counted when Reporting opens, from the account's own data, as the
  person looking (row-level security): a module they can't open counts as 0 for them.
- Each goal shows the value, the target, the percent reached and a state:
  - **Reached**: the target is met;
  - **On track**: at least the share of the target that matches the share of the period gone (with 5% slack);
  - **Behind**: less than that;
  - **Not started**: custom dates in the future;
  - **Ended**: custom dates in the past, target not met.
- Deals count by when they were won: `opportunities.won_at`, set by the `opportunity_won_at` trigger whenever a
  deal becomes won (the board, automations, MCP), cleared when it's lost or reopened, and not writable by hand.
  Deals won before goals existed got their last change as their won time.

## Who can do what

- Everyone with **Reporting** sees goals and their progress.
- Admins (client account admins and agency staff) add, edit, archive and delete them. Archived goals are hidden
  until "Show archived goals".

## MCP connector

`list_goals`, `create_goal` (idempotent by name), `update_goal` and `delete_goal`: see `docs/MCP-TOOLS.md` → Goals.

## Database

- `goals` (migrations 0307 and 0308): `metric`, `target` (a count, or money in the smallest unit, e.g. paise),
  `currency`, `period`, `starts_on` / `ends_on` (custom only), `filter` (`productId`, `calendarId`, `pipelineId`,
  `formId` or `webinarId`, only the one that fits the metric), `status` (active / archived). Names are unique per
  account.
- RLS: `goals_select` with `app.has_module(sub_account_id, 'reporting')`; `goals_write` also needs
  `app.can_manage_sub_account(sub_account_id)`. Audit and `set_updated_at` triggers.
- Code: `packages/core/src/goals.ts` (input checks, progress), `goal-metrics.ts` (the metric list, also used in the
  browser), `apps/web/src/app/s/[subAccountId]/reporting/goals-card.tsx`.
