import "server-only";
import {
  AGENCY_GA_DENIED,
  agencyGaClient,
  canConnectAgencyAnalytics,
  canSeeAgencySection,
  CLIENT_GA_DENIED,
  clientGaClient,
  disconnectClientGa,
  gaClientAccess,
  gaReport,
  gaSelection,
  getAgencyAccess,
  getGaLink,
  linkGaProperty,
  listAgencyGaLinks,
  listGaProperties,
  MANAGED_GA_DENIED,
  NO_AGENCY_SECTION,
  removeAgencyGaConnection,
  unlinkGaProperty,
  UserFacingError,
  type GaLink,
} from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { iso, subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Google Analytics (GA4) as tools (docs/GOOGLE_ANALYTICS.md): read a client account's stored GA4 numbers (Reporting),
 * list and link the GA4 properties its Google connection (or the agency's) can see, and disconnect. Connecting a Google
 * account needs Google's consent screen, so it's done in the app. Everything runs as the person (RLS); tokens are never
 * returned.
 */
export function googleAnalyticsTools(tool: ToolFn, ctx: McpCtx) {
  const reporting = async (subAccountId?: string) => {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, "reporting");
    return a;
  };
  /** As the tab: people who may change the account's GA link (app.can_client_ga). */
  const admin = async (subAccountId?: string) => {
    const a = await reporting(subAccountId);
    const access = await ctx.as((tx) => gaClientAccess(tx, a.scope.subAccountId));
    if (!access.allowed) throw new UserFacingError(access.managed ? MANAGED_GA_DENIED : CLIENT_GA_DENIED);
    return a;
  };
  /** The agency's Google Analytics people (agency_analytics.connect, owners by default), as Agency → Google Analytics. */
  const agencyGa = async (agencyId: string, opts: { quiet?: boolean } = {}) => {
    const access = await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agencyId)).catch(() => null);
    const ok = !!access && canSeeAgencySection(access, "google_analytics") && canConnectAgencyAnalytics(access);
    if (!ok && !opts.quiet) throw new UserFacingError(!access ? "You're not a member of that agency." : !canSeeAgencySection(access, "google_analytics") ? NO_AGENCY_SECTION : AGENCY_GA_DENIED);
    return ok;
  };
  const linkOut = (l: GaLink | null) =>
    l
      ? {
          connection: l.source === "client" ? `client's own${l.googleEmail ? ` (${l.googleEmail})` : ""}` : "agency",
          property_id: l.propertyId,
          property_name: l.propertyName,
          account_name: l.accountName,
          measurement_id: l.measurementId,
          time_zone: l.timeZone,
          currency: l.currency,
        }
      : null;
  const tab = (sub: string) => `${ctx.origin}/s/${sub}/reporting/google-analytics`;

  tool(
    "get_google_analytics_report",
    "A client account's Google Analytics (GA4) numbers, from the daily snapshots (refreshed about hourly): sessions, total / new / active users, engaged sessions, engagement and bounce rate, average engagement time, key events (conversions), the period before, sessions per day, and the top countries, regions, cities, traffic sources (source / medium), UTM campaigns, landing pages and devices. " +
      "range last_7d / last_30d / last_90d (ending yesterday), or since and until (YYYY-MM-DD, both, at most 400 days). Users are added up day by day. Needs Reporting.",
    {
      ...subArg,
      range: z.enum(["today", "yesterday", "this_week", "last_7d", "last_14d", "this_month", "last_month", "last_30d", "last_90d", "last_365d"]).default("last_30d"),
      since: z.iso.date().optional(),
      until: z.iso.date().optional(),
      top: z.number().int().min(1).max(100).default(10).describe("Rows per breakdown"),
    },
    async ({ sub_account_id, range, since, until, top }) => {
      const a = await reporting(sub_account_id);
      const sub = a.scope.subAccountId;
      const selection = since && until ? gaSelection({ range: "custom", since, until }) : gaSelection({ range });
      return ctx.as(async (tx) => {
        const link = await getGaLink(tx, sub);
        if (!link?.propertyId) throw new UserFacingError("No GA4 property is linked to this client account yet (in the app: Reporting → Google Analytics).");
        const r = await gaReport(tx, sub, link.propertyId, selection, { top });
        const row = ({ dim1: _1, dim2: _2, dim3: _3, ...m }: (typeof r.countries)[number]) => m;
        return {
          property: linkOut(link),
          range: { preset: selection.preset, since: selection.since, until: selection.until },
          totals: r.totals,
          previous: r.previous,
          days: r.days,
          countries: r.countries.map((x) => ({ country: x.dim1, ...row(x) })),
          regions: r.regions.map((x) => ({ country: x.dim1, region: x.dim2, ...row(x) })),
          cities: r.cities.map((x) => ({ country: x.dim1, region: x.dim2, city: x.dim3, ...row(x) })),
          sources: r.sources.map((x) => ({ source: x.dim1, medium: x.dim2, ...row(x) })),
          campaigns: r.campaigns.map((x) => ({ source: x.dim1, medium: x.dim2, campaign: x.dim3, ...row(x) })),
          landing_pages: r.landingPages.map((x) => ({ page: x.dim1, ...row(x) })),
          devices: r.devices.map((x) => ({ device: x.dim1, ...row(x) })),
          sync: { synced_at: iso(r.sync.syncedAt), backfilled_from: r.sync.backfilledFrom, error: r.sync.error },
          url: tab(sub),
        };
      });
    },
    { readOnly: true },
  );

  tool(
    "list_ga_properties",
    "The GA4 properties this client account can link (property_id, name, Analytics account), by connection: the account's own Google connection (source client) and, for the agency's Google Analytics people, the agency's (source agency). Also the linked property. Admins of self-managed accounts, or the agency.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      const agencyAllowed = await agencyGa(a.scope.agencyId, { quiet: true });
      return ctx.as(async (tx) => {
        const link = await getGaLink(tx, sub);
        const groups: { source: "client" | "agency"; properties: Awaited<ReturnType<typeof listGaProperties>> }[] = [];
        if (link?.source === "client") {
          const c = await clientGaClient(tx, sub);
          if (c) groups.push({ source: "client", properties: await listGaProperties(c) });
        }
        if (agencyAllowed) {
          const c = await agencyGaClient(tx, a.scope.agencyId).catch(() => null);
          if (c) groups.push({ source: "agency", properties: await listGaProperties(c) });
        }
        if (!groups.length) throw new UserFacingError(`Connect Google Analytics first, in the app: ${tab(sub)}`);
        return { linked: linkOut(link), connections: groups, url: tab(sub) };
      });
    },
    { readOnly: true },
  );

  tool(
    "link_ga_property",
    "Link a GA4 property (property_id from list_ga_properties) to the client account, read with that connection (source). It must be one that connection can see. Reads its time zone, currency and web stream's Measurement ID, whose tag then loads on the account's own domains. Replaces the linked property (the old one's stored numbers go). Ask the user first when one is linked.",
    { ...subArg, property_id: z.string().regex(/^(properties\/)?[0-9]{1,20}$/), source: z.enum(["client", "agency"]) },
    async ({ sub_account_id, property_id, source }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      if (source === "agency") await agencyGa(a.scope.agencyId);
      const link = await ctx.as(async (tx) => {
        const client = source === "agency" ? await agencyGaClient(tx, a.scope.agencyId) : await clientGaClient(tx, sub);
        return linkGaProperty(tx, a.scope, { propertyId: property_id, source }, client);
      });
      return { linked: linkOut(link), url: tab(sub) };
    },
  );

  tool(
    "unlink_ga_property",
    "Unlink the client account's GA4 property; its stored numbers go and its tag stops loading (a site-wide GA4 ID from set_tracking stays). Nothing changes in Google Analytics. A client's own Google connection stays, so another property can be linked. Ask the user first.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await admin(sub_account_id);
      await ctx.as((tx) => unlinkGaProperty(tx, a.scope.subAccountId));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "disconnect_client_ga",
    "Remove the client account's own Google connection and its GA4 link (the token is revoked at Google; nothing changes in Google Analytics). Ask the user first.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await admin(sub_account_id);
      await ctx.as((tx) => disconnectClientGa(tx, a.scope.subAccountId));
      return { ok: true };
    },
    { destructive: true },
  );

  // ── Agency → Google Analytics ──
  tool(
    "list_ga_clients",
    "Every client account of the agency with its GA4 property (or none) and whose Google connection reads it (the agency's or the client's own). Agency owners and roles with \"Connect Google Analytics and assign GA4 properties\".",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await agencyGa(agency_id);
      const clients = await ctx.as((tx) => listAgencyGaLinks(tx, agency_id));
      return { clients: clients.map((c) => ({ sub_account_id: c.subAccountId, name: c.name, management: c.management, link: linkOut(c.link) })), url: `${ctx.origin}/agency/${agency_id}/google-analytics` };
    },
    { readOnly: true },
  );

  tool(
    "disconnect_agency_ga",
    "Remove the agency's own Google connection (revoked at Google). Properties assigned with it stay linked but stop updating until it's connected again in the app. Agency owners and roles with \"Connect Google Analytics and assign GA4 properties\". Ask the user first.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await agencyGa(agency_id);
      await ctx.as((tx) => removeAgencyGaConnection(tx, agency_id));
      return { ok: true };
    },
    { destructive: true },
  );
}
