import { agencies, contacts, opportunities, orders, withAnon, withService, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { leadChecksOff } from "./lead-checks-off";
import {
  connectEmailChannel,
  connectWhatsAppChannel,
  createAgency,
  createForm,
  createSubAccount,
  createWhatsAppQrChannel,
  createWorkflow,
  getConversation,
  listConversations,
  getWorkflow,
  listContacts,
  listPipelineSummaries,
  listStages,
  listWorkflows,
  runDueWorkflows,
  saveWorkflow,
  setWorkflowStatus,
  stepSchema,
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

    await leadChecksOff(t.admin);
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

  it("skips sends without contact details; email through the own mailbox is not limited", async () => {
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
    expect(await runDueWorkflows(run, { transport, fetch: fetchFake })).toMatchObject({ claimed: 1, failed: 0 });
    const p = await as(owner, (tx) => workflowProgress(tx, wfId));
    // Mail through the account's own server isn't counted against the plan; built-in email is checked at send time.
    expect(p.recent.map((r) => [r.kind, r.detail?.split(":")[0]])).toEqual([["completed", "Finished the workflow"], ["step", "Email"], ["skipped", "WhatsApp"], ["enrolled", "tag_added"]]);
    expect((await as(owner, (tx) => getWorkflow(tx, subAccountId, wfId)))!.steps).toHaveLength(2);
  });
});

describe("automation goals", () => {
  it("a \"stop when they pay\" goal (W1 reminders) skips someone who already paid and registers again", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const formId = await as(owner, (tx) => createForm(tx, scope, "Register to watch"));
    const wf = await as(owner, (tx) => createWorkflow(tx, scope, "W1 Registered, payment not finished"));
    await as(owner, (tx) =>
      saveWorkflow(tx, subAccountId, wf, {
        name: "W1 Registered, payment not finished",
        trigger: { type: "form_submitted", formId },
        steps: [{ id: "a", type: "add_tag", tag: "registered" }, { id: "b", type: "send_email", subject: "Your video isn't unlocked yet", body: "Finish your payment" }, { id: "c", type: "wait", amount: 1, unit: "hours" }, { id: "d", type: "send_email", subject: "Still want to watch?", body: "Finish your payment" }],
        exitOn: [{ type: "order_paid" }],
      }),
    );
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    await leadChecksOff(t.admin);
    // The buyer paid earlier (the test phone), then fills in the registration form again.
    const [buyer] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Buyer", email: "buyer@example.com", phone: "+919833778712" }).returning({ id: contacts.id });
    await t.admin.insert(orders).values({ id: randomUUID(), agencyId, subAccountId, productName: "Video access", contactId: buyer!.id, amount: 9900, currency: "INR", provider: "razorpay", providerRef: "order_w1_buyer", status: "paid", paidAt: new Date(), customer: {} });
    await withAnon(t.admin, (tx) => submitForm(tx, formId, { f1: "Buyer", f2: "buyer@example.com", f3: "+91 98337 78712" }, {}));
    // Someone who hasn't paid registers too.
    await withAnon(t.admin, (tx) => submitForm(tx, formId, { f1: "Lead", f2: "lead-w1@example.com", f3: "+91 98111 00077" }, {}));
    const before = mails.length;
    await runDueWorkflows(run, { transport, fetch: fetchFake });
    const sent = mails.slice(before).filter((m) => m.subject === "Your video isn't unlocked yet").map((m) => m.to);
    expect(sent).toEqual(["lead-w1@example.com"]);
    const [buyerRun] = await t.admin.select().from(workflowEnrollments).where(sql`${workflowEnrollments.workflowId} = ${wf} and ${workflowEnrollments.contactId} = ${buyer!.id}`);
    expect(buyerRun).toMatchObject({ status: "completed", currentStep: 0 });
    const p = await as(owner, (tx) => workflowProgress(tx, wf));
    expect(p.totals).toEqual({ active: 1, completed: 1 });
    expect(p.recent.some((e) => e.kind === "goal" && e.detail === "Goal reached: already paid")).toBe(true);
    const [b] = await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, buyer!.id));
    expect(b!.tags).not.toContain("registered");

    // The lead pays later: the run going stops at its next wake-up, even if the exit goal's event was missed.
    const [lead] = await t.admin.select({ id: contacts.id }).from(contacts).where(eq(contacts.email, "lead-w1@example.com"));
    await t.admin.insert(orders).values({ id: randomUUID(), agencyId, subAccountId, productName: "Video access", contactId: lead!.id, amount: 9900, currency: "INR", provider: "razorpay", providerRef: "order_w1_lead", status: "paid", paidAt: new Date(), customer: {} });
    await t.admin.update(workflowEnrollments).set({ nextRunAt: new Date(Date.now() - 1000) }).where(eq(workflowEnrollments.workflowId, wf));
    const mid = mails.length;
    await runDueWorkflows(run, { transport, fetch: fetchFake });
    expect(mails.slice(mid).filter((m) => m.subject === "Still want to watch?")).toEqual([]);
    expect((await as(owner, (tx) => workflowProgress(tx, wf))).totals).toEqual({ completed: 2 });
  });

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

describe("Send WhatsApp: QR or API", () => {
  it("acceptance: form submitted → Send WhatsApp (QR) “Thank you for your enquiry” reaches the submitter's phone", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    await t.admin.update(agencies).set({ plan: "unlimited" }).where(eq(agencies.id, agencyId)); // an earlier test hit the free plan's limit
    const qrId = await as(owner, (tx) => createWhatsAppQrChannel(tx, scope));
    await run((tx) => tx.execute(sql`select app.wa_qr_set_state(${qrId}::uuid, 'connected', '+919800000001', null)`));
    const workerCalls: { url: string; auth: string | null; body: Record<string, string> }[] = [];
    const fetchAll = (async (url: string, init?: RequestInit) => {
      if (url.startsWith("http://worker.test/")) {
        workerCalls.push({ url, auth: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) });
        return Response.json({ id: `3EB0${workerCalls.length}` });
      }
      return fetchFake(url, init);
    }) as unknown as typeof fetch;
    Object.assign(process.env, { WHATSAPP_WORKER_URL: "http://worker.test", WHATSAPP_WORKER_SECRET: "s".repeat(32) });
    try {
      const formId = await as(owner, (tx) => createForm(tx, scope, "Enquiry"));
      const wfId = await as(owner, (tx) => createWorkflow(tx, scope, "Enquiry thank-you"));
      await as(owner, (tx) =>
        saveWorkflow(tx, subAccountId, wfId, {
          name: "Enquiry thank-you",
          trigger: { type: "form_submitted", formId },
          steps: [
            { id: "q", type: "send_whatsapp", channel: "qr", body: "Thank you for your enquiry, {{contact.first_name | there}}!" },
            { id: "t", type: "send_whatsapp", channel: "api", template: "enquiry_followup", language: "en", params: ["{{contact.first_name}}"] },
          ],
        }),
      );
      // Steps saved before the channel choice existed stay WhatsApp API free text.
      expect(stepSchema.parse({ id: "old", type: "send_whatsapp", body: "Hi" })).toMatchObject({ channel: "api", body: "Hi", template: "" });
      // The QR step needs a message; an API step needs a template or a message.
      await expect(as(owner, (tx) => saveWorkflow(tx, subAccountId, wfId, { name: "x", trigger: { type: "form_submitted", formId }, steps: [{ id: "q", type: "send_whatsapp", channel: "qr", body: "" }] }))).rejects.toThrow();
      await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wfId, "active"));
      expect((await as(owner, (tx) => getWorkflow(tx, subAccountId, wfId)))!.steps[0]).toMatchObject({ channel: "qr" });

      await leadChecksOff(t.admin);
      await withAnon(t.admin, (tx) => submitForm(tx, formId, { f1: "Rohan", f2: "rohan@example.com", f3: "+91 98765 43210" }, {}));
      expect(await runDueWorkflows(run, { transport, fetch: fetchAll })).toMatchObject({ claimed: 1, completed: 1 });

      // Through the worker, to the submitter's phone, with the merge field filled.
      expect(workerCalls).toEqual([{ url: `http://worker.test/sessions/${qrId}/send`, auth: `Bearer ${"s".repeat(32)}`, body: { to: "+919876543210", text: "Thank you for your enquiry, Rohan!" } /* stored as +<code><number> */ }]);
      // The API step sent the approved template through Meta.
      expect(waBodies.at(-1)).toMatchObject({ type: "template", to: "919876543210", template: { name: "enquiry_followup", components: [{ parameters: [{ text: "Rohan" }] }] } });
      const [conv] = await as(owner, (tx) => listConversations(tx, subAccountId, { q: "rohan" }));
      const msgs = (await as(owner, (tx) => getConversation(tx, subAccountId, conv!.id)))!.messages;
      expect(msgs.map((m) => [m.channel, m.status, m.body])).toEqual([
        ["whatsapp_qr", "sent", "Thank you for your enquiry, Rohan!"],
        ["whatsapp", "sent", "[Template enquiry_followup] Rohan"],
      ]);
    } finally {
      delete process.env.WHATSAPP_WORKER_URL;
      delete process.env.WHATSAPP_WORKER_SECRET;
    }
  });
});
