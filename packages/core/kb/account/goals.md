---
title: Goals
summary: Set targets for the account, like revenue this month or calls booked this week, and see progress against them at the top of Reporting.
area: goals
position: 290
---

Goals are targets for your client account, for example "₹5,00,000 revenue this month", "40 calls booked this week" or "100 sales of the ₹699 course between 1 and 15 December". You find them in the **Goals** card at the top of **Reporting** in the left menu.

Only the target is saved. Progress is counted fresh each time Reporting opens, from the account's own contacts, bookings, orders, deals, forms and webinars, so there is nothing to update by hand.

## Who can use it

- Goals live inside **Reporting**, so you need the Reporting module on the account's plan and access to Reporting.
- Everyone who can open Reporting sees the goals and their progress.
- Only admins can add, edit, archive or delete goals: the account's owner and admins, and your agency's team. Team members with a regular role only see them. If you try to change a goal without the right role you see "Only admins can change goals."
- Progress is counted as the person looking. If you can't open a module (for example Payments), goals that count it show 0 for you.

## Add a goal

1. Open **Reporting**.
2. In the **Goals** card, click **Add goal**.
3. Fill in the form:
   - **Name**: for example "Monthly revenue" (up to 120 characters, and each goal name must be different).
   - **What to measure**: pick a metric (see the table below).
   - **Target** (or **Target amount** for money metrics): a whole number for counts, or an amount in the main unit of the currency (type 500000 for ₹5,00,000). Commas are fine.
   - **Currency**: shown only for money metrics. Choose INR, USD, EUR, GBP, AED, SGD or AUD.
   - **Period**: **This week**, **This month**, **This quarter**, **This year** or **Dates I choose**. The first four start again on their own ("Starts again each month"). For **Dates I choose**, set **From** and **To**.
   - **Only count one ...** (optional): narrow the goal to one form, calendar, product, pipeline or webinar, depending on the metric. Leave it on **All** to count everything.
4. Click **Add goal**.

## What a goal can measure

| What to measure | What it counts | Can be narrowed to |
|---|---|---|
| New contacts | Contacts added in the period | Nothing (all contacts) |
| Form submissions | Form submissions | One form |
| Appointments booked | Bookings made in the period that are booked, completed or no-show (not cancelled, not awaiting payment) | One calendar |
| Appointments completed | Appointments in the period marked completed | One calendar |
| Sales (paid orders) | Paid orders, in any currency | One product |
| Revenue | Paid orders in the goal's currency, minus refunds | One product |
| Deals won | Deals marked won in the period | One pipeline |
| Value of deals won | The value of those deals, in the goal's currency | One pipeline |
| Webinar registrations | Webinar registrations | One webinar |

Deals count by the moment they were marked won, whether that happened on the board, in an automation or through an AI app. If a deal is later marked lost or reopened, it stops counting.

## Periods

- **This week** starts on Monday. **This month**, **This quarter** and **This year** follow the calendar.
- **Dates I choose** can cover up to 10 years.
- All periods use whole days in the client account's time zone (set in account settings), not your device's time zone.

## Reading progress

Each goal shows:

- the name, the metric, the one form, calendar, product, pipeline or webinar it is narrowed to (if any) and the dates of the current period,
- the value so far "of" the target, a progress bar and the percent reached,
- a status badge:
  - **Reached**: the target is met.
  - **On track**: you have at least the share of the target that matches the share of the period that has gone by (with a little slack, 5%). For example, halfway through the month you need about half the target.
  - **Behind**: less than that. The bar turns orange.
  - **Not started**: a goal with your own dates that haven't begun yet.
  - **Ended**: a goal with your own dates that are over, and the target was not met.

## Edit, archive or delete a goal

Click the **...** menu on a goal (admins only):

- **Edit**: change any field, then click **Save goal**.
- **Archive**: hides the goal without losing it. Archived goals appear again with **Show archived goals (N)** under the list. Open the menu on an archived goal and click **Restore** to bring it back.
- **Delete**: removes the goal for good after you confirm. This can't be undone.

## How it connects

- Goals read data from [Contacts](/help/contacts), [Forms](/help/forms), [Calendars](/help/calendars), [Payments](/help/payments), [Opportunities](/help/opportunities) and [Webinars](/help/webinars).
- They sit at the top of [Reporting](/help/reporting), above the account's other charts.
- Goals in automations (the "Goal" step and exit goals) and goals in page A/B tests are separate things. See [Automations](/help/automations) and [Funnels and websites](/help/funnels-and-websites).

## Use it from AI apps (MCP)

If your account is connected to an AI app (see [MCP connector](/help/mcp-connector)):

- `list_goals`: lists goals with their progress this period (archived ones too if asked).
- `create_goal`: adds a goal with a name, metric, target and optional period, dates, currency and one filter. If a goal with the same name exists, it is updated instead.
- `update_goal`: changes only what you give, or archives a goal.
- `delete_goal`: deletes a goal for good.

Money targets given to the AI app are in the currency's main unit (rupees, not paise).

## Troubleshooting

- **"There's already a goal with that name."** Names must be unique in the account (archived goals count). Pick another name, or edit or restore the existing goal.
- **"Use a whole number"**: count targets (contacts, bookings, sales, deals, registrations) can't have decimals.
- **"The target must be more than 0"** or **"That target is too large"**: the target must be above 0 and at most 1,000,000,000.
- **"Give a start and an end date"**, **"The end date is before the start date"** or **"Up to 10 years"**: fix the **From** and **To** dates for a goal with your own dates.
- **"Give the new target too when changing between a count and an amount."** When you switch a goal from a count metric to a money metric (or back), type a new target as well.
- **I don't see an Add goal button.** Only admins can add goals. Ask the account owner or your agency.
- **A goal shows 0 but I know there were sales.** You may not have access to that module, or the sales may be in a different currency than the goal (Revenue only counts orders in the goal's currency). Also check the goal isn't narrowed to one product.
- **The numbers don't match my own count for "today".** Periods follow the account's time zone, which may differ from yours.
