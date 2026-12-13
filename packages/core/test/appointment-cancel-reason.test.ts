import { appointments, contactNotes, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  appointmentMergeFields,
  cancelReason,
  createAgency,
  createCalendar,
  createContact,
  createSubAccount,
  createWorkflow,
  listAppointments,
  runDueWorkflows,
  saveWorkflow,
  setAppointmentStatus,
  setWorkflowStatus,
} from "../src";

// Cancel reasons (0971/0972): saved with a cancellation, cleared when booked again, and {{appointment.cancel_reason}}
// in "Appointment cancelled" automations.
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

async function booking(calendarId: string, contactId: string, hours: number) {
  const startsAt = new Date(Date.now() + hours * 3_600_000);
  const [a] = await t.admin
    .insert(appointments)
    .values({ agencyId, subAccountId, calendarId, contactId, startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), status: "booked" })
    .returning({ id: appointments.id });
  return a!.id;
}
const reason = async (id: string) => (await t.admin.select({ r: appointments.cancelReason }).from(appointments).where(eq(appointments.id, id)))[0]!.r;

describe("cancel reasons", () => {
  it("are trimmed and capped", () => {
    expect(cancelReason("  ok  ")).toBe("ok");
    expect(cancelReason("   ")).toBeNull();
    expect(cancelReason(null)).toBeNull();
    expect(cancelReason("x".repeat(600))).toHaveLength(500);
    expect(appointmentMergeFields({ starts_at: new Date().toISOString(), timezone: "Asia/Kolkata", calendar: "Demo", location: null, meeting_url: null, host_name: null, cancel_reason: "Busy" }).cancel_reason).toBe("Busy");
  });

  it("the team's cancel saves one, booking again clears it, and the list shows it", async () => {
    const cal = await as((tx) => createCalendar(tx, scope(), "Strategy call"));
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com" }))).id;
    const id = await booking(cal, c, 24);
    await as((tx) => setAppointmentStatus(tx, subAccountId, id, "cancelled", "  Double booked  "));
    expect(await reason(id)).toBe("Double booked");
    const [row] = await as((tx) => listAppointments(tx, subAccountId, { contactId: c, from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 7 * 86_400_000) }));
    expect(row).toMatchObject({ status: "cancelled", cancelReason: "Double booked" });
    await as((tx) => setAppointmentStatus(tx, subAccountId, id, "booked"));
    expect(await reason(id)).toBeNull();
    await as((tx) => setAppointmentStatus(tx, subAccountId, id, "cancelled"));
    expect(await reason(id)).toBeNull();
  });

  it("fill {{appointment.cancel_reason}} for the appointment that fired an \"Appointment cancelled\" automation", async () => {
    const cal = await as((tx) => createCalendar(tx, scope(), "Discovery call"));
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Ravi", email: "ravi@example.com" }))).id;
    const wf = await as((tx) => createWorkflow(tx, scope(), "On cancel"));
    await as((tx) =>
      saveWorkflow(tx, subAccountId, wf, {
        name: "On cancel",
        trigger: { type: "appointment_cancelled", calendarId: cal, calendarIds: [cal] },
        steps: [{ id: "n", type: "add_note", body: "{{appointment.calendar_name}} cancelled: {{appointment.cancel_reason | no reason}}" }],
      }),
    );
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    await booking(cal, c, 72); // another booking stays booked: not the one the run is about
    const id = await booking(cal, c, 48);
    await as((tx) => setAppointmentStatus(tx, subAccountId, id, "cancelled", "Found another coach"));
    await runDueWorkflows(run);
    const notes = await t.admin.select({ body: contactNotes.body }).from(contactNotes).where(eq(contactNotes.contactId, c));
    expect(notes.map((n) => n.body)).toContain("Discovery call cancelled: Found another coach");
  });
});
