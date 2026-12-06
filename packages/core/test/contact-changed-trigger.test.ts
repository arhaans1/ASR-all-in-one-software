import { withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, createWorkflow, saveWorkflow, setWorkflowStatus, type WorkflowTrigger } from "../src";

// Automation trigger "Contact changed" (0323).
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
});

afterAll(async () => {
  await t?.cleanup();
});

async function workflow(name: string, trigger: WorkflowTrigger) {
  const id = await as((tx) => createWorkflow(tx, scope(), name));
  await as((tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps: [{ id: "a", type: "wait", amount: 1, unit: "days" }] }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
  return id;
}
const enrolled = async (workflowId: string) => (await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, workflowId))).length;
const reset = () => t.admin.execute(sql`delete from workflow_enrollments`);
// Changed the way the app does: as the signed-in person, through RLS.
const update = (id: string, set: ReturnType<typeof sql>) => as((tx) => tx.execute(sql`update contacts set ${set} where id = ${id}`));

describe("Contact changed trigger", () => {
  it("starts when a watched field gets a new value, optionally only a given value", async () => {
    const anySource = await workflow("Source changed", { type: "contact_changed", field: "source", value: null });
    const referral = await workflow("Became a referral", { type: "contact_changed", field: "source", value: "Referral" });
    const email = await workflow("Email changed", { type: "contact_changed", field: "email", value: null });
    const contactId = (await as((tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha-cc@example.com", source: "Facebook" }))).id;
    expect([await enrolled(anySource), await enrolled(referral), await enrolled(email)]).toEqual([0, 0, 0]); // not on create

    await update(contactId, sql`first_name = 'Asha R'`); // a field nobody watches
    await update(contactId, sql`source = 'Facebook '`); // the same value typed again
    expect([await enrolled(anySource), await enrolled(referral), await enrolled(email)]).toEqual([0, 0, 0]);

    await update(contactId, sql`source = 'Google'`);
    expect([await enrolled(anySource), await enrolled(referral), await enrolled(email)]).toEqual([1, 0, 0]);
    await update(contactId, sql`source = 'referral'`); // any case; the run already going isn't started again
    expect([await enrolled(anySource), await enrolled(referral), await enrolled(email)]).toEqual([1, 1, 0]);

    await reset();
    await update(contactId, sql`source = null`); // cleared counts as a change, but not as "Referral"
    expect([await enrolled(anySource), await enrolled(referral)]).toEqual([1, 0]);
  });

  it("watches custom fields (multi-choice and checkbox) and the owner", async () => {
    await reset();
    const plan = await workflow("Wants gold", { type: "contact_changed", field: "interests", value: "Gold" });
    const consent = await workflow("Consent ticked", { type: "contact_changed", field: "consent", value: "yes" });
    const owned = await workflow("Given to me", { type: "contact_changed", field: "owner_user_id", value: owner });
    const contactId = (await as((tx) => createContact(tx, scope(), { firstName: "Bala", email: "bala-cc@example.com" }))).id;

    await update(contactId, sql`custom_fields = '{"interests": ["Silver"], "consent": false}'::jsonb`);
    expect([await enrolled(plan), await enrolled(consent)]).toEqual([0, 0]);
    await update(contactId, sql`custom_fields = '{"interests": ["Silver", "Gold"], "consent": true}'::jsonb`);
    expect([await enrolled(plan), await enrolled(consent)]).toEqual([1, 1]);

    await update(contactId, sql`owner_user_id = null`); // no owner: not "given to me"
    expect(await enrolled(owned)).toBe(0);
    await update(contactId, sql`owner_user_id = ${owner}`);
    expect(await enrolled(owned)).toBe(1);
  });

  it("ignores paused automations and other accounts' automations", async () => {
    await reset();
    const paused = await workflow("Paused", { type: "contact_changed", field: "phone", value: null });
    await as((tx) => setWorkflowStatus(tx, subAccountId, paused, "paused"));
    const other = await as((tx) => createSubAccount(tx, { agencyId, name: "Other" }));
    const otherId = await as((tx) => createWorkflow(tx, { agencyId, subAccountId: other, userId: owner }, "Other account"));
    await as((tx) => saveWorkflow(tx, other, otherId, { name: "Other account", trigger: { type: "contact_changed", field: "phone", value: null }, steps: [{ id: "a", type: "wait", amount: 1, unit: "days" }] }));
    await as((tx) => setWorkflowStatus(tx, other, otherId, "active"));

    const contactId = (await as((tx) => createContact(tx, scope(), { firstName: "Chitra", email: "chitra-cc@example.com" }))).id;
    await update(contactId, sql`phone = '+919810022222'`);
    expect([await enrolled(paused), await enrolled(otherId)]).toEqual([0, 0]);
  });
});
