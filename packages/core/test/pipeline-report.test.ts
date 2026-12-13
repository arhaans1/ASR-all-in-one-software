import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createContact,
  createOpportunity,
  createPipeline,
  createSubAccount,
  listStages,
  moveOpportunity,
  pipelineReport,
  setOpportunityStatus,
  stageConversion,
} from "../src";

let t: TestDb;
let owner: string;
let member: string;
let agencyId: string;
let subAccountId: string;
let contactId: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = () => ({ agencyId, subAccountId });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: member, role: "user", modules: ["contacts"] });
  contactId = (await as(owner, (tx) => createContact(tx, { ...scope(), userId: owner }, { firstName: "Priya" }))).id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("pipeline report", () => {
  it("counts deals reaching each stage, moving on and won, from the stage history", async () => {
    const pipelineId = await as(owner, (tx) => createPipeline(tx, scope(), { name: "IVF leads", stages: ["New", "Call booked", "Consult done"], allowDuplicateDeals: true }));
    const [s1, s2, s3] = await as(owner, (tx) => listStages(tx, subAccountId, pipelineId));
    const deal = (title: string, value: number) =>
      as(owner, (tx) => createOpportunity(tx, { ...scope(), userId: owner }, { pipelineId, stageId: s1!.id, contactId, title, value }, undefined, { allowDuplicate: true }));
    const a = await deal("A", 1000);
    const b = await deal("B", 2000);
    await deal("C", 500);
    await as(owner, (tx) => moveOpportunity(tx, subAccountId, a.id, s2!.id));
    await as(owner, (tx) => moveOpportunity(tx, subAccountId, b.id, s2!.id));
    await as(owner, (tx) => moveOpportunity(tx, subAccountId, a.id, s3!.id));
    await as(owner, (tx) => setOpportunityStatus(tx, subAccountId, b.id, "won"));

    const moves = await t.admin.execute<{ from_stage_id: string | null; stage_id: string; moved_by: string | null }>(
      sql`select from_stage_id, stage_id, moved_by from deal_stage_moves where opportunity_id = ${a.id} order by moved_at`,
    );
    expect([...moves].map((m) => [m.from_stage_id, m.stage_id])).toEqual([
      [null, s1!.id],
      [s1!.id, s2!.id],
      [s2!.id, s3!.id],
    ]);
    expect(moves[0]!.moved_by).toBe(owner);

    const r = await as(owner, (tx) => pipelineReport(tx, subAccountId, 30, pipelineId));
    expect(r.pipelineId).toBe(pipelineId);
    expect(r.stages.map((s) => [s.name, s.openDeals, s.reached, s.movedOn])).toEqual([
      ["New", 1, 3, 2],
      ["Call booked", 0, 2, 2],
      ["Consult done", 1, 1, 0],
    ]);
    expect(r.stages[0]!.reachedValue).toBe(3500);
    expect(r.stages[2]!.openValue).toBe(1000);
    expect(r.stages[0]!.avgDays).not.toBeNull();
    expect(r.stages[2]!.avgDays).toBeNull();
    expect(r.won).toEqual({ deals: 1, value: 2000 });
    expect(stageConversion(r.stages[0]!)).toBeCloseTo(2 / 3);
    expect(stageConversion({ reached: 0, movedOn: 0 })).toBeNull();
  });

  it("falls back to the pipeline that has deals, and shows nothing without the Opportunities module", async () => {
    const r = await as(owner, (tx) => pipelineReport(tx, subAccountId, 7, "not-a-pipeline"));
    expect(r.pipelines.length).toBe(2);
    const withDeals = r.pipelines.find((p) => p.name === "IVF leads")!;
    expect(r.pipelines[0]!.id).not.toBe(withDeals.id);
    expect(r.pipelineId).toBe(withDeals.id);
    const m = await as(member, (tx) => pipelineReport(tx, subAccountId, 30));
    expect(m).toEqual({ days: 30, pipelines: [], pipelineId: null, stages: [], won: { deals: 0, value: 0 } });
    const rows = await as(member, (tx) => tx.execute(sql`select count(*)::int as n from deal_stage_moves`));
    expect((rows as unknown as { n: number }[])[0]!.n).toBe(0);
  });
});
