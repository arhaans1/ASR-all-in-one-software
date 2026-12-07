import { billingDocuments, subAccounts, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createDocument, createSubAccount, publishDocument, recordDocumentPayment, studentDocuments, verifyDocumentToken } from "../src";

/** The client portal's "Invoices and documents" (docs/DOCUMENTS.md "In the client portal"). */
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const ORIGIN = "https://crm.example.com";
const LINES = [{ name: "Ads", qty: 1, unitPrice: 10_000, rate: 0 }];

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("documents in the client portal", () => {
  it("lists what was sent to the contact (not drafts, voided ones or anyone else's), newest first, with what's left to pay", async () => {
    const ravi = (await as((tx) => createContact(tx, scope(), { firstName: "Ravi", email: "ravi@client.test" }))).id;
    const priya = (await as((tx) => createContact(tx, scope(), { firstName: "Priya", email: "priya@client.test" }))).id;
    expect(await service((tx) => studentDocuments(tx, subAccountId, ravi))).toEqual([]);

    const draft = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId: ravi, gstMode: "non_gst", lines: LINES }));
    const invoice = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId: ravi, gstMode: "non_gst", lines: LINES, dueDate: "2026-01-10" }));
    const contract = await as((tx) => createDocument(tx, scope(), { kind: "contract", contactId: ravi, gstMode: "non_gst", body: "We agree." }));
    const voided = await as((tx) => createDocument(tx, scope(), { kind: "estimate", contactId: ravi, gstMode: "non_gst", lines: LINES }));
    const other = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId: priya, gstMode: "non_gst", lines: LINES }));
    for (const id of [invoice, contract, voided, other]) await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    await t.admin.update(billingDocuments).set({ status: "void" }).where(eq(billingDocuments.id, voided));
    await t.admin.update(billingDocuments).set({ sentAt: sql`now() - interval '1 day'` }).where(eq(billingDocuments.id, invoice));

    const docs = await service((tx) => studentDocuments(tx, subAccountId, ravi));
    expect(docs.map((d) => d.id)).toEqual([contract, invoice]);
    expect(docs.map((d) => d.id)).not.toContain(draft);
    const inv = docs.find((d) => d.id === invoice)!;
    expect(inv).toMatchObject({ kind: "invoice", status: "sent", total: 10_000, left: 10_000, dueDate: "2026-01-10" });
    expect(verifyDocumentToken(inv.path.replace("/doc/", ""))).toBe(invoice);
    expect(docs.find((d) => d.id === contract)).toMatchObject({ kind: "contract", left: 0, dueDate: null });

    // A part payment leaves the rest to pay; paid in full, nothing.
    await as((tx) => recordDocumentPayment(tx, subAccountId, invoice, { amount: 4_000, method: "upi" }));
    expect((await service((tx) => studentDocuments(tx, subAccountId, ravi))).find((d) => d.id === invoice)!.left).toBe(6_000);
    await as((tx) => recordDocumentPayment(tx, subAccountId, invoice, { amount: 6_000, method: "upi" }));
    expect((await service((tx) => studentDocuments(tx, subAccountId, ravi))).find((d) => d.id === invoice)).toMatchObject({ status: "paid", left: 0 });

    // Another account's portal (or a suspended account) shows nothing.
    const other2 = await as((tx) => createSubAccount(tx, { agencyId, name: "Other" }));
    expect(await service((tx) => studentDocuments(tx, other2, ravi))).toEqual([]);
    await t.admin.update(subAccounts).set({ status: "suspended" }).where(eq(subAccounts.id, subAccountId));
    expect(await service((tx) => studentDocuments(tx, subAccountId, ravi))).toEqual([]);
    await t.admin.update(subAccounts).set({ status: "active" }).where(eq(subAccounts.id, subAccountId));
  });

  it("is only for the server", async () => {
    for (const role of ["anon", "authenticated"]) {
      const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege(${role}, 'app.student_documents(uuid, uuid)', 'execute') as ok`);
      expect(r[0]!.ok).toBe(false);
    }
  });
});
