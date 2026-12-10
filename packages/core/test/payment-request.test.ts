import { billingDocuments, paymentAccounts, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { canRequestPayment, createAgency, createContact, createPaymentRequest, createSubAccount, saveTaxProfile } from "../src";

// "Request payment" in the inbox and the MCP (docs/CONVERSATIONS.md "Request a payment"): a one-line invoice for the
// contact, marked sent, whose link and a ready message come back.
let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
let contactId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, who = owner) => withUser(t.admin, { sub: who }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const ORIGIN = "https://crm.example.test";
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
  contactId = (await as((tx) => createContact(tx, scope(), { firstName: "Ravi", email: "ravi@example.com", phone: "+919811111111" }))).id;
});
afterAll(async () => {
  await t?.cleanup();
});

describe("payment requests", () => {
  it("makes a sent, non-GST invoice with bank details when no gateway is connected", async () => {
    expect(await as((tx) => canRequestPayment(tx, subAccountId))).toBe(true);
    expect(await as((tx) => canRequestPayment(tx, subAccountId), outsider)).toBe(false);

    const r = await as((tx) => createPaymentRequest(tx, scope(), contactId, { description: "Coaching call", amount: "2000", gstRate: 0 }, ORIGIN));
    expect(r.online).toBe(false);
    expect(r.total).toBe(200_000);
    expect(r.link.startsWith(`${ORIGIN}/doc/`)).toBe(true);
    expect(r.message).toContain("Coaching call");
    expect(r.message).toContain("2,000.00");
    expect(r.message).toContain(r.link);
    const [doc] = await t.admin.select().from(billingDocuments).where(eq(billingDocuments.id, r.documentId));
    expect(doc).toMatchObject({ kind: "invoice", status: "sent", gstMode: "non_gst", contactId, paymentLink: false, title: "Coaching call", number: r.number });
    expect(doc!.lines).toMatchObject([{ name: "Coaching call", qty: 1, unitPrice: 200_000, rate: 0 }]);
  });

  it("adds GST on top and a pay-online link once a gateway is connected", async () => {
    await as((tx) => saveTaxProfile(tx, { agencyId, subAccountId }, { gstin: "27ABCDE1234F1Z0", legalName: "ASR Media Pvt Ltd", address: "Pune", hsnSac: "998361", gstRate: 18, invoicePrefix: "ASR" }));
    await t.admin.insert(paymentAccounts).values({ agencyId, subAccountId, provider: "razorpay", publicKey: "rzp_test_x", encryptedSecret: "x", keyHint: "…x" });
    const r = await as((tx) => createPaymentRequest(tx, scope(), contactId, { description: "Workshop seat", amount: 999.5, gstRate: 18 }, ORIGIN));
    expect(r.online).toBe(true);
    expect(r.total).toBe(117_941); // ₹999.50 + 18% GST, rounded to the paisa
    expect(r.message.startsWith("Here is your payment link for Workshop seat")).toBe(true);
    const [doc] = await t.admin.select().from(billingDocuments).where(eq(billingDocuments.id, r.documentId));
    expect(doc).toMatchObject({ gstMode: "gst", paymentLink: true, status: "sent" });
  });

  it("refuses bad input, other people and unknown contacts, leaving no invoice behind", async () => {
    const before = (await t.admin.select({ id: billingDocuments.id }).from(billingDocuments)).length;
    await expect(as((tx) => createPaymentRequest(tx, scope(), contactId, { description: " ", amount: 10 }, ORIGIN))).rejects.toThrow(/what the payment is for/);
    await expect(as((tx) => createPaymentRequest(tx, scope(), contactId, { description: "Call", amount: 0.5 }, ORIGIN))).rejects.toThrow(/at least 1/);
    await expect(as((tx) => createPaymentRequest(tx, scope(), contactId, { description: "Call", amount: 10.555 }, ORIGIN))).rejects.toThrow(/2 decimal/);
    await expect(as((tx) => createPaymentRequest(tx, scope(), contactId, { description: "Call", amount: 10, gstRate: 7 }, ORIGIN))).rejects.toThrow(/GST rate/);
    await expect(as((tx) => createPaymentRequest(tx, scope(), "00000000-0000-4000-8000-000000000000", { description: "Call", amount: 10 }, ORIGIN))).rejects.toThrow(/Contact not found/);
    await expect(as((tx) => createPaymentRequest(tx, scope(), contactId, { description: "Call", amount: 10 }, ORIGIN), outsider)).rejects.toThrow();
    expect((await t.admin.select({ id: billingDocuments.id }).from(billingDocuments)).length).toBe(before);
  });
});
