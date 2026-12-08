import { contacts, pages, paymentAccounts, products, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  accountPhoneCountry,
  alignFunnelProductGateways,
  countryFromTimeZone,
  createAgency,
  createSubAccount,
  getFunnel,
  getPublicProduct,
  instantiateFunnelTemplate,
  linkOnClientDomain,
  openVslWatch,
  pagePreviewPath,
  pagePreviewToken,
  previewPage,
  productFunnelLook,
  publishFunnel,
  saveFunnelSettings,
  savePageContent,
  setFunnelBookDelay,
  storedBookDelay,
  watchPageBookDelay,
  getFunnelLook,
  getPage,
  setFunnelLook,
  verifyPagePreviewToken,
  vslPreviewOf,
  vslWatchToken,
} from "../src";

// The funnel follow-ups (docs/FUNNELS.md "Checkout on your domain", "Preview links", docs/FORMS.md "Phone country"):
// links moved onto the client's domain, the checkout's look and gateway, the phone country, the Book delay's one source
// of truth and signed preview links.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://crm.example.test";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let funnelId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const funnel = async () => (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Get Paid Clients" }));
  funnelId = (await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "paid_vsl_call", name: "Paid VSL", settings: { price: "₹99", videoUrl: "https://vimeo.com/42", bookAfterMinutes: 1 } }))).id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("links on the client's domain", () => {
  const opts = { appOrigin: "https://crm.example.test", domainOrigin: "https://lp.example.in", subAccountId: "9616a0ab-dee7-4fc5-ab0a-eb29ac2af6c9" };
  it("moves the checkout and the account's own pages onto the domain, and nothing else", () => {
    expect(linkOnClientDomain("https://crm.example.test/pay/5f264d49-240d-480b-bd2a-6d5de7a09eb3?coupon=X#top", opts)).toBe("https://lp.example.in/pay/5f264d49-240d-480b-bd2a-6d5de7a09eb3?coupon=X#top");
    expect(linkOnClientDomain(`https://crm.example.test/p/${opts.subAccountId}/watch?asr_ty=abc`, opts)).toBe("https://lp.example.in/watch?asr_ty=abc");
    // Another account's page, the admin app and other sites stay as they are.
    expect(linkOnClientDomain("https://crm.example.test/p/00000000-0000-4000-8000-000000000000/watch", opts)).toBe("https://crm.example.test/p/00000000-0000-4000-8000-000000000000/watch");
    expect(linkOnClientDomain("https://crm.example.test/s/x/funnels", opts)).toBe("https://crm.example.test/s/x/funnels");
    expect(linkOnClientDomain("https://elsewhere.com/pay/1", opts)).toBe("https://elsewhere.com/pay/1");
    // Never onto plain http (except localhost for local runs), and nothing without the app's address.
    expect(linkOnClientDomain("https://crm.example.test/pay/1/", { ...opts, domainOrigin: "http://lp.example.in" })).toBe("https://crm.example.test/pay/1/");
    expect(linkOnClientDomain("https://crm.example.test/pay/1/", { ...opts, appOrigin: null })).toBe("https://crm.example.test/pay/1/");
  });
});

describe("phone country", () => {
  it("comes from the account's time zone", async () => {
    expect([countryFromTimeZone("Asia/Kolkata"), countryFromTimeZone("Asia/Calcutta"), countryFromTimeZone("America/New_York"), countryFromTimeZone("America/Toronto"), countryFromTimeZone("Australia/Sydney"), countryFromTimeZone("Europe/London")]).toEqual(["IN", "IN", "US", "CA", "AU", "GB"]);
    expect([countryFromTimeZone("UTC"), countryFromTimeZone(""), countryFromTimeZone(null)]).toEqual([null, null, null]);
    // New accounts are in India's time zone.
    expect(await accountPhoneCountry(run, subAccountId)).toBe("IN");
  });
});

describe("the checkout", () => {
  it("says why it can't take payments while no gateway is connected, and takes the funnel's look", async () => {
    const f = await funnel();
    const productId = f.assets.productId!;
    await t.admin.update(products).set({ status: "active" }).where(eq(products.id, productId));
    expect(await run((tx) => getPublicProduct(tx, productId))).toMatchObject({ ready: false, unavailable: "no_gateway" });
    await t.admin.update(products).set({ status: "archived" }).where(eq(products.id, productId));
    expect(await run((tx) => getPublicProduct(tx, productId))).toMatchObject({ ready: false, unavailable: "inactive" });
    // Like Yash's funnel: the first step is the client's own HTML landing page, live, whose stored theme is the default.
    const landing = f.steps.find((s) => s.pageId)!;
    expect(landing.key).not.toBe("watch");
    const [lp] = await t.admin.select({ content: pages.content }).from(pages).where(eq(pages.id, landing.pageId!));
    const html = { ...(lp!.content as object), html: "<!doctype html><h1>Landing</h1>", theme: { primaryColor: "#4f46e5", style: "light", font: "sans" } };
    await t.admin.update(pages).set({ content: html, publishedContent: html }).where(eq(pages.id, landing.pageId!));
    await as((tx) => setFunnelLook(tx, subAccountId, funnelId, { primaryColor: "#b2f64d", style: "dark", bodyFont: "DM Sans", tokens: { background: "#0c1118", buttonRadius: 12 } }));
    // The checkout takes the funnel's look (what get_funnel_look shows: its section pages' drafts), never the HTML page's.
    const look = await run((tx) => productFunnelLook(tx, productId));
    expect(look).toMatchObject({ primaryColor: "#b2f64d", style: "dark", bodyFont: "DM Sans", tokens: { background: "#0c1118", buttonRadius: 12 } });
    expect((await as((tx) => getFunnelLook(tx, subAccountId, funnelId))).theme).toMatchObject({ primaryColor: look!.primaryColor, tokens: look!.tokens });
    // Products outside a funnel keep the plain checkout.
    const [other] = await t.admin.insert(products).values({ agencyId, subAccountId, name: "Other", amount: 100, currency: "INR", provider: "razorpay" }).returning({ id: products.id });
    expect(await run((tx) => productFunnelLook(tx, other!.id))).toBeNull();
  });

  it("moves the funnel's product to the gateway that gets connected (PayU), and only when its own isn't", async () => {
    const productId = (await funnel()).assets.productId!;
    expect(await as((tx) => alignFunnelProductGateways(tx, subAccountId))).toEqual([]);
    await t.admin.insert(paymentAccounts).values({ agencyId, subAccountId, provider: "payu", publicKey: "gtKFFx", encryptedSecret: "x", keyHint: "…Fx" });
    expect(await as((tx) => alignFunnelProductGateways(tx, subAccountId))).toEqual([{ productId, from: "razorpay", to: "payu" }]);
    expect(await as((tx) => alignFunnelProductGateways(tx, subAccountId))).toEqual([]);
    await t.admin.update(products).set({ status: "active" }).where(eq(products.id, productId));
    expect(await run((tx) => getPublicProduct(tx, productId))).toMatchObject({ provider: "payu", ready: true, unavailable: null });
  });
});

describe("the Book delay", () => {
  it("on a funnel's watch page is the funnel's setting, even when the page still has its own number", async () => {
    await as((tx) => publishFunnel(tx, subAccountId, funnelId, { allowPlaceholders: true }));
    const watch = (await funnel()).steps.find((s) => s.key === "watch")!.pageId!;
    // A watch page edited before (15 minutes on the page) while the funnel says 1 minute.
    const [row] = await t.admin.select().from(pages).where(eq(pages.id, watch));
    const withOwn = (c: unknown) => ({ ...(c as object), sections: (c as { sections: Record<string, unknown>[] }).sections.map((s) => (s.type === "vsl_watch" ? { ...s, unlockMinutes: 15 } : s)) });
    await t.admin.update(pages).set({ content: withOwn(row!.content), publishedContent: withOwn(row!.publishedContent) }).where(eq(pages.id, watch));
    const [c] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Asha", email: "asha@example.com" }).returning({ id: contacts.id });
    expect(await openVslWatch(run, watch, { watch: vslWatchToken(watch, c!.id) })).toMatchObject({ unlockSeconds: 60 });
    const preview = await run((tx) => previewPage(tx, subAccountId, watch));
    expect(vslPreviewOf(preview!.content, preview!.funnel)!.unlockSeconds).toBe(60);
    // Outside a funnel, the page's own number counts.
    expect(vslPreviewOf(preview!.content, null)!.unlockSeconds).toBe(900);
  });
});

describe("the Book delay's one stored value", () => {
  it("is the funnel's: the watch page's editor reads and writes it, page saves drop a section value, settings saves keep it", async () => {
    const f = await funnel();
    const watch = f.steps.find((s) => s.key === "watch")!.pageId!;
    expect(await as((tx) => watchPageBookDelay(tx, subAccountId, watch))).toEqual({ funnelId, funnelName: "Paid VSL", minutes: 1 });
    // The watch page's control saves to the funnel ("1:30" works too) and the live page uses it at once.
    expect(await as((tx) => setFunnelBookDelay(tx, subAccountId, funnelId, 20))).toBe(20);
    expect(await as((tx) => watchPageBookDelay(tx, subAccountId, watch))).toMatchObject({ minutes: 20 });
    const [c] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Ravi", email: "ravi@example.com" }).returning({ id: contacts.id });
    expect(await openVslWatch(run, watch, { watch: vslWatchToken(watch, c!.id) })).toMatchObject({ unlockSeconds: 1200 });
    expect(await as((tx) => setFunnelBookDelay(tx, subAccountId, funnelId, "1:30"))).toBe(1.5);
    await expect(as((tx) => setFunnelBookDelay(tx, subAccountId, funnelId, 601))).rejects.toThrow("up to 600 minutes");
    // A page save (the editor, MCP update_section) can't store a second number on a funnel's watch page.
    const page = (await as((tx) => getPage(tx, subAccountId, watch)))!;
    const withOwn = { ...page.content, sections: page.content.sections.map((x) => (x.type === "vsl_watch" ? { ...x, unlockMinutes: 15 } : x)) };
    await as((tx) => savePageContent(tx, subAccountId, watch, withOwn));
    const saved = (await as((tx) => getPage(tx, subAccountId, watch)))!;
    expect(saved.content.sections.find((x) => x.type === "vsl_watch")).toMatchObject({ unlockMinutes: null });
    expect(await as((tx) => watchPageBookDelay(tx, subAccountId, watch))).toMatchObject({ minutes: 1.5 });
    // Pages that aren't funnel steps have no funnel value; the funnel's settings form leaves the delay as it is.
    const [loose] = await t.admin.insert(pages).values({ agencyId, subAccountId, title: "Loose", slug: "loose-watch", content: { sections: [] } }).returning({ id: pages.id });
    expect(await as((tx) => watchPageBookDelay(tx, subAccountId, loose!.id))).toBeNull();
    const { bookAfterMinutes: _b, ...rest } = f.settings;
    await as((tx) => saveFunnelSettings(tx, scope(), funnelId, { ...rest, hostName: "Yash" }));
    expect((await funnel()).settings).toMatchObject({ bookAfterMinutes: 1.5, hostName: "Yash" });
    expect([storedBookDelay({ bookAfterMinutes: 20 }), storedBookDelay({ bookAfterMinutes: "0.5" }), storedBookDelay({ bookAfterMinutes: "x" }), storedBookDelay({}), storedBookDelay(null)]).toEqual([20, 0.5, null, null, null]);
    await as((tx) => setFunnelBookDelay(tx, subAccountId, funnelId, 1));
  });
});

describe("signed preview links", () => {
  it("open one page's draft until they expire, and nothing else", async () => {
    const watch = (await funnel()).steps.find((s) => s.key === "watch")!.pageId!;
    const booking = (await funnel()).steps.find((s) => s.key === "booking")!.pageId!;
    const now = Date.now();
    const { token, expiresAt } = pagePreviewToken(watch, 24, now);
    expect(expiresAt.getTime()).toBe(Math.floor(now / 1000 + 86_400) * 1000);
    expect(verifyPagePreviewToken(token, watch, now)).toBe(true);
    expect(verifyPagePreviewToken(token, watch.toUpperCase(), now)).toBe(true);
    expect(verifyPagePreviewToken(token, booking, now)).toBe(false);
    expect(verifyPagePreviewToken(token, watch, now + 86_401_000)).toBe(false);
    expect(verifyPagePreviewToken(`${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`, watch, now)).toBe(false);
    expect(verifyPagePreviewToken(null, watch, now)).toBe(false);
    // At most a week.
    expect(pagePreviewToken(watch, 10_000, now).expiresAt.getTime()).toBe(Math.floor(now / 1000 + 168 * 3600) * 1000);
    expect(pagePreviewPath(subAccountId, watch, token)).toBe(`/preview/${subAccountId}/${watch}?pt=${encodeURIComponent(token)}`);
    // The draft, with the funnel it belongs to; only for the page's own account.
    const p = await run((tx) => previewPage(tx, subAccountId, watch));
    expect(p).toMatchObject({ id: watch, subAccountId, businessName: "Get Paid Clients", funnel: { name: "Paid VSL" } });
    const other = await as((tx) => createSubAccount(tx, { agencyId, name: "Other" }));
    expect(await run((tx) => previewPage(tx, other, watch))).toBeNull();
  });

  it("are read only by the trusted server step, not by signed-out visitors or members", async () => {
    const can = async (role: string, fn: string) =>
      (await t.admin.execute<{ ok: boolean }>(sql.raw(`select has_function_privilege('${role}', '${fn}', 'execute') as ok`)))[0]!.ok;
    for (const fn of ["app.preview_page(uuid, uuid)", "app.product_funnel_look(uuid)"]) {
      expect([await can("anon", fn), await can("authenticated", fn), await can("app_service", fn)]).toEqual([false, false, true]);
    }
  });

});
