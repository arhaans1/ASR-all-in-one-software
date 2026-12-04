import { companies, contactNotes, messagingChannels, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  billingDetailsToken,
  contactBilling,
  createAgency,
  createCompany,
  createContact,
  createSubAccount,
  getBillingDetailsForm,
  getCompany,
  requestBillingDetails,
  submitBillingDetails,
  verifyBillingDetailsToken,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const GSTIN = "27ABCDE1234F1Z0";

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
  await t.admin.insert(messagingChannels).values({ agencyId, subAccountId, kind: "whatsapp_qr", address: "+919800000000", encryptedSecret: "x" });
});
afterAll(async () => {
  await t?.cleanup();
});

describe("billing details links", () => {
  it("are signed per contact and expire after 30 days", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const now = Date.UTC(2026, 11, 1);
    const token = billingDetailsToken(id, now);
    expect(verifyBillingDetailsToken(token, now)).toBe(id);
    expect(verifyBillingDetailsToken(token, now + 29 * 86_400_000)).toBe(id);
    expect(verifyBillingDetailsToken(token, now + 31 * 86_400_000)).toBeNull();
    const [, exp, sig] = token.split(".");
    expect(verifyBillingDetailsToken(`00000000-0000-4000-8000-000000000002.${exp}.${sig}`, now)).toBeNull();
    expect(verifyBillingDetailsToken(`${id}.${(parseInt(exp!, 36) + 999).toString(36)}.${sig}`, now)).toBeNull();
    expect(verifyBillingDetailsToken("nonsense", now)).toBeNull();
  });
});

describe("billing details form", () => {
  it("creates the company, links the contact, fills blanks and prefills documents", async () => {
    const c = await as((tx) => createContact(tx, scope(), { firstName: "Ravi", lastName: "Kumar", phone: "+919811111111" }));
    expect(await as((tx) => contactBilling(tx, subAccountId, c.id))).toMatchObject({ name: "Ravi Kumar", companyId: null, gstin: null, address: null });

    // The team sends the link on WhatsApp.
    const { link, queued } = await as((tx) => requestBillingDetails(tx, scope(), { contactId: c.id, channel: "whatsapp_qr", origin: "https://crm.example.com/" }));
    expect(link).toMatch(/^https:\/\/crm\.example\.com\/billing-details\/[0-9a-f-]{36}\.[0-9a-z]+\.[\w-]{32}$/);
    expect(queued).toMatchObject({ channel: "whatsapp_qr", to: "+919811111111" });
    expect(queued.body).toContain("Hi Ravi");
    expect(queued.body).toContain("ASR Media");
    expect(queued.body).toContain(link);

    const token = link.split("/").pop()!;
    expect(await service((tx) => getBillingDetailsForm(tx, token))).toMatchObject({ business: "ASR Media", name: "Ravi Kumar", companyName: "", phone: "+919811111111", email: "" });

    // A bad GSTIN is refused before anything is saved.
    await expect(service((tx) => submitBillingDetails(tx, token, { companyName: "Kumar Traders", gstin: "27ABCDE1234F1Z9", address: "1 MG Road" }))).rejects.toThrow("GSTIN");
    await expect(service((tx) => submitBillingDetails(tx, token, { companyName: "Kumar Traders", address: "1 MG Road" }))).rejects.toThrow("state");

    expect(
      await service((tx) => submitBillingDetails(tx, token, { companyName: "Kumar Traders", gstin: ` ${GSTIN.toLowerCase()} `, address: "1 MG Road, Pune", stateCode: "29", email: "Accounts@Kumar.in" })),
    ).toBe(true);
    const b = (await as((tx) => contactBilling(tx, subAccountId, c.id)))!;
    // The state and PAN come from the GSTIN.
    expect(b).toMatchObject({ companyName: "Kumar Traders", gstin: GSTIN, pan: "ABCDE1234F", stateCode: "27", address: "1 MG Road, Pune", email: "accounts@kumar.in" });
    const co = (await as((tx) => getCompany(tx, subAccountId, b.companyId!)))!;
    expect(co.contacts.map((x) => x.name)).toEqual(["Ravi Kumar"]);
    expect(co.contacts[0]!.email).toBe("accounts@kumar.in");
    const notes = await t.admin.select({ body: contactNotes.body }).from(contactNotes).where(eq(contactNotes.contactId, c.id));
    expect(notes.map((n) => n.body)).toEqual([`Billing details received from the billing details form: Kumar Traders · GSTIN ${GSTIN} · PAN ABCDE1234F`]);

    // Submitting again updates the same company; a GSTIN left blank keeps the saved one.
    expect(await service((tx) => submitBillingDetails(tx, token, { companyName: "kumar traders", address: "2 FC Road, Pune", stateCode: "27" }))).toBe(true);
    const rows = await t.admin.select().from(companies).where(eq(companies.subAccountId, subAccountId));
    expect(rows.map((r) => [r.name, r.gstin, r.address])).toEqual([["Kumar Traders", GSTIN, "2 FC Road, Pune"]]);

    // An expired or tampered link saves nothing.
    expect(await service((tx) => submitBillingDetails(tx, `${token}x`, { companyName: "X", address: "Y", stateCode: "27" }))).toBe(false);
    expect(await service((tx) => getBillingDetailsForm(tx, `${token}x`))).toBeNull();
  });

  it("links to an existing company of that name, and works without a GSTIN", async () => {
    const coId = await as((tx) => createCompany(tx, { agencyId, subAccountId }, { name: "Mehta Studio", website: "mehta.in" }));
    const c = await as((tx) => createContact(tx, scope(), { firstName: "Neha", email: "neha@example.com" }));
    expect(await service((tx) => submitBillingDetails(tx, billingDetailsToken(c.id), { companyName: " Mehta Studio ", address: "Bandra", stateCode: "27", pan: "abcpm1234q", email: "neha@example.com" }))).toBe(true);
    expect(await as((tx) => contactBilling(tx, subAccountId, c.id))).toMatchObject({ companyId: coId, companyName: "Mehta Studio", gstin: null, pan: "ABCPM1234Q", stateCode: "27" });
    const [row] = await t.admin.select().from(companies).where(eq(companies.id, coId));
    expect(row!.website).toBe("mehta.in");
  });

  it("company GST fields are checked when the team edits them", async () => {
    await expect(as((tx) => createCompany(tx, { agencyId, subAccountId }, { name: "Bad GST", gstin: "27ABCDE1234F1Z1" }))).rejects.toThrow("GSTIN");
    const id = await as((tx) => createCompany(tx, { agencyId, subAccountId }, { name: "Good GST", gstin: "29AAACR5055K1Z3", stateCode: "07" }));
    const [row] = await t.admin.select().from(companies).where(eq(companies.id, id));
    expect([row!.gstin, row!.stateCode, row!.pan]).toEqual(["29AAACR5055K1Z3", "29", "AAACR5055K"]);
  });
});
