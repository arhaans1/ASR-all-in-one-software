import { appointments, contacts, withService, withUser, workflowEnrollments, workflowEvents, type UserTx } from "@asr/db";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createCalendar, createContact, createCustomField, createSubAccount, createWorkflow, runDueWorkflows, saveWorkflow, setWorkflowStatus, workflowInput, type WorkflowStep, type WorkflowTrigger } from "../src";
import { formatValue, parseDate } from "../src/formatter";

// Automation steps "Update appointment status" and "Formatter" (0333).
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

async function workflow(name: string, trigger: WorkflowTrigger, steps: WorkflowStep[]) {
  const wf = await as((tx) => createWorkflow(tx, scope(), name));
  await as((tx) => saveWorkflow(tx, subAccountId, wf, { name, trigger, steps }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
  return wf;
}
async function runSteps(name: string, steps: WorkflowStep[], contactId: string) {
  const wf = await workflow(name, { type: "tag_added", tag: "never" }, steps);
  await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${contactId})`);
  await runDueWorkflows(run);
  return wf;
}
const details = async (wf: string) =>
  (await t.admin.select().from(workflowEvents).where(eq(workflowEvents.workflowId, wf)).orderBy(asc(workflowEvents.createdAt)))
    .filter((e) => e.kind !== "enrolled" && e.kind !== "completed")
    .map((e) => [e.kind, e.detail]);

let n = 0;
async function contact() {
  return (await as((tx) => createContact(tx, scope(), { firstName: `P${++n}`, email: `p${n}@example.com` }))).id;
}
/** A booked appointment starting `hours` from now (negative: in the past). */
async function appointment(calendarId: string, contactId: string, hours: number) {
  const [a] = await t.admin
    .insert(appointments)
    .values({ agencyId, subAccountId, calendarId, contactId, startsAt: new Date(Date.now() + hours * 3_600_000), endsAt: new Date(Date.now() + hours * 3_600_000 + 1_800_000), status: "booked" })
    .returning({ id: appointments.id });
  return a!.id;
}
const status = async (id: string) => (await t.admin.select({ s: appointments.status }).from(appointments).where(eq(appointments.id, id)))[0]!.s;

describe("Update appointment status step", () => {
  it("marks the latest started appointment no-show / showed, cancels the next one, narrowed to calendars", async () => {
    const calA = await as((tx) => createCalendar(tx, scope(), "Strategy call"));
    const calB = await as((tx) => createCalendar(tx, scope(), "Other"));
    const noShowListener = await workflow("No-show listener", { type: "appointment_no_show", calendarId: null }, [{ id: "w", type: "wait", amount: 1, unit: "days" }]);
    const cancelListener = await workflow("Cancel listener", { type: "appointment_cancelled", calendarId: null }, [{ id: "w", type: "wait", amount: 1, unit: "days" }]);

    const c = await contact();
    const oldA = await appointment(calA, c, -50);
    const pastA = await appointment(calA, c, -3);
    const pastB = await appointment(calB, c, -1); // more recent, but another calendar
    const soonA = await appointment(calA, c, 24);
    const laterA = await appointment(calA, c, 48);

    const wf = await runSteps("Mark no-show", [{ id: "u", type: "update_appointment", status: "no_show", calendarIds: [calA] }], c);
    expect(await details(wf)).toEqual([["step", "Mark their appointment no-show: done"]]);
    expect([await status(oldA), await status(pastA), await status(pastB), await status(soonA)]).toEqual(["booked", "no_show", "booked", "booked"]);
    const listened = await t.admin.select({ c: workflowEnrollments.contactId }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, noShowListener));
    expect(listened.map((r) => r.c)).toEqual([c]); // like a change by the team

    // Any calendar: the latest started is on B.
    await runSteps("Mark showed", [{ id: "u", type: "update_appointment", status: "completed", calendarIds: [] }], c);
    expect(await status(pastB)).toBe("completed");

    // Cancel: the next upcoming one only.
    await runSteps("Cancel", [{ id: "u", type: "update_appointment", status: "cancelled", calendarIds: [] }], c);
    expect([await status(soonA), await status(laterA)]).toEqual(["cancelled", "booked"]);
    expect((await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, cancelListener))).length).toBe(1);

    // Someone with no appointments: skipped, and the run carries on.
    const other = await contact();
    const none = await runSteps("Nothing to mark", [{ id: "u", type: "update_appointment", status: "no_show", calendarIds: [] }, { id: "n", type: "add_note", body: "after" }], other);
    expect(await details(none)).toEqual([
      ["skipped", "Mark their appointment no-show: no booked appointment that has started (last 30 days)"],
      ["step", "Add note: after"],
    ]);
  });

  it("follows an appointment trigger's calendars when the step names none", async () => {
    const calA = await as((tx) => createCalendar(tx, scope(), "Demo"));
    const calB = await as((tx) => createCalendar(tx, scope(), "Support"));
    const c = await contact();
    const a = await appointment(calA, c, -2);
    const b = await appointment(calB, c, -1);
    const wf = await workflow("Booked on A", { type: "appointment_booked", calendarId: calA, calendarIds: [calA] }, [{ id: "u", type: "update_appointment", status: "no_show", calendarIds: [] }]);
    await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${c})`);
    await runDueWorkflows(run);
    expect([await status(a), await status(b)]).toEqual(["no_show", "booked"]);
  });

  it("checks its settings, and only the runner can call the function", async () => {
    const base = { name: "x", trigger: { type: "contact_created" } };
    expect(workflowInput.parse({ ...base, steps: [{ id: "u", type: "update_appointment" }] }).steps[0]).toMatchObject({ status: "completed", calendarIds: [] });
    expect(workflowInput.safeParse({ ...base, steps: [{ id: "u", type: "update_appointment", status: "booked" }] }).success).toBe(false);
    const [g] = await t.admin.execute<{ a: boolean; b: boolean; s: boolean; f: boolean }>(
      sql`select has_function_privilege('authenticated', 'app.workflow_set_appointment_status(uuid, text[], text)', 'execute') as a,
                 has_function_privilege('authenticated', 'app.workflow_formatter(uuid, text)', 'execute') as b,
                 has_function_privilege('app_service', 'app.workflow_set_appointment_status(uuid, text[], text)', 'execute') as s,
                 has_function_privilege('app_service', 'app.workflow_formatter(uuid, text)', 'execute') as f`,
    );
    expect(g).toEqual({ a: false, b: false, s: true, f: true });
  });
});

describe("Formatter", () => {
  it("formats text", () => {
    expect(formatValue("upper", "asha rao", "", "")).toEqual({ value: "ASHA RAO" });
    expect(formatValue("lower", "Asha RAO", "", "")).toEqual({ value: "asha rao" });
    expect(formatValue("title", "aSHA o'brien-rao", "", "")).toEqual({ value: "Asha O'Brien-Rao" });
    expect(formatValue("trim", "  a   b \n c ", "", "")).toEqual({ value: "a b c" });
    expect(formatValue("first_word", "  Asha Rao", "", "")).toEqual({ value: "Asha" });
    expect(formatValue("replace", "+91 98765 43210", " ", "")).toEqual({ value: "+919876543210" });
    expect(formatValue("replace", "x", "", "y")).toEqual({ error: "say what to find" });
    expect(formatValue("truncate", "Hello world", "5", "")).toEqual({ value: "Hello" });
  });

  it("formats numbers the Indian way", () => {
    expect(formatValue("number_format", "1234567.891", "2", "")).toEqual({ value: "12,34,567.89" });
    expect(formatValue("number_format", "₹1,999", "", "")).toEqual({ value: "1,999" });
    expect(formatValue("currency", "1999", "", "")).toEqual({ value: "₹1,999.00" });
    expect(formatValue("round", "4.567", "1", "")).toEqual({ value: "4.6" });
    expect(formatValue("round", "abc", "", "")).toEqual({ error: "“abc” isn't a number" });
  });

  it("reads and formats dates, and adds days, weeks and months", () => {
    expect(parseDate("04/12/2026", "Asia/Kolkata")).toBe("2026-12-04"); // day first
    expect(parseDate("4 Dec 2026", "Asia/Kolkata")).toBe("2026-12-04");
    expect(parseDate("2026-12-03T20:00:00Z", "Asia/Kolkata")).toBe("2026-12-04"); // 1:30 am in India
    expect(parseDate("31/02/2026", "Asia/Kolkata")).toBeNull();
    expect(formatValue("date_format", "2026-12-04", "d MMM yyyy", "")).toEqual({ value: "4 Dec 2026" });
    expect(formatValue("date_format", "2026-12-04", "EEEE, d MMMM", "")).toEqual({ value: "Friday, 4 December" });
    expect(formatValue("date_format", "2026-12-04", "dd/MM/yyyy", "")).toEqual({ value: "04/12/2026" });
    expect(formatValue("date_add", "2026-01-31", "1", "months")).toEqual({ value: "2026-02-28" });
    expect(formatValue("date_add", "2026-12-04", "-1", "weeks")).toEqual({ value: "2026-11-27" });
    expect(formatValue("date_add", "soon", "1", "days")).toEqual({ error: "“soon” isn't a date" });
  });

  it("keeps {{formatter.result}} across waits and saves to a field", async () => {
    await as((tx) => createCustomField(tx, scope(), { label: "Renewal date", type: "date" }));
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "rAVI kumar", email: "ravi-fmt@example.com" }))).id;
    const wf = await runSteps(
      "Formatter",
      [
        { id: "f1", type: "formatter", action: "date_add", input: "04/12/2026", option: "1", option2: "months", field: "renewal_date" },
        { id: "f2", type: "formatter", action: "title", input: "{{contact.first_name}}", option: "", option2: "", field: "first_name" },
        { id: "w", type: "wait", amount: 1, unit: "minutes" },
        { id: "n", type: "add_note", body: "{{formatter.result}} renews {{contact.renewal_date}}" },
        { id: "bad", type: "formatter", action: "round", input: "{{contact.email}}", option: "", option2: "", field: "" },
      ],
      c,
    );
    await t.admin.execute(sql`update workflow_enrollments set next_run_at = now() where workflow_id = ${wf}`);
    await runDueWorkflows(run);
    const [contactRow] = await t.admin.select({ first: contacts.firstName, custom: contacts.customFields }).from(contacts).where(eq(contacts.id, c));
    expect(contactRow!.first).toBe("Ravi Kumar");
    expect(contactRow!.custom).toMatchObject({ renewal_date: "2027-01-04" });
    const [note] = await t.admin.execute<{ body: string }>(sql`select body from contact_notes where contact_id = ${c}`);
    expect(note!.body).toMatch(/^Ravi Kumar renews /);
    const d = await details(wf);
    expect(d[0]).toEqual(["step", "Formatter (Date: add 1 months) → renewal_date: “2027-01-04”"]);
    expect(d.at(-1)).toEqual(["skipped", "Formatter (Number: round): “ravi-fmt@example.com” isn't a number"]);
  });
});
