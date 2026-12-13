import { contacts, opportunities, withUser, type UserTx } from "@asr/db";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  bulkAssignDealOwner,
  bulkDeleteOpportunities,
  bulkEnrollDealContacts,
  bulkTagDealContacts,
  bulkUpdateOpportunities,
  createAgency,
  createOpportunity,
  createPipeline,
  createSubAccount,
  createWorkflow,
  getBoard,
  listLostReasons,
  listPipelinesWithStages,
  saveWorkflow,
  setWorkflowStatus,
} from "../src";

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
let sales: { id: string; stages: { id: string; name: string }[] };
let renewals: { id: string; stages: { id: string; name: string }[] };
let deals: Record<string, string> = {};
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  const scope = { agencyId, subAccountId, userId: owner };
  await as(owner, (tx) => createPipeline(tx, scope, { name: "Sales", stages: ["New", "Booked", "Paid"], allowDuplicateDeals: true }));
  await as(owner, (tx) => createPipeline(tx, scope, { name: "Renewals", stages: ["Due"] }));
  const ps = await as(owner, (tx) => listPipelinesWithStages(tx, subAccountId));
  sales = ps.find((p) => p.name === "Sales")!;
  renewals = ps.find((p) => p.name === "Renewals")!;
  const [c] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Asha" }).returning({ id: contacts.id });
  for (const title of ["A", "B", "C"]) {
    const d = await as(owner, (tx) => createOpportunity(tx, scope, { contactId: c!.id, pipelineId: sales.id, stageId: sales.stages[0]!.id, title }, undefined, { allowDuplicate: true }));
    deals[title] = d.id;
  }
  const r = await as(owner, (tx) => createOpportunity(tx, scope, { contactId: c!.id, pipelineId: renewals.id, stageId: renewals.stages[0]!.id, title: "R" }));
  deals.R = r.id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("deals: bulk actions (list view)", () => {
  it("move selected deals to a stage and set their status", async () => {
    expect(await as(owner, (tx) => bulkUpdateOpportunities(tx, subAccountId, [deals.A!, deals.B!], { stageId: sales.stages[2]!.id }))).toBe(2);
    const board = await as(owner, (tx) => getBoard(tx, subAccountId, sales.id));
    expect(board.map((s) => s.opportunities.map((d) => d.title).sort())).toEqual([["C"], [], ["A", "B"]]);

    expect(await as(owner, (tx) => bulkUpdateOpportunities(tx, subAccountId, [deals.A!, deals.C!], { status: "lost", lostReason: "Budget" }))).toBe(2);
    const rows = await t.admin.select().from(opportunities).where(inArray(opportunities.id, [deals.A!, deals.C!]));
    expect(rows.map((r) => [r.status, r.lostReason])).toEqual([
      ["lost", "Budget"],
      ["lost", "Budget"],
    ]);
    // Reopening clears the reason.
    await as(owner, (tx) => bulkUpdateOpportunities(tx, subAccountId, [deals.A!], { status: "open" }));
    const [a] = await t.admin.select().from(opportunities).where(inArray(opportunities.id, [deals.A!]));
    expect(a).toMatchObject({ status: "open", lostReason: null });
  });

  it("refuse a stage of another pipeline, an empty change and too many deals", async () => {
    await expect(as(owner, (tx) => bulkUpdateOpportunities(tx, subAccountId, [deals.R!], { stageId: sales.stages[0]!.id }))).rejects.toThrow("That stage isn't in these deals' pipeline.");
    await expect(as(owner, (tx) => bulkUpdateOpportunities(tx, subAccountId, [deals.A!], {}))).rejects.toThrow("Choose a stage or a status.");
    await expect(as(owner, (tx) => bulkUpdateOpportunities(tx, subAccountId, [], { status: "won" }))).rejects.toThrow("Select at least one deal.");
    const many = Array.from({ length: 501 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    await expect(as(owner, (tx) => bulkDeleteOpportunities(tx, subAccountId, many))).rejects.toThrow("Select at most 500 deals at a time.");
  });

  it("only touch deals the person can see", async () => {
    await expect(as(outsider, (tx) => bulkUpdateOpportunities(tx, subAccountId, [deals.A!], { status: "won" }))).rejects.toThrow("Those deals no longer exist, or you can't change them.");
    await expect(as(outsider, (tx) => bulkDeleteOpportunities(tx, subAccountId, [deals.A!]))).rejects.toThrow("Those deals no longer exist, or you can't delete them.");
    const [a] = await t.admin.select().from(opportunities).where(inArray(opportunities.id, [deals.A!]));
    expect(a!.status).toBe("open");
  });

  it("delete selected deals", async () => {
    expect(await as(owner, (tx) => bulkDeleteOpportunities(tx, subAccountId, [deals.B!, deals.C!]))).toBe(2);
    const left = await t.admin.select({ title: opportunities.title }).from(opportunities).where(inArray(opportunities.id, Object.values(deals)));
    expect(left.map((r) => r.title).sort()).toEqual(["A", "R"]);
  });
});

describe("deals: bulk owner and contact tags (list view)", () => {
  it("assign an owner from the team, clear it, and refuse someone outside the team", async () => {
    const scope = { agencyId, subAccountId };
    // Deals start owned by their creator, so assigning the owner again changes nothing.
    expect(await as(owner, (tx) => bulkAssignDealOwner(tx, scope, [deals.A!, deals.R!], owner))).toBe(0);
    expect(await as(owner, (tx) => bulkAssignDealOwner(tx, scope, [deals.A!, deals.R!], null))).toBe(2);
    let rows = await t.admin.select({ owner: opportunities.ownerUserId }).from(opportunities).where(inArray(opportunities.id, [deals.A!, deals.R!]));
    expect(rows.map((r) => r.owner)).toEqual([null, null]);
    expect(await as(owner, (tx) => bulkAssignDealOwner(tx, scope, [deals.A!], owner))).toBe(1);
    rows = await t.admin.select({ owner: opportunities.ownerUserId }).from(opportunities).where(inArray(opportunities.id, [deals.A!]));
    expect(rows[0]!.owner).toBe(owner);
    await expect(as(owner, (tx) => bulkAssignDealOwner(tx, scope, [deals.A!], outsider))).rejects.toThrow("Pick someone on this account's team.");
    // Someone outside the account changes nothing.
    expect(await as(outsider, (tx) => bulkAssignDealOwner(tx, scope, [deals.A!], null)).catch(() => 0)).toBe(0);
    rows = await t.admin.select({ owner: opportunities.ownerUserId }).from(opportunities).where(inArray(opportunities.id, [deals.A!]));
    expect(rows[0]!.owner).toBe(owner);
  });

  it("add and remove a tag on the deals' contacts, each contact once", async () => {
    const [c2] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Ravi", tags: ["Hot"] }).returning({ id: contacts.id });
    const d = await as(owner, (tx) =>
      createOpportunity(tx, { agencyId, subAccountId, userId: owner }, { contactId: c2!.id, pipelineId: sales.id, stageId: sales.stages[0]!.id, title: "D" }),
    );
    // A and R share Asha; D is Ravi's, who is already tagged "Hot" (any case).
    expect(await as(owner, (tx) => bulkTagDealContacts(tx, subAccountId, [deals.A!, deals.R!, d.id], "hot", "add"))).toBe(1);
    const tagsOf = async () =>
      Object.fromEntries(
        (await t.admin.select({ name: contacts.firstName, tags: contacts.tags }).from(contacts).where(inArray(contacts.firstName, ["Asha", "Ravi"]))).map((r) => [r.name, r.tags]),
      );
    expect(await tagsOf()).toEqual({ Asha: ["hot"], Ravi: ["Hot"] });
    expect(await as(owner, (tx) => bulkTagDealContacts(tx, subAccountId, [deals.A!, d.id], "HOT", "remove"))).toBe(2);
    expect(await tagsOf()).toEqual({ Asha: [], Ravi: [] });
    // Someone outside the account tags nobody.
    expect(await as(outsider, (tx) => bulkTagDealContacts(tx, subAccountId, [deals.A!], "x", "add"))).toBe(0);
  });

  it("add the deals' contacts to an active automation, each contact once", async () => {
    const wf = await as(owner, (tx) => createWorkflow(tx, { agencyId, subAccountId, userId: owner }, "Follow up"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "Follow up", trigger: { type: "contact_created" }, steps: [{ id: "a", type: "add_tag", tag: "followed" }] }));
    await expect(as(owner, (tx) => bulkEnrollDealContacts(tx, subAccountId, [deals.A!], wf))).rejects.toThrow("Turn the automation on");
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    // A and R are both Asha's: one contact added.
    expect(await as(owner, (tx) => bulkEnrollDealContacts(tx, subAccountId, [deals.A!, deals.R!], wf))).toEqual({ added: 1, contacts: 1 });
    expect(await as(owner, (tx) => bulkEnrollDealContacts(tx, subAccountId, [deals.A!], wf))).toEqual({ added: 0, contacts: 1 });
    expect(await as(outsider, (tx) => bulkEnrollDealContacts(tx, subAccountId, [deals.A!], wf))).toEqual({ added: 0, contacts: 0 });
  });
});

describe("deals: lost reasons", () => {
  it("suggest the account's lost reasons, most used first, each once in any case", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const [c] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Lost" }).returning({ id: contacts.id });
    const ids: string[] = [];
    for (const title of ["L1", "L2", "L3", "L4"]) ids.push((await as(owner, (tx) => createOpportunity(tx, scope, { contactId: c!.id, pipelineId: sales.id, stageId: sales.stages[0]!.id, title }, undefined, { allowDuplicate: true }))).id);
    await as(owner, (tx) => bulkUpdateOpportunities(tx, subAccountId, [ids[0]!, ids[1]!], { status: "lost", lostReason: "Budget" }));
    await as(owner, (tx) => bulkUpdateOpportunities(tx, subAccountId, [ids[2]!], { status: "lost", lostReason: " budget " }));
    await as(owner, (tx) => bulkUpdateOpportunities(tx, subAccountId, [ids[3]!], { status: "lost", lostReason: "Timing" }));
    expect(await as(owner, (tx) => listLostReasons(tx, subAccountId))).toEqual(["Budget", "Timing"]);
    expect(await as(outsider, (tx) => listLostReasons(tx, subAccountId))).toEqual([]);
  });
});
