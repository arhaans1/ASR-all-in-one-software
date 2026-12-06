import { customValues, withService, withUser, workflowEvents, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, createWorkflow, describeStep, runDueWorkflows, saveWorkflow, setWorkflowStatus, type WorkflowStep } from "../src";

// Automation step "Update custom value".
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let otherSubAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  otherSubAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Other" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Update custom value", () => {
  it("sets the account's value with merge fields, later steps see it, and other accounts' values stay", async () => {
    const step: WorkflowStep = { id: "v", type: "update_custom_value", key: "last_lead", value: "{{contact.first_name}} at {{custom_values.city}}" };
    expect(describeStep(step)).toBe("Set {{custom_values.last_lead}}");
    for (const [sub, key, value] of [[subAccountId, "last_lead", "nobody"], [subAccountId, "city", "Chennai"], [otherSubAccountId, "last_lead", "untouched"]] as const) {
      await t.admin.insert(customValues).values({ agencyId, subAccountId: sub, key, name: key, value });
    }

    const wf = await as((tx) => createWorkflow(tx, scope(), "Latest lead"));
    await as((tx) =>
      saveWorkflow(tx, subAccountId, wf, {
        name: "Latest lead",
        trigger: { type: "tag_added", tag: "never" },
        steps: [step, { id: "m", type: "update_custom_value", key: "missing", value: "x" }, { id: "n", type: "add_note", body: "Now {{custom_values.last_lead}}" }],
      }),
    );
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com" }))).id;
    await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${c})`);
    await runDueWorkflows(run);

    const value = async (sub: string, key: string) => (await t.admin.select({ v: customValues.value }).from(customValues).where(and(eq(customValues.subAccountId, sub), eq(customValues.key, key))))[0]?.v;
    expect(await value(subAccountId, "last_lead")).toBe("Asha at Chennai");
    expect(await value(otherSubAccountId, "last_lead")).toBe("untouched");
    const [note] = await t.admin.execute<{ body: string }>(sql`select body from contact_notes where contact_id = ${c}`);
    expect(note!.body).toBe("Now Asha at Chennai");
    const events = await t.admin.select().from(workflowEvents).where(eq(workflowEvents.workflowId, wf));
    expect(events.find((r) => r.kind === "skipped")?.detail).toBe("Set {{custom_values.missing}}: the account has no custom value with that key");
    expect(events.some((r) => r.kind === "completed")).toBe(true);

    // Only the automations runner may call it.
    await expect(as((tx) => tx.execute(sql`select app.workflow_set_custom_value(${events[0]!.enrollmentId}, 'city', 'Delhi')`))).rejects.toThrow();
  });
});
