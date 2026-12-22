---
title: Plans and features
summary: Decide which features each client account gets with client plans and one-off changes, and sell client accounts as a one-time purchase, subscription or instalments (SaaS mode).
area: plans
position: 40
---

**Plans & features** (`/agency/<your agency>/features`) is where you decide what each client account can use. You make
**client plans** (for example "Starter" and "Growth"), choose which features each plan includes, and put each client
account on a plan. You can also switch single features on or off for one account. At the bottom, **Sell client
accounts** shows the products that sell your plans, so clients can buy an account and get it created automatically.

This page is about what your clients get. Your agency's own plan with the platform (its limits on client accounts, team
members and contacts) is on [Plan and usage](/help/plan-and-usage).

## Who can use it

- Everyone on the agency team can see the page.
- Changing client plans, account plans and features, the grace period and pausing accounts needs the **Client plans**
  permission (agency owners and admins by default).
- Your agency's own entitlements (the top table) are set by the platform. Only the platform owner can change them.

## Feature states

Each feature is in one of three states:

| State | What the client sees |
|---|---|
| **On** | The feature works. |
| **Locked** | Shown in the menu under an upgrade prompt. The page explains it isn't in their plan and offers **Request upgrade**. Nothing runs and its data is closed. |
| **Hidden** | Gone from menus and pages. Its data is closed. |

The features you can switch are: Contacts, Opportunities, Conversations and broadcasts, Unofficial WhatsApp (QR),
Calendars, Pages, funnels and forms, Automations (workflows), Payments, Webinars, Reporting, Courses (memberships),
Community, Reputation (reviews), Social planner, Meta Ads, Client onboarding, Projects, Media, Docs and Project Studio.

**A client account can never get more than your agency has.** Each account's state is the lower of your agency's
entitlement and the account's own setting (Hidden is lower than Locked, which is lower than On). Options above your
agency's plan show as "(above your plan)" and can't be picked.

### What stops while a feature is locked or hidden

Background work for that feature waits until it's turned back on:

- **Automations:** runs in progress pause and carry on from the same step later. Triggers start no new runs (the action
  that would have triggered it still works, for example the form is still submitted).
- **Conversations and broadcasts:** broadcasts and "Send later" messages wait.
- **Webinars:** reminder emails to registrants aren't sent (a reminder whose time passes is skipped).
- **Social planner:** scheduled posts wait.

## Your agency's plan

The first card, **Your agency's plan**, lists every feature with your agency's state (On, Locked or Hidden). This is
what your agency can switch on for its client accounts, set by the platform. If something you need shows Locked or
Hidden here, ask the platform team.

## Create a client plan

1. In **Client plans**, click **New plan**.
2. Enter a **Name** (up to 60 characters), a **Price (₹)** and how it's **Billed**: **Monthly**, **Yearly** or **One
   time**.
3. Click **Create plan**.
4. The plan appears as a new column. For each feature, pick a state, or leave it on **Agency (…)** to follow your agency's
   plan.
5. To limit how much each client on the plan can store, type the size in GB in **Storage: no limit (GB)** under the plan's
   name. Leave it empty for no limit. A client's own limit (on [Plan and usage](/help/plan-and-usage)) wins.

The price and billing shown on a plan are for your reference. What clients actually pay is set on the product that
sells the plan (see "Sell client accounts" below).

### Give a plan a template

If you have [templates](/help/templates-and-snapshots), each plan column has a dropdown: pick **Loads <template>** to
load that template into every new account created on the plan (unless a different template is picked when creating
the account). **No template** turns it off.

### Delete a plan

Click **Delete** under the plan's name and confirm. A plan can only be deleted when no client account uses it; move
those accounts to another plan first.

## Put an account on a plan

In the **Client accounts** card, each account has a plan dropdown:

- Pick a plan to apply its features straight away.
- **No plan (everything on)** gives the account every feature your agency has.

You can also pick a plan when you create an account.

## Change single features for one account

1. In the **Client accounts** card, click **Features** next to the account. The button shows how many features you've
   changed for it, for example **Features (2)**.
2. For each feature, pick **On**, **Locked** or **Hidden**, or leave it on **Plan (…)** / **Agency (…)** to follow the
   plan (or your agency's plan if the account has none).

Changes apply to that account only and take effect straight away.

## Upgrade requests

When a client opens a locked feature and clicks **Request upgrade**, the request appears under **Needs attention** on
your **Client accounts** page: "<account> asked for <feature>". Change the account's plan or features here, then click
**Done** on the request. A client can ask once per feature until you resolve it.

## Sell client accounts (SaaS mode)

You can sell client accounts so that buying one creates the client's account automatically. The products live in
your agency's own workspace (a client account with **Kind: Our own workspace**), where your Razorpay or Stripe keys
are, so buyers pay you directly.

### Set it up

1. Create your own workspace if you don't have one: **Client accounts** → **New client account** → **Kind: Our own
   workspace**.
2. In that workspace's **Payments**, connect Razorpay or Stripe. See [Payments](/help/payments).
3. Create a product and pick a client plan under **Sells a client plan**. Choose a one-time price, a **subscription**
   (monthly or yearly, with an optional free trial) or **instalments**. Only people with the Client plans permission can
   do this, and only in your own workspace.
4. Back on **Plans & features**, the **Sell client accounts** card lists each product with its plan, price, any free
   trial, how many live accounts it pays for, and its checkout link to copy and share. The **New product in
   <workspace> →** link takes you to Payments.

### What happens when someone buys

- When the order is paid (on a live payment account, not test mode), a new client account is created on the product's
  plan, with the plan's template, and the buyer is emailed an invitation to become its Account owner.
- On a subscription, the account is created at the first charge or when a free trial starts. Renewals never create
  another account.
- If the same buyer subscribes again after their account was paused, their paused account is turned back on and moved
  to the new plan instead of a new one being made.
- If the buyer's email already belongs to someone in your agency, or your agency is at its client account limit, no
  account is created. It shows under **Needs attention** on **Client accounts** ("Paid, but not a new client" or "Paid,
  account not created") so you can sort it out, then **Dismiss** it.
- Unpaid, failed and test-mode orders do nothing; those buyers just become contacts.
- Changing to another product that sells a client plan moves the account to that plan.

### When payments stop

- **A failed payment:** the account keeps working for the grace period while Razorpay or Stripe retries. Everyone in
  the account sees a warning with the date it will pause. Then it's paused.
- **A cancelled subscription:** paused when the paid period ends.
- **A payment goes through** (or all instalments are paid): a payment-failed pause is cleared and the account comes back.
- **Paused accounts** are closed to the client's team, who see a page saying the account is paused. You and your agency
  team can still open them, with a banner. Published pages, forms and bookings keep working.
- You can also pause or resume any client account by hand on **Client accounts** (**…** → **Pause account**). A manual
  pause isn't undone by payments.

### Grace period

Set **Grace period after a failed payment (days)** in the **Sell client accounts** card and click **Save**. It's 0 to
60 days; the default is 7.

## How it connects

- [Client accounts](/help/client-accounts): pick a plan when creating an account; pause and resume accounts.
- [Templates](/help/templates-and-snapshots): a plan can load a template into its new accounts.
- [SaaS income](/help/saas-income): what you earn from selling client accounts.
- [Payments](/help/payments): the products and checkout in your own workspace.

## Use it from AI apps (MCP)

- `list_client_plans`, `save_client_plan`, `set_plan_feature`, `set_client_plan`, `set_client_feature`: plans and
  features.
- `list_client_billing`: each client account's pause state and your grace days.
- `set_client_grace_days`, `set_client_paused`: set the grace days, or pause or resume an account by hand.
- `get_agency_entitlements`: what your agency may use on its ASR plan. The platform owner can change one with
  `set_agency_entitlement`.
- `list_agency_superadmin_keys`: the super-admin-only permissions and whether each is on for your agency. The platform
  owner switches them with `set_agency_superadmin_key`.

## Troubleshooting

- **"That's above your agency's plan for this feature."** Your agency isn't entitled to that state. Ask the platform
  team to change your agency's plan.
- **"Move client accounts off this plan first."** Some accounts still use the plan. Change their plan, then delete it.
- **"Name the plan."** Enter a name before creating.
- **"0 to 60 days"** or **"Whole days only"** The grace period must be a whole number from 0 to 60.
- **"Only the agency's own account can sell client plans."** The product is in a client business. Create it in your own
  workspace.
- **"Only people who manage client plans can sell them."** You need the Client plans permission.
- **A client can't see a module they should have.** Check the account's plan and its **Features** sheet, then check your
  agency's plan in the top table. Also check the person's own permissions in that account's Team page.
- **A buyer paid but no account appeared.** Check **Needs attention** on **Client accounts**, and make sure the payment
  account isn't in test mode.
