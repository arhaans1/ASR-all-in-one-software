---
title: Broadcasts
summary: Send one email, or one approved WhatsApp template, to many contacts at once: pick the audience by tags, a smart list or contacts you ticked, send now or schedule, test first, A/B test subject lines and resend to people who didn't open.
area: broadcasts
position: 100
---

A broadcast is one message sent to many contacts at once: an offer, a newsletter, an announcement. It can be an **email** (plain text or designed) or an approved **WhatsApp template** through the official WhatsApp API. Broadcasts go out in batches every minute, now or at a time you pick, and each message also lands in the contact's thread in Conversations.

Open **Broadcasts** in the left menu of a client account (it sits under Conversations).

## Who can use it

- Needs the **Conversations and broadcasts** feature on the account's plan.
- Anyone who can open conversations can see the broadcasts list and results.
- Creating, editing, sending, cancelling, duplicating and resending broadcasts is for admins (account admins and your agency's team) with the **Send broadcasts** permission.

## Before you start

- **Email**: built-in email works without setup once it's switched on for your platform, or connect your own SMTP mailbox. Fill in your **Postal address** under **Conversations → Channels → Email services**: it's shown with the unsubscribe link at the bottom of every broadcast. See [Email sending and receiving](/help/email-channels).
- **WhatsApp**: connect the official WhatsApp API and have at least one approved template. WhatsApp (QR) numbers can't send broadcasts. See [WhatsApp](/help/whatsapp).

## Create an email broadcast

1. Go to **Broadcasts** and click **New broadcast**.
2. Give it a **Name** (only your team sees it), for example "Diwali offer", and click **Create**. The editor opens.
3. If the account has the WhatsApp API connected, leave **Send as** on **Email**.
4. Choose **Plain text** or **Designed** at the top of the **Email** card.
   - **Plain text**: write a **Subject** and **Message**. Merge tags work, like `{{contact.first_name | there}}`, `{{contact.name}}`, `{{location.name}}` and `{{custom_values.…}}`.
   - **Designed**: write a **Subject** and build the email with blocks (headings, text, buttons, images, video, social links, countdown, product, coupon and more), or switch to Custom HTML. You can **Start from a template**, **Save as template** and use **Write with AI**. See [Email templates](/help/email-templates).
5. Pick **Who gets it** (see below). The count shows how many contacts it reaches right now.
6. Click **Save draft** whenever you like. Your draft is kept until you send it.

Your business name, postal address and an unsubscribe link are added at the bottom automatically. Email apps also get a one-click unsubscribe option. Once your own domain is **Connected** under **All pages → Domains**, the unsubscribe link opens there.

## Create a WhatsApp broadcast

1. Create a broadcast as above.
2. Set **Send as** to **WhatsApp (approved template)**.
3. In **WhatsApp template**, pick the template and fill in its variables. Variables can be text or merge fields like `{{contact.first_name}}`. Check the preview.
4. Pick **Who gets it**. Only contacts with a phone number (with country code) are counted.

Messages go out through your WhatsApp API number, and Meta bills each conversation to your WhatsApp Business Account. WhatsApp messages also count toward the WhatsApp allowance on your agency's plan.

## Who gets it

In the **Who gets it** card:

- **Smart list** (optional): send to one of your saved smart lists, or leave it on **All contacts**. The list's members are worked out when the broadcast is sent. Save a filter on the Contacts page as a smart list to see it here.
- **Contacts with any of these tags**: type a tag and press Enter. With no tags, everyone (with an email, or a phone for WhatsApp) gets it. With a smart list, the tags narrow it further.
- **Except contacts tagged**: contacts with any of these tags are left out.

Always left out:
- contacts without an email (or, for WhatsApp, without a phone number with a country code);
- anyone who unsubscribed from email, or whose email bounced or marked your email as spam;
- anyone with Do not disturb on for that channel.

A smart list can reach at most 200,000 contacts.

### Send to contacts you ticked

On the **Contacts** list, tick contacts and choose **Send broadcast** from the bulk actions. A new draft opens for exactly those contacts (up to 5,000). The editor says "N contacts picked on the Contacts list". Tags can narrow it further, or click **Send to tags or a smart list instead** to switch.

## Send a test email

1. Click **Send test** (email broadcasts only; it needs a subject and message).
2. **Send to** starts with your address. You can add team members' addresses, separated by commas, up to 3.
3. Click **Send test**.

The draft is saved first. The test has "[Test]" before the subject, and designed emails go out with their design. Merge fields use the contact with the first test address, if there is one; otherwise their fallbacks. Tests can only go to you or people on the account's team. A test isn't recorded on the broadcast, in a conversation or in the results.

## Send or schedule

1. Click **Send…**.
2. The window asks "Send to N contacts?". To send later, pick a date and time in **Schedule for later** (in the account's time zone).
3. Click **Send now** or **Schedule**.

The broadcast's status changes to **Sending** or **Scheduled**. It goes out in batches every minute. While it's scheduled or sending, **Cancel the rest** on the broadcast page stops the messages that haven't gone yet. Once a broadcast is sent, scheduled or cancelled, it can't be edited; use **Duplicate** to make a new draft copy.

If Conversations is locked or hidden for the account, broadcasts wait until it's back on.

## A/B test the subject line

On an email broadcast:

1. In the **A/B test** card, tick **Test a second version**.
2. Write **Subject B**. For plain-text emails you can also write **Message B** (leave it empty to send the same message with both subjects). Designed emails test the subject only.
3. **Test on**: 10% to 50% of the audience, or **Everyone (half A, half B)**.
4. **Winner by**: **More opens** or **More clicks**.
5. **Pick it after**: 1 to 72 hours.

When sending starts, the test group is picked at random and split in half between A and B. After the wait, the version with the higher open (or click) rate goes to everyone else. A tie sends A. With **Everyone**, there's no waiting group; the winner is just shown.

The sent broadcast shows each version side by side (sent, opened %, clicked %), the winner, or when it'll be picked and how many contacts are waiting. Cancelling skips the people still waiting.

Opens and clicks are only counted with built-in email. If you send through your own mailbox, there's nothing to compare, so version A goes out.

## Results

A sent email broadcast shows:
- **Sent**, **Delivered**, **Opened**, **Clicked**, **Bounced** and **Unsubscribed**, each as a share of sent.
- **Delivery**: a progress bar with sent, failed and total recipients.
- **Failed**: each contact that failed, with the reason.

Opens and clicks are counted for built-in email only. Some email apps open every email automatically, so opens are a guide; clicks are firmer.

The broadcasts list shows each broadcast's status (**Draft**, **Scheduled**, **Sending**, **Sent**, **Cancelled**), recipients, sent (and failed) count and when.

## Resend to people who didn't open or click

On a sent email broadcast, in the **Resend** card:

1. Click **Resend to non-openers** or **Resend to non-clickers**.
2. A new draft opens with the same email, for the people it was sent to who didn't open it (a click counts as opened) or didn't click a link. The **Resend to** box switches between the two.
3. Change the subject (that often helps) and send as usual.

With your own mailbox there are no opens recorded, so everyone counts as "didn't open".

## Duplicate and delete

- **Duplicate** (on a draft or a sent broadcast) makes a draft copy and opens it. On a draft, save your changes first.
- **Delete** (drafts only) removes the draft.

## How it connects

- [Contacts](/help/contacts): tags, smart lists, Do not disturb and the **Send broadcast** bulk action.
- [Email templates](/help/email-templates): start a designed broadcast from a saved design.
- [Automations](/help/automations): "Email event" triggers can start on an open, click, bounce, spam complaint or unsubscribe from a broadcast (or any broadcast).
- [Conversations](/help/conversations): each broadcast message shows in the contact's thread; replies come back there.
- [Reporting](/help/reporting): email results by source, including broadcasts.

## Use it from AI apps (MCP)

- `list_broadcasts`: email and WhatsApp broadcasts with their delivery counts.
- `get_broadcast`: one broadcast's content, audience, schedule and results (opens, clicks, bounces, unsubscribes and each A/B version).
- `create_broadcast`, `update_broadcast`: write a draft: subject and message (or a saved email design), WhatsApp template, audience (tags, a smart list or picked contacts) and A/B test.
- `send_broadcast_test`: send yourself a test.
- `send_broadcast`: send now or schedule it. Your AI app should ask you before it sends.
- `cancel_broadcast`, `resend_broadcast`, `duplicate_broadcast`, `delete_broadcast`: stop it, resend to people who didn't open or click, copy it, or delete it.

## Troubleshooting

**"No contacts match this audience (contacts need an email and mustn't have unsubscribed)."** Check your tags and smart list. For WhatsApp, contacts need a phone number with a country code.

**"Connect an email account under Conversations → Channels first."** The account is set to send with its own SMTP, but none is connected. Connect it, or switch to built-in email under **Email services**.

**"The built-in email service isn't switched on yet."** Connect your own SMTP mailbox to send now.

**"Connect the WhatsApp API under Conversations → Channels first."** WhatsApp broadcasts need the official API.

**"Add a subject and message first."** / **"Pick an approved template first."** Fill these in before sending.

**"Pick a time in the future."** The scheduled time has passed.

**"This smart list has more than 200,000 contacts. Narrow it down first."** Add tags or narrow the smart list.

**"That smart list no longer exists. Pick another audience."** It was deleted; pick another list or tags.

**"A broadcast can go to at most 5,000 picked contacts. Use tags or a smart list for more."** Tag the contacts and send to the tag instead.

**"Tests go to you or your team only: … isn't on the team."** Test emails can't go to contacts or outside addresses.

**"Send a test to at most 3 addresses."** Remove some addresses.

**"Only admins can create broadcasts."** / **"Only admins can send broadcasts."** Ask an admin of the account.

**"This broadcast can't be edited any more."** It's already scheduled, sending or sent. Duplicate it to make changes.

**Many emails failed.** Open the **Failed** list for reasons. Common ones: the monthly built-in email allowance is used up, built-in email is paused for too many bounces, or the address bounced before.
