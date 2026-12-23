import { billingDocuments, billingSettings, contactNotes, messagingChannels, products, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  convertDocument,
  createAgency,
  createContact,
  createDocument,
  listDocuments,
  createSubAccount,
  deleteDocument,
  documentLink,
  getBillingSettings,
  getDocument,
  getPublicDocument,
  nextNumber,
  publishDocument,
  recordDocumentPayment,
  respondToDocument,
  saveBillingSettings,
  saveTaxProfile,
  sendDocument,
  submitBillingDetails,
  billingDetailsToken,
  updateDocument,
  verifyDocumentToken,
  voidDocument,
  clearDocumentPayment,
} from "../src";
import { computeLines } from "../src/document-math";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let productId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const SIG = "signature:v1:M10,10L50,40L90,20L120,60";
const tokenOf = (link: string) => link.split("/").pop()!;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
  await as((tx) => saveTaxProfile(tx, { agencyId, subAccountId }, { gstin: "27ABCDE1234F1Z0", legalName: "ASR Media Pvt Ltd", address: "Pune", hsnSac: "998361", gstRate: 18, invoicePrefix: "ASR" }));
  await t.admin.insert(messagingChannels).values({ agencyId, subAccountId, kind: "whatsapp_qr", address: "+919800000000", encryptedSecret: "x" });
  // ₹59,000 GST included → ₹50,000 before 18% GST.
  [{ id: productId }] = (await t.admin
    .insert(products)
    .values({ agencyId, subAccountId, name: "Website", amount: 5_900_000, currency: "INR", provider: "razorpay", gstApplicable: true, gstInclusive: true })
    .returning({ id: products.id })) as [{ id: string }];
});
afterAll(async () => {
  await t?.cleanup();
});

describe("line maths", () => {
  it("splits GST within a state, uses IGST across states, and adds none on non-GST bills", () => {
    const lines = [{ name: "A", qty: 2, unitPrice: 10_001, rate: 18 }];
    expect(computeLines(lines, "gst", "27", "27").totals).toEqual({ subtotal: 20_002, cgst: 1_800, sgst: 1_800, igst: 0, total: 23_602 });
    expect(computeLines(lines, "gst", "27", "29").totals).toEqual({ subtotal: 20_002, cgst: 0, sgst: 0, igst: 3_600, total: 23_602 });
    expect(computeLines(lines, "non_gst", "27", "29").totals).toEqual({ subtotal: 20_002, cgst: 0, sgst: 0, igst: 0, total: 20_002 });
  });
});

describe("numbering", () => {
  it("starts where the settings say, keeps GST and non-GST invoices apart, skips used numbers and checks duplicates", async () => {
    await as((tx) => saveBillingSettings(tx, { agencyId, subAccountId }, { invoicePrefix: "INV-", invoiceNext: 33, nonGstPrefix: "BILL-", nonGstNext: 1 }));
    const s = await as((tx) => getBillingSettings(tx, subAccountId));
    expect(nextNumber(s, "invoice", "gst")).toBe("INV-33");

    const a = await as((tx) => createDocument(tx, scope(), { kind: "invoice", lines: [{ name: "Ads", qty: 1, unitPrice: 100_000, rate: 18 }] }));
    const b = await as((tx) => createDocument(tx, scope(), { kind: "invoice", gstMode: "non_gst", lines: [{ name: "Ads", qty: 1, unitPrice: 100_000, rate: 18 }] }));
    const docA = (await as((tx) => getDocument(tx, subAccountId, a)))!;
    const docB = (await as((tx) => getDocument(tx, subAccountId, b)))!;
    expect(docA.number).toBe("INV-33");
    expect(docA).toMatchObject({ subtotal: 100_000, cgst: 9_000, sgst: 9_000, igst: 0, total: 118_000 });
    expect(docB.number).toBe("BILL-1");
    expect(docB).toMatchObject({ total: 100_000, cgst: 0 });
    expect(docB.lines[0]!.rate).toBe(0);

    // The list by the date on the document, both days included.
    const issued = (from?: string, to?: string) => as((tx) => listDocuments(tx, subAccountId, { issued: { from, to } })).then((l) => l.map((x) => x.id));
    expect(await issued(docA.issueDate, docA.issueDate)).toEqual(expect.arrayContaining([a, b]));
    expect(await issued(undefined, "2020-01-01")).toEqual([]);
    expect(await issued("2099-01-01")).toEqual([]);

    // A number typed by hand is kept; the series skips it later. A duplicate is refused.
    const c = await as((tx) => createDocument(tx, scope(), { kind: "invoice", number: "INV-35" }));
    await expect(as((tx) => updateDocument(tx, subAccountId, c, { number: "inv-33" }))).rejects.toThrow("already has that number");
    const d = await as((tx) => createDocument(tx, scope(), { kind: "invoice" }));
    expect((await as((tx) => getDocument(tx, subAccountId, d)))!.number).toBe("INV-34");
    const e = await as((tx) => createDocument(tx, scope(), { kind: "invoice" }));
    expect((await as((tx) => getDocument(tx, subAccountId, e)))!.number).toBe("INV-36");

    // Deleting the newest draft gives its number back.
    await as((tx) => deleteDocument(tx, subAccountId, e));
    expect(nextNumber(await as((tx) => getBillingSettings(tx, subAccountId)), "invoice", "gst")).toBe("INV-36");
    for (const id of [a, b, c, d]) await as((tx) => deleteDocument(tx, subAccountId, id));
  });

  it("keeps GST invoice numbers within GST's 16 characters (letters, numbers, - and /); other documents aren't held to it", async () => {
    // The series: a 10-character prefix with 6 minimum digits fits (16); a 7-digit number then wouldn't.
    await as((tx) => saveBillingSettings(tx, { agencyId, subAccountId }, { invoicePrefix: "SMC/26-27/", invoiceNext: 1, numberPadding: 6 }));
    await expect(as((tx) => saveBillingSettings(tx, { agencyId, subAccountId }, { invoicePrefix: "SMC/26-27/", invoiceNext: 1_000_000, numberPadding: 6 }))).rejects.toThrow(
      "the next one (SMC/26-27/1000000) would have 17",
    );
    // Long proposal and non-GST prefixes are fine.
    await as((tx) => saveBillingSettings(tx, { agencyId, subAccountId }, { invoicePrefix: "INV-", invoiceNext: 50, proposalPrefix: "PROPOSAL/", proposalNext: 9_999_999, nonGstPrefix: "BILL/2627/", nonGstNext: 1_000_000 }));
    expect((await as((tx) => getBillingSettings(tx, subAccountId))).proposalPrefix).toBe("PROPOSAL/");

    // Typed by hand.
    await expect(as((tx) => createDocument(tx, scope(), { kind: "invoice", number: "SMILECLINIC-2026-001" }))).rejects.toThrow("A GST invoice number can have up to 16 characters");
    await expect(as((tx) => createDocument(tx, scope(), { kind: "invoice", number: "INV 51" }))).rejects.toThrow("up to 16 characters");
    const bill = await as((tx) => createDocument(tx, scope(), { kind: "invoice", gstMode: "non_gst", number: "SMILECLINIC-BILL-2026-001" }));
    const quote = await as((tx) => createDocument(tx, scope(), { kind: "estimate", number: "SMILECLINIC-EST-2026-001" }));
    const inv = await as((tx) => createDocument(tx, scope(), { kind: "invoice" }));
    await expect(as((tx) => updateDocument(tx, subAccountId, inv, { number: "SMILECLINIC-2026-002" }))).rejects.toThrow("up to 16 characters");
    await as((tx) => updateDocument(tx, subAccountId, inv, { number: "SMC/26-27/000051" }));
    expect((await as((tx) => getDocument(tx, subAccountId, inv)))!.number).toBe("SMC/26-27/000051");
    // A non-GST bill with a long number can't become a GST invoice until its number fits.
    await expect(as((tx) => updateDocument(tx, subAccountId, bill, { gstMode: "gst" }))).rejects.toThrow("up to 16 characters");
    await as((tx) => updateDocument(tx, subAccountId, bill, { gstMode: "gst", number: "SMC/26-27/000052" }));
    for (const id of [bill, quote, inv]) await as((tx) => deleteDocument(tx, subAccountId, id));
    await as((tx) => saveBillingSettings(tx, { agencyId, subAccountId }, {}));
  });
});

describe("place of supply", () => {
  it("follows the client's state until someone picks one", async () => {
    // No client state yet: the database fills in ours (Maharashtra), so CGST + SGST.
    const id = await as((tx) => createDocument(tx, scope(), { kind: "estimate", lines: [{ name: "Logo", qty: 1, unitPrice: 100_000, rate: 18 }] }));
    expect((await as((tx) => getDocument(tx, subAccountId, id)))!).toMatchObject({ placeOfSupply: "27", cgst: 9_000, igst: 0 });
    // The client turns out to be in Karnataka: IGST.
    await as((tx) => updateDocument(tx, subAccountId, id, { client: { name: "Neha Joshi", stateCode: "29" } }));
    expect((await as((tx) => getDocument(tx, subAccountId, id)))!).toMatchObject({ placeOfSupply: "29", cgst: 0, igst: 18_000 });
    // A state picked by hand stays when the client's state changes again.
    await as((tx) => updateDocument(tx, subAccountId, id, { placeOfSupply: "27" }));
    await as((tx) => updateDocument(tx, subAccountId, id, { client: { name: "Neha Joshi", stateCode: "07" } }));
    expect((await as((tx) => getDocument(tx, subAccountId, id)))!).toMatchObject({ placeOfSupply: "27", cgst: 9_000, igst: 0 });
    await as((tx) => deleteDocument(tx, subAccountId, id));
  });
});

describe("proposal → estimate → contract → invoice", () => {
  it("prefills the client, keeps per-client prices, and records answers, signatures and payment", async () => {
    const contact = await as((tx) => createContact(tx, scope(), { firstName: "Ravi", lastName: "Kumar", phone: "+919811111111" }));
    await service((tx) => submitBillingDetails(tx, billingDetailsToken(contact.id), { companyName: "Kumar Traders", gstin: "29AAACR5055K1Z3", address: "1 MG Road, Bengaluru" }));

    const proposalId = await as((tx) => createDocument(tx, scope(), { kind: "proposal", contactId: contact.id, productIds: [productId], title: "Website" }));
    let proposal = (await as((tx) => getDocument(tx, subAccountId, proposalId)))!;
    expect(proposal.number).toBe("PRO-1");
    expect(proposal.client).toMatchObject({ name: "Ravi Kumar", companyName: "Kumar Traders", gstin: "29AAACR5055K1Z3", stateCode: "29" });
    expect(proposal.seller).toMatchObject({ businessName: "ASR Media", legalName: "ASR Media Pvt Ltd", gstin: "27ABCDE1234F1Z0", stateCode: "27" });
    expect(proposal.placeOfSupply).toBe("29");
    expect(proposal.lines[0]).toMatchObject({ productId, name: "Website", unitPrice: 5_000_000, rate: 18, igst: 900_000, total: 5_900_000 });

    // Negotiated: ₹45,000 for this client. The product keeps its price.
    await as((tx) => updateDocument(tx, subAccountId, proposalId, { lines: [{ productId, name: "Website", qty: 1, unitPrice: 4_500_000, rate: 18 }] }));
    proposal = (await as((tx) => getDocument(tx, subAccountId, proposalId)))!;
    expect(proposal.total).toBe(5_310_000);
    expect((await t.admin.select({ amount: products.amount }).from(products).where(eq(products.id, productId)))[0]!.amount).toBe(5_900_000);

    // A draft has no public page; sending it does.
    const draftLink = documentLink("https://crm.example.com", proposalId);
    expect(await service((tx) => getPublicDocument(tx, tokenOf(draftLink)))).toBeNull();
    const { link, queued } = await as((tx) => sendDocument(tx, scope(), proposalId, { channel: "whatsapp_qr", origin: "https://crm.example.com/" }));
    expect(link).toBe(draftLink);
    expect(queued.body).toContain("Hi Ravi, here is proposal PRO-1 from ASR Media for ₹53,100.00");
    expect(verifyDocumentToken(tokenOf(link))).toBe(proposalId);
    expect(verifyDocumentToken(`${proposalId}.AAAAAAAAAAAAAAAAAAAAAA`)).toBeNull();

    const pub = (await service((tx) => getPublicDocument(tx, tokenOf(link))))!;
    expect(pub).toMatchObject({ kind: "proposal", number: "PRO-1", status: "viewed", total: 5_310_000, business: "ASR Media", bank: null });
    expect(await service((tx) => respondToDocument(tx, tokenOf(link), { accept: true, name: "Ravi" }))).toBe("accepted");
    await expect(service((tx) => respondToDocument(tx, tokenOf(link), { accept: false }))).rejects.toThrow("can't be answered");
    // Once accepted, what was agreed can't change.
    await expect(as((tx) => updateDocument(tx, subAccountId, proposalId, { lines: [] }))).rejects.toThrow("can't be changed");

    const estimateId = (await as((tx) => convertDocument(tx, scope(), proposalId, "estimate")))!;
    const estimate = (await as((tx) => getDocument(tx, subAccountId, estimateId)))!;
    expect(estimate).toMatchObject({ kind: "estimate", number: "EST-1", status: "draft", total: 5_310_000, sourceDocumentId: proposalId, contactId: contact.id });
    expect(estimate.source?.number).toBe("PRO-1");

    await as((tx) => saveBillingSettings(tx, { agencyId, subAccountId }, { invoicePrefix: "INV-", invoiceNext: 33, defaultContract: "This agreement is between us.", bankAccountName: "ASR Media", bankAccountNumber: "50100012345678", bankIfsc: "HDFC0001234" }));
    const contractId = (await as((tx) => convertDocument(tx, scope(), estimateId, "contract")))!;
    const contractLink = await as((tx) => publishDocument(tx, subAccountId, contractId, "https://crm.example.com"));
    const contract = (await service((tx) => getPublicDocument(tx, tokenOf(contractLink))))!;
    expect(contract).toMatchObject({ kind: "contract", number: "AGR-1", requiresSignature: true, body: "This agreement is between us." });
    expect(contract.bank).toMatchObject({ accountNumber: "50100012345678", ifsc: "HDFC0001234" });
    await expect(service((tx) => respondToDocument(tx, tokenOf(contractLink), { accept: true, name: "Ravi Kumar" }))).rejects.toThrow("signature");
    expect(await service((tx) => respondToDocument(tx, tokenOf(contractLink), { accept: true, name: "Ravi Kumar", signature: SIG, ip: "203.0.113.5" }))).toBe("signed");
    const signed = (await as((tx) => getDocument(tx, subAccountId, contractId)))!;
    expect(signed).toMatchObject({ status: "signed", signerName: "Ravi Kumar", signature: SIG, signerIp: "203.0.113.5" });
    const notes = await t.admin.select({ body: contactNotes.body }).from(contactNotes).where(eq(contactNotes.contactId, contact.id));
    expect(notes.map((n) => n.body)).toEqual(expect.arrayContaining(["Proposal PRO-1 accepted by Ravi", "Contract AGR-1 signed by Ravi Kumar"]));

    // Paid by bank transfer; the invoice made from it comes out paid with the next number.
    await as((tx) => recordDocumentPayment(tx, subAccountId, contractId, { method: "bank", reference: "UTR123", paidOn: "2026-12-01" }));
    const invoiceId = (await as((tx) => convertDocument(tx, scope(), contractId, "invoice")))!;
    let invoice = (await as((tx) => getDocument(tx, subAccountId, invoiceId)))!;
    expect(invoice).toMatchObject({ kind: "invoice", number: "INV-33", total: 5_310_000, igst: 810_000, paidAmount: 5_310_000, paymentMethod: "bank", paymentReference: "UTR123" });
    const sent = await as((tx) => sendDocument(tx, scope(), invoiceId, { channel: "whatsapp_qr", origin: "https://crm.example.com" }));
    expect(sent.queued.body).toContain("invoice INV-33");
    invoice = (await as((tx) => getDocument(tx, subAccountId, invoiceId)))!;
    expect(invoice.status).toBe("paid");
    await expect(service((tx) => respondToDocument(tx, tokenOf(sent.link), { accept: true }))).rejects.toThrow("can't be answered");

    // Undo the payment, then void: the number stays used.
    await as((tx) => clearDocumentPayment(tx, subAccountId, invoiceId));
    expect((await as((tx) => getDocument(tx, subAccountId, invoiceId)))!).toMatchObject({ status: "sent", paidAt: null });
    await as((tx) => voidDocument(tx, subAccountId, invoiceId));
    await expect(as((tx) => deleteDocument(tx, subAccountId, invoiceId))).rejects.toThrow("Only drafts");
    expect((await service((tx) => getPublicDocument(tx, tokenOf(sent.link))))!.status).toBe("void");
  });

  it("declines with a reason, and a document past its date can't be accepted", async () => {
    const id = await as((tx) => createDocument(tx, scope(), { kind: "estimate", dueDate: "2026-01-01", lines: [{ name: "SEO", qty: 1, unitPrice: 1_000_000, rate: 18 }] }));
    const link = await as((tx) => publishDocument(tx, subAccountId, id, "https://crm.example.com"));
    await expect(service((tx) => respondToDocument(tx, tokenOf(link), { accept: true }))).rejects.toThrow("expired");
    expect(await service((tx) => respondToDocument(tx, tokenOf(link), { accept: false, reason: "Too costly" }))).toBe("declined");
    expect((await as((tx) => getDocument(tx, subAccountId, id)))!).toMatchObject({ status: "declined", declineReason: "Too costly" });
    // Changed and sent again: it's back with the client.
    await as((tx) => updateDocument(tx, subAccountId, id, { dueDate: null }));
    await as((tx) => publishDocument(tx, subAccountId, id, "https://crm.example.com"));
    expect((await as((tx) => getDocument(tx, subAccountId, id)))!).toMatchObject({ status: "sent", declineReason: null });
  });

  it("needs a GSTIN to send a GST document and stores settings per account", async () => {
    const [row] = await t.admin.select().from(billingSettings).where(eq(billingSettings.subAccountId, subAccountId));
    expect(row).toMatchObject({ invoicePrefix: "INV-", bankIfsc: "HDFC0001234" });
    const other = await as((tx) => createSubAccount(tx, { agencyId, name: "No GST Co" }));
    const id = await as((tx) => createDocument(tx, { agencyId, subAccountId: other, userId: owner }, { kind: "invoice", lines: [{ name: "X", qty: 1, unitPrice: 100, rate: 18 }] }));
    await expect(as((tx) => publishDocument(tx, other, id, "https://crm.example.com"))).rejects.toThrow("GSTIN");
    await as((tx) => updateDocument(tx, other, id, { gstMode: "non_gst" }));
    // The non-GST change moved nothing in numbering: it keeps the number it was given.
    const [doc] = await t.admin.select().from(billingDocuments).where(eq(billingDocuments.id, id));
    expect(doc).toMatchObject({ number: "INV-1", total: 100 });
    await as((tx) => publishDocument(tx, other, id, "https://crm.example.com"));
  });
});
