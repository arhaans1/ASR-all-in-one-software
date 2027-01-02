import { contactEmails, contacts, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addContactEmail,
  addPeopleToPortal,
  contactIdsByEmail,
  contactMergeOrder,
  createAgency,
  createContact,
  createCourse,
  createSubAccount,
  importContacts,
  importOpportunities,
  keptContact,
  listContactEmails,
  listContacts,
  makeContactEmailPrimary,
  mergeContacts,
  mergedInto,
  removeContactEmail,
  setContactEmailSignIn,
  updateContact,
  updateContactField,
  createPipeline,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let sub: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const scope = () => ({ agencyId, subAccountId: sub, userId: owner });
const get = async (id: string) => (await t.admin.select().from(contacts).where(eq(contacts.id, id)))[0]!;
const emailsOf = async (id: string) => (await t.admin.select({ email: contactEmails.email }).from(contactEmails).where(eq(contactEmails.contactId, id))).map((e) => e.email).sort();
const count = async () => (await t.admin.select({ id: contacts.id }).from(contacts).where(eq(contacts.subAccountId, sub))).length;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("changing a contact by hand", () => {
  it("a number or email someone else has is refused, with whose it is; the contact's own in another format is fine", async () => {
    const [a, b] = await as(async (tx) => [await createContact(tx, scope(), { firstName: "Asha", phone: "98111 10001", email: "asha@x.com" }), await createContact(tx, scope(), { firstName: "Bina", phone: "98111 10002" })] as const);
    await expect(as((tx) => updateContactField(tx, sub, b.id, "phone", "+91-98111-10001"))).rejects.toMatchObject({ code: "duplicate_phone", ref: a.id, message: "Asha already has this phone number." });
    await expect(as((tx) => updateContactField(tx, sub, b.id, "email", "ASHA@x.com"))).rejects.toMatchObject({ code: "duplicate_email", ref: a.id });
    await expect(as((tx) => updateContact(tx, sub, b.id, { firstName: "Bina", phone: "09811110001" }))).rejects.toMatchObject({ code: "duplicate_phone", ref: a.id });
    expect((await get(b.id)).phone).toBe("+919811110002");
    await as((tx) => updateContactField(tx, sub, a.id, "phone", "098111-10001"));
    expect((await get(a.id)).phone).toBe("+919811110001");
  });

  it("other emails: added, found, made the main one, and removed", async () => {
    const c = await as((tx) => createContact(tx, scope(), { firstName: "Chitra", email: "one@c.com" }));
    const d = await as((tx) => createContact(tx, scope(), { firstName: "Dev", email: "dev@c.com" }));
    await as((tx) => addContactEmail(tx, scope(), c.id, " Two@C.com "));
    await expect(as((tx) => addContactEmail(tx, scope(), c.id, "dev@c.com"))).rejects.toMatchObject({ code: "duplicate_email", ref: d.id });
    await expect(as((tx) => addContactEmail(tx, scope(), c.id, "one@c.com"))).rejects.toThrow("already this contact's email");
    await expect(as((tx) => createContact(tx, scope(), { firstName: "X", email: "two@c.com" }))).rejects.toMatchObject({ code: "duplicate_email", ref: c.id });
    expect((await as((tx) => listContacts(tx, sub, { q: "two@c.com" }))).rows.map((r) => r.id)).toEqual([c.id]);
    expect([...(await as((tx) => contactIdsByEmail(tx, sub, ["two@c.com", "one@c.com", "nobody@c.com"])))].sort()).toEqual([["one@c.com", c.id], ["two@c.com", c.id]]);
    const [extra] = await as((tx) => listContactEmails(tx, sub, c.id));
    await as((tx) => setContactEmailSignIn(tx, sub, c.id, extra!.id, false));
    expect((await as((tx) => listContactEmails(tx, sub, c.id)))[0]).toMatchObject({ email: "two@c.com", canSignIn: false });
    await as((tx) => makeContactEmailPrimary(tx, sub, c.id, extra!.id));
    expect((await get(c.id)).email).toBe("two@c.com");
    const now = await as((tx) => listContactEmails(tx, sub, c.id));
    expect(now).toMatchObject([{ email: "one@c.com", canSignIn: true }]);
    await as((tx) => removeContactEmail(tx, sub, c.id, now[0]!.id));
    expect(await emailsOf(c.id)).toEqual([]);
  });

  it("the kept contact of a merge: who has more courses, else the older; an old link finds it", async () => {
    const [old, learner] = await as(async (tx) => [await createContact(tx, scope(), { firstName: "Esha", email: "esha@old.com" }), await createContact(tx, scope(), { firstName: "Esha", email: "esha@new.com" })] as const);
    await t.admin.update(contacts).set({ createdAt: new Date("2026-01-01T00:00:00Z") }).where(eq(contacts.id, old.id));
    expect(await as((tx) => contactMergeOrder(tx, [learner.id, old.id]))).toEqual([old.id, learner.id]);
    const courseId = await as((tx) => createCourse(tx, scope(), "Yoga"));
    await as((tx) => addContactEmail(tx, scope(), learner.id, "esha@third.com"));
    // Found by another of their emails: the same person, not a new contact.
    expect(await as((tx) => addPeopleToPortal(tx, scope(), [{ email: "esha@third.com", name: "Esha" }], { courseId }))).toEqual({ contactIds: [learner.id], created: 0 });
    expect(await as((tx) => contactMergeOrder(tx, [old.id, learner.id]))).toEqual([learner.id, old.id]);
    await as((tx) => mergeContacts(tx, learner.id, [old.id]));
    expect(await as((tx) => keptContact(tx, sub, old.id))).toBe(learner.id);
    expect(await as((tx) => keptContact(tx, sub, learner.id))).toBeNull();
    // A portal session signed for the merged contact goes on as the kept one; people can't ask it themselves.
    expect(await withService(t.admin, (tx) => mergedInto(tx, old.id))).toBe(learner.id);
    expect(await withService(t.admin, (tx) => mergedInto(tx, learner.id))).toBe(learner.id);
    await expect(as((tx) => mergedInto(tx, old.id))).rejects.toMatchObject({ cause: { code: "42501" } });
    expect(await emailsOf(learner.id)).toEqual(["esha@old.com", "esha@third.com"]);
  });
});

describe("imports", () => {
  it("finds people by email, then phone; a new email is kept beside theirs and a number of someone else isn't moved", async () => {
    const [f, g] = await as(async (tx) => [await createContact(tx, scope(), { firstName: "Farah", phone: "98111 20001", email: "farah@x.com" }), await createContact(tx, scope(), { firstName: "Gita", email: "gita@x.com" })] as const);
    const before = await count();
    const r = await as((tx) =>
      importContacts(
        tx,
        scope(),
        [
          { line: 2, fullName: "Farah Khan", phone: "098111-20001", email: "farah.new@x.com", companyName: "Glow" },
          { line: 3, firstName: "Gita", email: "gita@x.com", phone: "+91 98111 20001", companyName: "Shine" },
          { line: 4, firstName: "Hema", phone: "98111 20003" },
          { line: 5, firstName: "Hema", phone: "+91 98111 20003", email: "hema@x.com" },
          { line: 6, firstName: "Farah", email: "farah.new@x.com", tags: "vip" },
        ],
        { onDuplicate: "update" },
      ),
    );
    expect(r).toMatchObject({ created: 1, updated: 4, skipped: 0 });
    expect(r.errors).toEqual([{ line: 3, message: expect.stringContaining("Farah already has it") }]);
    expect(await count()).toBe(before + 1);
    expect(await get(f.id)).toMatchObject({ email: "farah@x.com", phone: "+919811120001", companyName: "Glow", tags: ["vip"] });
    expect(await emailsOf(f.id)).toEqual(["farah.new@x.com"]);
    expect(await get(g.id)).toMatchObject({ phone: null, companyName: "Shine" });
    const [hema] = (await as((tx) => listContacts(tx, sub, { q: "hema@x.com" }))).rows;
    expect(hema).toMatchObject({ firstName: "Hema", phone: "+919811120003" });
    // Skipping duplicates still keeps the new email.
    const skip = await as((tx) => importContacts(tx, scope(), [{ line: 2, firstName: "F", phone: "9811120001", email: "farah.3@x.com", companyName: "Other" }], { onDuplicate: "skip" }));
    expect(skip).toMatchObject({ created: 0, skipped: 1, errors: [] });
    expect(await get(f.id)).toMatchObject({ companyName: "Glow" });
    expect(await emailsOf(f.id)).toEqual(["farah.3@x.com", "farah.new@x.com"]);
  });

  it("deals go to the contact with any of the row's emails, else the number", async () => {
    const c = await as((tx) => createContact(tx, scope(), { firstName: "Isha", phone: "98111 30001", email: "isha@x.com" }));
    await as((tx) => addContactEmail(tx, scope(), c.id, "isha.work@x.com"));
    const pipelineId = await as((tx) => createPipeline(tx, scope(), { name: "Import" }));
    const before = await count();
    const r = await as((tx) =>
      importOpportunities(
        tx,
        scope(),
        [
          { line: 2, title: "A", email: "isha.work@x.com", status: "won" },
          { line: 3, title: "B", phone: "+919811130001", status: "won" },
          { line: 4, title: "C", fullName: "New One", phone: "98111 30009", status: "won" },
          { line: 5, title: "D", fullName: "New One", phone: "098111-30009", status: "won" },
        ],
        { pipelineId, onDuplicate: "skip", createContacts: true },
      ),
    );
    expect(r).toMatchObject({ created: 4, contactsCreated: 1, errors: [] });
    expect(await count()).toBe(before + 1);
  });
});
