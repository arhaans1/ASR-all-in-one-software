import { contacts, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { nextTimeWindow } from "../src/availability";
import { createAgency, createContact, createSubAccount, createWorkflow, describeStep, runDueWorkflows, saveWorkflow, setWorkflowStatus, workflowProgress, type WorkflowStep } from "../src";

const weekdays = ["mon", "tue", "wed", "thu", "fri"] as const;

describe("nextTimeWindow", () => {
  // 2026-12-07 is a Monday. India is UTC+5:30.
  it("is null inside the window, else when it next opens (in the zone)", () => {
    const ist = (s: string) => new Date(`${s}+05:30`);
    expect(nextTimeWindow(ist("2026-12-07T10:00:00"), "Asia/Kolkata", weekdays, "09:00", "18:00")).toBeNull();
    expect(nextTimeWindow(ist("2026-12-07T08:59:00"), "Asia/Kolkata", weekdays, "09:00", "18:00")).toEqual(ist("2026-12-07T09:00:00"));
    expect(nextTimeWindow(ist("2026-12-07T18:00:00"), "Asia/Kolkata", weekdays, "09:00", "18:00")).toEqual(ist("2026-12-08T09:00:00")); // the end is outside
    expect(nextTimeWindow(ist("2026-12-11T20:00:00"), "Asia/Kolkata", weekdays, "09:00", "18:00")).toEqual(ist("2026-12-14T09:00:00")); // Friday night → Monday
    expect(nextTimeWindow(ist("2026-12-12T12:00:00"), "Asia/Kolkata", ["sat"], "10:00", "24:00")).toBeNull();
    expect(nextTimeWindow(ist("2026-12-12T09:00:00"), "Asia/Kolkata", ["sat"], "10:00", "24:00")).toEqual(ist("2026-12-12T10:00:00"));
    // Same instant, another zone: 10:00 in India is 04:30 in London, before its window.
    expect(nextTimeWindow(ist("2026-12-07T10:00:00"), "Europe/London", weekdays, "09:00", "18:00")).toEqual(new Date("2026-12-07T09:00:00Z"));
  });
});

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.execute(sql`update sub_accounts set timezone = 'Asia/Kolkata' where id = ${subAccountId}`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Wait for a time window", () => {
  it("carries on inside the window and waits until it opens outside it", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const step: WorkflowStep = { id: "win", type: "wait_window", days: [...weekdays], from: "09:00", to: "18:00" };
    const wf = await as((tx) => createWorkflow(tx, scope, "Office hours"));
    await expect(as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "x", trigger: { type: "contact_created" }, steps: [{ ...step, days: [] }] }))).rejects.toThrow("Pick at least one day");
    await expect(as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "x", trigger: { type: "contact_created" }, steps: [{ ...step, from: "18:00", to: "09:00" }] }))).rejects.toThrow("end after it starts");
    await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "Office hours", trigger: { type: "tag_added", tag: "never" }, steps: [step, { id: "t", type: "add_tag", tag: "called" }] }));
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    expect(describeStep(step)).toBe("Wait for Mon–Fri 09:00–18:00");
    expect(describeStep({ ...step, days: ["sat", "sun"] })).toBe("Wait for Sat, Sun 09:00–18:00");

    const enroll = async (name: string) => {
      const c = (await as((tx) => createContact(tx, scope, { firstName: name, email: `${name.toLowerCase()}@example.com` }))).id;
      await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${c})`);
      return c;
    };
    const tags = async (id: string) => (await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, id)))[0]!.tags;

    // Monday 11:00 in India: straight on.
    const day = await enroll("Day");
    await runDueWorkflows(run, { now: () => new Date("2026-12-07T05:30:00Z") });
    expect(await tags(day)).toEqual(["called"]);

    // Friday 22:00 in India: waits until Monday 09:00 (03:30 UTC).
    const night = await enroll("Night");
    await runDueWorkflows(run, { now: () => new Date("2026-12-11T16:30:00Z") });
    expect(await tags(night)).toEqual([]);
    const [e] = await t.admin.execute<{ next_run_at: Date; status: string }>(sql`select next_run_at, status from workflow_enrollments where contact_id = ${night}`);
    expect(e).toMatchObject({ status: "active" });
    expect(new Date(e!.next_run_at).toISOString()).toBe("2026-12-14T03:29:55.000Z");
    const details = (await as((tx) => workflowProgress(tx, wf))).recent.map((r) => r.detail);
    expect(details).toEqual(expect.arrayContaining(["Wait for Mon–Fri 09:00–18:00: inside the window", "Wait for Mon–Fri 09:00–18:00 (until 2026-12-14 03:30 UTC)"]));
  });
});
