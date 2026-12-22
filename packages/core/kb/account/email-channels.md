---
title: Email sending and receiving
summary: How emails to your contacts are sent (built-in email or your own SMTP mailbox), how to send from your own domain, and how replies come back into Conversations, including connecting Gmail, Outlook or Zoho by IMAP.
area: conversations
position: 70
---

Every email your account sends to contacts (inbox replies, broadcasts, automation emails, booking and webinar messages, course sign-in links) goes out through one email service. By default that's the **built-in email** service: nothing to connect, and opens, clicks, bounces and spam complaints are tracked for you. You can also send from your own mailbox over SMTP, and connect a mailbox over IMAP so replies land in Conversations.

Everything here lives under **Conversations → Channels**, and the **Email services** button at the top of that page.

## Who can use it

- Needs the **Conversations and broadcasts** feature on the account's plan.
- Changing email settings, sending domains and mailboxes is for admins: account admins and your agency's team. Other team members don't see **Email services** and see only their own WhatsApp under Channels.

## The three pieces

| What | Where | What it does |
|---|---|---|
| Built-in email | **Channels → Email services** | Sends your emails. No setup. Tracks opens, clicks, bounces and spam complaints. |
| Your own email (SMTP) | **Channels → Your own email (SMTP)** | Optional: sends from your own mailbox or sending service instead (Gmail, Zoho, Outlook, Brevo…). |
| Two-way email (IMAP) | **Channels → Two-way email (IMAP)** | Optional: reads a mailbox so contacts' replies, and replies you send from Gmail or Outlook itself, appear in their conversation. |

Replies to built-in emails can also come straight back into Conversations without any mailbox (see "Replies" below).

## Built-in email

Open **Conversations → Channels → Email services** (managers also find it under **Manage** › **Settings**, on the **Email** tab). The header says which address emails go out from and shows **Built-in email** or **Your own SMTP**.

### Set the sender details

In the **Sending** card:

1. **Send with**: **Built-in email (recommended)**, or **Your own SMTP** (available once you've connected one under Channels).
2. **From name** (optional): for example "Smile Dental".
3. **From address**: once you have a verified domain, type the part before the @ (like `hello`) and pick the domain. Without your own domain, emails come from a shared address shown under the field (on your agency's sending domain if it set one up, otherwise the platform's), and replies go to your reply-to address.
4. **Reply-to address**: where replies go when they don't come back into Conversations.
5. **Postal address**: required by anti-spam laws. It's shown with the unsubscribe link at the bottom of broadcasts and automation emails.
6. Click **Save**.

### Send a test email

In **Send a test email**, type an address in **To** and click **Send test**. It uses the settings saved above, and tells you which address it was sent from. Test emails always go out, even before built-in email is fully switched on, and don't count toward your allowance.

### See this month's numbers

The **Built-in email · (month)** card shows **Sent**, **Delivered**, **Opened**, **Clicked**, **Bounced** (keep under 2%) and **Spam complaints** (keep under 0.1%). Opens and clicks are only tracked for built-in email.

## Send from your own domain

Emails from your own domain (like `hello@yourclinic.in`) get the best delivery.

1. Go to **Channels → Email services**, down to **Sending domains**.
2. In **Add a domain**, type your domain (for example `yourclinic.in`) and click **Add domain**.
3. A table of DNS records appears: three DKIM records (CNAME), a MAIL FROM record (MX) and SPF record (TXT), and a recommended DMARC record. Names, values and the MX record's **Priority** (its own column) have copy buttons.
4. Add these records where your domain's DNS is managed (GoDaddy, Cloudflare, Hostinger…). Some DNS providers add your domain to the name automatically: then enter only the part before `.yourdomain`. If you already have an SPF or DMARC record, keep it and don't add a second one.
5. Click **Verify now**, or wait: pending domains are checked automatically every 10 minutes for 3 days. DNS changes can take from a few minutes to a few hours.
6. When the domain shows **Verified** (and **MAIL FROM ready**), go back to **Sending**, set the **From address** to your domain and click **Save**.

To stop using a domain, click **Remove**. Built-in emails then go out from the shared address again.

A domain can only be added in one place: one client account, or your agency.

## Use your own mailbox to send (SMTP)

Use this if you'd rather send through your own mailbox or sending service. Emails sent this way don't count toward the built-in allowance (your provider handles them), but opens and clicks aren't tracked.

1. Go to **Conversations → Channels**.
2. On **Your own email (SMTP)**, click **Connect email**.
3. Fill in:
   - **From address**: the address emails come from.
   - **From name** (optional).
   - **SMTP server**: for example `smtp.gmail.com`, `smtp.zoho.in` or `smtp.office365.com`.
   - **Port**: 465 by default (587 is also common).
   - **Username**: usually the full email address.
   - **Password / app password**.
4. Click **Check and save**. The app signs in to check the details before saving. The password is stored encrypted.

Connecting SMTP switches **Send with** to **Your own SMTP**. You can switch back to built-in email under **Email services** at any time. Replies to SMTP emails go to your mailbox; connect the same mailbox over IMAP to see them in Conversations. Use **Replace** to change the details, or **Disconnect** to remove it.

**Gmail and Zoho need an app password**, not your normal password. In Gmail: turn on 2-Step Verification in your Google account, then create an app password and paste it here.

## Bring replies into Conversations

There are two ways. Pick one.

### Option 1: Replies (built-in email, no mailbox needed)

When your platform has reply receiving switched on and you send with built-in email, a **Replies** card appears on **Email services**. Each built-in email carries a special reply address that names the contact, so a reply goes straight into that contact's thread.

- **Bring replies into Conversations**: on by default. Turn it off to send replies to your reply-to address instead (for example a mailbox you read over IMAP).
- **Forward a copy to** (optional): every reply is also forwarded to this inbox. Each forwarded copy counts as one built-in email.
- **Add unknown senders as contacts**: for emails sent to your account's general reply address. Replies to an email you sent to a contact always go to that contact.
- Spam and emails with viruses are dropped, and out-of-office replies are skipped. Files are saved on the message.

### Option 2: Two-way email (IMAP)

Connect the mailbox your contacts reply to (Gmail, Outlook, Zoho, your web host). This works with built-in email (set the mailbox as your reply-to address) or with your own SMTP.

1. Go to **Conversations → Channels**.
2. On **Two-way email (IMAP)**, click **Connect mailbox**.
3. Fill in:
   - **Email address**: the mailbox's address.
   - **IMAP server**: for example `imap.gmail.com`, `imap.zoho.in` or `outlook.office365.com`.
   - **Port**: 993 (or 143).
   - **Username** and **Password / app password** (Gmail and Zoho need an app password).
   - Tick **Also add emails from people who aren't contacts yet (creates contacts)** if you want new senders added as contacts. Otherwise only emails from existing contacts are added.
4. Click **Check and save**.

How it works once connected:
- The mailbox is checked every few minutes. The card shows when it was last checked.
- Only emails from the moment you connect are imported.
- Nothing in your mailbox changes: emails stay unread and aren't moved or deleted.
- Emails from contacts are matched by the sender's address. Newsletters, auto-replies and bounces are skipped, and quoted history is cut off.
- Replies you send from Gmail or Outlook itself are read from the Sent folder and show in the thread as **Sent from mailbox**, so the team sees the whole conversation. Sent mail never creates contacts and doesn't mark the thread unread.
- Up to 25 new emails per folder are read each time, each up to 2 MB.

## Limits and safety rules

- **Monthly allowance**: built-in emails count toward your agency's monthly allowance, and your agency can also set a monthly limit for this account. When either is reached, built-in emails fail until the 1st of next month (or until your agency raises it). Emails through your own SMTP don't count.
- **Bounces and complaints**: an address that hard-bounces or marks your email as spam is never emailed again. A spam complaint also unsubscribes the contact.
- **Automatic pause**: if the account's bounce rate over 30 days goes over 2%, or its complaint rate over 0.1% (counted after 200 sends), built-in sending pauses and your agency is told. **Email services** shows "Built-in email is paused". Clean your list (remove old or bought addresses), then ask your agency to resume sending. Your own SMTP, if connected, keeps working.
- **Unsubscribe**: broadcasts and automation emails get your business name, postal address and an unsubscribe link at the bottom, plus a one-click unsubscribe header that email apps show. One-to-one replies from the inbox don't.

## How it connects

- [Conversations](/help/conversations): where you reply and see replies.
- [Broadcasts](/help/broadcasts) and [Automations](/help/automations) use the same sender. Opens, clicks, bounces, spam complaints and unsubscribes (built-in email only) can start "Email event" automations.
- [Reporting](/help/reporting): email results by source, email or day.

## Use it from AI apps (MCP)

Connecting your own SMTP or mailbox needs its password, so that stays in the app. These tools cover the rest:
- `get_email_settings`, `update_email_settings`: the from address, sender name, reply-to and postal address.
- `add_email_domain`, `verify_email_domain`, `remove_email_domain`: your own sending domains and their DNS records.
- `update_email_reply_settings`: whether replies come back into Conversations, a forwarding copy, and new contacts from replies.
- `send_test_email`: one test email with the saved settings.
- `get_messaging_channels`: which channels are connected and working.
- `disconnect_channel`: disconnect your SMTP (`email`), mailbox (`imap`) or website chat (`chat`).
- `send_message` with `channel: "email"` sends an email from a contact's thread.
- `get_email_report`: sent, delivered, opened, clicked, bounced, failed and unsubscribed over 7, 30 or 90 days.
- `get_email_events`: each email with its opens, clicks and bounces, for one contact, broadcast or automation.

## Troubleshooting

**"Couldn't sign in to the mail server: …"** (SMTP) or **"Couldn't sign in to the mailbox: …"** (IMAP). The server, port, username or password is wrong. For Gmail and Zoho, use an app password. Check that IMAP is enabled in your mailbox settings.

**"Couldn't find the server …"** The server name is misspelled. Check your provider's settings page.

**"That server isn't public."** Only servers reachable on the internet can be used.

**"Use port 993 (or 143)"** IMAP only works on these ports.

**"That domain isn't verified yet. Add the DNS records, then press Verify."** Wait until the domain shows Verified before choosing it as your from address.

**"That domain has already been added (here, in another account or by your agency)."** A domain can only live in one place. Remove it there first.

**"That domain belongs to the platform. Use your own domain."** Add a domain you own.

**"Not verified yet. DNS changes can take a few minutes to a few hours; we keep checking."** Double-check the records against the table. A wrong name (with your domain added twice) is the most common mistake.

**"This month's built-in email allowance (…) is used up."** or **"This account's monthly email limit (…), set by your agency, is reached."** Ask your agency to upgrade or raise the limit, or connect your own SMTP.

**"Built-in email is paused (…). Your agency can resume it."** See "Automatic pause" above.

**"The built-in email service isn't switched on yet."** It's still being set up on your platform. Send test emails now, or connect your own SMTP to send today.

**The mailbox card says "Needs attention".** The last check failed; the reason is shown as "Last problem". Usually the password changed: click **Replace** and enter the new one.

**Replies aren't showing up.** With built-in email, check the **Replies** card is on (or that your reply-to address is a mailbox connected over IMAP). With SMTP, connect the same mailbox under **Two-way email (IMAP)**. Only emails received after connecting are imported.

**Can I connect Gmail with "Sign in with Google"?** Not at the moment. Use IMAP and SMTP with an app password.
