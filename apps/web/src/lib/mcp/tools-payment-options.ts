import "server-only";
import { checkoutPaymentOptions, getProduct, MAX_PAYMENT_OPTIONS, setPaymentOptions, UserFacingError } from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Payment options at checkout (docs/PAYMENTS.md "Payment options"): the same steps as the product's "Payment options"
 * dialog on the Payments page. Saving needs payments.manage, like products (also in RLS); reading shows the
 * choices exactly as the public checkout does (the trusted server step it uses).
 */
export function paymentOptionTools(tool: ToolFn, ctx: McpCtx) {
  const account = async (sub: string | undefined, change = false) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "payments", change ? { permission: { key: "payments.manage", message: "You need permission to manage payments to change products." } } : undefined);
    return a;
  };
  const preview = async (sub: string, productId: string) => {
    const { links } = await ctx.audience(sub);
    const choices = await ctx.service((tx) => checkoutPaymentOptions(tx, productId, productId));
    return choices.map((c) => ({ productId: c.productId, label: c.label, price: c.price, checkoutUrl: `${links}/pay/${c.productId}${c.productId === productId ? "" : `?from=${productId}`}` }));
  };

  tool(
    "get_payment_options",
    "A product's payment options: the choices its checkout (/pay/<id>) offers, e.g. pay in full or in instalments, each another product of the account. Returns what's saved and the choices as buyers see them (empty when there's nothing to choose, e.g. a choice was archived).",
    { ...subArg, product_id: z.uuid() },
    async ({ sub_account_id, product_id }) => {
      const a = await account(sub_account_id);
      const p = await ctx.as((tx) => getProduct(tx, a.scope.subAccountId, product_id));
      if (!p) throw new UserFacingError("No product with that id in this account.");
      return { productId: p.id, saved: p.paymentOptions ?? null, choices: await preview(a.scope.subAccountId, p.id) };
    },
    { readOnly: true },
  );

  tool(
    "set_payment_options",
    `Let buyers choose how to pay on a product's checkout (needs permission to manage payments), like "Pay in full ₹9,999" or "3 monthly payments of ₹3,499". options: up to ${MAX_PAYMENT_OPTIONS} other products of this account in the same currency (create the instalment or subscription product first), in order; this product is always the first choice. Labels are optional (empty shows the product's name). Each choice charges, invoices and gives access as its own checkout does. An empty options list removes them.`,
    {
      ...subArg,
      product_id: z.uuid(),
      label: z.string().trim().max(40).optional().describe('This product\'s own choice label, e.g. "Pay in full"'),
      options: z.array(z.object({ product_id: z.uuid(), label: z.string().trim().max(40).optional() })).max(MAX_PAYMENT_OPTIONS),
    },
    async ({ sub_account_id, product_id, label, options }) => {
      const a = await account(sub_account_id, true);
      const saved = await ctx.as((tx) =>
        setPaymentOptions(tx, a.scope.subAccountId, product_id, options.length ? { label: label ?? "", options: options.map((o) => ({ productId: o.product_id, label: o.label ?? "" })) } : null),
      );
      return { productId: product_id, saved, choices: saved ? await preview(a.scope.subAccountId, product_id) : [], checkoutUrl: `${(await ctx.audience(a.scope.subAccountId)).links}/pay/${product_id}` };
    },
  );
}
