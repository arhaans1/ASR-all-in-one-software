import "server-only";
import { clientOrigins, createCoupon, createProduct, CURRENCIES, deleteProduct, describeCoupon, gatewayTakes, getProduct, isRecurringProvider, listCoupons, connectedGateways, listProducts, PROVIDER_KEYS, setCouponStatus, setOrderBump, setProductAccess, setProductOffers, setProductStatus, updateCoupon, updateProduct, UserFacingError, zonedTimeToUtc, type ProviderKey } from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

const NEEDS_MANAGE = "You need permission to manage payments to add or change products.";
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
  provider: z.enum(PROVIDER_KEYS).optional().describe("Default: the connected gateway (Razorpay first). payu, cashfree and instamojo take one-time payments only (payu and instamojo: INR). paypal: USD, EUR, GBP, SGD or AUD, never INR or AED"),
  tags: z.array(z.string()).max(20).optional().describe("Added to the buyer"),
  success_message: z.string().max(1000).nullable().optional().describe("Shown after paying (when there is no redirect)"),
  redirect_url: z
    .string()
    .max(500)
    .nullable()
    .optional()
    .describe("https page buyers go to after paying: the funnel's next step, e.g. its thank-you or watch page (opened on the funnel's own verified domain when it has one, with the buyer known there)"),
  failed_url: z
    .string()
    .max(500)
    .nullable()
    .optional()
    .describe("https page buyers go to when the payment fails or is cancelled, e.g. a funnel's \"payment failed\" step with a button back to the checkout; null: the built-in page with a Try again button"),
  course_id: z.uuid().nullable().optional().describe("Buying gives this course (and its group)"),
  community_id: z.uuid().nullable().optional().describe("Buying gives this community or group"),
  saas_plan_id: z
    .uuid()
    .nullable()
    .optional()
    .describe("Sells a client plan (list_client_plans): a paid checkout creates a client account on this plan. Only in the agency's own account, by people who manage client plans; null makes it a normal product"),
  gst_applicable: z.boolean().optional().describe("INR only"),
  gst_inclusive: z.boolean().optional().describe("The price includes GST"),
  hsn_sac: z.string().nullable().optional(),
  sales_role: z.enum(["l1", "course", "upsell", "bump", "subscription", "other"]).nullable().optional().describe("For revenue reports"),
  stock_limit: z.number().int().min(1).max(1_000_000).nullable().optional().describe("Limited stock / seats: how many can be sold in all (null: unlimited); then it shows Sold out"),
  show_stock_left: z.boolean().optional().describe('Show "Only N left" on the checkout page'),
  quantity_max: z.number().int().min(2).max(100).nullable().optional().describe("One-time products: the most a buyer can choose per order (2-100) shows a quantity picker on the checkout; null: one each"),
  status: z.enum(["active", "archived"]).optional().describe("archived stops new sales"),
  order_bump: z
    .object({ product_id: z.uuid(), headline: z.string().trim().max(200).nullable().optional(), description: z.string().trim().max(1000).nullable().optional() })
    .nullable()
    .optional()
    .describe("A tick-box on this product's checkout offering another product (same currency and gateway), e.g. { product_id, headline: \"Yes, add the workbook for ₹199\" }; null removes it"),
  upsell: z
    .object({ product_id: z.uuid(), headline: z.string().trim().max(200).nullable().optional(), description: z.string().trim().max(2000).nullable().optional() })
    .nullable()
    .optional()
    .describe("One-time products: offered once this one is paid (one click with Stripe, a new checkout with the other gateways); null removes the upsell and the downsell"),
  downsell: z
    .object({ product_id: z.uuid(), headline: z.string().trim().max(200).nullable().optional(), description: z.string().trim().max(2000).nullable().optional() })
    .nullable()
    .optional()
    .describe("Shown when the buyer says no to the upsell; needs an upsell; null removes it"),
};
type ProductArgs = { name?: string } & { [K in keyof typeof productShape]?: z.infer<(typeof productShape)[K]> };

/** The database's own checks on bumps and offers (same currency and gateway, one-time products...) as messages. */
async function checked<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === "22023" && cause.message) throw new UserFacingError(cause.message.charAt(0).toUpperCase() + cause.message.slice(1) + ".");
    throw error;
  }
}

const defined = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

/**
 * Products and their checkout links as tools: the Payments page's product form in one call. For people
 * who can manage payments, like the app (products_insert_manage / products_update_manage; deleting one, and products that
 * sell a client plan, stay with admins: products_write); runs as the person, so RLS applies and the audit trigger
 * logs it. One product has one price: a second price (e.g. yearly next to monthly) is a second product, linked
 * with plan_group so subscribers can switch.
 */
export function productTools(tool: ToolFn, ctx: McpCtx) {
  async function manager(subAccountId?: string) {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, "payments", { permission: { key: "payments.manage", message: NEEDS_MANAGE } });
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
      saasPlanId: p.saasPlanId,
      redirectUrl: p.redirectUrl,
      failedUrl: p.failedUrl ?? null,
      gstApplicable: p.gstApplicable,
      gstInclusive: p.gstInclusive,
      stockLimit: p.stockLimit,
      showStockLeft: p.showStockLeft,
      quantityMax: p.quantityMax,
      orderBump: p.bumpProductId ? { productId: p.bumpProductId, headline: p.bumpHeadline, description: p.bumpDescription } : null,
      upsell: p.upsellProductId ? { productId: p.upsellProductId, headline: p.upsellHeadline, description: p.upsellDescription } : null,
      downsell: p.downsellProductId ? { productId: p.downsellProductId, headline: p.downsellHeadline, description: p.downsellDescription } : null,
      checkoutUrl: `${(await clientOrigins(tx, sub, { preferred: ctx.origin })).links}/pay/${p.id}`,
      adminUrl: `${ctx.origin}/s/${sub}/payments`,
    };
  }

  /** Order bump, upsell and downsell: only what's passed changes (the upsell and downsell are saved together). */
  async function saveOffers(tx: UserTx, sub: string, id: string, p: Awaited<ReturnType<typeof getProduct>>, args: ProductArgs) {
    if (args.order_bump !== undefined) {
      const b = args.order_bump;
      await checked(() => setOrderBump(tx, sub, id, { bumpProductId: b?.product_id ?? null, headline: b?.headline ?? null, description: b?.description ?? null }));
    }
    if (args.upsell === undefined && args.downsell === undefined) return;
    const kept = (pid: string | null | undefined, headline: string | null | undefined, description: string | null | undefined) => (pid ? { product_id: pid, headline, description } : null);
    const up = args.upsell !== undefined ? args.upsell : kept(p?.upsellProductId, p?.upsellHeadline, p?.upsellDescription);
    const down = args.upsell === null ? null : args.downsell !== undefined ? args.downsell : kept(p?.downsellProductId, p?.downsellHeadline, p?.downsellDescription);
    await checked(() => setProductOffers(tx, sub, id, {
      upsellProductId: up?.product_id ?? null,
      upsellHeadline: up?.headline ?? null,
      upsellDescription: up?.description ?? null,
      downsellProductId: down?.product_id ?? null,
      downsellHeadline: down?.headline ?? null,
      downsellDescription: down?.description ?? null,
    }));
  }

  async function save(tx: UserTx, a: Awaited<ReturnType<typeof manager>>, productId: string | null, args: ProductArgs) {
    const sub = a.scope.subAccountId;
    const p = productId ? await getProduct(tx, sub, productId) : null;
    if (productId && !p) throw new UserFacingError("No product with that id in this client account.");
    const accounts = await connectedGateways(tx, sub);
    const price = args.price ?? (p ? p.amount / 100 : undefined);
    if (price === undefined) throw new UserFacingError("Give the product a price.");
    const billing = args.billing ?? (p?.billing as ProductArgs["billing"]) ?? "one_time";
    const recurring = billing !== "one_time";
    // Subscriptions and instalments default to a connected Razorpay, Stripe or PayPal (the other gateways are one-time only).
    const currency = args.currency ?? (p?.currency as (typeof CURRENCIES)[number] | undefined) ?? "INR";
    const usable = accounts.filter((x) => (!recurring || isRecurringProvider(x.provider)) && gatewayTakes(x.provider, currency));
    const provider: ProviderKey = args.provider ?? (p?.provider as ProviderKey | undefined) ?? ((usable.find((x) => x.provider === "razorpay") ?? usable[0])?.provider as ProviderKey | undefined) ?? "razorpay";
    const input = {
      name: args.name ?? p!.name,
      description: args.description !== undefined ? args.description : (p?.description ?? null),
      price,
      currency,
      provider,
      tags: args.tags ?? p?.tags ?? [],
      successMessage: args.success_message !== undefined ? args.success_message : (p?.successMessage ?? null),
      redirectUrl: args.redirect_url !== undefined ? args.redirect_url : (p?.redirectUrl ?? null),
      ...defined({ failedUrl: args.failed_url }),
      courseId: args.course_id !== undefined ? args.course_id : (p?.courseId ?? null),
      communityId: args.community_id !== undefined ? args.community_id : (p?.communityId ?? null),
      ...defined({ saasPlanId: args.saas_plan_id }),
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
      ...defined({ gstApplicable: args.gst_applicable, gstInclusive: args.gst_inclusive, hsnSac: args.hsn_sac, salesRole: args.sales_role, stockLimit: args.stock_limit, showStockLeft: args.show_stock_left, quantityMax: args.quantity_max }),
    };
    const id = await checked(async () => (p ? (await updateProduct(tx, sub, p.id, input), p.id) : await createProduct(tx, a.scope, input)));
    if (args.status && args.status !== (p?.status ?? "active")) await setProductStatus(tx, sub, id, args.status);
    await saveOffers(tx, sub, id, p, args);
    return id;
  }

  tool(
    "create_product",
    "Create a product with its price (INR by default): one-time, subscription (weekly / monthly / yearly, optional free trial) or instalments, what buying it gives (a course and/or a community), where buyers go after paying, and its order bump, upsell and downsell (create those products first). Idempotent: a product with the same name is updated instead (created: false). Returns the id and the checkout link (/pay/<id>) to use on pages and in messages.",
    { ...subArg, name: z.string().trim().min(1).max(200), ...productShape },
    async ({ sub_account_id, ...args }) => {
      const a = await manager(sub_account_id);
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
    "Change a product: name, price, billing, access, redirect, GST, order bump, upsell / downsell or status (archived stops new sales). Only what's passed changes; people who already bought keep what they have.",
    { ...subArg, product_id: z.uuid(), name: z.string().trim().min(1).max(200).optional(), ...productShape },
    async ({ sub_account_id, product_id, ...args }) => {
      const a = await manager(sub_account_id);
      return ctx.as(async (tx) => {
        await save(tx, a, product_id, args);
        return out(tx, a.scope.subAccountId, product_id);
      });
    },
  );

  tool(
    "delete_product",
    "Delete a product nobody has bought (a test product, a mistake). One with paid or refunded orders or a subscription can't be deleted: archive it with update_product status archived, which stops new sales and keeps its history. One that another product offers as its order bump, upsell or downsell has to be removed from that product first. Pages and links that showed it then show it as unavailable. Ask the user first.",
    { ...subArg, product_id: z.uuid() },
    async ({ sub_account_id, product_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "payments", { admin: "Only admins can delete products." });
      const gone = await ctx.as((tx) => deleteProduct(tx, a.scope.subAccountId, product_id));
      return { deleted: true, ...gone };
    },
    { destructive: true },
  );

  tool(
    "set_product_access",
    "What buying a product gives: a course (which brings its group) and/or a community or group. null removes it; left out stays as is. Applies to new purchases.",
    { ...subArg, product_id: z.uuid(), course_id: z.uuid().nullable().optional(), community_id: z.uuid().nullable().optional() },
    async ({ sub_account_id, product_id, course_id, community_id }) => {
      const a = await manager(sub_account_id);
      return ctx.as(async (tx) => {
        await setProductAccess(tx, a.scope.subAccountId, product_id, { courseId: course_id, communityId: community_id });
        return out(tx, a.scope.subAccountId, product_id);
      });
    },
  );
  // ── Coupons ──
  const couponOut = (c: Awaited<ReturnType<typeof listCoupons>>[number]) => ({
    id: c.id,
    code: c.code,
    discount: describeCoupon(c),
    kind: c.kind,
    value: c.kind === "percent" ? c.value : c.value / 100,
    currency: c.currency,
    productIds: c.productIds,
    maxRedemptions: c.maxRedemptions,
    startsAt: c.startsAt,
    expiresAt: c.expiresAt,
    oncePerCustomer: c.oncePerCustomer,
    status: c.status,
    redemptions: c.redemptions,
  });
  const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
  // Whole days in the account's time zone: from the start of the first, through the end of the last.
  const startOf = (d: string, tz: string) => zonedTimeToUtc(d, "00:00", tz);
  const endOf = (d: string, tz: string) => new Date(zonedTimeToUtc(d, "23:59", tz).getTime() + 59_999);
  async function coupons(subAccountId?: string) {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, "payments");
    return a;
  }

  tool(
    "list_coupons",
    "A client account's coupon codes: discount, which products, limits, status and how many paid orders used each.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await coupons(sub_account_id);
      return { coupons: (await ctx.as((tx) => listCoupons(tx, a.scope.subAccountId))).map(couponOut), url: `${ctx.origin}/s/${a.scope.subAccountId}/payments` };
    },
    { readOnly: true },
  );

  tool(
    "create_coupon",
    "Make a coupon code buyers type at checkout: percent off (1–100) or a fixed amount off (in rupees or the currency's main unit), for some products (only their lines are discounted, e.g. not the order bump) or the whole order, with an optional use limit, once per customer (one paid order per buyer email), first day and last day (in the account's time zone). Codes are stored in capitals. Idempotent: if the code already exists it is returned unchanged (created: false); change it with update_coupon.",
    {
      ...subArg,
      code: z.string().trim().regex(/^[A-Za-z0-9_-]{3,30}$/, "Use 3–30 letters, numbers, - or _"),
      kind: z.enum(["percent", "fixed"]),
      value: z.number().positive().describe("Percent (1–100), or the amount off, e.g. 200 for ₹200"),
      currency: z.enum(CURRENCIES).optional().describe("fixed: the currency (default INR)"),
      product_ids: z.array(z.uuid()).max(100).optional().describe("Only these products; leave out for all"),
      max_redemptions: z.number().int().min(1).max(1_000_000).optional(),
      expires_on: day.optional().describe("Last day it works, YYYY-MM-DD"),
      starts_on: day.optional().describe("First day it works, YYYY-MM-DD (leave out: straight away)"),
      once_per_customer: z.boolean().optional().describe("One paid order per buyer email with this code"),
    },
    async ({ sub_account_id, code, kind, value, currency, product_ids, max_redemptions, expires_on, starts_on, once_per_customer }) => {
      const a = await coupons(sub_account_id);
      const sub = a.scope.subAccountId;
      const tz = a.subAccount?.timezone || "Asia/Kolkata";
      return ctx.as(async (tx) => {
        const existing = (await listCoupons(tx, sub)).find((c) => c.code === code.toUpperCase());
        if (existing) return { created: false, ...couponOut(existing) };
        const id = await createCoupon(tx, a.scope, {
          code,
          kind,
          value,
          currency: kind === "fixed" ? (currency ?? "INR") : null,
          productIds: product_ids ?? [],
          maxRedemptions: max_redemptions ?? null,
          expiresAt: expires_on ? endOf(expires_on, tz) : null,
          startsAt: starts_on ? startOf(starts_on, tz) : null,
          oncePerCustomer: once_per_customer ?? false,
        });
        const row = (await listCoupons(tx, sub)).find((c) => c.id === id)!;
        return { created: true, ...couponOut(row) };
      });
    },
  );

  tool(
    "update_coupon",
    "Change a coupon: archive it (it stops working at checkout) or make it active again, and/or change its code, discount, products, use limit, once per customer, first day or last day. Only what's passed changes; null clears a limit or date. Paid orders keep the discount they got.",
    {
      ...subArg,
      coupon_id: z.uuid(),
      status: z.enum(["active", "archived"]).optional(),
      code: z.string().trim().regex(/^[A-Za-z0-9_-]{3,30}$/, "Use 3–30 letters, numbers, - or _").optional(),
      kind: z.enum(["percent", "fixed"]).optional(),
      value: z.number().positive().optional().describe("Percent (1–100), or the amount off, e.g. 200 for ₹200"),
      currency: z.enum(CURRENCIES).optional().describe("fixed: the currency"),
      product_ids: z.array(z.uuid()).max(100).optional().describe("Only these products; [] for all"),
      max_redemptions: z.number().int().min(1).max(1_000_000).nullable().optional(),
      expires_on: day.nullable().optional().describe("Last day it works, YYYY-MM-DD; null: no end"),
      starts_on: day.nullable().optional().describe("First day it works, YYYY-MM-DD; null: straight away"),
      once_per_customer: z.boolean().optional(),
    },
    async ({ sub_account_id, coupon_id, status, code, kind, value, currency, product_ids, max_redemptions, expires_on, starts_on, once_per_customer }) => {
      const a = await coupons(sub_account_id);
      const sub = a.scope.subAccountId;
      const tz = a.subAccount?.timezone || "Asia/Kolkata";
      return ctx.as(async (tx) => {
        const c = (await listCoupons(tx, sub)).find((x) => x.id === coupon_id);
        if (!c) throw new UserFacingError("No coupon with that id in this client account.");
        const changes = [code, kind, value, currency, product_ids, max_redemptions, expires_on, starts_on, once_per_customer].some((v) => v !== undefined);
        if (changes) {
          const k = kind ?? (c.kind as "percent" | "fixed");
          const same = k === c.kind;
          await updateCoupon(tx, sub, coupon_id, {
            code: code ?? c.code,
            kind: k,
            // A new kind needs a new value; otherwise the current one (fixed amounts are stored in the smallest unit).
            value: value ?? (same ? (c.kind === "fixed" ? c.value / 100 : c.value) : 0),
            currency: k === "fixed" ? (currency ?? (c.currency as (typeof CURRENCIES)[number] | null) ?? "INR") : null,
            productIds: product_ids ?? c.productIds,
            maxRedemptions: max_redemptions !== undefined ? max_redemptions : c.maxRedemptions,
            expiresAt: expires_on !== undefined ? (expires_on ? endOf(expires_on, tz) : null) : c.expiresAt,
            startsAt: starts_on !== undefined ? (starts_on ? startOf(starts_on, tz) : null) : c.startsAt,
            oncePerCustomer: once_per_customer ?? c.oncePerCustomer,
          });
        }
        if (status && status !== c.status) await setCouponStatus(tx, sub, coupon_id, status);
        return couponOut((await listCoupons(tx, sub)).find((x) => x.id === coupon_id)!);
      });
    },
  );
}
