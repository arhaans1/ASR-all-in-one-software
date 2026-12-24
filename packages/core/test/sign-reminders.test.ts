import { billingDocuments, billingDocumentSignReminders, domains, subAccounts, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addDocumentSigner,
  connectEmailChannel,
  createAgency,
  createContact,
  createDocument,
  createSubAccount,
  documentSignReminders,
  getBillingSettings,
  publishDocument,
  respondAsSigner,
  respondToDocument,
  runSignReminders,
  saveBillingSettings,
  setContactDnd,
  signReminderEmail,
  signerLink,
  documentLink,
  updateDocument,
  type TransportFactory,
} from "../src";

/** Reminders to sign for proposals, estimates and contracts (docs/DOCUMENTS.md "Reminders to sign"). */
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let clientId: string;
let partnerId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message);
const ORIGIN = "https://crm.example.com";
const SIG = "signature:v1:M10,10L50,40L90,20L120,60";
const mails: { to?: unknown; subject?: unknown; text?: unknown }[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<r${mails.length}@test>` }) });
const run = () => runSignReminders(service, { deps: { transport }, origin: ORIGIN });
const tokenOf = (link: string) => link.split("/").pop()!;

// Reminders go from 9 am in the account's time zone: pick a zone where it's daytime now, so the test runs at any hour.
const ZONES = ["Asia/Kolkata", "Europe/London", "America/New_York", "Pacific/Honolulu", "Pacific/Kiritimati", "Asia/Tokyo"];
const localHour = (tz: string) => Number(new Intl.DateTimeFormat("en-CA", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(new Date()));
const localDate = (tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
const zone = ZONES.find((z) => localHour(z) >= 10 && localHour(z) <= 22)!;
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Moves a document's sending and its reminders `days` into the past. */
const age = async (id: string, days: number) => {
  await t.admin.execute(sql`update public.billing_document_sign_reminders set sent_at = sent_at - make_interval(days => ${days}), round = round - make_interval(days => ${days}) where document_id = ${id}`);
  await t.admin.update(billingDocuments).set({ sentAt: sql`sent_at - make_interval(days => ${days})` }).where(eq(billingDocuments.id, id));
};
const off = () => t.admin.execute(sql`update public.billing_documents set reminders = false where sub_account_id = ${subAccountId}`);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
  await t.admin.update(subAccounts).set({ timezone: zone }).where(eq(subAccounts.id, subAccountId));
  await as((tx) => connectEmailChannel(tx, scope(), { address: "hello@asr.test", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  clientId = (await as((tx) => createContact(tx, scope(), { firstName: "Ravi", lastName: "Kumar", email: "ravi@client.test" }))).id;
  partnerId = (await as((tx) => createContact(tx, scope(), { firstName: "Priya", lastName: "Shah", email: "priya@client.test" }))).id;
});
afterAll(async () => {
  await t?.cleanup();
});

describe("reminders to sign", () => {
  it("are off until the account turns them on; every 1-14 days, up to 1-5 per person", async () => {
    const id = await as((tx) => createDocument(tx, scope(), { kind: "contract", contactId: clientId, body: "We agree.", gstMode: "non_gst" }));
    await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    await age(id, 5);
    expect(await run()).toEqual({ due: 0, sent: 0 });
    expect(await as((tx) => getBillingSettings(tx, subAccountId))).toMatchObject({ signRemindersEnabled: false, signReminderEvery: 3, signReminderMax: 3 });
    expect(await errorOf(as((tx) => saveBillingSettings(tx, { agencyId, subAccountId }, { signRemindersEnabled: true, signReminderEvery: 0 })))).toContain("1 to 14 days");
    expect(await errorOf(as((tx) => saveBillingSettings(tx, { agencyId, subAccountId }, { signRemindersEnabled: true, signReminderMax: 6 })))).toContain("1 to 5 reminders");
    await off();
  });

  it("reminds the client and each other signer on their own link, every few days up to the limit, until they sign", async () => {
    await as((tx) => saveBillingSettings(tx, { agencyId, subAccountId }, { signRemindersEnabled: true, signReminderEvery: 3, signReminderMax: 2 }));
    const id = await as((tx) => createDocument(tx, scope(), { kind: "contract", contactId: clientId, body: "We agree.", gstMode: "non_gst" }));
    const signerId = await as((tx) => addDocumentSigner(tx, scope(), id, partnerId));
    const link = await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));

    // Sent today: nothing yet. Two days later: still nothing. Three days later: both are reminded once.
    expect(await run()).toEqual({ due: 0, sent: 0 });
    await age(id, 2);
    expect(await run()).toEqual({ due: 0, sent: 0 });
    await age(id, 1);
    const before = mails.length;
    expect(await run()).toEqual({ due: 2, sent: 2 });
    const sent = mails.slice(before);
    const toRavi = sent.find((m) => m.to === "ravi@client.test")!;
    const toPriya = sent.find((m) => m.to === "priya@client.test")!;
    expect(toRavi.subject).toMatch(/^Reminder: please sign contract .+ from ASR Media$/);
    expect(String(toRavi.text)).toContain(link);
    expect(String(toPriya.text)).toContain(signerLink(ORIGIN, signerId));
    expect(String(toPriya.text)).not.toContain(link);
    expect(await run()).toEqual({ due: 0, sent: 0 });
    const listed = await as((tx) => documentSignReminders(tx, id));
    expect(listed.map((r) => [r.signerId, r.n])).toEqual(expect.arrayContaining([[null, 1], [signerId, 1]]));

    // The client signs: only Priya gets the second (and last) reminder.
    expect(await service((tx) => respondToDocument(tx, tokenOf(link), { accept: true, name: "Ravi Kumar", signature: SIG }))).toBe("waiting");
    await age(id, 3);
    const mid = mails.length;
    expect(await run()).toEqual({ due: 1, sent: 1 });
    expect(mails.slice(mid).map((m) => m.to)).toEqual(["priya@client.test"]);
    await age(id, 3);
    expect(await run()).toEqual({ due: 0, sent: 0 });

    // Signed by everyone: nothing more.
    expect(await service((tx) => respondAsSigner(tx, tokenOf(signerLink(ORIGIN, signerId)), { accept: true, name: "Priya Shah", signature: SIG }))).toBe("signed");
    await t.admin.delete(billingDocumentSignReminders).where(eq(billingDocumentSignReminders.documentId, id));
    expect(await run()).toEqual({ due: 0, sent: 0 });
  });

  it("skips documents with reminders off, past their date, or declined; sending again starts over", async () => {
    await off();
    const today = localDate(zone);
    const expired = await as((tx) => createDocument(tx, scope(), { kind: "proposal", contactId: clientId, gstMode: "non_gst", body: "Plan", dueDate: addDays(today, -1) }));
    await as((tx) => publishDocument(tx, subAccountId, expired, ORIGIN));
    const quiet = await as((tx) => createDocument(tx, scope(), { kind: "estimate", contactId: clientId, gstMode: "non_gst", lines: [{ name: "Ads", qty: 1, unitPrice: 10_000, rate: 0 }] }));
    await as((tx) => updateDocument(tx, subAccountId, quiet, { reminders: false }));
    await as((tx) => publishDocument(tx, subAccountId, quiet, ORIGIN));
    await age(expired, 5);
    await age(quiet, 5);
    expect(await run()).toEqual({ due: 0, sent: 0 });

    // A proposal to accept (no signature): "please accept"; declined, it stops; sent again, it starts over.
    const open = await as((tx) => createDocument(tx, scope(), { kind: "proposal", contactId: clientId, gstMode: "non_gst", body: "Plan", dueDate: addDays(today, 30) }));
    const link = await as((tx) => publishDocument(tx, subAccountId, open, ORIGIN));
    await age(open, 3);
    const before = mails.length;
    expect(await run()).toEqual({ due: 1, sent: 1 });
    expect(mails.at(-1)!.subject).toMatch(/^Reminder: please accept proposal/);
    expect(String(mails.at(-1)!.text)).toContain(documentLink(ORIGIN, open));
    expect(mails.length).toBe(before + 1);
    expect(await service((tx) => respondToDocument(tx, tokenOf(link), { accept: false }))).toBe("declined");
    await age(open, 3);
    expect(await run()).toEqual({ due: 0, sent: 0 });
    await as((tx) => publishDocument(tx, subAccountId, open, ORIGIN));
    await age(open, 3);
    expect(await run()).toEqual({ due: 1, sent: 1 });
    expect(await as((tx) => documentSignReminders(tx, open))).toHaveLength(1);

    // Do not disturb (email): claimed but not sent.
    await as((tx) => setContactDnd(tx, scope(), clientId, ["email"]));
    await age(open, 3);
    expect((await run()).sent).toBe(0);
  });

  it("writes a plain reminder with the right button", () => {
    const e = signReminderEmail({ first_name: "Ravi", kind: "estimate", number: "EST-4", requires_signature: true, due_date: "2027-01-10", business: "ASR Media" }, "https://x.test/doc/a");
    expect(e.subject).toBe("Reminder: please sign estimate EST-4 from ASR Media");
    expect(e.body).toContain("It's open until 10 January 2027.");
    expect(e.presentation.button).toEqual({ label: "Review and sign", url: "https://x.test/doc/a" });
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

  it.each([["active", "https://www.own-site.test"], ["pending", ORIGIN]])("the client's and each signer's link with the domain %s", async (status, origin) => {
    await off();
    await domain(status);
    await as((tx) => saveBillingSettings(tx, { agencyId, subAccountId }, { signRemindersEnabled: true, signReminderEvery: 3, signReminderMax: 2 }));
    const person = async (firstName: string) => (await as((tx) => createContact(tx, scope(), { firstName, email: `${firstName}-${status}@client.test`.toLowerCase() }))).id;
    const [client, partner] = [await person("Asha"), await person("Dev")];
    const id = await as((tx) => createDocument(tx, scope(), { kind: "contract", contactId: client, body: "We agree.", gstMode: "non_gst" }));
    await as((tx) => addDocumentSigner(tx, scope(), id, partner));
    await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    await age(id, 3);
    const before = mails.length;
    expect(await run()).toEqual({ due: 2, sent: 2 });
    for (const m of mails.slice(before)) {
      expect(String(m.text)).toContain(`${origin}/doc/`);
      if (status === "active") expect(String(m.text)).not.toContain(ORIGIN);
    }
    await off();
  });
});
