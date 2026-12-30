import "server-only";
import { connectPaymentAccount, isRecurringProvider, saveStripePublishableKey, listPaymentAccounts, PROVIDER_KEYS, UserFacingError, type ProviderKey } from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

const ADMIN_ONLY = "Only admins (people who can change the account's settings) can connect payment gateways.";
type Provider = ProviderKey;
/** Gateways told Test or Live (their sandbox is on other hosts, or their keys don't say); Razorpay and Stripe keys say so themselves. */
const MODE_GATEWAYS: readonly Provider[] = ["payu", "cashfree", "instamojo", "paypal"];
const NEEDS_KEY_ID: Record<Provider, string | null> = {
  razorpay: "Razorpay needs the key id (rzp_test_… or rzp_live_…) as well as the key secret.",
  stripe: null,
  payu: "PayU needs the merchant key (key_id) as well as the salt (key_secret).",
  cashfree: "Cashfree needs the App ID (key_id) as well as the secret key (key_secret).",
  instamojo: "Instamojo needs the client ID (key_id) as well as the client secret (key_secret).",
  paypal: "PayPal needs the app's client ID (key_id) as well as its secret (key_secret).",
};

/** Only these facts about a connected gateway ever leave the server: never a key id, secret or webhook secret. */
function status(provider: Provider, row: { keyHint: string | null; testMode: number } | undefined) {
  return row ? { provider, connected: true, mode: row.testMode ? ("test" as const) : ("live" as const), keyLast4: row.keyHint } : { provider, connected: false, mode: null, keyLast4: null };
}

/**
 * Payment gateways as tools, exactly like the Payments page's Connect: the keys are checked with the provider,
 * then stored encrypted by connectPaymentAccount (the same function the page uses). Write-only: no tool,
 * reply or log returns them. Admin-only with Payments (payment_accounts is can_manage_sub_account); the audit
 * trigger records that the account changed (column names only, never values).
 */
export function paymentGatewayTools(tool: ToolFn, ctx: McpCtx) {
  tool(
    "connect_payment_gateway",
    "Connect a client account's payment gateway: Razorpay (key id + key secret), Stripe (secret key, and the publishable key as key_id so one-time payments open on the checkout page itself instead of Stripe's page; a connected Stripe can be given key_id alone), PayPal (a REST app's client ID + secret from developer.paypal.com; one-time payments, subscriptions and instalments in USD, EUR, GBP, SGD or AUD, never INR or AED; its webhook is added by itself), or for one-time payments only PayU (merchant key + salt), Cashfree (App ID + secret key) or Instamojo (client ID + client secret + private salt as webhook_secret). PayU, Cashfree, Instamojo and PayPal also need mode test (sandbox) or live. The keys are checked with the provider, then stored encrypted; they can't be read back by any tool. Connecting again replaces the keys. For Razorpay / Stripe add the webhook secret so subscriptions and instalments can be sold; the reply gives the webhook URL to set in the provider's dashboard. Returns only connected / mode / key last 4.",
    {
      ...subArg,
      provider: z.enum(PROVIDER_KEYS).default("razorpay"),
      mode: z.enum(["test", "live"]).optional().describe("PayU, Cashfree, Instamojo and PayPal: test (sandbox, no real money) or live"),
      key_id: z.string().max(200).optional().describe("Razorpay: rzp_test_… or rzp_live_…; Stripe: publishable key (pk_…, optional); PayU: merchant key; Cashfree: App ID; Instamojo or PayPal: client ID"),
      key_secret: z.string().min(1).max(200).optional().describe("Required, except to add a publishable key to a connected Stripe. Razorpay key secret, Stripe secret key (sk_… / rk_…), PayU salt, Cashfree secret key, Instamojo client secret or PayPal secret"),
      webhook_secret: z.string().max(200).optional().describe("Razorpay / Stripe: the secret you set on the provider's webhook (recommended). Instamojo: the private salt (required). PayPal: the webhook ID, only if adding it by itself failed. Not used for PayU / Cashfree (they sign with the salt / secret key)"),
    },
    async ({ sub_account_id, provider, mode, key_id, key_secret, webhook_secret }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "payments", { permission: { key: "settings.edit", message: ADMIN_ONLY } });
      const p: Provider = provider ?? "razorpay";
      const keyMessage = NEEDS_KEY_ID[p];
      if (keyMessage && !key_id) throw new UserFacingError(keyMessage);
      if (MODE_GATEWAYS.includes(p) && !mode) throw new UserFacingError("Say mode: test (sandbox keys) or live.");
      if (p === "instamojo" && !webhook_secret) throw new UserFacingError("Instamojo needs the private salt (webhook_secret) to check its payment notices.");
      if (!key_secret && !(p === "stripe" && key_id)) throw new UserFacingError("Give the key_secret.");
      const secret = key_secret ?? "";
      const input =
        p === "razorpay"
          ? { provider: p, publicKey: key_id ?? "", secret, webhookSecret: webhook_secret || undefined }
          : p === "stripe"
            ? { provider: p, publicKey: key_id || undefined, secret, webhookSecret: webhook_secret || undefined }
            : p === "instamojo"
              ? { provider: p, mode: mode!, publicKey: key_id ?? "", secret, webhookSecret: webhook_secret ?? "" }
              : p === "paypal"
              ? { provider: p, mode: mode!, publicKey: key_id ?? "", secret, webhookSecret: webhook_secret || undefined }
              : { provider: p, mode: mode!, publicKey: key_id ?? "", secret };
      const webhookUrl = `${ctx.origin}/api/payments/webhook/${p}/${a.scope.subAccountId}`;
      let webhookMissing = !webhook_secret;
      try {
        // Only the publishable key: added to the connected Stripe account.
        if (!key_secret) await ctx.as((tx) => saveStripePublishableKey(tx, a.scope.subAccountId, key_id ?? ""));
        else ({ webhookMissing } = await ctx.as((tx) => connectPaymentAccount(tx, a.scope, input, undefined, { webhookUrl })));
      } catch (error) {
        if (error instanceof UserFacingError) throw error;
        // The input's own checks say which field is wrong, never its value.
        if (error instanceof z.ZodError) throw new UserFacingError(error.issues.map((i) => i.message).join("; "));
        // Anything else (a database or network error can carry query parameters): no details in the reply or the logs.
        console.error("connect_payment_gateway failed", (error as { name?: string })?.name ?? "error");
        throw new UserFacingError("Couldn't save the keys. Try again in a minute.");
      }
      const row = (await ctx.as((tx) => listPaymentAccounts(tx, a.scope.subAccountId))).find((r) => r.provider === p);
      const recurring = isRecurringProvider(p);
      return {
        ...status(p, row),
        webhookUrl,
        ...(recurring
          ? (p === "paypal" ? !webhookMissing : webhook_secret)
            ? p === "paypal"
              ? { note: "PayPal takes USD, EUR, GBP, SGD and AUD, not INR or AED. Prices are never converted." }
              : {}
            : p === "paypal"
              ? { note: "PayPal's webhook couldn't be added: one-time payments work; subscriptions and instalments need it. Add webhookUrl to the PayPal app (all events), then connect again with its webhook ID as webhook_secret. PayPal doesn't take INR or AED." }
            : { note: "No webhook secret saved: one-time payments work; subscriptions and instalments need the webhook secret. Connect again with webhook_secret once the webhook is set up." }
          : { note: "One-time payments only: subscriptions and instalments need Razorpay, Stripe or PayPal." }),
      };
    },
  );

  tool(
    "get_payment_gateway_status",
    "Whether Razorpay, Stripe, PayU, Cashfree, Instamojo and PayPal are connected for a client account: connected, mode (test / live) and the key's last 4 characters only.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "payments", { permission: { key: "settings.edit", message: ADMIN_ONLY } });
      const rows = await ctx.as((tx) => listPaymentAccounts(tx, a.scope.subAccountId));
      return PROVIDER_KEYS.map((p) => status(p, rows.find((r) => r.provider === p)));
    },
    { readOnly: true },
  );
}
