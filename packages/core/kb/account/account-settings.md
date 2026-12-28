---
title: Account settings
summary: Change the client account's name and time zone, add the logo used on emails, set the brand kit (colours, font, tagline, tone of voice), fill in GST details so tax invoices are issued automatically, and delete the account.
area: settings
position: 310
---

The **Settings** page holds the client account's own settings and registered business details. Find it under **Manage** › **Settings** in the sidebar. Its tabs are **Account**, **Brand**, **Email**, **AI**, **Custom values**, **Team** and **GST**: this page covers **Account** (the name, time zone and, for agency staff who may delete accounts, **Delete this account**), **Brand** (the logo and brand kit) and **GST** (GST and invoices). **Email** is your account's sending settings (see [Email channels](/help/email-channels)), **AI** is [AI connection](/help/ai-connection), and **Custom values** and **Team** have their own guides. You only see the tabs you can use.

Your personal settings (your name, calendar, email signature, password and two-step sign-in) are not here; they're in **My profile** (click your name at the bottom of the sidebar). The theme is in that menu too. See [Getting started](/help/getting-started).

## Who can use it

- You need the **Change settings, custom fields and values** permission to change anything here. Account owners, account admins and agency staff usually have it, and they see **Settings** in the sidebar.
- People who can only open settings (the **Open settings** permission) or Payments can view the page, with everything greyed out: "Only people who can change settings can edit this."
- The **Kind** field and **Delete this account** are only for agency staff with the right agency permissions (see below).

## Account

"The account's name and the time zone its calendars, reports and scheduled sends use."

1. Change the **Name** (2 to 100 characters).
2. Change the **Time zone**: start typing and pick one from the list, for example `Asia/Kolkata`.
3. Fill in the **Business phone** and **Business address** (optional). They fill the merge fields `{{location.phone}}` and `{{location.address}}` in messages, emails, automations, documents and published pages. Leave a box empty to clear it.
4. Agency staff who can create client accounts also see **Kind**: **Client business** or **Our own workspace** (the agency's internal account).
5. Click **Save**. You see "Saved."

The time zone is used in many places: calendars, reports and scheduled sends, Dashboard times, task due times, `{{right_now.*}}` merge fields (today's date and so on), the Activity log, and dates in exports.

## Logo

"Shown on emails this account sends." If you don't add one, emails use the business name. The logo also shows at the top of your calendars' booking pages.

1. Click the file box and choose a PNG, JPG or WebP image, up to 1 MB.
2. Click **Upload**. You see "Logo updated."

To take it off, click **Remove logo**.

### Logos in dark mode

Phones and mail apps in dark mode show emails on a dark background, where a logo with dark text can disappear. So emails
show your logo on its own small rounded panel, part of the image itself: white behind a dark logo, dark grey behind a
light (white) one. A logo that already has a solid background is shown as it is. This keeps it readable in light and
dark mode, Gmail included. Under the logo, **How your logo looks in emails** shows it in light mode, Gmail's dark mode
and Apple Mail's dark mode.

Mail apps that support dark mode (Apple Mail, iPhone Mail, Outlook for Mac and some others) show a dark-mode version
instead: by default a copy made automatically, with your logo's black and grey text turned white and its colours kept.
If you have your own version with light text, add it under **Dark-mode logo**: choose the file and click **Upload
dark-mode logo** ("Dark-mode logo updated."). **Remove dark-mode logo** goes back to the automatic copy.

## Brand kit

"New pages, forms and emails start in these colours and font, the page editor offers them, and the AI writers use the tagline and tone of voice."

1. **Business name**: the name your students see on your student portal, on its sign-in page ("Sign in to ..."), in its header and on the browser tab. The AI writers use it too. Left empty, the account's name is used.
2. **Colours**: up to 8 hex codes, separated by commas, with the main colour first, for example `#1f6feb, #f97316, #111827`. Until you add colours, the agency's colour is used.
3. **Page font**: **Modern** (sans serif) or **Classic** (serif).
4. **Tagline**: a short line, up to 200 characters, for example "Healthy smiles for the whole family".
5. **Tone of voice**: how the business writes, up to 1,000 characters, for example "Warm and simple. Short sentences, no jargon. We say 'you' and 'we'." The AI page and email writers and connected AI apps write like this.
6. **Privacy policy link** and **Terms link**: your own pages, as full `https://` addresses. They show at the bottom of your student portal (courses and community) and its sign-in page. Left empty, no links are shown.
7. Click **Save brand kit**. You see "Brand kit saved."

Your student portal also shows your logo and main colour in its header, on its sign-in page and as the browser tab's icon.

## GST and invoices

When a product with GST turned on is paid, a tax invoice is issued automatically, and the buyer gets a link to it on the thank-you page and by email. A badge shows **Invoices on** once the GSTIN, legal name and registered address are filled in, and **Invoices off** until then.

1. **GSTIN**: your 15-character GST number. Once entered, the state it belongs to shows under the box.
2. **Legal name**: as on your GST registration.
3. **Registered address**: street, city, state and PIN.
4. **HSN/SAC**: 4 to 8 digits, for example `999293`. Products can override it.
5. **GST rate (%)**: a whole number from 1 to 40 (18 by default).
6. **Invoice prefix**: 1 to 3 letters or numbers. The next invoice number is shown under it.
7. **Email buyers their invoice, and their credit note when you refund**: on by default. These emails are sent from this account's email and saved in the contact's conversation.
8. Click **Save**. You see "Business profile saved."

How invoice numbers work: they run per financial year (April to March), like `PREFIX/2026-27/0001`, `0002` and so on. GST allows at most 16 characters, which is why the prefix is up to 3. Sales are charged CGST + SGST in your state; buyers aren't asked for their GSTIN or address.

To get invoices for a product, also turn GST on for that product in Payments. See [Payments](/help/payments).

## Delete this account

Only agency staff with the **Delete client accounts** permission see this.

1. Click **Delete account**.
2. Type the account's name to confirm, and click **Delete account**.

What happens: "Nobody can open it, its pages, forms and booking links stop working and nothing more is sent from it." The agency can restore it from its client accounts for 7 days. After that it's deleted for good with all its data. See [Client accounts](/help/client-accounts).

## How it connects

- The **brand kit** is used by new pages, forms and emails, the page editor, and the AI writers. See [Funnels and websites](/help/funnels-and-websites), [Forms](/help/forms) and [Email templates](/help/email-templates).
- The **logo** appears on the account's emails.
- **GST details** are used for tax invoices and credit notes on paid orders. See [Payments](/help/payments) and [Documents and invoices](/help/documents-and-invoices).
- Facts like your booking link and support number belong in [Custom values](/help/custom-values).
- Other account-wide settings live with their module, for example the AI keys under [AI connection](/help/ai-connection), email sending under [Email channels](/help/email-channels), and WhatsApp under [WhatsApp](/help/whatsapp).

## Use it from AI apps (MCP)

- `get_brand_kit`: the business name, brand kit (colours, font, tagline, tone of voice, logo and dark-mode logo, and `emailLogo`: the logo pictures emails show in light and dark mode) and custom values. AI apps read this before writing pages or messages.
- `set_email_logo`: set or remove the logo on emails (`variant` `light`, the default) or the dark-mode logo (`variant` `dark`), from an https image link (`upload_media` gives one); `null` removes it. Needs permission to change the account's settings.
- `update_brand_kit`: change the brand kit, including `business_name`, `privacy_url` and `terms_url`. Only the fields given change. Needs permission to change the account's settings.
- `update_client_account`: rename the account or change its time zone (or, for agency staff, its kind).
- `update_business_details`: set the business phone and address (`{{location.phone}}`, `{{location.address}}`); an empty value clears one. `get_workspace` shows them. Needs permission to change the account's settings.
- `delete_client_account`: delete (archive) the account, restorable for 7 days (agency staff only).
- `get_tax_profile` and `update_tax_profile`: read or change the GST tab (GSTIN, legal name, address, HSN/SAC, GST rate,
  invoice prefix and whether buyers get their invoices by email). Only the fields given change.
- `get_ai_settings`, `set_ai_model`, `delete_ai_key` and `revoke_ai_connection_link`: see the AI tab, change a key's
  model, remove a key or turn off a connection link (admins). Keys are pasted in the app and never shown.
- `list_my_alerts` and `dismiss_my_alert`: your alerts at the top of the page.
- `get_my_profile`, `update_my_profile` and `set_my_theme`: your own name, phone, time zone and light or dark theme. A phone number that signs you in with WhatsApp changes only in the app.
- `list_account_switcher` and `pin_account`: the accounts you pinned and opened last in the account switcher, a search across your accounts, and pinning or unpinning one.
- `list_my_connections`, `disconnect_my_calendar`, `disconnect_my_zoom` and `disconnect_my_ai_app`: see and disconnect
  your own calendar, Zoom and AI apps. Connecting them happens in the app.

## Troubleshooting

- **"Only people who can change settings can edit this."**: you can view but not change settings. Ask an admin.
- **"The logo must be 1 MB or smaller."** / **"Use a PNG, JPG or WebP image."** / **"That file doesn't look like a valid image."**: export the logo again as a PNG, JPG or WebP under 1 MB.
- **"Colours are written like #1f6feb."** / **"Up to 8 colours."**: use 6-digit hex codes separated by commas, no more than 8.
- **"That GSTIN doesn't look right"**: check the 15 characters.
- **"Enter the legal name on your GST registration"** / **"Enter your registered address"**: both are needed once you enter a GSTIN.
- **"HSN/SAC is 4 to 8 digits"** and **"1 to 3 letters or numbers"** for the invoice prefix.
- **"No invoice: fill in GSTIN, legal name and address in Business profile, and tick GST on the product."**: complete GST and invoices here, then turn GST on for the product.
- **Times look wrong on the Dashboard or in messages**: check the account's **Time zone**.
