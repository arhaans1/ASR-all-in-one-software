import { contacts, contactTasks, memberships, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createContact,
  createSubAccount,
  createTask,
  createWorkflow,
  deleteTask,
  listContactTasks,
  listTasks,
  mergeContacts,
  parseDue,
  runDueWorkflows,
  saveWorkflow,
  setTaskDone,
  setWorkflowStatus,
  taskCounts,
  updateTask,
  type TaskView,
  type WorkflowStep,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let sam: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = (userId = owner) => ({ agencyId, subAccountId, userId });
const contact = async (first: string, extra: Record<string, unknown> = {}) =>
  (await as(owner, (tx) => createContact(tx, scope(), { firstName: first, email: `${first.toLowerCase()}@example.com`, ...extra }))).id;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  sam = await t.createUser("sam@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await as(owner, (tx) => tx.execute(`update public.sub_accounts set timezone = 'Asia/Kolkata' where id = '${subAccountId}'`));
  await t.admin.insert(subAccountMembers).values([{ subAccountId, agencyId, userId: sam, role: "user", modules: ["contacts"] }]);
  // Sam sees only the contacts and tasks given to him.
  await t.admin.update(memberships).set({ dataScope: "assigned" }).where(and(eq(memberships.userId, sam), eq(memberships.subAccountId, subAccountId)));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("parseDue", () => {
  it("reads local times in the account's zone, a bare date as the end of that day, and ISO times as given", () => {
    expect(parseDue("2026-12-05 15:30", "Asia/Kolkata")?.toISOString()).toBe("2026-12-05T10:00:00.000Z");
    expect(parseDue("2026-12-05T15:30", "Asia/Kolkata")?.toISOString()).toBe("2026-12-05T10:00:00.000Z");
    expect(parseDue("2026-12-05", "Asia/Kolkata")?.toISOString()).toBe("2026-12-05T18:29:00.000Z");
    expect(parseDue("2026-12-05T15:30:00Z", "Asia/Kolkata")?.toISOString()).toBe("2026-12-05T15:30:00.000Z");
    expect(parseDue("2026-02-30", "UTC")).toBeNull();
    expect(parseDue("tomorrow", "UTC")).toBeNull();
    expect(parseDue("2026-12-05 25:00", "UTC")).toBeNull();
  });
});

describe("Contact tasks", () => {
  it("adds, lists, finishes, reopens, changes and deletes tasks", async () => {
    const priya = await contact("Priya");
    const later = await as(owner, (tx) => createTask(tx, scope(), priya, { title: "Send the quote", dueAt: "2026-12-10 11:00" }));
    const soon = await as(owner, (tx) => createTask(tx, scope(), priya, { title: "Call back", body: "Asked about braces", dueAt: "2026-12-05", assignedUserId: sam }));
    const undated = await as(owner, (tx) => createTask(tx, scope(), priya, { title: "Add to WhatsApp group" }));

    let list = await as(owner, (tx) => listContactTasks(tx, subAccountId, priya));
    expect(list.map((x) => x.id)).toEqual([soon, later, undated]);
    expect(list[0]).toMatchObject({ title: "Call back", body: "Asked about braces", assignedUserId: sam, contactName: "Priya", status: "open" });
    expect(list[0]!.assigneeName).toBeTruthy();

    await as(owner, (tx) => setTaskDone(tx, subAccountId, soon, true));
    const [done] = await t.admin.select().from(contactTasks).where(eq(contactTasks.id, soon));
    expect(done).toMatchObject({ status: "done", completedBy: owner });
    expect(done!.completedAt).toBeInstanceOf(Date);
    list = await as(owner, (tx) => listContactTasks(tx, subAccountId, priya));
    expect(list.map((x) => x.id)).toEqual([later, undated, soon]);

    await as(owner, (tx) => setTaskDone(tx, subAccountId, soon, false));
    const [reopened] = await t.admin.select().from(contactTasks).where(eq(contactTasks.id, soon));
    expect(reopened).toMatchObject({ status: "open", completedBy: null, completedAt: null });

    await as(owner, (tx) => updateTask(tx, subAccountId, later, { title: "Send the revised quote", dueAt: null }));
    const [changed] = await t.admin.select().from(contactTasks).where(eq(contactTasks.id, later));
    expect(changed).toMatchObject({ title: "Send the revised quote", dueAt: null, body: "" });

    await as(owner, (tx) => deleteTask(tx, subAccountId, undated));
    await expect(as(owner, (tx) => deleteTask(tx, subAccountId, undated))).rejects.toThrow(/gone/);
    await expect(as(owner, (tx) => createTask(tx, scope(), priya, { title: "  " }))).rejects.toThrow();
  });

  it("only gives tasks to people on the account's team", async () => {
    const ravi = await contact("Ravi");
    await expect(as(owner, (tx) => createTask(tx, scope(), ravi, { title: "Follow up", assignedUserId: outsider }))).rejects.toThrow("Pick someone on this account's team.");
    const id = await as(owner, (tx) => createTask(tx, scope(), ravi, { title: "Follow up" }));
    await expect(as(owner, (tx) => updateTask(tx, subAccountId, id, { assignedUserId: outsider }))).rejects.toThrow("Pick someone on this account's team.");
  });

  it("views and counts use the account's day, and filter by assignee", async () => {
    const asha = await contact("Asha");
    // 4 Dec 2026, 10:00 in India.
    const now = new Date("2026-12-04T04:30:00Z");
    const mk = (title: string, dueAt: string | null, assignedUserId: string | null = null) => as(owner, (tx) => createTask(tx, scope(), asha, { title, dueAt, assignedUserId }));
    await mk("Overdue", "2026-12-03 18:00");
    await mk("This morning", "2026-12-04 09:00", sam);
    await mk("Tonight", "2026-12-04 23:30");
    await mk("Next week", "2026-12-11 10:00", sam);
    await mk("Whenever", null);
    const q = async (view: TaskView, assignee: string | null = null) =>
      (await as(owner, (tx) => listTasks(tx, subAccountId, { view, assignee, now, contactId: asha }))).map((x) => x.title);
    expect(await q("overdue")).toEqual(["Overdue", "This morning"]);
    expect(await q("today")).toEqual(["This morning", "Tonight"]);
    expect(await q("upcoming")).toEqual(["Next week"]);
    expect(await q("no_date")).toEqual(["Whenever"]);
    expect(await q("open", sam)).toEqual(["This morning", "Next week"]);
    expect(await q("open", "unassigned")).toEqual(["Overdue", "Tonight", "Whenever"]);

    const counts = await as(owner, (tx) => taskCounts(tx, subAccountId, { assignee: sam, now }));
    // Sam also has "Call back" (due 5 Dec) from the first test.
    expect(counts).toMatchObject({ overdue: 1, today: 1, upcoming: 2, no_date: 0 });
  });

  it("someone who sees only their own contacts still sees the tasks given to them, and can't add tasks to others' contacts", async () => {
    const kiran = await contact("Kiran");
    const given = await as(owner, (tx) => createTask(tx, scope(), kiran, { title: "Sam: call Kiran", assignedUserId: sam }));
    await as(owner, (tx) => createTask(tx, scope(), kiran, { title: "Owner only" }));

    const seen = await as(sam, (tx) => listContactTasks(tx, subAccountId, kiran));
    expect(seen.map((x) => [x.title, x.contactName])).toEqual([["Sam: call Kiran", null]]);
    await as(sam, (tx) => setTaskDone(tx, subAccountId, given, true));
    await expect(as(sam, (tx) => createTask(tx, scope(sam), kiran, { title: "Mine" }))).rejects.toThrow(/can't add/);

    // His own contact: fine.
    const mine = await contact("Meena");
    await t.admin.update(contacts).set({ ownerUserId: sam }).where(eq(contacts.id, mine));
    await as(sam, (tx) => createTask(tx, scope(sam), mine, { title: "Call Meena" }));
    expect((await as(sam, (tx) => listContactTasks(tx, subAccountId, mine))).map((x) => x.title)).toEqual(["Call Meena"]);
  });

  it("a merge moves the duplicate's tasks to the kept contact", async () => {
    const keep = await contact("Deepa");
    const dup = await contact("Deepa2");
    await as(owner, (tx) => createTask(tx, scope(), dup, { title: "From the duplicate" }));
    await as(owner, (tx) => mergeContacts(tx, keep, [dup]));
    expect((await as(owner, (tx) => listContactTasks(tx, subAccountId, keep))).map((x) => x.title)).toEqual(["From the duplicate"]);
  });
});

describe("Create task step", () => {
  it("adds a task due after the step runs, given to the owner, a chosen person or nobody", async () => {
    const steps: WorkflowStep[] = [
      { id: crypto.randomUUID(), type: "create_task", title: "Call {{contact.first_name}}", body: "New lead", dueAmount: 2, dueUnit: "days", assignTo: "owner", userId: "" },
      { id: crypto.randomUUID(), type: "create_task", title: "Check in", body: "", dueAmount: 0, dueUnit: "days", assignTo: "user", userId: sam },
      { id: crypto.randomUUID(), type: "create_task", title: "Nobody's", body: "", dueAmount: 3, dueUnit: "hours", assignTo: "none", userId: "" },
      { id: crypto.randomUUID(), type: "create_task", title: "Outsider's", body: "", dueAmount: 0, dueUnit: "days", assignTo: "user", userId: outsider },
    ];
    const wf = await as(owner, (tx) => createWorkflow(tx, scope(), "Lead tasks"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "Lead tasks", trigger: { type: "tag_added", tag: "lead-tasks" }, steps }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));

    const anil = await contact("Anil");
    await as(owner, (tx) => tx.update(contacts).set({ tags: ["lead-tasks"] }).where(eq(contacts.id, anil)));
    const at = new Date("2026-12-04T06:00:00Z");
    await runDueWorkflows(run, { now: () => at });

    const rows = await t.admin.select().from(contactTasks).where(eq(contactTasks.contactId, anil));
    const by = Object.fromEntries(rows.map((r) => [r.title, r]));
    expect(Object.keys(by).sort()).toEqual(["Call Anil", "Check in", "Nobody's", "Outsider's"]);
    expect(by["Call Anil"]).toMatchObject({ body: "New lead", assignedUserId: owner, createdBy: null });
    expect(by["Call Anil"]!.dueAt?.toISOString()).toBe("2026-12-06T06:00:00.000Z");
    expect(by["Check in"]).toMatchObject({ assignedUserId: sam, dueAt: null });
    expect(by["Nobody's"]!.assignedUserId).toBeNull();
    expect(by["Nobody's"]!.dueAt?.toISOString()).toBe("2026-12-04T09:00:00.000Z");
    expect(by["Outsider's"]!.assignedUserId).toBeNull();
  });
});
