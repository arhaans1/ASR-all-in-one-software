import { billingDocuments, contacts, invoices, orders, products, subscriptions, withService, withUser, type UserTx } from "@asr/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  connectEmailChannel,
  connectPaymentAccount,
  createAgency,
  createContact,
  createDocument,
  createSubAccount,
  documentRecurring,
  getPublicDocument,
  publishDocument,
  respondToDocument,
  runDocumentEmails,
  saveBillingSettings,
  saveTaxProfile,
  startDocumentPayment,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let contactId: string;
let retainerId: string;
let instalmentId: string;
let yearlyId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const tokenOf = (link: string) => link.split("/").pop()!;
const ORIGIN = "https://crm.example.com";
const mails: { to?: unknown; subject?: unknown; text?: unknown }[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<s${mails.length}@test>` }) });

let seq = 0;
const calls: { url: string; body: Record<string, unknown> }[] = [];
/** A fake Razorpay: plans and subscriptions. */
const fakeRzp = (async (url: string, init?: RequestInit) => {
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
  calls.push({ url, body });
  if (url.endsWith("/v1/plans")) return Response.json({ id: `plan_d${++seq}` });
  if (url.endsWith("/v1/subscriptions")) return Response.json({ id: `sub_d${++seq}`, short_url: `https://rzp.io/i/s${seq}` });
  return Response.json({});
}) as unknown as typeof fetch;

/** A charge as the Razorpay webhook records it (the same function recordCharge calls). */
const charge = (providerSubId: string, paymentId: string, amount: number) =>
  service((tx) => tx.execute(sql`select * from app.subscription_charged(${subAccountId}, 'razorpay', ${providerSubId}, null, ${paymentId}, ${paymentId}, ${amount}, null)`));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
  await as((tx) => saveTaxProfile(tx, { agencyId, subAccountId }, { gstin: "27ABCDE1234F1Z0", legalName: "ASR Media Pvt Ltd", address: "Pune", hsnSac: "998361", gstRate: 18, invoicePrefix: "ASR" }));
  await as((tx) => saveBillingSettings(tx, { agencyId, subAccountId }, { invoicePrefix: "INV-", invoiceNext: 33, nonGstPrefix: "BILL-", nonGstNext: 1 }));
  await as((tx) => connectEmailChannel(tx, scope(), { address: "billing@asr.test", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  await as((tx) => connectPaymentAccount(tx, scope(), { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1", webhookSecret: "whsec" }, async () => {}));
  contactId = (await as((tx) => createContact(tx, scope(), { firstName: "Ravi", lastName: "Kumar", email: "ravi@client.test", phone: "+919811111111" }))).id;
  const base = { agencyId, subAccountId, currency: "INR", provider: "razorpay" } as const;
  [{ id: retainerId }, { id: instalmentId }, { id: yearlyId }] = (await t.admin
    .insert(products)
    .values([
      { ...base, name: "Ads retainer", amount: 2_000_000, billing: "subscription", billingInterval: "month", billingIntervalCount: 1 },
      { ...base, name: "Course in 3 parts", amount: 500_000, billing: "instalments", billingInterval: "month", billingIntervalCount: 1, instalmentCount: 3 },
      { ...base, name: "Yearly hosting", amount: 600_000, billing: "subscription", billingInterval: "year", billingIntervalCount: 1 },
    ])
    .returning({ id: products.id })) as [{ id: string }, { id: string }, { id: string }];
});
afterAll(async () => {
  await t?.cleanup();
});

const accepted = async (input: Omit<Parameters<typeof createDocument>[2], "kind">) => {
  const id = await as((tx) => createDocument(tx, scope(), { ...input, kind: "estimate", contactId, paymentLink: true }));
  const token = tokenOf(await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN)));
  await service((tx) => respondToDocument(tx, token, { accept: true, name: "Ravi Kumar" }));
  return { id, token };
};
const chargeInvoices = (estimateId: string) =>
  t.admin
    .select()
    .from(billingDocuments)
    .where(and(eq(billingDocuments.sourceDocumentId, estimateId), eq(billingDocuments.kind, "invoice")))
    .orderBy(asc(billingDocuments.createdAt));

describe("recurring estimates", () => {
  it("an accepted estimate with a monthly product starts a Razorpay subscription; each charge makes a paid GST invoice", async () => {
    const { id, token } = await accepted({
      title: "Growth plan",
      lines: [
        { productId: retainerId, name: "Ads retainer", qty: 1, unitPrice: 2_000_000, rate: 18 },
        { name: "Account setup", qty: 1, unitPrice: 1_000_000, rate: 18 },
      ],
    });
    const pub = (await service((tx) => getPublicDocument(tx, token)))!;
    expect(pub.recurring).toEqual({ billing: "subscription", interval: "month", intervalCount: 1, totalCount: null, amount: 2_360_000, oneTime: 1_180_000, firstAmount: 3_540_000 });
    expect(pub.payOnline).toBe(true);

    const url = await service((tx) => startDocumentPayment(tx, token, ORIGIN, fakeRzp));
    expect(url).toMatch(/^https:\/\/rzp\.io\/i\/s\d+$/);
    const plan = calls.find((c) => c.url.endsWith("/v1/plans"))!;
    expect(plan.body).toMatchObject({ period: "monthly", interval: 1, item: { amount: 2_360_000, currency: "INR" } });
    const created = calls.find((c) => c.url.endsWith("/v1/subscriptions"))!;
    expect(created.body).toMatchObject({ total_count: 120, addons: [{ item: { name: "One-time items", amount: 1_180_000, currency: "INR" } }] });
    // Pressing Pay again opens the same page.
    const before = calls.length;
    expect(await service((tx) => startDocumentPayment(tx, token, ORIGIN, fakeRzp))).toBe(url);
    expect(calls.length).toBe(before);

    const [sub] = await t.admin.select().from(subscriptions).where(eq(subscriptions.documentId, id));
    expect(sub).toMatchObject({ status: "pending", productId: null, contactId, amount: 2_360_000, interval: "month", billing: "subscription", totalCount: null });
    const providerSubId = sub!.providerSubscriptionId!;

    // First charge: setup + retainer.
    await charge(providerSubId, "pay_1", 3_540_000);
    let inv = await chargeInvoices(id);
    expect(inv).toHaveLength(1);
    expect(inv[0]).toMatchObject({ status: "paid", number: "INV-33", gstMode: "gst", total: 3_540_000, paidAmount: 3_540_000, paymentMethod: "razorpay", paymentReference: "pay_1", autoEmail: true, contactId, title: "Growth plan · payment 1" });
    expect(inv[0]!.lines).toHaveLength(2);
    const est = (await t.admin.select().from(billingDocuments).where(eq(billingDocuments.id, id)))[0]!;
    expect(est).toMatchObject({ status: "accepted", paidAmount: 3_540_000, paymentMethod: "razorpay" });
    expect((await service((tx) => getPublicDocument(tx, token)))!.payOnline).toBe(false);

    // Renewal: the retainer only, the next number.
    await charge(providerSubId, "pay_2", 2_360_000);
    await charge(providerSubId, "pay_2", 2_360_000); // the webhook again: nothing new
    inv = await chargeInvoices(id);
    expect(inv).toHaveLength(2);
    expect(inv[1]).toMatchObject({ number: "INV-34", total: 2_360_000, paymentReference: "pay_2", title: "Growth plan · payment 2" });
    expect(inv[1]!.lines).toHaveLength(1);

    // The orders are the estimate's: no checkout invoices, the same contact, the subscription active.
    const ords = await t.admin.select().from(orders).where(eq(orders.subscriptionId, sub!.id));
    expect(ords.map((o) => [o.documentId, o.contactId, o.status])).toEqual([
      [id, contactId, "paid"],
      [id, contactId, "paid"],
    ]);
    expect(await t.admin.select().from(invoices).where(eq(invoices.orderId, ords[0]!.id))).toHaveLength(0);
    expect(await t.admin.select({ id: contacts.id }).from(contacts).where(eq(contacts.subAccountId, subAccountId))).toHaveLength(1);
    const team = await as((tx) => documentRecurring(tx, subAccountId, id));
    expect(team.subscription).toMatchObject({ status: "active", paidCount: 2 });

    // Both invoices are emailed once.
    expect(await runDocumentEmails(service, { deps: { transport }, origin: ORIGIN })).toEqual({ due: 2, sent: 2 });
    expect(mails.map((m) => m.subject)).toEqual(["Invoice INV-33 from ASR Media (paid)", "Invoice INV-34 from ASR Media (paid)"]);
    expect(await runDocumentEmails(service, { deps: { transport }, origin: ORIGIN })).toEqual({ due: 0, sent: 0 });
  });

  it("a non-GST estimate with instalments makes non-GST bills, and Razorpay gets the number of payments", async () => {
    const { id, token } = await accepted({ gstMode: "non_gst", lines: [{ productId: instalmentId, name: "Course in 3 parts", qty: 1, unitPrice: 500_000, rate: 18 }] });
    expect((await service((tx) => getPublicDocument(tx, token)))!.recurring).toMatchObject({ billing: "instalments", totalCount: 3, amount: 500_000, oneTime: 0 });
    await service((tx) => startDocumentPayment(tx, token, ORIGIN, fakeRzp));
    const created = calls.filter((c) => c.url.endsWith("/v1/subscriptions")).at(-1)!;
    expect(created.body.total_count).toBe(3);
    expect(created.body.addons).toBeUndefined();
    const [sub] = await t.admin.select().from(subscriptions).where(eq(subscriptions.documentId, id));
    await charge(sub!.providerSubscriptionId!, "pay_i1", 500_000);
    const [inv] = await chargeInvoices(id);
    expect(inv).toMatchObject({ number: "BILL-1", gstMode: "non_gst", total: 500_000, cgst: 0, sgst: 0, igst: 0, status: "paid" });
  });

  it("recurring products with different billing periods can't be paid online, and never as a one-off link", async () => {
    const { id, token } = await accepted({
      lines: [
        { productId: retainerId, name: "Ads retainer", qty: 1, unitPrice: 2_000_000, rate: 18 },
        { productId: yearlyId, name: "Yearly hosting", qty: 1, unitPrice: 600_000, rate: 18 },
      ],
    });
    const pub = (await service((tx) => getPublicDocument(tx, token)))!;
    expect(pub.recurring).toEqual({ error: "All recurring items need the same billing period" });
    expect(pub.payOnline).toBe(false);
    await expect(service((tx) => startDocumentPayment(tx, token, ORIGIN, fakeRzp))).rejects.toThrow("can't be paid online");
    // Nor through the one-off payment link.
    await expect(service((tx) => tx.execute(sql`select app.create_document_order(gen_random_uuid(), ${id}, 'razorpay', 'plink_x', 'https://x')`))).rejects.toThrow();
  });

  it("people can't call the server's functions", async () => {
    const [d] = await t.admin.select({ id: billingDocuments.id }).from(billingDocuments).limit(1);
    await expect(as((tx) => tx.execute(sql`select app.create_document_subscription(gen_random_uuid(), ${d!.id}, 'razorpay', 'sub_x', 'sub_x', 'https://x')`))).rejects.toThrow();
    await expect(as((tx) => tx.execute(sql`select app.document_charge_invoice(gen_random_uuid())`))).rejects.toThrow();
  });
});
