import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, orderHeading, orderMoney, thankYouOrder, thankYouRef } from "../src";
import { blankSection, sectionSchema, AI_SECTION_TYPES, SECTION_TYPES } from "../src/page-schema";

// The Order confirmation section (docs/FUNNELS.md "Order confirmation"): the thank-you page's order summary.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let sub: string;
let other: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

async function product(name: string, amount: number) {
  const [r] = await t.admin.execute<{ id: string }>(sql`insert into public.products (agency_id, sub_account_id, name, amount, status) values (${agencyId}, ${sub}, ${name}, ${amount}, 'active') returning id`);
  return r!.id;
}
type OrderOpts = { amount: number; subtotal?: number; discount?: number; coupon?: string; bump?: string; bumpAmount?: number; tax?: number; parent?: string; status?: string; paidAgo?: string; account?: string; name?: string };
async function order(o: OrderOpts) {
  const id = randomUUID();
  await t.admin.execute(sql`insert into public.orders (id, agency_id, sub_account_id, product_name, amount, currency, provider, provider_ref, status, paid_at, customer,
      subtotal, discount, coupon_code, bump_product_id, bump_amount, tax_amount, parent_order_id, offer_step)
    values (${id}, ${agencyId}, ${o.account ?? sub}, ${o.parent ? "Advanced coaching" : "Fertility course"}, ${o.amount}, 'INR', 'razorpay', ${`plink_${id.slice(0, 8)}`},
      ${o.status ?? "paid"}, now() - ${o.paidAgo ?? "5 minutes"}::interval, ${JSON.stringify({ name: o.name ?? "Priya Sharma", email: "priya@example.com", phone: "+919800000000" })}::jsonb,
      ${o.subtotal ?? null}, ${o.discount ?? 0}, ${o.coupon ?? null}, ${o.bump ?? null}, ${o.bumpAmount ?? 0}, ${o.tax ?? 0}, ${o.parent ?? null}, ${o.parent ? (o.status === "pending" ? "downsell" : "upsell") : null})`);
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  other = await as((tx) => createSubAccount(tx, { agencyId, name: "Other clinic" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("the section", () => {
  it("is a section type people add (not the AI builder), with a heading that greets the buyer", () => {
    expect(SECTION_TYPES).toContain("orderConfirmation");
    expect(AI_SECTION_TYPES).not.toContain("orderConfirmation");
    const s = blankSection("orderConfirmation");
    expect(sectionSchema.safeParse(s).success).toBe(true);
    expect(orderHeading("Thank you, {{first_name}}!", "Priya")).toBe("Thank you, Priya!");
    expect(orderHeading("Thank you, {{ first_name }}!", null)).toBe("Thank you, there!");
    expect(orderMoney(249800, "INR")).toBe("₹2,498.00");
    expect(orderMoney(1000, "XX1")).toBe("XX1 10.00");
  });
});

describe("thankYouOrder", () => {
  it("shows the product, order bump, coupon, GST and upsells of a fresh payment, with only the first name", async () => {
    const bump = await product("Diet plan", 49900);
    // ₹1,999 course + ₹499 bump = ₹2,498; ₹200 off; 18% GST on ₹2,298 = ₹413.64 → amount ₹2,711.64.
    const first = await order({ amount: 271164, subtotal: 249800, discount: 20000, coupon: "SAVE200", bump, bumpAmount: 49900, tax: 41364 });
    const up = await order({ amount: 499900, parent: first });
    await order({ amount: 99900, parent: first, status: "pending" }); // a downsell not paid: left out
    const want = {
      kind: "order",
      number: first.slice(0, 8).toUpperCase(),
      firstName: "Priya",
      currency: "INR",
      lines: [
        { name: "Fertility course", amount: 199900 },
        { name: "Diet plan", amount: 49900 },
      ],
      offers: [{ name: "Advanced coaching", amount: 499900 }],
      discount: 20000,
      couponCode: "SAVE200",
      tax: 41364,
      total: 271164 + 499900,
    };
    const got = await thankYouOrder(run, thankYouRef("o", first), sub);
    expect(got).toMatchObject(want);
    expect(JSON.stringify(got)).not.toContain("priya@example.com");
    expect(JSON.stringify(got)).not.toContain("9800000000");
    // The upsell's own thank-you page shows the whole purchase.
    expect(await thankYouOrder(run, thankYouRef("o", up), sub)).toMatchObject(want);
  });

  it("works for orders from before bumps and coupons (no subtotal): the product line is the amount less GST", async () => {
    const id = await order({ amount: 118000, tax: 18000, name: "  Rahul  " });
    expect(await thankYouOrder(run, thankYouRef("o", id), sub)).toMatchObject({ lines: [{ name: "Fertility course", amount: 100000 }], offers: [], tax: 18000, total: 118000, firstName: "Rahul" });
  });

  it("shows nothing for another account's page, a forged or unknown reference, an unpaid order or an old one", async () => {
    const id = await order({ amount: 199900 });
    expect(await thankYouOrder(run, thankYouRef("o", id), other)).toBeNull();
    expect(await thankYouOrder(run, `o.${id}.forgedsignature000000`, sub)).toBeNull();
    expect(await thankYouOrder(run, thankYouRef("o", randomUUID()), sub)).toBeNull();
    expect(await thankYouOrder(run, null, sub)).toBeNull();
    expect(await thankYouOrder(run, thankYouRef("o", await order({ amount: 100, status: "pending" })), sub)).toBeNull();
    expect(await thankYouOrder(run, thankYouRef("o", await order({ amount: 100, paidAgo: "3 days" })), sub)).toBeNull();
  });

  it("shows a subscription with how it renews, and an instalment plan's payments", async () => {
    const subId = randomUUID();
    await t.admin.execute(sql`insert into public.subscriptions (id, agency_id, sub_account_id, product_name, provider, provider_ref, billing, amount, currency, interval, interval_count, status, started_at, customer)
      values (${subId}, ${agencyId}, ${sub}, 'Monthly membership', 'razorpay', 'sub_ref_1', 'subscription', 99900, 'INR', 'month', 1, 'active', now(), '{"name":"Anu K"}'::jsonb)`);
    expect(await thankYouOrder(run, thankYouRef("s", subId), sub)).toMatchObject({
      kind: "subscription",
      firstName: "Anu",
      lines: [{ name: "Monthly membership", amount: 99900 }],
      total: 99900,
      billing: { kind: "subscription", interval: "month", intervalCount: 1, totalCount: null, trialEndsAt: null },
    });
    // A charge of the plan (its order) shows the plan.
    const charge = randomUUID();
    await t.admin.execute(sql`insert into public.orders (id, agency_id, sub_account_id, product_name, amount, currency, provider, provider_ref, status, paid_at, subscription_id, subscription_seq)
      values (${charge}, ${agencyId}, ${sub}, 'Monthly membership', 99900, 'INR', 'razorpay', 'pay_1', 'paid', now(), ${subId}, 1)`);
    expect(await thankYouOrder(run, thankYouRef("o", charge), sub)).toMatchObject({ kind: "subscription", total: 99900 });

    const plan = randomUUID();
    await t.admin.execute(sql`insert into public.subscriptions (id, agency_id, sub_account_id, product_name, provider, provider_ref, billing, amount, currency, interval, interval_count, total_count, status, started_at)
      values (${plan}, ${agencyId}, ${sub}, 'Coaching (6 parts)', 'razorpay', 'sub_ref_2', 'instalments', 500000, 'INR', 'month', 1, 6, 'active', now())`);
    expect(await thankYouOrder(run, thankYouRef("s", plan), sub)).toMatchObject({ firstName: null, billing: { kind: "instalments", totalCount: 6 } });
    expect(await thankYouOrder(run, thankYouRef("s", plan), other)).toBeNull();
  });

  it("is only for the app's server", async () => {
    const e = await as((tx) => tx.execute(sql`select app.thankyou_order('o', ${randomUUID()}::uuid)`)).catch((x: Error & { cause?: Error }) => x);
    expect(String((e as { cause?: Error }).cause?.message)).toMatch(/permission denied/);
  });
});
