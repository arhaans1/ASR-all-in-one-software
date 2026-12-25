---
title: WhatsApp
summary: Connect WhatsApp to message contacts from Conversations, automations and broadcasts. Use the official WhatsApp Business (Cloud) API, connected with Facebook or manually, and/or link phones by QR code and message their WhatsApp groups. Create and submit message templates for Meta's review, and keep them in folders.
area: conversations
position: 80
---

You can message contacts on WhatsApp from Conversations, automations, booking reminders and broadcasts. There are two kinds of WhatsApp connection, and an account can use both:

| | WhatsApp (official API) | WhatsApp (QR) |
|---|---|---|
| What it is | Meta's WhatsApp Business (Cloud) API on your own WhatsApp Business Account | Your normal WhatsApp or WhatsApp Business app, linked like WhatsApp Web |
| How you connect | **Connect with Facebook** (quickest, when your platform offers it) or manual setup with your own Meta app | Scan a QR code with your phone |
| Numbers | One per account | Up to 5 per account; each team member can link their own |
| Cost | Meta bills conversations to your own WhatsApp Business Account | No Meta account or per-message fees |
| 24-hour rule | Free-form messages only within 24 hours of the contact's last message; otherwise an approved template | No such rule |
| Broadcasts | Yes (approved templates) | No |
| Best for | Reliable, approved business messaging at scale | Replies and messages people expect |

Find both under **Conversations → Channels**.

## Who can use it

- Needs the **Conversations and broadcasts** feature on the account's plan.
- Connecting, replacing and disconnecting the WhatsApp API, and managing templates, is for admins (account admins and your agency's team).
- Anyone who can **Send messages** can link, reconnect and unlink **their own** WhatsApp (QR) number. Admins can add numbers for anyone, add a shared line, change a number's owner, unlink any number and pick the default.
- Everyone who can open conversations can see the templates list and send approved templates.

## WhatsApp API: connect with Facebook (quickest)

When your platform has it switched on, the **WhatsApp** card shows **Quickest: connect with Facebook**. You don't need your own Meta app, token or webhook.

1. Go to **Conversations → Channels**, to the **WhatsApp** card.
2. If the number is already used in the WhatsApp Business app on your phone and you want to keep using the app too, tick **This number already uses the WhatsApp Business app, and I want to keep using the app on my phone too**.
3. If the number already has a two-step verification PIN, open **Number already has a two-step verification PIN?** and type the 6-digit PIN. Leave it empty for a new number: a PIN is set for you and kept encrypted.
4. Click **Connect with Facebook**. Allow pop-ups for the site if your browser asks.
5. In Meta's window, sign in and pick (or create) your business, WhatsApp Business Account and phone number. Finish every step.
6. Keep the page open while it says "Finishing the setup with Meta". This can take up to a minute.
7. When it says **Connected**, the page reloads with your number. Messages, delivery receipts and template reviews now come in automatically.

### "Pending registration"

Sometimes Meta can't register the number straight away, for example a Meta virtual number whose display name is still in review. The card then shows **Pending registration** and "Saved, but not registered with WhatsApp yet", with Meta's reason.

- Your Facebook connection is kept. The app tries again automatically when Meta approves the display name, and on a schedule (the next try is shown).
- Messages can't be sent from this number until it's registered.
- Click **Retry registration** to try now. Only type a PIN if the number already had two-step verification and Meta says the PIN doesn't match.
- **Connect with Facebook again** is offered under the card. In Meta's window, pick your existing WhatsApp Business Account instead of creating a new one: Meta allows only 2 virtual numbers per business, and each new account uses one up.

## WhatsApp API: manual setup with your own Meta app

Use this if Connect with Facebook isn't offered, or you prefer your own Meta app (**Set up manually**). The **WhatsApp (Cloud API) setup guide** card on the Channels page walks you through it with direct links:

1. **Have a Meta business portfolio** (Meta Business Suite).
2. **Create a Business app and add WhatsApp** (developers.facebook.com).
3. **Add and verify your number, display name and payment method** in WhatsApp Manager. The number can't be in use on the WhatsApp app at the same time. Meta reviews the display name.
4. **Create a permanent token (system user)**: in Business Settings → System users, add an admin system user, assign the app and the WhatsApp Business Account with full control, then generate a token that never expires with the `whatsapp_business_messaging` and `whatsapp_business_management` permissions.
5. **Copy the app secret**: your app → App settings → Basic.
6. **Copy the phone number ID and WhatsApp Business Account ID**: your app → WhatsApp → API setup.
7. Click **Connect WhatsApp** (or **Set up manually**) and fill in **Phone number ID**, **Permanent access token**, **App secret** and, optionally, **WhatsApp Business Account ID** (needed for templates). Click **Check and save**. The details are checked with Meta and stored encrypted.
8. **Add the webhook**: in your app → WhatsApp → Configuration → Webhook, paste the **Callback URL** and **Verify token** now shown on the WhatsApp card, then subscribe to the `messages` and `message_template_status_update` fields.
9. **Switch the app to Live**: App settings → Basic, add your privacy policy URL, then turn App mode to Live.

Once connected, each step in the guide is checked live with Meta and shows **Done**, **To do** or **Can't tell yet**. The last check turns Done when a real incoming message arrives.

To change details later, click **Replace**. **Disconnect** removes the connection; the number stays registered with WhatsApp, so you can connect it elsewhere.

## The 24-hour window

Meta only allows free-form messages on the official API within 24 hours of the contact's last WhatsApp message. Outside the window you must send an approved template. In Conversations, **Send as → WhatsApp** shows "(24h window closed)" and the **Approved template** box is ticked for you. Scheduled free-form messages are refused if the window will have closed by the send time.

## WhatsApp templates

Templates are pre-approved messages for the official API. They're the only way to message someone who hasn't written in the last 24 hours, and the only kind of WhatsApp broadcast.

Templates need your **WhatsApp Business Account ID** on the connection. Connect with Facebook adds it for you. With manual setup, add it in the **Message templates** box on the WhatsApp card and click **Check and save**.

### Create and submit a template

1. Go to **Conversations → Templates** (or **Manage templates** on the WhatsApp card).
2. Click **New template**.
3. Fill in:
   - **Name**: lowercase_with_underscores, for example `enquiry_thank_you`.
   - **Language**: for example `en`, `en_US` or `hi`.
   - **Category**: **Utility** (updates about something they asked for), **Marketing** (offers, news, reminders to buy) or **Authentication** (one-time codes).
   - **Header** (optional, 60 characters). It can have one variable `{{1}}`, with a sample.
   - **Message** (up to 1,024 characters). Click **Add variable** to add `{{1}}`, `{{2}}`… They're filled in when sending. Give a realistic **sample value** for each; Meta reviews the template with them.
   - **Footer** (optional, 60 characters, no variables).
   - **Buttons** (optional, up to 10): **Quick reply**, **Link** (an https link, which may end in `{{1}}` with a **Sample link**) or **Call** (a phone number with country code). Button text is up to 25 characters.
4. Check the WhatsApp-style **Preview** on the right.
5. Click **Save draft** to keep working on it, or **Submit to Meta** to send it for review.

Review usually takes minutes, sometimes up to a day. The status updates by itself: **Draft**, **In review**, **Approved**, **Rejected** (with Meta's reason), **Paused** or **Disabled**. Tip: Utility templates are approved fastest and cost less than Marketing ones.

- Only drafts and rejected templates can be edited. To change an approved template, make a new one.
- **Refresh from Meta** brings in templates you already made in WhatsApp Manager, and their latest status.
- **Delete here and at Meta** removes a submitted template in both places; messages using it can't be sent any more. Drafts show **Delete draft**.

### Folders, search and filters

A long template list is easier to manage in folders. Folders only organise the templates page: nothing changes at Meta, and sending works the same. Templates in no folder stay at the top level.

- **New folder** (admins) makes a folder where you are, so open a folder first to make a subfolder. Folders nest up to 5 levels.
- **New template** inside a folder puts the new template in that folder.
- To move templates, tick them (or tick the box at the top to select them all) and click **Move to…**. You can also drag a template or a folder onto another folder, or onto a name in the path above the list. Any template can be moved, including approved ones.
- A folder's **⋯** menu has **Rename**, **Move to…** and **Delete folder**. Deleting a folder never deletes templates: what was inside moves up a level.
- **Search templates** finds templates by name or message text. The **status** and **category** filters show, for example, only rejected or only Marketing templates. A search or filter looks in every folder and shows each template's folder. Click **Clear** to go back to the folders.

### Send a template

- **From the inbox**: pick **Send as → WhatsApp**, tick **Approved template**, choose the template, fill in each variable (and header or link values if it has them), check the preview and send. You can also schedule it with **Send later**.
- **In automations**: use the **Send WhatsApp template** step.
- **To your own team**: an automation's **Notify team** step can send it to team members' phones, outside **Conversations**. See [Automations](/help/automations).
- **As a broadcast**: pick **WhatsApp (approved template)** as the broadcast's channel. Variables can use merge fields like `{{contact.first_name}}`. See [Broadcasts](/help/broadcasts).

## WhatsApp (QR): link a phone

WhatsApp (QR) links a normal WhatsApp or WhatsApp Business app to the account by scanning a QR code, like WhatsApp Web. Replies come back to the same contact thread.

**Connect a number**
1. Go to **Conversations → Channels**. (Team members see this page as **Your WhatsApp**.)
2. On the **WhatsApp (QR)** card, click **Connect a number** (team members: **Connect my WhatsApp**). A window opens with three steps.
3. **Country**: pick the country of the WhatsApp number (it's filled in from your location; change it if the number is from somewhere else). Admins also choose whose number it is: **Mine**, a team member, or **The account (shared line)**. Click **Continue**.
4. **Scan QR**: on the phone, open WhatsApp → **Settings** (iPhone) or **⋮** (Android) → **Linked devices** → **Link a device**, and point the phone at the code. The code refreshes by itself; after about 3 minutes without a scan, click **Get a new code**.
5. **Connected**: the window shows the number that linked. Click **Done**.

The country matters for contacts saved without a country code (for example "98765 43210"): messages from this number go to them with that country's code. Numbers saved with a + code are sent as saved. Admins can change a number's country by reconnecting it.

Tiles at the top show how many numbers there are, how many are connected, how many need connecting, and the messages sent in the last 30 days. Each number is a card with its phone and flag, its messages sent in the last 30 days, owner (or "Shared line"), when it connected (or since when it's been down), a status (**Connected**, **Connecting**, **Waiting for scan**, **Reconnecting**, **Disconnected** or **Not linked**) and a star on the default. Buttons:
- **Reconnect** / **Scan QR**: link it again (owner or admin). It opens the same window at the QR step.
- **Disconnect** / **Remove**: asks first, then unlinks it from WhatsApp and removes it (owner or admin). Its threads and messages stay.
- **Create contacts from unknown numbers** (owner or admin): off by default, so only messages from people already in your contacts appear in Conversations. Messages from anyone else aren't saved here; they stay on the phone. **Turn on** to add every new sender as a contact.
- **Owner** (admins): give the number to a team member or make it the shared line. Replies to a number are assigned to its owner.
- The star (admins): make it the account's **default** number.

Rules: up to 5 numbers per account, one number per person. Keep each phone online at least every couple of weeks, or WhatsApp unlinks it.

### Which number sends

When a message goes out on WhatsApp (QR):
1. The number you picked (the **From** menu in the inbox, or a "Send WhatsApp message" step set to a specific number, the booked closer's number or the contact owner's number).
2. Booking confirmations and reminders: the booked team member's number.
3. The number the thread is on (the one the contact last wrote to, or last sent from).
4. The contact owner's number.
5. Yours (when you send from the inbox).
6. The account's default.

**The booked closer's number** (automation step): the team member the contact's appointment is assigned to, else the calendar's owner. It uses the appointment that started the automation (an "Appointment booked" trigger, for example), else the contact's next upcoming appointment, else their latest one. So a prospect hears from their closer even when someone else owns the contact. If the closer has no linked number, the contact owner's number sends, then the rest of the list.

If that number is down, the default sends instead. If the default can't send either, the message fails and asks you to scan the QR code again.

### When a number disconnects

The number's owner and the account's admins get an alert at the top of the app, with a **Reconnect** link, and an email. This happens when someone unlinks it in the app, when the phone logs it out (WhatsApp → Linked devices → Log out), or after it has been disconnected for 15 minutes.

### Keep it safe

WhatsApp (QR) is unofficial. WhatsApp may restrict numbers that send bulk or unsolicited messages. Use it for replies and messages people expect, and use the official API with templates for bulk messaging.

### WhatsApp groups

A linked number can message the WhatsApp groups it's in. Each group you turn on becomes a contact, so you can message it from Conversations and send it automations.

1. Go to **Conversations → Channels**. On a connected number's card, choose **Groups**.
2. The window syncs the number's groups from WhatsApp. Tick the groups you want and **Save**.
3. Each group appears in **Contacts**, named after the group and tagged **wa group**.

- **Sending:** messages to a group go only from the number in the group, over WhatsApp (QR). If that number is down, the message fails; no other number sends instead. You can write from Conversations or from the **WhatsApp** tab on the group's contact page.
- **Automations:** use the "Send WhatsApp message" step with WhatsApp (QR). To send a sequence to several groups, start a workflow with the trigger **Tag added: wa group** and tick **Also start for WhatsApp groups**, or add the group contacts to a workflow. Groups never start other automations, such as "Contact created", so nothing posts in a group by accident. Broadcasts don't send to groups.
- **Replies:** what members write comes into the group's conversation, starting with the sender's name and number. The "Message in a WhatsApp group (QR)" trigger can start a workflow from it. Your number only needs to be a member, not an admin.
- **Turn a group off:** untick it in **Groups**, or choose **Turn off** on its contact page. The contact and its conversation stay.
- **Limits:** up to 50 groups per number. Messages to groups go out a few seconds apart.

**Avoid a ban:** WhatsApp bans numbers that message groups too much. On a new number, wait 2 to 3 weeks before messaging groups, start with 5 to 10 messages a day, message only groups that expect it, and vary the wording.

## Files and media

Up to 5 files (10 MB each) can be sent from the inbox over both the API and QR. Each file is its own WhatsApp message, and your text is the caption of the first file. Photos, videos, voice notes, documents and stickers that contacts send are saved on their message within about a minute (files over 10 MB aren't saved).

## Limits

- WhatsApp messages count toward a monthly WhatsApp allowance on your agency's plan.
- Do not disturb for WhatsApp blocks both the API and QR numbers. A reply of STOP turns it on; START turns it off.
- On the official API, Meta's own messaging limits and pricing apply to your WhatsApp Business Account.

## How it connects

- [Conversations](/help/conversations): reply, pick the number, send templates.
- [Automations](/help/automations): "Send WhatsApp message" and "Send WhatsApp template" steps, and the "Customer replied (email or WhatsApp)" trigger.
- [Broadcasts](/help/broadcasts): template broadcasts on the official API.
- [Calendars](/help/calendars): booking confirmations and reminders by WhatsApp.
- [Website chat and AI replies](/help/website-chat-and-ai-replies): the AI can answer WhatsApp (API) and WhatsApp (QR) messages.

## Use it from AI apps (MCP)

- `list_whatsapp_numbers`: the account's WhatsApp (QR) numbers, owners, status and default.
- `send_message`: send on `whatsapp` (free text within 24 hours, or `template_id` with `template_params`) or `whatsapp_qr` (optionally `whatsapp_number_id`).
- `list_whatsapp_templates`: templates, their review status and folder (`folder` narrows to one folder, `""` to templates in no folder; `refresh: true` syncs from Meta, admins).
- `get_whatsapp_template`: one template with its variables.
- `create_whatsapp_template`: write a template and submit it to Meta (admins; or save a draft with `submit: false`).
- `update_whatsapp_template`: change a draft or rejected template and submit it again (admins).
- `delete_whatsapp_template`: delete a template here and at Meta (admins).
- `set_whatsapp_business_account`: link the WhatsApp Business Account your templates live in (admins).
- `create_whatsapp_template_folder`, `update_whatsapp_template_folder`, `delete_whatsapp_template_folder`, `move_whatsapp_templates`: organise templates in folders (admins).
- `retry_whatsapp_registration`: register the API number with Meta again, with its 6-digit PIN if it has one (admins).
- `remove_whatsapp_number`: unlink a WhatsApp (QR) number (its owner or an admin).
- `set_default_whatsapp_number`, `set_whatsapp_number_owner`: the default number and who owns each number (admins).
- `set_whatsapp_number_create_contacts`: whether unknown senders to a QR number become contacts (its owner or an admin).
- `list_whatsapp_groups`, `save_whatsapp_groups`, `turn_off_whatsapp_group`: choose which groups a linked number records and sends to.
- `disconnect_channel` with `channel: "whatsapp"`: disconnect the API number.

Linking a number (scanning the QR code) and connecting the API (Facebook sign-in or a token) happen in the app.

## Troubleshooting

**"WhatsApp rejected these details: …"** (manual setup) The phone number ID, token or Business Account ID is wrong, or the token lacks the two WhatsApp permissions.

**"This WhatsApp number is already connected to another account here. Disconnect it there first."** A number can only be connected to one client account.

**"The Facebook window was closed. Nothing was connected."** Open it again and finish every step.

**"Meta finished but didn't send the sign-in code to this page."** Allow pop-ups for this site and connect again, picking the same WhatsApp Business Account.

**"Couldn't load Facebook. Check that nothing (like an ad blocker) blocks connect.facebook.net."** Turn off the blocker for this site.

**"Connect the WhatsApp API under Conversations → Channels first."** Templates and WhatsApp broadcasts need the official API, not a QR number.

**"Add your WhatsApp Business Account ID under Conversations → Channels → WhatsApp first."** Add it in the Message templates box on the WhatsApp card.

**"There's already a template with this name and language."** Use another name.

**"Only drafts and rejected templates can be edited."** Make a new template to change the wording.

**"Meta said: …"** Meta refused the template or message; fix what it says and try again.

**"An account can link up to 5 WhatsApp (QR) numbers."** Remove a number first, or ask your agency.

**"That team member already has a WhatsApp number here. Each person has one."** Change the existing number's owner instead.

**"You can link and remove only your own WhatsApp number."** Ask an admin to change other numbers.

**"The QR code wasn't scanned in time. Click Scan QR to try again."** Click **Scan QR** and scan within a few minutes.

**"Not available yet: the WhatsApp worker server isn't set up for this app."** WhatsApp (QR) isn't set up on your platform. Ask your agency.

**Someone wrote to a QR number but isn't in Conversations.** They aren't a contact yet. Add them as a contact with that phone number (their next message appears), or turn on **Create contacts from unknown numbers** on the number's card.

**A QR number keeps showing "Disconnected" or "Not linked".** Open WhatsApp on the phone, make sure it's online, and click **Reconnect**.
