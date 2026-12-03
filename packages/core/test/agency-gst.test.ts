import { agencies, agencyInvoices, platformAdmins, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  agencyBillingInput,
  billingConfig,
  createAgency,
  getAgencyBillingProfile,
  getAgencyInvoice,
  getPlatformTaxProfile,
  handleBillingWebhook,
  listAgencyInvoices,
  listAllAgencyInvoices,
  saveAgencyBillingProfile,
  savePlatformTaxProfile,
  startAgencySubscription,
} from "../src";

let t: TestDb;
let asrOwner: string;
let ownerA: string;
let ownerB: string;
let agencyA: string;
let agencyB: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

const cfg = billingConfig({
  PLATFORM_RAZORPAY_KEY_ID: "rzp_test_platform",
  PLATFORM_RAZORPAY_KEY_SECRET: "platform_secret",
  PLATFORM_RAZORPAY_WEBHOOK_SECRET: "platform_wh",
  PLATFORM_RAZORPAY_PLAN_STARTER: "plan_starter",
  PLATFORM_RAZORPAY_PLAN_PRO: "plan_pro",
})!;

const fakeRzp = (subId: string) =>
  (async (url: string) => (url.endsWith("/subscriptions") ? Response.json({ id: subId, short_url: "https://rzp.io/i/x" }) : Response.json({ id: subId }))) as unknown as typeof fetch;

/** A signed subscription.charged webhook from ASR's Razorpay account. */
const charged = (subId: string, paymentId: string, amount: number, currency = "INR") => {
  const body = JSON.stringify({
    event: "subscription.charged",
    payload: {
      subscription: { entity: { id: subId, current_end: 1_900_000_000, notes: {} } },
      payment: { entity: { id: paymentId, amount, currency, status: "captured" } },
    },
  });
  return { body, headers: new Headers({ "x-razorpay-signature": createHmac("sha256", "platform_wh").update(body).digest("hex") }) };
};
const deliver = (e: { body: string; headers: Headers }) => server((tx) => handleBillingWebhook(tx, "razorpay", e.body, e.headers, cfg));

beforeAll(async () => {
  t = await createTestDb();
  asrOwner = await t.createUser("asr-owner@example.com");
  ownerA = await t.createUser("a@example.com");
  ownerB = await t.createUser("b@example.com");
  await t.admin.insert(platformAdmins).values({ userId: asrOwner, role: "owner" });
  agencyA = await as(ownerA, (tx) => createAgency(tx, { name: "Alpha Agency", slug: "alpha" }));
  agencyB = await as(ownerB, (tx) => createAgency(tx, { name: "Beta Agency", slug: "beta" }));
  await t.admin.update(agencies).set({ plan: "free" });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("agency billing GST invoices", () => {
  it("billing details: state comes from the GSTIN, address needed with one; only the agency's owners see them", async () => {
    expect(agencyBillingInput.safeParse({ legalName: "X", gstin: "", stateCode: "", address: "" }).success).toBe(false);
    expect(agencyBillingInput.parse({ legalName: "X", gstin: "", stateCode: "29", address: "" })).toMatchObject({ gstin: null, stateCode: "29" });
    expect(agencyBillingInput.safeParse({ legalName: "X", gstin: "29AAGCB7383J1Z4", stateCode: "07", address: "" }).success).toBe(false);
    expect(agencyBillingInput.parse({ legalName: "X", gstin: "29aagcb7383j1z4", stateCode: "07", address: "MG Road, Bengaluru" })).toMatchObject({ gstin: "29AAGCB7383J1Z4", stateCode: "29" });

    // Subscribing needs the billing details first.
    await expect(as(ownerA, (tx) => startAgencySubscription(tx, agencyA, "starter", "https://app.test", fakeRzp("sub_A"), cfg))).rejects.toThrow("billing details");
    await as(ownerA, (tx) => saveAgencyBillingProfile(tx, agencyA, { legalName: "Alpha Media Pvt Ltd", gstin: "29AAGCB7383J1Z4", stateCode: "", address: "MG Road, Bengaluru" }));
    await as(ownerB, (tx) => saveAgencyBillingProfile(tx, agencyB, { legalName: "Beta Agency", gstin: "", stateCode: "27", address: "" }));
    expect(await as(ownerB, (tx) => getAgencyBillingProfile(tx, agencyA))).toBeNull();
    await expect(as(ownerB, (tx) => saveAgencyBillingProfile(tx, agencyA, { legalName: "Hijack", gstin: "", stateCode: "27", address: "" }))).rejects.toThrow("agency owners");
    expect((await as(ownerA, (tx) => getAgencyBillingProfile(tx, agencyA)))?.stateCode).toBe("29");
    await as(ownerA, (tx) => startAgencySubscription(tx, agencyA, "starter", "https://app.test", fakeRzp("sub_A"), cfg));
    await as(ownerB, (tx) => startAgencySubscription(tx, agencyB, "pro", "https://app.test", fakeRzp("sub_B"), cfg));
  });

  it("no invoice until ASR's GST details are saved; only the platform owner saves them", async () => {
    await deliver(charged("sub_A", "pay_A0test001", 353_882));
    expect(await t.admin.select().from(agencyInvoices)).toHaveLength(0);
    expect(await as(ownerA, (tx) => getPlatformTaxProfile(tx))).toMatchObject({ complete: false, invoicePrefix: "ASR" });
    await expect(
      as(ownerA, (tx) => savePlatformTaxProfile(tx, { gstin: "27AAPFU0939F1ZV", legalName: "ASR Media", address: "Pune", hsnSac: "998314", gstRate: 18, invoicePrefix: "ASR" })),
    ).rejects.toThrow("platform owner");
    await as(asrOwner, (tx) => savePlatformTaxProfile(tx, { gstin: "27AAPFU0939F1ZV", legalName: "ASR Media Pro LLP", address: "1 FC Road, Pune", hsnSac: "998314", gstRate: 18, invoicePrefix: "asr" }));
    const p = await as(asrOwner, (tx) => getPlatformTaxProfile(tx));
    expect(p).toMatchObject({ complete: true, invoicePrefix: "ASR" });
    expect(p.nextNumber).toMatch(/^ASR\/\d{4}-\d{2}\/0001$/);
  });

  it("each charge gets one invoice: IGST outside ASR's state, CGST + SGST inside; numbers ASR/FY/0001 onwards", async () => {
    await deliver(charged("sub_A", "pay_A1test001", 354_000)); // Karnataka agency, ASR in Maharashtra: IGST
    await deliver(charged("sub_A", "pay_A1test001", 354_000)); // the same webhook again
    await deliver(charged("sub_B", "pay_B1test001", 118_000)); // Maharashtra agency: CGST + SGST
    await deliver(charged("sub_B", "pay_B2test001", 500, "USD")); // not INR: no GST invoice
    await deliver(charged("sub_unknown", "pay_X1test001", 118_000));

    const a = await as(ownerA, (tx) => listAgencyInvoices(tx, agencyA));
    expect(a).toHaveLength(1);
    expect(a[0]!.number).toMatch(/^ASR\/\d{4}-\d{2}\/0001$/);
    const inv = (await as(ownerA, (tx) => getAgencyInvoice(tx, a[0]!.id, agencyA)))!;
    expect(inv).toMatchObject({ placeOfSupply: "29", taxable: 300_000, igst: 54_000, cgst: 0, sgst: 0, total: 354_000 });
    expect(inv.buyer).toMatchObject({ name: "Alpha Media Pvt Ltd", gstin: "29AAGCB7383J1Z4", stateCode: "29", address: "MG Road, Bengaluru" });
    expect(inv.seller).toMatchObject({ gstin: "27AAPFU0939F1ZV", stateCode: "27" });
    expect(inv.lines[0]).toMatchObject({ name: "ASR All-in-One Starter plan (subscription)", hsnSac: "998314", rate: 18 });

    const b = await as(ownerB, (tx) => listAgencyInvoices(tx, agencyB));
    expect(b).toHaveLength(1);
    expect(b[0]!.number).toMatch(/\/0002$/);
    expect(await as(ownerB, (tx) => getAgencyInvoice(tx, b[0]!.id, agencyB))).toMatchObject({ placeOfSupply: "27", taxable: 100_000, cgst: 9_000, sgst: 9_000, igst: 0 });

    // Agencies see only their own; the platform owner sees all (ASR's own sales).
    expect(await as(ownerB, (tx) => getAgencyInvoice(tx, a[0]!.id))).toBeNull();
    expect(await as(ownerB, (tx) => listAgencyInvoices(tx, agencyA))).toHaveLength(0);
    expect(await as(asrOwner, (tx) => listAllAgencyInvoices(tx))).toHaveLength(2);
    expect(await as(ownerA, (tx) => listAllAgencyInvoices(tx))).toHaveLength(1);
  });

  it("invoices can't be written or changed outside the database function", async () => {
    const [row] = await t.admin.select().from(agencyInvoices).limit(1);
    await expect(as(ownerA, (tx) => tx.update(agencyInvoices).set({ total: 1 }).where(eq(agencyInvoices.id, row!.id)))).rejects.toThrow();
    await expect(as(ownerA, (tx) => tx.insert(agencyInvoices).values({ ...row!, id: undefined, providerPaymentId: "pay_forged0001", seq: 99 }))).rejects.toThrow();
  });
});
