import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createSubAccount,
  getOrderDetail,
  listTransactions,
  parseTransactionFilter,
  transactionQuery,
  transactionsCsvRows,
} from "../src";

describe("transaction filters from the address", () => {
  it("keeps known values, drops junk, and writes them back", () => {
    const f = parseTransactionFilter({ q: " ravi ", type: "refund", status: "nope", from: "2026-11-01", to: "2026-13-99", product: "not-a-uuid", gateway: "razorpay" });
    expect(f).toEqual({ q: "ravi", type: "refund", from: "2026-11-01", provider: "razorpay" });
    expect(transactionQuery(f, { page: 2 })).toBe("q=ravi&from=2026-11-01&type=refund&gateway=razorpay&page=2");
    expect(parseTransactionFilter({})).toEqual({});
  });
});

describe("Payments → Transactions (database, RLS)", () => {
  let t: TestDb;
  let owner: string;
  let stranger: string;
  let agencyId: string;
  let subAccountId: string;
  let otherSub: string;
  const ids: Record<string, string> = {};
  const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
  let ref = 0;

  async function order(o: { name: string; amount: number; at: string; status?: string; sub?: string; seq?: number; buyer?: string; payment?: string; refunded?: number; account?: string }) {
    const [row] = await t.admin.execute<{ id: string }>(sql`
      insert into orders (id, agency_id, sub_account_id, product_name, amount, currency, provider, provider_ref, provider_payment_id, status, paid_at, created_at, subscription_id, subscription_seq, refunded_amount, customer)
      values (gen_random_uuid(), ${agencyId}, ${o.account ?? subAccountId}, ${o.name}, ${o.amount}, 'INR', 'razorpay', ${`plink_${++ref}`}, ${o.payment ?? null},
        ${o.status ?? "paid"}, ${o.status && o.status !== "paid" && o.status !== "refunded" ? null : o.at}::timestamptz, ${o.at}::timestamptz,
        ${o.sub ?? null}, ${o.seq ?? null}, ${o.refunded ?? 0}, ${JSON.stringify({ name: o.buyer ?? "Ravi Kumar", email: `${(o.buyer ?? "Ravi Kumar").split(" ")[0]!.toLowerCase()}@buyer.test` })}::jsonb)
      returning id`);
    return row!.id;
  }
  async function plan(name: string, billing: "subscription" | "instalments") {
    const [row] = await t.admin.execute<{ id: string }>(sql`
      insert into subscriptions (id, agency_id, sub_account_id, product_name, provider, provider_ref, provider_subscription_id, billing, status, amount, currency, interval, interval_count, total_count, paid_count, customer)
      values (gen_random_uuid(), ${agencyId}, ${subAccountId}, ${name}, 'razorpay', ${`sub_ref_${++ref}`}, ${`sub_${ref}`}, ${billing}, 'active', 100000, 'INR', 'month', 1,
        ${billing === "instalments" ? 3 : null}, 1, ${JSON.stringify({ name: "Farah Khan", email: "farah@buyer.test" })}::jsonb)
      returning id`);
    return row!.id;
  }

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    stranger = await t.createUser("stranger@example.com");
    agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Yoga Co" }));
    otherSub = await as((tx) => createSubAccount(tx, { agencyId, name: "Other Co" }));
    const strangerAgency = await as((tx) => createAgency(tx, { name: "Other", slug: "other" }), stranger);
    await as((tx) => createSubAccount(tx, { agencyId: strangerAgency, name: "Stranger Co" }), stranger);

    ids.sale = await order({ name: "Yoga course", amount: 118000, at: "2026-11-20T10:00:00Z", payment: "pay_ABC123", refunded: 29500 });
    ids.old = await order({ name: "Starter guide", amount: 49900, at: "2026-10-01T10:00:00Z", buyer: "Meera Iyer" });
    // 00:10 on 4 November in India (still 3 November in UTC).
    ids.edge = await order({ name: "Starter guide", amount: 49900, at: "2026-11-03T18:40:00Z", buyer: "Meera Iyer" });
    await order({ name: "Starter guide", amount: 49900, at: "2026-11-21T10:00:00Z", status: "pending" });
    ids.failedOrder = await order({ name: "Starter guide", amount: 49900, at: "2026-11-22T10:00:00Z", status: "failed" });
    ids.club = await plan("Smile Club", "subscription");
    ids.aligner = await plan("Clear aligner plan", "instalments");
    ids.charge = await order({ name: "Smile Club", amount: 100000, at: "2026-11-15T10:00:00Z", sub: ids.club, seq: 2, buyer: "Farah Khan" });
    ids.instalment = await order({ name: "Clear aligner plan", amount: 100000, at: "2026-11-16T10:00:00Z", sub: ids.aligner, seq: 1, buyer: "Farah Khan" });
    await order({ name: "Hidden", amount: 1000, at: "2026-11-20T10:00:00Z", account: otherSub });
    const [r] = await t.admin.execute<{ id: string }>(sql`insert into refunds (id, agency_id, sub_account_id, order_id, amount, currency, source, status, reason, provider_refund_id, created_at)
      values (gen_random_uuid(), ${agencyId}, ${subAccountId}, ${ids.sale}, 29500, 'INR', 'app', 'succeeded', 'Session not needed', 'rfnd_XYZ', '2026-11-25T10:00:00Z') returning id`);
    ids.refund = r!.id;
    await t.admin.execute(sql`insert into subscription_payment_failures (agency_id, sub_account_id, subscription_id, provider, provider_ref, amount, currency, reason, failed_at)
      values (${agencyId}, ${subAccountId}, ${ids.club}, 'razorpay', 'pay_fail_1', 100000, 'INR', 'Card declined', '2026-11-28T10:00:00Z')`);
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it("lists every kind newest first, leaves out unpaid checkouts, and adds them up", async () => {
    const { rows, total, totals } = await as((tx) => listTransactions(tx, subAccountId));
    expect(rows.map((r) => [r.type, r.status, r.productName])).toEqual([
      ["failed", "failed", "Smile Club"],
      ["refund", "refunded", "Yoga course"],
      ["failed", "failed", "Starter guide"],
      ["sale", "partly_refunded", "Yoga course"],
      ["instalment", "paid", "Clear aligner plan"],
      ["subscription", "paid", "Smile Club"],
      ["sale", "paid", "Starter guide"],
      ["sale", "paid", "Starter guide"],
    ]);
    expect(total).toBe(8);
    // Collected: 1,180 + 1,000 + 1,000 + 499 + 499; refunded 295.
    expect(totals).toEqual([{ currency: "INR", count: 8, collected: 118000 + 100000 + 100000 + 49900 + 49900, refunded: 29500 }]);
    const refund = rows.find((r) => r.kind === "refund")!;
    expect(refund).toMatchObject({ orderId: ids.sale, paymentId: "rfnd_XYZ", reference: "pay_ABC123", note: "Session not needed", amount: 29500 });
    expect(rows.find((r) => r.type === "subscription")).toMatchObject({ subscriptionSeq: 2, subscriptionTotal: null });
    expect(rows.find((r) => r.type === "instalment")).toMatchObject({ subscriptionSeq: 1, subscriptionTotal: 3 });
    expect(rows[0]).toMatchObject({ kind: "failure", orderId: null, note: "Card declined", reference: expect.stringMatching(/^sub_\d+$/) });
  });

  it("pages through the full history", async () => {
    const first = await as((tx) => listTransactions(tx, subAccountId, {}, { limit: 3 }));
    const second = await as((tx) => listTransactions(tx, subAccountId, {}, { limit: 3, offset: 3 }));
    const third = await as((tx) => listTransactions(tx, subAccountId, {}, { limit: 3, offset: 6 }));
    expect(first.total).toBe(8);
    expect([...first.rows, ...second.rows, ...third.rows].map((r) => r.id)).toEqual((await as((tx) => listTransactions(tx, subAccountId))).rows.map((r) => r.id));
    expect(third.rows).toHaveLength(2);
  });

  it("searches by buyer, email, product and payment id; filters by type, status, gateway and India-time days", async () => {
    const ids_ = async (f: Parameters<typeof listTransactions>[2]) => (await as((tx) => listTransactions(tx, subAccountId, f))).rows.map((r) => r.id);
    expect(await ids_({ q: "meera" })).toEqual([ids.edge, ids.old]);
    expect(await ids_({ q: "farah@buyer" })).toHaveLength(3);
    expect(await ids_({ q: "pay_abc" })).toEqual([ids.refund, ids.sale]);
    expect(await ids_({ q: "aligner" })).toEqual([ids.instalment]);
    expect(await ids_({ q: ids.sale })).toEqual([ids.refund, ids.sale]);
    expect(await ids_({ q: "100%" })).toEqual([]);
    expect(await ids_({ type: "refund" })).toEqual([ids.refund]);
    expect(await ids_({ type: "failed" })).toHaveLength(2);
    expect(await ids_({ status: "pending" })).toHaveLength(1);
    expect(await ids_({ status: "partly_refunded" })).toEqual([ids.sale]);
    expect(await ids_({ provider: "stripe" })).toEqual([]);
    expect(await ids_({ from: "2026-11-04", to: "2026-11-04" })).toEqual([ids.edge]);
    expect(await ids_({ from: "2026-11-20", to: "2026-11-25" })).toEqual([ids.refund, ids.failedOrder, ids.sale]);
    expect(await ids_({ to: "2026-10-31" })).toEqual([ids.old]);
  });

  it("CSV: a header, refunds as money out, the account's time zone", async () => {
    const rows = await as((tx) => transactionsCsvRows(tx, subAccountId, { type: "refund" }, "Asia/Kolkata"));
    expect(rows[0]![0]).toBe("Date");
    expect(rows[1]).toEqual(["2026-11-25 15:30", "Refund", "Refunded", "Ravi Kumar", "ravi@buyer.test", "", "Yoga course", -295, "INR", "razorpay", "rfnd_XYZ", "pay_ABC123", ids.sale, "Session not needed"]);
  });

  it("order detail: refunds, subscription, nothing from other accounts", async () => {
    const d = await as((tx) => getOrderDetail(tx, subAccountId, ids.sale!));
    expect(d?.refunds.map((r) => r.id)).toEqual([ids.refund]);
    expect(d?.invoice).toBeNull();
    const c = await as((tx) => getOrderDetail(tx, subAccountId, ids.instalment!));
    expect(c?.subscription).toMatchObject({ billing: "instalments", totalCount: 3 });
    expect(await as((tx) => getOrderDetail(tx, otherSub, ids.sale!))).toBeNull();
    expect(await as((tx) => getOrderDetail(tx, subAccountId, "nope"))).toBeNull();
  });

  it("someone from another agency sees nothing", async () => {
    const r = await as((tx) => listTransactions(tx, subAccountId), stranger);
    expect(r).toMatchObject({ rows: [], total: 0, totals: [] });
    expect(await as((tx) => getOrderDetail(tx, subAccountId, ids.sale!), stranger)).toBeNull();
  });
});
