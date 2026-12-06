import "server-only";
import { createProduct, CURRENCIES, getProduct, listPaymentAccounts, listProducts, setProductAccess, setProductStatus, updateProduct, UserFacingError } from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

const ADMIN_ONLY = "Only admins can add or change products.";
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** What create_product and update_product can set; only what's passed changes. */
const productShape = {
  description: z.string().max(2000).nullable().optional(),
  price: z.number().min(1).max(1_000_000).optional().describe("In rupees (or the currency's main unit), e.g. 699; on a subscription, the price per period; on instalments, each instalment"),
  currency: z.enum(CURRENCIES).optional().describe("Default INR"),
  billing: z.enum(["one_time", "subscription", "instalments"]).optional().describe("Default one_time"),
  interval: z.enum(["week", "month", "year"]).optional().describe("subscription / instalments: how often to charge"),
  interval_count: z.number().int().min(1).max(12).optional().describe("Every N intervals, e.g. 3 with month = quarterly (yearly plans: 1)"),
  instalment_count: z.number().int().min(2).max(60).optional(),
  trial_days: z.number().int().min(1).max(365).nullable().optional().describe("subscription: free days before the first charge"),
  end_revokes_access: z.boolean().optional().describe("subscription / instalments: access ends when payments stop"),
  plan_group: z.string().max(60).nullable().optional().describe("Subscriptions in the same group can switch plans (e.g. monthly ↔ yearly)"),
  provider: z.enum(["razorpay", "stripe"]).optional().describe("Default: the connected gateway (Razorpay first)"),
  tags: z.array(z.string()).max(20).optional().describe("Added to the buyer"),
  success_message: z.string().max(1000).nullable().optional().describe("Shown after paying (when there is no redirect)"),
  redirect_url: z.string().max(500).nullable().optional().describe("https page buyers go to after paying, e.g. a funnel's thank-you page"),
  course_id: z.uuid().nullable().optional().describe("Buying gives this course (and its group)"),
  community_id: z.uuid().nullable().optional().describe("Buying gives this community or group"),
  gst_applicable: z.boolean().optional().describe("INR only"),
  gst_inclusive: z.boolean().optional().describe("The price includes GST"),
  hsn_sac: z.string().nullable().optional(),
  sales_role: z.enum(["l1", "course", "upsell", "bump", "subscription", "other"]).nullable().optional().describe("For revenue reports"),
  status: z.enum(["active", "archived"]).optional().describe("archived stops new sales"),
};
type ProductArgs = { name?: string } & { [K in keyof typeof productShape]?: z.infer<(typeof productShape)[K]> };

const defined = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

/**
 * Products and their checkout links as tools: the Payments page's product form in one call. Admin-only like
 * the app (products_write is can_manage_sub_account); runs as the person, so RLS applies and the audit trigger
 * logs it. One product has one price: a second price (e.g. yearly next to monthly) is a second product, linked
 * with plan_group so subscribers can switch.
 */
export function productTools(tool: ToolFn, ctx: McpCtx) {
  async function admin(subAccountId?: string) {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, "payments", { admin: ADMIN_ONLY });
    return a;
  }

  async function out(tx: UserTx, sub: string, productId: string) {
    const p = await getProduct(tx, sub, productId);
    if (!p) throw new UserFacingError("No product with that id in this client account.");
    return {
      id: p.id,
      name: p.name,
      price: p.amount / 100,
      currency: p.currency,
      provider: p.provider,
      status: p.status,
      billing: p.billing,
      interval: p.billingInterval,
      intervalCount: p.billingIntervalCount,
      instalmentCount: p.instalmentCount,
      trialDays: p.trialDays,
      planGroup: p.planGroup,
      courseId: p.courseId,
      communityId: p.communityId,
      redirectUrl: p.redirectUrl,
      gstApplicable: p.gstApplicable,
      gstInclusive: p.gstInclusive,
      checkoutUrl: `${ctx.origin}/pay/${p.id}`,
      adminUrl: `${ctx.origin}/s/${sub}/payments`,
    };
  }

  async function save(tx: UserTx, a: Awaited<ReturnType<typeof admin>>, productId: string | null, args: ProductArgs) {
    const sub = a.scope.subAccountId;
    const p = productId ? await getProduct(tx, sub, productId) : null;
    if (productId && !p) throw new UserFacingError("No product with that id in this client account.");
    const accounts = await listPaymentAccounts(tx, sub);
    const provider: "razorpay" | "stripe" = args.provider ?? (p?.provider as "razorpay" | "stripe" | undefined) ?? ((accounts.find((x) => x.provider === "razorpay") ?? accounts[0])?.provider as "razorpay" | "stripe" | undefined) ?? "razorpay";
    const price = args.price ?? (p ? p.amount / 100 : undefined);
    if (price === undefined) throw new UserFacingError("Give the product a price.");
    const billing = args.billing ?? (p?.billing as ProductArgs["billing"]) ?? "one_time";
    const recurring = billing !== "one_time";
    const input = {
      name: args.name ?? p!.name,
      description: args.description !== undefined ? args.description : (p?.description ?? null),
      price,
      currency: args.currency ?? (p?.currency as (typeof CURRENCIES)[number] | undefined) ?? "INR",
      provider,
      tags: args.tags ?? p?.tags ?? [],
      successMessage: args.success_message !== undefined ? args.success_message : (p?.successMessage ?? null),
      redirectUrl: args.redirect_url !== undefined ? args.redirect_url : (p?.redirectUrl ?? null),
      courseId: args.course_id !== undefined ? args.course_id : (p?.courseId ?? null),
      communityId: args.community_id !== undefined ? args.community_id : (p?.communityId ?? null),
      billing,
      ...(recurring
        ? {
            billingInterval: args.interval ?? (p?.billingInterval as "month" | null | undefined) ?? null,
            billingIntervalCount: args.interval_count ?? p?.billingIntervalCount ?? 1,
            instalmentCount: args.instalment_count ?? p?.instalmentCount ?? null,
            trialDays: args.trial_days !== undefined ? args.trial_days : (p?.trialDays ?? null),
            planGroup: args.plan_group !== undefined ? args.plan_group : (p?.planGroup ?? null),
            ...defined({ endRevokesAccess: args.end_revokes_access }),
          }
        : {}),
      ...defined({ gstApplicable: args.gst_applicable, gstInclusive: args.gst_inclusive, hsnSac: args.hsn_sac, salesRole: args.sales_role }),
    };
    const id = p ? (await updateProduct(tx, sub, p.id, input), p.id) : await createProduct(tx, a.scope, input);
    if (args.status && args.status !== (p?.status ?? "active")) await setProductStatus(tx, sub, id, args.status);
    return id;
  }

  tool(
    "create_product",
    "Create a product with its price (INR by default): one-time, subscription (weekly / monthly / yearly, optional free trial) or instalments, what buying it gives (a course and/or a community), and where buyers go after paying. Idempotent: a product with the same name is updated instead (created: false). Returns the id and the checkout link (/pay/<id>) to use on pages and in messages.",
    { ...subArg, name: z.string().trim().min(1).max(200), ...productShape },
    async ({ sub_account_id, ...args }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const existing = (await listProducts(tx, sub)).find((p) => same(p.name, args.name));
        const id = await save(tx, a, existing?.id ?? null, args);
        return { created: !existing, ...(await out(tx, sub, id)) };
      });
    },
  );

  tool(
    "update_product",
    "Change a product: name, price, billing, access, redirect, GST or status (archived stops new sales). Only what's passed changes; people who already bought keep what they have.",
    { ...subArg, product_id: z.uuid(), name: z.string().trim().min(1).max(200).optional(), ...productShape },
    async ({ sub_account_id, product_id, ...args }) => {
      const a = await admin(sub_account_id);
      return ctx.as(async (tx) => {
        await save(tx, a, product_id, args);
        return out(tx, a.scope.subAccountId, product_id);
      });
    },
  );

  tool(
    "set_product_access",
    "What buying a product gives: a course (which brings its group) and/or a community or group. null removes it; left out stays as is. Applies to new purchases.",
    { ...subArg, product_id: z.uuid(), course_id: z.uuid().nullable().optional(), community_id: z.uuid().nullable().optional() },
    async ({ sub_account_id, product_id, course_id, community_id }) => {
      const a = await admin(sub_account_id);
      return ctx.as(async (tx) => {
        await setProductAccess(tx, a.scope.subAccountId, product_id, { courseId: course_id, communityId: community_id });
        return out(tx, a.scope.subAccountId, product_id);
      });
    },
  );
}
