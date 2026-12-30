import type { ProviderKey } from "@asr/core";

/**
 * What each gateway's card and Connect dialog say on Payments → Connect Gateway (docs/PAYMENTS.md has the full setup).
 * `blurb` is the card's one line: the payment methods and the region.
 */
export const GATEWAY_SETUP: Record<
  ProviderKey,
  {
    blurb: string;
    help: string;
    events: string;
    /** How buyers pay on the checkout, and what to do in the gateway's dashboard for it (the pop-up; "Checkout pop-ups"). */
    popup: { how: string; steps: string[] };
    keyLabel: string | null;
    keyPlaceholder?: string;
    secretLabel: string;
    secretPlaceholder?: string;
  }
> = {
  razorpay: {
    blurb: "UPI, cards and netbanking (India).",
    help: "Razorpay dashboard → Account & Settings → API keys. Test keys work for trying it out.",
    events:
      "Events to send: order.paid, payment.captured, payment_link.paid, refund.processed, refund.failed, subscription.authenticated, subscription.activated, subscription.charged, subscription.pending, subscription.halted, subscription.cancelled, subscription.completed (order.paid and payment.captured confirm payments in the pop-up; payment_link.paid, payment links; refund events keep refunds made in your dashboard in step; subscription events record renewals).",
    popup: {
      how: "One-time payments open Razorpay's window on your checkout page, with the buyer's details filled in.",
      steps: [
        "Razorpay dashboard → Account & Settings → Webhooks: edit your webhook and tick order.paid and payment.captured. Keep payment_link.paid ticked, for links you already sent.",
        "Live mode: Razorpay only takes payments on websites it knows. Under Account & Settings → Business website details, add every address your checkout is on, including your own domain.",
      ],
    },
    keyLabel: "Key id",
    keyPlaceholder: "rzp_live_…",
    secretLabel: "Key secret",
  },
  stripe: {
    blurb: "Cards worldwide.",
    help: "Stripe dashboard → Developers → API keys. Use a restricted key with Checkout Sessions write access if you prefer.",
    events:
      "Events to send: checkout.session.completed, checkout.session.async_payment_succeeded, refund.updated, refund.failed, invoice.paid, invoice.payment_failed, customer.subscription.created, customer.subscription.updated, customer.subscription.deleted (refund events keep refunds made in your dashboard in step; subscription events record renewals).",
    popup: {
      how: "With your publishable key, one-time payments open on your checkout page. Without it, buyers go to Stripe's own page.",
      steps: [
        "Stripe dashboard → Developers → API keys: copy the publishable key (pk_…) and add it here under Replace keys. You can leave the secret key empty to keep the one you have.",
        "For Apple Pay and Google Pay on your own domain: Stripe dashboard → Settings → Payment method domains, add the domain.",
      ],
    },
    keyLabel: "Publishable key",
    keyPlaceholder: "pk_live_…",
    secretLabel: "Secret key",
    secretPlaceholder: "sk_live_…",
  },
  payu: {
    blurb: "UPI, cards, netbanking and wallets (India). One-time payments.",
    help: "PayU dashboard → Developers (or Payment Gateway → Key & Salt): the merchant key and salt. Pick Test for keys from test.payu.in.",
    events: "In PayU's dashboard → Webhooks, add this URL for successful payments. Payments also confirm when the buyer comes back.",
    popup: {
      how: "One-time payments open PayU's window (Bolt) on your checkout page, with the buyer's details filled in.",
      steps: ["If buyers keep going to PayU's own page instead, ask PayU support to turn on Bolt for your merchant key."],
    },
    keyLabel: "Merchant key",
    secretLabel: "Salt",
  },
  cashfree: {
    blurb: "UPI, cards, netbanking and wallets (India). One-time payments.",
    help: "Cashfree dashboard → Developers → API keys (Payment Gateway): the App ID and secret key. Pick Test for sandbox keys.",
    events: "Sent with every payment, so payments confirm on their own. For refunds made in Cashfree's dashboard, add this URL under Developers → Webhooks (refund events).",
    popup: {
      how: "One-time payments open Cashfree's window on your checkout page, with the buyer's details filled in.",
      steps: ["Live mode: Cashfree dashboard → Developers → Whitelisting: add every domain your checkout is on, including your own domain. Until then buyers may see an error in the window and can use the link to Cashfree's page."],
    },
    keyLabel: "App ID",
    keyPlaceholder: "TEST… or your live App ID",
    secretLabel: "Secret key",
    secretPlaceholder: "cfsk_ma_…",
  },
  instamojo: {
    blurb: "UPI, cards and netbanking (India). One-time payments in INR.",
    help: "Instamojo dashboard → API & Plugins: the client ID, client secret and private salt. Pick Test for keys from test.instamojo.com.",
    events: "Sent with every payment request, so payments confirm on their own. Refunds made in Instamojo's dashboard aren't seen here: refund from Transactions instead.",
    popup: { how: "One-time payments open Instamojo's window on your checkout page, with the buyer's details filled in.", steps: [] },
    keyLabel: "Client ID",
    secretLabel: "Client secret",
  },
  paypal: {
    blurb: "PayPal balance and cards worldwide. Not for INR or AED.",
    help: "You need a PayPal Business account. developer.paypal.com → Apps & Credentials: pick Sandbox or Live, create an app (type Merchant), then copy its Client ID and Secret.",
    events:
      "Added to your PayPal app by itself when you connect. If it says the webhook is missing: developer.paypal.com → Apps & Credentials → your app → Add webhook, paste this URL, tick All events, then paste the Webhook ID here under Replace keys. Webhooks record renewals, failed payments, cancellations and refunds made in PayPal.",
    popup: {
      how: "One-time payments open PayPal's window from your checkout page. On phones and in the Instagram and Facebook apps, buyers go to PayPal's page and come back.",
      steps: [
        "PayPal can't take INR or AED: it takes USD, EUR, GBP, SGD and AUD here. Prices are never converted for you, so sell in one of those currencies, or use another gateway for INR.",
        "Test first with Sandbox keys and a sandbox buyer account (developer.paypal.com → Testing Tools → Sandbox Accounts).",
      ],
    },
    keyLabel: "Client ID",
    secretLabel: "Secret",
  },
};

/** Razorpay, Stripe and PayPal sell subscriptions, confirmed by webhook; the others are hosted one-time checkouts. */
export const isHostedGateway = (p: ProviderKey) => p !== "razorpay" && p !== "stripe" && p !== "paypal";
/** Gateways told Test or Live when connecting; Razorpay's and Stripe's keys say so themselves. */
export const picksMode = (p: ProviderKey) => p !== "razorpay" && p !== "stripe";
