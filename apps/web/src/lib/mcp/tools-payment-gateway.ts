import "server-only";
import { connectPaymentAccount, listPaymentAccounts, UserFacingError } from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

const ADMIN_ONLY = "Only admins can connect payment accounts.";
const PROVIDERS = ["razorpay", "stripe"] as const;
type Provider = (typeof PROVIDERS)[number];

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
    "Connect a client account's Razorpay (key id + key secret) or Stripe (secret key). The keys are checked with the provider, then stored encrypted; they can't be read back by any tool. Connecting again replaces the keys. Add the webhook secret so subscriptions and instalments can be sold; the reply gives the webhook URL to set in the provider's dashboard. Returns only connected / mode / key last 4.",
    {
      ...subArg,
      provider: z.enum(PROVIDERS).default("razorpay"),
      key_id: z.string().max(100).optional().describe("Razorpay only: rzp_test_… or rzp_live_…"),
      key_secret: z.string().min(1).max(200).describe("Razorpay key secret, or Stripe secret key (sk_… / rk_…)"),
      webhook_secret: z.string().max(200).optional().describe("The secret you set on the provider's webhook (recommended)"),
    },
    async ({ sub_account_id, provider, key_id, key_secret, webhook_secret }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "payments", { admin: ADMIN_ONLY });
      const p: Provider = provider ?? "razorpay";
      if (p === "razorpay" && !key_id) throw new UserFacingError("Razorpay needs the key id (rzp_test_… or rzp_live_…) as well as the key secret.");
      const input =
        p === "razorpay"
          ? { provider: p, publicKey: key_id ?? "", secret: key_secret, webhookSecret: webhook_secret || undefined }
          : { provider: p, secret: key_secret, webhookSecret: webhook_secret || undefined };
      try {
        await ctx.as((tx) => connectPaymentAccount(tx, a.scope, input));
      } catch (error) {
        if (error instanceof UserFacingError) throw error;
        // The input's own checks say which field is wrong, never its value.
        if (error instanceof z.ZodError) throw new UserFacingError(error.issues.map((i) => i.message).join("; "));
        // Anything else (a database or network error can carry query parameters): no details in the reply or the logs.
        console.error("connect_payment_gateway failed", (error as { name?: string })?.name ?? "error");
        throw new UserFacingError("Couldn't save the keys. Try again in a minute.");
      }
      const row = (await ctx.as((tx) => listPaymentAccounts(tx, a.scope.subAccountId))).find((r) => r.provider === p);
      return {
        ...status(p, row),
        webhookUrl: `${ctx.origin}/api/payments/webhook/${p}/${a.scope.subAccountId}`,
        ...(webhook_secret ? {} : { note: "No webhook secret saved: one-time payments work; subscriptions and instalments need the webhook secret. Connect again with webhook_secret once the webhook is set up." }),
      };
    },
  );

  tool(
    "get_payment_gateway_status",
    "Whether Razorpay and Stripe are connected for a client account: connected, mode (test / live) and the key's last 4 characters only.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "payments", { admin: ADMIN_ONLY });
      const rows = await ctx.as((tx) => listPaymentAccounts(tx, a.scope.subAccountId));
      return PROVIDERS.map((p) => status(p, rows.find((r) => r.provider === p)));
    },
    { readOnly: true },
  );
}
