---
title: Plan and usage
summary: See your agency's plan, its limits and how much you've used this month, upgrade or change plan, cancel, keep your GST billing details up to date and download ASR's invoices.
area: billing
position: 140
---

**Plan & usage** in the agency menu (`/agency/<your agency>/usage`) shows which plan your agency is on, what it includes,
and how much of it you're using across the agency and all client accounts. Agency owners also manage the subscription
here: upgrade, switch plans, cancel, billing details and invoices.

This page is about your agency's own plan with the platform. Plans you sell to your clients are separate: see [Plans and
features](/help/plans-and-features) and [Selling client accounts and SaaS income](/help/saas-income).

## Who can use it

- Everyone on your agency team sees the plan, limits and usage.
- Only **agency owners** can start, change or cancel the subscription, edit billing details and see invoices. Others
  see "Only agency owners can change the plan."
- Setting a client account's monthly email limit (on the same page) needs the **Client plans** permission (agency owners
  and admins by default).

## The plans

| | Free | Starter | Pro | Unlimited |
|---|---|---|---|---|
| Client accounts | 1 | 5 | 25 | Unlimited |
| Team members | 3 | 15 | 75 | Unlimited |
| Contacts (all accounts together) | 1,000 | 25,000 | 2,50,000 | Unlimited |
| Built-in emails per month | 1,000 | 25,000 | 2,50,000 | Unlimited |
| SMS per month | 0 | 2,000 | 20,000 | Unlimited |
| WhatsApp messages per month | 0 | 2,000 | 20,000 | Unlimited |
| AI requests per month | 200 | 2,000 | 20,000 | Unlimited |

Starter and Pro can be bought on this page (prices are shown on the plan cards). Free is where every agency starts, and
the Unlimited plan is set by the platform team.

## Read your usage

**Account limits** (across the agency and all client accounts):

- **Client accounts**: how many you have against your plan's limit.
- **Team members**: people on your team, including pending invitations ("Includes 2 pending invitation(s).").
- **Contacts**: all contacts in all client accounts.

**Messages & AI** for the current month (resets on the 1st):

- **Built-in emails**: emails sent through the app's built-in email. Emails sent through a client's own mail server
  don't count.
- **SMS** and **WhatsApp**.
- **AI requests**. If you use your own AI keys, the tokens used on them are shown too.

When a limit is reached, the app stops that action with a message (see Troubleshooting) until you upgrade, free up room,
or the month resets.

## Upgrade to a paid plan

1. On **Plan & usage**, scroll to **Plans**.
2. On the Starter or Pro card, click **Upgrade to <plan>** (or **Start free trial** if a trial is offered).
3. Fill in your billing details for the GST invoice (see below) and click **Continue to payment**.
4. Pay with the payment provider (Razorpay or Stripe) on its secure page. For a free trial, you only set up your card or
   UPI mandate: nothing is charged until the trial ends, and if you cancel before then you won't pay.
5. You come back to **Plan & usage**. "Payment received. You're on the <plan> plan. Thank you!" Sometimes the plan
   switches on a moment later, once the provider confirms it (usually under a minute).

A free trial is offered only once per agency, and only if you've never had a paid plan. During the trial the
**Subscription** card shows "free trial until <date>. Your first payment is on that day."

## Change your plan

While you're subscribed, the **Subscription** card shows your plan, its status (**Active**, **Free trial**, **Payment
due** or **Cancelled**) and when it renews.

- **Upgrade to Pro now** (from Starter): takes effect straight away. The difference for the current period is charged
  now.
- **Switch to Starter at renewal** (from Pro): you keep Pro until the renewal date, then move to Starter. The card says
  "Switches to Starter at the renewal".
- **Stay on Pro**: shown while a switch to Starter is scheduled. Cancels the switch.

You can't switch plans during a free trial. Plans paid by UPI or a bank mandate through Razorpay can't be switched: cancel
the subscription, then subscribe to the new plan when it ends.

## Cancel your subscription

1. On the **Subscription** card, click **Cancel subscription**.
2. "Cancellation requested. Your plan stays until the end of the paid period."

When the period ends you move to the Free plan ("Cancelled · ended <date>. You're on the Free plan."). Nothing is
deleted, but Free plan limits apply: for example, you can't add more client accounts than Free allows. During a free
trial, cancelling ends the trial straight away.

## If a payment fails

The **Subscription** card shows **Payment due**: "Your last payment didn't go through. Update your payment method with
the provider to keep your plan." The provider retries. If the subscription ends because payments keep failing, you move
to the Free plan.

## Billing details

Your billing details go on ASR's GST invoice for each payment. You're asked for them the first time you pay, and you can
change them any time.

1. On **Billing details**, click **Edit**.
2. Fill in:
   - **Business name** (required, up to 200 characters): as on your GST registration, if you have one.
   - **GSTIN** (optional). With a GSTIN you get a B2B invoice you can claim input tax credit on, and your state is
     taken from it.
   - **State** (required unless you give a GSTIN).
   - **Billing address** (up to 500 characters; required with a GSTIN).
3. Click **Save**. "Billing details saved. They apply to your next invoices."

Changes apply to future invoices, not ones already issued.

## Invoices

**Invoices** lists a GST invoice for every payment to ASR, newest first, with its number, date and amount. Click a number
to open the invoice, then print it or save it as a PDF. Only agency owners can open invoices.

## Built-in email per client account

At the bottom of the page, **Built-in email** shows each client account's built-in email for a month: sent, delivered,
opened, bounce rate, complaint rate, its **Monthly limit** and whether sending is **Active** or **Paused**. You can set
monthly limits, resume paused sending and download a CSV. See [Email sending](/help/agency-email-sending).

## Storage per client account

**Storage** shows how much each client account stores: its Library files and the files on its contacts, and the total for
your agency. Archived Library files are shown apart and don't count.

There's no limit by default. To set one, type the size in GB next to the client and save; leave it empty for no limit. You
can also set a limit on a client plan under [Plans and features](/help/plans-and-features): it applies to every client on
that plan that has no limit of its own. When a client reaches its limit, new files are refused; nothing already stored is
removed. Setting limits needs the **Client plans** permission.

## How it connects

- [Client accounts](/help/client-accounts): the client account limit applies when you create or restore an account,
  and when a checkout creates one.
- [Agency team and roles](/help/agency-team-and-roles): the team member limit counts pending invitations.
- [AI settings and spend](/help/ai-settings-and-spend): AI requests and your own AI keys.
- [Email sending](/help/agency-email-sending): built-in email, limits and automatic pauses.

## Use it from AI apps (MCP)

- `get_agency_usage`: your plan and this month's usage.
- `get_agency_billing`, `save_agency_billing_details`: your subscription, billing details and invoices. Owners only.
- `change_agency_plan`, `cancel_agency_plan`: switch or cancel your plan. Subscribing is done in the app.
- `get_agency_storage`, `set_client_storage_limit`: storage per client account, and its limit.
- `list_client_email_usage`, `set_client_email_limit`, `resume_client_email`: built-in email per client account.

## Troubleshooting

- **"Your Free plan allows 1 client account. Ask your platform admin to upgrade."** (or the same for another plan) You've
  reached the client account limit. Upgrade, or delete an account you don't need.
- **"Your Starter plan allows 15 team members (including pending invitations). Ask your platform admin to upgrade."**
  Remove people or pending invitations you don't need, or upgrade.
- **"Your … plan allows … contacts across all client accounts."** Delete contacts you don't need, or upgrade.
- **"This month's sms limit (2,000) has been reached."** (or whatsapp, or ai requests) Wait for the 1st of next month,
  or upgrade.
- **"Only agency owners can change the plan."** or **"Only agency owners can change billing details."** Ask your
  agency owner.
- **"You already have a subscription. Cancel it first to switch plans."** Use the buttons on the **Subscription** card
  to switch between Starter and Pro.
- **"You can switch plans after your free trial."** Wait until the trial ends.
- **"Add your billing details (state, and GSTIN if you have one) first."** Fill in billing details before paying.
- **"Choose your state"** or **"Enter your registered address (it goes on your GST invoice)"** Fill in the missing field.
- **"Online billing isn't switched on yet. Contact ASR to change your plan."** or **"To change plans, contact ASR."**
  Plans can't be bought online right now. Contact the platform team.
- **"The payment didn't go through, so you haven't been charged. You can try again below."** Try again, or use another
  payment method.
- **"We couldn't confirm the payment yet."** If you paid, the plan switches on within a few minutes. Refresh the page
  shortly.
- **"Couldn't reach the billing provider. Please try again in a minute."** A temporary problem with the provider. Try
  again shortly.
