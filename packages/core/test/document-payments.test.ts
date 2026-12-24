import { billingDocuments, contacts, domains, invoices, orders, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  confirmOrder,
  connectEmailChannel,
  connectPaymentAccount,
  createAgency,
  createContact,
  createDocument,
  createSubAccount,
  getDocument,
  getPublicDocument,
  paidDocumentEmail,
  publishDocument,
  respondToDocument,
  runDocumentEmails,
  saveBillingSettings,
  saveTaxProfile,
  startDocumentCheckout,
  startDocumentPayment,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let contactId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const tokenOf = (link: string) => link.split("/").pop()!;
const ORIGIN = "https://crm.example.com";
const mails: { to?: unknown; subject?: unknown; text?: unknown }[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<d${mails.length}@test>` }) });

let seq = 0;
const created: string[] = [];
/** A fake Razorpay: payment links that are paid when asked. */
const fakeRzp = (async (url: string, init?: RequestInit) => {
  if (url.endsWith("/v1/payment_links")) {
    created.push(String(init?.body ?? ""));
    return Response.json({ id: `plink_d${++seq}`, short_url: `https://rzp.io/i/d${seq}` });
  }
  const link = url.match(/payment_links\/(plink_\w+)$/)?.[1];
  if (link) return Response.json({ id: link, status: "paid", payments: [{ payment_id: `pay_${link}`, status: "captured" }] });
  return Response.json({});
}) as unknown as typeof fetch;

const lines = [{ name: "Website build", qty: 1, unitPrice: 5_000_000, rate: 18 }];

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
  await as((tx) => saveTaxProfile(tx, { agencyId, subAccountId }, { gstin: "27ABCDE1234F1Z0", legalName: "ASR Media Pvt Ltd", address: "Pune", hsnSac: "998361", gstRate: 18, invoicePrefix: "ASR" }));
  await as((tx) => saveBillingSettings(tx, { agencyId, subAccountId }, { invoicePrefix: "INV-", invoiceNext: 33, nonGstPrefix: "BILL-", nonGstNext: 1 }));
  await as((tx) => connectEmailChannel(tx, scope(), { address: "billing@asr.test", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  contactId = (await as((tx) => createContact(tx, scope(), { firstName: "Ravi", lastName: "Kumar", email: "ravi@client.test", phone: "+919811111111" }))).id;
});
afterAll(async () => {
  await t?.cleanup();
});

const doc = async (id: string) => (await t.admin.select().from(billingDocuments).where(eq(billingDocuments.id, id)))[0]!;
const orderOf = async (documentId: string) => (await t.admin.select().from(orders).where(eq(orders.documentId, documentId)))[0];

describe("paying a document online", () => {
  it("needs the payment link turned on and a connected Razorpay account", async () => {
    const id = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId, lines, paymentLink: false }));
    const link = await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    expect((await service((tx) => getPublicDocument(tx, tokenOf(link))))!.payOnline).toBe(false);
    await expect(service((tx) => startDocumentPayment(tx, tokenOf(link), ORIGIN, fakeRzp))).rejects.toThrow("can't be paid online");

    // Turned on, but no payment account yet.
    await t.admin.update(billingDocuments).set({ paymentLink: true }).where(eq(billingDocuments.id, id));
    expect((await service((tx) => getPublicDocument(tx, tokenOf(link))))!.payOnline).toBe(false);

    await as((tx) => connectPaymentAccount(tx, scope(), { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1", webhookSecret: "whsec" }, async () => {}));
    expect((await service((tx) => getPublicDocument(tx, tokenOf(link))))!.payOnline).toBe(true);
    // A bad link never reaches the provider.
    await expect(service((tx) => startDocumentPayment(tx, "nope", ORIGIN, fakeRzp))).rejects.toThrow("isn't valid");
  });

  it("an accepted estimate is paid with Razorpay: it's marked paid and a paid GST invoice with the next number is emailed", async () => {
    const id = await as((tx) => createDocument(tx, scope(), { kind: "estimate", contactId, lines, paymentLink: true }));
    const link = await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    const token = tokenOf(link);
    // Not before it's accepted.
    expect((await service((tx) => getPublicDocument(tx, token)))!.payOnline).toBe(false);
    await expect(service((tx) => startDocumentPayment(tx, token, ORIGIN, fakeRzp))).rejects.toThrow("can't be paid online");
    expect(await service((tx) => respondToDocument(tx, token, { accept: true, name: "Ravi Kumar" }))).toBe("accepted");
    expect((await service((tx) => getPublicDocument(tx, token)))!.payOnline).toBe(true);

    const before = created.length;
    const url = await service((tx) => startDocumentPayment(tx, token, ORIGIN, fakeRzp));
    expect(url).toMatch(/^https:\/\/rzp\.io\/i\/d\d+$/);
    expect(created.length).toBe(before + 1);
    const sent = JSON.parse(created.at(-1)!);
    expect(sent).toMatchObject({ amount: 5_900_000, currency: "INR", customer: { email: "ravi@client.test" } });
    expect(sent.callback_url).toMatch(new RegExp(`^${ORIGIN}/pay/return\\?order=`));
    // Pressing Pay again opens the same payment page.
    expect(await service((tx) => startDocumentPayment(tx, token, ORIGIN, fakeRzp))).toBe(url);
    expect(created.length).toBe(before + 1);

    const order = (await orderOf(id))!;
    expect(order).toMatchObject({ status: "pending", amount: 5_900_000, contactId, productId: null });
    await service((tx) => confirmOrder(tx, order.id, fakeRzp));

    const estimate = await doc(id);
    expect(estimate).toMatchObject({ status: "accepted", paidAmount: 5_900_000, paymentMethod: "razorpay" });
    expect(estimate.paidAt).toBeTruthy();
    const [invoice] = await t.admin.select().from(billingDocuments).where(and(eq(billingDocuments.sourceDocumentId, id), eq(billingDocuments.kind, "invoice")));
    expect(invoice).toMatchObject({ status: "paid", number: "INV-34", gstMode: "gst", total: 5_900_000, contactId, autoEmail: true, paymentMethod: "razorpay" });
    expect(invoice!.emailedAt).toBeNull();
    // The document is the invoice: no separate checkout invoice, and the payment is on the same contact.
    expect(await t.admin.select().from(invoices).where(eq(invoices.orderId, order.id))).toHaveLength(0);
    const [c] = await t.admin.select().from(contacts).where(eq(contacts.id, contactId));
    expect(c!.tags).toContain("customer");
    expect(await t.admin.select({ id: contacts.id }).from(contacts).where(eq(contacts.subAccountId, subAccountId))).toHaveLength(1);
    // Confirming twice changes nothing.
    await service((tx) => confirmOrder(tx, order.id, fakeRzp));
    expect(await t.admin.select().from(billingDocuments).where(eq(billingDocuments.sourceDocumentId, id))).toHaveLength(1);
    expect((await service((tx) => getPublicDocument(tx, token)))!.payOnline).toBe(false);

    // The tick emails it once, from the account's own address.
    expect(await runDocumentEmails(service, { deps: { transport }, origin: ORIGIN })).toEqual({ due: 1, sent: 1 });
    expect(mails.at(-1)).toMatchObject({ to: "ravi@client.test", subject: "Invoice INV-34 from ASR Media (paid)" });
    expect(String(mails.at(-1)!.text)).toContain(`${ORIGIN}/doc/`);
    expect((await doc(invoice!.id)).emailedAt).toBeTruthy();
    expect(await runDocumentEmails(service, { deps: { transport }, origin: ORIGIN })).toEqual({ due: 0, sent: 0 });
    // The client's copy shows it paid by Razorpay.
    expect((await as((tx) => getDocument(tx, subAccountId, invoice!.id)))!.paidAt).toBeTruthy();
  });

  it("a non-GST invoice paid online turns paid itself, keeps its own number and is emailed", async () => {
    const id = await as((tx) => createDocument(tx, scope(), { kind: "invoice", gstMode: "non_gst", contactId, lines, paymentLink: true }));
    const link = await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    await service((tx) => startDocumentPayment(tx, tokenOf(link), ORIGIN, fakeRzp));
    const order = (await orderOf(id))!;
    expect(order.amount).toBe(5_000_000);
    await service((tx) => confirmOrder(tx, order.id, fakeRzp));
    expect(await doc(id)).toMatchObject({ status: "paid", number: "BILL-1", paymentMethod: "razorpay", autoEmail: true });
    expect(await t.admin.select().from(billingDocuments).where(eq(billingDocuments.sourceDocumentId, id))).toHaveLength(0);
    expect(await runDocumentEmails(service, { deps: { transport }, origin: ORIGIN })).toEqual({ due: 1, sent: 1 });
    expect(mails.at(-1)).toMatchObject({ subject: "Invoice BILL-1 from ASR Media (paid)" });
  });

  it("documents whose contact has no email are skipped, not retried", async () => {
    const noEmail = (await as((tx) => createContact(tx, scope(), { firstName: "Asha", phone: "+919822222222" }))).id;
    const id = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId: noEmail, lines, paymentLink: true }));
    const link = await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    await service((tx) => startDocumentPayment(tx, tokenOf(link), ORIGIN, fakeRzp));
    const pending = (await orderOf(id))!;
    await service((tx) => confirmOrder(tx, pending.id, fakeRzp));
    expect(await runDocumentEmails(service, { deps: { transport }, origin: ORIGIN })).toEqual({ due: 0, sent: 0 });
    expect((await doc(id)).emailedAt).toBeTruthy();
  });

  it("writes the paid email in plain words", () => {
    const e = paidDocumentEmail({ kind: "invoice", number: "INV-40", total: 118_000, currency: "INR", business: "ASR Media", first_name: " " }, "https://x.test/doc/abc");
    expect(e.subject).toBe("Invoice INV-40 from ASR Media (paid)");
    expect(e.body).toContain("Hi there,");
    expect(e.body).toContain("Here is your invoice INV-40, marked paid:\nhttps://x.test/doc/abc");
  });

  it("people can't call the server's functions", async () => {
    const [d] = await t.admin.select({ id: billingDocuments.id }).from(billingDocuments).limit(1);
    await expect(as((tx) => tx.execute(sql`select * from app.document_checkout(${d!.id})`))).rejects.toThrow();
    await expect(as((tx) => tx.execute(sql`select app.create_document_order(gen_random_uuid(), ${d!.id}, 'razorpay', 'x', 'https://x')`))).rejects.toThrow();
    await expect(as((tx) => tx.execute(sql`select * from app.documents_email_due(5)`))).rejects.toThrow();
    await expect(as((tx) => tx.execute(sql`select app.document_mark_emailed(${d!.id})`))).rejects.toThrow();
    await expect(as((tx) => tx.execute(sql`select app.document_paid_invoice(${d!.id})`))).rejects.toThrow();
  });
});

describe("the gateway's own window", () => {
  it("opens in Razorpay's window, and pressing Pay again opens the same payment", async () => {
    const id = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId, lines, paymentLink: true }));
    const token = tokenOf(await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN)));
    let made = 0;
    const f = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/orders")) return Response.json({ id: `order_doc${++made}`, status: "created" });
      if (/v1\/orders\/order_doc\d+$/.test(url)) return Response.json({ id: "order_doc1", status: "created", amount: 5_900_000 });
      if (/v1\/orders\/order_doc\d+\/payments$/.test(url)) return Response.json({ items: [] });
      return fakeRzp(url, init);
    }) as unknown as typeof fetch;
    const open = () => service((tx) => startDocumentCheckout(tx, token, ORIGIN, { popup: true }, f));
    const first = await open();
    expect(first).toMatchObject({ popup: { gateway: "razorpay", options: { order_id: "order_doc1", amount: 5_900_000, name: "ASR Media", prefill: { name: "Ravi Kumar", email: "ravi@client.test", contact: "+919811111111" } } } });
    const second = await open();
    expect(second).toMatchObject({ orderId: first.orderId, popup: { options: { order_id: "order_doc1" } } });
    expect(made).toBe(1);
  });
});

// docs/FUNNELS.md "Links in messages on the client's domain".
describe("on the client's own domain", () => {
  it.each([["active", "https://www.own-site.test"], ["pending", ORIGIN]])("the paid invoice's email with the domain %s", async (status, origin) => {
    await runDocumentEmails(service, { deps: { transport }, origin: ORIGIN }); // the ones waiting from the tests above
    await t.admin.insert(domains).values({ agencyId, subAccountId, hostname: "www.own-site.test", status });
    const id = await as((tx) => createDocument(tx, scope(), { kind: "invoice", gstMode: "non_gst", contactId, lines, paymentLink: true }));
    const link = await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    expect(link.startsWith(`${origin}/doc/`)).toBe(true);
    await service((tx) => startDocumentPayment(tx, tokenOf(link), ORIGIN, fakeRzp));
    await service(async (tx) => confirmOrder(tx, (await orderOf(id))!.id, fakeRzp));
    expect(await runDocumentEmails(service, { deps: { transport }, origin: ORIGIN })).toEqual({ due: 1, sent: 1 });
    expect(String(mails.at(-1)!.text)).toContain(`${origin}/doc/`);
    if (status === "active") expect(String(mails.at(-1)!.text)).not.toContain(ORIGIN);
    await t.admin.delete(domains).where(eq(domains.hostname, "www.own-site.test"));
  });
});
