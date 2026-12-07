/**
 * Types shared by every payment gateway client (payment-providers.ts: Razorpay and Stripe; payment-gateways.ts: PayU,
 * Cashfree and Instamojo; paypal.ts: PayPal). Kept apart so the gateway files don't import each other.
 */

export type ProviderKey = "razorpay" | "stripe" | "payu" | "cashfree" | "instamojo" | "paypal";
export const PROVIDER_KEYS = ["razorpay", "stripe", "payu", "cashfree", "instamojo", "paypal"] as const satisfies readonly ProviderKey[];
/** The gateways that can sell subscriptions and instalments here. The others take one-time payments only. */
export const RECURRING_PROVIDERS = ["razorpay", "stripe"] as const satisfies readonly ProviderKey[];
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

export type RefundRequest = { paymentId: string; amount: number; refundId: string; reason: string | null };

export class ProviderError extends Error {}
