import { customObjectRecordContacts, customObjectRecords, withService, withUser, workflowEvents, type UserTx } from "@asr/db";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createCustomObject, createObjectRecord, createSubAccount, createWorkflow, describeStep, runDueWorkflows, saveWorkflow, setWorkflowStatus, type WorkflowStep } from "../src";

// Automation step "Create or update custom object record".
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let otherSubAccountId: string;
let objectId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = (sub = subAccountId) => ({ agencyId, subAccountId: sub, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Insure Co" }));
  otherSubAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Other" }));
  objectId = await as((tx) =>
    createCustomObject(tx, scope(), {
      name: "Policy",
      pluralName: "Policies",
      primaryLabel: "Policy number",
      fields: [
        { label: "Premium", type: "monetary" },
        { label: "Plan", type: "select", options: ["Health", "Life"] },
      ],
    }),
  );
});

afterAll(async () => {
  await t?.cleanup();
});

async function runSteps(name: string, steps: WorkflowStep[], contactId: string) {
  const wf = await as((tx) => createWorkflow(tx, scope(), name));
  await as((tx) => saveWorkflow(tx, subAccountId, wf, { name, trigger: { type: "tag_added", tag: "never" }, steps }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
  await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${contactId})`);
  await runDueWorkflows(run);
  return t.admin.select().from(workflowEvents).where(eq(workflowEvents.workflowId, wf)).orderBy(asc(workflowEvents.createdAt));
}
const recordsOf = (contactId: string) =>
  t.admin
    .select({ id: customObjectRecords.id, name: customObjectRecords.name, values: customObjectRecords.values })
    .from(customObjectRecordContacts)
    .innerJoin(customObjectRecords, eq(customObjectRecords.id, customObjectRecordContacts.recordId))
    .where(eq(customObjectRecordContacts.contactId, contactId))
    .orderBy(asc(customObjectRecords.createdAt));

describe("Create or update custom object record", () => {
  it("adds a record for the contact, updates their latest one, checks values and skips with the reason", async () => {
    const save = (id: string, mode: "update" | "create", name: string, values: { key: string; value: string }[]): WorkflowStep => ({ id, type: "save_object_record", objectId, mode, name, values });
    expect(describeStep(save("a", "update", "", []))).toBe("Create or update custom object record");
    const asha = (await as((tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com" }))).id;

    // No record yet: "update" adds one (named from merge fields); a later "update" changes it; "create" adds another.
    const events = await runSteps(
      "Policies",
      [
        save("a", "update", "POL-{{contact.first_name}}", [{ key: "premium", value: "12000" }, { key: "plan", value: "Health" }]),
        save("b", "update", "", [{ key: "plan", value: "Life" }, { key: "premium", value: "{{contact.company_name}}" }]),
        save("c", "create", "POL-2", [{ key: "plan", value: "Gold" }]),
        save("d", "create", "{{contact.company_name}}", []),
        save("e", "create", "POL-3", []),
        { id: "n", type: "add_note", body: "Saved {{record.name}} ({{record.object}})" },
      ],
      asha,
    );
    const records = await recordsOf(asha);
    expect(records.map((r) => [r.name, r.values])).toEqual([
      ["POL-Asha", { premium: 12000, plan: "Life" }],
      ["POL-3", {}],
    ]);
    const skipped = events.filter((r) => r.kind === "skipped").map((r) => r.detail);
    expect(skipped).toHaveLength(2);
    expect(skipped[0]).toMatch(/^Create custom object record: .*Gold/);
    expect(skipped[1]).toBe("Create custom object record: the record's name came out empty");
    const [note] = await t.admin.execute<{ body: string }>(sql`select body from contact_notes where contact_id = ${asha}`);
    expect(note!.body).toBe("Saved POL-3 (Policy)");

    // Another account's object is never touched (the step is skipped as deleted).
    const otherObject = await as((tx) => createCustomObject(tx, scope(otherSubAccountId), { name: "Vehicle", pluralName: "Vehicles", primaryLabel: "Registration" }));
    await as((tx) => createObjectRecord(tx, scope(otherSubAccountId), otherObject, { name: "KA-01" }));
    const ravi = (await as((tx) => createContact(tx, scope(), { firstName: "Ravi", email: "ravi@example.com" }))).id;
    const other = await runSteps("Other object", [{ id: "x", type: "save_object_record", objectId: otherObject, mode: "create", name: "KA-02", values: [] }], ravi);
    expect(other.find((r) => r.kind === "skipped")?.detail).toBe("Create custom object record: the custom object was deleted");
    expect(await recordsOf(ravi)).toEqual([]);

    // Only the automations runner may call the helpers.
    await expect(as((tx) => tx.execute(sql`select app.workflow_save_object_record(${events[0]!.enrollmentId}, ${objectId}, null, 'X', '{}'::jsonb)`))).rejects.toThrow();
    await expect(as((tx) => tx.execute(sql`select app.workflow_object_target(${events[0]!.enrollmentId}, ${objectId})`))).rejects.toThrow();
  });
});
