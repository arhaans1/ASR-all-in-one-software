import { contacts, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { contactAutomations, createAgency, createContact, createCustomValue, createSubAccount, createWorkflow, dayOfWaitEnds, describeStep, fixedWaitDay, runDueWorkflows, saveWorkflow, setWorkflowStatus, workflowProgress, type WorkflowStep } from "../src";

/** "Wait until event time" set to "on the day of" a fixed date (docs/AUTOMATIONS.md "On the day of"). India is UTC+5:30. */
const IST = "Asia/Kolkata";
type WaitEvent = Extract<WorkflowStep, { type: "wait_event" }>;
const dayOf = (ref: string, over: Partial<WaitEvent> = {}): WaitEvent => ({ id: "w", type: "wait_event", amount: 0, unit: "hours", when: "day_of", source: "date", ref, ifPassed: "skip_messages", time: "10:30", timezone: IST, ...over });

describe("the day and time it ends", () => {
  it.each([
    ["a date alone", "2027-03-15", "2027-03-15"],
    ["the same time as the step's", "2027-03-15T10:30:00+05:30", "2027-03-15"],
    ["midnight in India, the day before in UTC", "2027-03-14T18:30:00.000Z", "2027-03-15"],
    ["a minute before midnight in India", "2027-03-15T18:29:00Z", "2027-03-15"],
    ["midnight the next day in India, still the 15th in UTC", "2027-03-15T18:30:00Z", "2027-03-16"],
    ["an evening with no time zone: the day as written", "2027-03-15T20:00", "2027-03-15"],
  ])("%s", (_name, ref, day) => {
    expect(fixedWaitDay(ref, IST)).toBe(day);
    expect(dayOfWaitEnds(dayOf(ref), null)!.toISOString()).toBe(`${day}T05:00:00.000Z`);
  });

  it("uses the step's time zone, and says the day in words", () => {
    expect(dayOfWaitEnds(dayOf("2027-03-15", { timezone: "America/New_York" }), null)!.toISOString()).toBe("2027-03-15T14:30:00.000Z");
    expect(dayOfWaitEnds(dayOf("2027-03-15", { timezone: "Not/AZone" }), null)!.toISOString()).toBe("2027-03-15T05:00:00.000Z");
    expect(describeStep(dayOf("2027-03-14T18:30:00.000Z"))).toBe("Wait until 10:30 on 15 Mar 2027");
    for (const bad of ["", "soon", "2027-02-31", "2027-13-01"]) expect(fixedWaitDay(bad, IST)).toBeNull();
  });

  it("an event with a start still gets no reminder after it has begun", () => {
    const at = (iso: string) => dayOfWaitEnds(dayOf("", { source: "webinar" }), new Date(iso))?.toISOString() ?? null;
    expect(at("2027-03-15T13:30:00Z")).toBe("2027-03-15T05:00:00.000Z");
    expect(at("2027-03-15T02:30:00Z")).toBeNull(); // starts at 08:00
  });
});

describe("the run", () => {
  let t: TestDb;
  let owner: string;
  let scope: { agencyId: string; subAccountId: string; userId: string };
  let n = 0;
  const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
  const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    const agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    scope = { agencyId, subAccountId: await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" })), userId: owner };
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  /** A contact reaching the wait at `now` (then a message and a tag). */
  async function reach(wait: WaitEvent, now: string) {
    n += 1;
    const tag = `go${n}`;
    const wf = await as((tx) => createWorkflow(tx, scope, tag));
    const steps = [wait, { id: "m", type: "send_whatsapp", body: "It's today" } as WorkflowStep, { id: "t", type: "add_tag", tag: "after" } as WorkflowStep];
    await as((tx) => saveWorkflow(tx, scope.subAccountId, wf, { name: tag, trigger: { type: "tag_added", tag }, steps }));
    await as((tx) => setWorkflowStatus(tx, scope.subAccountId, wf, "active"));
    const c = (await as((tx) => createContact(tx, scope, { firstName: "Asha", phone: `+9198000001${String(n).padStart(2, "0")}`, tags: [tag] }))).id;
    const state = async () => {
      const [e] = await t.admin.execute<{ status: string; next_run_at: Date; current_step: number }>(sql`select status, next_run_at, current_step from workflow_enrollments where workflow_id = ${wf}`);
      const [row] = await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, c));
      return { status: e!.status, step: e!.current_step, due: new Date(e!.next_run_at).toISOString(), tagged: row!.tags.includes("after"), log: (await as((tx) => workflowProgress(tx, wf))).recent.map((r) => r.detail ?? "").join("\n") };
    };
    await runDueWorkflows(run, { now: () => new Date(now) });
    return {
      ...(await state()),
      contactId: c,
      wake: async (at: string) => {
        await t.admin.execute(sql`update workflow_enrollments set next_run_at = now() - interval '1 second' where workflow_id = ${wf}`);
        await runDueWorkflows(run, { now: () => new Date(at) });
        return state();
      },
    };
  }

  it.each([
    ["two days ahead, the date saved with the step's own time (the reported case)", "2027-01-01T10:30:00+05:30", "2026-12-30T04:04:00Z", "2027-01-01T04:59:55.000Z"],
    ["months ahead, saved at midnight", "2027-06-19T18:30:00.000Z", "2027-01-02T09:00:00Z", "2027-06-20T04:59:55.000Z"],
    ["months ahead, a date alone", "2027-06-20", "2027-01-02T09:00:00Z", "2027-06-20T04:59:55.000Z"],
    ["the date's own time is earlier than the step's", "2027-02-06T09:00:00+05:30", "2027-01-02T09:00:00Z", "2027-02-06T04:59:55.000Z"],
    ["today, later in the day", "2027-03-15", "2027-03-15T03:00:00Z", "2027-03-15T04:59:55.000Z"],
    ["ten past midnight in India, still yesterday in UTC", "2027-03-15", "2027-03-14T18:40:00Z", "2027-03-15T04:59:55.000Z"],
    ["ten to midnight the evening before", "2027-03-15", "2027-03-14T18:20:00Z", "2027-03-15T04:59:55.000Z"],
  ])("waits: %s", async (_name, ref, now, due) => {
    const r = await reach(dayOf(ref), now);
    expect(r).toMatchObject({ status: "active", step: 1, due, tagged: false });
    expect(r.log).not.toContain("passed");
  });

  it("then goes on with the message, not skipping it", async () => {
    const r = await reach(dayOf("2027-03-15T10:30:00+05:30"), "2027-01-02T09:00:00Z");
    const after = await r.wake("2027-03-15T04:59:55Z");
    expect(after).toMatchObject({ status: "completed", tagged: true });
    expect(after.log).toContain("WhatsApp isn't connected"); // got as far as sending
    expect(after.log).not.toContain("event time passed");
  });

  it("shows the same time on the contact's page as in the automation", async () => {
    const r = await reach(dayOf("2027-01-05", { time: "09:00" }), "2027-01-02T09:00:00Z");
    expect(r.log).toContain("(until 2027-01-05 03:30 UTC)");
    const { runs } = await as((tx) => contactAutomations(tx, scope.subAccountId, r.contactId));
    expect(runs.find((x) => x.status === "active")!.next!.at.toISOString()).toBe("2027-01-05T03:30:00.000Z");
  });

  it("waits for times around midnight in India", async () => {
    expect(await reach(dayOf("2027-03-15", { time: "00:00" }), "2027-03-14T18:20:00Z")).toMatchObject({ status: "active", due: "2027-03-14T18:29:55.000Z" });
    expect(await reach(dayOf("2027-03-15", { time: "23:55" }), "2027-03-15T18:20:00Z")).toMatchObject({ status: "active", due: "2027-03-15T18:24:55.000Z" });
    // Seconds before the time: not passed yet.
    expect((await reach(dayOf("2027-03-15"), "2027-03-15T04:59:50Z")).status).toBe("active");
  });

  it.each([
    ["a past date", "2027-03-10T10:30:00+05:30", "10:30", "2027-03-15T04:00:00Z"],
    ["a past date with no time", "2027-03-14", "10:30", "2027-03-15T04:00:00Z"],
    ["earlier today", "2027-03-15", "10:30", "2027-03-15T05:01:00Z"],
    ["five past midnight in India, still the day itself in UTC", "2027-03-15", "23:00", "2027-03-15T18:35:00Z"],
  ])("skips the message: %s", async (_name, ref, time, now) => {
    const r = await reach(dayOf(ref, { time }), now);
    expect(r).toMatchObject({ status: "completed", tagged: true });
    expect(r.log).toContain("that time has passed, skipping messages until the next wait");
    expect(r.log).toContain("skipped (event time passed)");
  });

  it("an event in a custom value that starts before the time is still skipped", async () => {
    await as((tx) => createCustomValue(tx, scope, { name: "Early class", value: "2027-03-15T08:00:00+05:30" }));
    expect((await reach(dayOf("early_class", { source: "custom_value" }), "2027-01-02T09:00:00Z")).log).toContain("that time has passed");
  });

  it("says so at once when the date is missing, or a wait before it has no time", async () => {
    const wf = await as((tx) => createWorkflow(tx, scope, "Checks"));
    const save = (s: WaitEvent) => as((tx) => saveWorkflow(tx, scope.subAccountId, wf, { name: "Checks", trigger: { type: "tag_added", tag: "x" }, steps: [s] }));
    await expect(save(dayOf(""))).rejects.toThrow("Choose the date to wait for");
    await expect(save(dayOf("2027-03-15", { when: "before" }))).rejects.toThrow("Enter the event date and time");
    await save(dayOf("2027-03-15"));
  });
});
