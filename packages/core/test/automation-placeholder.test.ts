import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { connectEmailChannel, createAgency, createContact, createSubAccount, createWorkflow, openConversation, queueMessage, runDueWorkflows, saveWorkflow, setWorkflowStatus, workflowProgress, type MailMessage, type TransportFactory, type WorkflowStep } from "../src";

// Funnel messages ship with [EDIT] placeholder copy and pages with [bracket placeholders]. An automation can't be
// switched on while a step has any (only a funnel published with "Publish anyway" turns it on), a conversation message
// with any is refused, and however the automation got switched on, such a message is skipped, never sent; the rest runs.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<${mails.length}@t>` }) });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach Co" }));
  await as((tx) => connectEmailChannel(tx, { agencyId, subAccountId, userId: owner }, { address: "hi@coach.in", displayName: "Coach", host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("placeholder copy in automations", () => {
  it("skips email and WhatsApp messages still marked [EDIT] and sends the edited ones", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const steps = [
      { id: "draft", type: "send_email", subject: "Welcome", body: "[EDIT] Thanks for paying, {{contact.first_name}}." },
      { id: "wa", type: "send_whatsapp", channel: "qr", body: "[EDIT] Hi {{contact.first_name}}", template: "", language: "en", params: [], header: "", urlButtons: [], qrFrom: "auto" },
      { id: "tag", type: "add_tag", tag: "ran" },
      { id: "bracket", type: "send_email", subject: "[Reminder subject]", body: "See you soon." },
      { id: "ready", type: "send_email", subject: "Your link", body: "Here is your link, {{contact.first_name}}." },
    ] as WorkflowStep[];
    const wf = await as((tx) => createWorkflow(tx, scope, "W3 Paid"));
    await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "W3 Paid", trigger: { type: "tag_added", tag: "never" }, steps }));
    // Switching it on names the first unfinished step.
    await expect(as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"))).rejects.toThrow(/The step “Email: Welcome” \(and 2 more steps\) still has placeholder text: \[EDIT\]/);
    // A funnel published with "Publish anyway" still switches it on.
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active", { allowPlaceholders: true }));
    const c = (await as((tx) => createContact(tx, scope, { firstName: "Asha", email: "asha@example.com", phone: "+919800000001" }))).id;
    await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${c})`);

    await runDueWorkflows(run, { transport });

    expect(mails.map((m) => m.subject)).toEqual(["Your link"]);
    expect(mails.some((m) => String(m.text).includes("[EDIT]"))).toBe(false);
    const log = (await as((tx) => workflowProgress(tx, wf))).recent.map((r) => `${r.kind} ${r.detail}`);
    expect(log.filter((l) => l.includes("not sent, the message still has placeholder copy marked [EDIT]"))).toHaveLength(2);
    expect(log.filter((l) => l.includes("not sent, the message still has placeholder copy marked [Reminder subject]"))).toHaveLength(1);
    const [row] = await t.admin.execute<{ tags: string[] }>(sql`select tags from contacts where id = ${c}`);
    expect(row!.tags).toContain("ran");
  });

  it("turns an automation on once its placeholder copy is replaced", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const wf = await as((tx) => createWorkflow(tx, scope, "W1"));
    const draft = { name: "W1", trigger: { type: "tag_added", tag: "never" } as const, steps: [{ id: "a", type: "send_email", subject: "Hi", body: "Book here: [Insert link]" }] as WorkflowStep[] };
    await as((tx) => saveWorkflow(tx, subAccountId, wf, draft));
    await expect(as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"))).rejects.toThrow(/still has placeholder text: \[Insert link\]/);
    await as((tx) => saveWorkflow(tx, subAccountId, wf, { ...draft, steps: [{ id: "a", type: "send_email", subject: "Hi [FREE]", body: "Book here: https://cal.example/x" }] as WorkflowStep[] }));
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
  });

  it("refuses to send a conversation message that still has placeholder copy", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const c = (await as((tx) => createContact(tx, scope, { firstName: "Ravi", email: "ravi@example.com" }))).id;
    const conv = await as((tx) => openConversation(tx, scope, c));
    await expect(as((tx) => queueMessage(tx, scope, conv, { channel: "email", subject: "Hello", body: "[EDIT] Hi Ravi" }))).rejects.toThrow(/placeholder text: \[EDIT\]/);
    await expect(as((tx) => queueMessage(tx, scope, conv, { channel: "email", subject: "Hello [Your name]", body: "Hi Ravi" }))).rejects.toThrow(/placeholder text: \[Your name\]/);
    // Notes are for the team: no check.
    await as((tx) => queueMessage(tx, scope, conv, { channel: "note", body: "Fill in [EDIT] later" }));
  });
});
