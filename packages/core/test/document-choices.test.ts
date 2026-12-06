import { billingDocuments, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  convertDocument,
  createAgency,
  createDocument,
  createSubAccount,
  getDocument,
  getPublicDocument,
  publishDocument,
  respondToDocument,
  saveDocumentAsTemplate,
  getDocumentTemplate,
  saveTaxProfile,
  updateDocument,
} from "../src";
import { applyChoices, computeLines } from "../src/document-math";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const tokenOf = (link: string) => link.split("/").pop()!;

// Within Maharashtra (CGST + SGST), 18% GST.
const LINES = [
  { name: "Website", qty: 1, unitPrice: 5_000_000, rate: 18 },
  { name: "SEO add-on", qty: 1, unitPrice: 1_000_000, rate: 18, optional: true, selected: false },
  { name: "Care plan", qty: 1, unitPrice: 200_000, rate: 18, optional: true, selected: true },
  { name: "Extra pages", qty: 2, unitPrice: 300_000, rate: 18, qtyEditable: true, maxQty: 10 },
];

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
  await as((tx) => saveTaxProfile(tx, { agencyId, subAccountId }, { gstin: "27ABCDE1234F1Z0", legalName: "ASR Media Pvt Ltd", address: "Pune", hsnSac: "998361", gstRate: 18, invoicePrefix: "ASR" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("line maths with choices", () => {
  it("leaves unticked optional lines out of the totals, the same as the database", async () => {
    const { lines, totals } = computeLines(LINES, "gst", "27", "27");
    // 50,000 + 2,000 + 2 × 3,000 = 58,000 before GST; the SEO add-on isn't counted.
    expect(totals).toEqual({ subtotal: 5_800_000, cgst: 522_000, sgst: 522_000, igst: 0, total: 6_844_000 });
    expect(lines[1]).toMatchObject({ amount: 1_000_000, optional: true, selected: false });
    expect(lines[3]).toMatchObject({ qtyEditable: true, maxQty: 10 });
    expect(lines[0]).not.toHaveProperty("optional");
    const [db] = await t.admin.execute<{ subtotal: number; total: number; lines: unknown[] }>(
      sql`select * from app.document_lines(${JSON.stringify(LINES)}::jsonb, 'gst', '27', '27')`,
    );
    expect(db).toMatchObject({ subtotal: 5_800_000, total: 6_844_000 });
    expect(db!.lines).toEqual(lines.map((l) => ({ ...l, description: null, hsnSac: null })));
  });

  it("applies the client's choices: drops unticked lines, sets quantities, removes the flags", () => {
    const out = applyChoices(LINES, [{}, { selected: true }, { selected: false }, { qty: 5 }]);
    expect(out.map((l) => [l.name, l.qty])).toEqual([["Website", 1], ["SEO add-on", 1], ["Extra pages", 5]]);
    expect(out.some((l) => "optional" in l || "qtyEditable" in l)).toBe(false);
    // No choices: the lines as they start.
    expect(applyChoices(LINES, null).map((l) => l.name)).toEqual(["Website", "Care plan", "Extra pages"]);
    expect(() => applyChoices(LINES, [{}, {}, {}, { qty: 11 }])).toThrow("from 1 to 10");
    expect(() => applyChoices(LINES, [{}])).toThrow("out of date");
  });
});

describe("optional lines and client quantities", () => {
  it("are kept on proposals and estimates; the client's choices become the lines when they accept", async () => {
    const id = await as((tx) => createDocument(tx, scope(), { kind: "estimate", lines: LINES }));
    let doc = (await as((tx) => getDocument(tx, subAccountId, id)))!;
    expect(doc.total).toBe(6_844_000);
    expect(doc.lines.map((l) => [l.optional ?? false, l.selected ?? null, l.qtyEditable ?? false, l.maxQty ?? null])).toEqual([
      [false, null, false, null],
      [true, false, false, null],
      [true, true, false, null],
      [false, null, true, 10],
    ]);
    // A quantity above its maximum isn't saved, by the app or the database.
    await expect(as((tx) => updateDocument(tx, subAccountId, id, { lines: [{ ...LINES[3]!, qty: 11 }] }))).rejects.toThrow("most the client can pick");
    await expect(as((tx) => tx.update(billingDocuments).set({ lines: [{ ...LINES[3]!, qty: 11 }] as never }).where(eq(billingDocuments.id, id)))).rejects.toThrow();

    const link = await as((tx) => publishDocument(tx, subAccountId, id, "https://crm.example.com"));
    const pub = (await service((tx) => getPublicDocument(tx, tokenOf(link))))!;
    expect(pub.lines[1]).toMatchObject({ optional: true, selected: false });

    // Choices that don't fit are refused and nothing changes.
    await expect(service((tx) => respondToDocument(tx, tokenOf(link), { accept: true, choices: [{}, {}, {}, { qty: 50 }] }))).rejects.toThrow("Pick a quantity from 1 to 10");
    await expect(service((tx) => respondToDocument(tx, tokenOf(link), { accept: true, choices: [{}, {}] }))).rejects.toThrow("out of date");
    await expect(service((tx) => respondToDocument(tx, tokenOf(link), { accept: true, choices: [{}, {}, {}, { qty: 2.5 }] }))).rejects.toThrow("Pick a quantity");
    expect((await as((tx) => getDocument(tx, subAccountId, id)))!.status).toBe("viewed");

    // SEO ticked, care plan unticked, 4 extra pages: 50,000 + 10,000 + 12,000 = 72,000 + 18% GST.
    expect(await service((tx) => respondToDocument(tx, tokenOf(link), { accept: true, name: "Ravi", choices: [{}, { selected: true }, { selected: false }, { qty: 4 }] }))).toBe("accepted");
    doc = (await as((tx) => getDocument(tx, subAccountId, id)))!;
    expect(doc).toMatchObject({ status: "accepted", subtotal: 7_200_000, total: 8_496_000 });
    expect(doc.lines.map((l) => [l.name, l.qty])).toEqual([["Website", 1], ["SEO add-on", 1], ["Extra pages", 4]]);
    expect(doc.lines.some((l) => l.optional || l.qtyEditable || "selected" in l || "maxQty" in l)).toBe(false);

    // The invoice made from it bills what was agreed.
    const invoiceId = (await as((tx) => convertDocument(tx, scope(), id, "invoice")))!;
    expect((await as((tx) => getDocument(tx, subAccountId, invoiceId)))!).toMatchObject({ kind: "invoice", total: 8_496_000 });
  });

  it("accepts with the lines as they start when the client changes nothing, and needs at least one item", async () => {
    const id = await as((tx) => createDocument(tx, scope(), { kind: "proposal", lines: LINES }));
    const link = await as((tx) => publishDocument(tx, subAccountId, id, "https://crm.example.com"));
    expect(await service((tx) => respondToDocument(tx, tokenOf(link), { accept: true }))).toBe("accepted");
    const doc = (await as((tx) => getDocument(tx, subAccountId, id)))!;
    expect(doc.lines.map((l) => [l.name, l.qty])).toEqual([["Website", 1], ["Care plan", 1], ["Extra pages", 2]]);
    expect(doc.total).toBe(6_844_000);

    const onlyOptional = await as((tx) => createDocument(tx, scope(), { kind: "estimate", lines: [LINES[1]!] }));
    const link2 = await as((tx) => publishDocument(tx, subAccountId, onlyOptional, "https://crm.example.com"));
    await expect(service((tx) => respondToDocument(tx, tokenOf(link2), { accept: true, choices: [{ selected: false }] }))).rejects.toThrow("Pick at least one item");
    // Declining needs no choices.
    expect(await service((tx) => respondToDocument(tx, tokenOf(link2), { accept: false }))).toBe("declined");
  });

  it("a proposal keeps them when it becomes an estimate; contracts and invoices take the lines as they stand", async () => {
    const id = await as((tx) => createDocument(tx, scope(), { kind: "proposal", lines: LINES }));
    const estimateId = (await as((tx) => convertDocument(tx, scope(), id, "estimate")))!;
    expect((await as((tx) => getDocument(tx, subAccountId, estimateId)))!.lines.filter((l) => l.optional || l.qtyEditable)).toHaveLength(3);
    const contractId = (await as((tx) => convertDocument(tx, scope(), id, "contract")))!;
    const contract = (await as((tx) => getDocument(tx, subAccountId, contractId)))!;
    expect(contract.lines.map((l) => l.name)).toEqual(["Website", "Care plan", "Extra pages"]);
    expect(contract.lines.some((l) => l.optional || l.qtyEditable)).toBe(false);
    expect(contract.total).toBe(6_844_000);

    // Saved straight onto an invoice (MCP or API): the database drops unticked lines and the flags.
    const invoiceId = await as((tx) => createDocument(tx, scope(), { kind: "invoice", lines: LINES }));
    const invoice = (await as((tx) => getDocument(tx, subAccountId, invoiceId)))!;
    expect(invoice.lines.map((l) => l.name)).toEqual(["Website", "Care plan", "Extra pages"]);
    expect(invoice.lines.some((l) => "optional" in l || "qtyEditable" in l)).toBe(false);
  });

  it("templates keep the flags", async () => {
    const id = await as((tx) => createDocument(tx, scope(), { kind: "estimate", lines: LINES }));
    const templateId = await as((tx) => saveDocumentAsTemplate(tx, scope(), id, "Website with add-ons"));
    const tpl = (await as((tx) => getDocumentTemplate(tx, subAccountId, templateId)))!;
    expect(tpl.lines[1]).toMatchObject({ optional: true, selected: false });
    expect(tpl.lines[3]).toMatchObject({ qtyEditable: true, maxQty: 10 });
  });
});
