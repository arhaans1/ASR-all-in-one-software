# Payments

Client accounts take payments into **their own** Razorpay, Stripe, PayU, Cashfree, Instamojo or PayPal account. ASR never
holds the money: the client's keys are checked, stored encrypted (`payment_accounts`) and used only by the
server to create a hosted checkout and to confirm payments. PayU, Cashfree and Instamojo take one-time payments
only (see "PayU, Cashfree and Instamojo"); subscriptions and instalments use Razorpay, Stripe or
PayPal. PayPal can't take INR or AED (see "PayPal").

## How a sale works

1. **Product** (Payments → New product): a price in one currency, collected with Razorpay,
   Stripe, PayPal, PayU, Cashfree or Instamojo (the last three: one-time only), charged once, as a subscription or in instalments (below). Optional: tags for buyers, a course or community it gives access to, a client plan it
   sells (agency's own account only), a thank-you message or redirect.
2. **Checkout page** `/pay/<productId>` (public): buyer's name, email and phone, the order bump
   tick-box and the coupon box. The server (`withService`) reads the product through
   `app.get_checkout` and `app.get_checkout_extras`.
3. **Start**: `POST /api/pay/<productId>` → `startCheckout`. The database prices the order
   (`app.price_checkout`), the server creates the payment for the gateway's own window (see "Checkout pop-ups"), or a payment link (Razorpay) or checkout session (Stripe)
   for that amount, then records the pending order with `app.create_checkout_order`, which prices it
   again and refuses it if the amount differs ("the price changed, please try again").
4. **Paid**: only when the provider says so: the buyer's return or a signed webhook
   (`/api/payments/webhook/<provider>/<subAccountId>`). Both call `app.mark_order_paid`, which is
   idempotent. It creates or updates the contact with the tags,
   adds a note, and the `on_order_paid` trigger grants courses and communities and starts
   "Payment received" automations.

The browser never sends a price. It only says "bump: yes or no" and a coupon code.

## From a form to the checkout

A funnel's form usually sends the lead on to `/pay/<product>` on the app's address, where none of the landing
page's cookies reach (another domain). So the form's redirect carries a signed hand-off (`packages/core/src/checkout-handoff.ts`):

- **The token**: `asr_h=<contact id>.<expiry>.<HMAC>` (keyed from `APP_ENCRYPTION_KEY`, valid 6 hours). The submit
  routes (`/api/forms/<id>/submit`, `/headless`) add it only to a redirect that goes to `/pay/<uuid>`; any other link
  is left as it is. The contact id is never sent to the browser otherwise.
- **The checkout page** checks the signature and reads `app.checkout_handoff(contact, product)` (`withService`): the
  contact (only in the product's client account) and the tracking of their latest form response there in the last
  day. It prefills the buyer's name, email and phone. A forged, expired or other-account token is ignored.
- **Start** (`POST /api/pay/<product>` with `handoff`): the order keeps the funnel's tracking (UTMs, click ids,
  `fbc` / `fbp`, landing page, first referrer) with the checkout's own IP, browser, page and event id
  (`handoffTracking`). If the buyer's email (or the last ten digits of the phone) still matches, the pending order
  is linked to that contact (`app.checkout_link_contact`), and `app.mark_order_paid` keeps it instead of finding a
  contact by email. Someone else paying through a forwarded link is not linked.
- So the Purchase event (Conversions API) has the same `fbp` / `fbc` and UTMs as the Lead event from the form.

## Checkout pop-ups

One-time payments (product checkouts, order forms on pages and in pop-ups, paid bookings, upsells and downsells,
proposals, estimates, contracts and invoices, the member portal's buy page) open the gateway's own window on top of the
page the buyer is on. Their name, email and phone are already in it, so they aren't asked for them again.

| Gateway | Window | What we create | Filled in | Notes |
|---|---|---|---|---|
| **Razorpay** | Standard Checkout (`checkout.razorpay.com/v1/checkout.js`) | An order (`POST /v1/orders`, `payment.capture: automatic`) | Name, email, phone | Business name, logo, colour, description and total in the window |
| **Cashfree** | JS SDK v3, `redirectTarget: "_modal"` | An order (`POST /pg/orders`, id `asr_<order id>_<6 hex>`) and its payment session | Name, email, phone | Logo and colour come from the Cashfree dashboard. Live needs the domains whitelisted |
| **PayU** | Bolt (`jssdk.payu.in`, test `jssdk-uat.payu.in`) | Nothing: the signed fields go to the window | Name, email, phone | A transaction id works once, so another try after a failed one gets a new one (`app.order_new_ref`) |
| **Instamojo** | `js.instamojo.com/v1/checkout.js` | A payment request | Name, email, phone | |
| **PayPal** | PayPal's button (`www.paypal.com/sdk/js`) in a window of ours (`apps/web/src/lib/paypal-window.ts`), which opens PayPal's own pop-up | An order (`POST /v2/checkout/orders`, `intent: CAPTURE`) | Nothing: the buyer signs in to PayPal | Phones and apps' own browsers (Instagram, Facebook) go to PayPal's page instead and come back: its pop-up is a new tab there, which gets lost |
| **Stripe** | Embedded Checkout, in a window of ours (`stripe-window.ts`) | A Checkout Session with `ui_mode: embedded` (API version pinned to 2024-06-20) | Email. Stripe can't be given the phone and doesn't ask for it; the name on a card is typed there | Needs the **publishable key**. Without it, Stripe's hosted page as before |

There's no PhonePe or PayPal integration in the app. Subscriptions and instalments are unchanged (Razorpay's
subscription window, Stripe's page).

**Server** (`packages/core/src/payment-popups.ts`, `order-payments.ts`). `startCheckout(…, { popup: true })` prices the
order as always (bump, coupon, quantity, GST) and `startPayment` creates it at the gateway. The answer has `popup` (what
the browser needs; never a secret: PayU's salt only signs the hash) and `url` (`/api/pay/fallback/<order>`). Callers that
don't ask for `popup` (older pages, the MCP connector, anything that only wants a link) get a payment link, unchanged.
The buyer's number goes through `gatewayE164` (`phone.ts`): one country code, whatever was typed or stored.

**Browser** (`apps/web/src/lib/checkout-popup.ts`, `components/use-pay.tsx`):

- The gateway's script starts loading while the form is filled in. The window opens in the page, not in a new tab, so
  pop-up blockers don't apply.
- **Apps' own browsers** (Instagram, Facebook and others): Razorpay gets `redirect: true` and `callback_url`
  (`/api/pay/razorpay/order/<order>`), as it asks for there; a failed payment comes back to the same page.
- **In a frame on another site** the whole window goes to `/pay/order/<order>`, the payment's own page: UPI apps and
  bank pages don't open from frames.
- **Closed or failed:** they stay on the page with everything filled in, a line says what happened, and the pay button
  opens the same payment again (no second order). `/api/pay/status/<order>` is asked first, in case they paid in a UPI
  app and then closed the window. What they typed is also kept in that tab for an hour (`checkout-details.ts`,
  sessionStorage; never on the shared pages host), for payments that leave the page.
- There's no Content-Security-Policy on the app, pages or client domains that would block the scripts.

**Fallback.** When a window can't open (script blocked, failed or slower than 10 seconds, or the gateway refuses), the
browser goes to `/api/pay/fallback/<order>`, which makes the payment link once and redirects to it. If the gateway
refuses to create the window's payment at all, the checkout answers with the payment link straight away. The page also
has a "Window not working? Pay on Razorpay's page" link after a closed or failed try. The link's id is kept in
`orders.fallback_ref`; whichever of the two is paid becomes `provider_ref`, so refunds find the payment.

**Counting a payment once.** What the window tells the page is a hint. `/pay/return` checks Razorpay's signature
(`order_id|payment_id` with the key secret) and that the payment is captured for the full amount, or asks the gateway;
the webhook (`order.paid`, `payment.captured`, `payment_link.paid`, `checkout.session.completed`, Cashfree's
`PAYMENT_SUCCESS_WEBHOOK`, PayU's and Instamojo's) does the same without the buyer. All end in `app.mark_order_paid`,
which changes a pending order once, finds it by either reference, and never reopens a refunded one. A Razorpay payment
that was only authorised is captured for the full amount.

**Closed tabs.** The jobs tick asks the gateways about pending orders (`runPaymentChecks`, `app.orders_to_check`), so a
payment is counted even if the buyer closed the tab and no webhook is set up. It runs before the abandoned checkout
triggers, so a paid order isn't treated as abandoned. Abandoned checkouts, `payment_started`, Meta events, tags, access
and invoices all hang on the order as before.

**What clients change** (also on Payments → Connect Gateway → Manage → "Payment window on your page"):

- **Razorpay:** tick `order.paid` and `payment.captured` on the webhook, and keep `payment_link.paid` for links already
  sent. In live mode, add every checkout address under Business website details.
- **Stripe:** add the publishable key (`pk_…`). For Apple Pay and Google Pay on a custom domain, add it under Payment
  method domains.
- **Cashfree:** in live mode, whitelist every checkout domain (Developers → Whitelisting).
- **PayU:** ask PayU to turn on Bolt for the merchant key if buyers keep going to PayU's page.
- **Instamojo:** nothing.
- **PayPal:** nothing: its webhook is added when the account is connected.

Database (migration `1508_checkout_popups`): `orders.fallback_ref`, `orders.checked_at`, and the `app_service` functions
`order_payment_details`, `order_set_fallback`, `orders_to_check` and `order_new_ref`. Tests:
`packages/core/test/checkout-popups.test.ts`, `apps/web/test/checkout-popup.test.ts` and
`apps/e2e/tests/312-checkout-popups.spec.ts` (stand-in windows, `gateway-windows.ts`; every other spec has the scripts
blocked, so they go through the fallback). No test reaches a real gateway.

## Thank-you page and redirect

Both providers send the buyer back, and the server verifies the payment before showing the
product's thank-you message or sending them to its redirect URL (`/pay/return`, `withService`):

| Checkout | How the buyer comes back | How it's verified |
|---|---|---|
| Razorpay one-time, in its window | The page goes to `/pay/return?order=<id>&razorpay_payment_id=…&razorpay_order_id=…&razorpay_signature=…` (in apps' own browsers through `/api/pay/razorpay/order/<id>`) | HMAC-SHA256 of `order_id\|payment_id` with the client's key secret, for this order, and `GET /v1/payments/<id>` captured for the full amount; else the server asks Razorpay for the order's payments |
| Razorpay one-time, payment link (the fallback, and links sent before) | The payment link's `callback_url` (GET) → `/pay/return?order=<id>&razorpay_payment_id=…&razorpay_payment_link_id=…&razorpay_payment_link_reference_id=…&razorpay_payment_link_status=…&razorpay_signature=…` | HMAC-SHA256 of `link_id\|reference_id\|status\|payment_id` with the client's key secret, for **this order's** link and status `paid`. If the parameters are missing or don't check out, the server asks Razorpay (`GET /v1/payment_links/<id>`) instead |
| Razorpay subscription or instalments | Razorpay Checkout (`checkout.js`, opened by the checkout page with `subscription_id`, `callback_url` and `redirect: true`) posts to `/api/pay/razorpay/callback/<subscriptionId>`, which redirects (303) to `/pay/return?subscription=<id>` | HMAC-SHA256 of `payment_id\|subscription_id` with the client's key secret, the Razorpay subscription must be this one, and `GET /v1/payments/<id>` must say `captured`. Then the first charge is recorded (`subscription_charged`, idempotent with the `subscription.charged` webhook). If the script can't load, the buyer is sent to the hosted subscription page and the webhook records the charge |
| Stripe (all) | `success_url` → `/pay/return?order=<id>` or `?subscription=<id>` | The server asks Stripe for the session |
| Cashfree | The payment link's `return_url` → `/pay/return?order=<id>` | The server asks Cashfree (`GET /links/<id>`: `PAID`) |
| PayPal, on its own page | The order's `return_url` → `/pay/return?order=<id>` | The server reads the order at PayPal, checks our order id, amount and currency, and captures it |
| PayPal subscription or instalments | The subscription's `return_url` → `/pay/return?subscription=<id>` | The server asks PayPal for the subscription and its transactions |
| Instamojo | The payment request's `redirect_url` → `/pay/return?order=<id>` | The server asks Instamojo (the request is `Completed` and its payment's status is true) |
| PayU | PayU posts to `surl` / `furl` = `/api/pay/payu/return/<order>`, which redirects (303) to `/pay/return?order=<id>` | The reverse hash with the salt, for this order's txnid and `udf1`, then PayU's Verify Payment API (`verify_payment`: `success`) |

The callback is a cross-site form post with no session, so it runs with `withService`; the signature
is the proof. Failed or cancelled payments come back unsigned (see "When a payment fails").

## After paying: the next step

The provider sends the buyer back to `/pay/return`, usually on the app's address (crm.…). From there
(`packages/core/src/next-step.ts`, `withService`):

- **On the funnel's own domain.** The product's redirect (its thank-you page, a Paid VSL's watch page, a booking's next
  step) opens on the domain the buyer paid on when it's the account's, else on the page's live domain
  (`app.page_live_host`: the domain picked for its funnel (docs/FUNNELS.md "A funnel's domain"), else the page's website's domain, else one whose home page is this page or a page of the same
  funnel, else the account's oldest active site domain that isn't another website's; only published pages). No domain:
  the app's address, as before.
- **The same person.** A page of the account gets the signed contact link (`asr_c`, `contact-links.ts`, 30 days). Its
  tracker keeps it for the tab (sessionStorage, that site only), and forms and booking forms on that page and the pages
  after it open filled in (`known-contact.ts`): the name always; the email and phone only while the link is under 48
  hours old (`contactLinkFillsDetails`), asked same-origin from `/api/forms/contact-link?fill=1` (no CORS, never in the
  address). Booking forms book that same contact (`contact_token` on `/api/book`). The person is only the order's own
  contact: the one the form's hand-off linked or the one paying recorded (`app.payment_next_step`), never one found by
  a typed email, so an unpaid checkout with someone else's email shows nothing about them.
- **The same campaign.** The checkout's latest touch (utm_*, click ids) is added when the next address has none of its
  own, and Meta's `fbc` / `fbp` ride along as `asr_fbc` / `asr_fbp`: the next domain's tracker keeps them as its own
  first-party `_fbc` / `_fbp` when it has none (`carriedMetaIds`, `visitTracking`), so later Pixel and Conversions API
  events match the same person and ad. The Purchase event's dedupe is unchanged (the thank-you reference `asr_ty`
  carries the server event's id).
- Other sites only get `asr_ty`, as before. Upsell and downsell pages still open on the domain the buyer paid on.

## When a payment fails

A product can name its own "payment failed" page: **If the payment fails, send buyers to** in Payments (the product's
details), or MCP `create_product` / `update_product` `failed_url` (https; `null` for the built-in page). `/pay/return`
treats a payment as failed or cancelled when the provider says so (`razorpay_payment_link_status` not `paid`, PayU's
`furl` (`failed=1`) after its reverse hash, `payment_status` failed / cancelled); otherwise an unconfirmed payment still
says "Payment not confirmed yet". A failed payment goes to the product's page the same way as the next step (on the
funnel's domain, the buyer and campaign carried to the account's own pages), or shows the built-in "Payment didn't go
through" page with **Try again**: the product's checkout on the same address, filled in for the buyer when the order
had one (the signed hand-off, `asr_h`). A funnel's failed page is usually one of its page steps (`add_funnel_step`),
named as the product's `failed_url`.

## PayU, Cashfree and Instamojo

Three more bring-your-own gateways for India, next to Razorpay and Stripe. They take **one-time payments** everywhere
Razorpay's one-time checkout works: product checkout pages (funnels, order forms, courses and the member portal's buy
page, paid bookings), order bumps and coupons, upsells and downsells (a normal checkout, never one click), and
proposals, estimates, contracts and invoices paid online. **Subscriptions and instalments stay Razorpay / Stripe
only**: the product form only offers those two for recurring billing, `productInput` refuses another gateway with a
clear message, and the database refuses it too (`products_recurring_provider_check`, migration 0441; the
`subscriptions` provider check is unchanged).

Connect (Payments → the gateway's card → Connect): pick **Test** (the gateway's sandbox, no real money) or **Live**,
paste the keys, then **Check and save**. The keys are checked with the gateway on the matching host before they're
saved encrypted; the mode is stored in `payment_accounts.test_mode` and decides the hosts for every later call. The
card shows the webhook URL, `/api/payments/webhook/<payu|cashfree|instamojo>/<subAccountId>`.

| | Keys (where to find them) | Webhook | Test hosts / live hosts |
|---|---|---|---|
| **Cashfree** | Dashboard → Developers → API keys (Payment Gateway): **App ID** and **Secret key**. Test keys start `TEST…` / `cfsk_ma_test_…`; a test key in Live mode (or the other way round) is refused | Sent with every payment link (`link_meta.notify_url`, https only), so nothing to set up for payments. For refunds made in Cashfree's dashboard, add the URL under Developers → Webhooks. Signed with the secret key: `x-webhook-signature` = base64 HMAC-SHA256 of `x-webhook-timestamp` + raw body, refused when older than 5 minutes | `sandbox.cashfree.com/pg` / `api.cashfree.com/pg`, `x-api-version: 2023-08-01` |
| **Instamojo** | Dashboard → API & Plugins: **Client ID**, **Client secret** and **Private salt** (required) | Sent with every payment request (`webhook`, https only). A form post whose `mac` is the hex HMAC-SHA1 (private salt) of the other fields' values sorted by name, ignoring case, joined with `\|`. Refunds made in Instamojo's dashboard aren't seen: refund from Transactions | `test.instamojo.com` / `api.instamojo.com` (OAuth client credentials; the token is kept for its lifetime less a minute) |
| **PayU** | Dashboard → Developers (or Payment Gateway → Key & Salt): **Merchant key** and **Salt** | Optional: Dashboard → Webhooks, successful payments, this URL. PayU posts the same fields as its return (form or JSON); the reverse hash with the salt is checked | Browser form to `test.payu.in/_payment` / `secure.payu.in/_payment`; API `test.payu.in` / `info.payu.in` `/merchant/postservice.php?form=2` |

How each one runs (`packages/core/src/payment-gateways.ts`, reached through `createCheckout`, `checkPaid`,
`createRefund`, `verifyCredentials` and `parseWebhook` in `payment-providers.ts`):

How each one opens on our page is in "Checkout pop-ups"; these are their payment pages, still the fallback:

- **Cashfree**: a payment link (`POST /links`): `link_id` = our order id without dashes (the order's `provider_ref`),
  the amount in rupees, `link_notify` off (we send our own emails), and the buyer's phone, which Cashfree requires: the
  checkout asks for it and the server refuses an empty one ("Enter your phone number."). Paid = `link_status` `PAID`;
  the payment id we keep is the Cashfree order behind the link (`GET /links/<id>/orders`, the `PAID` one), because
  refunds go to it (`POST /orders/<order>/refunds`, amount in rupees, `refund_id` = our refund id without dashes).
  Webhooks: `PAYMENT_LINK_EVENT` with `link_status` `PAID` → paid; `REFUND_STATUS_WEBHOOK` `SUCCESS` / `CANCELLED` /
  `FAILED` → a refund (matched by the order id). The key check asks for a link that can't exist: "not found" means the
  keys work, 401 / 403 means they don't.
- **Instamojo**: a payment request (`POST /v2/payment_requests/`, INR only, `purpose` up to 30 characters,
  `allow_repeated_payments`, `send_email` and `send_sms` off); the order's `provider_ref` is its id and the buyer goes
  to its `longurl`. Paid = the request is `Completed` and one of its payments has status true (its id is the payment
  id). Refunds: `POST /v2/payments/<id>/refund/` (`type` RFD, our refund id as `transaction_id`). The key check is the
  token request.
- **PayU** needs a browser form post, not an API call. The checkout's answer is our own page,
  `/api/pay/payu/start/<order>` (public, found by the order's random id; `app.pending_order_payer` only answers for a
  pending PayU order made in the last day), which posts the signed form straight on to PayU: `key`, `txnid` (our order
  id as a base-36 number, at most 25 characters; the order's `provider_ref`), `amount` (rupees, `x.xx`),
  `productinfo`, `firstname`, `email`, `phone` (required), `surl` = `furl` = `/api/pay/payu/return/<order>`,
  `udf1` = our order id, and `hash` = sha512(`key|txnid|amount|productinfo|firstname|email|udf1|udf2|udf3|udf4|udf5||||||SALT`).
  PayU posts the result to the return route, which checks the reverse hash
  (sha512(`[additional_charges|]SALT|status||||||udf5|udf4|udf3|udf2|udf1|email|firstname|productinfo|amount|txnid|key`))
  for this order, then confirms with Verify Payment (`command=verify_payment`, `var1=txnid`,
  `hash=sha512(key|command|var1|SALT)`) before `mark_order_paid`; the buyer then lands on `/pay/return`, which asks
  PayU again. Refunds: `cancel_refund_transaction` (`var1` = mihpayid, `var2` = a token from our refund id, `var3` =
  rupees). The key check is a `verify_payment` for a made-up txnid: a "transactions fetched" answer means the keys
  work; an invalid hash or key means they don't.
- PayU and Instamojo take INR only (the product form refuses another currency). Cashfree sends the product's currency.
- Proposals, estimates, contracts and invoices paid online use Razorpay, else Stripe, else PayU, Cashfree or
  Instamojo, else PayPal (the first connected that takes the document's currency); recurring estimates and contracts need
  Razorpay, Stripe or PayPal (`app.document_checkout`, migrations 0442 and 1538).
- The MCP connector: `connect_payment_gateway` takes `provider` payu / cashfree / instamojo with `mode` test or live
  (`key_id`, `key_secret`, and Instamojo's private salt as `webhook_secret`); `get_payment_gateway_status` lists all
  six. `create_product` / `update_product` accept the new providers (one-time only).
- Tests: `packages/core/test/payment-gateways.test.ts` (request shapes, sandbox vs live hosts, paid / unpaid, refunds,
  signatures and hashes), `packages/core/test/payments-gateways.test.ts` (connect, checkout, webhook, refund and the
  PayU return against the database), `apps/e2e/tests/163-payment-gateways.spec.ts` (the mock gateways in
  `apps/e2e/servers/mocks.ts`). All fetch is mocked; no test reaches a real gateway.

## PayPal

`packages/core/src/paypal.ts` (the client: plain fetch, no SDK) and `paypal-events.ts` (webhooks, subscriptions). Each
client account connects its own PayPal **Business** account with a REST app's Client ID and Secret, in Test (sandbox) or
Live. Tests: `packages/core/test/paypal.test.ts`, `apps/e2e/tests/312-checkout-popups.spec.ts`.

**Currencies.** Of the app's currencies PayPal takes USD, EUR, GBP, SGD and AUD. **INR and AED aren't on
[PayPal's list](https://developer.paypal.com/reference/currency-codes)**, for one-time payments or subscriptions.
Nothing is converted. `PAYPAL_CURRENCIES` in `paypal.ts` and `app.gateway_takes` / `products_paypal_currency_check`
(migration 1538) hold the same list: change both together. So:

- The product form lists PayPal for the currencies it takes, connected or not, and never for INR or AED
  (`gatewayOptions` in `payments/gateway-choices.tsx`). The server, the MCP tools and the database refuse them too.
- PayPal is never picked by itself for a product, funnel or document in those currencies, and is last in the default
  order, so connecting it moves nothing that's already on another gateway.
- A funnel priced in INR with only PayPal connected says so (`funnelGatewayWarning`).
- An INR invoice shows no Pay button when only PayPal is connected. Documents have a **Currency** (INR by default).

**Connecting.** Save checks the keys (`/v1/oauth2/token`) at the chosen mode's host, then adds the webhook to their PayPal
app (or finds it). Its id is kept, encrypted, as the account's webhook secret. If PayPal refuses the webhook the account
is still connected for one-time payments, and the card says what to do; subscriptions need the webhook.

**One-time payments.**

- The server makes the order with the exact total (bump, coupon, quantity, GST) and our order id as `custom_id`. The
  same PayPal order serves the window and the page, so a buyer can't pay twice by switching. One that lapsed (PayPal
  keeps an unapproved order three hours) or was voided is replaced (`app.order_new_ref`).
- The browser never captures. Once the buyer approves, `confirmOrder` reads the order from PayPal, checks `custom_id`,
  amount and currency, and only then captures it, with an idempotency key. The status address, the return page, the webhook
  and the jobs tick all go through it; `app.mark_order_paid` counts one payment once.
- Declined: the buyer picks another way to pay in the same window. A payment PayPal still reviews isn't paid: the return
  page says so and refreshes, and the webhook or the tick finishes it.

**Webhooks** (`/api/payments/webhook/paypal/<subAccountId>`) are checked with PayPal (`verify-webhook-signature`) for that
account's webhook id (`app.payment_webhook_account`). They are only a nudge: what's recorded is what PayPal's API then
says. A webhook that can't be checked gets a 400, so PayPal sends it again.

**Subscriptions and instalments.**

- A plan is made once per product and price (`products` keep it) and the buyer approves on PayPal's page. Instalments end
  by themselves (`total_cycles`); a free trial starts the plan later (`start_time`). An estimate's one-time lines are
  added to the first payment.
- Each charge is one order, by PayPal's transaction id, when its amount and currency match.
- A failed renewal makes it **past due** and pauses access, as with the other gateways. The pay link charges what's owed
  (`payPayPalDue`), restarts a suspended subscription and gives access back. PayPal suspends after three failed tries.
- Pause and resume suspend and activate it at PayPal.
- PayPal can only cancel at once. "At the end of the period" cancels there straight away and keeps access until the paid
  period is over; the tick then ends it (`endPayPalCancelled`, `app.end_paypal_cancelled`). A buyer who cancels in their
  PayPal account is treated the same.
- **Not offered: changing the plan** of a running subscription, because the buyer has to approve it at PayPal again.

**Refunds**, full or partial, go back on the capture or, for a renewal, the sale. Ones made at PayPal are recorded from
the webhook, once.

### Adding a gateway

1. Add its key to `ProviderKey` / `PROVIDER_KEYS` (`packages/core/src/payment-provider-base.ts`) and a label to
   `PAYMENT_PROVIDERS`; if it can't do subscriptions, leave it out of `RECURRING_PROVIDERS`.
2. Write its client next to the others (a section in `payment-gateways.ts`, or its own file for a big one): checkout,
   paid check, refund, key check and webhook parsing, with every host in one constant per mode. Dispatch to it from the
   five functions in `payment-providers.ts`; nothing else in the app talks to a gateway.
3. Its input in `paymentAccountInput` (field checks, `mode` if its sandbox is on other hosts, which webhook secret it
   uses), its card on Payments → Connect Gateway (`GATEWAY_SETUP` in `payments/gateway-setup.ts`, its official logo in `public/brand/gateways/` and `gateway-logo.tsx`) and the Connect action, and the MCP tool's `NEEDS_KEY_ID`.
4. A migration adding it to `payment_accounts_provider_check` and `products_provider_check` (and the Drizzle checks).
5. Tests with mocked fetch, and a mock host in `apps/e2e/servers/mocks.ts` + `fetch-preload.mjs`.

### Platform-collected payments (later)

Today every gateway is the client's own account. A later "ASR collects for you" option (ASR's own merchant account,
paid out to the client) plugs in at the same place: a collector is one more `ProviderKey` whose credentials come from
the platform's environment instead of `payment_accounts`, resolved where `gatewayCredentials`
(`packages/core/src/gateway-credentials.ts`) builds them; checkout, webhooks, `mark_order_paid` and refunds stay as
they are. It also needs payouts and a ledger, which don't exist yet.

## Editing a product

On the Products tab, a product row's **Settings** › **Edit details** (`row-dialogs.tsx`, `updateProductDetailsAction`,
`updateProductDetails` in `packages/core/src/payments.ts`) changes what the buyer sees and pays: name, description,
price, currency, gateway (**Collect with**: Razorpay and Stripe always, the others once connected, and the product's
own; subscriptions and instalments stay on Razorpay or Stripe), buyer tags, thank-you message and redirect. Billing,
access, offers, GST and stock keep their own items in the same menu. Saved as the person (RLS: `payments.manage`) and checked
by the same rules as a new product (`productInput`: the gateway takes the currency, GST stays INR only).

- Past orders keep what they paid. A new price on a subscription or instalments product is for new buyers: running
  subscriptions keep their plan, and `app.check_product_billing` clears the cached Razorpay plan so the next checkout
  makes one at the new price.
- A product linked as an order bump, upsell, downsell or payment option (either way) can't change currency or gateway
  while linked, because those must match; the dialog says which product to unlink first.
- The MCP tool `update_product` changes the same fields and more; it is unchanged.

## Order bumps

A second product offered as a tick-box on a product's checkout ("Yes, add the workbook for ₹199").
Set it per product: Payments → the product's Settings menu → Order bump.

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

## Upsells and downsells

Offers shown **after** a one-time product is paid, before its thank-you page (Payments → Settings → Upsell on
the product). The upsell first; if the buyer says no, the downsell; then the product's thank-you
message or redirect.

- Both are other **one-time** products of the same account with the **same currency and provider**,
  not a client plan, and not the same product twice (`app.check_product_offers`, a trigger; composite
  foreign keys keep them inside the account). A downsell needs an upsell. Offers follow one-time
  products only, and not purchases made from the member portal.
- `/pay/return` confirms the main payment as before, then sends the buyer to
  `/pay/offer/<token>`, where the token is the paid order id and the step, signed with
  `APP_ENCRYPTION_KEY` (`offerToken`). An offer can be taken for two hours after the payment.
  "No thanks" goes to the downsell or to `/pay/return?order=<main>&offers=done` (the thank-you).
- **Yes** posts to `/api/pay/offer/<token>` (`acceptOffer`, `withService`):
  - **Stripe**: when an upsell or downsell follows, the main checkout keeps the card
    (`setup_future_usage=off_session`, Stripe says so on its page). Yes creates a payment intent on
    that card, records the pending order (`app.create_offer_order`), then confirms it off-session.
    Succeeded: the order is marked paid right away (`mark_order_paid`). If the card needs the buyer
    (3-D Secure) or is declined, a normal Stripe checkout opens instead.
  - **Razorpay** (no saved cards): its window opens with the buyer's name, email and phone filled
    in; it comes back to `/pay/return` like any order.
  - The offer's order has `parent_order_id` and `offer_step`; there is one per main order and step
    (a unique key), the database prices it again, and it copies the buyer and their tracking from the
    main order. Saying yes again while it's pending reuses the open checkout; once paid it can't be
    bought twice (Stripe calls also carry idempotency keys).
- A paid offer is a normal paid order: tags, course, community, "Payment received" automations, GST
  invoice, refunds and revenue all work as for any order. After it, the buyer lands on the main
  product's thank-you page.

## Limited stock

Sell a product a set number of times, like seats in a cohort or limited copies (GHL product inventory).

- Set **Limited stock** when creating the product, or later with **Stock** on its row. Leave it empty for unlimited.
- Tick **Show "Only N left"** to show what's left on the checkout page.
- What counts as sold:
  - paid one-time orders of the product, whether as the main product, an order bump, an upsell or a downsell;
  - subscriptions and instalment plans of it that were charged or started a free trial.
- Refunded orders free their place again. A checkout that was started but not paid holds nothing.
- When nothing is left:
  - the checkout page says "Sold out" and has no pay button, and new checkouts or subscriptions are refused;
  - an order bump that's sold out isn't offered;
  - an upsell or downsell that's sold out is skipped, unless the buyer already has an order for it.
- Raising the limit, or clearing it, reopens sales. Payments shows "N of M left" or "Sold out" under the price, and the
  Stock dialog shows how many have been sold.
- Like coupon limits, only paid orders count. Checkouts already started when the last one sells still complete, so a
  busy launch can go a little over.
- Data: `products.stock_limit` (1 to 1,000,000; null means unlimited) and `products.show_stock_left`.
  - `app.product_sold` and `app.product_left` are internal; `app.product_stock` is server only (withService).
  - `create_checkout_order` and `create_subscription_checkout` refuse a sold-out product, `get_checkout_extras` drops
    a sold-out bump, and `get_offer` skips a sold-out offer.
  - MCP: `stock_limit` and `show_stock_left` on `create_product` / `update_product`.

## Quantity

For products people buy several of (jars, tickets, seats for a team; GHL's order form quantity): the buyer picks how many.

- On a one-time product's row, **Stock** → **Most a buyer can choose per order** (2 to 100; empty means one each).
  Subscriptions and instalment plans always sell one.
- The checkout shows a − / + picker. The price, GST and a percentage coupon are worked out on the total
  (price × quantity); a fixed coupon comes off once. The order bump is still one.
- With limited stock the picker stops at what's left, and the server refuses more than is left ("Sorry, only N left.")
  or more than the product allows, before the payment link is made.
- The order keeps `quantity`; its amount is the total. Payments shows "× N" on Orders, the invoice line reads
  "Name × N", and limited stock counts each order's quantity.
- Data: `products.quantity_max` (null, or 2-100 on one-time products) and `orders.quantity` (1-100, default 1).
  - `app.price_checkout` and `app.create_checkout_order` take the quantity; `app.product_quantity_max` is server only
    (withService).
  - MCP: `quantity_max` on `create_product` / `update_product`; `list_orders` rows carry `quantity`.

## Payment options

Let buyers pick how to pay on one checkout, e.g. "Pay in full ₹9,999" or "3 monthly payments of ₹3,499" (GHL's price
options).

- Each choice is a product of its own (create the instalment plan, subscription or deposit product first). Open
  **Payment options** on the main product's row and pick up to 3 other products in the same currency, in order. The
  main product is always the first choice. Labels are optional; empty shows the product's name.
- The checkout (/pay/<main>) lists the choices above the price, each with its price (trial included). Picking one opens
  that product's checkout at /pay/<choice>?from=<main>, so the list stays and the link's other parameters (coupon,
  back, UTM) come along. Each choice then prices, charges, invoices and gives access exactly as its own checkout does.
- A choice that gets archived (or changes currency) is left out. With only one left, no choices show. A choice's own
  link without `?from` is a plain checkout. Payments shows "Payment options: …" under the main product's price.
- Changing them needs `payments.manage`, like the rest of a product.
- Data: `products.payment_options` (jsonb `{ label, options: [{ productId, label }] }`, at most 4 KB).
  - `app.checkout_payment_options(main, current)` is server only (withService). It returns the choices only when the
    page's product is one of them and there's more than one.
  - MCP: `get_payment_options` (what's saved and the choices as buyers see them) and `set_payment_options` (an empty
    `options` list removes them). `list_products` includes `paymentOptions`.

## Coupons

Payments → Coupons → New coupon.

| Setting | Notes |
|---|---|
| Code | 3–30 letters, numbers, `-` or `_`. Stored in capitals, matched without case, unique per account |
| Discount | % off (1–100) or an amount off in one currency (that coupon works only on products in that currency) |
| Works on | Some products, or every product when none is ticked |
| Max uses | Counts **paid** orders. Checkouts already started when the limit is reached still complete, so a few can go over in a busy launch |
| Once per customer | `once_per_customer`: one paid order per buyer email (any case). `app.coupon_used_by` refuses it in `startCheckout` before the provider is asked, and `create_checkout_order` checks again ("You've already used that code."). Refunded orders don't count |
| Starts on | `starts_at`, from the start of that day in the account's time zone. Before it, `price_checkout` refuses the code ("That code isn't active yet.") and `get_checkout_extras` doesn't count it for the coupon box; the table shows **Scheduled** |
| Valid until | Through the end of that day in the account's time zone |
| Edit | The row's **Edit** (`updateCoupon`, `coupon-fields.tsx` shared with New coupon) changes every setting, code included. Paid orders keep the discount they recorded; new checkouts use the new terms |
| Archive | Stops it working straight away; restore any time |

- A coupon with no products ticked discounts the whole order (product plus bump). A coupon tied to
  products discounts only those products' lines: a code for the course takes nothing off the bump,
  and a code for the bump product works on the main checkout once the bump is ticked (unticked, the
  buyer is told "That code is for the add-on: tick it to use the code."). An amount off is capped at
  the lines it applies to. Percentages are rounded to the smallest unit (paise, cents).
- With GST, the discount comes off the lines it applies to, so each product's tax is worked out on
  its own discounted price (a whole-order coupon is shared across the lines by their prices).
- **Free orders.** A coupon that takes the whole order off (100%, or an amount that covers it) makes
  it free. The button reads "Get it free". The order is recorded with amount 0 and completed straight
  away without the provider (`app.complete_free_order`, which only completes a pending order of 0
  made this way, `provider_ref` `free_<order id>`, payment id `free`). Everything a paid order does
  then happens: contact, tags, course access, automations, the thank-you page. It counts as a use of
  the coupon. Free orders get no GST invoice, and "Issue invoice" does nothing for them. One-time
  products only (subscriptions don't take coupons).
- A coupon can't leave less than 1 in the main unit (₹1, $1…) to pay, because both providers need an
  amount to charge: that's refused at checkout ("That code can't be used on this order").
- Buyers see why a code doesn't work: not valid, expired, doesn't apply to this product, used up,
  or can't be used on this order.
- A link can fill the code in: `/pay/<productId>?coupon=LAUNCH20` (still checked on the server).
- The coupon box shows only when the account has an active coupon that could apply to the product
  or its bump (or the link carries a code).
- Orders record `subtotal`, `discount`, `coupon_id` and `coupon_code`; the contact note reads
  `Paid INR 174.40 for "Ticket" + order bump "Workbook" with coupon LAUNCH20 (43.60 off) (Razorpay pay_…)`.
- The coupons table shows uses and the total discount given.
- The quote endpoint (`POST /api/pay/<productId>/quote`) allows 20 tries per product per IP in 10
  minutes, to slow down code guessing.

## Refunds

Payments → Transactions → **Details** on a paid order → **Refund**. Only people with the `payments.refund`
permission see it (account owners and admins, agency owners, admins and managers by default; it's
a sensitive key, so custom roles get it only when it's ticked).

- **Amount:** empty refunds everything not refunded yet; otherwise any amount up to that (partial
  refunds, several times if needed). One refund of an order at a time.
- **Reason** (optional) goes in the contact note and the provider's notes.
- **Remove access** (full refunds only; ticked by default in the app, untick to keep access; MCP `refund_order`'s
  `revoke_access` stays off unless asked): takes away the course and community access the order's product (and order
  bump) gave **through a payment**. Access added by hand or by an automation stays. On a partial refund the database
  clears it (`app.check_refund`), so nothing is removed.
- The money goes back with the client's own gateway (Razorpay, Stripe, PayU, Cashfree, Instamojo or PayPal), to how the buyer
  paid; providers say 5–7 working days. Razorpay refunds at normal speed (instant refunds cost extra there).

How it runs:

1. The click inserts a `refunds` row (status `pending`) through row-level security: the policy
   checks `app.can(sub_account_id, 'payments.refund')`, and the `check_refund` trigger checks the
   order is paid, the amount is within what's left and no other refund is on its way.
2. The server (`withService`) claims it once (`app.refund_claim` → `processing`), sends it to the
   provider outside any transaction with our refund id in the notes (Razorpay) or metadata and
   idempotency key (Stripe), then saves the answer (`app.refund_finish`). If the order has no
   payment id yet, it's looked up from the payment link or checkout session first.
3. A refund that went through (`app.apply_refund`): adds to `orders.refunded_amount`; when the whole
   amount is back the order becomes `refunded`, "Payment refunded in full" automations start (for
   the product and the bump) and, if asked, access is removed. The contact gets a note, for example
   `Refunded INR 500.00 of "Yoga course": Missed the first week [rfnd_…]`.

If the provider refuses, the error is shown and nothing is counted. If it can't be reached, the
refund is marked failed with "check your dashboard before trying again"; when the provider's
webhook later says it went through, the webhook corrects it.

**Refunds made in the provider's dashboard** arrive through the same webhook URL as payments
(Razorpay: `refund.processed`, `refund.failed`; Stripe: `refund.updated`, `refund.failed`,
`charge.refund.updated`). They're matched to the order by its payment id and recorded with source
`provider` (no access is removed for those; use a "Payment refunded in full" automation if
needed). A later "failed" event takes a counted refund back off the order (access that was removed
isn't given back automatically; the note says so). The Payments page lists which events to enable.

Revenue on the Payments page subtracts refunds. Fully refunded orders no longer count towards a
coupon's uses.

## Subscriptions and instalments

Payments → New product → **Billing**:

| Billing | What the buyer pays |
|---|---|
| One-time payment | The price, once (the default) |
| Subscription | The price every 1–12 weeks or months, or every year, until cancelled ("₹999 / month") |
| Instalments | The price every period, 2–60 times ("6 payments of ₹5,000 every month") |

The price is per charge. The buyer pays the first charge on the checkout and sets up the card or
UPI/card mandate with the provider; the provider charges the rest automatically.

- **Webhooks are required.** Renewals are only confirmed by the provider's signed webhook, so a
  recurring product can't be bought until the account's webhook secret is saved (the checkout says
  it isn't available, and Products shows one line linking to its Connect Gateway card). Events to enable:
  - Razorpay: `subscription.authenticated` (free trials), `subscription.activated`,
    `subscription.charged`, `subscription.pending`, `subscription.halted`, `subscription.cancelled`,
    `subscription.completed` (Razorpay Subscriptions must be switched on in the client's Razorpay
    account).
  - Stripe: `invoice.paid`, `invoice.payment_failed`, `customer.subscription.created` (free
    trials), `customer.subscription.updated`, `customer.subscription.deleted`.
- **Every charge is a paid order** (`orders.subscription_id`, `subscription_seq` = 1, 2, 3…), recorded
  once per charge (Razorpay payment id / Stripe invoice id). So buyers get the product's tags, a
  contact note (`Paid INR 999.00 for "Membership" (payment 2 of 6) …`), the course and community
  (granted again on each charge), revenue counts it, and any charge can be refunded like an order.
- **Automations:** the first charge starts "Payment received". Later charges start "Subscription or
  instalment renewed". "Subscription payment failed" starts when a renewal fails (the provider
  retries it). "Subscription ended" starts when it's cancelled (by the account, the buyer at the
  provider, or the provider after failed retries) or when every instalment is paid.
- **Ending:** a cancelled subscription, or instalments that stop early, take away the course and
  community access the product gave through a payment (untick "Remove … access" to keep it). Paying
  every instalment keeps the access. Access stays while another live subscription to the same
  product exists.
- **Cancel** (Payments → Subscriptions and instalments → Cancel, needs `payments.manage`): at the end
  of the paid period (default) or straight away. The request is recorded through
  `app.request_subscription_cancel` (checks `app.can(…, 'payments.manage')`), then the server sends
  it with the client's keys (`subscription_cancel_claim` → provider → `subscription_cancel_result`).
  Payments already made aren't refunded automatically.
- **The buyer cancels** from the member portal (`/learn/<id>/account`, "My account" on the
  courses and community pages): it lists their subscriptions and instalment plans, with the next
  charge date. "Cancel subscription" ends it **at the end of the paid period** (access stays until
  then, then it's removed as above). It goes through `app.student_cancel_subscription`
  (app_service, after checking the student session; adds a contact note) and the same
  claim/provider/result steps as an admin cancel. Instalment plans can't be stopped by the buyer.
- **Free trials** (subscriptions only): "Free trial (days)", 1–365, on the product. The checkout says
  "Start your 7-day free trial" and that nothing is charged today. The buyer sets up the card or
  mandate and pays nothing; the provider makes the first charge when the trial ends:
  - Razorpay: the subscription gets `start_at` = now + the trial. Checkout checks the card or
    mandate with a small amount Razorpay refunds, and the subscription is `authenticated` until
    `start_at`.
  - Stripe: `subscription_data[trial_period_days]`. The session completes with
    `no_payment_required`, the subscription is `trialing`, and a $0 invoice is ignored.

  When the checkout finishes (the Razorpay callback, the Stripe return, or the
  `subscription.authenticated` / `customer.subscription.created` webhook),
  `app.subscription_trial_started` does the following, idempotently:
  - creates the contact (product tags + `trial`);
  - gives the course and community straight away;
  - sets the subscription active, with `trial_ends_at` = the first charge date;
  - adds a contact note;
  - starts "Free trial started" automations.

  The first charge after the trial is payment 1, so it starts "Payment received". If the trial ends
  without a payment (the first charge fails and the provider gives up, or the subscription is
  cancelled), the access goes even when "Remove … access" is unticked.
  - One trial per buyer per product: an email that already had a subscription to it gets none
    (`app.product_trial_days`).
  - The buyer's "My account" shows "Free trial until …".
  - Cancelling in a trial ends it at the trial's end. Razorpay can't cancel "at cycle end" before
    the first charge, so a Razorpay trial is cancelled straight away (no charge is ever made).
- **Plan changes:** subscription products with the same **plan group** (set when creating the
  product, or "Plan group" on its row) and the same provider and currency can be switched between.
  - Who: the buyer from My account ("Change plan"), or someone with `payments.manage` from
    Subscriptions → "Change plan".
  - A plan that costs more per day is an **upgrade** and switches now; the provider charges the
    difference for the rest of the period:
    - Razorpay: `PATCH /v1/subscriptions/:id` with the new plan and `schedule_change_at=now`.
    - Stripe: a new price, then `items[0][price]` with `proration_behavior=always_invoice`. The
      proration invoice arrives as a charge, which becomes an order.
  - A cheaper plan is a **downgrade** and starts at the next renewal:
    - Razorpay: `schedule_change_at=cycle_end`.
    - Stripe: the price changes with `proration_behavior=none`.
    - The app switches the subscription just before it records the next charge
      (`app.apply_due_plan_change`), so that order is already for the new plan.
  - Switching moves access: the old plan's course and community go (unless the new plan has them
    or another live subscription does), the new plan's come.
  - Starts "Subscription plan changed" automations for the new plan, and adds contact notes.
  - Steps: `request_plan_change` (checks `payments.manage`) or `student_change_plan` (app_service,
    after the student session), then `plan_change_claim` → provider → `plan_change_result`.
  - Not allowed: instalments, during a free trial, while cancelling, or with another change pending.
  - Razorpay can't change plans on subscriptions paid by UPI or a bank mandate. Its error is shown
    with the advice to cancel and subscribe to the new plan.
- **Pausing** (GoHighLevel's "Pause subscription"): Payments → Subscriptions → **Pause** on an active
  subscription stops its charges until **Resume**. The status stays active, so the buyer keeps the
  course and community; `paused_at` says it's paused.
  - Razorpay: `POST /v1/subscriptions/:id/pause` with `pause_at=now`, and `/resume` with `resume_at=now`.
  - Stripe: `pause_collection[behavior]=void` (invoices while paused are voided), and an empty
    `pause_collection` to resume.
  - Nothing is charged for the paused time, and the next date isn't shown while paused. The buyer's
    My account says "Paused since …".
  - Paused subscriptions aren't in MRR, renewals or expected revenue. The Revenue report lists them under
    "Stopped, paused and failing" with the MRR on hold.
  - MCP: `pause_subscription` (`paused: true` pauses, `false` resumes), the same request and gateway call.
  - A pause or resume done at the provider (Razorpay dashboard, Stripe "Pause payment collection")
    arrives by webhook (`subscription.paused` / `subscription.resumed`; Stripe's
    `customer.subscription.updated` with `pause_collection`), and both add a contact note.
  - Steps: `request_subscription_pause` (checks `payments.manage`), then `subscription_pause_claim` →
    provider → `subscription_pause_result`; webhooks use `subscription_paused`.
  - Not allowed: instalments, during a free trial, while cancelling or with a plan change pending. A
    paused subscription can't change plan until it's resumed. If the provider refuses (Razorpay can't
    pause some UPI AutoPay mandates), its reason is shown and nothing changes.
- **Setup help:** choosing Subscription or Instalments on a new product shows step-by-step setup
  for Razorpay (switch on Subscriptions, webhook URL, the events to tick) and Stripe, with copy
  buttons.
- No order bump and no coupons on recurring products, and they can't be another product's bump
  (`app.check_product_billing`). They can sell a client plan: see docs/HIERARCHY.md "SaaS mode".

How each provider runs it:

- **Razorpay** needs a plan per price: the first checkout creates one (`POST /v1/plans`) and saves it
  on the product (`razorpay_plan_id`); changing the price or interval makes a new one. Each checkout
  creates a subscription (`POST /v1/subscriptions`, our id in `notes.subscription_id`) and opens
  Razorpay Checkout for it. Razorpay has no "until cancelled": subscriptions ask for about ten years
  of charges (120 monthly, 520 weekly, 10 yearly), after which Razorpay completes them. The signed
  Checkout callback records the first charge and sends the buyer to the thank-you page or redirect
  (above); `subscription.charged` records every charge too.
- **Stripe**: a Checkout Session in `subscription` mode with the price and interval, our id in the
  subscription's metadata. The buyer returns to `/pay/return?subscription=<id>`, which asks Stripe
  and records the first charge; `invoice.paid` records the rest. Stripe has no instalment count, so
  after the last instalment the server sets `cancel_at_period_end` on the Stripe subscription.

## When a recurring payment fails

Arhaan's rule, for client products (courses, communities and memberships sold on subscriptions or instalments): when an
instalment or a renewal fails, the access it gave is **paused** until the buyer pays, the buyer is emailed a link to pay,
and the access comes back by itself once the payment goes through. (Agency SaaS plans and ASR's billing of agencies
have their own rule: docs/HIERARCHY.md "SaaS mode" and "Agency billing" above.)

- **What counts as a failure:** Razorpay `subscription.pending` (a charge failed; Razorpay retries it) and Stripe
  `invoice.payment_failed`. Each failed charge is recorded once in `subscription_payment_failures` (Razorpay:
  `pending:<subscription>:<payments made>`; Stripe: the invoice id), with the amount, the provider's reason and the
  provider's own page for paying it (Stripe's hosted invoice, Razorpay's subscription link), kept on the subscription as
  `pay_url`. Then the subscription goes past due (`app.subscription_payment_failed`, app_service, after the verified
  webhook). Razorpay's and Stripe's "paused" events are never failures (see Pausing above).
- **Pausing access:** when a subscription goes from active to past due, the trigger `subscription_access_on_status`
  takes away the course enrollment and community membership its product gave through the purchase
  (`source = 'payment'`), marks them with `paused_subscription_id`, sets the subscription's `access_paused_at`, and adds
  a contact note. Access given by hand, by an automation or a bundle isn't touched. It isn't paused when another active
  subscription of the same contact to the same product still pays for it, or when the seller paused the subscription
  (`paused_at`: no charges are due then).
- **Restoring it:** when the subscription is active (or completed) again, which a successful retry, a payment through
  the link or the provider's next charge does, every row marked with it is given back, `access_paused_at` is cleared,
  its open failures are marked paid (`resolved_at`) and a note says so.
- **If it ends unpaid** (Razorpay stops retrying and halts it, Stripe cancels it, or it's cancelled by hand): the markers
  are cleared and the access stays removed; the failure stays "Unpaid".
- **The email:** the jobs tick (`runPaymentFailureEmails`, like the invoice emails) sends the buyer one email per
  failure from the account's own email, saved in their conversation: what failed, the amount, and a **Pay now** button
  (`/pay/retry/<token>`, signed like invoice links). Only while the subscription is still past due, the buyer has an
  email and the failure is under 7 days old. Steps: `app.payment_failure_emails_due`, `app.payment_failure_mark_emailed`
  (app_service; marked before sending, so it's sent once).
- **The Pay now link** (`app.subscription_retry_target`, app_service, after checking the signature) redirects to the
  provider's page when the subscription is still past due and the page is on razorpay.com, rzp.io or stripe.com. If it's
  paid already it says "Your payments are up to date"; with no provider page it asks the buyer to contact the business.
  The buyer's portal (My account) shows **Payment failed — Pay now** with the same link.
- **Where it shows:** the contact's Payments card ("Access paused" on the subscription, and each failed payment with its
  date, product, amount and **Paid later** or **Unpaid**), and Payments → Subscriptions ("Access paused").
- **Sending the link again:** MCP `send_payment_retry_link` (needs `payments.manage`; `app.request_payment_retry_email`
  clears `emailed_at` so the tick sends it within a minute). `list_payment_failures` lists them.
- Automations still get "Subscription payment failed" (`set_subscription_state`), for extra reminders.

## Tabs

The Payments page (`/s/<id>/payments`) has four tabs (`payments-tabs.tsx`, the shared `LinkTabs`):

- **Products** (`/payments`): products, coupons, and subscriptions and instalments. No gateway setup per product: people who
  add products see at most one slim line (`data-no-gateway`) linking to Connect Gateway, the first that applies of: no gateway
  connected; an active product's gateway isn't connected; a subscription or instalment product's gateway has no webhook
  secret (the last two link to that gateway's card; without `settings.edit` it asks them to go to an admin).
- **Transactions** (`/payments/transactions`): below.
- **Analytics** (`/payments/revenue`, the address kept): the revenue report below.
- **Connect Gateway** (`/payments/gateways`): a responsive card grid (1 column on phones, 2 from `sm`, 3 from `xl`), one
  card per `PROVIDER_KEYS` gateway (`gateways/page.tsx`, texts in `gateway-setup.ts`, marks in `gateway-logo.tsx`):
  logo (Razorpay and Stripe inline in `brand-logos.tsx`; PayU, Cashfree, Instamojo and PayPal's official files in
  `apps/web/public/brand/gateways/`, on a white tile in both themes), methods and region, a Connected / Not connected pill, Test mode / Live, and **Connect** (the keys dialog) or
  **Manage** (`gateway-manage.tsx`: webhook URL and events, Replace keys, Disconnect with a confirm). Admins only; others
  see a note. Each card has the anchor `#gateway-<provider>`.

Old addresses keep working: `/payments?tab=gateways` (also `transactions`, `analytics`) redirects to the tab's own
address, and `/payments#gateways` (the old gateway section, `gateways-hash-redirect.tsx`) opens Connect Gateway.
The MCP tools (`connect_payment_gateway`, `get_payment_gateway_status`, `disconnect_payment_gateway`) are unchanged.

**Proposals & invoices** stays a button in the header; GST invoice and credit note pages stay at
`/payments/invoices/<id>` and `/payments/credit-notes/<id>`.

## Transactions

Payments → **Transactions** (`/s/<id>/payments/transactions`, needs the Payments module) lists every
sale, subscription or instalment charge, refund and failed payment, newest first, 50 a page over the
whole history. `listTransactions` (`packages/core/src/transactions.ts`) reads one `union all` of three
sources as the signed-in person, so RLS applies to each:

- **orders**: type `sale` (no subscription), `subscription` or `instalment` (the subscription's billing),
  or `failed` (a failed checkout payment). Status `paid`, `partly_refunded` (paid with some refunded),
  `refunded`, `pending` or `failed`. The time is `paid_at`, else `created_at`. The invoice is joined.
- **refunds**: type `refund`; status `refunded` (succeeded), `pending` (pending or processing) or
  `failed`. Joined to its order for the buyer, product and gateway; its credit note is joined.
- **subscription_payment_failures**: type `failed`; status `failed`, or `resolved` ("Paid later") once
  `resolved_at` is set. The buyer and product come from the subscription.

Unpaid checkouts (`pending` orders) are left out unless the Status filter is Pending.

- **Search** (`q`): the buyer's name, email or phone, the product, the payment / refund id or the
  provider reference (`ilike`, wildcards escaped), or an order id exactly.
- **Filters**: `from` / `to` (days in the account's time zone, both included), `type`, `status`,
  `product`, `gateway`. They live in the address (a plain GET form), so filtered views can be shared.
  Bad values (an impossible date, an unknown type) are dropped, not errors.
- **Totals** above the list: how many match and, per currency, what was collected (orders that went
  through, before refunds) and refunded.
- **CSV** (`/payments/transactions/export`, the same query): up to 20,000 rows (`TRANSACTIONS_CSV_MAX`),
  read 500 at a time; refunds as negative amounts; dates in the account's time zone.
- **Details** (`/payments/transactions/<orderId>`, `getOrderDetail`): the order, its refunds (with credit
  notes and **Issue credit note**), its GST invoice (or **Issue invoice**), the subscription payment
  number, the order it came after or the upsells / downsells taken after it, the buyer with **Open
  contact**, and **Refund**. Refund rows open their order; failed recurring payments open the contact.
- **MCP**: `list_transactions` (the same filters, `page` / `page_size`) and `get_order`.

## Revenue report

Payments → **Analytics** (`/s/<id>/payments/revenue`, needs the Payments module; read with the
viewer's own permissions, so RLS applies to every number).

- **Date range**: presets (last 7/30/90 days, this or last month, last 12 months, this or last
  financial year from 1 April) or a custom from/to (up to 3 years, never past today). Days are India
  time. Every headline number is compared with the same length of time just before.
- **Totals** (the account's main currency; other currencies are noted and stay in the CSV): net
  revenue (sales minus refunds), gross sales with the GST inside them, refunds (by refund date),
  orders and average order, one-time vs recurring payments, courses sold (main product or bump that
  gives a course), subscriptions sold (first payments) and renewals. Amounts include GST; "net of GST
  and refunds" is shown underneath.
- **Month on month**: bars and a table (orders, one-time, recurring, refunds, net), at least 6
  months, at most 36.
- **By sales role and per product**: each product's units, revenue and refunds; the order bump is its
  own line and refunds count against the main product. The role (L1 offer, course, upsell, order
  bump, subscription, other) is set per product (Payments → product → **Sales role**), or worked
  out: a product offered as an order bump is a bump, a funnel's offer product is an L1 offer,
  subscriptions and instalments are subscriptions, a product that gives a course is a course.
- **Subscriptions and instalments**: MRR now (renewing subscriptions only; not ones set to cancel at
  the period end) and ARR, active subscriptions, active trials and the MRR they add if they convert,
  instalments still due, renewals in the next 30 days (date, buyer, product, amount), expected
  revenue for the next 30/60/90 days (renewals, trials ending and instalments, assuming each charge
  succeeds), and stopped plans in the range: cancelled (lost MRR and churn rate), finished
  instalment plans, and failing payments now (MRR at risk). Client subscriptions have no paused
  state; paused client accounts are in the agency's SaaS report.
- **CSV**: paid orders in the range (paid time in IST, buyer, product, order bump, one-time or
  subscription payment number, amount, bump, GST, refunded, status).
- **MCP**: `get_revenue_report` (`range` preset, or `from` + `to`) returns the same numbers (money in paise).

## Agency billing (ASR charging agencies)

Same idea with ASR's own keys (`PLATFORM_RAZORPAY_*` / `PLATFORM_STRIPE_*`, see
`packages/core/src/agency-billing.ts`). Stripe returns the owner to
`/agency/<id>/usage?billing=success`. With Razorpay, "Upgrade" opens
`/agency/<id>/usage/razorpay`, which opens Razorpay Checkout for the new subscription; Razorpay posts
to `/api/billing/razorpay/callback/<agencyId>`, which checks the signature (`payment_id|subscription_id`
with `PLATFORM_RAZORPAY_KEY_SECRET`) and that the payment was captured, switches the plan on
(`app.apply_billing_event`, `withService`) and sends the owner to the usage page with a "Payment
received" note. Renewals, failed payments and cancellations still come by signed webhook.

**A failed renewal pauses the agency's client accounts** (docs/HIERARCHY.md "Paused for a failed
payment"). Razorpay `subscription.pending` or Stripe `invoice.payment_failed` (renewals only) runs
`app.agency_billing_pause` before `app.apply_billing_event`: `agencies.billing_paused_at` is set, the
provider's pay link (Razorpay `short_url`, Stripe `hosted_invoice_url`; https on rzp.io, razorpay.com
or stripe.com only) is kept on `agency_subscriptions.pay_url`, and the owners are emailed it once
(`app.agency_billing_pause_emailed`). The agency pages keep working with a "Pay now" banner. A charge
or `active` status clears the pause and the link; a cancellation drops to Free and clears them too.

**Free trials on ASR's plans:** `PLATFORM_PLAN_TRIALS='{"starter":14,"pro":7}'` (days, 1–365; a
plan left out has no trial).
- Plan cards show "14-day free trial" and the button says "Start free trial".
- Razorpay gets `start_at` (the callback accepts the `authenticated` subscription and switches the
  plan on until `start_at`). Stripe gets `trial_period_days`.
- One trial per agency: once an agency has had a live paid plan
  (`agency_subscriptions.first_active_at`, set by a trigger), it isn't offered another.
- The billing page shows "Free trial until …" (`trial_ends_at`, `app.set_agency_trial`).
- If the first charge fails and Razorpay or Stripe gives up, the agency drops to Free as usual.
- Cancelling in a Razorpay trial ends it straight away.

**Switching plans** (Plan & usage, while subscribed and not in a trial):
- Starter → Pro switches now, and the provider charges the difference (Razorpay
  `schedule_change_at=now`; Stripe `always_invoice`). The plan's limits change at once
  (`app.agency_plan_changed`, app_service, after the provider accepted).
- Pro → Starter is saved as `pending_plan` (Razorpay `cycle_end`; Stripe price with no proration).
  It applies with the next plan charge (`app.apply_agency_pending_plan` in the webhook).
- "Stay on Pro" undoes a scheduled switch (Razorpay `cancel_scheduled_changes`; Stripe sets the
  price back).
- A new checkout or a cancellation drops it.

ASR's platform webhook (`/api/billing/webhook/razorpay` or `/api/billing/webhook/stripe`) needs
these events:
- Razorpay: `subscription.authenticated` (free trials), `subscription.activated`, `subscription.charged` (also issues ASR's GST invoice),
  `subscription.pending`, `subscription.halted`, `subscription.cancelled`, `subscription.completed`,
  `subscription.resumed`.
- Stripe: `checkout.session.completed`, `customer.subscription.updated`,
  `customer.subscription.deleted`, `invoice.paid` (issues ASR's GST invoice), `invoice.payment_failed`
  (pauses the agency's client accounts and emails the pay link).

**Platform revenue** (`/admin/revenue`, the platform owner only; linked from Super admin). Same date
range and comparison as the other revenue reports:
- New agencies: agencies that signed up in the range (with how many paid), and agencies by plan.
- Billing revenue from ASR's invoices: totals with GST, month on month, and first payments vs renewals. Agency plans are all recurring.
- GST collected: taxable value, CGST, SGST and IGST.
- MRR/ARR, active, trial, failing and cancelled agency plans, and downgrades waiting for renewal.
- Renewals in the next 30 days, expected revenue for 30/60/90 days, cancellations with lost MRR and churn, and an invoices CSV.

A plan's monthly value is the agency's latest invoice for that plan. Without one, it's the latest
invoice for that plan from any agency. Without that, it's the `PLATFORM_PLAN_PRICES` label (for
example "₹2,999 / month"); a plan with no price at all is flagged and counted as ₹0.

`agency_subscriptions` stays readable only by each agency's owner. The report reads all of them
through `app.platform_agency_subscriptions()`, which refuses anyone but the platform owner (platform
staff included). Invoices are readable by the platform owner under RLS.

## GST invoices

For client accounts registered for GST. Decisions from Arhaan: details live on the account's
Business profile, products opt in, invoices are numbered per account and financial year, and
buyers are never asked for their state or GSTIN (these are B2C digital sales).

**Business profile** (`/s/<id>/profile`, Manage → Settings; `tax_profiles`, people with
`settings.edit` change it, settings or payments users read it):

| Field | Notes |
|---|---|
| GSTIN | Format, state code and check digit are checked. Its first two digits are the seller's state |
| Legal name, registered address | As on the GST registration. Needed, with the GSTIN, before anything is issued |
| HSN/SAC | Default code on invoices (products can override it) |
| GST rate | One rate for the account's GST products, default 18% |
| Invoice prefix | Defaults to the first three letters of the account name ("Fit Life" → FIT). Up to 3 characters: GST invoice numbers can be at most 16 (`FIT/2026-27/0001`) |
| Email buyers their invoice | On by default: buyers get their invoice by email, and their credit note when a refund goes through (see "Invoice and credit note emails") |

**Products** (New product, or GST on a product's row): "GST applicable" (INR prices only), then
whether the price **includes** GST (the buyer pays the price; GST is carved out on the invoice) or
**excludes** it (the rate is added at checkout: ₹1,000 + 18% = ₹1,180), and an optional HSN/SAC.
Until the profile has a GSTIN, no GST is added and nothing is issued (the Payments page says so).

**Pricing** happens in the database: `app.checkout_tax_lines` splits the coupon across the product
and the bump in proportion to their prices and adds GST to exclusive lines; `app.price_checkout`
returns the total with GST, and `create_checkout_order` stores `tax_amount` and the per-product
`tax_lines` on the order. Subscriptions and instalments charge the price with GST every time
(`app.product_gst`; the Razorpay plan is made for that amount).

**Issuing.** When an order turns paid, the `issue_invoice` trigger runs `app.issue_invoice`:
- INR orders with at least one GST product, from an account with a complete profile;
- one invoice per order (each subscription charge is an order, so each gets one);
- numbers: `PREFIX/<financial year>/<running number>`, per account, April to March in India, never
  reused (the profile row is locked while numbering);
- B2C with no buyer address: place of supply is the seller's state, so CGST + SGST (half each);
- seller details are copied onto the invoice; a later profile change doesn't alter old invoices;
- a problem with the invoice never undoes the payment (it's logged and skipped).

**Seeing them:** Payments → Transactions shows the invoice number on the order (and its Details) (opens a printable page; "Print
or save as PDF"). Orders paid before the profile was complete have **Issue invoice**
(`app.request_invoice`, needs `payments.manage`), which taxes them at today's rate inside what was
paid. Buyers get "View your GST invoice" on the thank-you page and by email: `/invoice/<id>.<signature>`
(signed with APP_ENCRYPTION_KEY, read through `app.get_invoice` with `withService`).

### Credit notes

A refund of an invoiced order gets a GST credit note, so the client can lower the tax they owe on
the invoice.

- **Issued by the database** when a refund succeeds (the `issue_credit_note` trigger on `refunds`
  runs `app.issue_credit_note`). This covers refunds sent from the app and refunds made in the
  provider's dashboard (seen by webhook). One note per refund, so a part refund gets its own note
  and a later refund gets another.
- **Numbers**: their own series per account and financial year, `PREFIX/CN2627/0001` (within GST's
  16 characters). Numbering locks the business profile row, as invoices do, and numbers are never
  reused.
- **Amounts**: the refund includes GST, as the order did.
  - It's shared across the invoice's lines in proportion to their totals; the last line takes what
    rounding leaves.
  - Each line's GST is worked back out at its rate, split CGST + SGST like the invoice.
  - Seller, buyer and place of supply are copied from the invoice, and the note names the invoice
    number and date it adjusts, plus the refund's reason.
  - The notes never add up to more than the invoice.
- **Reversed refunds**: if the provider later says a refund failed, the note isn't deleted.
  `cancelled_at` is set and the printed note says "Cancelled". If the provider then confirms the
  refund after all, the note stands again.
- **Seeing them**: Payments → Transactions shows each note's number on its refund (and the order's Details lists them) (a struck
  through number means cancelled). It opens a printable page at `/s/<id>/payments/credit-notes/<id>`.
- **Refunds with no credit note** (made before the order had its invoice, or before credit notes
  existed) show **Issue credit note** (`app.request_credit_note`, needs `payments.manage`).
- Orders without an invoice get no credit note.

### Invoice and credit note emails

Buyers get their GST invoice by email when it's issued, and their credit note when a refund goes
through, like GHL's invoice emails.

- **Sent by the jobs tick** (`runInvoiceEmails`, `packages/core/src/invoice-emails.ts`) from the
  account's own email (its connected mailbox or built-in email), like form confirmations. Each
  email is saved in the contact's conversation and counted as an email.
- **To**: the email on the invoice (the one given at checkout), else the order's contact's.
- **Links**: invoices open at `/invoice/<id>.<signature>` (the same link as the thank-you page);
  credit notes at `/credit-note/<id>.<signature>`, signed separately with APP_ENCRYPTION_KEY and
  read through `app.get_credit_note` with `withService`. Both pages are printable.
- **Sent once**: `app.invoice_emails_due` (app_service) lists what's waiting (`emailed_at` empty);
  `app.invoice_mark_emailed` marks each one before it's sent, so a failed send isn't retried.
- **Not sent, marked done instead**: the account turned "Email buyers their invoice" off in
  Business profile; the order has no contact with an email; the order paid a proposal, estimate,
  contract or invoice document (that document's own "paid" email covers it); the credit note was
  cancelled; or it was issued more than 7 days ago. Invoices and credit notes issued before this
  existed were marked as sent, so nobody gets old ones.

### Member portal purchases

The buyer's **My account** page in the member portal (`/learn/<id>/account`) lists their purchases under
**Purchases**, like GHL's client portal: each paid or refunded order (newest first, up to 100) with its
date, amount, refunds, the payment number for subscription and instalment charges, and links to its GST
invoice and credit notes (the same signed links the emails carry, so they open without signing in).
Read with `app.student_orders` (app_service only, after the signed student session is checked); unpaid
checkouts, other people's orders and other accounts' orders never show.

### Agency billing (ASR → agencies, B2B)

ASR issues its own tax invoice for every plan payment, numbered `ASR/2026-27/0001` onwards (one
running number for the platform per financial year).

- **ASR's details** (`platform_tax_profile`, one row): GSTIN, legal name, address, SAC, rate
  (default 18%) and prefix (default ASR), set by the platform owner in Super admin → GST invoices.
  Only the platform owner can read or change them. Nothing is issued until GSTIN, legal name and
  address are in.
- **The agency's details** (`agency_billing_profiles`, the agency's owners read and write them):
  business name, state (required, the place of supply), GSTIN (optional; if given, the state comes
  from it and the billing address is needed). Asked in the "Upgrade" dialog before checkout, and
  editable on Plan & usage → Billing details (applies to later invoices).
- **Issuing**: `app.issue_agency_invoice` (app_service) runs after a verified billing webhook:
  Razorpay `subscription.charged` (captured payment) or Stripe `invoice.paid`. One invoice per
  payment id. The charged amount is treated as GST-inclusive (so the Razorpay plan / Stripe price is
  the price with GST). Agencies in ASR's state get CGST + SGST, others IGST. Only INR charges are
  invoiced. It never fails the webhook; when it can't issue, it logs and returns null.
- **Seeing them**: agency owners under Plan & usage → Invoices (printable); the platform owner sees
  every invoice in Super admin → GST invoices (ASR is the seller, so these are ASR's own sales
  records; `agency_invoices` RLS lets the agency's owners and the platform owner read them, nobody
  writes them directly).

## Client billing details

Proposals, estimates, contracts and invoices (docs/DOCUMENTS.md) take the client's billing details from the contact and their company:
company or billing name, GSTIN, PAN, billing address and state (the GST place of supply), and a billing email and
phone. Often the team doesn't have these yet, so they can ask the client for them.

- **Request billing details** (the contact's page, **Billing details** card, needs **Edit contacts**): sends the
  contact a link to a hosted form by email, WhatsApp (QR) or the WhatsApp API, through their conversation like any
  message. **Copy link** gives the same link to paste anywhere. The link is signed for that contact (HMAC from
  `APP_ENCRYPTION_KEY`) and works for 30 days; it can be used again to correct the details.
- **The form** (`/billing-details/<token>`, no sign-in): company or billing name, GSTIN (optional; checked, including
  its check digit), PAN (optional), billing address, state (taken from the GSTIN when there is one), billing email and
  phone. No file uploads.
- **On submit**: the account's company of that name (ignoring case and spaces) gets the details, or a new company is
  added; the contact is linked to it. A GSTIN left blank keeps the one already saved, and a GSTIN fills in the PAN. The
  contact's own email and phone are filled in only when they're blank (and the email isn't another contact's); the
  billing email and phone stay on the company. A note on the contact records what was received.
- **Companies** have GSTIN, PAN and State fields (Contacts → Companies), so the team can also type them in.
- Database: `companies.gstin`, `companies.pan`, `companies.state_code` (checked formats, migration 0253). The server
  checks the link's signature and expiry, then calls `app.billing_details_form` and `app.billing_details_submit`
  (`app_service` only, migration 0254).
- MCP connector: `get_contact_billing` (the details and the form link) and `request_billing_details` (sends it);
  `create_company` and `update_company` take `gstin`, `pan` and `state_code`.

## Data and access

- `coupons` is a tenant table (agency_id, sub_account_id, composite foreign key, RLS, audit and
  updated_at triggers). Payments users read coupons; people with `payments.manage` create and change
  them. Signed-out visitors have no access to the table: pricing goes through `app.price_checkout`,
  which only the server's `app_service` role can run, like `get_checkout_extras` and
  `create_checkout_order`.
- Products are added and changed with `payments.manage` (a sales closer too: `products_insert_manage`,
  `products_update_manage`). Deleting one, and a product that sells a client plan, need `can_manage_sub_account`
  (settings.edit), as do the gateways (`payment_accounts`) and the GST profile. People who can't open the gateways see only
  which ones are connected (`app.connected_gateways`: provider, test mode, whether it has a webhook secret; no keys).
- `subscriptions` is a tenant table (composite foreign key, RLS, audit and updated_at triggers).
  Payments users read it; nobody writes it directly. The server's `app_service` functions
  (`create_subscription_checkout`, `subscription_charged`, `subscription_status`, the cancel claim and
  result) change it after a signed webhook or a check with the provider. Admins can see whether a
  provider's webhook secret is saved (`payment_accounts.has_webhook_secret`), never the secret.
- `tax_profiles`, `invoices` and `credit_notes` are tenant tables (composite foreign key, RLS, audit
  and updated_at triggers). Payments users read invoices and credit notes; nobody writes them
  directly, because the database issues them.
- `refunds` is a tenant table too. Payments users read it; people with `payments.refund` can only
  insert a `pending` request in their own name. Status, results and source are set by the server's
  `app_service` functions (`refund_claim`, `refund_finish`, `record_provider_refund`).
- PayU, Cashfree and Instamojo need two more `app_service` functions (migration 0442):
  `app.payment_account_test_mode` (whether the account's gateway is in Test mode, so the server calls the sandbox
  hosts) and `app.pending_order_payer` (the buyer's name, email and phone for a pending PayU order under a day old,
  for the start page's signed form). Neither is granted to `anon` or `authenticated`.
- PayPal adds three `app_service` functions (migration 1538): `app.payment_webhook_account` (the account's sealed keys and
  webhook id, to check a webhook), `app.paypal_subscription_cancelled` and `app.end_paypal_cancelled`.

## Not built yet

- Prorated credit for downgrades (a downgrade starts at the renewal instead)
