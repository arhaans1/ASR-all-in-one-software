# Payments

Client accounts take payments into **their own** Razorpay or Stripe account. ASR never holds the
money: the client's keys are checked, stored encrypted (`payment_accounts`) and used only by the
server to create a hosted checkout and to confirm payments.

## How a sale works

1. **Product** (Payments → New product): a one-time price in one currency, collected with Razorpay
   or Stripe. Optional: tags for buyers, a course or community it gives access to, a client plan it
   sells (agency's own account only), a thank-you message or redirect.
2. **Checkout page** `/pay/<productId>` (public): buyer's name, email and phone, the order bump
   tick-box and the coupon box. The server (`withService`) reads the product through
   `app.get_checkout` and `app.get_checkout_extras`.
3. **Start**: `POST /api/pay/<productId>` → `startCheckout`. The database prices the order
   (`app.price_checkout`), the server creates a payment link (Razorpay) or checkout session (Stripe)
   for that amount, then records the pending order with `app.create_checkout_order`, which prices it
   again and refuses it if the amount differs ("the price changed, please try again").
4. **Paid**: only when the provider says so: the buyer's return (`/pay/return`, which asks the
   provider) or a signed webhook (`/api/payments/webhook/<provider>/<subAccountId>`). Both call
   `app.mark_order_paid`, which is idempotent. It creates or updates the contact with the tags,
   adds a note, and the `on_order_paid` trigger grants courses and communities and starts
   "Payment received" automations.

The browser never sends a price. It only says "bump: yes or no" and a coupon code.

## Order bumps

A second product offered as a tick-box on a product's checkout ("Yes, add the workbook for ₹199").
Set it per product: Payments → Order bump.

- The bump must be another active product of **the same account** with the **same currency and
  provider** (one payment), must not sell a client plan, and two products can't be each other's
  bump. `app.check_product_bump` (a trigger) enforces this; a composite foreign key keeps it inside
  the account.
- Optional headline (shown instead of "Yes, add … for …") and description (defaults to the bump
  product's own description).
- If the bump product is archived or its currency or provider changes, it drops off the checkout.
- When ticked, the payment covers both. The order keeps the main product (`product_id`,
  `product_name`) and records `bump_product_id` and `bump_amount`; the provider shows
  "Main + Bump". On payment the buyer gets **both products' tags**, both products' courses and
  communities, and "Payment received" automations run for each product.
- Sales per product count orders of the main product (the bump revenue is inside the order amount).

## Coupons

Payments → Coupons → New coupon.

| Setting | Notes |
|---|---|
| Code | 3–30 letters, numbers, `-` or `_`. Stored in capitals, matched without case, unique per account |
| Discount | % off (1–100) or an amount off in one currency (that coupon works only on products in that currency) |
| Works on | Some products, or every product when none is ticked |
| Max uses | Counts **paid** orders. Checkouts already started when the limit is reached still complete, so a few can go over in a busy launch |
| Valid until | Through the end of that day in the account's time zone |
| Archive | Stops it working straight away; restore any time |

- The discount applies to the whole order (product plus bump). Percentages are rounded to the
  smallest unit (paise, cents).
- A coupon can't bring an order below 1 in the main unit (₹1, $1…), because both providers need an
  amount to charge. A 100% coupon is therefore refused at checkout ("That code can't be used on
  this order"). Free access is given with a course grant or a free funnel instead.
- Buyers see why a code doesn't work: not valid, expired, doesn't apply to this product, used up,
  or can't be used on this order.
- A link can fill the code in: `/pay/<productId>?coupon=LAUNCH20` (still checked on the server).
- The coupon box shows only when the account has an active coupon that could apply to the product
  (or the link carries a code).
- Orders record `subtotal`, `discount`, `coupon_id` and `coupon_code`; the contact note reads
  `Paid INR 174.40 for "Ticket" + order bump "Workbook" with coupon LAUNCH20 (43.60 off) (Razorpay pay_…)`.
- The coupons table shows uses and the total discount given.
- The quote endpoint (`POST /api/pay/<productId>/quote`) allows 20 tries per product per IP in 10
  minutes, to slow down code guessing.

## Data and access

- `coupons` is a tenant table (agency_id, sub_account_id, composite foreign key, RLS, audit and
  updated_at triggers). Payments users read coupons; people with `payments.manage` create and change
  them. Signed-out visitors have no access to the table: pricing goes through `app.price_checkout`,
  which only the server's `app_service` role can run, like `get_checkout_extras` and
  `create_checkout_order`.
- Products are written by client admins (`can_manage_sub_account`).

## Not built yet

- Subscriptions and instalments for client products
- Refunds from the app (`payments.refund` permission exists)
- GST invoices
- 100%-off coupons (would need an order that's paid without a provider)
