import { metaEventLog, metaEventQueue, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  autoEventCustomData,
  buildTrackingParts,
  checkMetaDatasetToken,
  createAgency,
  createCalendar,
  createContact,
  createForm,
  createSubAccount,
  getSiteTracking,
  knownVisitorForAppointment,
  listMetaEventLog,
  metaTrackingHealth,
  pixelSnippet,
  runMetaAutoEvents,
  saveMetaDataset,
  sendCapiEvent,
  setDefaultMetaDataset,
  summarizeTrackingHealth,
  thankYouPixelEvent,
  thankYouRef,
  verifyVisitorKey,
  type MetaDatasetRow,
} from "../src";

// Meta events audit: Meta's messages kept, 0 events received is a failure, Tracking health (default dataset, funnels
// without one, test code, token, failures), Check token, content_name, booking and thank-you advanced matching, and the
// Pixel alone on the app's addresses.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const TOKEN = "EAAhealthtesttoken1234567890abcdefXYZ";
let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let sub: string;
let ds: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, who = owner) => withUser(t.admin, { sub: who }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId: sub, userId: owner });
const sha = (v: string) => createHash("sha256").update(v).digest("hex");

function fakeMeta(reply: (n: number) => { status: number; json: unknown }) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const r = reply(calls.length);
    return new Response(JSON.stringify(r.json), { status: r.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetch: f, calls };
}
const EVENT = { event_name: "Lead", event_time: Math.floor(Date.now() / 1000), action_source: "website" as const, event_id: "evt-health-1", user_data: { em: [sha("a@example.com")] } };

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Health clinic" }));
  ds = await as((tx) => saveMetaDataset(tx, scope(), { name: "Main pixel", pixelId: "222222222222", token: TOKEN }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Meta's reply", () => {
  it("keeps Meta's messages; 0 events received (or none said) is a failure, not sent", async () => {
    const ok = await sendCapiEvent({ pixelId: "222222222222", token: TOKEN, event: EVENT }, { fetch: fakeMeta(() => ({ status: 200, json: { events_received: 1, messages: ["fbc looks old"], fbtrace_id: "tr1" } })).fetch });
    expect(ok).toMatchObject({ ok: true, eventsReceived: 1, messages: ["fbc looks old"] });
    const zero = await sendCapiEvent({ pixelId: "222222222222", token: TOKEN, event: EVENT }, { fetch: fakeMeta(() => ({ status: 200, json: { events_received: 0, messages: [`bad ${TOKEN}`] } })).fetch });
    expect(zero).toMatchObject({ ok: false, retryable: false, error: "Meta received 0 events: bad [token]", messages: ["bad [token]"] });
    const none = await sendCapiEvent({ pixelId: "222222222222", token: TOKEN, event: EVENT }, { fetch: fakeMeta(() => ({ status: 200, json: {} })).fetch });
    expect(none).toMatchObject({ ok: false, retryable: false });
    const rejected = await sendCapiEvent({ pixelId: "222222222222", token: TOKEN, event: EVENT }, { fetch: fakeMeta(() => ({ status: 400, json: { error: { message: "Error validating access token", code: 190 } } })).fetch });
    expect(rejected).toMatchObject({ ok: false, code: 190, retryable: false });
  });

  it("the event log stores the error code and Meta's messages (at most 10), and lists them", async () => {
    await run((tx) =>
      tx.execute(sql`select app.record_meta_event(${JSON.stringify({ sub_account_id: sub, dataset_id: ds, source: "auto", event_name: "Lead", event_id: "evt-log-1", status: "failed", error: "Meta received 0 events", error_code: 190, messages: Array.from({ length: 12 }, (_, i) => `m${i}`) })}::jsonb)`),
    );
    const [row] = await t.admin.select().from(metaEventLog).where(eq(metaEventLog.eventId, "evt-log-1"));
    expect(row).toMatchObject({ errorCode: 190, status: "failed" });
    expect(row!.messages).toHaveLength(10);
    const [listed] = await as((tx) => listMetaEventLog(tx, sub, { limit: 1 }));
    expect(listed).toMatchObject({ errorCode: 190, messages: expect.arrayContaining(["m0"]) });
    await t.admin.delete(metaEventLog).where(eq(metaEventLog.eventId, "evt-log-1"));
  });
});

describe("Tracking health", () => {
  const row = (over: Partial<MetaDatasetRow> = {}): MetaDatasetRow => ({ id: randomUUID(), name: "Pixel", pixelId: "333333333333", tokenHint: "abcd", hasToken: true, testEventCode: null, enabled: true, lastTestAt: null, lastTestStatus: null, ...over });
  const now = new Date("2026-12-15T10:00:00Z");

  it("flags no default, published funnels without a dataset, a test code in use, a rejected token and repeated failures", () => {
    const a = row({ name: "A", testEventCode: "TEST1" });
    const b = row({ name: "B" });
    const h = summarizeTrackingHealth({
      datasets: [a, b],
      defaultDatasetId: null,
      funnels: [
        { id: randomUUID(), name: "Webinar funnel", ds: a.id },
        { id: randomUUID(), name: "Lead magnet", ds: null },
      ],
      logs: [
        { id: a.id, last_sent: "2026-12-14T10:00:00Z", last_failed: "2026-12-15T09:00:00Z", error: "Error validating access token", http_status: 400, error_code: 190, failures: 4 },
        { id: b.id, last_sent: null, last_failed: null, error: null, http_status: null, error_code: null, failures: 0 },
      ],
      now,
    });
    const check = (k: string) => h.checks.find((c) => c.key === k)!;
    expect(check("default_dataset").ok).toBe(false);
    expect(check("funnels")).toMatchObject({ ok: false, detail: expect.stringContaining("Lead magnet") });
    expect(h.funnelsWithoutDataset.map((f) => f.name)).toEqual(["Lead magnet"]);
    expect(check("test_code")).toMatchObject({ ok: false, detail: expect.stringContaining("A") });
    expect(check("token").ok).toBe(false);
    expect(check("sending").ok).toBe(false);
    expect(h.datasets.find((d) => d.id === a.id)).toMatchObject({ inUse: true, tokenRejected: true, failuresSinceSent: 4 });
    expect(h.datasets.find((d) => d.id === b.id)).toMatchObject({ inUse: false, tokenRejected: false });
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]).toContain("rejected the Conversions API token of A");
  });

  it("all good: a default with a working token and a recent accepted event", () => {
    const a = row({ name: "A" });
    const h = summarizeTrackingHealth({
      datasets: [a],
      defaultDatasetId: a.id,
      funnels: [{ id: randomUUID(), name: "Funnel", ds: null }],
      logs: [{ id: a.id, last_sent: "2026-12-15T07:00:00Z", last_failed: "2026-12-15T06:00:00Z", error: "busy", http_status: 503, error_code: null, failures: 0 }],
      now,
    });
    expect(h.checks.every((c) => c.ok)).toBe(true);
    expect(h.checks.find((c) => c.key === "sending")!.detail).toBe("Last event accepted 3 hours ago.");
    expect(h.alerts).toEqual([]);
    expect(h.datasets[0]).toMatchObject({ isDefault: true, inUse: true, tokenRejected: false });
  });

  it("reads the account's log as its admin; Make default changes only the default; outsiders can't", async () => {
    const before = await as((tx) => getSiteTracking(tx, sub));
    await as((tx) => setDefaultMetaDataset(tx, { agencyId, subAccountId: sub }, ds));
    const after = await as((tx) => getSiteTracking(tx, sub));
    expect(after).toEqual({ ...before, metaDatasetId: ds });
    await expect(as((tx) => setDefaultMetaDataset(tx, { agencyId, subAccountId: sub }, null), outsider)).rejects.toThrow();
    expect((await as((tx) => getSiteTracking(tx, sub))).metaDatasetId).toBe(ds);

    for (let i = 0; i < 3; i++)
      await run((tx) => tx.execute(sql`select app.record_meta_event(${JSON.stringify({ sub_account_id: sub, dataset_id: ds, source: "auto", event_name: "Lead", event_id: `evt-fail-${i}`, status: "failed", error: "Meta received 0 events", http_status: 200 })}::jsonb)`));
    const h = await as((tx) => metaTrackingHealth(tx, sub));
    expect(h.defaultDatasetId).toBe(ds);
    expect(h.datasets[0]).toMatchObject({ isDefault: true, failuresSinceSent: 3, tokenRejected: false, lastError: "Meta received 0 events" });
    expect(h.alerts[0]).toContain("3 events to Main pixel failed in a row");
    // An outsider sees no log (RLS): nothing to report.
    expect((await as((tx) => metaTrackingHealth(tx, sub), outsider)).datasets).toEqual([]);
  });

  it("Check token asks Meta with the token in a header, never the address; admins only", async () => {
    const meta = fakeMeta(() => ({ status: 200, json: { id: "222222222222", name: "Clinic pixel" } }));
    const runs = { user: <T>(fn: (tx: UserTx) => Promise<T>) => as(fn), service: run };
    expect(await checkMetaDatasetToken(runs, sub, ds, { fetch: meta.fetch })).toEqual({ ok: true, datasetName: "Clinic pixel" });
    expect(meta.calls[0]!.url).toMatch(/\/222222222222\?fields=id,name$/);
    expect(meta.calls[0]!.url).not.toContain(TOKEN);
    expect((meta.calls[0]!.init?.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
    const bad = fakeMeta(() => ({ status: 400, json: { error: { message: `Error validating access token ${TOKEN}`, code: 190 } } }));
    const r = await checkMetaDatasetToken(runs, sub, ds, { fetch: bad.fetch });
    expect(r).toMatchObject({ ok: false, tokenRejected: true });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    await expect(checkMetaDatasetToken({ user: (fn) => as(fn, outsider), service: run }, sub, ds, { fetch: meta.fetch })).rejects.toThrow(/admins/);
  });
});

describe("automatic events and advanced matching", () => {
  it("Lead carries content_name (the form's name outside funnels); Purchase doesn't", async () => {
    expect(autoEventCustomData({ kind: "lead", content_name: " Free guide " })).toEqual({ content_name: "Free guide" });
    expect(autoEventCustomData({ kind: "purchase", content_name: "Course" })).toBeUndefined();
    const formId = await as((tx) => createForm(tx, scope(), "Free guide form"));
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Riya", email: "riya@example.com" }))).id;
    const subId = randomUUID();
    await t.admin.execute(sql`insert into public.form_submissions (id, agency_id, sub_account_id, form_id, contact_id, tracking) values (${subId}, ${agencyId}, ${sub}, ${formId}, ${c}, ${JSON.stringify({ event_id: "evt-cn-1", ip_address: "203.0.113.9", user_agent: "Mozilla/5.0" })}::jsonb)`);
    await t.admin.update(metaEventQueue).set({ dueAt: new Date(Date.now() - 1000) }).where(sql`${metaEventQueue.doneAt} is null`);
    const sent: { data: { event_id: string; custom_data?: Record<string, unknown> }[] }[] = [];
    const f = (async (_u: string | URL, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ events_received: 1, messages: ["warning one"] }), { status: 200 });
    }) as typeof fetch;
    await runMetaAutoEvents(run, { fetch: f, limit: 50 });
    const ev = sent.flatMap((b) => b.data).find((e) => e.event_id === "evt-cn-1");
    expect(ev?.custom_data).toMatchObject({ content_name: "Free guide form" });
    const [log] = await t.admin.select().from(metaEventLog).where(eq(metaEventLog.eventId, "evt-cn-1"));
    expect(log).toMatchObject({ status: "sent", messages: ["warning one"] });
  });

  it("a booking just made gives the visitor their hashes and key; an old one doesn't", async () => {
    const calendarId = await as((tx) => createCalendar(tx, scope(), "Consultation"));
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com", phone: "9876511111" }))).id;
    const add = async (age: string, days: number) => {
      const id = randomUUID();
      await t.admin.execute(sql`insert into public.appointments (id, agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, source, created_at)
        values (${id}, ${agencyId}, ${sub}, ${calendarId}, ${c}, now() + make_interval(days => ${days}), now() + make_interval(days => ${days}, hours => 1), 'booking page', now() - ${age}::interval)`);
      return id;
    };
    const fresh = await knownVisitorForAppointment(run, await add("1 minute", 1));
    expect(fresh?.am).toMatchObject({ em: sha("asha@example.com"), ph: sha("919876511111"), external_id: sha(c), country: sha("in") });
    expect(verifyVisitorKey(fresh?.ak)).toEqual({ subAccountId: sub, contactId: c });
    expect(await knownVisitorForAppointment(run, await add("1 hour", 2))).toBeNull();
    expect(await knownVisitorForAppointment(run, "not-a-uuid")).toBeNull();
  });

  it("the thank-you page's Pixel gets the buyer's hashes; the snippet only takes hashes of Meta's keys", async () => {
    const c = (await as((tx) => createContact(tx, scope(), { firstName: "Meena", email: "meena@example.com" }))).id;
    const o = randomUUID();
    await t.admin.execute(sql`insert into public.orders (id, agency_id, sub_account_id, product_name, contact_id, amount, currency, provider, provider_ref, status, paid_at)
      values (${o}, ${agencyId}, ${sub}, 'Course', ${c}, 99900, 'INR', 'razorpay', ${`plink_${o.slice(0, 8)}`}, 'paid', now())`);
    const e = await thankYouPixelEvent(run, thankYouRef("o", o), sub);
    expect(e).toMatchObject({ eventName: "Purchase", eventId: o, value: 999, matching: { em: sha("meena@example.com"), external_id: sha(c) } });
    const html = pixelSnippet("222222222222", { events: [{ ...e!, matching: { ...e!.matching, evil: sha("x"), ph: "not-a-hash" } }] });
    expect(html).toContain(`Object.assign(`);
    expect(html).toContain(sha("meena@example.com"));
    expect(html).not.toContain("evil");
    expect(html).not.toContain("not-a-hash");
  });

  it("on the app's addresses only the Pixel loads, never head / body code", () => {
    const tr = { pixelId: "222222222222", siteHead: "<script>site()</script>", siteBody: "<b>x</b>", funnelHead: "", funnelBody: "" };
    const app = buildTrackingParts(tr, { headCode: "<script>page()</script>" }, [], { pixelOnly: true });
    expect(app.head).toContain("fbq('init','222222222222'");
    expect(app.head).toContain("fbq('track','PageView',{},{eventID:pv})");
    expect(app.head).not.toContain("site()");
    expect(app.head).not.toContain("page()");
    expect(app.body).toBe("");
    const own = buildTrackingParts(tr, { headCode: "<script>page()</script>" });
    expect(own.head).toContain("site()");
    expect(buildTrackingParts({ ...tr, pixelId: null }, {}, [], { pixelOnly: true })).toEqual({ head: "", body: "" });
  });
});
