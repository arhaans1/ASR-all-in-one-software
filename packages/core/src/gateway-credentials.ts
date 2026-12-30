import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { decryptSecret } from "./ai";
import type { Credentials, ProviderKey } from "./payment-provider-base";
import { isHostedGateway } from "./payment-gateways";

/**
 * The client's keys for a gateway, from a row a trusted (app_service) function returned, with the account's test /
 * live mode (payment_accounts.test_mode) for the gateways whose sandbox is on other hosts (PayU, Cashfree,
 * Instamojo, PayPal). Razorpay and Stripe don't need it, so they cost no extra query.
 */
export async function gatewayCredentials(
  service: UserTx,
  subAccountId: string,
  row: { provider: ProviderKey; public_key: string | null; encrypted_secret: string },
): Promise<Credentials> {
  const creds: Credentials = { provider: row.provider, publicKey: row.public_key, secret: decryptSecret(row.encrypted_secret) };
  if (!isHostedGateway(row.provider) && row.provider !== "paypal") return creds;
  const [m] = await service.execute<{ t: boolean | null }>(sql`select app.payment_account_test_mode(${subAccountId}, ${row.provider}) as t`);
  return { ...creds, testMode: m?.t !== false };
}

/** Where a gateway sends its server-to-server notices for this account (the same URL the Payments page shows). */
export const paymentWebhookUrl = (origin: string, provider: ProviderKey, subAccountId: string) => `${origin.replace(/\/+$/, "")}/api/payments/webhook/${provider}/${subAccountId}`;

/** Where a pop-up's gateway posts the result, when it posts one (PayU; Razorpay in apps' own browsers). */
export const popupUrls = (origin: string, orderId: string, back?: string | null) => ({
  razorpayCallbackUrl: `${origin.replace(/\/+$/, "")}/api/pay/razorpay/order/${orderId}${back ? `?back=${encodeURIComponent(back)}` : ""}`,
  payuReturnUrl: payuReturnUrl(origin, orderId, back),
});

/** Where PayU posts the result of an order (surl and furl). */
export const payuReturnUrl = (origin: string, orderId: string, back?: string | null) =>
  `${origin.replace(/\/+$/, "")}/api/pay/payu/return/${orderId}${back ? `?back=${encodeURIComponent(back)}` : ""}`;

/** PayU: our page that posts the signed payment form for this order to PayU. */
export const payuStartUrl = (origin: string, orderId: string, back?: string | null) =>
  `${origin.replace(/\/+$/, "")}/api/pay/payu/start/${orderId}${back ? `?back=${encodeURIComponent(back)}` : ""}`;
