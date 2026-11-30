import { agencies, opportunities, withAnon, withService, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  connectEmailChannel,
  connectWhatsAppChannel,
  createAgency,
  createForm,
  createSubAccount,
  createWorkflow,
  getWorkflow,
  listContacts,
  listPipelineSummaries,
  listStages,
  listWorkflows,
  runDueWorkflows,
  saveWorkflow,
  setWorkflowStatus,
  submitForm,
  workflowProgress,
  type MailMessage,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<${mails.length}@t>` }) });
const waBodies: Record<string, unknown>[] = [];
const fetchFake = (async (url: string, init?: RequestInit) => {
  if (url.includes("fields=display_phone_number")) return Response.json({ display_phone_number: "+91 90000 11111" });
  waBodies.push(JSON.parse(String(init?.body)));
  return Response.json({ messages: [{ id: `wamid.${waBodies.length}` }] });
}) as unknown as typeof fetch;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  const scope = { agencyId, subAccountId, userId: owner };
  await as(owner, (tx) => connectEmailChannel(tx, scope, { address: "hi@smile.in", displayName: "Smile Dental", host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  await as(owner, (tx) => connectWhatsAppChannel(tx, scope, { phoneNumberId: "1234567890", accessToken: "EAAG".padEnd(40, "x"), appSecret: "secret_secret_123" }, fetchFake));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("automations", () => {
  it("form submitted → tag, email, wait, WhatsApp template, deal → completed", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const formId = await as(owner, (tx) => createForm(tx, scope, "Consultation"));
    const [pipeline] = await as(owner, (tx) => listPipelineSummaries(tx, subAccountId));
    const [stage] = await as(owner, (tx) => listStages(tx, subAccountId, pipeline!.id));
    const wfId = await as(owner, (tx) => createWorkflow(tx, scope, "New lead follow-up"));
    await expect(as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wfId, "active"))).rejects.toThrow("at least one step");
    await as(owner, (tx) =>
      saveWorkflow(tx, subAccountId, wfId, {
        name: "New lead follow-up",
        trigger: { type: "form_submitted", formId },
        steps: [
          { id: "a", type: "add_tag", tag: "new-lead" },
          { id: "b", type: "send_email", subject: "Thanks {{contact.first_name | there}}", body: "We'll call you soon from {{location.name}}." },
          { id: "c", type: "wait", amount: 1, unit: "days" },
          { id: "d", type: "send_whatsapp_template", template: "consult_reminder", language: "en", params: ["{{contact.first_name}}"] },
          { id: "e", type: "create_opportunity", pipelineId: pipeline!.id, stageId: stage!.id, title: "Consult: {{contact.name}}", value: 5000 },
        ],
      }),
    );
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wfId, "active"));

    await withAnon(t.admin, (tx) => submitForm(tx, formId, { f1: "Neha", f2: "neha@example.com", f3: "+91 98111 22233" }, {}));
    const first = await runDueWorkflows(run, { transport, fetch: fetchFake });
    expect(first).toMatchObject({ claimed: 1, waiting: 1 });
    expect(mails.at(-1)).toMatchObject({ to: "neha@example.com", subject: "Thanks Neha", text: "We'll call you soon from Smile Dental." });
    const { rows } = await as(owner, (tx) => listContacts(tx, subAccountId, { q: "neha" }));
    expect(rows[0]!.tags).toContain("new-lead");
    let progress = await as(owner, (tx) => workflowProgress(tx, wfId));
    expect(progress.perStep).toEqual({ 3: 1 }); // waiting before step 4
    expect(await runDueWorkflows(run, { transport, fetch: fetchFake })).toMatchObject({ claimed: 0 }); // still waiting

    await t.admin.update(workflowEnrollments).set({ nextRunAt: new Date(Date.now() - 1000) });
    expect(await runDueWorkflows(run, { transport, fetch: fetchFake })).toMatchObject({ claimed: 1, completed: 1 });
    expect(waBodies.at(-1)).toMatchObject({ type: "template", to: "919811122233", template: { name: "consult_reminder", components: [{ parameters: [{ text: "Neha" }] }] } });
    const [deal] = await t.admin.select().from(opportunities).where(eq(opportunities.contactId, rows[0]!.id));
    expect(deal).toMatchObject({ title: "Consult: Neha", value: "5000.00" });
    progress = await as(owner, (tx) => workflowProgress(tx, wfId));
    expect(progress.totals).toEqual({ completed: 1 });
    expect(progress.recent.map((r) => r.kind)).toEqual(["completed", "step", "step", "waiting", "step", "step", "enrolled"]);
    expect((await as(owner, (tx) => listWorkflows(tx, subAccountId)))[0]).toMatchObject({ active: 0, completed: 1 });
  });

  it("skips sends without contact details, and fails cleanly at the plan limit", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const wfId = await as(owner, (tx) => createWorkflow(tx, scope, "Tag follow-up"));
    await as(owner, (tx) =>
      saveWorkflow(tx, subAccountId, wfId, { name: "Tag follow-up", trigger: { type: "tag_added", tag: "hot" }, steps: [{ id: "a", type: "send_whatsapp", body: "Hi!" }, { id: "b", type: "send_email", subject: "Hi", body: "Hello" }] }),
    );
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wfId, "active"));
    const { createContact } = await import("../src");
    await as(owner, (tx) => createContact(tx, scope, { firstName: "No Phone", email: "np@example.com", tags: ["hot"] }));
    await t.admin.update(agencies).set({ plan: "free" }).where(eq(agencies.id, agencyId));
    const { usageEvents } = await import("@asr/db");
    await t.admin.insert(usageEvents).values({ agencyId, meter: "email", quantity: 1000 });
    expect(await runDueWorkflows(run, { transport, fetch: fetchFake })).toMatchObject({ claimed: 1, failed: 1 });
    const p = await as(owner, (tx) => workflowProgress(tx, wfId));
    expect(p.recent.map((r) => [r.kind, r.detail?.split(":")[0]])).toEqual([["failed", "Email"], ["skipped", "WhatsApp"], ["enrolled", "tag_added"]]);
    expect(p.recent[0]!.detail).toContain("limit");
    expect((await as(owner, (tx) => getWorkflow(tx, subAccountId, wfId)))!.steps).toHaveLength(2);
  });
});

describe("automation goals", () => {
  it("ends a run when the contact books (exit goal) and stops at a 'Stop if' step", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const { createCalendar, getCalendar, updateCalendar, getPublicCalendar, availableSlots, bookAppointment, createContact } = await import("../src");
    const calId = await as(owner, (tx) => createCalendar(tx, scope, "Consult"));
    const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calId)))!;
    const allDay = { start: "00:00", end: "23:30" };
    await as(owner, (tx) => updateCalendar(tx, subAccountId, calId, { ...cal, minNoticeMinutes: 0, weeklyHours: { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] } }));

    const wf = await as(owner, (tx) => createWorkflow(tx, scope, "Nurture until booked"));
    await as(owner, (tx) =>
      saveWorkflow(tx, subAccountId, wf, {
        name: "Nurture until booked",
        trigger: { type: "tag_added", tag: "nurture" },
        steps: [{ id: "a", type: "wait", amount: 1, unit: "days" }, { id: "b", type: "send_email", subject: "Still there?", body: "Book a call" }],
        exitOn: [{ type: "appointment_booked" }],
      }),
    );
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    const c = await as(owner, (tx) => createContact(tx, scope, { firstName: "Goal", email: "goal@example.com", tags: ["nurture"] }));
    await runDueWorkflows(run, { transport, fetch: fetchFake });
    expect((await as(owner, (tx) => workflowProgress(tx, wf))).totals).toEqual({ active: 1 });
    const pub = (await withAnon(t.admin, (tx) => getPublicCalendar(tx, calId)))!;
    const slot = [...availableSlots(pub, []).values()].flat()[2]!;
    await withAnon(t.admin, (tx) => bookAppointment(tx, calId, { startsAt: slot.toISOString(), name: "Goal", email: "goal@example.com", phone: "", notes: "" }));
    const p = await as(owner, (tx) => workflowProgress(tx, wf));
    expect(p.totals).toEqual({ completed: 1 });
    expect(p.recent[0]).toMatchObject({ kind: "goal", detail: "Goal reached: booked an appointment" });

    const wf2 = await as(owner, (tx) => createWorkflow(tx, scope, "Check tag"));
    await expect(as(owner, (tx) => saveWorkflow(tx, subAccountId, wf2, { name: "Check tag", trigger: { type: "tag_added", tag: "check" }, steps: [{ id: "a", type: "stop_if", condition: "has_tag", tag: "" }] }))).rejects.toThrow("Choose the tag");
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf2, { name: "Check tag", trigger: { type: "tag_added", tag: "check" }, steps: [{ id: "a", type: "stop_if", condition: "has_tag", tag: "vip" }, { id: "b", type: "add_tag", tag: "not-vip" }] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf2, "active"));
    const vip = await as(owner, (tx) => createContact(tx, scope, { firstName: "V", email: "v@example.com", tags: ["check", "VIP"] }));
    const reg = await as(owner, (tx) => createContact(tx, scope, { firstName: "R", email: "r@example.com", tags: ["check"] }));
    await runDueWorkflows(run, { transport, fetch: fetchFake });
    const { listContacts } = await import("../src");
    const tagsOf = async (email: string) => (await as(owner, (tx) => listContacts(tx, subAccountId, { q: email }))).rows[0]!.tags;
    expect(await tagsOf("v@example.com")).not.toContain("not-vip");
    expect(await tagsOf("r@example.com")).toContain("not-vip");
    void c; void vip; void reg;
  });
});
