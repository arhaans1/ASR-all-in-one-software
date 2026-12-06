import { billingDocuments, withService, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, createWorkflow, documentLink, runDueWorkflows, runInvoiceOverdueTriggers, saveWorkflow, setWorkflowStatus, workflowInput } from "../src";

// "Invoice overdue" trigger (0331): a sent invoice still unpaid X days after its due date, once per invoice and due date.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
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
  process.env.APP_URL ??= "https://app.example.com";
});

afterAll(async () => {
  await t?.cleanup();
});

let n = 0;
/** An invoice of a new contact, due `daysAgo` days ago in the account's time zone. */
async function invoice(daysAgo: number | null, status: "draft" | "sent" | "viewed" | "paid" = "sent", kind: "invoice" | "estimate" = "invoice") {
  const contactId = (await as((tx) => createContact(tx, scope(), { firstName: `C${++n}`, email: `c${n}@example.com` }))).id;
  const [d] = await t.admin
    .insert(billingDocuments)
    .values({ agencyId, subAccountId, kind, number: `INV-${n}`, status, contactId, currency: "INR" })
    .returning({ id: billingDocuments.id });
  if (daysAgo !== null) await t.admin.execute(sql`update billing_documents set due_date = (now() at time zone 'Asia/Kolkata')::date - ${daysAgo}::int where id = ${d!.id}`);
  // Totals are worked out from the lines; set them directly here.
  await t.admin.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.execute(sql`update billing_documents set total = 1180000 where id = ${d!.id}`);
    // ₹1,800 paid in part, so {{invoice.amount_due}} is what's left.
    await tx.execute(sql`insert into billing_document_payments (agency_id, sub_account_id, document_id, amount, method) values (${agencyId}, ${subAccountId}, ${d!.id}, 180000, 'upi')`);
  });
  return { id: d!.id, contactId };
}

describe("Invoice overdue", () => {
  it("starts for unpaid sent invoices X days past due, once per due date, with {{invoice.*}} merge fields", async () => {
    const wf = await as((tx) => createWorkflow(tx, scope(), "Payment reminder"));
    await as((tx) =>
      saveWorkflow(tx, subAccountId, wf, {
        name: "Payment reminder",
        trigger: { type: "invoice_overdue", days: 3 },
        steps: [{ id: "n", type: "add_note", body: "{{invoice.number}}: {{invoice.amount_due}} of {{invoice.total}} due {{invoice.due_date}} {{invoice.link}}" }],
      }),
    );
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));

    const late = await invoice(3); // exactly 3 days past due
    const viewed = await invoice(5, "viewed");
    await invoice(2); // only 2 days
    await invoice(5, "paid");
    await invoice(5, "draft");
    await invoice(5, "sent", "estimate");
    await invoice(null); // no due date
    await invoice(20); // became due too long ago

    expect(await runInvoiceOverdueTriggers(run)).toBe(2);
    const started = await t.admin.select({ c: workflowEnrollments.contactId }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf));
    expect(started.map((r) => r.c).sort()).toEqual([late.contactId, viewed.contactId].sort());

    await runDueWorkflows(run);
    expect(await runInvoiceOverdueTriggers(run)).toBe(0); // not again for the same due date
    const [note] = await t.admin.execute<{ body: string }>(sql`select body from contact_notes where contact_id = ${late.contactId}`);
    const [due] = await t.admin.execute<{ d: string }>(sql`select to_char(due_date, 'FMDD Mon YYYY') as d from billing_documents where id = ${late.id}`);
    expect(note!.body).toBe(`INV-${n - 7}: ₹10,000.00 of ₹11,800.00 due ${due!.d} ${documentLink("https://app.example.com", late.id)}`);

    // A new due date (moved, then missed again) starts it again.
    await t.admin.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`); // no lines here: keep the total set above
      await tx.execute(sql`update billing_documents set due_date = due_date - 1 where id = ${late.id}`);
    });
    expect(await runInvoiceOverdueTriggers(run)).toBe(1);
  });

  it("checks its settings, and only the runner can start it", async () => {
    const base = { name: "x", steps: [] };
    expect(workflowInput.parse({ ...base, trigger: { type: "invoice_overdue" } }).trigger).toMatchObject({ days: 1 });
    expect(workflowInput.safeParse({ ...base, trigger: { type: "invoice_overdue", days: -1 } }).success).toBe(false);
    const [g] = await t.admin.execute<{ a: boolean; b: boolean; s: boolean }>(
      sql`select has_function_privilege('authenticated', 'app.run_invoice_overdue_triggers()', 'execute') as a, has_function_privilege('authenticated', 'app.workflow_invoice(uuid)', 'execute') as b, has_function_privilege('app_service', 'app.workflow_invoice(uuid)', 'execute') as s`,
    );
    expect(g).toEqual({ a: false, b: false, s: true });
  });
});
