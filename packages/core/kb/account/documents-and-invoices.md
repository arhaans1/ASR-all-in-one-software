---
title: Proposals, estimates, contracts and invoices
summary: Write proposals, estimates, contracts and GST or non-GST invoices, send them for the client to accept, sign and pay online, and automate templates, recurring invoices and reminders.
area: payments
position: 170
---

**Proposals & invoices** is where you bill clients the way many Indian agencies and service businesses do: a proposal, then an estimate and a contract to sign, then a GST or non-GST invoice once the client pays (often by bank transfer, or online with Razorpay). Each document converts into the next one with the same client and lines, so you never type things twice.

Open it from **Payments**, then **Proposals & invoices** at the top of the page. You can also start one from a contact: the contact's page has a **Proposals & invoices** card with their documents and a **New** button. Open a deal in **Opportunities** for the same: its **Proposals & invoices** section lists the deal's documents (and its contact's that aren't for any deal), and **New proposal** starts one with the client, the deal's name and its value filled in.

The list has tabs for **All**, Proposals, Estimates, Contracts and Invoices, and a search box ("Search number, title or client"). At the top you'll find **Templates**, **Recurring**, **Settings** and **New document**.

## Who can use it

- The account's plan must include the **Payments** module.
- **Open payments** (payments.view) lets someone see documents, templates and recurring invoices.
- **Products, proposals and invoices** (payments.manage) is needed to create, edit, send, convert and void documents, record payments, and manage signers, templates and recurring invoices. It suits a sales closer.
- **Settings** (bank details, UPI ID, numbering, saved signature and stamp) also needs **Change settings, custom fields and values** (settings.edit), so only admins can change them.
- Sending by email or WhatsApp also needs access to Conversations. Without it, use **Mark sent and get the link** and share the link yourself.

## The flow at a glance

1. **Proposal**: add one for a contact, with lines from your products, and write the proposal text. Send it.
2. **The client opens it** on their own link (no sign-in). Opening marks it **Viewed**. They **accept** or **decline** with a reason, and can be asked to draw a signature.
3. **Next step**: **Make estimate**, **Make contract** or **Make invoice** copies the client, lines, GST setting, notes and terms into a new draft and links the two (shown under **Related**). You can skip steps, for example go straight from a proposal to an invoice.
4. **Payment**: the client pays by bank transfer or UPI (with **Show our bank details** on) and you **Record a payment**, or they pay online with Razorpay.
5. **Invoice**: numbered from your invoice series, shown as a "Tax Invoice" (GST) or "Invoice" (non-GST). Once paid, the client's copy shows it's paid.

Statuses: Draft, Sent, Viewed, then Accepted, Signed or Declined. Invoices go Sent, Part paid, Paid, and can show **Overdue**. Any sent document can be **Voided**: it keeps its number and the client sees it was cancelled. Only drafts can be deleted. A declined document can be changed and sent again.

Once a document is accepted, signed, paid or voided, what the client agreed to (number, client, lines, GST setting, place of supply, text, terms) can't be changed. Make the next document, or a new one, instead.

## Create a document

1. Click **New document** (or **New proposal**, **New invoice** and so on from a tab).
2. Optionally pick **Start from a template**.
3. Pick the **Type**: proposal, estimate, contract or invoice.
4. Pick the **Client**, or "No contact yet (type the client's details)". The client's details come from the contact and their company.
5. Pick **Tax**: **GST bill** (CGST + SGST or IGST, GSTINs shown) or **Non-GST bill** (no tax lines).
6. Add an optional **Title** and **Start with a product**.
7. Click **Create draft**. The editor opens.

### The editor

- **Details**: **Number** (unique for its kind), **Title**, **Date** and the due or valid-until date.
- **Client**: **Contact name**, **Company / billing name**, **Email**, **Phone**, **GSTIN**, **PAN**, **Billing address** and **State**. Changes apply to this document only. **Update client from contact** pulls the latest details from the contact and company.
- **Lines**: **Add a product** or type a line by hand. Each line has an item, description, quantity, unit price in rupees, HSN or SAC and GST rate. Prices are before GST: a product priced "GST included" is worked back to its price before GST. Changing a price here never changes the product.
- **Tax** and **Place of supply** (GST bills): each line has a rate from 0 to 40%. When the place of supply is your state, tax splits into CGST and SGST; otherwise it's IGST. The place of supply follows the client's state unless you pick one.
- **Notes, terms and payment**: notes, terms, **Show our bank details (pay by bank transfer or UPI)**, **Add a Razorpay payment link**, reminders and signing options.
- Click **Save** to keep your changes.

Don't have the client's GSTIN or address? On the contact's page, the **Billing details** card has **Request billing details**, which sends the client a form to fill in themselves (see [Contacts](/help/contacts)).

### Optional items and quantities (proposals and estimates)

Each line can be marked **Optional (the client can untick it)**, with **Ticked to start** deciding whether it starts in the total. A line can also let **the client pick the quantity**, from 1 up to a maximum (1000 if left blank). The client sees a **Choose your items** box above Accept, with the total updating as they pick. When they accept, their choices become the document's lines.

### Write with AI

Under a proposal's or contract's text, describe it in a line (for example "3-month Meta ads plan to get more patient enquiries") and click **Write with AI**, or **Improve with AI** when text is already there. It uses the account's own AI key and counts as one AI request from your plan. It reads the title, client, saved lines and your brand kit, and never invents prices, dates or results: missing facts come back as `[add ...]` for you to fill in. Nothing is saved until you click **Save**. An AI contract is a starting draft, not legal advice.

### Format the text

Proposal and agreement text, notes and terms can be plain text or formatted with simple signs:

- `## Heading` and `### Smaller heading`
- `**bold**` and `*italic*`
- `- item` for bullets, `1. item` for numbered lists
- `> text` for a highlighted box
- `---` on its own line for a divider
- Tables, with a row per line: `| Phase | Weeks |`, then `| --- | --- |`, then your rows

Clients see the finished look, on the page and in the PDF. Text you wrote before reads as it did. The PDF leaves out emoji; for text in Hindi or another Indian script, use **Print** on the page instead of the PDF.

### Add visual blocks

Under a proposal's or agreement's text, the **Add** buttons put in a ready-made block to type over: **Details**, **Steps**, **Figures**, **Scope**, **Two cards**, **Grid** and **Callout**. A block starts with a line like `:::steps` and ends with `:::`:

```
:::steps
### Meta ads
India only
### High-ticket programme {highlight}
Target 8%+ of buyers upgrade
:::
```

- Each card or row starts with `### Title`, with its text on the lines below. Use `- ` for bullets.
- A big figure or a small line above the title goes first: `### 14 | working days to launch`.
- `{highlight}` after a step's title makes that card dark. A line starting with `^ ` is a small note under it.
- `:::scope start=6` carries on the numbers from an earlier scope block.

**How visual blocks are written**, under the text, has the same reminders.

### Use the client's name and other merge fields

Fields such as `{{contact.name}}` and `{{location.name}}` work in the title, subtitle, text, notes, terms and lines. A draft keeps them as typed. They're filled when you send it. Save, then click **Preview** to see the document as your client will.

### How it looks

There are two styles. **Editorial** has your logo, name and city at the top, a large title and clean headings; proposals and contracts start with it. **Classic** uses your colour throughout; estimates and invoices start with it.

Set these in **Settings → Look** for every document, or on one template or document under **Look**:

- **Subtitle**: the line under the title, such as `for {{contact.name}}`. The client's name shows in your accent colour.
- **Style**: Editorial or Classic.
- **Accent colour**: such as `#D45B43`. Without one, the first colour of your **Brand Kit** is used.
- **City**: shown under your name at the top.

A change in Settings also changes how documents you already sent look, unless they have their own.

### Fields for the client

A proposal, estimate or contract can ask the client for details when they accept or sign. Under **Fields for the client**, **Add a field** (up to 20). Each has a label, a type (short answer, long answer, date, number, initials, or a box to tick such as "I agree to the refund policy") and **Required**. The client fills them in under **Your details**, and the answers show on the document under **Filled in by the client**. Once the client has answered, the fields can't change.

## Send a document

1. Open the document and click **Send**.
2. Pick **Send by**: **Email**, **WhatsApp (QR)** or **WhatsApp API (within 24 hours of their last message)**.
3. Optionally write your own **Message** (use `{{link}}` to place the link; leave it empty for the standard message, up to 2,000 characters).
4. Click **Send**. The message goes through the contact's conversation like any other.

Or click **Mark sent and get the link** to share the link yourself. The **Client's link** card always shows the link with a copy button. The link doesn't expire, so the client can always open their copy, but proposals and estimates can't be accepted after their valid-until date. Both your page and the client's have **Download PDF**.

An invoice sent by email has the PDF attached as well as the link. So do paid-invoice emails and recurring invoices. Other documents, and WhatsApp messages, carry the link.

A GST document with lines needs your GSTIN on the business profile before it can be sent.

## Signing, other signers and countersigning

- Tick **Ask the client to sign when they accept** to make the client draw a signature. Contracts always need one.
- **Signers** card: **Add signer** picks another contact (up to 5, not the client). Each signer gets their own link with **Copy** and **Send** once the document is out.
- **We sign it too (countersign)**: someone with payments.manage signs for the business in the app with **Countersign** (your name, and the saved signature and stamp or a drawn signature). On proposals and estimates this needs the client's signature to be on.

- **Saved signature and stamp**: with these in Settings, every contract and proposal you send carries them, next to a box for the client's signature or acceptance, for your business, without anyone signing by hand. If **We sign it too** is on, they show once someone countersigns with them.

Everyone signs in any order. The document stays Sent or Viewed until the last signature, then turns Signed (contracts) or Accepted, and the contact gets a note. If the client picks items or quantities, they answer first. Once anyone has signed, nothing can change. If any signer declines, the document is declined for everyone; you can then change it and send it again, which clears every signature.

## Get paid

### Record a payment (bank, UPI, cash, cheque)

1. Open the invoice and click **Record a payment**.
2. Enter the **Amount (₹)** (defaults to what's left, or the next part of the schedule), **Paid by**, **Paid on** and a **Reference** (UTR or cheque number).
3. Click **Record payment**.

Invoices can be paid in parts: the Payment card shows "₹X paid of ₹Y · ₹Z left", and the list shows **Part paid** until the total is covered, then **Paid**. To fix a mistake, remove the recorded payment and record it again. Estimates and contracts are paid in one go; the invoice made from a paid estimate or contract comes out paid.

### Payment schedule (invoices)

Click **Split into parts** to start with 50% Advance and 50% Balance. Each part has a name, a percent and a due date (2 to 12 parts, adding up to 100%, dates in order). The client's Pay button pays the next unpaid part.

### Pay online with Razorpay

Turn on **Add a Razorpay payment link** on an estimate, contract or invoice (off by default, so bank transfers stay the norm; turn on bank details too to offer both). The account needs Razorpay, or another gateway that takes the document's currency, connected in [Payments](/help/payments).

To bill a client abroad, set the document's **Currency** (INR by default) under **Details**. Prices aren't converted: the client pays exactly the numbers you enter, in that currency. PayPal can take USD, EUR, GBP, SGD and AUD, not INR or AED.

- The client sees **Pay ₹X online** once an invoice is sent, an estimate accepted or a contract signed.
- When the payment is confirmed, an invoice turns **Paid**. A paid estimate or contract gets its invoice made straight away, already paid.
- The paid invoice is emailed to the client once from the account's own email.
- Online payments can't be removed or voided from here; refund them from Payments.

### Recurring estimates and contracts

If an estimate or contract includes **subscription** or **instalment** products, it bills on a schedule. The page shows the recurring total, how often and how many payments. With the payment link on, the client's Pay button (after they accept or sign) starts a subscription with your Razorpay, Stripe or PayPal, with one-time lines added to the first charge. Each charge creates a paid invoice ("... · payment N") that is emailed to the client. The subscription appears under Payments, where you can cancel it. This needs your payment webhook set up. Products with different billing periods on one document can't be paid online.

## Templates

- On any document, click **Save as template**, give it a **Template name**, or pick an existing template under **Save as** to replace it. Lines, text, settings and fields are kept, with the due date and schedule as days after the document's date. The client, number and dates aren't kept.
- **Templates** lists them. **Use** opens the new-document dialog with that template; **Edit** changes the name, title, **Due (days after the document's date)**, notes, terms and options. To change a template's lines, start a document from it, edit, then save it back with **Replace**.
- Merge fields such as `{{contact.first_name}}`, `{{location.name}}`, `{{custom_values.*}}`, `{{user.name}}` and `{{right_now.*}}` fill in for the chosen client.
- Removing a template keeps the documents made from it.

## Recurring invoices

Bill a client every week, month or year from an invoice template.

1. Go to **Recurring** and click **New recurring invoice**.
2. Pick the **Invoice template** and the **Client**.
3. Set **Every** and **Period** (1 to 12 weeks, months or years), **First invoice on** (today or later) and, optionally, **Stop after** (1 to 120 invoices; blank keeps going).
4. Tick **Email each invoice to the client automatically**, or leave it off to have each one saved as a draft to check and send.
5. Click **Start**.

Each invoice is made on its date (from 9 am in the account's time zone) from the template as it is then, numbered from your series, with merge fields filled for that date (for example `{{right_now.month_name}} {{right_now.year}}`). An invoice set for the 31st goes on the last day of shorter months. **Edit** changes it; **Pause** and **Resume** stop and restart it (missed dates are skipped). If an invoice can't be made (for example a GST template and no GSTIN), it pauses and shows the reason. When it has made all its invoices it shows **Finished**. A template used by a recurring invoice can't be removed until the recurring invoice is.

## Settings

**Proposals & invoices → Settings** (Document settings):

- **Look**: the **Subtitle**, **Style**, **Accent colour** and **City** of your documents (see "How it looks").
- **Bank details**: **Account name**, **Account number**, **IFSC**, **Bank**, **Branch**, **UPI ID** and a **Note under the bank details**. Shown on documents with bank details turned on.
- **Authorised signatory**: the name under your saved signature.
- **Signature and stamp**: a **Signature** and a **Company stamp** image (PNG, JPG or WebP, up to 1 MB). They go on every contract and proposal sent from then on; ones already sent keep what they had.
- **Numbering**: a **Prefix** and **Next number** for proposals (PRO-), estimates (EST-), contracts (AGR-), GST invoices (INV-) and non-GST invoices (BILL-), plus **Minimum digits**. To carry on from old invoices, set INV- and 33 and the next GST invoice is INV-33. GST invoice numbers can be at most 16 characters (letters, numbers, `-` and `/`).
- **Default text**: **Terms** and the **Agreement (contracts)** text new documents start with.
- **Payment reminders**: **Send payment reminders for unpaid invoices**, on the days you pick: 7, 3 or 1 days before, on the due date, and 1, 3, 7, 14 or 30 days after (default 3 days before, on the day, and 3 and 7 days after). Off until you turn them on.
- **Reminders to sign**: **Send reminders to sign or accept**, **Every** 1 to 14 days (default 3), **Up to** 1 to 5 per person (default 3). Off until you turn them on.

Your logo, GSTIN, legal name and address come from the business profile in [Account settings](/help/account-settings).

### How reminders work

- Payment reminders go to sent or opened invoices that aren't paid or void, with a due date and a contact email. Each invoice has **Send payment reminders** (on by default) to turn them off for that one. Wording changes with the date: "Reminder: invoice INV-7 is due on ...", "Invoice INV-7 is due today", or "Overdue: invoice INV-7 was due on ...".
- Sign reminders go to the client and other signers who haven't answered, starting that many days after sending. Each proposal, estimate and contract has **Send reminders to sign** (or **to accept**) to turn them off. None go after a valid-until date, or once a document is declined, accepted, signed or voided.
- Both are sent from 9 am in the account's time zone from the account's own email, once each, respect Do not disturb (email), and are saved in the person's conversation.

## In the client portal

Contacts who sign in to the account's member portal see **Invoices and documents** on their **My account** page: every document you sent them (not drafts or voided ones), with **View and pay**, **View and sign** or **View and answer**. See [Courses](/help/courses) for the portal.

## How it connects

- **Automations**: "Proposal, estimate, contract or invoice accepted, signed, paid..." and "Invoice overdue (unpaid X days after its due date)" triggers. See [Automations](/help/automations).
- **Payments**: online payments go to your connected Razorpay account; recurring documents appear under subscriptions. See [Payments](/help/payments).
- **Contacts and companies**: client details come from the contact and their company. See [Companies and custom objects](/help/companies-and-custom-objects).
- These documents are separate from the automatic GST invoices issued for checkout orders, which have their own numbering.

## Use it from AI apps (MCP)

- `list_documents`, `get_document`: see documents with their lines, totals, status and links.
- `create_document`, `update_document`: create or change drafts (lines, GST, schedule, fields, payment link, reminders), their look (`style`, `accent_color`, `subtitle`, `header_location`) and text with visual blocks.
- `send_document`: send by email or WhatsApp, or mark sent and get the link.
- `convert_document`: make the next document (proposal to estimate to contract to invoice).
- `record_document_payment`, `void_document`: record an offline payment or cancel a sent document.
- `get_document_settings`, `update_document_settings`: bank details, numbering, default text, reminders and the look.
- `list_document_templates`, `create_document_template`, `update_document_template`, `save_document_as_template`, `delete_document_template`: templates.
- `list_recurring_invoices`, `create_recurring_invoice`, `update_recurring_invoice`, `delete_recurring_invoice`: recurring invoices.
- `get_contact_billing`, `request_billing_details`: a contact's billing details and the form link.

## Troubleshooting

- **"Add your GSTIN in Business profile to send GST documents, or make this a non-GST document."** Fill in the business profile, or change **Tax** to Non-GST bill.
- **"Add at least one line first."** A document needs a line before it can be sent.
- **"Link this document to a contact to send it, or copy the link instead."** Pick a client contact, or use **Mark sent and get the link**.
- **"Sending needs access to Conversations. Copy the link instead."** Ask an admin for Conversations access, or share the link yourself.
- **"This document was accepted, signed, paid or voided, so it can't be changed. Convert it or make a new one."** Agreed documents are locked.
- **"Someone has signed it, so it can't be changed now. If it needs changing, void it and make a new one."**
- **"Another document of this kind already has that number."** Numbers must be unique per kind.
- **"Only drafts can be deleted; void a sent document instead."**
- **"Part of this was paid online; refund it from Payments first."** Online payments are refunded from Payments.
- **"The total can't be less than what's been paid. Remove a payment first."**
- **"A recurring invoice uses this template. Remove that first."**
- **"Check the payment schedule: two to twelve parts that add up to 100%, with their dates in order."**
- **The client can't pay online**: turn on **Add a Razorpay payment link**, make sure Razorpay is connected in Payments, and that the invoice is sent (or the estimate accepted, or the contract signed).
