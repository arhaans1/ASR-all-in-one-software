import { orders, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  acceptOffer,
  afterOrderOffers,
  confirmOrder,
  connectPaymentAccount,
  createAgency,
  createProduct,
  createSubAccount,
  getOfferPage,
  listContacts,
  offersDoneUrl,
  offerToken,
  setProductOffers,
  startCheckout,
  verifyOfferToken,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
let ticket: string; // ₹19, Razorpay, upsell VIP + downsell replay
let vip: string; // ₹999
let replay: string; // ₹299
let course: string; // $10, Stripe, upsell coaching
let coaching: string; // $49
let plain: string; // $5, Stripe, no offers
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const buyer = { name: "Asha Iyer", email: "asha@buyer.test", phone: "+919876543210" };
const ORIGIN = "https://crm.example.com";

type Call = { url: string; method: string; body: string; headers: Record<string, string> };

let n = 0; // ids stay unique across fakes (provider refs are unique)
/** Fake Razorpay links and Stripe sessions / payment intents. `paid` holds the refs the buyer paid. */
function fakeProviders(opts: { confirm?: "ok" | "auth" } = {}) {
  const calls: Call[] = [];
  const paid = new Set<string>();
  const savedSessions = new Set<string>();
  const f = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const headers = Object.fromEntries(Object.entries((init?.headers as Record<string, string>) ?? {}));
    calls.push({ url, method, body: String(init?.body ?? ""), headers });
    if (url.endsWith("/payment_links") && method === "POST") {
      const id = `plink_o${++n}`;
      return Response.json({ id, short_url: `https://rzp.io/i/${id}` });
    }
    const link = url.match(/payment_links\/(plink_\w+)/)?.[1];
    if (link) return Response.json({ id: link, status: paid.has(link) ? "paid" : "created", payments: paid.has(link) ? [{ payment_id: `pay_${link}`, status: "captured" }] : null });
    if (url.endsWith("/v1/checkout/sessions") && method === "POST") {
      const id = `cs_test${++n}`;
      if (new URLSearchParams(String(init?.body ?? "")).get("payment_intent_data[setup_future_usage]") === "off_session") savedSessions.add(id);
      return Response.json({ id, url: `https://checkout.stripe.com/${id}` });
    }
    const session = url.match(/checkout\/sessions\/(cs_\w+)/)?.[1];
    if (session) {
      const saved = savedSessions.has(session);
      const pi = { id: `pi_main_${session}`, payment_method: "pm_card_1", setup_future_usage: saved ? "off_session" : null };
      return Response.json({ id: session, payment_status: paid.has(session) ? "paid" : "unpaid", customer: saved ? "cus_1" : null, payment_intent: url.includes("expand") ? pi : pi.id });
    }
    if (url.endsWith("/v1/payment_intents") && method === "POST") return Response.json({ id: `pi_offer${++n}`, status: "requires_confirmation" });
    const confirm = url.match(/payment_intents\/(pi_\w+)\/confirm/)?.[1];
    if (confirm) {
      if (opts.confirm === "auth") return Response.json({ error: { code: "authentication_required", message: "This payment needs the customer." } }, { status: 402 });
      paid.add(confirm);
      return Response.json({ id: confirm, status: "succeeded" });
    }
    const pi = url.match(/payment_intents\/(pi_\w+)$/)?.[1];
    if (pi) return Response.json({ id: pi, status: paid.has(pi) ? "succeeded" : "requires_payment_method" });
    return Response.json({});
  }) as unknown as typeof fetch;
  return { f, calls, paid };
}

const product = (name: string, price: number, provider: "razorpay" | "stripe", currency: "INR" | "USD", tags: string[] = [], sub = subAccountId) =>
  as((tx) => createProduct(tx, { agencyId, subAccountId: sub }, { name, description: `${name} description`, price, currency, provider, tags, successMessage: null, redirectUrl: null }));

/** A paid main order (provider says paid, buyer returns). */
async function paidMain(productId: string, p: ReturnType<typeof fakeProviders>) {
  const { orderId } = await visitor((tx) => startCheckout(tx, productId, buyer, ORIGIN, p.f));
  const [o] = await t.admin.select({ ref: orders.providerRef }).from(orders).where(eq(orders.id, orderId));
  p.paid.add(o!.ref);
  expect((await visitor((tx) => confirmOrder(tx, orderId, p.f)))!.status).toBe("paid");
  return orderId;
}
const orderRow = async (id: string) => (await t.admin.select().from(orders).where(eq(orders.id, id)))[0]!;
const offerOrder = async (parent: string, step: string) =>
  (await t.admin.select().from(orders).where(sql`${orders.parentOrderId} = ${parent} and ${orders.offerStep} = ${step}`))[0];

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Webinar Co" }));
  otherSub = await as((tx) => createSubAccount(tx, { agencyId, name: "Other Co" }));
  const scope = { agencyId, subAccountId, userId: owner };
  await as((tx) => connectPaymentAccount(tx, scope, { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1" }, async () => {}));
  await as((tx) => connectPaymentAccount(tx, scope, { provider: "stripe", secret: "sk_test_secret_value_1" }, async () => {}));
  ticket = await product("Masterclass ticket", 19, "razorpay", "INR", ["ticket"]);
  vip = await product("VIP recordings", 999, "razorpay", "INR", ["vip"]);
  replay = await product("Replay only", 299, "razorpay", "INR", ["replay"]);
  course = await product("Mini course", 10, "stripe", "USD");
  coaching = await product("Coaching call", 49, "stripe", "USD", ["coaching"]);
  plain = await product("Plain thing", 5, "stripe", "USD");
});

afterAll(async () => {
  await t?.cleanup();
});

describe("setting offers", () => {
  it("only one-time products of the account with the same currency and provider; a downsell needs an upsell", async () => {
    const usdThing = await product("Dollar thing", 20, "razorpay", "USD");
    const foreign = await product("Not yours", 99, "razorpay", "INR", [], otherSub);
    await expect(as((tx) => setProductOffers(tx, subAccountId, ticket, { upsellProductId: usdThing, downsellProductId: null }))).rejects.toThrow(/same currency and payment provider/);
    await expect(as((tx) => setProductOffers(tx, subAccountId, ticket, { upsellProductId: coaching, downsellProductId: null }))).rejects.toThrow(/same currency and payment provider/);
    await expect(as((tx) => setProductOffers(tx, subAccountId, ticket, { upsellProductId: foreign, downsellProductId: null }))).rejects.toThrow(/pick one of your products/i);
    await expect(as((tx) => setProductOffers(tx, subAccountId, ticket, { upsellProductId: ticket, downsellProductId: null }))).rejects.toThrow(/after itself/);
    await expect(as((tx) => setProductOffers(tx, subAccountId, ticket, { upsellProductId: null, downsellProductId: replay }))).rejects.toThrow(/upsell first/);
    await expect(as((tx) => setProductOffers(tx, subAccountId, ticket, { upsellProductId: vip, downsellProductId: vip }))).rejects.toThrow(/different products/);
    await t.admin.execute(sql`update public.products set billing = 'subscription', billing_interval = 'month', billing_interval_count = 1 where id = ${replay}`);
    await expect(as((tx) => setProductOffers(tx, subAccountId, ticket, { upsellProductId: vip, downsellProductId: replay }))).rejects.toThrow(/one-time product/);
    await t.admin.execute(sql`update public.products set billing = 'one_time', billing_interval = null, billing_interval_count = null where id = ${replay}`);

    await as((tx) => setProductOffers(tx, subAccountId, ticket, { upsellProductId: vip, upsellHeadline: "  Add the VIP recordings  ", upsellDescription: "All sessions, forever.", downsellProductId: replay }));
    await as((tx) => setProductOffers(tx, subAccountId, course, { upsellProductId: coaching }));
    // A product with offers can't become a subscription.
    await expect(t.admin.execute(sql`update public.products set billing = 'subscription', billing_interval = 'month', billing_interval_count = 1 where id = ${ticket}`)).rejects.toMatchObject({
      cause: { code: "22023" },
    });
  });
});

describe("Razorpay: upsell, downsell, thank-you", () => {
  it("a paid order goes to the upsell; yes opens a filled-in payment link (reused while open); paid goes to the main thank-you", async () => {
    const p = fakeProviders();
    const main = await paidMain(ticket, p);
    const next = await visitor((tx) => afterOrderOffers(tx, main, true, false));
    expect(next.redirect).toBe(`/pay/offer/${offerToken(main, "upsell")}`);
    const token = offerToken(main, "upsell");
    const page = (await visitor((tx) => getOfferPage(tx, token)))!;
    expect(page).toMatchObject({ step: "upsell", headline: "Add the VIP recordings", description: "All sessions, forever.", productName: "VIP recordings", amount: 99900, currency: "INR", boughtProductName: "Masterclass ticket", accepted: false, expired: false, oneClick: false });
    expect(page.declineUrl).toBe(`/pay/offer/${offerToken(main, "downsell")}`);

    const yes = await visitor((tx) => acceptOffer(tx, token, ORIGIN, p.f));
    expect(yes.url).toMatch(/^https:\/\/rzp\.io\/i\/plink_o\d+$/);
    const link = JSON.parse(p.calls.filter((c) => c.url.endsWith("/payment_links")).at(-1)!.body);
    expect(link).toMatchObject({ amount: 99900, currency: "INR", customer: { name: buyer.name, email: buyer.email, contact: buyer.phone } });
    const offer = (await offerOrder(main, "upsell"))!;
    expect(offer).toMatchObject({ status: "pending", productId: vip, amount: 99900, parentOrderId: main, offerStep: "upsell", checkoutUrl: yes.url });
    expect(offer.customer).toMatchObject({ email: buyer.email });
    expect(link.callback_url).toBe(`${ORIGIN}/pay/return?order=${offer.id}`);
    // Yes again while it's open: the same link, no new one.
    const links = p.calls.filter((c) => c.url.endsWith("/payment_links")).length;
    expect((await visitor((tx) => acceptOffer(tx, token, ORIGIN, p.f))).url).toBe(yes.url);
    expect(p.calls.filter((c) => c.url.endsWith("/payment_links")).length).toBe(links);
    // Not paid yet: the return page offers "No thanks, continue" (the downsell).
    expect(await visitor((tx) => afterOrderOffers(tx, offer.id, false, false))).toEqual({ redirect: null, continueUrl: `/pay/offer/${offerToken(main, "downsell")}` });

    p.paid.add(offer.providerRef);
    expect((await visitor((tx) => confirmOrder(tx, offer.id, p.f)))!.status).toBe("paid");
    expect((await visitor((tx) => afterOrderOffers(tx, offer.id, true, false))).redirect).toBe(offersDoneUrl(main));
    expect(await visitor((tx) => afterOrderOffers(tx, main, true, true))).toEqual({ redirect: null, continueUrl: null });
    // Already bought: yes again just goes on; the page says accepted.
    expect((await visitor((tx) => acceptOffer(tx, token, ORIGIN, p.f))).url).toBe(`${ORIGIN}/pay/return?order=${offer.id}`);
    expect((await visitor((tx) => getOfferPage(tx, token)))!.accepted).toBe(true);
    // The buyer got the offer product's tags like any purchase.
    const { rows } = await as((tx) => listContacts(tx, subAccountId, { q: "asha" }));
    expect(rows[0]!.tags).toEqual(expect.arrayContaining(["ticket", "vip", "customer"]));
  });

  it("no thanks shows the downsell, whose no goes to the thank-you; forged and expired links get nothing", async () => {
    const p = fakeProviders();
    const main = await paidMain(ticket, p);
    const down = (await visitor((tx) => getOfferPage(tx, offerToken(main, "downsell"))))!;
    expect(down).toMatchObject({ step: "downsell", productName: "Replay only", amount: 29900, headline: "Before you go: Replay only", description: "Replay only description" });
    expect(down.declineUrl).toBe(offersDoneUrl(main));

    expect(verifyOfferToken(`${main}.u.forgedsignature0000000`)).toBeNull();
    expect(await visitor((tx) => getOfferPage(tx, `${main}.u.forgedsignature0000000`))).toBeNull();
    await expect(visitor((tx) => acceptOffer(tx, `${main}.d.forgedsignature0000000`, ORIGIN, p.f))).rejects.toThrow(/isn't valid/);
    // An unpaid order has no offers.
    const { orderId: unpaid } = await visitor((tx) => startCheckout(tx, ticket, buyer, ORIGIN, p.f));
    expect(await visitor((tx) => getOfferPage(tx, offerToken(unpaid, "upsell")))).toBeNull();
    expect(await visitor((tx) => afterOrderOffers(tx, unpaid, false, false))).toEqual({ redirect: null, continueUrl: null });

    await t.admin.execute(sql`update public.orders set paid_at = now() - interval '3 hours' where id = ${main}`);
    expect((await visitor((tx) => getOfferPage(tx, offerToken(main, "upsell"))))!.expired).toBe(true);
    await expect(visitor((tx) => acceptOffer(tx, offerToken(main, "upsell"), ORIGIN, p.f))).rejects.toThrow(/expired/);
    expect((await visitor((tx) => afterOrderOffers(tx, main, true, false))).redirect).toBeNull();
    expect(await offerOrder(main, "upsell")).toBeUndefined();
  });
});

describe("Stripe: one click", () => {
  it("keeps the card at checkout only when an offer follows, and yes charges it straight away", async () => {
    const p = fakeProviders({ confirm: "ok" });
    await visitor((tx) => startCheckout(tx, plain, buyer, ORIGIN, p.f));
    expect(new URLSearchParams(p.calls.at(-1)!.body).get("payment_intent_data[setup_future_usage]")).toBeNull();
    const main = await paidMain(course, p);
    const sessionBody = new URLSearchParams(p.calls.find((c) => c.url.endsWith("/v1/checkout/sessions") && c.method === "POST" && c.body.includes("Mini"))!.body);
    expect(sessionBody.get("payment_intent_data[setup_future_usage]")).toBe("off_session");
    expect(sessionBody.get("customer_creation")).toBe("always");

    const token = offerToken(main, "upsell");
    expect((await visitor((tx) => getOfferPage(tx, token)))!.oneClick).toBe(true);
    const yes = await visitor((tx) => acceptOffer(tx, token, ORIGIN, p.f));
    const offer = (await offerOrder(main, "upsell"))!;
    expect(yes.url).toBe(`${ORIGIN}/pay/return?order=${offer.id}`);
    expect(offer).toMatchObject({ status: "paid", productId: coaching, amount: 4900, currency: "USD" });
    expect(offer.providerRef).toMatch(/^pi_offer/);
    const create = p.calls.find((c) => c.url.endsWith("/v1/payment_intents") && c.method === "POST")!;
    expect(Object.fromEntries(new URLSearchParams(create.body))).toMatchObject({ amount: "4900", currency: "usd", customer: "cus_1", payment_method: "pm_card_1", "metadata[order_id]": offer.id });
    expect(create.headers["Idempotency-Key"]).toBe(`offer-${offer.id}`);
    expect(new URLSearchParams(p.calls.find((c) => c.url.endsWith("/confirm"))!.body).get("off_session")).toBe("true");
    // Can't be charged twice.
    const charges = p.calls.filter((c) => c.url.endsWith("/v1/payment_intents")).length;
    await visitor((tx) => acceptOffer(tx, token, ORIGIN, p.f));
    expect(p.calls.filter((c) => c.url.endsWith("/v1/payment_intents")).length).toBe(charges);
    expect((await visitor((tx) => confirmOrder(tx, offer.id, p.f)))!.status).toBe("paid");
  });

  it("a card that needs the buyer falls back to a normal checkout (same order, new page)", async () => {
    const p = fakeProviders({ confirm: "auth" });
    const main = await paidMain(course, p);
    const yes = await visitor((tx) => acceptOffer(tx, offerToken(main, "upsell"), ORIGIN, p.f));
    expect(yes.url).toMatch(/^https:\/\/checkout\.stripe\.com\/cs_test\d+$/);
    const offer = (await offerOrder(main, "upsell"))!;
    expect(offer.status).toBe("pending");
    expect(offer.providerRef).toMatch(/^cs_test/);
    expect(offer.checkoutUrl).toBe(yes.url);
    const fallback = new URLSearchParams(p.calls.filter((c) => c.url.endsWith("/v1/checkout/sessions") && c.method === "POST").at(-1)!.body);
    expect(fallback.get("customer_email")).toBe(buyer.email);
    expect(fallback.get("line_items[0][price_data][unit_amount]")).toBe("4900");
    expect(await orderRow(main)).toMatchObject({ status: "paid" });
  });
});

describe("offers in the gateway's own window (docs/PAYMENTS.md \"Checkout pop-ups\")", () => {
  it("yes to an upsell opens Razorpay's window for the offer's price, with the buyer filled in", async () => {
    const p = fakeProviders();
    const f = (async (url: string, init?: RequestInit) => (url.endsWith("/v1/orders") ? Response.json({ id: "order_offer1", status: "created" }) : p.f(url, init))) as unknown as typeof fetch;
    const main = await paidMain(ticket, p);
    const r = await visitor((tx) => acceptOffer(tx, offerToken(main, "upsell"), ORIGIN, f, { popup: true }));
    expect(r).toMatchObject({ popup: { gateway: "razorpay", options: { order_id: "order_offer1", amount: 99900, description: "VIP recordings", prefill: { name: "Asha Iyer", email: "asha@buyer.test", contact: "+919876543210" } } } });
    expect((await offerOrder(main, "upsell"))!.providerRef).toBe("order_offer1");
  });
});
