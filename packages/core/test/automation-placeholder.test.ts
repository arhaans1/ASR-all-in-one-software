import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { connectEmailChannel, createAgency, createContact, createSubAccount, createWorkflow, runDueWorkflows, saveWorkflow, setWorkflowStatus, workflowProgress, type MailMessage, type TransportFactory, type WorkflowStep } from "../src";

// Funnel messages ship with [EDIT] placeholder copy. However the automation got switched on ("Publish anyway", a
// manual switch, the MCP), a message still marked [EDIT] is skipped, never sent to the contact; the rest runs.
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
      { id: "ready", type: "send_email", subject: "Your link", body: "Here is your link, {{contact.first_name}}." },
    ] as WorkflowStep[];
    const wf = await as((tx) => createWorkflow(tx, scope, "W3 Paid"));
    await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "W3 Paid", trigger: { type: "tag_added", tag: "never" }, steps }));
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    const c = (await as((tx) => createContact(tx, scope, { firstName: "Asha", email: "asha@example.com", phone: "+919800000001" }))).id;
    await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${c})`);

    await runDueWorkflows(run, { transport });

    expect(mails.map((m) => m.subject)).toEqual(["Your link"]);
    expect(mails.some((m) => String(m.text).includes("[EDIT]"))).toBe(false);
    const log = (await as((tx) => workflowProgress(tx, wf))).recent.map((r) => `${r.kind} ${r.detail}`);
    expect(log.filter((l) => l.includes("not sent, the message still has placeholder copy marked [EDIT]"))).toHaveLength(2);
    const [{ tags }] = await t.admin.execute<{ tags: string[] }>(sql`select tags from contacts where id = ${c}`);
    expect(tags).toContain("ran");
  });
});
