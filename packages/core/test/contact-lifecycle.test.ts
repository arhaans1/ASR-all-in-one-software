import { contacts, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  cleanFilter,
  contactCells,
  contactLifecycle,
  contactStages,
  createAgency,
  createOpportunity,
  createPipeline,
  createSubAccount,
  describeFilter,
  lifecycleReason,
  listContacts,
  listPipelinesWithStages,
  setOpportunityStatus,
  type ContactLifecycle,
  type ContactQuery,
} from "../src";

/** Lifecycle stage (docs/CONTACTS.md "Lifecycle stage"): the list filter and column, MCP's helpers and the tooltip text. */
let t: TestDb;
let owner: string;
let member: string;
let subAccountId: string;
const ids: Record<string, string> = {};
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const names = async (filter: ContactQuery, user = owner) => (await as(user, (tx) => listContacts(tx, subAccountId, { ...filter, limit: 50 }))).rows.map((r) => r.firstName).sort();

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  const agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  // Contacts only: no Payments or Opportunities.
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: member, role: "user", modules: ["contacts"] });
  const scope = { agencyId, subAccountId, userId: owner };
  await as(owner, (tx) => createPipeline(tx, scope, { name: "Sales", stages: ["New", "Won"] }));
  const [sales] = await as(owner, (tx) => listPipelinesWithStages(tx, subAccountId));
  const rows = await t.admin
    .insert(contacts)
    .values(["Asha", "Bala", "Chitra"].map((firstName) => ({ agencyId, subAccountId, firstName })))
    .returning({ id: contacts.id, firstName: contacts.firstName });
  for (const r of rows) ids[r.firstName!] = r.id;
  await as(owner, (tx) => createOpportunity(tx, scope, { contactId: ids.Asha!, pipelineId: sales!.id, stageId: sales!.stages[0]!.id, title: "Implants", value: 40000 }));
  const won = await as(owner, (tx) => createOpportunity(tx, scope, { contactId: ids.Bala!, pipelineId: sales!.id, stageId: sales!.stages[1]!.id, title: "Braces", value: 5000 }));
  await as(owner, (tx) => setOpportunityStatus(tx, subAccountId, won.id, "won"));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("lifecycle stage", () => {
  it("filters the contacts list, for people without the deal module too", async () => {
    expect(await names({ stages: ["prospect"] })).toEqual(["Asha"]);
    expect(await names({ stages: ["customer"] })).toEqual(["Bala"]);
    expect(await names({ stages: ["lead", "customer"] })).toEqual(["Bala", "Chitra"]);
    expect(await names({ stages: ["past_customer"] })).toEqual([]);
    // The stage comes from all deals and payments, whatever the person's own modules.
    expect(await names({ stages: ["customer"] }, member)).toEqual(["Bala"]);
  });

  it("loads stages for the list's column and MCP", async () => {
    const stages = await as(owner, (tx) => contactStages(tx, subAccountId, Object.values(ids)));
    expect(Object.fromEntries(Object.entries(ids).map(([n, id]) => [n, stages.get(id)]))).toEqual({ Asha: "prospect", Bala: "customer", Chitra: "lead" });
    const cells = contactCells(
      { email: null, phone: null, tags: [], companyName: null, source: null, ownerUserId: null, leadScore: 0, dndChannels: [], emailStatus: "ok", createdAt: new Date(), updatedAt: new Date(), customFields: {}, stage: "past_customer" },
      ["stage"],
      { date: String, owner: String, custom: () => "" },
    );
    expect(cells.stage).toBe("Past customer");
  });

  it("explains why, with the deal's name and value only for people who can see deals", async () => {
    const full = await as(owner, (tx) => contactLifecycle(tx, ids.Bala!));
    expect(full).toMatchObject({ stage: "customer", basis: "deal_won", label: "Braces", amount: 500000, currency: "INR" });
    const limited = await as(member, (tx) => contactLifecycle(tx, ids.Bala!));
    expect(limited).toMatchObject({ stage: "customer", basis: "deal_won", label: null, amount: null });
    expect(await as(owner, (tx) => contactLifecycle(tx, ids.Chitra!))).toMatchObject({ stage: "lead", basis: null });
  });

  it("writes the tooltip and the filter chip", () => {
    const fmt = { date: () => "3 Dec 2026", money: (minor: number) => `₹${(minor / 100).toLocaleString("en-IN")}` };
    const base: ContactLifecycle = { stage: "customer", basis: "payment", basisAt: new Date(), amount: 249900, currency: "INR", label: null };
    expect(lifecycleReason(base, fmt)).toBe("Customer: paid ₹2,499 on 3 Dec 2026");
    expect(lifecycleReason({ ...base, amount: null, currency: null }, fmt)).toBe("Customer: paid on 3 Dec 2026");
    expect(lifecycleReason({ ...base, stage: "prospect", basis: "deal_open", amount: 500000, label: "Braces" }, fmt)).toBe("Prospect: open deal “Braces” (₹5,000) since 3 Dec 2026");
    expect(lifecycleReason({ ...base, stage: "lead", basis: null, basisAt: null }, fmt)).toBe("Lead: no payments or deals yet");
    expect(describeFilter(cleanFilter({ stages: ["customer", "past_customer"] }), {})).toEqual(["Lifecycle stage: Customer or Past customer"]);
    expect(cleanFilter({ stages: ["vip"] })).toEqual({});
  });
});
