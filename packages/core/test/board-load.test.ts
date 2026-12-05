import { withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createContact,
  createOpportunity,
  createPipeline,
  createSubAccount,
  getBoard,
  listPipelineSummaries,
  listStages,
  loadBoard,
  setOpportunityStatus,
  type DealStatus,
} from "../src";

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
let second: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

// What the deals page loaded before, in one transaction: the list, then the board of the chosen pipeline.
async function before(userId: string, pipelineParam: string | undefined, status: DealStatus) {
  return as(userId, async (tx) => {
    const pipelines = await listPipelineSummaries(tx, subAccountId);
    const pipeline = pipelines.find((p) => p.id === pipelineParam) ?? pipelines[0];
    if (!pipeline) return null;
    const board = await getBoard(tx, subAccountId, pipeline.id, status);
    const openBoard = status === "open" ? board : await getBoard(tx, subAccountId, pipeline.id, "open");
    return { pipelineId: pipeline.id, board, openBoard };
  });
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  second = await as(owner, (tx) => createPipeline(tx, { agencyId, subAccountId }, { name: "Webinar", stages: ["Registered", "Bought"] }));
  const [first] = await as(owner, (tx) => listPipelineSummaries(tx, subAccountId));
  for (const [pipelineId, n] of [[first!.id, 6], [second, 4]] as const) {
    const stages = await as(owner, (tx) => listStages(tx, subAccountId, pipelineId));
    for (let i = 0; i < n; i++) {
      const contact = await as(owner, (tx) => createContact(tx, { agencyId, subAccountId, userId: owner }, { firstName: `P${pipelineId.slice(0, 4)}${i}` }));
      const deal = await as(owner, (tx) =>
        createOpportunity(tx, { agencyId, subAccountId, userId: owner }, { pipelineId, stageId: stages[i % stages.length]!.id, contactId: contact.id, title: `Deal ${i}`, value: 1000 * (i + 1) }),
      );
      if (i % 3 === 2) await as(owner, (tx) => setOpportunityStatus(tx, subAccountId, deal.id, "won"));
    }
  }
});

afterAll(async () => {
  await t?.cleanup();
});

describe("deals page: board loaded beside the pipeline list", () => {
  it("gives the same board as loading the list first, for every pipeline and status", async () => {
    for (const status of ["open", "won", "lost"] as const) {
      for (const param of [undefined, second]) {
        const want = await before(owner, param, status);
        const got = await as(owner, (tx) => loadBoard(tx, subAccountId, param, status));
        expect(got).toEqual(want);
        if (status !== "lost") expect(got!.board.flatMap((s) => s.opportunities).length).toBeGreaterThan(0);
      }
    }
  });

  it("an address that isn't an id shows the first pipeline; an unknown id is flagged so the page loads the right one", async () => {
    const first = await before(owner, undefined, "open");
    expect(await as(owner, (tx) => loadBoard(tx, subAccountId, "nope", "open"))).toEqual(first);
    const unknown = "00000000-0000-4000-8000-000000000000";
    const guess = await as(owner, (tx) => loadBoard(tx, subAccountId, unknown, "open"));
    expect(guess).toEqual({ pipelineId: unknown, board: [], openBoard: [] });
    expect((await before(owner, unknown, "open"))!.pipelineId).toBe(first!.pipelineId); // differs, so the page loads again
  });

  it("someone outside the account sees nothing, as before", async () => {
    expect(await before(outsider, undefined, "open")).toBeNull();
    expect(await as(outsider, (tx) => loadBoard(tx, subAccountId, undefined, "open"))).toBeNull();
    expect(await as(outsider, (tx) => loadBoard(tx, subAccountId, second, "open"))).toEqual({ pipelineId: second, board: [], openBoard: [] });
  });
});
