import { courseEnrollments, courseLessons, courseModules, courses, lessonProgress, withAnon, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  availableSlots,
  bookAppointment,
  createAgency,
  createCalendar,
  createContact,
  createSubAccount,
  createWorkflow,
  getCalendar,
  getPublicCalendar,
  rescheduleAppointment,
  saveWorkflow,
  setAppointmentStatus,
  setWorkflowStatus,
  updateCalendar,
  type WorkflowTrigger,
} from "../src";

/** Automation triggers from events: appointment no-show / completed, course module completed. */
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);

async function workflow(name: string, trigger: WorkflowTrigger) {
  const id = await as(owner, (tx) => createWorkflow(tx, { agencyId, subAccountId, userId: owner }, name));
  await as(owner, (tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps: [{ id: "a", type: "send_email", subject: "Hi", body: "Hello" }] }));
  await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
  return id;
}
const enrolled = async (workflowId: string, contactId?: string) =>
  (await t.admin.select().from(workflowEnrollments).where(and(eq(workflowEnrollments.workflowId, workflowId), ...(contactId ? [eq(workflowEnrollments.contactId, contactId)] : [])))).length;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("event triggers", () => {
  it("marking an appointment no-show or completed starts the matching workflows (per calendar or any)", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const calA = await as(owner, (tx) => createCalendar(tx, scope, "Strategy call"));
    const calB = await as(owner, (tx) => createCalendar(tx, scope, "Other"));
    const allDay = { start: "00:00", end: "23:30" };
    const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calA)))!;
    await as(owner, (tx) => updateCalendar(tx, subAccountId, calA, { ...cal, minNoticeMinutes: 0, weeklyHours: { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] } }));
    const noShowA = await workflow("No-show on A", { type: "appointment_no_show", calendarId: calA });
    const noShowB = await workflow("No-show on B", { type: "appointment_no_show", calendarId: calB });
    const doneAny = await workflow("Call done, any", { type: "appointment_completed", calendarId: null });

    const slots = [...availableSlots((await visitor((tx) => getPublicCalendar(tx, calA)))!, []).values()].flat();
    const first = await visitor((tx) => bookAppointment(tx, calA, { startsAt: slots[3]!.toISOString(), name: "Asha", email: "asha@example.com", phone: "", notes: "" }, []));
    const second = await visitor((tx) => bookAppointment(tx, calA, { startsAt: slots[9]!.toISOString(), name: "Ravi", email: "ravi@example.com", phone: "", notes: "" }, []));
    expect(await enrolled(noShowA)).toBe(0);

    await as(owner, (tx) => setAppointmentStatus(tx, subAccountId, first.appointmentId, "no_show"));
    expect(await enrolled(noShowA)).toBe(1);
    expect(await enrolled(noShowB)).toBe(0); // another calendar's workflow
    expect(await enrolled(doneAny)).toBe(0);

    await as(owner, (tx) => setAppointmentStatus(tx, subAccountId, second.appointmentId, "completed"));
    expect(await enrolled(doneAny)).toBe(1);
    expect(await enrolled(noShowA)).toBe(1);
  });

  it("cancelling or moving a booked appointment starts \"cancelled\" / \"rescheduled\" workflows; a lapsed unpaid hold doesn't", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const calId = await as(owner, (tx) => createCalendar(tx, scope, "Consult"));
    const other = await as(owner, (tx) => createCalendar(tx, scope, "Elsewhere"));
    const allDay = { start: "00:00", end: "23:30" };
    const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calId)))!;
    await as(owner, (tx) => updateCalendar(tx, subAccountId, calId, { ...cal, minNoticeMinutes: 0, weeklyHours: { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] } }));
    const cancelled = await workflow("Cancelled", { type: "appointment_cancelled", calendarId: calId });
    const cancelledElsewhere = await workflow("Cancelled elsewhere", { type: "appointment_cancelled", calendarId: other });
    const moved = await workflow("Moved", { type: "appointment_rescheduled", calendarId: null });

    const slots = [...availableSlots((await visitor((tx) => getPublicCalendar(tx, calId)))!, []).values()].flat();
    const a = await visitor((tx) => bookAppointment(tx, calId, { startsAt: slots[4]!.toISOString(), name: "Kiran", email: "kiran@example.com", phone: "", notes: "" }, []));
    const b = await visitor((tx) => bookAppointment(tx, calId, { startsAt: slots[10]!.toISOString(), name: "Leela", email: "leela@example.com", phone: "", notes: "" }, []));
    await as(owner, (tx) => rescheduleAppointment(tx, { subAccountId, userId: owner }, a.appointmentId, slots[6]!));
    expect(await enrolled(moved)).toBe(1);
    expect(await enrolled(cancelled)).toBe(0);

    await as(owner, (tx) => setAppointmentStatus(tx, subAccountId, b.appointmentId, "cancelled"));
    expect(await enrolled(cancelled)).toBe(1);
    expect(await enrolled(cancelledElsewhere)).toBe(0);
    expect(await enrolled(moved)).toBe(1); // a status change isn't a move

    // An unpaid hold that lapses (pending_payment → cancelled) isn't a cancelled appointment.
    const c = await visitor((tx) => bookAppointment(tx, calId, { startsAt: slots[14]!.toISOString(), name: "Mohan", email: "mohan@example.com", phone: "", notes: "" }, []));
    await t.admin.execute(`update appointments set status = 'pending_payment' where id = '${c.appointmentId}'` as never);
    await t.admin.execute(`update appointments set status = 'cancelled' where id = '${c.appointmentId}'` as never);
    expect(await enrolled(cancelled)).toBe(1);
  });

  it("finishing the last lesson of a module starts \"module N completed\" workflows (that module, that course or any)", async () => {
    const contactId = (await as(owner, (tx) => createContact(tx, { agencyId, subAccountId, userId: owner }, { firstName: "Meera", email: "meera@example.com" }))).id;
    const base = { agencyId, subAccountId };
    const [course] = await t.admin.insert(courses).values({ ...base, title: "Smile Course" }).returning();
    const [other] = await t.admin.insert(courses).values({ ...base, title: "Another" }).returning();
    // Positions out of insert order: module numbers follow position.
    const [m2] = await t.admin.insert(courseModules).values({ ...base, courseId: course!.id, title: "Two", position: 2 }).returning();
    const [m1] = await t.admin.insert(courseModules).values({ ...base, courseId: course!.id, title: "One", position: 1 }).returning();
    const lessons = await t.admin
      .insert(courseLessons)
      .values([
        { ...base, courseId: course!.id, moduleId: m1!.id, title: "1a", position: 1 },
        { ...base, courseId: course!.id, moduleId: m2!.id, title: "2a", position: 1 },
        { ...base, courseId: course!.id, moduleId: m2!.id, title: "2b", position: 2 },
      ] as never)
      .returning();
    const [enrollment] = await t.admin.insert(courseEnrollments).values({ ...base, courseId: course!.id, contactId }).returning();

    const module2 = await workflow("Module 2 done", { type: "module_completed", courseId: course!.id, moduleNumber: 2 });
    const module1Any = await workflow("Module 1 of any course", { type: "module_completed", courseId: null, moduleNumber: 1 });
    const otherCourse = await workflow("Other course", { type: "module_completed", courseId: other!.id, moduleNumber: null });
    const anyModule = await workflow("Any module", { type: "module_completed", courseId: null, moduleNumber: null });
    const courseDone = await workflow("Course done", { type: "course_completed", courseId: course!.id });
    const otherCourseDone = await workflow("Other course done", { type: "course_completed", courseId: other!.id });
    const anyCourseDone = await workflow("Any course done", { type: "course_completed", courseId: null });
    const done = (title: string) => t.admin.insert(lessonProgress).values({ ...base, enrollmentId: enrollment!.id, lessonId: lessons.find((l) => l.title === title)!.id } as never);

    await done("2a"); // module 2 not finished yet
    expect(await enrolled(module2, contactId)).toBe(0);
    expect(await enrolled(anyModule, contactId)).toBe(0);
    await done("1a"); // module 1 (position 1) finished
    expect(await enrolled(module1Any, contactId)).toBe(1);
    expect(await enrolled(module2, contactId)).toBe(0);
    expect(await enrolled(anyModule, contactId)).toBe(1);
    expect(await enrolled(anyCourseDone, contactId)).toBe(0); // the course isn't finished yet
    await done("2b"); // module 2 finished, and with it the course
    expect(await enrolled(module2, contactId)).toBe(1);
    expect(await enrolled(otherCourse, contactId)).toBe(0);
    expect([await enrolled(courseDone, contactId), await enrolled(anyCourseDone, contactId), await enrolled(otherCourseDone, contactId)]).toEqual([1, 1, 0]);
  });
});
