# Push notifications

Phone and desktop notifications for the team, through the browser's own Web Push (no app store app, no paid
service). The ASR CRM phone app gets the same notifications through Apple's and Google's push services
(docs/MOBILE-APP.md): every sender goes through `deliverPushes` in `packages/core/src/push.ts`, which sends to a
person's browsers and phones alike, each only when its keys are set. Each person turns them on per device at **Your account → Notifications** (`/account/notifications`).

## What is sent

- **New messages** from contacts in Conversations, to the people listed below: one notification per conversation,
  grouped while it's unread ("3 new messages. Latest: …"), titled with the contact's name and channel. Tapping it opens
  the conversation (`/s/<account>/conversations?c=<id>`).
- **Team alerts** (`team_notifications`: a WhatsApp (QR) number that stopped working, social post failures and
  approvals, @mentions in notes and docs), with the alert's own link. Alerts older than an hour are never pushed.

### Who gets an account's alerts

An alert about one client account goes only to the people **on that account** (migration 1536): an active membership on
that very account, so its own team, or agency staff assigned to it. Agency-wide access isn't enough: the agency's owners
and admins, and super admins, hear about an account only when they're on it. When nobody on the account fits, nobody is
told; there's no fallback to the agency. The same people get it in the app, by push (browser and phone app) and by email,
because all three send the same `team_notifications` rows.

| Alert | Who |
|---|---|
| Contacts' messages | the account's own team only (below) |
| WhatsApp (QR) number unlinked or down | its owner and people with "Edit settings", on the account |
| Social posts (approval asked, decided, failed) | approvers / the post's author, else publishers, on the account |
| Assignments handed in | people with "Edit courses", on the account |
| Community rewards for the team | people with "Moderate", on the account |
| Comments on your doc or sheet, replies in your thread | the author and the thread's people, on the account |
| "Notify team" in automations (email, WhatsApp) | "admins": the account's own admins; contact's owner and calendar's host: on the account |

**Someone named by a person still hears**, on the account or not: an @mention in a note, doc or sheet, the people picked
in a form's notifications or a "Notify team" step, a typed address or number, and whoever a booking is assigned to.

Meeting recordings (docs/NOTETAKER.md) alert nobody.

**The agency's own alerts** aren't an account's and go to the agency as before: Client Hub chats, calls and callbacks,
support tickets, onboarding forms submitted or finished (to the assigned staff or project manager, else the owners and
admins), domains that need attention, and AI budgets.

### Who gets a contact's messages

`app.conversation_alert_recipients` (migrations 1531 and 1536) decides, each person once:

1. **The client account's own owners**: an active membership on that very account with the role Account owner
   (`sub_owner`) and all records in scope. Account admins aren't owners; they come under 2.
2. **Whoever the lead is assigned to**: the conversation's assignee, the contact's owner or another assignee of it.

Both only if they are on that account's own team (`sub_account_members`) and can open Conversations there
(`conversations.view`, the account's plan and state, as `app.can` checks). An agency's owners, admins and assigned staff
who aren't on the account's team get nothing, even when they own the lead or it's assigned to them (whoever adds a
contact owns it); to get an account's messages, they're added to its team. An unassigned lead in an account without an
Account owner therefore tells nobody. The agency's own alerts (Client Hub, tickets, onboarding) don't go through this.

A trigger on `messages` (`conversation_message_alert`, inbound rows only, so every channel: WhatsApp API and QR, email,
website chat, Facebook, Instagram) adds to one `team_notifications` row per person and conversation (kind
`conversation_message`, `message_count`). Outgoing messages, notes, messages from blocked contacts and mail older than 10
minutes (a sync) make none. A failure there never stops the message from being saved.

- **In the app**: under "New messages" at the top of the account's pages (up to 5, not in Conversations itself), read
  through RLS, which also needs the conversation to be visible to the person. Emailed only when someone turned that on, and left out of the activity
  log. Opening the conversation, marking it read or blocking the contact clears everyone's (unread is the team's);
  dismissing one is only the person's own.
- **Push**: right after the webhook that saved the message (`kickConversationPush` in `after()`: WhatsApp API, website
  chat, Facebook / Instagram, email replies through Amazon SES), with urgency high. WhatsApp (QR) and connected mailboxes
  arrive outside the web app, so the tick sends those within a minute. `app.conversation_push_claim` marks each one sent
  in the same statement, and leaves out what was read meanwhile and anyone who isn't a recipient any more.

## Notification settings

Each type of notification has three switches: **Push** (the person's devices), **Email** (their sign-in email) and **In
app** (the top of the account's pages). The first level with a choice wins:

1. the person's own, for every account they're on (**My profile → Notifications**, `notification_preferences`);
2. the account's, for its own team (**Settings → Notifications**, `notification_defaults` with `level` `account`; needs
   "Edit settings");
3. the agency's, for that one account (**Agency settings → Client notifications**, `level` `agency`; agency owners);
4. the type's default, which is how each alert worked before there were settings.

Saving a page stores only the switches that were changed; the rest keep following the next level, so a default changed
later still reaches everyone who didn't choose. "Use defaults" / "Undo changes" forgets that level's choices.

**The list of types is one place**: `packages/core/src/notification-types.ts` (key, group, label, description, defaults).
The screens and MCP tools draw it and `notification_types` in the database holds the same keys and defaults. To add a
type: add the entry, print the seed (`packages/core/scripts/notification-types-seed.ts`) into a migration (a test checks
they match), and insert `team_notifications` rows with that `kind`. Nothing else needs to know about it.

The trigger `app.team_notification_settings` applies the switches to every new `team_notifications` row, whoever makes it:
it sets `email` and `in_app`, marks the row pushed when push is off, and makes no row when all three are off. Who is told
is decided before that and isn't changed by settings. Contacts' messages use the type of their channel (`message_whatsapp`,
`message_email`, `message_social`, `message_other`; column `type`, the `kind` stays `conversation_message`). With email on
for them, a conversation is emailed once until the person has read it. Team Chat, Client Hub and calls aren't on the list;
Team Chat's mute is for its own chats.

The jobs tick sends alerts and anything left over every minute (`runPushNotifications` in `packages/core/src/push.ts`,
after the team alert emails). `app.push_due` hands out what's due and marks it sent in the same statement, so two ticks
never send the same thing; nothing older than an hour is pushed. After each send `app.push_sent` records the result: a device the push service says is gone
(404 / 410) is removed, as is one that failed ten times in a row.

## Appointments and forms

Bookings and form submissions make `team_notifications` rows by database trigger (`app.appointment_alert`,
`app.form_submission_alert`), so it doesn't matter where they came from: a booking page, the team, an automation, an AI
app or a connected calendar. A trigger that fails only logs a warning; the booking or submission is always saved.

| Type | When | Who |
| --- | --- | --- |
| `appointment_booked` | Booked, or a paid booking's payment went through | The host (assigned person, else the calendar's owner; everyone on a collective calendar) and the contact's owner and assignees |
| `appointment_rescheduled`, `appointment_cancelled`, `appointment_no_show` | The booking moves, is cancelled or is marked as a no-show | The same people |
| `form_submitted` | A form is sent (with its AI answer check on: once the lead is let through, never for a turned-down one) | The contact's owner and assignees, and the account's owners |

`app.account_alert_recipients` picks them by the account's usual rules ("Who gets an account's alerts"): on that account,
with the permission, not while it's paused or locked for onboarding. A host who works there only through the agency hears
too. When nobody is named, the account's owners are told. Nobody is told about what they did themselves, and bookings
already over when they're added aren't news. By default they push and show in app; emails are off.

Tapping one opens the contact with `?appointment=<id>` or `?submission=<id>`: a card at the top shows the booking, its
answers and everything they sent in forms. Types marked `update` in the list show in app as one quiet "updates" line
instead of a warning each.

## Sales and payments

Everyone on the account who can see Payments (`payments.view`; its owners and admins have it) hears, with the amount,
product and buyer. The agency's people hear only when they're on that account. Whoever wrote the payment down or asked
for the refund isn't told about it.

| Type | When | Opens |
| --- | --- | --- |
| `sale` | An order is paid: a checkout, an upsell, a paid booking, or a subscription's first payment | The order |
| `payment_received` | An invoice is paid (online, or written down by hand), or a renewal or later instalment goes through | The order or the invoice |
| `payment_failed` | A renewal or instalment fails (`subscription_payment_failures`) | The contact |
| `payment_refunded` | A refund goes through, made in the app or at the gateway | The order |

A one-time checkout that isn't finished isn't an alert: nobody was charged, and the buyer often tries again.

**The sale sound.** On phones with the app a `sale` push plays its own short "cha-ching" (docs/MOBILE-APP.md). Each person
can switch it off under My profile → Notifications (`notification_preferences.sound`); the sale then arrives with the
ordinary sound. Browsers can't play a custom sound for a push.

## Deals and tasks

| Type | When | Who |
| --- | --- | --- |
| `deal_won` | A deal is marked won, or moves to a stage with "won" in its name; once per win, not for deals imported as won | The deal's owner, the contact's owner and assignees, and the account's owners |
| `task_assigned` | A contact's task or a project's task is given to someone (a project filled in at once gives one alert) | That person |
| `task_due` | A contact's open task reaches its due time (`app.task_due_alerts`, every minute) | The person it's assigned to |

## How it works

- `push_subscriptions`: one row per device (the browser's push address and keys, a label such as "Chrome on Android"),
  personal like a person's own calendar connection: each person sees and removes only their own (RLS on `user_id`).
  Saving goes through `app.push_subscribe` only, which takes the signed-in person, refuses push addresses that aren't a
  browser push service (`app.push_endpoint_ok`: Google FCM, Mozilla, Apple, Microsoft WNS) and keeps 10 devices each.
  A browser that signs in as someone else moves to them.
- Payloads are encrypted for the device (RFC 8291, aes128gcm) and signed with the server's VAPID key (RFC 8292), with
  `node:crypto` only. The push service only sees ciphertext.
- Client Hub / Team Chat messages and DMs aren't sent by this tick: they go out right after they're posted, with
  urgency high, and carry their topic so a device that's showing it skips the notification (docs/COMM-HUB.md "Push").
- `public/sw.js` shows the notification and, on a tap, focuses an open tab (or opens one) at the notification's link.
  Links are always paths in the app (`//host` is refused). Where the system supports app badges, the installed
  app's icon shows how many notifications are waiting; opening the app clears it.
- **Look**: ASR Media Pro's icon beside each notification (`public/icon-192.png`) and its mark alone in the status bar
  (`public/brand/push-badge.png`, white on transparent: Android draws only the badge's shape). A push about a white-label
  agency's screens (a link under `/agency/<id>/` or one of its clients' `/s/<id>/`) carries that agency's own app icon
  instead (`icon`: the installed app's `/api/app-icon?…`, from `pushIcons` with `app.auth_email_brand` /
  `app.sub_account_email_brands`), only when the agency has its own logo, and then no ASR badge; the service worker
  takes it only as a path in the app. Changing the built-in icons means bumping `VERSION` in `sw.js` so installed phones
  drop the old cache.
- On iPhone and iPad, Web Push only works in the installed app (Share → Add to Home Screen, iOS 16.4+); the page says so. Notifications are optional everywhere.

## Setup (once)

1. Make a VAPID key pair (any machine with the repo):

   ```bash
   node -e "const c=require('crypto').createECDH('prime256v1');c.generateKeys();console.log('VAPID_PUBLIC_KEY='+c.getPublicKey('base64url'));console.log('VAPID_PRIVATE_KEY='+c.getPrivateKey('base64url'))"
   ```

2. In Vercel (Production and Preview) set `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (sensitive), and optionally
   `VAPID_SUBJECT` (`mailto:support@yourdomain` or the app's https address; the app's address by default).
3. Redeploy. Until both keys are set the page says notifications aren't set up and the tick sends nothing.

Changing the keys later makes every saved device stop working (the browsers subscribed with the old public key);
people turn notifications on again and the page replaces the old subscription.

## MCP

`list_my_push_devices`, `remove_my_push_device`, `send_test_push_notification` (docs/MCP-TOOLS.md "Your notifications").
Turning notifications on needs the browser itself, so it stays in the app.

`get_my_notification_settings` and `set_my_notification_settings` are the person's own switches by type;
`get_notification_defaults` and `set_notification_defaults` an account's defaults (`level` `account` or `agency`).

`list_my_push_devices` also lists phones with the app (`type` `phone_app`), and the other two work for them too.
