import { contacts, withService, withUser, workflowEnrollments, workflowEvents, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, createWorkflow, runScheduleTriggers, saveWorkflow, setWorkflowStatus, type WorkflowTrigger } from "../src";
import { triggerSchema } from "../src/workflow-schema";

// Trigger "Scheduler": daily, weekly or monthly at a time in the account's time zone, all contacts or by tags (0339).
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
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
});

afterAll(async () => {
  await t?.cleanup();
});

const scope = () => ({ agencyId, subAccountId, userId: owner });
async function workflow(name: string, trigger: WorkflowTrigger) {
  const id = await as((tx) => createWorkflow(tx, scope(), name));
  await as((tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps: [{ id: "a", type: "wait", amount: 1, unit: "days" }] }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
  return id;
}
const pause = (id: string) => as((tx) => setWorkflowStatus(tx, subAccountId, id, "paused"));
const enrolled = async (wf: string) => (await t.admin.select({ c: workflowEnrollments.contactId }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf))).map((r) => r.c).sort();
let n = 0;
const contact = async (tags: string[] = []) => (await as((tx) => createContact(tx, scope(), { firstName: `S${++n}`, email: `s${n}-sched@example.com`, tags }))).id;
/** HH:MM in India time, `minutes` from now. */
const indiaTime = (minutes: number) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(Date.now() + minutes * 60_000));
// The weekday and date in India `minutes` from now: the same moment as indiaTime(minutes), so the checks hold just after midnight.
const indiaWeekday = (minutes = 0) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", weekday: "short" }).format(new Date(Date.now() + minutes * 60_000)).toLowerCase() as "mon";
const indiaDay = (minutes = 0) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "numeric" }).format(new Date(Date.now() + minutes * 60_000)));
const slot = async (trigger: object, tz = "Asia/Kolkata") => {
  const [r] = await t.admin.execute<{ s: string | null; local: string | null }>(
    sql`select app.schedule_slot(${JSON.stringify(trigger)}::jsonb, ${tz})::text as s, to_char(app.schedule_slot(${JSON.stringify(trigger)}::jsonb, ${tz}) at time zone ${tz}, 'YYYY-MM-DD HH24:MI') as local`,
  );
  return r!;
};

describe("Scheduler trigger", () => {
  it("starts once per scheduled time for contacts with any of the tags (not case sensitive), and late-tagged contacts still join", async () => {
    const wf = await workflow("Weekly VIP", { type: "schedule", frequency: "daily", weekdays: [], dayOfMonth: 1, time: indiaTime(-1), tags: ["vip", "Gold"] });
    const vip = await contact(["VIP"]);
    const gold = await contact(["gold", "other"]);
    await contact(["other"]);
    await contact();

    expect(await runScheduleTriggers(run)).toBe(2);
    expect(await enrolled(wf)).toEqual([vip, gold].sort());
    const [ev] = await t.admin.select().from(workflowEvents).where(and(eq(workflowEvents.workflowId, wf), eq(workflowEvents.contactId, vip)));
    expect([ev!.kind, ev!.detail]).toEqual(["enrolled", "schedule"]);
    const [e] = await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.contactId, vip));
    expect((e!.context as { scheduleSlot: string }).scheduleSlot).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/);

    // Same scheduled time: nobody again, even after their run ended…
    await t.admin.update(workflowEnrollments).set({ status: "completed" }).where(eq(workflowEnrollments.workflowId, wf));
    expect(await runScheduleTriggers(run)).toBe(0);
    // …but a contact tagged since then still joins this time.
    const late = await contact();
    await t.admin.update(contacts).set({ tags: ["vip"] }).where(eq(contacts.id, late));
    expect(await runScheduleTriggers(run)).toBe(1);
    expect(await enrolled(wf)).toContain(late);
    await pause(wf);
  });

  it("no tags = every contact; someone still in an earlier run joins once it ends; times not reached yet or over 6 hours ago start nothing", async () => {
    const all = await workflow("Everyone", { type: "schedule", frequency: "daily", weekdays: [], dayOfMonth: 1, time: indiaTime(-2), tags: [] });
    const later = await workflow("Not yet", { type: "schedule", frequency: "daily", weekdays: [], dayOfMonth: 1, time: indiaTime(120), tags: [] });
    const busy = await contact();
    // Still in an earlier run (an older scheduled time).
    await t.admin.insert(workflowEnrollments).values({ agencyId, subAccountId, workflowId: all, contactId: busy, context: { scheduleSlot: "2020-01-01T03:30Z" } });
    const added = await runScheduleTriggers(run);
    const everyone = await t.admin.select({ id: contacts.id }).from(contacts).where(eq(contacts.subAccountId, subAccountId));
    expect(added).toBe(everyone.length - 1);
    expect(await enrolled(later)).toEqual([]);
    await t.admin.update(workflowEnrollments).set({ status: "completed" }).where(eq(workflowEnrollments.contactId, busy));
    expect(await runScheduleTriggers(run)).toBe(1);
    expect((await enrolled(all)).filter((c) => c === busy)).toHaveLength(2);
    await pause(all);
    await pause(later);
  });

  it("works out the latest scheduled time in the account's time zone", async () => {
    const now = Date.now();
    // Daily: today at a passed time; a later time → yesterday.
    const daily = await slot({ frequency: "daily", time: indiaTime(-5) });
    expect(Math.abs(new Date(daily.s!).getTime() - (now - 5 * 60_000))).toBeLessThan(61_000);
    const dailyLater = await slot({ frequency: "daily", time: indiaTime(30) });
    expect(Math.abs(new Date(dailyLater.s!).getTime() - (now + 30 * 60_000 - 86_400_000))).toBeLessThan(61_000);
    // Weekly: today when today is picked; otherwise an earlier day within the week.
    const today = await slot({ frequency: "weekly", weekdays: [indiaWeekday(-5)], time: indiaTime(-5) });
    expect(today.s).toBe(daily.s);
    const others = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].filter((d) => d !== indiaWeekday(-5));
    const other = await slot({ frequency: "weekly", weekdays: others.slice(0, 1), time: indiaTime(-5) });
    const ago = now - new Date(other.s!).getTime();
    expect(ago).toBeGreaterThan(86_000_000);
    expect(ago).toBeLessThan(7 * 86_400_000);
    // Monthly: today's date; day 31 lands on the month's last day in shorter months.
    expect((await slot({ frequency: "monthly", dayOfMonth: indiaDay(-5), time: indiaTime(-5) })).s).toBe(daily.s);
    const last = await slot({ frequency: "monthly", dayOfMonth: 31, time: "10:00" });
    const d = new Date(`${last.local!.slice(0, 10)}T00:00:00Z`);
    expect(new Date(d.getTime() + 86_400_000).getUTCDate()).toBe(1);
    expect(last.local!.slice(11)).toBe("10:00");
    // Another zone; bad settings → none.
    const dubai = await slot({ frequency: "daily", time: "06:15" }, "Asia/Dubai");
    expect(dubai.local!.slice(11)).toBe("06:15");
    expect((await slot({ frequency: "daily", time: "25:00" })).s).toBeNull();
    expect((await slot({ frequency: "weekly", weekdays: [], time: "09:00" })).s).toBeNull();
    // An unknown zone falls back to India time.
    const [bad] = await t.admin.execute<{ s: string }>(sql`select app.schedule_slot('{"frequency":"daily","time":"09:00"}'::jsonb, 'Not/AZone')::text as s`);
    expect(bad!.s).toBe((await slot({ frequency: "daily", time: "09:00" })).s);
  });

  it("validates the trigger and only the service role can run it", async () => {
    expect(triggerSchema.safeParse({ type: "schedule", frequency: "weekly", weekdays: [], time: "09:00" }).success).toBe(false);
    expect(triggerSchema.safeParse({ type: "schedule", frequency: "daily", weekdays: [], time: "9:00" }).success).toBe(false);
    const ok = triggerSchema.parse({ type: "schedule" });
    expect(ok).toEqual({ type: "schedule", frequency: "weekly", weekdays: ["mon"], dayOfMonth: 1, time: "09:00", tags: [] });
    const [g] = await t.admin.execute<{ a: boolean; n: boolean; s: boolean }>(
      sql`select has_function_privilege('authenticated', 'app.run_schedule_triggers()', 'execute') as a, has_function_privilege('anon', 'app.run_schedule_triggers()', 'execute') as n, has_function_privilege('app_service', 'app.run_schedule_triggers()', 'execute') as s`,
    );
    expect(g).toEqual({ a: false, n: false, s: true });
    const [h] = await t.admin.execute<{ a: boolean }>(sql`select has_function_privilege('authenticated', 'app.schedule_slot(jsonb, text)', 'execute') as a`);
    expect(h!.a).toBe(false);
  });
});
