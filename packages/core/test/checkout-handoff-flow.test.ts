import { contacts, formSubmissions, orders, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { leadChecksOff } from "./lead-checks-off";
import {
  captureRequestTracking,
  confirmOrder,
  connectPaymentAccount,
  createAgency,
  createForm,
  createProduct,
  createSubAccount,
  getForm,
  handoffTracking,
  HANDOFF_PARAM,
  loadCheckoutHandoff,
  newField,
  saveForm,
  startCheckout,
  submitForm,
  visitTracking,
  withCheckoutHandoff,
  type TrackingValues,
} from "../src";

// End to end: a funnel's pop-up form on the client's page domain sends the lead on to the app's checkout (another
// address, so none of the page's cookies come along). The signed hand-off on the redirect carries the contact; the
// checkout prefills from it, links the order to that contact and keeps the funnel's tracking (UTMs, fbclid / fbc) for
// Meta's Purchase event. docs/PAYMENTS.md "From a form to the checkout".
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
let formId: string;
let productId: string;
let otherProduct: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const CHROME = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
const T0 = Date.now() - 60_000;
const LANDING = "https://lp.funnel.test/paid-vsl";

/** A browser on one site: its own cookies, as the proxy sets them. Cloudflare in front gives the visitor's IP in cf-connecting-ip. */
function browser(ip: string) {
  const jar: Record<string, string> = {};
  const headers = () => new Headers({ "cf-connecting-ip": ip, "x-forwarded-for": "172.70.1.1", "user-agent": CHROME });
  return {
    jar,
    visit(url: string, nowMs: number, referrer?: string) {
      for (const c of visitTracking({ url, cookie: (n) => jar[n], host: new URL(url).host, nowMs, referrer }).set) jar[c.name] = c.value;
    },
    capture(nowMs: number, body: unknown = {}): TrackingValues {
      return captureRequestTracking({ headers: headers(), cookie: (n) => jar[n], body, nowMs });
    },
  };
}

let n = 0;
function fakeRazorpay() {
  const paid = new Set<string>();
  const f = (async (url: string, init?: RequestInit) => {
    if (url.endsWith("/payment_links") && init?.method === "POST") {
      const id = `plink_ho_${++n}`;
      return Response.json({ id, short_url: `https://rzp.io/i/${id}` });
    }
    const id = url.match(/payment_links\/(plink_ho_\d+)/)?.[1];
    if (id) return Response.json({ id, status: paid.has(id) ? "paid" : "created", payments: paid.has(id) ? [{ payment_id: `pay_${id}`, status: "captured" }] : null });
    return Response.json({ items: [] });
  }) as unknown as typeof fetch;
  return { paid, f };
}

/** The pop-up's submit, as /api/forms/<id>/submit does it: the response, then the hand-off on a checkout redirect. */
async function submitPopup(values: Record<string, string>, tracking: TrackingValues, page: string) {
  const { contactId, ...result } = await visitor((tx) => submitForm(tx, formId, values, { page, referrer: "" }, {}, tracking));
  return { ...result, contactId, redirectUrl: result.redirectUrl ? withCheckoutHandoff(result.redirectUrl, contactId) : null };
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Get Paid Clients" }));
  otherSub = await as((tx) => createSubAccount(tx, { agencyId, name: "Other client" }));
  const scope = { agencyId, subAccountId, userId: owner };
  await as((tx) => connectPaymentAccount(tx, scope, { provider: "razorpay", publicKey: "rzp_test_hoff123", secret: "secret_value_ho" }, async () => {}));
  productId = await as((tx) => createProduct(tx, { agencyId, subAccountId }, { name: "Strategy call", description: null, price: 999, currency: "INR", provider: "razorpay", tags: [], successMessage: null, redirectUrl: null }));
  await as((tx) => connectPaymentAccount(tx, { agencyId, subAccountId: otherSub, userId: owner }, { provider: "razorpay", publicKey: "rzp_test_hoff456", secret: "secret_value_ho2" }, async () => {}));
  otherProduct = await as((tx) => createProduct(tx, { agencyId, subAccountId: otherSub }, { name: "Other", description: null, price: 499, currency: "INR", provider: "razorpay", tags: [], successMessage: null, redirectUrl: null }));

  formId = await as((tx) => createForm(tx, scope, "Paid VSL pop-up"));
  const form = (await as((tx) => getForm(tx, subAccountId, formId)))!;
  const fields = [
    { ...newField("first_name", "name"), required: true },
    { ...newField("email", "email"), required: true },
    { ...newField("phone", "phone"), required: true },
  ];
  await as((tx) => saveForm(tx, subAccountId, formId, { name: "Paid VSL pop-up", fields, settings: { ...form.settings, redirectUrl: `https://crm.app.test/pay/${productId}` } }));
  await leadChecksOff(t.admin);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("pop-up form → checkout hand-off", () => {
  it("carries the contact, prefill and the funnel's UTMs + fbclid to the order, and paying keeps that contact", async () => {
    // The ad click lands on the client's page domain (a direct visit: no referrer).
    const lp = browser("49.36.10.20");
    lp.visit(`${LANDING}?utm_source=facebook&utm_medium=paid&utm_campaign=launch&utm_content=vsl-ad&fbclid=HandOff123`, T0);
    // The pop-up's submit sends the parent page's tracking (forms.js's #asr_trk); the server adds IP and browser.
    const popupTracking = lp.capture(T0 + 5_000, { event_id: "evt-lead-000001", event_source_url: `${LANDING}?utm_source=facebook&utm_campaign=launch&asr_trk=abc` });
    const out = await submitPopup({ name: "Yash Test", email: "yash.buyer@funnel.test", phone: "9845055555", phone__country: "IN" }, popupTracking, `${LANDING}?asr_parent=1&asr_style=x`);

    expect(out.contactId).toMatch(/^[0-9a-f-]{36}$/);
    const redirect = new URL(out.redirectUrl!);
    expect(redirect.pathname).toBe(`/pay/${productId}`);
    const token = redirect.searchParams.get(HANDOFF_PARAM);
    expect(token).toBeTruthy();

    // The submission keeps clean addresses (no forms.js parameters) and the visit's tracking.
    const [sub] = await t.admin.select({ meta: formSubmissions.meta, tracking: formSubmissions.tracking }).from(formSubmissions).where(eq(formSubmissions.contactId, out.contactId!));
    expect(JSON.stringify(sub)).not.toMatch(/asr_trk|asr_style|asr_parent/);
    expect(sub!.tracking).toMatchObject({ utm_source: "facebook", utm_campaign: "launch", utm_content: "vsl-ad", fbclid: "HandOff123", fbc: `fb.1.${T0}.HandOff123`, ip_address: "49.36.10.20", initial_referrer: "direct" });

    // The checkout is on the app's address: a fresh cookie jar, nothing from the landing page.
    const app = browser("49.36.10.20");
    app.visit(redirect.toString(), T0 + 20_000);
    const handoff = await server((tx) => loadCheckoutHandoff(tx, token, productId));
    expect(handoff).toMatchObject({ contactId: out.contactId, name: "Yash Test", email: "yash.buyer@funnel.test" });
    expect(handoff!.phone.replace(/\D/g, "")).toMatch(/9845055555$/);
    // Not for another client account's product, nor with a changed token.
    expect(await server((tx) => loadCheckoutHandoff(tx, token, otherProduct))).toBeNull();
    expect(await server((tx) => loadCheckoutHandoff(tx, `${token!.slice(0, -2)}xx`, productId))).toBeNull();

    // The buyer keeps the prefilled details and pays, as /api/pay/<product> does it.
    const rzp = fakeRazorpay();
    const request = app.capture(T0 + 30_000, { event_id: "evt-purchase-001" });
    const tracking = handoffTracking(handoff, request);
    const { orderId } = await server((tx) => startCheckout(tx, productId, { name: handoff!.name, email: handoff!.email, phone: handoff!.phone, tracking, handoff }, "https://crm.app.test", rzp.f));

    const read = async () => (await t.admin.select({ contactId: orders.contactId, tracking: orders.tracking, providerRef: orders.providerRef, status: orders.status }).from(orders).where(eq(orders.id, orderId)))[0]!;
    const o = await read();
    expect(o.contactId).toBe(out.contactId);
    expect(o.tracking).toMatchObject({
      utm_source: "facebook",
      utm_medium: "paid",
      utm_campaign: "launch",
      utm_content: "vsl-ad",
      fbclid: "HandOff123",
      fbc: `fb.1.${T0}.HandOff123`,
      initial_referrer: "direct",
      ip_address: "49.36.10.20",
      user_agent: CHROME,
      event_id: "evt-purchase-001",
    });
    expect(o.tracking.fbp).toBe(sub!.tracking.fbp); // the landing page's Meta browser id, not the checkout's

    rzp.paid.add(o.providerRef!);
    expect(await server((tx) => confirmOrder(tx, orderId, rzp.f))).toMatchObject({ status: "paid" });
    const paid = await read();
    expect(paid.status).toBe("paid");
    expect(paid.contactId).toBe(out.contactId);
    const people = await t.admin.select({ id: contacts.id }).from(contacts).where(eq(contacts.email, "yash.buyer@funnel.test"));
    expect(people).toEqual([{ id: out.contactId }]);
  });

  it("doesn't link someone else who pays through a forwarded link, and ignores an expired hand-off", async () => {
    const lp = browser("49.36.10.21");
    lp.visit(`${LANDING}?utm_source=facebook&fbclid=Fwd1`, T0);
    const out = await submitPopup({ name: "Lead One", email: "lead.one@funnel.test", phone: "9845011111", phone__country: "IN" }, lp.capture(T0 + 1000), LANDING);
    const token = new URL(out.redirectUrl!).searchParams.get(HANDOFF_PARAM)!;
    const handoff = await server((tx) => loadCheckoutHandoff(tx, token, productId));
    expect(handoff).not.toBeNull();

    const rzp = fakeRazorpay();
    const { orderId } = await server((tx) => startCheckout(tx, productId, { name: "Someone Else", email: "else@funnel.test", phone: "", tracking: {}, handoff }, "https://crm.app.test", rzp.f));
    expect((await t.admin.select({ contactId: orders.contactId }).from(orders).where(eq(orders.id, orderId)))[0]!.contactId).toBeNull();

    expect(await server((tx) => loadCheckoutHandoff(tx, token, productId, Date.now() + 7 * 3_600_000))).toBeNull();
  });

  it("other redirects (not a checkout) get no hand-off", () => {
    const id = "6601bc94-0000-4000-8000-000000000000";
    expect(withCheckoutHandoff("https://lp.funnel.test/thank-you", id)).toBe("https://lp.funnel.test/thank-you");
    expect(withCheckoutHandoff(`https://crm.app.test/pay/${productId}?x=1`, id)).toContain(`${HANDOFF_PARAM}=`);
  });
});
