import { billingDocumentPayments, billingDocuments, orders, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  confirmOrder,
  connectPaymentAccount,
  createAgency,
  createContact,
  createDocument,
  createSubAccount,
  getDocument,
  getPublicDocument,
  publishDocument,
  saveTaxProfile,
  recordDocumentPayment,
  removeDocumentPayment,
  startDocumentPayment,
  updateDocument,
  voidDocument,
} from "../src";
import { dueNow, scheduleParts } from "../src/document-math";

/** Invoices paid in parts, with or without a payment schedule (docs/DOCUMENTS.md "Partial payments and schedules"). */
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let contactId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message);
const tokenOf = (link: string) => link.split("/").pop()!;
const ORIGIN = "https://crm.example.com";
// ₹10,000 + 18% GST = ₹11,800.
const lines = [{ name: "Retainer", qty: 1, unitPrice: 1_000_000, rate: 18 }];
const doc = async (id: string) => (await t.admin.select().from(billingDocuments).where(eq(billingDocuments.id, id)))[0]!;

let seq = 0;
const asked: { amount: number }[] = [];
const fakeRzp = (async (url: string, init?: RequestInit) => {
  if (url.endsWith("/v1/payment_links")) {
    asked.push(JSON.parse(String(init?.body ?? "{}")));
    return Response.json({ id: `plink_p${++seq}`, short_url: `https://rzp.io/i/p${seq}` });
  }
  const link = url.match(/payment_links\/(plink_\w+)$/)?.[1];
  if (link) return Response.json({ id: link, status: "paid", payments: [{ payment_id: `pay_${link}`, status: "captured" }] });
  return Response.json({});
}) as unknown as typeof fetch;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
  contactId = (await as((tx) => createContact(tx, scope(), { firstName: "Ravi", lastName: "Kumar", email: "ravi@client.test", phone: "+919811111111" }))).id;
  await as((tx) => saveTaxProfile(tx, { agencyId, subAccountId }, { gstin: "27ABCDE1234F1Z0", legalName: "ASR Media Pvt Ltd", address: "Pune", hsnSac: "998361", gstRate: 18, invoicePrefix: "ASR" }));
  await as((tx) => connectPaymentAccount(tx, scope(), { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1", webhookSecret: "whsec" }, async () => {}));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("invoice payments in parts", () => {
  it("records payments in parts; the invoice turns paid once they cover the total, and removing one reopens it", async () => {
    const id = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId, lines }));
    await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    await as((tx) => recordDocumentPayment(tx, subAccountId, id, { method: "upi", amount: 500_000, reference: "UPI-1" }));
    expect(await doc(id)).toMatchObject({ status: "sent", paidAt: null });
    expect(await as((tx) => getDocument(tx, subAccountId, id))).toMatchObject({ amountPaid: 500_000, payments: [{ amount: 500_000, method: "upi", online: false }] });

    // More than what's left is refused, with the amount left.
    expect(await errorOf(as((tx) => recordDocumentPayment(tx, subAccountId, id, { method: "bank", amount: 700_000 })))).toBe("That's more than what's left to pay (₹6,800.00).");
    expect(await errorOf(as((tx) => recordDocumentPayment(tx, subAccountId, id, { method: "razorpay" })))).toContain("Razorpay payments are added by themselves");

    // Left out, the amount is what's left: the invoice is paid.
    await as((tx) => recordDocumentPayment(tx, subAccountId, id, { method: "bank", reference: "NEFT-9" }));
    expect(await doc(id)).toMatchObject({ status: "paid", paidAmount: 1_180_000, paymentMethod: "bank", paymentReference: "NEFT-9" });
    expect(await errorOf(as((tx) => recordDocumentPayment(tx, subAccountId, id, { method: "cash", amount: 100 })))).toBe("This invoice is already paid.");

    const [second] = (await as((tx) => getDocument(tx, subAccountId, id)))!.payments.slice(-1);
    await as((tx) => removeDocumentPayment(tx, subAccountId, id, second!.id));
    expect(await doc(id)).toMatchObject({ status: "sent", paidAt: null, paidAmount: null });
    expect((await as((tx) => getDocument(tx, subAccountId, id)))!.amountPaid).toBe(500_000);
    // The total can't drop below what's been paid.
    expect(await errorOf(as((tx) => updateDocument(tx, subAccountId, id, { lines: [{ ...lines[0]!, unitPrice: 300_000 }] })))).toBe(
      "The total can't be less than what's been paid. Remove a payment first.",
    );
  });

  it("only invoices take a schedule; it has 2-12 parts adding up to 100% with dates in order", async () => {
    const schedule = [
      { percent: 30, dueDate: "2027-01-01", label: "Advance" },
      { percent: 70, dueDate: "2027-02-01", label: "Balance" },
    ];
    expect(await errorOf(as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId, lines, paymentSchedule: [{ ...schedule[0]!, percent: 40 }, schedule[1]!] })))).toContain("100%");
    expect(await errorOf(as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId, lines, paymentSchedule: [schedule[1]!, schedule[0]!] })))).not.toBeNull();
    expect(await errorOf(as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId, lines, paymentSchedule: [schedule[0]!] })))).not.toBeNull();
    // The database checks it too.
    const id = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId, lines }));
    const bad = (s: unknown) => as((tx) => tx.update(billingDocuments).set({ paymentSchedule: s as never }).where(eq(billingDocuments.id, id))).then(() => null, (e: { cause?: { code?: string } }) => e.cause?.code);
    expect(await bad([{ percent: 50, dueDate: "2027-01-01" }, { percent: 49, dueDate: "2027-02-01" }])).toBe("22023");
    expect(await bad([{ percent: 50, dueDate: "2027-03-01" }, { percent: 50, dueDate: "2027-02-01" }])).toBe("22023");
    expect(await bad([{ percent: 100, dueDate: "2027-01-01" }, { percent: 0, dueDate: "2027-02-01" }])).toBe("22023");
    expect(await bad([{ percent: "50", dueDate: "2027-01-01" }, { percent: 50, dueDate: "2027-02-01" }])).toBe("22023");
    const est = await as((tx) => createDocument(tx, scope(), { kind: "estimate", contactId, lines, paymentSchedule: schedule }));
    expect((await doc(est)).paymentSchedule).toBeNull();
    expect(await as((tx) => tx.update(billingDocuments).set({ paymentSchedule: schedule }).where(eq(billingDocuments.id, est))).then(() => null, (e: { cause?: { code?: string } }) => e.cause?.code)).toBe("22023");
  });

  it("with a schedule, the client pays each part online in turn; each payment is recorded once", async () => {
    const schedule = [
      { percent: 30, dueDate: "2027-01-01", label: "Advance" },
      { percent: 70, dueDate: "2027-02-01", label: "Balance" },
    ];
    const id = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId, lines, paymentLink: true, paymentSchedule: schedule }));
    const token = tokenOf(await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN)));
    const pub = (await service((tx) => getPublicDocument(tx, token)))!;
    expect(pub).toMatchObject({ payOnline: true, amountPaid: 0, dueNow: 354_000 });
    expect(pub.schedule).toEqual([
      { percent: 30, dueDate: "2027-01-01", label: "Advance", amount: 354_000, left: 354_000 },
      { percent: 70, dueDate: "2027-02-01", label: "Balance", amount: 826_000, left: 826_000 },
    ]);

    // Part 1, online.
    await service((tx) => startDocumentPayment(tx, token, ORIGIN, fakeRzp));
    expect(asked.at(-1)).toMatchObject({ amount: 354_000 });
    const [first] = await t.admin.select().from(orders).where(eq(orders.documentId, id));
    expect(first).toMatchObject({ amount: 354_000, status: "pending" });
    await service((tx) => confirmOrder(tx, first!.id, fakeRzp));
    await service((tx) => confirmOrder(tx, first!.id, fakeRzp));
    const rows = await t.admin.select().from(billingDocumentPayments).where(eq(billingDocumentPayments.documentId, id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: 354_000, method: "razorpay", orderId: first!.id });
    expect(await doc(id)).toMatchObject({ paidAt: null });
    // An online payment can't be removed by the team, and the invoice can't be voided.
    expect(await errorOf(as((tx) => removeDocumentPayment(tx, subAccountId, id, rows[0]!.id)))).toContain("Online payments are refunded");
    expect(await errorOf(as((tx) => voidDocument(tx, subAccountId, id)))).not.toBeNull();

    // Part 2: a bank transfer of part of it, then the rest online.
    await as((tx) => recordDocumentPayment(tx, subAccountId, id, { method: "bank", amount: 26_000 }));
    expect((await service((tx) => getPublicDocument(tx, token)))!).toMatchObject({ amountPaid: 380_000, dueNow: 800_000 });
    await service((tx) => startDocumentPayment(tx, token, ORIGIN, fakeRzp));
    expect(asked.at(-1)).toMatchObject({ amount: 800_000 });
    const [second] = await t.admin.select().from(orders).where(sql`${orders.documentId} = ${id} and ${orders.status} = 'pending'`);
    await service((tx) => confirmOrder(tx, second!.id, fakeRzp));
    expect(await doc(id)).toMatchObject({ status: "paid", paidAmount: 1_180_000, paymentMethod: "razorpay", autoEmail: true });
    expect((await service((tx) => getPublicDocument(tx, token)))!).toMatchObject({ payOnline: false, dueNow: 0, amountPaid: 1_180_000 });
  });

  it("works out parts the same way as the database", async () => {
    const schedule = [
      { percent: 33.33, dueDate: "2027-01-01" },
      { percent: 33.33, dueDate: "2027-02-01" },
      { percent: 33.34, dueDate: "2027-03-01" },
    ];
    const id = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId, lines: [{ name: "Odd", qty: 1, unitPrice: 847_459, rate: 18 }], paymentSchedule: schedule }));
    await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    const compare = async () => {
      const d = await doc(id);
      const paid = (await as((tx) => getDocument(tx, subAccountId, id)))!.amountPaid;
      const [row] = await t.admin.execute<{ s: unknown; due: number }>(
        sql`select app.document_schedule(d) as s, app.document_due_now(d) as due from public.billing_documents d where d.id = ${id}`,
      );
      expect(row!.s).toEqual(scheduleParts(d.total, schedule, paid)!.map((p) => ({ ...p, label: null })));
      expect(row!.due).toBe(dueNow(d.total, schedule, paid));
      return d.total;
    };
    const total = await compare();
    expect(scheduleParts(total, schedule, 0)!.reduce((a, p) => a + p.amount, 0)).toBe(total);
    await as((tx) => recordDocumentPayment(tx, subAccountId, id, { method: "cash", amount: 400_000 }));
    await compare();
    await as((tx) => recordDocumentPayment(tx, subAccountId, id, { method: "cash" }));
    await compare();
  });
});
