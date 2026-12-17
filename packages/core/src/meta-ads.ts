/**
 * Server only. Meta ad performance from the Marketing API, with the agency's own system-user token
 * (ads_read). Ported from the ASR project-management app: each ad set counts the event it optimises
 * for, so totals match Ads Manager's Results column; Sales / Appointments modes count only ad sets
 * optimising for the chosen events.
 */
import { metaAdAccounts, metaAdLinks, metaConnections, type UserTx } from "@asr/db";
import { and, asc, eq, notInArray, sql } from "drizzle-orm";
import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "./ai";
import { isPermissionDenied, UserFacingError } from "./errors";
import {
  addDaysIso,
  rangeLength,
  todayIso,
  type AdMetrics,
  type AdRow,
  type AdsErrorCode,
  type AdsReport,
  type CampaignRow,
  type DailyPoint,
  type DateSelection,
  type ResultType,
} from "./meta-ads-metrics";

const GRAPH_URL = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || "v27.0"}`;
const MAX_PAGES = 10;

/** Meta's error fields (never a token): shown on a failed launch so people can see exactly what Meta said. */
export type MetaErrorDetail = {
  code: number | null;
  subcode: number | null;
  type: string | null;
  title: string | null;
  userMessage: string | null;
  message: string | null;
  fbtraceId: string | null;
  transient: boolean;
  blame: unknown;
  status: number;
};

export class AdsError extends UserFacingError {
  constructor(
    public code: AdsErrorCode,
    message: string,
    public detail: MetaErrorDetail | null = null,
  ) {
    super(message);
  }
}

const clip = (v: unknown, n: number) => (typeof v === "string" && v ? v.slice(0, n) : null);
export function metaErrorDetail(error: Row | undefined, status: number): MetaErrorDetail {
  return {
    code: Number.isFinite(Number(error?.code)) ? Number(error?.code) : null,
    subcode: Number.isFinite(Number(error?.error_subcode)) ? Number(error?.error_subcode) : null,
    type: clip(error?.type, 100),
    title: clip(error?.error_user_title, 300),
    userMessage: clip(error?.error_user_msg, 2000),
    message: clip(error?.message, 2000),
    fbtraceId: clip(error?.fbtrace_id, 100),
    transient: error?.is_transient === true,
    blame: error?.error_data?.blame_field_specs ?? null,
    status,
  };
}

/** "act_123", "123" or " act_123 " → "act_123". Anything else → null. */
export function normalizeAccountId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const digits = value.trim().replace(/^act_/i, "");
  return /^\d{5,20}$/.test(digits) ? `act_${digits}` : null;
}

// ── Graph API client ────────────────────────────────────────────────────────────────────

type Fetch = typeof fetch;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function toAdsError(error: Row | undefined, status: number): AdsError {
  const code = Number(error?.code);
  const sub = Number(error?.error_subcode);
  const detail = metaErrorDetail(error, status);
  if (code === 190 || code === 102) return new AdsError("token", "Meta rejected the access token. Generate a new system user token and save it in Agency settings → Meta Ads.", detail);
  if ([4, 17, 32, 613].includes(code) || (code >= 80000 && code <= 80014)) return new AdsError("rate_limited", "Meta is limiting requests right now. Try again in a few minutes.", detail);
  if (code === 10 || code === 294 || code === 272 || (code >= 200 && code < 300) || (code === 100 && sub === 33))
    return new AdsError("no_access", "The system user can't read this ad account. In Meta Business Settings, assign the ad account to the system user, then try again.", detail);
  const said = detail.userMessage ? `${detail.title ? `${detail.title}: ` : ""}${detail.userMessage}` : detail.message;
  return new AdsError("meta_error", said ? `Meta: ${said}` : `Meta returned an error (${status}).`, detail);
}

export class MetaClient {
  /** Namespaces caches per agency token, so agencies never share cached data. */
  readonly ns: string;
  constructor(
    private token: string,
    private appSecret: string | null = null,
    private fetchImpl: Fetch = fetch,
  ) {
    this.ns = createHash("sha256").update(token).digest("hex").slice(0, 16);
  }

  private proof() {
    return this.appSecret ? createHmac("sha256", this.appSecret).update(this.token).digest("hex") : null;
  }

  private async request(url: URL, init: { method?: "GET" | "POST"; body?: URLSearchParams; timeoutMs?: number } = {}): Promise<Row> {
    const proof = this.proof();
    if (proof && !url.searchParams.has("appsecret_proof") && !init.body) url.searchParams.set("appsecret_proof", proof);
    if (proof && init.body && !init.body.has("appsecret_proof")) init.body.set("appsecret_proof", proof);
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: init.method ?? "GET",
        headers: { Authorization: `Bearer ${this.token}`, ...(init.body ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
        ...(init.body ? { body: init.body } : {}),
        signal: AbortSignal.timeout(init.timeoutMs ?? 30_000),
      });
    } catch {
      throw new AdsError("meta_error", "Couldn't reach Meta. Try again in a minute.");
    }
    const body = (await res.json().catch(() => ({}))) as Row;
    if (!res.ok || body?.error) throw toAdsError(body?.error, res.status);
    return body;
  }

  graph(path: string, params: Record<string, unknown> = {}): Promise<Row> {
    const url = new URL(`${GRAPH_URL}/${path.replace(/^\//, "")}`);
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === "") continue;
      url.searchParams.set(k, typeof v === "string" ? v : JSON.stringify(v));
    }
    return this.request(url);
  }

  /** A write (create or update): parameters go in a form body; objects and arrays are sent as JSON. */
  post(path: string, params: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<Row> {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null) continue;
      body.set(k, typeof v === "string" ? v : JSON.stringify(v));
    }
    return this.request(new URL(`${GRAPH_URL}/${path.replace(/^\//, "")}`), { method: "POST", body, timeoutMs });
  }

  async graphAll(path: string, params: Record<string, unknown> = {}, maxPages = MAX_PAGES): Promise<Row[]> {
    const rows: Row[] = [];
    let body = await this.graph(path, params);
    rows.push(...(body?.data ?? []));
    for (let page = 1; page < maxPages && body?.paging?.next; page++) {
      body = await this.request(new URL(body.paging.next));
      rows.push(...(body?.data ?? []));
    }
    return rows;
  }
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// ── Small in-memory cache (per server instance) ─────────────────────────────────────────

const cache = new Map<string, { expires: number; value: unknown }>();
function peek<T>(key: string): T | undefined {
  const hit = cache.get(key);
  return hit && hit.expires > Date.now() ? (hit.value as T) : undefined;
}
function remember<T>(key: string, ttlMs: number, value: T): T {
  if (cache.size > 500) cache.delete(cache.keys().next().value as string);
  cache.set(key, { expires: Date.now() + ttlMs, value });
  return value;
}
/**
 * Loads under way, by key: two renders of the same report at once (the agency's summary and a client's dashboard, a
 * page fetched ahead and then clicked, two tabs) wait for one set of Meta requests instead of each sending their own.
 */
const loading = new Map<string, Promise<unknown>>();
async function cached<T>(key: string, ttlMs: number, fresh: boolean, load: () => Promise<T>): Promise<T> {
  const hit = fresh ? undefined : cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value as T;
  const under = loading.get(key);
  if (under) return under as Promise<T>;
  const p = load()
    .then((value) => remember(key, ttlMs, value))
    .finally(() => {
      if (loading.get(key) === p) loading.delete(key);
    });
  loading.set(key, p);
  return p;
}

/**
 * Reads several objects in one request (Meta's `?ids=` lookup, 50 per request) instead of one request each.
 * Null when Meta refuses (one unreadable id fails the whole request); callers then read them one by one, as before.
 */
async function graphByIds(client: MetaClient, ids: string[], params: Record<string, unknown>): Promise<Map<string, Row> | null> {
  const out = new Map<string, Row>();
  if (ids.length === 0) return out;
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += 50) chunks.push(ids.slice(i, i + 50));
  try {
    for (const body of await Promise.all(chunks.map((chunk) => client.graph("", { ...params, ids: chunk.join(",") })))) {
      for (const [id, row] of Object.entries(body ?? {})) if (row && typeof row === "object") out.set(id, row as Row);
    }
    return out;
  } catch {
    return null;
  }
}
/** For tests. */
export const clearMetaCache = () => {
  cache.clear();
  loading.clear();
  adsetGoals.clear();
  adsetLists.clear();
};

// ── Accounts and custom conversions ─────────────────────────────────────────────────────

export interface AdAccountSummary {
  id: string;
  name: string;
  currency: string;
  timezone: string | null;
  business: string | null;
  active: boolean;
}

export async function listAdAccounts(client: MetaClient, fresh = false): Promise<AdAccountSummary[]> {
  return cached(`${client.ns}:accounts`, 5 * 60_000, fresh, async () => {
    const rows = await client.graphAll("me/adaccounts", { fields: "id,name,currency,timezone_name,account_status,business{name}", limit: 200 });
    return rows
      .map((r) => ({
        id: String(r.id),
        name: r.name || String(r.id),
        currency: r.currency || "INR",
        timezone: r.timezone_name || null,
        business: r.business?.name || null,
        active: Number(r.account_status) === 1,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  });
}

export interface CustomConversion {
  id: string;
  name: string;
  event: string | null;
}

export async function listCustomConversions(client: MetaClient, accountId: string): Promise<CustomConversion[]> {
  return cached(`${client.ns}:cc:${accountId}`, 10 * 60_000, false, async () => {
    const rows = await client.graphAll(`${accountId}/customconversions`, { fields: "id,name,custom_event_type", limit: 200 }, 3);
    return rows.map((r) => ({ id: String(r.id), name: r.name || String(r.id), event: r.custom_event_type || null })).sort((a, b) => a.name.localeCompare(b.name));
  });
}

const accountInfo = (client: MetaClient, accountId: string) =>
  cached(`${client.ns}:acct:${accountId}`, 60 * 60_000, false, async () => {
    const row = await client.graph(accountId, { fields: "name,currency,timezone_name" });
    return { id: accountId, name: row.name || accountId, currency: row.currency || "INR", timezone: row.timezone_name || null };
  });

// ── What counts as a result ─────────────────────────────────────────────────────────────

export interface AdsConfig {
  accountId: string;
  mode: ResultType;
  /** Sales / Appointments: ad sets optimising for the standard event count. */
  standard: boolean;
  /** …and these custom conversions. */
  customConversions: string[];
  campaignFilter: string | null;
}

/** resultEvents: "standard" and/or "cc:<id>". Empty means the standard event only. */
export function parseResultEvents(tokens: string[]): { standard: boolean; customConversions: string[] } {
  const list = tokens.map((t) => t.trim()).filter(Boolean);
  if (list.length === 0) return { standard: true, customConversions: [] };
  const customConversions = [...new Set(list.map((t) => t.match(/^(?:offsite_conversion\.custom\.|cc:)(\d+)$/)?.[1]).filter(Boolean) as string[])];
  return { standard: list.includes("standard"), customConversions };
}

interface ResultEvent {
  key: string;
  label: string;
  actions: string[];
  fuzzy?: string;
}

const STANDARD_EVENTS: Record<string, Omit<ResultEvent, "key">> = {
  PURCHASE: { label: "Purchases", actions: ["purchase", "omni_purchase", "offsite_conversion.fb_pixel_purchase", "onsite_web_purchase"] },
  SCHEDULE: { label: "Appointments", actions: ["schedule_website", "schedule_total", "offsite_conversion.fb_pixel_schedule", "omni_schedule"], fuzzy: "schedule" },
  LEAD: { label: "Leads", actions: ["lead", "offsite_conversion.fb_pixel_lead", "onsite_conversion.lead_grouped"] },
  COMPLETE_REGISTRATION: { label: "Registrations", actions: ["complete_registration", "omni_complete_registration", "offsite_conversion.fb_pixel_complete_registration"] },
  CONTACT: { label: "Contacts", actions: ["contact_website", "contact_total", "offsite_conversion.fb_pixel_contact"] },
  INITIATED_CHECKOUT: { label: "Checkouts started", actions: ["initiate_checkout", "omni_initiated_checkout", "offsite_conversion.fb_pixel_initiate_checkout"] },
  ADD_TO_CART: { label: "Adds to cart", actions: ["add_to_cart", "omni_add_to_cart", "offsite_conversion.fb_pixel_add_to_cart"] },
  SUBMIT_APPLICATION: { label: "Applications", actions: ["submit_application_website", "submit_application_total", "offsite_conversion.fb_pixel_submit_application"] },
  START_TRIAL: { label: "Trials started", actions: ["start_trial_website", "start_trial_total", "offsite_conversion.fb_pixel_start_trial"] },
  SUBSCRIBE: { label: "Subscriptions", actions: ["subscribe_website", "subscribe_total", "offsite_conversion.fb_pixel_subscribe"] },
};

const GOAL_EVENTS: Record<string, Omit<ResultEvent, "key">> = {
  LANDING_PAGE_VIEWS: { label: "Landing page views", actions: ["landing_page_view", "omni_landing_page_view"] },
  LINK_CLICKS: { label: "Link clicks", actions: ["link_click"] },
  LEAD_GENERATION: { label: "Leads", actions: ["onsite_conversion.lead_grouped", "lead"] },
  QUALITY_LEAD: { label: "Leads", actions: ["onsite_conversion.lead_grouped", "lead"] },
  CONVERSATIONS: { label: "Conversations", actions: ["onsite_conversion.messaging_conversation_started_7d"] },
  POST_ENGAGEMENT: { label: "Post engagements", actions: ["post_engagement"] },
};

const customEvent = (id: string, name?: string | null): ResultEvent => ({ key: `cc:${id}`, label: name || `Custom conversion ${id}`, actions: [`offsite_conversion.custom.${id}`] });

function selectedKeys(config: AdsConfig): Set<string> {
  const keys = new Set(config.customConversions.map((id) => `cc:${id}`));
  if (config.standard) keys.add(config.mode === "schedule" ? "std:SCHEDULE" : "std:PURCHASE");
  return keys;
}

const LPV_ACTIONS = ["landing_page_view", "omni_landing_page_view"];
type ActionList = { action_type: string; value: string }[] | undefined;
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

function pick(list: ActionList, types: string[]): number | null {
  if (!Array.isArray(list)) return null;
  for (const type of types) {
    const hit = list.find((a) => a.action_type === type);
    if (hit) return num(hit.value);
  }
  return null;
}

function countEvent(list: ActionList, event: ResultEvent | null): number {
  if (!event) return 0;
  const exact = pick(list, event.actions);
  if (exact !== null) return exact;
  if (event.fuzzy && Array.isArray(list)) {
    const any = list.find((a) => a.action_type.includes(event.fuzzy!));
    if (any) return num(any.value);
  }
  return 0;
}
const eventValue = (list: ActionList, event: ResultEvent | null) => (event ? (pick(list, event.actions) ?? 0) : 0);

async function conversionNames(client: MetaClient, accountId: string, ids: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (ids.length === 0) return names;
  try {
    for (const c of await listCustomConversions(client, accountId)) names.set(c.id, c.name);
  } catch {
    // names are labels only
  }
  const missing = ids.filter((id) => !names.has(id)).slice(0, 20);
  const key = (id: string) => `${client.ns}:ccname:${id}`;
  const unknown = missing.filter((id) => peek(key(id)) === undefined);
  const found = await graphByIds(client, unknown, { fields: "name" });
  for (const [id, row] of found ?? []) if (unknown.includes(id)) remember(key(id), 60 * 60_000, row);
  await mapLimit(missing, 4, async (id) => {
    try {
      const row = await cached(key(id), 60 * 60_000, false, () => client.graph(id, { fields: "name" }));
      if (row?.name) names.set(id, row.name);
    } catch {
      // shared from elsewhere and not readable
    }
  });
  return names;
}

const adsetGoals = new Map<string, { expires: number; goal: string | null; po: Row | null }>();
const ADSET_STATUSES = ["ACTIVE", "PAUSED", "ARCHIVED", "CAMPAIGN_PAUSED", "ADSET_PAUSED", "IN_PROCESS", "WITH_ISSUES", "PENDING_REVIEW", "DISAPPROVED", "PREAPPROVED", "PENDING_BILLING_INFO"];

function rememberAdset(ns: string, id: string, row: Row | null, expires: number) {
  if (adsetGoals.size > 5000) adsetGoals.delete(adsetGoals.keys().next().value as string);
  adsetGoals.set(`${ns}:${id}`, { expires, goal: row?.optimization_goal ?? null, po: row?.promoted_object ?? null });
}

const adsetLists = new Map<string, number>();

/** The account's ad sets and what each optimises for. Never throws (null when Meta refuses both forms). */
async function loadAdsetList(client: MetaClient, accountId: string): Promise<Row[] | null> {
  const fields = "id,optimization_goal,promoted_object";
  let rows: Row[] | null = null;
  try {
    rows = await client.graphAll(`${accountId}/adsets`, { fields, effective_status: ADSET_STATUSES, limit: 500 });
  } catch {
    rows = await client.graphAll(`${accountId}/adsets`, { fields, limit: 500 }).catch(() => null);
  }
  // Tried (even if refused): the next report doesn't read it early again for a few hours.
  if (adsetLists.size > 500) adsetLists.delete(adsetLists.keys().next().value as string);
  adsetLists.set(`${client.ns}:${accountId}`, Date.now() + 6 * 60 * 60_000);
  return rows;
}

/**
 * Starts reading the ad set list early (alongside the first insights calls) when it hasn't been read in the last few
 * hours, the case where eventsForAdsets would read it anyway. Null after a recent read; eventsForAdsets still reads it
 * itself if an ad set is missing.
 */
function prefetchAdsetList(client: MetaClient, accountId: string): Promise<Row[] | null> | null {
  return (adsetLists.get(`${client.ns}:${accountId}`) ?? 0) > Date.now() ? null : loadAdsetList(client, accountId);
}

/** What each ad set optimises for (kept for a few hours: settings rarely change). */
async function eventsForAdsets(client: MetaClient, accountId: string, adsetIds: string[], prefetched: Promise<Row[] | null> | null = null): Promise<Map<string, ResultEvent | null>> {
  const now = Date.now();
  const expires = now + 6 * 60 * 60_000;
  const get = (id: string) => adsetGoals.get(`${client.ns}:${id}`);
  let missing = adsetIds.filter((id) => (get(id)?.expires ?? 0) <= now);
  if (missing.length > 0) {
    const rows = await (prefetched ?? loadAdsetList(client, accountId));
    for (const row of rows ?? []) rememberAdset(client.ns, String(row.id), row, expires);
    missing = missing.filter((id) => (get(id)?.expires ?? 0) <= now);
  }
  // Deleted ad sets aren't on that list: read them in one request, or one by one if Meta refuses that.
  // The custom conversion list (for names) is read at the same time when an ad set already known needs it.
  const deleted = missing.slice(0, 60);
  const needsNames = adsetIds.some((id) => get(id)?.po?.custom_conversion_id);
  const [found] = await Promise.all([
    graphByIds(client, deleted, { fields: "optimization_goal,promoted_object" }),
    needsNames ? listCustomConversions(client, accountId).catch(() => null) : null,
  ]);
  for (const [id, row] of found ?? []) if (deleted.includes(id)) rememberAdset(client.ns, id, row, expires);
  await mapLimit(deleted.filter((id) => (get(id)?.expires ?? 0) <= now), 6, async (id) => {
    try {
      rememberAdset(client.ns, id, await client.graph(id, { fields: "optimization_goal,promoted_object" }), expires);
    } catch {
      // shows its spend but no results until the next try
    }
  });

  const ccIds = [...new Set(adsetIds.map((id) => get(id)?.po?.custom_conversion_id).filter(Boolean).map(String))];
  const names = await conversionNames(client, accountId, ccIds);
  const out = new Map<string, ResultEvent | null>();
  for (const id of adsetIds) {
    const info = get(id);
    let event: ResultEvent | null = null;
    if (info?.po?.custom_conversion_id) {
      const cc = String(info.po.custom_conversion_id);
      event = customEvent(cc, names.get(cc));
    } else if (info?.po?.custom_event_type && STANDARD_EVENTS[info.po.custom_event_type]) {
      event = { key: `std:${info.po.custom_event_type}`, ...STANDARD_EVENTS[info.po.custom_event_type]! };
    } else if (info?.goal && GOAL_EVENTS[info.goal]) {
      event = { key: `goal:${info.goal}`, ...GOAL_EVENTS[info.goal]! };
    }
    out.set(id, event);
  }
  return out;
}

// ── Insights ────────────────────────────────────────────────────────────────────────────

const METRIC_FIELDS = ["spend", "impressions", "reach", "cpm", "inline_link_clicks", "outbound_clicks", "unique_outbound_clicks_ctr", "actions", "action_values"];
type BaseMetrics = Omit<AdMetrics, "results" | "costPerResult" | "revenue" | "roas">;
const ratio = (a: number, b: number) => (b > 0 ? a / b : null);

function baseMetrics(row: Row): BaseMetrics {
  const spend = num(row?.spend);
  const impressions = num(row?.impressions);
  const lpv = pick(row?.actions, LPV_ACTIONS) ?? 0;
  return {
    spend,
    impressions,
    reach: num(row?.reach),
    cpm: row?.cpm !== undefined ? num(row.cpm) : impressions > 0 ? (spend / impressions) * 1000 : null,
    linkClicks: num(row?.inline_link_clicks),
    outboundClicks: pick(row?.outbound_clicks, ["outbound_click"]) ?? 0,
    uniqueOutboundCtr: pick(row?.unique_outbound_clicks_ctr, ["outbound_click"]),
    lpv,
    costPerLpv: ratio(spend, lpv),
  };
}

const withResults = (base: BaseMetrics, results: number, revenue: number, showRoas: boolean): AdMetrics => ({
  ...base,
  results,
  costPerResult: ratio(base.spend, results),
  revenue,
  roas: showRoas ? ratio(revenue, base.spend) : null,
});

interface Range {
  since: string;
  until: string;
}
interface InsightsQuery {
  level: "account" | "adset" | "campaign" | "ad";
  range: Range | "maximum";
  fields: string[];
  step?: 1 | 7;
  adsetIds?: string[];
  sort?: string;
  limit?: number;
  maxPages?: number;
}

/** Meta reports some events under conversions instead of actions; both are asked for and merged. */
export function mergeActionLists(actions: ActionList, extra: ActionList): ActionList {
  if (!Array.isArray(extra) || extra.length === 0) return actions;
  const base = Array.isArray(actions) ? actions : [];
  const seen = new Set(base.map((a) => a.action_type));
  return [...base, ...extra.filter((a) => a && !seen.has(a.action_type))];
}

async function insights(client: MetaClient, config: AdsConfig, q: InsightsQuery): Promise<Row[]> {
  const fields = [...q.fields];
  if (fields.includes("actions")) fields.push("conversions");
  if (fields.includes("action_values")) fields.push("conversion_values");
  const filtering: { field: string; operator: string; value: unknown }[] = [];
  if (config.campaignFilter) filtering.push({ field: "campaign.name", operator: "CONTAIN", value: config.campaignFilter });
  if (q.adsetIds) filtering.push({ field: "adset.id", operator: "IN", value: q.adsetIds });
  const rows = await client.graphAll(
    `${config.accountId}/insights`,
    {
      level: q.level,
      fields: fields.join(","),
      ...(q.range === "maximum" ? { date_preset: "maximum" } : { time_range: { since: q.range.since, until: q.range.until } }),
      ...(q.step ? { time_increment: q.step } : {}),
      ...(filtering.length ? { filtering } : {}),
      ...(q.sort ? { sort: [q.sort] } : {}),
      limit: q.limit ?? 500,
    },
    q.maxPages ?? MAX_PAGES,
  );
  return rows.map((r) => {
    if (r.conversions) r.actions = mergeActionLists(r.actions, r.conversions);
    if (r.conversion_values) r.action_values = mergeActionLists(r.action_values, r.conversion_values);
    return r;
  });
}

type Thumb = { thumbnail: string | null; isVideo: boolean; previewUrl: string | null };
const CREATIVE_FIELDS = { fields: "thumbnail_url,image_url,object_type,video_id", thumbnail_width: 600, thumbnail_height: 600 };
const thumbOf = (ad: Row | null, creative: Row | null): Thumb => ({
  thumbnail: creative?.image_url || creative?.thumbnail_url || null,
  isVideo: Boolean(creative?.video_id) || creative?.object_type === "VIDEO",
  previewUrl: ad?.preview_shareable_link || null,
});

async function loadThumbnails(client: MetaClient, adIds: string[]) {
  const out = new Map<string, Thumb>();
  const key = (id: string) => `${client.ns}:thumb:${id}`;
  const todo: string[] = [];
  for (const id of adIds) {
    const hit = peek<Thumb>(key(id));
    if (hit) out.set(id, hit);
    else todo.push(id);
  }
  // Two requests (the ads, then their creatives) instead of two per ad.
  const ads = (await graphByIds(client, todo, { fields: "creative{id},preview_shareable_link" })) ?? (await graphByIds(client, todo, { fields: "creative{id}" }));
  const creativeIds = [...new Set([...(ads?.values() ?? [])].map((ad) => ad.creative?.id).filter(Boolean).map(String))];
  const creatives = ads ? await graphByIds(client, creativeIds, CREATIVE_FIELDS) : null;
  const rest: string[] = [];
  for (const id of todo) {
    const ad = ads?.get(id);
    const creativeId = ad?.creative?.id ? String(ad.creative.id) : null;
    const creative = creativeId ? creatives?.get(creativeId) : null;
    if (!ad || (creativeId && !creative)) rest.push(id);
    else out.set(id, remember(key(id), 60 * 60_000, thumbOf(ad, creative ?? null)));
  }
  // Whatever that couldn't read: one ad at a time, as before.
  await mapLimit(rest, 6, async (id) => {
    try {
      out.set(
        id,
        await cached(key(id), 60 * 60_000, false, async () => {
          const ad = await client.graph(id, { fields: "creative{id},preview_shareable_link" }).catch(() => client.graph(id, { fields: "creative{id}" }));
          const creativeId = ad?.creative?.id;
          return thumbOf(ad, creativeId ? await client.graph(String(creativeId), CREATIVE_FIELDS) : null);
        }),
      );
    } catch {
      // thumbnails are a nice-to-have
    }
  });
  return out;
}

const ADSET_FIELDS = ["adset_id", "campaign_id", "spend", "actions", "action_values"];

function tally(rows: Row[], events: Map<string, ResultEvent | null>, include: (id: string) => boolean, countValue: boolean) {
  let results = 0;
  let revenue = 0;
  for (const r of rows) {
    const id = String(r.adset_id);
    if (!include(id)) continue;
    const event = events.get(id) ?? null;
    results += countEvent(r.actions, event);
    if (countValue) revenue += eventValue(r.action_values, event);
  }
  return { results, revenue };
}

/** Builds the report for a date range. Clients don't see media-buying detail (CPM, reach, Ads Manager links, campaign filter). */
export async function buildAdsReport(client: MetaClient, config: AdsConfig, selection: DateSelection, audience: "team" | "client", opts: { fresh?: boolean; detail?: boolean; now?: Date } = {}): Promise<AdsReport> {
  const detail = opts.detail ?? true;
  const today = todayIso(opts.now);
  const live = selection.preset === "maximum" || selection.until >= today;
  const key = `${client.ns}:report:${audience}:${detail}:${JSON.stringify(config)}:${selection.preset}:${selection.since}:${selection.until}`;
  return cached(key, (live ? 5 : 30) * 60_000, Boolean(opts.fresh), async () => {
    let range: Range;
    if (selection.preset === "maximum") {
      const [row] = await insights(client, config, { level: "account", range: "maximum", fields: ["spend", "date_start", "date_stop"] });
      range = { since: row?.date_start || today, until: row?.date_stop || today };
    } else {
      range = { since: selection.since, until: selection.until };
    }
    let previousRange: Range | null = null;
    if (selection.preset !== "maximum") {
      const days = rangeLength(range.since, range.until);
      const prevUntil = addDaysIso(range.since, -1);
      previousRange = { since: addDaysIso(prevUntil, -(days - 1)), until: prevUntil };
    }
    const step: 1 | 7 = rangeLength(range.since, range.until) > 92 ? 7 : 1;

    const scoped = config.mode !== "auto";
    const wanted = selectedKeys(config);
    const countValue = config.mode !== "schedule";
    const none = Promise.resolve([] as Row[]);
    // The numbers, for the given ad sets (null: the whole account, no ad set filter).
    const numbers = (ids: { now: string[]; prev: string[] } | null) => {
      const nothingNow = ids !== null && ids.now.length === 0;
      const nothingPrev = ids !== null && ids.prev.length === 0;
      return Promise.all([
        nothingNow ? none : insights(client, config, { level: "account", range, fields: METRIC_FIELDS, adsetIds: ids?.now }),
        !previousRange || nothingPrev ? none : insights(client, config, { level: "account", range: previousRange, fields: METRIC_FIELDS, adsetIds: ids?.prev }),
        nothingNow ? none : insights(client, config, { level: "account", range, fields: METRIC_FIELDS, step, adsetIds: ids?.now }),
        detail && !nothingNow ? insights(client, config, { level: "campaign", range, fields: ["campaign_id", "campaign_name", ...METRIC_FIELDS], adsetIds: ids?.now, sort: "spend_descending", limit: 200, maxPages: 2 }) : none,
        detail && !nothingNow ? insights(client, config, { level: "ad", range, fields: ["ad_id", "ad_name", "adset_id", "adset_name", "campaign_name", ...METRIC_FIELDS], adsetIds: ids?.now, sort: "spend_descending", limit: 100, maxPages: 1 }) : none,
      ]);
    };

    // 1. Every ad set that ran, and what each one optimises for. "All results" counts every ad set, so its numbers
    // don't depend on that and are read at the same time; so is the ad set list (when not read recently).
    const adsetList = prefetchAdsetList(client, config.accountId);
    const [[account, adsetRows, prevAdsetRows, adsetSeries], unscoped] = await Promise.all([
      Promise.all([
        accountInfo(client, config.accountId),
        insights(client, config, { level: "adset", range, fields: ADSET_FIELDS }),
        previousRange ? insights(client, config, { level: "adset", range: previousRange, fields: ADSET_FIELDS }) : Promise.resolve([] as Row[]),
        insights(client, config, { level: "adset", range, fields: ["adset_id", "actions", "action_values"], step, maxPages: 40 }),
      ]),
      scoped ? null : numbers(null),
    ]);
    const allAdsets = [...new Set([...adsetRows, ...prevAdsetRows].map((r) => String(r.adset_id)))];
    const events = await eventsForAdsets(client, config.accountId, allAdsets, adsetList);
    const include = (id: string) => !scoped || wanted.has(events.get(id)?.key ?? "");

    // 2. The numbers for those ad sets
    const [totalRows, prevRows, seriesRows, campaignRows, adRows] =
      unscoped ??
      (await numbers({
        now: [...new Set(adsetRows.map((r) => String(r.adset_id)).filter(include))],
        prev: [...new Set(prevAdsetRows.map((r) => String(r.adset_id)).filter(include))],
      }));

    const now = tally(adsetRows, events, include, countValue);
    const prev = tally(prevAdsetRows, events, include, countValue);
    const showRoas = config.mode === "purchase" || (config.mode === "auto" && now.revenue > 0);

    const byLabel = new Map<string, { key: string; label: string; count: number }>();
    for (const r of adsetRows) {
      const id = String(r.adset_id);
      const event = events.get(id);
      if (!include(id) || !event) continue;
      const count = countEvent(r.actions, event);
      if (!count) continue;
      const entry = byLabel.get(event.label) ?? { key: event.key, label: event.label, count: 0 };
      entry.count += count;
      byLabel.set(event.label, entry);
    }

    const resultsByDate = new Map<string, { results: number; revenue: number }>();
    for (const r of adsetSeries) {
      const id = String(r.adset_id);
      if (!include(id)) continue;
      const event = events.get(id) ?? null;
      const entry = resultsByDate.get(r.date_start) ?? { results: 0, revenue: 0 };
      entry.results += countEvent(r.actions, event);
      if (countValue) entry.revenue += eventValue(r.action_values, event);
      resultsByDate.set(r.date_start, entry);
    }
    const seriesByDate = new Map<string, Row>(seriesRows.map((r) => [r.date_start, r]));
    const daily: DailyPoint[] = [];
    for (let date = range.since; date <= range.until; date = addDaysIso(date, step)) {
      const row = seriesByDate.get(date);
      const base = baseMetrics(row ?? {});
      const res = resultsByDate.get(date) ?? { results: 0, revenue: 0 };
      daily.push({ date, spend: base.spend, results: res.results, revenue: res.revenue, lpv: base.lpv, impressions: base.impressions, outboundClicks: base.outboundClicks, uniqueOutboundCtr: row ? base.uniqueOutboundCtr : null });
    }

    const campaignsWithSpend = new Set(adsetRows.filter((r) => include(String(r.adset_id)) && num(r.spend) > 0).map((r) => String(r.campaign_id)));
    const report: AdsReport = {
      audience,
      account,
      resultType: config.mode,
      showRoas,
      breakdown: [...byLabel.values()].sort((a, b) => b.count - a.count),
      granularity: step === 7 ? "week" : "day",
      campaignFilter: config.campaignFilter,
      campaignCount: campaignsWithSpend.size,
      range: { since: range.since, until: range.until, preset: selection.preset },
      previousRange,
      totals: withResults(baseMetrics(totalRows[0] ?? {}), now.results, now.revenue, showRoas),
      previous: previousRange ? withResults(baseMetrics(prevRows[0] ?? {}), prev.results, prev.revenue, showRoas) : null,
      daily,
      updatedAt: new Date().toISOString(),
    };

    if (detail) {
      const perCampaign = new Map<string, { results: number; revenue: number; labels: Set<string> }>();
      for (const r of adsetRows) {
        const id = String(r.adset_id);
        if (!include(id)) continue;
        const event = events.get(id) ?? null;
        const entry = perCampaign.get(String(r.campaign_id)) ?? { results: 0, revenue: 0, labels: new Set<string>() };
        entry.results += countEvent(r.actions, event);
        if (countValue) entry.revenue += eventValue(r.action_values, event);
        if (event) entry.labels.add(event.label);
        perCampaign.set(String(r.campaign_id), entry);
      }
      report.campaigns = campaignRows
        .map((r): CampaignRow => {
          const c = perCampaign.get(String(r.campaign_id));
          const labels = c ? [...c.labels] : [];
          return { id: String(r.campaign_id), name: r.campaign_name || "Untitled campaign", resultLabel: labels.length === 0 ? null : labels.length === 1 ? labels[0]! : "Mixed", ...withResults(baseMetrics(r), c?.results ?? 0, c?.revenue ?? 0, showRoas) };
        })
        .filter((c) => c.spend > 0 || c.impressions > 0);

      const spentAds = adRows.filter((r) => num(r.spend) > 0);
      const byResults = [...spentAds].sort((a, b) => countEvent(b.actions, events.get(String(b.adset_id)) ?? null) - countEvent(a.actions, events.get(String(a.adset_id)) ?? null));
      const thumbs = await loadThumbnails(client, [...new Set([...byResults.slice(0, 15), ...spentAds.slice(0, 15)].map((r) => String(r.ad_id)))]);
      const digits = config.accountId.replace(/^act_/, "");
      report.ads = spentAds.map((r): AdRow => {
        const id = String(r.ad_id);
        const t = thumbs.get(id);
        const event = events.get(String(r.adset_id)) ?? null;
        return {
          id,
          name: r.ad_name || "Untitled ad",
          campaign: r.campaign_name || "",
          adset: r.adset_name || "",
          resultLabel: event?.label ?? null,
          thumbnail: t?.thumbnail ?? null,
          isVideo: t?.isVideo ?? false,
          previewUrl: t?.previewUrl ?? null,
          managerUrl: `https://adsmanager.facebook.com/adsmanager/manage/ads?act=${digits}&selected_ad_ids=${id}`,
          ...withResults(baseMetrics(r), countEvent(r.actions, event), countValue ? eventValue(r.action_values, event) : 0, showRoas),
        };
      });
    }

    if (audience === "client") {
      report.campaignFilter = null;
      const hide = <T extends AdMetrics>(m: T): T => ({ ...m, cpm: null, reach: 0, linkClicks: 0 });
      report.totals = hide(report.totals);
      if (report.previous) report.previous = hide(report.previous);
      if (report.campaigns) report.campaigns = report.campaigns.map(hide);
      if (report.ads) report.ads = report.ads.map((ad) => ({ ...hide(ad), managerUrl: "" }));
    }
    return report;
  });
}

/** What the account's ad sets optimised for in the last 90 days, for the link form's checklist. */
export async function detectResultEvents(client: MetaClient, accountId: string, campaignFilter: string | null, now = new Date()) {
  return cached(`${client.ns}:detect:${accountId}:${campaignFilter ?? ""}`, 10 * 60_000, false, async () => {
    const range = { since: addDaysIso(todayIso(now), -90), until: todayIso(now) };
    const config: AdsConfig = { accountId, mode: "auto", standard: true, customConversions: [], campaignFilter };
    const rows = await insights(client, config, { level: "adset", range, fields: ["adset_id", "spend"] });
    const events = await eventsForAdsets(client, accountId, rows.map((r) => String(r.adset_id)));
    const byKey = new Map<string, { key: string; label: string; adsets: number; spend: number }>();
    for (const r of rows) {
      const event = events.get(String(r.adset_id));
      if (!event) continue;
      const entry = byKey.get(event.key) ?? { key: event.key, label: event.label, adsets: 0, spend: 0 };
      entry.adsets += 1;
      entry.spend += num(r.spend);
      byKey.set(event.key, entry);
    }
    return [...byKey.values()].sort((a, b) => b.spend - a.spend);
  });
}

// ── Stored connection and links ─────────────────────────────────────────────────────────

const denied = (message: string) => (error: unknown) => {
  if (isPermissionDenied(error)) throw new UserFacingError(message);
  throw error;
};

export async function metaConnectionStatus(tx: UserTx, agencyId: string) {
  const [row] = await tx
    .select({ tokenHint: metaConnections.tokenHint, updatedAt: metaConnections.updatedAt, tokenSource: metaConnections.tokenSource, tokenExpiresAt: metaConnections.tokenExpiresAt })
    .from(metaConnections)
    .where(eq(metaConnections.agencyId, agencyId));
  return row ?? null;
}

export const metaConnectionInput = z.object({
  token: z.string().trim().min(40, "That doesn't look like a Meta access token").max(1000),
  appSecret: z.string().trim().max(200),
});

/** The message for agency staff without "Connect Meta and link ad accounts" (agency_meta.connect). */
export const AGENCY_META_DENIED = "Ask your agency owner for the Connect Meta permission.";

/** The message for the client's own people on an account the agency manages (docs/META_ADS.md "Managed accounts"). */
export const MANAGED_META_DENIED = "Your agency manages your Meta ad accounts. Ask them to link one.";

/**
 * Who may change a client account's Meta connection, linked ad accounts and their settings (app.can_client_meta, the
 * same rule as the tables' RLS): on a self-managed account its admins or the agency's Meta people; on an account the
 * agency manages, only the agency's owners and people with "Connect Meta and link ad accounts".
 */
export async function clientMetaAccess(tx: UserTx, subAccountId: string): Promise<{ managed: boolean; allowed: boolean }> {
  const rows = await tx.execute<{ managed: boolean; allowed: boolean }>(
    sql`select s.management = 'managed' as managed, coalesce(app.can_client_meta(s.id), false) as allowed from public.sub_accounts s where s.id = ${subAccountId}`,
  );
  const r = rows[0];
  return { managed: r?.managed === true, allowed: r?.allowed === true };
}

/** Throws the right message when this person may not change the client account's Meta connection. */
export async function assertClientMeta(tx: UserTx, subAccountId: string) {
  const a = await clientMetaAccess(tx, subAccountId);
  if (!a.allowed) throw new UserFacingError(a.managed ? MANAGED_META_DENIED : "Only admins can change the Meta Ads settings.");
  return a;
}

/**
 * Checks the token (a system user token) with Meta (lists its ad accounts), then saves it encrypted. The agency's owners
 * and roles with "Connect Meta and link ad accounts" (RLS: app.can_agency_meta).
 */
export async function saveMetaConnection(tx: UserTx, scope: { agencyId: string; userId: string }, input: z.input<typeof metaConnectionInput>, fetchImpl: Fetch = fetch) {
  const v = metaConnectionInput.parse(input);
  const accounts = await listAdAccounts(new MetaClient(v.token, v.appSecret || null, fetchImpl), true);
  const values = {
    encryptedToken: encryptSecret(v.token),
    encryptedAppSecret: v.appSecret ? encryptSecret(v.appSecret) : null,
    tokenHint: v.token.slice(-4),
    tokenSource: null,
    tokenExpiresAt: null,
    metaUserId: null,
    createdBy: scope.userId,
  };
  await tx
    .insert(metaConnections)
    .values({ agencyId: scope.agencyId, ...values })
    .onConflictDoUpdate({ target: metaConnections.agencyId, set: values })
    .catch(denied(AGENCY_META_DENIED));
  return accounts.length;
}

export async function removeMetaConnection(tx: UserTx, agencyId: string) {
  await tx.delete(metaConnections).where(eq(metaConnections.agencyId, agencyId)).catch(denied(AGENCY_META_DENIED));
}

/**
 * The app secret for a saved token's appsecret_proof: a token from our own Facebook Login (the client's or the agency's)
 * is proven with our app's secret; a system user token with the secret saved next to it, if any.
 */
export function metaAppSecretFor(row: { encrypted_app_secret: string | null; token_source: string | null }): string | null {
  if (row.token_source === "facebook_login") return process.env.SOCIAL_META_APP_SECRET || process.env.META_APP_SECRET || null;
  return row.encrypted_app_secret ? decryptSecret(row.encrypted_app_secret) : null;
}

/** A Meta client for an account's ad results (its own token if saved, else its agency's), for people allowed to see them. */
export async function metaClientFor(tx: UserTx, subAccountId: string, fetchImpl: Fetch = fetch): Promise<MetaClient | null> {
  const rows = await tx.execute<{ encrypted_token: string; encrypted_app_secret: string | null; source: string; token_source: string | null }>(sql`select * from app.get_meta_credentials(${subAccountId}::uuid)`);
  const row = rows[0];
  if (!row) return null;
  return new MetaClient(decryptSecret(row.encrypted_token), metaAppSecretFor(row), fetchImpl);
}

/** The agency's own Meta client (agency members), to list ad accounts when linking clients. */
export async function agencyMetaClient(tx: UserTx, agencyId: string, fetchImpl: Fetch = fetch): Promise<MetaClient | null> {
  const rows = await tx.execute<{ encrypted_token: string; encrypted_app_secret: string | null; token_source: string | null }>(sql`select * from app.get_agency_meta_credentials(${agencyId}::uuid)`);
  const row = rows[0];
  if (!row) return null;
  return new MetaClient(decryptSecret(row.encrypted_token), metaAppSecretFor(row), fetchImpl);
}

const linkColumns = {
  id: metaAdLinks.id,
  agencyId: metaAdLinks.agencyId,
  subAccountId: metaAdLinks.subAccountId,
  tokenHint: metaAdLinks.tokenHint,
  tokenSource: metaAdLinks.tokenSource,
  tokenExpiresAt: metaAdLinks.tokenExpiresAt,
  updatedAt: metaAdLinks.updatedAt,
};
const firstAccountColumns = {
  subAccountId: metaAdAccounts.subAccountId,
  agencyId: metaAdAccounts.agencyId,
  adAccountId: metaAdAccounts.adAccountId,
  accountName: metaAdAccounts.accountName,
  resultType: metaAdAccounts.resultType,
  resultEvents: metaAdAccounts.resultEvents,
  campaignFilter: metaAdAccounts.campaignFilter,
  pageId: metaAdAccounts.pageId,
  pageName: metaAdAccounts.pageName,
  instagramUserId: metaAdAccounts.instagramUserId,
  instagramUsername: metaAdAccounts.instagramUsername,
  updatedAt: metaAdAccounts.updatedAt,
};
/**
 * A client account's Meta setup at a glance: the client's own connection (token hint, how it was made, expiry) and
 * the first linked ad account with its settings (the default one; listMetaAdAccounts has them all).
 */
export type MetaLink = {
  id: string;
  agencyId: string;
  subAccountId: string;
  /** The first linked ad account (null: none linked yet). */
  adAccountId: string | null;
  accountName: string | null;
  resultType: string;
  resultEvents: string[];
  campaignFilter: string | null;
  tokenHint: string | null;
  /** system_user (pasted) or facebook_login; null with no own token. */
  tokenSource: string | null;
  tokenExpiresAt: Date | null;
  pageId: string | null;
  pageName: string | null;
  instagramUserId: string | null;
  instagramUsername: string | null;
  updatedAt: Date;
};

type FirstAccount = Pick<MetaLink, "subAccountId" | "agencyId" | "adAccountId" | "accountName" | "resultType" | "resultEvents" | "campaignFilter" | "pageId" | "pageName" | "instagramUserId" | "instagramUsername" | "updatedAt">;
const mergeLink = (conn: Pick<MetaLink, "id" | "agencyId" | "subAccountId" | "tokenHint" | "tokenSource" | "tokenExpiresAt" | "updatedAt"> | undefined, acc: FirstAccount | undefined): MetaLink | null => {
  if (!conn && !acc) return null;
  return {
    id: conn?.id ?? "",
    agencyId: (conn?.agencyId ?? acc?.agencyId)!,
    subAccountId: (conn?.subAccountId ?? acc?.subAccountId)!,
    adAccountId: acc?.adAccountId ?? null,
    accountName: acc?.accountName ?? null,
    resultType: acc?.resultType ?? "auto",
    resultEvents: acc?.resultEvents ?? [],
    campaignFilter: acc?.campaignFilter ?? null,
    tokenHint: conn?.tokenHint ?? null,
    tokenSource: conn?.tokenSource ?? null,
    tokenExpiresAt: conn?.tokenExpiresAt ?? null,
    pageId: acc?.pageId ?? null,
    pageName: acc?.pageName ?? null,
    instagramUserId: acc?.instagramUserId ?? null,
    instagramUsername: acc?.instagramUsername ?? null,
    updatedAt: (acc?.updatedAt ?? conn?.updatedAt)!,
  };
};

export async function getMetaLink(tx: UserTx, subAccountId: string): Promise<MetaLink | null> {
  const [[conn], [acc]] = await Promise.all([
    tx.select(linkColumns).from(metaAdLinks).where(eq(metaAdLinks.subAccountId, subAccountId)),
    tx.select(firstAccountColumns).from(metaAdAccounts).where(eq(metaAdAccounts.subAccountId, subAccountId)).orderBy(asc(metaAdAccounts.position), asc(metaAdAccounts.createdAt)).limit(1),
  ]);
  return mergeLink(conn, acc);
}

/** Every client account of an agency with a Meta connection or a linked ad account (the agency's Meta Ads page). */
export async function listAgencyMetaLinks(tx: UserTx, agencyId: string): Promise<MetaLink[]> {
  const [conns, accs] = await Promise.all([
    tx.select(linkColumns).from(metaAdLinks).where(eq(metaAdLinks.agencyId, agencyId)),
    tx.select(firstAccountColumns).from(metaAdAccounts).where(eq(metaAdAccounts.agencyId, agencyId)).orderBy(asc(metaAdAccounts.position), asc(metaAdAccounts.createdAt)),
  ]);
  const subs = [...new Set([...conns.map((c) => c.subAccountId), ...accs.map((a) => a.subAccountId)])];
  return subs.map((sub) => mergeLink(conns.find((c) => c.subAccountId === sub), accs.find((a) => a.subAccountId === sub))!);
}

export function configFromLink(link: Pick<MetaLink, "adAccountId" | "resultType" | "resultEvents" | "campaignFilter">): AdsConfig | null {
  if (!link.adAccountId) return null;
  return {
    accountId: link.adAccountId,
    mode: (["purchase", "schedule", "auto"] as const).find((m) => m === link.resultType) ?? "auto",
    ...parseResultEvents(link.resultEvents),
    campaignFilter: link.campaignFilter?.trim() || null,
  };
}

export const metaLinkInput = z.object({
  adAccountId: z.string().transform((v, ctx) => normalizeAccountId(v) ?? (ctx.addIssue({ code: "custom", message: "Pick an ad account" }), z.NEVER)),
  accountName: z.string().trim().max(200),
  resultType: z.enum(["purchase", "schedule", "auto"]),
  resultEvents: z.array(z.string().regex(/^(standard|cc:\d{1,30})$/)).max(30),
  campaignFilter: z.string().trim().max(200),
});

/**
 * Links an ad account (adds it to the client account's list, or updates it if it's already linked) with its result
 * settings. It's read with the client's own connection when they have one, else the agency's.
 */
export async function saveMetaLink(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, input: z.input<typeof metaLinkInput>, source?: "agency" | "client") {
  const v = metaLinkInput.parse(input);
  const own = source ?? ((await tx.select({ hint: metaAdLinks.tokenHint }).from(metaAdLinks).where(eq(metaAdLinks.subAccountId, scope.subAccountId)))[0]?.hint ? "client" : "agency");
  const values = { accountName: v.accountName || null, resultType: v.resultType, resultEvents: v.resultEvents, campaignFilter: v.campaignFilter || null, source: own };
  const [row] = await tx
    .insert(metaAdAccounts)
    .values({
      agencyId: scope.agencyId,
      subAccountId: scope.subAccountId,
      adAccountId: v.adAccountId,
      createdBy: scope.userId,
      position: sql`(select coalesce(max(position), -1) + 1 from public.meta_ad_accounts where sub_account_id = ${scope.subAccountId})`,
      ...values,
    })
    .onConflictDoUpdate({ target: [metaAdAccounts.subAccountId, metaAdAccounts.adAccountId], set: values })
    .returning({ id: metaAdAccounts.id })
    .catch(denied("Only admins can link an ad account."));
  return row!.id;
}

/** A client connects their own Meta token (checked with Meta first); their dashboard then uses it instead of the agency's. */
export async function saveClientMetaToken(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, token: string, fetchImpl: Fetch = fetch) {
  const v = metaConnectionInput.shape.token.parse(token);
  await assertClientMeta(tx, scope.subAccountId);
  const accounts = await listAdAccounts(new MetaClient(v, null, fetchImpl), true);
  const values = { encryptedToken: encryptSecret(v), tokenHint: v.slice(-4), tokenSource: "system_user", tokenExpiresAt: null, metaUserId: null };
  await tx
    .insert(metaAdLinks)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, createdBy: scope.userId, ...values })
    .onConflictDoUpdate({ target: metaAdLinks.subAccountId, set: values })
    .catch(denied("Only admins can connect Meta for this account."));
  await pruneClientAccounts(tx, scope.subAccountId, accounts.map((a) => a.id));
  return accounts.length;
}

/**
 * After the client's own Meta connection changes: their ad accounts that the new token can't see are unlinked (all of
 * them when the connection is removed: pass null). Accounts read with the agency's connection stay.
 */
export async function pruneClientAccounts(tx: UserTx, subAccountId: string, visible: string[] | null) {
  const own = and(eq(metaAdAccounts.subAccountId, subAccountId), eq(metaAdAccounts.source, "client"));
  await tx
    .delete(metaAdAccounts)
    .where(visible?.length ? and(own, notInArray(metaAdAccounts.adAccountId, visible)) : own)
    .catch(denied("Only admins can change the Meta connection."));
}

/** Back to the agency's connection: the ad accounts linked through the client's own connection are unlinked. */
export async function removeClientMetaToken(tx: UserTx, subAccountId: string) {
  await assertClientMeta(tx, subAccountId);
  await tx
    .update(metaAdLinks)
    .set({ encryptedToken: null, tokenHint: null, tokenSource: null, tokenExpiresAt: null, metaUserId: null, adAccountId: null, accountName: null, pageId: null, pageName: null, instagramUserId: null, instagramUsername: null })
    .where(eq(metaAdLinks.subAccountId, subAccountId))
    .catch(denied("Only admins can change the Meta connection."));
  await pruneClientAccounts(tx, subAccountId, null);
}

/** Unlinks every ad account of the client account (each can also be unlinked on its own: removeMetaAdAccount). */
export async function removeMetaLink(tx: UserTx, subAccountId: string) {
  await tx.delete(metaAdAccounts).where(eq(metaAdAccounts.subAccountId, subAccountId)).catch(denied("Only admins can unlink the ad account."));
}
