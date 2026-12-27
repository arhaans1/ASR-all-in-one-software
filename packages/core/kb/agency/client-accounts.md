---
title: Client accounts
summary: Create a client account for each business you serve, open it, edit it, pause it, and delete or restore it within 7 days.
area: client_accounts
position: 20
---

A client account is one client business's own workspace: its contacts, pipelines, conversations, calendars, funnels,
automations, payments and team are all separate from every other client. You manage them from **Client accounts**,
the first item in your agency menu (`/agency/<your agency>`).

The page shows one card per account with its name, when it was added, and badges such as **Owner invited, not joined
yet**, **Paused** or **Payment failed: pauses <date>**. The footer of each card says whether it's a **Client business**
or **Our own workspace**, and has a **…** menu.

## Who can use it

Everyone with access to the agency pages sees the list. Other actions need agency permissions (see
[Agency team and roles](/help/agency-team-and-roles)):

| Action | Permission | Built-in roles that have it |
|---|---|---|
| Create a client account | Create client accounts | Agency owner, Agency admin |
| Edit an account: name, time zone, kind, who manages it, the client's app access | Edit client accounts | Agency owner, Agency admin (and every role that can create client accounts) |
| Delete and restore client accounts | Delete client accounts | Agency owner, Agency admin |
| Pause or resume an account | Client plans | Agency owner, Agency admin |
| Rename, change time zone (Settings → Account) | Edit client accounts, or Settings permission in that account | Agency owner, Agency admin, Agency manager (in their accounts) |

Your agency's plan sets how many client accounts you can have (see [Plan and usage](/help/plan-and-usage)).

## Create a client account

1. On **Client accounts**, click **New client account**.
2. Fill in the form:
   - **Business name** (required, at least 2 characters).
   - **Funnel type** (managed client accounts): Free webinar, Paid webinar, VSL call booking, Paid VSL call booking,
     Long-form call booking, CAM, Lead magnet, Lead generation or Start from scratch (or your agency's own list). The
     first one is picked for you. The client's project starts from it straight away; you can change the type later.
   - **Kind**: **Client business** for a client, or **Our own workspace** for your agency's own marketing (and for
     selling client accounts in SaaS mode).
   - **Time zone**: defaults to Asia/Kolkata. Bookings, reports and scheduled sends use it.
   - **Plan** (shown once you have client plans): the plan decides which features the account gets. **No plan** means
     everything your agency has.
   - **Start from a template** (shown once you have templates): copies a saved setup into the new account. **Blank**
     uses the plan's template if the plan has one, otherwise starts empty.
   - **Owner's email**, **Owner's phone** and **Owner's name** (optional): the client's main login. The email and phone
     go together: fill in both, or neither. They can sign in with a WhatsApp code sent to it, so make sure it's their own.
3. Click **Create**.

What happens next:

- The account is created on the plan you picked, so the plan's features apply straight away.
- The template (yours, or the plan's) is loaded. Copied pages are unpublished and automations and funnels are drafts.
  If the template has no pipeline, a starter pipeline is added.
- New accounts also get your agency's Library folders from [Client delivery](/help/client-delivery).
- If you gave an owner's email, they get an invitation email and you land on the account's **Team** page, where the
  invitation shows as pending. They sign in with Google, a password or an email code and become the **Account owner**.
  From then on they can also sign in with a WhatsApp code sent to their phone.
  The invitation link works for 7 days.
- A managed client account gets its project at once: named after the funnel type, in **Onboarding**, with the type's
  tasks, and managed by you. It shows on [Projects](/help/agency-board-chat-and-projects). Self-managed accounts and
  your own workspace get no project.
- If you didn't give an owner's email, you land on that project in the account's **Project overview**.

Clients can also get an account automatically when they buy a product that sells a client plan from your own
workspace. See [Plans and features](/help/plans-and-features).

## Open a client account

- Click the account's card on **Client accounts**, or
- Pick it from the account switcher at the top of the sidebar.

Inside, you see the account's own menu. As agency staff you keep access even if the account is paused for its client.

## Edit an account

1. Click **…** on the account's card, then **Edit**.
2. Change the **Name** (2 to 100 characters), the **Time zone** (start typing, for example `Asia/Kolkata`) or, if you
   can create client accounts, the **Kind**.
3. Click **Save**.

You can also change the name and time zone in the account's own Settings.

**Kind rules:** your own workspace can't be switched to Client business while it sells client plans, and a client
account paid for by a client plan subscription can't be switched to Our own workspace.

## Managed or self-managed

- **Managed by agency**: you run the account with the client. It has onboarding, a project, your Library folders, and
  **Team Chat** with your team.
- **Self-managed by client**: the client runs it alone. It has none of those. Its people can still use **Team Chat** among
  themselves, and they reach you with a support ticket, which you answer in **Support** > **Tickets**. It isn't in your
  Client Hub: open and edit it here.

Switching an account to self-managed closes its chat and calls with you, for both sides, and takes it out of your Client
Hub, with its projects and team notes. Nothing is deleted: switch it back to managed and it's all there again.

## Pause or resume an account

Pausing closes the account to the client's own team. Your agency team keeps access, nothing is deleted, and the
account's published pages, forms and bookings keep working. Only client businesses can be paused, not your own
workspace.

1. Click **…** on the card, then **Pause account** (or **Pause now** if a pause is already scheduled after a failed
   payment).
2. Click **Pause** to confirm.

To bring it back, click **…** then **Resume account**, then **Resume**. A pause you make by hand isn't undone by a
payment. Automatic pauses for failed or cancelled subscriptions are explained in [Plans and features](/help/plans-and-features).

## Delete an account

Deleting doesn't remove anything straight away. The account is closed and kept for 7 days so you can restore it.

1. Click **…** on the card, then **Delete**.
2. Read the warning. If the account is paid for by a client plan subscription, the dialog reminds you that deleting
   doesn't cancel the subscription: cancel it in your workspace's Payments first.
3. Type the account's exact name in **Type "<name>" to confirm**.
4. Click **Delete account**.

While deleted:

- Nobody can open it, and its team's access is closed.
- Its pages, forms, booking links, checkout, webinars, custom domains and chat widget stop working.
- Nothing more is sent from it: broadcasts, automations and scheduled messages stop.
- Any support access given for it is revoked.
- People whose only access was this account see "This account was closed" after signing in.

After 7 days it's deleted for good, with all its contacts and data.

You can also delete an account from its own Settings, which takes you back to **Client accounts** afterwards.

## Restore a deleted account

Deleted accounts are listed under **Deleted client accounts** at the bottom of **Client accounts** (only for people who
can delete accounts), with the date each was deleted and the date it will be removed for good.

1. Click **Restore** next to the account.
2. Confirm with **Restore**.

Its team can sign in again and its pages, forms and booking links work again. A restored account counts toward your
plan's client account limit.

## How it connects

- [Plans and features](/help/plans-and-features): each account's plan and one-off feature changes.
- [Templates](/help/templates-and-snapshots): start accounts from a saved setup, or load one into an existing account.
- [Agency team and roles](/help/agency-team-and-roles): which of your team can work in which accounts.
- [Agency reports](/help/agency-reports): every account's leads, bookings and sales side by side.
- Inside the account: [Getting started](/help/getting-started) and [Account team](/help/account-team) for the client's
  own people.

## Use it from AI apps (MCP)

- `list_agency_clients`: the agency's client accounts.
- `create_client_account`: creates a client account the way the **New client account** dialog does, in one call:
  name, time zone, kind, who manages it, app access lock, funnel type, plan, template, and the owner's email, phone and
  name (email and phone together; the owner gets the invitation email). A managed client account gets its project straight away. Plan limits apply.
- `update_client_account`: renames an account, changes its time zone or its kind.
- `delete_client_account`: deletes (archives) an account. Needs the exact name as confirmation. Restorable for 7 days.
- `list_deleted_client_accounts`: deleted accounts that can still be restored, with the date each is removed for good.
- `restore_client_account`: restores a deleted account within 7 days.

## Troubleshooting

- **"Your Free plan allows 1 client account. Ask your platform admin to upgrade."** (or the same for another plan) You've
  reached your agency plan's limit. Delete an account you don't need or ask for a bigger plan. This also applies when
  restoring.
- **"Type the account's name exactly to confirm."** The text you typed doesn't match the name. Copy it from the card.
- **"This workspace sells client plans (… live). Archive its client-plan products in Payments and end the
  subscriptions of the client accounts they pay for first."** Your own workspace still sells client accounts. Archive
  those products and end the subscriptions first.
- **"It was deleted 7 days ago and can no longer be restored."** The account is gone for good.
- **"Restore the agency first."** The whole agency is deleted; only the platform team can restore it.
- **"You don't have permission to delete client accounts."** Ask an agency owner for the "Delete client accounts"
  permission.
- **"Only client accounts can be paused."** Your own workspace can't be paused.
- **The owner never got the invitation.** Open the account's **Team** page and use **Resend** or **Copy new link** on
  the pending invitation, then send the link yourself.
- **"This phone number is already used for sign-in by another account."** (or it's on another pending invitation) Each
  person needs their own number. Check the owner's phone.
- **"Needs attention" at the top of the page.** It lists checkouts that were paid but didn't create an account (for
  example, the buyer was already a client, or your account limit was reached) and client requests for locked features.
  Handle each one, then click **Dismiss** or **Done**.
