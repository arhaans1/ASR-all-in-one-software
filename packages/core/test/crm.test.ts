import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addToContact,
  listContactEmails,
  addNote,
  createAgency,
  createContact,
  createOpportunity,
  createSubAccount,
  deleteContact,
  getBoard,
  getSubAccountAccess,
  getWorkspaces,
  listContacts,
  listNotes,
  listPipelines,
  moveOpportunity,
  setOpportunityStatus,
  toPrefixQuery,
  UserFacingError,
  visibleModules,
} from "../src";

let t: TestDb;
let owner: string;
let clientUser: string;
let agencyId: string;
let subAccountId: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  clientUser = await t.createUser("client@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR Media", slug: "asr-media" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Dr. Mehta Clinic" }));
  await t.admin
    .insert(subAccountMembers)
    .values({ subAccountId, agencyId, userId: clientUser, role: "user", modules: ["contacts"] });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("tenancy", () => {
  it("rejects a duplicate agency slug with a friendly message", async () => {
    const other = await t.createUser("other@example.com");
    await expect(as(other, (tx) => createAgency(tx, { name: "Copycat", slug: "asr-media" }))).rejects.toThrow(
      UserFacingError,
    );
  });

  it("lists workspaces per user", async () => {
    const mine = await as(owner, (tx) => getWorkspaces(tx, owner));
    expect(mine.agencies).toEqual([expect.objectContaining({ id: agencyId, role: "owner" })]);
    expect(mine.subAccounts.map((s) => s.name)).toEqual(["Dr. Mehta Clinic"]);

    const client = await as(clientUser, (tx) => getWorkspaces(tx, clientUser));
    expect(client.agencies).toEqual([]);
    expect(client.subAccounts.map((s) => s.id)).toEqual([subAccountId]);
  });

  it("works out each user's level and menu", async () => {
    const o = await as(owner, (tx) => getSubAccountAccess(tx, owner, subAccountId));
    expect(o?.level).toBe("agency_owner");
    expect(visibleModules(o!.level, o!.modules).map((m) => m.key)).toEqual(["contacts", "opportunities", "conversations", "calendars", "funnels", "automations", "social", "meta_ads", "google_ads", "webinars", "reputation", "payments", "courses", "community", "project_studio", "docs", "reporting", "onboarding", "projects"]);

    const c = await as(clientUser, (tx) => getSubAccountAccess(tx, clientUser, subAccountId));
    expect(c?.level).toBe("user");
    expect(visibleModules(c!.level, c!.modules).map((m) => m.key)).toEqual(["contacts"]);

    const stranger = await t.createUser("stranger@example.com");
    expect(await as(stranger, (tx) => getSubAccountAccess(tx, stranger, subAccountId))).toBeNull();
  });

  it("gives every new sub-account a starter pipeline", async () => {
    const [pipeline] = await as(owner, (tx) => listPipelines(tx, subAccountId));
    const board = await as(owner, (tx) => getBoard(tx, subAccountId, pipeline!.id));
    expect(board.map((s) => s.name)).toEqual(["New lead", "Contacted", "Qualified", "Proposal sent", "Negotiation"]);
  });
});

describe("contacts", () => {
  it("creates, searches and de-duplicates by email", async () => {
    await as(owner, (tx) =>
      createContact(tx, scope(), { firstName: "Priya", lastName: "Sharma", email: "Priya@Example.com", phone: "+91 98100 00001" }),
    );
    await as(owner, (tx) => createContact(tx, scope(), { firstName: "Rahul", companyName: "Acme Foods" }));

    await expect(as(owner, (tx) => createContact(tx, scope(), { email: "priya@example.com" }))).rejects.toThrow(
      "Priya Sharma already has this email.",
    );
    await expect(as(owner, (tx) => createContact(tx, scope(), { source: "ads" }))).rejects.toThrow();
    // The same phone in another format is caught: one number, one contact. The error says whose it is, for Open contact and Merge.
    const dup = await as(owner, (tx) => createContact(tx, scope(), { firstName: "Copy", phone: "098100 00001" })).catch((e: { code?: string; message: string }) => e);
    expect(dup).toMatchObject({ code: "duplicate_phone", message: "Priya Sharma already has this phone number.", ref: expect.any(String) });
    // "Merge" puts what was typed on that contact, replacing nothing they have: the other email is kept beside theirs.
    await as(owner, (tx) => addToContact(tx, scope(), (dup as unknown as { ref: string }).ref, { firstName: "Copy", email: "priya.work@example.com", companyName: "Glow", tags: ["walk-in"] }));
    const merged = (await as(owner, (tx) => listContacts(tx, subAccountId, { q: "priya.work@example.com" }))).rows;
    expect(merged).toMatchObject([{ firstName: "Priya", email: "priya@example.com", phone: "+919810000001", companyName: "Glow", tags: ["walk-in"] }]);
    expect((await as(owner, (tx) => listContactEmails(tx, subAccountId, merged[0]!.id))).map((e) => e.email)).toEqual(["priya.work@example.com"]);

    const byName = await as(owner, (tx) => listContacts(tx, subAccountId, { q: "pri sha" }));
    expect(byName.rows.map((r) => r.email)).toEqual(["priya@example.com"]);
    const byCompany = await as(owner, (tx) => listContacts(tx, subAccountId, { q: "acme" }));
    expect(byCompany.rows.map((r) => r.firstName)).toEqual(["Rahul"]);
    const byPhone = await as(owner, (tx) => listContacts(tx, subAccountId, { q: "98100" }));
    expect(byPhone.total).toBe(1);
    const all = await as(clientUser, (tx) => listContacts(tx, subAccountId));
    expect(all.total).toBe(2);
  });

  it("keeps notes on the timeline with their author", async () => {
    const { rows } = await as(owner, (tx) => listContacts(tx, subAccountId, { q: "priya" }));
    await as(owner, (tx) => addNote(tx, scope(), rows[0]!.id, { body: "Called, wants a demo" }));
    const notes = await as(clientUser, (tx) => listNotes(tx, subAccountId, rows[0]!.id));
    expect(notes).toEqual([expect.objectContaining({ body: "Called, wants a demo", authorEmail: "owner@example.com" })]);
  });

  it("builds safe search queries", () => {
    expect(toPrefixQuery("  o'brien & co!  ")).toBe("o:* & brien:* & co:*");
    expect(toPrefixQuery("!!!")).toBeNull();
  });
});

describe("opportunities", () => {
  it("moves deals through stages and closes them", async () => {
    const [pipeline] = await as(owner, (tx) => listPipelines(tx, subAccountId));
    const board = await as(owner, (tx) => getBoard(tx, subAccountId, pipeline!.id));
    const { rows } = await as(owner, (tx) => listContacts(tx, subAccountId, { q: "priya" }));

    const deal = await as(owner, (tx) =>
      createOpportunity(tx, scope(), {
        pipelineId: pipeline!.id,
        stageId: board[0]!.id,
        contactId: rows[0]!.id,
        title: "Clinic growth package",
        value: 45000,
      }),
    );
    await as(owner, (tx) => moveOpportunity(tx, subAccountId, deal.id, board[2]!.id));
    let after = await as(owner, (tx) => getBoard(tx, subAccountId, pipeline!.id));
    expect(after[2]).toMatchObject({ name: "Qualified", total: 45000 });
    expect(after[2]!.opportunities[0]).toMatchObject({ title: "Clinic growth package", contactName: "Priya Sharma" });

    await as(owner, (tx) => setOpportunityStatus(tx, subAccountId, deal.id, "won"));
    after = await as(owner, (tx) => getBoard(tx, subAccountId, pipeline!.id));
    expect(after.every((s) => s.opportunities.length === 0)).toBe(true);
  });

  it("refuses to move a deal into another pipeline's stage", async () => {
    const otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other client" }));
    const [otherPipeline] = await as(owner, (tx) => listPipelines(tx, otherSub));
    const otherBoard = await as(owner, (tx) => getBoard(tx, otherSub, otherPipeline!.id));

    const [pipeline] = await as(owner, (tx) => listPipelines(tx, subAccountId));
    const board = await as(owner, (tx) => getBoard(tx, subAccountId, pipeline!.id));
    const { rows } = await as(owner, (tx) => listContacts(tx, subAccountId, { q: "rahul" }));
    const deal = await as(owner, (tx) =>
      createOpportunity(tx, scope(), { pipelineId: pipeline!.id, stageId: board[0]!.id, contactId: rows[0]!.id, title: "X" }),
    );
    await expect(as(owner, (tx) => moveOpportunity(tx, subAccountId, deal.id, otherBoard[0]!.id))).rejects.toThrow(
      UserFacingError,
    );
  });
});
