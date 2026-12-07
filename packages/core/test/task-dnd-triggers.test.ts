import { contacts, contactTasks, conversations, withService, withUser, workflowEnrollments, workflowEvents, type UserTx } from "@asr/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, createTask, createWorkflow, runDueWorkflows, runTaskDueTriggers, saveWorkflow, setContactDnd, setWorkflowStatus, type WorkflowStep, type WorkflowTrigger } from "../src";
import { stepSchema, triggerSchema } from "../src/workflow-schema";

// Triggers "Task added", "Task due", "Do not disturb turned on or off"; steps "Remove owner", "Edit conversation" (0338).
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
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
});

afterAll(async () => {
  await t?.cleanup();
});

async function workflow(name: string, trigger: WorkflowTrigger, steps: WorkflowStep[] = [{ id: "a", type: "wait", amount: 1, unit: "days" }]) {
  const id = await as((tx) => createWorkflow(tx, scope(), name));
  await as((tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
  return id;
}
const enrolledContacts = async (workflowId: string) => (await t.admin.select({ c: workflowEnrollments.contactId }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, workflowId))).map((r) => r.c);
const pause = (id: string) => as((tx) => setWorkflowStatus(tx, subAccountId, id, "paused"));
let n = 0;
const contact = async () => (await as((tx) => createContact(tx, scope(), { firstName: `P${++n}`, email: `p${n}-td@example.com` }))).id;
const details = async (wf: string) =>
  (await t.admin.select().from(workflowEvents).where(eq(workflowEvents.workflowId, wf)).orderBy(asc(workflowEvents.createdAt)))
    .filter((e) => e.kind !== "enrolled" && e.kind !== "completed")
    .map((e) => [e.kind, e.detail]);

describe("Task added trigger", () => {
  it("starts for tasks a person adds, optionally only those assigned to one person, never for automation tasks", async () => {
    const mine = await workflow("Task for me", { type: "task_added", assignedUserId: owner });
    const any = await workflow("Any task", { type: "task_added", assignedUserId: null });
    const a = await contact();
    const b = await contact();
    await as((tx) => createTask(tx, scope(), a, { title: "Call", assignedUserId: owner }));
    await as((tx) => createTask(tx, scope(), b, { title: "Email" }));
    expect(await enrolledContacts(mine)).toEqual([a]);
    expect((await enrolledContacts(any)).sort()).toEqual([a, b].sort());
    // A task made by an automation (no creator) starts nothing.
    const c = await contact();
    await t.admin.insert(contactTasks).values({ agencyId, subAccountId, contactId: c, title: "From automation" });
    expect(await enrolledContacts(any)).not.toContain(c);
    await pause(mine);
    await pause(any);
  });
});

describe("Task due trigger", () => {
  it("starts X minutes before an open task is due, once per due time, again when it's moved; skips old and done tasks", async () => {
    const wf = await workflow("Task reminder", { type: "task_due", assignedUserId: null, minutesBefore: 60 }, [{ id: "n", type: "add_note", body: "Reminder: {{task.title}} for {{task.assignee | nobody}} at {{task.due}}" }]);
    const soon = await contact();
    const later = await contact();
    const old = await contact();
    const done = await contact();
    const inMin = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
    const soonTask = await as((tx) => createTask(tx, scope(), soon, { title: "Demo call", dueAt: inMin(30), assignedUserId: owner }));
    await as((tx) => createTask(tx, scope(), later, { title: "Later", dueAt: inMin(180) }));
    await t.admin.insert(contactTasks).values({ agencyId, subAccountId, contactId: old, title: "Old", dueAt: new Date(Date.now() - 3 * 86_400_000) });
    await t.admin.insert(contactTasks).values({ agencyId, subAccountId, contactId: done, title: "Done", dueAt: new Date(Date.now() + 10 * 60_000), status: "done" });

    expect(await runTaskDueTriggers(run)).toBe(1);
    expect(await enrolledContacts(wf)).toEqual([soon]);
    await runDueWorkflows(run);
    const [note] = await t.admin.execute<{ body: string }>(sql`select body from contact_notes where contact_id = ${soon}`);
    expect(note!.body).toMatch(/^Reminder: Demo call for owner at \d{1,2} [A-Z][a-z]{2} \d{4}, \d{1,2}:\d{2} (am|pm)$/);

    expect(await runTaskDueTriggers(run)).toBe(0); // not again for the same due time
    // Moved to a new time that's also within the hour: it starts again.
    await t.admin.update(contactTasks).set({ dueAt: new Date(Date.now() + 45 * 60_000) }).where(eq(contactTasks.id, soonTask));
    expect(await runTaskDueTriggers(run)).toBe(1);
    await pause(wf);
  });

  it("can be narrowed to one person's tasks", async () => {
    const wf = await workflow("My task reminder", { type: "task_due", assignedUserId: owner, minutesBefore: 0 });
    const mine = await contact();
    const nobody = await contact();
    await t.admin.insert(contactTasks).values([
      { agencyId, subAccountId, contactId: mine, title: "Mine", dueAt: new Date(Date.now() - 60_000), assignedUserId: owner },
      { agencyId, subAccountId, contactId: nobody, title: "Nobody's", dueAt: new Date(Date.now() - 60_000) },
    ]);
    expect(await runTaskDueTriggers(run)).toBe(1);
    expect(await enrolledContacts(wf)).toEqual([mine]);
    await pause(wf);
  });
});

describe("Do not disturb changed trigger", () => {
  it("starts when DND is turned on or off for the chosen channel", async () => {
    const waOn = await workflow("WhatsApp DND on", { type: "dnd_changed", channel: "whatsapp", to: "on" });
    const anyOff = await workflow("Any DND off", { type: "dnd_changed", channel: null, to: "off" });
    const either = await workflow("Any DND change", { type: "dnd_changed", channel: null, to: null });
    const a = await contact();
    const b = await contact();
    await as((tx) => setContactDnd(tx, scope(), a, ["whatsapp"]));
    await as((tx) => setContactDnd(tx, scope(), b, ["email"]));
    expect(await enrolledContacts(waOn)).toEqual([a]);
    expect(await enrolledContacts(anyOff)).toEqual([]);
    expect((await enrolledContacts(either)).sort()).toEqual([a, b].sort());
    await as((tx) => setContactDnd(tx, scope(), b, []));
    expect(await enrolledContacts(anyOff)).toEqual([b]);
    await pause(waOn);
    await pause(anyOff);
    await pause(either);
  });
});

describe("Remove owner and Edit conversation steps", () => {
  it("clears the owner and changes the conversation, skipping when there's nothing to do", async () => {
    const c = await contact();
    await t.admin.update(contacts).set({ ownerUserId: owner }).where(eq(contacts.id, c));
    await t.admin.insert(conversations).values({ agencyId, subAccountId, contactId: c, unreadCount: 3 });
    const wf = await workflow("Tidy up", { type: "tag_added", tag: "never" }, [
      { id: "o1", type: "remove_owner" },
      { id: "o2", type: "remove_owner" },
      { id: "c1", type: "edit_conversation", action: "read" },
      { id: "c2", type: "edit_conversation", action: "star" },
      { id: "c3", type: "edit_conversation", action: "close" },
      { id: "c4", type: "edit_conversation", action: "close" },
    ]);
    await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${c})`);
    await runDueWorkflows(run);
    const [row] = await t.admin.select({ o: contacts.ownerUserId }).from(contacts).where(eq(contacts.id, c));
    expect(row!.o).toBeNull();
    const [conv] = await t.admin.select().from(conversations).where(and(eq(conversations.contactId, c)));
    expect([conv!.unreadCount, conv!.starred, conv!.status]).toEqual([0, true, "closed"]);
    expect(await details(wf)).toEqual([
      ["step", "Remove owner: done"],
      ["skipped", "Remove owner: they have no owner"],
      ["step", "Conversation: mark as read: done"],
      ["step", "Conversation: star: done"],
      ["step", "Conversation: close: done"],
      ["skipped", "Conversation: close: it already was"],
    ]);

    // No conversation yet.
    const d = await contact();
    const wf2 = await workflow("Unread", { type: "tag_added", tag: "never2" }, [{ id: "u", type: "edit_conversation", action: "unread" }]);
    await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf2}, ${d})`);
    await runDueWorkflows(run);
    expect(await details(wf2)).toEqual([["skipped", "Conversation: mark as unread: they have no conversation yet"]]);
  });

  it("validates settings, and the new functions are only for the runner", async () => {
    expect(stepSchema.parse({ id: "x", type: "edit_conversation" })).toMatchObject({ action: "read" });
    expect(() => stepSchema.parse({ id: "x", type: "edit_conversation", action: "archive" })).toThrow();
    expect(triggerSchema.parse({ type: "task_due", assignedUserId: null })).toEqual({ type: "task_due", assignedUserId: null, minutesBefore: 0 });
    expect(() => triggerSchema.parse({ type: "task_due", assignedUserId: null, minutesBefore: 20000 })).toThrow();
    expect(triggerSchema.parse({ type: "dnd_changed" })).toEqual({ type: "dnd_changed", channel: null, to: null });
    const fns = ["app.run_task_due_triggers()", "app.workflow_task_context(uuid)", "app.workflow_clear_owner(uuid)", "app.workflow_edit_conversation(uuid, text)"];
    for (const fn of fns) {
      const [g] = await t.admin.execute<{ a: boolean; n: boolean; s: boolean }>(
        sql`select has_function_privilege('authenticated', ${fn}, 'execute') as a, has_function_privilege('anon', ${fn}, 'execute') as n, has_function_privilege('app_service', ${fn}, 'execute') as s`,
      );
      expect([fn, g]).toEqual([fn, { a: false, n: false, s: true }]);
    }
    for (const fn of ["app.on_task_added()", "app.on_dnd_changed()"]) {
      const [g] = await t.admin.execute<{ a: boolean }>(sql`select has_function_privilege('authenticated', ${fn}, 'execute') as a`);
      expect([fn, g!.a]).toEqual([fn, false]);
    }
  });
});
