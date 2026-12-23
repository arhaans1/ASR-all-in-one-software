---
title: Platform revenue and GST invoices
summary: What agencies pay ASR, for the platform owner. Read billing revenue, MRR, renewals, churn and GST collected for any date range, download ASR's invoices as CSV, and set ASR's own GST details for the tax invoices issued to agencies.
area: admin
position: 20
---

Two super admin pages show ASR's own income from agencies (not what agencies or their clients earn):

- **Platform revenue** (`/admin/revenue`): agencies sold, billing revenue, MRR, renewals, churn and GST collected.
- **GST invoices** (`/admin/gst`): ASR's GST details as the seller, and every tax invoice ASR has issued to agencies.

Open them from the buttons **Platform revenue** and **GST invoices** at the top of **All agencies** (`/admin`). Both
have a **← All agencies** link back.

## Who can use it

Only the platform owner. Other platform staff don't see the buttons, and opening the addresses directly shows "page not
found". The figures come from agencies' plan subscriptions and ASR's invoices, which only the platform owner can read.

## How agencies are billed (background)

Agencies pay for their plan (Starter or Pro) on **Plan & usage**, through Razorpay or Stripe (see
[Plan and usage](/help/plan-and-usage)). Every plan payment in Indian rupees gets a tax invoice from ASR:

- It's issued automatically when the payment provider confirms the charge: one invoice per payment.
- The charged amount is treated as **including GST**. So the plan price set in Razorpay or Stripe is the price with GST.
- Agencies in the same state as ASR's GSTIN are charged **CGST + SGST**; agencies in other states **IGST**.
- The buyer is the agency, with the business name, state and GSTIN its owner gave before checkout (or later under
  **Plan & usage → Billing details**, which applies to later invoices).
- Payments in other currencies don't get a GST invoice.
- Nothing is issued until ASR's GST details are complete (see below). A payment that comes in while invoices are off
  doesn't get one later.

Agency owners see and print their own invoices under **Plan & usage → Invoices**.

## Set ASR's GST details

Do this once, before agencies start paying.

1. Open **GST invoices**.
2. In the **ASR's GST details** card, fill in:
   - **GSTIN**: ASR's 15-character GSTIN. Once saved, the state it belongs to is shown under the field.
   - **Legal name**: the name on the GST registration (up to 200 characters).
   - **Registered address** (up to 500 characters).
   - **SAC**: the service code for the plan, 4 to 8 digits.
   - **GST rate (%)**: 1 to 40. Default 18.
   - **Invoice prefix**: 1 to 3 letters or numbers. Default `ASR`. The hint shows the next number, for example
     `next: ASR/2026-27/0001`.
3. Click **Save**. You see "Saved."

The badge on the card shows **Invoices on** once GSTIN, legal name and address are filled in, and **Invoices off** until
then.

**Invoice numbers** run `<prefix>/<financial year>/<number>`, for example `ASR/2026-27/0001`. There's one running number
for the whole platform, and it starts again at 0001 each financial year (1 April to 31 March).

Changes apply to invoices issued after you save. Invoices already issued keep the details they were issued with.

## See and print invoices

The table under the GST details lists every invoice to agencies, newest first:

- **Invoice** (the number; click it to open the invoice)
- **Date**
- **Agency** (the billing name the agency gave, or the agency's name)
- **GSTIN** (the agency's, or a dash if it gave none)
- **Place of supply** (the agency's state)
- **Taxable**, **GST** and **Total**

With none yet it shows "No invoices yet."

Click an invoice number to see the full tax invoice. Click **Print or save as PDF** to print it or save it from your
browser's print dialog. **← GST invoices** takes you back.

## Read the Platform revenue report

### Pick a date range

Use the date button at the top: **Today**, **Yesterday**, **This week**, **Last 7 days**, **Last 30 days** (the default), **Last 90 days**, **This month**, **Last
month**, **Last 12 months**, **This financial year** or **Last financial year**. Or click **Custom dates…** and enter
**From** and **To**. Custom ranges can't end in the future and are limited to 3 years. All days are India time.

Each figure is compared with the same length of time just before the range (the header says which dates). The page
address keeps the range, so you can bookmark it.

### Top tiles

- **Agencies sold**: agencies created in the range, with the total number of agencies below.
- **Billing revenue**: the total of ASR's invoices issued in the range (GST included), and how many invoices.
- **MRR now**: monthly recurring revenue from agencies' paid plans today, with **ARR** below.
- **GST collected**: total GST on those invoices, and the taxable value it was charged on.
- **First payments**: the amount from each agency's very first invoice, and how many new paying agencies.
- **Renewals**: billing revenue that wasn't a first payment ("agency plans are all recurring").
- **Expected, next 30 days**: plan charges due in the next 30 days, with 60 and 90 days below. It assumes every charge
  succeeds and leaves out failing plans.
- **Lost MRR (churn)**: MRR of paid plans cancelled in the range, and the churn rate.

Tiles that can be compared show the change against the previous period.

### Agency plans

- **Active, paying**: paid plans that renew. A hint shows how many are **downgrading at renewal** (an agency moved from
  Pro to Starter, which takes effect at the next charge).
- **In a free trial**: and the MRR you'd gain if they convert.
- **Payment failing**: and the MRR at risk.
- **Cancelled**: in all, and how many in this period.

### Charts and tables

- **Agencies by plan**: every agency's current plan (Free, Starter, Pro, Unlimited), paid or not.
- **GST collected**: **Taxable value**, **CGST**, **SGST**, **IGST**, **Total GST** and **Invoice total** for the range,
  with an **All invoices** link to the GST invoices page.
- **Month on month**: billing revenue per month as a bar chart, and a table with **Month**, **Invoices**, **Taxable**,
  **GST** and **Total**. It always shows at least the last 6 months up to the end of the range, and at most 36.
- **Renewals and stopped plans**: MRR, active subscriptions, trials, expected revenue for 30, 60 and 90 days, then two
  tables: **Upcoming renewals** (charges due in the next 30 days, with the agency and plan) and **Stopped, paused and
  failing** (cancelled or failing plans in the range, with their status and MRR).

### How MRR is worked out

A plan's monthly value is the agency's latest invoice for that plan. If the agency has no invoice for it yet, it's the
latest invoice for that plan from any agency. If no agency has paid for that plan yet, the plan's list price configured for
the platform is used. If there's no price at all, a yellow note says "No price yet for <plan>: MRR counts those plans as
₹0 until their first invoice..." Ask whoever manages the deployment to set the plan's list price, or wait for the first
payment.

Agencies that started a checkout but never paid aren't counted.

## Download invoices as CSV

Click **Download invoices (CSV)** on **Platform revenue**. You get every invoice issued in the selected range (up to
20,000), in a file named like `asr-invoices-2026-11-01-to-2026-11-30.csv`, with these columns: **Invoice**, **Issued
(IST)**, **Agency**, **Plan**, **Place of supply**, **Agency GSTIN**, **Taxable value**, **CGST**, **SGST**, **IGST**,
**Total** and **Currency**. Amounts are in rupees. The file opens in Excel or Google Sheets. Use it for GST returns or
your accountant.

## How it connects

- [Super admin and agencies](/help/admin-overview-and-agencies): the agency list, and changing an agency's plan by hand
  (that doesn't create a payment or an invoice).
- [Plan and usage](/help/plan-and-usage): where agencies upgrade, give their billing details and see their invoices.
- [Selling client accounts and SaaS income](/help/saas-income): an agency's own income from its client accounts
  (separate from this report).

## Troubleshooting

- **"Page not found" on these pages.** Only the platform owner can open them.
- **An agency paid but no invoice appeared.** Check the badge says **Invoices on**: invoices are issued only once GSTIN,
  legal name and address are saved. Payments in a currency other than INR don't get one either.
- **"That GSTIN doesn't look right"** Check the 15 characters (spaces are removed and letters made capital for you).
- **"Enter the legal name on your GST registration"** / **"Enter your registered address"** With a GSTIN, both are needed.
- **"HSN/SAC is 4 to 8 digits"** Enter digits only.
- **"Between 1 and 40"** The GST rate must be a whole number from 1 to 40.
- **"1 to 3 letters or numbers (GST invoice numbers can be at most 16 characters)"** Shorten the invoice prefix.
- **"Only the platform owner can change ASR's GST details."** You're not signed in as the platform owner.
- **MRR looks too low.** Look for the "No price yet" note: plans without any invoice or list price count as ₹0.
- **Billing revenue differs from MRR.** Billing revenue is what was invoiced in the range (GST included); MRR is the
  monthly value of plans active today.
