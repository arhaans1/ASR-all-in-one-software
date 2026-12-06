import { contacts, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createCustomField, createSubAccount, createWorkflow, describeStep, runDueWorkflows, saveWorkflow, setWorkflowStatus, workflowProgress, type WorkflowStep } from "../src";

// Automation step "Math operation" on number / money custom fields.
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Gym" }));
  await as((tx) => createCustomField(tx, scope(), { label: "Visits", type: "number" }));
  await as((tx) => createCustomField(tx, scope(), { label: "Spend", type: "monetary" }));
  await as((tx) => createCustomField(tx, scope(), { label: "Goal", type: "text" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Math operation", () => {
  it("adds, takes away, multiplies and divides number fields, and skips what it can't do", async () => {
    const m = (id: string, field: string, op: "add" | "subtract" | "multiply" | "divide", amount: string) => ({ id, type: "number_math", field, op, amount }) as WorkflowStep;
    expect(describeStep(m("a", "visits", "add", "1"))).toBe("Add 1 to visits");
    expect(describeStep(m("a", "spend", "divide", "3"))).toBe("Divide spend by 3");

    const wf = await as((tx) => createWorkflow(tx, scope(), "Counters"));
    await as((tx) =>
      saveWorkflow(tx, subAccountId, wf, {
        name: "Counters",
        trigger: { type: "tag_added", tag: "never" },
        steps: [
          m("a", "visits", "add", "1"), // blank counts as 0
          m("b", "visits", "add", "{{contact.visits}}"), // 1 + 1, merge fields see the new value
          m("c", "visits", "multiply", "2.5"),
          m("d", "spend", "add", "100.10"),
          m("e", "spend", "subtract", "0.2"),
          m("f", "spend", "divide", "3"),
          m("g", "spend", "divide", "0"),
          m("h", "goal", "add", "1"),
          m("i", "visits", "add", "lots"),
        ],
      }),
    );
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Ravi", email: "ravi-math@example.com" }))).id;
    await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${c})`);
    await runDueWorkflows(run);

    const [row] = await t.admin.select({ f: contacts.customFields }).from(contacts).where(eq(contacts.id, c));
    expect(row!.f).toMatchObject({ visits: 5, spend: 33.3 });
    const details = (await as((tx) => workflowProgress(tx, wf))).recent.map((r) => r.detail);
    expect(details).toContain("Add 1 to visits: now 1");
    expect(details).toContain("Multiply visits by 2.5: now 5");
    expect(details).toContain("Divide spend by 0: can't divide by 0");
    expect(details).toContain("Add 1 to goal: that isn't a number field");
    expect(details).toContain("Add lots to visits: the amount “lots” isn't a number");
  });
});
