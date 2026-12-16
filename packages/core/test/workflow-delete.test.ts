import { contacts, memberships, subAccountMembers, withUser, workflowEnrollments, workflows, type UserTx } from "@asr/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, createWorkflow, deleteWorkflows, pauseWorkflows, renameWorkflow, workflowDeleteImpact } from "../src";

// Deleting automations from the list, the editor and MCP delete_workflows (docs/AUTOMATIONS-MCP.md "Deleting automations").
let t: TestDb;
let owner: string;
let staff: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const MISSING = "00000000-0000-4000-8000-000000000001";

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: staff, role: "user", modules: ["automations"] });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Deleting automations", () => {
  it("checks what it touches, needs Delete automations, takes runs with it and is logged", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const target = await as(owner, (tx) => createWorkflow(tx, scope, "W1 Welcome"));
    const starter = await as(owner, (tx) => createWorkflow(tx, scope, "W2 Starts it"));
    const ender = await as(owner, (tx) => createWorkflow(tx, scope, "W3 Ends it"));
    const onEmails = await as(owner, (tx) => createWorkflow(tx, scope, "W4 On its emails"));
    const other = await as(owner, (tx) => createWorkflow(tx, scope, "W5 Unrelated"));
    const set = (id: string, v: Partial<typeof workflows.$inferInsert>) => t.admin.update(workflows).set(v).where(eq(workflows.id, id));
    await set(target, { status: "active", trigger: { type: "tag_added", tag: "vip" }, steps: [{ id: "a", type: "add_tag", tag: "welcomed" }] });
    await set(starter, { trigger: { type: "tag_added", tag: "x" }, steps: [{ id: "s", type: "if_else", condition: "has_tag", tag: "y", field: "", value: "", yes: [{ id: "s1", type: "start_workflow", workflowId: target }], no: [] }] });
    await set(ender, { steps: [{ id: "e", type: "end_workflow", workflowId: target }, { id: "e2", type: "end_workflow", workflowId: "" }] });
    await set(onEmails, { trigger: { type: "email_event", event: "opened", source: "workflow", workflowId: target } });
    await set(other, { steps: [{ id: "o", type: "start_workflow", workflowId: other }] });
    const [c1] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Tara" }).returning();
    const [c2] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Ravi" }).returning();
    await t.admin.insert(workflowEnrollments).values([
      { agencyId, subAccountId, workflowId: target, contactId: c1!.id },
      { agencyId, subAccountId, workflowId: target, contactId: c2!.id },
      { agencyId, subAccountId, workflowId: target, contactId: c2!.id, status: "completed" },
    ]);

    const impact = await as(owner, (tx) => workflowDeleteImpact(tx, subAccountId, [target, MISSING, "not-an-id"]));
    expect(impact.workflows).toEqual([{ id: target, name: "W1 Welcome", status: "active", inProgress: 2 }]);
    expect(impact.inProgress).toBe(2);
    expect(impact.references.map((r) => [r.name, r.kind, r.targetName])).toEqual([
      ["W2 Starts it", "start", "W1 Welcome"],
      ["W3 Ends it", "end", "W1 Welcome"],
      ["W4 On its emails", "trigger", "W1 Welcome"],
    ]);
    // Deleting the one that points at it too: only the others are named.
    const both = await as(owner, (tx) => workflowDeleteImpact(tx, subAccountId, [target, starter]));
    expect(both.references.map((r) => r.name)).toEqual(["W3 Ends it", "W4 On its emails"]);
    await expect(as(owner, (tx) => workflowDeleteImpact(tx, subAccountId, Array.from({ length: 201 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`)))).rejects.toThrow("at most 200");

    // Team members can't delete; nor can an admin whose "Delete automations" is taken away (they still edit).
    await expect(as(staff, (tx) => deleteWorkflows(tx, subAccountId, [target]))).rejects.toThrow("permission to delete automations");
    const [m] = await t.admin.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, owner), eq(memberships.agencyId, agencyId), isNull(memberships.subAccountId)));
    await t.admin.execute(sql`insert into public.membership_overrides (membership_id, permission_key, effect) values (${m!.id}, 'automations.delete', 'deny')`);
    await expect(as(owner, (tx) => deleteWorkflows(tx, subAccountId, [target, ender]))).rejects.toThrow("permission to delete automations");
    expect(await as(owner, (tx) => renameWorkflow(tx, subAccountId, ender, "  W3 Ends it (old)  "))).toBe("W3 Ends it (old)");
    await t.admin.execute(sql`delete from public.membership_overrides where membership_id = ${m!.id} and permission_key = 'automations.delete'`);
    expect(await t.admin.select({ id: workflows.id }).from(workflows).where(eq(workflows.subAccountId, subAccountId))).toHaveLength(5);

    // Deleted with its runs; an id from nowhere is left out; logged by the audit trigger.
    expect(await as(owner, (tx) => deleteWorkflows(tx, subAccountId, [target, MISSING]))).toEqual([{ id: target, name: "W1 Welcome" }]);
    expect(await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, target))).toEqual([]);
    const [logged] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'workflows' and entity_id = ${target} and action = 'delete' and actor_user_id = ${owner}`);
    expect(logged!.n).toBe(1);
    expect(await as(owner, (tx) => deleteWorkflows(tx, subAccountId, [target]))).toEqual([]);

    // Several at once.
    expect((await as(owner, (tx) => deleteWorkflows(tx, subAccountId, [onEmails, starter]))).map((w) => w.name)).toEqual(["W2 Starts it", "W4 On its emails"]);
    expect((await as(owner, (tx) => workflowDeleteImpact(tx, subAccountId, [ender, other]))).references).toEqual([]);
  });

  it("Turn off pauses only the ones that are on; rename checks the name; members can't", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const on = await as(owner, (tx) => createWorkflow(tx, scope, "On one"));
    const draft = await as(owner, (tx) => createWorkflow(tx, scope, "Draft one"));
    await t.admin.update(workflows).set({ status: "active" }).where(eq(workflows.id, on));
    await expect(as(staff, (tx) => pauseWorkflows(tx, subAccountId, [on]))).rejects.toThrow("can't turn automations off");
    expect(await as(owner, (tx) => pauseWorkflows(tx, subAccountId, [on, draft]))).toBe(1);
    expect(await as(owner, (tx) => pauseWorkflows(tx, subAccountId, [on, draft]))).toBe(0);
    const status = await t.admin.select({ id: workflows.id, status: workflows.status }).from(workflows).where(eq(workflows.subAccountId, subAccountId));
    expect(Object.fromEntries(status.map((s) => [s.id, s.status]))).toMatchObject({ [on]: "paused", [draft]: "draft" });

    await expect(as(owner, (tx) => renameWorkflow(tx, subAccountId, draft, "   "))).rejects.toThrow("Name the workflow");
    await expect(as(owner, (tx) => renameWorkflow(tx, subAccountId, draft, "x".repeat(121)))).rejects.toThrow("120 characters");
    await expect(as(owner, (tx) => renameWorkflow(tx, subAccountId, MISSING, "New"))).rejects.toThrow("Workflow not found");
    await expect(as(staff, (tx) => renameWorkflow(tx, subAccountId, draft, "Mine"))).rejects.toThrow("can't change automations");
  });
});
