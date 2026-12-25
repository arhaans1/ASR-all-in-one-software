---
title: Selling client accounts and SaaS income
summary: Sell client accounts on a one-time price, a subscription or instalments from your own workspace, let the app create and pause accounts as payments come and stop, and track what you earn on SaaS income.
area: saas
position: 110
---

In "SaaS mode" you sell the app itself to your clients. A client pays on a checkout link, the app creates their client
account on the plan they bought and emails them an invitation, and if a subscription stops being paid the account is
paused for them until they pay again. You set this up with products in your agency's own workspace, and you see the
money it brings in on **SaaS income** in the agency menu (`/agency/<your agency>/revenue`).

## Who can use it

- **SaaS income** is open to everyone on your agency team. The money figures come from your own workspace's payments, so
  people who can't see that workspace's payments see empty totals.
- Creating client plans, choosing a product's client plan and changing the grace period need the **Client plans**
  permission (agency owners and admins by default). See [Agency team and roles](/help/agency-team-and-roles).
- Creating products in your own workspace needs the **Products, proposals and invoices** permission there.

## How it works

| What happens | Result |
|---|---|
| Someone pays for a one-time product that sells a client plan | A new client account is created on that plan, and the buyer gets an owner invitation by email. |
| A subscription's first charge goes through, or its free trial starts | A new client account is created on the plan and linked to that subscription. Renewals never create another account. |
| A payment fails | The account keeps working for your grace period (7 days by default) while Razorpay or Stripe retries. The client sees a warning with the date it will be paused. Then it's paused. |
| The subscription is cancelled | The account is paused when the paid period ends. |
| A later payment goes through, or all instalments are paid | A pause caused by a failed payment is lifted. |
| The same buyer subscribes again after their account was paused | Their old account is linked to the new subscription, moved to its plan and turned back on. No new account, no new invitation. |
| The buyer changes to another product that sells a client plan | Their account moves to that product's plan. |

A paused account is closed to the client's own team. They see "This account is paused" with the reason and a note to
contact your agency. Their data is kept. You and your agency team can still open it (with a banner saying it's paused),
and its published pages, forms and bookings keep working.

Only payments on a **live** payment account count. Test-mode checkouts don't create accounts.

## Set up selling client accounts

1. **Create your own workspace.** On [Client accounts](/help/client-accounts), click **New client account** and pick
   **Kind: Our own workspace**. Products that sell client plans can only live in a workspace of this kind.
2. **Connect payments.** In that workspace, open **Payments** and connect Razorpay or Stripe, so buyers pay into your
   account. See [Payments](/help/payments).
3. **Create client plans.** On **Plans & features**, create the plans you'll sell (for example "Starter" and "Pro") and
   choose which features each includes. You can also set a template that every new account on the plan starts from. See
   [Plans and features](/help/plans-and-features).
4. **Create a product for each plan.** In your workspace's **Payments**, click **New product**, then:
   - Give it a **Name** and **Price**, and pick **Collect with** (Razorpay or Stripe).
   - Under **Billing**, pick **One-time payment**, **Subscription (charged until cancelled)** or **Instalments (a set
     number of payments)**. For a subscription set **Charge every** and **Period**; you can add a **Free trial (days)**
     (1 to 365). For instalments set the **Number of instalments** (2 to 60).
   - Under **Sells a client plan**, pick the plan ("<plan>: a paid checkout creates a client account on this plan").
   - Click **Create product**.
5. **Share the checkout link.** Go to **Plans & features** and scroll to **Sell client accounts**. Each product is
   listed with its plan, price, free trial and how many live accounts it pays for, plus its checkout link to copy. Put
   the link on your sales page or send it to clients.

If you haven't created your own workspace yet, the **Sell client accounts** card tells you to do that first. Once you
have one, it shows a **New product in <workspace> →** link.

## Set the grace period

The grace period is how many days a client account keeps working after a failed payment before it's paused.

1. Go to **Plans & features** and scroll to **Sell client accounts**.
2. Change **Grace period after a failed payment (days)**: from 0 to 60, whole days. The default is 7.
3. Click **Save**.

People without the Client plans permission see the current grace period but can't change it.

## Pause or resume an account by hand

You can pause any client business by hand from [Client accounts](/help/client-accounts) (**…** → **Pause account**).
A pause you make by hand stays until you resume it: a payment doesn't undo it.

## Read SaaS income

**SaaS income** shows what you earn from products in your own workspace that sell a client plan. Amounts include GST,
and days are India time.

**Choose the dates.** Pick **Today**, **Yesterday**, **This week**, **Last 7 days**, **Last 30 days** (the default), **Last 90 days**, **This month**, **Last
month**, **Last 12 months**, **This financial year** or **Last financial year**, or click
**Custom dates…** and set **From** and **To** (up to 3 years). Every figure is compared with the period just before.

**Top tiles:**

- **Client accounts sold**: accounts created after a checkout.
- **Net income** (after refunds), **Gross sales** (with the GST included), **One-time sales**, **Recurring payments**
  (with the number of renewals) and **Refunds**.
- **MRR now** (monthly recurring revenue, with ARR) and **Expected, next 30 days** (with 60 and 90 days).

**Client accounts:**

- **Client accounts** (with how many are new in this period), **Paying subscriptions**, **In a free trial** (and the
  extra MRR if they convert), **Paused** (and how many more will pause after their grace period).
- **Cancelled in this period** (with the churn rate), **Lost MRR (churn)**, **Payment failing** (and the MRR at risk) and
  **Instalments still due**.
- **Client accounts by plan**: how many accounts are on each plan, and how many of them are paused.
- **Paused accounts**: each paused account, why (**Payment failed**, **Subscription ended** or **Paused by you**) and
  since when. Accounts still in their grace period show "From <date>".

Further down: **Month on month** (net revenue per month), **By sales role** and **Products** (what sold, revenue and
refunds), and **Client plan subscriptions** (MRR, active subscriptions and trials, expected revenue, **Upcoming
renewals** in the next 30 days, and **Stopped, paused and failing** subscriptions).

MRR counts subscriptions that will renew, not ones set to cancel at the end of the period. Expected revenue assumes every
charge succeeds and leaves out failing plans.

**Download the orders.** Click **Download orders (CSV)** for the client-plan orders in the chosen dates.

If you sell in more than one currency, the page shows one currency and a note says which other currencies are left out
of the totals. They're still in the CSV.

## How it connects

- [Plans and features](/help/plans-and-features): create client plans and see the **Sell client accounts** card.
- [Client accounts](/help/client-accounts): accounts created by checkout appear here, with **Paused** or **Payment
  failed: pauses <date>** badges. Checkouts that couldn't create an account show under **Needs attention**.
- [Payments](/help/payments): products, checkout links, refunds and subscriptions in your own workspace.
- [Agency reports](/help/agency-reports): every client account's leads, bookings and sales side by side.
- [Plan and usage](/help/plan-and-usage): your own agency plan limits how many client accounts you can have, including
  ones created by checkout.

## Troubleshooting

- **Someone paid but no account was created.** Check **Needs attention** on Client accounts. An account isn't created
  if the buyer's email already belongs to someone in your agency, if they were already onboarded, or if you've reached
  your plan's client account limit (the payment still counts). Also check the payment account isn't in test mode.
- **The buyer didn't get the invitation.** Open their account's **Team** page and use **Resend** or **Copy new link**.
- **"0 to 60 days"** or **"Whole days only"** The grace period must be a whole number from 0 to 60.
- **I can't switch my own workspace to Client business.** It still sells client plans. Archive those products and end
  the subscriptions of the accounts they pay for first.
- **Deleting an account didn't stop the client's subscription.** Deleting doesn't cancel it. Cancel the subscription in
  your workspace's **Payments** first.
- **SaaS income shows zero but we've had sales.** Only products that sell a client plan in your own workspace count,
  and you need access to that workspace's payments to see the money.
