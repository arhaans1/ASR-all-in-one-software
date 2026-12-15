import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, trackingCoverage } from "../src";

/** Tracking audit P2: get_tracking_coverage (docs/FORMS.md "Tracking coverage"). */
let t: TestDb;
let owner: string;
let stranger: string;
let agencyId: string;
let sub: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, who = owner) => withUser(t.admin, { sub: who }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("tracking coverage", () => {
  it("counts, per day in the account's time zone, the leads carrying each piece of tracking", async () => {
    const scope = { agencyId, subAccountId: sub, userId: owner };
    const full = { utm_source: "facebook", utm_campaign: "Diwali", utm_campaign_id: "1", utm_adset: "Chennai", utm_adset_id: "2", utm_ad: "Video", utm_ad_id: "3", placement: "Facebook_Mobile_Feed", fbc: "fb.1.1.x", fbp: "fb.1.1.1" };
    // Tracking lands in custom_fields as a form submission writes it (app.apply_contact_tracking).
    const add = async (input: { firstName: string; email?: string; phone?: string }, tracking: Record<string, string>) => {
      const c = await as((tx) => createContact(tx, scope, input));
      await t.admin.execute(sql`update public.contacts set custom_fields = custom_fields || ${JSON.stringify(tracking)}::jsonb where id = ${c.id}`);
      return c.id;
    };
    await add({ firstName: "A", email: "a@example.com", phone: "+919876500001" }, full);
    await add({ firstName: "B", email: "b@example.com" }, { first_utm_source: "ig", utm_campaign: "Diwali", fbp: "fb.1.1.2" });
    await add({ firstName: "C", phone: "+919876500003" }, { utm_source: "google", utm_campaign: "Brand" });
    const old = await add({ firstName: "Old", email: "old@example.com" }, full);
    await t.admin.execute(sql`update public.contacts set created_at = now() - interval '40 days' where id = ${old}`);

    const c = await as((tx) => trackingCoverage(tx, sub, 14));
    expect(c.timeZone).toBeTruthy();
    expect(c.days).toHaveLength(1);
    expect(c.totals).toEqual({ leads: 3, fromMeta: 2, campaign: 3, adset: 1, ad: 1, campaignId: 1, adsetId: 1, adId: 1, placement: 1, fbc: 1, fbp: 2, email: 2, phone: 2 });
    expect((await as((tx) => trackingCoverage(tx, sub, 90))).totals.leads).toBe(4);
    // Someone outside the account sees nothing (row-level security).
    expect((await as((tx) => trackingCoverage(tx, sub, 14), stranger)).totals.leads).toBe(0);
  });
});
