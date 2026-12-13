---
title: Conversations (the inbox)
summary: One shared inbox for every email, WhatsApp message, website chat, Facebook / Instagram message and team note with each contact. Reply on any channel, assign threads, close them, schedule messages and use saved replies.
area: conversations
position: 60
---

Conversations is your team's shared inbox. Each contact has one thread, and everything you exchange with them lands in it: emails, WhatsApp messages (official API and linked WhatsApp numbers), website chat, Facebook and Instagram messages and comments, and internal notes only your team can see. Open it from **Conversations** in the left menu of a client account.

The page has two parts: the list of threads on the left and the open thread on the right. On a phone you see one at a time, with a back arrow to return to the list. The page refreshes by itself every 15 seconds while the tab is open (every 5 seconds while you're in a website chat), so new messages appear without reloading.

Before you can send, at least one channel must be ready. Email works out of the box with the built-in email service once it's switched on for your agency. WhatsApp and website chat are connected under **Conversations → Channels**. See [Email channels](/help/email-channels), [WhatsApp](/help/whatsapp) and [Website chat and AI replies](/help/website-chat-and-ai-replies).

## Who can use it

- The account needs the **Conversations and broadcasts** feature on its plan. If your agency has locked or hidden it, the menu item shows as an upgrade or disappears, and scheduled messages wait until it's back on.
- **Open conversations** (`conversations.view`) lets someone see the inbox.
- **Send messages** (`conversations.send`) lets them reply and write notes, and add, change and delete snippets.
- Roles also include an **Assign conversations** permission, for handing threads to teammates.
- **Data scope** applies. If your role only shows "records assigned to them" (or their team's), you see only threads assigned to you or whose contact you own or are assigned to.
- Channel setup (email settings, WhatsApp API, website chat, AI replies) is for admins: account admins and your agency's team. Other team members only see **Your WhatsApp** under Channels, where they link their own WhatsApp number.

## Find a conversation

- **Search** at the top of the list looks through names, phone numbers and message text.
- **Filters** under the search: **Open**, **Mine** (open and assigned to you), **Unassigned** (open and assigned to nobody), **Unread**, **Starred** and **Closed**.
- **Channel filter** (the second row): **All channels**, **Email**, **WhatsApp** (both the official API and QR numbers), **Website chat** and **Facebook / Instagram**. A thread shows under a channel if any message in it went that way, in or out (notes don't count). It combines with the filter above and the search.
- Each row shows the contact's name, the last message, the time, an unread count in a badge, a small star if it's starred, and who it's assigned to ("Assigned to you" or "Assigned to Asha").

Opening a thread marks it as read.

## Start a conversation

Threads are created automatically when a contact writes in, or when an automation, broadcast or booking message goes out. To message a contact yourself:

1. Open the contact (from **Contacts**).
2. Click **Message**. The contact's thread opens in Conversations (it's created if it doesn't exist yet).
3. Write and send as below.

## Reply to a contact

1. Open the thread.
2. Pick the channel in the **Send as** menu. It picks a sensible default: the channel the contact last used, if it can still be used.
   - **WhatsApp (QR)**: a linked WhatsApp number. Needs the contact's phone number.
   - **WhatsApp**: the official WhatsApp API. Shows "(24h window closed)" when the contact hasn't written in the last 24 hours (see below).
   - **Email**: needs the contact's email address.
   - **Website chat**: only for threads that started in your chat widget.
   - **Messenger** / **Instagram DM**: for contacts who messaged your connected Facebook Page or Instagram account, within Meta's 24-hour window.
   - **Internal note**: saved in the thread for your team only. Nothing is sent.
   Channels that can't be used for this contact are greyed out, and a channel with Do not disturb on shows "(Do not disturb)".
3. For email, fill in the **Subject** (if you leave it empty, the email goes out with the subject "Message from us"). Press **Cc / Bcc** to add copies.
4. Write your message in the box. Press **Send** (the paper plane) or Ctrl+Enter (Cmd+Enter on a Mac). The message shows in the thread straight away, without reloading the page.

Each message in the thread shows its channel, who sent it, the time and a status for outgoing messages: a clock while sending, one tick for sent, two ticks for delivered, blue ticks for read (WhatsApp), and a red mark for failed with the reason underneath.

Other labels you may see under a message:
- **AI**: written and sent by AI replies.
- **Sent from mailbox**: an email you sent from Gmail or Outlook itself, picked up from your connected mailbox's Sent folder.
- A phone number: which of your WhatsApp (QR) numbers it went from or came in on, when you have more than one.

### Choosing the WhatsApp number (QR)

When the account has two or more WhatsApp (QR) numbers, a **From** menu appears next to **Send as**. Leave it on **From: automatic** and the app picks: the number this thread is on, then the contact owner's number, then yours, then the account's default. Or pick a number yourself. Numbers that aren't linked right now are greyed out. See [WhatsApp](/help/whatsapp).

### The 24-hour rule on the official WhatsApp API

Meta only allows free-form messages within 24 hours of the contact's last WhatsApp message. Outside that window, tick **Approved template** (it's ticked for you when the window is closed), pick a template, fill in its variables and send. Templates are created under **Conversations → Templates**. WhatsApp (QR) numbers don't have this rule.

## Attach files

Click the paperclip to attach up to 5 files, 10 MB each: images, PDF, Office files, text, zip, audio or MP4. Files can go out by email, WhatsApp (API) and WhatsApp (QR). On WhatsApp, each file is its own message: photos and videos show as media, other files as documents, and your text becomes the caption of the first file.

Files can't be sent in website chat, to Facebook or Instagram, with a WhatsApp template, or with **Send later**.

Files your contacts send you (email attachments, WhatsApp photos, videos, voice notes, documents and stickers) are saved on their message so your team can open them from the thread. WhatsApp files arrive within about a minute. Files over 10 MB, or of types that can't be stored (such as HTML or programs), aren't saved; the message says so instead.

## Send later (scheduled messages)

1. Tick **Send later** under the message box.
2. Pick the date and time. Times are in the account's time zone (shown next to the field), set in the account's settings.
3. Press the calendar button to schedule.

The message waits at the bottom of the thread under **Scheduled** and goes out at that time. It doesn't move the thread up the inbox until it's sent.

- You can schedule up to 90 days ahead, and at least a minute from now.
- Works for email and WhatsApp (API and QR). Not for notes, website chat, Facebook or Instagram, messages with files, or emails with Cc / Bcc.
- On the official WhatsApp API, a free-form message is refused if the 24-hour window will have closed by then. Schedule an approved template instead; templates work any time.
- When it goes out, the contact's current email or phone is used, and Do not disturb is checked again. If it can't be sent, it's marked failed with the reason.
- **Cancel**: the person who scheduled it, or an account admin, can press **Cancel** on it. Cancelled messages stay in the thread marked "Cancelled (was scheduled for …)".

## Assign, close, star and mark unread

In the thread's header:

- **Assigned to**: pick a team member (or **Unassigned**). Only people who work in this account can be picked. Assigned threads show under that person's **Mine** filter.
- **Close** / **Reopen**: closed threads move to the **Closed** filter.
- **Star**: shared with the whole team. Starred threads have their own **Starred** filter.
- **Mark as unread** (the envelope): the thread shows bold with a count again until someone opens it. You go back to the list, because staying on the thread would mark it read straight away.
- **Summarise**: see "AI help" below.

### Bulk actions

Tick the boxes next to threads in the list (or tick **Select** to pick every row on screen), choose an action and press **Apply**: **Mark as read**, **Mark as unread**, **Close**, **Reopen**, **Star**, **Remove star**, or **Assign to** a team member or **Nobody (unassign)**. Up to 200 conversations at a time.

## Internal notes and mentions

Pick **Internal note** in **Send as** to leave a note only your team sees (shown in yellow, labelled "Internal note"). To alert a teammate, type `@` and their name, or pick them from **@ Mention**. They get an alert at the top of the app and one email, with a link straight to the note. Only people who work in the account and can open its conversations are told.

## Snippets (saved replies)

Snippets are replies you use often: your price list, directions, how to pay.

**Create a snippet**
1. Go to **Conversations → Snippets** (button at the top of the inbox).
2. Click **New snippet**.
3. Give it a **Name** (up to 80 characters), write the **Reply** (up to 5,000 characters) and, optionally, an **Email subject**.
4. Click **Save snippet**.

**Use a snippet**: in a thread, open the **Snippets** menu next to **Send as** and pick one. It drops into the message box at your cursor with merge fields filled for this contact, and you can edit it before sending. Its email subject fills the subject only if the subject is empty.

Merge fields you can use: `{{contact.first_name}}` and other contact fields (including custom fields), `{{custom_values.…}}`, `{{location.name}}`, `{{agency.name}}`, `{{right_now.…}}` (the account's time zone), and the person inserting it: `{{user.name}}`, `{{user.first_name}}`, `{{user.email}}`. Add a fallback after a bar: `{{contact.first_name | there}}`.

Everyone who can open conversations can use snippets; people with **Send messages** can add, edit and delete them.

## Insert a link

The **Links** menu next to Snippets drops one of the account's public links into your message, on any channel:

- **Payment links** (active products' checkout pages)
- **Booking calendars** (active calendars)
- **Forms** (active forms)
- **Pages** (published pages, newest first)
- **Webinars** (published webinars' registration pages)
- **Trigger links (tracked)**: a copy signed for this contact, so their click is recorded and can start "Clicked a trigger link" automations

Up to 50 of each. You only see links from modules you can open. The menu is hidden when there are no links, and while you're sending a WhatsApp template.

## Email signature

Each person writes their own signature under **My profile → Email** (click your name at the bottom of the sidebar, then **My profile**; plain text, up to 1,000 characters). It's used in every client account you work in. When you send an email from a thread, **Add my signature** is ticked and the signature goes under your message. Untick it for a quick reply. Without a signature, the composer shows a link to add one. Signatures are only added to emails you send from the inbox, not to notes, WhatsApp, broadcasts or automations.

## Cc and Bcc

Press **Cc / Bcc** next to the subject and type addresses separated by commas. Up to 10 Cc and Bcc addresses in all. Everyone sees the Cc addresses; Bcc addresses are hidden from the others. The thread shows "Cc: … · Bcc: …" under the subject (only your team sees the Bcc). The contact's own address can't be a copy, and addresses that bounced or marked your email as spam before are left out. With built-in email, each recipient counts as one email toward your sending allowance.

## Do not disturb

If Do not disturb is on for email or WhatsApp on the contact's page, nothing can be sent to them on that channel: the composer shows a red notice and the send button is disabled. Turn it off on their contact page if they've asked to hear from you again. A WhatsApp or email reply that is just STOP (or UNSUBSCRIBE, OPT OUT) turns it on for that channel; START or UNSTOP turns it off. See [Contacts](/help/contacts).

## Block messages from a contact

To stop someone reaching your inbox (spam or abuse), open their conversation, click the **⋯** menu and choose **Block messages from this contact**, or click **Block contact** on their contact page. You need "Send messages" in the account.

- New messages from them on WhatsApp, email, website chat, Facebook and Instagram (DMs, story replies and comments) are dropped: they don't show in Conversations, raise no unread count or notification, and start no automations or AI replies. They aren't kept, so unblocking doesn't bring them back.
- Their conversation leaves the inbox. Earlier messages stay, and you can still send to them from their contact page.
- Nothing is sent to them, and nothing changes on Facebook, Instagram or WhatsApp: they aren't blocked there.
- WhatsApp groups: blocking a person doesn't hide what they write in a group. To stop a whole group, block the group's contact.
- If the same phone number is on two contacts, WhatsApp messages go to the older one, so block that one too (or merge them).
- Their later messages don't create a new contact. One exception: if they write to a different Facebook Page or Instagram account you've connected for the first time, that may create a new contact; block that one too.
- **Conversations → Blocked** lists everyone blocked, with **Unblock contact**. You can also unblock from the conversation or their contact page.

## Delete a message or a conversation

- **One message or note:** open the conversation, click the **⋯** next to the message's time and choose **Delete message** (or **Delete note**).
- **A whole conversation:** click the **⋯** menu at the top of the conversation and choose **Delete conversation**.
- **Several at once:** tick conversations in the list, pick **Delete…** and press **Apply**.

It's removed from this app only: it isn't deleted from the original email, WhatsApp, Facebook or Instagram, and the contact can still see it there. This can't be undone. The contact stays, with their deals, notes and other history, and if they message again a new conversation starts. You need "Send messages" in the account. The activity log shows who deleted what.

## AI help: Suggest a reply and Summarise

Both use the account's own AI key (added under **Settings → AI**) and count toward the plan's monthly AI requests.

- **Suggest a reply** (in the composer) drafts a reply from the last 20 messages, the contact's name, your brand kit and your AI replies instructions and business details. Nothing is sent: the draft goes into the box for you to check and edit. If you've already written something, you're asked before it's replaced. Missing facts appear as placeholders like "[add the price]". Not shown for notes or WhatsApp templates.
- **Summarise** (in the header) gives 2 to 5 bullet points on where things stand and a suggested next step. Nothing is saved unless you click **Add as note**, which adds it as an internal note starting "Summary (AI):".

For the AI answering customers by itself, see [Website chat and AI replies](/help/website-chat-and-ai-replies).

## Facebook and Instagram

When your Facebook Page and Instagram account are connected in the social planner, comments and DMs arrive in the contact's thread. Under a comment you can **Reply publicly** or send a **Private reply** (one DM per comment, within 7 days of the comment). DMs can be answered within 24 hours of the contact's last message. These replies go out straight away; no files and no scheduling. See [Social planner](/help/social-planner).

## How it connects

- **Automations**: "Customer replied (email or WhatsApp)" starts automations; a reply also ends steps waiting for "they reply". Steps can send email or WhatsApp, edit the conversation (read, unread, star, close) and turn AI replies on or off for a contact. See [Automations](/help/automations).
- **Broadcasts** and automation emails land in each contact's thread. See [Broadcasts](/help/broadcasts).
- **Calendars**: booking confirmations and reminders go out from the same channels.
- **Reporting**: messages received and sent, and reply times by channel or team member. See [Reporting](/help/reporting).

## Use it from AI apps (MCP)

If your team uses the MCP connector (see [MCP connector](/help/mcp-connector)), these tools work with the inbox:

- `list_conversations`: threads, newest first, filtered by open, closed, unread, starred, mine or unassigned, or a search.
- `get_conversation`: one thread's messages with channel, direction and status (scheduled ones too).
- `send_message`: send an email, WhatsApp (API or QR), website chat reply or internal note to a contact, with optional subject, Cc / Bcc, template, WhatsApp number and `send_at` for later.
- `cancel_scheduled_message`: cancel a scheduled message.
- `assign_conversation`: assign or unassign a thread.
- `set_conversation_status`: close or reopen a thread.
- `update_conversation`: star, unstar or mark unread.
- `bulk_update_conversations`: the bulk bar on up to 200 threads: mark read or unread, close, reopen, star, unstar or assign.
- `list_whatsapp_numbers`: the account's WhatsApp (QR) numbers. `remove_whatsapp_number`, `set_default_whatsapp_number` and `set_whatsapp_number_owner` manage them.
- `disconnect_channel`: disconnect a channel (email, WhatsApp API, mailbox or website chat).
- `list_snippets`, `fill_snippet`, `create_snippet`, `update_snippet`, `delete_snippet`: saved replies.
- `set_contact_dnd`: turn Do not disturb on or off for a contact.
- `set_contact_messages_blocked`, `list_blocked_contacts`: block or unblock a contact's messages, and see who is blocked.
- `delete_message`, `delete_conversations`: delete a message or whole conversations from the app (not from the original email, WhatsApp, Facebook or Instagram).
- `get_conversation_report`: inbox activity and reply times over 7, 30 or 90 days.

The AI app should ask you before sending anything.

## Troubleshooting

**"Connect an email account under Conversations → Channels first, or switch to the built-in email service."** The account is set to send with its own SMTP, but none is connected. Connect it, or switch back to built-in email under **Channels → Email services**.

**"The built-in email service isn't switched on yet. Connect an email account under Conversations → Channels to send now."** Built-in email isn't ready on your platform yet. Connect your own SMTP mailbox to send today.

**"WhatsApp only allows free-form replies within 24 hours of the customer's last message. Send an approved template instead."** Tick **Approved template** and pick one.

**"This contact has no phone number with a country code."** Edit the contact and save the phone with its country code, for example +91 98765 43210.

**"This contact has no email address."** Add an email to the contact first.

**"Do not disturb is on for … for this contact."** Turn it off on the contact's page, only if they asked to hear from you again.

**"Messages with files can't be scheduled yet."** Send the files now, or schedule the text on its own.

**"Emails with Cc or Bcc can't be scheduled yet."** Send it now, or schedule it without copies.

**"Pick a time at least a minute from now."** / **"Messages can be scheduled up to 90 days ahead."** Pick a time in that range.

**"“file” is bigger than 10 MB."** or **"can't be attached"** Use a smaller file, or one of the allowed types (images, PDF, Office files, text, zip, audio or MP4).

**"This month's whatsapp limit (…) has been reached."** WhatsApp messages count toward a monthly allowance on your agency's plan. Ask your agency.

**"Not sent: this address bounced before or marked your emails as spam."** That email address is blocked to protect your sending reputation. Ask the contact for another address.

**"That person doesn't work in this account."** You can only assign threads to people on this account's team (or your agency's staff).

**A message shows "Failed".** The reason is shown under the message. Common causes: a disconnected WhatsApp number (relink it under Channels), Meta refusing a message, or a mail server error.

**Under Channels I only see "Your WhatsApp".** Only admins see all channels. Team members see **Your WhatsApp**, where they link their own number.
