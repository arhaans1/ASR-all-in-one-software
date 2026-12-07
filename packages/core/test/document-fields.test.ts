import { withService, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addDocumentSigner,
  convertDocument,
  createAgency,
  createContact,
  createDocument,
  createDocumentFromTemplate,
  createSubAccount,
  getDocument,
  getPublicDocument,
  publishDocument,
  respondAsSigner,
  respondToDocument,
  saveDocumentAsTemplate,
  signerLink,
  updateDocument,
} from "../src";

/** Fields for the client on proposals, estimates and contracts (docs/DOCUMENTS.md "Fields for the client"). */
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let clientId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message);
const ORIGIN = "https://crm.example.com";
const SIG = "signature:v1:M10,10L50,40L90,20L120,60";
const tokenOf = (link: string) => link.split("/").pop()!;
const FIELDS = [
  { label: "Company name", type: "text" as const, required: true },
  { label: "Start date", type: "date" as const, required: true },
  { label: "Team size", type: "number" as const, required: false },
  { label: "Initials on clause 4", type: "initials" as const, required: true },
  { label: "I agree to the refund policy", type: "checkbox" as const, required: true },
  { label: "Anything else", type: "long_text" as const, required: false },
];

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
  clientId = (await as((tx) => createContact(tx, scope(), { firstName: "Ravi", lastName: "Kumar", email: "ravi@client.test" }))).id;
});
afterAll(async () => {
  await t?.cleanup();
});

describe("fields for the client", () => {
  it("are set on the document, required ones checked when the client signs, and shown with the answers", async () => {
    const id = await as((tx) => createDocument(tx, scope(), { kind: "contract", contactId: clientId, body: "We agree.", gstMode: "non_gst", fields: FIELDS }));
    const doc = (await as((tx) => getDocument(tx, subAccountId, id)))!;
    expect(doc.fields.map((f) => f.label)).toEqual(FIELDS.map((f) => f.label));
    expect(new Set(doc.fields.map((f) => f.id)).size).toBe(6);
    const [company, start, size, initials, agree, other] = doc.fields.map((f) => f.id);

    // Ids stay when the fields are saved again; a new field gets its own; repeated ids get a new one.
    await as((tx) => updateDocument(tx, subAccountId, id, { fields: [...doc.fields, { label: "PAN", type: "text", required: false }] }));
    const again = (await as((tx) => getDocument(tx, subAccountId, id)))!.fields;
    expect(again.slice(0, 6).map((f) => f.id)).toEqual(doc.fields.map((f) => f.id));
    expect(again).toHaveLength(7);
    const dup = await as(async (tx) => {
      await updateDocument(tx, subAccountId, id, { fields: [doc.fields[0]!, { ...doc.fields[0]!, label: "Copy" }] });
      return (await getDocument(tx, subAccountId, id))!.fields;
    });
    expect(dup[0]!.id).toBe(company);
    expect(dup[1]!.id).not.toBe(company);
    await as((tx) => updateDocument(tx, subAccountId, id, { fields: doc.fields }));
    expect(await errorOf(as((tx) => updateDocument(tx, subAccountId, id, { fields: Array.from({ length: 21 }, (_, i) => ({ label: `F${i}`, type: "text" as const })) })))).toContain("Up to 20");
    expect(await errorOf(as((tx) => updateDocument(tx, subAccountId, id, { fields: [{ label: " ", type: "text" }] })))).toContain("label");

    const link = await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    const pub = (await service((tx) => getPublicDocument(tx, tokenOf(link))))!;
    expect(pub.fields).toHaveLength(6);
    expect(pub.fieldValues).toEqual({});

    // Required fields and valid answers are checked; nothing is saved until it all passes.
    const sign = (values: Record<string, string>) => service((tx) => respondToDocument(tx, tokenOf(link), { accept: true, name: "Ravi Kumar", signature: SIG, values }));
    const good = { [company!]: "  Kumar Traders  ", [start!]: "2027-01-15", [size!]: "12", [initials!]: "rk", [agree!]: "true", [other!]: "" };
    expect(await errorOf(sign({ ...good, [company!]: "" }))).toBe('Fill in "Company name".');
    expect(await errorOf(sign({ ...good, [start!]: "2027-02-30" }))).toBe('Fill in "Start date".');
    expect(await errorOf(sign({ ...good, [initials!]: "R1" }))).toBe('Fill in "Initials on clause 4".');
    expect(await errorOf(sign({ ...good, [agree!]: "" }))).toBe('Tick "I agree to the refund policy".');
    const fresh = await as((tx) => getDocument(tx, subAccountId, id));
    expect(fresh!.status).toBe("viewed");
    expect(fresh!.fieldValues).toEqual({});
  });

  it("saves trimmed answers with the signature, locks them, carries the fields to templates and conversions", async () => {
    const id = await as((tx) => createDocument(tx, scope(), { kind: "proposal", contactId: clientId, body: "Plan", gstMode: "non_gst", requiresSignature: true, fields: FIELDS }));
    const fields = (await as((tx) => getDocument(tx, subAccountId, id)))!.fields;
    const [company, start, size, initials, agree] = fields.map((f) => f.id);
    const link = await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    const values = { [company!]: "  Kumar Traders  ", [start!]: "2027-01-15", [size!]: "twelve", [initials!]: "r.k", [agree!]: "true", junk: "x" };
    expect(await service((tx) => respondToDocument(tx, tokenOf(link), { accept: true, name: "Ravi Kumar", signature: SIG, values }))).toBe("accepted");
    const done = (await as((tx) => getDocument(tx, subAccountId, id)))!;
    expect(done.fieldValues).toEqual({ [company!]: "Kumar Traders", [start!]: "2027-01-15", [initials!]: "R.K", [agree!]: true });
    expect((await service((tx) => getPublicDocument(tx, tokenOf(link))))!.fieldValues).toEqual(done.fieldValues);

    // Answered: the fields and answers can't change.
    expect(await errorOf(as((tx) => updateDocument(tx, subAccountId, id, { fields: [] })))).toMatch(/can't be changed/);

    // A template keeps the fields (without answers); a document from it and a conversion get them too.
    const templateId = await as((tx) => saveDocumentAsTemplate(tx, scope(), id, "Proposal with details"));
    const fromTemplate = await as((tx) => createDocumentFromTemplate(tx, scope(), templateId, { contactId: clientId }));
    const ft = (await as((tx) => getDocument(tx, subAccountId, fromTemplate)))!;
    expect(ft.fields.map((f) => f.label)).toEqual(FIELDS.map((f) => f.label));
    expect(ft.fieldValues).toEqual({});
    const contract = await as((tx) => convertDocument(tx, scope(), id, "contract"));
    expect((await as((tx) => getDocument(tx, subAccountId, contract)))!.fields).toHaveLength(6);
    const invoice = await as((tx) => convertDocument(tx, scope(), id, "invoice"));
    expect((await as((tx) => getDocument(tx, subAccountId, invoice)))!.fields).toEqual([]);
  });

  it("are the client's only: other signers don't fill them; declining and sending again clears the answers", async () => {
    const partner = await as((tx) => createContact(tx, scope(), { firstName: "Priya", lastName: "Shah", email: "priya@client.test" }));
    const id = await as((tx) => createDocument(tx, scope(), { kind: "contract", contactId: clientId, body: "We agree.", gstMode: "non_gst", fields: [{ label: "Company name", type: "text", required: true }] }));
    const signerId = await as((tx) => addDocumentSigner(tx, scope(), id, partner.id));
    const [field] = (await as((tx) => getDocument(tx, subAccountId, id)))!.fields;
    const link = await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    expect(await service((tx) => respondToDocument(tx, tokenOf(link), { accept: true, name: "Ravi Kumar", signature: SIG, values: { [field!.id]: "Kumar Traders" } }))).toBe("waiting");
    // Signed by the client: locked, and they can't answer again.
    expect(await errorOf(as((tx) => updateDocument(tx, subAccountId, id, { fields: [] })))).toMatch(/can't be changed/);
    expect(await errorOf(service((tx) => respondToDocument(tx, tokenOf(link), { accept: true, name: "Ravi", signature: SIG, values: { [field!.id]: "Other" } })))).toMatch(/already signed/);
    // Priya declines: it's declined; sent again, the answers are cleared with the signatures.
    expect(await service((tx) => respondAsSigner(tx, tokenOf(signerLink(ORIGIN, signerId)), { accept: false, reason: "Not now" }))).toBe("declined");
    expect((await as((tx) => getDocument(tx, subAccountId, id)))!.fieldValues).toEqual({ [field!.id]: "Kumar Traders" });
    await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    const resent = (await as((tx) => getDocument(tx, subAccountId, id)))!;
    expect(resent.fieldValues).toEqual({});
    expect(resent.signature).toBeNull();
    // Declining doesn't need the fields.
    expect(await service((tx) => respondToDocument(tx, tokenOf(link), { accept: false, reason: "No" }))).toBe("declined");
  });
});
