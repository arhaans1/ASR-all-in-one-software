---
title: Payments
summary: Sell products with your own Razorpay, Stripe, PayPal or other payment account. Set up one-time products, subscriptions and instalments, order bumps, upsells, coupons, refunds and automatic GST invoices, and see every transaction in one place.
area: payments
position: 160
---

Payments lets a client account take money straight into **its own** payment account (Razorpay, Stripe, PayU, Cashfree, Instamojo or PayPal). Your agency and the app never hold the money: the keys you save are checked, stored encrypted and used only to create checkouts and confirm payments. Every sale creates or updates the buyer as a contact, so tags, courses, communities and automations follow on their own.

Open it from **Payments** in the account's menu. It has four tabs:

- **Products**: **Products** with each product's price, sales and checkout link, **Coupons**, and **Subscriptions and instalments** (shown once you have any). While no gateway is connected (or a product's gateway isn't), one line at the top links to **Connect Gateway**.
- **Transactions**: every sale, subscription or instalment payment, refund and failed payment, with search, filters and a CSV download. Click **Details** on a row for the order, its refunds, GST invoice and credit notes, and the **Refund** button. See [Transactions](#transactions).
- **Analytics**: the revenue report. See [Revenue report](#revenue-report).
- **Connect Gateway**: a card for each payment gateway (Razorpay, Stripe, PayU, Cashfree, Instamojo and PayPal) with its payment methods and region, **Connected** or **Not connected**, and a **Connect** or **Manage** button. See [Connect Razorpay or Stripe](#connect-razorpay-or-stripe) and [Connect PayPal](#connect-paypal).

**Proposals & invoices** is a button at the top (see [Proposals, estimates, contracts and invoices](/help/documents-and-invoices)).

## Transactions

**Payments → Transactions** lists everything that happened to money in the account, newest first, with the whole history (50 a page, **Previous** and **Next** at the bottom):

- **Sale**: a one-time payment (with its order bump, coupon and quantity).
- **Subscription payment** and **Instalment**: each charge of a plan ("Subscription payment 2", "Instalment 1 of 3").
- **Refund**: money sent back, shown as a minus amount.
- **Failed payment**: a checkout payment that failed, or a recurring payment the gateway couldn't take (with the reason). It shows **Paid later** once the buyer pays.

Checkouts nobody paid for are left out; pick **Pending** under **Status** to see them.

- **Search** finds a buyer's name, email or phone, a product, or a payment or refund ID (for example `pay_…` from Razorpay).
- Filter by **From** and **To** dates (the account's time zone, both days included), **Type**, **Status**, **Product** and **Gateway**, then click **Apply**. **Clear filters** shows everything again.
- The line above the list counts what matches and adds up what was collected and refunded.
- **Download CSV** downloads the filtered list (up to 20,000 rows): date, type, status, buyer, email, phone, product, amount (refunds as minus), currency, gateway, payment ID, reference, order ID and note.
- **Details** opens the order: amount, status, product, order bump, coupon, GST, gateway and payment ID, the subscription payment number, upsells and downsells, the buyer with **Open contact**, its GST invoice, and its refunds with their credit notes. **Refund** and **Issue invoice** are at the top. A failed recurring payment opens the buyer's contact instead.

## Who can use it

- The account's plan must include the **Payments** module.
- **Open payments** (payments.view) lets someone see products, coupons, orders and subscriptions.
- **Products, proposals and invoices** (payments.manage) lets someone add and change products, create, edit and archive coupons, cancel, pause or change subscriptions, and issue invoices and credit notes.
- **Refund payments** (payments.refund) shows the **Refund** button. It is a sensitive permission: account owners and admins, and agency owners, admins and managers have it by default. Custom roles only get it when it is ticked.
- Connecting Razorpay or Stripe, deleting a product and choosing the client plan a product sells need **Change settings, custom fields and values** (settings.edit): account owners and admins, and your agency's team. A sales closer with only the payments permission can't change gateways.

## Connect Razorpay or Stripe

You need at least one connected provider before anyone can pay.

1. Go to **Payments → Connect Gateway**.
2. On the **Razorpay** card (UPI, cards and netbanking in India) or the **Stripe** card (cards worldwide), click **Connect**.
3. Fill in the keys:
   - Razorpay: **Key id** (starts with `rzp_test_` or `rzp_live_`) and **Key secret**. Find them in the Razorpay dashboard under Account & Settings, API keys.
   - Stripe: **Secret key** (starts with `sk_test_`, `sk_live_` or `rk_` for a restricted key). Find it under Developers, API keys.
4. Add the **Webhook secret** (recommended, and required for subscriptions and instalments).
5. Click **Check and save**. The keys are checked with the provider before they are saved.

Once connected, the card shows **Connected**, a **Test mode** or **Live** badge and "Key ending ...". Click **Manage** for the **Webhook URL** to copy and the list of events to send. Add that URL in your Razorpay or Stripe dashboard so payments are confirmed even if the buyer closes the tab:

- Razorpay events: payment_link.paid, refund.processed, refund.failed, subscription.authenticated, subscription.activated, subscription.charged, subscription.pending, subscription.halted, subscription.cancelled, subscription.completed.
- Stripe events: checkout.session.completed, checkout.session.async_payment_succeeded, refund.updated, refund.failed, invoice.paid, invoice.payment_failed, customer.subscription.created, customer.subscription.updated, customer.subscription.deleted.

In **Manage**, use **Replace keys** to change keys (for example to go from test to live) and **Disconnect** to remove them (it asks first). Test keys work for trying things out.

## Connect PayPal

PayPal is for selling to buyers outside India. **PayPal can't take INR or AED.** Here it takes USD, EUR, GBP, SGD and AUD. Prices are never converted for you, so set the product's own price in one of those currencies, and use another gateway for INR.

You need a PayPal **Business** account.

1. Go to developer.paypal.com and open **Apps & Credentials**. Pick **Sandbox** to test or **Live** for real payments.
2. Create an app and copy its **Client ID** and **Secret**.
3. In **Payments → Connect Gateway**, click **Connect** on the **PayPal** card, choose **Test** or **Live** to match, and paste both.
4. Click **Check and save**. The keys are checked with PayPal, saved encrypted, and the webhook is added to your PayPal app for you.

If it says the webhook couldn't be added, one-time payments still work. For subscriptions, add the **Webhook URL** from **Manage** to your PayPal app yourself, tick **All events**, and paste the **Webhook ID** under **Replace keys**.

Good to know:

- On a computer, PayPal opens in a window on your page. On phones, and inside Instagram and Facebook, buyers go to PayPal's page and come back.
- Connecting PayPal doesn't change your other gateways or products. To sell through it, pick **PayPal** under **Collect with**.
- PayPal sometimes holds a payment for review. The order stays **Pending**, without access, until PayPal clears it.
- Subscriptions, instalments, free trials, pausing, cancelling and refunds work. Changing the plan of a running PayPal subscription doesn't, because PayPal asks the buyer to approve again: cancel it and send them the new plan's link.
- PayPal cancels at once. If you cancel at the end of the period, no more payments are taken and the buyer keeps access until the period they paid for is over.

## Create a product

1. Click **New product**.
2. Fill in **Name**, an optional **Description**, the **Price** and the **Currency** (INR, USD, EUR, GBP, AED, SGD or AUD).
3. Pick **Collect with**: the gateway to use. PayPal is listed when the currency is USD, EUR, GBP, SGD or AUD, not for INR or AED. A provider you haven't connected yet says "(not connected yet)".
4. Pick **Billing**:
   - **One-time payment** (the default).
   - **Subscription (charged until cancelled)**: set **Charge every** and **Period** (1 to 12 weeks or months, or every year).
   - **Instalments (a set number of payments)**: set the period and the **Number of instalments** (2 to 60).
5. Optional settings:
   - **GST applicable** (INR prices only): whether the price includes GST or excludes it (the rate is added at checkout), and an **HSN/SAC** code. See "GST invoices" below.
   - **Limited stock**: how many can be sold (1 to 1,000,000), and **Show "Only N left" on the checkout page**.
   - **Tag buyers**: comma-separated tags added to every buyer.
   - **Gives access to course** and **Gives access to community**.
   - **Thank-you message**, or **Or send buyers to** a web address after paying.
6. Click **Create product**.

Each product gets a **Checkout link** (`/pay/<product>`) with a copy button and a QR code. Share it in messages and ads, use it as a button link on your pages, or add it from the **Links** menu in a conversation.

To change a product later, open **Settings** on its row and choose **Edit details**: name, description, price, currency, **Collect with**, **Tag buyers**, **Thank-you message** and **Or send buyers to**. Past orders keep what they paid; for subscriptions and instalments the new price is for new buyers, and running ones keep charging what they started with. A product used as another product's order bump, upsell, downsell or payment option keeps its currency and gateway until you remove it there.

On each product row you also have **Duplicate** (a copy with its own checkout link) and **Archive** (stops new sales; **Restore** brings it back).

### What buyers see at checkout

The checkout page asks for **Your name**, **Email** and **Phone**, shows the order bump tick-box and the coupon box when they apply, and a pay button such as "Pay ₹4,999.00" or "Subscribe for ₹999.00 / month". The payment opens in your gateway's own window on top of the page, with their name, email and phone already filled in (Stripe fills in the email). When the payment is confirmed they see your thank-you message or are sent to your redirect.

The price always comes from your product, never from the buyer's browser. A payment only counts once the provider confirms it.

If they close the window or the payment fails, they stay on your checkout with everything filled in and can try again. If the window can't open on their phone or browser, they go to the gateway's payment page instead. Payment links you already sent keep working.

### Set up the payment window

Open **Connect Gateway**, choose **Manage** on your gateway and read **Payment window on your page**. What to change there:

- **Razorpay**: in Account & Settings › Webhooks, tick `order.paid` and `payment.captured`, and keep `payment_link.paid` ticked. For live payments, add every address your checkout is on (also your own domain) under Business website details.
- **Stripe**: add your **publishable key** (`pk_…`) in **Manage** › **Replace keys**. Without it, buyers go to Stripe's own page.
- **Cashfree**: for live payments, add every domain your checkout is on under Developers › Whitelisting.
- **PayU**: if buyers keep going to PayU's own page, ask PayU to turn on Bolt for your merchant key.
- **Instamojo**: nothing to change.
- **PayPal**: nothing to change.

When a payment is confirmed:

- the buyer is created or updated as a contact, with the product's tags and a note such as `Paid INR 174.40 for "Ticket"`,
- the course and community the product gives are added,
- "Payment received" automations start.

## Order bumps

An order bump is a tick-box on the checkout that adds a second product to the same payment ("Yes! Add the workbook for just ₹199").

1. On the product's row, open **Settings** and choose **Order bump**.
2. Pick the **Offer**: another active one-time product with the same currency and provider.
3. Optionally add a **Headline** (up to 200 characters) and **Why they want it** (up to 1,000 characters; if left empty, the bump product's description is used).
4. Click **Save**.

When the buyer ticks it, one payment covers both products. They get both products' tags, courses and communities, and "Payment received" automations run for each product. If the bump product is archived, sold out, or its currency or provider changes, it drops off the checkout. Two products can't be each other's bump. Subscriptions and instalments can't have or be a bump.

## Upsells and downsells

Offers shown after a one-time product is paid, before its thank-you page.

1. On the product's row, open **Settings** and choose **Upsell**.
2. Pick the **Upsell**, and optionally a **Downsell (if they say no)**. Both must be other one-time products with the same currency and provider.
3. Optionally add a **Headline** and **Why they want it** for each.
4. Click **Save**.

How it works for the buyer:

- With **Stripe**, "Yes" charges the card they just used in one click. If the card needs extra checks or is declined, a normal Stripe checkout opens instead.
- With **Razorpay**, its payment window opens with their name, email and phone filled in.
- "No thanks" shows the downsell, or goes to the thank-you page.
- An offer can be taken for two hours after the main payment, and each offer can only be bought once per order.
- Offers aren't shown after purchases made from the member portal.

A paid upsell or downsell is a normal order: tags, access, automations, GST invoice and refunds all work the same.

## Limited stock

Use **Limited stock** when creating a product, or **Settings** › **Stock** on its row, to sell a set number (seats in a cohort, limited copies). Leave it empty for unlimited.

- Paid orders count (as the main product, an order bump, an upsell or a downsell), plus subscriptions and instalment plans that were charged or started a free trial.
- Refunded orders free their place again. A checkout that was started but not paid holds nothing.
- When nothing is left, the checkout says "Sold out" with no pay button, a sold-out bump isn't offered and a sold-out upsell or downsell is skipped.
- The product row shows "N of M left" or "Sold out". Checkouts already started when the last one sells still complete, so a busy launch can go slightly over.

## Coupons

1. In **Coupons**, click **New coupon**.
2. Enter the **Code**: 3 to 30 letters, numbers, `-` or `_` (for example DIWALI20). Codes are matched without case and must be unique in the account.
3. Pick **Discount**: **% off** (1 to 100) or **Amount off**, and the **Value**. The **Currency** only matters for an amount off; that coupon then works only on products in that currency.
4. Under **Works on**, tick the products it discounts. With none ticked, it discounts the whole order.
5. Optionally set **Starts on** (it works from the start of that day) and **Valid until** (through the end of that day), both in the account's time zone, and **Max uses** (in all).
6. Tick **Once per customer** to allow one paid order per email address with the code.
7. Click **Create coupon**.

To change a coupon later, click **Edit** on its row. You can change everything, including the code. Orders already paid keep the discount they got; checkouts from then on use the new terms.

Good to know:

- A coupon tied to products discounts only those products' lines. A code for the main product takes nothing off the bump, and a code for the bump product only works once the bump is ticked (otherwise the buyer sees "That code is for the add-on: tick it to use the code.").
- **Max uses** counts paid orders. Fully refunded orders stop counting.
- **Once per customer** goes by the buyer's email (any capitals). A buyer who already paid with the code sees "You've already used that code." when they pay. Refunded orders don't count.
- Before its **Starts on** day, a coupon shows **Scheduled** in the table and buyers see "That code isn't active yet."; the coupon box doesn't count it until then.
- A coupon that takes the whole order off makes it free: the button reads "Get it free", and the order completes without the provider (no GST invoice). Otherwise a coupon can't leave less than 1 in the main unit (₹1, $1) to pay; that is refused at checkout with "That code can't be used on this order".
- Share a link that fills the code in: add `?coupon=CODE` to the checkout link. The code is still checked.
- The coupon box only shows when an active coupon could apply to the product or its bump, or the link carries a code.
- Subscriptions and instalments don't take coupons.
- **Archive** stops a coupon straight away; **Restore** turns it back on. The table shows uses and the total discount given.

## Subscriptions and instalments

The price is charged each time. The buyer pays the first charge at checkout (or when a free trial ends) and sets up a card or UPI mandate; the provider charges the rest automatically.

### Before you share the link

Renewals are confirmed only by the provider's webhook, so a subscription or instalment product can't be bought until the provider's **webhook secret** is saved. Until then, a line at the top of **Products** links to the gateway's card on **Connect Gateway**. Choosing Subscription or Instalments on a new product shows step-by-step setup:

- **Razorpay**: switch on **Subscriptions** in your Razorpay dashboard (Razorpay may need a day or two to approve it), add the webhook URL under Account & Settings, Webhooks, and tick the subscription events listed.
- **Stripe**: under Developers, Webhooks, add the URL and the listed events. The signing secret must match the webhook secret saved here.

### Options on the product

- **Free trial (days)** (subscriptions only, 1 to 365): the buyer sets up their card or mandate and pays nothing today. They get the course and community straight away, and are first charged when the trial ends. One trial per buyer per product. If the first charge fails or they cancel, access ends with the trial.
- **Plan group** (subscriptions only): subscriptions in the same plan group (same provider and currency) can be switched between. Set it when creating, or with **Settings** › **Plan group** on the product's row.
- **Remove course and community access when the subscription ends** (or, for instalments, **if the instalments stop early**): on by default. Paying every instalment keeps access.

### What happens on each charge

Every charge is a paid order under **Transactions** (shown as "Subscription payment 2", "Instalment 2 of 6" and so on), with the product's tags, a contact note and access granted again. Each can be refunded like any order.

Automations:
- the first charge starts "Payment received",
- later charges start "Subscription or instalment renewed",
- a failed renewal starts "Subscription payment failed" (the provider retries),
- cancelling, or paying every instalment, starts "Subscription ended (cancelled or all instalments paid)",
- a free trial starting starts "Free trial started",
- a plan change starts "Subscription plan changed (to this plan)".

### Manage a subscription

In **Subscriptions and instalments** each row shows the buyer, product, payments made, the next charge date and the status (Checkout started, Active, Free trial, Paused, Payment failed, Cancelled or Completed).

- **Cancel**: choose **At the end of the paid period** (the default) or **Straight away**, then **Cancel it**. Payments already made aren't refunded; refund them under Transactions.
- **Pause** (active subscriptions only): no payments are taken until you click **Resume**. The buyer keeps their access and sees "Paused" in their portal account. With Stripe, invoices due while paused are voided. Razorpay can't pause some UPI AutoPay subscriptions and will say so.
- **Change plan** (subscriptions in a plan group): a pricier plan starts now and the provider charges the difference for the rest of the period; a cheaper plan starts at the next renewal. Access moves from the old plan's course and community to the new plan's.

Not allowed: pausing or changing plan on instalments, during a free trial, while cancelling, or while another change is waiting. A paused subscription has to be resumed before its plan changes. Razorpay can't change plans on subscriptions paid by UPI or a bank mandate; its error suggests cancelling and subscribing to the new plan.

Buyers can also manage their own subscriptions from **My account** in the member portal: cancel at the end of the paid period, or change plan within a plan group. They can't stop instalment plans themselves.

## Refunds

1. In **Transactions**, click **Details** on a paid order, then **Refund** at the top.
2. Leave **Amount** empty to refund everything not refunded yet, or enter a smaller amount (you can make several partial refunds, one at a time).
3. Add an optional **Reason** (saved on the contact and sent to the provider).
4. **Also remove the course and community access this order gave (full refunds only)** is ticked already. Untick it if the buyer should keep their access. Only access that came from the payment is removed; access added by hand or by an automation stays. A partial refund never removes access.
5. Click **Refund**.

The money goes back through your own gateway to how the buyer paid, usually in 5 to 7 working days. A full refund marks the order **Refunded** and starts "Payment refunded in full" automations. Refunds made in your Razorpay or Stripe dashboard are picked up through the webhook too (no access is removed for those; use an automation if you need that).

## GST invoices and credit notes

For accounts registered for GST, a tax invoice is issued automatically when a GST product is paid.

1. Fill in the account's business profile (**Settings**, the **GST and invoices** card): **GSTIN**, **Legal name**, the registered address, the default **HSN/SAC**, the **GST rate (%)** (18% by default) and the **Invoice prefix** (up to 3 characters). See [Account settings](/help/account-settings).
2. Tick **GST applicable** on the product (at creation, or **Settings** › **GST** on its row) and choose whether the price includes or excludes GST.

How it works:

- Invoices are numbered per account and financial year, for example `FIT/2026-27/0001`, and never reused. CGST and SGST are split half each.
- Each order gets one invoice (each subscription charge is an order, so each gets one). Free orders get none.
- The invoice number shows on the order in **Transactions** (and on its **Details**) and opens a printable page ("Print or save as PDF"). Buyers get "View your GST invoice" on the thank-you page and by email (if **Email buyers their invoice, and their credit note when you refund** is on).
- Orders paid before the profile was complete show **Issue invoice**.
- Until the profile has a GSTIN, legal name and address, no GST is added and nothing is issued; the Payments page shows a warning.

When an invoiced order is refunded, a **credit note** is issued for that refund (numbered like `FIT/CN2627/0001`), shown on the refund in **Transactions** and on the order's **Details**. A struck-through number means the refund later failed and the note was cancelled. Older refunds without one show **Issue credit note**.

These automatic invoices are separate from the invoices you write yourself under [Proposals & invoices](/help/documents-and-invoices).

## Revenue report

**Payments → Analytics** shows your sales for a date range (presets from today to the last financial year, or custom dates up to 3 years), compared with the same length of time before. Days are in India time and amounts include GST.

- Tiles: net revenue, gross sales (with the GST inside), refunds, orders and average order, one-time sales, recurring payments, courses sold and subscriptions sold.
- Month on month bars and a table.
- Sales by product and by **Sales role** (L1 offer, course, upsell, order bump, subscription, other). Set a product's role with **Sales role** on its row, or leave it on **Automatic**.
- Subscriptions: MRR and ARR, active subscriptions and trials, renewals in the next 30 days, expected revenue for 30, 60 and 90 days, and cancelled, paused and failing plans.
- **Download orders (CSV)** for the paid orders in the range.

The report shows the account's main currency; sales in other currencies are noted and stay in the CSV.

## How it connects

- **Automations**: triggers for "Payment received", "Checkout abandoned (details filled in, not paid)", "Payment refunded in full" and the subscription events above. See [Automations](/help/automations).
- **Courses and community**: products give courses and groups, and refunds or subscriptions ending can take them away. See [Courses](/help/courses) and [Community](/help/community).
- **Funnels and pages**: use checkout links as button links, and funnels track sales of their products. See [Funnels and websites](/help/funnels-and-websites).
- **Calendars**: paid bookings use the same connected Razorpay or Stripe. See [Calendars](/help/calendars).
- **Proposals and invoices**: documents can be paid online with the same Razorpay account. See [Proposals, estimates, contracts and invoices](/help/documents-and-invoices).
- **Reporting and goals**: revenue shows on [Reporting](/help/reporting) and can be tracked with [Goals](/help/goals).

## Use it from AI apps (MCP)

With the [MCP connector](/help/mcp-connector), an AI app can:

- `connect_payment_gateway`, `get_payment_gateway_status`, `disconnect_payment_gateway`: connect, check or remove a gateway's keys (Razorpay, Stripe, PayU, Cashfree, Instamojo or PayPal).
- `export_csv` with `kind: "transactions"`: the same CSV as **Export** on Transactions, with the same filters (search, dates, type, status, product, gateway).
- `list_products`, `create_product`, `update_product`, `duplicate_product`, `set_product_access`: manage products, billing, GST, stock, bumps, upsells and access.
- `list_coupons`, `create_coupon`, `update_coupon`: manage coupon codes.
- `list_orders`: recent orders, optionally for one contact.
- `list_subscriptions`, `cancel_subscription`, `change_subscription_plan`: see and manage subscriptions.
- `list_refunds`, `refund_order`: see refunds and refund a paid order.
- `list_tax_invoices`, `issue_order_invoice`, `issue_credit_note`: GST invoices and credit notes.

## Troubleshooting

- **"PayPal can't take INR"**: PayPal doesn't support it. Price the product in USD, EUR, GBP, SGD or AUD, or collect with another gateway.
- **"That doesn't look like a PayPal client ID"** (or secret): it's too short or has other characters in it. Copy it again from developer.paypal.com, **Apps & Credentials**.
- **"PayPal rejected these keys"**: check that **Test** goes with Sandbox keys and **Live** with Live keys.
- **"The payment provider rejected these keys."** The key id or secret is wrong, or from another account. Copy them again from the provider's dashboard.
- **"Razorpay key ids start with rzp_test_ or rzp_live_"** / **"Stripe secret keys start with sk_test_, sk_live_ or rk_"**: you pasted the wrong key. For Stripe, use the secret key, not the publishable key.
- **The checkout says the product isn't available**: the product is archived, its provider isn't connected, or (for subscriptions and instalments) the webhook secret isn't saved.
- **"Payment not confirmed yet" after paying**: the provider hasn't confirmed the payment yet, or the payment failed or was cancelled. Make sure the webhook URL and events are set in your provider's dashboard so late confirmations still arrive.
- **"Sorry, this is sold out."** The product's limited stock is used up. Raise or clear the limit with **Stock**.
- **Renewals aren't showing up**: check that the webhook URL, the events and the webhook secret are set, and (Razorpay) that Subscriptions is switched on.
- **"Refund failed: ..."** under an order: the provider refused or couldn't be reached. If it couldn't be reached, check your provider dashboard before trying again.
- **"Nothing is left to refund on this order."** The order is already refunded in full.
- **No GST on invoices**: the business profile needs GSTIN, legal name and address, and the product needs **GST applicable** ticked.
- **"You already have a coupon with that code."** Codes are unique in the account (ignoring case). Pick another code, or restore and edit the archived one.
