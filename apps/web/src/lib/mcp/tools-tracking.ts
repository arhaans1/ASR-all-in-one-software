import "server-only";
import {
  checkMetaDatasetToken,
  getFunnel,
  getSiteGa4MeasurementId,
  getSiteTracking,
  setSiteGa4MeasurementId,
  listMetaDatasets,
  metaTrackingHealth,
  saveFunnelTracking,
  saveMetaDataset,
  saveSiteTracking,
  sendMetaTestEvent,
  setDefaultMetaDataset,
  setMetaDatasetEnabled,
  trackingCoverage,
  UserFacingError,
  type TrackingCoverageCounts,
  type TrackingSettings,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

const ADMIN_ONLY = "Only admins can change tracking.";

const autoEventsShape = z
  .object({
    lead: z.boolean().optional(),
    schedule: z.boolean().optional(),
    purchase: z.boolean().optional(),
    subscription: z.boolean().optional(),
    registration: z.boolean().optional(),
    view_content: z.boolean().optional(),
    names: z.record(z.string(), z.string().max(50)).optional().describe('Send an event under another name, e.g. { "Purchase": "CourseBought" } (Purchase, Schedule, Subscribe, StartTrial, CompleteRegistration)'),
  })
  .describe("Automatic Meta events (Pixel + Conversions API, one event id). Switches left out stay as they are; untouched switches are on when there's a dataset, except view_content");

/**
 * Meta tracking as tools: the Tracking page (Funnels → Tracking) and a funnel's Tracking tab. Admin-only like the
 * app, run as the person (row-level security; head / body code also needs the custom-code permission, checked by the
 * database), and the audit trigger logs changes. The Conversions API token is write-only: stored encrypted, never
 * returned (only has_token).
 */
export function trackingTools(tool: ToolFn, ctx: McpCtx) {
  async function access(subAccountId: string | undefined, admin: boolean) {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, "funnels", admin ? { admin: ADMIN_ONLY } : {});
    return a;
  }

  const datasetOut = (d: Awaited<ReturnType<typeof listMetaDatasets>>[number]) => ({ id: d.id, name: d.name, pixel_id: d.pixelId, has_token: d.hasToken, test_event_code: d.testEventCode, enabled: d.enabled, last_test_status: d.lastTestStatus });

  async function trackingOut(tx: UserTx, sub: string, funnelId?: string) {
    const datasets = await listMetaDatasets(tx, sub);
    const view = (t: Pick<TrackingSettings, "metaDatasetId" | "headCode" | "bodyCode" | "autoEvents">) => {
      const d = datasets.find((x) => x.id === t.metaDatasetId);
      return { meta_dataset: d ? { id: d.id, name: d.name, pixel_id: d.pixelId } : null, head_code: t.headCode, body_code: t.bodyCode, auto_events: t.autoEvents };
    };
    const site = { ...view(await getSiteTracking(tx, sub)), ga4_measurement_id: await getSiteGa4MeasurementId(tx, sub) };
    if (!funnelId) return { site, url: `${ctx.origin}/s/${sub}/pages/tracking` };
    const f = await getFunnel(tx, sub, funnelId);
    if (!f) throw new UserFacingError("No funnel with that id in this client account.");
    const funnel = view(f.settings);
    return { site, funnel: { ...funnel, uses_site_dataset: !f.settings.metaDatasetId }, url: `${ctx.origin}/s/${sub}/funnels/${funnelId}?tab=tracking` };
  }

  tool(
    "save_meta_dataset",
    "Add a Meta dataset (pixel) to a client account, or change one: name, the dataset (pixel) id from Events Manager, the Conversions API token (write-only: stored encrypted and never shown again; leave out to keep the saved one), a test event code, on/off. Idempotent by pixel id: the same pixel is updated (created: false). Then use set_tracking to load it on the site or a funnel, and send_meta_test_event to check it.",
    {
      ...subArg,
      pixel_id: z.string().trim().regex(/^[0-9]{5,20}$/, "The dataset ID is the number shown in Events Manager (5 to 20 digits)"),
      name: z.string().trim().min(1).max(60).optional().describe("Default: Meta pixel <id>"),
      conversions_api_token: z.string().trim().min(20).max(1000).optional().describe("Events Manager → Settings → Conversions API → Generate access token"),
      test_event_code: z.string().trim().max(40).nullable().optional().describe("e.g. TEST12345 (Events Manager → Test events); null clears it"),
      enabled: z.boolean().optional(),
    },
    async ({ sub_account_id, pixel_id, name, conversions_api_token, test_event_code, enabled }) => {
      const a = await access(sub_account_id, true);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const existing = (await listMetaDatasets(tx, sub)).find((d) => d.pixelId === pixel_id);
        const id = await saveMetaDataset(
          tx,
          a.scope,
          {
            name: name ?? existing?.name ?? `Meta pixel ${pixel_id}`,
            pixelId: pixel_id,
            token: conversions_api_token ?? "",
            testEventCode: test_event_code !== undefined ? (test_event_code ?? "") : (existing?.testEventCode ?? ""),
          },
          existing?.id,
        );
        if (enabled !== undefined) await setMetaDatasetEnabled(tx, sub, id, enabled);
        const d = (await listMetaDatasets(tx, sub)).find((x) => x.id === id)!;
        return { created: !existing, ...datasetOut(d), url: `${ctx.origin}/s/${sub}/pages/tracking` };
      });
    },
  );

  tool(
    "send_meta_test_event",
    "Send a test PageView to a Meta dataset with its Conversions API token and test event code, to check the setup. With a test event code it shows under Events Manager → Test events. The token is never returned.",
    { ...subArg, dataset_id: z.uuid() },
    async ({ sub_account_id, dataset_id }) => {
      const a = await access(sub_account_id, true);
      const result = await sendMetaTestEvent({ user: (fn) => ctx.as(fn), service: (fn) => ctx.service(fn) }, a.scope.subAccountId, dataset_id);
      return result.ok
        ? { ok: true, events_received: result.eventsReceived, test_event_code: result.testEventCode, fbtrace_id: result.fbtraceId }
        : { ok: false, error: `Meta didn't accept the test event: ${result.error}`, fbtrace_id: result.fbtraceId ?? null };
    },
  );

  tool(
    "get_tracking_health",
    "Tracking health of a client account (Pages → Tracking): a checklist (default dataset for all published pages, published funnels without a dataset, test event code still on, Conversions API token, last event Meta accepted), alerts (a rejected token, sends that keep failing) and each dataset's state: default, in use, last accepted and failed send, failures since, last error. Admins only; changes nothing.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await access(sub_account_id, true);
      const h = await ctx.as((tx) => metaTrackingHealth(tx, a.scope.subAccountId));
      const iso = (d: Date | null) => (d ? d.toISOString() : null);
      return {
        default_dataset_id: h.defaultDatasetId,
        checks: h.checks,
        alerts: h.alerts,
        funnels_without_dataset: h.funnelsWithoutDataset,
        datasets: h.datasets.map((d) => ({
          id: d.id,
          name: d.name,
          pixel_id: d.pixelId,
          enabled: d.enabled,
          has_token: d.hasToken,
          test_event_code: d.testEventCode,
          is_default: d.isDefault,
          in_use: d.inUse,
          last_sent_at: iso(d.lastSentAt),
          last_failed_at: iso(d.lastFailedAt),
          last_error: d.lastError,
          failures_since_sent: d.failuresSinceSent,
          token_rejected: d.tokenRejected,
        })),
        url: `${ctx.origin}/s/${a.scope.subAccountId}/pages/tracking`,
      };
    },
    { readOnly: true },
  );

  tool(
    "check_meta_token",
    "Check a Meta dataset's Conversions API token: asks Meta for the dataset with it (no event is sent, nothing is saved). Says whether Meta rejected it (expired or revoked: generate a new one in Events Manager). The token is never returned.",
    { ...subArg, dataset_id: z.uuid() },
    async ({ sub_account_id, dataset_id }) => {
      const a = await access(sub_account_id, true);
      const r = await checkMetaDatasetToken({ user: (fn) => ctx.as(fn), service: (fn) => ctx.service(fn) }, a.scope.subAccountId, dataset_id);
      return r.ok ? { ok: true, dataset_name: r.datasetName } : { ok: false, token_rejected: r.tokenRejected, error: r.error };
    },
    { readOnly: true },
  );

  tool(
    "set_default_meta_dataset",
    "Make a Meta dataset the default for every published page of a client account (its Pixel loads and events go to it, unless the page's funnel picks another dataset). null removes the default. Changes only the default; head / body code and automatic events stay.",
    { ...subArg, dataset_id: z.uuid().nullable() },
    async ({ sub_account_id, dataset_id }) => {
      const a = await access(sub_account_id, true);
      await ctx.as((tx) => setDefaultMetaDataset(tx, a.scope, dataset_id));
      return { ok: true, default_dataset_id: dataset_id };
    },
  );

  tool(
    "get_tracking",
    "What a client account's published pages load: the site-wide Meta dataset (pixel), head / body code, automatic Meta events and its own GA4 Measurement ID (null: the linked GA4 property's), and, with funnel_id, that funnel's own (a funnel without a dataset uses the site's).",
    { ...subArg, funnel_id: z.uuid().optional() },
    async ({ sub_account_id, funnel_id }) => {
      const a = await access(sub_account_id, false);
      return ctx.as((tx) => trackingOut(tx, a.scope.subAccountId, funnel_id));
    },
    { readOnly: true },
  );

  tool(
    "get_tracking_coverage",
    "How well leads are tracked, per day (the client account's time zone, newest first) and in total: contacts added, how many came from Meta (Facebook / Instagram), and how many carry the campaign, ad set and ad (names and ids), placement, fbc, fbp, an email and a phone. Use it to check tracking before and while ads run.",
    { ...subArg, days: z.number().int().min(1).max(90).default(14).describe("How many days back, today included") },
    async ({ sub_account_id, days }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "contacts");
      return ctx.as(async (tx) => {
        const c = await trackingCoverage(tx, a.scope.subAccountId, days);
        const out = (d: TrackingCoverageCounts) => ({
          leads: d.leads,
          from_meta: d.fromMeta,
          campaign: d.campaign,
          adset: d.adset,
          ad: d.ad,
          campaign_id: d.campaignId,
          adset_id: d.adsetId,
          ad_id: d.adId,
          placement: d.placement,
          fbc: d.fbc,
          fbp: d.fbp,
          email: d.email,
          phone: d.phone,
        });
        return { time_zone: c.timeZone, totals: out(c.totals), days: c.days.map((d) => ({ day: d.day, ...out(d) })) };
      });
    },
    { readOnly: true },
  );

  tool(
    "set_tracking",
    "Set the Meta dataset (pixel), head / body code (e.g. Microsoft Clarity, Google tag), automatic Meta events and (site-wide only) the GA4 Measurement ID for the whole site, or for one funnel with funnel_id. Only what's passed changes. meta_dataset_id null: none on the site, or the site's dataset for a funnel. Code runs only on the client's own verified domain, and changing it needs the custom-code permission.",
    {
      ...subArg,
      funnel_id: z.uuid().optional().describe("Leave out for site-wide"),
      meta_dataset_id: z.uuid().nullable().optional().describe("From save_meta_dataset or list_meta_datasets"),
      head_code: z.string().max(20000).optional(),
      body_code: z.string().max(20000).optional(),
      auto_events: autoEventsShape.optional(),
      ga4_measurement_id: z.string().max(30).nullable().optional().describe("Site-wide only: the GA4 Measurement ID (G-…) whose gtag.js loads on the account's own domains, overriding the linked GA4 property's (link_ga_property); null or \"\" to use the linked property's"),
    },
    async ({ sub_account_id, funnel_id, meta_dataset_id, head_code, body_code, auto_events, ga4_measurement_id }) => {
      const a = await access(sub_account_id, true);
      const sub = a.scope.subAccountId;
      if (funnel_id && ga4_measurement_id !== undefined) throw new UserFacingError("The GA4 Measurement ID is site-wide: leave out funnel_id.");
      return ctx.as(async (tx) => {
        if (ga4_measurement_id !== undefined) await setSiteGa4MeasurementId(tx, a.scope, ga4_measurement_id ?? "");
        let current: TrackingSettings;
        if (funnel_id) {
          const f = await getFunnel(tx, sub, funnel_id);
          if (!f) throw new UserFacingError("No funnel with that id in this client account.");
          current = { metaDatasetId: f.settings.metaDatasetId, headCode: f.settings.headCode, bodyCode: f.settings.bodyCode, autoEvents: f.settings.autoEvents };
        } else current = await getSiteTracking(tx, sub);
        const input = {
          metaDatasetId: meta_dataset_id !== undefined ? (meta_dataset_id ?? "") : current.metaDatasetId,
          headCode: head_code ?? current.headCode,
          bodyCode: body_code ?? current.bodyCode,
          ...(auto_events
            ? {
                autoEvents: (() => {
                  const { view_content, names, ...rest } = auto_events;
                  return { ...current.autoEvents, ...rest, ...(view_content !== undefined ? { viewContent: view_content } : {}), ...(names ? { names: { ...current.autoEvents.names, ...names } } : {}) };
                })(),
              }
            : {}),
        };
        if (funnel_id) await saveFunnelTracking(tx, sub, funnel_id, input);
        else await saveSiteTracking(tx, a.scope, input);
        return trackingOut(tx, sub, funnel_id);
      });
    },
  );
}
