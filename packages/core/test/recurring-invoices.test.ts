import { billingDocuments, billingRecurringInvoices, domains, subAccounts, withService, withUser, type UserTx } from "@asr/db";
import { asc, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  connectEmailChannel,
  createAgency,
  createContact,
  createDocumentTemplate,
  createRecurringInvoice,
  createSubAccount,
  deleteDocumentTemplate,
  deleteRecurringInvoice,
  listRecurringInvoices,
  pauseRecurringInvoice,
  recurringInvoiceEmail,
  recurringLabel,
  resumeRecurringInvoice,
  runRecurringInvoices,
  saveTaxProfile,
  updateRecurringInvoice,
  type TransportFactory,
} from "../src";
import { todayInIndia } from "../src/document-math";

/** Recurring invoices (docs/DOCUMENTS.md "Recurring invoices"). */
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let contactId: string;
let templateId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message);
const ORIGIN = "https://crm.example.com";
const mails: { to?: unknown; subject?: unknown; text?: unknown }[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<r${mails.length}@test>` }) });
const run = () => runRecurringInvoices(service, { deps: { transport }, origin: ORIGIN });

// Invoices are made from 9 am in the account's time zone: pick a zone where it's daytime now, so the test runs at any hour.
const ZONES = ["Asia/Kolkata", "Europe/London", "America/New_York", "Pacific/Honolulu", "Pacific/Kiritimati", "Asia/Tokyo"];
const local = (tz: string) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
};
const zone = ZONES.find((z) => local(z).hour >= 10 && local(z).hour <= 22)!;
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const addMonths = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
};
const today = () => local(zone).date;
/** Starts today in the account's zone (the India-date check is for people; the test moves the dates directly). */
const startToday = async (id: string) => {
  await t.admin.update(billingRecurringInvoices).set({ startOn: today(), nextOn: today() }).where(eq(billingRecurringInvoices.id, id));
};
const invoicesOf = (id: string) => t.admin.select().from(billingDocuments).where(eq(billingDocuments.recurringId, id)).orderBy(asc(billingDocuments.createdAt));
const row = async (id: string) => (await t.admin.select().from(billingRecurringInvoices).where(eq(billingRecurringInvoices.id, id)))[0]!;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
  await t.admin.update(subAccounts).set({ timezone: zone }).where(eq(subAccounts.id, subAccountId));
  await as((tx) => saveTaxProfile(tx, { agencyId, subAccountId }, { gstin: "27ABCDE1234F1Z0", legalName: "ASR Media Pvt Ltd", address: "Pune", hsnSac: "998361", gstRate: 18, invoicePrefix: "ASR" }));
  await as((tx) => connectEmailChannel(tx, scope(), { address: "billing@asr.test", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  contactId = (await as((tx) => createContact(tx, scope(), { firstName: "Ravi", lastName: "Kumar", email: "ravi@client.test", phone: "+919811111111" }))).id;
  templateId = await as((tx) =>
    createDocumentTemplate(tx, scope(), {
      kind: "invoice",
      name: "Monthly retainer",
      title: "Retainer for {{contact.first_name}}, {{right_now.month_name}}",
      lines: [{ name: "Social media management", qty: 1, unitPrice: 2_500_000, rate: 18 }],
      notes: "Thank you, {{contact.first_name | there}}.",
      dueDays: 7,
      paymentLink: true,
    }),
  );
});
afterAll(async () => {
  await t?.cleanup();
});

describe("recurring invoices", () => {
  it("makes the invoice on its date from the template, emails it, and moves to the next month", async () => {
    const id = await as((tx) => createRecurringInvoice(tx, scope(), { templateId, contactId, every: 1, unit: "month", startOn: todayInIndia() }));
    await startToday(id);
    expect(await run()).toEqual({ due: 1, made: 1, sent: 1 });
    const [inv] = await invoicesOf(id);
    const month = new Date(`${today()}T12:00:00Z`).toLocaleString("en-IN", { month: "long", timeZone: zone });
    expect(inv).toMatchObject({
      kind: "invoice",
      status: "sent",
      contactId,
      title: `Retainer for Ravi, ${month}`,
      notes: "Thank you, Ravi.",
      issueDate: today(),
      dueDate: addDays(today(), 7),
      total: 2_950_000,
      paymentLink: true,
    });
    expect(inv!.number).toMatch(/^INV-\d+$/);
    expect(inv!.client).toMatchObject({ email: "ravi@client.test" });
    const mail = mails.at(-1)!;
    expect(mail.to).toBe("ravi@client.test");
    expect(mail.subject).toBe(`Invoice ${inv!.number} from ASR Media`);
    expect(String(mail.text)).toContain(`${ORIGIN}/doc/`);
    expect(String(mail.text)).toContain("₹29,500.00");
    expect(await row(id)).toMatchObject({ count: 1, nextOn: addMonths(today(), 1), lastDocumentId: inv!.id, status: "active" });

    // Nothing more until next month.
    expect(await run()).toEqual({ due: 0, made: 0, sent: 0 });
    const [listed] = await as((tx) => listRecurringInvoices(tx, subAccountId));
    expect(listed).toMatchObject({ templateName: "Monthly retainer", contactName: "Ravi Kumar", lastNumber: inv!.number, count: 1 });
    expect(recurringLabel(listed!.every, listed!.unit)).toBe("Every month");
    await as((tx) => deleteRecurringInvoice(tx, subAccountId, id));
    // The invoice it made stays.
    expect((await t.admin.select().from(billingDocuments).where(eq(billingDocuments.id, inv!.id))).length).toBe(1);
  });

  it("stops after the number of invoices; a draft when not sent automatically", async () => {
    const id = await as((tx) => createRecurringInvoice(tx, scope(), { templateId, contactId, every: 2, unit: "week", startOn: todayInIndia(), maxCount: 1, autoSend: false }));
    await startToday(id);
    const before = mails.length;
    expect(await run()).toEqual({ due: 1, made: 1, sent: 0 });
    expect(mails.length).toBe(before);
    expect((await invoicesOf(id))[0]).toMatchObject({ status: "draft", sentAt: null });
    expect(await row(id)).toMatchObject({ count: 1, status: "ended", nextOn: addDays(today(), 14) });
    expect(await errorOf(as((tx) => resumeRecurringInvoice(tx, subAccountId, id)))).toContain("made all its invoices");

    // Raising the number starts it again from its next date.
    await as((tx) => updateRecurringInvoice(tx, subAccountId, id, { templateId, contactId, every: 2, unit: "week", startOn: today(), maxCount: 3, autoSend: false }));
    expect(await row(id)).toMatchObject({ status: "active", nextOn: addDays(today(), 14) });
    await as((tx) => deleteRecurringInvoice(tx, subAccountId, id));
  });

  it("paused: nothing is made; resumed: missed dates are skipped", async () => {
    const id = await as((tx) => createRecurringInvoice(tx, scope(), { templateId, contactId, every: 1, unit: "week", startOn: todayInIndia() }));
    await as((tx) => pauseRecurringInvoice(tx, subAccountId, id));
    // Its first date was three weeks ago (it was paused all along).
    await t.admin.update(billingRecurringInvoices).set({ startOn: addDays(today(), -21), nextOn: addDays(today(), -21) }).where(eq(billingRecurringInvoices.id, id));
    expect(await run()).toEqual({ due: 0, made: 0, sent: 0 });
    await as((tx) => resumeRecurringInvoice(tx, subAccountId, id));
    // India's date can be a day ahead of the account's: the next date is the first one from India's today.
    const expected = [0, 7].map((n) => addDays(today(), n)).find((d) => d >= todayInIndia())!;
    expect((await row(id)).nextOn).toBe(expected);
    await as((tx) => deleteRecurringInvoice(tx, subAccountId, id));
  });

  it("one that can't be made pauses with the reason; a template in use can't be removed", async () => {
    const nonGstLess = await as((tx) => createDocumentTemplate(tx, scope(), { kind: "invoice", name: "Empty", lines: [] }));
    const id = await as((tx) => createRecurringInvoice(tx, scope(), { templateId: nonGstLess, contactId, startOn: todayInIndia() }));
    await startToday(id);
    expect(await run()).toEqual({ due: 1, made: 0, sent: 0 });
    expect(await row(id)).toMatchObject({ status: "paused", lastError: "The template has no lines.", count: 0 });
    expect(await invoicesOf(id)).toHaveLength(0);
    expect(await errorOf(as((tx) => deleteDocumentTemplate(tx, subAccountId, nonGstLess)))).toBe("A recurring invoice uses this template. Remove that first.");
    await as((tx) => deleteRecurringInvoice(tx, subAccountId, id));
    await as((tx) => deleteDocumentTemplate(tx, subAccountId, nonGstLess));
  });

  it("checks the input", async () => {
    expect(await errorOf(as((tx) => createRecurringInvoice(tx, scope(), { templateId, contactId, startOn: addDays(todayInIndia(), -3) })))).toBe("The first invoice can't be in the past.");
    expect(await errorOf(as((tx) => createRecurringInvoice(tx, scope(), { templateId, contactId, startOn: todayInIndia(), every: 13 })))).toContain("Every 1 to 12");
    const proposal = await as((tx) => createDocumentTemplate(tx, scope(), { kind: "proposal", name: "A proposal", lines: [] }));
    expect(await errorOf(as((tx) => createRecurringInvoice(tx, scope(), { templateId: proposal, contactId, startOn: todayInIndia() })))).toBe("Pick an invoice template.");
  });

  it("writes the email in plain words", () => {
    const m = recurringInvoiceEmail({ first_name: null, number: "INV-9", total: 1_180_000, currency: "INR", due_date: "2027-02-10", business: "Fit Life" }, "https://x.test/doc/a");
    expect(m.subject).toBe("Invoice INV-9 from Fit Life");
    expect(m.body).toBe("Hi there,\n\nHere is invoice INV-9 for ₹11,800.00, due on 10 February 2027. You can see it and pay it here:\nhttps://x.test/doc/a\n\nThank you,\nFit Life");
  });

  it("only the server lists or makes them; the team can't write the count", async () => {
    const denied = (q: ReturnType<typeof sql>) => as((tx) => tx.execute(q)).then(() => "allowed", (e: { cause?: { code?: string }; code?: string }) => e.cause?.code ?? e.code);
    expect(await denied(sql`select * from app.recurring_invoices_due(5)`)).toBe("42501");
    expect(await denied(sql`select * from app.recurring_invoice_issue(gen_random_uuid(), current_date, '{}'::jsonb)`)).toBe("42501");
    expect(await denied(sql`select app.recurring_invoice_failed(gen_random_uuid(), current_date, 'x')`)).toBe("42501");
    const id = await as((tx) => createRecurringInvoice(tx, scope(), { templateId, contactId, startOn: todayInIndia() }));
    expect(await denied(sql`update public.billing_recurring_invoices set count = 5 where id = ${id}`)).toBe("42501");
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

  it.each([["active", "https://www.own-site.test"], ["error", ORIGIN]])("the invoice link with the domain %s", async (status, origin) => {
    await domain(status);
    await run(); // the ones waiting from the tests above
    const id = await as((tx) => createRecurringInvoice(tx, scope(), { templateId, contactId, every: 1, unit: "month", startOn: todayInIndia() }));
    await startToday(id);
    expect(await run()).toEqual({ due: 1, made: 1, sent: 1 });
    expect(String(mails.at(-1)!.text)).toContain(`${origin}/doc/`);
    if (status === "active") expect(String(mails.at(-1)!.text)).not.toContain(ORIGIN);
    await as((tx) => deleteRecurringInvoice(tx, subAccountId, id));
  });
});
