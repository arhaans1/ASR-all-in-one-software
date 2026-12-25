import { billingDocuments, messages, opportunities, pipelines, pipelineStages, subAccountMembers, taxProfiles, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  connectedGateways,
  connectEmailChannel,
  connectPaymentAccount,
  convertDocument,
  countersignDocument,
  createAgency,
  createContact,
  createDocument,
  createProduct,
  createSubAccount,
  deliverDocumentMessage,
  documentHeading,
  documentPdfName,
  documentSignatures,
  documentSnapshot,
  getBillingSettings,
  getDocument,
  getPublicDocument,
  listDocuments,
  publishDocument,
  recordDocumentPayment,
  renderDocumentPdf,
  respondToDocument,
  runDocumentEmails,
  saveBillingSettings,
  saveBrandKit,
  saveTaxProfile,
  sendDocument,
  setDocumentImage,
  setSubAccountLogo,
  updateProductDetails,
  type DocumentMailDeps,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let closer: string;
let agencyId: string;
let subAccountId: string;
let contactId: string;
let otherContact: string;
let dealId: string;
let png: Buffer;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const asCloser = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: closer }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const LOGO = "https://files.example.com/logo.png";
const SIGN = "https://files.example.com/signature.png";
const STAMP = "https://files.example.com/stamp.png";
const SIG = "signature:v1:M10,10L50,40L90,20L120,60";
const ORIGIN = "https://crm.example.com";
const tokenOf = (link: string) => link.split("/").pop()!;
const lines = [{ name: "Ads", qty: 1, unitPrice: 1_000_000, rate: 18 }];

type Mail = { to?: unknown; text?: unknown; attachments?: { filename: string; contentType: string; content: Buffer }[] };
const mails: Mail[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m as Mail), { messageId: `<d${mails.length}@test>` }) });
const asked: string[] = [];
const download = async (url: string) => (asked.push(url), { data: png });
const uploads: { path: string; type: string; size: number }[] = [];
const deps: DocumentMailDeps = { transport, pdf: { download, upload: async (path, content, type) => void uploads.push({ path, type, size: content.length }) } };
/** Images drawn in a PDF (each embedded once). */
const imagesIn = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Subtype \/Image/g) ?? []).length;

beforeAll(async () => {
  t = await createTestDb();
  png = await sharp({ create: { width: 60, height: 30, channels: 3, background: "#123456" } }).png().toBuffer();
  owner = await t.createUser("owner@example.com");
  closer = await t.createUser("closer@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
  await as((tx) => saveTaxProfile(tx, scope(), { gstin: "27ABCDE1234F1Z0", legalName: "ASR Media Pvt Ltd", address: "Pune", hsnSac: "998361", gstRate: 18, invoicePrefix: "ASR" }));
  await as((tx) => connectEmailChannel(tx, scope(), { address: "hello@asr.test", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  contactId = (await as((tx) => createContact(tx, scope(), { firstName: "Asha", lastName: "Rao", email: "asha@client.test", phone: "+919811100011" }))).id;
  otherContact = (await as((tx) => createContact(tx, scope(), { firstName: "Ben", lastName: "", email: "ben@client.test", phone: "+919811100012" }))).id;
  const [p] = await t.admin.insert(pipelines).values({ agencyId, subAccountId, name: "Sales" }).returning();
  const [s] = await t.admin.insert(pipelineStages).values({ agencyId, subAccountId, pipelineId: p!.id, name: "New", position: 0 }).returning();
  const [d] = await t.admin.insert(opportunities).values({ agencyId, subAccountId, pipelineId: p!.id, stageId: s!.id, contactId, title: "Ads retainer", value: "50000", currency: "INR" }).returning();
  dealId = d!.id;
  // A "Sales Closer": manages payments, can't change the account's settings.
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: closer, role: "user", modules: ["contacts", "opportunities", "payments"] });
  await t.admin.execute(sql`insert into roles (key, level, agency_id, name, is_system, rank) values ('sales-closer', 'sub_account', ${agencyId}, 'Sales Closer', false, 10)`);
  await t.admin.execute(sql`insert into role_permissions (role_id, permission_key) select r.id, p.key from roles r cross join permissions p
    where r.key = 'sales-closer' and p.key in ('contacts.view', 'contacts.edit', 'opportunities.view', 'opportunities.edit', 'payments.view', 'payments.manage')`);
  await t.admin.execute(sql`update memberships set role_id = (select id from roles where key = 'sales-closer') where user_id = ${closer}`);
});
afterAll(async () => {
  await t?.cleanup();
});

describe("the logo", () => {
  it("is copied onto a document and stays as sent; documents from before it was copied show today's", async () => {
    await as((tx) => setSubAccountLogo(tx, scope(), LOGO));
    const id = await as((tx) => createDocument(tx, scope(), { kind: "proposal", contactId, lines }));
    expect((await as((tx) => getDocument(tx, subAccountId, id)))!.seller.logoUrl).toBe(LOGO);
    // A draft shows today's logo; sending keeps that one.
    await as((tx) => setSubAccountLogo(tx, scope(), `${LOGO}?2`));
    expect((await as((tx) => getDocument(tx, subAccountId, id)))!.seller.logoUrl).toBe(`${LOGO}?2`);
    const link = await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    await as((tx) => setSubAccountLogo(tx, scope(), LOGO));
    const token = tokenOf(typeof link === "string" ? link : (link as { link: string }).link);
    expect((await service((tx) => getPublicDocument(tx, token)))!.seller.logoUrl).toBe(`${LOGO}?2`);

    await t.admin.update(billingDocuments).set({ seller: sql`seller - 'logoUrl'` }).where(eq(billingDocuments.id, id));
    expect((await service((tx) => getPublicDocument(tx, token)))!.seller.logoUrl).toBe(LOGO);
    expect((await as((tx) => getDocument(tx, subAccountId, id)))!.seller.logoUrl).toBe(LOGO);
  });
});

describe("the saved signature and stamp", () => {
  it("go on contracts from the start, fixed once sent, and never on one that was already sent", async () => {
    const before = await as((tx) => createDocument(tx, scope(), { kind: "contract", contactId, lines }));
    await as((tx) => publishDocument(tx, subAccountId, before, ORIGIN));
    await expect(as((tx) => setDocumentImage(tx, scope(), "signature", "http://files.example.com/x.png"))).rejects.toThrow();
    await as((tx) => setDocumentImage(tx, scope(), "signature", SIGN));
    await as((tx) => setDocumentImage(tx, scope(), "stamp", STAMP));
    const s = await as((tx) => getBillingSettings(tx, subAccountId));
    await as((tx) => saveBillingSettings(tx, scope(), { ...s, defaultSignerName: "Arhaan S" }));
    expect(await as((tx) => getBillingSettings(tx, subAccountId))).toMatchObject({ signatureImageUrl: SIGN, stampImageUrl: STAMP, defaultSignerName: "Arhaan S" });
    const old = documentSignatures((await service((tx) => documentSnapshot(tx, before)))!)!;
    expect(old.blocks).toMatchObject([{ key: "business", signature: null, stampUrl: null }, { key: "client", waiting: "Not signed yet" }]);

    const id = await as((tx) => createDocument(tx, scope(), { kind: "contract", contactId, lines }));
    await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    await as((tx) => setDocumentImage(tx, scope(), "stamp", null));
    const doc = (await service((tx) => documentSnapshot(tx, id)))!;
    expect(documentSignatures(doc)).toMatchObject({ title: "Signatures", blocks: [{ key: "business", label: "Authorized Signatory", name: "Arhaan S", role: "For ASR Media Pvt Ltd", signature: SIGN, stampUrl: STAMP }, { key: "client", label: "Client Signature", signature: null }] });
    // A snapshot doesn't count as the client opening it.
    expect(doc.status).toBe("sent");
    asked.length = 0;
    const pdf = await renderDocumentPdf(doc, { download });
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect([...asked].sort()).toEqual([LOGO, SIGN, STAMP].sort());
    expect(imagesIn(pdf)).toBe(3);
    await as((tx) => setDocumentImage(tx, scope(), "stamp", STAMP));

    // Proposals carry them too, next to the client's acceptance; estimates and invoices don't.
    const proposal = await as((tx) => createDocument(tx, scope(), { kind: "proposal", contactId, lines }));
    expect(documentSignatures((await service((tx) => documentSnapshot(tx, proposal)))!)).toMatchObject({ title: "Acceptance", blocks: [{ key: "business", signature: SIGN, stampUrl: STAMP }, { key: "client", label: "Client Acceptance" }] });
    expect((await as((tx) => getDocument(tx, subAccountId, proposal)))!.seller).toMatchObject({ signatureUrl: SIGN, signerName: "Arhaan S" });
    const estimate = await as((tx) => createDocument(tx, scope(), { kind: "estimate", contactId, lines }));
    expect(documentSignatures((await service((tx) => documentSnapshot(tx, estimate)))!)).toBeNull();
  });

  it("with countersigning on, they show once someone countersigns with them", async () => {
    const id = await as((tx) => createDocument(tx, scope(), { kind: "contract", contactId, countersign: true, lines }));
    const out = await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    const token = tokenOf(typeof out === "string" ? out : (out as { link: string }).link);
    const waiting = (await service((tx) => getPublicDocument(tx, token)))!;
    expect(waiting.seller.signatureUrl).toBeUndefined();
    expect(waiting.seller.stampUrl).toBeUndefined();
    expect(documentSignatures(waiting)!.blocks).toMatchObject([{ key: "business", name: null, signature: null, stampUrl: null, waiting: "Not signed yet" }, { key: "client" }]);
    expect(await as((tx) => countersignDocument(tx, subAccountId, id, { name: "", signature: "saved" }))).toBe("waiting");
    expect(await service((tx) => respondToDocument(tx, token, { accept: true, name: "Asha Rao", signature: SIG }))).toBe("signed");
    const done = (await service((tx) => getPublicDocument(tx, token)))!;
    expect(documentSignatures(done)).toMatchObject({ title: "Signed by everyone", blocks: [{ key: "business", name: "Arhaan S", signature: SIGN, stampUrl: STAMP }, { key: "client", signature: SIG }] });
    expect(imagesIn(await renderDocumentPdf(done, { download }))).toBe(3);
  });

  it("a drawn signature still works, and 'saved' needs a saved one", async () => {
    await as((tx) => setDocumentImage(tx, scope(), "signature", null));
    const id = await as((tx) => createDocument(tx, scope(), { kind: "contract", contactId, countersign: true, lines }));
    await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    await expect(as((tx) => countersignDocument(tx, subAccountId, id, { name: "Arhaan", signature: "saved" }))).rejects.toThrow();
    expect(await as((tx) => countersignDocument(tx, subAccountId, id, { name: "Arhaan", signature: SIG }))).toBe("waiting");
    await as((tx) => setDocumentImage(tx, scope(), "signature", SIGN));
  });
});

describe("the Brand Kit colour", () => {
  it("is on the client's copy and the team's, today's first colour", async () => {
    const id = await as((tx) => createDocument(tx, scope(), { kind: "estimate", contactId, lines }));
    expect((await service((tx) => documentSnapshot(tx, id)))!.accentColor).toBeNull();
    await as((tx) => saveBrandKit(tx, scope(), { colors: ["#0f766e", "#facc15"], font: "sans" }));
    expect((await service((tx) => documentSnapshot(tx, id)))!.accentColor).toBe("#0f766e");
    expect((await as((tx) => getDocument(tx, subAccountId, id)))!.accentColor).toBe("#0f766e");
  });
});

describe("deals", () => {
  it("a document made from a deal takes its contact and value, shows under the deal, and passes the deal on", async () => {
    const id = await as((tx) => createDocument(tx, scope(), { kind: "proposal", dealId, dealValueLine: true }));
    const doc = (await as((tx) => getDocument(tx, subAccountId, id)))!;
    expect(doc).toMatchObject({ dealId, contactId, subtotal: 5_000_000, total: 5_900_000 });
    expect(doc.lines[0]).toMatchObject({ name: "Ads retainer", unitPrice: 5_000_000, rate: 18 });
    const next = await as((tx) => convertDocument(tx, scope(), id, "invoice"));
    expect((await as((tx) => getDocument(tx, subAccountId, next)))!.dealId).toBe(dealId);
    const loose = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId, lines }));
    const others = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId: otherContact, lines }));
    const listed = (await as((tx) => listDocuments(tx, subAccountId, { dealId, limit: 100 }))).map((d) => d.id);
    expect(listed).toEqual(expect.arrayContaining([id, next, loose]));
    expect(listed).not.toContain(others);
    await expect(as((tx) => createDocument(tx, scope(), { kind: "proposal", dealId, contactId: otherContact }))).rejects.toThrow("another contact");
    await expect(as((tx) => createDocument(tx, scope(), { kind: "proposal", dealId: agencyId }))).rejects.toThrow("Deal not found");
  });
});

describe("invoice PDFs", () => {
  it("renders GST and non-GST invoices, and leaves out an image it can't fetch", async () => {
    const gst = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId, lines }));
    const plain = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId, gstMode: "non_gst", lines }));
    const a = (await service((tx) => documentSnapshot(tx, gst)))!;
    const b = (await service((tx) => documentSnapshot(tx, plain)))!;
    expect([documentHeading(a), documentHeading(b)]).toEqual(["Tax Invoice", "Invoice"]);
    expect(documentPdfName({ kind: "invoice", number: "ASR/26-27/1" })).toBe("Invoice-ASR-26-27-1.pdf");
    expect(imagesIn(await renderDocumentPdf(a, { download }))).toBe(1);
    const without = await renderDocumentPdf(b, { download: async () => Promise.reject(new Error("gone")) });
    expect(without.subarray(0, 5).toString()).toBe("%PDF-");
    expect(imagesIn(without)).toBe(0);
  });

  it("goes with the invoice's email and stays in the conversation; other documents are sent as a link", async () => {
    const id = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId, lines }));
    const { queued, link } = await as((tx) => sendDocument(tx, scope(), id, { channel: "email", origin: ORIGIN }));
    expect(await service((tx) => deliverDocumentMessage(tx, id, queued, deps))).toBe("sent");
    const mail = mails.at(-1)!;
    expect(String(mail.text)).toContain(link);
    const doc = (await as((tx) => getDocument(tx, subAccountId, id)))!;
    expect(mail.attachments).toHaveLength(1);
    expect(mail.attachments![0]).toMatchObject({ filename: `Invoice-${doc.number}.pdf`, contentType: "application/pdf" });
    expect(mail.attachments![0]!.content.subarray(0, 5).toString()).toBe("%PDF-");
    const [m] = await t.admin.select({ attachments: messages.attachments }).from(messages).where(eq(messages.id, queued.messageId));
    expect(m!.attachments).toEqual([{ path: uploads.at(-1)!.path, name: `Invoice-${doc.number}.pdf`, size: uploads.at(-1)!.size, type: "application/pdf" }]);
    expect(uploads.at(-1)!.path.startsWith(`${subAccountId}/`)).toBe(true);
    // Once it has gone, nothing can be added to it.
    expect((await service((tx) => tx.execute<{ ok: boolean }>(sql`select app.document_email_file(${queued.messageId}::uuid, ${id}::uuid, '{}'::jsonb) as ok`)))[0]!.ok).toBe(false);

    const proposal = await as((tx) => createDocument(tx, scope(), { kind: "proposal", contactId, lines }));
    const sent = await as((tx) => sendDocument(tx, scope(), proposal, { channel: "email", origin: ORIGIN }));
    await service((tx) => deliverDocumentMessage(tx, proposal, sent.queued, deps));
    expect(mails.at(-1)!.attachments ?? []).toHaveLength(0);
  });

  it("still emails the PDF when it can't be stored", async () => {
    const id = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId, lines }));
    const { queued } = await as((tx) => sendDocument(tx, scope(), id, { channel: "email", origin: ORIGIN }));
    const broken: DocumentMailDeps = { transport, pdf: { download, upload: async () => Promise.reject(new Error("storage down")) } };
    expect(await service((tx) => deliverDocumentMessage(tx, id, queued, broken))).toBe("sent");
    expect(mails.at(-1)!.attachments).toHaveLength(1);
    const [m] = await t.admin.select({ attachments: messages.attachments }).from(messages).where(eq(messages.id, queued.messageId));
    expect(m!.attachments).toEqual([]);
  });

  it("goes with the paid-invoice email", async () => {
    const id = await as((tx) => createDocument(tx, scope(), { kind: "invoice", contactId, lines }));
    await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    await as((tx) => recordDocumentPayment(tx, subAccountId, id, { method: "upi", amount: 11_800, reference: "UTR1" }));
    // As an online payment does: the invoice is due its email.
    await t.admin.update(billingDocuments).set({ autoEmail: true }).where(eq(billingDocuments.id, id));
    expect(await runDocumentEmails(service, { deps, origin: ORIGIN })).toMatchObject({ due: 1, sent: 1 });
    expect(mails.at(-1)!.attachments![0]!.contentType).toBe("application/pdf");
    expect(imagesIn(mails.at(-1)!.attachments![0]!.content)).toBe(1);
  });
});

describe("a sales closer (payments.manage without settings.edit)", () => {
  it("makes documents and products and records payments, but can't touch document settings, gateways or the GST profile", async () => {
    await as((tx) => connectPaymentAccount(tx, scope(), { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1", webhookSecret: "whsec" }, async () => {}));
    const me = { ...scope(), userId: closer };
    const id = await asCloser((tx) => createDocument(tx, me, { kind: "invoice", dealId, dealValueLine: true }));
    await asCloser((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    await asCloser((tx) => recordDocumentPayment(tx, subAccountId, id, { method: "upi", amount: 59_000 }));
    const product = await asCloser((tx) => createProduct(tx, me, { name: "Audit", price: 999, currency: "INR", provider: "razorpay", description: null, tags: [], successMessage: null, redirectUrl: null }));
    await asCloser((tx) => updateProductDetails(tx, subAccountId, product, { name: "Audit call", price: 1499, currency: "INR", provider: "razorpay", description: null, tags: [], successMessage: null, redirectUrl: null }));

    // Which gateway is connected, never its keys.
    expect(await asCloser((tx) => connectedGateways(tx, subAccountId))).toEqual([{ provider: "razorpay", testMode: true, hasWebhookSecret: true }]);
    await expect(asCloser((tx) => connectPaymentAccount(tx, me, { provider: "razorpay", publicKey: "rzp_test_abc124", secret: "secret_value_2", webhookSecret: "" }, async () => {}))).rejects.toThrow("Only admins");
    const settings = await asCloser((tx) => getBillingSettings(tx, subAccountId));
    await expect(asCloser((tx) => saveBillingSettings(tx, me, { ...settings, upiId: "closer@upi" }))).rejects.toThrow("change the account's settings");
    await expect(asCloser((tx) => setDocumentImage(tx, me, "signature", STAMP))).rejects.toThrow("change the account's settings");
    await expect(asCloser((tx) => saveTaxProfile(tx, me, { gstin: "27ABCDE1234F1Z0", legalName: "Mine", address: "Pune", hsnSac: "998361", gstRate: 18, invoicePrefix: "ASR" }))).rejects.toThrow();
    expect((await as((tx) => getBillingSettings(tx, subAccountId))).upiId).not.toBe("closer@upi");
    expect((await t.admin.select({ n: taxProfiles.legalName }).from(taxProfiles).where(eq(taxProfiles.subAccountId, subAccountId)))[0]!.n).toBe("ASR Media Pvt Ltd");
  });
});
