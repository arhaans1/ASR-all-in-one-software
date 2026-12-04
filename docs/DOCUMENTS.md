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

## Prices per client

Lines start at the product's price, and every line's description, quantity, unit price and GST rate can be changed on
the document. The product's own price never changes. Prices on documents are **before GST**: a product priced "GST
included" is worked back to its price before GST. Lines without a product (typed by hand) are fine too.

## GST or non-GST

Each document is a **GST bill** or a **non-GST bill**:

- **GST**: each line has a rate (0 to 40%). When the place of supply is the seller's state, tax is split into CGST and
  SGST. When the states differ, it's IGST. The place of supply defaults to the client's state, then the seller's own.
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

These documents are separate from the automatic invoices issued for checkout orders (docs/PAYMENTS.md "GST invoices"),
which keep their own `PREFIX/2026-27/0001` series.

## Sending

**Send** messages the document's contact by email, WhatsApp (QR) or the WhatsApp API, through their conversation like
any message. You can write your own message (`{{link}}` places the link). **Mark sent and get the link** marks a draft
sent and gives the link to share yourself. The link is `documentLink()`: `<document id>.<HMAC>` with a key derived from
`APP_ENCRYPTION_KEY`. It doesn't expire, so a client can always open their copy. Proposals and estimates with a "valid
until" date can't be accepted after it.

The client's page can be printed or saved as PDF (Print button).

## Contacts

The contact page has a **Proposals & invoices** card with the contact's documents and a **New** button.

## Paying online

Each estimate, contract and invoice has its own **Add a Razorpay payment link** toggle (off by default, so bank
transfers stay the norm; turn on **Show bank details** too to offer both). A converted document keeps the setting.

- The client sees **Pay ₹X online** once an invoice is sent, an estimate is accepted or a contract signed, as long as
  it isn't paid or void and the account has connected Razorpay (or Stripe) in Payments settings. The payment goes to
  the account's own Razorpay, so the fees are theirs.
- Pressing it makes a Razorpay payment link for the document's total (an order with `document_id`, no product).
  Pressing it again within 7 days opens the same link.
- When Razorpay confirms it (the return page or the webhook, the same as checkout orders), the document is marked
  paid by Razorpay with the payment id as the reference. An invoice turns **Paid**. An estimate or contract gets its
  invoice made straight away: the same client, lines and GST setting, the next number in the GST or non-GST series,
  already paid.
- The paid invoice is emailed to the client (the contact's email) from the account's own email by the jobs tick,
  once. The payment goes on the document's contact (tagged `customer`); no separate checkout invoice is issued.
- **Record a payment** still works for anything paid another way.

## Data and access

- `billing_settings` (one row per account, created on first save or first number) and `billing_documents` are tenant
  tables: `agency_id` + `sub_account_id`, a composite foreign key to `sub_accounts`, RLS, and audit and `updated_at`
  triggers. Payments users read them; people with `payments.manage` add, change and send them and change the
  settings. Only drafts can be deleted (RLS).
- Contact, company and source document links are cleared (only that column) if those are deleted.
- `billing_document_prepare` (BEFORE INSERT/UPDATE trigger) assigns numbers, copies the seller, sets the place of
  supply, works out the lines and totals, keeps the kind fixed, and locks agreed documents.
- The client's page goes through `app.document_public` (marks it viewed; no drafts; bank details only when shown) and
  answers through `app.document_respond`. Both are `app_service` only, called after the server checks the link's
  signature.
- Paying online: `app.document_checkout` (the amount, the provider keys and a pending order to reuse) and
  `app.create_document_order` (`app_service`, after the link check). The `document_order_paid` trigger on `orders`
  marks the document paid and calls `app.document_paid_invoice`; `app.mark_order_paid` puts a document's payment on
  its contact and `on_order_paid_invoice` skips it. The tick emails with `app.documents_email_due` and
  `app.document_mark_emailed` (`app_service`).
- Signatures are stored as on forms: `signature:v1:` plus an SVG path (`@asr/core/form-signature`). The signer's name,
  time and IP are kept.
- MCP connector: `list_documents`, `get_document`, `create_document` and `update_document` (with `payment_link`), `send_document` (email,
  WhatsApp, or `link`), `convert_document`, `record_document_payment`, `void_document`, `get_document_settings` and
  `update_document_settings`. Amounts in results are in paise; prices passed in are in rupees.

## Not built yet

- Recurring products on estimates: a Razorpay subscription when the estimate is accepted, with a paid invoice per charge
- Partial payments and payment schedules
