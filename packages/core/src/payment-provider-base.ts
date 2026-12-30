/**
 * Types shared by every payment gateway client (payment-providers.ts: Razorpay and Stripe; payment-gateways.ts: PayU,
 * Cashfree and Instamojo; paypal.ts: PayPal). Kept apart so the gateway files don't import each other.
 */

export type ProviderKey = "razorpay" | "stripe" | "payu" | "cashfree" | "instamojo" | "paypal";
export const PROVIDER_KEYS = ["razorpay", "stripe", "payu", "cashfree", "instamojo", "paypal"] as const satisfies readonly ProviderKey[];
/** The gateways that can sell subscriptions and instalments here. The others take one-time payments only. */
export const RECURRING_PROVIDERS = ["razorpay", "stripe", "paypal"] as const satisfies readonly ProviderKey[];
export const isRecurringProvider = (p: string): p is (typeof RECURRING_PROVIDERS)[number] => (RECURRING_PROVIDERS as readonly string[]).includes(p);

/**
 * The client's keys for one gateway. `testMode` picks the gateway's sandbox hosts (PayU, Cashfree, Instamojo, PayPal);
 * Razorpay and Stripe ignore it (their test keys work on the same hosts). Undefined means live.
 */
export type Credentials = { provider: ProviderKey; publicKey: string | null; secret: string; testMode?: boolean };

export type CheckoutRequest = {
  orderId: string;
  amount: number;
  currency: string;
  productName: string;
  description: string | null;
  customer: { name: string; email: string; phone: string };
  returnUrl: string;
  cancelUrl: string;
  /** Stripe: keep the card on a customer so an upsell after this payment can be one click (off-session). */
  saveCard?: boolean;
  /** Cashfree, Instamojo: our webhook URL for this account, sent with the payment link (https only). */
  notifyUrl?: string | null;
  /** PayU: our page that posts the signed payment form to PayU (PayU takes a browser form post, not an API call). */
  startUrl?: string | null;
};
export type CheckoutResult = { providerRef: string; url: string };

/** How a client account looks on its checkout: the name, logo and colour shown on a gateway's pop-up. */
export type CheckoutBrand = { name: string; logoUrl: string | null; color: string | null };

/** Options for Razorpay Standard Checkout on an order (the browser adds the window's callbacks). */
export type RazorpayOrderOptions = {
  key: string;
  order_id: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  image?: string;
  prefill: { name?: string; email?: string; contact?: string };
  notes: { order_id: string };
  theme?: { color: string };
  retry: { enabled: boolean };
  /** Where Razorpay posts the result in apps' own browsers (Instagram, Facebook), with `redirect: true`. */
  callback_url: string;
};

/**
 * What the browser needs to open a gateway's own window on our page (docs/PAYMENTS.md "Checkout pop-ups"). Only public
 * values: key ids, session ids and signed hashes, never a key secret or salt.
 */
export type CheckoutPopup =
  | { gateway: "razorpay"; options: RazorpayOrderOptions }
  | { gateway: "stripe"; publishableKey: string; clientSecret: string; brand: CheckoutBrand }
  | { gateway: "cashfree"; sessionId: string; mode: "sandbox" | "production" }
  | { gateway: "payu"; mode: "test" | "live"; fields: Record<string, string> }
  | { gateway: "instamojo"; url: string }
  | { gateway: "paypal"; clientId: string; orderRef: string; currency: string; amount: number; brand: CheckoutBrand };

export type RefundRequest = { paymentId: string; amount: number; refundId: string; reason: string | null; /** PayPal: a refund names its currency. */ currency?: string };

export class ProviderError extends Error {}
