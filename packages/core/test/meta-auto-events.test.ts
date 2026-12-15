import { funnels, metaEventLog, metaEventQueue, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  autoMetaEventForTrigger,
  autoMetaEventOn,
  autoMetaSettingsSchema,
  cleanAutoMetaSettings,
  cleanRelayData,
  createAgency,
  FORM_PURPOSE_EVENTS,
  metaFormEvent,
  createCalendar,
  createContact,
  createForm,
  createPage,
  createSubAccount,
  createWebinar,
  createWorkflow,
  instantiateFunnelTemplate,
  joinWebinarByEmail,
  metaDatasetLastEvents,
  newSimpleStep,
  pageEventToken,
  pixelEventCall,
  publishedPageTracking,
  publishPage,
  recordEventId,
  registerForWebinar,
  knownVisitorForRegistration,
  webinarMetaPixel,
  KNOWN_VISITOR_KEY,
  pixelSnippet,
  relayBrowserEvent,
  visitorKey,
  runDueWorkflows,
  runMetaAutoEvents,
  saveFunnelTracking,
  saveMetaDataset,
  saveSiteTracking,
  saveWorkflow,
  setWorkflowStatus,
  thankYouPixelEvent,
  thankYouRef,
  trackerCode,
  updateWebinar,
  verifyPageEventToken,
  verifyThankYouRef,
  withThankYouRef,
  type WorkflowStep,
} from "../src";
import { buttonEventOf, cleanButtonEvents, pageContentSchema } from "../src/page-schema";
import { autoMetaEventName, coerceMetaParam, isValidMetaEventName, metaParamsForEvent, STANDARD_META_EVENTS } from "../src/meta-event-schema";
import { buildCapiEvent } from "../src/meta-capi";

// T7: automatic Meta events (queue, switches, sender), dedup with the workflow step, browser events
// relayed from pages, and the thank-you page's browser Purchase.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const TOKEN = "EAAautotesttoken1234567890abcdefXYZ";
let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let siteSub: string; // has a site dataset
let bareSub: string; // no dataset anywhere
let siteDs: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = (subAccountId = siteSub) => ({ agencyId, subAccountId, userId: owner });

type Call = { url: string; body: { test_event_code?: string; data: { event_name: string; event_id: string; event_time?: number; action_source: string; event_source_url?: string; user_data: Record<string, unknown>; custom_data?: Record<string, unknown> }[] } };
function fakeMeta(reply: (n: number) => { status: number; json: unknown } = () => ({ status: 200, json: { events_received: 1, fbtrace_id: "traceAuto" } })) {
  const calls: Call[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
    const r = reply(calls.length);
    return new Response(JSON.stringify(r.json), { status: r.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetch: f, calls };
}

const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const TRACKED = { fbp: "fb.1.1764579600000.1234567890", ip_address: "203.0.113.9", user_agent: "Mozilla/5.0 (Android 14) Chrome/131", event_source_url: "https://lc.example.com/optin" };

async function contact(sub: string, email: string) {
  return (await as((tx) => createContact(tx, scope(sub), { firstName: "Riya", email }))).id;
}
/** A submission, as submit_form makes it (tracking snapshot, event id from the browser). */
async function submit(sub: string, formId: string, contactId: string, eventId: string, enroll = false) {
  const id = randomUUID();
  await t.admin.transaction(async (tx) => {
    await tx.execute(sql`insert into public.form_submissions (id, agency_id, sub_account_id, form_id, contact_id, tracking) values (${id}, ${agencyId}, ${sub}, ${formId}, ${contactId}, ${JSON.stringify({ ...TRACKED, event_id: eventId })}::jsonb)`);
    if (enroll) await tx.execute(sql`select app.enroll_contact(${sub}::uuid, ${contactId}::uuid, 'form_submitted', ${formId}, null)`);
  });
  return id;
}
async function paidOrder(sub: string, contactId: string, amount = 199900) {
  const id = randomUUID();
  await t.admin.execute(sql`insert into public.orders (id, agency_id, sub_account_id, product_name, contact_id, amount, currency, provider, provider_ref, status, paid_at, tracking)
    values (${id}, ${agencyId}, ${sub}, 'Course', ${contactId}, ${amount}, 'INR', 'razorpay', ${`plink_${id.slice(0, 8)}`}, 'paid', now(), ${JSON.stringify(TRACKED)}::jsonb)`);
  return id;
}
const queued = (recordId: string) => t.admin.select().from(metaEventQueue).where(eq(metaEventQueue.recordId, recordId));
const makeDue = () => t.admin.update(metaEventQueue).set({ dueAt: new Date(Date.now() - 1000) }).where(sql`${metaEventQueue.doneAt} is null`);
const autoLog = (eventId: string) => t.admin.select().from(metaEventLog).where(eq(metaEventLog.eventId, eventId)).orderBy(metaEventLog.createdAt);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  siteSub = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  bareSub = await as((tx) => createSubAccount(tx, { agencyId, name: "No pixel clinic" }));
  siteDs = await as((tx) => saveMetaDataset(tx, scope(), { name: "Site pixel", pixelId: "111111111111", token: TOKEN }));
  await as((tx) => saveSiteTracking(tx, { agencyId, subAccountId: siteSub }, { metaDatasetId: siteDs }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("switches and ids (pure)", () => {
  it("a switch nobody touched is on with a dataset, off without; ViewContent is off unless switched on", () => {
    expect(autoMetaEventOn({}, "lead", true)).toBe(true);
    expect(autoMetaEventOn({}, "lead", false)).toBe(false);
    expect(autoMetaEventOn({ lead: false }, "lead", true)).toBe(false);
    expect(autoMetaEventOn({ purchase: true }, "purchase", false)).toBe(false);
    expect(autoMetaEventOn({}, "viewContent", true)).toBe(false);
    expect(autoMetaEventOn({ viewContent: true }, "viewContent", true)).toBe(true);
    expect(cleanAutoMetaSettings({ lead: false, schedule: "yes", bogus: true, viewContent: true })).toEqual({ lead: false, viewContent: true });
    expect(autoMetaSettingsSchema.parse({ registration: false, x: 1 })).toEqual({ registration: false });
    expect(autoMetaSettingsSchema.parse("junk")).toEqual({});
  });

  it("knows which workflow triggers overlap an automatic event (the builder warns)", () => {
    expect(autoMetaEventForTrigger("form_submitted")).toBe("lead");
    expect(autoMetaEventForTrigger("website_form_submitted")).toBe("lead");
    expect(autoMetaEventForTrigger("appointment_booked")).toBe("schedule");
    expect(autoMetaEventForTrigger("order_paid")).toBe("purchase");
    expect(autoMetaEventForTrigger("subscription_trial_started")).toBe("subscription");
    expect(autoMetaEventForTrigger("webinar_registered")).toBe("registration");
    expect(autoMetaEventForTrigger("tag_added")).toBeNull();
  });

  it("uses the same event id rules as the workflow step, so the two dedupe", () => {
    expect(recordEventId({ kind: "submission", id: "s1", event_id: "evt-browser-1" } as never)).toBe("evt-browser-1");
    expect(recordEventId({ kind: "submission", id: "s1" } as never)).toBe("form:s1");
    expect(recordEventId({ kind: "order", id: "o1" } as never)).toBe("o1");
    expect(recordEventId({ kind: "subscription", id: "x" } as never)).toBe("sub:x");
    expect(recordEventId({ kind: "subscription", id: "x" } as never, { trial: true })).toBe("trial:x");
    expect(recordEventId({ kind: "appointment", id: "a1" } as never)).toBe("appt:a1");
    expect(recordEventId({ kind: "webinar_registration", id: "r1", tracking: { event_id: "evt-join-0001" } } as never)).toBe("evt-join-0001");
    expect(recordEventId({ kind: "webinar_registration", id: "r1" } as never)).toBe("reg:r1");
  });

  it("cleans page event details: at most 20 keys, short text, value and currency apart", () => {
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, "v"]));
    const c = cleanRelayData({ ...many, value: "499.50", currency: "inr", "bad key": "x", long: "y".repeat(900), nested: { a: 1 } });
    expect(Object.keys(c.custom)).toHaveLength(20);
    expect(c.value).toBe(499.5);
    expect(c.currency).toBe("INR");
    expect(c.custom["bad key"]).toBeUndefined();
    expect(cleanRelayData(["x"])).toEqual({ custom: {}, value: null, currency: null });
    expect(cleanRelayData({ value: -5, currency: "rupees" })).toMatchObject({ value: null, currency: null });
  });

  it("writes the Pixel call: track for standard events, trackCustom otherwise, with the event id; unsafe values dropped", () => {
    expect(pixelEventCall({ eventName: "Purchase", eventId: "o-123", value: 1999, currency: "inr" })).toBe(`fbq('track',"Purchase",{"value":1999,"currency":"INR"},{eventID:"o-123"});`);
    expect(pixelEventCall({ eventName: "BookCallClick" })).toBe(`fbq('trackCustom',"BookCallClick",{});`);
    expect(pixelEventCall({ eventName: "</script><script>x" })).toBe("");
    expect(pixelEventCall({ eventName: "Lead", eventId: "\"});alert(1)//" })).toBe(`fbq('track',"Lead",{});`);
  });

  it("signs page tokens and thank-you references; forged or altered ones are refused", () => {
    const pageId = randomUUID();
    const token = pageEventToken(pageId);
    expect(verifyPageEventToken(token)).toBe(pageId);
    expect(verifyPageEventToken(`${randomUUID()}.${token.split(".")[1]}`)).toBeNull();
    expect(verifyPageEventToken(`${pageId}.AAAAAAAAAAAAAAAAAAAAAA`)).toBeNull();
    expect(verifyPageEventToken(pageId)).toBeNull();
    expect(verifyPageEventToken(42)).toBeNull();
    const ref = thankYouRef("o", pageId);
    expect(verifyThankYouRef(ref)).toEqual({ kind: "o", id: pageId });
    expect(verifyThankYouRef(ref.replace(/^o\./, "s."))).toBeNull();
    expect(withThankYouRef("https://lc.example.com/thanks?x=1", ref)).toBe(`https://lc.example.com/thanks?x=1&asr_ty=${encodeURIComponent(ref)}`);
    expect(withThankYouRef("javascript:alert(1)", ref)).toBe("javascript:alert(1)");
  });

  it("keeps valid button events and drops the rest without failing a save", () => {
    expect(cleanButtonEvents({ ctaLabel: "BookCallClick", "plans.0.ctaLabel": "Contact", bad: "1abc", "x y": "Lead" })).toEqual({ ctaLabel: "BookCallClick", "plans.0.ctaLabel": "Contact" });
    expect(cleanButtonEvents("nope")).toBeUndefined();
    const content = pageContentSchema.parse({
      theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
      seo: { title: "", description: "" },
      sections: [{ id: "s1", type: "cta", heading: "Go", subheading: null, ctaLabel: "Book", ctaHref: "#popup", events: { ctaLabel: "BookCallClick", junk: "9" } }],
    });
    expect((content.sections[0] as { events?: unknown }).events).toEqual({ ctaLabel: "BookCallClick" });
  });

  it("button events may carry a value and currency (stored as a number; a name alone stays a string)", () => {
    expect(cleanButtonEvents({ ctaLabel: { name: "AddToCart", value: "1,999", currency: "inr" }, b: { name: "Contact", value: "" }, c: { name: "Lead", value: "abc" }, d: { name: "9bad", value: 1 } })).toEqual({
      ctaLabel: { name: "AddToCart", value: 1999, currency: "INR" },
      b: "Contact",
      c: "Lead",
    });
    expect(buttonEventOf({ name: "Purchase", value: 499.999 })).toEqual({ name: "Purchase", value: 500, currency: "INR" });
    expect(buttonEventOf("BookCallClick")).toEqual({ name: "BookCallClick" });
    expect(buttonEventOf({ name: "x y" })).toBeNull();
  });
});

describe("Meta event pickers and parameters", () => {
  it("offer every standard event Meta (and GHL) list, plus custom names", () => {
    expect([...STANDARD_META_EVENTS].sort()).toEqual(
      ["AddPaymentInfo", "AddToCart", "AddToWishlist", "CompleteRegistration", "Contact", "CustomizeProduct", "Donate", "FindLocation", "InitiateCheckout", "Lead", "Purchase", "Schedule", "Search", "StartTrial", "SubmitApplication", "Subscribe", "ViewContent"].sort(),
    );
    for (const e of STANDARD_META_EVENTS) expect(isValidMetaEventName(e)).toBe(true);
    expect(isValidMetaEventName("Webinar_Attended")).toBe(true);
    expect(isValidMetaEventName("1bad")).toBe(false);
  });

  it("suggest Meta's documented parameters per event", () => {
    expect(metaParamsForEvent("Purchase")).toEqual(expect.arrayContaining(["content_ids", "content_type", "num_items"]));
    expect(metaParamsForEvent("Search")).toContain("search_string");
    expect(metaParamsForEvent("Subscribe")).toEqual(["predicted_ltv"]);
    expect(metaParamsForEvent("CompleteRegistration")).toContain("status");
    expect(metaParamsForEvent("Webinar_Attended")).toEqual(["content_name", "content_category"]);
  });

  it("send parameters in Meta's types: content_ids a list, counts and amounts numbers", () => {
    expect(coerceMetaParam("content_ids", " sku-1, sku-2 ,,")).toEqual(["sku-1", "sku-2"]);
    expect(coerceMetaParam("num_items", "2.4")).toBe(2);
    expect(coerceMetaParam("predicted_ltv", "₹12,000")).toBe(12000);
    expect(coerceMetaParam("num_items", "lots")).toBeNull();
    expect(coerceMetaParam("content_name", " Vastu course ")).toBe("Vastu course");
    expect(coerceMetaParam("my_key", "x")).toBe("x");
    const r = buildCapiEvent({
      eventName: "AddToCart",
      eventTime: new Date(Date.now() - 60_000),
      now: new Date(),
      actionSource: "website",
      eventId: "evt-params-0001",
      identity: { email: "a@gmail.com" },
      value: 1999,
      currency: "INR",
      customData: { content_ids: "sku-1,sku-2", num_items: "2", content_name: "Course", plan: "gold" },
    });
    expect(r.ok && r.event.custom_data).toEqual({ content_ids: ["sku-1", "sku-2"], num_items: 2, content_name: "Course", plan: "gold", value: 1999, currency: "INR" });
    // A custom event name goes through the Conversions API the same way.
    const c = buildCapiEvent({ eventName: "Webinar_Attended", eventTime: new Date(Date.now() - 60_000), now: new Date(), actionSource: "system_generated", eventId: "evt-custom-0001", identity: { email: "a@gmail.com" } });
    expect(c.ok && c.event.event_name).toBe("Webinar_Attended");
  });
});

describe("window.asrTracking", () => {
  function runTracker(code: string, store: Map<string, string> = new Map(), pixels: string[] = []) {
    const fbq: unknown[][] = [];
    const beacons: { url: string; body: string }[] = [];
    const w: Record<string, unknown> = { fbq: (...a: unknown[]) => fbq.push(a), asrPixels: pixels };
    const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    class FakeBlob {
      constructor(public parts: string[]) {}
    }
    const navigator = { sendBeacon: (url: string, b: FakeBlob) => (beacons.push({ url, body: b.parts.join("") }), true) };
    const document = { forms: [], readyState: "complete", addEventListener() {} };
    new Function("window", "document", "navigator", "location", "Blob", "fetch", "localStorage", code)(w, document, navigator, { href: "https://lc.example.com/p" }, FakeBlob, () => Promise.resolve(), localStorage);
    return {
      t: w.asrTracking as { track: (n: string, d?: object, e?: string) => void; event: (n: string, d?: object) => string | null; lead: (n: string, e: string) => void; identify: (am: unknown, ak?: unknown) => void },
      fbq,
      beacons,
      store,
    };
  }

  it("identify: keeps only hashes, re-initialises every Pixel with them, and later relayed events carry the visitor key", () => {
    const token = pageEventToken(randomUUID());
    const h = sha("riya@example.com");
    const ak = visitorKey(randomUUID(), randomUUID());
    const { t: tr, fbq, beacons, store } = runTracker(trackerCode({}, { pageToken: token }), new Map(), ["111111111111", "222222222222"]);
    tr.identify({ em: h, ph: "9876543210", fn: "riya", external_id: sha("x"), evil: h }, ak);
    expect(fbq).toEqual([
      ["init", "111111111111", { em: h, external_id: sha("x") }],
      ["init", "222222222222", { em: h, external_id: sha("x") }],
    ]);
    expect(JSON.parse(store.get(KNOWN_VISITOR_KEY)!)).toMatchObject({ am: { em: h, external_id: sha("x") }, ak });
    tr.identify({ em: "not a hash" }, ak); // nothing usable: nothing kept or sent
    expect(fbq).toHaveLength(2);

    // A later page in the same browser: the key goes with relayed events (with the time they fired); the hashes don't.
    const later = runTracker(trackerCode({}, { pageToken: token }), store);
    const before = Date.now();
    later.t.event("BookCallClick");
    const sent = JSON.parse(later.beacons[0]!.body);
    expect(sent.ak).toBe(ak);
    expect(sent.at).toBeGreaterThanOrEqual(before);
    expect(later.beacons[0]!.body).not.toContain(h);
    expect(beacons).toHaveLength(0);

    // The Pixel's own init reads the same hashes (old or junk entries give none).
    const init = pixelSnippet("111111111111").match(/fbq\('init','111111111111',(\(function[\s\S]*?\}\)\(\))\)/)![1]!;
    const read = (v: string | null) => new Function("localStorage", "window", `return ${init}`)({ getItem: () => v }, {});
    expect(read(store.get(KNOWN_VISITOR_KEY)!)).toEqual({ em: h, external_id: sha("x") });
    expect(read(JSON.stringify({ am: { em: h }, at: Date.now() - 91 * 86_400_000 }))).toEqual({});
    expect(read(JSON.stringify({ am: { em: "x');alert(1)//" }, at: Date.now() }))).toEqual({});
    expect(read("{bad json")).toEqual({});
  });

  it("track: Pixel only; event: Pixel plus the relay with the same event id and the signed token; lead respects the switch", () => {
    const token = pageEventToken(randomUUID());
    const { t: tr, fbq, beacons } = runTracker(trackerCode({ utm_source: "fb" }, { pageToken: token }));
    tr.track("Lead", {}, "evt-1234567");
    expect(fbq.at(-1)).toEqual(["track", "Lead", {}, { eventID: "evt-1234567" }]);
    const id = tr.event("BookCallClick", { plan: "gold" });
    expect(fbq.at(-1)).toEqual(["trackCustom", "BookCallClick", { plan: "gold" }, { eventID: id }]);
    expect(beacons).toHaveLength(1);
    const sent = JSON.parse(beacons[0]!.body);
    expect(beacons[0]!.url).toBe("/api/track/event");
    expect(sent).toMatchObject({ t: token, name: "BookCallClick", event_id: id, data: { plan: "gold" }, tracking: { utm_source: "fb" } });
    expect(tr.event("bad name!")).toBeNull();
    tr.lead("Lead", "evt-7654321");
    expect(fbq.at(-1)).toEqual(["track", "Lead", {}, { eventID: "evt-7654321" }]);

    const off = runTracker(trackerCode({}, { pageToken: "not a token\"};alert(1)//", lead: false }));
    off.t.lead("Lead", "evt-1111111");
    expect(off.fbq).toHaveLength(0);
    off.t.event("Contact");
    expect(off.beacons).toHaveLength(0); // no valid token: Pixel only
    expect(off.fbq.at(-1)?.[0]).toBe("track");
  });
});

describe("queueing (database triggers)", () => {
  it("a form submission queues Lead (or the form's own name) only where there's a dataset and the switch is on", async () => {
    const formId = await as((tx) => createForm(tx, scope(), "Enquiry"));
    const c = await contact(siteSub, "lead1@example.com");
    const s1 = await submit(siteSub, formId, c, "evt-lead-000001");
    expect(await queued(s1)).toMatchObject([{ kind: "lead", eventName: "Lead", datasetId: siteDs, recordType: "form", contactId: c }]);

    await t.admin.execute(sql`update public.forms set settings = settings || '{"metaEvent":"SubmitApplication"}'::jsonb where id = ${formId}`);
    const s2 = await submit(siteSub, formId, c, "evt-lead-000002");
    expect((await queued(s2))[0]!.eventName).toBe("SubmitApplication");
    await t.admin.execute(sql`update public.forms set settings = settings - 'metaEvent' where id = ${formId}`);

    // No dataset: nothing queued.
    const bareForm = await as((tx) => createForm(tx, scope(bareSub), "Enquiry"));
    const s3 = await submit(bareSub, bareForm, await contact(bareSub, "bare@example.com"), "evt-lead-000003");
    expect(await queued(s3)).toHaveLength(0);

    // Site switch off: nothing; back on: queued.
    await as((tx) => saveSiteTracking(tx, { agencyId, subAccountId: siteSub }, { metaDatasetId: siteDs, autoEvents: { lead: false } }));
    // (Someone new each time: a person's repeat Lead on the same form sends nothing; see below.)
    expect(await queued(await submit(siteSub, formId, await contact(siteSub, "lead4@example.com"), "evt-lead-000004"))).toHaveLength(0);
    await as((tx) => saveSiteTracking(tx, { agencyId, subAccountId: siteSub }, { metaDatasetId: siteDs, autoEvents: { lead: true } }));
    expect(await queued(await submit(siteSub, formId, await contact(siteSub, "lead5@example.com"), "evt-lead-000005"))).toHaveLength(1);
    // A save without switches (an older form) keeps them.
    await as((tx) => saveSiteTracking(tx, { agencyId, subAccountId: siteSub }, { metaDatasetId: siteDs }));
    expect((await t.admin.execute<{ a: unknown }>(sql`select auto_events as a from public.site_tracking_settings where sub_account_id = ${siteSub}`))[0]!.a).toEqual({ lead: true });
  });

  it("a funnel's own switches and dataset win for its forms; a funnel switch off stops it even with the site on", async () => {
    const f = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "free_webinar", name: "June class", settings: { eventStart: new Date(Date.now() + 5 * 86_400_000).toISOString() } }));
    const [row] = await t.admin.select({ assets: funnels.assets }).from(funnels).where(eq(funnels.id, f.id));
    const formId = (row!.assets as { formIds: string[] }).formIds[0]!;
    const funnelDs = await as((tx) => saveMetaDataset(tx, scope(), { name: "Funnel pixel", pixelId: "222222222222", token: TOKEN }));
    await as((tx) => saveFunnelTracking(tx, siteSub, f.id, { metaDatasetId: funnelDs }));
    const c = (n: number) => contact(siteSub, `funnel${n}@example.com`);
    expect((await queued(await submit(siteSub, formId, await c(1), "evt-fun-000001")))[0]!.datasetId).toBe(funnelDs);
    // No funnel dataset: the site's.
    await as((tx) => saveFunnelTracking(tx, siteSub, f.id, { metaDatasetId: "" }));
    expect((await queued(await submit(siteSub, formId, await c(2), "evt-fun-000002")))[0]!.datasetId).toBe(siteDs);
    // The funnel's switch off: nothing, though the site's is on.
    await as((tx) => saveFunnelTracking(tx, siteSub, f.id, { metaDatasetId: funnelDs, autoEvents: { lead: false } }));
    expect(await queued(await submit(siteSub, formId, await c(3), "evt-fun-000003"))).toHaveLength(0);
    await as((tx) => saveFunnelTracking(tx, siteSub, f.id, { metaDatasetId: funnelDs, autoEvents: {} }));
  });

  it("one Lead per person in a funnel: a second Lead form after the opt-in sends nothing, an assessment sends SubmitApplication, and the browser gets the same", async () => {
    const f = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "free_webinar", name: "Lead once", settings: { eventStart: new Date(Date.now() + 5 * 86_400_000).toISOString() } }));
    const [row] = await t.admin.select({ assets: funnels.assets }).from(funnels).where(eq(funnels.id, f.id));
    const optin = (row!.assets as { formIds: string[] }).formIds[0]!;
    const second = await as((tx) => createForm(tx, scope(), "Second opt-in"));
    const assess = await as((tx) => createForm(tx, scope(), "Assessment"));
    await t.admin.execute(sql`update public.forms set settings = settings || ${JSON.stringify({ metaEvent: FORM_PURPOSE_EVENTS.application, purpose: "application" })}::jsonb where id = ${assess}`);
    await t.admin.execute(sql`update public.funnels set assets = jsonb_set(assets, '{formIds}', (assets -> 'formIds') || ${JSON.stringify([second, assess])}::jsonb) where id = ${f.id}`);
    const c = await contact(siteSub, "once@example.com");

    const s1 = await submit(siteSub, optin, c, "evt-once-0000001");
    expect(await queued(s1)).toMatchObject([{ eventName: "Lead" }]);
    // The same person's next Lead form in the funnel, or the opt-in again: nothing.
    expect(await queued(await submit(siteSub, second, c, "evt-once-0000002"))).toHaveLength(0);
    expect(await queued(await submit(siteSub, optin, c, "evt-once-0000003"))).toHaveLength(0);
    // The assessment: its own event, always.
    expect(await queued(await submit(siteSub, assess, c, "evt-once-0000004"))).toMatchObject([{ eventName: "SubmitApplication" }]);

    // The form's reply tells the browser the same, by the submission's event id (undefined: not found, keep the form's).
    expect(await metaFormEvent(run, optin, "evt-once-0000001")).toBe("Lead");
    expect(await metaFormEvent(run, second, "evt-once-0000002")).toBeNull();
    expect(await metaFormEvent(run, assess, "evt-once-0000004")).toBe("SubmitApplication");
    expect(await metaFormEvent(run, optin, "evt-once-unknown")).toBeUndefined();
    expect(await metaFormEvent(run, assess, "evt-once-0000001")).toBeUndefined();
    // Server only: visitors and signed-in people can't ask.
    await expect(withAnon(t.admin, (tx) => tx.execute(sql`select app.meta_form_event(${optin}::uuid, 'evt-once-0000001')`))).rejects.toThrow();
    await expect(as((tx) => tx.execute(sql`select app.meta_form_event_name(${s1}::uuid)`))).rejects.toThrow();

    // Someone else, and the same person on a form outside the funnel: Lead.
    expect(await queued(await submit(siteSub, second, await contact(siteSub, "once-b@example.com"), "evt-once-0000005"))).toMatchObject([{ eventName: "Lead" }]);
    expect(await queued(await submit(siteSub, await as((tx) => createForm(tx, scope(), "Outside")), c, "evt-once-0000006"))).toMatchObject([{ eventName: "Lead" }]);
    // A day later their next opt-in in the funnel counts again.
    await t.admin.execute(sql`update public.form_submissions set created_at = created_at - interval '25 hours' where contact_id = ${c}`);
    expect(await queued(await submit(siteSub, second, c, "evt-once-0000007"))).toMatchObject([{ eventName: "Lead" }]);
  });

  it("bookings by visitors queue Schedule; ones the team adds don't", async () => {
    const calendarId = await as((tx) => createCalendar(tx, scope(), "Consultation"));
    const c = await contact(siteSub, "book@example.com");
    const add = async (source: string, hours: number) => {
      const id = randomUUID();
      await t.admin.execute(sql`insert into public.appointments (id, agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, source)
        values (${id}, ${agencyId}, ${siteSub}, ${calendarId}, ${c}, now() + make_interval(hours => ${hours}), now() + make_interval(hours => ${hours + 1}), ${source})`);
      return id;
    };
    expect(await queued(await add("booking page", 30))).toMatchObject([{ kind: "schedule", eventName: "Schedule" }]);
    expect(await queued(await add("team", 50))).toHaveLength(0);
  });

  it("paid orders queue Purchase once (event id = the order id), however they became paid", async () => {
    const c = await contact(siteSub, "buyer@example.com");
    const o = await paidOrder(siteSub, c);
    expect(await queued(o)).toMatchObject([{ kind: "purchase", eventName: "Purchase", eventId: o }]);
    const pending = randomUUID();
    await t.admin.execute(sql`insert into public.orders (id, agency_id, sub_account_id, product_name, contact_id, amount, currency, provider, provider_ref, status)
      values (${pending}, ${agencyId}, ${siteSub}, 'Course', ${c}, 49900, 'INR', 'razorpay', ${`plink_${pending.slice(0, 8)}`}, 'pending')`);
    expect(await queued(pending)).toHaveLength(0);
    await t.admin.execute(sql`update public.orders set status = 'paid', paid_at = now() where id = ${pending}`);
    await t.admin.execute(sql`update public.orders set status = 'refunded' where id = ${pending}`).catch(() => null);
    await t.admin.execute(sql`update public.orders set status = 'paid' where id = ${pending}`).catch(() => null);
    expect(await queued(pending)).toHaveLength(1);
  });

  it("subscriptions: Subscribe on the first payment, StartTrial when a trial starts, nothing for renewals", async () => {
    const c = await contact(siteSub, "member@example.com");
    const sub = randomUUID();
    await t.admin.execute(sql`insert into public.subscriptions (id, agency_id, sub_account_id, product_name, contact_id, provider, provider_ref, billing, amount, currency, interval, interval_count, status)
      values (${sub}, ${agencyId}, ${siteSub}, 'Club', ${c}, 'razorpay', ${`sub_${sub.slice(0, 8)}`}, 'subscription', 99900, 'INR', 'month', 1, 'active')`);
    const charge = async (seq: number) => {
      const id = randomUUID();
      await t.admin.execute(sql`insert into public.orders (id, agency_id, sub_account_id, product_name, contact_id, amount, currency, provider, provider_ref, status, paid_at, subscription_id, subscription_seq)
        values (${id}, ${agencyId}, ${siteSub}, 'Club', ${c}, 99900, 'INR', 'razorpay', ${`pay_${id.slice(0, 8)}`}, 'paid', now(), ${sub}, ${seq})`);
      return id;
    };
    await charge(1);
    expect(await queued(sub)).toMatchObject([{ kind: "subscription", eventName: "Subscribe", eventId: `sub:${sub}`, recordType: "subscription" }]);
    expect(await queued(await charge(2))).toHaveLength(0);

    const trial = randomUUID();
    await t.admin.execute(sql`insert into public.subscriptions (id, agency_id, sub_account_id, product_name, contact_id, provider, provider_ref, billing, amount, currency, interval, interval_count, status)
      values (${trial}, ${agencyId}, ${siteSub}, 'Club', ${c}, 'razorpay', ${`sub_${trial.slice(0, 8)}`}, 'subscription', 99900, 'INR', 'month', 1, 'active')`);
    await t.admin.execute(sql`update public.subscriptions set trial_days = 7, trial_ends_at = now() + interval '7 days' where id = ${trial}`);
    expect(await queued(trial)).toMatchObject([{ eventName: "StartTrial", eventId: `trial:${trial}` }]);
  });

  it("webinar registrations queue CompleteRegistration, including the tracked join link (/w/join); automation-made ones don't", async () => {
    const id = await as((tx) => createWebinar(tx, scope(), "Free masterclass"));
    const startsAt = new Date(Date.now() + 3 * 86_400_000);
    await as((tx) =>
      updateWebinar(tx, siteSub, id, { title: "Free masterclass", description: "", kind: "live", status: "published", videoUrl: "https://youtu.be/dQw4w9WgXcQ", joinUrl: "", durationMinutes: 60, timezone: "Asia/Kolkata", startsAt: startsAt.toISOString(), dailyTimes: [], replayHours: 24, tags: [] }),
    );
    await run((tx) => registerForWebinar(tx, id, { name: "Riya Sen", email: "reg@example.com", phone: "", sessionAt: startsAt.toISOString() }, "https://app.test", { ...TRACKED, event_id: "evt-reg-000001" }));
    await run((tx) => joinWebinarByEmail(tx, id, { email: "joiner@example.com", name: "Mia K" }, { ...TRACKED, event_id: "evt-join-000001" }));
    const regs = await t.admin.execute<{ id: string; origin: string | null }>(sql`select id, origin from public.webinar_registrations where webinar_id = ${id} order by registered_at`);
    expect(regs.map((r) => r.origin)).toEqual(["https://app.test", "join link"]);
    for (const r of regs) expect(await queued(r.id)).toMatchObject([{ kind: "registration", eventName: "CompleteRegistration" }]);
    // As workflow_register_webinar does after a form (that form already sent its Lead).
    const c = await contact(siteSub, "auto-reg@example.com");
    const auto = randomUUID();
    await t.admin.execute(sql`insert into public.webinar_registrations (id, agency_id, sub_account_id, webinar_id, contact_id, session_at, origin) values (${auto}, ${agencyId}, ${siteSub}, ${id}, ${c}, ${startsAt.toISOString()}::timestamptz, 'funnel')`);
    expect(await queued(auto)).toHaveLength(0);
    // The registration page's Pixel: the site's dataset (the webinar isn't in a funnel) and the event's name; and the
    // person just registered, for advanced matching (by the browser's event id, nobody else's).
    expect(await webinarMetaPixel(run, id)).toEqual({ pixelId: "111111111111", event: "CompleteRegistration" });
    const known = await knownVisitorForRegistration(run, id, "evt-reg-000001");
    expect(known?.am.em).toMatch(/^[0-9a-f]{64}$/);
    expect(known?.ak).toBeTruthy();
    expect(await knownVisitorForRegistration(run, id, "evt-unknown")).toBeNull();
    await as((tx) =>
      updateWebinar(tx, siteSub, id, { title: "Free masterclass", description: "", kind: "live", status: "draft", videoUrl: "https://youtu.be/dQw4w9WgXcQ", joinUrl: "", durationMinutes: 60, timezone: "Asia/Kolkata", startsAt: startsAt.toISOString(), dailyTimes: [], replayHours: 24, tags: [] }),
    );
    expect(await webinarMetaPixel(run, id)).toBeNull(); // not published
  });

  it("website (HTML) page forms queue Lead with the page's event id", async () => {
    const page = await as((tx) =>
      createPage(tx, scope(), { title: "Site", content: { theme: { primaryColor: "#4f46e5", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [], html: "<form method=post><input name=email></form>" } }),
    );
    await as((tx) => publishPage(tx, siteSub, page.id));
    await t.admin.execute(sql`select app.submit_site_form(${page.id}::uuid, ${JSON.stringify({ email: "site@example.com" })}::jsonb, '{}'::jsonb, ${JSON.stringify({ ...TRACKED, event_id: "evt-site-000001" })}::jsonb)`);
    const [q] = await t.admin.select().from(metaEventQueue).where(and(eq(metaEventQueue.recordType, "site_form"), eq(metaEventQueue.eventId, "evt-site-000001")));
    expect(q).toMatchObject({ kind: "lead", eventName: "Lead", datasetId: siteDs });
  });
});

describe("renamed automatic events", () => {
  it("keeps valid renames per switch (the default itself, bad names and unknown events are dropped)", () => {
    const clean = cleanAutoMetaSettings({ schedule: true, names: { Schedule: " Booked_Call ", Purchase: "Purchase", Subscribe: "bad name", StartTrial: "Lead", Lead: "X", CompleteRegistration: 5 } });
    expect(clean).toEqual({ schedule: true, names: { Schedule: "Booked_Call", StartTrial: "Lead" } });
    expect(autoMetaSettingsSchema.parse({ names: "junk" })).toEqual({});
    expect(autoMetaEventName(clean, "Schedule")).toBe("Booked_Call");
    expect(autoMetaEventName(clean, "Purchase")).toBe("Purchase");
    expect(autoMetaEventName(undefined, "CompleteRegistration")).toBe("CompleteRegistration");
  });

  it("the tracker gives the renamed name so the booking widget's Pixel copy matches the server's", () => {
    const code = trackerCode({}, { names: { Schedule: "Booked_Call", Purchase: "bad name", "x');alert(1)//": "Y" } });
    expect(code).not.toContain("alert");
    const w: Record<string, unknown> = {};
    new Function("window", "document", "navigator", "location", "Blob", "fetch", code)(w, { forms: [], readyState: "complete", addEventListener() {} }, {}, { href: "https://lc.example.com/p" }, class {}, () => Promise.resolve());
    const tr = w.asrTracking as { name: (d: string) => string };
    expect(tr.name("Schedule")).toBe("Booked_Call");
    expect(tr.name("Purchase")).toBe("Purchase");
  });

  it("the site's names apply outside funnels, a funnel's inside it; Lead keeps the form's own name; the thank-you page and published pages match", async () => {
    await as((tx) => saveSiteTracking(tx, { agencyId, subAccountId: siteSub }, { metaDatasetId: siteDs, autoEvents: { names: { Schedule: "Booked_Call", Purchase: "Course_Bought" } } }));
    try {
      const c = await contact(siteSub, "renamed@example.com");
      const calendarId = await as((tx) => createCalendar(tx, scope(), "Strategy call"));
      const appt = randomUUID();
      await t.admin.execute(sql`insert into public.appointments (id, agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, source)
        values (${appt}, ${agencyId}, ${siteSub}, ${calendarId}, ${c}, now() + interval '70 hours', now() + interval '71 hours', 'booking page')`);
      expect(await queued(appt)).toMatchObject([{ kind: "schedule", eventName: "Booked_Call" }]);
      const o = await paidOrder(siteSub, c);
      expect(await queued(o)).toMatchObject([{ kind: "purchase", eventName: "Course_Bought", eventId: o }]);
      expect(await thankYouPixelEvent(run, thankYouRef("o", o), siteSub)).toMatchObject({ eventName: "Course_Bought", eventId: o });
      const formId = await as((tx) => createForm(tx, scope(), "Renamed enquiry"));
      expect((await queued(await submit(siteSub, formId, c, "evt-rename-00001")))[0]!.eventName).toBe("Lead");

      const page = await as((tx) => createPage(tx, scope(), { title: "Booking", content: { theme: { primaryColor: "#4f46e5", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [] } }));
      await as((tx) => publishPage(tx, siteSub, page.id));
      expect((await withAnon(t.admin, (tx) => publishedPageTracking(tx, page.id)))!.names).toEqual({ Schedule: "Booked_Call", Purchase: "Course_Bought" });

      // A funnel uses its own names (none set: the defaults, not the site's).
      const f = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "free_webinar", name: "Renamed class", settings: { eventStart: new Date(Date.now() + 6 * 86_400_000).toISOString() } }));
      const name = async (d: string) => (await t.admin.execute<{ n: string }>(sql`select app.meta_auto_event_name(${siteSub}::uuid, ${f.id}::uuid, ${d}) as n`))[0]!.n;
      expect(await name("Schedule")).toBe("Schedule");
      await as((tx) => saveFunnelTracking(tx, siteSub, f.id, { metaDatasetId: "", autoEvents: { names: { CompleteRegistration: "Webinar_Signup", Schedule: "no spaces allowed" } } }));
      expect(await name("CompleteRegistration")).toBe("Webinar_Signup");
      expect(await name("Schedule")).toBe("Schedule");
      // Hand-edited junk in the settings never gets through.
      await t.admin.execute(sql`update public.funnels set settings = jsonb_set(settings, '{autoEvents,names,Subscribe}', '"1bad"') where id = ${f.id}`);
      expect(await name("Subscribe")).toBe("Subscribe");
    } finally {
      await as((tx) => saveSiteTracking(tx, { agencyId, subAccountId: siteSub }, { metaDatasetId: siteDs, autoEvents: {} }));
    }
  });
});

describe("sending (tick job)", () => {
  it("sends due events with the record's event id, value for payments, logs them as automatic; retries a 5xx", async () => {
    // Clear what earlier tests queued.
    await makeDue();
    await runMetaAutoEvents(run, { fetch: fakeMeta().fetch, limit: 50 });
    await runMetaAutoEvents(run, { fetch: fakeMeta().fetch, limit: 50 });

    const c = await contact(siteSub, "send@example.com");
    const o = await paidOrder(siteSub, c, 249900);
    // Not due yet (waits ~20 seconds for the tracking): nothing claimed.
    expect(await runMetaAutoEvents(run, { fetch: fakeMeta().fetch })).toMatchObject({ claimed: 0 });
    await makeDue();
    const meta = fakeMeta((n) => (n === 1 ? { status: 503, json: { error: { message: "busy" } } } : { status: 200, json: { events_received: 1, fbtrace_id: "traceAuto" } }));
    expect(await runMetaAutoEvents(run, { fetch: meta.fetch })).toMatchObject({ claimed: 1, retrying: 1 });
    expect((await queued(o))[0]!.doneAt).toBeNull();
    await makeDue();
    expect(await runMetaAutoEvents(run, { fetch: meta.fetch })).toMatchObject({ claimed: 1, sent: 1 });
    const ev = meta.calls[1]!.body.data[0]!;
    expect(meta.calls[1]!.url).toContain("/111111111111/events");
    expect(ev).toMatchObject({ event_name: "Purchase", event_id: o, action_source: "website", custom_data: { value: 2499, currency: "INR", order_id: o } });
    expect(ev.user_data).toMatchObject({ fbp: TRACKED.fbp, client_ip_address: TRACKED.ip_address });
    const log = await autoLog(o);
    expect(log.map((l) => [l.source, l.status])).toEqual([["auto", "failed"], ["auto", "sent"]]);
    expect(JSON.stringify(log)).not.toContain(TOKEN);
    expect((await queued(o))[0]!.doneAt).not.toBeNull();
    expect((await as((tx) => metaDatasetLastEvents(tx, siteSub)))[siteDs]).toBeInstanceOf(Date);
  });

  it("never sends the same event twice with a workflow step: whichever is second is skipped and says why", async () => {
    const formId = await as((tx) => createForm(tx, scope(), "Dedup form"));
    const step: WorkflowStep = { ...(newSimpleStep("meta_event", "m1") as Extract<WorkflowStep, { type: "meta_event" }>), datasetId: siteDs };
    const wf = await as((tx) => createWorkflow(tx, scope(), "Lead to Meta"));
    await as((tx) => saveWorkflow(tx, siteSub, wf, { name: "Lead to Meta", trigger: { type: "form_submitted", formId, formIds: [formId] }, steps: [step] }));
    await as((tx) => setWorkflowStatus(tx, siteSub, wf, "active"));

    // Workflow first, then the automatic one.
    const a = await contact(siteSub, "dedup-a@example.com");
    await submit(siteSub, formId, a, "evt-dedup-0000001", true);
    const meta = fakeMeta();
    await runDueWorkflows(run, { fetch: meta.fetch });
    await makeDue();
    await runMetaAutoEvents(run, { fetch: meta.fetch });
    expect(meta.calls.filter((c) => c.body.data[0]!.event_id === "evt-dedup-0000001")).toHaveLength(1);
    const first = await autoLog("evt-dedup-0000001");
    expect(first.map((l) => [l.source, l.status])).toEqual([["workflow", "sent"], ["auto", "skipped"]]);
    expect(first[1]!.error).toBe("already sent by an automation with the same event id (Meta would count it once)");

    // Automatic first, then the workflow (it runs later, e.g. after a wait).
    const b = await contact(siteSub, "dedup-b@example.com");
    const sid = randomUUID();
    await t.admin.execute(sql`insert into public.form_submissions (id, agency_id, sub_account_id, form_id, contact_id, tracking) values (${sid}, ${agencyId}, ${siteSub}, ${formId}, ${b}, ${JSON.stringify({ ...TRACKED, event_id: "evt-dedup-0000002" })}::jsonb)`);
    await makeDue();
    await runMetaAutoEvents(run, { fetch: meta.fetch });
    await t.admin.execute(sql`select app.enroll_contact(${siteSub}::uuid, ${b}::uuid, 'form_submitted', ${formId}, null)`);
    await runDueWorkflows(run, { fetch: meta.fetch });
    const second = await autoLog("evt-dedup-0000002");
    expect(second.map((l) => [l.source, l.status])).toEqual([["auto", "sent"], ["workflow", "skipped"]]);
    expect(second[1]!.error).toContain("already sent automatically");
  });

  it("skips (and logs) when the dataset was switched off after queueing", async () => {
    const ds = await as((tx) => saveMetaDataset(tx, scope(), { name: "Short-lived", pixelId: "555555555555", token: TOKEN }));
    await as((tx) => saveSiteTracking(tx, { agencyId, subAccountId: siteSub }, { metaDatasetId: ds }));
    const o = await paidOrder(siteSub, await contact(siteSub, "off@example.com"));
    await t.admin.execute(sql`update public.meta_datasets set enabled = false where id = ${ds}`);
    await makeDue();
    const meta = fakeMeta();
    await runMetaAutoEvents(run, { fetch: meta.fetch });
    expect(meta.calls).toHaveLength(0);
    const [log] = await t.admin.select().from(metaEventLog).where(and(eq(metaEventLog.datasetId, ds), eq(metaEventLog.source, "auto")));
    expect(log).toMatchObject({ status: "skipped", error: "the dataset is turned off" });
    expect((await queued(o))[0]!.doneAt).not.toBeNull();
    await as((tx) => saveSiteTracking(tx, { agencyId, subAccountId: siteSub }, { metaDatasetId: siteDs }));
  });
});

describe("browser events relayed from pages", () => {
  let pageId: string;
  beforeAll(async () => {
    const page = await as((tx) => createPage(tx, scope(), { title: "Offer", content: { theme: { primaryColor: "#4f46e5", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [] } }));
    await as((tx) => publishPage(tx, siteSub, page.id));
    pageId = page.id;
  });

  it("sends to the page's dataset with the browser's event id; the same event again is skipped", async () => {
    const meta = fakeMeta();
    const input = { pageId, eventName: "BookCallClick", data: { plan: "gold", value: "499", currency: "inr" }, eventId: "evt-relay-000001", tracking: { ...TRACKED } };
    expect(await relayBrowserEvent(run, input, { fetch: meta.fetch })).toMatchObject({ ok: true, status: "sent" });
    const ev = meta.calls[0]!.body.data[0]!;
    expect(meta.calls[0]!.url).toContain("/111111111111/events");
    expect(ev).toMatchObject({ event_name: "BookCallClick", event_id: "evt-relay-000001", action_source: "website", event_source_url: TRACKED.event_source_url, custom_data: { plan: "gold", value: 499, currency: "INR" } });
    expect(await relayBrowserEvent(run, input, { fetch: meta.fetch })).toMatchObject({ status: "skipped" });
    expect(meta.calls).toHaveLength(1);
    expect((await autoLog("evt-relay-000001")).map((l) => [l.source, l.status])).toEqual([["browser_relay", "sent"]]);
  });

  it("a visitor key from an earlier form makes the event about that contact (the page's own account only)", async () => {
    const c = (await as((tx) => createContact(tx, scope(siteSub), { firstName: "Asha", email: "asha.relay@example.com", phone: "+91 98765 11111" }))).id;
    const meta = fakeMeta();
    const base = { pageId, eventName: "BookCallClick", tracking: { ...TRACKED } };
    const firedAt = Date.now() - 120_000;
    await relayBrowserEvent(run, { ...base, eventId: "evt-relay-known01", visitorKey: visitorKey(c, siteSub), firedAtMs: firedAt }, { fetch: meta.fetch });
    const ev = meta.calls[0]!.body.data[0]!;
    expect(ev.user_data).toMatchObject({ em: [sha("asha.relay@example.com")], ph: [sha("919876511111")], fn: sha("asha"), country: sha("in"), external_id: [sha(c)] });
    expect(ev.event_time).toBe(Math.floor(firedAt / 1000));
    expect((await autoLog("evt-relay-known01"))[0]!.matchKeys).toEqual(expect.arrayContaining(["em", "ph", "fn", "country", "external_id"]));

    // Someone else's account, a forged key, or no key: only the visit's own ids.
    for (const [i, key] of [visitorKey(c, bareSub), `${siteSub}.${c}.zzzzzz.forgedsig`, undefined].entries()) {
      await relayBrowserEvent(run, { ...base, eventId: `evt-relay-anon0${i}`, visitorKey: key, firedAtMs: Date.now() - 3_600_000 }, { fetch: meta.fetch });
      const e = meta.calls.at(-1)!.body.data[0]!;
      expect(e.user_data.em).toBeUndefined();
      expect(e.user_data.external_id).toBeUndefined();
      expect(Math.abs(e.event_time! - Date.now() / 1000)).toBeLessThan(60); // an hour old is too old: now
    }
  });

  it("ignores bad names and ids, unpublished pages and pages without a dataset (nothing sent)", async () => {
    const meta = fakeMeta();
    const ok = { pageId, eventName: "Contact", eventId: "evt-relay-000002", tracking: { ...TRACKED } };
    expect(await relayBrowserEvent(run, { ...ok, eventName: "bad name" }, { fetch: meta.fetch })).toMatchObject({ status: "ignored" });
    expect(await relayBrowserEvent(run, { ...ok, eventId: "x" }, { fetch: meta.fetch })).toMatchObject({ status: "ignored" });
    expect(await relayBrowserEvent(run, { ...ok, pageId: randomUUID() }, { fetch: meta.fetch })).toMatchObject({ status: "ignored" });
    const bare = await as((tx) => createPage(tx, scope(bareSub), { title: "Bare", content: { theme: { primaryColor: "#4f46e5", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [] } }));
    await as((tx) => publishPage(tx, bareSub, bare.id));
    expect(await relayBrowserEvent(run, { ...ok, pageId: bare.id }, { fetch: meta.fetch })).toMatchObject({ status: "ignored", reason: "no dataset for this page" });
    expect(meta.calls).toHaveLength(0);
  });
});

describe("thank-you page", () => {
  it("fires Purchase with the order id for a fresh payment of the page's own client account; forged or foreign references get nothing", async () => {
    const o = await paidOrder(siteSub, await contact(siteSub, "ty@example.com"), 199900);
    expect(await thankYouPixelEvent(run, thankYouRef("o", o), siteSub)).toEqual({ eventName: "Purchase", eventId: o, value: 1999, currency: "INR", matching: expect.objectContaining({ em: sha("ty@example.com") }) });
    expect(await thankYouPixelEvent(run, thankYouRef("o", o), bareSub)).toBeNull();
    expect(await thankYouPixelEvent(run, `o.${o}.forgedsignature000000`, siteSub)).toBeNull();
    expect(await thankYouPixelEvent(run, thankYouRef("o", randomUUID()), siteSub)).toBeNull();
  });
});

describe("the queue is private", () => {
  it("admins of the client account can read it; outsiders and visitors can't, and nobody writes it directly", async () => {
    expect((await as((tx) => tx.select().from(metaEventQueue))).length).toBeGreaterThan(0);
    expect(await as((tx) => tx.select().from(metaEventQueue), outsider)).toHaveLength(0);
    await expect(as((tx) => tx.execute(sql`update public.meta_event_queue set done_at = now()`))).rejects.toThrow();
    await expect(as((tx) => tx.execute(sql`select app.meta_auto_claim(5)`))).rejects.toThrow();
    await expect(as((tx) => tx.execute(sql`select app.meta_relay_target(${randomUUID()}::uuid)`))).rejects.toThrow();
  });
});
