import {
  contactNotes,
  contacts,
  conversations,
  messages,
  opportunities,
  pipelineStages,
  pipelines,
  subAccountMembers,
  withUser,
  workflowEnrollments,
  type UserTx,
} from "@asr/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, createWorkflow, findDuplicateGroups, mergeContacts, saveWorkflow, setWorkflowStatus } from "../src";

let t: TestDb;
let owner: string;
let member: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const ids = {} as Record<"priyaPhone" | "priyaForm" | "rahul" | "rahul2", string>;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: member, role: "user", modules: ["contacts"] });
  const rows = await t.admin
    .insert(contacts)
    .values([
      // Came in by WhatsApp first (phone only), then filled a form (email, local phone format).
      { agencyId, subAccountId, firstName: "Priya", phone: "+919810000001", tags: ["whatsapp"], source: "WhatsApp", createdAt: new Date("2026-11-01T06:00:00Z"), customFields: { city: "Pune" } },
      { agencyId, subAccountId, firstName: "Priya", lastName: "Sharma", email: "priya@example.com", phone: "98100 00001", tags: ["webinar", "whatsapp"], customFields: { city: "Mumbai", utm_source: "facebook" }, unsubscribedAt: new Date("2026-11-10T06:00:00Z"), createdAt: new Date("2026-11-05T06:00:00Z") },
      { agencyId, subAccountId, firstName: "Rahul", lastName: "Verma", email: "rahul@example.com", createdAt: new Date("2026-11-02T06:00:00Z") },
      { agencyId, subAccountId, firstName: "rahul", lastName: " verma", phone: "+919820000002", createdAt: new Date("2026-11-03T06:00:00Z") },
      { agencyId, subAccountId, firstName: "Solo", phone: "+919830000003" },
    ])
    .returning({ id: contacts.id, email: contacts.email, phone: contacts.phone, firstName: contacts.firstName });
  ids.priyaPhone = rows[0]!.id;
  ids.priyaForm = rows[1]!.id;
  ids.rahul = rows[2]!.id;
  ids.rahul2 = rows[3]!.id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("duplicate contacts", () => {
  it("are grouped by phone (last 10 digits) and by full name, oldest first", async () => {
    const groups = await as(owner, (tx) => findDuplicateGroups(tx, subAccountId));
    expect(groups.map((g) => [g.reason, g.contacts.map((c) => c.id)])).toEqual([
      ["phone", [ids.priyaPhone, ids.priyaForm]],
      ["name", [ids.rahul, ids.rahul2]],
    ]);
  });

  it("merge moves notes, deals, messages and automation runs, fills details and keeps unsubscribes", async () => {
    const [pipeline] = await t.admin.select().from(pipelines).where(eq(pipelines.subAccountId, subAccountId));
    const [stage] = await t.admin.select().from(pipelineStages).where(eq(pipelineStages.pipelineId, pipeline!.id));
    await t.admin.insert(contactNotes).values({ agencyId, subAccountId, contactId: ids.priyaForm, body: "Asked about fees" });
    await t.admin.insert(opportunities).values({ agencyId, subAccountId, pipelineId: pipeline!.id, stageId: stage!.id, contactId: ids.priyaForm, title: "Priya: consult" });
    const [kc] = await t.admin.insert(conversations).values({ agencyId, subAccountId, contactId: ids.priyaPhone, unreadCount: 1, lastMessageAt: new Date("2026-11-01T07:00:00Z"), lastMessagePreview: "Hi" }).returning();
    const [mc] = await t.admin.insert(conversations).values({ agencyId, subAccountId, contactId: ids.priyaForm, unreadCount: 2, lastMessageAt: new Date("2026-11-06T07:00:00Z"), lastMessagePreview: "Thanks!" }).returning();
    await t.admin.insert(messages).values([
      { agencyId, subAccountId, conversationId: kc!.id, direction: "inbound", channel: "whatsapp", body: "Hi" },
      { agencyId, subAccountId, conversationId: mc!.id, direction: "inbound", channel: "email", body: "Thanks!" },
    ]);
    // New messages bump the counters; set them back to the test's values.
    await t.admin.update(conversations).set({ unreadCount: 1, lastMessageAt: new Date("2026-11-01T07:00:00Z"), lastMessagePreview: "Hi" }).where(eq(conversations.id, kc!.id));
    await t.admin.update(conversations).set({ unreadCount: 2, lastMessageAt: new Date("2026-11-06T07:00:00Z"), lastMessagePreview: "Thanks!" }).where(eq(conversations.id, mc!.id));
    // Both are in the same live automation run; a tag automation must not start again for the combined tags.
    const scope = { agencyId, subAccountId, userId: owner };
    const nurture = await as(owner, (tx) => createWorkflow(tx, scope, "Nurture"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, nurture, { name: "Nurture", trigger: { type: "contact_created" }, steps: [{ id: "a", type: "wait", amount: 1, unit: "days" }] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, nurture, "active"));
    const onTag = await as(owner, (tx) => createWorkflow(tx, scope, "Webinar tag"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, onTag, { name: "Webinar tag", trigger: { type: "tag_added", tag: "webinar" }, steps: [{ id: "a", type: "wait", amount: 1, unit: "days" }] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, onTag, "active"));
    await t.admin.insert(workflowEnrollments).values([
      { agencyId, subAccountId, workflowId: nurture, contactId: ids.priyaPhone },
      { agencyId, subAccountId, workflowId: nurture, contactId: ids.priyaForm },
    ]);

    // A member without "Delete contacts" can't merge.
    await expect(as(member, (tx) => mergeContacts(tx, ids.priyaPhone, [ids.priyaForm]))).rejects.toThrow("Delete contacts");
    await expect(as(owner, (tx) => mergeContacts(tx, ids.priyaPhone, [ids.priyaPhone]))).rejects.toThrow("at least two");

    expect(await as(owner, (tx) => mergeContacts(tx, ids.priyaPhone, [ids.priyaForm]))).toBe(1);
    const [kept] = await t.admin.select().from(contacts).where(eq(contacts.id, ids.priyaPhone));
    expect(kept).toMatchObject({
      firstName: "Priya",
      lastName: "Sharma",
      email: "priya@example.com",
      phone: "+919810000001",
      source: "WhatsApp",
      tags: ["whatsapp", "webinar"],
      customFields: { city: "Pune", utm_source: "facebook" },
      createdAt: new Date("2026-11-01T06:00:00Z"),
      unsubscribedAt: new Date("2026-11-10T06:00:00Z"),
    });
    expect(await t.admin.select().from(contacts).where(eq(contacts.id, ids.priyaForm))).toEqual([]);

    const notes = await t.admin.select({ body: contactNotes.body }).from(contactNotes).where(eq(contactNotes.contactId, ids.priyaPhone));
    expect(notes.map((n) => n.body).sort()).toEqual(["Asked about fees", "Merged with Priya Sharma (priya@example.com, 98100 00001)."]);
    expect(await t.admin.select({ c: opportunities.contactId }).from(opportunities)).toEqual([{ c: ids.priyaPhone }]);
    const convs = await t.admin.select().from(conversations).where(eq(conversations.subAccountId, subAccountId));
    expect(convs).toHaveLength(1);
    expect(convs[0]).toMatchObject({ id: kc!.id, unreadCount: 3, lastMessagePreview: "Thanks!" });
    expect((await t.admin.select().from(messages).where(eq(messages.conversationId, kc!.id))).map((m) => m.body).sort()).toEqual(["Hi", "Thanks!"]);
    const runs = await t.admin.select({ status: workflowEnrollments.status, c: workflowEnrollments.contactId }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, nurture));
    expect(runs.map((r) => [r.c, r.status]).sort()).toEqual([
      [ids.priyaPhone, "active"],
      [ids.priyaPhone, "cancelled"],
    ]);
    expect(await t.admin.select().from(workflowEnrollments).where(and(eq(workflowEnrollments.workflowId, onTag), eq(workflowEnrollments.contactId, ids.priyaPhone)))).toEqual([]);
    // Tags added later still start automations as usual.
    await t.admin.update(contacts).set({ tags: ["whatsapp", "webinar", "vip"] }).where(eq(contacts.id, ids.rahul));
    await t.admin.update(contacts).set({ tags: ["webinar"] }).where(eq(contacts.id, ids.rahul));
    expect((await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, onTag))).length).toBe(1);

    expect((await as(owner, (tx) => findDuplicateGroups(tx, subAccountId))).map((g) => g.reason)).toEqual(["name"]);
  });

  it("merges a name group, filling the phone", async () => {
    await as(owner, (tx) => mergeContacts(tx, ids.rahul, [ids.rahul2]));
    const [kept] = await t.admin.select().from(contacts).where(eq(contacts.id, ids.rahul));
    expect(kept).toMatchObject({ email: "rahul@example.com", phone: "+919820000002" });
    expect(await as(owner, (tx) => findDuplicateGroups(tx, subAccountId))).toEqual([]);
  });
});
