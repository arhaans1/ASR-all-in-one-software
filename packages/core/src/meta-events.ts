import { metaEventLog, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { buildCapiEvent, type CapiIdentity, sendCapiEvent, workflowEventId } from "./meta-capi";
import { getMetaDatasetSecret } from "./meta-datasets";
import type { MetaActionSource } from "./meta-event-schema";
import { isValidEventId } from "./tracking";
import { metaActionSource, type SimpleStep } from "./workflow-schema";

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
  matchKeys: string[];
  createdAt: Date;
};

/** Recent log lines for a dataset or a contact (admins; RLS). */
export async function listMetaEventLog(tx: UserTx, subAccountId: string, filter: { datasetId?: string; contactId?: string; limit?: number } = {}): Promise<MetaEventLogEntry[]> {
  const where = [eq(metaEventLog.subAccountId, subAccountId)];
  if (filter.datasetId) where.push(eq(metaEventLog.datasetId, filter.datasetId));
  if (filter.contactId) where.push(eq(metaEventLog.contactId, filter.contactId));
  const rows = await tx
    .select()
    .from(metaEventLog)
    .where(and(...where))
    .orderBy(desc(metaEventLog.createdAt))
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
    matchKeys: r.matchKeys,
    createdAt: r.createdAt,
  }));
}

/** Keeps 90 days of log (tick job). */
export async function pruneMetaEventLog(run: Runner, limit = 2000) {
  const [r] = await run((tx) => tx.execute<{ n: number }>(sql`select app.meta_event_log_prune(${limit}) as n`));
  return r?.n ?? 0;
}

// ── The workflow step ───────────────────────────────────────────────────────────────────────

type Context = {
  enrollment_id: string;
  workflow_id: string;
  contact_id: string;
  sub_account_id: string;
  trigger_type: string;
  trigger_at: string;
  dataset_id: string | null;
  dataset_from: "step" | "funnel" | "none";
  contact: { email: string | null; phone: string | null; first_name: string | null; last_name: string | null; custom_fields: Record<string, unknown> | null } | null;
  record: { kind: "submission" | "order" | "appointment" | "webinar_registration" | "subscription"; id: string; at: string | null; event_id?: string | null; amount?: number; currency?: string; tracking: Record<string, string> | null } | null;
  failures: number;
  sent: boolean;
};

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

/** Customer information for the event: automatic (contact + tracking) or the step's own mapping. */
function identityFor(step: MetaStep, ctx: Context, render: (t: string) => string): CapiIdentity {
  const c = ctx.contact;
  const cf = (c?.custom_fields ?? {}) as Record<string, unknown>;
  const snap = ctx.record?.tracking ?? {};
  // The event's own snapshot first (the visit that converted), then the contact's latest tracking.
  const t = (k: string) => first(snap[k], cf[k]);
  const seen = Date.parse(ctx.record?.at ?? ctx.trigger_at);
  const tracking = { fbc: t("fbc"), fbp: t("fbp"), fbclid: t("fbclid"), fbclidSeenMs: Number.isFinite(seen) ? seen : null, ip: t("ip_address"), userAgent: t("user_agent") };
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
  return {
    email: c?.email ?? null,
    phone: c?.phone ?? null,
    firstName: c?.first_name ?? null,
    lastName: c?.last_name ?? null,
    city: first(cf.city),
    state: first(cf.state),
    zip: first(cf.zip, cf.pincode, cf.pin_code, cf.postal_code, cf.zip_code),
    country: first(cf.country),
    externalId: ctx.contact_id,
    ...tracking,
  };
}

/** The event id: the submission's (so it matches the browser Pixel's), the order id, or the run's own. */
function eventIdFor(step: MetaStep, ctx: Context): string {
  const fallback = workflowEventId({ workflowId: ctx.workflow_id, stepId: step.id, contactId: ctx.contact_id, enrollmentId: ctx.enrollment_id });
  if (step.eventIdFrom === "workflow") return fallback;
  const r = ctx.record;
  if (r?.kind === "submission" && isValidEventId(r.event_id)) return r.event_id!;
  if (r?.kind === "order") return r.id;
  if (ctx.trigger_type === "website_form_submitted") {
    const id = (ctx.contact?.custom_fields ?? {}).event_id;
    if (isValidEventId(id)) return id;
  }
  return fallback;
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
  const tracking = ctx.record?.tracking ?? {};
  const cf = (ctx.contact?.custom_fields ?? {}) as Record<string, unknown>;
  const eventId = eventIdFor(step, ctx);
  const built = buildCapiEvent({
    eventName: step.event,
    eventTime: new Date(ctx.trigger_at),
    now,
    actionSource,
    eventId,
    eventSourceUrl: first(tracking.event_source_url, tracking.landing_page_url, cf.event_source_url, cf.landing_page_url) || null,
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
  const common = { ...base, datasetId: ds.id, actionSource, eventId, test, matchKeys: built.matchKeys, httpStatus: res.status || null, fbtraceId: res.fbtraceId };
  const mode = test ? " (test mode)" : "";
  if (res.ok) {
    await run((tx) => recordMetaEvent(tx, { ...common, status: "sent", eventsReceived: res.eventsReceived }));
    return { kind: "step", detail: `${label}: sent${mode}, matched on ${built.matchKeys.join(", ")}` };
  }
  const again = res.retryable && ctx.failures < META_RETRY_MINUTES.length;
  await run((tx) => recordMetaEvent(tx, { ...common, status: "failed", error: again ? `${res.error} (trying again)` : res.error }));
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
