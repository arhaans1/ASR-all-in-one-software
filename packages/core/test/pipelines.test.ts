import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addStage,
  createAgency,
  createContact,
  createOpportunity,
  createPipeline,
  createSubAccount,
  deleteOpportunity,
  deletePipeline,
  deleteStage,
  getBoard,
  listPipelineSummaries,
  listStages,
  renamePipeline,
  renameStage,
  reorderStages,
  updateOpportunity,
  UserFacingError,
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
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: member, role: "user", modules: ["contacts", "opportunities"] });
  contactId = (await as(owner, (tx) => createContact(tx, { ...scope(), userId: owner }, { firstName: "Priya" }))).id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("pipelines", () => {
  it("create, rename and list with counts", async () => {
    const id = await as(owner, (tx) => createPipeline(tx, scope(), { name: "Webinar funnel", stages: ["Registered", "Attended", "Bought"] }));
    await as(owner, (tx) => renamePipeline(tx, subAccountId, id, "Webinar leads"));
    const all = await as(owner, (tx) => listPipelineSummaries(tx, subAccountId));
    expect(all.map((p) => [p.name, p.stageCount, p.openDeals])).toEqual([
      ["Sales pipeline", 5, 0],
      ["Webinar leads", 3, 0],
    ]);
  });

  it("team members can't change pipeline structure", async () => {
    const [p] = await as(owner, (tx) => listPipelineSummaries(tx, subAccountId));
    await expect(as(member, (tx) => createPipeline(tx, scope(), { name: "Mine" }))).rejects.toThrow("Only admins");
    await expect(as(member, (tx) => renamePipeline(tx, subAccountId, p!.id, "X"))).rejects.toThrow("Only admins");
    await expect(as(member, (tx) => addStage(tx, scope(), p!.id, "X"))).rejects.toThrow("Only admins");
  });

  it("won't delete a pipeline with deals, or the last one", async () => {
    const [sales, webinar] = await as(owner, (tx) => listPipelineSummaries(tx, subAccountId));
    const [stage] = await as(owner, (tx) => listStages(tx, subAccountId, webinar!.id));
    const deal = await as(owner, (tx) =>
      createOpportunity(tx, { ...scope(), userId: owner }, { pipelineId: webinar!.id, stageId: stage!.id, contactId, title: "Seat" }),
    );
    await expect(as(owner, (tx) => deletePipeline(tx, subAccountId, webinar!.id))).rejects.toThrow("still has 1 deal");
    await as(owner, (tx) => deleteOpportunity(tx, subAccountId, deal.id));
    await as(owner, (tx) => deletePipeline(tx, subAccountId, webinar!.id));
    await expect(as(owner, (tx) => deletePipeline(tx, subAccountId, sales!.id))).rejects.toThrow("at least one pipeline");
  });
});

describe("stages", () => {
  it("add, rename and reorder", async () => {
    const [p] = await as(owner, (tx) => listPipelineSummaries(tx, subAccountId));
    const won = await as(owner, (tx) => addStage(tx, scope(), p!.id, "Closed"));
    await as(owner, (tx) => renameStage(tx, subAccountId, won, "Closed – won"));
    let stages = await as(owner, (tx) => listStages(tx, subAccountId, p!.id));
    expect(stages.at(-1)).toMatchObject({ name: "Closed – won", position: 5 });

    const reversed = stages.map((s) => s.id).reverse();
    await as(owner, (tx) => reorderStages(tx, subAccountId, p!.id, reversed));
    stages = await as(owner, (tx) => listStages(tx, subAccountId, p!.id));
    expect(stages.map((s) => s.id)).toEqual(reversed);

    // A stale or partial list is refused rather than half-applied.
    await expect(as(owner, (tx) => reorderStages(tx, subAccountId, p!.id, reversed.slice(1)))).rejects.toThrow("Refresh");
  });

  it("refuses a second stage with the same name, ignoring case", async () => {
    const [p] = await as(owner, (tx) => listPipelineSummaries(tx, subAccountId));
    const stages = await as(owner, (tx) => listStages(tx, subAccountId, p!.id));
    const taken = stages[0]!.name;
    await expect(as(owner, (tx) => addStage(tx, scope(), p!.id, ` ${taken.toUpperCase()} `))).rejects.toThrow("already has a stage");
    await expect(as(owner, (tx) => renameStage(tx, subAccountId, stages[1]!.id, taken.toLowerCase()))).rejects.toThrow("already has a stage");
    // Renaming a stage to its own name (or a new case of it) is fine.
    await as(owner, (tx) => renameStage(tx, subAccountId, stages[0]!.id, taken.toUpperCase()));
    await as(owner, (tx) => renameStage(tx, subAccountId, stages[0]!.id, taken));
    expect((await as(owner, (tx) => listStages(tx, subAccountId, p!.id))).length).toBe(stages.length);
    await expect(as(owner, (tx) => createPipeline(tx, scope(), { name: "Dupes", stages: ["A", "a"] }))).rejects.toThrow("different name");
  });

  it("deleting a stage with deals requires somewhere to move them", async () => {
    const [p] = await as(owner, (tx) => listPipelineSummaries(tx, subAccountId));
    const [first, second] = await as(owner, (tx) => listStages(tx, subAccountId, p!.id));
    await as(owner, (tx) =>
      createOpportunity(tx, { ...scope(), userId: owner }, { pipelineId: p!.id, stageId: first!.id, contactId, title: "Big deal", value: 1000 }),
    );
    await expect(as(owner, (tx) => deleteStage(tx, subAccountId, first!.id))).rejects.toThrow("Choose a stage");
    await as(owner, (tx) => deleteStage(tx, subAccountId, first!.id, second!.id));
    const board = await as(owner, (tx) => getBoard(tx, subAccountId, p!.id));
    expect(board.find((s) => s.id === second!.id)?.opportunities.map((o) => o.title)).toEqual(["Big deal"]);
    expect(board.some((s) => s.id === first!.id)).toBe(false);
  });

  it("refuses moving deals into another pipeline's stage and deleting the last stage", async () => {
    const otherId = await as(owner, (tx) => createPipeline(tx, scope(), { name: "Other", stages: ["Only"] }));
    const [only] = await as(owner, (tx) => listStages(tx, subAccountId, otherId));
    const [p] = await as(owner, (tx) => listPipelineSummaries(tx, subAccountId));
    const [withDeal] = (await as(owner, (tx) => getBoard(tx, subAccountId, p!.id))).filter((s) => s.opportunities.length);
    await expect(as(owner, (tx) => deleteStage(tx, subAccountId, withDeal!.id, only!.id))).rejects.toThrow("Choose a stage");
    await expect(as(owner, (tx) => deleteStage(tx, subAccountId, only!.id))).rejects.toThrow("at least one stage");
  });
});

describe("deals", () => {
  it("edit details, mark lost with a reason, and filter the board by status", async () => {
    const [p] = await as(owner, (tx) => listPipelineSummaries(tx, subAccountId));
    const open = await as(member, (tx) => getBoard(tx, subAccountId, p!.id));
    const deal = open.flatMap((s) => s.opportunities)[0]!;
    await as(member, (tx) =>
      updateOpportunity(tx, subAccountId, deal.id, { title: "Bigger deal", value: 2500, contactId, status: "lost", lostReason: "Budget" }),
    );
    expect((await as(member, (tx) => getBoard(tx, subAccountId, p!.id))).flatMap((s) => s.opportunities)).toHaveLength(0);
    const lost = (await as(member, (tx) => getBoard(tx, subAccountId, p!.id, "lost"))).flatMap((s) => s.opportunities);
    expect(lost).toEqual([expect.objectContaining({ title: "Bigger deal", value: 2500, lostReason: "Budget", status: "lost" })]);

    await as(member, (tx) => updateOpportunity(tx, subAccountId, deal.id, { title: "Bigger deal", value: 2500, contactId, status: "open", lostReason: "ignored" }));
    const reopened = (await as(member, (tx) => getBoard(tx, subAccountId, p!.id))).flatMap((s) => s.opportunities);
    expect(reopened[0]).toMatchObject({ status: "open", lostReason: null });
  });

  it("rejects bad input", async () => {
    await expect(
      as(owner, (tx) => updateOpportunity(tx, subAccountId, crypto.randomUUID(), { title: "x", value: 1, contactId, status: "open" })),
    ).rejects.toThrow(UserFacingError);
    await expect(
      as(owner, (tx) => updateOpportunity(tx, subAccountId, crypto.randomUUID(), { title: "", value: -1, contactId, status: "open" })),
    ).rejects.toThrow();
  });
});

describe("deal cards", () => {
  it("cards carry contact details, owner, note count and both dates; each person keeps their own card fields", async () => {
    const { addNote, getPreferences, savePreferences, parseDealCard, DEFAULT_DEAL_CARD } = await import("../src");
    const c = await as(owner, (tx) => createContact(tx, { ...scope(), userId: owner }, { firstName: "Rohan", phone: "+91 98000 11111", email: "rohan@example.com", companyName: "Rohan Dental", tags: ["vip"], source: "Website" }));
    const [p] = await as(owner, (tx) => listPipelineSummaries(tx, subAccountId));
    const [stage] = await as(owner, (tx) => listStages(tx, subAccountId, p!.id));
    await as(owner, (tx) => createOpportunity(tx, { ...scope(), userId: owner }, { pipelineId: p!.id, stageId: stage!.id, contactId: c.id, title: "Implants", value: 90000 }));
    await as(owner, (tx) => addNote(tx, { ...scope(), userId: owner }, c.id, { body: "Wants EMI" }));
    await as(owner, (tx) => addNote(tx, { ...scope(), userId: owner }, c.id, { body: "Call after 6pm" }));
    await as(owner, (tx) => addNote(tx, { ...scope(), userId: owner }, contactId, { body: "A note on someone else" })); // must not count
    const deal = (await as(member, (tx) => getBoard(tx, subAccountId, p!.id))).flatMap((s) => s.opportunities).find((d) => d.title === "Implants")!;
    expect(deal).toMatchObject({ contactName: "Rohan", contactPhone: "+919800011111", companyName: "Rohan Dental", tags: ["vip"], source: "Website", ownerName: "owner", noteCount: 2 });
    expect(deal.createdAt).toBeInstanceOf(Date);

    // Without the Contacts module the note count is 0 (notes stay private to contact access).
    const oppOnly = await t.createUser("opps@example.com");
    await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: oppOnly, role: "user", modules: ["opportunities"] });
    const hidden = (await as(oppOnly, (tx) => getBoard(tx, subAccountId, p!.id))).flatMap((s) => s.opportunities).find((d) => d.title === "Implants")!;
    expect(hidden.noteCount).toBe(0);

    // Card fields are per person.
    expect(parseDealCard((await as(member, (tx) => getPreferences(tx, member))).dealCard)).toEqual(DEFAULT_DEAL_CARD);
    await as(member, (tx) => savePreferences(tx, member, { dealCard: ["value", "phone", "custom:budget", "bogus"] }));
    await as(member, (tx) => savePreferences(tx, member, { theme: "dark" }));
    const prefs = await as(member, (tx) => getPreferences(tx, member));
    expect(prefs).toEqual({ dealCard: ["value", "phone", "custom:budget", "bogus"], theme: "dark" });
    expect(parseDealCard(prefs.dealCard, ["budget"])).toEqual(["value", "phone", "custom:budget"]);
    expect(await as(owner, (tx) => getPreferences(tx, owner))).toEqual({});
    await expect(as(owner, (tx) => savePreferences(tx, owner, { evil: 1 } as never))).rejects.toThrow();
  });
});
