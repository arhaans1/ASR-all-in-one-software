import { contacts, opportunities, withUser, type UserTx } from "@asr/db";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  bulkDeleteOpportunities,
  bulkUpdateOpportunities,
  createAgency,
  createOpportunity,
  createPipeline,
  createSubAccount,
  getBoard,
  listPipelinesWithStages,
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
  await as(owner, (tx) => createPipeline(tx, scope, { name: "Sales", stages: ["New", "Booked", "Paid"] }));
  await as(owner, (tx) => createPipeline(tx, scope, { name: "Renewals", stages: ["Due"] }));
  const ps = await as(owner, (tx) => listPipelinesWithStages(tx, subAccountId));
  sales = ps.find((p) => p.name === "Sales")!;
  renewals = ps.find((p) => p.name === "Renewals")!;
  const [c] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Asha" }).returning({ id: contacts.id });
  for (const title of ["A", "B", "C"]) {
    const d = await as(owner, (tx) => createOpportunity(tx, scope, { contactId: c!.id, pipelineId: sales.id, stageId: sales.stages[0]!.id, title }));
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
