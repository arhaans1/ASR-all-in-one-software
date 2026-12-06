import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { appResultsRange, appRoas, createAgency, createSubAccount, metaAppResults, metaClientState } from "../src";

const NOW = new Date("2026-12-03T06:30:00Z");

describe("agency Meta Ads view (pure)", () => {
  it("each client's status: linked, not linked, or a connection problem", () => {
    const later = new Date("2027-01-01T00:00:00Z");
    const earlier = new Date("2026-11-01T00:00:00Z");
    expect(metaClientState(null, true, NOW)).toEqual({ state: "not_linked", note: "No ad account linked" });
    expect(metaClientState({ adAccountId: null, tokenHint: "abcd", tokenExpiresAt: null }, true, NOW).state).toBe("not_linked");
    expect(metaClientState({ adAccountId: "act_1", tokenHint: null, tokenExpiresAt: null }, true, NOW)).toEqual({ state: "linked", note: "Agency's Meta connection" });
    // Linked with the agency's token, but the agency disconnected it.
    expect(metaClientState({ adAccountId: "act_1", tokenHint: null, tokenExpiresAt: null }, false, NOW).state).toBe("token_issue");
    // The client's own token: fine until it expires; the agency's token doesn't matter.
    expect(metaClientState({ adAccountId: "act_1", tokenHint: "abcd", tokenExpiresAt: later }, false, NOW).state).toBe("linked");
    expect(metaClientState({ adAccountId: "act_1", tokenHint: "abcd", tokenExpiresAt: earlier }, true, NOW)).toEqual({ state: "token_issue", note: "The client's Facebook connection has expired" });
  });

  it("India-day ranges and ROAS from the app's orders", () => {
    expect(appResultsRange("2026-11-01", "2026-11-30")).toEqual({ from: new Date("2026-10-31T18:30:00Z"), to: new Date("2026-11-30T18:30:00Z") });
    expect(appResultsRange("", "")).toEqual({ from: null, to: null }); // lifetime
    expect(appResultsRange("'; drop", "x")).toEqual({ from: null, to: null });
    expect(appRoas(500000, 1000, "INR", "INR")).toBe(5); // ₹5,000 of orders on ₹1,000 of ads
    expect(appRoas(500000, 1000, "INR", "USD")).toBeNull(); // different currencies
    expect(appRoas(500000, 0, "INR", "INR")).toBeNull();
    expect(appRoas(500000, null, "inr", "INR")).toBeNull();
  });
});

describe("agency Meta Ads view: the app's leads, sales and revenue", () => {
  let t: TestDb;
  let owner: string;
  let stranger: string;
  let agencyId: string;
  let sub: string;
  let otherSub: string;
  let ref = 0;
  const as = <T>(fn: (tx: UserTx) => Promise<T>, user = owner) => withUser(t.admin, { sub: user }, fn);

  const contact = (subAccountId: string, createdAt: string, fields: Record<string, string> = {}) =>
    t.admin.execute(sql`insert into contacts (agency_id, sub_account_id, first_name, custom_fields, created_at)
      values (${agencyId}, ${subAccountId}, 'Lead', ${JSON.stringify(fields)}::jsonb, ${createdAt}::timestamptz)`);
  const order = (subAccountId: string, o: { amount: number; paidAt: string | null; status?: string; currency?: string; tracking?: Record<string, string> }) =>
    t.admin.execute(sql`insert into orders (id, agency_id, sub_account_id, product_name, amount, currency, provider, provider_ref, status, paid_at, tracking, customer)
      values (gen_random_uuid(), ${agencyId}, ${subAccountId}, 'Course', ${o.amount}, ${o.currency ?? "INR"}, 'razorpay', ${`ref_${++ref}`}, ${o.status ?? "paid"}, ${o.paidAt}::timestamptz,
        ${JSON.stringify(o.tracking ?? {})}::jsonb, '{"name":"Buyer"}'::jsonb)`);

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    stranger = await t.createUser("stranger@example.com");
    agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Yoga Co" }));
    otherSub = await as((tx) => createSubAccount(tx, { agencyId, name: "Other Co" }));

    // November 2026 (India time).
    await contact(sub, "2026-11-05T10:00:00Z", { fbclid: "abc" });
    await contact(sub, "2026-11-06T10:00:00Z", { utm_source: "Instagram" });
    await contact(sub, "2026-11-07T10:00:00Z", { first_utm_source: "facebook", utm_source: "google" });
    await contact(sub, "2026-11-08T10:00:00Z", { utm_source: "google" });
    await contact(sub, "2026-11-09T10:00:00Z");
    await contact(sub, "2026-10-31T18:20:00Z", { fbclid: "x" }); // 23:50 on 31 October in India: outside
    await contact(otherSub, "2026-11-05T10:00:00Z", { fbclid: "y" }); // another account
    await order(sub, { amount: 199900, paidAt: "2026-11-10T10:00:00Z", tracking: { utm_source: "fb" } });
    await order(sub, { amount: 49900, paidAt: "2026-11-30T18:20:00Z", tracking: { fbclid: "q" } }); // 23:50 on 30 Nov in India: inside
    await order(sub, { amount: 99900, paidAt: "2026-11-12T10:00:00Z", status: "refunded" }); // counted (before refunds), not from ads
    await order(sub, { amount: 99900, paidAt: null, status: "pending", tracking: { fbclid: "p" } }); // not paid
    await order(sub, { amount: 2000, paidAt: "2026-11-12T10:00:00Z", currency: "USD", tracking: { fbclid: "u" } }); // another currency
    await order(sub, { amount: 49900, paidAt: "2026-12-01T10:00:00Z", tracking: { fbclid: "d" } }); // December
    await order(otherSub, { amount: 999900, paidAt: "2026-11-10T10:00:00Z" });
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("counts new contacts and paid orders in the range, and those from a Meta ad", async () => {
    expect(await as((tx) => metaAppResults(tx, sub, { since: "2026-11-01", until: "2026-11-30" }))).toEqual({
      currency: "INR",
      leads: 5,
      leadsFromAds: 3,
      sales: 3,
      salesFromAds: 2,
      revenue: 199900 + 49900 + 99900,
      revenueFromAds: 199900 + 49900,
    });
    // Lifetime.
    const all = await as((tx) => metaAppResults(tx, sub, { since: "", until: "" }));
    expect(all).toMatchObject({ leads: 6, leadsFromAds: 4, sales: 4, salesFromAds: 3, revenue: 199900 + 49900 + 99900 + 49900 });
  });

  it("is empty for someone outside the agency (RLS)", async () => {
    expect(await as((tx) => metaAppResults(tx, sub, { since: "", until: "" }), stranger)).toEqual({
      currency: "INR",
      leads: 0,
      leadsFromAds: 0,
      sales: 0,
      salesFromAds: 0,
      revenue: 0,
      revenueFromAds: 0,
    });
  });
});
