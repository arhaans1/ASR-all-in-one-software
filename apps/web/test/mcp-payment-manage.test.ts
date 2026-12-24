import { beforeEach, describe, expect, it, vi } from "vitest";

// The payments management tools, with the core steps replaced: checks the account check before id-only steps,
// that provider steps run as the trusted server step after the person's request, and the replies.
vi.mock("server-only", () => ({}));
const calls: string[] = [];
let inAccount = true;
let processStatus = "succeeded";
let gateways = [{ provider: "razorpay" }];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getSubscriptionInAccount: async () => (inAccount ? { id: "s1" } : null),
    getOrderInAccount: async () => (inAccount ? { id: "o1" } : null),
    getRefundInAccount: async () => (inAccount ? { id: "r1" } : null),
    requestRefund: async (tx: string, _s: unknown, orderId: string, i: { amount?: number; revokeAccess: boolean }) => (calls.push(`${tx}:refund:${orderId}:${i.amount ?? "all"}:${i.revokeAccess}`), "r9"),
    processRefund: async (service: (fn: (tx: string) => Promise<unknown>) => Promise<unknown>, id: string) => (await service(async (tx) => calls.push(`${tx}:processRefund:${id}`)), { status: processStatus, error: processStatus === "failed" ? "Razorpay: no balance" : null }),
    requestSubscriptionCancel: async (tx: string, id: string, atEnd: boolean) => (calls.push(`${tx}:cancel:${id}:${atEnd}`), "requested"),
    processSubscriptionCancel: async (service: (fn: (tx: string) => Promise<unknown>) => Promise<unknown>, id: string) => (await service(async (tx) => calls.push(`${tx}:processCancel:${id}`)), { status: "period_end", error: null }),
    requestSubscriptionPause: async (tx: string, id: string, pause: boolean) => void calls.push(`${tx}:pause:${id}:${pause}`),
    processSubscriptionPause: async (service: (fn: (tx: string) => Promise<unknown>) => Promise<unknown>, id: string) => (await service(async (tx) => calls.push(`${tx}:processPause:${id}`)), processStatus === "failed" ? { status: "failed", error: "Razorpay: can't pause" } : { status: "paused", error: null }),
    subAccountRevenue: async (tx: string, sub: string, r: { preset: string; fromDay: string; toDay: string }) => (calls.push(`${tx}:revenue:${sub}:${r.preset}:${r.fromDay}:${r.toDay}`), { currency: "INR", totals: { gross: 199900 } }),
    requestPlanChange: async (tx: string, id: string, p: string) => (calls.push(`${tx}:plan:${id}:${p}`), "cycle_end"),
    processPlanChange: async () => ({ status: "scheduled", error: null }),
    requestInvoice: async (tx: string, id: string) => (calls.push(`${tx}:invoice:${id}`), "inv1"),
    requestCreditNote: async (tx: string, id: string) => (calls.push(`${tx}:creditNote:${id}`), "cn1"),
    duplicateProduct: async () => ({ id: "p2", name: "Course (copy)" }),
    listPaymentAccounts: async () => gateways,
    disconnectPaymentAccount: async (tx: string, _s: string, p: string) => (calls.push(`${tx}:disconnect:${p}`), (gateways = [])),
    deleteMetaDataset: async (tx: string, _s: string, id: string) => void calls.push(`${tx}:deleteDataset:${id}`),
    listSubscriptions: async () => [{ id: "s1", productId: "p1", productName: "Club", contactId: "c1", provider: "razorpay", billing: "subscription", status: "past_due", amount: 99900, currency: "INR", interval: "month", intervalCount: 1, paidCount: 3, totalCount: null, trialEndsAt: null, currentPeriodEnd: new Date("2027-01-01T00:00:00Z"), cancelAtPeriodEnd: false, accessPausedAt: new Date("2026-12-01T00:00:00Z"), createdAt: new Date("2026-09-01T00:00:00Z") }],
    listPaymentFailures: async (tx: string, _s: string, o: { id?: string; openOnly?: boolean }) => (
      calls.push(`${tx}:failures:${o.id ?? "all"}:${o.openOnly ?? false}`),
      inAccount
        ? [{ id: "f1", subscriptionId: "s1", contactId: "c1", productName: "Club", provider: "razorpay", amount: 99900, currency: "INR", reason: null, failedAt: new Date("2026-12-01T00:00:00Z"), resolvedAt: null, emailedAt: null, subscriptionStatus: "past_due" }]
        : []
    ),
    requestPaymentRetryEmail: async (tx: string, id: string) => (calls.push(`${tx}:retryEmail:${id}`), "f1"),
    retryLink: (origin: string, id: string) => `${origin}/pay/retry/${id}.sig`,
  };
});

const { paymentManageTools } = await import("../src/lib/mcp/tools-payments-manage");
const SUB = "11111111-2222-4333-8444-555555555555";

function setup(level = "admin", modules = ["payments", "funnels"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    audience: async () => ({ links: "https://crm.example.test", pages: null, app: "https://crm.example.test", own: false }),
    // "user" marks steps run as the person (RLS), "service" the trusted server step.
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn("user"),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn("service"),
    account: async () => ({ level, modules, features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  paymentManageTools(tool, ctx as never);
  return (name: string, args: Record<string, unknown>) => tools.get(name)!({ sub_account_id: SUB, ...args });
}

describe("MCP payments management tools", () => {
  beforeEach(() => {
    calls.length = 0;
    inAccount = true;
    processStatus = "succeeded";
    gateways = [{ provider: "razorpay" }];
  });

  it("refunds as the person, then sends it as the server step; a provider failure is the tool's error", async () => {
    const run = setup("user");
    expect(await run("refund_order", { order_id: "o1", amount: 500, revoke_access: false })).toMatchObject({ refundId: "r9", status: "succeeded" });
    expect(calls).toEqual(["user:refund:o1:500:false", "service:processRefund:r9"]);
    processStatus = "failed";
    await expect(run("refund_order", { order_id: "o1", revoke_access: true })).rejects.toThrow("Razorpay: no balance");
  });

  it("cancels and changes plans only for subscriptions in this account", async () => {
    const run = setup();
    expect(await run("cancel_subscription", { subscription_id: "s1", when: "period_end" })).toMatchObject({ status: "period_end" });
    expect(await run("change_subscription_plan", { subscription_id: "s1", product_id: "p3" })).toMatchObject({ status: "scheduled" });
    expect(calls).toEqual(["user:cancel:s1:true", "service:processCancel:s1", "user:plan:s1:p3"]);
    inAccount = false;
    await expect(run("cancel_subscription", { subscription_id: "s1", when: "now" })).rejects.toThrow(/No subscription/);
    await expect(run("issue_order_invoice", { order_id: "o1" })).rejects.toThrow(/No order/);
    await expect(run("issue_credit_note", { refund_id: "r1" })).rejects.toThrow(/No refund/);
    expect(calls).toHaveLength(3);
  });

  it("issues invoices and credit notes with links, duplicates products, and lists subscriptions in rupees", async () => {
    const run = setup();
    expect(await run("issue_order_invoice", { order_id: "o1" })).toEqual({ invoiceId: "inv1", url: `https://crm.example.test/s/${SUB}/payments/invoices/inv1` });
    expect(await run("issue_credit_note", { refund_id: "r1" })).toEqual({ creditNoteId: "cn1", url: `https://crm.example.test/s/${SUB}/payments/credit-notes/cn1` });
    expect(await run("duplicate_product", { product_id: "p1" })).toMatchObject({ id: "p2", checkoutUrl: "https://crm.example.test/pay/p2" });
    const [s] = (await run("list_subscriptions", { limit: 50 })) as { price: unknown; statusLabel: string; payments: unknown }[];
    expect(s).toMatchObject({ price: { amount: 999, currency: "INR" }, statusLabel: "Payment failed", payments: { made: 3, of: null } });
  });

  it("lists failed payments and access paused, and resends the pay link only for this account's failures", async () => {
    const run = setup();
    const [s] = (await run("list_subscriptions", { limit: 50 })) as { accessPaused: boolean }[];
    expect(s).toMatchObject({ accessPaused: true, accessPausedAt: "2026-12-01T00:00:00.000Z" });
    const [f] = (await run("list_payment_failures", { open_only: true, limit: 50 })) as Record<string, unknown>[];
    expect(f).toMatchObject({ id: "f1", amount: { amount: 999, currency: "INR" }, status: "unpaid", failedAt: "2026-12-01T00:00:00.000Z" });
    expect(await run("send_payment_retry_link", { failure_id: "f1" })).toMatchObject({ status: "queued", failureId: "f1", payLink: "https://crm.example.test/pay/retry/s1.sig" });
    expect(await run("send_payment_retry_link", { subscription_id: "s1" })).toMatchObject({ failureId: "f1" });
    expect(calls).toEqual(["user:failures:all:true", "user:failures:f1:false", "user:retryEmail:f1", "user:failures:f1:false", "user:retryEmail:s1", "user:failures:f1:false"]);
    await expect(run("send_payment_retry_link", {})).rejects.toThrow(/failure_id or subscription_id/);
    inAccount = false;
    calls.length = 0;
    await expect(run("send_payment_retry_link", { failure_id: "f1" })).rejects.toThrow(/No failed payment/);
    await expect(run("send_payment_retry_link", { subscription_id: "s1" })).rejects.toThrow(/No subscription/);
    expect(calls.filter((c) => c.includes("retryEmail"))).toEqual([]);
  });

  it("disconnects a connected gateway only, and deletes datasets for admins", async () => {
    const run = setup();
    await expect(run("disconnect_payment_gateway", { provider: "stripe" })).rejects.toThrow(/isn't connected/);
    expect(await run("disconnect_payment_gateway", { provider: "razorpay" })).toEqual({ ok: true, disconnected: "razorpay" });
    await expect(setup("user")("delete_meta_dataset", { dataset_id: "d1" })).rejects.toThrow(/Only admins/);
    await run("delete_meta_dataset", { dataset_id: "d1" });
    expect(calls).toEqual(["user:disconnect:razorpay", "user:deleteDataset:d1"]);
  });

  it("pauses and resumes as the person, then at the gateway; only subscriptions in this account", async () => {
    const run = setup();
    expect(await run("pause_subscription", { subscription_id: "s1", paused: true })).toMatchObject({ status: "paused" });
    expect(await run("pause_subscription", { subscription_id: "s1", paused: false })).toMatchObject({ message: "Subscription resumed." });
    expect(calls).toEqual(["user:pause:s1:true", "service:processPause:s1", "user:pause:s1:false", "service:processPause:s1"]);
    processStatus = "failed";
    await expect(run("pause_subscription", { subscription_id: "s1", paused: true })).rejects.toThrow("Razorpay: can't pause");
    inAccount = false;
    calls.length = 0;
    await expect(run("pause_subscription", { subscription_id: "s1", paused: true })).rejects.toThrow(/No subscription/);
    expect(calls).toEqual([]);
  });

  it("reads the Revenue report for a preset or a custom range, as the person", async () => {
    const run = setup("user");
    expect(await run("get_revenue_report", { range: "this_month" })).toMatchObject({ currency: "INR", amountsIn: "paise", url: `https://crm.example.test/s/${SUB}/payments/revenue` });
    await run("get_revenue_report", { from: "2026-04-01", to: "2026-06-30" });
    expect(calls[0]).toMatch(new RegExp(`^user:revenue:${SUB}:this_month:`));
    expect(calls[1]).toBe(`user:revenue:${SUB}:custom:2026-04-01:2026-06-30`);
    await expect(run("get_revenue_report", { from: "2026-04-01" })).rejects.toThrow(/both from and to/);
  });

  it("needs the Payments module", async () => {
    await expect(setup("admin", ["funnels"])("list_refunds", { limit: 5 })).rejects.toThrow(/isn't turned on/);
  });
});
