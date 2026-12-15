import { contacts, orders, products, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, funnelSales, funnelSalesCsv, recordPageView } from "../src";

// The funnel's Sales list (docs/FUNNELS.md "Sales"): its products' orders, its page visitors' orders, their upsells.
let t: TestDb;
let owner: string;
let viewer: string;
let agencyId: string;
let subA: string;
let funnelId: string;
let optinPage: string;
let courseId: string;
let otherId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

let n = 0;
async function order(o: { productId: string; name: string; amount: number; refunded?: number; visitor?: string; contactId?: string; parent?: string; daysAgo?: number; tracking?: Record<string, string> }) {
  const id = randomUUID();
  n++;
  await t.admin.insert(orders).values({
    id, agencyId, subAccountId: subA, productId: o.productId, productName: o.name, amount: o.amount, refundedAmount: o.refunded ?? 0, currency: "INR",
    provider: "razorpay", providerRef: `fsale${n}`, status: o.refunded ? "refunded" : "paid", paidAt: new Date(Date.now() - (o.daysAgo ?? 0) * 86_400_000),
    contactId: o.contactId ?? null, customer: { name: "Walk In", email: "walkin@example.com" },
    tracking: { ...(o.visitor ? { visitor_id: o.visitor } : {}), ...(o.tracking ?? {}) },
    ...(o.parent ? { parentOrderId: o.parent, offerStep: "upsell" } : {}),
  });
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  viewer = await t.createUser("viewer@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subA = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic A" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId: subA, agencyId, userId: viewer, role: "user", modules: ["funnels"] });
  const [c] = await t.admin.insert(products).values({ agencyId, subAccountId: subA, name: "Course", amount: 69900 }).returning({ id: products.id });
  const [o] = await t.admin.insert(products).values({ agencyId, subAccountId: subA, name: "Other", amount: 9900 }).returning({ id: products.id });
  courseId = c!.id;
  otherId = o!.id;
  const [f] = await t.admin.execute<{ id: string }>(sql`insert into funnels (agency_id, sub_account_id, name, type, settings)
    values (${agencyId}, ${subA}, 'Course funnel', 'lead_magnet', ${JSON.stringify({ offerProductId: courseId })}::jsonb) returning id`);
  funnelId = f!.id;
  const [p] = await t.admin.execute<{ id: string }>(sql`insert into pages (agency_id, sub_account_id, title, slug, content, published_at)
    values (${agencyId}, ${subA}, 'Opt-in', 'course-optin', '{"sections": []}'::jsonb, now()) returning id`);
  optinPage = p!.id;
  await t.admin.execute(sql`insert into funnel_steps (agency_id, sub_account_id, funnel_id, position, key, name, kind, page_id)
    values (${agencyId}, ${subA}, ${funnelId}, 0, 'optin', 'Opt-in page', 'page', ${optinPage})`);
  await t.admin.execute(sql`insert into funnel_steps (agency_id, sub_account_id, funnel_id, position, key, name, kind, ref_id)
    values (${agencyId}, ${subA}, ${funnelId}, 1, 'checkout', 'Checkout', 'checkout', ${courseId})`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("funnel sales", () => {
  it("lists the funnel's product orders, its page visitors' other orders and their upsells, newest first, with totals", async () => {
    const [kavya] = await t.admin.insert(contacts).values({ agencyId, subAccountId: subA, firstName: "Kavya", lastName: "Raman", email: "kavya@example.com" }).returning({ id: contacts.id });
    const visitor = randomUUID();
    await recordPageView(service, optinPage, visitor);
    const course = await order({ productId: courseId, name: "Course", amount: 69900, contactId: kavya!.id, daysAgo: 0, tracking: { utm_source: "facebook", utm_campaign: "Diwali", utm_ad: "Video 1" } });
    const upsell = await order({ productId: otherId, name: "Coaching call", amount: 199900, parent: course });
    const viaPage = await order({ productId: otherId, name: "Other", amount: 9900, visitor, refunded: 9900 });
    // Not the funnel's: another product, no visit, too old.
    await order({ productId: otherId, name: "Other", amount: 9900, visitor: randomUUID() });
    await order({ productId: courseId, name: "Course", amount: 69900, daysAgo: 40 });

    const s = await as(owner, (tx) => funnelSales(tx, subA, funnelId, 30));
    expect(s.orders.map((o) => o.orderId).sort()).toEqual([course, upsell, viaPage].sort());
    const byId = new Map(s.orders.map((o) => [o.orderId, o]));
    expect(byId.get(course)).toMatchObject({ via: "product", stepName: "Checkout", buyerName: "Kavya Raman", buyerEmail: "kavya@example.com", source: "facebook", campaign: "Diwali", ad: "Video 1", status: "paid" });
    expect(byId.get(upsell)).toMatchObject({ via: "offer", offerStep: "upsell", productName: "Coaching call", buyerName: "Walk In" });
    expect(byId.get(viaPage)).toMatchObject({ via: "page", stepName: "Opt-in page", status: "refunded", refunded: 9900 });
    expect(s.totals).toEqual({ orders: 3, refunds: 1, net: { INR: 69900 + 199900 } });
    expect(s.more).toBe(false);
    // 90 days takes the old order too; a limit lists the newest and says there are more.
    expect((await as(owner, (tx) => funnelSales(tx, subA, funnelId, 90))).totals.orders).toBe(4);
    const one = await as(owner, (tx) => funnelSales(tx, subA, funnelId, 90, 1));
    expect(one.orders).toHaveLength(1);
    expect(one.more).toBe(true);
    expect(one.totals.orders).toBe(4);

    const csv = funnelSalesCsv(s, "Asia/Kolkata");
    expect(csv.split("\r\n")[0]).toContain("Paid at,Buyer,Email,Product");
    expect(csv).toContain("Kavya Raman,kavya@example.com,Course,,699.00,0.00,INR,paid,product,Checkout,facebook,Diwali,Video 1");
  });

  it("follows the viewer's access: without Payments there are no orders to see", async () => {
    expect((await as(viewer, (tx) => funnelSales(tx, subA, funnelId, 30))).orders).toEqual([]);
    expect((await as(owner, (tx) => funnelSales(tx, subA, randomUUID(), 30))).orders).toEqual([]);
  });
});
