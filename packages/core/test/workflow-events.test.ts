import { opportunities, pipelineStages, subAccountMembers, withService, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { asc, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  connectEmailChannel,
  createAgency,
  createContact,
  createCustomValue,
  createPipeline,
  createSubAccount,
  createWorkflow,
  runDueWorkflows,
  saveWorkflow,
  setWorkflowStatus,
  workflowProgress,
  type MailMessage,
  type TransportFactory,
  type WorkflowStep,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://crm.example.test";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<${mails.length}@t>` }) });
const scope = () => ({ agencyId, subAccountId, userId: owner });
const email = (id: string, subject: string): WorkflowStep => ({ id, type: "send_email", subject, body: "Hi {{contact.first_name | there}}" });
/** Makes every waiting enrollment due now (instead of waiting real hours). */
const fastForward = () => t.admin.update(workflowEnrollments).set({ nextRunAt: new Date(Date.now() - 1000) }).where(eq(workflowEnrollments.status, "active"));
const progress = async (wf: string) => (await as(owner, (tx) => workflowProgress(tx, wf))).recent.map((r) => r.detail).reverse();

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: owner, role: "admin", modules: [] });
  await as(owner, (tx) => connectEmailChannel(tx, scope(), { address: "hi@smile.in", displayName: "Smile", host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Wait until event time", () => {
  it("waits until a time before the event saved in a custom value, then sends", async () => {
    const start = new Date(Date.now() + 2 * 86_400_000);
    await as(owner, (tx) => createCustomValue(tx, scope(), { name: "Event start", value: start.toISOString() }));
    const wf = await as(owner, (tx) => createWorkflow(tx, scope(), "Reminders"));
    await as(owner, (tx) =>
      saveWorkflow(tx, subAccountId, wf, {
        name: "Reminders",
        trigger: { type: "tag_added", tag: "registered" },
        steps: [
          email("now", "You're registered"),
          { id: "w1", type: "wait_event", amount: 1, unit: "days", when: "before", source: "custom_value", ref: "event_start", ifPassed: "skip_messages" },
          email("d1", "Tomorrow!"),
        ],
      }),
    );
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    await as(owner, (tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com", tags: ["registered"] }));
    await runDueWorkflows(run, { transport });
    expect(mails.map((m) => m.subject)).toEqual(["You're registered"]);
    const [enr] = await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf));
    expect(Math.abs(enr!.nextRunAt!.getTime() - (start.getTime() - 86_400_000))).toBeLessThan(10_000); // due 1 day before the event
    await fastForward();
    await runDueWorkflows(run, { transport });
    expect(mails.map((m) => m.subject)).toEqual(["You're registered", "Tomorrow!"]);
  });

  it("when the time has passed: skips the messages up to the next wait (late registrant), or just the wait", async () => {
    const start = new Date(Date.now() + 2 * 3_600_000); // the event is 2 hours away
    await as(owner, (tx) => createCustomValue(tx, scope(), { name: "Soon", value: start.toISOString() }));
    const wf = await as(owner, (tx) => createWorkflow(tx, scope(), "Late"));
    await as(owner, (tx) =>
      saveWorkflow(tx, subAccountId, wf, {
        name: "Late",
        trigger: { type: "tag_added", tag: "late" },
        steps: [
          { id: "w1", type: "wait_event", amount: 1, unit: "days", when: "before", source: "custom_value", ref: "soon", ifPassed: "skip_messages" },
          email("d1", "1 day to go"), // passed: skipped
          { id: "w2", type: "wait_event", amount: 3, unit: "hours", when: "before", source: "custom_value", ref: "soon", ifPassed: "skip_messages" },
          email("h3", "3 hours to go"), // passed too: skipped
          { id: "w3", type: "wait_event", amount: 1, unit: "hours", when: "before", source: "custom_value", ref: "soon", ifPassed: "skip_messages" },
          email("h1", "1 hour to go"), // in the future: waits, then sends
          { id: "w4", type: "wait_event", amount: 0, unit: "minutes", when: "before", source: "date", ref: "2020-01-01T00:00:00Z", ifPassed: "skip" },
          email("live", "We're live"), // "skip" only skips the wait
        ],
      }),
    );
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    const before = mails.length;
    await as(owner, (tx) => createContact(tx, scope(), { firstName: "Late", email: "late@example.com", tags: ["late"] }));
    await runDueWorkflows(run, { transport });
    expect(mails.slice(before).map((m) => m.subject)).toEqual([]);
    const [enr] = await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf));
    expect(Math.abs(enr!.nextRunAt!.getTime() - (start.getTime() - 3_600_000))).toBeLessThan(10_000);
    await fastForward();
    await runDueWorkflows(run, { transport });
    expect(mails.slice(before).map((m) => m.subject)).toEqual(["1 hour to go", "We're live"]);
    expect(await progress(wf)).toEqual(
      expect.arrayContaining([expect.stringMatching(/1 day before .*: that time has passed, skipping messages until the next wait/), expect.stringMatching(/^Email: 1 day to go: skipped \(event time passed\)/)]),
    );
  });

  it("uses the contact's own webinar session (evergreen), and treats a missing event as passed", async () => {
    const { webinars, webinarRegistrations } = await import("@asr/db");
    const [w] = await t.admin.insert(webinars).values({ agencyId, subAccountId, title: "Smile class", slug: "smile-class" } as never).returning({ id: webinars.id });
    const c = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Ev", email: "ev@example.com" }))).id;
    const session = new Date(Date.now() + 5 * 3_600_000);
    await t.admin.insert(webinarRegistrations).values({ agencyId, subAccountId, webinarId: w!.id, contactId: c, sessionAt: session } as never);
    const wf = await as(owner, (tx) => createWorkflow(tx, scope(), "Evergreen"));
    await as(owner, (tx) =>
      saveWorkflow(tx, subAccountId, wf, {
        name: "Evergreen",
        trigger: { type: "tag_added", tag: "eg" },
        steps: [{ id: "w", type: "wait_event", amount: 15, unit: "minutes", when: "before", source: "webinar", ref: w!.id, ifPassed: "skip_messages" }, email("m", "Starting in 15 minutes")],
      }),
    );
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    await t.admin.execute(sql`select app.enroll_contact(${subAccountId}::uuid, ${c}::uuid, 'tag_added', null, 'eg')`);
    await runDueWorkflows(run, { transport });
    const [enr] = await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf));
    expect(Math.abs(enr!.nextRunAt!.getTime() - (session.getTime() - 15 * 60_000))).toBeLessThan(10_000);
    // Someone with no session: the wait counts as passed and the message is skipped.
    const before = mails.length;
    const other = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "None", email: "none@example.com" }))).id;
    await t.admin.execute(sql`select app.enroll_contact(${subAccountId}::uuid, ${other}::uuid, 'tag_added', null, 'eg')`);
    await runDueWorkflows(run, { transport });
    expect(mails.length).toBe(before);
    expect((await progress(wf)).some((d) => d?.includes("no event time found"))).toBe(true);
  });
});

describe("Move deal to stage, Notify team, and WhatsApp not connected", () => {
  it("moves the contact's deal through stages (creating it first), emails the team, and skips WhatsApp without failing", async () => {
    const pipelineId = await as(owner, (tx) => createPipeline(tx, { agencyId, subAccountId }, { name: "Webinar", stages: ["Registered", "Attended", "Won"] }));
    const stages = await t.admin.select().from(pipelineStages).where(eq(pipelineStages.pipelineId, pipelineId)).orderBy(asc(pipelineStages.position));
    const [registered, attended] = [stages[0]!.id, stages[1]!.id];
    const notices: { to: string; subject: string; text: string }[] = [];
    const wf = await as(owner, (tx) => createWorkflow(tx, scope(), "Pipeline"));
    await as(owner, (tx) =>
      saveWorkflow(tx, subAccountId, wf, {
        name: "Pipeline",
        trigger: { type: "tag_added", tag: "deal" },
        steps: [
          { id: "m1", type: "move_opportunity", pipelineId, stageId: registered, createIfMissing: true, title: "{{contact.name}} webinar" },
          { id: "wa", type: "send_whatsapp", channel: "qr", body: "Hi!", template: "", language: "en", params: [], header: "", urlButtons: [] },
          { id: "m2", type: "move_opportunity", pipelineId, stageId: attended, createIfMissing: false, title: "" },
          { id: "n", type: "notify_team", to: "admins", emails: "", subject: "Hot lead: {{contact.first_name}}", body: "{{contact.name}} attended." },
          { id: "n2", type: "notify_team", to: "emails", emails: "sales@smile.in, not-an-email", subject: "FYI", body: "x" },
        ],
      }),
    );
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    const c = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Dev", lastName: "Rao", email: "dev@example.com", phone: "+919800000009", tags: ["deal"] }))).id;
    expect(await runDueWorkflows(run, { transport, notify: async (m) => (notices.push(m), "id") })).toMatchObject({ completed: 1 });

    const deals = await t.admin.select().from(opportunities).where(eq(opportunities.contactId, c));
    expect(deals).toHaveLength(1);
    expect(deals[0]).toMatchObject({ title: "Dev Rao webinar", stageId: attended });
    expect(notices.map((n) => [n.to, n.subject])).toEqual([["owner@example.com", "Hot lead: Dev"], ["sales@smile.in", "FYI"]]);
    expect(notices[0]!.text).toContain(`https://crm.example.test/s/${subAccountId}/contacts/${c}`);
    const details = await progress(wf);
    expect(details).toEqual(expect.arrayContaining(["Move deal to a stage (only forward): created the deal", "Move deal to a stage (only forward): moved", "WhatsApp (QR): Hi!: WhatsApp (QR) isn't connected", "Notify team: Hot lead: {{contact.first_name}}: emailed 1"]));
  });
});
