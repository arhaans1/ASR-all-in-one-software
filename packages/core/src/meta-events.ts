import { metaEventLog, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { buildCapiEvent, type CapiIdentity, isTokenRejected, sendCapiEvent, workflowEventId } from "./meta-capi";
import { visitorIdentity } from "./meta-browser";
import { getMetaDatasetSecret } from "./meta-datasets";
import { isValidMetaEventName, type MetaActionSource } from "./meta-event-schema";
import { isValidEventId } from "./tracking";
import { META_SOURCE } from "./tracking-fields";
import { metaActionSource, type SimpleStep } from "./workflow-schema";
import { descNullsLast } from "./sql-order";

/**
 * The "Send Meta event" workflow step (docs/FUNNELS.md "Meta events") and the delivery log.
 * Every attempt is logged without hashes, payloads or the token.
 */

type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type MetaStep = Extract<SimpleStep, { type: "meta_event" }>;

export type MetaLogRow = {
  subAccountId: string;
  datasetId: string | null;
  source: "workflow" | "auto" | "browser_relay";
  workflowId?: string | null;
  stepId?: string | null;
  contactId?: string | null;
  enrollmentId?: string | null;
  eventName: string;
  eventId?: string | null;
  actionSource?: string | null;
  status: "sent" | "failed" | "skipped";
  test?: boolean;
  httpStatus?: number | null;
  eventsReceived?: number | null;
  fbtraceId?: string | null;
  error?: string | null;
  /** Meta's error code on a failed send (190: token rejected). */
  errorCode?: number | null;
  /** Meta's warnings / messages from its reply. */
  messages?: string[];
  matchKeys?: string[];
};

/** Writes one log line (server only). */
export async function recordMetaEvent(tx: UserTx, row: MetaLogRow) {
  const p = {
    sub_account_id: row.subAccountId,
    dataset_id: row.datasetId,
    source: row.source,
    workflow_id: row.workflowId ?? null,
    step_id: row.stepId ?? null,
    contact_id: row.contactId ?? null,
    enrollment_id: row.enrollmentId ?? null,
    event_name: row.eventName,
    event_id: row.eventId ?? null,
    action_source: row.actionSource ?? null,
    status: row.status,
    test: row.test ?? false,
    http_status: row.httpStatus ?? null,
    events_received: row.eventsReceived ?? null,
    fbtrace_id: row.fbtraceId ?? null,
    error: row.error ? row.error.slice(0, 500) : null,
    match_keys: row.matchKeys ?? [],
    error_code: row.errorCode ?? null,
    messages: (row.messages ?? []).slice(0, 10).map((m) => m.slice(0, 300)),
  };
  await tx.execute(sql`select app.record_meta_event(${JSON.stringify(p)}::jsonb)`);
}

export type MetaEventLogEntry = {
  id: string;
  datasetId: string | null;
  workflowId: string | null;
  contactId: string | null;
  source: string;
  eventName: string;
  eventId: string | null;
  actionSource: string | null;
  status: "sent" | "failed" | "skipped";
  test: boolean;
  httpStatus: number | null;
  eventsReceived: number | null;
  fbtraceId: string | null;
  error: string | null;
  errorCode: number | null;
  messages: string[];
  matchKeys: string[];
  createdAt: Date;
};

/** Whether the contact came from a Facebook / Instagram ad (their first or latest visit's source, or Meta's site source). */
export function cameFromMetaAd(customFields: Record<string, unknown> | null | undefined): boolean {
  const cf = customFields ?? {};
  const s = (k: string) => (typeof cf[k] === "string" ? (cf[k] as string) : "");
  return META_SOURCE.test(s("first_utm_source")) || META_SOURCE.test(s("utm_source")) || /^(fb|ig|msg|an)$/i.test(s("first_site_source_name") || s("site_source_name"));
}

/** The note a sent event keeps (and the server logs) when it went without fbc for a contact who came from a Meta ad. */
export function missingAdClickNote(customFields: Record<string, unknown> | null | undefined, matchKeys: string[]): string | null {
  return !matchKeys.includes("fbc") && cameFromMetaAd(customFields)
    ? "Sent without fbc, but this contact came from a Facebook / Instagram ad: the ad click id (fbclid or the _fbc cookie) didn't reach this event."
    : null;
}

/**
 * Event match quality hints from the keys an event carried (the contact's Meta events): what's missing and how to add it.
 * Meta scores matching on these; email, phone, fbc and fbp matter most.
 */
export function metaMatchHints(matchKeys: string[], opts: { fromMetaAd?: boolean } = {}): string[] {
  const has = (k: string) => matchKeys.includes(k);
  const out: string[] = [];
  if (!has("fbc")) out.push(opts.fromMetaAd ? "No fbc although they came from a Meta ad: keep fbclid on the ad's link (Meta adds it) and send them to a page with the tracker." : "No fbc (Meta's ad click id): only events after an ad click carry it.");
  if (!has("fbp")) out.push("No fbp: the page they visited had no Meta Pixel (connect a dataset on the funnel or site's Tracking tab).");
  if (!has("em") && !has("ph")) out.push("No email or phone: Meta matches best on these.");
  else if (!has("em") || !has("ph")) out.push(`No ${has("em") ? "phone" : "email"}: ask for both on the form.`);
  if (!has("fn") || !has("ln")) out.push("Ask for the full name (first and last) to match better.");
  if (!has("ct") && !has("st") && !has("zp")) out.push("No city, state or PIN code: add those questions to the form (custom fields city, state, pincode).");
  if (!has("external_id")) out.push("No contact id (external_id): the event wasn't tied to a contact.");
  if (!has("client_ip_address") || !has("client_user_agent")) out.push("No IP address or browser: the visit's details weren't captured.");
  return out;
}

/** Recent log lines for a dataset or a contact (admins; RLS). */
export async function listMetaEventLog(tx: UserTx, subAccountId: string, filter: { datasetId?: string; contactId?: string; limit?: number } = {}): Promise<MetaEventLogEntry[]> {
  const where = [eq(metaEventLog.subAccountId, subAccountId)];
  if (filter.datasetId) where.push(eq(metaEventLog.datasetId, filter.datasetId));
  if (filter.contactId) where.push(eq(metaEventLog.contactId, filter.contactId));
  const rows = await tx
    .select()
    .from(metaEventLog)
    .where(and(...where))
    .orderBy(descNullsLast(metaEventLog.createdAt))
    .limit(Math.min(Math.max(filter.limit ?? 25, 1), 100));
  return rows.map((r) => ({
    id: r.id,
    datasetId: r.datasetId,
    workflowId: r.workflowId,
    contactId: r.contactId,
    source: r.source,
    eventName: r.eventName,
    eventId: r.eventId,
    actionSource: r.actionSource,
    status: r.status as MetaEventLogEntry["status"],
    test: r.test,
    httpStatus: r.httpStatus,
    eventsReceived: r.eventsReceived,
    fbtraceId: r.fbtraceId,
    error: r.error,
    errorCode: r.errorCode,
    messages: r.messages,
    matchKeys: r.matchKeys,
    createdAt: r.createdAt,
  }));
}

/** When each dataset last had an event accepted by Meta (any source), for "last event received". Admins; RLS. */
export async function metaDatasetLastEvents(tx: UserTx, subAccountId: string): Promise<Record<string, Date>> {
  const rows = await tx
    .select({ datasetId: metaEventLog.datasetId, at: sql<string>`max(${metaEventLog.createdAt})` })
    .from(metaEventLog)
    .where(and(eq(metaEventLog.subAccountId, subAccountId), eq(metaEventLog.status, "sent")))
    .groupBy(metaEventLog.datasetId);
  const out: Record<string, Date> = {};
  for (const r of rows) if (r.datasetId && r.at) out[r.datasetId] = new Date(r.at);
  return out;
}

/** Keeps 90 days of log (tick job). */
export async function pruneMetaEventLog(run: Runner, limit = 2000) {
  const [r] = await run((tx) => tx.execute<{ n: number }>(sql`select app.meta_event_log_prune(${limit}) as n`));
  return r?.n ?? 0;
}

// ── The workflow step ───────────────────────────────────────────────────────────────────────

/** The record an event is about (form submission, order, booking…), with the visitor's tracking snapshot. */
export type MetaRecord = {
  kind: "submission" | "site_form" | "order" | "appointment" | "webinar_registration" | "subscription";
  id: string;
  at: string | null;
  event_id?: string | null;
  amount?: number;
  currency?: string;
  status?: string;
  tracking?: Record<string, string> | null;
};
type MetaContact = { email: string | null; phone: string | null; first_name: string | null; last_name: string | null; custom_fields: Record<string, unknown> | null };

type Context = {
  enrollment_id: string;
  workflow_id: string;
  contact_id: string;
  sub_account_id: string;
  trigger_type: string;
  trigger_at: string;
  dataset_id: string | null;
  dataset_from: "step" | "funnel" | "none";
  contact: MetaContact | null;
  record: MetaRecord | null;
  failures: number;
  sent: boolean;
};

/** A rejected token (expired, revoked, wrong dataset) shows in the server log too, not only in the event log and Tracking health. */
function warnRejectedToken(datasetId: string, res: { ok: false; status: number; code: number | null }) {
  if (isTokenRejected(res)) console.error("meta conversions api token rejected", { datasetId, status: res.status, code: res.code });
}

/** Retries after a server error, rate limit or timeout: 3 more tries, 1, 5 and 15 minutes later. */
export const META_RETRY_MINUTES = [1, 5, 15] as const;

export type MetaStepDeps = { fetch?: typeof fetch; now?: () => Date; timeoutMs?: number; env?: Record<string, string | undefined> };
export type MetaStepResult = { kind: "step" | "skipped" | "send_failed"; detail: string; retryAt?: Date };

const str = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const first = (...vals: unknown[]) => vals.map(str).find(Boolean) ?? "";

/** A number from text like "₹1,999.00" or "1999" (null when there's none). */
export function parseMetaValue(text: string): number | null {
  const t = text.replace(/[,\s]/g, "");
  const m = /(-?)(\d+(?:\.\d+)?)/.exec(t);
  if (!m || m[1]) return null;
  const n = Number(m[2]);
  return Number.isFinite(n) ? n : null;
}

/** The visitor ids for an event: the record's own snapshot first (the visit that converted), then the contact's latest tracking. */
function trackingIdentity(contact: MetaContact | null, record: MetaRecord | null, at: string) {
  const cf = (contact?.custom_fields ?? {}) as Record<string, unknown>;
  const snap = record?.tracking ?? {};
  const t = (k: string) => first(snap[k], cf[k]);
  const seen = Date.parse(record?.at ?? at);
  return { fbc: t("fbc"), fbp: t("fbp"), fbclid: t("fbclid"), fbclidSeenMs: Number.isFinite(seen) ? seen : null, ip: t("ip_address"), userAgent: t("user_agent") };
}

const VISITOR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * external_id: the contact id (the Pixel's advanced matching sends the same one once the person is known), and the
 * browser's visitor id (_asr_vid), so an anonymous visitor's PageViews and their later Lead are one person to Meta.
 */
export function metaExternalIds(contactId: string | null | undefined, visitorId: unknown): string[] {
  const out: string[] = [];
  if (contactId) out.push(contactId);
  if (typeof visitorId === "string" && VISITOR_ID.test(visitorId) && visitorId.toLowerCase() !== contactId?.toLowerCase()) out.push(visitorId.toLowerCase());
  return out;
}

/** Automatic customer information: the contact's details (the contact id as external id) and the visitor ids. */
export function autoIdentity(contact: MetaContact | null, contactId: string | null, record: MetaRecord | null, at: string): CapiIdentity {
  const cf = (contact?.custom_fields ?? {}) as Record<string, unknown>;
  return {
    email: contact?.email ?? null,
    phone: contact?.phone ?? null,
    firstName: contact?.first_name ?? null,
    lastName: contact?.last_name ?? null,
    // Custom fields by their usual keys (contacts have no address columns); the country falls back to the phone's.
    city: first(cf.city, cf.town, cf.city_name, cf.district),
    state: first(cf.state, cf.state_name, cf.region, cf.province),
    zip: first(cf.zip, cf.pincode, cf.pin_code, cf.pin, cf.postal_code, cf.postcode, cf.zip_code),
    country: first(cf.country, cf.country_code, cf.country_name),
    externalId: metaExternalIds(contactId, record?.tracking?.visitor_id),
    ...trackingIdentity(contact, record, at),
  };
}

/** Where the event happened: the record's page, else the contact's latest. */
function sourceUrl(contact: MetaContact | null, record: MetaRecord | null): string | null {
  const tracking = record?.tracking ?? {};
  const cf = (contact?.custom_fields ?? {}) as Record<string, unknown>;
  return first(tracking.event_source_url, tracking.landing_page_url, cf.event_source_url, cf.landing_page_url) || null;
}

/** Customer information for the event: automatic (contact + tracking) or the step's own mapping. */
function identityFor(step: MetaStep, ctx: Context, render: (t: string) => string): CapiIdentity {
  const tracking = trackingIdentity(ctx.contact, ctx.record, ctx.trigger_at);
  if (step.identity === "custom") {
    const m = (k: keyof MetaStep["mapping"]) => (step.mapping[k] ? render(step.mapping[k]!).trim() : "");
    return {
      email: m("em"),
      phone: m("ph"),
      firstName: m("fn"),
      lastName: m("ln"),
      city: m("ct"),
      state: m("st"),
      zip: m("zp"),
      country: m("country"),
      externalId: m("external_id"),
      fbc: m("fbc"),
      fbp: m("fbp"),
      fbclid: m("fbclid"),
      fbclidSeenMs: tracking.fbclidSeenMs,
      ip: tracking.ip,
      userAgent: tracking.userAgent,
    };
  }
  return autoIdentity(ctx.contact, ctx.contact_id, ctx.record, ctx.trigger_at);
}

/**
 * The event id a record stands for, the same for the browser Pixel, the automatic event and a
 * workflow step on the same trigger (so Meta, and our own check, count it once): a form
 * submission's or booking's / webinar registration's browser event id, an order's id, trial:<id>
 * for a trial; else a stable id made from the record.
 */
export function recordEventId(r: MetaRecord | null, hint: { trial?: boolean } = {}): string | null {
  if (!r) return null;
  if (r.kind === "order") return r.id;
  if (r.kind === "subscription") return `${hint.trial ? "trial" : "sub"}:${r.id}`;
  const browser = r.kind === "submission" ? r.event_id : r.tracking?.event_id;
  if (isValidEventId(browser)) return browser!;
  if (r.kind === "submission") return `form:${r.id}`;
  if (r.kind === "appointment") return `appt:${r.id}`;
  if (r.kind === "webinar_registration") return `reg:${r.id}`;
  return `site:${r.id}`;
}

/** Whether this dataset already got this event (same name and id) and from where: workflow | auto | browser_relay. */
export async function metaEventAlreadySent(run: Runner, datasetId: string, eventName: string, eventId: string): Promise<string | null> {
  const [r] = await run((tx) => tx.execute<{ s: string | null }>(sql`select app.meta_event_sent(${datasetId}::uuid, ${eventName}, ${eventId}) as s`));
  return r?.s ?? null;
}

const SENT_BY: Record<string, string> = { auto: "automatically", workflow: "by an automation", browser_relay: "from the page" };

/** The event id: the submission's (so it matches the browser Pixel's), the order id, or the run's own. */
function eventIdFor(step: MetaStep, ctx: Context): string {
  const fallback = workflowEventId({ workflowId: ctx.workflow_id, stepId: step.id, contactId: ctx.contact_id, enrollmentId: ctx.enrollment_id });
  if (step.eventIdFrom === "workflow") return fallback;
  if (ctx.trigger_type === "website_form_submitted") {
    const id = (ctx.contact?.custom_fields ?? {}).event_id;
    if (isValidEventId(id)) return id;
  }
  return recordEventId(ctx.record, { trial: ctx.trigger_type === "subscription_trial_started" }) ?? fallback;
}

/**
 * Runs one "Send Meta event" step for an enrollment: skips (no dataset, turned off, no token, older
 * than 7 days, not enough customer information), sends, logs, and asks the runner to come back for
 * a retry after a server error, rate limit or timeout.
 */
export async function runMetaEventStep(run: Runner, enrollmentId: string, step: MetaStep, render: (t: string) => string, deps: MetaStepDeps = {}): Promise<MetaStepResult> {
  const label = `Meta event: ${step.event}`;
  const now = deps.now?.() ?? new Date();
  const [row] = await run((tx) => tx.execute<{ c: Context | null }>(sql`select app.workflow_meta_context(${enrollmentId}::uuid, ${step.id}, ${step.datasetId}) as c`));
  const ctx = row?.c;
  if (!ctx) return { kind: "skipped", detail: `${label}: run not found` };
  if (ctx.sent) return { kind: "step", detail: `${label}: already sent` };
  const base = { subAccountId: ctx.sub_account_id, source: "workflow" as const, workflowId: ctx.workflow_id, stepId: step.id, contactId: ctx.contact_id, enrollmentId: ctx.enrollment_id, eventName: step.event };
  const actionSource: MetaActionSource = metaActionSource(step, ctx.trigger_type);
  const skip = async (reason: string, datasetId: string | null, extra: Partial<MetaLogRow> = {}): Promise<MetaStepResult> => {
    await run((tx) => recordMetaEvent(tx, { ...base, datasetId, actionSource, status: "skipped", error: reason, ...extra }));
    return { kind: "skipped", detail: `${label}: skipped, ${reason}` };
  };

  if (!ctx.dataset_id) return skip(step.datasetId ? "the dataset was removed" : "no Meta dataset (choose one in the step or on the funnel's Tracking tab)", null);
  const ds = await run((tx) => getMetaDatasetSecret(tx, ctx.dataset_id!)).catch(() => null);
  if (!ds || ds.subAccountId !== ctx.sub_account_id) return skip("the dataset was removed", null);
  if (!ds.enabled) return skip("the dataset is turned off", ds.id);
  if (!ds.token) return skip("the dataset has no Conversions API token", ds.id);
  const test = Boolean(ds.testEventCode);

  const order = ctx.record?.kind === "order" ? ctx.record : null;
  const rendered = step.value ? render(step.value) : "";
  let value = rendered ? parseMetaValue(rendered) : null;
  let currency = step.currency;
  if (!rendered && order && typeof order.amount === "number") {
    value = order.amount / 100;
    currency = order.currency ?? currency;
  }
  const custom = Object.fromEntries(step.customData.filter((r) => r.key).map((r) => [r.key, render(r.value)]));
  const eventId = eventIdFor(step, ctx);
  // The same event (name + id) already went out (an automatic event, another step): don't send it twice.
  const already = await metaEventAlreadySent(run, ds.id, step.event, eventId).catch(() => null);
  if (already) return skip(`already sent ${SENT_BY[already] ?? already} with the same event id (Meta would count it once)`, ds.id, { eventId, test });
  const built = buildCapiEvent({
    eventName: step.event,
    eventTime: new Date(ctx.trigger_at),
    now,
    actionSource,
    eventId,
    eventSourceUrl: sourceUrl(ctx.contact, ctx.record),
    identity: identityFor(step, ctx, render),
    value,
    currency,
    orderId: order?.id ?? null,
    customData: custom,
  });
  if (!built.ok) {
    if (built.status === "skipped") return skip(built.reason, ds.id, { eventId, test });
    await run((tx) => recordMetaEvent(tx, { ...base, datasetId: ds.id, actionSource, eventId, status: "failed", test, error: built.reason }));
    return { kind: "send_failed", detail: `${label}: ${built.reason}` };
  }

  const res = await sendCapiEvent({ pixelId: ds.pixelId, token: ds.token, event: built.event, testEventCode: ds.testEventCode }, { fetch: deps.fetch, timeoutMs: deps.timeoutMs, env: deps.env });
  const common = { ...base, datasetId: ds.id, actionSource, eventId, test, matchKeys: built.matchKeys, httpStatus: res.status || null, fbtraceId: res.fbtraceId, messages: res.messages ?? [] };
  const mode = test ? " (test mode)" : "";
  if (res.ok) {
    const note = missingAdClickNote(ctx.contact?.custom_fields, built.matchKeys);
    if (note) console.warn("meta event without fbc", { eventId, contactId: ctx.contact_id });
    await run((tx) => recordMetaEvent(tx, { ...common, status: "sent", eventsReceived: res.eventsReceived, ...(note ? { error: note } : {}) }));
    return { kind: "step", detail: `${label}: sent${mode}, matched on ${built.matchKeys.join(", ")}` };
  }
  const again = res.retryable && ctx.failures < META_RETRY_MINUTES.length;
  warnRejectedToken(ds.id, res);
  await run((tx) => recordMetaEvent(tx, { ...common, status: "failed", errorCode: res.code, error: again ? `${res.error} (trying again)` : res.error }));
  if (again) {
    const retryAt = new Date(now.getTime() + META_RETRY_MINUTES[ctx.failures]! * 60_000);
    return { kind: "send_failed", detail: `${label}: ${res.error}, trying again in ${META_RETRY_MINUTES[ctx.failures]} min`, retryAt };
  }
  return { kind: "send_failed", detail: `${label}: ${res.error}${res.retryable ? " (gave up after 3 retries)" : ""}` };
}

/** The funnel a workflow belongs to and its Meta dataset (for the builder's default). RLS: needs the funnels module. */
export async function workflowFunnelDataset(tx: UserTx, subAccountId: string, workflowId: string): Promise<{ funnelName: string; datasetId: string | null } | null> {
  const [f] = await tx
    .execute<{ name: string; ds: string | null }>(
      sql`select f.name, f.settings ->> 'metaDatasetId' as ds from public.funnels f where f.sub_account_id = ${subAccountId} and (f.assets -> 'workflowIds') ? ${workflowId} order by f.created_at limit 1`,
    )
    .catch(() => []);
  return f ? { funnelName: f.name, datasetId: f.ds && /^[0-9a-f-]{36}$/i.test(f.ds) ? f.ds : null } : null;
}

// ── Automatic events (T7) ───────────────────────────────────────────────────────────────────

type AutoContext = {
  id: string;
  sub_account_id: string;
  dataset_id: string | null;
  kind: string;
  event_name: string;
  record_type: string;
  record_id: string;
  contact_id: string | null;
  event_id: string | null;
  event_time: string;
  attempts: number;
  /** The funnel's name when the form, calendar or webinar is in one, else its own name (content_name). */
  content_name?: string | null;
  contact: MetaContact | null;
  record: MetaRecord | null;
};

/** custom_data for an automatic event: content_name on Lead, Schedule and CompleteRegistration (the funnel or form / calendar name). */
export function autoEventCustomData(ctx: { kind: string; content_name?: string | null }): Record<string, string> | undefined {
  const name = typeof ctx.content_name === "string" ? ctx.content_name.trim().slice(0, 200) : "";
  return name && (ctx.kind === "lead" || ctx.kind === "schedule" || ctx.kind === "registration") ? { content_name: name } : undefined;
}

export type MetaAutoResult = { claimed: number; sent: number; skipped: number; failed: number; retrying: number };

/**
 * Sends the automatic events that are due (tick job): Lead, Schedule, Purchase, Subscribe /
 * StartTrial and CompleteRegistration, queued by the database when they happened. Skips an event a
 * workflow step (or the page) already sent with the same name and id, logs every attempt, and tries
 * again after a server error, rate limit or timeout (1, 5 and 15 minutes later).
 */
export async function runMetaAutoEvents(run: Runner, deps: MetaStepDeps & { limit?: number } = {}): Promise<MetaAutoResult> {
  const [row] = await run((tx) => tx.execute<{ c: AutoContext[] | null }>(sql`select app.meta_auto_claim(${deps.limit ?? 25}) as c`));
  const items = (row?.c ?? []).filter(Boolean);
  const out: MetaAutoResult = { claimed: items.length, sent: 0, skipped: 0, failed: 0, retrying: 0 };
  for (const ctx of items) {
    const r = await sendAutoEvent(run, ctx, deps).catch((error) => {
      console.error("meta auto event failed", (error as Error).message);
      return "failed" as const;
    });
    out[r] += 1;
  }
  return out;
}

async function sendAutoEvent(run: Runner, ctx: AutoContext, deps: MetaStepDeps): Promise<"sent" | "skipped" | "failed" | "retrying"> {
  const now = deps.now?.() ?? new Date();
  const finish = (retryAt: Date | null) => run((tx) => tx.execute(sql`select app.meta_auto_finish(${ctx.id}::uuid, ${retryAt ? retryAt.toISOString() : null}::timestamptz)`));
  const base = { subAccountId: ctx.sub_account_id, source: "auto" as const, contactId: ctx.contact_id, eventName: ctx.event_name, actionSource: "website" as const };
  const skip = async (reason: string, datasetId: string | null, extra: Partial<MetaLogRow> = {}) => {
    await run((tx) => recordMetaEvent(tx, { ...base, datasetId, status: "skipped", error: reason, ...extra }));
    await finish(null);
    return "skipped" as const;
  };

  if (!ctx.dataset_id) return skip("the dataset was removed", null);
  const ds = await run((tx) => getMetaDatasetSecret(tx, ctx.dataset_id!)).catch(() => null);
  if (!ds || ds.subAccountId !== ctx.sub_account_id) return skip("the dataset was removed", null);
  if (!ds.enabled) return skip("the dataset is turned off", ds.id);
  if (!ds.token) return skip("the dataset has no Conversions API token", ds.id);
  const test = Boolean(ds.testEventCode);
  if (!ctx.record) return skip(`the ${ctx.record_type.replace("_", " ")} no longer exists`, ds.id, { test });

  const eventId = ctx.event_id || recordEventId(ctx.record, { trial: ctx.event_name === "StartTrial" }) || `${ctx.record_type}:${ctx.record_id}`;
  const already = await metaEventAlreadySent(run, ds.id, ctx.event_name, eventId).catch(() => null);
  if (already) return skip(`already sent ${SENT_BY[already] ?? already} with the same event id (Meta would count it once)`, ds.id, { eventId, test });

  const paid = ctx.record.kind === "order" || ctx.record.kind === "subscription";
  const amount = paid && typeof ctx.record.amount === "number" ? ctx.record.amount / 100 : null;
  const built = buildCapiEvent({
    eventName: ctx.event_name,
    eventTime: new Date(ctx.record.at ?? ctx.event_time),
    now,
    actionSource: "website",
    eventId,
    eventSourceUrl: sourceUrl(ctx.contact, ctx.record),
    identity: autoIdentity(ctx.contact, ctx.contact_id, ctx.record, ctx.event_time),
    value: amount,
    currency: paid ? (ctx.record.currency ?? null) : null,
    orderId: ctx.record.kind === "order" ? ctx.record.id : null,
    customData: autoEventCustomData(ctx),
  });
  if (!built.ok) {
    if (built.status === "skipped") return skip(built.reason, ds.id, { eventId, test });
    await run((tx) => recordMetaEvent(tx, { ...base, datasetId: ds.id, eventId, status: "failed", test, error: built.reason }));
    await finish(null);
    return "failed";
  }

  const res = await sendCapiEvent({ pixelId: ds.pixelId, token: ds.token, event: built.event, testEventCode: ds.testEventCode }, { fetch: deps.fetch, timeoutMs: deps.timeoutMs, env: deps.env });
  const common = { ...base, datasetId: ds.id, eventId, test, matchKeys: built.matchKeys, httpStatus: res.status || null, fbtraceId: res.fbtraceId, messages: res.messages ?? [] };
  if (res.ok) {
    const note = missingAdClickNote(ctx.contact?.custom_fields, built.matchKeys);
    if (note) console.warn("meta event without fbc", { eventId, contactId: ctx.contact_id });
    await run((tx) => recordMetaEvent(tx, { ...common, status: "sent", eventsReceived: res.eventsReceived, ...(note ? { error: note } : {}) }));
    await finish(null);
    return "sent";
  }
  const failures = Math.max(ctx.attempts - 1, 0);
  const again = res.retryable && failures < META_RETRY_MINUTES.length;
  warnRejectedToken(ds.id, res);
  await run((tx) => recordMetaEvent(tx, { ...common, status: "failed", errorCode: res.code, error: again ? `${res.error} (trying again)` : `${res.error}${res.retryable ? " (gave up after 3 retries)" : ""}` }));
  if (again) {
    await finish(new Date(now.getTime() + META_RETRY_MINUTES[failures]! * 60_000));
    return "retrying";
  }
  await finish(null);
  return "failed";
}

// ── Browser events relayed from pages (window.asrTracking.event) ─────────────────────────────

export type RelayInput = {
  /** The published page, from the server-signed page token (never a dataset id from the browser). */
  pageId: string;
  eventName: string;
  data?: unknown;
  eventId: string;
  /** The visitor's tracking (cookies, IP and browser from the request headers). */
  tracking: Record<string, string | undefined>;
  /** The browser's signed visitor key from an earlier form (meta-browser.ts): the event then carries that contact. */
  visitorKey?: unknown;
  /** When the browser fired it (ms); used when it's within the last 10 minutes, else now. */
  firedAtMs?: unknown;
};
export type RelayResult = { ok: boolean; status: "sent" | "skipped" | "failed" | "ignored"; reason?: string };

const DATA_KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

/** A page event's details, cleaned: at most 20 keys, text / numbers / yes-no only, 500 characters each; value and currency apart. */
export function cleanRelayData(raw: unknown): { custom: Record<string, string>; value: number | null; currency: string | null } {
  const custom: Record<string, string> = {};
  let value: number | null = null;
  let currency: string | null = null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { custom, value, currency };
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 40)) {
    if (k === "value") {
      const n = typeof v === "number" ? v : typeof v === "string" ? parseMetaValue(v) : null;
      if (n !== null && Number.isFinite(n) && n >= 0) value = n;
      continue;
    }
    if (k === "currency") {
      if (typeof v === "string" && /^[A-Za-z]{3}$/.test(v.trim())) currency = v.trim().toUpperCase();
      continue;
    }
    if (!DATA_KEY.test(k) || Object.keys(custom).length >= 20) continue;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      const s = String(v).trim().slice(0, 500);
      if (s) custom[k] = s;
    }
  }
  return { custom, value, currency };
}

/**
 * Sends a page's browser event (window.asrTracking.event) through the Conversions API with the same
 * event id the Pixel used, so Meta counts it once. The dataset comes from the page (its funnel's, else
 * the site's). Pages without a dataset are ignored quietly; each send is logged (source browser_relay).
 */
/** When a relayed event happened: the browser's time when it's within the last 10 minutes (a queued or slow beacon), else now. */
export function relayEventTime(firedAtMs: unknown, now: Date): Date {
  const ms = typeof firedAtMs === "number" ? firedAtMs : typeof firedAtMs === "string" && /^\d{13}$/.test(firedAtMs) ? Number(firedAtMs) : NaN;
  return Number.isFinite(ms) && ms <= now.getTime() + 60_000 && ms >= now.getTime() - 600_000 ? new Date(Math.min(ms, now.getTime())) : now;
}

export async function relayBrowserEvent(run: Runner, input: RelayInput, deps: MetaStepDeps = {}): Promise<RelayResult> {
  const now = deps.now?.() ?? new Date();
  if (!isValidMetaEventName(input.eventName)) return { ok: false, status: "ignored", reason: "invalid event name" };
  if (!isValidEventId(input.eventId)) return { ok: false, status: "ignored", reason: "invalid event id" };
  const [row] = await run((tx) => tx.execute<{ t: { page_id: string; sub_account_id: string; dataset_id: string | null } | null }>(sql`select app.meta_relay_target(${input.pageId}::uuid) as t`));
  const target = row?.t;
  if (!target?.dataset_id) return { ok: false, status: "ignored", reason: "no dataset for this page" };
  const ds = await run((tx) => getMetaDatasetSecret(tx, target.dataset_id!)).catch(() => null);
  if (!ds || ds.subAccountId !== target.sub_account_id || !ds.enabled || !ds.token) return { ok: false, status: "ignored", reason: "dataset unavailable" };
  const test = Boolean(ds.testEventCode);
  const base = { subAccountId: target.sub_account_id, datasetId: ds.id, source: "browser_relay" as const, eventName: input.eventName, eventId: input.eventId, actionSource: "website" as const, test };
  if (await metaEventAlreadySent(run, ds.id, input.eventName, input.eventId).catch(() => null)) return { ok: true, status: "skipped", reason: "already sent" };

  const t = input.tracking;
  const { custom, value, currency } = cleanRelayData(input.data);
  // A visitor who sent a form earlier carries their key: the event is about that contact (email, phone, name, contact id).
  const person = input.visitorKey ? await visitorIdentity(run, input.visitorKey, target.sub_account_id) : null;
  const fired = relayEventTime(input.firedAtMs, now);
  const built = buildCapiEvent({
    eventName: input.eventName,
    eventTime: fired,
    now,
    actionSource: "website",
    eventId: input.eventId,
    eventSourceUrl: t.event_source_url ?? null,
    identity: {
      ...(person ?? {}),
      externalId: metaExternalIds(typeof person?.externalId === "string" ? person.externalId : null, t.visitor_id),
      fbc: t.fbc,
      fbp: t.fbp,
      fbclid: t.fbclid,
      fbclidSeenMs: null,
      ip: t.ip_address,
      userAgent: t.user_agent,
    },
    value,
    currency,
    customData: custom,
  });
  if (!built.ok) {
    await run((tx) => recordMetaEvent(tx, { ...base, status: built.status, error: built.reason }));
    return { ok: false, status: built.status, reason: built.reason };
  }
  const send = () => sendCapiEvent({ pixelId: ds.pixelId, token: ds.token!, event: built.event, testEventCode: ds.testEventCode }, { fetch: deps.fetch, timeoutMs: deps.timeoutMs ?? 5_000, env: deps.env });
  let res = await send();
  // A page event has no queue to come back to: one more try right away after a server error, rate limit or timeout.
  if (!res.ok && res.retryable) res = await send();
  if (!res.ok) warnRejectedToken(ds.id, res);
  await run((tx) =>
    recordMetaEvent(tx, {
      ...base,
      matchKeys: built.matchKeys,
      httpStatus: res.status || null,
      fbtraceId: res.fbtraceId,
      messages: res.messages ?? [],
      ...(res.ok ? { status: "sent", eventsReceived: res.eventsReceived } : { status: "failed", errorCode: res.code, error: res.error }),
    }),
  );
  return res.ok ? { ok: true, status: "sent" } : { ok: false, status: "failed", reason: res.error };
}
