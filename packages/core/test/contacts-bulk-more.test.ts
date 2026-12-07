import { contactNotes, contacts, opportunities, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { bulkAddToPipeline, bulkSetDnd, createAgency, createContact, createPipeline, createSubAccount, listStages } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let viewer: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
let ids: string[];
let foreignId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = (userId = owner, sub = () => subAccountId) => ({ agencyId, subAccountId: sub(), userId });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  viewer = await t.createUser("viewer@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR Media", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: viewer, role: "user", modules: ["contacts"] });
  ids = await as(owner, async (tx) => [
    (await createContact(tx, scope(), { firstName: "Asha", lastName: "Rao", email: "asha@example.com" })).id,
    (await createContact(tx, scope(), { email: "no.name@example.com" })).id,
    (await createContact(tx, scope(), { firstName: "Vikram", phone: "+919845012345" })).id,
  ]);
  foreignId = await as(owner, async (tx) => (await createContact(tx, scope(owner, () => otherSub), { firstName: "Elsewhere" })).id);
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Bulk Do not disturb", () => {
  it("turns channels on and off, only changing (and noting) contacts that weren't already that way", async () => {
    await t.admin.update(contacts).set({ dndChannels: ["email"] }).where(eq(contacts.id, ids[0]!));
    expect(await as(owner, (tx) => bulkSetDnd(tx, scope(), ids, ["email"], true))).toBe(2);
    expect(await as(owner, (tx) => bulkSetDnd(tx, scope(), ids, ["whatsapp", "email"], true))).toBe(3);
    const after = await t.admin.select({ id: contacts.id, dnd: contacts.dndChannels }).from(contacts).where(eq(contacts.subAccountId, subAccountId));
    expect(after.every((c) => c.dnd.join() === "email,whatsapp")).toBe(true);

    expect(await as(owner, (tx) => bulkSetDnd(tx, scope(), ids, ["email"], false))).toBe(3);
    expect(await as(owner, (tx) => bulkSetDnd(tx, scope(), ids, ["email"], false))).toBe(0);
    const [one] = await t.admin.select({ dnd: contacts.dndChannels }).from(contacts).where(eq(contacts.id, ids[1]!));
    expect(one!.dnd).toEqual(["whatsapp"]);

    const notes = await t.admin.select({ body: contactNotes.body }).from(contactNotes).where(eq(contactNotes.contactId, ids[1]!));
    expect(notes.map((n) => n.body)).toEqual(expect.arrayContaining(["Do not disturb turned on for email.", "Do not disturb turned on for WhatsApp.", "Do not disturb turned off for email."]));
  });

  it("never touches another account's contacts; needs a channel", async () => {
    expect(await as(owner, (tx) => bulkSetDnd(tx, scope(), [foreignId], ["email"], true))).toBe(0);
    await expect(as(owner, (tx) => bulkSetDnd(tx, scope(), ids, [], true))).rejects.toThrow("Pick email, WhatsApp or both");
  });
});

describe("Bulk Add to pipeline", () => {
  it("adds an open deal per contact, named after them, and skips contacts with an open deal in that pipeline", async () => {
    const pipelineId = await as(owner, (tx) => createPipeline(tx, scope(), { name: "Sales", stages: ["New lead", "Booked"] }));
    const [first, second] = await as(owner, (tx) => listStages(tx, subAccountId, pipelineId));
    await t.admin.update(contacts).set({ ownerUserId: viewer }).where(eq(contacts.id, ids[2]!));

    expect(await as(owner, (tx) => bulkAddToPipeline(tx, scope(), ids.slice(0, 2), first!.id))).toBe(2);
    // Again with all three, into another stage of the same pipeline: only the third is new.
    expect(await as(owner, (tx) => bulkAddToPipeline(tx, scope(), ids, second!.id))).toBe(1);
    const deals = await t.admin
      .select({ contactId: opportunities.contactId, title: opportunities.title, stageId: opportunities.stageId, owner: opportunities.ownerUserId, value: opportunities.value, status: opportunities.status })
      .from(opportunities)
      .where(eq(opportunities.pipelineId, pipelineId));
    const byContact = new Map(deals.map((d) => [d.contactId, d]));
    expect(deals).toHaveLength(3);
    expect(byContact.get(ids[0]!)).toMatchObject({ title: "Asha Rao", stageId: first!.id, owner: owner, value: "0.00", status: "open" });
    expect(byContact.get(ids[1]!)).toMatchObject({ title: "no.name@example.com" });
    // The contact's own owner gets the deal.
    expect(byContact.get(ids[2]!)).toMatchObject({ title: "Vikram", stageId: second!.id, owner: viewer });

    // A won deal doesn't block a new one.
    await t.admin.update(opportunities).set({ status: "won" }).where(eq(opportunities.contactId, ids[0]!));
    expect(await as(owner, (tx) => bulkAddToPipeline(tx, scope(), [ids[0]!], first!.id))).toBe(1);
  });

  it("refuses another account's stage and people without Opportunities", async () => {
    const otherPipeline = await as(owner, (tx) => createPipeline(tx, scope(owner, () => otherSub), { name: "Theirs" }));
    const [theirStage] = await as(owner, (tx) => listStages(tx, otherSub, otherPipeline));
    await expect(as(owner, (tx) => bulkAddToPipeline(tx, scope(), ids, theirStage!.id))).rejects.toThrow("That stage isn't in this account");
    const pipelineId = await as(owner, (tx) => createPipeline(tx, scope(), { name: "Viewer test" }));
    const [stage] = await as(owner, (tx) => listStages(tx, subAccountId, pipelineId));
    await expect(as(viewer, (tx) => bulkAddToPipeline(tx, scope(viewer), ids, stage!.id))).rejects.toThrow();
  });
});
