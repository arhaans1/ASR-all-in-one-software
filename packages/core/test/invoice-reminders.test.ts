import { billingDocumentReminders, billingDocuments, domains, subAccounts, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  connectEmailChannel,
  createAgency,
  createContact,
  createDocument,
  createSubAccount,
  getBillingSettings,
  getDocument,
  invoiceReminderEmail,
  publishDocument,
  recordDocumentPayment,
  runInvoiceReminders,
  saveBillingSettings,
  saveTaxProfile,
  setContactDnd,
  updateDocument,
  type TransportFactory,
} from "../src";

/** Payment reminders for unpaid invoices (docs/DOCUMENTS.md "Payment reminders"). */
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
const ORIGIN = "https://crm.example.com";
const mails: { to?: unknown; subject?: unknown; text?: unknown }[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<r${mails.length}@test>` }) });
const run = () => runInvoiceReminders(service, { deps: { transport }, origin: ORIGIN });
const lines = [{ name: "Retainer", qty: 1, unitPrice: 1_000_000, rate: 18 }];

// Reminders go from 9 am in the account's time zone: pick a zone where it's daytime now, so the test runs at any hour.
const ZONES = ["Asia/Kolkata", "Europe/London", "America/New_York", "Pacific/Honolulu", "Pacific/Kiritimati", "Asia/Tokyo"];
const local = (tz: string) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
};
const zone = ZONES.find((z) => local(z).hour >= 10 && local(z).hour <= 22)!;
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const today = () => local(zone).date;

/** A sent invoice due `inDays` from today (in the account's zone), sent 10 days ago. */
const invoice = async (inDays: number | null, over: Record<string, unknown> = {}) => {
  const id = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId, lines, dueDate: inDays === null ? undefined : addDays(today(), inDays), ...over }));
  await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
  await t.admin.update(billingDocuments).set({ sentAt: sql`now() - interval '10 days'` }).where(eq(billingDocuments.id, id));
  return id;
};
const sentFor = async (id: string) => t.admin.select().from(billingDocumentReminders).where(eq(billingDocumentReminders.documentId, id));
const clear = () => t.admin.execute(sql`update public.billing_documents set reminders = false where sub_account_id = ${subAccountId}`);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
  await t.admin.update(subAccounts).set({ timezone: zone }).where(eq(subAccounts.id, subAccountId));
  await as((tx) => saveTaxProfile(tx, { agencyId, subAccountId }, { gstin: "27ABCDE1234F1Z0", legalName: "ASR Media Pvt Ltd", address: "Pune", hsnSac: "998361", gstRate: 18, invoicePrefix: "ASR" }));
  await as((tx) => connectEmailChannel(tx, scope(), { address: "billing@asr.test", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  contactId = (await as((tx) => createContact(tx, scope(), { firstName: "Ravi", lastName: "Kumar", email: "ravi@client.test", phone: "+919811111111" }))).id;
});
afterAll(async () => {
  await t?.cleanup();
});

describe("invoice payment reminders", () => {
  it("are off until the account turns them on; the days are picked from a list", async () => {
    const id = await invoice(3);
    expect(await run()).toEqual({ due: 0, sent: 0 });
    expect(await as((tx) => getBillingSettings(tx, subAccountId))).toMatchObject({ remindersEnabled: false, reminderDays: [-3, 0, 3, 7] });
    expect(await errorOf(as((tx) => saveBillingSettings(tx, { agencyId, subAccountId }, { remindersEnabled: true, reminderDays: [2] })))).toContain("Pick the reminder days");
    expect(await errorOf(as((tx) => saveBillingSettings(tx, { agencyId, subAccountId }, { remindersEnabled: true, reminderDays: [] })))).toContain("at least one day");
    await as((tx) => saveBillingSettings(tx, { agencyId, subAccountId }, { remindersEnabled: true, reminderDays: [7, -3, 0, 3, 3] }));
    expect(await as((tx) => getBillingSettings(tx, subAccountId))).toMatchObject({ remindersEnabled: true, reminderDays: [-3, 0, 3, 7] });

    // Due in 3 days: the "3 days before" reminder goes once.
    expect(await run()).toEqual({ due: 1, sent: 1 });
    const mail = mails.at(-1)!;
    expect(mail.to).toBe("ravi@client.test");
    expect(String(mail.subject)).toMatch(/^Reminder: invoice INV-\d+ is due on .+ \(ASR Media\)$/);
    expect(String(mail.text)).toContain("₹11,800.00 on invoice");
    expect(String(mail.text)).toContain("is due in 3 days");
    expect(String(mail.text)).toContain(`${ORIGIN}/doc/`);
    expect(await sentFor(id)).toMatchObject([{ offsetDays: -3, amount: 1_180_000 }]);
    expect(await run()).toEqual({ due: 0, sent: 0 });
    expect((await as((tx) => getDocument(tx, subAccountId, id)))!.remindersSent).toMatchObject([{ offsetDays: -3 }]);
    await clear();
  });

  it("on the due date and after it, a missed day catches up with the latest reminder only", async () => {
    const dueToday = await invoice(0);
    const late = await invoice(-4);
    expect(await run()).toEqual({ due: 2, sent: 2 });
    expect(await sentFor(dueToday)).toMatchObject([{ offsetDays: 0 }]);
    // 4 days late: the "3 days after" reminder (a day late), not the earlier ones, and the email says 4 days.
    expect(await sentFor(late)).toMatchObject([{ offsetDays: 3 }]);
    const overdue = mails.find((m) => String(m.subject).startsWith("Overdue"))!;
    expect(String(overdue.text)).toContain("4 days ago");
    expect(mails.some((m) => String(m.subject).match(/^Invoice \S+ is due today/))).toBe(true);
    // Too late for any day in the window (5 days after the last one): nothing.
    await invoice(-12);
    expect(await run()).toEqual({ due: 0, sent: 0 });
    await clear();
  });

  it("skips invoices that are paid, turned off, without a due date or email, or sent after the reminder day", async () => {
    await invoice(3, { reminders: false });
    await invoice(null);
    const paid = await invoice(3);
    await as((tx) => recordDocumentPayment(tx, subAccountId, paid, { method: "bank" }));
    const draft = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId, lines, dueDate: addDays(today(), 3) }));
    void draft;
    // Sent today: the "3 days before" day isn't after it was sent.
    const fresh = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId, lines, dueDate: addDays(today(), 3) }));
    await as((tx) => publishDocument(tx, subAccountId, fresh, ORIGIN));
    const noEmail = (await as((tx) => createContact(tx, scope(), { firstName: "No", lastName: "Email", phone: "+919822222222" }))).id;
    await invoice(3, { contactId: noEmail });
    expect(await run()).toEqual({ due: 0, sent: 0 });

    // Turned off on one invoice after it was due: it stops.
    const off = await invoice(0);
    await as((tx) => updateDocument(tx, subAccountId, off, { reminders: false }));
    expect(await run()).toEqual({ due: 0, sent: 0 });
    await clear();
  });

  it("with a schedule, reminds about the next unpaid part and what's left of it", async () => {
    const schedule = [
      { percent: 30, dueDate: addDays(today(), -20), label: "Advance" },
      { percent: 70, dueDate: addDays(today(), 3), label: "Balance" },
    ];
    const id = await invoice(null, { paymentSchedule: schedule });
    // The advance (₹3,540) was paid, and ₹1,000 of the balance.
    await as((tx) => recordDocumentPayment(tx, subAccountId, id, { method: "upi", amount: 454_000 }));
    expect(await run()).toEqual({ due: 1, sent: 1 });
    expect(await sentFor(id)).toMatchObject([{ dueDate: addDays(today(), 3), offsetDays: -3, amount: 726_000 }]);
    expect(String(mails.at(-1)!.text)).toContain("₹7,260.00 (Balance) on invoice");
    await clear();
  });

  it("Do not disturb (email) stops the email, and it isn't retried", async () => {
    const quiet = (await as((tx) => createContact(tx, scope(), { firstName: "Quiet", lastName: "One", email: "quiet@client.test" }))).id;
    await as((tx) => setContactDnd(tx, scope(), quiet, ["email"]));
    const id = await invoice(0, { contactId: quiet });
    const before = mails.length;
    expect(await run()).toEqual({ due: 1, sent: 0 });
    expect(mails.length).toBe(before);
    expect(await sentFor(id)).toHaveLength(1);
    expect(await run()).toEqual({ due: 0, sent: 0 });
    await clear();
  });

  it("writes the three kinds of reminder in plain words", () => {
    const base = { first_name: "Asha", number: "INV-7", due_date: "2027-01-10", amount: 1_180_000, currency: "INR", business: "Fit Life", part: null };
    const before = invoiceReminderEmail({ ...base, days: -1 }, "https://x.test/doc/a");
    expect(before.subject).toBe("Reminder: invoice INV-7 is due on 10 January 2027 (Fit Life)");
    expect(before.body).toContain("Hi Asha,\n\nA friendly reminder that ₹11,800.00 on invoice INV-7 is due in 1 day, on 10 January 2027.");
    expect(invoiceReminderEmail({ ...base, days: 0 }, "x").subject).toBe("Invoice INV-7 is due today (Fit Life)");
    const after = invoiceReminderEmail({ ...base, first_name: null, part: "part 2 of 3", days: 7 }, "https://x.test/doc/a");
    expect(after.subject).toBe("Overdue: invoice INV-7 was due on 10 January 2027 (Fit Life)");
    expect(after.body).toContain("Hi there,\n\n₹11,800.00 (part 2 of 3) on invoice INV-7 was due on 10 January 2027, 7 days ago");
  });

  it("only the server lists or claims them", async () => {
    const denied = (q: ReturnType<typeof sql>) => as((tx) => tx.execute(q)).then(() => "allowed", (e: { cause?: { code?: string }; code?: string }) => e.cause?.code ?? e.code);
    expect(await denied(sql`select * from app.document_reminders_due(5)`)).toBe("42501");
    expect(await denied(sql`select app.document_reminder_claim(gen_random_uuid(), current_date, 0, 1)`)).toBe("42501");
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

  it.each([["active", "https://www.own-site.test"], ["pending", ORIGIN]])("the reminder's invoice link with the domain %s", async (status, origin) => {
    await clear();
    await domain(status);
    await as((tx) => saveBillingSettings(tx, { agencyId, subAccountId }, { remindersEnabled: true, reminderDays: [0] }));
    await invoice(0);
    expect(await run()).toEqual({ due: 1, sent: 1 });
    expect(String(mails.at(-1)!.text)).toContain(`${origin}/doc/`);
    if (status === "active") expect(String(mails.at(-1)!.text)).not.toContain(ORIGIN);
    await clear();
  });
});
