import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { applyBoardOp, createAgency, createAgencyFunnelType, createSubAccount, funnelTemplateInput, getProject, launchProject, updateAgencyFunnelType, waitingFor } from "../src";

// Task timing and order (docs/ONBOARDING-REVAMP.md "Task timing and order", 1211/1212).

const template = [
  {
    name: "Build",
    dueAfter: "onboarding" as const,
    dueDays: 10,
    tasks: [
      { name: "Write the copy", owner: "team" as const, startDays: 0, durationDays: 3 },
      { name: "Design the page", owner: "team" as const, startDays: 3, durationDays: 2, dependsOn: "Write the copy" },
    ],
  },
  { name: "Launch", tasks: [{ name: "Go live", owner: "team" as const, startDays: 6, dependsOn: "Design the page" }] },
];

describe("task template timing and order (checks)", () => {
  it("takes days and an earlier task, named once", () => {
    expect(funnelTemplateInput.safeParse(template).success).toBe(true);
    const later = [{ name: "P", tasks: [{ name: "A", owner: "team", dependsOn: "B" }, { name: "B", owner: "team" }] }];
    expect(funnelTemplateInput.safeParse(later).error?.issues[0]?.message).toMatch(/only wait for a task listed before it/);
    const twice = [{ name: "P", tasks: [{ name: "A", owner: "team" }, { name: "A", owner: "team" }, { name: "C", owner: "team", dependsOn: "A" }] }];
    expect(funnelTemplateInput.safeParse(twice).error?.issues[0]?.message).toMatch(/Two tasks are called "A"/);
    expect(funnelTemplateInput.safeParse([{ name: "P", tasks: [{ name: "A", owner: "team", durationDays: 0 }] }]).success).toBe(false);
    expect(funnelTemplateInput.safeParse([{ name: "P", tasks: [{ name: "A", owner: "team", startDays: 366 }] }]).success).toBe(false);
  });

  it("says which task waits for which", () => {
    const a = { id: "a", name: "A", position: 0, owner: "team", isOnboarding: false, isApproval: false, taskKey: null, done: false, completedAt: null };
    const b = { ...a, id: "b", name: "B", dependsOn: "a" };
    expect(waitingFor(b, [a, b])?.name).toBe("A");
    expect(waitingFor(b, [{ ...a, done: true }, b])).toBeNull();
    expect(waitingFor({ ...b, done: true }, [a, b])).toBeNull();
  });
});

let t: TestDb;
let owner: string;
let agencyId: string;
let sub: string;
let key: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
/** The database's refusal (its message is on the query error's cause). */
const refused = async (p: Promise<unknown>, re: RegExp) => {
  const e = (await p.then(() => null, (x: unknown) => x)) as { message?: string; cause?: { message?: string } } | null;
  expect(e, "expected a refusal").not.toBeNull();
  expect(e!.cause?.message ?? e!.message).toMatch(re);
};

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("timing-owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "Timing Co", slug: "timing-co" }));
  sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Timed Clinic" }));
  key = (await as(owner, (tx) => createAgencyFunnelType(tx, agencyId, { name: "Timed" }))).key;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("task template timing and order (database)", () => {
  it("saves the template, and the database refuses a bad one", async () => {
    const saved = await as(owner, (tx) => updateAgencyFunnelType(tx, agencyId, key, { template }));
    expect(saved.template).toEqual(template);
    const bad = (tpl: unknown) => t.admin.execute(sql`update public.agency_funnel_types set template = ${JSON.stringify(tpl)}::jsonb where agency_id = ${agencyId}::uuid and key = ${key}`);
    await refused(bad([{ name: "P", tasks: [{ name: "A", owner: "team", dependsOn: "Z" }] }]), /can only depend on an earlier task/);
    await refused(bad([{ name: "P", tasks: [{ name: "A", owner: "team" }, { name: "A", owner: "team" }, { name: "C", owner: "team", dependsOn: "A" }] }]), /can only depend on an earlier task/);
    await refused(bad([{ name: "P", tasks: [{ name: "A", owner: "team", durationDays: 0 }] }]), /takes 1 to 365 days/);
    await refused(bad([{ name: "P", tasks: [{ name: "A", owner: "team", startDays: "3" }] }]), /starts 0 to 365 days/);
  });

  it("launches a project whose tasks keep their days and wait for each other", async () => {
    const scope = { agencyId, subAccountId: sub, userId: owner };
    const id = await as(owner, (tx) => launchProject(tx, scope, { funnelType: key, operatorId: owner }));
    const p = (await as(owner, (tx) => getProject(tx, sub, id)))!;
    const tasks = p.phases.flatMap((x) => x.tasks);
    const byName = (n: string) => tasks.find((x) => x.name === n)!;
    expect(byName("Write the copy")).toMatchObject({ startDays: 0, durationDays: 3, dependsOn: null });
    expect(byName("Design the page")).toMatchObject({ startDays: 3, durationDays: 2, dependsOn: byName("Write the copy").id });
    expect(byName("Go live")).toMatchObject({ startDays: 6, durationDays: null, dependsOn: byName("Design the page").id });
    // Onboarding steps have none.
    expect(tasks.filter((x) => x.isOnboarding).every((x) => x.dependsOn === null && x.startDays === null)).toBe(true);

    const tick = (task: string, done = true) => as(owner, (tx) => applyBoardOp(tx, scope, id, { op: "setDone", id: byName(task).id, done }));
    await expect(tick("Design the page")).rejects.toThrow('Finish "Write the copy" first: this task waits for it.');
    await tick("Write the copy");
    await tick("Design the page");
    await tick("Go live");
    // Unticking the first one later doesn't untick the others.
    await tick("Write the copy", false);
    expect((await as(owner, (tx) => getProject(tx, sub, id)))!.phases.flatMap((x) => x.tasks).filter((x) => x.done).map((x) => x.name)).toEqual(["Design the page", "Go live"]);

    // Only a task of the same project, never itself or a loop.
    const setDep = (task: string, dep: string | null) => t.admin.execute(sql`update public.project_tasks set depends_on = ${dep}::uuid where id = ${byName(task).id}::uuid`);
    await refused(setDep("Write the copy", byName("Write the copy").id), /another task of the same project/);
    await refused(setDep("Write the copy", byName("Go live").id), /wait for each other/);
    const other = await as(owner, (tx) => launchProject(tx, scope, { funnelType: key, operatorId: owner }));
    const otherTask = (await as(owner, (tx) => getProject(tx, sub, other)))!.phases.flatMap((x) => x.tasks).find((x) => x.name === "Go live")!;
    await refused(setDep("Write the copy", otherTask.id), /another task of the same project/);
    // Deleting a task lets the one waiting for it go.
    await as(owner, (tx) => applyBoardOp(tx, scope, id, { op: "deleteTask", id: byName("Design the page").id }));
    expect((await as(owner, (tx) => getProject(tx, sub, id)))!.phases.flatMap((x) => x.tasks).find((x) => x.name === "Go live")!.dependsOn).toBeNull();
  });
});
