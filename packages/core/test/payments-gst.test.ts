import { withService, withUser, type UserTx } from "@asr/db";
import { createHmac, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  amountInWords,
  confirmOrder,
  connectPaymentAccount,
  createAgency,
  createCoupon,
  createProduct,
  createSubAccount,
  defaultInvoicePrefix,
  financialYear,
  getCreditNote,
  getInvoice,
  getInvoiceForBuyer,
  getPublicProduct,
  getTaxProfile,
  handlePaymentWebhook,
  invoiceTokenFor,
  isValidGstin,
  listCreditNotes,
  listInvoices,
  processRefund,
  quoteCheckout,
  requestCreditNote,
  requestInvoice,
  requestRefund,
  saveTaxProfile,
  setOrderBump,
  setProductGst,
  startCheckout,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId });
const base = { description: null, tags: [], successMessage: null, redirectUrl: null, currency: "INR" as const, provider: "razorpay" as const };
const profile = { gstin: "27AAPFU0939F1ZV", legalName: "Fit Life Studio LLP", address: "12 FC Road\nPune 411004", hsnSac: "999293", gstRate: 18, invoicePrefix: "fit" };
const fy = financialYear();

let seq = 0;
/** A fake Razorpay: payment links (paid when asked), plans and subscriptions. */
function fakeRzp() {
  const bodies: Record<string, unknown>[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    if (init?.body) bodies.push(JSON.parse(String(init.body)));
    if (url.endsWith("/v1/payment_links")) return Response.json({ id: `plink_g${++seq}`, short_url: "https://rzp.io/i/x" });
    const link = url.match(/payment_links\/(plink_\w+)$/)?.[1];
    if (link) return Response.json({ id: link, status: "paid", payments: [{ payment_id: `pay_${link}`, status: "captured" }] });
    if (url.endsWith("/v1/plans")) return Response.json({ id: `plan_g${++seq}` });
    if (url.endsWith("/v1/subscriptions")) return Response.json({ id: `sub_g${++seq}`, short_url: "https://rzp.io/i/s" });
    return Response.json({});
  }) as unknown as typeof fetch;
  return { f, bodies };
}

const buy = async (productId: string, extras: { bump?: boolean; coupon?: string } = {}) => {
  const { f } = fakeRzp();
  const { orderId } = await service((tx) => startCheckout(tx, productId, { name: "Asha Rao", email: "asha@buyer.test", phone: "", ...extras }, "https://app.test", f));
  await service((tx) => confirmOrder(tx, orderId, f));
  return orderId;
};
const invoiceOf = async (orderId: string) => (await as((tx) => listInvoices(tx, subAccountId))).find((i) => i.orderId === orderId);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Fit Life" }));
  await as((tx) => connectPaymentAccount(tx, { agencyId, subAccountId, userId: owner }, { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1", webhookSecret: "whsec" }, async () => {}));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("GST helpers", () => {
  it("checks GSTINs, names invoice prefixes, financial years and amounts in words", () => {
    expect(isValidGstin("27AAPFU0939F1ZV")).toBe(true);
    expect(isValidGstin("27AAPFU0939F1ZX")).toBe(false); // wrong check digit
    expect(isValidGstin("99AAPFU0939F1ZV")).toBe(false); // no such state
    expect(defaultInvoicePrefix("ABC Fitness")).toBe("ABC");
    expect(defaultInvoicePrefix("Dr. Mehta's clinic")).toBe("DRM");
    expect(defaultInvoicePrefix("123")).toBe("INV");
    expect(financialYear(new Date("2026-03-31T19:00:00Z"))).toBe("2026-27"); // already 1 April in India
    expect(financialYear(new Date("2026-03-31T10:00:00Z"))).toBe("2025-26");
    expect(financialYear(new Date("2027-01-15T00:00:00Z"))).toBe("2026-27");
    expect(amountInWords(118000)).toBe("Rupees One Thousand One Hundred Eighty Only");
    expect(amountInWords(12345678950)).toBe("Rupees Twelve Crore Thirty Four Lakh Fifty Six Thousand Seven Hundred Eighty Nine and Fifty Paise Only");
  });
});

describe("GST invoices", () => {
  it("business profile: defaults the prefix from the name, validates, then saves", async () => {
    expect(await as((tx) => getTaxProfile(tx, subAccountId))).toMatchObject({ invoicePrefix: "FIT", gstRate: 18, complete: false, nextNumber: `FIT/${fy}/0001` });
    await expect(as((tx) => saveTaxProfile(tx, scope(), { ...profile, gstin: "27AAPFU0939F1ZX" }))).rejects.toThrow("GSTIN");
    await expect(as((tx) => saveTaxProfile(tx, scope(), { ...profile, invoicePrefix: "FITL" }))).rejects.toThrow("1 to 3");
    await expect(as((tx) => saveTaxProfile(tx, scope(), { ...profile, legalName: "" }))).rejects.toThrow("legal name");
  });

  it("no invoice until the profile is complete; then Issue invoice works", async () => {
    const product = await as((tx) => createProduct(tx, scope(), { ...base, name: "Yoga basics", price: 1180, gstApplicable: true }));
    // Not registered yet: no GST added, nothing issued.
    expect(await service((tx) => getPublicProduct(tx, product))).toMatchObject({ gst: null, amount: 118000 });
    const orderId = await buy(product);
    expect(await invoiceOf(orderId)).toBeUndefined();

    await as((tx) => saveTaxProfile(tx, scope(), profile));
    expect(await as((tx) => getTaxProfile(tx, subAccountId))).toMatchObject({ invoicePrefix: "FIT", complete: true });
    const id = await as((tx) => requestInvoice(tx, orderId));
    const inv = await as((tx) => getInvoice(tx, subAccountId, id));
    expect(inv).toMatchObject({
      number: `FIT/${fy}/0001`,
      seller: { legalName: "Fit Life Studio LLP", gstin: "27AAPFU0939F1ZV", stateCode: "27", businessName: "Fit Life" },
      buyer: { name: "Asha Rao", email: "asha@buyer.test" },
      placeOfSupply: "27",
      taxable: 100000,
      cgst: 9000,
      sgst: 9000,
      igst: 0,
      total: 118000,
      lines: [{ name: "Yoga basics", hsnSac: "999293", rate: 18, taxable: 100000, total: 118000 }],
    });
  });

  it("exclusive price: GST is added at checkout and the invoice numbers run on", async () => {
    const product = await as((tx) => createProduct(tx, scope(), { ...base, name: "Pilates course", price: 1000, gstApplicable: true, gstInclusive: false, hsnSac: "999294" }));
    expect(await service((tx) => getPublicProduct(tx, product))).toMatchObject({ amount: 100000, gst: { rate: 18, inclusive: false, charge: 118000, tax: 18000 } });
    expect(await service((tx) => quoteCheckout(tx, product, {}))).toMatchObject({ subtotal: 100000, amount: 118000, tax: 18000 });
    const { f, bodies } = fakeRzp();
    const { orderId } = await service((tx) => startCheckout(tx, product, { name: "Ben", email: "ben@buyer.test", phone: "" }, "https://app.test", f));
    expect(bodies.at(-1)).toMatchObject({ amount: 118000 }); // Razorpay is asked for the price + GST
    await service((tx) => confirmOrder(tx, orderId, f));
    const row = (await invoiceOf(orderId))!;
    expect(row).toMatchObject({ number: `FIT/${fy}/0002`, total: 118000 });
    const full = await as((tx) => getInvoice(tx, subAccountId, row.id));
    expect(full).toMatchObject({ taxable: 100000, cgst: 9000, sgst: 9000, lines: [{ hsnSac: "999294", rate: 18 }] });
  });

  it("bump and coupon: the discount is shared, each product taxed its own way", async () => {
    const main = await as((tx) => createProduct(tx, scope(), { ...base, name: "Strength plan", price: 2000, gstApplicable: true, gstInclusive: false }));
    const bump = await as((tx) => createProduct(tx, scope(), { ...base, name: "Recipe book", price: 500 })); // no GST
    await as((tx) => setOrderBump(tx, subAccountId, main, { bumpProductId: bump }));
    await as((tx) => createCoupon(tx, { ...scope(), userId: owner }, { code: "TENOFF", kind: "percent", value: 10, productIds: [] }));
    // Subtotal 2,500, 10% off = 250 shared 200 / 50; main 1,800 + 18% = 2,124; bump 450.
    expect(await service((tx) => quoteCheckout(tx, main, { bump: true, coupon: "TENOFF" }))).toMatchObject({ subtotal: 250000, discount: 25000, amount: 257400, tax: 32400 });
    const orderId = await buy(main, { bump: true, coupon: "TENOFF" });
    const row = (await invoiceOf(orderId))!;
    const full = await as((tx) => getInvoice(tx, subAccountId, row.id));
    expect(full).toMatchObject({
      total: 257400,
      taxable: 180000 + 45000,
      cgst: 16200,
      sgst: 16200,
      lines: [
        { name: "Strength plan", rate: 18, taxable: 180000, total: 212400 },
        { name: "Recipe book", rate: 0, taxable: 45000, cgst: 0, total: 45000 },
      ],
    });
  });

  it("a coupon tied to products discounts only those products' lines, and GST follows", async () => {
    const main = await as((tx) => createProduct(tx, scope(), { ...base, name: "Mobility plan", price: 2000, gstApplicable: true, gstInclusive: false }));
    const bump = await as((tx) => createProduct(tx, scope(), { ...base, name: "Stretch cards", price: 500 })); // no GST
    await as((tx) => setOrderBump(tx, subAccountId, main, { bumpProductId: bump }));
    await as((tx) => createCoupon(tx, { ...scope(), userId: owner }, { code: "PLANTEN", kind: "percent", value: 10, productIds: [main] }));
    await as((tx) => createCoupon(tx, { ...scope(), userId: owner }, { code: "CARDS20", kind: "percent", value: 20, productIds: [bump] }));
    // 10% off the plan only: 200 off; plan 1,800 + 18% = 2,124; cards 500.
    expect(await service((tx) => quoteCheckout(tx, main, { bump: true, coupon: "PLANTEN" }))).toMatchObject({ subtotal: 250000, discount: 20000, amount: 262400, tax: 32400 });
    // 20% off the cards only: 100 off; plan 2,000 + 18% = 2,360; cards 400.
    expect(await service((tx) => quoteCheckout(tx, main, { bump: true, coupon: "CARDS20" }))).toMatchObject({ subtotal: 250000, discount: 10000, amount: 276000, tax: 36000 });
    const orderId = await buy(main, { bump: true, coupon: "CARDS20" });
    const row = (await invoiceOf(orderId))!;
    const full = await as((tx) => getInvoice(tx, subAccountId, row.id));
    expect(full).toMatchObject({
      total: 276000,
      lines: [
        { name: "Mobility plan", rate: 18, taxable: 200000, total: 236000 },
        { name: "Stretch cards", rate: 0, taxable: 40000, total: 40000 },
      ],
    });
  });

  it("refunds of invoiced orders get credit notes, shared across the invoice's lines", async () => {
    const main = await as((tx) => createProduct(tx, scope(), { ...base, name: "Yoga plan", price: 2000, gstApplicable: true, gstInclusive: false }));
    const bump = await as((tx) => createProduct(tx, scope(), { ...base, name: "Mat guide", price: 500 })); // no GST
    await as((tx) => setOrderBump(tx, subAccountId, main, { bumpProductId: bump }));
    const orderId = await buy(main, { bump: true }); // 2,360 (2,000 + 18%) + 500 = 2,860
    const inv = (await invoiceOf(orderId))!;
    expect(inv.total).toBe(286000);
    const rzpRefund = (async (url: string, init?: RequestInit) => {
      const pay = url.match(/payments\/(pay_\w+)\/refund$/)?.[1];
      if (pay && init?.method === "POST") return Response.json({ id: `rfnd_${++seq}`, status: "processed", amount: JSON.parse(String(init.body)).amount });
      return Response.json({});
    }) as unknown as typeof fetch;
    const refundId = await as((tx) => requestRefund(tx, { ...scope(), userId: owner }, orderId, { amount: 1000, reason: "Moved cities", revokeAccess: false }));
    expect(await processRefund(service, refundId, rzpRefund)).toMatchObject({ status: "succeeded" });

    const [row] = (await as((tx) => listCreditNotes(tx, subAccountId))).filter((c) => c.refundId === refundId);
    expect(row).toMatchObject({ invoiceId: inv.id, total: 100000, cancelledAt: null });
    expect(row!.number).toBe(`FIT/CN${fy.slice(2, 4)}${fy.slice(5)}/0001`);
    const note = await as((tx) => getCreditNote(tx, subAccountId, row!.id));
    // 1,000 shared 2,360 : 500 → 825.17 (GST included) and 174.83 (no GST).
    expect(note).toMatchObject({
      invoiceNumber: inv.number,
      reason: "Moved cities",
      total: 100000,
      taxable: 69930 + 17483,
      cgst: 6293,
      sgst: 6294,
      igst: 0,
      lines: [
        { name: "Yoga plan", rate: 18, taxable: 69930, cgst: 6293, sgst: 6294, total: 82517 },
        { name: "Mat guide", rate: 0, taxable: 17483, cgst: 0, sgst: 0, total: 17483 },
      ],
    });
    expect(await as((tx) => requestCreditNote(tx, refundId))).toBe(row!.id); // asking again gives the same note
    expect(await as((tx) => getCreditNote(tx, subAccountId, "not-an-id"))).toBeNull();

    // A refund of an order without an invoice gets no credit note.
    const plain = await as((tx) => createProduct(tx, scope(), { ...base, name: "Drop-in class", price: 300 }));
    const plainOrder = await buy(plain);
    const plainRefund = await as((tx) => requestRefund(tx, { ...scope(), userId: owner }, plainOrder, { revokeAccess: false }));
    expect(await processRefund(service, plainRefund, rzpRefund)).toMatchObject({ status: "succeeded" });
    expect((await as((tx) => listCreditNotes(tx, subAccountId))).some((c) => c.refundId === plainRefund)).toBe(false);
    await expect(as((tx) => requestCreditNote(tx, plainRefund))).rejects.toThrow("No credit note");
  });

  it("a 100% coupon on a GST product: nothing to pay, no tax, no invoice", async () => {
    const product = await as((tx) => createProduct(tx, scope(), { ...base, name: "Free week", price: 500, gstApplicable: true, gstInclusive: false }));
    await as((tx) => createCoupon(tx, { ...scope(), userId: owner }, { code: "FREEWEEK", kind: "percent", value: 100, productIds: [product] }));
    expect(await service((tx) => quoteCheckout(tx, product, { coupon: "FREEWEEK" }))).toMatchObject({ subtotal: 50000, discount: 50000, amount: 0, tax: 0, couponError: null });
    const orderId = await buy(product, { coupon: "FREEWEEK" });
    const [o] = await t.admin.execute<{ status: string; amount: number; tax_amount: number }>(sql`select status, amount, tax_amount from orders where id = ${orderId}`);
    expect(o).toMatchObject({ status: "paid", amount: 0, tax_amount: 0 });
    expect(await invoiceOf(orderId)).toBeUndefined();
    expect(await as((tx) => requestInvoice(tx, orderId)).catch((e: Error) => e.message)).toContain("No invoice");
  });

  it("products without GST get no invoice, and GST can be turned on later", async () => {
    const product = await as((tx) => createProduct(tx, scope(), { ...base, name: "Free trial class", price: 100 }));
    const orderId = await buy(product);
    expect(await invoiceOf(orderId)).toBeUndefined();
    await expect(as((tx) => requestInvoice(tx, orderId))).rejects.toThrow("No invoice");
    await expect(as((tx) => setProductGst(tx, subAccountId, product, { gstApplicable: true, gstInclusive: true, hsnSac: "12" }))).rejects.toThrow("HSN/SAC");
    await as((tx) => setProductGst(tx, subAccountId, product, { gstApplicable: true, gstInclusive: true, hsnSac: null }));
    expect(await invoiceOf(await buy(product))).toBeTruthy();
    const usd = await as((tx) => createProduct(tx, scope(), { ...base, currency: "USD", name: "Intl course", price: 50 }));
    await expect(as((tx) => setProductGst(tx, subAccountId, usd, { gstApplicable: true, gstInclusive: true, hsnSac: null }))).rejects.toThrow("INR prices only");
  });

  it("subscriptions: each charge includes GST and gets its own invoice; the buyer's link works", async () => {
    const product = await as((tx) =>
      createProduct(tx, scope(), { ...base, name: "Monthly membership", price: 999, gstApplicable: true, gstInclusive: false, billing: "subscription", billingInterval: "month", billingIntervalCount: 1 }),
    );
    const { f, bodies } = fakeRzp();
    const started = await service((tx) => startCheckout(tx, product, { name: "Cy", email: "cy@buyer.test", phone: "" }, "https://app.test", f));
    expect(bodies.find((b) => "period" in b)).toMatchObject({ item: { amount: 117882 } }); // 999 + 18%
    const rzpSub = started.url === "https://rzp.io/i/s" ? `sub_g${seq}` : "";
    const event = (pay: string) =>
      JSON.stringify({ event: "subscription.charged", payload: { subscription: { entity: { id: rzpSub, notes: { subscription_id: started.orderId } } }, payment: { entity: { id: pay, amount: 117882 } } } });
    for (const pay of ["pay_m1abcd", "pay_m2abcd"]) {
      const body = event(pay);
      await service((tx) => handlePaymentWebhook(tx, "razorpay", subAccountId, body, new Headers({ "x-razorpay-signature": createHmac("sha256", "whsec").update(body).digest("hex") }), undefined, f));
    }
    const subInvoices = (await t.admin.execute<{ number: string; total: number; cgst: number }>(
      sql`select i.number, i.total, i.cgst from invoices i join orders o on o.id = i.order_id where o.subscription_id = ${started.orderId} order by i.seq`,
    ));
    expect(subInvoices.map((i) => i.total)).toEqual([117882, 117882]);
    expect(subInvoices[0]!.cgst).toBe(8991); // 117882 - 99900 = 17982, split in two

    const token = await service((tx) => invoiceTokenFor(tx, { subscriptionId: started.orderId }));
    expect(token).toBeTruthy();
    expect(await service((tx) => getInvoiceForBuyer(tx, token!))).toMatchObject({ number: subInvoices[1]!.number, total: 117882 });
    expect(await service((tx) => getInvoiceForBuyer(tx, `${token!.split(".")[0]}.forged-signature-xxxxx`))).toBeNull();
  });
});
