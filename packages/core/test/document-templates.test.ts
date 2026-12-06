import { billingDocuments, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createContact,
  createCustomValue,
  createDocument,
  createDocumentFromTemplate,
  createDocumentTemplate,
  createSubAccount,
  deleteDocumentTemplate,
  getDocument,
  getDocumentTemplate,
  listDocumentTemplates,
  saveDocumentAsTemplate,
  updateDocument,
  updateDocumentTemplate,
} from "../src";
import { todayInIndia } from "../src/document-math";

/** Document templates (docs/DOCUMENTS.md "Templates"). */
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let contactId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message);
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const lines = [{ name: "Social media for {{contact.first_name | you}}", description: "Posts for {{location.name}}", qty: 1, unitPrice: 2_500_000, rate: 18 }];

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
  contactId = (await as((tx) => createContact(tx, scope(), { firstName: "Priya", lastName: "Shah", email: "priya@client.test" }))).id;
  await as((tx) => createCustomValue(tx, scope(), { name: "Support email", value: "help@asr.test" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("document templates", () => {
  it("a new invoice from a template: lines, text and settings, dates from its days, merge fields filled for the contact", async () => {
    const id = await as((tx) =>
      createDocumentTemplate(tx, scope(), {
        kind: "invoice",
        name: "Monthly retainer",
        title: "Retainer for {{contact.first_name | you}}",
        lines,
        notes: "Questions? Write to {{custom_values.support_email}}.",
        terms: "Payable within 15 days.",
        paymentLink: true,
        dueDays: 15,
        paymentSchedule: [
          { percent: 30, days: 0, label: "Advance" },
          { percent: 70, days: 30, label: "Balance" },
        ],
      }),
    );
    const today = todayInIndia();
    const docId = await as((tx) => createDocumentFromTemplate(tx, scope(), id, { contactId }));
    const doc = (await as((tx) => getDocument(tx, subAccountId, docId)))!;
    expect(doc).toMatchObject({
      kind: "invoice",
      status: "draft",
      title: "Retainer for Priya",
      contactId,
      issueDate: today,
      dueDate: addDays(today, 15),
      notes: "Questions? Write to help@asr.test.",
      terms: "Payable within 15 days.",
      paymentLink: true,
      total: 2_950_000,
      paymentSchedule: [
        { percent: 30, dueDate: today, label: "Advance" },
        { percent: 70, dueDate: addDays(today, 30), label: "Balance" },
      ],
    });
    expect(doc.lines[0]).toMatchObject({ name: "Social media for Priya", description: "Posts for ASR Media", unitPrice: 2_500_000, rate: 18 });
    expect(doc.client.email).toBe("priya@client.test");

    // Without a contact: fallbacks; a title typed in the dialog wins.
    const bare = await as((tx) => createDocumentFromTemplate(tx, scope(), id, { title: "December retainer" }));
    const b = (await as((tx) => getDocument(tx, subAccountId, bare)))!;
    expect(b.title).toBe("December retainer");
    expect(b.lines[0]!.name).toBe("Social media for you");
  });

  it("saves a document as a template: dates become days after its date; client, number and dates aren't kept", async () => {
    const issue = "2027-01-05";
    const docId = await as((tx) =>
      createDocument(tx, scope(), {
        kind: "invoice",
        contactId,
        title: "Website build",
        issueDate: issue,
        dueDate: "2027-01-15",
        lines: [{ name: "Website", qty: 1, unitPrice: 1_000_000, rate: 18 }],
        terms: "50% advance.",
        paymentSchedule: [
          { percent: 50, dueDate: "2027-01-05" },
          { percent: 50, dueDate: "2027-02-04", label: "On launch" },
        ],
      }),
    );
    const tplId = await as((tx) => saveDocumentAsTemplate(tx, scope(), docId, "Website build"));
    const tpl = (await as((tx) => getDocumentTemplate(tx, subAccountId, tplId)))!;
    expect(tpl).toMatchObject({ kind: "invoice", name: "Website build", title: "Website build", dueDays: 10, terms: "50% advance.", requiresSignature: false });
    expect(tpl.paymentSchedule).toEqual([
      { percent: 50, days: 0, label: null },
      { percent: 50, days: 30, label: "On launch" },
    ]);
    expect(tpl.lines).toEqual([{ productId: null, name: "Website", description: null, hsnSac: null, qty: 1, unitPrice: 1_000_000, rate: 18 }]);
    expect(Object.keys(tpl)).not.toContain("contactId");

    // Same name again (any case): refused.
    expect(await errorOf(as((tx) => saveDocumentAsTemplate(tx, scope(), docId, "WEBSITE BUILD")))).toBe("Another template already has that name.");
    // Saved back over the template (its lines changed in a document): the same template, new lines and name.
    await as((tx) => updateDocument(tx, subAccountId, docId, { lines: [{ name: "Website + SEO", qty: 1, unitPrice: 1_500_000, rate: 18 }] }));
    expect(await as((tx) => saveDocumentAsTemplate(tx, scope(), docId, "Website + SEO", { replaceId: tplId }))).toBe(tplId);
    expect(await as((tx) => getDocumentTemplate(tx, subAccountId, tplId))).toMatchObject({ name: "Website + SEO", lines: [{ name: "Website + SEO", unitPrice: 1_500_000 }] });
  });

  it("checks the input; contracts always need a signature and have no due date", async () => {
    const base = { kind: "invoice" as const, name: "Check", lines };
    expect(await errorOf(as((tx) => createDocumentTemplate(tx, scope(), { ...base, name: " " })))).toContain("Give the template a name");
    expect(await errorOf(as((tx) => createDocumentTemplate(tx, scope(), { ...base, paymentSchedule: [{ percent: 50, days: 10 }, { percent: 40, days: 20 }] })))).toContain("add up to 100%");
    expect(await errorOf(as((tx) => createDocumentTemplate(tx, scope(), { ...base, paymentSchedule: [{ percent: 50, days: 30 }, { percent: 50, days: 0 }] })))).toContain("in order of their days");
    expect(await errorOf(as((tx) => createDocumentTemplate(tx, scope(), { ...base, dueDays: 400 })))).toContain("365");

    const contract = await as((tx) => createDocumentTemplate(tx, scope(), { kind: "contract", name: "Service agreement", body: "This agreement is between {{location.name}} and {{contact.name}}.", requiresSignature: false, dueDays: 7 }));
    expect(await as((tx) => getDocumentTemplate(tx, subAccountId, contract))).toMatchObject({ requiresSignature: true, dueDays: null });
    const docId = await as((tx) => createDocumentFromTemplate(tx, scope(), contract, { contactId }));
    const doc = (await as((tx) => getDocument(tx, subAccountId, docId)))!;
    expect(doc).toMatchObject({ kind: "contract", requiresSignature: true, dueDate: null, body: "This agreement is between ASR Media and Priya Shah." });
    // A proposal keeps no schedule even if one is sent.
    const proposal = await as((tx) => createDocumentTemplate(tx, scope(), { kind: "proposal", name: "SEO proposal", lines, paymentSchedule: [{ percent: 50, days: 0 }, { percent: 50, days: 10 }] }));
    expect((await as((tx) => getDocumentTemplate(tx, subAccountId, proposal)))!.paymentSchedule).toBeNull();
  });

  it("lists, changes and removes them", async () => {
    const id = await as((tx) => createDocumentTemplate(tx, scope(), { kind: "estimate", name: "Ads estimate", lines }));
    expect((await as((tx) => listDocumentTemplates(tx, subAccountId, { kind: "estimate" }))).map((x) => x.name)).toEqual(["Ads estimate"]);
    await as((tx) => updateDocumentTemplate(tx, subAccountId, id, { kind: "estimate", name: "Meta ads estimate", lines, dueDays: 30 }));
    expect(await as((tx) => getDocumentTemplate(tx, subAccountId, id))).toMatchObject({ name: "Meta ads estimate", dueDays: 30 });
    const all = (await as((tx) => listDocumentTemplates(tx, subAccountId))).map((x) => `${x.kind}:${x.name}`);
    expect(all.indexOf("estimate:Meta ads estimate")).toBeLessThan(all.indexOf("invoice:Monthly retainer"));
    await as((tx) => deleteDocumentTemplate(tx, subAccountId, id));
    expect(await as((tx) => getDocumentTemplate(tx, subAccountId, id))).toBeNull();
    expect(await errorOf(as((tx) => deleteDocumentTemplate(tx, subAccountId, id)))).toContain("That template is gone");
    expect(await errorOf(as((tx) => createDocumentFromTemplate(tx, scope(), id, {})))).toBe("That template is gone.");
    // Documents made from a template stay when it's removed.
    expect((await t.admin.select({ id: billingDocuments.id }).from(billingDocuments).where(eq(billingDocuments.subAccountId, subAccountId))).length).toBeGreaterThan(0);
  });
});
