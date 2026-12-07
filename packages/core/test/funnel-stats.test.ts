import { orders, products, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, funnelStats, optInRate, prunePageVisits, recordPageView } from "../src";

let t: TestDb;
let owner: string;
let viewer: string;
let agencyId: string;
let subA: string;
let funnelId: string;
let optinPage: string;
let thanksPage: string;
let draftPage: string;
let productId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

const v1 = randomUUID();
const v2 = randomUUID();
const v3 = randomUUID();

async function page(slug: string, published = true) {
  const [r] = await t.admin.execute<{ id: string }>(sql`insert into pages (agency_id, sub_account_id, title, slug, content, published_at)
    values (${agencyId}, ${subA}, ${slug}, ${slug}, '{"sections": []}'::jsonb, ${published ? sql`now()` : null}) returning id`);
  return r!.id;
}
async function step(position: number, name: string, kind: string, pageId: string | null) {
  await t.admin.execute(sql`insert into funnel_steps (agency_id, sub_account_id, funnel_id, position, key, name, kind, page_id)
    values (${agencyId}, ${subA}, ${funnelId}, ${position}, ${`k${position}`}, ${name}, ${kind}, ${pageId})`);
}
let orderN = 0;
async function order(visitorId: string | null, amount: number, refunded = 0) {
  orderN++;
  await t.admin.insert(orders).values({
    id: randomUUID(), agencyId, subAccountId: subA, productId, productName: "Course", amount, refundedAmount: refunded, currency: "INR",
    provider: "razorpay", providerRef: `fs${orderN}`, status: refunded ? "refunded" : "paid", paidAt: new Date(), tracking: visitorId ? { visitor_id: visitorId } : {},
  });
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  viewer = await t.createUser("viewer@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subA = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic A" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId: subA, agencyId, userId: viewer, role: "user", modules: ["contacts"] });
  const [p] = await t.admin.insert(products).values({ agencyId, subAccountId: subA, name: "Course", amount: 69900 }).returning({ id: products.id });
  productId = p!.id;
  const [f] = await t.admin.execute<{ id: string }>(sql`insert into funnels (agency_id, sub_account_id, name, type, settings)
    values (${agencyId}, ${subA}, 'Lead magnet', 'lead_magnet', ${JSON.stringify({ offerProductId: productId })}::jsonb) returning id`);
  funnelId = f!.id;
  optinPage = await page("free-guide");
  thanksPage = await page("free-guide-thanks");
  draftPage = await page("not-live", false);
  await step(0, "Opt-in page", "page", optinPage);
  await step(1, "Thank-you page", "page", thanksPage);
  await step(2, "Checkout", "checkout", null);
  await step(3, "Offer", "link", null);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("funnel stats", () => {
  it("counts views per visitor and day, only for published pages", async () => {
    await recordPageView(service, optinPage, v1);
    await recordPageView(service, optinPage, v1);
    await recordPageView(service, optinPage, v2);
    await recordPageView(service, optinPage, v3);
    await recordPageView(service, thanksPage, v1);
    await recordPageView(service, draftPage, v1); // not published: not counted
    await recordPageView(service, randomUUID(), v1); // no such page
    await recordPageView(service, optinPage, "not-a-uuid");
    const rows = await t.admin.execute<{ page_id: string; views: number }>(sql`select page_id, views from page_visits order by views desc`);
    expect(rows.length).toBe(4);
    expect(rows[0]).toMatchObject({ page_id: optinPage, views: 2 });
    // Visitors and the team can't write views themselves.
    await expect(as(owner, (tx) => tx.execute(sql`insert into page_visits (agency_id, sub_account_id, page_id, visitor_id, day) values (${agencyId}, ${subA}, ${optinPage}, ${randomUUID()}, current_date)`))).rejects.toThrow();
    await expect(as(owner, (tx) => tx.execute(sql`select app.record_page_view(${optinPage}::uuid, ${randomUUID()}::uuid)`))).rejects.toThrow();
  });

  it("shows views, unique visitors, opt-ins made on the page and sales by its visitors", async () => {
    const [form] = await t.admin.execute<{ id: string }>(sql`insert into forms (agency_id, sub_account_id, name) values (${agencyId}, ${subA}, 'Guide') returning id`);
    const submit = (vid: string | null, url: string) =>
      t.admin.execute(sql`insert into form_submissions (agency_id, sub_account_id, form_id, tracking)
        values (${agencyId}, ${subA}, ${form!.id}, ${JSON.stringify({ ...(vid ? { visitor_id: vid } : {}), event_source_url: url })}::jsonb)`);
    await submit(v1, "https://clinic.example.com/free-guide?utm_source=fb");
    await submit(v1, `https://crm.example.com/p/${subA}/free-guide/`); // the same visitor again: counted once
    await submit(v2, "https://clinic.example.com/free-guide#form");
    await submit(null, "https://clinic.example.com/free-guide"); // no visitor id: counted on its own
    await submit(v3, "https://clinic.example.com/other-page"); // another page
    await order(v1, 69900);
    await order(v2, 69900, 20000); // refunded in part
    await order(null, 49900); // no visitor: the checkout step only

    const s = await as(owner, (tx) => funnelStats(tx, subA, funnelId, 30));
    expect(s.steps.map((x) => x.name)).toEqual(["Opt-in page", "Thank-you page", "Checkout", "Offer"]);
    const [optin, thanks, checkout, offer] = s.steps;
    expect(optin).toMatchObject({ views: 4, uniques: 3, optIns: 3, sales: 2, revenue: { INR: 69900 + 49900 } });
    expect(optInRate(optin!)).toBe(1);
    expect(thanks).toMatchObject({ views: 1, uniques: 1, optIns: 0, sales: 1, revenue: { INR: 69900 } });
    expect(checkout).toMatchObject({ views: null, uniques: null, optIns: null, sales: 3, revenue: { INR: 69900 + 49900 + 49900 } });
    expect(offer).toMatchObject({ views: null, sales: 0, revenue: {} });
  });

  it("follows the range and the viewer's access", async () => {
    await t.admin.execute(sql`update page_visits set day = day - 10, first_at = first_at - interval '10 days' where page_id = ${thanksPage}`);
    const week = await as(owner, (tx) => funnelStats(tx, subA, funnelId, 7));
    expect(week.steps[1]).toMatchObject({ views: 0, uniques: 0, sales: 0 });
    // Without the funnels module there's nothing to read.
    const none = await as(viewer, (tx) => funnelStats(tx, subA, funnelId, 30));
    expect(none.steps).toEqual([]);
  });

  it("prunes views older than 100 days without logging each one", async () => {
    await t.admin.execute(sql`update page_visits set day = day - 120 where page_id = ${thanksPage}`);
    const before = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'page_visits'`);
    expect(await prunePageVisits(service)).toBe(1);
    const after = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'page_visits'`);
    expect(after[0]!.n).toBe(before[0]!.n);
    expect(await prunePageVisits(service)).toBe(0);
    // Deleting a page removes its views (that's logged).
    await t.admin.execute(sql`delete from pages where id = ${optinPage}`);
    const rest = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from page_visits`);
    expect(rest[0]!.n).toBe(0);
  });
});
