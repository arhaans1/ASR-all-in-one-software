import { contacts, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { commonLostReasons, createAgency, createOpportunity, createPipeline, createSubAccount, listPipelinesWithStages, setOpportunityStatus } from "../src";

// The lost reasons offered when a deal is marked lost: most used first, the same reason typed differently counted once,
// blank and very long ones left out, other accounts' reasons never shown.
let t: TestDb;
let owner: string;
let outsider: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  const agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  const scope = { agencyId, subAccountId, userId: owner };
  await as(owner, (tx) => createPipeline(tx, scope, { name: "Sales", stages: ["New"] }));
  const [p] = await as(owner, (tx) => listPipelinesWithStages(tx, subAccountId));
  const [c] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Asha" }).returning({ id: contacts.id });
  const reasons = ["Budget", " budget ", "BUDGET", "Timing", "Timing", "Chose a competitor", "", "x".repeat(120)];
  for (const [i, reason] of reasons.entries()) {
    const d = await as(owner, (tx) => createOpportunity(tx, scope, { contactId: c!.id, pipelineId: p!.id, stageId: p!.stages[0]!.id, title: `D${i}` }));
    await as(owner, (tx) => setOpportunityStatus(tx, subAccountId, d.id, "lost", reason));
  }
  // A won deal's (cleared) reason doesn't count.
  const won = await as(owner, (tx) => createOpportunity(tx, scope, { contactId: c!.id, pipelineId: p!.id, stageId: p!.stages[0]!.id, title: "Won" }));
  await as(owner, (tx) => setOpportunityStatus(tx, subAccountId, won.id, "won", "Budget"));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("common lost reasons", () => {
  it("lists the most used first, each reason once", async () => {
    expect(await as(owner, (tx) => commonLostReasons(tx, subAccountId))).toEqual(["Budget", "Timing", "Chose a competitor"]);
    expect(await as(owner, (tx) => commonLostReasons(tx, subAccountId, 1))).toEqual(["Budget"]);
  });

  it("shows nothing to someone outside the account", async () => {
    expect(await as(outsider, (tx) => commonLostReasons(tx, subAccountId))).toEqual([]);
  });
});
