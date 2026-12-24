import { customValues, domains, forms, orders, products, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  CARRY_FBC_PARAM,
  CARRY_FBP_PARAM,
  checkoutLinkOn,
  createAgency,
  createSubAccount,
  funnelLiveHost,
  getFunnel,
  instantiateFunnelTemplate,
  isCheckoutLinkOf,
  nextStepUrl,
  openVslWatch,
  pageLiveHost,
  paymentNextStep,
  productLiveHost,
  publishFunnel,
  retryCheckoutUrl,
  thankYouRef,
  verifyContactLinkToken,
  vslBookHref,
  vslBookLink,
  vslPassValue,
  vslWatchToken,
  withCarriedTracking,
} from "../src";

// After paying (docs/PAYMENTS.md "After paying: the next step") and the checkout on the funnel's own domain (docs/FUNNELS.md
// "Checkout on your domain"), against a real database: which domain a page, funnel and product live on, who paid, where
// the buyer goes next (same contact, same campaign) and the Paid VSL watch page's 24-hour reference and watch pass.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://crm.example.test";

const HOST = "lp.example-coach.test";
let t: TestDb;
let owner: string;
let stranger: string;
let agencyId: string;
let subAccountId: string;
let funnelId: string;
let productId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const funnel = async () => (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!;
const failure = (p: Promise<unknown>) => p.then(() => "ok", (e: { message?: string; cause?: { message?: string } }) => String(e?.cause?.message ?? e?.message));
const slugOf = async (key: string) => (await funnel()).steps.find((s) => s.key === key)!.slug!;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "TEST Coach" }));
  funnelId = (await as((tx) => instantiateFunnelTemplate(tx, { agencyId, subAccountId, userId: owner }, { type: "paid_vsl_call", name: "TEST VSL", settings: { price: "₹99", videoUrl: "https://youtu.be/dQw4w9WgXcQ" } }))).id;
  productId = (await funnel()).assets.productId!;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("checkout links", () => {
  it("are the product's /pay/ link on a host, else on the app's address", () => {
    expect(checkoutLinkOn(HOST, productId)).toBe(`https://${HOST}/pay/${productId}`);
    expect(checkoutLinkOn(null, productId)).toBe(`https://crm.example.test/pay/${productId}`);
    expect(isCheckoutLinkOf(`https://crm.example.test/pay/${productId}`, productId)).toBe(true);
    expect(isCheckoutLinkOf(`https://${HOST}/pay/${productId}/`, productId)).toBe(true);
    expect(isCheckoutLinkOf(`https://crm.example.test/pay/${productId}?coupon=X`, productId)).toBe(false);
    expect(isCheckoutLinkOf(`https://crm.example.test/pay/${randomUUID()}`, productId)).toBe(false);
    expect(isCheckoutLinkOf("https://rzp.io/l/abc", productId)).toBe(false);
  });

  it("stay on the app's address while the funnel is a draft or has no domain", async () => {
    expect((await funnel()).settings.offerLink).toBe(`https://crm.example.test/pay/${productId}`);
    expect(await as((tx) => funnelLiveHost(tx, funnelId))).toBeNull();
    expect(await run((tx) => productLiveHost(tx, subAccountId, productId))).toBeNull();
  });
});

describe("on the funnel's live domain", () => {
  beforeAll(async () => {
    await as((tx) => publishFunnel(tx, subAccountId, funnelId, { allowPlaceholders: true }));
    // A pending domain, a portal domain and another website's domain are never used.
    await t.admin.insert(domains).values([
      { agencyId, subAccountId, hostname: "pending.example-coach.test", status: "pending" },
      { agencyId, subAccountId, hostname: "learn.example-coach.test", status: "active", purpose: "portal" },
      { agencyId, subAccountId, hostname: HOST, status: "active" },
    ]);
  });

  it("finds the live domain of a published page, a funnel and the product it sells", async () => {
    const landing = await slugOf("sales");
    expect(await run((tx) => pageLiveHost(tx, subAccountId, landing))).toBe(HOST);
    expect(await run((tx) => pageLiveHost(tx, subAccountId, "no-such-page"))).toBeNull();
    expect(await as((tx) => funnelLiveHost(tx, funnelId))).toBe(HOST);
    expect(await run((tx) => productLiveHost(tx, subAccountId, productId))).toBe(HOST);
    // The team's read needs the funnel (funnels.view); a stranger gets nothing.
    expect(await withUser(t.admin, { sub: stranger }, (tx) => funnelLiveHost(tx, funnelId))).toBeNull();
  });

  it("a buyer who paid on the member portal's domain goes on to the page's own domain (a portal domain has no pages)", async () => {
    const landing = await slugOf("sales");
    const step = { subAccountId, contactId: null, tracking: {} } as Parameters<typeof nextStepUrl>[2];
    const go = (requestDomain: string, requestDomainPages: boolean) => run((tx) => nextStepUrl(tx, `https://crm.example.test/p/${subAccountId}/${landing}`, step, { requestDomain, requestDomainPages }));
    expect(await go("learn.example-coach.test", false)).toBe(`https://${HOST}/${landing}`);
    expect(await go(HOST, true)).toBe(`https://${HOST}/${landing}`);
  });

  it("publishing again moves the funnel's own checkout link there: the opt-in form and the offer_link custom value follow", async () => {
    await as((tx) => publishFunnel(tx, subAccountId, funnelId, { allowPlaceholders: true }));
    const f = await funnel();
    const link = `https://${HOST}/pay/${productId}`;
    expect(f.settings.offerLink).toBe(link);
    const [form] = await t.admin.select({ settings: forms.settings }).from(forms).where(eq(forms.id, f.assets.forms!.registration!));
    expect((form!.settings as { redirectUrl?: string }).redirectUrl).toBe(link);
    const [cv] = await t.admin.select({ value: customValues.value }).from(customValues).where(and(eq(customValues.subAccountId, subAccountId), eq(customValues.key, "offer_link")));
    expect(cv!.value).toBe(link);
  });

  it("a link someone pointed elsewhere is left alone", async () => {
    const f = await funnel();
    await t.admin.execute(sql`update funnels set settings = settings || '{"offerLink":"https://rzp.io/l/custom"}'::jsonb where id = ${funnelId}`);
    await as((tx) => publishFunnel(tx, subAccountId, funnelId, { allowPlaceholders: true }));
    expect((await funnel()).settings.offerLink).toBe("https://rzp.io/l/custom");
    await t.admin.execute(sql`update funnels set settings = ${JSON.stringify(f.settings)}::jsonb where id = ${funnelId}`);
  });

  it("the one-time backfill (1437) moves an already-live funnel's links the same way, only once, and only its own", async () => {
    const f = await funnel();
    const formId = f.assets.forms!.registration!;
    const old = `https://crm.example.test/pay/${productId}`;
    const link = `https://${HOST}/pay/${productId}`;
    const backfill = readFileSync(new URL("../../db/migrations/1437_funnel_links_backfill.sql", import.meta.url), "utf8");
    const state = async () => {
      const [form] = await t.admin.select({ settings: forms.settings }).from(forms).where(eq(forms.id, formId));
      const [cv] = await t.admin.select({ value: customValues.value }).from(customValues).where(and(eq(customValues.subAccountId, subAccountId), eq(customValues.key, "offer_link")));
      return { offer: (await funnel()).settings.offerLink, form: (form!.settings as { redirectUrl?: string }).redirectUrl, cv: cv!.value };
    };
    // Published before 1436: the checkout link, the opt-in form's redirect and the custom value are still on the app's address.
    const asBefore = async (status: "draft" | "published") => {
      await t.admin.execute(sql`update funnels set status = ${status}, settings = settings || ${JSON.stringify({ offerLink: old })}::jsonb where id = ${funnelId}`);
      await t.admin.execute(sql`update forms set settings = settings || ${JSON.stringify({ redirectUrl: old })}::jsonb where id = ${formId}`);
      await t.admin.execute(sql`update custom_values set value = ${old} where sub_account_id = ${subAccountId} and key = 'offer_link'`);
    };
    // A draft funnel is left as it is (publishing it moves them).
    await asBefore("draft");
    await t.admin.execute(sql.raw(backfill));
    expect(await state()).toEqual({ offer: old, form: old, cv: old });
    // A live one moves to its domain; running it again changes nothing.
    await asBefore("published");
    await t.admin.execute(sql.raw(backfill));
    expect(await state()).toEqual({ offer: link, form: link, cv: link });
    await t.admin.execute(sql.raw(backfill));
    expect(await state()).toEqual({ offer: link, form: link, cv: link });
    // A redirect someone pointed elsewhere stays.
    await asBefore("published");
    await t.admin.execute(sql`update forms set settings = settings || '{"redirectUrl":"https://example.org/thanks"}'::jsonb where id = ${formId}`);
    await t.admin.execute(sql.raw(backfill));
    expect(await state()).toEqual({ offer: link, form: "https://example.org/thanks", cv: link });
    await t.admin.execute(sql`update forms set settings = settings || ${JSON.stringify({ redirectUrl: link })}::jsonb where id = ${formId}`);
  });

  it("the new functions aren't the public's or the wrong role's", async () => {
    expect(await failure(as((tx) => tx.execute(sql`select app.product_live_host(${subAccountId}::uuid, ${productId}::uuid)`)))).toMatch(/permission denied/);
    expect(await failure(as((tx) => tx.execute(sql`select app.page_live_host(${subAccountId}::uuid, 'x')`)))).toMatch(/permission denied/);
    expect(await failure(as((tx) => tx.execute(sql`select app.funnel_host(${funnelId}::uuid)`)))).toMatch(/permission denied/);
    expect(await failure(as((tx) => tx.execute(sql`select app.payment_next_step('o', ${randomUUID()}::uuid)`)))).toMatch(/permission denied/);
  });
});

describe("after paying", () => {
  let buyer: string;
  let orderId: string;
  let watchPage: string;
  const tracking = { utm_source: "facebook", utm_campaign: "vsl", fbclid: "IwAR123", fbc: "fb.1.1700000000000.IwAR123", fbp: "fb.1.1700000000000.123456789" };

  beforeAll(async () => {
    const [c] = await t.admin.execute<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Asha', 'asha@example.com') returning id`);
    buyer = c!.id;
    orderId = randomUUID();
    // A pending order the form's signed hand-off linked to its contact (checkout_link_contact).
    await t.admin.insert(orders).values({ id: orderId, agencyId, subAccountId, productId, contactId: buyer, productName: "TEST VSL", amount: 9900, currency: "INR", provider: "payu", providerRef: `p_${orderId.slice(0, 8)}`, status: "pending", customer: { name: "Asha", email: "ASHA@example.com" }, tracking });
    watchPage = (await funnel()).steps.find((s) => s.key === "watch")!.pageId!;
  });

  it("knows who paid, the product's failed page and the checkout's campaign", async () => {
    await t.admin.update(products).set({ failedUrl: "https://example.com/oops" }).where(eq(products.id, productId));
    const step = await run((tx) => paymentNextStep(tx, "o", orderId));
    expect(step).toMatchObject({ subAccountId, productId, contactId: buyer, status: "pending", failedUrl: "https://example.com/oops", tracking: { utm_source: "facebook", fbc: tracking.fbc } });
    expect(await run((tx) => paymentNextStep(tx, "o", randomUUID()))).toBeNull();
    // An unpaid checkout with only a typed email: nobody (it learns nothing about the contact with that email).
    const typed = randomUUID();
    await t.admin.insert(orders).values({ id: typed, agencyId, subAccountId, productId, productName: "TEST VSL", amount: 9900, currency: "INR", provider: "payu", providerRef: `p_${typed.slice(0, 8)}`, status: "pending", customer: { name: "X", email: "asha@example.com" } });
    const anon = (await run((tx) => paymentNextStep(tx, "o", typed)))!;
    expect(anon.contactId).toBeNull();
    expect(retryCheckoutUrl(anon)).toBe(`/pay/${productId}`);
    expect(await run((tx) => paymentNextStep(tx, "x" as "o", orderId))).toBeNull();
    await t.admin.update(products).set({ failedUrl: null }).where(eq(products.id, productId));
  });

  it("refuses a failed page that isn't https", async () => {
    expect(await failure(t.admin.update(products).set({ failedUrl: "http://example.com/x" }).where(eq(products.id, productId)).then(() => null))).toMatch(/products_failed_url_https/);
  });

  it("the next step is the watch page on the funnel's domain, with the reference, the same contact and the campaign", async () => {
    const step = (await run((tx) => paymentNextStep(tx, "o", orderId)))!;
    const watch = await slugOf("watch");
    const ref = thankYouRef("o", orderId);
    const url = new URL(await run((tx) => nextStepUrl(tx, `https://crm.example.test/p/${subAccountId}/${watch}`, step, { thankYou: ref })));
    expect(`${url.origin}${url.pathname}`).toBe(`https://${HOST}/${watch}`);
    expect(url.searchParams.get("asr_ty")).toBe(ref);
    expect(verifyContactLinkToken(url.searchParams.get("asr_c"))).toEqual({ subAccountId, contactId: buyer });
    expect(url.searchParams.get("utm_source")).toBe("facebook");
    expect(url.searchParams.get("fbclid")).toBe("IwAR123");
    expect(url.searchParams.get(CARRY_FBC_PARAM)).toBe(tracking.fbc);
    expect(url.searchParams.get(CARRY_FBP_PARAM)).toBe(tracking.fbp);
    // Paid on the domain already: it stays there.
    const there = new URL(await run((tx) => nextStepUrl(tx, `https://crm.example.test/p/${subAccountId}/${watch}`, step, { thankYou: ref, requestDomain: HOST })));
    expect(there.host).toBe(HOST);
    // Someone else's site gets only the reference: no contact, no campaign.
    const outside = new URL(await run((tx) => nextStepUrl(tx, "https://example.org/thanks", step, { thankYou: ref })));
    expect([...outside.searchParams.keys()]).toEqual(["asr_ty"]);
  });

  it("keeps the next page's own campaign, and leaves out invalid fbc / fbp", () => {
    const url = new URL(withCarriedTracking("https://x.test/a?utm_source=email", { utm_source: "facebook", utm_medium: "cpc", fbc: "nope", fbp: "fb.1.1700000000000.1" }));
    expect(url.searchParams.get("utm_source")).toBe("email");
    expect(url.searchParams.has("utm_medium")).toBe(false);
    expect(url.searchParams.has(CARRY_FBC_PARAM)).toBe(false);
    expect(url.searchParams.get(CARRY_FBP_PARAM)).toBe("fb.1.1700000000000.1");
  });

  it("'Try again' opens the product's checkout with the buyer filled in", () => {
    const retry = retryCheckoutUrl({ productId, contactId: buyer })!;
    expect(retry.startsWith(`/pay/${productId}?asr_h=`)).toBe(true);
    expect(retryCheckoutUrl({ productId: null, contactId: buyer })).toBeNull();
  });

  it("the watch page's reference opens it for 24 hours after the payment, only while paid; the watch link always", async () => {
    const ref = thankYouRef("o", orderId);
    expect(await openVslWatch(run, watchPage, { thankYou: ref })).toBeNull();
    await t.admin.update(orders).set({ status: "paid", paidAt: new Date() }).where(eq(orders.id, orderId));
    expect(await openVslWatch(run, watchPage, { thankYou: ref })).toMatchObject({ source: "payment", contactId: buyer, firstName: "Asha" });
    // Reused the next day: still fine. After 24 hours it no longer opens; the watch link (?v=) and the pass still do.
    await t.admin.update(orders).set({ paidAt: new Date(Date.now() - 23 * 3_600_000) }).where(eq(orders.id, orderId));
    expect(await openVslWatch(run, watchPage, { thankYou: ref })).not.toBeNull();
    await t.admin.update(orders).set({ paidAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(orders.id, orderId));
    expect(await openVslWatch(run, watchPage, { thankYou: ref })).toBeNull();
    expect(await openVslWatch(run, watchPage, { watch: vslWatchToken(watchPage, buyer) })).toMatchObject({ source: "link", contactId: buyer });
    const pass = vslPassValue(HOST, watchPage, buyer);
    expect(await openVslWatch(run, watchPage, { pass, host: HOST })).toMatchObject({ source: "pass", contactId: buyer });
    // A pass is for its own host and page.
    expect(await openVslWatch(run, watchPage, { pass, host: "other.example.test" })).toBeNull();
    expect(await openVslWatch(run, watchPage, { pass: `${pass}x`, host: HOST })).toBeNull();
    // Refunded: the reference no longer opens it (even inside 24 hours).
    await t.admin.update(orders).set({ status: "refunded", paidAt: new Date() }).where(eq(orders.id, orderId));
    expect(await openVslWatch(run, watchPage, { thankYou: ref })).toBeNull();
  });

  it("the watch page's 'Book your call' opens the booking page on the client's domain, as the same contact", () => {
    const href = vslBookHref(`/p/${subAccountId}/book-call`, { subAccountId, clientDomain: true, contactId: buyer })!;
    const u = new URL(href, `https://${HOST}`);
    expect(u.pathname).toBe("/book-call");
    expect(verifyContactLinkToken(u.searchParams.get("asr_c"))).toEqual({ subAccountId, contactId: buyer });
    expect(vslBookHref(`/p/${subAccountId}/book-call`, { subAccountId, clientDomain: false, contactId: null })).toBe(`/p/${subAccountId}/book-call`);
    expect(vslBookHref("https://calendly.com/x", { subAccountId, clientDomain: true, contactId: buyer })).toBe("https://calendly.com/x");
    expect(vslBookHref(`/p/${randomUUID()}/x`, { subAccountId, clientDomain: true, contactId: buyer })).toMatch(/^\/p\//);
    expect(vslBookHref("#book", { subAccountId, clientDomain: true, contactId: buyer })).toBe("#book");
  });

  it("a full link to the booking page on the account's own domain keeps the domain and gets the contact link", async () => {
    const full = `https://${HOST}/book-call?tier=pro`;
    // On that domain: the same site, as /book-call (opens in the same tab), with asr_c.
    const here = (await run((tx) => vslBookLink(tx, full, { subAccountId, clientDomain: true, contactId: buyer, host: HOST })))!;
    expect(here.startsWith("/book-call?tier=pro&asr_c=")).toBe(true);
    expect(verifyContactLinkToken(new URL(here, `https://${HOST}`).searchParams.get("asr_c"))).toEqual({ subAccountId, contactId: buyer });
    // On the app's address: the domain stays (its own verified domain), with asr_c.
    const fromApp = (await run((tx) => vslBookLink(tx, full, { subAccountId, clientDomain: false, contactId: buyer, host: "crm.example.test" })))!;
    expect(fromApp.startsWith(`https://${HOST}/book-call?tier=pro&asr_c=`)).toBe(true);
    // Another domain, http, or no buyer: as it was.
    expect(await run((tx) => vslBookLink(tx, "https://calendly.com/x", { subAccountId, clientDomain: true, contactId: buyer, host: HOST }))).toBe("https://calendly.com/x");
    expect(await run((tx) => vslBookLink(tx, `http://${HOST}/book-call`, { subAccountId, clientDomain: false, contactId: buyer, host: "crm.example.test" }))).toBe(`http://${HOST}/book-call`);
    expect(await run((tx) => vslBookLink(tx, full, { subAccountId, clientDomain: false, contactId: null, host: "crm.example.test" }))).toBe(full);
    // Another account's domain never gets this buyer's contact link.
    const other = await as((tx) => createSubAccount(tx, { agencyId, name: "TEST Other" }));
    await t.admin.insert(domains).values({ agencyId, subAccountId: other, hostname: "lp.other-coach.test", status: "active" });
    expect(await run((tx) => vslBookLink(tx, "https://lp.other-coach.test/book-call", { subAccountId, clientDomain: false, contactId: buyer, host: "crm.example.test" }))).toBe("https://lp.other-coach.test/book-call");
    // Without the lookup, the page's own host still counts.
    expect(vslBookHref(full, { subAccountId, clientDomain: true, contactId: buyer, host: HOST, ownHosts: [HOST] })).toMatch(/^\/book-call\?tier=pro&asr_c=/);
  });
});
