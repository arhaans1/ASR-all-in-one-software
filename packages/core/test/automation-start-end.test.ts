import { contacts, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, createWorkflow, describeStep, runDueWorkflows, saveWorkflow, setWorkflowStatus, workflowProgress, type WorkflowStep } from "../src";

// GHL-style "Add to workflow" / "Remove from workflow" steps, and a random (A/B) split in If / else.
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  otherSub = await as((tx) => createSubAccount(tx, { agencyId, name: "Other Co" }));
});

afterAll(async () => {
  await t?.cleanup();
});

/** A workflow in the account, saved with these steps and turned on (unless `status` says otherwise). */
async function workflow(name: string, steps: WorkflowStep[], status: "active" | "paused" = "active", sub = subAccountId) {
  const id = await as((tx) => createWorkflow(tx, { ...scope(), subAccountId: sub }, name));
  await as((tx) => saveWorkflow(tx, sub, id, { name, trigger: { type: "tag_added", tag: `never-${name}` }, steps }));
  if (status === "active") await as((tx) => setWorkflowStatus(tx, sub, id, "active"));
  return id;
}
const waitDay = (id: string): WorkflowStep => ({ id, type: "wait", amount: 1, unit: "days" });
const enroll = async (workflowId: string, contactId: string, sub = subAccountId) =>
  (await t.admin.execute<{ id: string }>(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${sub}, ${workflowId}, ${contactId}) returning id`))[0]!.id;
const runs = async (contactId: string) =>
  (await t.admin.execute<{ workflow_id: string; status: string; context: Record<string, unknown> }>(sql`select workflow_id, status, context from workflow_enrollments where contact_id = ${contactId} order by enrolled_at, id`));
const details = async (wf: string) => (await as((tx) => workflowProgress(tx, wf))).recent.map((r) => r.detail);
const tagsOf = async (id: string) => (await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, id)))[0]!.tags.sort();

describe("Start / End another automation", () => {
  it("starts the contact in another automation, ends their run of a third, and skips what it can't do", async () => {
    const target = await workflow("Nurture", [{ id: "t", type: "add_tag", tag: "nurtured" }, waitDay("w")]);
    const old = await workflow("Old sequence", [waitDay("w")]);
    const paused = await workflow("Paused", [{ id: "p", type: "add_tag", tag: "x" }], "paused");
    const foreign = await workflow("Elsewhere", [{ id: "f", type: "add_tag", tag: "x" }], "active", otherSub);
    const main = await workflow("Router", [
      { id: "s1", type: "start_workflow", workflowId: target },
      { id: "s2", type: "start_workflow", workflowId: paused },
      { id: "s3", type: "start_workflow", workflowId: foreign },
      { id: "e1", type: "end_workflow", workflowId: old },
      { id: "done", type: "add_tag", tag: "routed" },
    ]);
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com" }))).id;
    await enroll(old, c);
    await runDueWorkflows(run); // the old sequence starts waiting
    await enroll(main, c);
    expect(await runDueWorkflows(run)).toMatchObject({ claimed: 1, completed: 1 });

    const r = await runs(c);
    expect(r.find((x) => x.workflow_id === old)?.status).toBe("cancelled");
    const started = r.find((x) => x.workflow_id === target)!;
    expect(started).toMatchObject({ status: "active", context: { startDepth: 1, startedBy: main } });
    expect(r.some((x) => x.workflow_id === paused || x.workflow_id === foreign)).toBe(false);
    expect(await details(main)).toEqual(
      expect.arrayContaining([
        "Start another automation",
        "Start another automation: that automation isn't active",
        "Start another automation: automation not found",
        "End another automation: ended 1 run",
      ]),
    );
    expect(await details(target)).toContain("Started by the automation “Router”");
    expect(await details(old)).toContain("Ended by the automation “Router”");

    // The started run carries on by itself on the next tick.
    await runDueWorkflows(run);
    expect(await tagsOf(c)).toEqual(["nurtured", "routed"]);

    // Again while they're still in it: skipped, not a second run.
    await enroll(main, c);
    await runDueWorkflows(run);
    expect((await runs(c)).filter((x) => x.workflow_id === target)).toHaveLength(1);
    expect(await details(main)).toContain("Start another automation: they're already in it");
  });

  it("“all their other automations” ends every other run but not this one", async () => {
    const a = await workflow("A", [waitDay("w")]);
    const b = await workflow("B", [waitDay("w")]);
    const stopper = await workflow("Stop everything", [{ id: "e", type: "end_workflow", workflowId: "" }, waitDay("w")]);
    expect(describeStep({ id: "e", type: "end_workflow", workflowId: "" })).toBe("End all their other automations");
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Bina", email: "bina@example.com" }))).id;
    const other = (await as((tx) => createContact(tx, scope(), { firstName: "Chris", email: "chris@example.com" }))).id;
    await enroll(a, c);
    await enroll(b, c);
    await enroll(a, other);
    await runDueWorkflows(run);
    await enroll(stopper, c);
    await runDueWorkflows(run);
    const byWf = Object.fromEntries((await runs(c)).map((x) => [x.workflow_id, x.status]));
    expect(byWf).toEqual({ [a]: "cancelled", [b]: "cancelled", [stopper]: "active" });
    expect((await runs(other))[0]!.status).toBe("active"); // other contacts are untouched
    expect(await details(stopper)).toContain("End all their other automations: ended 2 runs");
  });

  it("automations that start each other stop after 5 hops", async () => {
    const x = await workflow("Ping", [{ id: "w", type: "wait", amount: 1, unit: "minutes" }]);
    const y = await workflow("Pong", [{ id: "s", type: "start_workflow", workflowId: x }]);
    await as((tx) => saveWorkflow(tx, subAccountId, x, { name: "Ping", trigger: { type: "tag_added", tag: "never-ping" }, steps: [{ id: "s", type: "start_workflow", workflowId: y }] }));
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Dev", email: "dev@example.com" }))).id;
    await enroll(x, c);
    for (let i = 0; i < 10; i++) if ((await runDueWorkflows(run)).claimed === 0) break;
    const r = await runs(c);
    expect(r).toHaveLength(6);
    expect(r.every((e) => e.status === "completed")).toBe(true);
    expect(r.map((e) => e.context.startDepth ?? 0)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(await details(y)).toEqual(expect.arrayContaining(["Start another automation: automations started each other 5 times in a row"]));
  });

  it("can't start itself; a step without an automation can't be saved", async () => {
    const wf = await workflow("Self", [{ id: "w", type: "add_tag", tag: "x" }]);
    await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "Self", trigger: { type: "tag_added", tag: "never-self" }, steps: [{ id: "s", type: "start_workflow", workflowId: wf }] }));
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Eve", email: "eve@example.com" }))).id;
    await enroll(wf, c);
    await runDueWorkflows(run);
    expect(await details(wf)).toContain("Start another automation: an automation can't start itself");
    await expect(as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "Self", trigger: { type: "contact_created" }, steps: [{ id: "s", type: "start_workflow", workflowId: "" }] }))).rejects.toThrow("Choose the automation");
  });
});

describe("random split (A/B test)", () => {
  const split = (value: string): WorkflowStep => ({
    id: "ab",
    type: "if_else",
    condition: "random",
    tag: "",
    field: "",
    value,
    yes: [{ id: "a", type: "add_tag", tag: "version-a" }],
    no: [{ id: "b", type: "add_tag", tag: "version-b" }],
  });

  it("sends that share of contacts down Yes", async () => {
    const wf = await as((tx) => createWorkflow(tx, scope(), "A/B"));
    for (const bad of ["0", "100", "abc", ""]) {
      await expect(as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "A/B", trigger: { type: "contact_created" }, steps: [split(bad)] })), bad).rejects.toThrow("percent");
    }
    await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "A/B", trigger: { type: "tag_added", tag: "never-ab" }, steps: [split("30")] }));
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    expect(describeStep(split("30"))).toBe("If random 30% (A/B split)");

    const one = (await as((tx) => createContact(tx, scope(), { firstName: "Fay", email: "fay@example.com" }))).id;
    await enroll(wf, one);
    await runDueWorkflows(run, { random: () => 0.29 });
    const two = (await as((tx) => createContact(tx, scope(), { firstName: "Gus", email: "gus@example.com" }))).id;
    await enroll(wf, two);
    await runDueWorkflows(run, { random: () => 0.3 });
    expect(await tagsOf(one)).toEqual(["version-a"]);
    expect(await tagsOf(two)).toEqual(["version-b"]);
    expect(await details(wf)).toEqual(expect.arrayContaining(["If random 30% (A/B split): yes", "If random 30% (A/B split): no"]));
  });
});
