import { customValues, studioItems, withAnon, withService, withUser, workflowEnrollments, workflows, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  availableSlots,
  bookAppointment,
  buyerDays,
  connectEmailChannel,
  createAgency,
  createCalendar,
  createNurtureAutomations,
  createSubAccount,
  getCalendar,
  getPublicCalendar,
  getWorkflow,
  nurtureWorkflows,
  runDueWorkflows,
  setWorkflowStatus,
  updateCalendar,
  workflowInput,
  type MailMessage,
  type NurtureSequences,
  type TransportFactory,
  type WorkflowStep,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const mail = (label: string, i: number) => ({
  label: `${label} ${i + 1}`,
  timing: `Day ${i}`,
  subject: `${label} subject ${i + 1}`,
  preheader: `${label} preview ${i + 1}`,
  body: `Hi {{contact.first_name}},\n\n${label} body ${i + 1}.\n\nJoin here: {{custom_values.community_link}}\n\nAnanya`,
});
const fixture: NurtureSequences = {
  recovery: Array.from({ length: 15 }, (_, i) => mail("Recovery", i)),
  buyer: Array.from({ length: 20 }, (_, i) => mail("Buyer", i)),
  unlock: { emails: Array.from({ length: 4 }, (_, i) => mail("Unlock", i)), whatsapp: { label: "U1", timing: "Day 0", text: "Hi {{contact.first_name}}, you unlocked a free call: {{custom_values.assessment_booking_link}}" } },
  callBooking: ["Booked", "Tomorrow", "In an hour", "In 5 minutes"].map((label) => ({
    label,
    timing: label,
    email: { label, timing: label, subject: `${label}, {{first_name}}`, preheader: "", body: `Hi {{first_name}},\n\nWhen: {{date_time}}\nJoin here: {{meeting_link}}\n\nAnanya` },
    whatsapp: `${label}: {{date_time}} {{meeting_link}}`,
  })),
  community: { welcome: "Welcome!", weeks: [] },
};

const days = (steps: WorkflowStep[]) => steps.filter((s) => s.type === "wait" && s.unit === "days").reduce((n, s) => n + (s.type === "wait" ? s.amount : 0), 0);
const emails = (steps: WorkflowStep[]) => steps.filter((s): s is Extract<WorkflowStep, { type: "send_email" }> => s.type === "send_email");

describe("nurture sequences → draft automations (builder)", () => {
  const drafts = nurtureWorkflows(fixture, { formIds: ["f1"], productId: "p1", courseId: "c1", unlockModule: 2, calendarId: "cal1" }, "Smile Bright");
  const by = Object.fromEntries(drafts.map((d) => [d.flow, d]));

  it("makes four valid workflows with triggers, waits and exit goals", () => {
    expect(drafts.map((d) => d.flow)).toEqual(["recovery", "buyer", "unlock", "call_booking"]);
    expect(drafts[0]!.name).toBe("Smile Bright: Recovery emails");
    for (const d of drafts) expect(() => workflowInput.parse({ name: d.name, trigger: d.trigger, steps: d.steps, exitOn: d.exitOn })).not.toThrow();
    expect(by.recovery!.trigger).toMatchObject({ type: "form_submitted", formIds: ["f1"] });
    expect(by.recovery!.exitOn).toEqual([{ type: "order_paid" }]);
    expect(by.buyer!.trigger).toMatchObject({ type: "order_paid", productIds: ["p1"] });
    expect(by.unlock!.trigger).toEqual({ type: "module_completed", courseId: "c1", moduleNumber: 2 });
    expect(by.unlock!.exitOn).toEqual([{ type: "appointment_booked" }]);
    expect(by.call_booking!.trigger).toMatchObject({ type: "appointment_booked", calendarIds: ["cal1"] });
  });

  it("follows the skill's schedule", () => {
    const r = by.recovery!.steps;
    expect(r[0]).toMatchObject({ type: "wait", amount: 2, unit: "hours" });
    expect(emails(r)).toHaveLength(15);
    expect(days(r)).toBe(42); // Day 0, 3 … 42
    expect(emails(by.buyer!.steps)).toHaveLength(20);
    expect(by.buyer!.steps[0]).toMatchObject({ type: "wait", amount: 1, unit: "days" });
    expect(days(by.buyer!.steps)).toBe(45);
    expect(buyerDays(22).slice(-3)).toEqual([45, 48, 51]);
    const u = by.unlock!.steps.map((s) => s.type);
    expect(u).toEqual(["send_email", "send_whatsapp", "wait", "send_email", "wait", "send_email", "wait", "send_email"]);
    const c = by.call_booking!.steps;
    expect(c.filter((s) => s.type === "wait_event").map((s) => (s.type === "wait_event" ? [s.amount, s.unit, s.source, s.ref, s.ifPassed] : null))).toEqual([
      [24, "hours", "appointment", "cal1", "skip_messages"],
      [1, "hours", "appointment", "cal1", "skip_messages"],
      [5, "minutes", "appointment", "cal1", "skip_messages"],
    ]);
    expect(c.filter((s) => s.type === "send_whatsapp")).toHaveLength(4);
  });

  it("keeps the preview line, greets with a fallback and uses {{appointment.*}} in call-booking copy", () => {
    const first = emails(by.recovery!.steps)[0]!;
    expect(first.design?.preheader).toBe("Recovery preview 1");
    expect(first.body.startsWith("Hi {{contact.first_name | there}},")).toBe(true);
    expect(first.design && "blocks" in first.design ? first.design.blocks.length : 0).toBe(4); // one text block per paragraph
    const booked = emails(by.call_booking!.steps)[0]!;
    expect(booked.body).toContain("When: {{appointment.start_time}}");
    expect(booked.body).toContain("Join here: {{appointment.meeting_location}}");
    expect(booked.subject).toBe("Booked, {{contact.first_name}}");
    const wa = by.call_booking!.steps.find((s) => s.type === "send_whatsapp");
    expect(wa).toMatchObject({ channel: "qr", body: "Booked: {{appointment.start_time}} {{appointment.meeting_location}}" });
  });

  it("only the picked sequences, and WhatsApp can be left out", () => {
    const d = nurtureWorkflows(fixture, { flows: ["unlock"], whatsapp: "off" });
    expect(d.map((x) => x.flow)).toEqual(["unlock"]);
    expect(d[0]!.steps.some((s) => s.type === "send_whatsapp")).toBe(false);
    expect(d[0]!.trigger).toEqual({ type: "module_completed", courseId: null, moduleNumber: 3 });
  });
});

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<${mails.length}@t>` }) });

describe("nurture sequences → draft automations (database)", () => {
  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
    await as(owner, (tx) => connectEmailChannel(tx, { agencyId, subAccountId, userId: owner }, { address: "hi@smile.in", displayName: "Smile", host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("creates draft workflows and the missing link custom values (once), and appointment fields fill in", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const [item] = await t.admin
      .insert(studioItems)
      .values({ agencyId, subAccountId, itemType: "nurture_sequence", title: "Nurture sequences: Smile Bright", content: { blocks: [] }, data: fixture, createdBy: owner })
      .returning({ id: studioItems.id });
    const [other] = await t.admin.insert(studioItems).values({ agencyId, subAccountId, itemType: "sales_page_copy", title: "Copy", content: { blocks: [] }, createdBy: owner }).returning({ id: studioItems.id });
    await expect(as(owner, (tx) => createNurtureAutomations(tx, scope, other!.id, {}))).rejects.toThrow(/isn't a nurture/);
    const stranger = await t.createUser("stranger@example.com");
    await expect(as(stranger, (tx) => createNurtureAutomations(tx, { ...scope, userId: stranger }, item!.id, {}))).rejects.toThrow(/not found/);

    const calendarId = await as(owner, (tx) => createCalendar(tx, scope, "Assessment call"));
    const allDay = { start: "00:00", end: "23:30" };
    const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
    await as(owner, (tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, location: "Zoom: https://zoom.us/j/123", minNoticeMinutes: 0, weeklyHours: { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] } }));

    const r = await as(owner, (tx) => createNurtureAutomations(tx, scope, item!.id, { calendarId, unlockModule: 3 }));
    expect(r.workflows.map((w) => [w.flow, w.name])).toEqual([
      ["recovery", "Smile Bright: Recovery emails"],
      ["buyer", "Smile Bright: Buyer emails"],
      ["unlock", "Smile Bright: Assessment unlock"],
      ["call_booking", "Smile Bright: Call booking"],
    ]);
    const rows = await t.admin.select({ status: workflows.status }).from(workflows).where(eq(workflows.subAccountId, subAccountId));
    expect(rows.every((w) => w.status === "draft")).toBe(true);
    expect(r.createdValues.sort()).toEqual(["assessment_booking_link", "community_link", "landing_page", "weekly_call", "whatsapp_link"]);
    const again = await as(owner, (tx) => createNurtureAutomations(tx, scope, item!.id, { flows: ["buyer"] }));
    expect(again.createdValues).toEqual([]);
    expect(await t.admin.select().from(customValues).where(and(eq(customValues.subAccountId, subAccountId), eq(customValues.key, "landing_page")))).toHaveLength(1);

    // Turn the call-booking draft on and book: the confirmation shows the appointment's time and location.
    const callFlow = r.workflows.find((w) => w.flow === "call_booking")!.id;
    expect((await as(owner, (tx) => getWorkflow(tx, subAccountId, callFlow)))!.trigger).toMatchObject({ type: "appointment_booked", calendarIds: [calendarId] });
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, callFlow, "active"));
    const slots = [...availableSlots((await withAnon(t.admin, (tx) => getPublicCalendar(tx, calendarId)))!, []).values()].flat();
    const slot = slots.find((s) => s.getTime() > Date.now() + 3 * 86_400_000)!;
    await withAnon(t.admin, (tx) => bookAppointment(tx, calendarId, { startsAt: slot.toISOString(), name: "Asha Rao", email: "asha@example.com", phone: "", notes: "" }, []));
    expect(await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, callFlow))).toHaveLength(1);
    await runDueWorkflows(run, { transport });
    const sent = mails.find((m) => String(m.subject).startsWith("Booked"))!;
    expect(sent.subject).toBe("Booked, Asha");
    const text = String(sent.text);
    expect(text).toMatch(/When: \w{3}, \d{1,2} \w{3} \d{4}, \d{1,2}:\d{2} (am|pm) \(Asia\/Kolkata\)/);
    expect(text).toContain("Join here: Zoom: https://zoom.us/j/123");
    // The next step waits until 24 hours before the call.
    const [enr] = await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, callFlow));
    expect(Math.abs(enr!.nextRunAt!.getTime() - (slot.getTime() - 86_400_000))).toBeLessThan(10_000);
  });
});
