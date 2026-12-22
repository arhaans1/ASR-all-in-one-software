# Conversations: two-way email

Each contact has one conversation (email, WhatsApp, notes). Email reaches a thread in three ways:

| What | How it gets there | Shown as |
|---|---|---|
| Emails sent from the app (replies, automations, broadcasts) | Sent with built-in email (Amazon SES) or the account's own SMTP | Outbound, with the sender's name |
| Replies from contacts | The connected mailbox's **INBOX**, read over IMAP | Inbound |
| Replies the client sends from Gmail / Outlook itself | The connected mailbox's **Sent folder**, read over IMAP | Outbound, **“Sent from mailbox”** |
| Replies to built-in emails, with no mailbox (default for built-in email) | Amazon SES receiving on a signed reply address; see `docs/AMAZON_SES.md` → *Receiving replies* | Inbound |

**Send as → Email** is offered whenever the account can send email: with built-in email (the default, no
channel to connect) once the service is set up, or with the account's own SMTP connected
(`canSendEmail`, the same rule `sendMessage` applies). Booking notifications use the same check.

## Connecting a mailbox (IMAP)

Go to **Conversations → Channels → Two-way email (IMAP)**.

- The login is checked before saving, and the password is stored encrypted (`messaging_channels.encrypted_secret`).
- Only public servers are allowed, on port 993 or 143.
- Gmail and Zoho need an app password.
- Only mail from the moment of connecting is imported, for both INBOX and Sent.

## Sync rules (`packages/core/src/imap-inbox.ts`, `runInboxSync`)

- **When it runs:** the jobs tick syncs mailboxes not synced in the last 2 minutes, five per run.
- **Read-only:** every folder is opened with EXAMINE, so nothing is marked as read, moved or deleted.
- **Limits:** up to 25 new messages per folder per run, each up to 2 MB.

**INBOX**
- Mail from contacts is matched by the From address.
- New senders become contacts only when **create contacts** is on.
- Auto-replies, newsletters and bounces are skipped, and so are copies from the mailbox's own address.
- Quoted history is cut off.
- Files are saved to the private `attachments` bucket. Anything not saved is listed by name.

**Sent folder**
- **Finding the folder:** the one flagged `\Sent` (RFC 6154 special use). If none is flagged, a usual name: `[Gmail]/Sent Mail`, `Sent`, `Sent Items`, `Sent Messages`, `INBOX.Sent`. The path is remembered in `settings.sentPath`, and looked up again if it disappears.
- **Which contact:** the email goes to a contact it was sent to (To, then Cc).
  - When several recipients are contacts, the thread it replies to wins. That thread is found by `In-Reply-To` / `References`, matched against stored Message-IDs.
  - Recipients who aren't contacts are skipped. Sent mail never creates contacts.
- **No duplicates:**
  - Each email is stored once per mailbox (`provider_message_id` = `<channel id>:<Message-ID>`).
  - Copies of emails the app itself sent through the mailbox's SMTP are skipped. The app stores the Message-ID it set as the message's provider id. Gmail, for example, saves those copies to Sent.
- **How it's stored:** outbound, status `sent`, `origin = 'mailbox'`, with no sender.
  - Quoted history is cut off.
  - Files are saved only after the email was stored, so skipped copies aren't uploaded.
  - Sent mail doesn't mark the thread unread and doesn't stop "they replied" goals.
- **Server-only functions** (`app_service`):
  - `app.record_mailbox_sent_email`
  - `app.set_mailbox_message_files`
  - `app.set_imap_sent_state` (the folder path and UID position in `messaging_channels.settings`)

## Snippets

Saved replies for questions the team answers often (price list, directions, how to pay). **Conversations →
Snippets** lists them; in a conversation, the **Snippets** menu next to "Send as" drops one into the message box at
the cursor, with merge fields filled for that contact, and you can edit it before sending. A snippet's email subject
fills the subject only when it is empty.

- Merge fields: `{{contact.*}}` (including custom fields), `{{custom_values.*}}`, `{{location.name}}`, `{{location.phone}}`, `{{location.address}}`,
  `{{agency.name}}`, `{{right_now.*}}` (in the account's time zone), and the person inserting it: `{{user.name}}`, `{{user.first_name}}`,
  `{{user.email}}`. Fallbacks work: `{{contact.first_name | there}}`.
- Table `message_snippets` (migrations 0232/0233), shared by the account's team: **Open conversations**
  (`conversations.view`) reads them, **Send messages** (`conversations.send`) adds, changes and deletes them. The
  account and author are fixed once written; changes are audited.
- Code: `packages/core/src/snippets.ts` (`fillSnippet` renders them), the page in
  `apps/web/src/app/s/[subAccountId]/conversations/snippets`.
- MCP connector: `list_snippets`, `fill_snippet` (ready to send with `send_message`), `create_snippet`,
  `update_snippet`, `delete_snippet`.

## Insert a link

Like GoHighLevel's payment-link and calendar-link buttons in the inbox, the **Links** menu next to Snippets drops one
of the account's public links into the message box at the cursor (with a space before it when it would run into the
text), on any channel, for the contact to open:

- **Payment links:** active products (`/pay/<product>`, the product's checkout);
- **Booking calendars:** active calendars (`/book/<calendar>`), with the contact's name, email and phone in the link so
  the booking form is already filled in (docs/CALENDARS.md "Fill in the visitor's details"; none for WhatsApp groups);
- **Forms:** active forms (`/f/<form>`);
- **Pages:** published pages (`/p/<account>/<address>`), newest first;
- **Webinars:** published webinars (`/w/<webinar>`, registration);
- **Trigger links (tracked):** the account's trigger links (Automations), as this contact's own signed copy
  (`/l/<token>`, the same as `{{trigger_link.<slug>}}` in automations), so their click is recorded on them and can start
  "Trigger link clicked" automations.

Up to 50 of each, on the app's address like the "Copy link" buttons elsewhere. The list is read as the person, so it
only has links from modules they can open (Payments, Calendars, Pages & websites, Webinars, Automations); the menu is hidden when
there are none, and with an approved WhatsApp template. Code: `listShareLinks` and `shareLinksForContact` in `packages/core/src/share-links.ts`.

## Request a payment

GoHighLevel's Text2Pay: **Request payment** in the composer (people with "Manage payments" in an account with
Payments; not on internal notes or with an approved WhatsApp template) opens a short form: what it's for, the amount in
rupees and GST (none, or 5 / 12 / 18 / 28% added on top, which needs the GSTIN in Business profile). **Add payment
link** then:

- makes a one-line invoice for the conversation's contact (Payments → Documents, numbered like any invoice; non-GST when
  no GST is picked) and marks it sent;
- with a payment gateway connected, turns on its payment link, so the contact pays online (Razorpay first) and the
  invoice marks itself paid; without one, the invoice shows the bank details as usual, and the form says so ("No payment
  gateway is connected…") with a link to the gateways on Payments;
- puts a ready message with the invoice's link into the reply box ("Here is your payment link for Coaching call
  (₹2,000.00): …"), and an email subject when it's empty. Nothing is sent until the person sends the reply, on any
  channel. Invoice payment reminders apply as set in Document settings.

Everything happens as the person (row-level security on documents applies), in one go: an error (no GSTIN for a GST
amount, say) leaves no invoice behind. Code: `createPaymentRequest` and `canRequestPayment` in
`packages/core/src/payment-request.ts`. MCP: `request_payment` (`contact_id`, `description`, `amount` in rupees,
`gst_rate`, optional `channel` to also send the message to the contact) returns the invoice's number, total, link and
the message.

## Email signature

- Each person writes their own signature under **My profile → Email** (`/account/email`; the old `/account/signature` redirects there): plain
  text, up to 1000 characters, one for every client account they work in. Empty removes it.
- In the composer, an email shows **Add my signature** (ticked); the signature goes under the message after a blank
  line when it's sent or scheduled, so the thread shows exactly what the contact got. Untick it for a quick reply.
  Without a signature the composer links to the page instead.
- Only inbox emails: notes, WhatsApp, broadcasts, automations and the MCP tools don't add it (`signature` is false
  unless the composer asks). The AI connector can read and change the person's signature (`get_email_signature`,
  `set_email_signature`).
- Database: `profiles.email_signature` (0379, with a length check); `profiles_update` already limits people to their
  own row. Code: `packages/core/src/email-signature.ts` (`getEmailSignature`, `saveEmailSignature`, `withSignature`),
  used by `queueMessage`.

## Send later

Tick **Send later** in the composer, pick a date and time (in the account's time zone, Settings) and press the
calendar button. The message waits at the bottom of the thread under **Scheduled** until then and doesn't move the
conversation up the inbox; it goes out from the every-minute tick, lands in the thread at the time it was sent, and
counts towards usage then. Up to 90 days ahead.

- **Cancel**: whoever scheduled it, or an admin of the account (`app.cancel_scheduled_message`). Cancelled messages
  stay in the thread, marked cancelled.
- **Checked again when it goes out**: the contact's current email / phone is used; Do not disturb blocks it
  (docs/CONTACTS.md); a free-form WhatsApp API message needs the 24-hour window to still be open (it's refused up front
  if the window will have closed by then; schedule an approved template instead, which works any time). A message that
  can't go out is marked failed with the reason.
- Not for internal notes or messages with files (send those now).
- Database: `messages.scheduled_for` and `messages.template` (a scheduled template send), statuses `scheduled` /
  `cancelled` (migrations 0240/0241). People can insert a scheduled message only with a future time; there's still
  no UPDATE on messages for users. `app.messages_scheduled_due` (server only) claims due messages with
  `FOR UPDATE SKIP LOCKED`, moves them to `queued`, records usage and returns the contact's current address;
  `runScheduledMessages` in `packages/core/src/conversations.ts` sends them.
- MCP connector: `send_message` takes `send_at`; `cancel_scheduled_message`; `get_conversation` shows `scheduledFor`.

## Mention a teammate in a note

Like GoHighLevel's internal comments: in an **Internal note**, write `@` and their name (or pick them from **@ Mention**
next to the message box) and they get an alert at the top of the app, and by email once from the every-minute tick,
with a link straight to the note. Only people who work in the account and can open its conversations are told; the
writer never is, and each note alerts once. Names match whole and in any case ("@asha rao"); the longest name wins
when one starts another. Saved as the person (RLS); `app.notify_note_mentions` (signed-in people, their own note
from the last 10 minutes) writes the `team_notifications` rows, kind `note_mention` (migration 0396,
`packages/core/src/note-mentions.ts`).

## Cc and Bcc

When sending an email from a thread, press **Cc / Bcc** next to the subject to add copies: addresses separated by
commas (or semicolons or spaces), up to 10 Cc and Bcc in all. Everyone sees the Cc addresses; Bcc addresses get the
email without the others seeing them. The thread shows "Cc: … · Bcc: …" under the subject (only your team sees the
Bcc).

- Works with the built-in email (Amazon SES: Cc / Bcc in the destination) and a connected mailbox (SMTP).
- Checked when you send: each address must be valid, the contact's own address can't be a copy, and repeats are
  dropped. Addresses that bounced or marked the account's email as spam before are left out when it goes out (the rest
  still get it). Not with **Send later** yet.
- Every recipient counts as one built-in email in the account's sending limit and usage, as Amazon SES counts them.
- Replies come back into the contact's thread as usual (docs above: the contact is found by To, then Cc).
- Database: `messages.cc` and `messages.bcc` (text arrays, migration 0390). Code: `parseCopies` and `queueMessage` in
  `packages/core/src/conversations.ts`, `deliverEmail` in `packages/core/src/email-service.ts`.
- MCP connector: `send_message` takes `cc` and `bcc`.

## The Channels page
Conversations → Channels has one tab per kind of channel: **WhatsApp** (the QR numbers and the Business API),
**Email** (your own SMTP and two-way IMAP) and **Website chat and AI** (the chat widget and AI replies). Only the open
tab's section shows (`channels/channel-tabs.tsx`; `role="tablist"`, arrow keys, Home and End move between tabs).

- **In the address:** the open tab is `?tab=whatsapp|email|chat` (WhatsApp when there's none, or an unknown one), so a
  reload or a link opens the same tab. Switching tabs only rewrites the address (`history.replaceState`); every section
  is already on the page, hidden when its tab isn't open, so dialogs and live checks keep their state. Connecting
  something (Connect with Facebook, a QR scan, a saved form) refreshes the page at the same address, so you stay on the
  channel you just connected. Old links to a section (`#whatsapp`, `#email`, `#chat`) open its tab. Links from
  elsewhere open the tab they're about: My profile's "Connect mailbox" (Email), WhatsApp templates' back link
  (WhatsApp), a contact's "Connect one" when email or WhatsApp isn't set up, and the `url` the MCP chat widget and AI
  reply tools return (chat).
- **On each tab:** a small green count of what's connected (WhatsApp: linked QR numbers plus the Business API; Email:
  SMTP and IMAP) or on (chat: the widget and AI replies), and an amber mark when something there needs attention.
  Screen readers hear it with the tab's name ("Email, 1 connected").
- **Above the tabs:** what needs attention, whichever tab is open (the Business API's last error or pending
  registration, disconnected QR numbers, an SMTP or IMAP error), each with **Open** for its tab.
- **Phones:** the tab row scrolls sideways inside itself if it must (the chat tab is "Chat and AI" there), never the page.

Team members who aren't admins see only their own WhatsApp (QR) number, with no tabs.

## WhatsApp (QR) numbers

A client account can link several WhatsApp (QR) numbers, like WAGHL's "unlimited WhatsApp" and number selection: each team member links their own phone, and the account keeps one **default** number. The line an account had before became its default (migration 0264). The official WhatsApp API channel is unchanged (one per account).

- **Conversations → Channels:** everyone who may send messages sees the WhatsApp (QR) card. Each number is a card: phone with its flag, owner (or "Shared line"), connected / down since (`settings.connectedAt`, `downSince`), status, a star on the default, **Reconnect** / **Scan QR** and **Disconnect** (asks first).
  - Above the cards: tiles for numbers, connected, need connecting and messages sent in the last 30 days (`sent30d`, from `messages.messaging_channel_id`).
  - **Connect a number** opens a three-step window (`channels/whatsapp-qr.tsx`): **Country** (filled in from the person's location via `/api/geo` for a new number; and, for admins, whose number), **Scan QR** (polls the worker every 3 s), **Connected** (the number that linked). Reconnect opens it at the QR step.
  - The country is saved on the line (`settings.country`; `wa_qr_set_state` keeps it). Sending from that line, a contact phone without a + code gets that country's code (`qrRecipient` in `deliverWhatsAppQr`); lines without a country send numbers as saved, as before. Only admins change an existing line's country (RLS on updates).
  - Team members link, reconnect and unlink only their own number. Non-admins see just this card ("Your WhatsApp").
  - Admins (people who manage the account) add numbers for anyone or a shared line, give a number to a team member (**Owner**), unlink any number and star the default.
  - V1: one owner per number, and one number per person.
- **Limit:** 5 numbers per account (`QR_NUMBER_LIMIT`, and `app.whatsapp_qr_limit()` in a trigger). Each linked number is a WhatsApp Web session on the worker's 1 GB server; more need a bigger server (apps/wa-worker/README.md "Sizing").
- **Which number sends (first linked match, `app.whatsapp_qr_route`):**
  1. The number picked for it: the inbox's **From** picker (shown when the account has 2+ numbers), the MCP `send_message` `whatsapp_number_id`, or a "Send WhatsApp (QR)" step's **Send from: this number**.
     A step set to **the booked closer's number** (`qrFrom: "closer"`) goes there next: `app.workflow_closer(enrollment)` gives the appointment's `assigned_user_id`, else its calendar's owner. The appointment is the one that started the run (an "Appointment …" trigger: that contact's appointment on the trigger's calendars whose event time is closest to the run's start, within a day), else the next upcoming booked one, else the latest. Then the contact owner's number.
     A step set to **the contact owner's number** goes there next.
  2. Booking confirmations and reminders: the booked team member's number (`appointments.assigned_user_id`, else the calendar's owner).
  3. The number the thread **sticks** to: the one the contact last wrote to, or the last number that sent successfully.
  4. The contact owner's number.
  5. The person sending it (from the inbox).
  6. The account's default.
- **Fallback:** if that number is down, or the worker can't send, the message goes from the default (WAGHL's "Include all failures"). If the default can't send it either, the message fails with "scan its QR code again under Conversations → Channels".
  - The number used is saved on the message (`messages.messaging_channel_id`) and shown under it in the thread.
- **Incoming:** replies still land on the contact's one thread. The thread sticks to the number they came in on and is assigned to that number's owner. The contact's owner doesn't change. Messages to the shared line keep the current assignee.
- **Unknown senders** (migration 1498): by default a number records messages only from people who are already contacts (`app.record_inbound_message` returns NULL otherwise: no contact, conversation or message), like the connected mailbox. The sender is matched by the last 10 digits (`app.phone_key`; the exact number first), so a contact saved as `9876543210` matches `+919876543210`, with or without an email.
  - **Create contacts from unknown numbers** on the number's card (`settings.createContacts`, off by default) adds new people. Its owner or an admin changes it (`app.set_whatsapp_qr_create_contacts`, merged into `settings`); MCP: `set_whatsapp_number_create_contacts`.
  - The official WhatsApp API still adds new senders, and groups that are on still record everyone's messages.
- **Unlinked or down:** the number's owner and the account's admins get an alert at the top of the app, with a **Reconnect** link to Channels, and an email (`team_notifications`, emailed once by the tick: `runTeamAlerts`). Alerts go out when:
  - someone unlinks a linked number in the app (not to the person who did it);
  - the phone unlinks it (WhatsApp → Linked devices → Log out): straight away;
  - it has been disconnected for 15 minutes (the worker keeps retrying meanwhile): once per outage.
- **Rules in the database:**
  - one email / WhatsApp API / mailbox / chat channel per account (partial unique index), many `whatsapp_qr`;
  - one owner per number and one default per account;
  - a phone linked on one line only (a second line with the same phone is set to disconnected with an error);
  - owners must work in the account (`app.can_host_for`).
  - RLS: admins write channels as before; people with `conversations.send` insert and delete only their own QR number (`owner_user_id = auth.uid()`); only admins change the default or owners.
  - Removing a number keeps its threads and messages (their number links are cleared) and passes the default on.
- MCP connector: `list_whatsapp_numbers`; `send_message` takes `whatsapp_number_id`. Automations: the "Send WhatsApp (QR)" step's `qrFrom` is `"auto"` (the routing above), `"owner"`, `"closer"` or a number's id.
- **Worker:** unchanged. It already keeps one session per channel id and resumes every linked number after a restart.
- **Alerts to a team member's own phone** (`sendTeamWhatsApp` in `packages/core/src/team-whatsapp.ts`, run withService): sends a text to the phone given (the team member's "WhatsApp number"; without a + code it gets the line's country) from the account's **default** number, straight through the worker. No message row is stored, so nothing shows in Conversations and no contact, thread, Do not disturb or automation is touched, and there's no fallback to another number. It returns `sent`, `failed` (the worker's error) or `skipped` (logged) when there's no valid number, the text is empty, the worker isn't configured, the account has no WhatsApp (QR) line, or the default isn't connected. Never throws.

## WhatsApp groups

A linked WhatsApp (QR) number can message the WhatsApp groups it's in. Each group turned on becomes a contact, so conversations, workflows and tag-based automations can send to it.

- **Turn groups on:** Conversations → Channels → a connected number's card → **Groups**. The window syncs the number's groups from WhatsApp (name and member count; `GET /sessions/:channelId/groups` on the worker) and lists them with those already on first. Tick the groups and Save. The number's owner or an account admin can do this (`manageableNumber`), and the person needs to be able to create contacts (RLS).
- **The contact:** named after the group, tagged `wa group`, source "WhatsApp group", owned by the number's owner. It has no phone or email: `contacts.wa_group_jid` holds the group's WhatsApp id (`…@g.us`) and `wa_group_channel_id` the number it is on (null = turned off). A group has one contact per account (unique on `(sub_account_id, wa_group_jid)`). Ticking a group on another number moves it there. Group contacts can't be merged, and duplicate checks skip them.
- **Turning off:** unticking it in Groups, **Turn off** on the contact's page, or removing the number (the foreign key sets `wa_group_channel_id` to null). Nothing more is sent to the group or recorded from it; the contact and its conversation stay.
- **Sending:** only WhatsApp (QR), and only from the group's number. There is no fallback to the default number, because other numbers aren't in the group. The composer picks WhatsApp (QR) and hides the "From" picker. `deliverWhatsAppQr` looks the group up with `app.wa_group_target(message_id)`. Workflows' "Send WhatsApp (QR)" step uses `app.contact_wa_group(contact_id)` and skips with "the WhatsApp group is turned off" when it is off. Send later works the same way.
- **Pacing:** the worker queues messages to groups per number, 3 to 6 seconds apart for text and 7 to 10 seconds for files. At most 5 can wait at once; more fail with "Too many group messages at once from this number". Direct messages aren't held up.
- **Incoming:** what members write is recorded on the group's conversation by `app.wa_group_inbound`, only while the group is on for that number. Each message starts with the sender's name and number ("Ravi (+919822233344): …"; WhatsApp hides the number in some groups). The number only needs to be a member, not an admin. Messages are deduplicated by WhatsApp's message id. They don't close "until replied" workflows, don't start "Customer replied", and get no AI replies.
- **Trigger:** "Message in a WhatsApp group (QR)" (`whatsapp_group_message`). It starts for the group contact with the message text, including the sender prefix.
- **Automations (0921):** posting in a group by accident is the risk, so group contacts start only "Message in a WhatsApp group (QR)" workflows and "Tag added" / "Tag removed" workflows with **Also start for WhatsApp groups** ticked (`trigger.includeGroups`). `app.enroll_contact` skips them for every other trigger ("Contact created" included), and date reminders skip them. Adding a group to a workflow by hand still works. Broadcasts never include them (no email or phone, and `audienceSize` filters `wa_group_jid`).
- **Limits:** up to 50 groups per number. Broadcasts don't send to groups; use a workflow (for example, "Tag added: wa group" with **Also start for WhatsApp groups** ticked, or add the contacts to a workflow). WhatsApp bans numbers that message groups too much: on a new number, wait 2 to 3 weeks and start with 5 to 10 messages a day.
- **Worker:** needs an update (`deploy/wa-worker/update.sh`). An older worker answers 404 to `/groups`, and Sync shows "The WhatsApp worker needs an update before it can list groups".

## Files over WhatsApp (QR)

Files attached in the reply box (up to 5, 10 MB each, the same types as email) can go out over the WhatsApp (QR) channel too.

- **How it works:** the app makes a one-hour signed link to each file in the private `attachments` bucket, as the signed-in person (storage rules apply), and posts the links to the worker (`POST /sessions/:channelId/send-files`). The worker downloads each one (https only, no redirects, 16 MB at most, 30 s timeout) and sends it from the linked WhatsApp.
- **What the person sees:** each file is its own WhatsApp message. JPEG, PNG and WebP go as photos, MP4 as a video, OGG as a voice note and MP3 as audio; anything else (PDF, Word, Excel, GIF, HEIC…) as a document with its file name. The text is the caption of the first file (up to 1024 characters). Voice notes and audio can't carry a caption, so the text is sent first on its own.
- **All or nothing:** every file is downloaded before anything is sent, so an expired link doesn't leave the person with half the files.
- **Ticks:** delivery receipts follow the last message sent.
- **Older worker:** a worker from before this change answers 404, and the message fails with "The WhatsApp worker needs an update before it can send files". Update it with `deploy/wa-worker/update.sh` (deploy/wa-worker/README.md).
- Incoming files: see "Incoming WhatsApp files" below.

## Incoming WhatsApp files

Photos, videos, voice notes, documents and stickers people send on WhatsApp (Cloud API or QR) are saved onto their message, so the team can open them from the thread.

- **Straight away:** the message shows with a label and any caption ("[Photo] my report"), and the file is marked in `messages.pending_media` (`app.set_inbound_media`, server only).
  - Cloud API: the webhook gives a media id.
  - QR: the worker keeps only what's needed to download the file later (no thumbnail or quoted message), sealed with `APP_ENCRYPTION_KEY`, so only the worker can open it.
- **Within a minute:** the tick (`runInboundMedia` in `packages/core/src/inbound-media.ts`) claims files that are due (`app.inbound_media_due`), downloads each one and saves it into the private `attachments` bucket with the server key (`SUPABASE_SECRET_KEY`, the same as incoming email attachments), then puts it on the message (`app.set_inbound_media_files`).
  - Cloud API: the file's short-lived link is looked up with the channel's token, then downloaded with it.
  - QR: the app posts the sealed reference to the worker (`POST /sessions/:channelId/media`), which downloads and decrypts it from WhatsApp and returns the bytes.
- **Names:** documents keep their file name; others get one like `photo-20261204-1005.jpg` or `voice-note-20261204-1005.ogg`.
- **Not saved (a note is added to the message instead):** files over 10 MB, types the bucket doesn't take (the same list as attachments: no HTML, SVG or programs), files WhatsApp no longer has, and an older worker without the media route.
- **Retries:** a failed download is tried again after 2, 4 and 6 minutes; after 4 tries (or 3 days) it gives up with "(the file couldn't be saved)".
- Without `SUPABASE_SECRET_KEY` nothing is claimed and messages keep their labels.

## Filter by channel

Under the inbox's Open / Mine / Unassigned / Unread / Starred / Closed filters, a second row narrows the list by
channel: **All channels**, **Email**, **WhatsApp** (the official API and the QR numbers), **Website chat** and
**Facebook / Instagram**. A conversation shows under a channel when any message in it went that way (in or out;
internal notes don't count), so a contact who emailed and then sent a WhatsApp shows under both. It combines with
the filter above and the search, and stays in the address (`?ch=whatsapp`). Read as the signed-in person
(`listConversations` with `channel`, RLS).

## Bulk actions

Each row in the inbox list has a checkbox, like GoHighLevel's. Tick some (or **Select all** for the rows on screen),
pick an action and press **Apply**: **Mark as read**, **Mark as unread**, **Close**, **Reopen**, **Star**, **Remove
star**, or **Assign to** a team member (or **Nobody**). Up to 200 conversations at a time. The change is made as the
signed-in person, so row-level security decides which threads change (`bulkUpdateConversations` in
`packages/core/src/conversation-bulk.ts`); assigning someone who doesn't work in the account is refused. People with
"Send messages" also get **Delete…** (see "Deleting messages and conversations").

## Deleting messages and conversations

**Delete message** (each message's ⋯ menu, "Options for this item" (or "… note")) and **Delete conversation** (the thread's ⋯
menu, and **Delete…** in the bulk bar, up to 200 at a time) remove them from this app only. Both ask first; the
confirm says the message isn't deleted from the original email, WhatsApp, Facebook or Instagram and the contact can
still see it there. Deleting never calls a provider (no Meta, WhatsApp or mailbox API).

- **Who:** people with "Send messages" in the account (admins have it) who can see the conversation. Both go through
  SECURITY DEFINER functions, `app.delete_conversation_message(message_id)` and
  `app.delete_conversations(sub_account_id, ids[])`, which check `app.can(..., 'conversations.send')` and
  `app.conversation_in_scope` (42501 otherwise); threads outside the person's scope or in another account are skipped.
  A restrictive policy (`conversations_delete_send`) makes a plain table delete need "Send messages" too.
  `packages/core/src/conversation-delete.ts`.
- **A message:** the row goes; the conversation's list preview, last-message time and unread count follow what's left
  (unread never exceeds the remaining inbound messages). Notes can be deleted the same way ("Delete note").
- **A conversation:** the conversation and all its messages and notes go (cascade). The contact stays, with their
  deals, notes, tasks and other history.
- **Activity log:** each delete is logged with who did it (the `audit` trigger) and a label the functions add to the
  row's metadata: "Message from / to {name}", "Note on {name}", "Conversation with {name}" (plus contact, conversation,
  channel and message count).
- **Later messages:** a new message from the contact starts a new conversation as usual (nothing is blocked; use
  "Blocking a contact" for that).
- MCP connector: `delete_message`, `delete_conversations`.

## Star and mark as unread

- **Star** (the star in a thread's header): shared with the whole team, like GoHighLevel's star. Starred threads show a small star in the list and have their own **Starred** filter. Stored as `conversations.starred` (migration 0244).
- **Mark as unread** (the envelope in a thread's header): the thread shows bold with a count of 1 again until someone opens it, and you go back to the list (staying on it would mark it read straight away).
- Both are plain updates under the conversations RLS policy (`markConversationUnread`, `setConversationStarred` in `packages/core/src/conversations.ts`).
- MCP connector: `list_conversations` takes `status: "starred"` and shows `starred`; `update_conversation` stars, unstars or marks unread.

## Blocking a contact

**Block messages from this contact** stops someone reaching the inbox (spam, abuse) without touching anything outside
the app. It's in a thread's ⋯ menu and on the contact page (**Block contact**); **Conversations → Blocked**
(`/s/<account>/conversations/blocked`) lists blocked contacts with **Unblock contact**.

- **Who:** people with "Send messages" in the account (admins have it) who can see the contact
  (`app.set_contact_messages_blocked`, which checks `app.can(..., 'conversations.send')` and `app.contact_in_scope`).
  A team member's own contact (`team_user_id`) can't be blocked.
- **What blocking does:** stamps `contacts.messages_blocked_at` / `messages_blocked_by`, clears the thread's unread
  count and pending AI reply, and adds a contact note saying who blocked them. The thread leaves the inbox list and the
  dashboard; it still opens from the contact page or a link, with a red "Messages from … are blocked" banner and
  **Unblock**. Earlier messages stay. You can still send to them.
- **Dropped, not stored:** while blocked, every new inbound message from them is dropped by the database before it is
  written (trigger `drop_blocked_inbound` BEFORE INSERT on `messages`, inbound only; `drop_blocked_comment` on
  `social_comments`). So nothing raises an unread count, push or email notification, "Customer replied" or social
  automations, keyword DND, or an AI reply: all of those run after a message row is written. Messages sent while
  blocked aren't kept, so unblocking doesn't bring them back.
  - Email (IMAP and replies by Amazon SES): `record_inbound_email` / `record_ses_inbound` return nothing, as for a
    duplicate; no forward copy is sent. (Attachments IMAP already uploaded before recording can be left in Storage.)
  - Website chat: the visitor's chat opens and their messages are accepted, but nothing is kept or shown to the team.
    A blocked contact's chat session starts at that moment, so it never shows them the earlier thread.
  - Facebook and Instagram DMs, story replies and comments: `social_record_inbound` stops as for a duplicate and starts
    no comment / DM / story automations.
  - WhatsApp (Cloud API, QR numbers and groups): `record_inbound_message` and `wa_group_inbound` return NULL as for a
    duplicate as soon as the contact is found blocked, before the conversation upsert, so the conversation's QR
    number and assignee don't change either (the trigger stays as the backstop). Any new inbound path that doesn't
    write to `messages` must check `contacts.messages_blocked_at` itself.
  - WhatsApp edge cases: the phone number matches the oldest contact with that number, so if a newer duplicate contact
    is blocked but the older one isn't, their messages land on the older one (block that one, or merge them). In a
    WhatsApp group, blocking a person doesn't hide their group messages; only blocking the group's contact drops the
    whole group.
- **No new contact:** the blocked contact keeps their phone, email and Facebook / Instagram identity, so their later
  messages match them and are dropped instead of creating someone new. Limit: Facebook and Instagram identities are per
  connected Page or Instagram account; if the same person writes to a different connected Page for the first time, that
  is a new identity and may create a new contact (block that one too).
- **Nothing is sent and nothing changes at Meta or WhatsApp:** they aren't told, and they aren't blocked on Facebook,
  Instagram or WhatsApp themselves.
- **Unblock:** clears both columns and adds a note; their next message arrives as usual.
- MCP connector: `set_contact_messages_blocked`, `list_blocked_contacts`; `get_contact` and `get_conversation` show
  `messagesBlockedAt`.

## Website chat widget

A chat bubble for any website, like GoHighLevel's chat widget. Visitors type a message and the team answers from the same Conversations inbox.

- **Set up:** Conversations → Channels → **Website chat**: turn it on, set the title, greeting, colour and whether to ask for a phone number, then copy the embed code (`<script src="https://<app>/chat.js" data-chat="<id>" async></script>`) into the site's `<head>` or before `</body>`. It works on our pages, HTML pages and outside sites. Stored as a `messaging_channels` row of kind `chat` (`packages/core/src/chat-widget.ts`).
- **Visitor:** the script (`/chat.js`) adds a floating button that opens the chat (`/chat/<id>`) in a small frame. The first message needs a name and an email or phone; the person is matched to a contact (or added, source "Chat widget", through `app.upsert_public_contact`) and the message lands in their conversation as an inbound **Website chat** message. The widget then checks for replies every 4 seconds while it's open.
- **Team:** threads with a chat show **Website chat** in the send menu (picked by default when the last message came from the chat). Replies go straight to the widget: no send-later and no files. The inbox refreshes every 5 seconds while the open thread is a chat. The MCP connector's `send_message` takes `channel: "chat"`.
- **Privacy:** the browser keeps a signed session (`<conversation>.<start time>.<signature>`, HMAC from `APP_ENCRYPTION_KEY`, bound to the widget id). The widget shows only chat messages since that session started, so someone typing a customer's email doesn't see their earlier messages, emails or WhatsApp. "Start a new chat" drops the session.
- **Database:** `app.chat_widget` (the look, only while on) and `app.chat_start` (first message) are open to signed-out visitors; reading and sending later messages (`app.chat_visitor_messages`, `app.chat_visitor_send`) are server-only (`app_service`), after the session signature is checked.
- **Limits:** 2,000 characters a message; 20 messages per 5 minutes per chat; 60 new chat messages a minute per account; per visitor address 5 new chats and 60 messages per 10 minutes; a hidden honeypot field drops bots. No files and no CAPTCHA.
- **Automations:** a chat message ends runs waiting for "they reply", and new contacts start "Contact created" automations as usual. "Customer replied" is for email and WhatsApp only.

### Office hours

GoHighLevel's chat widget office hours. In the chat's settings (Conversations → Channels → Website chat → Edit):

- **Office hours**: the days and the times you're open, on the client account's own clock (its time zone in
  Settings). Outside them the chat's header says "Away" and the visitor sees the **away message** above the form and
  after their first message, with the office hours under it (e.g. "Mon–Sat, 10:00 am – 7:00 pm (IST)").
- **Away message**: your own words, up to 300 characters. Left empty, it says "We're away right now. Leave a
  message and we'll reply when we're back, tomorrow at 10:00 am." with the next opening filled in ("today",
  "tomorrow" or the weekday).
- Visitors can still write while you're away, and the messages land in Conversations as usual. If AI replies are on
  for website chat, the AI still answers. Nothing is sent or saved by the away message itself: it's only shown.
- **Button on the**: right (default) or left of the page.
- Stored on the chat's `messaging_channels.settings` (`hoursOn`, `hoursDays`, `hoursFrom`, `hoursTo`,
  `awayMessage`, `position`). The signed-out function `app.chat_widget` returns them with the account's time zone
  (migration 0811); `chatAwayState` in `packages/core/src/chat-widget.ts` works out "away" and "back at" when the chat
  opens and each time the loader script asks.

## AI replies

The AI can answer website chat and WhatsApp messages for the client account, using the account's own AI key
(Settings → AI: Claude, ChatGPT, Grok or OpenRouter), so AI usage is billed to the client. Set it up under
Conversations → Channels → **AI replies** (admins).

- **Channels**: Website chat, WhatsApp (API) and WhatsApp (QR), each on or off. Email is never answered by the AI.
- **What it knows**: a name for the assistant (e.g. "Asha from Smile Dental"), **instructions** (its job and tone,
  e.g. "help people choose a treatment and get them to book a free consultation: <booking link>") and
  **business details** (services, prices, hours, address, links, FAQs). It uses only these facts and never invents
  prices, offers or promises.
- **Add from a page** (under Business details): pick one of the account's pages (what's published, else the draft) or
  paste a public website address, then **Add text**. The page's words (headings, text, prices, FAQ answers; never links,
  images or settings) are added at the end of the box under "From <page title>:", at most 8,000 characters per page and
  20,000 in all, for the team to trim before **Save**. Website addresses must be https and public (checked again on
  every redirect, 2 MB at most); pages that only show text with JavaScript have nothing to read
  (`packages/core/src/ai-knowledge-import.ts`).
- **Handing off**: when the person asks for a human, is upset, has a payment or refund problem, needs advice the
  details don't cover, or after the set number of AI replies in one conversation (10 by default), the AI hands the
  conversation to the team: it sends the hand-off message ("Someone from our team will reply shortly") if it has
  nothing better to say, leaves a note in the thread with the reason, and marks it unread.
- **The team takes over** by replying: a team member's own message in a conversation the AI was answering stops the
  AI there. The thread shows "AI replying" / "Handed to the team" / "AI off" with **Stop AI** and **Let AI reply**.
- It replies within seconds on website chat and WhatsApp (API), and within a minute on WhatsApp (QR). Messages older
  than 30 minutes (if the app was down) are left for the team.
- AI messages show as "AI" in the thread. Do not disturb, the plan's WhatsApp allowance and its monthly AI request
  limit apply; without an AI key, or over a limit, the conversation goes straight to the team with a note.
- Database: `conversation_ai` (one row per client account; admins write, everyone with Conversations reads);
  `conversations.ai_status` (null, `active`, `handed_off`, `off`), `ai_replies`, `ai_pending_at`; messages from the
  AI have `origin = 'ai'`. The trigger `conversation_ai` on messages marks a conversation as waiting; the server claims
  it with `app.conversation_ai_claim` and records the reply with `app.conversation_ai_reply` (both server only),
  migrations 0352/0353. `runConversationAi` (packages/core/src/conversation-ai.ts) runs right after a chat or WhatsApp
  (API) message arrives and in the every-minute tick.
- MCP connector: `get_conversation_ai`, `update_conversation_ai` and `set_conversation_ai` (Stop AI / Let AI reply on one conversation).
- Nothing runs while Conversations is locked or hidden for the account (docs/HIERARCHY.md).

## Suggest a reply

**Suggest a reply** in the composer (next to Snippets) asks the account's AI to draft a reply. This matches GoHighLevel's Conversation AI "suggestive" mode. Nothing is sent: the draft goes into the message box for the person to check, change and send. If the box already has text, the person is asked before it is replaced.

- What it uses: the last 20 messages the person can see (RLS; internal notes are left out), the contact's name, the brand kit (business name, tagline, tone of voice, facts) and the **AI replies** settings (instructions and business details) when they're filled in. It doesn't matter whether AI replies are on.
- How it writes: on email, an email body with a greeting and a sign-off without a name (the signature is added when sending). On chat, WhatsApp, Facebook and Instagram, one to four short sentences. It replies in the customer's language. It doesn't invent prices, links or promises; where a fact is missing it writes a placeholder in square brackets, e.g. "[add the price]".
- Not shown for internal notes or for WhatsApp template messages.
- Cost: it uses the account's own AI key (Settings → AI). Each suggestion is one AI request against the plan's monthly AI requests, recorded with feature `suggest_reply`. Code: `packages/core/src/ai-writing.ts` (`loadReplyContext`, `suggestReply`) and `suggestReplyAction`.

## Summarise

**Summarise** in a conversation's header asks the account's AI for 2 to 5 bullet points on where things stand (what the customer wants, what's been said or promised, what's still open) and one suggested next step. It reads the same messages as "Suggest a reply" (the last 20 the person can see, internal notes left out). Nothing is saved: **Add as note** keeps it in the conversation as an internal note ("Summary (AI): …") for whoever picks it up next. One AI request with the account's own key (feature `conversation_summary`). Code: `summarizeConversation` in `packages/core/src/ai-writing.ts` and `summarizeConversationAction`.

## Broadcasts

One email (or approved WhatsApp template) to many contacts at once, under **Broadcasts** (`/s/<account>/broadcasts`).
Admins create and send them; they go out in batches every minute, now or at a scheduled time.

### Who gets it
- **Picked contacts:** **Send broadcast** on the contacts list (docs/CONTACTS.md "Bulk actions") starts a draft for
  exactly the ticked contacts (`audience.contactIds`, up to 5,000; contacts deleted since drop out). The editor shows
  "N contacts picked on the Contacts list", with **Send to tags or a smart list instead** to switch back. One of
  picked contacts, a smart list or a resend at a time; tags apply on top of any of them.
- **Smart list (optional):** pick one of the account's saved smart lists (docs/CONTACTS.md "Smart lists"). Its
  members are worked out when the broadcast is sent, as the person sending (the contacts they can see).
- **Tags:** contacts with any of these tags, except contacts with any of the excluded tags. With a smart list or a
  resend, the tags narrow that audience further.
- Always left out: contacts without an email (or, for WhatsApp, a phone number with a country code), anyone who
  unsubscribed, and anyone on Do not disturb for that channel.
- The live count beside the audience shows how many contacts it reaches now. The database checks again when sending
  (`app.start_broadcast`): only this account's contacts, with an email that isn't unsubscribed.
- At most 200,000 contacts from a smart list or a resend.

### Send a test email
**Send test** on an email broadcast saves the draft and sends it to up to 3 addresses, with "[Test]" before the
subject (`sendBroadcastTest`, `packages/core/src/broadcast-test.ts`). It fills in your address; you can add team
members' addresses (separated by commas or spaces). Only your own address and the team's (as you can see them on
the account) are allowed, so a test can't be used to email anyone else. Merge fields are filled from the contact
with the first test address, if the account has one; otherwise they use their fallbacks. Designed emails go out with
their design. A test isn't recorded on the broadcast, in a conversation or in the stats, and it uses the account's
email service the same way the email settings page's test email does (built-in email: not counted against the
plan's sending limit).

### Resend to non-openers
On a sent email broadcast, **Resend to non-openers** or **Resend to non-clickers** makes a new draft of the
same email (subject, design, text) for the people it was sent to who didn't open it (a click counts as opened), or
didn't click a link. Change the subject and send it as usual; the **Resend to** box switches between the two.
Opens and clicks are only recorded for built-in email (docs/AMAZON_SES.md). Emails sent through a connected
mailbox have no opens, so everyone counts as "didn't open".

### A/B test
An email broadcast can test a second version (GHL's A/B test): tick **Test a second version** and give **Subject B**,
and for plain-text emails optionally **Message B** (empty = the same message with both subjects; designed emails test
the subject only).
- **Test on** 10 to 50% of the audience: that share is picked at random when sending starts and split in half, A and
  B. The rest wait. After **Pick it after** (1 to 72 hours, counted from when sending starts) the jobs tick picks the
  version with the higher open rate (or click rate, **Winner by**) among the test emails sent, and sends it to everyone
  who waited. A tie sends A. **Everyone (half A, half B)** has no waiting group; the winner is still shown.
- The sent broadcast shows each version's test group side by side (sent, opened %, clicked %), the winner, or when it
  will be picked and how many wait. The winner's later sends aren't counted in its test results.
- Cancelling skips the people still waiting. Opens and clicks come from built-in email only: with a connected mailbox
  there's nothing to compare, so A goes out.
- In the database: `broadcasts.ab_test` (the team edits it), `ab_winner` / `ab_decide_at` and
  `broadcast_recipients.variant` / status `held` are set only by `app.start_broadcast` and
  `app.broadcast_ab_decide` (jobs tick, `app_service`).
