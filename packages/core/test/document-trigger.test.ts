import { withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createDocument, createSubAccount, createWorkflow, recordDocumentPayment, saveWorkflow, setWorkflowStatus, type WorkflowTrigger } from "../src";

// Automation trigger "Document status changed": a contact's proposal / estimate / contract / invoice sent, viewed,
// accepted, declined, signed or paid.
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
});

afterAll(async () => {
  await t?.cleanup();
});

async function workflow(name: string, trigger: WorkflowTrigger) {
  const id = await as((tx) => createWorkflow(tx, scope(), name));
  await as((tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps: [{ id: "a", type: "add_tag", tag: "x" }] }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
  return id;
}
const enrolled = async (workflowId: string) => (await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, workflowId))).length;
const setStatus = (id: string, status: string) => t.admin.execute(sql`update billing_documents set status = ${status} where id = ${id}`);

describe("Document status changed", () => {
  it("starts automations for the document's contact, by kind and status; paid means the payment", async () => {
    const invoicePaid = await workflow("Invoice paid", { type: "document_status_changed", kind: "invoice", status: "paid" });
    const contractPaid = await workflow("Contract paid", { type: "document_status_changed", kind: "contract", status: "paid" });
    const signed = await workflow("Contract signed", { type: "document_status_changed", kind: "contract", status: "signed" });
    const accepted = await workflow("Anything accepted", { type: "document_status_changed", kind: null, status: "accepted" });
    const anyChange = await workflow("Any proposal change", { type: "document_status_changed", kind: "proposal", status: null });

    const contactId = (await as((tx) => createContact(tx, scope(), { firstName: "Ravi", email: "ravi@example.com" }))).id;
    const proposal = await as((tx) => createDocument(tx, scope(), { kind: "proposal", contactId, lines: [{ name: "Website", qty: 1, unitPrice: 100_000, rate: 18 }] }));
    const contract = await as((tx) => createDocument(tx, scope(), { kind: "contract", contactId, lines: [{ name: "Retainer", qty: 1, unitPrice: 100_000, rate: 18 }] }));
    const invoice = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId, lines: [{ name: "Ads", qty: 1, unitPrice: 100_000, rate: 18 }] }));
    const noContact = await as((tx) => createDocument(tx, scope(), { kind: "proposal", lines: [{ name: "X", qty: 1, unitPrice: 100, rate: 0 }] }));

    await setStatus(proposal, "sent");
    expect(await enrolled(anyChange)).toBe(1);
    await t.admin.execute(sql`delete from workflow_enrollments where workflow_id = ${anyChange}`);
    await setStatus(proposal, "accepted");
    expect([await enrolled(accepted), await enrolled(anyChange)]).toEqual([1, 1]);
    await setStatus(noContact, "sent"); // no contact: nothing to start
    expect(await enrolled(anyChange)).toBe(1);

    await setStatus(contract, "sent");
    await setStatus(contract, "signed");
    expect([await enrolled(signed), await enrolled(contractPaid)]).toEqual([1, 0]);
    // A signed contract paid: its status stays "signed", the payment still counts.
    await as((tx) => recordDocumentPayment(tx, subAccountId, contract, { method: "bank", reference: "UTR1", paidOn: "2026-12-01" }));
    expect([await enrolled(contractPaid), await enrolled(invoicePaid), await enrolled(signed)]).toEqual([1, 0, 1]);

    await setStatus(invoice, "sent");
    await as((tx) => recordDocumentPayment(tx, subAccountId, invoice, { method: "upi", reference: "UPI1", paidOn: "2026-12-02" }));
    expect(await enrolled(invoicePaid)).toBe(1);
  });
});
