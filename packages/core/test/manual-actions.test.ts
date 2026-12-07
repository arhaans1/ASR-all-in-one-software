import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  assignManualAction,
  createAgency,
  createContact,
  createSubAccount,
  createWorkflow,
  describeStep,
  finishManualActions,
  listManualActions,
  manualActionCounts,
  runDueWorkflows,
  saveWorkflow,
  setWorkflowStatus,
  whatsappLink,
  workflowInput,
} from "../src";

// Automation step "Manual action" (0629–0630, docs/AUTOMATIONS-MCP.md "Manual actions"): the run waits until the team
// marks the action done or skips it in Contacts → Manual actions, then carries on at once.
let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  await t.admin.execute(sql`update profiles set full_name = 'Priya Owner' where id = ${owner}`);
  outsider = await t.createUser("someone@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
});

afterAll(async () => {
  await t?.cleanup();
});

let n = 0;
async function workflowWithCall(assign: Record<string, unknown> = { assignTo: "none" }) {
  const wf = await as((tx) => createWorkflow(tx, scope(), `Calls ${++n}`));
  await as((tx) =>
    saveWorkflow(tx, subAccountId, wf, {
      name: `Calls ${n}`,
      trigger: { type: "tag_added", tag: "never" },
      steps: [
        { id: "m", type: "manual_action", kind: "call", title: "Call {{contact.first_name}}", instructions: "Offer the 1:1 call.", ...assign },
        { id: "n", type: "add_note", body: "after the call" },
      ],
    }),
  );
  await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
  return wf;
}
async function enroll(wf: string) {
  const c = (await as((tx) => createContact(tx, scope(), { firstName: `Ravi${++n}`, phone: `+9198765${String(43210 + n).padStart(5, "0")}` }))).id;
  const [e] = await t.admin.execute<{ id: string }>(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${c}) returning id`);
  return { contactId: c, enrollmentId: e!.id };
}
const notes = async (contactId: string) => Number((await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from contact_notes where contact_id = ${contactId}`))[0]!.n);
const enrollment = async (id: string) =>
  (await t.admin.execute<{ status: string; current_step: number; due_in: number }>(sql`select status, current_step, round(extract(epoch from next_run_at - now()) / 60)::int as due_in from workflow_enrollments where id = ${id}`))[0]!;
const events = async (id: string) => (await t.admin.execute<{ kind: string; detail: string }>(sql`select kind, detail from workflow_events where enrollment_id = ${id} order by created_at, id`)).map((r) => `${r.kind}: ${r.detail}`);

describe("Manual action step", () => {
  it("adds the action, waits for the team, and carries on as soon as it's done", async () => {
    const wf = await workflowWithCall({ assignTo: "user", userId: owner });
    const { contactId, enrollmentId } = await enroll(wf);
    await runDueWorkflows(run);

    const [a] = await as((tx) => listManualActions(tx, subAccountId));
    expect(a).toMatchObject({ kind: "call", label: "Manual call", title: `Call Ravi${n}`, instructions: "Offer the 1:1 call.", status: "pending", assignedUserId: owner, assigneeName: "Priya Owner", phone: expect.stringMatching(/^\+9198765/), workflowName: expect.stringMatching(/^Calls /) });
    expect(await enrollment(enrollmentId)).toMatchObject({ status: "active", current_step: 0 });
    expect((await enrollment(enrollmentId)).due_in).toBeGreaterThan(300);
    expect(await as((tx) => manualActionCounts(tx, subAccountId, owner))).toEqual({ all: 1, mine: 1, unassigned: 0 });

    // A check before anyone acts adds nothing new and still waits.
    await t.admin.execute(sql`update workflow_enrollments set next_run_at = now() - interval '1 minute' where id = ${enrollmentId}`);
    await runDueWorkflows(run);
    expect(await as((tx) => listManualActions(tx, subAccountId))).toHaveLength(1);
    expect(await notes(contactId)).toBe(0);

    // Done with a note: the run is due at once and goes on.
    await as((tx) => finishManualActions(tx, subAccountId, [a!.id], { outcome: "done", note: "Booked for Friday" }));
    expect((await enrollment(enrollmentId)).due_in).toBeLessThanOrEqual(0);
    await runDueWorkflows(run);
    expect(await notes(contactId)).toBe(1);
    expect(await enrollment(enrollmentId)).toMatchObject({ status: "completed" });
    expect(await events(enrollmentId)).toEqual([
      `waiting: Manual call: Call Ravi${n} (waiting for the team)`,
      "step: Manual call done by Priya Owner: “Booked for Friday”",
      "step: Add note: after the call",
      "completed: Finished the workflow",
    ]);
    const [done] = await as((tx) => listManualActions(tx, subAccountId, { view: "done" }));
    expect(done).toMatchObject({ id: a!.id, note: "Booked for Friday", completedByName: "Priya Owner" });

    // It can't be finished twice.
    await expect(as((tx) => finishManualActions(tx, subAccountId, [a!.id], { outcome: "skipped" }))).rejects.toThrow(/already dealt with/);
  });

  it("can be skipped, handed to a teammate (not an outsider), and is cancelled when the run stops", async () => {
    const wf = await workflowWithCall();
    const one = await enroll(wf);
    const two = await enroll(wf);
    await runDueWorkflows(run);
    const open = await as((tx) => listManualActions(tx, subAccountId, { assignee: "unassigned" }));
    expect(open).toHaveLength(2);
    const byContact = (c: string) => open.find((x) => x.contactId === c)!;

    await expect(as((tx) => assignManualAction(tx, subAccountId, byContact(one.contactId).id, outsider))).rejects.toThrow("Pick someone on this account's team.");
    await as((tx) => assignManualAction(tx, subAccountId, byContact(one.contactId).id, owner));
    expect(await as((tx) => listManualActions(tx, subAccountId, { assignee: owner }))).toHaveLength(1);

    await as((tx) => finishManualActions(tx, subAccountId, [byContact(one.contactId).id], { outcome: "skipped" }));
    await runDueWorkflows(run);
    expect(await notes(one.contactId)).toBe(1);
    expect(await events(one.enrollmentId)).toContain("skipped: Manual call skipped by Priya Owner");

    // The second run is stopped: its open action leaves the queue.
    await t.admin.execute(sql`update workflow_enrollments set status = 'cancelled' where id = ${two.enrollmentId}`);
    const [row] = await t.admin.execute<{ status: string; resumed: boolean }>(sql`select status, resumed_at is not null as resumed from manual_actions where enrollment_id = ${two.enrollmentId}`);
    expect(row).toEqual({ status: "cancelled", resumed: true });
    expect(await as((tx) => listManualActions(tx, subAccountId))).toHaveLength(0);
  });

  it("asks again when a Go to step brings the run back", async () => {
    const wf = await workflowWithCall();
    const { enrollmentId } = await enroll(wf);
    await runDueWorkflows(run);
    const [a] = await as((tx) => listManualActions(tx, subAccountId));
    await as((tx) => finishManualActions(tx, subAccountId, [a!.id], { outcome: "done" }));
    await runDueWorkflows(run);
    // Same run back at the step (as a Go to step would do): a new action.
    await t.admin.execute(sql`update workflow_enrollments set status = 'active', current_step = 0, next_run_at = now() where id = ${enrollmentId}`);
    await runDueWorkflows(run);
    const again = await as((tx) => listManualActions(tx, subAccountId));
    expect(again).toHaveLength(1);
    expect(again[0]!.id).not.toBe(a!.id);
  });

  it("checks its settings and guards the table", async () => {
    const base = { name: "x", trigger: { type: "contact_created" } };
    expect(workflowInput.safeParse({ ...base, steps: [{ id: "m", type: "manual_action", title: "" }] }).success).toBe(false);
    const parsed = workflowInput.parse({ ...base, steps: [{ id: "m", type: "manual_action", title: "Send the brochure" }] }).steps[0]!;
    expect(parsed).toMatchObject({ kind: "call", instructions: "", assignTo: "owner", userId: "" });
    expect(describeStep({ id: "m", type: "manual_action", kind: "whatsapp", title: "Send the brochure", instructions: "", assignTo: "none", userId: "" })).toBe("Manual WhatsApp: Send the brochure");
    expect(whatsappLink("+91 98765 43210")).toBe("https://wa.me/919876543210");
    expect(whatsappLink(null)).toBeNull();

    const [g] = await t.admin.execute<{ auth: boolean; svc: boolean; ins: boolean; del: boolean; upd_title: boolean; upd_status: boolean }>(sql`select
      has_function_privilege('authenticated', 'app.workflow_manual_action(uuid, int, text, text, text, uuid, boolean, text)', 'execute') as auth,
      has_function_privilege('app_service', 'app.workflow_manual_action(uuid, int, text, text, text, uuid, boolean, text)', 'execute') as svc,
      has_table_privilege('authenticated', 'public.manual_actions', 'insert') as ins,
      has_table_privilege('authenticated', 'public.manual_actions', 'delete') as del,
      has_column_privilege('authenticated', 'public.manual_actions', 'title', 'update') as upd_title,
      has_column_privilege('authenticated', 'public.manual_actions', 'status', 'update') as upd_status`);
    expect(g).toEqual({ auth: false, svc: true, ins: false, del: false, upd_title: false, upd_status: true });

    // People can't cancel an action themselves (that's for stopped runs).
    const wf = await workflowWithCall();
    await enroll(wf);
    await runDueWorkflows(run);
    const [a] = await as((tx) => listManualActions(tx, subAccountId));
    await expect(as((tx) => tx.execute(sql`update public.manual_actions set status = 'cancelled' where id = ${a!.id}`))).rejects.toThrow();
  });
});
