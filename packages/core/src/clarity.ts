import { claritySettings, claritySnapshots, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "./ai";
import { isPermissionDenied, UserFacingError } from "./errors";

/**
 * Microsoft Clarity (docs/CLARITY.md): a client account's Clarity project. Its tracking script loads on the account's
 * published pages on its own domains (`claritySnippet`, through app.published_page_tracking), and its Data Export API
 * token lets the server read the project's UX numbers once a day. Clarity allows 10 export calls a day per project, so
 * every call is claimed first (app.clarity_sync_claim: at most CLARITY_DAILY_CAP a day per token, a person's refresh once
 * per CLARITY_REFRESH_COOLDOWN_MINUTES) and the answers are kept as daily snapshots that Reporting reads (RLS).
 */

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Fetch = typeof fetch;
type Json = Record<string, unknown>;

/** A Clarity project id (Settings → Overview): letters and digits only, since it goes into the page's script. */
export const CLARITY_PROJECT_ID = /^[A-Za-z0-9]{6,24}$/;
/** Calls the server makes per token and UTC day, of the 10 Clarity allows (the rest is left for the client's own use). */
export const CLARITY_DAILY_CAP = 8;
/** One "Refresh" per account in this many minutes. */
export const CLARITY_REFRESH_COOLDOWN_MINUTES = 60;
const API_BASE = "https://www.clarity.ms/export-data/api/v1";

export const clarityProjectUrl = (projectId: string) => (CLARITY_PROJECT_ID.test(projectId) ? `https://clarity.microsoft.com/projects/view/${projectId}` : "https://clarity.microsoft.com/");
export const clarityHeatmapsUrl = (projectId: string) => (CLARITY_PROJECT_ID.test(projectId) ? `${clarityProjectUrl(projectId)}/heatmaps` : clarityProjectUrl(projectId));
export const clarityRecordingsUrl = (projectId: string) => (CLARITY_PROJECT_ID.test(projectId) ? `${clarityProjectUrl(projectId)}/impressions` : clarityProjectUrl(projectId));

/**
 * Microsoft's fixed Clarity snippet for a project. Not custom code: only a project id of letters and digits gets in (it's
 * checked here, in SQL and by the column's check), so it needs no funnels.custom_code permission. "" for anything else.
 */
export function claritySnippet(projectId: string | null | undefined): string {
  if (typeof projectId !== "string" || !CLARITY_PROJECT_ID.test(projectId)) return "";
  return [
    "<!-- Microsoft Clarity -->",
    `<script>(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,"clarity","script","${projectId}");</script>`,
  ].join("\n");
}

// ── The export API ───────────────────────────────────────────────────────────────────────────────────────────────────

export class ClarityError extends Error {
  constructor(
    message: string,
    readonly code: "token" | "rate_limited" | "invalid" | "network",
  ) {
    super(message);
  }
}

/** One call to project-live-insights (the last 1–3 days). `base` is for tests (CLARITY_API_URL). */
export async function fetchClarityInsights(token: string, opts: { numOfDays?: 1 | 2 | 3; fetch?: Fetch; base?: string } = {}): Promise<unknown> {
  const base = (opts.base ?? process.env.CLARITY_API_URL ?? API_BASE).replace(/\/+$/, "");
  const url = `${base}/project-live-insights?numOfDays=${opts.numOfDays ?? 1}`;
  let res: Response;
  try {
    res = await (opts.fetch ?? fetch)(url, { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new ClarityError("Couldn't reach Microsoft Clarity. It will be tried again.", "network");
  }
  if (res.status === 401 || res.status === 403) throw new ClarityError("Microsoft Clarity refused the API token. Generate a new one (Settings → Data Export) and save it here.", "token");
  if (res.status === 429) throw new ClarityError("Microsoft Clarity's daily limit for this project is used up (10 requests a day). It will be tried again tomorrow.", "rate_limited");
  if (!res.ok) throw new ClarityError(`Microsoft Clarity answered ${res.status}. It will be tried again.`, res.status >= 500 ? "network" : "invalid");
  try {
    return await res.json();
  } catch {
    throw new ClarityError("Microsoft Clarity's answer couldn't be read. It will be tried again.", "invalid");
  }
}

/** A share of sessions with a UX problem (dead clicks, rage clicks …): how many times, in how many sessions, and what share. */
export type ClarityIssue = { count: number; sessions: number; percent: number | null };
export type ClarityBreakdown = { name: string; sessions: number };
/** One snapshot, as stored (clarity_snapshots.metrics) and shown. */
export type ClarityMetrics = {
  sessions: number;
  botSessions: number;
  users: number;
  pagesPerSession: number | null;
  /** Average scroll depth, 0–100 (%). */
  scrollDepth: number | null;
  /** Average engagement per session in seconds: total and active time. */
  totalTime: number | null;
  activeTime: number | null;
  deadClicks: ClarityIssue;
  rageClicks: ClarityIssue;
  quickBacks: ClarityIssue;
  excessiveScroll: ClarityIssue;
  scriptErrors: ClarityIssue;
  errorClicks: ClarityIssue;
  pages: { url: string; visits: number }[];
  devices: ClarityBreakdown[];
  browsers: ClarityBreakdown[];
  os: ClarityBreakdown[];
  countries: ClarityBreakdown[];
  referrers: ClarityBreakdown[];
};

const TOP = 20;
const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const num = (v: unknown) => Math.max(numOrNull(v) ?? 0, 0);
const clean = (v: unknown, max = 300) =>
  String(v ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, max);
/** A field by any of its names, whatever their case (Clarity's docs and answers differ: distinctUserCount / distantUserCount, PagesPerSessionPercentage …). */
function field(o: Json, ...names: string[]): unknown {
  const keys = Object.keys(o);
  for (const n of names) {
    const k = keys.find((x) => x.toLowerCase() === n.toLowerCase());
    if (k !== undefined && o[k] !== undefined && o[k] !== null) return o[k];
  }
  return undefined;
}
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** Adds rows up (several rows when an answer is split by a dimension); a share is averaged by sessions. */
function issue(rows: Json[]): ClarityIssue {
  let count = 0;
  let sessions = 0;
  let weighted = 0;
  let weight = 0;
  for (const r of rows) {
    const s = num(field(r, "sessionsCount", "sessionCount"));
    const p = numOrNull(field(r, "sessionsWithMetricPercentage", "sessionsPercentage", "percentage"));
    count += num(field(r, "subTotal", "count", "total", "metricCount"));
    sessions += s;
    if (p !== null) {
      weighted += p * (s || 1);
      weight += s || 1;
    }
  }
  return { count, sessions, percent: weight ? Math.round((weighted / weight) * 100) / 100 : null };
}

function average(rows: Json[], names: string[], weightNames: string[] = ["totalSessionCount", "sessionsCount"]): number | null {
  let sum = 0;
  let weight = 0;
  for (const r of rows) {
    const v = numOrNull(field(r, ...names));
    if (v === null) continue;
    const w = num(field(r, ...weightNames)) || 1;
    sum += v * w;
    weight += w;
  }
  return weight ? Math.round((sum / weight) * 100) / 100 : null;
}

function breakdown(rows: Json[], nameFields: string[], countFields: string[]): ClarityBreakdown[] {
  const by = new Map<string, number>();
  for (const r of rows) {
    const name = clean(field(r, ...nameFields) ?? Object.values(r).find((v) => typeof v === "string")) || "(not set)";
    by.set(name, (by.get(name) ?? 0) + num(field(r, ...countFields)));
  }
  return [...by.entries()]
    .map(([name, sessions]) => ({ name, sessions }))
    .sort((a, b) => b.sessions - a.sessions)
    .slice(0, TOP);
}

/**
 * The export API's answer (an array of `{ metricName, information: [...] }`) as a snapshot. Numbers may come as strings;
 * unknown metrics are left out, missing ones are zero (counts) or null (averages). Throws ClarityError('invalid') for
 * an answer that isn't a list of metrics.
 */
export function parseClarityInsights(raw: unknown): ClarityMetrics {
  if (!Array.isArray(raw)) throw new ClarityError("Microsoft Clarity's answer wasn't a list of metrics.", "invalid");
  const by = new Map<string, Json[]>();
  for (const m of raw) {
    if (!isObj(m)) continue;
    const name = String(m.metricName ?? m.MetricName ?? "")
      .toLowerCase()
      .replace(/[^a-z]/g, "");
    const info = Array.isArray(m.information) ? m.information : Array.isArray(m.Information) ? m.Information : [];
    if (name) by.set(name, [...(by.get(name) ?? []), ...info.filter(isObj)]);
  }
  const rows = (...names: string[]) => names.flatMap((n) => by.get(n) ?? []);
  const traffic = rows("traffic");
  const sum = (names: string[]) => traffic.reduce((a, r) => a + num(field(r, ...names)), 0);
  const nameFields = ["name", "Device", "Browser", "OS", "Country", "Country/Region", "Url", "ReferrerUrl"];
  const countFields = ["sessionsCount", "sessionCount", "visitsCount", "count"];
  return {
    sessions: sum(["totalSessionCount", "sessionsCount"]),
    botSessions: sum(["totalBotSessionCount"]),
    users: sum(["distinctUserCount", "distantUserCount", "distinctUsersCount"]),
    pagesPerSession: average(traffic, ["pagesPerSessionPercentage", "pagesPerSession"]),
    scrollDepth: average(rows("scrolldepth"), ["averageScrollDepth", "scrollDepth"]),
    totalTime: average(rows("engagementtime"), ["totalTime"]),
    activeTime: average(rows("engagementtime"), ["activeTime"]),
    deadClicks: issue(rows("deadclickcount", "deadclicks")),
    rageClicks: issue(rows("rageclickcount", "rageclicks")),
    quickBacks: issue(rows("quickbackclick", "quickbacks", "quickbackclicks")),
    excessiveScroll: issue(rows("excessivescroll", "excessivescrolling")),
    scriptErrors: issue(rows("scripterrorcount", "scripterrors")),
    errorClicks: issue(rows("errorclickcount", "errorclicks")),
    pages: breakdown(rows("popularpages"), ["url", "page", "name"], ["visitsCount", "sessionsCount", "count"]).map((p) => ({ url: p.name.slice(0, 500), visits: p.sessions })),
    devices: breakdown(rows("device"), nameFields, countFields),
    browsers: breakdown(rows("browser"), nameFields, countFields),
    os: breakdown(rows("os"), nameFields, countFields),
    countries: breakdown(rows("country", "countryregion"), nameFields, countFields),
    referrers: breakdown(rows("referrerurl", "referrer"), nameFields, countFields),
  };
}

/** A stored snapshot read back (older ones may miss fields). */
export function clarityMetricsFrom(stored: unknown): ClarityMetrics {
  const m = isObj(stored) ? stored : {};
  const iss = (v: unknown): ClarityIssue => (isObj(v) ? { count: num(v.count), sessions: num(v.sessions), percent: numOrNull(v.percent) } : { count: 0, sessions: 0, percent: null });
  const list = (v: unknown) => (Array.isArray(v) ? v.filter(isObj).map((r) => ({ name: clean(r.name), sessions: num(r.sessions) })) : []);
  return {
    sessions: num(m.sessions),
    botSessions: num(m.botSessions),
    users: num(m.users),
    pagesPerSession: numOrNull(m.pagesPerSession),
    scrollDepth: numOrNull(m.scrollDepth),
    totalTime: numOrNull(m.totalTime),
    activeTime: numOrNull(m.activeTime),
    deadClicks: iss(m.deadClicks),
    rageClicks: iss(m.rageClicks),
    quickBacks: iss(m.quickBacks),
    excessiveScroll: iss(m.excessiveScroll),
    scriptErrors: iss(m.scriptErrors),
    errorClicks: iss(m.errorClicks),
    pages: Array.isArray(m.pages) ? m.pages.filter(isObj).map((r) => ({ url: clean(r.url, 500), visits: num(r.visits) })) : [],
    devices: list(m.devices),
    browsers: list(m.browsers),
    os: list(m.os),
    countries: list(m.countries),
    referrers: list(m.referrers),
  };
}

// ── Settings (as the person: RLS, the account's admins write) ────────────────────────────────────────────────────────

export type ClaritySettings = {
  projectId: string;
  enabled: boolean;
  /** The saved token's last 4 characters, or null when there's no token (only the script loads). */
  tokenHint: string | null;
  syncedAt: Date | null;
  lastManualAt: Date | null;
  retryAt: Date | null;
  error: string | null;
};

export async function getClaritySettings(tx: UserTx, subAccountId: string): Promise<ClaritySettings | null> {
  const [r] = await tx
    .select({
      projectId: claritySettings.projectId,
      enabled: claritySettings.enabled,
      tokenHint: claritySettings.tokenHint,
      syncedAt: claritySettings.syncedAt,
      lastManualAt: claritySettings.lastManualAt,
      retryAt: claritySettings.retryAt,
      error: claritySettings.error,
    })
    .from(claritySettings)
    .where(eq(claritySettings.subAccountId, z.string().uuid().parse(subAccountId)));
  return r ?? null;
}

export const claritySettingsInput = z.object({
  projectId: z.string().trim().max(100),
  /** Blank keeps the saved token. */
  token: z.string().trim().max(4000).optional(),
  enabled: z.boolean().default(true),
});

const ADMIN_ONLY = "Only admins of this account can set up Microsoft Clarity.";
const tokenKeyOf = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

/**
 * Saves the account's Clarity project (and, when given, a new API token: encrypted, with its last 4 characters and its
 * hash for the call count). Admins only (RLS). A new project or token starts the sync over (a trigger).
 */
export async function saveClaritySettings(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId?: string | null }, input: z.input<typeof claritySettingsInput>): Promise<ClaritySettings> {
  const data = claritySettingsInput.parse(input);
  if (!CLARITY_PROJECT_ID.test(data.projectId)) throw new UserFacingError("A Clarity Project ID is 6 to 24 letters and digits, like abcd1234ef (Clarity → Settings → Overview).");
  const token = data.token ?? "";
  if (token && (token.length < 20 || /\s/.test(token))) throw new UserFacingError("That doesn't look like a Clarity API token. Copy it again from Clarity → Settings → Data Export.");
  const tokenFields = token ? { encryptedToken: encryptSecret(token), tokenHint: token.slice(-4), tokenKey: tokenKeyOf(token) } : {};
  try {
    const rows = await tx
      .update(claritySettings)
      .set({ projectId: data.projectId, enabled: data.enabled, ...tokenFields })
      .where(eq(claritySettings.subAccountId, scope.subAccountId))
      .returning({ subAccountId: claritySettings.subAccountId });
    if (!rows[0]) {
      const [exists] = await tx.select({ id: claritySettings.subAccountId }).from(claritySettings).where(eq(claritySettings.subAccountId, scope.subAccountId));
      if (exists) throw new UserFacingError(ADMIN_ONLY);
      await tx.insert(claritySettings).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, projectId: data.projectId, enabled: data.enabled, createdBy: scope.userId ?? null, ...tokenFields });
    }
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(ADMIN_ONLY);
    throw error;
  }
  const saved = await getClaritySettings(tx, scope.subAccountId);
  if (!saved) throw new UserFacingError(ADMIN_ONLY);
  return saved;
}

/** Removes the account's Clarity project, token and stored numbers (the script stops loading). Admins only (RLS). */
export async function disconnectClarity(tx: UserTx, subAccountId: string): Promise<void> {
  try {
    const rows = await tx.delete(claritySettings).where(eq(claritySettings.subAccountId, subAccountId)).returning({ id: claritySettings.subAccountId });
    if (!rows[0]) throw new UserFacingError("Microsoft Clarity isn't set up on this account, or only its admins can disconnect it.");
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(ADMIN_ONLY);
    throw error;
  }
}

// ── The sync (service role) ──────────────────────────────────────────────────────────────────────────────────────────

export type ClarityRefresh =
  | { status: "ok" }
  | { status: "none" | "fresh" }
  | { status: "cooldown" | "quota"; waitSeconds: number }
  | { status: "error"; message: string };

type Claim = { status: string; project_id: string | null; encrypted_token: string | null; wait_seconds: number };

/** Minutes the daily sync waits after an error: a refused token a day, Clarity's own limit until after midnight UTC. */
export function clarityRetryMinutes(error: ClarityError, now = new Date()): number {
  if (error.code === "token") return 1440;
  if (error.code === "rate_limited") {
    const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 15);
    return Math.min(Math.max(Math.ceil((midnight - now.getTime()) / 60_000), 60), 1440);
  }
  return error.code === "invalid" ? 360 : 180;
}

/** Claims one call for an account (`manual`: a person's refresh) and, if allowed, reads Clarity and saves today's snapshot. */
export async function syncClarityAccount(run: Run, subAccountId: string, opts: { manual?: boolean; fetch?: Fetch; base?: string; now?: Date } = {}): Promise<ClarityRefresh> {
  const manual = opts.manual === true;
  const [claim] = await run((tx) =>
    tx.execute<Claim>(sql`select * from app.clarity_sync_claim(${subAccountId}::uuid, ${manual}, ${CLARITY_DAILY_CAP}, ${CLARITY_REFRESH_COOLDOWN_MINUTES})`),
  );
  if (!claim || claim.status === "none" || claim.status === "fresh") return { status: claim?.status === "fresh" ? "fresh" : "none" };
  if (claim.status === "cooldown" || claim.status === "quota") return { status: claim.status, waitSeconds: Number(claim.wait_seconds) || 60 };
  const projectId = claim.project_id ?? "";
  try {
    if (!claim.encrypted_token) throw new ClarityError("No API token is saved.", "token");
    let token: string;
    try {
      token = decryptSecret(claim.encrypted_token);
    } catch {
      throw new ClarityError("The saved API token can't be read any more. Save it again.", "token");
    }
    const metrics = parseClarityInsights(await fetchClarityInsights(token, { numOfDays: 1, fetch: opts.fetch, base: opts.base }));
    await run((tx) => tx.execute(sql`select app.clarity_sync_save(${subAccountId}::uuid, ${projectId}, ${JSON.stringify(metrics)}::jsonb, 1)`));
    return { status: "ok" };
  } catch (error) {
    const e = error instanceof ClarityError ? error : new ClarityError("Couldn't save Microsoft Clarity's numbers. It will be tried again.", "network");
    if (!(error instanceof ClarityError)) console.error("clarity sync failed", error instanceof Error ? error.message : "error");
    await run((tx) => tx.execute(sql`select app.clarity_sync_fail(${subAccountId}::uuid, ${projectId}, ${e.message}, ${clarityRetryMinutes(e, opts.now)})`)).catch(() => undefined);
    return { status: "error", message: e.message };
  }
}

export type ClaritySyncResult = { accounts: number; failed: number };

/** The jobs tick: accounts whose numbers are a day old, one call each (at most once a day automatically). */
export async function runClaritySync(run: Run, opts: { limit?: number; deadline?: number; fetch?: Fetch; base?: string } = {}): Promise<ClaritySyncResult> {
  const out: ClaritySyncResult = { accounts: 0, failed: 0 };
  const due = await run((tx) => tx.execute<{ sub_account_id: string }>(sql`select sub_account_id from app.clarity_sync_due(${opts.limit ?? 5})`));
  for (const d of due) {
    if (opts.deadline && Date.now() > opts.deadline) break;
    const r = await syncClarityAccount(run, d.sub_account_id, { fetch: opts.fetch, base: opts.base });
    if (r.status === "ok") out.accounts += 1;
    else if (r.status === "error") out.failed += 1;
  }
  return out;
}

// ── Reading (as the person: RLS, Reporting) ──────────────────────────────────────────────────────────────────────────

export type ClaritySnapshot = { day: string; syncedAt: Date; metrics: ClarityMetrics };
export type ClarityReport = {
  latest: ClaritySnapshot | null;
  /** The snapshot before the latest one (for the cards' change), if any. */
  previous: ClaritySnapshot | null;
  /** Oldest first: sessions, users and the main issues per stored day. */
  history: { day: string; sessions: number; users: number; deadClicks: number | null; rageClicks: number | null; quickBacks: number | null }[];
};

/** The account's stored Clarity days for its current project, the last `days` of them (RLS: Reporting). */
export async function clarityReport(tx: UserTx, subAccountId: string, projectId: string, opts: { days?: number } = {}): Promise<ClarityReport> {
  const limit = Math.min(Math.max(opts.days ?? 30, 1), 400);
  const rows = await tx
    .select({ day: claritySnapshots.day, syncedAt: claritySnapshots.syncedAt, metrics: claritySnapshots.metrics })
    .from(claritySnapshots)
    .where(and(eq(claritySnapshots.subAccountId, subAccountId), eq(claritySnapshots.projectId, projectId)))
    .orderBy(desc(claritySnapshots.day))
    .limit(limit);
  const snaps = rows.map((r) => ({ day: String(r.day), syncedAt: r.syncedAt, metrics: clarityMetricsFrom(r.metrics) }));
  return {
    latest: snaps[0] ?? null,
    previous: snaps[1] ?? null,
    history: snaps
      .slice()
      .reverse()
      .map((s) => ({ day: s.day, sessions: s.metrics.sessions, users: s.metrics.users, deadClicks: s.metrics.deadClicks.percent, rageClicks: s.metrics.rageClicks.percent, quickBacks: s.metrics.quickBacks.percent })),
  };
}
