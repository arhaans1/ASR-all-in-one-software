import { domains, withService, withUser, type UserTx } from "@asr/db";
import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  confirmOrder,
  connectEmailChannel,
  connectPaymentAccount,
  createAgency,
  createProduct,
  createSubAccount,
  getCreditNoteForBuyer,
  getInvoiceForBuyer,
  getTaxProfile,
  invoiceEmail,
  invoiceLink,
  creditNoteLink,
  studentOrders,
  listCreditNotes,
  listInvoices,
  processRefund,
  requestRefund,
  runInvoiceEmails,
  saveTaxProfile,
  startCheckout,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let product: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const ORIGIN = "https://crm.example.com";
const profile = { gstin: "27AAPFU0939F1ZV", legalName: "Fit Life Studio LLP", address: "12 FC Road\nPune 411004", hsnSac: "999293", gstRate: 18, invoicePrefix: "FIT" };
const base = { description: null, tags: [], successMessage: null, redirectUrl: null, currency: "INR" as const, provider: "razorpay" as const };
const mails: { to?: unknown; subject?: unknown; text?: unknown }[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<i${mails.length}@test>` }) });
const deps = { transport };

let seq = 0;
const rzp = (async (url: string, init?: RequestInit) => {
  if (url.endsWith("/v1/payment_links")) return Response.json({ id: `plink_e${++seq}`, short_url: "https://rzp.io/i/x" });
  const link = url.match(/payment_links\/(plink_\w+)$/)?.[1];
  if (link) return Response.json({ id: link, status: "paid", payments: [{ payment_id: `pay_${link}`, status: "captured" }] });
  const pay = url.match(/payments\/(pay_\w+)\/refund$/)?.[1];
  if (pay && init?.method === "POST") return Response.json({ id: `rfnd_${++seq}`, status: "processed", amount: JSON.parse(String(init.body)).amount });
  return Response.json({});
}) as unknown as typeof fetch;

const buy = async (email = "asha@buyer.test") => {
  const { orderId } = await service((tx) => startCheckout(tx, product, { name: "Asha Rao", email, phone: "" }, "https://app.test", rzp));
  await service((tx) => confirmOrder(tx, orderId, rzp));
  return orderId;
};
const invoiceOf = async (orderId: string) => (await as((tx) => listInvoices(tx, subAccountId))).find((i) => i.orderId === orderId)!;
const emailedAt = async (table: "invoices" | "credit_notes", id: string) =>
  (await t.admin.execute<{ emailed_at: Date | null }>(sql`select emailed_at from ${sql.identifier(table)} where id = ${id}`))[0]!.emailed_at;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Fit Life" }));
  await as((tx) => connectPaymentAccount(tx, scope(), { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1", webhookSecret: "whsec" }, async () => {}));
  await as((tx) => connectEmailChannel(tx, scope(), { address: "hello@fitlife.test", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  await as((tx) => saveTaxProfile(tx, scope(), profile));
  product = await as((tx) => createProduct(tx, scope(), { ...base, name: "Yoga plan", price: 1180, gstApplicable: true }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("invoice and credit note emails", () => {
  it("emails the buyer their invoice once, with a signed link that opens it", async () => {
    expect(await as((tx) => getTaxProfile(tx, subAccountId))).toMatchObject({ emailBuyers: true });
    const inv = await invoiceOf(await buy());
    expect(await runInvoiceEmails(service, { deps, origin: ORIGIN })).toEqual({ due: 1, sent: 1 });
    const mail = mails.at(-1)!;
    expect(mail).toMatchObject({ to: "asha@buyer.test", subject: `Invoice ${inv.number} from Fit Life` });
    const link = String(mail.text).match(/https:\/\/crm\.example\.com\/invoice\/(\S+)/)?.[1];
    expect(link).toBeTruthy();
    expect(await service((tx) => getInvoiceForBuyer(tx, link!))).toMatchObject({ id: inv.id, total: 118000 });
    expect(await emailedAt("invoices", inv.id)).toBeTruthy();
    // Saved in the contact's conversation, and never sent twice.
    const [msg] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from messages where sub_account_id = ${subAccountId} and subject = ${`Invoice ${inv.number} from Fit Life`}`);
    expect(msg!.n).toBe(1);
    expect(await runInvoiceEmails(service, { deps, origin: ORIGIN })).toEqual({ due: 0, sent: 0 });
  });

  it("emails a credit note when a refund goes through; its link is signed separately", async () => {
    const orderId = await buy("ben@buyer.test");
    await runInvoiceEmails(service, { deps, origin: ORIGIN });
    const refundId = await as((tx) => requestRefund(tx, scope(), orderId, { amount: 500, reason: "Moved cities", revokeAccess: false }));
    expect(await processRefund(service, refundId, rzp)).toMatchObject({ status: "succeeded" });
    const note = (await as((tx) => listCreditNotes(tx, subAccountId))).find((c) => c.refundId === refundId)!;
    expect(await runInvoiceEmails(service, { deps, origin: ORIGIN })).toEqual({ due: 1, sent: 1 });
    const mail = mails.at(-1)!;
    expect(mail).toMatchObject({ to: "ben@buyer.test", subject: `Credit note ${note.number} from Fit Life` });
    expect(String(mail.text)).toContain("Your refund of ₹500.00 has been processed");
    const token = String(mail.text).match(/https:\/\/crm\.example\.com\/credit-note\/(\S+)/)?.[1];
    expect(await service((tx) => getCreditNoteForBuyer(tx, token!))).toMatchObject({ number: note.number, total: 50000, reason: "Moved cities", cancelledAt: null });
    // An invoice link for the same id doesn't open the credit note, and a forged one opens nothing.
    expect(await service((tx) => getInvoiceForBuyer(tx, token!))).toBeNull();
    expect(await service((tx) => getCreditNoteForBuyer(tx, `${note.id}.forged-signature-xxxxx`))).toBeNull();
  });

  it("member portal Purchases: the buyer's own paid orders with their invoice and credit note links", async () => {
    const [ben] = await t.admin.execute<{ contact_id: string }>(sql`select contact_id from orders where sub_account_id = ${subAccountId} and customer ->> 'email' = 'ben@buyer.test'`);
    // A checkout that was never paid isn't a purchase.
    await service((tx) => startCheckout(tx, product, { name: "Ben", email: "ben@buyer.test", phone: "" }, "https://app.test", rzp));
    const orders = await service((tx) => studentOrders(tx, subAccountId, ben!.contact_id));
    expect(orders).toHaveLength(1);
    const [o] = orders;
    expect(o).toMatchObject({ product_name: "Yoga plan", amount: 118000, refunded_amount: 50000, status: "paid", currency: "INR", subscription_seq: null });
    expect(o!.invoice?.number).toMatch(/^FIT/);
    expect(o!.credit_notes).toHaveLength(1);
    // The links are the same signed links the emails carry.
    const invoiceToken = invoiceLink(ORIGIN, o!.invoice!.id).split("/invoice/")[1]!;
    expect(await service((tx) => getInvoiceForBuyer(tx, invoiceToken))).toMatchObject({ id: o!.invoice!.id });
    const noteToken = creditNoteLink(ORIGIN, o!.credit_notes[0]!.id).split("/credit-note/")[1]!;
    expect(await service((tx) => getCreditNoteForBuyer(tx, noteToken))).toMatchObject({ number: o!.credit_notes[0]!.number });
    // Another person, or the same person in another account, sees nothing.
    expect(await service((tx) => studentOrders(tx, subAccountId, randomUUID()))).toEqual([]);
    const other = await as((tx) => createSubAccount(tx, { agencyId, name: "Other" }));
    expect(await service((tx) => studentOrders(tx, other, ben!.contact_id))).toEqual([]);
    // Only the server (after checking the student session) can call it.
    await expect(as((tx) => studentOrders(tx, subAccountId, ben!.contact_id))).rejects.toThrow();
  });

  it("turned off in Business profile, or more than 7 days old: marked done without an email", async () => {
    await as((tx) => saveTaxProfile(tx, scope(), { ...profile, emailBuyers: false }));
    expect(await as((tx) => getTaxProfile(tx, subAccountId))).toMatchObject({ emailBuyers: false });
    const off = await invoiceOf(await buy("cy@buyer.test"));
    const before = mails.length;
    expect(await runInvoiceEmails(service, { deps, origin: ORIGIN })).toEqual({ due: 0, sent: 0 });
    expect(await emailedAt("invoices", off.id)).toBeTruthy();
    // Saving the profile without the setting keeps it as it is.
    await as((tx) => saveTaxProfile(tx, scope(), profile));
    expect(await as((tx) => getTaxProfile(tx, subAccountId))).toMatchObject({ emailBuyers: false });
    await as((tx) => saveTaxProfile(tx, scope(), { ...profile, emailBuyers: true }));

    const old = await invoiceOf(await buy("dev@buyer.test"));
    await t.admin.execute(sql`update invoices set issued_at = now() - interval '8 days' where id = ${old.id}`);
    expect(await runInvoiceEmails(service, { deps, origin: ORIGIN })).toEqual({ due: 0, sent: 0 });
    expect(await emailedAt("invoices", old.id)).toBeTruthy();
    expect(mails.length).toBe(before);
  });

  it("only the server can list or mark them", async () => {
    const denied = (q: ReturnType<typeof sql>) => as((tx) => tx.execute(q)).then(() => "allowed", (e: { cause?: { code?: string }; code?: string }) => e.cause?.code ?? e.code);
    expect(await denied(sql`select * from app.invoice_emails_due(5)`)).toBe("42501");
    expect(await denied(sql`select app.invoice_mark_emailed('invoice', gen_random_uuid())`)).toBe("42501");
    expect(await denied(sql`select * from app.get_credit_note(gen_random_uuid())`)).toBe("42501");
  });

  it("writes both emails in plain words", () => {
    const e = invoiceEmail({ kind: "invoice", first_name: " ", number: "FIT/2026-27/0007", total: 118000, currency: "INR", business: "Fit Life", invoice_number: null }, "https://x.test/invoice/abc");
    expect(e.subject).toBe("Invoice FIT/2026-27/0007 from Fit Life");
    expect(e.body).toContain("Hi there,");
    expect(e.body).toContain("Thank you for your payment of ₹1,180.00. Here is your tax invoice FIT/2026-27/0007:\nhttps://x.test/invoice/abc");
    const n = invoiceEmail({ kind: "credit_note", first_name: "Asha", number: "FIT/CN2627/0001", total: 50000, currency: "INR", business: "Fit Life", invoice_number: "FIT/2026-27/0007" }, "https://x.test/credit-note/abc");
    expect(n.subject).toBe("Credit note FIT/CN2627/0001 from Fit Life");
    expect(n.body).toContain("Hi Asha,");
    expect(n.body).toContain("credit note FIT/CN2627/0001 against invoice FIT/2026-27/0007:\nhttps://x.test/credit-note/abc");
  });
});

// docs/FUNNELS.md "Links in messages on the client's domain".
describe("on the client's own domain", () => {
  const domain = (status: string) => t.admin.update(domains).set({ status }).where(eq(domains.hostname, "www.own-site.test"));
  beforeAll(async () => {
    await t.admin.insert(domains).values({ agencyId, subAccountId, hostname: "www.own-site.test", status: "active" });
  });
  afterAll(async () => {
    await t.admin.delete(domains).where(eq(domains.hostname, "www.own-site.test"));
  });

  it.each([["active", "https://www.own-site.test"], ["pending", ORIGIN]])("GST invoice and credit note links with the domain %s", async (status, origin) => {
    await domain(status);
    await runInvoiceEmails(service, { deps, origin: ORIGIN });
    const orderId = await buy(`${status}@buyer.test`);
    expect(await runInvoiceEmails(service, { deps, origin: ORIGIN })).toEqual({ due: 1, sent: 1 });
    expect(String(mails.at(-1)!.text)).toContain(`${origin}/invoice/`);
    const refundId = await as((tx) => requestRefund(tx, scope(), orderId, { amount: 500, reason: "Moved", revokeAccess: false }));
    await processRefund(service, refundId, rzp);
    expect(await runInvoiceEmails(service, { deps, origin: ORIGIN })).toEqual({ due: 1, sent: 1 });
    expect(String(mails.at(-1)!.text)).toContain(`${origin}/credit-note/`);
    if (status === "active") expect(String(mails.at(-1)!.text)).not.toContain(ORIGIN);
  });
});
