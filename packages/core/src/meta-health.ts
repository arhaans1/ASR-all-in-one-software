import { sql } from "drizzle-orm";
import { z } from "zod";
import type { UserTx } from "@asr/db";
import { capiEndpoint, type CapiDeps, isTokenRejected, maskSecrets } from "./meta-capi";
import { getMetaDatasetSecret, listMetaDatasets, type MetaDatasetRow } from "./meta-datasets";
import { getSiteTracking } from "./tracking-code";
import { UserFacingError } from "./errors";

/**
 * Tracking health (Pages → Tracking, MCP get_tracking_health): whether Meta is getting the account's events, from the
 * event log. Reads as the signed-in admin (RLS: the event log is for people who manage the client account). Changes
 * nothing: the test event code and the datasets are the admin's to change.
 */

export type DatasetHealth = {
  id: string;
  name: string;
  pixelId: string;
  enabled: boolean;
  hasToken: boolean;
  testEventCode: string | null;
  /** The default for every published page (Pages → Tracking → Every page). */
  isDefault: boolean;
  /** Used by the default or by a published funnel. */
  inUse: boolean;
  lastSentAt: Date | null;
  lastFailedAt: Date | null;
  lastError: string | null;
  /** Failed sends in the last 7 days since the last one Meta accepted. */
  failuresSinceSent: number;
  /** The latest failure (after the last accepted event) was Meta rejecting the token. */
  tokenRejected: boolean;
};

export type TrackingHealthCheck = { key: "default_dataset" | "funnels" | "test_code" | "token" | "sending"; ok: boolean; label: string; detail: string };

export type TrackingHealth = {
  defaultDatasetId: string | null;
  datasets: DatasetHealth[];
  /** Published funnels whose pages load no Pixel and send no events (no dataset of their own and no default). */
  funnelsWithoutDataset: { id: string; name: string }[];
  checks: TrackingHealthCheck[];
  /** Problems to show as a banner: a rejected token, sends that keep failing. */
  alerts: string[];
};

/** Sends that failed in a row (since the last accepted one) before Tracking shows an alert. */
export const META_FAILURE_ALERT = 3;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_TEXT = /access token|oauth|session has expired|session is invalid|has not authorized/i;

type LogRow = { id: string; last_sent: string | null; last_failed: string | null; error: string | null; http_status: number | null; error_code: number | null; failures: number | string };

export async function metaTrackingHealth(tx: UserTx, subAccountId: string, now = new Date()): Promise<TrackingHealth> {
  const [datasets, site] = await Promise.all([listMetaDatasets(tx, subAccountId), getSiteTracking(tx, subAccountId)]);
  const logs = await tx.execute<LogRow>(sql`
    select d.id,
      s.last_sent, f.created_at as last_failed, f.error, f.http_status, f.error_code,
      (select count(*) from public.meta_event_log l
        where l.dataset_id = d.id and l.status = 'failed' and l.created_at > now() - interval '7 days'
          and l.created_at > coalesce(s.last_sent, '-infinity'::timestamptz)) as failures
    from public.meta_datasets d
    left join lateral (select max(l.created_at) as last_sent from public.meta_event_log l where l.dataset_id = d.id and l.status = 'sent') s on true
    left join lateral (select l.created_at, l.error, l.http_status, l.error_code from public.meta_event_log l
      where l.dataset_id = d.id and l.status = 'failed' order by l.created_at desc limit 1) f on true
    where d.sub_account_id = ${subAccountId}::uuid`);
  const funnels = await tx.execute<{ id: string; name: string; ds: string | null }>(
    sql`select f.id, f.name, nullif(f.settings ->> 'metaDatasetId', '') as ds from public.funnels f where f.sub_account_id = ${subAccountId}::uuid and f.status = 'published' order by f.name`,
  );
  return summarizeTrackingHealth({ datasets, defaultDatasetId: site.metaDatasetId || null, logs: [...logs], funnels: [...funnels], now });
}

/** The health from what was read (pure, for tests). */
export function summarizeTrackingHealth(input: {
  datasets: MetaDatasetRow[];
  defaultDatasetId: string | null;
  logs: LogRow[];
  funnels: { id: string; name: string; ds: string | null }[];
  now?: Date;
}): TrackingHealth {
  const now = input.now ?? new Date();
  const byId = new Map(input.datasets.map((d) => [d.id, d]));
  const live = (id: string | null | undefined) => (id && UUID.test(id) && byId.get(id)?.enabled ? id : null);
  const defaultId = input.defaultDatasetId && byId.has(input.defaultDatasetId) ? input.defaultDatasetId : null;
  const liveDefault = live(defaultId);
  const used = new Set<string>(liveDefault ? [liveDefault] : []);
  const funnelsWithoutDataset: { id: string; name: string }[] = [];
  for (const f of input.funnels) {
    const ds = live(f.ds) ?? liveDefault;
    if (ds) used.add(ds);
    else funnelsWithoutDataset.push({ id: f.id, name: f.name });
  }
  const logs = new Map(input.logs.map((l) => [l.id, l]));
  const datasets: DatasetHealth[] = input.datasets.map((d) => {
    const l = logs.get(d.id);
    const lastSentAt = l?.last_sent ? new Date(l.last_sent) : null;
    const lastFailedAt = l?.last_failed ? new Date(l.last_failed) : null;
    const failedLast = Boolean(lastFailedAt && (!lastSentAt || lastFailedAt > lastSentAt));
    const tokenRejected = failedLast && (isTokenRejected({ status: l?.http_status ?? null, code: l?.error_code ?? null }) || (l?.error_code == null && TOKEN_TEXT.test(l?.error ?? "")));
    return {
      id: d.id,
      name: d.name,
      pixelId: d.pixelId,
      enabled: d.enabled,
      hasToken: d.hasToken,
      testEventCode: d.testEventCode,
      isDefault: d.id === defaultId,
      inUse: used.has(d.id),
      lastSentAt,
      lastFailedAt,
      lastError: l?.error ?? null,
      failuresSinceSent: Number(l?.failures ?? 0),
      tokenRejected,
    };
  });
  const inUse = datasets.filter((d) => d.inUse);
  const def = datasets.find((d) => d.isDefault) ?? null;
  const names = (list: { name: string }[]) => list.slice(0, 5).map((x) => x.name).join(", ") + (list.length > 5 ? ` and ${list.length - 5} more` : "");
  const ago = (d: Date) => {
    const h = Math.round((now.getTime() - d.getTime()) / 3_600_000);
    return h < 1 ? "within the last hour" : h < 48 ? `${h} hour${h === 1 ? "" : "s"} ago` : `${Math.round(h / 24)} days ago`;
  };

  const checks: TrackingHealthCheck[] = [];
  checks.push(
    !def
      ? { key: "default_dataset", ok: false, label: "Default dataset for all published pages", detail: input.datasets.length ? "None chosen: pages that are not in a funnel with its own dataset load no Pixel and send no events." : "Add a dataset first." }
      : !def.enabled
        ? { key: "default_dataset", ok: false, label: "Default dataset for all published pages", detail: `${def.name} is switched off.` }
        : { key: "default_dataset", ok: true, label: "Default dataset for all published pages", detail: `${def.name} (${def.pixelId}).` },
  );
  checks.push(
    funnelsWithoutDataset.length
      ? { key: "funnels", ok: false, label: "Published funnels have a dataset", detail: `No dataset (and no default): ${names(funnelsWithoutDataset)}.` }
      : { key: "funnels", ok: true, label: "Published funnels have a dataset", detail: input.funnels.length ? `All ${input.funnels.length} published funnel${input.funnels.length === 1 ? "" : "s"}.` : "No published funnels yet." },
  );
  const testing = inUse.filter((d) => d.testEventCode);
  checks.push(
    testing.length
      ? { key: "test_code", ok: false, label: "Test event code off", detail: `Still on for ${names(testing)}: events also show under Test events. Remove the code before ads run.` }
      : { key: "test_code", ok: true, label: "Test event code off", detail: inUse.length ? "No dataset in use has one." : "No dataset in use yet." },
  );
  const badToken = inUse.filter((d) => !d.hasToken || d.tokenRejected);
  checks.push(
    badToken.length
      ? { key: "token", ok: false, label: "Conversions API token works", detail: badToken.map((d) => `${d.name}: ${d.hasToken ? "Meta rejected the token, generate a new one" : "no token"}`).join("; ") + "." }
      : { key: "token", ok: inUse.length > 0, label: "Conversions API token works", detail: inUse.length ? "No rejected token in the latest sends. Use Check token to ask Meta now." : "No dataset in use yet." },
  );
  const lastSent = inUse.map((d) => d.lastSentAt).filter((d): d is Date => Boolean(d)).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  const failing = inUse.filter((d) => d.failuresSinceSent >= META_FAILURE_ALERT);
  checks.push(
    failing.length
      ? { key: "sending", ok: false, label: "Events reaching Meta", detail: `Sends keep failing for ${names(failing)}${failing[0]!.lastError ? `: ${failing[0]!.lastError}` : ""}.` }
      : lastSent
        ? { key: "sending", ok: true, label: "Events reaching Meta", detail: `Last event accepted ${ago(lastSent)}.` }
        : { key: "sending", ok: false, label: "Events reaching Meta", detail: "No event accepted by Meta yet." },
  );

  const alerts: string[] = [];
  for (const d of datasets.filter((x) => x.enabled && x.tokenRejected)) alerts.push(`Meta rejected the Conversions API token of ${d.name}: events aren't reaching Meta. Generate a new token in Events Manager and paste it here.`);
  for (const d of datasets.filter((x) => x.enabled && !x.tokenRejected && x.failuresSinceSent >= META_FAILURE_ALERT))
    alerts.push(`${d.failuresSinceSent} events to ${d.name} failed in a row${d.lastError ? ` (${d.lastError})` : ""}. See Recent events below.`);
  return { defaultDatasetId: defaultId, datasets, funnelsWithoutDataset, checks, alerts };
}

// ── Check token ───────────────────────────────────────────────────────────────────────────────

type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
export type MetaTokenCheck = { ok: true; datasetName: string | null } | { ok: false; error: string; tokenRejected: boolean };

/**
 * "Check token": asks Meta for the dataset with its token (a read, no event is sent and nothing is saved). `user` runs
 * as the signed-in person, who must manage the client account; `service` reads the token, which never leaves here.
 */
export async function checkMetaDatasetToken(run: { user: Runner; service: Runner }, subAccountId: string, id: string, deps: CapiDeps = {}): Promise<MetaTokenCheck> {
  const datasetId = z.string().uuid().parse(id);
  const [allowed] = await run.user((tx) => tx.execute<{ ok: boolean | null }>(sql`select app.can_manage_sub_account(${subAccountId}::uuid) as ok`));
  if (allowed?.ok !== true) throw new UserFacingError("Only admins of this client account can check its datasets.");
  const secret = await run.service((tx) => getMetaDatasetSecret(tx, datasetId));
  if (!secret || secret.subAccountId !== subAccountId) throw new UserFacingError("That dataset isn't in this client account.");
  if (!secret.token) return { ok: false, error: "No Conversions API token saved.", tokenRejected: false };
  const url = capiEndpoint(secret.pixelId, deps.env).replace(/\/events$/, "?fields=id,name");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 10_000);
  try {
    // The token goes in the Authorization header, never the address.
    const res = await (deps.fetch ?? fetch)(url, { headers: { authorization: `Bearer ${secret.token}` }, signal: controller.signal, redirect: "error" });
    const json = (await res.json().catch(() => ({}))) as { id?: string; name?: string; error?: { message?: string; code?: number } };
    if (res.ok && !json.error && json.id === secret.pixelId) return { ok: true, datasetName: typeof json.name === "string" ? json.name.slice(0, 100) : null };
    const code = json.error?.code ?? null;
    return { ok: false, error: maskSecrets(json.error?.message || `Meta answered ${res.status}`, secret.token), tokenRejected: isTokenRejected({ status: res.status, code }) };
  } catch (error) {
    return { ok: false, error: (error as { name?: string }).name === "AbortError" ? "Meta didn't answer within 10 seconds." : "Couldn't reach Meta.", tokenRejected: false };
  } finally {
    clearTimeout(timer);
  }
}
