import { contactTasks, subAccountMembers, subAccounts, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, createTask, listContactTasks, parseTaskRepeat, setTaskDone, taskRepeatLabel, updateTask } from "../src";

// Recurring tasks (GHL's recurring tasks): finishing one adds the next.
let t: TestDb;
let owner: string;
let sam: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  sam = await t.createUser("sam@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: sam, role: "user", modules: ["contacts"] });
});

afterAll(async () => {
  await t?.cleanup();
});

const tasksOf = (contactId: string) => as(owner, (tx) => listContactTasks(tx, subAccountId, contactId));

describe("Recurring tasks", () => {
  it("parses and labels the choices", () => {
    expect(parseTaskRepeat("2:weeks")).toEqual({ every: 2, unit: "weeks" });
    expect(parseTaskRepeat("")).toBeNull();
    expect(parseTaskRepeat("0:days")).toBeUndefined();
    expect(parseTaskRepeat("1:hours")).toBeUndefined();
    expect(taskRepeatLabel(1, "weeks")).toBe("Repeats every week");
    expect(taskRepeatLabel(3, "months")).toBe("Repeats every 3 months");
  });

  it("need a due date", async () => {
    const c = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com" }))).id;
    await expect(as(owner, (tx) => createTask(tx, scope(), c, { title: "Check in", repeat: "1:weeks" }))).rejects.toThrow("A repeating task needs a due date");
    await expect(as(owner, (tx) => createTask(tx, scope(), c, { title: "Check in", dueAt: "2027-01-05T10:00", repeat: "1:hours" }))).rejects.toThrow("Pick how often it repeats");
    const id = await as(owner, (tx) => createTask(tx, scope(), c, { title: "Check in" }));
    // The task has no due time: setting a repeat alone is refused by the database rule.
    await expect(as(owner, (tx) => updateTask(tx, subAccountId, id, { repeat: "1:weeks" }))).rejects.toThrow("A repeating task needs a due date");
    await as(owner, (tx) => updateTask(tx, subAccountId, id, { dueAt: "2027-01-05T10:00", repeat: "1:weeks" }));
    await expect(as(owner, (tx) => updateTask(tx, subAccountId, id, { dueAt: null }))).rejects.toThrow("A repeating task needs a due date");
  });

  it("finishing one adds the next, once, at the same local time", async () => {
    const c = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Ravi", email: "ravi@example.com" }))).id;
    const id = await as(owner, (tx) => createTask(tx, scope(), c, { title: "Monthly review", body: "Bring the report", dueAt: "2027-01-31T10:00", assignedUserId: sam, repeat: "1:months" }));
    await as(owner, (tx) => setTaskDone(tx, subAccountId, id, true));
    let open = (await tasksOf(c)).filter((x) => x.status === "open");
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ title: "Monthly review", body: "Bring the report", assignedUserId: sam, repeatEvery: 1, repeatUnit: "months" });
    expect(open[0]!.dueAt?.toISOString()).toBe("2027-02-28T04:30:00.000Z"); // 10 am in India, on the last day of February
    // Reopening and finishing again doesn't add another.
    await as(owner, (tx) => setTaskDone(tx, subAccountId, id, false));
    await as(owner, (tx) => setTaskDone(tx, subAccountId, id, true));
    expect((await tasksOf(c)).filter((x) => x.status === "open")).toHaveLength(1);
    const [row] = await t.admin.select({ next: contactTasks.nextTaskId, createdBy: contactTasks.createdBy }).from(contactTasks).where(eq(contactTasks.id, open[0]!.id));
    expect(row).toEqual({ next: null, createdBy: null });

    // The next one carries on repeating (a month after its own due date); one stopped from repeating doesn't.
    await as(owner, (tx) => setTaskDone(tx, subAccountId, open[0]!.id, true));
    open = (await tasksOf(c)).filter((x) => x.status === "open");
    expect(open.map((x) => x.dueAt?.toISOString())).toEqual(["2027-03-28T04:30:00.000Z"]);
    await as(owner, (tx) => updateTask(tx, subAccountId, open[0]!.id, { repeat: "" }));
    await as(owner, (tx) => setTaskDone(tx, subAccountId, open[0]!.id, true));
    expect((await tasksOf(c)).filter((x) => x.status === "open")).toEqual([]);
  });

  it("skips steps already past, and keeps the wall-clock time across daylight saving", async () => {
    const c = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Meera", email: "meera@example.com" }))).id;
    const late = await as(owner, (tx) => createTask(tx, scope(), c, { title: "Weekly call", dueAt: "2020-01-06T10:00", repeat: "1:weeks" }));
    await as(owner, (tx) => setTaskDone(tx, subAccountId, late, true));
    const [next] = (await tasksOf(c)).filter((x) => x.status === "open");
    const due = next!.dueAt!;
    expect(due.getTime()).toBeGreaterThan(Date.now());
    expect(due.getTime() - Date.now()).toBeLessThanOrEqual(7 * 86_400_000);
    expect(due.getUTCDay()).toBe(1); // still a Monday
    expect(`${due.getUTCHours()}:${due.getUTCMinutes()}`).toBe("4:30"); // 10 am in India

    await t.admin.update(subAccounts).set({ timezone: "Europe/London" }).where(eq(subAccounts.id, subAccountId));
    const dst = await as(owner, (tx) => createTask(tx, scope(), c, { title: "Weekly London call", dueAt: "2027-03-21T10:00", repeat: "1:weeks" }));
    await as(owner, (tx) => setTaskDone(tx, subAccountId, dst, true));
    const london = (await tasksOf(c)).find((x) => x.status === "open" && x.title === "Weekly London call");
    expect(london?.dueAt?.toISOString()).toBe("2027-03-28T09:00:00.000Z"); // 10 am British Summer Time
    await t.admin.update(subAccounts).set({ timezone: "Asia/Kolkata" }).where(eq(subAccounts.id, subAccountId));
  });
});
