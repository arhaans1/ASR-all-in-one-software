import { funnels, membershipOverrides, memberships, metaDatasets, pages, siteTrackingSettings, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  buildTrackingParts,
  canEditCustomCode,
  capiEndpoint,
  createAgency,
  createSubAccount,
  CUSTOM_CODE_DENIED,
  deleteMetaDataset,
  emptyPage,
  funnelSettingsSchema,
  getFunnel,
  getMetaDatasetSecret,
  getSiteTracking,
  graphVersion,
  injectTrackingIntoHtml,
  instantiateFunnelTemplate,
  listMetaDatasets,
  META_PARTNER_AGENT,
  metaDatasetInput,
  pageContentSchema,
  pixelSnippet,
  publishFunnel,
  publishedPageTracking,
  publishPage,
  saveFunnelSettings,
  saveFunnelTracking,
  saveMetaDataset,
  savePageContent,
  savePageTrackingCode,
  saveSiteTracking,
  sendCapiEvent,
  sendMetaTestEvent,
  setMetaDatasetEnabled,
  testCapiEvent,
  unpublishPage,
  ymdInZone,
  zonedTimeToUtc,
  createPage,
  getPage,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://crm.example.test";

const TOKEN = "EAAtesttoken1234567890abcdefXYZ9";
type Call = { url: string; init: RequestInit; body: Record<string, unknown> };

/** A stand-in for Meta: records each call and answers with `reply`. */
function fakeMeta(reply: (call: Call) => { status: number; json: unknown } = () => ({ status: 200, json: { events_received: 1, fbtrace_id: "trace1" } })) {
  const calls: Call[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {}, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> };
    calls.push(call);
    const r = reply(call);
    return new Response(JSON.stringify(r.json), { status: r.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetch: f, calls };
}

// ── No database ─────────────────────────────────────────────────────────────────────────

describe("Conversions API client", () => {
  it("pins the endpoint to graph.facebook.com and a valid Graph version", () => {
    expect(capiEndpoint("123456789012", {})).toBe("https://graph.facebook.com/v27.0/123456789012/events");
    expect(capiEndpoint("123456789012", { META_GRAPH_VERSION: "v28.0" })).toBe("https://graph.facebook.com/v28.0/123456789012/events");
    expect(graphVersion({ META_GRAPH_VERSION: "evil.com/x" })).toBe("v27.0");
    expect(() => capiEndpoint("12/../../me", {})).toThrow();
    expect(() => capiEndpoint("1234", {})).toThrow();
  });

  it("sends one event with partner_agent and the test code; the token is in the body, never the URL", async () => {
    const meta = fakeMeta();
    const event = testCapiEvent(new Date("2026-12-01T10:00:00Z"));
    const r = await sendCapiEvent({ pixelId: "123456789012", token: TOKEN, event, testEventCode: "TEST123" }, { fetch: meta.fetch, env: {} });
    expect(r).toMatchObject({ ok: true, eventsReceived: 1, fbtraceId: "trace1" });
    expect(meta.calls).toHaveLength(1);
    const c = meta.calls[0]!;
    expect(new URL(c.url).host).toBe("graph.facebook.com");
    expect(c.url).not.toContain(TOKEN);
    expect(c.init.method).toBe("POST");
    expect(c.init.redirect).toBe("error");
    expect(c.body).toMatchObject({ partner_agent: META_PARTNER_AGENT, test_event_code: "TEST123", access_token: TOKEN });
    expect(c.body.data).toEqual([event]);
    expect(event).toMatchObject({ event_name: "PageView", action_source: "website", event_time: Date.UTC(2026, 11, 1, 10) / 1000 });
    expect((event.user_data.external_id as string[])[0]).toMatch(/^[0-9a-f]{64}$/);
  });

  it("leaves out test_event_code when there is none", async () => {
    const meta = fakeMeta();
    await sendCapiEvent({ pixelId: "123456789012", token: TOKEN, event: testCapiEvent() }, { fetch: meta.fetch, env: {} });
    expect(meta.calls[0]!.body).not.toHaveProperty("test_event_code");
  });

  it("reduces errors to Meta's message, with the token masked, and says which ones can be retried", async () => {
    const bad = fakeMeta(() => ({ status: 400, json: { error: { message: `Invalid OAuth access token ${TOKEN} access_token=${TOKEN}`, code: 190, fbtrace_id: "t2" } } }));
    const r = await sendCapiEvent({ pixelId: "123456789012", token: TOKEN, event: testCapiEvent() }, { fetch: bad.fetch, env: {} });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(r).toMatchObject({ ok: false, code: 190, retryable: false, fbtraceId: "t2" });

    const busy = fakeMeta(() => ({ status: 503, json: { error: { message: "Service unavailable", code: 2 } } }));
    expect(await sendCapiEvent({ pixelId: "123456789012", token: TOKEN, event: testCapiEvent() }, { fetch: busy.fetch, env: {} })).toMatchObject({ ok: false, retryable: true });

    const down = (async () => {
      throw new TypeError(`fetch failed for ${TOKEN}`);
    }) as typeof fetch;
    const r3 = await sendCapiEvent({ pixelId: "123456789012", token: TOKEN, event: testCapiEvent() }, { fetch: down, env: {} });
    expect(r3).toMatchObject({ ok: false, status: 0, error: "Couldn't reach Meta.", retryable: true });
    expect(JSON.stringify(r3)).not.toContain(TOKEN);
  });
});

describe("tracking code on pages", () => {
  it("builds the Pixel only from a numeric dataset id", () => {
    const s = pixelSnippet("123456789012");
    expect(s).toContain("fbq('init','123456789012',(function(){");
    expect(s).toContain("(window.asrPixels=window.asrPixels||[]).push('123456789012')");
    // PageView has its own event id, queued for the page tracker's server copy (same id: Meta counts it once).
    expect(s).toContain("fbq('track','PageView',{},{eventID:pv})");
    expect(s).toContain("Q.push(['PageView',pv,Date.now()])");
    expect(s).toContain("https://connect.facebook.net/en_US/fbevents.js");
    expect(pixelSnippet("123');alert(1);//")).toBe("");
  });

  it("orders the levels: Pixel, site, funnel, page", () => {
    const parts = buildTrackingParts({ pixelId: "123456789012", siteHead: "<!--site-->", siteBody: "<!--sb-->", funnelHead: "<!--funnel-->", funnelBody: "" }, { headCode: "<!--page-->", bodyCode: "<!--pb-->" });
    const order = ["fbevents.js", "<!--site-->", "<!--funnel-->", "<!--page-->"].map((x) => parts.head.indexOf(x));
    expect(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1]!))).toBe(true);
    expect(parts.body).toBe("<!--sb-->\n<!--pb-->");
    expect(buildTrackingParts(null)).toEqual({ head: "", body: "" });
  });

  it("puts head code before </head> and body code before </body>, falling back sensibly", () => {
    const parts = { head: "<script>h()</script>", body: "<script>b('$&$1')</script>" };
    const doc = injectTrackingIntoHtml("<html><head><title>x</title></head><body><p>hi</p></body></html>", parts);
    expect(doc).toBe("<html><head><title>x</title><script>h()</script>\n</head><body><p>hi</p><script>b('$&$1')</script>\n</body></html>");
    expect(injectTrackingIntoHtml("<body class='a'><p>x</p>", parts)).toBe("<body class='a'>\n<script>h()</script><p>x</p>\n<script>b('$&$1')</script>");
    expect(injectTrackingIntoHtml("<p>x</p>", parts)).toBe("<script>h()</script>\n<p>x</p>\n<script>b('$&$1')</script>");
    expect(injectTrackingIntoHtml("<p>x</p>", { head: "", body: "" })).toBe("<p>x</p>");
  });

  it("limits code to 20,000 characters and checks dataset input", () => {
    const big = "x".repeat(20_001);
    expect(funnelSettingsSchema.safeParse({ headCode: big }).success).toBe(false);
    expect(funnelSettingsSchema.safeParse({ bodyCode: "x".repeat(20_000) }).success).toBe(true);
    expect(pageContentSchema.safeParse({ ...emptyPage(), headCode: big }).success).toBe(false);
    expect(metaDatasetInput.safeParse({ name: "Main", pixelId: "12ab" }).success).toBe(false);
    expect(metaDatasetInput.safeParse({ name: "Main", pixelId: "123456789012", testEventCode: "TEST 1" }).success).toBe(false);
    expect(metaDatasetInput.safeParse({ name: "Main", pixelId: "123456789012", token: "short" }).success).toBe(false);
    expect(metaDatasetInput.parse({ name: "Main", pixelId: "123456789012" })).toMatchObject({ token: "", testEventCode: "" });
  });
});

// ── With the database ───────────────────────────────────────────────────────────────────

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
let datasetId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
const anon = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
// Custom code is on by default: turned off for the owner with a "deny" on their membership, and back on without it.
const ownerMembership = async () => (await t.admin.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.agencyId, agencyId), eq(memberships.userId, owner))))[0]!.id;
const grantCode = async () => void (await t.admin.delete(membershipOverrides).where(and(eq(membershipOverrides.membershipId, await ownerMembership()), eq(membershipOverrides.permissionKey, "funnels.custom_code"))));
const revokeCode = async () => void (await t.admin.insert(membershipOverrides).values({ membershipId: await ownerMembership(), permissionKey: "funnels.custom_code", effect: "deny" }).onConflictDoNothing());
const runners = (sub = owner) => ({ user: <T>(fn: (tx: UserTx) => Promise<T>) => as(fn, sub), service: server });
const eventIn5Days = () => zonedTimeToUtc(ymdInZone(new Date(Date.now() + 5 * 86_400_000), "Asia/Kolkata"), "19:00", "Asia/Kolkata").toISOString();

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  otherSub = await as((tx) => createSubAccount(tx, { agencyId, name: "Other Clinic" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Meta datasets", () => {
  it("stores the token encrypted and never returns it", async () => {
    datasetId = await as((tx) => saveMetaDataset(tx, scope(), { name: "Main pixel", pixelId: "123456789012", token: TOKEN, testEventCode: "TEST123" }));
    const list = await as((tx) => listMetaDatasets(tx, subAccountId));
    expect(list).toEqual([expect.objectContaining({ id: datasetId, name: "Main pixel", pixelId: "123456789012", tokenHint: "XYZ9", hasToken: true, testEventCode: "TEST123", enabled: true })]);
    expect(JSON.stringify(list)).not.toContain(TOKEN);
    const [raw] = await t.admin.select().from(metaDatasets).where(eq(metaDatasets.id, datasetId));
    expect(raw!.encryptedToken).toMatch(/^v1\./);
    expect(raw!.encryptedToken).not.toContain(TOKEN);
    // People can't read the column, or the server-only function.
    await expect(as((tx) => tx.execute(sql`select encrypted_token from public.meta_datasets`))).rejects.toMatchObject({ cause: { code: "42501" } });
    await expect(as((tx) => tx.execute(sql`select * from app.get_meta_dataset(${datasetId}::uuid)`))).rejects.toMatchObject({ cause: { code: "42501" } });
    expect(await server((tx) => getMetaDatasetSecret(tx, datasetId))).toMatchObject({ pixelId: "123456789012", token: TOKEN, testEventCode: "TEST123", subAccountId });
  });

  it("keeps the saved token when an edit leaves it blank; rejects duplicates; outsiders can't see or change it", async () => {
    await as((tx) => saveMetaDataset(tx, scope(), { name: "Renamed", pixelId: "123456789012", token: "", testEventCode: "TEST123" }, datasetId));
    expect((await server((tx) => getMetaDatasetSecret(tx, datasetId)))!.token).toBe(TOKEN);
    await expect(as((tx) => saveMetaDataset(tx, scope(), { name: "Again", pixelId: "123456789012" }))).rejects.toThrow("already added");
    expect(await as((tx) => listMetaDatasets(tx, subAccountId), outsider)).toEqual([]);
    await expect(as((tx) => saveMetaDataset(tx, { ...scope(), userId: outsider }, { name: "Hack", pixelId: "99999999" }), outsider)).rejects.toThrow();
    await expect(as((tx) => setMetaDatasetEnabled(tx, subAccountId, datasetId, false), outsider)).rejects.toThrow();
  });

  it("sends a test event with the dataset's code and records the result, never the token", async () => {
    const meta = fakeMeta();
    const r = await sendMetaTestEvent(runners(), subAccountId, datasetId, { fetch: meta.fetch, env: {} });
    expect(r).toEqual({ ok: true, eventsReceived: 1, testEventCode: "TEST123", fbtraceId: "trace1" });
    expect(meta.calls[0]!.url).toBe("https://graph.facebook.com/v27.0/123456789012/events");
    expect(meta.calls[0]!.body).toMatchObject({ test_event_code: "TEST123", partner_agent: "asr-all-in-one" });
    const [row] = await as((tx) => listMetaDatasets(tx, subAccountId));
    expect(row!.lastTestStatus).toBe("ok: 1 received");
    expect(row!.lastTestAt).toBeInstanceOf(Date);

    const bad = fakeMeta(() => ({ status: 400, json: { error: { message: `Malformed access token ${TOKEN}`, code: 190 } } }));
    const r2 = await sendMetaTestEvent(runners(), subAccountId, datasetId, { fetch: bad.fetch, env: {} });
    expect(r2.ok).toBe(false);
    expect(JSON.stringify(r2)).not.toContain(TOKEN);
    const [row2] = await as((tx) => listMetaDatasets(tx, subAccountId));
    expect(row2!.lastTestStatus).toMatch(/^error: Malformed access token \[token\]/);

    // Outsiders and other client accounts can't use it (nothing is sent).
    const spy = fakeMeta();
    await expect(sendMetaTestEvent(runners(outsider), subAccountId, datasetId, { fetch: spy.fetch, env: {} })).rejects.toThrow("Only admins");
    await expect(sendMetaTestEvent(runners(), otherSub, datasetId, { fetch: spy.fetch, env: {} })).rejects.toThrow("Only admins");
    expect(spy.calls).toHaveLength(0);
  });

  it("asks for the token before testing a dataset without one", async () => {
    const id = await as((tx) => saveMetaDataset(tx, scope(), { name: "Pixel only", pixelId: "222222222222" }));
    const spy = fakeMeta();
    expect(await sendMetaTestEvent(runners(), subAccountId, id, { fetch: spy.fetch, env: {} })).toEqual({ ok: false, error: "Add the Conversions API token first." });
    expect(spy.calls).toHaveLength(0);
  });
});

describe("site, funnel and page tracking", () => {
  let funnelId: string;
  let pageSlug: string;
  let pageId: string;

  it("saves the site's dataset without the code permission, but code needs it", async () => {
    expect(await as((tx) => canEditCustomCode(tx, subAccountId))).toBe(true); // on by default
    await revokeCode();
    expect(await as((tx) => canEditCustomCode(tx, subAccountId))).toBe(false);
    await as((tx) => saveSiteTracking(tx, { agencyId, subAccountId }, { metaDatasetId: datasetId }));
    expect(await as((tx) => getSiteTracking(tx, subAccountId))).toEqual({ metaDatasetId: datasetId, headCode: "", bodyCode: "", autoEvents: {} });
    await expect(as((tx) => saveSiteTracking(tx, { agencyId, subAccountId }, { metaDatasetId: datasetId, headCode: "<script>clarity()</script>" }))).rejects.toThrow(CUSTOM_CODE_DENIED);

    await grantCode();
    expect(await as((tx) => canEditCustomCode(tx, subAccountId))).toBe(true);
    await as((tx) => saveSiteTracking(tx, { agencyId, subAccountId }, { metaDatasetId: datasetId, headCode: "<!--site head-->", bodyCode: "<!--site body-->" }));
    await revokeCode();
    // Without it again: the dataset can still change while the code stays the same; the code can't.
    await as((tx) => saveSiteTracking(tx, { agencyId, subAccountId }, { metaDatasetId: "", headCode: "<!--site head-->", bodyCode: "<!--site body-->" }));
    await expect(as((tx) => saveSiteTracking(tx, { agencyId, subAccountId }, { metaDatasetId: "", headCode: "", bodyCode: "" }))).rejects.toThrow(CUSTOM_CODE_DENIED);
    await as((tx) => saveSiteTracking(tx, { agencyId, subAccountId }, { metaDatasetId: datasetId, headCode: "<!--site head-->", bodyCode: "<!--site body-->" }));
    // Outsiders can't, and a dataset of another client account can't be used.
    await expect(as((tx) => saveSiteTracking(tx, { agencyId, subAccountId }, { metaDatasetId: "" }), outsider)).rejects.toThrow();
    const otherDataset = await as((tx) => saveMetaDataset(tx, { agencyId, subAccountId: otherSub, userId: owner }, { name: "Theirs", pixelId: "333333333333" }));
    await expect(as((tx) => saveSiteTracking(tx, { agencyId, subAccountId }, { metaDatasetId: otherDataset, headCode: "<!--site head-->", bodyCode: "<!--site body-->" }))).rejects.toThrow("no longer exists");
    await expect(t.admin.update(siteTrackingSettings).set({ metaDatasetId: otherDataset }).where(eq(siteTrackingSettings.subAccountId, subAccountId))).rejects.toMatchObject({ cause: { code: "23503" } });
  });

  it("gives a funnel its own dataset and code, kept when other settings are saved", async () => {
    const f = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "free_webinar", name: "June class", settings: { eventStart: eventIn5Days() } }));
    funnelId = f.id;
    const funnelDataset = await as((tx) => saveMetaDataset(tx, scope(), { name: "Funnel pixel", pixelId: "444444444444" }));
    await as((tx) => saveFunnelTracking(tx, subAccountId, funnelId, { metaDatasetId: funnelDataset }));
    await expect(as((tx) => saveFunnelTracking(tx, subAccountId, funnelId, { metaDatasetId: funnelDataset, headCode: "<!--funnel-->" }))).rejects.toThrow(CUSTOM_CODE_DENIED);
    await grantCode();
    await as((tx) => saveFunnelTracking(tx, subAccountId, funnelId, { metaDatasetId: funnelDataset, headCode: "<!--funnel head-->", bodyCode: "" }));
    await revokeCode();
    const got = (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!;
    expect(got.settings).toMatchObject({ metaDatasetId: funnelDataset, headCode: "<!--funnel head-->" });
    // The Settings form doesn't send tracking: saving it keeps the code (and needs no code permission).
    const { metaDatasetId: _m, headCode: _h, bodyCode: _b, ...rest } = got.settings;
    await as((tx) => saveFunnelSettings(tx, scope(), funnelId, { ...rest, hostName: "Dr. Mehta" }));
    expect((await as((tx) => getFunnel(tx, subAccountId, funnelId)))!.settings).toMatchObject({ hostName: "Dr. Mehta", metaDatasetId: funnelDataset, headCode: "<!--funnel head-->" });
    await expect(as((tx) => saveFunnelTracking(tx, subAccountId, funnelId, { metaDatasetId: "" }), outsider)).rejects.toThrow();

    await as((tx) => publishFunnel(tx, subAccountId, funnelId, { allowPlaceholders: true }));
    const page = (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!.steps.find((s) => s.kind === "page" && s.pageId)!;
    pageSlug = page.slug!;
    pageId = page.pageId!;
    const tracking = await anon((tx) => publishedPageTracking(tx, pageId));
    expect(tracking).toEqual({ pixelId: "444444444444", siteHead: "<!--site head-->", siteBody: "<!--site body-->", funnelHead: "<!--funnel head-->", funnelBody: "", viewContent: false, lead: true, names: {} });
    expect(JSON.stringify(tracking)).not.toContain("encrypted");
    // A switched-off funnel dataset falls back to the site's.
    await as((tx) => setMetaDatasetEnabled(tx, subAccountId, funnelDataset, false));
    expect((await anon((tx) => publishedPageTracking(tx, pageId)))!.pixelId).toBe("123456789012");
    expect(pageSlug).toBeTruthy();
  });

  it("keeps a page's own code through editor saves; publishing copies it; only the permission changes it", async () => {
    const id = (await as((tx) => createPage(tx, scope(), { title: "Offer", content: emptyPage() }))).id;
    await expect(as((tx) => savePageTrackingCode(tx, subAccountId, id, { headCode: "<!--page-->", bodyCode: "" }))).rejects.toThrow(CUSTOM_CODE_DENIED);
    await grantCode();
    await as((tx) => savePageTrackingCode(tx, subAccountId, id, { headCode: "<!--page head-->", bodyCode: "<!--page body-->" }));
    await revokeCode();
    // The editor saves content without the code: it stays.
    const content = (await as((tx) => getPage(tx, subAccountId, id)))!.content;
    const { headCode: _h, bodyCode: _b, ...rest } = content;
    await as((tx) => savePageContent(tx, subAccountId, id, { ...rest, seo: { title: "New title", description: "" } }));
    const saved = (await as((tx) => getPage(tx, subAccountId, id)))!;
    expect(saved.content).toMatchObject({ headCode: "<!--page head-->", bodyCode: "<!--page body-->", seo: { title: "New title" } });
    // Anyone who can publish may publish (and unpublish) the checked code ...
    await as((tx) => publishPage(tx, subAccountId, id));
    const [live] = await t.admin.select({ p: pages.publishedContent }).from(pages).where(eq(pages.id, id));
    expect(live!.p).toMatchObject({ headCode: "<!--page head-->" });
    // ... but not write different code into the live copy directly.
    await expect(
      as((tx) => tx.update(pages).set({ publishedContent: sql`${pages.publishedContent} || '{"headCode":"<script>evil()</script>"}'::jsonb` }).where(eq(pages.id, id))),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    await as((tx) => unpublishPage(tx, subAccountId, id));
    expect(await anon((tx) => publishedPageTracking(tx, id))).toBeNull();
  });

  it("removing a dataset clears the site default", async () => {
    await as((tx) => deleteMetaDataset(tx, subAccountId, datasetId));
    expect((await as((tx) => getSiteTracking(tx, subAccountId))).metaDatasetId).toBe("");
    expect((await anon((tx) => publishedPageTracking(tx, pageId)))!.pixelId).toBeNull();
    const [f] = await t.admin.select({ s: funnels.settings }).from(funnels).where(eq(funnels.id, funnelId));
    expect(f).toBeTruthy();
  });
});
