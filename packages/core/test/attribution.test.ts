import { orders, products, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { attributionGroup, attributionModel, attributionReport, attributionTable, createAgency, createContact, createSubAccount } from "../src";

let t: TestDb;
let owner: string;
let staff: string;
let agencyId: string;
let subA: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

let orderN = 0;
async function contact(name: string, fields: Record<string, string>, opts: { createdDaysAgo?: number } = {}) {
  const c = await as(owner, (tx) => createContact(tx, { agencyId, subAccountId: subA, userId: owner }, { firstName: name }));
  await t.admin.execute(sql`update contacts set custom_fields = custom_fields || ${JSON.stringify(fields)}::jsonb,
    created_at = now() - make_interval(days => ${opts.createdDaysAgo ?? 0}) where id = ${c.id}`);
  return c.id;
}
async function order(contactId: string | null, amount: number, tracking: Record<string, string> = {}, currency = "INR") {
  const [p] = await t.admin.select({ id: products.id }).from(products).where(sql`sub_account_id = ${subA}`).limit(1);
  orderN++;
  await t.admin.insert(orders).values({ id: randomUUID(), agencyId, subAccountId: subA, productId: p!.id, productName: "Course", contactId, amount, currency, provider: "razorpay", providerRef: `r${orderN}`, status: "paid", paidAt: new Date(), tracking });
}
async function deal(contactId: string, status: "won" | "lost" | "abandoned", value: number, lostReason?: string) {
  await t.admin.execute(sql`insert into opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, value, status, lost_reason)
    select ${agencyId}, ${subA}, p.id, s.id, ${contactId}, 'Deal', ${value}, ${status}::opportunity_status, ${lostReason ?? null}
    from pipelines p join pipeline_stages s on s.pipeline_id = p.id where p.sub_account_id = ${subA} order by s.position limit 1`);
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subA = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic A" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId: subA, agencyId, userId: staff, role: "user", modules: ["contacts", "reporting"] });
  await t.admin.insert(products).values({ agencyId, subAccountId: subA, name: "Course", amount: 69900 });

  // Asha: first came from a Facebook ad (summer campaign), later from a Google search ad.
  const asha = await contact("Asha", {
    first_utm_source: "Facebook", first_utm_medium: "paid", first_utm_campaign: "Summer", first_utm_ad: "Reel 1",
    utm_source: "google", utm_medium: "cpc", utm_campaign: "Brand", gclid: "g1",
  });
  // Ravi: only a Meta click id (no UTM), first touch.
  const ravi = await contact("Ravi", { first_fbclid: "fb1", fbclid: "fb1" });
  // Meena: no ad, but a referring site.
  const meena = await contact("Meena", { initial_referrer: "https://www.youtube.com/watch?v=x" });
  // Added by hand: no tracking.
  const nobody = await contact("Walk-in", {});
  // An old lead (outside 7 days) who bought today.
  const old = await contact("Old", { first_utm_source: "newsletter", utm_source: "newsletter" }, { createdDaysAgo: 20 });

  await order(asha, 69900); // last touch: the order's own tracking wins when it has one
  await order(asha, 199900, { utm_source: "instagram", utm_campaign: "Retarget" });
  await order(ravi, 69900);
  await order(old, 99900);
  await order(null, 50000, { utm_source: "whatsapp" }); // a checkout without a contact
  await order(nobody, 100, {}, "USD"); // other currencies aren't counted

  await deal(asha, "won", 25000);
  await deal(meena, "lost", 10000, "Too expensive");
  await deal(nobody, "lost", 5000, "too expensive ");
  await deal(nobody, "lost", 5000);
  await deal(ravi, "abandoned", 1000);
});

afterAll(async () => {
  await t?.cleanup();
});

const byLabel = (rows: { label: string }[]) => Object.fromEntries(rows.map((r) => [r.label, r]));

describe("attribution report", () => {
  it("groups leads, sales and won deals by the first touch's source", async () => {
    expect(attributionModel("last")).toBe("last");
    expect(attributionModel("x")).toBe("first");
    expect(attributionGroup("campaign")).toBe("campaign");
    expect(attributionGroup(null)).toBe("source");
    const r = await as(owner, (tx) => attributionReport(tx, subA, 7));
    expect(r.currency).toBe("INR");
    const rows = byLabel(r.rows);
    expect(rows.facebook).toEqual({ label: "facebook", leads: 2, sales: 3, revenue: 339700, wonDeals: 1, wonValue: 2_500_000 });
    expect(rows["youtube.com"]).toMatchObject({ leads: 1, sales: 0 });
    expect(rows["(no tracking)"]).toMatchObject({ leads: 1, sales: 0 });
    // Old lead: not a lead in the range, but their sale counts for their source.
    expect(rows.newsletter).toMatchObject({ leads: 0, sales: 1, revenue: 99900 });
    expect(rows.whatsapp).toMatchObject({ leads: 0, sales: 1, revenue: 50000 });
    expect(r.rows[0]!.label).toBe("facebook");
    expect(r.totals).toEqual({ leads: 4, sales: 5, revenue: 489600, wonDeals: 1, wonValue: 2_500_000 });
  });

  it("last touch uses the latest visit, and an order's own tracking when it has one", async () => {
    const r = await as(owner, (tx) => attributionReport(tx, subA, 7, { model: "last" }));
    const rows = byLabel(r.rows);
    expect(rows.google).toMatchObject({ leads: 1, sales: 1, revenue: 69900, wonDeals: 1 });
    expect(rows.instagram).toMatchObject({ leads: 0, sales: 1, revenue: 199900 });
    expect(rows.facebook).toMatchObject({ leads: 1, sales: 1, revenue: 69900 });
  });

  it("groups by source / medium, campaign and ad", async () => {
    const sm = byLabel((await as(owner, (tx) => attributionReport(tx, subA, 7, { group: "source_medium" }))).rows);
    expect(sm["facebook / paid"]).toMatchObject({ leads: 1 });
    expect(sm["facebook / (none)"]).toMatchObject({ leads: 1 });
    const camp = byLabel((await as(owner, (tx) => attributionReport(tx, subA, 7, { group: "campaign" }))).rows);
    expect(camp["Summer · facebook"]).toMatchObject({ leads: 1, sales: 2 });
    expect(camp["(no campaign) · facebook"]).toMatchObject({ leads: 1, sales: 1 });
    const ad = byLabel((await as(owner, (tx) => attributionReport(tx, subA, 7, { group: "ad", model: "last" }))).rows);
    expect(ad["(no ad) · instagram"]).toMatchObject({ sales: 1 });
  });

  it("counts deals closed in the range and the reasons deals were lost", async () => {
    const r = await as(owner, (tx) => attributionReport(tx, subA, 30));
    expect(r.outcomes).toEqual({
      won: 1,
      wonValue: 2_500_000,
      lost: 3,
      abandoned: 1,
      reasons: [expect.objectContaining({ count: 2 }), { reason: "(no reason given)", count: 1 }],
    });
    // Reasons typed differently ("Too expensive", "too expensive ") count as one.
    expect(r.outcomes.reasons[0]!.reason.toLowerCase()).toBe("too expensive");
  });

  it("follows the viewer's permissions and exports rows", async () => {
    // Staff without Payments or Deals see leads but no sales or deals.
    const s = await as(staff, (tx) => attributionReport(tx, subA, 7));
    expect(s.totals).toMatchObject({ leads: 4, sales: 0, revenue: 0, wonDeals: 0 });
    expect(s.outcomes.won).toBe(0);
    const r = await as(owner, (tx) => attributionReport(tx, subA, 7));
    const csv = attributionTable(r);
    expect(csv[0]).toEqual(["Source", "Leads", "Sales", "Revenue (INR)", "Won deals", "Won value"]);
    expect(csv[1]).toEqual(["facebook", 2, 3, 3397, 1, 25000]);
  });
});
