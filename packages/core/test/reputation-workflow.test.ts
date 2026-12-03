import { reputationRequests, withService, withUser, workflowEvents, type UserTx } from "@asr/db";
import { asc, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  connectEmailChannel,
  createAgency,
  createContact,
  createSubAccount,
  createWorkflow,
  describeStep,
  runDueWorkflows,
  saveReviewSettings,
  saveWorkflow,
  setWorkflowStatus,
  stepSchema,
  type MailMessage,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let workflowId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<${mails.length}@t>` }) });
const ORIGIN = "https://crm.example.com";
let savedOrigin: string | undefined;

beforeAll(async () => {
  savedOrigin = process.env.APP_URL;
  process.env.APP_URL = ORIGIN;
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await as((tx) => connectEmailChannel(tx, scope(), { address: "hi@smile.in", displayName: "Smile Dental", host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  workflowId = await as((tx) => createWorkflow(tx, scope(), "Ask for reviews"));
  await as((tx) =>
    saveWorkflow(tx, subAccountId, workflowId, {
      name: "Ask for reviews",
      trigger: { type: "tag_added", tag: "visited" },
      steps: [
        { id: "r", type: "request_review", channel: "email" },
        { id: "t", type: "add_tag", tag: "review-step-done" },
      ],
    }),
  );
  await as((tx) => setWorkflowStatus(tx, subAccountId, workflowId, "active"));
});

afterAll(async () => {
  if (savedOrigin === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = savedOrigin;
  await t?.cleanup();
});

/** Adds a contact with the trigger tag (enrolling them), runs the workflow, and returns the review step's log line. */
async function visit(input: { firstName: string; email?: string; phone?: string }) {
  const contactId = (await as((tx) => createContact(tx, scope(), { ...input, tags: ["visited"] }))).id;
  await runDueWorkflows(run, { transport });
  const events = await t.admin.select({ detail: workflowEvents.detail, kind: workflowEvents.kind }).from(workflowEvents).where(eq(workflowEvents.contactId, contactId)).orderBy(asc(workflowEvents.createdAt));
  return { contactId, review: events.find((e) => e.detail?.startsWith("Ask for a review")) };
}

describe("the Ask for a review automation step", () => {
  it("defaults to WhatsApp (QR) and describes itself", () => {
    expect(stepSchema.parse({ id: "x", type: "request_review" })).toEqual({ id: "x", type: "request_review", channel: "whatsapp_qr" });
    expect(describeStep({ id: "x", type: "request_review", channel: "email" })).toBe("Ask for a review (email)");
  });

  it("is skipped without a review link, then sends the account's message with a private link, once a week", async () => {
    const first = await visit({ firstName: "Priya", email: "priya@example.com" });
    expect(first.review).toMatchObject({ kind: "skipped", detail: "Ask for a review (email): add your review link under Reputation first" });
    expect(await t.admin.select().from(reputationRequests)).toHaveLength(0);

    await as((tx) => saveReviewSettings(tx, scope(), { reviewUrl: "https://g.page/r/abc/review", message: "Hi {{first_name}}, how was {{business}}? {{link}}", emailSubject: "Quick favour" }));
    const asha = await visit({ firstName: "Asha", email: "asha@example.com" });
    expect(asha.review).toMatchObject({ kind: "step", detail: "Ask for a review (email): sent" });
    const [req] = await t.admin.select().from(reputationRequests).where(eq(reputationRequests.contactId, asha.contactId));
    expect(req).toMatchObject({ channel: "email", sentBy: null, subAccountId, agencyId });
    expect(mails.at(-1)).toMatchObject({ to: "asha@example.com", subject: "Quick favour" });
    expect(String(mails.at(-1)!.text)).toContain(`Hi Asha, how was Smile Dental? ${ORIGIN}/rate/${req!.token}`);

    // Asked again within 7 days: nothing recorded.
    const [enrollment] = await t.admin.execute<{ id: string }>(sql`select id from workflow_enrollments where contact_id = ${asha.contactId}`);
    const [again] = await run((tx) => tx.execute<{ r: unknown }>(sql`select app.workflow_review_request(${enrollment!.id}, 'email', ${"x".repeat(24)}) as r`));
    expect(again!.r).toEqual({ skip: "recent" });
    expect(await t.admin.select().from(reputationRequests).where(eq(reputationRequests.contactId, asha.contactId))).toHaveLength(1);

    // No email address: skipped before anything is recorded; the workflow carries on.
    const ravi = await visit({ firstName: "Ravi", phone: "+919800000003" });
    expect(ravi.review).toMatchObject({ kind: "skipped", detail: "Ask for a review (email): contact has no email" });
    expect(await t.admin.select().from(reputationRequests).where(eq(reputationRequests.contactId, ravi.contactId))).toHaveLength(0);
    const [row] = await t.admin.execute<{ tags: string[] }>(sql`select tags from contacts where id = ${ravi.contactId}`);
    expect(row!.tags).toContain("review-step-done");
  });

  it("is skipped when Reputation is turned off for the account", async () => {
    await t.admin.execute(sql`insert into sub_account_features (agency_id, sub_account_id, feature_key, state) values (${agencyId}, ${subAccountId}, 'reputation', 'hidden')`);
    const meera = await visit({ firstName: "Meera", email: "meera@example.com" });
    expect(meera.review).toMatchObject({ kind: "skipped", detail: "Ask for a review (email): Reputation is turned off for this account" });
  });
});
