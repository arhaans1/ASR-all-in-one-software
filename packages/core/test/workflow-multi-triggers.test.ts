import { contacts, withAnon, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { leadChecksOff } from "./lead-checks-off";
import { createAgency, createForm, createSubAccount, createWorkflow, getWorkflow, saveWorkflow, setWorkflowStatus, submitForm, triggerRefs } from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});

afterAll(async () => {
  await t?.cleanup();
});

const enrolled = async (workflowId: string) =>
  (await t.admin.select({ contactId: workflowEnrollments.contactId }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, workflowId))).length;

describe("workflow triggers with several picks", () => {
  it("runs for any of the picked forms and not the others; one pick also keeps the single id", async () => {
    const [a, b, c] = [await as(owner, (tx) => createForm(tx, scope(), "A")), await as(owner, (tx) => createForm(tx, scope(), "B")), await as(owner, (tx) => createForm(tx, scope(), "C"))];
    await leadChecksOff(t.admin);
    const wf = await as(owner, (tx) => createWorkflow(tx, scope(), "Two forms"));
    await as(owner, (tx) =>
      saveWorkflow(tx, subAccountId, wf, { name: "Two forms", trigger: { type: "form_submitted", formId: null, formIds: [a, b, a] }, steps: [{ id: "s", type: "add_tag", tag: "lead" }] }),
    );
    const saved = await as(owner, (tx) => getWorkflow(tx, subAccountId, wf));
    expect(saved!.trigger).toMatchObject({ formId: null, formIds: [a, b] });
    expect(triggerRefs(saved!.trigger)).toEqual([a, b]);
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));

    await withAnon(t.admin, (tx) => submitForm(tx, a, { f1: "Asha", f2: "asha@example.com" }, {}));
    await withAnon(t.admin, (tx) => submitForm(tx, b, { f1: "Bala", f2: "bala@example.com" }, {}));
    await withAnon(t.admin, (tx) => submitForm(tx, c, { f1: "Chitra", f2: "chitra@example.com" }, {}));
    expect(await enrolled(wf)).toBe(2);

    // One pick: stored as the single id too, so older readers see it.
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "One form", trigger: { type: "form_submitted", formId: null, formIds: [c] }, steps: [{ id: "s", type: "add_tag", tag: "lead" }] }));
    expect((await as(owner, (tx) => getWorkflow(tx, subAccountId, wf)))!.trigger).toMatchObject({ formId: c, formIds: [c] });
    await withAnon(t.admin, (tx) => submitForm(tx, c, { f1: "Chitra", f2: "chitra@example.com" }, {}));
    expect(await enrolled(wf)).toBe(3);
  });

  it("matches the single id, the list, or any", async () => {
    const ok = async (trigger: object, ref: string) =>
      (await t.admin.execute<{ ok: boolean }>(sql`select app.trigger_ref_ok(${JSON.stringify(trigger)}::jsonb, 'productId', ${ref}) as ok`))[0]!.ok;
    expect(await ok({ productId: null }, "p1")).toBe(true);
    expect(await ok({ productId: "p1" }, "p1")).toBe(true);
    expect(await ok({ productId: "p2" }, "p1")).toBe(false);
    expect(await ok({ productId: null, productIds: [] }, "p1")).toBe(true);
    expect(await ok({ productId: null, productIds: ["p2", "p3"] }, "p3")).toBe(true);
    expect(await ok({ productId: "p1", productIds: ["p2", "p3"] }, "p1")).toBe(false);
  });
});

describe("contacts matched by phone digits", () => {
  it("a form with the same number written differently updates the existing contact", async () => {
    const [existing] = await t.admin
      .insert(contacts)
      .values({ agencyId, subAccountId, firstName: "Imported", phone: "098111-22233", tags: [] })
      .returning({ id: contacts.id });
    const form = await as(owner, (tx) => createForm(tx, scope(), "Callback"));
    await leadChecksOff(t.admin);
    await withAnon(t.admin, (tx) => submitForm(tx, form, { f1: "Neha", f2: "neha@example.com", f3: "+91 98111 22233" }, {}));
    const same = await t.admin.execute<{ id: string }>(sql`select id from public.contacts where sub_account_id = ${subAccountId}::uuid and app.phone_key(phone) = '9811122233'`);
    expect(same.map((r) => r.id)).toEqual([existing!.id]);
    const [row] = await t.admin.select().from(contacts).where(eq(contacts.id, existing!.id));
    expect(row).toMatchObject({ firstName: "Neha", email: "neha@example.com" });
  });

  it("keys: last 10 digits, shorter numbers whole, junk ignored", async () => {
    const key = async (p: string | null) => (await t.admin.execute<{ k: string | null }>(sql`select app.phone_key(${p}) as k`))[0]!.k;
    expect(await key("+91 98111 22233")).toBe("9811122233");
    expect(await key("98111-22233")).toBe("9811122233");
    expect(await key("+65 6123 4567")).toBe("6561234567");
    expect(await key("123-4567")).toBe("1234567");
    expect(await key("12345")).toBeNull();
    expect(await key(null)).toBeNull();
  });

  it("one number is one contact: another email with it is kept as their other email, never as the main one", async () => {
    const [meera] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Meera", email: "meera@example.com", phone: "+91 98222 33344", tags: [] }).returning({ id: contacts.id });
    const match = async (email: string | null, phone: string) => (await t.admin.execute<{ id: string | null }>(sql`select app.match_contact(${subAccountId}::uuid, ${email}, ${phone}) as id`))[0]!.id;
    expect(await match("ravi.shah@example.com", "9822233344")).toBe(meera!.id);
    expect(await match(null, "9822233344")).toBe(meera!.id);
    expect(await match("MEERA@example.com", "9822233344")).toBe(meera!.id);
    const form = await as(owner, (tx) => createForm(tx, scope(), "Family"));
    await leadChecksOff(t.admin);
    await withAnon(t.admin, (tx) => submitForm(tx, form, { f1: "Ravi", f2: "ravi.shah@example.com", f3: "98222 33344" }, {}));
    const rows = await t.admin.select({ id: contacts.id, firstName: contacts.firstName, email: contacts.email }).from(contacts).where(sql`app.phone_key(${contacts.phone}) = '9822233344'`);
    // Someone else of the family, with their own email: Meera keeps her name too.
    expect(rows).toEqual([{ id: meera!.id, firstName: "Meera", email: "meera@example.com" }]);
    expect(await t.admin.execute(sql`select email from public.contact_emails where contact_id = ${meera!.id}`)).toMatchObject([{ email: "ravi.shah@example.com" }]);
    expect(await match("ravi.shah@example.com", "")).toBe(meera!.id);
  });

  it("when the number and the email are two contacts, the number's contact is used", async () => {
    await t.admin.insert(contacts).values({ agencyId, subAccountId, email: "ravi@example.com", tags: [] });
    const [a] = await t.admin.insert(contacts).values({ agencyId, subAccountId, phone: "+919800000001", tags: [] }).returning({ id: contacts.id });
    const m = await t.admin.execute<{ id: string }>(sql`select app.match_contact(${subAccountId}::uuid, 'Ravi@Example.com', '9800000001') as id`);
    expect(m[0]!.id).toBe(a!.id);
  });
});
