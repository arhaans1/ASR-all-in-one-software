import { contacts, metaEventLog, workflowEnrollments, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  buildCapiEvent,
  buildUserData,
  createAgency,
  createContact,
  createForm,
  createSubAccount,
  createWorkflow,
  defaultActionSource,
  describeStep,
  instantiateFunnelTemplate,
  isValidMetaEventName,
  listMetaEventLog,
  metaActionSource,
  newSimpleStep,
  normalizeCapiPhone,
  parseMetaValue,
  pruneMetaEventLog,
  runDueWorkflows,
  saveFunnelTracking,
  saveMetaDataset,
  saveWorkflow,
  setMetaDatasetEnabled,
  setWorkflowStatus,
  standardLookalike,
  stepSchema,
  workflowEventId,
  workflowProgress,
  type CapiIdentity,
  type WorkflowStep,
  type WorkflowTrigger,
} from "../src";

// T6: the "Send Meta event" workflow step, the event builder and the delivery log.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const NOW = new Date("2026-12-03T10:00:00Z");
type MetaStep = Extract<WorkflowStep, { type: "meta_event" }>;

const base = (identity: CapiIdentity, over: Partial<Parameters<typeof buildCapiEvent>[0]> = {}) =>
  buildCapiEvent({ eventName: "Lead", eventTime: new Date(NOW.getTime() - 60_000), now: NOW, actionSource: "website", eventId: "evt-test-00001", identity, ...over });

describe("customer information (normalised, hashed with SHA-256)", () => {
  it("matches Meta's test vectors", () => {
    const { userData } = buildUserData({ email: "John_Smith@gmail.com", phone: "(650)555-1212", firstName: "Mary" }, "1");
    expect(userData.em).toEqual(["62a14e44f765419d10fea99367361a727c12365e2520f32218d505ed9aa0f62f"]);
    expect(normalizeCapiPhone("(650)555-1212", "1")).toBe("16505551212");
    expect(userData.ph).toEqual(["e323ec626319ca94ee8bff2e4c87cf613be6ea19919ed1364124e16807ab3176"]);
    expect(userData.fn).toBe("6915771be1c5aa0c886870b6951b03d7eafc121fea0e80a5ea83beb7c449f4ec");
  });

  it("writes Indian numbers the same with or without +91, and keeps other countries' codes", () => {
    const want = "919876543210";
    for (const p of ["9876543210", "+91 98765 43210", "+91-98765-43210", "098765 43210", "0091 9876543210", "91 9876543210"]) expect(normalizeCapiPhone(p), p).toBe(want);
    expect(normalizeCapiPhone("+1 (650) 555-1212")).toBe("16505551212");
    expect(normalizeCapiPhone("+44 20 7946 0958")).toBe("442079460958");
    expect(normalizeCapiPhone("12")).toBeNull();
    expect(buildUserData({ phone: "9876543210" }).userData.ph).toEqual(buildUserData({ phone: "+91 98765 43210" }).userData.ph);
  });

  it("sends several emails or phones as arrays (duplicates once), and keeps values that are already hashed", () => {
    const { userData } = buildUserData({ email: ["A@x.com", "a@x.com ", "b@x.com", "not an email"], phone: [sha("919876543210")] });
    expect(userData.em).toEqual([sha("a@x.com"), sha("b@x.com")]);
    expect(userData.ph).toEqual([sha("919876543210")]);
  });

  it("never hashes IP, browser, fbc or fbp; rebuilds fbc from the click id and when it was first seen", () => {
    const fbc = "fb.1.1764579600000.AbC_123";
    const fbp = "fb.1.1764579600000.1234567890";
    const { userData, matchKeys } = buildUserData({ email: "x@y.com", fbc, fbp, ip: "203.0.113.9", userAgent: "Mozilla/5.0 Test" });
    expect(userData).toMatchObject({ fbc, fbp, client_ip_address: "203.0.113.9", client_user_agent: "Mozilla/5.0 Test" });
    expect(matchKeys).toEqual(["client_ip_address", "client_user_agent", "em", "fbc", "fbp"]);
    // No fbc: fb.1.<first seen>.<fbclid>, never the time of sending.
    expect(buildUserData({ fbclid: "Click9", fbclidSeenMs: 1764579601234 }).userData.fbc).toBe("fb.1.1764579601234.Click9");
    expect(buildUserData({ fbclid: "Click9", fbclidSeenMs: null }).userData.fbc).toBeUndefined();
    // Junk is dropped, not sent.
    expect(buildUserData({ fbc: "nope", fbp: "fb.1.x.y", ip: "999.1.1.1" }).userData).toEqual({});
  });

  it("normalises names, places and countries", () => {
    const { userData } = buildUserData({ firstName: " Mary-Ann ", lastName: "O'Neil", city: "New Delhi", state: "DL", zip: "110 001", country: "India", externalId: "ABC-1" });
    expect(userData).toMatchObject({ fn: sha("maryann"), ln: sha("oneil"), ct: sha("newdelhi"), st: sha("dl"), zp: sha("110001"), country: sha("in"), external_id: [sha("abc-1")] });
  });
});

describe("building an event", () => {
  it("skips events older than 7 days and clamps future times to now", () => {
    expect(base({ email: "a@b.co" }, { eventTime: new Date(NOW.getTime() - 8 * 86_400_000) })).toEqual({ ok: false, status: "skipped", reason: expect.stringContaining("older than 7 days") });
    const ok = base({ email: "a@b.co" }, { eventTime: new Date(NOW.getTime() - 6 * 86_400_000) });
    expect(ok.ok).toBe(true);
    const future = base({ email: "a@b.co" }, { eventTime: new Date(NOW.getTime() + 3_600_000) });
    expect(future.ok && future.event.event_time).toBe(Math.floor(NOW.getTime() / 1000));
  });

  it("skips without an email, a phone, or IP and browser together", () => {
    expect(base({ firstName: "Mary", fbc: "fb.1.1764579600000.AbC" })).toMatchObject({ ok: false, status: "skipped", reason: expect.stringContaining("not enough customer information") });
    expect(base({ ip: "203.0.113.9" })).toMatchObject({ ok: false, status: "skipped" });
    expect(base({ ip: "203.0.113.9", userAgent: "Mozilla/5.0" }).ok).toBe(true);
    expect(base({ phone: "9876543210" }).ok).toBe(true);
  });

  it("needs a value and currency for a Purchase, and sends them with the order id", () => {
    expect(base({ email: "a@b.co" }, { eventName: "Purchase" })).toEqual({ ok: false, status: "failed", reason: "Purchase needs a value and a currency" });
    expect(base({ email: "a@b.co" }, { eventName: "Purchase", value: 1999, currency: "" })).toMatchObject({ ok: false, status: "failed" });
    const r = base({ email: "a@b.co" }, { eventName: "Purchase", value: 1999.004, currency: "inr", orderId: "order-1", customData: { content_name: "Course", value: "1", "bad key": "x" } as Record<string, string> });
    expect(r.ok && r.event.custom_data).toEqual({ content_name: "Course", value: 1999, currency: "INR", order_id: "order-1" });
    expect(parseMetaValue("₹1,999.00")).toBe(1999);
    expect(parseMetaValue("Rs. 499")).toBe(499);
    expect(parseMetaValue("free")).toBeNull();
  });

  it("checks event names: standard events or custom names, with a hint for look-alikes", () => {
    expect(isValidMetaEventName("Lead")).toBe(true);
    expect(isValidMetaEventName("Webinar_Attended")).toBe(true);
    expect(isValidMetaEventName("1Lead")).toBe(false);
    expect(isValidMetaEventName("Lead Form")).toBe(false);
    expect(isValidMetaEventName("a".repeat(41))).toBe(false);
    expect(base({ email: "a@b.co" }, { eventName: "bad name" })).toMatchObject({ ok: false, status: "failed" });
    expect(standardLookalike("lead")).toBe("Lead");
    expect(standardLookalike("complete_registration")).toBe("CompleteRegistration");
    expect(standardLookalike("Lead")).toBeNull();
    expect(standardLookalike("Webinar_Attended")).toBeNull();
  });

  it("uses a deterministic event id when nothing upstream gives one", () => {
    const p = { workflowId: "w1", stepId: "s1", contactId: "c1", enrollmentId: "e1" };
    expect(workflowEventId(p)).toBe("wf:w1:s1:c1:e1");
    expect(workflowEventId(p)).toBe(workflowEventId({ ...p }));
  });

  it("picks the action source from the trigger unless the step sets one", () => {
    expect(defaultActionSource("form_submitted")).toBe("website");
    expect(defaultActionSource("order_paid")).toBe("website");
    expect(defaultActionSource("appointment_booked")).toBe("website");
    expect(defaultActionSource("tag_added")).toBe("system_generated");
    expect(metaActionSource({ actionSource: "auto" }, "tag_added")).toBe("system_generated");
    expect(metaActionSource({ actionSource: "chat" }, "form_submitted")).toBe("chat");
  });

  it("builds this exact payload (golden)", () => {
    const r = buildCapiEvent({
      eventName: "Lead",
      eventTime: new Date("2026-12-03T09:59:00Z"),
      now: NOW,
      actionSource: "website",
      eventId: "evt-golden-0001",
      eventSourceUrl: "https://lc.example.com/p/x/optin?utm_source=fb",
      identity: {
        email: " John_Smith@gmail.com ",
        phone: "(650)555-1212",
        firstName: "Mary",
        lastName: "Smith",
        city: "Mumbai",
        zip: "400 001",
        country: "IN",
        externalId: "11111111-2222-4333-8444-555555555555",
        fbc: "fb.1.1764579600000.AbC",
        fbp: "fb.1.1764579600000.1234567890",
        ip: "203.0.113.10",
        userAgent: "Mozilla/5.0 Golden",
      },
      defaultCountry: "1",
      value: 0,
      currency: "inr",
      customData: { content_name: "Free masterclass" },
    });
    expect(r).toEqual({
      ok: true,
      matchKeys: ["client_ip_address", "client_user_agent", "country", "ct", "em", "external_id", "fbc", "fbp", "fn", "ln", "ph", "zp"],
      event: {
        event_name: "Lead",
        event_time: 1796291940,
        action_source: "website",
        event_id: "evt-golden-0001",
        event_source_url: "https://lc.example.com/p/x/optin?utm_source=fb",
        user_data: {
          em: ["62a14e44f765419d10fea99367361a727c12365e2520f32218d505ed9aa0f62f"],
          ph: ["e323ec626319ca94ee8bff2e4c87cf613be6ea19919ed1364124e16807ab3176"],
          fn: "6915771be1c5aa0c886870b6951b03d7eafc121fea0e80a5ea83beb7c449f4ec",
          ln: sha("smith"),
          ct: sha("mumbai"),
          zp: sha("400001"),
          country: sha("in"),
          external_id: [sha("11111111-2222-4333-8444-555555555555")],
          client_ip_address: "203.0.113.10",
          client_user_agent: "Mozilla/5.0 Golden",
          fbc: "fb.1.1764579600000.AbC",
          fbp: "fb.1.1764579600000.1234567890",
        },
        custom_data: { content_name: "Free masterclass", value: 0, currency: "INR" },
      },
    });
  });
});

describe("the step in the builder", () => {
  it("round-trips through the schema and JSON, with defaults for older saves", () => {
    const s = newSimpleStep("meta_event", "m1");
    expect(stepSchema.parse(JSON.parse(JSON.stringify(s)))).toEqual(s);
    const edited: MetaStep = { ...(s as MetaStep), event: "Purchase", value: "{{custom_values.price}}", customData: [{ key: "content_name", value: "{{funnel.name}}" }], identity: "custom", mapping: { em: "{{contact.email}}", fbc: "{{contact.fbc}}" } };
    expect(stepSchema.parse(JSON.parse(JSON.stringify(edited)))).toEqual(edited);
    expect(stepSchema.parse({ id: "old", type: "meta_event" })).toMatchObject({ datasetId: "", event: "Lead", actionSource: "auto", currency: "INR", eventIdFrom: "trigger", identity: "auto", mapping: {} });
    expect(describeStep(edited)).toBe("Meta event: Purchase");
  });

  it("rejects bad names, a Purchase without a value, bad currencies and reserved detail keys", () => {
    const s = newSimpleStep("meta_event", "m1") as MetaStep;
    expect(stepSchema.safeParse({ ...s, event: "My Lead" }).success).toBe(false);
    expect(stepSchema.safeParse({ ...s, event: "Purchase" }).success).toBe(false);
    expect(stepSchema.safeParse({ ...s, event: "Purchase", value: "1999" }).success).toBe(true);
    expect(stepSchema.safeParse({ ...s, currency: "RUPEES" }).success).toBe(false);
    expect(stepSchema.safeParse({ ...s, customData: [{ key: "value", value: "1" }] }).success).toBe(false);
    expect(stepSchema.safeParse({ ...s, customData: [{ key: "9x", value: "1" }] }).success).toBe(false);
    expect(stepSchema.safeParse({ ...s, mapping: { password: "x" } }).success).toBe(false);
  });
});

// ── With the database ───────────────────────────────────────────────────────────────────

const TOKEN = "EAAmetatesttoken0987654321abcdefQRS";
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let datasetId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

type Call = { url: string; body: Record<string, unknown> & { data: { event_name: string; event_id: string; event_time: number; action_source: string; user_data: Record<string, unknown>; custom_data?: Record<string, unknown> }[] } };
function fakeMeta(reply: (n: number) => { status: number; json: unknown } | "hang" = () => ({ status: 200, json: { events_received: 1, fbtrace_id: "traceOK" } })) {
  const calls: Call[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
    const r = reply(calls.length);
    if (r === "hang")
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    return new Response(JSON.stringify(r.json), { status: r.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetch: f, calls };
}

const metaStep = (over: Partial<MetaStep> = {}): MetaStep => ({ ...(newSimpleStep("meta_event", "m1") as MetaStep), datasetId, ...over });
const after = (tag: string): WorkflowStep => ({ id: "after", type: "add_tag", tag });

async function flow(name: string, trigger: WorkflowTrigger, steps: WorkflowStep[]) {
  const wf = await as((tx) => createWorkflow(tx, scope(), name));
  await as((tx) => saveWorkflow(tx, subAccountId, wf, { name, trigger, steps }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
  return wf;
}

/** A contact with tracking fields (as the native tracker leaves them). */
async function lead(email: string | null, tracking: Record<string, string> = {}, extra: { phone?: string; firstName?: string } = {}) {
  const id = (await as((tx) => createContact(tx, scope(), { firstName: extra.firstName ?? "Riya", email: email ?? undefined, phone: extra.phone }))).id;
  if (Object.keys(tracking).length) await t.admin.update(contacts).set({ customFields: tracking }).where(eq(contacts.id, id));
  return id;
}
const tagged = (contactId: string, tag: string) => t.admin.execute(sql`select app.enroll_contact(${subAccountId}::uuid, ${contactId}::uuid, 'tag_added', null, ${tag})`);
const logOf = (wf: string) => t.admin.select().from(metaEventLog).where(eq(metaEventLog.workflowId, wf)).orderBy(metaEventLog.createdAt);
const tagsOf = async (id: string) => (await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, id)))[0]!.tags;
const enrollmentOf = async (wf: string) => (await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf)))[0]!;
const makeDue = (wf: string) => t.admin.update(workflowEnrollments).set({ nextRunAt: new Date(Date.now() - 1000) }).where(and(eq(workflowEnrollments.workflowId, wf), eq(workflowEnrollments.status, "active")));

const TRACKED = { fbc: "fb.1.1764579600000.AdClick1", fbp: "fb.1.1764579600000.9876543210", ip_address: "203.0.113.44", user_agent: "Mozilla/5.0 (Android 14) Chrome/131", event_source_url: "https://lc.example.com/p/x/optin", city: "Chennai" };

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  datasetId = await as((tx) => saveMetaDataset(tx, scope(), { name: "Main pixel", pixelId: "123456789012", token: TOKEN, testEventCode: "TEST42" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("the runner", () => {
  it("sends the event with the contact's hashed details and tracking, logs it (no hashes, no token) and carries on", async () => {
    const wf = await flow("Lead to Meta", { type: "tag_added", tag: "hot" }, [metaStep({ customData: [{ key: "content_name", value: "{{contact.first_name}}'s enquiry" }] }), after("sent-ok")]);
    const c = await lead("Riya.Sen@Example.com", TRACKED, { phone: "98765 43210" });
    await tagged(c, "hot");
    const meta = fakeMeta();
    expect(await runDueWorkflows(run, { fetch: meta.fetch })).toMatchObject({ completed: 1 });

    expect(meta.calls).toHaveLength(1);
    const body = meta.calls[0]!.body;
    expect(meta.calls[0]!.url).toBe("https://graph.facebook.com/v27.0/123456789012/events");
    expect(body).toMatchObject({ test_event_code: "TEST42", partner_agent: "asr-all-in-one" });
    const ev = body.data[0]!;
    const e = await enrollmentOf(wf);
    expect(ev).toMatchObject({ event_name: "Lead", action_source: "system_generated", event_id: `wf:${wf}:m1:${c}:${e.id}`, event_source_url: "https://lc.example.com/p/x/optin", custom_data: { content_name: "Riya's enquiry" } });
    expect(ev.event_time).toBe(Math.floor(e.enrolledAt.getTime() / 1000));
    expect(ev.user_data).toMatchObject({
      em: [sha("riya.sen@example.com")],
      ph: [sha("919876543210")],
      fn: sha("riya"),
      ct: sha("chennai"),
      external_id: [sha(c)],
      fbc: TRACKED.fbc,
      fbp: TRACKED.fbp,
      client_ip_address: "203.0.113.44",
      client_user_agent: TRACKED.user_agent,
    });

    const [log] = await logOf(wf);
    expect(log).toMatchObject({ source: "workflow", status: "sent", test: true, datasetId, contactId: c, stepId: "m1", eventName: "Lead", httpStatus: 200, eventsReceived: 1, fbtraceId: "traceOK", error: null });
    expect(log!.matchKeys).toEqual(["client_ip_address", "client_user_agent", "country", "ct", "em", "external_id", "fbc", "fbp", "fn", "ph"]);
    const raw = JSON.stringify(log);
    expect(raw).not.toContain(TOKEN);
    expect(raw).not.toMatch(/[0-9a-f]{64}/);
    expect(await tagsOf(c)).toContain("sent-ok");
    const progress = await as((tx) => workflowProgress(tx, wf));
    expect(progress.recent.map((r) => r.detail)).toContain("Meta event: Lead: sent (test mode), matched on client_ip_address, client_user_agent, country, ct, em, external_id, fbc, fbp, fn, ph");
    // Admins see it on the dataset and the contact.
    expect((await as((tx) => listMetaEventLog(tx, subAccountId, { datasetId })))[0]).toMatchObject({ status: "sent", test: true, contactId: c });
    expect(await as((tx) => listMetaEventLog(tx, subAccountId, { contactId: c }))).toHaveLength(1);
  });

  it("a 4xx fails without retrying, with the token masked in the stored error; the workflow carries on", async () => {
    const wf = await flow("Bad request", { type: "tag_added", tag: "bad" }, [metaStep(), after("after-400")]);
    const c = await lead("bad@example.com", TRACKED);
    await tagged(c, "bad");
    const meta = fakeMeta(() => ({ status: 400, json: { error: { message: `Invalid parameter for token ${TOKEN}`, code: 100, fbtrace_id: "trace400" } } }));
    await runDueWorkflows(run, { fetch: meta.fetch });
    expect(meta.calls).toHaveLength(1);
    const log = await logOf(wf);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ status: "failed", httpStatus: 400, fbtraceId: "trace400" });
    expect(log[0]!.error).toContain("[token]");
    expect(log[0]!.error).not.toContain(TOKEN);
    expect(await tagsOf(c)).toContain("after-400");
    expect((await enrollmentOf(wf)).status).toBe("completed");
  });

  it("retries a 5xx up to 3 times (1, 5, 15 minutes), then gives up and carries on", async () => {
    const wf = await flow("Meta down", { type: "tag_added", tag: "down" }, [metaStep(), after("after-500")]);
    const c = await lead("down@example.com", TRACKED);
    await tagged(c, "down");
    const meta = fakeMeta(() => ({ status: 503, json: { error: { message: "Service temporarily unavailable", code: 2 } } }));
    const start = Date.now();
    await runDueWorkflows(run, { fetch: meta.fetch });
    let e = await enrollmentOf(wf);
    expect(e).toMatchObject({ status: "active", currentStep: 0 });
    expect(e.nextRunAt.getTime() - start).toBeGreaterThan(50_000);
    expect(e.nextRunAt.getTime() - start).toBeLessThan(70_000 + (Date.now() - start));
    for (let i = 0; i < 3; i++) {
      await makeDue(wf);
      await runDueWorkflows(run, { fetch: meta.fetch });
    }
    expect(meta.calls).toHaveLength(4);
    e = await enrollmentOf(wf);
    expect(e.status).toBe("completed");
    const log = await logOf(wf);
    expect(log.map((l) => l.status)).toEqual(["failed", "failed", "failed", "failed"]);
    expect(log.slice(0, 3).every((l) => l.error?.endsWith("(trying again)"))).toBe(true);
    expect(await tagsOf(c)).toContain("after-500");
    const details = (await as((tx) => workflowProgress(tx, wf))).recent.map((r) => r.detail);
    expect(details).toEqual(expect.arrayContaining([expect.stringContaining("trying again in 1 min"), expect.stringContaining("trying again in 5 min"), expect.stringContaining("trying again in 15 min"), expect.stringContaining("gave up after 3 retries")]));
    // The same event id every time, so Meta never counts a retry twice.
    expect(new Set(meta.calls.map((x) => x.body.data[0]!.event_id)).size).toBe(1);
  });

  it("treats a timeout like a server error (retried), and a later success is logged once", async () => {
    const wf = await flow("Slow", { type: "tag_added", tag: "slow" }, [metaStep(), after("after-slow")]);
    const c = await lead("slow@example.com", TRACKED);
    await tagged(c, "slow");
    const meta = fakeMeta((n) => (n === 1 ? "hang" : { status: 200, json: { events_received: 1, fbtrace_id: "late" } }));
    await runDueWorkflows(run, { fetch: meta.fetch, metaTimeoutMs: 50 });
    let log = await logOf(wf);
    expect(log[0]).toMatchObject({ status: "failed", httpStatus: null });
    expect(log[0]!.error).toContain("didn't answer");
    await makeDue(wf);
    await runDueWorkflows(run, { fetch: meta.fetch, metaTimeoutMs: 50 });
    log = await logOf(wf);
    expect(log.map((l) => l.status)).toEqual(["failed", "sent"]);
    expect(await tagsOf(c)).toContain("after-slow");
  });

  it("skips (and logs why) without enough customer information, when too old, or when the dataset is off; nothing is sent", async () => {
    const meta = fakeMeta();
    const wf = await flow("Skips", { type: "tag_added", tag: "skip" }, [metaStep(), after("after-skip")]);
    const noInfo = await lead(null, { fbc: TRACKED.fbc }, { firstName: "Nobody" });
    await tagged(noInfo, "skip");
    await runDueWorkflows(run, { fetch: meta.fetch });
    const old = await lead("old@example.com", TRACKED);
    await tagged(old, "skip");
    await t.admin.update(workflowEnrollments).set({ enrolledAt: new Date(Date.now() - 8 * 86_400_000) }).where(and(eq(workflowEnrollments.contactId, old), eq(workflowEnrollments.workflowId, wf)));
    await runDueWorkflows(run, { fetch: meta.fetch });
    await as((tx) => setMetaDatasetEnabled(tx, subAccountId, datasetId, false));
    const off = await lead("off@example.com", TRACKED);
    await tagged(off, "skip");
    await runDueWorkflows(run, { fetch: meta.fetch });
    await as((tx) => setMetaDatasetEnabled(tx, subAccountId, datasetId, true));

    expect(meta.calls).toHaveLength(0);
    const log = await logOf(wf);
    expect(log.map((l) => [l.status, l.contactId])).toEqual([["skipped", noInfo], ["skipped", old], ["skipped", off]]);
    expect(log[0]!.error).toContain("not enough customer information");
    expect(log[1]!.error).toContain("older than 7 days");
    expect(log[2]!.error).toBe("the dataset is turned off");
    for (const c of [noInfo, old, off]) expect(await tagsOf(c)).toContain("after-skip");
  });

  it("uses the form submission's event id (the browser's) and 'website' for a form trigger", async () => {
    const formId = await as((tx) => createForm(tx, scope(), "Enquiry"));
    const wf = await flow("Form lead", { type: "form_submitted", formId, formIds: [formId] }, [metaStep()]);
    const c = await lead("form@example.com", TRACKED);
    // The submission and the enrollment happen in one transaction (as submit_form does).
    await t.admin.transaction(async (tx) => {
      await tx.execute(sql`insert into public.form_submissions (agency_id, sub_account_id, form_id, contact_id, tracking) values (${agencyId}, ${subAccountId}, ${formId}, ${c}, ${JSON.stringify({ event_id: "evt-browser-0042", fbc: "fb.1.1764579600000.FormClick", ip_address: "198.51.100.7", user_agent: "Form UA" })}::jsonb)`);
      await tx.execute(sql`select app.enroll_contact(${subAccountId}::uuid, ${c}::uuid, 'form_submitted', ${formId}, null)`);
    });
    const meta = fakeMeta();
    await runDueWorkflows(run, { fetch: meta.fetch });
    const ev = meta.calls[0]!.body.data[0]!;
    expect(ev).toMatchObject({ event_id: "evt-browser-0042", action_source: "website" });
    // The submission's own tracking wins over the contact's latest.
    expect(ev.user_data).toMatchObject({ fbc: "fb.1.1764579600000.FormClick", client_ip_address: "198.51.100.7", client_user_agent: "Form UA", fbp: TRACKED.fbp });
    expect((await logOf(wf))[0]).toMatchObject({ eventId: "evt-browser-0042", actionSource: "website", status: "sent" });
  });

  it("sends a Purchase with the order id as event id, the amount paid and its currency", async () => {
    const wf = await flow("Buyers", { type: "order_paid", productId: null }, [metaStep({ event: "Purchase", value: "" })]).catch((e) => e as Error);
    // A Purchase needs a value in the step (merge fields allowed), so this one can't even be saved.
    expect(wf).toBeInstanceOf(Error);
    const wf2 = await flow("Buyers", { type: "order_paid", productId: null }, [metaStep({ event: "Purchase", value: "{{contact.order_total}}" })]);
    const c = await lead("buyer@example.com", TRACKED);
    const orderId = crypto.randomUUID();
    await t.admin.transaction(async (tx) => {
      await tx.execute(sql`insert into public.orders (id, agency_id, sub_account_id, product_name, contact_id, amount, currency, provider, provider_ref, status, paid_at, tracking)
        values (${orderId}, ${agencyId}, ${subAccountId}, 'Course', ${c}, 199900, 'INR', 'razorpay', ${`plink_${orderId.slice(0, 8)}`}, 'paid', now(), ${JSON.stringify({ fbc: "fb.1.1764579600000.Buy1" })}::jsonb)`);
      await tx.execute(sql`select app.enroll_contact(${subAccountId}::uuid, ${c}::uuid, 'order_paid', null, null)`);
    });
    const meta = fakeMeta();
    await runDueWorkflows(run, { fetch: meta.fetch });
    const ev = meta.calls[0]!.body.data[0]!;
    // The merge field is empty for this contact: the order's amount is used.
    expect(ev).toMatchObject({ event_name: "Purchase", event_id: orderId, action_source: "website", custom_data: { value: 1999, currency: "INR", order_id: orderId } });
    expect(ev.user_data.fbc).toBe("fb.1.1764579600000.Buy1");
    expect((await logOf(wf2))[0]).toMatchObject({ status: "sent", eventId: orderId });
  });

  it("needs a dataset to turn on: the step's, or the funnel's when the workflow belongs to one", async () => {
    const wf = await as((tx) => createWorkflow(tx, scope(), "Funnel default"));
    // Saving is allowed, but says straight away what "Turn on" will refuse.
    const saved = await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "Funnel default", trigger: { type: "tag_added", tag: "fun" }, steps: [metaStep({ datasetId: "" })] }));
    expect(saved.warning).toContain("isn't part of a funnel");
    await expect(as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"))).rejects.toThrow("isn't part of a funnel");
    await expect(as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "x", trigger: { type: "tag_added", tag: "fun" }, steps: [metaStep({ datasetId: crypto.randomUUID() })] }))).rejects.toThrow("doesn't exist any more");

    const f = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "free_webinar", name: "June class", settings: { eventStart: new Date(Date.now() + 5 * 86_400_000).toISOString() } }));
    await t.admin.execute(sql`update public.funnels set assets = jsonb_set(assets, '{workflowIds}', coalesce(assets -> 'workflowIds', '[]'::jsonb) || to_jsonb(${wf}::text)) where id = ${f.id}`);
    await expect(as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"))).rejects.toThrow("has no Meta dataset");
    const funnelDs = await as((tx) => saveMetaDataset(tx, scope(), { name: "Funnel pixel", pixelId: "444444444444", token: TOKEN }));
    await as((tx) => saveFunnelTracking(tx, subAccountId, f.id, { metaDatasetId: funnelDs }));
    expect((await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "Funnel default", trigger: { type: "tag_added", tag: "fun" }, steps: [metaStep({ datasetId: "" })] }))).warning).toBeNull();
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));

    const c = await lead("fun@example.com", TRACKED);
    await tagged(c, "fun");
    const meta = fakeMeta();
    await runDueWorkflows(run, { fetch: meta.fetch });
    expect(meta.calls[0]!.url).toContain("/444444444444/events");
    expect(meta.calls[0]!.body.test_event_code).toBeUndefined();
    expect((await logOf(wf))[0]).toMatchObject({ datasetId: funnelDs, status: "sent", test: false });
  });

  it("keeps 90 days of log", async () => {
    const [{ id: oldId }] = await t.admin
      .insert(metaEventLog)
      .values({ agencyId, subAccountId, datasetId, source: "workflow", eventName: "Lead", status: "sent", createdAt: new Date(Date.now() - 91 * 86_400_000) })
      .returning({ id: metaEventLog.id }) as [{ id: string }];
    const before = (await t.admin.select({ id: metaEventLog.id }).from(metaEventLog)).length;
    expect(await pruneMetaEventLog(run)).toBe(1);
    const rows = await t.admin.select({ id: metaEventLog.id }).from(metaEventLog);
    expect(rows).toHaveLength(before - 1);
    expect(rows.map((r) => r.id)).not.toContain(oldId);
  });
});
