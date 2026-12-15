import type { ProviderKey } from "@asr/core";

/**
 * What each gateway's card and Connect dialog say on Payments → Connect Gateway (docs/PAYMENTS.md has the full setup).
 * `blurb` is the card's one line: the payment methods and the region.
 */
export const GATEWAY_SETUP: Record<
  ProviderKey,
  { blurb: string; help: string; events: string; keyLabel: string | null; keyPlaceholder?: string; secretLabel: string; secretPlaceholder?: string }
> = {
  razorpay: {
    blurb: "UPI, cards and netbanking (India).",
    help: "Razorpay dashboard → Account & Settings → API keys. Test keys work for trying it out.",
    events:
      "Events to send: payment_link.paid, refund.processed, refund.failed, subscription.authenticated, subscription.activated, subscription.charged, subscription.pending, subscription.halted, subscription.cancelled, subscription.completed (refund events keep refunds made in your dashboard in step; subscription events record renewals).",
    keyLabel: "Key id",
    keyPlaceholder: "rzp_live_…",
    secretLabel: "Key secret",
  },
  stripe: {
    blurb: "Cards worldwide.",
    help: "Stripe dashboard → Developers → API keys. Use a restricted key with Checkout Sessions write access if you prefer.",
    events:
      "Events to send: checkout.session.completed, checkout.session.async_payment_succeeded, refund.updated, refund.failed, invoice.paid, invoice.payment_failed, customer.subscription.created, customer.subscription.updated, customer.subscription.deleted (refund events keep refunds made in your dashboard in step; subscription events record renewals).",
    keyLabel: null,
    secretLabel: "Secret key",
    secretPlaceholder: "sk_live_…",
  },
  payu: {
    blurb: "UPI, cards, netbanking and wallets (India). One-time payments.",
    help: "PayU dashboard → Developers (or Payment Gateway → Key & Salt): the merchant key and salt. Pick Test for keys from test.payu.in.",
    events: "In PayU's dashboard → Webhooks, add this URL for successful payments. Payments also confirm when the buyer comes back.",
    keyLabel: "Merchant key",
    secretLabel: "Salt",
  },
  cashfree: {
    blurb: "UPI, cards, netbanking and wallets (India). One-time payments.",
    help: "Cashfree dashboard → Developers → API keys (Payment Gateway): the App ID and secret key. Pick Test for sandbox keys.",
    events: "Sent with every payment link, so payments confirm on their own. For refunds made in Cashfree's dashboard, add this URL under Developers → Webhooks (refund events).",
    keyLabel: "App ID",
    keyPlaceholder: "TEST… or your live App ID",
    secretLabel: "Secret key",
    secretPlaceholder: "cfsk_ma_…",
  },
  instamojo: {
    blurb: "UPI, cards and netbanking (India). One-time payments in INR.",
    help: "Instamojo dashboard → API & Plugins: the client ID, client secret and private salt. Pick Test for keys from test.instamojo.com.",
    events: "Sent with every payment request, so payments confirm on their own. Refunds made in Instamojo's dashboard aren't seen here: refund from Transactions instead.",
    keyLabel: "Client ID",
    secretLabel: "Client secret",
  },
};

/** Razorpay and Stripe take a webhook secret and sell subscriptions; the others are hosted one-time checkouts. */
export const isHostedGateway = (p: ProviderKey) => p !== "razorpay" && p !== "stripe";
