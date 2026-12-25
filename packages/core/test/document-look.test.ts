import { billingDocuments, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  convertDocument,
  createAgency,
  createContact,
  createDocument,
  createDocumentFromTemplate,
  createDocumentTemplate,
  createSubAccount,
  documentSnapshot,
  filledDocument,
  getBillingSettings,
  getDocument,
  getDocumentTemplate,
  getPublicDocument,
  publishDocument,
  saveBillingSettings,
  saveBrandKit,
  saveDocumentAsTemplate,
  updateDocument,
  updateDocumentTemplate,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let sub: string;
let contactId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId: sub, userId: owner });
const ORIGIN = "https://crm.example.com";
const lines = [{ name: "Funnel for {{contact.first_name}}", qty: 1, unitPrice: 1_000_000, rate: 0 }];
const doc = async (id: string) => (await as((tx) => getDocument(tx, sub, id)))!;
const seen = async (id: string) => (await service((tx) => documentSnapshot(tx, id)))!;
const make = (over: Partial<Parameters<typeof createDocument>[2]> = {}) => as((tx) => createDocument(tx, scope(), { kind: "proposal", contactId, gstMode: "non_gst", lines, ...over }));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media Pro" }));
  contactId = (await as((tx) => createContact(tx, scope(), { firstName: "Ishita", lastName: "Kaul", email: "ishita@client.test", phone: "+919811100011" }))).id;
});
afterAll(async () => {
  await t?.cleanup();
});

describe("how documents look", () => {
  it("starts editorial for proposals and contracts and classic for the rest, with the client in the subtitle", async () => {
    const [proposal, contract, estimate, invoice] = [await make(), await make({ kind: "contract" }), await make({ kind: "estimate" }), await make({ kind: "invoice" })];
    expect((await doc(proposal)).style).toBe("editorial");
    expect((await doc(contract)).style).toBe("editorial");
    expect((await doc(estimate)).style).toBe("classic");
    expect(await seen(invoice)).toMatchObject({ style: "classic", accentColor: null, headerLocation: null, subtitle: null });
    expect(await doc(proposal)).toMatchObject({ subtitle: "for {{contact.name}}", look: { style: null, accentColor: null, headerLocation: null } });
    // A title that names the client already says it; an empty subtitle means none.
    expect((await doc(await make({ title: "Funnel for Ishita Kaul" }))).subtitle).toBeNull();
    expect((await doc(await make({ subtitle: "" }))).subtitle).toBeNull();
  });

  it("goes document, then Document settings, then the Brand Kit's colour; the client's copy says the same", async () => {
    await as((tx) => saveBrandKit(tx, scope(), { colors: ["#112233"], font: "sans" } as never));
    const id = await make();
    expect((await doc(id)).accentColor).toBe("#112233");
    const settings = await as((tx) => getBillingSettings(tx, sub));
    expect(settings).toMatchObject({ style: null, accentColor: null, subtitle: "for {{contact.name}}", headerLocation: null });
    await as((tx) => saveBillingSettings(tx, scope(), { ...settings, style: "classic", accentColor: "D45B43", headerLocation: "Mumbai" }));
    for (const d of [await doc(id), await seen(id)]) expect(d).toMatchObject({ style: "classic", accentColor: "#d45b43", headerLocation: "Mumbai" });
    await as((tx) => updateDocument(tx, sub, id, { style: "editorial", accentColor: "#0F0", headerLocation: "Pune" }));
    for (const d of [await doc(id), await seen(id)]) expect(d).toMatchObject({ style: "editorial", accentColor: "#00ff00", headerLocation: "Pune" });
    // Other changes leave the look alone; null follows the settings again.
    await as((tx) => updateDocument(tx, sub, id, { title: "New" }));
    expect((await doc(id)).look).toEqual({ style: "editorial", accentColor: "#00ff00", headerLocation: "Pune" });
    await as((tx) => updateDocument(tx, sub, id, { style: null, accentColor: null, headerLocation: "" }));
    expect(await doc(id)).toMatchObject({ style: "classic", accentColor: "#d45b43", headerLocation: "Mumbai", look: { style: null, accentColor: null, headerLocation: null } });
    await expect(as((tx) => updateDocument(tx, sub, id, { accentColor: "red" }))).rejects.toThrow(/#D45B43/);
    await expect(as((tx) => updateDocument(tx, sub, id, { style: "fancy" as never }))).rejects.toThrow(/editorial or classic/);
    await as((tx) => saveBillingSettings(tx, scope(), { ...settings, subtitle: "" }));
    expect((await as((tx) => getBillingSettings(tx, sub))).subtitle).toBeNull();
    expect((await doc(await make())).subtitle).toBeNull();
    await as((tx) => saveBillingSettings(tx, scope(), settings));
  });

  it("a template keeps its own look, passes it on, and can be saved from a document", async () => {
    const base = { kind: "proposal" as const, name: "CAM", title: "CAM Funnel Proposal", gstMode: "non_gst" as const, body: ":::meta\nPrepared for: {{contact.name}}\n:::" };
    const id = await as((tx) => createDocumentTemplate(tx, scope(), { ...base, style: "classic", accentColor: "#AA0000", subtitle: "prepared for {{contact.name}}", headerLocation: "Goa" }));
    const made = await as((tx) => createDocumentFromTemplate(tx, scope(), id, { contactId }));
    expect(await doc(made)).toMatchObject({ style: "classic", accentColor: "#aa0000", headerLocation: "Goa", subtitle: "prepared for {{contact.name}}", body: ":::meta\nPrepared for: Ishita Kaul\n:::" });
    const own = await as((tx) => createDocumentFromTemplate(tx, scope(), id, { contactId, look: { style: "editorial", subtitle: null } }));
    expect(await doc(own)).toMatchObject({ style: "editorial", accentColor: "#aa0000", subtitle: null });
    await as((tx) => updateDocumentTemplate(tx, sub, id, base));
    expect(await as((tx) => getDocumentTemplate(tx, sub, id))).toMatchObject({ style: null, accentColor: null, subtitle: null, headerLocation: null });
    expect((await doc(await as((tx) => createDocumentFromTemplate(tx, scope(), id, { contactId })))).subtitle).toBe("for {{contact.name}}");
    const saved = await as((tx) => saveDocumentAsTemplate(tx, scope(), made, "From a document"));
    expect(await as((tx) => getDocumentTemplate(tx, sub, saved))).toMatchObject({ style: "classic", accentColor: "#aa0000", subtitle: "prepared for {{contact.name}}", headerLocation: "Goa" });
  });

  it("what a document is made into looks like it", async () => {
    const id = await make({ style: "classic", accentColor: "#123456", headerLocation: "Delhi" });
    const contract = (await as((tx) => convertDocument(tx, scope(), id, "contract")))!;
    expect(await doc(contract)).toMatchObject({ subtitle: "for {{contact.name}}", look: { style: "classic", accentColor: "#123456", headerLocation: "Delhi" } });
    const invoice = (await as((tx) => convertDocument(tx, scope(), contract, "invoice")))!;
    expect(await doc(invoice)).toMatchObject({ subtitle: null, look: { style: "classic", accentColor: "#123456", headerLocation: "Delhi" } });
  });
});

describe("merge fields in documents", () => {
  const text = ":::meta\nPrepared for: {{contact.name}}\nCompany: {{contact.company_name}}\nPrepared by: {{location.name}}\n:::\n\nHello {{contact.first_name}}\n\n:::steps\n### Call with {{contact.first_name}}\n### Launch {highlight}\n:::";

  it("stay in a draft, show filled, and are filled for good when it goes to the client", async () => {
    const id = await make({ title: "Plan", body: text, terms: "Thanks, {{contact.first_name}}" });
    const draft = await doc(id);
    expect(draft.body).toBe(text);
    const filled = (await as((tx) => filledDocument(tx, draft)))!;
    expect(filled).toMatchObject({ subtitle: "for Ishita Kaul", terms: "Thanks, Ishita" });
    expect(filled.body).toContain("Prepared for: Ishita Kaul\nCompany: \nPrepared by: ASR Media Pro");
    expect(filled.body).toContain("### Call with Ishita");
    const link = await as((tx) => publishDocument(tx, sub, id, ORIGIN));
    const client = (await service((tx) => getPublicDocument(tx, link.split("/").pop()!)))!;
    expect(client).toMatchObject({ subtitle: "for Ishita Kaul", body: filled.body, terms: "Thanks, Ishita" });
    expect(client.lines[0]!.name).toBe("Funnel for Ishita");
    // Typed once it's out: filled right away.
    await as((tx) => updateDocument(tx, sub, id, { notes: "For {{contact.name}}" }));
    expect((await doc(id)).notes).toBe("For Ishita Kaul");
    expect(await as(async (tx) => filledDocument(tx, (await getDocument(tx, sub, id))!))).toBeNull();
  });

  it("use the client as typed without a contact, and leave the subtitle out with nobody to name", async () => {
    const typed = await make({ contactId: null, client: { name: "Dr Mehta", address: "1 Lake Road\nPune" }, body: "For {{contact.first_name | \"you\"}}" });
    await as((tx) => publishDocument(tx, sub, typed, ORIGIN));
    expect(await seen(typed)).toMatchObject({ subtitle: "for Dr Mehta", body: "For Dr" });
    const nobody = await make({ contactId: null });
    await as((tx) => publishDocument(tx, sub, nobody, ORIGIN));
    expect((await seen(nobody)).subtitle).toBeNull();
  });

  it("the database refuses a look it doesn't know", async () => {
    const id = await make();
    for (const bad of [{ style: "fancy" }, { accentColor: "red" }, { headerLocation: "x".repeat(101) }]) await expect(as((tx) => tx.update(billingDocuments).set(bad).where(eq(billingDocuments.id, id)))).rejects.toThrow();
  });
});
