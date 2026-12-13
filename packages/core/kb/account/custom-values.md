---
title: Custom values
summary: Save reusable details like a booking link, support number or office hours once, and insert them anywhere as {{custom_values.key}}. Change the value and every message, page and automation that uses it updates.
area: settings
position: 320
---

**Custom values** are reusable pieces of text for this business: a booking link, a support phone number, the address, office hours, the current offer. You save each one once and insert it into messages, emails, pages and automations as a merge tag like `{{custom_values.booking_link}}`. When the detail changes, you change it in one place and everything that uses it shows the new value.

Find it under **Manage** › **Settings**, on the **Custom values** tab.

## Who can use it

- Admins of the account (people who can change its settings) can see, add, change and delete custom values.
- Everyone who writes messages or builds pages can **use** the merge tags; the values are filled in when the message is sent or the page is shown.

## Add a custom value

1. Click **Add value**.
2. Fill in:
   - **Name**: what it is, up to 60 characters, for example `Booking link`. Names must be different from each other.
   - **Value**: the text, up to 5,000 characters, for example `https://calendly.com/dr-mehta`. It can be empty for now.
   - **Folder** (optional): a heading to group values, up to 40 characters, for example `Links`.
3. Click **Add value**. You see "Custom value added."

The value gets a **key** made from its name, in lower case with underscores. `Booking link` becomes `booking_link`, so its merge tag is `{{custom_values.booking_link}}`. If the key is already taken, a number is added (`booking_link_2`).

Good first values: booking link, support phone, address, office hours, current offer.

## Use a custom value

Each value on the page shows its merge tag with a copy button. Paste the tag wherever merge fields work:

- Messages in [Conversations](/help/conversations), saved replies (snippets) and [Broadcasts](/help/broadcasts).
- Emails in [Email templates](/help/email-templates) and automation email and WhatsApp steps. See [Automations](/help/automations).
- Text and links on published pages and funnels. See [Funnels and websites](/help/funnels-and-websites).
- Proposals, estimates, contracts and invoices. See [Documents and invoices](/help/documents-and-invoices).

For example: `Book your visit here: {{custom_values.booking_link}}`.

The business name, phone and address have their own merge fields: `{{location.name}}`, `{{location.phone}}` and `{{location.address}}`. Set the phone and address in [Settings](/help/account-settings) › **Account**.

## Change or delete a value

- Click **Edit** next to a value, change its **Name**, **Value** or **Folder**, and click **Save**. "The merge tag stays the same, so existing messages keep working." You see "Saved. Every message using it now shows the new value."
- Click **Delete** and confirm. "Messages that use this tag will show it blank."

Renaming a value doesn't change its key, so existing tags keep working.

## Try a message

The **Try a message** box at the bottom of the page lets you test merge tags before you use them:

1. Type or edit a message on the left. It starts with an example using `{{contact.first_name | there}}`, `{{location.name}}` and `{{custom_values.booking_link}}`.
2. Click any tag button to insert it at the cursor. Tags are grouped:
   - **Contact**: First name, Last name, Full name, Email, Phone, Company.
   - **Account**: Business name, Agency name.
   - **Date**: Today, Year (in the account's time zone).
   - **Contact custom fields**: every custom field the account has.
   - **Custom values**: every value on this page.
3. The right side shows the message filled in for your newest contact. If there are no contacts yet, add one to preview with real data.

If you type a tag that doesn't exist, you see "Unknown tags (they'll be blank)" with the list.

Tip: add a fallback for empty values with a `|`, for example `{{contact.first_name | there}}` shows "there" when the first name is empty.

## How it connects

- **Automations** have an **Update custom value** step that sets one of the account's custom values (merge fields work in it, for example `{{webhook.date}}`). Later steps of the same run see the new value. An **Ask AI** step can also save its answer to a custom value. See [Automations](/help/automations).
- **Funnel templates** can create custom values they need, such as `whatsapp_group_link`, `join_link`, `replay_link`, `offer_link` and `host_name`, so their pages work straight away. See [Funnels and websites](/help/funnels-and-websites).
- **AI writers** (the email and page writers, and connected AI apps) treat your custom values as known facts about the business. Missing facts become placeholders for you to fill in.
- Your agency's **templates** can add custom values to the account. A value the account already has (the same key) keeps the account's own text. Check the page after a template is loaded and fill in anything that's still empty.
- Contact details come from [Contacts](/help/contacts) and its custom fields; the business name comes from [Account settings](/help/account-settings).

## Use it from AI apps (MCP)

- `list_custom_values`: the account's custom values (facts used as `{{custom_values.key}}`).
- `set_custom_value`: create a custom value, or change one by its id (admins).
- `get_brand_kit`: also returns the custom values, with the brand kit.

## Troubleshooting

- **"A custom value with that name already exists."**: pick another name, or edit the existing value.
- **"Give it a name"**: the name can't be empty.
- **"Keep it under 5,000 characters"**: shorten the value.
- **"Only admins can change custom values."**: ask an admin of the account.
- **A message shows a blank where the value should be**: the value is empty, was deleted, or the tag is misspelled. Copy the tag again from the Custom values page and check it in **Try a message**.
