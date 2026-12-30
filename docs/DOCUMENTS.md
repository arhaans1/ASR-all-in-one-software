# Proposals, estimates, contracts and invoices

Payments → **Proposals & invoices** (`/s/<account>/payments/documents`). This is GoHighLevel's Documents & Contracts
plus Invoices and Estimates, built for how Indian agencies bill: a proposal, then an estimate and an agreement to sign,
then a GST or non-GST invoice once the client pays (often by bank transfer).

## The flow

1. **Proposal**. Add one for a contact. The client's details come from the contact and their company (see
   docs/PAYMENTS.md "Client billing details"; send the billing details form first if you don't have them). Lines come
   from products. Write the proposal text, then send it.
2. **The client opens it** on a signed link (`/doc/<token>`, no sign-in). They **accept** or **decline** with a
   reason. A document can also ask for a drawn **signature** when it's accepted. Opening it marks it **Viewed**;
   answering adds a note to the contact.
3. **Make estimate** / **Make contract** / **Make invoice** (the "Next step" card). This copies the client, lines, GST
   setting, notes and terms into a new draft and links the two (shown under "Related"). Steps can be skipped (a
   proposal can go straight to an invoice). A contract starts with the account's agreement text and always needs a
   signature.
4. **Payment**. With **Show bank details** on, the client sees the account's bank details and UPI ID. After they pay,
   **Record a payment** (bank transfer, UPI, cash, cheque or other, with amount, date and UTR) marks an invoice
   **Paid**. An estimate or contract shows it's paid, and the invoice made from it comes out paid with the same
   payment. With **Add a Razorpay payment link** on, the client can also pay online (see "Paying online").
5. **Invoice**. It's numbered from the invoice series, shown as a "Tax invoice" (GST) or "Invoice" (non-GST), and sent
   like the others. Once paid, the client's copy shows it's paid.

Statuses: Draft → Sent → Viewed → Accepted / Signed / Declined. Invoices go Sent → Paid. Any sent document can be
**Voided**: it keeps its number and the client sees it was cancelled. Only drafts can be deleted. A declined document
can be changed and sent again.

What the client agreed to can't be changed once a document is accepted, signed, paid or void. That covers the
number, client, lines, GST setting, place of supply, text, terms and currency (enforced by the database). Make the
next document, or a new one, instead.

**Currency** (INR by default) is set per document in the editor, or with `currency` in the MCP tools. It only says what
the numbers are in: changing it converts nothing, and a product priced in another currency says so in the list. It can't
change once part of an invoice is paid.

## Write with AI

Under a proposal's or contract's text: describe it in a line (for example "3-month Meta ads plan to get more patient
enquiries") and click **Write with AI**, or with text already in the box, **Improve with AI** (the line then says how
to change it, or leave it empty for a general tidy-up). The account's own AI key writes it (Settings → AI; one AI
request from the plan, billed to the client's Claude, ChatGPT, Grok or OpenRouter account).

- It reads the document as the person: its title, the client (name and company), the **saved** lines (names,
  quantities, descriptions) and total, and the brand kit's facts and tone of voice. Save first after changing lines.
- A proposal gets an opening, the plan, what's included, timeline, why us and next steps; a contract gets the usual
  agreement parts (scope, fees and payment, term, revisions, confidentiality, ownership, ending it, liability,
  governing law), in Markdown (see "Formatting").
- It never invents prices, dates, results or contact details: anything missing comes back as `[add …]` to fill in.
  An AI contract is a starting draft, not legal advice.
- Nothing is saved or sent: the text replaces what's in the box, and **Save** keeps it. Only people who can manage
  payments see the editor; the AI key lives under Funnels & Websites, so a teammate without it is asked to go to an
  admin.

Code: `packages/core/src/document-ai.ts` (`writeDocumentText`), `[documentId]/document-text.tsx`.

## Prices per client

Lines start at the product's price, and every line's description, quantity, unit price and GST rate can be changed on
the document. The product's own price never changes. Prices on documents are **before GST**: a product priced "GST
included" is worked back to its price before GST. Lines without a product (typed by hand) are fine too.

## Optional items and quantities

On proposals and estimates, each line in the editor has two extra choices:

- **Optional (the client can untick it).** The client ticks or unticks it on their link. **Ticked to start** decides
  whether it starts in the total. Unticked optional lines show as "Optional · not included" and aren't counted in the
  totals.
- **The client picks the quantity**, from 1 up to a maximum (1000 when left blank). The quantity typed on the line is
  where it starts.

The client's page shows a **Choose your items** box above Accept, with their total (with GST) updating as they pick.
When they accept, what they picked becomes the document's lines: unticked lines are dropped, their quantities are set,
and the choices are gone. The totals are worked out again and the document is locked as usual. So the estimate, its
paid invoice and its recurring charges bill exactly what was agreed. Accepting needs at least one item, and quantities
outside the limits are refused.

A proposal turned into an estimate keeps its choices open. A contract or invoice made from a document that wasn't
accepted takes the lines as they stand: unticked lines are left out and the quantities typed are used. Invoices and
contracts never keep the choices; the database drops them if they're sent through the MCP connector or API. Templates
keep them. On the MCP connector, lines take `optional`, `selected`, `client_picks_qty` and `max_qty`.

## GST or non-GST

Each document is a **GST bill** or a **non-GST bill**:

- **GST**: each line has a rate (0 to 40%). When the place of supply is the seller's state, tax is split into CGST and
  SGST. When the states differ, it's IGST. The place of supply defaults to the client's state, then the seller's own.
  That default follows the client's state when it changes later (in the editor or `update_document`); only a state
  someone picks under **Place of supply** stays fixed.
  Both GSTINs are shown, along with HSN/SAC per line. The seller (legal name, GSTIN, address, state) is copied from the
  Business profile on Payments while the document is a draft, and then kept as it was. Sending a GST document with
  lines needs the GSTIN to be on the Business profile.
- **Non-GST**: no tax lines; rates are saved as 0.

The database works out every line's amount and GST and the totals (`app.document_lines`), whatever the editor sent.
The editor shows the same sums as you type (`@asr/core/document-math`, kept in step with the SQL).

## Numbering

**Settings** (Proposals & invoices → Settings) has a prefix and the next number for each series: proposals (`PRO-`),
estimates (`EST-`), contracts (`AGR-`), GST invoices (`INV-`) and non-GST invoices (`BILL-`), plus a minimum number of
digits. To carry on from old invoices, set e.g. `INV-` and 33: the next GST invoice is INV-33, then INV-34, and so on.

- A number is taken when the document is added (`app.take_document_number`, which locks the settings row so two
  people never get the same number). Numbers already used, for example typed by hand, are skipped.
- A document's number can be changed by hand. It must stay unique for its kind (ignoring case).
- Deleting the newest draft gives its number back, so a series doesn't skip.
- Changing a draft between GST and non-GST keeps the number it was given. Change the number by hand if it should
  come from the other series.
- GST invoice numbers follow GST's rule: up to 16 characters, only letters, numbers, `-` and `/`. Settings refuses a
  GST invoice series whose next number would be longer (prefix plus minimum digits), and a GST invoice's number typed
  by hand, or kept when a non-GST invoice becomes a GST one, must fit too. Other documents can use up to 30 characters.

These documents are separate from the automatic invoices issued for checkout orders (docs/PAYMENTS.md "GST invoices"),
which keep their own `PREFIX/2026-27/0001` series.

## Sending

**Send** messages the document's contact by email, WhatsApp (QR) or the WhatsApp API, through their conversation like
any message. You can write your own message (`{{link}}` places the link). **Mark sent and get the link** marks a draft
sent and gives the link to share yourself. The link is `documentLink()`: `<document id>.<HMAC>` with a key derived from
`APP_ENCRYPTION_KEY`. It doesn't expire, so a client can always open their copy. Proposals and estimates with a "valid
until" date can't be accepted after it.

An invoice sent by email also has its PDF attached (see "PDF files").

## Logo

The account's logo (Business profile, `tax_profiles.logo_url`) is at the top of every document, on the page and in the
PDF. `app.billing_document_prepare` copies it into the document's `seller` with the legal name and GSTIN while it's a
draft, so a sent document keeps the logo it was sent with. Documents sent before logos were copied show the logo of
today (`app.document_json`, and `getDocument` for the team). Because sent documents point at the file, replacing or
removing the main logo leaves the old file in storage.

## PDF files

`packages/core/src/document-pdf.ts` (`renderDocumentPdf`) makes an A4 PDF of any document with pdfmake (the same engine
and font as Docs' export): logo, "Tax invoice" or "Invoice", seller and client details, lines, CGST + SGST or IGST (none
on a non-GST bill), totals in words, payment schedule, bank details and UPI ID, a PAID stamp, and signatures and stamp.
What the page and the PDF share (heading, signature blocks) is in `document-look.ts`. The font has no Hindi or other
Indian scripts, like Docs' PDF export.

- **Download PDF** is on the team's page (`/s/<account>/payments/documents/<id>/pdf`, after the person's own read of the
  document; drafts too) and on the client's and other signers' pages (`/doc/<token>/pdf`, from the same signed link).
  Both read the document as its client sees it with `app.document_snapshot` or the public functions.
- Invoices sent **by email** carry the PDF next to the link: **Send**, the paid-invoice email, recurring invoices and
  "Request a payment" (`deliverDocumentMessage`). The file is also kept with the conversation (`attachments` bucket,
  listed on the message by `app.document_email_file`, which takes only an email that is still waiting to go). Reminders,
  WhatsApp messages and other kinds carry the link only.
- If an image can't be fetched it's left out. If the PDF can't be made, the email goes with its link; if it can't be
  stored, it's still attached.

## Deals

A document can be for a deal (`billing_documents.deal_id`, one of the same account's; cleared if the deal is deleted).
The deal panel on the Opportunities board has **Proposals & invoices** for people who can open Payments: the deal's
documents and its contact's that aren't for any deal, with their status, and **New proposal** (any kind, or a template)
which fills in the contact, the deal's name and, if ticked, a line with the deal's value (taken as before GST, INR deals).
What a document is made into stays with the deal. `list_documents` and `create_document` take `deal_id`.

## Contacts

The contact page has a **Proposals & invoices** card with the contact's documents and a **New** button.

## Paying online

Each estimate, contract and invoice has its own **Add a Razorpay payment link** toggle (off by default, so bank
transfers stay the norm; turn on **Show bank details** too to offer both). A converted document keeps the setting.

- The client sees **Pay ₹X online** once an invoice is sent, an estimate is accepted or a contract signed, as long as
  it isn't paid or void and the account has connected a gateway that takes the document's currency in Payments settings (Razorpay first; PayPal takes USD, EUR, GBP, SGD and AUD, never INR). The payment goes to
  the account's own Razorpay, so the fees are theirs.
- Pressing it opens the gateway's window (docs/PAYMENTS.md "Checkout pop-ups"; a payment link if it can't) for the document's total (an order with `document_id`, no product).
  Pressing it again within 7 days opens the same link.
- When Razorpay confirms it (the return page or the webhook, the same as checkout orders), the document is marked
  paid by Razorpay with the payment id as the reference. An invoice turns **Paid**. An estimate or contract gets its
  invoice made straight away: the same client, lines and GST setting, the next number in the GST or non-GST series,
  already paid.
- The paid invoice is emailed to the client (the contact's email) from the account's own email by the jobs tick,
  once. The payment goes on the document's contact (tagged `customer`); no separate checkout invoice is issued.
- **Record a payment** still works for anything paid another way. Invoices can be paid in parts (below).

## Recurring estimates

An estimate or contract whose lines include **subscription** or **instalment** products (Payments → Products) is
recurring. Prices on the lines can still be changed per client; the product only says how often it's charged.

- The client's page and the team's page show what it bills: the recurring lines' total with GST, how often, how many
  payments (instalments) or "until cancelled", and the first payment, which also carries the one-time lines.
- With **Add a Razorpay payment link** on, the client's Pay button (after they accept or sign) starts a subscription
  with the account's own Razorpay: a plan for that client's amount, a subscription (Razorpay's mandate or card), and the
  one-time lines as an addon on the first charge. Stripe works the same way (one-time lines go on the first invoice).
  It needs the account's payment webhook set up (Payments settings), because charges arrive by webhook.
- It uses the existing subscription code: `createRazorpayPlan`, `createRecurringCheckout`, and each charge goes through
  `app.subscription_charged` (webhook or Razorpay's signed callback). The subscription shows under Payments →
  Subscriptions, where it can be cancelled.
- **Each charge makes a paid invoice**: the estimate's client and GST setting (GST or non-GST series), the recurring
  lines (plus the one-time lines on the first charge), the next number, marked paid by Razorpay with the payment id,
  titled "… · payment N", and emailed to the client by the tick. The first charge also marks the estimate paid.
- Recurring products with different billing periods on one estimate can't be paid online (the team page says so).
  A recurring document never gets a one-off payment link.

## Partial payments and schedules

Invoices can be paid in parts. Estimates and contracts are still paid in one go; they keep their status and show
they're paid, and their invoice is marked paid too.

- **Record a payment** on an invoice adds a payment (bank, UPI, cash, cheque or other, with a reference and date). The
  amount defaults to what's left, or to the next part of the schedule. A payment can't be more than what's left. The
  Payment card lists the payments ("₹X paid of ₹Y · ₹Z left"). The team removes a recorded payment there (a mistake):
  removing it unpays the invoice again. Payments are never edited; remove one and record it again.
- Once the payments cover the total, the invoice turns **Paid**, with the last payment's method and reference.
  Until then, the documents list and the contact's card show **Part paid**.
- **Payment schedule** (invoices only): **Split into parts** on the editor makes 50% Advance / 50% Balance. Each part
  has a name, a percent and a due date. There are 2 to 12 parts, the percents add up to 100% and the dates are in
  order. Amounts are worked out from the total, and the last part takes the rounding. The client's page and the team's
  page show the schedule with what's paid of each part, filled in order by the payments so far.
- **Paying online**: the client's **Pay** button pays what's due now, the next unpaid part (for example "Pay ₹3,540
  now (Advance)"), or, without a schedule, the balance. Each online payment is added as a payment by itself (Razorpay,
  with its order). The team can't remove an online payment (refund it from Payments). An invoice with an online
  payment can't be voided. The paid invoice is emailed when the last part is paid online.
- The total can't be changed to less than what's been paid.
- Data: `billing_document_payments` (tenant table: `agency_id` + `sub_account_id`, the document's composite foreign
  key, RLS, audit). Payments users read them. People with `payments.manage` add and remove the ones without an
  order; online ones (with an order, method `razorpay`) only come from `app.on_document_order_paid`, once per order
  (unique `order_id`). There are no updates. `app.billing_document_payment_check` (BEFORE INSERT) refuses payments
  for estimates, void or paid invoices, and recorded payments over what's left. `app.billing_document_payments_sync`
  (AFTER INSERT/DELETE) marks the invoice paid or unpaid. `billing_documents.payment_schedule` is checked by
  `app.billing_document_schedule_check`. `app.document_schedule(d)` and `app.document_due_now(d)` work out the parts,
  the same as `scheduleParts` / `dueNow` in `@asr/core/document-math`. Invoices paid before this keep their
  `paid_at` and have no payment rows.
- MCP connector: `create_document` / `update_document` take `payment_schedule` (`[{ percent, due_date, label }]`), and
  `record_document_payment` records a part (`amount`, in rupees; left out, what's left).

## Payment reminders

The account can email clients about unpaid invoices around the due date, like GoHighLevel's invoice reminders.

- **Document settings → Payment reminders**: turn them on and pick the days: 7, 3 or 1 days before, on the due date,
  and 1, 3, 7, 14 or 30 days after (default: 3 days before, on the day, 3 and 7 days after). They're off until the
  account turns them on.
- Each invoice has **Send payment reminders** (on by default) to turn them off for that one.
- They go to sent (or opened) invoices that aren't paid or void, with a due date and a contact with an email. With a
  payment schedule the due date is the next unpaid part's, and the amount is what's left of that part.
- The jobs tick sends them from 9 am in the account's time zone, from the account's own email (like the paid-invoice
  emails), with the invoice's signed link. Days before the invoice was sent are skipped. If a day was missed (the tick
  didn't run), the latest day from the last two days goes, never an earlier one after a later one. Each reminder is sent
  once. One that fails isn't retried. Do not disturb (email) is respected (the message is saved as not sent).
- The wording depends on the date: "Reminder: invoice INV-7 is due on 10 January 2027", "Invoice INV-7 is due
  today", or "Overdue: invoice INV-7 was due on 10 January 2027" (with how many days ago). Each one is saved in the
  contact's conversation.
- The invoice page shows the next due date ("Overdue" in red once it has passed), when reminders go, and the ones sent.
  The documents list and the contact's card show an **Overdue** badge.
- Data: `billing_settings.reminders_enabled` and `reminder_days` (a check keeps them to the list),
  `billing_documents.reminders`, and `billing_document_reminders` (tenant table: one row per invoice, due date and day,
  unique; RLS: payments users read them, nobody writes them but the tick; audit). `app.document_reminder_target(d)`
  works out the due date, amount and part. `app.document_reminders_due` and `app.document_reminder_claim` (claimed
  before sending, in the same transaction) are `app_service` only.
- MCP connector: `update_document_settings` takes `reminders_enabled` and `reminder_days`, and `create_document` /
  `update_document` take `reminders`.
- Automations can also act on overdue invoices with the "Invoice overdue" trigger (docs/AUTOMATIONS-MCP.md), for
  WhatsApp messages or tasks; the reminders here are the built-in emails.

## Templates

Proposals, estimates, contracts and invoices the account sends often can be saved as templates, like GoHighLevel's
document templates.

- **Save as template** on any document (people with `payments.manage`): its kind, GST setting, lines, text (body,
  notes, terms) and settings (bank details, payment link, signature) are kept. Its due date and schedule dates become
  days after its date (e.g. "due 15 days after", "70% 30 days after"). The client, number and dates aren't. Names are
  unique in the account (any case). Picking **Replace** overwrites a template of the same kind instead, which is how a
  template's lines change: start a document from it, edit, save it back.
- **Proposals & invoices → Templates** lists them with their lines and due days. **Use** opens the new-document dialog
  with that template; **Edit** changes the name, title, due days, notes, terms and options; removing one keeps the
  documents made from it.
- **New document → Start from a template**: the draft gets the template's kind, GST setting, lines, text and
  settings, is dated today (India), with the due date and schedule worked out from the days. Merge fields in the title,
  line names and descriptions, body, notes and terms (`{{contact.first_name | there}}`, `{{location.name}}`,
  `{{custom_values.*}}`, `{{user.name}}`, `{{right_now.*}}`) are filled for the chosen contact, as in snippets; without a
  contact, contact fields use their fallbacks. A title typed in the dialog wins over the template's.
- Contracts always need a signature and have no due date; only invoices keep a payment schedule.
- Data: `billing_document_templates` (tenant table: `agency_id` + `sub_account_id`, composite foreign key, RLS (payments
  users read them; `payments.manage` adds, changes and removes them), audit and `updated_at` triggers). Lines are stored
  like a document's (prices in paise, before GST); `due_days` 0 to 365; `payment_schedule` is `[{percent, days, label}]`
  checked by `app.billing_document_template_check` (percents add up to 100, days in order).
- MCP connector: `list_document_templates`, `create_document_template`, `update_document_template`,
  `save_document_as_template` (with `replace_template_id`), `delete_document_template`, and `create_document` with
  `template_id`.

## Recurring invoices

An invoice template can be sent to a client on a schedule, like GoHighLevel's recurring invoices.

- **Proposals & invoices → Recurring** (people with `payments.manage`): pick an invoice template, the client, how
  often (every 1 to 12 weeks, months or years), the first invoice's date (today or later) and optionally when to stop
  (after 1 to 120 invoices). **Email each invoice to the client automatically** sends each one as soon as it's made;
  without it each one waits as a draft to check and send.
- On each date the jobs tick makes a new invoice from the template (its lines, text and settings, the next number,
  dated that day, with its due date and schedule from the template's days) for the client, with merge fields filled as
  of that date (`{{right_now.month_name}} {{right_now.year}}` gives the invoice's month). Dates come from the first date plus whole periods, so
  an invoice set for the 31st goes on the last day of shorter months and back to the 31st after.
- Sent automatically: from the account's own email with the invoice's signed link ("Invoice INV-12 from ASR Media").
  Do not disturb (email) is respected; payment reminders and paying online work as for any invoice. Each invoice is
  made once; the invoice page, the documents list and the contact's card show it like any other.
- If an invoice can't be made (e.g. a GST template and the account has no GSTIN, or the template has no lines), the
  recurring invoice is paused with the reason. **Resume** starts again from the next date on or after today; missed
  dates are skipped, not made late. **Pause** stops it without losing its place. Once it has made all its invoices it
  shows **Finished**; raising the number starts it again. Changing the dates or how often starts the new schedule after
  the last invoice. The client's details are taken from the contact when it's set up or changed.
- A template used by a recurring invoice can't be removed until that's removed. Removing a recurring invoice keeps the
  invoices it made (`billing_documents.recurring_id` is cleared). Removing the contact removes its recurring invoices.
- Data: `billing_recurring_invoices` (tenant table: `agency_id` + `sub_account_id`, composite foreign key, RLS (payments
  users read them; `payments.manage` adds, changes and removes them; only some columns can be changed, the count and
  last invoice only by the tick), audit and `updated_at` triggers; `app.billing_recurring_invoice_check` keeps it to an
  invoice template of the same account). `app.recurring_invoice_date` works out the nth date.
  `app.recurring_invoices_due`, `app.recurring_invoice_issue` (locks the row and checks its date, so each invoice is
  made once) and `app.recurring_invoice_failed` are `app_service` only.
- MCP connector: `list_recurring_invoices`, `create_recurring_invoice`, `update_recurring_invoice` (with `status`
  `active` / `paused`) and `delete_recurring_invoice`.

## More signers and countersigning

A document that asks for a signature can need more than the client's, like GoHighLevel's multiple signers and
countersigning.

- **Signers** card on the document (people with `payments.manage`): **Add signer** picks a contact (not the client, up
  to 5). Each signer gets their own link (`/doc/s.<id>.<signature>`), shown with **Copy** and **Send** (email or
  WhatsApp, through their conversation) once the document is out. The client keeps signing on the main link.
- **We sign it too (countersign)** in the editor: someone with `payments.manage` signs for the business in the app
  (**Countersign**: typed name, and the saved signature and stamp or a drawn one), any time while the document is out. On proposals and estimates it
  needs the client's signature to be on.
- Everyone signs in any order. The document stays Sent / Viewed until the last signature, then turns Signed
  (contracts) or Accepted, dated then, with a contact note "…: everyone has signed". Until then the client's page and
  each signer's page say who still has to sign.
- With items the client picks (optional lines or quantities), the client answers first; the others' pages say so and
  the countersign waits too.
- Once anyone has signed, nothing on the document can change (lines, client, text, terms, GST, number, signers,
  countersign): the editor is replaced by the document and the database refuses changes. A signer declining declines
  the document for everyone ("Priya declined: …"); the team can then change it and send it again, which clears every
  signature so everyone signs afresh.
- The document shows every signature with the signer's name (and role) and date. Turning signing off removes the
  signers and the countersign.
- Data: `billing_document_signers` (tenant table: composite foreign keys to `sub_accounts`, the document
  `(document_id, sub_account_id)` and the contact `(contact_id, sub_account_id)`, cleared if the contact is deleted;
  one row per contact per document; RLS: payments users read them, `payments.manage` adds and removes them while
  `app.document_signers_editable` (draft, declined, or out with nobody's signature yet); no updates by anyone signed
  in; audit and `updated_at` triggers; at most 5 by `billing_document_signer_limit`). `billing_documents.countersign`,
  `countersigned_by`, `countersigner_name`, `countersignature`, `countersigned_at`.
  `billing_document_signing_guard` (BEFORE UPDATE) locks a signed document and clears every signature when a declined
  one goes out again. `app.document_complete_signing` finishes it once everyone has signed. `app.document_respond`
  saves the client's signature and waits; `app.document_signer_public` and `app.document_signer_respond` (`app_service`,
  after the server checks the signer's link) are the signer's page and answer; `app.document_countersign`
  (`authenticated`, checks `payments.manage`) is the countersign. The public JSON has `signing` (who signs and who has).

## How documents look

The web page (`apps/web/src/components/billing-doc/document-view.tsx`) and the PDF (`packages/core/src/document-pdf.ts`)
show the same parts in the same order and colours; change both together. `document-look.ts` has what they share.

There are two styles ("Styles"). In **classic**:

- **Colour**: the accent colour ("Styles"), else slate. `documentPalette` makes text in it
  dark enough to read on white, whatever the colour, and picks black or white for text on it.
- **Header**: bar along the top, logo (else the business's name), a pill with the kind (Proposal, Estimate, Agreement,
  Tax Invoice or Invoice) and Paid, and the number, issue date and due / valid-until / start date on the right.
- **From** and **For / Billed to** cards, the text, the lines ("Investment" except on invoices), a summary box (tax split,
  Total, Paid or Balance due), payment schedule, bank and UPI card, notes, terms and signatures.
- **Signatures**: agreements and proposals show **Authorized Signatory** next to **Client Signature** (or **Client
  Acceptance** when no signature is asked), empty until signed; once complete, empty boxes go. Other documents only show
  who accepted or signed.
- Cards, table rows and signatures stay on one page, and a heading isn't left at the bottom of one.

In **editorial** (`editorialOpening` in `document-look.ts` says what goes where):

- **Header**: logo, the business's name in bold and its city on the left; the kind in small capitals, the long date, the
  number and its due / valid-until date on the right. Then the title, large, with the subtitle under it and the client's
  name in the accent colour. Fonts are Poppins and Fira Sans (OFL, `packages/core/fonts/documents`, made smaller by
  `scripts/document-fonts.sh`): the page gets them with `next/font`, the PDF from `document-fonts.generated.ts`. Text in
  letters they lack (Cyrillic, say) makes the PDF use its other font.
- **Details**: a panel with who it's for, who prepared it, the number and the valid-until date, unless the text has its own
  `:::meta` block. A proposal's or contract's From / For cards (addresses, GSTINs) come after the text, by the prices;
  estimates and invoices keep them at the top.
- Headings have a short accent bar under them. A proposal's opening paragraph is a little larger.
- **PDF footer**: "Business · Title" on the left and "Page X" on the right.

**Preview** on the team's editor (`[documentId]/preview`) and its PDF show the saved document as the client will see it, with
merge fields filled (`apps/web/src/lib/team-document.ts`).

## Styles

| Setting | What it does | Not set |
| --- | --- | --- |
| `style` | `editorial` or `classic` | proposals and contracts editorial, estimates and invoices classic |
| `accent_color` | headings' bars, figures, numbers, the client's name (hex) | the Brand Kit's first colour, else each style's own |
| `subtitle` | the line under the title, e.g. `for {{contact.name}}`; `**…**` marks what's in the accent colour | see below |
| `header_location` | the city under the business's name | left out |

- Each can be set in **Document settings → Look** for the account, on a template, and on one document. A document follows
  its own, then Document settings, then the default above (`getDocument` for the team, `app.document_json` for the client:
  change both together). Changing Document settings changes documents that don't have their own, sent ones too: it's only
  how they look.
- The **subtitle** is text, so it's copied: a new proposal or contract starts with its template's, else Document settings'
  (`for {{contact.name}}` to begin with), unless its title already names the client. Estimates and invoices start without one.
- What a document is made into keeps its look, and so do invoices the database makes (a paid document's, a recurring
  invoice's from its template): the `billing_document_look` trigger.
- Accents that are hard to read are darkened for text (`documentPalette`); the bars keep the colour as picked.

## Formatting

A proposal's or agreement's text, notes and terms are Markdown: headings (`##`, `###`), bold, italics, bullet and
numbered lists, checklists, `---` dividers, `>` callouts (also `> [!NOTE]`), links and tables.

- Plain text still reads as typed: line breaks are kept, and indenting, `<tags>`, a lone `~` or dashes under a line don't
  turn into something else (`textMarkdownToHtml` in `doc-format.ts`).
- HTML shows as text; the result goes through the docs' sanitizer, unsafe links lose their address, and pictures become
  links so that a document never loads one from elsewhere.
- The PDF draws the same blocks (`document-text.ts`). Its font has no emoji, ticks or arrows: ticks and arrows are
  swapped for signs it has and emoji are left out. It has no Indian scripts either: print those from the page.

## Visual blocks

The text, notes and terms can have visual blocks: a line `:::name`, the items, and a line `:::`. The page
(`document-blocks.tsx`) and the PDF (`document-text.ts`) draw the same ones in both styles; `document-blocks.ts` in core
reads them.

| Block | What it shows | An item |
| --- | --- | --- |
| `:::meta` | a stone panel of details | `Label: value`, one per line; a row without a value is left out |
| `:::steps` | 2 to 4 numbered cards joined by arrows (stacked on phones) | `### Title`, then a line; `{highlight}` after the title makes it dark |
| `:::stats` | 2 or 3 tinted cards with a big figure | `### 2x+ \| Label`, then an explanation |
| `:::scope` | full-width rows numbered 01, 02… | `### Title`, then bullets; `:::scope start=6` carries on |
| `:::cards` | two cards side by side | `### STAGE 1 \| Title`, then bullets |
| `:::grid` | short points in two columns | `### Title`, then a line |
| `:::callout` | a full-width tinted banner | `### 14 \| working days to launch`, then a line |

```
:::steps
### Meta ads
India only
### High-ticket programme {highlight}
Target 8%+ of buyers upgrade
^ EARLY: 1-to-1 sales calls
:::
```

- A line starting with `^ ` is a small note: under its card in steps, under the block elsewhere.
- Items' text is Markdown too. Block names it doesn't know, and `:::` inside a code block, stay ordinary text. A block
  that's never closed ends at the next `##` heading.
- The editor has a button per block and a short explanation under the text (`DOCUMENT_BLOCK_SNIPPETS`). MCP tools and
  **Write with AI** get `DOCUMENT_BLOCK_GUIDE`: change it with the syntax.

## Merge fields

`{{contact.*}}`, `{{location.*}}`, `{{custom_values.*}}`, `{{user.*}}` and `{{right_now.*}}` work in a document's title,
subtitle, text, notes, terms and lines, blocks included (`document-merge.ts`).

- A **draft** keeps them as typed, so it can be saved as a template; Preview and the PDF show them filled.
- **Sending** (or "Mark sent and get the link") fills them for good, from the document's own client first, then its contact.
  Changes to a document that's already out are filled when saved.
- Making a document from a template fills everything but the subtitle right away, as before.
- A subtitle whose field has nothing to say is left out rather than shown half empty.

## Saved signature and stamp

**Document settings → Signature and stamp** (admins): a signature image, a company stamp image (PNG, JPG or WebP, up to
1 MB, in the public `branding` bucket like the logo) and the **Authorised signatory** name.

- A contract or proposal carries them for the business from the start ("For ASR Media Pvt Ltd"), copied into its `seller` while it's
  a draft and fixed once sent. Ones sent earlier aren't changed, so replaced files stay in storage.
- With **We sign it too (countersign)** on, nothing shows until someone countersigns. **Use the saved signature and
  stamp** is ticked in that dialog (`app.document_countersign` with `saved`); untick it to draw one.
- Estimates only carry them through a countersignature; invoices never do.
- Data: `billing_settings.signature_image_url`, `stamp_image_url`, `default_signer_name` (https only, checked).
  `update_document_settings` takes them too.

## Fields for the client

A proposal, estimate or contract can ask the client for details when they accept or sign, like GoHighLevel's fillable
document fields.

- In the editor, **Fields for the client**: up to 20, each with a label, a type and **Required**. Types: short answer,
  long answer, date, number, initials and a box to tick (for example "I agree to the refund policy").
- On the client's page they show under **Your details**, above the name and signature. Required ones must be filled
  (a required box must be ticked) before they can accept or sign; answers are checked by type (a real date, a plain
  number, initials in letters). Declining doesn't need them.
- The answers show on the document for everyone (the client's copy, the team's page, print / PDF) under **Filled in by
  the client**. Other signers ("More signers and countersigning") don't fill them in.
- Once the client has answered (or anyone has signed), the fields and answers can't change. Sending a declined
  document again clears the answers, like the signatures.
- Templates keep the fields (not the answers); converting a proposal to an estimate or contract keeps them; invoices
  have none.
- Data: `billing_documents.fields` (definitions: `id`, `label`, `type`, `required`) and `field_values` (answers by
  field id), `billing_document_templates.fields`. `app.document_fields_valid` checks the definitions (a check on both
  tables). `app.document_fill` (`app_service`) saves the client's answers before `app.document_respond`, in the same
  transaction; the `billing_document_fields_guard` trigger locks them. `app.document_json` returns `fields` and
  `fieldValues`.
- MCP connector: `create_document`, `update_document` and the template tools take `fields`.

## Reminders to sign

The account can email clients who haven't answered a proposal, estimate or contract yet, like GoHighLevel's
document reminders.

- **Document settings → Reminders to sign**: turn them on, and pick how often (every 1 to 14 days, default 3) and how
  many per person (1 to 5, default 3). They're off until the account turns them on.
- Each proposal, estimate and contract has **Send reminders to sign** (or **to accept**, without a signature), on by
  default, to turn them off for that one. It's the same `reminders` switch as an invoice's payment reminders.
- Who's reminded: the client, on the main link, until they've answered; and each other signer
  ("More signers and countersigning") with an email, on their own link, until they've signed. When the client picks
  items or quantities, the other signers are reminded only once the client has signed. Our own countersignature isn't
  reminded.
- When: the first one goes `every` days after the document was sent, and each next one `every` days after the last,
  from 9 am in the account's time zone, from the account's own email, up to the limit. A proposal or estimate past its
  "valid until" date gets none (contracts have no date). Declined, accepted, signed or voided documents get none.
  Sending the document again starts over (each round is tied to the time it was sent). Each reminder is sent once, and
  Do not disturb (email) is respected (saved as not sent). Each one is saved in the person's conversation.
- The wording: "Reminder: please sign contract CON-3 from ASR Media" (or "please accept"), with "It's open until …"
  when the proposal or estimate has a date, and a "Review and sign" button.
- The document page's **Client's link** card says whether reminders are on and lists the ones sent this round.
- Data: `billing_settings.sign_reminders_enabled`, `sign_reminder_every`, `sign_reminder_max` (a check keeps them in
  range), and `billing_document_sign_reminders` (tenant table: one row per document, person (`signer_id`, empty for
  the client), round (`round` = the document's `sent_at`) and number, unique; RLS: payments users read them, nobody
  writes them but the tick; audit). `app.document_sign_reminders_due` and `app.document_sign_reminder_claim` (claimed
  before sending; refused once the person has signed or the document has moved on) are `app_service` only.
- MCP connector: `update_document_settings` takes `sign_reminders_enabled`, `sign_reminder_every` and
  `sign_reminder_max`.

## In the client portal

A contact who signs in to the account's portal (`/learn/<account>`, docs/COURSES.md) sees **Invoices and documents** on
their **My account** page, like GoHighLevel's client portal billing tab:

- Every proposal, estimate, contract and invoice the account sent them (never drafts or voided ones), newest first,
  up to 100: its number and title, date, total and, for invoices, what's left to pay after part payments.
- Where it stands in their words: "Due 10 Jan 2027" or "Overdue since …" (red) for unpaid invoices (the next unpaid
  part's date with a payment schedule), "Waiting for your signature" / "Waiting for your answer", "Paid", "Accepted",
  "Signed" or "Declined".
- **View and pay** / **View and sign** / **View and answer** (or **View**) opens it on its usual signed link
  (`/doc/<token>`), in a new tab, where they pay, accept or sign as from the email.
- Data: `app.student_documents(account, contact)` (`app_service`, after the student session is checked), called by
  `studentDocuments` in `packages/core/src/documents.ts`. Only active accounts; only the signed-in contact's own.

## Data and access

- `billing_settings` (one row per account, created on first save or first number) and `billing_documents` are tenant
  tables: `agency_id` + `sub_account_id`, a composite foreign key to `sub_accounts`, RLS, and audit and `updated_at`
  triggers. Payments users read them; people with `payments.manage` (a sales closer) add, change and send documents.
  Changing `billing_settings` (bank details, UPI ID, numbering, signature and stamp) needs `settings.edit`. Only drafts
  can be deleted (RLS).
- Contact, company and source document links are cleared (only that column) if those are deleted.
- `billing_document_prepare` (BEFORE INSERT/UPDATE trigger) assigns numbers, copies the seller, sets the place of
  supply, works out the lines and totals, keeps the kind fixed, and locks agreed documents. Optional lines and client
  quantities (`optional`/`selected`, `qtyEditable`/`maxQty` in `lines`) stay only on proposals and estimates;
  `app.document_chosen_lines` applies the client's choices (and, on other kinds, the lines as they stand).
- The client's page goes through `app.document_public` (marks it viewed; no drafts; bank details only when shown) and
  answers through `app.document_respond` (with the client's choices: `[{selected, qty}]` per line). Both are `app_service` only, called after the server checks the link's
  signature.
- Paying online: `app.document_checkout` (the amount, the provider keys and a pending order to reuse) and
  `app.create_document_order` (`app_service`, after the link check). The `document_order_paid` trigger on `orders`
  marks the document paid and calls `app.document_paid_invoice`; `app.mark_order_paid` puts a document's payment on
  its contact and `on_order_paid_invoice` skips it. The tick emails with `app.documents_email_due` and
  `app.document_mark_emailed` (`app_service`).
- Recurring: `app.document_recurring(d)` works out the schedule from the lines' products. The server starts the
  subscription and records it with `app.create_document_subscription` (`app_service`; `subscriptions.document_id`,
  `checkout_url` for reuse). A BEFORE INSERT trigger on `orders` gives a document subscription's charges its
  `document_id` and contact, so `mark_order_paid` and the checkout invoice skip work as for one-off payments, and
  `document_order_paid` calls `app.document_charge_invoice` (once per charge: `billing_documents.order_id` is unique).
- Signatures are stored as on forms: `signature:v1:` plus an SVG path (`@asr/core/form-signature`). The signer's name,
  time and IP are kept.
- The look ("Styles") is `style`, `accent_color`, `subtitle` and `header_location` on `billing_settings`,
  `billing_documents` and `billing_document_templates`, checked by the database (`*_look_check`).
- MCP connector: `list_documents`, `get_document` (the look as shown, and `look` with the document's own), `create_document` and `update_document` (with `payment_link`, the look and visual blocks in `body`), `send_document` (email,
  WhatsApp, or `link`), `convert_document`, `record_document_payment`, `void_document`, `request_payment` (a one-line invoice for any amount, sent, with its link: docs/CONVERSATIONS.md "Request a payment"), `get_document_settings` and
  `update_document_settings`, and the template tools ("Templates" above). Amounts in results are in paise; prices passed in are in rupees.

