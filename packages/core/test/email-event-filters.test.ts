import { messages, withService, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  connectEmailChannel,
  createAgency,
  createBroadcast,
  createContact,
  createSubAccount,
  createWorkflow,
  emailDesignSchema,
  emailSteps,
  getBroadcast,
  runDueWorkflows,
  saveBroadcast,
  saveEmailSettings,
  saveEmailTemplate,
  saveWorkflow,
  setWorkflowStatus,
  workflowEmailChoices,
  workflowInput,
  type MailMessage,
  type TransportFactory,
  type WorkflowTrigger,
} from "../src";

// "Email opened or link clicked" filters (0325, 0326): any email, a broadcast, an automation's email (one "Send email"
// step of a sequence, or any of its emails) or an email template. First open / first click only, as before.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://crm.example.test";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<${mails.length}@t>` }) });
const design = emailDesignSchema.parse({ blocks: [{ id: "t", type: "text", text: "Hi {{contact.first_name}}", align: "left" }] });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await as(owner, (tx) => connectEmailChannel(tx, scope(), { address: "hi@smile.in", displayName: "Smile", host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  await as(owner, (tx) => saveEmailSettings(tx, subAccountId, { provider: "custom_smtp", physicalAddress: "12 MG Road, Pune" }));
});

afterAll(async () => {
  await t?.cleanup();
});

async function listener(name: string, trigger: WorkflowTrigger) {
  const id = await as(owner, (tx) => createWorkflow(tx, scope(), name));
  await as(owner, (tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps: [{ id: "w", type: "wait", amount: 1, unit: "days" }] }));
  await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
  return id;
}
const enrolled = async (wf: string) => (await t.admin.select({ c: workflowEnrollments.contactId }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf))).map((r) => r.c).sort();
const event = (providerId: string, type: "Open" | "Click") => run((tx) => tx.execute(sql`select app.ses_event(${providerId}, ${type}, ${"{x@example.com}"}::text[], ${null}, ${false})`));

describe("Email opened or link clicked: which email", () => {
  it("matches an automation's email (one step or any), an email template (automation or broadcast), broadcasts and any email", async () => {
    const template = await as(owner, (tx) => saveEmailTemplate(tx, scope(), { name: "Welcome", subject: "Welcome!", design }));

    // An email sequence: email 1 started from the template, email 2 written from scratch.
    const seq = await as(owner, (tx) => createWorkflow(tx, scope(), "Welcome series"));
    await as(owner, (tx) =>
      saveWorkflow(tx, subAccountId, seq, {
        name: "Welcome series",
        trigger: { type: "tag_added", tag: "welcome" },
        steps: [
          { id: "e1", type: "send_email", subject: "Welcome {{contact.first_name}}", body: "x", design, templateId: template },
          { id: "e2", type: "send_email", subject: "Day 2", body: "Here's what's next" },
        ],
      }),
    );

    const any = await listener("Any open (saved before filters)", { type: "email_event", event: "opened", broadcastId: null });
    const second = await listener("Opened email 2", { type: "email_event", event: "opened", broadcastId: null, source: "workflow", workflowId: seq, stepId: "e2" });
    const anyOfSeq = await listener("Clicked any of the series", { type: "email_event", event: "clicked", broadcastId: null, source: "workflow", workflowId: seq, stepId: null });
    const byTemplate = await listener("Opened the Welcome template", { type: "email_event", event: "opened", broadcastId: null, source: "template", templateId: template });
    const anyBroadcast = await listener("Opened any broadcast", { type: "email_event", event: "opened", broadcastId: null, source: "broadcast" });
    const otherWf = await listener("Opened another automation's email", { type: "email_event", event: "opened", broadcastId: null, source: "workflow", workflowId: any, stepId: null });

    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, seq, "active"));
    const asha = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com", tags: ["welcome"] }))).id;
    await runDueWorkflows(run, { transport });

    // The runner tagged each email with its automation, step and template.
    const sent = await t.admin
      .select({ id: messages.id, subject: messages.subject, provider: messages.providerMessageId, workflowId: messages.workflowId, stepId: messages.workflowStepId, templateId: messages.emailTemplateId })
      .from(messages)
      .where(eq(messages.workflowId, seq))
      .orderBy(asc(messages.createdAt));
    expect(sent.map((m) => [m.subject, m.stepId, m.templateId])).toEqual([
      ["Welcome Asha", "e1", template],
      ["Day 2", "e2", null],
    ]);
    for (const m of sent) if (!m.provider) await t.admin.update(messages).set({ providerMessageId: `ses-${m.stepId}` }).where(eq(messages.id, m.id));
    const pid = async (stepId: string) => (await t.admin.select({ p: messages.providerMessageId }).from(messages).where(eq(messages.workflowStepId, stepId)))[0]!.p!;

    await event(await pid("e1"), "Open");
    expect(await enrolled(any)).toEqual([asha]);
    expect(await enrolled(byTemplate)).toEqual([asha]);
    expect(await enrolled(second)).toEqual([]); // email 1, not email 2
    expect(await enrolled(anyBroadcast)).toEqual([]);

    await event(await pid("e2"), "Open");
    expect(await enrolled(second)).toEqual([asha]);
    expect(await enrolled(anyOfSeq)).toEqual([]); // opened, not clicked
    await event(await pid("e2"), "Click");
    expect(await enrolled(anyOfSeq)).toEqual([asha]);
    await t.admin.execute(sql`update workflow_enrollments set status = 'completed' where workflow_id = ${anyOfSeq}`);
    await event(await pid("e2"), "Click"); // only the first click counts
    expect(await enrolled(anyOfSeq)).toEqual([asha]);

    // A broadcast started from the same template.
    const b = await as(owner, (tx) => createBroadcast(tx, scope(), "Diwali"));
    await as(owner, (tx) => saveBroadcast(tx, subAccountId, b, { name: "Diwali", subject: "Offer", body: "", design, templateId: template, audience: { tags: [], excludeTags: [] } }));
    expect((await as(owner, (tx) => getBroadcast(tx, subAccountId, b)))!.templateId).toBe(template);
    const thisBroadcast = await listener("Opened Diwali (saved before filters)", { type: "email_event", event: "opened", broadcastId: b });
    const bala = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Bala", email: "bala@example.com" }))).id;
    const [conv] = await t.admin.execute<{ id: string }>(sql`insert into conversations (agency_id, sub_account_id, contact_id) values (${agencyId}, ${subAccountId}, ${bala}) returning id`);
    const [m] = await t.admin.execute<{ id: string }>(
      sql`insert into messages (agency_id, sub_account_id, conversation_id, direction, channel, subject, body, status, provider_message_id) values (${agencyId}, ${subAccountId}, ${conv!.id}, 'outbound', 'email', 'Offer', 'Hi', 'delivered', 'ses-diwali') returning id`,
    );
    await t.admin.execute(sql`insert into broadcast_recipients (agency_id, sub_account_id, broadcast_id, contact_id, email, status, message_id) values (${agencyId}, ${subAccountId}, ${b}, ${bala}, 'bala@example.com', 'sent', ${m!.id})`);
    await event("ses-diwali", "Open");
    expect(await enrolled(thisBroadcast)).toEqual([bala]);
    expect(await enrolled(anyBroadcast)).toEqual([bala]);
    expect(await enrolled(byTemplate)).toEqual([asha, bala].sort());
    expect(await enrolled(any)).toEqual([asha, bala].sort());
    expect(await enrolled(second)).toEqual([asha]);
    expect(await enrolled(otherWf)).toEqual([]);

    // Plain-text broadcasts don't keep a template.
    await as(owner, (tx) => saveBroadcast(tx, subAccountId, b, { name: "Diwali", subject: "Offer", body: "Hi", design: null, templateId: template, audience: { tags: [], excludeTags: [] } }));
    expect((await as(owner, (tx) => getBroadcast(tx, subAccountId, b)))!.templateId).toBeNull();

    // The builder's list of each automation's emails (RLS applies).
    const choices = await as(owner, (tx) => workflowEmailChoices(tx, subAccountId));
    expect(choices.find((c) => c.id === seq)!.emails).toEqual([
      { stepId: "e1", label: "Email 1: Welcome {{contact.first_name}}" },
      { stepId: "e2", label: "Email 2: Day 2" },
    ]);
    const stranger = await t.createUser("stranger@example.com");
    expect(await as(stranger, (tx) => workflowEmailChoices(tx, subAccountId))).toEqual([]);
  });

  it("tags only the account's own outbound emails, and only for the background runner", async () => {
    const other = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other clinic" }));
    const foreignTemplate = await as(owner, (tx) => saveEmailTemplate(tx, { agencyId, subAccountId: other, userId: owner }, { name: "Theirs", subject: "x", design }));
    const wf = await as(owner, (tx) => createWorkflow(tx, scope(), "Tagger"));
    const c = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Dev", email: "dev@example.com" }))).id;
    const [e] = await t.admin.execute<{ id: string }>(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${c}) returning id`);
    const [conv] = await t.admin.execute<{ id: string }>(sql`insert into conversations (agency_id, sub_account_id, contact_id) values (${agencyId}, ${subAccountId}, ${c}) returning id`);
    const [m] = await t.admin.execute<{ id: string }>(sql`insert into messages (agency_id, sub_account_id, conversation_id, direction, channel, body, status) values (${agencyId}, ${subAccountId}, ${conv!.id}, 'outbound', 'email', 'Hi', 'queued') returning id`);
    await run((tx) => tx.execute(sql`select app.workflow_email_source(${m!.id}, ${e!.id}, ${"s1"}, ${foreignTemplate})`));
    const [row] = await t.admin.select().from(messages).where(eq(messages.id, m!.id));
    expect(row).toMatchObject({ workflowId: wf, workflowStepId: "s1", emailTemplateId: null }); // another account's template is ignored

    const [can] = await t.admin.execute<{ auth: boolean; svc: boolean }>(
      sql`select has_function_privilege('authenticated', 'app.workflow_email_source(uuid, uuid, text, uuid)', 'execute') as auth, has_function_privilege('app_service', 'app.workflow_email_source(uuid, uuid, text, uuid)', 'execute') as svc`,
    );
    expect(can).toEqual({ auth: false, svc: true });
  });

  it("refuses a filter without its automation or template, and numbers a sequence's emails across If / else", () => {
    const base = { name: "x", steps: [] };
    expect(workflowInput.safeParse({ ...base, trigger: { type: "email_event", event: "opened", source: "workflow", workflowId: null } }).error?.issues[0]?.message).toBe("Choose the automation whose emails count");
    expect(workflowInput.safeParse({ ...base, trigger: { type: "email_event", event: "opened", source: "template" } }).error?.issues[0]?.message).toBe("Choose the email template");
    expect(workflowInput.safeParse({ ...base, trigger: { type: "email_event", event: "opened", broadcastId: null } }).success).toBe(true);
    expect(
      emailSteps([
        { id: "a", type: "send_email", subject: "One" },
        { id: "w", type: "wait" },
        { id: "if", type: "if_else", yes: [{ id: "b", type: "send_email", subject: "" }], no: [{ id: "c", type: "send_email", subject: "Three" }] },
      ]),
    ).toEqual([
      { stepId: "a", label: "Email 1: One" },
      { stepId: "b", label: "Email 2: (no subject)" },
      { stepId: "c", label: "Email 3: Three" },
    ]);
  });
});
