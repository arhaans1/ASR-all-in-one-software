import "server-only";
import {
  deleteMetaDataset,
  disconnectPaymentAccount,
  duplicateProduct,
  getOrderInAccount,
  getRefundInAccount,
  getSubscriptionInAccount,
  listCreditNotes,
  listInvoices,
  listPaymentAccounts,
  listPaymentFailures,
  listRefunds,
  listSubscriptions,
  parseRevenueRange,
  PAYMENT_PROVIDERS,
  processPlanChange,
  processRefund,
  processSubscriptionCancel,
  processSubscriptionPause,
  RANGE_PRESETS,
  requestCreditNote,
  requestInvoice,
  requestPaymentRetryEmail,
  requestPlanChange,
  requestRefund,
  retryLink,
  requestSubscriptionCancel,
  requestSubscriptionPause,
  subAccountRevenue,
  SUBSCRIPTION_STATUSES,
  UserFacingError,
  type ProviderKey,
} from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { iso, subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Payments, the rest of the Payments page (standing rule: every action a person can take works from MCP): orders'
 * refunds, subscriptions (cancel, pause or resume, change plan), the Revenue report, GST invoices and credit notes issued by hand, duplicating a product,
 * disconnecting a gateway, and deleting a Meta dataset. Same core steps and checks as the app's actions: the Payments
 * module, RLS (payments.refund / payments.manage in the database), and the provider calls run as the trusted server
 * step after the person's request was recorded. Every record id is checked to be in the account first.
 */
export function paymentManageTools(tool: ToolFn, ctx: McpCtx) {
  const base = (sub: string) => `${ctx.origin}/s/${sub}/payments`;
  const account = async (sub: string | undefined) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "payments");
    return a;
  };
  const money = (paise: number, currency: string) => ({ amount: paise / 100, currency });

  tool(
    "list_subscriptions",
    "A client account's subscriptions and instalment plans, newest first, optionally for one contact: product, buyer, status (pending = checkout started, active, past_due = payment failed, cancelled, completed), price, payments made, the current period's end and whether it ends then.",
    { ...subArg, contact_id: z.uuid().optional(), limit: z.number().int().min(1).max(200).default(50) },
    async ({ sub_account_id, contact_id, limit }) => {
      const a = await account(sub_account_id);
      const rows = await ctx.as((tx) => listSubscriptions(tx, a.scope.subAccountId, { contactId: contact_id, limit }));
      return rows.map((s) => ({
        id: s.id,
        product: { id: s.productId, name: s.productName },
        contactId: s.contactId,
        provider: s.provider,
        billing: s.billing,
        status: s.status,
        statusLabel: SUBSCRIPTION_STATUSES[s.status as keyof typeof SUBSCRIPTION_STATUSES] ?? s.status,
        price: money(s.amount, s.currency),
        every: `${s.intervalCount} ${s.interval}`,
        payments: { made: s.paidCount, of: s.totalCount },
        trialEndsAt: iso(s.trialEndsAt),
        currentPeriodEnd: iso(s.currentPeriodEnd),
        endsAtPeriodEnd: s.cancelAtPeriodEnd,
        /** A payment failed: the course/community access it gave is paused until it's paid. */
        accessPaused: s.accessPausedAt !== null,
        accessPausedAt: iso(s.accessPausedAt),
        createdAt: iso(s.createdAt),
      }));
    },
    { readOnly: true },
  );

  tool(
    "list_payment_failures",
    "Failed recurring payments (instalments and subscription renewals) of a client account, newest first, optionally for one contact or subscription: product, amount, when it failed, the provider's reason, whether the buyer was emailed the pay link, and whether it was paid later (resolvedAt). While a subscription is past_due its course and community access is paused.",
    {
      ...subArg,
      contact_id: z.uuid().optional(),
      subscription_id: z.uuid().optional(),
      open_only: z.boolean().default(false).describe("Only the ones not paid yet"),
      limit: z.number().int().min(1).max(200).default(50),
    },
    async ({ sub_account_id, contact_id, subscription_id, open_only, limit }) => {
      const a = await account(sub_account_id);
      const rows = await ctx.as((tx) => listPaymentFailures(tx, a.scope.subAccountId, { contactId: contact_id, subscriptionId: subscription_id, openOnly: open_only, limit }));
      return rows.map((f) => ({
        id: f.id,
        subscriptionId: f.subscriptionId,
        contactId: f.contactId,
        product: f.productName,
        provider: f.provider,
        amount: money(f.amount, f.currency),
        reason: f.reason,
        failedAt: iso(f.failedAt),
        payLinkEmailedAt: iso(f.emailedAt),
        resolvedAt: iso(f.resolvedAt),
        status: f.resolvedAt ? "paid_later" : "unpaid",
        subscriptionStatus: f.subscriptionStatus,
      }));
    },
    { readOnly: true },
  );

  tool(
    "send_payment_retry_link",
    "Email the buyer the \"Pay now\" link for a failed recurring payment again (needs permission to manage payments). Pass a failure id (list_payment_failures) or a subscription id (its latest unpaid failure). The email goes from the account's own email within a minute and is saved in the conversation. Only when the user asks.",
    { ...subArg, failure_id: z.uuid().optional(), subscription_id: z.uuid().optional() },
    async ({ sub_account_id, failure_id, subscription_id }) => {
      const id = failure_id ?? subscription_id;
      if (!id) throw new UserFacingError("Pass failure_id or subscription_id.");
      const a = await account(sub_account_id);
      const sent = await ctx.as(async (tx) => {
        const found = failure_id
          ? (await listPaymentFailures(tx, a.scope.subAccountId, { id: failure_id, limit: 1 }))[0]
          : await getSubscriptionInAccount(tx, a.scope.subAccountId, id);
        if (!found) throw new UserFacingError(failure_id ? "No failed payment with that id in this account." : "No subscription with that id in this account.");
        const failureId = await requestPaymentRetryEmail(tx, id);
        const [f] = await listPaymentFailures(tx, a.scope.subAccountId, { id: failureId, limit: 1 });
        return f!;
      });
      return { status: "queued", failureId: sent.id, subscriptionId: sent.subscriptionId, payLink: retryLink((await ctx.audience(a.scope.subAccountId)).links ?? ctx.origin, sent.subscriptionId), message: "The pay link email goes to the buyer within a minute." };
    },
  );

  tool(
    "list_refunds",
    "Refunds of a client account (or of one order), newest first: amount, reason, status (requested, succeeded, failed), the error when it failed, and whether access was taken away. Credit notes issued for them are in list_tax_invoices.",
    { ...subArg, order_id: z.uuid().optional(), limit: z.number().int().min(1).max(200).default(50) },
    async ({ sub_account_id, order_id, limit }) => {
      const a = await account(sub_account_id);
      const rows = await ctx.as((tx) => listRefunds(tx, a.scope.subAccountId, { orderId: order_id, limit }));
      return rows.map((r) => ({ id: r.id, orderId: r.orderId, ...money(r.amount, r.currency), reason: r.reason, status: r.status, error: r.error, revokeAccess: r.revokeAccess, createdAt: iso(r.createdAt) }));
    },
    { readOnly: true },
  );

  tool(
    "list_tax_invoices",
    "GST tax invoices and credit notes issued for the account's orders and refunds (number, date, total, currency), with links to open them in the app.",
    { ...subArg, limit: z.number().int().min(1).max(500).default(100) },
    async ({ sub_account_id, limit }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const [invoices, creditNotes] = await ctx.as((tx) => Promise.all([listInvoices(tx, sub, limit), listCreditNotes(tx, sub, limit)]));
      return {
        invoices: invoices.map((i) => ({ id: i.id, orderId: i.orderId, number: i.number, issuedAt: iso(i.issuedAt), ...money(i.total, i.currency), url: `${base(sub)}/invoices/${i.id}` })),
        creditNotes: creditNotes.map((c) => ({ id: c.id, invoiceId: c.invoiceId, refundId: c.refundId, number: c.number, issuedAt: iso(c.issuedAt), ...money(c.total, c.currency), cancelled: !!c.cancelledAt, url: `${base(sub)}/credit-notes/${c.id}` })),
      };
    },
    { readOnly: true },
  );

  tool(
    "refund_order",
    "Refund a paid order through its gateway with the client's own keys (needs the refund permission). amount in rupees (or the currency's main unit); leave out for everything not refunded yet. revoke_access (full refunds) takes away the course and community the order gave. Money leaves the client's account: only when the user clearly asks.",
    { ...subArg, order_id: z.uuid(), amount: z.number().positive().optional(), reason: z.string().max(500).optional(), revoke_access: z.boolean().default(false) },
    async ({ sub_account_id, order_id, amount, reason, revoke_access }) => {
      const a = await account(sub_account_id);
      const refundId = await ctx.as((tx) => requestRefund(tx, a.scope, order_id, { amount, reason, revokeAccess: revoke_access }));
      const result = await processRefund(ctx.service, refundId);
      if (result.status === "failed") throw new UserFacingError(result.error ?? "The refund didn't go through.");
      return { refundId, status: result.status, message: "Refund sent. It usually reaches the buyer in 5–7 working days." };
    },
    { destructive: true },
  );

  tool(
    "cancel_subscription",
    "Cancel a buyer's subscription or instalment plan at the gateway (needs permission to manage payments): at the end of the paid period (default) or now. Only when the user clearly asks.",
    { ...subArg, subscription_id: z.uuid(), when: z.enum(["period_end", "now"]).default("period_end") },
    async ({ sub_account_id, subscription_id, when }) => {
      const a = await account(sub_account_id);
      const asked = await ctx.as(async (tx) => {
        if (!(await getSubscriptionInAccount(tx, a.scope.subAccountId, subscription_id))) throw new UserFacingError("No subscription with that id in this account.");
        return requestSubscriptionCancel(tx, subscription_id, when === "period_end");
      });
      if (asked === "cancelled") return { status: "cancelled", message: "Subscription cancelled." };
      const result = await processSubscriptionCancel(ctx.service, subscription_id);
      if (result.status === "failed") throw new UserFacingError(result.error ?? "The cancellation didn't go through.");
      return { status: result.status, message: result.status === "period_end" ? "Cancelled. It ends at the end of the paid period." : "Subscription cancelled." };
    },
    { destructive: true },
  );

  tool(
    "pause_subscription",
    "Pause (paused: true) or resume (paused: false) a buyer's subscription at the gateway, like Pause / Resume on the Payments page (docs/PAYMENTS.md \"Pausing\"): no charges while it's paused. Needs permission to manage payments. Only when the user clearly asks.",
    { ...subArg, subscription_id: z.uuid(), paused: z.boolean().default(true) },
    async ({ sub_account_id, subscription_id, paused }) => {
      const a = await account(sub_account_id);
      await ctx.as(async (tx) => {
        if (!(await getSubscriptionInAccount(tx, a.scope.subAccountId, subscription_id))) throw new UserFacingError("No subscription with that id in this account.");
        await requestSubscriptionPause(tx, subscription_id, paused);
      });
      const result = await processSubscriptionPause(ctx.service, subscription_id);
      if (result.status === "failed") throw new UserFacingError(result.error ?? (paused ? "The pause didn't go through." : "The resume didn't go through."));
      return { status: result.status, message: paused ? "Subscription paused. No payments until it's resumed." : "Subscription resumed." };
    },
    { destructive: true },
  );

  tool(
    "get_revenue_report",
    `The Payments > Revenue report for a client account: gross, net (after refunds), GST, one-time vs recurring, orders, refunds, courses sold, average order, the change from the previous period of the same length, revenue by month, by product and by sales role, and subscriptions and instalment plans (active, MRR, expected charges). Range: a preset (${Object.keys(RANGE_PRESETS).join(", ")}; default 30d) or from + to (YYYY-MM-DD, India time, up to 3 years, not in the future). Money is in the main currency's smallest unit (paise for INR).`,
    {
      ...subArg,
      range: z.enum(Object.keys(RANGE_PRESETS) as [keyof typeof RANGE_PRESETS]).optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    },
    async ({ sub_account_id, range, from, to }) => {
      const a = await account(sub_account_id);
      if ((from && !to) || (to && !from)) throw new UserFacingError("Give both from and to, or a range.");
      const r = parseRevenueRange(range ? { range } : from && to ? { from, to } : {});
      const report = await ctx.as((tx) => subAccountRevenue(tx, a.scope.subAccountId, r));
      return { ...report, amountsIn: report.currency === "INR" ? "paise" : "smallest currency unit", url: `${base(a.scope.subAccountId)}/revenue` };
    },
  );

  tool(
    "change_subscription_plan",
    "Switch a buyer's subscription to another plan in the same plan group (update_product plan_group), at the gateway. A dearer plan starts now and the gateway charges the difference; a cheaper one starts at the next renewal.",
    { ...subArg, subscription_id: z.uuid(), product_id: z.uuid().describe("The new plan (a subscription product in the same plan group)") },
    async ({ sub_account_id, subscription_id, product_id }) => {
      const a = await account(sub_account_id);
      await ctx.as(async (tx) => {
        if (!(await getSubscriptionInAccount(tx, a.scope.subAccountId, subscription_id))) throw new UserFacingError("No subscription with that id in this account.");
        await requestPlanChange(tx, subscription_id, product_id);
      });
      const result = await processPlanChange(ctx.service, subscription_id);
      if (result.status === "failed") throw new UserFacingError(result.error ?? "The plan change didn't go through.");
      return { status: result.status, message: result.status === "changed" ? "Plan changed. The gateway charges the difference." : "Done. The new plan starts at the next renewal." };
    },
  );

  tool(
    "issue_order_invoice",
    "Issue the GST tax invoice for a paid order that has none (e.g. paid before the business profile was complete). Needs GSTIN, legal name and address in the business profile and GST ticked on the product.",
    { ...subArg, order_id: z.uuid() },
    async ({ sub_account_id, order_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const id = await ctx.as(async (tx) => {
        if (!(await getOrderInAccount(tx, sub, order_id))) throw new UserFacingError("No order with that id in this account.");
        return requestInvoice(tx, order_id);
      });
      return { invoiceId: id, url: `${base(sub)}/invoices/${id}` };
    },
  );

  tool(
    "issue_credit_note",
    "Issue the GST credit note for a refund that went through after its order got a tax invoice (refunds made before the invoice existed). refund_id from list_refunds.",
    { ...subArg, refund_id: z.uuid() },
    async ({ sub_account_id, refund_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const id = await ctx.as(async (tx) => {
        if (!(await getRefundInAccount(tx, sub, refund_id))) throw new UserFacingError("No refund with that id in this account.");
        return requestCreditNote(tx, refund_id);
      });
      return { creditNoteId: id, url: `${base(sub)}/credit-notes/${id}` };
    },
  );

  tool(
    "duplicate_product",
    "Copy a product (price, billing, access, checkout settings) as a new product, listed with the others; it gets its own checkout link.",
    { ...subArg, product_id: z.uuid() },
    async ({ sub_account_id, product_id }) => {
      const a = await account(sub_account_id);
      const copy = await ctx.as((tx) => duplicateProduct(tx, a.scope, product_id));
      return { id: copy.id, name: copy.name, checkoutUrl: `${(await ctx.audience(a.scope.subAccountId)).links}/pay/${copy.id}`, next: "Change it with update_product." };
    },
  );

  tool(
    "disconnect_payment_gateway",
    "Disconnect a client account's payment gateway: its saved keys are deleted, so its checkouts stop taking payments and refunds or subscription changes through it stop working until it's connected again. Only when the user clearly asks.",
    { ...subArg, provider: z.string().describe("The gateway, as get_payment_gateway_status lists it (e.g. razorpay, stripe)") },
    async ({ sub_account_id, provider }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const connected = await listPaymentAccounts(tx, sub);
        if (!connected.some((c) => c.provider === provider)) throw new UserFacingError(`${PAYMENT_PROVIDERS[provider as ProviderKey] ?? provider} isn't connected in this account.`);
        await disconnectPaymentAccount(tx, sub, provider as ProviderKey);
        if ((await listPaymentAccounts(tx, sub)).some((c) => c.provider === provider)) throw new UserFacingError("Your role doesn't allow disconnecting payment gateways here.");
        return { ok: true, disconnected: provider };
      });
    },
    { destructive: true },
  );

  tool(
    "delete_meta_dataset",
    "Remove a Meta dataset (pixel) from a client account (admins). The site-wide setting falls back to none, and funnels using it stop loading the Pixel. dataset_id from list_meta_datasets.",
    { ...subArg, dataset_id: z.uuid() },
    async ({ sub_account_id, dataset_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "funnels", { admin: "Only admins can change tracking." });
      await ctx.as((tx) => deleteMetaDataset(tx, a.scope.subAccountId, dataset_id));
      return { ok: true };
    },
    { destructive: true },
  );
}
