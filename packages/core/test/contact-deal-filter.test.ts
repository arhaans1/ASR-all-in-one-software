import { contacts, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createOpportunity, createPipeline, createSubAccount, describeFilter, listContacts, listPipelinesWithStages, setOpportunityStatus, type ContactQuery } from "../src";

let t: TestDb;
let owner: string;
let member: string;
let agencyId: string;
let subAccountId: string;
let sales: { id: string; stages: { id: string; name: string }[] };
let other: { id: string };
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const names = async (filter: ContactQuery, user = owner) => (await as(user, (tx) => listContacts(tx, subAccountId, { ...filter, limit: 50 }))).rows.map((r) => r.firstName).sort();

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  // A team member with Contacts but not Opportunities.
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: member, role: "user", modules: ["contacts"] });
  const scope = { agencyId, subAccountId, userId: owner };
  await as(owner, (tx) => createPipeline(tx, scope, { name: "Sales", stages: ["New", "Booked", "Paid"] }));
  await as(owner, (tx) => createPipeline(tx, scope, { name: "Renewals", stages: ["Due"] }));
  const ps = await as(owner, (tx) => listPipelinesWithStages(tx, subAccountId));
  sales = ps.find((p) => p.name === "Sales")!;
  other = ps.find((p) => p.name === "Renewals")!;
  expect(sales.stages.map((s) => s.name)).toEqual(["New", "Booked", "Paid"]);
  const rows = await t.admin
    .insert(contacts)
    .values(["Asha", "Bala", "Chitra", "Dev"].map((firstName) => ({ agencyId, subAccountId, firstName })))
    .returning({ id: contacts.id, firstName: contacts.firstName });
  const id = (n: string) => rows.find((r) => r.firstName === n)!.id;
  const deal = (n: string, pipelineId: string, stageId: string) => as(owner, (tx) => createOpportunity(tx, scope, { contactId: id(n), pipelineId, stageId, title: n }));
  await deal("Asha", sales.id, sales.stages[1]!.id);
  const won = await deal("Bala", sales.id, sales.stages[2]!.id);
  await as(owner, (tx) => setOpportunityStatus(tx, subAccountId, won.id, "won"));
  await deal("Chitra", other.id, (ps.find((p) => p.name === "Renewals")!).stages[0]!.id);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("contact filters: deals", () => {
  it("find contacts with or without a deal by pipeline, stage and status", async () => {
    expect(await names({ deal: {} })).toEqual(["Asha", "Bala", "Chitra"]);
    expect(await names({ deal: { none: true } })).toEqual(["Dev"]);
    expect(await names({ deal: { pipelineId: sales.id } })).toEqual(["Asha", "Bala"]);
    expect(await names({ deal: { pipelineId: sales.id, stageId: sales.stages[1]!.id } })).toEqual(["Asha"]);
    expect(await names({ deal: { status: "won" } })).toEqual(["Bala"]);
    expect(await names({ deal: { pipelineId: sales.id, none: true } })).toEqual(["Chitra", "Dev"]);
    expect(await names({ deal: { pipelineId: sales.id, status: "open" } })).toEqual(["Asha"]);
  });

  it("only count deals the person can see", async () => {
    // Without the Opportunities module no deals are visible: everyone "has no deal".
    expect(await names({ deal: {} }, member)).toEqual([]);
    expect(await names({ deal: { none: true } }, member)).toEqual(["Asha", "Bala", "Chitra", "Dev"]);
  });

  it("describe the condition", () => {
    const labels = { pipeline: () => "Sales", stage: () => "Booked" };
    expect(describeFilter({ deal: { pipelineId: sales.id, stageId: sales.stages[1]!.id, status: "open" } }, labels)).toEqual(["Has an open deal in Sales › Booked"]);
    expect(describeFilter({ deal: { none: true } })).toEqual(["No deal"]);
  });
});
