---
title: Templates (snapshots)
summary: Save one client account's setup as a template, start new accounts from it, load it into existing accounts, push updates, and share it with other agencies.
area: templates
position: 50
---

A template (called a snapshot in some other CRMs) is a saved copy of one client account's setup: its custom fields and
values, pipelines, forms, pages, funnels and automations. Set up one account the way you like it, save it as a
template, and start every similar client from it. You find them under **Templates** in the agency menu
(`/agency/<your agency>/templates`). Old links to "Snapshots" still work and open this page.

Templates never copy contacts, conversations, payments, orders, connected accounts or domains.

## Who can use it

- Everyone on the agency team can see the templates list.
- Creating, loading, refreshing, pushing, sharing, importing and deleting templates needs the **Templates** permission
  (agency owners and admins by default).
- Picking a template when you create an account needs **Create client accounts**.

## What a template can include

When you save a template you choose what to copy:

- **Custom fields**
- **Custom values**
- **Pipelines and stages**
- **Forms**
- **Pages (as unpublished drafts)**
- **Automations (as drafts)**
- **Funnels (as drafts, with their pages, forms and automations)**

Anything a picked item depends on comes along. For example, a funnel brings its pages, forms, automations, pipelines,
custom fields and custom values; automations bring the forms, pipelines and custom fields they use.

**Not copied:** contacts, conversations, payments, orders, connected accounts, domains, calendars, courses, webinars,
products and WhatsApp templates.

A template is a frozen copy of the account as it was when saved, up to 5 MB.

## Save a template

1. On **Templates**, click **New template**.
2. Enter a **Name**, for example "Clinic starter".
3. In **Copy from**, pick the client account.
4. Under **Include**, tick what to copy.
5. Click **Save template**.

The template card shows where it came from, the date, its version, how many accounts have copies of it, and badges
with what's inside (for example "3 forms", "2 automations").

## Start a new account from a template

1. On **Client accounts**, click **New client account**.
2. In **Start from a template**, pick the template.
3. Fill in the rest and click **Create**. See [Client accounts](/help/client-accounts).

You can also attach a template to a client plan in [Plans and features](/help/plans-and-features), so every new account
on that plan starts from it.

In the new account, every copied item is a fresh copy, and links between copied items point at the copies (for example
an automation triggered by the template's form is triggered by the new account's copy of that form). Pages are
unpublished and automations and funnels are drafts, so nothing goes live until you check it and switch it on.

## Load a template into an existing account

1. On the template's card, click **Load into an account**.
2. Pick the **Client account**.
3. Click **Load template**.

The template's items are added next to what the account already has, as drafts: pages unpublished, automations and
funnels off. Nothing in the account is changed or removed:

- Custom fields and custom values the account already has (same key) keep the account's own.
- A page address that's taken gets a number added (`-2`, `-3`, …), and a funnel name that's taken gets "(2)", "(3)", ….
- Loading twice adds a second copy.
- Automations with an inbound webhook trigger get a new webhook address in every copy.

## Refresh a template

When you've improved the source account, update the template from it:

1. On the template's card, click **Refresh from <account>**.
2. Confirm. The template is saved again as it is in that account now, with the same kinds of items, as the next
   version.

Accounts made from the template don't change until you push the update. Templates whose source account was deleted, or
that were imported from another agency, can't be refreshed.

## Push an update to accounts

The **Push update** button shows once accounts have copies from the template (made from it, or loaded with "Load into
an account"). Accounts made before this tracking existed need the template loaded once to start.

1. On the template's card, click **Push update**.
2. Under **Accounts made or loaded from this template**, tick the accounts to update. Accounts on an older version are
   ticked for you; accounts already on the latest show "up to date". The template's own source account can't be pushed to (it already
   has the items).
3. Click **Push to <n> accounts** (up to 100 at a time).

What a push does, per account:

- Items **nobody changed in the account** are updated from the template.
- Items **the account changed** are kept as they are.
- New items in the template are added as drafts. A copy the account deleted is added again.
- **Switched-on or paused automations** and **published funnels** aren't touched, and a published funnel gets no new
  steps.
- **Pages** get the new draft. A published page keeps its address, title and live content, so visitors see the change
  only when someone publishes it again.
- **Forms, custom fields, custom values and pipelines** have no draft, so their updates show at once.
- Nothing is ever deleted, and keys, addresses, funnel names, statuses, checklists and webhook addresses are never
  overwritten.

The results list each account with how many items were updated, added, kept (changed in the account) and left alone
(switched on or published). An account that fails shows "Not updated: <reason>" and the others carry on.

## Share a template with another agency

1. On the template's card, click **Share**.
2. Click **Turn on share link**.
3. Click **Copy the link** and send it.

Anyone with the link who manages templates in another agency can import a copy into their agency, as the template is
when they import it. Later refreshes of your template don't change copies already imported.

Secrets aren't shared: webhook secrets, custom webhook header values and custom values' values are left empty in the
copy.

- **New link** makes a new link; the current link stops working.
- **Stop sharing** turns the link off.
- Deleting the template also stops the link.

## Import a template someone shared with you

Either open the link they sent (sign in if asked), check the template's name, contents and the sharing agency, choose
your agency in **Import into** and click **Import template**; or:

1. On **Templates**, click **Import from a link**.
2. Paste the **Share link**.
3. Click **Import template**.

The copy is listed as "Imported from <template> · <agency>". It has no source account, so it can't be refreshed, but it
loads, starts accounts and pushes like any other template. If you already have a template with that name, " (shared)"
is added. Before switching on imported automations, re-pick anything the template didn't copy (calendars, products,
people) and fill in the empty custom values.

## Delete a template

Click the bin icon on the template's card and confirm. Accounts already made from it keep their setup. If a plan loads
it, new accounts on that plan start blank. The name becomes free to use again.

## Things to check after loading a template

Copied automations and pages that point at things a template doesn't copy keep pointing at the original account's
items. Re-pick these before switching anything on:

- calendars, products, courses and webinars;
- WhatsApp message templates;
- assigned users.

Templates also don't copy the account's brand kit.

## Duplicating a whole account

There's no single "duplicate account" button. To copy one client's setup into a new account, save it as a template and
create the new account from that template. To copy one item inside an account (an automation, form, page, funnel,
broadcast, email template, course or product), use its **Duplicate** button in that account; the copy is a draft where
that applies.

## Troubleshooting

- **"That account is too big for a template (5 MB)."** Include fewer kinds of items, or save several smaller templates.
- **"Pick at least one thing to copy."** Tick at least one item under **Include**.
- **"Name the template."** Enter a name.
- **"Push to up to 100 accounts at a time."** Push in batches.
- **"The account this template was made from is gone, so it can't be refreshed."** Save a new template from another
  account.
- **"This share link no longer works: ask for a new one."** or **"This link doesn't work"** The template was deleted or
  its link turned off or replaced.
- **"This template is already in your agency."** It's your own template, or you've already imported it.
- **"That isn't a template share link."** Paste the whole link that ends in `/templates/shared/…`.
- **"You need to manage templates in an agency to import this."** Ask your agency owner for the Templates permission.
- **An imported automation doesn't work.** Re-pick calendars, products and people, fill in custom values and webhook
  secrets, then switch it on.
